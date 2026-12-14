#!/bin/sh
B=$(printf '\033[1m'); G=$(printf '\033[32m'); E=$(printf '\033[31m'); R=$(printf '\033[0m')
DIR=${AM_P_DIR:-/tmp}
SIZE=${AM_P_SIZE:-512}
F="$DIR/.amethyst-bench-$$"
trap 'rm -f "$F"' EXIT INT TERM

[ -d "$DIR" ] && [ -w "$DIR" ] || { echo "${E}Папка $DIR недоступна для записи${R}"; exit 1; }
FREE=$(df -Pk "$DIR" | awk 'NR==2 { print int($4/1024) }')
[ "${FREE:-0}" -gt $((SIZE + 100)) ] || { echo "${E}Мало места в $DIR: ${FREE} МБ${R}"; exit 1; }

echo "${B}Тест диска: $DIR, файл $SIZE МБ${R}"
echo
# последняя строка dd: "... copied, 1.23 s, 456 MB/s"
speed() { tail -n 1 | sed -n 's/.*, \([0-9.,]* [kMG]*B\/s\)$/\1/p'; }

printf "Запись:  "
W=$(dd if=/dev/zero of="$F" bs=1M count="$SIZE" conv=fdatasync 2>&1 | speed)
[ -n "$W" ] && echo "${G}$W${R}" || echo "${E}не удалось${R}"

printf "Чтение:  "
# без кеша, если ядро разрешает
RD=$(dd if="$F" of=/dev/null bs=1M iflag=direct 2>&1 | speed)
[ -z "$RD" ] && RD=$(dd if="$F" of=/dev/null bs=1M 2>&1 | speed)" (из кеша)"
[ -n "$RD" ] && echo "${G}$RD${R}" || echo "${E}не удалось${R}"
