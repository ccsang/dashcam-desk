package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

type Desktop struct {
	root, profile, node, origin string
	channel, desktopToken       string
	feedback                    desktopFeedback
	nativePlayer                reviewNativePlayer
	updater                     *appUpdaterManager
	lifetime                    context.Context
	releaseRuntime              func()
	onReadyQuit                 func()
	mu                          sync.Mutex
	snapshot                    json.RawMessage
	storeMu                     sync.Mutex
	pluginPicked                string
	pluginPickExpires           time.Time
}

func (d *Desktop) GetAppUpdateState(ctx context.Context) (AppUpdateState, error) {
	if _, err := d.caller(ctx); err != nil {
		return AppUpdateState{}, err
	}
	if d.updater == nil {
		return AppUpdateState{CurrentVersion: currentAppVersionString(), Status: "idle", UnavailableReason: "unsupported"}, nil
	}
	return d.updater.State(), nil
}

func (d *Desktop) CheckForAppUpdates(ctx context.Context) (AppUpdateState, error) {
	if _, err := d.caller(ctx); err != nil {
		return AppUpdateState{}, err
	}
	if d.updater == nil {
		return AppUpdateState{CurrentVersion: currentAppVersionString(), Status: "idle", UnavailableReason: "unsupported"}, nil
	}
	baseCtx := d.lifetime
	if baseCtx == nil {
		baseCtx = ctx
	}
	state, err := d.updater.Check(baseCtx, true)
	if err != nil {
		return state, nil
	}
	return state, nil
}

func (d *Desktop) CheckAppUpdatesIfDue(ctx context.Context) (AppUpdateState, error) {
	if _, err := d.caller(ctx); err != nil {
		return AppUpdateState{}, err
	}
	if d.updater == nil {
		return AppUpdateState{CurrentVersion: currentAppVersionString(), Status: "idle", UnavailableReason: "unsupported"}, nil
	}
	baseCtx := d.lifetime
	if baseCtx == nil {
		baseCtx = ctx
	}
	state, err := d.updater.CheckIfDue(baseCtx)
	if err != nil {
		return state, nil
	}
	return state, nil
}

func (d *Desktop) DownloadAppUpdate(ctx context.Context) (AppUpdateState, error) {
	if _, err := d.caller(ctx); err != nil {
		return AppUpdateState{}, err
	}
	if d.updater == nil {
		return AppUpdateState{}, errors.New("当前构建不支持在线更新")
	}
	return d.updater.StartDownload()
}

func (d *Desktop) CancelAppUpdate(ctx context.Context) (AppUpdateState, error) {
	if _, err := d.caller(ctx); err != nil {
		return AppUpdateState{}, err
	}
	if d.updater == nil {
		return AppUpdateState{}, nil
	}
	return d.updater.CancelDownload(), nil
}

func (d *Desktop) SetAutoCheckAppUpdates(ctx context.Context, enabled bool) (AppUpdateState, error) {
	if _, err := d.caller(ctx); err != nil {
		return AppUpdateState{}, err
	}
	if d.updater == nil {
		return AppUpdateState{}, nil
	}
	return d.updater.SetAutomaticChecks(enabled)
}

func (d *Desktop) RelaunchToApplyUpdate(ctx context.Context) (bool, error) {
	if _, err := d.caller(ctx); err != nil {
		return false, err
	}
	if d.updater == nil {
		return false, errors.New("更新服务不可用")
	}
	return d.updater.RelaunchToApply(d.prepareClose, func() {
		if d.onReadyQuit != nil {
			d.onReadyQuit()
		}
		if d.releaseRuntime != nil {
			d.releaseRuntime()
		}
	})
}

func (d *Desktop) caller(ctx context.Context) (*mygo.Window, error) {
	page := mygo.CallerPage(ctx)
	window := mygo.CallerWindow(ctx)
	if page == nil || window == nil || !d.isLocalOrigin(page.URL()) {
		return nil, errors.New("桌面操作只允许从证据台窗口发起")
	}
	return window, nil
}

func (d *Desktop) isLocalOrigin(raw string) bool {
	return readyLine.MatchString("EVIDENCE_LOCAL_SERVER_READY "+d.origin+"/") && isOrigin(raw, d.origin)
}

func validAbsolutePath(path string) bool {
	return filepath.IsAbs(path) && len(path) <= 4096 && !strings.ContainsRune(path, 0)
}

func canonicalDirectory(path string) (string, error) {
	if !validAbsolutePath(path) {
		return "", errors.New("请选择有效的绝对目录。")
	}
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(canonical); err != nil || !info.IsDir() {
		return "", errors.New("所选路径必须是目录")
	}
	return canonical, nil
}

func equalLocalPath(a, b string) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

func (d *Desktop) directory(path string) (string, error) {
	canonical, err := canonicalDirectory(path)
	if err != nil {
		return "", err
	}
	if d.channel != "production" && !equalLocalPath(canonical, d.profile) && !d.insideProfile(canonical) {
		return "", errors.New("原型只允许使用试用资料目录")
	}
	return canonical, nil
}

func (d *Desktop) insideProfile(path string) bool {
	prefix := d.profile + string(filepath.Separator)
	if runtime.GOOS == "windows" {
		return strings.HasPrefix(strings.ToLower(path), strings.ToLower(prefix))
	}
	return strings.HasPrefix(path, prefix)
}

func (d *Desktop) profileExports() (string, error) {
	exports, err := canonicalDirectory(filepath.Join(d.profile, "exports"))
	if err != nil {
		return "", err
	}
	if !d.insideProfile(exports) {
		return "", errors.New("导出目录必须位于应用资料目录内。")
	}
	return exports, nil
}

func (d *Desktop) ChooseDirectory(ctx context.Context, purpose string) (*string, error) {
	window, err := d.caller(ctx)
	if err != nil {
		return nil, err
	}
	title, start := "选择试用目录", d.profile
	switch purpose {
	case "source":
		title, start = "选择素材目录", filepath.Join(d.profile, "workspace", "samples")
		if d.channel == "production" {
			title, start = "选择行车记录仪素材目录", ""
		}
	case "credentials":
		title = "选择本地凭据目录"
		if d.channel == "production" {
			start = ""
		}
	case "":
		if d.channel == "production" {
			title, start = "选择保存目录", filepath.Join(d.profile, "exports")
		}
	default:
		return nil, errors.New("不支持的目录选择用途")
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: window, Title: title, Directory: true,
		DefaultPath: start, ButtonLabel: "选择", CreateDirectories: d.channel == "production" && purpose != "credentials",
	})
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	chosen, err := d.directory(paths[0])
	if err != nil {
		return nil, err
	}
	if d.channel != "production" && chosen == d.profile {
		return nil, errors.New("请选择试用资料内的子文件夹")
	}
	return &chosen, nil
}

func (d *Desktop) ChooseMediaFiles(ctx context.Context) ([]string, error) {
	window, err := d.caller(ctx)
	if err != nil {
		return nil, err
	}
	title, start := "选择行车记录仪视频或照片", ""
	if d.channel != "production" {
		title, start = "选择试用视频或照片", filepath.Join(d.profile, "workspace", "samples")
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:      window,
		Title:       title,
		DefaultPath: start,
		ButtonLabel: "选择",
		Multiple:    true,
		Filters: []mygo.FileFilter{{
			Name:       "行车记录仪素材",
			Extensions: []string{"mp4", "mov", "mkv", "avi", "ts", "mts", "m4v", "jpg", "jpeg", "png"},
		}},
	})
	if err != nil || len(paths) == 0 {
		return []string{}, err
	}
	chosen := make([]string, 0, len(paths))
	for _, raw := range paths {
		if !validAbsolutePath(raw) {
			return nil, errors.New("请选择有效的绝对文件路径。")
		}
		info, statErr := os.Lstat(raw)
		if statErr != nil {
			return nil, statErr
		}
		if info.IsDir() || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return nil, errors.New("不能选择目录或符号链接作为媒体文件。")
		}
		actual, evalErr := filepath.EvalSymlinks(raw)
		if evalErr != nil {
			return nil, evalErr
		}
		if d.channel != "production" && !d.insideProfile(actual) {
			return nil, errors.New("试用只允许选择试用资料内的文件。")
		}
		chosen = append(chosen, actual)
	}
	return chosen, nil
}

func (d *Desktop) ChoosePluginPackage(ctx context.Context, kind string) (*string, error) {
	window, err := d.caller(ctx)
	if err != nil {
		return nil, err
	}
	options := mygo.OpenDialogOptions{Parent: window, Title: "导入插件包", ButtonLabel: "选择"}
	if d.channel == "test" {
		options.DefaultPath = d.profile
	}
	switch kind {
	case "directory":
		options.Directory = true
	case "zip":
		options.Filters = []mygo.FileFilter{{Name: "ZIP", Extensions: []string{"zip"}}}
	default:
		return nil, errors.New("请选择 ZIP 或插件目录。")
	}
	paths, err := mygo.Dialog.Open(options)
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	path := paths[0]
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if (options.Directory && !info.IsDir()) || (!options.Directory && !info.Mode().IsRegular()) {
		return nil, errors.New("插件包不能是链接或特殊文件。")
	}
	actual, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil, err
	}
	if d.channel == "test" && (!d.insideProfile(actual) || actual == d.profile) {
		return nil, errors.New("请选择试用资料目录内的插件包。")
	}
	d.mu.Lock()
	d.pluginPicked, d.pluginPickExpires = path, time.Now().Add(15*time.Minute)
	d.mu.Unlock()
	return &path, nil
}

var pluginActionPath = regexp.MustCompile(`^/[a-z0-9]+(?:[.-][a-z0-9]+)+/(state|test|rollback)$`)
var pluginSourceItemPath = regexp.MustCompile(`^/sources/[a-z0-9][a-z0-9_-]{1,47}$`)

func parsePluginMarketRoute(rawPath, method string) (string, string, bool) {
	pathOnly, rawQuery, hasQuery := strings.Cut(rawPath, "?")
	if hasQuery {
		if pathOnly != "/catalog" || method != http.MethodGet || len(rawQuery) > 512 {
			return "", "", false
		}
		values, err := url.ParseQuery(rawQuery)
		if err != nil {
			return "", "", false
		}
		cleanQuery := url.Values{}
		for key, list := range values {
			switch key {
			case "q", "point", "source":
				if len(list) > 0 && len(list[0]) <= 160 {
					cleanQuery.Set(key, list[0])
				}
			default:
				return "", "", false
			}
		}
		encoded := cleanQuery.Encode()
		if encoded != "" {
			return pathOnly, "?" + encoded, true
		}
		return pathOnly, "", true
	}
	allowed := (pathOnly == "" && method == http.MethodGet) ||
		(pathOnly == "/install" && method == http.MethodPost) ||
		(pathOnly == "/order" && method == http.MethodPut) ||
		(pathOnly == "/default" && method == http.MethodPut) ||
		(pathOnly == "/catalog" && method == http.MethodGet) ||
		((pathOnly == "/catalog/refresh" || pathOnly == "/catalog/preview" || pathOnly == "/catalog/install" ||
			pathOnly == "/catalog/license/activate" || pathOnly == "/catalog/license/verify" ||
			pathOnly == "/catalog/license/clear" || pathOnly == "/catalog/apply") && method == http.MethodPost) ||
		(pathOnly == "/sources" && (method == http.MethodGet || method == http.MethodPost)) ||
		(pluginSourceItemPath.MatchString(pathOnly) && (method == http.MethodPut || method == http.MethodDelete)) ||
		(strings.HasSuffix(pathOnly, "/rollback") && pluginActionPath.MatchString(pathOnly) && method == http.MethodPost) ||
		(!strings.HasSuffix(pathOnly, "/rollback") && pluginActionPath.MatchString(pathOnly) && (method == http.MethodPost || method == http.MethodPut || method == http.MethodDelete))
	if !allowed {
		return "", "", false
	}
	return pathOnly, "", true
}

func decodeStrictJSON(raw json.RawMessage, target any, exactKeys ...string) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		trimmed = []byte("{}")
	}
	if len(exactKeys) > 0 {
		var rawMap map[string]json.RawMessage
		if err := json.Unmarshal(trimmed, &rawMap); err != nil {
			return err
		}
		allowed := make(map[string]struct{}, len(exactKeys))
		for _, key := range exactKeys {
			allowed[key] = struct{}{}
		}
		for key := range rawMap {
			if _, ok := allowed[key]; !ok {
				return errors.New("unexpected JSON key")
			}
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if decoder.More() {
		return errors.New("unexpected trailing JSON content")
	}
	return nil
}

func reencodePluginMarketBody(cleanPath, method string, raw json.RawMessage) ([]byte, string, string, error) {
	if method == http.MethodGet || method == http.MethodDelete {
		return nil, "", "", nil
	}
	switch {
	case cleanPath == "/install":
		var payload struct {
			Path        string  `json:"path"`
			ContentHash *string `json:"contentHash,omitempty"`
		}
		if err := decodeStrictJSON(raw, &payload, "path", "contentHash"); err != nil || payload.Path == "" {
			return nil, "", "", errors.New("请选择插件包。")
		}
		encoded, err := json.Marshal(payload)
		var hash string
		if payload.ContentHash != nil {
			hash = *payload.ContentHash
		}
		return encoded, payload.Path, hash, err
	case cleanPath == "/order":
		var payload struct {
			Point string   `json:"point"`
			IDs   []string `json:"ids"`
		}
		if err := decodeStrictJSON(raw, &payload, "point", "ids"); err != nil || payload.Point == "" || payload.IDs == nil {
			return nil, "", "", errors.New("插件排序参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/default":
		var payload struct {
			Point    string  `json:"point"`
			PluginID *string `json:"pluginId"`
		}
		if err := decodeStrictJSON(raw, &payload, "point", "pluginId"); err != nil || payload.Point == "" {
			return nil, "", "", errors.New("默认插件参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/catalog/refresh":
		var payload struct {
			SourceID *string `json:"sourceId,omitempty"`
		}
		if err := decodeStrictJSON(raw, &payload, "sourceId"); err != nil {
			return nil, "", "", errors.New("目录刷新参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/catalog/preview":
		var payload struct {
			SourceID string  `json:"sourceId"`
			PluginID string  `json:"pluginId"`
			Version  *string `json:"version,omitempty"`
		}
		if err := decodeStrictJSON(raw, &payload, "sourceId", "pluginId", "version"); err != nil || payload.SourceID == "" || payload.PluginID == "" {
			return nil, "", "", errors.New("目录预览参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/catalog/install":
		var payload struct {
			SourceID            string  `json:"sourceId"`
			PluginID            string  `json:"pluginId"`
			Version             *string `json:"version,omitempty"`
			ExpectedContentHash string  `json:"expectedContentHash"`
		}
		if err := decodeStrictJSON(raw, &payload, "sourceId", "pluginId", "version", "expectedContentHash"); err != nil || payload.SourceID == "" || payload.PluginID == "" || payload.ExpectedContentHash == "" {
			return nil, "", "", errors.New("在线插件安装参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/catalog/license/activate":
		var payload struct {
			SourceID string `json:"sourceId"`
			PluginID string `json:"pluginId"`
			Code     string `json:"code"`
		}
		if err := decodeStrictJSON(raw, &payload, "sourceId", "pluginId", "code"); err != nil || payload.SourceID == "" || payload.PluginID == "" || payload.Code == "" {
			return nil, "", "", errors.New("激活码参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/catalog/license/verify":
		var payload struct {
			SourceID *string `json:"sourceId,omitempty"`
			PluginID string  `json:"pluginId"`
		}
		if err := decodeStrictJSON(raw, &payload, "sourceId", "pluginId"); err != nil || payload.PluginID == "" {
			return nil, "", "", errors.New("核验授权参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/catalog/license/clear":
		var payload struct {
			PluginID string `json:"pluginId"`
		}
		if err := decodeStrictJSON(raw, &payload, "pluginId"); err != nil || payload.PluginID == "" {
			return nil, "", "", errors.New("清除授权参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/catalog/apply":
		var payload struct {
			SourceID string `json:"sourceId"`
			PluginID string `json:"pluginId"`
			Contact  string `json:"contact"`
			Purpose  string `json:"purpose"`
		}
		if err := decodeStrictJSON(raw, &payload, "sourceId", "pluginId", "contact", "purpose"); err != nil || payload.SourceID == "" || payload.PluginID == "" || payload.Contact == "" || payload.Purpose == "" {
			return nil, "", "", errors.New("授权申请参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case cleanPath == "/sources" || pluginSourceItemPath.MatchString(cleanPath):
		var payload struct {
			ID            *string  `json:"id,omitempty"`
			Name          *string  `json:"name,omitempty"`
			URL           *string  `json:"url,omitempty"`
			TrustedKeyIDs []string `json:"trustedKeyIds,omitempty"`
			Enabled       *bool    `json:"enabled,omitempty"`
		}
		if err := decodeStrictJSON(raw, &payload, "id", "name", "url", "trustedKeyIds", "enabled"); err != nil {
			return nil, "", "", errors.New("目录源参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case strings.HasSuffix(cleanPath, "/test"):
		var payload struct {
			Config  map[string]any    `json:"config,omitempty"`
			Secrets map[string]string `json:"secrets,omitempty"`
		}
		if err := decodeStrictJSON(raw, &payload, "config", "secrets"); err != nil {
			return nil, "", "", errors.New("插件测试参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case strings.HasSuffix(cleanPath, "/state"):
		var payload struct {
			Enabled        *bool             `json:"enabled,omitempty"`
			ContentHash    *string           `json:"contentHash,omitempty"`
			Config         map[string]any    `json:"config,omitempty"`
			ConfigRevision *int              `json:"configRevision,omitempty"`
			Secrets        map[string]string `json:"secrets,omitempty"`
		}
		if err := decodeStrictJSON(raw, &payload, "enabled", "contentHash", "config", "configRevision", "secrets"); err != nil {
			return nil, "", "", errors.New("插件更新参数无效。")
		}
		encoded, err := json.Marshal(payload)
		return encoded, "", "", err
	case strings.HasSuffix(cleanPath, "/rollback"):
		return []byte("{}"), "", "", nil
	default:
		return nil, "", "", errors.New("不支持此插件操作。")
	}
}

func (d *Desktop) PluginMarketRequest(ctx context.Context, path, method string, body json.RawMessage) (json.RawMessage, error) {
	if _, err := d.caller(ctx); err != nil {
		return nil, err
	}
	if d.desktopToken == "" || len(body) > 64*1024 {
		return nil, errors.New("插件操作不可用。")
	}
	cleanPath, querySuffix, ok := parsePluginMarketRoute(path, method)
	if !ok {
		return nil, errors.New("不支持此插件操作。")
	}
	encodedBody, installPath, installHash, err := reencodePluginMarketBody(cleanPath, method, body)
	if err != nil {
		return nil, err
	}
	if cleanPath == "/install" {
		d.mu.Lock()
		picked := installPath != "" && installPath == d.pluginPicked && time.Now().Before(d.pluginPickExpires)
		d.mu.Unlock()
		if !picked {
			return nil, errors.New("请通过窗口重新选择此插件包。")
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	var bodyReader io.Reader
	if len(encodedBody) > 0 {
		bodyReader = bytes.NewReader(encodedBody)
	}
	request, err := http.NewRequestWithContext(ctx, method, d.origin+"/api/local/plugins"+cleanPath+querySuffix, bodyReader)
	if err != nil {
		return nil, errors.New("无法发起插件操作。")
	}
	if len(encodedBody) > 0 {
		request.Header.Set("Content-Type", "application/json")
	}
	request.Header.Set("Origin", d.origin)
	request.Header.Set("X-Accidant-Desktop-Token", d.desktopToken)
	response, err := localHTTP.Do(request)
	if err != nil {
		return nil, errors.New("插件服务不可用或请求超时。")
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 2*1024*1024+1))
	if err != nil || len(data) > 2*1024*1024 || !json.Valid(data) {
		return nil, errors.New("插件服务响应无效。")
	}
	if response.StatusCode != http.StatusOK {
		var failure struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(data, &failure) == nil && failure.Error.Message != "" {
			return nil, errors.New(failure.Error.Message)
		}
		return nil, errors.New("插件操作未完成。")
	}
	if cleanPath == "/install" && installHash != "" {
		d.mu.Lock()
		if d.pluginPicked == installPath {
			d.pluginPicked = ""
		}
		d.mu.Unlock()
	}
	return data, nil
}

func validateExternalHTTPSURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 2048 {
		return "", errors.New("外部链接无效或超出长度限制。")
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("外部链接包含非法控制字符。")
		}
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.Host == "" || parsed.User != nil {
		return "", errors.New("仅允许通过浏览器打开标准 HTTPS 链接。")
	}
	return parsed.String(), nil
}

func (d *Desktop) OpenExternalUrl(ctx context.Context, rawURL string) error {
	if _, err := d.caller(ctx); err != nil {
		return err
	}
	cleanURL, err := validateExternalHTTPSURL(rawURL)
	if err != nil {
		return err
	}
	return mygo.Shell.OpenExternal(cleanURL)
}

func (d *Desktop) OpenPrivacySettings(ctx context.Context) error {
	if _, err := d.caller(ctx); err != nil {
		return err
	}
	if d.channel != "production" {
		return errors.New("仅正式版可以打开 macOS 隐私设置。")
	}
	return openSystemPrivacySettings()
}

func (d *Desktop) RevealExportFolder(ctx context.Context, path string) error {
	if _, err := d.caller(ctx); err != nil {
		return err
	}
	if d.channel == "production" {
		var err error
		path, err = d.knownExportDirectory(ctx, path)
		if err != nil {
			return err
		}
	}
	canonical, err := d.directory(path)
	if err != nil {
		return err
	}
	if d.channel == "production" && !equalLocalPath(canonical, path) {
		return errors.New("导出目录已移动或包含链接。")
	}
	return mygo.Shell.OpenPath(canonical)
}

func (d *Desktop) knownExportDirectory(ctx context.Context, path string) (string, error) {
	if !validAbsolutePath(path) {
		return "", errors.New("导出文件夹路径无效。")
	}
	if d.desktopToken == "" {
		return "", errors.New("本地服务不可用，请重启证据台。")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	body, err := json.Marshal(map[string]string{"directory": path})
	if err != nil {
		return "", err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, d.origin+"/api/local/desktop/export-folder", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Accidant-Desktop-Token", d.desktopToken)
	response, err := localHTTP.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	var result struct {
		Directory string `json:"directory"`
		Error     struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&result); err == nil {
		if response.StatusCode == http.StatusOK && result.Directory != "" {
			return result.Directory, nil
		}
		if result.Error.Message != "" {
			return "", errors.New(result.Error.Message)
		}
	}
	return "", errors.New("无法打开导出文件夹。")
}

func (d *Desktop) GetAmapSettings(ctx context.Context) (amapSettingsStatus, error) {
	return d.amapSettings(ctx, http.MethodGet, nil)
}

func (d *Desktop) SaveAmapSettings(ctx context.Context, key string) (amapSettingsStatus, error) {
	if len(key) > 256 {
		return amapSettingsStatus{}, errors.New("高德 Web 服务 API Key 无效。")
	}
	body, err := json.Marshal(map[string]string{"key": key})
	if err != nil {
		return amapSettingsStatus{}, errors.New("无法保存高德地图设置。")
	}
	return d.amapSettings(ctx, http.MethodPut, body)
}

type amapSettingsStatus struct {
	Configured bool `json:"configured"`
}

func (d *Desktop) amapSettings(ctx context.Context, method string, body []byte) (amapSettingsStatus, error) {
	var status amapSettingsStatus
	if _, err := d.caller(ctx); err != nil {
		return status, err
	}
	if d.channel != "production" || d.profile == "" || d.desktopToken == "" {
		return status, errors.New("高德地图设置不可用。")
	}
	failure := errors.New("无法读取高德地图设置。")
	if method == http.MethodPut {
		failure = errors.New("无法保存高德地图设置。")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, method, d.origin+"/api/local/desktop/amap-settings", bytes.NewReader(body))
	if err != nil {
		return status, failure
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Accidant-Desktop-Token", d.desktopToken)
	response, err := localHTTP.Do(request)
	if err != nil {
		return status, failure
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(response.Body, 1024)).Decode(&status) != nil {
		return amapSettingsStatus{}, failure
	}
	return status, nil
}

func (d *Desktop) prepareArchiveDownload(event *mygo.DownloadEvent) {
	address, err := url.Parse(event.URL)
	if err != nil || !d.isLocalOrigin(event.URL) ||
		!validArchiveDownloadPath(address.Path) || !strings.EqualFold(filepath.Ext(event.SuggestedName), ".zip") {
		event.PreventDefault()
		return
	}
	exports, err := d.profileExports()
	if err != nil {
		event.PreventDefault()
		return
	}
	download, err := os.MkdirTemp(exports, "archive-")
	if err != nil {
		event.PreventDefault()
		return
	}
	event.Path = filepath.Join(download, filepath.Base(event.SuggestedName))
}

func (d *Desktop) CacheRecoveryDraft(ctx context.Context, value json.RawMessage) (bool, error) {
	if _, err := d.caller(ctx); err != nil {
		return false, err
	}
	if len(value) > 2*1024*1024 {
		return false, errors.New("恢复草稿过大")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if bytes.Equal(value, []byte("null")) {
		d.snapshot = nil
	} else {
		d.snapshot = bytes.Clone(value)
	}
	return true, nil
}

// The Node helper reuses the established recovery envelope and filesystem writer.
// Serializing the small preference operations also avoids lost updates.
func (d *Desktop) store(ctx context.Context, action string, input json.RawMessage) (json.RawMessage, error) {
	if len(input) > 2*1024*1024 {
		return nil, errors.New("桌面操作请求过大")
	}
	d.storeMu.Lock()
	defer d.storeMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, d.node, filepath.Join(d.root, "desktop", "mygo", "store.mjs"), d.profile, action)
	command.Dir = d.root
	command.Env = storeSubprocessEnv()
	configureSubprocess(command)
	command.Stdin = bytes.NewReader(input)
	output, err := command.Output()
	if err != nil {
		return nil, errors.New("试用资料读写失败")
	}
	return json.RawMessage(output), nil
}

func (d *Desktop) Store(ctx context.Context, action string, input json.RawMessage) (json.RawMessage, error) {
	if _, err := d.caller(ctx); err != nil {
		return nil, err
	}
	switch action {
	case "preferences-get", "preferences-set", "library-get", "library-set", "recovery-list", "recovery-read", "recovery-persist", "recovery-delete":
		return d.store(ctx, action, input)
	default:
		return nil, errors.New("不支持的桌面操作")
	}
}

func (d *Desktop) prepareClose(window *mygo.Window) bool {
	page := window.Page()
	deadline := time.Now().Add(7 * time.Second)
	ctx, cancel := context.WithDeadline(context.Background(), deadline.Add(time.Second))
	defer cancel()
	response, err := page.EvalContext(ctx, fmt.Sprintf(`window.__evidenceMyGoClose?.request({requestId: %q, deadlineAt: %d, reason: 'application-close'})`,
		fmt.Sprint(deadline.UnixNano()), deadline.UnixMilli()))
	result, _ := response.(map[string]any)
	if err == nil && result["status"] == "saved" {
		acknowledgeClose(page, "saved", "")
		return true
	}
	d.mu.Lock()
	recovery := d.snapshot
	d.mu.Unlock()
	if result["status"] == "failed" && result["eventId"] != nil && result["draft"] != nil {
		if raw, encodeErr := json.Marshal(map[string]any{"eventId": result["eventId"], "draft": result["draft"]}); encodeErr == nil {
			recovery = raw
		}
	}
	if len(recovery) == 0 {
		_, _ = mygo.Dialog.Message(mygo.MessageOptions{
			Parent: window, Type: mygo.MessageWarning, Message: "无法确认复核草稿已保存",
			Detail: "请返回窗口，确认保存状态后再关闭。", Buttons: []string{"返回"},
		})
		return false
	}
	answer, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent: window, Type: mygo.MessageWarning, Message: "复核草稿尚未保存",
		Buttons: []string{"继续编辑", "保存恢复草稿并关闭"},
	})
	if err != nil || answer.Button != 1 {
		return false
	}
	saved, err := d.store(context.Background(), "recovery-persist", recovery)
	if err != nil {
		_, _ = mygo.Dialog.Message(mygo.MessageOptions{Parent: window, Type: mygo.MessageError, Message: "恢复草稿保存失败。窗口已保留。"})
		return false
	}
	var envelope struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(saved, &envelope) != nil || envelope.ID == "" {
		return false
	}
	acknowledgeClose(page, "recovery", envelope.ID)
	return true
}

func acknowledgeClose(page *mygo.Page, status, id string) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_, _ = page.EvalContext(ctx, fmt.Sprintf(`window.__evidenceMyGoClose?.accepted({status: %q, recoveryId: %q})`, status, id))
}

type smokeMedia struct {
	Directory   string `json:"directory"`
	VideoSize   int    `json:"videoSize"`
	VideoPrefix []byte `json:"videoPrefix"`
	JPEG        []byte `json:"jpeg"`
}

func createSmokeMedia(ctx context.Context, profile string) (smokeMedia, error) {
	directory := filepath.Join(profile, "workspace", "samples")
	video := filepath.Join(directory, "20260905_120000.MP4")
	photo := filepath.Join(directory, "20260905_120002.JPG")
	secondPhoto := filepath.Join(directory, "20260905_120003.JPG")
	ffmpeg := func(args ...string) ([]byte, error) {
		command := exec.CommandContext(ctx, "ffmpeg", append([]string{"-v", "error", "-nostdin"}, args...)...)
		command.Stderr = os.Stderr
		return command.Output()
	}
	if _, err := ffmpeg("-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=4", "-c:v", "libx264", video); err != nil {
		return smokeMedia{}, err
	}
	if _, err := ffmpeg("-f", "lavfi", "-i", "color=gray:s=160x90", "-frames:v", "1", photo); err != nil {
		return smokeMedia{}, err
	}
	if _, err := ffmpeg("-f", "lavfi", "-i", "color=white:s=160x90", "-frames:v", "1", secondPhoto); err != nil {
		return smokeMedia{}, err
	}
	// Decode by frame index to independently check the server's time-based seek.
	jpeg, err := ffmpeg("-i", video, "-vf", `select=eq(n\,60)`, "-frames:v", "1", "-q:v", "2", "-f", "image2pipe", "pipe:1")
	if err != nil {
		return smokeMedia{}, err
	}
	original, err := os.ReadFile(video)
	if err != nil {
		return smokeMedia{}, err
	}
	if len(original) < 32 || len(jpeg) == 0 {
		return smokeMedia{}, errors.New("合成视频或参考帧不完整")
	}
	return smokeMedia{Directory: directory, VideoSize: len(original), VideoPrefix: original[:32], JPEG: jpeg}, nil
}

func smokeWindow(page *mygo.Page, fixture smokeMedia) error {
	input, err := json.Marshal(fixture)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	_, err = page.EvalContext(ctx, "const fixture = "+string(input)+";\n"+`
		const loaded = () => document.querySelector('#root')?.children.length && window.__evidenceMyGoClose?.hasHandler();
		for (let i = 0; i < 60 && !loaded(); i++) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		const desktop = window.evidenceDesktop;
		const response = await fetch('/api/local/health');
		if (!response.ok || desktop?.channel !== 'test' || !loaded()) {
			throw new Error('React、隔离桥接或本地 API 未启动');
		}
		const egressBlocked = await fetch('http://203.0.113.1/mygo-smoke-egress-check').then(() => false, () => true);
		if (!egressBlocked) {
			throw new Error('WebView 非回环出站未被阻断');
		}
		await desktop.getPreferences();
		if (await desktop.readClipboardImage() !== null ||
			await desktop.notifyExport({success: true, label: '冒烟验证'}) !== false) {
			throw new Error('冒烟窗口的剪贴板或通知隔离失效');
		}
		const post = (path, body) => fetch(path, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
		});
		const matchesBytes = (buffer, base64) => {
			const expected = atob(base64);
			const actual = new Uint8Array(buffer);
			return actual.length === expected.length && actual.every((byte, i) => byte === expected.charCodeAt(i));
		};
        const probed = await post('/api/local/imports/probe', {directory: fixture.directory});
        if (!probed.ok || !(await probed.json()).choices?.length) throw new Error('设备探测或 WebView 会话不可用');
        const rejected = await fetch('/api/local/plugins/builtin.source.vantrue/state', {
            method:'PUT',headers:{'content-type':'application/json','x-accidant-plugin-action':'1'},body:'{"enabled":false}',
        });
        if (rejected.status !== 403) throw new Error('插件设置未拒绝无令牌请求');
        const marketData = await desktop.pluginMarketRequest('', 'GET');
        if (!marketData.plugins?.some(plugin => plugin.id === 'builtin.geo.amap' && plugin.status === 'pending'))
            throw new Error('插件市场或原生接口未就绪');
        const waitFor = async (predicate, message) => {
            for (let i = 0; i < 70; i++) {
                const value = predicate();
                if (value) return value;
                await new Promise(resolve => setTimeout(resolve, 70));
            }
            throw new Error(message);
        };
        const textButton = (root, text) => [...root.querySelectorAll('button')].find(button => button.textContent.trim() === text);
        (await waitFor(() => textButton(document.querySelector('[aria-label="主导航"]') ?? document, '插件链路'), '没有插件链路入口')).click();
        const chainView = await waitFor(() => document.querySelector('[aria-label="插件处理链路"]'), '插件链路页面未显示');
        (await waitFor(() => textButton(chainView, '插件市场'), '插件市场入口未显示')).click();
        const market = await waitFor(() => document.querySelector('[aria-label="插件与市场"]'), '市场页面未显示');
        if (!['全部','内置','本地'].every(label => textButton(market, label)) || !market.querySelector('[aria-label="插件类型"]'))
            throw new Error('插件分类不完整');
        const amap = await waitFor(() => [...market.querySelectorAll('button')].find(button => button.textContent.includes('高德地图')), '高德插件未渲染');
        amap.click();
        const field = await waitFor(() => market.querySelector('input[type=password]'), '高德密钥输入框未出现');
        const setField = value => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
            field.dispatchEvent(new Event('input', {bubbles:true}));
        };
        setField('mygo-smoke-synthetic');
        field.focus();
        const test = textButton(market, '测试可用性');
        test.dispatchEvent(new MouseEvent('mousedown', {bubbles:true,cancelable:true}));
        test.click();
        await waitFor(() => market.querySelector('output')?.textContent.includes('隔离测试'), '测试失败的行内提示未出现');
        if (field.value !== 'mygo-smoke-synthetic' || field !== document.activeElement)
            throw new Error('插件探测丢失草稿或焦点');
        textButton(market, '保存').click();
        await waitFor(() => {
            const saved = market.querySelector('input[type=password]');
            return saved && saved.value === '' && saved.placeholder === '已配置';
        }, '成功保存后未清空密钥输入');

        (await waitFor(() => textButton(document.querySelector('[aria-label="主导航"]') ?? document, '设置'), '没有设置入口')).click();
        const settingsSection = await waitFor(() => [...document.querySelectorAll('section')].find(section =>
            !section.hidden && [...section.querySelectorAll('h2')].some(heading => heading.textContent.trim() === '插件设置')),
            '设置页插件设置卡片未显示');
        if (settingsSection.textContent.includes('平台提交登录')) {
            throw new Error('设置页仍存在重复的全局平台提交登录卡片');
        }
        (await waitFor(() => textButton(settingsSection, '打开插件设置'), '打开插件设置按钮未显示')).click();
        await waitFor(() => document.querySelector('[aria-label="插件与市场"]'), '从设置页打开插件市场失败');

		const scanResponse = await post('/api/local/scan', { directory: fixture.directory, timeOffsetSeconds: 0 });
		if (!scanResponse.ok) throw new Error('合成素材导入失败，HTTP ' + scanResponse.status);
		const scan = await scanResponse.json();
		const event = scan.events?.find(item => item.match?.eventOffsetSeconds === 2);
		const secondEvent = scan.events?.find(item => item.match?.eventOffsetSeconds === 3);
		const video = event?.match?.video;
		if (scan.stats?.photos !== 2 || scan.stats?.videos !== 1 || scan.stats?.matched !== 2 ||
			scan.events.length !== 2 || !secondEvent?.id || !video?.id || !video.fingerprint || !video.streamUrl ||
			video.durationSeconds !== 4) {
			throw new Error('合成双案照片和视频未正确配对');
		}

		const range = await fetch(video.streamUrl, {headers: {Range: 'bytes=0-31'}});
		if (range.status !== 206 || range.headers.get('content-range') !== 'bytes 0-31/' + fixture.videoSize ||
			!matchesBytes(await range.arrayBuffer(), fixture.videoPrefix)) {
			throw new Error('原片 Range 响应未返回预期的 32 个字节，HTTP ' + range.status);
		}

		const timeline = await post('/api/local/frame-timeline', {videoId: video.id});
		if (!timeline.ok) throw new Error('无法读取帧时间表，HTTP ' + timeline.status);
		const {videoId, offsets} = await timeline.json();
		if (videoId !== video.id || !Array.isArray(offsets) || offsets.length !== 120 ||
			!offsets.every((time, i) => Number.isFinite(time) && Math.abs(time - i / 30) < 0.00001)) {
			throw new Error('原片帧时间表与合成视频不一致');
		}

		const query = new URLSearchParams({offset: String(event.match.eventOffsetSeconds + 0.01), source: video.fingerprint, snap: 'previous'});
		const frame = await fetch('/api/local/frame/' + encodeURIComponent(video.id) + '?' + query);
		if (!frame.ok || frame.headers.get('content-type') !== 'image/jpeg' ||
			!matchesBytes(await frame.arrayBuffer(), fixture.jpeg)) {
			throw new Error('精确 JPEG 与 FFmpeg 第 60 号原帧不一致，HTTP ' + frame.status);
		}

		(await waitFor(() => textButton(document.querySelector('[aria-label="主导航"]') ?? document, '案件库'), '没有案件库入口')).click();
		const library = await waitFor(() => document.querySelector('[aria-label="案件库"]'), '案件库页面未显示');
		(await waitFor(() => library.querySelector('[aria-label="刷新案件库"]'), '刷新案件库按钮未显示')).click();
		const caseButtons = await waitFor(() => {
			const buttons = [...library.querySelectorAll('tr.mygo-case-row button.mygo-case-name')];
			return buttons.length === 2 ? buttons : null;
		}, '案件库未显示两条合成案件');
		caseButtons[0].click();
		await waitFor(() => document.querySelector('[title="队列位置"]')?.textContent?.trim() === '1 / 2', '未进入第 1 条案件研判工作台');
		const nextBtn = await waitFor(() => {
			const btn = textButton(document, '下一个待研判');
			return btn && !btn.disabled ? btn : null;
		}, '下一个待研判按钮不可用');
		nextBtn.click();
		await waitFor(() => document.querySelector('[title="队列位置"]')?.textContent?.trim() === '2 / 2', '未切换到第 2 条案件');
		await waitFor(() => {
			const btn = textButton(document, '已无待研判');
			return btn?.disabled ? btn : null;
		}, '切到末案后未显示已无待研判禁用状态');
		(await waitFor(() => document.querySelector('[aria-label="返回案件库"]'), '返回案件库按钮未显示')).click();
		await waitFor(() => document.querySelector('[aria-label="案件库"]') && !document.querySelector('[aria-label="返回案件库"]'), '未能从研判工作台返回案件库');

		const draft = await desktop.persistRecoveryDraft({eventId: 'mygo-smoke', draft: {smoke: true}});
		try {
			const recovered = await desktop.readRecoveryDraft(draft.id);
			if (recovered.eventId !== 'mygo-smoke' || recovered.draft.smoke !== true) throw new Error('恢复草稿不一致');
		} finally {
			await desktop.deleteRecoveryDraft(draft.id);
		}
	`)
	return err
}
