// 換期日：首頁查詢器、換期提醒、到期清單、攻略頁。用日期固定的資料建兩份（換期前、換期後），
// 確認「還沒重建的舊頁面到了新日期」（瀏覽器端用的純函式配舊頁面的標記）和「當天重建的版本」說同樣的話。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, cpSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, isLive, validity, daysBetween, pendingStats, allExpired, windowItems, rank } from '../src/assets/engine.js';
import { pendingText, pendingBrief, pendingListText, nextChip, ownGoneNote, resultsList, placeSummary } from '../src/assets/render.js';
import { withNextTerm, termlessId, briefText } from '../scripts/next-term.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SITE_URL|REPO_URL|OUT_DIR|DATA_DIR|LINK_STYLE|SPA|CI|GITHUB_ACTIONS|VERCEL.*|CF_PAGES.*|GEO_DIR|MAP_CONFIG|GAME_CONFIG|GEO_STRICT|PROMO_CONFIG|PROMO_STATE|PROMOS_.*|BUILD_DATE)$/.test(k)));
const made = [];
after(() => { for (const p of made) rmSync(p, { recursive: true, force: true }); });

const OLD = '2026-12-25';
const NEW = '2027-01-02';
const source = { url: 'https://example.com/', title: '官方頁', method: 'page', confidence: 'high', verifiedAt: '2026-12-20' };
const R = (id, o) => ({ id, title: id, channels: ['cat-general'], rate: 1, cap: { type: 'none' }, requirements: [], audience: 'all', validFrom: null, validUntil: null, source, ...o });

/** 第 0 張全數到期；第 1 張一般消費到期沒有接續、另有新活動；第 2 張有下一期；第 3 張需登錄的新活動；第 4 張在緩衝天數內到期。其餘沒有期限。 */
function fixture(cards) {
  const end = { validUntil: '2026-12-31' };
  const next = { validFrom: '2027-01-01', validUntil: '2027-06-30' };
  cards.forEach((c, i) => { c.rewards = [R(`x${i}-general`, {})]; delete c.expired; delete c.pendingRefresh; });
  cards[0].rewards = [R('a-general-2026', end), R('a-momo-2026', { ...end, channels: ['momo'], rate: 3 })];
  cards[1].rewards = [R('b-general', end), R('b-japan', { ...end, channels: ['japan'], rate: 2.5 }), R('b-japan-pay', { ...end, channels: ['japan'], rate: 4 }), R('b-japan-pay-2027h1', { ...next, channels: ['japan'], rate: 5 })];
  cards[2].rewards = [R('c-general-2026h2', end), R('c-general-2027h1', next)];
  cards[3].rewards = [R('d-general', {}), R('d-reg-2027q1', { validFrom: '2027-01-01', validUntil: '2027-03-31', channels: ['momo'], needRegistration: true }), R('d-reg-2026', { ...end, channels: ['momo'], needRegistration: true })];
  cards[4].rewards = [R('e-general', {}), R('e-momo', { validUntil: '2027-02-28', channels: ['momo'] })];
}
const dataDir = mkdtempSync(join(tmpdir(), 'luopan-roll-'));
made.push(dataDir);
mkdirSync(join(dataDir, 'site'));
for (const f of ['channels', 'cards', 'accounts', 'payments', 'merchants', 'invest']) {
  const doc = JSON.parse(readFileSync(join(root, 'data/site', `${f}.json`), 'utf8'));
  if (f === 'cards') fixture(doc);
  const still = (list) => { for (const r of list || []) { r.validFrom = null; r.validUntil = null; } };
  if (f === 'payments') for (const p of doc) still(p.rewards);
  if (f === 'accounts') for (const a of doc) still(a.tiers);
  if (f === 'merchants') doc.forEach((m, i) => { if (i === 0) m.tips = []; still(m.tips); });
  writeFileSync(join(dataDir, 'site', `${f}.json`), JSON.stringify(doc));
}
for (const f of ['channels.json', 'freshness.json', 'source-state.json']) if (existsSync(join(root, 'data', f))) cpSync(join(root, 'data', f), join(dataDir, f));
function build(day) {
  const name = `dist-test-roll-${process.pid}-${day}`;
  made.push(join(root, name));
  const r = spawnSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...env, OUT_DIR: name, DATA_DIR: dataDir, BUILD_DATE: day }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return (rel) => readFileSync(join(root, name, rel), 'utf8');
}
const old = build(OLD);
const now = build(NEW);
const site = JSON.parse(old('data/site-data.json'));
const index = buildIndex(site.channels);
const total = site.cards.length;

const pendOld = pendingStats(site.cards, index, NEW);
const noteOf = (html, id) => (html.match(new RegExp(`<p class="stale" id="${id}"[^>]*>([^<]*)</p>`)) || [])[1];
const stat = (html) => Number((html.match(/<b id="stat-rules">(\d+)<\/b>/) || [])[1]);
const section = (html, head) => html.split('<section').map((x) => `<section${x}`).find((x) => x.includes(head)) || '';
const unhtml = (s) => s.replace(/<[^>]+>/g, '');
/** 舊頁面的一個「N 天內到期」區塊，在 day 這一天會列出哪幾組（和 app.js 的 refreshWindow 同一個判斷）。 */
function windowOn(sec, day) {
  const days = Number(sec.match(/data-live-window="(\d+)"/)[1]);
  return [...sec.matchAll(/data-live-row data-until="([^"]+)" data-items="([^"]+)"[^>]*>[\s\S]*?<strong>([^<]+)<\/strong>/g)].map(([, until, spec, owner]) => {
    const on = windowItems(until, spec, days, day).filter((x) => x.on);
    return { until, owner, n: on.length, chip: nextChip(on.filter((x) => x.next).length, on.length) };
  }).filter((x) => x.n);
}
/** 靜態 HTML 裡（沒有 JavaScript 時）看得見的組。 */
const visible = (sec) => [...sec.matchAll(/data-live-row data-until="([^"]+)" data-items="[^"]+"( hidden)?>[\s\S]*?<strong>([^<]+)<\/strong>[\s\S]*?<span data-live-n>(\d+)<\/span>[\s\S]*?<span data-live-next>(<span[^>]*>[^<]*<\/span>)/g)]
  .filter((m) => !m[2]).map(([, until, , owner, n, chip]) => ({ until, owner, n: Number(n), chip }));

test('換期提醒：全數到期與部分到期分開算；同一張卡只要有通路沒有接續就算部分到期', () => {
  assert.deepEqual(pendOld, { full: 1, partial: 1 });
  assert.deepEqual(pendingStats(site.cards, index, OLD), { full: 0, partial: 0 });
  // 合併時剔除過期紀錄之後（重建版的資料形狀），張數不變
  const merged = site.cards.map((c) => ({ ...c, rewards: c.rewards.filter((r) => validity(r, NEW) !== 'expired'), expired: c.rewards.filter((r) => validity(r, NEW) === 'expired').map(({ channels, validUntil, audience }) => ({ channels, validUntil, audience })) }));
  assert.deepEqual(pendingStats(merged, index, NEW), pendOld);
  const partial = (...rewards) => pendingStats([{ rewards }], index, NEW).partial;
  const momo = R('m', { channels: ['momo'], validUntil: '2026-12-31' });
  // 指名通路的活動到期，只剩一般消費回饋：和信用卡列表、卡片頁一樣算部分到期（一般消費不是那一檔活動的接續）
  assert.equal(partial(R('g', {}), momo), 1);
  assert.equal(partial(R('g', { excludeChannels: ['momo'] }), momo), 1);
  // 同一通路或它直接所屬的類別有到期日更晚的回饋：不算；類別的條款排除了那個通路、或只有限新戶的：算
  const cat = (o) => R('c', { channels: [index.get('momo').category], ...o });
  assert.equal(partial(R('g', {}), momo, R('m2', { channels: ['momo'], validUntil: '2027-06-30' })), 0);
  assert.equal(partial(R('g', {}), momo, cat({})), 0);
  assert.equal(partial(R('g', {}), momo, cat({ excludeChannels: ['momo'] })), 1);
  assert.equal(partial(R('g', {}), momo, cat({ audience: 'new' })), 1);
});

test('部分到期的張數：首頁、到期清單、附近清單用的 pendingStats，和信用卡列表標示的張數在每個換期日都相同', () => {
  // 第 5 張：指名通路的活動在緩衝天數之後到期，只剩一般消費；第 6 張：限新戶的到期，另有同通路的一般回饋接續；
  // 第 7 張：限新戶的由下一檔限新戶的接續（不算）；第 8 張：待確認的資料不接續適用對象不同的回饋（算）。這兩張要靠重建版 expired 裡的適用對象與待確認標記才判斷得出來
  const doc = JSON.parse(readFileSync(join(dataDir, 'site/cards.json'), 'utf8'));
  doc[5].rewards = [R('f-general', {}), R('f-thsr', { channels: ['thsr'], validUntil: '2027-03-31', audience: 'new' })];
  doc[6].rewards = [R('g-general', {}), R('g-thsr', { channels: ['thsr'], validUntil: '2027-03-31', audience: 'new' }), R('g-thsr-2027', { channels: ['thsr'], validUntil: '2027-12-31' })];
  const low = { audience: 'condition', source: { ...source, confidence: 'low' } };
  doc[7].rewards = [R('h-general', {}), R('h-thsr', { channels: ['thsr'], validUntil: '2027-03-31', audience: 'new' }), R('h-thsr-2027', { channels: ['thsr'], validUntil: '2027-12-31', audience: 'new' })];
  doc[8].rewards = [R('i-general', {}), R('i-thsr', { channels: ['thsr'], validUntil: '2027-02-28' }), R('i-thsr-low', { ...low, channels: ['thsr'], validUntil: '2027-03-31' }), R('i-thsr-low-2027', { ...low, channels: ['thsr'], validUntil: '2027-12-31' })];
  const listed = (html, day) => [...html.matchAll(/<li class="card"[\s\S]*?<\/li>/g)].filter(([li]) => [...li.matchAll(/<p class="muted"([^>]*)>([\s\S]*?)<\/p>/g)].some(([, a, t]) => {
    const at = (k) => (a.match(new RegExp(`data-day-${k}="([^"]+)"`)) || [])[1];
    return t.includes('部分回饋已到期') && !(at('from') && day < at('from')) && !(at('until') && day > at('until'));
  })).length;
  const from = (day, cards) => {
    const dir = mkdtempSync(join(tmpdir(), 'luopan-roll-'));
    made.push(dir);
    cpSync(dataDir, dir, { recursive: true });
    writeFileSync(join(dir, 'site/cards.json'), JSON.stringify(cards));
    const name = `dist-test-roll-${process.pid}-n${day}`;
    made.push(join(root, name));
    const r = spawnSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...env, OUT_DIR: name, DATA_DIR: dir, BUILD_DATE: day }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return { list: readFileSync(join(root, name, 'cards/index.html'), 'utf8'), data: JSON.parse(readFileSync(join(root, name, 'data/site-data.json'), 'utf8')) };
  };
  const stale = from(OLD, doc);
  for (const [day, want] of [['2027-01-01', 1], ['2027-03-01', 3], ['2027-04-01', 5], ['2027-07-01', 4]]) {
    // 重建版：過期的已經剔除，只剩 expired 裡的欄位（和 merge-research.mjs 的輸出一樣）
    const merged = doc.map((c) => {
      const gone = c.rewards.filter((r) => validity(r, day) === 'expired');
      return gone.length ? { ...c, rewards: c.rewards.filter((r) => !gone.includes(r)), expired: gone.map(({ channels, validUntil, title, rate, audience, source: s }) => ({ channels, validUntil, title, rate, audience, ...(s.confidence === 'low' ? { source: { confidence: 'low' } } : {}) })) } : c;
    });
    const fresh = from(day, merged);
    const n = (x) => [pendingStats(x.data.cards, index, day).partial, listed(x.list, day)];
    assert.deepEqual([n(stale), n(fresh)], [[want, want], [want, want]], day);
  }
});

test('換期提醒：舊頁面依新日期算出來的文字和重建版相同（首頁、通路頁、到期清單）', () => {
  const want = pendingText(pendOld.full, total, pendOld.partial);
  assert.match(want, /有 1 張的優惠已經到期[\s\S]*另有 1 張卡的部分優惠（例如一般消費）也已到期、尚未補上新一期/);
  assert.equal(noteOf(now('index.html'), 'pending-note'), want);
  assert.equal(noteOf(now('channels/momo/index.html'), 'pending-note'), want);
  const list = pendingListText(pendOld.full, total, pendOld.partial);
  assert.equal(noteOf(now('deadlines/index.html'), 'dl-pending'), list);
  assert.ok(!list.includes('排行'), '到期清單沒有排行');
  for (const [rel, id] of [['index.html', 'pending-note'], ['deadlines/index.html', 'dl-pending']]) assert.match(old(rel), new RegExp(`id="${id}" hidden></p>`));
  // 重建版的 site-data.json 帶著算部分到期要用的資料
  const d = JSON.parse(now('data/site-data.json'));
  assert.deepEqual(pendingStats(d.cards, buildIndex(d.channels), NEW), pendOld);
});

test('換期提醒的文字：只有全數、只有部分、都沒有', () => {
  assert.ok(!pendingText(21, 45).includes('另有'));
  assert.match(pendingText(0, 45, 3), /45 張卡中，有 3 張的部分優惠（例如一般消費）已經到期、尚未補上新一期/);
  assert.equal(pendingBrief(21), '換期提醒：目前的排行不含 21 張優惠已到期、新一期還在查核的卡。');
  assert.match(pendingBrief(21, 6), /不含 21 張[\s\S]*另有 6 張卡的部分優惠/);
  assert.match(pendingBrief(0, 6), /有 6 張卡的部分優惠/);
  assert.deepEqual([pendingText(0, 45), pendingBrief(0), pendingListText(0, 45)], ['', '', '']);
});

test('首頁的回饋規則筆數不含已到期的，舊頁面依新日期算和重建版相同', () => {
  const on = (day) => site.cards.reduce((n, c) => n + c.rewards.filter((r) => validity(r, day) !== 'expired').length, 0);
  assert.equal(stat(old('index.html')), on(OLD));
  assert.equal(stat(now('index.html')), on(NEW));
  assert.equal(on(OLD) - on(NEW), 7);
});

test('到期清單：60 天內與首頁的 21 天內，舊頁面依新日期列出的項目、筆數與標籤和重建版相同', () => {
  for (const [rel, head] of [['deadlines/index.html', '天內到期（'], ['index.html', '21 天內到期']]) {
    const a = section(old(rel), head), b = section(now(rel), head);
    assert.deepEqual(visible(a), windowOn(a, OLD), `${rel}：沒有 JavaScript 時就是建置日的樣子`);
    assert.deepEqual(visible(b), windowOn(b, NEW), rel);
    assert.deepEqual(windowOn(a, NEW), windowOn(b, NEW), `${rel}：舊頁面配新日期`);
  }
  const dl = section(now('deadlines/index.html'), '天內到期（');
  assert.ok(visible(dl).length === 1 && visible(dl)[0].until === '2027-02-28', '換期後往前推，列出原本超出 60 天的項目');
  assert.match(dl, /<span data-live-count>1<\/span> 個項目、共 <span data-live-items>1<\/span> 筆/);
  const home = section(now('index.html'), '21 天內到期');
  assert.match(home, /<p class="muted" data-live-empty data-over="這一頁太久沒有更新，這裡只列得到 2027\/02\/22 為止到期的項目，清單可能不完整。">目前沒有即將到期的資料。<\/p>/);
  assert.equal(visible(home).length, 0);
  // 超過緩衝天數時到期清單也不完整：連結文字的「完整」跟著收起（data-live-sure）
  assert.match(home, />看<span data-live-sure>完整<\/span>到期清單/);
});

test('到期清單：頁面超過緩衝天數沒重建時，不寫確定的筆數，不管還剩幾筆都說明清單不完整', () => {
  const html = section(old('deadlines/index.html'), '天內到期（');
  assert.match(html, /<h2>60 天內到期（<span data-live-sure>[^（）]*<\/span><span data-live-unsure hidden>清單可能不完整<\/span>）<\/h2>/);
  const over = html.match(/data-live-empty data-over="([^"]+)"/)[1];
  assert.equal(over, '這一頁太久沒有更新，這裡只列得到 2027/03/25 為止到期的項目，清單可能不完整。');
  // 直接執行 app.js 的 refreshWindow：假的節點只回答它會問的選擇器
  const js = readFileSync(join(root, 'src/assets/app.js'), 'utf8');
  const fn = js.match(/\nfunction refreshWindow\([\s\S]*?\n}\n/)[0];
  const on = (TODAY) => {
    const [sure, unsure, empty] = [{ hidden: false }, { hidden: true }, { hidden: true, textContent: '目前沒有。', dataset: { over } }];
    const rows = [...html.matchAll(/data-live-row data-until="([^"]+)" data-items="([^"]+)"/g)].map(([, until, items]) => ({ dataset: { until, items } }));
    const map = { '[data-live-row]': rows, '[data-live-sure]': [sure], '[data-live-unsure]': [unsure], '[data-live-empty]': [empty] };
    const g = { dataset: { liveWindow: '60', liveBuffer: '30' } };
    new Function('$$', 'TODAY', 'built', 'daysBetween', 'windowItems', 'nextChip', 'g', `${fn}refreshWindow(g);`)((s, el) => (el === g ? map[s] || [] : []), TODAY, OLD, daysBetween, windowItems, nextChip, g);
    return { rows: rows.filter((r) => !r.hidden).length, sure: !sure.hidden, unsure: !unsure.hidden, note: empty.hidden ? '' : empty.textContent };
  };
  assert.deepEqual(on('2027-01-24'), { rows: 1, sure: true, unsure: false, note: '' }, '第 30 天還在緩衝天數內');
  assert.deepEqual(on('2027-01-25'), { rows: 1, sure: false, unsure: true, note: over }, '還有項目時也要說明');
  assert.deepEqual(on('2027-03-20'), { rows: 0, sure: false, unsure: true, note: over });
  assert.deepEqual(on(OLD).note, '');
});

test('到期清單：需要登錄的項目，生效前先隱藏、生效後才列；過期的收起', () => {
  const rows = (html) => [...section(html, '需要登錄才有回饋').matchAll(/<li data-reward data-live-row( hidden)?>([\s\S]*?)<\/li>/g)].map((m) => ({ hidden: !!m[1], text: unhtml(m[2]), from: m[2].match(/data-from="([^"]*)"/)[1] || null, until: m[2].match(/data-until="([^"]*)"/)[1] || null }));
  const a = rows(old('deadlines/index.html')), b = rows(now('deadlines/index.html'));
  const live = (list, day) => list.filter((r) => isLive({ validFrom: r.from, validUntil: r.until }, day));
  assert.deepEqual(a.filter((r) => !r.hidden), live(a, OLD));
  assert.deepEqual(live(a, NEW).map((r) => [r.from, r.until]), b.filter((r) => !r.hidden).map((r) => [r.from, r.until]));
  const soon = a.find((r) => r.text.includes('d-reg-2027q1'));
  assert.ok(soon.hidden && soon.text.endsWith('2027/03/31 止'), soon.text);
  assert.ok(!b.some((r) => r.text.includes('d-reg-2026')));
  const n = (html) => Number(html.match(/需要登錄才有回饋（<span data-live-count>(\d+)</)[1]);
  assert.deepEqual([n(old('deadlines/index.html')), n(now('deadlines/index.html'))], [live(a, OLD).length, live(a, NEW).length]);
  assert.match(section(old('deadlines/index.html'), '需要登錄才有回饋'), /^<section data-live-group="live">/);
});

test('到期清單：後續權益逐筆判斷，分成全部、部分、未見三種', () => {
  const rows = windowOn(section(old('deadlines/index.html'), '天內到期（'), OLD);
  const chip = (i) => unhtml(rows.find((r) => r.owner === `${site.cards[i].issuer} ${site.cards[i].name}`).chip);
  assert.equal(chip(0), '後續權益未見公告');
  assert.equal(chip(1), '部分已收錄後續權益（1／3 筆）');
  assert.equal(chip(2), '已收錄後續權益');
  const block = old('deadlines/index.html').match(/<details class="dl-group"[^>]*data-items="\|0,\|0,\|1"[\s\S]*?<\/details>/)[0];
  assert.equal((block.match(/未見下一期/g) || []).length, 2);
  assert.equal((block.match(/已收錄下一期/g) || []).length, 1);
});

test('下一期的比對：同方案的 id、同樣的適用通路、利率級距；別的新活動不算', () => {
  assert.equal(termlessId('cathay-cube-general-2026'), termlessId('cathay-cube-general-2027h1'));
  assert.equal(termlessId('ileo-2027h1-mobilepay'), 'ileo-mobilepay');
  const end = { validUntil: '2026-12-31' }, next = { validFrom: '2027-01-01' };
  const base = R('o-overseas', { ...end, channels: ['cat-overseas'] }), general = R('o-base', end);
  assert.deepEqual([...withNextTerm([base, general, R('o-overseas-bonus-2027q1', { ...next, channels: ['cat-overseas'], rate: 6 })])], [base]);
  // 同通路但適用對象不同（人人可用的檔期 → 會員等級制）是另一個方案，不算下一期
  const xmas = R('wallet-xmas', { ...end, channels: ['cat-convenience'], rate: 2, audience: 'all' });
  assert.equal(withNextTerm([xmas, R('wallet-tier-gold-2027q1', { ...next, channels: ['cat-convenience'], rate: 2, audience: 'condition' })]).size, 0);
  // 一筆新的只接一筆舊的；同時存在、不是接在到期日之後的不算
  const x = R('x', { ...end, rate: 1 }), y = R('y', { ...end, rate: 3 });
  assert.equal(withNextTerm([x, y, R('z', { ...next, rate: 3 })]).size, 1);
  assert.equal(withNextTerm([x, R('w', { validFrom: '2026-12-01' })]).size, 0);
  const tier = { rate: 2, from: 0, upTo: 120000, audience: 'all', validUntil: '2026-12-31' };
  assert.equal(withNextTerm([tier, { ...tier, upTo: 150000, validFrom: '2027-01-01', validUntil: null }]).size, 1);
  assert.equal(withNextTerm([tier, { ...tier, audience: 'new', validFrom: '2027-01-01', validUntil: null }]).size, 0);
  assert.equal(withNextTerm([{ text: '作法', validUntil: '2026-12-31' }, { text: '別的', validFrom: '2027-01-01' }]).size, 0);
});

test('攻略頁不寫作法筆數：舊頁面不會多算，換期後也不會出現「0 個作法」', () => {
  for (const g of [old, now]) assert.ok(!/\d+ 個作法/.test(g('guides/index.html')));
  assert.equal(old('guides/index.html').split('<main')[1].split('</main>')[0], now('guides/index.html').split('<main')[1].split('</main>')[0]);
});

test('只看自己的卡、那張卡全數到期：說明原因是到期、新一期查核中', () => {
  const mine = site.cards.filter((c, i) => i === 0 && allExpired(c, NEW));
  const target = index.get('momo');
  const list = rank(site.cards, target, { today: NEW, amount: 1000, owned: new Set([site.cards[0].id]) });
  assert.equal(list.length, 0);
  const html = resultsList(list, { today: NEW, target, ownerHref: (id) => `/cards/${id}/`, ownGone: mine });
  assert.match(html, /其中 1 張的優惠已全數到期、新一期權益查核中：<a href="\/cards\//);
  assert.ok(html.includes(site.cards[0].name));
  assert.match(resultsList([], { ownGone: [] }), /目前沒有查到適用此通路的現行回饋資料/);
  assert.match(ownGoneNote(mine), /^你的卡中有 1 張優惠已全數到期、新一期權益查核中，不在排行裡：/);
  assert.equal(ownGoneNote([]), '');
  assert.match(placeSummary([], { ownedOnly: true, ownGone: mine }), /其中 1 張的優惠已全數到期、新一期權益查核中/);
  assert.equal(placeSummary([], { ownedOnly: true }), '<p class="n-sum none">你勾選的卡在這裡沒有查到現行回饋資料。</p>');
});

test('緩衝天數：舊頁面至少 30 天內不會漏掉該列出的項目', () => {
  const sec = section(old('index.html'), '21 天內到期');
  assert.match(sec, /data-live-buffer="30" data-live-max="8"/);
  for (const m of old('deadlines/index.html').matchAll(/data-live-row data-until="([^"]+)" data-items/g)) assert.ok(daysBetween(OLD, m[1]) <= 90);
});

test('換期提醒：只收指定付款方式的通路（payOnly）只算指名它的回饋，舊頁面與重建版相同；其他通路照舊', () => {
  const card = (id, channels) => ({ id, rewards: [{ channels, rate: 1, audience: 'all', validFrom: null, validUntil: OLD }] });
  const ix = buildIndex({ categories: [{ id: 'cat-x', name: 'x' }], channels: [{ id: 'club', name: 'c', category: 'cat-x', payOnly: true }, { id: 'shop', name: 's', category: 'cat-x' }] });
  const cs = [card('a', ['cat-general']), card('b', ['cat-x']), card('c', ['club'])];
  assert.deepEqual(['club', 'shop'].map((id) => pendingStats(cs, ix, NEW, ix.get(id)).full), [1, 3]);
  assert.deepEqual(pendingStats(cs, ix, NEW), { full: 3, partial: 0 });
  // 還有現行回饋的卡：到期的那一筆指名這個通路才算部分到期，同一張卡在別處的回饋到期不算
  const part = (ch) => pendingStats([{ id: 'd', rewards: [...card('d', [ch]).rewards, { channels: ['shop'], rate: 1, audience: 'all', validFrom: null, validUntil: null }] }], ix, NEW, ix.get('club')).partial;
  assert.deepEqual([part('club'), part('cat-general')], [1, 0]);
  assert.match(now('channels/costco/index.html'), /id="pending-note" hidden><\/p>/);
  assert.match(readFileSync(join(root, 'src/assets/app.js'), 'utf8'), /pendingStats\(data\.cards, index, TODAY, index\.get\(current\)\)/);
});

test('到期清單的項目文字：不切在數字、英文字或括號中間，切了有刪節號', () => {
  assert.equal(briefText('OPEN 錢包綁 uniopen 聯名卡，用「行動隨時取」線上支付，單筆滿 300 元享 10% OPENPOINT。'), 'OPEN 錢包綁 uniopen 聯名卡，用「行動隨時取」線上支付…');
  assert.equal(briefText('短的文字，照原文。'), '短的文字，照原文。');
  assert.equal(briefText('字'.repeat(40)), '字'.repeat(40));
  // 沒有標點可以停：退到數字（連同小數點、千分位與單位）、英文字、括號之前
  assert.equal(briefText(`${'字'.repeat(37)} 1,888 元折抵`), `${'字'.repeat(37)}…`);
  assert.equal(briefText(`${'字'.repeat(38)}0.5%折抵`), `${'字'.repeat(38)}…`);
  assert.equal(briefText(`${'字'.repeat(36)}OPENPOINT`), `${'字'.repeat(36)}…`);
  assert.equal(briefText(`${'字'.repeat(30)}（官方活動期間 2026/7/1～12/31）`), `${'字'.repeat(30)}…`);
  // 單筆滿 300：剛好切在數字和單位之間也不行
  assert.equal(briefText(`${'字'.repeat(35)}滿 300 元${'字'.repeat(9)}`), `${'字'.repeat(35)}滿…`);
});

test('到期清單頁：通路項目不是硬切 40 個字', () => {
  const dir = join(dataDir, 'site/merchants.json');
  const before = readFileSync(dir, 'utf8');
  const doc = JSON.parse(before);
  doc[1].tips = [{ text: 'OPEN 錢包綁 uniopen 聯名卡，用「行動隨時取」線上支付，單筆滿 300 元享 10% OPENPOINT。', validFrom: null, validUntil: '2026-12-31', source }];
  writeFileSync(dir, JSON.stringify(doc));
  try {
    const html = build('2026-12-26')('deadlines/index.html');
    assert.ok(html.includes('線上支付…</a>'));
    assert.ok(!html.includes('滿 30</a>'));
  } finally { writeFileSync(dir, before); }
});
