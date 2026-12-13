//go:build darwin

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"unicode/utf16"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

const maxClipboardImage = 10 * 1024 * 1024

var clipboardImageFormats = []transfer.Format{transfer.PNG, "image/jpeg", "image/webp"}

type clipboardImage struct {
	MimeType string `json:"mimeType"`
	Base64   string `json:"base64"`
}

type desktopFeedback struct {
	readClipboard          func(...transfer.Format) (transfer.Data, error)
	notificationsSupported func() bool
	showNotification       func(context.Context, mygo.NotificationOptions, func()) error
}

func systemFeedback() desktopFeedback {
	return desktopFeedback{
		readClipboard:          mygo.Clipboard.Read,
		notificationsSupported: mygo.NotificationsSupported,
		showNotification: func(ctx context.Context, options mygo.NotificationOptions, onClick func()) error {
			notice := mygo.NewNotification(options)
			notice.OnClick(onClick)
			return notice.ShowContext(ctx)
		},
	}
}

func (d *Desktop) ReadClipboardImage(ctx context.Context) (*clipboardImage, error) {
	if _, err := d.caller(ctx); err != nil {
		return nil, err
	}
	return d.feedback.clipboardImage()
}

func (f desktopFeedback) clipboardImage() (*clipboardImage, error) {
	if f.readClipboard == nil {
		return nil, nil
	}
	// MyGo exposes TIFF as PNG on macOS.
	data, err := f.readClipboard(clipboardImageFormats...)
	if errors.Is(err, transfer.ErrFormat) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	for _, item := range data.Items() {
		for _, format := range clipboardImageFormats {
			image, err := item.Read(format)
			if errors.Is(err, transfer.ErrFormat) {
				continue
			}
			if err != nil {
				return nil, err
			}
			if len(image) == 0 {
				continue
			}
			if len(image) > maxClipboardImage {
				return nil, errors.New("截图超过 10 MB，请裁剪后重试。")
			}
			return &clipboardImage{MimeType: string(format), Base64: base64.StdEncoding.EncodeToString(image)}, nil
		}
	}
	return nil, nil
}

func (d *Desktop) NotifyExport(ctx context.Context, value json.RawMessage) (bool, error) {
	window, err := d.caller(ctx)
	if err != nil {
		return false, err
	}
	return d.feedback.notifyExport(ctx, value, func() {
		if !window.IsDestroyed() {
			window.Restore()
			window.Show()
			window.Focus()
		}
	})
}

func (f desktopFeedback) notifyExport(ctx context.Context, value json.RawMessage, onClick func()) (bool, error) {
	var request struct {
		Success *bool   `json:"success"`
		Label   *string `json:"label"`
	}
	if jsonv2.Unmarshal(value, &request) != nil || request.Success == nil || request.Label == nil ||
		len(utf16.Encode([]rune(*request.Label))) > 100 {
		return false, errors.New("通知参数无效")
	}
	if f.notificationsSupported == nil || !f.notificationsSupported() {
		return false, nil
	}
	options := mygo.NotificationOptions{Title: "证据包导出失败", Body: *request.Label + " · 请返回研判页查看原因并重试"}
	if *request.Success {
		options.Title = "证据包导出完成"
		options.Body = *request.Label + " · 材料已保存，可在案件详情查看"
	}
	err := f.showNotification(ctx, options, onClick)
	if errors.Is(err, mygo.ErrNotificationsDenied) {
		return false, nil
	}
	return err == nil, err
}
