package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestWebViewLoopbackGuard(t *testing.T) {
	allowed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "allowed-ok")
	}))
	defer allowed.Close()

	otherLocal := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("guard forwarded traffic to an unauthorized loopback port")
		w.WriteHeader(http.StatusOK)
	}))
	defer otherLocal.Close()

	guard, err := startWebViewLoopbackGuard(allowed.URL)
	if err != nil {
		t.Fatalf("startWebViewLoopbackGuard failed: %v", err)
	}
	defer func() { _ = guard.Close() }()

	if _, err := startWebViewLoopbackGuard("https://example.com"); err == nil {
		t.Fatal("expected non-loopback origin to be rejected")
	}

	proxyAddr := fmt.Sprintf("127.0.0.1:%d", guard.port)
	allowedParsed, _ := url.Parse(allowed.URL)
	otherParsed, _ := url.Parse(otherLocal.URL)

	rawRequest := func(payload string) string {
		t.Helper()
		conn, err := net.DialTimeout("tcp", proxyAddr, 2*time.Second)
		if err != nil {
			t.Fatalf("dial guard failed: %v", err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
		if _, err := io.WriteString(conn, payload); err != nil {
			t.Fatalf("write payload failed: %v", err)
		}
		line, err := bufio.NewReader(conn).ReadString('\n')
		if err != nil {
			t.Fatalf("read response status failed: %v", err)
		}
		return strings.TrimSpace(line)
	}

	// Blocked targets: external IP CONNECT, external IP HTTP, unauthorized local port CONNECT & HTTP.
	for _, tc := range []struct {
		name    string
		payload string
	}{
		{"connect_external", "CONNECT 203.0.113.1:443 HTTP/1.1\r\nHost: 203.0.113.1:443\r\n\r\n"},
		{"http_external", "GET http://203.0.113.1/blocked HTTP/1.1\r\nHost: 203.0.113.1\r\n\r\n"},
		{"connect_other_local", fmt.Sprintf("CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", otherParsed.Host, otherParsed.Host)},
		{"http_other_local", fmt.Sprintf("GET %s/blocked HTTP/1.1\r\nHost: %s\r\n\r\n", otherLocal.URL, otherParsed.Host)},
	} {
		status := rawRequest(tc.payload)
		if !strings.Contains(status, "403") {
			t.Fatalf("%s: got %q, want 403 Forbidden", tc.name, status)
		}
	}
	if got := guard.BlockedCount(); got != 4 {
		t.Fatalf("BlockedCount() = %d, want 4", got)
	}

	// Allowed target over HTTP proxy.
	proxyURL, _ := url.Parse("http://" + proxyAddr)
	client := &http.Client{
		Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)},
		Timeout:   3 * time.Second,
	}
	resp, err := client.Get(allowed.URL + "/ok")
	if err != nil {
		t.Fatalf("allowed HTTP request via guard failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body) != "allowed-ok" {
		t.Fatalf("allowed HTTP got %d %q", resp.StatusCode, string(body))
	}

	// Allowed target over CONNECT tunnel.
	conn, err := net.DialTimeout("tcp", proxyAddr, 2*time.Second)
	if err != nil {
		t.Fatalf("dial guard for CONNECT failed: %v", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	_, err = io.WriteString(conn, fmt.Sprintf("CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", allowedParsed.Host, allowedParsed.Host))
	if err != nil {
		t.Fatalf("write CONNECT failed: %v", err)
	}
	br := bufio.NewReader(conn)
	connectLine, err := br.ReadString('\n')
	if err != nil || !strings.Contains(connectLine, "200") {
		t.Fatalf("allowed CONNECT got %q (err=%v), want 200", connectLine, err)
	}
	_, _ = br.ReadString('\n') // blank line
	_, _ = io.WriteString(conn, fmt.Sprintf("GET /tunnel HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", allowedParsed.Host))
	respBytes, err := io.ReadAll(br)
	if err != nil || !strings.Contains(string(respBytes), "allowed-ok") {
		t.Fatalf("tunnel GET got %q (err=%v), want allowed-ok", string(respBytes), err)
	}
}
