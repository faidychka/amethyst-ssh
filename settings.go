package main

import "strings"

// Settings: все настройки программы. Интерфейс и терминал настраиваются отдельно.
type Settings struct {
	Theme    string           `json:"theme"`
	FontSize int              `json:"fontSize"` // старое поле, оставлено для совместимости
	UI       UISettings       `json:"ui"`
	Term     TermSettings     `json:"term"`
	Conn     ConnSettings     `json:"conn"`
	Behavior BehaviorSettings `json:"behavior"`
	Telegram TelegramSettings `json:"telegram"`
}

// TelegramSettings: бекап базы в Telegram. Токен хранится зашифрованным
// и в интерфейс не отдаётся (там только HasToken).
type TelegramSettings struct {
	Token     string `json:"token,omitempty"`
	HasToken  bool   `json:"hasToken"`
	ChatID    string `json:"chatId"`
	TopicID   string `json:"topicId"`
	Auto      string `json:"auto"` // "off" | "change" | "daily"
	LastSent  int64  `json:"lastSent"`
	LastError string `json:"lastError"`
}

type UISettings struct {
	Font  string `json:"font"`  // "unbounded" | "system"
	Scale int    `json:"scale"` // масштаб интерфейса в процентах
	Flags bool   `json:"flags"` // круглые флаги стран вместо иконки терминала
	// Geo: откуда брать страну по IP: "auto" | "ipapi" | "countryis" | "ipwhois" | "freeipapi"
	Geo string `json:"geo"`
	// LooseGap: сдвиг хостов без папки влево/вправо, px (0 — вплотную к колонке папок)
	LooseGap int `json:"looseGap"`
}

type TermSettings struct {
	FontFamily    string      `json:"fontFamily"`
	FontSize      int         `json:"fontSize"`
	FontWeight    string      `json:"fontWeight"` // "400" | "500" | "600"
	LineHeight    float64     `json:"lineHeight"`
	LetterSpacing float64     `json:"letterSpacing"`
	Scheme        string      `json:"scheme"` // "ui" = как интерфейс, иначе имя схемы
	CursorStyle   string      `json:"cursorStyle"`
	CursorBlink   bool        `json:"cursorBlink"`
	Scrollback    int         `json:"scrollback"`
	Padding       int         `json:"padding"`
	CopyOnSelect  bool        `json:"copyOnSelect"`
	RightClick    string      `json:"rightClick"` // "paste" | "none"
	Bell          string      `json:"bell"`       // "visual" | "none"
	Monitor       bool        `json:"monitor"`    // полоса мониторинга сервера под терминалом
	Mon           MonSettings `json:"mon"`
	Suggest       bool        `json:"suggest"` // подсказки команд из истории
	History       bool        `json:"history"` // сохранять введённые команды
}

// MonSettings: как выглядит полоса мониторинга.
type MonSettings struct {
	Layout   string          `json:"layout"`   // "full" | "center" | "left" | "right"
	Position string          `json:"position"` // "bottom" | "top"
	Items    map[string]bool `json:"items"`    // cpu, ram, net, io, disk, load, uptime
	Graphs   bool            `json:"graphs"`   // мини-графики
	Labels   bool            `json:"labels"`   // подписи CPU, RAM, I/O
	Interval int             `json:"interval"` // секунды между обновлениями
}

var monItems = []string{"cpu", "ram", "net", "io", "disk", "load", "uptime"}

func defaultMon() MonSettings {
	items := map[string]bool{}
	for _, k := range monItems {
		items[k] = true
	}
	return MonSettings{Layout: "full", Position: "bottom", Items: items, Graphs: true, Labels: true, Interval: 2}
}

type ConnSettings struct {
	ConnectTimeout int    `json:"connectTimeout"` // секунды
	KeepAlive      int    `json:"keepAlive"`      // секунды, 0 = выключено
	CheckTimeout   int    `json:"checkTimeout"`   // секунды на проверку доступности
	DefaultUser    string `json:"defaultUser"`
	DefaultPort    int    `json:"defaultPort"`
	// PassTimeout: сколько секунд ждать ввода пароля, потом вкладка закрывается. -1: не закрывать
	PassTimeout int `json:"passTimeout"`
}

type BehaviorSettings struct {
	ConfirmClose bool   `json:"confirmClose"` // спрашивать перед закрытием активной вкладки
	ConfirmQuit  bool   `json:"confirmQuit"`  // спрашивать перед выходом, если есть сессии
	StartLocal   bool   `json:"startLocal"`   // открывать локальный терминал при запуске
	Shell        string `json:"shell"`        // "auto" | "powershell" | "pwsh" | "cmd" | "wsl" | путь
	SftpPanel    bool   `json:"sftpPanel"`    // боковая панель SFTP активного сервера (как в MobaXterm)
}

func defaultSettings() Settings {
	return Settings{
		Theme: "dark",
		UI:    UISettings{Font: "unbounded", Scale: 100, Geo: "auto", LooseGap: 0},
		Term: TermSettings{
			FontFamily: "IBM Plex Mono", FontSize: 14, FontWeight: "400", LineHeight: 1.15,
			Scheme: "ui", CursorStyle: "bar", CursorBlink: true, Scrollback: 10000, Padding: 10,
			CopyOnSelect: true, RightClick: "paste", Bell: "visual", Monitor: true, Mon: defaultMon(), Suggest: true, History: true,
		},
		Conn:     ConnSettings{ConnectTimeout: 12, KeepAlive: 30, CheckTimeout: 4, DefaultUser: "root", DefaultPort: 22, PassTimeout: 60},
		Behavior: BehaviorSettings{ConfirmClose: false, ConfirmQuit: true, Shell: "auto", SftpPanel: true},
	}
}

func clampInt(v, lo, hi, def int) int {
	if v < lo || v > hi {
		return def
	}
	return v
}

func clampFloat(v, lo, hi, def float64) float64 {
	if v < lo || v > hi {
		return def
	}
	return v
}

func oneOf(v, def string, allowed ...string) string {
	for _, a := range allowed {
		if v == a {
			return v
		}
	}
	return def
}

// normalize приводит настройки к допустимым значениям.
func (st Settings) normalize() Settings {
	d := defaultSettings()
	if st.Theme == "" {
		st.Theme = d.Theme
	}
	st.UI.Font = oneOf(st.UI.Font, d.UI.Font, "unbounded", "system")
	st.UI.Scale = clampInt(st.UI.Scale, 80, 150, d.UI.Scale)
	st.UI.Geo = oneOf(st.UI.Geo, "auto", "auto", "ipapi", "countryis", "ipwhois", "freeipapi")
	st.UI.LooseGap = clampInt(st.UI.LooseGap, 0, 48, d.UI.LooseGap)
	if st.Conn.PassTimeout == 0 { // старые настройки: по умолчанию минута
		st.Conn.PassTimeout = 60
	}
	st.Conn.PassTimeout = clampInt(st.Conn.PassTimeout, -1, 3600, 60)

	t := &st.Term
	if strings.TrimSpace(t.FontFamily) == "" {
		t.FontFamily = d.Term.FontFamily
	}
	if t.FontSize == 0 && st.FontSize > 0 { // перенос со старой версии
		t.FontSize = st.FontSize
	}
	t.FontSize = clampInt(t.FontSize, 8, 32, d.Term.FontSize)
	t.FontWeight = oneOf(t.FontWeight, d.Term.FontWeight, "300", "400", "500", "600")
	t.LineHeight = clampFloat(t.LineHeight, 1, 2, d.Term.LineHeight)
	t.LetterSpacing = clampFloat(t.LetterSpacing, -2, 5, 0)
	if t.Scheme == "" {
		t.Scheme = d.Term.Scheme
	}
	t.CursorStyle = oneOf(t.CursorStyle, d.Term.CursorStyle, "bar", "block", "underline")
	t.Scrollback = clampInt(t.Scrollback, 500, 200000, d.Term.Scrollback)
	t.Padding = clampInt(t.Padding, 0, 40, d.Term.Padding)
	t.RightClick = oneOf(t.RightClick, d.Term.RightClick, "paste", "none")
	t.Bell = oneOf(t.Bell, d.Term.Bell, "visual", "none")
	t.Mon.Layout = oneOf(t.Mon.Layout, "full", "full", "center", "left", "right")
	t.Mon.Position = oneOf(t.Mon.Position, "bottom", "bottom", "top")
	t.Mon.Interval = clampInt(t.Mon.Interval, 1, 30, 2)
	if t.Mon.Items == nil {
		t.Mon.Items = map[string]bool{}
	}
	for _, k := range monItems {
		if _, ok := t.Mon.Items[k]; !ok {
			t.Mon.Items[k] = true
		}
	}

	c := &st.Conn
	c.ConnectTimeout = clampInt(c.ConnectTimeout, 3, 120, d.Conn.ConnectTimeout)
	c.KeepAlive = clampInt(c.KeepAlive, 0, 600, d.Conn.KeepAlive)
	c.CheckTimeout = clampInt(c.CheckTimeout, 1, 30, d.Conn.CheckTimeout)
	c.DefaultPort = clampInt(c.DefaultPort, 1, 65535, d.Conn.DefaultPort)
	c.DefaultUser = strings.TrimSpace(c.DefaultUser)

	if strings.TrimSpace(st.Behavior.Shell) == "" {
		st.Behavior.Shell = d.Behavior.Shell
	}
	st.FontSize = t.FontSize
	st.Telegram.Auto = oneOf(st.Telegram.Auto, "off", "off", "change", "daily")
	st.Telegram.ChatID = strings.TrimSpace(st.Telegram.ChatID)
	st.Telegram.TopicID = strings.TrimSpace(st.Telegram.TopicID)
	return st
}
