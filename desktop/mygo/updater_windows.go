//go:build windows

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/egoist/mygo"
)

func windowsInstallDir() (string, string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", "", err
	}
	if realExe, err := filepath.EvalSymlinks(exe); err == nil {
		exe = realExe
	}
	return filepath.Dir(exe), exe, nil
}

func platformUpdaterAvailability(channel string, smoke bool) (bool, string) {
	if smoke || channel != "production" || appUpdateFeed == "" || appUpdatePublicKey == "" {
		return false, "dev"
	}
	if _, err := parseUpdatePublicKey(appUpdatePublicKey); err != nil {
		return false, "dev"
	}
	dir, _, err := windowsInstallDir()
	if err != nil {
		return false, "unsupported"
	}
	probe, err := os.MkdirTemp(filepath.Dir(dir), ".dashcam-update-probe-")
	if err != nil {
		return false, "readonly"
	}
	_ = os.RemoveAll(probe)
	return true, ""
}

func platformCheckUpdate(ctx context.Context) (*pendingUpdateHandle, error) {
	if appUpdateFeed == "" {
		return nil, errors.New("当前构建未配置更新源")
	}
	client := newUpdaterHTTPClient()
	manifest, err := fetchUpdateManifest(ctx, client, appUpdateFeed)
	if err != nil {
		return nil, err
	}
	if compareVersions(manifest.Version, currentAppVersionString()) <= 0 {
		return nil, nil
	}
	return &pendingUpdateHandle{manifest: manifest}, nil
}

func platformInstallUpdate(
	ctx context.Context,
	pending *pendingUpdateHandle,
	progress func(downloaded, total int64),
) (stagedPackagePaths, error) {
	if pending == nil {
		return stagedPackagePaths{}, errors.New("缺少待安装更新")
	}
	pub, err := parseUpdatePublicKey(appUpdatePublicKey)
	if err != nil {
		return stagedPackagePaths{}, err
	}
	targetDir, _, err := windowsInstallDir()
	if err != nil {
		return stagedPackagePaths{}, err
	}
	workDir, err := os.MkdirTemp(filepath.Dir(targetDir), ".dashcam-update-")
	if err != nil {
		return stagedPackagePaths{}, fmt.Errorf("无法创建更新临时目录: %w", err)
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.RemoveAll(workDir)
		}
	}()

	archivePath := filepath.Join(workDir, "update.tar.gz")
	client := newUpdaterHTTPClient()
	if err := downloadAndVerifyArchive(ctx, client, pub, pending.manifest, archivePath, progress); err != nil {
		return stagedPackagePaths{}, err
	}

	appDir := filepath.Join(workDir, "app")
	f, err := os.Open(archivePath)
	if err != nil {
		return stagedPackagePaths{}, err
	}
	extractErr := extractTarGzSafely(f, appDir)
	_ = f.Close()
	if extractErr != nil {
		return stagedPackagePaths{}, extractErr
	}

	entries, err := os.ReadDir(appDir)
	if err != nil {
		return stagedPackagePaths{}, err
	}
	var names []string
	for _, entry := range entries {
		if entry.Name() != updaterFilesListName && entry.Name() != "portable.flag" {
			names = append(names, entry.Name())
		}
	}
	if len(names) == 0 {
		return stagedPackagePaths{}, errors.New("更新包内容为空")
	}
	_ = os.WriteFile(filepath.Join(appDir, updaterFilesListName), []byte(strings.Join(names, "\n")+"\n"), 0o644)

	cleanup = false
	return stagedPackagePaths{workDir: workDir, appDir: appDir}, nil
}

// Static PowerShell swap helper reading parameters strictly from environment variables to prevent injection.
const windowsSwapHelperScript = `$ErrorActionPreference = 'Stop'
$pidInt = [int]$env:DASHCAM_UPD_PID
$targetDir = $env:DASHCAM_UPD_TARGET
$stagedDir = $env:DASHCAM_UPD_STAGED
$workDir = $env:DASHCAM_UPD_WORK
$exePath = $env:DASHCAM_UPD_EXE
$newVersion = $env:DASHCAM_UPD_VERSION

for ($i = 0; $i -lt 600; $i++) {
  if (-not (Get-Process -Id $pidInt -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 100
}
Start-Sleep -Milliseconds 250

$listFile = Join-Path $targetDir '.mygo-files'
$ours = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$newEntries = @()
Get-ChildItem -Force -Path $stagedDir | ForEach-Object {
  if ($_.Name -ne '.mygo-files') {
    $null = $ours.Add($_.Name)
    $newEntries += $_.Name
  }
}

$moved = New-Object System.Collections.Generic.List[object]
$placed = New-Object System.Collections.Generic.List[object]
$suffix = ".old-$pidInt"

try {
  if (Test-Path $listFile) {
    foreach ($line in (Get-Content -Path $listFile -Encoding UTF8)) {
      $entryName = $line.Trim()
      if ([string]::IsNullOrEmpty($entryName) -or $ours.Contains($entryName)) { continue }
      $dst = Join-Path $targetDir $entryName
      if (Test-Path $dst) {
        $aside = Join-Path $targetDir (".$entryName$suffix")
        Move-Item -Force -Path $dst -Destination $aside
        $moved.Add(@($dst, $aside))
      }
    }
  }

  foreach ($entryName in ($newEntries + '.mygo-files')) {
    $src = Join-Path $stagedDir $entryName
    $dst = Join-Path $targetDir $entryName
    if (Test-Path $dst) {
      $aside = Join-Path $targetDir (".$entryName$suffix")
      Move-Item -Force -Path $dst -Destination $aside
      $moved.Add(@($dst, $aside))
    }
    Move-Item -Force -Path $src -Destination $dst
    $placed.Add(@($src, $dst))
  }

  foreach ($item in $moved) {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -Path $item[1]
  }

  if (-not [string]::IsNullOrEmpty($newVersion)) {
    $uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DashcamDesk'
    if (Test-Path $uninstallKey) {
      Set-ItemProperty -Path $uninstallKey -Name 'DisplayVersion' -Value $newVersion -ErrorAction SilentlyContinue
    }
  }
} catch {
  for ($i = $placed.Count - 1; $i -ge 0; $i--) {
    if (Test-Path $placed[$i][1]) {
      Move-Item -Force -ErrorAction SilentlyContinue -Path $placed[$i][1] -Destination $placed[$i][0]
    }
  }
  for ($i = $moved.Count - 1; $i -ge 0; $i--) {
    if (Test-Path $moved[$i][1]) {
      Move-Item -Force -ErrorAction SilentlyContinue -Path $moved[$i][1] -Destination $moved[$i][0]
    }
  }
  throw
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -Path $workDir
}

if (Test-Path $exePath) {
  Start-Process -FilePath $exePath -WorkingDirectory $targetDir
}
`

func platformTriggerRelaunch(stagedWork, stagedApp, newVersion string, releaseRuntime func()) error {
	if stagedWork == "" || stagedApp == "" {
		return errors.New("未找到已就绪的更新包")
	}
	targetDir, exePath, err := windowsInstallDir()
	if err != nil {
		return err
	}
	scriptPath := filepath.Join(stagedWork, "apply-update.ps1")
	if err := os.WriteFile(scriptPath, []byte(windowsSwapHelperScript), 0o600); err != nil {
		return err
	}
	if releaseRuntime != nil {
		releaseRuntime()
	}

	cmd := exec.Command(
		"powershell.exe",
		"-NoProfile",
		"-NonInteractive",
		"-WindowStyle", "Hidden",
		"-ExecutionPolicy", "Bypass",
		"-File", scriptPath,
	)
	cmd.Dir = filepath.Dir(targetDir)
	cmd.Env = append(os.Environ(),
		"DASHCAM_UPD_PID="+strconv.Itoa(os.Getpid()),
		"DASHCAM_UPD_TARGET="+targetDir,
		"DASHCAM_UPD_STAGED="+stagedApp,
		"DASHCAM_UPD_WORK="+stagedWork,
		"DASHCAM_UPD_EXE="+exePath,
		"DASHCAM_UPD_VERSION="+newVersion,
	)
	const createNoWindow = 0x08000000
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("无法启动更新安装程序: %w", err)
	}
	_ = cmd.Process.Release()
	mygo.App.Quit()
	return nil
}
