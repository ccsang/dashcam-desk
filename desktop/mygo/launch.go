//go:build darwin

package main

import (
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// Finder doesn't inherit the terminal's Homebrew PATH.
const appToolPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

type launchUserError string

func (e launchUserError) Error() string {
	return string(e)
}

func isDirectory(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode()&0111 != 0
}

func parseSemverTuple(raw string) ([3]int, bool) {
	trimmed := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	if idx := strings.IndexAny(trimmed, "-+"); idx >= 0 {
		trimmed = trimmed[:idx]
	}
	parts := strings.Split(trimmed, ".")
	if len(parts) < 1 || len(parts) > 3 {
		return [3]int{}, false
	}
	var tuple [3]int
	for i, part := range parts {
		if part == "" {
			return [3]int{}, false
		}
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return [3]int{}, false
		}
		tuple[i] = n
	}
	return tuple, true
}

func compareSemverDesc(a, b [3]int) int {
	for i := 0; i < 3; i++ {
		if a[i] != b[i] {
			if a[i] > b[i] {
				return -1
			}
			return 1
		}
	}
	return 0
}

func newestNodeVersionBinDirs(versionsDir, subPath string) []string {
	entries, err := os.ReadDir(versionsDir)
	if err != nil {
		return nil
	}
	type candidate struct {
		dir    string
		semver [3]int
		raw    string
	}
	var list []candidate
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		binDir := filepath.Join(versionsDir, entry.Name(), subPath)
		if !isExecutableFile(filepath.Join(binDir, "node")) {
			continue
		}
		semver, ok := parseSemverTuple(entry.Name())
		if !ok {
			continue
		}
		list = append(list, candidate{dir: binDir, semver: semver, raw: entry.Name()})
	}
	sort.Slice(list, func(i, j int) bool {
		if cmp := compareSemverDesc(list[i].semver, list[j].semver); cmp != 0 {
			return cmp < 0
		}
		return list[i].raw > list[j].raw
	})
	dirs := make([]string, len(list))
	for i, item := range list {
		dirs[i] = item.dir
	}
	return dirs
}

func buildAppToolPath(home, inheritedPath string) string {
	var parts []string
	seen := make(map[string]struct{})
	add := func(dir string) {
		if dir == "" || !filepath.IsAbs(dir) {
			return
		}
		clean := filepath.Clean(dir)
		if _, exists := seen[clean]; exists {
			return
		}
		seen[clean] = struct{}{}
		parts = append(parts, clean)
	}
	for _, dir := range filepath.SplitList(appToolPath) {
		add(dir)
	}
	if home != "" && filepath.IsAbs(home) {
		for _, rel := range []string{
			filepath.Join(home, ".local", "share", "fnm", "aliases", "default", "bin"),
			filepath.Join(home, "Library", "Application Support", "fnm", "aliases", "default", "bin"),
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, ".asdf", "shims"),
			filepath.Join(home, ".local", "share", "mise", "shims"),
			filepath.Join(home, ".nvm", "current", "bin"),
		} {
			if isDirectory(rel) {
				add(rel)
			}
		}
		for _, dir := range newestNodeVersionBinDirs(filepath.Join(home, ".local", "share", "fnm", "node-versions"), filepath.Join("installation", "bin")) {
			add(dir)
		}
		for _, dir := range newestNodeVersionBinDirs(filepath.Join(home, "Library", "Application Support", "fnm", "node-versions"), filepath.Join("installation", "bin")) {
			add(dir)
		}
		for _, dir := range newestNodeVersionBinDirs(filepath.Join(home, ".nvm", "versions", "node"), "bin") {
			add(dir)
		}
	}
	for _, dir := range filepath.SplitList(inheritedPath) {
		add(dir)
	}
	return strings.Join(parts, string(os.PathListSeparator))
}

func resolveNodeExecutable(requested, toolPath string) (string, error) {
	if requested != "" && requested != "node" {
		return requested, nil
	}
	for _, dir := range filepath.SplitList(toolPath) {
		if dir == "" {
			continue
		}
		candidate := filepath.Join(dir, "node")
		if isExecutableFile(candidate) {
			return candidate, nil
		}
	}
	return "", launchUserError("未找到可用的 Node.js 运行时（需要 >= 22.19.0）。请安装 Node.js（支持 Homebrew、fnm、nvm、volta 或官方安装包）后重试。")
}

func appBundle(executable string) string {
	macos := filepath.Dir(executable)
	contents := filepath.Dir(macos)
	app := filepath.Dir(contents)
	if filepath.Base(macos) == "MacOS" && filepath.Base(contents) == "Contents" &&
		strings.HasSuffix(filepath.Base(app), ".app") {
		return app
	}
	return ""
}

func appLaunchPaths(app, root, profile string, smoke bool) (string, string, error) {
	if root == "" {
		root = filepath.Join(app, "Contents", "Resources")
	}
	if profile == "" {
		if smoke {
			profile = os.TempDir()
		} else {
			name := strings.TrimSuffix(filepath.Base(app), ".app") + "资料"
			profile = filepath.Join(filepath.Dir(app), name)
		}
	}
	absolute, err := filepath.Abs(profile)
	if err != nil {
		return "", "", err
	}
	// Resolve the existing prefix before run creates a directory, including when
	// a newly named profile sits beneath a symlink.
	for parent := absolute; ; parent = filepath.Dir(parent) {
		actual, err := filepath.EvalSymlinks(parent)
		if err == nil {
			suffix, err := filepath.Rel(parent, absolute)
			if err != nil {
				return "", "", err
			}
			profile = filepath.Join(actual, suffix)
			bundlePath, profilePath := strings.ToLower(app), strings.ToLower(profile)
			if bundlePath == profilePath || strings.HasPrefix(profilePath, bundlePath+"/") ||
				strings.HasPrefix(bundlePath, strings.TrimSuffix(profilePath, "/")+"/") {
				return "", "", errors.New("试用资料目录必须独立于应用包")
			}
			return root, profile, nil
		}
		if !os.IsNotExist(err) || parent == filepath.Dir(parent) {
			return "", "", err
		}
	}
}
