//go:build !windows

package main

import "os"

func isHiddenLocal(name string, _ os.FileInfo) bool {
	return len(name) > 0 && name[0] == '.'
}
