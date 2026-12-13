//go:build !darwin || !cgo

package main

import "math"

const nativePlayerAvailable = false

type nativePlayerDriver struct{}

func (*nativePlayerDriver) open(uintptr, string, func()) bool { return false }
func (*nativePlayerDriver) active() bool                      { return false }
func (*nativePlayerDriver) layout(nativePlayerLayout)         {}
func (*nativePlayerDriver) mute(bool)                         {}
func (*nativePlayerDriver) play(bool)                         {}
func (*nativePlayerDriver) seek(nativePlayerSeek)             {}
func (*nativePlayerDriver) state() nativePlayerState          { return nativePlayerState{} }
func (*nativePlayerDriver) presentedTime() float64            { return math.NaN() }
func (*nativePlayerDriver) close()                            {}
