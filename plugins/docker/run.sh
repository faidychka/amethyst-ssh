#!/bin/sh
B=$(printf '\033[1m'); C=$(printf '\033[36m'); E=$(printf '\033[31m'); R=$(printf '\033[0m')
command -v docker >/dev/null 2>&1 || { echo "${E}Docker не установлен${R}"; exit 1; }
D=docker
docker info >/dev/null 2>&1 || D="sudo -n docker"
$D info >/dev/null 2>&1 || { echo "${E}Нет доступа к Docker (нужен root или группа docker)${R}"; exit 1; }

echo "${B}${C}Контейнеры${R}"
if [ "$AM_P_ALL" = "1" ]; then A=-a; else A=; fi
$D ps $A --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
echo
echo "${B}${C}Нагрузка${R}"
$D stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.NetIO}}'
echo
echo "${B}${C}Место${R}"
$D system df
