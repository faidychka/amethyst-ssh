package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

// Session: одна открытая вкладка, SSH или локальный терминал.
type Session struct {
	id      string
	hostID  string
	client  *ssh.Client // nil у локального терминала
	stdin   io.Writer
	resize  func(cols, rows int) error
	closeFn func()
	once    sync.Once
	done    chan struct{}
}

type Sessions struct {
	mu       sync.Mutex
	m        map[string]*Session
	ctx      context.Context
	keys     *KnownHosts
	settings func() Settings
	onOS     func(hostID, os, name string) // узнали систему сервера
	onFinish func(sid string)              // вкладка закрылась
}

func NewSessions(ctx context.Context, kh *KnownHosts, settings func() Settings) *Sessions {
	return &Sessions{m: map[string]*Session{}, ctx: ctx, keys: kh, settings: settings}
}

// ConnectOptions: то, что приходит из интерфейса вместе с запросом подключения.
type ConnectOptions struct {
	HostID   string `json:"hostId"`
	Cols     int    `json:"cols"`
	Rows     int    `json:"rows"`
	Password string `json:"password"` // введён вручную, если не сохранён
}

func buildAuth(h Host, typedPassword string) ([]ssh.AuthMethod, error) {
	switch h.Auth {
	case "key":
		var pemBytes []byte
		if h.KeyData != "" {
			kd, err := decSecret(h.KeyData)
			if err != nil {
				return nil, fmt.Errorf("ключ: %w", err)
			}
			pemBytes = []byte(kd)
		} else if h.KeyPath != "" {
			b, err := os.ReadFile(expandHome(h.KeyPath))
			if err != nil {
				return nil, fmt.Errorf("не удалось прочитать ключ: %w", err)
			}
			pemBytes = b
		} else {
			return nil, errors.New("не указан приватный ключ")
		}
		pass, err := decSecret(h.Passphrase)
		if err != nil {
			return nil, fmt.Errorf("пароль ключа: %w", err)
		}
		if pass == "" {
			pass = typedPassword
		}
		var signer ssh.Signer
		if pass != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(pemBytes, []byte(pass))
		} else {
			signer, err = ssh.ParsePrivateKey(pemBytes)
		}
		var missing *ssh.PassphraseMissingError
		if errors.As(err, &missing) {
			return nil, errNeedPassphrase
		}
		if err != nil {
			return nil, fmt.Errorf("ключ не подошёл: %w", err)
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer)}, nil

	default:
		pw, err := decSecret(h.Password)
		if err != nil {
			return nil, fmt.Errorf("пароль: %w", err)
		}
		if typedPassword != "" {
			pw = typedPassword
		}
		if pw == "" {
			return nil, errNeedPassword
		}
		return []ssh.AuthMethod{
			ssh.Password(pw),
			// многие серверы принимают пароль только через keyboard-interactive
			ssh.KeyboardInteractive(func(_, _ string, questions []string, _ []bool) ([]string, error) {
				ans := make([]string, len(questions))
				for i := range questions {
					ans[i] = pw
				}
				return ans, nil
			}),
		}, nil
	}
}

var (
	errNeedPassword   = errors.New("NEED_PASSWORD")
	errNeedPassphrase = errors.New("NEED_PASSPHRASE")
)

func expandHome(p string) string {
	if strings.HasPrefix(p, "~") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, strings.TrimPrefix(p, "~"))
		}
	}
	return p
}

// dial подключается к хосту по SSH: пароль или ключ, проверка known_hosts.
func (s *Sessions) dial(h Host, typedPassword string) (*ssh.Client, error) {
	auth, err := buildAuth(h, typedPassword)
	if err != nil {
		return nil, err
	}
	addr := net.JoinHostPort(h.Address, strconv.Itoa(h.Port))
	cfg := &ssh.ClientConfig{
		User:            h.User,
		Auth:            auth,
		HostKeyCallback: s.keys.Callback(h.Name),
		Timeout:         time.Duration(s.settings().Conn.ConnectTimeout) * time.Second,
	}
	client, err := ssh.Dial("tcp", addr, cfg)
	if err != nil {
		return nil, humanizeDialError(err)
	}
	return client, nil
}

func (s *Sessions) Open(h Host, opt ConnectOptions) (string, error) {
	return s.openPTY(h, opt, "", true)
}

// Exec запускает команду на сервере в терминале (плагины). Вывод идёт во вкладку
// как обычно, ввод тоже работает (например, подтверждения y/n).
func (s *Sessions) Exec(h Host, opt ConnectOptions, command string) (string, error) {
	return s.openPTY(h, opt, command, false)
}

// openPTY: command пустая: интерактивная оболочка, иначе одна команда.
func (s *Sessions) openPTY(h Host, opt ConnectOptions, command string, shell bool) (string, error) {
	client, err := s.dial(h, opt.Password)
	if err != nil {
		return "", err
	}

	sess, err := client.NewSession()
	if err != nil {
		client.Close()
		return "", err
	}
	cols, rows := opt.Cols, opt.Rows
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 32
	}
	modes := ssh.TerminalModes{ssh.ECHO: 1, ssh.TTY_OP_ISPEED: 115200, ssh.TTY_OP_OSPEED: 115200}
	if err := sess.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		sess.Close()
		client.Close()
		return "", fmt.Errorf("не удалось открыть терминал: %w", err)
	}
	_ = sess.Setenv("LANG", "ru_RU.UTF-8") // большинство серверов это игнорируют, это не страшно
	stdin, err := sess.StdinPipe()
	if err != nil {
		client.Close()
		return "", err
	}
	stdout, _ := sess.StdoutPipe()
	stderr, _ := sess.StderrPipe()
	if shell {
		err = sess.Shell()
	} else {
		err = sess.Start(command)
	}
	if err != nil {
		client.Close()
		return "", err
	}

	if s.onOS != nil { // заодно узнаём систему сервера для значка в списке
		go func() {
			if os, name := detectOS(client, 10*time.Second); os != "" {
				s.onOS(h.ID, os, name)
			}
		}()
	}
	ss := &Session{
		id: newID(), hostID: h.ID, client: client, stdin: stdin, done: make(chan struct{}),
		resize:  func(cols, rows int) error { return sess.WindowChange(rows, cols) },
		closeFn: func() { sess.Close(); client.Close() },
	}
	s.mu.Lock()
	s.m[ss.id] = ss
	s.mu.Unlock()

	// вывод stdout и stderr: сессия закрывается только после того, как дочитали всё
	var pumps sync.WaitGroup
	pumps.Add(2)
	go func() { defer pumps.Done(); s.pump(ss, stdout) }()
	go func() { defer pumps.Done(); s.pump(ss, stderr) }()
	go s.keepalive(ss)
	if shell && s.settings().Term.Monitor {
		go s.monitor(ss)
	}
	go func() {
		err := sess.Wait()
		pumps.Wait()
		reason := "сессия завершена"
		if !shell {
			reason = "готово"
		}
		if err != nil {
			var ee *ssh.ExitError
			if errors.As(err, &ee) {
				reason = fmt.Sprintf("выход с кодом %d", ee.ExitStatus())
			} else if !errors.Is(err, io.EOF) {
				reason = err.Error()
			}
		}
		s.finish(ss, reason)
	}()
	return ss.id, nil
}

// pump пересылает вывод в интерфейс. Байты идут в base64, чтобы не рвать
// UTF-8 на границе кусков: xterm.js сам склеит их правильно.
func (s *Sessions) pump(ss *Session, r io.Reader) {
	buf := make([]byte, 32*1024)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			emit(s.ctx, "term:data", ss.id, base64.StdEncoding.EncodeToString(buf[:n]))
		}
		if err != nil {
			return
		}
	}
}

func (s *Sessions) keepalive(ss *Session) {
	every := s.settings().Conn.KeepAlive
	if ss.client == nil || every <= 0 {
		return
	}
	t := time.NewTicker(time.Duration(every) * time.Second)
	defer t.Stop()
	fails := 0
	for {
		select {
		case <-ss.done:
			return
		case <-t.C:
			if _, _, err := ss.client.SendRequest("keepalive@openssh.com", true, nil); err != nil {
				fails++
				if fails >= 3 {
					s.finish(ss, "сервер перестал отвечать")
					return
				}
			} else {
				fails = 0
			}
		}
	}
}

func (s *Sessions) finish(ss *Session, reason string) {
	ss.once.Do(func() {
		close(ss.done)
		ss.closeFn()
		s.mu.Lock()
		delete(s.m, ss.id)
		s.mu.Unlock()
		emit(s.ctx, "term:closed", ss.id, reason)
		if s.onFinish != nil {
			s.onFinish(ss.id)
		}
	})
}

func (s *Sessions) get(id string) (*Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ss, ok := s.m[id]
	if !ok {
		return nil, errors.New("сессия закрыта")
	}
	return ss, nil
}

// sshClient: SSH-соединение открытой вкладки (для боковой панели SFTP).
func (s *Sessions) sshClient(id string) (*ssh.Client, string, error) {
	ss, err := s.get(id)
	if err != nil {
		return nil, "", err
	}
	if ss.client == nil {
		return nil, "", errors.New("это не SSH-вкладка")
	}
	return ss.client, ss.hostID, nil
}

func (s *Sessions) Write(id, data string) error {
	ss, err := s.get(id)
	if err != nil {
		return err
	}
	_, err = io.WriteString(ss.stdin, data)
	return err
}

func (s *Sessions) Resize(id string, cols, rows int) error {
	ss, err := s.get(id)
	if err != nil {
		return err
	}
	if cols <= 0 || rows <= 0 {
		return nil
	}
	return ss.resize(cols, rows)
}

func (s *Sessions) Close(id string) {
	if ss, err := s.get(id); err == nil {
		s.finish(ss, "закрыто")
	}
}

func (s *Sessions) CloseAll() {
	s.mu.Lock()
	all := make([]*Session, 0, len(s.m))
	for _, ss := range s.m {
		all = append(all, ss)
	}
	s.mu.Unlock()
	for _, ss := range all {
		s.finish(ss, "приложение закрыто")
	}
}

func humanizeDialError(err error) error {
	msg := err.Error()
	switch {
	case strings.Contains(msg, "unable to authenticate"):
		return errors.New("неверный логин, пароль или ключ")
	case strings.Contains(msg, "i/o timeout"):
		return errors.New("сервер не ответил (таймаут)")
	case strings.Contains(msg, "connection refused") || strings.Contains(msg, "actively refused"):
		return errors.New("порт закрыт, SSH на сервере не слушает")
	case strings.Contains(msg, "no such host"):
		return errors.New("адрес не найден (DNS)")
	case strings.Contains(msg, errHostKeyRejected.Error()):
		return errHostKeyRejected
	case strings.Contains(msg, errHostKeyChanged.Error()):
		return errHostKeyChanged
	}
	return err
}

// ---------- known_hosts: доверие при первом подключении ----------

var (
	errHostKeyRejected = errors.New("ключ сервера отклонён")
	errHostKeyChanged  = errors.New("ключ сервера изменился, возможна подмена. Если сервер переустанавливали, удалите его ключ в настройках")
)

type KnownHosts struct {
	mu      sync.Mutex
	path    string
	ctx     context.Context
	pending map[string]chan bool
}

type HostKeyPrompt struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Address     string `json:"address"`
	KeyType     string `json:"keyType"`
	Fingerprint string `json:"fingerprint"`
}

func NewKnownHosts(ctx context.Context) *KnownHosts {
	p := filepath.Join(configDir(), "known_hosts")
	if _, err := os.Stat(p); errors.Is(err, os.ErrNotExist) {
		_ = os.WriteFile(p, nil, 0o600)
	}
	return &KnownHosts{path: p, ctx: ctx, pending: map[string]chan bool{}}
}

// CallbackAuto: как Callback, но новый ключ принимается без вопроса
// (как accept-new в OpenSSH). Изменившийся ключ по-прежнему блокируется.
// Используется для массовой проверки серверов.
func (k *KnownHosts) CallbackAuto() ssh.HostKeyCallback {
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		k.mu.Lock()
		cb, err := knownhosts.New(k.path)
		k.mu.Unlock()
		if err != nil {
			return err
		}
		err = cb(hostname, remote, key)
		if err == nil {
			return nil
		}
		var ke *knownhosts.KeyError
		if !errors.As(err, &ke) {
			return err
		}
		if len(ke.Want) > 0 {
			return errHostKeyChanged
		}
		return k.add(hostname, key)
	}
}

func (k *KnownHosts) Callback(name string) ssh.HostKeyCallback {
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		k.mu.Lock()
		cb, err := knownhosts.New(k.path)
		k.mu.Unlock()
		if err != nil {
			return err
		}
		err = cb(hostname, remote, key)
		if err == nil {
			return nil
		}
		var ke *knownhosts.KeyError
		if !errors.As(err, &ke) {
			return err
		}
		if len(ke.Want) > 0 {
			return errHostKeyChanged
		}
		// сервер ещё не известен: спрашиваем пользователя
		if !k.ask(HostKeyPrompt{
			ID: newID(), Name: name, Address: hostname,
			KeyType: key.Type(), Fingerprint: ssh.FingerprintSHA256(key),
		}) {
			return errHostKeyRejected
		}
		return k.add(hostname, key)
	}
}

func (k *KnownHosts) ask(p HostKeyPrompt) bool {
	ch := make(chan bool, 1)
	k.mu.Lock()
	k.pending[p.ID] = ch
	k.mu.Unlock()
	defer func() {
		k.mu.Lock()
		delete(k.pending, p.ID)
		k.mu.Unlock()
	}()
	emit(k.ctx, "hostkey:ask", p)
	select {
	case ok := <-ch:
		return ok
	case <-time.After(3 * time.Minute):
		return false
	}
}

func (k *KnownHosts) Answer(id string, accept bool) {
	k.mu.Lock()
	ch, ok := k.pending[id]
	k.mu.Unlock()
	if ok {
		ch <- accept
	}
}

func (k *KnownHosts) add(hostname string, key ssh.PublicKey) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	f, err := os.OpenFile(k.path, os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.WriteString(knownhosts.Line([]string{knownhosts.Normalize(hostname)}, key) + "\n")
	return err
}

// Forget удаляет сохранённые ключи сервера (после переустановки сервера).
func (k *KnownHosts) Forget(address string, port int) (int, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	b, err := os.ReadFile(k.path)
	if err != nil {
		return 0, err
	}
	target := knownhosts.Normalize(net.JoinHostPort(address, strconv.Itoa(port)))
	var keep []string
	n := 0
	for _, line := range strings.Split(string(b), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		hostsField := strings.SplitN(line, " ", 2)[0]
		match := false
		for _, hst := range strings.Split(hostsField, ",") {
			if hst == target {
				match = true
			}
		}
		if match {
			n++
			continue
		}
		keep = append(keep, line)
	}
	out := strings.Join(keep, "\n")
	if out != "" {
		out += "\n"
	}
	return n, os.WriteFile(k.path, []byte(out), 0o600)
}
