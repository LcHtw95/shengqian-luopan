#!/usr/bin/env node
// 實機驗收：node tests/e2e.mjs [baseUrl] [截圖資料夾]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire('/opt/node-tools/node_modules/');
const { chromium } = require('playwright');
const base = (process.argv[2] || 'http://localhost:4173').replace(/\/$/, '');
const shots = process.argv[3] || null;
if (shots) mkdirSync(shots, { recursive: true });
const results = [];
const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond, extra }); };
const browser = await chromium.launch();
for (const vp of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, locale: 'zh-TW' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('requestfailed', (r) => errs.push('requestfailed ' + r.url()));
  const snap = async (n) => { if (shots) await page.screenshot({ path: `${shots}/${vp.name}-${n}.png`, fullPage: false }); };
  const noOverflow = async (n) => ok(`${vp.name} ${n} 無橫向捲動`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), await page.evaluate(() => `${document.documentElement.scrollWidth}/${window.innerWidth}`));

  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok(`${vp.name} 首頁標題`, (await page.title()).includes('省錢羅盤'));
  await noOverflow('首頁'); await snap('home');
  // 搜尋建議 → 選通路 → 出現排行
  await page.fill('#f-q', '全聯');
  await page.waitForSelector('#f-suggest li[data-id]');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.waitForSelector('#results .result');
  const n1 = await page.locator('#results .result').count();
  ok(`${vp.name} 首頁查詢有結果`, n1 > 0, `${n1} 筆`);
  const v1 = await page.locator('#results .result .est strong').first().innerText().catch(() => '');
  await page.fill('#f-amount', '50000');
  await page.waitForTimeout(150);
  const v2 = await page.locator('#results .result .est strong').first().innerText().catch(() => '');
  ok(`${vp.name} 改金額後重新估算`, v1 && v2 && v1 !== v2, `${v1} → ${v2}`);
  await noOverflow('首頁結果'); await snap('home-results');
  // 下拉選單
  await page.selectOption('#f-channel', 'japan');
  await page.waitForTimeout(150);
  ok(`${vp.name} 下拉選通路`, (await page.locator('#results h2').first().innerText()).includes('日本'));
  // 新戶勾選不報錯
  await page.check('#f-new'); await page.waitForTimeout(100);

  // 通路頁：靜態結果在 JS 之前就有，並可互動
  await page.goto(base + '/channels/seven-eleven/', { waitUntil: 'networkidle' });
  ok(`${vp.name} 通路頁有排行`, (await page.locator('#r-card-list .result').count()) > 0);
  await page.fill('#f-amount', '300'); await page.waitForTimeout(150);
  ok(`${vp.name} 通路頁說明更新`, (await page.locator('#r-note').innerText()).includes('NT$300'));
  await noOverflow('通路頁'); await snap('channel');
  await page.selectOption('#f-channel', 'momo');
  await page.waitForURL(/channels\/momo\//);
  ok(`${vp.name} 通路頁切換通路會換頁`, true);

  // 卡片：勾「我有這張」→ 首頁只看我有的卡
  await page.goto(base + '/cards/', { waitUntil: 'networkidle' });
  const firstOwn = page.locator('[data-own]').first();
  const ownId = await firstOwn.getAttribute('data-own');
  await firstOwn.check();
  await noOverflow('卡片列表'); await snap('cards');
  await page.fill('#card-filter', 'zzzz不存在'); await page.waitForTimeout(100);
  ok(`${vp.name} 卡片篩選`, (await page.locator('.card:visible').count()) === 0);
  await page.goto(base + `/cards/${ownId}/`, { waitUntil: 'networkidle' });
  ok(`${vp.name} 卡片頁保留勾選`, await page.locator('[data-own]').first().isChecked());
  ok(`${vp.name} 卡片頁有官方來源`, (await page.locator('.src a[href^="https://"]').count()) > 0);
  await noOverflow('卡片頁'); await snap('card');
  await page.goto(base + '/channels/cat-general/', { waitUntil: 'networkidle' });
  await page.check('#f-owned'); await page.waitForTimeout(150);
  const owners = await page.locator('#r-card-list .result').count();
  ok(`${vp.name} 只看我有的卡`, owners <= 1, `${owners} 筆`);

  // 帳戶試算
  await page.goto(base + '/accounts/', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelector('[data-cell="interest"]')?.textContent.includes('NT$'));
  const i1 = await page.locator('[data-cell="interest"]').first().innerText();
  await page.fill('#a-balance', '1000000'); await page.waitForTimeout(150);
  const i2 = await page.locator('[data-cell="interest"]').first().innerText();
  ok(`${vp.name} 帳戶利息試算`, i1 !== i2, `${i1.replace(/\n/g, ' ')} → ${i2.replace(/\n/g, ' ')}`);
  await noOverflow('帳戶'); await snap('accounts');

  for (const p of ['payments/', 'guides/', 'invest/', 'deadlines/', 'about/', 'channels/']) {
    const r = await page.goto(base + '/' + p, { waitUntil: 'networkidle' });
    ok(`${vp.name} ${p} 可開啟`, r.status() === 200 && (await page.locator('h1').count()) === 1);
    await noOverflow(p); await snap(p.replace('/', ''));
  }
  // 深色模式
  await page.click('.theme-toggle');
  ok(`${vp.name} 深淺色切換`, !!(await page.evaluate(() => document.documentElement.dataset.theme)));
  await snap('dark');
  if (vp.name === 'mobile') {
    await page.click('.nav-toggle');
    ok('mobile 選單可展開', await page.locator('#site-nav a').first().isVisible());
  }
  ok(`${vp.name} 無 JS 錯誤`, errs.length === 0, errs.slice(0, 3).join(' | '));
  await ctx.close();
}
// 到期邏輯：把系統時間調到一年後，全部有期限的資料應顯示已過期並出現過期提醒
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  await page.clock.install({ time: new Date('2028-03-01T04:00:00Z') });
  await page.goto(base + '/channels/cat-general/', { waitUntil: 'networkidle' });
  ok('一年後：出現資料過舊提醒', (await page.locator('.stale').count()) === 1);
  ok('一年後：無「剩 N 天」殘留', (await page.locator('.badge.ending').count()) === 0);
  const live = await page.locator('#r-card-list .result .badge.expired').count();
  ok('一年後：排行不含已過期資料', live === 0, `${live}`);
  await page.goto(base + '/deadlines/', { waitUntil: 'networkidle' });
  ok('一年後：到期清單標示已過期', (await page.locator('.badge.expired').count()) > 0);
  await ctx.close();
}
await browser.close();
const fail = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra ? '　' + r.extra : ''}`);
console.log(`\n${results.length - fail.length}/${results.length} 通過`);
process.exit(fail.length ? 1 : 0);
