#!/usr/bin/env node
// 實機驗收：遊戲化（「我的羅盤」）。規格 6.4 的每一項。
//   node tests/e2e-game.mjs [baseUrl] [截圖資料夾]
// 全部跑完大約四到五分鐘（有幾項要實際等 20 秒的自動收起與 8 秒的通知）。
// baseUrl 是一般版的預覽網址（有沒有店點資料都可以；有的話多驗附近清單那一項、徽章是九個）。
// 「建置設定 off」與「單頁版」兩項需要另外的建置：這支程式會自己建到 dist-e2e-game-*（結束時刪掉）並用隨機埠預覽；
// 已經有現成的預覽時可以用環境變數 E2E_GAME_OFF_URL、E2E_GAME_SPA_URL 指過去，就不另外建置。
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire('/opt/node-tools/node_modules/');
const { chromium } = require('playwright');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = (process.argv[2] || 'http://localhost:4173').replace(/\/$/, '');
const shots = process.argv[3] || null;
if (shots) mkdirSync(shots, { recursive: true });
const results = [];
const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond, extra: typeof extra === 'string' ? extra : JSON.stringify(extra) }); };
const OPT_OUT = '{"v":1,"on":false,"notice":1}';
const DESKTOP = { width: 1280, height: 800 };
const MOBILE = { width: 390, height: 844 };
const ASK_DELAY = 1500;

// ----- 另外兩種建置（off、單頁版） -----
const made = [];
const cleanup = [];
function build(name, env) {
  const out = `dist-e2e-game-${name}-${process.pid}`;
  made.push(join(root, out));
  const emptyGeo = mkdtempSync(join(tmpdir(), 'luopan-e2e-nogeo-'));
  made.push(emptyGeo);
  // 這兩種建置只驗遊戲化：不帶店點資料，免得和地圖的行為綁在一起
  execFileSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...process.env, OUT_DIR: out, GEO_DIR: emptyGeo, GEO_STRICT: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  return join(root, out);
}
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
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  return `http://127.0.0.1:${server.address().port}`;
}
async function extraBase(envName, name, env) {
  if (process.env[envName]) return process.env[envName].replace(/\/$/, '');
  return serve(build(name, env));
}

const browser = await chromium.launch();
const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const yesterday = new Date(Date.now() + 8 * 3600000 - 86400000).toISOString().slice(0, 10);
const siteData = await (await fetch(base + '/data/site-data.json')).json();
const ownerName = new Map([...siteData.cards.map((c) => [c.id, `${c.issuer} ${c.name}`]), ...siteData.payments.map((p) => [p.id, p.name])]);

// 把寫進 live region 的內容與時間記在 window.__live（{ id, n, at }）
const watchLive = () => {
  window.__live = [];
  document.addEventListener('DOMContentLoaded', () => new MutationObserver((ms) => {
    for (const m of ms) {
      const host = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest('[aria-live],[role=status],[role=alert]');
      if (!host) continue;
      let n = 0;
      for (const a of m.addedNodes) n += (a.textContent || '').length;
      if (m.type === 'characterData') n += m.target.data.length;
      if (n) window.__live.push({ id: host.id || host.className, n, at: performance.now() });
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true }));
};

/** 全新的瀏覽器情境（沒有任何 localStorage）。 */
async function fresh(options = {}, origin = base) {
  const ctx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, locale: 'zh-TW', ...options });
  await ctx.addInitScript(watchLive);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror ' + String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console ' + m.text()); });
  return { ctx, page, errs, origin };
}
/** 預先放進 localStorage（先開一個沒有指令的同源檔案再寫入）。values：{ 鍵: 字串或物件 }。 */
async function seed(page, values, origin = base) {
  await page.goto(origin + '/assets/favicon.svg');
  await page.evaluate((v) => { for (const [k, x] of Object.entries(v)) localStorage.setItem(k, typeof x === 'string' ? x : JSON.stringify(x)); }, values);
}
const rawGame = (page) => page.evaluate(() => localStorage.getItem('luopan.game'));
const game = async (page) => { const r = await rawGame(page); return r === null ? null : JSON.parse(r); };
const keys = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('luopan.')).sort());
const live = (page) => page.evaluate(() => window.__live.splice(0));
const toastText = (page) => page.evaluate(() => { const t = document.querySelector('#g-toast'); return t && !t.hidden ? t.innerText.trim() : ''; });
const toastShown = (page) => page.evaluate(() => { const t = document.querySelector('#g-toast'); return !!t && !t.hidden && t.children.length > 0; });
/** 打開主選單的「更多」（「我的羅盤」在裡面）。已經開著就不動。 */
const openMenu = async (page) => { if ((await page.getAttribute('.nav-toggle', 'aria-expanded')) !== 'true') await page.click('.nav-toggle'); };
const navText = (page) => page.evaluate(() => document.querySelector('#me-link')?.textContent || '');
const stripState = (page) => page.evaluate(() => { const s = document.querySelector('#g-strip'); return !s ? null : { hidden: s.hidden || !s.getClientRects().length, mode: s.dataset.mode || '', text: s.innerText }; });
const noOverflow = async (page, name) => ok(`${name} 無橫向捲動`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), await page.evaluate(() => `${document.documentElement.scrollWidth}/${window.innerWidth}`));
const snap = async (page, name, full = false) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: full }); };
/** 在首頁用搜尋框查一個通路（Enter 選第一個建議）。 */
async function query(page, text) {
  await page.fill('#f-q', text);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#results .result');
  await page.waitForTimeout(80);
}
const waitAsk = (page, timeout = 6000) => page.waitForSelector('#g-ask-yes', { state: 'visible', timeout });
const waitToast = (page, text, timeout = 16000) => page.waitForFunction((t) => { const el = document.querySelector('#g-toast'); return !!el && !el.hidden && el.innerText.includes(t); }, text, { timeout });
const waitToastGone = (page, timeout = 12000) => page.waitForFunction(() => document.querySelector('#g-toast')?.hidden === true, null, { timeout });
/** 等頁面捲動停下來（連續 200 毫秒沒有再動）。 */
const settle = (page) => page.evaluate(() => new Promise((done) => {
  let last = scrollY, still = 0;
  const t = setInterval(() => { if (scrollY === last) still += 50; else { still = 0; last = scrollY; } if (still >= 200) { clearInterval(t); done(); } }, 50);
}));
const closeToast = async (page) => { if (await page.locator('#g-close').isVisible()) await page.click('#g-close'); };
/** 兩個元素的 class 完全相同、寬度相同（差 1px 以內）、都看得見。 */
const samePair = (page, a, b) => page.evaluate(([x, y]) => {
  const ea = document.querySelector(x), eb = document.querySelector(y);
  if (!ea || !eb) return { same: false, why: '找不到元素' };
  const ra = ea.getBoundingClientRect(), rb = eb.getBoundingClientRect();
  const sa = getComputedStyle(ea), sb = getComputedStyle(eb);
  const look = (s) => [s.backgroundColor, s.color, s.borderTopColor, s.borderTopWidth, s.fontSize, s.fontWeight, s.borderRadius].join('|');
  return { same: ra.width > 40 && Math.abs(ra.width - rb.width) <= 1 && Math.abs(ra.height - rb.height) <= 1 && look(sa) === look(sb), cls: ea.className === eb.className, row: Math.abs(ra.top - rb.top) <= 1, w: [Math.round(ra.width), Math.round(rb.width)], look: [look(sa), look(sb)] };
}, [a, b]);
/** 選到的元素（看得見的）文字與實際背景的對比。 */
const contrasts = (page, sel) => page.evaluate((s) => {
  const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const m = c.match(/[\d.]+/g); if (m && (m.length < 4 || Number(m[3]) > 0.99)) return c; } return getComputedStyle(document.documentElement).backgroundColor || 'rgb(255, 255, 255)'; };
  return [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length && e.textContent.trim()).map((e) => ({ t: `${e.className || e.id || e.tagName}:${e.textContent.trim().slice(0, 8)}`, c: Math.round(ratio(getComputedStyle(e).color, bgOf(e)) * 100) / 100 }));
}, sel);
/** 跑一個情境；丟例外算失敗，不中斷其他情境。 */
const ONLY = process.env.E2E_GAME_ONLY || ''; // 除錯用：只跑名稱含這段文字的情境（正式驗收不要設）
async function scenario(name, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  const started = results.length;
  try { await fn(); } catch (e) { ok(`${name}：情境執行完成`, false, String(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ｜ ') : e)); }
  if (results.length === started) ok(`${name}：有斷言`, false);
}
/** 已同意、有一點進度的狀態（查過全聯、看過一張卡的條件，等級 2）。 */
const consentedState = (over = {}) => ({
  v: 1, on: true, notice: 1, since: today, xp: 34,
  day: { d: today, n: { query: 1, cond: 1, compare: 0 }, seen: ['q:pxmart', 'c:pxmart:cathay-cube'] },
  stats: { q: 1, days: 1, cond: 1, cmp: 0 },
  rose: { N: 0, NE: 3, E: 0, SE: 0, S: 0, SW: 0, W: 0, NW: 0, C: 0 },
  badges: { 'first-query': today }, quests: { q1: today, q2: today },
  flags: { nearby: 0, capKnown: 0, wallet: 0, noCard: 0 }, onboard: 'open', fresh: [], ...over,
});
/** 同上，而且已經算過「整理自己的卡」（勾了卡的人載入時就會補記這一項；種子先帶著，其餘數字才不會跟著變）。 */
const withCard = (over = {}) => consentedState({
  flags: { nearby: 0, capKnown: 0, wallet: 1, noCard: 0 },
  quests: { q1: today, q2: today, q3: today }, badges: { 'first-query': today, 'wallet-set': today }, ...over,
});
const sessionKeys = (page) => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('luopan.')).sort());
/** 通知區與某個元素的位置關係（都看得見時）。covered：有重疊；inView：元素在黏頂頁首下面、畫面裡面。 */
const coverOf = (page, sel) => page.evaluate((x) => {
  const t = document.querySelector('#g-toast'), e = document.querySelector(x);
  if (!t || t.hidden || !e) return null;
  const a = e.getBoundingClientRect(), b = t.getBoundingClientRect();
  const head = document.querySelector('.site-header').getBoundingClientRect().bottom;
  return { covered: a.bottom > b.top + 1 && a.top < b.bottom - 1 && a.right > b.left + 1 && a.left < b.right - 1, inView: a.top >= head - 1 && a.bottom <= innerHeight + 1, el: [Math.round(a.top), Math.round(a.bottom)], toast: [Math.round(b.top), Math.round(b.bottom)], pct: Math.round(b.height / innerHeight * 100) };
}, sel);
// 詢問的全文要列出實際會存的東西（和 luopan.game 的欄位對得上）：次數與天數、類別、日期、幾個註記、當天的清單
const STORED_WORDS = ['次數', '有查詢的天數', '通路類別', '開始記錄', '取得徽章、完成任務的日期', '整理過自己的卡', '看過有上限的條件', '當天查過的通路與看過條件的卡', '比較過的通路'];
const hasGeo = await (async () => { const { ctx, page } = await fresh(); await page.goto(base + '/me/'); const v = await page.evaluate(() => document.body.dataset.geo === '1'); await ctx.close(); return v; })();
const gameMode = await (async () => { const { ctx, page } = await fresh(); await page.goto(base + '/me/'); const v = await page.evaluate(() => document.body.dataset.game); await ctx.close(); return v; })();
if (gameMode !== 'ask') { console.error(`這支驗收要對 game.config.json 的 default 是 "ask" 的建置跑（目前是 ${gameMode}）`); await browser.close(); process.exit(2); }

// =====================================================================================================
// 1. 全新瀏覽器進首頁；先問再記（手機與桌機各跑一次）
// =====================================================================================================
for (const vp of [{ name: 'desktop', size: DESKTOP }, { name: 'mobile', size: MOBILE }]) {
  await scenario(`${vp.name} 首頁與先問再記`, async () => {
    const { ctx, page, errs } = await fresh({ viewport: vp.size });
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    const s = await page.evaluate(() => {
      const el = document.querySelector('#g-strip');
      const cs = getComputedStyle(el);
      return { hidden: el.hidden, tag: el.tagName, pos: cs.position, mode: el.dataset.mode, role: el.getAttribute('role'), live: el.getAttribute('aria-live'), dialogs: document.querySelectorAll('dialog, [role="dialog"], [role="alertdialog"], [aria-modal]').length, active: document.activeElement === document.body, text: el.innerText, inMain: !!el.closest('main') };
    });
    ok(`${vp.name} 全新瀏覽器：任務條出現，是詢問版（頁內一塊、不是彈出視窗、不搶焦點、不是 live region）`, !s.hidden && s.mode === 'ask' && s.pos === 'static' && s.inMain && s.dialogs === 0 && s.active && !s.role && !s.live && s.text.includes('第一次來') && s.text.includes('不記金額與位置') && s.text.includes('沒有獎品'), s);
    ok(`${vp.name} 任務條的詢問列出會存什麼（次數與天數、類別、日期、整理卡的註記、當天的清單），並附「看完整說明」連到「我的羅盤」`, ['查詢次數與天數', '查過的通路類別', '取得徽章與完成任務的日期', '整理過自己的卡', '當天查過的通路與看過條件的卡'].every((x) => s.text.includes(x)) && /\/me\/(index\.html)?$/.test(await page.getAttribute('#g-strip-more', 'href')) && (await page.locator('#g-strip-more').textContent()) === '看完整說明', s.text);
    const pair = await samePair(page, '#g-strip-yes', '#g-strip-no');
    ok(`${vp.name} 任務條的兩顆按鈕 class、寬度與樣式相同`, pair.same && pair.cls && pair.row, pair);
    ok(`${vp.name} 全新瀏覽器：localStorage 沒有 luopan.game，主選單是「我的羅盤」，通知區藏著`, (await rawGame(page)) === null && (await navText(page)) === '我的羅盤' && !(await toastShown(page)) && (await page.getAttribute('#me-link', 'aria-label')) === null, `${await rawGame(page)}｜${await navText(page)}`);
    ok(`${vp.name} 進首頁沒有寫任何 live region`, (await live(page)).length === 0);
    await noOverflow(page, `${vp.name} 首頁（詢問版任務條）`);
    await page.locator('#g-strip').scrollIntoViewIfNeeded();
    await snap(page, `${vp.name}-home-strip-ask`);
    await page.evaluate(() => window.scrollTo(0, 0));

    await query(page, '全聯');
    ok(`${vp.name} 先問再記：查詢後、回應前沒有 luopan.game`, (await rawGame(page)) === null);
    await waitAsk(page);
    await page.waitForTimeout(120);
    const log = await live(page);
    const said = log.filter((x) => x.id === 'r-status').pop();
    const asked = log.find((x) => x.id.includes('g-toast') || x.id === 'g-toast');
    ok(`${vp.name} 先問再記：通知區的詢問在查詢器播報之後至少 ${ASK_DELAY - 100} 毫秒才出現`, said && asked && asked.at - said.at >= ASK_DELAY - 100, `${said && Math.round(said.at)} → ${asked && Math.round(asked.at)}`);
    const t = await page.evaluate(() => {
      const el = document.querySelector('#g-toast');
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { role: el.getAttribute('role'), pos: cs.position, text: el.innerText, focusInside: el.contains(document.activeElement), active: document.activeElement?.id || document.activeElement?.tagName, prev: el.previousElementSibling?.className, modal: document.querySelectorAll('dialog, [role="dialog"], [aria-modal]').length, bottomGap: Math.round(innerHeight - r.bottom), w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight, more: document.querySelector('#g-ask-more')?.getAttribute('href') || '', moreText: document.querySelector('#g-ask-more')?.textContent || '' };
    });
    // 寬螢幕的通知區是全文；窄或矮的畫面是短版（全文會蓋掉三到五成的畫面），重點都在，後面接到全文的連結
    const wide = vp.name === 'desktop';
    const words = wide
      ? ['不記金額', '不記位置', '沒有獎品', '不能兌換', '不會上傳', '隨時關閉或清除', '當天查過的通路與看過條件的卡', '按「好」之前', ...STORED_WORDS, ...(hasGeo ? ['用過附近清單'] : [])]
      : ['不記金額', '不記位置', '沒有獎品', '不會上傳', '隨時關閉或清除', '當天查過的通路與看過條件的卡', '次數', '查過的類別'];
    ok(`${vp.name} 詢問：role=status、固定在畫面下方、不搶焦點、不是對話框，文字講清楚記什麼、不記什麼`, t.role === 'status' && t.pos === 'fixed' && !t.focusInside && t.modal === 0 && t.bottomGap >= 8 && t.w <= 28 * 16 + 1 && t.w <= t.vw - 16
      && words.every((x) => t.text.includes(x)) && (hasGeo || !t.text.includes('附近清單')), t);
    if (wide) ok('desktop 通知區的詢問是全文：不另外放「看完整說明」連結，高度不超過畫面的四成', t.more === '' && t.h <= t.vh * 0.4, t);
    else ok('mobile 通知區的詢問是短版：高度不超過畫面的四分之一，附「看完整說明」連到「我的羅盤」（那一頁最上面是全文）', t.h <= t.vh * 0.25 && /\/me\/(index\.html)?$/.test(t.more) && t.moreText === '看完整說明', t);
    ok(`${vp.name} 詢問在 DOM 裡緊接在頁首之後`, t.prev === 'site-header', t.prev);
    const tp = await samePair(page, '#g-ask-yes', '#g-ask-no');
    ok(`${vp.name} 詢問的兩顆按鈕 class、寬度與樣式相同`, tp.same && tp.cls && tp.row, tp);
    ok(`${vp.name} 出現詢問時仍然沒有 luopan.game`, (await rawGame(page)) === null);
    await snap(page, `${vp.name}-toast-ask`);
    await noOverflow(page, `${vp.name} 首頁（詢問開著）`);
    // 詢問開著時：頁面其他地方照常可以操作（不擋操作）
    const hit = await page.evaluate(() => { const h = document.querySelector('#results h2'); const r = h.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 5, r.top + 5); return h.contains(top) || top === h; });
    ok(`${vp.name} 詢問不擋住結果區的操作`, hit);
    // 鍵盤：從頁首最後一個可聚焦元素按一次 Tab 就到詢問的第一顆按鈕
    const lastHeader = await page.evaluate(() => { const list = [...document.querySelectorAll('.site-header a[href], .site-header button')].filter((e) => e.getClientRects().length); const el = list[list.length - 1]; el.focus(); return el.className; });
    await page.keyboard.press('Tab');
    // 短版的說明文字裡有「看完整說明」連結，照閱讀順序排在按鈕前面：一次 Tab 進到詢問（那個連結），再一次到第一顆按鈕
    const firstStop = await page.evaluate(() => document.activeElement?.id);
    if (!wide && firstStop === 'g-ask-more') await page.keyboard.press('Tab');
    ok(`${vp.name} 從頁首最後一個可聚焦元素按一次 Tab 就進到詢問${wide ? '的第一顆按鈕' : '（說明裡的「看完整說明」），再按一次到第一顆按鈕'}`, firstStop === (wide ? 'g-ask-yes' : 'g-ask-more') && (await page.evaluate(() => document.activeElement?.id)) === 'g-ask-yes', `${lastHeader} → ${firstStop} → ${await page.evaluate(() => document.activeElement?.id)}`);
    // 通知不蓋住取得焦點的元素：一路 Tab 下去，焦點所在的元素不會被通知區蓋住
    const covered = [];
    for (let i = 0; i < 24; i++) {
      await page.keyboard.press('Tab');
      await settle(page); // 頁面的捲動是平滑的：等它停下來再量
      const c = await page.evaluate(() => {
        const el = document.querySelector('#g-toast'), a = document.activeElement;
        if (!el || el.hidden || !a || a === document.body || el.contains(a)) return null;
        const x = a.getBoundingClientRect(), y = el.getBoundingClientRect();
        const hit = x.width > 0 && x.bottom > y.top + 1 && x.top < y.bottom - 1 && x.right > y.left + 1 && x.left < y.right - 1;
        return hit ? `${a.tagName}#${a.id}.${a.className}` : null;
      });
      if (c) covered.push(c);
    }
    ok(`${vp.name} 通知不蓋住取得焦點的元素（詢問開著時連按 24 次 Tab，每次等捲動停下來）`, covered.length === 0 && (await toastShown(page)), covered.join('、'));
    await page.click('#g-ask-yes');
    await page.waitForTimeout(150);
    const g = await game(page);
    ok(`${vp.name} 先問再記：按「好，開始記錄」之後 luopan.game.xp 才是 17、notice 是 1`, g && g.xp === 17 && g.notice === 1 && g.on === true && g.since === today && g.quests.q1 === today && g.badges['first-query'] === today, g);
    ok(`${vp.name} 按「好」之後顯示確認文字，焦點接到確認訊息的關閉鈕`, (await toastText(page)).includes('已開始記錄。可以隨時在「我的羅盤」關閉或清除。') && (await page.evaluate(() => document.activeElement?.id)) === 'g-close', await toastText(page));
    const st = await stripState(page);
    ok(`${vp.name} 同意後任務條變成進度與下一步`, st && !st.hidden && st.mode === 'task' && st.text.includes('新手任務 1／5，下一步：打開一張結果卡的條件') && st.text.includes('看我的羅盤') && st.text.includes('不用了'), st);
    ok(`${vp.name} 同意後主選單顯示等級，aria-label 講清楚`, (await navText(page)) === '我的羅盤 Lv 1' && (await page.getAttribute('#me-link', 'aria-label')) === '我的羅盤：等級 1，查看進度與設定', await navText(page));
    await snap(page, `${vp.name}-toast-confirm`);
    await page.locator('#g-strip').scrollIntoViewIfNeeded();
    await snap(page, `${vp.name}-home-strip-task`);
    await noOverflow(page, `${vp.name} 首頁（進度版任務條）`);
    // 列印：任務條、通知與主選單的「我的羅盤」都不印
    await page.emulateMedia({ media: 'print' });
    const printed = await page.evaluate(() => ['#g-strip', '#g-toast', '#me-link'].filter((s) => { const e = document.querySelector(s); return e && e.getClientRects().length > 0; }));
    ok(`${vp.name} 列印時不出現任務條、通知與主選單的「我的羅盤」`, printed.length === 0 && (await toastShown(page)), printed.join('、'));
    await page.emulateMedia({ media: 'screen' });
    ok(`${vp.name} 首頁流程沒有錯誤`, errs.length === 0, errs.join('｜'));
    await ctx.close();
  });
}

// =====================================================================================================
// 2. 全新瀏覽器直接進通路頁
// =====================================================================================================
await scenario('直接進通路頁', async () => {
  const { ctx, page, errs } = await fresh();
  await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(ASK_DELAY + 700);
  ok('全新瀏覽器直接進通路頁：live region 沒有任何寫入、luopan.game 不存在、沒有詢問', (await live(page)).length === 0 && (await rawGame(page)) === null && !(await toastShown(page)) && (await page.locator('#r-status').textContent()) === '');
  await page.locator('#r-card-list .result details.cond > summary').first().click();
  await page.fill('#f-amount', '2000');
  await page.waitForTimeout(500);
  ok('通路頁：展開一筆條件、改金額之後 luopan.game 仍然不存在', (await rawGame(page)) === null);
  await waitAsk(page);
  ok('通路頁：1.5 秒後通知區出現詢問（焦點在金額欄也照常出現，而且沒有搶走焦點），luopan.game 仍不存在', (await rawGame(page)) === null && (await page.evaluate(() => document.activeElement?.id)) === 'f-amount');
  await page.click('#g-ask-yes');
  await page.waitForTimeout(150);
  const g = await game(page);
  // 自動觸發的那次查詢在同意前連記憶體都不記：只有條件（2＋方位 5＋任務二 10）與換金額（2＋任務四 10）
  ok('通路頁：按「好」之後，這次瀏覽親手做的進度一起寫入（進頁面自動算的那次不算）', g && g.xp === 29 && g.stats.q === 0 && g.stats.cond === 1 && g.stats.cmp === 1 && g.rose.NE === 2 && g.quests.q2 === today && g.quests.q4 === today && !g.quests.q1, g);
  ok('通路頁流程沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// =====================================================================================================
// 3. 不回應就不記
// =====================================================================================================
await scenario('不回應就不記', async () => {
  const { ctx, page, errs } = await fresh();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.mouse.move(5, 5);
  await query(page, '全聯');
  await waitAsk(page);
  const t0 = Date.now();
  await waitToastGone(page, 23000);
  const stayed = Date.now() - t0;
  ok('不回應：詢問大約 20 秒後自己收起', stayed >= 18500 && stayed <= 22500, `${stayed} 毫秒`);
  ok('不回應：收起後 luopan.game 不存在', (await rawGame(page)) === null);
  await query(page, '7-11');
  await page.waitForTimeout(ASK_DELAY + 1200);
  ok('不回應：同一頁再查別的通路不會再跳一次，仍然沒有 luopan.game', !(await toastShown(page)) && (await rawGame(page)) === null);
  const st = await stripState(page);
  ok('不回應：頁內的任務條仍是詢問版（想回答隨時可以回答）', st && !st.hidden && st.mode === 'ask');
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  ok('不回應：重新載入後 luopan.game 仍不存在，主選單是「我的羅盤」', (await rawGame(page)) === null && (await navText(page)) === '我的羅盤');
  // 放著沒回答之後：這個分頁不再用通知區問（一般版換頁會重新載入，不這樣做就是每一頁都再跳一次）
  await query(page, '全聯');
  await page.waitForTimeout(ASK_DELAY + 1500);
  ok('不回應：重新載入之後再查，通知區不再跳詢問；頁內的任務條仍是詢問版；仍然沒有 luopan.game', !(await toastShown(page)) && (await rawGame(page)) === null && (await stripState(page)).mode === 'ask');
  ok('不回應：只在這個分頁留了「問過了」的註記（sessionStorage 的 luopan.asked），localStorage 沒有多出遊戲化的鍵', JSON.stringify(await sessionKeys(page)) === '["luopan.asked"]' && (await page.evaluate(() => sessionStorage.getItem('luopan.asked'))) === '1' && !(await keys(page)).includes('luopan.game'), `${await sessionKeys(page)}｜${await keys(page)}`);
  ok('不回應的流程沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// 按 × 收起也等於沒有回答；之後這個分頁換頁也不再跳（查核 GE-2），頁內的詢問還在
await scenario('先收起之後這個分頁不再問', async () => {
  const { ctx, page, errs } = await fresh({ viewport: MOBILE });
  await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
  await page.locator('#r-card-list .result details.cond > summary').first().click();
  await waitAsk(page);
  await page.click('#g-ask-later');
  await page.waitForTimeout(100);
  ok('按「先收起」：詢問收起、什麼都沒寫', !(await toastShown(page)) && (await rawGame(page)) === null && (await page.locator('#g-ask-later').count()) === 0);
  let again = 0;
  for (const ch of ['carrefour', 'seven-eleven', 'familymart']) {
    await page.goto(`${base}/channels/${ch}/`, { waitUntil: 'networkidle' });
    await page.locator('#r-card-list .result details.cond > summary').first().click();
    await page.waitForTimeout(ASK_DELAY + 1200);
    if (await toastShown(page)) again++;
  }
  ok('按「先收起」之後換到另外三個通路頁、各展開一筆條件：通知區都不再跳詢問，luopan.game 仍不存在', again === 0 && (await rawGame(page)) === null, `又跳了 ${again} 次`);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok('按「先收起」之後：首頁的任務條仍是詢問版（頁內的詢問還在，想回答隨時可以）', (await stripState(page)).mode === 'ask');
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#me-ask-yes');
  await page.locator('#me-stored > summary').click();
  await page.waitForSelector('#me-stored .g-store');
  const st = await page.locator('#me-stored').innerText();
  ok('「看看存了什麼」照實列出這個分頁的「已經問過」註記與原始內容', st.includes('已經問過') && st.includes('沒有任何查詢內容') && st.includes('關掉分頁就消失') && (await page.locator('#me-raw pre').textContent()).includes('luopan.asked') && st.includes('等級與徽章：目前沒有儲存任何紀錄。'), st.slice(0, 200));
  await page.click('#me-ask-yes');
  await page.waitForTimeout(200);
  ok('之後在「我的羅盤」按「好」：開始記錄，「已經問過」的註記一併拿掉', (await game(page))?.notice === 1 && (await sessionKeys(page)).length === 0, await sessionKeys(page));
  ok('先收起的流程沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// 焦點不在通知區裡也能用 Esc 收起（查核 GE-1）；搜尋建議開著時那一下 Esc 留給它
await scenario('Esc 收起通知區', async () => {
  const { ctx, page, errs } = await fresh();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(page, '全聯');
  await waitAsk(page);
  const outside = await page.evaluate(() => !document.querySelector('#g-toast').contains(document.activeElement));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  ok('焦點在通知區外面時按 Esc：詢問收起（等於沒有回答），什麼都沒寫', outside && !(await toastShown(page)) && (await rawGame(page)) === null);
  await ctx.close();
  const f = await fresh();
  await f.page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(f.page, '全聯');
  await waitAsk(f.page);
  await f.page.click('#f-q');
  await f.page.fill('#f-q', '家');
  await f.page.waitForSelector('#f-suggest:not([hidden])');
  await f.page.keyboard.press('Escape');
  await f.page.waitForTimeout(150);
  ok('搜尋建議開著時按 Esc：先收起建議，通知區的詢問還在', (await f.page.evaluate(() => document.querySelector('#f-suggest').hidden)) && (await toastShown(f.page)));
  await f.page.keyboard.press('Escape');
  await f.page.waitForTimeout(150);
  ok('再按一次 Esc：詢問收起', !(await toastShown(f.page)) && (await rawGame(f.page)) === null);
  ok('Esc 的流程沒有錯誤', errs.length === 0 && f.errs.length === 0, [...errs, ...f.errs].join('｜'));
  await f.ctx.close();
});

// 觸控沒有「游標停留」：手指點在詢問上代表還在讀，重新計時（查核 GE-3）
await scenario('觸控時詢問不會讀到一半消失', async () => {
  const { ctx, page, errs } = await fresh({ viewport: MOBILE, hasTouch: true, isMobile: true });
  await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
  await page.locator('#r-card-list .result details.cond > summary').first().tap();
  await waitAsk(page);
  let alive = true;
  for (let i = 0; i < 5 && alive; i++) { // 每 5 秒點一下說明文字，共 25 秒（原本 20 秒就收起）
    await page.waitForTimeout(5000);
    alive = await toastShown(page);
    if (alive) await page.locator('#g-toast-text').tap({ position: { x: 24, y: 12 } });
  }
  ok('觸控：每 5 秒點一下詢問的文字，25 秒後詢問還在，而且點文字不算回答', alive && (await toastShown(page)) && (await rawGame(page)) === null);
  const t0 = Date.now();
  await waitToastGone(page, 23000);
  const stayed = Date.now() - t0;
  ok('觸控：不再碰它之後大約 20 秒自己收起，什麼都沒寫', stayed >= 18500 && stayed <= 22500 && (await rawGame(page)) === null, `${stayed} 毫秒`);
  ok('觸控的流程沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// 通知區出現時不蓋住正在操作的地方（查核 GE-1）：剛點開的條件、正在打字的金額欄
for (const vp of [{ name: '390×844', size: MOBILE }, { name: '320×568', size: { width: 320, height: 568 } }, { name: '640×400（放大 200%）', size: { width: 640, height: 400 } }]) {
  await scenario(`通知區不蓋住正在操作的地方 ${vp.name}`, async () => {
    for (const agreed of [false, true]) {
      const who = agreed ? '已同意的通知' : '第一次詢問';
      const { ctx, page, errs } = await fresh({ viewport: vp.size });
      if (agreed) await seed(page, { 'luopan.game': { v: 1, on: true, notice: 1 } });
      await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
      // 把第三張結果卡的「條件…」摘要捲到畫面下緣（通知區會出現的地方），然後點開
      await page.evaluate(() => { const el = document.querySelectorAll('#r-card-list .result details.cond > summary')[2]; el.id = 't-sum'; window.scrollBy({ top: el.getBoundingClientRect().bottom - innerHeight + 30, behavior: 'instant' }); });
      await settle(page);
      await page.click('#t-sum');
      if (agreed) await waitToast(page, '', 8000); else await waitAsk(page);
      await page.waitForTimeout(500);
      await settle(page);
      const c = await coverOf(page, '#t-sum');
      ok(`${vp.name} ${who}：出現時不蓋住剛點的「條件…」摘要，摘要仍在畫面內`, c && !c.covered && c.inView && (await page.evaluate(() => document.querySelector('#t-sum').parentElement.open)), c);
      if (!agreed) ok(`${vp.name} 第一次詢問的高度不超過畫面的四成二`, c && c.pct <= 42, c);
      ok(`${vp.name} ${who}：沒有錯誤`, errs.length === 0, errs.join('｜'));
      await ctx.close();
    }
    // 金額欄在畫面下半、正在打字：詢問出現時金額欄不被蓋住，焦點也沒被搶走
    const { ctx, page } = await fresh({ viewport: vp.size });
    await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
    await page.evaluate(() => { const el = document.querySelector('#f-amount'); window.scrollBy({ top: el.getBoundingClientRect().bottom - innerHeight + 24, behavior: 'instant' }); });
    await settle(page);
    await page.click('#f-amount');
    await page.keyboard.press('Control+A');
    await page.keyboard.type('2345');
    await waitAsk(page);
    await page.waitForTimeout(500);
    await settle(page);
    const c = await coverOf(page, '#f-amount');
    ok(`${vp.name} 正在金額欄打字時出現詢問：金額欄不被蓋住、仍在畫面內，焦點留在金額欄，luopan.game 不存在`, c && !c.covered && c.inView && (await page.evaluate(() => document.activeElement?.id)) === 'f-amount' && (await page.inputValue('#f-amount')) === '2345' && (await rawGame(page)) === null, c);
    await ctx.close();
  });
}

// =====================================================================================================
// 4. 按「不用」：通知區的與任務條的各測一次
// =====================================================================================================
await scenario('按不用（通知區）', async () => {
  const { ctx, page, errs } = await fresh();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(page, '全聯');
  await waitAsk(page);
  await page.click('#g-ask-no');
  await page.waitForTimeout(150);
  ok('通知區按「不用」：luopan.game 正好是 { v:1, on:false, notice:1 }', (await rawGame(page)) === OPT_OUT, await rawGame(page));
  const st = await stripState(page);
  ok('通知區按「不用」：任務條消失、主選單是「我的羅盤」、顯示確認文字', st && st.hidden && (await navText(page)) === '我的羅盤' && (await toastText(page)).includes('好，不會記錄。之後想用，可以到「我的羅盤」打開。'), `${JSON.stringify(st)}｜${await toastText(page)}`);
  await closeToast(page);
  await query(page, '7-11');
  await page.locator('#results .result details.cond > summary').first().click();
  await page.waitForTimeout(ASK_DELAY + 1200);
  ok('通知區按「不用」：之後查詢與看條件不再改變 luopan.game，也不再詢問', (await rawGame(page)) === OPT_OUT && !(await toastShown(page)));
  await page.reload({ waitUntil: 'networkidle' });
  await query(page, '好市多');
  await page.waitForTimeout(ASK_DELAY + 1200);
  ok('通知區按「不用」：重新載入後也不問、不記，任務條不出現', (await rawGame(page)) === OPT_OUT && !(await toastShown(page)) && (await stripState(page)).hidden);
  ok('按不用（通知區）沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});
await scenario('按不用（任務條）', async () => {
  const { ctx, page, errs } = await fresh();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.focus('#g-strip-no');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  ok('任務條按「不用」：luopan.game 正好是 { v:1, on:false, notice:1 }', (await rawGame(page)) === OPT_OUT, await rawGame(page));
  const st = await stripState(page);
  const a = await page.evaluate(() => ({ id: document.activeElement?.id, desc: document.activeElement?.getAttribute('aria-describedby'), text: document.querySelector('#g-toast-text')?.textContent }));
  ok('任務條按「不用」：任務條消失、主選單是「我的羅盤」、確認文字出現，焦點沒有掉到 body（移到確認訊息的關閉鈕，按鈕有指到訊息）', st && st.hidden && (await navText(page)) === '我的羅盤' && a.id === 'g-close' && a.desc === 'g-toast-text' && a.text === '好，不會記錄。之後想用，可以到「我的羅盤」打開。', a);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  ok('任務條按「不用」：關掉確認訊息後焦點回到主要內容', !(await toastShown(page)) && (await page.evaluate(() => document.activeElement?.id)) === 'main', await page.evaluate(() => document.activeElement?.id));
  await query(page, '全聯');
  await page.waitForTimeout(ASK_DELAY + 1200);
  ok('任務條按「不用」：之後查詢不再改變 luopan.game，也不再詢問', (await rawGame(page)) === OPT_OUT && !(await toastShown(page)));
  ok('按不用（任務條）沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// =====================================================================================================
// 5. 已同意的人的一趟：任務、通知、去重、官方來源、我的羅盤頁
// =====================================================================================================
await scenario('已同意的一趟', async () => {
  const { ctx, page, errs } = await fresh();
  await ctx.route((url) => !url.href.startsWith(base), (r) => r.abort()); // 攔下外部導覽（官方來源）
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.mouse.move(5, 5);
  await page.click('#g-strip-yes');
  await page.waitForTimeout(150);
  let g = await game(page);
  ok('任務條按「好」：寫入完整狀態（xp 0、notice 1），焦點留在任務條', g && g.xp === 0 && g.notice === 1 && g.on === true && (await page.evaluate(() => document.activeElement?.id)) === 'g-strip-link' && (await toastText(page)).includes('已開始記錄'), g);
  ok('剛同意、還沒有紀錄：主選單是「我的羅盤」', (await navText(page)) === '我的羅盤');
  await closeToast(page);

  await query(page, '全聯');
  g = await game(page);
  ok('已同意：查一個通路立刻寫入 17（2＋方位 5＋任務一 10），沒有每日報到加分', g.xp === 17 && g.stats.q === 1 && g.stats.days === 1 && g.quests.q1 === today, g);
  await waitToast(page, '拿到徽章「初次啟航」');
  ok('第一則通知：徽章優先於任務，後面接「另有 1 項新進度」', (await toastText(page)).startsWith('拿到徽章「初次啟航」，另有 1 項新進度'), await toastText(page));
  await closeToast(page);
  await query(page, '全聯');
  await page.waitForTimeout(200);
  ok('同一通路同一天查兩次，第二次經驗值不變', (await game(page)).xp === 17 && (await game(page)).stats.q === 1);

  // 展開第一張結果卡的條件：任務二完成，升到等級 2
  const first = page.locator('#results .result').first();
  const firstOwner = await first.getAttribute('data-owner');
  const tCond = Date.now();
  await first.locator('details.cond > summary').click();
  await page.waitForTimeout(150);
  g = await game(page);
  ok('展開一張結果卡的條件：任務二完成、等級 2', g.quests.q2 === today && g.xp >= 34 && g.stats.cond === 1 && g.day.seen.includes(`c:pxmart:${firstOwner}`), g);
  ok('升到等級 2：主選單變成「我的羅盤 Lv 2」', (await navText(page)) === '我的羅盤 Lv 2' && (await page.getAttribute('#me-link', 'aria-label')) === '我的羅盤：等級 2，查看進度與設定', await navText(page));
  ok('通知延後出現：展開當下沒有通知', !(await toastShown(page)));
  await waitToast(page, '等級 2：先查再付');
  const shownAt = Date.now();
  const note = await page.evaluate(() => document.querySelector('#g-toast-text').textContent);
  const focusAfter = await page.evaluate(() => document.querySelector('#g-toast').contains(document.activeElement));
  ok('升級通知：一則、不超過 40 字、延後至少 1.4 秒、不搶焦點、有「關閉通知」按鈕', [...note].length <= 40 && note.startsWith('等級 2：先查再付') && shownAt - tCond >= 1400 && !focusAfter && (await page.locator('#g-close').textContent()) === '關閉通知', `${note}（${[...note].length} 字，${shownAt - tCond} 毫秒後）`);
  await snap(page, 'desktop-toast-levelup');
  await waitToastGone(page);
  const stay = Date.now() - shownAt;
  ok('升級通知：大約 8 秒後自己收起', stay >= 7000 && stay <= 9800, `${stay} 毫秒`);

  // 重複展開同一張、列印前後自動展開：都不重複計分
  const before = await rawGame(page);
  await first.locator('details.cond > summary').click();
  await first.locator('details.cond > summary').click();
  await page.evaluate(() => { window.dispatchEvent(new Event('beforeprint')); window.dispatchEvent(new Event('afterprint')); });
  await page.waitForTimeout(200);
  ok('重複展開同一張、列印前後自動展開，都不重複計分', (await rawGame(page)) === before);

  // 點官方來源連結：完全不變
  const src = first.locator('details.cond a[target="_blank"]').first();
  if (!(await first.locator('details.cond').evaluate((d) => d.open))) await first.locator('details.cond > summary').click();
  ok('結果卡的條件裡有官方來源連結', (await src.count()) === 1 && (await rawGame(page)) === before);
  const [popup] = await Promise.all([ctx.waitForEvent('page'), src.click()]);
  await popup.close().catch(() => {});
  await page.waitForTimeout(ASK_DELAY + 1000);
  ok('點官方來源連結（攔下外部導覽）：luopan.game 完全不變、沒有通知', (await rawGame(page)) === before && !(await toastShown(page)));

  // 再展開另一張卡的條件：任務五完成
  const second = page.locator('#results .result').nth(1);
  await second.locator('details.cond > summary').click();
  await page.waitForTimeout(150);
  g = await game(page);
  ok('再展開另一張卡的條件：任務五完成', g.quests.q5 === today && g.stats.cond === 2, g.quests);
  const strip3 = await page.evaluate(() => ({ text: document.querySelector('#g-strip-text').textContent, href: document.querySelector('#g-strip-link').getAttribute('href') }));
  ok('任務條「下一步」到任務三：文字是「告訴羅盤你有哪些卡，沒有也可以」、連結到 me/#cards、不含「這一頁」', strip3.text === '新手任務 3／5，下一步：告訴羅盤你有哪些卡，沒有也可以' && /(^|\/)me\/#cards$/.test(strip3.href) && !strip3.text.includes('這一頁'), strip3);
  // 第二張卡如果有回饋上限，會同時拿到徽章「上限心裡有數」（徽章排在任務前面）
  await waitToast(page, '', 16000);
  await page.waitForSelector('#g-toast-text');
  const second5 = await page.locator('#g-toast-text').textContent();
  ok('任務五的通知：一則（同時有徽章時徽章在前、任務併成「另有 1 項新進度」）', second5 === '完成新手任務：再看另一張卡的條件，比一比' || second5 === '拿到徽章「上限心裡有數」，另有 1 項新進度', second5);
  await closeToast(page);

  // 改金額：任務四完成；焦點在金額欄時通知不出現，離開後才出現
  await page.fill('#f-amount', '3000');
  await page.waitForTimeout(400);
  g = await game(page);
  ok('改金額：任務四完成', g.quests.q4 === today && g.stats.cmp === 1, g.quests);
  await page.waitForTimeout(10500); // 超過兩則通知的最短間隔與延後時間
  ok('焦點在金額欄時通知不出現', !(await toastShown(page)) && (await page.evaluate(() => document.activeElement?.id)) === 'f-amount');
  await page.locator('#results h2').first().focus();
  await waitToast(page, '完成新手任務：換個金額或篩選條件再比一次', 4000);
  ok('焦點離開金額欄後通知才出現', true);
  await closeToast(page);
  ok('已同意的任務條仍在（還差任務三）', (await stripState(page)).mode === 'task' && (await page.locator('#g-strip-text').textContent()).startsWith('新手任務 4／5'));

  // 從任務條到 me/#cards
  await page.click('#g-strip-link');
  await page.waitForSelector('#me-app #cards');
  await page.waitForTimeout(700);
  const landed = await page.evaluate(() => ({ hash: location.hash, active: document.activeElement?.id, top: Math.round(document.querySelector('#cards').getBoundingClientRect().top), vh: innerHeight }));
  ok('任務條的連結到「我的羅盤」的我的卡區塊（內容是後畫的，仍會捲到並把焦點放在標題）', landed.hash === '#cards' && landed.active === 'me-cards-h' && landed.top >= 0 && landed.top < landed.vh * 0.6, landed);

  // 勾兩張卡：任務三完成，五項都完成後任務條消失
  await page.goto(base + '/cards/', { waitUntil: 'networkidle' });
  const ownIds = await page.evaluate(() => [...document.querySelectorAll('[data-own]')].slice(0, 2).map((e) => e.dataset.own));
  await page.locator('[data-own]').nth(0).check();
  await page.locator('[data-own]').nth(1).check();
  await page.waitForTimeout(150);
  g = await game(page);
  ok('勾一張卡：任務三完成；五項都完成後 onboard 是 done', g.quests.q3 === today && g.onboard === 'done' && g.flags.wallet === 1 && g.badges['wallet-set'] === today, g.quests);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok('五項完成後首頁的任務條消失', (await stripState(page)).hidden);

  // 已同意之後再進通路頁：經驗值有增加但沒有任何通知與播報
  const xp0 = (await game(page)).xp;
  await page.goto(base + '/channels/seven-eleven/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(ASK_DELAY + 1200);
  g = await game(page);
  ok('已同意之後再進通路頁：經驗值有增加（靜默入帳），但沒有任何通知與播報', g.xp === xp0 + 7 && g.rose.N === 1 && (await live(page)).length === 0 && !(await toastShown(page)) && (await page.locator('#r-status').textContent()) === '', `${xp0} → ${g.xp}`);
  ok('靜默取得的項目記在 fresh，等到「我的羅盤」才標「新」', g.fresh.includes('rose:N'), g.fresh);

  // 「我的羅盤」頁（已同意）
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#me-app .g-cards');
  const me = await page.evaluate(() => {
    const q = (s) => [...document.querySelectorAll(s)];
    const p = document.querySelector('progress.g-xp');
    return {
      sections: q('#me-app section').map((s) => `${s.id}:${s.querySelector('h2')?.textContent}`),
      level: document.querySelector('.g-level')?.textContent, progress: p ? [p.tagName, p.getAttribute('value'), p.getAttribute('max'), p.getAttribute('aria-label')] : null,
      xpText: document.querySelector('#me-xp-text')?.textContent,
      quests: q('.g-quests > li').map((li) => li.querySelector('.g-state')?.textContent.trim()),
      rose: q('.g-rose > li').map((li) => [...li.querySelectorAll('span')].map((s) => s.textContent.trim()).join('|')),
      badges: q('.g-badges > li').map((li) => ({ id: li.dataset.badge, state: li.querySelector('.g-state')?.textContent.trim(), cond: li.querySelector('.g-cond')?.textContent.trim() })),
      styled: q('main [style], #g-toast[style], #g-strip[style], #me-link[style], html[style], body[style]').length,
      text: document.querySelector('main').innerText, fresh: q('.g-new').length,
      loading: document.querySelector('#me-app').textContent.includes('載入中…'),
    };
  });
  g = await game(page);
  const lvNext = [30, 80, 150, 250, 380, 540, 740].find((x) => x > g.xp);
  ok('我的羅盤（已同意）：六個區塊依序是等級、新手任務、羅盤方位、徽章、我的卡、設定，不再停在「載入中…」', JSON.stringify(me.sections) === JSON.stringify(['me-level:等級', 'me-quests:新手任務', 'me-rose:羅盤方位', 'me-badges:徽章', 'cards:我的卡', 'me-settings:設定']) && !me.loading, me.sections);
  ok('我的羅盤：等級、原生 <progress> 與文字', /^等級 \d　\S+/.test(me.level) && me.progress && me.progress[0] === 'PROGRESS' && Number(me.progress[1]) >= 0 && Number(me.progress[2]) > 0 && !!me.progress[3] && me.xpText === `經驗值 ${g.xp}，離下一級還有 ${lvNext - g.xp}`, `${me.level}｜${me.progress}｜${me.xpText}`);
  ok('我的羅盤：五項任務都有狀態文字（已完成附日期）', me.quests.length === 5 && me.quests.every((s) => /^已完成（\d{4}\/\d{2}\/\d{2}）$/.test(s)), me.quests);
  ok('我的羅盤：九個方位，每列有方位、類別與狀態文字', me.rose.length === 9 && me.rose.every((r) => /^(北|東北|東|東南|南|西南|西|西北|中心)\|.+\|(還沒查過|已查過|已查過，也看過條件|看過條件，還沒查過排行)$/.test(r.replace(/\|新\|/, '|').replace(/新\|/, '|'))) && me.rose[1].endsWith('已查過，也看過條件') && me.rose[0].endsWith('已查過'), me.rose);
  ok(`我的羅盤：徽章 ${hasGeo ? 9 : 8} 個（${hasGeo ? '有' : '沒有'}店點資料），全部有條件文字與狀態文字`, me.badges.length === (hasGeo ? 9 : 8) && me.badges.every((b) => b.cond.startsWith('條件：') && b.cond.length > 6 && /取得/.test(b.state)) && me.badges.some((b) => b.id === 'nearby-first') === hasGeo && /^\d{4}\/\d{2}\/\d{2} 取得$/.test(me.badges[0].state) && /^尚未取得（\d+／\d+）$/.test(me.badges[1].state), me.badges);
  ok('我的羅盤：沒有行內樣式；頁面含「不能兌換」與三段固定說明', me.styled === 0 && me.text.includes('不能兌換') && me.text.includes('每種行為每天計入的次數有上限') && me.text.includes('點不點都不影響進度') && me.text.includes('不需要為了點亮方位去消費'), `行內樣式 ${me.styled}`);
  ok('我的羅盤：靜默取得的項目標「新」，看過之後 fresh 清空並寫回', me.fresh >= 1 && g.fresh.length === 0, `${me.fresh} 個「新」｜fresh ${JSON.stringify(g.fresh)}`);
  await snap(page, 'desktop-me-consented', true);
  await noOverflow(page, 'desktop 我的羅盤（已同意）');

  // 我的卡：列出名稱、取消勾選
  const cards = await page.evaluate(() => [...document.querySelectorAll('.g-cards > li')].map((li) => ({ name: li.querySelector('a')?.textContent, href: li.querySelector('a')?.getAttribute('href'), btn: li.querySelector('button')?.textContent, label: li.querySelector('button')?.getAttribute('aria-label') })));
  ok('我的卡：列出勾選的卡（名稱連到卡片頁），各有「取消勾選」', cards.length === 2 && cards.every((c, i) => c.name === ownerName.get(ownIds[i]) && c.href.includes(`cards/${ownIds[i]}/`) && c.btn === '取消勾選' && c.label === `取消勾選：${c.name}`) && (await page.locator('#cards').innerText()).includes('你勾選了 2 張卡。查詢時勾「只看我有的卡」，就只比較這幾張。') && !(await page.locator('#cards').innerText()).includes('缺'), cards);
  await page.click('#me-un-0');
  await page.waitForTimeout(200);
  const owned = await page.evaluate(() => JSON.parse(localStorage.getItem('luopan.owned')));
  ok('我的卡：取消勾選後 luopan.owned 少一張、播報一句、焦點在區塊標題', JSON.stringify(owned) === JSON.stringify([ownIds[1]]) && (await page.locator('#cards .g-status').textContent()) === `已取消勾選：${ownerName.get(ownIds[0])}。` && (await page.evaluate(() => document.activeElement?.id)) === 'me-cards-h' && (await page.locator('.g-cards > li').count()) === 1, owned);

  // 「看看存了什麼」
  await page.locator('#me-stored > summary').click();
  await page.waitForSelector('#me-stored .g-store');
  await page.locator('#me-raw > summary').click();
  const stored = await page.evaluate(() => ({ text: document.querySelector('#me-stored').innerText, raw: document.querySelector('#me-raw pre').textContent, html: document.querySelector('#me-stored').innerHTML.length, keys: [...document.querySelectorAll('#me-stored .g-store')].map((d) => d.dataset.key) }));
  g = await game(page);
  const rawNow = await rawGame(page);
  ok('看看存了什麼：看得到今天查過的通路名稱與看過條件的卡名', stored.text.includes('今天查過的通路') && stored.text.includes('全聯福利中心') && stored.text.includes('7-ELEVEN') && stored.text.includes(`全聯福利中心的${ownerName.get(firstOwner)}`) && stored.text.includes('隔天以後再開啟本站時'), stored.text.slice(0, 400));
  ok('看看存了什麼：每個鍵都列出來，內容和 localStorage 一致', ['luopan.theme', 'luopan.owned', 'luopan.finder', 'luopan.nearby', 'luopan.game'].every((k) => stored.keys.includes(k)) && stored.text.includes(`經驗值 ${g.xp}，等級`) && stored.text.includes(ownerName.get(ownIds[1])) && stored.text.includes('NT$3,000') && stored.raw.includes(rawNow) && stored.raw.includes(await page.evaluate(() => localStorage.getItem('luopan.owned'))) && stored.raw.includes(await page.evaluate(() => localStorage.getItem('luopan.finder'))), stored.keys);
  ok('看看存了什麼：沒有座標', !/\b\d{2,3}\.\d{3,}\b/.test(stored.text + stored.raw) && !/lat|lng|coord/i.test(stored.raw));
  await snap(page, 'desktop-me-stored', true);

  // 取消勾選一張卡後，回首頁勾「只看我有的卡」
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.check('#f-owned');
  await query(page, '全聯');
  const home = await page.evaluate(() => ({ note: [...document.querySelectorAll('#results .muted')].filter((x) => x.checkVisibility() && x.textContent.startsWith('依消費 ')).map((x) => x.textContent).join(''), owners: [...document.querySelectorAll('#results .result')].map((li) => li.dataset.owner) }));
  ok('取消勾選一張卡後，首頁勾「只看我有的卡」只比較剩下那一張', home.note.includes('你勾選了只看自己的 1 張卡') && !home.owners.includes(ownIds[0]), home);

  // 已同意的任務條按「不用了」＝暫停（另一份狀態：任務還沒做完）
  ok('已同意的一趟沒有錯誤', errs.filter((e) => !/net::ERR_FAILED|ERR_ABORTED|Failed to load resource/.test(e)).length === 0, errs.join('｜'));
  await ctx.close();
});

await scenario('任務條按不用了', async () => {
  const { ctx, page, errs } = await fresh();
  await seed(page, { 'luopan.game': consentedState() });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok('已同意、任務進行中：任務條是進度版，主選單有等級', (await stripState(page)).mode === 'task' && (await navText(page)) === '我的羅盤 Lv 2');
  ok('已同意的人進首頁：不寫 live region、不跳通知', (await live(page)).length === 0 && !(await toastShown(page)));
  await page.click('#g-strip-off');
  await page.waitForTimeout(150);
  const g = await game(page);
  ok('已同意的任務條按「不用了」：on 是 false、進度還在', g.on === false && g.notice === 1 && g.xp === 34 && g.quests.q1 === today && g.badges['first-query'] === today, g);
  ok('按「不用了」：確認文字說明進度還留著；任務條消失、主選單不再顯示等級', (await toastText(page)).includes('已關閉，不再記錄。先前的進度還留在這個瀏覽器，可以到「我的羅盤」清除或重新打開。') && (await stripState(page)).hidden && (await navText(page)) === '我的羅盤', await toastText(page));
  await closeToast(page);
  const before = await rawGame(page);
  await query(page, '7-11');
  await page.waitForTimeout(ASK_DELAY + 1000);
  ok('暫停之後查詢不再記錄、也不詢問', (await rawGame(page)) === before && !(await toastShown(page)));
  ok('任務條按不用了沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// =====================================================================================================
// 6. 直接以網址開啟 me/（全新瀏覽器），手機與桌機
// =====================================================================================================
for (const vp of [{ name: 'desktop', size: DESKTOP }, { name: 'mobile', size: MOBILE }]) {
  await scenario(`${vp.name} 直接開啟 me/`, async () => {
    const { ctx, page, errs } = await fresh({ viewport: vp.size });
    await page.goto(base + '/me/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#me-app section');
    await page.waitForTimeout(ASK_DELAY + 800);
    const me = await page.evaluate(() => ({ sections: [...document.querySelectorAll('#me-app section')].map((s) => s.id), loading: document.querySelector('#me-app').textContent.includes('載入中…'), text: document.querySelector('#me-app').innerText, checked: document.querySelector('#me-on').checked, active: document.activeElement === document.body }));
    ok(`${vp.name} 直接開啟 me/（全新瀏覽器）：不停在「載入中…」；出現詢問、我的卡、設定三塊；不搶焦點`, !me.loading && JSON.stringify(me.sections) === JSON.stringify(['me-level', 'cards', 'me-settings']) && me.text.includes('要不要讓省錢羅盤在這個瀏覽器裡記下你的查詢進度') && !me.checked && me.active, me.sections);
    ok(`${vp.name} 直接開啟 me/：luopan.game 不存在（光是開這一頁不寫入任何鍵），也不另外跳通知`, (await keys(page)).length === 0 && !(await toastShown(page)), await keys(page));
    const full = await page.locator('#me-ask-text').textContent();
    ok(`${vp.name} me/ 的詢問是全文：列出實際會存的每一類東西，也講清楚不記什麼`, [...STORED_WORDS, '不記金額', '不記位置', '沒有獎品', '不能兌換', '不會上傳', '隨時關閉或清除', '按「好」之前', ...(hasGeo ? ['用過附近清單'] : [])].every((x) => full.includes(x)) && (hasGeo || !full.includes('附近清單')), full);
    const pair = await samePair(page, '#me-ask-yes', '#me-ask-no');
    ok(`${vp.name} me/ 的詢問：兩顆按鈕 class、寬度與樣式相同`, pair.same && pair.cls && pair.row, pair);
    await page.locator('#me-stored > summary').click();
    await page.waitForSelector('#me-stored .g-store');
    ok(`${vp.name} me/ 還沒同意時「看看存了什麼」寫明沒有儲存任何紀錄`, (await page.locator('#me-stored').innerText()).includes('等級與徽章：目前沒有儲存任何紀錄。') && (await rawGame(page)) === null);
    await page.locator('#me-stored > summary').click();
    await snap(page, `${vp.name}-me-fresh`, true);
    await noOverflow(page, `${vp.name} me/（還沒同意）`);
    // 沒有卡：兩個選項並排、樣式相同
    const opt = await samePair(page, '#me-to-cards', '#me-nocard');
    ok(`${vp.name} 我的卡是空的：「到信用卡頁勾選」與「我目前沒有信用卡，或先不設定」樣式相同${vp.name === 'desktop' ? '、並排' : ''}`, opt.same && opt.cls && (vp.name !== 'desktop' || opt.row) && (await page.locator('#me-to-cards').textContent()) === '到信用卡頁勾選' && (await page.locator('#me-nocard').textContent()) === '我目前沒有信用卡，或先不設定', opt);
    await page.click('#me-ask-yes');
    await page.waitForTimeout(250);
    const after = await page.evaluate(() => ({ sections: [...document.querySelectorAll('#me-app section')].map((s) => s.id), status: document.querySelector('#me-level .g-status')?.textContent, role: document.querySelector('.g-status')?.getAttribute('role'), active: document.activeElement?.id, checked: document.querySelector('#me-on').checked }));
    const g = await game(page);
    ok(`${vp.name} me/ 按「好」之後六個區塊都畫出來，寫入狀態，頁內播報確認文字，焦點在等級標題`, JSON.stringify(after.sections) === JSON.stringify(['me-level', 'me-quests', 'me-rose', 'me-badges', 'cards', 'me-settings']) && g && g.notice === 1 && g.on === true && g.xp === 0 && after.status === '已開始記錄。可以隨時在「我的羅盤」關閉或清除。' && after.role === 'status' && after.active === 'me-level-h' && after.checked, after);
    for (const id of ['me-level', 'me-quests', 'me-rose', 'me-badges', 'cards', 'me-settings']) if (shots) await page.locator(`#${id}`).screenshot({ path: `${shots}/${vp.name}-me-${id}.png` });
    await noOverflow(page, `${vp.name} me/（已同意）`);
    ok(`${vp.name} 直接開啟 me/ 沒有錯誤`, errs.length === 0, errs.join('｜'));
    await ctx.close();
  });
}

// =====================================================================================================
// 7. 我的卡是空的；設定的開關；清除
// =====================================================================================================
await scenario('沒有信用卡的選項', async () => {
  const { ctx, page, errs } = await fresh();
  await seed(page, { 'luopan.game': consentedState() });
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#me-nocard');
  ok('進「我的羅盤」頁不寫入（狀態沒有變）', JSON.stringify(await game(page)) === JSON.stringify(consentedState()));
  await page.click('#me-nocard');
  await page.waitForTimeout(200);
  const g = await game(page);
  ok('按「我目前沒有信用卡，或先不設定」：任務三完成、徽章「知道自己手上有什麼」取得', g.quests.q3 === today && g.badges['wallet-set'] === today && g.flags.noCard === 1 && g.xp === 44, g);
  const c = await page.evaluate(() => ({ text: document.querySelector('#cards').innerText, status: document.querySelector('#cards .g-status')?.textContent, nocard: !!document.querySelector('#me-nocard'), link: !!document.querySelector('#me-to-cards'), badge: document.querySelector('[data-badge="wallet-set"] .g-state').textContent, isNew: !!document.querySelector('[data-badge="wallet-set"] .g-new') }));
  ok('選了沒有信用卡之後：播報「已記下：先不設定…」，仍留著到信用卡頁的連結，徽章標成新取得', c.status === '已記下：先不設定。之後隨時可以到「信用卡」頁勾選。' && !c.nocard && c.link && /取得$/.test(c.badge) && c.isNew && !/缺|還沒辦|推薦/.test(c.text), c);
  const times = (text, part) => text.split(part).length - 1;
  ok('選了沒有信用卡之後：「已記下：先不設定…」在「我的卡」區塊只出現一次（播報那一句，下面不再重複）', times(c.text, '已記下：先不設定') === 1 && times(c.text, '之後隨時可以到「信用卡」頁勾選') === 1, c.text);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#me-to-cards');
  const later = await page.locator('#cards').innerText();
  ok('之後再進這一頁：由區塊的說明寫「已記下：先不設定…」，同樣只有一次', times(later, '已記下：先不設定') === 1 && (await page.locator('#cards .g-status').count()) === 0 && (await page.locator('#me-nocard-note').textContent()) === '已記下：先不設定。之後隨時可以到「信用卡」頁勾選。', later);
  // 還沒同意的人：先記在記憶體的那一句也只出現一次
  const f = await fresh({ viewport: MOBILE });
  await f.page.goto(base + '/me/#cards', { waitUntil: 'networkidle' });
  await f.page.click('#me-nocard');
  await f.page.waitForTimeout(250);
  const mem = await f.page.locator('#cards').innerText();
  ok('還沒同意時選了沒有信用卡：「這次瀏覽先記著：先不設定…」只出現一次，而且沒有寫入', times(mem, '這次瀏覽先記著：先不設定') === 1 && (await rawGame(f.page)) === null, mem);
  await f.ctx.close();
  ok('沒有信用卡的選項沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

await scenario('設定的開關', async () => {
  const { ctx, page, errs } = await fresh();
  await seed(page, { 'luopan.game': withCard(), 'luopan.owned': ['cathay-cube'], 'luopan.finder': { amount: 1234, owned: false, includeNew: false, noCondition: false } });
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#me-on');
  const before = await rawGame(page);
  await page.uncheck('#me-on');
  await page.waitForTimeout(150);
  const pair = await samePair(page, '#me-off-pause', '#me-off-wipe');
  const choice = await page.evaluate(() => ({ pause: document.querySelector('#me-off-pause')?.textContent, wipe: document.querySelector('#me-off-wipe')?.textContent, cancel: document.querySelector('#me-off-cancel')?.textContent, active: document.activeElement?.id }));
  ok('設定的開關取消勾選：不立刻生效，出現同等樣式的「保留進度，只是暫停」與「關閉並清除紀錄」，另有「取消」', (await rawGame(page)) === before && choice.pause === '保留進度，只是暫停' && choice.wipe === '關閉並清除紀錄' && choice.cancel === '取消' && pair.same && pair.cls && pair.row && choice.active === 'me-off', { choice, pair });
  await snap(page, 'desktop-me-off-choice');
  await page.click('#me-off-cancel');
  await page.waitForTimeout(100);
  ok('按「取消」：勾選框勾回去、什麼都沒變', (await page.isChecked('#me-on')) && (await rawGame(page)) === before && !(await page.locator('#me-off').count()));
  await page.uncheck('#me-on');
  await page.click('#me-off-pause');
  await page.waitForTimeout(200);
  let g = await game(page);
  let view = await page.evaluate(() => ({ sections: [...document.querySelectorAll('#me-app section')].map((s) => s.id), text: document.querySelector('#me-app').innerText, status: document.querySelector('#me-settings .g-status')?.textContent, checked: document.querySelector('#me-on').checked, active: document.activeElement?.id }));
  ok('選暫停：on 是 false、xp 不變，說明寫「進度還留在這個瀏覽器」，等級到徽章的區塊收起來', g.on === false && g.xp === 34 && g.quests.q1 === today && view.text.includes('目前不再記錄。先前的進度還留在這個瀏覽器') && view.status.includes('進度還留在這個瀏覽器') && !view.checked && view.active === 'me-on' && JSON.stringify(view.sections) === JSON.stringify(['me-level', 'cards', 'me-settings']) && (await navText(page)) === '我的羅盤', { g, sections: view.sections });
  await page.check('#me-on');
  await page.waitForTimeout(200);
  g = await game(page);
  ok('重新勾選後進度接續', g.on === true && g.xp === 34 && g.quests.q1 === today && (await page.locator('#me-app section').count()) === 6 && (await navText(page)) === '我的羅盤 Lv 2', g);
  await page.uncheck('#me-on');
  await page.click('#me-off-wipe');
  await page.waitForTimeout(200);
  view = await page.evaluate(() => ({ text: document.querySelector('#me-app').innerText, status: document.querySelector('#me-settings .g-status')?.textContent }));
  ok('選關閉並清除：luopan.game 只剩 { v:1, on:false, notice:1 }，說明寫「已從這個瀏覽器清除」', (await rawGame(page)) === OPT_OUT && view.text.includes('目前不再記錄，先前的進度已從這個瀏覽器清除。') && view.status.includes('已從這個瀏覽器清除') && !view.text.includes('先前的進度還留在這個瀏覽器'), await rawGame(page));
  ok('關閉與暫停都不動我的卡與查詢設定', JSON.stringify(await keys(page)) === JSON.stringify(['luopan.finder', 'luopan.game', 'luopan.owned']));
  ok('設定的開關沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

await scenario('清除等級與徽章紀錄', async () => {
  const { ctx, page, errs } = await fresh();
  await seed(page, { 'luopan.game': withCard(), 'luopan.owned': ['cathay-cube'], 'luopan.finder': { amount: 1234, owned: false, includeNew: false, noCondition: false } });
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  const before = await rawGame(page);
  await page.click('#me-clear-game');
  await page.waitForTimeout(100);
  const step = await page.evaluate(() => ({ text: document.querySelector('#me-clear-game-ask')?.innerText, active: document.activeElement?.id, dialog: document.querySelectorAll('dialog,[role=dialog]').length }));
  ok('「清除等級與徽章紀錄」：按第一次只在原地變成「確定清除？」與「取消」（不是瀏覽器的確認視窗），什麼都還沒清', (await rawGame(page)) === before && step.text.includes('確定清除？') && step.text.includes('取消') && step.active === 'me-clear-game-ask' && step.dialog === 0, step);
  await page.click('#me-clear-game-no');
  ok('按「取消」：回到原本的按鈕，資料還在', (await rawGame(page)) === before && (await page.locator('#me-clear-game').isVisible()));
  await page.click('#me-clear-game');
  await page.waitForTimeout(500);
  await page.click('#me-clear-game-yes');
  await page.waitForTimeout(200);
  ok('「清除等級與徽章紀錄」：按第二次才清，luopan.game 重置成 { v:1, on:原本的值, notice:1 }', (await rawGame(page)) === '{"v":1,"on":true,"notice":1}', await rawGame(page));
  ok('清除後 luopan.owned、luopan.finder 還在，播報「已清除等級與徽章紀錄。」', (await page.evaluate(() => localStorage.getItem('luopan.owned'))) === '["cathay-cube"]' && (await page.evaluate(() => JSON.parse(localStorage.getItem('luopan.finder')).amount)) === 1234 && (await page.locator('#me-settings .g-status').textContent()) === '已清除等級與徽章紀錄。' && (await page.locator('.g-level').textContent()).startsWith('等級 1'));
  // 勾選的卡還在：下次載入時「告訴羅盤你有哪些卡」直接算完成（靜默），不會留下一個走不通的任務
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  const again = await game(page);
  ok('清除紀錄之後勾選的卡還在：下一次載入就把任務三補記回來（靜默、不通知），其餘仍是清掉的狀態', again.quests.q3 === today && again.flags.wallet === 1 && again.xp === 10 && !again.quests.q1 && again.stats.q === 0 && !(await toastShown(page)) && (await live(page)).length === 0, again);
  ok('清除等級與徽章紀錄沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

await scenario('清除所有資料（原本開著）', async () => {
  const { ctx, page, errs } = await fresh();
  await seed(page, { 'luopan.game': withCard(), 'luopan.owned': ['cathay-cube'], 'luopan.finder': { amount: 1234, owned: false, includeNew: false, noCondition: false }, 'luopan.nearby': { v: 1, radius: 2000, area: null, tiles: 'off' }, 'luopan.theme': 'dark' });
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  ok('清除前：深色主題已套用、有五個鍵', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && (await keys(page)).length === 5);
  await page.click('#me-clear-all');
  await page.waitForTimeout(100);
  const q = await page.locator('#me-clear-all-ask').innerText();
  ok('「清除所有資料」（原本開著）：確認文字列出會清掉什麼，沒有「保留不記錄」', q.includes('確定清除？這會一併清掉我的卡、查詢設定、地圖設定與深淺色設定。') && !q.includes('保留') && (await keys(page)).length === 5, q);
  await snap(page, 'desktop-me-clear-all-ask');
  await page.waitForTimeout(450);
  await page.click('#me-clear-all-yes');
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme || '', status: document.querySelector('#me-settings .g-status')?.textContent, sections: [...document.querySelectorAll('#me-app section')].map((s) => s.id), ask: !!document.querySelector('#me-ask-yes'), cards: document.querySelector('#cards').innerText, checked: document.querySelector('#me-on').checked }));
  ok('「清除所有資料」（原本開著）：清除後沒有任何 luopan. 開頭的鍵', (await keys(page)).length === 0, await keys(page));
  ok('清除所有資料：深淺色回到跟著裝置、我的卡清空、播報確認文字、這一頁不再出現詢問', after.theme === '' && after.status === '已清除這個瀏覽器裡本站的所有資料。這次瀏覽不會再記錄；之後再查詢時，會先問你要不要記錄。為了這次瀏覽不再問你，這個分頁會暫時留一個「不記錄」的註記，關掉分頁就消失。' && JSON.stringify(await sessionKeys(page)) === '["luopan.muted"]' && !after.ask && after.cards.includes('還沒有告訴羅盤你有哪些卡') && !after.checked && JSON.stringify(after.sections) === JSON.stringify(['me-level', 'cards', 'me-settings']), after);
  await page.locator('#me-stored > summary').click();
  await page.waitForSelector('#me-stored .g-store');
  const st = await page.locator('#me-stored').innerText();
  ok('清除所有資料之後「看看存了什麼」照實列出：localStorage 沒有東西，這個分頁有一個「這次瀏覽不記錄」的暫時註記', st.includes('等級與徽章：目前沒有儲存任何紀錄。') && st.includes('這個分頁的暫時註記') && st.includes('關掉分頁就消失'), st.slice(0, 300));
  // 同一次瀏覽：回首頁查詢、再回到這一頁
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok('清除所有資料之後：同一次瀏覽的首頁沒有任務條', (await stripState(page)).hidden);
  await query(page, '全聯');
  await page.locator('#results .result details.cond > summary').first().click();
  await page.waitForTimeout(ASK_DELAY + 1500);
  ok('清除所有資料之後在同一次瀏覽查詢：沒有任何 luopan.game，也沒有跳出詢問', (await rawGame(page)) === null && !(await toastShown(page)) && (await navText(page)) === '我的羅盤');
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#me-app section');
  await page.waitForTimeout(600);
  ok('回到「我的羅盤」：仍然沒有任何 luopan.game、沒有詢問，頁面沒有錯誤', (await rawGame(page)) === null && !(await page.locator('#me-ask-yes').count()) && !(await toastShown(page)) && errs.length === 0, errs.join('｜'));
  // 使用者自己勾選開關：明確的選擇，馬上開始
  await page.check('#me-on');
  await page.waitForTimeout(200);
  const g = await game(page);
  ok('清除之後親手勾選開關才重新開始記錄', g && g.on === true && g.notice === 1 && g.xp === 0 && (await page.evaluate(() => sessionStorage.getItem('luopan.muted'))) === null, g);
  // 新的分頁（新的瀏覽）：會先問
  const { ctx: ctx2, page: p2 } = await fresh();
  await p2.goto(base + '/', { waitUntil: 'networkidle' });
  ok('全新的瀏覽：任務條是詢問版（清除之後再來會先問）', (await stripState(p2)).mode === 'ask');
  await ctx2.close();
  await ctx.close();
});

await scenario('清除所有資料（原本是不記錄）', async () => {
  const { ctx, page, errs } = await fresh();
  await seed(page, { 'luopan.game': OPT_OUT, 'luopan.owned': ['cathay-cube'], 'luopan.theme': 'light' });
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.click('#me-clear-all');
  await page.waitForTimeout(550);
  const q = await page.locator('#me-clear-all-ask').innerText();
  ok('「清除所有資料」（原本是不記錄）：確認文字含「會保留『不記錄』這個選擇」', q.includes('會保留「不記錄」這個選擇'), q);
  await page.click('#me-clear-all-yes');
  await page.waitForTimeout(250);
  ok('清除後唯一的鍵是 luopan.game，值是 { v:1, on:false, notice:1 }', JSON.stringify(await keys(page)) === '["luopan.game"]' && (await rawGame(page)) === OPT_OUT && (await page.locator('#me-settings .g-status').textContent()) === '已清除。只保留了「不記錄」這個選擇。', `${await keys(page)}｜${await rawGame(page)}`);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(page, '全聯');
  await page.waitForTimeout(ASK_DELAY + 1200);
  ok('重新載入後查詢不會被詢問，luopan.game 不變', (await rawGame(page)) === OPT_OUT && !(await toastShown(page)) && (await stripState(page)).hidden);
  ok('清除所有資料（原本是不記錄）沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// 暫停中（有進度）也算「不記錄」：清除所有資料後留下的只有那個選擇
await scenario('清除所有資料（暫停中）', async () => {
  const { ctx, page } = await fresh();
  await seed(page, { 'luopan.game': consentedState({ on: false }), 'luopan.owned': ['cathay-cube'] });
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  ok('暫停中：說明寫進度還留著，並指到清除的按鈕', (await page.locator('#me-off-note').textContent()).includes('先前的進度還留在這個瀏覽器，可以按下方「清除等級與徽章紀錄」刪掉'));
  await page.click('#me-clear-all');
  await page.waitForTimeout(550);
  await page.click('#me-clear-all-yes');
  await page.waitForTimeout(250);
  ok('暫停中按清除所有資料：進度清掉，只留 { v:1, on:false, notice:1 }', JSON.stringify(await keys(page)) === '["luopan.game"]' && (await rawGame(page)) === OPT_OUT);
  await ctx.close();
});

// =====================================================================================================
// 8. 換日清除；壞資料；較新的版本
// =====================================================================================================
await scenario('換日清除', async () => {
  const { ctx, page, errs } = await fresh();
  const old = consentedState({ day: { d: yesterday, n: { query: 2, cond: 1, compare: 0 }, seen: ['q:pxmart', 'c:pxmart:cathay-cube'] } });
  await seed(page, { 'luopan.game': old });
  await page.goto(base + '/about/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  const g = await game(page);
  ok('換日清除：day.d 是昨天、seen 有兩筆，重新載入任何一頁（不做任何操作）後 localStorage 裡的 day.seen 已經是空的', g.day.d === today && g.day.seen.length === 0 && JSON.stringify(g.day.n) === '{"query":0,"cond":0,"compare":0}', g.day);
  ok('換日清除不動其他欄位', g.xp === 34 && g.stats.q === 1 && g.quests.q1 === today && g.badges['first-query'] === today && g.on === true && g.notice === 1, g);
  ok('換日清除不播報、不通知', (await live(page)).length === 0 && !(await toastShown(page)) && errs.length === 0, errs.join('｜'));
  await ctx.close();
});

for (const [key, value] of [['luopan.game', '"x"'], ['luopan.game', '[]'], ['luopan.game', '{"v":1,"xp":"a"}'], ['luopan.game', '{"v":99}'], ['luopan.game', '{oops'], ['luopan.game', '{"v":1,"on":true,"notice":1,"xp":1e300,"day":{"d":5,"seen":"<img src=x onerror=alert(1)>"},"badges":["<script>"],"quests":{"q1":"<b>x</b>"},"fresh":[{"a":1}]}'],
  ['luopan.nearby', '"x"'], ['luopan.nearby', '[]'], ['luopan.nearby', '{"v":1,"xp":"a"}'], ['luopan.nearby', '{"v":99}']]) {
  await scenario(`壞資料 ${key}=${value.slice(0, 24)}`, async () => {
    const { ctx, page, errs } = await fresh();
    await seed(page, { [key]: value });
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await query(page, '全聯');
    const answered = await page.locator('#results h2').first().textContent();
    await page.locator('#results .result details.cond > summary').first().click();
    await page.goto(base + '/me/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#me-app section');
    await page.locator('#me-stored > summary').click();
    await page.waitForSelector('#me-stored .g-store');
    await page.locator('#me-raw > summary').click();
    const view = await page.evaluate(() => ({ sections: document.querySelectorAll('#me-app section').length, injected: document.querySelectorAll('#me-app img, #me-app script, #me-app b:not(.g-badges b)').length, text: document.querySelector('#me-app').innerText }));
    ok(`${key} 被改成 ${value.slice(0, 40)}：全站照常運作，沒有錯誤，壞內容只當文字顯示`, answered.includes('全聯') && view.sections >= 3 && view.injected === 0 && errs.length === 0, errs.join('｜') || `${view.sections} 個區塊`);
    if (key === 'luopan.game' && value === '{"v":99}') {
      ok('luopan.game 的 v 是 99（比程式新）：不會被覆寫，這次瀏覽不記錄、不詢問，頁面說明原因', (await rawGame(page)) === value && view.text.includes('比較新的格式') && (await page.isDisabled('#me-on')) && !(await page.locator('#me-ask-yes').count()), await rawGame(page));
    } else if (key === 'luopan.game' && value.includes('1e300')) {
      const g = await game(page);
      ok('luopan.game 有超大數字與怪字串：清洗後照常計分，怪字串不留在狀態裡', g.xp === 34 && !JSON.stringify(g).includes('<') && Object.keys(g.badges).join() === 'first-query', g);
    } else if (key === 'luopan.game') {
      ok(`luopan.game 是 ${value.slice(0, 20)}（沒有合格的同意紀錄）：當成還沒回答，不動它，先問再記`, (await rawGame(page)) === value && (await page.locator('#me-ask-yes').count()) === 1, await rawGame(page));
    }
    await ctx.close();
  });
}

// =====================================================================================================
// 9. 深色與淺色的對比；手機的通知
// =====================================================================================================
for (const scheme of ['dark', 'light']) {
  await scenario(`${scheme} 對比`, async () => {
    const { ctx, page } = await fresh({ colorScheme: scheme });
    await seed(page, { 'luopan.game': withCard({ xp: 75, fresh: ['badge:first-query', 'quest:q1', 'rose:NE', 'level:2'] }), 'luopan.owned': ['cathay-cube'] });
    await page.goto(base + '/me/', { waitUntil: 'networkidle' });
    await page.waitForSelector('.g-cards');
    await page.uncheck('#me-on');
    await page.locator('#me-stored > summary').click();
    await page.waitForSelector('#me-stored .g-store');
    await openMenu(page); // 等級小字與「我的羅盤」在「更多」裡，打開才量得到
    const me = await contrasts(page, '.g-level, #me-xp-text, .g-what, .g-state, .g-cond, .g-new, .g-dir, .g-cat, .g-me .muted, .g-cards a, .g-cards button, .g-check, .g-confirm p, .g-confirm button, #me-clear-game, #me-clear-all, .g-store p, .g-store li, .g-store dt, .g-store dd, #me-link, #me-lv, #me-rule');
    const lowMe = me.filter((x) => x.c < 4.5);
    ok(`${scheme}：「我的羅盤」頁的文字對比至少 4.5（${me.length} 處）`, me.length > 40 && lowMe.length === 0, lowMe.slice(0, 6));
    await page.keyboard.press('Escape');
    await page.click('#me-off-cancel');
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    const strip = await contrasts(page, '#g-strip-text, #g-strip a, #g-strip button');
    ok(`${scheme}：任務條的文字對比至少 4.5`, strip.length === 3 && strip.every((x) => x.c >= 4.5), strip);
    await query(page, '7-11'); // 75 + 7 = 82：升到等級 3，會有一則通知
    await waitToast(page, '等級 3', 6000);
    const toast = await contrasts(page, '#g-toast-text, #g-toast button');
    ok(`${scheme}：通知的文字對比至少 4.5`, toast.length === 2 && toast.every((x) => x.c >= 4.5), toast);
    if (scheme === 'dark') await snap(page, 'desktop-dark-toast');
    await ctx.close();
    // 詢問版（還沒同意）
    const f = await fresh({ colorScheme: scheme });
    await f.page.goto(base + '/', { waitUntil: 'networkidle' });
    await query(f.page, '全聯');
    await waitAsk(f.page);
    const ask = await contrasts(f.page, '#g-strip .g-strip-text, #g-strip-more, #g-strip button, #g-toast-text, #g-toast button');
    ok(`${scheme}：詢問（任務條與通知區，含「看完整說明」連結）的文字對比至少 4.5`, ask.length === 8 && ask.every((x) => x.c >= 4.5), ask);
    // 窄畫面的短版詢問：文字、連結與按鈕
    const m = await fresh({ colorScheme: scheme, viewport: MOBILE });
    await m.page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
    await m.page.locator('#r-card-list .result details.cond > summary').first().click();
    await waitAsk(m.page);
    const brief = await contrasts(m.page, '#g-toast-text, #g-ask-more, #g-toast button');
    ok(`${scheme}：短版詢問的文字、「看完整說明」連結與按鈕對比至少 4.5`, brief.length === 5 && brief.every((x) => x.c >= 4.5), brief);
    if (scheme === 'dark') await snap(m.page, 'mobile-dark-toast-ask-short');
    await m.ctx.close();
    await f.ctx.close();
  });
}
await scenario('mobile 通知與我的羅盤', async () => {
  const { ctx, page, errs } = await fresh({ viewport: MOBILE });
  await seed(page, { 'luopan.game': withCard({ xp: 20, quests: { q3: today }, badges: { 'wallet-set': today }, stats: { q: 0, days: 0, cond: 0, cmp: 0 }, rose: { N: 0, NE: 0, E: 0, SE: 0, S: 0, SW: 0, W: 0, NW: 0, C: 0 }, day: { d: today, n: { query: 0, cond: 0, compare: 0 }, seen: [] } }), 'luopan.owned': ['cathay-cube'] });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(page, '全聯');
  await waitToast(page, '等級 2：先查再付');
  const t = await page.evaluate(() => { const r = document.querySelector('#g-toast').getBoundingClientRect(); return { text: document.querySelector('#g-toast-text').textContent, left: Math.round(r.left), right: Math.round(innerWidth - r.right), bottom: Math.round(innerHeight - r.bottom), h: Math.round(r.height), btn: Math.round(document.querySelector('#g-close').getBoundingClientRect().height) }; });
  ok('mobile 通知：在畫面下方、不超出畫面、關閉鈕至少 44px 高、一則不超過 40 字', t.left >= 8 && t.right >= 8 && t.bottom >= 8 && t.h < 160 && t.btn >= 44 && [...t.text].length <= 40 && t.text === '等級 2：先查再付，另有 2 項新進度', t);
  await snap(page, 'mobile-toast-levelup');
  await noOverflow(page, 'mobile 首頁（通知開著）');
  // 滑鼠停在通知上時不收起；移開後才繼續計時
  await page.hover('#g-toast-text');
  await page.waitForTimeout(9000);
  ok('游標停在通知上時不會自己收起', await toastShown(page));
  await page.mouse.move(5, 5);
  await waitToastGone(page, 10000);
  // 鍵盤焦點在通知裡時不收起；按 Esc 收起，焦點回到原處
  await query(page, '7-11');
  await page.locator('#results .result details.cond > summary').first().focus();
  await page.keyboard.press('Enter');
  await waitToast(page, '', 16000);
  await page.waitForSelector('#g-close');
  await page.locator('.nav-toggle').focus(); // 手機頁首的最後一個按鈕
  await page.keyboard.press('Tab');
  ok('通知開著時從頁首按 Tab 進到通知的關閉鈕', (await page.evaluate(() => document.activeElement?.id)) === 'g-close');
  await page.waitForTimeout(9000);
  ok('鍵盤焦點在通知裡時不會自己收起', await toastShown(page));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  ok('按 Esc 收起通知，焦點回到進通知之前的元素', !(await toastShown(page)) && (await page.evaluate(() => document.activeElement?.className)) === 'nav-toggle', await page.evaluate(() => document.activeElement?.className));
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('.g-cards');
  await snap(page, 'mobile-me-consented', true);
  await noOverflow(page, 'mobile 我的羅盤（已同意）');
  const touch = await page.evaluate(() => [...document.querySelectorAll('#me-app button, #me-app .g-opt, #me-app summary, #me-app .g-check')].filter((e) => e.getClientRects().length).map((e) => ({ t: e.textContent.slice(0, 8), h: Math.round(e.getBoundingClientRect().height) })).filter((x) => x.h < 44));
  ok('mobile 我的羅盤：按鈕與開關的點擊範圍至少 44px 高', touch.length === 0, touch);
  await page.locator('#me-stored > summary').click();
  await page.locator('#me-raw > summary').click();
  await noOverflow(page, 'mobile 我的羅盤（看看存了什麼展開）');
  ok('mobile 通知與我的羅盤沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// 減少動態：通知沒有動畫
await scenario('減少動態', async () => {
  const { ctx, page } = await fresh({ reducedMotion: 'reduce' });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(page, '全聯');
  await waitAsk(page);
  const a = await page.evaluate(() => { const cs = getComputedStyle(document.querySelector('#g-toast')); return { name: cs.animationName, dur: cs.animationDuration, tr: cs.transitionDuration }; });
  ok('偏好減少動態時通知沒有動畫', a.name === 'none', a);
  await ctx.close();
  const f = await fresh();
  await f.page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(f.page, '全聯');
  await waitAsk(f.page);
  const b = await f.page.evaluate(() => { const cs = getComputedStyle(document.querySelector('#g-toast')); return { name: cs.animationName, iter: cs.animationIterationCount, dur: parseFloat(cs.animationDuration) }; });
  ok('一般情況下通知只有一次很短的淡入（不閃爍、不循環）', b.iter === '1' && b.dur <= 0.3, b);
  await f.ctx.close();
});

// =====================================================================================================
// 10. 沒有 JavaScript；game-ui.js 載入失敗
// =====================================================================================================
await scenario('沒有 JavaScript', async () => {
  const ctx = await browser.newContext({ viewport: MOBILE, locale: 'zh-TW', javaScriptEnabled: false });
  const page = await ctx.newPage();
  await page.goto(base + '/me/', { waitUntil: 'load' });
  const v = await page.evaluate(() => ({ hint: [...document.querySelectorAll('main .no-js-only')].filter((e) => e.getClientRects().length).map((e) => e.textContent).join(''), app: document.querySelector('#me-app').getClientRects().length, nav: [...document.querySelectorAll('#site-nav a')].filter((e) => e.getClientRects().length).length, promos: document.body.dataset.promos === '1', text: document.querySelector('main').innerText, toast: document.querySelector('#g-toast').getClientRects().length }));
  ok('沒有 JavaScript：me/ 顯示說明（含「不能兌換」），內容區與通知區不顯示', v.hint.includes('這一頁需要 JavaScript 才能顯示') && v.app === 0 && v.toast === 0 && v.text.includes('不能兌換'), v.hint);
  // 項數依這次建置輸出了什麼推算：有店家活動多一項「店家活動」、有店點資料多一項「附近」
  ok(`沒有 JavaScript：主選單看得見的項目是 ${(v.promos ? 10 : 9) + (hasGeo ? 1 : 0)} 個`, v.nav === (v.promos ? 10 : 9) + (hasGeo ? 1 : 0), `${v.nav}`);
  await page.goto(base + '/', { waitUntil: 'load' });
  ok('沒有 JavaScript：首頁沒有任務條', (await page.evaluate(() => document.querySelector('#g-strip').getClientRects().length)) === 0);
  await ctx.close();
});

await scenario('game-ui.js 載入失敗', async () => {
  const { ctx, page, errs } = await fresh();
  await ctx.route(/\/assets\/game-ui[^/]*\.js/, (r) => r.abort());
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(page, '全聯');
  await page.waitForTimeout(ASK_DELAY + 800);
  await openMenu(page);
  const v = await page.evaluate(() => ({ menu: document.querySelector('#nav-more').getClientRects().length, h2: document.querySelector('#results h2')?.textContent, link: document.querySelector('#me-link').getClientRects().length, strip: document.querySelector('#g-strip').getClientRects().length, toast: document.querySelector('#g-toast').hidden }));
  ok('game-ui.js 載入失敗：查詢器照常可查；主選單沒有「我的羅盤」、首頁沒有任務條與通知', v.menu > 0 && v.h2.includes('全聯') && v.link === 0 && v.strip === 0 && v.toast && (await rawGame(page)) === null, v);
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  ok('game-ui.js 載入失敗：直接開 me/ 顯示「這一頁載入失敗，請重新整理…」', (await page.locator('#me-app').innerText()).includes('這一頁載入失敗，請重新整理。你勾選的卡與設定都還在瀏覽器裡，沒有遺失。'));
  ok('game-ui.js 載入失敗：沒有未捕捉的例外', errs.filter((e) => e.startsWith('pageerror')).length === 0, errs.filter((e) => e.startsWith('pageerror')).join('｜'));
  await ctx.close();
});
await scenario('game.js 載入失敗', async () => {
  const { ctx, page, errs } = await fresh();
  await ctx.route(/\/assets\/game\.js/, (r) => r.abort());
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await query(page, '全聯');
  await openMenu(page);
  const v = await page.evaluate(() => ({ menu: document.querySelector('#nav-more').getClientRects().length, h2: document.querySelector('#results h2')?.textContent, link: document.querySelector('#me-link').getClientRects().length, strip: document.querySelector('#g-strip').getClientRects().length }));
  ok('game.js（規則）載入失敗：一樣退回沒有遊戲化的樣子，查詢器照常', v.menu > 0 && v.h2.includes('全聯') && v.link === 0 && v.strip === 0 && errs.filter((e) => e.startsWith('pageerror')).length === 0, v);
  await ctx.close();
});

// =====================================================================================================
// 11. 多個分頁：別的分頁關閉或清除之後，這個分頁不會把舊狀態寫回去
// =====================================================================================================
await scenario('多個分頁', async () => {
  const { ctx, page, errs } = await fresh();
  await seed(page, { 'luopan.game': consentedState() });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const other = await ctx.newPage();
  await other.goto(base + '/me/', { waitUntil: 'networkidle' });
  await other.uncheck('#me-on');
  await other.click('#me-off-wipe');
  await other.waitForTimeout(200);
  await page.waitForTimeout(200);
  ok('另一個分頁選了關閉並清除：這個分頁的任務條與等級跟著消失', (await stripState(page)).hidden && (await navText(page)) === '我的羅盤');
  await query(page, '7-11');
  await page.waitForTimeout(400);
  ok('另一個分頁清除之後：這個分頁再查詢不會把舊進度寫回去', (await rawGame(page)) === OPT_OUT, await rawGame(page));
  ok('多個分頁沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// 別的分頁已經回答了：這個分頁開著的詢問要收起來（查核 GF-4）
for (const pick of [{ sel: '#g-strip-no', name: '不用' }, { sel: '#g-strip-yes', name: '好' }]) {
  await scenario(`別的分頁按了${pick.name}`, async () => {
    const { ctx, page, errs } = await fresh();
    const other = await ctx.newPage();
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await other.goto(base + '/', { waitUntil: 'networkidle' });
    await query(page, '全聯');
    await waitAsk(page);
    await other.click(pick.sel);
    await page.waitForFunction(() => document.querySelector('#g-toast').hidden, null, { timeout: 3000 }).catch(() => {});
    const st = await stripState(page);
    ok(`另一個分頁在任務條按了「${pick.name}」：這個分頁開著的詢問馬上收起來，任務條跟著更新`, !(await toastShown(page)) && (await page.locator('#g-ask-yes').count()) === 0 && (pick.name === '不用' ? st.hidden && (await rawGame(page)) === OPT_OUT : st.mode === 'task' && (await game(page)).on === true), st);
    await query(page, '7-11');
    await page.waitForTimeout(ASK_DELAY + 1200);
    ok(`另一個分頁按了「${pick.name}」之後：這個分頁再查詢也不會再問${pick.name === '不用' ? '，luopan.game 維持「不記錄」' : ''}`, (await page.locator('#g-ask-yes').count()) === 0 && (pick.name !== '不用' || (await rawGame(page)) === OPT_OUT), await rawGame(page));
    ok(`別的分頁按了${pick.name}：沒有錯誤，也沒有留下「已經問過」的註記`, errs.length === 0 && (await sessionKeys(page)).length === 0, errs.join('｜'));
    await ctx.close();
  });
}

// 已經勾過卡的人：任務三直接算數，不會被帶到一個沒有東西可按的區塊（查核 GF-1）
await scenario('已經勾過卡的人', async () => {
  // (1) 功能上線前就勾過卡、已同意、其餘四項都完成：載入時補記，任務條消失；靜默
  const { ctx, page, errs } = await fresh();
  await seed(page, { 'luopan.owned': ['cathay-cube', 'ctbc-linepay'], 'luopan.game': consentedState({ xp: 60, quests: { q1: today, q2: today, q4: today, q5: today }, stats: { q: 1, days: 1, cond: 2, cmp: 1 } }) });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(ASK_DELAY + 600);
  let g = await game(page);
  ok('已經勾過卡、已同意：一載入就把「告訴羅盤你有哪些卡」算完成（任務三、徽章、加 10），記在 fresh', g.quests.q3 === today && g.flags.wallet === 1 && g.badges['wallet-set'] === today && g.xp === 70 && g.onboard === 'done' && g.fresh.includes('quest:q3') && g.fresh.includes('badge:wallet-set'), g);
  ok('補記是靜默的：沒有通知、沒有寫任何 live region；五項都完成，任務條不再出現', !(await toastShown(page)) && (await live(page)).length === 0 && (await stripState(page)).hidden);
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('.g-cards');
  const q3 = await page.evaluate(() => ({ state: document.querySelector('[data-quest="q3"] .g-state').textContent, isNew: !!document.querySelector('[data-quest="q3"] .g-new'), cards: document.querySelectorAll('.g-cards > li').length }));
  ok('「我的羅盤」：任務三是已完成並標「新」，我的卡列出兩張', q3.state.startsWith('已完成') && q3.isNew && q3.cards === 2, q3);
  await ctx.close();
  // (2) 已同意、勾過卡、任務只做到第二項：任務條的下一步跳過任務三，不會把人帶到 me/#cards
  const b = await fresh();
  await seed(b.page, { 'luopan.owned': ['cathay-cube'], 'luopan.game': consentedState() });
  await b.page.goto(base + '/', { waitUntil: 'networkidle' });
  const st = await stripState(b.page);
  ok('已經勾過卡：任務條顯示 3／5，下一步是換金額再比一次，連結不帶 #cards', st.mode === 'task' && st.text.includes('新手任務 3／5，下一步：換個金額或篩選條件再比一次') && !(await b.page.getAttribute('#g-strip-link', 'href')).includes('#cards'), st);
  await b.ctx.close();
  // (3) 先勾卡、換頁之後才按「好」的新訪客：同意的當下一起算
  const c = await fresh();
  await seed(c.page, { 'luopan.owned': ['cathay-cube'] });
  await c.page.goto(base + '/', { waitUntil: 'networkidle' });
  ok('先勾過卡但還沒同意：光是載入不寫入 luopan.game', (await rawGame(c.page)) === null);
  await query(c.page, '全聯');
  await waitAsk(c.page);
  ok('先勾過卡但還沒同意：查詢之後、按「好」之前仍然沒有 luopan.game', (await rawGame(c.page)) === null);
  await c.page.click('#g-ask-yes');
  await c.page.waitForTimeout(200);
  g = await game(c.page);
  ok('先勾卡、後來才按「好」：同意時連同已經勾好的卡一起算（17＋任務三 10＝27）', g.xp === 27 && g.quests.q1 === today && g.quests.q3 === today && g.flags.wallet === 1 && g.badges['wallet-set'] === today, g);
  const st2 = await stripState(c.page);
  ok('先勾卡、後來才按「好」：任務條的下一步是打開結果卡的條件（2／5）', st2.mode === 'task' && st2.text.includes('新手任務 2／5，下一步：打開一張結果卡的條件'), st2);
  await c.ctx.close();
  // (4) 暫停中、或選了不記錄的人：不補記、不寫入
  const d = await fresh();
  const paused = consentedState({ on: false });
  await seed(d.page, { 'luopan.owned': ['cathay-cube'], 'luopan.game': paused });
  await d.page.goto(base + '/', { waitUntil: 'networkidle' });
  await d.page.waitForTimeout(300);
  ok('暫停中的人勾過卡：不補記，luopan.game 原封不動', (await rawGame(d.page)) === JSON.stringify(paused));
  await d.ctx.close();
  ok('已經勾過卡的流程沒有錯誤', errs.length === 0 && b.errs.length === 0 && c.errs.length === 0 && d.errs.length === 0, [...errs, ...b.errs, ...c.errs, ...d.errs].join('｜'));
});

// 這個瀏覽器不讓本站儲存（停用網站資料、空間已滿）：不可以說「已開始記錄」「不會記錄」卻什麼都沒存（查核 GF-2）
const blockStorage = (mode) => {
  if (mode === 'getter') { // 停用網站資料：光是存取 localStorage 就丟例外
    for (const k of ['localStorage', 'sessionStorage']) Object.defineProperty(window, k, { get() { throw new DOMException('denied', 'SecurityError'); } });
    return;
  }
  if (mode === 'late' && location.pathname.endsWith('favicon.svg')) return; // 先讓種子寫得進去，之後才滿
  const orig = Storage.prototype.setItem;
  Storage.prototype.setItem = function setItem(k, v) { // 空間已滿：寫入丟 QuotaExceededError（all：全部；其餘：只有 luopan.game）
    if (mode === 'all' || k === 'luopan.game') throw new DOMException('full', 'QuotaExceededError');
    return orig.call(this, k, v);
  };
};
const stored = (page) => page.evaluate(() => { try { return localStorage.getItem('luopan.game'); } catch { return '(讀不到)'; } });
await scenario('不能儲存：存取就丟例外', async () => {
  const { ctx, page, errs } = await fresh();
  await ctx.addInitScript(blockStorage, 'getter');
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok('存取 localStorage 就丟例外：首頁沒有任務條、主選單是「我的羅盤」', (await stripState(page)).hidden && (await navText(page)) === '我的羅盤');
  await query(page, '全聯');
  await page.locator('#results .result details.cond > summary').first().click();
  await page.waitForTimeout(ASK_DELAY + 1500);
  ok('存取就丟例外：查詢器照常可查，不詢問（問了也存不了）、不顯示等級', (await page.locator('#results .result').count()) > 0 && !(await toastShown(page)) && (await navText(page)) === '我的羅盤');
  await page.goto(base + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#me-broken');
  const v = await page.evaluate(() => ({ text: document.querySelector('#me-level').innerText, ask: !!document.querySelector('#me-ask-yes'), sections: [...document.querySelectorAll('#me-app section')].map((s) => s.id) }));
  ok('存取就丟例外：「我的羅盤」照實說明這個瀏覽器不讓本站儲存，不出現詢問', v.text.includes('這個瀏覽器目前不讓本站儲存資料') && v.text.includes('查詢功能不受影響') && !v.ask && JSON.stringify(v.sections) === JSON.stringify(['me-level', 'cards', 'me-settings']), v);
  await page.check('#me-on').catch(() => {});
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => ({ checked: document.querySelector('#me-on').checked, status: document.querySelector('#me-settings .g-status')?.textContent || '', sections: document.querySelectorAll('#me-app section').length }));
  ok('存取就丟例外：親手勾選開關也開不了，勾選框回到沒勾，並說明原因（不說「已開始記錄」）', !after.checked && after.status.includes('沒辦法開始記錄') && !after.status.includes('已開始記錄') && after.sections === 3, after);
  ok('存取就丟例外：全程沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});
for (const mode of ['all', 'game']) {
  const label = mode === 'all' ? '所有寫入都失敗' : '只有 luopan.game 寫不進去';
  await scenario(`不能儲存：${label}`, async () => {
    const { ctx, page, errs } = await fresh();
    await ctx.addInitScript(blockStorage, mode);
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await query(page, '全聯');
    await waitAsk(page);
    await page.click('#g-ask-yes');
    await page.waitForTimeout(250);
    const t = await toastText(page);
    ok(`${label}：按「好」之後不說「已開始記錄」，改說明這個瀏覽器存不了；主選單沒有等級、任務條收起；實際上什麼都沒存`, t.includes('沒辦法開始記錄') && t.includes('什麼都沒有存下來') && !t.includes('已開始記錄') && (await navText(page)) === '我的羅盤' && (await stripState(page)).hidden && (await stored(page)) === null, t);
    await closeToast(page);
    await query(page, '7-11');
    await page.waitForTimeout(ASK_DELAY + 1500);
    ok(`${label}：同一頁再查別的通路不會再問`, !(await toastShown(page)) && (await stored(page)) === null);
    await page.goto(base + '/me/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#me-ask-no');
    await page.click('#me-ask-no');
    await page.waitForTimeout(250);
    const v = await page.evaluate(() => ({ status: document.querySelector('#me-level .g-status')?.textContent || '', text: document.querySelector('#me-app').innerText }));
    ok(`${label}：按「不用」之後不說「好，不會記錄。之後想用…」「已從這個瀏覽器清除」，改說明這個選擇存不下來`, v.status.includes('這個選擇存不下來') && v.status.includes('可能會再問一次') && !v.text.includes('之後想用，可以到「我的羅盤」打開') && !v.text.includes('已從這個瀏覽器清除') && v.text.includes('這個瀏覽器目前不讓本站儲存資料') && (await stored(page)) === null, v.status);
    if (mode === 'game') {
      // sessionStorage 還寫得進去：至少這個分頁記得住「不用」，換頁之後不再問
      await page.goto(base + '/', { waitUntil: 'networkidle' });
      ok(`${label}：按過「不用」之後回首頁，任務條不再是詢問`, (await stripState(page)).hidden && JSON.stringify(await sessionKeys(page)) === '["luopan.muted"]', await sessionKeys(page));
      await query(page, '全聯');
      await page.waitForTimeout(ASK_DELAY + 1500);
      ok(`${label}：換頁之後查詢不再詢問`, !(await toastShown(page)) && (await stored(page)) === null);
    }
    ok(`${label}：全程沒有錯誤`, errs.length === 0, errs.join('｜'));
    await ctx.close();
  });
}
await scenario('不能儲存：記錄到一半空間滿了', async () => {
  const { ctx, page, errs } = await fresh();
  await ctx.addInitScript(blockStorage, 'late');
  await seed(page, { 'luopan.game': consentedState() });
  const before = await rawGame(page);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok('記錄到一半空間滿了：載入時照存著的內容顯示（Lv 2）', (await navText(page)) === '我的羅盤 Lv 2');
  await query(page, '7-11');
  await waitToast(page, '存不下新的進度', 6000);
  ok('記錄到一半空間滿了：新的進度存不下來時講一次、停止記錄，主選單不顯示沒存下來的等級，存著的內容沒有被改動', (await rawGame(page)) === before && (await navText(page)) === '我的羅盤' && (await stripState(page)).hidden && !(await toastText(page)).includes('拿到徽章'), await toastText(page));
  await closeToast(page);
  await query(page, '好市多');
  await page.waitForTimeout(ASK_DELAY + 1500);
  ok('記錄到一半空間滿了：同一頁之後不再重複講，也不再計分', !(await toastShown(page)) && (await rawGame(page)) === before);
  ok('記錄到一半空間滿了：沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// =====================================================================================================
// 12. 建置設定 off
// =====================================================================================================
await scenario('建置設定 off', async () => {
  const cfg = join(mkdtempSync(join(tmpdir(), 'luopan-e2e-game-')), 'game.config.json');
  made.push(dirname(cfg));
  writeFileSync(cfg, JSON.stringify({ v: 1, default: 'off' }));
  const off = await extraBase('E2E_GAME_OFF_URL', 'off', { GAME_CONFIG: cfg });
  const { ctx, page, errs } = await fresh({}, off);
  await page.goto(off + '/', { waitUntil: 'networkidle' });
  await openMenu(page);
  ok('建置設定 off：<body data-game="off">，首頁沒有任務條，主選單入口照常', (await page.evaluate(() => document.body.dataset.game)) === 'off' && (await stripState(page)).hidden && (await page.locator('#me-link').isVisible()) && (await navText(page)) === '我的羅盤');
  await page.keyboard.press('Escape');
  await query(page, '全聯');
  await page.locator('#results .result details.cond > summary').first().click();
  await page.waitForTimeout(ASK_DELAY + 1500);
  ok('建置設定 off：查詢後沒有詢問、luopan.game 不存在', !(await toastShown(page)) && (await rawGame(page)) === null);
  await page.goto(off + '/me/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#me-on');
  const v = await page.evaluate(() => ({ sections: [...document.querySelectorAll('#me-app section')].map((s) => s.id), ask: !!document.querySelector('#me-ask-yes'), checked: document.querySelector('#me-on').checked, text: document.querySelector('#me-level').innerText }));
  ok('建置設定 off：「我的羅盤」不詢問，說明要自己到設定打開；光開這一頁不寫入', !v.ask && !v.checked && v.text.includes('可以在下方「設定」勾選開關') && (await rawGame(page)) === null && v.sections.length === 3, v);
  await page.check('#me-on');
  await page.waitForTimeout(200);
  let g = await game(page);
  ok('建置設定 off：到「我的羅盤」勾選開關後才開始記錄（視同按「好」）', g && g.on === true && g.notice === 1 && g.xp === 0 && (await page.locator('#me-app section').count()) === 6, g);
  await page.goto(off + '/', { waitUntil: 'networkidle' });
  await query(page, '全聯');
  await page.waitForTimeout(200);
  g = await game(page);
  ok('建置設定 off：打開之後查詢才計分；首頁仍然沒有任務條', g.xp === 17 && (await stripState(page)).hidden && (await navText(page)) === '我的羅盤 Lv 1', g.xp);
  ok('建置設定 off 沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// =====================================================================================================
// 13. 單頁版
// =====================================================================================================
await scenario('單頁版', async () => {
  const spa = await extraBase('E2E_GAME_SPA_URL', 'spa', { SPA: '1' });
  const { ctx, page, errs } = await fresh({}, spa);
  await page.goto(spa + '/#me', { waitUntil: 'networkidle' });
  await page.waitForSelector('#me-app section');
  const cur = () => page.evaluate(() => [...document.querySelectorAll('#site-nav a[aria-current="page"]')].map((a) => a.id || a.getAttribute('href')));
  ok('單頁版：#me 可用，主選單的 aria-current 在「我的羅盤」，光開這一頁不寫入', JSON.stringify(await cur()) === '["me-link"]' && (await page.locator('#me-ask-yes').count()) === 1 && (await rawGame(page)) === null, await cur());
  await openMenu(page);
  await page.click('#site-nav a[href="#home"]');
  await page.waitForSelector('#f-q');
  ok('單頁版：換頁後主選單的 aria-current 正確', JSON.stringify(await cur()) === '["#home"]' && (await stripState(page)).mode === 'ask', await cur());
  await query(page, '全聯');
  await page.locator('#results .result details.cond > summary').first().click();
  await waitAsk(page);
  ok('單頁版：還沒同意時查詢與看條件都不寫入', (await rawGame(page)) === null);
  await openMenu(page);
  await page.click('#me-link');
  await page.waitForSelector('#me-ask-yes');
  const note = await page.locator('#me-level').innerText();
  ok('單頁版：換到「我的羅盤」，這次瀏覽在記憶體的進度還在，頁面說明「按好之後保留」', note.includes('這次瀏覽的進度會在你按「好，開始記錄」之後保留；不按就不會存下來。') && (await rawGame(page)) === null && JSON.stringify(await cur()) === '["me-link"]', note.slice(-80));
  await page.locator('#me-stored > summary').click();
  await page.waitForSelector('#me-stored .g-store');
  ok('單頁版：還沒同意時「看看存了什麼」分清楚「沒有儲存」與「暫時記在記憶體」', (await page.locator('#me-stored').innerText()).includes('等級與徽章：目前沒有儲存任何紀錄。') && (await page.locator('#me-stored').innerText()).includes('這次瀏覽暫時記在記憶體裡、還沒有儲存的進度：經驗值 34'));
  await page.click('#me-ask-yes');
  await page.waitForTimeout(200);
  const g = await game(page);
  ok('單頁版：還沒同意時在同一次瀏覽累積的進度，按「好」之後一起寫入', g && g.xp === 34 && g.notice === 1 && g.quests.q1 === today && g.quests.q2 === today && !(await toastShown(page)) && (await navText(page)) === '我的羅盤 Lv 2', g);
  // 單頁版的任務條連結不能用 #cards（那是信用卡頁的路由）：仍然帶到我的卡區塊
  await openMenu(page);
  await page.click('#site-nav a[href="#home"]');
  await page.waitForSelector('#g-strip-link');
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('luopan.game')); s.quests.q5 = s.quests.q1; localStorage.setItem('luopan.game', JSON.stringify(s)); });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#g-strip-link');
  const href = await page.getAttribute('#g-strip-link', 'href');
  await page.click('#g-strip-link');
  await page.waitForSelector('#me-app #cards');
  await page.waitForTimeout(600);
  ok('單頁版：任務條到任務三時連結是 #me，進去後焦點在我的卡標題', href === '#me' && (await page.evaluate(() => document.activeElement?.id)) === 'me-cards-h' && (await page.evaluate(() => location.hash)) === '#me', href);
  ok('單頁版沒有錯誤', errs.length === 0, errs.join('｜'));
  await ctx.close();
});

// =====================================================================================================
// 14. 有店點資料的建置：附近清單
// =====================================================================================================
if (hasGeo) {
  await scenario('附近清單', async () => {
    const { ctx, page, errs } = await fresh();
    await ctx.route((url) => !url.href.startsWith(base), (r) => r.abort()); // 不連外（圖磚）
    await seed(page, { 'luopan.game': consentedState({ xp: 0, quests: {}, badges: {}, stats: { q: 0, days: 0, cond: 0, cmp: 0 }, rose: { N: 0, NE: 0, E: 0, SE: 0, S: 0, SW: 0, W: 0, NW: 0, C: 0 }, day: { d: today, n: { query: 0, cond: 0, compare: 0 }, seen: [] } }) });
    await page.addInitScript(() => { window.__place = []; document.addEventListener('luopan:place', (e) => window.__place.push(JSON.stringify(e.detail))); });
    // 從首頁的入口走過去：任務與徽章的事件在「附近」頁照常觸發
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.click('#nearby a');
    await page.waitForURL(/\/nearby\/$/);
    await page.waitForLoadState('networkidle');
    ok('有店點資料：定位權限沒有被要求（遊戲化不碰定位）', (await page.evaluate(() => navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state))) !== 'granted');
    await page.click('#n-demo');
    await page.waitForSelector('#n-list .n-row-btn', { timeout: 15000 });
    await page.locator('#n-list .n-row-btn').first().click();
    await page.waitForTimeout(400);
    const g = await game(page);
    const ev = await page.evaluate(() => window.__place);
    ok('附近清單：用「先用台北車站示範」（沒有定位）展開一列，方位點亮、取得「附近也先查」', g.flags.nearby === 1 && g.badges['nearby-first'] === today && Object.values(g.rose).some((v) => v & 1) && g.quests.q1 === today, g);
    ok('附近清單：事件裡只有通路與類別，沒有座標', ev.length >= 1 && ev.every((s) => Object.keys(JSON.parse(s)).every((k) => k === 'ch' || k === 'cat')) && !/\d{2,3}\.\d{3,}/.test(ev.join('')) && !/\d{2,3}\.\d{3,}|lat|lng/.test(await rawGame(page)), ev);
    await page.goto(base + '/me/', { waitUntil: 'networkidle' });
    ok('有店點資料：「我的羅盤」有第九個徽章「附近也先查」，條件寫明不需要提供位置', (await page.locator('[data-badge="nearby-first"]').innerText()).includes('不需要提供位置'));
    ok('附近清單流程沒有錯誤', errs.filter((e) => !/net::ERR_FAILED|Failed to load resource/.test(e)).length === 0, errs.join('｜'));
    await ctx.close();
  });
  // 整合時補的（地圖線查核 M-F13）：第一次展開附近清單的一列，約 1.5 秒後跳出的詢問不可以把剛展開的內容整個蓋住
  for (const vp of [{ name: '390×844', size: MOBILE }, { name: '320×568', size: { width: 320, height: 568 } }, { name: '1280×800', size: DESKTOP }]) {
    await scenario(`附近清單：詢問不蓋住剛展開的那一列 ${vp.name}`, async () => {
      const { ctx, page, errs } = await fresh({ viewport: vp.size });
      await ctx.route((url) => !url.href.startsWith(base), (r) => r.abort()); // 不連外（圖磚）
      await page.goto(base + '/nearby/', { waitUntil: 'networkidle' });
      await page.click('#n-demo');
      await page.waitForSelector('#n-list .n-row-btn', { timeout: 15000 });
      await page.waitForTimeout(600);
      await settle(page);
      // 把第二列捲到畫面下緣附近（通知區會出現的地方）再展開
      await page.evaluate(() => { const b = document.querySelectorAll('#n-list .n-row-btn')[1]; b.id = 't-row'; window.scrollBy({ top: b.getBoundingClientRect().bottom - innerHeight + 40, behavior: 'instant' }); });
      await settle(page);
      await page.click('#t-row');
      await waitAsk(page);
      await page.waitForTimeout(600);
      await settle(page);
      const c = await coverOf(page, '#t-row');
      const seen = await page.evaluate(() => {
        const btn = document.querySelector('#t-row'), panel = document.getElementById(btn.getAttribute('aria-controls'));
        const p = panel.getBoundingClientRect(), b = document.querySelector('#g-toast').getBoundingClientRect();
        const head = document.querySelector('.site-header').getBoundingClientRect().bottom;
        const overlapX = p.right > b.left + 1 && p.left < b.right - 1;
        // 展開的內容在頁首以下、通知區以上（左右沒有重疊時算到視窗下緣）看得到多高
        const visible = Math.min(p.bottom, overlapX ? b.top : innerHeight) - Math.max(p.top, head);
        return { open: btn.getAttribute('aria-expanded') === 'true' && !panel.hidden, visible: Math.round(visible), need: Math.min(96, Math.round(p.height)), panel: [Math.round(p.top), Math.round(p.bottom)], gap: Math.round(btn.getBoundingClientRect().top - head) };
      });
      ok(`${vp.name} 附近清單：詢問出現後，剛展開的那一列按鈕沒被蓋住、仍在畫面內`, c && !c.covered && c.inView && seen.open, c);
      // 畫面很小（320×568）時，頁首到通知區之間放不下「按鈕＋那一列的回饋摘要＋96px 的展開內容」：
      // 這時的標準是已經捲到極限——按鈕貼著頁首（再捲就會把剛按的按鈕捲到頁首後面）
      ok(`${vp.name} 附近清單：展開的內容在通知區上方至少看得到 96px（內容較短時是整塊）；放不下時那一列已經捲到貼著頁首`, seen.visible >= seen.need || (seen.gap >= 0 && seen.gap <= 16), { ...seen, toast: c && c.toast });
      console.log(`INFO ${vp.name} 附近清單的詢問出現後：展開內容在通知區上方看得到 ${seen.visible}px，按鈕離頁首 ${seen.gap}px，通知區 ${c ? c.toast.join('–') : '?'}（佔畫面高 ${c ? c.pct : '?'}%）`);
      ok(`${vp.name} 附近清單：回答之前 luopan.game 不存在`, (await rawGame(page)) === null);
      ok(`${vp.name} 附近清單的詢問流程沒有錯誤`, errs.filter((e) => !/net::ERR_FAILED|Failed to load resource/.test(e)).length === 0, errs.join('｜'));
      await snap(page, `nearby-ask-${vp.size.width}`);
      await ctx.close();
    });
  }
} else {
  await scenario('沒有店點資料', async () => {
    const { ctx, page } = await fresh();
    await seed(page, { 'luopan.game': consentedState() });
    await page.goto(base + '/me/', { waitUntil: 'networkidle' });
    await page.waitForSelector('.g-badges');
    ok('沒有店點資料的建置：不顯示「附近也先查」徽章', (await page.locator('[data-badge="nearby-first"]').count()) === 0 && (await page.locator('.g-badges > li').count()) === 8);
    await ctx.close();
  });
}

// =====================================================================================================
// 第二輪查核後補的情境：手機看得到等級與任務進度、羅盤圖（J-5）；平板寬度的頁首不折行（RP-1）；橫放手機的詢問（J-10）
// =====================================================================================================
const headerState = (page) => page.evaluate(() => {
  const head = document.querySelector('.site-header');
  const chip = document.querySelector('#me-chip');
  const cr = chip && chip.getClientRects().length ? chip.getBoundingClientRect() : null;
  const tg = document.querySelector('.site-header .nav-toggle');
  const tr = tg && tg.getClientRects().length ? tg.getBoundingClientRect() : null;
  const links = [...document.querySelectorAll('#site-nav > a, .nav-toggle')].filter((a) => a.getClientRects().length).map((a) => Math.round(a.getBoundingClientRect().top));
  return {
    h: Math.round(head.getBoundingClientRect().height), sw: document.documentElement.scrollWidth, iw: innerWidth,
    chip: !!chip, chipShown: !!cr, chipBox: cr ? [Math.round(cr.width), Math.round(cr.height)] : null, chipText: chip ? chip.textContent : '', chipLabel: chip ? chip.getAttribute('aria-label') : '', chipHref: chip ? chip.getAttribute('href') : '',
    chipBeforeToggle: !!cr && !!tr && cr.right <= tr.left + 1 && Math.abs((cr.top + cr.bottom) / 2 - (tr.top + tr.bottom) / 2) <= 3,
    dots: chip ? chip.querySelectorAll('.g-dot').length : 0, done: chip ? chip.querySelectorAll('.g-dot.is-done').length : 0, dotsHidden: chip?.querySelector('.g-dots')?.getAttribute('aria-hidden') || '',
    lv: document.querySelector('#me-lv')?.textContent || '',
    navRows: new Set(links).size, navShown: links.length,
  };
});
const blankState = () => consentedState({ xp: 0, day: { d: today, n: { query: 0, cond: 0, compare: 0 }, seen: [] }, stats: { q: 0, days: 0, cond: 0, cmp: 0 }, rose: { N: 0, NE: 0, E: 0, SE: 0, S: 0, SW: 0, W: 0, NW: 0, C: 0 }, badges: {}, quests: {} });

await scenario('手機頁首的等級與任務進度（J-5）', async () => {
  // 沒有同意過、拒絕過：頁首沒有這個標記
  for (const [who, value] of [['沒有回答過', null], ['選了不記錄', OPT_OUT]]) {
    const { ctx, page } = await fresh({ viewport: MOBILE });
    if (value) await seed(page, { 'luopan.game': value });
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    const s = await headerState(page);
    ok(`手機 ${who}：頁首沒有等級標記，頁首一列高`, !s.chip && s.h <= 60 && s.sw <= s.iw, s);
    await ctx.close();
  }
  {
    const { ctx, page, errs } = await fresh({ viewport: MOBILE });
    await seed(page, { 'luopan.game': consentedState() });
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#me-chip');
    const s = await headerState(page);
    console.log(`INFO 手機頁首：等級標記 ${s.chipBox?.join('×')}px「${s.chipLabel}」，頁首高 ${s.h}px`);
    ok('手機 記錄中：不必打開選單，頁首就看得到等級（Lv N）與新手任務的進度點', s.chipShown && /^Lv \d+$/.test(s.chipText) && s.dots === 5 && s.done === 2 && s.dotsHidden === 'true', s);
    ok('手機 等級標記的名稱寫出同樣的資訊（等級、任務做了幾個），連到「我的羅盤」', /^我的羅盤 Lv \d+，新手任務 2／5$/.test(s.chipLabel) && s.chipLabel.includes(s.chipText) && /me\/?(index\.html)?$/.test(s.chipHref), `${s.chipLabel}｜${s.chipHref}`);
    ok('手機 等級標記至少 44×44px、在主選單左邊同一列，頁首仍然一列高、沒有橫向捲動', s.chipBox[0] >= 44 && s.chipBox[1] >= 44 && s.chipBeforeToggle && s.h <= 60 && s.sw <= s.iw, s);
    const strip = await page.evaluate(() => { const d = document.querySelector('#g-strip-dots'); return d ? { n: d.children.length, done: d.querySelectorAll('.is-done').length, hidden: d.getAttribute('aria-hidden'), shown: d.getClientRects().length > 0 } : null; });
    ok('手機 首頁的任務條也有同一排進度點（5 個裡 2 個完成），文字照樣寫出進度', !!strip && strip.n === 5 && strip.done === 2 && strip.hidden === 'true' && strip.shown && /2\s*[／/]\s*5/.test((await stripState(page)).text), strip);
    const cz = await contrasts(page, '#me-chip .me-chip-lv');
    ok('手機 等級標記的文字對比至少 4.5', cz.length === 1 && cz[0].c >= 4.5, cz);
    await snap(page, 'chip-mobile');
    await page.click('#me-chip');
    await page.waitForSelector('#me-compass');
    ok('手機 點等級標記到「我的羅盤」', /\/me\/?$/.test(new URL(page.url()).pathname) && (await headerState(page)).chipShown);
    ok('手機 等級標記的流程沒有錯誤（含內容安全政策）', errs.length === 0, errs.join('｜'));
    await ctx.close();
  }
  {
    // 進度會跟著動：從 0 個任務開始，查一個通路之後變成 1 個
    const { ctx, page } = await fresh({ viewport: MOBILE });
    await seed(page, { 'luopan.game': blankState() });
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#me-chip');
    const a = await headerState(page);
    await query(page, '全聯');
    await page.waitForFunction(() => document.querySelectorAll('#me-chip .g-dot.is-done').length === 1, null, { timeout: 8000 }).catch(() => {});
    const b = await headerState(page);
    ok('手機 查了一個通路：頁首的進度點從 0 變 1，名稱跟著改', a.done === 0 && a.chipLabel.endsWith('新手任務 0／5') && b.done === 1 && b.chipLabel.endsWith('新手任務 1／5'), `${a.chipLabel} → ${b.chipLabel}`);
    await ctx.close();
  }
  {
    // 新手任務做完（或收起）之後只剩等級
    const { ctx, page } = await fresh({ viewport: MOBILE });
    await seed(page, { 'luopan.game': consentedState({ onboard: 'done', quests: { q1: today, q2: today, q3: today, q4: today, q5: today } }) });
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#me-chip');
    const s = await headerState(page);
    ok('手機 新手任務結束之後：標記只留等級，名稱不再提任務', s.chipShown && s.dots === 0 && /^我的羅盤 Lv \d+$/.test(s.chipLabel), s.chipLabel);
    await ctx.close();
  }
  for (const [name, size, want] of [['1280px', DESKTOP, true], ['340px（很窄）', { width: 340, height: 700 }, false], ['360px', { width: 360, height: 740 }, true]]) {
    const { ctx, page } = await fresh({ viewport: size });
    await seed(page, { 'luopan.game': consentedState() });
    await page.goto(base + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#me-chip', { state: 'attached' });
    const s = await headerState(page);
    // 「我的羅盤 Lv N」收在「更多」裡，所以寬版面的頁首也要看得到標記；選單裡的等級照樣在
    ok(`${name}：${want ? '放得下，顯示標記' : '放不下就不顯示'}，頁首一列高、沒有橫向捲動`, s.chipShown === want && /Lv\s*\d+/.test(s.lv) && s.h <= 60 && s.sw <= s.iw, s);
    await ctx.close();
  }
});

for (const scheme of ['light', 'dark']) {
  await scenario(`羅盤圖（J-5） ${scheme}`, async () => {
    for (const vp of [{ name: 'desktop', size: DESKTOP }, { name: 'mobile', size: MOBILE }, { name: '320', size: { width: 320, height: 568 } }]) {
      const { ctx, page, errs } = await fresh({ viewport: vp.size, colorScheme: scheme });
      await seed(page, { 'luopan.game': consentedState({ rose: { N: 1, NE: 3, E: 0, SE: 0, S: 0, SW: 0, W: 0, NW: 0, C: 2 } }) });
      await page.goto(base + '/me/', { waitUntil: 'networkidle' });
      await page.waitForSelector('#me-compass');
      const v = await page.evaluate(() => {
        const svg = document.querySelector('#me-compass');
        const segs = [...svg.querySelectorAll('.g-cmp-seg')];
        const fill = (el) => getComputedStyle(el).fill;
        const r = svg.getBoundingClientRect();
        const list = document.querySelector('#me-rose .g-rose');
        return {
          role: svg.getAttribute('role'), label: svg.getAttribute('aria-label'), n: segs.length, zones: new Set(segs.map((s) => s.dataset.zone)).size,
          on: segs.filter((s) => s.classList.contains('is-on')).map((s) => `${s.dataset.zone}/${s.dataset.tier}`).sort().join(','),
          fills: [...new Set(segs.filter((s) => s.classList.contains('is-on')).map(fill))], offFills: [...new Set(segs.filter((s) => !s.classList.contains('is-on')).map(fill))],
          w: Math.round(r.width), h: Math.round(r.height), inPage: r.left >= 0 && r.right <= innerWidth + 1, before: !!(svg.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING),
          items: list.children.length, states: [...list.querySelectorAll('.g-state')].map((s) => s.textContent), dirs: svg.querySelectorAll('.g-cmp-dir').length, key: document.querySelector('.g-cmp-key').textContent,
          styleAttrs: document.querySelectorAll('#me-rose [style]').length, sw: document.documentElement.scrollWidth, iw: innerWidth,
        };
      });
      ok(`${vp.name} ${scheme} 羅盤圖：9 區各有「查過」「看過條件」兩片（共 18 片），亮起來的和紀錄一致`, v.n === 18 && v.zones === 9 && v.on === 'C/cond,N/looked,NE/cond,NE/looked', v.on);
      ok(`${vp.name} ${scheme} 羅盤圖有文字名稱（幾區查過、幾區看過條件），下面的文字清單照樣完整（狀態不只靠顏色）`, v.role === 'img' && v.label === '羅盤圖：9 區裡查過 2 區、看過條件 2 區。各區的狀態在下面的清單。' && v.before && v.items === 9 && v.states.filter((t) => t !== '還沒查過').length === 3 && v.key.includes('內圈：查過') && v.key.includes('外圈：看過條件'), `${v.label}｜${v.states.join('、')}`);
      ok(`${vp.name} ${scheme} 羅盤圖：亮的與沒亮的顏色不同，圖在頁面裡、沒有橫向捲動，不用 style 屬性`, v.fills.length >= 1 && v.offFills.every((f) => !v.fills.includes(f)) && v.w >= 180 && v.w === v.h && v.inPage && v.sw <= v.iw && v.styleAttrs === 0 && v.dirs === 8, JSON.stringify({ fills: v.fills, off: v.offFills, w: v.w, h: v.h }));
      ok(`${vp.name} ${scheme} 羅盤圖沒有錯誤（含內容安全政策）`, errs.length === 0, errs.join('｜'));
      await snap(page, `compass-${scheme}-${vp.size.width}`);
      await ctx.close();
    }
  });
}

await scenario('手機到桌機各種寬度的頁首不折成兩列（RP-1）', async () => {
  const rows = [];
  for (const who of ['沒有記錄', '記錄中']) {
    const { ctx, page } = await fresh({ viewport: { width: 768, height: 900 } });
    if (who === '記錄中') await seed(page, { 'luopan.game': consentedState({ xp: 99999 }) });
    for (const w of [360, 375, 384, 390, 430, 600, 767, 768, 800, 834, 860, 900, 920, 960, 991, 992, 1024, 1280]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.goto(base + '/', { waitUntil: 'networkidle' });
      await page.waitForTimeout(150);
      const s = await headerState(page);
      rows.push(`${who} ${w}px：${s.h}px`);
      ok(`${who} ${w}px 寬：頁首一列高（${s.h}px）、主選單的連結在同一列、沒有橫向捲動`, s.h <= 60 && s.navRows <= 1 && s.sw <= s.iw && s.navShown >= 3, s);
    }
    await ctx.close();
  }
  console.log(`INFO 頁首高度：${rows.join('、')}`);
});

await scenario('橫放的手機（844×390）：第一次詢問不佔掉大半個畫面（J-10）', async () => {
  const { ctx, page, errs } = await fresh({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
  await page.evaluate(() => { const el = document.querySelectorAll('#r-card-list .result details.cond > summary')[0]; el.id = 't-sum'; el.scrollIntoView({ block: 'center', behavior: 'instant' }); });
  await settle(page);
  await page.click('#t-sum');
  await waitAsk(page);
  await page.waitForTimeout(500);
  await settle(page);
  const c = await coverOf(page, '#t-sum');
  const pair = await samePair(page, '#g-ask-yes', '#g-ask-no');
  const box = await page.evaluate(() => { const t = document.querySelector('#g-toast').getBoundingClientRect(); const b = document.querySelector('#g-ask-yes').getBoundingClientRect(); return { h: Math.round(t.height), w: Math.round(t.width), btnH: Math.round(b.height), sw: document.documentElement.scrollWidth, iw: innerWidth, text: document.querySelector('#g-toast').innerText }; });
  console.log(`INFO 橫放 844×390：第一次詢問高 ${box.h}px（佔畫面高 ${c ? c.pct : '?'}%）、寬 ${box.w}px`);
  // 查核時量到 152px（畫面的 39%）：矮而寬的畫面改成文字在左、按鈕在右的一列
  ok('橫放：第一次詢問的高度不超過畫面的三成，沒有橫向捲動', c && c.pct <= 30 && box.sw <= box.iw, { ...box, text: undefined, pct: c?.pct });
  ok('橫放：詢問不蓋住剛點的地方', c && !c.covered && c.inView, c);
  ok('橫放：兩顆回應按鈕同樣式、同寬、至少 44px 高，說明文字完整', pair.same && pair.cls && box.btnH >= 44 && box.text.includes('不用') && box.text.length > 20, pair);
  ok('橫放：回答之前 luopan.game 不存在，沒有錯誤', (await rawGame(page)) === null && errs.length === 0, errs.join('｜'));
  await snap(page, 'ask-landscape');
  await ctx.close();
});

await browser.close();
for (const fn of cleanup) await fn().catch(() => {});
for (const d of made) rmSync(d, { recursive: true, force: true });
const fail = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra && !r.pass ? '　' + r.extra : ''}`);
console.log(`\n${results.length - fail.length}/${results.length} 通過（${hasGeo ? '有' : '沒有'}店點資料的建置）${ONLY ? `　※ 只跑了名稱含「${ONLY}」的情境，不是完整驗收` : ''}`);
process.exit(fail.length ? 1 : 0);
