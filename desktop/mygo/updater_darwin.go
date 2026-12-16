//go:build darwin

package main

import (
	"context"
	"errors"
	"time"

	"github.com/egoist/mygo"
)

func platformUpdaterAvailability(channel string, smoke bool) (bool, string) {
	if smoke || channel != "production" || appUpdateFeed == "" || appUpdatePublicKey == "" || mygo.IsDev() {
		return false, "dev"
	}
	if !mygo.Updater.Enabled() {
		return false, "readonly"
	}
	return true, ""
}

func platformCheckUpdate(ctx context.Context) (*pendingUpdateHandle, error) {
	up, err := mygo.Updater.Check(ctx)
	if err != nil {
		return nil, err
	}
	if up == nil {
		return nil, nil
	}
	var dateStr string
	if !up.Date.IsZero() {
		dateStr = up.Date.UTC().Format(time.RFC3339)
	}
	return &pendingUpdateHandle{
		manifest: updateManifest{
			Version: up.Version,
			Notes:   up.Notes,
			Date:    dateStr,
		},
		native: up,
	}, nil
}

func platformInstallUpdate(
	ctx context.Context,
	pending *pendingUpdateHandle,
	progress func(downloaded, total int64),
) (stagedPackagePaths, error) {
	if pending == nil || pending.native == nil {
		return stagedPackagePaths{}, errors.New("缺少可用的更新元数据")
	}
	if err := pending.native.Install(ctx, progress); err != nil {
		return stagedPackagePaths{}, err
	}
	return stagedPackagePaths{}, nil
}

func platformTriggerRelaunch(_ string, _ string, _ string, _ func()) error {
	// On macOS, mygo.App.Relaunch() runs the standard quit sequence (which fires
	// OnWillQuit to shut down the local Node runtime cleanly) before staging the
	// relaunch flag for the helper. Killing the runtime before Relaunch() would
	// leave the app broken if quit is canceled.
	mygo.App.Relaunch()
	return nil
}
