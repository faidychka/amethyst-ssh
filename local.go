//go:build !mobile

package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strconv"

	"github.com/aymanbagabas/go-pty"
)

// Локальный терминал (Ctrl+L) и SFTP-команда (Shift+Ctrl+P) работают через
// псевдотерминал: ConPTY на Windows, обычный pty на Linux и macOS.

// resolveProgram превращает "powershell.exe" в полный путь через PATH.
func resolveProgram(name string) string {
	if filepath.IsAbs(name) {
		return name
	}
	if p, err := exec.LookPath(name); err == nil {
		if abs, err := filepath.Abs(p); err == nil {
			return abs
		}
		return p
	}
	if goruntime.GOOS == "windows" {
		root := os.Getenv("SystemRoot")
		if root == "" {
			root = `C:\Windows`
		}
		for _, dir := range []string{
			filepath.Join(root, "System32", "WindowsPowerShell", "v1.0"),
			filepath.Join(root, "System32"),
		} {
			cand := filepath.Join(dir, name)
			if _, err := os.Stat(cand); err == nil {
				return cand
			}
		}
	}
	return name
}

// shellFor выбирает оболочку для локального терминала по настройке.
func shellFor(choice string) (string, []string) {
	if goruntime.GOOS == "windows" {
		switch choice {
		case "powershell":
			return "powershell.exe", []string{"-NoLogo"}
		case "pwsh":
			return "pwsh.exe", []string{"-NoLogo"}
		case "cmd":
			return "cmd.exe", nil
		case "wsl":
			return "wsl.exe", nil
		case "", "auto":
			if p, err := exec.LookPath("pwsh.exe"); err == nil {
				return p, []string{"-NoLogo"}
			}
			return "powershell.exe", []string{"-NoLogo"}
		}
		return choice, nil // свой путь к программе
	}
	if choice != "" && choice != "auto" && choice != "powershell" && choice != "pwsh" && choice != "cmd" && choice != "wsl" {
		return choice, nil
	}
	if sh := os.Getenv("SHELL"); sh != "" {
		return sh, []string{"-l"}
	}
	return "/bin/bash", []string{"-l"}
}

type localOpts struct {
	hostID     string
	name       string
	args       []string
	cols, rows int
	exitReason string
	cleanup    func()
}

// OpenLocal запускает программу в новом псевдотерминале и подключает к вкладке.
func (s *Sessions) OpenLocal(o localOpts) (string, error) {
	if o.cols <= 0 {
		o.cols = 120
	}
	if o.rows <= 0 {
		o.rows = 32
	}
	cleanup := func() {
		if o.cleanup != nil {
			o.cleanup()
		}
	}
	// go-pty на Windows ищет относительное имя в рабочей папке, а не в PATH,
	// поэтому заранее находим полный путь к программе
	o.name = resolveProgram(o.name)
	p, err := pty.New()
	if err != nil {
		cleanup()
		return "", err
	}
	_ = p.Resize(o.cols, o.rows)
	cmd := p.Command(o.name, o.args...)
	if home, err := os.UserHomeDir(); err == nil {
		cmd.Dir = home
	}
	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	if err := cmd.Start(); err != nil {
		p.Close()
		cleanup()
		return "", err
	}

	ss := &Session{
		id: newID(), hostID: o.hostID, stdin: p, done: make(chan struct{}),
		resize: func(c, r int) error { return p.Resize(c, r) },
		closeFn: func() {
			if cmd.Process != nil {
				_ = cmd.Process.Kill()
			}
			p.Close()
			cleanup()
		},
	}
	s.mu.Lock()
	s.m[ss.id] = ss
	s.mu.Unlock()

	go s.pump(ss, p)
	go func() {
		err := cmd.Wait()
		reason := o.exitReason
		if err != nil {
			var ee *exec.ExitError
			if errors.As(err, &ee) {
				reason = "выход с кодом " + strconv.Itoa(ee.ExitCode())
			}
		}
		s.finish(ss, reason)
	}()
	return ss.id, nil
}

// OpenLocal открывает локальный терминал (PowerShell на Windows). Только десктоп.
func (a *App) OpenLocal(cols, rows int) (string, error) {
	name, args := shellFor(a.store.Settings().Behavior.Shell)
	return a.sessions.OpenLocal(localOpts{name: name, args: args, cols: cols, rows: rows, exitReason: "терминал закрыт"})
}
