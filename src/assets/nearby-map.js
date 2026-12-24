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
const TILE_FAIL_COUNT = 3; // 還沒有任何一張成功就失敗這麼多張：判定底圖載不到
const TILE_FAIL_MS = 6000; // 還沒有任何一張成功就過了這麼久：同上（請求被吊住不回應的情況）
const STORE_ZOOM = 12; // 門市標記從這一級開始顯示；「搜尋這個區域」也是
const LABEL_ZOOM = 9; // 簡圖上的地名從這一級開始顯示
const LABEL_MAX = 30;

/** 總覽泡泡合併成多大的格子（E5）：8 級以下 0.5°、9 到 10 級 0.2°、11 級以上 0.1°。 */
const bubbleTarget = (zoom) => (zoom <= 8 ? 50000 : zoom <= 10 ? 20000 : 10000);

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
 * hooks：{ onPick(ch, i), onBubble(group), onMoved({ lat, lng, zoom, canSearch }), onTiles(state) }。
 *   onBubble 的 group 是 geo.js aggregateCells() 的一筆，多一個 finest（已經是最細的格子，不能再放大細分）。
 *   onTiles 的 state：'loading'（剛加上圖磚層）、'on'（第一張圖磚成功）、'failed'（判定載不到，已移除圖磚層）、'off'（被關掉）。
 * 回傳：{ setOverview(index), setAnchor(a), setStores(markers), select(ch, i, opts), setTiles(on), retryTiles(), center(), remove(), fitBox(box) }。
 *   setAnchor(a)：a 是 { lat, lng, radius, label, accuracy, fit } 或 null；fit 不是 false 時把地圖移到剛好看得到整個半徑圈。
 *   setStores(markers)：[{ ch, i, lat, lng, abbr, title }]，畫的就是這些（要畫哪幾間由 nearby.js 用 pickMarkers 決定）。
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

  const map = L.map(el, {
    zoomControl: false, attributionControl: false,
    minZoom: cfg.minZoom, maxZoom: cfg.maxZoom,
    maxBounds: [[south, west], [north, east]], maxBoundsViscosity: 1,
    scrollWheelZoom: false, keyboard: true,
    zoomAnimation: !calm, fadeAnimation: !calm, markerZoomAnimation: !calm, inertia: !calm,
  });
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
  let tileErrors = 0;
  let tileTimer = 0;
  let dead = false;

  const keyOf = (ch, i) => `${ch}:${i}`;
  const toggleLayer = (layer, on) => { if (on && !map.hasLayer(layer)) layer.addTo(map); else if (!on && map.hasLayer(layer)) map.removeLayer(layer); };

  /** 總覽泡泡：沒有基準點時、或縮放在 11 級以下時顯示；依縮放合併，zoomend 時重算。 */
  function drawBubbles() {
    bubbles.clearLayers();
    const zoom = map.getZoom();
    const show = !!index && (!anchor || zoom < STORE_ZOOM);
    toggleLayer(bubbles, show);
    if (!show) return;
    const target = Math.max(bubbleTarget(zoom), index.cellE5);
    const finest = Math.max(1, Math.round(target / index.cellE5)) === 1;
    for (const g of aggregateCells(index.cells, index.cellE5, target)) {
      const n = Math.round(g.n);
      const size = n < 100 ? 's' : n < 1000 ? 'm' : 'l';
      // 44px 的點擊範圍裡一個不超過 40px 的圓；數字是本站自己算的筆數
      const icon = L.divIcon({ className: 'n-bubble', html: `<span class="n-bubble-in n-bubble-${size}">${n}</span>`, iconSize: [44, 44] });
      const text = `這一帶收錄 ${n} 間門市`;
      const m = L.marker([g.lat, g.lng], { icon, keyboard: false, title: text, alt: text });
      m.on('click', () => hooks.onBubble?.({ ...g, finest }));
      bubbles.addLayer(m);
    }
  }

  /** 門市標記：有基準點而且縮放在 12 級以上時顯示。每個標記的樣式完全相同，只有文字不同。 */
  function drawPins() {
    pins.clearLayers();
    pinByKey.clear();
    const show = !!anchor && map.getZoom() >= STORE_ZOOM;
    toggleLayer(pins, show);
    if (!show) return;
    for (const s of stores) {
      const key = keyOf(s.ch, s.i);
      const on = key === selected;
      const icon = L.divIcon({ className: `n-pin${on ? ' is-sel' : ''}`, html: `<span class="n-pin-in">${esc(s.abbr)}</span>`, iconSize: [44, 44] });
      const m = L.marker([s.lat, s.lng], { icon, keyboard: false, title: s.title || '', alt: s.title || '', zIndexOffset: on ? 1000 : 0 });
      m.on('click', () => hooks.onPick?.(s.ch, s.i));
      pins.addLayer(m);
      pinByKey.set(key, m);
    }
  }

  /** 簡圖上的地名（沒有圖磚時才畫，幫忙辨認哪裡是哪裡）：目前看得到的範圍內最多 30 個，縣市中心與車站優先。 */
  function drawLabels() {
    labels.clearLayers();
    const zoom = map.getZoom();
    const show = !tile && zoom >= LABEL_ZOOM && Array.isArray(cfg.areas) && cfg.areas.length > 0;
    toggleLayer(labels, show);
    if (!show) return;
    const view = map.getBounds();
    const rank = { city: 0, station: 1, district: 2 };
    const inView = cfg.areas.filter((a) => view.contains([a.lat, a.lng]))
      .sort((a, b) => (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3));
    // 9、10 級只畫縣市中心與車站，免得鄉鎮名擠成一片
    const list = (zoom < 11 ? inView.filter((a) => a.kind !== 'district') : inView).slice(0, LABEL_MAX);
    // 兩個地名的位置太近（字會疊在一起）就只留排在前面的那一個
    const placed = [];
    for (const a of list) {
      const pt = map.latLngToContainerPoint([a.lat, a.lng]);
      if (placed.some((q) => Math.abs(q.x - pt.x) < 84 && Math.abs(q.y - pt.y) < 20)) continue;
      placed.push(pt);
      const icon = L.divIcon({ className: 'n-place', html: `<span>${esc(a.name)}</span>`, iconSize: [0, 0] });
      labels.addLayer(L.marker([a.lat, a.lng], { icon, interactive: false, keyboard: false, zIndexOffset: -3000 }));
    }
  }

  /** 基準點（靜態圓點加文字標籤，不做脈動動畫）、半徑圈與定位誤差圈。 */
  function drawAnchor() {
    anchorLayer.clearLayers();
    if (!anchor) return;
    const at = [anchor.lat, anchor.lng];
    if (anchor.accuracy >= 50 && anchor.accuracy <= 5000) {
      anchorLayer.addLayer(L.circle(at, { radius: anchor.accuracy, interactive: false, stroke: false, fillColor: '#1d4f91', fillOpacity: 0.12 }));
    }
    anchorLayer.addLayer(L.circle(at, { radius: anchor.radius, interactive: false, fill: false, color: '#1d4f91', weight: 1.5, dashArray: '6 6', className: 'n-ring' }));
    // 圓點畫在門市標記上面（很小，而且不攔點擊：底下的標記照樣點得到）；文字標籤畫在標記下面，不蓋住最近的那幾間
    const dot = L.divIcon({ className: 'n-anchor', html: '<span class="n-anchor-dot"></span>', iconSize: [16, 16] });
    const text = L.divIcon({ className: 'n-anchor', html: `<span class="n-anchor-t">${esc(anchor.label || '')}</span>`, iconSize: [16, 16] });
    anchorLayer.addLayer(L.marker(at, { icon: text, interactive: false, keyboard: false, zIndexOffset: -2000 }));
    anchorLayer.addLayer(L.marker(at, { icon: dot, interactive: false, keyboard: false, zIndexOffset: 2000 }));
  }

  function report() {
    const c = map.getCenter();
    const zoom = map.getZoom();
    const far = !anchor || distanceM(c.lat, c.lng, anchor.lat, anchor.lng) > anchor.radius / 3;
    hooks.onMoved?.({ lat: c.lat, lng: c.lng, zoom, canSearch: zoom >= STORE_ZOOM && far });
  }

  // data-zoom：目前的縮放級數（給樣式與驗收用；地圖中心的座標不放進 DOM）
  const markZoom = () => { el.dataset.zoom = String(map.getZoom()); };
  map.on('zoomend', () => { markZoom(); drawBubbles(); drawPins(); });
  map.on('moveend', () => { drawLabels(); report(); });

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
    tileErrors = 0;
    if (navigator.onLine === false) { failTiles(); return; }
    tile = L.tileLayer(cfg.tiles, {
      maxZoom: cfg.tileMax || 19,
      // anonymous：請求不帶對方網域的 cookie（使用者登入過圖磚來源的網站時，圖磚請求才不會和身分連起來）
      crossOrigin: cfg.tileCors === 'anonymous' ? 'anonymous' : false,
      referrerPolicy: 'strict-origin-when-cross-origin',
      updateWhenIdle: true, keepBuffer: 1, detectRetina: false,
    });
    tile.on('tileload', () => {
      if (tileOk) return;
      tileOk = true;
      clearTimeout(tileTimer);
      tileTimer = 0;
      el.classList.remove('no-tiles');
      hooks.onTiles?.('on');
    });
    // 已經有圖磚成功之後的零星失敗不處理（Leaflet 會留白，不會出現破圖圖示）
    // 移除圖磚層要等這一輪事件處理完：Leaflet 發完 tileerror 之後還會繼續用到這個圖層
    tile.on('tileerror', () => { if (!tileOk && ++tileErrors === TILE_FAIL_COUNT) { const t = tile; setTimeout(() => { if (tile === t && !tileOk) failTiles(); }, 0); } });
    tile.addTo(map);
    syncAttribution();
    drawLabels();
    tileTimer = setTimeout(() => { if (!tileOk) failTiles(); }, TILE_FAIL_MS);
    hooks.onTiles?.('loading');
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
      drawBubbles();
    },
    setAnchor(a) {
      anchor = a && Number.isFinite(a.lat) && Number.isFinite(a.lng)
        ? { lat: a.lat, lng: a.lng, radius: a.radius > 0 ? a.radius : 1000, label: a.label || '', accuracy: Number(a.accuracy) || 0 }
        : null;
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
      resizer?.disconnect();
      map.remove();
      el.classList.remove('no-tiles');
      delete el.dataset.zoom;
    },
  };
}
