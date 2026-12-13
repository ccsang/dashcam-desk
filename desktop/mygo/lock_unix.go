//go:build !windows

package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"syscall"
)

func acquireProfileLock(profile string) (io.Closer, error) {
	lock, err := os.OpenFile(filepath.Join(profile, ".mygo.lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = lock.Close()
		return nil, errors.New("该原型资料目录已有窗口正在使用")
	}
	return lock, nil
}
