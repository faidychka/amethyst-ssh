package main

import (
	"bufio"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Мониторинг сервера для полосы под терминалом. Отдельный канал того же
// SSH-соединения раз в 2 секунды печатает выборку из /proc, здесь она
// разбирается и уходит в интерфейс событием "mon". Работает на Linux.

type MonStats struct {
	CPU       float64    `json:"cpu"` // загрузка процессора, %
	Cores     int        `json:"cores"`
	MemUsed   int64      `json:"memUsed"` // байты
	MemTotal  int64      `json:"memTotal"`
	SwapUsed  int64      `json:"swapUsed"`
	SwapTotal int64      `json:"swapTotal"`
	Rx        float64    `json:"rx"` // байт в секунду, все интерфейсы кроме lo
	Tx        float64    `json:"tx"`
	Load      [3]float64 `json:"load"`
	Uptime    int64      `json:"uptime"`   // секунды
	DiskUsed  int64      `json:"diskUsed"` // все локальные разделы сервера
	DiskTotal int64      `json:"diskTotal"`
	Disks     int        `json:"disks"`     // сколько физических дисков учтено в скорости
	DiskRead  float64    `json:"diskRead"`  // байт в секунду
	DiskWrite float64    `json:"diskWrite"` // байт в секунду
	DiskBusy  float64    `json:"diskBusy"`  // занятость самого нагруженного диска, %
}

// physDisk: целые диски без разделов, loop, ram и dm-устройств. Нужен, только если
// список настоящих дисков из /sys/block не получен (старые ядра, контейнеры).
var physDisk = regexp.MustCompile(`^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)$`)

// monScript: %d заменяется на интервал в секундах.
const monScript = `export LC_ALL=C; while :; do ` +
	`echo @@CPU; head -n 1 /proc/stat 2>/dev/null; nproc 2>/dev/null; ` +
	`echo @@MEM; cat /proc/meminfo 2>/dev/null; ` +
	`echo @@NET; cat /proc/net/dev 2>/dev/null; ` +
	`echo @@LOAD; cat /proc/loadavg 2>/dev/null; ` +
	`echo @@UP; cat /proc/uptime 2>/dev/null; ` +
	`echo @@DF; df -Pk 2>/dev/null; ` +
	`echo @@DEVS; for d in /sys/block/*; do [ -e "$d/device" ] && echo "${d##*/}"; done 2>/dev/null; ` +
	`echo @@DISK; cat /proc/diskstats 2>/dev/null; ` +
	`echo @@END; sleep %d; done`

func (s *Sessions) monitor(ss *Session) {
	if ss.client == nil {
		return
	}
	ms, err := ss.client.NewSession()
	if err != nil {
		return
	}
	out, err := ms.StdoutPipe()
	if err != nil {
		ms.Close()
		return
	}
	if err := ms.Start(fmt.Sprintf(monScript, s.settings().Term.Mon.Interval)); err != nil {
		ms.Close()
		return
	}
	go func() { <-ss.done; ms.Close() }()

	got := parseMon(out, func(st MonStats) { emit(s.ctx, "mon", ss.id, st) })
	if !got {
		select {
		case <-ss.done:
		default:
			emit(s.ctx, "mon:off", ss.id) // сервер не Linux или /proc недоступен
		}
	}
}

// parseMon разбирает вывод monScript и вызывает emit на каждой выборке (кроме первой:
// для скоростей нужны две). Возвращает false, если ни одной выборки не получилось.
func parseMon(out io.Reader, emit func(MonStats)) bool {
	var prevIdle, prevTotal uint64
	var prevRx, prevTx uint64
	var prevRd, prevWr uint64
	prevBusy := map[string]uint64{}
	var prevAt time.Time
	var prevUp float64 // время сервера: скорость считаем по нему, а не по приходу данных по сети
	got := false

	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	section := ""
	var st MonStats
	var cpuIdle, cpuTotal, rx, tx uint64
	var rd, wr uint64           // прочитано и записано секторов (по 512 байт)
	busy := map[string]uint64{} // мс работы каждого диска
	var upExact float64         // /proc/uptime с сотыми долями
	devs := map[string]bool{}   // настоящие диски из /sys/block
	type diskRow struct {
		name           string
		rd, wr, busyMs uint64
	}
	var diskRows []diskRow
	type dfRow struct {
		src, mnt    string
		total, used int64
	}
	var dfRows []dfRow
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(line, "@@") {
			section = line[2:]
			if section != "END" {
				continue
			}
			now := time.Now()
			// диски: только физические, как их видит ядро (vda, sda, nvme0n1...). Разделы,
			// LVM, RAID, loop не считаем, иначе одна запись попадёт в сумму дважды.
			for _, d := range diskRows {
				if len(devs) > 0 && !devs[d.name] || len(devs) == 0 && !physDisk.MatchString(d.name) {
					continue
				}
				rd += d.rd
				wr += d.wr
				busy[d.name] = d.busyMs
				st.Disks++
			}
			// место: все локальные разделы /dev/... без повторов, иначе корень (контейнеры)
			seenSrc := map[string]bool{}
			for _, d := range dfRows {
				if strings.HasPrefix(d.src, "/dev/") && !strings.HasPrefix(d.src, "/dev/loop") && !seenSrc[d.src] {
					seenSrc[d.src] = true
					st.DiskTotal += d.total
					st.DiskUsed += d.used
				}
			}
			if st.DiskTotal == 0 {
				for _, d := range dfRows {
					if d.mnt == "/" {
						st.DiskTotal, st.DiskUsed = d.total, d.used
					}
				}
			}
			sec := now.Sub(prevAt).Seconds()
			if upExact > 0 && prevUp > 0 && upExact > prevUp {
				sec = upExact - prevUp
			}
			if !prevAt.IsZero() {
				if dt := cpuTotal - prevTotal; dt > 0 && cpuTotal >= prevTotal {
					st.CPU = 100 * (1 - float64(cpuIdle-prevIdle)/float64(dt))
				}
				if sec > 0 && rx >= prevRx && tx >= prevTx {
					st.Rx = float64(rx-prevRx) / sec
					st.Tx = float64(tx-prevTx) / sec
				}
				if sec > 0 && rd >= prevRd && wr >= prevWr {
					st.DiskRead = float64(rd-prevRd) * 512 / sec
					st.DiskWrite = float64(wr-prevWr) * 512 / sec
					for name, ms := range busy {
						if p, ok := prevBusy[name]; ok && ms >= p {
							if pct := float64(ms-p) / (sec * 10); pct > st.DiskBusy {
								st.DiskBusy = pct
							}
						}
					}
					if st.DiskBusy > 100 {
						st.DiskBusy = 100
					}
				}
				if st.MemTotal > 0 {
					got = true
					emit(st)
				}
			}
			prevIdle, prevTotal, prevRx, prevTx, prevAt = cpuIdle, cpuTotal, rx, tx, now
			prevRd, prevWr, prevBusy, prevUp = rd, wr, busy, upExact
			st, cpuIdle, cpuTotal, rx, tx = MonStats{}, 0, 0, 0, 0
			rd, wr, busy, upExact = 0, 0, map[string]uint64{}, 0
			devs, diskRows, dfRows = map[string]bool{}, nil, nil
			continue
		}
		f := strings.Fields(line)
		switch section {
		case "CPU":
			if len(f) > 4 && f[0] == "cpu" {
				for i, v := range f[1:] {
					n, _ := strconv.ParseUint(v, 10, 64)
					cpuTotal += n
					if i == 3 || i == 4 { // idle и iowait
						cpuIdle += n
					}
				}
			} else if len(f) == 1 {
				st.Cores, _ = strconv.Atoi(f[0])
			}
		case "MEM":
			if len(f) >= 2 {
				kb, _ := strconv.ParseInt(f[1], 10, 64)
				switch f[0] {
				case "MemTotal:":
					st.MemTotal = kb * 1024
					st.MemUsed += kb * 1024
				case "MemAvailable:":
					st.MemUsed -= kb * 1024
				case "SwapTotal:":
					st.SwapTotal = kb * 1024
					st.SwapUsed += kb * 1024
				case "SwapFree:":
					st.SwapUsed -= kb * 1024
				}
			}
		case "NET":
			name, rest, ok := strings.Cut(line, ":")
			if !ok || strings.TrimSpace(name) == "lo" {
				continue
			}
			nf := strings.Fields(rest)
			if len(nf) >= 9 {
				r, _ := strconv.ParseUint(nf[0], 10, 64)
				t, _ := strconv.ParseUint(nf[8], 10, 64)
				rx += r
				tx += t
			}
		case "LOAD":
			for i := 0; i < 3 && i < len(f); i++ {
				st.Load[i], _ = strconv.ParseFloat(f[i], 64)
			}
		case "UP":
			if len(f) > 0 {
				up, _ := strconv.ParseFloat(f[0], 64)
				st.Uptime = int64(up)
				upExact = up
			}
		case "DISK":
			// major minor name reads ... sectors_read(5) ... sectors_written(9) ... io_ms(12)
			if len(f) >= 13 {
				r, _ := strconv.ParseUint(f[5], 10, 64)
				w, _ := strconv.ParseUint(f[9], 10, 64)
				ms, _ := strconv.ParseUint(f[12], 10, 64)
				diskRows = append(diskRows, diskRow{f[2], r, w, ms})
			}
		case "DEVS":
			if len(f) == 1 && !strings.HasPrefix(f[0], "loop") && !strings.HasPrefix(f[0], "ram") && !strings.HasPrefix(f[0], "zram") && !strings.HasPrefix(f[0], "sr") {
				devs[f[0]] = true
			}
		case "DF":
			if len(f) >= 6 && f[0] != "Filesystem" {
				total, _ := strconv.ParseInt(f[1], 10, 64)
				used, _ := strconv.ParseInt(f[2], 10, 64)
				dfRows = append(dfRows, dfRow{f[0], f[len(f)-1], total * 1024, used * 1024})
			}
		}
	}
	return got
}
