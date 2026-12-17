package main

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/netproxy"
)

// Injected via -ldflags -X in packaged builds.
var (
	appVersion         = "0.0.0-dev"
	appUpdateFeed      = ""
	appUpdatePublicKey = ""
)

var (
	appUpdateStateEvent = mygo.NewEvent[AppUpdateState]("evidence-app-update-state")
	appUpdateOpenEvent  = mygo.NewEvent[bool]("evidence-app-update-open")
)

const (
	updaterPrefsFile         = "updater-prefs.json"
	updaterFilesListName     = ".mygo-files"
	maxManifestBytes         = 1 << 20
	maxArchiveBytes          = 1 << 30
	maxUnpackedBytes         = int64(4) << 30
	initialCheckDelay        = 12 * time.Second
	defaultCheckInterval     = 2 * time.Hour
	failedCheckRetryInterval = 15 * time.Minute
	schedulePollInterval     = 5 * time.Minute
)

type AppUpdateState struct {
	CurrentVersion    string `json:"currentVersion"`
	Enabled           bool   `json:"enabled"`
	UnavailableReason string `json:"unavailableReason,omitempty"`
	AutomaticChecks   bool   `json:"automaticChecks"`
	Status            string `json:"status"`
	AvailableVersion  string `json:"availableVersion,omitempty"`
	ReleaseNotes      string `json:"releaseNotes,omitempty"`
	PublishedAt       string `json:"publishedAt,omitempty"`
	DownloadedBytes   int64  `json:"downloadedBytes"`
	TotalBytes        int64  `json:"totalBytes"`
	LastCheckedAt     string `json:"lastCheckedAt,omitempty"`
	Error             string `json:"error,omitempty"`
}

type updateManifest struct {
	Version   string `json:"version"`
	Notes     string `json:"notes,omitempty"`
	Date      string `json:"date,omitempty"`
	URL       string `json:"url"`
	Size      int64  `json:"size"`
	Signature string `json:"signature"`
}

type pendingUpdateHandle struct {
	manifest updateManifest
	native   *mygo.Update
}

type updaterPrefs struct {
	AutomaticChecks *bool  `json:"automaticChecks,omitempty"`
	LastCheckedAt   string `json:"lastCheckedAt,omitempty"`
}

type appUpdaterManager struct {
	profileDir string
	channel    string
	smoke      bool

	mu             sync.Mutex
	window         *mygo.Window
	prefsLoaded    bool
	prefs          updaterPrefs
	state          AppUpdateState
	pending        *pendingUpdateHandle
	stagedWork     string
	stagedApp      string
	stagedVersion  string
	checking                   bool
	downloadCancel             context.CancelFunc
	scheduleStop               chan struct{}
	lastAttemptAt              time.Time
	autoDownloadSkippedVersion string
	lifetime                   context.Context
	relaunching                bool
	onReadyQuit                func()
	emitQueue                  []AppUpdateState
	emitRunning                bool
	nowFn                      func() time.Time
	initialDelay               time.Duration
	checkInterval              time.Duration
	retryInterval              time.Duration
	pollInterval               time.Duration
	checkFn                    func(context.Context) (*pendingUpdateHandle, error)
	installFn                  func(context.Context, *pendingUpdateHandle, func(downloaded, total int64)) (stagedPackagePaths, error)
	relaunchFn                 func(string, string, string, func()) error
	emitHook                   func(AppUpdateState)
}

func newAppUpdater(profileDir, channel string, smoke bool) *appUpdaterManager {
	enabled, reason := platformUpdaterAvailability(channel, smoke)
	m := &appUpdaterManager{
		profileDir: profileDir,
		channel:    channel,
		smoke:      smoke,
		state: AppUpdateState{
			CurrentVersion:    currentAppVersionString(),
			Enabled:           enabled,
			UnavailableReason: reason,
			AutomaticChecks:   true,
			Status:            "idle",
		},
	}
	m.loadPrefsLocked()
	return m
}

func currentAppVersionString() string {
	if v := strings.TrimSpace(mygo.App.Version()); v != "" && v != "0.0.0" {
		return v
	}
	return appVersion
}

func (m *appUpdaterManager) loadPrefsLocked() {
	if m.prefsLoaded || m.profileDir == "" {
		return
	}
	m.prefsLoaded = true
	data, err := os.ReadFile(filepath.Join(m.profileDir, updaterPrefsFile))
	if err != nil {
		return
	}
	var prefs updaterPrefs
	if json.Unmarshal(data, &prefs) != nil {
		return
	}
	m.prefs = prefs
	if prefs.AutomaticChecks != nil {
		m.state.AutomaticChecks = *prefs.AutomaticChecks
	}
	if prefs.LastCheckedAt != "" {
		m.state.LastCheckedAt = prefs.LastCheckedAt
	}
}

func (m *appUpdaterManager) savePrefsLocked() {
	if m.profileDir == "" || m.smoke {
		return
	}
	data, err := json.MarshalIndent(m.prefs, "", "  ")
	if err != nil {
		return
	}
	dest := filepath.Join(m.profileDir, updaterPrefsFile)
	tmp := dest + ".tmp"
	if os.WriteFile(tmp, append(data, '\n'), 0o600) == nil {
		_ = os.Rename(tmp, dest)
	}
}

func (m *appUpdaterManager) bindWindow(win *mygo.Window, onReadyQuit func()) {
	m.mu.Lock()
	m.window = win
	m.onReadyQuit = onReadyQuit
	state := m.state
	m.mu.Unlock()
	if win != nil {
		_ = appUpdateStateEvent.Emit(win, state)
	}
}

func (m *appUpdaterManager) emitLocked() {
	m.emitQueue = append(m.emitQueue, m.state)
	if m.emitRunning {
		return
	}
	m.emitRunning = true
	go m.drainEmitQueue()
}

func (m *appUpdaterManager) drainEmitQueue() {
	for {
		m.mu.Lock()
		if len(m.emitQueue) == 0 {
			m.emitRunning = false
			m.mu.Unlock()
			return
		}
		state := m.emitQueue[0]
		m.emitQueue = m.emitQueue[1:]
		win := m.window
		emitHook := m.emitHook
		m.mu.Unlock()

		if emitHook != nil {
			emitHook(state)
		} else if win != nil && !win.IsDestroyed() {
			_ = appUpdateStateEvent.Emit(win, state)
		}
	}
}

func (m *appUpdaterManager) notifyOpenRequested() {
	m.mu.Lock()
	win := m.window
	m.mu.Unlock()
	if win != nil && !win.IsDestroyed() {
		_ = appUpdateOpenEvent.Emit(win, true)
	}
}

func (m *appUpdaterManager) now() time.Time {
	if m.nowFn != nil {
		return m.nowFn()
	}
	return time.Now()
}

func (m *appUpdaterManager) initialDelayOrDefault() time.Duration {
	if m.initialDelay > 0 {
		return m.initialDelay
	}
	return initialCheckDelay
}

func (m *appUpdaterManager) checkIntervalOrDefault() time.Duration {
	if m.checkInterval > 0 {
		return m.checkInterval
	}
	return defaultCheckInterval
}

func (m *appUpdaterManager) retryIntervalOrDefault() time.Duration {
	if m.retryInterval > 0 {
		return m.retryInterval
	}
	return failedCheckRetryInterval
}

func (m *appUpdaterManager) pollIntervalOrDefault() time.Duration {
	if m.pollInterval > 0 {
		return m.pollInterval
	}
	return schedulePollInterval
}

func (m *appUpdaterManager) isCheckDueLocked(now time.Time) bool {
	if !m.state.Enabled || !m.state.AutomaticChecks || m.smoke {
		return false
	}
	if m.checking || m.state.Status == "downloading" || m.state.Status == "ready" {
		return false
	}
	// Strip monotonic component so sleep/wake wall-clock jumps are observed accurately on macOS.
	wallNow := now.Round(0)
	if !m.lastAttemptAt.IsZero() && wallNow.Sub(m.lastAttemptAt.Round(0)) < m.retryIntervalOrDefault() {
		return false
	}
	if m.prefs.LastCheckedAt == "" {
		return true
	}
	lastChecked, err := time.Parse(time.RFC3339, m.prefs.LastCheckedAt)
	if err != nil {
		return true
	}
	return wallNow.Sub(lastChecked) >= m.checkIntervalOrDefault()
}

func (m *appUpdaterManager) startSchedule(lifetime context.Context) {
	m.mu.Lock()
	m.lifetime = lifetime
	m.startScheduleLocked(true)
	m.mu.Unlock()
}

func (m *appUpdaterManager) stopScheduleLocked() {
	if m.scheduleStop != nil {
		close(m.scheduleStop)
		m.scheduleStop = nil
	}
}

func (m *appUpdaterManager) startScheduleLocked(runInitial bool) {
	m.stopScheduleLocked()
	if !m.state.Enabled || !m.state.AutomaticChecks || m.smoke || m.lifetime == nil || m.lifetime.Err() != nil {
		return
	}
	stopCh := make(chan struct{})
	m.scheduleStop = stopCh
	lifetime := m.lifetime
	delay := m.initialDelayOrDefault()
	poll := m.pollIntervalOrDefault()

	go func() {
		if runInitial {
			initialTimer := time.NewTimer(delay)
			select {
			case <-initialTimer.C:
				m.runAutoCheck(lifetime)
			case <-stopCh:
				initialTimer.Stop()
				return
			case <-lifetime.Done():
				initialTimer.Stop()
				return
			}
		}
		ticker := time.NewTicker(poll)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_, _ = m.CheckIfDue(lifetime)
			case <-stopCh:
				return
			case <-lifetime.Done():
				return
			}
		}
	}()
}

func (m *appUpdaterManager) runAutoCheck(parent context.Context) (AppUpdateState, error) {
	if parent == nil {
		parent = context.Background()
	}
	ctx, cancel := context.WithTimeout(parent, 25*time.Second)
	defer cancel()
	state, err := m.Check(ctx, false)
	if err != nil {
		return state, err
	}
	m.mu.Lock()
	shouldAutoDownload := m.state.Enabled &&
		m.state.AutomaticChecks &&
		!m.smoke &&
		m.state.Status == "available" &&
		m.pending != nil &&
		m.state.AvailableVersion != "" &&
		m.autoDownloadSkippedVersion != m.state.AvailableVersion
	m.mu.Unlock()
	if shouldAutoDownload {
		if dlState, dlErr := m.startDownload(false); dlErr == nil {
			return dlState, nil
		}
	}
	return state, nil
}

func (m *appUpdaterManager) CheckIfDue(ctx context.Context) (AppUpdateState, error) {
	m.mu.Lock()
	due := m.isCheckDueLocked(m.now())
	state := m.state
	m.mu.Unlock()
	if !due {
		return state, nil
	}
	return m.runAutoCheck(ctx)
}

func (m *appUpdaterManager) State() AppUpdateState {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.state
}

func (m *appUpdaterManager) SetAutomaticChecks(on bool) (AppUpdateState, error) {
	m.mu.Lock()
	m.loadPrefsLocked()
	val := on
	m.prefs.AutomaticChecks = &val
	m.state.AutomaticChecks = on
	if on {
		m.autoDownloadSkippedVersion = ""
	}
	m.savePrefsLocked()
	m.emitLocked()
	if on {
		m.startScheduleLocked(false)
	} else {
		m.stopScheduleLocked()
	}
	state := m.state
	m.mu.Unlock()
	return state, nil
}

func (m *appUpdaterManager) Check(ctx context.Context, userInitiated bool) (AppUpdateState, error) {
	m.mu.Lock()
	if !m.state.Enabled {
		state := m.state
		m.mu.Unlock()
		return state, nil
	}
	if m.state.Status == "ready" || m.state.Status == "downloading" || m.checking {
		state := m.state
		m.mu.Unlock()
		return state, nil
	}
	m.checking = true
	m.lastAttemptAt = m.now().Round(0)
	m.state.Status = "checking"
	m.state.Error = ""
	checkFn := m.checkFn
	if checkFn == nil {
		checkFn = platformCheckUpdate
	}
	m.emitLocked()
	m.mu.Unlock()

	checkCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	pending, err := checkFn(checkCtx)
	nowStr := m.now().UTC().Format(time.RFC3339)

	m.mu.Lock()
	defer m.mu.Unlock()
	m.checking = false
	if err != nil {
		if userInitiated {
			m.state.Status = "error"
			m.state.Error = formatUpdaterError(err)
		} else if m.pending != nil {
			m.state.Status = "available"
		} else {
			m.state.Status = "idle"
		}
		m.emitLocked()
		return m.state, err
	}

	m.prefs.LastCheckedAt = nowStr
	m.state.LastCheckedAt = nowStr
	m.savePrefsLocked()

	if pending == nil {
		m.pending = nil
		m.state.Status = "up-to-date"
		m.state.AvailableVersion = ""
		m.state.ReleaseNotes = ""
		m.state.PublishedAt = ""
		m.state.DownloadedBytes = 0
		m.state.TotalBytes = 0
		m.state.Error = ""
		m.emitLocked()
		return m.state, nil
	}

	m.pending = pending
	m.state.Status = "available"
	m.state.AvailableVersion = pending.manifest.Version
	m.state.ReleaseNotes = pending.manifest.Notes
	m.state.PublishedAt = pending.manifest.Date
	m.state.TotalBytes = pending.manifest.Size
	m.state.DownloadedBytes = 0
	m.state.Error = ""
	m.emitLocked()
	return m.state, nil
}

func (m *appUpdaterManager) StartDownload() (AppUpdateState, error) {
	return m.startDownload(true)
}

func (m *appUpdaterManager) startDownload(userInitiated bool) (AppUpdateState, error) {
	m.mu.Lock()
	if !m.state.Enabled {
		state := m.state
		m.mu.Unlock()
		return state, errors.New("当前构建不支持在线更新")
	}
	if m.state.Status == "ready" || m.state.Status == "downloading" {
		state := m.state
		m.mu.Unlock()
		return state, nil
	}
	pending := m.pending
	if pending == nil {
		state := m.state
		m.mu.Unlock()
		return state, errors.New("当前没有待下载的更新版本")
	}
	if userInitiated {
		m.autoDownloadSkippedVersion = ""
	}
	parentCtx := m.lifetime
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	dlCtx, cancel := context.WithTimeout(parentCtx, 30*time.Minute)
	m.downloadCancel = cancel
	m.state.Status = "downloading"
	m.state.DownloadedBytes = 0
	m.state.TotalBytes = pending.manifest.Size
	m.state.Error = ""
	m.emitLocked()
	state := m.state
	m.mu.Unlock()

	go m.runDownload(dlCtx, pending, userInitiated)
	return state, nil
}

func (m *appUpdaterManager) runDownload(ctx context.Context, pending *pendingUpdateHandle, userInitiated bool) {
	m.mu.Lock()
	installFn := m.installFn
	if installFn == nil {
		installFn = platformInstallUpdate
	}
	m.mu.Unlock()

	var lastEmit time.Time
	staged, err := installFn(ctx, pending, func(downloaded, total int64) {
		now := time.Now()
		if downloaded < total && !lastEmit.IsZero() && now.Sub(lastEmit) < 120*time.Millisecond {
			return
		}
		lastEmit = now
		m.mu.Lock()
		if m.state.Status == "downloading" {
			m.state.DownloadedBytes = downloaded
			if total > 0 {
				m.state.TotalBytes = total
			}
			m.emitLocked()
		}
		m.mu.Unlock()
	})

	// Evaluate cancellation BEFORE calling m.downloadCancel(), otherwise
	// canceling dlCtx here would make ctx.Err() == context.Canceled always true
	// and falsely roll every completed download back to "available".
	wasCanceled := errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled)

	m.mu.Lock()
	cancel := m.downloadCancel
	m.downloadCancel = nil
	if cancel != nil {
		defer cancel()
	}
	defer m.mu.Unlock()

	if wasCanceled {
		m.state.Status = "available"
		m.state.DownloadedBytes = 0
		m.state.Error = ""
		m.emitLocked()
		return
	}
	if err != nil {
		if userInitiated {
			m.state.Status = "error"
			m.state.Error = formatUpdaterError(err)
		} else {
			// Background silent download failed (e.g. transient network drop): stay available for manual or later retry.
			m.state.Status = "available"
			m.state.DownloadedBytes = 0
			m.state.Error = ""
		}
		m.emitLocked()
		return
	}
	m.stagedWork = staged.workDir
	m.stagedApp = staged.appDir
	m.stagedVersion = pending.manifest.Version
	m.state.Status = "ready"
	if m.state.TotalBytes > 0 {
		m.state.DownloadedBytes = m.state.TotalBytes
	}
	m.state.Error = ""
	m.emitLocked()
}

func (m *appUpdaterManager) CancelDownload() AppUpdateState {
	m.mu.Lock()
	if m.state.AvailableVersion != "" {
		m.autoDownloadSkippedVersion = m.state.AvailableVersion
	}
	cancel := m.downloadCancel
	m.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return m.State()
}

func (m *appUpdaterManager) RelaunchToApply(prepareWindow func(*mygo.Window) bool, releaseRuntime func()) (bool, error) {
	m.mu.Lock()
	if m.state.Status != "ready" {
		m.mu.Unlock()
		return false, errors.New("更新尚未下载完成")
	}
	if m.relaunching {
		m.mu.Unlock()
		return false, nil
	}
	win := m.window
	stagedWork := m.stagedWork
	stagedApp := m.stagedApp
	newVersion := m.stagedVersion
	onReadyQuit := m.onReadyQuit
	relaunchFn := m.relaunchFn
	if relaunchFn == nil {
		relaunchFn = platformTriggerRelaunch
	}
	m.relaunching = true
	m.mu.Unlock()

	if win != nil && prepareWindow != nil && !prepareWindow(win) {
		m.mu.Lock()
		m.relaunching = false
		m.mu.Unlock()
		return false, nil
	}

	if onReadyQuit != nil {
		onReadyQuit()
	}

	if err := relaunchFn(stagedWork, stagedApp, newVersion, releaseRuntime); err != nil {
		m.mu.Lock()
		m.relaunching = false
		m.state.Status = "error"
		m.state.Error = formatUpdaterError(err)
		m.emitLocked()
		m.mu.Unlock()
		return false, err
	}
	return true, nil
}

type stagedPackagePaths struct {
	workDir string
	appDir  string
}

func formatUpdaterError(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	switch {
	case strings.Contains(msg, "not signed"):
		return "更新包签名校验失败，已取消安装。"
	case strings.Contains(msg, "downloaded") && strings.Contains(msg, "want"):
		return "更新包体积与清单不符，已取消安装。"
	case strings.Contains(msg, "timeout"), strings.Contains(msg, "deadline"):
		return "检查或下载更新超时，请稍后重试。"
	default:
		return msg
	}
}

func parseUpdatePublicKey(raw string) (ed25519.PublicKey, error) {
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(raw))
	if err != nil || len(decoded) != ed25519.PublicKeySize {
		return nil, errors.New("更新公钥格式无效")
	}
	return ed25519.PublicKey(decoded), nil
}

func verifyArchiveDigestSignature(pub ed25519.PublicKey, digest []byte, signatureBase64 string) error {
	if len(digest) != sha256.Size {
		return errors.New("更新包摘要长度无效")
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(signatureBase64))
	if err != nil || len(sig) != ed25519.SignatureSize || !ed25519.Verify(pub, digest, sig) {
		return errors.New("the update is not signed with the app's key")
	}
	return nil
}

func isLoopbackHost(host string) bool {
	h := host
	if stripped, _, err := net.SplitHostPort(host); err == nil {
		h = stripped
	}
	h = strings.Trim(h, "[]")
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

func isAllowedUpdateURL(raw string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" {
		return nil, errors.New("无效的更新地址")
	}
	if parsed.Scheme == "https" {
		return parsed, nil
	}
	if parsed.Scheme == "http" && isLoopbackHost(parsed.Host) {
		return parsed, nil
	}
	return nil, errors.New("更新地址必须使用 HTTPS")
}

func newUpdaterHTTPClient() *http.Client {
	return &http.Client{
		Transport: netproxy.Transport().Clone(),
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("更新重定向次数过多")
			}
			if _, err := isAllowedUpdateURL(req.URL.String()); err != nil {
				return err
			}
			return nil
		},
	}
}

func openUpdateResponse(ctx context.Context, client *http.Client, rawURL string) (io.ReadCloser, error) {
	parsed, err := isAllowedUpdateURL(rawURL)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "mygo-updater")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		resp.Body.Close()
		return nil, fmt.Errorf("更新服务器返回状态 HTTP %d", resp.StatusCode)
	}
	return resp.Body, nil
}

func fetchUpdateManifest(ctx context.Context, client *http.Client, feedURL string) (updateManifest, error) {
	body, err := openUpdateResponse(ctx, client, feedURL)
	if err != nil {
		return updateManifest{}, err
	}
	defer body.Close()

	var m updateManifest
	if err := json.NewDecoder(io.LimitReader(body, maxManifestBytes)).Decode(&m); err != nil {
		return updateManifest{}, fmt.Errorf("解析更新清单失败: %w", err)
	}
	if strings.TrimSpace(m.Version) == "" || strings.TrimSpace(m.URL) == "" || strings.TrimSpace(m.Signature) == "" {
		return updateManifest{}, errors.New("更新清单缺少必要字段")
	}
	if _, err := isAllowedUpdateURL(m.URL); err != nil {
		return updateManifest{}, err
	}
	return m, nil
}

func downloadAndVerifyArchive(
	ctx context.Context,
	client *http.Client,
	pub ed25519.PublicKey,
	manifest updateManifest,
	destPath string,
	progress func(downloaded, total int64),
) error {
	if manifest.Size <= 0 || manifest.Size > maxArchiveBytes {
		return fmt.Errorf("更新包大小无效: %d", manifest.Size)
	}
	body, err := openUpdateResponse(ctx, client, manifest.URL)
	if err != nil {
		return err
	}
	defer body.Close()

	f, err := os.Create(destPath)
	if err != nil {
		return err
	}
	sum := sha256.New()
	writer := io.MultiWriter(f, sum)
	buf := make([]byte, 64*1024)
	var downloaded int64
	limited := io.LimitReader(body, manifest.Size+1)
	for {
		n, readErr := limited.Read(buf)
		if n > 0 {
			downloaded += int64(n)
			if downloaded > manifest.Size {
				_ = f.Close()
				return fmt.Errorf("downloaded %d bytes, want %d", downloaded, manifest.Size)
			}
			if _, wErr := writer.Write(buf[:n]); wErr != nil {
				_ = f.Close()
				return wErr
			}
			if progress != nil {
				progress(downloaded, manifest.Size)
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = f.Close()
			return readErr
		}
	}
	if err := f.Close(); err != nil {
		return err
	}
	if downloaded != manifest.Size {
		return fmt.Errorf("downloaded %d bytes, want %d", downloaded, manifest.Size)
	}
	return verifyArchiveDigestSignature(pub, sum.Sum(nil), manifest.Signature)
}

func extractTarGzSafely(r io.Reader, dstDir string) error {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return err
	}
	defer gz.Close()

	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return err
	}
	root, err := os.OpenRoot(dstDir)
	if err != nil {
		return err
	}
	defer root.Close()

	tr := tar.NewReader(gz)
	var written int64
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		clean := path.Clean(hdr.Name)
		if !fs.ValidPath(clean) || clean == "." {
			return fmt.Errorf("invalid path in update archive: %q", hdr.Name)
		}
		target := filepath.FromSlash(clean)
		mode := fs.FileMode(hdr.Mode).Perm()
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := root.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := root.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			f, err := root.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode|0o200)
			if err != nil {
				return err
			}
			n, copyErr := io.Copy(f, io.LimitReader(tr, maxUnpackedBytes-written+1))
			written += n
			if copyErr == nil && written > maxUnpackedBytes {
				copyErr = fmt.Errorf("update archive unpacks to more than %d bytes", maxUnpackedBytes)
			}
			if copyErr == nil && runtime.GOOS != "windows" {
				copyErr = f.Chmod(mode)
			}
			if closeErr := f.Close(); copyErr == nil {
				copyErr = closeErr
			}
			if copyErr != nil {
				return copyErr
			}
		case tar.TypeSymlink:
			resolved := path.Join(path.Dir(clean), hdr.Linkname)
			if path.IsAbs(hdr.Linkname) || !fs.ValidPath(resolved) {
				return fmt.Errorf("update archive link %q points outside the app", hdr.Name)
			}
			if err := root.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			if err := root.Symlink(hdr.Linkname, target); err != nil {
				return err
			}
		case tar.TypeXHeader, tar.TypeXGlobalHeader:
			continue
		default:
			log.Printf("skipping unsupported tar entry %q (type %d)", hdr.Name, hdr.Typeflag)
		}
	}
}

func compareVersions(a, b string) int {
	a = strings.TrimPrefix(strings.TrimSpace(a), "v")
	b = strings.TrimPrefix(strings.TrimSpace(b), "v")
	a, _, _ = strings.Cut(a, "+")
	b, _, _ = strings.Cut(b, "+")
	ar, apre, _ := strings.Cut(a, "-")
	br, bpre, _ := strings.Cut(b, "-")
	if c := compareVersionFields(ar, br); c != 0 {
		return c
	}
	switch {
	case apre == bpre:
		return 0
	case apre == "":
		return 1
	case bpre == "":
		return -1
	default:
		return compareVersionFields(apre, bpre)
	}
}

func compareVersionFields(a, b string) int {
	af, bf := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(af) || i < len(bf); i++ {
		var x, y string
		if i < len(af) {
			x = af[i]
		}
		if i < len(bf) {
			y = bf[i]
		}
		if x == y {
			continue
		}
		if x == "" {
			return -1
		}
		if y == "" {
			return 1
		}
		xnum, ynum := isDecimalDigits(x), isDecimalDigits(y)
		switch {
		case xnum && ynum:
			return compareDecimalStrings(x, y)
		case xnum:
			return -1
		case ynum:
			return 1
		default:
			return strings.Compare(x, y)
		}
	}
	return 0
}

func isDecimalDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func compareDecimalStrings(a, b string) int {
	a, b = strings.TrimLeft(a, "0"), strings.TrimLeft(b, "0")
	if a == "" {
		a = "0"
	}
	if b == "" {
		b = "0"
	}
	if len(a) != len(b) {
		if len(a) < len(b) {
			return -1
		}
		return 1
	}
	return strings.Compare(a, b)
}
