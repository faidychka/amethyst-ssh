/*
 * wails-shim.js — замена рантайма Wails для мобильной сборки.
 *
 * Фронтенд (frontend/dist) написан под десктоп на Wails и обращается к:
 *   window.go.main.App.<Method>(...args)  — методы Go-бэкенда
 *   window.runtime.EventsOn(event, cb)    — события от бэкенда
 *   window.runtime.BrowserOpenURL / Clipboard* / Quit / WindowMinimise / OnFileDrop
 *
 * На iOS бэкенд — это нативный плагин Capacitor «AmethystCore», внутри которого
 * работает то же Go-ядро (собранное через gomobile). Шим превращает вызовы
 * window.go.main.App.* в один вызов AmethystCore.call({method, args}) и
 * раздаёт события, которые ядро шлёт через AmethystCore.
 *
 * Тот же шим можно подключить в обычном браузере для отладки: если нативного
 * плагина нет, он берёт транспорт из window.__amethystTransport (мок).
 */
(function () {
  'use strict';

  const cap = window.Capacitor;
  const isNative = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  // На устройстве регистрируем нативный плагин, в браузере его нет (работает мок).
  const native = isNative && cap.registerPlugin ? cap.registerPlugin('AmethystCore') : null;

  // Транспорт: как вызвать метод ядра. На устройстве — нативный плагин,
  // в браузере — мок из window.__amethystTransport.
  async function invoke(method, args) {
    if (native) {
      const r = await native.call({ method, args: JSON.stringify(args || []) });
      return r && r.result ? JSON.parse(r.result) : undefined;
    }
    if (window.__amethystTransport) return window.__amethystTransport(method, args || []);
    throw new Error('AmethystCore недоступен');
  }

  // window.go.main.App — прокси: любое обращение к свойству возвращает функцию,
  // которая зовёт ядро с этим именем метода. Так не нужно перечислять все методы.
  const App = new Proxy({}, {
    get(_, method) {
      if (method === 'then') return undefined; // чтобы объект не считали промисом
      return (...args) => invoke(String(method), args);
    },
  });
  window.go = { main: { App } };

  // ---- события ----
  const listeners = new Map(); // event -> Set<cb>
  function on(event, cb) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(cb);
    return () => listeners.get(event) && listeners.get(event).delete(cb);
  }
  // Ядро (нативное или мок) зовёт это, чтобы доставить событие во фронтенд.
  // data — массив аргументов, как во втором+ параметрах EventsEmit на десктопе.
  window.__amethystEvent = function (event, data) {
    const set = listeners.get(event);
    if (!set) return;
    const args = Array.isArray(data) ? data : data == null ? [] : [data];
    set.forEach((cb) => { try { cb(...args); } catch (e) { console.error(e); } });
  };
  if (native && native.addListener) {
    // Нативный плагин шлёт событие 'event' с полями {name, data(JSON)}
    native.addListener('event', (e) => {
      let data = [];
      try { data = e && e.data ? JSON.parse(e.data) : []; } catch (_) {}
      window.__amethystEvent(e.name, data);
    });
  }

  // ---- остальной рантайм Wails ----
  const plugins = (cap && cap.Plugins) || {};
  window.runtime = {
    EventsOn: on,
    EventsOnce: (ev, cb) => { const off = on(ev, (...a) => { off(); cb(...a); }); return off; },
    EventsOff: (ev) => listeners.delete(ev),
    EventsEmit: () => {}, // фронтенд почти не шлёт события бэкенду
    BrowserOpenURL: (url) => {
      if (plugins.Browser) plugins.Browser.open({ url }); else window.open(url, '_blank');
    },
    ClipboardGetText: async () => {
      if (plugins.Clipboard) { const r = await plugins.Clipboard.read(); return r.value || ''; }
      try { return await navigator.clipboard.readText(); } catch (_) { return ''; }
    },
    ClipboardSetText: async (t) => {
      if (plugins.Clipboard) { await plugins.Clipboard.write({ string: t }); return true; }
      try { await navigator.clipboard.writeText(t); return true; } catch (_) { return false; }
    },
    Quit: () => {},               // на телефоне окно не закрываем
    WindowMinimise: () => {},
    WindowReload: () => location.reload(),
    OnFileDrop: () => {},         // перетаскивания файлов на мобильном нет
    OnFileDropOff: () => {},
    LogPrint: (m) => console.log(m),
  };

  // пометка для CSS (DOM может ещё не существовать на момент внедрения шима)
  function markMobile() {
    if (document.documentElement) document.documentElement.classList.add('mobile');
    else document.addEventListener('DOMContentLoaded', markMobile, { once: true });
  }
  markMobile();
})();
