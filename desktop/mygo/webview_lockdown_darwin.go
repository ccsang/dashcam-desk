//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework AppKit -framework WebKit -framework Network
#include "webview_lockdown_darwin.h"
*/
import "C"

import "fmt"

func lockWindowWebViewToLoopback(window uintptr, guardPort int) error {
	rc := int(C.evidence_lock_webview_loopback(C.uintptr_t(window), C.int(guardPort)))
	if rc < 0 {
		return fmt.Errorf("无法绑定 WebView 回环代理 (code %d)", rc)
	}
	return nil
}
