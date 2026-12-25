#!/usr/bin/env node
// 換期日的實機驗收：還沒重建的舊頁面到了新日期，要和同一天重建的版本說同樣的話；頁面開著跨日也要跟著換。
// 用法：node tests/e2e-rollover.mjs <舊頁面的 baseUrl> <重建版的 baseUrl> [日期，預設 2027-01-02] [截圖資料夾]
// 網址寫到資料夾即可（例如 http://127.0.0.1:4332/dist 與 http://127.0.0.1:4332/dist-sim）。
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const { chromium } = createRequire('/opt/node-tools/node_modules/')('playwright');
const [oldBase, newBase, day = '2027-01-02', shots] = process.argv.slice(2).map((x) => x.replace(/\/$/, ''));
if (!oldBase || !newBase) { console.error('用法：node tests/e2e-rollover.mjs <舊頁面的 baseUrl> <重建版的 baseUrl> [日期] [截圖資料夾]'); process.exit(2); }
if (shots) mkdirSync(shots, { recursive: true });
const results = [];
const ok = (name, cond, extra = '') => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !extra ? '' : `\n      ${extra}`}`); };
const browser = await chromium.launch();
const at = (d, t = '10:00:00') => new Date(`${d}T${t}+08:00`);
const errs = [];
async function open(url, { time = at(day), js = true, owned = null, size = { width: 390, height: 844 } } = {}) {
  const ctx = await browser.newContext({ viewport: size, locale: 'zh-TW', javaScriptEnabled: js });
  if (js) await ctx.clock.install({ time });
  if (js) await ctx.addInitScript((o) => { try { if (!localStorage.getItem('luopan.game')) localStorage.setItem('luopan.game', '{"v":1,"on":false,"notice":1}'); if (o && !localStorage.getItem('luopan.owned')) localStorage.setItem('luopan.owned', JSON.stringify(o)); } catch { /* 略過 */ } }, owned);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(`${url} ${e.message}`));
  await page.goto(url, { waitUntil: 'networkidle' });
  return page;
}
const lines = async (page, sel) => (await page.locator(sel).first().innerText()).split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('這一頁產生於'));
const pick = async (page, ch) => { if (await page.locator('#f-more').isVisible()) await page.click('#f-more'); await page.selectOption('#f-channel', ch); await page.waitForSelector('#results .result, #results .empty'); await page.clock.runFor(1500); };
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
const same = (name, a, b) => { const x = a.filter((l) => !b.includes(l)), y = b.filter((l) => !a.includes(l)); ok(name, !x.length && !y.length, `舊：${x.slice(0, 5).join('｜')}　新：${y.slice(0, 5).join('｜')}`); };
/** 換期提醒裡「部分優惠」的張數（各處的寫法不同）；沒有提到就是 0。 */
const partialOf = (t) => Number((t.match(/有 (\d+) 張(?:卡)?的部分優惠/) || [0, 0])[1]);
const partials = [];

for (const path of ['deadlines/', 'guides/']) {
  const [a, b, c] = [await open(`${oldBase}/${path}`), await open(`${newBase}/${path}`), await open(`${newBase}/${path}`, { js: false })];
  same(`${path}：舊頁面和重建版內容相同`, await lines(a, 'main'), await lines(b, 'main'));
  same(`${path}：重建版沒有 JavaScript 時內容相同`, await lines(c, 'main'), await lines(b, 'main'));
  await shot(a, `old-${path.slice(0, -1)}`);
  await shot(b, `new-${path.slice(0, -1)}`);
  for (const p of [a, b, c]) await p.context().close();
}
{
  const seen = [];
  for (const [k, base] of [['old', oldBase], ['new', newBase]]) {
    const p = await open(`${base}/`);
    seen.push({ stats: await lines(p, '.stats'), note: await p.locator('#pending-note').textContent(), dl: (await lines(p, '[data-live-window]')).map((l) => l.replace(/（\d+ 個項目、共 \d+ 筆）/, '')) });
    await pick(p, 'momo');
    seen.at(-1).res = await lines(p, '#results');
    // 捲動是平滑捲動，機器忙的時候要等一下；等不到就由下面的檢查報出位置
    await p.waitForFunction(() => { const r = document.querySelector('#r-pending')?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; }, null, { timeout: 8000, polling: 100 }).catch(() => {});
    const v = await p.evaluate(() => { const r = document.querySelector('#r-pending')?.getBoundingClientRect(); return { top: r?.top, bottom: r?.bottom, ih: innerHeight, aria: document.querySelector('#pending-note').getAttribute('aria-hidden'), sw: document.documentElement.scrollWidth }; });
    ok(`${k} 手機首頁：選了通路後，同一個畫面看得到短版換期提醒，頁首那一則不重複唸`, v.top >= 0 && v.bottom <= v.ih && v.aria === 'true' && v.sw <= 390, JSON.stringify(v));
    await shot(p, `${k}-home-momo`);
    await p.context().close();
  }
  for (const key of ['stats', 'dl', 'res']) same(`首頁 ${key}：舊頁面和重建版相同`, seen[0][key], seen[1][key]);
  ok('首頁換期提醒：舊頁面和重建版相同，有提到部分到期的卡', seen[0].note === seen[1].note && /另有 \d+ 張卡的部分優惠/.test(seen[0].note), seen[0].note);
}
{
  const p = await open(`${oldBase}/`);
  if (await p.locator('#n-demo').count()) {
    await p.click('#n-demo');
    await p.waitForSelector('#n-pick:not([hidden]) .n-pick-pend');
    const t = await p.evaluate(() => ({ pick: document.querySelector('.n-pick-pend').textContent, list: document.querySelector('#n-pending').textContent }));
    partials.push(...[t.pick, t.list].map(partialOf));
    ok('附近：最近的通路那張卡與清單都有換期提醒', /排行不含 \d+ 張/.test(t.pick) && /另有 \d+ 張卡的部分優惠/.test(t.list), JSON.stringify(t));
    await p.locator('#n-pick').scrollIntoViewIfNeeded();
    await shot(p, 'old-nearby');
  }
  await p.context().close();
}
{
  // 部分到期的張數：首頁、到期清單、信用卡列表、卡片頁、附近清單，舊頁面和重建版都要是同一個數字
  const { cards } = await (await fetch(`${oldBase}/data/site-data.json`)).json();
  const order = [];
  for (const base of [oldBase, newBase]) {
    for (const [path, sel] of [['', '#pending-note'], ['deadlines/', '#dl-pending']]) { const p = await open(`${base}/${path}`); partials.push(partialOf(await p.locator(sel).textContent())); await p.context().close(); }
    const p = await open(`${base}/cards/`);
    partials.push(await p.locator('li.card').evaluateAll((l) => l.filter((x) => x.innerText.includes('部分回饋已到期')).length));
    let n = 0;
    const seen = [];
    for (const c of cards) {
      await p.goto(`${base}/cards/${c.id}/`);
      await p.waitForFunction(() => document.documentElement.dataset.app === '1');
      const v = await p.evaluate(() => ({ part: document.querySelector('.lead').innerText.includes('（部分回饋已到期'), rows: [...document.querySelectorAll('#live-rewards > li:not(.is-expired)')].map((li) => `${li.querySelector('.rate-sm').textContent} ${li.querySelector('h3').firstChild.textContent.trim()}`) }));
      if (v.part) n++;
      seen.push(`${c.id}：${v.rows.join('、')}`);
    }
    partials.push(n);
    order.push(seen);
    await p.context().close();
  }
  ok('部分到期的張數：每一處都相同', new Set(partials).size === 1, partials.join('、'));
  const diff = order[0].filter((x, i) => x !== order[1][i]);
  ok('卡片頁：現行回饋的先後順序，舊頁面和重建版相同', !diff.length, diff.join('\n      '));
}
{
  // 舊頁面超過緩衝天數（30 天）：到期清單不寫確定的筆數，並說明清單不完整
  const builtAt = (await (await fetch(`${oldBase}/data/site-data.json`)).json()).builtAt;
  for (const [age, over] of [[30, false], [31, true], [93, true]]) {
    const d = new Date(Date.parse(builtAt) + age * 86400000).toISOString().slice(0, 10);
    for (const path of ['deadlines/', '']) {
      const p = await open(`${oldBase}/${path}`, { time: at(d) });
      const t = await p.locator('[data-live-window]').innerText();
      ok(`${path || '首頁'}：建置後第 ${age} 天，到期清單${over ? '說明不完整、不寫確定筆數' : '照常列出'}`, t.includes('這一頁太久沒有更新') === over && (!path || /天內到期（\d+ 個項目、共 \d+ 筆）/.test(t) === !over), t.slice(0, 200));
      if (over) await p.locator('[data-live-window]').scrollIntoViewIfNeeded();
      await shot(p, `old-${path ? 'deadlines' : 'home'}-${age}d`);
      await p.context().close();
    }
  }
}
{
  // 只看自己的卡、那張卡全數到期
  const site = await (await fetch(`${oldBase}/data/site-data.json`)).json();
  const gone = site.cards.find((c) => c.rewards.length && c.rewards.every((r) => r.validUntil && r.validUntil < day));
  const p = await open(`${oldBase}/channels/momo/`, { owned: [gone.id] });
  await p.check('#f-owned');
  const t = await p.locator('#r-card-list').innerText();
  ok('只看自己的卡、全數到期：空清單說明原因並連到卡片頁', t.includes('優惠已全數到期、新一期權益查核中') && t.includes(gone.name) && (await p.locator(`#r-card-list .empty a[href*="cards/${gone.id}/"]`).count()) === 1, t);
  await shot(p, 'old-owned');
  await p.context().close();
}
{
  // 頁面從前一天開著跨到新的一天：回到分頁時重算，使用者填的金額與選的通路留著
  const eve = new Date(at(day).getTime() - 86400000 * 2).toISOString().slice(0, 10);
  for (const path of ['', 'channels/momo/', 'deadlines/']) {
    const p = await open(`${oldBase}/${path}`, { time: at(eve, '23:50:00') });
    if (path !== 'deadlines/') { await p.fill('#f-amount', '2000'); if (!path) await pick(p, 'momo'); }
    await p.clock.setFixedTime(at(day));
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForTimeout(500);
    const q = await open(`${oldBase}/${path}`);
    if (path !== 'deadlines/') { await q.fill('#f-amount', '2000'); if (!path) await pick(q, 'momo'); else { await q.locator('#f-amount').blur(); } }
    await q.waitForTimeout(300);
    const sel = path === 'deadlines/' ? 'main' : '#results';
    same(`分頁開著跨日（${path || '首頁'}）：回來後和當天才打開的一樣`, await lines(p, sel), await lines(q, sel));
    if (path !== 'deadlines/') ok(`分頁開著跨日（${path || '首頁'}）：金額還在、排行沒有已過期的`, (await p.inputValue('#f-amount')) === '2000' && (await p.locator('#results .results .badge.expired').count()) === 0);
    await p.context().close(); await q.context().close();
  }
}
ok('沒有 JavaScript 錯誤', !errs.length, errs.join('\n'));
await browser.close();
console.log(`${results.filter(Boolean).length}/${results.length} 通過`);
process.exit(results.every(Boolean) ? 0 : 1);
