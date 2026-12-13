//go:build windows

package main

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/egoist/mygo"
)

func desktopPlatform() string {
	return "win32"
}

func windowTitleBarStyle() (mygo.TitleBarStyle, int) {
	return mygo.TitleBarDefault, 0
}

func productionProfileDirName() string {
	return "Dashcam Desk"
}

func nodeExecutableName() string {
	return "node.exe"
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func defaultToolPathDirs(home string) []string {
	var candidates []string
	if programFiles := os.Getenv("ProgramFiles"); programFiles != "" {
		candidates = append(candidates, filepath.Join(programFiles, "nodejs"))
	} else {
		candidates = append(candidates, `C:\Program Files\nodejs`)
	}
	if programFilesX86 := os.Getenv("ProgramFiles(x86)"); programFilesX86 != "" {
		candidates = append(candidates, filepath.Join(programFilesX86, "nodejs"))
	}
	if programData := os.Getenv("ProgramData"); programData != "" {
		candidates = append(candidates, filepath.Join(programData, "chocolatey", "bin"))
	}
	localAppData := os.Getenv("LOCALAPPDATA")
	appData := os.Getenv("APPDATA")
	if localAppData != "" {
		candidates = append(candidates,
			filepath.Join(localAppData, "Programs", "nodejs"),
			filepath.Join(localAppData, "Microsoft", "WinGet", "Links"),
			filepath.Join(localAppData, "fnm", "aliases", "default"),
		)
	}
	if appData != "" {
		candidates = append(candidates, filepath.Join(appData, "fnm", "aliases", "default"))
	}
	if home != "" && filepath.IsAbs(home) {
		candidates = append(candidates,
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, "scoop", "shims"),
		)
	}
	var dirs []string
	for _, dir := range candidates {
		if isDirectory(dir) {
			dirs = append(dirs, dir)
		}
	}
	if localAppData != "" {
		dirs = append(dirs, newestNodeVersionBinDirs(filepath.Join(localAppData, "fnm", "node-versions"), "installation")...)
	}
	if appData != "" {
		dirs = append(dirs, newestNodeVersionBinDirs(filepath.Join(appData, "fnm", "node-versions"), "installation")...)
		dirs = append(dirs, newestNodeVersionBinDirs(filepath.Join(appData, "nvm"), "")...)
	}
	return dirs
}

func appBundle(executable string) string {
	dir := filepath.Dir(executable)
	info, err := os.Stat(filepath.Join(dir, "resources", "dist", "local", "server.mjs"))
	if err == nil && !info.IsDir() {
		return dir
	}
	return ""
}

func appResourcesDir(app string) string {
	return filepath.Join(app, "resources")
}

func defaultAppProfileName(app string) string {
	return filepath.Base(app) + "-data"
}

func openSystemPrivacySettings() error {
	return errors.New("仅 macOS 需要配置系统完全磁盘访问权限。")
}
