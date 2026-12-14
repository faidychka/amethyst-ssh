#!/bin/sh
# Скорость канала сервера. Нужен curl или wget.
B=$(printf '\033[1m'); G=$(printf '\033[32m'); D=$(printf '\033[2m'); R=$(printf '\033[0m'); E=$(printf '\033[31m')
MB=${AM_P_SIZE:-25}
BYTES=$((MB * 1000000))
URL="https://speed.cloudflare.com"

echo "${B}Скорость интернета на ${AM_HOST_NAME}${R}"
echo

# Mbit/s из байт в секунду (awk есть почти везде, bc нет)
mbit() { awk -v b="$1" 'BEGIN { printf "%.1f", b * 8 / 1000000 }'; }

if command -v ping >/dev/null 2>&1; then
  P=$(ping -c 4 -W 2 1.1.1.1 2>/dev/null | awk -F'/' '/^rtt|^round-trip/ { print $5 }')
  [ -n "$P" ] && echo "Пинг до 1.1.1.1:  ${G}${P} мс${R}" || echo "Пинг до 1.1.1.1:  ${D}нет ответа${R}"
fi

if command -v curl >/dev/null 2>&1; then
  printf "Скачивание %s МБ: " "$MB"
  S=$(curl -s -o /dev/null -w '%{speed_download}' --max-time 120 "$URL/__down?bytes=$BYTES")
  if [ $? -eq 0 ] && [ -n "$S" ]; then echo "${G}$(mbit "$S") Мбит/с${R}"; else echo "${E}не удалось${R}"; fi

  if [ "$AM_P_UPLOAD" = "1" ]; then
    UP=$((BYTES / 2))
    printf "Отдача %s МБ:     " "$((MB / 2))"
    S=$(head -c "$UP" /dev/zero | curl -s -o /dev/null -w '%{speed_upload}' --max-time 120 --data-binary @- "$URL/__up")
    if [ $? -eq 0 ] && [ -n "$S" ]; then echo "${G}$(mbit "$S") Мбит/с${R}"; else echo "${E}не удалось${R}"; fi
  fi
elif command -v wget >/dev/null 2>&1; then
  printf "Скачивание %s МБ: " "$MB"
  T0=$(date +%s)
  wget -q -O /dev/null "$URL/__down?bytes=$BYTES" && T1=$(date +%s) &&
    echo "${G}$(mbit $((BYTES / ((T1 - T0) > 0 ? (T1 - T0) : 1)))) Мбит/с${R}" || echo "${E}не удалось${R}"
  echo "${D}Отдачу проверить нечем: нужен curl${R}"
else
  echo "${E}Нет ни curl, ни wget. Установите curl.${R}"
  exit 1
fi
