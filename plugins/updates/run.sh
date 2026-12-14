#!/bin/sh
B=$(printf '\033[1m'); G=$(printf '\033[32m'); E=$(printf '\033[31m'); R=$(printf '\033[0m')
SUDO=""
[ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && SUDO="sudo -n"

if command -v apt-get >/dev/null 2>&1; then
  [ "$AM_P_REFRESH" = "1" ] && $SUDO apt-get update -qq
  L=$(apt list --upgradable 2>/dev/null | tail -n +2)
elif command -v dnf >/dev/null 2>&1; then
  [ "$AM_P_REFRESH" = "1" ] && $SUDO dnf -q makecache
  L=$(dnf -q check-update 2>/dev/null | grep -v '^$')
elif command -v yum >/dev/null 2>&1; then
  L=$(yum -q check-update 2>/dev/null | grep -v '^$')
elif command -v apk >/dev/null 2>&1; then
  [ "$AM_P_REFRESH" = "1" ] && $SUDO apk update -q
  L=$(apk version -l '<' 2>/dev/null | tail -n +2)
elif command -v pacman >/dev/null 2>&1; then
  L=$(pacman -Qu 2>/dev/null)
else
  echo "${E}Неизвестный менеджер пакетов${R}"; exit 1
fi

if [ -z "$L" ]; then
  echo "${G}Всё обновлено${R}"
else
  echo "${B}Можно обновить: $(echo "$L" | wc -l)${R}"
  echo
  echo "$L"
fi
[ -f /var/run/reboot-required ] && { echo; echo "${E}Нужна перезагрузка${R}"; }
exit 0
