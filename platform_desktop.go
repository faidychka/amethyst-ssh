//go:build !mobile

package main

import (
	"context"
	"fmt"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// Платформенные операции десктопа через Wails: диалоги выбора файлов и
// сообщение об ошибке запуска. На мобильном у этих функций другие реализации
// (platform_mobile.go).

func wailsFilters(fs []fileFilter) []runtime.FileFilter {
	out := make([]runtime.FileFilter, 0, len(fs))
	for _, f := range fs {
		out = append(out, runtime.FileFilter{DisplayName: f.name, Pattern: f.pattern})
	}
	return out
}

func pickFolder(ctx context.Context, title string) (string, error) {
	return runtime.OpenDirectoryDialog(ctx, runtime.OpenDialogOptions{Title: title})
}

func pickFiles(ctx context.Context, title string) ([]string, error) {
	return runtime.OpenMultipleFilesDialog(ctx, runtime.OpenDialogOptions{Title: title})
}

func pickFile(ctx context.Context, title string, filters []fileFilter) (string, error) {
	return runtime.OpenFileDialog(ctx, runtime.OpenDialogOptions{Title: title, Filters: wailsFilters(filters)})
}

func saveFile(ctx context.Context, title, suggested string, filters []fileFilter) (string, error) {
	return runtime.SaveFileDialog(ctx, runtime.SaveDialogOptions{Title: title, DefaultFilename: suggested, Filters: wailsFilters(filters)})
}

// fatalStartup показывает причину несостоявшегося запуска и закрывает приложение.
func fatalStartup(ctx context.Context, reason, logPath string) {
	_, _ = runtime.MessageDialog(ctx, runtime.MessageDialogOptions{
		Type:    runtime.ErrorDialog,
		Title:   "Amethyst SSH не запустился",
		Message: fmt.Sprintf("%s\n\nПодробности записаны в %s", reason, logPath),
	})
	runtime.Quit(ctx)
}
