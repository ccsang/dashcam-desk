//go:build !darwin

package main

import "os"

func matchNativeSourceStat(os.FileInfo, nativeSource) bool {
	return false
}
