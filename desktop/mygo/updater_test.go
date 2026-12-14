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
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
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
