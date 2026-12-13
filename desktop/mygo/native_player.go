//go:build darwin

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"syscall"
	"time"

	"github.com/egoist/mygo"
)

const nativeSourceEndpoint = "/api/local/desktop/mygo-native-source"

var (
	nativeReviewState = mygo.NewEvent[nativePlayerState]("evidence-native-review-state")
	nativeVideoID     = regexp.MustCompile(`^[a-zA-Z0-9_-]{16,128}$`)
	nativeFingerprint = regexp.MustCompile(`^[a-zA-Z0-9_-]{43}$`)
	nativeUnavailable = errors.New("原生播放不可用")
	nativeSourceError = errors.New("原片不可用，请重新扫描")
	nativeSourceHTTP  = &http.Client{
		Transport: &http.Transport{
			MaxIdleConns:        4,
			MaxIdleConnsPerHost: 2,
			IdleConnTimeout:     15 * time.Second,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
)

type nativeSourceRequest struct {
	VideoID     string `json:"videoId"`
	Fingerprint string `json:"fingerprint"`
}

type nativeSource struct {
	Path     string `json:"path"`
	Device   string `json:"device"`
	Inode    string `json:"inode"`
	Size     string `json:"size"`
	Modified string `json:"modified"`
	Changed  string `json:"changed"`
}

type nativePlayerOpen struct {
	nativePlayerUpdate
	nativeSourceRequest
}

type nativePlayerLayout struct {
	X           float64 `json:"x"`
	Y           float64 `json:"y"`
	Width       float64 `json:"width"`
	Height      float64 `json:"height"`
	VideoX      float64 `json:"videoX"`
	VideoY      float64 `json:"videoY"`
	VideoWidth  float64 `json:"videoWidth"`
	VideoHeight float64 `json:"videoHeight"`
	Visible     bool    `json:"visible"`
}

type nativePlayerSeek struct {
	Seconds float64 `json:"seconds"`
	ID      uint64  `json:"id"`
}

type nativePlayerUpdate struct {
	Session   int64               `json:"session"`
	Seek      *nativePlayerSeek   `json:"seek"`
	Play      *bool               `json:"play"`
	Muted     *bool               `json:"muted"`
	Layout    *nativePlayerLayout `json:"layout"`
	ReadFrame bool                `json:"readFrame"`
}

type nativePlayerState struct {
	Session          int64    `json:"session"`
	Version          uint64   `json:"version"`
	SeekID           uint64   `json:"seekId"`
	Seconds          float64  `json:"seconds"`
	Duration         float64  `json:"duration"`
	Width            float64  `json:"width"`
	Height           float64  `json:"height"`
	Ready            bool     `json:"ready"`
	Frame            bool     `json:"frame"`
	Failed           bool     `json:"failed"`
	Seeking          bool     `json:"seeking"`
	Advancing        bool     `json:"advancing"`
	Ended            bool     `json:"ended"`
	Visible          bool     `json:"visible"`
	PresentedSeconds *float64 `json:"presentedSeconds,omitempty"`
}

// All fields other than the immutable token are accessed on the AppKit thread.
type reviewNativePlayer struct {
	token   string
	session int64
	version uint64
	opening bool
	stopped bool
	driver  nativePlayerDriver
}

func (p *reviewNativePlayer) clear() {
	mygo.RunOnMain(func() {
		p.opening = false
		p.driver.close()
	})
}

func (p *reviewNativePlayer) shutdown() {
	mygo.RunOnMain(func() {
		p.stopped = true
		p.opening = false
		p.driver.close()
	})
}

func (d *Desktop) nativeCaller(ctx context.Context) (*mygo.Window, error) {
	if d.nativePlayer.token == "" {
		return nil, nativeUnavailable
	}
	return d.caller(ctx)
}

func (d *Desktop) fetchNativeSource(ctx context.Context, source nativeSourceRequest) (nativeSource, error) {
	var file nativeSource
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	body, err := json.Marshal(source)
	if err != nil || !d.isLocalOrigin(d.origin) {
		return file, nativeSourceError
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, d.origin+nativeSourceEndpoint, bytes.NewReader(body))
	if err != nil {
		return file, nativeSourceError
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Accidant-MyGo-Native-Token", d.nativePlayer.token)
	response, err := nativeSourceHTTP.Do(request)
	if err != nil {
		return file, nativeSourceError
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(response.Body, 16*1024)).Decode(&file) != nil {
		return file, nativeSourceError
	}
	return file, nil
}

func (d *Desktop) validNativeSource(file nativeSource) bool {
	if !validAbsolutePath(file.Path) || (d.channel == "test" && !d.insideProfile(file.Path)) {
		return false
	}
	canonical, err := filepath.EvalSymlinks(file.Path)
	if err != nil || canonical != file.Path {
		return false
	}
	info, err := os.Lstat(canonical)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok &&
		file.Device == strconv.FormatInt(int64(stat.Dev), 10) &&
		file.Inode == strconv.FormatUint(stat.Ino, 10) &&
		file.Size == strconv.FormatInt(info.Size(), 10) &&
		file.Modified == strconv.FormatInt(info.ModTime().UnixNano(), 10) &&
		file.Changed == strconv.FormatInt(stat.Ctimespec.Nano(), 10)
}

func (d *Desktop) OpenNativeReviewPlayer(ctx context.Context, request nativePlayerOpen) (nativePlayerState, error) {
	var state nativePlayerState
	window, err := d.nativeCaller(ctx)
	if err != nil {
		return state, err
	}
	if !request.valid() || !nativeVideoID.MatchString(request.VideoID) || !nativeFingerprint.MatchString(request.Fingerprint) {
		return state, nativeSourceError
	}
	page := mygo.CallerPage(ctx)
	player := &d.nativePlayer
	accepted := false
	mygo.RunOnMain(func() {
		if !player.stopped && request.Session > player.session {
			player.session = request.Session
			player.opening = true
			player.driver.close()
			accepted = true
		}
	})
	if !accepted {
		return state, nativeUnavailable
	}
	file, lookupErr := d.fetchNativeSource(ctx, request.nativeSourceRequest)
	err = nativeUnavailable
	mygo.RunOnMain(func() {
		if player.session != request.Session || !player.opening || player.stopped {
			return
		}
		player.opening = false
		switch {
		case ctx.Err() != nil:
		case lookupErr != nil || !d.validNativeSource(file):
			err = nativeSourceError
		default:
			changed := func() {
				if !player.stopped && player.session == request.Session && player.driver.active() {
					_ = nativeReviewState.EmitPage(page, player.snapshot())
				}
			}
			if player.driver.open(window.NativeHandle(), file.Path, changed) {
				player.apply(request.nativePlayerUpdate)
				state, err = player.snapshot(), nil
			}
		}
	})
	return state, err
}

func (layout nativePlayerLayout) valid() bool {
	for _, value := range []float64{layout.X, layout.Y, layout.Width, layout.Height,
		layout.VideoX, layout.VideoY, layout.VideoWidth, layout.VideoHeight} {
		if math.IsNaN(value) || math.Abs(value) > 100000 {
			return false
		}
	}
	return layout.Width >= 0 && layout.Height >= 0 && layout.VideoWidth >= 0 && layout.VideoHeight >= 0
}

func (request nativePlayerUpdate) valid() bool {
	return request.Session > 0 && (request.Layout == nil || request.Layout.valid()) &&
		(request.Seek == nil || (request.Seek.ID > 0 && request.Seek.Seconds >= 0 && request.Seek.Seconds <= 7*24*3600))
}

func (p *reviewNativePlayer) apply(request nativePlayerUpdate) {
	if request.Muted != nil {
		p.driver.mute(*request.Muted)
	}
	if request.Seek != nil {
		p.driver.seek(*request.Seek)
	}
	if request.Play != nil {
		p.driver.play(*request.Play)
	}
	if request.Layout != nil {
		p.driver.layout(*request.Layout)
	}
}

func (p *reviewNativePlayer) snapshot() nativePlayerState {
	state := p.driver.state()
	p.version++
	state.Session, state.Version = p.session, p.version
	return state
}

func (d *Desktop) UpdateNativeReviewPlayer(ctx context.Context, request nativePlayerUpdate) (nativePlayerState, error) {
	var state nativePlayerState
	if _, err := d.nativeCaller(ctx); err != nil {
		return state, err
	}
	if !request.valid() {
		return state, nativeUnavailable
	}
	err := nativeUnavailable
	player := &d.nativePlayer
	mygo.RunOnMain(func() {
		if player.session != request.Session || player.stopped || !player.driver.active() {
			return
		}
		player.apply(request)
		state, err = player.snapshot(), nil
		if request.ReadFrame {
			seconds := player.driver.presentedTime()
			if seconds >= 0 && !math.IsInf(seconds, 0) {
				state.PresentedSeconds = &seconds
			}
		}
	})
	return state, err
}

func (d *Desktop) CloseNativeReviewPlayer(ctx context.Context, session int64) error {
	if _, err := d.nativeCaller(ctx); err != nil {
		return err
	}
	player := &d.nativePlayer
	mygo.RunOnMain(func() {
		if session >= player.session {
			player.session = session
			player.opening = false
			player.driver.close()
		}
	})
	return nil
}
