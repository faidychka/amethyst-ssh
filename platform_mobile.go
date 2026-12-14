//go:build mobile

package main

import (
	"context"
	"errors"
)

// На iOS нет диалогов выбора файлов, локального терминала и импорта из локальных
// файлов Windows. Эти возможности заглушены — интерфейс просто не предлагает их.

var errMobile = errors.New("недоступно на мобильном устройстве")

func pickFolder(ctx context.Context, title string) (string, error)  { return "", errMobile }
func pickFiles(ctx context.Context, title string) ([]string, error) { return nil, errMobile }
func pickFile(ctx context.Context, title string, filters []fileFilter) (string, error) {
	return "", errMobile
}
func saveFile(ctx context.Context, title, suggested string, filters []fileFilter) (string, error) {
	return "", errMobile
}

// fatalStartup на мобильном: падать молча нельзя, но и диалога Wails нет —
// причина уже записана в crash.log, а мост вернёт ошибку наверх.
func fatalStartup(ctx context.Context, reason, logPath string) {}

// Локальный терминал: на iOS своей оболочки нет.
func (a *App) OpenLocal(cols, rows int) (string, error) { return "", errMobile }

// Импорт из локальных файлов Windows на телефоне недоступен.
func (a *App) TermoraPath() string                             { return "" }
func (a *App) ImportTermora(path string) (ImportResult, error) { return ImportResult{}, errMobile }
func (a *App) MobaPaths() []string                             { return nil }
func (a *App) PickImportFile() (string, error)                 { return "", errMobile }
func (a *App) ImportMoba(path string) (ImportResult, error)    { return ImportResult{}, errMobile }
