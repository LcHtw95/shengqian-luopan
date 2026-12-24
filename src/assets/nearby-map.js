// 省錢羅盤｜附近店點的地圖（Leaflet）。這個檔只由 nearby.js 動態載入。
//
// 這裡只管「怎麼畫」：總覽泡泡、門市標記、基準點、圖磚與出處。要不要載入街道底圖由 nearby.js 決定（setTiles），
// 這個模組自己不會去連圖磚網域；進站的總覽圖一定沒有圖磚。
//
// 硬規則：所有通路的標記大小、顏色、圖層順序完全相同，只有文字不同。不得因通路、回饋高低或任何商業理由而異。
// 內容安全政策不允許行內樣式：divIcon 的 html 不可以含 style 屬性，外觀全部靠 className 與 style.css。
import { aggregateCells, distanceM } from './geo.js';
import { esc } from './render.js';

const OSM_COPYRIGHT = 'https://www.openstreetmap.org/copyright';
const TILE_FAIL_COUNT = 3; // 連續失敗這麼多張、中間沒有任何一張成功：判定底圖載不到（一開始就載不到，或載入過之後整個斷線）
const TILE_FAIL_MS = 6000; // 還沒有任何一張成功就過了這麼久：同上（請求被吊住不回應的情況）
const STORE_ZOOM = 12; // 門市標記從這一級開始顯示；「搜尋這個區域」也是
const LABEL_ZOOM = 9; // 簡圖上的地名從這一級開始顯示（更小的級數只畫縣市名）
const LABEL_MAX = 30;
const PIN_MAX = 60; // 同一個畫面最多畫幾個門市標記
const PIN_H = 44; // 一個標記佔的高度（點擊範圍）
const HINT_MS = 1600; // 「用兩指移動地圖」的提示顯示多久
const FAR_DY = 32; // 總覽圖上縣市名離泡泡中心的垂直距離（上或下）
const FAR_DX = 24; // 放在左右時，字的近端離泡泡中心的水平距離
const COAST_MAX_ZOOM = 10; // 簡圖上的海岸線輪廓畫到這一級為止（輪廓是簡化過的，再放大就和門市位置對不上）

/**
 * 簡圖用的台灣輪廓（本島、澎湖、金門、蘭嶼、綠島；每個環是 [緯度×1000, 經度×1000, …]）。本站自己放的靜態資料，不連任何第三方。
 * 來源：Natural Earth 1:10m 陸地（公共領域，naturalearthdata.com），取自 world-atlas 2.0.2 的 TopoJSON，再簡化到約 0.006 度；
 * 馬祖在這份資料裡沒有輪廓。只是讓人認得出「這是台灣」的示意，不是精確的海岸線，所以只在總覽的縮放級數畫。
 */
const COAST = [[24949,121906,24855,121823,24779,121805,24699,121820,24644,121816,24623,121827,24608,121852,24605,121881,24598,121881,24590,121841,24551,121856,24531,121852,24510,121827,24482,121841,24461,121805,24433,121780,24397,121780,24333,121759,24309,121773,24232,121697,24220,121697,24193,121661,24130,121640,24076,121607,24016,121629,23970,121607,23693,121539,23659,121521,23343,121463,23254,121409,23146,121399,23110,121381,23083,121348,22958,121298,22898,121255,22844,121190,22801,121190,22779,121179,22742,121143,22658,121028,22600,121003,22526,120949,22425,120923,22346,120880,22055,120880,22009,120862,21988,120837,21905,120841,21928,120823,21959,120769,21966,120736,21935,120729,21949,120700,21981,120704,22015,120682,22079,120682,22112,120697,22295,120621,22329,120592,22374,120571,22406,120517,22425,120513,22487,120401,22484,120380,22519,120333,22580,120286,22526,120333,22552,120329,22577,120315,22643,120247,22660,120239,22690,120254,22793,120200,22840,120203,22884,120175,22953,120164,22980,120142,22992,120160,23014,120171,23031,120167,23034,120142,23007,120128,23007,120113,23048,120106,23055,120092,23048,120085,23034,120067,23056,120052,23077,120059,23087,120095,23097,120099,23110,120059,23117,120059,23117,120088,23151,120059,23164,120063,23181,120088,23207,120077,23286,120110,23294,120124,23303,120110,23318,120117,23321,120149,23333,120146,23330,120121,23342,120121,23360,120131,23362,120164,23426,120135,23446,120142,23452,120131,23492,120157,23490,120124,23521,120124,23538,120142,23637,120142,23700,120171,23774,120189,23843,120247,23879,120257,23912,120293,24022,120340,24049,120362,24063,120387,24083,120391,24097,120412,24152,120423,24230,120491,24296,120513,24406,120571,24483,120650,24598,120697,24613,120729,24639,120743,24666,120779,24666,120826,24686,120823,24737,120859,24743,120873,24818,120909,24836,120902,24885,120927,24905,120952,24941,120963,25029,121031,25051,121060,25071,121129,25100,121175,25130,121330,25159,121377,25155,121413,25132,121431,25137,121442,25155,121431,25182,121395,25241,121435,25279,121499,25287,121539,25284,121582,25198,121651,25201,121683,25179,121676,25157,121705,25106,121906,25066,121899,25022,121921,25022,121967,25002,122007,24949,121906],[24522,118393,24527,118421,24505,118450,24461,118468,24431,118465,24416,118450,24436,118403,24433,118375,24390,118317,24409,118281,24426,118292,24478,118281,24493,118317,24470,118357,24473,118382,24522,118393],[23603,119649,23573,119667,23549,119667,23563,119642,23555,119617,23519,119581,23522,119545,23539,119527,23549,119530,23538,119541,23539,119573,23549,119588,23570,119559,23563,119552,23590,119552,23588,119566,23610,119613,23590,119606,23593,119642,23603,119649],[22045,121564,22015,121589,22008,121568,22018,121539,22048,121499,22067,121503,22082,121492,22082,121568,22045,121564],[23603,119476,23651,119501,23637,119516,23620,119501,23576,119494,23570,119473,23563,119458,23563,119444,23570,119444,23580,119476,23603,119476],[22660,121460,22676,121456,22678,121496,22670,121503,22644,121496,22634,121496,22636,121481,22660,121460],[23627,119573,23664,119545,23679,119566,23664,119591,23632,119591,23627,119573]];

/** 總覽泡泡合併成多大的格子（E5）：6 級以下 1°、7 到 8 級 0.5°、9 到 10 級 0.2°、11 級以上 0.1°（每一段的泡泡間距都在 44px 以上，不會互相重疊）。 */
const bubbleTarget = (zoom) => (zoom < 7 ? 100000 : zoom <= 8 ? 50000 : zoom <= 10 ? 20000 : 10000);

/** 兩個方框（[左, 上, 右, 下]）有沒有重疊。 */
const overlap = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

let leafletLoading = null;
/** 載入站內附的 Leaflet（傳統指令檔，會設定 window.L）與它的樣式表。已載入過就直接用；任一個失敗就拒絕。 */
function loadLeaflet(cfg) {
  const ready = () => window.L && typeof window.L.map === 'function';
  if (ready()) return Promise.resolve(window.L);
  if (leafletLoading) return leafletLoading;
  const dir = String(cfg.base || './') + String(cfg.leaflet || 'assets/vendor/leaflet/');
  // 一般版在網址後面帶版本（v 參數）；單頁版的網址一律不帶查詢字串
  const q = cfg.spa || !cfg.leafletVer ? '' : `?${new URLSearchParams({ v: cfg.leafletVer })}`;
  leafletLoading = new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `${dir}leaflet.css${q}`;
    const script = document.createElement('script');
    script.src = `${dir}leaflet.js${q}`;
    let left = 2;
    const fail = () => {
      // 失敗的標籤拿掉，下次（例如單頁版回到首頁）才會重試
      link.remove(); script.remove(); leafletLoading = null;
      reject(new Error('Leaflet 載入失敗'));
    };
    const done = () => { if (--left) return; if (ready()) resolve(window.L); else fail(); };
    link.addEventListener('load', done); link.addEventListener('error', fail);
    script.addEventListener('load', done); script.addEventListener('error', fail);
    document.head.append(link, script);
  });
  return leafletLoading;
}

/**
 * 建立地圖。
 * el：#n-map。
 * cfg：#nearby 的 data-* 解析結果（tiles、tileAttr、tileAttrUrl、tileCors、tileMax、minZoom、maxZoom、bounds、center、zoom、leaflet、leafletVer），
 *   加上 { calm, areas, base, spa, fixture }。
 * hooks：{ onPick(ch, i), onBubble(group), onMoved({ lat, lng, zoom, canSearch }), onTiles(state), onPins({ shown, total }) }。
 *   onBubble 的 group 是 geo.js aggregateCells() 的一筆，多一個 finest（已經是最細的格子，不能再放大細分）。
 *   onTiles 的 state：'loading'（剛加上圖磚層）、'on'（第一張圖磚成功）、'failed'（判定載不到，已移除圖磚層）、'off'（被關掉）。
 *   onPins：每次重畫門市標記之後回報畫了幾個、範圍內一共幾間（標記層沒顯示時 shown 是 0）。
 * 回傳：{ setOverview(index), setAnchor(a), setStores(markers), select(ch, i, opts), setTiles(on), retryTiles(), center(), remove(), fitBox(box) }。
 *   setAnchor(a)：a 是 { lat, lng, radius, label, accuracy, fit } 或 null；fit 不是 false 時把地圖移到剛好看得到整個半徑圈。
 *   setStores(markers)：[{ ch, i, lat, lng, abbr, title }]，範圍內所有的門市，依「先畫誰」排好（nearby.js 排：每個通路最近的一間優先，其次由近到遠）。
 *     實際畫的是目前畫面裡、彼此的點擊範圍不重疊的那些，最多 60 個；其餘的放大或移動地圖後才畫（每個畫出來的標記都點得到）。
 *   select(ch, i, { pan })：標出一間門市；pan 不是 false 時把地圖移過去（縮放不到看得清楚的程度就放大）。ch 給 null 是取消選取。
 *   fitBox({ south, west, north, east })：放大到這個方框（點了合併過的大泡泡時用），至少放大一級。
 * Leaflet 載入失敗時拋出錯誤（nearby.js 會改成只有清單）。
 */
export async function createMap(el, cfg, hooks) {
  hooks = hooks || {};
  const L = await loadLeaflet(cfg);
  if (!el || !el.isConnected) throw new Error('地圖容器已經不在文件裡');
  const calm = !!cfg.calm;
  const still = { animate: false };
  const move = calm ? still : undefined;
  const [[south, west], [north, east]] = cfg.bounds;

  // 以觸控為主的裝置（手機、平板）：單指留給捲動頁面，地圖用兩指移動與縮放。
  // 地圖佔了手機畫面的一大塊、又夾在按鈕和清單中間，單指一滑就被地圖吃掉的話，往下找清單的人會卡在這裡
  const touchFirst = typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
  const map = L.map(el, {
    zoomControl: false, attributionControl: false,
    minZoom: cfg.minZoom, maxZoom: cfg.maxZoom,
    maxBounds: [[south, west], [north, east]], maxBoundsViscosity: 1,
    scrollWheelZoom: false, keyboard: true, dragging: !touchFirst,
    zoomAnimation: !calm, fadeAnimation: !calm, markerZoomAnimation: !calm, inertia: !calm,
  });
  if (calm) {
    // 減少動態：Leaflet 的鍵盤處理固定呼叫有過場的 panBy()，不看建立地圖時關掉的那幾個選項。這裡讓這張地圖的 panBy 一律一步到位
    const panBy = map.panBy;
    map.panBy = function (offset, options) { return panBy.call(this, offset, { ...options, animate: false }); };
  }
  map.setView(cfg.center, cfg.zoom, still);
  el.classList.add('no-tiles'); // 還沒有圖磚：簡圖的底色與格線（style.css）

  // 縮放鈕：title 與 aria-label 要在建立時給，Leaflet 事後不會跟著改
  L.control.zoom({ zoomInTitle: '放大', zoomOutTitle: '縮小' }).addTo(map);
  L.control.scale({ imperial: false }).addTo(map);
  // 出處：自己建立，預設的旗幟圖示前綴才不會先閃一下。圖面上不必操作就看得到，不論有沒有底圖
  const attribution = L.control.attribution({ prefix: '<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>' }).addTo(map);
  const osmLink = `<a href="${OSM_COPYRIGHT}" target="_blank" rel="noopener">OpenStreetMap 貢獻者</a>`;
  const ATTR_STORES = cfg.fixture ? '示範店點（不是 OpenStreetMap 資料）' : `店點 © ${osmLink}`;
  const ATTR_BOTH = `店點與底圖 © ${osmLink}`;
  const sameSource = !cfg.fixture && cfg.tileAttrUrl === OSM_COPYRIGHT;
  const ATTR_TILES = cfg.tileAttrUrl
    ? `底圖 <a href="${esc(cfg.tileAttrUrl)}" target="_blank" rel="noopener">${esc(cfg.tileAttr || '')}</a>`
    : `底圖 ${esc(cfg.tileAttr || '')}`;
  let shownAttr = [];
  /** 圖磚層在不在，決定出處列寫什麼：店點一條；底圖開著而且同來源時合併成一條，不重複兩次。 */
  const syncAttribution = () => {
    for (const t of shownAttr) attribution.removeAttribution(t);
    shownAttr = !tile ? [ATTR_STORES] : sameSource ? [ATTR_BOTH] : [ATTR_STORES, ATTR_TILES];
    for (const t of shownAttr) attribution.addAttribution(t);
  };

  // 滑鼠滾輪：地圖被點過或取得焦點後才開，失去焦點或游標離開後關，捲頁面時才不會卡在地圖上
  const wheelOn = () => map.scrollWheelZoom.enable();
  const wheelOff = () => map.scrollWheelZoom.disable();
  map.on('click focus', wheelOn);
  map.on('blur mouseout', wheelOff);

  // ----- 圖層 -----
  const bubbles = L.layerGroup();
  // 台灣輪廓：畫在最底下（overlayPane），不攔點擊；顏色跟主題走（style.css 的 .n-coast）
  const coast = L.layerGroup(COAST.map((ring) => {
    const pts = [];
    for (let i = 0; i + 1 < ring.length; i += 2) pts.push([ring[i] / 1000, ring[i + 1] / 1000]);
    return L.polygon(pts, { interactive: false, className: 'n-coast', weight: 1.5, smoothFactor: 1 });
  }));
  // 總覽圖的說明：數字泡泡出現的時候，圖上有一句話講它是什麼、可以怎麼用（手機沒有滑鼠停留，看不到泡泡的 title）
  const legend = document.createElement('p');
  legend.className = `n-legend leaflet-control${cfg.fixture ? ' n-legend-low' : ''}`;
  legend.append('數字＝收錄的門市數');
  { const more = document.createElement('span'); more.className = 'n-legend-more'; more.textContent = '，點一下放大'; legend.append(more); } // 很窄的畫面只留前半句（樣式表收起後半句）
  let legendOff = false; // 進站調整視野時發現放不下（見 fitOverview）：這次就不顯示
  const showLegend = (on) => { if (on && !legendOff && !legend.isConnected) el.append(legend); else if ((!on || legendOff) && legend.isConnected) legend.remove(); };
  const labels = L.layerGroup();
  const pins = L.layerGroup();
  const anchorLayer = L.layerGroup().addTo(map);
  const pinByKey = new Map();
  let index = null;
  let anchor = null;
  let stores = [];
  let selected = null; // 'ch:i'
  let tile = null;
  let tileOk = false;
  let errRun = 0; // 連續失敗幾張（有一張成功就歸零）
  let tileTimer = 0;
  let batchOk = 0; // 這一批圖磚（Leaflet 的 loading 到 load 之間）成功與失敗各幾張
  let batchErr = 0;
  let dead = false;
  let pinBoxes = []; // 目前畫出來的門市標記各自佔的方框（容器座標）
  let anchorText = null; // 基準點的文字標籤（Leaflet 標記）
  let anchorBox = null; // 它佔的方框

  let fitted = false; // 進站的視野只調整一次
  let moved = false; // 使用者動過地圖（或已經設過基準點）之後，就不再自己調整進站的視野
  let hintTimer = 0;
  const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

  const keyOf = (ch, i) => `${ch}:${i}`;
  /** 「搜尋這個區域」該不該出現：縮放在 12 級以上，而且（沒有基準點，或地圖中心離基準點超過半徑的三分之一）。 */
  const canSearch = () => {
    if (map.getZoom() < STORE_ZOOM) return false;
    const c = map.getCenter();
    return !anchor || distanceM(c.lat, c.lng, anchor.lat, anchor.lng) > anchor.radius / 3;
  };
  const toggleLayer = (layer, on) => { if (on && !map.hasLayer(layer)) layer.addTo(map); else if (!on && map.hasLayer(layer)) map.removeLayer(layer); };

  /** 總覽泡泡：沒有基準點時、或縮放在 11 級以下時顯示；依縮放合併，zoomend 時重算。 */
  function drawBubbles() {
    bubbles.clearLayers();
    const zoom = map.getZoom();
    const show = !!index && (!anchor || zoom < STORE_ZOOM);
    toggleLayer(bubbles, show);
    showLegend(show);
    if (!show) return;
    const target = Math.max(bubbleTarget(zoom), index.cellE5);
    const finest = Math.max(1, Math.round(target / index.cellE5)) === 1;
    for (const g of aggregateCells(index.cells, index.cellE5, target)) {
      const n = Math.round(g.n);
      const size = n < 100 ? 's' : n < 1000 ? 'm' : 'l';
      // 44px 的點擊範圍裡一個不超過 40px 的圓；數字是本站自己算的筆數
      const text = `這一帶收錄 ${n} 間門市`;
      // 數字本身沒有說明：給它一個讀得出來的名稱（title 只有滑鼠停留時看得到，也不會進無障礙樹）
      const icon = L.divIcon({ className: 'n-bubble', html: `<span class="n-bubble-in n-bubble-${size}" role="img" aria-label="${esc(text)}">${n}</span>`, iconSize: [44, 44] });
      const m = L.marker([g.lat, g.lng], { icon, keyboard: false, title: text, alt: text });
      m.on('click', () => hooks.onBubble?.({ ...g, finest }));
      bubbles.addLayer(m);
    }
  }

  /** 地圖上不能放標記的地方：縮放鈕、比例尺、出處列、簡圖右上角的「北」，以及「搜尋這個區域」按鈕出現時它佔的那一塊。 */
  function blocked() {
    const size = map.getSize();
    const base = el.getBoundingClientRect();
    const out = [...el.querySelectorAll('.leaflet-control')].map((c) => { const r = c.getBoundingClientRect(); return [r.left - base.left - 2, r.top - base.top - 2, r.right - base.left + 2, r.bottom - base.top + 2]; })
      .filter((b) => b[2] > b[0] && b[3] > b[1]);
    if (!tile) out.push([size.x - 4.5 * rootPx, 0, size.x, 2 * rootPx]);
    if (canSearch()) out.push([size.x / 2 - 6 * rootPx, size.y - 6 * rootPx, size.x / 2 + 6 * rootPx, size.y - 2.4 * rootPx]);
    return out;
  }
  /** 一個標記佔的寬度（估算，寧可寬一點）：膠囊的文字寬加內距與邊框，至少是 44px 的點擊範圍。 */
  const pinWidth = (abbr) => { let w = 0; for (const c of String(abbr)) w += c.codePointAt(0) > 0x2e7f ? 1.02 : 0.64; return Math.max(PIN_H, Math.ceil(w * 0.75 * rootPx + 22)); };

  /**
   * 門市標記：有基準點而且縮放在 12 級以上時顯示。每個標記的樣式完全相同，只有文字不同。
   * 門市密集的地方標記會互相蓋住、點不到，所以只畫「目前畫面裡、點擊範圍彼此不重疊」的那些（依 setStores 給的順序先到先畫，最多 60 個）；
   * 放大或移動地圖後重畫，原本擠掉的就會出現。選取中的那一間一定畫，而且在最上層。
   */
  function drawPins() {
    pins.clearLayers();
    pinByKey.clear();
    const show = !!anchor && map.getZoom() >= STORE_ZOOM;
    toggleLayer(pins, show);
    if (!show) { pinBoxes = []; drawAnchorLabel(); drawLabels(); hooks.onPins?.({ shown: 0, total: stores.length }); return; }
    const size = map.getSize();
    const taken = blocked();
    const chosen = [];
    const add = (s, forced) => {
      const pt = map.latLngToContainerPoint([s.lat, s.lng]);
      if (!forced && (pt.x < 0 || pt.y < 0 || pt.x > size.x || pt.y > size.y)) return;
      const hw = (pinWidth(s.abbr) * (forced ? 1.2 : 1)) / 2 + 1;
      const hh = (PIN_H * (forced ? 1.2 : 1)) / 2 + 1;
      const box = [pt.x - hw, pt.y - hh, pt.x + hw, pt.y + hh];
      if (!forced && taken.some((b) => overlap(b, box))) return;
      taken.push(box);
      chosen.push(s);
    };
    const sel = selected ? stores.find((s) => keyOf(s.ch, s.i) === selected) : null;
    if (sel) add(sel, true);
    for (const s of stores) {
      if (chosen.length >= PIN_MAX) break;
      if (s !== sel) add(s, false);
    }
    // 畫出來的膠囊實際佔的方框（比點擊範圍小）：基準點的文字標籤與簡圖上的地名要避開它們
    pinBoxes = chosen.map((s) => {
      const pt = map.latLngToContainerPoint([s.lat, s.lng]);
      const k = keyOf(s.ch, s.i) === selected ? 1.2 : 1;
      const hw = ((pinWidth(s.abbr) - 8) * k) / 2;
      return [pt.x - hw, pt.y - 15 * k, pt.x + hw, pt.y + 15 * k];
    });
    for (const s of chosen) {
      const key = keyOf(s.ch, s.i);
      const on = key === selected;
      // 名稱放在膠囊上（role=img 加 aria-label）：縮寫本身讀不出是哪一間；title 只有滑鼠停留時看得到
      const icon = L.divIcon({ className: `n-pin${on ? ' is-sel' : ''}`, html: `<span class="n-pin-in" role="img" aria-label="${esc(s.title || s.abbr)}">${esc(s.abbr)}</span>`, iconSize: [44, 44] });
      const m = L.marker([s.lat, s.lng], { icon, keyboard: false, title: s.title || '', alt: s.title || '', zIndexOffset: on ? 1000 : 0 });
      m.on('click', () => hooks.onPick?.(s.ch, s.i));
      pins.addLayer(m);
      pinByKey.set(key, m);
    }
    drawAnchorLabel();
    drawLabels();
    hooks.onPins?.({ shown: chosen.length, total: stores.length });
  }

  /**
   * 簡圖上的地名（沒有圖磚時才畫，幫忙辨認哪裡是哪裡）：目前看得到的範圍內最多 30 個，縣市中心與車站優先。
   * 8 級以下（進站的總覽）只畫縣市名（地名表裡縣市中心那一筆的縣市），寫在最近那顆數字泡泡的旁邊：依序試右、左、下、上。
   * 會和數字泡泡、門市標記、基準點與它的標籤、控制項、右上角的「北」或別的地名疊在一起的就不畫。
   * 同一層也管台灣輪廓：沒有圖磚、縮放在總覽的級數時才畫。
   */
  function drawLabels() {
    labels.clearLayers();
    const zoom = map.getZoom();
    toggleLayer(coast, !tile && zoom <= COAST_MAX_ZOOM);
    const show = !tile && Array.isArray(cfg.areas) && cfg.areas.length > 0;
    toggleLayer(labels, show);
    if (!show) return;
    const far = zoom < LABEL_ZOOM;
    const view = map.getBounds();
    const rank = { city: 0, station: 1, district: 2 };
    const inView = cfg.areas.filter((a) => view.contains([a.lat, a.lng]))
      .sort((a, b) => (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3));
    // 8 級以下只畫縣市；9、10 級只畫縣市中心與車站，免得鄉鎮名擠成一片
    const list = (far ? inView.filter((a) => a.kind === 'city') : zoom < 11 ? inView.filter((a) => a.kind !== 'district') : inView).slice(0, LABEL_MAX);
    const taken = blocked();
    const size = map.getSize();
    const bubblePts = [];
    if (map.hasLayer(bubbles)) {
      bubbles.eachLayer((m) => { const pt = map.latLngToContainerPoint(m.getLatLng()); bubblePts.push(pt); taken.push([pt.x - 21, pt.y - 21, pt.x + 21, pt.y + 21]); });
    }
    if (map.hasLayer(pins)) taken.push(...pinBoxes);
    if (anchor) {
      const pt = map.latLngToContainerPoint([anchor.lat, anchor.lng]);
      taken.push([pt.x - 9, pt.y - 9, pt.x + 9, pt.y + 9]);
      if (anchorBox) taken.push(anchorBox);
    }
    // 總覽圖：每個縣市找最近的一顆泡泡（48px 以內），一顆泡泡只給離它最近的那個縣市用。
    // 沒搶到的縣市不寫（寫在別人的泡泡旁邊，位置會差一個縣市，反而誤導）
    const owner = new Map();
    if (far) {
      for (const a of list) {
        const pt = map.latLngToContainerPoint([a.lat, a.lng]);
        let best = null;
        bubblePts.forEach((b, i) => { const d = Math.hypot(b.x - pt.x, b.y - pt.y); if (d <= 48 && (!best || d < best.d)) best = { d, i }; });
        if (best && (!owner.has(best.i) || best.d < owner.get(best.i).d)) owner.set(best.i, { d: best.d, a });
        else if (!best) owner.set(`self:${a.id}`, { d: 0, a });
      }
    }
    const byArea = new Map([...owner].map(([k, v]) => [v.a, k]));
    for (const a of list) {
      if (far && !byArea.has(a)) continue;
      let pt = map.latLngToContainerPoint([a.lat, a.lng]);
      // 總覽圖寫縣市名（地名表裡那一筆的名稱是「台北市政府」「桃園車站」這種地標）
      const text = far && typeof a.group === 'string' && a.group ? a.group : a.name;
      // 字的大小是 12px：一個中文字約 12px 寬（估算，寧可寬一點）
      const hw = ([...text].length * 12.5) / 2 + 2;
      // 可以放的位置（相對於基準的偏移）：平常就寫在那個點上。
      // 總覽圖以那顆泡泡為基準，依序試它的右、左、下、上（沿海的縣市通常有一邊是海，那一邊沒有別的泡泡），繞得過一顆泡泡（半徑 21px）才算放得下
      let spots = [[0, 0]];
      if (far) {
        const k = byArea.get(a);
        if (typeof k === 'number') pt = bubblePts[k];
        spots = [[hw + FAR_DX, 0], [-hw - FAR_DX, 0], [0, FAR_DY], [0, -FAR_DY]];
      }
      for (const [dx, dy] of spots) {
        const box = [pt.x + dx - hw, pt.y + dy - 9, pt.x + dx + hw, pt.y + dy + 9];
        if (far && (box[0] < 2 || box[1] < 2 || box[2] > size.x - 2 || box[3] > size.y - 2)) continue; // 會被地圖邊緣切掉
        if (taken.some((t) => overlap(t, box))) continue;
        taken.push(box);
        const icon = L.divIcon({ className: far ? 'n-place n-place-far' : 'n-place', html: `<span>${esc(text)}</span>`, iconSize: [0, 0] });
        const at = dx || dy ? map.containerPointToLatLng([pt.x + dx, pt.y + dy]) : [a.lat, a.lng];
        labels.addLayer(L.marker(at, { icon, interactive: false, keyboard: false, zIndexOffset: -3000 }));
        break;
      }
    }
  }

  /** 基準點（靜態圓點，不做脈動動畫）、半徑圈與定位誤差圈。文字標籤另外畫（drawAnchorLabel），要看門市標記畫在哪裡才決定放哪一邊。 */
  function drawAnchor() {
    anchorLayer.clearLayers();
    anchorText = null;
    anchorBox = null;
    if (!anchor) return;
    const at = [anchor.lat, anchor.lng];
    if (anchor.accuracy >= 50 && anchor.accuracy <= 5000) {
      anchorLayer.addLayer(L.circle(at, { radius: anchor.accuracy, interactive: false, stroke: false, fillColor: '#1d4f91', fillOpacity: 0.12 }));
    }
    anchorLayer.addLayer(L.circle(at, { radius: anchor.radius, interactive: false, fill: false, color: '#1d4f91', weight: 1.5, dashArray: '6 6', className: 'n-ring' }));
    // 圓點畫在門市標記下面：就在基準點上的那一間（例如人就站在店門口）標記的字才不會被圓點切開；基準點在哪裡由旁邊的文字標籤說明
    const dot = L.divIcon({ className: 'n-anchor', html: '<span class="n-anchor-dot"></span>', iconSize: [16, 16] });
    anchorLayer.addLayer(L.marker(at, { icon: dot, interactive: false, keyboard: false, zIndexOffset: -1000 }));
  }
  /**
   * 基準點的文字標籤（「你的位置」或地名）：畫在門市標記的上層，不讓最近的那幾間把字蓋住，也不蓋住它們。
   * 位置：圓點四周由近到遠一圈一圈試（同樣遠時先試下方），取第一個不壓到任何門市標記、不蓋住圓點、不超出地圖的；
   * 附近密到沒有空位時取壓到最少的那一個。標籤自己是一個放在那個位置的標記（不用行內樣式位移）；縮放或移動後在 moveend 重排。不攔點擊。
   */
  function drawAnchorLabel() {
    if (anchorText) { anchorLayer.removeLayer(anchorText); anchorText = null; }
    anchorBox = null;
    if (!anchor || !anchor.label) return;
    const pt = map.latLngToContainerPoint([anchor.lat, anchor.lng]);
    const hw = ([...anchor.label].length * 12.5) / 2 + 7;
    const boxes = map.hasLayer(pins) ? pinBoxes : [];
    const size = map.getSize();
    const dot = [pt.x - 9, pt.y - 9, pt.x + 9, pt.y + 9];
    const spots = [];
    for (const dy of [19, -19, 0, 30, -30, 41, -41, 52, -52, 63, -63, 74, -74]) {
      for (const dx of [0, hw / 2, -hw / 2, hw, -hw, hw + 10, -hw - 10, hw * 1.5 + 10, -hw * 1.5 - 10, hw * 2 + 12, -hw * 2 - 12]) {
        const box = [pt.x + dx - hw, pt.y + dy - 10, pt.x + dx + hw, pt.y + dy + 10];
        if (overlap(box, dot)) continue;
        spots.push({ dx, dy, box, far: dx * dx * 0.6 + dy * dy });
      }
    }
    spots.sort((p, q) => p.far - q.far); // 穩定排序：同樣遠時先試下方
    const cost = (box) => boxes.reduce((n, b) => (overlap(b, [box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2]) ? n + (Math.min(b[2], box[2] + 2) - Math.max(b[0], box[0] - 2)) * (Math.min(b[3], box[3] + 2) - Math.max(b[1], box[1] - 2)) + 1 : n), 0)
      + (box[0] < 2 || box[1] < 2 || box[2] > size.x - 2 || box[3] > size.y - 2 ? 1e6 : 0);
    let best = spots[0];
    let least = Infinity;
    for (const sp of spots) {
      const c = cost(sp.box);
      if (c < least) { least = c; best = sp; }
      if (c === 0) break;
    }
    anchorBox = best.box;
    const text = L.divIcon({ className: 'n-anchor', html: `<span class="n-anchor-t">${esc(anchor.label)}</span>`, iconSize: [16, 16] });
    anchorText = L.marker(map.containerPointToLatLng([pt.x + best.dx, pt.y + best.dy]), { icon: text, interactive: false, keyboard: false, zIndexOffset: 1500 });
    anchorLayer.addLayer(anchorText);
  }

  function report() {
    const c = map.getCenter();
    hooks.onMoved?.({ lat: c.lat, lng: c.lng, zoom: map.getZoom(), canSearch: canSearch() });
  }

  // data-zoom：目前的縮放級數（給樣式與驗收用；地圖中心的座標不放進 DOM）
  const markZoom = () => { el.dataset.zoom = String(map.getZoom()); };
  // 縮放之後 Leaflet 也會發 moveend：標記與地名都在 moveend 重畫（畫面裡有哪些、哪些擠得下，移動後都會變）
  // 比設定的最小縮放再小一級時（很窄的畫面才會開放），畫面比設定的邊界還大：邊界跟著放寬，不然地圖會被硬拉回邊界的正中央、北邊的泡泡被切掉
  const homeBounds = L.latLngBounds([[south, west], [north, east]]);
  let wide = false;
  const syncBounds = (zoom) => {
    const want = zoom < cfg.minZoom;
    if (want === wide) return;
    wide = want;
    map.setMaxBounds(want ? homeBounds.pad(0.4) : homeBounds);
  };
  map.on('zoomend', () => { syncBounds(map.getZoom()); markZoom(); drawBubbles(); });
  map.on('moveend', () => { drawPins(); report(); }); // drawPins 畫完會接著排基準點的標籤與簡圖上的地名
  // 使用者自己動了地圖（拖曳、縮放鈕、鍵盤、滾輪、點泡泡）：之後不再調整進站的視野
  map.on('dragstart zoomstart', () => { moved = true; });
  map.on('keydown', () => { moved = true; });

  // 觸控裝置：單指在地圖上滑動時頁面照常捲動，同時提示要用兩指（提示寫在樣式表的 ::before，不攔點擊）
  const onTouchStart = (e) => { touchAt = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; };
  const onTouchMove = (e) => {
    // 兩指：不讓瀏覽器把它當成捲動頁面，留給地圖移動與縮放
    if (e.touches.length > 1) { if (e.cancelable) e.preventDefault(); hideHint(); return; }
    if (!touchAt || Math.hypot(e.touches[0].clientX - touchAt[0], e.touches[0].clientY - touchAt[1]) < 12) return;
    el.classList.add('n-two-finger');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(hideHint, HINT_MS);
  };
  const hideHint = () => { clearTimeout(hintTimer); hintTimer = 0; el.classList.remove('n-two-finger'); };
  let touchAt = null;
  if (touchFirst) {
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
  }

  // ----- 圖磚 -----
  function dropTiles() {
    clearTimeout(tileTimer);
    tileTimer = 0;
    // 先移除再解除監聽：Leaflet 靠圖層自己的 remove 事件把掛在地圖上的監聽拿掉，先 off() 會讓它們留在地圖上
    if (tile) { const t = tile; tile = null; map.removeLayer(t); t.off(); }
    el.classList.add('no-tiles');
    syncAttribution();
    drawLabels();
  }
  /** 判定底圖載不到：移除圖磚層（不再送請求），退回簡圖。 */
  function failTiles() {
    if (dead) return;
    dropTiles();
    hooks.onTiles?.('failed');
  }
  function addTiles() {
    if (!cfg.tiles || tile || dead) return;
    tileOk = false;
    errRun = 0;
    if (navigator.onLine === false) { failTiles(); return; }
    tile = L.tileLayer(cfg.tiles, {
      maxZoom: cfg.tileMax || 19,
      // anonymous：請求不帶對方網域的 cookie（使用者登入過圖磚來源的網站時，圖磚請求才不會和身分連起來）
      crossOrigin: cfg.tileCors === 'anonymous' ? 'anonymous' : false,
      referrerPolicy: 'strict-origin-when-cross-origin',
      updateWhenIdle: true, keepBuffer: 1, detectRetina: false,
    });
    const t = tile;
    // 移除圖磚層要等這一輪事件處理完：Leaflet 發完 tileerror、load 之後還會繼續用到這個圖層
    const failSoon = (still) => setTimeout(() => { if (tile === t && still()) failTiles(); }, 0);
    tile.on('loading', () => {
      batchOk = 0;
      batchErr = 0;
      // 已經成功過之後的每一批也計時：整批吊住不回應（中途斷線）時同樣退回簡圖
      if (tileOk) { clearTimeout(tileTimer); tileTimer = setTimeout(() => { if (tile === t && batchOk === 0) failTiles(); }, TILE_FAIL_MS); }
    });
    tile.on('tileload', () => {
      batchOk++;
      errRun = 0;
      clearTimeout(tileTimer);
      tileTimer = 0;
      if (tileOk) return;
      tileOk = true;
      el.classList.remove('no-tiles');
      hooks.onTiles?.('on');
    });
    // 連續失敗 3 張：不論之前有沒有成功過都退回簡圖（成功過之後整個斷線時，畫面會是沒有格線也沒有地名的空白底）。
    // 夾在成功之間的零星失敗不處理（Leaflet 會留白，不會出現破圖圖示）
    tile.on('tileerror', () => {
      batchErr++;
      if (++errRun === TILE_FAIL_COUNT) failSoon(() => errRun >= TILE_FAIL_COUNT);
    });
    // 還沒有任何一張成功、而這一批（不到 3 張的小地圖）全部失敗：同樣判定載不到，不必等計時
    tile.on('load', () => { if (!tileOk && batchErr > 0 && batchOk === 0) failSoon(() => !tileOk); });
    tile.addTo(map);
    syncAttribution();
    drawLabels();
    tileTimer = setTimeout(() => { if (!tileOk) failTiles(); }, TILE_FAIL_MS);
    hooks.onTiles?.('loading');
  }

  // 中途離線：圖磚層還在的話退回簡圖（之後的請求只會一張張失敗）
  const onOffline = () => { if (tile) failTiles(); };
  window.addEventListener('offline', onOffline);

  /**
   * 進站的視野：設定檔的中心在矮的地圖上（手機）會把門市最多的北部切到畫面外。
   * 這裡在設定的縮放級數下找一個中心，讓「整顆看得到、沒有被控制項蓋住的泡泡」涵蓋最多的門市；一樣多就取離設定的中心最近的。
   * 地圖太矮、這一級放不下整個本島時，另外允許多縮小一級（泡泡合併成 1° 一個），讓使用者按「縮小」看得到全貌。
   */
  function fitOverview() {
    if (!index) return;
    const size = map.getSize();
    if (!(size.x > 0) || !(size.y > 0)) return;
    const base = el.getBoundingClientRect();
    const wallsOf = (skip) => [...el.querySelectorAll('.leaflet-control')].filter((c) => c !== skip).map((c) => { const r = c.getBoundingClientRect(); return [r.left - base.left, r.top - base.top, r.right - base.left, r.bottom - base.top]; });
    let walls = wallsOf(null);
    // 在某一級縮放下，把地圖中心放在哪裡，整顆看得到（沒有被控制項蓋住）的泡泡涵蓋最多門市；一樣多時挑離預設中心最近的
    const bestAt = (zoom) => {
      const groups = aggregateCells(index.cells, index.cellE5, Math.max(bubbleTarget(zoom), index.cellE5));
      if (!groups.length) return null;
      const pts = groups.map((g) => { const p = map.project([g.lat, g.lng], zoom); return { x: p.x, y: p.y, n: g.n }; });
      const c0 = map.project(cfg.center, zoom);
      const seen = (cx, cy) => {
        let n = 0;
        for (const p of pts) {
          const x = p.x - cx + size.x / 2;
          const y = p.y - cy + size.y / 2;
          const box = [x - 22, y - 22, x + 22, y + 22];
          if (box[0] >= 0 && box[1] >= 0 && box[2] <= size.x && box[3] <= size.y && !walls.some((w) => overlap(w, box))) n += p.n;
        }
        return n;
      };
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      let best = { n: seen(c0.x, c0.y), d: 0, x: c0.x, y: c0.y };
      for (let cy = Math.min(...ys); cy <= Math.max(...ys); cy += 8) {
        for (let cx = Math.min(...xs); cx <= Math.max(...xs); cx += 8) {
          const n = seen(cx, cy);
          const d = Math.hypot(cx - c0.x, cy - c0.y);
          if (n > best.n || (n === best.n && d < best.d)) best = { n, d, x: cx, y: cy };
        }
      }
      const total = pts.reduce((sum, p) => sum + p.n, 0);
      return { ...best, zoom, share: total ? best.n / total : 1 };
    };
    let pick = bestAt(map.getZoom());
    if (!pick) return;
    if (legend.isConnected) {
      // 圖上的那句說明也佔位置。很小的地圖上，它如果讓看得到的門市少掉 2% 以上（擋到一顆有份量的泡泡），就不顯示它：泡泡比說明重要
      walls = wallsOf(legend);
      const bare = bestAt(map.getZoom());
      if (bare && pick.share < 0.95 && bare.share - pick.share > 0.02) { legendOff = true; showLegend(false); pick = bare; } else walls = wallsOf(null);
    }
    if (pick.share < 0.95 && cfg.minZoom > 1) {
      // 這一級放不下九成五以上的門市：允許多縮小一級；連八成都放不下（很窄的手機）就直接從縮小一級開始，整個本島一眼看得到
      if (map.getMinZoom() >= cfg.minZoom) map.setMinZoom(cfg.minZoom - 1);
      if (pick.share < 0.8) {
        const out = bestAt(pick.zoom - 1);
        if (out && out.share > pick.share) pick = out;
      }
    }
    syncBounds(pick.zoom);
    if (pick.d > 0 || pick.zoom !== map.getZoom()) map.setView(map.unproject([pick.x, pick.y], pick.zoom), pick.zoom, still);
  }

  // 容器的寬度會因為版面變動（清單變長出現捲軸、詢問列出現）而改變，不只是視窗縮放
  const resizer = 'ResizeObserver' in window ? new ResizeObserver(() => { if (!dead) map.invalidateSize({ animate: false, pan: false }); }) : null;
  resizer?.observe(el);

  syncAttribution();
  markZoom();
  drawLabels();
  report();

  return {
    /** 索引檔（{ cellE5, cells }）：畫各區收錄門市數的總覽。 */
    setOverview(idx) {
      index = idx && idx.cells && idx.cellE5 > 0 ? idx : null;
      // 圖上的說明先放上去，調整進站的視野時才會把它算成「被蓋住的地方」
      showLegend(!!index && (!anchor || map.getZoom() < STORE_ZOOM));
      if (index && !fitted && !anchor && !moved) { fitted = true; fitOverview(); }
      drawBubbles();
      drawLabels();
    },
    setAnchor(a) {
      anchor = a && Number.isFinite(a.lat) && Number.isFinite(a.lng)
        ? { lat: a.lat, lng: a.lng, radius: a.radius > 0 ? a.radius : 1000, label: a.label || '', accuracy: Number(a.accuracy) || 0 }
        : null;
      if (anchor) moved = true;
      drawAnchor();
      if (anchor && a.fit !== false) {
        // 剛好看得到整個半徑圈；很窄的畫面配 5 公里時圈會超出去一點，但至少放大到看得到門市標記的級數
        const at = L.latLng(anchor.lat, anchor.lng);
        const zoom = map.getBoundsZoom(at.toBounds(anchor.radius * 2), false, L.point(24, 24));
        map.setView(at, Math.min(cfg.maxZoom, Math.max(STORE_ZOOM, zoom)), still);
      }
      drawBubbles();
      drawPins();
      report();
    },
    setStores(list) {
      stores = Array.isArray(list) ? list.filter((s) => s && Number.isFinite(s.lat) && Number.isFinite(s.lng)) : [];
      drawPins();
    },
    select(ch, i, opts = {}) {
      selected = ch == null ? null : keyOf(ch, i);
      const s = selected ? stores.find((x) => keyOf(x.ch, x.i) === selected) : null;
      if (s && opts.pan !== false) {
        const zoom = Math.max(map.getZoom(), Math.min(15, cfg.maxZoom));
        if (zoom !== map.getZoom()) map.setView([s.lat, s.lng], zoom, move);
        else map.panTo([s.lat, s.lng], move);
      }
      drawPins();
    },
    setTiles(on) {
      if (dead || !cfg.tiles) return;
      if (on) addTiles();
      else if (tile) { dropTiles(); hooks.onTiles?.('off'); }
    },
    retryTiles() {
      if (dead || !cfg.tiles) return;
      if (tile) dropTiles();
      addTiles();
    },
    center() {
      const c = map.getCenter();
      return { lat: c.lat, lng: c.lng, zoom: map.getZoom() };
    },
    fitBox(box) {
      if (!box) return;
      const b = L.latLngBounds([box.south, box.west], [box.north, box.east]);
      const zoom = Math.min(cfg.maxZoom, Math.max(map.getBoundsZoom(b), map.getZoom() + 1));
      map.setView(b.getCenter(), zoom, move);
    },
    remove() {
      if (dead) return;
      dead = true;
      clearTimeout(tileTimer);
      hideHint();
      window.removeEventListener('offline', onOffline);
      if (touchFirst) { el.removeEventListener('touchstart', onTouchStart); el.removeEventListener('touchmove', onTouchMove); }
      resizer?.disconnect();
      map.remove();
      legend.remove();
      el.classList.remove('no-tiles', 'n-two-finger');
      delete el.dataset.zoom;
    },
  };
}
