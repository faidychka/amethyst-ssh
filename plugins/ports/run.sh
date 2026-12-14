#!/bin/sh
B=$(printf '\033[1m'); D=$(printf '\033[2m'); R=$(printf '\033[0m')
echo "${B}Порты на ${AM_HOST_NAME}${R}"
[ "$(id -u)" -ne 0 ] && echo "${D}Не root: имена программ могут быть скрыты${R}"
echo
if command -v ss >/dev/null 2>&1; then
  ss -tulpn 2>/dev/null
elif command -v netstat >/dev/null 2>&1; then
  netstat -tulpn 2>/dev/null
else
  echo "Нет ни ss, ни netstat"
  exit 1
fi
