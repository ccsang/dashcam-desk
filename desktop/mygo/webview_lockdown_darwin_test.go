//go:build darwin && cgo

package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestMain(m *testing.M) {
	if os.Getenv("EVIDENCE_TEST_WK_LOCKDOWN_SUBPROCESS") == "1" {
		if err := runWebViewLockdownSubprocess(); err != nil {
			fmt.Fprintf(os.Stderr, "WK_LOCKDOWN_FAIL: %v\n", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestWebViewLoopbackLockdown(t *testing.T) {
	iso := t.TempDir()
	home := filepath.Join(iso, "home")
	tmp := filepath.Join(iso, "tmp")
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(tmp, 0o700); err != nil {
		t.Fatal(err)
	}

	profile := `(version 1)(allow default)(deny network*)(allow network* (remote unix) (local unix))(allow network-bind (local ip "localhost:*"))(allow network-inbound (local ip "localhost:*") (remote ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))`
	subEnv := []string{
		"EVIDENCE_TEST_WK_LOCKDOWN_SUBPROCESS=1",
		"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
		"HOME=" + home,
		"TMPDIR=" + tmp,
		"CFFIXED_USER_HOME=" + home,
	}
	cmd := exec.Command("/usr/bin/sandbox-exec", "-p", profile, os.Args[0], "-test.v", "-test.run=^TestWebViewLoopbackLockdown$")
	cmd.Env = subEnv
	out, err := cmd.CombinedOutput()
	if err != nil && strings.Contains(string(out), "sandbox_apply: Operation not permitted") {
		// Already running inside an outer Seatbelt sandbox; re-run isolated child without nested sandbox_apply.
		cmd = exec.Command(os.Args[0], "-test.v", "-test.run=^TestWebViewLoopbackLockdown$")
		cmd.Env = subEnv
		out, err = cmd.CombinedOutput()
	}
	if err != nil {
		t.Fatalf("sandboxed WKWebView lockdown subprocess failed: %v\n%s", err, string(out))
	}
	if !strings.Contains(string(out), "WK_LOCKDOWN_OK") {
		t.Fatalf("expected WK_LOCKDOWN_OK marker in output:\n%s", string(out))
	}
}

func runWebViewLockdownSubprocess() error {
	var allowedHits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		allowedHits.Add(1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, "<!doctype html><html><body>loopback-ok</body></html>")
	}))
	defer srv.Close()

	guard, err := startWebViewLoopbackGuard(srv.URL)
	if err != nil {
		return fmt.Errorf("startWebViewLoopbackGuard: %w", err)
	}
	defer func() { _ = guard.Close() }()

	var testErr atomic.Pointer[error]
	done := func(err error) {
		if err != nil {
			testErr.CompareAndSwap(nil, &err)
		}
		mygo.App.Quit()
	}

	mygo.App.WhenReady(func() {
		// Deliberately attach NO WKContentRuleList so only lockWindowWebViewToLoopback enforces egress blocking.
		window := mygo.NewWindow(mygo.WindowOptions{
			Title:  "lockdown-test",
			URL:    "about:blank",
			Hidden: true,
			Width:  400,
			Height: 300,
			Page: mygo.PageOptions{
				Session: mygo.NewEphemeralSession(),
			},
		})
		var lockErr error
		mygo.RunOnMain(func() {
			lockErr = lockWindowWebViewToLoopback(window.NativeHandle(), guard.port)
		})
		if lockErr != nil {
			go done(lockErr)
			return
		}
		var loaded atomic.Bool
		page := window.Page()
		page.OnDidFinishLoad(func() {
			if strings.HasPrefix(page.URL(), srv.URL) {
				loaded.Store(true)
			}
		})
		page.OnDidFailLoad(func(ev *mygo.LoadError) {
			if strings.HasPrefix(ev.URL, srv.URL) {
				fmt.Fprintf(os.Stderr, "unexpected loopback load failure: %+v\n", ev)
			}
		})
		if err := page.LoadURL(srv.URL + "/hello"); err != nil {
			go done(fmt.Errorf("load allowed loopback failed: %w", err))
			return
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			deadline := time.Now().Add(4 * time.Second)
			for !loaded.Load() && allowedHits.Load() == 0 && time.Now().Before(deadline) {
				time.Sleep(50 * time.Millisecond)
			}
			if allowedHits.Load() == 0 {
				done(fmt.Errorf("allowed loopback page was not fetched (srv=%s url=%s blocked=%d)", srv.URL, page.URL(), guard.BlockedCount()))
				return
			}
			_, err := page.EvalContext(ctx, `
				const httpBlocked = await fetch('http://203.0.113.1/blocked-http').then(() => false, () => true);
				const httpsBlocked = await fetch('https://203.0.113.1/blocked-https').then(() => false, () => true);
				if (!httpBlocked || !httpsBlocked) {
					throw new Error('egress was not blocked: http=' + httpBlocked + ' https=' + httpsBlocked);
				}
				return true;
			`)
			if err != nil {
				done(fmt.Errorf("eval egress check failed: %w", err))
				return
			}
			if guard.BlockedCount() < 2 {
				done(fmt.Errorf("expected guard.BlockedCount() >= 2, got %d (proxy was bypassed)", guard.BlockedCount()))
				return
			}
			fmt.Printf("WK_LOCKDOWN_OK allowedHits=%d blockedCount=%d\n", allowedHits.Load(), guard.BlockedCount())
			done(nil)
		}()
	})
	if err := mygo.App.Run(); err != nil {
		return fmt.Errorf("mygo.App.Run failed: %w", err)
	}
	if err := testErr.Load(); err != nil {
		return *err
	}
	return nil
}
