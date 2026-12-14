package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Host: сохранённый сервер. Секретные поля хранятся зашифрованными
// (secretPrefix + base64) и никогда не уходят во фронтенд.
type Host struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Group    string `json:"group"`
	Address  string `json:"address"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Auth     string `json:"auth"` // "password" | "key"
	KeyPath  string `json:"keyPath,omitempty"`
	Note     string `json:"note,omitempty"`
	Order    int    `json:"order,omitempty"`  // ручной порядок в папке (0: по имени)
	OS       string `json:"os,omitempty"`     // значок системы: ubuntu, debian, windows...
	OSName   string `json:"osName,omitempty"` // например "Ubuntu 24.04 LTS"
	Created  int64  `json:"created"`
	LastUsed int64  `json:"lastUsed,omitempty"`

	Password   string `json:"password,omitempty"`   // зашифровано
	KeyData    string `json:"keyData,omitempty"`    // зашифровано: PEM ключа, если он вставлен текстом
	Passphrase string `json:"passphrase,omitempty"` // зашифровано
}

// HostView: то, что видит интерфейс: без секретов, только флаги.
type HostView struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Group         string `json:"group"`
	Address       string `json:"address"`
	Port          int    `json:"port"`
	User          string `json:"user"`
	Auth          string `json:"auth"`
	KeyPath       string `json:"keyPath"`
	Note          string `json:"note"`
	Created       int64  `json:"created"`
	LastUsed      int64  `json:"lastUsed"`
	OS            string `json:"os"`
	OSName        string `json:"osName"`
	Order         int    `json:"order"`
	HasPassword   bool   `json:"hasPassword"`
	HasKeyData    bool   `json:"hasKeyData"`
	HasPassphrase bool   `json:"hasPassphrase"`
}

// HostInput: форма из интерфейса. Пустой секрет = оставить прежний,
// флаги Clear*: стереть сохранённый.
type HostInput struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Group           string `json:"group"`
	Address         string `json:"address"`
	Port            int    `json:"port"`
	User            string `json:"user"`
	Auth            string `json:"auth"`
	KeyPath         string `json:"keyPath"`
	Note            string `json:"note"`
	Password        string `json:"password"`
	KeyData         string `json:"keyData"`
	Passphrase      string `json:"passphrase"`
	ClearPassword   bool   `json:"clearPassword"`
	ClearKeyData    bool   `json:"clearKeyData"`
	ClearPassphrase bool   `json:"clearPassphrase"`
}

type Store struct {
	mu       sync.Mutex
	path     string
	hosts    []*Host
	settings Settings

	mode     string         // "dpapi" или "vault" (база под паролем)
	locked   bool           // база под паролем и ещё не открыта
	env      *vaultEnvelope // зашифрованный файл до разблокировки
	kdf      kdfParams
	key      []byte
	onChange func() // хосты изменились (для автобекапа)

	history   []HistEntry
	histIdx   map[string]*HistEntry
	saveTimer *time.Timer
}

type fileData struct {
	Version  int         `json:"version"`
	Hosts    []*Host     `json:"hosts"`
	Settings Settings    `json:"settings"`
	History  []HistEntry `json:"history,omitempty"`
}

func configDir() string {
	base, err := os.UserConfigDir()
	if err != nil {
		base, _ = os.UserHomeDir()
	}
	dir := filepath.Join(base, "AmethystSSH")
	_ = os.MkdirAll(dir, 0o700)
	return dir
}

func newID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func LoadStore() (*Store, error) {
	s := &Store{
		path:     filepath.Join(configDir(), "hosts.json"),
		settings: defaultSettings(),
		mode:     "dpapi",
	}
	b, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if env, ok := parseEnvelope(b); ok {
		// база под паролем: открываем сохранённым ключом или ждём пароль
		s.mode, s.locked, s.env = "vault", true, env
		if key := loadRemember(env.KDF); key != nil {
			if fd, key, err := decryptEnvelope(env, "", key); err == nil {
				s.applyUnlockedLocked(fd, env.KDF, key)
			}
		}
		return s, nil
	}
	fd := fileData{Settings: defaultSettings()} // отсутствующие поля останутся по умолчанию
	if err := json.Unmarshal(b, &fd); err != nil {
		// не затираем испорченный файл: откладываем его в сторону
		_ = os.Rename(s.path, s.path+".broken-"+time.Now().Format("20060102-150405"))
		return s, nil
	}
	s.hosts = fd.Hosts
	s.settings = fd.Settings.normalize()
	s.history = fd.History
	return s, nil
}

// saveLocked пишет файл атомарно: во временный, затем переименование.
func (s *Store) saveLocked() error {
	if s.locked {
		return errors.New("база заблокирована")
	}
	fd := fileData{Version: 1, Hosts: s.hosts, Settings: s.settings, History: s.history}
	var b []byte
	var err error
	if s.mode == "vault" {
		b, err = encryptEnvelope(fd, s.kdf, s.key)
	} else {
		b, err = json.MarshalIndent(fd, "", "  ")
	}
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (h *Host) view() HostView {
	return HostView{
		ID: h.ID, Name: h.Name, Group: h.Group, Address: h.Address, Port: h.Port, User: h.User,
		Auth: h.Auth, KeyPath: h.KeyPath, Note: h.Note, Created: h.Created, LastUsed: h.LastUsed, OS: h.OS, OSName: h.OSName, Order: h.Order,
		HasPassword: h.Password != "", HasKeyData: h.KeyData != "", HasPassphrase: h.Passphrase != "",
	}
}

func (s *Store) List() []HostView {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]HostView, 0, len(s.hosts))
	for _, h := range s.hosts {
		out = append(out, h.view())
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Group != out[j].Group {
			return strings.ToLower(out[i].Group) < strings.ToLower(out[j].Group)
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

// Get возвращает копию хоста (с зашифрованными секретами).
func (s *Store) Get(id string) (Host, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, h := range s.hosts {
		if h.ID == id {
			return *h, true
		}
	}
	return Host{}, false
}

func applySecret(dst *string, plain string, clear bool) error {
	if clear {
		*dst = ""
	}
	if plain == "" {
		return nil
	}
	enc, err := encSecret(plain)
	if err != nil {
		return err
	}
	*dst = enc
	return nil
}

func (s *Store) Save(in HostInput) (HostView, error) {
	in.Name = strings.TrimSpace(in.Name)
	in.Address = strings.TrimSpace(in.Address)
	in.User = strings.TrimSpace(in.User)
	in.Group = strings.TrimSpace(in.Group)
	if in.Address == "" {
		return HostView{}, errors.New("укажите адрес")
	}
	if in.User == "" {
		return HostView{}, errors.New("укажите пользователя")
	}
	if in.Port <= 0 || in.Port > 65535 {
		in.Port = 22
	}
	if in.Name == "" {
		in.Name = in.Address
	}
	if in.Auth != "key" {
		in.Auth = "password"
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.locked {
		return HostView{}, errors.New("база заблокирована")
	}

	var h *Host
	if in.ID != "" {
		for _, x := range s.hosts {
			if x.ID == in.ID {
				h = x
				break
			}
		}
		if h == nil {
			return HostView{}, errors.New("хост не найден")
		}
	} else {
		h = &Host{ID: newID(), Created: time.Now().Unix()}
	}

	upd := *h
	upd.Name, upd.Group, upd.Address, upd.Port, upd.User = in.Name, in.Group, in.Address, in.Port, in.User
	upd.Auth, upd.KeyPath, upd.Note = in.Auth, strings.TrimSpace(in.KeyPath), in.Note
	if upd.Group != h.Group {
		upd.Order = 0 // в другой папке встаёт по имени
	}
	if err := applySecret(&upd.Password, in.Password, in.ClearPassword); err != nil {
		return HostView{}, err
	}
	if err := applySecret(&upd.KeyData, strings.TrimSpace(in.KeyData), in.ClearKeyData); err != nil {
		return HostView{}, err
	}
	if err := applySecret(&upd.Passphrase, in.Passphrase, in.ClearPassphrase); err != nil {
		return HostView{}, err
	}

	*h = upd
	if in.ID == "" {
		s.hosts = append(s.hosts, h)
	}
	if err := s.saveLocked(); err != nil {
		return HostView{}, err
	}
	s.changed()
	return h.view(), nil
}

// Add добавляет уже готовые хосты (импорт). Возвращает число добавленных.
func (s *Store) Add(hosts []*Host) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	seen := map[string]bool{}
	for _, h := range s.hosts {
		seen[dedupKey(h)] = true
	}
	n := 0
	for _, h := range hosts {
		k := dedupKey(h)
		if seen[k] {
			continue
		}
		seen[k] = true
		s.hosts = append(s.hosts, h)
		n++
	}
	if n == 0 {
		return 0, nil
	}
	s.changed()
	return n, s.saveLocked()
}

// changed сообщает об изменении хостов (автобекап в Telegram).
func (s *Store) changed() {
	if s.onChange != nil {
		go s.onChange()
	}
}

func dedupKey(h *Host) string {
	return strings.ToLower(h.User + "@" + h.Address + ":" + strconv.Itoa(h.Port))
}

func (s *Store) Delete(ids []string) (int, error) {
	del := map[string]bool{}
	for _, id := range ids {
		del[id] = true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	keep := s.hosts[:0]
	n := 0
	for _, h := range s.hosts {
		if del[h.ID] {
			n++
			continue
		}
		keep = append(keep, h)
	}
	s.hosts = keep
	if n == 0 {
		return 0, nil
	}
	s.changed()
	return n, s.saveLocked()
}

// ArrangeItem: куда поставить хост: папка и место в ней.
type ArrangeItem struct {
	ID    string `json:"id"`
	Group string `json:"group"`
	Order int    `json:"order"`
}

// Arrange переносит хосты между папками и задаёт порядок (перетаскивание в списке).
func (s *Store) Arrange(items []ArrangeItem) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.locked {
		return errors.New("база заблокирована")
	}
	byID := map[string]*Host{}
	for _, h := range s.hosts {
		byID[h.ID] = h
	}
	for _, it := range items {
		if h, ok := byID[it.ID]; ok {
			h.Group, h.Order = strings.TrimSpace(it.Group), it.Order
		}
	}
	s.changed()
	return s.saveLocked()
}

// ResetOrder: снова сортировать по имени.
func (s *Store) ResetOrder() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, h := range s.hosts {
		h.Order = 0
	}
	return s.saveLocked()
}

// SetOS запоминает систему сервера; true, если что-то изменилось.
func (s *Store) SetOS(id, os, name string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, h := range s.hosts {
		if h.ID == id {
			if h.OS == os && h.OSName == name {
				return false
			}
			h.OS, h.OSName = os, name
			_ = s.saveLocked()
			return true
		}
	}
	return false
}

func (s *Store) Touch(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, h := range s.hosts {
		if h.ID == id {
			h.LastUsed = time.Now().Unix()
			_ = s.saveLocked()
			return
		}
	}
}

func (s *Store) Settings() Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settings
}

func (s *Store) SaveSettings(st Settings) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tg := s.settings.Telegram // Telegram меняется только через SaveTelegram
	s.settings = st.normalize()
	s.settings.Telegram = tg
	return s.saveLocked()
}
