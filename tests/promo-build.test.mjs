// 店家活動的建置與產物（規格 9.4 的 P23 到 P36）：卡片、建置的開與關、產物檢查、渲染預檢、環境變數。
// 瀏覽器端依日期收起與加註的行為在 tests/e2e-promos.mjs；這裡另外測附近清單用的兩個純函式。
// 資料一律用 tests/fixtures/promos/ 的固定資料（合併結果 builtFor 2026-12-24），建置日也固定，不受今天是哪一天影響。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync, mkdirSync, mkdtempSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promoCard, promoCardProblem, promoWhenText, promoStatusText, promoDueText, promoLimitText } from '../src/assets/promo-render.js';
import { nearbyPromoLine, nearbyPromoDetail, nearbyPromoKind, nearbyOnlyText, finderPromos, homeSummary, suggestFilters, suggestBrand, loadPromos, initPromos } from '../src/assets/promos.js';
import { PROMO_TEXT, fill } from '../src/assets/promo-text.js';
import * as core from '../src/assets/promo-core.js';
import { RELATIVE_DAY_WORDS } from '../scripts/promo-config.mjs';
import { checkPromoCard } from '../scripts/check-dist.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = 'tests/fixtures/promos';
const DAY = '2026-12-24';
const fixture = () => JSON.parse(readFileSync(join(root, FIX, 'site/promos.json'), 'utf8'));
const config = JSON.parse(readFileSync(join(root, FIX, 'promos.config.json'), 'utf8'));
// 不讓外面的環境變數影響這裡的建置（清單和既有的建置測試一致）
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SITE_URL|REPO_URL|OUT_DIR|DATA_DIR|LINK_STYLE|SPA|CI|GITHUB_ACTIONS|VERCEL.*|CF_PAGES.*|GEO_DIR|MAP_CONFIG|GAME_CONFIG|GEO_STRICT|CONTACT_URL|SITE_OPERATOR|HOSTING_NAME|PROMO_CONFIG|PROMO_STATE|PROMOS_STRICT|PROMOS_PREVIEW|PROMOS_OFF|BUILD_DATE)$/.test(k)));
const made = [];
after(() => { for (const p of made) rmSync(p, { recursive: true, force: true }); });

const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const htmlFiles = (dir) => walk(dir).filter((f) => f.endsWith('.html'));
const textOf = (html) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const cardsOf = (html) => [...html.matchAll(/<article class="p-card"[\s\S]*?<\/article>/g)].map((m) => m[0]);
const idOf = (card) => card.match(/\sid="([^"]+)"/)[1];
/** 一張卡片展開區裡面／外面的 HTML（收合鈕自己算在外面）。 */
const insideOf = (card) => section(card, /<div class="p-body">[\s\S]*<\/div>/);
const outsideOf = (card) => card.replace(insideOf(card), '');
const section = (html, re) => (html.match(re) || [''])[0];
const brandBlock = (html, ch) => section(html, new RegExp(`<section[^>]*\\sdata-p-brand data-ch="${ch}"[\\s\\S]*?</section>`));

/** 一份帶店家活動合併結果的資料夾：複製站上的資料，再放進固定資料的 site/promos.json（可以先改）。mutate 回傳 null 表示不放這個檔。 */
function dataDir(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-promo-data-'));
  made.push(dir);
  mkdirSync(join(dir, 'site'));
  for (const f of ['channels', 'cards', 'accounts', 'payments', 'merchants', 'invest']) cpSync(join(root, 'data/site', `${f}.json`), join(dir, 'site', `${f}.json`));
  for (const f of ['channels.json', 'freshness.json', 'source-state.json']) if (existsSync(join(root, 'data', f))) cpSync(join(root, 'data', f), join(dir, f));
  const doc = fixture();
  const out = mutate ? mutate(doc) : undefined;
  if (out === null) return dir;
  writeFileSync(join(dir, 'site/promos.json'), typeof out === 'string' ? out : JSON.stringify(out === undefined ? doc : out));
  return dir;
}
let seq = 0;
function buildRaw(env = {}) {
  const name = `dist-test-promo-${process.pid}-${seq++}`;
  made.push(join(root, name));
  const r = spawnSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...baseEnv, OUT_DIR: name, BUILD_DATE: DAY, PROMO_CONFIG: `${FIX}/promos.config.json`, ...env }, encoding: 'utf8' });
  return { name, dir: join(root, name), status: r.status, out: `${r.stdout}${r.stderr}` };
}
function build(env = {}) {
  const b = buildRaw(env);
  assert.equal(b.status, 0, b.out);
  return b;
}
function run(script, args = [], env = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: root, env: { ...baseEnv, PROMO_CONFIG: `${FIX}/promos.config.json`, ...env }, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
/** 兩份建置的 HTML 是否逐字相同（資產版本的 ?v= 不算；檔案清單要一樣）。 */
function sameSite(a, b) {
  const list = (dir) => walk(dir).map((f) => f.slice(dir.length + 1)).sort();
  assert.deepEqual(list(a), list(b));
  for (const rel of list(a).filter((f) => /\.(html|json|xml|txt)$/.test(f))) assert.equal(read(a, rel), read(b, rel), rel);
}

// 開著的建置（有示範店點，所以有地圖與附近清單）與關著的建置各一份，後面的測試共用
const onData = dataDir();
const on = build({ DATA_DIR: onData, GEO_DIR: 'tests/fixtures/geo' });
const off = build({ DATA_DIR: dataDir(() => null), GEO_DIR: 'tests/fixtures/geo' });
const onEnv = { DATA_DIR: onData };
const promosPage = read(on.dir, 'promos/index.html');
const home = read(on.dir, 'index.html');
const pub = JSON.parse(read(on.dir, 'data/promos.json'));
const CTX = { idPrefix: 'p-', heading: 'h3', brandName: '星巴克', today: null };
const rec = (id) => fixture().promos.find((p) => p.id === id);

// ----- 卡片（promoCard） -----

test('卡片：內容、期限、限制、來源齊全，付款限制排最前面，data-* 屬性齊全，靜態輸出不帶狀態用語', () => {
  const p = rec('starbucks-20260701-n5404-mon');
  const html = promoCard(p, CTX);
  assert.match(html, /^<article class="p-card" id="p-starbucks-20260701-n5404-mon" data-promo data-ch="starbucks" data-from="2026-07-01" data-until="2026-12-31" data-eff="2026-12-28" data-weekdays="1" data-dates="" data-timed="0" data-first="2026-12-24" data-checked="2026-12-24" data-method="page" data-confirmed="1" data-pay="1" data-bogo="1">/);
  assert.match(html, /<h3 class="p-title" id="p-starbucks-20260701-n5404-mon_t">週一飲料買一送一（限 uniopen 聯名卡）<\/h3>/);
  assert.match(html, /<p class="p-what"><span class="p-mech">買一送一<\/span>[^<]+/);
  assert.match(html, /\n  <p class="p-line"><span class="p-status" data-p-status><\/span><span class="p-due">每週一，到 12\/28（一）<\/span><\/p>\n/);
  assert.match(html, /<p class="p-when">2026\/7\/1（三）到 12\/31（四），期間內每週一。最後一個適用日是 12\/28（一）<\/p>/);
  assert.match(html, /<ul class="p-facts"><li class="p-how">[^<]+<\/li><li class="p-member">官方沒有寫是否限會員<\/li><li class="p-stores">[^<]+ <a id="p-starbucks-20260701-n5404-mon_l" aria-labelledby="p-starbucks-20260701-n5404-mon_l p-starbucks-20260701-n5404-mon_t" href="https:\/\/www\.starbucks\.com\.tw\/stores\/allevent\/show\.jspx\?n=4982" target="_blank" rel="noopener nofollow">官方門市名單 ↗<\/a><\/li><\/ul>/);
  assert.equal((html.match(/<ul class="p-cond">([\s\S]*?)<\/ul>/)[1].match(/<li>/g) || []).length, p.conditions.length);
  assert.match(html, /<p class="p-src"><a id="p-starbucks-20260701-n5404-mon_s" aria-labelledby="p-starbucks-20260701-n5404-mon_s p-starbucks-20260701-n5404-mon_t" href="https:\/\/www\.starbucks\.com\.tw\/stores\/allevent\/show\.jspx\?n=5404" target="_blank" rel="noopener nofollow">官方來源：星巴克官方活動頁 ↗<\/a><span class="p-checked">內容查核 2026\/12\/24<\/span><\/p>/);
  assert.ok(!html.includes('p-conf'), '信心高、不是圖片來源的不標');
  // 收合鈕：實際條件數，名稱帶標題；細節都在展開區裡
  assert.match(html, new RegExp(`<details class="p-more"><summary id="p-starbucks-20260701-n5404-mon_m" aria-labelledby="p-starbucks-20260701-n5404-mon_m p-starbucks-20260701-n5404-mon_t"><span class="p-more-t">條件 ${p.conditions.length} 項・官方來源</span></summary>`));
  for (const cls of ['p-what', 'p-when', 'p-facts', 'p-cond', 'p-src']) assert.ok(insideOf(html).includes(`class="${cls}"`) && !outsideOf(html).includes(`class="${cls}"`), cls);
  // 付款限制緊接在標題下面，排在活動內容與日期之前；通路名只有首頁區塊才印（其他地方上面已經有品牌小標）
  assert.match(html, /<\/h3>\n  <p class="p-pay">限中國信託 uniopen 聯名卡<\/p>\n  <p class="p-line">/);
  assert.ok(!html.includes('p-shop'));
  assert.match(promoCard(p, { ...CTX, showBrand: true }), /<h3 class="p-title" id="[^"]+"><span class="p-shop">星巴克<\/span>週一飲料/);
  // 官方的原文一律不輸出
  for (const t of [p.source.quote, p.source.title, p.period.text]) assert.ok(!html.includes(t), t);
  assert.deepEqual(checkPromoCard(html, { hosts: ['www.starbucks.com.tw'] }), []);
});

test('卡片：品項兩項以上註明不一定列全（資料最多記 6 項、沒有總項數），只有一項的不加註；建置輸出與瀏覽器端用同一份', () => {
  const what = (items) => promoCard({ ...rec('starbucks-20261202-n5542'), items }, CTX).match(/<p class="p-what"><span class="p-mech">[^<]*<\/span>[^<]*(?:<br>([^<]*))?<\/p>/)[1];
  assert.equal(what([]), undefined);
  assert.equal(what(['熱狗']), '品項：熱狗');
  assert.equal(what(['甲', '乙']), '品項（不一定列全）：甲、乙');
  assert.equal(what(['甲', '乙', '丙', '丁', '戊', '己']), '品項（不一定列全）：甲、乙、丙、丁、戊、己');
  // 建置好的店家活動頁：每一張有品項的卡片都照同一個規則寫
  let some = 0;
  for (const p of pub.promos.filter((x) => x.items?.length)) {
    const line = `<br>${p.items.length > 1 ? '品項（不一定列全）' : '品項'}：${p.items.join('、')}</p>`;
    if (promosPage.includes(`id="p-${p.id}"`)) { some++; assert.ok(promosPage.includes(line), `${p.id}：${line}`); }
  }
  assert.ok(some > 0);
  // 只填一項代表官方只有一項：這是資料規格的約定，畫面才可以不加註
  assert.match(readFileSync(join(root, 'docs/DATA_SCHEMA.md'), 'utf8'), /只填一項代表官方就只有這一項/);
});

test('卡片：官方來源與門市名單連結的名稱帶這張卡片的標題（看得見的字不變），用到的 id 在整頁不重複', () => {
  // 同一個品牌的每張卡片，連結上的字都一樣；名稱由「連結自己＋卡片標題」組成，螢幕閱讀器的連結清單才分得出是哪一筆
  for (const ctx of [CTX, { ...CTX, idPrefix: 'hp-' }, { ...CTX, idPrefix: 'np-', heading: 'h6' }]) {
    for (const p of fixture().promos) {
      const html = promoCard(p, { ...ctx, brandName: '某品牌' });
      const uid = ctx.idPrefix + p.id;
      assert.ok(html.includes(` class="p-title" id="${uid}_t">`), uid);
      const links = [...html.matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)];
      assert.ok(links.length >= 1);
      for (const [, attrs, label] of links) {
        const id = attrs.match(/^id="([^"]+)"/)[1];
        assert.match(id, new RegExp(`^${uid}_[sl]$`));
        assert.ok(attrs.includes(` aria-labelledby="${id} ${uid}_t"`), `${uid}：名稱要以連結自己的文字開頭，再接標題`);
        assert.ok(!/aria-label=|title=/.test(attrs) && label.trim() !== '');
      }
    }
  }
  // 三種前綴在同一頁（首頁：首頁區塊加附近清單）不會撞 id；底線不會出現在活動 id 裡
  const ids = [...home.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.some((id) => /^hp-.+_s$/.test(id)) && fixture().promos.every((p) => !p.id.includes('_')));
  const page = [...promosPage.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(page).size, page.length);
  // 每個 aria-labelledby 指到的 id 都在同一頁
  for (const html of [home, promosPage, read(on.dir, 'channels/starbucks/index.html')]) {
    const have = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    const refs = [...html.matchAll(/<a id="[^"]+" aria-labelledby="([^"]+)"/g)].flatMap((m) => m[1].split(' '));
    assert.ok(refs.length > 0 && refs.every((r) => have.has(r)));
  }
});

test('卡片：只有一種樣式，條件全部列出；收合用不帶 cond 類別的 <details>；標題元素與 id 前綴照 ctx', () => {
  const p = rec('starbucks-20260701-n5404-mon');
  const html = promoCard(p, { ...CTX, idPrefix: 'np-', heading: 'h6' });
  assert.match(html, /^<article class="p-card" id="np-starbucks-20260701-n5404-mon" /);
  assert.match(html, /<h6 class="p-title" id="np-starbucks-20260701-n5404-mon_t">/);
  assert.match(html, new RegExp(`<ul class="p-cond">(<li>[^<]+</li>){${p.conditions.length}}</ul>`));
  assert.equal((html.match(/<details\b/g) || []).length, 1);
  assert.ok(!/<details[^>]*class="[^"]*\bcond\b/.test(html.replace(/p-cond/g, '')) && !/<details[^>]*\sopen/.test(html));
  // 已經拿掉的精簡樣式：帶了 variant 也不會改變輸出
  assert.equal(promoCard(p, { ...CTX, idPrefix: 'np-', heading: 'h6', variant: 'compact' }), html);
  // 沒有條件時不印空的清單，收合鈕也不寫「0 項」
  const none = promoCard({ ...p, conditions: [] }, CTX);
  assert.ok(!none.includes('p-cond') && none.includes('<span class="p-more-t">看內容與官方來源</span>') && !none.includes('0 項'));
  for (const h of [html, none]) assert.deepEqual(checkPromoCard(h, { hosts: ['www.starbucks.com.tw'] }), []);
});

test('卡片：固定資料的每一張，收合時都看得到條件數、可信度短標與對應的限制', () => {
  for (const p of fixture().promos) {
    const html = promoCard(p, { ...CTX, brandName: '某品牌' });
    assert.deepEqual(checkPromoCard(html), [], p.id);
    const out = textOf(outsideOf(html));
    const sum = textOf(section(html, /<summary[\s\S]*?<\/summary>/));
    assert.ok(sum.startsWith(p.conditions.length ? `條件 ${p.conditions.length} 項・官方來源` : '看內容與官方來源'), p.id);
    assert.equal(sum.includes('依活動圖'), p.source.method === 'image', p.id);
    assert.equal(sum.includes('未複核'), p.confirmed !== true, p.id);
    if (p.payLimit) assert.ok(out.includes(p.payLimit), p.id);
    if (p.howLimit) assert.ok(out.includes(p.howLimit), p.id);
    if (p.needsMembership === true) assert.ok(out.includes(p.memberNote) || /會員|卡友|憑卡/.test(p.payLimit || ''), p.id);
    if (['excludes', 'listed'].includes(p.storeScope.type)) assert.ok(out.includes('有門市限制'), p.id);
    if (!p.payLimit) assert.ok(textOf(section(html, /<p class="p-limit">[^<]*<\/p>/)).length > 0, `${p.id}：沒有付款限制時一定有一行說明`);
  }
});

test('promoLimitText：會員、怎麼買、門市、只有付款限制、都沒有', () => {
  const base = { ...rec('starbucks-20261202-n5542'), payLimit: null, howLimit: null, needsMembership: null, memberNote: null, storeScope: { type: 'unstated', note: null, listUrl: null }, conditions: ['第一條', '第二條'] };
  const t = (extra) => promoLimitText({ ...base, ...extra });
  const member = { needsMembership: true, memberNote: '金卡會員' };
  // 一、限會員：沒寫「限」的補上，已經寫的不重複
  assert.equal(t(member), '限金卡會員');
  assert.equal(t({ ...member, memberNote: '只限 App 會員' }), '只限 App 會員');
  // 二、怎麼買才算：原文照印；同時有好幾種時全部寫出來
  assert.equal(t({ howLimit: '限內用' }), '限內用');
  assert.equal(t({ ...member, howLimit: '限內用', storeScope: { type: 'excludes', note: '機場不參加', listUrl: null } }), '限金卡會員；限內用；有門市限制');
  // 三、門市：排除名單與指定名單都算
  for (const type of ['excludes', 'listed']) assert.equal(t({ storeScope: { type, note: '看名單', listUrl: null } }), '有門市限制');
  // 四、只有付款限制：它自己在標題下面，這裡不重複；付款限制已經講到要會員卡時，會員那一項也不重複
  assert.equal(t({ payLimit: '限聯名卡' }), '');
  assert.equal(t({ ...member, payLimit: '限聯名卡' }), '限金卡會員');
  assert.equal(t({ ...member, payLimit: '需憑卡' }), '');
  // 只有付款限制、條件裡有「只買一件也付同樣的錢」這種會多花錢的：補上那一條
  assert.equal(t({ payLimit: '需憑卡', conditions: ['有卡才適用', '要一次拿兩件才划算：只買一件也是付同樣的錢'] }), '要一次拿兩件才划算：只買一件也是付同樣的錢');
  // 五、四種都沒有：印條件第一條；連條件也沒有就照實說官方沒有寫，官方寫明的不能說沒寫
  assert.equal(t({}), '第一條');
  assert.equal(t({ conditions: [] }), '官方沒有寫會員與門市限制');
  assert.equal(t({ conditions: [], needsMembership: false }), `${PROMO_TEXT.card.memberOpen}；${PROMO_TEXT.card.storesUnstated}`);
  assert.equal(t({ conditions: [], storeScope: { type: 'all', note: null, listUrl: null } }), `${PROMO_TEXT.card.memberUnstated}；${PROMO_TEXT.card.storesAll}`);
  // 六、會讓人多花錢的條件排在後面也先印；說明本站怎麼分筆的那種不當成限制（全聯抗漲專區的寫法）
  const filing = '同一頁另有 6 項比較晚開始，另外列一筆';
  assert.equal(t({ conditions: [filing, '部分品項標的是買一送一的平均價，只買一件不是那個價'] }), '部分品項標的是買一送一的平均價，只買一件不是那個價');
  assert.equal(t({ conditions: [filing, '數量有限'] }), '數量有限');
  assert.equal(t({ conditions: [filing] }), filing, '只有這一條時照印，不能說官方沒有寫');
  // 七、howLimit 沒填、條件裡寫了限實體門市（康是美滿千折 150 的寫法）：補在最前面，再接原本的第一條；已經填了就不重複
  const conds = ['排除品項很多，以門市結帳為準', '限實體門市；商品數量以門市現貨為準'];
  assert.equal(t({ conditions: conds }), '限實體門市；排除品項很多，以門市結帳為準');
  assert.equal(t({ conditions: [conds[1]] }), conds[1]);
  assert.equal(t({ ...member, conditions: conds }), '限金卡會員；限實體門市');
  assert.equal(t({ payLimit: '限聯名卡', conditions: conds }), '限實體門市');
  assert.equal(t({ howLimit: '限實體門市', conditions: conds }), '限實體門市');
  assert.equal(t({ conditions: ['限大杯；數量有限'] }), '限大杯；數量有限', '不是在哪裡買的限制，不拆開');
});

test('promoDueText：收合時的到期日只有絕對日期；跨年帶年份，指定星期與日期說清楚', () => {
  const base = rec('starbucks-20261202-n5542');
  const t = (extra) => promoDueText({ ...base, ...extra });
  assert.equal(t({}), '到 12/28（一）');
  assert.equal(t({ validUntil: '2027-01-03' }), '到 2027/1/3（日）', '和起始日不同年');
  assert.equal(t({ validFrom: null }), '到 2026/12/28（一）', '沒有起始日就帶年份');
  assert.equal(t({ weekdays: [2] }), '每週二，到 12/22（二）', '最後一個適用日，不是期間的最後一天');
  assert.equal(t({ weekdays: [1, 3], validUntil: null, ongoing: true }), '每週一、週三，官方沒寫結束日');
  assert.equal(promoDueText(rec('cosmed-20261215-id2999')), '只有指定日期，最後 12/29（二）');
  assert.equal(promoDueText(rec('starbucks-20261224-n5601')), '12/24（四）當天');
  assert.equal(promoDueText(rec('starbucks-ongoing-n2313')), '官方沒寫結束日');
  assert.equal(t({ period: { basis: 'year-inferred' } }), '到 12/28（一）（日期有註記）');
  assert.equal(t({ period: { basis: 'stated', hasAlt: true } }), '到 12/28（一）（日期有註記）');
  assert.equal(t({ onDates: ['2027-05-01'] }), '', '一天都不適用時畫不出來');
  for (const p of fixture().promos) for (const w of RELATIVE_DAY_WORDS) assert.ok(!promoDueText(p).includes(w), p.id);
});

test('卡片：期限的各種寫法（單日、沒有結束日、只有結束日、跨年、指定日期、年份與月份是推定的）', () => {
  assert.equal(promoWhenText(rec('starbucks-20261224-n5601')), '2026/12/24（四）當天');
  assert.equal(promoWhenText(rec('starbucks-ongoing-n2313')), '2023/1/1（日）起，官方沒有寫結束日');
  assert.equal(promoWhenText(rec('mos-20261201-id1091-hotdog')), '2026/12/1（二）到 2027/1/3（日）');
  assert.equal(promoWhenText(rec('cosmed-20261215-id2999')), '2026/12/15（二）到 12/29（二），只有這幾天：12/15（二）、12/22（二）、12/29（二）');
  assert.equal(promoWhenText(rec('pxmart-20261203-lt-e07d55')), '2026/12/3（四）到 12/31（四），期間內每週四');
  assert.match(promoWhenText(rec('pxmart-20261225-bb-20261225-5d0e11')), /^2026\/12\/25（五）到 12\/30（三）。官方沒寫年份/);
  const base = rec('starbucks-20261202-n5542');
  assert.equal(promoWhenText({ ...base, validFrom: null }), fill(PROMO_TEXT.card.whenUntilOnly, { until: '2026/12/28（一）' }));
  assert.ok(promoWhenText({ ...base, period: { ...base.period, basis: 'month-only' } }).endsWith(`。${PROMO_TEXT.card.noteMonthOnly}`));
  assert.ok(promoWhenText({ ...base, period: { ...base.period, alt: { text: '12/2–12/30' } } }).endsWith(`。${PROMO_TEXT.card.noteAlt}`));
  assert.ok(promoWhenText({ ...base, period: { basis: 'stated', hasAlt: true } }).endsWith(`。${PROMO_TEXT.card.noteAlt}`), '送到瀏覽器的那一份只有 hasAlt');
  // 沒有結束日加指定星期：不印「最後一個適用日」
  assert.equal(promoWhenText({ ...rec('starbucks-ongoing-n2313'), weekdays: [1, 3] }), '2023/1/1（日）起，官方沒有寫結束日，期間內每週一、週三');
  // 每一種寫法都不含相對日期
  for (const p of fixture().promos) for (const w of RELATIVE_DAY_WORDS) assert.ok(!promoWhenText(p).includes(w), `${p.id} ${w}`);
});

test('卡片：會員與門市的說法、圖片來源與還沒複核的標示、PDF 來源的連結文字', () => {
  const base = rec('starbucks-20261202-n5542');
  assert.match(promoCard({ ...base, needsMembership: false }, CTX), new RegExp(`<li class="p-member">${PROMO_TEXT.card.memberOpen}</li>`));
  assert.match(promoCard(rec('cosmed-20261215-id2999'), { ...CTX, brandName: '康是美' }), /<li class="p-member">限金卡會員<\/li>/);
  assert.match(promoCard({ ...base, storeScope: { type: 'all', note: null, listUrl: null } }, CTX), new RegExp(`<li class="p-stores">${PROMO_TEXT.card.storesAll}</li>`));
  const hotdog = promoCard(rec('mos-20261201-id1091-hotdog'), { ...CTX, brandName: '摩斯漢堡' });
  assert.match(hotdog, /data-method="image" data-confirmed="0"/);
  assert.match(hotdog, new RegExp(`<p class="p-conf"><span>${PROMO_TEXT.card.confImage}</span><span>${PROMO_TEXT.card.confUnconfirmed}</span></p>`));
  assert.match(hotdog, /data-timed="1"[\s\S]*<p class="p-line"><span class="p-status" data-p-status><\/span><span class="p-time">每天 10:30 以後<\/span>・<span class="p-due">/);
  assert.match(hotdog, /<span class="p-tag">依活動圖・未複核<\/span><\/summary>/);
  const tea = promoCard(rec('mos-20261216-id1091-tea'), { ...CTX, brandName: '摩斯漢堡' });
  assert.match(tea, new RegExp(`<p class="p-conf"><span>${PROMO_TEXT.card.confImage}</span></p>`));
  assert.match(promoCard({ ...base, source: { ...base.source, confidence: 'medium' } }, CTX), /<p class="p-conf"><span>已讀官方頁面，部分條件待複核<\/span><\/p>/);
  assert.match(promoCard({ ...base, source: { ...base.source, confidence: 'medium' } }, CTX), /<span class="p-tag">部分待複核<\/span><\/summary>/);
  assert.match(promoCard({ ...base, source: { ...base.source, confidence: 'low' } }, CTX), /<span class="p-tag">待確認<\/span><\/summary>/);
  assert.ok(!promoCard(base, CTX).includes('p-tag'), '文字頁面、信心高、已複核的不標');
  assert.match(promoCard({ ...base, source: { ...base.source, method: 'pdf' } }, CTX), /官方來源：星巴克官方文件（PDF） ↗/);
  assert.match(promoCard({ ...base, source: { ...base.source, url: 'https://www.starbucks.com.tw/dm/2026.pdf?x=1' } }, CTX), /官方來源：星巴克官方文件（PDF） ↗/);
});

test('卡片：資料不齊就整張不畫（寧可不顯示），並說得出原因', () => {
  const base = rec('starbucks-20261202-n5542');
  assert.equal(promoCardProblem(base), '');
  const bad = [
    [{ ...base, source: { ...base.source, url: 'http://www.starbucks.com.tw/x' } }, /官方來源/],
    [{ ...base, source: { ...base.source, url: 'javascript:alert(1)' } }, /官方來源/],
    [{ ...base, source: { ...base.source, verifiedAt: null } }, /內容查核日/],
    [{ ...base, mechanic: 'mystery' }, /mechanic/],
    [{ ...base, title: ' ' }, /標題/],
    [{ ...base, validFrom: null, validUntil: null }, /起始日/],
    [{ ...base, validUntil: null, ongoing: false }, /結束日/],
    [{ ...base, validFrom: '2026-12-29' }, /晚於/],
    [{ ...base, weekdays: [8] }, /weekdays/],
    [{ ...base, onDates: ['2027-02-01'] }, /沒有任何一天適用/],
    [{ ...base, needsMembership: true, memberNote: null }, /memberNote/],
    [{ ...base, needsMembership: undefined }, /needsMembership/],
    [{ ...base, storeScope: { type: 'excludes', note: null, listUrl: null } }, /storeScope/],
    [{ ...base, storeScope: { type: 'listed', note: '只有這幾家', listUrl: 'http://x.tw/list' } }, /listUrl/],
    [{ ...base, storeScope: undefined }, /storeScope/],
    [{ ...base, channelId: undefined }, /channelId/],
    [{ ...base, id: 'Bad Id' }, /id/],
    [{ ...base, firstSeenAt: undefined }, /第一次收錄/],
    [{ ...base, timeText: 19 }, /timeText/],
    [{ ...base, conditions: [1, 2] }, /conditions/],
    [null, /不是物件/],
  ];
  for (const [p, why] of bad) {
    assert.match(promoCardProblem(p), why);
    assert.equal(promoCard(p, CTX), '');
  }
  assert.equal(promoCard(base, { ...CTX, brandName: '' }), '', '沒有通路名就寫不出官方來源的連結文字');
});

test('卡片：資料裡的 HTML 一律跳脫', () => {
  const base = rec('starbucks-20261202-n5542');
  const html = promoCard({ ...base, title: '<img src=x onerror=alert(1)>', summary: '"><script>alert(1)</script>', items: ['<b>粗</b>'], conditions: ['a & b', '<i>斜</i>'], howLimit: '<u>x</u>', timeText: '<s>晚上</s>' }, { ...CTX, brandName: '<星巴克>' });
  assert.ok(html && !/<(img|script|b|i|u|s)[ >]/.test(html));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;') && html.includes('a &amp; b') && html.includes('官方來源：&lt;星巴克&gt;官方活動頁'));
});

test('卡片：帶著某一天畫的時候填狀態用語（五種），已結束的帶 hidden', () => {
  const at = (id, today, extra = {}) => promoCard({ ...rec(id), ...extra }, { ...CTX, today });
  const status = (html) => html.match(/<span class="p-status" data-p-status>([^<]*)<\/span>/)[1];
  assert.equal(status(at('starbucks-20261202-n5542', DAY)), '今天在期間內');
  assert.equal(status(at('starbucks-ongoing-n2313', DAY)), '今天有時段限制');
  assert.match(at('starbucks-ongoing-n2313', DAY), /今天有時段限制<\/span><span class="p-time">每天 19:00 之後<\/span>/, '時段緊接在狀態後面，只印一次');
  assert.equal(at('starbucks-ongoing-n2313', DAY).split('每天 19:00 之後').length, 2);
  assert.equal(status(at('starbucks-20260701-n5404-mon', DAY)), '今天不在適用日，下次 12/28（一）');
  assert.equal(status(at('pxmart-20261225-bb-20261225-5d0e11', DAY)), '12/25（五）開始');
  const ended = at('starbucks-20261224-n5601', '2026-12-25');
  assert.equal(status(ended), '');
  assert.match(ended, /data-confirmed="1" hidden>/);
  assert.ok(!/ hidden>/.test(at('starbucks-20261224-n5601', DAY).split('\n')[0]));
  // 收錄時還沒開始的：靜態頁寫起始日，帶著某一天畫的不寫（狀態已經講了）
  const later = { source: { ...rec('starbucks-20261202-n5542').source, verifiedAt: '2026-12-01' } };
  assert.match(at('starbucks-20261202-n5542', null, later), /<span class="p-from" data-p-from>12\/2（三）起・<\/span><span class="p-due">/);
  assert.ok(!at('starbucks-20261202-n5542', DAY, later).includes('p-from') && !at('starbucks-20261202-n5542', null).includes('p-from'));
  assert.equal(promoStatusText('offday', { next: null }), '');
  // 帶日期畫的卡片交給產物檢查時要說明不是靜態頁
  assert.deepEqual(checkPromoCard(at('starbucks-20261202-n5542', DAY), { hosts: ['www.starbucks.com.tw'], static: false }), []);
  assert.match(checkPromoCard(at('starbucks-20261202-n5542', DAY)).join('｜'), /狀態用語（\[data-p-status\]）必須是空的/);
});

test('checkPromoCard：少任何一樣就指出來', () => {
  const html = promoCard(rec('starbucks-20260701-n5404-mon'), CTX);
  const hosts = ['www.starbucks.com.tw'];
  const expect = (mutated, why, ctx = { hosts }) => assert.match(checkPromoCard(mutated, ctx).join('｜'), why);
  expect(html.replace(/<h3 class="p-title"[^>]*>[\s\S]*?<\/h3>/, ''), /少了標題/);
  expect(html.replace(/ aria-labelledby="[^"]+_s [^"]+"/, ''), /連結的名稱沒有帶這張卡片的標題/);
  expect(html.replace(/(<h3 class="p-title") id="[^"]+"/, '$1'), /連結的名稱沒有帶這張卡片的標題/);
  expect(html.replace(/<p class="p-when">[\s\S]*?<\/p>/, ''), /少了期限/);
  expect(html.replace(/<li class="p-member">[^<]*<\/li>/, ''), /少了會員說明/);
  expect(html.replace(/<li class="p-stores">[\s\S]*?<\/li>/, ''), /少了門市說明/);
  expect(html.replace(/<p class="p-src">[\s\S]*?<\/p>/, ''), /少了官方來源/);
  expect(html.replace('href="https://www.starbucks.com.tw/stores/allevent/show.jspx?n=5404"', 'href="http://www.starbucks.com.tw/x"'), /https/);
  expect(html, /主機不在這個品牌的白名單裡/, { hosts: ['www.example.com'] });
  expect(html.replace(/<p class="p-pay">[^<]*<\/p>/, ''), /data-pay="1" 的卡片沒有 \.p-pay/);
  expect(html.replace(/(<p class="p-pay">[^<]*<\/p>)([\s\S]*?)(<p class="p-when">)/, '$2$1$3'), /緊接在標題/);
  expect(html.replace(' data-pay="1"', ''), /沒有 data-pay="1"/);
  expect(html.replace('每週一刷', 'undefined 每週一刷'), /字面的 undefined/);
  expect(html.replace('data-until="2026-12-31"', 'data-until="null"'), /字面的 null/);
  expect(html.replace('每週一刷', 'NaN 每週一刷'), /字面的 NaN/);
  for (const w of RELATIVE_DAY_WORDS) expect(html.replace('每週一刷', `${w}每週一刷`), /相對日期用語/);
  expect(html.replace('<p class="p-what">', '<p class="p-what"><img src="a.png">'), /卡片裡有圖片/);
  expect(html.replace('<p class="p-what">', '<p class="p-what" style="color:red">'), /行內樣式/);
  expect(html.replace('<ul class="p-cond">', '<details class="cond"></details><ul class="p-cond">'), /cond 類別/);
  expect(promoCard(rec('mos-20261216-id1091-tea'), { ...CTX, brandName: '摩斯漢堡' }).replace(/<p class="p-conf">[\s\S]*?<\/p>/, ''), /圖片來源的卡片沒有標示/, { hosts: ['www.mos.com.tw'] });
  // 收合時看得到的三件事：條件數、可信度短標、四種限制
  expect(html.replace(/條件 \d+ 項/, '條件 1 項'), /收合鈕寫的是「條件 1 項・官方來源」，實際有 \d+ 項條件/);
  expect(html.replace(/<li>(?=[^<]*<\/li><\/ul>)[^<]*<\/li>/, ''), /實際有 \d+ 項條件/);
  expect(html.replace('<details class="p-more">', '<details class="p-more" open>'), /正好有一個預設收合的/);
  expect(html.replace(/ aria-labelledby="[^"]+_m [^"]+"/, ''), /收合鈕的名稱沒有帶這張卡片的標題/);
  expect(html.replace('；有門市限制', ''), /有門市限制，收合時看不到/);
  expect(html.replace(/<p class="p-limit">[^<]*<\/p>/, ''), /有怎麼買才算的限制（[^）]+），收合時看不到/);
  expect(html.replace(/<span class="p-due">[^<]*<\/span>/, ''), /\.p-due 必須在收合時看得到/);
  const tea = promoCard(rec('mos-20261216-id1091-tea'), { ...CTX, brandName: '摩斯漢堡' });
  expect(tea.replace(/<span class="p-tag">[^<]*<\/span>/, ''), /圖片來源的卡片，收合時沒有「依活動圖」/, {});
  const dog = promoCard(rec('mos-20261201-id1091-hotdog'), { ...CTX, brandName: '摩斯漢堡' });
  expect(dog.replace('依活動圖・未複核', '依活動圖'), /還沒複核的卡片，收合時沒有「未複核」/, {});
  const mid = promoCard({ ...rec('starbucks-20261202-n5542'), source: { ...rec('starbucks-20261202-n5542').source, confidence: 'medium' } }, CTX);
  expect(mid.replace(/<span class="p-tag">[^<]*<\/span>/, ''), /可信度的說明有 1 句，收合時看得到的短標（\.p-tag）有 0 個/);
  const gold = promoCard(rec('cosmed-20261215-id2999'), { ...CTX, brandName: '康是美' });
  expect(gold.replace(/<p class="p-limit">[^<]*<\/p>/, '<p class="p-limit">限實體門市</p>'), /有會員限制（[^）]+），收合時看不到/, {});
  expect(gold.replace(/<p class="p-limit">[^<]*<\/p>/, ''), /收合時沒有任何限制或條件的說明/, {});
  expect('<div>不是卡片</div>', /不是完整的活動卡片/);
});

// ----- 開著的建置（P23、P29 到 P31） -----

/** 主選單：看得見的入口、「更多」裡的三組，以及每個連結的開頭標籤（依畫面順序）。 */
function navOf(html) {
  const nav = html.match(/<nav id="site-nav"[^>]*>([\s\S]*?)<\/nav>/)[1];
  const at = nav.indexOf('<div class="nav-more">');
  const names = (part) => [...part.matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)].map((m) => textOf(m[1]));
  return {
    main: names(nav.slice(0, at)),
    groups: nav.slice(at).split('<div class="nav-group"').slice(1).map((g) => [textOf(g.match(/<p id="[^"]*">([^<]*)<\/p>/)[1]), ...names(g)]),
    items: nav.match(/<a [^>]*>/g),
  };
}
const MORE = [['卡片與帳戶', '信用卡', '行動支付', '數位帳戶', '到期清單'], ['學怎麼省', '攻略', '理財'], ['本站', '首頁', '我的羅盤', '關於']];

test('P23 開著：有店家活動頁與 data/promos.json、每頁 body 有 data-promos、主選單四個入口（店家活動｜附近｜刷哪張卡｜更多），其餘分三組收在更多裡', () => {
  assert.ok(existsSync(join(on.dir, 'promos/index.html')) && existsSync(join(on.dir, 'data/promos.json')));
  assert.ok(!Object.hasOwn(JSON.parse(read(on.dir, 'data/site-data.json')), 'promos'));
  for (const f of htmlFiles(on.dir)) {
    const html = readFileSync(f, 'utf8');
    assert.match(html, /<body[^>]* data-promos="1"/, f);
    const nav = navOf(html);
    assert.deepEqual(nav.main, ['店家活動', '附近', '刷哪張卡'], f);
    assert.deepEqual(nav.groups, MORE, f);
    assert.equal(nav.items.filter((a) => /class="js-only"/.test(a)).length, 1, '沒有 JavaScript 時只有「我的羅盤」看不見');
    assert.match(nav.items[0], /href="[^"]*promos\/"/);
    assert.match(nav.items[1], /^<a href="(?:[^"#]*nearby\/|\.\/)"(?: aria-current="page")?>/);
    assert.match(nav.items[2], /href="[^"]*channels\/"/);
    // 所在頁收在「更多」裡時，按鈕也標示目前位置；同一時間最多一個連結是目前頁面
    const cur = nav.items.findIndex((a) => a.includes('aria-current="page"'));
    assert.ok(nav.items.filter((a) => a.includes('aria-current="page"')).length <= 1, f);
    assert.equal(/<button class="nav-toggle"[^>]* aria-current="true"/.test(html), cur > 2 && f !== join(on.dir, 'index.html'), f);
    if (f === join(on.dir, 'index.html')) assert.match(nav.items[cur], /^<a href="\.\/" aria-current="page">/, '首頁只標面板裡的「首頁」，不標「更多」按鈕');
  }
  // 通路清單：有列出活動的品牌，磁磚上多一行小字；沒有的、關著的都沒有
  const tiles = read(on.dir, 'channels/index.html');
  const tile = (ch) => textOf(tiles.match(new RegExp(`<a class="tile" href="[^"]*${ch}/">([\\s\\S]*?)</a>`))[1]);
  assert.match(tiles, /<h1>刷哪張卡：先選一家店<\/h1>/);
  for (const b of pub.brands) assert.equal(tile(b.channel).endsWith('有店家活動'), b.count > 0, b.channel);
  assert.equal((tiles.match(/有店家活動/g) || []).length, pub.brands.filter((b) => b.count > 0).length);
  assert.ok(!read(off.dir, 'channels/index.html').includes('有店家活動'));
  assert.match(promosPage, /<a href="\.\/" aria-current="page">店家活動<\/a>|<a href="[^"]*" aria-current="page">店家活動<\/a>/);
  // 送到瀏覽器的資料：用這次的建置日，不帶官方原文與整理過程的欄位
  assert.equal(pub.builtFor, DAY);
  assert.equal(pub.promos.length, 19);
  for (const p of pub.promos) {
    assert.deepEqual(Object.keys(p.period).sort(), ['basis', 'hasAlt']);
    assert.deepEqual(Object.keys(p.source).sort(), ['confidence', 'method', 'url', 'verifiedAt']);
    for (const k of ['hold', 'withdrawnAt', 'supersedes', 'sourceKey']) assert.ok(!Object.hasOwn(p, k), k);
    assert.equal(promoCardProblem(p), '', `${p.id} 在瀏覽器端也畫得出來`);
  }
  assert.deepEqual(pub.brands.map((b) => `${b.channel}:${b.state}:${b.count}`), ['starbucks:ok:4', 'louisa:ok:0', 'seven-eleven:stale:0', 'mos:ok:2', 'pxmart:ok:8', 'cosmed:ok:5', 'hilife:off:0', 'familymart:off:0', 'costco:off:0']);
  // sitemap：多一頁，lastmod 是已上架紀錄裡最新的內容查核日
  const newest = fixture().promos.map((p) => p.source.verifiedAt).sort().pop();
  assert.match(read(on.dir, 'sitemap.xml'), new RegExp(`<loc>[^<]*/promos/</loc><lastmod>${newest}</lastmod>`));
  // 產物檢查通過
  const chk = run('scripts/check-dist.mjs', [on.name], onEnv);
  assert.equal(chk.status, 0, chk.out);
});

test('店家活動頁：品牌順序、卡片順序、沒列出來的照實說、全站空狀態預先印好', () => {
  // 有收錄的品牌一家一段；不收錄的併成一段，依原因分行，舊的錨點還在
  const offBrands = config.brands.filter((b) => b.tier === 'off').map((b) => b.channel);
  assert.deepEqual([...promosPage.matchAll(/<section class="p-brand" id="p-b-([a-z0-9-]+)"/g)].map((m) => m[1]), config.brands.map((b) => b.channel).filter((c) => !offBrands.includes(c)));
  const offBlock = section(promosPage, /<section id="p-off">[\s\S]*?<\/section>/);
  assert.match(offBlock, /<h2>這 3 個品牌請直接看官網<\/h2>\s*<p>本站沒有收錄，不代表沒有活動。<\/p>/);
  assert.deepEqual([...offBlock.matchAll(/<li data-off="[^"]+"><strong>([^<]+)<\/strong><span>(.*?)<\/span><\/li>/g)].map((m) => `${m[1]}：${[...m[2].matchAll(/<a id="p-b-([a-z0-9-]+)" href="https:\/\/[^"]+" target="_blank" rel="noopener nofollow">/g)].map((x) => x[1]).join('、')}`),
    ['官網擋下自動讀取：hilife', '本站連不到活動頁：familymart', '官方條款禁止自動蒐集：costco']);
  assert.ok(promosPage.indexOf(offBlock) < promosPage.indexOf('<details class="more" id="p-more">'), '不在收合區裡');
  // 卡片 19 張，id 都是 p- 開頭、不重複；品牌內的順序是 sortBoard（當天適用的在前、快結束的更前面、沒寫結束日的排這一組最後；還沒開始與當天不適用的在後）
  const cards = cardsOf(promosPage);
  assert.equal(cards.length, 19);
  assert.equal(new Set(cards.map(idOf)).size, 19);
  assert.deepEqual(cardsOf(brandBlock(promosPage, 'starbucks')).map(idOf), ['p-starbucks-20261224-n5601', 'p-starbucks-20261202-n5542', 'p-starbucks-ongoing-n2313', 'p-starbucks-20260701-n5404-mon']);
  assert.equal(idOf(cardsOf(brandBlock(promosPage, 'pxmart')).pop()), 'p-pxmart-20261225-bb-20261225-5d0e11');
  const note = (ch) => textOf(section(brandBlock(promosPage, ch), /<p class="p-brand-note" data-p-listed>[\s\S]*?<\/p>/));
  assert.equal(note('starbucks'), '4 項・12/24 對照過官網。另有 1 項讀不準沒列。星巴克官方活動入口 ↗');
  assert.equal(note('pxmart'), '8 項・12/24 對照過官網。另有 2 項讀不準沒列、2 項沒有列出（每個品牌最多列 8 項）、3 則新公告還沒整理。全聯福利中心官方活動入口 ↗');
  assert.equal(note('cosmed'), '5 項・12/24 對照過官網。', '沒有沒列出來的就不接官方入口');
  // 列出 0 項的品牌：沒有別的要交代時寫「沒有符合收錄條件的活動」，接官方入口
  assert.equal(textOf(section(brandBlock(promosPage, 'louisa'), /<p class="p-brand-note" data-p-none>[\s\S]*?<\/p>/)), '12/22 對照過官網，沒有符合收錄條件的活動。路易莎官方活動入口 ↗');
  // 有卡片的品牌也預先印好一張都不剩時的說明（帶 hidden，瀏覽器端收完卡片後切換）
  assert.match(brandBlock(promosPage, 'starbucks'), /<p class="p-brand-note" data-p-none hidden>12\/24 對照過官網。另有 1 項讀不準沒列。<a href="https:\/\/www\.starbucks\.com\.tw\/stores\/allevent\.jspx"/);
  assert.match(promosPage, /<p id="p-empty" class="muted" hidden>目前沒有收錄到期限內的店家活動。<\/p>/);
  // 篩選鈕只在有 JavaScript 時顯示；狀態列是 live region
  assert.match(promosPage, /<div id="p-filter" class="js-only" role="group" aria-label="顯示範圍">/);
  assert.deepEqual([...promosPage.matchAll(/<button type="button" class="btn-ghost" id="p-f-([a-z]+)" data-show="([a-z]+)" aria-pressed="(true|false)">(.*?) <span data-p-n><\/span><\/button>/g)].map((m) => `${m[1]}/${m[2]}/${m[3]}/${textOf(m[4])}`),
    ['all/all/true/全部', 'today/today/false/今天在期間內', 'bogo/bogo/false/買一送一', 'soon/soon/false/快結束']);
  assert.match(promosPage, /<p id="p-status" role="status" aria-live="polite">[^<]+<\/p><button type="button" class="btn-ghost" id="p-f-reset" hidden>看全部<\/button>/);
  assert.match(promosPage, /<h1>店家活動<\/h1>\s*<p id="p-caveat" class="notice">以官方公告與門市現場為準。沒標出限制，不代表沒有限制，請點開看條件。<\/p>/);
  // 品牌跳轉列：有收錄的品牌加件數（收著沒列的寫原因，不寫 0），最後是沒收錄的那一段；每一個都指得到同一頁的東西
  const jump = section(promosPage, /<nav id="p-brands" aria-label="跳到品牌">[\s\S]*?<\/nav>/);
  assert.deepEqual([...jump.matchAll(/<a href="#([^"]+)">(.*?)<\/a>/g)].map((m) => `${m[1]}：${textOf(m[2])}`),
    ['p-b-starbucks：星巴克 4', 'p-b-louisa：路易莎 0', 'p-b-seven-eleven：7-ELEVEN 待對照', 'p-b-mos：摩斯漢堡 2', 'p-b-pxmart：全聯福利中心 8', 'p-b-cosmed：康是美 5', 'p-off：沒收錄 3']);
  for (const m of jump.matchAll(/href="#([^"]+)"/g)) assert.ok(promosPage.includes(` id="${m[1]}"`), m[1]);
  // 每個有收錄的品牌都連到「在這家店刷哪張卡」，指到通路頁的排行
  for (const b of pub.brands.filter((x) => x.state !== 'off')) {
    assert.match(brandBlock(promosPage, b.channel), new RegExp(`<a class="p-to-cards" aria-label="在這家店刷哪張卡：${b.name}" href="[^"]*channels/${b.channel}/#r-cards">在這家店刷哪張卡`));
    assert.match(read(on.dir, `channels/${b.channel}/index.html`), /id="r-cards"/);
  }
  // 頁底收合區：收錄範圍、怎麼整理與原本完整的提醒都還在
  const about = promosPage.slice(promosPage.indexOf('<details class="more" id="p-more">'));
  assert.match(about, /^<details class="more" id="p-more">\s*<summary>收錄範圍與整理方式<\/summary>/);
  for (const w of ['商品可能提前售完，個別門市可能沒有參加', '沒有合作或贊助關係', '多數和你用哪張卡、哪種支付無關']) assert.ok(textOf(about).includes(w), w);
  for (const id of ['p-intro', 'p-asof', 'promo-coverage', 'promo-method']) assert.ok(about.includes(`id="${id}"`), id);
});

test('P29 每個有卡片的區塊都有預設看得見的說明；開著的品牌有三段預先印好的說明，收起用的那段帶官方入口', () => {
  const nojs = `<p class="p-nojs" data-p-nojs>這份清單產生於 2026/12/24，已結束的活動可能還在，請看每一筆的日期。</p>`;
  assert.ok(promosPage.includes(nojs));
  assert.ok(!/<noscript>/.test(promosPage));
  for (const b of pub.brands.filter((x) => x.state === 'ok' || x.state === 'suspect')) {
    const channel = read(on.dir, `channels/${b.channel}/index.html`);
    assert.ok(section(channel, /<section id="promos"[\s\S]*?<\/section>/).includes(nojs), b.channel);
    for (const block of [brandBlock(promosPage, b.channel), brandBlock(channel, b.channel)]) {
      assert.match(block, /<p class="p-aging"( hidden)?>這些活動最後一次對照官網清單是 \d{4}\/\d{1,2}\/\d{1,2}，之後沒能再確認。出門前請先點官方來源。<\/p>/);
      assert.match(block, /<p class="p-stale" hidden>[^<]+的活動自 \d{4}\/\d{1,2}\/\d{1,2} 之後沒能對照官網，先收起來。<a href="https:\/\/[^"]+" target="_blank" rel="noopener nofollow">[^<]+官方活動入口 ↗<\/a><\/p>/);
      assert.match(block, /<p class="p-suspect" hidden>\d{4}\/\d{1,2}\/\d{1,2} 讀到的[^<]+官網活動清單和前一次差很多，本站還沒確認。出門前請先點官方來源。<\/p>/);
      assert.match(block, /data-reconciled="\d{4}-\d{2}-\d{2}" data-state="ok" data-aging="2" data-hide="4" data-note-days="14" data-hide-days="21"/);
    }
  }
  // 建置當下就成立的說明直接顯示（沒有 JavaScript 的人也看得到）：路易莎 12/22 對照，到 12/24 已經兩天
  assert.match(brandBlock(promosPage, 'louisa'), /<p class="p-aging">這些活動最後一次對照官網清單是 2026\/12\/22/);
  assert.match(brandBlock(promosPage, 'starbucks'), /<p class="p-aging" hidden>/);
  // 從沒對照過的品牌：收起，沒有卡片，有官方入口
  const seven = brandBlock(promosPage, 'seven-eleven');
  assert.match(seven, /data-reconciled="" data-state="stale"/);
  assert.match(seven, /<p class="p-stale">7-ELEVEN的活動還沒有對照過官網，先不列。<a href="https:\/\/www\.7-11\.com\.tw\/special\/newsList\.aspx"/);
  assert.equal(cardsOf(seven).length, 0);
  // 靜態頁的卡片：狀態用語是空的，沒有相對日期
  for (const f of htmlFiles(on.dir)) for (const c of cardsOf(readFileSync(f, 'utf8'))) assert.match(c, /<span class="p-status" data-p-status><\/span>/);
});

test('P30 品牌頁：活動在 H1 下面、查詢器與排行之前，有兩顆頁內連結；不收錄與 0 項的品牌只有一行說明；設定檔沒有的通路完全不變', () => {
  const star = read(on.dir, 'channels/starbucks/index.html');
  const order = (html, list) => { const pos = list.map((s) => html.indexOf(s)); assert.ok(pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])), list.map((s, i) => `${s} ${pos[i]}`).join('、')); };
  order(star, ['<h1>星巴克：<span class="nb">店家活動與刷卡回饋</span></h1>', '<nav class="p-jump"', '<section id="promos"', '<h2>刷哪張卡</h2>', 'id="pending-note"', 'id="r-answer"', 'id="finder"', 'id="r-cards"', 'id="r-pay"', '<section class="merchant">']);
  assert.match(star, /<title>星巴克的店家活動與刷卡回饋｜省錢羅盤<\/title>/);
  assert.match(star, /<meta name="description" content="星巴克自己辦的門市活動與期限，/);
  // 兩顆頁內連結；項數由瀏覽器端填，靜態頁不印數字
  const jump = section(star, /<nav class="p-jump"[\s\S]*?<\/nav>/);
  assert.match(jump, /<a href="#promos">店家活動<span data-p-jump><\/span>/);
  assert.match(jump, /<a href="#r-cards">刷哪張卡</);
  assert.ok(!/\d/.test(textOf(jump)));
  const block = section(star, /<section id="promos"[\s\S]*?<\/section>/);
  assert.match(block, /<section id="promos" class="p-brand" data-p-brand data-ch="starbucks" data-reconciled="2026-12-24" data-state="ok"/);
  assert.match(block, /<h2 id="promos-h">星巴克的店家活動<\/h2>/);
  const said = textOf(block);
  assert.ok(said.includes('4 項・12/24 對照過官網。另有 1 項讀不準沒列。') && said.includes(PROMO_TEXT.brand.caveat));
  assert.ok(said.indexOf(PROMO_TEXT.brand.caveat) < said.indexOf('官方來源'), '提醒在卡片之前');
  assert.deepEqual(cardsOf(block).map(idOf), cardsOf(brandBlock(promosPage, 'starbucks')).map(idOf));
  assert.ok(block.trimEnd().endsWith(`<p class="muted small" data-p-listed>${PROMO_TEXT.brand.channelNote}</p>\n</section>`));
  // 活動的內容查核日算進這一頁的更新日
  const map = read(on.dir, 'sitemap.xml');
  const mod = map.match(/channels\/starbucks\/<\/loc><lastmod>([^<]*)/)?.[1] ?? map.match(/channels\/starbucks\/<\/loc>\s*<lastmod>([^<]*)/)?.[1];
  const checked = fixture().promos.filter((p) => p.channelId === 'starbucks').map((p) => p.source.verifiedAt).sort().at(-1);
  assert.ok(mod >= checked, `${mod} ${checked}`);
  // 沒有收錄：H1 維持以刷卡為主，下面一行說明與官方入口，沒有頁內連結
  const costcoPage = read(on.dir, 'channels/costco/index.html');
  const costco = section(costcoPage, /<section id="promos"[\s\S]*?<\/section>/);
  assert.match(costco, /data-state="off"/);
  assert.match(costco, /<p class="p-brand-note">本站沒有收錄好市多 Costco的活動，不代表沒有活動。<a href="https:\/\/www\.costco\.com\.tw\/" target="_blank" rel="noopener nofollow">好市多 Costco官方活動入口 ↗<\/a><\/p>/);
  assert.equal(cardsOf(costco).length, 0);
  order(costcoPage, ['<h1>好市多 Costco：刷哪張、怎麼付回饋較高</h1>', '<section id="promos"', 'id="finder"', 'id="r-cards"']);
  // 對照得到、但沒有符合收錄條件的活動
  const louisaPage = read(on.dir, 'channels/louisa/index.html');
  assert.ok(textOf(section(louisaPage, /<section id="promos"[\s\S]*?<\/section>/)).includes('12/22 對照過官網，沒有符合收錄條件的活動。路易莎官方活動入口 ↗'));
  order(louisaPage, ['<h1>路易莎：刷哪張、怎麼付回饋較高</h1>', '<section id="promos"', 'id="finder"']);
  for (const html of [costcoPage, louisaPage]) assert.ok(!html.includes('class="p-jump"') && !/<(h1|title)>[^<]*的?店家活動/.test(html));
  // 設定檔沒有的通路：除了主選單、共用檔的版本與查詢器的字，和關著的建置相同
  const mainOf = (html) => html.match(/<main[\s\S]*<\/main>/)[0].replace(/\?v=[0-9a-f]+/g, '').replace('要去哪家店？', '要去哪裡消費？').replace('例如：星巴克、全聯、蝦皮', '例如：全聯、蝦皮、高鐵');
  for (const ch of ['carrefour', 'momo', 'mcdonalds']) assert.equal(mainOf(read(on.dir, `channels/${ch}/index.html`)), mainOf(read(off.dir, `channels/${ch}/index.html`)), ch);
  // 類別頁（例如超商）不是品牌，沒有這一段
  for (const f of htmlFiles(join(on.dir, 'channels'))) if (/channels\/cat-/.test(f)) assert.ok(!readFileSync(f, 'utf8').includes('id="promos"'), f);
});

test('P31 收錄範圍：一品牌一列、不收錄的寫原因與官方入口、兩句聲明、每個品牌最多列幾項跟著設定值', () => {
  const cov = section(promosPage, /<section id="promo-coverage">[\s\S]*?<\/section>/);
  const rows = [...cov.matchAll(/<tr><th scope="row">([^<]*)<\/th><td>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>(?:<span data-p-cov="[a-z0-9-]+">)?([^<]*)(?:<\/span>)?<\/td><td>(<a href="https:\/\/[^"]+"[^>]*>[^<]*<\/a>)<\/td><\/tr>/g)];
  assert.equal(rows.length, config.brands.length);
  assert.deepEqual(rows.map((r) => `${r[1]}｜${r[3]}｜${r[4]}`).slice(0, 3), ['星巴克｜2026/12/24｜4', '路易莎｜2026/12/22｜0', '7-ELEVEN｜還沒有對照過｜0']);
  const offRows = rows.filter((r) => r[2].endsWith('本站沒有收錄'));
  assert.deepEqual(offRows.map((r) => r[2]), ['官網的防護擋下自動讀取，本站沒有收錄', '活動內容放在本站更新環境連不到的網域，本站沒有收錄', '官方使用條款明文禁止自動化蒐集，本站沒有收錄']);
  for (const r of offRows) assert.equal(`${r[3]}${r[4]}`, '——');
  // 兩個短欄位帶欄名（窄螢幕把一列疊成一塊時當小標用）
  assert.equal((cov.match(/<td data-label="最後對照">/g) || []).length, config.brands.length);
  assert.equal((cov.match(/<td class="num" data-label="目前項數">/g) || []).length, config.brands.length);
  assert.match(cov, /<thead><tr><th scope="col">品牌<\/th><th scope="col">收錄方式<\/th><th scope="col">最後對照<\/th><th scope="col">目前項數<\/th><th scope="col">官方活動入口<\/th><\/tr><\/thead>/);
  assert.ok(textOf(cov).includes('沒有列在這裡的品牌，本站還沒有研究。沒收錄不代表沒有活動。每個品牌最多列 8 項。'));
  assert.ok(textOf(cov).includes('列在這裡只表示本站讀得到它公開的官網，不代表品牌同意或和本站有任何合作。'));
  assert.ok(textOf(section(promosPage, /<p id="p-intro">[\s\S]*?<\/p>/)).includes('沒有合作或贊助關係'));
  // 怎麼整理的：固定文案，數字由設定值帶入；有地圖時才寫地圖上有幾個通路
  const method = textOf(section(promosPage, /<section id="promo-method">[\s\S]*?<\/section>/));
  assert.ok(method.includes('大約每 7 天重新確認一次') && method.includes('滿 14 天沒有重新確認的會加註，滿 21 天的不列'));
  // 「能自動讀取」只算這次對照得到的品牌：設定成自動對照的有 6 個，其中 7-ELEVEN 從沒對照成功，不算
  assert.equal(config.brands.filter((b) => b.tier === 'auto').length, 6);
  assert.match(method, /地圖上的 \d+ 個通路裡，目前只有 5 個品牌能自動讀取/);
  // 「目前項數」包在帶通路 id 的元素裡，瀏覽器端收起卡片或整個品牌之後跟著改；不收錄的品牌是破折號、沒有這個元素
  assert.deepEqual([...cov.matchAll(/<td class="num" data-label="目前項數"><span data-p-cov="([a-z0-9-]+)">(\d+)<\/span><\/td>/g)].map((m) => `${m[1]}:${m[2]}`),
    ['starbucks:4', 'louisa:0', 'seven-eleven:0', 'mos:2', 'pxmart:8', 'cosmed:5']);
  assert.equal((cov.match(/<td class="num" data-label="目前項數">—<\/td>/g) || []).length, 3);
  // 把設定值改成 5：文案跟著變（每個品牌最多列幾項寫在合併結果裡）
  const five = build({ DATA_DIR: dataDir((doc) => { doc.perBrandPublished = 5; }) });
  const page5 = read(five.dir, 'promos/index.html');
  assert.ok(textOf(page5).includes('每個品牌最多列 5 項。') && !textOf(page5).includes('最多列 8 項'));
  assert.ok(/另有[^。]*2 項沒有列出（每個品牌最多列 5 項）/.test(textOf(brandBlock(page5, 'pxmart'))));
  // 這份建置沒有地圖：不印「地圖上的幾個通路」那一句，其餘照常
  const method5 = textOf(section(page5, /<section id="promo-method">[\s\S]*?<\/section>/));
  assert.ok(!method5.includes('地圖上的') && method5.includes('沒列不代表沒有活動'));
  assert.equal(run('scripts/check-dist.mjs', [five.name], { DATA_DIR: dirname(dirname(join(five.dir, 'x'))) }).status, 0);
});

test('首頁區塊：整段與每張卡片預設隱藏，候選沒有限定付款方式與還沒複核的，帶所屬品牌的對照日與狀態', () => {
  const block = section(home, /<section id="home-promos"[\s\S]*?<\/section>/);
  assert.match(block, /^<section id="home-promos" class="p-home" data-p-home data-aging="2" data-hide="4" data-note-days="14" data-hide-days="21" hidden>/);
  assert.match(block, /<h2>今天在期間內的活動<\/h2>/);
  assert.ok(block.indexOf(PROMO_TEXT.home.lead) > block.lastIndexOf('</article>'), '說明在清單下方');
  // 空狀態要說為什麼：上面的項數含未複核與限卡的，只說「沒有」會互相矛盾
  assert.match(block, /<p id="home-promos-empty" hidden>今天沒有可以列在這裡的活動：這裡只列最近對照過官網、已複核、沒有限定付款方式的，其他請看全部。<\/p>/);
  const cards = cardsOf(block);
  assert.ok(cards.length >= 6 && cards.length <= 16, `${cards.length}`);
  for (const c of cards) {
    assert.match(c, /^<article class="p-card" id="hp-[a-z0-9-]+" data-promo [^>]* data-confirmed="1"(?: data-bogo="1")? data-reconciled="2026-12-24" data-state="ok" hidden>/);
    assert.ok(!c.includes('data-pay='), idOf(c));
    assert.match(c, /<h3 class="p-title" id="hp-[a-z0-9-]+_t">/);
  }
  const ids = cards.map(idOf);
  // 建置日、隔天、後天各自會用到的正好都在：每家最多 2 張（同一家先列比較快結束的），總共最多 8 張
  const want = new Set([0, 1, 2].flatMap((d) => {
    const day = core.addDays(DAY, d);
    const lists = pub.brands.map((b) => core.sortBoard(pub.promos.filter((p) => p.channelId === b.channel && core.homeEligible(p, { state: b.state, reconciledAt: b.reconciledAt }, day, { ...pub.fresh, agingDays: 9, hideDays: 10 })
      && core.brandFreshness(b.reconciledAt, DAY, pub.fresh) === 'fresh'), day).slice(0, 2));
    return [...lists.map((l) => l[0]), ...lists.map((l) => l[1])].filter(Boolean).slice(0, 8).map((p) => `hp-${p.id}`);
  }));
  assert.deepEqual([...ids].sort(), [...want].sort());
  for (const id of ['hp-starbucks-20261202-n5542', 'hp-starbucks-20261224-n5601', 'hp-mos-20261216-id1091-tea', 'hp-cosmed-20261225-id3205']) assert.ok(ids.includes(id), id);
  // 限卡、還沒複核、內容查核過久、品牌已經兩天沒對照的不在
  for (const id of ['hp-starbucks-20260701-n5404-mon', 'hp-mos-20261201-id1091-hotdog', 'hp-cosmed-20261201-id3150']) assert.ok(!ids.includes(id), id);
  // 位置：H1、當天項數、品牌格、活動清單、「看全部」，再來才是查詢器、附近、常用通路；任務條在最底
  const list = ['<h1>今天有哪些店家活動</h1>', '<p id="p-today">', '<nav id="p-home-brands" aria-label="有活動的品牌">', 'id="home-promos"', 'id="home-promos-all"', '<h2>查一家店：活動與刷哪張卡</h2>', 'id="finder"', 'id="nearby"', '<h2>常用通路</h2>', '<h2>快到期的優惠</h2>', '<summary>刷卡回饋怎麼算、怎麼排</summary>', '本站不放辦卡導流連結、不收推薦佣金', 'id="g-strip"'].map((s) => home.indexOf(s));
  assert.ok(list.every((p, i) => p > 0 && (i === 0 || p > list[i - 1])), list.join(','));
  assert.match(home, /<title>省錢羅盤｜店家活動與刷卡回饋，出門前先查<\/title>/);
  for (const re of [/<meta name="description" content="([^"]*)"/, /<meta property="og:description" content="([^"]*)"/, /<meta name="claude:search" content="([^"]*)"/, /<meta property="og:image:alt" content="([^"]*)"/]) {
    const t = home.match(re)[1];
    assert.ok(/門市活動|店家活動/.test(t) && t.search(/門市活動|店家活動/) < t.search(/卡/), t);
    assert.ok(!/最新|所有店家/.test(t), t);
  }
  // 沒有 JavaScript 時：提醒句、不印項數的品牌格、「看全部」按鈕都看得到（都不在隱藏的那一段裡）
  assert.match(home, /<p id="p-today">品牌自己辦的門市活動。以官方公告與門市現場為準。<\/p>/);
  const tiles = section(home, /<nav id="p-home-brands"[\s\S]*?<\/nav>/);
  assert.deepEqual([...tiles.matchAll(/<a class="tile" href="\.\/channels\/([a-z0-9-]+)\/#promos"><span>[^<]+<\/span><small data-p-tile="\1">([^<]*)<\/small><\/a>/g)].map((m) => `${m[1]}:${m[2]}`), ['starbucks:', 'louisa:', 'seven-eleven:待對照', 'mos:', 'pxmart:', 'cosmed:']);
  assert.ok(!home.includes('<noscript>'));
  assert.match(home, /<\/section>\n<p id="home-promos-all"><a class="btn" href="\.\/promos\/"><span data-p-all>看全部店家活動<\/span>/);
  // 每家最多幾張、總共幾張：手機與桌機一樣，不再另外收起
  for (const f of ['src/assets/style.css', 'src/assets/promos.js']) assert.ok(!/p-rest|home-promos-more|HOME_NARROW/.test(readFileSync(join(root, f), 'utf8')), f);
  // 查詢器知道哪些通路在設定檔裡；收錄數量移到關於頁
  assert.match(home, /<form class="finder compact" id="finder" data-channel="" data-promo-ch="starbucks louisa seven-eleven mos pxmart cosmed [a-z -]+" novalidate>/);
  assert.ok(!home.includes('id="stat-rules"') && read(on.dir, 'about/index.html').includes('id="stat-rules"'));
});

test('首頁的常用通路不重複品牌格已經有的品牌；開關關著時照舊全部都列', () => {
  const ids = (html) => [...section(html, /<h2>常用通路<\/h2>[\s\S]*?<\/ul>/).matchAll(/<a class="tile" href="\.\/channels\/([a-z0-9-]+)\/">/g)].map((m) => m[1]);
  const all = ids(read(off.dir, 'index.html'));
  assert.deepEqual(all, ['pxmart', 'seven-eleven', 'costco', 'momo', 'shopee', 'ubereats', 'thsr', 'cpc', 'japan', 'agoda', 'insurance-premium', 'netflix']);
  const brands = [...section(home, /<nav id="p-home-brands"[\s\S]*?<\/nav>/).matchAll(/data-p-tile="([a-z0-9-]+)"/g)].map((m) => m[1]);
  // 收著沒列的（7-ELEVEN）品牌格上也有，一樣不重複；沒收錄的（好市多）品牌格上沒有，照列
  assert.ok(brands.includes('seven-eleven') && !brands.includes('costco'));
  assert.deepEqual(ids(home), all.filter((id) => !brands.includes(id)));
  assert.equal(ids(home).length, 10);
});

test('關著的首頁：查詢器在最上面的舊順序與舊標題，沒有新版面的任何一塊', () => {
  const html = read(off.dir, 'index.html');
  const pos = ['<h1>消費前先查：刷哪張、怎麼付比較划算</h1>', '要去哪裡消費？', 'id="nearby"', 'id="g-strip"', '<h2>常用通路</h2>', 'id="stat-rules"', '<h2>21 天內到期</h2>', '<h2>這個站怎麼幫你省</h2>'].map((s) => html.indexOf(s));
  assert.ok(pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])), pos.join(','));
  assert.match(html, /<title>省錢羅盤｜消費前先查：信用卡與行動支付回饋比較<\/title>/);
  for (const w of ['店家活動', 'p-home-brands', 'home-promos-all', 'data-promo-ch', 'p-today', 'id="find"']) assert.ok(!html.includes(w), w);
  const mos = read(off.dir, 'channels/mos/index.html');
  assert.ok(mos.includes('<h1>摩斯漢堡：刷哪張、怎麼付回饋較高</h1>') && !mos.includes('p-jump') && !mos.includes('店家活動'));
  assert.ok(!read(off.dir, 'about/index.html').includes('stat-rules'));
});

test('關於頁多一項：店家活動怎麼保持最新（數字由設定值帶入），原本「複查」那一項不動', () => {
  const about = read(on.dir, 'about/index.html');
  assert.match(about, /都標在該筆資料上。<\/li>\n  <li><strong>店家活動：<\/strong>本站設計為每天對照已收錄品牌官網的活動清單/);
  const item = textOf(section(about, /<li><strong>店家活動：<\/strong>[\s\S]*?<\/li>/));
  assert.ok(item.includes('大約每 7 天重新確認一次') && item.includes('14 天') && item.includes('21 天') && item.includes('都寫在店家活動頁'));
  assert.ok(!/即時|每天逐筆比對/.test(item));
});

test('P32 到期清單頁與首頁的 21 天到期區不含店家活動（和關著的建置相同）', () => {
  const main = (html) => html.match(/<main[\s\S]*<\/main>/)[0];
  assert.equal(main(read(on.dir, 'deadlines/index.html')), main(read(off.dir, 'deadlines/index.html')));
  // 首頁那一區：開著時標題不同、只列 3 組，每一組都要是關著的那一份裡原有的
  const soon = (html, h) => section(html, new RegExp(`<h2>${h}<\\/h2>[\\s\\S]*?<\\/section>`));
  const rows = (html) => (html.match(/<li data-live-row[\s\S]*?<\/li>/g) || []).map((x) => x.replace(/ hidden>/, '>'));
  const mine = soon(home, '快到期的優惠');
  const all = rows(soon(read(off.dir, 'index.html'), '21 天內到期'));
  for (const row of rows(mine)) assert.ok(all.includes(row), row);
  assert.match(home, /<section data-live-group="hide" data-live-window="21" data-live-buffer="30" data-live-max="3">/);
  assert.ok((mine.match(/<li data-live-row[^>]*>/g) || []).filter((t) => !t.includes(' hidden')).length <= 3);
  for (const p of fixture().promos) assert.ok(!read(on.dir, 'deadlines/index.html').includes(p.title) && !mine.includes(p.title), p.id);
});

// ----- 關著的建置（P24） -----

test('P24 關著的四種情況（enabled 是 false、全站暫停、PROMOS_OFF=1、沒有合併結果）：什麼都不輸出，而且彼此逐字相同', () => {
  const variants = {
    'enabled 是 false': build({ DATA_DIR: dataDir((doc) => { doc.enabled = false; }), GEO_DIR: 'tests/fixtures/geo' }),
    '全站暫停': build({ DATA_DIR: dataDir((doc) => { doc.paused = true; }), GEO_DIR: 'tests/fixtures/geo' }),
    'PROMOS_OFF=1': build({ DATA_DIR: onData, GEO_DIR: 'tests/fixtures/geo', PROMOS_OFF: '1' }),
    '沒有合併結果': off,
  };
  for (const [name, b] of Object.entries(variants)) {
    assert.ok(!existsSync(join(b.dir, 'promos')) && !existsSync(join(b.dir, 'data/promos.json')), name);
    assert.ok(!b.out.includes('店家活動警告'), `${name}：正常的關閉不印警告`);
    for (const f of htmlFiles(b.dir)) {
      const html = readFileSync(f, 'utf8');
      for (const w of ['data-promos', 'id="home-promos"', 'id="promos"', 'class="p-card"', 'data-p-brand', 'data-p-nojs', 'home-promos-all', 'p-jump']) assert.ok(!html.includes(w), `${name} ${f} ${w}`);
      const nav = navOf(html);
      assert.deepEqual(nav.main, ['附近', '刷哪張卡'], f); // 只少「店家活動」一項
      assert.deepEqual(nav.groups, MORE, f);
      assert.equal(nav.items.filter((a) => /class="js-only"/.test(a)).length, 1);
    }
    assert.ok(!read(b.dir, 'about/index.html').includes('店家活動'), name);
    assert.ok(!read(b.dir, 'sitemap.xml').includes('/promos/'), name);
    sameSite(b.dir, off.dir);
  }
  const chk = run('scripts/check-dist.mjs', [off.name]);
  assert.equal(chk.status, 0, chk.out);
});

// ----- 產物檢查（P25 到 P28） -----

test('P25 到 P28 check-dist：卡片缺一樣、付款限制沒排第一、首頁混進限卡的、狀態用語不是空的、相對日期、圖片、官方原文外流，都擋下來', () => {
  const expectFail = (rel, mutate, pattern) => {
    const p = join(on.dir, rel);
    const before = readFileSync(p, 'utf8');
    const after = mutate(before);
    assert.notEqual(after, before, `${rel}：測試用的改動沒有生效`);
    writeFileSync(p, after);
    try {
      const r = run('scripts/check-dist.mjs', [on.name], onEnv);
      assert.equal(r.status, 1, `應該被擋下：${pattern}`);
      assert.match(r.out, pattern);
    } finally { writeFileSync(p, before); }
  };
  const first = (html, fn) => { const c = cardsOf(html).find((x) => x.includes('data-pay="1"')); return html.replace(c, fn(c)); };
  // P25
  expectFail('promos/index.html', (s) => first(s, (c) => c.replace(/<p class="p-src">[\s\S]*?<\/p>/, '')), /promos\/index\.html：活動卡片 p-starbucks-20260701-n5404-mon：少了官方來源/);
  expectFail('promos/index.html', (s) => first(s, (c) => c.replace(/<li class="p-member">[^<]*<\/li>/, '')), /少了會員說明/);
  expectFail('promos/index.html', (s) => first(s, (c) => c.replace(/<p class="p-when">[\s\S]*?<\/p>/, '')), /少了期限/);
  expectFail('channels/starbucks/index.html', (s) => first(s, (c) => c.replace('show.jspx?n=5404', 'show.jspx?n=5404').replace('https://www.starbucks.com.tw/stores/allevent/show.jspx?n=5404', 'https://evil.example.com/x')), /連結的主機不在這個品牌的白名單裡：evil\.example\.com/);
  expectFail('promos/index.html', (s) => s.replace(/(<article class="p-card" id="p-mos-20261216-id1091-tea"[\s\S]*?)<p class="p-conf">[\s\S]*?<\/p>/, '$1'), /圖片來源的卡片沒有標示/);
  expectFail('promos/index.html', (s) => first(s, (c) => c.replace('每週一刷', 'null 每週一刷')), /字面的 null/);
  // P26
  expectFail('promos/index.html', (s) => first(s, (c) => c.replace(/(<p class="p-pay">[^<]*<\/p>)([\s\S]*?)(<p class="p-when">)/, '$2$1$3')), /\.p-pay 必須緊接在標題/);
  // 首頁的卡片要寫出是哪一家
  expectFail('index.html', (s) => s.replace(/(<article class="p-card" id="hp-starbucks-20261202-n5542"[\s\S]*?)<span class="p-shop">[^<]*<\/span>/, '$1'), /#home-promos 的卡片標題沒有寫通路名（hp-starbucks-20261202-n5542）/);
  expectFail('index.html', (s) => s.replace(/(<article class="p-card" id="hp-starbucks-20261202-n5542"[\s\S]*?<span class="p-shop">)[^<]*/, '$1路易莎'), /#home-promos 的卡片標題沒有寫通路名/);
  expectFail('index.html', (s) => s.replace(/(<article class="p-card" id="hp-starbucks-20261202-n5542"[^>]*) data-reconciled/, '$1 data-pay="1" data-reconciled'), /#home-promos 不得有限定付款方式的卡片/);
  expectFail('index.html', (s) => s.replace(/(<article class="p-card" id="hp-starbucks-20261202-n5542"[^>]*)data-confirmed="1"/, '$1data-confirmed="0"'), /#home-promos 不得有還沒複核的卡片/);
  expectFail('index.html', (s) => s.replace(/(<section id="home-promos"[^>]*) hidden>/, '$1>'), /#home-promos 在靜態頁必須是隱藏的/);
  // P27
  expectFail('promos/index.html', (s) => s.replace('<span class="p-status" data-p-status></span>', '<span class="p-status" data-p-status>今天在期間內</span>'), /靜態頁的狀態用語/);
  expectFail('channels/starbucks/index.html', (s) => first(s, (c) => c.replace('每週一刷', '明天起每週一刷')), /相對日期用語「明天」/);
  // 收合時看得到的三件事
  expectFail('promos/index.html', (s) => first(s, (c) => c.replace(/條件 \d+ 項/, '條件 9 項')), /收合鈕寫的是「條件 9 項・官方來源」/);
  expectFail('promos/index.html', (s) => s.replace(/(<article class="p-card" id="p-mos-20261216-id1091-tea"[\s\S]*?)<span class="p-tag">[^<]*<\/span>/, '$1'), /p-mos-20261216-id1091-tea：圖片來源的卡片，收合時沒有「依活動圖」/);
  expectFail('channels/starbucks/index.html', (s) => first(s, (c) => c.replace('；有門市限制', '')), /有門市限制，收合時看不到/);
  // 資料的信心不是「高」：說明與短標一起不見也擋得下來（光看卡片看不出來，要對照資料）
  const half = pub.promos.find((p) => p.source.confidence !== 'high' && p.source.method !== 'image' && p.confirmed);
  if (half) expectFail('promos/index.html', (s) => { const c = cardsOf(s).find((x) => x.includes(`id="p-${half.id}"`)); return s.replace(c, c.replace(/<span class="p-tag">[^<]*<\/span>/, '').replace(/<p class="p-conf">[\s\S]*?<\/p>/, '')); }, /資料的信心不是「高」/);
  // 卡片自己前後一致、卻和資料不同：少一條條件（連條件數一起改）、條件的字被改掉、短標與說明換成另一種、付款限制被改掉
  const card1 = (s, id, f) => { const c = cardsOf(s).find((x) => x.includes(`id="p-${id}"`)); return s.replace(c, f(c)); };
  const many = pub.promos.find((p) => p.conditions.length >= 2);
  expectFail('promos/index.html', (s) => card1(s, many.id, (c) => c.replace(/<li>[^<]*<\/li><\/ul>(?=\s*<p class="p-src">)/, '</ul>').replace(`條件 ${many.conditions.length} 項`, `條件 ${many.conditions.length - 1} 項`)), /條件和資料不同：卡片 \d+ 條、資料 \d+ 條/);
  expectFail('promos/index.html', (s) => card1(s, many.id, (c) => c.replace(/<li>[^<]*<\/li><\/ul>(?=\s*<p class="p-src">)/, '<li>無</li></ul>')), /第 \d+ 條的字不一樣/);
  if (half) for (const to of ['依活動圖', '待確認']) expectFail('promos/index.html', (s) => card1(s, half.id, (c) => c.replace('部分待複核</span>', `${to}</span>`)), new RegExp(`可信度短標是「${to}」，依資料應該是「部分待複核」`));
  const paid = pub.promos.find((p) => p.payLimit);
  expectFail('promos/index.html', (s) => card1(s, paid.id, (c) => c.replace(/<p class="p-pay">[^<]*</, '<p class="p-pay">限某張卡<')), /付款限制（\.p-pay）是「限某張卡」/);
  // 沒有收錄的品牌要看得到、有原因與官方入口
  expectFail('promos/index.html', (s) => s.replace('<strong>官方條款禁止自動蒐集</strong>', ''), /沒有收錄的 costco 少了原因或官方入口連結/);
  expectFail('promos/index.html', (s) => s.replace(/<a id="p-b-hilife"[\s\S]*?<\/a>/, ''), /沒有收錄的 hilife 不在/);
  // P28
  expectFail('promos/index.html', (s) => s.replace('<h2>星巴克</h2>', '<h2>星巴克</h2><img src="../assets/og.png" alt="">'), /星巴克|starbucks/);
  expectFail('promos/index.html', (s) => s.replace('<p id="p-asof">', `<p>${rec('starbucks-20261202-n5542').source.quote}</p><p id="p-asof">`), /出現了 starbucks-20261202-n5542 的官方原文/);
  const longTitle = fixture().promos.find((p) => [...p.source.title].length >= 12);
  expectFail('data/promos.json', (s) => { const d = JSON.parse(s); d.promos.find((p) => p.id === longTitle.id).source.title = longTitle.source.title; return JSON.stringify(d); }, /帶了不該公開的欄位：source\.title|官方原文/);
  expectFail('data/promos.json', (s) => { const d = JSON.parse(s); d.promos[0].period.text = '2026/12/2–12/28'; return JSON.stringify(d); }, /帶了不該公開的欄位：period\.text/);
  // P29
  expectFail('channels/starbucks/index.html', (s) => s.replace(/<p class="p-nojs" data-p-nojs>[^<]*<\/p>/, ''), /沒有預設看得見的說明/);
  expectFail('promos/index.html', (s) => s.replace(/<p class="p-nojs" data-p-nojs>([^<]*)<\/p>/, '<noscript><p class="p-nojs" data-p-nojs>$1</p></noscript>'), /不可以放在 <noscript> 裡|沒有預設看得見的說明/);
  expectFail('promos/index.html', (s) => s.replace(/<p class="p-stale" hidden>[\s\S]*?<\/p>/, ''), /少了預先印好的說明 \.p-stale/);
  // P31
  expectFail('promos/index.html', (s) => s.replace(/<tr><th scope="row">好市多 Costco<\/th>[\s\S]*?<\/tr>\n/, ''), /收錄範圍有 8 列/);
  expectFail('promos/index.html', (s) => s.replace('沒收錄不代表沒有活動。每個', '每個'), /沒收錄不代表沒有活動/);
  // 開著卻少了頁面或資料檔
  expectFail('data/site-data.json', (s) => JSON.stringify({ ...JSON.parse(s), promos: [] }), /site-data\.json 不該有 promos/);
  // 首頁與品牌頁的入口
  expectFail('index.html', (s) => s.replace(/<p id="home-promos-all">[\s\S]*?<\/p>/, ''), /首頁少了「看全部店家活動」/);
  expectFail('index.html', (s) => s.replace(/(<small data-p-tile="starbucks">)/, '$15 項'), /品牌格在靜態頁不可以印數字/);
  expectFail('channels/starbucks/index.html', (s) => s.replace('<a href="#r-cards">刷哪張卡', '<a href="#r-none">刷哪張卡'), /channels\/starbucks\/：.*頁內連結/);
  // 關著的產物裡出現店家活動的東西
  const p = join(off.dir, 'index.html');
  const before = readFileSync(p, 'utf8');
  writeFileSync(p, before.replace('<h2>常用通路</h2>', '<section id="home-promos" hidden></section><h2>常用通路</h2>'));
  try { assert.match(run('scripts/check-dist.mjs', [off.name]).out, /店家活動關著，卻輸出了 id="home-promos"/); } finally { writeFileSync(p, before); }
  assert.equal(run('scripts/check-dist.mjs', [on.name], onEnv).status, 0, '還原之後恢復通過');
});

test('P26 固定文案：「不限付款方式」只在首頁區塊的說明；說和付款方式無關的句子帶「多數」', () => {
  const walkText = (node, path = 'PROMO_TEXT') => (typeof node === 'string' ? [[path, node]] : Object.entries(node).flatMap(([k, v]) => walkText(v, `${path}.${k}`)));
  for (const [key, t] of walkText(PROMO_TEXT)) {
    if (t.includes('不限付款方式')) assert.equal(key, 'PROMO_TEXT.home.lead');
    for (const s of t.split(/[。；]/)) if (/(付款|支付|哪張卡)[^。；]*無關/.test(s)) assert.ok(s.includes('多數'), key);
  }
  assert.ok(!textOf(promosPage).includes('不限付款方式'));
  for (const b of pub.brands) assert.ok(!textOf(read(on.dir, `channels/${b.channel}/index.html`)).includes('不限付款方式'), b.channel);
});

// ----- 單頁版（P33） -----

test('P33 單頁版：有 data/pages/promos.json，路由清單含 promos；頁內連結不和路由撞名', () => {
  const spa = build({ DATA_DIR: onData, GEO_DIR: 'tests/fixtures/geo', SPA: '1' });
  const pages = JSON.parse(read(spa.dir, 'data/pages/promos.json'));
  assert.deepEqual(pages.map((p) => p.path), ['promos/']);
  assert.equal(cardsOf(pages[0].main).length, 19);
  assert.match(pages[0].main, /<p class="p-nojs" data-p-nojs>/);
  assert.match(read(spa.dir, 'index.html'), /<body[^>]* data-spa="1"[^>]* data-promos="1"|<body[^>]* data-promos="1"[^>]* data-spa="1"/);
  assert.match(read(spa.dir, 'assets/app.js'), /if \(body\.dataset\.promos === '1'\) SECTIONS\.push\('promos'\);/);
  // 單頁版的網址只有路由：品牌格不接錨點
  assert.match(read(spa.dir, 'index.html'), /<a class="tile" href="#channels--starbucks"><span>星巴克<\/span>/);
  assert.match(read(spa.dir, 'index.html'), /<section id="home-promos"[^>]* hidden>/);
  // 單頁版的站內連結是路由：通路頁那一段在 data/pages/channels.json
  const ch = JSON.parse(read(spa.dir, 'data/pages/channels.json')).find((p) => p.path === 'channels/starbucks/');
  assert.equal(cardsOf(section(ch.main, /<section id="promos"[\s\S]*?<\/section>/)).length, 4);
  // #promos 在單頁版是「店家活動」頁的路由，頁內連結改接標題的 id
  assert.match(ch.main, /<nav class="p-jump"[^>]*><a href="#promos-h">/);
  assert.match(ch.main, /<h2 id="promos-h">/);
  const chk = run('scripts/check-dist.mjs', [spa.name], onEnv);
  assert.equal(chk.status, 0, chk.out);
  // 關著的單頁版沒有這個路由的資料
  const spaOff = build({ DATA_DIR: onData, SPA: '1', PROMOS_OFF: '1' });
  assert.ok(!existsSync(join(spaOff.dir, 'data/pages/promos.json')) && !existsSync(join(spaOff.dir, 'data/promos.json')));
  assert.ok(!read(spaOff.dir, 'index.html').includes('data-promos'));
});

// ----- 渲染預檢與建置日（P35） -----

test('P35 渲染預檢：固定資料通過；畫不出來或會印出 undefined 的紀錄在合併前就擋下，並指出是哪一筆、哪一天', () => {
  const okRun = run('scripts/promo-render-check.mjs', [FIX], { BUILD_DATE: DAY });
  assert.equal(okRun.status, 0, okRun.out);
  assert.match(okRun.out, /渲染預檢（以 2026-12-24 為今天）：4 個檔、24 筆未保留未下架的紀錄、畫了 \d+ 張卡片：全部通過/);
  // 固定資料涵蓋的組合：沒有起始日、沒有結束日加星期、只有指定日期、單日
  const dir = mkdtempSync(join(tmpdir(), 'luopan-promo-catalog-'));
  made.push(dir);
  const src = JSON.parse(readFileSync(join(root, FIX, 'promos-starbucks.json'), 'utf8'));
  const base = src.promos.find((p) => p.id === 'starbucks-20261202-n5542');
  const write = (promos) => writeFileSync(join(dir, 'promos-starbucks.json'), JSON.stringify({ ...src, promos }));
  write([
    { ...base, id: 'starbucks-20261224-x1', validFrom: null },
    { ...base, id: 'starbucks-ongoing-x2', validFrom: '2026-01-01', validUntil: null, ongoing: true, weekdays: [2, 4] },
    { ...base, id: 'starbucks-20270110-x3', validFrom: '2027-01-10', validUntil: '2027-01-31', onDates: ['2027-01-10', '2027-01-17'] },
    { ...base, id: 'starbucks-20270105-x4', validFrom: '2027-01-05', validUntil: '2027-01-05' },
    // 保留中與已下架的不畫，資料不齊也不算問題
    { ...base, id: 'starbucks-20261224-x5', validFrom: null, validUntil: null, hold: { reason: 'date-ambiguous', since: DAY, note: '' } },
    { ...base, id: 'starbucks-20261202-x6', mechanic: 'mystery', withdrawnAt: '2026-12-20' },
  ]);
  const combos = run('scripts/promo-render-check.mjs', [dir], { BUILD_DATE: DAY });
  assert.equal(combos.status, 0, combos.out);
  assert.match(combos.out, /1 個檔、4 筆未保留未下架的紀錄/);
  // 還要好幾週才開始的活動（今天不會被畫出來）：摘要裡混進字面的 undefined → 預檢失敗，指出 id 與日期
  write([{ ...base, id: 'starbucks-20270201-bad1', validFrom: '2027-02-01', validUntil: '2027-02-14', summary: '第二杯 undefined 元。' }]);
  const bad1 = run('scripts/promo-render-check.mjs', [dir], { BUILD_DATE: DAY });
  assert.equal(bad1.status, 1);
  assert.match(bad1.out, /promos-starbucks\.json：starbucks-20270201-bad1（[^）]*起始日 2027-02-01、最後適用日 2027-02-14）：文字或屬性含字面的 undefined/);
  // 畫不出卡片的紀錄（活動類型不是認得的值，畫出來會是 undefined）：同樣擋下
  write([{ ...base, id: 'starbucks-20270201-bad2', validFrom: '2027-02-01', validUntil: '2027-02-14', mechanic: 'mystery' }]);
  const bad2 = run('scripts/promo-render-check.mjs', [dir], { BUILD_DATE: DAY });
  assert.equal(bad2.status, 1);
  assert.match(bad2.out, /starbucks-20270201-bad2（起始日 2027-02-01、最後適用日 2027-02-14）：畫不出卡片：mechanic 不是認得的活動類型/);
  // 只有某一天才會出現的字（狀態用語以外的相對日期）、白名單外的連結
  write([{ ...base, id: 'starbucks-20261202-bad3', conditions: ['明天起不適用'] }, { ...base, id: 'starbucks-20261202-bad4', source: { ...base.source, url: 'https://evil.example.com/a' } }]);
  const bad3 = run('scripts/promo-render-check.mjs', [dir], { BUILD_DATE: DAY });
  assert.equal(bad3.status, 1);
  assert.match(bad3.out, /starbucks-20261202-bad3（[^）]*）：卡片文字含相對日期用語「明天」/);
  assert.match(bad3.out, /starbucks-20261202-bad4（[^）]*）：連結的主機不在這個品牌的白名單裡：evil\.example\.com/);
  // 沒有目錄檔時不算失敗（主線還沒有店家活動的資料時也跑得過）
  const none = run('scripts/promo-render-check.mjs', [mkdtempSync(join(tmpdir(), 'luopan-promo-empty-'))]);
  assert.equal(none.status, 0);
  assert.match(none.out, /略過/);
});

test('P35 建置日：同一份合併結果隔幾天才建置，用建置日重新套一次下架規則', () => {
  // 12/27 建置：最後適用日已過的不列；對照日距 3 天的品牌還列著（加註由瀏覽器端與靜態說明處理）
  const d27 = build({ DATA_DIR: onData, BUILD_DATE: '2026-12-27' });
  const page27 = read(d27.dir, 'promos/index.html');
  const ids27 = cardsOf(page27).map(idOf);
  for (const id of ['p-starbucks-20261224-n5601', 'p-pxmart-20261218-bb-20261218-91ab04']) assert.ok(!ids27.includes(id), id);
  assert.ok(ids27.includes('p-starbucks-20261202-n5542') && ids27.includes('p-cosmed-20261225-id3205'));
  assert.ok(textOf(brandBlock(page27, 'starbucks')).includes('3 項・12/24 對照過官網'));
  assert.match(brandBlock(page27, 'starbucks'), /<p class="p-aging">/, '已經三天沒對照：加註在靜態頁就顯示');
  assert.match(brandBlock(page27, 'louisa'), /data-state="stale"/, '路易莎 12/22 對照，到 12/27 滿 4 天：收起');
  assert.equal(cardsOf(section(read(d27.dir, 'index.html'), /<section id="home-promos"[\s\S]*?<\/section>/)).length, 0, '沒有任何品牌這兩天對照過：首頁沒有候選');
  assert.equal(JSON.parse(read(d27.dir, 'data/promos.json')).builtFor, '2026-12-27');
  assert.equal(run('scripts/check-dist.mjs', [d27.name], onEnv).status, 0);
  // 12/29 建置：最後適用日是 12/28 的卡片不在產物裡；對照日距 5 天的品牌全部收起
  const d29 = build({ DATA_DIR: onData, BUILD_DATE: '2026-12-29' });
  const page29 = read(d29.dir, 'promos/index.html');
  for (const f of htmlFiles(d29.dir)) assert.equal(cardsOf(readFileSync(f, 'utf8')).length, 0, f);
  assert.ok(!page29.includes('p-starbucks-20261202-n5542') && !page29.includes('p-starbucks-20260701-n5404-mon'));
  const star = brandBlock(page29, 'starbucks');
  assert.match(star, /data-reconciled="2026-12-24" data-state="stale"/);
  assert.match(star, /<p class="p-stale">星巴克的活動自 2026\/12\/24 之後沒能對照官網，先收起來。<a href="https:\/\/www\.starbucks\.com\.tw\/stores\/allevent\.jspx"/);
  // 每個品牌都是「對照過、但太久沒再對照所以收起」：那不是沒有活動，全站的空狀態不顯示，由各品牌收起的說明去講
  assert.match(page29, /<p id="p-empty" class="muted" hidden>目前沒有收錄到期限內的店家活動。<\/p>/);
  const pub29 = JSON.parse(read(d29.dir, 'data/promos.json'));
  assert.equal(pub29.promos.length, 0);
  assert.deepEqual([...new Set(pub29.brands.map((b) => b.state))].sort(), ['off', 'stale']);
  assert.equal(run('scripts/check-dist.mjs', [d29.name], onEnv).status, 0);
  // 品牌還新鮮、只有某一筆內容太久沒重新確認（滿 21 天）：那一筆不列
  const old = build({ DATA_DIR: dataDir((doc) => { doc.promos.find((p) => p.id === 'starbucks-20261202-n5542').source.verifiedAt = '2026-12-03'; }) });
  const pageOld = read(old.dir, 'promos/index.html');
  assert.ok(!pageOld.includes('p-starbucks-20261202-n5542') && pageOld.includes('p-starbucks-ongoing-n2313'));
  assert.equal(JSON.parse(read(old.dir, 'data/promos.json')).brands[0].count, 3);
  // 建置日早於合併日（測試用舊日期重建）：不會出錯，照建置日列
  build({ DATA_DIR: onData, BUILD_DATE: '2026-12-20' });
});

test('全站空狀態：真的一筆都沒有才說「沒有收錄到」；有品牌只是收著沒列（太久沒對照、等人確認、暫停）時不說', () => {
  const emptyRe = /<p id="p-empty" class="muted"( hidden)?>目前沒有收錄到期限內的店家活動。<\/p>/;
  const shown = (mutate, env = {}) => {
    const b = build({ DATA_DIR: dataDir((doc) => { doc.promos = []; mutate?.(doc); }), ...env });
    const m = read(b.dir, 'promos/index.html').match(emptyRe);
    assert.ok(m, '頁面上要有 #p-empty');
    return !m[1];
  };
  const brand = (doc, ch) => doc.brands.find((x) => x.channel === ch);
  // 對照過、列出 0 項的品牌，加上從沒對照過與不收錄的品牌：真的沒有收錄到，顯示
  assert.equal(shown(), true);
  // 有一個品牌等人確認或暫停：收著沒列，不顯示
  assert.equal(shown((doc) => { brand(doc, 'cosmed').state = 'review'; }), false);
  assert.equal(shown((doc) => { brand(doc, 'mos').state = 'paused'; }), false);
  // 有一個品牌對照過、但到建置日已經太久沒再對照（路易莎 12/22 對照，12/26 建置滿 4 天）：不顯示
  assert.equal(shown((doc) => { for (const b of doc.brands) if (b.reconciledAt && b.channel !== 'louisa') b.reconciledAt = '2026-12-26'; }, { BUILD_DATE: '2026-12-26' }), false);
  // 同一天建置、路易莎也在當天對照過：顯示
  assert.equal(shown((doc) => { for (const b of doc.brands) if (b.reconciledAt) b.reconciledAt = '2026-12-26'; }, { BUILD_DATE: '2026-12-26' }), true);
});

test('已知限制的「能自動讀取」品牌數：等人確認、暫停、太久沒對照的品牌不算，清單異常的照算', () => {
  const count = (mutate, env = {}) => {
    const b = build({ DATA_DIR: dataDir(mutate), GEO_DIR: 'tests/fixtures/geo', ...env });
    const m = textOf(section(read(b.dir, 'promos/index.html'), /<section id="promo-method">[\s\S]*?<\/section>/)).match(/目前只有 (\d+) 個品牌能自動讀取/);
    assert.ok(m);
    return Number(m[1]);
  };
  const drop = (doc, ch, state) => { doc.brands.find((x) => x.channel === ch).state = state; doc.promos = doc.promos.filter((p) => p.channelId !== ch); };
  assert.equal(count((doc) => { drop(doc, 'pxmart', 'review'); drop(doc, 'cosmed', 'paused'); }), 3);
  assert.equal(count((doc) => { doc.brands.find((x) => x.channel === 'starbucks').state = 'suspect'; }), 5);
  // 12/26 建置：路易莎（12/22 對照）滿 4 天收起，不算
  assert.equal(count(undefined, { BUILD_DATE: '2026-12-26' }), 4);
});

test('清單異常與等人確認、暫停的品牌：異常照列並在靜態頁就顯示說明；等人確認與暫停沒有卡片', () => {
  const b = build({ DATA_DIR: dataDir((doc) => {
    doc.brands.find((x) => x.channel === 'starbucks').state = 'suspect';
    doc.brands.find((x) => x.channel === 'cosmed').state = 'review';
    doc.brands.find((x) => x.channel === 'mos').state = 'paused';
    doc.promos = doc.promos.filter((p) => p.channelId !== 'cosmed' && p.channelId !== 'mos');
  }) });
  const page = read(b.dir, 'promos/index.html');
  const star = brandBlock(page, 'starbucks');
  assert.match(star, /data-state="suspect"/);
  assert.match(star, /<p class="p-suspect">2026\/12\/24 讀到的星巴克官網活動清單和前一次差很多，本站還沒確認。出門前請先點官方來源。<\/p>/);
  assert.equal(cardsOf(star).length, 4);
  assert.match(brandBlock(page, 'cosmed'), /data-state="review"[^>]*>\s*<div class="p-brand-head"><h2>康是美<\/h2>.*<\/div>\s*<p class="p-brand-note">本站正在確認康是美官網的活動清單，先收起來。<a href="https:\/\/www\.cosmed\.com\.tw\//);
  assert.match(brandBlock(page, 'mos'), /data-state="paused"[\s\S]*<p class="p-brand-note">[^<]*<a href="https:\/\/www\.mos\.com\.tw\//);
  // 首頁的候選不含清單異常的品牌
  assert.ok(!section(read(b.dir, 'index.html'), /<section id="home-promos"[\s\S]*?<\/section>/).includes('data-ch="starbucks"'));
  assert.equal(run('scripts/check-dist.mjs', [b.name], { DATA_DIR: join(b.dir, '..', 'nope') }).status, 0, '讀不到合併結果時只略過原文檢查');
});

// ----- 環境變數（P36） -----

test('P36 合併結果的形狀不對：預設印警告、產物等同關著；PROMOS_STRICT=1 讓建置失敗', () => {
  const cases = {
    '不是合法的 JSON': () => '{ "kind": "promos", ',
    'kind 不對': (doc) => { doc.kind = 'cards'; },
    '少了 fresh': (doc) => { delete doc.fresh; },
    '紀錄少了官方來源': (doc) => { delete doc.promos[0].source; },
    '連結的主機不在白名單': (doc) => { doc.promos[0].source.url = 'https://evil.example.com/x'; },
    '門市名單的主機不在白名單': (doc) => { doc.promos.find((p) => p.storeScope.listUrl).storeScope.listUrl = 'https://evil.example.com/list'; },
    '品牌不在設定檔': (doc) => { doc.brands.push({ ...doc.brands[0], channel: 'carrefour' }); },
    '收起的品牌還帶著紀錄': (doc) => { doc.brands[0].state = 'review'; },
    '不收錄的品牌沒有原因': (doc) => { doc.brands.find((b) => b.state === 'off').offReason = null; },
    'id 重複': (doc) => { doc.promos.push({ ...doc.promos[0] }); },
    'confirmed 不是布林': (doc) => { delete doc.promos[0].confirmed; },
    // 合併出錯把保留中或已下架的紀錄帶進來：不能當成上架的活動畫出來
    '帶著保留中的紀錄（hold）': (doc) => { doc.promos.push({ ...structuredClone(doc.promos[0]), id: 'starbucks-x-held', hold: { reason: 'date-ambiguous', since: '2026-12-20', note: 'x' } }); },
    '帶著已下架的紀錄（withdrawnAt）': (doc) => { doc.promos.push({ ...structuredClone(doc.promos[0]), id: 'starbucks-x-withdrawn', withdrawnAt: '2026-12-20' }); },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const dir = dataDir(mutate);
    const loose = buildRaw({ DATA_DIR: dir, GEO_DIR: 'tests/fixtures/geo' });
    assert.equal(loose.status, 0, `${name}：${loose.out}`);
    assert.match(loose.out, /店家活動警告[\s\S]*這次建置不輸出店家活動/, name);
    if (name === '不是合法的 JSON' || name === '連結的主機不在白名單') sameSite(loose.dir, off.dir);
    else assert.ok(!existsSync(join(loose.dir, 'promos')) && !read(loose.dir, 'index.html').includes('data-promos'), name);
    const strict = buildRaw({ DATA_DIR: dir, PROMOS_STRICT: '1' });
    assert.notEqual(strict.status, 0, name);
    assert.match(strict.out, /店家活動的資料不可用，已中止建置（PROMOS_STRICT=1）/, name);
    assert.ok(!existsSync(strict.dir), `${name}：失敗時不留下半份產物`);
    const m = name.match(/（(hold|withdrawnAt)）/);
    if (m) {
      assert.match(loose.out, new RegExp(`promos（starbucks-x-[a-z]+）：帶著 ${m[1]}`), name);
      for (const f of htmlFiles(loose.dir)) assert.ok(!/starbucks-x-(held|withdrawn)/.test(readFileSync(f, 'utf8')), f);
      assert.ok(!existsSync(join(loose.dir, 'data/promos.json')), name);
    }
  }
  // 值是 null 的 hold、withdrawnAt 不算（沒有保留、沒有下架）
  assert.ok(existsSync(join(build({ DATA_DIR: dataDir((doc) => { doc.promos[0].hold = null; doc.promos[0].withdrawnAt = null; }) }).dir, 'promos/index.html')));
  // 設定檔讀不到也一樣（合併結果在，設定檔不見了）
  const noCfg = buildRaw({ DATA_DIR: onData, PROMO_CONFIG: 'tests/fixtures/promos/no-such-config.json' });
  assert.equal(noCfg.status, 0);
  assert.match(noCfg.out, /找不到店家活動的設定檔/);
  assert.ok(!existsSync(join(noCfg.dir, 'promos')));
  // 合併結果是好的時候，嚴格模式照常建置
  assert.equal(buildRaw({ DATA_DIR: onData, PROMOS_STRICT: '1' }).status, 0);
});

test('P36 PROMOS_PREVIEW：開關關著也畫出來，只能搭配預設以外的輸出資料夾；PROMOS_OFF 與全站暫停優先', () => {
  const closed = dataDir((doc) => { doc.enabled = false; });
  const preview = build({ DATA_DIR: closed, PROMOS_PREVIEW: '1' });
  assert.ok(existsSync(join(preview.dir, 'promos/index.html')) && existsSync(join(preview.dir, 'data/promos.json')));
  assert.equal(cardsOf(read(preview.dir, 'promos/index.html')).length, 19);
  assert.equal(run('scripts/check-dist.mjs', [preview.name], { DATA_DIR: closed }).status, 0);
  // 輸出資料夾是預設的 dist：報錯，而且不碰既有的 dist
  const marker = join(root, 'dist');
  const had = existsSync(marker);
  const r = spawnSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...baseEnv, DATA_DIR: closed, PROMO_CONFIG: `${FIX}/promos.config.json`, PROMOS_PREVIEW: '1', BUILD_DATE: DAY }, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /PROMOS_PREVIEW=1 只給檢查用的預覽建置/);
  assert.equal(existsSync(marker), had, '報錯時沒有建立或清掉 dist');
  // 預覽蓋不過 PROMOS_OFF 與全站暫停
  assert.ok(!existsSync(join(build({ DATA_DIR: closed, PROMOS_PREVIEW: '1', PROMOS_OFF: '1' }).dir, 'promos')));
  assert.ok(!existsSync(join(build({ DATA_DIR: dataDir((doc) => { doc.paused = true; }), PROMOS_PREVIEW: '1' }).dir, 'promos')));
});

test('P36 vercel.json：產物檢查不過時有不輸出店家活動再建一次的退路；data/promos.json 不讓瀏覽器久存', () => {
  const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  assert.equal(vercel.buildCommand, 'node scripts/merge-research.mjs && node scripts/validate-site-data.mjs && node build.mjs && (node scripts/check-dist.mjs || (PROMOS_OFF=1 node build.mjs && node scripts/check-dist.mjs))');
  assert.deepEqual(vercel.headers.find((h) => h.source === '/data/promos.json').headers, [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }]);
  // 既有的兩組標頭順序不變（其他測試用 headers[0] 取安全標頭）
  assert.deepEqual(vercel.headers.map((h) => h.source), ['/(.*)', '/assets/(.*)', '/data/promos.json']);
  // 五個環境變數都在既有建置測試的過濾清單裡
  for (const f of ['tests/build.test.mjs', 'tests/build-geo.test.mjs']) {
    const src = readFileSync(join(root, f), 'utf8');
    for (const k of ['PROMO_CONFIG', 'PROMO_STATE', 'PROMOS_STRICT', 'PROMOS_PREVIEW', 'PROMOS_OFF']) assert.match(src.match(/const baseEnv = .*/)[0], new RegExp(`\\|${k}[|)]`), `${f} ${k}`);
  }
});

// ----- 接線（app.js、nearby.js、樣式） -----

test('接線：app.js 只在有店家活動的建置才動態匯入，並把 initPromos 包在自己的 try/catch；nearby.js 只有三個修改點；樣式自成一段', () => {
  const app = readFileSync(join(root, 'src/assets/app.js'), 'utf8');
  // 關著的建置不下載店家活動的四個程式檔：一律沒有靜態匯入，動態匯入前先看 <body> 的 data-promos
  for (const f of ['app.js', 'nearby.js', 'engine.js', 'render.js', 'game.js', 'game-ui.js']) assert.ok(!/from\s+['"]\.\/promo[\w-]*\.js/.test(readFileSync(join(root, 'src/assets', f), 'utf8')), f);
  assert.match(app, /const promosReady = body\.dataset\.promos === '1'\n  \? import\('\.\/promos\.js'\)\.then\(/);
  assert.equal((app.match(/import\('\.\/promo/g) || []).length, 1);
  assert.match(app, /deps\.loadPromos = \(\) => \(promosReady \? [^\n]* : Promise\.resolve\(\{ ok: false, off: true \}\)\);/);
  assert.match(app, /try \{ promosMod\?\.initPromos\(document, deps\); \} catch \(e\) \{ console\.error\(e\); \}\n\}/);
  // 頁面開著跨過午夜：不論有沒有店家活動都檢查，TODAY 與店家活動的日期一起換、重算排行與清單；
  // initPromos 與附近清單的活動段落只在有店家活動的建置才重跑
  assert.match(app, /^let TODAY = todayTaipei\(\);/m);
  assert.match(app, /let promoDay = TODAY;\ndeps\.today = \(\) => promoDay;/);
  assert.match(app, /\nfunction rollDay\(\) \{\n[\s\S]*?if \(!\(now > TODAY\)\) return;\n  TODAY = promoDay = deps\.TODAY = now;\n  for \(const task of \[refreshToday, \.\.\.dayTasks, \(\) => nearbyMod\?\.dayChanged\(\), \(\) => gameUi\?\.dayChanged\(\)\]\)[^\n]*\n  if \(body\.dataset\.promos === '1'\) \{\n    startPromos\(\);\n    try \{ nearbyMod\?\.promoDayChanged\?\.\(\); \}[^\n]*\n  \}\n\}\n/);
  assert.match(app, /\ndocument\.addEventListener\('visibilitychange', rollDay\);\naddEventListener\('pageshow', rollDay\);\naddEventListener\('focus', rollDay\);\n/);
  const nearby = readFileSync(join(root, 'src/assets/nearby.js'), 'utf8');
  assert.match(nearby, /<\/button><\/h4>\$\{promoPart\('nearbyPromoLine', g\.ch\)\}\n/);
  // 展開區先放店家活動，再放信用卡前 3 張
  assert.match(nearby, /return `\$\{promoPart\('nearbyPromoDetail', g\.ch\)\}<h5>信用卡估算回饋前 3 名<\/h5>/);
  assert.match(nearby, /\$\{pays \? `<h5>支付工具本身的回饋<\/h5>\$\{pays\}` : ''\}\n<h5>範圍內的門市<\/h5>/);
  assert.equal((nearby.match(/loadPromos\(\)/g) || []).length, 1);
  // 三處：清單的收合列、地圖下方的小卡（同一個函式，id 另外給前綴才不會重複）、展開區
  assert.equal((nearby.match(/promoPart\('nearbyPromo(Line|Detail)'/g) || []).length, 3);
  assert.match(nearby, /\$\{promoPart\('nearbyPromoLine', g\.ch, \{ idPrefix: 'n-pick-p-' \}\)\}<div class="n-best">/);
  // 店家活動觸發的重畫（資料晚到、換日）要把焦點放回展開區裡原本的位置；重畫時保留活動卡片的展開狀態
  assert.match(nearby, /if \(my\.alive && !\(data && data\.off\)\) \{ renderList\(\{ keepSpot: true \}\); renderPromoSpots\(\); \}/);
  assert.match(nearby, /export function promoDayChanged\(\) \{\n  if \([^\n]*!mem\.promos\.off\) \{ renderList\(\{ keepSpot: true \}\); renderPromoSpots\(\); \}\n\}/);
  assert.match(nearby, /const promos = \[\.\.\.li\.querySelectorAll\('\.p-card'\)\]\.filter/);
  // 「只看有活動的」只在記憶體：不寫進設定
  assert.ok(!/(savePrefs|store\.set)[^\n]*only/.test(nearby) && /only: false, \/\/ [^\n]*只在記憶體/.test(nearby));
  assert.match(nearby, /today: typeof ui\.deps\.today === 'function' \? ui\.deps\.today\(\) : ui\.deps\.TODAY,/);
  assert.ok(nearby.includes('details.p-more') && !nearby.includes('details.p-cond'), '選擇器跟著卡片的新結構');
  // 店家活動的程式不發遊戲層事件、不寫任何儲存空間
  for (const f of ['src/assets/promos.js', 'src/assets/promo-render.js']) {
    const src = readFileSync(join(root, f), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/luopan:|localStorage|sessionStorage|emit\(|dispatchEvent/.test(src), f);
  }
  const css = readFileSync(join(root, 'src/assets/style.css'), 'utf8');
  const start = css.indexOf('/* === promos:start === */');
  const end = css.indexOf('/* === promos:end === */');
  assert.ok(css.indexOf('/* === game:end === */') < start && start < end && end < css.indexOf('/* 列印：一律用淺色配色'));
  const block = css.slice(start, end);
  for (const cls of ['p-card', 'p-title', 'p-shop', 'p-mech', 'p-what', 'p-when', 'p-status', 'p-time', 'p-facts', 'p-pay', 'p-line', 'p-limit', 'p-more', 'p-tag', 'p-cards', 'p-cond', 'p-src', 'p-checked', 'p-conf', 'p-note', 'p-nojs', 'p-brand', 'p-brand-note', 'p-aging', 'p-stale', 'p-suspect', 'n-promo', 'n-promos', 'n-lead', 'n-only']) assert.ok(new RegExp(`\\.${cls}\\b`).test(block), cls);
  // 店家活動的類別只在自己這一段裡定義；列印時不印狀態用語與「程式沒有執行」的說明
  assert.ok(!/\.p-(card|facts|pay|status|nojs)\b/.test(css.slice(0, start) + css.slice(end)));
  assert.match(block, /@media print \{[\s\S]*\.p-status, \.p-nojs, #p-status, \.js #p-filter \{ display: none; \}/);
  // 首頁「今天在期間內的活動」整段不印（標題與說明講的都是今天）
  assert.match(block, /@media print \{[\s\S]*\n  #home-promos, \.p-jump \{ display: none; \}/);
  // 狀態用語是行內的粗體字：沒有底色、圓角與固定寬度，字再長也會跟著折行；強制色彩模式下選中的篩選鈕用加粗的邊框分辨
  assert.ok(/^\.p-status \{ color: var\(--info\); font-weight: 700; \}/m.test(block) && !/\.p-status \{[^}]*(border-radius|white-space: nowrap|999px)/.test(block));
  assert.match(block, /@media \(forced-colors: active\) \{ #p-filter \[aria-pressed="true"\] \{ border-width: 3px; \} \}/);
  // 主選單只有四個入口：不必再為了店家活動縮小間距；每一項至少 44 像素見方（實際量測在 tests/e2e-promos.mjs 的 R6）
  assert.ok(!/body\[data-promos\] \.nav/.test(css));
  assert.match(css, /^\.nav a, \.nav-toggle, \.nav-theme \{ [^}]*min-width: 2\.75rem; min-height: 2\.75rem;/m);
  // 篩選鈕的排版規則寫成 .js #p-filter：沒有 JavaScript 時不能蓋過全站藏 .js-only 的規則
  assert.ok(/^\.js #p-filter \{ display: flex;/m.test(block) && !/^#p-filter \{[^}]*display/m.test(block));
  // 付款限制：警示色粗體，不能被藏起來；收合鈕整列可點，至少 44 像素高
  assert.match(block, /^\.p-pay \{ [^}]*color: var\(--warn\);[^}]* font-weight: 700;/m);
  assert.ok(!/\.p-(pay|limit|due|tag)\b[^{}]*\{[^}]*(display: none|line-clamp|text-overflow|visibility)/.test(block));
  assert.match(block, /^\.p-more > summary \{ [^}]*min-height: 2\.75rem;/m);
  // 收錄範圍的表格在窄螢幕疊成一塊一塊，小標取自 data-label（文字不寫在樣式裡）
  assert.match(block, /@media \(max-width: 40rem\) \{\n  #promo-coverage thead \{ display: none; \}[\s\S]*?#promo-coverage td\[data-label\]::before \{ content: attr\(data-label\);/);
  assert.ok(!/content: "[^"]*[\u4e00-\u9fff]/.test(block), '樣式裡不寫中文字');
  // 顏色只用既有的色票變數
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(block));
});

// ----- 附近清單用的兩個純函式 -----

const NCTX = { today: DAY, href: (p) => `./${p}`, spa: false, channelName: (id) => ({ starbucks: '星巴克' })[id] || '' };
const live = () => ({ ok: true, builtFor: pub.builtFor, fresh: pub.fresh, brands: structuredClone(pub.brands), promos: structuredClone(pub.promos) });

test('沒有頁面（Node）時，會動到頁面或發請求的兩個函式照關閉處理', async () => {
  assert.deepEqual(await loadPromos({ BASE: './' }), { ok: false, off: true });
  assert.equal(initPromos({}, { TODAY: DAY }), undefined);
});

const lineOf = (ch, data, ctx = NCTX) => [...nearbyPromoLine(ch, data, ctx).matchAll(/<span>(.*?)<\/span>/g)].map((m) => m[1]);

test('P42 附近清單收合列：活動 N 項加一筆標題，下一行寫今天幾項在期間內，限時段與限卡的另外數出來', () => {
  const data = live();
  assert.match(nearbyPromoLine('starbucks', data, NCTX), /^<p class="n-promo" id="n-p-starbucks"><span>[^<]+<\/span> <span>[^<]+<\/span><\/p>$/);
  assert.deepEqual(lineOf('starbucks', data), ['活動 4 項｜鹹甜套餐 199 元（可頌＋蛋糕）等', '今天 3 項在期間內，含 1 項有時段限制。']);
  // 摩斯：一筆還沒複核（不算進來，但照實說有），一筆有時段；只有一筆時不寫「等」
  const mos = lineOf('mos', data);
  assert.ok(/^活動 1 項｜[^｜]*[^等]$/.test(mos[0]) && mos[1] === '今天 1 項在期間內，含 1 項有時段限制；另有 1 項未複核。', mos.join());
  // 康是美：內容查核偏久的那一筆不算，也照實說
  assert.match(lineOf('cosmed', data)[1], /；另有 1 項未複核或太久沒重新確認。$/);
  // 今天幾項和店家活動頁、首頁用同一個判斷：列得出來的加上未複核的，等於首頁品牌格的數字
  const tiles = homeSummary(data, { today: DAY }).tiles;
  for (const ch of ['starbucks', 'mos', 'pxmart']) {
    const mine = data.promos.filter((p) => p.channelId === ch && core.liveOn(p, DAY));
    const m = Number(lineOf(ch, data)[1].match(/今天 (\d+) 項/)[1]);
    assert.equal(m, mine.filter((p) => p.confirmed).length, ch);
    assert.equal(Number(tiles.get(ch).match(/\d+/)[0]), mine.length, ch);
  }
  // 標題來自展開區看得到的卡片；沒有「適用」「可用」這類結論
  for (const ch of ['starbucks', 'pxmart', 'mos', 'cosmed']) {
    const [first, second] = lineOf(ch, data);
    const title = first.split('｜')[1].replace(/等$/, '');
    assert.ok(cardsOf(nearbyPromoDetail(ch, data, NCTX)).some((c) => c.includes(`>${title}</h6>`)), `${ch}：${title}`);
    assert.ok(!/適用|可用|都能/.test(second), second);
  }
  // 設定檔沒有、還沒載入、載入失敗、功能關閉、不收錄、通路代號不對：不輸出
  for (const [ch, d] of [['starbucks', null], ['starbucks', { ok: false }], ['starbucks', { ok: false, off: true }], ['costco', data], ['carrefour', data], ['"><script>', data]]) {
    assert.equal(nearbyPromoLine(ch, d, NCTX), '', ch);
    assert.equal(nearbyPromoKind(ch, d, NCTX), '', ch);
  }
  // 裝置日期早於建置日：以建置日為準
  assert.equal(nearbyPromoLine('starbucks', data, { ...NCTX, today: '2026-12-20' }), nearbyPromoLine('starbucks', data, NCTX));
});

test('附近清單收合列：限卡的活動不會被講成人人可用', () => {
  const data = live();
  const star = data.promos.filter((p) => p.channelId === 'starbucks');
  const today = star.filter((p) => core.liveOn(p, DAY));
  // 一部分限卡：項數旁邊寫出幾項限卡，標題挑沒有限定付款方式的那一筆
  const [a] = cardsOf(nearbyPromoDetail('starbucks', data, NCTX)).map((c) => c.match(/id="np-([^"]+)"/)[1]);
  star.find((p) => p.id === a).payLimit = '限聯名卡';
  const part = lineOf('starbucks', data);
  assert.ok(!part[0].includes(star.find((p) => p.id === a).title) && !part[0].includes('限特定卡'), part[0]);
  assert.equal(part[1], '今天 3 項在期間內，含 1 項有時段限制、1 項限特定卡或支付。');
  // 今天的全部限卡：標題自己就標出來，項數也寫出全部都是
  for (const p of today) p.payLimit = '限聯名卡';
  const all = lineOf('starbucks', data);
  assert.match(all[0], /^活動 4 項｜.+（限特定卡或支付）等$/);
  assert.match(all[1], /^今天 3 項在期間內，含 1 項有時段限制、3 項限特定卡或支付。$/);
  // 今天一項都沒有：不說沒有活動，指到展開區看期限
  for (const p of star) Object.assign(p, { validFrom: '2026-12-26', validUntil: '2026-12-31', ongoing: false, weekdays: null, onDates: null });
  assert.equal(lineOf('starbucks', data)[1], '今天沒有日期符合的，展開看期限。');
  // 限會員的也在同一行數出來
  const px = live();
  assert.match(lineOf('pxmart', px)[1], /^今天 \d 項在期間內，含 1 項限會員。$/);
  for (const p of px.promos) if (p.channelId === 'pxmart') Object.assign(p, { needsMembership: true, memberNote: '福利卡會員' });
  const m = px.promos.filter((p) => p.channelId === 'pxmart' && core.liveOn(p, DAY)).length;
  assert.equal(lineOf('pxmart', px)[1], `今天 ${m} 項在期間內，含 ${m} 項限會員。`);
});

test('附近清單收合列：已複核的今天都不適用、未複核的今天在期間內時，不講成整個品牌今天都沒有', () => {
  const data = live();
  const star = data.promos.filter((p) => p.channelId === 'starbucks');
  const today = star.filter((p) => core.liveOn(p, DAY));
  assert.ok(today.length === 3 && star.length === 4);
  // 今天在期間內的三筆都還沒複核，剩下那一筆已複核、只有週一適用
  for (const p of today) p.confirmed = false;
  const line = lineOf('starbucks', data);
  assert.match(line[0], /^活動 1 項｜/);
  assert.equal(line[1], '已複核的今天沒有日期符合的，展開看期限；另有 3 項未複核，其中 3 項今天在期間內。');
  // 和首頁品牌格對得起來：那裡寫今天 3 項、未複核
  assert.equal(homeSummary(data, { today: DAY }).tiles.get('starbucks'), '今天 3・未複核');
  // 沒列出來的不是未複核，而是太久沒重新確認：不說成「已複核的」（它們也複核過）
  const old = live();
  for (const p of old.promos) if (today.some((x) => x.id === p.id)) p.source.verifiedAt = '2026-12-09';
  assert.equal(lineOf('starbucks', old)[1], '這裡列得出來的今天沒有日期符合的，展開看期限；另有 3 項未複核或太久沒重新確認，其中 3 項今天在期間內。');
  // 沒列出來的今天也不在期間內：照舊
  for (const p of today) Object.assign(p, { validFrom: '2026-12-26', validUntil: '2026-12-31', ongoing: false, weekdays: null, onDates: null });
  assert.equal(lineOf('starbucks', data)[1], '今天沒有日期符合的，展開看期限；另有 3 項未複核。');
  // 小卡用同一段、另一個 id 前綴：同一頁的 id 才不會重複
  assert.equal(nearbyPromoLine('starbucks', data, { ...NCTX, idPrefix: 'n-pick-p-' }), nearbyPromoLine('starbucks', data, NCTX).replace('id="n-p-', 'id="n-pick-p-'));
  assert.equal(nearbyOnlyText.found(6) + nearbyOnlyText.found(0), '，其中 6 家有收錄活動', '一家都沒有時不寫，不印 0');
});

test('附近清單：未複核的卡片與標題不進來；活動收著沒列的品牌不說成沒有活動', () => {
  const data = live();
  // 混著未複核的、全部未複核的：展開區都沒有未複核的卡片，收合列也不出現它的標題
  const un = live();
  for (const p of un.promos) if (p.channelId === 'mos') p.confirmed = false;
  for (const d of [data, un]) for (const b of d.brands) {
    const html = nearbyPromoLine(b.channel, d, NCTX) + nearbyPromoDetail(b.channel, d, NCTX);
    assert.ok(!/data-confirmed="0"/.test(html), b.channel);
    for (const p of d.promos) if (p.channelId === b.channel && p.confirmed !== true) assert.ok(!html.includes(p.title) && !html.includes(p.id), p.id);
  }
  assert.deepEqual(lineOf('mos', un), ['活動 2 項（未複核）']);
  assert.equal(nearbyPromoKind('mos', un, NCTX), 'has');
  const mos = textOf(nearbyPromoDetail('mos', un, NCTX));
  assert.ok(mos.includes('有 2 項活動，本站只讀過一次、還沒複核，先不列在這裡') && !mos.includes('沒有可列'), mos);
  // 太久沒對照、清單異常、確認中、暫停
  const at = (state, today = DAY) => { const d = live(); d.brands.find((b) => b.channel === 'starbucks').state = state; return [d, { ...NCTX, today }]; };
  for (const [args, word] of [[at('ok', '2026-12-26'), '待對照'], [at('ok', '2026-12-29'), '待對照'], [at('stale'), '待對照'], [at('suspect'), '確認中'], [at('review'), '確認中'], [at('paused'), '暫停']]) {
    assert.deepEqual(lineOf('starbucks', ...args), [`活動${word}，不代表沒有活動。展開看說明。`]);
    assert.equal(nearbyPromoKind('starbucks', ...args), 'held');
    const detail = textOf(nearbyPromoDetail('starbucks', ...args));
    assert.ok(detail && !/沒有(可列的)?活動|沒有符合/.test(detail), detail);
    assert.ok(!nearbyPromoDetail('starbucks', ...args).includes('p-card'));
  }
  // 從來沒有對照過的品牌也一樣
  assert.equal(nearbyPromoKind('seven-eleven', data, NCTX), 'held');
  // 對照過、真的沒有：兩種都不是，收合列照舊沒有那一行
  const none = live();
  none.promos = none.promos.filter((p) => p.channelId !== 'starbucks');
  assert.equal(nearbyPromoKind('starbucks', none, NCTX) + nearbyPromoLine('starbucks', none, NCTX), '');
  // 篩選旁邊的說明：收著沒列的另外講；一家都沒有時不說沒有活動
  assert.equal(nearbyOnlyText.label(3), '只看有活動的（3 家）');
  assert.ok(nearbyOnlyText.note(3, 2).endsWith('另有 2 家的活動待對照、確認中或暫停，不代表沒有活動。') && !nearbyOnlyText.note(3, 0).includes('另有'));
  assert.match(nearbyOnlyText.note(0, 0), /先列全部/);
});

test('P42 附近清單展開區：最多 3 張卡片、連到通路頁的那一段；各種狀態各有一句話', () => {
  const data = live();
  const star = nearbyPromoDetail('starbucks', data, NCTX);
  assert.match(star, /^<div class="n-promos" id="n-pd-starbucks"><p class="n-lead">這一家有沒有參加、還有沒有貨，請問門市。<\/p><h5>星巴克的店家活動<\/h5><div class="p-cards"><article class="p-card" id="np-/);
  assert.deepEqual(cardsOf(star).map(idOf), ['np-starbucks-20261202-n5542', 'np-starbucks-20261224-n5601', 'np-starbucks-ongoing-n2313']);
  for (const c of cardsOf(star)) {
    assert.match(c, /<h6 class="p-title" id="np-[a-z0-9-]+_t">/);
    assert.deepEqual(checkPromoCard(c, { hosts: ['www.starbucks.com.tw'], static: false }), []);
    assert.ok(!/<details[^>]*class="(?:[^"]*\s)?cond[\s"]/.test(c));
  }
  assert.match(star, /<span class="p-status" data-p-status>今天有時段限制<\/span><span class="p-time">每天 19:00 之後<\/span>/);
  assert.ok(star.endsWith('<p class="n-all"><a href="./channels/starbucks/#promos">看星巴克全部 4 項活動</a></p></div>'));
  // 單頁版的網址只有路由，不接錨點
  assert.ok(nearbyPromoDetail('starbucks', data, { ...NCTX, spa: true, href: (p) => `#${p.replace(/\/$/, '').replace(/\//g, '--')}` }).endsWith('<p class="n-all"><a href="#channels--starbucks">看星巴克全部 4 項活動</a></p></div>'));
  // 全聯 8 項也只列 3 張，「看全部」寫總數
  const px = nearbyPromoDetail('pxmart', data, NCTX);
  assert.equal(cardsOf(px).length, 3);
  assert.match(px, /看全聯福利中心全部 8 項活動/);
  // 不輸出：功能關閉（展開區要和沒有這個功能時逐字相同）、還沒載入、設定檔沒有這個品牌
  assert.equal(nearbyPromoDetail('starbucks', { ok: false, off: true }, NCTX), '');
  assert.equal(nearbyPromoDetail('starbucks', null, NCTX), '');
  assert.equal(nearbyPromoDetail('carrefour', data, NCTX), '');
  // 載入失敗
  assert.equal(nearbyPromoDetail('starbucks', { ok: false }, NCTX), '<div class="n-promos" id="n-pd-starbucks"><p>店家活動資料沒有載入成功。<a href="./promos/">看店家活動頁</a></p></div>');
  // 對照過、這裡沒有可列的
  const empty = live();
  empty.brands.find((x) => x.channel === 'louisa').reconciledAt = '2026-12-24';
  assert.equal(textOf(nearbyPromoDetail('louisa', empty, NCTX)), '路易莎的店家活動2026/12/24 對照過路易莎官網的活動清單，這裡沒有可列的活動。');
  // 裝置日期調回過去救不回來：路易莎 12/22 對照，建置日 12/24 已經兩天
  assert.match(textOf(nearbyPromoDetail('louisa', data, { ...NCTX, today: '2026-12-23' })), /路易莎的店家活動自 2026\/12\/22 之後還沒能再對照官網，這裡先不列。/);
  const onlyHeld = live();
  onlyHeld.promos = onlyHeld.promos.filter((p) => p.channelId !== 'mos' || p.confirmed === false);
  assert.match(textOf(nearbyPromoDetail('mos', onlyHeld, NCTX)), /摩斯漢堡有 1 項活動，本站只讀過一次、還沒複核，先不列在這裡。看摩斯漢堡全部 1 項活動$/, '只算點過去看得到的那一筆還沒複核的；讀不準的那一筆在店家活動頁上看不到，不算進去');
  assert.match(nearbyPromoDetail('mos', onlyHeld, NCTX), /<a href="\.\/channels\/mos\/#promos">/);
  // 收合列和展開區講同一件事：有幾項、還沒複核，不說「沒有可列的」
  assert.equal(nearbyPromoLine('mos', onlyHeld, NCTX), '<p class="n-promo" id="n-p-mos"><span>活動 1 項（未複核）</span></p>');
  assert.ok(!/\d+ 項/.test(nearbyPromoLine('mos', onlyHeld, { ...NCTX, today: '2026-12-26' })), '對照落後時不說件數');
  // 已複核、只是內容太久沒重新確認：不能說成「只讀過一次」
  const old = live();
  for (const p of old.promos) if (p.channelId === 'starbucks') p.source.verifiedAt = '2026-12-09';
  assert.match(textOf(nearbyPromoDetail('starbucks', old, NCTX)), /星巴克有 4 項活動，內容還沒複核或太久沒重新確認，先不列在這裡。/);
  assert.deepEqual(lineOf('starbucks', old), ['活動 4 項（未複核或太久沒重新確認）']);
  // 店家活動頁上一筆都沒有、只有保留或還沒整理的：不寫件數，連到官方活動入口；沒列出來的（overflow）不會單獨出現
  onlyHeld.promos = onlyHeld.promos.filter((p) => p.channelId !== 'mos');
  const unread = nearbyPromoDetail('mos', onlyHeld, NCTX);
  assert.match(textOf(unread), /2026\/12\/24 對照過摩斯漢堡官網的活動清單，有公告本站還沒整理或讀不準，先不列在這裡，請看官方活動入口。/);
  assert.ok(!/\d+ 項/.test(textOf(unread)) && /<a href="https:\/\/[^"]*mos/.test(unread) && !unread.includes('看店家活動頁') && !unread.includes('沒有可列'), unread);
  // 兩三天沒對照、清單異常：先不列，連到店家活動頁
  const aging = nearbyPromoDetail('starbucks', data, { ...NCTX, today: '2026-12-26' });
  assert.equal(textOf(aging), '星巴克的店家活動星巴克的店家活動自 2026/12/24 之後還沒能再對照官網，這裡先不列。看店家活動頁');
  assert.equal(cardsOf(aging).length, 0);
  const suspect = live();
  suspect.brands[0].state = 'suspect';
  assert.match(textOf(nearbyPromoDetail('starbucks', suspect, NCTX)), /^星巴克的店家活動最近一次讀到的星巴克官網活動清單和前一次差很多，本站還沒確認，這裡先不列。看店家活動頁$/);
  // 收起（4 天以上、從沒對照過）、等人確認、暫停、不收錄：一句話加官方入口
  const stale = nearbyPromoDetail('starbucks', data, { ...NCTX, today: '2026-12-28' });
  assert.match(stale, /<p>星巴克的活動自 2026\/12\/24 之後沒能對照官網，先收起來。<a href="https:\/\/www\.starbucks\.com\.tw\/stores\/allevent\.jspx" target="_blank" rel="noopener nofollow">星巴克官方活動入口 ↗<\/a><\/p>/);
  assert.match(textOf(nearbyPromoDetail('seven-eleven', data, NCTX)), /7-ELEVEN的活動還沒有對照過官網，先不列。7-ELEVEN官方活動入口 ↗$/);
  const review = live();
  review.brands[0].state = 'review';
  assert.match(textOf(nearbyPromoDetail('starbucks', review, NCTX)), /本站正在確認星巴克官網的活動清單，先收起來。星巴克官方活動入口 ↗$/);
  review.brands[0].state = 'paused';
  assert.match(nearbyPromoDetail('starbucks', review, NCTX), /<a href="https:\/\/www\.starbucks\.com\.tw\/stores\/allevent\.jspx"/);
  assert.equal(textOf(nearbyPromoDetail('costco', data, NCTX)), '好市多 Costco的店家活動本站沒有收錄好市多 Costco的店家活動（官方使用條款明文禁止自動化蒐集）。沒收錄不代表沒有活動。好市多 Costco官方活動入口 ↗');
  // 資料裡的官方入口不是 https 時不輸出連結
  const badUrl = live();
  badUrl.brands.find((b) => b.channel === 'costco').promoUrl = 'javascript:alert(1)';
  assert.ok(!nearbyPromoDetail('costco', badUrl, NCTX).includes('<a '));
});

test('搜尋建議的活動類型：件數和店家活動頁的篩選同一個算法，收著沒列與過期的不算，一項都沒有就不建議', () => {
  const ctx = { today: DAY };
  const data = live();
  const show = (text, d = data, c = ctx) => suggestFilters(text, d, c).map((x) => x.show).join();
  // 用頁面上的卡片（data-* 屬性）另外算一次：兩邊要一樣多
  const recs = [...promosPage.matchAll(/<article class="p-card" ([^>]*)>/g)].map((m) => core.fromDataset(Object.fromEntries([...m[1].matchAll(/data-([a-z]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]))));
  assert.equal(recs.length, data.promos.length);
  const on = recs.filter((r) => core.promoStatus(r, DAY) !== 'ended');
  const want = { bogo: on.filter(core.isBogo).length, today: on.filter((r) => core.appliesOn(r, DAY)).length, soon: on.filter((r) => core.endsSoon(r, DAY)).length };
  assert.ok(Object.values(want).every((n) => n > 0), JSON.stringify(want));
  // 件數後面寫出算進了哪幾種有限制的：限定付款方式的、未複核的
  const keep = { bogo: core.isBogo, today: (p) => core.liveOn(p, DAY), soon: (p) => core.endsSoon(p, DAY) };
  const limits = (kind, d = data) => { const l = d.promos.filter((p) => core.promoStatus(p, DAY) !== 'ended' && keep[kind](p)); const w = [l.some((p) => p.payLimit) && '限卡', l.some((p) => !p.confirmed) && '未複核'].filter(Boolean).join('與'); return w && `・含${w}`; };
  assert.deepEqual([limits('bogo'), limits('today')], ['・含限卡', '・含未複核'], '固定資料兩種都要有，才驗得到');
  assert.deepEqual(suggestFilters('買一送一', data, ctx), [{ show: 'bogo', label: '買一送一', count: `${want.bogo} 項活動${limits('bogo')}` }]);
  assert.deepEqual(suggestFilters('今天', data, ctx), [{ show: 'today', label: '今天在期間內', count: `${want.today} 項活動${limits('today')}` }]);
  assert.deepEqual(suggestFilters('快結束', data, ctx), [{ show: 'soon', label: `快結束（${core.SOON_DAYS} 天內）`, count: `${want.soon} 項活動${limits('soon')}` }]);
  // 官網清單還在確認中的品牌：件數照店家活動頁算進去（首頁那一行不算），所以寫「含確認中」；三種都有時用頓號與「與」相接
  const sus = live();
  sus.brands.find((b) => b.channel === 'starbucks').state = 'suspect';
  assert.deepEqual(suggestFilters('今天', sus, ctx).map((x) => x.count), [`${want.today} 項活動・含未複核與確認中`]);
  sus.promos.find((p) => p.channelId === 'starbucks' && core.liveOn(p, DAY)).payLimit = '限聯名卡';
  assert.deepEqual(suggestFilters('今天', sus, ctx).map((x) => x.count), [`${want.today} 項活動・含限卡、未複核與確認中`]);
  // 打到一半、數字與全形、空白、多打幾個字都對得上
  for (const t of ['買', '買一', '買1送1', '買１送１', ' 買 一 送 一 ', '咖啡買一送一']) assert.equal(show(t), 'bogo', t);
  for (const t of ['今', '今日', '今天活動', '今天有什麼活動']) assert.equal(show(t), 'today', t);
  for (const t of ['快', '快到期', '結束', '即將結束']) assert.equal(show(t), 'soon', t);
  assert.equal(show('活動'), 'bogo,today,soon');
  for (const t of ['', ' ', '一', '1', '11', '天', '的', '全聯', '711', 'zzz', null]) assert.equal(show(t), '', String(t));
  // 沒載到、關著、全部收著沒列、那一種一項都沒有：不建議，也不印 0
  for (const d of [null, { ok: false }, { ok: false, off: true }]) assert.deepEqual(suggestFilters('買一送一', d, ctx), []);
  assert.deepEqual(suggestFilters('活動', data, { today: '2026-12-29' }), []);
  const none = live();
  none.promos = none.promos.filter((p) => !core.isBogo(p));
  assert.equal(show('活動', none), 'today,soon');
  // 等人確認、暫停的品牌不算
  const odd = live();
  const bogoBrand = odd.promos.find(core.isBogo).channelId;
  odd.brands.find((b) => b.channel === bogoBrand).state = 'review';
  const less = data.promos.filter((p) => core.isBogo(p) && p.channelId !== bogoBrand).length;
  assert.deepEqual(suggestFilters('買一送一', odd, ctx).map((x) => x.count), less ? [`${less} 項活動${limits('bogo', { promos: data.promos.filter((p) => p.channelId !== bogoBrand) })}`] : []);
});

test('搜尋建議的品牌：後面寫今天有幾項，和品牌格同一個寫法；沒有、收著沒列、異常與沒收錄的不寫', () => {
  const data = live();
  const tiles = homeSummary(data, { today: DAY }).tiles;
  const at = (ch, d = data, today = DAY) => suggestBrand(ch, d, { today });
  let some = 0;
  for (const [ch, t] of tiles) { const has = /今天 [1-9]/.test(t); if (has) some++; assert.equal(at(ch), has ? `活動${t}` : '', ch); }
  assert.ok(some >= 2);
  // 今天的活動裡有限定付款方式的：後面寫出來（未複核的品牌格已經寫了，不重複）
  const pay = live();
  pay.promos.find((p) => p.channelId === 'mos' && p.confirmed && core.liveOn(p, DAY)).payLimit = '限聯名卡';
  assert.equal(at('mos', pay), `活動${tiles.get('mos')}・含限卡`);
  assert.equal(at('costco'), '');
  assert.equal(at('carrefour'), '');
  assert.equal(at('starbucks', data, '2026-12-29'), '');
  for (const state of ['suspect', 'review', 'paused', 'stale']) { const d = live(); d.brands.find((b) => b.channel === 'starbucks').state = state; assert.equal(at('starbucks', d), '', state); }
  for (const d of [null, { ok: false }]) assert.equal(at('starbucks', d), '');
});

test('首頁的項數與品牌格：只算今天在期間內的；全部未複核的標明；收著沒列與清單異常的寫原因、不算進去', () => {
  const data = live();
  const s = homeSummary(data, { today: DAY });
  const n = (ch) => data.promos.filter((p) => p.channelId === ch && ['today', 'today-timed'].includes(core.promoStatus(p, DAY))).length;
  const unsure = (ch) => data.promos.filter((p) => p.channelId === ch && !p.confirmed && ['today', 'today-timed'].includes(core.promoStatus(p, DAY))).length;
  const chans = ['starbucks', 'louisa', 'mos', 'pxmart', 'cosmed'];
  for (const ch of chans) assert.equal(s.tiles.get(ch), n(ch) ? (unsure(ch) ? `今天 ${n(ch)}・${unsure(ch) === n(ch) ? '' : '含'}未複核` : `今天 ${n(ch)} 項`) : '今天 0 項', ch);
  assert.ok(chans.some((ch) => unsure(ch) > 0 && unsure(ch) < n(ch)), '固定資料要有「部分未複核」的品牌，才測得到標明');
  assert.equal(s.tiles.get('seven-eleven'), '待對照');
  assert.ok(!s.tiles.has('costco'), '沒有收錄的品牌不放');
  assert.equal(s.total, data.promos.length);
  assert.equal(s.line, `12/24（四）：${chans.filter((ch) => n(ch)).length} 個品牌有 ${chans.reduce((a, ch) => a + n(ch), 0)} 項活動在期間內，含未複核的。`);
  const pay = live();
  pay.promos.find((p) => p.channelId === 'pxmart' && core.promoStatus(p, DAY) === 'today').payLimit = '限聯名卡';
  assert.match(homeSummary(pay, { today: DAY }).line, /，含限卡與未複核的。$/);
  // 全部未複核
  const un = live();
  for (const p of un.promos) if (p.channelId === 'mos') p.confirmed = false;
  assert.equal(homeSummary(un, { today: DAY }).tiles.get('mos'), `今天 ${n('mos')}・未複核`);
  // 沒有限卡也沒有未複核的：不寫「含…」
  const clean = live();
  clean.promos = clean.promos.filter((p) => p.confirmed && !p.payLimit);
  assert.match(homeSummary(clean, { today: DAY }).line, /項活動在期間內。$/);
  // 清單異常、等人確認、暫停、太久沒對照
  const odd = live();
  const set = (ch, state) => { odd.brands.find((b) => b.channel === ch).state = state; };
  set('starbucks', 'suspect'); set('mos', 'review'); set('pxmart', 'paused');
  const o = homeSummary(odd, { today: DAY });
  assert.deepEqual(['starbucks', 'mos', 'pxmart'].map((ch) => o.tiles.get(ch)), ['確認中', '確認中', '暫停']);
  const late = homeSummary(live(), { today: '2026-12-29' });
  assert.ok(chans.every((ch) => late.tiles.get(ch) === '待對照') && late.total === 0);
  // 全部收著沒列：不是沒有活動，不能說「沒有日期在期間內的」
  assert.equal(late.line, '12/29（二）：有品牌的活動先不列在這裡，不代表沒有活動。點品牌看原因與官網。');
  for (const state of ['stale', 'review', 'suspect', 'paused']) {
    const held = live();
    for (const b of held.brands) if (b.state !== 'off') b.state = state;
    const line = homeSummary(held, { today: DAY }).line;
    assert.ok(!line.includes('沒有日期在期間內') && line.includes('不代表沒有活動'), `${state}：${line}`);
  }
  // 品牌都對照過、真的一項都沒有：才說沒有
  const bare = live();
  bare.promos = [];
  for (const b of bare.brands) if (b.state !== 'off') Object.assign(b, { state: 'ok', reconciledAt: DAY });
  assert.equal(homeSummary(bare, { today: DAY }).line, '12/24（四）：本站收錄的活動裡，沒有日期在期間內的。');
  // 算進去的品牌已經兩三天沒對照：在項數後面照實說
  assert.match(homeSummary(live(), { today: '2026-12-26' }).line, /項活動在期間內，含.*的。有品牌這幾天沒能再對照官網。$/);
  assert.equal(homeSummary({ ok: false }, { today: DAY }), null, '沒載到：維持靜態頁的字');
});

test('首頁查詢結果的活動段落：最多 3 張、寫出項數、連到品牌頁；五種狀況各有說法', () => {
  const data = live();
  const star = finderPromos('starbucks', data, NCTX);
  assert.match(star, /^<h3>店家活動<\/h3><p class="p-brand-note">列出 4 項，\d 項今天在期間內<\/p><div class="p-jump"><a href="#r-cards">刷哪張卡<span aria-hidden="true"> ↓<\/span><\/a><\/div><div class="p-cards"><article class="p-card" id="fp-/);
  const cards = cardsOf(star);
  assert.equal(cards.length, 3);
  for (const c of cards) { assert.match(c, /<h4 class="p-title"/); assert.deepEqual(checkPromoCard(c, { hosts: ['www.starbucks.com.tw'], static: false }), []); }
  // 活動和刷卡排行上下相接：中間要說清楚兩者能不能併用沒有核對
  assert.ok(star.endsWith(`</div><p class="muted small">${PROMO_TEXT.brand.channelNote}</p><p><a href="./channels/starbucks/#promos">看星巴克全部活動<span aria-hidden="true"> →</span></a></p>`));
  assert.ok(finderPromos('starbucks', data, { ...NCTX, spa: true, href: (p) => `#${p.replace(/\/$/, '').replace(/\//g, '--')}` }).includes('<a href="#channels--starbucks">'));
  // 使用者自己選的店：全部未複核也列，並寫明
  const un = live();
  for (const p of un.promos) if (p.channelId === 'mos') p.confirmed = false;
  const mos = finderPromos('mos', un, NCTX);
  assert.match(textOf(mos), /列出 2 項，\d 項今天在期間內，本站還沒複核/);
  for (const c of cardsOf(mos)) assert.match(c, /<span class="p-tag">[^<]*未複核<\/span>/);
  // 沒有收錄、對照過但 0 項、太久沒對照、清單異常
  assert.equal(finderPromos('costco', data, NCTX), '<p class="p-brand-note">本站沒有收錄好市多 Costco的活動，不代表沒有活動。<a href="https://www.costco.com.tw/" target="_blank" rel="noopener nofollow">好市多 Costco官方活動入口 ↗</a></p>');
  const none = live();
  none.promos = none.promos.filter((p) => p.channelId !== 'starbucks');
  assert.match(textOf(finderPromos('starbucks', none, NCTX)), /12\/24 對照過官網，沒有符合收錄條件的活動。星巴克官方活動入口 ↗$/);
  assert.match(textOf(finderPromos('starbucks', data, { ...NCTX, today: '2026-12-28' })), /星巴克的活動自 2026\/12\/24 之後沒能對照官網，先收起來。/);
  assert.match(textOf(finderPromos('seven-eleven', data, NCTX)), /7-ELEVEN的活動還沒有對照過官網，先不列。/);
  assert.match(finderPromos('starbucks', data, { ...NCTX, today: '2026-12-26' }), /<p class="p-aging">/);
  const suspect = live();
  suspect.brands[0].state = 'suspect';
  assert.equal(cardsOf(finderPromos('starbucks', suspect, NCTX)).length, 0);
  // 設定檔沒有的通路、還沒載到、功能關閉、代號不對：什麼都不印
  assert.equal(finderPromos('carrefour', data, NCTX), '');
  for (const d of [null, { ok: false }, { ok: false, off: true }]) assert.equal(finderPromos('starbucks', d, NCTX), '');
  assert.equal(finderPromos('"><script>', data, NCTX), '');
});
