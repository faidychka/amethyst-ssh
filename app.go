package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"time"
)

// App: всё, что доступно интерфейсу как window.go.main.App.*
type App struct {
	ctx      context.Context
	store    *Store
	keys     *KnownHosts
	sessions *Sessions
	geo      *Geo
	files    *Files
	backup   *Backup
	checking atomic.Bool
	loadErr  error
}

func NewApp() *App { return &App{} }

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	defer func() {
		// если запуск упал: записать причину и показать её, а не исчезнуть молча
		if r := recover(); r != nil {
			path := logCrash(r)
			fatalStartup(ctx, fmt.Sprintf("%v", r), path)
		}
	}()
	st, err := LoadStore()
	if err != nil {
		a.loadErr = err
		st = &Store{settings: defaultSettings()}
	}
	a.store = st
	a.keys = NewKnownHosts(ctx)
	a.geo = NewGeo()
	a.files = NewFiles(ctx)
	a.backup = NewBackup(ctx, a.store)
	a.sessions = NewSessions(ctx, a.keys, a.store.Settings)
	a.sessions.onOS = a.setOS
	a.sessions.onFinish = a.files.closeSession // только после создания a.sessions
	ensurePlugins()
}

func (a *App) shutdown(context.Context) {
	if a.sessions != nil {
		a.sessions.CloseAll()
	}
	if a.files != nil {
		a.files.CloseAll()
	}
}

// ---------- хосты ----------

func (a *App) ListHosts() ([]HostView, error) {
	if a.loadErr != nil {
		return nil, a.loadErr
	}
	return a.store.List(), nil
}

func (a *App) SaveHost(in HostInput) (HostView, error) { return a.store.Save(in) }

func (a *App) DeleteHosts(ids []string) (int, error) { return a.store.Delete(ids) }

// ArrangeHosts: перетаскивание хостов (порядок и папки).
func (a *App) ArrangeHosts(items []ArrangeItem) error { return a.store.Arrange(items) }

func (a *App) ResetHostOrder() error { return a.store.ResetOrder() }

// CheckHosts запускает проверку в фоне; результаты приходят событиями.
// full = false: только порт; full = true: полный вход по SSH и определение системы.
func (a *App) CheckHosts(ids []string, full bool) error {
	if !a.checking.CompareAndSwap(false, true) {
		return errors.New("проверка уже идёт")
	}
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	var list []Host
	for _, v := range a.store.List() {
		if len(ids) == 0 || want[v.ID] {
			if h, ok := a.store.Get(v.ID); ok {
				list = append(list, h)
			}
		}
	}
	go func() {
		defer a.checking.Store(false)
		checkAll(a.ctx, list, time.Duration(a.store.Settings().Conn.CheckTimeout)*time.Second, full, a.sessions.loginCheck, a.setOS)
	}()
	return nil
}

// ---------- терминал ----------

// Connect открывает SSH-сессию. Особые ошибки для интерфейса:
// NEED_PASSWORD / NEED_PASSPHRASE: спросить пароль и повторить.
func (a *App) Connect(opt ConnectOptions) (string, error) {
	h, ok := a.store.Get(opt.HostID)
	if !ok {
		return "", errors.New("хост не найден")
	}
	id, err := a.sessions.Open(h, opt)
	if err != nil {
		return "", err
	}
	a.store.Touch(h.ID)
	return id, nil
}

// ---------- файловый менеджер (Transfer) ----------

// FSOpen подключается к хосту по SFTP. NEED_PASSWORD: спросить пароль и повторить.
func (a *App) FSOpen(hostID, password string) (FSInfo, error) {
	h, ok := a.store.Get(hostID)
	if !ok {
		return FSInfo{}, errors.New("хост не найден")
	}
	client, err := a.sessions.dial(h, password)
	if err != nil {
		return FSInfo{}, err
	}
	a.store.Touch(h.ID)
	return a.files.openRemote(client, h.Name)
}

// FSForSession: SFTP активной SSH-вкладки по её же соединению (без повторного входа).
func (a *App) FSForSession(sid string) (FSInfo, error) {
	client, hostID, err := a.sessions.sshClient(sid)
	if err != nil {
		return FSInfo{}, err
	}
	title := ""
	if h, ok := a.store.Get(hostID); ok {
		title = h.Name
	}
	return a.files.forSession(sid, client, title)
}

func (a *App) DownloadsDir() string {
	home, _ := os.UserHomeDir()
	d := filepath.Join(home, "Downloads")
	if _, err := os.Stat(d); err != nil {
		return home
	}
	return d
}

func (a *App) PickFolder(title string) (string, error) { return pickFolder(a.ctx, title) }

func (a *App) PickFiles(title string) ([]string, error) { return pickFiles(a.ctx, title) }

func (a *App) FSLocal() FSInfo {
	return FSInfo{ID: "local", Home: localFS{}.home(), Local: true, Title: "Локально"}
}

func (a *App) FSList(id, path string) (DirListing, error) { return a.files.List(id, path) }

func (a *App) FSMkdir(id, dir, name string) (string, error) { return a.files.Mkdir(id, dir, name) }

func (a *App) FSRename(id, from, newName string) error { return a.files.Rename(id, from, newName) }

func (a *App) FSDelete(id string, paths []string) error { return a.files.Delete(id, paths) }

func (a *App) FSClose(id string) { a.files.Close(id) }

func (a *App) FSTransfer(srcID string, paths []string, dstID, dstDir string) error {
	return a.files.Transfer(srcID, paths, dstID, dstDir)
}

func (a *App) FSCancel(id string) { a.files.Cancel(id) }

func (a *App) FSForget(ids []string) { a.files.Forget(ids) }

// FSOpenLocal открывает локальный файл или папку в системном менеджере.
func (a *App) FSOpenLocal(path string) { openPath(path) }

// NewWindow запускает ещё одно окно приложения.
func (a *App) NewWindow() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	return exec.Command(exe).Start()
}

func (a *App) Write(id, data string) error { return a.sessions.Write(id, data) }

func (a *App) Resize(id string, cols, rows int) error { return a.sessions.Resize(id, cols, rows) }

func (a *App) Disconnect(id string) { a.sessions.Close(id) }

func (a *App) AnswerHostKey(promptID string, accept bool) { a.keys.Answer(promptID, accept) }

func (a *App) ForgetHostKey(hostID string) (int, error) {
	h, ok := a.store.Get(hostID)
	if !ok {
		return 0, errors.New("хост не найден")
	}
	return a.keys.Forget(h.Address, h.Port)
}

// ---------- прочее ----------

func (a *App) PickKeyFile() (string, error) {
	return pickFile(a.ctx, "Приватный ключ", nil)
}

// GetSettings: настройки для интерфейса, без токена Telegram.
func (a *App) GetSettings() Settings {
	st := a.store.Settings()
	st.Telegram.HasToken = st.Telegram.Token != ""
	st.Telegram.Token = ""
	return st
}

// ---------- защита базы и бекапы ----------

func (a *App) VaultStatus() VaultStatus { return a.store.Status() }

func (a *App) Unlock(password string, remember bool) error { return a.store.Unlock(password, remember) }

func (a *App) EnablePassword(password string, remember bool) error {
	return a.store.EnablePassword(password, remember)
}

func (a *App) ChangePassword(oldPw, newPw string, remember bool) error {
	return a.store.ChangePassword(oldPw, newPw, remember)
}

func (a *App) DisablePassword(password string) error { return a.store.DisablePassword(password) }

// SetRemember включает или выключает автооткрытие базы на этом компьютере.
func (a *App) SetRemember(remember bool) error {
	st := a.store
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.mode != "vault" || st.locked {
		return errors.New("база не защищена паролем")
	}
	if remember {
		return saveRemember(st.kdf, st.key)
	}
	forgetRemember()
	return nil
}

func (a *App) PickBackupFile() (string, error) {
	return pickFile(a.ctx, "Бекап Amethyst SSH", []fileFilter{{"Бекап Amethyst SSH (*.amethyst; *.json)", "*.amethyst;*.json"}})
}

// RestoreBackup открывает бекап (на любом компьютере) паролем и заменяет им базу.
func (a *App) RestoreBackup(path, password string, remember bool) (int, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	return a.store.Restore(b, password, remember)
}

// ExportBackup сохраняет зашифрованный бекап в файл.
func (a *App) ExportBackup() (string, error) {
	data, _, err := a.store.BackupBytes()
	if err != nil {
		return "", err
	}
	path, err := saveFile(a.ctx, "Сохранить бекап", backupName(), []fileFilter{{"Бекап Amethyst SSH (*.amethyst)", "*.amethyst"}})
	if err != nil || path == "" {
		return "", err
	}
	return path, os.WriteFile(path, data, 0o600)
}

func (a *App) SaveTelegram(token string, clearToken bool, chatID, topicID, auto string) error {
	return a.store.SaveTelegram(token, clearToken, chatID, topicID, auto)
}

func (a *App) SendBackup() error { return a.backup.Send() }

func (a *App) SaveSettings(s Settings) (Settings, error) {
	err := a.store.SaveSettings(s)
	return a.store.Settings(), err
}

func (a *App) DefaultSettings() Settings { return defaultSettings() }

func (a *App) ConfigDir() string { return configDir() }

// ---------- история команд ----------

func (a *App) HistoryAdd(hostID, cmd string) { a.store.HistoryAdd(hostID, cmd) }

func (a *App) History() []HistEntry { return a.store.History() }

func (a *App) HistoryDelete(cmd string) { a.store.HistoryDelete(cmd) }

func (a *App) HistoryClear() error { return a.store.HistoryClear() }

// setOS сохраняет систему сервера и сообщает интерфейсу.
func (a *App) setOS(hostID, os, name string) {
	if a.store.SetOS(hostID, os, name) {
		emit(a.ctx, "host:os", hostID, os, name)
	}
}

// RevealSecret показывает сохранённый пароль хоста: field = "password" или "passphrase".
func (a *App) RevealSecret(hostID, field string) (string, error) {
	h, ok := a.store.Get(hostID)
	if !ok {
		return "", errors.New("хост не найден")
	}
	if field == "passphrase" {
		return decSecret(h.Passphrase)
	}
	return decSecret(h.Password)
}

func (a *App) allHosts() []Host {
	var list []Host
	for _, v := range a.store.List() {
		if h, ok := a.store.Get(v.ID); ok {
			list = append(list, h)
		}
	}
	return list
}

// GeoLookup определяет страны хостов. force: забыть сохранённые и определить заново.
// Источник берётся из настроек. Прогресс приходит событием "geo:progress".
func (a *App) GeoLookup(force bool) GeoStats {
	return a.geo.Lookup(a.allHosts(), force, a.store.Settings().UI.Geo, func(done, total int) {
		emit(a.ctx, "geo:progress", done, total)
	})
}

// GeoProviders: список источников для настроек.
func (a *App) GeoProviders() [][3]string { return GeoProviders }

// ResolveName: IP-адреса домена (поиск хоста по домену, когда в списке он записан IP).
func (a *App) ResolveName(name string) []string { return a.geo.resolveAll(name) }

// HostIPs: IP хостов, записанных доменом (поиск по IP).
func (a *App) HostIPs() map[string][]string { return a.geo.HostIPs(a.allHosts()) }

// ---------------- плагины ----------------

func (a *App) Plugins() PluginList { return loadPlugins() }

func (a *App) RestorePlugins() (int, error) { return restorePlugins() }

func (a *App) OpenPluginsDir() error {
	if err := os.MkdirAll(pluginsDir(), 0o755); err != nil {
		return err
	}
	a.FSOpenLocal(pluginsDir())
	return nil
}

// PluginRun: запуск плагина на одном хосте.
type PluginRun struct {
	PluginID string            `json:"pluginId"`
	HostID   string            `json:"hostId"`
	Params   map[string]string `json:"params"`
	Cols     int               `json:"cols"`
	Rows     int               `json:"rows"`
	Password string            `json:"password"`
}

// RunPlugin выполняет скрипт плагина на сервере. Вывод идёт во вкладку,
// как у обычного терминала (события term:data и term:closed).
func (a *App) RunPlugin(r PluginRun) (string, error) {
	p, err := findPlugin(r.PluginID)
	if err != nil {
		return "", err
	}
	h, ok := a.store.Get(r.HostID)
	if !ok {
		return "", errors.New("хост не найден")
	}
	cmd, err := pluginCommand(p, h, r.Params)
	if err != nil {
		return "", err
	}
	return a.sessions.Exec(h, ConnectOptions{HostID: h.ID, Cols: r.Cols, Rows: r.Rows, Password: r.Password}, cmd)
}
