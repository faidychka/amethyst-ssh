# Amethyst SSH на iOS (.ipa через GitHub)

Десктоп сделан на Wails, а Wails iOS не собирает. Поэтому мобильная версия — это
отдельная обёртка, которая **переиспользует тот же код**:

- **Веб-интерфейс** (`frontend/dist`, xterm.js) — без изменений, крутится в WKWebView.
- **Go-ядро** (SSH, SFTP, хранилище, плагины, мониторинг) — собирается под iOS
  через **gomobile** в нативный фреймворк и вызывается из обёртки.
- **Обёртка** — Capacitor-приложение, которое показывает веб-интерфейс и пробрасывает
  вызовы в Go-ядро.

Сборка `.ipa` идёт на macOS-раннере **GitHub Actions**. Подпись не нужна: файл
ставится на iPhone сайдлоадом (AltStore / Sideloadly) под ваш Apple ID.

```
┌─────────────────────────── iPhone ───────────────────────────┐
│  WKWebView: frontend/dist + wails-shim.js                     │
│      window.go.main.App.Connect(...)  window.runtime.EventsOn │
│                     │ ▲                                        │
│         call({method,args}) │ notifyListeners("event")        │
│                     ▼ │                                        │
│  Capacitor-плагин AmethystCore (Swift)                        │
│                     │ ▲                                        │
│              CoreCall(json) │ Emitter-колбэк                   │
│                     ▼ │                                        │
│  Core.xcframework  ←  gomobile  ←  Go-ядро (тот же код)        │
└───────────────────────────────────────────────────────────────┘
```

## Как это связано с десктопом

Go-код развязан от Wails, чтобы работать на обеих платформах:

- `events.go` — вызовы событий идут через `emit(...)`, а не напрямую в Wails.
- `events_desktop.go` (`//go:build !mobile`) — на десктопе `emit` шлёт через Wails.
- `events_mobile.go` (`//go:build mobile`) — на мобильном `emit` уходит в мост (шаг 2).

Десктопная сборка от этого не меняется: `build.bat` работает как раньше.

## Папка mobile/

```
mobile/
  package.json              — зависимости обёртки (Capacitor)
  capacitor.config.json     — id приложения, папка www
  scripts/prepare-web.mjs   — копирует frontend/dist в www и вставляет шим
  src/wails-shim.js         — замена рантайма Wails: window.go.main.App -> мост
  amethyst-core/            — локальный Capacitor-плагин (нативный мост)
    package.json
    AmethystCore.podspec
    ios/Plugin/AmethystCorePlugin.swift
    dist/…                  — JS-обвязка плагина
  www/   ios/               — создаются автоматически, в git не хранятся
```

`.github/workflows/ios.yml` — сборка `.ipa`.

## Как собрать .ipa

1. Залить репозиторий на GitHub.
2. Вкладка **Actions** → workflow **«iOS .ipa (без подписи)»** → **Run workflow**.
3. Когда прогон закончится, скачать артефакт **AmethystSSH-unsigned-ipa**.

Собрать локально можно только на macOS (нужен Xcode):

```sh
cd mobile
npm install
node scripts/prepare-web.mjs
npx cap add ios
npx cap sync ios
open ios/App/App.xcworkspace   # и собрать из Xcode
```

## Как поставить на iPhone (сайдлоад)

Неподписанный `.ipa` ставится вашим Apple ID:

- **AltStore** — поставить AltServer на Mac/Windows, затем AltStore на iPhone, открыть
  в нём `.ipa`. Переподписывается автоматически, пока компьютер в той же сети.
- **Sideloadly** — подключить iPhone к компьютеру, перетащить `.ipa`, ввести Apple ID.

С бесплатным Apple ID приложение живёт **7 дней**, потом переподписать (AltStore делает
это сам). С платным Apple Developer ($99/год) — год, и можно включить подпись в CI.

## Что уже сделано

**Milestone 1 — пайплайн и оболочка:**
- `wails-shim.js` — проверен в браузере: интерфейс стартует, вызовы идут через мост,
  события доходят.
- Capacitor-обёртка, локальный плагин, workflow сборки `.ipa`.

**Milestone 2 — Go-ядро под iOS (сделано на уровне кода, проверяется в CI):**
- Ядро развязано от Wails и разведено по тегам сборки: `//go:build !mobile` —
  Wails, диалоги, локальный терминал, импорт Termora/MobaXterm; `//go:build mobile` —
  заглушки этого + cgo-мост. Десктоп (`build.bat`) не затронут.
- Мост: рефлексивный диспетчер `dispatch(method, argsJSON)` (один на все ~60 методов,
  покрыт тестом) и cgo-экспорты `AmethystStart` / `AmethystCall` / `AmethystFree`
  (`main_mobile.go`). События ядра уходят в нативный колбэк.
- **Мобильный вариант ядра реально компилируется** в C-архив
  (`go build -tags mobile -buildmode=c-archive` → `libamethyst.a` + заголовок) —
  проверено локально на клонированных зависимостях.
- Swift-плагин `AmethystCorePlugin` линкуется к Go-символам напрямую
  (`@_silgen_name`) и раздаёт события во фронтенд; podspec подключает архив; CI собирает
  архив под iOS (`GOOS=ios`) перед Xcode.

Что осталось по iOS-сборке: прогнать workflow и довести линковку пода/флаги под Xcode
по логам CI (собрать и проверить `.ipa` можно только там и на устройстве — Xcode/iOS
в среде разработки нет).

## Что дальше

1. Прогнать workflow на GitHub, довести iOS-сборку по логам (линковка `libamethyst.a`,
   флаги фреймворков, запуск `cap add ios`).
2. Проверить на устройстве основное: список хостов, подключение, SSH-терминал,
   хранилище и мастер-пароль.
3. Дальше по одной функции, с проверкой на телефоне: SFTP, мониторинг, плагины,
   флаги стран, бэкап в Telegram.
4. Секреты на iOS: сейчас хранилище использует кросс-платформенный vault (argon2+AES,
   мастер-пароль). По желанию — перенести в iOS Keychain.

## Чего на телефоне не будет

Локальный терминал (на iOS нет своей командной оболочки), импорт из MobaXterm/Termora
по локальным путям Windows, открытие папок в проводнике, Windows-DPAPI. Всё это
отключается через `//go:build mobile`.
