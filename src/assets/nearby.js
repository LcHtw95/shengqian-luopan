// 省錢羅盤｜首頁「附近的實體通路」。這個檔只由 app.js 動態載入。
//
// 原則「動手才發生」：載入時不取定位、不查定位權限、不連第三方、不寫 localStorage。
//   使用者按了找附近的按鈕、選了地區、點了地圖上的數字或按「搜尋這個區域」之後，才下載那個位置所在方格與相鄰 8 格的店點檔
//   （固定九格，和半徑、格內位置無關；換半徑不產生新請求）。
// 座標只放在這個模組的記憶體裡：不寫進任何儲存空間、不放進網址、不放進事件。
// 門市名、地名是外部資料：一律經 esc() 或 textContent 輸出；列的主名稱用本站通路表的通路名稱。
//
// deps（app.js 傳入）：{ loadData, store, href, BASE, TODAY, SPA, owned, saveOwned, calm, emit, drain }
//   這個模組用得到的是 loadData、store、href、BASE、TODAY、SPA、owned、calm、emit；drain 是 game-ui.js 專用的，不要呼叫。
// 會發的事件：emit('luopan:place', { ch, cat })（展開清單的一個通路時；不帶座標、格子與門市名）。
// 會聽的事件：document 上的 luopan:prefs（查詢器的金額與篩選條件有變動，detail 是 { amount, owned, includeNew, noCondition }）、
//   luopan:owned（「我有這張」有變動）。
import { buildIndex, rank, validity, daysBetween, fmtMoney } from './engine.js';
import { esc, safeUrl, resultsList, placeSummary, bestFree, MAX_AMOUNT } from './render.js';
import { cellsAround, decodeCell, groupNearby, pickMarkers, densePoint, inTaiwan, fmtDistance } from './geo.js';

const RADII = [500, 1000, 2000, 5000];
const RADIUS_TEXT = { 500: '500 公尺', 1000: '1 公里', 2000: '2 公里', 5000: '5 公里' };
const FIRST_ROWS = 8; // 清單先顯示幾列，其餘收在「顯示其餘 n 個通路」
const MAX_MARKERS = 60; // 地圖最多畫幾個門市標記
const MAX_STORES = 10; // 展開一列時最多列幾間門市
const OLD_DAYS = 35; // 店點資料超過這麼多天就提醒
const SAY_GAP = 1200; // 兩句播報至少隔這麼久，後一句才不會蓋掉前一句
const SAY_MAX = 80;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const DEMO_AREA = 'taipei-main-station';

// ----- 跨頁保留的狀態（只在記憶體；單頁版換頁再回首頁時用它還原，重新整理就沒了） -----
const mem = {
  gesture: false, // 這一頁有過使用者的手勢（信任的 pointerdown、keydown 或 click）
  gpsUsed: false, // 這次瀏覽曾經定位成功過
  anchor: null, // 基準點 { kind: 'you'|'area'|'center', lat, lng, label, areaId, accuracy }
  points: null, // 九格裡的所有店點
  groups: null, // 目前半徑內依通路分組的結果
  index: null, // data/geo/index.json
  areas: null, // 地名表
  cells: new Map(), // 格子 → Promise<店點陣列>；失敗的不留
  site: null, // Promise<{ data, index, pending }>
  best: new Map(), // 通路 → { cardList, payList }
  expanded: new Set(), // 展開中的通路
  placeSent: new Set(), // 這次瀏覽已經發過 luopan:place 的通路
  showAll: false,
  current: null, // 地圖上選取的門市 { ch, i }
  extra: [], // 使用者按了「在地圖上顯示」、但不在預設那 60 個裡的門市
  tilesOff: false, // 程式派發的事件把「載入街道底圖」取消了：這一頁不載，但不寫入設定
  tilesFailed: false, // 底圖判定載不到之後不再自動重試，要使用者按「再試一次」或重新勾選
  seq: 0,
};

// 「動手才發生」：代管環境的熱重載片段會在重新載入後把欄位設回原值並派發非信任的 change。
// 沒有這個判斷，重新載入就會在使用者沒有任何動作的情況下自動下載格子、連到第三方圖磚。
const onGesture = (e) => {
  if (!e.isTrusted) return;
  mem.gesture = true;
  for (const t of GESTURES) document.removeEventListener(t, onGesture, true);
};
// click 也算：螢幕閱讀器的「啟動」只會產生信任的 click，沒有 pointerdown 或 keydown。程式呼叫的 el.click() 不是信任的事件，不會算進來
const GESTURES = ['pointerdown', 'keydown', 'click'];
for (const t of GESTURES) document.addEventListener(t, onGesture, true);
const handsOn = () => mem.gesture;

let ui = null; // 目前這次 init 的東西：{ root, deps, cfg, prefs, finder, ac, map, … }；destroy() 之後是 null

const $ = (sel) => ui?.root.querySelector(sel) || null;
const radiusText = (r) => RADIUS_TEXT[r] || `${r} 公尺`;

/** #nearby 的 data-* 轉成設定物件（也傳給 nearby-map.js）。 */
function readCfg(root, deps) {
  const d = root.dataset;
  const nums = (s) => String(s || '').split(',').map(Number);
  const num = (s, fallback) => (Number.isFinite(Number(s)) && s !== '' && s != null ? Number(s) : fallback);
  const b = nums(d.bounds);
  const c = nums(d.center);
  const contact = d.contact || '';
  return {
    geoVer: /^[0-9a-f]{1,40}$/.test(d.geoVer || '') ? d.geoVer : '',
    geoDate: /^\d{4}-\d{2}-\d{2}$/.test(d.geoDate || '') ? d.geoDate : '',
    fixture: d.fixture === '1',
    cellKm: num(d.cellKm, 10),
    areasChecked: d.areasChecked === '1',
    tiles: /^https:\/\/[^\s"'<>]+$/.test(d.tiles || '') ? d.tiles : '',
    tileAttr: d.tileAttr || '',
    tileAttrUrl: safeUrl(d.tileAttrUrl),
    tileCors: d.tileCors || '',
    tileMax: num(d.tileMax, 19),
    tileName: d.tileName || '',
    minZoom: num(d.minZoom, 7),
    maxZoom: num(d.maxZoom, 18),
    bounds: b.length === 4 && b.every(Number.isFinite) ? [[b[0], b[1]], [b[2], b[3]]] : [[21.7, 117.9], [26.5, 122.3]],
    center: c.length === 2 && c.every(Number.isFinite) ? c : [23.7, 121.0],
    zoom: num(d.zoom, 7),
    leaflet: /^[\w./-]+\/$/.test(d.leaflet || '') ? d.leaflet : 'assets/vendor/leaflet/',
    leafletVer: /^[\w.-]{1,20}$/.test(d.leafletVer || '') ? d.leafletVer : '',
    // 聯絡管道只接受 https 網址或 mailto: 加單一信箱（和建置端的檢查一致）
    contact: safeUrl(contact) || (/^mailto:[^\s"'<>?&]+@[^\s"'<>?&]+$/.test(contact) ? contact : ''),
    calm: !!deps.calm(), base: deps.BASE, spa: !!deps.SPA, areas: [],
  };
}

/** luopan.nearby：型別或值不對一律回到預設；v 不是 1 就整個當成預設值。 */
function readPrefs(store) {
  const p = { v: 1, radius: 1000, area: null, tiles: 'ask' };
  const raw = store.get('luopan.nearby', null);
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.v === 1) {
    if (RADII.includes(raw.radius)) p.radius = raw.radius;
    if (typeof raw.area === 'string' && ID_RE.test(raw.area)) p.area = raw.area;
    if (raw.tiles === 'on' || raw.tiles === 'off' || raw.tiles === 'ask') p.tiles = raw.tiles;
  }
  return p;
}
/** 只在使用者親手改了地區、範圍或底圖選擇時呼叫。只存地名 id、半徑與底圖選擇，不存座標。 */
const savePrefs = () => { const p = ui.prefs; ui.deps.store.set('luopan.nearby', { v: 1, radius: p.radius, area: p.area, tiles: p.tiles }); };

/** 查詢器的金額與篩選條件（luopan.finder）：附近清單沿用同一組。 */
function readFinder(deps) {
  const raw = deps.store.get('luopan.finder', {});
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return cleanFinder(s, Number(document.querySelector('#f-amount')?.defaultValue) || 1000);
}
function cleanFinder(s, fallback) {
  const ok = typeof s.amount === 'number' && Number.isFinite(s.amount) && s.amount >= 1 && s.amount <= MAX_AMOUNT;
  return { amount: ok ? Math.round(s.amount) : fallback, owned: s.owned === true, includeNew: s.includeNew === true, noCondition: s.noCondition === true };
}

function cleanAreas(doc) {
  const list = doc && doc.v === 1 && Array.isArray(doc.areas) ? doc.areas : [];
  return list.filter((a) => a && typeof a.id === 'string' && ID_RE.test(a.id) && typeof a.name === 'string' && a.name && a.name.length <= 30
    && typeof a.group === 'string' && Number.isFinite(a.lat) && Number.isFinite(a.lng) && inTaiwan(a.lat, a.lng))
    .map((a) => ({ id: a.id, name: a.name, group: a.group, lat: a.lat, lng: a.lng, kind: a.kind }));
}
const areaById = (id) => (id && mem.areas ? mem.areas.find((a) => a.id === id) || null : null);

// ----- 播報與訊息 -----
/** 給螢幕閱讀器的一句話（#n-status，role=status）。整份清單不放進 live region；兩句之間留間隔。 */
function say(text) {
  const my = ui;
  if (!my) return;
  const t = [...String(text)].slice(0, SAY_MAX).join('');
  const now = Date.now();
  const wait = Math.max(0, my.sayAt + SAY_GAP - now);
  my.sayAt = now + wait;
  const write = () => { const el = my.root.querySelector('#n-status'); if (my.alive && el) el.textContent = t; };
  if (!wait) write(); else later(write, wait);
}
function later(fn, ms) {
  const my = ui;
  const id = setTimeout(() => { my.timers.delete(id); if (my.alive) fn(); }, ms);
  my.timers.add(id);
  return id;
}

/**
 * 訊息框（#n-msg）。使用者按按鈕造成的錯誤把焦點移過去（focus: true），不用 role=alert；其餘只播報。
 * action：{ label, fn }，訊息裡的一顆按鈕。
 */
function showMsg({ title, body, action = null, focus = false }) {
  const box = $('#n-msg');
  if (!box) return;
  box.textContent = '';
  const h = document.createElement('h3');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = body;
  box.append(h, p);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-ghost';
    b.textContent = action.label;
    b.addEventListener('click', action.fn);
    const wrap = document.createElement('p');
    wrap.append(b);
    box.append(wrap);
  }
  box.hidden = false;
  if (focus) { box.focus({ preventScroll: true }); box.scrollIntoView({ block: 'nearest' }); }
}
/** 收起訊息框。焦點原本在訊息框裡（例如按了「再試一次」）就移到 to，不讓它掉回文件開頭。 */
function hideMsg(to) {
  const box = $('#n-msg');
  if (!box || box.hidden) return;
  const had = box.contains(document.activeElement);
  box.hidden = true;
  box.textContent = '';
  if (had) (to || $('#n-list-h'))?.focus({ preventScroll: true });
}

// ----- 資料 -----
const getJson = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
/** 店點資料的網址：一般版帶資料版本（v 參數），單頁版一律不帶查詢字串。 */
const versioned = (path) => ui.cfg.base + path + (ui.cfg.spa || !ui.cfg.geoVer ? '' : `?${new URLSearchParams({ v: ui.cfg.geoVer })}`);

/** 索引檔與地名表（同網域）。索引讀不到或格式不認得就丟例外；地名表讀不到只是沒有「選地區」。 */
function loadIndex() {
  if (mem.index) return Promise.resolve();
  const my = ui;
  return (my.indexing ||= Promise.all([
    getJson(versioned('data/geo/index.json')),
    getJson(versioned('data/geo/areas.json')).catch((e) => { console.warn('地名表載入失敗', e); return null; }),
  ]).then(([idx, areas]) => {
    if (!idx || idx.v !== 1) { const e = new Error('店點資料格式不認得'); e.format = true; throw e; }
    if (!(idx.cellE5 > 0) || !idx.cells || typeof idx.cells !== 'object' || !Array.isArray(idx.channels)) throw new Error('店點索引的內容不完整');
    mem.index = idx;
    mem.areas = cleanAreas(areas);
  }).finally(() => { my.indexing = null; }));
}

/** 一個格子的店點。網址只帶格子編號（一般版另帶資料版本），和半徑、格內位置無關。 */
function loadCell(key) {
  if (!mem.cells.has(key)) {
    const idx = mem.index;
    mem.cells.set(key, getJson(versioned(`data/geo/c/${key}.json`))
      .then((doc) => { if (!doc || doc.v !== 1) throw new Error('格子檔格式不認得'); return decodeCell(key, doc, idx.cellE5, idx.channels); })
      .catch((e) => { mem.cells.delete(key); throw e; }));
  }
  return mem.cells.get(key);
}

/** 卡片與通路資料（和查詢器共用同一次下載）。 */
function loadSite() {
  return (mem.site ||= ui.deps.loadData().then((data) => {
    const today = ui?.deps.TODAY;
    return {
      data,
      index: buildIndex(data.channels),
      noPage: new Set(data.noPage || []),
      // 換期提醒：有幾張卡的優惠全數到期（和查詢器上方那一則算法相同）
      pending: today ? data.cards.filter((c) => !(c.rewards || []).some((r) => validity(r, today) !== 'expired')).length : 0,
    };
  }).catch((e) => { mem.site = null; throw e; }));
}

/** 一個通路的排行，每個通路只算一次；查詢器的設定變了就整個清掉重算。 */
function bestFor(ch) {
  if (!mem.best.has(ch)) {
    const { data, index } = ui.site;
    const f = ui.finder;
    const owned = ui.deps.owned;
    const target = index.get(ch);
    const opts = { today: ui.deps.TODAY, amount: f.amount, includeNew: f.includeNew, noCondition: f.noCondition, owned: f.owned && owned.size ? owned : null };
    mem.best.set(ch, {
      target,
      cardList: rank(data.cards, target, opts),
      payList: rank(data.payments, target, { ...opts, owned: null }),
    });
  }
  return mem.best.get(ch);
}
const ownedOnly = () => ui.finder.owned && ui.deps.owned.size > 0;

// ----- 基準點 -----
const radiusNow = () => { const v = Number($('#n-radius')?.value); return RADII.includes(v) ? v : 1000; };
const whereText = (a) => (a.kind === 'you' ? '你附近' : a.kind === 'area' ? `${a.label}一帶` : '地圖中心');

/** 換一個基準點：清單收合、訊息收起，下載九格後重畫。 */
function setAnchor(a) {
  mem.anchor = a;
  mem.expanded.clear();
  mem.showAll = false;
  mem.current = null;
  mem.extra = [];
  syncLast();
  return show({ announce: true, fit: true });
}

function anchorArea(id, { save }) {
  const a = areaById(id);
  if (!a) return;
  const sel = $('#n-area');
  if (sel && sel.value !== a.id) sel.value = a.id;
  ui.pendingArea = null;
  if (save && ui.prefs.area !== a.id) { ui.prefs.area = a.id; savePrefs(); }
  setAnchor({ kind: 'area', lat: a.lat, lng: a.lng, label: a.name, areaId: a.id, accuracy: 0 });
}

/** 「上次選的：{地名}」：設定裡記的地區還在地名表裡、而且不是目前的基準點時顯示。 */
function syncLast() {
  const btn = $('#n-last');
  if (!btn) return;
  const a = areaById(ui.pendingArea || ui.prefs.area);
  const show = !!a && mem.anchor?.areaId !== a.id;
  btn.hidden = !show;
  if (a) { btn.textContent = `上次選的：${a.name}`; btn.dataset.area = a.id; }
}

function syncLocateBtn() {
  const btn = $('#n-locate');
  if (!btn) return;
  btn.textContent = ui.locating ? '定位中…' : mem.gpsUsed ? '重新定位' : '用我的位置找附近';
  // 不用 disabled：焦點才不會掉
  if (ui.locating) btn.setAttribute('aria-disabled', 'true'); else btn.removeAttribute('aria-disabled');
}

/** 取一次位置（不用 watchPosition）。只在使用者按了按鈕時呼叫。 */
function locate() {
  const my = ui;
  if (!my || my.locating || !navigator.geolocation) return;
  my.locating = true;
  syncLocateBtn();
  hideMsg($('#n-locate'));
  say('正在取得你的位置…');
  const done = () => { my.locating = false; if (my.alive) syncLocateBtn(); };
  const retry = { label: '再試一次', fn: () => locate() };
  navigator.geolocation.getCurrentPosition((pos) => {
    done();
    const lat = pos?.coords?.latitude;
    const lng = pos?.coords?.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      if (my.alive) showMsg({ title: '目前取不到位置', body: '裝置沒有回報位置。請確認裝置的定位功能已開啟，或改選地區。', action: retry, focus: true });
      return;
    }
    if (!inTaiwan(lat, lng)) {
      // 不在台灣：不下載任何格子、不載圖磚
      if (my.alive) showMsg({ title: '你的位置不在台灣', body: '本站只收錄台灣的實體門市。也可能是定位不準，可以改選地區。人在國外的話，可以用上面的查詢器搜尋「日本」「海外」看海外消費的回饋。', focus: true });
      return;
    }
    mem.gpsUsed = true;
    const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 0;
    const a = { kind: 'you', lat, lng, label: '你的位置', areaId: null, accuracy };
    if (my.alive) { syncLocateBtn(); setAnchor(a); } else mem.anchor = a; // 等待期間換了頁：記在記憶體，回首頁時還原
  }, (err) => {
    done();
    if (!my.alive) return;
    const code = err?.code;
    if (code === 3) showMsg({ title: '定位花太久了', body: '等了 10 秒還沒有取得位置，可能是訊號不好，或裝置的定位功能沒開。可以再試一次，或改選地區。', action: retry, focus: true });
    else if (code === 2) showMsg({ title: '目前取不到位置', body: '裝置沒有回報位置。請確認裝置的定位功能已開啟，或改選地區。', action: retry, focus: true });
    else showMsg({ title: '沒有取得位置', body: `瀏覽器沒有提供位置：可能是你沒有允許，或這個環境沒有開放定位。這完全沒問題，你可以選地區、點地圖上的數字${$('#n-demo') ? '、先用台北車站示範' : ''}，或直接用上面的查詢器。之後想改用定位，請到瀏覽器的網站設定把「位置」改成允許，再按一次「用我的位置找附近」。`, focus: true });
  }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
}

/** 依目前的基準點下載九格（只取索引裡有的），再依半徑分組、畫清單與地圖。 */
async function show({ announce = true, fit = true } = {}) {
  const my = ui;
  if (!my || !mem.anchor) return;
  const seq = ++mem.seq;
  const stale = () => !my.alive || seq !== mem.seq;
  const failed = (format) => {
    if (stale()) return;
    if (format) { showMsg({ title: '店點資料格式已更新', body: '請重新整理頁面。' }); say('店點資料格式已更新，請重新整理頁面。'); return; }
    showMsg({ title: '附近店點的資料載入失敗', body: '請檢查網路後再試一次。上面的查詢器不受影響。', action: { label: '再試一次', fn: () => show({ announce, fit }) } });
    say('附近店點的資料載入失敗，請檢查網路後再試一次。');
  };
  try { await loadIndex(); } catch (e) { console.warn(e); failed(e?.format === true); return; }
  if (stale()) return;
  fillAreas();
  const a = mem.anchor;
  const keys = cellsAround(a.lat, a.lng, mem.index.cellE5).filter((k) => Object.hasOwn(mem.index.cells, k));
  ensureMap();
  let parts;
  try {
    const [site, ...cells] = await Promise.all([loadSite(), ...keys.map(loadCell)]);
    my.site = site;
    parts = cells;
  } catch (e) { console.warn(e); failed(false); return; }
  if (stale()) return;
  mem.points = parts.flat();
  compute({ announce, fit });
}

/** 依半徑重算（資料已經在記憶體，不產生任何網路請求），重畫清單、摘要與地圖。 */
function compute({ announce = false, fit = false } = {}) {
  const a = mem.anchor;
  if (!ui || !a || !mem.points || !ui.site) return;
  const r = radiusNow();
  const known = ui.site.index;
  mem.groups = groupNearby(mem.points, a, r).filter((g) => ID_RE.test(g.ch) && known.has(g.ch) && !known.get(g.ch).isCategory);
  mem.extra = [];
  if (mem.current && !mem.groups.some((g) => g.ch === mem.current.ch && g.items[mem.current.i])) mem.current = null;
  renderSummary();
  renderList();
  syncMap({ fit });
  const groups = mem.groups;
  if (!groups.length) {
    const bigger = r < 5000 ? {
      label: '擴大到 5 公里',
      fn: () => {
        const sel = $('#n-radius');
        if (sel) sel.value = '5000';
        ui.prefs.radius = 5000;
        savePrefs();
        compute({ announce: true, fit: true });
        // 按鈕按完就不見了：有結果就把焦點移到清單標題，還是沒有就留在訊息上
        if (mem.groups?.length) $('#n-list-h')?.focus({ preventScroll: true }); else $('#n-msg')?.focus({ preventScroll: true });
      },
    } : null;
    showMsg({ title: '這個範圍內沒有本站收錄的門市', body: `這不代表附近沒有店，可能只是${ui.cfg.fixture ? '示範資料沒有放這一帶' : ' OpenStreetMap 還沒有資料'}，或那些店不在本站收錄的通路裡。`, action: bigger });
    if (announce) say(`${whereText(a)} ${radiusText(r)}內沒有本站收錄的門市。`);
  } else {
    hideMsg();
    if (announce) {
      const n = groups.length;
      const m = groups.reduce((s, g) => s + g.count, 0);
      const first = groups[0];
      const head = `${whereText(a)} ${radiusText(r)}內有 ${n} 個通路、${m} 間門市`;
      say(a.kind === 'you' ? `${head}，最近的是 ${known.get(first.ch).name}，${first.nearest.dir} ${fmtDistance(first.nearest.d)}。` : `${head}。`);
    }
  }
  applyTiles({ announce });
}

// ----- 清單 -----
function renderSummary() {
  const el = $('#n-summary');
  const a = mem.anchor;
  if (!el || !a) return;
  const r = radiusNow();
  const groups = mem.groups || [];
  const f = ui.finder;
  const s = [];
  if (!groups.length) {
    s.push(`${whereText(a)} ${radiusText(r)}內沒有本站收錄的門市。`);
  } else {
    const m = groups.reduce((x, g) => x + g.count, 0);
    const from = a.kind === 'you' ? '距離是直線距離。' : `距離從${a.kind === 'area' ? a.label : '地圖中心'}起算，是直線距離。`;
    s.push(`${whereText(a)} ${radiusText(r)}內有 ${groups.length} 個通路、${m} 間門市。${from}`);
    s.push(`回饋率依本站收錄的 ${ui.site.data.cards.length} 張卡整理，依距離排序；展開一列可以看金額估算（沿用上面查詢器的金額與篩選，目前是 ${fmtMoney(f.amount)}）。`);
    s.push('回饋是依通路整理的，個別門市不一定適用；不必為了回饋多買。');
    if (ownedOnly()) s.push(`只比較你勾選的 ${ui.deps.owned.size} 張卡。`);
    if (m > MAX_MARKERS && ui.map) s.push(`地圖只標出 ${MAX_MARKERS} 間（每個通路最近的一間優先），清單是完整的。`);
  }
  if (a.kind === 'you' && a.accuracy > 1000) s.push(`定位誤差約 ${(a.accuracy / 1000).toFixed(1)} 公里，距離僅供參考。想更準可以改選地區。`);
  el.textContent = s.join('');
  // 換期提醒：首頁上方那一則在手機上、還沒有排行時是收起來的，所以清單自己帶一則（放在出處下面、清單上面）
  let pend = $('#n-pending');
  const n = groups.length ? ui.site.pending : 0;
  if (n && !pend) {
    pend = document.createElement('p');
    pend.id = 'n-pending';
    pend.className = 'n-pending small';
    ($('#n-attr') || el).after(pend);
  }
  if (pend) { pend.hidden = !n; pend.textContent = n ? `換期提醒：目前的排行不含 ${n} 張優惠已到期、新一期還在查核的卡。` : ''; }
}

function rowHtml(g) {
  const { index } = ui.site;
  const c = index.get(g.ch);
  const cat = index.get(c.category);
  const b = bestFor(g.ch);
  const open = mem.expanded.has(g.ch);
  const cur = mem.current?.ch === g.ch;
  const note = (mem.index.channels.find((x) => x && x.id === g.ch) || {}).note;
  const meta = [cat ? cat.name : '', `範圍內 ${g.count} 間門市`, g.nearest.branch ? `最近的是${g.nearest.branch}` : ''].filter(Boolean).join('・');
  const sum = placeSummary(b.cardList, { kind: 'card', target: b.target, channelName: (id) => index.get(id)?.name || '', ownedOnly: ownedOnly() });
  return `<li class="n-row" data-ch="${esc(g.ch)}" data-cat="${esc(c.category || '')}"${cur ? ' aria-current="true"' : ''}>
  <h4><button type="button" class="n-row-btn" aria-expanded="${open}" aria-controls="n-d-${esc(g.ch)}"><span class="n-name">${esc(c.name)}</span><span class="n-dist">${esc(fmtDistance(g.nearest.d))}・${esc(g.nearest.dir)}</span></button></h4>
  <p class="n-meta">${esc(meta)}</p>
  ${typeof note === 'string' && note ? `<p class="n-note">${esc(note)}</p>` : ''}
  <div class="n-best">${sum}</div>
  <div class="n-detail" id="n-d-${esc(g.ch)}"${open ? '' : ' hidden'}>${open ? detailHtml(g) : ''}</div>
</li>`;
}

/** 展開一列的內容：這裡才有金額估算，旁邊有條件與提醒。 */
function detailHtml(g) {
  const { index, noPage } = ui.site;
  const cfg = ui.cfg;
  const c = index.get(g.ch);
  const b = bestFor(g.ch);
  const f = ui.finder;
  const channelName = (id) => index.get(id)?.name || '';
  const href = ui.deps.href;
  const base = { today: ui.deps.TODAY, amount: f.amount, target: b.target, channelName, heading: 'h6' };
  const cards = resultsList(b.cardList.slice(0, 3), { ...base, kind: 'card', ownerHref: (id) => href(`cards/${id}/`), free: bestFree(b.cardList) });
  // 支付工具連到支付頁的該段落（單頁版的網址只有路由，不能再接錨點）
  const pays = b.payList.length ? resultsList(b.payList.slice(0, 2), { ...base, kind: 'payment', ownerHref: (id) => href('payments/') + (cfg.spa ? '' : `#${id}`), free: bestFree(b.payList) }) : '';
  const stores = g.items.slice(0, MAX_STORES).map((it, i) => {
    const name = it.branch || '未命名門市';
    const btn = ui.map ? `<button type="button" class="btn-ghost n-show" data-i="${i}" aria-label="在地圖上顯示${esc(c.name)}${esc(it.branch || '')}">在地圖上顯示</button>` : '';
    let link = '';
    if (it.manual) {
      // 站方人工標註的點不是 OpenStreetMap 資料：回報連結指向本站的聯絡管道（示範資料不輸出任何外部連結）
      link = '<span class="tag">本站人工標註</span>' + (!cfg.fixture && cfg.contact
        ? ` <a href="${esc(cfg.contact)}"${cfg.contact.startsWith('https://') ? ' target="_blank" rel="noopener"' : ''}>回報這個位置有誤</a>` : '');
    } else if (!cfg.fixture) {
      // 帶過去的是這間門市的座標，不是使用者的
      const la = it.lat.toFixed(5);
      const lo = it.lng.toFixed(5);
      link = `<a href="https://www.openstreetmap.org/?mlat=${la}&amp;mlon=${lo}#map=19/${la}/${lo}" target="_blank" rel="noopener" aria-label="在 OpenStreetMap 網站開啟這間門市的位置（外部網站）">在 OpenStreetMap 查看或回報 ↗</a>`;
    }
    return `<li><span class="n-store"><span class="n-store-name">${esc(name)}</span><span class="muted">${esc(fmtDistance(it.d))}・${esc(it.dir)}</span></span><span class="n-store-act">${btn}${link}</span></li>`;
  }).join('');
  const rest = g.items.length - MAX_STORES;
  const page = noPage.has(g.ch) ? '' : `<p><a href="${esc(href(`channels/${g.ch}/`))}">看${esc(c.name)}的完整排行與會員疊加攻略 →</a></p>`;
  const remind = cfg.fixture
    ? '這些是示範用的虛構店點。回饋是依通路整理的，個別門市是否適用，請以官方公告與結帳通路為準。'
    : '門市位置來自 OpenStreetMap，可能已經搬遷或歇業，也不是完整的門市清單。回饋是依通路整理的，個別門市（例如百貨專櫃、車站與機場門市、加盟店）是否適用，請以官方公告與結帳通路為準。請依自己的需要消費，不要為了回饋而超額消費。點「在 OpenStreetMap 查看或回報」會連到 OpenStreetMap 網站，並把這間門市的位置（不是你的位置）帶過去。';
  return `<h5>信用卡估算回饋前 3 名</h5>
<p class="muted small">依消費 ${esc(fmtMoney(f.amount))} 估算，沿用上面查詢器的金額與篩選。</p>
${cards}
${pays ? `<h5>支付工具本身的回饋</h5>${pays}` : ''}
<h5>範圍內的門市</h5>
<ul class="n-stores">${stores}</ul>
${rest > 0 ? `<p class="muted small">另有 ${rest} 間</p>` : ''}
${page}
<p class="muted small n-remind">${remind}</p>`;
}

/** 重畫整份清單。保留展開的列與它們裡面已經展開的條件；焦點原本在某一列的按鈕上就還給它。 */
function renderList() {
  const list = $('#n-list');
  const more = $('#n-more');
  if (!list) return;
  const groups = mem.groups || [];
  const openConds = new Map();
  for (const li of list.querySelectorAll('.n-row')) {
    const owners = [...li.querySelectorAll('.result')].filter((r) => r.querySelector('details.cond')?.open).map((r) => r.dataset.owner);
    if (owners.length) openConds.set(li.dataset.ch, new Set(owners));
  }
  const focused = list.contains(document.activeElement) ? document.activeElement.closest('.n-row')?.dataset.ch : null;
  const shown = mem.showAll ? groups : groups.slice(0, FIRST_ROWS);
  list.innerHTML = shown.map(rowHtml).join('');
  for (const li of list.querySelectorAll('.n-row')) {
    const set = openConds.get(li.dataset.ch);
    if (set) for (const r of li.querySelectorAll('.result')) if (set.has(r.dataset.owner)) { const d = r.querySelector('details.cond'); if (d) d.open = true; }
    if (focused && li.dataset.ch === focused) li.querySelector('.n-row-btn')?.focus({ preventScroll: true });
  }
  if (more) {
    const rest = groups.length - shown.length;
    more.hidden = rest <= 0;
    more.textContent = rest > 0 ? `顯示其餘 ${rest} 個通路` : '';
  }
}

const rowOf = (ch) => [...(ui?.root.querySelectorAll('#n-list .n-row') || [])].find((li) => li.dataset.ch === ch) || null;
const groupOf = (ch) => (mem.groups || []).find((g) => g.ch === ch) || null;

/** 展開或收合一列。展開時才產生內容，並發 luopan:place（同一個通路每次瀏覽只發一次；不帶座標、格子與門市名）。 */
function toggleRow(li, open) {
  const ch = li.dataset.ch;
  const g = groupOf(ch);
  const btn = li.querySelector('.n-row-btn');
  const det = li.querySelector('.n-detail');
  if (!g || !btn || !det) return;
  btn.setAttribute('aria-expanded', String(open));
  if (open) {
    mem.expanded.add(ch);
    det.innerHTML = detailHtml(g);
    det.hidden = false;
    if (!mem.placeSent.has(ch)) { mem.placeSent.add(ch); ui.deps.emit('luopan:place', { ch, cat: li.dataset.cat || '' }); }
    // 地圖上標出這個通路最近的那一間（不搬動地圖）
    if (!mem.current || mem.current.ch !== ch) markCurrent(ch, 0, { pan: false });
  } else {
    mem.expanded.delete(ch);
    det.hidden = true;
    det.textContent = '';
    if (mem.current?.ch === ch) markCurrent(null);
  }
}

/** 清單與地圖同步：哪一間門市是目前選取的。 */
function markCurrent(ch, i = 0, { pan = true } = {}) {
  mem.current = ch ? { ch, i } : null;
  for (const li of ui.root.querySelectorAll('#n-list .n-row')) {
    if (ch && li.dataset.ch === ch) li.setAttribute('aria-current', 'true'); else li.removeAttribute('aria-current');
  }
  if (!ui.map) return;
  if (ch && !markers().some((m) => m.ch === ch && m.i === i)) { mem.extra.push({ ch, i }); if (mem.extra.length > 10) mem.extra.shift(); }
  ui.map.setStores(markers());
  ui.map.select(ch, i, { pan });
}

/** 點了地圖上的標記：對應的列展開、標成目前這一列、捲到可見處。 */
function pick(ch, i) {
  const g = groupOf(ch);
  if (!g) return;
  if (!rowOf(ch)) { mem.showAll = true; renderList(); }
  const li = rowOf(ch);
  if (!li) return;
  if (!mem.expanded.has(ch)) toggleRow(li, true);
  markCurrent(ch, i, { pan: false });
  li.scrollIntoView({ block: 'nearest' });
}

// ----- 地圖 -----
/** 要畫在地圖上的門市：每個通路最近的一間優先，最多 60 個，加上使用者另外指定要看的。 */
function markers() {
  const groups = mem.groups || [];
  if (!ui?.site || !mem.index) return [];
  const abbr = new Map(mem.index.channels.filter((c) => c && typeof c.id === 'string').map((c) => [c.id, typeof c.abbr === 'string' ? c.abbr : '']));
  const picked = pickMarkers(groups, MAX_MARKERS);
  for (const x of mem.extra) {
    const it = groupOf(x.ch)?.items[x.i];
    if (it && !picked.some((m) => m.ch === x.ch && m.i === x.i)) picked.push({ ch: x.ch, i: x.i, lat: it.lat, lng: it.lng, branch: it.branch, d: it.d });
  }
  return picked.map((m) => {
    const name = ui.site.index.get(m.ch)?.name || '';
    return { ch: m.ch, i: m.i, lat: m.lat, lng: m.lng, abbr: abbr.get(m.ch) || [...name].slice(0, 2).join(''), title: `${name}${m.branch ? ` ${m.branch}` : ''}，${fmtDistance(m.d)}` };
  });
}

function syncMap({ fit = true } = {}) {
  const map = ui?.map;
  const a = mem.anchor;
  if (!map || !a || !mem.groups) return;
  map.setAnchor({ lat: a.lat, lng: a.lng, radius: radiusNow(), label: a.label, accuracy: a.kind === 'you' ? a.accuracy : 0, fit });
  map.setStores(markers());
  if (mem.current) map.select(mem.current.ch, mem.current.i, { pan: false });
}

/** 瀏覽器閒置、地圖進入可視範圍，或使用者已經動手時才載入地圖程式（站內附的 Leaflet）。失敗就只剩清單。 */
function ensureMap() {
  const my = ui;
  if (!my || my.mapFailed) return null;
  if (my.mapPromise) return my.mapPromise;
  const el = my.root.querySelector('#n-map');
  if (!el) return null;
  my.io?.disconnect();
  const hooks = {
    onPick: (ch, i) => { if (my.alive) pick(ch, i); },
    onBubble: (g) => { if (my.alive) bubble(g); },
    onMoved: (m) => { const b = my.root.querySelector('#n-search-here'); if (my.alive && b) b.hidden = !m.canSearch; },
    onTiles: (state) => { if (my.alive) tilesState(state); },
  };
  my.mapPromise = Promise.all([import('./nearby-map.js'), loadIndex().catch(() => null)])
    .then(([m]) => m.createMap(el, { ...my.cfg, areas: mem.areas || [] }, hooks))
    .then((map) => {
      if (!my.alive) { map.remove(); return null; }
      my.map = map;
      if (mem.index) map.setOverview(mem.index);
      if (mem.anchor && mem.groups && my.site) { renderSummary(); renderList(); syncMap({ fit: true }); applyTiles({ announce: false }); }
      return map;
    })
    .catch((e) => {
      console.warn('地圖程式載入失敗', e);
      if (!my.alive) return null;
      my.mapFailed = true;
      // 地圖區收起來（連同只對地圖有意義的元件），其餘功能照常
      for (const x of my.root.querySelectorAll('#n-map, .n-mapwrap > .skip, #n-tiles-ask, .n-fixture-tag, #n-search-here, .n-tiles, #n-tiles-note')) x.hidden = true;
      my.root.querySelector('.n-body')?.classList.add('no-map');
      setNote('地圖程式載入失敗，改用清單顯示。定位、選地區與回饋資訊都不受影響。');
      return null;
    });
  return my.mapPromise;
}

/** 點了總覽泡泡：合併過的大泡泡 → 放大；最細的一格 → 以那一格裡門市最集中處的一間當基準點（不取使用者的位置）。 */
async function bubble(g) {
  const my = ui;
  if (!g || !my?.map || !mem.index) return;
  if (!g.finest) { my.map.fitBox(g); return; }
  const key = g.cells?.[0];
  if (!key || !Object.hasOwn(mem.index.cells, key)) return;
  let pts;
  try { pts = await loadCell(key); } catch (e) {
    console.warn(e);
    if (my.alive) { showMsg({ title: '附近店點的資料載入失敗', body: '請檢查網路後再試一次。上面的查詢器不受影響。', action: { label: '再試一次', fn: () => bubble(g) } }); say('附近店點的資料載入失敗，請檢查網路後再試一次。'); }
    return;
  }
  if (!my.alive) return;
  const p = densePoint(pts) || { lat: g.lat, lng: g.lng };
  setAnchor({ kind: 'center', lat: p.lat, lng: p.lng, label: '地圖中心', areaId: null, accuracy: 0 });
}

// ----- 底圖同意 -----
const saveData = () => navigator.connection?.saveData === true;
/** 目前的底圖選擇：'on'、'off' 或 'ask'（還沒明確選過）。程式派發的取消勾選只在這一頁當成 off，不寫入。 */
const tilesChoice = () => (mem.tilesOff ? 'off' : ui.prefs.tiles);
/** 還沒選過、而且這次瀏覽定位成功過：先問，使用者按「載入底圖」才連出去。 */
const mustAsk = () => !!ui.cfg.tiles && tilesChoice() === 'ask' && mem.gpsUsed && !saveData();
function tilesWanted() {
  if (!ui.cfg.tiles) return false;
  const t = tilesChoice();
  if (t !== 'ask') return t === 'on';
  // 還沒選過：基準點不涉及本人位置時載入；定位過就不自動載入。節省流量時一律不載入
  return !mem.gpsUsed && !saveData();
}
/** 勾選框顯示的是「目前要不要底圖」。 */
function syncTilesBox() {
  const box = $('#n-tiles');
  if (box) box.checked = tilesWanted();
}
function setNote(text, action = null) {
  const el = $('#n-map-note');
  if (!el) return;
  el.textContent = text || '';
  if (text && action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-ghost';
    b.textContent = action.label;
    b.addEventListener('click', action.fn);
    el.append(' ', b);
  }
  el.hidden = !text;
}
/** 地圖上方的一行說明：底圖載不到、節省流量、或目前是簡圖。 */
function syncNote() {
  const my = ui;
  if (!my || my.mapFailed) return;
  if (!my.map) { setNote(''); return; }
  if (mem.tilesFailed && tilesWanted()) {
    setNote('街道底圖載不到（可能是網路或瀏覽器的阻擋）。門市位置與距離仍然正確，下方清單不受影響。', {
      label: '再試一次',
      fn: () => { mem.tilesFailed = false; setNote(''); my.map?.retryTiles(); my.root.querySelector('#n-map')?.focus({ preventScroll: true }); },
    });
    return;
  }
  if (!mem.anchor || my.tilesShown || mustAsk()) { setNote(''); return; }
  if (my.cfg.tiles && tilesChoice() === 'ask' && saveData()) { setNote('你的瀏覽器開啟了節省流量，預設不載入街道底圖，可以自己勾選。'); return; }
  setNote(tilesWanted() ? '' : '簡圖：沒有街道底圖，只顯示相對位置與範圍圈。');
}

/** 有基準點之後，依設定與「這次瀏覽有沒有定位過」決定載不載底圖、要不要顯示詢問列。 */
function applyTiles({ announce = false } = {}) {
  const my = ui;
  if (!my?.map || !mem.anchor) { syncTilesBox(); return; }
  const ask = $('#n-tiles-ask');
  const need = mustAsk();
  if (ask) {
    const was = !ask.hidden;
    ask.hidden = !need;
    // 詢問列出現時播報一次，不搶焦點
    if (need && !was && announce) say('要不要載入街道底圖？選項在地圖上方。');
  }
  syncTilesBox();
  const want = tilesWanted();
  if (!want) { my.tilesShown = false; my.map.setTiles(false); } else if (!mem.tilesFailed) { my.tilesShown = true; my.map.setTiles(true); }
  syncNote();
}

function tilesState(state) {
  const my = ui;
  if (state === 'failed') {
    mem.tilesFailed = true;
    my.tilesShown = false;
    syncNote();
    say('街道底圖載不到，改用簡圖顯示。');
  } else if (state === 'on') {
    mem.tilesFailed = false;
    my.tilesShown = true;
    syncNote();
  } else if (state === 'loading') {
    my.tilesShown = true;
    syncNote();
  } else if (state === 'off') {
    my.tilesShown = false;
    syncNote();
  }
}

/** 使用者明確選了要不要底圖（詢問列的兩顆按鈕，或親手勾選、取消勾選）：寫入設定並立刻套用。 */
function chooseTiles(on, { focusMap = false } = {}) {
  const my = ui;
  my.prefs.tiles = on ? 'on' : 'off';
  mem.tilesOff = false;
  mem.tilesFailed = false;
  savePrefs();
  const ask = $('#n-tiles-ask');
  if (ask) ask.hidden = true;
  syncTilesBox();
  if (my.map) {
    my.tilesShown = on;
    my.map.setTiles(on);
    // 詢問列收起後按鈕會消失：把焦點移到地圖，不讓它掉回文件開頭
    if (focusMap) $('#n-map')?.focus({ preventScroll: true });
  }
  syncNote();
}

// ----- 初始化 -----
/** 用地名表填「選地區」（依縣市分組；名稱用 textContent 放入）。重複呼叫只填一次。 */
function fillAreas() {
  const my = ui;
  const sel = $('#n-area');
  if (!my || my.areasFilled || !mem.areas) return;
  my.areasFilled = true;
  const field = sel?.closest('.field');
  if (!sel || !mem.areas.length) {
    // 沒有地名表：不留選了沒反應的選單與示範鈕
    if (field) field.hidden = true;
    const demo = $('#n-demo');
    if (demo) demo.hidden = true;
    return;
  }
  const label = my.root.querySelector('label[for="n-area"]');
  if (label) label.textContent = my.cfg.areasChecked ? '選地區' : '選地區（位置為近似值）';
  const groups = new Map();
  for (const a of mem.areas) { if (!groups.has(a.group)) groups.set(a.group, []); groups.get(a.group).push(a); }
  const frag = document.createDocumentFragment();
  for (const [name, list] of groups) {
    const og = document.createElement('optgroup');
    og.label = name;
    for (const a of list) og.append(new Option(a.name, a.id));
    frag.append(og);
  }
  sel.append(frag);
  if (mem.anchor?.areaId && areaById(mem.anchor.areaId)) sel.value = mem.anchor.areaId;
  const demo = $('#n-demo');
  if (demo && !areaById(DEMO_AREA)) demo.hidden = true;
  syncLast();
}

/**
 * 初始化附近區塊。el 是 #nearby；可重複呼叫（單頁版回到首頁時，el 是新的元素）。
 * 載入時不連第三方、不要求定位權限、不寫 localStorage。
 */
export async function init(el, deps) {
  destroy();
  const my = ui = {
    root: el, deps, cfg: readCfg(el, deps), prefs: readPrefs(deps.store), finder: readFinder(deps), site: null,
    ac: new AbortController(), timers: new Set(), alive: true, sayAt: 0,
    map: null, mapPromise: null, mapFailed: false, tilesShown: false, io: null, idle: 0, idleKind: '',
    locating: false, pendingArea: null, areasFilled: false, indexing: null,
  };
  const on = (target, type, fn, opts) => target?.addEventListener(type, fn, { ...opts, signal: my.ac.signal });
  const cfg = my.cfg;

  // 還原上次選的範圍與底圖選擇（只改畫面，不寫入）
  const radius = $('#n-radius');
  if (radius) radius.value = String(my.prefs.radius);
  syncTilesBox();
  syncLocateBtn();

  // 沒有定位功能，或不是安全連線：不留按了沒反應的定位鈕，說明換成不支援的版本（底圖那一段與「了解詳情」保留）
  if (!navigator.geolocation || !window.isSecureContext) {
    const btn = $('#n-locate');
    if (btn) btn.hidden = true;
    const loc = $('#n-privacy-loc');
    if (loc) loc.textContent = `這個瀏覽器不支援定位，請選地區、點地圖上的數字，或用上面的查詢器。選了地區或點了地圖之後，為了下載那一帶的店點檔，本站主機看得出你查的是哪一個約 ${cfg.cellKm} 公里見方的方格。`;
  }

  // 店點資料超過 35 天：在出處後面加一句
  const attr = $('#n-attr');
  const age = cfg.geoDate ? daysBetween(cfg.geoDate, deps.TODAY) : 0;
  if (attr && age > OLD_DAYS && !$('#n-old')) {
    const s = document.createElement('span');
    s.id = 'n-old';
    s.textContent = `店點資料是 ${age} 天前的，新開或歇業的門市可能沒有反映。`;
    attr.append(s);
  }

  // 「了解詳情」：單純跳到錨點不會自己展開，這裡把詳細說明打開並把焦點移到它的標題
  on(my.root.querySelector('#n-privacy a[href="#n-privacy-more"]'), 'click', (e) => {
    const d = $('#n-privacy-more');
    if (!d) return;
    e.preventDefault();
    d.open = true;
    const s = d.querySelector('summary');
    s?.focus({ preventScroll: true });
    (s || d).scrollIntoView({ block: 'nearest', behavior: deps.calm() ? 'auto' : 'smooth' });
  });

  // 按鈕只聽 click：本來就要使用者按
  on($('#n-locate'), 'click', () => locate());
  on($('#n-demo'), 'click', () => anchorArea(DEMO_AREA, { save: false }));
  on($('#n-last'), 'click', (e) => {
    const id = e.currentTarget.dataset.area;
    $('#n-area')?.focus({ preventScroll: true }); // 按鈕按完會收起來
    anchorArea(id, { save: true });
  });
  on($('#n-search-here'), 'click', (e) => {
    const c = my.map?.center();
    if (!c) return;
    e.currentTarget.hidden = true;
    $('#n-map')?.focus({ preventScroll: true });
    setAnchor({ kind: 'center', lat: c.lat, lng: c.lng, label: '地圖中心', areaId: null, accuracy: 0 });
  });
  on($('#n-tiles-yes'), 'click', () => chooseTiles(true, { focusMap: true }));
  on($('#n-tiles-no'), 'click', () => chooseTiles(false, { focusMap: true }));
  on($('#n-more'), 'click', () => {
    const before = my.root.querySelectorAll('#n-list .n-row').length;
    mem.showAll = true;
    renderList();
    my.root.querySelectorAll('#n-list .n-row')[before]?.querySelector('.n-row-btn')?.focus({ preventScroll: true });
  });

  // 三個欄位的 change：這一頁還沒有過使用者的手勢時（代管環境重新載入後由程式還原的值），只更新畫面，不設基準點、不下載、不寫入
  on($('#n-area'), 'change', (e) => {
    const id = e.currentTarget.value;
    if (!handsOn()) { my.pendingArea = areaById(id) ? id : null; syncLast(); return; }
    if (id) anchorArea(id, { save: true });
  });
  on(radius, 'change', () => {
    if (!handsOn()) return;
    my.prefs.radius = radiusNow();
    savePrefs();
    compute({ announce: true, fit: true });
  });
  on($('#n-tiles'), 'change', (e) => {
    const box = e.currentTarget;
    if (!handsOn()) {
      // 程式派發的勾選不算數（不可以沒問就開始連第三方）；程式派發的取消只在這一頁生效，不寫入
      if (!box.checked) mem.tilesOff = true;
      syncTilesBox();
      return;
    }
    chooseTiles(box.checked);
  });

  // 清單：展開與收合、在地圖上顯示（委派，重畫後不用重新綁）
  on($('#n-list'), 'click', (e) => {
    const rowBtn = e.target.closest?.('.n-row-btn');
    if (rowBtn) { toggleRow(rowBtn.closest('.n-row'), rowBtn.getAttribute('aria-expanded') !== 'true'); return; }
    const showBtn = e.target.closest?.('.n-show');
    if (showBtn) {
      const li = showBtn.closest('.n-row');
      markCurrent(li.dataset.ch, Number(showBtn.dataset.i) || 0, { pan: true });
      $('#n-map')?.scrollIntoView({ block: 'nearest', behavior: deps.calm() ? 'auto' : 'smooth' });
    }
  });

  // 查詢器的金額與篩選條件、「我有這張」變了：清單跟著重算。不播報（查詢器自己的 #r-status 已經在播）
  const redraw = () => { mem.best.clear(); if (mem.groups && my.site) { renderSummary(); renderList(); } };
  on(document, 'luopan:prefs', (e) => { my.finder = cleanFinder(e.detail || {}, my.finder.amount); redraw(); });
  on(document, 'luopan:owned', redraw);

  // 地圖程式：瀏覽器閒置時、或地圖進入可視範圍時才載入
  const mapEl = $('#n-map');
  if (mapEl) {
    const kick = () => { if (my.alive) ensureMap(); };
    if ('IntersectionObserver' in window) {
      my.io = new IntersectionObserver((entries) => { if (entries.some((x) => x.isIntersecting)) kick(); });
      my.io.observe(mapEl);
    }
    if (typeof requestIdleCallback === 'function') { my.idleKind = 'idle'; my.idle = requestIdleCallback(kick, { timeout: 3000 }); } else { my.idleKind = 'timer'; my.idle = setTimeout(kick, 1500); }
  }

  await boot();
}

/** 索引與地名表（同網域）。單頁版回到首頁時這兩份已經在記憶體，接著從記憶體還原清單與地圖。 */
async function boot() {
  const my = ui;
  try {
    await loadIndex();
  } catch (e) {
    console.warn(e);
    if (!my.alive) return;
    if (e?.format === true) showMsg({ title: '店點資料格式已更新', body: '請重新整理頁面。' });
    else showMsg({ title: '附近店點的資料載入失敗', body: '請檢查網路後再試一次。上面的查詢器不受影響。', action: { label: '再試一次', fn: () => { hideMsg(); boot(); } } });
    return;
  }
  if (!my.alive) return;
  fillAreas();
  my.map?.setOverview(mem.index);
  // 不重新定位、不重抓已經有的格子、不播報
  if (mem.anchor) show({ announce: false, fit: true });
}

/** 單頁版換頁、#nearby 不在文件裡時由 app.js 呼叫：停掉計時器與監聽、移除地圖。記憶體裡的基準點與資料留著。 */
export function destroy() {
  const my = ui;
  if (!my) return;
  ui = null;
  my.alive = false;
  my.ac.abort();
  my.io?.disconnect();
  if (my.idleKind === 'idle' && typeof cancelIdleCallback === 'function') cancelIdleCallback(my.idle); else clearTimeout(my.idle);
  for (const id of my.timers) clearTimeout(id);
  my.timers.clear();
  try { my.map?.remove(); } catch (e) { console.warn(e); }
  my.map = null;
  mem.seq++; // 進行中的下載回來時不再動畫面
}
