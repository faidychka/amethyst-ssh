package main

import (
	"bufio"
	"errors"
	"net"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

// detectOS выполняет на сервере короткую команду и узнаёт систему.
// Возвращает код значка (ubuntu, debian, windows...) и название для подсказки.
func detectOS(client *ssh.Client, timeout time.Duration) (string, string) {
	type res struct {
		out []byte
		err error
	}
	sess, err := client.NewSession()
	if err != nil {
		return "", ""
	}
	defer sess.Close()
	ch := make(chan res, 1)
	go func() {
		out, err := sess.CombinedOutput("cat /etc/os-release 2>/dev/null || uname -sr 2>/dev/null || ver")
		ch <- res{out, err}
	}()
	var out []byte
	select {
	case r := <-ch:
		out = r.out
	case <-time.After(timeout):
		return "", ""
	}
	return parseOS(string(out))
}

var osAliases = map[string]string{
	"ubuntu": "ubuntu", "debian": "debian", "centos": "centos", "rocky": "rocky", "almalinux": "almalinux",
	"fedora": "fedora", "alpine": "alpine", "arch": "arch", "archarm": "arch", "rhel": "rhel",
	"opensuse": "opensuse", "opensuse-leap": "opensuse", "opensuse-tumbleweed": "opensuse", "sles": "opensuse",
	"kali": "kali", "linuxmint": "linuxmint", "gentoo": "gentoo", "nixos": "nixos", "manjaro": "manjaro",
	"raspbian": "raspbian", "openwrt": "openwrt", "freebsd": "freebsd", "openbsd": "openbsd",
}

func parseOS(out string) (string, string) {
	kv := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if k, v, ok := strings.Cut(line, "="); ok {
			kv[k] = strings.Trim(v, `"'`)
		}
	}
	if id := strings.ToLower(kv["ID"]); id != "" {
		name := kv["PRETTY_NAME"]
		if name == "" {
			name = strings.TrimSpace(kv["NAME"] + " " + kv["VERSION_ID"])
		}
		if icon, ok := osAliases[id]; ok {
			return icon, name
		}
		return "linux", name // неизвестный дистрибутив: общий значок Linux
	}
	low := strings.ToLower(out)
	switch {
	case strings.Contains(low, "microsoft windows"):
		return "windows", strings.TrimSpace(out)
	case strings.HasPrefix(low, "darwin"):
		return "macos", "macOS"
	case strings.HasPrefix(low, "freebsd"):
		return "freebsd", strings.TrimSpace(out)
	case strings.HasPrefix(low, "openbsd"):
		return "openbsd", strings.TrimSpace(out)
	case strings.HasPrefix(low, "linux"):
		return "linux", "Linux"
	case strings.Contains(low, "routeros") || strings.Contains(low, "mikrotik"):
		return "mikrotik", "MikroTik RouterOS"
	}
	return "", ""
}

// loginCheck: полный вход на сервер с сохранённым паролем или ключом, без вопросов.
func (s *Sessions) loginCheck(h Host, timeout time.Duration) CheckResult {
	start := time.Now()
	auth, err := buildAuth(h, "")
	if err != nil {
		reason := err.Error()
		if errors.Is(err, errNeedPassword) {
			reason = "пароль не сохранён"
		} else if errors.Is(err, errNeedPassphrase) {
			reason = "нужен пароль ключа"
		}
		return CheckResult{Reach: true, Reason: reason}
	}
	addr := net.JoinHostPort(h.Address, strconv.Itoa(h.Port))
	conn, err := net.DialTimeout("tcp", addr, timeout)
	if err != nil {
		return CheckResult{Reason: humanizeDialError(err).Error()}
	}
	// рукопожатие и вход тоже ограничены по времени
	_ = conn.SetDeadline(time.Now().Add(3 * timeout))
	cfg := &ssh.ClientConfig{User: h.User, Auth: auth, HostKeyCallback: s.keys.CallbackAuto(), Timeout: timeout}
	c, chans, reqs, err := ssh.NewClientConn(conn, addr, cfg)
	if err != nil {
		conn.Close()
		msg := humanizeDialError(err).Error()
		// сервер ответил, но вход не удался: сервер жив
		reach := strings.Contains(err.Error(), "unable to authenticate") || errors.Is(humanizeDialError(err), errHostKeyChanged)
		return CheckResult{Reach: reach, Reason: msg}
	}
	_ = conn.SetDeadline(time.Time{})
	client := ssh.NewClient(c, chans, reqs)
	defer client.Close()
	r := CheckResult{OK: true, Reach: true, Ms: time.Since(start).Milliseconds()}
	r.OS, r.OSName = detectOS(client, 2*timeout)
	return r
}
