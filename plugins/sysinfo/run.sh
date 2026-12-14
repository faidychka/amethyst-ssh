#!/bin/sh
B=$(printf '\033[1m'); C=$(printf '\033[36m'); R=$(printf '\033[0m')
h() { echo; echo "${B}${C}$1${R}"; }

h "Система"
if [ -r /etc/os-release ]; then . /etc/os-release; echo "ОС:        ${PRETTY_NAME:-$NAME}"; fi
echo "Ядро:      $(uname -r) ($(uname -m))"
echo "Имя:       $(hostname 2>/dev/null)"
[ -r /proc/uptime ] && awk '{ d=int($1/86400); h=int($1%86400/3600); m=int($1%3600/60); printf "Работает:  %d дн %d ч %d мин\n", d, h, m }' /proc/uptime
command -v systemd-detect-virt >/dev/null 2>&1 && echo "Виртуализация: $(systemd-detect-virt 2>/dev/null)"

h "Процессор"
awk -F': ' '/model name/ { print "Модель:    " $2; exit }' /proc/cpuinfo 2>/dev/null
echo "Ядер:      $(nproc 2>/dev/null)"
[ -r /proc/loadavg ] && echo "Нагрузка:  $(cut -d' ' -f1-3 /proc/loadavg)"

h "Память"
free -h 2>/dev/null || cat /proc/meminfo | head -5

h "Диски"
df -h -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null || df -h

h "Сеть"
if command -v ip >/dev/null 2>&1; then
  ip -brief address 2>/dev/null | grep -v '^lo '
fi
command -v curl >/dev/null 2>&1 && echo "Внешний IP: $(curl -s --max-time 5 https://api.ipify.org)"

h "Тяжёлые процессы (память)"
ps -eo pid,user,%cpu,%mem,comm --sort=-%mem 2>/dev/null | head -n 8 || ps | head -n 8
