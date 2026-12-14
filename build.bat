@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [1/3] Загружаю зависимости...
go mod tidy || goto :err
echo [2/3] Значок программы...
where go-winres >nul 2>nul || go install github.com/tc-hib/go-winres@latest
del /q rsrc_windows_*.syso 2>nul
rem значок кладётся под номером 1 (для Проводника) и 3 (для окна Wails)
go-winres make --in build\winres.json || echo Значок не добавлен, программа соберётся без него
echo [3/3] Собираю AmethystSSH.exe...
go build -tags desktop,production -trimpath -ldflags "-s -w -H windowsgui" -o AmethystSSH.exe . || goto :err
rem Windows запоминает старые значки: просим обновить кеш
ie4uinit.exe -show >nul 2>nul
echo.
echo Готово: %~dp0AmethystSSH.exe
exit /b 0
:err
echo.
echo Сборка не удалась, пришлите текст ошибки выше.
exit /b 1
