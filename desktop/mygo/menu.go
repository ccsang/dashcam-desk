package main

import (
	"context"
	"runtime"
	"strings"

	"github.com/egoist/mygo"
)

func installDesktopMenu(locale, title string, manager *appUpdaterManager, parentLifetime context.Context) {
	if runtime.GOOS != "darwin" || manager == nil {
		return
	}
	isEn := strings.HasPrefix(strings.ToLower(locale), "en")
	checkLabel := "检查更新…"
	if isEn {
		checkLabel = "Check for Updates…"
	}
	appSubmenu := []*mygo.MenuItem{
		{Role: mygo.RoleAbout},
		mygo.Separator(),
		{
			Label: checkLabel,
			Click: func(*mygo.MenuItem, *mygo.Window) {
				manager.notifyOpenRequested()
				go func() {
					_, _ = manager.Check(parentLifetime, true)
				}()
			},
		},
		mygo.Separator(),
		{Role: mygo.RoleServices},
		mygo.Separator(),
		{Role: mygo.RoleHide},
		{Role: mygo.RoleHideOthers},
		{Role: mygo.RoleUnhide},
		mygo.Separator(),
		{Role: mygo.RoleQuit},
	}
	menu := mygo.NewMenu([]*mygo.MenuItem{
		{Label: title, Submenu: appSubmenu},
		{Role: mygo.RoleFileMenu},
		{Role: mygo.RoleEditMenu},
		{Role: mygo.RoleViewMenu},
		{Role: mygo.RoleWindowMenu},
	})
	mygo.App.SetMenu(menu)
}
