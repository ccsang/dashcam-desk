package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf16"

	"github.com/egoist/mygo"
)

var archiveCaseID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

var localHTTP = &http.Client{
	Transport: &http.Transport{}, // Connect directly to the app's loopback server.
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

type archiveIDs struct {
	CaseID   string `json:"caseId"`
	ExportID string `json:"exportId"`
}

type archiveCleanup struct {
	DeletedBytes int64    `json:"deletedBytes"`
	DeletedFiles int      `json:"deletedFiles"`
	Retained     []string `json:"retained"`
}

type archiveSaveResult struct {
	Canceled     bool            `json:"canceled"`
	Path         string          `json:"path,omitempty"`
	Cleanup      *archiveCleanup `json:"cleanup,omitempty"`
	CleanupError string          `json:"cleanupError,omitempty"`
}

func (d *Desktop) SaveCaseArchive(ctx context.Context, ids archiveIDs) (*archiveSaveResult, error) {
	window, err := d.caller(ctx)
	if err != nil {
		return nil, err
	}
	if !archiveCaseID.MatchString(ids.CaseID) || !validArchiveExportID(ids.ExportID) {
		return nil, errors.New("素材版本无效。")
	}
	if d.desktopToken == "" {
		return nil, errors.New("本地服务不可用，请重启证据台。")
	}
	endpoint := d.origin + "/api/local/history/" + url.PathEscape(ids.CaseID) +
		"/export/" + url.PathEscape(ids.ExportID) + "/archive"
	result, err := prepareCaseArchive(ctx, endpoint, d.desktopToken)
	if err != nil {
		return nil, err
	}

	profile, err := os.OpenRoot(d.profile)
	if err != nil {
		return nil, err
	}
	defer profile.Close()
	if err := profile.Mkdir("exports", 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	exports, err := d.profileExports()
	if err != nil {
		return nil, err
	}
	choice, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent: window, Title: "保存创作素材", DefaultPath: filepath.Join(exports, "创作素材.zip"),
		ButtonLabel: "保存", CreateDirectories: true,
		Filters: []mygo.FileFilter{{Name: "ZIP 素材包", Extensions: []string{"zip"}}},
	})
	if err != nil {
		return nil, err
	}
	if choice == "" {
		result.Canceled = true
		return result, nil
	}
	if !validAbsolutePath(choice) || !strings.EqualFold(filepath.Ext(choice), ".zip") {
		return nil, errors.New("请选择 ZIP 素材包文件。")
	}
	parent, err := canonicalDirectory(filepath.Dir(choice))
	if err != nil {
		return nil, err
	}
	// Keep both the temporary file and the rename relative to the validated directory.
	var destination *os.Root
	if d.channel == "production" {
		destination, err = os.OpenRoot(parent)
	} else {
		if !d.insideProfile(parent) {
			return nil, errors.New("测试版仅保存到独立测试目录的子文件夹。")
		}
		relative, relErr := filepath.Rel(d.profile, parent)
		if relErr != nil {
			return nil, relErr
		}
		destination, err = profile.OpenRoot(relative)
	}
	if err != nil {
		return nil, err
	}
	defer destination.Close()
	name := filepath.Base(choice)
	if err := writeCaseArchive(ctx, endpoint+"/download", d.desktopToken, destination, name); err != nil {
		return nil, err
	}
	result.Path = filepath.Join(parent, name)
	mygo.Shell.ShowItemInFolder(result.Path)
	return result, nil
}

func validArchiveExportID(id string) bool {
	return id != "" && id != "." && id != ".." && len(utf16.Encode([]rune(id))) <= 256 &&
		!strings.ContainsAny(id, "/\\\x00")
}

func validArchiveDownloadPath(path string) bool {
	parts := strings.Split(path, "/")
	return len(parts) == 9 && parts[0] == "" && parts[1] == "api" && parts[2] == "local" &&
		parts[3] == "history" && archiveCaseID.MatchString(parts[4]) && parts[5] == "export" &&
		validArchiveExportID(parts[6]) && parts[7] == "archive" && parts[8] == "download"
}

func archiveRequest(ctx context.Context, method, endpoint, desktopToken string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, method, endpoint, nil)
	if err != nil {
		return nil, err
	}
	if desktopToken != "" {
		request.Header.Set("X-Accidant-Desktop-Token", desktopToken)
	}
	return localHTTP.Do(request)
}

func prepareCaseArchive(ctx context.Context, endpoint, desktopToken string) (*archiveSaveResult, error) {
	response, err := archiveRequest(ctx, http.MethodPost, endpoint, desktopToken)
	if err != nil {
		return nil, fmt.Errorf("无法准备归档：%w", err)
	}
	defer response.Body.Close()
	var info struct {
		Status       string          `json:"status"`
		Missing      []string        `json:"missing"`
		Cleanup      *archiveCleanup `json:"cleanup"`
		CleanupError string          `json:"cleanupError"`
		Error        struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&info); err != nil {
		return nil, errors.New("无法读取归档准备结果，请重试。")
	}
	if response.StatusCode != http.StatusOK || info.Status != "ready" {
		if info.Error.Message != "" {
			return nil, errors.New(info.Error.Message)
		}
		if len(info.Missing) > 0 {
			for i, path := range info.Missing {
				info.Missing[i] = filepath.Base(path)
			}
			return nil, fmt.Errorf("无法归档，缺少文件：%s", strings.Join(info.Missing, "、"))
		}
		return nil, errors.New("归档尚未就绪，请重试。")
	}
	return &archiveSaveResult{Cleanup: info.Cleanup, CleanupError: info.CleanupError}, nil
}

func writeCaseArchive(ctx context.Context, endpoint, desktopToken string, destination *os.Root, name string) error {
	response, err := archiveRequest(ctx, http.MethodGet, endpoint, desktopToken)
	if err != nil {
		return fmt.Errorf("归档读取失败：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != "application/zip" {
		return errors.New("归档读取失败，请重试。")
	}

	temporary := ".archive-" + rand.Text() + ".tmp"
	file, err := destination.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return fmt.Errorf("无法创建临时素材包：%w", err)
	}
	defer destination.Remove(temporary)
	_, copyErr := io.Copy(file, response.Body)
	if err := errors.Join(copyErr, file.Close()); err != nil {
		return fmt.Errorf("无法写入素材包：%w", err)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := destination.Rename(temporary, name); err != nil {
		return fmt.Errorf("无法保存素材包：%w", err)
	}
	return nil
}
