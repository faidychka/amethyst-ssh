'use strict';
/* Amethyst SSH, интерфейс. Бэкенд: window.go.main.App (Wails), события: window.runtime. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const errText = e => String(e?.message ?? e ?? 'ошибка');

let API, RT;

const THEMES = [
  ['dark', 'Графит', 'По умолчанию', '#0e0e10', '#16161a', '#f2f2f3', '#75757d'],
  ['light', 'Аметист', 'светлая', '#fef7ff', '#ffffff', '#6750a4', '#1d1b20'],
  ['violet-dark', 'Аметист тёмная', 'тёмная', '#141218', '#1d1b20', '#d0bcff', '#e6e0e9'],
  ['google', 'Google', 'светлая', '#f8fafd', '#ffffff', '#0b57d0', '#1f1f1f'],
  ['google-dark', 'Google тёмная', 'тёмная', '#131314', '#1e1f20', '#a8c7fa', '#e3e3e3'],
  ['midnight', 'Полночь', 'тёмная', '#0b0f17', '#121826', '#8ab4ff', '#e6ebf5'],
  ['ocean', 'Океан', 'тёмная', '#071417', '#0d1f23', '#4fd1c5', '#dff5f2'],
  ['forest', 'Лес', 'тёмная', '#0c130e', '#142019', '#7bd88f', '#e2f1e5'],
  ['sunset', 'Закат', 'тёмная', '#160f0c', '#211813', '#ff9e64', '#f6e8df'],
  ['rose', 'Роза', 'тёмная', '#160c10', '#22141a', '#ff8fb1', '#f7e6ec'],
  ['ruby', 'Рубин', 'тёмная', '#150b0b', '#211313', '#ff6b6b', '#f6e4e4'],
  ['amber', 'Янтарь', 'тёмная', '#14110a', '#1f1a10', '#ffc857', '#f6eedc'],
  ['north', 'Север', 'тёмная', '#2e3440', '#3b4252', '#88c0d0', '#eceff4'],
  ['night-violet', 'Ночная фиалка', 'тёмная', '#1e1f29', '#282a36', '#bd93f9', '#f8f8f2'],
  ['oled', 'OLED', 'тёмная', '#000000', '#0c0c0c', '#ffffff', '#ffffff'],
  ['coffee', 'Кофе', 'тёмная', '#14100d', '#1f1914', '#d4a373', '#efe5da'],
  ['neon', 'Неон', 'тёмная', '#0a0b0d', '#121418', '#39ff88', '#e8fff1'],
  ['cyber', 'Киберпанк', 'тёмная', '#0d0221', '#1a0b33', '#ff2a6d', '#f2e9ff'],
  ['slate', 'Сланец', 'тёмная', '#0f172a', '#1e293b', '#94a3b8', '#e2e8f0'],
  ['snow', 'Снег', 'светлая', '#f4f4f5', '#ffffff', '#111111', '#111111'],
  ['mint', 'Мята', 'светлая', '#f2fbf8', '#ffffff', '#0f9d7a', '#10231e'],
  ['sky', 'Небо', 'светлая', '#f3f7fd', '#ffffff', '#2563eb', '#0f1b2d'],
  ['peach', 'Персик', 'светлая', '#fff7f2', '#ffffff', '#e8590c', '#2b1a12'],
  ['sakura', 'Сакура', 'светлая', '#fff5f8', '#ffffff', '#d6336c', '#2d1520'],
  ['sand', 'Песок', 'светлая', '#f7f3ea', '#fffdf8', '#8a6d3b', '#2a241a'],
];

const state = {
  hosts: [],
  status: {},
  hist: [],            // история команд для подсказок
  xfers: new Map(),     // все передачи файлов
  geo: {},             // hostId -> код страны
  geoTried: new Set(),          // hostId -> {ok, ms, reason} | {checking:true}
  checking: false,
  query: '',
  settings: null, // заполняется при запуске
  sessions: [],        // {key, sid, hostId, title, term, fit, card, closed}
  active: null,        // key активной вкладки
  editing: null,
};
const pendingData = {};   // данные, пришедшие до того, как Connect вернул id

/* ---------------- уведомления и диалоги ---------------- */

function toast(text, kind = 'success', key = '') {
  if (key) $(`#toasts [data-key="${key}"]`)?.remove();
  const el = document.createElement('div');
  if (key) el.dataset.key = key;
  el.className = 'toast-pill';
  el.innerHTML = `<span class="led ${kind === 'error' ? 'led-off' : 'led-on'}"></span><span></span>`;
  el.lastChild.textContent = text;
  $('#toasts').appendChild(el);
  const life = kind === 'error' ? 5200 : 2800;
  setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(8px)'; }, life);
  setTimeout(() => el.remove(), life + 300);
}

const openModal = (id, focus = true) => {
  const m = document.getElementById(id);
  m.classList.add('active');
  $('.modal-scroll', m)?.scrollTo(0, 0);
  if (focus) setTimeout(() => $('input:not([type=hidden]):not([type=radio]), textarea', m)?.focus(), 60);
};
const closeModal = id => document.getElementById(id).classList.remove('active');

/* Окно, в котором уже что-то ввели, не закрывается щелчком мимо или Esc:
   только крестиком или кнопкой «Отмена». */
const stickyModals = { 'm-host': () => hostFormDirty() };
function isSticky(overlay) {
  const f = stickyModals[overlay.id];
  if (!f || !f()) return false;
  const box = $('.modal-box', overlay);
  box.classList.remove('nudge'); void box.offsetWidth; box.classList.add('nudge');
  return true;
}
document.addEventListener('click', e => {
  const overlay = e.target.closest('.modal-overlay');
  if (!overlay || overlay.id === 'm-hostkey') return;
  const explicit = e.target.closest('[data-close]');
  if (e.target === overlay && !explicit && isSticky(overlay)) return;
  if (e.target === overlay || explicit) {
    overlay.classList.remove('active');
    overlay.dispatchEvent(new Event('closed'));
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') $$('.modal-overlay.active').forEach(m => { if (m.id !== 'm-hostkey' && !isSticky(m)) { m.classList.remove('active'); m.dispatchEvent(new Event('closed')); } });
});

function confirmBox(title, text, okLabel = 'Удалить') {
  return new Promise(resolve => {
    $('#c-title').textContent = title;
    $('#c-text').textContent = text;
    $('#c-ok').textContent = okLabel;
    const m = $('#m-confirm');
    const done = v => { m.removeEventListener('closed', onClose); $('#c-ok').onclick = null; closeModal('m-confirm'); resolve(v); };
    const onClose = () => done(false);
    m.addEventListener('closed', onClose);
    $('#c-ok').onclick = () => done(true);
    openModal('m-confirm');
  });
}

/* ---------------- темы ---------------- */

function renderThemes() {
  $('#themes').innerHTML = THEMES.map(([id, name, hint, bg, sf, pr, tx]) => `
    <button type="button" class="theme-card" data-theme-val="${id}">
      <span class="theme-swatch"><i style="background:${bg}"></i><i style="background:${sf}"></i><i style="background:${pr}"></i><i style="background:${tx}"></i></span>
      <span class="t1">${name}</span><span class="hint">${hint}</span>
    </button>`).join('');
  $$('.theme-card').forEach(c => c.addEventListener('click', () => {
    setTheme(c.dataset.themeVal, true);
    toast(`Тема: ${c.querySelector('.t1').textContent}`);
  }));
}

function setTheme(name, persist) {
  const t = THEMES.some(x => x[0] === name) ? name : 'dark';
  document.documentElement.dataset.theme = t;
  $$('.theme-card').forEach(c => c.classList.toggle('active', c.dataset.themeVal === t));
  try { localStorage.setItem('theme', t); } catch (e) {}
  state.settings.theme = t;
  if (persist) saveSettings();
  if (state.settings.term.scheme === 'ui') applySettings();
}

/* Цвета из CSS-токенов в обычный hex: color-mix xterm не понимает. */
const colorCanvas = document.createElement('canvas');
colorCanvas.width = colorCanvas.height = 1;
const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true });
const probe = document.createElement('span');
probe.style.display = 'none';
document.body.appendChild(probe);
function cssColor(expr, alpha = 1) {
  probe.style.color = expr;
  colorCtx.clearRect(0, 0, 1, 1);
  colorCtx.fillStyle = getComputedStyle(probe).color;
  colorCtx.fillRect(0, 0, 1, 1);
  const [r, g, b] = colorCtx.getImageData(0, 0, 1, 1).data;
  return alpha < 1 ? `rgba(${r},${g},${b},${alpha})` : '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

/* ---------------- дерево хостов (как в Termora) ---------------- */

const SEP = ' / ';
const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
const ls = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
};
state.expanded = new Set(); // при запуске все папки свёрнуты
state.selected = ls.get('selected', '');   // 'h:<id>' | 'f:<путь>' | 'root'

function ago(ts) {
  if (!ts) return 'ещё не подключались';
  const s = Date.now() / 1000 - ts;
  if (s < 60) return 'только что';
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч назад`;
  return `${Math.floor(s / 86400)} дн назад`;
}

async function loadHosts() {
  try {
    state.hosts = (await API.ListHosts()) || [];
  } catch (e) {
    toast('Не удалось прочитать список хостов: ' + errText(e), 'error');
    state.hosts = [];
  }
  const ids = new Set(state.hosts.map(h => h.id));
  for (const id of Object.keys(state.status)) if (!ids.has(id)) delete state.status[id];
  dnsReset();
  renderTree();
  loadGeo();
}

/* Строит дерево из групп вида "Работа / Прод". */
function buildTree() {
  const root = { path: '', name: 'Мои хосты', folders: new Map(), hosts: [], count: 0 };
  for (const h of state.hosts) {
    let node = root;
    root.count++;
    const parts = (h.group || '').split(SEP).map(p => p.trim()).filter(Boolean);
    let path = '';
    for (const p of parts) {
      path = path ? path + SEP + p : p;
      if (!node.folders.has(p)) node.folders.set(p, { path, name: p, folders: new Map(), hosts: [], count: 0 });
      node = node.folders.get(p);
      node.count++;
    }
    node.hosts.push(h);
  }
  return root;
}

/* Плоский список видимых строк, по нему рисуем и ходим стрелками. */
/* ручной порядок (перетаскивание), потом по имени */
const byOrder = (a, b) => ((a.order || 1e9) - (b.order || 1e9)) || collator.compare(a.name, b.name);
state.multi = new Set(); // выделенные хосты (Ctrl/Shift+клик)

function visibleRows() {
  const q = state.query.trim().toLowerCase();
  if (q) {
    const rows = state.hosts
      .filter(h => [h.name, h.address, h.user, h.group, h.note].some(v => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => collator.compare(a.name, b.name))
      .map(h => ({ kind: 'host', key: 'h:' + h.id, host: h, depth: 0, showGroup: true }));
    // ничего не нашлось по тексту: ищем через DNS (домен -> IP, IP -> домены хостов)
    if (!rows.length) {
      const d = dnsReady(q);
      if (d) d.ids.forEach(id => { const h = state.hosts.find(x => x.id === id); if (h) rows.push({ kind: 'host', key: 'h:' + h.id, host: h, depth: 0, showGroup: true, via: d.via }); });
      else dnsLookup(q, () => { if (state.query.trim().toLowerCase() === q) renderTree(); });
    }
    return rows;
  }
  const rows = [];
  const tree = buildTree();
  rows.push({ kind: 'root', key: 'root', node: tree, depth: 0 });
  const walk = (node, depth, root) => {
    const folders = [...node.folders.values()].sort((a, b) => collator.compare(a.name, b.name));
    folders.forEach(f => {
      const open = state.expanded.has(f.path);
      rows.push({ kind: 'folder', key: 'f:' + f.path, node: f, depth, open });
      if (open) walk(f, depth + 1, false);
    });
    [...node.hosts].sort(byOrder)
      // хосты без папки (на корневом уровне) сдвигаем влево, в колонку стрелки папок
      .forEach(h => rows.push({ kind: 'host', key: 'h:' + h.id, host: h, depth, loose: !!root }));
  };
  walk(tree, 1, true);
  return rows;
}

/* Иконка хоста: круглый флаг страны (если включено в настройках) или терминал. */
const flagCache = {};
function flagSrc(cc) {
  if (!window.FLAGS?.[cc]) return '';
  return (flagCache[cc] ??= 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(FLAGS[cc]));
}
/* Значок системы сервера (узнаём при входе по SSH). */
function osIcon(h) {
  if (!h.os) return '';
  const title = esc(h.osName || h.os);
  if (h.os === 'windows') return `<span class="msi osi osi-msi" title="${title}">window</span>`;
  const ic = window.OS_ICONS?.[h.os] || window.OS_ICONS?.linux;
  if (!ic) return '';
  return `<svg class="osi" viewBox="0 0 24 24"${ic.c ? ` style="color:${ic.c}"` : ''}><title>${title}</title><path fill="currentColor" d="${ic.p}"/></svg>`;
}
const TERM_ICON = '<span class="msi ic">terminal</span>';
function hostIcon(h) {
  const os = osIcon(h);
  if (!state.settings?.ui.flags) return os || TERM_ICON; // одно место: система или терминал
  const cc = state.geo[h.id], src = cc && flagSrc(cc);
  const flag = src ? `<img class="flag" src="${src}" alt="" title="${cc.toUpperCase()}">` : TERM_ICON;
  // место под значок системы держим у всех, чтобы имена шли ровной колонкой
  const anyOS = state.hosts.some(x => x.os);
  return (anyOS ? os || '<span class="osi"></span>' : '') + flag;
}
let geoBusy = false;
state.geoStats = null;
function geoInfo(text) {
  const el = $('#geo-info');
  if (!el) return;
  const st = state.geoStats;
  el.textContent = text || (st ? `Определено ${st.found} из ${st.total}` + (st.private ? `, локальных адресов ${st.private}` : '') + (st.failed ? `, не удалось ${st.failed}` : '') : 'Ещё не определялись');
}
/* force: забыть сохранённые страны и определить все заново (кнопка в настройках) */
async function loadGeo(force) {
  if (geoBusy || !API?.GeoLookup) return;
  if (!force && (!state.settings?.ui.flags || state.hosts.every(h => h.id in state.geo || state.geoTried.has(h.id)))) return;
  geoBusy = true;
  const btn = $('#geo-refresh');
  if (btn) btn.disabled = true;
  if (force) geoInfo('Определяю страны...');
  try {
    const st = await API.GeoLookup(!!force);
    state.hosts.forEach(h => state.geoTried.add(h.id));
    state.geo = st?.countries || {};
    state.geoStats = st;
    renderTree();
    renderSessTabs();
    geoInfo();
    if (force) toast(st.failed ? `Страны: ${st.found} из ${st.total}, не удалось ${st.failed}. Повторите позже` : `Страны обновлены: ${st.found} из ${st.total}`, st.failed ? 'error' : 'success', 'geo');
  } catch (e) {
    geoInfo('Ошибка: ' + errText(e));
    if (force) toast('Не удалось определить страны: ' + errText(e), 'error', 'geo');
  }
  if (btn) btn.disabled = false;
  geoBusy = false;
}
$('#geo-refresh').addEventListener('click', () => loadGeo(true));
const GEO_HINTS = {
  auto: 'ip-api.com пачками, что не определилось: country.is, потом ipwho.is',
  ipapi: 'До 100 адресов за запрос, 15 запросов в минуту, только HTTP',
  countryis: 'По одному адресу, HTTPS, без ключа и квот',
  ipwhois: 'По одному адресу, HTTPS, до 1000 запросов в день',
  freeipapi: 'По одному адресу, HTTPS, до 60 запросов в минуту',
};
const geoHint = () => { const el = $('#geo-hint'); if (el) el.textContent = GEO_HINTS[state.settings?.ui.geo] || GEO_HINTS.auto; };
window.runtime?.EventsOn?.('geo:progress', (done, total) => { if (geoBusy && total) geoInfo(`Определяю страны: ${done} из ${total}`); });

function groupTag(h) {
  if (!h.group) return '';
  const last = h.group.split(SEP).pop();
  return `<span class="gtag" title="${esc(h.group)}"><span class="msi">folder</span>${esc(last)}</span>`;
}

function ledFor(id) {
  const st = state.status[id];
  if (!st) return '';
  if (st.checking) return '<span class="led checking"></span>';
  if (st.ok) return `<span class="led led-on" title="${st.ms} ms"></span>`;
  return `<span class="led ${st.reach ? 'led-warn' : 'led-off'}" title="${esc(st.reason)}"></span>`;
}

function rowHtml(r) {
  const extra = r.loose ? (state.settings?.ui.looseGap | 0) : 0; // хосты без папки сдвинуты влево в колонку стрелки
  const pad = `style="padding-left:${6 + r.depth * 16 + extra}px"`;
  const sel = r.key === state.selected ? ' sel' : '';
  if (r.kind === 'root') {
    return `<div class="row root${sel}" data-key="root" ${pad}><span class="msi ic">person</span><span class="nm">Мои хосты</span><span class="cnt">(${r.node.count})</span></div>`;
  }
  if (r.kind === 'folder') {
    return `<div class="row folder${r.open ? ' open' : ''}${sel}" data-key="${esc(r.key)}" ${pad}>
      <span class="chev"><span class="msi">chevron_right</span></span><span class="msi ic">${r.open ? 'folder_open' : 'folder'}</span>
      <span class="nm">${esc(r.node.name)}</span><span class="cnt">(${r.node.count})</span></div>`;
  }
  const h = r.host, st = state.status[h.id];
  const sub = h.user;
  const title = `${h.user}@${h.address}:${h.port}${h.note ? '\n' + h.note : ''}\n${ago(h.lastUsed)}`;
  const ms = state.multi.has(h.id) ? ' msel' : '';
  return `<div class="row host${sel}${ms}${r.loose ? ' loose' : ''}${isDead(st) ? ' off' : ''}" data-key="${esc(r.key)}" ${pad} title="${esc(title)}">
    ${r.loose ? '' : '<span class="chev none"></span>'}${hostIcon(h)}<span class="nm">${esc(h.name)}</span><span class="sub">${esc(sub)}</span>${r.via ? `<span class="via" title="Найдено через DNS: ${esc(r.via)}"><span class="msi">dns</span>по IP</span>` : ''}${r.showGroup ? groupTag(h) : ''}${ledFor(h.id)}</div>`;
}

/* Поиск через DNS, общий для списка хостов и палитры Ctrl+T.
   Домен: узнаём его IP и ищем хосты с этим IP (записанные IP или доменом с тем же IP).
   IP: ищем хосты, чей домен указывает на этот IP. Результаты кешируются по запросу. */
const IP_RE = /^(\d{1,3}(\.\d{1,3}){3}|[\da-f]*:[\da-f:]+)$/i;
const DOMAIN_RE = /^(?=.{4,253}$)[a-z\d]([a-z\d-]*[a-z\d])?(\.[a-z\d]([a-z\d-]*[a-z\d])?)*\.[a-z][a-z\d-]{1,62}$/i;
const dnsCache = new Map();   // запрос -> { ids:[hostId], via:'' }
let dnsTimer = 0, dnsBusy = '', dnsHostIPs = null;
const dnsSearchable = q => IP_RE.test(q) || DOMAIN_RE.test(q);
const dnsReady = q => dnsCache.get(q);                       // undefined, пока не искали
const dnsPending = q => dnsBusy === q || (dnsSearchable(q) && !dnsCache.has(q) && !!API?.ResolveName);
function dnsReset() { dnsCache.clear(); dnsHostIPs = null; }

/* Запускает поиск (с задержкой), onDone зовётся, когда результат готов. */
function dnsLookup(q, onDone) {
  if (!API?.ResolveName || dnsCache.has(q) || dnsBusy === q) return;
  if (!dnsSearchable(q)) { dnsCache.set(q, { ids: [], via: '' }); return; }
  clearTimeout(dnsTimer);
  dnsTimer = setTimeout(async () => {
    dnsBusy = q;
    try {
      if (!dnsHostIPs) dnsHostIPs = (await API.HostIPs()) || {};
      const ipsOf = h => [h.address, ...(dnsHostIPs[h.id] || [])];
      let ids = [], via = '';
      if (IP_RE.test(q)) {
        ids = state.hosts.filter(h => ipsOf(h).includes(q)).map(h => h.id);
        via = q;
      } else {
        const ips = (await API.ResolveName(q)) || [];
        ids = ips.length ? state.hosts.filter(h => ipsOf(h).some(ip => ips.includes(ip))).map(h => h.id) : [];
        via = ips.slice(0, 2).join(', ');
      }
      dnsCache.set(q, { ids, via });
    } catch (e) { dnsCache.set(q, { ids: [], via: '' }); }
    dnsBusy = '';
    onDone && onDone(q);
  }, 300);
}

let rowsCache = [];
function renderTree() {
  rowsCache = visibleRows();
  const groups = [...new Set(state.hosts.map(h => h.group).filter(Boolean))].sort(collator.compare);
  $('#groups-list').innerHTML = groups.map(g => `<option value="${esc(g)}">`).join('');
  const box = $('#tree');
  if (!state.hosts.length) {
    box.innerHTML = `<div class="tree-empty">Хостов пока нет.<br>Добавьте первый или перенесите все из Termora.<br>
      <button class="btn btn-sm btn-tonal" data-act="add"><span class="msi">add</span><span>Новый хост</span></button><br>
      <button class="btn btn-sm btn-text" id="empty-import"><span class="msi">move_to_inbox</span><span>Импорт из Termora или MobaXterm</span></button></div>`;
  } else if (rowsCache.length === 0) {
    const q = state.query.trim().toLowerCase();
    box.innerHTML = `<div class="tree-empty">${dnsPending(q) ? 'Ищу по DNS...' : 'Ничего не нашлось'}</div>`;
  } else {
    box.innerHTML = rowsCache.map(rowHtml).join('');
  }
  renderStats();
  renderSelBar();
}

function renderStats() {
  const st = state.hosts.map(h => state.status[h.id]).filter(s => s && !s.checking);
  const up = st.filter(s => s.ok).length, down = st.filter(isDead).length, warn = st.filter(isWarn).length;
  $('#sb-foot').hidden = !st.length && !state.checking;
  $('#st-up').textContent = up;
  $('#st-down').textContent = down;
  $('#st-warn').textContent = warn;
  $('#st-warn-wrap').hidden = !warn;
  $('#st-note').textContent = state.checking ? 'проверка' : '';
  const bad = st.filter(isBadLogin).length;
  $('#btn-del-dead').hidden = !(down || bad) || state.checking;
  $('#btn-del-dead span:nth-child(2)').textContent = `Удалить ${down + bad}`;
  $('#btn-check').classList.toggle('busy', state.checking);
}

const hostByKey = key => key?.startsWith('h:') ? state.hosts.find(h => h.id === key.slice(2)) : null;
const folderHosts = path => state.hosts.filter(h => (h.group || '') === path || (h.group || '').startsWith(path + SEP));

function select(key, scroll) {
  state.selected = key;
  ls.set('selected', key);
  $$('#tree .row').forEach(r => r.classList.toggle('sel', r.dataset.key === key));
  if (scroll) $(`#tree .row[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' });
}

function toggleFolder(path, open) {
  const isOpen = state.expanded.has(path);
  if (open === undefined) open = !isOpen;
  if (open === isOpen) return;
  open ? state.expanded.add(path) : state.expanded.delete(path);
  ls.set('expanded', [...state.expanded]);
  renderTree();
}

$('#tree').addEventListener('click', e => {
  if (e.target.closest('#empty-import')) { openSettings('import'); return; }
  const row = e.target.closest('.row');
  if (!row) return;
  if (dragJustEnded) return;
  const key = row.dataset.key, h = hostByKey(key);
  if (h && (e.ctrlKey || e.metaKey)) {
    // Ctrl+клик: добавить или убрать из выделения (текущий хост тоже попадает)
    const cur = hostByKey(state.selected);
    if (!state.multi.size && cur && cur.id !== h.id) state.multi.add(cur.id);
    state.multi.has(h.id) ? state.multi.delete(h.id) : state.multi.add(h.id);
    selAnchor = key;
    select(key);
    refreshMulti();
    return;
  }
  if (h && e.shiftKey) {
    // Shift+клик: диапазон от предыдущего
    const from = rowsCache.findIndex(r => r.key === (selAnchor || state.selected)), to = rowsCache.findIndex(r => r.key === key);
    if (from >= 0 && to >= 0) {
      if (!(e.ctrlKey || e.metaKey)) state.multi.clear();
      rowsCache.slice(Math.min(from, to), Math.max(from, to) + 1).forEach(r => r.kind === 'host' && state.multi.add(r.host.id));
    }
    select(key);
    refreshMulti();
    return;
  }
  if (state.multi.size) { state.multi.clear(); refreshMulti(); }
  selAnchor = key;
  select(key);
  if (row.classList.contains('folder')) toggleFolder(key.slice(2));
});
$('#tree').addEventListener('dblclick', e => {
  const h = hostByKey(e.target.closest('.row')?.dataset.key);
  if (h) connect(h);
});
$('#tree').addEventListener('keydown', e => {
  const i = rowsCache.findIndex(r => r.key === state.selected);
  const r = rowsCache[i];
  const move = d => { const n = rowsCache[Math.max(0, Math.min(rowsCache.length - 1, (i < 0 ? 0 : i + d)))]; if (n) select(n.key, true); };
  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); move(1); break;
    case 'ArrowUp': e.preventDefault(); move(-1); break;
    case 'ArrowRight': if (r?.kind === 'folder') { e.preventDefault(); r.open ? move(1) : toggleFolder(r.node.path, true); } break;
    case 'ArrowLeft':
      if (r?.kind === 'folder' && r.open) { e.preventDefault(); toggleFolder(r.node.path, false); }
      else if (r && r.depth > 1) {
        e.preventDefault();
        const parent = rowsCache.slice(0, i).reverse().find(x => x.kind === 'folder' && x.depth === r.depth - 1);
        if (parent) select(parent.key, true);
      }
      break;
    case 'Enter':
      e.preventDefault();
      if (r?.kind === 'host') connect(r.host); else if (r?.kind === 'folder') toggleFolder(r.node.path);
      break;
    case 'F2': if (r?.kind === 'host') { e.preventDefault(); openHostForm(r.host); } break;
    case 'Delete':
      if (state.multi.size) { e.preventDefault(); deleteHosts(multiHosts()); }
      else if (r?.kind === 'host') { e.preventDefault(); deleteHosts([r.host]); }
      break;
    case 'Escape': if (state.multi.size) { e.preventDefault(); e.stopPropagation(); clearMulti(); } break;
    case 'a': case 'A': case 'ф': case 'Ф':
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); rowsCache.forEach(x => x.kind === 'host' && state.multi.add(x.host.id)); refreshMulti(); }
      break;
  }
});

/* ---------------- контекстное меню ---------------- */

function showCtx(x, y, items) {
  const m = $('#ctx');
  m.innerHTML = items.map((it, i) => it === '-' ? '<hr>' :
    `<button data-i="${i}" class="${it.danger ? 'danger' : ''}${it.dim ? ' dim' : ''}"${it.title ? ` title="${esc(it.title)}"` : ''}><span class="msi">${it.icon}</span><span>${esc(it.label)}</span>${it.kbd ? `<kbd>${it.kbd}</kbd>` : ''}${it.sub ? '<span class="msi sub-arrow">chevron_right</span>' : ''}</button>`).join('');
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  m.onclick = e => { const b = e.target.closest('[data-i]'); if (!b) return; hideCtx(); items[+b.dataset.i].run(); };
}
const hideCtx = () => { $('#ctx').hidden = true; };
document.addEventListener('mousedown', e => { if (!e.target.closest('#ctx')) hideCtx(); });
window.addEventListener('blur', hideCtx);

$('#tree').addEventListener('contextmenu', e => {
  e.preventDefault();
  const row = e.target.closest('.row');
  const key = row?.dataset.key || 'root';
  const h = hostByKey(key);
  if (h && state.multi.size > 1 && state.multi.has(h.id)) { showCtx(e.clientX, e.clientY, multiItems()); return; }
  if (state.multi.size) clearMulti();
  select(key);
  let items;
  if (h) {
    items = [
      { icon: 'bolt', label: 'Подключить', kbd: 'Enter', run: () => connect(h) },
      { icon: 'folder_open', label: 'Открыть SFTP', kbd: 'Shift+Ctrl+P', run: () => openTransfer(h) },
      { icon: 'edit', label: 'Изменить', kbd: 'F2', run: () => openHostForm(h) },
      { icon: 'content_copy', label: 'Дублировать', run: () => openHostForm({ ...h, id: '', name: h.name + ' (копия)', hasPassword: false, hasKeyData: false, hasPassphrase: false }) },
      ...checkItems([h]),
      ...(h.hasPassword ? [{ icon: 'key', label: 'Копировать пароль', run: async () => {
        try { await clip.set(await API.RevealSecret(h.id, 'password')); toast('Пароль скопирован'); } catch (err) { toast(errText(err), 'error'); }
      } }] : []),
      { icon: 'extension', label: 'Плагины', sub: true, run: () => pluginMenu([h], e.clientX, e.clientY) },
      { icon: 'drive_file_move', label: 'Переместить в папку', run: () => moveHosts([h]) },
      { icon: 'key_off', label: 'Забыть ключ сервера', run: async () => {
        try { const n = await API.ForgetHostKey(h.id); toast(n ? 'Ключ сервера забыт' : 'Ключ не был сохранён'); } catch (err) { toast(errText(err), 'error'); }
      } },
      '-',
      { icon: 'delete', label: 'Удалить', kbd: 'Del', danger: true, run: () => deleteHosts([h]) },
    ];
  } else if (key.startsWith('f:')) {
    const path = key.slice(2), list = folderHosts(path);
    items = [
      { icon: 'add', label: 'Новый хост в папке', run: () => openHostForm(null, path) },
      ...checkItems(list, ` (${list.length})`),
      { icon: 'select_all', label: 'Выделить хосты папки', run: () => { list.forEach(x => state.multi.add(x.id)); toggleFolder(path, true); refreshMulti(); } },
      { icon: 'sort_by_alpha', label: 'Сортировать по имени', run: () => resetOrder(list) },
      { icon: 'unfold_more', label: 'Развернуть всё', run: () => { [...state.expanded]; state.hosts.forEach(x => { let p = ''; (x.group || '').split(SEP).filter(Boolean).forEach(s => { p = p ? p + SEP + s : s; if (p === path || p.startsWith(path + SEP)) state.expanded.add(p); }); }); ls.set('expanded', [...state.expanded]); renderTree(); } },
      '-',
      { icon: 'delete', label: `Удалить папку с хостами (${list.length})`, danger: true, run: () => deleteHosts(list, `папка ${path}`) },
    ];
  } else {
    items = [
      { icon: 'add', label: 'Новый хост', run: () => openHostForm(null) },
      { icon: 'computer', label: 'Локальный терминал', kbd: 'Ctrl+L', run: openLocal },
      ...checkItems(state.hosts),
      { icon: 'unfold_less', label: 'Свернуть все папки', run: () => { state.expanded.clear(); ls.set('expanded', []); renderTree(); } },
      { icon: 'move_to_inbox', label: 'Импорт из Termora или MobaXterm', run: () => openSettings('import') },
    ];
  }
  showCtx(e.clientX, e.clientY, items);
});

/* ---------------- выделение нескольких хостов ---------------- */

let selAnchor = '';
const multiHosts = () => state.hosts.filter(h => state.multi.has(h.id));
function refreshMulti() {
  for (const id of [...state.multi]) if (!state.hosts.some(h => h.id === id)) state.multi.delete(id);
  $$('#tree .row.host').forEach(r => r.classList.toggle('msel', state.multi.has(r.dataset.key.slice(2))));
  renderSelBar();
}
function clearMulti() { state.multi.clear(); refreshMulti(); }
function renderSelBar() {
  const n = state.multi.size;
  $('#sel-bar').hidden = n < 2;
  $('#sel-count').textContent = `Выбрано ${n}`;
}
function multiItems() {
  const list = multiHosts(), n = list.length;
  return [
    { icon: 'bolt', label: `Подключить все (${n})`, run: () => connectMany(list) },
    { icon: 'drive_file_move', label: 'Переместить в папку', run: () => moveHosts(list) },
    { icon: 'extension', label: `Плагины (${n})`, sub: true, run: () => { const r = $('#ctx').getBoundingClientRect(); pluginMenu(list, r.left, r.top); } },
    ...checkItems(list, ` (${n})`),
    { icon: 'sort_by_alpha', label: 'Сортировать по имени', run: () => resetOrder(list) },
    { icon: 'deselect', label: 'Снять выделение', kbd: 'Esc', run: clearMulti },
    '-',
    { icon: 'delete', label: `Удалить (${n})`, kbd: 'Del', danger: true, run: () => deleteHosts(list) },
  ];
}
async function connectMany(list) {
  if (list.length > 5 && !(await confirmBox(`Подключить ${list.length} хостов?`, 'Каждый откроется в своей вкладке.', `Подключить ${list.length}`))) return;
  list.forEach(h => connect(h));
}
$('#sel-connect').addEventListener('click', () => connectMany(multiHosts()));
$('#sel-move').addEventListener('click', () => moveHosts(multiHosts()));
$('#sel-check').addEventListener('click', e => { const r = e.currentTarget.getBoundingClientRect(); showCtx(r.left, r.bottom + 4, checkItems(multiHosts())); });
$('#sel-del').addEventListener('click', () => deleteHosts(multiHosts()));
$('#sel-clear').addEventListener('click', clearMulti);

async function arrange(items, msg) {
  if (!items.length) return;
  try {
    await API.ArrangeHosts(items);
    await loadHosts();
    if (msg) toast(msg, 'success', 'arrange');
  } catch (e) { toast(errText(e), 'error'); }
}
function moveHosts(list) {
  if (!list.length) return;
  $('#mv-title').textContent = list.length === 1 ? `Переместить ${list[0].name}` : `Переместить хосты: ${list.length}`;
  const inp = $('#mv-group');
  const groups = [...new Set(list.map(h => h.group || ''))];
  inp.value = groups.length === 1 ? groups[0] : '';
  const go = () => {
    const g = inp.value.split('/').map(x => x.trim()).filter(Boolean).join(SEP);
    closeModal('m-move');
    const last = Math.max(0, ...state.hosts.filter(h => (h.group || '') === g && !list.includes(h)).map(h => h.order || 0));
    arrange(list.map((h, i) => ({ id: h.id, group: g, order: last ? last + i + 1 : 0 })), g ? `Перемещено в ${g}: ${list.length}` : `Перемещено в корень: ${list.length}`);
    if (g) g.split(SEP).reduce((p, s) => { const q = p ? p + SEP + s : s; state.expanded.add(q); return q; }, '');
  };
  $('#mv-ok').onclick = go;
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
  openModal('m-move');
  setTimeout(() => inp.focus(), 50);
}
function resetOrder(list) {
  arrange(list.map(h => ({ id: h.id, group: h.group || '', order: 0 })), 'Порядок по имени');
}

/* ---------------- перетаскивание: долгое нажатие ---------------- */

let dragJustEnded = false;
(() => {
  const tree = $('#tree');
  let press = null, drag = null;
  const HOLD = 350;
  const cleanup = () => {
    $$('#tree .row.drop-before, #tree .row.drop-after, #tree .row.drop-in, #tree .row.dragging, #tree .row.press').forEach(r => r.classList.remove('drop-before', 'drop-after', 'drop-in', 'dragging', 'press'));
  };
  const cancel = () => {
    if (press) { clearTimeout(press.timer); press.row.classList.remove('press'); press = null; }
    if (drag) { drag.ghost.remove(); clearInterval(drag.scroll); clearTimeout(drag.openTimer); tree.classList.remove('drag-on'); drag = null; cleanup(); }
  };
  const start = () => {
    const h = hostByKey(press.key);
    if (!h) return;
    const list = state.multi.has(h.id) && state.multi.size > 1 ? multiHosts() : [h];
    if (!state.multi.has(h.id)) { clearMulti(); select(press.key); }
    press.row.classList.remove('press');
    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.innerHTML = `<span class="msi">${list.length > 1 ? 'stacks' : 'drag_indicator'}</span><span>${esc(list.length > 1 ? `Хостов: ${list.length}` : h.name)}</span>`;
    document.body.appendChild(ghost);
    drag = { list, ids: new Set(list.map(x => x.id)), ghost, target: null, scroll: 0, openTimer: 0, openKey: '', y: press.y };
    tree.classList.add('drag-on');
    $$('#tree .row.host').forEach(r => drag.ids.has(r.dataset.key.slice(2)) && r.classList.add('dragging'));
    drag.scroll = setInterval(() => {
      const b = tree.getBoundingClientRect();
      if (drag.y < b.top + 30) tree.scrollTop -= 12;
      else if (drag.y > b.bottom - 30) tree.scrollTop += 12;
    }, 30);
    press = null;
  };
  const hover = (x, y) => {
    drag.ghost.style.left = x + 14 + 'px';
    drag.ghost.style.top = y + 6 + 'px';
    drag.y = y;
    $$('#tree .drop-before, #tree .drop-after, #tree .drop-in').forEach(r => r.classList.remove('drop-before', 'drop-after', 'drop-in'));
    const row = document.elementFromPoint(x, y)?.closest('#tree .row');
    drag.target = null;
    if (!row) return;
    const key = row.dataset.key, b = row.getBoundingClientRect(), rel = (y - b.top) / b.height;
    if (row.classList.contains('host')) {
      if (drag.ids.has(key.slice(2))) return;
      const pos = rel < 0.5 ? 'before' : 'after';
      row.classList.add('drop-' + pos);
      drag.target = { kind: 'host', key, pos };
    } else {
      row.classList.add('drop-in');
      drag.target = { kind: 'folder', key };
      // подержать над закрытой папкой: она откроется
      if (key.startsWith('f:') && !state.expanded.has(key.slice(2)) && drag.openKey !== key) {
        clearTimeout(drag.openTimer);
        drag.openKey = key;
        drag.openTimer = setTimeout(() => { if (drag) { toggleFolder(key.slice(2), true); $$('#tree .row.host').forEach(r => drag.ids.has(r.dataset.key.slice(2)) && r.classList.add('dragging')); } }, 700);
      }
    }
    if (!row.classList.contains('folder') || row.dataset.key !== drag.openKey) { if (drag.openKey && row.dataset.key !== drag.openKey) { clearTimeout(drag.openTimer); drag.openKey = ''; } }
  };
  const drop = () => {
    const t = drag.target, list = drag.list;
    cancel();
    dragJustEnded = true;
    setTimeout(() => { dragJustEnded = false; }, 0);
    if (!t) return;
    let group, before = null, after = null;
    if (t.kind === 'folder') group = t.key === 'root' ? '' : t.key.slice(2);
    else {
      const th = hostByKey(t.key);
      group = th.group || '';
      t.pos === 'before' ? (before = th) : (after = th);
    }
    // новый порядок папки: все её хосты (без перетаскиваемых), вставка на место
    const ids = new Set(list.map(h => h.id));
    const rest = state.hosts.filter(h => (h.group || '') === group && !ids.has(h.id)).sort(byOrder);
    let at = rest.length;
    if (before) at = rest.indexOf(before);
    if (after) at = rest.indexOf(after) + 1;
    const moving = [...list].sort(byOrder);
    const ordered = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    const items = ordered.map((h, i) => ({ id: h.id, group, order: i + 1 }));
    const moved = list.some(h => (h.group || '') !== group);
    arrange(items, moved ? `Перемещено в ${group || 'корень'}: ${list.length}` : '');
  };
  tree.addEventListener('mousedown', e => {
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || state.query.trim()) return;
    const row = e.target.closest('.row.host');
    if (!row) return;
    press = { row, key: row.dataset.key, x: e.clientX, y: e.clientY };
    row.classList.add('press');
    press.timer = setTimeout(start, HOLD);
  });
  document.addEventListener('mousemove', e => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) cancel(); // это не долгое нажатие
    if (drag) { e.preventDefault(); hover(e.clientX, e.clientY); }
  });
  document.addEventListener('mouseup', () => { if (drag) drop(); else cancel(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && drag) { e.stopPropagation(); cancel(); } }, true);
  window.addEventListener('blur', cancel);
})();

/* ---------------- плагины ---------------- */

state.plugins = null;
async function loadPluginList() {
  try { state.plugins = await API.Plugins(); } catch (e) { state.plugins = { dir: '', items: [] }; }
  return state.plugins;
}
async function pluginMenu(hosts, x, y) {
  const list = await loadPluginList();
  const items = list.items.map(p => p.error
    ? { icon: 'error', label: p.name, dim: true, title: p.error, run: () => toast(`${p.name}: ${p.error}`, 'error') }
    : { icon: p.icon || 'extension', label: p.name, title: p.description, run: () => runPlugin(p, hosts) });
  if (!items.length) items.push({ icon: 'info', label: 'Плагинов нет', dim: true, run: () => openSettings('plugins') });
  items.push('-',
    { icon: 'folder_open', label: 'Папка плагинов', run: () => API.OpenPluginsDir().catch(e => toast(errText(e), 'error')) },
    { icon: 'settings', label: 'Управление плагинами', run: () => openSettings('plugins') });
  showCtx(x, y, items);
}

async function runPlugin(p, hosts) {
  hosts = hosts.filter(h => h && h.id);
  if (!hosts.length) return;
  if (p.single && hosts.length > 1) { toast(`${p.name} запускается только на одном хосте`, 'error'); return; }
  let params = {};
  if (p.params?.length) {
    params = await pluginParams(p, hosts);
    if (!params) return;
  } else if (p.confirm && !(await confirmBox(p.name, p.confirm, 'Запустить'))) return;
  else if (!p.confirm && hosts.length > 5 && !(await confirmBox(`${p.name}: ${hosts.length} хостов?`, 'Для каждого хоста откроется своя вкладка.', 'Запустить'))) return;
  hosts.forEach(h => {
    const s = newTerminal(h, 'plugin');
    s.plugin = p;
    s.params = params;
    s.title = `${p.name} · ${h.name}`;
    s.icon = p.icon || 'extension';
    state.sessions.push(s);
    activate(s);
    startSession(s, h, '');
  });
}

/* Окно параметров: поля из plugin.json, последние значения запоминаются. */
function pluginParams(p, hosts) {
  return new Promise(resolve => {
    const saved = ls.get('plug:' + p.id, {});
    $('#pl-title').textContent = p.name;
    $('#pl-desc').textContent = p.description || '';
    $('#pl-hosts').textContent = hosts.length === 1 ? `Хост: ${hosts[0].name}` : `Хостов: ${hosts.length}. Каждый в своей вкладке.`;
    $('#pl-fields').innerHTML = p.params.map(pp => {
      const v = saved[pp.id] ?? pp.default ?? '';
      const id = 'plp-' + pp.id;
      const hint = pp.hint ? `<span class="hint">${esc(pp.hint)}</span>` : '';
      if (pp.type === 'bool') return `<label class="row-toggle plug-bool"><span>${esc(pp.label)}${hint}</span><input type="checkbox" class="switch" data-p="${esc(pp.id)}" ${v === true || v === 'true' || v === '1' ? 'checked' : ''}></label>`;
      if (pp.type === 'select') return `<div class="field"><div class="tf sel"><select class="tf-input" id="${id}" data-p="${esc(pp.id)}">${pp.options.map(o => `<option ${o === String(v) ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select><label for="${id}">${esc(pp.label)}</label><span class="msi tf-select-icon">expand_more</span></div>${hint}</div>`;
      const type = pp.type === 'number' ? 'number' : pp.type === 'password' ? 'password' : 'text';
      const val = pp.type === 'password' ? '' : v;
      return `<div class="field"><div class="tf"><input class="tf-input mono" type="${type}" id="${id}" data-p="${esc(pp.id)}" placeholder=" " value="${esc(String(val))}" spellcheck="false" ${pp.required ? 'required' : ''}><label for="${id}">${esc(pp.label)}${pp.required ? ' *' : ''}</label></div>${hint}</div>`;
    }).join('');
    if (p.confirm) $('#pl-fields').insertAdjacentHTML('beforeend', `<p class="t2 plug-warn"><span class="msi">warning</span>${esc(p.confirm)}</p>`);
    const m = $('#m-plug');
    const done = v => { m.removeEventListener('closed', onClose); $('#f-plug').onsubmit = null; resolve(v); };
    const onClose = () => done(null);
    m.addEventListener('closed', onClose);
    $('#f-plug').onsubmit = ev => {
      ev.preventDefault();
      const out = {}, keep = {};
      $$('#pl-fields [data-p]').forEach(el => {
        const pp = p.params.find(x => x.id === el.dataset.p);
        out[pp.id] = el.type === 'checkbox' ? String(el.checked) : el.value.trim();
        if (pp.type !== 'password') keep[pp.id] = out[pp.id]; // пароли не запоминаем
      });
      ls.set('plug:' + p.id, keep);
      closeModal('m-plug');
      done(out);
    };
    openModal('m-plug');
  });
}

async function renderPlugins() {
  const box = $('#plug-list');
  if (!box) return;
  const list = await loadPluginList();
  box.innerHTML = list.items.length ? list.items.map(p => `
    <div class="plug-row${p.error ? ' bad' : ''}">
      <span class="msi plug-ic">${esc(p.error ? 'error' : p.icon || 'extension')}</span>
      <div class="plug-txt">
        <div class="plug-name">${esc(p.name)}${p.version ? `<span class="plug-ver">${esc(p.version)}</span>` : ''}${p.builtin ? '<span class="plug-tag">пример</span>' : ''}</div>
        <div class="hint">${esc(p.error || p.description || '')}</div>
        <div class="hint mono">${esc(p.id)}${p.author ? ' · ' + esc(p.author) : ''}${p.params?.length ? ` · параметров: ${p.params.length}` : ''}</div>
      </div>
    </div>`).join('') : '<div class="hint" style="padding:12px 16px">Папка плагинов пуста. Нажмите «Восстановить примеры».</div>';
}
$('#plug-open').addEventListener('click', () => API.OpenPluginsDir().catch(e => toast(errText(e), 'error')));
$('#plug-reload').addEventListener('click', async () => { await renderPlugins(); toast(`Плагинов: ${state.plugins.items.length}`, 'success', 'plug'); });
$('#plug-restore').addEventListener('click', async () => {
  try { const n = await API.RestorePlugins(); await renderPlugins(); toast(`Примеры восстановлены: ${n}`); } catch (e) { toast(errText(e), 'error'); }
});

async function deleteHosts(list, what) {
  if (!list.length) return;
  const one = list.length === 1 ? list[0] : null;
  const title = one ? 'Удалить хост?' : `Удалить ${list.length} хостов?`;
  const text = one ? `Хост ${one.name} (${one.user}@${one.address}) пропадёт вместе с сохранённым паролем.`
    : `${what ? 'Будет удалена ' + what + '. ' : ''}${list.slice(0, 5).map(h => h.name).join(', ')}${list.length > 5 ? ` и ещё ${list.length - 5}` : ''}. Отменить нельзя.`;
  if (!(await confirmBox(title, text, one ? 'Удалить' : `Удалить ${list.length}`))) return;
  try { const n = await API.DeleteHosts(list.map(h => h.id)); toast(`Удалено: ${n}`); state.multi.clear(); loadHosts(); } catch (e) { toast(errText(e), 'error'); }
}

/* ---------------- поиск ---------------- */

$('#search').addEventListener('input', e => { state.query = e.target.value; $('#search-clear').hidden = !state.query; renderTree(); });
$('#search').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'Enter') {
    e.preventDefault();
    const first = rowsCache.find(r => r.kind === 'host');
    if (first) { select(first.key, true); $('#tree').focus(); if (e.key === 'Enter' && state.query) connect(first.host); }
  }
  if (e.key === 'Escape') { e.target.value = ''; e.target.dispatchEvent(new Event('input')); $('#tree').focus(); }
});
$('#search-clear').addEventListener('click', () => { const s = $('#search'); s.value = ''; s.dispatchEvent(new Event('input')); s.focus(); });
function focusSearch() { setSidebar(true); $('#search').focus(); $('#search').select(); }
$('#btn-find').addEventListener('click', focusSearch);

/* ---------------- панель: скрыть / ширина ---------------- */

function setSidebar(show) {
  $('.app').classList.toggle('sb-hidden', !show);
  $('#btn-sidebar .msi').textContent = show ? 'left_panel_close' : 'left_panel_open';
  ls.set('sidebar', show);
  setTimeout(() => fitSession(activeSession()), 220);
}
$('#btn-sidebar').addEventListener('click', () => setSidebar($('.app').classList.contains('sb-hidden')));

function setSidebarWidth(w) {
  w = Math.max(200, Math.min(560, w));
  document.documentElement.style.setProperty('--sb-w', w + 'px');
  return w;
}
$('#sb-resize').addEventListener('mousedown', e => {
  e.preventDefault();
  const app = $('.app');
  app.classList.add('resizing');
  let w;
  const move = ev => { w = setSidebarWidth(ev.clientX / ((state.settings?.ui.scale || 100) / 100)); fitSession(activeSession()); };
  const up = () => { app.classList.remove('resizing'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); if (w) ls.set('sbw', w); };
  addEventListener('mousemove', move);
  addEventListener('mouseup', up);
});

/* ---------------- окно ---------------- */

$('#w-min').addEventListener('click', () => RT?.WindowMinimise());
$('#w-max').addEventListener('click', () => RT?.WindowToggleMaximise());
$('#w-close').addEventListener('click', async () => {
  const open = state.sessions.filter(s => !s.closed).length;
  if (open && state.settings.behavior.confirmQuit &&
      !(await confirmBox('Выйти из Amethyst SSH?', `Открыто сессий: ${open}. Они будут закрыты.`, 'Выйти'))) return;
  RT?.Quit();
});
$('#titlebar').addEventListener('dblclick', e => { if (!e.target.closest('button, .tb-tab')) RT?.WindowToggleMaximise(); });

function openSettings(sec) {
  hideCtx();
  renderHistCount();
  geoInfo();
  geoHint();
  renderPlugins();
  refreshSecurity();
  renderFonts();
  syncSettingsForm();
  openModal('m-settings', false);
  if (typeof sec === 'string') $(`.set-tab[data-sec="${sec}"]`)?.click(); else updatePreview();
}
$('#btn-settings').addEventListener('click', openSettings);
document.addEventListener('click', e => { if (e.target.closest('[data-act="add"]')) openHostForm(null); });

/* ---------------- быстрое подключение ---------------- */

/* Палитра Ctrl+T: быстрые действия, открытые вкладки и хосты, как в Termora. */
let quickItems = [], quickSel = 0;
const QC_RE = /^(?:([\w.-]+)@)?([\w.-]+\.[\w.-]+|[\da-f:]+:[\da-f:]+)(?::(\d{1,5}))?$/i;

function quickActions(q) {
  const cur = activeSession();
  const sftpHost = cur && cur.kind === 'ssh' && cur.host.id ? cur.host : hostByKey(state.selected);
  const acts = [
    { icon: 'add_box', label: 'Добавить новый хост', run: () => openHostForm(null) },
    { icon: 'computer', label: 'Локальный терминал', kbd: 'Ctrl+L', run: openLocal },
  ];
  if (sftpHost) acts.push({ icon: 'folder_open', label: `SFTP: ${sftpHost.name}`, kbd: 'Shift+Ctrl+P', run: () => openTransfer(state.hosts.find(x => x.id === sftpHost.id) || sftpHost) });
  const m = QC_RE.exec(q.trim());
  if (m) {
    const user = m[1] || state.settings.conn.defaultUser, host = m[2], port = +(m[3] || state.settings.conn.defaultPort);
    const known = state.hosts.find(h => h.address === host && h.user === user && h.port === port);
    acts.unshift(known
      ? { icon: 'bolt', label: `Подключиться к ${known.name}`, run: () => connect(known) }
      : { icon: 'bolt', label: `Быстрое подключение к ${user}@${host}:${port}`, run: () => openHostForm({ id: '', name: host, address: host, user, port, group: '', auth: 'password', keyPath: '', note: '' }) });
  } else {
    acts.push({ icon: 'search', label: 'Быстрое подключение', hint: 'введите user@адрес:порт', run: () => { $('#q-input').value = ''; $('#q-input').placeholder = 'user@адрес:порт'; $('#q-input').focus(); } , keep: true });
  }
  acts.push(
    { icon: 'network_check', label: 'Быстрая проверка всех, порт', run: () => checkHosts(state.hosts, false) },
    { icon: 'login', label: 'Полная проверка всех, вход по SSH', run: () => checkHosts(state.hosts, true) },
    { icon: 'settings', label: 'Настройки', run: () => openSettings() },
  );
  if (!q || m) return acts;
  const ql = q.toLowerCase();
  return acts.filter(a => a.label.toLowerCase().includes(ql));
}

function renderQuick() {
  const q = $('#q-input').value.trim();
  const ql = q.toLowerCase();
  const recent = (a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || collator.compare(a.name, b.name);
  // хосты по тексту
  let hosts = state.hosts
    .filter(h => !ql || [h.name, h.address, h.user, h.group, h.note].some(v => String(v || '').toLowerCase().includes(ql)))
    .sort(recent).slice(0, 50);
  const via = {};
  // по тексту не нашли — ищем через DNS (домен -> IP, IP -> домены хостов)
  if (ql && !hosts.length) {
    const d = dnsReady(ql);
    if (d) { hosts = d.ids.map(id => state.hosts.find(h => h.id === id)).filter(Boolean); d.ids.forEach(id => { if (d.via) via[id] = d.via; }); }
    else dnsLookup(ql, x => { if ($('#q-input').value.trim().toLowerCase() === x) renderQuick(); });
  }
  const found = ql && hosts.length;        // нашли сервер
  const sections = [];
  // нашли сервер — быстрые действия не показываем (их видно без запроса)
  const acts = found ? [] : quickActions(q);
  if (acts.length) sections.push(['Быстрые действия', acts.map(a => ({ ...a, kind: 'act' }))]);
  const tabs = state.sessions.filter(s => !ql || s.title.toLowerCase().includes(ql) || s.subtitle.toLowerCase().includes(ql));
  if (tabs.length) sections.push(['Открытые вкладки', tabs.map(s => ({ kind: 'tab', icon: s.icon, label: s.title, sub: s.subtitle, led: s.closed ? 'led-off' : 'led-on', host: s.kind === 'ssh' ? s.host : null, run: () => activate(s) }))]);
  if (hosts.length) sections.push(['Хосты', hosts.map(h => ({ kind: 'host', host: h, label: h.name, sub: via[h.id] ? 'по IP ' + via[h.id] : h.user, run: () => connect(h) }))]);

  quickItems = sections.flatMap(([, items]) => items);
  quickSel = Math.min(quickSel, Math.max(0, quickItems.length - 1));
  let i = 0;
  const empty = ql && dnsPending(ql) ? 'Ищу по DNS...' : 'Ничего не нашлось';
  $('#q-list').innerHTML = quickItems.length ? sections.map(([title, items]) => `<div class="q-sec">${title}</div>` + items.map(it => {
    const idx = i++;
    const icon = it.host ? hostIcon(it.host) : `<span class="msi ic">${it.icon}</span>`;
    const tail = it.kind === 'host' ? groupTag(it.host) + ledFor(it.host.id)
      : it.led ? `<span class="led ${it.led}"></span>` : it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : it.hint ? `<span class="sub">${esc(it.hint)}</span>` : '';
    return `<div class="row q-row${idx === quickSel ? ' sel' : ''}" data-i="${idx}">${icon}<span class="nm">${esc(it.label)}</span>${it.sub ? `<span class="sub">${esc(it.sub)}</span>` : ''}${tail}</div>`;
  }).join('')).join('') : `<div class="tree-empty">${empty}</div>`;
  $(`#q-list .row[data-i="${quickSel}"]`)?.scrollIntoView({ block: 'nearest' });
}
function runQuick(i) {
  const it = quickItems[i];
  if (!it) return;
  if (!it.keep) closeModal('m-quick');
  it.run();
  if (it.keep) { quickSel = 0; renderQuick(); }
}
function openQuick() { $('#q-input').value = ''; $('#q-input').placeholder = 'Поиск чего-либо'; quickSel = 0; renderQuick(); openModal('m-quick'); }
$('#btn-quick').addEventListener('click', openQuick);
$('#btn-local').addEventListener('click', () => openLocal());
$('#btn-sftp').addEventListener('click', () => openSftpForCurrent());
$('#q-input').addEventListener('input', () => { quickSel = 0; renderQuick(); });
$('#q-input').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { e.preventDefault(); quickSel = Math.min(quickItems.length - 1, quickSel + 1); renderQuick(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); quickSel = Math.max(0, quickSel - 1); renderQuick(); }
  if (e.key === 'Enter') { e.preventDefault(); runQuick(quickSel); }
});
$('#q-list').addEventListener('click', e => {
  const row = e.target.closest('[data-i]');
  if (row) runQuick(+row.dataset.i);
});
$('#q-list').addEventListener('mousemove', e => {
  const row = e.target.closest('[data-i]');
  if (row && +row.dataset.i !== quickSel) { quickSel = +row.dataset.i; $$('#q-list .row').forEach(x => x.classList.toggle('sel', x === row)); }
});

/* ---------------- горячие клавиши (как в Termora) ---------------- */

const HOTKEYS = [
  ['Shift + Ctrl + C', 'Копировать из терминала'],
  ['Shift + Ctrl + V', 'Вставить в терминал'],
  ['Shift + Ctrl + A', 'Выделить всё в терминале'],
  ['Ctrl + F', 'Поиск в терминале'],
  ['Ctrl + W', 'Закрыть вкладку'],
  ['Ctrl + +', 'Увеличить терминал'],
  ['Ctrl + -', 'Уменьшить терминал'],
  ['Ctrl + 0', 'Сбросить масштаб терминала'],
  ['Ctrl + L', 'Открыть локальный терминал'],
  ['Ctrl + T', 'Поиск везде, быстрое подключение'],
  ['Ctrl + N', 'Открыть новое окно'],
  ['Shift + Ctrl + R', 'Переподключиться'],
  ['Shift + Ctrl + L', 'Очистить экран терминала'],
  ['Shift + Ctrl + P', 'Открыть Transfer (SFTP) для хоста'],
  ['Ctrl + 1 .. 9', 'Переключиться на вкладку 1..9'],
  ['Ctrl + Tab', 'Следующая вкладка'],
  ['Ctrl + B', 'Скрыть или показать хосты'],
];

const inTerm = el => !!el?.closest?.('.xterm');
const inField = el => !inTerm(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '');

window.addEventListener('keydown', e => {
  if (!e.ctrlKey || e.altKey || e.metaKey) return;
  if ($('.modal-overlay.active') && !(e.code === 'KeyT' && !e.shiftKey)) return;
  const cur = activeSession();
  const s = cur?.term ? cur : null; // действия терминала только для терминальных вкладок
  const run = fn => { e.preventDefault(); e.stopPropagation(); fn(); };

  if (e.shiftKey) {
    if (inField(e.target)) return;   // в полях ввода Shift+Ctrl работает как обычно
    switch (e.code) {
      case 'KeyC': if (s) run(() => { const t = s.term.getSelection(); if (t) clip.set(t); }); break;
      case 'KeyV': if (s) run(() => clip.get().then(t => t && s.term.paste(t))); break;
      case 'KeyA': if (s) run(() => s.term.selectAll()); break;
      case 'KeyR': if (s) run(() => reconnect(s)); break;
      case 'KeyL': if (s) run(() => s.term.clear()); break;
      case 'KeyP': run(openSftpForCurrent); break;
    }
    return;
  }
  switch (e.code) {
    case 'KeyF': run(() => (s ? openFind(s) : focusSearch())); break;
    case 'KeyW': if (cur) run(() => closeSession(cur)); break;
    case 'Equal': case 'NumpadAdd': if (s) run(() => zoom(s, +1)); break;
    case 'Minus': case 'NumpadSubtract': if (s) run(() => zoom(s, -1)); break;
    case 'Digit0': case 'Numpad0': if (s) run(() => zoom(s, 0)); break;
    case 'KeyL': run(openLocal); break;
    case 'KeyT': run(() => { if ($('#m-quick').classList.contains('active')) closeModal('m-quick'); else { $$('.modal-overlay.active').forEach(m => m.classList.remove('active')); openQuick(); } }); break;
    case 'KeyN': run(() => API.NewWindow().catch(err => toast(errText(err), 'error'))); break;
    case 'KeyB': run(() => setSidebar($('.app').classList.contains('sb-hidden'))); break;
    case 'Tab': if (state.sessions.length > 1) run(() => {
      const i = state.sessions.indexOf(cur);
      activate(state.sessions[(i + 1) % state.sessions.length]);
    }); break;
    default: {
      const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      if (m && state.sessions[+m[1] - 1]) run(() => activate(state.sessions[+m[1] - 1]));
    }
  }
}, true);

function renderHotkeys() {
  const keys = c => c.split(' + ').map(k => `<kbd>${esc(k)}</kbd>`).join('');
  $('#hotkeys').innerHTML = HOTKEYS.map(([c, d]) => `<div class="kv"><span>${esc(d)}</span><span class="keys">${keys(c)}</span></div>`).join('');
}

/* ---------------- проверка доступности ---------------- */

const isDead = st => st && !st.checking && !st.ok && !st.reach;   // сервер не ответил
const isWarn = st => st && !st.checking && !st.ok && st.reach;     // ответил, но вход не удался

async function checkHosts(list, full = false) {
  if (state.checking || !list.length) return;
  const ids = list.map(h => h.id);
  try { await API.CheckHosts(ids, full); } catch (e) { toast(errText(e), 'error'); return; }
  state.checking = true;
  state.checkFull = full;
  ids.forEach(id => { state.status[id] = { checking: true }; });
  renderTree();
}
/* Пункты меню для двух режимов проверки. */
const checkItems = (list, suffix = '') => [
  { icon: 'network_check', label: `Быстрая проверка, порт${suffix}`, run: () => checkHosts(list, false) },
  { icon: 'login', label: `Полная проверка, вход по SSH${suffix}`, run: () => checkHosts(list, true) },
];
$('#btn-check').addEventListener('click', e => {
  const list = state.query ? rowsCache.filter(r => r.kind === 'host').map(r => r.host) : state.hosts;
  const r = e.currentTarget.getBoundingClientRect();
  showCtx(r.left - 180, r.bottom + 6, checkItems(list, state.query ? ` (${list.length})` : ''));
});

let checkRenderTimer = 0;
function onCheckResult(r) {
  state.status[r.id] = { ok: r.ok, reach: r.reach, ms: r.ms, reason: r.reason };
  if (r.os) { const h = state.hosts.find(x => x.id === r.id); if (h) { h.os = r.os; h.osName = r.osName; } }
  clearTimeout(checkRenderTimer);
  checkRenderTimer = setTimeout(renderTree, 80); // сотня результатов, одна перерисовка
}
function onCheckDone() {
  state.checking = false;
  renderTree();
  const vals = Object.values(state.status);
  const down = vals.filter(isDead).length, warn = vals.filter(isWarn).length;
  const parts = [];
  if (down) parts.push(`недоступно ${down}`);
  if (warn) parts.push(`вход не удался ${warn}`);
  toast(parts.length ? `Проверка закончена: ${parts.join(', ')}` : 'Все хосты на связи', down ? 'error' : 'success');
}
function onHostOS(id, os, name) {
  const h = state.hosts.find(x => x.id === id);
  if (!h) return;
  h.os = os; h.osName = name;
  renderTree();
}

// неверный пароль, логин или ключ (не путать с «пароль не сохранён»)
const isBadLogin = st => isWarn(st) && /неверный/.test(st.reason || '');
$('#btn-del-dead').addEventListener('click', e => {
  const dead = state.hosts.filter(h => isDead(state.status[h.id]));
  const bad = state.hosts.filter(h => isBadLogin(state.status[h.id]));
  const items = [];
  if (dead.length) items.push({ icon: 'cloud_off', label: `Удалить недоступные (${dead.length})`, danger: true,
    run: () => deleteHosts(dead, 'недоступные хосты (они могли быть просто выключены)') });
  if (bad.length) items.push({ icon: 'key_off', label: `Удалить с неверным паролем (${bad.length})`, danger: true,
    run: () => deleteHosts(bad, 'хосты, на которые не удалось войти с сохранённым паролем или ключом') });
  const r = e.currentTarget.getBoundingClientRect();
  showCtx(r.left, r.top - 8 - 40 * items.length, items);
});


/* ---------------- форма сервера ---------------- */

function setAuthMode(mode) {
  $$('input[name=auth]').forEach(r => { r.checked = r.value === mode; });
  $('#auth-password').style.display = mode === 'password' ? 'flex' : 'none';
  $('#auth-key').style.display = mode === 'key' ? 'flex' : 'none';
}
$$('input[name=auth]').forEach(r => r.addEventListener('change', () => setAuthMode(r.value)));

function openHostForm(h, folder) {
  state.editing = h;
  $('#m-host-title').textContent = h ? (h.id ? 'Изменить хост' : 'Новый хост') : 'Новый хост';
  $('#h-address').value = h?.address || '';
  $('#h-port').value = h?.port || '';
  $('#h-port').placeholder = state.settings.conn.defaultPort;
  $('#h-user').value = h ? h.user : state.settings.conn.defaultUser;
  $('#h-name').value = h && h.name !== h.address ? h.name : '';
  const selF = state.selected?.startsWith('f:') ? state.selected.slice(2) : '';
  $('#h-group').value = h ? h.group : (folder ?? selF);
  $('#h-password').value = '';
  $$('#m-host [data-eye]').forEach(b => { document.getElementById(b.dataset.eye).type = 'password'; $('.msi', b).textContent = 'visibility'; });
  $('#h-password').placeholder = h?.hasPassword ? 'Сохранён' : ' ';
  $('#h-password-hint').textContent = h?.hasPassword ? 'Оставьте пустым, чтобы не менять' : 'Можно оставить пустым, тогда спросим при подключении';
  $('#h-keypath').value = h?.keyPath || '';
  $('#h-keydata').value = '';
  $('#h-keydata-hint').textContent = h?.hasKeyData ? 'Ключ уже сохранён. Вставьте новый, чтобы заменить.' : '';
  $('#h-passphrase').value = '';
  $('#h-passphrase').placeholder = h?.hasPassphrase ? 'Сохранён' : ' ';
  $('#h-note').value = h?.note || '';
  setAuthMode(h?.auth || 'password');
  hostFormStart = hostFormSnap();
  openModal('m-host');
}
/* «Заполнено» = хоть одно поле отличается от того, что было при открытии */
let hostFormStart = '';
const hostFormSnap = () => $$('#m-host input, #m-host textarea, #m-host select').map(x => x.type === 'checkbox' || x.type === 'radio' ? x.checked : x.value).join('\u0001');
const hostFormDirty = () => $('#m-host').classList.contains('active') && hostFormSnap() !== hostFormStart;

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-eye]');
  if (!b) return;
  const inp = document.getElementById(b.dataset.eye);
  const field = b.dataset.eye === 'h-passphrase' ? 'passphrase' : 'password';
  const isHostField = b.dataset.eye === 'h-password' || b.dataset.eye === 'h-passphrase';
  const has = field === 'password' ? state.editing?.hasPassword : state.editing?.hasPassphrase;
  if (isHostField && inp.type === 'password' && !inp.value && has && state.editing?.id) {
    try { inp.value = await API.RevealSecret(state.editing.id, field); } catch (err) { toast(errText(err), 'error'); return; }
  }
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  $('.msi', b).textContent = show ? 'visibility_off' : 'visibility';
});

$('#btn-pick-key').addEventListener('click', async () => {
  try { const p = await API.PickKeyFile(); if (p) $('#h-keypath').value = p; } catch (e) { toast(errText(e), 'error'); }
});

$('#f-host').addEventListener('submit', async e => {
  e.preventDefault();
  const andConnect = e.submitter?.value === 'connect';
  const auth = $('input[name=auth]:checked').value;
  const input = {
    id: state.editing?.id || '',
    name: $('#h-name').value,
    group: $('#h-group').value,
    address: $('#h-address').value,
    port: parseInt($('#h-port').value, 10) || state.settings.conn.defaultPort,
    user: $('#h-user').value,
    auth,
    keyPath: $('#h-keypath').value,
    note: $('#h-note').value,
    password: auth === 'password' ? $('#h-password').value : '',
    keyData: auth === 'key' ? $('#h-keydata').value : '',
    passphrase: auth === 'key' ? $('#h-passphrase').value : '',
  };
  if (auth === 'key' && !input.keyPath.trim() && !input.keyData.trim() && !(state.editing?.id && state.editing?.hasKeyData)) {
    toast('Укажите файл ключа или вставьте ключ', 'error');
    return;
  }
  try {
    const saved = await API.SaveHost(input);
    closeModal('m-host');
    toast(state.editing?.id ? 'Сохранено' : 'Хост добавлен');
    if (saved.group) saved.group.split(SEP).reduce((p, x) => { const q = p ? p + SEP + x : x; state.expanded.add(q); return q; }, '');
    ls.set('expanded', [...state.expanded]);
    select('h:' + saved.id);
    await loadHosts();
    if (andConnect) connect(saved);
  } catch (err) { toast(errText(err), 'error'); }
});

/* ---------------- терминал ---------------- */

const activeSession = () => state.sessions.find(s => s.key === state.active);
const b64ToBytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const clip = {
  get: () => (RT?.ClipboardGetText ? RT.ClipboardGetText() : navigator.clipboard.readText()),
  set: t => (RT?.ClipboardSetText ? RT.ClipboardSetText(t) : navigator.clipboard.writeText(t)),
};

function fitSession(s) {
  if (!s || !s.fit || s.card.hidden) return;
  try { s.fit.fit(); } catch (e) {}
}

function renderSessTabs() {
  const counts = {};
  $('#sess-tabs').innerHTML = state.sessions.map(s => {
    const ck = s.kind + ':' + s.hostId;
    counts[ck] = (counts[ck] || 0) + 1;
    const label = s.title + (counts[ck] > 1 ? ` (${counts[ck]})` : '');
    return `<div class="tb-tab${s.key === state.active ? ' active' : ''}${s.closed ? (s.endOk ? ' done' : ' closed') : ''}" data-k="${s.key}" title="${esc(s.subtitle)}">
      ${s.kind === 'ssh' && state.settings?.ui.flags && state.geo[s.hostId] ? `<img class="flag" src="${flagSrc(state.geo[s.hostId])}" alt="">` : `<span class="msi">${s.icon}</span>`}<span class="lbl">${esc(label)}</span><span class="led${s.closed ? (s.endOk ? '' : ' led-off') : ' led-on'}"></span><span class="x" data-x title="Закрыть (Ctrl+W)"><span class="msi">close</span></span></div>`;
  }).join('');
  $('#term-empty').hidden = state.sessions.length > 0;
  renderStats();
}

$('#sess-tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-k]');
  if (!b) return;
  const s = state.sessions.find(x => x.key === b.dataset.k);
  if (!s) return;
  if (e.target.closest('[data-x]')) closeSession(s);
  else activate(s);
});
$('#sess-tabs').addEventListener('auxclick', e => {
  const b = e.target.closest('[data-k]');
  if (e.button === 1 && b) { const s = state.sessions.find(x => x.key === b.dataset.k); if (s) closeSession(s); }
});

function activate(s) {
  state.active = s.key;
  state.sessions.forEach(x => { x.card.hidden = x !== s; });
  renderSessTabs();
  requestAnimationFrame(() => { if (s.mon) renderMon(s); fitSession(s); s.term?.focus(); s.onShow?.(); });
  if (sidePane === 'sftp') renderSideSftp();
}

async function closeSession(s, force) {
  if (!force && !s.closed && s.sid && state.settings.behavior.confirmClose) {
    if (!(await confirmBox('Закрыть вкладку?', `Сессия ${s.title} ещё активна.`, 'Закрыть'))) return;
  }
  if (!s.closed && s.sid) API.Disconnect(s.sid);
  s.closed = true;
  s.term?.dispose();
  s.onClose?.();
  s.card.remove();
  const i = state.sessions.indexOf(s);
  state.sessions.splice(i, 1);
  if (state.active === s.key) {
    const next = state.sessions[i] || state.sessions[i - 1];
    if (next) activate(next); else { state.active = null; renderSessTabs(); }
  } else renderSessTabs();
}

function newTerminal(h, kind = 'ssh') {
  const card = document.createElement('div');
  card.className = 'term-pane';
  card.innerHTML = '<div class="term-host"></div>' + (kind === 'ssh' ? '<div class="mon" hidden></div>' : '');
  $('#term-stage').appendChild(card);

  const term = new Terminal({ ...termOptions(), allowProposedApi: true });
  card.style.background = term.options.theme.background;
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const search = new SearchAddon.SearchAddon();
  term.loadAddon(search);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((ev, uri) => { if (RT?.BrowserOpenURL) RT.BrowserOpenURL(uri); }));
  term.open($('.term-host', card));

  const s = {
    key: 'k' + Math.random().toString(36).slice(2), sid: '', hostId: h.id,
    title: h.name,
    subtitle: kind === 'local' ? 'Локальный терминал' : `${h.user}@${h.address}:${h.port}`,
    icon: { ssh: 'terminal', local: 'computer', plugin: 'extension' }[kind],
    kind, host: h, term, fit, search, card, closed: false, connecting: false, zoom: 0, mon: null,
  };

  // выделение сразу копируется, правая кнопка вставляет
  term.onSelectionChange(() => { if (!state.settings.term.copyOnSelect) return; const t = term.getSelection(); if (t) clip.set(t); });
  term.onBell(() => {
    if (state.settings.term.bell !== 'visual') return;
    card.classList.remove('bell'); void card.offsetWidth; card.classList.add('bell');
  });
  card.addEventListener('contextmenu', ev => { ev.preventDefault(); if (state.settings.term.rightClick === 'paste') clip.get().then(t => t && term.paste(t)); });

  term.attachCustomKeyEventHandler(ev => suggKey(s, ev));
  term.onData(d => { if (s.sid && !s.closed) { if (s.kind !== 'plugin') trackInput(s, d); API.Write(s.sid, d).catch(() => {}); } });
  let ghostRaf = 0;
  const ghostLater = () => { cancelAnimationFrame(ghostRaf); ghostRaf = requestAnimationFrame(() => updateGhost(s)); };
  term.onWriteParsed(ghostLater);
  term.onCursorMove(ghostLater);
  term.onScroll(ghostLater);
  term.onBlur?.(() => closeSugg(s));
  term.onResize(({ cols, rows }) => { if (s.sid && !s.closed) API.Resize(s.sid, cols, rows).catch(() => {}); });
  new ResizeObserver(() => { if (!card.hidden) fitSession(s); }).observe($('.term-host', card));
  return s;
}

function openTab(h, kind) {
  const s = newTerminal(h, kind);
  state.sessions.push(s);
  activate(s);
  startSession(s, h, '');
  return s;
}
const LOCAL = { id: '', name: 'Локальный терминал', user: '', address: '', port: 0 };
function openLocal() { openTab(LOCAL, 'local'); }
function openSftpForCurrent() {
  const s = activeSession();
  const h = s && s.kind === 'ssh' ? s.host : hostByKey(state.selected);
  openTransfer(h ? state.hosts.find(x => x.id === h.id) || h : null);
}

function connect(h) {
  const s = newTerminal(h);
  state.sessions.push(s);
  activate(s);
  startSession(s, h, '');
}

async function startSession(s, h, typed) {
  $('.term-notice', s.card)?.remove();
  s.closed = false;
  s.endOk = false;
  s.connecting = true;
  renderSessTabs();
  fitSession(s);
  if (s.kind === 'ssh') s.term.write(`\x1b[2mПодключение к ${h.user}@${h.address}:${h.port}\x1b[0m\r\n`);
  if (s.kind === 'plugin') s.term.write(`\x1b[2mПлагин ${s.plugin.name} на ${h.user}@${h.address}:${h.port}\x1b[0m\r\n`);
  try {
    const { cols, rows } = s.term;
    const sid = await (s.kind === 'local' ? API.OpenLocal(cols, rows)
      : s.kind === 'plugin' ? API.RunPlugin({ pluginId: s.plugin.id, hostId: h.id, params: s.params, cols, rows, password: typed })
      : API.Connect({ hostId: h.id, cols, rows, password: typed }));
    s.sid = sid;
    s.connecting = false;
    (pendingData[sid] || []).forEach(b => s.term.write(b));
    delete pendingData[sid];
    if (pendingData['closed:' + sid]) { onClosed(sid, pendingData['closed:' + sid]); delete pendingData['closed:' + sid]; }
    s.term.focus();
    if (s.kind === 'ssh') loadHosts(); // обновить время последнего подключения
  } catch (e) {
    s.connecting = false;
    const msg = errText(e);
    if (msg.includes('NEED_PASSWORD') || msg.includes('NEED_PASSPHRASE')) {
      askPassword(h, msg.includes('NEED_PASSPHRASE')).then(pw => {
        if (pw === TIMED_OUT) {
          // пароль так и не ввели: вкладка закрывается сама
          toast(`${h.name}: пароль не введён, вкладка закрыта`, 'error');
          if (s.card.isConnected) closeSession(s, true);
          return;
        }
        if (pw === null) { s.term.write('\x1b[1;31mПароль не введён\x1b[0m\r\n'); markClosed(s, h, 'пароль не введён'); return; }
        startSession(s, h, pw);
      });
      return;
    }
    s.term.write(`\x1b[31mОшибка: ${msg}\x1b[0m\r\n`);
    markClosed(s, h, msg);
  }
}

function reconnect(s) {
  if (!s.closed && s.sid) API.Disconnect(s.sid);
  s.closed = true;
  s.sid = '';
  const h = state.hosts.find(x => x.id === s.host.id) || s.host;
  s.term.write('\r\n');
  startSession(s, h, '');
}

function zoom(s, d) {
  const base = state.settings.term.fontSize;
  s.zoom = d === 0 ? 0 : Math.max(8 - base, Math.min(32 - base, s.zoom + d));
  applyTermTo(s);
  toast(`Масштаб терминала: ${base + s.zoom} px`, 'success', 'zoom');
}

function findOpts() {
  return { decorations: {
    matchBackground: cssColor('color-mix(in srgb, var(--primary) 25%, var(--bg))'),
    activeMatchBackground: cssColor('color-mix(in srgb, var(--primary) 60%, var(--bg))'),
    matchOverviewRuler: cssColor('var(--muted)'),
    activeMatchColorOverviewRuler: cssColor('var(--primary)'),
  } };
}
function openFind(s) {
  let bar = $('.term-find', s.card);
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'term-find';
    bar.innerHTML = `<span class="msi">search</span><input placeholder="Найти в терминале" spellcheck="false"><span class="cnt"></span>
      <button class="tb-btn sm" data-f="prev" title="Предыдущее (Shift+Enter)"><span class="msi">keyboard_arrow_up</span></button>
      <button class="tb-btn sm" data-f="next" title="Следующее (Enter)"><span class="msi">keyboard_arrow_down</span></button>
      <button class="tb-btn sm" data-f="close" title="Закрыть (Esc)"><span class="msi">close</span></button>`;
    s.card.appendChild(bar);
    const inp = $('input', bar);
    const go = back => { if (inp.value) back ? s.search.findPrevious(inp.value, findOpts()) : s.search.findNext(inp.value, findOpts()); };
    const close = () => { s.search.clearDecorations(); bar.remove(); s.term.focus(); };
    s.search.onDidChangeResults(({ resultIndex, resultCount }) => {
      $('.cnt', bar).textContent = !inp.value ? '' : resultCount ? `${resultIndex + 1} из ${resultCount}` : 'нет';
    });
    inp.addEventListener('input', () => { if (inp.value) s.search.findNext(inp.value, { ...findOpts(), incremental: true }); else { s.search.clearDecorations(); $('.cnt', bar).textContent = ''; } });
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
    bar.addEventListener('click', e => {
      const b = e.target.closest('[data-f]');
      if (b) ({ prev: () => go(true), next: () => go(false), close })[b.dataset.f]();
    });
  }
  const inp = $('input', bar);
  const sel = s.term.getSelection();
  if (sel && !sel.includes('\n')) { inp.value = sel; inp.dispatchEvent(new Event('input')); }
  inp.focus();
  inp.select();
}

function markClosed(s, h, reason) {
  s.closed = true;
  s.sid = '';
  s.side = null; // SFTP жил на этом соединении
  if (sidePane === 'sftp' && state.active === s.key) renderSideSftp();
  renderSessTabs();
  if (!s.card.isConnected) return;
  const n = document.createElement('div');
  const ok = s.kind === 'plugin' && reason === 'готово';
  s.endOk = ok;
  renderSessTabs();
  n.className = 'term-notice' + (ok ? ' ok' : ' bad');
  n.innerHTML = `<span class="msi">${ok ? 'check_circle' : 'link_off'}</span><span class="t2"></span><button class="btn btn-sm btn-primary"><span class="msi">refresh</span><span>Переподключить</span></button>`;
  if (s.kind === 'local') n.querySelector('span:last-child').textContent = 'Открыть заново';
  if (s.kind === 'plugin') n.querySelector('span:last-child').textContent = 'Запустить снова';
  n.querySelector('.t2').textContent = ok ? 'Плагин выполнен' : (s.kind === 'plugin' ? 'Плагин: ' : s.kind === 'local' ? 'Терминал закрыт: ' : 'Отключено: ') + reason;
  n.querySelector('button').onclick = () => reconnect(s);
  s.card.appendChild(n);
}

function onData(sid, b64) {
  const s = state.sessions.find(x => x.sid === sid);
  const bytes = b64ToBytes(b64);
  if (s) s.term.write(bytes);
  else (pendingData[sid] ||= []).push(bytes);
}

function onClosed(sid, reason) {
  const s = state.sessions.find(x => x.sid === sid);
  if (!s) { pendingData['closed:' + sid] = reason; return; }
  if (s.closed) return;
  const okEnd = s.kind === 'plugin' && reason === 'готово';
  s.term.write(okEnd ? `\r\n\x1b[32mГотово\x1b[0m\r\n` : `\r\n\x1b[1;31m${s.kind === 'plugin' ? 'Плагин завершился' : 'Отключено от сервера'}: ${reason}\x1b[0m\r\n`);
  markClosed(s, state.hosts.find(x => x.id === s.hostId) || { id: s.hostId }, reason);
}

/* ---------------- Transfer: файловый менеджер, как в Termora ---------------- */

const fmtSize = n => {
  if (n == null) return '';
  const u = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(n < 10 ? 2 : 1) : n) + ' ' + u[i];
};
const pad2 = n => String(n).padStart(2, '0');
const fmtDate = ts => { if (!ts) return ''; const d = new Date(ts * 1000); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const extOf = name => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : i === 0 ? name.slice(1).toLowerCase() : ''; };
const EXT_ICON = [
  [/^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst)$/, 'folder_zip'], [/^(png|jpe?g|gif|webp|svg|bmp|ico)$/, 'image'],
  [/^(mp4|mkv|avi|mov|webm)$/, 'movie'], [/^(mp3|wav|flac|ogg|m4a)$/, 'music_note'], [/^pdf$/, 'picture_as_pdf'],
  [/^(go|js|ts|py|sh|rs|c|cpp|h|java|php|rb|lua|json|ya?ml|toml|html|css|sql)$/, 'code'],
  [/^(txt|md|log|conf|cfg|ini|env|csv|bashrc|profile|bash_history)$/, 'article'], [/^(exe|msi|bat|cmd|ps1|deb|rpm|apk)$/, 'apps'],
];
function fileIcon(e) {
  if (e.Drive) return 'hard_drive';
  if (e.dir) return e.link ? 'folder_special' : 'folder';
  if (e.link) return 'link';
  const ext = extOf(e.name);
  return (EXT_ICON.find(([re]) => re.test(ext)) || [, 'draft'])[1];
}
const fileType = e => e.dir ? (e.drive ? 'Диск' : 'Папка') : e.link ? 'Ссылка' : (extOf(e.name) || 'Файл');

let fm = null; // единственная вкладка Transfer

function openTransfer(host) {
  if (!fm) createTransfer();
  if (state.active !== fm.s.key) activate(fm.s);
  if (host) {
    const side = fm.panes[1];
    const tab = side.tabs.find(t => t.hostId === host.id && !t.dead);
    if (tab) { side.active = side.tabs.indexOf(tab); renderPane(side); }
    else openPaneTab(side, host);
  }
}

function createTransfer() {
  const card = document.createElement('div');
  card.className = 'term-pane fm-pane-wrap';
  card.innerHTML = `<div class="fm">
      <div class="fm-panes">
        <div class="fm-pane" data-side="0"></div>
        <div class="fm-split fm-split-v" data-split="v"></div>
        <div class="fm-pane" data-side="1"></div>
      </div>
      <div class="fm-split fm-split-h" data-split="h"></div>
      <div class="fm-queue">
        <div class="fm-qhead">
          <div class="fm-qcols"><span>Название</span><span>Статус</span><span>Прогресс</span><span>Размер</span><span>Путь источника</span><span>Путь назначения</span></div>
          <button class="tb-btn sm" data-q="clear" title="Убрать завершённые"><span class="msi">clear_all</span></button>
        </div>
        <div class="fm-qbody"></div>
      </div>
    </div>`;
  $('#term-stage').appendChild(card);
  const s = {
    key: 'files', sid: '', hostId: '', kind: 'files', title: 'Transfer', subtitle: 'Передача файлов', icon: 'folder_open',
    host: { id: '' }, card, closed: false,
    onClose: () => { fm.panes.forEach(p => p.tabs.forEach(t => t.fs && !t.fs.local && API.FSClose(t.fs.id))); fm = null; },
    onShow: () => {},
  };
  fm = { s, panes: [0, 1].map(i => ({ el: $(`.fm-pane[data-side="${i}"]`, card), side: i, tabs: [], active: 0 })) };
  state.sessions.push(s);
  openPaneTab(fm.panes[0], null); // слева всегда локальный диск
  renderPane(fm.panes[1]);
  bindTransfer(card);
  renderQueue();
}

const curTab = pane => pane.tabs[pane.active];
const otherPane = pane => fm.panes[1 - pane.side];

async function openPaneTab(pane, host, password = '') {
  let tab = host ? pane.tabs.find(t => t.hostId === host.id && t.dead) : null;
  if (!tab) {
    tab = { hostId: host?.id || '', title: host ? host.name : 'Локально', fs: null, path: '', list: null, sel: new Set(), anchor: -1,
      back: [], fwd: [], sortCol: 'name', sortDir: 1, showHidden: false, loading: true, error: '', dead: false, editPath: false };
    pane.tabs.push(tab);
  }
  tab.loading = true; tab.error = ''; tab.dead = false;
  pane.active = pane.tabs.indexOf(tab);
  renderPane(pane);
  try {
    tab.fs = host ? await API.FSOpen(host.id, password) : await API.FSLocal();
    await navigate(pane, tab, tab.path || tab.fs.home, true);
  } catch (e) {
    const msg = errText(e);
    if (msg.includes('NEED_PASSWORD') || msg.includes('NEED_PASSPHRASE')) {
      const pw = await askPassword(host, msg.includes('NEED_PASSPHRASE'));
      if (pw !== null && pw !== TIMED_OUT) return openPaneTab(pane, state.hosts.find(x => x.id === host.id) || host, pw);
      tab.error = 'пароль не введён';
    } else tab.error = msg;
    tab.loading = false; tab.dead = true;
    renderPane(pane);
  }
}

async function navigate(pane, tab, path, noHistory) {
  tab.loading = true;
  renderPaneStatus(pane);
  try {
    const list = await API.FSList(tab.fs.id, path);
    if (!noHistory && tab.list && tab.list.path !== list.path) { tab.back.push(tab.list.path); tab.fwd = []; }
    tab.list = list; tab.path = list.path; tab.sel.clear(); tab.anchor = -1; tab.error = '';
  } catch (e) {
    toast(errText(e), 'error');
    if (!tab.list) tab.error = errText(e);
  }
  tab.loading = false;
  renderPane(pane);
}

function visibleEntries(tab) {
  if (!tab.list) return [];
  const col = tab.sortCol, dir = tab.sortDir;
  const key = { name: e => e.name, type: e => fileType(e), size: e => e.size, mtime: e => e.mtime, mode: e => e.mode, owner: e => e.owner }[col];
  const list = tab.list.entries.filter(e => tab.showHidden || !e.hidden);
  list.forEach(e => { if (tab.fs?.local && /^[A-Z]:\\$/.test(e.path)) e.drive = true; });
  return list.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    const x = key(a), y = key(b);
    return (typeof x === 'number' ? x - y : collator.compare(String(x), String(y))) * dir;
  });
}

function renderPane(pane) {
  const tab = curTab(pane);
  const remote = tab && tab.fs && !tab.fs.local;
  const tabs = pane.tabs.map((t, i) => `<div class="fm-tab${i === pane.active ? ' active' : ''}" data-ti="${i}">
      <span class="led ${t.dead ? 'led-off' : t.loading && !t.list ? '' : 'led-on'}"></span><span class="lbl">${esc(t.title)}</span>
      ${pane.side === 0 && i === 0 ? '' : '<span class="x" data-tx title="Закрыть"><span class="msi">close</span></span>'}</div>`).join('');
  let body;
  if (!tab) {
    body = `<div class="fm-empty"><span class="msi">dns</span><div>Выберите сервер</div><button class="btn btn-sm btn-primary" data-fm="add"><span class="msi">add</span><span>Открыть сервер</span></button></div>`;
  } else if (tab.error && !tab.list) {
    body = `<div class="fm-empty"><span class="msi" style="color:var(--neg)">error</span><div>${esc(tab.error)}</div>${tab.hostId ? '<button class="btn btn-sm btn-primary" data-fm="reconnect"><span class="msi">refresh</span><span>Подключиться заново</span></button>' : ''}</div>`;
  } else if (!tab.list) {
    body = `<div class="fm-empty"><span class="msi spin">progress_activity</span><div>Подключение к ${esc(tab.title)}</div></div>`;
  } else {
    const cols = [['name', 'Имя файла'], ['type', 'Тип'], ['size', 'Размер'], ['mtime', 'Изменён']].concat(remote ? [['mode', 'Права'], ['owner', 'Владелец']] : []);
    const head = cols.map(([k, l]) => `<div class="c c-${k}" data-sort="${k}">${l}${tab.sortCol === k ? `<span class="msi">${tab.sortDir > 0 ? 'arrow_drop_up' : 'arrow_drop_down'}</span>` : ''}</div>`).join('');
    const ents = visibleEntries(tab);
    const up = tab.list.hasUp ? `<div class="fm-row up" data-up="1" data-drop="dir"><div class="c c-name"><span class="msi fi">folder</span>..</div></div>` : '';
    const rows = ents.map((e, i) => `<div class="fm-row${tab.sel.has(e.path) ? ' sel' : ''}${e.hidden ? ' hid' : ''}" data-i="${i}" draggable="true"${e.dir ? ' data-drop="dir"' : ''}>
        <div class="c c-name"><span class="msi fi${e.dir ? ' dir' : ''}">${fileIcon(e)}</span><span class="n">${esc(e.name)}</span></div>
        <div class="c c-type">${esc(fileType(e))}</div><div class="c c-size">${e.dir ? '' : fmtSize(e.size)}</div><div class="c c-mtime">${fmtDate(e.mtime)}</div>
        ${remote ? `<div class="c c-mode mono">${esc(e.mode)}</div><div class="c c-owner">${esc(e.owner)}</div>` : ''}</div>`).join('');
    body = `<div class="fm-grid${remote ? ' remote' : ''}"><div class="fm-head">${head}</div><div class="fm-body" tabindex="0">${up}${rows}${!ents.length ? '<div class="fm-none">Папка пуста</div>' : ''}</div></div>`;
  }
  const crumbs = tab?.list ? tab.list.crumbs.map((c, i) => `${i ? '<span class="msi sep">chevron_right</span>' : ''}<span class="crumb" data-path="${esc(c.path)}">${esc(c.name)}</span>`).join('') : '';
  const bar = tab ? `<div class="fm-bar">
      <button class="tb-btn" data-fm="back" title="Назад"${tab.back.length ? '' : ' disabled'}><span class="msi">arrow_back</span></button>
      <button class="tb-btn" data-fm="home" title="Домашняя папка"><span class="msi">home</span></button>
      <button class="tb-btn" data-fm="fwd" title="Вперёд"${tab.fwd.length ? '' : ' disabled'}><span class="msi">arrow_forward</span></button>
      <div class="fm-path" data-fm="edit" title="Нажмите, чтобы ввести путь">${tab.editPath
        ? `<input class="fm-path-in" value="${esc(tab.path)}" spellcheck="false">`
        : `<span class="msi">${remote ? 'dns' : 'computer'}</span>${crumbs}`}</div>
      <button class="tb-btn" data-fm="up" title="Наверх"${tab.list?.hasUp ? '' : ' disabled'}><span class="msi">arrow_upward</span></button>
      <button class="tb-btn${tab.showHidden ? ' on' : ''}" data-fm="hidden" title="Скрытые файлы"><span class="msi">${tab.showHidden ? 'visibility' : 'visibility_off'}</span></button>
      <button class="tb-btn" data-fm="mkdir" title="Новая папка (F7)"><span class="msi">create_new_folder</span></button>
      <button class="tb-btn${tab.loading ? ' busy' : ''}" data-fm="refresh" title="Обновить"><span class="msi">refresh</span></button>
    </div>` : '';
  pane.el.innerHTML = `<div class="fm-tabs">${tabs}<button class="tb-btn sm" data-fm="add" title="Открыть сервер в этой панели"><span class="msi">add</span></button></div>${bar}<div class="fm-table">${body}</div><div class="fm-status"></div>`;
  renderPaneStatus(pane);
  const pathBox = $('.fm-path', pane.el);
  if (pathBox) pathBox.scrollLeft = pathBox.scrollWidth; // видно конец пути
  const inp = $('.fm-path-in', pane.el);
  if (inp) { inp.focus(); inp.select(); }
}

function renderPaneStatus(pane) {
  const tab = curTab(pane), st = $('.fm-status', pane.el);
  if (!st) return;
  if (!tab?.list) { st.textContent = ''; return; }
  const ents = visibleEntries(tab);
  const sel = ents.filter(e => tab.sel.has(e.path));
  const size = sel.reduce((a, e) => a + (e.dir ? 0 : e.size), 0);
  st.textContent = `Элементов: ${ents.length}` + (sel.length ? `, выбрано ${sel.length}${size ? ', ' + fmtSize(size) : ''}` : '') + (tab.loading ? ', загрузка' : '');
  $('[data-fm="refresh"]', pane.el)?.classList.toggle('busy', tab.loading);
}

function paneOf(el) { const p = el.closest('.fm-pane'); return p ? fm.panes[+p.dataset.side] : null; }
const selectedEntries = tab => visibleEntries(tab).filter(e => tab.sel.has(e.path));

/* Передать выбранное на другую сторону (в открытую там папку). */
function sendTo(pane, entries, dstPane = otherPane(pane), dstDir) {
  const src = curTab(pane), dst = curTab(dstPane);
  if (!entries.length) return;
  if (!dst?.list || !dst.fs) { toast('Откройте папку на другой стороне', 'error'); return; }
  if (src.fs.id === dst.fs.id && !dstDir) { toast('Это та же папка', 'error'); return; }
  if (dst.fs.local && !dst.list.path) { toast('Выберите папку на диске', 'error'); return; }
  API.FSTransfer(src.fs.id, entries.map(e => e.path), dst.fs.id, dstDir || dst.list.path).catch(e => toast(errText(e), 'error'));
}

async function fmMkdir(pane) {
  const tab = curTab(pane);
  if (!tab?.list) return;
  const name = await promptBox('Новая папка', 'Имя папки', '');
  if (!name) return;
  try { await API.FSMkdir(tab.fs.id, tab.list.path, name); await navigate(pane, tab, tab.list.path, true); } catch (e) { toast(errText(e), 'error'); }
}
async function fmRename(pane, e) {
  const tab = curTab(pane);
  const name = await promptBox('Переименовать', 'Новое имя', e.name);
  if (!name || name === e.name) return;
  try { await API.FSRename(tab.fs.id, e.path, name); await navigate(pane, tab, tab.list.path, true); } catch (err) { toast(errText(err), 'error'); }
}
async function fmDelete(pane, ents) {
  const tab = curTab(pane);
  if (!ents.length) return;
  const what = ents.length === 1 ? ents[0].name : `${ents.length} элементов`;
  if (!(await confirmBox('Удалить?', `${what} будет удалено${tab.fs.local ? ' с диска' : ' с сервера'} без корзины.`, 'Удалить'))) return;
  try { await API.FSDelete(tab.fs.id, ents.map(e => e.path)); await navigate(pane, tab, tab.list.path, true); } catch (err) { toast(errText(err), 'error'); }
}

function openEntry(pane, e) {
  const tab = curTab(pane);
  if (e.dir) navigate(pane, tab, e.path);
  else sendTo(pane, [e]); // двойной клик по файлу передаёт его на другую сторону
}

function bindTransfer(card) {
  // клики по панелям
  card.addEventListener('click', ev => {
    const pane = paneOf(ev.target);
    if (!pane) return;
    const tab = curTab(pane);
    const tabEl = ev.target.closest('.fm-tab');
    if (tabEl) {
      const i = +tabEl.dataset.ti;
      if (ev.target.closest('[data-tx]')) {
        const t = pane.tabs[i];
        if (t.fs && !t.fs.local) API.FSClose(t.fs.id);
        pane.tabs.splice(i, 1);
        pane.active = Math.max(0, Math.min(pane.active, pane.tabs.length - 1));
      } else pane.active = i;
      renderPane(pane);
      return;
    }
    const crumb = ev.target.closest('.crumb');
    if (crumb && tab) { ev.stopPropagation(); navigate(pane, tab, crumb.dataset.path); return; }
    const act = ev.target.closest('[data-fm]')?.dataset.fm;
    if (act) {
      if (act === 'edit') { if (!tab.editPath && !ev.target.closest('.crumb')) { tab.editPath = true; renderPane(pane); } return; }
      ({
        add: () => pickHost(h => openPaneTab(pane, h)),
        reconnect: () => openPaneTab(pane, state.hosts.find(h => h.id === tab.hostId) || { id: tab.hostId, name: tab.title }),
        back: () => { if (tab.back.length) { tab.fwd.push(tab.list.path); navigate(pane, tab, tab.back.pop(), true); } },
        fwd: () => { if (tab.fwd.length) { tab.back.push(tab.list.path); navigate(pane, tab, tab.fwd.pop(), true); } },
        home: () => navigate(pane, tab, tab.fs.home),
        up: () => tab.list?.hasUp && navigate(pane, tab, tab.list.parent),
        hidden: () => { tab.showHidden = !tab.showHidden; renderPane(pane); },
        mkdir: () => fmMkdir(pane),
        refresh: () => navigate(pane, tab, tab.list.path, true),
      })[act]?.();
      return;
    }
    const sortEl = ev.target.closest('[data-sort]');
    if (sortEl) { const k = sortEl.dataset.sort; tab.sortDir = tab.sortCol === k ? -tab.sortDir : 1; tab.sortCol = k; renderPane(pane); return; }
    const row = ev.target.closest('.fm-row[data-i]');
    const ents = tab ? visibleEntries(tab) : [];
    if (row) {
      const i = +row.dataset.i, e = ents[i];
      if (ev.shiftKey && tab.anchor >= 0) {
        if (!ev.ctrlKey) tab.sel.clear();
        const [a, b] = [Math.min(tab.anchor, i), Math.max(tab.anchor, i)];
        for (let k = a; k <= b; k++) tab.sel.add(ents[k].path);
      } else if (ev.ctrlKey) { tab.sel.has(e.path) ? tab.sel.delete(e.path) : tab.sel.add(e.path); tab.anchor = i; }
      else { tab.sel.clear(); tab.sel.add(e.path); tab.anchor = i; }
      $$('.fm-row[data-i]', pane.el).forEach(r => r.classList.toggle('sel', tab.sel.has(ents[+r.dataset.i].path)));
      renderPaneStatus(pane);
      $('.fm-body', pane.el)?.focus();
    } else if (ev.target.closest('.fm-body') && !ev.target.closest('.fm-row')) {
      tab.sel.clear(); renderPane(pane); $('.fm-body', pane.el)?.focus();
    }
  });
  card.addEventListener('dblclick', ev => {
    const pane = paneOf(ev.target);
    if (!pane) return;
    const tab = curTab(pane);
    if (ev.target.closest('.fm-row.up')) { navigate(pane, tab, tab.list.parent); return; }
    const row = ev.target.closest('.fm-row[data-i]');
    if (row) openEntry(pane, visibleEntries(tab)[+row.dataset.i]);
  });
  // ввод пути
  card.addEventListener('keydown', ev => {
    const inp = ev.target.closest('.fm-path-in');
    if (inp) {
      const pane = paneOf(inp), tab = curTab(pane);
      if (ev.key === 'Enter') { tab.editPath = false; navigate(pane, tab, inp.value.trim() || tab.path); }
      if (ev.key === 'Escape') { ev.stopPropagation(); tab.editPath = false; renderPane(pane); }
      return;
    }
    const body = ev.target.closest('.fm-body');
    if (!body) return;
    const pane = paneOf(body), tab = curTab(pane), ents = visibleEntries(tab);
    const sel = selectedEntries(tab);
    const move = d => {
      const i = Math.max(0, Math.min(ents.length - 1, (tab.anchor < 0 ? -1 : tab.anchor) + d));
      if (!ents[i]) return;
      tab.sel.clear(); tab.sel.add(ents[i].path); tab.anchor = i;
      $$('.fm-row[data-i]', pane.el).forEach(r => r.classList.toggle('sel', +r.dataset.i === i));
      $(`.fm-row[data-i="${i}"]`, pane.el)?.scrollIntoView({ block: 'nearest' });
      renderPaneStatus(pane);
    };
    const keys = {
      ArrowDown: () => move(1), ArrowUp: () => move(-1),
      Enter: () => sel[0] && openEntry(pane, sel[0]),
      Backspace: () => tab.list.hasUp && navigate(pane, tab, tab.list.parent),
      Delete: () => fmDelete(pane, sel),
      F2: () => sel[0] && fmRename(pane, sel[0]),
      F5: () => sendTo(pane, sel),
      F7: () => fmMkdir(pane),
      Tab: () => { const o = $('.fm-body', otherPane(pane).el); o?.focus(); },
    };
    if (ev.ctrlKey && ev.code === 'KeyA') { ev.preventDefault(); ents.forEach(e => tab.sel.add(e.path)); renderPane(pane); $('.fm-body', pane.el)?.focus(); return; }
    if (keys[ev.key] && !ev.ctrlKey) { ev.preventDefault(); keys[ev.key](); }
  });
  card.addEventListener('focusout', ev => {
    const inp = ev.target.closest?.('.fm-path-in');
    if (inp) { const pane = paneOf(inp), tab = curTab(pane); if (tab?.editPath) { tab.editPath = false; setTimeout(() => renderPane(pane), 0); } }
  });
  // контекстное меню файлов
  card.addEventListener('contextmenu', ev => {
    const pane = paneOf(ev.target);
    if (!pane || !ev.target.closest('.fm-body')) return;
    ev.preventDefault();
    const tab = curTab(pane), ents = visibleEntries(tab);
    const row = ev.target.closest('.fm-row[data-i]');
    if (row && !tab.sel.has(ents[+row.dataset.i].path)) { tab.sel.clear(); tab.sel.add(ents[+row.dataset.i].path); tab.anchor = +row.dataset.i; renderPane(pane); }
    const sel = selectedEntries(tab);
    const other = curTab(otherPane(pane));
    const verb = tab.fs.local && other?.fs && !other.fs.local ? 'Загрузить на сервер' : !tab.fs.local && other?.fs?.local ? 'Скачать' : 'Передать на другую сторону';
    const items = [];
    if (sel.length) {
      if (sel.length === 1 && sel[0].dir) items.push({ icon: 'folder_open', label: 'Открыть', kbd: 'Enter', run: () => navigate(pane, tab, sel[0].path) });
      if (sel.length === 1 && !sel[0].dir && tab.fs.local) items.push({ icon: 'open_in_new', label: 'Открыть в Windows', run: () => API.FSOpenLocal(sel[0].path) });
      items.push({ icon: tab.fs.local ? 'upload' : 'download', label: `${verb}${sel.length > 1 ? ` (${sel.length})` : ''}`, kbd: 'F5', run: () => sendTo(pane, sel) });
      if (sel.length === 1) items.push({ icon: 'edit', label: 'Переименовать', kbd: 'F2', run: () => fmRename(pane, sel[0]) });
      items.push({ icon: 'content_copy', label: 'Копировать путь', run: () => { clip.set(sel.map(e => e.path).join('\n')); toast('Путь скопирован'); } });
      items.push('-');
    }
    items.push({ icon: 'create_new_folder', label: 'Новая папка', kbd: 'F7', run: () => fmMkdir(pane) });
    items.push({ icon: 'refresh', label: 'Обновить', run: () => navigate(pane, tab, tab.list.path, true) });
    if (sel.length) items.push('-', { icon: 'delete', label: `Удалить${sel.length > 1 ? ` (${sel.length})` : ''}`, kbd: 'Del', danger: true, run: () => fmDelete(pane, sel) });
    showCtx(ev.clientX, ev.clientY, items);
  });
  // перетаскивание строк между панелями и в папки
  let drag = null;
  card.addEventListener('dragstart', ev => {
    const row = ev.target.closest('.fm-row[data-i]');
    if (!row) return;
    const pane = paneOf(row), tab = curTab(pane), ents = visibleEntries(tab), e = ents[+row.dataset.i];
    if (!tab.sel.has(e.path)) { tab.sel.clear(); tab.sel.add(e.path); }
    drag = { pane, ents: selectedEntries(tab) };
    ev.dataTransfer.effectAllowed = 'copy';
    ev.dataTransfer.setData('text/plain', drag.ents.map(x => x.path).join('\n'));
  });
  card.addEventListener('dragend', () => { drag = null; $$('.drop-hl', card).forEach(x => x.classList.remove('drop-hl')); });
  card.addEventListener('dragover', ev => {
    if (!drag) return;
    const pane = paneOf(ev.target);
    if (!pane || !curTab(pane)?.list) return;
    const target = ev.target.closest('[data-drop="dir"]') || ev.target.closest('.fm-body');
    if (!target) return;
    if (pane === drag.pane && !ev.target.closest('[data-drop="dir"]')) return;
    ev.preventDefault();
    $$('.drop-hl', card).forEach(x => x !== target && x.classList.remove('drop-hl'));
    target.classList.add('drop-hl');
  });
  card.addEventListener('drop', ev => {
    if (!drag) return;
    ev.preventDefault();
    const pane = paneOf(ev.target), tab = curTab(pane);
    const dirRow = ev.target.closest('[data-drop="dir"]');
    let dir = tab.list.path;
    if (dirRow) dir = dirRow.dataset.up ? tab.list.parent : visibleEntries(tab)[+dirRow.dataset.i].path;
    const ents = drag.ents.filter(e => e.path !== dir);
    if (pane === drag.pane && dir === tab.list.path) return;
    sendTo(drag.pane, ents, pane, dir);
    drag = null;
    $$('.drop-hl', card).forEach(x => x.classList.remove('drop-hl'));
  });
  // ширина панелей и высота очереди
  card.addEventListener('mousedown', ev => {
    const sp = ev.target.closest('[data-split]');
    if (!sp) return;
    ev.preventDefault();
    const box = $('.fm', card).getBoundingClientRect(), panes = $('.fm-panes', card);
    const move = e => {
      if (sp.dataset.split === 'v') panes.style.gridTemplateColumns = `${Math.max(20, Math.min(80, (e.clientX - box.left) / box.width * 100))}% 6px 1fr`;
      else $('.fm', card).style.gridTemplateRows = `1fr 6px ${Math.max(80, Math.min(box.height - 200, box.bottom - e.clientY))}px`;
    };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });
  // очередь
  $('.fm-queue', card).addEventListener('click', ev => {
    if (ev.target.closest('[data-q="clear"]')) {
      const ids = [...state.xfers.values()].filter(x => !['wait', 'run'].includes(x.status)).map(x => x.id);
      ids.forEach(id => state.xfers.delete(id));
      API.FSForget(ids);
      renderQueue();
    }
  });
  $('.fm-queue', card).addEventListener('contextmenu', ev => {
    const row = ev.target.closest('[data-x]');
    if (!row) return;
    ev.preventDefault();
    const x = state.xfers.get(row.dataset.x);
    const items = [];
    if (['wait', 'run'].includes(x.status)) items.push({ icon: 'cancel', label: 'Отменить', danger: true, run: () => API.FSCancel(x.id) });
    else items.push({ icon: 'close', label: 'Убрать из списка', run: () => { state.xfers.delete(x.id); API.FSForget([x.id]); renderQueue(); } });
    items.push({ icon: 'clear_all', label: 'Убрать завершённые', run: () => $('[data-q="clear"]', card).click() });
    showCtx(ev.clientX, ev.clientY, items);
  });
}

const XFER_STATUS = { wait: 'Ожидание', run: 'Передача', done: 'Готово', error: 'Ошибка', cancel: 'Отменено' };
let queueTimer = 0;
function onXfer(x) {
  const prev = state.xfers.get(x.id);
  x.at = Date.now();
  state.xfers.set(x.id, x);
  clearTimeout(queueTimer);
  queueTimer = setTimeout(() => { renderQueue(); renderSideXfers(); }, 60);
  if (x.status === 'done' && prev?.status !== 'done') {
    // обновить папку назначения, если она открыта
    fm?.panes.forEach(p => { const t = curTab(p); if (t?.list && (x.dst.startsWith(t.list.path))) navigate(p, t, t.list.path, true); });
    const s = sideSess();
    if (s?.side?.list && x.dst.startsWith(s.side.path)) sideNav(s, s.side.path);
  }
  if (x.status === 'done' && !x.up && prev?.status !== 'done' && !fm) toast(`Скачано: ${x.name}`);
}
function renderQueue() {
  if (!fm) return;
  const list = [...state.xfers.values()].reverse();
  $('.fm-qbody', fm.s.card).innerHTML = list.length ? list.map(x => {
    const pct = x.total ? Math.floor(x.done / x.total * 100) : x.status === 'done' ? 100 : 0;
    const st = XFER_STATUS[x.status] + (x.status === 'run' && x.speed ? `, ${fmtSize(x.speed)}/с` : '') + (x.msg && x.status === 'error' ? `: ${x.msg}` : '');
    return `<div class="fm-qrow ${x.status}" data-x="${x.id}">
      <span class="c"><span class="msi">${x.up ? 'upload' : 'download'}</span>${esc(x.name)}</span>
      <span class="c st" title="${esc(st)}">${esc(st)}</span>
      <span class="c"><span class="bar"><i style="width:${pct}%"></i></span><span class="pct">${pct}%</span></span>
      <span class="c">${fmtSize(x.total)}</span>
      <span class="c path" title="${esc(x.src)}">${esc(x.src)}</span>
      <span class="c path" title="${esc(x.dst)}">${esc(x.dst)}</span></div>`;
  }).join('') : '<div class="fm-none">Перетащите файлы между панелями или нажмите F5, чтобы передать выбранное</div>';
}

function onFsClosed(id) {
  if (!fm) return;
  fm.panes.forEach(p => p.tabs.forEach(t => {
    if (t.fs?.id === id) { t.dead = true; t.list = null; t.error = 'Соединение потеряно'; renderPane(p); }
  }));
}

/* Файлы из проводника Windows: бросили на панель сервера, значит загрузить туда. */
function onExplorerDrop(x, y, paths) {
  if (!paths?.length) return;
  const el = document.elementFromPoint(x, y);
  if (el?.closest('#sb-sftp')) { // в боковую панель: загрузить в открытую папку
    const s = sideSess();
    if (s?.side?.fs) sideUpload(s, paths);
    return;
  }
  if (!fm || state.active !== fm.s.key) return;
  const pane = el && paneOf(el);
  if (!pane) return;
  const tab = curTab(pane);
  if (!tab?.list) return;
  if (tab.fs.local) { toast('Перетащите файлы на панель сервера', 'error'); return; }
  const dirRow = el.closest('[data-drop="dir"]');
  const dir = dirRow ? (dirRow.dataset.up ? tab.list.parent : visibleEntries(tab)[+dirRow.dataset.i].path) : tab.list.path;
  API.FSTransfer('local', paths, tab.fs.id, dir).catch(e => toast(errText(e), 'error'));
}

/* Выбор сервера для панели: поиск по списку хостов. */
function pickHost(cb) {
  const m = $('#m-pick');
  const render = () => {
    const q = $('#pk-input').value.trim().toLowerCase();
    const list = state.hosts.filter(h => !q || [h.name, h.address, h.user, h.group].some(v => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || collator.compare(a.name, b.name)).slice(0, 60);
    $('#pk-list').innerHTML = list.map((h, i) => `<div class="row q-row${i === 0 ? ' sel' : ''}" data-id="${h.id}">${hostIcon(h)}<span class="nm">${esc(h.name)}</span><span class="sub">${esc(h.user)}</span>${groupTag(h)}</div>`).join('') || '<div class="tree-empty">Ничего не нашлось</div>';
  };
  const pick = id => { const h = state.hosts.find(x => x.id === id); if (h) { closeModal('m-pick'); cb(h); } };
  $('#pk-input').value = '';
  $('#pk-input').oninput = render;
  $('#pk-input').onkeydown = e => {
    const rows = $$('#pk-list .row'); let i = rows.findIndex(r => r.classList.contains('sel'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); i = Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))); rows.forEach((r, k) => r.classList.toggle('sel', k === i)); rows[i]?.scrollIntoView({ block: 'nearest' }); }
    if (e.key === 'Enter' && rows[i]) { e.preventDefault(); pick(rows[i].dataset.id); }
  };
  $('#pk-list').onclick = e => { const r = e.target.closest('[data-id]'); if (r) pick(r.dataset.id); };
  render();
  openModal('m-pick');
}

/* Простое окно ввода текста (имя папки, переименование). */
function promptBox(title, label, value, type = 'text') {
  return new Promise(resolve => {
    const m = $('#m-prompt');
    $('#pr-title').textContent = title;
    $('#pr-label').textContent = label;
    $('#pr-input').value = value;
    $('#pr-input').type = type;
    const done = v => { m.removeEventListener('closed', onClose); $('#f-prompt').onsubmit = null; closeModal('m-prompt'); resolve(v); };
    const onClose = () => done(null);
    m.addEventListener('closed', onClose);
    $('#f-prompt').onsubmit = e => { e.preventDefault(); done($('#pr-input').value.trim()); };
    openModal('m-prompt');
    setTimeout(() => { const i = $('#pr-input'); i.focus(); if (type === 'text') { const dot = value.lastIndexOf('.'); i.setSelectionRange(0, dot > 0 ? dot : value.length); } }, 70);
  });
}

/* ---------------- мониторинг сервера под терминалом ---------------- */

const MON_LEN = 60; // точек в мини-графике: 2 минуты по 2 секунды
const fmtUptime = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d} д ${h} ч` : h ? `${h} ч ${m} мин` : `${m} мин`; };
const fmtRate = b => { // коротко: 862 Б/с, 308 КБ/с, 2.0 МБ/с
  const u = ['Б', 'КБ', 'МБ', 'ГБ']; let i = 0;
  while (b >= 1000 && i < u.length - 1) { b /= 1024; i++; }
  return (i && b < 10 ? b.toFixed(1) : Math.round(b)) + ' ' + u[i] + '/с';
};
const fmtGB = b => (b / 1073741824).toFixed(b < 10 * 1073741824 ? 1 : 0);

/* Мини-график: линия с мягкой заливкой. max: верх шкалы (для % = 100). */
function spark(vals, color, max, w = 76, h = 18) {
  if (vals.length < 2) return `<svg class="spark" width="${w}" height="${h}"></svg>`;
  const top = max || Math.max(...vals, 1);
  const step = w / (MON_LEN - 1), x0 = w - step * (vals.length - 1);
  const pts = vals.map((v, i) => [x0 + i * step, h - 1.5 - (Math.min(v, top) / top) * (h - 3)]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  const id = 'g' + Math.random().toString(36).slice(2, 8);
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".35"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <path d="${line}L${w} ${h}L${x0.toFixed(1)} ${h}Z" fill="url(#${id})"/><path d="${line}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
const meter = (pct, color) => `<span class="meter"><i style="width:${Math.max(2, Math.min(100, pct)).toFixed(1)}%;background:${color}"></i></span>`;

function onMon(sid, st) {
  const s = state.sessions.find(x => x.sid === sid);
  if (!s || !s.card) return;
  const m = (s.mon ??= { cpu: [], mem: [], rx: [], tx: [], io: [] });
  const push = (a, v) => { a.push(v); if (a.length > MON_LEN) a.shift(); };
  const memPct = st.memTotal ? st.memUsed / st.memTotal * 100 : 0;
  push(m.cpu, st.cpu); push(m.mem, memPct); push(m.rx, st.rx); push(m.tx, st.tx); push(m.io, st.diskBusy || 0);
  m.last = st;
  if (state.active === s.key) renderMon(s);
}

function renderMon(s) {
  const bar = $('.mon', s.card);
  if (!bar || !s.mon?.last) return;
  const wasHidden = bar.hidden;
  bar.hidden = !state.settings.term.monitor;
  if (bar.hidden) return;
  if (wasHidden) requestAnimationFrame(() => fitSession(s)); // терминал стал ниже на высоту полосы
  drawMonBar(bar, s.mon);
}

/* Применяет настройки вида: расположение, сверху или снизу. */
function monLayout(bar) {
  const m = state.settings.term.mon;
  bar.dataset.layout = m.layout;
  bar.dataset.pos = m.position;
}

/* Рисует полосу мониторинга по данным m (история и последние значения). */
function drawMonBar(bar, m) {
  const cfg = state.settings.term.mon, on = cfg.items || {};
  monLayout(bar);
  const st = m.last;
  const c = { cpu: cssColor('var(--primary)'), mem: cssColor('var(--ok)'), rx: '#4aa3ff', tx: cssColor('var(--warn)'), hot: cssColor('var(--neg)') };
  const memPct = st.memTotal ? st.memUsed / st.memTotal * 100 : 0;
  const diskPct = st.diskTotal ? st.diskUsed / st.diskTotal * 100 : 0;
  const netMax = Math.max(...m.rx, ...m.tx, 1024);
  const cpuCol = st.cpu > 85 ? c.hot : c.cpu, memCol = memPct > 90 ? c.hot : c.mem;
  const ioCol = (st.diskBusy || 0) > 80 ? c.hot : '#b38cff';
  // у каждого значения своя постоянная ширина: блоки не сдвигаются при смене цифр
  const v = (text, w) => `<b style="width:${w}ch">${text}</b>`;
  const lbl = t => cfg.labels ? `<span class="ml">${t}</span>` : '';
  const g = html => cfg.graphs ? html : '';
  const blocks = [];
  if (on.cpu) blocks.push(`<div class="mi" title="Процессор, ядер: ${st.cores || '?'}"><span class="msi">memory</span>${lbl('CPU')}${v(st.cpu.toFixed(0) + '%', 4)}${g(spark(m.cpu, cpuCol, 100, 60))}</div>`);
  if (on.ram) blocks.push(`<div class="mi" title="Память${st.swapTotal ? `, swap ${fmtGB(st.swapUsed)} из ${fmtGB(st.swapTotal)} ГБ` : ''}"><span class="msi">memory_alt</span>${lbl('RAM')}${v(`${fmtGB(st.memUsed)}<small> / ${fmtGB(st.memTotal)} ГБ</small>`, 12)}${g(spark(m.mem, memCol, 100, 60))}</div>`);
  if (on.net) blocks.push(`<div class="mi" title="Сеть, все интерфейсы">${lbl('NET')}<span class="msi" style="color:${c.rx}">download</span>${v(fmtRate(st.rx), 8)}<span class="msi" style="color:${c.tx}">upload</span>${v(fmtRate(st.tx), 8)}
      ${g(`<span class="spark2" data-k="netspark">${spark(m.rx, c.rx, netMax, 64)}${spark(m.tx, c.tx, netMax, 64)}</span>`)}</div>`);
  if (on.io) blocks.push(`<div class="mi" data-k="io" title="Все диски сервера${st.disks ? ' (' + st.disks + ')' : ''}: чтение, запись и занятость самого нагруженного">${lbl('I/O')}<span class="msi sm">arrow_downward</span>${v(fmtRate(st.diskRead || 0), 8)}<span class="msi sm">arrow_upward</span>${v(fmtRate(st.diskWrite || 0), 8)}${v((st.diskBusy || 0).toFixed(0) + '%', 4)}${g(`<span data-k="iospark">${spark(m.io, ioCol, 100, 56)}</span>`)}</div>`);
  if (on.disk) blocks.push(`<div class="mi" data-k="space" title="Место на всех локальных разделах сервера"><span class="msi">hard_drive</span>${lbl('DISK')}${v(`${fmtGB(st.diskUsed)}<small> / ${fmtGB(st.diskTotal)} ГБ</small>`, 12)}${meter(diskPct, diskPct > 90 ? c.hot : c.cpu)}</div>`);
  if (on.load) blocks.push(`<div class="mi" data-k="load" title="Средняя нагрузка за 1, 5 и 15 минут"><span class="msi">speed</span>${lbl('LOAD')}${v(st.load.map(x => x.toFixed(2)).join(' '), 14)}</div>`);
  if (on.uptime) blocks.push(`<div class="mi${cfg.layout === 'full' ? ' grow' : ''}" data-k="up" title="Время работы сервера"><span class="msi">schedule</span>${lbl('UP')}<b>${fmtUptime(st.uptime)}</b></div>`);
  bar.innerHTML = blocks.join('') || '<div class="mi"><span class="ml">Все блоки выключены в настройках</span></div>';
  // не помещается: прячем менее важное, начиная с конца
  for (const k of ['up', 'load', 'space', 'netspark', 'iospark', 'io']) {
    if (bar.scrollWidth <= bar.clientWidth) break;
    const el = $(`[data-k="${k}"]`, bar);
    if (el) el.hidden = true;
  }
}

/* Предпросмотр полосы в настройках на примерных данных. */
let monDemo = null, monDemoTimer = 0;
function updateMonPreview() {
  const bar = $('#mon-preview .mon');
  if (!bar || bar.closest('.set-sec').hidden || !$('#m-settings').classList.contains('active')) { clearInterval(monDemoTimer); monDemoTimer = 0; return; }
  if (!monDemo) {
    monDemo = { cpu: [], mem: [], rx: [], tx: [], io: [], k: 0 };
    for (let i = 0; i < MON_LEN; i++) tickMonDemo();
  }
  $('#mon-preview').dataset.pos = state.settings.term.mon.position;
  bar.hidden = !state.settings.term.monitor;
  drawMonBar(bar, monDemo);
  if (!monDemoTimer) monDemoTimer = setInterval(() => { tickMonDemo(); updateMonPreview(); }, 1000);
}
function tickMonDemo() {
  const m = monDemo, k = ++m.k, w = Math.sin(k / 5);
  const st = { cpu: 38 + 26 * w + Math.random() * 10, cores: 4, memUsed: 2.6e9 + 2e8 * w, memTotal: 4.1e9, swapUsed: 0, swapTotal: 0,
    rx: 1.4e6 + 1e6 * Math.abs(Math.sin(k / 3)), tx: 3e5 + 2e5 * Math.abs(Math.cos(k / 4)), load: [0.52 + w * 0.2, 0.41, 0.33], uptime: 3561000 + k,
    diskUsed: 12.4e9, diskTotal: 41.1e9, diskRead: 2e5 + 3e5 * Math.abs(w), diskWrite: 6e5 * Math.abs(Math.cos(k / 6)), diskBusy: 12 + 20 * Math.abs(w) };
  const push = (a, x) => { a.push(x); if (a.length > MON_LEN) a.shift(); };
  push(m.cpu, st.cpu); push(m.mem, st.memUsed / st.memTotal * 100); push(m.rx, st.rx); push(m.tx, st.tx); push(m.io, st.diskBusy);
  m.last = st;
}

function onMonOff(sid) {
  const s = state.sessions.find(x => x.sid === sid);
  const bar = s && $('.mon', s.card);
  if (bar) bar.remove(); // не Linux: полосы нет
}

/* ---------------- защита базы паролем и бекапы ---------------- */

/* Экран разблокировки. Возвращает промис, который выполнится, когда база открыта. */
function showLock() {
  return new Promise(resolve => {
    const lock = $('#lock'), box = $('.lock-box', lock);
    let restorePath = '';
    const setMode = path => {
      restorePath = path;
      $('#lock-title').textContent = path ? 'Открыть бекап' : 'База защищена паролем';
      $('#lock-text').textContent = path ? path.split(/[\\/]/).pop() + ': введите пароль, которым он защищён' : 'Введите пароль базы, чтобы открыть хосты';
      $('#lock-restore').hidden = !!path;
      $('#lock-cancel-restore').hidden = !path || !state.vault?.locked;
      $('#lock-err').textContent = '';
      $('#lock-pw').value = '';
      $('#lock-pw').focus();
    };
    lock.hidden = false;
    setMode('');
    $('#lock-restore').onclick = async () => {
      try { const p = await API.PickBackupFile(); if (p) setMode(p); } catch (e) { $('#lock-err').textContent = errText(e); }
    };
    $('#lock-cancel-restore').onclick = () => setMode('');
    $('#f-lock').onsubmit = async e => {
      e.preventDefault();
      const pw = $('#lock-pw').value, remember = $('#lock-remember').checked;
      if (!pw) return;
      $('#lock-ok').disabled = true;
      $('#lock-err').textContent = '';
      try {
        if (restorePath) {
          const n = await API.RestoreBackup(restorePath, pw, remember);
          toast(`Бекап открыт: хостов ${n}`);
        } else await API.Unlock(pw, remember);
        lock.hidden = true;
        resolve();
      } catch (err) {
        $('#lock-err').textContent = errText(err);
        box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
        $('#lock-pw').select();
      }
      $('#lock-ok').disabled = false;
    };
  });
}

/* Тем, у кого обычная защита Windows, предлагаем перейти на пароль. */
function offerVault() {
  const st = state.vault;
  if (!st || st.mode !== 'dpapi' || !state.hosts.length) return;
  const nag = ls.get('vaultOffer', 0);
  if (nag === 'never' || (typeof nag === 'number' && Date.now() < nag)) return;
  setTimeout(() => openModal('m-vault-offer', false), 900);
}
$('#vo-never').addEventListener('click', () => { ls.set('vaultOffer', 'never'); closeModal('m-vault-offer'); });
$('#m-vault-offer').addEventListener('closed', () => { if (ls.get('vaultOffer', 0) !== 'never') ls.set('vaultOffer', Date.now() + 3 * 86400e3); });
$('#vo-yes').addEventListener('click', () => { closeModal('m-vault-offer'); openVaultSet('enable'); });

/* Окно пароля базы: enable (включить) или change (сменить). */
let vaultSetMode = 'enable';
function openVaultSet(mode) {
  vaultSetMode = mode;
  $('#vs-m-title').textContent = mode === 'change' ? 'Сменить пароль базы' : 'Защитить базу паролем';
  $('#vs-m-ok').textContent = mode === 'change' ? 'Сменить' : 'Включить';
  $('#vs-old-field').hidden = mode !== 'change';
  ['vs-old', 'vs-new', 'vs-new2'].forEach(id => { $('#' + id).value = ''; $('#' + id).type = 'password'; });
  $('#vs-m-remember').checked = mode === 'change' ? !!state.vault?.remembered : true;
  openModal('m-vault-set');
}
$('#f-vault-set').addEventListener('submit', async e => {
  e.preventDefault();
  const pw = $('#vs-new').value, pw2 = $('#vs-new2').value, remember = $('#vs-m-remember').checked;
  if (pw.length < 8) { toast('Пароль должен быть не короче 8 символов', 'error'); return; }
  if (pw !== pw2) { toast('Пароли не совпадают', 'error'); return; }
  try {
    if (vaultSetMode === 'change') await API.ChangePassword($('#vs-old').value, pw, remember);
    else await API.EnablePassword(pw, remember);
    closeModal('m-vault-set');
    toast(vaultSetMode === 'change' ? 'Пароль базы изменён' : 'База защищена паролем');
    await refreshSecurity();
  } catch (err) { toast(errText(err), 'error'); }
});

async function refreshSecurity() {
  try { state.vault = await API.VaultStatus(); } catch (e) {}
  try { const st = await API.GetSettings(); state.settings.telegram = st.telegram; } catch (e) {}
  renderSecurity();
}

function renderSecurity() {
  const st = state.vault || {}, vault = st.mode === 'vault';
  $('#vs-title').textContent = vault ? 'Пароль базы включён' : 'Защита Windows';
  $('#vs-hint').textContent = vault
    ? 'Весь файл базы зашифрован паролем. Его можно открыть на любом компьютере'
    : 'Пароли открываются только на этом компьютере под вашей учётной записью';
  $('#vs-actions').innerHTML = vault
    ? '<div style="display:flex;gap:8px"><button class="btn btn-tonal btn-sm" data-vs="change"><span class="msi">password</span><span>Сменить пароль</span></button><button class="btn btn-text btn-sm" data-vs="disable">Отключить</button></div>'
    : '<button class="btn btn-primary btn-sm" data-vs="enable"><span class="msi">encrypted</span><span>Включить пароль</span></button>';
  $('#vs-remember-row').hidden = !vault;
  $('#vs-remember').checked = !!st.remembered;
  $('#data-protect').textContent = vault ? 'зашифрованы паролем базы вместе со всем файлом' : 'зашифрованы Windows DPAPI, открыть их может только ваш пользователь на этом ПК';
  $('#bk-export').disabled = !vault;
  $('#tg-locked').hidden = vault;
  $('#tg-form').style.opacity = vault ? '' : '.45';
  $('#tg-form').style.pointerEvents = vault ? '' : 'none';
  const tg = state.settings.telegram || {};
  $('#tg-token').value = '';
  $('#tg-token').placeholder = tg.hasToken ? 'сохранён, введите новый, чтобы заменить' : '123456:ABC...';
  $('#tg-chat').value = tg.chatId || '';
  $('#tg-topic').value = tg.topicId || '';
  $$('#tg-auto [data-v]').forEach(b => b.classList.toggle('active', b.dataset.v === (tg.auto || 'off')));
  $('#tg-status').textContent = tg.lastError ? `Ошибка: ${tg.lastError}` : tg.lastSent ? `Последний бекап: ${fmtDate(tg.lastSent)}` : 'Бекапов ещё не было';
  $('#tg-status').style.color = tg.lastError ? 'var(--neg)' : '';
}

$('#vs-actions').addEventListener('click', async e => {
  const act = e.target.closest('[data-vs]')?.dataset.vs;
  if (act === 'enable') openVaultSet('enable');
  if (act === 'change') openVaultSet('change');
  if (act === 'disable') {
    const pw = await promptBox('Отключить пароль базы', 'Текущий пароль', '', 'password');
    if (!pw) return;
    try { await API.DisablePassword(pw); toast('Пароль отключён, база снова под защитой Windows'); await refreshSecurity(); } catch (err) { toast(errText(err), 'error'); }
  }
});
$('#vs-remember').addEventListener('change', async e => {
  try { await API.SetRemember(e.target.checked); await refreshSecurity(); } catch (err) { toast(errText(err), 'error'); }
});
$('#bk-export').addEventListener('click', async () => {
  try { const p = await API.ExportBackup(); if (p) toast('Бекап сохранён'); } catch (err) { toast(errText(err), 'error'); }
});
$('#bk-restore').addEventListener('click', async () => {
  try {
    const path = await API.PickBackupFile();
    if (!path) return;
    const pw = await promptBox('Восстановить из бекапа', 'Пароль бекапа', '', 'password');
    if (!pw) return;
    if (!(await confirmBox('Заменить базу бекапом?', 'Текущие хосты и настройки заменятся содержимым бекапа. Копия текущего файла останется в папке с данными.', 'Заменить'))) return;
    const n = await API.RestoreBackup(path, pw, !!state.vault?.remembered);
    toast(`Бекап восстановлен: хостов ${n}`);
    state.settings = mergeSettings(DEFAULT_SETTINGS, await API.GetSettings());
    setTheme(state.settings.theme, false);
    applySettings();
    await refreshSecurity();
    await loadHosts();
  } catch (err) { toast(errText(err), 'error'); }
});
$('#tg-auto').addEventListener('click', e => {
  const b = e.target.closest('[data-v]');
  if (b) $$('#tg-auto [data-v]').forEach(x => x.classList.toggle('active', x === b));
});
async function saveTelegram(quiet) {
  const auto = $('#tg-auto .active')?.dataset.v || 'off';
  await API.SaveTelegram($('#tg-token').value.trim(), false, $('#tg-chat').value.trim(), $('#tg-topic').value.trim(), auto);
  await refreshSecurity();
  if (!quiet) toast('Настройки Telegram сохранены');
}
$('#tg-save').addEventListener('click', () => saveTelegram().catch(err => toast(errText(err), 'error')));
$('#tg-send').addEventListener('click', async () => {
  const b = $('#tg-send');
  b.disabled = true;
  try { await saveTelegram(true); await API.SendBackup(); } catch (err) { /* итог придёт событием backup:done */ }
  b.disabled = false;
});
function onBackupDone(ok, msg) {
  toast(ok ? 'Бекап отправлен в Telegram' : 'Бекап не отправлен: ' + msg, ok ? 'success' : 'error');
  refreshSecurity();
}

/* ---------------- боковая панель SFTP (как в MobaXterm) ---------------- */

let sidePane = 'hosts'; // 'hosts' | 'sftp'

function setSidePane(p) {
  if (p === 'sftp' && !state.settings.behavior.sftpPanel) p = 'hosts';
  sidePane = p;
  $$('#rail .rail-btn').forEach(b => b.classList.toggle('on', b.dataset.pane === p));
  $('#sb-hosts').hidden = p !== 'hosts';
  $('#sb-sftp').hidden = p !== 'sftp';
  if (p === 'sftp') { setSidebar(true); renderSideSftp(); }
}
$('#rail').addEventListener('click', e => { const b = e.target.closest('[data-pane]'); if (b) setSidePane(b.dataset.pane); });

function applyRail() {
  const on = !!state.settings.behavior.sftpPanel;
  $('#rail').hidden = !on;
  if (!on && sidePane === 'sftp') setSidePane('hosts');
}

/* Состояние панели хранится у вкладки терминала: у каждой свой сервер и папка. */
const sideSess = () => { const s = activeSession(); return s && s.kind === 'ssh' ? s : null; };

async function openSide(s) {
  const sd = (s.side ??= { fs: null, path: '', list: null, sel: new Set(), anchor: -1, hidden: false, loading: false, error: '' });
  if (sd.fs || sd.loading) return;
  sd.loading = true; sd.error = '';
  renderSideSftp();
  try {
    sd.fs = await API.FSForSession(s.sid);
    await sideNav(s, sd.path || sd.fs.home);
  } catch (e) { sd.error = errText(e); }
  sd.loading = false;
  renderSideSftp();
}

async function sideNav(s, path) {
  const sd = s.side;
  sd.loading = true;
  renderSideSftp();
  try {
    sd.list = await API.FSList(sd.fs.id, path);
    sd.path = sd.list.path; sd.sel.clear(); sd.anchor = -1; sd.error = '';
  } catch (e) { toast(errText(e), 'error'); }
  sd.loading = false;
  if (sideSess() === s) renderSideSftp();
}

function sideEntries(sd) {
  if (!sd.list) return [];
  return sd.list.entries.filter(e => sd.hidden || !e.hidden)
    .sort((a, b) => a.dir !== b.dir ? (a.dir ? -1 : 1) : collator.compare(a.name, b.name));
}

function renderSideSftp() {
  const box = $('#sb-sftp');
  if (box.hidden) return;
  const s = sideSess();
  if (!s || s.closed || !s.sid) {
    box.innerHTML = `<div class="ss-head"><span class="msi">folder_open</span><span class="nm">SFTP</span></div>
      <div class="ss-empty"><span class="msi">terminal</span>Откройте вкладку SSH:<br>здесь появятся файлы этого сервера</div>`;
    return;
  }
  const sd = s.side;
  if (!sd?.fs) {
    if (!sd || (!sd.loading && !sd.error)) { openSide(s); return; }
    box.innerHTML = `<div class="ss-head"><span class="msi">folder_open</span><span class="nm">${esc(s.title)}</span></div>
      <div class="ss-empty">${sd.error ? `<span class="msi" style="color:var(--neg)">error</span>${esc(sd.error)}<button class="btn btn-sm btn-tonal" data-ss="retry"><span class="msi">refresh</span><span>Ещё раз</span></button>` : '<span class="msi spin">progress_activity</span>Открываю SFTP'}</div>`;
    return;
  }
  const ents = sideEntries(sd);
  const up = sd.list?.hasUp ? `<div class="ss-row up" data-up="1"><span class="msi fi dir">folder</span><span class="n">..</span></div>` : '';
  const rows = ents.map((e, i) => `<div class="ss-row${sd.sel.has(e.path) ? ' sel' : ''}${e.hidden ? ' hid' : ''}" data-i="${i}" title="${esc(e.name)}${e.dir ? '' : ', ' + fmtSize(e.size)}, ${fmtDate(e.mtime)}${e.mode ? ', ' + e.mode : ''}">
      <span class="msi fi${e.dir ? ' dir' : ''}">${fileIcon(e)}</span><span class="n">${esc(e.name)}</span>${e.dir ? '' : `<span class="sz">${fmtSize(e.size)}</span>`}</div>`).join('');
  const hasSel = sd.sel.size > 0;
  const focused = document.activeElement?.closest?.('#sb-sftp .ss-path');
  box.innerHTML = `<div class="ss-head"><span class="msi">folder_open</span><span class="nm">${esc(s.title)}</span><span class="sub">SFTP</span></div>
    <div class="ss-bar">
      <button class="tb-btn" data-ss="up" title="Наверх"${sd.list?.hasUp ? '' : ' disabled'}><span class="msi">arrow_upward</span></button>
      <button class="tb-btn" data-ss="home" title="Домашняя папка"><span class="msi">home</span></button>
      <button class="tb-btn${sd.loading ? ' busy' : ''}" data-ss="refresh" title="Обновить"><span class="msi">refresh</span></button>
      <button class="tb-btn" data-ss="upload" title="Загрузить файлы на сервер"><span class="msi">upload</span></button>
      <button class="tb-btn" data-ss="download" title="Скачать выбранное в Загрузки"${hasSel ? '' : ' disabled'}><span class="msi">download</span></button>
      <button class="tb-btn" data-ss="mkdir" title="Новая папка"><span class="msi">create_new_folder</span></button>
      <button class="tb-btn" data-ss="delete" title="Удалить выбранное"${hasSel ? '' : ' disabled'}><span class="msi">delete</span></button>
      <button class="tb-btn${sd.hidden ? ' on' : ''}" data-ss="hidden" title="Скрытые файлы"><span class="msi">${sd.hidden ? 'visibility' : 'visibility_off'}</span></button>
      <button class="tb-btn" data-ss="transfer" title="Открыть в Transfer"><span class="msi">open_in_full</span></button>
    </div>
    <div class="ss-path"><input id="ss-path" value="${esc(sd.path)}" spellcheck="false"></div>
    <div class="ss-list" tabindex="0">${up}${rows}${sd.list && !ents.length ? '<div class="tree-empty">Папка пуста</div>' : ''}</div>
    <div class="ss-xfers"></div>`;
  if (focused) $('#ss-path').focus();
  renderSideXfers();
}

function renderSideXfers() {
  const box = $('#sb-sftp .ss-xfers');
  const s = sideSess();
  if (!box || !s?.side?.fs) return;
  // идущие передачи и только что закончившиеся
  const list = [...state.xfers.values()].filter(x => x.status === 'run' || x.status === 'wait' || Date.now() - (x.at || 0) < 8000).slice(-4);
  box.innerHTML = list.map(x => {
    const pct = x.total ? Math.floor(x.done / x.total * 100) : x.status === 'done' ? 100 : 0;
    return `<div class="ss-x ${x.status}" title="${esc(x.msg || x.dst)}"><span class="msi">${x.up ? 'upload' : 'download'}</span><span class="n">${esc(x.name)}</span><span class="pct">${x.status === 'error' ? 'ошибка' : pct + '%'}</span><span class="bar"><i style="width:${pct}%"></i></span></div>`;
  }).join('');
}

/* Скачать в «Загрузки» или в выбранную папку. */
async function sideDownload(s, ents, pick) {
  if (!ents.length) return;
  try {
    const dir = pick ? await API.PickFolder('Куда скачать') : await API.DownloadsDir();
    if (!dir) return;
    await xferStart(s.side.fs.id, ents.map(e => e.path), 'local', dir);
    if (!pick) toast(`Скачивается в ${dir.split(/[\\/]/).pop()}`);
  } catch (e) { toast(errText(e), 'error'); }
}
async function sideUpload(s, paths, dir) {
  if (!paths?.length) return;
  try { await xferStart('local', paths, s.side.fs.id, dir || s.side.path); } catch (e) { toast(errText(e), 'error'); }
}

$('#sb-sftp').addEventListener('click', async e => {
  const s = sideSess(); if (!s) return;
  const sd = s.side;
  const act = e.target.closest('[data-ss]')?.dataset.ss;
  if (act) {
    const sel = sd?.list ? sideEntries(sd).filter(x => sd.sel.has(x.path)) : [];
    ({
      retry: () => { s.side = null; renderSideSftp(); },
      up: () => sd.list?.hasUp && sideNav(s, sd.list.parent),
      home: () => sideNav(s, sd.fs.home),
      refresh: () => sideNav(s, sd.path),
      upload: async () => sideUpload(s, await API.PickFiles('Загрузить на сервер')),
      download: () => sideDownload(s, sel, false),
      mkdir: async () => { const n = await promptBox('Новая папка', 'Имя папки', ''); if (n) { try { await API.FSMkdir(sd.fs.id, sd.path, n); sideNav(s, sd.path); } catch (err) { toast(errText(err), 'error'); } } },
      delete: async () => {
        if (!sel.length || !(await confirmBox('Удалить?', `${sel.length === 1 ? sel[0].name : sel.length + ' элементов'} будет удалено с сервера без корзины.`, 'Удалить'))) return;
        try { await API.FSDelete(sd.fs.id, sel.map(x => x.path)); sideNav(s, sd.path); } catch (err) { toast(errText(err), 'error'); }
      },
      hidden: () => { sd.hidden = !sd.hidden; renderSideSftp(); },
      transfer: () => openTransfer(state.hosts.find(h => h.id === s.hostId) || s.host),
    })[act]?.();
    return;
  }
  const row = e.target.closest('.ss-row[data-i]');
  if (!row || !sd?.list) return;
  const ents = sideEntries(sd), i = +row.dataset.i, ent = ents[i];
  if (e.shiftKey && sd.anchor >= 0) {
    if (!e.ctrlKey) sd.sel.clear();
    for (let k = Math.min(sd.anchor, i); k <= Math.max(sd.anchor, i); k++) sd.sel.add(ents[k].path);
  } else if (e.ctrlKey) { sd.sel.has(ent.path) ? sd.sel.delete(ent.path) : sd.sel.add(ent.path); sd.anchor = i; }
  else { sd.sel.clear(); sd.sel.add(ent.path); sd.anchor = i; }
  renderSideSftp();
  $('#sb-sftp .ss-list')?.focus();
});
$('#sb-sftp').addEventListener('dblclick', e => {
  const s = sideSess(); if (!s?.side?.list) return;
  const sd = s.side;
  if (e.target.closest('.ss-row.up')) { sideNav(s, sd.list.parent); return; }
  const row = e.target.closest('.ss-row[data-i]');
  if (!row) return;
  const ent = sideEntries(sd)[+row.dataset.i];
  if (ent.dir) sideNav(s, ent.path); else sideDownload(s, [ent], false); // файл: скачать в Загрузки
});
$('#sb-sftp').addEventListener('keydown', e => {
  const s = sideSess(); if (!s?.side) return;
  const sd = s.side;
  if (e.target.id === 'ss-path') { if (e.key === 'Enter') { e.preventDefault(); sideNav(s, e.target.value.trim() || sd.path); } return; }
  if (!e.target.closest('.ss-list') || !sd.list) return;
  const ents = sideEntries(sd), sel = ents.filter(x => sd.sel.has(x.path));
  const move = d => { const i = Math.max(0, Math.min(ents.length - 1, sd.anchor + d)); if (!ents[i]) return; sd.sel.clear(); sd.sel.add(ents[i].path); sd.anchor = i; renderSideSftp(); $('#sb-sftp .ss-list').focus(); $(`#sb-sftp .ss-row[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' }); };
  const keys = {
    ArrowDown: () => move(1), ArrowUp: () => move(-1),
    Enter: () => sel[0] && (sel[0].dir ? sideNav(s, sel[0].path) : sideDownload(s, [sel[0]], false)),
    Backspace: () => sd.list.hasUp && sideNav(s, sd.list.parent),
    Delete: () => $('#sb-sftp [data-ss="delete"]')?.click(),
    F2: async () => { if (!sel[0]) return; const n = await promptBox('Переименовать', 'Новое имя', sel[0].name); if (n && n !== sel[0].name) { try { await API.FSRename(sd.fs.id, sel[0].path, n); sideNav(s, sd.path); } catch (err) { toast(errText(err), 'error'); } } },
    F5: () => sideNav(s, sd.path),
  };
  if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
});
$('#sb-sftp').addEventListener('contextmenu', e => {
  const s = sideSess(); if (!s?.side?.list) return;
  e.preventDefault();
  const sd = s.side, ents = sideEntries(sd);
  const row = e.target.closest('.ss-row[data-i]');
  if (row && !sd.sel.has(ents[+row.dataset.i].path)) { sd.sel.clear(); sd.sel.add(ents[+row.dataset.i].path); sd.anchor = +row.dataset.i; renderSideSftp(); }
  const sel = ents.filter(x => sd.sel.has(x.path));
  const items = [];
  if (sel.length) {
    if (sel.length === 1 && sel[0].dir) items.push({ icon: 'folder_open', label: 'Открыть', kbd: 'Enter', run: () => sideNav(s, sel[0].path) });
    items.push({ icon: 'download', label: 'Скачать в Загрузки', run: () => sideDownload(s, sel, false) });
    items.push({ icon: 'drive_folder_upload', label: 'Скачать в папку', run: () => sideDownload(s, sel, true) });
    if (sel.length === 1) items.push({ icon: 'edit', label: 'Переименовать', kbd: 'F2', run: () => $('#sb-sftp .ss-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })) });
    items.push({ icon: 'content_copy', label: 'Копировать путь', run: () => { clip.set(sel.map(x => x.path).join('\n')); toast('Путь скопирован'); } });
    items.push({ icon: 'terminal', label: 'Перейти сюда в терминале', run: () => { const d = sel[0].dir ? sel[0].path : sd.path; API.Write(s.sid, `cd '${d.replace(/'/g, `'\\''`)}'\r`); s.term.focus(); } });
    items.push('-');
  }
  items.push({ icon: 'upload', label: 'Загрузить файлы сюда', run: async () => sideUpload(s, await API.PickFiles('Загрузить на сервер')) });
  items.push({ icon: 'create_new_folder', label: 'Новая папка', run: () => $('#sb-sftp [data-ss="mkdir"]').click() });
  items.push({ icon: 'refresh', label: 'Обновить', kbd: 'F5', run: () => sideNav(s, sd.path) });
  if (sel.length) items.push('-', { icon: 'delete', label: `Удалить${sel.length > 1 ? ` (${sel.length})` : ''}`, kbd: 'Del', danger: true, run: () => $('#sb-sftp [data-ss="delete"]').click() });
  showCtx(e.clientX, e.clientY, items);
});

/* Передачи: общий список для Transfer и боковой панели. */
async function xferStart(src, paths, dst, dir) {
  await API.FSTransfer(src, paths, dst, dir);
}

/* ---------------- подсказки команд из истории ---------------- */

/* Счёт команды: чаще, свежее и на этом же сервере: выше. */
function histScore(e, hostId) {
  const ageDays = (Date.now() / 1000 - e.last) / 86400;
  return e.n * 2 + (ageDays < 1 ? 6 : ageDays < 7 ? 3 : 0) + (hostId && e.hosts?.includes(hostId) ? 5 : 0);
}

function histRecord(s, cmd) {
  if (!state.settings.term.history) return;
  cmd = cmd.trim();
  if (!cmd || cmd.length > 2000) return;
  let e = state.hist.find(x => x.cmd === cmd);
  if (!e) { e = { cmd, n: 0, last: 0, hosts: [] }; state.hist.push(e); }
  e.n++; e.last = Date.now() / 1000 | 0;
  if (s.hostId) e.hosts = [s.hostId, ...(e.hosts || []).filter(h => h !== s.hostId)].slice(0, 5);
  API.HistoryAdd(s.hostId || '', cmd).catch(() => {});
}

/* То, что пользователь набрал в текущей строке: читаем прямо с экрана. */
function currentInput(s) {
  const ix = s.ix, buf = s.term.buffer.active;
  if (!ix?.start || buf.type === 'alternate') return null;
  const curY = buf.baseY + buf.cursorY;
  if (curY < ix.start.y || curY - ix.start.y > 20) return null;
  let before = '', after = '';
  for (let y = ix.start.y; y <= curY; y++) {
    const line = buf.getLine(y);
    if (!line) return null;
    const from = y === ix.start.y ? ix.start.x : 0;
    if (y < curY) before += line.translateToString(false, from);
    else { before += line.translateToString(false, from, buf.cursorX); after = line.translateToString(true, buf.cursorX); }
  }
  return { before, after: after.trimEnd() };
}

function suggestions(s, prefix, limit = 8) {
  if (!prefix.trim()) return [];
  const exact = [], similar = [];
  const words = prefix.trim().toLowerCase().split(/\s+/);
  for (const e of state.hist) {
    if (e.cmd === prefix) continue;
    if (e.cmd.startsWith(prefix)) exact.push(e);
    else if (words.every(w => e.cmd.toLowerCase().includes(w))) similar.push(e); // похожие: все слова есть в команде
  }
  const by = (a, b) => histScore(b, s.hostId) - histScore(a, s.hostId);
  return [...exact.sort(by), ...similar.sort(by)].slice(0, limit).map(e => ({ ...e, exact: e.cmd.startsWith(prefix) }));
}

/* Размер ячейки терминала: для серой подсказки и списка. */
function cellGeom(s) {
  const scr = $('.xterm-screen', s.card);
  if (!scr) return null;
  return { w: scr.clientWidth / s.term.cols, h: scr.clientHeight / s.term.rows, left: scr.offsetLeft, top: scr.offsetTop };
}

function updateGhost(s) {
  const host = $('.term-host', s.card);
  let g = $('.ghost', host);
  const hide = () => { if (g) g.hidden = true; s.ghost = ''; };
  if (!state.settings.term.suggest || s.kind === 'files' || s.kind === 'plugin' || state.active !== s.key) return hide();
  const inp = currentInput(s);
  const buf = s.term.buffer.active;
  if (!inp || inp.after || !inp.before.trim() || buf.viewportY !== buf.baseY) return hide();
  const best = suggestions(s, inp.before, 1).find(x => x.exact);
  if (!best) return hide();
  const geo = cellGeom(s);
  if (!geo) return hide();
  if (!g) { g = document.createElement('div'); g.className = 'ghost'; host.appendChild(g); }
  const o = s.term.options;
  s.ghost = best.cmd.slice(inp.before.length);
  g.textContent = s.ghost;
  Object.assign(g.style, {
    left: geo.left + buf.cursorX * geo.w + 'px', top: geo.top + buf.cursorY * geo.h + 'px', height: geo.h + 'px', lineHeight: geo.h + 'px',
    fontFamily: o.fontFamily, fontSize: o.fontSize + 'px', letterSpacing: (o.letterSpacing || 0) + 'px',
    maxWidth: Math.max(0, (s.term.cols - buf.cursorX) * geo.w) + 'px',
  });
  g.hidden = false;
}

/* Вставить команду в строку ввода (без Enter). */
function insertCommand(s, cmd) {
  const inp = currentInput(s);
  let data;
  if (inp && !inp.after && cmd.startsWith(inp.before)) data = cmd.slice(inp.before.length);
  else data = '\x05\x15' + cmd; // Ctrl+E в конец строки, Ctrl+U стереть её, затем новая команда
  if (!s.ix.start) { const b = s.term.buffer.active; s.ix.start = { x: b.cursorX, y: b.baseY + b.cursorY }; }
  API.Write(s.sid, data).catch(() => {});
  closeSugg(s);
}

function openSugg(s, list) {
  closeSugg(s);
  const geo = cellGeom(s), buf = s.term.buffer.active, host = $('.term-host', s.card);
  const pop = document.createElement('div');
  pop.className = 'sugg';
  s.sugg = { list, sel: 0, el: pop };
  renderSugg(s);
  host.appendChild(pop);
  const below = geo.top + (buf.cursorY + 1) * geo.h + 4;
  const fitsBelow = below + pop.offsetHeight < host.clientHeight;
  pop.style.left = Math.min(geo.left + Math.max(0, buf.cursorX - 2) * geo.w, host.clientWidth - pop.offsetWidth - 8) + 'px';
  pop.style.top = (fitsBelow ? below : geo.top + buf.cursorY * geo.h - pop.offsetHeight - 4) + 'px';
}
function renderSugg(s) {
  const { list, sel, el } = s.sugg;
  const prefix = currentInput(s)?.before || '';
  el.innerHTML = `<div class="sg-head"><span>История команд</span><span><kbd>Tab</kbd> вставить <kbd>Esc</kbd> закрыть</span></div>` + list.map((e, i) => {
    const text = e.exact ? `<b>${esc(prefix)}</b>${esc(e.cmd.slice(prefix.length))}` : esc(e.cmd);
    return `<div class="sg-row${i === sel ? ' sel' : ''}" data-i="${i}"><span class="msi">${e.exact ? 'history' : 'manage_search'}</span><span class="c">${text}</span><span class="n">${e.n}</span><span class="x" data-del title="Удалить из истории"><span class="msi">close</span></span></div>`;
  }).join('');
  el.onmousedown = ev => {
    ev.preventDefault();
    const row = ev.target.closest('[data-i]');
    if (!row) return;
    const e = s.sugg.list[+row.dataset.i];
    if (ev.target.closest('[data-del]')) {
      state.hist = state.hist.filter(x => x.cmd !== e.cmd);
      API.HistoryDelete(e.cmd).catch(() => {});
      s.sugg.list.splice(+row.dataset.i, 1);
      if (!s.sugg.list.length) closeSugg(s); else { s.sugg.sel = Math.min(s.sugg.sel, s.sugg.list.length - 1); renderSugg(s); }
      updateGhost(s);
      return;
    }
    insertCommand(s, e.cmd);
    s.term.focus();
  };
  $('.sg-row.sel', el)?.scrollIntoView({ block: 'nearest' });
}
function closeSugg(s) {
  if (s.sugg) { s.sugg.el.remove(); s.sugg = null; }
}

/* Клавиши подсказок. Возвращает false, если клавишу забрали себе. */
function suggKey(s, ev) {
  if (ev.type !== 'keydown' || !state.settings.term.suggest || s.kind === 'plugin' || ev.ctrlKey || ev.altKey || ev.metaKey) return true;
  if (s.sugg) {
    const n = s.sugg.list.length;
    if (ev.key === 'Tab') { ev.preventDefault(); insertCommand(s, s.sugg.list[s.sugg.sel].cmd); return false; } // второй Tab: вставить
    if (ev.key === 'ArrowDown') { s.sugg.sel = (s.sugg.sel + 1) % n; renderSugg(s); return false; }
    if (ev.key === 'ArrowUp') { s.sugg.sel = (s.sugg.sel - 1 + n) % n; renderSugg(s); return false; }
    if (ev.key === 'Escape') { closeSugg(s); return false; }
    closeSugg(s);
    return true;
  }
  if (ev.key === 'Tab' && !ev.shiftKey) {
    const inp = currentInput(s);
    const list = inp && !inp.after ? suggestions(s, inp.before) : [];
    if (!list.length) return true; // нечего предложить: Tab уходит в shell (обычное автодополнение)
    ev.preventDefault();
    openSugg(s, list);
    return false;
  }
  if (ev.key === 'ArrowRight' && s.ghost) { // стрелка вправо в конце строки: принять серую подсказку
    API.Write(s.sid, s.ghost).catch(() => {});
    s.ghost = '';
    return false;
  }
  return true;
}

/* Отслеживаем ввод, чтобы знать, где начинается команда, и записать её по Enter. */
function trackInput(s, d) {
  const ix = (s.ix ??= { start: null });
  const buf = s.term.buffer.active;
  if (d === '\r') {
    if (ix.start && buf.type !== 'alternate') {
      const inp = currentInput(s);
      const cmd = inp ? inp.before + inp.after : '';
      // пустая строка при наборе: эхо выключено (пароль), такое не сохраняем
      if (cmd.trim() && !cmd.startsWith(' ')) histRecord(s, cmd);
    }
    ix.start = null;
    closeSugg(s);
    return;
  }
  if (d === '\x03' || d === '\x04' || d.includes('\r')) { ix.start = null; closeSugg(s); return; }
  if (!ix.start && d.length >= 1 && d.charCodeAt(0) >= 32 && d !== '\x7f' && !d.startsWith('\x1b')) {
    ix.start = { x: buf.cursorX, y: buf.baseY + buf.cursorY };
  }
}

function renderHistCount() {
  const el = $('#hist-count');
  if (el) el.textContent = `В истории команд: ${state.hist.length}`;
}
$('#hist-clear').addEventListener('click', async () => {
  if (!(await confirmBox('Очистить историю команд?', `Будет удалено команд: ${state.hist.length}. Подсказки начнут собираться заново.`, 'Очистить'))) return;
  try { await API.HistoryClear(); state.hist = []; renderHistCount(); toast('История очищена'); } catch (e) { toast(errText(e), 'error'); }
});

/* ---------------- пароль при подключении ---------------- */

const TIMED_OUT = Symbol('timeout');
function askPassword(h, passphrase) {
  return new Promise(resolve => {
    // таймер: сколько секунд ждать ввода (Настройки, Подключение)
    const limit = state.settings.conn.passTimeout;
    const timer = $('#p-timer');
    let left = limit, tick = 0;
    const paint = () => { timer.textContent = `Вкладка закроется через ${left} сек, если не ввести пароль`; timer.classList.toggle('soon', left <= 10); };
    const stop = () => { clearInterval(tick); timer.hidden = true; };
    if (limit > 0) {
      timer.hidden = false;
      paint();
      tick = setInterval(() => {
        left--;
        if (left <= 0) { stop(); m.removeEventListener('closed', onClose); $('#f-pass').onsubmit = null; closeModal('m-pass'); resolve(TIMED_OUT); return; }
        paint();
      }, 1000);
    } else timer.hidden = true;
    // ввод продлевает время: человек на месте
    $('#p-value').oninput = () => { if (limit > 0 && left < 15) { left = 15; paint(); } };
    $('#m-pass-title').textContent = passphrase ? 'Пароль ключа' : `Пароль для ${h.user}@${h.address}`;
    $('#p-label').textContent = passphrase ? 'Пароль от приватного ключа' : 'Пароль';
    $('#p-value').value = '';
    $('#p-save').checked = true;
    const m = $('#m-pass');
    const done = v => { stop(); m.removeEventListener('closed', onClose); $('#f-pass').onsubmit = null; resolve(v); };
    const onClose = () => done(null);
    m.addEventListener('closed', onClose);
    $('#f-pass').onsubmit = async ev => {
      ev.preventDefault();
      const pw = $('#p-value').value;
      if (!pw) return;
      closeModal('m-pass');
      if ($('#p-save').checked) {
        const full = state.hosts.find(x => x.id === h.id) || h;
        try {
          await API.SaveHost({ ...full, keyData: '', password: passphrase ? '' : pw, passphrase: passphrase ? pw : '' });
          loadHosts();
        } catch (e) { toast('Не удалось сохранить пароль: ' + errText(e), 'error'); }
      }
      done(pw);
    };
    openModal('m-pass');
  });
}

/* ---------------- ключ сервера ---------------- */

const hostKeyQueue = [];
function onHostKeyAsk(p) {
  hostKeyQueue.push(p);
  if (hostKeyQueue.length === 1) showHostKey();
}
function showHostKey() {
  const p = hostKeyQueue[0];
  if (!p) return;
  $('#hk-text').textContent = `Хост ${p.name} (${p.address}) подключается впервые. Ключ сервера ${p.keyType}:`;
  $('#hk-fp').textContent = p.fingerprint;
  const answer = ok => {
    API.AnswerHostKey(p.id, ok);
    closeModal('m-hostkey');
    hostKeyQueue.shift();
    setTimeout(showHostKey, 150);
  };
  $('#hk-yes').onclick = () => answer(true);
  $('#hk-no').onclick = () => answer(false);
  openModal('m-hostkey');
  setTimeout(() => $('#hk-yes').focus(), 80);
}

/* ---------------- настройки ---------------- */

const DEFAULT_SETTINGS = {
  theme: 'dark',
  ui: { font: 'unbounded', scale: 100, flags: false, geo: 'auto', looseGap: 0 },
  term: { suggest: true, history: true, fontFamily: 'IBM Plex Mono', fontSize: 14, fontWeight: '400', lineHeight: 1.15, letterSpacing: 0, scheme: 'ui',
    cursorStyle: 'bar', cursorBlink: true, scrollback: 10000, padding: 10, copyOnSelect: true, rightClick: 'paste', bell: 'visual', monitor: true,
    mon: { layout: 'full', position: 'bottom', graphs: true, labels: true, interval: 2, items: { cpu: true, ram: true, net: true, io: true, disk: true, load: true, uptime: true } } },
  conn: { connectTimeout: 12, keepAlive: 30, checkTimeout: 4, defaultUser: 'root', defaultPort: 22, passTimeout: 60 },
  behavior: { confirmClose: false, confirmQuit: true, startLocal: false, shell: 'auto', sftpPanel: true },
  telegram: { hasToken: false, chatId: '', topicId: '', auto: 'off', lastSent: 0, lastError: '' },
};
const mergeSettings = (base, over) => {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object' ? { ...out[k], ...v } : v;
  }
  return out;
};

/* Цветовые схемы терминала: фон, текст, курсор, выделение, 16 цветов ANSI. */
const SCHEMES = {
  dracula: ['Dracula', '#282a36', '#f8f8f2', '#f8f8f2', '#44475a', ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2', '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff']],
  onedark: ['One Dark', '#282c34', '#abb2bf', '#528bff', '#3e4451', ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf', '#5c6370', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff']],
  tokyonight: ['Tokyo Night', '#1a1b26', '#c0caf5', '#c0caf5', '#33467c', ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6', '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5']],
  nord: ['Nord', '#2e3440', '#d8dee9', '#d8dee9', '#434c5e', ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0', '#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4']],
  gruvbox: ['Gruvbox', '#282828', '#ebdbb2', '#ebdbb2', '#504945', ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984', '#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2']],
  monokai: ['Monokai', '#272822', '#f8f8f2', '#f8f8f0', '#49483e', ['#272822', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f8f8f2', '#75715e', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f9f8f5']],
  solarizeddark: ['Solarized Dark', '#002b36', '#839496', '#93a1a1', '#073642', ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#586e75', '#cb4b16', '#859900', '#b58900', '#268bd2', '#6c71c4', '#2aa198', '#fdf6e3']],
  termora: ['Графит', '#16171a', '#d6d6dc', '#d6d6dc', '#3a3b42', ['#2a2a30', '#ff6b6b', '#6fd08c', '#f2c66d', '#7aa7ff', '#c79bff', '#5fd4d4', '#d6d6dc', '#5c5c66', '#ff8f8f', '#8ee6a8', '#ffd98a', '#9cbfff', '#d9b8ff', '#86e6e6', '#ffffff']],
  oled: ['Чёрный', '#000000', '#e6e6e6', '#ffffff', '#333333', ['#1a1a1a', '#ff5f5f', '#5fd75f', '#ffd75f', '#5f87ff', '#d787ff', '#5fd7d7', '#d0d0d0', '#4e4e4e', '#ff8787', '#87ff87', '#ffff87', '#87afff', '#ffafff', '#87ffff', '#ffffff']],
  solarizedlight: ['Solarized Light', '#fdf6e3', '#657b83', '#586e75', '#eee8d5', ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5', '#586e75', '#cb4b16', '#859900', '#b58900', '#268bd2', '#6c71c4', '#2aa198', '#fdf6e3']],
  githublight: ['GitHub Light', '#ffffff', '#24292f', '#0969da', '#b6e3ff', ['#24292f', '#cf222e', '#116329', '#4d2d00', '#0969da', '#8250df', '#1b7c83', '#6e7781', '#57606a', '#a40e26', '#1a7f37', '#633c01', '#218bff', '#a475f9', '#3192aa', '#8c959f']],
};
const ANSI_KEYS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

function termTheme() {
  const sc = SCHEMES[state.settings.term.scheme];
  let t, ansi;
  if (sc) {
    const [, bg, fg, cur, sel, pal] = sc;
    t = { background: bg, foreground: fg, cursor: cur, cursorAccent: bg, selectionBackground: sel };
    ansi = pal;
  } else {
    const light = getComputedStyle(document.documentElement).colorScheme.includes('light');
    ansi = light
      ? ['#1d1b20', '#c62828', '#2e7d32', '#a66b00', '#1565c0', '#8e24aa', '#00838f', '#bdbdbd', '#616161', '#e53935', '#43a047', '#c48400', '#1e88e5', '#ab47bc', '#00acc1', '#424242']
      : SCHEMES.termora[5];
    t = {
      background: cssColor('var(--bg)'),
      foreground: cssColor('var(--text)'),
      cursor: cssColor('var(--primary)'),
      cursorAccent: cssColor('var(--on-primary)'),
      selectionBackground: cssColor('var(--primary)', 0.3),
    };
  }
  ANSI_KEYS.forEach((k, i) => { t[k] = ansi[i]; t['bright' + k[0].toUpperCase() + k.slice(1)] = ansi[i + 8]; });
  return t;
}

const TERM_FONTS = ['IBM Plex Mono', 'Cascadia Mono', 'Cascadia Code', 'JetBrains Mono', 'Fira Code', 'Consolas', 'Source Code Pro', 'Hack', 'Ubuntu Mono', 'Lucida Console', 'Courier New'];
const BUNDLED_FONTS = new Set(['IBM Plex Mono']);
/* Есть ли шрифт в системе: сравниваем ширину текста с запасными шрифтами. */
function fontInstalled(name) {
  if (BUNDLED_FONTS.has(name)) return true;
  const ctx = colorCanvas.getContext('2d');
  const sample = 'mmmmmmmmmmlli10WW';
  return ['monospace', 'serif'].some(base => {
    ctx.font = `32px ${base}`;
    const w0 = ctx.measureText(sample).width;
    ctx.font = `32px "${name}", ${base}`;
    return ctx.measureText(sample).width !== w0;
  });
}
const termFontStack = () => `"${state.settings.term.fontFamily}", "IBM Plex Mono", Consolas, monospace`;

function termOptions() {
  const t = state.settings.term;
  return {
    fontFamily: termFontStack(),
    fontSize: t.fontSize,
    fontWeight: t.fontWeight,
    fontWeightBold: String(Math.min(700, +t.fontWeight + 300)),
    lineHeight: t.lineHeight,
    letterSpacing: t.letterSpacing,
    cursorStyle: t.cursorStyle,
    cursorBlink: t.cursorBlink,
    scrollback: t.scrollback,
    theme: termTheme(),
  };
}

function applyTermTo(s) {
  const o = termOptions();
  o.fontSize = state.settings.term.fontSize + (s.zoom || 0);
  Object.assign(s.term.options, o);
  s.card.style.background = o.theme.background;
  fitSession(s);
}

const UI_FONTS = { unbounded: '', system: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif' };
function applySettings() {
  const st = state.settings;
  const root = document.documentElement;
  if (UI_FONTS[st.ui.font]) root.style.setProperty('--font', UI_FONTS[st.ui.font]); else root.style.removeProperty('--font');
  root.style.setProperty('--ui-zoom', (st.ui.scale || 100) / 100);
  root.style.setProperty('--tp', st.term.padding + 'px');
  state.sessions.filter(x => x.term).forEach(applyTermTo);
  updatePreview();
}

let saveTimer = 0;
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => API?.SaveSettings(state.settings).catch(e => toast('Настройки не сохранились: ' + errText(e), 'error')), 300);
}

const getPath = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
const setPath = (o, p, v) => { const ks = p.split('.'), last = ks.pop(); ks.reduce((a, k) => (a[k] ??= {}), o)[last] = v; };
const parseVal = (v, type) => type === 'int' ? parseInt(v, 10) : type === 'float' ? parseFloat(v) : type === 'bool' ? !!v : v;

/* Показывает текущие значения во всех элементах окна настроек. */
function syncSettingsForm() {
  $$('#m-settings [data-set]').forEach(el => {
    const v = getPath(state.settings, el.dataset.set);
    if (el.classList.contains('segmented')) {
      $$('[data-v]', el).forEach(b => b.classList.toggle('active', parseVal(b.dataset.v, el.dataset.type) === v));
    } else if (el.type === 'checkbox') el.checked = !!v;
    else if (el.id === 'shell-sel') {
      const known = ['auto', 'powershell', 'pwsh', 'cmd', 'wsl'].includes(v);
      el.value = known ? v : 'custom';
      $('#shell-custom-row').hidden = known;
      if (!known) $('#shell-custom').value = v;
    } else if (document.activeElement !== el) el.value = v ?? '';
  });
  $$('.scheme-card').forEach(c => c.classList.toggle('active', c.dataset.scheme === state.settings.term.scheme));
  $$('.theme-card').forEach(c => c.classList.toggle('active', c.dataset.themeVal === state.settings.theme));
}

function changeSetting(path, value) {
  setPath(state.settings, path, value);
  if (path === 'behavior.sftpPanel') applyRail();
  if (path === 'term.monitor' || path.startsWith('term.mon.')) {
    state.sessions.forEach(x => { const b = x.card && $('.mon', x.card); if (b) { b.hidden = !state.settings.term.monitor || !x.mon; if (!b.hidden) renderMon(x); requestAnimationFrame(() => fitSession(x)); } });
    updateMonPreview();
  }
  if (path === 'ui.flags') { renderTree(); renderSessTabs(); if (value) loadGeo(); }
  if (path === 'ui.looseGap') renderTree();
  if (path === 'ui.geo') { geoHint(); toast('Источник сменён. Чтобы определить страны заново, нажмите «Обновить страны»', 'success', 'geo'); }
  applySettings();
  syncSettingsForm();
  saveSettings();
}

$('#m-settings').addEventListener('click', e => {
  const tab = e.target.closest('.set-tab');
  if (tab) {
    $$('.set-tab').forEach(t => t.classList.toggle('active', t === tab));
    $$('.set-sec').forEach(sec => { sec.hidden = sec.dataset.sec !== tab.dataset.sec; });
    $('.set-body').scrollTo(0, 0);
    if (tab.dataset.sec === 'term') updatePreview();
    if (tab.dataset.sec === 'mon') updateMonPreview();
    return;
  }
  const b = e.target.closest('.segmented[data-set] [data-v]');
  if (b) { const seg = b.closest('.segmented'); changeSetting(seg.dataset.set, parseVal(b.dataset.v, seg.dataset.type)); return; }
  const sc = e.target.closest('.scheme-card');
  if (sc) changeSetting('term.scheme', sc.dataset.scheme);
});
$('#m-settings').addEventListener('change', e => {
  const el = e.target.closest('[data-set]');
  if (el?.id === 'shell-sel') {
    if (el.value === 'custom') { $('#shell-custom-row').hidden = false; $('#shell-custom').focus(); return; }
    changeSetting('behavior.shell', el.value);
    return;
  }
  if (!el || el.classList.contains('segmented')) return;
  let v = el.type === 'checkbox' ? el.checked : parseVal(el.value, el.dataset.type);
  if (el.type === 'number') {
    const lo = +el.min, hi = +el.max;
    if (Number.isNaN(v)) v = getPath(DEFAULT_SETTINGS, el.dataset.set);
    v = Math.max(lo, Math.min(hi, v));
    el.value = v;
  }
  changeSetting(el.dataset.set, v);
});
$('#shell-custom').addEventListener('change', e => { if (e.target.value.trim()) changeSetting('behavior.shell', e.target.value.trim()); });

$('#btn-reset-settings').addEventListener('click', async () => {
  if (!(await confirmBox('Сбросить настройки?', 'Тема, терминал, подключение и поведение вернутся к значениям по умолчанию. Хосты останутся.', 'Сбросить'))) return;
  state.settings = structuredClone(DEFAULT_SETTINGS);
  setTheme(state.settings.theme, false);
  applySettings();
  syncSettingsForm();
  saveSettings();
  toast('Настройки сброшены');
});

function renderSchemes() {
  const list = [['ui', ['Как интерфейс']], ...Object.entries(SCHEMES)];
  $('#schemes').innerHTML = list.map(([id, sc]) => {
    let bg, fg, pal;
    if (id === 'ui') { bg = 'var(--bg)'; fg = 'var(--text)'; pal = SCHEMES.termora[5]; }
    else { bg = sc[1]; fg = sc[2]; pal = sc[5]; }
    const dots = [1, 2, 3, 4, 5, 6].map(i => `<i style="background:${pal[i + 8]}"></i>`).join('');
    return `<button type="button" class="scheme-card" data-scheme="${id}">
      <span class="sw" style="background:${bg};color:${fg}">user@host:~$<span class="dots">${dots}</span></span>
      <span class="nm">${esc(sc[0])}</span></button>`;
  }).join('');
}

function renderFonts() {
  const sel = $('#term-font');
  const cur = state.settings.term.fontFamily;
  const fonts = TERM_FONTS.includes(cur) ? TERM_FONTS : [cur, ...TERM_FONTS];
  sel.innerHTML = fonts.map(f => {
    const ok = f === cur || fontInstalled(f);
    return `<option value="${esc(f)}"${ok ? '' : ' disabled'}>${esc(f)}${BUNDLED_FONTS.has(f) ? ' (встроенный)' : ok ? '' : ' (не установлен)'}</option>`;
  }).join('');
}

/* Маленький терминал с примером текста, чтобы сразу видеть изменения. */
let preview = null;
function updatePreview() {
  const box = $('#term-preview');
  if (!box || box.closest('.set-sec').hidden || !$('#m-settings').classList.contains('active')) return;
  const o = termOptions();
  box.style.background = o.theme.background;
  if (!preview) {
    preview = { term: new Terminal({ ...o, disableStdin: true, rows: 7, cols: 80 }), fit: new FitAddon.FitAddon() };
    preview.term.loadAddon(preview.fit);
    preview.term.open(box);
    preview.term.write([
      '\x1b[1;32mroot@amethyst\x1b[0m:\x1b[1;34m~\x1b[0m$ ls -la /etc/nginx',
      'drwxr-xr-x  8 root root 4096 \x1b[1;34msites-enabled\x1b[0m   \x1b[1;32mstart.sh\x1b[0m   \x1b[1;31marchive.tar.gz\x1b[0m',
      '\x1b[33mwarning\x1b[0m: 3 updates   \x1b[36minfo\x1b[0m: uptime 41 days   \x1b[35mdebug\x1b[0m: ok',
      '\x1b[30;47m black \x1b[41m red \x1b[42m green \x1b[43m yellow \x1b[44m blue \x1b[45m magenta \x1b[46m cyan \x1b[0m',
      'Кириллица: Съешь же ещё этих мягких французских булок 0O 1lI',
      '\x1b[1;32mroot@amethyst\x1b[0m:\x1b[1;34m~\x1b[0m$ ',
    ].join('\r\n'));
  } else Object.assign(preview.term.options, o);
  requestAnimationFrame(() => { try { preview.fit.fit(); } catch (e) {} });
}

$('#mx-pick').addEventListener('click', async () => {
  try { const p = await API.PickImportFile(); if (p) $('#mx-path').value = p; } catch (e) { toast(errText(e), 'error'); }
});
$('#btn-import-moba').addEventListener('click', async () => {
  const btn = $('#btn-import-moba');
  btn.disabled = true;
  try {
    const r = await API.ImportMoba($('#mx-path').value.trim());
    await loadHosts();
    toast(r.added ? `Из MobaXterm добавлено: ${r.added}` + (r.skipped ? `, пропущено: ${r.skipped}` : '') : `Новых хостов нет (SSH-сессий найдено ${r.found})`);
    (r.warnings || []).slice(0, 3).forEach(w => toast(w, 'error'));
    if (r.added) closeModal('m-settings');
  } catch (e) { toast('Импорт не удался: ' + errText(e), 'error'); }
  btn.disabled = false;
});
$('#btn-import').addEventListener('click', async () => {
  const btn = $('#btn-import');
  btn.disabled = true;
  try {
    const r = await API.ImportTermora($('#tm-path').value.trim());
    await loadHosts();
    toast(r.added ? `Импортировано: ${r.added}` + (r.skipped ? `, пропущено (уже есть): ${r.skipped}` : '') : `Новых серверов нет (найдено ${r.found})`);
    (r.warnings || []).slice(0, 3).forEach(w => toast(w, 'error'));
      if (r.added) closeModal('m-settings');
  } catch (e) { toast('Импорт не удался: ' + errText(e), 'error'); }
  btn.disabled = false;
});

/* ---------------- запуск ---------------- */

async function waitForBackend() {
  for (let i = 0; i < 100; i++) {
    if (window.go?.main?.App && window.runtime) return true;
    await new Promise(r => setTimeout(r, 30));
  }
  return false;
}

(async function init() {
  renderThemes();
  renderHotkeys();
  setSidebarWidth(ls.get('sbw', 280));
  if (ls.get('sidebar', true) === false) setSidebar(false);
  if (!(await waitForBackend())) {
    toast('Интерфейс открыт без бэкенда, запустите AmethystSSH.exe', 'error');
    return;
  }
  API = window.go.main.App;
  RT = window.runtime;

  RT.EventsOn('term:data', onData);
  RT.EventsOn('term:closed', onClosed);
  RT.EventsOn('hostkey:ask', onHostKeyAsk);
  RT.EventsOn('check:result', onCheckResult);
  RT.EventsOn('check:done', onCheckDone);
  RT.EventsOn('host:os', onHostOS);
  RT.EventsOn('mon', onMon);
  RT.EventsOn('mon:off', onMonOff);
  RT.EventsOn('xfer:update', onXfer);
  RT.EventsOn('fs:closed', onFsClosed);
  RT.OnFileDrop?.(onExplorerDrop, false);

  RT.EventsOn('backup:done', onBackupDone);
  try { state.vault = await API.VaultStatus(); } catch (e) { state.vault = null; }
  if (state.vault?.locked) await showLock();
  try { state.vault = await API.VaultStatus(); } catch (e) {}
  try { state.settings = mergeSettings(DEFAULT_SETTINGS, await API.GetSettings()); } catch (e) { state.settings = structuredClone(DEFAULT_SETTINGS); }
  setTheme(state.settings.theme, false);
  renderSchemes();
  applySettings();
  applyRail();
  API.TermoraPath().then(p => { $('#tm-path').value = p; });
  API.MobaPaths().then(ps => { if (ps?.length) $('#mx-path').value = ps[0]; });
  API.ConfigDir().then(p => { $('#cfg-dir').textContent = p; $('#cfg-dir').title = p; });

  await document.fonts.load(`${state.settings.term.fontSize}px "IBM Plex Mono"`).catch(() => {});
  await loadHosts();
  renderSessTabs();
  if (state.settings.behavior.startLocal) openLocal();
  API.History().then(h => { state.hist = h || []; renderHistCount(); }).catch(() => {});
  if (API.Plugins) loadPluginList();
  offerVault();
})();
