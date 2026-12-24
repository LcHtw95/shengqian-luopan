#!/usr/bin/env node
// 實機驗收：店家活動的瀏覽器端（規格 9.5 的 P37 到 P44）。
//   node tests/e2e-promos.mjs [--only=P41,P42]
// 這支程式自己建置四份產物（開、關、清單異常且首頁沒有可列的、單頁版），放在 dist-e2e-promos-*（結束時刪掉），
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
import { PROMO_TEXT } from '../src/assets/promo-text.js';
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
const SPA = await serve(build('spa', { DATA_DIR: onData, SPA: '1' }));

const browser = await chromium.launch();

// ----- 情境的外框 -----
/**
 * 開一個全新的瀏覽器情境。day：裝置日期（台北時間中午）；game：luopan.game 的初始值（預設是「已經選了不記錄」）。
 * 回傳 { ctx, page, errs, reqs, external }：reqs 是同源的請求路徑，external 是被擋下的站外請求。
 */
async function fresh(origin, day = DAY, { viewport = MOBILE, colorScheme = 'light', game = '{"v":1,"on":false,"notice":1}', js = true } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme, locale: 'zh-TW', timezoneId: 'Asia/Taipei', javaScriptEnabled: js });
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
    nojsLink: vis(document.querySelector('#home-promos-nojs')),
  };
});
/** 開首頁、選台北車站一帶，等附近清單出現。 */
async function openNearby(page, origin, { wait = 'networkidle', spa = false } = {}) {
  await page.goto(spa ? `${origin}/index.html` : `${origin}/`, { waitUntil: wait });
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
  ok('P37 12/27：還在的卡片填了當天的狀態（12/25 到 12/27 的那一筆是「今天在活動期間內」）', s.status['p-cosmed-20261225-id3205'] === T.status.today && s.status['p-starbucks-20260701-n5404-mon'] === '今天不在適用日，下次 12/28（一）', s.status);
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
  ok('P38 12/26：首頁區塊不出現', h.exists && !h.shown && h.cards.length === 0, h);
  await openNearby(f.page, ON);
  const n = await snapNearby(f.page);
  ok('P38 12/26：附近清單的收合列都沒有店家活動那一行', n.rows.length > 0 && n.rows.every((r) => !r.promo), n.rows.map((r) => r.promo));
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
  await openNearby(g.page, ALT);
  const an = await snapNearby(g.page);
  ok('P38 清單異常：附近清單的收合列不列', an.rows.some((r) => r.ch === 'starbucks') && !an.rows.find((r) => r.ch === 'starbucks').promo);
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
  ok('P39 12/28：所有品牌都收起時，清單顯示全站的空狀態', s.empty && Object.keys(s.status).length === 0);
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
  const f = await fresh(ON, DAY);
  await go(f.page, `${ON}/`);
  const h = await snapHome(f.page);
  const per = {};
  for (const c of h.cards) per[c.ch] = (per[c.ch] || 0) + 1;
  ok('P41 首頁 12/24：只出現今天在期間內的卡片（含有時段的）', h.shown && h.cards.length > 0 && h.cards.every((c) => c.status === T.status.today || c.status.startsWith('今天有時段限制：')), h.cards.map((c) => c.status));
  ok('P41 首頁：每個品牌不超過 2 張、總數不超過 6 張', h.cards.length <= 6 && Object.values(per).every((n) => n <= 2) && h.cards.length === 6, per);
  ok('P41 首頁：沒有限定付款方式與還沒複核的卡片', h.cards.every((c) => c.pay === '' && c.confirmed === '1'));
  const timed = h.cards.filter((c) => c.timed === '1');
  ok('P41 首頁：有時段的卡片狀態文字是「今天有時段限制：…」', timed.length > 0 && timed.every((c) => /^今天有時段限制：.+/.test(c.status)), timed);
  ok('P41 首頁：順序是第一次收錄的日期新到舊', h.cards.every((c, i) => i === 0 || h.cards[i - 1].first >= c.first), h.cards.map((c) => c.first));
  ok('P41 首頁：有程式時不顯示沒有 JavaScript 用的入口', !h.nojsLink);
  ok('P41 首頁：手機寬度沒有橫向捲動', await f.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'));
  await f.ctx.close();

  const a = await fresh(ALT, DAY);
  await go(a.page, `${ALT}/`);
  const ah = await snapHome(a.page);
  ok('P41 沒有符合條件的活動時，首頁區塊維持隱藏（不出現空的區塊）', ah.exists && !ah.shown && ah.cards.length === 0, ah);
  await a.ctx.close();

  const g = await fresh(ON, DAY, { game: '{"v":1,"on":true,"notice":1}' });
  await go(g.page, `${ON}/promos/`);
  const before = await snap(g.page);
  const storage = () => g.page.evaluate(() => JSON.stringify([Object.entries(localStorage).sort(), Object.entries(sessionStorage).sort()]));
  const store0 = await storage();
  ok('P41 篩選鈕的文字是「今天在期間內」', (await g.page.textContent('#p-f-today')) === '今天在期間內' && (await g.page.getAttribute('#p-f-all', 'aria-pressed')) === 'true');
  await g.page.click('#p-f-today');
  const today = await snap(g.page);
  const shown = Object.values(today.brands).flatMap((b) => b.shown);
  ok('P41 篩選「今天在期間內」：只留今天在期間內與今天有時段限制的卡片', shown.length === 15 && Object.values(today.status).every((t) => t === T.status.today || t.startsWith('今天有時段限制：')), today.status);
  ok('P41 篩選：狀態列報「顯示 n 項」，按鈕的 aria-pressed 跟著換', today.filterStatus === '顯示 15 項' && (await g.page.getAttribute('#p-f-today', 'aria-pressed')) === 'true' && (await g.page.getAttribute('#p-f-all', 'aria-pressed')) === 'false', today.filterStatus);
  await g.page.click('#p-f-all');
  const all = await snap(g.page);
  ok('P41 篩選「全部」：回到原本的清單', JSON.stringify(all.brands) === JSON.stringify(before.brands) && all.filterStatus === '顯示 19 項', all.filterStatus);
  ok('P41 切換篩選不發遊戲層事件、不寫任何儲存空間', (await g.page.evaluate(() => window.__ev.length)) === 0 && (await storage()) === store0);
  await g.ctx.close();
});

// =====================================================================================================
// P42：附近的實體通路清單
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
  const patterns = [/^店家活動 \d+ 項，其中 \d+ 項今天在活動期間內。條件與期限展開看。$/, /^店家活動 \d+ 項。今天能不能用，展開看條件與期限。$/];
  ok('P42 有活動的品牌收合列出現店家活動那一行，文字是兩種句型之一', withPromo.length >= 2 && withPromo.every((r) => patterns.some((p) => p.test(r.promo)) && r.promoId === `n-p-${r.ch}` && r.promoAfterH4), withPromo.map((r) => r.promo));
  ok('P42 星巴克：4 項裡有時段的與限付款方式的不算進「今天在活動期間內」（2 項）', n.rows.find((r) => r.ch === 'starbucks')?.promo === '店家活動 4 項，其中 2 項今天在活動期間內。條件與期限展開看。', n.rows.find((r) => r.ch === 'starbucks')?.promo);
  const titles = JSON.parse(readFileSync(join(root, FIX, 'site/promos.json'), 'utf8')).promos.map((p) => p.title);
  ok('P42 那一行不含活動標題、「元」字、日期、「適用」', withPromo.every((r) => !/元|適用|\d{1,2}\/\d{1,2}|\d{4}/.test(r.promo) && !titles.some((t) => r.promo.includes(t))));
  ok('P42 沒對照過、不收錄、設定檔沒有的品牌沒有那一行', ['seven-eleven', 'familymart', 'mcdonalds', 'cpc'].every((ch) => !n.rows.find((r) => r.ch === ch)?.promo));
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
      h5: box.querySelector('h5').textContent, lead: box.querySelector('h5 + p').textContent,
      all: { href: box.querySelector(':scope > p:last-child a').getAttribute('href'), text: box.querySelector(':scope > p:last-child a').textContent },
      detailsCond: [...document.querySelectorAll('.p-card details')].map((x) => x.className),
      dupIds: [...document.querySelectorAll('[id]')].map((e) => e.id).filter((id, i, list) => list.indexOf(id) !== i),
    };
  });
  ok('P42 展開區的店家活動在刷卡排行之後、「範圍內的門市」之前', d.order[0] >= 0 && d.order[0] < d.order[1] && d.order[1] < d.order[2], d.order);
  ok('P42 展開區最多 3 張精簡卡片（h6、id 前綴 np-、帶當天的狀態）', d.cards.length === 3 && d.cards.every((c) => c.id.startsWith('np-') && c.heading === 'H6' && c.status), d.cards);
  ok('P42 展開區的標題與說明', d.h5 === '星巴克自己的優惠活動' && d.lead === T.nearby.lead, `${d.h5}｜${d.lead}`);
  ok('P42 一般版的「看全部」連結以 #promos 結尾', /channels\/starbucks\/#promos$/.test(d.all.href) && d.all.text === '看星巴克全部 4 項活動', d.all);
  ok('P42 活動卡片裡的 <details> 沒有 cond 類別；同一頁的 id 不重複', d.detailsCond.length > 0 && d.detailsCond.every((c) => c === 'p-cond') && d.dupIds.length === 0, [...d.detailsCond, ...d.dupIds]);
  const offDetail = await detailHtml(o.page, 'starbucks');
  const onDetail = await detailHtml(f.page, 'starbucks');
  const promosBox = await f.page.evaluate(() => document.querySelector('#n-pd-starbucks').outerHTML);
  ok('P42 展開區其餘的內容和關閉店家活動時逐字相同（只多了店家活動那一段）', onDetail.includes(promosBox) && onDetail.replace(promosBox, '') === offDetail && !offDetail.includes('n-promos'));

  // 遊戲層：展開同一列之後記的東西完全相同；之後展開「其餘條件」、點活動的連結都不發事件
  const game = (p) => p.evaluate(() => localStorage.getItem('luopan.game'));
  await f.page.waitForTimeout(500);
  await o.page.waitForTimeout(500);
  const [gOn, gOff] = [await game(f.page), await game(o.page)];
  ok('P42 遊戲層：開與關店家活動時，展開同一列之後 luopan.game 完全相同', gOn === gOff && gOn !== '{"v":1,"on":true,"notice":1}', `${String(gOn).slice(0, 120)}｜${String(gOff).slice(0, 120)}`);
  const evBefore = await f.page.evaluate(() => window.__ev.slice());
  await f.page.locator('#n-pd-starbucks details.p-cond > summary').first().click();
  const opened = await f.page.evaluate(() => document.querySelector('#n-pd-starbucks details.p-cond').open);
  for (const sel of ['#n-pd-starbucks .p-src a', '#n-pd-starbucks > p:last-child a']) {
    await f.page.evaluate((s) => { const a = document.querySelector(s); a.addEventListener('click', (e) => e.preventDefault(), { once: true }); a.click(); }, sel);
  }
  await f.page.waitForTimeout(400);
  const evAfter = await f.page.evaluate(() => window.__ev.slice());
  ok('P42 遊戲層：展開活動卡片的「其餘條件」、點活動的連結，都沒有 luopan:* 事件，luopan.game 沒有變', opened && JSON.stringify(evAfter) === JSON.stringify(evBefore) && (await game(f.page)) === gOn, `${evBefore}｜${evAfter}`);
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
  const mapOn = await f.page.goto(`${ON}/`, { waitUntil: 'networkidle' }).then(() => f.page.evaluate(() => { const r = document.querySelector('#n-map').getBoundingClientRect(); return Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0)); }));
  await f.ctx.close();
  const o = await fresh(OFF, DAY);
  await go(o.page, `${OFF}/`);
  const mapOff = await o.page.evaluate(() => { const r = document.querySelector('#n-map').getBoundingClientRect(); return Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0)); });
  await o.ctx.close();
  ok('P43 手機第一屏的地圖可見高度不低於關閉店家活動時', mapOn >= mapOff && mapOn > 100, `${mapOn}／${mapOff}`);

  const header = async (origin) => {
    const d = await fresh(origin, DAY, { viewport: DESKTOP });
    await go(d.page, `${origin}/`);
    const v = await d.page.evaluate(() => ({ h: document.querySelector('.site-header').getBoundingClientRect().height, tops: [...new Set([...document.querySelectorAll('#site-nav a')].filter((a) => a.getClientRects().length).map((a) => Math.round(a.getBoundingClientRect().top)))], n: [...document.querySelectorAll('#site-nav a')].filter((a) => a.getClientRects().length).length, toggle: document.querySelector('.theme-toggle').getBoundingClientRect().right <= window.innerWidth }));
    await d.ctx.close();
    return v;
  };
  const [hOn, hOff] = [await header(ON), await header(OFF)];
  ok('P43 1280 像素寬：頁首高度和關閉店家活動時相同，主選單 11 項沒有換行', hOn.h === hOff.h && hOn.tops.length === 1 && hOn.n === 11 && hOff.n === 10 && hOn.toggle, `${JSON.stringify(hOn)}｜${JSON.stringify(hOff)}`);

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
  ok('P44 promos.js 載入失敗：頁面退回沒有 JavaScript 的樣子（選單展開、不顯示按了沒反應的篩選鈕），內容照常可讀', !v.js && v.nav === 10 && !v.filter && !v.toggle && v.coverage, v);
  await go(f.page, `${ON}/channels/starbucks/`);
  const c = await f.page.evaluate(() => {
    const vis = (el) => !!el && el.getClientRects().length > 0;
    return { nojs: vis(document.querySelector('#promos [data-p-nojs]')), results: document.querySelectorAll('#r-card-list .result').length, answer: vis(document.querySelector('#r-answer')), finder: vis(document.querySelector('#finder')) };
  });
  ok('P44 promos.js 載入失敗：通路頁的說明也在，靜態的排行與一行答案照常', c.nojs && c.results > 0 && c.answer && !c.finder, c);
  await go(f.page, `${ON}/`);
  const h = await f.page.evaluate(() => { const vis = (el) => !!el && el.getClientRects().length > 0; return { home: vis(document.querySelector('#home-promos')), link: vis(document.querySelector('#home-promos-nojs')), href: document.querySelector('#home-promos-nojs a')?.getAttribute('href') }; });
  ok('P44 promos.js 載入失敗：首頁區塊不出現（不顯示沒收過的卡片），改顯示連到店家活動頁的一句話', !h.home && h.link && /promos\/$/.test(h.href || ''), h);
  await f.ctx.close();

  // 沒有 JavaScript
  const n = await fresh(ON, DAY, { js: false });
  await n.page.goto(`${ON}/promos/`, { waitUntil: 'load' });
  const ns = await n.page.evaluate(() => { const vis = (el) => !!el && el.getClientRects().length > 0; return { nojs: vis(document.querySelector('[data-p-nojs]')), cards: [...document.querySelectorAll('[data-promo]')].filter(vis).length, filter: vis(document.querySelector('#p-filter')), status: [...document.querySelectorAll('[data-p-status]')].filter(vis).length, aging: vis(document.querySelector('#p-b-louisa .p-aging')), stale: vis(document.querySelector('#p-b-starbucks .p-stale')), nav: [...document.querySelectorAll('#site-nav a')].filter(vis).length }; });
  ok('沒有 JavaScript：店家活動頁的卡片與說明都在，沒有狀態用語與篩選鈕，主選單看得見 10 項', ns.nojs && ns.cards === 19 && !ns.filter && ns.status === 0 && ns.nav === 10, ns);
  ok('沒有 JavaScript：建置當下就成立的加註直接顯示，其餘預先印好的說明不顯示', ns.aging && !ns.stale, ns);
  await n.page.goto(`${ON}/`, { waitUntil: 'load' });
  const nh = await n.page.evaluate(() => { const vis = (el) => !!el && el.getClientRects().length > 0; return { home: vis(document.querySelector('#home-promos')), link: vis(document.querySelector('#home-promos-nojs')) }; });
  ok('沒有 JavaScript：首頁不顯示活動區塊，顯示連到店家活動頁的一句話', !nh.home && nh.link, nh);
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
  ok('P44 關閉狀態：請求紀錄裡沒有 data/promos.json', !o.reqs.some((r) => r.includes('promos.json')) && o.reqs.some((r) => r.endsWith('/assets/promos.js')), o.reqs.filter((r) => /promo/.test(r)));
  ok('P44 關閉狀態：頁面上沒有任何店家活動的元素，主選單 10 項，展開區沒有多出東西', ob.promos === '' && ob.nPromo === 0 && ob.nav === 10 && od.length > 200 && !/n-promo|p-card/.test(od), ob);
  await o.page.goto(`${OFF}/promos/`, { waitUntil: 'load' });
  ok('P44 關閉狀態：沒有店家活動頁', (await o.page.textContent('body')).includes('not found') || (await o.page.title()).includes('找不到'));
  ok('P44 關閉狀態：沒有錯誤', o.errs.length === 0, o.errs);
  await o.ctx.close();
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
  ok('單頁版：換回店家活動頁，清單回到「全部」，篩選鈕照常運作（不重複綁定）', back.brands.starbucks.shown.length === 3 && back.filterStatus === '' && n1 === n2 && /^顯示 \d+ 項$/.test(n2), `${n1}｜${n2}`);
  ok('單頁版：沒有錯誤', f.errs.length === 0, f.errs);
  await f.ctx.close();

  const g = await fresh(SPA, DAY);
  await openNearby(g.page, SPA, { spa: true });
  const h = await snapHome(g.page);
  ok('單頁版：首頁區塊照常出現', h.shown && h.cards.length === 6 && !h.nojsLink, h.cards.length);
  await expand(g.page, 'starbucks');
  const href = await g.page.evaluate(() => document.querySelector('#n-pd-starbucks > p:last-child a').getAttribute('href'));
  ok('單頁版：附近清單「看全部」的連結是路由，不接錨點', /^#channels--starbucks$/.test(href) || (/channels--starbucks$/.test(href) && !href.includes('#promos')), href);
  await g.ctx.close();
});

await browser.close();
for (const fn of cleanup) await fn().catch(() => {});
for (const d of made) rmSync(d, { recursive: true, force: true });
const fail = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra && !r.pass ? '　' + r.extra : ''}`);
console.log(`\n${results.length - fail.length}/${results.length} 通過${only.length ? `　※ 只跑了 ${only.join('、')}，不是完整驗收` : ''}`);
process.exit(fail.length ? 1 : 0);
