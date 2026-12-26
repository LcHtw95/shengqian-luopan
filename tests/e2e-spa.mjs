#!/usr/bin/env node
// 單頁版（SPA=1）的實機驗收：node tests/e2e-spa.mjs [baseUrl]
import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/');
const { chromium } = require('playwright');
const base = (process.argv[2] || 'http://localhost:4174').replace(/\/$/, '');
const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const browser = await chromium.launch();
// 既有情境一律從「已經選了不記錄」開始：遊戲化的詢問與通知會落在「只播報一次」「載入時不播報」這些斷言的時間窗裡。
// 遊戲化開著的行為由 tests/e2e-game.mjs 另外驗。
const newCtx = async (options) => {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript(() => { try { if (localStorage.getItem('luopan.game') === null) localStorage.setItem('luopan.game', '{"v":1,"on":false,"notice":1}'); } catch { /* 不能用 localStorage 的頁面（例如 about:blank） */ } });
  return ctx;
};
// 手機寬度的首頁把通路下拉選單與三個勾選框收進「更多選項」：要操作它們之前先展開（已展開、桌機寬度、沒有這顆按鈕時不做事）
const openMore = async (page) => {
  const btn = page.locator('#f-more');
  if (!(await btn.count()) || !(await btn.isVisible())) return;
  if (await page.evaluate(() => document.querySelector('#finder')?.classList.contains('more-open'))) return;
  await btn.click();
};
const ctx = await newCtx({ viewport: { width: 390, height: 844 }, locale: 'zh-TW' });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });

await page.goto(base + '/index.html', { waitUntil: 'networkidle' });
// 首頁的 H1：有輸出店家活動時是活動清單，關著時是原本的查詢頁
const promosOn = (await page.locator('body').getAttribute('data-promos')) === '1';
const H1 = promosOn ? '今天有哪些店家活動' : '消費前先查';
ok('首頁載入', (await page.locator('h1').innerText()).includes(H1));
await openMore(page);
await page.selectOption('#f-channel', 'pxmart');
await page.waitForSelector('#results .result');
ok('首頁查詢', (await page.locator('#results .result').count()) > 0);
// 搜尋依相關程度排序：輸入 line 按 Enter 應選到 LINE Pay
await page.fill('#f-q', 'line');
await page.waitForSelector('#f-suggest [role="option"]');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('#results h2')?.textContent.includes('LINE Pay'), null, { timeout: 3000 }).catch(() => {});
ok('搜尋 line 首選 LINE Pay', (await page.locator('#results h2').first().innerText()).includes('LINE Pay'));

for (const [hash, text] of [['channels', '先選一家店'], ['cards', '資料庫'], ['accounts', '數位帳戶'], ['payments', '行動支付'], ['guides', '攻略'], ['invest', '理財'], ['deadlines', '到期'], ['about', '關於']]) {
  // 「刷哪張卡」（#channels）直接看得到，其餘收在「更多」裡
  if (hash !== 'channels') await page.click('.nav-toggle');
  await page.click(`#site-nav a[href="#${hash}"]`);
  await page.waitForFunction((t) => document.querySelector('h1')?.textContent.includes(t), text);
  ok(`導覽到 #${hash}`, (await page.locator('h1').count()) === 1 && (await page.locator(`#site-nav a[aria-current="page"]`).getAttribute('href')) === '#' + hash);
  ok(`#${hash}：「更多」收合，目前頁面在裡面時按鈕也標示目前位置`, !(await page.locator('#nav-more').isVisible()) && (await page.locator('.nav-toggle').getAttribute('aria-current')) === (hash === 'channels' ? null : 'true'));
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
// hash 就是路由：不是路由的 hash（舊書籤的頁內錨點、不認得的名稱）一律視為首頁，和重新整理時看到的一致。
// 頁內連結本身不會改 hash（見下面「頁內連結不改 hash」）。
await page.goto(base + '/index.html#about', { waitUntil: 'networkidle' });
await page.waitForSelector('#privacy');
await page.evaluate(() => { location.hash = '#main'; });
await page.waitForFunction((t) => document.querySelector('h1')?.textContent.includes(t), H1, { timeout: 3000 }).catch(() => {});
const odd = await page.evaluate(() => ({ h1: document.querySelector('h1').textContent, title: document.title, cur: document.querySelector('#site-nav a[aria-current="page"]')?.getAttribute('href') }));
ok('hash 改成不是路由的名稱時顯示首頁（內容、標題、主選單一致）', odd.h1.includes(H1) && odd.title.startsWith('省錢羅盤') && odd.cur === '#home', JSON.stringify(odd));
await page.evaluate(() => { location.hash = '#home'; });
await page.waitForFunction((t) => document.querySelector('h1')?.textContent.includes(t), H1);
ok('回首頁', (await page.locator('#finder').count()) === 1);
ok('回首頁後只標面板裡的「首頁」，「更多」按鈕不標示目前位置', (await page.locator('#nav-more a[href="#home"]').getAttribute('aria-current')) === 'page' && (await page.locator('.nav-toggle').getAttribute('aria-current')) === null);
ok('回首頁後不顯示「需要 JavaScript」的說明', !(await page.locator('#results').innerText()).includes('需要 JavaScript') && (await page.locator('#results').innerText()).includes('先選一個通路'));
ok('未知路由顯示找不到', await (async () => { await page.evaluate(() => { location.hash = '#cards--no-such-card'; }); await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('找不到')); return true; })());
ok('無橫向捲動', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
ok('未知路由的頁面標題', (await page.title()) === '找不到這個頁面｜省錢羅盤', await page.title());
ok('無 JS 錯誤', errs.length === 0, errs.slice(0, 3).join(' | '));

// 沒有 hash 的首頁 → 點主選單 → 上一頁：內容、標題與主選單標示都要回到首頁
{
  const p = await ctx.newPage();
  await p.goto(base + '/', { waitUntil: 'networkidle' });
  await p.click('.nav-toggle'); // 先打開「更多」，再點外面的主要入口：選單也要收起來
  await p.click('#site-nav a[href="#channels"]');
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('先選一家店'));
  ok('點連結後主選單收合', !(await p.locator('#nav-more').isVisible()) && (await p.locator('.nav-toggle').getAttribute('aria-expanded')) === 'false');
  await p.goBack();
  await p.waitForFunction((t) => document.querySelector('h1')?.textContent.includes(t), H1, { timeout: 3000 }).catch(() => {});
  const st = await p.evaluate(() => ({ hash: location.hash, h1: document.querySelector('h1').textContent, title: document.title, cur: document.querySelector('#site-nav a[aria-current="page"]')?.getAttribute('href') }));
  ok('從無 hash 的首頁出發，上一頁回到首頁', st.hash === '' && st.h1.includes(H1) && st.title.startsWith('省錢羅盤') && st.cur === '#home', JSON.stringify(st));
  await openMore(p);
  await p.selectOption('#f-channel', 'pxmart');
  await p.waitForSelector('#results .result', { timeout: 3000 }).catch(() => {});
  ok('回到首頁後查詢器可用', (await p.locator('#results .result').count()) > 0);
  await p.goForward();
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('先選一家店'), null, { timeout: 3000 }).catch(() => {});
  ok('下一頁可前進', (await p.locator('h1').innerText()).includes('先選一家店'));
  await p.close();
}
// 以不是路由的 hash 載入（頁內錨點或不認得的名稱）：顯示首頁，而且互動要有初始化
for (const h of ['#main', '#nope']) {
  const p = await ctx.newPage();
  await p.goto(base + '/' + h, { waitUntil: 'networkidle' });
  await p.fill('#f-q', '全聯');
  await p.waitForSelector('#f-suggest [role="option"]', { timeout: 3000 }).catch(() => {});
  const sug = await p.locator('#f-suggest [role="option"]').count();
  await openMore(p);
  await p.selectOption('#f-channel', 'pxmart');
  await p.waitForSelector('#results .result', { timeout: 3000 }).catch(() => {});
  ok(`以 ${h} 載入時查詢器可用`, sug > 0 && (await p.locator('#results .result').count()) > 0 && (await p.locator('h1').innerText()).includes(H1));
  await p.close();
}
// 以不是路由的 hash 進站 → 點主選單 → 上一頁：網址回到那個 hash，內容、標題與主選單標示也要回到首頁（重新整理後一樣）
for (const h of ['#main', '#nope']) {
  const p = await ctx.newPage();
  let fetched = 0;
  p.on('request', (r) => { if (r.url().endsWith('/data/pages/home.json')) fetched++; });
  await p.goto(base + '/' + h, { waitUntil: 'networkidle' });
  const first = fetched;
  await p.click('.nav-toggle');
  await p.click('#site-nav a[href="#cards"]');
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('資料庫'));
  await p.goBack();
  await p.waitForFunction((t) => document.querySelector('h1')?.textContent.includes(t), H1, { timeout: 3000 }).catch(() => {});
  const st = await p.evaluate(() => ({ hash: location.hash, h1: document.querySelector('h1').textContent, title: document.title, cur: document.querySelector('#site-nav a[aria-current="page"]')?.getAttribute('href') }));
  await openMore(p);
  await p.selectOption('#f-channel', 'pxmart');
  await p.waitForSelector('#results .result', { timeout: 3000 }).catch(() => {});
  const works = (await p.locator('#results .result').count()) > 0;
  await p.reload({ waitUntil: 'networkidle' });
  ok(`以 ${h} 進站，點連結再按上一頁會回到首頁`, first === 0 && st.hash === h && st.h1.includes(H1) && st.title.startsWith('省錢羅盤') && st.cur === '#home' && works && (await p.locator('h1').innerText()).includes(H1), JSON.stringify({ first, ...st, works }));
  await p.close();
}
// 頁面資料檔載入失敗：畫面說明可以再試一次；網路恢復後再點同一個連結（hash 沒變、不會有 hashchange）或「再試一次」就會載入
{
  const p = await ctx.newPage();
  const quiet = [];
  p.on('console', (m) => quiet.push(m.text()));
  await p.goto(base + '/', { waitUntil: 'networkidle' });
  await p.route('**/data/pages/cards.json', (r) => r.abort());
  await p.click('.nav-toggle');
  await p.click('#site-nav a[href="#cards"]');
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('載入失敗'));
  const failed = await p.evaluate(() => ({ title: document.title, retry: document.querySelector('main a[href="#cards"]')?.textContent, text: document.querySelector('main').innerText }));
  await p.click('.nav-toggle');
  await p.click('#site-nav a[href="#cards"]'); await p.waitForTimeout(400);
  const still = (await p.locator('h1').innerText()).includes('載入失敗');
  await p.unroute('**/data/pages/cards.json');
  await p.click('.nav-toggle');
  await p.click('#site-nav a[href="#cards"]');
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('資料庫'), null, { timeout: 3000 }).catch(() => {});
  const after = await p.evaluate(() => ({ hash: location.hash, h1: document.querySelector('h1').textContent, title: document.title, cur: document.querySelector('#site-nav a[aria-current="page"]')?.getAttribute('href'), focus: document.activeElement.id, cards: document.querySelectorAll('[data-own]').length }));
  ok('頁面載入失敗後，恢復網路再點同一個主選單連結會重新載入', failed.title.startsWith('頁面載入失敗') && failed.retry === '再試一次' && still && after.hash === '#cards' && after.h1.includes('資料庫') && after.title.includes('資料庫') && after.cur === '#cards' && after.focus === 'main' && after.cards > 10, JSON.stringify({ failed: failed.text.replace(/\s+/g, ' ').slice(0, 40), still, after }));
  // 畫面上的「再試一次」連結
  await p.route('**/data/pages/accounts.json', (r) => r.abort());
  await p.evaluate(() => { location.hash = '#accounts'; });
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('載入失敗'));
  await p.unroute('**/data/pages/accounts.json');
  await p.click('main a[href="#accounts"]');
  await p.waitForFunction(() => document.querySelector('h1')?.textContent.includes('數位帳戶'), null, { timeout: 3000 }).catch(() => {});
  ok('頁面載入失敗後，點畫面上的「再試一次」會重新載入', (await p.locator('h1').innerText()).includes('數位帳戶') && (await p.evaluate(() => location.hash)) === '#accounts');
  await p.close();
}
// 沒有 JavaScript、或主要的模組沒有載入成功：單頁版無法換頁，說明不能把人引到走不通的連結
{
  const nojs = await newCtx({ viewport: { width: 390, height: 844 }, locale: 'zh-TW', javaScriptEnabled: false });
  const p = await nojs.newPage();
  await p.goto(base + '/', { waitUntil: 'networkidle' });
  const t1 = await p.locator('#results').innerText();
  ok('無 JS 的單頁版：說明需要 JavaScript 才能換頁，不叫人點下方的連結', t1.includes('這個單頁版需要 JavaScript 才能查詢與換頁') && !t1.includes('請從下方的') && !t1.includes('先選一個通路') && !(await p.locator('#finder').isVisible()), t1.slice(0, 40));
  await nojs.close();
  const p2 = await ctx.newPage();
  const quiet = [];
  p2.on('console', (m) => quiet.push(m.text()));
  await p2.route('**/assets/engine.js', (r) => r.abort());
  await p2.goto(base + '/', { waitUntil: 'networkidle' });
  const t2 = await p2.evaluate(() => ({ js: document.documentElement.classList.contains('js'), text: document.querySelector('#results').innerText, finder: document.querySelector('#finder').offsetParent !== null, nav: document.querySelector('#site-nav a').offsetParent !== null }));
  ok('模組載入失敗的單頁版：收回 js 標記並顯示同一段說明', !t2.js && t2.text.includes('這個單頁版需要 JavaScript') && !t2.finder && t2.nav, JSON.stringify({ ...t2, text: t2.text.slice(0, 24) }));
  await p2.close();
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
  await p.goto(base + '/#channels--momo', { waitUntil: 'networkidle' });
  await p.waitForSelector('#r-card-list .result');
  const ans = (await p.locator('#r-answer').innerText()).replace(/\s+/g, ' ');
  ok('通路頁第一屏有一行答案', ans.includes('估算最高') && ans.includes('約回饋 NT$') && (await p.evaluate(() => document.querySelector('#r-answer').getBoundingClientRect().bottom < innerHeight)), ans);
  await p.click('#r-answer a'); await p.waitForTimeout(900);
  const jump = await p.evaluate(() => ({ hash: location.hash, top: Math.round(document.querySelector('#r-cards').getBoundingClientRect().top), hb: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom), focus: document.activeElement.id }));
  ok('「看排行與條件」捲到排行、網址不變', jump.hash === '#channels--momo' && jump.top >= jump.hb && jump.top < 200 && jump.focus === 'r-cards', JSON.stringify(jump));
  ok('通路頁估算最高只標一張、支付區塊有標題', (await p.locator('#r-card-list .pick').count()) === 1 && (await p.evaluate(() => { const s = document.querySelector('#r-pay'); return !!s.querySelector('h2') && !!s.offsetParent === s.querySelectorAll('.result').length > 0; })));
  // 有店家活動的品牌頁：兩顆頁內連結捲到各自的標題，網址（路由）不變
  if (promosOn) {
    await p.goto(base + '/#channels--pxmart', { waitUntil: 'networkidle' });
    await p.waitForSelector('#r-card-list .result');
    const links = await p.evaluate(() => [...document.querySelectorAll('.p-jump a')].map((a) => a.getAttribute('href')));
    const seen = [];
    for (const to of links) {
      await p.click(`.p-jump a[href="${to}"]`); await p.waitForTimeout(900);
      seen.push(await p.evaluate((sel) => ({ hash: location.hash, top: Math.round(document.querySelector(sel).getBoundingClientRect().top), hb: Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom) }), to));
    }
    ok('品牌頁的「店家活動」「刷哪張卡」捲到標題、網址不變', links.join() === '#promos-h,#r-cards' && seen.every((x) => x.hash === '#channels--pxmart' && x.top >= x.hb && x.top < 200), JSON.stringify(seen));
  }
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
  await openMore(p);
  await p.selectOption('#f-channel', 'pxmart');
  const snap = await p.evaluate(() => window.__snap && window.__snap());
  await p.reload({ waitUntil: 'networkidle' });
  await p.evaluate((d) => window.__ready(d), snap);
  await p.waitForSelector('#results .result', { timeout: 3000 }).catch(() => {});
  restored = await p.locator('#results .result').count();
  ok('單頁版：重新載入後片段可還原查詢器的通路', (await p.locator('#f-channel').inputValue()) === 'pxmart' && restored > 0, JSON.stringify(snap));
  // 還原出通路時「更多選項」要自動展開，否則手機上看不到剛還原的下拉選單
  ok('單頁版：片段還原出通路後自動展開更多選項', (await p.evaluate(() => document.querySelector('#finder').classList.contains('more-open'))) && (await p.locator('#f-channel').isVisible()));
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
