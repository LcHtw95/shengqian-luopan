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
await page.waitForSelector('#f-suggest li[data-id]');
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
const acctNote = await page.locator('#acct-calc ~ .small').first().innerText();
ok('帳戶頁估算說明', acctNote.includes('逐月') && acctNote.includes('不計息') && !acctNote.includes('到期後利率不變'), acctNote.slice(0, 40));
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
ok('未知路由顯示找不到', await (async () => { await page.evaluate(() => { location.hash = '#cards--no-such-card'; }); await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('找不到')); return true; })());
ok('無橫向捲動', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
ok('無 JS 錯誤', errs.filter((e) => !/not found/.test(e)).length === 0, errs.slice(0, 3).join(' | '));
await browser.close();
const fail = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra ? '　' + r.extra : ''}`);
console.log(`\n${results.length - fail.length}/${results.length} 通過`);
process.exit(fail.length ? 1 : 0);
