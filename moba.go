//go:build !mobile

package main

import (
	"bufio"
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
)

// Импорт SSH-сессий из MobaXterm: MobaXterm.ini (установленная или
// портативная версия) или экспорт сессий .mxtsessions.
//
// Сессии лежат в секциях [Bookmarks], [Bookmarks_N]; папка задаётся SubRep
// (вложенные через "\"). Строка SSH-сессии:
//   Имя= #109#0%хост%порт%пользователь%...%ключ(14)%...#терминал#...#комментарий#цвет
// Пароли MobaXterm хранит отдельно в своём зашифрованном виде: их не переносим,
// программа спросит пароль при первом подключении.

// MobaPaths: где обычно лежит MobaXterm.ini.
func mobaPaths() []string {
	var out []string
	if app := os.Getenv("APPDATA"); app != "" {
		out = append(out, filepath.Join(app, "MobaXterm", "MobaXterm.ini"))
	}
	if home, err := os.UserHomeDir(); err == nil {
		out = append(out,
			filepath.Join(home, "Documents", "MobaXterm", "MobaXterm.ini"),
			filepath.Join(home, "OneDrive", "Documents", "MobaXterm", "MobaXterm.ini"),
		)
	}
	var found []string
	for _, p := range out {
		if _, err := os.Stat(p); err == nil {
			found = append(found, p)
		}
	}
	return found
}

// decodeMoba: MobaXterm пишет файл в кодировке Windows (ANSI), не UTF-8.
func decodeMoba(b []byte) string {
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	if utf8.Valid(b) {
		return string(b)
	}
	// много байт из диапазона кириллицы: Windows-1251, иначе Windows-1252
	cyr := 0
	for _, c := range b {
		if c >= 0xC0 {
			cyr++
		}
	}
	dec := charmap.Windows1252.NewDecoder()
	if cyr > 0 {
		dec = charmap.Windows1251.NewDecoder()
	}
	if out, err := dec.Bytes(b); err == nil {
		return string(out)
	}
	return string(b)
}

func unescapeMoba(s string) string {
	r := strings.NewReplacer("__DIEZE__", "#", "__PERCENT__", "%", "__PIPE__", "|", "__PTVIRG__", ";", "__DBLQUO__", `"`)
	return r.Replace(s)
}

func mobaPath(p string) string {
	if p == "" {
		return ""
	}
	if home, err := os.UserHomeDir(); err == nil {
		p = strings.ReplaceAll(p, "_ProfileDir_", home)
	}
	p = strings.ReplaceAll(p, "_CurrentDrive_", "C:")
	return p
}

type mobaResult struct {
	hosts    []*Host
	found    int
	skipped  int
	warnings []string
}

func parseMoba(text string) mobaResult {
	var res mobaResult
	now := time.Now().Unix()
	inBookmarks := false
	group := ""
	sc := bufio.NewScanner(strings.NewReader(text))
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	jump := 0
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "[") && strings.HasSuffix(t, "]") {
			sec := strings.ToLower(t[1 : len(t)-1])
			inBookmarks = sec == "bookmarks" || strings.HasPrefix(sec, "bookmarks_")
			group = ""
			continue
		}
		if !inBookmarks || t == "" {
			continue
		}
		key, val, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch key {
		case "SubRep":
			parts := strings.FieldsFunc(val, func(r rune) bool { return r == '\\' })
			group = strings.Join(parts, " / ")
			continue
		case "ImgNum":
			continue
		}
		// сессия: значение начинается с префикса, дальше блоки через "#"
		blocks := strings.Split(val, "#")
		if len(blocks) < 3 {
			continue
		}
		f := strings.Split(blocks[2], "%")
		if len(f) < 2 {
			continue
		}
		if f[0] != "0" { // 0 = SSH; RDP, VNC, Telnet и прочее не переносим
			res.skipped++
			continue
		}
		res.found++
		host := strings.TrimSpace(f[1])
		if host == "" {
			res.skipped++
			continue
		}
		port := 22
		if len(f) > 2 {
			if p, err := strconv.Atoi(strings.TrimSpace(f[2])); err == nil && p > 0 && p < 65536 {
				port = p
			}
		}
		user := ""
		if len(f) > 3 {
			user = strings.TrimSpace(f[3])
		}
		if user == "" {
			user = "root"
		}
		h := &Host{
			ID: newID(), Name: strings.TrimSpace(unescapeMoba(key)), Group: group, Address: host, Port: port,
			User: user, Auth: "password", Created: now,
		}
		if h.Name == "" {
			h.Name = host
		}
		if len(f) > 14 {
			if kp := mobaPath(strings.TrimSpace(f[14])); kp != "" {
				h.Auth, h.KeyPath = "key", kp
			}
		}
		if len(f) > 8 && strings.TrimSpace(f[8]) != "" {
			jump++
		}
		if len(blocks) > 5 {
			h.Note = strings.TrimSpace(unescapeMoba(blocks[5]))
		}
		res.hosts = append(res.hosts, h)
	}
	if jump > 0 {
		res.warnings = append(res.warnings, "у "+strconv.Itoa(jump)+" сессий был jump-хост: подключение пойдёт напрямую")
	}
	return res
}

func importMoba(path string) ([]*Host, ImportResult, error) {
	var ir ImportResult
	if path == "" {
		ps := mobaPaths()
		if len(ps) == 0 {
			return nil, ir, errors.New("MobaXterm.ini не найден, укажите файл вручную")
		}
		path = ps[0]
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, ir, err
	}
	res := parseMoba(decodeMoba(b))
	if res.found == 0 && res.skipped == 0 {
		return nil, ir, errors.New("в файле нет сессий MobaXterm")
	}
	ir.Found, ir.Skipped, ir.Warnings = res.found, res.skipped, res.warnings
	ir.Warnings = append(ir.Warnings, "пароли MobaXterm не переносятся: программа спросит их при первом подключении и может сохранить")
	return res.hosts, ir, nil
}
