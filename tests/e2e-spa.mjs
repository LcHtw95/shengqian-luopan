#!/usr/bin/env node
// 單頁版（SPA=1）的實機驗收：node tests/e2e-spa.mjs [baseUrl]
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/');
const { chromium } = require('playwright');
const base = (process.argv[2] || 'http://localhost:4174').replace(/\/$/, '');
const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });

await page.goto(base + '/index.html', { waitUntil: 'networkidle' });
ok('首頁載入', (await page.locator('h1').innerText()).includes('消費前先查'));
await page.selectOption('#f-channel', 'pxmart');
await page.waitForSelector('#results .result');
ok('首頁查詢', (await page.locator('#results .result').count()) > 0);
// 搜尋依相關程度排序：輸入 line 按 Enter 應選到 LINE Pay
await page.fill('#f-q', 'line');
await page.waitForSelector('#f-suggest [role="option"]');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('#results h2')?.textContent.includes('LINE Pay'), null, { timeout: 3000 }).catch(() => {});
ok('搜尋 line 首選 LINE Pay', (await page.locator('#results h2').first().innerText()).includes('LINE Pay'));

for (const [hash, text] of [['channels', '依通路'], ['cards', '資料庫'], ['accounts', '數位帳戶'], ['payments', '行動支付'], ['guides', '攻略'], ['invest', '理財'], ['deadlines', '到期'], ['about', '關於']]) {
  await page.click('.nav-toggle');
  await page.click(`#site-nav a[href="#${hash}"]`);
  await page.waitForFunction((t) => document.querySelector('h1')?.textContent.includes(t), text);
  ok(`導覽到 #${hash}`, (await page.locator('h1').count()) === 1 && (await page.locator(`#site-nav a[aria-current="page"]`).getAttribute('href')) === '#' + hash);
}
// 通路頁：由首頁磁磚進入，結果由瀏覽器端算出
await page.goto(base + '/index.html#channels--seven-eleven', { waitUntil: 'networkidle' });
await page.waitForSelector('#r-card-list .result');
ok('直接開啟通路路由', (await page.locator('h1').innerText()).includes('7-ELEVEN'));
ok('通路頁標題', (await page.title()).includes('7-ELEVEN'));
await page.selectOption('#f-channel', 'momo');
await page.waitForFunction(() => location.hash === '#channels--momo' && document.querySelector('h1')?.textContent.includes('momo'));
await page.waitForSelector('#r-card-list .result');
ok('通路頁切換通路', true);
// 卡片頁與我的卡
const cardLink = page.locator('#r-card-list .result h3 a').first();
const cardHref = await cardLink.getAttribute('href');
await cardLink.click();
await page.waitForFunction((h) => location.hash === h, cardHref);
await page.waitForSelector('[data-own]');
await page.locator('[data-own]').first().check();
ok('卡片頁', /^#cards--/.test(cardHref) && (await page.locator('.rewards .reward').count()) > 0);
await page.goBack();
await page.waitForFunction(() => location.hash === '#channels--momo');
await page.waitForSelector('#r-card-list .result');
ok('上一頁可返回', true);
// 帳戶試算
await page.goto(base + '/index.html#accounts', { waitUntil: 'networkidle' });
await page.waitForFunction(() => document.querySelector('[data-cell="interest"]')?.textContent.includes('NT$'));
ok('帳戶試算', true);
const acctNote = await page.locator('.calc-how').first().textContent();
ok('帳戶頁估算說明', acctNote.includes('逐月') && acctNote.includes('不計息') && !acctNote.includes('到期後利率不變'), acctNote.replace(/\s+/g, ' ').slice(0, 40));
ok('帳戶列收合、級距與來源仍在', await page.evaluate(() => { const rows = [...document.querySelectorAll('#acct-table tr[data-account]')]; return rows.length > 0 && rows.every((r) => { const d = r.querySelector('details.tiers-wrap'); return d && !d.open && d.querySelector('.tiers .src a[href^="https://"]') && r.querySelector('[data-cell="rate"] .cond-sum'); }); }));
const gapCells = await page.evaluate(() => [...document.querySelectorAll('[data-cell="interest"]')].map((c) => [c.textContent, !!c.querySelector('.gap')]));
ok('帳戶利息儲存格格式', gapCells.length > 0 && gapCells.every(([t, gap]) => t === '—' || (/^NT\$[\d,]+約 [\d.]+%/.test(t) && gap === t.includes('未計入'))), gapCells.filter(([, g]) => g).length + ' 個帳戶標示未收錄期間');
// 頁內錨點不觸發路由
await page.goto(base + '/index.html#about', { waitUntil: 'networkidle' });
await page.waitForSelector('#privacy');
await page.evaluate(() => { location.hash = '#main'; });
await page.waitForTimeout(200);
ok('頁內錨點不換頁', (await page.locator('h1').innerText()).includes('關於'));
await page.evaluate(() => { location.hash = '#home'; });
await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('消費前先查'));
ok('回首頁', (await page.locator('#finder').count()) === 1);
ok('回首頁後不顯示「需要 JavaScript」的說明', !(await page.locator('#results').innerText()).includes('需要 JavaScript') && (await page.locator('#results').innerText()).includes('先選一個通路'));
ok('未知路由顯示找不到', await (async () => { await page.evaluate(() => { location.hash = '#cards--no-such-card'; }); await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('找不到')); return true; })());
ok('無橫向捲動', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
ok('未知路由的頁面標題', (await page.title()) === '找不到這個頁面｜省錢羅盤', await page.title());
ok('無 JS 錯誤', errs.length === 0, errs.slice(0, 3).join(' | '));

// 沒有 hash 的首頁 → 點主選單 → 上一頁：內容、標題與主選單標示都要回到首頁
{
  const p = await ctx.newPage();
  await p.goto(base + '/', { waitUntil: 'networkidle' });
  await p.click('.nav-toggle');
  await p.click('#site-nav a[href="#channels"]');
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('依通路'));
  ok('點連結後主選單收合', !(await p.locator('#site-nav a').first().isVisible()));
  await p.goBack();
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('消費前先查'), null, { timeout: 3000 }).catch(() => {});
  const st = await p.evaluate(() => ({ hash: location.hash, h1: document.querySelector('h1').textContent, title: document.title, cur: document.querySelector('#site-nav a[aria-current="page"]')?.getAttribute('href') }));
  ok('從無 hash 的首頁出發，上一頁回到首頁', st.hash === '' && st.h1.includes('消費前先查') && st.title.startsWith('省錢羅盤') && st.cur === '#home', JSON.stringify(st));
  await p.selectOption('#f-channel', 'pxmart');
  await p.waitForSelector('#results .result', { timeout: 3000 }).catch(() => {});
  ok('回到首頁後查詢器可用', (await p.locator('#results .result').count()) > 0);
  await p.goForward();
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('依通路'), null, { timeout: 3000 }).catch(() => {});
  ok('下一頁可前進', (await p.locator('h1').innerText()).includes('依通路'));
  await p.close();
}
// 以不是路由的 hash 載入（頁內錨點或不認得的名稱）：顯示首頁，而且互動要有初始化
for (const h of ['#main', '#nope']) {
  const p = await ctx.newPage();
  await p.goto(base + '/' + h, { waitUntil: 'networkidle' });
  await p.fill('#f-q', '全聯');
  await p.waitForSelector('#f-suggest [role="option"]', { timeout: 3000 }).catch(() => {});
  const sug = await p.locator('#f-suggest [role="option"]').count();
  await p.selectOption('#f-channel', 'pxmart');
  await p.waitForSelector('#results .result', { timeout: 3000 }).catch(() => {});
  ok(`以 ${h} 載入時查詢器可用`, sug > 0 && (await p.locator('#results .result').count()) > 0 && (await p.locator('h1').innerText()).includes('消費前先查'));
  await p.close();
}
// 頁內連結不改 hash（hash 是路由）：跳到主要內容、通路頁的「看排行與條件」
{
  const p = await ctx.newPage();
  await p.goto(base + '/#cards', { waitUntil: 'networkidle' });
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('資料庫'));
  await p.focus('a.skip'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  const sk = await p.evaluate(() => ({ hash: location.hash, focus: document.activeElement.id }));
  await p.reload({ waitUntil: 'networkidle' });
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('資料庫'), null, { timeout: 3000 }).catch(() => {});
  ok('跳到主要內容：焦點到 main、網址不變，重新整理仍在原頁', sk.hash === '#cards' && sk.focus === 'main' && (await p.locator('h1').innerText()).includes('資料庫'), JSON.stringify(sk));
  await p.goto(base + '/#channels--pxmart', { waitUntil: 'networkidle' });
  await p.waitForSelector('#r-card-list .result');
  const ans = (await p.locator('#r-answer').innerText()).replace(/\s+/g, ' ');
  ok('通路頁第一屏有一行答案', ans.includes('估算最高') && ans.includes('約回饋 NT$') && (await p.evaluate(() => document.querySelector('#r-answer').getBoundingClientRect().bottom < innerHeight)), ans);
  await p.click('#r-answer a'); await p.waitForTimeout(900);
  const jump = await p.evaluate(() => ({ hash: location.hash, top: Math.round(document.querySelector('#r-cards').getBoundingClientRect().top), hb: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom), focus: document.activeElement.id }));
  ok('「看排行與條件」捲到排行、網址不變', jump.hash === '#channels--pxmart' && jump.top >= jump.hb && jump.top < 200 && jump.focus === 'r-cards', JSON.stringify(jump));
  ok('通路頁估算最高只標一張、支付區塊有標題', (await p.locator('#r-card-list .pick').count()) === 1 && (await p.evaluate(() => { const s = document.querySelector('#r-pay'); return !!s.querySelector('h2') && !!s.offsetParent === s.querySelectorAll('.result').length > 0; })));
  await p.close();
}
// 資料檔載入失敗：單頁版的通路頁沒有靜態排行，要顯示錯誤而不是停在「排行計算中」
{
  const p = await ctx.newPage();
  const quiet = [];
  p.on('console', (m) => quiet.push(m.text()));
  await p.route('**/data/site-data.json', (r) => r.abort());
  await p.goto(base + '/#channels--pxmart', { waitUntil: 'networkidle' });
  await p.waitForFunction(() => !document.querySelector('#r-card-list')?.textContent.includes('排行計算中'), null, { timeout: 3000 }).catch(() => {});
  const f = await p.evaluate(() => ({ list: document.querySelector('#r-card-list').textContent, note: document.querySelector('#r-note').textContent, disabled: document.querySelector('#f-amount').disabled }));
  ok('資料載入失敗時通路頁顯示錯誤', f.list.includes('資料載入失敗') && f.note.includes('資料載入失敗') && !f.note.includes('張卡有資料') && f.disabled, f.note);
  await p.close();
}
// 代管環境的限制：單一 index.html、行內片段要能執行（所以單頁版不加 meta 的內容安全政策）、資產用相對路徑且不帶查詢字串
{
  const p = await ctx.newPage();
  const requests = [];
  p.on('request', (r) => requests.push(r.url()));
  const snapErrs = [];
  p.on('console', (m) => { if (m.type() === 'error') snapErrs.push(m.text()); });
  let restored = 0;
  await p.addInitScript(() => { window.claude = { hot: { snapshot: (fn) => { window.__snap = fn; }, ready: (cb) => { window.__ready = cb; } } }; });
  await p.goto(base + '/index.html', { waitUntil: 'networkidle' });
  const shell = await p.evaluate(() => ({ csp: !!document.querySelector('meta[http-equiv="Content-Security-Policy"]'), inline: [...document.scripts].filter((s) => !s.src && s.type === 'module').length, hooked: typeof window.__ready === 'function', js: document.documentElement.classList.contains('js'), opts: document.querySelectorAll('#f-channel option').length }));
  ok('單頁版：保留代管環境的行內片段並可執行，不加 meta 政策', shell.inline === 1 && shell.hooked && !shell.csp && shell.js && snapErrs.length === 0, JSON.stringify(shell) + snapErrs.slice(0, 1).join(''));
  // 片段的用途：重新載入後把表單值放回去。首頁的下拉選單是靜態輸出的，所以放得回去
  await p.selectOption('#f-channel', 'pxmart');
  const snap = await p.evaluate(() => window.__snap && window.__snap());
  await p.reload({ waitUntil: 'networkidle' });
  await p.evaluate((d) => window.__ready(d), snap);
  await p.waitForSelector('#results .result', { timeout: 3000 }).catch(() => {});
  restored = await p.locator('#results .result').count();
  ok('單頁版：重新載入後片段可還原查詢器的通路', (await p.locator('#f-channel').inputValue()) === 'pxmart' && restored > 0, JSON.stringify(snap));
  const own = requests.filter((u) => u.startsWith(base));
  ok('單頁版：只載入同一個資料夾底下的檔案，網址不帶查詢字串', own.length === requests.length && own.every((u) => !u.includes('?')) && own.some((u) => u.endsWith('/assets/theme.js')), requests.filter((u) => !u.startsWith(base) || u.includes('?')).slice(0, 3).join(' '));
  // 通路頁的下拉選單只帶目前這一項，其餘由程式補上；沒有類別頁的空類別顯示找不到
  await p.goto(base + '/index.html#channels--momo', { waitUntil: 'networkidle' });
  await p.waitForSelector('#r-card-list .result');
  const sel = await p.evaluate(() => ({ n: document.querySelectorAll('#f-channel option').length, v: document.querySelector('#f-channel').value }));
  ok('單頁版：通路頁的下拉選單由程式補齊', sel.n === shell.opts - 1 && sel.v === 'momo', JSON.stringify(sel));
  const data = await (await p.request.get(base + '/data/site-data.json')).json();
  const size = (await (await p.request.get(base + '/data/pages/channels.json')).body()).length;
  ok('單頁版：通路資料不重複輸出整份選單', size > 0 && size < 1024 * 1024, `${Math.round(size / 1024)} KB`);
  await p.evaluate((id) => { location.hash = '#channels--' + id; }, data.noPage[0]);
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('找不到'), null, { timeout: 3000 }).catch(() => {});
  ok('單頁版：沒有類別頁的空類別顯示找不到', (await p.locator('h1').innerText()).includes('找不到'), data.noPage[0]);
  await p.close();
}
await browser.close();
const fail = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra ? '　' + r.extra : ''}`);
console.log(`\n${results.length - fail.length}/${results.length} 通過`);
process.exit(fail.length ? 1 : 0);
