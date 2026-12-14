package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime/debug"
	"time"
)

// logCrash записывает причину падения в crash.log в папке с данными.
func logCrash(r interface{}) string {
	path := filepath.Join(configDir(), "crash.log")
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return path
	}
	defer f.Close()
	fmt.Fprintf(f, "==== %s\n%v\n\n%s\n", time.Now().Format("2006-01-02 15:04:05"), r, debug.Stack())
	return path
}
