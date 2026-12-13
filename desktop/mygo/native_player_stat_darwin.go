//go:build darwin

package main

import (
	"os"
	"strconv"
	"syscall"
)

func matchNativeSourceStat(info os.FileInfo, file nativeSource) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok &&
		file.Device == strconv.FormatInt(int64(stat.Dev), 10) &&
		file.Inode == strconv.FormatUint(stat.Ino, 10) &&
		file.Size == strconv.FormatInt(info.Size(), 10) &&
		file.Modified == strconv.FormatInt(info.ModTime().UnixNano(), 10) &&
		file.Changed == strconv.FormatInt(stat.Ctimespec.Nano(), 10)
}
