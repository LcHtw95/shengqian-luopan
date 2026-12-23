#!/usr/bin/env node
// 以無頭瀏覽器讀取官方頁面並輸出純文字（供資料查核使用；低頻、不繞過任何驗證）。
// 用法：node scripts/fetch-page.mjs <url> [等待毫秒=2500] [最大字數=20000]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node22/lib/node_modules/playwright')); }
const [url, wait = '2500', max = '20000'] = process.argv.slice(2);
if (!url) { console.error('usage: fetch-page.mjs <url> [waitMs] [maxChars]'); process.exit(2); }
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
const browser = await chromium.launch(proxy ? { proxy: { server: proxy } } : {});
try {
  const ctx = await browser.newContext({ locale: 'zh-TW', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' });
  const page = await ctx.newPage();
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(Number(wait));
  const text = await page.evaluate(() => document.body ? document.body.innerText : '');
  console.log(`# status=${resp ? resp.status() : '?'} final=${page.url()} title=${await page.title()}`);
  console.log(text.replace(/\n{3,}/g, '\n\n').slice(0, Number(max)));
} catch (e) {
  console.error('FETCH_ERROR ' + e.message.split('\n')[0]);
  process.exitCode = 1;
} finally { await browser.close(); }
