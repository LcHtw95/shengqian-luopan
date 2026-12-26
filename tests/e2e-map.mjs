#!/usr/bin/env node
// 實機驗收：「附近」頁 /nearby/（規格 6.3 的 M1 到 M39；M30 是整組既有驗收，不在這支裡）與首頁的入口
// 用法：node tests/e2e-map.mjs [baseUrl] [截圖資料夾] [--spa] [--only=M35,M39] [--live-tiles]
//   --spa         對單頁版建置（首頁是 index.html，「附近」頁是 index.html#nearby，換頁用 hash）；M28 只在這裡跑
//   --only=…      只跑列出的情境
//   --live-tiles  多跑 M14（不攔截，真的去抓圖磚；預設不跑）
// 圖磚網域一律在 context 層攔截，回一張 1×1 的 PNG：不論網路通不通，這支都不會去抓公用圖磚。
// 斷言不依賴真實店點的內容：資料是示範店點（tests/fixtures/geo）時才比對固定的店名與距離，其餘用通則。
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { aggregateCells, cellsAround, decodeCell, groupNearby } from '../src/assets/geo.js';
const require = createRequire('/opt/node-tools/node_modules/');
const { chromium } = require('playwright');

const argv = process.argv.slice(2);
const pos = argv.filter((a) => !a.startsWith('--'));
const base = (pos[0] || 'http://localhost:4175').replace(/\/$/, '');
const shots = pos[1] || null;
const SPA = argv.includes('--spa');
const LIVE = argv.includes('--live-tiles');
const only = (argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').map((s) => s.trim()).filter(Boolean);
if (shots) mkdirSync(shots, { recursive: true });
const ROOT = SPA ? `${base}/index.html` : `${base}/`; // 首頁（查詢器與「附近」的入口）
const HOME = SPA ? `${base}/index.html#nearby` : `${base}/nearby/`; // 這一支的起點：「附近」頁
const ORIGIN = new URL(base).origin;

const results = [];
const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond, extra: typeof extra === 'string' ? extra : JSON.stringify(extra) }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTRAST = `(a, b) => { const lum = (c) => { const [r, g, bl] = c.match(/[\\d.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; }; const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); }`;
// 1×1 的淺灰色 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN89+7dfwAJcwPc2XWE5AAAAABJRU5ErkJggg==', 'base64');
const VPS = [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 390, height: 844 }];
const GEO = { latitude: 25.0478, longitude: 121.5170 };
const CELL_RE = /\/data\/geo\/c\/[^/?]+\.json/;

const browser = await chromium.launch();

// ----- 這份建置的設定與資料（決定哪些斷言適用） -----
const info = await (async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(HOME, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#nearby[data-geo-ver]', { state: 'attached', timeout: 15000 });
  const d = await page.evaluate(() => ({ ...document.querySelector('#nearby[data-geo-ver]').dataset }));
  const get = async (path) => { const r = await page.request.get(`${base}/${path}`); return r.ok() ? r.json() : null; };
  const index = await get('data/geo/index.json');
  const areas = ((await get('data/geo/areas.json')) || {}).areas || [];
  const site = await get('data/site-data.json');
  await ctx.close();
  return { d, index, areas, site };
})();
const D = info.d;
const FIXTURE = D.fixture === '1'; // 建置標成示範資料
const DEMO = info.areas.length > 0 && info.areas.length < 50; // 內容是示範店點（含改了檔頭、當成真實資料建置的那一份）
const TILE_HOST = D.tiles ? new URL(D.tiles.replace(/[{}]/g, '')).host : '';
const TILE_RE = TILE_HOST ? new RegExp(`^https://${TILE_HOST.replace(/\./g, '\\.')}/`) : null;
const area = (id) => info.areas.find((a) => a.id === id) || null;
const MAIN = area('taipei-main-station');
const KAO = area('thsr-zuoying') || info.areas.find((a) => /高雄/.test(a.group));
const cellCache = new Map();
/** 在測試這一側下載並解開一個格子（和頁面用同一支 geo.js），用來算「這個資料該看到什麼」。 */
async function cellPoints(key) {
  if (!cellCache.has(key)) {
    const r = await fetch(`${base}/data/geo/c/${key}.json`);
    cellCache.set(key, r.ok ? decodeCell(key, await r.json(), info.index.cellE5, info.index.channels) : []);
  }
  return cellCache.get(key);
}
async function pointsAround(lat, lng) {
  const keys = cellsAround(lat, lng, info.index.cellE5).filter((k) => Object.hasOwn(info.index.cells, k));
  return (await Promise.all(keys.map(cellPoints))).flat();
}
/** 找一個 1 公里內沒有任何門市的地區（示範資料是基隆；真實資料用算的，找不到就略過那一項）。 */
async function emptyArea() {
  const list = DEMO ? [area('keelung-city'), ...info.areas].filter(Boolean) : [...info.areas].reverse().slice(0, 80);
  for (const a of list) if (!groupNearby(await pointsAround(a.lat, a.lng), a, 1000).length) return a;
  return null;
}
/** 找一個站方人工標註的點。 */
async function manualPoint() {
  for (const key of Object.keys(info.index.cells)) { const p = (await cellPoints(key)).find((x) => x.manual); if (p) return p; }
  return null;
}

// ----- 情境的外框：每個情境一個全新的 context，記錄請求、錯誤與內容安全政策的違規 -----
async function scene(id, vp, opt, fn) {
  if (only.length && !only.includes(id)) return;
  const tag = `${id} ${vp.name}`;
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height }, locale: 'zh-TW',
    ...(opt.geo === null ? {} : { geolocation: opt.geo || GEO }),
    permissions: opt.deny ? [] : ['geolocation'],
    ...(opt.reducedMotion ? { reducedMotion: 'reduce' } : {}),
    ...(opt.colorScheme ? { colorScheme: opt.colorScheme } : {}),
    ...(opt.noJs ? { javaScriptEnabled: false } : {}),
    ...(opt.touch ? { hasTouch: true, isMobile: true } : {}),
  });
  const T = { mode: opt.tiles || 'ok', n: 0, reqs: [] };
  const reqs = [];
  const errs = [];
  const allow = opt.allow || null;
  const note = (kind, text) => { if (!(allow && allow.test(text))) errs.push(`${kind}: ${text}`.slice(0, 200)); };
  if (!opt.noJs) {
    await ctx.addInitScript((st) => {
      try {
        if (localStorage.getItem('luopan.game') === null) localStorage.setItem('luopan.game', '{"v":1,"on":false,"notice":1}');
        for (const [k, v] of Object.entries(st || {})) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
      } catch { /* about:blank */ }
      const n = window.__n = { geo: 0, says: [], places: [], csp: [] };
      // 把地圖捲到黏頂頁首下方（桌機的地圖區是 sticky，scrollIntoView 算不準，所以對它的外層算位置）
      window.__showMap = () => {
        const box = document.querySelector('.n-body');
        const head = document.querySelector('.site-header');
        window.scrollTo({ top: Math.max(0, box.getBoundingClientRect().top + scrollY - (head ? head.getBoundingClientRect().height : 0) - 8), behavior: 'instant' });
        return document.querySelector('#n-map');
      };
      const G = window.Geolocation && window.Geolocation.prototype;
      if (G) for (const k of ['getCurrentPosition', 'watchPosition']) { const o = G[k]; G[k] = function (...a) { n.geo++; return o.apply(this, a); }; }
      document.addEventListener('securitypolicyviolation', (e) => n.csp.push(`${e.violatedDirective} ${e.blockedURI}`));
      document.addEventListener('luopan:place', (e) => n.places.push(JSON.stringify(e.detail)));
      new MutationObserver((ms) => {
        const host = ms.map((m) => (m.target.nodeType === 1 ? m.target : m.target.parentElement)).find((t) => t && t.closest && t.closest('#n-status'));
        const el = host && host.closest('#n-status');
        if (el && el.textContent) n.says.push(el.textContent);
      }).observe(document, { childList: true, subtree: true, characterData: true });
    }, opt.storage || null);
  }
  if (TILE_RE && !(LIVE && id === 'M14')) {
    await ctx.route(TILE_RE, async (route) => {
      T.n++;
      T.reqs.push({ url: route.request().url(), headers: await route.request().allHeaders().catch(() => ({})) });
      if (T.mode === 'abort') return route.abort();
      if (T.mode === 'hang') return undefined; // 不回應
      return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: PNG });
    });
  }
  ctx.on('request', (r) => reqs.push(r.url()));
  ctx.on('requestfailed', (r) => { if (!(TILE_RE && TILE_RE.test(r.url()) && T.mode !== 'ok')) note('requestfailed', r.url()); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => note('pageerror', String(e)));
  page.on('console', (m) => { if (m.type() === 'error') note('console', m.text()); });
  const S = { ctx, page, T, reqs, tag, vp, mobile: vp.width < 600, cells: () => reqs.filter((u) => CELL_RE.test(u)), shot: async (name) => { if (shots) await page.screenshot({ path: `${shots}/${id}-${vp.name}-${name}.png` }); } };
  try {
    await fn(S);
    if (!opt.noJs) {
      const csp = await page.evaluate(() => window.__n?.csp || []).catch(() => []);
      ok(`${tag} 沒有違反內容安全政策`, csp.length === 0, csp.join(' | '));
    }
    ok(`${tag} 沒有請求失敗、console 錯誤或未捕捉的例外`, errs.length === 0, errs.slice(0, 4).join(' | '));
  } catch (e) {
    ok(`${tag} 情境跑完`, false, String(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ') : e).slice(0, 400));
  }
  await ctx.close();
}
const both = async (id, opt, fn) => { for (const vp of VPS) await scene(id, vp, typeof opt === 'function' ? opt(vp) : opt, fn); };

// ----- 頁面操作 -----
/** 開「附近」頁，等互動區就緒（地區選單填好；有地圖的話等總覽泡泡畫出來）。 */
async function open(page, { map = true } = {}) {
  if (SPA && page.url().startsWith(base)) await page.goto('about:blank'); // 只差 # 的網址不會重新載入，先離開
  await page.goto(HOME, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelectorAll('#n-area option').length > 1 || (document.querySelector('#n-msg') && !document.querySelector('#n-msg').hidden), null, { timeout: 15000 });
  if (map) await page.waitForSelector('#n-map .n-bubble', { state: 'attached', timeout: 15000 });
}
const snap = (page) => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const vis = (el) => !!el && !el.closest('[hidden]') && el.getClientRects().length > 0;
  return {
    summary: q('#n-summary')?.textContent || '',
    rows: [...document.querySelectorAll('#n-list .n-row')].map((li) => ({
      ch: li.dataset.ch, name: li.querySelector('.n-name').textContent, dist: li.querySelector('.n-dist').textContent, meta: li.querySelector('.n-meta').textContent,
      open: li.querySelector('.n-row-btn').getAttribute('aria-expanded') === 'true', cur: li.getAttribute('aria-current') === 'true', best: li.querySelector('.n-best').textContent,
    })),
    pins: document.querySelectorAll('#n-map .n-pin').length,
    bubbles: document.querySelectorAll('#n-map .n-bubble').length,
    msg: vis(q('#n-msg')) ? q('#n-msg').textContent : '',
    msgBtn: vis(q('#n-msg button')) ? q('#n-msg button').textContent : '',
    status: q('#n-status')?.textContent || '',
    ask: vis(q('#n-tiles-ask')), askText: q('#n-tiles-ask-t')?.textContent || '',
    note: vis(q('#n-map-note')) ? q('#n-map-note').textContent : '',
    map: vis(q('#n-map')), noTiles: !!q('#n-map')?.classList.contains('no-tiles'), zoom: Number(q('#n-map')?.dataset.zoom),
    more: vis(q('#n-more')) ? q('#n-more').textContent : '',
    searchHere: vis(q('#n-search-here')),
    tilesBox: q('#n-tiles') ? q('#n-tiles').checked : null,
    last: vis(q('#n-last')) ? q('#n-last').textContent : '',
    focus: document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName || '',
    says: window.__n.says.slice(), geo: window.__n.geo, places: window.__n.places.slice(),
    prefs: localStorage.getItem('luopan.nearby'),
    attr: q('#n-map .leaflet-control-attribution')?.innerHTML || '',
  };
});
const prefsOf = (s) => { try { return JSON.parse(s.prefs) || {}; } catch { return {}; } };
/** 等清單或訊息出現（定位、選地區之後）。 */
const settled = async (page, pred = '') => {
  await page.waitForFunction((needle) => {
    const sum = document.querySelector('#n-summary')?.textContent || '';
    const msg = document.querySelector('#n-msg');
    return (document.querySelector('#n-list .n-row') || (msg && !msg.hidden)) && (!needle || sum.includes(needle));
  }, pred, { timeout: 15000 });
  await page.waitForTimeout(350);
};
const locate = async (page) => { await page.click('#n-locate'); await settled(page); };
/** 用真的手勢操作下拉選單：先聚焦、按一下 Shift（信任的 keydown），再選。 */
async function humanSelect(page, sel, value) {
  await page.focus(sel);
  await page.keyboard.press('Shift');
  await page.selectOption(sel, value);
}
const pickArea = async (page, a) => { await humanSelect(page, '#n-area', a.id); await settled(page, `${a.name}一帶`); };
/** 展開清單上方的「估算設定」（金額與三個篩選條件）。 */
const openMore = async (page) => {
  if (await page.evaluate(() => document.querySelector('#n-finder').open)) return;
  await page.click('#n-finder > summary');
};
/** 回首頁用查詢器查一家店：附近功能出狀況時，查詢器不受影響。 */
const finderWorks = async (page) => {
  await page.goto(ROOT, { waitUntil: 'networkidle' });
  await page.fill('#f-q', '全聯');
  await page.waitForSelector('#f-suggest [role="option"]');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.waitForSelector('#results .result');
  return (await page.locator('#results .result').count()) > 0;
};
/** 地圖上一個沒有被別的東西蓋住的元件（泡泡或標記）的中心點；best 是「取數字最大的那一個」。 */
const hitPoint = (page, sel, best = false) => page.evaluate(({ sel, best }) => {
  const map = window.__showMap();
  const mr = map.getBoundingClientRect();
  const list = [...map.querySelectorAll(sel)].map((el) => {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return { x, y, n: Number(el.textContent) || 0, title: el.getAttribute('title') || '', text: el.textContent, in: x > mr.left + 4 && x < mr.right - 4 && y > mr.top + 4 && y < mr.bottom - 4 && y < innerHeight - 4 && y > 4, hit: !!top && el.contains(top) };
  }).filter((p) => p.in && p.hit);
  if (best) list.sort((a, b) => b.n - a.n);
  return list[0] || null;
}, { sel, best });
/** 用滑鼠拖地圖（內容往 dx、dy 的方向移）。起點挑一個不在標記上的位置。 */
async function dragMap(page, dx, dy) {
  const start = await page.evaluate(() => {
    const map = window.__showMap();
    const r = map.getBoundingClientRect();
    for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.6], [0.6, 0.4], [0.35, 0.35], [0.65, 0.65], [0.5, 0.7], [0.5, 0.3]]) {
      const x = r.left + r.width * fx;
      const y = r.top + r.height * fy;
      const el = document.elementFromPoint(x, y);
      if (el && map.contains(el) && !el.closest('.leaflet-marker-icon, .leaflet-control, button, a')) return { x, y };
    }
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 12 });
  await page.waitForTimeout(250); // 停一下再放開，不觸發慣性滑動
  await page.mouse.up();
  await page.waitForTimeout(400);
}
const zoomTo = async (page, z) => {
  await page.focus('#n-map');
  for (let i = 0; i < 14; i++) {
    const now = await page.evaluate(() => Number(document.querySelector('#n-map').dataset.zoom));
    if (now >= z) return now;
    await page.keyboard.press('+');
    await page.waitForFunction((was) => Number(document.querySelector('#n-map').dataset.zoom) > was, now, { timeout: 5000 });
    await page.waitForTimeout(150);
  }
  return page.evaluate(() => Number(document.querySelector('#n-map').dataset.zoom));
};
/**
 * 只用鍵盤把地圖移到某個座標上空並放大（不定位、不選地區時用）：方向鍵一次平移 80px，所以分三段縮放，每段把誤差修到半步以內。
 * 地圖中心的座標不在 DOM 裡：用總覽泡泡反推（泡泡的位置是格子的中心，和頁面用同一支 aggregateCells 算得出來）。
 */
async function keysTo(page, lat, lng, zooms = [9, 12, 15]) {
  const world = (la, lo, z) => { const sc = 256 * 2 ** z; return [((lo + 180) / 360) * sc, ((1 - Math.log(Math.tan(Math.PI / 4 + (la * Math.PI) / 360)) / Math.PI) / 2) * sc]; };
  const center = async () => {
    const v = await page.evaluate(() => {
      const map = document.querySelector('#n-map');
      const m = map.getBoundingClientRect();
      return { z: Number(map.dataset.zoom), offs: [...map.querySelectorAll('.n-bubble')].map((b) => { const r = b.getBoundingClientRect(); return [r.left + r.width / 2 - m.left - m.width / 2, r.top + r.height / 2 - m.top - m.height / 2]; }) };
    });
    const groups = aggregateCells(info.index.cells, info.index.cellE5, Math.max(v.z <= 8 ? 50000 : v.z <= 10 ? 20000 : 10000, info.index.cellE5));
    if (!groups.length || groups.length !== v.offs.length) throw new Error(`泡泡數和資料對不上：畫面 ${v.offs.length}、資料 ${groups.length}（縮放 ${v.z}）`);
    const [bx, by] = world(groups[0].lat, groups[0].lng, v.z);
    return { z: v.z, x: bx - v.offs[0][0], y: by - v.offs[0][1] };
  };
  await page.evaluate(() => { window.__showMap(); });
  await page.focus('#n-map');
  const tap = async (key, n) => { for (let i = 0; i < n; i++) { await page.keyboard.press(key); await page.waitForTimeout(380); } };
  let z = 0;
  for (const target of zooms.map((t) => Math.min(t, Number(D.maxZoom) || 18))) {
    z = await zoomTo(page, target);
    for (let pass = 0; pass < 2; pass++) {
      const c = await center();
      const [tx, ty] = world(lat, lng, c.z);
      const nx = Math.round((tx - c.x) / 80);
      const ny = Math.round((ty - c.y) / 80);
      if (!nx && !ny) break;
      await tap(nx > 0 ? 'ArrowRight' : 'ArrowLeft', Math.abs(nx));
      await tap(ny > 0 ? 'ArrowDown' : 'ArrowUp', Math.abs(ny));
    }
  }
  return z;
}
const hosts = (list) => [...new Set(list.map((u) => { try { return new URL(u).host; } catch { return u; } }))];

// ----- 查核後補的情境共用的工具 -----
const SMALL = { name: 'small', width: 320, height: 568 };
const NARROW = [VPS[1], SMALL];
const KAO_GEO = { latitude: 22.6273, longitude: 120.3014 };
/** 元件有沒有整個落在視窗裡（扣掉黏頂頁首）。 */
const inViewport = (page, sel) => page.evaluate((sel) => {
  const el = typeof sel === 'string' ? document.querySelector(sel) : document.activeElement;
  if (!el || !el.getClientRects().length) return false;
  const r = el.getBoundingClientRect();
  const head = document.querySelector('.site-header');
  const hb = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
  return r.top >= hb - 1 && r.bottom <= innerHeight + 1;
}, sel);
/** 地圖上的門市標記：每一個的中心點得到自己嗎、膠囊彼此有沒有重疊。 */
const pinState = async (page) => {
  await page.evaluate(() => { window.__showMap(); });
  await page.waitForTimeout(500);
  return page.evaluate(() => {
    const map = document.querySelector('#n-map');
    const mr = map.getBoundingClientRect();
    const pins = [...map.querySelectorAll('.n-pin')].map((p) => {
      const r = p.querySelector('.n-pin-in').getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const inMap = x > mr.left + 1 && x < mr.right - 1 && y > mr.top + 1 && y < mr.bottom - 1 && y > 0 && y < innerHeight;
      const top = inMap ? document.elementFromPoint(x, y) : null;
      return { text: p.textContent, title: p.getAttribute('title') || '', name: p.querySelector('.n-pin-in').getAttribute('aria-label') || '', role: p.querySelector('.n-pin-in').getAttribute('role') || '', sel: p.classList.contains('is-sel'), inMap, hit: !!top && p.contains(top), x, y, box: [r.left, r.top, r.right, r.bottom] };
    });
    let overlaps = 0;
    for (let i = 0; i < pins.length; i++) for (let j = i + 1; j < pins.length; j++) { const a = pins[i].box; const b = pins[j].box; if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) overlaps++; }
    return { pins, n: pins.length, inMap: pins.filter((p) => p.inMap).length, blocked: pins.filter((p) => p.inMap && !p.hit).map((p) => p.text), overlaps, zoom: Number(map.dataset.zoom), total: Number((document.querySelector('#n-summary').textContent.match(/、(\d+) 間門市/) || [])[1] || 0) };
  });
};

// ===== M1 載入時不要權限、不連外 =====
await both('M1', {}, async ({ page, T, reqs, tag }) => {
  await open(page);
  await page.waitForTimeout(3000);
  const s = await snap(page);
  const hs = hosts(reqs.filter((u) => /^https?:/.test(u)));
  ok(`${tag} 載入並閒置 3 秒：沒有呼叫定位`, s.geo === 0, `呼叫 ${s.geo} 次`);
  ok(`${tag} 載入時請求的主機只有本站、圖磚請求 0 次`, hs.length === 1 && hs[0] === new URL(base).host && T.n === 0, `${hs.join(',')}；圖磚 ${T.n}`);
  ok(`${tag} 總覽圖有數字泡泡`, s.bubbles > 0 && s.map, `${s.bubbles} 個`);
  ok(`${tag} 載入時沒有播報、沒有寫入 luopan.nearby、沒有下載格子`, s.status === '' && s.says.length === 0 && s.prefs === null && reqs.filter((u) => CELL_RE.test(u)).length === 0, JSON.stringify({ status: s.status, prefs: s.prefs }));
});

// ===== M2 定位成功、M3 換半徑不重抓 =====
await both('M2', {}, async ({ page, tag, cells, mobile, shot }) => {
  await open(page);
  const before = await page.evaluate(() => {
    const p = document.querySelector('#n-privacy');
    const r = p.getBoundingClientRect();
    return { text: p.textContent, shown: r.height > 0 && !p.closest('details:not([open])') && getComputedStyle(p).visibility !== 'hidden', aria: document.querySelector('#n-locate').getAttribute('aria-describedby') };
  });
  ok(`${tag} 按定位之前看得到隱私短說明（含「方格」${TILE_RE ? '與「會先問你」、IP' : ''}）`, before.shown && before.text.includes('方格') && (!TILE_RE || before.text.includes('還沒選過時，定位後先問你') && before.text.includes('IP')), before.text.slice(0, 50));
  await locate(page);
  const s = await snap(page);
  ok(`${tag} 按一次只呼叫一次定位，焦點留在按鈕`, s.geo === 1 && s.focus === 'n-locate', `${s.geo} 次，焦點 ${s.focus}`);
  if (DEMO) ok(`${tag} 第一列是 7-ELEVEN「110 公尺・北方」`, s.rows[0]?.name === '7-ELEVEN' && s.rows[0]?.dist === '110 公尺・北方', JSON.stringify(s.rows[0]));
  else ok(`${tag} 清單有列，每列有距離與方位`, s.rows.length > 0 && s.rows.every((r) => /^[\d.,]+ 公[尺里]・.+$/.test(r.dist)), JSON.stringify(s.rows[0]));
  const dists = s.rows.map((r) => { const m = r.dist.match(/^([\d.,]+) 公(尺|里)/); return m ? Number(m[1].replace(/,/g, '')) * (m[2] === '里' ? 1000 : 1) : NaN; });
  ok(`${tag} 清單依距離由近到遠`, dists.every((d, i) => Number.isFinite(d) && (i === 0 || d >= dists[i - 1])), dists.join(','));
  ok(`${tag} 摘要寫出範圍、通路數與門市數，並提醒個別門市不一定適用`, /你附近 1 公里內有 \d+ 個通路、\d+ 間門市/.test(s.summary) && s.summary.includes('個別門市不一定適用'), s.summary.slice(0, 60));
  ok(`${tag} 收合的列沒有金額估算`, s.rows.length > 0 && s.rows.every((r) => !r.best.includes('約回饋')) && !(await page.locator('#n-list .n-row').first().innerText()).includes('約回饋'));
  await page.waitForTimeout(1800);
  const says = (await snap(page)).says;
  ok(`${tag} 有播報結果，每次播報不超過 80 字`, says.some((t) => /內有 \d+ 個通路/.test(t)) && says.every((t) => [...t].length <= 80), says.join(' / '));
  ok(`${tag} 定位後按鈕改成「重新定位」`, (await page.textContent('#n-locate')).trim() === '重新定位');
  await shot('located');
  // M3：換半徑不產生新的請求
  if (only.length && !only.includes('M3') && !only.includes('M2')) return;
  const n0 = cells().length;
  const count = (st, ch) => Number((st.rows.find((r) => r.ch === ch)?.meta.match(/範圍內 (\d+) 間/) || [])[1] || 0);
  const total = (st) => Number((st.summary.match(/、(\d+) 間門市/) || [])[1] || 0);
  await humanSelect(page, '#n-radius', '2000');
  await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('2 公里內'));
  if (await page.locator('#n-more').isVisible()) await page.click('#n-more');
  const s2 = await snap(page);
  await humanSelect(page, '#n-radius', '5000');
  await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內'));
  if (await page.locator('#n-more').isVisible()) await page.click('#n-more');
  const s5 = await snap(page);
  if (DEMO) ok(`M3 ${mobile ? 'mobile' : 'desktop'} 2 公里多出西邊那間全家、5 公里出現好市多`, count(s2, 'familymart') === count(s, 'familymart') + 1 && !s2.rows.some((r) => r.ch === 'costco') && s5.rows.some((r) => r.ch === 'costco'), `${count(s, 'familymart')}→${count(s2, 'familymart')}`);
  ok(`M3 ${mobile ? 'mobile' : 'desktop'} 範圍變大，門市數不會變少`, total(s2) >= total(s) && total(s5) >= total(s2) && total(s) > 0, `${total(s)}→${total(s2)}→${total(s5)}`);
  ok(`M3 ${mobile ? 'mobile' : 'desktop'} 換半徑沒有新的格子檔請求（固定九格）`, cells().length === n0 && n0 > 0 && n0 <= 9, `${n0}→${cells().length}`);
  ok(`M3 ${mobile ? 'mobile' : 'desktop'} 範圍記在 luopan.nearby（只有地名、半徑與底圖選擇）`, JSON.stringify(Object.keys(prefsOf(s5)).sort()) === '["area","radius","tiles","v"]' && prefsOf(s5).radius === 5000, s5.prefs);
});

// ===== M4 拒絕 =====
await both('M4', { deny: true }, async ({ page, tag }) => {
  await open(page);
  await page.click('#n-locate');
  await page.waitForSelector('#n-msg:not([hidden])');
  const s = await snap(page);
  ok(`${tag} 拒絕定位：出現「沒有取得位置」，焦點在訊息上`, s.msg.includes('沒有取得位置') && s.focus === 'n-msg' && s.rows.length === 0, `${s.msg.slice(0, 30)}｜焦點 ${s.focus}`);
  if (MAIN) {
    await pickArea(page, MAIN);
    const s2 = await snap(page);
    ok(`${tag} 拒絕後選地區，清單正常、訊息收起`, s2.rows.length > 0 && s2.msg === '', `${s2.rows.length} 列`);
  }
  ok(`${tag} 拒絕後首頁的查詢器照常可查`, await finderWorks(page));
});

// ===== M5 逾時、取不到 =====
for (const [code, title] of [[3, '定位花太久了'], [2, '目前取不到位置']]) {
  await both('M5', {}, async ({ ctx, page, tag }) => {
    await ctx.addInitScript((c) => { Geolocation.prototype.getCurrentPosition = function (okCb, errCb) { setTimeout(() => errCb && errCb({ code: c, message: 'test', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }), 30); }; }, code);
    await open(page);
    await page.click('#n-locate');
    await page.waitForSelector('#n-msg:not([hidden])');
    const s = await snap(page);
    ok(`${tag} 錯誤代碼 ${code}：「${title}」與「再試一次」，焦點在訊息上`, s.msg.includes(title) && s.msgBtn === '再試一次' && s.focus === 'n-msg', s.msg.slice(0, 40));
    ok(`${tag} 錯誤代碼 ${code}：按鈕恢復可按`, (await page.getAttribute('#n-locate', 'aria-disabled')) === null && (await page.textContent('#n-locate')).trim() === '用我的位置找附近');
  });
}

// ===== M6 不支援定位 =====
await both('M6', { geo: null }, async ({ ctx, page, tag }) => {
  await ctx.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'geolocation', { get: () => undefined, configurable: true }); });
  await open(page);
  const v = await page.evaluate(() => ({
    btn: document.querySelector('#n-locate').getClientRects().length > 0, loc: document.querySelector('#n-privacy-loc').textContent,
    tiles: document.querySelector('#n-privacy-tiles')?.textContent || '', more: (document.querySelector('#n-privacy + #n-privacy-more > summary')?.getClientRects().length || 0) > 0,
  }));
  ok(`${tag} 不支援定位：沒有定位按鈕，說明換成不支援的版本`, !v.btn && v.loc.includes('不支援定位') && v.loc.includes('方格'), v.loc.slice(0, 40));
  ok(`${tag} 不支援定位：底圖的說明與「了解詳情」還在`, (!TILE_RE || v.tiles.length > 0) && v.more, v.tiles.slice(0, 30));
  if (MAIN) { await pickArea(page, MAIN); ok(`${tag} 不支援定位：選地區可用`, (await snap(page)).rows.length > 0); }
});

// ===== M7 不在台灣 =====
await both('M7', { geo: { latitude: 35.6812, longitude: 139.7671 } }, async ({ page, tag, T, cells }) => {
  await open(page);
  await page.click('#n-locate');
  await page.waitForSelector('#n-msg:not([hidden])');
  await page.waitForTimeout(1200);
  const s = await snap(page);
  ok(`${tag} 人在東京：出現「你的位置不在台灣」`, s.msg.includes('你的位置不在台灣') && s.focus === 'n-msg' && s.rows.length === 0, s.msg.slice(0, 30));
  ok(`${tag} 人在東京：沒有下載格子、沒有圖磚請求、沒有詢問列`, cells().length === 0 && T.n === 0 && !s.ask, `格子 ${cells().length}、圖磚 ${T.n}`);
});

// ===== M8 選地區與示範、M9 換地區 =====
if (MAIN) {
  await both('M8', {}, async ({ page, tag, T, cells, reqs, mobile, shot }) => {
    await open(page);
    await pickArea(page, MAIN);
    await page.waitForTimeout(600);
    const s = await snap(page);
    ok(`${tag} 選地區：摘要寫「${MAIN.name}一帶」、距離從那裡起算，沒有呼叫定位`, s.summary.startsWith(`${MAIN.name}一帶 1 公里內`) && s.summary.includes(`距離從${MAIN.name}起算`) && s.geo === 0 && s.rows.length > 0, s.summary.slice(0, 50));
    ok(`${tag} 選地區：luopan.nearby.area 記的是地名代號`, prefsOf(s).area === MAIN.id, s.prefs);
    if (TILE_RE) ok(`${tag} 選地區不涉及本人位置：沒有詢問列，直接載入底圖`, !s.ask && T.n > 0 && s.tilesBox === true, `圖磚 ${T.n}`);
    ok(`${tag} 選地區：播報通路數與門市數`, s.says.some((t) => t.includes(`${MAIN.name}一帶`) && /有 \d+ 個通路、\d+ 間門市/.test(t)), s.says.join(' / '));
    await shot('area');
    // M9：換到高雄
    if (KAO && KAO.id !== MAIN.id) {
      await pickArea(page, KAO);
      const k = await snap(page);
      ok(`M9 ${mobile ? 'mobile' : 'desktop'} 換地區：清單換成「${KAO.name}」那一組`, k.summary.startsWith(`${KAO.name}一帶`) && prefsOf(k).area === KAO.id && (DEMO ? k.rows.length > 0 && JSON.stringify(k.rows.map((r) => r.ch + r.dist)) !== JSON.stringify(s.rows.map((r) => r.ch + r.dist)) : true), k.summary.slice(0, 40));
      await humanSelect(page, '#n-area', MAIN.id);
      await settled(page, `${MAIN.name}一帶`);
    }
    // 重新載入：只帶出「上次選的」，不自動下載
    await page.waitForTimeout(500);
    const c0 = cells().length;
    const t0 = T.n;
    const r0 = reqs.length;
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#n-last:not([hidden])');
    await page.waitForTimeout(2500);
    const r = await snap(page);
    ok(`${tag} 重新載入後出現「上次選的：${MAIN.name}」`, r.last === `上次選的：${MAIN.name}`, r.last);
    ok(`${tag} 重新載入後沒有自動下載格子或圖磚、沒有清單`, cells().length === c0 && T.n === t0 && r.rows.length === 0 && reqs.length > r0, `格子 ${c0}→${cells().length}、圖磚 ${t0}→${T.n}`);
    await page.click('#n-last');
    await settled(page, `${MAIN.name}一帶`);
    const l = await snap(page);
    ok(`${tag} 按「上次選的」帶出清單，按鈕收起、焦點沒有掉`, l.rows.length > 0 && l.last === '' && l.focus === 'n-area', `焦點 ${l.focus}`);
  });
  await both('M8', {}, async ({ page, tag, T }) => {
    await open(page);
    await page.click('#n-demo');
    await settled(page, `${MAIN.name}一帶`);
    await page.waitForTimeout(500);
    const s = await snap(page);
    ok(`${tag} 示範鈕：摘要寫「${MAIN.name}一帶」，沒有呼叫定位${TILE_RE ? '、沒有詢問列' : ''}`, s.summary.startsWith(`${MAIN.name}一帶`) && s.geo === 0 && !s.ask && (!TILE_RE || T.n > 0) && s.rows.length > 0, s.summary.slice(0, 40));
  });
}

// ===== M10 圖磚被擋、M11 圖磚吊住、M12 圖磚正常 =====
if (TILE_RE && MAIN) {
  await both('M10', { tiles: 'abort', allow: /Failed to load resource|ERR_FAILED/ }, async ({ page, tag, T, shot }) => {
    await open(page);
    await pickArea(page, MAIN);
    await page.waitForSelector('#n-map-note:not([hidden])', { timeout: 8000 });
    await page.waitForTimeout(1700);
    const s = await snap(page);
    const total = Number((s.summary.match(/、(\d+) 間門市/) || [])[1]);
    ok(`${tag} 圖磚被擋：進入簡圖，有說明與「再試一次」`, s.noTiles && s.note.includes('街道底圖載不到') && (await page.locator('#n-map-note button').textContent()) === '再試一次', s.note.slice(0, 40));
    // 查核後的調整（M-F1）：地圖不再把範圍內的門市全部疊著畫，只畫目前畫面裡放得下、每一個都點得到的。
    // 原本這裡比的是「標記數等於 min(60, 門市數)」；改成比畫出來的標記本身對不對，以及沒畫完時摘要有沒有照實說
    const pv = await pinState(page);
    ok(`${tag} 圖磚被擋：標記照常畫出（每一個都點得到、互不重疊、不超過 60 個與門市總數），沒畫完時摘要照實說明；清單正常`,
      pv.n > 0 && pv.n === s.pins && pv.n <= Math.min(60, total) && pv.blocked.length === 0 && pv.overlaps === 0 && (pv.n < total) === s.summary.includes('地圖只標出目前畫面裡放得下的門市') && s.rows.length > 0,
      `標記 ${s.pins}、門市 ${total}、點不到 ${pv.blocked.length}、重疊 ${pv.overlaps}`);
    ok(`${tag} 圖磚被擋：播報一次`, s.says.filter((t) => t.includes('街道底圖載不到')).length === 1, s.says.join(' / '));
    const n = T.n;
    if (KAO) await pickArea(page, KAO);
    await page.waitForTimeout(1200);
    ok(`${tag} 判定失敗後不再送出圖磚請求（換地區也不會）`, T.n === n && n >= 3, `${n}→${T.n}`);
    await shot('tiles-blocked');
    // 再試一次：這次放行
    T.mode = 'ok';
    await page.click('#n-map-note button');
    await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
    const s2 = await snap(page);
    ok(`${tag} 按「再試一次」後底圖載入、說明收起、焦點在地圖`, !s2.noTiles && s2.note === '' && T.n > n && s2.focus === 'n-map', `焦點 ${s2.focus}`);
  });
  await scene('M11', VPS[1], { tiles: 'hang' }, async ({ page, tag, T }) => {
    await open(page);
    const t0 = Date.now();
    await pickArea(page, MAIN);
    const early = await snap(page);
    await page.waitForSelector('#n-map-note:not([hidden])', { timeout: 10000 });
    const took = Date.now() - t0;
    const s = await snap(page);
    ok(`${tag} 圖磚吊住：清單先畫好，約 6 秒後進入簡圖`, early.rows.length > 0 && early.note === '' && took >= 5000 && took < 9500 && s.noTiles && s.note.includes('街道底圖載不到') && T.n > 0, `${took} ms`);
  });
  await both('M12', {}, async ({ ctx, page, tag, T, shot }) => {
    await ctx.addCookies([{ name: 'probe', value: '1', domain: TILE_HOST, path: '/', secure: true, sameSite: 'None' }]);
    await open(page);
    await pickArea(page, MAIN);
    await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
    await page.waitForTimeout(500);
    const s = await snap(page);
    ok(`${tag} 圖磚正常：不進簡圖、沒有失敗說明`, !s.noTiles && s.note === '' && T.n > 0, `圖磚 ${T.n}`);
    ok(`${tag} 出處列有 OpenStreetMap 與 Leaflet 的連結`, /href="https:\/\/www\.openstreetmap\.org\/copyright"/.test(s.attr) && /href="https:\/\/leafletjs\.com"/.test(s.attr), s.attr.slice(0, 120));
    const refs = [...new Set(T.reqs.map((r) => r.headers.referer || ''))];
    ok(`${tag} 圖磚請求的 Referer 只有網域`, refs.every((r) => r === '' || r === `${ORIGIN}/`), refs.join(','));
    ok(`${tag} 圖磚請求不帶 Cookie`, T.reqs.length > 0 && T.reqs.every((r) => !('cookie' in r.headers)), JSON.stringify(T.reqs[0]?.headers.cookie || ''));
    await shot('tiles');
  });
}

// ===== M13 不要底圖 =====
if (TILE_RE && MAIN) {
  await both('M13', {}, async ({ page, tag, T }) => {
    await open(page);
    await page.click('#n-tiles'); // 親手取消勾選
    const a = await snap(page);
    await pickArea(page, MAIN);
    await locate(page);
    await page.waitForFunction(() => document.querySelector('#n-summary').textContent.startsWith('你附近'));
    await page.waitForTimeout(1500);
    const s = await snap(page);
    ok(`${tag} 取消勾選底圖：寫入 off`, a.tilesBox === false && prefsOf(a).tiles === 'off', a.prefs);
    ok(`${tag} 不要底圖：選地區再定位都沒有圖磚請求、沒有詢問列，用簡圖`, T.n === 0 && !s.ask && s.noTiles && s.rows.length > 0 && s.note.includes('簡圖'), `圖磚 ${T.n}｜${s.note}`);
  });
}

// ===== M14 真實圖磚（選用） =====
if (LIVE && TILE_RE && MAIN) {
  await scene('M14', VPS[0], { allow: /./ }, async ({ page, tag }) => {
    await open(page);
    await pickArea(page, MAIN);
    await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles') || !document.querySelector('#n-map-note').hidden, null, { timeout: 12000 });
    const s = await snap(page);
    ok(`${tag} 真實圖磚：載得到就有底圖與出處，載不到就退回簡圖，清單都正常`, s.rows.length > 0 && (s.noTiles ? s.note.includes('街道底圖載不到') : /openstreetmap\.org\/copyright/.test(s.attr)), s.noTiles ? '退回簡圖' : '有底圖');
  });
}

// ===== M15 位置不外流 =====
await both('M15', {}, async ({ page, tag, T, reqs }) => {
  await open(page);
  await locate(page);
  if (TILE_RE) { await page.click('#n-tiles-yes'); await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 }); }
  await page.locator('#n-list .n-row-btn').first().click();
  await page.locator('#n-list .n-row-btn').nth(1).click();
  await page.locator('#n-list .n-row-btn').first().click(); // 收合
  await page.locator('#n-list .n-row-btn').first().click(); // 再展開：同一個通路不重複發事件
  await page.waitForTimeout(600);
  const s = await snap(page);
  const hs = hosts(reqs.filter((u) => /^https?:/.test(u)));
  const allowed = [new URL(base).host, TILE_HOST].filter(Boolean);
  ok(`${tag} 定位並載入底圖後，請求的主機只有本站與圖磚網域`, hs.every((h) => allowed.includes(h)) && (!TILE_RE || T.n > 0), hs.join(','));
  const leak = reqs.filter((u) => /25\.04|121\.51|25,04|121,51|lat=|lng=|lon=/.test(u));
  ok(`${tag} 沒有任何網址帶座標`, leak.length === 0, leak.slice(0, 2).join(' '));
  const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie, location.href]));
  ok(`${tag} 儲存空間、cookie 與網址裡沒有座標`, !/25\.04|121\.51/.test(stored), stored.slice(0, 120));
  ok(`${tag} luopan:place 只帶 ch 與 cat，同一個通路只發一次`, s.places.length === 2 && s.places.every((p) => JSON.stringify(Object.keys(JSON.parse(p)).sort()) === '["cat","ch"]') && new Set(s.places).size === 2, s.places.join(' '));
  const dom = await page.evaluate(() => document.querySelector('#nearby').outerHTML.replace(/<a [^>]*openstreetmap\.org\/\?mlat[^>]*>/g, ''));
  ok(`${tag} 附近區塊的 DOM 屬性裡沒有使用者的座標`, !/25\.0478|121\.517/.test(dom));
});

// ===== M16 地圖程式載入失敗 =====
await both('M16', { allow: /leaflet\.js|Failed to load resource|ERR_FAILED/ }, async ({ page, tag, shot }) => {
  await page.route(/vendor\/leaflet\/leaflet\.js/, (r) => r.abort());
  await open(page, { map: false });
  await page.waitForFunction(() => document.querySelector('#n-map').hidden, null, { timeout: 10000 });
  const v = await page.evaluate(() => ({ note: document.querySelector('#n-map-note').hidden ? '' : document.querySelector('#n-map-note').textContent, tiles: document.querySelector('#n-tiles').getClientRects().length, skip: document.querySelector('.n-mapwrap > .skip').hidden, sw: document.documentElement.scrollWidth, iw: innerWidth }));
  ok(`${tag} 地圖程式載入失敗：地圖區收起並有說明，底圖勾選一併收起`, v.note.includes('地圖程式載入失敗') && v.tiles === 0 && v.skip && v.sw <= v.iw, v.note.slice(0, 40));
  await locate(page);
  const s = await snap(page);
  ok(`${tag} 地圖程式載入失敗：定位與清單可用，沒有詢問列`, s.rows.length > 0 && !s.ask && !s.map, `${s.rows.length} 列`);
  await page.locator('#n-list .n-row-btn').first().click();
  ok(`${tag} 地圖程式載入失敗：展開的列沒有「在地圖上顯示」`, (await page.locator('#n-list .n-show').count()) === 0 && (await page.locator('#n-list .n-stores li').count()) > 0);
  if (MAIN) { await pickArea(page, MAIN); ok(`${tag} 地圖程式載入失敗：選地區可用`, (await snap(page)).rows.length > 0); }
  await shot('no-map');
});

// ===== M17 附近模組載入失敗 =====
await both('M17', { allow: /nearby\.js|Failed to load resource|ERR_FAILED|Failed to fetch dynamically imported module|TypeError/ }, async ({ page, tag }) => {
  await page.route(/assets\/nearby\.js/, (r) => r.abort());
  await page.goto(HOME, { waitUntil: 'networkidle' });
  await page.waitForSelector('#n-msg:not([hidden])');
  const v = await page.evaluate(() => {
    const shown = (s) => { const el = document.querySelector(s); return !!el && el.getClientRects().length > 0; };
    return { msg: document.querySelector('#n-msg').textContent, ctl: ['#n-locate', '#n-demo', '#n-area', '#n-radius', '#n-tiles', '#n-finder', '#n-privacy-more'].filter(shown), list: shown('#nearby-nojs'), listText: document.querySelector('#nearby-nojs')?.textContent || '', js: document.documentElement.classList.contains('js') };
  });
  ok(`${tag} 附近模組載入失敗：有訊息，沒有按了沒反應的元件`, v.msg.includes('附近店點功能載入失敗') && v.ctl.length === 0 && v.js, `${v.msg.slice(0, 30)}｜${v.ctl.join(',')}`);
  if (!SPA) ok(`${tag} 附近模組載入失敗：顯示「實體通路」靜態清單`, v.list && v.listText.includes('實體通路'), v.listText.slice(0, 30));
  ok(`${tag} 附近模組載入失敗：首頁的查詢器照常可查`, await finderWorks(page));
});

// ===== M18 沒有 JavaScript =====
if (!SPA) {
  await both('M18', { noJs: true }, async ({ page, tag }) => {
    await page.goto(HOME, { waitUntil: 'load' });
    const v = await page.evaluate(() => {
      const shown = (el) => !!el && el.getClientRects().length > 0;
      const list = document.querySelector('#nearby-nojs');
      return { nearby: shown(document.querySelector('#nearby')), list: shown(list), links: [...(list?.querySelectorAll('a[href*="channels/"]') || [])].map((a) => ({ href: a.getAttribute('href'), text: a.textContent })), text: list?.textContent || '', body: document.body.innerText };
    });
    const ids = new Set(info.index.channels.map((c) => c.id));
    const linked = v.links.map((l) => (l.href.match(/channels\/([^/]+)\//) || [])[1]);
    ok(`${tag} 沒有 JavaScript：附近區塊不顯示，改顯示「實體通路」靜態清單`, !v.nearby && v.list && v.text.includes('實體通路') && v.links.length > 0, `${v.links.length} 個連結`);
    ok(`${tag} 沒有 JavaScript：靜態清單只列店點資料裡有的通路`, linked.every((id) => ids.has(id)) && !/LINE Pay|計程車/.test(v.text), linked.filter((id) => !ids.has(id)).join(','));
    ok(`${tag} 沒有 JavaScript：這一頁說明了需要 JavaScript`, /需要 JavaScript/.test(v.body));
    const r = await page.request.get(new URL(v.links[0].href, HOME).href);
    ok(`${tag} 沒有 JavaScript：靜態清單的連結可用`, r.ok(), v.links[0].href);
    await page.goto(ROOT, { waitUntil: 'load' });
    const h = await page.evaluate(() => { const a = document.querySelector('#nearby a'); return { body: document.body.innerText, shown: a.getClientRects().length > 0, href: a.href }; });
    ok(`${tag} 沒有 JavaScript：首頁查詢器的說明還在，「附近」的入口看得到而且連到「附近」頁`, /需要 JavaScript/.test(h.body) && h.shown && h.href === HOME, h.href);
  });
}

// ===== M19 展開一列、M38 圖釘一視同仁、M29 示範資料的標示 =====
await both('M19', {}, async ({ page, tag, mobile, shot }) => {
  await open(page);
  await locate(page);
  if (TILE_RE) await page.click('#n-tiles-no');
  // M38（展開之前：還沒有選取中的標記）
  const pins = await page.evaluate(() => [...document.querySelectorAll('#n-map .n-pin')].map((p) => {
    const cs = getComputedStyle(p.querySelector('.n-pin-in'));
    return { cls: p.className.replace(/leaflet-\S+/g, '').trim(), h: p.getBoundingClientRect().height, look: [cs.height, cs.backgroundColor, cs.color, cs.borderTopWidth, cs.borderTopColor, cs.borderRadius, cs.fontSize, cs.boxShadow, cs.paddingLeft].join('|'), z: getComputedStyle(p).zIndex === 'auto' ? 0 : 1, text: p.textContent, tab: p.tabIndex, style: p.querySelector('.n-pin-in').getAttribute('style'), kids: p.querySelector('.n-pin-in').children.length };
  }));
  const vpName = mobile ? 'mobile' : 'desktop';
  if (!only.length || only.includes('M38') || only.includes('M19')) {
    ok(`M38 ${vpName} 所有標記的大小、顏色、邊框與 class 完全相同，只有文字不同`, pins.length > 1 && new Set(pins.map((p) => p.look)).size === 1 && new Set(pins.map((p) => p.cls)).size === 1 && pins.every((p) => !p.style && p.kids === 0) && new Set(pins.map((p) => p.text)).size > 1, JSON.stringify([...new Set(pins.map((p) => p.look))].slice(0, 2)));
    ok(`M38 ${vpName} 標記的點擊範圍至少 44px 高`, pins.every((p) => p.h >= 44), String(pins[0]?.h));
  }
  await page.locator('#n-list .n-row-btn').first().click();
  await page.waitForSelector('#n-list .n-row .n-detail:not([hidden]) .n-stores li');
  const v = await page.evaluate(() => {
    const li = document.querySelector('#n-list .n-row');
    const d = li.querySelector('.n-detail');
    const btn = li.querySelector('.n-row-btn');
    return {
      expanded: btn.getAttribute('aria-expanded'), controls: btn.getAttribute('aria-controls') === d.id, cur: li.getAttribute('aria-current'),
      results: d.querySelectorAll('.result').length, money: d.textContent.includes('約回饋'), h5: [...d.querySelectorAll('h5')].map((h) => h.textContent),
      heads: [...new Set([...d.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => h.tagName))].sort().join(','), rowHead: btn.parentElement.tagName, cardHead: d.querySelector('.result h6') ? 'H6' : (d.querySelector('.result :is(h1,h2,h3,h4,h5)')?.tagName || ''),
      stores: d.querySelectorAll('.n-stores li').length, storeText: d.querySelector('.n-stores li').textContent, page: d.querySelector('a[href*="channels"]')?.textContent || '', remind: d.querySelector('.n-remind')?.textContent || '',
      osm: d.querySelectorAll('a[href*="openstreetmap.org"]').length, sel: document.querySelectorAll('#n-map .n-pin.is-sel').length, pinsNow: document.querySelectorAll('#n-map .n-pin').length,
      raw: /<script|onerror=|javascript:/i.test(d.innerHTML),
    };
  });
  ok(`${tag} 展開一列：aria-expanded 為真、aria-controls 指到展開區`, v.expanded === 'true' && v.controls, JSON.stringify([v.expanded, v.controls]));
  ok(`${tag} 展開後才有金額估算（信用卡前 3 名）`, v.results >= 1 && v.money && v.h5.filter((t) => !t.endsWith('的店家活動'))[0] === '信用卡估算回饋前 3 名' && v.h5.findIndex((t) => t.endsWith('的店家活動')) <= 0 && (await page.locator('#n-list .n-row').first().locator('.n-detail > .results-list, .n-detail .result').count()) >= 1, `${v.results} 張｜${v.h5.join('、')}`);
  ok(`${tag} 展開區有門市清單（距離與方位）、通路頁連結與固定提醒`, v.stores >= 1 && /公[尺里]・/.test(v.storeText) && v.h5.includes('範圍內的門市') && v.remind.includes('個別門市') && v.remind.includes('官方公告'), `${v.stores} 間｜${v.page}`);
  ok(`${tag} 標題層級沒有倒掛（列 h4、小標 h5、卡名 h6，展開區沒有 h3）`, v.rowHead === 'H4' && v.cardHead === 'H6' && v.heads === 'H5,H6', `${v.rowHead} ${v.heads}`);
  ok(`${tag} 展開後地圖上對應的標記有選取樣式，清單那一列標成目前這一列`, v.sel === 1 && v.cur === 'true', `選取 ${v.sel}`);
  ok(`${tag} 展開區沒有可執行的外部內容`, !v.raw);
  const cond = page.locator('#n-list .n-row .n-detail details.cond').first();
  await cond.locator('summary').click();
  const src = await cond.evaluate((d) => ({ open: d.open, link: [...d.querySelectorAll('a[href^="http"]')].map((a) => a.getAttribute('href'))[0] || '' }));
  ok(`${tag} 條件可再展開，看得到官方來源連結`, src.open && /^https?:\/\//.test(src.link), src.link);
  await shot('expanded');
  // 「在地圖上顯示」
  const show = page.locator('#n-list .n-row .n-show').last();
  await show.click();
  await page.waitForFunction(() => { const r = document.querySelector('#n-map').getBoundingClientRect(); return r.bottom > 80 && r.top < innerHeight - 80; }, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const sel = await page.evaluate(() => ({ n: document.querySelectorAll('#n-map .n-pin.is-sel').length, vis: (() => { const r = document.querySelector('#n-map').getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })() }));
  ok(`${tag} 「在地圖上顯示」：標記加選取樣式，地圖在可視範圍內`, sel.n === 1 && sel.vis, JSON.stringify(sel));
  await page.locator('#n-list .n-row-btn').first().click();
  const c = await page.evaluate(() => ({ exp: document.querySelector('#n-list .n-row-btn').getAttribute('aria-expanded'), hidden: document.querySelector('#n-list .n-detail').hidden, sel: document.querySelectorAll('#n-map .n-pin.is-sel').length }));
  ok(`${tag} 再按一次收合，選取樣式拿掉`, c.exp === 'false' && c.hidden && c.sel === 0, JSON.stringify(c));
  // M29
  if (FIXTURE && (!only.length || only.includes('M29') || only.includes('M19'))) {
    await page.locator('#n-list .n-row-btn').first().click();
    const f = await page.evaluate(() => ({
      banner: document.querySelector('#n-fixture')?.getClientRects().length ? document.querySelector('#n-fixture').textContent : '', tag: document.querySelector('.n-fixture-tag')?.getClientRects().length ? document.querySelector('.n-fixture-tag').textContent : '',
      attr: document.querySelector('#n-attr').textContent, mapAttr: document.querySelector('#n-map .leaflet-control-attribution').textContent, osm: document.querySelectorAll('#n-list a[href*="openstreetmap.org"]').length, remind: document.querySelector('.n-remind').textContent,
    }));
    ok(`M29 ${vpName} 示範資料：有橫幅、地圖角落有「示範資料」`, f.banner.includes('示範') && f.tag.includes('示範資料'), `${f.banner.slice(0, 20)}｜${f.tag}`);
    ok(`M29 ${vpName} 示範資料：出處寫明不是 OpenStreetMap 資料，地圖出處列含「示範店點」`, f.attr.includes('示範用的虛構店點，不是 OpenStreetMap 資料') && f.mapAttr.includes('示範店點'), f.mapAttr);
    ok(`M29 ${vpName} 示範資料：門市列沒有 OpenStreetMap 的外部連結，提醒改成示範版`, f.osm === 0 && f.remind.includes('示範用的虛構店點'), `${f.osm}`);
  }
});

// ===== M20 點標記 =====
await both('M20', {}, async ({ page, tag, mobile }) => {
  await open(page);
  await locate(page);
  if (TILE_RE) await page.click('#n-tiles-no');
  const p = await hitPoint(page, '.n-pin');
  if (!p) { ok(`${tag} 找得到可點的標記`, false); return; }
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('#n-list .n-row[aria-current="true"]');
  await page.waitForTimeout(400);
  const v = await page.evaluate(() => {
    const li = document.querySelector('#n-list .n-row[aria-current="true"]');
    const r = li.getBoundingClientRect();
    const card = document.querySelector('#n-pick');
    const cr = card && !card.hidden && card.getClientRects().length ? card.querySelector('.n-pick-name').getBoundingClientRect() : null;
    const head = document.querySelector('.site-header').getBoundingClientRect().bottom;
    return { name: li.querySelector('.n-name').textContent, open: li.querySelector('.n-row-btn').getAttribute('aria-expanded'), detail: !li.querySelector('.n-detail').hidden, inView: r.bottom > 0 && r.top < innerHeight, n: document.querySelectorAll('#n-list .n-row[aria-current="true"]').length, sel: document.querySelector('#n-map .n-pin.is-sel')?.getAttribute('title') || '', places: window.__n.places, card: cr ? card.textContent : '', cardIn: !!cr && cr.top >= head - 1 && cr.bottom <= innerHeight + 1 };
  });
  // 第二輪查核（J-1）之後：單欄版面（手機）的清單在地圖下方很遠，點標記不再把頁面捲到清單（地圖會不見、也看不出選到哪個通路），
  // 改成留在地圖、由地圖下方的小卡寫出選到的通路與門市（細節在 M58）。兩欄版面照舊：那一列要在可視範圍內
  if (mobile) ok(`${tag} 點標記：對應的列展開、標成 aria-current；地圖下方的小卡寫出選到的通路、在可視範圍內`, v.open === 'true' && v.detail && v.n === 1 && p.title.startsWith(v.name) && v.cardIn && v.card.includes('地圖上選取的門市') && v.card.includes(v.name), `${p.title}｜${v.name}｜小卡在可視範圍：${v.cardIn}`);
  else ok(`${tag} 點標記：對應的列展開、標成 aria-current、在可視範圍內`, v.open === 'true' && v.detail && v.inView && v.n === 1 && p.title.startsWith(v.name), `${p.title}｜${v.name}`);
  ok(`${tag} 點標記：那個標記加選取樣式，並發一次 luopan:place`, v.sel === p.title && v.places.length === 1, v.sel);
});

// ===== M21 鍵盤 =====
await both('M21', {}, async ({ page, tag }) => {
  await open(page);
  const seq = [];
  const covered = [];
  const step = async () => {
    await page.keyboard.press('Tab');
    const a = await page.evaluate(() => {
      const el = document.activeElement;
      const head = document.querySelector('.site-header');
      const r = el.getBoundingClientRect();
      const hb = head ? head.getBoundingClientRect().bottom : 0;
      // 整個落在黏頂頁首的範圍裡，而且最上層不是它自己：被頁首蓋住了
      const topEl = r.height > 0 ? document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), Math.max(0, r.top + r.height / 2)) : null;
      const under = r.height > 0 && r.bottom <= hb + 1 && !!topEl && !el.contains(topEl) && !topEl.contains(el);
      return { key: el.id || el.className || el.tagName, marker: !!el.closest('.leaflet-marker-icon'), inHead: !!el.closest('.site-header'), under, rowBtn: el.classList.contains('n-row-btn') };
    });
    seq.push(a.key);
    if (a.under && !a.inHead) covered.push(a.key);
    return a;
  };
  let a = {};
  for (let i = 0; i < 80 && a.key !== 'n-locate'; i++) a = await step();
  ok(`${tag} 只用鍵盤走得到定位按鈕`, a.key === 'n-locate', seq.slice(-5).join(' > '));
  await page.keyboard.press('Enter');
  await settled(page);
  let sawMarker = false;
  for (let i = 0; i < 80 && !a.rowBtn; i++) { a = await step(); sawMarker ||= a.marker; }
  const after = seq.slice(seq.lastIndexOf('n-locate') + 1);
  ok(`${tag} 鍵盤：走得到清單的第一列，標記不在 Tab 順序裡`, a.rowBtn && !sawMarker, after.join(' > ').slice(0, 300));
  ok(`${tag} 鍵盤：地圖是一個停駐點，前面有「跳過地圖」連結${TILE_RE ? '，詢問列的兩顆按鈕走得到' : ''}`, after.includes('n-map') && after.some((k) => /skip/.test(k)) && (!TILE_RE || (after.includes('n-tiles-yes') && after.includes('n-tiles-no'))), '');
  ok(`${tag} 鍵盤：焦點沒有被黏頂的頁首整個蓋住`, covered.length === 0, covered.join(','));
  await page.keyboard.press('Enter');
  const exp = await page.evaluate(() => ({ e: document.activeElement.getAttribute('aria-expanded'), d: !document.activeElement.closest('.n-row').querySelector('.n-detail').hidden }));
  ok(`${tag} 鍵盤：Enter 可展開一列，焦點留在那一列`, exp.e === 'true' && exp.d);
  const m = await page.evaluate(() => {
    const map = document.querySelector('#n-map');
    return { tab: map.tabIndex, pins: [...map.querySelectorAll('.leaflet-marker-icon')].map((p) => p.tabIndex), zin: map.querySelector('.leaflet-control-zoom-in').getAttribute('aria-label'), zout: map.querySelector('.leaflet-control-zoom-out').getAttribute('aria-label'), role: map.getAttribute('role'), name: map.getAttribute('aria-label') || map.getAttribute('aria-labelledby') || '', zw: map.querySelector('.leaflet-control-zoom-in').getBoundingClientRect().width };
  });
  ok(`${tag} 鍵盤：標記與泡泡都沒有 tabindex，地圖本身可聚焦`, m.tab === 0 && m.pins.length > 0 && m.pins.every((t) => t < 0), JSON.stringify(m.pins.slice(0, 3)));
  ok(`${tag} 縮放鈕的 aria-label 是「放大」「縮小」，至少 44px`, m.zin === '放大' && m.zout === '縮小' && m.zw >= 44, `${m.zin} ${m.zout} ${m.zw}`);
  const posOf = () => page.evaluate(() => { const r = document.querySelector('#n-map .leaflet-marker-icon').getBoundingClientRect(); return Math.round(r.left); });
  await page.focus('#n-map');
  const x0 = await posOf();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(600);
  const x1 = await posOf();
  ok(`${tag} 鍵盤：地圖取得焦點後方向鍵可移動`, x1 < x0, `${x0}→${x1}`);
  await page.focus('.n-mapwrap > a.skip');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  ok(`${tag} 鍵盤：「跳過地圖」把焦點帶到清單標題`, (await page.evaluate(() => document.activeElement.id)) === 'n-list-h');
});

// ===== M22 估算設定（金額與「只看我有的卡」）改了，清單跟著變 =====
await both('M22', (vp) => ({ storage: info.site ? { 'luopan.owned': JSON.stringify([info.site.cards[0].id]) } : null }), async ({ page, tag }) => {
  await open(page);
  await locate(page);
  await page.locator('#n-list .n-row-btn').first().click();
  await page.waitForSelector('#n-list .n-detail:not([hidden]) .result');
  await page.waitForTimeout(4000); // 等定位、結果、底圖詢問那幾句排隊的播報都寫完
  const read = () => page.evaluate(() => ({ money: [...document.querySelectorAll('#n-list .n-detail .result')].map((r) => r.textContent.match(/約回饋\s*NT\$[\d,]+/)?.[0] || '').join('|'), sub: document.querySelector('#n-list .n-detail > p').textContent, sum: document.querySelector('#n-summary').textContent, open: document.querySelector('#n-list .n-row-btn').getAttribute('aria-expanded'), says: window.__n.says.length, n: (() => { let e = [...document.querySelectorAll('#n-list .n-detail > h5')].find((h) => h.textContent === '信用卡估算回饋前 3 名')?.nextElementSibling; while (e && !e.matches('ol.results, h5')) e = e.nextElementSibling; return e?.matches('ol.results') ? e.children.length : 0; })(), empty: !!document.querySelector('#n-list .n-detail > .empty') }));
  const a = await read();
  await openMore(page);
  await page.fill('#n-amount', '300');
  await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('NT$300'), null, { timeout: 5000 });
  const b = await read();
  ok(`${tag} 估算金額改成 300：摘要與展開區的估算跟著變，列保持展開`, a.sum.includes('NT$1,000') && b.sum.includes('NT$300') && b.sub.includes('NT$300') && b.money !== a.money && b.open === 'true', `${a.money} → ${b.money}`);
  await openMore(page);
  await page.check('#n-owned');
  await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('只比較你勾選的'), null, { timeout: 5000 });
  const c = await read();
  ok(`${tag} 勾「只看我有的卡」：摘要出現「只比較你勾選的 1 張卡」，列保持展開`, c.sum.includes('只比較你勾選的 1 張卡') && c.open === 'true' && (c.n === 1 || c.empty), `${c.n} 張｜${c.sum.slice(-20)}`);
  await page.waitForTimeout(1600);
  ok(`${tag} 跟著估算設定重畫時沒有寫入 #n-status`, (await read()).says === a.says, `${a.says}→${(await read()).says}`);
});

// ===== M23 搜尋這個區域（定位後） =====
await both('M23', {}, async ({ page, tag, T, cells }) => {
  await open(page);
  await locate(page);
  const a = await snap(page);
  await dragMap(page, 150, 130);
  await page.waitForSelector('#n-search-here:not([hidden])');
  const b = await snap(page);
  ok(`${tag} 定位後拖遠：清單沒有自動更新，出現「搜尋這個區域」`, b.summary === a.summary && b.searchHere && !a.searchHere && JSON.stringify(b.rows) === JSON.stringify(a.rows), '');
  const box = await page.evaluate(() => { const b = document.querySelector('#n-search-here').getBoundingClientRect(); const m = document.querySelector('#n-map').getBoundingClientRect(); const z = document.querySelector('.leaflet-control-zoom').getBoundingClientRect(); return { inMap: b.top >= m.top && b.bottom <= m.bottom && b.left >= m.left && b.right <= m.right, clear: b.top >= z.bottom || b.left >= z.right, h: b.height }; });
  ok(`${tag} 「搜尋這個區域」疊在地圖裡、不蓋住縮放鈕、至少 44px 高`, box.inMap && box.clear && box.h >= 44, JSON.stringify(box));
  await page.click('#n-search-here');
  await settled(page, '地圖中心');
  await page.waitForTimeout(1200);
  const c = await snap(page);
  ok(`${tag} 按下後摘要改成「地圖中心 …」，距離從地圖中心起算，焦點在地圖`, c.summary.startsWith('地圖中心 1 公里內') && (c.rows.length === 0 || c.summary.includes('距離從地圖中心起算')) && !c.searchHere && c.focus === 'n-map', `${c.summary.slice(0, 30)}｜焦點 ${c.focus}`);
  if (TILE_RE) ok(`${tag} 定位過而且還沒選底圖：仍然沒有圖磚請求，詢問列還在`, T.n === 0 && c.ask, `圖磚 ${T.n}`);
  ok(`${tag} 搜尋這個區域最多再抓九格`, cells().length <= 18, String(cells().length));
});

// ===== M24 範圍內沒有門市 =====
{
  const empty = (!only.length || only.includes('M24')) ? await emptyArea() : null;
  if (empty) {
    await both('M24', {}, async ({ page, tag }) => {
      await open(page);
      await humanSelect(page, '#n-area', empty.id);
      await page.waitForSelector('#n-msg:not([hidden])');
      await page.waitForTimeout(300);
      const s = await snap(page);
      ok(`${tag} 範圍內沒有門市（${empty.name}）：有訊息與「擴大到 5 公里」，不說附近沒有店`, s.msg.includes('這個範圍內沒有本站收錄的門市') && s.msg.includes('不代表附近沒有店') && s.msgBtn === '擴大到 5 公里' && s.rows.length === 0 && s.summary.includes('沒有本站收錄的門市'), s.msg.slice(0, 40));
      await page.click('#n-msg button');
      await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內'));
      const b = await snap(page);
      ok(`${tag} 按「擴大到 5 公里」：範圍改成 5 公里，焦點沒有掉回文件開頭`, b.summary.includes('5 公里內') && prefsOf(b).radius === 5000 && ['n-list-h', 'n-msg'].includes(b.focus) && (b.rows.length > 0 ? b.msg === '' : b.msgBtn === ''), `焦點 ${b.focus}`);
    });
  } else if (!only.length || only.includes('M24')) {
    ok('M24 範圍內沒有門市（這份資料找不到沒有門市的地區，略過）', true);
  }
}

// ===== M25 減少動態 =====
await both('M25', { reducedMotion: true }, async ({ page, tag }) => {
  await open(page);
  await locate(page);
  if (TILE_RE) await page.click('#n-tiles-yes');
  const anim = () => page.evaluate(() => ({ n: document.getAnimations().length, moving: !!document.querySelector('#n-map .leaflet-zoom-anim, #n-map .leaflet-pan-anim'), fade: !!document.querySelector('#n-map.leaflet-fade-anim'), zoomCls: document.querySelector('#n-map').classList.contains('leaflet-zoom-animated') }));
  if (MAIN) { await humanSelect(page, '#n-area', (KAO || MAIN).id); }
  const mid = await anim();
  await settled(page);
  await page.locator('#n-list .n-row-btn').first().click();
  const show = page.locator('#n-list .n-row .n-show').last();
  if (await show.count()) await show.click();
  const end = await anim();
  ok(`${tag} 減少動態：沒有任何動畫，地圖移動沒有過場`, mid.n === 0 && end.n === 0 && !mid.moving && !end.moving && !end.fade, JSON.stringify([mid, end]));
});

// ===== M26 版面 =====
// 「附近」是獨立的一頁：不論店家活動開著或關著，手機第一屏一律看得到至少 200px 高的地圖，定位與示範按鈕的上緣不超過 600px，
// 短版隱私說明不超過 3 行
for (const scheme of ['light', 'dark']) {
  await both('M26', { colorScheme: scheme }, async ({ page, tag, mobile, shot }) => {
    await open(page);
    await page.waitForTimeout(400);
    const top = await page.evaluate(() => { const r = document.querySelector('#n-map').getBoundingClientRect(); return { y: scrollY, vis: Math.round(Math.min(innerHeight, r.bottom) - r.top), top: Math.round(r.top), sw: document.documentElement.scrollWidth, iw: innerWidth }; });
    ok(`${tag} ${scheme} 載入後沒有橫向捲動`, top.sw <= top.iw, `${top.sw}/${top.iw}`);
    if (mobile) {
      const p = await page.evaluate(() => { const el = document.querySelector('#n-privacy'); const y = (s) => Math.round(document.querySelector(s)?.getBoundingClientRect().top ?? -1); return { lines: Math.round((el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)) * 100) / 100, locate: y('#n-locate'), demo: y('#n-demo'), head: Math.round(document.querySelector('.site-header').getBoundingClientRect().height) }; });
      if (scheme === 'light') console.log(`INFO  ${tag} 定位鈕 y=${p.locate}、示範鈕 y=${p.demo}、短版隱私說明 ${p.lines} 行、頁首 ${p.head}px`);
      ok(`${tag} ${scheme} 定位鈕與示範鈕在第一屏上半（上緣不超過 600px），頁首不超過 64px`, p.locate > 0 && p.locate <= 600 && p.demo <= 600 && p.head <= 64, JSON.stringify(p));
      ok(`${tag} ${scheme} 短版隱私說明不超過 3 行`, p.lines > 0 && p.lines <= 3.05, `${p.lines} 行`);
    }
    if (mobile) ok(`${tag} ${scheme} 第一屏看得到至少 200px 高的地圖`, top.y === 0 && top.vis >= 200, `看得到 ${top.vis}px（地圖上緣 ${top.top}px）`);
    await shot(`${scheme}-first-screen`);
    await locate(page);
    if (TILE_RE) {
      const ask = await page.evaluate(() => { const a = document.querySelector('#n-tiles-ask').getBoundingClientRect(); const r = document.querySelector('#n-map').getBoundingClientRect(); return { h: Math.round(a.height), vis: Math.round(Math.min(innerHeight, r.bottom) - r.top) }; });
      ok(`${tag} ${scheme} 底圖詢問列是精簡的一塊（${mobile ? '手機不超過 200px' : '桌機不超過 140px'}）`, ask.h > 0 && ask.h <= (mobile ? 200 : 140), `高 ${ask.h}px；此時第一屏的地圖 ${ask.vis}px`);
      if (scheme === 'light') console.log(`INFO  ${tag} 第一屏的地圖：載入時 ${top.vis}px；定位後底圖詢問列（高 ${ask.h}px）出現時 ${ask.vis}px`);
      await shot(`${scheme}-ask`);
      await page.click('#n-tiles-no');
    }
    if (DEMO) { await humanSelect(page, '#n-radius', '5000'); await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內')); }
    await page.waitForTimeout(300);
    const v = await page.evaluate((src) => {
      const cr = eval(src);
      const map = document.querySelector('#n-map');
      const bg = getComputedStyle(map).backgroundColor;
      const pins = [...map.querySelectorAll('.n-pin')];
      const inner = pins.map((p) => p.querySelector('.n-pin-in'));
      const cs = inner[0] ? getComputedStyle(inner[0]) : null;
      const three = inner.filter((el) => [...el.textContent].length >= 3);
      const side = document.querySelector('.n-side').getBoundingClientRect();
      const m = map.getBoundingClientRect();
      const at = map.querySelector('.leaflet-control-attribution');
      const rowText = getComputedStyle(document.querySelector('#n-list .n-meta'));
      const rowBg = getComputedStyle(document.querySelector('#n-list .n-row')).backgroundColor;
      const gen = document.querySelector('#n-list .n-sum.only-general, #n-list .n-sum.none');
      return {
        sw: document.documentElement.scrollWidth, iw: innerWidth, leftRight: m.right <= side.left + 1, stacked: side.top >= m.bottom - 1,
        pinH: Math.min(...pins.map((p) => p.getBoundingClientRect().height)), pins: pins.length,
        fillVsMap: cs ? cr(cs.backgroundColor, bg) : 0, edgeVsMap: cs ? cr(cs.borderTopColor, bg) : 0, textVsFill: cs ? cr(cs.color, cs.backgroundColor) : 0, fillVsTile: cs ? cr(cs.backgroundColor, 'rgb(242, 239, 233)') : 0,
        three: three.length, clipped: three.filter((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight).length, threeText: three[0]?.textContent || '',
        attrFont: parseFloat(getComputedStyle(at).fontSize), attrIn: at.getBoundingClientRect().right <= m.right + 1 && at.getBoundingClientRect().left >= m.left - 1,
        metaC: cr(rowText.color, rowBg), genC: gen ? cr(getComputedStyle(gen).color, rowBg) : 99, distC: cr(getComputedStyle(document.querySelector('#n-list .n-dist')).color, rowBg),
        anchorC: cr(getComputedStyle(map.querySelector('.n-anchor-dot')).backgroundColor, bg), anchorEdge: cr(getComputedStyle(map.querySelector('.n-anchor-dot')).borderTopColor, bg),
      };
    }, CONTRAST);
    ok(`${tag} ${scheme} 定位後沒有橫向捲動`, v.sw <= v.iw, `${v.sw}/${v.iw}`);
    ok(`${tag} ${scheme} ${mobile ? '地圖在上、清單在下' : '地圖在左、清單在右'}`, mobile ? v.stacked : v.leftRight);
    ok(`${tag} ${scheme} 標記的點擊範圍至少 44px 高`, v.pins > 0 && v.pinH >= 44, `${v.pinH}`);
    ok(`${tag} ${scheme} 標記與底色對比至少 3（簡圖底色、淺色圖磚），標記文字對比至少 4.5`, Math.max(v.fillVsMap, v.edgeVsMap) >= 3 && v.fillVsTile >= 3 && v.textVsFill >= 4.5, [v.fillVsMap, v.edgeVsMap, v.fillVsTile, v.textVsFill].map((x) => x.toFixed(2)).join(' '));
    ok(`${tag} ${scheme} 基準點與底色對比至少 3`, Math.max(v.anchorC, v.anchorEdge) >= 3, [v.anchorC, v.anchorEdge].map((x) => x.toFixed(2)).join(' '));
    if (DEMO) ok(`${tag} ${scheme} 三個字的縮寫完整顯示`, v.three > 0 && v.clipped === 0, `${v.threeText} ×${v.three}`);
    else ok(`${tag} ${scheme} 縮寫沒有被裁切`, v.clipped === 0, `${v.three} 個三字以上`);
    ok(`${tag} ${scheme} 出處文字至少 12px、沒有超出地圖`, v.attrFont >= 12 && v.attrIn, `${v.attrFont}px`);
    ok(`${tag} ${scheme} 清單文字對比至少 4.5（含較淡的那幾種）`, v.metaC >= 4.5 && v.genC >= 4.5 && v.distC >= 4.5, [v.metaC, v.genC, v.distC].map((x) => x.toFixed(2)).join(' '));
    await page.evaluate(() => { window.__showMap(); });
    await shot(`${scheme}-map`);
    await page.locator('#n-list .n-row-btn').first().click();
    await page.evaluate(() => document.querySelector('#n-list').scrollIntoView({ block: 'start', behavior: 'instant' }));
    const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
    ok(`${tag} ${scheme} 展開一列後沒有橫向捲動`, w.sw <= w.iw, `${w.sw}/${w.iw}`);
    await shot(`${scheme}-list`);
  });
}
// 換期日（系統時間到了新的一期）：頁面上方多出過期提示時，手機第一屏還看得到多少地圖；附近清單自己帶一則換期提醒
await scene('M26', VPS[1], {}, async ({ page, tag, shot }) => {
  if (!info.site) return;
  // 找建置日之後、第一個「有卡片的優惠全數到期」的日子（和 app.js 的算法一樣：沒有任何一筆未到期）
  const built = String(info.site.builtAt || '').slice(0, 10);
  const next = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const pendingOn = (day) => info.site.cards.filter((c) => !c.rewards.some((r) => !(r.validUntil && r.validUntil < day))).length;
  const days = [...new Set(info.site.cards.flatMap((c) => c.rewards.map((r) => r.validUntil).filter(Boolean)))].map(next).filter((d) => d >= built).sort();
  const day = days.find((d) => pendingOn(d) > 0);
  if (!day) { ok(`${tag} 換期日（這份資料沒有全數到期的卡，略過）`, true); return; }
  const pending = pendingOn(day);
  await page.clock.install({ time: new Date(`${day}T04:00:00Z`) });
  await open(page);
  await page.waitForTimeout(400);
  const top = await page.evaluate(() => { const r = document.querySelector('#n-map').getBoundingClientRect(); const st = document.querySelector('#stale-note'); return { vis: Math.round(Math.min(innerHeight, r.bottom) - r.top), sw: document.documentElement.scrollWidth, iw: innerWidth, stale: st && st.getClientRects().length ? Math.round(st.getBoundingClientRect().height) : 0 }; });
  await shot('rollover-first-screen');
  ok(`${tag} 換期日（${day}）：沒有橫向捲動`, top.sw <= top.iw, `${top.sw}/${top.iw}`);
  // 「這一頁產生於 N 天前」的過期提示在附近區塊之外，出現時會把地圖往下推：那是站台超過兩天沒有重建的狀態。
  // 「資料可能過時、請看官方來源」比地圖重要，提示不縮短也不收起；
  // 地圖搬到自己的頁面之後，上面沒有首頁的內容了：提示出現時第一屏仍看得到 380px（示範、單頁、真實三種建置都一樣），門檻和 M26 其他情況同為 200px。
  if (top.stale) {
    console.log(`INFO  ${tag} 換期日（${day}）而且頁面已過期（建置日 ${built}）：過期提示高 ${top.stale}px，第一屏看得到 ${top.vis}px 的地圖`);
    ok(`${tag} 換期日而且頁面已過期：第一屏仍然看得到至少 200px 高的地圖`, top.vis >= 200, `看得到 ${top.vis}px，過期提示高 ${top.stale}px`);
  } else ok(`${tag} 換期日（${day}，頁面是當天建置的）：第一屏仍然看得到至少 200px 高的地圖`, top.vis >= 200, `看得到 ${top.vis}px`);
  if (MAIN) {
    await pickArea(page, MAIN);
    const p = await page.evaluate(() => { const el = document.querySelector('#n-pending'); return { text: el && !el.hidden ? el.textContent : '', afterAttr: el?.previousElementSibling?.id || '', attrAfterSummary: document.querySelector('#n-summary').nextElementSibling?.id }; });
    ok(`${tag} 換期日：附近清單上方有自己的換期提醒（${pending} 張）`, new RegExp(`^換期提醒：目前的排行不含 ${pending} 張優惠已到期、新一期還在查核的卡(。|；另有 \\d+ 張卡的部分優惠（例如一般消費）也已到期、尚未補上新一期。)$`).test(p.text) && p.afterAttr === 'n-attr' && p.attrAfterSummary === 'n-attr', p.text);
  }
});

// ===== M27 極窄畫面 =====
{
  let headH = null;
  for (const w of [390, 320, 195]) {
    await scene('M27', { name: `${w}px`, width: w, height: 700 }, {}, async ({ page, tag }) => {
      await open(page);
      if (MAIN) { await pickArea(page, MAIN); await page.locator('#n-list .n-row-btn').first().click(); }
      if (w !== 390) { await openMore(page); await page.click('#n-privacy-more > summary'); }
      await page.waitForTimeout(300);
      const v = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, head: Math.round(document.querySelector('.site-header').getBoundingClientRect().height), pins: document.querySelectorAll('#n-map .n-pin').length }));
      if (w === 390) { headH = v.head; return; }
      ok(`${tag} 「附近」頁（選了地區、展開一列、打開說明與估算設定）沒有橫向捲動`, v.sw <= v.iw, `${v.sw}/${v.iw}`);
      if (w === 320) ok(`${tag} 頁首仍是一列（和 390px 同高）`, headH !== null && v.head === headH, `${v.head} / ${headH}`);
      if (w === 320 && MAIN) ok(`${tag} 很窄的畫面也看得到門市標記`, v.pins > 0, `${v.pins}`);
    });
  }
}

// 預設字級調到 32px（瀏覽器的字級設定，不是縮放）：「選地區」不可以被範圍那一欄擠到看不見字
for (const w of [390, 320]) {
  await scene('M27', { name: `${w}px、預設字級 32px`, width: w, height: 844 }, {}, async ({ page, tag }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    await open(page);
    const v = await page.evaluate(() => ({ fs: getComputedStyle(document.documentElement).fontSize, area: document.querySelector('#n-area').offsetWidth, radius: document.querySelector('#n-radius').offsetWidth, sw: document.documentElement.scrollWidth, iw: innerWidth }));
    ok(`${tag} 「選地區」的選單至少 200px 寬，沒有橫向捲動`, v.fs === '32px' && v.area >= 200 && v.radius >= 100 && v.sw <= v.iw, JSON.stringify(v));
  });
}

// ===== M28 單頁版：換頁再回「附近」頁 =====
if (SPA) {
  await both('M28', {}, async ({ page, tag, reqs, cells }) => {
    await open(page);
    await locate(page);
    await page.locator('#n-list .n-row-btn').first().click();
    const a = await snap(page);
    const n0 = cells().length;
    await page.evaluate(() => { location.hash = '#channels'; }); // 手機的主選單是收起來的，直接換 hash（單頁版的 hash 就是路由）
    await page.waitForFunction(() => !document.querySelector('#nearby'));
    await page.waitForTimeout(500);
    const away = await page.evaluate(() => ({ maps: document.querySelectorAll('.leaflet-container').length, panes: document.querySelectorAll('.leaflet-pane').length }));
    await page.evaluate(() => { location.hash = '#home'; });
    await page.waitForSelector('#finder');
    await page.waitForTimeout(500);
    const home = await page.evaluate(() => ({ entry: !!document.querySelector('.nearby-entry a[href="#nearby"]'), maps: document.querySelectorAll('.leaflet-container, #n-list').length }));
    ok(`${tag} 首頁只有入口，沒有地圖與清單`, home.entry && home.maps === 0, JSON.stringify(home));
    await page.click('.nearby-entry a[href="#nearby"]');
    await page.waitForSelector('#n-list .n-row');
    await page.waitForSelector('#n-map .n-pin', { state: 'attached' });
    await page.waitForTimeout(1600);
    const b = await snap(page);
    const dom = await page.evaluate(() => ({ maps: document.querySelectorAll('.leaflet-container').length, btn: document.querySelector('#n-locate').textContent.trim() }));
    ok(`${tag} 從首頁的入口回來後清單與地圖從記憶體還原（展開的列也還在）`, b.summary === a.summary && JSON.stringify(b.rows) === JSON.stringify(a.rows) && b.pins === a.pins && b.rows[0].open && dom.btn === '重新定位', `${b.rows.length} 列、${b.pins} 個標記`);
    ok(`${tag} 沒有再次要求定位、沒有重抓格子、還原時不播報`, b.geo === 1 && cells().length === n0 && b.says.length === a.says.length, `定位 ${b.geo} 次、格子 ${n0}→${cells().length}`);
    ok(`${tag} 換頁時地圖已移除，回來後只有一張地圖`, away.maps === 0 && away.panes === 0 && dom.maps === 1, JSON.stringify([away, dom]));
    const q = reqs.filter((u) => u.startsWith(ORIGIN) && u.includes('?'));
    ok(`${tag} 單頁版所有請求都不帶查詢字串`, q.length === 0, q.slice(0, 2).join(' '));
  });
}

// ===== M31 定位後的底圖要先問 =====
if (TILE_RE) {
  await both('M31', {}, async ({ page, tag, T, shot }) => {
    await open(page);
    await locate(page);
    await page.waitForTimeout(3000);
    const s = await snap(page);
    const btns = await page.evaluate(() => ['#n-tiles-yes', '#n-tiles-no'].map((sel) => { const b = document.querySelector(sel); return { cls: b.className, w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height), text: b.textContent.trim(), bg: getComputedStyle(b).backgroundColor }; }));
    ok(`${tag} 定位後不做選擇等 3 秒：圖磚請求 0 次`, T.n === 0, `圖磚 ${T.n}`);
    ok(`${tag} 詢問列可見，寫明「以你的位置為中心」`, s.ask && s.askText.includes('以你的位置為中心'), s.askText.slice(0, 40));
    ok(`${tag} 兩顆按鈕的樣式與寬度相同`, btns[0].cls === btns[1].cls && btns[0].w === btns[1].w && btns[0].bg === btns[1].bg && btns[0].h >= 44, JSON.stringify(btns));
    ok(`${tag} 還沒選之前，簡圖與清單已經畫好，勾選框沒有勾，也沒有寫入設定`, s.noTiles && s.pins > 0 && s.rows.length > 0 && s.tilesBox === false && s.prefs === null, `標記 ${s.pins}`);
    ok(`${tag} 詢問列出現時播報一次`, s.says.filter((t) => t.includes('要不要載入街道底圖')).length === 1, s.says.join(' / '));
    await page.click('#n-tiles-yes');
    await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
    const y = await snap(page);
    ok(`${tag} 按「載入底圖」：有圖磚請求、記成 on、詢問列收起、勾選框打勾、焦點在地圖`, T.n > 0 && prefsOf(y).tiles === 'on' && !y.ask && y.tilesBox === true && y.focus === 'n-map', `圖磚 ${T.n}｜焦點 ${y.focus}`);
    // 播報排隊、兩句之間留有間隔：等到它唸出來為止（定位的結果與詢問排在前面）
    await page.waitForFunction((needle) => window.__n.says.some((t) => t.includes(needle)), '開始載入街道底圖', { timeout: 8000 }).catch(() => {});
    const y2 = await snap(page);
    ok(`${tag} 按「載入底圖」：播報一次「開始載入街道底圖」（按鈕收起後不是只有焦點移動）`, y2.says.filter((t) => t.includes('開始載入街道底圖')).length === 1, y2.says.join(' / '));
    await shot('tiles-on');
  });
  await both('M31', {}, async ({ page, tag, T }) => {
    await open(page);
    await locate(page);
    await page.click('#n-tiles-no');
    await page.waitForTimeout(1200);
    await page.waitForFunction((needle) => window.__n.says.some((t) => t.includes(needle)), '先用簡圖，沒有載入街道底圖', { timeout: 8000 }).catch(() => {});
    const s = await snap(page);
    ok(`${tag} 按「先用簡圖」：播報一次「先用簡圖，沒有載入街道底圖」`, s.says.filter((t) => t.includes('先用簡圖，沒有載入街道底圖')).length === 1, s.says.join(' / '));
    ok(`${tag} 按「先用簡圖」：圖磚請求仍是 0、記成 off、詢問列收起、焦點在地圖`, T.n === 0 && prefsOf(s).tiles === 'off' && !s.ask && s.tilesBox === false && s.noTiles && s.focus === 'n-map', `圖磚 ${T.n}｜焦點 ${s.focus}`);
    await page.click('#n-tiles'); // 之後可以用勾選框改
    await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
    ok(`${tag} 之後勾選「載入街道底圖」：改成 on 並載入`, T.n > 0 && prefsOf(await snap(page)).tiles === 'on');
  });
  await both('M31', { storage: { 'luopan.nearby': '{"v":1,"radius":1000,"area":null,"tiles":"on"}' } }, async ({ page, tag, T }) => {
    await open(page);
    const before = T.n;
    await locate(page);
    await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
    const s = await snap(page);
    ok(`${tag} 選過 on 的回訪者：載入時不連圖磚，定位後不再詢問、直接載入`, before === 0 && !s.ask && T.n > 0 && s.tilesBox === true, `圖磚 ${before}→${T.n}`);
  });
}

// ===== M32 格子請求和格內位置無關 =====
{
  const sets = [];
  for (const [name, geo] of [['格心', { latitude: 25.05, longitude: 121.55 }], ['格角', { latitude: 25.0995, longitude: 121.5995 }]]) {
    await scene('M32', VPS[0], { geo }, async ({ page, tag, cells }) => {
      await open(page);
      await locate(page);
      const a = cells().map((u) => u.replace(/\?.*$/, '')).sort();
      for (const r of ['500', '5000']) { await humanSelect(page, '#n-radius', r); await page.waitForTimeout(500); }
      const b = cells().map((u) => u.replace(/\?.*$/, '')).sort();
      ok(`${tag} ${name}：換到 500 公尺、5 公里，格子檔的請求不變`, JSON.stringify(a) === JSON.stringify(b) && a.length > 0 && a.length <= 9 && new Set(a).size === a.length, `${a.length} 個`);
      sets.push(a);
    });
  }
  if (sets.length === 2) ok('M32 同一格的格心與格角，請求的格子檔網址集合完全相同', JSON.stringify(sets[0]) === JSON.stringify(sets[1]), `${sets[0].length} / ${sets[1].length}`);
}

// ===== M33 不定位、不選地區 =====
await both('M33', {}, async ({ page, tag, shot }) => {
  // (a) 點總覽泡泡，直到最細的一格
  await open(page);
  let zoomed = false;
  let last = await snap(page);
  for (let i = 0; i < 8 && last.rows.length === 0 && last.msg === ''; i++) {
    const p = await hitPoint(page, '.n-bubble', true);
    if (!p) break;
    await page.mouse.click(p.x, p.y);
    await page.waitForFunction((z) => Number(document.querySelector('#n-map').dataset.zoom) !== z || document.querySelector('#n-list .n-row'), last.zoom, { timeout: 8000 });
    await page.waitForTimeout(500);
    const now = await snap(page);
    if (now.rows.length === 0 && now.zoom > last.zoom) zoomed = true;
    last = now;
  }
  if (Number(D.cellKm) < 50) ok(`${tag} 點合併過的大泡泡會放大，不會直接出清單`, zoomed, `縮放到 ${last.zoom}`);
  ok(`${tag} 點最細的泡泡：出現清單，摘要是「地圖中心 …」，至少一個通路`, last.rows.length > 0 && last.summary.startsWith('地圖中心 1 公里內有'), last.summary.slice(0, 40));
  ok(`${tag} 點泡泡：沒有呼叫定位、沒有詢問列、沒有寫入設定`, last.geo === 0 && !last.ask && last.prefs === null, `定位 ${last.geo} 次`);
  await shot('bubble');
});
if (MAIN) {
  await both('M33', {}, async ({ page, tag, T }) => {
    // (b) 只用鍵盤把地圖移到台北車站上空並放大：沒有基準點也能「搜尋這個區域」
    await open(page);
    const z = await keysTo(page, MAIN.lat, MAIN.lng);
    await page.waitForTimeout(300);
    const s = await snap(page);
    ok(`${tag} 沒有基準點，放大到 12 級以上就出現「搜尋這個區域」`, z >= 12 && s.searchHere && s.rows.length === 0, `縮放 ${z}`);
    await page.click('#n-search-here');
    await settled(page, '地圖中心');
    await page.waitForTimeout(600);
    const b = await snap(page);
    ok(`${tag} 按「搜尋這個區域」後出現清單，沒有呼叫定位`, b.rows.length > 0 && b.summary.startsWith('地圖中心') && b.geo === 0, b.summary.slice(0, 40));
    if (TILE_RE) ok(`${tag} 沒有定位過：不詢問，直接載入底圖`, !b.ask && T.n > 0, `圖磚 ${T.n}`);
  });
}

// ===== M34 總覽泡泡不重疊 =====
await both('M34', {}, async ({ page, tag, shot }) => {
  await open(page);
  const check = () => page.evaluate(() => {
    const rs = [...document.querySelectorAll('#n-map .n-bubble')].map((b) => b.getBoundingClientRect());
    let hit = 0;
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) if (rs[i].left < rs[j].right && rs[j].left < rs[i].right && rs[i].top < rs[j].bottom && rs[j].top < rs[i].bottom) hit++;
    const inner = [...document.querySelectorAll('#n-map .n-bubble-in')].map((b) => b.getBoundingClientRect().width);
    const texts = [...document.querySelectorAll('#n-map .n-bubble-in')];
    return { n: rs.length, hit, h: Math.min(...rs.map((r) => r.height)), maxInner: Math.max(...inner), clipped: texts.filter((t) => t.scrollWidth > t.clientWidth).length, zoom: Number(document.querySelector('#n-map').dataset.zoom) };
  });
  const a = await check();
  ok(`${tag} 預設縮放：泡泡不超過 40 個、互不重疊`, a.n > 0 && a.n <= 40 && a.hit === 0, `${a.n} 個、重疊 ${a.hit} 對`);
  ok(`${tag} 泡泡的點擊範圍 44px、圓不超過 40px、數字沒有被裁切`, a.h >= 44 && a.maxInner <= 40 && a.clipped === 0, `${a.h} / ${a.maxInner}`);
  await shot('overview');
  for (const z of [9, 11]) {
    await zoomTo(page, z);
    await page.waitForTimeout(300);
    const b = await check();
    ok(`${tag} 放大到 ${z} 級：泡泡互不重疊`, b.zoom === z && b.n > 0 && b.hit === 0, `${b.n} 個、重疊 ${b.hit} 對`);
  }
});

// ===== M35 真實資料的出處、M39 外部連結的說明（建置不是示範資料時） =====
if (!FIXTURE) {
  await both('M35', {}, async ({ page, tag }) => {
    await open(page);
    await page.waitForTimeout(500);
    const osm = (s) => (s.attr.match(/href="https:\/\/www\.openstreetmap\.org\/copyright"/g) || []).length;
    const times = (s) => (s.attr.match(/OpenStreetMap 貢獻者/g) || []).length;
    const a = await snap(page);
    ok(`${tag} 進站的總覽圖（沒有圖磚）出處列就有 OpenStreetMap 的連結`, osm(a) >= 1 && a.noTiles && /店點 ©/.test(a.attr), a.attr.slice(0, 100));
    const at = await page.evaluate(() => { const el = document.querySelector('#n-attr'); return { after: document.querySelector('#n-summary').nextElementSibling === el, odbl: !!el.querySelector('a[href*="opendatacommons.org/licenses/odbl"]'), osm: !!el.querySelector('a[href*="openstreetmap.org/copyright"]'), text: el.textContent }; });
    ok(`${tag} #n-attr 緊接在摘要後面，含 ODbL 授權本文的連結`, at.after && at.odbl && at.osm, at.text.slice(0, 60));
    if (MAIN && TILE_RE) {
      await pickArea(page, MAIN);
      await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
      const b = await snap(page);
      ok(`${tag} 底圖開著時出處列有連結，而且「OpenStreetMap 貢獻者」沒有重複兩次`, osm(b) === 1 && times(b) === 1 && /店點與底圖 ©/.test(b.attr), b.attr.slice(0, 120));
      await page.click('#n-tiles');
      await page.waitForFunction(() => document.querySelector('#n-map').classList.contains('no-tiles'));
      const c = await snap(page);
      ok(`${tag} 取消底圖後出處列仍然有 OpenStreetMap 的連結`, osm(c) === 1 && times(c) === 1 && c.noTiles, c.attr.slice(0, 100));
      const still = await page.evaluate(() => document.querySelector('#n-summary').nextElementSibling?.id);
      ok(`${tag} 有清單時 #n-attr 仍然緊接在摘要後面`, still === 'n-attr', still);
    }
  });
  const manual = (!only.length || only.includes('M39')) ? await manualPoint() : null;
  await both('M39', manual ? { geo: { latitude: manual.lat, longitude: manual.lng } } : {}, async ({ page, tag }) => {
    await open(page);
    await locate(page);
    if (await page.locator('#n-more').isVisible()) await page.click('#n-more');
    // 展開一個有 OpenStreetMap 門市的列（人工標註的點附近可能只有它自己：找不到就把範圍放大再找）
    const find = async () => {
      if (await page.locator('#n-more').isVisible()) await page.click('#n-more');
      const chs = await page.evaluate(() => [...document.querySelectorAll('#n-list .n-row')].map((li) => li.dataset.ch));
      for (const ch of chs.slice(0, 10)) {
        if ((await page.getAttribute(`#n-list .n-row[data-ch="${ch}"] .n-row-btn`, 'aria-expanded')) !== 'true') await page.click(`#n-list .n-row[data-ch="${ch}"] .n-row-btn`);
        const got = await page.evaluate((id) => {
          const d = document.querySelector(`#n-list .n-row[data-ch="${id}"] .n-detail`);
          const a = d.querySelector('.n-stores a[href*="openstreetmap.org"]');
          return a ? { label: a.getAttribute('aria-label'), rel: a.getAttribute('rel'), target: a.getAttribute('target'), href: a.getAttribute('href'), remind: d.querySelector('.n-remind').textContent } : null;
        }, ch);
        if (got) return got;
      }
      return null;
    };
    let v = await find();
    if (!v) { await humanSelect(page, '#n-radius', '5000'); await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內')); v = await find(); }
    ok(`${tag} 門市列的外部連結有說明用的 aria-label、rel 含 noopener`, !!v && v.label === '在 OpenStreetMap 網站開啟這間門市的位置（外部網站）' && /noopener/.test(v.rel) && v.target === '_blank' && /^https:\/\/www\.openstreetmap\.org\/\?mlat=-?[\d.]+&mlon=-?[\d.]+#map=19\//.test(v.href), JSON.stringify(v));
    ok(`${tag} 固定提醒寫明「會連到 OpenStreetMap 網站」，帶過去的是門市的位置`, !!v && v.remind.includes('會連到 OpenStreetMap 網站') && v.remind.includes('不是你的位置'), v?.remind.slice(-60));
    if (manual) {
      const m = await page.evaluate((ch) => {
        const li = document.querySelector(`#n-list .n-row[data-ch="${ch}"]`);
        if (!li) return null;
        if (li.querySelector('.n-row-btn').getAttribute('aria-expanded') !== 'true') li.querySelector('.n-row-btn').click();
        for (let i = 0; i < 60 && li.querySelector('.n-stores-more'); i++) li.querySelector('.n-stores-more').click();
        const all = [...li.querySelectorAll('.n-stores li')];
        const item = all.find((x) => x.textContent.includes('本站人工標註'));
        return item ? { osm: item.querySelectorAll('a[href*="openstreetmap.org"]').length, text: item.textContent, total: all.length, manual: all.filter((x) => x.textContent.includes('本站人工標註')).length, links: li.querySelectorAll('.n-stores a[href*="openstreetmap.org"]').length, remind: li.querySelector('.n-remind').textContent } : null;
      }, manual.ch);
      ok(`${tag} 人工點標「本站人工標註」，沒有 OpenStreetMap 連結`, !!m && m.osm === 0, m?.text.slice(0, 40));
      // 第二輪查核（PH-2）：固定提醒不能把站方人工標註的點也說成「門市位置來自 OpenStreetMap」
      if (m && m.manual === m.total) ok(`${tag} 這一列的 ${m.total} 間門市全是人工標註：固定提醒寫「本站人工標註」，不提 OpenStreetMap、也不說會連過去`, m.remind.includes('這裡的門市位置是本站人工標註的，可能有誤差') && !m.remind.includes('OpenStreetMap') && m.links === 0, m.remind.slice(0, 70));
      else if (m) ok(`${tag} 這一列有 ${m.manual}/${m.total} 間是人工標註：固定提醒先排除它們再說其餘來自 OpenStreetMap`, m.remind.startsWith('除了標示「本站人工標註」的以外，門市位置來自 OpenStreetMap') && m.remind.includes('會連到 OpenStreetMap 網站') && m.links === m.total - m.manual, m.remind.slice(0, 70));
    }
  });
}

// ===== M36 程式派發的事件不算動手 =====
await both('M36', {}, async ({ page, tag, T, cells }) => {
  await open(page);
  const id = (MAIN || info.areas[0])?.id;
  const r = await page.evaluate((id) => {
    const out = {};
    const sel = document.querySelector('#n-area');
    sel.value = id;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const rad = document.querySelector('#n-radius');
    rad.value = '5000';
    rad.dispatchEvent(new Event('change', { bubbles: true }));
    const box = document.querySelector('#n-tiles');
    out.boxBefore = box.checked;
    box.click();
    out.boxAfter = box.checked;
    return out;
  }, id);
  await page.waitForTimeout(2500);
  const s = await snap(page);
  const shown = await page.evaluate(() => document.querySelector('#n-area').value);
  ok(`${tag} 程式派發的 change：選單顯示已更新`, shown === id, shown);
  ok(`${tag} 程式派發的事件：格子檔與圖磚請求都是 0`, cells().length === 0 && T.n === 0, `格子 ${cells().length}、圖磚 ${T.n}`);
  ok(`${tag} 程式派發的事件：沒有寫入 luopan.nearby、沒有基準點、沒有播報`, s.prefs === null && s.rows.length === 0 && !/公[里尺]內/.test(s.summary) && s.says.length === 0 && s.pins === 0, s.summary.slice(0, 30));
  // 之後使用者真的動手：照常運作，而且程式取消的底圖勾選只在這一頁生效、不寫入
  if (MAIN) {
    await pickArea(page, MAIN);
    await page.waitForTimeout(800);
    const b = await snap(page);
    ok(`${tag} 之後親手選地區照常運作；程式取消的底圖勾選不寫入、這一頁也不連圖磚`, b.rows.length > 0 && prefsOf(b).tiles === 'ask' && T.n === 0 && b.tilesBox === false, `${b.prefs}｜圖磚 ${T.n}`);
  }
});

// ===== M37 有「附近」入口的首頁，手機查詢 =====
await scene('M37', VPS[1], {}, async ({ page, tag, reqs }) => {
  await page.goto(ROOT, { waitUntil: 'networkidle' });
  await page.fill('#f-q', '全聯');
  await page.waitForSelector('#f-suggest [role="option"]');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.waitForSelector('#results .result');
  await page.waitForTimeout(900);
  // 收錄店家活動的品牌先列活動：第一張卡片是活動卡（沒有活動時是刷卡卡片），標題是店名那一行
  const v = await page.evaluate(() => { const first = [...document.querySelectorAll('#results .p-card, #results .result')].find((e) => e.checkVisibility()); const r = first.getBoundingClientRect(); const hb = document.querySelector('.site-header').getBoundingClientRect().bottom; return { want: document.querySelector('#results h2').id, focus: document.activeElement.id, top: r.top, vh: innerHeight, hb, more: document.querySelector('#finder').classList.contains('more-open'), ch: document.querySelector('#f-channel').getClientRects().length > 0, val: document.querySelector('#f-channel').value }; });
  ok(`${tag} 手機查詢：焦點在結果標題、結果區第一張卡片在視窗內`, ['f-shop', 'r-cards'].includes(v.want) && v.focus === v.want && v.top < v.vh * 0.75 && v.top >= 0, JSON.stringify(v));
  ok(`${tag} 手機查詢：通路選單所在的區塊已自動展開`, v.more && v.ch && v.val !== '', v.val);
  const nearby = await page.evaluate(() => ({ parts: document.querySelectorAll('#n-list, #n-map, #n-locate').length, says: window.__n.says.length, geo: window.__n.geo }));
  const extra = reqs.filter((u) => /assets\/nearby|vendor\/leaflet|data\/geo\//.test(u));
  ok(`${tag} 首頁沒有附近清單，也不下載附近的程式、地圖與店點資料，不要求定位`, nearby.parts === 0 && nearby.says === 0 && nearby.geo === 0 && extra.length === 0, `${JSON.stringify(nearby)} ${extra.slice(0, 2).join(' ')}`);
  // 入口：一句話加一顆按鈕，夠矮、按得到，按了到「附近」頁；舊連結 /#nearby 停在這裡
  const e = await page.evaluate(() => { const b = document.querySelector('.nearby-entry'); const a = b.querySelector('a'); return { h: Math.round(b.getBoundingClientRect().height), a: Math.round(a.getBoundingClientRect().height), n: b.querySelectorAll('a, button').length, sw: document.documentElement.scrollWidth, iw: innerWidth }; });
  console.log(`INFO  ${tag} 首頁的附近入口高 ${e.h}px`);
  ok(`${tag} 首頁的入口不超過 140px 高，只有一顆按鈕而且至少 44px 高`, e.h > 0 && e.h <= 140 && e.a >= 44 && e.n === 1 && e.sw <= e.iw, JSON.stringify(e));
  if (!SPA) {
    await page.goto('about:blank');
    await page.goto(`${ROOT}#nearby`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    ok(`${tag} 舊連結 /#nearby 停在首頁的入口`, await inViewport(page, '#nearby'));
  }
  await page.click('.nearby-entry a');
  await page.waitForSelector('#nearby[data-geo-ver]');
  await page.waitForTimeout(500);
  const nav = await page.evaluate(() => ({ y: scrollY, h1: document.querySelector('main h1').textContent, cur: [...document.querySelectorAll('#site-nav [aria-current="page"]')].map((x) => x.textContent) }));
  ok(`${tag} 按入口到「附近」頁，從頁首開始看，主選單標出目前位置`, page.url() === HOME && nav.y === 0 && /^附近的/.test(nav.h1) && JSON.stringify(nav.cur) === '["附近"]', JSON.stringify(nav));
});

// ===== 設定值被改壞、「了解詳情」 =====
await scene('M8', VPS[0], { storage: { 'luopan.nearby': '{"v":1,"radius":"x","area":"<img src=x onerror=1>","tiles":"yes"}' } }, async ({ page, tag }) => {
  await open(page);
  const s = await snap(page);
  const v = await page.evaluate(() => ({ r: document.querySelector('#n-radius').value, last: document.querySelector('#n-last').hidden, imgs: document.querySelectorAll('#nearby img[src="x"]').length }));
  ok(`${tag} luopan.nearby 的值不對：回到預設，不顯示「上次選的」，原值不覆寫`, v.r === '1000' && v.last && v.imgs === 0 && s.prefs.includes('onerror'), JSON.stringify(v));
  await page.click('#n-privacy-more > summary');
  const d = await page.evaluate(() => ({ open: document.querySelector('#n-privacy-more').open, focus: document.activeElement.tagName, inside: !!document.activeElement.closest('#n-privacy-more'), text: document.querySelector('#n-privacy-more').innerText }));
  ok(`${tag} 「了解詳情」：緊接在短版後面，按了在同一區塊展開完整說明，焦點在它的標題`, d.open && d.focus === 'SUMMARY' && d.inside && ['不會把座標傳到任何伺服器', '公里見方的方格', '也不會寫進瀏覽器的儲存空間', '不提供位置也能用', ...(TILE_RE ? ['還沒選過時，定位後載入前會先問你', '對方的伺服器會收到你的 IP 位址'] : [])].every((w) => d.text.includes(w)), JSON.stringify({ ...d, text: d.text.length }));
});

// ===== 查核後補的情境（M40 起；每一項對應一個查核發現，註明在名稱後面） =====
// ===== M40 密集區的標記每一個都點得到（M-F1） =====
for (const vp of [...VPS, SMALL]) {
  await scene('M40', vp, {}, async ({ page, tag, shot }) => {
    await open(page);
    await locate(page);
    if (TILE_RE) await page.click('#n-tiles-no');
    const judge = async (label) => {
      const v = await pinState(page);
      ok(`${tag} ${label}：畫出來的標記每一個都點得到（中心沒有被別的標記或控制項蓋住）`, v.inMap > 0 && v.blocked.length === 0, `${v.inMap} 個在畫面裡，${v.blocked.length} 個點不到：${v.blocked.slice(0, 6).join('、')}（範圍內 ${v.total} 間）`);
      ok(`${tag} ${label}：標記彼此不重疊，同一個畫面最多 60 個`, v.overlaps === 0 && v.n <= 60, `${v.n} 個，${v.overlaps} 組重疊`);
      return v;
    };
    const a = await judge('1 公里');
    await shot('pins-1km');
    await page.locator('#n-list .n-row-btn').first().click();
    const s = await pinState(page);
    const sel = s.pins.filter((p) => p.sel);
    ok(`${tag} 展開一列後，選取中的標記在最上層、點得到`, sel.length === 1 && sel[0].hit, JSON.stringify(sel.map((p) => [p.text, p.hit])));
    await page.locator('#n-list .n-row-btn').first().click();
    await humanSelect(page, '#n-radius', '5000');
    await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內'));
    const b = await judge('5 公里');
    await shot('pins-5km');
    // 放大兩級：原本擠掉的會出現（範圍內的門市比畫出來的多時），而且一樣每個都點得到
    await zoomTo(page, b.zoom + 2);
    await page.waitForTimeout(400);
    const c = await judge('5 公里放大兩級');
    const sum = await page.textContent('#n-summary');
    if (b.total > b.n) ok(`${tag} 有門市沒標出來時，摘要照實說明（不說地圖或清單以外的話）`, sum.includes('地圖只標出目前畫面裡放得下的門市') && !sum.includes('只標出 60 間'), sum.slice(-70));
    else ok(`${tag} 門市全部標出來時，摘要沒有多餘的說明`, a.n === a.total || !sum.includes('地圖只標出') || c.n < c.total, sum.slice(-40));
  });
}

// ===== M41 定位或示範之後，畫面上看得到結果（M-F2） =====
for (const vp of [...VPS, SMALL]) {
  await scene('M41', vp, {}, async ({ page, tag, shot }) => {
    await open(page);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.click('#n-locate');
    await settled(page);
    await page.waitForTimeout(1200); // 平滑捲動
    const v = await page.evaluate(() => {
      const f = document.querySelector('#n-found');
      const fr = f && f.getClientRects().length ? f.getBoundingClientRect() : null;
      const m = document.querySelector('#n-map').getBoundingClientRect();
      const head = document.querySelector('.site-header');
      const hb = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
      return { found: fr ? f.textContent : '', mapVis: Math.round(Math.min(innerHeight, m.bottom) - Math.max(hb, m.top)), mapH: Math.round(m.height), y: Math.round(scrollY), focus: document.activeElement.id, pins: document.querySelectorAll('#n-map .n-pin').length, rows: document.querySelectorAll('#n-list .n-row').length };
    });
    ok(`${tag} 定位後按鈕下面有一行看得見的結果`, v.rows === 0 || /找到 \d+ 個通路、\d+ 間門市/.test(v.found), v.found || '（沒有）');
    ok(`${tag} 定位後地圖被帶進畫面（至少看得到 200px），焦點留在按鈕`, v.mapVis >= Math.min(200, v.mapH) && v.focus === 'n-locate', `看得到 ${v.mapVis}px／地圖高 ${v.mapH}px，捲動 ${v.y}px，焦點 ${v.focus}`);
    await shot('located-view');
    if (v.rows > 0) {
      await page.click('#n-found .n-jump');
      await page.waitForTimeout(900);
      ok(`${tag} 「看清單」把焦點帶到清單標題，而且看得到`, (await page.evaluate(() => document.activeElement.id)) === 'n-list-h' && await inViewport(page, '#n-list-h'));
    }
  });
}
// 用鍵盤按的時候：焦點（看得到焦點框的按鈕）不能被捲出畫面或捲到頁首底下；結果那一行就在按鈕下面
for (const vp of [...VPS, SMALL]) {
  await scene('M41', vp, {}, async ({ page, tag }) => {
    await open(page);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    for (let i = 0; i < 80 && (await page.evaluate(() => document.activeElement.id)) !== 'n-locate'; i++) await page.keyboard.press('Tab');
    await page.waitForTimeout(700);
    await page.keyboard.press('Enter');
    await settled(page);
    await page.waitForTimeout(1300);
    const v = await page.evaluate(() => ({ focus: document.activeElement.id, ring: document.activeElement.matches(':focus-visible'), found: document.querySelector('#n-found')?.textContent || '' }));
    ok(`${tag} 用鍵盤按定位：焦點還在按鈕上，按鈕與結果那一行都在視窗裡（沒有被捲走或被頁首蓋住）`, v.focus === 'n-locate' && v.ring && await inViewport(page, '#n-locate') && await inViewport(page, '#n-found') && /找到 \d+ 個通路/.test(v.found), JSON.stringify(v).slice(0, 120));
  });
}
if (MAIN) {
  await scene('M41', VPS[1], {}, async ({ page, tag }) => {
    await open(page);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.click('#n-demo');
    await settled(page, `${MAIN.name}一帶`);
    await page.waitForTimeout(1200);
    const v = await page.evaluate(() => { const m = document.querySelector('#n-map').getBoundingClientRect(); return { found: document.querySelector('#n-found')?.textContent || '', mapVis: Math.round(Math.min(innerHeight, m.bottom) - Math.max(0, m.top)) }; });
    ok(`${tag} 按示範：按鈕下面有結果，地圖被帶進畫面`, v.found.includes(`${MAIN.name}一帶`) && /找到 \d+ 個通路/.test(v.found) && v.mapVis >= 200, `${v.found}｜${v.mapVis}px`);
  });
}

// ===== M42 格子檔下載失敗後，不拿舊格子的店點對新基準點計算（M-F3） =====
{
  const far = MAIN && KAO && !cellsAround(MAIN.lat, MAIN.lng, info.index.cellE5).some((k) => cellsAround(KAO.lat, KAO.lng, info.index.cellE5).includes(k));
  if (far) {
    const expect2k = groupNearby(await pointsAround(KAO.lat, KAO.lng), KAO, 2000).length;
    const expect5k = groupNearby(await pointsAround(KAO.lat, KAO.lng), KAO, 5000).length;
    await both('M42', { allow: /data\/geo\/c\/|Failed to load resource|ERR_FAILED/ }, async ({ page, tag, cells }) => {
      await open(page);
      await page.click('#n-demo');
      await settled(page, `${MAIN.name}一帶`);
      await page.route(CELL_RE, (r) => r.abort());
      await humanSelect(page, '#n-area', KAO.id);
      await page.waitForFunction(() => { const m = document.querySelector('#n-msg'); return m && !m.hidden && m.textContent.includes('載入失敗'); }, null, { timeout: 8000 });
      await page.waitForTimeout(400);
      const f = await snap(page);
      ok(`${tag} 格子檔下載失敗：舊清單收掉，摘要不再寫上一個地區，也不說「沒有門市」`, f.rows.length === 0 && !f.summary.includes(MAIN.name) && f.summary.includes(`${KAO.name}一帶`) && f.summary.includes('沒有載入成功') && !f.summary.includes('沒有本站收錄'), f.summary.slice(0, 60));
      ok(`${tag} 格子檔下載失敗：地圖上沒有留下上一個地區的標記`, f.pins === 0, `${f.pins} 個`);
      await page.unroute(CELL_RE);
      const c0 = cells().length;
      await humanSelect(page, '#n-radius', '2000');
      await page.waitForTimeout(1500);
      const g = await snap(page);
      ok(`${tag} 網路恢復後換範圍：先重新下載格子檔`, cells().length > c0, `${c0}→${cells().length}`);
      ok(`${tag} 網路恢復後換範圍：列出「${KAO.name}」2 公里內實際的 ${expect2k} 個通路，不是「沒有門市」`, g.summary.startsWith(`${KAO.name}一帶 2 公里內`) && (expect2k ? g.summary.includes(`有 ${expect2k} 個通路`) && g.rows.length > 0 && g.msg === '' : g.summary.includes('沒有本站收錄')), g.summary.slice(0, 50));
    });
    await scene('M42', VPS[1], { allow: /data\/geo\/c\/|Failed to load resource|ERR_FAILED/ }, async ({ page, tag, cells }) => {
      await open(page);
      await page.click('#n-demo');
      await settled(page, `${MAIN.name}一帶`);
      await page.route(CELL_RE, (r) => r.abort());
      await humanSelect(page, '#n-area', KAO.id);
      await page.waitForFunction(() => { const m = document.querySelector('#n-msg'); return m && !m.hidden && m.textContent.includes('載入失敗'); }, null, { timeout: 8000 });
      // 網路還沒恢復時換範圍：維持載入失敗，不會變成「沒有門市」
      await humanSelect(page, '#n-radius', '5000');
      await page.waitForTimeout(1200);
      const f = await snap(page);
      ok(`${tag} 網路還沒恢復時換範圍：維持載入失敗的訊息，沒有「擴大到 5 公里」`, f.msg.includes('載入失敗') && !f.summary.includes('沒有本站收錄') && f.rows.length === 0 && f.msgBtn === '再試一次', `${f.summary.slice(0, 40)}｜${f.msgBtn}`);
      await page.unroute(CELL_RE);
      const c0 = cells().length;
      await page.click('#n-msg button');
      await settled(page, `${KAO.name}一帶 5 公里內`);
      const g = await snap(page);
      ok(`${tag} 按「再試一次」：重新下載並列出 5 公里內的 ${expect5k} 個通路`, cells().length > c0 && (expect5k ? g.summary.includes(`有 ${expect5k} 個通路`) && g.rows.length > 0 : true), g.summary.slice(0, 50));
    });
  } else if (!only.length || only.includes('M42')) ok('M42 格子檔下載失敗（這份資料沒有兩個不同方格的地區，略過）', true);
}

// ===== M43 手機上由選單觸發的空結果與失敗：按鈕就在操作的地方（M-F4）；M54 按了之後焦點看得到（M-PA-7） =====
{
  const run = !only.length || only.includes('M43') || only.includes('M54');
  let hollow = null; // 1 公里內沒有門市、5 公里內有的地區
  if (run) {
    const list = DEMO ? info.areas : [...info.areas].reverse().slice(0, 160);
    for (const a of list) { const pts = await pointsAround(a.lat, a.lng); if (!groupNearby(pts, a, 1000).length && groupNearby(pts, a, 5000).length) { hollow = a; break; } }
  }
  const buttonInView = (page, label) => page.evaluate((label) => {
    const head = document.querySelector('.site-header');
    const hb = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
    return [...document.querySelectorAll('#nearby button')].filter((b) => b.textContent.trim() === label && b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return r.top >= hb && r.bottom <= innerHeight; });
  }, label);
  if (hollow) {
    for (const vp of NARROW) {
      await scene('M43', vp, {}, async ({ page, tag, shot }) => {
        await open(page);
        await page.evaluate(() => document.querySelector('#n-area').scrollIntoView({ block: 'start', behavior: 'instant' }));
        await humanSelect(page, '#n-area', hollow.id);
        await page.waitForSelector('#n-msg:not([hidden])');
        await page.waitForTimeout(500);
        const seen = await buttonInView(page, '擴大到 5 公里');
        ok(`${tag} 選了沒有門市的地區（${hollow.name}）：不必捲動就看得到「擴大到 5 公里」`, seen.some(Boolean) && (await page.evaluate(() => document.activeElement.id)) === 'n-area', JSON.stringify(seen));
        await shot('empty-inline');
        await page.locator('#n-summary .n-sum-act').click();
        await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內有'));
        await page.waitForTimeout(700);
        ok(`${tag} 按摘要旁的「擴大到 5 公里」：清單出現，焦點在看得到的地方`, (await snap(page)).rows.length > 0 && await inViewport(page, null), await page.evaluate(() => document.activeElement.id));
      });
      await scene('M54', vp, {}, async ({ page, tag }) => {
        await open(page);
        await humanSelect(page, '#n-area', hollow.id);
        await page.waitForSelector('#n-msg:not([hidden])');
        await page.focus('#n-msg button');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內有'));
        await page.waitForTimeout(900);
        const f = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return { id: document.activeElement.id, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight }; });
        ok(`${tag} 用鍵盤按訊息框的「擴大到 5 公里」：焦點移到清單標題，而且在視窗裡`, f.id === 'n-list-h' && await inViewport(page, null), JSON.stringify(f));
      });
    }
  } else if (run) ok('M43／M54（這份資料找不到 1 公里內沒有、5 公里內有門市的地區，略過）', true);
  if (KAO) {
    for (const vp of NARROW) {
      await scene('M43', vp, { allow: /data\/geo\/c\/|Failed to load resource|ERR_FAILED/ }, async ({ page, tag }) => {
        await open(page);
        await page.evaluate(() => document.querySelector('#n-area').scrollIntoView({ block: 'start', behavior: 'instant' }));
        await page.route(CELL_RE, (r) => r.abort());
        await humanSelect(page, '#n-area', KAO.id);
        await page.waitForSelector('#n-msg:not([hidden])');
        await page.waitForTimeout(500);
        const seen = await buttonInView(page, '再試一次');
        ok(`${tag} 選地區時格子檔下載失敗：不必捲動就看得到「再試一次」`, seen.some(Boolean), JSON.stringify(seen));
        await page.unroute(CELL_RE);
        await page.locator('#n-summary .n-sum-act').click();
        await settled(page, `${KAO.name}一帶`);
        const s = await snap(page);
        ok(`${tag} 按摘要旁的「再試一次」：重新下載，訊息收起，焦點沒有掉回文件開頭`, s.msg === '' && !s.summary.includes('沒有載入成功') && s.focus !== 'BODY', `${s.summary.slice(0, 30)}｜焦點 ${s.focus}`);
      });
    }
  }
}

// ===== M44 底圖載入過之後整個斷線：退回簡圖並提示（M-F5） =====
if (TILE_RE && MAIN) {
  await both('M44', { allow: /Failed to load resource|ERR_FAILED/ }, async ({ page, tag, T, shot }) => {
    await open(page);
    await pickArea(page, MAIN);
    await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
    await page.waitForTimeout(600);
    const z = (await snap(page)).zoom;
    T.mode = 'abort';
    await zoomTo(page, z + 2);
    const fell = await page.waitForFunction(() => document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 9000 }).then(() => true, () => false);
    await page.waitForTimeout(1500);
    const s = await snap(page);
    ok(`${tag} 底圖載入過之後全部載不到：退回簡圖，有說明與「再試一次」`, fell && s.noTiles && s.note.includes('街道底圖載不到') && (await page.locator('#n-map-note button').count()) === 1, s.note.slice(0, 30) || '（沒有說明）');
    ok(`${tag} 底圖中途斷線：播報一次，出處列換回只有店點`, s.says.filter((t) => t.includes('街道底圖載不到')).length === 1 && !s.attr.includes('店點與底圖'), s.says.slice(-2).join(' / '));
    const n = T.n;
    await page.focus('#n-map');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(900);
    ok(`${tag} 退回簡圖後不再送出圖磚請求`, T.n === n, `${n}→${T.n}`);
    await shot('tiles-lost');
    T.mode = 'ok';
    if (fell) {
      await page.click('#n-map-note button');
      await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
      ok(`${tag} 網路恢復後按「再試一次」：底圖回來`, !(await snap(page)).noTiles && T.n > n);
    }
  });
}

// ===== M45 格子檔下載比較久的時候有「正在載入」（M-F6） =====
if (MAIN) {
  await both('M45', {}, async ({ page, tag }) => {
    await open(page);
    await page.route(CELL_RE, async (r) => { await sleep(1600); await r.continue().catch(() => {}); });
    await page.click('#n-demo');
    await page.waitForTimeout(900);
    const mid = await page.evaluate(() => ({ sum: document.querySelector('#n-summary').textContent, busy: document.querySelector('#n-list').getAttribute('aria-busy'), found: document.querySelector('#n-found')?.hidden === false ? document.querySelector('#n-found').textContent : '', rows: document.querySelectorAll('#n-list .n-row').length }));
    ok(`${tag} 下載中：摘要與按鈕下面寫「正在載入…」，清單標成 aria-busy`, mid.sum.includes('正在載入') && mid.busy === 'true' && mid.found.includes('正在載入') && mid.rows === 0, JSON.stringify(mid).slice(0, 120));
    await settled(page, `${MAIN.name}一帶 1 公里內`);
    await page.waitForTimeout(1500);
    const end = await page.evaluate(() => ({ sum: document.querySelector('#n-summary').textContent, busy: document.querySelector('#n-list').getAttribute('aria-busy'), says: window.__n.says.slice() }));
    ok(`${tag} 下載完成：換成結果，aria-busy 拿掉，最後播報的是結果`, !end.sum.includes('正在載入') && end.busy === null && /個通路/.test(end.says[end.says.length - 1] || ''), end.says.join(' / '));
  });
}

// ===== M46 基準點不再是選單選的地區時，選單回到「請選擇地區」（M-F7） =====
if (MAIN) {
  await both('M46', {}, async ({ page, tag }) => {
    await open(page);
    await pickArea(page, MAIN);
    await page.click('#n-locate');
    await settled(page, '你附近');
    const a = await page.evaluate(() => ({ v: document.querySelector('#n-area').value, last: document.querySelector('#n-last').hidden ? '' : document.querySelector('#n-last').textContent }));
    ok(`${tag} 選地區後改用定位：選單回到「請選擇地區」，「上次選的」還在`, a.v === '' && a.last.includes(MAIN.name), JSON.stringify(a));
    await pickArea(page, MAIN);
    const b = await snap(page);
    ok(`${tag} 再選一次同一個地區：有反應，回到那個地區`, b.summary.startsWith(`${MAIN.name}一帶`) && (await page.evaluate(() => document.querySelector('#n-area').value)) === MAIN.id, b.summary.slice(0, 30));
    await dragMap(page, 150, 130);
    if (await page.locator('#n-search-here').isVisible()) {
      await page.click('#n-search-here');
      await settled(page, '地圖中心');
      ok(`${tag} 按「搜尋這個區域」之後：選單回到「請選擇地區」`, (await page.evaluate(() => document.querySelector('#n-area').value)) === '');
    }
  });
}

// ===== M47 連續操作時不唸出過時的結果（M-F8） =====
if (MAIN) {
  await both('M47', {}, async ({ page, tag }) => {
    await open(page);
    await page.click('#n-demo');
    await settled(page, `${MAIN.name}一帶`);
    await page.waitForTimeout(2800);
    const n0 = (await snap(page)).says.length;
    await page.focus('#n-radius');
    await page.keyboard.press('Shift');
    for (const r of ['500', '2000', '5000']) await page.selectOption('#n-radius', r);
    await page.waitForTimeout(4200);
    const s = await snap(page);
    const fresh = s.says.slice(n0);
    ok(`${tag} 連續換三次範圍：最後唸的是畫面上的 5 公里，中間過時的 2 公里沒有唸`, s.summary.includes('5 公里內') && fresh.length >= 1 && fresh.length <= 2 && fresh[fresh.length - 1].includes('5 公里內') && !fresh.some((t) => t.includes('2 公里內')), fresh.join(' / '));
  });
}

// ===== M48 展開後的門市清單：精簡、列得完、標出地圖上選的那一間；標記有讀得出來的名稱（M-F9、M-F12、M-PA-1） =====
for (const vp of [...VPS, SMALL]) {
  await scene('M48', vp, {}, async ({ page, tag, mobile, shot }) => {
    await open(page);
    await locate(page);
    if (TILE_RE) await page.click('#n-tiles-no');
    const names = await pinState(page);
    ok(`${tag} 每個標記都有讀得出來的名稱（通路、門市名與距離），不只是縮寫`, names.n > 0 && names.pins.every((p) => p.role === 'img' && p.name === p.title && p.name.length > p.text.length && /公[尺里]$/.test(p.name)), JSON.stringify(names.pins.slice(0, 2).map((p) => [p.text, p.name])));
    const bub = await page.evaluate(() => { const b = document.querySelector('#n-map .n-bubble-in'); return b ? [b.getAttribute('role'), b.getAttribute('aria-label')] : null; });
    if (bub) ok(`${tag} 總覽泡泡的數字有名稱`, bub[0] === 'img' && /這一帶收錄 \d+ 間門市/.test(bub[1] || ''), JSON.stringify(bub));
    if (await page.locator('#n-more').isVisible()) await page.click('#n-more');
    const many = async () => (await snap(page)).rows.map((r, i) => ({ i, n: Number((r.meta.match(/範圍內 (\d+) 間/) || [])[1] || 0) })).find((r) => r.n > 5);
    let big = await many();
    if (!big) { await humanSelect(page, '#n-radius', '5000'); await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內')); if (await page.locator('#n-more').isVisible()) await page.click('#n-more'); big = await many(); }
    if (!big) { ok(`${tag} 門市清單（這份資料沒有超過 5 間門市的通路，略過）`, true); return; }
    const row = page.locator('#n-list .n-row').nth(big.i);
    await row.locator('.n-row-btn').click();
    await row.locator('.n-stores li').first().waitFor();
    const read = () => row.evaluate((li) => {
      const items = [...li.querySelectorAll('.n-stores li')];
      const hs = (list) => Math.max(0, ...list.map((x) => Math.round(x.getBoundingClientRect().height)));
      return { n: items.length, h: hs(items.filter((x) => !x.classList.contains('is-cur'))), hCur: hs(items.filter((x) => x.classList.contains('is-cur'))), texts: items.map((x) => x.querySelector('.n-store').textContent), names: items.map((x) => x.querySelector('.n-store-name').textContent), more: li.querySelector('.n-stores-more')?.textContent || '', old: /另有 \d+ 間/.test(li.querySelector('.n-detail').textContent), focusLi: document.activeElement.tagName === 'LI' && !!document.activeElement.closest('.n-stores') };
    });
    const a = await read();
    ok(`${tag} 展開後先列最近的 5 間，其餘有「再顯示」按鈕（不是只寫另有幾間）`, a.n === 5 && /再顯示 \d+ 間|顯示其餘 \d+ 間門市/.test(a.more) && !a.old, `${a.n} 間｜${a.more}`);
    // 一間門市兩行：名稱與距離一行、動作一行（44px 的按鈕）。320px 寬放不下按鈕和連結並排，動作會折成兩行；選取的那一間多一行「地圖上選取的門市」
    const cap = vp.width <= 320 ? 125 : 80;
    ok(`${tag} 每間門市一小塊（不超過 ${cap}px；選取的那一間多一行標籤，不超過 ${cap + 25}px）`, a.h > 0 && a.h <= cap && a.hCur <= cap + 25, `一般 ${a.h}px，選取的 ${a.hCur}px`);
    await row.locator('.n-stores').evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
    ok(`${tag} 沒有分店名的門市用方位與距離當名稱，同一列的門市彼此分得出來`, new Set(a.texts).size === a.texts.length && a.names.every((t) => t !== '未命名門市' && t.length > 0), a.names.slice(0, 3).join('｜'));
    await shot('stores');
    let last = a;
    for (let i = 0; i < 40 && last.more; i++) { await row.locator('.n-stores-more').click(); const now = await read(); if (i === 0) ok(`${tag} 按「再顯示」：多列出門市，焦點移到第一間新列出的`, now.n > a.n && now.focusLi, `${a.n}→${now.n}`); last = now; }
    ok(`${tag} 一直按到底：範圍內的 ${big.n} 間全部列得出來`, last.n === big.n && !last.more, `${last.n}/${big.n}`);
    // 點一個標記：門市清單裡標出是哪一間（挑離基準點最遠、點得到的那個，通常不在前 5 間裡）
    await row.locator('.n-row-btn').click();
    const st = await pinState(page);
    const dist = (t) => { const m = t.match(/，([\d.,]+) 公(尺|里)$/); return m ? Number(m[1].replace(/,/g, '')) * (m[2] === '里' ? 1000 : 1) : 0; };
    const pin = st.pins.filter((p) => p.inMap && p.hit).sort((x, y) => dist(y.title) - dist(x.title))[0];
    if (!pin) { ok(`${tag} 找得到可點的標記`, false); return; }
    await page.mouse.click(pin.x, pin.y);
    await page.waitForSelector('#n-list .n-row[aria-current="true"] .n-stores li[aria-current="true"]', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1500); // 捲到那一間是平滑捲動
    const cur = await page.evaluate(() => {
      const items = [...document.querySelectorAll('#n-list .n-stores li[aria-current="true"]')];
      const li = items[0];
      const r = li ? li.getBoundingClientRect() : null;
      const card = document.querySelector('#n-pick');
      const cr = card && !card.hidden && card.getClientRects().length ? card.querySelector('.n-pick-name').getBoundingClientRect() : null;
      const head = document.querySelector('.site-header').getBoundingClientRect().bottom;
      return { n: items.length, text: li ? li.textContent : '', inView: !!r && r.bottom > 0 && r.top < innerHeight, cls: li ? li.className : '', row: li ? li.closest('.n-row').querySelector('.n-name').textContent : '', card: cr ? card.querySelector('.n-pick-name').textContent : '', cardIn: !!cr && cr.top >= head - 1 && cr.bottom <= innerHeight + 1 };
    });
    const branch = pin.title.replace(/，[^，]*$/, '').replace(cur.row, '').trim();
    await page.waitForFunction((needle) => window.__n.says.some((t) => t.includes(needle)), '已在清單標出', { timeout: 8000 }).catch(() => {});
    const saysAfter = (await snap(page)).says;
    const picked = saysAfter.filter((t) => t.startsWith('已在清單標出'));
    ok(`${tag} 點標記：播報一次「已在清單標出…」，講的是那一間（通路名稱與分店）`, picked.length === 1 && picked[0].includes(cur.row) && (branch ? picked[0].includes(branch) : true) && [...picked[0]].length <= 80, saysAfter.slice(-2).join(' / '));
    // 第二輪查核（J-1）之後：單欄版面不把頁面捲到清單裡的那一間（地圖會不見），在可視範圍內的改成地圖下方的小卡（寫出通路與分店）；
    // 門市清單裡照樣列出並標出那一間。兩欄版面照舊：清單裡的那一間要在可視範圍內
    const seen = vp.width < 768 ? cur.cardIn && cur.card.includes(cur.row) && (branch ? cur.card.includes(branch) : true) : cur.inView;
    ok(`${tag} 點標記（${pin.title}）：門市清單裡列出並標出那一間，有文字標示；${vp.width < 768 ? '地圖下方的小卡寫出那一間、在可視範圍內' : '在可視範圍內'}`, cur.n === 1 && cur.text.includes('地圖上選取的門市') && seen && pin.title.startsWith(cur.row) && (branch ? cur.text.includes(branch) : true), cur.n ? `${cur.n} 間標示；在可視範圍：${vp.width < 768 ? cur.cardIn : cur.inView}；列：${cur.row}；${cur.text.slice(0, 40)}｜小卡：${cur.card.slice(0, 40)}` : '（沒有標出）');
  });
}
// 清單是完整的：把每一列、每一個「再顯示」都展開之後，列出的門市數等於摘要寫的門市數
await scene('M48', VPS[0], {}, async ({ page, tag }) => {
  await open(page);
  await locate(page);
  if (TILE_RE) await page.click('#n-tiles-no');
  if (await page.locator('#n-more').isVisible()) await page.click('#n-more');
  const total = Number(((await page.textContent('#n-summary')).match(/、(\d+) 間門市/) || [])[1] || 0);
  const rows = await page.locator('#n-list .n-row').count();
  for (let i = 0; i < rows; i++) {
    const row = page.locator('#n-list .n-row').nth(i);
    await row.locator('.n-row-btn').click();
    for (let k = 0; k < 60 && await row.locator('.n-stores-more').count(); k++) await row.locator('.n-stores-more').click();
  }
  const listed = await page.locator('#n-list .n-stores li').count();
  ok(`${tag} 全部展開後，清單列出的門市數等於摘要的 ${total} 間（地圖上的每一間清單裡都有）`, total > 0 && listed === total, `${listed}/${total}`);
});

// ===== M49 先示範、再定位：回答底圖詢問之前，沒有任何圖磚網址被指定給 <img>（M-PA-2） =====
if (TILE_RE && MAIN) {
  await both('M49', { geo: KAO_GEO }, async ({ ctx, page, tag, T }) => {
    await ctx.addInitScript(() => {
      const log = window.__img = [];
      const d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
      Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, enumerable: d.enumerable, get() { return d.get.call(this); }, set(v) { log.push(String(v)); d.set.call(this, v); } });
      const sa = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (k, v) { if (this instanceof HTMLImageElement && String(k).toLowerCase() === 'src') log.push(String(v)); return sa.call(this, k, v); };
    });
    await open(page);
    await page.click('#n-demo');
    await settled(page, `${MAIN.name}一帶`);
    await page.waitForFunction(() => !document.querySelector('#n-map').classList.contains('no-tiles'), null, { timeout: 8000 });
    await page.waitForTimeout(600);
    const host = TILE_HOST;
    const before = await page.evaluate((h) => window.__img.filter((u) => u.includes(h)).length, host);
    const n0 = T.n;
    await page.click('#n-locate');
    await settled(page, '你附近');
    await page.waitForTimeout(2500);
    const after = await page.evaluate((h) => window.__img.filter((u) => u.includes(h)), host);
    const s = await snap(page);
    ok(`${tag} 示範時底圖有載入（對照）`, before > 0 && n0 > 0, `指定 ${before} 次、請求 ${n0} 次`);
    ok(`${tag} 先示範再定位、還沒回答：沒有任何圖磚網址被指定給 <img>，也沒有圖磚請求`, after.length === before && T.n === n0 && s.ask && s.noTiles, `多指定 ${after.length - before} 次（例：${after[before] || '無'}）、請求 ${n0}→${T.n}`);
  });
}

// ===== M50 兩欄版面、矮視窗：詢問列出現時黏住的地圖區不會比視窗高（M-PA-3） =====
if (TILE_RE) {
  for (const vp of [{ name: 'short-1366x650', width: 1366, height: 650 }, { name: 'short-960x540', width: 960, height: 540 }]) {
    await scene('M50', vp, {}, async ({ page, tag, shot }) => {
      await open(page);
      await locate(page);
      await page.waitForTimeout(900);
      const read = () => page.evaluate(() => {
        const w = document.querySelector('.n-mapwrap');
        const r = w.getBoundingClientRect();
        const a = document.querySelector('#n-map .leaflet-control-attribution').getBoundingClientRect();
        return { pos: getComputedStyle(w).position, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, attrVis: Math.round(Math.min(innerHeight, a.bottom) - Math.max(0, a.top)), ask: !document.querySelector('#n-tiles-ask').hidden };
      });
      await page.evaluate(() => { const l = document.querySelectorAll('#n-list .n-row'); (l[2] || l[l.length - 1] || document.querySelector('#n-list-h')).scrollIntoView({ block: 'start', behavior: 'instant' }); });
      await page.waitForTimeout(300);
      const a = await read();
      ok(`${tag} 詢問列出現時：地圖區不會黏成比視窗還高的一塊`, a.ask && (a.pos !== 'sticky' || a.bottom <= a.vh), JSON.stringify(a));
      await page.locator('#n-map .leaflet-control-attribution a').last().focus(); // 示範資料的出處列只有 Leaflet 的連結
      await page.waitForTimeout(500);
      ok(`${tag} 詢問列出現時：鍵盤焦點移到出處列的連結，看得到`, await inViewport(page, null), JSON.stringify(await read()));
      await shot('short-ask');
      await page.click('#n-tiles-no');
      await page.evaluate(() => { const l = document.querySelectorAll('#n-list .n-row'); (l[2] || l[l.length - 1] || document.querySelector('#n-list-h')).scrollIntoView({ block: 'start', behavior: 'instant' }); });
      await page.waitForTimeout(300);
      const b = await read();
      ok(`${tag} 回答之後：地圖區恢復黏住，整塊在視窗裡`, !b.ask && b.pos === 'sticky' && b.bottom <= b.vh && b.attrVis > 0, JSON.stringify(b));
    });
  }
}

// ===== M51 地圖程式比定位結果晚載完：詢問列出現時照樣播報（M-PA-4） =====
if (TILE_RE) {
  await both('M51', {}, async ({ page, tag }) => {
    await page.route(/\/leaflet\.js/, async (r) => { await sleep(2500); await r.continue().catch(() => {}); });
    await page.goto(HOME, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('#n-area option').length > 1, null, { timeout: 15000 });
    const early = await page.evaluate(() => document.querySelector('#n-map').classList.contains('leaflet-container'));
    await page.click('#n-locate');
    await settled(page);
    await page.waitForSelector('#n-map.leaflet-container', { timeout: 15000 });
    await page.waitForTimeout(4000);
    const s = await snap(page);
    ok(`${tag} 地圖程式晚載完：詢問列出現，而且播報了一次「要不要載入街道底圖」`, !early && s.ask && s.says.filter((t) => t.includes('要不要載入街道底圖')).length === 1, s.says.join(' / '));
  });
}

// ===== M52 深色模式：地圖出處列的連結對比至少 4.5（M-PA-5） =====
await both('M52', { colorScheme: 'dark' }, async ({ page, tag }) => {
  await open(page);
  const v = await page.evaluate((src) => {
    const contrast = (0, eval)(src);
    const el = document.querySelector('#n-map .leaflet-control-attribution');
    const bg = getComputedStyle(el).backgroundColor;
    const parts = bg.match(/[\d.]+/g) || [];
    return { bg, opaque: parts.length === 3 || Number(parts[3]) === 1, link: [...el.querySelectorAll('a')].map((a) => Math.round(contrast(getComputedStyle(a).color, bg) * 100) / 100), text: Math.round(contrast(getComputedStyle(el).color, bg) * 100) / 100 };
  }, CONTRAST);
  ok(`${tag} 深色模式：出處列是不透明的底，連結與文字的對比至少 4.5`, v.opaque && v.link.length >= (DEMO ? 1 : 2) && v.link.every((c) => c >= 4.5) && v.text >= 4.5, JSON.stringify(v));
});

// ===== M53 減少動態：用方向鍵移動地圖一步到位（M-PA-6） =====
await both('M53', { reducedMotion: true }, async ({ page, tag }) => {
  await open(page);
  await page.evaluate(() => { window.__showMap(); });
  await page.focus('#n-map');
  const watch = page.evaluate(() => new Promise((res) => {
    const pane = document.querySelector('#n-map .leaflet-map-pane');
    const seen = new Set();
    const t0 = performance.now();
    const tick = () => { seen.add(pane.style.transform); if (performance.now() - t0 < 700) requestAnimationFrame(tick); else res(seen.size); };
    tick();
  }));
  await page.waitForTimeout(80);
  await page.keyboard.press('ArrowDown');
  const n = await watch;
  ok(`${tag} 減少動態：按一次方向鍵，地圖只有移動前後兩個位置（沒有滑動過場）`, n === 2, `${n} 個位置`);
});

// ===== M55 小螢幕的總覽圖：數字最大的泡泡看得到（M-F10） =====
for (const vp of [SMALL, { name: 'phone-375', width: 375, height: 667 }, VPS[1]]) {
  await scene('M55', vp, {}, async ({ page, tag, shot }) => {
    await open(page);
    await page.waitForTimeout(600);
    const read = () => page.evaluate(() => {
      window.__showMap();
      const map = document.querySelector('#n-map');
      const mr = map.getBoundingClientRect();
      const list = [...map.querySelectorAll('.n-bubble')].map((b) => {
        const r = b.querySelector('.n-bubble-in').getBoundingClientRect();
        const inside = r.left >= mr.left && r.right <= mr.right && r.top >= mr.top && r.bottom <= mr.bottom;
        const top = inside ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
        return { n: Number(b.textContent), ok: inside && !!top && b.contains(top) };
      }).sort((x, y) => y.n - x.n);
      const total = list.reduce((s, b) => s + b.n, 0);
      return { zoom: Number(map.dataset.zoom), count: list.length, top3: list.slice(0, 3), share: total ? list.filter((b) => b.ok).reduce((s, b) => s + b.n, 0) / total : 0, out: !map.querySelector('.leaflet-control-zoom-out').classList.contains('leaflet-disabled'), labels: map.querySelectorAll('.n-place').length };
    });
    const a = await read();
    ok(`${tag} 進站的總覽：數字最大的三個泡泡整顆看得到、沒有被控制項蓋住`, a.top3.length > 0 && a.top3.every((b) => b.ok), JSON.stringify(a.top3));
    ok(`${tag} 進站的總覽：看得到的泡泡涵蓋八成以上的門市；放不下整個本島時可以再縮小一級`, a.share >= 0.8 && (a.share >= 0.95 || a.out), `涵蓋 ${Math.round(a.share * 100)}%，縮放 ${a.zoom}，可縮小：${a.out}`);
    console.log(`INFO  ${tag} 總覽：縮放 ${a.zoom}，${a.count} 個泡泡，整顆看得到的涵蓋 ${Math.round(a.share * 1000) / 10}% 的門市，地名 ${a.labels} 個`);
    await shot('overview');
    if (a.share < 0.95 && a.out) {
      await page.click('#n-map .leaflet-control-zoom-out');
      await page.waitForFunction((z) => Number(document.querySelector('#n-map').dataset.zoom) < z, a.zoom, { timeout: 5000 });
      await page.waitForTimeout(500);
      const b = await read();
      const boxes = await page.evaluate(() => [...document.querySelectorAll('#n-map .n-bubble')].map((x) => { const r = x.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
      let hit = 0;
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (boxes[i][0] < boxes[j][2] && boxes[j][0] < boxes[i][2] && boxes[i][1] < boxes[j][3] && boxes[j][1] < boxes[i][3]) hit++;
      ok(`${tag} 縮小一級：泡泡合併成更大的格子、互不重疊，看得到的門市變多`, b.zoom === a.zoom - 1 && hit === 0 && b.share > a.share, `涵蓋 ${Math.round(b.share * 100)}%，${b.count} 個泡泡，${hit} 組重疊`);
      await shot('overview-out');
    }
  });
}

// ===== M56 觸控裝置：單指在地圖上滑動是捲頁面，兩指才移動地圖（M-F11） =====
await scene('M56', VPS[1], { touch: true }, async ({ ctx, page, tag }) => {
  await open(page);
  await locate(page);
  if (TILE_RE) await page.tap('#n-tiles-no');
  await page.waitForTimeout(1200);
  const cdp = await ctx.newCDPSession(page);
  const where = () => page.evaluate(() => {
    const m = document.querySelector('#n-map').getBoundingClientRect();
    const d = document.querySelector('#n-map .n-anchor-dot').getBoundingClientRect();
    return { y: Math.round(scrollY), x0: m.left + m.width / 2, y0: m.top + m.height / 2, dotX: Math.round(d.left - m.left), dotY: Math.round(d.top - m.top), ta: getComputedStyle(document.querySelector('#n-map')).touchAction, search: !document.querySelector('#n-search-here').hidden, hint: document.querySelector('#n-map').classList.contains('n-two-finger') };
  });
  await page.evaluate(() => { const m = document.querySelector('#n-map'); window.scrollTo({ top: m.getBoundingClientRect().top + scrollY - (innerHeight - m.offsetHeight) / 2, behavior: 'instant' }); });
  await page.waitForTimeout(300);
  const a = await where();
  const swipe = async (points, dy) => {
    const at = (k) => points.map(([x, y], id) => ({ x, y: y + (dy * k) / 10, id }));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    for (let k = 1; k <= 10; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(k) }); await page.waitForTimeout(25); }
    const mid = await where().catch(() => null);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(700);
    return mid;
  };
  const mid = await swipe([[a.x0, a.y0 + 60]], -200);
  const b = await where();
  ok(`${tag} 單指在地圖上往上滑：頁面跟著捲動，地圖沒有被拖走，也沒有跳出「搜尋這個區域」`, b.y - a.y >= 100 && b.dotX === a.dotX && Math.abs(b.dotY - a.dotY) <= 1 && !b.search, `捲動 ${a.y}→${b.y}，基準點 (${a.dotX},${a.dotY})→(${b.dotX},${b.dotY})，touch-action ${a.ta}`);
  ok(`${tag} 單指滑過地圖時提示「用兩指移動地圖」`, !!mid && mid.hint, JSON.stringify(mid));
  await page.evaluate(() => { const m = document.querySelector('#n-map'); window.scrollTo({ top: m.getBoundingClientRect().top + scrollY - (innerHeight - m.offsetHeight) / 2, behavior: 'instant' }); });
  await page.waitForTimeout(1800);
  const c = await where();
  await swipe([[c.x0 - 40, c.y0 + 40], [c.x0 + 40, c.y0 + 40]], -90);
  const d = await where();
  ok(`${tag} 兩指一起滑：移動的是地圖，頁面不捲`, Math.abs(d.y - c.y) <= 2 && Math.abs(d.dotY - c.dotY) >= 40, `捲動 ${c.y}→${d.y}，基準點 y ${c.dotY}→${d.dotY}`);
  const p = await hitPoint(page, '.n-pin');
  if (p) {
    await page.touchscreen.tap(p.x, p.y);
    const picked = await page.waitForSelector('#n-list .n-row[aria-current="true"]', { timeout: 4000 }).then(() => true, () => false);
    ok(`${tag} 用手指點標記照樣有反應`, picked, p.title);
  }
});

// ===== M57 簡圖右上角的地名不和「北」的標示疊在一起（M-F14） =====
if (MAIN) {
  await both('M57', {}, async ({ page, tag, shot }) => {
    await open(page);
    if (TILE_RE) await page.click('#n-tiles');
    await pickArea(page, MAIN);
    await page.evaluate(() => { window.__showMap(); });
    await page.waitForTimeout(500);
    const v = await page.evaluate(() => {
      const map = document.querySelector('#n-map');
      const m = map.getBoundingClientRect();
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const north = [m.right - 3.6 * rem, m.top, m.right, m.top + 1.8 * rem];
      const ctl = [...map.querySelectorAll('.leaflet-control')].map((c) => { const r = c.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
      const labels = [...map.querySelectorAll('.n-place > span')].map((s) => { const r = s.getBoundingClientRect(); return { t: s.textContent, b: [r.left, r.top, r.right, r.bottom] }; });
      const cut = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
      return { simple: map.classList.contains('no-tiles'), n: labels.length, north: labels.filter((l) => cut(l.b, north)).map((l) => l.t), ctl: labels.filter((l) => ctl.some((c) => cut(l.b, c))).map((l) => l.t) };
    });
    ok(`${tag} 簡圖：沒有地名和右上角的「北」或地圖的控制項疊在一起`, v.simple && v.north.length === 0 && v.ctl.length === 0, `${v.n} 個地名；疊到「北」：${v.north.join('、') || '無'}；疊到控制項：${v.ctl.join('、') || '無'}`);
    await shot('simple-labels');
  });
}

// ===================================================================================================
// 第二輪查核（旅程、資安、隱私與誠實、回歸與效能）後補的情境。每一項後面括號裡是查核發現的編號
// ===================================================================================================
const LAND = { name: 'landscape', width: 844, height: 390 };
/** 地圖在視窗裡看得到幾 px 高（扣掉黏頂頁首）。 */
const mapVisible = (page) => page.evaluate(() => {
  const head = document.querySelector('.site-header');
  const hb = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
  const m = document.querySelector('#n-map').getBoundingClientRect();
  return Math.max(0, Math.round(Math.min(innerHeight, m.bottom) - Math.max(hb, m.top)));
});
/** 等頁面的平滑捲動停下來（連續 250 毫秒沒有再動；最多等 5 秒）。 */
const scrollSettled = (page) => page.evaluate(() => new Promise((done) => {
  let last = scrollY, still = 0, total = 0;
  const t = setInterval(() => { total += 50; if (scrollY === last) still += 50; else { still = 0; last = scrollY; } if (still >= 250 || total >= 5000) { clearInterval(t); done(); } }, 50);
}));
const pickCard = (page) => page.evaluate(() => {
  const el = document.querySelector('#n-pick');
  if (!el || el.hidden || !el.getClientRects().length) return null;
  const head = document.querySelector('.site-header');
  const hb = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
  const inV = (x) => { const r = x.getBoundingClientRect(); return r.top >= hb - 1 && r.bottom <= innerHeight + 1; };
  const m = document.querySelector('#n-map').getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return {
    k: el.querySelector('.n-pick-k').textContent, name: el.querySelector('.n-pick-name strong').textContent, where: el.querySelector('.n-pick-name .muted').textContent,
    promo: el.querySelector('.n-promo')?.textContent || '', hasOnly: !!el.querySelector('.n-pick-only'),
    best: el.querySelector('.n-best').textContent.replace(/\s+/g, ' ').trim(), label: el.getAttribute('aria-label'), role: el.getAttribute('role'),
    nameIn: inV(el.querySelector('.n-pick-name')), bestIn: inV(el.querySelector('.n-best')), firstIn: inV(el.querySelector('.n-best .answer-row') || el.querySelector('.n-best .n-sum')), actIn: inV(el.querySelector('.n-pick-row')),
    belowMap: r.top >= m.bottom - 1, gap: Math.round(r.top - m.bottom), h: Math.round(r.height),
    btns: [...el.querySelectorAll('button')].map((b) => ({ t: b.textContent, h: Math.round(b.getBoundingClientRect().height), desc: b.getAttribute('aria-describedby') || '' })),
  };
});

// ===== M58 點標記之後看得出選到誰：手機留在地圖、地圖下方的小卡寫出通路與門市；兩欄版面展開的列標題黏在上緣（J-1） =====
for (const vp of [...VPS, SMALL]) {
  await scene('M58', vp, {}, async ({ page, tag, mobile, shot }) => {
    await open(page);
    await locate(page);
    if (TILE_RE) await page.click('#n-tiles-no');
    await page.waitForTimeout(500);
    const rows0 = (await snap(page)).rows;
    const st = await pinState(page);
    const can = st.pins.filter((p) => p.inMap && p.hit);
    // 挑一個不是「最近的通路」的標記：選到誰要靠畫面說明，不能剛好就是清單第一列
    const pin = can.find((p) => !p.title.startsWith(rows0[0].name)) || can[0];
    if (!pin) { ok(`${tag} 找得到可點的標記`, false); return; }
    const y0 = await page.evaluate(() => scrollY);
    await page.mouse.click(pin.x, pin.y);
    await page.waitForSelector('#n-list .n-row[aria-current="true"]');
    await page.waitForTimeout(900);
    const row = await page.evaluate(() => {
      const li = document.querySelector('#n-list .n-row[aria-current="true"]');
      const h = li.querySelector('h4');
      const hr = h.getBoundingClientRect();
      const head = document.querySelector('.site-header').getBoundingClientRect().bottom;
      const cur = li.querySelector('.n-stores li[aria-current="true"]');
      const cr = cur ? cur.getBoundingClientRect() : null;
      const toggle = document.querySelector('#n-only-row');
      return { promo: li.querySelector('.n-promo')?.textContent || '', anyPromo: !!toggle && toggle.getClientRects().length > 0, ch: li.dataset.ch, name: li.querySelector('.n-name').textContent, open: li.querySelector('.n-row-btn').getAttribute('aria-expanded') === 'true', isOpen: li.classList.contains('is-open'), pos: getComputedStyle(h).position, hTop: Math.round(hr.top), hBottom: Math.round(hr.bottom), head: Math.round(head), hIn: hr.top >= head - 2 && hr.bottom <= innerHeight, curIn: !!cr && cr.top >= head && cr.bottom <= innerHeight, y: scrollY, rootCls: document.documentElement.classList.contains('n-row-open') };
    });
    const card = await pickCard(page);
    // 要不要有「只看有活動的」那一顆，由清單的內容決定，不看小卡自己
    const wantOnly = !/^活動 \d/.test(row.promo) && row.anyPromo;
    const vis = await mapVisible(page);
    const dist = pin.title.replace(/^.*，/, '');
    if (mobile) {
      console.log(`INFO  ${tag} 點標記之後：頁面捲動 ${Math.round(row.y - y0)}px，地圖還看得到 ${vis}px，小卡高 ${card ? card.h : 0}px（在地圖下方 ${card ? card.gap : '—'}px）`);
      ok(`${tag} 點標記（${pin.title}）：頁面留在地圖，沒有跳到清單（捲動不超過小卡的高度，地圖還看得到至少 ${vp.height >= 800 ? 300 : 150}px）`, !!card && Math.abs(row.y - y0) <= card.h + 16 && vis >= (vp.height >= 800 ? 300 : 150), `捲動 ${row.y - y0}px，地圖 ${vis}px`);
      ok(`${tag} 地圖下方的小卡寫出「地圖上選取的門市」、通路名稱、距離方位與回饋摘要，名稱與摘要在可視範圍內`, !!card && card.k === '地圖上選取的門市' && card.label === '地圖上選取的門市' && card.role === 'group' && pin.title.startsWith(card.name) && card.name === row.name && card.where.includes(dist) && /估算|沒有/.test(card.best) && card.belowMap && card.nameIn && card.bestIn, JSON.stringify(card));
      ok(`${tag} 小卡的按鈕至少 44px 高，「看排行與門市」用 aria-describedby 帶到通路名稱；選到的這一家沒有活動、範圍裡別家有時才多一顆「只看有活動的」`, !!card && card.btns.length === (wantOnly ? 3 : 2) && card.btns.every((b) => b.h >= 44) && card.btns.at(-2).t === '看排行與門市' && card.btns.at(-2).desc === 'n-pick-name' && /^看清單（\d+ 個通路）$/.test(card.btns.at(-1).t) && (!wantOnly || /^只看有活動的 \d+ 家，最近的是/.test(card.btns[0].t)), JSON.stringify([wantOnly, card?.btns]));
      ok(`${tag} 小卡的活動那兩行和清單同一列的一字不差（沒有活動的都沒有）`, !!card && card.promo === row.promo, JSON.stringify([card?.promo, row.promo]));
      ok(`${tag} 清單裡對應的列照樣展開並標成 aria-current（鍵盤與螢幕閱讀器走清單）`, row.open && row.isOpen && row.rootCls, JSON.stringify(row));
      await shot('picked');
      await page.click('#n-pick .n-pick-row');
      await page.waitForTimeout(200);
      await scrollSettled(page); // 清單很長時（真實資料）平滑捲動要一秒以上
      const after = await page.evaluate(() => {
        const li = document.querySelector('#n-list .n-row[aria-current="true"]');
        const hr = li.querySelector('h4').getBoundingClientRect();
        const head = document.querySelector('.site-header').getBoundingClientRect().bottom;
        return { focus: document.activeElement === li.querySelector('.n-row-btn'), top: Math.round(hr.top - head), bottom: Math.round(hr.bottom), ih: innerHeight, cur: li.querySelectorAll('.n-stores li[aria-current="true"]').length, curText: li.querySelector('.n-stores li[aria-current="true"]')?.textContent || '' };
      });
      ok(`${tag} 按「看排行與門市」：那一列的標題捲到頁首正下方、焦點在那一列的按鈕，門市清單裡標出選取的那一間`, after.focus && after.top >= -2 && after.top <= 40 && after.cur === 1 && after.curText.includes('地圖上選取的門市'), JSON.stringify(after));
      await page.evaluate(() => { window.__showMap(); });
      await page.waitForTimeout(300);
      await page.click('#n-pick .n-pick-list');
      await page.waitForTimeout(200);
      await scrollSettled(page);
      const lh = await page.evaluate(() => ({ focus: document.activeElement?.id, top: Math.round(document.querySelector('#n-list-h').getBoundingClientRect().top), ih: innerHeight }));
      ok(`${tag} 按「看清單」：焦點移到清單標題，標題在可視範圍內`, lh.focus === 'n-list-h' && lh.top >= 0 && lh.top < lh.ih, JSON.stringify(lh));
    } else {
      ok(`${tag} 兩欄版面沒有小卡（清單就在地圖旁邊）`, card === null, JSON.stringify(card));
      ok(`${tag} 點標記（${pin.title}）：清單裡那一間捲到看得到的地方，展開的列標題黏在頁首下緣、仍然看得到是哪個通路`, row.open && row.isOpen && row.pos === 'sticky' && row.hIn && row.curIn && pin.title.startsWith(row.name) && row.hTop <= row.head + 4, JSON.stringify(row));
      await shot('picked');
    }
  });
}

// ===== M59 定位之後第一屏就有答案：地圖下方的小卡寫出最近的通路與回饋摘要；摘要的次要說明排到清單後面（J-2） =====
for (const vp of [...VPS, SMALL]) {
  await scene('M59', vp, {}, async ({ page, tag, mobile, shot }) => {
    await open(page);
    await locate(page);
    await page.waitForTimeout(700);
    const s = await snap(page);
    const card = await pickCard(page);
    const lay = await page.evaluate(() => {
      const q = (x) => document.querySelector(x);
      const lead = q('#n-summary .n-sum-lead');
      const rest = q('#n-summary .n-sum-rest');
      const list = q('#n-list');
      const first = q('#n-list .n-row');
      const lr = lead.getBoundingClientRect();
      const rr = rest.getBoundingClientRect();
      const fr = first.getBoundingClientRect();
      const ls = list.getBoundingClientRect();
      const tail = q('#n-tail')?.getBoundingClientRect();
      return { lead: lead.textContent, rest: rest.textContent, leadH: Math.round(lr.height), sumToRow: Math.round(fr.top - lr.top), restAfterList: rr.top >= ls.bottom - 1, restBeforeList: rr.bottom <= ls.top + 1, restBeforeTail: !tail || !tail.height || rr.bottom <= tail.top + 1, firstBest: first.querySelector('.n-best').textContent.replace(/\s+/g, ' ').trim(), y: scrollY };
    });
    ok(`${tag} 摘要先講結果（幾個通路、幾間門市、個別門市不一定適用），資料範圍的說明另外一段`, /^.{0,12}1 公里內有 \d+ 個通路、\d+ 間門市。/.test(lay.lead) && lay.lead.includes('個別門市不一定適用') && !lay.lead.includes('回饋率依本站收錄的') && lay.rest.includes('回饋率依本站收錄的') && s.summary.includes('回饋率依本站收錄的'), lay.lead.slice(0, 60));
    if (mobile) {
      console.log(`INFO  ${tag} 定位後：摘要的第一段高 ${lay.leadH}px，從摘要到清單第一列 ${lay.sumToRow}px；小卡高 ${card ? card.h : 0}px`);
      ok(`${tag} 手機：次要說明排在清單後面、「顯示其餘」之前，摘要到第一列不超過 ${vp.width <= 320 ? 260 : 200}px`, lay.restAfterList && lay.restBeforeTail && lay.sumToRow <= (vp.width <= 320 ? 260 : 200), JSON.stringify({ leadH: lay.leadH, sumToRow: lay.sumToRow, after: lay.restAfterList, tail: lay.restBeforeTail }));
      // 底圖的詢問列還在的時候（高 175px），小卡的後半（第二行摘要與按鈕）會在第一屏以下；通路名稱與第一行答案一定要在第一屏
      ok(`${tag} 手機：定位後不必再捲，地圖下方就有「最近的通路」小卡，寫出第一列的通路、距離與同一份回饋摘要${vp.height >= 800 ? '；名稱與第一行答案在第一屏' : ''}`, !!card && card.k === '最近的通路' && card.name === s.rows[0].name && card.where.includes(s.rows[0].dist.split('・')[0].trim()) && card.best === lay.firstBest && card.belowMap && (vp.height >= 800 ? card.nameIn && card.firstIn : true), JSON.stringify(card));
      if (TILE_RE) {
        await page.click('#n-tiles-no');
        await page.waitForTimeout(600);
        const c2 = await pickCard(page);
        if (vp.height >= 800) ok(`${tag} 手機：回答底圖的詢問之後，小卡整張（含兩顆按鈕）在第一屏`, !!c2 && c2.nameIn && c2.bestIn && c2.actIn, JSON.stringify(c2));
      }
      await shot('nearest-card');
    } else {
      ok(`${tag} 兩欄版面：摘要的兩段都在清單前面（順序不變），沒有小卡`, lay.restBeforeList && card === null, JSON.stringify({ card, before: lay.restBeforeList }));
    }
    // 小卡跟著狀態走：換半徑、取消選取、查不到門市
    if (mobile) {
      await humanSelect(page, '#n-radius', '5000');
      await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內'));
      await page.waitForTimeout(500);
      const c3 = await pickCard(page);
      const n = (await snap(page)).summary.match(/(\d+) 個通路/)[1];
      ok(`${tag} 換成 5 公里：小卡的「看清單（N 個通路）」跟著摘要更新`, !!c3 && c3.btns.at(-1).t === `看清單（${n} 個通路）`, c3?.btns.at(-1).t);
    }
  });
}

// ===== M60 定位後範圍內沒有門市：訊息與「擴大到 5 公里」在畫面上，不是被捲到頁首底下只剩一張空地圖（J-3） =====
{
  const empty = (!only.length || only.includes('M60')) ? await emptyArea() : null;
  if (empty) {
    for (const vp of [...VPS, SMALL]) {
      await scene('M60', vp, { geo: { latitude: empty.lat, longitude: empty.lng } }, async ({ page, tag, T, shot }) => {
        await open(page);
        await page.click('#n-locate');
        await page.waitForSelector('#n-msg:not([hidden])');
        await page.waitForTimeout(900);
        const s = await snap(page);
        const v = await page.evaluate(() => {
          const head = document.querySelector('.site-header').getBoundingClientRect().bottom;
          const inV = (el) => { if (!el || !el.getClientRects().length) return false; const r = el.getBoundingClientRect(); return r.top >= head - 1 && r.bottom <= innerHeight + 1; };
          return { msg: inV(document.querySelector('#n-msg')), btn: inV(document.querySelector('#n-msg button')), top: Math.round(document.querySelector('#n-msg').getBoundingClientRect().top - head), pick: !!document.querySelector('#n-pick') && !document.querySelector('#n-pick').hidden };
        });
        ok(`${tag} 定位到沒有門市的地方（${empty.name}）：訊息整塊與「擴大到 5 公里」在可視範圍內（頁首下方 ${v.top}px）`, s.msg.includes('這個範圍內沒有本站收錄的門市') && s.msgBtn === '擴大到 5 公里' && v.msg && v.btn, JSON.stringify(v));
        ok(`${tag} 沒有門市時沒有「最近的通路」小卡，摘要照實寫沒有`, !v.pick && s.rows.length === 0 && s.summary.includes('沒有本站收錄的門市'), s.summary.slice(0, 40));
        if (TILE_RE) ok(`${tag} 定位過而且還沒選底圖：沒有門市時一樣先問、沒有任何圖磚請求`, s.ask && T.n === 0, `詢問列 ${s.ask}，圖磚 ${T.n}`);
        await shot('empty-locate');
        await page.click('#n-msg button');
        await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內'), null, { timeout: 8000 });
        await page.waitForTimeout(400);
        const b = await snap(page);
        ok(`${tag} 按「擴大到 5 公里」之後摘要與半徑選單改成 5 公里`, b.summary.includes('5 公里內') && await page.inputValue('#n-radius') === '5000', b.summary.slice(0, 40));
      });
    }
  }
}

// ===== M61 進站的總覽圖看得出是台灣：海岸線輪廓、泡泡的說明、縣市名（J-4） =====
for (const vp of [...VPS, SMALL]) {
  await scene('M61', vp, {}, async ({ page, tag, shot }) => {
    await open(page);
    await page.evaluate(() => { window.__showMap(); });
    await page.waitForTimeout(700);
    const groups = [...new Set(info.areas.map((a) => a.group))];
    const read = () => page.evaluate((groups) => {
      const map = document.querySelector('#n-map');
      const m = map.getBoundingClientRect();
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
      const cut = (a, b) => a[0] < b[2] - 0.5 && b[0] < a[2] - 0.5 && a[1] < b[3] - 0.5 && b[1] < a[3] - 0.5;
      const bubbles = [...map.querySelectorAll('.n-bubble-in')].map((b) => ({ n: Number(b.textContent) || 0, b: box(b) })).sort((x, y) => y.n - x.n);
      const coast = [...map.querySelectorAll('path.n-coast')];
      const cs = coast[0] ? getComputedStyle(coast[0]) : null;
      const leg = map.querySelector('.n-legend');
      const lb = leg && leg.getClientRects().length ? box(leg) : null;
      const far = [...map.querySelectorAll('.n-place-far > span')].map((s) => ({ t: s.textContent, b: box(s) }));
      const ctl = [...map.querySelectorAll('.leaflet-control')].filter((c) => !c.classList.contains('n-legend')).map(box);
      return {
        zoom: Number(map.dataset.zoom), noTiles: map.classList.contains('no-tiles'), bubbles: bubbles.length,
        coast: coast.length, coastBig: coast.filter((p) => { const r = p.getBoundingClientRect(); return r.width > 30 && r.height > 60; }).length, coastFill: cs ? cs.fill : '', coastStroke: cs ? cs.stroke : '', coastPE: cs ? cs.pointerEvents : '',
        legend: leg ? leg.textContent : null, legendShown: !!lb, legendIn: !!lb && lb[0] >= m.left && lb[2] <= m.right && lb[1] >= m.top && lb[3] <= m.bottom, legendH: lb ? Math.round(lb[3] - lb[1]) : 0,
        legendOnBig: lb ? bubbles.slice(0, 3).filter((x) => cut(x.b, lb)).length : 0, legendOnCtl: lb ? ctl.filter((c) => cut(c, lb)).length : 0,
        far: far.map((f) => f.t), farBad: far.filter((f) => !groups.includes(f.t)).map((f) => f.t), farOnBubble: far.filter((f) => bubbles.some((x) => cut(x.b, f.b))).map((f) => f.t),
        farOnFar: far.filter((f, i) => far.some((g, j) => j !== i && cut(f.b, g.b))).map((f) => f.t), farOut: far.filter((f) => f.b[0] < m.left || f.b[2] > m.right || f.b[1] < m.top || f.b[3] > m.bottom).map((f) => f.t),
        farOnCtl: far.filter((f) => ctl.some((c) => cut(c, f.b)) || (lb && cut(lb, f.b))).map((f) => f.t), dup: far.length - new Set(far.map((f) => f.t)).size,
      };
    }, groups);
    const a = await read();
    console.log(`INFO  ${tag} 總覽：縮放 ${a.zoom}，海岸線 ${a.coast} 塊（夠大的 ${a.coastBig} 塊），說明${a.legendShown ? `「${a.legend}」高 ${a.legendH}px` : '沒有顯示（放不下）'}，縣市名 ${a.far.length} 個：${a.far.join('、')}`);
    ok(`${tag} 沒有底圖的總覽畫出台灣的海岸線（看得出本島的形狀），不擋點擊`, a.noTiles && a.coast >= 1 && a.coastBig >= 1 && a.coastFill !== 'none' && a.coastStroke !== 'none' && a.coastPE === 'none', JSON.stringify({ coast: a.coast, big: a.coastBig, fill: a.coastFill, pe: a.coastPE }));
    // 很窄的畫面（320px）放不下說明時，寧可不顯示也不擋泡泡；其他寬度一定要有
    if (vp.width > 320 || a.legendShown) ok(`${tag} 圖上有一句說明泡泡的數字是什麼（收錄的門市數、點一下放大），在地圖裡、不蓋住最大的三顆泡泡與控制項`, a.legendShown && a.legend.includes('收錄的門市數') && a.legendIn && a.legendOnBig === 0 && a.legendOnCtl === 0 && a.legendH <= 32, JSON.stringify({ t: a.legend, in: a.legendIn, big: a.legendOnBig, ctl: a.legendOnCtl, h: a.legendH }));
    else ok(`${tag} 320px 寬放不下說明時不顯示（泡泡優先）`, a.legend === null || !a.legendShown, String(a.legend));
    ok(`${tag} 遠景的地名是縣市名（不是車站名），每個只出現一次`, a.far.length >= (vp.width > 320 ? 3 : 1) && a.farBad.length === 0 && a.dup === 0, `${a.far.join('、')}｜不是縣市：${a.farBad.join('、') || '無'}`);
    ok(`${tag} 縣市名不蓋住泡泡、不彼此重疊、不超出地圖、不和控制項或說明疊在一起`, a.farOnBubble.length === 0 && a.farOnFar.length === 0 && a.farOut.length === 0 && a.farOnCtl.length === 0, JSON.stringify({ bubble: a.farOnBubble, each: a.farOnFar, out: a.farOut, ctl: a.farOnCtl }));
    await shot('overview');
    // 點最大的泡泡放大兩次之後照樣不重疊
    const p = await hitPoint(page, '.n-bubble', true);
    if (p) {
      await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(900);
      const b = await read();
      ok(`${tag} 點泡泡放大之後（縮放 ${b.zoom}）：地名照樣不蓋住泡泡、不彼此重疊`, b.zoom > a.zoom && b.farOnBubble.length === 0 && b.farOnFar.length === 0, JSON.stringify({ zoom: b.zoom, bubble: b.farOnBubble, each: b.farOnFar }));
    }
    if (MAIN) {
      await pickArea(page, MAIN);
      await page.waitForTimeout(700);
      const c = await read();
      ok(`${tag} 選了地區、畫面是門市標記時：泡泡的說明收起來，街道層級不畫海岸線`, !c.legendShown && c.coast === 0 && c.bubbles === 0, JSON.stringify({ legend: c.legendShown, coast: c.coast, zoom: c.zoom }));
    }
  });
}

// ===== M62 改估算設定（金額或篩選）重算的是展開的那一列：替它發一次 luopan:compare（J-6） =====
await both('M62', {}, async ({ page, tag }) => {
  await open(page);
  await locate(page);
  await page.evaluate(() => { window.__cmp = []; document.addEventListener('luopan:compare', (e) => window.__cmp.push(JSON.stringify(e.detail))); });
  await openMore(page);
  await page.fill('#n-amount', '700');
  await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('NT$700'), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  ok(`${tag} 沒有展開任何一列時改金額：不發 luopan:compare（沒有東西被重新比較）`, (await page.evaluate(() => window.__cmp.length)) === 0, '');
  const first = page.locator('#n-list .n-row').first();
  const ch = await first.getAttribute('data-ch');
  const cat = await first.getAttribute('data-cat');
  await first.locator('.n-row-btn').click();
  await page.waitForSelector('#n-list .n-detail:not([hidden]) .result');
  await page.fill('#n-amount', '300');
  await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('NT$300'), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  const a = await page.evaluate(() => window.__cmp.slice());
  ok(`${tag} 展開一列之後改金額：發一次 luopan:compare，帶那一列的通路與類別、不帶金額`, a.length === 1 && a[0] === JSON.stringify({ ch, cat: cat || '' }), a.join(' | '));
  await page.fill('#n-amount', '300');
  await page.waitForTimeout(400);
  ok(`${tag} 金額沒有變就不再發`, (await page.evaluate(() => window.__cmp.length)) === 1, '');
  await openMore(page);
  await page.check('#n-nocond');
  await page.waitForTimeout(500);
  const b = await page.evaluate(() => window.__cmp.slice());
  ok(`${tag} 改篩選條件也發一次`, b.length === 2 && b[1] === a[0], b.join(' | '));
  // 首頁的查詢器選了通路之後改金額：由查詢器自己發，只有一次
  const shop = await first.locator('.n-name').textContent();
  await page.goto(ROOT, { waitUntil: 'networkidle' });
  await page.evaluate(() => { window.__cmp = []; document.addEventListener('luopan:compare', (e) => window.__cmp.push(JSON.stringify(e.detail))); });
  await page.fill('#f-q', shop);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#results[data-ch] .result, #results[data-ch]', { timeout: 5000 }).catch(() => {});
  const picked = await page.evaluate(() => document.querySelector('#results')?.dataset.ch || '');
  if (picked) {
    await page.evaluate(() => { window.__cmp.length = 0; });
    await page.fill('#f-amount', '900');
    await page.waitForFunction(() => document.querySelector('#results').textContent.includes('NT$900'), null, { timeout: 5000 });
    await page.waitForTimeout(400);
    const c = await page.evaluate(() => window.__cmp.slice());
    ok(`${tag} 查詢器有選通路（${picked}）時改金額：只有查詢器發的那一次，沒有重複`, c.length === 1 && JSON.parse(c[0]).ch === picked, c.join(' | '));
  } else ok(`${tag} 查詢器選得到通路`, false, '');
});

// ===== M63 勾了「只看我有的卡」但還沒有勾任何卡：摘要說明這裡先比較全部的卡，並帶到信用卡頁（J-8） =====
await both('M63', {}, async ({ page, tag }) => {
  await open(page);
  await locate(page);
  const before = await page.evaluate(() => ({ hint: !!document.querySelector('#n-own-hint'), lead: document.querySelector('#n-summary .n-sum-lead').textContent }));
  await openMore(page);
  await page.check('#n-owned');
  await page.waitForFunction(() => !!document.querySelector('#n-own-hint'), null, { timeout: 5000 }).catch(() => {});
  const v = await page.evaluate(() => { const a = document.querySelector('#n-own-hint'); return { lead: document.querySelector('#n-summary .n-sum-lead').textContent, href: a ? a.getAttribute('href') : '', text: a ? a.textContent : '', h: a ? Math.round(a.getBoundingClientRect().height) : 0, best: document.querySelector('#n-list .n-row .n-best').textContent }; });
  ok(`${tag} 沒有勾任何卡時勾「只看我有的卡」：摘要寫明先比較全部的卡，連結到信用卡頁`, !before.hint && v.lead.includes('你勾了「只看我有的卡」，但還沒有勾選任何卡，這裡先比較全部的卡') && /cards\/?(index\.html)?$|#\/cards/.test(v.href) && v.text.includes('我有這張') && !v.best.includes('你勾選的卡'), `${v.href}｜${v.lead.slice(-70)}`);
  await page.uncheck('#n-owned');
  await page.waitForFunction(() => !document.querySelector('#n-own-hint'), null, { timeout: 5000 }).catch(() => {});
  ok(`${tag} 取消勾選之後那句話收掉`, !(await page.evaluate(() => !!document.querySelector('#n-own-hint'))), '');
});
await scene('M63', VPS[1], { storage: info.site ? { 'luopan.owned': JSON.stringify([info.site.cards[0].id]) } : null }, async ({ page, tag }) => {
  await open(page);
  await locate(page);
  await openMore(page);
  await page.check('#n-owned');
  await page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('只看你勾選的卡') || document.querySelector('#n-summary').textContent.includes('你勾選的'), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  ok(`${tag} 有勾卡的人勾「只看我有的卡」：沒有那句提示`, !(await page.evaluate(() => !!document.querySelector('#n-own-hint'))), (await snap(page)).summary.slice(0, 80));
});

// ===== M64 基準點的文字不蓋住門市標記，圓點畫在標記下面（J-9） =====
for (const vp of [...VPS, SMALL]) {
  await scene('M64', vp, {}, async ({ page, tag, shot }) => {
    await open(page);
    await locate(page);
    if (TILE_RE) await page.click('#n-tiles-no');
    await page.evaluate(() => { window.__showMap(); });
    await page.waitForTimeout(600);
    const read = () => page.evaluate(() => {
      const map = document.querySelector('#n-map');
      const m = map.getBoundingClientRect();
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
      const cut = (a, b) => a[0] < b[2] - 0.5 && b[0] < a[2] - 0.5 && a[1] < b[3] - 0.5 && b[1] < a[3] - 0.5;
      const pins = [...map.querySelectorAll('.n-pin')];
      const pb = pins.map((p) => box(p.querySelector('.n-pin-in')));
      const t = map.querySelector('.n-anchor-t');
      const dot = map.querySelector('.n-anchor-dot');
      const z = (el) => Number(el.closest('.leaflet-marker-icon').style.zIndex) || 0;
      const tb = t ? box(t) : null;
      const labels = [...map.querySelectorAll('.n-place > span')].map(box);
      return { pins: pins.length, text: t ? t.textContent : '', off: t && dot ? [Math.round((box(t)[0] + box(t)[2]) / 2 - (box(dot)[0] + box(dot)[2]) / 2), Math.round((box(t)[1] + box(t)[3]) / 2 - (box(dot)[1] + box(dot)[3]) / 2)] : null, onDot: tb && dot ? cut(box(dot), tb) : false, onPins: tb ? pb.filter((b) => cut(b, tb)).length : -1, inMap: !!tb && tb[0] >= m.left && tb[2] <= m.right && tb[1] >= m.top && tb[3] <= m.bottom, dotZ: dot ? z(dot) : null, textZ: t ? z(t) : null, minPinZ: pins.length ? Math.min(...pins.map(z)) : null, labelsOnPins: labels.filter((l) => pb.some((b) => cut(b, l))).length, labelsOnText: tb ? labels.filter((l) => cut(l, tb)).length : 0, zoom: Number(map.dataset.zoom) };
    });
    const a = await read();
    ok(`${tag} 定位後（${a.pins} 個標記）：「${a.text}」的文字在地圖裡、沒有蓋住任何門市標記或自己的圓點，離圓點不遠（偏移 ${a.off}）`, a.pins > 0 && a.text === '你的位置' && a.onPins === 0 && !a.onDot && a.inMap && Math.abs(a.off[0]) <= 130 && Math.abs(a.off[1]) <= 80, JSON.stringify(a));
    ok(`${tag} 基準點的圓點畫在門市標記下面（不擋點擊），文字在最上面`, a.dotZ !== null && a.minPinZ !== null && a.dotZ < a.minPinZ && a.textZ > a.dotZ, `圓點 ${a.dotZ}、標記最低 ${a.minPinZ}、文字 ${a.textZ}`);
    ok(`${tag} 簡圖上的地名不蓋住門市標記，也不和基準點的文字重疊`, a.labelsOnPins === 0 && a.labelsOnText === 0, JSON.stringify({ pins: a.labelsOnPins, text: a.labelsOnText }));
    await shot('anchor');
    // 放大、縮小之後重新安排
    await page.focus('#n-map');
    for (const key of ['+', '-', '-']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(700);
      const b = await read();
      if (b.pins > 0) ok(`${tag} 按 ${key} 之後（縮放 ${b.zoom}、${b.pins} 個標記）：基準點的文字與地名照樣不蓋住標記`, b.onPins === 0 && b.labelsOnPins === 0, JSON.stringify({ text: b.onPins, labels: b.labelsOnPins, off: b.off }));
    }
  });
}

// ===== M65 橫放的手機（844×390）：底圖詢問列不佔掉大半個畫面（J-10） =====
await scene('M65', LAND, { touch: true }, async ({ page, tag, shot }) => {
  await open(page);
  await locate(page);
  await page.waitForTimeout(700);
  if (!TILE_RE) { ok(`${tag} 這份建置沒有底圖，略過`, true); return; }
  const v = await page.evaluate(() => {
    const ask = document.querySelector('#n-tiles-ask');
    const r = ask.getBoundingClientRect();
    const btns = [...ask.querySelectorAll('button')].map((b) => { const x = b.getBoundingClientRect(); return { w: Math.round(x.width), h: Math.round(x.height), cls: b.className, l: Math.round(x.left) }; });
    return { h: Math.round(r.height), btns, sw: document.documentElement.scrollWidth, iw: innerWidth, text: document.querySelector('#n-tiles-ask-t').textContent };
  });
  const vis = await mapVisible(page);
  console.log(`INFO  ${tag} 橫放：詢問列高 ${v.h}px，詢問列出現時地圖看得到 ${vis}px`);
  ok(`${tag} 橫放：詢問列不超過 140px 高、沒有橫向捲動，文字完整`, v.h <= 140 && v.sw <= v.iw && v.text.includes('要載入') , JSON.stringify(v));
  ok(`${tag} 橫放：兩顆按鈕一樣寬、一樣高（至少 44px）、樣式相同`, v.btns.length === 2 && v.btns[0].w === v.btns[1].w && v.btns[0].h === v.btns[1].h && v.btns[0].h >= 44 && v.btns[0].cls === v.btns[1].cls, JSON.stringify(v.btns));
  ok(`${tag} 橫放：詢問列出現時第一屏仍然看得到至少 150px 高的地圖`, vis >= 150, `${vis}px`);
  await shot('landscape-ask');
});

// ===== M66 瀏覽器的定位一直沒有回應：按鈕不會永遠停在「定位中…」（RP-2） =====
for (const kind of ['silent', 'throws']) {
  await both('M66', {}, async ({ page, tag: tag0, cells }) => {
    const tag = `${tag0}（${kind === 'silent' ? '沒有回應' : '丟例外'}）`;
    await page.addInitScript((kind) => {
      const G = window.Geolocation && window.Geolocation.prototype;
      if (!G) return;
      G.getCurrentPosition = function (okCb) { window.__n.geo++; window.__geoOk = okCb; if (kind === 'throws') throw new Error('geolocation is broken here'); };
    }, kind);
    await page.clock.install();
    await open(page);
    await page.click('#n-locate');
    await page.waitForTimeout(300);
    const a = await page.evaluate(() => ({ t: document.querySelector('#n-locate').textContent, dis: document.querySelector('#n-locate').disabled || document.querySelector('#n-locate').getAttribute('aria-disabled') === 'true' }));
    if (kind === 'throws') {
      const s = await snap(page);
      ok(`${tag} 定位功能一呼叫就丟例外：當成取不到位置，按鈕還原、有訊息與「再試一次」`, !a.dis && !a.t.includes('定位中') && s.msg.includes('目前取不到位置') && s.msgBtn === '再試一次' && s.geo === 1, `${a.t}｜${s.msg.slice(0, 30)}`);
      return;
    }
    ok(`${tag} 定位沒有回應的前幾秒：按鈕顯示定位中`, a.t.includes('定位中') || a.dis, a.t);
    await page.clock.fastForward(19000);
    await page.waitForTimeout(200);
    const mid = await snap(page);
    ok(`${tag} 等了 19 秒：還在等，沒有訊息`, mid.msg === '', mid.msg.slice(0, 30));
    await page.clock.fastForward(1500);
    await page.waitForTimeout(300);
    const s = await snap(page);
    const b = await page.evaluate(() => ({ t: document.querySelector('#n-locate').textContent, dis: document.querySelector('#n-locate').disabled || document.querySelector('#n-locate').getAttribute('aria-disabled') === 'true' }));
    ok(`${tag} 等了 20 秒瀏覽器都沒有回報：按鈕還原，訊息寫明還沒有取得位置，有「再試一次」，也播報一次`, !b.dis && !b.t.includes('定位中') && s.msg.includes('還沒有取得位置') && s.msg.includes('等了 20 秒') && s.msgBtn === '再試一次' && s.says.filter((t) => t.includes('還沒有取得位置')).length === 1, `${b.t}｜${s.msg.slice(0, 40)}`);
    ok(`${tag} 等不到位置時沒有下載任何格子`, cells().length === 0, String(cells().length));
    // 晚到的結果：使用者還沒有改用別的方式時照樣採用（例如這時才回答權限詢問）
    await page.evaluate(() => window.__geoOk({ coords: { latitude: 25.0478, longitude: 121.5170, accuracy: 30 } }));
    await settled(page);
    const late = await snap(page);
    ok(`${tag} 之後位置才回來、使用者也沒有改選別的：照樣顯示附近的結果，訊息收掉`, late.summary.startsWith('你附近 1 公里內') && late.rows.length > 0 && late.msg === '', late.summary.slice(0, 30));
    // 再按一次、等到逾時，改選地區之後舊的回呼才到：不拿舊的結果蓋掉新的選擇
    if (MAIN) {
      await page.click('#n-locate');
      await page.waitForTimeout(200);
      await page.clock.fastForward(20500);
      await page.waitForTimeout(300);
      const other = info.areas.find((x) => x.id !== MAIN.id && x.kind === 'city') || info.areas.find((x) => x.id !== MAIN.id);
      await humanSelect(page, '#n-area', other.id);
      await page.waitForFunction((n) => document.querySelector('#n-summary').textContent.includes(n) || !document.querySelector('#n-msg').hidden, `${other.name}一帶`, { timeout: 15000 });
      await page.waitForTimeout(400);
      await page.evaluate(() => window.__geoOk({ coords: { latitude: 25.0478, longitude: 121.5170, accuracy: 30 } }));
      await page.waitForTimeout(800);
      const end = await snap(page);
      ok(`${tag} 逾時後改選地區（${other.name}），舊的定位結果才到：不採用，畫面留在選的地區`, end.summary.startsWith(`${other.name}一帶`) && await page.inputValue('#n-area') === other.id, end.summary.slice(0, 30));
    }
  });
}

// ===== M68 列印「附近」頁：印得出已經列出來的清單與出處，不印地圖與操作用的元件 =====
await scene('M68', VPS[0], {}, async ({ page, tag }) => {
  await open(page);
  await locate(page);
  await page.emulateMedia({ media: 'print' });
  const v = await page.evaluate(() => { const on = (s) => (document.querySelector(s)?.getClientRects().length || 0) > 0; return { row: on('#n-list .n-row'), sum: on('#n-summary'), attr: on('#n-attr'), basis: on('#n-basis'), off: ['#n-map', '#n-locate', '#n-area', '#n-privacy', '#n-tiles-ask', '#n-amount'].filter(on) }; });
  ok(`${tag} 列印時有清單、摘要、出處與估算金額，沒有地圖與按鈕`, v.row && v.sum && v.attr && v.basis && v.off.length === 0, JSON.stringify(v));
});

// ===== M67 估算金額從哪裡來：同意「我的羅盤」記錄的人才沿用查詢器存的設定；這一頁的更改不寫入任何儲存空間 =====
{
  const saved = JSON.stringify({ amount: 2500, owned: false, includeNew: true, noCondition: true });
  const game = (g) => JSON.stringify({ v: 1, ...g });
  for (const [who, g, uses] of [['同意記錄', game({ on: true, notice: 1 }), true], ['按過不用', game({ on: false, notice: 1 }), false], ['暫停記錄', game({ on: false, notice: 1, xp: 4 }), false], ['還沒回答', null, false], ['紀錄壞掉', '"x"', false]]) {
    await both('M67', {}, async ({ ctx, page, tag: tag0, reqs }) => {
      const tag = `${tag0}（${who}）`;
      await ctx.addInitScript(([g, f]) => { try { if (sessionStorage.getItem('m67')) return; sessionStorage.setItem('m67', '1'); if (g === null) localStorage.removeItem('luopan.game'); else localStorage.setItem('luopan.game', g); localStorage.setItem('luopan.finder', f); } catch { /* about:blank */ } }, [g, saved]);
      await open(page);
      const read = () => page.evaluate(() => ({ basis: document.querySelector('#n-basis').textContent, shown: document.querySelector('#n-basis').getClientRects().length > 0, amount: document.querySelector('#n-amount').value, boxes: ['#n-owned', '#n-new', '#n-nocond'].map((s) => document.querySelector(s).checked).join(), link: document.querySelector('#n-finder a').getAttribute('href'), store: JSON.stringify(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)])), ses: Object.keys(sessionStorage).sort().join(), cookie: document.cookie }));
      const a = await read();
      if (uses) ok(`${tag} 沿用查詢器存的金額與篩選，並寫明來源`, a.shown && a.basis === '以 NT$2,500 估算（沿用你在查詢器填過的設定，套用 2 項篩選）' && a.amount === '2500' && a.boxes === 'false,true,true', JSON.stringify(a));
      else ok(`${tag} 不沿用存著的設定：寫明以預設的 NT$1,000 估算，旁邊有首頁查詢器的連結`, a.shown && a.basis === '以 NT$1,000 估算（預設金額）' && a.amount === '1000' && a.boxes === 'false,false,false' && /#(finder|home)$/.test(a.link), JSON.stringify(a));
      await openMore(page);
      const n0 = reqs.length;
      await page.fill('#n-amount', '0');
      await page.waitForSelector('#n-amount-err:not([hidden])');
      const bad = await page.evaluate(() => ({ inv: document.querySelector('#n-amount').getAttribute('aria-invalid'), basis: document.querySelector('#n-basis').textContent }));
      ok(`${tag} 金額不合理：標出錯誤，沿用最後一次合理的金額`, bad.inv === 'true' && bad.basis === a.basis, JSON.stringify(bad));
      await page.fill('#n-amount', '640');
      await page.waitForFunction(() => document.querySelector('#n-basis').textContent.includes('NT$640'), null, { timeout: 5000 });
      await page.check('#n-owned');
      await page.waitForTimeout(400);
      const b = await read();
      ok(`${tag} 在這一頁改金額與篩選：寫明是這一頁填的，瀏覽器的儲存空間與 cookie 一個字都沒變，也沒有任何請求`, b.basis.startsWith('以 NT$640 估算（你在這一頁填的') && b.store === a.store && b.ses === a.ses && b.cookie === '' && reqs.length === n0, `${b.basis}｜${b.store === a.store}｜${reqs.length - n0}`);
    });
  }
}

await browser.close();

const failed = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra && !r.pass ? `  → ${r.extra}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} 通過${SPA ? '（單頁版）' : ''}${DEMO ? (FIXTURE ? '（示範資料）' : '（示範店點、真實資料的檔頭）') : '（真實資料）'}${only.length ? `（只跑 ${only.join(',')}）` : ''}`);
if (!results.length) { console.log('沒有任何情境符合 --only 的條件'); process.exit(1); }
process.exit(failed.length ? 1 : 0);
