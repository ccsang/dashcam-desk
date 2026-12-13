//go:build darwin

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

func TestClipboardImage(t *testing.T) {
	var fixture bytes.Buffer
	if err := png.Encode(&fixture, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	atLimit := make([]byte, maxClipboardImage+1)
	copy(atLimit, fixture.Bytes())
	for _, tc := range []struct {
		name   string
		format transfer.Format
		image  []byte
		err    error
	}{
		{"empty", transfer.PNG, nil, nil},
		{"unavailable", transfer.PNG, nil, transfer.ErrFormat},
		{"clipboard changed", transfer.PNG, nil, mygo.ErrClipboardChanged},
		{"synthetic PNG", transfer.PNG, fixture.Bytes(), nil},
		{"JPEG representation", "image/jpeg", []byte("jpeg fixture"), nil},
		{"WebP representation", "image/webp", []byte("webp fixture"), nil},
		{"exactly 10 MiB", transfer.PNG, atLimit[:maxClipboardImage], nil},
		{"over 10 MiB", transfer.PNG, atLimit, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			feedback := desktopFeedback{readClipboard: func(formats ...transfer.Format) (transfer.Data, error) {
				if !slices.Equal(formats, []transfer.Format{transfer.PNG, "image/jpeg", "image/webp"}) {
					t.Fatalf("unexpected clipboard formats: %v", formats)
				}
				return transfer.New(transfer.NewItem(transfer.Bytes(tc.format, tc.image))), tc.err
			}}
			got, err := feedback.clipboardImage()
			switch {
			case len(tc.image) > maxClipboardImage:
				if got != nil || err == nil || err.Error() != "截图超过 10 MB，请裁剪后重试。" {
					t.Fatalf("oversized image: result present=%t, err=%v", got != nil, err)
				}
			case tc.err == mygo.ErrClipboardChanged:
				if got != nil || err != tc.err {
					t.Fatalf("changed clipboard: result present=%t, err=%v", got != nil, err)
				}
			case len(tc.image) == 0:
				if got != nil || err != nil {
					t.Fatalf("empty clipboard: result present=%t, err=%v", got != nil, err)
				}
			default:
				if err != nil || got == nil || got.MimeType != string(tc.format) {
					t.Fatalf("missing %s result: result present=%t, err=%v", tc.format, got != nil, err)
				}
				decoded, err := base64.StdEncoding.DecodeString(got.Base64)
				if err != nil || !bytes.Equal(decoded, tc.image) {
					t.Fatalf("image payload differs: %v", err)
				}
			}
		})
	}
}

func TestNotifyExportDelivery(t *testing.T) {
	unavailable := errors.New("delivery failed")
	for _, tc := range []struct {
		name, request, title, body string
		supported                  bool
		showError, wantError       error
		shown                      bool
	}{
		{"success", `{"success":true,"label":"当前案件"}`, "证据包导出完成", "当前案件 · 材料已保存，可在案件详情查看", true, nil, nil, true},
		{"failure", `{"success":false,"label":"当前案件"}`, "证据包导出失败", "当前案件 · 请返回研判页查看原因并重试", true, nil, nil, true},
		{"unsupported", `{"success":true,"label":"当前案件"}`, "", "", false, nil, nil, false},
		{"permission denied", `{"success":true,"label":"当前案件"}`, "证据包导出完成", "当前案件 · 材料已保存，可在案件详情查看", true, mygo.ErrNotificationsDenied, nil, false},
		{"delivery error", `{"success":true,"label":"当前案件"}`, "证据包导出完成", "当前案件 · 材料已保存，可在案件详情查看", true, unavailable, unavailable, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var click func()
			notified := false
			feedback := desktopFeedback{
				notificationsSupported: func() bool { return tc.supported },
				showNotification: func(gotCtx context.Context, options mygo.NotificationOptions, onClick func()) error {
					notified = true
					if gotCtx != ctx || options.Title != tc.title || options.Body != tc.body || onClick == nil {
						t.Fatalf("unexpected notification: %+v", options)
					}
					if tc.showError == nil {
						click = onClick
					}
					return tc.showError
				},
			}
			focused := false
			shown, err := feedback.notifyExport(ctx, json.RawMessage(tc.request), func() { focused = true })
			if err != tc.wantError || shown != tc.shown || notified != tc.supported || focused {
				t.Fatalf("shown=%t, notification attempted=%t, focused=%t, error=%v", shown, notified, focused, err)
			}
			if shown {
				click()
				if !focused {
					t.Fatal("click did not activate the callback")
				}
			}
		})
	}
}

func TestNotifyExportValidation(t *testing.T) {
	feedback := desktopFeedback{}
	label := strings.Repeat("🙂", 50)
	atLimit, _ := json.Marshal(map[string]any{"success": false, "label": label})
	if shown, err := feedback.notifyExport(context.Background(), atLimit, nil); shown || err != nil {
		t.Fatalf("100 UTF-16 units: shown=%t, err=%v", shown, err)
	}
	for _, input := range []string{
		"null", "[]", `{"label":"text"}`, `{"success":true}`, `{"success":"true","label":"text"}`,
		`{"success":false,"label":2}`, `{"Success":false,"Label":"text"}`,
		`{"success":true,"label":"` + label + `字"}`,
	} {
		if shown, err := feedback.notifyExport(context.Background(), json.RawMessage(input), nil); shown || err == nil || err.Error() != "通知参数无效" {
			t.Errorf("%s: shown=%t, err=%v", input, shown, err)
		}
	}
}

func TestFeedbackRejectsCallsWithoutTrustedPage(t *testing.T) {
	desktop := &Desktop{
		origin: "http://127.0.0.1:12345",
		feedback: desktopFeedback{
			readClipboard: func(...transfer.Format) (transfer.Data, error) {
				t.Fatal("clipboard backend was called")
				return transfer.Data{}, nil
			},
			notificationsSupported: func() bool {
				t.Fatal("notifications backend was called")
				return false
			},
		},
	}
	if image, err := desktop.ReadClipboardImage(context.Background()); image != nil || err == nil {
		t.Fatalf("clipboard was accepted without a page: %v", err)
	}
	if shown, err := desktop.NotifyExport(context.Background(), json.RawMessage(`{"success":true,"label":"当前案件"}`)); shown || err == nil {
		t.Fatalf("notification was accepted without a page: %v", err)
	}
}
