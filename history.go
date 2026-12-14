package main

import (
	"sort"
	"strings"
	"time"
)

// История команд для подсказок в терминале. Хранится в файле базы
// (при пароле базы она зашифрована вместе со всем остальным).

type HistEntry struct {
	Cmd   string   `json:"cmd"`
	N     int      `json:"n"`     // сколько раз вводили
	Last  int64    `json:"last"`  // когда вводили последний раз
	Hosts []string `json:"hosts"` // на каких хостах (последние 5)
}

const histMax = 3000

func (s *Store) histIndexLocked() map[string]*HistEntry {
	if s.histIdx == nil {
		s.histIdx = map[string]*HistEntry{}
		for i := range s.history {
			s.histIdx[s.history[i].Cmd] = &s.history[i]
		}
	}
	return s.histIdx
}

// HistoryAdd запоминает введённую команду. Сохранение на диск откладывается,
// чтобы не переписывать файл на каждый Enter.
func (s *Store) HistoryAdd(hostID, cmd string) {
	cmd = strings.TrimSpace(cmd)
	if cmd == "" || len(cmd) > 2000 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.locked {
		return
	}
	idx := s.histIndexLocked()
	e, ok := idx[cmd]
	if !ok {
		s.history = append(s.history, HistEntry{Cmd: cmd})
		s.histIdx = nil // срез мог переехать: индекс пересоберём
		idx = s.histIndexLocked()
		e = idx[cmd]
	}
	e.N++
	e.Last = time.Now().Unix()
	if hostID != "" {
		hs := []string{hostID}
		for _, h := range e.Hosts {
			if h != hostID && len(hs) < 5 {
				hs = append(hs, h)
			}
		}
		e.Hosts = hs
	}
	if len(s.history) > histMax {
		s.trimHistoryLocked()
	}
	s.scheduleSaveLocked()
}

// trimHistoryLocked оставляет самые частые и свежие команды.
func (s *Store) trimHistoryLocked() {
	now := time.Now().Unix()
	score := func(e HistEntry) float64 {
		age := float64(now-e.Last) / 86400
		return float64(e.N) / (1 + age/30)
	}
	sort.Slice(s.history, func(i, j int) bool { return score(s.history[i]) > score(s.history[j]) })
	s.history = s.history[:histMax*9/10]
	s.histIdx = nil
}

func (s *Store) scheduleSaveLocked() {
	if s.saveTimer != nil {
		return
	}
	s.saveTimer = time.AfterFunc(3*time.Second, func() {
		s.mu.Lock()
		s.saveTimer = nil
		_ = s.saveLocked()
		s.mu.Unlock()
	})
}

func (s *Store) History() []HistEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]HistEntry, len(s.history))
	copy(out, s.history)
	return out
}

func (s *Store) HistoryDelete(cmd string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.history {
		if s.history[i].Cmd == cmd {
			s.history = append(s.history[:i], s.history[i+1:]...)
			s.histIdx = nil
			s.scheduleSaveLocked()
			return
		}
	}
}

func (s *Store) HistoryClear() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.history, s.histIdx = nil, nil
	return s.saveLocked()
}
