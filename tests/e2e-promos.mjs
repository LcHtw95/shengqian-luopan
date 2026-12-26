#!/usr/bin/env node
// 實機驗收：店家活動的瀏覽器端（規格 9.5 的 P37 到 P44，查核後補的 R1 到 R8，收合卡片與活動頁的 P45 到 P47，改版驗收門檻的 P48，品牌頁版面的 P49，首頁查詢結果的 P50，附近清單「只看有活動的」的 P51，首頁搜尋框活動類型建議的 S1）。
//   node tests/e2e-promos.mjs [--only=P41,P42,R3]
// 這支程式自己建置六份產物（開、關、清單異常且首頁沒有可列的、一筆活動都沒有、單頁版、附近清單各種狀態混在一起的），放在 dist-e2e-promos-*（結束時刪掉），
// 各自用本機的連接埠（4950 起）預覽；資料是 tests/fixtures/promos/ 的固定資料加示範店點，建置日固定 2026-12-24，
// 裝置日期用瀏覽器的假時鐘指定。不連任何外部網站：站外的請求一律在瀏覽器這一側擋下，圖磚回一張 1×1 的圖。
// 和其他實機驗收一樣不放進 npm test。
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, cpSync, existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROMO_TEXT, fill } from '../src/assets/promo-text.js';
const require = createRequire('/opt/node-tools/node_modules/');
const { chromium } = require('playwright');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = 'tests/fixtures/promos';
const DAY = '2026-12-24';
const only = (process.argv.slice(2).find((a) => a.startsWith('--only=')) || '').slice(7).split(',').map((s) => s.trim()).filter(Boolean);
const results = [];
const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond, extra: typeof extra === 'string' ? extra : JSON.stringify(extra) }); };
const DESKTOP = { width: 1280, height: 800 };
const MOBILE = { width: 390, height: 844 };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN89+7dfwAJcwPc2XWE5AAAAABJRU5ErkJggg==', 'base64');
const AREA = 'taipei-main-station';
const T = PROMO_TEXT;

// ----- 四份建置 -----
const made = [];
const cleanup = [];
function dataDir(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-e2e-promos-'));
  made.push(dir);
  mkdirSync(join(dir, 'site'));
  for (const f of ['channels', 'cards', 'accounts', 'payments', 'merchants', 'invest']) cpSync(join(root, 'data/site', `${f}.json`), join(dir, 'site', `${f}.json`));
  for (const f of ['channels.json', 'freshness.json', 'source-state.json']) if (existsSync(join(root, 'data', f))) cpSync(join(root, 'data', f), join(dir, f));
  const doc = JSON.parse(readFileSync(join(root, FIX, 'site/promos.json'), 'utf8'));
  if (mutate) mutate(doc);
  writeFileSync(join(dir, 'site/promos.json'), JSON.stringify(doc));
  return dir;
}
function build(name, env) {
  const out = `dist-e2e-promos-${name}-${process.pid}`;
  made.push(join(root, out));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SITE_URL|OUT_DIR|DATA_DIR|SPA|GEO_DIR|GEO_STRICT|PROMO_CONFIG|PROMO_STATE|PROMOS_STRICT|PROMOS_PREVIEW|PROMOS_OFF|BUILD_DATE)$/.test(k)));
  execFileSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...clean, OUT_DIR: out, BUILD_DATE: DAY, GEO_DIR: 'tests/fixtures/geo', PROMO_CONFIG: `${FIX}/promos.config.json`, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  return join(root, out);
}
let nextPort = 4950;
async function serve(dir) {
  const TYPES = { '.png': 'image/png', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8' };
  const server = createServer(async (req, res) => {
    try {
      let p = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (p !== dir && !p.startsWith(dir + sep)) throw new Error('forbidden');
      if ((await stat(p)).isDirectory()) p = join(p, 'index.html');
      res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' });
      res.end(await readFile(p));
    } catch { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('not found'); }
  });
  // 連接埠從 4950 往上找一個空的（到 4999 為止）
  for (;;) {
    const port = nextPort++;
    if (port > 4999) throw new Error('4950 到 4999 沒有空的連接埠');
    const done = await new Promise((r) => { server.once('error', () => r(false)); server.listen(port, '127.0.0.1', () => r(true)); });
    if (done) { cleanup.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); })); return `http://127.0.0.1:${port}`; }
  }
}
const onData = dataDir();
const ON = await serve(build('on', { DATA_DIR: onData }));
const OFF = await serve(build('off', { DATA_DIR: onData, PROMOS_OFF: '1' }));
// 清單異常（星巴克）而且首頁沒有可列的：其餘品牌的活動都加上付款限制
const ALT = await serve(build('alt', { DATA_DIR: dataDir((doc) => {
  doc.brands.find((b) => b.channel === 'starbucks').state = 'suspect';
  for (const p of doc.promos) if (p.channelId !== 'starbucks') p.payLimit = '限某一張聯名卡';
}) }));
// 一筆活動都沒有（品牌照常對照過）：全站空狀態用
const EMPTY = await serve(build('empty', { DATA_DIR: dataDir((doc) => { doc.promos = []; }) }));
// 附近清單的各種狀態混在一起：摩斯全部未複核、全聯暫停、康是美今天的全部限卡
// 示範店點沒有這兩家：在台北車站東邊約 3.5 公里各補一間（排在前 8 家後面），其他情境的店點不動
function geoDir() {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-e2e-promos-geo-'));
  made.push(dir);
  cpSync(join(root, 'tests/fixtures/geo'), dir, { recursive: true });
  const read = (n) => JSON.parse(readFileSync(join(dir, n), 'utf8'));
  const [doc, meta] = [read('places.json'), read('meta.json')];
  doc.places.push(['cosmed', 'n900000041', 2504900, 12155500, '測試東店'], ['mos', 'n900000042', 2505100, 12155600, '測試東店']);
  doc.places.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1));
  for (const ch of ['cosmed', 'mos']) meta.channels[ch] = { count: 1, fetchedAt: meta.generatedAt, carried: false };
  meta.total += 2;
  writeFileSync(join(dir, 'places.json'), JSON.stringify(doc));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  return dir;
}
const MIX = await serve(build('mix', { GEO_DIR: geoDir(), DATA_DIR: dataDir((doc) => {
  doc.brands.find((b) => b.channel === 'pxmart').state = 'paused';
  doc.promos = doc.promos.filter((p) => p.channelId !== 'pxmart'); // 暫停的品牌不會有上架的紀錄
  for (const p of doc.promos) { if (p.channelId === 'mos') p.confirmed = false; if (p.channelId === 'cosmed') p.payLimit = '限某一張聯名卡'; }
}) }));
const SPA = await serve(build('spa', { DATA_DIR: onData, SPA: '1' }));

const browser = await chromium.launch();

// ----- 情境的外框 -----
/**
 * 開一個全新的瀏覽器情境。day：裝置日期（台北時間中午）；game：luopan.game 的初始值（預設是「已經選了不記錄」）。
 * 回傳 { ctx, page, errs, reqs, external }：reqs 是同源的請求路徑，external 是被擋下的站外請求。
 */
async function fresh(origin, day = DAY, { viewport = MOBILE, colorScheme = 'light', game = '{"v":1,"on":false,"notice":1}', js = true, reducedMotion = 'no-preference' } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme, reducedMotion, locale: 'zh-TW', timezoneId: 'Asia/Taipei', javaScriptEnabled: js });
  const reqs = [];
  const external = [];
  await ctx.route((url) => url.origin !== origin, (route) => {
    const url = route.request().url();
    if (/tile\./.test(new URL(url).hostname)) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    external.push(url);
    return route.abort();
  });
  if (js) {
    await ctx.addInitScript((g) => {
      try { if (g && localStorage.getItem('luopan.game') === null) localStorage.setItem('luopan.game', g); } catch { /* about:blank */ }
      // 遊戲層的事件都記下來；活動卡片上開新分頁的連結只記點擊、不真的開（事件照常往上傳）
      window.__ev = [];
      for (const t of ['luopan:query', 'luopan:compare', 'luopan:cond', 'luopan:owned', 'luopan:place']) document.addEventListener(t, () => window.__ev.push(t));
      document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a[target="_blank"]')) e.preventDefault(); }, true);
    }, game);
  }
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(`pageerror ${String(e)}`.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(`console ${m.text()}`.slice(0, 200)); });
  page.on('request', (r) => { const u = new URL(r.url()); if (u.origin === origin) reqs.push(u.pathname); });
  // 只固定「現在是哪一天」，計時器照常走
  if (js) await page.clock.setFixedTime(new Date(`${day}T04:00:00Z`));
  return { ctx, page, errs, reqs, external, origin };
}
async function scenario(id, name, fn) {
  if (only.length && !only.includes(id)) return;
  try { await fn(); } catch (e) { ok(`${id} ${name}：情境跑完`, false, String(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ') : e).slice(0, 400)); }
}
const innerHeightOf = (vp) => vp.height;
const go = (page, url) => page.goto(url, { waitUntil: 'networkidle' });

/** 店家活動頁、通路頁上各品牌區塊目前的樣子。 */
const snap = (page) => page.evaluate(() => {
  const vis = (el) => !!el && el.getClientRects().length > 0;
  const brands = {};
  for (const s of document.querySelectorAll('[data-p-brand]')) {
    brands[s.dataset.ch] = {
      state: s.dataset.state,
      shown: [...s.querySelectorAll('[data-promo]')].filter(vis).map((c) => c.id),
      total: s.querySelectorAll('[data-promo]').length,
      count: vis(s.querySelector('[data-p-listed]')) ? s.querySelector('[data-p-count]').textContent : null,
      none: vis(s.querySelector('[data-p-none]')),
      aging: vis(s.querySelector('.p-aging')), stale: vis(s.querySelector('.p-stale')), suspect: vis(s.querySelector('.p-suspect')),
      staleLink: s.querySelector('.p-stale a')?.getAttribute('href') || '', staleText: s.querySelector('.p-stale')?.textContent || '',
    };
  }
  const cards = [...document.querySelectorAll('[data-promo]')].filter(vis);
  return {
    brands,
    nojs: [...document.querySelectorAll('[data-p-nojs]')].map(vis),
    status: Object.fromEntries(cards.map((c) => [c.id, c.querySelector('[data-p-status]').textContent])),
    notes: Object.fromEntries([...document.querySelectorAll('.p-note')].filter(vis).map((n) => [n.closest('[data-promo]').id, n.textContent])),
    empty: vis(document.querySelector('#p-empty')),
    filterStatus: document.querySelector('#p-status')?.textContent || '',
  };
});
/** 首頁區塊目前的樣子。 */
const snapHome = (page) => page.evaluate(() => {
  const vis = (el) => !!el && el.getClientRects().length > 0;
  const sec = document.querySelector('#home-promos');
  return {
    exists: !!sec, shown: vis(sec),
    cards: sec ? [...sec.querySelectorAll('[data-promo]')].filter(vis).map((c) => ({ id: c.id, ch: c.dataset.ch, status: c.querySelector('[data-p-status]').textContent, pay: c.dataset.pay || '', confirmed: c.dataset.confirmed, first: c.dataset.first, timed: c.dataset.timed })) : [],
    empty: vis(document.querySelector('#home-promos-empty')) ? document.querySelector('#home-promos-empty').textContent : '',
    lead: vis(document.querySelector('#home-promos-lead')),
    all: vis(document.querySelector('#home-promos-all a')) ? { text: document.querySelector('#home-promos-all [data-p-all]').textContent, href: document.querySelector('#home-promos-all a').getAttribute('href') } : null,
    nojs: vis(document.querySelector('#home-promos [data-p-nojs]')),
    today: document.querySelector('#p-today')?.textContent || '',
    tiles: Object.fromEntries([...document.querySelectorAll('#p-home-brands [data-p-tile]')].map((e) => [e.dataset.pTile, e.textContent])),
  };
});
/** 開「附近」頁、選台北車站一帶，等附近清單出現。 */
async function openNearby(page, origin, { wait = 'networkidle', spa = false } = {}) {
  await page.goto(spa ? `${origin}/index.html#nearby` : `${origin}/nearby/`, { waitUntil: wait });
  await page.waitForFunction(() => document.querySelectorAll('#n-area option').length > 1, null, { timeout: 15000 });
  await page.focus('#n-area');
  await page.keyboard.press('Shift');
  await page.selectOption('#n-area', AREA);
  await page.waitForFunction(() => document.querySelector('#n-list .n-row') && (document.querySelector('#n-summary')?.textContent || '').includes('一帶'), null, { timeout: 15000 });
  await page.waitForTimeout(400);
}
const snapNearby = (page) => page.evaluate(() => ({
  rows: [...document.querySelectorAll('#n-list .n-row')].map((li) => ({
    ch: li.dataset.ch, name: li.querySelector('.n-name').textContent, dist: li.querySelector('.n-dist').textContent,
    open: li.querySelector('.n-row-btn').getAttribute('aria-expanded') === 'true', cur: li.getAttribute('aria-current') === 'true',
    promo: li.querySelector('.n-promo')?.textContent || '', promoId: li.querySelector('.n-promo')?.id || '',
    promoAfterH4: li.querySelector('h4 + .n-promo') !== null || !li.querySelector('.n-promo'),
  })),
  pins: [...document.querySelectorAll('#n-map .n-pin .n-pin-in')].map((p) => p.getAttribute('aria-label')).sort(),
  summary: document.querySelector('#n-summary')?.textContent || '',
}));
const row = (page, ch) => page.locator(`#n-list .n-row[data-ch="${ch}"]`);
async function expand(page, ch) {
  const btn = row(page, ch).locator('.n-row-btn');
  if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
  await row(page, ch).locator('.n-detail').waitFor({ state: 'visible' });
  await page.waitForTimeout(300);
}
const detailHtml = (page, ch) => page.evaluate((c) => document.querySelector(`#n-list .n-row[data-ch="${c}"] .n-detail`)?.innerHTML || '', ch);
const CONTRAST = `(a, b) => { const lum = (c) => { const [r, g, bl] = c.match(/[\\d.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; }; const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }`;

// =====================================================================================================
// P37：裝置日期 12/27，建置日 12/24
// =====================================================================================================
await scenario('P37', '12/27 開 12/24 建置的店家活動頁', async () => {
  const f = await fresh(ON, '2026-12-27');
  await go(f.page, `${ON}/promos/`);
  const s = await snap(f.page);
  const star = s.brands.starbucks;
  ok('P37 12/27：最後適用日已過的卡片（12/24 的單日活動、到 12/24 的那一筆）被收起', !star.shown.includes('p-starbucks-20261224-n5601') && !s.brands.pxmart.shown.includes('p-pxmart-20261218-bb-20261218-91ab04') && star.total === 4 && star.shown.length === 3, star.shown);
  ok('P37 12/27：品牌的項數跟著減少（星巴克 4 → 3、全聯 8 → 7）', star.count === '3' && s.brands.pxmart.count === '7', `${star.count}／${s.brands.pxmart.count}`);
  ok('P37 12/27：「程式沒有執行」的說明已經收起', s.nojs.length === 1 && s.nojs.every((v) => !v), s.nojs);
  ok('P37 12/27：還在的卡片填了當天的狀態（12/25 到 12/27 的那一筆是「今天在期間內」）', s.status['p-cosmed-20261225-id3205'] === T.status.today && s.status['p-starbucks-20260701-n5404-mon'] === '今天不在適用日，下次 12/28（一）', s.status);
  ok('P37 12/27：頁面沒有錯誤、沒有站外請求', f.errs.length === 0 && f.external.length === 0, [...f.errs, ...f.external]);
  await go(f.page, `${ON}/channels/starbucks/`);
  const c = await snap(f.page);
  ok('P37 12/27：通路頁的那一段同樣收起已結束的卡片、項數是 3、說明已收起', c.brands.starbucks.shown.length === 3 && c.brands.starbucks.count === '3' && c.nojs.every((v) => !v), c.brands.starbucks);
  await f.ctx.close();
});

// =====================================================================================================
// P38：對照日距 2 天（加註）；清單異常
// =====================================================================================================
await scenario('P38', '12/26：加註；清單異常', async () => {
  const f = await fresh(ON, '2026-12-26');
  await go(f.page, `${ON}/promos/`);
  const s = await snap(f.page);
  ok('P38 12/26（對照日距 2 天）：卡片還在，品牌下出現加註，沒有收起', s.brands.starbucks.shown.length === 3 && s.brands.starbucks.aging && !s.brands.starbucks.stale && !s.brands.starbucks.suspect && s.brands.cosmed.aging && s.brands.cosmed.shown.length > 0, s.brands.starbucks);
  ok('P38 12/26：路易莎 12/22 對照，滿 4 天，已經收起', s.brands.louisa.stale && !s.brands.louisa.aging && !s.brands.louisa.none);
  await go(f.page, `${ON}/`);
  const h = await snapHome(f.page);
  ok('P38 12/26：首頁一張活動卡都不列，寫明今天沒有可以列的，仍可連到店家活動頁', h.shown && h.cards.length === 0 && h.empty === T.home.empty && !h.lead && /promos\/$/.test(h.all?.href || ''), h);
  ok('P38 12/26：品牌格不把太久沒對照的品牌寫成 0 項，寫「待對照」', h.tiles.louisa === T.page.jumpPending && h.tiles['seven-eleven'] === T.page.jumpPending && Object.values(h.tiles).every(Boolean), h.tiles);
  await openNearby(f.page, ON);
  const n = await snapNearby(f.page);
  // 以前這時候收合列什麼都不寫，看起來像沒有活動；現在寫明待對照，仍然不寫件數與標題
  const lines26 = n.rows.filter((r) => r.promo).map((r) => r.promo);
  ok('P38 12/26：附近清單的收合列寫「待對照，不代表沒有活動」，沒有件數，也沒有「只看有活動的」', lines26.length >= 2 && n.rows.find((r) => r.ch === 'starbucks').promo === fill(T.nearby.held, { state: T.page.jumpPending }) && lines26.every((t) => t.includes('不代表沒有活動') && !/\d/.test(t)) && !(await f.page.locator('#n-only-row').isVisible()), n.rows.map((r) => r.promo));
  await expand(f.page, 'starbucks');
  const d = await f.page.evaluate(() => { const el = document.querySelector('#n-pd-starbucks'); return el ? { text: el.textContent, cards: el.querySelectorAll('.p-card').length, link: el.querySelector('a')?.getAttribute('href') || '' } : null; });
  ok('P38 12/26：展開區是「還沒能再對照」的說明加店家活動頁連結，不列卡片', d && d.text.includes('星巴克的店家活動自 2026/12/24 之後還沒能再對照官網，這裡先不列。') && d.cards === 0 && /promos\/$/.test(d.link), d);
  ok('P38 12/26：沒有錯誤', f.errs.length === 0, f.errs);
  await f.ctx.close();

  const g = await fresh(ALT, DAY);
  await go(g.page, `${ALT}/promos/`);
  const a = await snap(g.page);
  ok('P38 清單異常：卡片照列，出現清單異常的說明，沒有加註與收起', a.brands.starbucks.state === 'suspect' && a.brands.starbucks.shown.length === 4 && a.brands.starbucks.suspect && !a.brands.starbucks.aging && !a.brands.starbucks.stale, a.brands.starbucks);
  await go(g.page, `${ALT}/`);
  const ah = await snapHome(g.page);
  ok('P38 清單異常：首頁不列', !ah.cards.some((c) => c.ch === 'starbucks'), ah.cards);
  ok('P38 清單異常：首頁品牌格不寫項數', !!ah.tiles.starbucks && !/\d/.test(ah.tiles.starbucks), ah.tiles);
  await openNearby(g.page, ALT);
  const an = await snapNearby(g.page);
  ok('P38 清單異常：附近清單的收合列只寫確認中，不寫件數，也不說沒有活動', an.rows.find((r) => r.ch === 'starbucks')?.promo === fill(T.nearby.held, { state: T.page.jumpReview }), an.rows.find((r) => r.ch === 'starbucks'));
  await expand(g.page, 'starbucks');
  const ad = await g.page.evaluate(() => { const el = document.querySelector('#n-pd-starbucks'); return el ? { text: el.textContent, cards: el.querySelectorAll('.p-card').length } : null; });
  ok('P38 清單異常：展開區是一句說明，不列卡片', ad && ad.text.includes('官網活動清單和前一次差很多，本站還沒確認，這裡先不列。') && ad.cards === 0, ad);
  await g.ctx.close();
});

// =====================================================================================================
// P39：對照日距 4 天（收起）；內容查核過久
// =====================================================================================================
await scenario('P39', '12/28：收起；內容查核過久', async () => {
  const f = await fresh(ON, '2026-12-28');
  await go(f.page, `${ON}/promos/`);
  const s = await snap(f.page);
  const star = s.brands.starbucks;
  ok('P39 12/28（對照日距 4 天）：該品牌的卡片全部收起', star.total === 4 && star.shown.length === 0 && star.count === null && !star.none, star);
  ok('P39 12/28：出現收起的說明與 https 的官方入口連結', star.stale && star.staleText.includes('星巴克的活動自 2026/12/24 之後沒能對照官網，先收起來。') && star.staleLink === 'https://www.starbucks.com.tw/stores/allevent.jspx' && !star.aging, star);
  // 卡片都還在期限內，只是太久沒對照官網而收起：不能說「目前沒有收錄到期限內的店家活動」，由各品牌收起的說明去講
  ok('P39 12/28：所有品牌都因為太久沒對照而收起時，不顯示全站的空狀態（那不是沒有活動）', !s.empty && Object.keys(s.status).length === 0 && ['starbucks', 'mos', 'pxmart', 'cosmed'].every((ch) => s.brands[ch].stale), s.empty);
  await f.ctx.close();

  const g = await fresh(ON, DAY);
  await go(g.page, `${ON}/promos/`);
  const t = await snap(g.page);
  ok('P39 12/24：內容查核日是 12/8 的卡片（距 16 天）還列著，加上內容查核過久的說明', t.brands.cosmed.shown.includes('p-cosmed-20261201-id3150') && t.notes['p-cosmed-20261201-id3150'] === '內容最後查核於 2026/12/8，之後沒有再重讀。' && Object.keys(t.notes).length === 1, t.notes);
  await go(g.page, `${ON}/`);
  const h = await snapHome(g.page);
  ok('P39 12/24：那一張不在首頁', h.shown && !h.cards.some((c) => c.id.endsWith('cosmed-20261201-id3150')));
  await g.ctx.close();

  const k = await fresh(ON, '2026-12-29');
  await go(k.page, `${ON}/promos/`);
  const u = await snap(k.page);
  ok('P39 12/29（內容查核日距 21 天）：那一張被收起', !u.brands.cosmed.shown.includes('p-cosmed-20261201-id3150') && !u.notes['p-cosmed-20261201-id3150']);
  await k.ctx.close();
});

// =====================================================================================================
// P40：裝置日期調回過去
// =====================================================================================================
await scenario('P40', '裝置日期調回 12/20', async () => {
  const shot = async (day) => {
    const f = await fresh(ON, day);
    await go(f.page, `${ON}/promos/`);
    const page = await snap(f.page);
    await go(f.page, `${ON}/`);
    const home = await snapHome(f.page);
    await openNearby(f.page, ON);
    const near = (await snapNearby(f.page)).rows.map((r) => r.promo);
    const errs = f.errs.slice();
    await f.ctx.close();
    return { page, home, near, errs };
  };
  const now = await shot(DAY);
  const past = await shot('2026-12-20');
  ok('P40 裝置日期調回 12/20：店家活動頁和 12/24 完全相同（不會把收起的救回來）', JSON.stringify(past.page) === JSON.stringify(now.page), past.page.brands.starbucks);
  ok('P40 裝置日期調回 12/20：首頁區塊與附近清單也相同', JSON.stringify(past.home) === JSON.stringify(now.home) && JSON.stringify(past.near) === JSON.stringify(now.near));
  ok('P40 裝置日期調回 12/20：狀態用語沒有負數天數、沒有錯誤', Object.values(past.page.status).every((t) => t && !/-\d/.test(t)) && past.errs.length === 0, past.errs);
});

// =====================================================================================================
// P41：首頁區塊與篩選鈕
// =====================================================================================================
await scenario('P41', '首頁區塊與篩選鈕', async () => {
  const f = await fresh(ON, DAY, { viewport: DESKTOP });
  await go(f.page, `${ON}/`);
  const h = await snapHome(f.page);
  const per = {};
  for (const c of h.cards) per[c.ch] = (per[c.ch] || 0) + 1;
  ok('P41 首頁 12/24：只出現今天在期間內的卡片（含有時段的）', h.shown && h.cards.length > 0 && h.cards.every((c) => c.status === T.status.today || c.status === T.status['today-timed']), h.cards.map((c) => c.status));
  ok('P41 首頁：每個品牌不超過 2 張、總數不超過 8 張', h.cards.length <= 8 && Object.values(per).every((n) => n <= 2) && h.cards.length === 7, per);
  ok('P41 首頁：沒有限定付款方式與還沒複核的卡片', h.cards.every((c) => c.pay === '' && c.confirmed === '1'));
  const timed = h.cards.filter((c) => c.timed === '1');
  ok('P41 首頁：有時段的卡片寫「今天有時段限制」，後面緊接著時段', timed.length > 0 && timed.every((c) => c.status === '今天有時段限制') && (await f.page.evaluate(() => [...document.querySelectorAll('#home-promos .p-card[data-timed="1"]')].filter((c) => c.checkVisibility()).every((c) => { const t = c.querySelector('[data-p-status] + .p-time'); return t && t.checkVisibility() && t.textContent.trim() !== ''; }))), timed);
  // 先每個品牌一張，再輪第二張；兩輪的品牌順序相同
  const brandsN = Object.keys(per).length;
  const [turn1, turn2] = [h.cards.slice(0, brandsN).map((c) => c.ch), h.cards.slice(brandsN).map((c) => c.ch)];
  ok('P41 首頁：先每個品牌各列一張，再列第二張（一個品牌不會佔滿第一屏）', brandsN > 1 && new Set(turn1).size === brandsN && new Set(turn2).size === turn2.length && JSON.stringify(turn2) === JSON.stringify(turn1.filter((ch) => turn2.includes(ch))), h.cards.map((c) => c.ch));
  ok('P41 首頁：有程式時不顯示「程式沒有執行」的說明，「看全部」寫出收錄的項數', !h.nojs && h.all?.text === fill(T.home.allCount, { n: 19 }) && /promos\/$/.test(h.all.href), h.all);
  ok('P41 首頁：H1 下一行寫今天有幾個品牌、幾項在期間內，裡面有還沒複核的也寫出來', h.today === fill(T.home.todayWith, { day: '12/24（四）', brands: 4, n: 15, what: T.home.withUnconfirmed }), h.today);
  ok('P41 首頁：品牌格的項數是今天在期間內的項數，加起來等於上面那一行；太久沒對照的寫「待對照」', Object.values(h.tiles).reduce((n, t) => n + (Number((t.match(/^今天 (\d+)/) || [])[1]) || 0), 0) === 15 && h.tiles.starbucks === '今天 3 項' && h.tiles.mos === fill(T.home.tilePartly, { n: 2 }) && h.tiles.louisa === T.home.tileNone && h.tiles['seven-eleven'] === T.page.jumpPending, h.tiles);
  const shops = await f.page.evaluate(() => [...document.querySelectorAll('#home-promos [data-promo]')].filter((el) => el.getClientRects().length > 0).map((el) => el.querySelector('.p-title > .p-shop')?.textContent || ''));
  ok('P41 首頁：每張卡片的標題都寫出是哪一家', shops.length === 7 && shops.every(Boolean), shops);
  await f.ctx.close();

  // 手機：和桌機列同樣的卡片（不再另外收起），第一張卡片在第一屏、至少完整看到兩張，每一筆資訊完整
  for (const colorScheme of ['light', 'dark']) {
    const m = await fresh(ON, DAY, { colorScheme });
    await go(m.page, `${ON}/`);
    const mh = await snapHome(m.page);
    ok(`P41 手機首頁（${colorScheme}）：列的卡片和順序與桌機相同`, mh.shown && JSON.stringify(mh.cards.map((c) => c.id)) === JSON.stringify(h.cards.map((c) => c.id)), mh.cards.map((c) => c.id));
    const spot = await m.page.evaluate(() => { const box = [...document.querySelectorAll('#home-promos .p-card')].filter((c) => c.checkVisibility()).map((c) => c.getBoundingClientRect()); return { y: scrollY, first: Math.round(box[0].top), full: box.filter((b) => b.top >= 0 && b.bottom <= innerHeight).length, h1: document.querySelector('h1').textContent }; });
    ok(`P41 手機首頁（${colorScheme}）：第一張活動卡在 430px 以內，第一屏至少完整看到 2 張`, spot.y === 0 && spot.first <= 430 && spot.full >= 2 && spot.h1 === T.home.h1, spot);
    const every = (sels) => m.page.evaluate((qs) => [...document.querySelectorAll('#home-promos .p-card')].filter((c) => c.checkVisibility()).every((c) => qs.every((q) => { const e = c.querySelector(q); return e && e.checkVisibility() && e.textContent.trim() !== ''; })), sels);
    const inside = ['.p-what', '.p-when', '.p-member', '.p-stores', '.p-src a', '.p-checked'];
    ok(`P41 手機首頁（${colorScheme}）：留下的每一筆收合時看得到店名、狀態、到期日、限制與條件數`, (await every(['.p-shop', '.p-status', '.p-due', '.p-limit', '.p-more > summary'])) && !(await every(inside)));
    for (const b of await m.page.locator('#home-promos .p-card:visible .p-more > summary').all()) await b.click();
    ok(`P41 手機首頁（${colorScheme}）：點開之後看得到內容、期間、會員、門市與官方來源`, await every(inside));
    for (const b of await m.page.locator('#home-promos .p-card:visible .p-more > summary').all()) await b.click();
    ok(`P41 手機首頁（${colorScheme}）：沒有橫向捲動`, await m.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'));
    const height = (page) => page.evaluate(() => document.documentElement.scrollHeight);
    const onH = await height(m.page);
    const o = await fresh(OFF, DAY, { colorScheme });
    await go(o.page, `${OFF}/`);
    const offH = await height(o.page);
    ok(`P41 手機首頁（${colorScheme}）：收合時整頁不超過 5,600px（多了活動清單，但沒有回到沒有盡頭的長頁）`, onH <= 5600, `關 ${offH} → 開 ${onH}`);
    await o.ctx.close();
    ok(`P41 手機首頁（${colorScheme}）：沒有錯誤`, m.errs.length === 0 && o.errs.length === 0, [...m.errs, ...o.errs]);
    await m.ctx.close();
  }

  const a = await fresh(ALT, DAY);
  await go(a.page, `${ALT}/`);
  const ah = await snapHome(a.page);
  ok('P41 沒有符合條件的活動時，首頁寫明今天沒有可以列的（不留空白的區塊），「看全部」照常', ah.shown && ah.cards.length === 0 && ah.empty === T.home.empty && !ah.lead && /promos\/$/.test(ah.all?.href || ''), ah);
  await a.ctx.close();

  const g = await fresh(ON, DAY, { game: '{"v":1,"on":true,"notice":1}' });
  await go(g.page, `${ON}/promos/`);
  const before = await snap(g.page);
  const storage = () => g.page.evaluate(() => JSON.stringify([Object.entries(localStorage).sort(), Object.entries(sessionStorage).sort()]));
  const store0 = await storage();
  ok('P41 篩選鈕寫「今天」加件數，螢幕閱讀器唸得到「在期間內」', (await g.page.textContent('#p-f-today')) === '今天在期間內 15' && (await g.page.evaluate(() => document.querySelector('#p-f-today .sr').getBoundingClientRect().width <= 1)) && (await g.page.getAttribute('#p-f-all', 'aria-pressed')) === 'true');
  await g.page.click('#p-f-today');
  const today = await snap(g.page);
  const shown = Object.values(today.brands).flatMap((b) => b.shown);
  ok('P41 篩選「今天在期間內」：只留今天在期間內與今天有時段限制的卡片', shown.length === 15 && Object.values(today.status).every((t) => t === T.status.today || t === T.status['today-timed']), today.status);
  ok('P41 篩選：狀態列報「顯示 n 項」，按鈕的 aria-pressed 跟著換', today.filterStatus === fill(T.page.statusToday, { n: 15 }) && (await g.page.getAttribute('#p-f-today', 'aria-pressed')) === 'true' && (await g.page.getAttribute('#p-f-all', 'aria-pressed')) === 'false', today.filterStatus);
  await g.page.click('#p-f-all');
  const all = await snap(g.page);
  ok('P41 篩選「全部」：回到原本的清單', JSON.stringify(all.brands) === JSON.stringify(before.brands) && all.filterStatus === '顯示 19 項', all.filterStatus);
  ok('P41 切換篩選不發遊戲層事件、不寫任何儲存空間', (await g.page.evaluate(() => window.__ev.length)) === 0 && (await storage()) === store0);
  await g.ctx.close();
});

// =====================================================================================================
// P42：「附近」頁的清單
// =====================================================================================================
await scenario('P42', '附近清單', async () => {
  // 開與關各開一次，展開同一列
  const f = await fresh(ON, DAY, { viewport: DESKTOP, game: '{"v":1,"on":true,"notice":1}' });
  await openNearby(f.page, ON);
  const n = await snapNearby(f.page);
  const o = await fresh(OFF, DAY, { viewport: DESKTOP, game: '{"v":1,"on":true,"notice":1}' });
  await openNearby(o.page, OFF);
  const m = await snapNearby(o.page);

  const withPromo = n.rows.filter((r) => r.promo);
  const patterns = [/^活動 \d+ 項｜.+ 今天 \d+ 項在期間內(，含 .+)?(；另有 \d+ 項.+)?。$/, /^活動待對照，不代表沒有活動。展開看說明。$/];
  ok('P42 收合列的店家活動：有活動的寫項數與一筆標題，收著沒列的寫原因', withPromo.filter((r) => /^活動 \d/.test(r.promo)).length >= 2 && withPromo.every((r) => patterns.some((p) => p.test(r.promo)) && r.promoId === `n-p-${r.ch}` && r.promoAfterH4), withPromo.map((r) => r.promo));
  // 舊算法排除有時段與限付款的（寫 2 項），和店家活動頁的「今天」（3 項）對不起來；現在算進來，並在同一行寫出幾項有限制
  ok('P42 星巴克：今天的項數和店家活動頁相同（3 項），同一行寫出其中 1 項有時段限制', n.rows.find((r) => r.ch === 'starbucks')?.promo === '活動 4 項｜鹹甜套餐 199 元（可頌＋蛋糕）等 今天 3 項在期間內，含 1 項有時段限制。', n.rows.find((r) => r.ch === 'starbucks')?.promo);
  // 定案改成收合列直接寫一筆標題（標題裡本來就可能有價格）；標題必須是已複核的，標題以外的字仍然不下結論
  const all = JSON.parse(readFileSync(join(root, FIX, 'site/promos.json'), 'utf8')).promos;
  ok('P42 那一行的標題是同品牌已複核的活動；其餘的字沒有日期、「適用」「可用」', withPromo.filter((r) => /^活動 \d/.test(r.promo)).every((r) => { const p = all.find((x) => x.channelId === r.ch && x.confirmed && r.promo.includes(`｜${x.title}`)); return p && !/適用|可用|\d{1,2}\/\d{1,2}|\d{4}/.test(r.promo.replace(p.title, '')); }), withPromo.map((r) => r.promo));
  ok('P42 不收錄、設定檔沒有的品牌沒有那一行；沒對照過的不寫件數', ['familymart', 'mcdonalds', 'cpc'].every((ch) => !n.rows.find((r) => r.ch === ch)?.promo) && !/\d/.test(n.rows.find((r) => r.ch === 'seven-eleven')?.promo || ''));
  const strip = (rows) => rows.map(({ ch, name, dist, open, cur }) => ({ ch, name, dist, open, cur }));
  ok('P42 清單的順序、圖釘、預設展開的列和關閉店家活動時完全相同', JSON.stringify(strip(n.rows)) === JSON.stringify(strip(m.rows)) && JSON.stringify(n.pins) === JSON.stringify(m.pins) && n.summary === m.summary && n.rows.length > 3, `${n.rows.map((r) => r.ch)}｜${m.rows.map((r) => r.ch)}`);

  await expand(f.page, 'starbucks');
  await expand(o.page, 'starbucks');
  const d = await f.page.evaluate(() => {
    const det = document.querySelector('#n-list .n-row[data-ch="starbucks"] .n-detail');
    const kids = [...det.children];
    const at = (pred) => kids.findIndex(pred);
    const box = det.querySelector('.n-promos');
    return {
      order: [at((k) => k.matches('.results, ul.results') || k.querySelector?.('.result')), at((k) => k.matches('.n-promos')), at((k) => k.tagName === 'H5' && k.textContent.includes('範圍內的門市'))],
      cards: [...box.querySelectorAll('.p-card')].map((c) => ({ id: c.id, heading: c.querySelector('.p-title').tagName, status: c.querySelector('[data-p-status]').textContent })),
      h5: box.querySelector('h5').textContent, lead: det.firstElementChild === box ? box.firstElementChild.textContent : '',
      all: { href: box.querySelector(':scope > p:last-child a').getAttribute('href'), text: box.querySelector(':scope > p:last-child a').textContent },
      detailsCond: [...document.querySelectorAll('.p-card details')].map((x) => x.className),
      dupIds: [...document.querySelectorAll('[id]')].map((e) => e.id).filter((id, i, list) => list.indexOf(id) !== i),
    };
  });
  ok('P42 展開區先放店家活動，再放刷卡排行，最後是「範圍內的門市」', d.order[1] === 0 && d.order[1] < d.order[0] && d.order[0] < d.order[2], d.order);
  ok('P42 展開區最多 3 張卡片（h6、id 前綴 np-、帶當天的狀態）', d.cards.length === 3 && d.cards.every((c) => c.id.startsWith('np-') && c.heading === 'H6' && c.status), d.cards);
  ok('P42 展開區最前面是固定的一句「請問門市」，接著是標題', d.h5 === '星巴克的店家活動' && d.lead === T.nearby.lead, `${d.h5}｜${d.lead}`);
  ok('P42 一般版的「看全部」連結以 #promos 結尾', /channels\/starbucks\/#promos$/.test(d.all.href) && d.all.text === '看星巴克全部 4 項活動', d.all);
  ok('P42 活動卡片裡的 <details> 沒有 cond 類別；同一頁的 id 不重複', d.detailsCond.length > 0 && d.detailsCond.every((c) => c === 'p-more') && d.dupIds.length === 0, [...d.detailsCond, ...d.dupIds]);
  const offDetail = await detailHtml(o.page, 'starbucks');
  const onDetail = await detailHtml(f.page, 'starbucks');
  const promosBox = await f.page.evaluate(() => document.querySelector('#n-pd-starbucks').outerHTML);
  ok('P42 展開區其餘的內容和關閉店家活動時逐字相同（只多了店家活動那一段）', onDetail.includes(promosBox) && onDetail.replace(promosBox, '') === offDetail && !offDetail.includes('n-promos'));

  // 遊戲層：展開同一列之後記的東西完全相同；之後展開活動卡片、點活動的連結都不發事件
  const game = (p) => p.evaluate(() => localStorage.getItem('luopan.game'));
  await f.page.waitForTimeout(500);
  await o.page.waitForTimeout(500);
  const [gOn, gOff] = [await game(f.page), await game(o.page)];
  ok('P42 遊戲層：開與關店家活動時，展開同一列之後 luopan.game 完全相同', gOn === gOff && gOn !== '{"v":1,"on":true,"notice":1}', `${String(gOn).slice(0, 120)}｜${String(gOff).slice(0, 120)}`);
  const evBefore = await f.page.evaluate(() => window.__ev.slice());
  await f.page.locator('#n-pd-starbucks details.p-more > summary').first().click();
  const opened = await f.page.evaluate(() => document.querySelector('#n-pd-starbucks details.p-more').open);
  for (const sel of ['#n-pd-starbucks .p-src a', '#n-pd-starbucks > p:last-child a']) {
    await f.page.evaluate((s) => { const a = document.querySelector(s); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); }, sel);
  }
  await f.page.waitForTimeout(400);
  const evAfter = await f.page.evaluate(() => window.__ev.slice());
  ok('P42 遊戲層：展開活動卡片、點活動的連結，都沒有 luopan:* 事件，luopan.game 沒有變', opened && JSON.stringify(evAfter) === JSON.stringify(evBefore) && (await game(f.page)) === gOn, `${evBefore}｜${evAfter}`);
  ok('P42 展開一列時既有的 luopan:place 事件照舊（開與關一樣）', evBefore.includes('luopan:place') && JSON.stringify(evBefore) === JSON.stringify(await o.page.evaluate(() => window.__ev.slice())), evBefore);
  ok('P42 沒有錯誤、沒有站外請求；關閉時沒有抓 data/promos.json', f.errs.length === 0 && o.errs.length === 0 && f.external.length === 0 && o.external.length === 0 && f.reqs.filter((r) => r.endsWith('/data/promos.json')).length === 1 && !o.reqs.some((r) => r.includes('promos.json')), [...f.errs, ...o.errs, ...f.external]);
  await f.ctx.close();
  await o.ctx.close();

  // data/promos.json 回 500
  const e = await fresh(ON, DAY);
  await e.page.route('**/data/promos.json', (r) => r.fulfill({ status: 500, contentType: 'text/plain', body: 'error' }));
  await openNearby(e.page, ON);
  const en = await snapNearby(e.page);
  await expand(e.page, 'starbucks');
  const ed = await e.page.evaluate(() => { const el = document.querySelector('#n-pd-starbucks'); return el ? { text: el.textContent, link: el.querySelector('a')?.getAttribute('href') || '', cards: el.querySelectorAll('.p-card').length } : null; });
  ok('P42 資料檔回 500：收合列沒有店家活動那一行', en.rows.length === n.rows.length && en.rows.every((r) => !r.promo));
  ok('P42 資料檔回 500：展開區是載入失敗的說明加店家活動頁連結', ed && ed.text === `${T.nearby.loadFailed}${T.nearby.pageLink}` && /promos\/$/.test(ed.link) && ed.cards === 0, ed);
  ok('P42 資料檔回 500：清單上方寫明資料沒有載到，不出現「只看有活動的」', (await e.page.textContent('#n-only-note')) === T.nearby.loadFailed && await e.page.locator('#n-only-note').isVisible() && !(await e.page.locator('#n-only-row').isVisible()));
  await expand(e.page, 'pxmart');
  ok('P42 資料檔回 500：清單其餘功能正常（順序相同、其他列照常展開、排行還在）', JSON.stringify(strip(en.rows)) === JSON.stringify(strip((await fresh(OFF, DAY).then(async (x) => { await openNearby(x.page, OFF); const s = await snapNearby(x.page); await x.ctx.close(); return s; })).rows)) && (await row(e.page, 'pxmart').locator('.n-detail .result').count()) > 0 && e.errs.length === 0, e.errs);
  await e.ctx.close();

  // 資料檔晚 6 秒才回
  const l = await fresh(ON, DAY);
  let release;
  const gate = new Promise((r) => { release = r; });
  await l.page.route('**/data/promos.json', async (r) => { await gate; await r.continue(); });
  await openNearby(l.page, ON, { wait: 'domcontentloaded' });
  const early = await snapNearby(l.page);
  await expand(l.page, 'starbucks');
  const earlyBox = await l.page.evaluate(() => !!document.querySelector('#n-pd-starbucks'));
  ok('P42 資料檔還沒回來：清單先正常出現，沒有店家活動那一行與那一段', early.rows.length === n.rows.length && early.rows.every((r) => !r.promo) && !earlyBox);
  release();
  await l.page.waitForSelector('#n-p-starbucks', { timeout: 15000 });
  await l.page.waitForTimeout(300);
  const late = await snapNearby(l.page);
  ok('P42 資料到達後補上那一行，已展開的列維持展開、展開區補上店家活動', late.rows.find((r) => r.ch === 'starbucks').open && late.rows.find((r) => r.ch === 'starbucks').promo !== '' && (await l.page.locator('#n-pd-starbucks .p-card').count()) === 3 && JSON.stringify(strip(late.rows).map((r) => r.ch)) === JSON.stringify(strip(early.rows).map((r) => r.ch)), late.rows.map((r) => `${r.ch}:${r.open}`));
  ok('P42 資料晚到：沒有錯誤', l.errs.length === 0, l.errs);
  await l.ctx.close();
});

// =====================================================================================================
// P43：版面（橫向捲動、頁首高度、地圖可見高度、深色對比）
// =====================================================================================================
await scenario('P43', '版面', async () => {
  const f = await fresh(ON, DAY);
  for (const path of ['promos/', '', 'channels/starbucks/', 'channels/costco/', 'about/']) {
    await go(f.page, `${ON}/${path}`);
    const w = await f.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, wide: [...document.querySelectorAll('.p-card, .p-facts, .p-brand, #home-promos')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).length }));
    ok(`P43 390 像素寬：${path || '首頁'} 沒有橫向捲動`, w.sw <= w.iw + 1 && w.wide === 0, w);
  }
  await go(f.page, `${ON}/promos/`);
  const table = await f.page.evaluate(() => {
    const wrap = document.querySelector('#promo-coverage .table-wrap');
    const first = document.querySelector('#promo-coverage tbody tr');
    const cells = [...first.children].map((c) => { const r = c.getBoundingClientRect(); return { w: Math.round(r.width), label: getComputedStyle(c, '::before').content }; });
    return { scroll: wrap.scrollWidth - wrap.clientWidth, head: document.querySelector('#promo-coverage thead').getClientRects().length, cells, wrapW: wrap.clientWidth };
  });
  ok('P43 390 像素寬：收錄範圍的表格一個品牌疊成一塊，不用橫向捲動，短欄位用欄名當小標', table.scroll <= 1 && table.head === 0 && table.cells[1].w > table.wrapW * 0.9 && table.cells[2].label === '"最後對照"' && table.cells[3].label === '"目前項數"' && table.cells[2].w < table.wrapW * 0.6, table);
  const mapH = (page) => page.evaluate(() => document.querySelector('#n-map').getBoundingClientRect().height);
  const seen = (page) => page.evaluate(() => { const r = document.querySelector('#n-map').getBoundingClientRect(); return Math.round(Math.min(r.bottom, window.innerHeight) - r.top); });
  await go(f.page, `${ON}/nearby/`);
  const mapOn = await mapH(f.page);
  const seenOn = await seen(f.page);
  await f.ctx.close();
  const o = await fresh(OFF, DAY);
  await go(o.page, `${OFF}/nearby/`);
  const mapOff = await mapH(o.page);
  const seenOff = await seen(o.page);
  await o.ctx.close();
  ok('P43 手機「附近」頁：地圖高度不低於關閉店家活動時；開著與關著第一屏都看得到至少 200 像素高的地圖', mapOn >= mapOff && mapOn >= 200 && seenOn >= 200 && seenOff >= 200, `${mapOn}／${mapOff}／${seenOn}／${seenOff}`);

  const header = async (origin) => {
    const d = await fresh(origin, DAY, { viewport: DESKTOP });
    await go(d.page, `${origin}/`);
    const v = await d.page.evaluate(() => ({ h: document.querySelector('.site-header').getBoundingClientRect().height, tops: [...new Set([...document.querySelectorAll('#site-nav > a, .nav-toggle')].map((a) => Math.round(a.getBoundingClientRect().top)))], main: [...document.querySelectorAll('#site-nav > a, .nav-toggle')].filter((a) => a.getClientRects().length).map((a) => a.textContent).join('｜'), n: document.querySelectorAll('#site-nav a').length, toggle: document.querySelector('.theme-toggle').getBoundingClientRect().right <= window.innerWidth }));
    await d.ctx.close();
    return v;
  };
  const [hOn, hOff] = [await header(ON), await header(OFF)];
  ok('P43 1280 像素寬：頁首高度和關閉店家活動時相同，主選單四個入口沒有換行；關閉時只少「店家活動」一項', hOn.h === hOff.h && hOn.tops.length === 1 && hOn.main === '店家活動｜附近｜刷哪張卡｜更多' && hOff.main === '附近｜刷哪張卡｜更多' && hOn.n === 12 && hOff.n === 11 && hOn.toggle, `${JSON.stringify(hOn)}｜${JSON.stringify(hOff)}`);

  for (const scheme of ['dark', 'light']) {
    const d = await fresh(ON, DAY, { colorScheme: scheme });
    await go(d.page, `${ON}/channels/starbucks/`);
    const c = await d.page.evaluate(`(() => {
      const contrast = ${CONTRAST};
      const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (b && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(b)) return b; } return 'rgb(255, 255, 255)'; };
      const of = (sel) => { const el = document.querySelector(sel); return el ? Math.round(contrast(getComputedStyle(el).color, bgOf(el)) * 100) / 100 : null; };
      return {
        promo: { title: of('.p-card .p-title'), what: of('.p-card .p-what'), when: of('.p-card .p-when'), status: of('.p-card .p-status'), mech: of('.p-card .p-mech'), member: of('.p-card .p-member'), pay: of('.p-card .p-pay'), cond: of('.p-card ul.p-cond li'), link: of('.p-card .p-src a'), checked: of('.p-card .p-checked'), note: of('.p-brand-note'), nojsOrAging: of('.p-aging') },
        existing: { title: of('#r-card-list .result h3, #r-card-list .result .result-title, #r-card-list .result a'), body: of('#r-card-list .result p'), muted: of('#r-card-list .result .muted, .muted') },
      };
    })()`);
    const values = Object.values(c.promo).filter((v) => v !== null);
    const baseline = Math.min(...Object.values(c.existing).filter((v) => v !== null));
    ok(`P43 ${scheme === 'dark' ? '深色' : '淺色'}主題：活動卡片的文字對比都在 4.5 以上，而且不低於既有卡片最低的那一項`, values.length >= 10 && values.every((v) => v >= 4.5) && Math.min(...values) >= Math.min(baseline, 4.5), c);
    await d.ctx.close();
  }
});

// =====================================================================================================
// P44：失效情境
// =====================================================================================================
await scenario('P44', '失效情境', async () => {
  const f = await fresh(ON, '2026-12-27');
  await f.page.route(/\/assets\/promos\.js/, (r) => r.abort());
  await go(f.page, `${ON}/promos/`);
  const s = await snap(f.page);
  const v = await f.page.evaluate(() => {
    const vis = (el) => !!el && el.getClientRects().length > 0;
    return { js: document.documentElement.classList.contains('js'), nav: [...document.querySelectorAll('#site-nav a')].filter(vis).length, filter: vis(document.querySelector('#p-filter')), toggle: vis(document.querySelector('.nav-toggle')), coverage: vis(document.querySelector('#promo-coverage table')) };
  });
  ok('P44 promos.js 載入失敗：「程式沒有執行」的說明仍然看得見，卡片照建置時的樣子全部列著', s.nojs.length === 1 && s.nojs[0] === true && s.brands.starbucks.shown.length === 4 && Object.values(s.status).every((t) => t === ''), s.nojs);
  ok('P44 promos.js 載入失敗：只影響店家活動（不顯示按了沒反應的篩選鈕），頁面其他功能照常，內容照常可讀', v.js && !v.filter && v.toggle && v.coverage, v);
  await go(f.page, `${ON}/channels/starbucks/`);
  const c = await f.page.evaluate(() => {
    const vis = (el) => !!el && el.getClientRects().length > 0;
    return { nojs: vis(document.querySelector('#promos [data-p-nojs]')), results: document.querySelectorAll('#r-card-list .result').length, answer: vis(document.querySelector('#r-answer')), finder: vis(document.querySelector('#finder')) };
  });
  ok('P44 promos.js 載入失敗：通路頁的說明也在，查詢器、排行與一行答案照常', c.nojs && c.results > 0 && c.answer && c.finder, c);
  await go(f.page, `${ON}/`);
  const h = await snapHome(f.page);
  ok('P44 promos.js 載入失敗：首頁不列沒收過的卡片，「看全部店家活動」照常連得到，品牌格不印數字', !h.shown && h.cards.length === 0 && h.all?.text === T.home.all && /promos\/$/.test(h.all.href) && h.today === T.home.note && Object.values(h.tiles).every((t) => !/\d/.test(t)), h);
  await f.ctx.close();

  // 沒有 JavaScript
  const n = await fresh(ON, DAY, { js: false });
  await n.page.goto(`${ON}/promos/`, { waitUntil: 'load' });
  const ns = await n.page.evaluate(() => { const vis = (el) => !!el && el.getClientRects().length > 0; return { nojs: vis(document.querySelector('[data-p-nojs]')), cards: [...document.querySelectorAll('[data-promo]')].filter(vis).length, filter: vis(document.querySelector('#p-filter')), status: [...document.querySelectorAll('[data-p-status]')].filter(vis).length, aging: vis(document.querySelector('#p-b-louisa .p-aging')), stale: vis(document.querySelector('#p-b-starbucks .p-stale')), nav: [...document.querySelectorAll('#site-nav a')].filter(vis).length }; });
  ok('沒有 JavaScript：店家活動頁的卡片與說明都在，沒有狀態用語與篩選鈕，主選單看得見 11 項（示範建置有「附近」頁）', ns.nojs && ns.cards === 19 && !ns.filter && ns.status === 0 && ns.nav === 11, ns);
  // 沒有 JavaScript 也能點開卡片、用品牌跳轉列；收合時的限制與短標都在
  await n.page.click('#p-starbucks-20261202-n5542 .p-more > summary');
  const no = await n.page.evaluate(() => ({ open: document.querySelector('#p-starbucks-20261202-n5542 .p-src a').checkVisibility(), other: document.querySelector('#p-starbucks-20261224-n5601 .p-src a').checkVisibility(), jump: document.querySelector('#p-brands').checkVisibility(), off: document.querySelector('#p-b-costco').checkVisibility(), limits: [...document.querySelectorAll('.p-card')].every((c) => (c.querySelector('.p-limit') || c.querySelector('.p-pay')).checkVisibility()), reset: document.querySelector('#p-f-reset').checkVisibility() }));
  ok('沒有 JavaScript：卡片點得開（一次開一張）、品牌跳轉列與沒收錄的品牌都在、每張收合時都有限制說明', no.open && !no.other && no.jump && no.off && no.limits && !no.reset, no);
  ok('沒有 JavaScript：建置當下就成立的加註直接顯示，其餘預先印好的說明不顯示', ns.aging && !ns.stale, ns);
  await n.page.goto(`${ON}/`, { waitUntil: 'load' });
  const nh = await n.page.evaluate(() => { const vis = (el) => !!el && el.getClientRects().length > 0; const a = document.querySelector('#home-promos-all a'); return { home: vis(document.querySelector('#home-promos')), link: vis(a) && a.getAttribute('href'), today: document.querySelector('#p-today').textContent, tiles: [...document.querySelectorAll('#p-home-brands a')].filter(vis).map((e) => e.textContent) }; });
  ok('沒有 JavaScript：首頁不列活動卡，「看全部店家活動」與品牌格都在，不印會過期的項數', !nh.home && /promos\/$/.test(nh.link || '') && nh.today === T.home.note && nh.tiles.length === 6 && nh.tiles.every((t) => !/\d+ 項/.test(t)), nh);
  await n.ctx.close();

  // initPromos 自己出錯：不影響其他功能，說明留著
  const b = await fresh(ON, DAY);
  await b.page.route(/\/assets\/promo-core\.js/, async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, body: (await res.text()).replace('export function liveToday(', 'export function liveToday() { throw new Error("測試：故意出錯"); }\nfunction liveTodayOriginal(') });
  });
  await go(b.page, `${ON}/promos/`);
  const bs = await snap(b.page);
  const bv = await b.page.evaluate(() => ({ js: document.documentElement.classList.contains('js'), app: document.documentElement.dataset.app || '' }));
  ok('P44 initPromos 執行時出錯：說明仍然看得見，頁面其他功能正常（主要的程式照常啟動）', bs.nojs[0] === true && bv.js && bv.app !== '' && bs.brands.starbucks.shown.length === 4, { ...bv, nojs: bs.nojs });
  await go(b.page, `${ON}/channels/starbucks/`);
  await b.page.waitForSelector('#finder');
  ok('P44 initPromos 執行時出錯：通路頁的查詢器照常運作', await b.page.evaluate(() => { const el = document.querySelector('#finder'); return !!el && el.getClientRects().length > 0 && document.querySelectorAll('#r-card-list .result').length > 0; }));
  await b.ctx.close();

  // 關閉狀態的建置：不抓資料檔、展開列沒有店家活動的東西
  const o = await fresh(OFF, DAY);
  await openNearby(o.page, OFF);
  await expand(o.page, 'starbucks');
  const od = await detailHtml(o.page, 'starbucks');
  const ob = await o.page.evaluate(() => ({ promos: document.body.dataset.promos || '', nPromo: document.querySelectorAll('.n-promo, .n-promos, .p-card, [data-p-brand], #home-promos').length, nav: [...document.querySelectorAll('#site-nav a')].length }));
  ok('P44 關閉狀態：請求紀錄裡沒有 data/promos.json', !o.reqs.some((r) => r.includes('promos.json')), o.reqs.filter((r) => /promo/.test(r)));
  ok('P44 關閉狀態：店家活動的四個程式檔一個都沒下載', !o.reqs.some((r) => /\/assets\/promo/.test(r)), o.reqs.filter((r) => /promo/.test(r)));
  ok('P44 關閉狀態：頁面上沒有任何店家活動的元素，主選單 11 項（比開著時少一項），展開區沒有多出東西', ob.promos === '' && ob.nPromo === 0 && ob.nav === 11 && od.length > 200 && !/n-promo|p-card/.test(od), ob);
  await o.page.goto(`${OFF}/promos/`, { waitUntil: 'load' });
  ok('P44 關閉狀態：沒有店家活動頁', (await o.page.textContent('body')).includes('not found') || (await o.page.title()).includes('找不到'));
  ok('P44 關閉狀態：沒有錯誤', o.errs.length === 0, o.errs);
  await o.ctx.close();
});

// =====================================================================================================
// 查核後補的檢查（R1 到 R8）
// =====================================================================================================
const fireDay = (page, iso) => page.clock.setFixedTime(new Date(`${iso}T04:00:00Z`)).then(() => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))));
const perBrand = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#p-list [data-p-brand]')].map((s) => [s.dataset.ch, {
  cards: [...s.querySelectorAll('[data-promo]')].filter((c) => c.getClientRects().length).length,
  count: s.querySelector('[data-p-listed]')?.getClientRects().length ? s.querySelector('[data-p-count]').textContent : null,
  cov: document.querySelector(`[data-p-cov="${s.dataset.ch}"]`)?.textContent ?? null,
}])));

// R1：頁面開著跨過午夜
await scenario('R1', '頁面開著換了日期', async () => {
  const SINGLE = 'p-starbucks-20261224-n5601'; // 12/24 當天的單日活動
  const f = await fresh(ON, DAY);
  await go(f.page, `${ON}/promos/`);
  await f.page.click('#p-f-today');
  const before = await snap(f.page);
  await fireDay(f.page, '2026-12-25');
  const after = await snap(f.page);
  const b = await perBrand(f.page);
  ok('R1 換日（回到分頁）：前一天的單日活動收起，不再寫「今天在期間內」', before.status[SINGLE] === T.status.today && !(SINGLE in after.status) && after.brands.starbucks.shown.length === 2, after.brands.starbucks.shown);
  ok('R1 換日：使用者選的篩選還在，狀態列、品牌項數與收錄範圍的項數跟著更新', (await f.page.getAttribute('#p-f-today', 'aria-pressed')) === 'true' && before.filterStatus === fill(T.page.statusToday, { n: 15 }) && after.filterStatus === fill(T.page.statusToday, { n: 14 }) && b.starbucks.count === fill(T.page.countFiltered, { n: 2, all: 3 }) && b.starbucks.cov === '3' && Object.values(after.status).every((t) => t === T.status.today || t === T.status['today-timed']), `${after.filterStatus}｜${JSON.stringify(b.starbucks)}`);
  // 日期不會倒退：裝置時鐘調回前一天也不把收起的救回來
  await fireDay(f.page, '2026-12-24');
  ok('R1 換日之後時鐘調回前一天：收起的卡片不會回來', !((await snap(f.page)).brands.starbucks.shown.includes(SINGLE)));
  ok('R1 換日：沒有錯誤', f.errs.length === 0, f.errs);
  await f.ctx.close();

  // 首頁區塊與附近清單
  const h = await fresh(ON, DAY, { viewport: DESKTOP });
  await openNearby(h.page, ON);
  await expand(h.page, 'starbucks');
  const hh = await fresh(ON, DAY, { viewport: DESKTOP });
  await go(hh.page, `${ON}/`);
  const home0 = await snapHome(hh.page);
  const line0 = await h.page.textContent('#n-p-starbucks');
  await h.page.evaluate(() => { for (const d of document.querySelectorAll('#n-pd-starbucks details.p-more')) d.open = true; });
  await h.page.focus('#n-pd-starbucks .p-card:last-of-type .p-src a');
  await h.page.waitForTimeout(900); // 捲動有動畫，等它停
  await fireDay(h.page, '2026-12-25');
  await h.page.waitForTimeout(900);
  await fireDay(hh.page, '2026-12-25');
  await hh.page.waitForTimeout(900);
  const home1 = await snapHome(hh.page);
  const near1 = await h.page.evaluate(() => ({
    line: document.querySelector('#n-p-starbucks')?.textContent || '', ids: [...document.querySelectorAll('#n-pd-starbucks .p-card')].map((c) => c.id),
    status: [...document.querySelectorAll('#n-pd-starbucks [data-p-status]')].map((x) => x.textContent),
    focus: document.activeElement?.closest('.n-promos')?.id || '', inView: (() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })(),
    open: document.querySelector('.n-row[data-ch="starbucks"] .n-row-btn').getAttribute('aria-expanded'),
  }));
  ok('R1 換日：首頁區塊重新挑過，沒有前一天的單日活動，留下的都是今天在期間內的', home0.cards.some((c) => c.id === `h${SINGLE}`) && home1.shown && !home1.cards.some((c) => c.id === `h${SINGLE}`) && home1.cards.every((c) => c.status === T.status.today || c.status === T.status['today-timed']), home1.cards.map((c) => c.id));
  ok('R1 換日：附近清單的件數與展開區依新的日期重算', line0 === '活動 4 項｜鹹甜套餐 199 元（可頌＋蛋糕）等 今天 3 項在期間內，含 1 項有時段限制。' && near1.line === '活動 3 項｜鹹甜套餐 199 元（可頌＋蛋糕）等 今天 2 項在期間內，含 1 項有時段限制。' && !near1.ids.includes(`n${SINGLE}`) && near1.status.every((t) => t) && near1.open === 'true', near1);
  ok('R1 換日的重畫：焦點留在店家活動那一段裡、在畫面內', near1.focus === 'n-pd-starbucks' && near1.inView, near1);
  ok('R1 換日：沒有錯誤', h.errs.length === 0 && hh.errs.length === 0, [...h.errs, ...hh.errs]);
  await hh.ctx.close();
  await h.ctx.close();

  // 一直開在前景的分頁（沒有任何事件）：計時器每分鐘看一次
  const ctx = await browser.newContext({ viewport: MOBILE, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  await ctx.route((url) => url.origin !== ON, (route) => route.abort());
  const page = await ctx.newPage();
  await page.clock.install({ time: new Date('2026-12-24T15:59:00Z') }); // 台灣 12/24 23:59
  await page.goto(`${ON}/promos/`, { waitUntil: 'networkidle' });
  const t0 = await page.evaluate((id) => document.querySelector(`#${id} [data-p-status]`).textContent, SINGLE);
  await page.clock.fastForward('02:00:00'); // 台灣 12/25 01:59
  const t1 = await page.evaluate((id) => ({ hidden: document.querySelector(`#${id}`).hidden, text: document.querySelector(`#${id} [data-p-status]`).textContent }), SINGLE);
  ok('R1 分頁一直開著跨過午夜（沒有任何事件）：單日活動也會收起', t0 === T.status.today && t1.hidden && t1.text === '', t1);
  await ctx.close();
});

// R2：列印
await scenario('R2', '列印', async () => {
  const f = await fresh(ON, DAY, { viewport: DESKTOP });
  await go(f.page, `${ON}/`);
  await f.page.waitForSelector('#home-promos:not([hidden])');
  const seen = () => f.page.evaluate(() => ({ block: document.querySelector('#home-promos').getClientRects().length > 0, today: [...document.querySelectorAll('main h2, main p, main span')].filter((e) => e.getClientRects().length && e.closest('#home-promos, .p-card') && /今天/.test(e.textContent)).map((e) => e.textContent.slice(0, 20)) }));
  const screen = await seen();
  await f.page.emulateMedia({ media: 'print' });
  const print = await seen();
  ok('R2 列印首頁：「今天在期間內的活動」整段不印，紙上沒有只在當天成立的話', screen.block && screen.today.length > 0 && !print.block && print.today.length === 0, print);
  await f.page.emulateMedia({ media: 'screen' });

  await go(f.page, `${ON}/promos/`);
  await f.page.click('#p-f-today');
  const shown = () => f.page.evaluate(() => ({ cards: [...document.querySelectorAll('[data-promo]')].filter((c) => c.getClientRects().length).length, status: [...document.querySelectorAll('.p-status, #p-status, #p-filter, .p-nojs')].filter((e) => e.getClientRects().length).length, pressed: document.querySelector('#p-f-today').getAttribute('aria-pressed') }));
  const filtered = await shown();
  await f.page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await f.page.emulateMedia({ media: 'print' });
  const printed = await shown();
  const counts = await perBrand(f.page);
  await f.page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await f.page.emulateMedia({ media: 'screen' });
  const back = await shown();
  ok('R2 篩選「今天在期間內」之後列印：印的是全部（紙上看不出篩選過），狀態用語與篩選鈕不印', filtered.cards === 15 && printed.cards === 19 && printed.status === 0 && counts.starbucks.count === '4' && counts.starbucks.cards === 4, `${JSON.stringify(printed)}｜${JSON.stringify(counts.starbucks)}`);
  ok('R2 印完回到原本選的篩選', back.cards === 15 && back.pressed === 'true', back);
  ok('R2 列印：沒有錯誤', f.errs.length === 0, f.errs);
  await f.ctx.close();
});

// R3：項數（篩選、收錄範圍表）與全站空狀態
await scenario('R3', '項數與全站空狀態', async () => {
  const f = await fresh(ON, DAY);
  await go(f.page, `${ON}/promos/`);
  const all = await perBrand(f.page);
  await f.page.click('#p-f-today');
  const today = await perBrand(f.page);
  // 「全部」時只寫項數；篩選時寫「符合 n 項，共 m」，n 是看得見的張數，m 和收錄範圍表的項數相同
  const agree = (v, on = false) => Object.values(v).every((b) => b.count === null || b.count === (on ? fill(T.page.countFiltered, { n: b.cards, all: b.cov }) : String(b.cards)));
  ok('R3 篩選「今天在期間內」：每個品牌標題下的項數等於底下看得見的張數，並寫出全部幾項', agree(all) && agree(today, true) && today.starbucks.cards === 3 && today.pxmart.cards === 7 && today.cosmed.cards === 3 && all.starbucks.count === '4', today);
  ok('R3 篩選不影響收錄範圍表的「目前項數」', today.starbucks.cov === '4' && today.pxmart.cov === '8' && today.cosmed.cov === '5', today);
  await f.page.click('#p-f-all');
  ok('R3 切回「全部」：項數回到原本的數字', JSON.stringify(await perBrand(f.page)) === JSON.stringify(all));
  await f.ctx.close();

  for (const [day, want] of [['2026-12-27', { starbucks: '3', pxmart: '7', mos: '2', cosmed: '5' }], ['2026-12-28', { starbucks: '0', pxmart: '0', mos: '0', cosmed: '0' }]]) {
    const g = await fresh(ON, day);
    await go(g.page, `${ON}/promos/`);
    const v = await perBrand(g.page);
    ok(`R3 ${day.slice(5).replace('-', '/')}：收錄範圍表的「目前項數」跟著品牌區塊（${day.endsWith('28') ? '整個品牌收起時是 0' : '卡片過期後減少'}）`, Object.entries(want).every(([ch, n]) => v[ch].cov === n && (v[ch].count === null ? v[ch].cards === 0 : v[ch].count === n)), v);
    await g.ctx.close();
  }

  // 全站空狀態：真的一筆都沒有才顯示；有品牌只是收著沒列就不顯示
  const e = await fresh(EMPTY, DAY);
  await go(e.page, `${EMPTY}/promos/`);
  const e0 = await snap(e.page);
  ok('R3 一筆活動都沒有（品牌都對照過或從沒對照過）：顯示全站的空狀態', e0.empty && e0.brands.starbucks.none && !e0.brands.starbucks.stale, e0.brands.starbucks);
  await e.ctx.close();
  const e2 = await fresh(EMPTY, '2026-12-26');
  await go(e2.page, `${EMPTY}/promos/`);
  const e1 = await snap(e2.page);
  ok('R3 同一份產物在 12/26（路易莎滿 4 天沒對照而收起）：不顯示全站的空狀態', !e1.empty && e1.brands.louisa.stale, e1.brands.louisa);
  await e2.ctx.close();
  const n = await fresh(EMPTY, DAY, { js: false });
  await go(n.page, `${EMPTY}/promos/`);
  ok('R3 沒有 JavaScript：一筆都沒有時靜態頁就顯示空狀態', await n.page.evaluate(() => document.querySelector('#p-empty').getClientRects().length > 0));
  await n.ctx.close();
});

// R4：連結的名稱、觸控範圍、狀態標籤折行、強制色彩
await scenario('R4', '無障礙', async () => {
  const f = await fresh(ON, DAY);
  await go(f.page, `${ON}/promos/`);
  // 收合時螢幕閱讀器唸得到的是收合鈕：名稱以看得見的字開頭、後面帶活動標題
  const sums = await f.page.evaluate(() => [...document.querySelectorAll('.p-card .p-more > summary')].map((e) => e.getAttribute('aria-labelledby').split(' ').map((id) => document.getElementById(id).textContent).join(' ')));
  ok('R4 收合鈕的名稱以「條件 n 項」開頭、後面帶活動標題，19 個都不一樣', sums.length === 19 && new Set(sums).size === 19 && sums.every((x) => /^(條件 \d+ 項・官方來源|看內容與官方來源).* .+/.test(x)), sums.slice(0, 3));
  await f.page.evaluate(() => { for (const d of document.querySelectorAll('.p-card details')) d.open = true; });
  const names = (await f.page.locator('#p-list').ariaSnapshot()).split('\n').map((l) => (l.match(/- link "((?:[^"\\]|\\.)*)"/) || [])[1]).filter(Boolean);
  const src = names.filter((x) => x.startsWith('官方來源：'));
  const lists = names.filter((x) => x.startsWith('官方門市名單'));
  ok('R4 官方來源連結的名稱以看得見的字開頭、後面帶活動標題，19 個都不一樣', src.length === 19 && new Set(src).size === 19 && src.every((x) => /^官方來源：.+官方(活動頁|文件（PDF）) ↗ .+/.test(x)), src.slice(0, 3));
  ok('R4 官方門市名單連結的名稱也帶活動標題', lists.length > 0 && new Set(lists).size === lists.length && lists.every((x) => /^官方門市名單 ↗ .+/.test(x)), lists);
  const visible = await f.page.evaluate(() => [...document.querySelectorAll('.p-card .p-src a')].every((a) => /^官方來源：/.test(a.textContent) && !a.hasAttribute('aria-label')));
  ok('R4 看得見的連結文字沒有變', visible);

  // 觸控範圍：獨立成行或接在句尾的連結至少 44 像素高，而且彼此不重疊。
  // 接在句尾的連結用看不見的 ::after 把範圍往上下撐開（行距不變），所以量的是「元素加上 ::after」的範圍，
  // 並且實際在範圍的上緣與下緣各點一下（elementFromPoint），確認點得到的真的是這個連結
  const targets = async (page, scope) => page.evaluate((sel) => {
    const els = [...document.querySelectorAll(sel)].flatMap((box) => [...box.querySelectorAll('a[href], button, summary')]).filter((e) => e.checkVisibility());
    const rect = (e) => {
      const r = e.getBoundingClientRect();
      const after = getComputedStyle(e, '::after');
      const grow = after.content !== 'none' && after.position === 'absolute' ? { up: -parseFloat(after.top) || 0, down: -parseFloat(after.bottom) || 0 } : { up: 0, down: 0 };
      return { el: e, top: r.top - grow.up + scrollY, bottom: r.bottom + grow.down + scrollY, left: r.left, right: r.right, h: Math.round((r.height + grow.up + grow.down) * 10) / 10, name: `${e.tagName}:${e.textContent.trim().slice(0, 14)}` };
    };
    const all = els.map(rect);
    const overlap = [];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) { const a = all[i], b = all[j]; if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlap.push(`${a.name}×${b.name}`); }
    // 實際點得到：捲到畫面中間（不要動畫），在範圍上緣與下緣往內 1 像素各取一點
    const missed = [];
    const html = document.documentElement;
    const was = html.style.scrollBehavior;
    html.style.scrollBehavior = 'auto';
    void getComputedStyle(html).scrollBehavior; // 先讓上一行生效，不然第一次捲動仍然有動畫、量到捲動前的位置
    for (const t of all) {
      window.scrollTo(0, Math.max(0, (t.top + t.bottom) / 2 - innerHeight / 2));
      const x = t.el.tagName === 'BUTTON' ? (t.left + t.right) / 2 : Math.min(t.right - 2, t.left + 6); // 膠囊形的按鈕，角落本來就不在按鈕裡
      for (const y of [t.top - scrollY + 1, t.bottom - scrollY - 1]) { const hit = document.elementFromPoint(x, y); if (!hit || !(hit === t.el || t.el.contains(hit))) missed.push(`${t.name}@${Math.round(y)}→${hit ? hit.tagName + '.' + hit.className : 'null'}`); }
    }
    window.scrollTo(0, 0);
    html.style.scrollBehavior = was;
    return { small: all.filter((r) => r.h < 44).map((r) => `${r.name}=${r.h}`), n: all.length, overlap, missed };
  }, scope);
  const fine = (v, min) => v.n >= min && v.small.length === 0 && v.overlap.length === 0 && v.missed.length === 0;
  // 卡片收合與展開都量一次；收錄範圍表在頁底的收合區裡，量之前先打開
  const fold = (page, open) => page.evaluate((v) => { for (const d of document.querySelectorAll('.p-card details, #p-more')) d.open = v; }, open);
  await fold(f.page, false);
  const shut = await targets(f.page, '#p-filter, #p-list, #p-off, main > #p-more');
  ok('R4 店家活動頁（卡片收合）：篩選鈕、收合鈕、刷卡連結與沒收錄品牌的連結都至少 44 像素高（實際點得到），彼此不重疊', fine(shut, 4 + 19 + 6 + 3 + 1), shut);
  await fold(f.page, true);
  const pg = await targets(f.page, '#p-list, #promo-coverage');
  ok('R4 店家活動頁：官方來源、官方活動入口、門市名單、收錄範圍表的連結都至少 44 像素高（實際點得到），彼此不重疊', fine(pg, 19 + 19 + 9), pg);
  await f.ctx.close();
  const s = await fresh(ON, '2026-12-28');
  await go(s.page, `${ON}/promos/`);
  const st = await targets(s.page, '#p-list');
  ok('R4 品牌收起時，說明裡的官方活動入口連結至少 44 像素高', fine(st, 6), st);
  await s.ctx.close();
  for (const [name, vp] of [['390', MOBILE], ['1280', DESKTOP]]) {
    const h = await fresh(ON, DAY, { viewport: vp });
    await openNearby(h.page, ON);
    await expand(h.page, 'starbucks');
    await fold(h.page, true);
    const np = await targets(h.page, '#n-pd-starbucks');
    await go(h.page, `${ON}/`);
    await fold(h.page, true);
    const hp = await targets(h.page, '#home-promos, #home-promos-all, #nearby');
    ok(`R4 ${name} 像素寬：首頁區塊（含「看全部」與「附近」的入口）與附近展開區的店家活動連結至少 44 像素高，彼此不重疊`, fine(hp, 7 * 2 + 2) && fine(np, 3 * 2 + 1), [hp, np]);
    const c = await fresh(ON, DAY, { viewport: vp });
    await go(c.page, `${ON}/channels/starbucks/`);
    await fold(c.page, true);
    const cp = await targets(c.page, '#promos');
    ok(`R4 ${name} 像素寬：通路頁那一段的連結至少 44 像素高，彼此不重疊`, fine(cp, 4 * 2 + 1), cp);
    await c.ctx.close();
    await h.ctx.close();
  }

  // 狀態用語是行內的字：根字級放大到 200%、320 像素寬時，跟著折行，收合時的每一塊字都不超出畫面
  const z = await fresh(ON, DAY, { viewport: { width: 320, height: 568 } });
  await go(z.page, `${ON}/channels/starbucks/`);
  const wrap = await z.page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
    const bits = [...document.querySelectorAll('#promos .p-card :is(.p-title, .p-pay, .p-status, .p-time, .p-due, .p-limit, .p-more-t, .p-tag)')].filter((e) => e.checkVisibility());
    const line = [...document.querySelectorAll('#promos .p-line')].find((x) => x.textContent.startsWith('今天有時段限制'));
    return { n: bits.length, out: bits.flatMap((e) => [...e.getClientRects()].filter((q) => q.right > innerWidth || q.left < 0).map(() => e.className)), lines: Math.round(line.getBoundingClientRect().height / parseFloat(getComputedStyle(line).lineHeight)), wide: document.querySelector('#promos').scrollWidth > innerWidth };
  });
  ok('R4 字級放大到 200%、320 像素寬：狀態、時段與限制跟著折行，沒有字超出畫面', wrap.n >= 16 && wrap.out.length === 0 && wrap.lines >= 2 && !wrap.wide, wrap);
  await z.ctx.close();

  // 強制色彩（高對比）：選中的篩選鈕不能只剩字重的差別
  const ctx = await browser.newContext({ viewport: MOBILE, forcedColors: 'active', locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  await ctx.route((url) => url.origin !== ON, (route) => route.abort());
  const page = await ctx.newPage();
  await page.goto(`${ON}/promos/`, { waitUntil: 'networkidle' });
  const border = () => page.evaluate(() => Object.fromEntries(['p-f-all', 'p-f-today'].map((id) => [id, { w: parseFloat(getComputedStyle(document.getElementById(id)).borderTopWidth), pressed: document.getElementById(id).getAttribute('aria-pressed') }])));
  const b0 = await border();
  await page.click('#p-f-today');
  const b1 = await border();
  ok('R4 強制色彩模式：選中的篩選鈕邊框比沒選中的粗，切換時跟著換', b0['p-f-all'].w >= 3 && b0['p-f-today'].w <= 1.5 && b1['p-f-today'].w >= 3 && b1['p-f-all'].w <= 1.5 && b1['p-f-today'].pressed === 'true', `${JSON.stringify(b0)}｜${JSON.stringify(b1)}`);
  await ctx.close();
});

// R5：附近清單重畫時的焦點與展開狀態
await scenario('R5', '附近清單重畫', async () => {
  const f = await fresh(ON, DAY);
  let release;
  const held = new Promise((r) => { release = r; });
  await f.page.route('**/data/promos.json', async (route) => { await held; await route.continue(); });
  await openNearby(f.page, ON, { wait: 'load' });
  await f.page.locator('#n-list .n-row[data-ch="starbucks"] .n-row-btn').focus();
  if ((await row(f.page, 'starbucks').locator('.n-row-btn').getAttribute('aria-expanded')) !== 'true') await f.page.keyboard.press('Enter');
  await row(f.page, 'starbucks').locator('.n-detail').waitFor({ state: 'visible' });
  // 焦點放到展開區裡第二張回饋卡的 summary
  await f.page.evaluate(() => { const el = document.querySelectorAll('#n-list .n-row[data-ch="starbucks"] .n-detail .result details.cond > summary')[1]; el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center', behavior: 'instant' }); });
  const where = () => f.page.evaluate(() => { const a = document.activeElement; const r = a.getBoundingClientRect(); return { tag: a.tagName, owner: a.closest('.result')?.dataset.owner || '', row: a.closest('.n-row')?.dataset.ch || '', inView: r.top >= 0 && r.bottom <= innerHeight, btn: a.classList.contains('n-row-btn'), top: Math.round(r.top) }; });
  await f.page.waitForTimeout(700); // 展開時的捲動停了再量
  const w0 = await where();
  release();
  await f.page.waitForSelector('#n-pd-starbucks .p-card');
  await f.page.waitForTimeout(900); // 需要捲動時有動畫，等它停
  const w1 = await where();
  ok('R5 店家活動資料晚到：焦點留在展開區裡原本那張回饋卡的 summary（不跳回列按鈕），而且在畫面內', w0.tag === 'SUMMARY' && w0.owner !== '' && w1.tag === 'SUMMARY' && w1.owner === w0.owner && w1.row === 'starbucks' && !w1.btn && w1.inView, `${JSON.stringify(w0)}｜${JSON.stringify(w1)}`);

  ok('R5 店家活動資料晚到：活動段落插在上方，讀到一半的那一列停在畫面同樣的高度（差 2 像素以內）', Math.abs(w1.top - w0.top) <= 2, [w0.top, w1.top]);

  // 展開活動卡片與一張回饋卡的條件，再改消費金額（清單重畫）
  await f.page.evaluate(() => {
    document.querySelector('#n-pd-starbucks details.p-more').open = true;
    document.querySelector('#n-list .n-row[data-ch="starbucks"] .result details.cond').open = true;
  });
  const cardId = await f.page.evaluate(() => document.querySelector('#n-pd-starbucks details.p-more').closest('.p-card').id);
  await f.page.click('#n-finder > summary');
  await f.page.fill('#n-amount', '2000');
  await f.page.dispatchEvent('#n-amount', 'change');
  await f.page.waitForFunction(() => /2,000/.test(document.querySelector('#n-list .n-row[data-ch="starbucks"] .n-detail p.muted')?.textContent || ''));
  const kept = await f.page.evaluate((id) => ({ promo: document.querySelector(`#${id} details.p-more`)?.open, other: [...document.querySelectorAll('#n-pd-starbucks details.p-more')].filter((d) => d.open).length, cond: document.querySelector('#n-list .n-row[data-ch="starbucks"] .result details.cond').open }), cardId);
  ok('R5 清單重畫（改了消費金額）：已展開的活動卡片維持展開，和既有的條件摺疊一樣', kept.promo === true && kept.other === 1 && kept.cond === true, kept);
  ok('R5 沒有錯誤、沒有遊戲層以外的事件', f.errs.length === 0, f.errs);
  await f.ctx.close();
});

// R6：各種寬度的頁首高度：手機不超過 64 像素，每種寬度都只有一列
await scenario('R6', '頁首高度', async () => {
  const widths = [...new Set([320, 340, 360, 375, 384, 390, 412, 430, 600, 767, ...Array.from({ length: 43 }, (_, i) => 768 + i * 8), 899, 900, 910, 920, 929, 930, 991, 992, 993, 1280])].sort((a, b) => a - b);
  const measure = async (origin) => {
    const d = await fresh(origin, DAY, { viewport: { width: 900, height: 800 } });
    await go(d.page, `${origin}/cards/`);
    const out = {};
    for (const w of widths) {
      await d.page.setViewportSize({ width: w, height: 800 });
      out[w] = await d.page.evaluate(() => ({ h: Math.round(document.querySelector('.site-header').getBoundingClientRect().height), rows: new Set([...document.querySelectorAll('.brand, #site-nav > a, .nav-toggle')].filter((a) => a.getClientRects().length).map((a) => Math.round(a.getBoundingClientRect().top))).size, wide: document.documentElement.scrollWidth > innerWidth + 1 }));
    }
    await d.ctx.close();
    return out;
  };
  const [on, off] = [await measure(ON), await measure(OFF)];
  const worse = widths.filter((w) => on[w].h > off[w].h || on[w].rows > off[w].rows || on[w].wide);
  const tall = widths.filter((w) => on[w].h > 64 || on[w].rows !== 1 || off[w].h > 64 || off[w].rows !== 1);
  ok(`R6 320 到 1280 像素寬共 ${widths.length} 種：標誌與主選單同一列，頁首都不超過 64 像素（360：${on[360].h}、390：${on[390].h}）`, tall.length === 0, tall.map((w) => `${w}:${JSON.stringify(on[w])}`));
  ok('R6 各種寬度：頁首的高度與主選單的列數都不超過關閉店家活動時', worse.length === 0 && on[900].rows === 1 && off[900].rows === 1 && on[1280].rows === 1, worse.map((w) => `${w}:${on[w].h}/${off[w].h}`));
});

// P45：收合的卡片
await scenario('P45', '收合的卡片', async () => {
  const promos = new Map(JSON.parse(readFileSync(join(root, FIX, 'site/promos.json'), 'utf8')).promos.map((p) => [`p-${p.id}`, p]));
  for (const [name, vp] of [['390', MOBILE], ['320', { width: 320, height: 568 }], ['1280', DESKTOP]]) {
    const f = await fresh(ON, DAY, { viewport: vp });
    await go(f.page, `${ON}/promos/`);
    const v = await f.page.evaluate(() => ({
      wide: document.documentElement.scrollWidth > innerWidth,
      cards: [...document.querySelectorAll('#p-list .p-card')].filter((c) => c.checkVisibility()).map((c) => ({
        id: c.id, open: c.querySelector('details').open, h: c.getBoundingClientRect().height, sum: c.querySelector('summary').innerText.replace(/\s+/g, ' '),
        text: [...c.querySelectorAll('.p-pay, .p-line, .p-limit')].filter((e) => e.checkVisibility()).map((e) => e.textContent).join('｜'),
        due: c.querySelector('.p-due').checkVisibility(), src: c.querySelector('.p-src a').checkVisibility(), conds: c.querySelectorAll('.p-cond > li').length,
        full: Math.abs(c.querySelector('summary').getBoundingClientRect().width - (c.clientWidth - parseFloat(getComputedStyle(c).paddingLeft) * 2) - parseFloat(getComputedStyle(c.querySelector('summary')).paddingLeft) * 2) <= 1,
      })),
    }));
    const bad = v.cards.filter((c) => { const p = promos.get(c.id); return c.open || c.src || !c.due || !c.full || c.conds !== p.conditions.length || !c.sum.startsWith(p.conditions.length ? `條件 ${p.conditions.length} 項・官方來源` : '看內容與官方來源')
      || (p.source.method === 'image') !== c.sum.includes('依活動圖') || (p.confirmed !== true) !== c.sum.includes('未複核')
      || (p.payLimit && !c.text.includes(p.payLimit)) || (p.howLimit && !c.text.includes(p.howLimit)) || (['excludes', 'listed'].includes(p.storeScope.type) && !c.text.includes('有門市限制')); });
    ok(`P45 ${name} 像素寬：19 張預設收合，每一張都看得到條件數、短標與限制，收合鈕佔滿整列`, v.cards.length === 19 && bad.length === 0, bad);
    ok(`P45 ${name} 像素寬：沒有橫向捲動；收合的卡片不高於 ${name === '320' ? 280 : 240} 像素`, !v.wide && Math.max(...v.cards.map((c) => c.h)) <= (name === '320' ? 280 : 240), Math.max(...v.cards.map((c) => c.h)));
    // 展開一張：細節看得到，其他張不動；桌機兩欄時展開的那一張佔滿整列
    const id = 'p-starbucks-20261202-n5542';
    await f.page.focus(`#${id} .p-more > summary`);
    await f.page.keyboard.press('Enter');
    const o = await f.page.evaluate((x) => { const c = document.getElementById(x); const box = c.parentElement; return { seen: ['.p-what', '.p-when', '.p-facts', '.p-cond', '.p-src a', '.p-checked'].every((q) => c.querySelector(q).checkVisibility()), n: document.querySelectorAll('.p-card details[open]').length, ratio: c.offsetWidth / box.clientWidth, other: document.querySelector('#p-list .p-card:not(:has(details[open]))').offsetWidth / box.clientWidth }; }, id);
    ok(`P45 ${name} 像素寬：用鍵盤展開一張，細節全部看得到，只開這一張${name === '1280' ? '，而且佔滿整列（其餘兩欄）' : ''}`, o.seen && o.n === 1 && o.ratio > 0.98 && (name === '1280' ? o.other < 0.52 : o.other > 0.98), o);
    ok(`P45 ${name} 像素寬：沒有錯誤`, f.errs.length === 0, f.errs);
    await f.ctx.close();
  }
});

// P46：四種篩選與網址參數
await scenario('P46', '篩選與網址參數', async () => {
  const f = await fresh(ON, '2026-12-26');
  await go(f.page, `${ON}/promos/`);
  const view = () => f.page.evaluate(() => ({
    ids: [...document.querySelectorAll('#p-list .p-card')].filter((c) => c.checkVisibility()).map((c) => c.id), status: document.querySelector('#p-status').textContent, q: location.search,
    pressed: [...document.querySelectorAll('#p-filter [aria-pressed="true"]')].map((b) => b.dataset.show), n: Object.fromEntries([...document.querySelectorAll('#p-filter button')].map((b) => [b.dataset.show, Number(b.querySelector('[data-p-n]').textContent)])),
    reset: document.querySelector('#p-f-reset').checkVisibility(), jump: [...document.querySelectorAll('#p-brands a')].filter((a) => a.checkVisibility()).map((a) => a.textContent), listTop: Math.round(document.querySelector('#p-brands').getBoundingClientRect().top + scrollY),
    sections: [...document.querySelectorAll('#p-list > .p-brand')].filter((s) => s.checkVisibility()).map((s) => s.dataset.ch), frames: [...document.querySelectorAll('.p-cards')].filter((b) => b.checkVisibility() && ![...b.children].some((c) => c.checkVisibility())).length,
  }));
  const all = await view();
  const say = { today: T.page.statusToday, bogo: T.page.statusBogo, soon: T.page.statusSoon };
  const got = {};
  for (const show of ['today', 'bogo', 'soon']) {
    await f.page.click(`#p-f-${show}`);
    const v = got[show] = await view();
    ok(`P46 篩選「${show}」：張數等於鈕上的件數，狀態列說清楚算法，網址帶 ?show=${show}`, v.ids.length === v.n[show] && v.ids.length > 0 && v.ids.length < all.ids.length && v.status === fill(say[show], { n: v.ids.length, days: 3 }) && v.q === `?show=${show}` && v.pressed.join() === show, v);
    ok(`P46 篩選「${show}」：件數不隨篩選改變、沒有空的卡片框、清單沒有被往下推`, JSON.stringify(v.n) === JSON.stringify(all.n) && v.frames === 0 && v.listTop === all.listTop && v.reset, { n: v.n, a: all.listTop, b: v.listTop });
  }
  ok('P46 買一送一：只留類型、標題或摘要寫到的，只在條件裡提到的不算', got.bogo.ids.includes('p-starbucks-20260701-n5404-mon') && !got.bogo.ids.includes('p-cosmed-20261215-id2999'), got.bogo.ids);
  await f.page.click('#p-f-bogo');
  const b = await view();
  ok('P46 篩選之後，沒有符合項目的品牌連同跳轉列一起收起；有加註或收起說明的品牌照留', !b.jump.some((x) => x.startsWith('康是美 0') && !b.sections.includes('cosmed')) && b.sections.includes('seven-eleven') && b.sections.includes('louisa') && b.jump.some((x) => x.startsWith('沒收錄')), b);
  await f.page.click('#p-f-reset');
  const back = await view();
  ok('P46 「看全部」：回到全部、網址參數拿掉、焦點交給「全部」那一顆', back.ids.length === all.ids.length && back.q === '' && !back.reset && (await f.page.evaluate(() => document.activeElement.id)) === 'p-f-all', back);
  // 直接用網址進來；認不得的值當成全部
  await go(f.page, `${ON}/promos/?show=soon`);
  ok('P46 網址帶 ?show=soon 進來：直接是篩選後的樣子', JSON.stringify((await view()).ids) === JSON.stringify(got.soon.ids) && (await view()).pressed.join() === 'soon');
  await go(f.page, `${ON}/promos/?show=__proto__`);
  ok('P46 認不得的 ?show=：顯示全部，不出錯', (await view()).pressed.join() === 'all' && (await view()).ids.length === all.ids.length && f.errs.length === 0, f.errs);
  // 篩選會藏起錨點指到的那一張：以那一張為準
  const hiddenOne = all.ids.find((id) => !got.bogo.ids.includes(id));
  await go(f.page, `${ON}/promos/?show=bogo#${hiddenOne}`);
  ok('P46 篩選會藏起網址指到的那一張時，改成顯示全部', (await view()).ids.includes(hiddenOne) && (await view()).q === '', await f.page.evaluate(() => location.href));
  // 沒有符合的項目
  const e = await fresh(EMPTY, DAY);
  await go(e.page, `${EMPTY}/promos/?show=bogo`);
  ok('P46 沒有符合的項目：說「本站收錄的活動裡」沒有，不說沒有活動', (await e.page.textContent('#p-status')) === '本站收錄的活動裡，沒有符合的項目。');
  await e.ctx.close();
  // 篩選時品牌標題下寫「符合幾項、共幾項」，不會把 0 項寫成像是對照過、沒有活動
  await go(f.page, `${ON}/promos/?show=bogo`);
  const heads = await f.page.evaluate(() => [...document.querySelectorAll('#p-list [data-p-listed]')].filter((x) => x.checkVisibility()).map((x) => ({ t: x.textContent, k: [...x.closest('.p-brand').querySelectorAll('.p-card')].filter((c) => c.checkVisibility()).length, all: x.closest('.p-brand').querySelectorAll('.p-card').length })));
  ok('P46 篩選時品牌標題下寫「符合 n 項，共 m 項」', heads.length > 0 && heads.every((h) => new RegExp(`^符合 ${h.k} 項，共 [1-9]\\d* 項・`).test(h.t)), heads);
  // 每個品牌都太久沒對照而收起：不說沒有符合的活動，篩選鈕也不印 0
  const z = await fresh(ON, '2026-12-29');
  await go(z.page, `${ON}/promos/?show=today`);
  const held = await z.page.evaluate(() => ({ status: document.querySelector('#p-status').textContent, btn: [...document.querySelectorAll('#p-filter button')].map((b) => b.textContent), empty: document.querySelector('#p-empty').checkVisibility() }));
  await z.page.click('#p-f-all');
  ok('P46 品牌全部收著沒列：狀態列說有品牌先收起來，四顆鈕不印 0', held.status === T.page.statusNoneWithheld && held.btn.every((t) => !/\d/.test(t)) && !held.empty && (await z.page.textContent('#p-status')) === T.page.statusNoneWithheld, held);
  await go(z.page, `${ON}/`);
  const zh = await snapHome(z.page);
  ok('P46 品牌全部收著沒列：首頁不說「沒有日期在期間內的」', zh.today === fill(T.home.todayWithheld, { day: '12/29（二）' }), zh.today);
  await go(z.page, `${ON}/channels/starbucks/`);
  ok('P46 品牌收著沒列：品牌頁不再叫人「看各筆條件」', await z.page.evaluate((t) => { const n = [...document.querySelectorAll('#promos > p')].find((x) => x.textContent === t); return !!n && !n.checkVisibility(); }, T.brand.channelNote));
  await z.ctx.close();
  await f.ctx.close();
});

// P47：品牌跳轉列、單張卡片的連結、舊錨點
await scenario('P47', '跳轉與錨點', async () => {
  for (const [name, vp, js] of [['390', MOBILE, true], ['1280', DESKTOP, true], ['390，沒有 JavaScript', MOBILE, false]]) {
    const f = await fresh(ON, DAY, { viewport: vp, js });
    await go(f.page, `${ON}/promos/`);
    const out = [];
    for (const id of ['p-b-mos', 'p-b-cosmed', 'p-b-starbucks', 'p-off']) {
      // 沒有 JavaScript 時用鍵盤：測試工具等元素停穩要靠頁面一直重畫，靜止的頁面會等不到
      if (js) await f.page.click(`#p-brands a[href="#${id}"]`);
      else { await f.page.focus(`#p-brands a[href="#${id}"]`); await f.page.keyboard.press('Enter'); }
      // 沒有 JavaScript 的靜止頁面，無頭瀏覽器有時不畫下一格、捲動動畫停在半路：每次量之前截一張圖，逼它繼續畫
      // 捲動有動畫：等標題進到畫面裡、位置連續三次都一樣（最多 9 秒，等不到就照當時的位置判斷）
      for (let y = -1, same = 0, i = 0; same < 3 && i < 60; i++) { await f.page.waitForTimeout(150); if (!js) await f.page.screenshot(); const [now, near] = await f.page.evaluate((x) => [scrollY, document.querySelector(`#${x} h2`).getBoundingClientRect().top < innerHeight], id); same = now === y && near ? same + 1 : 0; y = now; }
      out.push(await f.page.evaluate((x) => { const h = document.querySelector(`#${x} h2`); const r = h.getBoundingClientRect(); const bar = document.querySelector('#p-brands').getBoundingClientRect(); const hit = document.elementFromPoint(r.left + 4, r.top + r.height / 2); return { id: x, top: Math.round(r.top), bar: Math.round(bar.bottom), stuck: bar.top >= -1 && bar.top < 70, seen: hit === h, h: bar.height }; }, id));
    }
    ok(`P47 ${name}：點跳轉列到各品牌，標題停在頁首與跳轉列下面、沒有被遮住，跳轉列一直都在`, out.every((o) => o.seen && o.stuck && o.top >= o.bar && o.top <= innerHeightOf(vp) - 40), out);
    await f.ctx.close();
  }
  // 從別的地方連到某一張卡片：自動展開，標題沒有被遮住
  const f = await fresh(ON, DAY);
  const look = (id) => f.page.evaluate((x) => { const c = document.getElementById(x); const t = c.querySelector('.p-title').getBoundingClientRect(); const hit = document.elementFromPoint(t.left + 4, t.top + 8); return { open: c.querySelector('details').open, n: document.querySelectorAll('.p-card details[open]').length, seen: !!hit && !!hit.closest('.p-title'), top: Math.round(t.top) }; }, id);
  await go(f.page, `${ON}/promos/#p-pxmart-20261225-bb-20261225-5d0e11`);
  await f.page.waitForTimeout(1200);
  const a = await look('p-pxmart-20261225-bb-20261225-5d0e11');
  ok('P47 網址指到某一張卡片：自動展開這一張，標題看得到', a.open && a.n === 1 && a.seen, a);
  await f.page.evaluate(() => { location.hash = '#p-mos-20261216-id1091-tea'; });
  await f.page.waitForTimeout(1200);
  const b = await look('p-mos-20261216-id1091-tea');
  ok('P47 同一頁換錨點：新的那一張也會展開', b.open && b.seen, b);
  // 收合區裡的錨點與沒收錄品牌的舊錨點
  await f.page.evaluate(() => { location.hash = '#promo-coverage'; });
  await f.page.waitForTimeout(900);
  ok('P47 指到收錄範圍表：頁底的收合區自動打開', await f.page.evaluate(() => document.querySelector('#p-more').open && document.querySelector('#promo-coverage table').checkVisibility()));
  await f.page.evaluate(() => { location.hash = '#p-b-costco'; });
  await f.page.waitForTimeout(900);
  ok('P47 沒收錄品牌的舊錨點還能用，看得到原因與官方連結', await f.page.evaluate(() => { const e = document.querySelector('#p-b-costco'); const r = e.getBoundingClientRect(); return e.checkVisibility() && r.top >= 100 && r.bottom <= innerHeight && e.closest('li').textContent.includes('官方條款禁止自動蒐集'); }));
  // 在這家店刷哪張卡：到通路頁的排行
  await go(f.page, `${ON}/promos/`);
  await f.page.click('#p-b-mos .p-to-cards');
  await f.page.waitForURL(/channels\/mos\/#r-cards$/);
  await f.page.waitForTimeout(1200);
  ok('P47 「在這家店刷哪張卡」：到通路頁的排行', await f.page.evaluate(() => { const r = document.querySelector('#r-cards').getBoundingClientRect(); return r.top >= 50 && r.top < innerHeight / 2; }));
  ok('P47 沒有錯誤', f.errs.length === 0, f.errs);
  await f.ctx.close();
  // 用 Shift+Tab 一路往回走：焦點不會停在頁首或固定的跳轉列底下
  const k = await fresh(ON, DAY, { reducedMotion: 'reduce' });
  await go(k.page, `${ON}/promos/`);
  await k.page.focus('#p-more > summary');
  const under = [];
  for (let i = 0; i < 80; i++) {
    await k.page.keyboard.press('Shift+Tab');
    const at = await k.page.evaluate(() => { const e = document.activeElement; if (!e.closest('#p-list')) return null; const r = e.getBoundingClientRect(); return { t: e.textContent.slice(0, 12), top: Math.round(r.top), bar: Math.round(document.querySelector('#p-brands').getBoundingClientRect().bottom) }; });
    if (at && at.top < at.bar) under.push(at);
    if (!at && i > 20) break;
  }
  ok('P47 往回按 Tab：焦點都停在跳轉列下面，沒有被遮住', under.length === 0, under);
  // 狀態列的「看全部」整顆都點得到
  await k.page.click('#p-f-today');
  const tall = await k.page.evaluate(() => { const b = document.querySelector('#p-f-reset'); const r = b.getBoundingClientRect(); return { h: r.height, hit: [r.top + 1, r.bottom - 1].every((y) => document.elementFromPoint(r.left + r.width / 2, y) === b) }; });
  ok('P47 「看全部」按鈕至少 44 像素高，上下緣都點得到', tall.h >= 44 && tall.hit, tall);
  await k.ctx.close();
  // 橫放的手機：跳轉列不固定，不佔掉畫面
  const l = await fresh(ON, DAY, { viewport: { width: 740, height: 360 } });
  await go(l.page, `${ON}/promos/`);
  ok('P47 橫放的手機：跳轉列不固定', (await l.page.evaluate(() => getComputedStyle(document.querySelector('#p-brands')).position)) === 'static');
  await l.ctx.close();
  // 單頁版：跳轉列在同一頁捲動，不換路由
  const s = await fresh(SPA, DAY);
  await go(s.page, `${SPA}/index.html#promos`);
  await s.page.waitForSelector('#p-list [data-promo]');
  await s.page.click('#p-brands a[href="#p-b-mos"]');
  await s.page.waitForTimeout(900);
  ok('P47 單頁版：點跳轉列捲到品牌，還在店家活動頁，篩選不寫進網址', await s.page.evaluate(() => { const r = document.querySelector('#p-b-mos h2').getBoundingClientRect(); return location.hash === '#promos' && r.top >= document.querySelector('#p-brands').getBoundingClientRect().bottom && r.top < innerHeight; }));
  await s.page.click('#p-f-soon');
  ok('P47 單頁版：篩選只留在畫面上', await s.page.evaluate(() => location.search === '' && location.hash === '#promos' && document.querySelector('#p-f-soon').getAttribute('aria-pressed') === 'true') && s.errs.length === 0, s.errs);
  await s.ctx.close();
});

// R7：合併結果混進保留中或已下架的紀錄（資料層的防線在 tests/promo-build.test.mjs；這裡確認畫面真的沒有）
await scenario('R7', '保留中與已下架的紀錄', async () => {
  const dir = dataDir((doc) => {
    const base = doc.promos.find((p) => p.id === 'starbucks-20261202-n5542');
    doc.promos.push({ ...structuredClone(base), id: 'starbucks-x-held', hold: { reason: 'date-ambiguous', since: '2026-12-20', note: 'x' } });
    doc.promos.push({ ...structuredClone(base), id: 'starbucks-x-withdrawn', withdrawnAt: '2026-12-20' });
  });
  const BAD = await serve(build('held', { DATA_DIR: dir }));
  const f = await fresh(BAD, DAY);
  await openNearby(f.page, BAD);
  const home = await f.page.evaluate(() => ({ promos: document.body.dataset.promos || '', cards: document.querySelectorAll('.p-card, .n-promo').length, html: /starbucks-x-(held|withdrawn)/.test(document.documentElement.innerHTML) }));
  await go(f.page, `${BAD}/channels/starbucks/`);
  const ch = await f.page.evaluate(() => ({ sec: !!document.querySelector('#promos'), html: /starbucks-x-(held|withdrawn)/.test(document.documentElement.innerHTML) }));
  ok('R7 合併結果帶著保留中或已下架的紀錄：整份不採用，任何頁面都不會把它們當成上架的活動畫出來', home.promos === '' && home.cards === 0 && !home.html && !ch.sec && !ch.html && !f.reqs.some((r) => r.includes('promos.json')), { home, ch });
  await f.ctx.close();
});

// =====================================================================================================
// 單頁版：路由、換頁後重新處理、附近清單的連結不接錨點
// =====================================================================================================
await scenario('SPA', '單頁版', async () => {
  const f = await fresh(SPA, '2026-12-27');
  await go(f.page, `${SPA}/index.html#promos`);
  await f.page.waitForSelector('#p-list [data-promo]');
  const s = await snap(f.page);
  ok('單頁版：店家活動是路由，卡片依當天日期收起、說明已收起', s.brands.starbucks.shown.length === 3 && s.brands.starbucks.count === '3' && s.nojs.every((v) => !v) && (await f.page.locator('#site-nav a[aria-current="page"]').textContent()) === '店家活動', s.brands.starbucks);
  await f.page.click('#p-f-today');
  const n1 = (await snap(f.page)).filterStatus;
  await f.page.goto(`${SPA}/index.html#channels--starbucks`);
  await f.page.waitForSelector('#promos [data-promo]');
  const c = await snap(f.page);
  ok('單頁版：換到通路頁，那一段同樣處理過', c.brands.starbucks.shown.length === 3 && c.nojs.every((v) => !v) && Object.values(c.status).every((t) => t !== ''), c.brands.starbucks);
  await f.page.goto(`${SPA}/index.html#promos`);
  await f.page.waitForSelector('#p-list [data-promo]');
  const back = await snap(f.page);
  await f.page.click('#p-f-today');
  const n2 = (await snap(f.page)).filterStatus;
  ok('單頁版：換回店家活動頁，清單回到「全部」，篩選鈕照常運作（不重複綁定）', back.brands.starbucks.shown.length === 3 && back.filterStatus === T.page.order && n1 === n2 && /^顯示 \d+ 項，/.test(n2), `${n1}｜${n2}`);
  ok('單頁版：沒有錯誤', f.errs.length === 0, f.errs);
  await f.ctx.close();

  const g = await fresh(SPA, DAY);
  await go(g.page, `${SPA}/index.html`);
  const h = await snapHome(g.page);
  ok('單頁版：首頁區塊照常出現（張數和一般版相同），品牌格與「看全部」是路由', h.shown && h.cards.length === 7 && !h.nojs && /#promos$/.test(h.all?.href || '') && await g.page.evaluate(() => [...document.querySelectorAll('#p-home-brands a')].every((a) => /^#channels--[a-z0-9-]+$/.test(a.getAttribute('href')))), h);
  await g.page.click('.nearby-entry a[href="#nearby"]');
  await g.page.waitForSelector('#nearby[data-geo-ver]');
  ok('單頁版：首頁的入口與主選單的「附近」都是路由，換過去主選單標出目前位置', (await g.page.locator('#site-nav a[aria-current="page"]').textContent()) === '附近' && (await g.page.locator('#site-nav a[href="#nearby"]').count()) === 1);
  await g.page.goto('about:blank');
  await openNearby(g.page, SPA, { spa: true });
  await expand(g.page, 'starbucks');
  const href = await g.page.evaluate(() => document.querySelector('#n-pd-starbucks > p:last-child a').getAttribute('href'));
  ok('單頁版：附近清單「看全部」的連結是路由，不接錨點', /^#channels--starbucks$/.test(href) || (/channels--starbucks$/.test(href) && !href.includes('#promos')), href);
  await g.ctx.close();
});

// 頁內錨點：排行載入後重畫、上方高度改變，標題也不能停在黏頂頁首後面；使用者自己捲動過就不再對齊
await scenario('R8', '頁內錨點', async () => {
  const at = (page) => page.evaluate(() => ({ top: Math.round(document.getElementById(location.hash.slice(1)).getBoundingClientRect().top), bar: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom), y: Math.round(scrollY) }));
  for (const width of [320, 390, 768, 1280]) for (const id of ['promos', 'r-pay']) {
    const f = await fresh(ON, DAY, { viewport: { width, height: 800 } });
    await go(f.page, `${ON}/channels/starbucks/#${id}`);
    await f.page.waitForTimeout(1500);
    const p = await at(f.page);
    ok(`R8 ${width}px #${id}：標題完整露出，停在頁首下面`, p.top >= p.bar && p.top <= p.bar + 40, p);
    await f.ctx.close();
  }
  // 同一頁的兩個錨點之間按上一頁：捲到哪裡由瀏覽器決定，程式不拉回錨點。無頭 Chromium 自己就會捲到錨點、看不出差別，
  // 所以換成 scrollRestoration = 'manual'（瀏覽器完全不動），畫面還會動就是程式做的
  {
    const f = await fresh(ON, DAY, { viewport: { width: 390, height: 800 } });
    await go(f.page, `${ON}/channels/starbucks/#promos`);
    await f.page.waitForTimeout(1500);
    await f.page.evaluate(() => { history.scrollRestoration = 'manual'; const a = document.createElement('a'); a.id = 't-jump'; a.href = '#r-pay'; a.textContent = '跳'; a.style.cssText = 'position:fixed;top:200px;left:50px;z-index:9999;padding:20px'; document.body.append(a); });
    await f.page.click('#t-jump');
    await f.page.waitForTimeout(1500);
    const there = await at(f.page);
    ok('R8 點頁內連結換錨點：標題完整露出', there.top >= there.bar && there.top <= there.bar + 40, there);
    await f.page.evaluate(() => { history.scrollRestoration = 'manual'; history.back(); });
    await f.page.waitForTimeout(1500);
    const back = await at(f.page);
    ok('R8 按上一頁：程式不自己捲到錨點', back.top !== there.top && back.y === there.y && f.page.url().endsWith('#promos'), { there, back });
    await f.ctx.close();
  }
  // 資料很晚才到：停好之後才重畫，標題在畫面上不動；使用者先捲走的，不拉回來。
  // 重畫的是排行，所以錨點用排行下面的 #r-pay（上方高度會變）；#promos 在排行上面，本來就不該動，也一起確認
  for (const [id, moved] of [['r-pay', false], ['promos', false], ['r-pay', true]]) {
    const f = await fresh(ON, DAY, { viewport: { width: 390, height: 800 } });
    let release;
    const gate = new Promise((r) => { release = r; });
    await f.page.route('**/data/site-data.json*', async (r) => { await gate; await r.continue(); });
    await f.page.goto(`${ON}/channels/starbucks/#${id}`, { waitUntil: 'domcontentloaded' });
    await f.page.waitForTimeout(1800);
    if (moved) { await f.page.mouse.move(200, 400); await f.page.mouse.wheel(0, -900); await f.page.waitForTimeout(600); }
    const before = await at(f.page);
    // 使用者正在看的那張結果卡：畫面中間那一張、它的位置與名次
    const eye = () => f.page.evaluate(() => {
      const all = [...document.querySelectorAll('#r-card-list .result')];
      const li = all.find((x) => x.checkVisibility() && x.getBoundingClientRect().bottom > 400);
      return li ? { owner: li.dataset.owner, top: Math.round(li.getBoundingClientRect().top), nth: all.indexOf(li) } : null;
    });
    const seen = await eye();
    const h = await f.page.evaluate(() => { window.__top = []; const el = document.getElementById(location.hash.slice(1)); const tick = () => { window.__top.push(Math.round(el.getBoundingClientRect().top)); requestAnimationFrame(tick); }; tick(); return document.documentElement.scrollHeight; });
    release();
    await f.page.waitForTimeout(1200);
    const after = await f.page.evaluate(() => ({ h: document.documentElement.scrollHeight, tops: window.__top }));
    ok(`R8 資料晚到（#${id}，${moved ? '使用者已捲走' : '停在錨點'}）：高度真的變了`, after.h !== h, { h, after: after.h });
    if (!moved) ok(`R8 資料晚到（#${id}）：標題全程停在原處，沒有再跳一次`, before.top >= before.bar && after.tops.every((t) => Math.abs(t - before.top) <= 2), { before, tops: [...new Set(after.tops)] });
    else {
      ok('R8 資料晚到：使用者捲走後不拉回錨點', Math.min(...after.tops) > 500, { before, tops: [...new Set(after.tops)] });
      const now = await eye();
      ok('R8 資料晚到：使用者正在看第 6 張以後的卡時，畫面上還是那一張，位置也不動（其餘排行直接展開，多出來的「顯示其餘」那一行用捲動補回）', seen && seen.nth >= 5 && now && now.owner === seen.owner && Math.abs(now.top - seen.top) <= 2, { seen, now });
    }
    await f.ctx.close();
  }
});

// =====================================================================================================
// P49：品牌頁（活動在 H1 正下方、頁內連結）與首頁查詢結果的店家活動段落
// =====================================================================================================
await scenario('P49', '品牌頁版面', async () => {
  const look = (page) => page.evaluate(() => {
    const top = (sel) => { const e = document.querySelector(sel); return e && e.checkVisibility() ? Math.round(e.getBoundingClientRect().top + scrollY) : null; };
    const card = [...document.querySelectorAll('#promos .p-card')].find((c) => c.checkVisibility());
    return { h1: document.querySelector('h1').textContent, title: document.title, card: card ? Math.round(card.getBoundingClientRect().top + scrollY) : null, jump: [...document.querySelectorAll('.p-jump a')].map((a) => [a.getAttribute('href'), a.textContent.replace(/[ ↓]+$/, ''), a.getBoundingClientRect().height]), promos: top('#promos'), rank: top('#r-cards'), brief: document.querySelector('.p-brief')?.textContent || '', body: document.querySelector('main').textContent };
  });
  const f = await fresh(ON, DAY);
  await go(f.page, `${ON}/channels/starbucks/`);
  const v = await look(f.page);
  ok('P49 品牌頁：第一張活動卡在 460px 以內，排在信用卡排行前面', v.card !== null && v.card <= 460 && v.promos < v.rank, { card: v.card, rank: v.rank });
  ok('P49 品牌頁：H1 下有「店家活動」與「刷哪張卡」兩顆頁內連結，活動那顆帶項數、至少 44 像素高', JSON.stringify(v.jump.map((a) => a[0])) === '["#promos","#r-cards"]' && v.jump[0][1].startsWith(T.brand.jumpPromos) && /4/.test(v.jump[0][1]) && v.jump[1][1] === T.brand.jumpCards && v.jump.every((a) => a[2] >= 44), v.jump);
  await f.page.click('.p-jump a[href="#r-cards"]');
  await f.page.waitForTimeout(1200);
  const landed = await f.page.evaluate(() => ({ top: Math.round(document.querySelector('#r-cards').getBoundingClientRect().top), bar: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom) }));
  ok('P49 品牌頁：點「刷哪張卡」捲到排行標題，沒有被頁首蓋住', landed.top >= landed.bar && landed.top <= landed.bar + 40, landed);
  // 沒收錄的品牌、對照得到但 0 項的品牌：一行說明，不佔版面；設定檔沒有的通路完全沒有店家活動的東西
  await go(f.page, `${ON}/channels/costco/`);
  const off = await look(f.page);
  ok('P49 沒收錄的品牌：一行說明「不代表沒有活動」，沒有頁內連結與活動卡片', off.brief.includes(fill(T.brand.offLine, { brand: '好市多 Costco' })) && off.brief.includes('不代表沒有活動') && off.jump.length === 0 && off.card === null && off.rank !== null, { brief: off.brief, jump: off.jump, rank: off.rank });
  await go(f.page, `${ON}/channels/louisa/`);
  const zero = await look(f.page);
  ok('P49 對照得到但 0 項的品牌：一行說明，不列卡片，排行照常', zero.card === null && zero.rank !== null && zero.jump.length === 0 && zero.brief.includes('12/22 對照過官網，沒有符合收錄條件的活動。') && zero.brief.includes('路易莎官方活動入口'), { brief: zero.brief, promos: zero.promos, rank: zero.rank });
  const o = await fresh(OFF, DAY);
  const mainOf = (page) => page.evaluate(() => document.querySelector('main').innerHTML.replace(/\?v=[0-9a-f]+/g, '').replace('要去哪家店？', '要去哪裡消費？').replace('例如：星巴克、全聯、蝦皮', '例如：全聯、蝦皮、高鐵'));
  await go(f.page, `${ON}/channels/momo/`);
  await go(o.page, `${OFF}/channels/momo/`);
  ok('P49 設定檔沒有的通路：內容和關閉店家活動時逐字相同（只有全站共用的查詢框標籤與例子不同）', (await mainOf(f.page)) === (await mainOf(o.page)));
  ok('P49 品牌頁：沒有錯誤', f.errs.length === 0 && o.errs.length === 0, [...f.errs, ...o.errs]);
  await o.ctx.close();
  await f.ctx.close();
});

// P48：改版的驗收門檻（手機）。除了下面兩項，都和正式資料用同一個門檻。
// 店家活動頁的全頁高度，正式資料 29 張卡的門檻是 7,000 像素，這份固定資料只有 19 張，收緊成 5,000 像素（量到 4,757）。
// 第一張卡片的位置，正式資料的門檻是 430；固定資料的第一個品牌多一行「另有幾項沒列」的說明（約 25 像素），所以門檻是 440。
await scenario('P48', '改版的驗收門檻', async () => {
  const promos = JSON.parse(readFileSync(join(root, FIX, 'site/promos.json'), 'utf8')).promos;
  const look = (page, sel) => page.evaluate((q) => {
    const cards = [...document.querySelectorAll(`${q} .p-card`)].filter((c) => c.checkVisibility()).map((c) => c.getBoundingClientRect());
    return {
      page: document.documentElement.scrollHeight, wide: document.documentElement.scrollWidth > innerWidth, head: document.querySelector('.site-header').getBoundingClientRect().height,
      n: cards.length, first: Math.round(cards[0].top + scrollY), full: cards.filter((b) => b.top >= 0 && b.bottom <= innerHeight).length,
      avg: Math.round(cards.reduce((t, b) => t + b.height, 0) / cards.length), max: Math.round(Math.max(...cards.map((b) => b.height))),
    };
  }, sel);
  for (const w of [390, 360, 320]) {
    const f = await fresh(ON, DAY, { viewport: { width: w, height: 844 } });
    await go(f.page, `${ON}/promos/`);
    const p = await look(f.page, '#p-list');
    await go(f.page, `${ON}/`);
    const h = await look(f.page, '#home-promos');
    await go(f.page, `${ON}/channels/mos/`);
    const b = await look(f.page, '#promos');
    const jump = await f.page.evaluate(() => { const a = document.querySelector('.p-jump a[href="#r-cards"]'); return !!a && a.checkVisibility() && !!document.querySelector('#r-cards'); });
    ok(`P48 ${w} 像素寬：店家活動頁、首頁、品牌頁都沒有橫向捲動，頁首不超過 64 像素`, [p, h, b].every((v) => !v.wide && v.head <= 64), { p, h, b });
    if (w === 390) {
      ok('P48 店家活動頁：全頁高度、卡片平均 165 以內與單張 230 以內、第一張卡片在門檻內', p.n === 19 && p.page <= 5000 && p.avg <= 165 && p.max <= 230 && p.first <= 440, p);
      ok('P48 首頁：第一張卡片 430 以內、第一個畫面完整看到至少 2 張、列出的不只 2 張', h.first <= 430 && h.full >= 2 && h.n > 2, h);
      ok('P48 品牌頁（摩斯）：第一張卡片 460 以內，有「刷哪張卡」的頁內連結', b.first <= 460 && jump, b);
    }
    ok(`P48 ${w} 像素寬：沒有錯誤`, f.errs.length === 0, f.errs);
    await f.ctx.close();
  }
  // 逐張點開：每一條條件、官方來源、查核日、怎麼買與門市的原句都看得到，一條不少
  const f = await fresh(ON, DAY);
  await go(f.page, `${ON}/promos/`);
  for (const s of await f.page.locator('#p-list .p-card .p-more > summary').all()) await s.click();
  const open = await f.page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#p-list .p-card')].map((c) => [c.id, { text: c.innerText, conds: [...c.querySelectorAll('.p-cond > li')].filter((l) => l.checkVisibility()).map((l) => l.textContent), src: c.querySelector('.p-src a')?.checkVisibility() ? c.querySelector('.p-src a').href : '' }])));
  const lost = promos.filter((p) => { const c = open[`p-${p.id}`]; return !c || JSON.stringify(c.conds) !== JSON.stringify(p.conditions) || c.src !== new URL(p.source.url).href || !c.text.includes(p.source.verifiedAt.split('-').map(Number).join('/'))
    || [p.howLimit, p.payLimit, p.memberNote, p.storeScope.note, p.timeText].some((t) => t && !c.text.includes(t)) || (p.source.method === 'image' && !c.text.includes(T.card.confImage)); }).map((p) => p.id);
  ok(`P48 店家活動頁：${promos.length} 張逐一點開，條件、官方來源、查核日、付款、會員、怎麼買、門市與時段的原句一條不少`, lost.length === 0, lost);
  await f.ctx.close();
});

await scenario('S1', '搜尋框的活動類型建議', async () => {
  const look = (page) => page.evaluate(() => {
    const q = document.querySelector('#f-q'), ul = document.querySelector('#f-suggest');
    return { hidden: ul.hidden, expanded: q.getAttribute('aria-expanded'), act: q.getAttribute('aria-activedescendant'), focus: document.activeElement.id, value: q.value, caret: q.selectionStart, none: !document.querySelector('#f-none').hidden, said: document.querySelector('#r-status').textContent,
      rows: [...ul.children].map((li) => { const r = li.getBoundingClientRect(); return { id: li.id, role: li.getAttribute('role'), sel: li.getAttribute('aria-selected'), ch: li.dataset.id || '', show: li.dataset.show || '', name: li.querySelector('span').textContent, small: li.querySelector('small').textContent, top: Math.round(r.top), h: Math.round(r.height) }; }), over: document.documentElement.scrollWidth > innerWidth };
  });
  const type = async (page, t) => { await page.click('#f-q'); await page.fill('#f-q', t); await page.waitForTimeout(150); return look(page); };
  const ready = (page) => page.waitForFunction(() => /\d/.test(document.querySelector('#p-today').textContent));
  const pressed = (page) => page.evaluate(() => ({ url: location.pathname + location.search, on: [...document.querySelectorAll('#p-filter [aria-pressed="true"]')].map((b) => b.dataset.show).join(), n: document.querySelector('#p-filter [aria-pressed="true"] [data-p-n]')?.textContent, cards: [...document.querySelectorAll('#p-list .p-card')].filter((c) => c.checkVisibility()).length, h1: document.querySelector('h1').textContent,
    what: ((c) => { const w = [c.some((x) => x.dataset.pay) && '限卡', c.some((x) => x.dataset.confirmed !== '1') && '未複核'].filter(Boolean); return w.length ? `・含${w.join('與')}` : ''; })([...document.querySelectorAll('#p-list .p-card')].filter((c) => c.checkVisibility())) }));
  // 三種各走一次：建議的件數＝點過去按下的那顆鈕的件數＝看得見的卡片數
  for (const [text, show, how] of [['買一送一', 'bogo', 'enter'], ['今天', 'today', 'arrow'], ['快結束', 'soon', 'click']]) {
    const f = await fresh(ON, DAY);
    await go(f.page, `${ON}/`); await ready(f.page);
    const s = await type(f.page, text);
    const row = s.rows[0] || {};
    ok(`S1 打「${text}」：建議是選項、有件數、觸控高度夠，並播報幾個建議`, s.rows.length === 1 && row.show === show && row.role === 'option' && row.sel === 'false' && row.id === 'sg-0' && /^[1-9]\d* 項活動(・含(限卡|未複核|確認中|限卡與未複核|限卡與確認中|未複核與確認中|限卡、未複核與確認中))?$/.test(row.small) && row.h >= 44 && s.expanded === 'true' && !s.hidden && !s.none && s.said.startsWith('有 1 個建議') && !s.over, s);
    if (how === 'arrow') {
      await f.page.keyboard.press('ArrowDown');
      const a = await look(f.page);
      ok('S1 方向鍵選到活動類型：aria-activedescendant 與 aria-selected 對得上，焦點留在輸入框', a.act === 'sg-0' && a.rows[0].sel === 'true' && a.focus === 'f-q', a);
    }
    if (how === 'click') await f.page.click('#f-suggest [data-show]'); else await f.page.keyboard.press('Enter');
    await f.page.waitForURL(/\/promos\//); await f.page.waitForSelector(`#p-f-${show}[aria-pressed="true"]`);
    const p = await pressed(f.page);
    ok(`S1 選「${text}」：到 /promos/?show=${show}，篩選是選取狀態，件數和建議寫的一樣，「含限卡、未複核」和看得見的卡片對得起來`, p.url === `/promos/?show=${show}` && p.on === show && row.small === `${p.n} 項活動${p.what}` && String(p.cards) === p.n && !f.errs.length, [p, row, f.errs]);
    await f.ctx.close();
  }
  // 品牌後面寫今天幾項；沒有的、收著沒列的不寫，也不印 0
  {
    const f = await fresh(ON, DAY, { viewport: { width: 320, height: 700 } });
    await go(f.page, `${ON}/`); await ready(f.page);
    const tile = await f.page.locator('[data-p-tile="starbucks"]').textContent();
    const a = await type(f.page, '星巴克'), b = await type(f.page, '7-ELEVEN'), c = await type(f.page, 'momo');
    ok('S1 打品牌名：建議列寫出今天幾項，和品牌格相同；收著沒列與沒收錄的不寫，320 寬不橫向捲動', a.rows[0].ch === 'starbucks' && a.rows[0].small.includes(tile) && /今天 [1-9]/.test(tile) && !/活動/.test(b.rows[0].small) && !/活動/.test(c.rows[0].small) && !a.over, [tile, a.rows, b.rows[0], c.rows[0]]);
    await f.ctx.close();
  }
  // 資料晚到：打字的人不失焦、已選到的那一個與已列出的選項都不動；活動類型接在最後
  for (const [text, first] of [['買', 'rows'], ['買一送一', 'none']]) {
    const f = await fresh(ON, DAY);
    let release;
    const held = new Promise((r) => { release = r; });
    await f.page.route('**/data/promos.json', async (r) => { await held; await r.continue(); });
    await f.page.goto(`${ON}/`, { waitUntil: 'load' });
    await f.page.waitForSelector('#nearby, #find'); await f.page.waitForTimeout(700);
    const s0 = await type(f.page, text);
    if (first === 'rows') await f.page.keyboard.press('ArrowDown');
    const s1 = await look(f.page);
    ok(`S1 活動資料還沒載到時打「${text}」：沒有活動類型的建議`, s0.rows.every((r) => !r.show && !/項/.test(r.small)) && (first === 'rows' ? s0.rows.length > 0 : s0.none), s0);
    release();
    await f.page.waitForSelector('#f-suggest [data-show="bogo"]');
    const s2 = await look(f.page);
    const n = s1.rows.length;
    ok(`S1 打「${text}」途中活動資料才載到：焦點、游標、選到的與已列出的選項都不動，活動類型接在最後`, s2.focus === 'f-q' && s2.value === text && s2.caret === s1.caret && s2.act === s1.act && JSON.stringify(s2.rows.slice(0, n)) === JSON.stringify(s1.rows) && s2.rows.length === n + 1 && s2.rows[n].id === `sg-${n}` && s2.rows[n].show === 'bogo' && s2.expanded === 'true' && !s2.none, [s1, s2]);
    await f.ctx.close();
  }
  // 晚到、而且清單裡有收錄活動的品牌：只換右邊那幾個字，320 寬也不會多一行把下面的選項推走
  {
    const f = await fresh(ON, DAY, { viewport: { width: 320, height: 700 } });
    let release;
    const held = new Promise((r) => { release = r; });
    await f.page.route('**/data/promos.json', async (r) => { await held; await r.continue(); });
    await f.page.goto(`${ON}/`, { waitUntil: 'load' }); await f.page.waitForTimeout(700);
    await type(f.page, '摩'); await f.page.keyboard.press('ArrowDown');
    const s1 = await look(f.page);
    release();
    await f.page.waitForSelector('#f-suggest .sg-promo');
    const s2 = await look(f.page);
    const at = (s) => JSON.stringify(s.rows.map((r) => [r.id, r.name, r.top, r.h, r.sel]));
    ok('S1 品牌的項數晚到：320 寬每一列的位置、高度與選取狀態都不變', s1.rows.length > 1 && at(s1) === at(s2) && s2.act === 'sg-0' && s2.focus === 'f-q' && /^活動今天 [1-9]/.test(s2.rows.find((r) => r.ch === 'mos').small) && !s2.over, [s1.rows, s2.rows]);
    await f.ctx.close();
  }
  // 晚到之前離開搜尋框再點回來（每次獲得焦點都會要一次資料）：活動類型只補一次，不出錯
  {
    const f = await fresh(ON, DAY);
    let release;
    const held = new Promise((r) => { release = r; });
    await f.page.route('**/data/promos.json', async (r) => { await held; await r.continue(); });
    await f.page.goto(`${ON}/`, { waitUntil: 'load' }); await f.page.waitForTimeout(700);
    for (const sel of ['#f-q', '#f-amount', '#f-q', '#f-amount', '#f-q']) { await f.page.click(sel); await f.page.waitForTimeout(200); }
    await f.page.keyboard.type('買'); await f.page.waitForTimeout(150);
    const s1 = await look(f.page);
    release();
    await f.page.waitForSelector('#f-suggest [data-show="bogo"]'); await f.page.waitForTimeout(200);
    const s2 = await look(f.page);
    ok('S1 資料載到前離開搜尋框再點回來兩次：活動類型只補一個，主控台沒有錯誤', s1.rows.length > 0 && s2.rows.length === s1.rows.length + 1 && s2.rows.filter((r) => r.show).length === 1 && f.errs.length === 0, [s2.rows, f.errs]);
    await f.ctx.close();
  }
  // 注音選字：組字中的 Enter 與上下鍵是給輸入法的，不送出、不移動選項；選完字之後的 Enter 照常
  {
    const f = await fresh(ON, DAY);
    await go(f.page, `${ON}/`); await ready(f.page);
    await f.page.click('#f-q');
    const cdp = await f.page.context().newCDPSession(f.page);
    await cdp.send('Input.imeSetComposition', { text: '今天', selectionStart: 2, selectionEnd: 2 });
    await f.page.waitForSelector('#f-suggest [data-show="today"]');
    const press = (key, init) => f.page.evaluate(([k, i]) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...i }); document.querySelector('#f-q').dispatchEvent(e); return e.defaultPrevented; }, [key, init]);
    const taken = [];
    // 一般瀏覽器：isComposing；Safari 確認選字的那一下：isComposing 已經是 false，只剩 keyCode 229
    for (const init of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) taken.push(await press(key, init));
    await f.page.waitForTimeout(400);
    const s = await look(f.page);
    ok('S1 輸入法組字中按 Enter、上下鍵：不換頁、不選取，按鍵留給輸入法', taken.length === 6 && taken.every((x) => x === false) && new URL(f.page.url()).pathname === '/' && s.act === null && s.rows.length === 1 && s.rows[0].sel === 'false' && s.expanded === 'true', [taken, f.page.url(), s]);
    await cdp.send('Input.insertText', { text: '今天' });
    await f.page.waitForTimeout(150);
    await f.page.keyboard.press('Enter');
    const went = await f.page.waitForURL(/\/promos\/\?show=today/, { timeout: 5000 }).then(() => true, () => false);
    ok('S1 選完字之後按 Enter：照常送出', went && f.errs.length === 0, [f.page.url(), f.errs]);
    await f.ctx.close();
  }
  // 晚到、但使用者已經按 Esc 收起清單：不再自己打開
  {
    const f = await fresh(ON, DAY);
    let release;
    const held = new Promise((r) => { release = r; });
    await f.page.route('**/data/promos.json', async (r) => { await held; await r.continue(); });
    await f.page.goto(`${ON}/`, { waitUntil: 'load' }); await f.page.waitForTimeout(700);
    await type(f.page, '買'); await f.page.keyboard.press('Escape');
    release(); await ready(f.page); await f.page.waitForTimeout(200);
    const s = await look(f.page);
    ok('S1 使用者收起清單之後活動資料才載到：清單不會自己打開', s.hidden && s.rows.length === 0 && s.expanded === 'false' && s.value === '買', s);
    await f.ctx.close();
  }
  // 沒載到、總開關關著、品牌全部收起：沒有活動類型的建議，也不印 0
  for (const [name, origin, day, fail] of [['資料檔回 500', ON, DAY, true], ['總開關關著', OFF, DAY, false], ['品牌全部收起', ON, '2026-12-29', false]]) {
    const f = await fresh(origin, day);
    if (fail) await f.page.route('**/data/promos.json', (r) => r.fulfill({ status: 500, body: 'x' }));
    await go(f.page, `${origin}/`);
    const a = await type(f.page, '買一送一'), b = await type(f.page, '星巴克');
    ok(`S1 ${name}：沒有活動類型的建議，品牌後面也不寫項數`, a.rows.length === 0 && a.none && b.rows[0].ch === 'starbucks' && !/活動|\d/.test(b.rows[0].small), [a, b.rows]);
    await f.ctx.close();
  }
  // 單頁版：網址帶不了篩選，換頁之後一樣是選取狀態；之後再進店家活動頁是「全部」
  {
    const f = await fresh(SPA, DAY);
    await go(f.page, `${SPA}/`); await ready(f.page);
    await type(f.page, '買一送一'); await f.page.keyboard.press('Enter');
    await f.page.waitForSelector('#p-f-bogo[aria-pressed="true"]');
    const p = await pressed(f.page);
    await f.page.evaluate(() => { location.hash = '#home'; }); await f.page.waitForSelector('#finder');
    await f.page.evaluate(() => { location.hash = '#promos'; }); await f.page.waitForSelector('#p-f-all[aria-pressed="true"]');
    const again = await pressed(f.page);
    ok('S1 單頁版：選「買一送一」換到店家活動頁並套用篩選，只套用一次', p.on === 'bogo' && String(p.cards) === p.n && again.on === 'all' && !f.errs.length, [p, again, f.errs]);
    await f.ctx.close();
  }
});

await scenario('P50', '首頁查詢結果的店家活動', async () => {
  const query = async (page, q) => { await page.fill('#f-q', q); await page.waitForSelector('#f-suggest [role="option"]'); await page.keyboard.press('Enter'); await page.waitForSelector('#results .result'); await page.waitForTimeout(700); };
  const look = (page) => page.evaluate(() => {
    const box = document.querySelector('#f-promos');
    const cards = box ? [...box.querySelectorAll('.p-card')].filter((c) => c.checkVisibility()) : [];
    const rank = document.querySelector('#r-cards').getBoundingClientRect();
    return { h2: document.querySelector('#results h2').textContent, rankTitle: document.querySelector('#r-cards').textContent, ch: box?.dataset.ch || '', text: box?.textContent || '', ids: cards.map((c) => c.id), before: cards.every((c) => c.getBoundingClientRect().bottom <= rank.top), limits: cards.every((c) => (c.querySelector('.p-limit') || c.querySelector('.p-pay'))?.checkVisibility()), status: cards.map((c) => c.querySelector('[data-p-status]').textContent), links: box ? [...box.querySelectorAll('a')].map((a) => a.getAttribute('href')) : [], focus: document.activeElement.id, rank: Math.round(rank.top), n: document.querySelectorAll('#results .result').length };
  });
  const f = await fresh(ON, DAY);
  await go(f.page, `${ON}/`);
  await query(f.page, '星巴克');
  const s = await look(f.page);
  ok('P50 查星巴克：標題是店名、焦點在標題，先列活動（最多 3 張）再列「刷哪張卡」', s.h2 === '星巴克' && s.focus === 'f-shop' && s.ch === 'starbucks' && s.ids.length === 3 && s.ids.every((id) => id.startsWith('fp-')) && s.before && s.rankTitle === '刷哪張卡' && s.n > 0, s);
  ok('P50 查星巴克：寫明列得出幾項、今天幾項在期間內，每張都有狀態與限制，下面連到全部活動', s.text.includes(fill(T.finder.count, { n: 4, m: 3 })) && s.limits && s.status.every(Boolean) && s.links.some((h) => /channels\/starbucks\/#promos$/.test(h)), s);
  ok('P50 查星巴克：活動上面有「刷哪張卡」的頁內連結，卡片後面寫明能不能併用沒有核對', s.links[0] === '#r-cards' && s.text.includes(T.brand.channelNote), s.links);
  // 改金額會重畫結果：展開的活動卡片維持展開
  await f.page.locator('#f-promos .p-more > summary').first().click();
  await f.page.fill('#f-amount', '3000');
  await f.page.waitForFunction(() => document.querySelector('#results .muted') && document.querySelector('#results').textContent.includes('NT$3,000'));
  ok('P50 改消費金額：活動段落還在，展開的卡片維持展開', await f.page.evaluate(() => document.querySelector('#f-promos .p-card details.p-more').open && document.querySelectorAll('#f-promos .p-card').length === 3));
  await query(f.page, '好市多');
  const c = await look(f.page);
  ok('P50 查沒收錄的品牌：說明「不代表沒有活動」，不列卡片，排行照常', c.ch === 'costco' && c.ids.length === 0 && c.text.includes('不代表沒有活動') && c.n > 0, c);
  await query(f.page, '路易莎');
  const l = await look(f.page);
  ok('P50 查 0 項的品牌：寫明沒有列出，不列別家的卡片', l.ch === 'louisa' && l.ids.length === 0 && l.text.includes('路易莎'), l);
  await query(f.page, 'momo');
  const m = await look(f.page);
  ok('P50 查設定檔沒有的通路：沒有活動段落，標題維持「信用卡回饋排行」', m.ch === '' && m.rankTitle.endsWith('：信用卡回饋排行') && m.focus === 'r-cards', m);
  ok('P50 查詢：沒有錯誤、沒有站外請求', f.errs.length === 0 && f.external.length === 0, [...f.errs, ...f.external]);
  await f.ctx.close();

  // 資料晚到：先看到「載入中」，到了只補活動那一塊。排行的元素沒有換掉、焦點與展開的項目不動
  const g = await fresh(ON, DAY);
  let release;
  const gate = new Promise((r) => { release = r; });
  await g.page.route('**/data/promos.json', async (r) => { await gate; await r.continue(); });
  await go(g.page, `${ON}/`).catch(() => {});
  await query(g.page, '好市多');
  await query(g.page, '星巴克');
  const w = await look(g.page);
  await g.page.evaluate(() => { const li = document.querySelector('#results .result'); li.dataset.mark = '1'; const sum = li.querySelector('details.cond > summary'); sum.click(); sum.focus({ preventScroll: true }); window.__ranks = 0; new MutationObserver((ms) => { for (const x of ms) if (!x.target.closest?.('#f-promos')) window.__ranks++; }).observe(document.querySelector('#results'), { childList: true, subtree: true }); });
  release();
  await g.page.waitForSelector('#f-promos .p-card');
  await g.page.waitForTimeout(400);
  const late = await g.page.evaluate(() => { const li = document.querySelector('#results .result'); return { same: li.dataset.mark === '1', open: li.querySelector('details.cond').open, focus: document.activeElement === li.querySelector('details.cond > summary'), ranks: window.__ranks, ch: document.querySelector('#f-promos').dataset.ch, cards: document.querySelectorAll('#f-promos .p-card').length, blocks: document.querySelectorAll('#f-promos').length }; });
  ok('P50 資料晚到：先列排行與「載入中」，到了只補活動那一塊；排行沒有重畫，焦點與展開的項目不動', w.ids.length === 0 && /載入中/.test(w.text) && w.n > 0 && late.same && late.open && late.focus && late.ranks === 0 && late.ch === 'starbucks' && late.cards === 3 && late.blocks === 1, { w: w.text, late });
  await g.ctx.close();

  // 等待期間換了一家店：晚到的資料不會把前一家的活動放進來
  const x = await fresh(ON, DAY);
  let open2;
  const gate2 = new Promise((r) => { open2 = r; });
  await x.page.route('**/data/promos.json', async (r) => { await gate2; await r.continue(); });
  await go(x.page, `${ON}/`).catch(() => {});
  await query(x.page, '星巴克');
  await query(x.page, '康是美');
  open2();
  await x.page.waitForSelector('#f-promos .p-card');
  await x.page.waitForTimeout(400);
  const sw = await x.page.evaluate(() => ({ ch: document.querySelector('#f-promos').dataset.ch, h2: document.querySelector('#results h2').textContent, from: [...new Set([...document.querySelectorAll('#f-promos .p-card')].map((c) => c.dataset.ch))] }));
  ok('P50 資料晚到前換了一家店：只列目前這家的活動', sw.ch === 'cosmed' && sw.h2.includes('康是美') && sw.from.join() === 'cosmed', sw);
  await x.ctx.close();

  // 資料檔回 500：說沒有載到，不說沒有活動；排行照常
  const e = await fresh(ON, DAY);
  await e.page.route('**/data/promos.json', (r) => r.fulfill({ status: 500, contentType: 'text/plain', body: 'error' }));
  await go(e.page, `${ON}/`);
  await query(e.page, '星巴克');
  const ev = await look(e.page);
  const eh = await snapHome(e.page);
  ok('P50 資料檔回 500：寫「沒有載到」並連到店家活動頁，不說沒有活動，排行照常', ev.ids.length === 0 && ev.text.includes('活動資料沒有載到') && !/沒有活動/.test(ev.text) && ev.links.some((h) => /promos\/$/.test(h)) && ev.n > 0 && e.errs.length === 0, ev);
  ok('P50 資料檔回 500：首頁品牌格與 H1 下一行不出現數字', eh.today === T.home.note && Object.values(eh.tiles).every((t) => !/\d/.test(t)), eh);
  await e.ctx.close();
});

// P51：附近清單的「只看有活動的」與各種狀態
await scenario('P51', '附近清單只看有活動的', async () => {
  const look = (page) => page.evaluate(() => {
    const vis = (el) => !!el && el.getClientRects().length > 0;
    const a = document.activeElement;
    const box = document.querySelector('#n-only');
    return {
      toggle: vis(document.querySelector('#n-only-row')) ? document.querySelector('#n-only-t').textContent : '', on: box.checked, h: Math.round(box.closest('label').getBoundingClientRect().height),
      note: vis(document.querySelector('#n-only-note')) ? document.querySelector('#n-only-note').textContent : '',
      rows: [...document.querySelectorAll('#n-list .n-row')].map((li) => li.dataset.ch), lines: Object.fromEntries([...document.querySelectorAll('#n-list .n-promo')].map((p) => [p.closest('.n-row').dataset.ch, p.textContent])),
      open: [...document.querySelectorAll('#n-list .n-row.is-open')].map((li) => li.dataset.ch), more: vis(document.querySelector('#n-more')),
      focus: a.id || a.className || a.tagName, focusRow: a.closest?.('.n-row')?.dataset.ch || '', inView: (() => { const r = a.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })(),
      wide: document.documentElement.scrollWidth > innerWidth, pins: document.querySelectorAll('#n-map .n-pin').length, sub: document.querySelector('#n-summary .n-sum-lead')?.textContent || '',
    };
  });
  const keys = (page) => page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()));
  const f = await fresh(MIX, DAY);
  await openNearby(f.page, MIX);
  await f.page.selectOption('#n-radius', '5000');
  await f.page.waitForFunction(() => document.querySelector('#n-summary').textContent.includes('5 公里內'));
  const v0 = await look(f.page);
  if (v0.more) await f.page.click('#n-more');
  const v1 = await look(f.page);
  const has = v1.rows.filter((ch) => /^活動 \d/.test(v1.lines[ch] || ''));
  ok('P51 預設不勾：先照距離列前 8 家，切換寫出有活動的家數（等於收合列寫得出「活動 N 項」的家數），至少 44 像素高', !v0.on && v0.rows.length === 8 && v0.more && v1.rows.length > 8 && has.length >= 3 && v0.toggle === fill(T.nearby.only, { n: has.length }) && v0.h >= 44 && v0.note === '', { ...v0, has });
  ok('P51 全部未複核的品牌寫「活動 N 項（未複核）」；暫停的寫暫停、不說沒有活動；今天全部限卡的標出來', v1.lines.mos === '活動 2 項（未複核）' && v1.lines.pxmart === fill(T.nearby.held, { state: T.page.jumpPaused }) && /（限特定卡或支付）等 .*含 \d+ 項限特定卡或支付/.test(v1.lines.cosmed), v1.lines);
  await expand(f.page, 'mos');
  const mos = await f.page.evaluate(() => { const b = document.querySelector('#n-pd-mos'); return { text: b.textContent, cards: b.querySelectorAll('.p-card').length, href: b.querySelector('a').getAttribute('href') }; });
  ok('P51 全部未複核的品牌：展開區寫明只讀過一次、先不列，連到品牌頁的活動段落，沒有卡片，不說沒有可列的活動', mos.text.startsWith(T.nearby.lead) && mos.text.includes('本站只讀過一次、還沒複核，先不列在這裡') && !mos.text.includes('沒有可列') && mos.cards === 0 && /channels\/mos\/#promos$/.test(mos.href), mos);
  // 整份清單逐家展開：沒有任何未複核的卡片
  const un = [];
  for (const ch of v1.rows.filter((c) => v1.lines[c])) { await expand(f.page, ch); un.push(...await f.page.evaluate(() => [...document.querySelectorAll('#n-list .p-card')].filter((c) => c.dataset.confirmed !== '1').map((c) => c.id))); if (ch !== 'starbucks') await row(f.page, ch).locator('.n-row-btn').click(); }
  ok('P51 附近清單逐家展開：沒有未複核的活動卡片', un.length === 0, un);

  // 展開一家有活動的與一家沒有活動的，各點開一筆條件，再用鍵盤切換
  const plain = v1.rows.find((ch) => !v1.lines[ch]);
  await expand(f.page, plain);
  await f.page.evaluate((ch) => { document.querySelector('#n-pd-starbucks details.p-more').open = true; document.querySelector(`#n-list .n-row[data-ch="${ch}"] details.cond`).open = true; }, plain);
  const conds = () => f.page.evaluate((ch) => [document.querySelector('#n-pd-starbucks details.p-more')?.open, document.querySelector(`#n-list .n-row[data-ch="${ch}"] details.cond`)?.open], plain);
  const store0 = await keys(f.page);
  const net0 = f.reqs.length;
  await f.page.focus('#n-only');
  await f.page.keyboard.press('Space');
  await f.page.waitForTimeout(300);
  const on = await look(f.page);
  const c1 = await conds();
  const said = await f.page.waitForFunction((t) => document.querySelector('#n-status').textContent === t, fill(T.nearby.onlySaid, { n: has.length }), { timeout: 5000 }).then(() => true, () => false);
  ok('P51 勾選：只剩有活動的、照原本的距離順序全部列出，不受前 8 家限制', on.on && JSON.stringify(on.rows) === JSON.stringify(has) && !on.more, on.rows);
  ok('P51 勾選：說明寫出有品牌收著沒列、不代表沒有活動；地圖與上面的數字不變', on.note.includes(fill(T.nearby.onlyHeld, { k: v1.rows.filter((ch) => (v1.lines[ch] || '').includes('不代表沒有活動')).length })) && on.pins === v1.pins && on.sub === v1.sub, on.note);
  ok('P51 勾選：焦點留在勾選框，已展開的列與活動卡片維持展開，播報一句', on.focus === 'n-only' && on.inView && on.open.includes('starbucks') && c1[0] === true && said, { ...on, c1, said });
  await f.page.keyboard.press('Space');
  await f.page.waitForTimeout(300);
  const back = await look(f.page);
  const c2 = await conds();
  ok('P51 取消勾選：清單完全復原，被濾掉的那一列仍然展開、裡面點開的條件也還在，焦點在勾選框', !back.on && JSON.stringify(back.rows) === JSON.stringify(v1.rows) && back.open.includes(plain) && back.open.includes('starbucks') && c2.every((x) => x === true) && back.focus === 'n-only' && back.note === '', { open: back.open, c2, focus: back.focus });
  ok('P51 切換不寫入任何儲存空間、不發請求', (await keys(f.page)) === store0 && f.reqs.length === net0 && f.external.length === 0, f.reqs.slice(net0));

  // 勾著的時候改金額、換範圍：仍然只列有活動的，展開的列留著
  await f.page.click('#n-only');
  await f.page.click('#n-finder > summary');
  await f.page.fill('#n-amount', '2000');
  await f.page.dispatchEvent('#n-amount', 'change');
  await f.page.waitForTimeout(300);
  const amt = await look(f.page);
  await f.page.selectOption('#n-radius', '2000');
  await f.page.waitForTimeout(300);
  const near = await look(f.page);
  ok('P51 勾著的時候改金額、換範圍：維持只列有活動的，展開的列還在', amt.on && JSON.stringify(amt.rows) === JSON.stringify(has) && amt.open.includes('starbucks') && near.on && near.rows.length > 0 && near.rows.every((ch) => /^活動 \d/.test(near.lines[ch])) && near.toggle === fill(T.nearby.only, { n: near.rows.length }), { amt: amt.rows, near: near.rows });

  // 要看的那一家被濾掉了（小卡的「看排行與門市」；這裡把小卡指到沒有活動的那一家）
  await f.page.selectOption('#n-radius', '5000');
  await f.page.waitForTimeout(300);
  const want = plain;
  await f.page.evaluate((ch) => { document.querySelector('#n-pick .n-pick-row').dataset.ch = ch; }, want);
  await f.page.click('#n-pick .n-pick-row');
  await f.page.waitForTimeout(900);
  const jump = await look(f.page);
  ok('P51 要看的那一家被濾掉時：自動取消勾選、展開那一列，焦點在它的標題', !jump.on && jump.open.includes(want) && jump.focusRow === want && jump.inView, jump);
  ok('P51 沒有橫向捲動、沒有錯誤', ![v0, v1, on, back, amt, near, jump].some((x) => x.wide) && f.errs.length === 0, f.errs);
  await f.page.click('#n-only');
  await f.page.emulateMedia({ media: 'print' });
  const pr = await f.page.evaluate(() => { const vis = (e) => !!e && e.getClientRects().length > 0; return { box: vis(document.querySelector('#n-only')), note: vis(document.querySelector('#n-only-note')), line: vis(document.querySelector('.n-promo > span')), day: vis(document.querySelector('.n-promo > span + span')) }; });
  ok('P51 列印：不印勾選框與「今天幾項」，看得出清單篩選過', !pr.box && pr.note && pr.line && !pr.day, pr);
  await f.ctx.close();

  // 勾著的時候換了日期：對照滿兩天，全部變成待對照。焦點不掉回文件開頭，不說沒有活動
  const g = await fresh(ON, DAY);
  await openNearby(g.page, ON);
  await expand(g.page, 'starbucks');
  await g.page.click('#n-only');
  await g.page.focus('#n-pd-starbucks .p-more > summary');
  await g.page.waitForTimeout(900); // 捲動有動畫，等它停
  await fireDay(g.page, '2026-12-25');
  await g.page.waitForTimeout(900);
  const d1 = await look(g.page);
  ok('P51 勾著的時候換日：仍然只列有活動的，展開與焦點都留在原本那一家', d1.on && d1.rows.every((ch) => /^活動 \d/.test(d1.lines[ch])) && d1.open.includes('starbucks') && d1.focusRow === 'starbucks' && d1.inView, d1);
  await g.page.focus('#n-only');
  await fireDay(g.page, '2026-12-26');
  await g.page.waitForTimeout(900);
  const d2 = await look(g.page);
  ok('P51 換日後全部待對照：切換收起來、改列全部並說明，焦點移到清單標題，不說沒有活動', d2.toggle === '' && d2.rows.length > d1.rows.length && d2.note.startsWith(T.nearby.onlyNone) && d2.note.includes('不代表沒有活動') && d2.focus === 'n-list-h' && d2.inView && g.errs.length === 0, d2);
  await g.ctx.close();

  // 示範按鈕、各種寬度與深色：第一家有活動的店收合列看得到「活動 N 項」
  for (const [w, colorScheme] of [[390, 'light'], [390, 'dark'], [360, 'light'], [320, 'light']]) {
    const s = await fresh(ON, DAY, { viewport: { width: w, height: 844 }, colorScheme });
    await go(s.page, `${ON}/nearby/`);
    await s.page.click('#n-demo');
    await s.page.waitForSelector('#n-list .n-promo');
    const sv = await look(s.page);
    const line = await s.page.evaluate(`(() => { const contrast = ${CONTRAST}; const el = [...document.querySelectorAll('#n-list .n-promo > span:first-child')].find((e) => /^活動 \\d+ 項｜/.test(e.textContent)); return el && { shown: el.checkVisibility() && el.scrollWidth <= el.clientWidth + 1, open: !!el.closest('.is-open'), c: Math.min(...[...el.parentElement.children].map((x) => contrast(getComputedStyle(x).color, getComputedStyle(el.closest('.n-row')).backgroundColor))) }; })()`);
    ok(`P51 按示範（${w}px，${colorScheme}）：第一家有活動的店收合列看得到「活動 N 項」，對比 4.5 以上，沒有橫向捲動`, !!line && line.shown && !line.open && line.c >= 4.5 && !sv.wide && sv.toggle !== '', { ...line, wide: sv.wide });
    await s.ctx.close();
  }
  // 手機上按示範：地圖下方的小卡與結果那一行，不必捲到清單就看得到這一帶有哪些活動；選到有活動的店時，小卡和清單同一列寫得一樣
  const spot = (page) => page.evaluate(() => {
    const el = document.querySelector('#n-pick'), only = el.querySelector('.n-pick-only'), line = el.querySelector('.n-promo');
    const inV = (x) => { if (!x) return false; const r = x.getBoundingClientRect(); return r.height > 0 && r.top >= document.querySelector('.site-header').getBoundingClientRect().bottom && r.bottom <= innerHeight; };
    return { name: el.querySelector('.n-pick-name strong').textContent, line: line?.textContent || '', id: line?.id || '', lineIn: inV(line?.firstElementChild), only: only?.textContent || '', onlyIn: inV(only), h: only ? Math.round(only.getBoundingClientRect().height) : 0, row: el.querySelector('.n-pick-row').dataset.ch,
      found: document.querySelector('#n-found').textContent, dup: [...document.querySelectorAll('[id]')].map((e) => e.id).filter((id, i, l) => l.indexOf(id) !== i), wide: document.documentElement.scrollWidth > innerWidth };
  });
  const listed = (page) => page.evaluate(() => [...document.querySelectorAll('#n-list .n-row')].map((li) => ({ ch: li.dataset.ch, name: li.querySelector('.n-name').textContent, line: li.querySelector('.n-promo')?.textContent || '' })));
  for (const w of [390, 320]) {
    const s = await fresh(ON, DAY, { viewport: { width: w, height: 844 } });
    let release;
    const held = new Promise((r) => { release = r; });
    await s.page.route('**/data/promos.json', async (r) => { await held; await r.continue(); });
    await s.page.goto(`${ON}/nearby/`, { waitUntil: 'load' });
    await s.page.waitForFunction(() => document.querySelectorAll('#n-area option').length > 1);
    await s.page.click('#n-demo');
    await s.page.waitForSelector('#n-pick .n-pick-row'); await s.page.waitForTimeout(900);
    const p0 = await spot(s.page);
    ok(`P51 小卡（${w}px）：活動資料還沒載到時不寫活動、不寫家數、不印 0`, p0.line === '' && p0.only === '' && !/活動/.test(p0.found), p0);
    release();
    await s.page.waitForSelector('#n-list .n-promo'); await s.page.waitForTimeout(400);
    const p1 = await spot(s.page);
    if (await s.page.locator('#n-more').isVisible()) await s.page.click('#n-more');
    const rows = await listed(s.page);
    const mine = rows.filter((r) => /^活動 \d/.test(r.line));
    ok(`P51 小卡（${w}px）：資料晚到之後，結果那一行補上幾家有收錄活動，和清單數得出來的一樣`, mine.length >= 2 && p1.found.includes(`間門市，其中 ${mine.length} 家有收錄活動。`) && !p1.wide && p1.dup.length === 0, [p1, mine.length]);
    ok(`P51 小卡（${w}px）：最近的那一家沒有活動時，多一顆按鈕寫出有活動的家數與最近的一家，在第一屏裡、至少 44 像素高`, !/^活動 \d/.test(p1.line) && p1.only === `只看有活動的 ${mine.length} 家，最近的是${mine[0].name}` && p1.h >= 44 && (w < 390 || p1.onlyIn), p1);
    // 選到有活動的店（點那一家的門市，和點地圖上的標記是同一件事）
    await expand(s.page, mine[0].ch);
    await s.page.locator(`#n-list .n-row[data-ch="${mine[0].ch}"] .n-show`).first().click();
    await s.page.waitForTimeout(900);
    const p2 = await spot(s.page);
    ok(`P51 小卡（${w}px）：選到有活動的店，小卡寫出活動項數、一筆標題與今天幾項，和清單那一列一字不差，id 不重複`, p2.row === mine[0].ch && p2.line === mine[0].line && /^活動 \d+ 項｜/.test(p2.line) && p2.id === `n-pick-p-${mine[0].ch}` && p2.only === '' && p2.dup.length === 0 && !p2.wide, [p2, mine[0]]);
    // 開著跨過午夜：小卡與結果那一行跟著換，不留前一天的項數
    await fireDay(s.page, '2026-12-26'); await s.page.waitForTimeout(500);
    const p3 = await spot(s.page);
    ok(`P51 小卡（${w}px）：換日後全部待對照，小卡改寫原因、結果那一行不再寫家數`, p3.line === (await listed(s.page)).find((r) => r.ch === mine[0].ch).line && /不代表沒有活動/.test(p3.line) && !/收錄活動/.test(p3.found) && p3.only === '' && s.errs.length === 0, [p3, s.errs]);
    await s.ctx.close();
  }
  // 那一顆按鈕：等於勾選「只看有活動的」，帶到清單標題；自己一行的連結至少 44 像素高
  {
    const s = await fresh(ON, DAY, { viewport: { width: 390, height: 844 } });
    await go(s.page, `${ON}/nearby/`);
    await s.page.click('#n-demo'); await s.page.waitForSelector('#n-pick .n-pick-only');
    await s.page.click('#n-pick .n-pick-only'); await s.page.waitForTimeout(900);
    const v = await look(s.page);
    ok('P51 小卡的「只看有活動的」：清單只剩有活動的，勾選框是勾著的，焦點移到清單標題，按鈕收起來', v.on && v.rows.length > 0 && v.rows.every((ch) => /^活動 \d/.test(v.lines[ch])) && v.focus === 'n-list-h' && v.inView && (await s.page.locator('.n-pick-only').count()) === 0 && s.errs.length === 0, v);
    await expand(s.page, v.rows[0]);
    const h = await s.page.evaluate(() => [...document.querySelectorAll('#n-list .n-all a')].map((a) => [a.textContent, Math.round(a.getBoundingClientRect().height * 10) / 10]));
    ok('P51 展開區自己一行的連結（看全部活動、完整排行）至少 44 像素高', h.length >= 2 && h.some(([t]) => /^看.+全部 \d+ 項活動$/.test(t)) && h.some(([t]) => t.includes('完整排行')) && h.every(([, x]) => x >= 44), h);
    await s.ctx.close();
  }
  // 總開關關著、一筆活動都沒有：沒有切換
  const o = await fresh(OFF, DAY);
  await openNearby(o.page, OFF);
  const none = await fresh(EMPTY, DAY);
  await openNearby(none.page, EMPTY);
  ok('P51 總開關關著時沒有切換的元件；一筆活動都沒有時不顯示切換、不印 0 家', (await o.page.locator('#n-only').count()) === 0 && o.errs.length === 0 && (await look(none.page)).toggle === '' && none.errs.length === 0);
  await o.ctx.close();
  await none.ctx.close();
});

await browser.close();
for (const fn of cleanup) await fn().catch(() => {});
for (const d of made) rmSync(d, { recursive: true, force: true });
const fail = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra && !r.pass ? '　' + r.extra : ''}`);
console.log(`\n${results.length - fail.length}/${results.length} 通過${only.length ? `　※ 只跑了 ${only.join('、')}，不是完整驗收` : ''}`);
process.exit(fail.length ? 1 : 0);
