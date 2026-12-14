package main

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Плагины: папка с plugin.json и скриптом. Скрипт выполняется на сервере
// по SSH в отдельной вкладке терминала, вывод виден сразу. Подробно в GUIDE.md.

//go:embed all:plugins
var builtinPlugins embed.FS

type PluginParam struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	Hint     string   `json:"hint,omitempty"`
	Type     string   `json:"type,omitempty"` // text | number | select | bool | password
	Default  string   `json:"default,omitempty"`
	Options  []string `json:"options,omitempty"` // для select
	Required bool     `json:"required,omitempty"`
}

type Plugin struct {
	ID          string        `json:"id"`
	Name        string        `json:"name"`
	Description string        `json:"description,omitempty"`
	Icon        string        `json:"icon,omitempty"` // имя значка Material Symbols
	Version     string        `json:"version,omitempty"`
	Author      string        `json:"author,omitempty"`
	Script      string        `json:"script,omitempty"`  // файл скрипта, по умолчанию run.sh
	Shell       string        `json:"shell,omitempty"`   // sh | bash | python3
	Confirm     string        `json:"confirm,omitempty"` // вопрос перед запуском
	Single      bool          `json:"single,omitempty"`  // только для одного хоста за раз
	Params      []PluginParam `json:"params,omitempty"`

	Dir     string `json:"dir"`             // папка плагина
	Builtin bool   `json:"builtin"`         // пример из комплекта
	Error   string `json:"error,omitempty"` // плагин не загрузился: почему
}

type PluginList struct {
	Dir   string   `json:"dir"`
	Items []Plugin `json:"items"`
}

var (
	pluginIDRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,47}$`)
	paramIDRe   = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,31}$`)
	pluginShell = map[string]string{"": "sh", "sh": "sh", "bash": "bash", "python3": "python3", "python": "python3"}
)

const maxScript = 256 * 1024

func pluginsDir() string { return filepath.Join(configDir(), "plugins") }

// ensurePlugins: при первом запуске кладёт примеры в папку плагинов.
func ensurePlugins() {
	if _, err := os.Stat(pluginsDir()); errors.Is(err, os.ErrNotExist) {
		_, _ = restorePlugins()
	}
}

// restorePlugins записывает примеры заново (свои плагины не трогает).
func restorePlugins() (int, error) {
	n := 0
	err := fs.WalkDir(builtinPlugins, "plugins", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		dst := filepath.Join(pluginsDir(), filepath.FromSlash(strings.TrimPrefix(p, "plugins")))
		if d.IsDir() {
			return os.MkdirAll(dst, 0o755)
		}
		b, err := builtinPlugins.ReadFile(p)
		if err != nil {
			return err
		}
		if strings.HasSuffix(p, "plugin.json") {
			n++
		}
		return os.WriteFile(dst, b, 0o644)
	})
	return n, err
}

func builtinIDs() map[string]bool {
	ids := map[string]bool{}
	ents, _ := builtinPlugins.ReadDir("plugins")
	for _, e := range ents {
		if e.IsDir() {
			ids[e.Name()] = true
		}
	}
	return ids
}

// loadPlugins читает все плагины из папки. Сломанные тоже попадают в список
// с полем Error, чтобы в настройках было видно, что не так.
func loadPlugins() PluginList {
	list := PluginList{Dir: pluginsDir(), Items: []Plugin{}}
	ents, err := os.ReadDir(list.Dir)
	if err != nil {
		return list
	}
	builtin := builtinIDs()
	for _, e := range ents {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") || strings.HasPrefix(e.Name(), "_") {
			continue
		}
		dir := filepath.Join(list.Dir, e.Name())
		p, err := readPlugin(dir)
		if err != nil {
			p = Plugin{ID: e.Name(), Name: e.Name(), Dir: dir, Error: err.Error()}
		}
		p.Builtin = builtin[e.Name()]
		list.Items = append(list.Items, p)
	}
	sort.Slice(list.Items, func(i, j int) bool {
		return strings.ToLower(list.Items[i].Name) < strings.ToLower(list.Items[j].Name)
	})
	return list
}

func readPlugin(dir string) (Plugin, error) {
	var p Plugin
	b, err := os.ReadFile(filepath.Join(dir, "plugin.json"))
	if err != nil {
		return p, errors.New("нет plugin.json")
	}
	if err := json.Unmarshal(b, &p); err != nil {
		return p, fmt.Errorf("plugin.json: %v", err)
	}
	p.Dir = dir
	if p.ID == "" {
		p.ID = filepath.Base(dir)
	}
	if !pluginIDRe.MatchString(p.ID) {
		return p, errors.New("id: только латиница в нижнем регистре, цифры, - и _")
	}
	if strings.TrimSpace(p.Name) == "" {
		p.Name = p.ID
	}
	if p.Icon == "" {
		p.Icon = "extension"
	}
	if p.Script == "" {
		p.Script = "run.sh"
	}
	if _, ok := pluginShell[p.Shell]; !ok {
		return p, fmt.Errorf("shell %q: можно sh, bash или python3", p.Shell)
	}
	p.Shell = pluginShell[p.Shell]
	if strings.Contains(p.Script, "..") || filepath.IsAbs(p.Script) {
		return p, errors.New("script: только файл внутри папки плагина")
	}
	st, err := os.Stat(filepath.Join(dir, p.Script))
	if err != nil {
		return p, fmt.Errorf("нет файла скрипта %s", p.Script)
	}
	if st.Size() > maxScript {
		return p, errors.New("скрипт больше 256 КБ")
	}
	seen := map[string]bool{}
	for i := range p.Params {
		pp := &p.Params[i]
		if !paramIDRe.MatchString(pp.ID) || seen[strings.ToUpper(pp.ID)] {
			return p, fmt.Errorf("параметр %q: латиница, цифры и _, без повторов", pp.ID)
		}
		seen[strings.ToUpper(pp.ID)] = true
		if pp.Label == "" {
			pp.Label = pp.ID
		}
		switch pp.Type {
		case "", "text":
			pp.Type = "text"
		case "number", "bool", "password":
		case "select":
			if len(pp.Options) == 0 {
				return p, fmt.Errorf("параметр %s: у select нужен список options", pp.ID)
			}
		default:
			return p, fmt.Errorf("параметр %s: неизвестный тип %q", pp.ID, pp.Type)
		}
	}
	return p, nil
}

func findPlugin(id string) (Plugin, error) {
	for _, p := range loadPlugins().Items {
		if p.ID == id {
			if p.Error != "" {
				return p, fmt.Errorf("плагин %s не загрузился: %s", p.Name, p.Error)
			}
			return p, nil
		}
	}
	return Plugin{}, errors.New("плагин не найден, обновите список")
}

// shq: строка в одинарных кавычках для sh.
func shq(s string) string { return "'" + strings.ReplaceAll(s, "'", `'"'"'`) + "'" }

// pluginCommand собирает команду для сервера: переменные окружения и сам
// скрипт одной строкой, без временных файлов.
func pluginCommand(p Plugin, h Host, params map[string]string) (string, error) {
	script, err := os.ReadFile(filepath.Join(p.Dir, p.Script))
	if err != nil {
		return "", err
	}
	env := []string{
		"AM_PLUGIN=" + shq(p.ID),
		"AM_HOST_NAME=" + shq(h.Name),
		"AM_HOST=" + shq(h.Address),
		"AM_PORT=" + shq(strconv.Itoa(h.Port)),
		"AM_USER=" + shq(h.User),
	}
	for _, pp := range p.Params {
		v, ok := params[pp.ID]
		if !ok {
			v = pp.Default
		}
		v = strings.TrimSpace(v)
		if pp.Required && v == "" {
			return "", fmt.Errorf("заполните параметр %s", pp.Label)
		}
		switch pp.Type {
		case "number":
			if v != "" {
				if _, err := strconv.ParseFloat(v, 64); err != nil {
					return "", fmt.Errorf("%s: нужно число", pp.Label)
				}
			}
		case "bool":
			if v == "true" || v == "1" {
				v = "1"
			} else {
				v = "0"
			}
		case "select":
			ok := false
			for _, o := range pp.Options {
				if o == v {
					ok = true
				}
			}
			if !ok && v != "" {
				return "", fmt.Errorf("%s: значение не из списка", pp.Label)
			}
		}
		env = append(env, "AM_P_"+strings.ToUpper(pp.ID)+"="+shq(v))
	}
	body := strings.ReplaceAll(string(script), "\r\n", "\n") // скрипт могли сохранить в Блокноте
	return "env " + strings.Join(env, " ") + " " + p.Shell + " -c " + shq(body) + " amethyst-plugin", nil
}
