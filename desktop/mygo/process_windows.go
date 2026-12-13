//go:build windows

package main

import (
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"time"
)

func configureLocalServerCommand(command *exec.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}

func configureSubprocess(command *exec.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}

func stopLocalServerProcess(command *exec.Cmd, done <-chan struct{}) {
	select {
	case <-done:
		return
	default:
	}
	if command.Process != nil {
		kill := exec.Command("taskkill", "/F", "/T", "/PID", strconv.Itoa(command.Process.Pid))
		kill.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		if err := kill.Run(); err != nil {
			_ = command.Process.Kill()
		}
	}
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
	}
}

func shutdownSignals() []os.Signal {
	return []os.Signal{os.Interrupt}
}

func localServerBaseEnvKeys() []string {
	return []string{
		"PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR",
		"SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP",
		"USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH",
		"COMSPEC", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramData",
	}
}

func storeSubprocessEnv() []string {
	keys := []string{
		"PATH", "SystemRoot", "SYSTEMROOT", "WINDIR",
		"TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
		"COMSPEC", "PATHEXT",
	}
	env := make([]string, 0, len(keys))
	for _, key := range keys {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	return env
}
