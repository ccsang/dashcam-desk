//go:build darwin

package main

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
)

// Finder doesn't inherit the terminal's Homebrew PATH.
const appToolPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

func desktopPlatform() string {
	return "darwin"
}

func windowTitleBarStyle() (mygo.TitleBarStyle, int) {
	return mygo.TitleBarHidden, 44
}

func productionProfileDirName() string {
	return "证据台 MyGo"
}

func nodeExecutableName() string {
	return "node"
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode()&0111 != 0
}

func defaultToolPathDirs(home string) []string {
	dirs := filepath.SplitList(appToolPath)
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
				dirs = append(dirs, rel)
			}
		}
		dirs = append(dirs, newestNodeVersionBinDirs(filepath.Join(home, ".local", "share", "fnm", "node-versions"), filepath.Join("installation", "bin"))...)
		dirs = append(dirs, newestNodeVersionBinDirs(filepath.Join(home, "Library", "Application Support", "fnm", "node-versions"), filepath.Join("installation", "bin"))...)
		dirs = append(dirs, newestNodeVersionBinDirs(filepath.Join(home, ".nvm", "versions", "node"), "bin")...)
	}
	return dirs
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

func appResourcesDir(app string) string {
	return filepath.Join(app, "Contents", "Resources")
}

func defaultAppProfileName(app string) string {
	return strings.TrimSuffix(filepath.Base(app), ".app") + "资料"
}

func openSystemPrivacySettings() error {
	return mygo.Shell.OpenExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
}
