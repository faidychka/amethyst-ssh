//go:build !mobile

package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha1"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/crypto/pbkdf2"
	"golang.org/x/crypto/ssh"
	_ "modernc.org/sqlite"
)

// Импорт серверов из Termora 2.x (~/.termora/config/termora.db).
// Termora шифрует записи AES-256-GCM, ключ выводится PBKDF2 из пароля и соли,
// которые лежат в той же базе (tb_unsafe_setting). Мастер-пароль не нужен.

func defaultTermoraDB() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".termora", "config", "termora.db")
}

type tmHost struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Protocol       string `json:"protocol"`
	Host           string `json:"host"`
	Port           *int   `json:"port"`
	Username       string `json:"username"`
	Remark         string `json:"remark"`
	ParentID       string `json:"parentId"`
	Authentication struct {
		Type     string `json:"type"`
		Password string `json:"password"`
	} `json:"authentication"`
}

type tmKeyPair struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	PrivateKey string `json:"privateKey"`
}

func importTermora(dbPath string) ([]*Host, ImportResult, error) {
	var res ImportResult
	if dbPath == "" {
		dbPath = defaultTermoraDB()
	}
	// работаем с копией: Termora может держать базу открытой
	tmp, err := os.CreateTemp("", "termora-*.db")
	if err != nil {
		return nil, res, err
	}
	tmp.Close()
	defer os.Remove(tmp.Name())
	if err := copyFile(dbPath, tmp.Name()); err != nil {
		return nil, res, fmt.Errorf("не удалось открыть базу Termora: %w", err)
	}
	// свежие изменения могут лежать в журнале WAL рядом с базой
	if _, err := os.Stat(dbPath + "-wal"); err == nil {
		_ = copyFile(dbPath+"-wal", tmp.Name()+"-wal")
		defer os.Remove(tmp.Name() + "-wal")
	}

	db, err := sql.Open("sqlite", tmp.Name())
	if err != nil {
		return nil, res, err
	}
	defer db.Close()

	secrets := map[string]string{}
	rows, err := db.Query(`SELECT name, value FROM tb_unsafe_setting`)
	if err != nil {
		return nil, res, errors.New("это не база Termora 2.x")
	}
	for rows.Next() {
		var n, v string
		if rows.Scan(&n, &v) == nil {
			secrets[n] = v
		}
	}
	rows.Close()
	salt, err := hex.DecodeString(secrets["__DB_SALT"])
	if err != nil || secrets["__DB_PASSWORD"] == "" {
		return nil, res, errors.New("в базе Termora нет ключа шифрования")
	}
	key := pbkdf2.Key([]byte(secrets["__DB_PASSWORD"]), salt, 1024, 32, sha1.New)
	block, _ := aes.NewCipher(key)
	gcm, err := cipher.NewGCMWithNonceSize(block, 16)
	if err != nil {
		return nil, res, err
	}
	decrypt := func(s string) ([]byte, error) {
		raw, err := base64.StdEncoding.DecodeString(s)
		if err != nil || len(raw) < 16 {
			return nil, errors.New("bad data")
		}
		return gcm.Open(nil, raw[:16], raw[16:], nil)
	}

	rows, err = db.Query(`SELECT type, data FROM tb_data WHERE deleted = 0 AND type IN ('Host','KeyPair')`)
	if err != nil {
		return nil, res, err
	}
	var hosts []tmHost
	folders := map[string]tmHost{}
	keys := map[string]tmKeyPair{}
	for rows.Next() {
		var typ, data string
		if rows.Scan(&typ, &data) != nil {
			continue
		}
		plain, err := decrypt(data)
		if err != nil {
			continue
		}
		switch typ {
		case "Host":
			var h tmHost
			if json.Unmarshal(plain, &h) != nil {
				continue
			}
			switch h.Protocol {
			case "Folder":
				folders[h.ID] = h
			case "SSH":
				hosts = append(hosts, h)
			}
		case "KeyPair":
			var k tmKeyPair
			if json.Unmarshal(plain, &k) == nil {
				keys[k.ID] = k
			}
		}
	}
	rows.Close()

	// путь папки: "Работа / Прод"
	groupOf := func(parent string) string {
		var parts []string
		for i := 0; i < 16 && parent != "" && parent != "0"; i++ {
			f, ok := folders[parent]
			if !ok {
				break
			}
			parts = append([]string{f.Name}, parts...)
			parent = f.ParentID
		}
		return strings.Join(parts, " / ")
	}

	res.Found = len(hosts)
	now := time.Now().Unix()
	var out []*Host
	for _, th := range hosts {
		if th.Host == "" {
			res.Skipped++
			continue
		}
		port := 22
		if th.Port != nil && *th.Port > 0 {
			port = *th.Port
		}
		h := &Host{
			ID: newID(), Name: th.Name, Group: groupOf(th.ParentID), Address: th.Host,
			Port: port, User: th.Username, Note: th.Remark, Created: now, Auth: "password",
		}
		if h.Name == "" {
			h.Name = th.Host
		}
		if h.User == "" {
			h.User = "root"
		}
		switch th.Authentication.Type {
		case "PublicKey":
			h.Auth = "key"
			kp, ok := keys[th.Authentication.Password]
			pemText, err := keyPairToPEM(kp)
			if !ok || err != nil {
				res.Warnings = append(res.Warnings, h.Name+": ключ не перенёсся, укажите его вручную")
				break
			}
			if h.KeyData, err = encSecret(pemText); err != nil {
				return nil, res, err
			}
		default:
			if th.Authentication.Password != "" {
				if h.Password, err = encSecret(th.Authentication.Password); err != nil {
					return nil, res, err
				}
			}
		}
		out = append(out, h)
	}
	return out, res, nil
}

// keyPairToPEM: Termora хранит ключ как base64 от PKCS#8 (Java getEncoded).
func keyPairToPEM(k tmKeyPair) (string, error) {
	der, err := base64.StdEncoding.DecodeString(k.PrivateKey)
	if err != nil {
		return "", err
	}
	if _, err := x509.ParsePKCS8PrivateKey(der); err == nil {
		return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), nil
	}
	// вдруг там уже PEM/OpenSSH
	if _, err := ssh.ParsePrivateKey(der); err == nil {
		return string(der), nil
	}
	return "", errors.New("неизвестный формат ключа")
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}
