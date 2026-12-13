//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework AppKit -framework AVFoundation -framework CoreMedia -framework CoreVideo -framework QuartzCore
#include <stdlib.h>
#include "native_player.h"
*/
import "C"

import (
	"runtime/cgo"
	"unsafe"
)

const nativePlayerAvailable = true

type nativePlayerDriver struct {
	handle   unsafe.Pointer
	callback cgo.Handle
}

func (p *nativePlayerDriver) open(window uintptr, path string, changed func()) bool {
	if window == 0 {
		return false
	}
	file := C.CString(path)
	defer C.free(unsafe.Pointer(file))
	p.callback = cgo.NewHandle(changed)
	p.handle = C.evidence_native_player_open(C.uintptr_t(window), file, C.uintptr_t(p.callback))
	if !p.active() {
		p.close()
	}
	return p.active()
}

func (p *nativePlayerDriver) active() bool { return p.handle != nil }

func (p *nativePlayerDriver) layout(rect nativePlayerLayout) {
	C.evidence_native_player_layout(p.handle,
		C.double(rect.X), C.double(rect.Y), C.double(rect.Width), C.double(rect.Height),
		C.double(rect.VideoX), C.double(rect.VideoY), C.double(rect.VideoWidth), C.double(rect.VideoHeight),
		nativeFlag(rect.Visible))
}

func (p *nativePlayerDriver) mute(value bool) {
	C.evidence_native_player_mute(p.handle, nativeFlag(value))
}

func (p *nativePlayerDriver) play(value bool) {
	C.evidence_native_player_play(p.handle, nativeFlag(value))
}

func (p *nativePlayerDriver) seek(seek nativePlayerSeek) {
	C.evidence_native_player_seek(p.handle, C.double(seek.Seconds), C.uint64_t(seek.ID))
}

func (p *nativePlayerDriver) state() nativePlayerState {
	state := C.evidence_native_player_state(p.handle)
	return nativePlayerState{
		Seconds: float64(state.seconds), Duration: float64(state.duration),
		Width: float64(state.width), Height: float64(state.height),
		SeekID: uint64(state.seek_id),
		Ready:  state.ready != 0, Frame: state.frame_ready != 0, Failed: state.failed != 0,
		Seeking: state.seeking != 0, Advancing: state.advancing != 0,
		Ended: state.ended != 0, Visible: state.visible != 0,
	}
}

func (p *nativePlayerDriver) presentedTime() float64 {
	return float64(C.evidence_native_player_presented_time(p.handle))
}

func (p *nativePlayerDriver) close() {
	C.evidence_native_player_close(p.handle)
	p.handle = nil
	if p.callback != 0 {
		p.callback.Delete()
		p.callback = 0
	}
}

//export evidenceNativePlayerChanged
func evidenceNativePlayerChanged(callback C.uintptr_t) {
	cgo.Handle(callback).Value().(func())()
}

func nativeFlag(value bool) C.int {
	if value {
		return 1
	}
	return 0
}
