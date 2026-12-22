package main

import (
	"bufio"
	"context"
	"crypto/rand"
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
)

//go:embed preload.js
var preload string

// The packager selects production at link time. The source launcher stays isolated.
var appChannel = "test"

var readyLine = regexp.MustCompile(`^EVIDENCE_LOCAL_SERVER_READY (http://127\.0\.0\.1:[1-9][0-9]{0,4})/$`)

const sharedDatabaseErrorPrefix = "EVIDENCE_MYGO_SHARED_DATABASE_ERROR "

type sharedDatabaseError string

func (e sharedDatabaseError) Error() string {
	switch e {
	case "busy":
		return "证据台数据库正在使用。请完全退出另一个证据台窗口后重试。"
	case "incompatible":
		return "证据台数据库版本或结构与此包不兼容。"
	default:
		return "找不到绑定的证据台数据库，或该文件无法访问。"
	}
}

type localServer struct {
	command    *exec.Cmd
	done       chan struct{}
	origin     string
	token      string
	webSession string
	startupErr error
	err        error
}

func startLocalServer(ctx context.Context, root, profile, node, channel, nativeToken string, portable bool) (*localServer, error) {
	entry := filepath.Join(root, "dist", "local", "server.mjs")
	if _, err := os.Stat(entry); err != nil {
		return nil, fmt.Errorf("请先构建正式版本地服务: %w", err)
	}
	command := exec.Command(node, entry)
	command.Dir = root
	command.Env = []string{"PORT=0", "ACCIDANT_MYGO_PLUGINS=1", "ACCIDANT_DESKTOP_CHANNEL=" + channel}
	if portable {
		command.Env = append(command.Env, "ACCIDANT_PORTABLE_DATA=1")
	}
	keys := localServerBaseEnvKeys()
	serverToken, webSession := rand.Text(), rand.Text()
	command.Env = append(command.Env, "ACCIDANT_DESKTOP_TOKEN="+serverToken, "ACCIDANT_MYGO_WEB_SESSION="+webSession)
	if channel == "production" {
		command.Env = append(command.Env,
			"ACCIDANT_APP_ROOT="+root,
			"ACCIDANT_MYGO_PROFILE="+profile,
		)
		keys = append(keys, "HOME", "EXIFTOOL_PATH", "HYPERLPR_PYTHON", "AMAP_WEB_SERVICE_KEY",
			"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy")
		if os.Getenv("HTTPS_PROXY") != "" || os.Getenv("https_proxy") != "" || os.Getenv("HTTP_PROXY") != "" || os.Getenv("http_proxy") != "" {
			command.Env = append(command.Env, "NODE_USE_ENV_PROXY=1")
		}
	} else {
		command.Env = append(command.Env, "ACCIDANT_TEST_ROOT="+profile)
	}
	if nativeToken != "" {
		command.Env = append(command.Env, "ACCIDANT_MYGO_NATIVE_PLAYER_TOKEN="+nativeToken)
	}
	for _, key := range keys {
		if value := os.Getenv(key); value != "" {
			command.Env = append(command.Env, key+"="+value)
		}
	}
	configureLocalServerCommand(command)
	command.Stderr = os.Stderr
	output, err := command.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := command.Start(); err != nil {
		return nil, err
	}
	server := &localServer{command: command, done: make(chan struct{}), token: serverToken, webSession: webSession}
	ready := make(chan string, 1)
	go func() {
		scanner := bufio.NewScanner(output)
		for scanner.Scan() {
			line := scanner.Text()
			if match := readyLine.FindStringSubmatch(line); match != nil {
				select {
				case ready <- match[1]:
				default:
				}
			}
			if code, ok := strings.CutPrefix(line, sharedDatabaseErrorPrefix); ok {
				server.startupErr = sharedDatabaseError(code)
			}
		}
		if scanner.Err() != nil {
			_, _ = io.Copy(io.Discard, output)
		}
		server.err = command.Wait()
		close(server.done)
	}()
	select {
	case server.origin = <-ready:
		return server, nil
	case <-server.done:
		if server.startupErr != nil {
			return nil, server.startupErr
		}
		if server.err == nil {
			return nil, errors.New("本地服务在就绪前退出")
		}
		return nil, fmt.Errorf("本地服务启动失败: %w", server.err)
	case <-ctx.Done():
		server.stop()
		return nil, ctx.Err()
	}
}

func (s *localServer) stop() {
	stopLocalServerProcess(s.command, s.done)
}

func isOrigin(raw, origin string) bool {
	parsed, err := url.Parse(raw)
	return err == nil && parsed.User == nil && parsed.Scheme+"://"+parsed.Host == origin
}

func run(root, profile, node, channel string, smoke, nativePlayer, portable bool) error {
	root, err := filepath.Abs(root)
	if err != nil {
		return err
	}
	if profile == "" {
		if smoke {
			profile = os.TempDir()
		} else {
			profile = filepath.Join(root, ".data", "mygo-test")
		}
	}
	profile, err = filepath.Abs(profile)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(profile, 0700); err != nil {
		return err
	}
	profile, err = filepath.EvalSymlinks(profile)
	if err != nil {
		return err
	}
	if smoke {
		profile, err = os.MkdirTemp(profile, "evidence-mygo-smoke-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(profile)
	}
	lock, err := acquireProfileLock(profile)
	if err != nil {
		return err
	}
	lifetime, stopListening := signal.NotifyContext(context.Background(), shutdownSignals()...)
	defer stopListening()
	startup, cancel := context.WithTimeout(lifetime, 20*time.Second)
	nativeToken := ""
	if nativePlayer {
		nativeToken = rand.Text()
	}
	server, err := startLocalServer(startup, root, profile, node, channel, nativeToken, portable)
	cancel()
	if err != nil {
		_ = lock.Close()
		return err
	}
	webViewGuard, err := startWebViewLoopbackGuard(server.origin)
	if err != nil {
		server.stop()
		_ = lock.Close()
		return err
	}
	var runtimeReleaseOnce sync.Once
	releaseRuntime := func() {
		runtimeReleaseOnce.Do(func() {
			_ = webViewGuard.Close()
			server.stop()
			_ = lock.Close()
		})
	}
	defer releaseRuntime()

	var fixture smokeMedia
	if smoke {
		ctx, cancel := context.WithTimeout(lifetime, 10*time.Second)
		fixture, err = createSmokeMedia(ctx, profile)
		cancel()
		if err != nil {
			return fmt.Errorf("生成冒烟素材: %w", err)
		}
	}

	updater := newAppUpdater(profile, channel, smoke)
	var allowed, closing, smokePassed atomic.Bool
	var failure atomic.Pointer[error]
	bridge := &Desktop{
		root:           root,
		profile:        profile,
		node:           node,
		origin:         server.origin,
		channel:        channel,
		desktopToken:   server.token,
		updater:        updater,
		lifetime:       lifetime,
		releaseRuntime: releaseRuntime,
		onReadyQuit: func() {
			allowed.Store(true)
		},
	}
	bridge.nativePlayer.token = nativeToken
	if !smoke {
		bridge.feedback = systemFeedback()
	}
	locale := detectAppLocale()
	title := localizedAppName(locale, channel == "production")
	mygo.Bind(bridge)
	mygo.App.SetName(title)
	installDesktopMenu(locale, title, updater, lifetime)
	mygo.App.OnWillQuit(func(*mygo.QuitEvent) {
		bridge.nativePlayer.shutdown()
		releaseRuntime()
	})
	fail := func(err error) {
		if failure.CompareAndSwap(nil, &err) {
			allowed.Store(true)
			mygo.App.Quit()
		}
	}
	mygo.App.WhenReady(func() {
		// Restrict subresource traffic as well as opening and navigating windows.
		allowPattern := "^" + strings.ReplaceAll(server.origin, ".", "[.]") + "/"
		rules, err := mygo.CompileContentRules("evidence-poc-loopback", fmt.Sprintf(`[
			{"trigger":{"url-filter":"^https?://"},"action":{"type":"block"}},
			{"trigger":{"url-filter":"^wss?://"},"action":{"type":"block"}},
			{"trigger":{"url-filter":%q},"action":{"type":"ignore-previous-rules"}}
		]`, allowPattern))
		if err != nil {
			go fail(fmt.Errorf("无法限制原型窗口网络: %w", err))
			return
		}
		width, height := 1440, 960
		workArea := mygo.Screen.PrimaryDisplay().WorkArea
		if workArea.Width > 0 && workArea.Height > 0 {
			width = min(width, workArea.Width)
			height = min(height, workArea.Height)
		}
		session := mygo.NewEphemeralSession()
		if err := session.Cookies.Set(mygo.Cookie{Name: "mygo_web_session", Value: server.webSession, Domain: "127.0.0.1",
			Path: "/api/local", HTTPOnly: true, SameSite: mygo.CookieSameSiteStrict}); err != nil {
			go fail(errors.New("无法初始化应用会话"))
			return
		}
		titleBarStyle, titleBarHeight := windowTitleBarStyle()
		window := mygo.NewWindow(mygo.WindowOptions{
			Title: title, URL: "about:blank", Hidden: true,
			TitleBarStyle: titleBarStyle, TitleBarHeight: titleBarHeight,
			Width: width, Height: height, MinWidth: min(width, 1080), MinHeight: min(height, 720),
			Page: mygo.PageOptions{
				TrustedOrigins:       []string{server.origin},
				Session:              session,
				PreloadScript:        fmt.Sprintf("if (location.origin === %q) { (function(channel, nativePlayer, platform) {\n%s\n})(%q, %t, %q); }", server.origin, preload, channel, nativePlayer, desktopPlatform()),
				ContentRules:         []*mygo.ContentRules{rules},
				BackgroundThrottling: mygo.ThrottlingOff,
				Autoplay:             mygo.AutoplayAllow,
			},
		})
		page := window.Page()
		var lockErr error
		mygo.RunOnMain(func() {
			lockErr = lockWindowWebViewToLoopback(window.NativeHandle(), webViewGuard.port)
		})
		if lockErr != nil {
			go fail(lockErr)
			return
		}
		if channel == "production" {
			page.OnPageTitleUpdated(func(event *mygo.TitleEvent) { event.PreventDefault() })
		}
		page.OnWillNavigate(func(event *mygo.NavigateEvent) {
			if !isOrigin(event.URL, server.origin) {
				event.PreventDefault()
			} else {
				bridge.nativePlayer.clear()
			}
		})
		page.SetWindowOpenHandler(func(mygo.WindowOpenRequest) *mygo.WindowOptions { return nil })
		page.SetPermissionHandler(func(mygo.PermissionRequest) bool { return false })
		page.OnWillDownload(bridge.prepareArchiveDownload)
		window.OnClose(func(event *mygo.CloseEvent) {
			if allowed.Load() {
				bridge.nativePlayer.shutdown()
				return
			}
			event.PreventDefault()
			if closing.CompareAndSwap(false, true) {
				go func() {
					defer closing.Store(false)
					if bridge.prepareClose(window) {
						allowed.Store(true)
						bridge.nativePlayer.shutdown()
						mygo.App.Quit()
					}
				}()
			}
		})
		window.OnClosed(bridge.nativePlayer.shutdown)
		if smoke {
			var started sync.Once
			page.OnDidFinishLoad(func() {
				if isOrigin(page.URL(), server.origin) {
					started.Do(func() {
						go func() {
							if err := smokeWindow(page, fixture); err != nil {
								fail(err)
								return
							}
							smokePassed.Store(true)
							window.Close()
						}()
					})
				}
			})
			time.AfterFunc(50*time.Second, func() {
				if !allowed.Load() {
					fail(errors.New("原型窗口未完成加载与关闭握手"))
				}
			})
		}
		if err := page.LoadURL(server.origin + "/"); err != nil {
			go fail(err)
			return
		}
		if smoke {
			window.ShowInactive()
		} else {
			window.Show()
		}
		updater.bindWindow(window, func() {
			allowed.Store(true)
			bridge.nativePlayer.shutdown()
		})
		if channel == "production" && !smoke {
			updater.startSchedule(lifetime)
		}
	})
	stopped := make(chan struct{})
	defer close(stopped)
	go func() {
		select {
		case <-lifetime.Done():
			mygo.App.Quit()
		case <-server.done:
			if lifetime.Err() == nil && !allowed.Load() {
				err := fmt.Errorf("本地服务意外退出: %v", server.err)
				if smoke {
					fail(err)
				} else {
					// Let the window retain its last draft and offer recovery on close.
					log.Print(err)
				}
			}
		case <-stopped:
		}
	}()
	if err := mygo.App.Run(); err != nil {
		return err
	}
	if err := failure.Load(); err != nil {
		return *err
	}
	if smoke {
		if !smokePassed.Load() || !allowed.Load() {
			return errors.New("原型未完成窗口验证")
		}
		fmt.Println("PASS MyGo WKWebView: formal React UI, loopback lockdown, plugins, settings nav, dual-case switch, scan, Range 206, 120-frame timeline, exact JPEG, recovery round-trip, close handshake")
	}
	return nil
}

func main() {
	root := flag.String("repo", "", "override the directory containing the built local server")
	testRoot := flag.String("test-root", "", "isolated MyGo test data directory")
	profile := flag.String("profile", "", "override the MyGo production data directory")
	node := flag.String("node", "node", "Node.js executable")
	smoke := flag.Bool("smoke", false, "verify the built React app in WKWebView and exit")
	nativePlayer := flag.Bool("native-player", false, "enable AppKit review playback in the MyGo test shell")
	flag.Parse()

	executable, err := os.Executable()
	if err != nil {
		log.Fatal(err)
	}
	executable, err = filepath.EvalSymlinks(executable)
	if err != nil {
		log.Fatal(err)
	}
	app := appBundle(executable)
	portable := isPortableBundle(app)

	channel := appChannel
	if *smoke {
		channel = "test"
	}
	switch channel {
	case "test":
		if *profile != "" {
			log.Fatal("测试模式请选择 -test-root 资料目录")
		}
		*profile = *testRoot
	case "production":
		if *testRoot != "" {
			log.Fatal("正式模式使用独立的 -profile 资料目录")
		}
		if *profile == "" && !portable {
			config, err := os.UserConfigDir()
			if err != nil {
				log.Fatal(err)
			}
			*profile = filepath.Join(config, productionProfileDirName())
		}
	default:
		log.Fatal("不支持的证据台应用模式")
	}
	if *nativePlayer && (appChannel != "test" || !nativePlayerAvailable) {
		log.Fatal("原生播放器试验需要支持 AppKit 的试用版")
	}
	useNativePlayer := nativePlayerAvailable && (channel == "production" || *nativePlayer)

	if app != "" {
		*root, *profile, err = appLaunchPaths(app, *root, *profile, *smoke)
		if err != nil {
			log.Fatal(err)
		}
		home, _ := os.UserHomeDir()
		toolPath := buildAppToolPath(home, os.Getenv("PATH"), bundledRuntimeDir(*root))
		if err := os.Setenv("PATH", toolPath); err != nil {
			log.Fatal(err)
		}
		resolvedNode, err := resolveNodeExecutable(*node, toolPath)
		if err != nil {
			if !*smoke {
				showLaunchDialog(err.Error())
			}
			log.Fatal(err)
		}
		*node = resolvedNode
	} else if *root == "" {
		*root = "."
	}
	if err := run(*root, *profile, *node, channel, *smoke, useNativePlayer, portable); err != nil {
		var sharedErr sharedDatabaseError
		var userErr launchUserError
		if errors.As(err, &sharedErr) || (errors.As(err, &userErr) && !*smoke) {
			showLaunchDialog(err.Error())
		}
		log.Fatal(err)
	}
}

func detectAppLocale() string {
	for _, key := range []string{"LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"} {
		if val := strings.ToLower(strings.TrimSpace(os.Getenv(key))); val != "" {
			if strings.HasPrefix(val, "en") {
				return "en"
			}
			if strings.HasPrefix(val, "zh") {
				return "zh-CN"
			}
		}
	}
	if runtime.GOOS == "darwin" {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		defer cancel()
		out, err := exec.CommandContext(ctx, "/usr/bin/defaults", "read", "-g", "AppleLanguages").Output()
		if err == nil {
			for _, line := range strings.Split(strings.ToLower(string(out)), "\n") {
				trimmed := strings.TrimSpace(line)
				if trimmed == "" || trimmed == "(" || trimmed == ")" {
					continue
				}
				if strings.Contains(trimmed, "zh") {
					return "zh-CN"
				}
				if strings.Contains(trimmed, "en") {
					return "en"
				}
				break
			}
		}
	}
	return "zh-CN"
}

func localizedAppName(locale string, production bool) string {
	if strings.HasPrefix(strings.ToLower(locale), "en") {
		if production {
			return "Dashcam Desk"
		}
		return "Dashcam Desk Preview"
	}
	if production {
		return "证据台"
	}
	return "证据台试用版"
}

func showLaunchDialog(message string) {
	appName := localizedAppName(detectAppLocale(), appChannel == "production")
	mygo.App.SetName(appName)
	mygo.App.WhenReady(func() {
		go func() {
			_, _ = mygo.Dialog.Message(mygo.MessageOptions{
				Title: appName, Type: mygo.MessageWarning, Message: message,
			})
			mygo.App.Quit()
		}()
	})
	if dialogErr := mygo.App.Run(); dialogErr != nil {
		log.Print(dialogErr)
	}
}
