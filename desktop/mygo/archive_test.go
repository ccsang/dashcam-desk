package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestArchiveRequestsSendDesktopToken(t *testing.T) {
	const expectedToken = "test-desktop-token-archive"
	var sawPrepare, sawDownload bool

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Accidant-Desktop-Token") != expectedToken {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":{"code":"mygo_session_required","message":"forbidden"}}`))
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/local/history/case-1/export/exp-1/archive":
			sawPrepare = true
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"ready"}`))
		case r.Method == http.MethodGet && r.URL.Path == "/api/local/history/case-1/export/exp-1/archive/download":
			sawDownload = true
			w.Header().Set("Content-Type", "application/zip")
			_, _ = w.Write([]byte("PK\x05\x06"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	endpoint := server.URL + "/api/local/history/case-1/export/exp-1/archive"
	if _, err := prepareCaseArchive(context.Background(), endpoint, ""); err == nil {
		t.Fatal("expected prepareCaseArchive without desktop token to fail")
	}
	result, err := prepareCaseArchive(context.Background(), endpoint, expectedToken)
	if err != nil {
		t.Fatalf("prepareCaseArchive failed: %v", err)
	}
	if result == nil || !sawPrepare {
		t.Fatal("expected prepareCaseArchive to send authenticated POST request")
	}

	destDir := t.TempDir()
	root, err := os.OpenRoot(destDir)
	if err != nil {
		t.Fatalf("open root: %v", err)
	}
	defer root.Close()

	if err := writeCaseArchive(context.Background(), endpoint+"/download", "", root, "missing-token.zip"); err == nil {
		t.Fatal("expected writeCaseArchive without desktop token to fail")
	}
	if err := writeCaseArchive(context.Background(), endpoint+"/download", expectedToken, root, "archive.zip"); err != nil {
		t.Fatalf("writeCaseArchive failed: %v", err)
	}
	if !sawDownload {
		t.Fatal("expected writeCaseArchive to send authenticated GET request")
	}
	data, err := os.ReadFile(filepath.Join(destDir, "archive.zip"))
	if err != nil {
		t.Fatalf("read downloaded archive: %v", err)
	}
	if string(data) != "PK\x05\x06" {
		t.Fatalf("unexpected archive contents: %q", string(data))
	}
}
