//go:build windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func makeWindowsDummyExec(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("MZ"), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestWindowsResolveNodeAndAppBundle(t *testing.T) {
	root := t.TempDir()
	bundleDir := filepath.Join(root, "Dashcam Desk")
	exePath := filepath.Join(bundleDir, "dashcam-desk.exe")
	serverPath := filepath.Join(bundleDir, "resources", "dist", "local", "server.mjs")
	makeWindowsDummyExec(t, exePath)
	makeWindowsDummyExec(t, serverPath)

	if got := appBundle(exePath); got != bundleDir {
		t.Fatalf("appBundle(%q) = %q, want %q", exePath, got, bundleDir)
	}
	if got := appBundle(filepath.Join(root, "standalone.exe")); got != "" {
		t.Fatalf("expected empty appBundle when resources missing, got %q", got)
	}

	nodeDir := filepath.Join(root, "nodebin")
	nodeExe := filepath.Join(nodeDir, "node.exe")
	makeWindowsDummyExec(t, nodeExe)

	resolved, err := resolveNodeExecutable("node", nodeDir)
	if err != nil {
		t.Fatalf("resolveNodeExecutable failed: %v", err)
	}
	if resolved != nodeExe {
		t.Fatalf("resolved = %q, want %q", resolved, nodeExe)
	}

	if _, err := resolveNodeExecutable("node", t.TempDir()); err == nil {
		t.Fatal("expected missing node.exe to fail")
	} else {
		var userErr launchUserError
		if !errors.As(err, &userErr) || !strings.Contains(err.Error(), "Node.js") {
			t.Fatalf("unexpected error: %T (%v)", err, err)
		}
	}
}

func TestWindowsAppLaunchPathsPreventNestedProfile(t *testing.T) {
	root := t.TempDir()
	appDir := filepath.Join(root, "Dashcam Desk")
	if err := os.MkdirAll(appDir, 0755); err != nil {
		t.Fatal(err)
	}
	nestedProfile := filepath.Join(appDir, "profile")
	if _, _, err := appLaunchPaths(appDir, "", nestedProfile, false); err == nil {
		t.Fatal("expected nested profile under Windows app directory to be rejected")
	}

	resolvedRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	separateProfile := filepath.Join(root, "profile")
	gotRoot, gotProfile, err := appLaunchPaths(appDir, "", separateProfile, false)
	if err != nil {
		t.Fatalf("appLaunchPaths failed: %v", err)
	}
	if !strings.EqualFold(gotRoot, filepath.Join(resolvedRoot, "Dashcam Desk", "resources")) {
		t.Fatalf("gotRoot = %q", gotRoot)
	}
	if !strings.EqualFold(gotProfile, filepath.Join(resolvedRoot, "profile")) {
		t.Fatalf("gotProfile = %q, want %q", gotProfile, filepath.Join(resolvedRoot, "profile"))
	}

	if err := os.WriteFile(filepath.Join(appDir, "portable.flag"), []byte("1\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if !isPortableBundle(appDir) {
		t.Fatal("expected isPortableBundle to return true when portable.flag exists")
	}
	_, gotPortableProfile, err := appLaunchPaths(appDir, "", "", false)
	if err != nil {
		t.Fatalf("portable appLaunchPaths failed: %v", err)
	}
	if !strings.EqualFold(gotPortableProfile, filepath.Join(resolvedRoot, "Dashcam Desk-data")) {
		t.Fatalf("gotPortableProfile = %q, want sibling %q", gotPortableProfile, filepath.Join(resolvedRoot, "Dashcam Desk-data"))
	}

	runtimeDir := bundledRuntimeDir(filepath.Join(appDir, "resources"))
	bundledNode := filepath.Join(runtimeDir, "node.exe")
	systemDir := t.TempDir()
	makeWindowsDummyExec(t, bundledNode)
	makeWindowsDummyExec(t, filepath.Join(systemDir, "node.exe"))
	toolPath := buildAppToolPath(t.TempDir(), systemDir, runtimeDir)
	resolved, err := resolveNodeExecutable("node", toolPath)
	if err != nil {
		t.Fatalf("resolveNodeExecutable failed: %v", err)
	}
	if resolved != bundledNode {
		t.Fatalf("expected bundled %s, got %s", bundledNode, resolved)
	}
}
