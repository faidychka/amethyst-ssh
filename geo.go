package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Geo определяет страну сервера по IP для круглых флагов в списке.
// Источник выбирается в настройках, ответы кешируются в geo.json.
type Geo struct {
	mu    sync.Mutex
	path  string
	cache map[string]string // ip -> код страны в нижнем регистре
	dns   sync.Map          // имя -> dnsEntry (для поиска по IP)
}

type dnsEntry struct {
	ips []string
	at  time.Time
}

func NewGeo() *Geo {
	g := &Geo{path: filepath.Join(configDir(), "geo.json"), cache: map[string]string{}}
	if b, err := os.ReadFile(g.path); err == nil {
		_ = json.Unmarshal(b, &g.cache)
	}
	return g
}

func resolveIP(addr string) string {
	if ip := net.ParseIP(addr); ip != nil {
		return ip.String()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, addr)
	if err != nil || len(ips) == 0 {
		return ""
	}
	for _, ip := range ips {
		if ip.IP.To4() != nil {
			return ip.IP.String()
		}
	}
	return ips[0].IP.String()
}

// resolveAll: все адреса имени (IPv4 и IPv6), с кешем на 10 минут.
func (g *Geo) resolveAll(name string) []string {
	name = strings.TrimSpace(strings.ToLower(name))
	if name == "" {
		return nil
	}
	if ip := net.ParseIP(name); ip != nil {
		return []string{ip.String()}
	}
	if v, ok := g.dns.Load(name); ok {
		if e := v.(dnsEntry); time.Since(e.at) < 10*time.Minute {
			return e.ips
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	addrs, err := net.DefaultResolver.LookupIPAddr(ctx, name)
	if err != nil {
		return nil
	}
	var ips []string
	for _, a := range addrs {
		ips = append(ips, a.IP.String())
	}
	g.dns.Store(name, dnsEntry{ips, time.Now()})
	return ips
}

// HostIPs: IP каждого хоста, у которого адрес записан доменом (для поиска по IP).
func (g *Geo) HostIPs(hosts []Host) map[string][]string {
	out := map[string][]string{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 32)
	for _, h := range hosts {
		if net.ParseIP(h.Address) != nil || h.Address == "" {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(h Host) {
			defer wg.Done()
			defer func() { <-sem }()
			if ips := g.resolveAll(h.Address); len(ips) > 0 {
				mu.Lock()
				out[h.ID] = ips
				mu.Unlock()
			}
		}(h)
	}
	wg.Wait()
	return out
}

func publicIP(s string) bool {
	ip := net.ParseIP(s)
	return ip != nil && !ip.IsPrivate() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast() && !ip.IsUnspecified()
}

// адреса сервисов (переменные, чтобы их можно было подменить в тестах)
var (
	ipAPIURL     = "http://ip-api.com/batch?fields=status,countryCode,query"
	countryIsURL = "https://api.country.is/"
	ipwhoisURL   = "https://ipwho.is/%s?fields=success,country_code"
	freeIPAPIURL = "https://free.freeipapi.com/api/json/"
)

// GeoProviders: источники для настроек (id, название, описание).
var GeoProviders = [][3]string{
	{"auto", "Автоматически", "ip-api.com пачками, что не определилось: country.is, потом ipwho.is"},
	{"ipapi", "ip-api.com", "До 100 адресов за запрос, 15 запросов в минуту, только HTTP"},
	{"countryis", "country.is", "По одному адресу, HTTPS, без ключа и квот"},
	{"ipwhois", "ipwho.is", "По одному адресу, HTTPS, до 1000 запросов в день"},
	{"freeipapi", "freeipapi.com", "По одному адресу, HTTPS, до 60 запросов в минуту"},
}

// GeoStats: сколько хостов с определённой страной.
type GeoStats struct {
	Countries map[string]string `json:"countries"` // hostID -> код страны
	IPs       map[string]string `json:"ips"`       // hostID -> IP (для поиска по IP)
	Total     int               `json:"total"`
	Found     int               `json:"found"`
	Private   int               `json:"private"` // локальные адреса: страны у них нет
	Failed    int               `json:"failed"`  // не удалось определить (нет DNS или сервисы не ответили)
	Provider  string            `json:"provider"`
}

// Lookup определяет страну каждого хоста. force: забыть кеш и спросить заново.
// provider: см. GeoProviders. progress: сколько IP уже определено из скольких.
func (g *Geo) Lookup(hosts []Host, force bool, provider string, progress func(done, total int)) GeoStats {
	// 1. адрес -> IP (имена резолвим параллельно)
	ipOf := make(map[string]string, len(hosts))
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 32)
	for _, h := range hosts {
		wg.Add(1)
		sem <- struct{}{}
		go func(h Host) {
			defer wg.Done()
			defer func() { <-sem }()
			ip := resolveIP(h.Address)
			mu.Lock()
			ipOf[h.ID] = ip
			mu.Unlock()
		}(h)
	}
	wg.Wait()

	// 2. каких IP нет в кеше
	g.mu.Lock()
	if force {
		g.cache = map[string]string{}
	}
	seen := map[string]bool{}
	var need []string
	for _, ip := range ipOf {
		if ip == "" || seen[ip] || !publicIP(ip) {
			continue
		}
		seen[ip] = true
		if _, ok := g.cache[ip]; !ok {
			need = append(need, ip)
		}
	}
	g.mu.Unlock()

	total, done := len(need), 0
	var pmu sync.Mutex
	report := func() {
		if progress != nil {
			progress(done, total)
		}
	}
	report()
	save := func(found map[string]string) {
		pmu.Lock()
		defer pmu.Unlock()
		g.mu.Lock()
		for ip, cc := range found {
			g.cache[ip] = cc
		}
		g.mu.Unlock()
		done += len(found)
		report()
	}
	left := func() []string {
		g.mu.Lock()
		defer g.mu.Unlock()
		var out []string
		for _, ip := range need {
			if _, ok := g.cache[ip]; !ok {
				out = append(out, ip)
			}
		}
		return out
	}

	client := &http.Client{Timeout: 15 * time.Second}
	switch provider {
	case "ipapi":
		ipAPIAll(client, need, save)
	case "countryis":
		perIP(client, left(), 8, 0, countryIs, save)
	case "ipwhois":
		perIP(client, left(), 4, 0, ipwhois, save)
	case "freeipapi":
		perIP(client, left(), 1, 1100*time.Millisecond, freeIPAPI, save) // не больше 60 в минуту
	default: // auto
		provider = "auto"
		ipAPIAll(client, need, save)
		perIP(client, left(), 8, 0, countryIs, save)
		perIP(client, left(), 4, 0, ipwhois, save)
	}

	// 3. сохранить кеш и собрать ответ
	g.mu.Lock()
	defer g.mu.Unlock()
	if b, err := json.Marshal(g.cache); err == nil {
		_ = os.WriteFile(g.path, b, 0o600)
	}
	st := GeoStats{Countries: map[string]string{}, IPs: map[string]string{}, Total: len(hosts), Provider: provider}
	for id, ip := range ipOf {
		if ip != "" {
			st.IPs[id] = ip
		}
		switch cc := g.cache[ip]; {
		case cc != "":
			st.Countries[id] = cc
			st.Found++
		case ip != "" && !publicIP(ip):
			st.Private++
		default:
			st.Failed++
		}
	}
	return st
}

// ipAPIAll: ip-api пачками по 100 с соблюдением лимита (15 запросов в минуту).
func ipAPIAll(client *http.Client, need []string, save func(map[string]string)) {
	rest := need
	for len(rest) > 0 {
		n := len(rest)
		if n > 100 {
			n = 100
		}
		found, wait, err := ipAPIBatch(client, rest[:n])
		if err != nil {
			return // сервис недоступен или заблокировал
		}
		save(found)
		rest = rest[n:]
		if wait > 0 && len(rest) > 0 {
			if wait > 65*time.Second {
				return
			}
			time.Sleep(wait)
		}
	}
}

// perIP: сервис, который отвечает по одному адресу. conc: сколько запросов сразу,
// gap: пауза между запросами (для сервисов с лимитом в минуту).
func perIP(client *http.Client, ips []string, conc int, gap time.Duration, one func(*http.Client, string) (string, bool), save func(map[string]string)) {
	if len(ips) == 0 {
		return
	}
	var wg sync.WaitGroup
	sem := make(chan struct{}, conc)
	var stop sync.Once
	stopped := make(chan struct{})
	for _, ip := range ips {
		select {
		case <-stopped:
			wg.Wait()
			return
		default:
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(ip string) {
			defer wg.Done()
			defer func() { <-sem }()
			cc, limited := one(client, ip)
			if cc != "" {
				save(map[string]string{ip: cc})
			}
			if limited { // сервис сказал, что лимит исчерпан: дальше не мучаем
				stop.Do(func() { close(stopped) })
			}
		}(ip)
		if gap > 0 {
			time.Sleep(gap)
		}
	}
	wg.Wait()
}

// ipAPIBatch: до 100 IP за запрос. Возвращает найденные страны и сколько
// подождать перед следующим запросом (по заголовкам X-Rl и X-Ttl).
func ipAPIBatch(client *http.Client, ips []string) (map[string]string, time.Duration, error) {
	body, _ := json.Marshal(ips)
	resp, err := client.Post(ipAPIURL, "application/json", bytes.NewReader(body))
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	ttl, _ := strconv.Atoi(resp.Header.Get("X-Ttl"))
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, 0, errors.New("ip-api: превышен лимит")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, 0, errors.New("ip-api: " + resp.Status)
	}
	var out []struct {
		Status      string `json:"status"`
		CountryCode string `json:"countryCode"`
		Query       string `json:"query"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, 0, err
	}
	found := map[string]string{}
	for _, r := range out {
		if r.Status == "success" && len(r.CountryCode) == 2 {
			found[r.Query] = strings.ToLower(r.CountryCode)
		}
	}
	var wait time.Duration
	if resp.Header.Get("X-Rl") == "0" {
		wait = time.Duration(ttl+1) * time.Second
	}
	return found, wait, nil
}

// getCountry: GET с одной повторной попыткой. Код страны ищется в полях
// country_code, countryCode или country (два символа).
func getCountry(client *http.Client, url string) (string, bool) {
	for attempt := 0; attempt < 2; attempt++ {
		resp, err := client.Get(url)
		if err != nil {
			time.Sleep(time.Second)
			continue
		}
		var out map[string]any
		err = json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		switch {
		case resp.StatusCode == http.StatusTooManyRequests:
			return "", true
		case resp.StatusCode == http.StatusNotFound:
			return "", false
		case err == nil && resp.StatusCode == http.StatusOK:
			if ok, has := out["success"].(bool); has && !ok {
				return "", false
			}
			for _, k := range []string{"country_code", "countryCode", "country"} {
				if v, _ := out[k].(string); len(v) == 2 && v != "-" {
					return strings.ToLower(v), false
				}
			}
			return "", false
		}
		time.Sleep(time.Second)
	}
	return "", false
}

func countryIs(client *http.Client, ip string) (string, bool) {
	return getCountry(client, countryIsURL+ip)
}

func ipwhois(client *http.Client, ip string) (string, bool) {
	return getCountry(client, fmt.Sprintf(ipwhoisURL, ip))
}

func freeIPAPI(client *http.Client, ip string) (string, bool) {
	return getCountry(client, freeIPAPIURL+ip)
}
