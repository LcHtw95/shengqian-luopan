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
// 既有情境一律從「已經選了不記錄」開始：遊戲化的詢問與通知會落在「只播報一次」「載入時不播報」這些斷言的時間窗裡。
// 遊戲化開著的行為由 tests/e2e-game.mjs 另外驗。
const newCtx = async (options) => {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript(() => { try { if (localStorage.getItem('luopan.game') === null) localStorage.setItem('luopan.game', '{"v":1,"on":false,"notice":1}'); } catch { /* 不能用 localStorage 的頁面（例如 about:blank） */ } });
  return ctx;
};
// 沒有 JavaScript 時主選單看得見幾項：依這次建置有沒有輸出店家活動推算（<body data-promos="1"> 多一項「店家活動」、data-geo="1" 多一項「附近」）。用屬性判斷，停用 JavaScript 的頁面也讀得到
const navNoJs = async (page) => ((await page.locator('body').getAttribute('data-promos')) === '1' ? 10 : 9) + ((await page.locator('body').getAttribute('data-geo')) === '1' ? 1 : 0);
// 手機寬度的首頁把通路下拉選單與三個勾選框收進「更多選項」：要操作它們之前先展開（已展開、桌機寬度、沒有這顆按鈕時不做事）
const openMore = async (page) => {
  const btn = page.locator('#f-more');
  if (!(await btn.count()) || !(await btn.isVisible())) return;
  if (await page.evaluate(() => document.querySelector('#finder')?.classList.contains('more-open'))) return;
  await btn.click();
};
// 在頁面裡算兩個 CSS 顏色的對比
const CONTRAST = `(a, b) => { const lum = (c) => { const [r, g, bl] = c.match(/[\\d.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; }; const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); }`;
// 把寫進 live region（role=status／aria-live）的文字量記在 window.__live，用來確認沒有把整份排行播報出去
const watchLive = () => {
  window.__live = [];
  document.addEventListener('DOMContentLoaded', () => new MutationObserver((ms) => {
    let n = 0;
    for (const m of ms) {
      const host = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest('[aria-live],[role=status],[role=alert]');
      if (!host) continue;
      for (const a of m.addedNodes) n += (a.textContent || '').length;
      if (m.type === 'characterData') n += m.target.data.length;
    }
    if (n) window.__live.push(n);
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true }));
};
for (const vp of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
  const ctx = await newCtx({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, locale: 'zh-TW' });
  const page = await ctx.newPage();
  await page.addInitScript(watchLive);
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('requestfailed', (r) => errs.push('requestfailed ' + r.url()));
  const mobile = vp.name === 'mobile';
  const live = () => page.evaluate(() => window.__live.splice(0));
  const status = () => page.locator('#r-status').textContent();
  const snap = async (n) => { if (shots) await page.screenshot({ path: `${shots}/${vp.name}-${n}.png`, fullPage: false }); };
  const noOverflow = async (n) => ok(`${vp.name} ${n} 無橫向捲動`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), await page.evaluate(() => `${document.documentElement.scrollWidth}/${window.innerWidth}`));

  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok(`${vp.name} 首頁標題`, (await page.title()).includes('省錢羅盤'));
  await noOverflow('首頁'); await snap('home');
  const fieldLook = () => page.evaluate((src) => {
    const cr = eval(src);
    const q = document.querySelector('#f-q'), cs = getComputedStyle(q), outer = getComputedStyle(document.querySelector('#finder')).backgroundColor;
    const fits = (() => { const c = document.createElement('canvas').getContext('2d'); c.font = cs.font; return c.measureText(q.placeholder).width <= q.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); })();
    return { border: Math.round(cr(cs.borderTopColor, outer) * 100) / 100, placeholder: Math.round(cr(getComputedStyle(q, '::placeholder').color, cs.backgroundColor) * 100) / 100, fits };
  }, CONTRAST);
  const look = await fieldLook();
  ok(`${vp.name} 輸入框邊框對比 ≥ 3、提示文字對比 ≥ 4.5 且不被截斷`, look.border >= 3 && look.placeholder >= 4.5 && look.fits, JSON.stringify(look));
  const dlLink = await page.evaluate(() => { const a = document.querySelector('.deadline-list a'); return a ? getComputedStyle(a).textDecorationLine : 'none-on-page'; });
  ok(`${vp.name} 到期清單的連結有底線`, dlLink === 'none-on-page' || dlLink.includes('underline'), dlLink);
  // 搜尋建議 → 選通路 → 出現排行
  const combo = () => page.evaluate(() => {
    const q = document.querySelector('#f-q'), ul = document.querySelector('#f-suggest');
    const act = q.getAttribute('aria-activedescendant');
    return { role: q.getAttribute('role'), expanded: q.getAttribute('aria-expanded'), controls: q.getAttribute('aria-controls'), auto: q.getAttribute('aria-autocomplete'), act,
      listRole: ul.getAttribute('role'), listName: ul.getAttribute('aria-label'), listHidden: ul.hidden,
      kids: [...ul.children].map((li) => li.getAttribute('role') + ':' + li.getAttribute('aria-selected')), selectedId: ul.querySelector('[aria-selected="true"]')?.id || null,
      focus: document.activeElement.id, none: !document.querySelector('#f-none').hidden };
  });
  const c0 = await combo();
  ok(`${vp.name} 搜尋框是 combobox，建議清單是 listbox`, c0.role === 'combobox' && c0.expanded === 'false' && c0.controls === 'f-suggest' && c0.auto === 'list' && c0.listRole === 'listbox' && !!c0.listName && c0.listHidden, JSON.stringify(c0));
  await page.fill('#f-q', '全');
  await page.waitForSelector('#f-suggest [role="option"]');
  const c1 = await combo();
  ok(`${vp.name} 輸入後展開建議並播報筆數`, c1.expanded === 'true' && !c1.listHidden && c1.kids.length > 1 && c1.kids.every((k) => k === 'option:false') && c1.act === null && /有 \d+ 個建議/.test(await status()), `${c1.kids.length} 個選項｜${await status()}`);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  const c2 = await combo();
  ok(`${vp.name} 方向鍵用 aria-activedescendant 指出選項，焦點留在輸入框`, c2.act === 'sg-1' && c2.selectedId === 'sg-1' && c2.kids.filter((k) => k === 'option:true').length === 1 && c2.focus === 'f-q', JSON.stringify([c2.act, c2.selectedId, c2.focus]));
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
  const c2b = await combo();
  ok(`${vp.name} 方向鍵到頭會繞回最後一項`, c2b.act === `sg-${c2b.kids.length - 1}`, c2b.act);
  await page.keyboard.press('Escape');
  const c3 = await combo();
  ok(`${vp.name} Esc 收起建議`, c3.expanded === 'false' && c3.listHidden && c3.act === null && c3.focus === 'f-q');
  await page.fill('#f-q', 'zzzz不存在');
  await page.waitForSelector('#f-none:not([hidden])');
  const c4 = await combo();
  ok(`${vp.name} 找不到通路時有訊息並播報，清單不放非選項`, c4.none && c4.listHidden && c4.expanded === 'false' && c4.kids.length === 0 && (await status()).includes('找不到這個通路'), await status());
  await live();
  await page.fill('#f-q', '全聯');
  await page.waitForSelector('#f-suggest [role="option"]');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.waitForSelector('#results .result');
  const n1 = await page.locator('#results .result').count();
  ok(`${vp.name} 首頁查詢有結果`, n1 > 0, `${n1} 筆`);
  // 查到之後：結果要在畫面上看得到（手機會捲過去並把焦點移到結果標題，不被黏頂頁首蓋住）
  await page.waitForTimeout(900);
  const seenOf = (pg) => pg.evaluate(() => {
    const box = (sel) => document.querySelector(sel)?.getBoundingClientRect() || null;
    const promo = [...document.querySelectorAll('#f-promos .p-card')].find((c) => c.checkVisibility())?.getBoundingClientRect() || null;
    return { top: Math.round(box('#results .result').top), promoTop: promo ? Math.round(promo.top) : null, headTop: Math.round(box('#results h2').top), hb: Math.round(box('.site-header').bottom), vh: innerHeight, focus: document.activeElement.id || document.activeElement.tagName, brand: !!document.querySelector('#f-shop'), order: !document.querySelector('#f-promos') || !!(document.querySelector('#f-promos').compareDocumentPosition(document.querySelector('#r-cards')) & Node.DOCUMENT_POSITION_FOLLOWING) };
  });
  const seen = await seenOf(page);
  // 收錄店家活動的品牌：先列活動再列排行，所以看的是結果區的第一張卡片（活動卡，沒有活動時是刷卡卡片）
  ok(`${vp.name} 查詢後結果區的第一張卡片在畫面內，店家活動排在刷卡排行前面`, (seen.promoTop ?? seen.top) < seen.vh * 0.75 && seen.headTop >= seen.hb && seen.order, JSON.stringify(seen));
  if (mobile) ok('mobile 查詢後焦點移到結果標題（收起鍵盤）', seen.focus === (seen.brand ? 'f-shop' : 'r-cards'), seen.focus);
  // 沒有店家活動可查的通路：第一張就是刷卡卡片，標題與焦點照原本的樣子
  {
    const c2 = await newCtx({ viewport: { width: vp.width, height: vp.height }, locale: 'zh-TW' });
    const q = await c2.newPage();
    await q.goto(base + '/', { waitUntil: 'networkidle' });
    await q.fill('#f-q', 'momo');
    await q.waitForSelector('#f-suggest [role="option"]');
    await q.keyboard.press('ArrowDown'); await q.keyboard.press('Enter');
    await q.waitForSelector('#results .result');
    await q.waitForTimeout(900);
    const plain = await seenOf(q);
    ok(`${vp.name} 查沒有店家活動的通路：第一張結果卡在畫面內`, !plain.brand && plain.top < plain.vh * 0.75 && plain.headTop >= plain.hb, JSON.stringify(plain));
    if (mobile) ok('mobile 查沒有店家活動的通路：焦點移到排行標題', plain.focus === 'r-cards', plain.focus);
    await c2.close();
  }
  // live region 只播報一句摘要，不是整份排行
  const said = await status();
  const liveQuery = await live();
  ok(`${vp.name} 查詢結果只播報簡短摘要`, /^全聯福利中心：消費 NT\$1,000，比較 \d+ 張卡，估算最高 .+約回饋 NT\$\d+。$/.test(said) && said.length < 80 && liveQuery.every((n) => n < 200) && !(await page.locator('#results').getAttribute('aria-live')), `${said}｜寫入量 ${liveQuery.join(',')}`);
  const v1 = await page.locator('#results .result .est strong').first().innerText().catch(() => '');
  // 金額逐字輸入：停手後才重算一次，也只播報一次
  await page.click('#f-amount'); await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('50000', { delay: 40 });
  await page.waitForFunction(() => document.querySelector('#r-status').textContent.includes('NT$50,000'));
  const liveTyped = await live();
  const v2 = await page.locator('#results .result .est strong').first().innerText().catch(() => '');
  ok(`${vp.name} 改金額後重新估算`, v1 && v2 && v1 !== v2, `${v1} → ${v2}`);
  ok(`${vp.name} 逐字輸入金額只播報一次摘要`, liveTyped.length === 1 && liveTyped[0] < 200, liveTyped.join(','));
  // 排行先列 5 張，其餘收起來；標題寫的張數要和裡面的一樣，點得開
  const five = () => page.evaluate(() => { const li = [...document.querySelectorAll('#results .results')[0].children]; const d = document.querySelector('#results details.more'); return { first: li.length, seen: li.every((x) => x.checkVisibility()), rest: d.querySelectorAll('.result').length, open: d.open, restSeen: [...d.querySelectorAll('.result')].filter((x) => x.checkVisibility()).length, label: d.querySelector('summary').textContent, h: Math.round(d.querySelector('summary').getBoundingClientRect().height) }; });
  const f0 = await five();
  await page.locator('#results details.more > summary').click();
  const f1 = await five();
  ok(`${vp.name} 首頁查詢：排行先列 5 張，「顯示其餘」寫的張數相符而且點得開`, f0.first === 5 && f0.seen && !f0.open && f0.restSeen === 0 && f0.rest > 0 && f0.label === `顯示其餘 ${f0.rest} 張` && f0.h >= 44 && f1.open && f1.restSeen === f1.rest && f1.rest === f0.rest, JSON.stringify([f0, f1]));
  // 「估算最高」只會有一個（展開其餘排行後也一樣）
  ok(`${vp.name} 估算最高只標一張`, (await page.locator('#results .results').first().locator('.pick').count()) === 1 && (await page.locator('#results details.more .pick').count()) === 0 && (await page.locator('#results details.more .result.top').count()) === 0);
  // 重畫後保留使用者展開的項目
  await page.locator('#results .result details.cond > summary').nth(2).click();
  await openMore(page);
  await page.check('#f-nocond'); await page.uncheck('#f-nocond');
  ok(`${vp.name} 重新估算後保留已展開的項目`, await page.evaluate(() => document.querySelector('#results details.more').open && document.querySelectorAll('#results .result details.cond')[2].open));
  // 展開「其餘」之後改金額：維持展開。只看自己的卡（不足 5 張，沒有東西可收）再取消，也不會自己收起來
  {
    const c3 = await newCtx({ viewport: { width: vp.width, height: vp.height }, locale: 'zh-TW' });
    const q = await c3.newPage();
    const ids = await page.evaluate(() => [...document.querySelectorAll('#results .result[data-owner]')].slice(0, 2).map((li) => li.dataset.owner));
    await q.addInitScript((v) => localStorage.setItem('luopan.owned', JSON.stringify(v)), ids);
    await q.goto(base + '/', { waitUntil: 'networkidle' });
    await q.fill('#f-q', '全聯'); await q.waitForSelector('#f-suggest [role="option"]'); await q.keyboard.press('Enter');
    await q.waitForSelector('#results details.more');
    const st = () => q.evaluate(() => { const d = document.querySelector('#results details.more'); return { more: d ? d.open : null, n: document.querySelectorAll('#results .result[data-owner]').length }; });
    const before = await st();
    await q.locator('#results details.more > summary').click();
    await q.fill('#f-amount', '777');
    await q.waitForFunction(() => document.querySelector('#r-status').textContent.includes('NT$777'));
    const amount = await st();
    await openMore(q);
    await q.check('#f-owned'); const mine = await st();
    await q.uncheck('#f-owned'); const back = await st();
    ok(`${vp.name} 展開其餘排行後改金額、只看自己的卡再取消：維持展開`, before.more === false && amount.more === true && mine.more === null && mine.n < before.n && back.more === true && back.n === before.n, JSON.stringify([before, amount, mine, back]));
    // 換查另一家店：展開是對上一家店做的，回到先列 5 張
    await q.fill('#f-q', '7-ELEVEN'); await q.waitForSelector('#f-suggest [role="option"]'); await q.keyboard.press('Enter');
    await q.waitForFunction(() => document.querySelector('#results h2').textContent.includes('7-ELEVEN'));
    const other = await q.evaluate(() => ({ open: document.querySelector('#results details.more')?.open ?? null, seen: document.querySelectorAll('#results .results')[0].children.length, rest: [...document.querySelectorAll('#results details.more .result')].filter((x) => x.checkVisibility()).length }));
    ok(`${vp.name} 展開其餘排行後換查另一家店：回到先列 5 張`, other.open === false && other.seen === 5 && other.rest === 0, JSON.stringify(other));
    await c3.close();
  }
  // 通路頁：資料晚到、使用者已經捲到第 6 張以後。第一次重畫不收起來、正在看的那一張不移動；用鍵盤走到裡面時焦點也留著
  for (const kb of [false, true]) {
    const c4 = await newCtx({ viewport: { width: vp.width, height: vp.height }, locale: 'zh-TW' });
    const q = await c4.newPage();
    let release;
    const held = new Promise((r) => { release = r; });
    await q.route('**/data/site-data.json*', async (r) => { await held; await r.continue(); });
    await q.goto(base + '/channels/pxmart/', { waitUntil: 'load' });
    await q.waitForTimeout(500);
    const id = await q.evaluate((kb) => {
      const li = document.querySelectorAll('#r-card-list .result')[8];
      scrollBy({ top: li.getBoundingClientRect().top - document.querySelector('.site-header').getBoundingClientRect().bottom, behavior: 'instant' });
      if (kb) li.querySelector('details.cond > summary').focus({ preventScroll: true });
      return li.dataset.owner;
    }, kb);
    const at = () => q.evaluate((id) => { const li = document.querySelector(`#r-card-list .result[data-owner="${id}"]`); return { top: Math.round(li.getBoundingClientRect().top), focus: document.activeElement === li.querySelector('details.cond > summary') }; }, id);
    const a = await at();
    release();
    await q.waitForSelector('#r-card-list details.more');
    await q.waitForTimeout(400);
    const b = await at();
    const open = await q.evaluate(() => document.querySelector('#r-card-list details.more').open);
    ok(`${vp.name} 通路頁資料晚到、正在看第 9 張${kb ? '（用鍵盤）' : ''}：重畫後維持展開、那一張不移動${kb ? '、焦點還在' : ''}`, open && Math.abs(b.top - a.top) <= 2 && b.focus === kb, JSON.stringify([a, b, open]));
    await c4.close();
  }
  await noOverflow('首頁結果'); await snap('home-results');
  // 下拉選單
  await page.selectOption('#f-channel', 'japan');
  await page.waitForTimeout(150);
  ok(`${vp.name} 下拉選通路`, (await page.locator('#results h2').first().innerText()).includes('日本'));
  // 新戶勾選不報錯
  await page.check('#f-new'); await page.waitForTimeout(100);
  // 搜尋依相關程度排序：輸入 line 按 Enter 應選到 LINE Pay，而不是別名含 LINE 的其他通路
  await page.fill('#f-q', 'line');
  await page.waitForSelector('#f-suggest [role="option"]');
  const sug1 = await page.locator('#f-suggest li[data-id]').first().innerText();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#results h2')?.textContent.includes('LINE Pay'), null, { timeout: 3000 }).catch(() => {});
  ok(`${vp.name} 搜尋 line 首選 LINE Pay`, sug1.includes('LINE Pay') && (await page.locator('#results h2').first().innerText()).includes('LINE Pay'), sug1.replace(/\n/g, ' '));
  // 上線的試算引擎：加碼上限不吃掉基本回饋、每筆固定加碼不隨金額放大、合計上限維持原算法
  const est = await page.evaluate(async () => {
    const E = await import(new URL('assets/engine.js', document.baseURI).href);
    const R = (o) => ({ rate: 3, baseRate: 1, cap: { type: 'reward', amount: 1000 }, ...o });
    return [
      E.estimate(R({ cap: { type: 'reward', scope: 'bonus', amount: 1000 } }), 40000),
      E.estimate(R({ cap: { type: 'reward', scope: 'total', amount: 1000 } }), 40000),
      E.estimate(R({ rate: 5, baseRate: 0.5, minSpend: 1000, cap: { type: 'reward', scope: 'bonus', amount: 45 } }), 3000),
    ].map((e) => `${e.value}${e.capped ? '*' : ''}`).join(' ');
  });
  ok(`${vp.name} 回饋上限分加碼與合計`, est === '1200 1066.67* 60*', est);

  // 通路頁：靜態結果在 JS 之前就有，並可互動
  await page.goto(base + '/channels/seven-eleven/', { waitUntil: 'networkidle' });
  ok(`${vp.name} 通路頁有排行`, (await page.locator('#r-card-list .result').count()) > 0);
  ok(`${vp.name} 通路頁載入時不播報`, (await live()).length === 0 && (await status()) === '');
  await page.fill('#f-amount', '300');
  await page.waitForFunction(() => document.querySelector('#r-note').textContent.includes('NT$300'), null, { timeout: 3000 }).catch(() => {});
  ok(`${vp.name} 通路頁說明更新`, (await page.locator('#r-note').innerText()).includes('NT$300'));
  ok(`${vp.name} 通路頁一行答案跟著金額更新`, (await page.locator('#r-answer').innerText()).includes('NT$300'), (await page.locator('#r-answer').innerText()).replace(/\s+/g, ' '));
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
  ok(`${vp.name} 卡片篩選沒有符合時有訊息`, await page.evaluate(() => { const s = document.querySelector('#filter-status'); return s.getAttribute('role') === 'status' && s.offsetHeight > 0 && s.textContent.includes('找不到符合「zzzz不存在」'); }));
  await page.fill('#card-filter', '國泰'); await page.waitForTimeout(100);
  ok(`${vp.name} 卡片篩選有符合時說明筆數`, /符合「國泰」的有 \d+ 項/.test(await page.locator('#filter-status').textContent()) && (await page.locator('.card:visible').count()) > 0);
  await page.fill('#card-filter', ''); await page.waitForTimeout(100);
  ok(`${vp.name} 清空篩選後訊息消失`, (await page.locator('#filter-status').textContent()) === '' && (await page.locator('.card:visible').count()) > 10);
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
  await page.waitForTimeout(200);
  const acctLoad = await live();
  ok(`${vp.name} 帳戶頁載入時不播報（第一次計算不重寫相同的說明）`, acctLoad.length === 0 && (await page.locator('#acct-note').getAttribute('role')) === 'status', acctLoad.join(','));
  const i1 = await page.locator('[data-cell="interest"]').first().innerText();
  await page.fill('#a-balance', '1000000');
  await page.waitForFunction(() => document.querySelector('#acct-note').textContent.includes('NT$1,000,000'), null, { timeout: 3000 }).catch(() => {});
  const i2 = await page.locator('[data-cell="interest"]').first().innerText();
  ok(`${vp.name} 帳戶利息試算`, i1 !== i2, `${i1.replace(/\n/g, ' ')} → ${i2.replace(/\n/g, ' ')}`);
  // 每一列的利息都要等於引擎逐月計算的結果；到期後沒有後續利率的帳戶要註明從哪一天起未計入
  const acct = await page.evaluate(async () => {
    const E = await import(new URL('../assets/engine.js', document.baseURI).href);
    const data = await (await fetch(new URL('../data/site-data.json', document.baseURI))).json();
    const today = E.todayTaipei();
    const rows = [...document.querySelectorAll('#acct-table tr[data-account]')];
    const bad = []; let gaps = 0; let prev = Infinity; let sorted = true;
    for (const tr of rows) {
      const res = E.accountInterest(data.accounts.find((a) => a.id === tr.dataset.account), 1000000, today);
      const cell = tr.querySelector('[data-cell="interest"]');
      const gap = cell.querySelector('.gap');
      if (res.interest > prev) sorted = false; prev = res.interest;
      if (res.uncoveredFrom) gaps++;
      const want = res.interest > 0 ? E.fmtMoney(res.interest) + '約 ' + E.fmtRate(res.effective) : '—';
      const over = cell.querySelector('.over');
      if (!!over !== !!(res.interest > 0 && res.uncoveredAbove) || (over && !over.textContent.includes(E.fmtMoney(res.uncoveredAbove)))) bad.push(`${tr.dataset.account}:${cell.textContent}≠超過 ${res.uncoveredAbove}`);
      if (!cell.textContent.startsWith(want) || !!gap !== !!(res.interest > 0 && res.uncoveredFrom) || (gap && !gap.textContent.includes(E.fmtDate(res.uncoveredFrom)))) bad.push(`${tr.dataset.account}:${cell.textContent}≠${want}/${res.uncoveredFrom}`);
    }
    return { n: rows.length, bad, gaps, sorted, note: document.querySelector('.calc-how')?.textContent || '' };
  });
  ok(`${vp.name} 帳戶利息逐月計算並標示未收錄期間`, acct.n > 0 && acct.bad.length === 0 && acct.sorted, `${acct.n} 個帳戶、${acct.gaps} 個有未收錄期間${acct.bad.length ? '；不符：' + acct.bad.join(' | ') : ''}`);
  ok(`${vp.name} 帳戶頁估算說明`, acct.note.includes('逐月') && acct.note.includes('不計息') && !acct.note.includes('到期後利率不變'), acct.note.replace(/\s+/g, ' ').slice(0, 40));
  await noOverflow('帳戶'); await snap('accounts');


  // 通路頁：比對層級的標籤依實際命中的 id、估算最高只標一張、支付區塊的標題跟著清單顯示或隱藏
  await page.evaluate(() => localStorage.removeItem('luopan.finder')); // 前面勾過的篩選條件不帶到後面的檢查
  for (const ch of ['netflix', 'cat-dining']) {
    await page.goto(base + `/channels/${ch}/`, { waitUntil: 'networkidle' });
    await page.locator('#r-card-list details.more > summary').click().catch(() => {});
    const lab = await page.evaluate(async (ch) => {
      const E = await import(new URL('../../assets/engine.js', document.baseURI).href);
      const data = await (await fetch(new URL('../../data/site-data.json', document.baseURI))).json();
      const index = E.buildIndex(data.channels);
      const target = index.get(ch);
      const want = (id) => (id === 'cat-general' ? '一般消費回饋' : id === ch && !target.isCategory ? '指名此通路' : index.get(id).name + '類別適用');
      const list = E.rank(data.cards, target, { today: E.todayTaipei(), amount: Number(document.querySelector('#f-amount').value) });
      const dom = [...document.querySelectorAll('#r-card-list .result')].map((li) => li.querySelector('.rate small').textContent);
      const bad = list.map((e, i) => (dom[i] === want(e.matchedId) ? null : `${e.owner.id}:${dom[i]}≠${want(e.matchedId)}`)).filter(Boolean);
      return { n: list.length, dom: dom.length, bad, kinds: [...new Set(dom)], picks: document.querySelectorAll('#r-card-list .pick').length };
    }, ch);
    ok(`${vp.name} ${ch} 的比對層級標籤依實際命中的通路或類別`, lab.n > 0 && lab.n === lab.dom && lab.bad.length === 0 && !lab.kinds.includes('同類別通路適用'), `${lab.kinds.join('、')}${lab.bad.length ? '｜不符：' + lab.bad.slice(0, 3).join(' ') : ''}`);
    ok(`${vp.name} ${ch} 估算最高只標一張`, lab.picks <= 1, `${lab.picks}`);
  }
  await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
  const payState = () => page.evaluate(async () => {
    const E = await import(new URL('../../assets/engine.js', document.baseURI).href);
    const data = await (await fetch(new URL('../../data/site-data.json', document.baseURI))).json();
    const n = E.rank(data.payments, E.buildIndex(data.channels).get('pxmart'), { today: E.todayTaipei(), amount: Number(document.querySelector('#f-amount').value), noCondition: document.querySelector('#f-nocond').checked }).length;
    const sec = document.querySelector('#r-pay');
    return { n, shown: !!sec.offsetParent, heading: !!sec.querySelector('h2'), items: sec.querySelectorAll('.result').length };
  });
  const pay1 = await payState();
  await page.check('#f-nocond'); await page.waitForTimeout(150);
  const pay2 = await payState();
  await page.uncheck('#f-nocond'); await page.waitForTimeout(150);
  ok(`${vp.name} 支付回饋的標題跟著清單顯示或隱藏`, [pay1, pay2].every((s) => s.heading && s.shown === (s.n > 0) && s.items === s.n), JSON.stringify([pay1, pay2]));
  // 金額欄：不合理的值不拿別的數字頂替，標示錯誤、維持原本的排行，也不寫進 localStorage
  await page.fill('#f-amount', '1500');
  await page.waitForFunction(() => document.querySelector('#r-note').textContent.includes('NT$1,500'));
  const amtBad = [];
  for (const v of ['0', '-5', '0.4', '99999999999999999999', '']) {
    await page.fill('#f-amount', v); await page.waitForTimeout(400);
    const st = await page.evaluate(() => ({ invalid: document.querySelector('#f-amount').getAttribute('aria-invalid'), err: !document.querySelector('#f-amount-err').hidden && document.querySelector('#f-amount-err').offsetHeight > 0, described: document.querySelector('#f-amount').getAttribute('aria-describedby'), note: document.querySelector('#r-note').textContent, saved: JSON.parse(localStorage.getItem('luopan.finder')).amount, said: document.querySelector('#r-status').textContent }));
    if (!(st.invalid === 'true' && st.err && st.described === 'f-amount-err' && st.note.includes('NT$1,500') && st.saved === 1500 && st.said.includes('請輸入 1 到'))) amtBad.push(`「${v}」${JSON.stringify(st).slice(0, 120)}`);
  }
  ok(`${vp.name} 金額填 0、負數、小數、天文數字或清空時標示錯誤且不改估算`, amtBad.length === 0, amtBad.join(' | '));
  await page.fill('#f-amount', '2000');
  await page.waitForFunction(() => document.querySelector('#r-note').textContent.includes('NT$2,000'), null, { timeout: 3000 }).catch(() => {});
  ok(`${vp.name} 金額改回合理值後恢復估算`, await page.evaluate(() => !document.querySelector('#f-amount').hasAttribute('aria-invalid') && document.querySelector('#f-amount-err').hidden && document.querySelector('#r-note').textContent.includes('NT$2,000') && JSON.parse(localStorage.getItem('luopan.finder')).amount === 2000));
  // 金額欄不合理時勾選篩選條件：仍然重畫（用最後一次合理的金額），錯誤訊息留著，不合理的值不寫進 localStorage
  await page.fill('#f-amount', ''); await page.waitForTimeout(400);
  const condBefore = await page.locator('#r-card-list .chip', { hasText: '需達成條件' }).count();
  await page.check('#f-nocond'); await page.waitForTimeout(200);
  const badCh = await page.evaluate(() => ({ cond: [...document.querySelectorAll('#r-card-list .chip')].filter((c) => c.textContent === '需達成條件').length, err: !document.querySelector('#f-amount-err').hidden, invalid: document.querySelector('#f-amount').getAttribute('aria-invalid'), note: document.querySelector('#r-note').textContent.slice(0, 16), saved: JSON.parse(localStorage.getItem('luopan.finder')), said: document.querySelector('#r-status').textContent }));
  ok(`${vp.name} 金額清空後勾選篩選條件仍會重畫，並註明實際用來估算的金額`, condBefore > 0 && badCh.cond === 0 && badCh.err && badCh.invalid === 'true' && badCh.note.includes('NT$2,000') && badCh.saved.amount === 2000 && badCh.saved.noCondition === true && badCh.said.includes('請輸入 1 到') && badCh.said.includes('目前仍以 NT$2,000 估算'), JSON.stringify({ condBefore, ...badCh }).slice(0, 260));
  await page.uncheck('#f-nocond');
  await page.fill('#f-amount', '1000'); await page.waitForTimeout(400);
  // 首頁：金額欄不合理時換通路，結果區要跟著換成新通路，而且不捲走錯誤訊息
  await page.evaluate(() => localStorage.removeItem('luopan.finder'));
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await openMore(page);
  await page.fill('#f-amount', ''); await page.waitForTimeout(400);
  await page.selectOption('#f-channel', 'pxmart'); await page.waitForTimeout(900);
  const bad1 = await page.evaluate(() => { const e = document.querySelector('#f-amount-err').getBoundingClientRect(); return { h2: document.querySelector('#results h2')?.textContent || '', note: [...document.querySelectorAll('#results .muted')].filter((x) => x.checkVisibility()).map((x) => x.textContent.slice(0, 16)).find((t) => t.includes('NT$')) || '', errIn: !document.querySelector('#f-amount-err').hidden && e.top >= 0 && e.bottom <= innerHeight, scrollY: Math.round(scrollY) }; });
  ok(`${vp.name} 金額清空後選通路：結果區是新通路（以預設金額估算），錯誤訊息留在畫面上`, bad1.h2.includes('全聯') && bad1.note.includes('NT$1,000') && bad1.errIn, JSON.stringify(bad1));
  await page.fill('#f-q', 'line'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#results h2')?.textContent.includes('LINE Pay'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(900);
  const bad2 = await page.evaluate(() => { const e = document.querySelector('#f-amount-err').getBoundingClientRect(); return { h2: document.querySelector('#results h2')?.textContent || '', sel: document.querySelector('#f-channel').value, errIn: e.top >= 0 && e.bottom <= innerHeight, focus: document.activeElement.id, said: document.querySelector('#r-status').textContent }; });
  ok(`${vp.name} 金額不合理時從搜尋框選通路：結果與清單一致，焦點移到金額欄、不捲到結果區`, bad2.h2.includes('LINE Pay') && bad2.sel === 'linepay' && bad2.errIn && bad2.focus === 'f-amount' && bad2.said.includes('請輸入 1 到') && bad2.said.includes('LINE Pay'), JSON.stringify(bad2).slice(0, 240));
  const nBefore = await page.locator('#results .result').count();
  await page.check('#f-nocond'); await page.waitForTimeout(200);
  const nAfter = await page.locator('#results .result .chip', { hasText: '需達成條件' }).count();
  ok(`${vp.name} 首頁金額不合理時勾選篩選條件仍會重畫`, nBefore > 0 && nAfter === 0, `${nBefore} 筆，需達成條件 ${nAfter}`);
  await page.fill('#f-amount', '0'); await page.waitForTimeout(400);
  ok(`${vp.name} 金額欄自己改成不合理的值時維持原本的排行`, (await page.locator('#results h2').first().innerText()).includes('LINE Pay') && (await status()).startsWith('請輸入 1 到') && !(await status()).includes('LINE Pay'));
  await page.evaluate(() => localStorage.removeItem('luopan.finder'));
  // 首頁搜尋類別名稱：相關程度相同時，查得到回饋的通路排前面，按 Enter 不會落在沒有資料的通路
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await openMore(page);
  for (const kw of ['繳稅', '稅']) {
    await page.fill('#f-q', kw); await page.waitForSelector('#f-suggest [role="option"]');
    const first = await page.locator('#f-suggest li').first().getAttribute('data-id');
    await page.keyboard.press('Enter'); await page.waitForTimeout(300);
    const got = { first, sel: await page.inputValue('#f-channel'), n: await page.locator('#results .result').count(), empty: await page.locator('#results .empty').count() };
    ok(`${vp.name} 搜尋「${kw}」按 Enter 選到有回饋資料的通路`, got.sel === first && got.n > 0 && got.empty === 0, JSON.stringify(got));
  }
  // 黏頂頁首不蓋住錨點目標
  await page.goto(base + '/about/#disclaimer', { waitUntil: 'networkidle' }); await page.waitForTimeout(900);
  const anchor = await page.evaluate(() => ({ top: Math.round(document.querySelector('#disclaimer').getBoundingClientRect().top), hb: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom) }));
  ok(`${vp.name} 錨點標題不被黏頂頁首蓋住`, anchor.top >= anchor.hb && anchor.top < 300, JSON.stringify(anchor));
  if (mobile) {
    // 手機：答案在第一屏、結果卡與帳戶列收合後可掃讀，條件、上限、到期日與官方來源都還在。
    // 有店家活動的品牌頁先列活動，第一屏給的是兩顆頁內連結；其餘通路頁第一屏就是一行答案
    await page.goto(base + '/channels/momo/', { waitUntil: 'networkidle' });
    const plainAns = await page.evaluate(() => ({ text: document.querySelector('#r-answer').textContent.replace(/\s+/g, ' ').trim(), bottom: Math.round(document.querySelector('#r-answer').getBoundingClientRect().bottom + scrollY), finderTop: Math.round(document.querySelector('#finder').getBoundingClientRect().top + scrollY) }));
    ok('mobile 通路頁第一屏就有一行答案（在查詢器之前）', plainAns.text.includes('估算最高') && plainAns.text.includes('約回饋 NT$') && plainAns.bottom < vp.height && plainAns.bottom <= plainAns.finderTop, `${plainAns.text}｜底 ${plainAns.bottom}px`);
    await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
    const m = await page.evaluate(() => {
      const box = (e) => e.getBoundingClientRect();
      const ans = document.querySelector('#r-answer');
      // 先列 5 張，其餘收在「顯示其餘」裡：量的時候先展開，每一張都看，量完收回去
      const more = document.querySelector('#r-card-list > details.more');
      const lead = document.querySelectorAll('#r-card-list > .results > .result').length, wasOpen = more.open;
      more.open = true;
      const cards = [...document.querySelectorAll('#r-card-list .result')];
      const out = {
        lead, wasOpen,
        answer: ans.textContent.replace(/\s+/g, ' ').trim(), answerBottom: Math.round(box(ans).bottom + scrollY), finderTop: Math.round(box(document.querySelector('#finder')).top + scrollY),
        n: cards.length, tallest: Math.max(...cards.map((c) => Math.round(box(c).height))),
        key: cards.every((c) => { const k = c.querySelector('.key'); return k && k.offsetHeight > 0 && k.children.length >= 2 && k.textContent.trim().length > 8; }),
        badge: cards.every((c) => c.querySelector('.title [data-validity]')?.offsetHeight > 0),
        folded: cards.every((c) => { const d = c.querySelector('details.cond'); return d && !d.open && d.querySelector('.src a[href^="https://"]') && d.querySelector('summary').offsetHeight >= 44; }),
        toggles: [...document.querySelectorAll('.site-header a, .site-header button')].filter((e) => e.getClientRects().length).map((e) => { const b = box(e); return Math.round(Math.min(b.width, b.height)); }),
        header: { h: box(document.querySelector('.site-header')).height, names: [...document.querySelectorAll('#site-nav > a, .nav-toggle')].filter((e) => e.getClientRects().length).map((e) => e.innerText.replace(/\s/g, '')), tops: new Set([...document.querySelectorAll('.brand, #site-nav > a, .nav-toggle')].filter((e) => e.getClientRects().length).map((e) => Math.round(box(e).top + box(e).height / 2))).size },
      };
      more.open = false;
      return out;
    });
    const brand = await page.evaluate(() => { const nav = document.querySelector('.p-jump'); return nav ? { bottom: Math.round(nav.getBoundingClientRect().bottom), links: [...nav.querySelectorAll('a')].map((a) => ({ to: a.getAttribute('href'), h: a.getBoundingClientRect().height, there: !!document.querySelector(a.getAttribute('href')) })) } : null; });
    ok('mobile 有店家活動的品牌頁：第一屏有「店家活動」與「刷哪張卡」兩個頁內連結；一行答案在查詢器之前', (brand ? brand.bottom < vp.height && brand.links.map((l) => l.to).join() === '#promos,#r-cards' && brand.links.every((l) => l.there && l.h >= 44) : m.answerBottom < vp.height) && m.answer.includes('估算最高') && m.answer.includes('約回饋 NT$') && m.answerBottom <= m.finderTop, `${JSON.stringify(brand)}｜${m.answer}｜底 ${m.answerBottom}px`);
    ok('mobile 通路頁排行先列 5 張，其餘收著；每一張結果卡收合後都不超過半屏多', m.lead === 5 && !m.wasOpen && m.n > 12 && m.tallest <= 520, `先列 ${m.lead} 張、共 ${m.n} 張、最高 ${m.tallest}px`);
    ok('mobile 結果卡摺疊外看得到上限、到期日與有效標示', m.key && m.badge);
    ok('mobile 結果卡的條件與官方來源收在 details 內、沒有刪掉', m.folded);
    ok('mobile 頁首看得見的每個連結與按鈕至少 44px 見方', m.toggles.length >= 4 && m.toggles.every((x) => x >= 44), m.toggles.join(','));
    ok('mobile 主要入口不必按選單就看得到，和標誌同一列、頁首不超過 64px', m.header.h <= 64 && m.header.tops === 1 && m.header.names.at(-1) === '更多' && m.header.names.some((t) => t.startsWith('刷')) && (!brand || m.header.names[0] === '店家活動'), JSON.stringify(m.header));
    await page.locator('#r-card-list .result details.cond > summary').first().click();
    ok('mobile 展開後看得到官方來源連結', await page.locator('#r-card-list .result').first().locator('.src a[href^="https://"]').isVisible());
    await page.click('#r-answer a');
    await page.waitForTimeout(900);
    const jumped = await page.evaluate(() => ({ top: Math.round(document.querySelector('#r-cards').getBoundingClientRect().top), hb: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom) }));
    ok('mobile 「看排行與條件」捲到排行標題', jumped.top >= jumped.hb && jumped.top < 200, JSON.stringify(jumped));
    await page.goto(base + '/accounts/', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('[data-cell="interest"]')?.textContent.includes('NT$'));
    const a = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#acct-table tr[data-account]')];
      return {
        n: rows.length, tallest: Math.max(...rows.map((r) => Math.round(r.getBoundingClientRect().height))), page: document.documentElement.scrollHeight,
        sum: rows.every((r) => { const s = r.querySelector('[data-cell="rate"] .cond-sum'); return s && s.offsetHeight > 0 && /以內|以上|不限金額|–/.test(s.textContent) && /止|申請|未載明/.test(s.textContent); }),
        folded: rows.every((r) => { const d = r.querySelector('details.tiers-wrap'); return d && !d.open && d.querySelectorAll('.tiers li').length > 0 && d.querySelectorAll('.tiers li').length === d.querySelectorAll('.tiers .src a[href^="https://"]').length; }),
        firstRowTop: Math.round(rows[0].getBoundingClientRect().top + scrollY),
      };
    });
    ok('mobile 帳戶列收合後可掃讀', a.n > 0 && a.tallest <= 420 && a.page < 9000 && a.firstRowTop < 844 * 1.5, `最高 ${a.tallest}px、整頁 ${a.page}px、第一列在 ${a.firstRowTop}px`);
    ok('mobile 帳戶列直接看得到最高利率的適用金額、對象與期限', a.sum);
    ok('mobile 帳戶的級距、條件與官方來源收在 details 內、沒有刪掉', a.folded);
    await page.click('#tiers-toggle');
    ok('mobile 可一次展開全部級距', await page.evaluate(() => [...document.querySelectorAll('details.tiers-wrap')].every((d) => d.open) && document.querySelector('#tiers-toggle').textContent.startsWith('收合')));
    await page.click('#tiers-toggle');
    ok('mobile 可一次收合全部級距', await page.evaluate(() => [...document.querySelectorAll('details.tiers-wrap')].every((d) => !d.open) && document.querySelector('#tiers-toggle').textContent.startsWith('展開')));
    // 鍵盤焦點不被黏頂頁首完全蓋住
    await page.goto(base + '/channels/', { waitUntil: 'networkidle' });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(700);
    let hiddenFocus = 0;
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Shift+Tab'); await page.waitForTimeout(450);
      hiddenFocus += await page.evaluate(() => { const h = document.querySelector('.site-header'); const el = document.activeElement; return !h.contains(el) && el.getBoundingClientRect().top < h.getBoundingClientRect().bottom ? 1 : 0; });
    }
    ok('mobile 鍵盤焦點不被黏頂頁首蓋住', hiddenFocus === 0, `${hiddenFocus} 個`);
  }

  for (const p of ['payments/', 'guides/', 'invest/', 'deadlines/', 'about/', 'channels/']) {
    const r = await page.goto(base + '/' + p, { waitUntil: 'networkidle' });
    ok(`${vp.name} ${p} 可開啟`, r.status() === 200 && (await page.locator('h1').count()) === 1);
    await noOverflow(p); await snap(p.replace('/', ''));
  }
  // 深色模式：手機的切換鈕收在「更多」裡
  const flipTheme = async () => {
    if (vp.name !== 'mobile') return page.click('.theme-toggle');
    await page.click('.nav-toggle');
    await page.click('.nav-theme');
    await page.keyboard.press('Escape');
  };
  await flipTheme();
  ok(`${vp.name} 深淺色切換`, !!(await page.evaluate(() => document.documentElement.dataset.theme)));
  await snap('dark');
  await page.fill('#chan-filter', 'zzzz不存在'); await page.waitForTimeout(100);
  ok(`${vp.name} 通路篩選沒有符合時有訊息`, (await page.locator('[data-filter-group]:visible').count()) === 0 && (await page.locator('#filter-status').textContent()).includes('找不到符合'));
  const byCat = {};
  for (const kw of ['繳稅', '水電瓦斯', '水電', '保費', '超商']) { await page.fill('#chan-filter', kw); await page.waitForTimeout(80); byCat[kw] = await page.locator('[data-filter-item]:visible').count(); }
  ok(`${vp.name} 通路篩選輸入類別名稱（含沒有「整個類別」磁磚的類別）找得到通路`, Object.values(byCat).every((n) => n > 0), JSON.stringify(byCat));
  await page.fill('#chan-filter', '');
  if (vp.name === 'mobile') {
    await page.click('.nav-toggle');
    const menu = () => page.evaluate(() => ({ open: document.querySelector('#nav-more').getClientRects().length > 0, expanded: document.querySelector('.nav-toggle').getAttribute('aria-expanded'), links: [...document.querySelectorAll('#nav-more a')].filter((a) => a.getClientRects().length).length, small: [...document.querySelectorAll('#nav-more a, #nav-more button')].filter((e) => { const r = e.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).length, groups: [...document.querySelectorAll('#nav-more [role="group"]')].map((g) => document.getElementById(g.getAttribute('aria-labelledby')).textContent), focus: document.activeElement.className, h: document.querySelector('.site-header').getBoundingClientRect().height }));
    const opened = await menu();
    ok('mobile 選單可展開：三組各有小標題、九個連結都在、每項至少 44px，頁首不變高', opened.open && opened.expanded === 'true' && opened.links === 9 && opened.small === 0 && opened.groups.join() === '卡片與帳戶,學怎麼省,本站' && opened.h <= 64, JSON.stringify(opened));
    await page.keyboard.press('Escape');
    const closed = await menu();
    ok('mobile 選單可用 Esc 收合，焦點回到選單鈕', !closed.open && closed.expanded === 'false' && closed.focus === 'nav-toggle', JSON.stringify(closed));
    await page.click('.nav-toggle');
    await page.mouse.click(195, 800);
    ok('mobile 選單開著時點頁首以外的地方會收合', !(await menu()).open);
    // 「附近」：從別頁點過去是「附近」頁，標出目前位置；舊連結 /#nearby 停在首頁的入口（活動清單晚到、上方變高時也要停好），不被頁首蓋住
    if (await page.locator('body[data-geo="1"]').count()) {
      await page.click('#site-nav > a[href$="nearby/"]');
      await page.waitForURL(/\/nearby\/$/);
      const there = await page.evaluate(() => ({ cur: [...document.querySelectorAll('#site-nav [aria-current="page"]')].map((a) => a.textContent).join(), btn: Math.round(document.querySelector('#n-locate').getBoundingClientRect().top), h1: document.querySelector('main h1').textContent, y: scrollY }));
      ok('mobile 主選單的「附近」到「附近」頁，標出目前位置，定位鈕在第一屏（600px 以內）', there.cur === '附近' && there.h1.startsWith('附近的') && there.y === 0 && there.btn <= 600, JSON.stringify(there));
      await page.goto(base + '/channels/', { waitUntil: 'networkidle' });
      await page.goto(base + '/#nearby', { waitUntil: 'load' });
      await page.waitForTimeout(2500);
      const near = await page.evaluate(() => ({ top: Math.round(document.querySelector('#nearby').getBoundingClientRect().top), bar: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom) }));
      ok('mobile 舊連結 /#nearby 停在首頁的「附近」入口，沒有被頁首蓋住', near.top >= near.bar && near.top <= near.bar + 40, JSON.stringify(near));
      await page.goto(base + '/channels/', { waitUntil: 'networkidle' });
    }
  }
  // 深色模式下的輸入框邊框
  const cur = await page.evaluate(() => document.documentElement.dataset.theme);
  if (cur !== 'dark') await flipTheme();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const lookDark = await fieldLook();
  ok(`${vp.name} 深色模式輸入框邊框對比 ≥ 3、提示文字對比 ≥ 4.5`, lookDark.border >= 3 && lookDark.placeholder >= 4.5, JSON.stringify(lookDark));
  ok(`${vp.name} 無 JS 錯誤`, errs.length === 0, errs.slice(0, 3).join(' | '));
  await ctx.close();
}
// 內容安全政策（meta）：平常瀏覽沒有任何違規；被塞進頁面的行內指令、事件屬性、javascript: 連結都不會執行
{
  const ctx = await newCtx({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
  const seen = [];
  for (const path of ['/', '/channels/pxmart/', '/cards/', '/accounts/', '/about/']) {
    await page.goto(base + path, { waitUntil: 'networkidle' });
    if (path === '/channels/pxmart/') { await page.fill('#f-amount', '3000'); await page.click('.theme-toggle'); await page.click('.theme-toggle'); await page.waitForTimeout(400); }
    seen.push(...(await page.evaluate(() => window.__csp)));
  }
  const policy = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '');
  ok('CSP：每頁帶 meta 政策，不含 unsafe-inline', policy.includes("script-src 'self'") && policy.includes("style-src 'self'") && !policy.includes('unsafe-inline'), policy);
  ok('CSP：正常瀏覽沒有違規', seen.length === 0, seen.slice(0, 3).join(' | '));
  const blocked = await page.evaluate(async () => {
    const s = document.createElement('script'); s.textContent = 'window.__x1 = 1'; document.head.append(s);
    const d = document.createElement('div'); d.innerHTML = '<img src="data:image/gif;base64,AAAA" onerror="window.__x2 = 1"><a id="x3" href="javascript:window.__x3=1">x</a>'; document.body.append(d);
    await new Promise((r) => setTimeout(r, 300));
    document.getElementById('x3').click();
    await new Promise((r) => setTimeout(r, 200));
    return { inline: !window.__x1, handler: !window.__x2, jsUrl: !window.__x3, reports: window.__csp.length };
  });
  ok('CSP：行內指令、事件屬性、javascript: 連結都被擋下', blocked.inline && blocked.handler && blocked.jsUrl && blocked.reports >= 3, JSON.stringify(blocked));
  // 瀏覽器分頁列的顏色跟著站內的深淺色切換
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const themeColor = () => page.evaluate(() => ({ theme: document.documentElement.dataset.theme || 'auto', metas: [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content), surface: (() => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(); return c.fillStyle; })() }));
  await page.click('.theme-toggle');
  const t1 = await themeColor();
  await page.click('.theme-toggle');
  const t2 = await themeColor();
  ok('theme-color 跟著深淺色切換', t1.theme !== t2.theme && t1.metas.every((m) => m === t1.surface) && t2.metas.every((m) => m === t2.surface) && t1.surface !== t2.surface, JSON.stringify([t1, t2]));
  await page.reload({ waitUntil: 'networkidle' });
  const t3 = await themeColor();
  ok('重新整理後 theme-color 仍和選的主題一致', t3.theme === t2.theme && t3.metas.every((m) => m === t3.surface), JSON.stringify(t3));
  await ctx.close();
}
// 沒有整類適用回饋的類別：搜尋直接給底下的通路，不出現「整個類別」選項，也沒有空的類別頁
{
  const ctx = await newCtx({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  const data = await (await page.request.get(base + '/data/site-data.json')).json();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await openMore(page);
  const opts = await page.$$eval('#f-channel option', (els) => els.map((e) => e.value));
  ok('空類別不列在通路清單', data.emptyCats.length > 0 && data.emptyCats.every((id) => !opts.includes(id)), data.emptyCats.join('、'));
  const one = data.noPage[0];
  const cat = data.channels.categories.find((c) => c.id === one);
  const kid = data.channels.channels.find((c) => c.category === one);
  await page.fill('#f-q', cat.name);
  await page.waitForSelector('#f-suggest [role="option"]');
  const sug = await page.$$eval('#f-suggest [role="option"]', (els) => els.map((e) => e.dataset.id));
  ok('搜尋空類別的名稱：建議的是底下的通路', sug.includes(kid.id) && !sug.includes(one), `${cat.name} → ${sug.join('、')}`);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#results .result, #results .empty', { timeout: 3000 }).catch(() => {});
  ok('按 Enter 選到該通路而不是空的類別', (await page.locator('#f-channel').inputValue()) === kid.id, await page.locator('#f-channel').inputValue());
  ok('只有一個通路的空類別沒有類別頁', (await page.request.get(`${base}/channels/${one}/`)).status() === 404 && (await page.request.get(`${base}/channels/${kid.id}/`)).status() === 200);
  await page.goto(`${base}/channels/${kid.id}/`, { waitUntil: 'networkidle' });
  const sel = await page.evaluate(() => ({ n: document.querySelectorAll('#f-channel option').length, v: document.querySelector('#f-channel').value, links: [...document.querySelectorAll('.crumbs a')].map((a) => a.getAttribute('href')) }));
  ok('通路頁的下拉選單由瀏覽器補齊，並停在目前的通路', sel.n === opts.filter(Boolean).length && sel.v === kid.id && !sel.links.some((h) => h.includes(one)), JSON.stringify(sel));
  await page.selectOption('#f-channel', 'pxmart');
  await page.waitForURL('**/channels/pxmart/**');
  ok('從補齊的選單可切換到其他通路', (await page.locator('h1').innerText()).includes('全聯'));
  // 支付排行的連結直接帶到該支付工具
  await page.waitForSelector('#r-pay-list a[href*="payments/#"]');
  await page.click('#r-pay-list a[href*="payments/#"]');
  await page.waitForURL('**/payments/**');
  const tgt = await page.evaluate(() => ({ id: location.hash.slice(1), found: !!document.getElementById(location.hash.slice(1)) }));
  ok('支付排行的連結帶到行動支付頁的該項目', tgt.id.length > 0 && tgt.found, JSON.stringify(tgt));
  const hub = data.emptyCats.find((id) => !data.noPage.includes(id));
  if (hub) {
    await page.goto(`${base}/channels/${hub}/`, { waitUntil: 'networkidle' });
    const h = await page.evaluate(() => ({ robots: document.querySelector('meta[name="robots"]')?.content, finder: !!document.querySelector('#finder'), kids: document.querySelectorAll('main .tile, main .tiles a').length, text: document.querySelector('main').innerText }));
    ok('有多個通路的空類別：導覽頁列出底下通路、不畫空排行、不給搜尋引擎收錄', h.robots === 'noindex' && !h.finder && h.kids >= 2 && h.text.includes('沒有收錄整個') && !h.text.includes('沒有查到適用此通路'), JSON.stringify({ ...h, text: h.text.length }));
  }
  await ctx.close();
}
// 換期日（頁面是舊的、系統時間已到新的一期）：各頁依當天日期改標、收起已到期的項目並提醒
{
  const ctx = await newCtx({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  const data = await (await page.request.get(base + '/data/site-data.json')).json();
  const day = '2027-01-02';
  const alive = (r) => (!r.validFrom || r.validFrom <= day) && (!r.validUntil || r.validUntil >= day);
  const pending = data.cards.filter((c) => !c.rewards.some(alive)).length;
  await page.clock.install({ time: new Date(`${day}T04:00:00Z`) });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const home = await page.evaluate(() => ({ note: document.querySelector('#pending-note')?.hidden === false ? document.querySelector('#pending-note').textContent : '', stale: !!document.querySelector('#stale-note'), rows: [...document.querySelectorAll('[data-live-group] [data-live-row]')].filter((r) => !r.hidden && r.querySelector('.badge.expired')).length, ending: document.querySelectorAll('.badge.ending').length }));
  ok('換期日：首頁提醒有幾張卡的新一期權益還在查核', pending > 0 && home.note.includes(`本站收錄的 ${data.cards.length} 張卡中，有 ${pending} 張的優惠已經到期`) && home.stale, home.note.slice(0, 60));
  ok('換期日：首頁的到期清單不留已到期的項目', home.rows === 0, JSON.stringify(home));
  await page.goto(base + '/channels/cat-general/', { waitUntil: 'networkidle' });
  const ch = await page.evaluate(() => ({ note: document.querySelector('#pending-note')?.hidden === false, before: !!(document.querySelector('#pending-note').compareDocumentPosition(document.querySelector('#r-answer')) & Node.DOCUMENT_POSITION_FOLLOWING), expired: document.querySelectorAll('#r-card-list .result .badge.expired').length, scope: document.querySelector('#r-note').textContent }));
  ok('換期日：通路頁在答案之前提醒，排行不含已到期的回饋', ch.note && ch.before && ch.expired === 0 && /只比較本站收錄的 \d+ 張卡，其中 \d+ 張在這裡有回饋資料/.test(ch.scope), JSON.stringify(ch));
  await page.goto(base + '/cards/', { waitUntil: 'networkidle' });
  // 列表依當天日期重選最高回饋、重算筆數；全數到期的改寫「新一期權益查核中」（頁面是舊的也一樣）
  const list = await page.evaluate(() => [...document.querySelectorAll('.card')].map((li) => { const lines = [...li.querySelectorAll('p.muted')].filter((p) => p.offsetParent !== null); return { id: li.querySelector('[data-own]').dataset.own, lines: lines.length, text: lines.map((p) => p.textContent).join('') , expired: lines.some((p) => p.querySelector('.badge.expired')) }; }));
  const badList = data.cards.filter((c) => {
    const x = list.find((l) => l.id === c.id);
    const n = c.rewards.filter((r) => !r.validUntil || r.validUntil >= day).length;
    const pool = c.rewards.filter((r) => alive(r) && r.audience !== 'new').sort((a, b) => b.rate - a.rate);
    const best = pool.find((r) => r.source?.confidence !== 'low') || pool[0];
    return !x || x.lines !== 1 || x.expired || (n ? !x.text.includes(`${n} 筆回饋規則`) || (best && !x.text.includes(`收錄的回饋中最高 ${best.rate}%`)) : !x.text.includes('新一期權益查核中'));
  }).map((c) => c.id);
  ok('換期日：信用卡列表依當天日期重選最高回饋與筆數，全數到期的寫「新一期權益查核中」', list.length === data.cards.length && !badList.length, badList.join('、'));
  // 帳戶：優利都到期、只剩沒有期限的牌告級距時，外層要寫明；其他帳戶不寫
  await page.goto(base + '/accounts/', { waitUntil: 'networkidle' });
  const ended = data.accounts.filter((a) => { const left = a.tiers.filter((t) => !t.validUntil || t.validUntil >= day); return left.every((t) => !t.validUntil && t.audience === 'all') && (left.length < a.tiers.length || a.expired); }).map((a) => a.id).sort();
  const marked = await page.evaluate(() => [...document.querySelectorAll('#acct-table tr[data-account]')].filter((r) => /優利已於 .+ 到期，本站尚未收錄新一期/.test(r.querySelector('[data-cell="rate"]').textContent)).map((r) => r.dataset.account).sort());
  ok('換期日：帳戶列表寫明優利已到期、本站尚未收錄新一期', JSON.stringify(marked) === JSON.stringify(ended), `${marked.join(',')}／應為 ${ended.join(',')}`);
  const wantCounts = Object.fromEntries(data.accounts.map((a) => [a.id, String(a.tiers.filter((t) => !t.validUntil || t.validUntil >= day).length)]));
  const counts = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#acct-table tr[data-account]')].map((r) => [r.dataset.account, r.querySelector('.tiers-wrap [data-live-count]').textContent])));
  ok('換期日：帳戶的級距筆數不含已到期的', Object.entries(wantCounts).every(([id, n]) => counts[id] === n), JSON.stringify(counts));
  const gone = data.cards.find((c) => c.rewards.length && !c.rewards.some(alive));
  await page.goto(`${base}/cards/${gone.id}/`, { waitUntil: 'networkidle' });
  const card = await page.evaluate(() => { const g = document.querySelector('[data-live-group="count"]'); return { count: g?.querySelector('[data-live-count]')?.textContent, h2: g?.querySelector('h2')?.textContent }; });
  ok('換期日：卡片頁「現行回饋」的筆數依當天日期重算', card.count === '0' && /0 筆/.test(card.h2), JSON.stringify(card));
  const top = await page.evaluate(() => { const vis = [...document.querySelectorAll('main > .stale[role="status"]')].filter((e) => e.offsetParent !== null && e.id !== 'stale-note'); const lead = document.querySelector('.lead'); return { n: vis.length, before: !!vis[0] && !!(vis[0].compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING), text: vis[0]?.textContent || '', lead: lead.innerText }; });
  ok('換期日：全數到期的卡片頁，到期提醒在摘要之前，摘要標明是哪一天以前的內容', top.n === 1 && top.before && top.text.includes('到期，新一期權益還在查核') && /以前的內容：/.test(top.lead), JSON.stringify(top));
  // 沒有新一期可移入、但有部分回饋到期的卡：過期的排在後面，並有一句說明
  const some = data.cards.find((c) => c.rewards.some(alive) && c.rewards.some((r) => r.validUntil && r.validUntil < day) && !c.rewards.some((r) => r.validFrom && r.validFrom > data.builtAt));
  if (some) {
    await page.goto(`${base}/cards/${some.id}/`, { waitUntil: 'networkidle' });
    const sm = await page.evaluate(() => ({ order: [...document.querySelectorAll('#live-rewards > li')].map((li) => (li.classList.contains('is-expired') ? 'x' : 'o')).join(''), note: document.querySelector('[data-live-some]').offsetParent !== null }));
    ok('換期日：沒有新一期可移入的卡片頁，過期的回饋排在現行的後面並有說明', /^o+x+$/.test(sm.order) && sm.note, `${some.id} ${JSON.stringify(sm)}`);
  }
  // 建置時列在「已公告、尚未生效」、到了這一天已經生效的回饋：算進現行回饋並移到現行清單，不留在「尚未生效」底下標「有效」
  const startsBy = (r) => r.validFrom && r.validFrom > data.builtAt && r.validFrom <= day && (!r.validUntil || r.validUntil >= day);
  const rolled = data.cards.find((c) => c.rewards.some(startsBy) && c.rewards.some((r) => (!r.validFrom || r.validFrom <= data.builtAt) && r.validUntil && r.validUntil < day));
  if (rolled) {
    await page.goto(`${base}/cards/${rolled.id}/`, { waitUntil: 'networkidle' });
    const want = rolled.rewards.filter(alive).length;
    const rc = await page.evaluate(() => {
      const vis = (e) => !!e && e.offsetParent !== null;
      const g = document.querySelector('[data-live-group="count"]'), up = document.querySelector('[data-live-group="upcoming"]');
      const badges = [...document.querySelectorAll('#live-rewards > li')].map((li) => li.querySelector('[data-validity]').className.replace('badge', '').trim());
      return { h2: g.querySelector('h2').textContent, live: badges.filter((b) => b === 'active' || b === 'ending').length, order: badges.join(',').replace(/ending/g, 'active'), upVisible: vis(up), upLive: up ? [...up.querySelectorAll('[data-validity]')].filter((b) => vis(b) && !b.classList.contains('upcoming')).length : 0, gone: vis(g.querySelector('[data-live-gone]')), moved: vis(g.querySelector('[data-live-moved]')), zeroWithLive: /（0 筆）/.test(g.querySelector('h2').textContent) && document.querySelectorAll('main .badge.active, main .badge.ending').length > 0 };
    });
    ok('換期日：卡片頁把已經生效的回饋算進「現行回饋」，不會同時寫 0 筆又列出「有效」', want > 0 && rc.h2 === `現行回饋（${want} 筆）` && rc.live === want && !rc.zeroWithLive && !rc.gone && rc.moved && rc.upLive === 0 && !/expired,active/.test(rc.order), `${rolled.id} ${JSON.stringify(rc)}`);
    const upLeft = rolled.rewards.filter((r) => r.validFrom && r.validFrom > day).length;
    ok('換期日：卡片頁的「已公告、尚未生效」只留還沒生效的，沒有就整段收起', rc.upVisible === (upLeft > 0), `剩 ${upLeft} 筆，顯示 ${rc.upVisible}`);
  } else ok('換期日：卡片頁把已經生效的回饋算進「現行回饋」（目前的資料沒有跨期的卡，略過）', true);
  const chanSoon = await page.request.get(base + '/channels/momo/').then((r) => r.text()).then((h) => h.includes('已公告、尚未生效'));
  if (chanSoon) {
    await page.goto(base + '/channels/momo/', { waitUntil: 'networkidle' });
    const cs = await page.evaluate(() => { const up = document.querySelector('#results [data-live-group="upcoming"]'); const rows = [...up.querySelectorAll('[data-live-row]')].filter((r) => r.offsetParent !== null); return { vis: up.offsetParent !== null, rows: rows.length, notUpcoming: rows.filter((r) => !r.querySelector('.badge.upcoming')).length }; });
    ok('換期日：通路頁的「已公告、尚未生效」不留已經生效的項目', cs.notUpcoming === 0 && cs.vis === (cs.rows > 0), JSON.stringify(cs));
  }
  await page.goto(base + '/deadlines/', { waitUntil: 'networkidle' });
  const dl = await page.evaluate(() => [...document.querySelectorAll('[data-live-group]')].map((g) => { const rows = [...g.querySelectorAll('[data-live-row]')]; const vis = rows.filter((r) => !r.hidden); return { mode: g.dataset.liveGroup, vis: vis.length, bad: vis.filter((r) => r.querySelector(g.dataset.liveGroup === 'upcoming' ? '.badge:not(.upcoming)' : '.badge.expired')).length, shown: Number(g.querySelector('[data-live-count]')?.textContent) }; }));
  ok('換期日：到期清單各區只留還沒到期的項目，筆數跟著更新', dl.length >= 2 && dl.every((g) => g.bad === 0 && (Number.isNaN(g.shown) || g.shown === g.vis)), JSON.stringify(dl));
  await ctx.close();
}
// 到期邏輯：把系統時間調到一年後，全部有期限的資料應顯示已過期並出現過期提醒
{
  const ctx = await newCtx({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  await page.clock.install({ time: new Date('2028-03-01T04:00:00Z') });
  await page.goto(base + '/channels/cat-general/', { waitUntil: 'networkidle' });
  ok('一年後：出現資料過舊提醒', (await page.locator('#stale-note').count()) === 1 && (await page.locator('#stale-note').innerText()).includes('之後沒有重新產生') && (await page.locator('#pending-note').isVisible()), (await page.locator('#stale-note').innerText()).slice(0, 40));
  ok('一年後：無「剩 N 天」殘留', (await page.locator('.badge.ending').count()) === 0);
  const live = await page.locator('#r-card-list .result .badge.expired').count();
  ok('一年後：排行不含已過期資料', live === 0, `${live}`);
  await page.goto(base + '/deadlines/', { waitUntil: 'networkidle' });
  ok('一年後：到期清單標示已過期', (await page.locator('.badge.expired').count()) > 0);
  await ctx.close();
}
// 已過期的項目不用透明度弱化：文字對比在淺色與深色都要有 4.5
for (const scheme of ['light', 'dark']) {
  const ctx = await newCtx({ viewport: { width: 390, height: 844 }, locale: 'zh-TW', colorScheme: scheme });
  const page = await ctx.newPage();
  await page.clock.install({ time: new Date('2028-03-01T04:00:00Z') });
  const card = await (await ctx.request.get(base + '/data/site-data.json')).json().then((d) => d.cards.find((c) => c.rewards.some((r) => r.validUntil)).id);
  await page.goto(base + `/cards/${card}/`, { waitUntil: 'networkidle' });
  const ex = await page.evaluate((src) => {
    const cr = eval(src);
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (!/rgba?\(0, 0, 0, 0\)|transparent/.test(b)) return b; } return 'rgb(255, 255, 255)'; };
    const hosts = [...document.querySelectorAll('.reward.is-expired')];
    let min = 99, where = '';
    for (const h of hosts) for (const el of h.querySelectorAll('h3, .muted, .detail li, .src span, .src a, .badge, .chip, .rate-sm')) {
      const c = cr(getComputedStyle(el).color, bgOf(el));
      if (c < min) { min = c; where = el.className || el.tagName; }
    }
    return { n: hosts.length, opacity: hosts.map((h) => getComputedStyle(h).opacity).every((o) => o === '1'), min: Math.round(min * 100) / 100, where, strike: hosts.every((h) => getComputedStyle(h.querySelector('.rate-sm')).textDecorationLine.includes('line-through')), border: hosts.every((h) => getComputedStyle(h).borderTopStyle === 'dashed') };
  }, CONTRAST);
  ok(`已過期項目文字對比足夠（${scheme === 'dark' ? '深色' : '淺色'}）`, ex.n > 0 && ex.opacity && ex.min >= 4.5 && ex.strike && ex.border, `${ex.n} 筆、最低對比 ${ex.min}（${ex.where}）`);
  await ctx.close();
}
// localStorage 的內容型別不對（被改壞或舊格式）時，網站照常運作
for (const [k, v] of [['luopan.owned', '5'], ['luopan.owned', '{"a":1}'], ['luopan.finder', 'null'], ['luopan.finder', '{"amount":"x","owned":"yes"}'], ['luopan.finder', '[1]'],
  ['luopan.game', '"x"'], ['luopan.game', '[]'], ['luopan.game', '{"v":1,"xp":"a"}'], ['luopan.game', '{"v":99}'], ['luopan.nearby', '"x"'], ['luopan.nearby', '[]'], ['luopan.nearby', '{"v":1,"radius":"big","tiles":7}'], ['luopan.nearby', '{"v":99}']]) {
  const ctx = await newCtx({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [k, v]);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await openMore(page);
  await page.selectOption('#f-channel', 'pxmart');
  await page.waitForSelector('#results .result', { timeout: 3000 }).catch(() => {});
  const n = await page.locator('#results .result').count();
  ok(`localStorage ${k}=${v} 時查詢器照常運作`, n > 0 && errs.length === 0 && (await page.inputValue('#f-amount')) === '1000', `${n} 筆${errs.length ? '｜' + errs[0] : ''}`);
  await ctx.close();
}
// 資料檔載入失敗：說清楚、停用欄位，不留下「改了沒反應」的輸入框
{
  const ctx = await newCtx({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  await page.route('**/data/site-data.json', (r) => r.abort());
  await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' }); await page.waitForTimeout(300);
  const ch = await page.evaluate(() => ({ note: document.querySelector('#r-note').textContent, said: document.querySelector('#r-status').textContent, results: document.querySelectorAll('#r-card-list .result').length, rest: !!document.querySelector('#r-rest'), disabled: [...document.querySelectorAll('#finder input, #finder select')].every((e) => e.disabled) }));
  ok('資料載入失敗：通路頁說明是預設排行並停用欄位', ch.note.includes('互動試算載入失敗') && ch.note.includes('NT$1,000') && ch.note.includes('只列前 12 名') && ch.said === ch.note && ch.results === 12 && !ch.rest && ch.disabled, ch.note);
  await page.goto(base + '/accounts/', { waitUntil: 'networkidle' }); await page.waitForTimeout(300);
  const ac = await page.evaluate(() => ({ note: document.querySelector('#acct-note').textContent, role: document.querySelector('#acct-note').getAttribute('role'), disabled: document.querySelector('#a-balance').disabled && document.querySelector('#a-new').disabled, rows: document.querySelectorAll('#acct-table tr[data-account]').length }));
  ok('資料載入失敗：帳戶頁說明是預設估算並停用欄位', ac.note.includes('試算功能載入失敗') && ac.note.includes('NT$100,000') && ac.role === 'status' && ac.disabled && ac.rows > 0, ac.note);
  await page.goto(base + '/', { waitUntil: 'networkidle' }); await page.waitForTimeout(300);
  ok('資料載入失敗：首頁顯示錯誤並停用欄位', (await page.locator('#results').innerText()).includes('資料載入失敗') && (await page.locator('#f-channel').isDisabled()));
  await ctx.close();
}
// 平板直放、手機橫放：打開「更多」後，面板與每個連結都在畫面裡，整頁不會變成可以橫向捲動
{
  const ctx = await newCtx({ viewport: { width: 768, height: 800 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  const bad = [];
  for (const path of ['/', '/channels/', '/about/']) {
    await page.goto(base + path, { waitUntil: 'networkidle' });
    for (const width of [768, 820, 844, 900, 960, 991, 992, 1024]) {
      await page.setViewportSize({ width, height: width === 844 ? 390 : 800 });
      const before = await page.evaluate(() => document.documentElement.scrollWidth);
      if (!(await page.locator('#nav-more').isVisible())) await page.click('.nav-toggle');
      const v = await page.evaluate(() => { const r = document.querySelector('#nav-more').getBoundingClientRect(); return { left: r.left, right: r.right, sw: document.documentElement.scrollWidth, n: [...document.querySelectorAll('#nav-more a')].filter((a) => { const b = a.getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth; }).length }; });
      if (v.left < 0 || v.right > width || v.sw !== before || v.n !== 9) bad.push({ path, width, before, ...v });
    }
  }
  ok('768 到 1024 像素寬：「更多」面板不超出畫面、沒有橫向捲動、九個連結都看得到', bad.length === 0, JSON.stringify(bad));
  await ctx.close();
}
// 沒有 JavaScript：主選單直接展開、主要內容照常可讀，只靠指令運作的元件不顯示
{
  const ctx = await newCtx({ viewport: { width: 390, height: 844 }, locale: 'zh-TW', javaScriptEnabled: false });
  const page = await ctx.newPage();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const vis = (sel) => page.locator(sel).first().isVisible();
  ok('無 JS：手機主選單直接展開', (await vis('#site-nav a:not(.js-only)')) && (await page.locator('#site-nav a:visible').count()) === (await navNoJs(page)) && !(await vis('.nav-toggle')) && !(await vis('.theme-toggle')) && !(await vis('.nav-theme')));
  ok('無 JS：首頁不顯示查詢器，改顯示說明', !(await vis('#finder')) && (await page.locator('#results .no-js-only').isVisible()) && (await page.locator('#results').innerText()).includes('查詢器需要 JavaScript') && !(await page.locator('#results').innerText()).includes('先選一個通路'));
  ok('無 JS：首頁無橫向捲動', await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'));
  await page.locator('#site-nav a', { hasText: '刷哪張卡' }).click();
  await page.waitForURL(/channels\/$/);
  ok('無 JS：可從主選單到通路頁', (await page.locator('h1').innerText()) === '刷哪張卡：先選一家店' && !(await vis('#chan-filter')));
  await page.goto(base + '/channels/momo/', { waitUntil: 'networkidle' });
  const tail = await page.locator('#r-card-list').innerText();
  ok('無 JS：通路頁有一行答案與靜態排行，說明不寫「載入完成後會顯示」', (await vis('#r-answer')) && (await page.locator('#r-card-list .result').count()) === 12 && !(await vis('#finder')) && !tail.includes('載入完成後') && tail.includes('需要瀏覽器執行 JavaScript'));
  await page.locator('#r-card-list .result details.cond > summary').first().click();
  ok('無 JS：結果卡的條件與官方來源仍可展開', await page.locator('#r-card-list .result').first().locator('.src a[href^="https://"]').isVisible());
  await page.goto(base + '/accounts/', { waitUntil: 'networkidle' });
  await page.locator('details.tiers-wrap > summary').first().click();
  ok('無 JS：帳戶頁有靜態估算，級距可展開，不顯示試算表單', !(await vis('#acct-calc')) && !(await vis('#tiers-toggle')) && (await page.locator('[data-cell="interest"]').first().innerText()).includes('NT$') && (await page.locator('.tiers li').first().isVisible()));
  await page.goto(base + '/cards/', { waitUntil: 'networkidle' });
  ok('無 JS：卡片頁不顯示無作用的勾選框與篩選框', !(await vis('.own')) && !(await vis('#card-filter')) && (await page.locator('.card').count()) > 10);
  await ctx.close();
}
// 有 JavaScript、但主要的模組（或它匯入的模組）沒有載入成功：版面退回沒有 JavaScript 的樣子，不留下按了沒反應的元件
for (const broken of ['app', 'engine', 'render']) {
  const ctx = await newCtx({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  await page.route(new RegExp(`/assets/${broken}[^/]*\\.js`), (r) => r.abort());
  const vis = (sel) => page.locator(sel).first().isVisible();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const home = { cls: await page.evaluate(() => document.documentElement.className), nav: await page.locator('#site-nav a:visible').count(), navWant: await navNoJs(page), toggle: await vis('.nav-toggle'), theme: await vis('.theme-toggle'), finder: await vis('#finder'), text: await page.locator('#results').innerText() };
  await page.goto(base + '/channels/pxmart/', { waitUntil: 'networkidle' });
  const ch = { finder: await vis('#finder'), results: await page.locator('#r-card-list .result').count(), answer: await vis('#r-answer') };
  await page.goto(base + '/accounts/', { waitUntil: 'networkidle' });
  const ac = { calc: await vis('#acct-calc'), toggle: await vis('#tiers-toggle'), interest: (await page.locator('[data-cell="interest"]').first().innerText()).includes('NT$') };
  ok(`${broken}.js 載入失敗：選單展開、不顯示無作用的查詢器與按鈕，改顯示說明與靜態內容`, !home.cls.includes('js') && home.nav === home.navWant && !home.toggle && !home.theme && !home.finder && home.text.includes('沒有載入成功') && !home.text.includes('先選一個通路') && !ch.finder && ch.results === 12 && ch.answer && !ac.calc && !ac.toggle && ac.interest, JSON.stringify({ home: { ...home, text: home.text.slice(0, 20) }, ch, ac }));
  await ctx.close();
}
{
  // 正常載入時 js 標記留著（不會被收回）
  const ctx = await newCtx({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  ok('模組正常載入時保留 js 標記，說明文字不顯示', await page.evaluate(() => document.documentElement.classList.contains('js') && document.documentElement.dataset.app === '1' && document.querySelector('#results .no-js-only').offsetParent === null));
  await ctx.close();
}
// 深色主題下列印：改用淺色配色，收合的內容也印出來
{
  const ctx = await newCtx({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('luopan.theme', 'dark'));
  await page.goto(base + '/channels/momo/', { waitUntil: 'networkidle' });
  const screenText = await page.evaluate(() => getComputedStyle(document.body).color);
  await page.emulateMedia({ media: 'print' });
  const pr = await page.evaluate((src) => {
    const cr = eval(src);
    const white = 'rgb(255, 255, 255)';
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    return { body: cr(cs('body').color, white), link: cr(cs('.result a').color, white), muted: cr(cs('#r-note').color, white), bg: cs('body').backgroundColor, card: cs('.result').backgroundColor, header: cs('.site-header').display, finder: cs('#finder').display, built: cs('.site-footer .muted').display };
  }, CONTRAST);
  ok('深色主題列印：文字改為深色、背景為白色', screenText !== 'rgb(0, 0, 0)' && pr.body >= 7 && pr.link >= 4.5 && pr.muted >= 4.5 && pr.bg === 'rgb(255, 255, 255)' && pr.card === 'rgb(255, 255, 255)', JSON.stringify(pr));
  ok('列印：不印頁首與查詢器，資料建置日照印', pr.header === 'none' && pr.finder === 'none' && pr.built !== 'none');
  // 瀏覽器預設不印背景色：靠底色襯托的標籤（估算最高、一行答案的標籤、按鈕）在列印時要是深色字、沒有底色
  const tags = await page.evaluate((src) => {
    const cr = eval(src);
    return ['.pick', '.answer-k:not(.alt)'].map((sel) => { const el = document.querySelector(sel); if (!el) return null; const c = getComputedStyle(el); return { sel, contrast: Math.round(cr(c.color, 'rgb(255, 255, 255)') * 10) / 10, bg: c.backgroundColor }; }).filter(Boolean);
  }, CONTRAST);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.emulateMedia({ media: 'screen' });
  await openMore(page);
  await page.selectOption('#f-channel', 'momo'); await page.waitForSelector('#results .btn');
  await page.emulateMedia({ media: 'print' });
  const btn = await page.evaluate((src) => { const cr = eval(src); const c = getComputedStyle(document.querySelector('#results .btn')); return { sel: '.btn', contrast: Math.round(cr(c.color, 'rgb(255, 255, 255)') * 10) / 10, bg: c.backgroundColor }; }, CONTRAST);
  ok('列印：白字標籤改成深色字、不靠底色', tags.length >= 1 && [...tags, btn].every((t) => t.contrast >= 7 && /rgba\(0, 0, 0, 0\)|transparent/.test(t.bg)), JSON.stringify([...tags, btn]));
  await page.goto(base + '/channels/momo/', { waitUntil: 'networkidle' });
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => { window.__closed = document.querySelectorAll('details:not([open])').length; window.addEventListener('beforeprint', () => { window.__duringPrint = document.querySelectorAll('details:not([open])').length; }); });
  await page.pdf({ printBackground: false });
  const det = await page.evaluate(() => ({ before: window.__closed, during: window.__duringPrint, after: document.querySelectorAll('details:not([open])').length }));
  ok('列印時展開收合的條件與其餘排行，印完還原', det.before > 0 && det.during === 0 && det.after === det.before, JSON.stringify(det));
  await ctx.close();
}
// 有店點資料時，首頁（附近的入口、換期提醒）與「附近」頁的骨架版面（build.mjs 輸出的 DOM 加 style.css；地圖與清單的行為由 tests/e2e-map.mjs 驗）。
// nearby.js 換成不做事的模組，量到的就是骨架本身；沒有店點資料的建置沒有 #nearby，這一段整個不跑。
{
  const NOOP = 'export async function init(){}\nexport function destroy(){}\n';
  const open = async (viewport, day, path = '/') => {
    const ctx = await newCtx({ viewport, locale: 'zh-TW' });
    await ctx.route(/\/assets\/nearby\.js/, (r) => r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: NOOP }));
    const page = await ctx.newPage();
    if (day) await page.clock.install({ time: new Date(`${day}T04:00:00Z`) });
    await page.goto(base + path, { waitUntil: 'networkidle' });
    return { ctx, page };
  };
  // 規格 M26 的量法：捲動在最上面，min(視窗高, 地圖底) − 地圖頂
  const measure = (page) => page.evaluate(() => {
    const box = (sel) => { const e = document.querySelector(sel); if (!e || e.hidden) return null; const b = e.getBoundingClientRect(); const c = getComputedStyle(e); return { top: Math.round(b.top), bottom: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height), outer: Math.round(b.height + parseFloat(c.marginTop) + parseFloat(c.marginBottom)), text: e.textContent }; };
    // 首頁量的是「附近」的入口，「附近」頁量的是地圖
    const map = document.querySelector('#n-map, #nearby').getBoundingClientRect();
    const find = (document.querySelector('.hero') || document.body).getBoundingClientRect();
    const cards = [...document.querySelectorAll('#home-promos .p-card')].filter((c) => c.checkVisibility()).map((c) => c.getBoundingClientRect());
    return { top: Math.round(map.top), inFind: Math.round(map.top - find.top), h: Math.round(map.height), promos: document.body.dataset.promos === '1', cards: cards.length, card: cards.length ? Math.round(cards[0].top) : null, full: cards.filter((c) => c.top >= 0 && c.bottom <= innerHeight).length, visible: Math.round(Math.min(innerHeight, map.bottom) - map.top), pending: box('#pending-note'), stale: box('#stale-note'), results: !!document.querySelector('.hero.has-results'), scrollY };
  });
  const phone = { width: 390, height: 844 };
  const first = await open(phone);
  if (await first.page.locator('#nearby').count()) {
    const today = await measure(first.page);
    const near = await open(phone, null, '/nearby/');
    const skeleton = await measure(near.page);
    ok('「附近」頁骨架：390×844 第一屏看得到至少 200px 的地圖', skeleton.h >= 200 && skeleton.visible >= 200 && skeleton.scrollY === 0, `地圖頂端 ${skeleton.top}、第一屏可見 ${skeleton.visible}px`);
    ok('首頁 390×844：附近只剩入口（不超過 140px 高）；有店家活動而且今天有活動可列時，第一張活動卡在 430px 以內、第一屏至少完整看到 2 張', today.h > 0 && today.h <= 140 && today.scrollY === 0 && (!today.promos || today.cards === 0 || (today.card <= 430 && today.full >= Math.min(2, today.cards))), JSON.stringify(today));
    // 換期日：首頁的換期提醒（約 134px）在手機上、還沒有排行時不佔版面，下面的內容不被它往下推
    const ny = await open(phone, '2027-01-02');
    const before = await measure(ny.page);
    // 量附近的入口離查詢區多遠：上面的活動清單與過期提示會隨日期改變高度，和換期提醒無關
    const pushed = before.inFind - today.inFind;
    ok('換期日（390×844）：還沒選通路時，換期提醒不把下面的內容往下推', before.pending && before.pending.text.includes('換期提醒') && before.pending.h <= 2 && !before.results && Math.abs(pushed) <= 2,
      `附近的入口在查詢區起算 ${before.inFind}（平常 ${today.inFind}），換期提醒高 ${before.pending?.h}`);
    // 提醒還在文件裡給輔助科技：沒有 hidden 屬性、沒有 display:none
    const a11y = await ny.page.evaluate(() => { const e = document.querySelector('#pending-note'); const c = getComputedStyle(e); return { hidden: e.hidden, display: c.display, visibility: c.visibility, aria: e.getAttribute('aria-hidden') }; });
    ok('換期日（390×844）：收起來的換期提醒仍然留給螢幕閱讀器', a11y.hidden === false && a11y.display !== 'none' && a11y.visibility === 'visible' && a11y.aria === null, JSON.stringify(a11y));
    // 選了通路、畫出排行之後，提醒要完整顯示（它講的就是「目前的排行不含這些卡」）
    await openMore(ny.page);
    await ny.page.selectOption('#f-channel', 'momo');
    await ny.page.waitForSelector('#results .result, #results .empty');
    const after = await measure(ny.page);
    ok('換期日（390×844）：畫出排行後換期提醒完整顯示', after.results && after.pending && after.pending.h >= 40 && after.pending.w >= 300 && /目前的排行不含這些卡/.test(after.pending.text), `高 ${after.pending?.h}、寬 ${after.pending?.w}`);
    await ny.ctx.close();
    // 桌機寬度不收：提醒照常顯示在 h1 下面
    const wide = await open({ width: 1280, height: 900 }, '2027-01-02');
    const w = await measure(wide.page);
    ok('換期日（1280×900）：換期提醒照常顯示', w.pending && w.pending.h >= 40 && !w.results, `高 ${w.pending?.h}`);
    await wide.ctx.close();
    // 「示範資料」標籤疊在地圖左上角：不可以蓋到 Leaflet 預設放在左上角的縮放鈕（44px 的按鈕；用站內附的 Leaflet 實際畫出來量）
    for (const vp of [phone, { width: 320, height: 700 }, { width: 1280, height: 900 }]) {
      const t = vp === phone ? near : await open(vp, null, '/nearby/');
      if (await t.page.locator('.n-fixture-tag').count()) {
        const dir = await t.page.evaluate(() => new URL(document.querySelector('#nearby').dataset.leaflet, document.baseURI).href);
        await t.page.addStyleTag({ url: dir + 'leaflet.css' });
        await t.page.addScriptTag({ url: dir + 'leaflet.js' });
        const hit = await t.page.evaluate(() => {
          document.querySelector('#n-map').scrollIntoView({ behavior: 'instant', block: 'center' });
          const map = window.L.map('n-map', { zoomControl: true, attributionControl: false }).setView([25.0478, 121.517], 15);
          // 地圖線會把縮放鈕放大到 44px（觸控目標）；這裡用同樣的大小量
          for (const a of document.querySelectorAll('.leaflet-control-zoom a')) { a.style.width = '44px'; a.style.height = '44px'; a.style.lineHeight = '44px'; }
          const r = (e) => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
          const tag = r(document.querySelector('.n-fixture-tag'));
          const zoom = r(document.querySelector('.leaflet-control-zoom'));
          const box = r(document.querySelector('#n-map'));
          const overlap = !(tag.r <= zoom.l || tag.l >= zoom.r || tag.b <= zoom.t || tag.t >= zoom.b);
          const inside = tag.l >= box.l && tag.r <= box.r && tag.t >= box.t && tag.b <= box.b;
          // 縮放鈕中心最上層的元素就是按鈕自己（或它裡面的符號），沒有被標籤或別的東西蓋住
          const top = (x, y) => document.elementFromPoint(x, y);
          const zoomHit = [...document.querySelectorAll('.leaflet-control-zoom a')].every((a) => { const b = a.getBoundingClientRect(); return a.contains(top(b.left + b.width / 2, b.top + b.height / 2)); });
          map.remove();
          return { overlap, inside, zoomHit, tag, zoom, gap: tag.l - zoom.r };
        });
        ok(`示範資料標籤不蓋到地圖的縮放鈕（${vp.width}px）`, !hit.overlap && hit.inside && hit.zoomHit && hit.gap >= 4, JSON.stringify(hit));
      }
      if (t !== near) await t.ctx.close();
    }
    await near.ctx.close();
  }
  await first.ctx.close();
}
// 極窄畫面（320px，以及放大到 400% 時的 195px）不出現橫向捲動
for (const width of [320, 195]) {
  const ctx = await newCtx({ viewport: { width, height: 640 }, locale: 'zh-TW' });
  const page = await ctx.newPage();
  const over = [];
  // 通路頁另外挑答案分兩列（「不需資格或登錄，估算最高」這種長標籤）的頁面，以及標籤最長的幾種
  const twoRows = [];
  for (const id of ['agoda', 'airbnb', 'carrefour', 'telecom-bill', 'momo']) {
    const r = await page.request.get(`${base}/channels/${id}/`);
    if (r.ok() && (await r.text()).includes('class="answer-row"')) twoRows.push(`channels/${id}/`);
  }
  if (width === 195) ok('195px 的檢查涵蓋答案分兩列的通路頁', twoRows.length > 0, twoRows.join('、'));
  const near = (await page.request.get(`${base}/nearby/`)).ok() ? ['nearby/'] : [];
  for (const p of ['', ...near, 'cards/', 'cards/cathay-cube/', 'payments/', 'channels/pxmart/', 'accounts/', ...twoRows]) {
    await page.goto(base + '/' + p, { waitUntil: 'networkidle' });
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    if (w > width + 1) over.push(`${p || '首頁'} ${w}`);
  }
  ok(`${width}px 寬無橫向捲動`, over.length === 0, over.join('、'));
  await ctx.close();
}
await browser.close();
const fail = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra ? '　' + r.extra : ''}`);
console.log(`\n${results.length - fail.length}/${results.length} 通過`);
process.exit(fail.length ? 1 : 0);
