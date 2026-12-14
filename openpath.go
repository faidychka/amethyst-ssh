package main

import (
	"os/exec"
	"runtime"
)

// openPath открывает файл или папку в системном менеджере. На Windows это
// explorer (он возвращает код 1 даже при успехе, поэтому ошибку игнорируем);
// на macOS open, на Linux xdg-open. Для папки открывается сама папка, для
// файла — программа по умолчанию.
func openPath(path string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("explorer", path)
	case "darwin":
		cmd = exec.Command("open", path)
	default:
		cmd = exec.Command("xdg-open", path)
	}
	_ = cmd.Start()
}

// revealPath показывает файл, выделяя его в менеджере (на Windows explorer /select).
func revealPath(path string) {
	if runtime.GOOS == "windows" {
		// explorer /select,"path" выделяет файл в открывшейся папке
		_ = exec.Command("explorer", "/select,"+path).Start()
		return
	}
	openPath(path)
}
