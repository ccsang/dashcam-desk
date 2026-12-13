//go:build darwin

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func makeExecFile(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0755); err != nil {
		t.Fatal(err)
	}
}

func filterHomeToolPath(toolPath, home string) string {
	prefix := filepath.Clean(home) + string(filepath.Separator)
	var filtered []string
	for _, dir := range filepath.SplitList(toolPath) {
		clean := filepath.Clean(dir)
		if clean == filepath.Clean(home) || strings.HasPrefix(clean, prefix) {
			filtered = append(filtered, dir)
		}
	}
	return strings.Join(filtered, string(os.PathListSeparator))
}

func TestBuildAppToolPathAndResolveFnmDefault(t *testing.T) {
	home := t.TempDir()
	fnmNode := filepath.Join(home, ".local", "share", "fnm", "aliases", "default", "bin", "node")
	makeExecFile(t, fnmNode)

	toolPath := buildAppToolPath(home, "/usr/bin:/bin")
	dirs := filepath.SplitList(toolPath)
	if dirs[0] != "/opt/homebrew/bin" {
		t.Fatalf("expected /opt/homebrew/bin first, got %v", dirs)
	}
	resolved, err := resolveNodeExecutable("node", filterHomeToolPath(toolPath, home))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if resolved != fnmNode {
		t.Fatalf("expected %s, got %s", fnmNode, resolved)
	}
}

func TestResolveNewestNvmNodeVersion(t *testing.T) {
	home := t.TempDir()
	oldNode := filepath.Join(home, ".nvm", "versions", "node", "v20.10.0", "bin", "node")
	newNode := filepath.Join(home, ".nvm", "versions", "node", "v24.2.0", "bin", "node")
	makeExecFile(t, oldNode)
	makeExecFile(t, newNode)

	toolPath := buildAppToolPath(home, "")
	resolved, err := resolveNodeExecutable("node", filterHomeToolPath(toolPath, home))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if resolved != newNode {
		t.Fatalf("expected newest node %s, got %s (toolPath=%s)", newNode, resolved, toolPath)
	}
}

func TestResolveExplicitNodeOverridePreserved(t *testing.T) {
	custom := "/tmp/custom-sandbox-node-wrapper"
	resolved, err := resolveNodeExecutable(custom, "/usr/bin:/bin")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if resolved != custom {
		t.Fatalf("expected %s, got %s", custom, resolved)
	}
}

func TestResolveMissingNodeReturnsLaunchUserError(t *testing.T) {
	dir := t.TempDir()
	_, err := resolveNodeExecutable("node", dir)
	if err == nil {
		t.Fatal("expected error when node is missing")
	}
	var userErr launchUserError
	if !errors.As(err, &userErr) {
		t.Fatalf("expected launchUserError, got %T (%v)", err, err)
	}
	if !strings.Contains(err.Error(), "Node.js") {
		t.Fatalf("unexpected message: %s", err.Error())
	}
}

func TestBundledRuntimePrecedesSystemPath(t *testing.T) {
	home := t.TempDir()
	resources := t.TempDir()
	runtimeNode := filepath.Join(bundledRuntimeDir(resources), "node")
	systemDir := t.TempDir()
	systemNode := filepath.Join(systemDir, "node")
	makeExecFile(t, runtimeNode)
	makeExecFile(t, systemNode)

	toolPath := buildAppToolPath(home, systemDir, bundledRuntimeDir(resources))
	resolved, err := resolveNodeExecutable("node", toolPath)
	if err != nil {
		t.Fatalf("resolveNodeExecutable failed: %v", err)
	}
	if resolved != runtimeNode {
		t.Fatalf("expected bundled runtime %s, got %s", runtimeNode, resolved)
	}
}
