package main

import (
	"context"
	"errors"
	"net"
	"strconv"
	"sync"
	"time"
)

// CheckResult: результат проверки одного хоста.
// OK: доступен (в полном режиме: вход удался). Reach: сервер ответил,
// даже если вход не удался; такие хосты не считаются мёртвыми.
type CheckResult struct {
	ID     string `json:"id"`
	OK     bool   `json:"ok"`
	Reach  bool   `json:"reach"`
	Ms     int64  `json:"ms"`
	Reason string `json:"reason"`
	OS     string `json:"os,omitempty"`
	OSName string `json:"osName,omitempty"`
}

// probe пробует TCP-подключение. ICMP-пинг часто закрыт фаерволом,
// а открытый SSH-порт: это ровно то, что нам нужно знать.
func probe(address string, port int, timeout time.Duration, attempts int) CheckResult {
	addr := net.JoinHostPort(address, strconv.Itoa(port))
	var reason string
	for i := 0; i < attempts; i++ {
		start := time.Now()
		c, err := net.DialTimeout("tcp", addr, timeout)
		if err == nil {
			c.Close()
			return CheckResult{OK: true, Reach: true, Ms: time.Since(start).Milliseconds()}
		}
		var dnsErr *net.DNSError
		if errors.As(err, &dnsErr) {
			return CheckResult{Reason: "адрес не найден (DNS)"}
		}
		var ne net.Error
		switch {
		case errors.As(err, &ne) && ne.Timeout():
			reason = "таймаут"
		default:
			reason = "порт закрыт"
		}
		if i < attempts-1 {
			time.Sleep(700 * time.Millisecond)
		}
	}
	return CheckResult{Reason: reason}
}

// checkAll проверяет хосты параллельно и отдаёт результаты событиями
// "check:result" по мере готовности, а в конце: "check:done".
// full: полный вход по SSH с определением системы.
func checkAll(ctx context.Context, hosts []Host, timeout time.Duration, full bool, login func(Host, time.Duration) CheckResult, onOS func(id, os, name string)) {
	workers := 48
	if full {
		workers = 16
	}
	sem := make(chan struct{}, workers)
	var wg sync.WaitGroup
	for _, h := range hosts {
		wg.Add(1)
		sem <- struct{}{}
		go func(h Host) {
			defer wg.Done()
			defer func() { <-sem }()
			r := probe(h.Address, h.Port, timeout, 2)
			if full && r.OK {
				r = login(h, timeout)
				if r.OS != "" && onOS != nil {
					onOS(h.ID, r.OS, r.OSName)
				}
			}
			r.ID = h.ID
			emit(ctx, "check:result", r)
		}(h)
	}
	wg.Wait()
	emit(ctx, "check:done")
}
