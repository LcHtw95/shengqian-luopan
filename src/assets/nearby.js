// 省錢羅盤｜「附近」頁（/nearby/）的互動。這個檔只由 app.js 動態載入（首頁只有入口，不載入這個檔）。
//
// 原則「動手才發生」：載入時不取定位、不查定位權限、不連第三方、不寫 localStorage。
//   使用者按了找附近的按鈕、選了地區、點了地圖上的數字或按「搜尋這個區域」之後，才下載那個位置所在方格與相鄰 8 格的店點檔
//   （固定九格，和半徑、格內位置無關；換半徑不產生新請求——除非上一次沒載成功，那時換半徑、按「再試一次」都會重新下載）。
// 載入失敗時不留上一個基準點的店點與清單（mem.loaded／mem.failed）；地圖只畫目前畫面裡放得下的門市（nearby-map.js），
//   清單展開後才是完整的門市清單。
// 座標只放在這個模組的記憶體裡：不寫進任何儲存空間、不放進網址、不放進事件。
// 門市名、地名是外部資料：一律經 esc() 或 textContent 輸出；列的主名稱用本站通路表的通路名稱。
//
// deps（app.js 傳入）：{ loadData, store, href, BASE, TODAY, SPA, owned, saveOwned, calm, emit, drain }
//   這個模組用得到的是 loadData、store、href、BASE、TODAY、SPA、owned、calm、emit；drain 是 game-ui.js 專用的，不要呼叫。
// 會發的事件：emit('luopan:place', { ch, cat })（展開清單的一個通路時；不帶座標、格子與門市名）、
//   emit('luopan:compare', { ch, cat })（有展開的列時改了估算設定；不帶金額）。
// 會聽的事件：document 上的 luopan:owned（「我有這張」有變動）。
// 估算設定（#n-finder 的金額與三個篩選）：使用者同意「我的羅盤」記錄時帶入 luopan.finder 存的那一組，其餘用預設值；
//   在這一頁改的只放在記憶體，不寫入任何儲存空間。「只看有活動的」（#n-only）也一樣。
// 店家活動：收合列的那一段、展開區最前面的段落與「算不算有活動」都來自 promos.js（deps.promoView()），這裡不另外判斷。
import { buildIndex, rank, allExpired, goneAt, pendingStats, daysBetween, fmtMoney } from './engine.js';
import { esc, safeUrl, resultsList, placeSummary, payNoteLine, bestFree, pendingBrief, MAX_AMOUNT } from './render.js';
import { cellsAround, decodeCell, groupNearby, pickMarkers, densePoint, inTaiwan, fmtDistance } from './geo.js';

const RADII = [500, 1000, 2000, 5000];
const RADIUS_TEXT = { 500: '500 公尺', 1000: '1 公里', 2000: '2 公里', 5000: '5 公里' };
const FIRST_ROWS = 8; // 清單先顯示幾列，其餘收在「顯示其餘 n 個通路」
const STORES_FIRST = 5; // 展開一列時先列最近的幾間門市
const STORES_STEP = 30; // 「再顯示」每次多列幾間
const TYPING_DELAY = 250; // 金額逐字輸入時，停手這麼久才重算（和查詢器相同）
const BUSY_MS = 250; // 下載超過這麼久才顯示「正在載入…」（很快就好的時候不閃一下）
const OLD_DAYS = 35; // 店點資料超過這麼多天就提醒
const SAY_GAP = 1200; // 兩句播報至少隔這麼久，後一句才不會蓋掉前一句
const SAY_MAX = 80;
const LOCATE_GUARD_MS = 20000; // 按了定位之後這麼久瀏覽器還沒有任何回應：按鈕還原、給「再試一次」（瀏覽器自己的逾時只在開始取位置之後才計時）
const ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const DEMO_AREA = 'taipei-main-station';

// ----- 跨頁保留的狀態（只在記憶體；單頁版換頁再回來時用它還原，重新整理就沒了） -----
const mem = {
  gesture: false, // 這一頁有過使用者的手勢（信任的 pointerdown、keydown 或 click）
  gpsUsed: false, // 這次瀏覽曾經定位成功過
  anchor: null, // 基準點 { kind: 'you'|'area'|'center', lat, lng, label, areaId, accuracy }
  points: null, // 九格裡的所有店點
  groups: null, // 目前半徑內依通路分組的結果
  loaded: false, // points 是不是目前這個基準點的九格（換了基準點、還沒載到之前是 false）
  failed: '', // 這個基準點的店點沒載到：'net'（下載失敗）或 'format'（格式不認得）
  busy: false, // 下載中而且已經超過 BUSY_MS
  index: null, // data/geo/index.json
  areas: null, // 地名表
  cells: new Map(), // 格子 → Promise<店點陣列>；失敗的不留
  site: null, // Promise<{ data, index, noPage }>
  best: new Map(), // 通路 → { cardList, payList }
  finder: null, // 使用者在這一頁改過的估算設定；沒有改過是 null
  promos: null, // 店家活動資料（deps.loadPromos 的結果）；還沒載到之前是 null，功能關閉時是 { ok: false, off: true }
  expanded: new Set(), // 展開中的通路
  placeSent: new Set(), // 這次瀏覽已經發過 luopan:place 的通路
  showAll: false,
  only: false, // 「只看有活動的」勾著（只在記憶體）
  opened: new Map(), // 通路 → 展開區裡點開的條件 { owners, promos }；列被「只看有活動的」濾掉時靠它記住
  current: null, // 地圖上選取的門市 { ch, i }
  stores: new Map(), // 通路 → 展開的那一列目前列了幾間門市
  pins: null, // 地圖回報的 { shown, total }：畫了幾個標記、範圍內一共幾間
  tilesOff: false, // 程式派發的事件把「載入街道底圖」取消了：這一頁不載，但不寫入設定
  tilesFailed: false, // 底圖判定載不到之後不再自動重試，要使用者按「再試一次」或重新勾選
  seq: 0,
  locateSeq: 0, // 第幾次按定位（晚到的回呼用來認出自己是不是最新的那一次）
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
/** 單欄版面（地圖在上、清單在下；和 style.css 的 48rem 斷點一致）。 */
const narrow = () => typeof matchMedia !== 'function' || !matchMedia('(min-width: 48rem)').matches;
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

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
/** 使用者有沒有同意記錄：「我的羅盤」回應過告知（notice 是 1）而且目前記錄中。只讀不寫。 */
const recordingOk = (store) => { const g = store.get('luopan.game', null); return isObj(g) && g.notice === 1 && g.on === true; };
/**
 * 開頁時的估算設定。from 是它的來源（畫面上要寫明）：'saved'（同意記錄的人，沿用查詢器存的 luopan.finder）、
 * 'default'（其餘情況：預設金額、不篩選）；使用者在這一頁改過之後是 'here'。
 */
function readFinder(deps, root) {
  if (mem.finder) return { ...mem.finder };
  const base = Number(root.querySelector('#n-amount')?.defaultValue) || 1000;
  const raw = recordingOk(deps.store) ? deps.store.get('luopan.finder', null) : null;
  return { ...cleanFinder(isObj(raw) ? raw : {}, base), from: isObj(raw) ? 'saved' : 'default' };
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
/**
 * 給螢幕閱讀器的一句話（#n-status，role=status）。整份清單不放進 live region；兩句之間留間隔，後一句才不會蓋掉前一句。
 * kind 是這句話的種類（'locate' 定位開始、'list' 清單的結果或載入狀態、'ask' 底圖詢問、'tiles' 回答底圖詢問或底圖載不到、'pick' 點了地圖上的標記、'amount' 金額不合理）：
 * 同一類還排著沒唸的舊句子直接換成新的，連續操作時不會把已經過時的結果一句一句唸完。
 */
function say(text, kind = 'list') {
  const my = ui;
  if (!my) return;
  const t = [...String(text)].slice(0, SAY_MAX).join('');
  const waiting = my.sayQ.find((x) => x.kind === kind);
  if (waiting) { waiting.text = t; return; }
  my.sayQ.push({ kind, text: t });
  pumpSay(my);
}
function pumpSay(my) {
  if (my.sayTimer || !my.sayQ.length || !my.alive) return;
  const write = () => {
    my.sayTimer = 0;
    const x = my.sayQ.shift();
    const el = my.root.querySelector('#n-status');
    if (x && el) el.textContent = x.text;
    my.sayAt = Date.now();
    pumpSay(my);
  };
  const wait = my.sayAt + SAY_GAP - Date.now();
  if (wait <= 0) write(); else my.sayTimer = later(write, wait, my);
}
function later(fn, ms, my = ui) {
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
  // 焦點移過去之後捲到看得到的地方（單欄版面時清單標題在地圖與設定區的下方，不捲的話焦點在畫面外）
  if (had) focusTo(to || $('#n-list-h'));
}
/** 把焦點移到一個元件，並確定它在畫面裡（全站的 scroll-padding-top 會避開黏頂頁首）。 */
function focusTo(el) {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest' });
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
    return {
      data,
      index: buildIndex(data.channels),
      noPage: new Set(data.noPage || []),
    };
  }).catch((e) => { mem.site = null; throw e; }));
}

/** 換期提醒的張數（和首頁查詢器上方那一則同一個函式）。target：只講某一個通路時傳它；整份清單的提醒不傳。 */
const pendingNow = (target = null) => pendingStats(ui.site.data.cards, ui.site.index, ui.deps.TODAY, target);
/** 只看自己的卡時，其中優惠全數到期的那幾張；沒有這樣篩選時是空的。 */
const ownGone = (target) => (ownedOnly() ? goneAt(ui.site.data.cards.filter((c) => ui.deps.owned.has(c.id) && allExpired(c, ui.deps.TODAY)), target) : []);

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
/** 「估算設定」收合時的那一行：寫明數字用的是哪個金額、從哪裡來、有沒有篩選。 */
function syncBasis() {
  const el = $('#n-basis');
  if (!el) return;
  const f = ui.finder;
  const from = { saved: '沿用你在查詢器填過的設定', default: '預設金額', here: '你在這一頁填的' }[f.from];
  const n = [f.owned, f.includeNew, f.noCondition].filter(Boolean).length;
  el.textContent = `以 ${fmtMoney(f.amount)} 估算（${from}${n ? `，套用 ${n} 項篩選` : ''}）`;
}
const ownedOnly = () => ui.finder.owned && ui.deps.owned.size > 0;

// ----- 基準點 -----
const radiusNow = () => { const v = Number($('#n-radius')?.value); return RADII.includes(v) ? v : 1000; };
const whereText = (a) => (a.kind === 'you' ? '你附近' : a.kind === 'area' ? `${a.label}一帶` : '地圖中心');

/**
 * 換一個基準點：清單收合，下載九格後重畫。
 * from：'top' 表示是地圖上方的按鈕（定位、示範）觸發的，結果出來後要把地圖帶進畫面。
 */
function setAnchor(a, { from = '' } = {}) {
  mem.anchor = a;
  mem.loaded = false;
  mem.failed = '';
  mem.expanded.clear();
  mem.stores.clear();
  mem.opened.clear();
  mem.showAll = false;
  mem.current = null;
  // 選單只在基準點是「選單裡的地區」時顯示那個地區；改用定位、地圖中心之後回到「請選擇地區」，
  // 否則選單停在舊的選項，想再選一次同一個地區時瀏覽器不會發 change
  const sel = $('#n-area');
  const id = a.areaId && areaById(a.areaId) ? a.areaId : '';
  if (sel && sel.value !== id) sel.value = id;
  ui.pendingArea = null;
  syncLast();
  return show({ announce: true, fit: true, from });
}

function anchorArea(id, { save, from = '' }) {
  const a = areaById(id);
  if (!a) return;
  if (save && ui.prefs.area !== a.id) { ui.prefs.area = a.id; savePrefs(); }
  setAnchor({ kind: 'area', lat: a.lat, lng: a.lng, label: a.name, areaId: a.id, accuracy: 0 }, { from });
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
  say('正在取得你的位置…', 'locate');
  // 這一次定位的編號與當下的基準點序號：瀏覽器的回呼晚到時（已經過了自己的等候時間）用來判斷還要不要採用
  const call = ++mem.locateSeq;
  const seq0 = mem.seq;
  let late = false; // 自己的等候時間已經到了（按鈕已還原、訊息已顯示）
  const retry = { label: '再試一次', fn: () => locate() };
  const release = () => { clearTimeout(guard); my.timers.delete(guard); if (!late) { my.locating = false; if (my.alive) syncLocateBtn(); } };
  // 晚到的回呼：使用者已經重按一次定位、或改用別的基準點（選地區、示範、點地圖）就不採用，不拿舊的結果蓋掉新的選擇
  const stale = () => call !== mem.locateSeq || (late && seq0 !== mem.seq);
  // 瀏覽器的兩個回呼都沒有來（例如權限詢問一直擱著，或瀏覽器的定位服務沒有回應）：不讓按鈕永遠停在「定位中…」
  const guard = later(() => {
    late = true;
    my.locating = false;
    syncLocateBtn();
    showMsg({ title: '還沒有取得位置', body: `等了 ${LOCATE_GUARD_MS / 1000} 秒，瀏覽器還沒有回報位置。如果瀏覽器正在問你要不要提供位置，回答之後就會繼續；也可以再試一次，或改選地區、點地圖上的數字。`, action: retry, focus: true });
    say('還沒有取得位置，可以再試一次或改選地區。', 'locate');
  }, LOCATE_GUARD_MS, my);
  const onPos = (pos) => {
    release();
    if (stale()) return;
    const lat = pos?.coords?.latitude;
    const lng = pos?.coords?.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      if (my.alive) showMsg({ title: '目前取不到位置', body: '裝置沒有回報位置。請確認裝置的定位功能已開啟，或改選地區。', action: retry, focus: true });
      return;
    }
    if (!inTaiwan(lat, lng)) {
      // 不在台灣：不下載任何格子、不載圖磚
      if (my.alive) showMsg({ title: '你的位置不在台灣', body: '本站只收錄台灣的實體門市。也可能是定位不準，可以改選地區。人在國外的話，可以用首頁的查詢器搜尋「日本」「海外」看海外消費的回饋。', focus: true });
      return;
    }
    mem.gpsUsed = true;
    const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 0;
    const a = { kind: 'you', lat, lng, label: '你的位置', areaId: null, accuracy };
    if (my.alive) { syncLocateBtn(); setAnchor(a, { from: 'top' }); } else { mem.anchor = a; mem.loaded = false; mem.failed = ''; } // 等待期間換了頁：記在記憶體，回到這一頁時還原
  };
  const onErr = (err) => {
    release();
    if (stale() || !my.alive) return;
    const code = err?.code;
    if (code === 3) showMsg({ title: '定位花太久了', body: '等了 10 秒還沒有取得位置，可能是訊號不好，或裝置的定位功能沒開。可以再試一次，或改選地區。', action: retry, focus: true });
    else if (code === 2) showMsg({ title: '目前取不到位置', body: '裝置沒有回報位置。請確認裝置的定位功能已開啟，或改選地區。', action: retry, focus: true });
    else showMsg({ title: '沒有取得位置', body: `瀏覽器沒有提供位置：可能是你沒有允許，或這個環境沒有開放定位。這完全沒問題，你可以選地區、點地圖上的數字${$('#n-demo') ? '、先用台北車站示範' : ''}，或直接用首頁的查詢器。之後想改用定位，請到瀏覽器的網站設定把「位置」改成允許，再按一次「用我的位置找附近」。`, focus: true });
  };
  try {
    navigator.geolocation.getCurrentPosition(onPos, onErr, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
  } catch (e) {
    // 呼叫本身就丟例外（被擴充功能或環境改掉的定位功能）：當成取不到位置，不留一顆停在「定位中…」的按鈕
    console.warn(e);
    onErr({ code: 2 });
  }
}

/** 下載中（超過 BUSY_MS）：摘要與按鈕旁的那一行換成「正在載入…」，清單標成 aria-busy；別的基準點的舊清單先收掉。 */
function setBusy(on, announce = false) {
  if (!ui || mem.busy === on) return;
  mem.busy = on;
  const list = $('#n-list');
  if (!on) { list?.removeAttribute('aria-busy'); return; }
  list?.setAttribute('aria-busy', 'true');
  if (!mem.loaded) { mem.groups = null; mem.current = null; renderList(); ui.map?.setStores([]); }
  renderSummary();
  renderFound();
  renderPick();
  if (announce && mem.anchor) say(`正在載入${whereText(mem.anchor)}的店點…`);
}

/** 依目前的基準點下載九格（只取索引裡有的），再依半徑分組、畫清單與地圖。 */
async function show({ announce = true, fit = true, from = '' } = {}) {
  const my = ui;
  if (!my || !mem.anchor) return;
  const seq = ++mem.seq;
  const stale = () => !my.alive || seq !== mem.seq;
  const busyTimer = later(() => { if (!stale()) setBusy(true, announce); }, BUSY_MS);
  const settle = () => { clearTimeout(busyTimer); my.timers.delete(busyTimer); setBusy(false); };
  const failed = (format) => {
    if (stale()) return;
    settle();
    // 這個基準點的店點沒有載到：不拿上一個基準點的店點來算（那會把「資料沒載到」說成「這裡沒有店」），舊清單收掉、標成失敗。
    // 之後換範圍、按「擴大到 5 公里」或「再試一次」都會先重新下載
    mem.points = null;
    mem.groups = [];
    mem.loaded = false;
    mem.failed = format ? 'format' : 'net';
    mem.current = null;
    renderSummary();
    renderList();
    renderFound();
    renderPick();
    syncMap({ fit });
    if (format) { showMsg({ title: '店點資料格式已更新', body: '請重新整理頁面。' }); say('店點資料格式已更新，請重新整理頁面。'); return; }
    showMsg({ title: '附近店點的資料載入失敗', body: '請檢查網路後再試一次。首頁的查詢器不受影響。', action: { label: '再試一次', fn: () => show({ announce, fit }) } });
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
  settle();
  mem.points = parts.flat();
  mem.loaded = true;
  mem.failed = '';
  compute({ announce, fit, from });
}

/** 「擴大到 5 公里」（訊息框與摘要旁各有一顆，做的事相同）。 */
function widen() {
  const sel = $('#n-radius');
  if (sel) sel.value = '5000';
  ui.prefs.radius = 5000;
  savePrefs();
  compute({ announce: true, fit: true });
  // 按鈕按完就不見了：有結果就把焦點移到清單標題，還是沒有就留在訊息上；移過去之後要捲到看得到
  focusTo(mem.groups?.length ? $('#n-list-h') : $('#n-msg'));
}

/** 依半徑重算（資料已經在記憶體，不產生任何網路請求），重畫清單、摘要與地圖。 */
function compute({ announce = false, fit = false, from = '' } = {}) {
  const a = mem.anchor;
  if (!ui || !a) return;
  // 這個基準點的店點還沒載到（上次下載失敗，或還在下載）：先下載，不拿別處的店點來算
  if (!mem.loaded || !mem.points || !ui.site) { show({ announce, fit, from }); return; }
  const r = radiusNow();
  const known = ui.site.index;
  mem.groups = groupNearby(mem.points, a, r).filter((g) => ID_RE.test(g.ch) && known.has(g.ch) && !known.get(g.ch).isCategory);
  if (mem.current && !mem.groups.some((g) => g.ch === mem.current.ch && g.items[mem.current.i])) mem.current = null;
  renderSummary();
  renderList();
  syncMap({ fit });
  const groups = mem.groups;
  if (!groups.length) {
    const bigger = r < 5000 ? { label: '擴大到 5 公里', fn: widen } : null;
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
  renderFound();
  renderPick();
  // 按了定位或示範：有結果就把地圖帶進畫面；範圍內沒有門市時改把訊息帶進畫面
  //（「這個範圍內沒有本站收錄的門市」與「擴大到 5 公里」在地圖上方，照樣捲到地圖的話它會被捲出畫面、壓在頁首底下，只剩一張空的圓圈）
  if (from === 'top') { if (groups.length) revealMap(); else revealMsg(); }
}

/**
 * 主要按鈕下面的一行結果（看得見的；播報另外走 #n-status）：手機上清單在地圖與設定區的下方，
 * 按了定位或示範之後，按鈕旁要有看得到的變化，並給一顆直接到清單的按鈕。
 */
function renderFound() {
  const my = ui;
  const a = mem.anchor;
  if (!my) return;
  let el = $('#n-found');
  const groups = mem.groups || [];
  let text = '';
  if (a && mem.busy) text = `正在載入${whereText(a)}的店點…`;
  else if (a && !mem.failed && mem.loaded && groups.length) text = `${whereText(a)} ${radiusText(radiusNow())}內找到 ${groups.length} 個通路、${groups.reduce((x, g) => x + g.count, 0)} 間門市。`;
  if (!text) { if (el) el.hidden = true; return; }
  if (!mem.busy) text = text.replace(/。$/, `${ui.deps.promoView?.()?.nearbyOnlyText.found(withPromos().length) || ''}。`);
  if (!el) {
    const main = $('.n-main');
    if (!main) return;
    el = document.createElement('p');
    el.id = 'n-found';
    el.className = 'n-found';
    el.append(document.createElement('span'));
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-ghost n-jump';
    b.textContent = '看清單';
    b.addEventListener('click', () => { const h = $('#n-list-h'); if (h) { h.focus({ preventScroll: true }); h.scrollIntoView({ block: 'start' }); } });
    el.append(b);
    main.after(el);
  }
  el.querySelector('span').textContent = text;
  el.querySelector('.n-jump').hidden = mem.busy;
  el.hidden = false;
}

/**
 * 地圖正下方的一張小卡（只在單欄版面顯示；兩欄時清單就在地圖旁邊，樣式表把它收起來）。
 * 單欄版面的清單在地圖、設定與說明的下方：定位之後第一個畫面要看得到「最近的通路用什麼付」，點了地圖上的標記要看得出選到的是誰。
 * 內容：地圖上選取的那一間（沒有選取時是最近的通路）的通路名稱、門市與距離、和清單同一列相同的活動那兩行與回饋摘要（回饋率與上限，沒有金額），
 * 以及兩顆按鈕：到那一列（展開排行與門市）、到清單。這一家沒有列得出的活動、範圍裡別家有的時候，多一顆「只看有活動的」：
 * 手機上清單在兩個螢幕以下，沒有這顆的話，按了示範看不出這一帶有哪些活動。卡片不改變排序：選取以外的預設一律是最近的那一個通路。
 */
function renderPick() {
  const my = ui;
  if (!my) return;
  let el = $('#n-pick');
  const groups = !mem.busy && !mem.failed && mem.loaded && my.site ? mem.groups || [] : [];
  const cur = mem.current && groupOf(mem.current.ch)?.items[mem.current.i] ? mem.current : null;
  const g = groups.length ? (cur ? groupOf(cur.ch) : groups[0]) : null;
  if (!g || my.mapFailed) { if (el) { el.hidden = true; el.textContent = ''; } return; }
  if (!el) {
    const wrap = $('.n-mapwrap');
    if (!wrap) return;
    el = document.createElement('div');
    el.id = 'n-pick';
    el.className = 'n-pick';
    el.setAttribute('role', 'group');
    el.addEventListener('click', (e) => {
      const rowBtn = e.target.closest?.('.n-pick-row');
      if (rowBtn) { openRow(rowBtn.dataset.ch); return; }
      if (e.target.closest?.('.n-pick-only')) {
        mem.only = true;
        renderList();
        renderPick();
        say(my.deps.promoView().nearbyOnlyText.said(listGroups().length));
      } else if (!e.target.closest?.('.n-pick-list')) return;
      const h = $('#n-list-h');
      if (h) { h.focus({ preventScroll: true }); h.scrollIntoView({ block: 'start' }); }
    });
    wrap.append(el);
  }
  const { index } = my.site;
  const c = index.get(g.ch);
  const it = g.items[cur ? cur.i : 0];
  const b = bestFor(g.ch);
  const sum = placeSummary(b.cardList, { kind: 'card', target: b.target, channelName: (id) => index.get(id)?.name || '', ownedOnly: ownedOnly(), ownGone: ownGone(b.target) });
  const pend = pendingNow(b.target);
  // 手機上這張卡比清單早看到，也要說排行少了哪些卡；清單上方另有完整的一則，所以這一行不給螢幕閱讀器重複唸
  const pendTexts = [pend.full ? `排行不含 ${pend.full} 張優惠已到期的卡` : '', pend.partial ? `${pend.full ? '另' : ''}有 ${pend.partial} 張卡的部分優惠已到期` : ''].filter(Boolean);
  const pendHtml = pendTexts.length ? `<p class="n-pick-pend small" aria-hidden="true">換期提醒：${pendTexts.join('，')}。</p>\n` : '';
  const where = [it.branch, `${fmtDistance(it.d)}・${it.dir}`].filter(Boolean).join('・');
  const label = cur ? '地圖上選取的門市' : '最近的通路';
  const had = el.contains(document.activeElement) ? ['.n-pick-list', '.n-pick-only', '.n-pick-row'].find((x) => document.activeElement.matches(x)) || '' : '';
  const has = mem.only || promoKind(g.ch) === 'has' ? [] : withPromos();
  const only = has.length ? `<button type="button" class="btn-ghost n-pick-only">${esc(my.deps.promoView().nearbyOnlyText.pick(has.length, index.get(has[0].ch).name))}</button>` : '';
  el.setAttribute('aria-label', label);
  el.innerHTML = `<p class="n-pick-name" id="n-pick-name"><span class="n-pick-k">${label}</span> <strong>${esc(c.name)}</strong> <span class="muted">${esc(where)}</span></p>
${promoPart('nearbyPromoLine', g.ch, { idPrefix: 'n-pick-p-' })}<div class="n-best">${sum}</div>
${pendHtml}<p class="n-pick-act">${only}<button type="button" class="btn-ghost n-pick-row" data-ch="${esc(g.ch)}" aria-describedby="n-pick-name">看排行與門市</button><button type="button" class="btn-ghost n-pick-list">看清單（${listGroups().length} 個通路）</button></p>`;
  el.hidden = false;
  if (had) (el.querySelector(had) || el.querySelector('.n-pick-row')).focus({ preventScroll: true });
}

/** 範圍內沒有門市：把訊息框捲到黏頂頁首的正下方（它下面接著就是底圖詢問與地圖）。已經整塊看得到就不動。 */
function revealMsg() {
  const msg = $('#n-msg');
  if (!msg || msg.hidden) return;
  const head = document.querySelector('.site-header');
  const hb = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
  const r = msg.getBoundingClientRect();
  if (r.top >= hb + 4 && r.bottom <= window.innerHeight - 4) return;
  scrollUnderHeader(msg);
}

/** 把一個元件的上緣捲到黏頂頁首的正下方（不靠 scroll-padding：有展開的列時那個值比較大，是留給黏住的列標題的）。 */
function scrollUnderHeader(el) {
  const head = document.querySelector('.site-header');
  const hb = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
  const dy = el.getBoundingClientRect().top - hb - 8;
  if (Math.abs(dy) > 1) window.scrollBy({ top: dy, behavior: ui?.deps.calm() ? 'instant' : 'smooth' });
}

/** 到清單裡的某一列：還收在「顯示其餘」裡就先全部列出，展開它，焦點移到列的標題按鈕，列的上緣捲到頁首下方。 */
function openRow(ch) {
  if (!ui || !groupOf(ch)) return;
  revealRow(ch);
  const li = rowOf(ch);
  if (!li) return;
  if (!mem.expanded.has(ch)) toggleRow(li, true);
  li.querySelector('.n-row-btn')?.focus({ preventScroll: true });
  scrollUnderHeader(li);
}

/**
 * 定位或示範有結果之後，把地圖帶進畫面（手機上地圖在位置說明的下方，原本只露出一小條，使用者看不出成功了）。
 * 整個地圖區放得進畫面、而且按下的按鈕還看得到，就只捲到剛好露出地圖下緣；放不下就把地圖區的上緣貼到頁首下方。焦點不動。
 */
function revealMap() {
  const my = ui;
  const body = $('.n-body');
  const wrap = $('.n-mapwrap');
  if (!my || !body || !wrap || my.mapFailed) return;
  my.revealAt = my.map ? 0 : Date.now(); // 地圖程式還沒載完：載完（詢問列可能跟著出現）之後再對一次
  const head = document.querySelector('.site-header');
  const hb = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
  const top = body.getBoundingClientRect().top; // 桌機的地圖區是 sticky，位置用外層算
  const need = top + wrap.offsetHeight - (window.innerHeight - 8);
  if (need <= 0) return;
  const btn = my.root.querySelector('.n-main')?.contains(document.activeElement) ? document.activeElement : $('#n-locate');
  const keep = btn && btn.getClientRects().length ? btn.getBoundingClientRect().top - hb - 8 : 0;
  // 能同時留住剛按的按鈕就留；留不住的時候，用鍵盤操作的人（看得到焦點框）焦點不能被捲出畫面，只捲到按鈕貼著頁首為止，
  // 其餘靠按鈕下面那一行結果與「看清單」；用手指或滑鼠按的就直接把地圖帶到頁首下方
  let kb = false;
  try { kb = !!btn && btn === document.activeElement && btn.matches(':focus-visible'); } catch { kb = false; }
  const dy = need <= keep ? need : kb ? Math.max(0, keep) : top - hb - 8;
  if (dy > 0) window.scrollBy({ top: dy, behavior: my.deps.calm() ? 'instant' : 'smooth' });
}

// ----- 清單 -----
function renderSummary() {
  const el = $('#n-summary');
  const a = mem.anchor;
  if (!el || !a) return;
  const r = radiusNow();
  const normal = !mem.busy && !mem.failed && !!ui.site;
  const groups = normal ? mem.groups || [] : [];
  const f = ui.finder;
  const s = [];
  const more = [];
  let act = null; // 摘要旁的一顆按鈕：使用者多半正在這附近操作（手機上訊息框在地圖上方、畫面外）
  if (mem.busy) {
    s.push(`正在載入${whereText(a)}的店點…`);
  } else if (mem.failed === 'format') {
    s.push('店點資料格式已更新，請重新整理頁面。');
  } else if (mem.failed) {
    s.push(`${whereText(a)}的店點資料沒有載入成功，請檢查網路後再試一次。`);
    act = { label: '再試一次', fn: () => { focusTo($('#n-list-h')); show({ announce: true, fit: true }); } };
  } else if (!groups.length) {
    s.push(`${whereText(a)} ${radiusText(r)}內沒有本站收錄的門市。`);
    if (normal && r < 5000) act = { label: '擴大到 5 公里', fn: widen };
  } else {
    const m = groups.reduce((x, g) => x + g.count, 0);
    const from = a.kind === 'you' ? '距離是直線距離。' : `距離從${a.kind === 'area' ? a.label : '地圖中心'}起算，是直線距離。`;
    s.push(`${whereText(a)} ${radiusText(r)}內有 ${groups.length} 個通路、${m} 間門市。${from}`);
    s.push('回饋是依通路整理的，個別門市不一定適用；不必為了回饋多買。');
    if (ownedOnly()) s.push(`只比較你勾選的 ${ui.deps.owned.size} 張卡。`);
    more.push(`回饋率依本站收錄的 ${ui.site.data.cards.length} 張卡整理，依距離排序；展開一列可以看金額估算（以 ${fmtMoney(f.amount)} 估算，可以在清單上方更改）。`);
  }
  if (normal && a.kind === 'you' && a.accuracy > 1000) s.push(`定位誤差約 ${(a.accuracy / 1000).toFixed(1)} 公里，距離僅供參考。想更準可以改選地區。`);
  el.textContent = '';
  // 摘要分兩段：第一段是「這裡有什麼」與提醒（幾個通路、幾間門市、個別門市不一定適用、目前的比較範圍）；第二段是怎麼排、怎麼算、地圖標了幾間。
  // 兩段都在 #n-summary 裡、都看得到；單欄版面（手機）時樣式表把第二段排到清單後面，清單才不會被一大段說明推到一個螢幕以外
  const lead = document.createElement('span');
  lead.className = 'n-sum-lead';
  lead.textContent = s.join('');
  el.append(lead);
  if (groups.length && f.owned && !ui.deps.owned.size) {
    // 勾了「只看我有的卡」但還沒有勾過任何卡：照實說明這裡比較的是全部的卡（首頁的查詢器有同樣的提示）
    lead.append('你勾了「只看我有的卡」，但還沒有勾選任何卡，這裡先比較全部的卡。');
    const link = document.createElement('a');
    link.id = 'n-own-hint';
    link.href = ui.deps.href('cards/');
    link.textContent = '到「信用卡」頁勾選「我有這張」';
    lead.append(link, '。');
  }
  if (groups.length) {
    const rest = document.createElement('span');
    rest.className = 'n-sum-rest';
    rest.textContent = more.join('');
    // 地圖沒有把範圍內的門市全部標出來時的一句說明（跟著地圖的縮放與移動更新，不播報）
    const note = document.createElement('span');
    note.id = 'n-sum-map';
    rest.append(note);
    el.append(rest);
    syncPinsNote();
  }
  if (act) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-ghost n-sum-act';
    b.textContent = act.label;
    b.addEventListener('click', act.fn);
    el.append(' ', b);
  }
  // 換期提醒（放在出處下面、清單上面）
  let pend = $('#n-pending');
  const { full, partial } = groups.length ? pendingNow() : { full: 0, partial: 0 };
  const n = full + partial;
  if (n && !pend) {
    pend = document.createElement('p');
    pend.id = 'n-pending';
    pend.className = 'n-pending small';
    ($('#n-attr') || el).after(pend);
  }
  if (pend) { pend.hidden = !n; pend.textContent = pendingBrief(full, partial); }
}

/** 地圖只標出畫面裡放得下的門市：有門市沒標出來時在摘要照實說明（清單展開後列得出每一間）。 */
function syncPinsNote() {
  const el = $('#n-sum-map');
  if (!el) return;
  const p = mem.pins;
  el.textContent = ui.map && p && p.shown > 0 && p.shown < p.total
    ? '地圖只標出目前畫面裡放得下的門市（每個通路最近的一間優先），放大或移動地圖會標出其他的；清單展開後可以列出範圍內的每一間。' : '';
}

/** 店家活動那兩段（promos.js 的純函式，由 app.js 載入後經 deps.promoView() 交過來）；功能關閉、程式或資料還沒到時是空字串。 */
const promoPart = (fn, ch, more = null) => ui.deps.promoView?.()?.[fn](ch, mem.promos, { ...pctx(), ...more }) || '';
const pctx = () => ({ today: typeof ui.deps.today === 'function' ? ui.deps.today() : ui.deps.TODAY, href: ui.deps.href, spa: ui.cfg.spa, channelName: (id) => ui.site.index.get(id)?.name || '' });

// ----- 「只看有活動的」 -----
/** 這個通路在附近清單裡算有活動（'has'）、活動收著沒列（'held'），或都不是（''）。 */
const promoKind = (ch) => promoPart('nearbyPromoKind', ch);
/** 範圍內有活動的通路（照距離）。 */
const withPromos = () => (ui?.site ? mem.groups || [] : []).filter((g) => promoKind(g.ch) === 'has');
/** 清單要列的通路（照距離）：勾了「只看有活動的」而且這個範圍真的有，就只留有活動的；一家都沒有時列全部，並說明原因。 */
function listGroups() {
  const all = ui?.site ? mem.groups || [] : [];
  if (!mem.only) return all;
  const has = withPromos();
  return has.length ? has : all;
}
/** 讓一個通路出現在清單裡：被「只看有活動的」濾掉就取消勾選，還收在「顯示其餘」裡就全部列出。 */
function revealRow(ch) {
  if (rowOf(ch)) return;
  if (!listGroups().some((g) => g.ch === ch)) { mem.only = false; say(ui.deps.promoView().nearbyOnlyText.said(0)); }
  mem.showAll = true;
  renderList();
}
/** 清單上方的切換與說明。沒有活動資料、或這個範圍沒有列得出活動的店時不顯示切換（不印 0 家）。 */
function renderOnly() {
  const row = $('#n-only-row');
  if (!row) return;
  const text = ui.deps.promoView?.()?.nearbyOnlyText;
  const kinds = (ui.site ? mem.groups || [] : []).map((g) => promoKind(g.ch));
  const n = kinds.filter((k) => k === 'has').length;
  const held = kinds.filter((k) => k === 'held').length;
  const box = $('#n-only');
  const note = $('#n-only-note');
  const had = document.activeElement === box;
  row.hidden = !text || !n;
  box.checked = mem.only;
  if (text) $('#n-only-t').textContent = text.label(n);
  const failed = mem.promos && !mem.promos.ok && !mem.promos.off;
  note.textContent = !text || !kinds.length ? '' : failed ? text.failed : mem.only ? text.note(n, held) : '';
  note.hidden = !note.textContent;
  if (had && row.hidden) focusTo($('#n-list-h'));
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
  const sum = placeSummary(b.cardList, { kind: 'card', target: b.target, channelName: (id) => index.get(id)?.name || '', ownedOnly: ownedOnly(), ownGone: ownGone(b.target) });
  return `<li class="n-row${open ? ' is-open' : ''}" data-ch="${esc(g.ch)}" data-cat="${esc(c.category || '')}"${cur ? ' aria-current="true"' : ''}>
  <h4><button type="button" class="n-row-btn" aria-expanded="${open}" aria-controls="n-d-${esc(g.ch)}"><span class="n-name">${esc(c.name)}</span><span class="n-dist">${esc(fmtDistance(g.nearest.d))}・${esc(g.nearest.dir)}</span></button></h4>${promoPart('nearbyPromoLine', g.ch)}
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
  const cards = resultsList(b.cardList.slice(0, 3), { ...base, kind: 'card', ownedOnly: ownedOnly(), ownGone: ownGone(b.target), ownerHref: (id) => href(`cards/${id}/`), free: bestFree(b.cardList) });
  // 支付工具連到支付頁的該段落（單頁版的網址只有路由，不能再接錨點）
  const pays = b.payList.length ? resultsList(b.payList.slice(0, 2), { ...base, kind: 'payment', ownerHref: (id) => href('payments/') + (cfg.spa ? '' : `#${id}`), free: bestFree(b.payList) }) : '';
  const page = noPage.has(g.ch) ? '' : `<p class="n-all"><a href="${esc(href(`channels/${g.ch}/`))}">看${esc(c.name)}的完整排行與會員疊加攻略 →</a></p>`;
  // 固定提醒依這一列的門市組成寫出處：站方人工標註的點不掛在 OpenStreetMap 名下，也沒有 OpenStreetMap 的連結
  const manual = g.items.filter((it) => it.manual).length;
  const tail = '回饋是依通路整理的，個別門市（例如百貨專櫃、車站與機場門市、加盟店）是否適用，請以官方公告與結帳通路為準。請依自己的需要消費，不要為了回饋而超額消費。';
  const toOsm = '點「在 OpenStreetMap 查看或回報」會連到 OpenStreetMap 網站，並把這間門市的位置（不是你的位置）帶過去。';
  const remind = cfg.fixture
    ? '這些是示範用的虛構店點。回饋是依通路整理的，個別門市是否適用，請以官方公告與結帳通路為準。'
    : manual === g.items.length
      ? `這裡的門市位置是本站人工標註的，可能有誤差，門市也可能已經搬遷或歇業，也不是完整的門市清單。${tail}`
      : `${manual ? '除了標示「本站人工標註」的以外，' : ''}門市位置來自 OpenStreetMap，可能已經搬遷或歇業，也不是完整的門市清單。${tail}${toOsm}`;
  return `${promoPart('nearbyPromoDetail', g.ch)}<h5>信用卡估算回饋前 3 名</h5>
<p class="muted small">依消費 ${esc(fmtMoney(f.amount))} 估算，金額與篩選可以在清單上方更改。</p>
${payNoteLine(b.target)}${cards}
${pays ? `<h5>支付工具本身的回饋</h5>${pays}` : ''}
<h5>範圍內的門市</h5>
<div class="n-stores-wrap">${storesHtml(g)}</div>
${page}
<p class="muted small n-remind">${remind}</p>`;
}

/**
 * 展開的一列裡「範圍內的門市」：先列最近的 5 間，其餘用「再顯示」分批列出（列得完，不是只給一個數字）。
 * 地圖上選取的那一間一定列出來並標示（不在前面幾間裡就補在最後），點了標記才知道是清單裡的哪一間。
 * 沒有分店名的門市用方位與距離當名稱，不會整排都是同樣的「未命名門市」。
 */
function storesHtml(g) {
  const cfg = ui.cfg;
  const c = ui.site.index.get(g.ch);
  const shown = Math.min(g.items.length, mem.stores.get(g.ch) || STORES_FIRST);
  const cur = mem.current?.ch === g.ch && g.items[mem.current.i] ? mem.current.i : -1;
  const idx = Array.from({ length: shown }, (_, i) => i);
  if (cur >= shown) idx.push(cur);
  const items = idx.map((i) => {
    const it = g.items[i];
    const where = `${it.dir} ${fmtDistance(it.d)}的門市`;
    const name = it.branch || where;
    const sub = it.branch ? `${fmtDistance(it.d)}・${it.dir}` : '未命名門市';
    const on = i === cur;
    const btn = ui.map ? `<button type="button" class="btn-ghost n-show" data-i="${i}" aria-label="在地圖上顯示${esc(c.name)}${esc(name)}">在地圖上顯示</button>` : '';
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
    return `<li data-i="${i}"${on ? ' class="is-cur" aria-current="true"' : ''}><span class="n-store"><span class="n-store-name">${esc(name)}</span><span class="muted">${esc(sub)}</span>${on && ui.map ? '<span class="tag n-store-cur">地圖上選取的門市</span>' : ''}</span><span class="n-store-act">${btn}${link}</span></li>`;
  }).join('');
  const rest = g.items.length - idx.length;
  const step = Math.min(STORES_STEP, rest);
  const more = rest > 0 ? `<p class="n-stores-foot"><button type="button" class="btn-ghost n-stores-more">${rest > step ? `再顯示 ${step} 間（還有 ${rest} 間沒列出）` : `顯示其餘 ${rest} 間門市`}</button></p>` : '';
  return `<ul class="n-stores">${items}</ul>${more}`;
}

/** 重畫一列裡的門市清單（選取的門市變了，或按了「再顯示」）。焦點原本在裡面就還給同一個元件；focusI 是「再顯示」後第一間新列出的門市。 */
function renderStores(ch, focusI = null) {
  const g = groupOf(ch);
  const wrap = rowOf(ch)?.querySelector('.n-stores-wrap');
  if (!g || !wrap) return;
  const act = wrap.contains(document.activeElement) ? document.activeElement : null;
  const had = act ? { i: act.closest('li')?.dataset.i, show: act.classList.contains('n-show') } : null;
  wrap.innerHTML = storesHtml(g);
  const item = (i) => (i == null ? null : wrap.querySelector(`li[data-i="${Number(i)}"]`));
  if (focusI != null) {
    const li = item(focusI);
    if (li) { li.tabIndex = -1; li.focus({ preventScroll: true }); }
  } else if (had) {
    const li = item(had.i);
    (li?.querySelector(had.show ? '.n-show' : 'a') || li?.querySelector('.n-show, a') || wrap.querySelector('.n-stores-more'))?.focus({ preventScroll: true });
  }
}

/** 看得見、拿得到焦點：收合的 <details> 裡的元素量得到位置，但是拿不到焦點。 */
const canSee = (el) => !!el && (el.checkVisibility ? el.checkVisibility() : el.getClientRects().length > 0);

/** 展開區裡可以取得焦點的元素（照文件順序）。inPromos：只取店家活動那一段裡的，或只取那一段以外的。 */
const detailStops = (li, inPromos) => [...li.querySelectorAll('.n-detail :is(a[href], button, summary, input, select, textarea, [tabindex])')].filter((el) => !!el.closest('.n-promos') === inPromos);

/**
 * 重畫整份清單。保留展開的列與它們裡面已經展開的條件；焦點原本在某一列的按鈕上就還給它。
 * keepSpot：店家活動自己觸發的重畫（資料晚到、頁面開著換了日期）用。這種重畫不是使用者動手造成的，
 * 焦點如果在展開區裡，要放回原本那個位置（店家活動那一段和其餘內容各自依序對應），不能跳回可能已經捲出畫面的列按鈕。
 */
function renderList({ keepSpot = false } = {}) {
  const list = $('#n-list');
  const more = $('#n-more');
  if (!list) return;
  const groups = listGroups();
  for (const li of list.querySelectorAll('.n-row')) {
    const owners = [...li.querySelectorAll('.result')].filter((r) => r.querySelector('details.cond')?.open).map((r) => r.dataset.owner);
    // 活動卡片展開的內容也要保留（用卡片的 id 記）
    const promos = [...li.querySelectorAll('.p-card')].filter((c) => c.id && c.querySelector('details.p-more')?.open).map((c) => c.id);
    if (owners.length || promos.length) mem.opened.set(li.dataset.ch, { owners: new Set(owners), promos: new Set(promos) }); else mem.opened.delete(li.dataset.ch);
  }
  const active = list.contains(document.activeElement) ? document.activeElement : null;
  const focusedLi = active?.closest('.n-row') || null;
  const focused = focusedLi ? focusedLi.dataset.ch : null;
  let spot = null;
  // 焦點在畫面裡的位置：活動段落插在上方時內容會往下推，重畫後捲回同樣的高度，讀到一半的人不會跳走
  const box = keepSpot && active ? active.getBoundingClientRect() : null;
  const top = box && box.top >= 0 && box.bottom <= innerHeight ? box.top : null;
  if (keepSpot && focusedLi && !active.matches('.n-row-btn')) {
    const inPromos = !!active.closest('.n-promos');
    const at = detailStops(focusedLi, inPromos).indexOf(active);
    if (at >= 0) spot = { inPromos, at, id: active.id };
  }
  // 只看有活動的時候全部列出，不受前 8 家的限制
  const shown = mem.showAll || (mem.only && groups.every((g) => promoKind(g.ch) === 'has')) ? groups : groups.slice(0, FIRST_ROWS);
  list.innerHTML = shown.map(rowHtml).join('');
  renderOnly();
  for (const li of list.querySelectorAll('.n-row')) {
    const was = mem.opened.get(li.dataset.ch);
    if (was) {
      for (const r of li.querySelectorAll('.result')) if (was.owners.has(r.dataset.owner)) { const d = r.querySelector('details.cond'); if (d) d.open = true; }
      for (const card of li.querySelectorAll('.p-card')) if (was.promos.has(card.id)) { const d = card.querySelector('details.p-more'); if (d) d.open = true; }
    }
    if (!focused || li.dataset.ch !== focused) continue;
    // 先找同一個元素（活動卡片的收合鈕與連結都有 id），找不到才用原本的順序；落在收合的卡片裡時，改放到那一張的收合鈕上
    const stops = spot ? detailStops(li, spot.inPromos) : [];
    const back = (spot?.id && stops.find((el) => el.id === spot.id)) || stops[spot?.at] || null;
    const to = [back, back?.closest('.p-card')?.querySelector('.p-more > summary')].find(canSee) || li.querySelector('.n-row-btn');
    if (!to) continue;
    to.focus({ preventScroll: true });
    if (top !== null && (to.matches('.n-row-btn') || back === to)) window.scrollBy({ top: to.getBoundingClientRect().top - top, behavior: 'instant' });
    // 原本的位置找不回來才退回列按鈕。這種重畫會讓內容上下移動：焦點被推出畫面（或推到固定的頁首底下）時捲到看得見；本來就看得見的話不會動
    if (spot) to.scrollIntoView({ block: 'nearest' });
  }
  // 焦點所在的那一列不在新的清單裡（只看有活動的時候換了日期，那一家的活動結束了）：移到清單標題，不掉回文件開頭
  if (focused && !rowOf(focused)) focusTo($('#n-list-h'));
  if (more) {
    const rest = groups.length - shown.length;
    more.hidden = rest <= 0;
    more.textContent = rest > 0 ? `顯示其餘 ${rest} 個通路` : '';
  }
  syncOpenClass();
}

/**
 * 店家活動的資料晚到、或頁面開著換了日期：清單以外寫到活動的兩處（按鈕下面那一行結果、地圖下方的小卡）跟著重畫。
 * 兩處都在清單上方：使用者已經捲到清單裡、或焦點在清單裡時，把畫面捲回原本的位置，正在看的那一列不會跳走。
 */
function renderPromoSpots() {
  const list = $('.n-listwrap');
  const was = list?.getBoundingClientRect().top;
  renderFound();
  renderPick();
  const head = document.querySelector('.site-header')?.getBoundingClientRect().bottom || 0;
  const moved = list ? list.getBoundingClientRect().top - was : 0;
  if (moved && (was < head || list.contains(document.activeElement))) window.scrollBy({ top: moved, behavior: 'instant' });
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
  li.classList.toggle('is-open', open);
  if (open) {
    mem.expanded.add(ch);
    det.innerHTML = detailHtml(g);
    det.hidden = false;
    if (!mem.placeSent.has(ch)) { mem.placeSent.add(ch); ui.deps.emit('luopan:place', { ch, cat: li.dataset.cat || '' }); }
    // 地圖上標出這個通路最近的那一間（不搬動地圖）
    if (!mem.current || mem.current.ch !== ch) markCurrent(ch, 0, { pan: false });
  } else {
    mem.expanded.delete(ch);
    mem.opened.delete(ch);
    mem.stores.delete(ch);
    det.hidden = true;
    det.textContent = '';
    if (mem.current?.ch === ch) markCurrent(null);
  }
  syncOpenClass();
}
/**
 * 有展開的列時在 <html> 標一個類別：展開的列標題會黏在頁首下方（看得出正在看哪個通路），
 * 瀏覽器把焦點捲進畫面時要多避開那一條的高度（style.css 的 scroll-padding-top），焦點才不會被它蓋住。
 */
function syncOpenClass() {
  document.documentElement.classList.toggle('n-row-open', !!ui && !!ui.root.querySelector('#n-list .n-row.is-open'));
}

/** 清單與地圖同步：哪一間門市是目前選取的（那一列標成目前這一列，展開的門市清單裡標出那一間）。 */
function markCurrent(ch, i = 0, { pan = true } = {}) {
  mem.current = ch ? { ch, i } : null;
  for (const li of ui.root.querySelectorAll('#n-list .n-row')) {
    if (ch && li.dataset.ch === ch) li.setAttribute('aria-current', 'true'); else li.removeAttribute('aria-current');
  }
  for (const x of mem.expanded) renderStores(x);
  ui.map?.select(ch, i, { pan });
  renderPick();
}

/** 點了地圖上的標記：對應的列展開、標成目前這一列，門市清單裡標出那一間並捲到可見處。 */
function pick(ch, i) {
  const g = groupOf(ch);
  if (!g || !g.items[i]) return;
  revealRow(ch);
  const li = rowOf(ch);
  if (!li) return;
  mem.current = { ch, i };
  if (!mem.expanded.has(ch)) toggleRow(li, true);
  markCurrent(ch, i, { pan: false });
  // 單欄版面（手機）：清單在地圖下方很遠的地方，捲過去地圖就不見了，也看不出選到的是哪個通路。
  //   留在原地，地圖正下方的小卡寫出通路、門市、距離與回饋摘要，並給一顆到那一列的按鈕（renderPick）。
  // 兩欄版面：清單就在地圖旁邊，把清單裡的那一間捲到看得到的地方（展開的列標題黏在上緣，看得出是哪個通路）。
  if (narrow() && $('#n-pick') && !$('#n-pick').hidden) $('#n-pick').scrollIntoView({ block: 'nearest' });
  else (li.querySelector(`.n-stores li[data-i="${i}"]`) || li).scrollIntoView({ block: narrow() ? 'nearest' : 'center' });
  // 標記只能用指標點（鍵盤與螢幕閱讀器走清單）；點了之後清單裡的那一列會展開並標出那一間，用一句話說明發生了什麼
  const it = g.items[i];
  say(`已在清單標出${ui.site.index.get(ch)?.name || ''}${it.branch ? ` ${it.branch}` : ''}，${it.dir} ${fmtDistance(it.d)}。`, 'pick');
}

// ----- 地圖 -----
/**
 * 給地圖的門市：範圍內的每一間，依「先畫誰」排好：每個通路最近的一間優先（由近到遠），其次是其餘的門市（由近到遠）。
 * 地圖只畫目前畫面裡、彼此不重疊的那些（最多 60 個）；順序只看距離，不因通路而異。
 */
function markers() {
  const groups = mem.groups || [];
  if (!ui?.site || !mem.index) return [];
  const abbr = new Map(mem.index.channels.filter((c) => c && typeof c.id === 'string').map((c) => [c.id, typeof c.abbr === 'string' ? c.abbr : '']));
  const all = pickMarkers(groups, groups.reduce((n, g) => n + g.count, 0)); // 全部，由近到遠
  all.sort((a, b) => (a.i ? 1 : 0) - (b.i ? 1 : 0)); // 穩定排序：兩段各自維持由近到遠
  return all.map((m) => {
    const name = ui.site.index.get(m.ch)?.name || '';
    return { ch: m.ch, i: m.i, lat: m.lat, lng: m.lng, abbr: abbr.get(m.ch) || [...name].slice(0, 2).join(''), title: `${name}${m.branch ? ` ${m.branch}` : ''}，${fmtDistance(m.d)}` };
  });
}

function syncMap({ fit = true } = {}) {
  const map = ui?.map;
  const a = mem.anchor;
  if (!map || !a || !mem.groups) return;
  // 先決定底圖、再搬動地圖：不該載底圖的時候（定位後還沒回答、選了不要）先把圖磚層拿掉。
  // 順序反過來的話，地圖會帶著圖磚層移到使用者的位置，Leaflet 當下就把那一帶的圖磚網址指定給 <img>，有沒有真的送出請求只能靠瀏覽器的時序
  if (!tilesWanted()) { ui.tilesShown = false; map.setTiles(false); }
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
    onPins: (p) => { if (my.alive) { mem.pins = p; syncPinsNote(); } },
  };
  my.mapPromise = Promise.all([import('./nearby-map.js'), loadIndex().catch(() => null)])
    .then(([m]) => m.createMap(el, { ...my.cfg, areas: mem.areas || [] }, hooks))
    .then((map) => {
      if (!my.alive) { map.remove(); return null; }
      my.map = map;
      if (mem.index) map.setOverview(mem.index);
      if (mem.anchor && mem.groups && (mem.loaded || mem.failed)) {
        renderSummary();
        renderList();
        syncMap({ fit: true });
        // 地圖程式比結果晚載完：底圖詢問列這時才出現，補上原本該有的那一句播報
        if (mem.loaded) applyTiles({ announce: my.askLater });
        my.askLater = false;
        renderPick();
        if (my.revealAt && Date.now() - my.revealAt < 8000) revealMap();
      }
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
      renderPick();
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
    if (my.alive) { showMsg({ title: '附近店點的資料載入失敗', body: '請檢查網路後再試一次。首頁的查詢器不受影響。', action: { label: '再試一次', fn: () => bubble(g) } }); say('附近店點的資料載入失敗，請檢查網路後再試一次。'); }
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
  if (!my?.map || !mem.anchor) {
    // 地圖程式還沒載完：詢問列等它載完才出現，那時再播報
    if (my && !my.map && mem.anchor && announce) my.askLater = true;
    syncTilesBox();
    return;
  }
  const ask = $('#n-tiles-ask');
  const need = mustAsk();
  if (ask) {
    const was = !ask.hidden;
    ask.hidden = !need;
    // 詢問列出現的期間，桌機矮視窗的地圖區不黏住（黏住的整塊會比視窗高，出處列與「搜尋這個區域」捲不出來）
    $('.n-mapwrap')?.classList.toggle('is-asking', need);
    // 詢問列出現時播報一次，不搶焦點
    if (need && !was && announce) say('要不要載入街道底圖？選項在地圖上方。', 'ask');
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
    say('街道底圖載不到，改用簡圖顯示。', 'tiles');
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
  $('.n-mapwrap')?.classList.remove('is-asking');
  syncTilesBox();
  if (my.map) {
    my.tilesShown = on;
    my.map.setTiles(on);
    // 詢問列收起後按鈕會消失：把焦點移到地圖，不讓它掉回文件開頭；選了什麼用一句話播報（底圖載不到時，後面那一句會接著唸或直接取代它）
    if (focusMap) { $('#n-map')?.focus({ preventScroll: true }); say(on ? '開始載入街道底圖。' : '先用簡圖，沒有載入街道底圖。', 'tiles'); }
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

/** 店點資料超過 OLD_DAYS 天時的那一句；頁面開著換日時再呼叫一次，跨過門檻就補上、已經有的更新天數。 */
function syncOld() {
  const attr = $('#n-attr');
  const { geoDate } = ui.cfg;
  const age = geoDate ? daysBetween(geoDate, ui.deps.TODAY) : 0;
  if (!attr || age <= OLD_DAYS) return;
  let s = $('#n-old');
  if (!s) { s = document.createElement('span'); s.id = 'n-old'; attr.append(s); }
  s.textContent = `店點資料是 ${age} 天前的，新開或歇業的門市可能沒有反映。`;
}

/**
 * 初始化「附近」頁的互動區。el 是帶 data-geo-ver 的 #nearby；可重複呼叫（單頁版回到這一頁時，el 是新的元素）。
 * 載入時不連第三方、不要求定位權限、不寫 localStorage。
 */
export async function init(el, deps) {
  destroy();
  const my = ui = {
    root: el, deps, cfg: readCfg(el, deps), prefs: readPrefs(deps.store), finder: readFinder(deps, el), site: null,
    ac: new AbortController(), timers: new Set(), alive: true, sayAt: 0, sayQ: [], sayTimer: 0, askLater: false, revealAt: 0,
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

  // 沒有定位功能，或不是安全連線：不留按了沒反應的定位鈕，短版說明換成不支援的版本（底圖那一段與「了解詳情」保留）
  if (!navigator.geolocation || !window.isSecureContext) {
    const btn = $('#n-locate');
    if (btn) btn.hidden = true;
    const loc = $('#n-privacy-loc');
    if (loc) loc.textContent = `這個瀏覽器不支援定位，請選地區、點地圖上的數字，或用首頁的查詢器。選了地區或點了地圖之後，為了下載那一帶的店點檔，本站主機看得出你查的是哪一個約 ${cfg.cellKm} 公里見方的方格。`;
  }

  // 店點資料超過 35 天：在出處後面加一句
  syncOld();

  // 按鈕只聽 click：本來就要使用者按
  on($('#n-locate'), 'click', () => locate());
  on($('#n-demo'), 'click', () => anchorArea(DEMO_AREA, { save: false, from: 'top' }));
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

  // 只看有活動的：只在記憶體，不寫入任何儲存空間。焦點留在勾選框上；沒有手勢的 change（程式還原的值）不算數
  on($('#n-only'), 'change', (e) => {
    if (handsOn()) mem.only = e.currentTarget.checked;
    renderList();
    renderPick();
    const text = deps.promoView?.()?.nearbyOnlyText;
    if (handsOn() && text) say(text.said(mem.only ? listGroups().length : 0));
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
    const moreBtn = e.target.closest?.('.n-stores-more');
    if (moreBtn) {
      const ch = moreBtn.closest('.n-row').dataset.ch;
      const g = groupOf(ch);
      if (!g) return;
      const was = Math.min(g.items.length, mem.stores.get(ch) || STORES_FIRST);
      mem.stores.set(ch, was + STORES_STEP);
      renderStores(ch, was);
      return;
    }
    const showBtn = e.target.closest?.('.n-show');
    if (showBtn) {
      const li = showBtn.closest('.n-row');
      markCurrent(li.dataset.ch, Number(showBtn.dataset.i) || 0, { pan: true });
      $('#n-map')?.scrollIntoView({ block: 'nearest', behavior: deps.calm() ? 'auto' : 'smooth' });
    }
  });

  // 估算設定、「我有這張」變了：清單跟著重算。不播報（只是重算，範圍與門市沒有變）
  const redraw = () => { mem.best.clear(); if (mem.groups && my.site) { renderSummary(); renderList(); renderPick(); } };
  const amt = $('#n-amount');
  const checks = [['#n-owned', 'owned'], ['#n-new', 'includeNew'], ['#n-nocond', 'noCondition']].map(([sel, k]) => [$(sel), k]);
  // 欄位一律由程式填（瀏覽器重新整理時還原的舊值不算數），畫面上的數字和清單用的才會是同一組
  if (amt) amt.value = String(my.finder.amount);
  for (const [box, k] of checks) if (box) box.checked = my.finder[k];
  syncBasis();
  const applyFinder = () => {
    const raw = amt.value.trim() === '' ? NaN : Number(amt.value);
    const good = Number.isFinite(raw) && raw >= 1 && raw <= MAX_AMOUNT;
    const err = $('#n-amount-err');
    if (good) amt.removeAttribute('aria-invalid'); else amt.setAttribute('aria-invalid', 'true');
    if (err) { if (!good && err.hidden) say(err.textContent, 'amount'); err.hidden = good; }
    // 金額不合理時不拿別的數字頂替：用最後一次合理的金額繼續算
    const next = { amount: good ? Math.round(raw) : my.finder.amount };
    for (const [box, k] of checks) next[k] = !!box?.checked;
    if (Object.keys(next).every((k) => next[k] === my.finder[k])) return;
    my.finder = mem.finder = { ...next, from: 'here' }; // 只在記憶體
    syncBasis();
    redraw();
    // 重算的是展開的那一列：替它發一次 luopan:compare（不帶金額）；沒有展開的列就沒有東西被重新比較
    if (mem.groups && my.site && mem.expanded.size) {
      const ch = [...mem.expanded].filter((x) => rowOf(x)).pop();
      if (ch) deps.emit('luopan:compare', { ch, cat: rowOf(ch).dataset.cat || '' });
    }
  };
  let typing = 0;
  on(amt, 'input', () => { clearTimeout(typing); my.timers.delete(typing); typing = later(() => { typing = 0; applyFinder(); }, TYPING_DELAY, my); });
  on(amt, 'change', () => { if (typing) { clearTimeout(typing); my.timers.delete(typing); typing = 0; } applyFinder(); });
  for (const [box] of checks) on(box, 'change', applyFinder);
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

  // 店家活動：載到（或確定載不到）之後重畫一次清單，補上收合列的那一行與展開區的段落。功能關閉時不發請求、也不重畫
  if (typeof deps.loadPromos === 'function') {
    deps.loadPromos().then((data) => {
      mem.promos = data;
      if (my.alive && !(data && data.off)) { renderList({ keepSpot: true }); renderPromoSpots(); }
    });
  }

  await boot();
}

/** 索引與地名表（同網域）。單頁版回到這一頁時這兩份已經在記憶體，接著從記憶體還原清單與地圖。 */
async function boot() {
  const my = ui;
  try {
    await loadIndex();
  } catch (e) {
    console.warn(e);
    if (!my.alive) return;
    if (e?.format === true) showMsg({ title: '店點資料格式已更新', body: '請重新整理頁面。' });
    else showMsg({ title: '附近店點的資料載入失敗', body: '請檢查網路後再試一次。首頁的查詢器不受影響。', action: { label: '再試一次', fn: () => { hideMsg(); boot(); } } });
    return;
  }
  if (!my.alive) return;
  fillAreas();
  my.map?.setOverview(mem.index);
  // 不重新定位、不重抓已經有的格子、不播報
  if (mem.anchor) show({ announce: false, fit: true });
}

/** 店家活動的「今天」換了（頁面開著跨過午夜，由 app.js 呼叫）：重畫一次清單，收合列的那一行與展開區改依新的日期判斷。 */
export function promoDayChanged() {
  if (ui?.alive && ui.site && mem.groups && mem.promos && !mem.promos.off) { renderList({ keepSpot: true }); renderPromoSpots(); }
}

/** 頁面開著換了日期（由 app.js 呼叫，deps.TODAY 已經是新的）：店點資料的天數、排行、摘要與換期提醒依新的日期重算。這一頁不在畫面上時只清掉舊的排行。 */
export function dayChanged() {
  mem.best.clear();
  if (!ui?.alive) return;
  syncOld(); // 還沒選位置、沒有清單時也要更新
  if (!ui.site || !mem.groups) return;
  renderList({ keepSpot: true });
  renderSummary();
  renderPick();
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
  document.documentElement.classList.remove('n-row-open');
  mem.seq++; // 進行中的下載回來時不再動畫面
  mem.busy = false;
  mem.pins = null;
}
