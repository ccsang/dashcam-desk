package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestCompareVersions(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"0.2.2", "0.2.2", 0},
		{"v0.2.3", "0.2.2", 1},
		{"0.2.2", "0.2.10", -1},
		{"0.2.2-beta.1", "0.2.2", -1},
		{"0.2.2", "0.2.2-beta.1", 1},
		{"0.2.2-beta.2", "0.2.2-beta.10", -1},
		{"1.0.0", "0.9.9", 1},
	}
	for _, tc := range cases {
		if got := compareVersions(tc.a, tc.b); got != tc.want {
			t.Fatalf("compareVersions(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func TestIsAllowedUpdateURL(t *testing.T) {
	for _, raw := range []string{
		"https://github.com/ccsang/dashcam-desk/releases/latest/download/update-darwin-arm64.json",
		"http://127.0.0.1:8080/update.json",
		"http://localhost:9000/archive.tar.gz",
	} {
		if _, err := isAllowedUpdateURL(raw); err != nil {
			t.Fatalf("isAllowedUpdateURL(%q) unexpected error: %v", raw, err)
		}
	}
	for _, raw := range []string{
		"http://example.com/update.json",
		"ftp://example.com/update.tar.gz",
		"file:///etc/passwd",
		"",
	} {
		if _, err := isAllowedUpdateURL(raw); err == nil {
			t.Fatalf("isAllowedUpdateURL(%q) expected error, got nil", raw)
		}
	}
}

func buildTestTarGz(t *testing.T, entries []struct {
	name     string
	typeflag byte
	body     string
	link     string
}) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, entry := range entries {
		hdr := &tar.Header{
			Name:     entry.name,
			Typeflag: entry.typeflag,
			Mode:     0o644,
		}
		switch entry.typeflag {
		case tar.TypeDir:
			hdr.Mode = 0o755
		case tar.TypeReg:
			hdr.Size = int64(len(entry.body))
		case tar.TypeSymlink:
			hdr.Linkname = entry.link
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if entry.typeflag == tar.TypeReg {
			if _, err := tw.Write([]byte(entry.body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestExtractTarGzSafelyRejectsTraversal(t *testing.T) {
	malicious := buildTestTarGz(t, []struct {
		name     string
		typeflag byte
		body     string
		link     string
	}{
		{name: "../escape.txt", typeflag: tar.TypeReg, body: "bad"},
	})
	if err := extractTarGzSafely(bytes.NewReader(malicious), t.TempDir()); err == nil {
		t.Fatal("expected error for parent directory traversal entry")
	}

	maliciousLink := buildTestTarGz(t, []struct {
		name     string
		typeflag byte
		body     string
		link     string
	}{
		{name: "app/link", typeflag: tar.TypeSymlink, link: "../../outside"},
	})
	if err := extractTarGzSafely(bytes.NewReader(maliciousLink), t.TempDir()); err == nil {
		t.Fatal("expected error for escaping symlink")
	}
}

func TestUpdaterHTTPDownloadAndEd25519Verification(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubB64 := base64.StdEncoding.EncodeToString(pub)

	archiveBytes := buildTestTarGz(t, []struct {
		name     string
		typeflag byte
		body     string
		link     string
	}{
		{name: "dashcam-desk.exe", typeflag: tar.TypeReg, body: "updated-binary"},
		{name: "resources/", typeflag: tar.TypeDir},
		{name: "resources/version.txt", typeflag: tar.TypeReg, body: "0.2.3"},
	})
	sum := sha256.Sum256(archiveBytes)
	sigB64 := base64.StdEncoding.EncodeToString(ed25519.Sign(priv, sum[:]))

	var serveTampered bool
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/update.json":
			manifest := updateManifest{
				Version:   "0.2.3",
				Notes:     "Bug fixes",
				Date:      time.Now().UTC().Format(time.RFC3339),
				URL:       srv.URL + "/update.tar.gz",
				Size:      int64(len(archiveBytes)),
				Signature: sigB64,
			}
			_ = json.NewEncoder(w).Encode(manifest)
		case "/update.tar.gz":
			payload := bytes.Clone(archiveBytes)
			if serveTampered && len(payload) > 0 {
				payload[len(payload)-1] ^= 0xff
			}
			_, _ = w.Write(payload)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := newUpdaterHTTPClient()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	manifest, err := fetchUpdateManifest(ctx, client, srv.URL+"/update.json")
	if err != nil {
		t.Fatalf("fetchUpdateManifest failed: %v", err)
	}
	parsedPub, err := parseUpdatePublicKey(pubB64)
	if err != nil {
		t.Fatal(err)
	}

	archiveDest := filepath.Join(t.TempDir(), "verified.tar.gz")
	if err := downloadAndVerifyArchive(ctx, client, parsedPub, manifest, archiveDest, nil); err != nil {
		t.Fatalf("downloadAndVerifyArchive failed: %v", err)
	}
	unpackDir := filepath.Join(t.TempDir(), "unpacked")
	f, err := os.Open(archiveDest)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := extractTarGzSafely(f, unpackDir); err != nil {
		t.Fatalf("extractTarGzSafely failed: %v", err)
	}
	gotVer, err := os.ReadFile(filepath.Join(unpackDir, "resources", "version.txt"))
	if err != nil || string(gotVer) != "0.2.3" {
		t.Fatalf("unexpected extracted version file: %q, err=%v", string(gotVer), err)
	}

	serveTampered = true
	tamperedDest := filepath.Join(t.TempDir(), "tampered.tar.gz")
	if err := downloadAndVerifyArchive(ctx, client, parsedPub, manifest, tamperedDest, nil); err == nil {
		t.Fatal("expected tampered archive verification failure")
	}
}

func TestNodeSignScriptCrossInteroperabilityWithGo(t *testing.T) {
	nodePath, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not found in PATH")
	}
	signScript := filepath.Join("..", "..", "scripts", "sign-mygo-update.mjs")
	if _, err := os.Stat(signScript); err != nil {
		t.Skipf("sign script missing at %s", signScript)
	}

	work := t.TempDir()
	pubFile := filepath.Join(work, "pub.txt")
	privFile := filepath.Join(work, "priv.txt")
	keygenCmd := exec.Command(nodePath, signScript, "keygen", "--pub-out", pubFile, "--priv-out", privFile)
	if out, err := keygenCmd.CombinedOutput(); err != nil {
		t.Fatalf("node keygen failed: %v\n%s", err, string(out))
	}

	pubBytes, err := os.ReadFile(pubFile)
	if err != nil {
		t.Fatal(err)
	}
	privBytes, err := os.ReadFile(privFile)
	if err != nil {
		t.Fatal(err)
	}
	parsedPub, err := parseUpdatePublicKey(string(pubBytes))
	if err != nil {
		t.Fatalf("parseUpdatePublicKey failed: %v", err)
	}

	appDir := filepath.Join(work, "app-in")
	if err := os.MkdirAll(appDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appDir, "dashcam-desk.exe"), []byte("cross-lang-test"), 0o644); err != nil {
		t.Fatal(err)
	}

	outDir := filepath.Join(work, "signed-out")
	pkgCmd := exec.Command(nodePath, signScript, "package-and-sign",
		"--target", "windows-amd64",
		"--version", "0.2.5",
		"--input", appDir,
		"--output-dir", outDir,
		"--download-base-url", "https://github.com/ccsang/dashcam-desk/releases/download/v0.2.5",
	)
	pkgCmd.Env = append(os.Environ(), "MYGO_UPDATER_PRIVATE_KEY="+strings.TrimSpace(string(privBytes)))
	if out, err := pkgCmd.CombinedOutput(); err != nil {
		t.Fatalf("node package-and-sign failed: %v\n%s", err, string(out))
	}

	manifestRaw, err := os.ReadFile(filepath.Join(outDir, "update-windows-amd64.json"))
	if err != nil {
		t.Fatal(err)
	}
	var manifest updateManifest
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		t.Fatal(err)
	}
	archiveRaw, err := os.ReadFile(filepath.Join(outDir, "dashcam-desk-v0.2.5-windows-amd64.tar.gz"))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(archiveRaw)
	if err := verifyArchiveDigestSignature(parsedPub, sum[:], manifest.Signature); err != nil {
		t.Fatalf("Go verification rejected Node Ed25519 signature: %v", err)
	}
}

func TestUpdaterPrefsPersistence(t *testing.T) {
	profile := t.TempDir()
	mgr := newAppUpdater(profile, "test", false)
	if !mgr.State().AutomaticChecks {
		t.Fatal("expected AutomaticChecks true by default")
	}
	if mgr.State().Enabled {
		t.Fatal("expected test build updater disabled")
	}
	state, err := mgr.SetAutomaticChecks(false)
	if err != nil || state.AutomaticChecks {
		t.Fatalf("SetAutomaticChecks(false) failed: state=%+v err=%v", state, err)
	}

	reloaded := newAppUpdater(profile, "test", false)
	if reloaded.State().AutomaticChecks {
		t.Fatal("expected persisted AutomaticChecks=false after reload")
	}
}

func waitForUpdaterState(t *testing.T, mgr *appUpdaterManager, wantStatus string) AppUpdateState {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		state := mgr.State()
		if state.Status == wantStatus {
			return state
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for status %q, got %+v", wantStatus, mgr.State())
	return AppUpdateState{}
}

func waitForEmittedStatus(t *testing.T, mu *sync.Mutex, emitted *[]AppUpdateState, wantStatus string) []AppUpdateState {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := len(*emitted)
		if n > 0 && (*emitted)[n-1].Status == wantStatus {
			cp := append([]AppUpdateState(nil), (*emitted)...)
			mu.Unlock()
			return cp
		}
		mu.Unlock()
		time.Sleep(5 * time.Millisecond)
	}
	mu.Lock()
	defer mu.Unlock()
	t.Fatalf("timed out waiting for emitted terminal status %q, got %+v", wantStatus, *emitted)
	return nil
}

func TestUpdaterManagerDownloadTransitionsToReadyAndRelaunches(t *testing.T) {
	mgr := newAppUpdater(t.TempDir(), "test", false)
	mgr.mu.Lock()
	mgr.state.Enabled = true
	mgr.state.UnavailableReason = ""
	mgr.mu.Unlock()

	var emitMu sync.Mutex
	var emitted []AppUpdateState
	mgr.emitHook = func(state AppUpdateState) {
		emitMu.Lock()
		emitted = append(emitted, state)
		emitMu.Unlock()
	}
	mgr.checkFn = func(context.Context) (*pendingUpdateHandle, error) {
		return &pendingUpdateHandle{
			manifest: updateManifest{
				Version: "0.2.13",
				Notes:   "Fix updater transition",
				Date:    "2026-12-16T15:00:00Z",
				Size:    1000,
			},
		}, nil
	}
	mgr.installFn = func(ctx context.Context, pending *pendingUpdateHandle, progress func(downloaded, total int64)) (stagedPackagePaths, error) {
		if ctx.Err() != nil {
			t.Fatalf("expected active context during install, got %v", ctx.Err())
		}
		progress(400, 1000)
		progress(1000, 1000)
		return stagedPackagePaths{workDir: "/tmp/work", appDir: "/tmp/work/app"}, nil
	}

	var relaunchedVersion string
	var onReadyQuitCalled bool
	mgr.onReadyQuit = func() { onReadyQuitCalled = true }
	mgr.relaunchFn = func(work, app, version string, _ func()) error {
		if work != "/tmp/work" || app != "/tmp/work/app" {
			t.Fatalf("unexpected staged paths: work=%q app=%q", work, app)
		}
		relaunchedVersion = version
		return nil
	}

	checked, err := mgr.Check(context.Background(), true)
	if err != nil || checked.Status != "available" || checked.AvailableVersion != "0.2.13" {
		t.Fatalf("Check failed: state=%+v err=%v", checked, err)
	}

	dlState, err := mgr.StartDownload()
	if err != nil || dlState.Status != "downloading" {
		t.Fatalf("StartDownload failed: state=%+v err=%v", dlState, err)
	}

	ready := waitForUpdaterState(t, mgr, "ready")
	if ready.DownloadedBytes != 1000 || ready.TotalBytes != 1000 || ready.Error != "" {
		t.Fatalf("unexpected ready state: %+v", ready)
	}

	history := waitForEmittedStatus(t, &emitMu, &emitted, "ready")
	if history[len(history)-1].Status != "ready" {
		t.Fatalf("expected final emitted status ready, got %+v", history)
	}

	// Subsequent Check / StartDownload must keep the ready state.
	rechecked, err := mgr.Check(context.Background(), true)
	if err != nil || rechecked.Status != "ready" {
		t.Fatalf("Check while ready should stay ready: state=%+v err=%v", rechecked, err)
	}
	redownload, err := mgr.StartDownload()
	if err != nil || redownload.Status != "ready" {
		t.Fatalf("StartDownload while ready should stay ready: state=%+v err=%v", redownload, err)
	}

	started, err := mgr.RelaunchToApply(nil, nil)
	if err != nil || !started {
		t.Fatalf("RelaunchToApply failed: started=%v err=%v", started, err)
	}
	if !onReadyQuitCalled || relaunchedVersion != "0.2.13" {
		t.Fatalf("expected onReadyQuit and relaunch for 0.2.13, got quit=%v version=%q", onReadyQuitCalled, relaunchedVersion)
	}
}

func TestUpdaterManagerCancelDownloadReturnsToAvailable(t *testing.T) {
	mgr := newAppUpdater(t.TempDir(), "test", false)
	mgr.mu.Lock()
	mgr.state.Enabled = true
	mgr.state.Status = "available"
	mgr.state.AvailableVersion = "0.2.13"
	mgr.pending = &pendingUpdateHandle{
		manifest: updateManifest{Version: "0.2.13", Size: 2048},
	}
	mgr.mu.Unlock()

	started := make(chan struct{})
	mgr.installFn = func(ctx context.Context, _ *pendingUpdateHandle, _ func(int64, int64)) (stagedPackagePaths, error) {
		close(started)
		<-ctx.Done()
		return stagedPackagePaths{}, ctx.Err()
	}

	if _, err := mgr.StartDownload(); err != nil {
		t.Fatalf("StartDownload failed: %v", err)
	}
	<-started
	mgr.CancelDownload()

	state := waitForUpdaterState(t, mgr, "available")
	if state.DownloadedBytes != 0 || state.Error != "" {
		t.Fatalf("expected clean available state after cancel, got %+v", state)
	}
}

func TestUpdaterManagerDownloadErrorReportsError(t *testing.T) {
	mgr := newAppUpdater(t.TempDir(), "test", false)
	mgr.mu.Lock()
	mgr.state.Enabled = true
	mgr.state.Status = "available"
	mgr.state.AvailableVersion = "0.2.13"
	mgr.pending = &pendingUpdateHandle{
		manifest: updateManifest{Version: "0.2.13", Size: 2048},
	}
	mgr.mu.Unlock()

	mgr.installFn = func(context.Context, *pendingUpdateHandle, func(int64, int64)) (stagedPackagePaths, error) {
		return stagedPackagePaths{}, errors.New("the update is not signed with the app's key")
	}

	if _, err := mgr.StartDownload(); err != nil {
		t.Fatalf("StartDownload failed: %v", err)
	}
	state := waitForUpdaterState(t, mgr, "error")
	if !strings.Contains(state.Error, "签名校验失败") {
		t.Fatalf("expected formatted signature error, got %+v", state)
	}
}

func TestUpdaterManagerRelaunchAbortedByPrepareWindowResetsState(t *testing.T) {
	mgr := newAppUpdater(t.TempDir(), "test", false)
	mgr.mu.Lock()
	mgr.state.Enabled = true
	mgr.state.Status = "ready"
	mgr.stagedVersion = "0.2.13"
	mgr.window = &mygo.Window{}
	mgr.mu.Unlock()

	var relaunchCalls int
	mgr.relaunchFn = func(string, string, string, func()) error {
		relaunchCalls++
		return nil
	}

	started, err := mgr.RelaunchToApply(func(*mygo.Window) bool { return false }, nil)
	if err != nil || started {
		t.Fatalf("expected aborted relaunch (false, nil), got (%v, %v)", started, err)
	}
	if relaunchCalls != 0 {
		t.Fatalf("relaunchFn must not run when prepareWindow returns false")
	}

	started, err = mgr.RelaunchToApply(func(*mygo.Window) bool { return true }, nil)
	if err != nil || !started || relaunchCalls != 1 {
		t.Fatalf("expected retry after abort to succeed, got started=%v err=%v calls=%d", started, err, relaunchCalls)
	}
}

func TestUpdaterAutoCheckUsesWallClockAcrossSleepAndAutoDownloadsToReady(t *testing.T) {
	mgr := newAppUpdater(t.TempDir(), "test", false)
	currentTime := time.Date(2026, 12, 17, 22, 56, 0, 0, time.UTC)
	var clockMu sync.Mutex
	mgr.nowFn = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return currentTime
	}
	mgr.mu.Lock()
	mgr.state.Enabled = true
	mgr.state.UnavailableReason = ""
	mgr.mu.Unlock()

	var releaseAvailable bool
	var checkCount int
	var installCount int
	mgr.checkFn = func(context.Context) (*pendingUpdateHandle, error) {
		checkCount++
		if !releaseAvailable {
			return nil, nil
		}
		return &pendingUpdateHandle{
			manifest: updateManifest{
				Version: "0.2.23",
				Notes:   "Auto update after sleep",
				Date:    "2026-12-17T23:20:00Z",
				Size:    512,
			},
		}, nil
	}
	mgr.installFn = func(_ context.Context, _ *pendingUpdateHandle, progress func(int64, int64)) (stagedPackagePaths, error) {
		installCount++
		progress(512, 512)
		return stagedPackagePaths{workDir: "/tmp/auto-work", appDir: "/tmp/auto-work/app"}, nil
	}

	// First check: up-to-date.
	st, err := mgr.CheckIfDue(context.Background())
	if err != nil || st.Status != "up-to-date" || checkCount != 1 {
		t.Fatalf("first CheckIfDue unexpected: state=%+v err=%v checks=%d", st, err, checkCount)
	}

	// 30 minutes later: not due yet.
	clockMu.Lock()
	currentTime = currentTime.Add(30 * time.Minute)
	clockMu.Unlock()
	releaseAvailable = true
	st, err = mgr.CheckIfDue(context.Background())
	if err != nil || checkCount != 1 {
		t.Fatalf("expected throttled CheckIfDue before interval, got checks=%d state=%+v err=%v", checkCount, st, err)
	}

	// Overnight wall-clock jump (+8 hours across macOS sleep): immediately checks and auto-downloads to ready.
	clockMu.Lock()
	currentTime = currentTime.Add(8 * time.Hour)
	clockMu.Unlock()
	if _, err := mgr.CheckIfDue(context.Background()); err != nil {
		t.Fatalf("post-sleep CheckIfDue failed: %v", err)
	}
	ready := waitForUpdaterState(t, mgr, "ready")
	if ready.AvailableVersion != "0.2.23" || checkCount != 2 || installCount != 1 {
		t.Fatalf("expected auto-downloaded ready 0.2.23, got state=%+v checks=%d installs=%d", ready, checkCount, installCount)
	}
}

func TestUpdaterAutoCheckRetriesAfterFailureAndRespectsManualCancel(t *testing.T) {
	mgr := newAppUpdater(t.TempDir(), "test", false)
	currentTime := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	var clockMu sync.Mutex
	mgr.nowFn = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return currentTime
	}
	mgr.mu.Lock()
	mgr.state.Enabled = true
	mgr.state.UnavailableReason = ""
	mgr.mu.Unlock()

	failNext := true
	version := "0.2.23"
	var checks int
	mgr.checkFn = func(context.Context) (*pendingUpdateHandle, error) {
		checks++
		if failNext {
			return nil, errors.New("network unreachable")
		}
		return &pendingUpdateHandle{
			manifest: updateManifest{Version: version, Size: 1024},
		}, nil
	}

	started := make(chan struct{}, 2)
	mgr.installFn = func(ctx context.Context, _ *pendingUpdateHandle, _ func(int64, int64)) (stagedPackagePaths, error) {
		started <- struct{}{}
		<-ctx.Done()
		return stagedPackagePaths{}, ctx.Err()
	}

	// Initial network failure.
	if _, err := mgr.CheckIfDue(context.Background()); err == nil || checks != 1 {
		t.Fatalf("expected initial failure, got checks=%d err=%v", checks, err)
	}
	// 5 minutes later: still within 15m retry backoff.
	clockMu.Lock()
	currentTime = currentTime.Add(5 * time.Minute)
	clockMu.Unlock()
	if _, err := mgr.CheckIfDue(context.Background()); err != nil || checks != 1 {
		t.Fatalf("expected backoff before 15m, got checks=%d err=%v", checks, err)
	}

	// 16 minutes later: retries and starts auto-download, then user cancels.
	failNext = false
	clockMu.Lock()
	currentTime = currentTime.Add(16 * time.Minute)
	clockMu.Unlock()
	if _, err := mgr.CheckIfDue(context.Background()); err != nil {
		t.Fatalf("retry CheckIfDue failed: %v", err)
	}
	<-started
	mgr.CancelDownload()
	st := waitForUpdaterState(t, mgr, "available")
	if st.AvailableVersion != "0.2.23" {
		t.Fatalf("expected available 0.2.23 after cancel, got %+v", st)
	}

	// 3 hours later: same canceled version must NOT auto-download again.
	clockMu.Lock()
	currentTime = currentTime.Add(3 * time.Hour)
	clockMu.Unlock()
	if _, err := mgr.CheckIfDue(context.Background()); err != nil {
		t.Fatalf("recheck after cancel failed: %v", err)
	}
	if mgr.State().Status != "available" {
		t.Fatalf("canceled version should stay available without re-downloading, got %+v", mgr.State())
	}
}
