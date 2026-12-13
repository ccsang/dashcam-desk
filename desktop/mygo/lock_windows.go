//go:build windows

package main

import (
	"errors"
	"io"
	"path/filepath"
	"syscall"
)

type windowsFileLock struct {
	handle syscall.Handle
}

func (l windowsFileLock) Close() error {
	if l.handle == 0 || l.handle == syscall.InvalidHandle {
		return nil
	}
	return syscall.CloseHandle(l.handle)
}

func acquireProfileLock(profile string) (io.Closer, error) {
	path := filepath.Join(profile, ".mygo.lock")
	ptr, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(
		ptr,
		syscall.GENERIC_READ|syscall.GENERIC_WRITE,
		0,
		nil,
		syscall.CREATE_ALWAYS,
		syscall.FILE_ATTRIBUTE_NORMAL,
		0,
	)
	if err != nil {
		return nil, errors.New("该原型资料目录已有窗口正在使用")
	}
	return windowsFileLock{handle: handle}, nil
}
