package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Бекап зашифрованной базы в Telegram: файл .amethyst отправляется ботом
// в чат, группу или канал (по желанию в тему форума). Открыть его можно
// только паролем базы.

type Backup struct {
	mu    sync.Mutex
	ctx   context.Context
	store *Store
	timer *time.Timer
	busy  bool
}

func NewBackup(ctx context.Context, st *Store) *Backup {
	b := &Backup{ctx: ctx, store: st}
	st.onChange = b.changed
	go b.daily()
	return b
}

func backupName() string {
	return "amethyst-ssh-backup-" + time.Now().Format("2006-01-02_15-04") + ".amethyst"
}

// changed: хосты изменились; при режиме «при изменении» отправляем через минуту
// (несколько правок подряд дадут один бекап).
func (b *Backup) changed() {
	if b.store.Settings().Telegram.Auto != "change" {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.timer != nil {
		b.timer.Stop()
	}
	b.timer = time.AfterFunc(time.Minute, func() { _ = b.Send() })
}

func (b *Backup) daily() {
	t := time.NewTicker(15 * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-b.ctx.Done():
			return
		case <-t.C:
			tg := b.store.Settings().Telegram
			if tg.Auto == "daily" && time.Since(time.Unix(tg.LastSent, 0)) > 24*time.Hour {
				_ = b.Send()
			}
		}
	}
}

// Send отправляет бекап сейчас.
func (b *Backup) Send() error {
	b.mu.Lock()
	if b.busy {
		b.mu.Unlock()
		return errors.New("бекап уже отправляется")
	}
	b.busy = true
	b.mu.Unlock()
	defer func() { b.mu.Lock(); b.busy = false; b.mu.Unlock() }()

	err := b.send()
	b.store.SetBackupResult(err)
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	emit(b.ctx, "backup:done", err == nil, msg, time.Now().Unix())
	return err
}

func (b *Backup) send() error {
	tg := b.store.Settings().Telegram
	token, err := decSecret(tg.Token)
	if err != nil {
		return err
	}
	if token == "" || tg.ChatID == "" {
		return errors.New("укажите токен бота и ID чата")
	}
	data, count, err := b.store.BackupBytes()
	if err != nil {
		return err
	}
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	_ = w.WriteField("chat_id", tg.ChatID)
	if tg.TopicID != "" {
		_ = w.WriteField("message_thread_id", tg.TopicID)
	}
	_ = w.WriteField("caption", fmt.Sprintf("Amethyst SSH: бекап базы, хостов %d, %s. Открывается паролем базы.", count, time.Now().Format("02.01.2006 15:04")))
	fw, err := w.CreateFormFile("document", backupName())
	if err != nil {
		return err
	}
	_, _ = fw.Write(data)
	if err := w.Close(); err != nil {
		return err
	}
	req, err := http.NewRequest("POST", "https://api.telegram.org/bot"+token+"/sendDocument", &body)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", w.FormDataContentType())
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		// в тексте ошибки может оказаться URL с токеном: убираем его
		return errors.New("нет связи с Telegram: " + strings.ReplaceAll(err.Error(), token, "***"))
	}
	defer resp.Body.Close()
	var out struct {
		OK          bool   `json:"ok"`
		Description string `json:"description"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if !out.OK {
		if out.Description == "" {
			out.Description = resp.Status
		}
		return errors.New("Telegram: " + out.Description)
	}
	return nil
}

// ---------- настройки Telegram в хранилище ----------

func (s *Store) SetBackupResult(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		s.settings.Telegram.LastSent = time.Now().Unix()
		s.settings.Telegram.LastError = ""
	} else {
		s.settings.Telegram.LastError = err.Error()
	}
	_ = s.saveLocked()
}

// SaveTelegram: пустой token оставляет сохранённый, clearToken стирает его.
func (s *Store) SaveTelegram(token string, clearToken bool, chatID, topicID, auto string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tg := &s.settings.Telegram
	if clearToken {
		tg.Token = ""
	}
	if token = strings.TrimSpace(token); token != "" {
		enc, err := encSecret(token)
		if err != nil {
			return err
		}
		tg.Token = enc
	}
	tg.ChatID, tg.TopicID = strings.TrimSpace(chatID), strings.TrimSpace(topicID)
	tg.Auto = oneOf(auto, "off", "off", "change", "daily")
	return s.saveLocked()
}
