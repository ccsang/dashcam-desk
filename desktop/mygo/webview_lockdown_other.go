//go:build !darwin || !cgo

package main

func lockWindowWebViewToLoopback(_ uintptr, _ int) error {
	return nil
}
