//go:build windows

package main

import (
	"os"
	"syscall"
)

// isHiddenLocal: скрытый файл Windows или имя с точкой.
func isHiddenLocal(name string, fi os.FileInfo) bool {
	if len(name) > 0 && name[0] == '.' {
		return true
	}
	if d, ok := fi.Sys().(*syscall.Win32FileAttributeData); ok {
		return d.FileAttributes&syscall.FILE_ATTRIBUTE_HIDDEN != 0
	}
	return false
}
