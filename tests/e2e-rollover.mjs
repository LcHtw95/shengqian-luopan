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
    // 統計數字：有店家活動的建置放在關於頁，關著時在首頁
    const q = (await p.locator('.stats').count()) ? null : await open(`${base}/about/`);
    const stats = await lines(q || p, '.stats');
    if (q) await q.context().close();
    seen.push({ stats, note: await p.locator('#pending-note').textContent(), dl: (await lines(p, '[data-live-window]')).map((l) => l.replace(/（\d+ 個項目、共 \d+ 筆）/, '')) });
    await pick(p, 'momo');
    seen.at(-1).res = await lines(p, '#results');
    // 捲動是平滑捲動，機器忙的時候要等一下；等不到就由下面的檢查報出位置
    await p.waitForFunction(() => { const r = document.querySelector('#r-pending')?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; }, null, { timeout: 8000, polling: 100 }).catch(() => {});
    const v = await p.evaluate(() => { const r = document.querySelector('#r-pending')?.getBoundingClientRect(); return { top: r?.top, bottom: r?.bottom, ih: innerHeight, aria: document.querySelector('#pending-note').getAttribute('aria-hidden'), sw: document.documentElement.scrollWidth }; });
    ok(`${k} 手機首頁：選了通路後，同一個畫面看得到短版換期提醒，頁首那一則不重複唸`, v.top >= 0 && v.bottom <= v.ih && v.aria === 'true' && v.sw <= 390, JSON.stringify(v));
    await shot(p, `${k}-home-momo`);
    await p.context().close();
  }
  ok('統計數字讀得到', seen.every((x) => x.stats.length > 0));
  for (const key of ['stats', 'dl', 'res']) same(`${key === 'stats' ? '統計數字（首頁或關於頁）' : `首頁 ${key}`}：舊頁面和重建版相同`, seen[0][key], seen[1][key]);
  ok('首頁換期提醒：舊頁面和重建版相同，有提到部分到期的卡', seen[0].note === seen[1].note && /另有 \d+ 張卡的部分優惠/.test(seen[0].note), seen[0].note);
}
{
  // 帳戶試算：各種金額、含不含新戶，舊頁面和重建版的每一列與排序都相同；待確認的利率要標出來
  const [a, b] = [await open(`${oldBase}/accounts/`), await open(`${newBase}/accounts/`)];
  const rowsOf = async (p, n, neu) => {
    await p.setChecked('#a-new', neu);
    await p.fill('#a-balance', String(n));
    await p.clock.runFor(1500);
    return p.evaluate(() => [...document.querySelectorAll('#acct-table tr[data-account]')].map((r) => `${r.dataset.account}｜${r.querySelector('[data-cell="rate"]').textContent}｜${r.querySelector('[data-cell="interest"]').textContent}`));
  };
  for (const n of [50000, 100000, 300000, 500000, 1000000, 5000000]) for (const neu of [true, false]) {
    const [x, y] = [await rowsOf(a, n, neu), await rowsOf(b, n, neu)];
    ok(`帳戶試算 ${n}${neu ? '' : '（不含新戶）'}：舊頁面和重建版的內容與排序相同`, x.length > 0 && JSON.stringify(x) === JSON.stringify(y), x.map((l, i) => (l === y[i] ? '' : `${l} ≠ ${y[i]}`)).filter(Boolean).slice(0, 2).join('　'));
    if (n === 1000000 && neu) console.log(x.slice(0, 5).map((l) => `      ${l}`).join('\n'));
  }
  await rowsOf(a, 1000000, true);
  ok('帳戶頁手機版沒有橫向捲動', (await a.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await shot(a, 'old-accounts');
  if (shots) await a.locator('#acct-table tr[data-account="taishin-richart"]').screenshot({ path: `${shots}/richart.png` });
  if (shots) await a.locator('#acct-table tr[data-account="feib-bankee"]').screenshot({ path: `${shots}/bankee.png` });
  for (const p of [a, b]) await p.context().close();
}
{
  const geo = (await fetch(`${oldBase}/data/geo/index.json`)).ok; // 有店點資料的建置才有「附近」頁
  const p = await open(`${oldBase}/${geo ? 'nearby/' : ''}`);
  ok('「附近」頁：有店點資料才有，而且有示範按鈕', (await p.locator('#n-demo').count() > 0) === geo);
  if (geo) {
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
{
  // 支付頁：舊頁面把過期的排到後面並說明，現行的那幾筆和順序跟重建版一樣；全數過期的也說目前沒有收錄
  const read = async (p) => p.locator('section.pay').evaluateAll((l) => l.map((s) => ({ id: s.id, live: [...s.querySelectorAll('.reward:not(.is-expired) h3')].map((x) => x.innerText), states: [...s.querySelectorAll('.reward')].map((x) => x.classList.contains('is-expired')), text: s.innerText })));
  const [a, b] = [await open(`${oldBase}/payments/`), await open(`${newBase}/payments/`)];
  const [x, y] = [await read(a), await read(b)];
  ok('支付頁：現行回饋與順序，舊頁面和重建版相同', JSON.stringify(x.map((s) => [s.id, s.live])) === JSON.stringify(y.map((s) => [s.id, s.live])));
  ok('支付頁：過期的都排在後面，而且有說明', x.every((s) => s.states.join() === [...s.states].sort().join() && (!s.states.includes(true) || /排在後面並標示「已過期」|都已經到期，僅供對照/.test(s.text))));
  const none = (l) => l.filter((s) => s.text.includes('目前沒有收錄此支付工具自身的現行回饋活動')).map((s) => s.id).join();
  ok('支付頁：沒有現行回饋的工具，舊頁面和重建版說同樣的話', none(x) === none(y), `舊：${none(x)}　新：${none(y)}`);
  await shot(a, 'old-payments');
  await a.context().close(); await b.context().close();
}
{
  // 申辦期已截止的新戶回饋：不進排行（勾了包含新戶也一樣），卡片頁仍列出並標示；分頁開著跨日也跟著換
  const site = await (await fetch(`${oldBase}/data/site-data.json`)).json();
  const hit = site.cards.flatMap((c) => c.rewards.map((r) => ({ c, r }))).find(({ r }) => r.applyUntil && r.applyUntil < day && r.applyUntil >= site.builtAt && (!r.validUntil || r.validUntil >= day));
  if (hit) {
    const { c, r } = hit;
    const says = `限 ${r.applyUntil.replaceAll('-', '/')} 前申辦者，現在申辦不適用`;
    for (const [k, base] of [['舊頁面', oldBase], ['重建版', newBase]]) {
      const p = await open(`${base}/`);
      await p.click('#f-more'); await p.check('#f-new');
      await p.selectOption('#f-channel', r.channels[0]); await p.waitForSelector('#results .result');
      ok(`${k}：勾了包含新戶，排行沒有申辦期已截止的「${r.title}」`, !(await p.locator('#results').innerHTML()).includes(r.title));
      await shot(p, `${k === '舊頁面' ? 'old' : 'new'}-apply-rank`);
      await p.goto(`${base}/cards/${c.id}/`);
      const row = p.locator('#live-rewards .reward', { hasText: r.title });
      ok(`${k}：卡片頁仍列出並標示現在申辦不適用，手機寬度不撐開`, (await row.innerText()).includes(says) && await p.evaluate(() => document.documentElement.scrollWidth <= 390));
      await row.scrollIntoViewIfNeeded();
      await shot(p, `${k === '舊頁面' ? 'old' : 'new'}-apply-card`);
      await p.context().close();
    }
    const n = await open(`${newBase}/cards/${c.id}/`, { js: false });
    ok('重建版沒有 JavaScript 時也標示', (await n.locator('main').innerText()).includes(says));
    await n.context().close();
    const p = await open(`${oldBase}/`, { time: at(r.applyUntil, '23:50:00') });
    await p.click('#f-more'); await p.check('#f-new');
    await p.selectOption('#f-channel', r.channels[0]); await p.waitForSelector('#results .result');
    const eve = (await p.locator('#results').innerHTML()).includes(r.title);
    await p.clock.setFixedTime(at(day));
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForTimeout(500);
    ok('分頁開著跨過申辦截止日：截止日當天還在排行，換日後移除', eve && !(await p.locator('#results').innerHTML()).includes(r.title), String(eve));
    await p.context().close();
  }
}
// ----- 分頁開著跨日：焦點、給螢幕閱讀器的狀態文字、「我的羅盤」、店點資料的天數 -----
const shift = (d, n) => new Date(at(d).getTime() + 86400000 * n).toISOString().slice(0, 10);
const EVE = shift(day, -2);
const roll = async (p, d = day) => { await p.clock.setFixedTime(at(d)); await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(500); };
/** 平滑捲動停下來之後，排行標題在畫面上的位置（上方多出換期提醒時瀏覽器會自己補償 scrollY，所以不比 scrollY）。 */
const still = async (p) => { let y = null; for (let i = 0; i < 50; i++) { const now = await p.evaluate(() => Math.round(document.querySelector('#r-cards').getBoundingClientRect().top)); if (now === y) break; y = now; await p.waitForTimeout(150); } return y; };
/** 目前焦點在哪裡：標籤、所屬的卡、連結。 */
const spot = (p) => p.evaluate(() => { const a = document.activeElement; return JSON.stringify([a.tagName, a.id, a.closest('.result')?.dataset.owner || '', a.getAttribute('href') || '', a.closest('details.more') ? 'more' : '']); });
for (const path of ['', 'channels/momo/']) {
  const name = path || '首頁';
  // 換日前後的整份排行各看一次（先列的與收在「顯示其餘」裡的）：挑一筆兩邊都先列的、一筆兩邊都收在其餘裡的、一筆換日後整份排行都沒有的
  const list = async (d) => { const p = await open(`${oldBase}/${path}`, { time: at(d) }); if (!path) await pick(p, 'momo'); const x = await p.evaluate(() => { const of = (el) => [...(el?.children || [])].map((li) => li.dataset.owner); return { top: of(document.querySelector('#results .results')), more: of(document.querySelector('#results details.more .results')) }; }); await p.context().close(); return x; };
  const [was, is] = [await list(EVE), await list(day)];
  const stay = was.top.find((x) => is.top.includes(x)), rest = was.more.find((x) => is.more.includes(x));
  const gone = [...was.top, ...was.more].find((x) => ![...is.top, ...is.more].includes(x));
  ok(`分頁開著跨日（${name}）：找得到三種卡可以驗（兩天都先列、兩天都收在其餘、換日後沒有）`, stay && rest && gone, JSON.stringify([stay, rest, gone]));
  const cases = [
    ['條件的摺疊標題', `#results .result[data-owner="${stay}"] details.cond > summary`, true],
    ['卡片名稱的連結', `#results .result[data-owner="${stay}"] h3 a`, true],
    ['顯示其餘幾張', '#results details.more > summary', true],
    ['排行標題', '#r-cards', true],
    ...(path ? [['最上方答案的連結', '#r-answer a', true]] : []),
    ...(rest ? [['展開的其餘排行裡的卡', `#results details.more .result[data-owner="${rest}"] h3 a`, true]] : []),
    ...(gone ? [['換日後不在排行裡的卡', `#results .result[data-owner="${gone}"] h3 a`, false]] : []),
  ];
  for (const [what, sel, keep] of cases) {
    const p = await open(`${oldBase}/${path}`, { time: at(EVE, '23:50:00') });
    if (!path) await pick(p, 'momo');
    if (await p.locator(sel).first().evaluate((n) => !n.matches('summary') && !!n.closest('details.more'))) await p.locator('#results details.more > summary').click(); // 收在「顯示其餘」裡的先展開
    await p.locator(sel).first().focus();
    const a = await spot(p), node = await p.locator(sel).first().elementHandle(), y = await still(p);
    await roll(p);
    const b = await spot(p), left = await node.evaluate((n) => !n.isConnected);
    ok(`分頁開著跨日（${name}）：焦點在${what}，重畫後${keep ? '還在同一個地方' : '放到排行標題'}`, (left || what === '排行標題') && (keep ? a === b : JSON.parse(b)[1] === 'r-cards'), `${a} → ${b}`);
    if (what === '條件的摺疊標題') { const y2 = await still(p); ok(`分頁開著跨日（${name}）：放回焦點時不捲動畫面`, Math.abs(y2 - y) <= 5, `${y} → ${y2}`); }
    await p.context().close();
  }
  // 狀態文字：換成當天的，而且換字的當下 aria-live 是關的；下一次操作照常播報
  const p = await open(`${oldBase}/${path}`, { time: at(EVE, '23:50:00') });
  await p.evaluate(() => {
    window.__said = [];
    const s = document.querySelector('#r-status');
    new MutationObserver(() => { if (s.textContent) window.__said.push([s.getAttribute('aria-live') || 'on', s.textContent]); }).observe(s, { childList: true, characterData: true, subtree: true });
  });
  if (!path) await pick(p, 'momo');
  else { await p.fill('#f-amount', '1500'); await p.locator('#f-amount').blur(); }
  const before = await p.locator('#r-status').textContent();
  await p.evaluate(() => { window.__said = []; });
  await roll(p);
  const after = await p.locator('#r-status').textContent(), said = await p.evaluate(() => window.__said);
  const q = await open(`${oldBase}/${path}`);
  if (!path) await pick(q, 'momo'); else { await q.fill('#f-amount', '1500'); await q.locator('#f-amount').blur(); }
  const fresh = await q.locator('#r-status').textContent();
  await q.context().close();
  ok(`分頁開著跨日（${name}）：狀態文字換成當天的比較結果`, before !== after && after === fresh, `${before}\n      ${after}\n      ${fresh}`);
  ok(`分頁開著跨日（${name}）：換日時不播報`, said.length > 0 && said.every(([live]) => live === 'off'), JSON.stringify(said));
  await p.clock.resume();
  await p.evaluate(() => { window.__said = []; });
  await p.fill('#f-amount', '2500');
  await p.locator('#f-amount').blur();
  await p.clock.runFor(200);
  const next = await p.evaluate(() => window.__said);
  ok(`分頁開著跨日（${name}）：之後的操作照常播報`, next.length === 1 && next[0][0] === 'on' && next[0][1].includes('NT$2,500'), JSON.stringify(next));
  await p.context().close();
}
{
  // 還沒有播報過任何結果的通路頁：換日後狀態文字仍是空的
  const p = await open(`${oldBase}/channels/momo/`, { time: at(EVE, '23:50:00') });
  await roll(p);
  ok('分頁開著跨日：沒有播報過結果的頁面，狀態文字維持空白', (await p.locator('#r-status').textContent()) === '');
  await p.context().close();
}
{
  const site = await (await fetch(`${oldBase}/data/site-data.json`)).json();
  const mine = site.cards.slice(0, 12).map((c) => c.id);
  const line = (p) => p.evaluate(() => document.querySelector('#me-ending')?.textContent || '');
  const p = await open(`${oldBase}/me/`, { time: at(EVE, '23:50:00'), owned: mine });
  await p.waitForSelector('#me-ending');
  await p.click('#me-stored > summary');
  await p.click('#me-clear-game');
  await p.locator('#me-stored > summary').focus();
  const before = await line(p);
  await p.evaluate(() => { window.__sum = document.activeElement; });
  await roll(p);
  const q = await open(`${oldBase}/me/`, { owned: mine });
  await q.waitForSelector('#me-un-0');
  const [a, b] = [await line(p), await line(q)];
  ok('分頁開著跨日（我的羅盤）：到期筆數和當天才打開的一樣', before !== a && a === b, `${before}｜${a}｜${b}`);
  ok('分頁開著跨日（我的羅盤）：焦點、展開的區塊與確認中的問句都沒有被動到', await p.evaluate(() => document.activeElement === window.__sum && window.__sum.isConnected && document.querySelector('#me-stored').open && !!document.querySelector('#me-clear-game-ask')));
  await p.context().close(); await q.context().close();
  // 焦點停在那一句的連結上、換日後那一句不見了
  const r = await open(`${oldBase}/me/`, { time: at(EVE, '23:50:00'), owned: mine });
  await r.locator('#me-ending a').focus();
  await roll(r);
  ok('分頁開著跨日（我的羅盤）：焦點在到期那一句時不會掉回頁首', await r.evaluate(() => { const x = document.activeElement; return x.id === 'me-cards-h' || !!x.closest('#me-ending'); }));
  await r.context().close();
}
{
  const geo = (await fetch(`${oldBase}/data/geo/index.json`)).ok;
  const p = await open(`${oldBase}/${geo ? 'nearby/' : ''}`, { time: at(EVE, '23:50:00') });
  if (geo) {
    const old = () => p.evaluate(() => [...document.querySelectorAll('#n-old')].map((x) => x.textContent));
    const days = (t) => Number(t[0]?.match(/店點資料是 (\d+) 天前的/)?.[1]);
    const t0 = await old();
    await roll(p, shift(day, 60));
    const t1 = await old();
    await roll(p, shift(day, 61));
    const t2 = await old();
    ok('分頁開著跨日（附近）：跨過 35 天門檻補上店點資料的天數，再換日只更新天數', !t0.length && t1.length === 1 && days(t1) > 35 && t2.length === 1 && days(t2) === days(t1) + 1, JSON.stringify([t0, t1, t2]));
  }
  await p.context().close();
}
ok('沒有 JavaScript 錯誤', !errs.length, errs.join('\n'));
await browser.close();
console.log(`${results.filter(Boolean).length}/${results.length} 通過`);
process.exit(results.every(Boolean) ? 0 : 1);
