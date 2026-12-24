#!/usr/bin/env node
// 產生社群分享預覽圖 src/assets/og.png（1200×630）。只在要改圖時手動執行，產物直接提交；建置不會呼叫它。
// 圖上只有本站自己的羅盤圖示、站名與標語，不使用任何銀行、支付或商家的標誌。
// 用法：node scripts/make-og.mjs　（需要 Playwright，和 tests/e2e.mjs 一樣；系統要有中文字型）
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire('/opt/node-tools/node_modules/');
const { chromium } = require('playwright');
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'src/assets/og.png');

const html = `<!DOCTYPE html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1200px; height: 630px; background: #0b6b62; color: #fff; font-family: "Noto Sans TC", "Noto Sans CJK TC", "PingFang TC", "Microsoft JhengHei", "WenQuanYi Zen Hei", sans-serif; position: relative; overflow: hidden; }
  .ring { position: absolute; right: -150px; top: -130px; width: 760px; height: 760px; border-radius: 50%; border: 56px solid rgba(255,255,255,.07); }
  .ring.two { right: 40px; top: 60px; width: 380px; height: 380px; border-width: 28px; }
  main { position: absolute; left: 84px; top: 96px; right: 84px; }
  .brand { display: flex; align-items: center; gap: 32px; }
  h1 { font-size: 124px; font-weight: 700; letter-spacing: .04em; line-height: 1.1; }
  .lead { margin-top: 46px; font-size: 50px; font-weight: 700; line-height: 1.4; }
  .sub { margin-top: 20px; font-size: 34px; line-height: 1.5; color: #dff1ec; }
  .bar { position: absolute; left: 84px; right: 84px; bottom: 62px; display: flex; gap: 18px; font-size: 28px; }
  .bar span { background: rgba(255,255,255,.14); border-radius: 999px; padding: 10px 26px; }
</style></head><body>
<div class="ring"></div><div class="ring two"></div>
<main>
  <div class="brand">
    <svg viewBox="0 0 32 32" width="150" height="150"><rect width="32" height="32" rx="7" fill="#fff"/><circle cx="16" cy="16" r="10.5" fill="none" stroke="#0b6b62" stroke-width="2.2"/><path d="M21 11l-3 7-7 3 3-7z" fill="#0b6b62"/><circle cx="16" cy="16" r="1.4" fill="#fff"/></svg>
    <h1>省錢羅盤</h1>
  </div>
  <p class="lead">消費前先查：刷哪張、怎麼付</p>
  <p class="sub">信用卡與行動支付的估算回饋、上限、條件與到期日</p>
</main>
<div class="bar"><span>附官方來源與查核日</span><span>無廣告、無推薦連結</span><span>民間獨立整理</span></div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html, { waitUntil: 'load' });
await page.screenshot({ path: out, type: 'png', clip: { x: 0, y: 0, width: 1200, height: 630 } });
await browser.close();
console.log(`已產生 ${out}`);
