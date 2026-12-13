package main

import (
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

type launchUserError string

func (e launchUserError) Error() string {
	return string(e)
}

func isDirectory(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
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
		if !isExecutableFile(filepath.Join(binDir, nodeExecutableName())) {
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

func bundledRuntimeDir(root string) string {
	if root == "" {
		return ""
	}
	return filepath.Join(root, "runtime")
}

func isPortableBundle(app string) bool {
	if app == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(app, "portable.flag"))
	return err == nil && !info.IsDir()
}

func buildAppToolPath(home, inheritedPath string, extraDirs ...string) string {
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
	for _, dir := range extraDirs {
		if isDirectory(dir) {
			add(dir)
		}
	}
	for _, dir := range defaultToolPathDirs(home) {
		add(dir)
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
	exeName := nodeExecutableName()
	for _, dir := range filepath.SplitList(toolPath) {
		if dir == "" {
			continue
		}
		candidate := filepath.Join(dir, exeName)
		if isExecutableFile(candidate) {
			return candidate, nil
		}
	}
	return "", launchUserError("未找到可用的 Node.js 运行时（需要 >= 22.19.0）。请安装 Node.js（支持 Homebrew、fnm、nvm、volta 或官方安装包）后重试。")
}

func appLaunchPaths(app, root, profile string, smoke bool) (string, string, error) {
	if resolved, err := filepath.EvalSymlinks(app); err == nil {
		app = resolved
	}
	if root == "" {
		root = appResourcesDir(app)
	}
	if profile == "" {
		if smoke {
			profile = os.TempDir()
		} else {
			profile = filepath.Join(filepath.Dir(app), defaultAppProfileName(app))
		}
	}
	absolute, err := filepath.Abs(profile)
	if err != nil {
		return "", "", err
	}
	// Resolve the existing prefix before run creates a directory, including when
	// a newly named profile sits beneath a symlink.
	sep := string(filepath.Separator)
	for parent := absolute; ; parent = filepath.Dir(parent) {
		actual, err := filepath.EvalSymlinks(parent)
		if err == nil {
			suffix, err := filepath.Rel(parent, absolute)
			if err != nil {
				return "", "", err
			}
			profile = filepath.Join(actual, suffix)
			bundlePath, profilePath := strings.ToLower(app), strings.ToLower(profile)
			if bundlePath == profilePath || strings.HasPrefix(profilePath, bundlePath+sep) ||
				strings.HasPrefix(bundlePath, strings.TrimSuffix(profilePath, sep)+sep) {
				return "", "", errors.New("试用资料目录必须独立于应用包")
			}
			return root, profile, nil
		}
		if !os.IsNotExist(err) || parent == filepath.Dir(parent) {
			return "", "", err
		}
	}
}
