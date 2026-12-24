// 「我的羅盤」的規則（src/assets/game.js）：規格 6.2 的每一項。純函式，不需要瀏覽器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VERSION, ACTIONS, ONCE, LEVELS, ROSE, QUESTS, BADGES, defaults, sanitize, levelOf, zoneOf, award, describe } from '../src/assets/game.js';
import { URGENCY_WORDS } from '../scripts/site-config.mjs';

const T = '2026-12-24';
const YESTERDAY = '2026-12-23';
const addDays = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
/** 已同意、開著的全新狀態。 */
const fresh = (over = {}) => ({ ...defaults(T), notice: 1, ...over });
/** 依序餵事件，回傳最後的狀態與每一步的結果。 */
const run = (state, events, today = T) => {
  const steps = [];
  for (const ev of events) { const r = award(state, ev, today); steps.push(r); state = r.state; }
  return { state, steps };
};
const q = (ch, cat, extra = {}) => ({ type: 'query', ch, cat, auto: false, ...extra });
const cond = (ch, cat, owner, extra = {}) => ({ type: 'cond', ch, cat, owner, hasCap: false, ...extra });
const cmp = (ch, cat) => ({ type: 'compare', ch, cat });
const kinds = (r) => r.unlocked.map((u) => `${u.kind}:${u.id}`).sort();
// 五個不同通路、同一個類別（方位只點亮一次），用來把每日上限用完
const FIVE = ['pxmart', 'carrefour', 'costco', 'rt-mart', 'amart'];

test('規則表：數值與規格一致，每日可重複取得的上限合計 26', () => {
  assert.equal(VERSION, 1);
  assert.deepEqual(ACTIONS, { query: { xp: 2, cap: 5 }, cond: { xp: 2, cap: 5 }, compare: { xp: 2, cap: 3 } });
  assert.deepEqual(ONCE, { quest: 10, rose: 5 });
  assert.deepEqual(LEVELS.map((l) => l[0]), [0, 30, 80, 150, 250, 380, 540, 740]);
  assert.equal(Object.values(ACTIONS).reduce((n, a) => n + a.xp * a.cap, 0), 26);
  assert.equal(ROSE.length, 9);
  assert.equal(QUESTS.length, 5);
  assert.equal(BADGES.length, 9);
  // 一次性的：任務 50、方位 90
  assert.equal(QUESTS.length * ONCE.quest, 50);
  assert.equal(ROSE.length * 2 * ONCE.rose, 90);
});

test('查一個通路：2＋5（方位）＋10（任務一）＝17；取得「初次啟航」；有查詢的日子是 1；沒有每日報到加分', () => {
  const r = award(fresh(), q('pxmart', 'cat-supermarket'), T);
  assert.equal(r.gained, 17);
  assert.equal(r.state.xp, 17);
  assert.equal(r.state.badges['first-query'], T);
  assert.equal(r.state.quests.q1, T);
  assert.equal(r.state.stats.days, 1);
  assert.equal(r.state.stats.q, 1);
  assert.equal(r.state.rose.NE, 1);
  assert.deepEqual(kinds(r), ['badge:first-query', 'quest:q1', 'rose:NE']);
  assert.equal(r.changed, true);
  // 沒有任何「今天第一次來」的加分：17 就是 2＋5＋10
  assert.equal(ACTIONS.query.xp + ONCE.rose + ONCE.quest, 17);
});

test('award 是純函式：不改傳入的狀態', () => {
  const s = fresh();
  const before = JSON.stringify(s);
  const r = award(s, q('pxmart', 'cat-supermarket'), T);
  assert.equal(JSON.stringify(s), before);
  assert.notEqual(r.state, s);
});

test('同一通路同一天再查：經驗值不變、查詢次數不變', () => {
  const { state, steps } = run(fresh(), [q('pxmart', 'cat-supermarket'), q('pxmart', 'cat-supermarket')]);
  assert.equal(steps[1].gained, 0);
  assert.equal(steps[1].changed, false);
  assert.equal(steps[1].state, steps[0].state); // 沒有變動時回傳同一個物件
  assert.equal(state.xp, 17);
  assert.equal(state.stats.q, 1);
});

test('一天查 6 個不同通路：第 6 個不加經驗值、次數停在 5；但新類別的方位照樣點亮並加 5', () => {
  const five = run(fresh(), FIVE.map((c) => q(c, 'cat-supermarket'))).state;
  assert.equal(five.stats.q, 5);
  assert.equal(five.xp, 5 * 2 + 5 + 10);
  // 第 6 個、同一個類別：完全不變
  const same = award(five, q('simplemart', 'cat-supermarket'), T);
  assert.equal(same.gained, 0);
  assert.equal(same.state.stats.q, 5);
  assert.equal(same.changed, false);
  // 第 6 個、新類別：只有方位的 5
  const other = award(five, q('seven-eleven', 'cat-convenience'), T);
  assert.equal(other.gained, 5);
  assert.equal(other.state.stats.q, 5);
  assert.equal(other.state.day.n.query, 5);
  assert.equal(other.state.rose.N, 1);
  assert.deepEqual(kinds(other), ['level:2', 'rose:N']); // 25＋5 剛好到等級 2 的門檻
});

test('換日：day.d 是昨天時再查，當天紀錄重置、有查詢的日子加一、經驗值只加查詢的 2', () => {
  const first = award(fresh(), q('pxmart', 'cat-supermarket'), T).state;
  const old = { ...first, day: { ...first.day, d: YESTERDAY } };
  const r = award(old, q('pxmart', 'cat-supermarket'), T);
  assert.equal(r.gained, 2);
  assert.equal(r.state.day.d, T);
  assert.deepEqual(r.state.day.seen, ['q:pxmart']);
  assert.deepEqual(r.state.day.n, { query: 1, cond: 0, compare: 0 });
  assert.equal(r.state.stats.days, 2);
  assert.equal(r.state.stats.q, 2);
  // 頁面開著跨日：傳入的 today 換了也一樣
  const next = award(first, q('pxmart', 'cat-supermarket'), addDays(T, 1));
  assert.equal(next.gained, 2);
  assert.equal(next.state.day.d, addDays(T, 1));
});

test('展開條件以「通路加卡」去重；換條件比較以通路去重；各自有每日上限', () => {
  let s = run(fresh(), [cond('pxmart', 'cat-supermarket', 'card-a')]).state;
  const base = s.xp;
  // 同一通路同一張卡：不計
  assert.equal(award(s, cond('pxmart', 'cat-supermarket', 'card-a'), T).changed, false);
  // 同一通路另一張卡、另一通路同一張卡：都計
  s = award(s, cond('pxmart', 'cat-supermarket', 'card-b'), T).state;
  s = award(s, cond('carrefour', 'cat-supermarket', 'card-a'), T).state;
  assert.equal(s.stats.cond, 3);
  assert.deepEqual(s.day.seen, ['c:pxmart:card-a', 'c:pxmart:card-b', 'c:carrefour:card-a']);
  assert.equal(s.xp, base + 2 + 10 /* 任務五 */ + 2);
  // 上限 5
  s = run(s, ['card-c', 'card-d', 'card-e', 'card-f'].map((o) => cond('pxmart', 'cat-supermarket', o))).state;
  assert.equal(s.stats.cond, 5);
  assert.equal(s.day.n.cond, 5);

  // 換條件比較：同一通路只算一次，上限 3
  let m = run(fresh(), [cmp('pxmart', 'cat-supermarket'), cmp('pxmart', 'cat-supermarket')]);
  assert.equal(m.state.stats.cmp, 1);
  assert.equal(m.steps[1].changed, false);
  assert.deepEqual(m.state.day.seen, ['m:pxmart']);
  m = run(m.state, ['carrefour', 'costco', 'rt-mart', 'amart'].map((c) => cmp(c, 'cat-supermarket')));
  assert.equal(m.state.stats.cmp, 3);
  assert.equal(m.state.day.n.compare, 3);
  assert.equal(m.state.xp, 3 * 2 + 10 /* 任務四 */);
});

test('每日可重複取得的總和不超過 26', () => {
  // 先把所有一次性的拿完，再看隔天一整天最多加多少
  const cats = ['cat-convenience', 'cat-supermarket', 'cat-drugstore', 'cat-department', 'cat-dining', 'cat-transport', 'cat-fuel', 'cat-home', 'cat-online'];
  let s = fresh();
  for (let d = 0; d < 3; d++) {
    const day = addDays(T, d);
    for (const [i, c] of cats.entries()) {
      s = award(s, q(`ch-${i}`, c), day).state;
      s = award(s, cond(`ch-${i}`, c, 'card-a', { hasCap: true }), day).state;
      s = award(s, cond(`ch-${i}`, c, 'card-b'), day).state;
      s = award(s, cmp(`ch-${i}`, c), day).state;
    }
    s = award(s, { type: 'owned', size: 2 }, day).state;
    s = award(s, { type: 'place', ch: 'ch-0', cat: cats[0] }, day).state;
  }
  assert.equal(Object.values(s.rose).every((v) => v === 3), true);
  assert.equal(s.onboard, 'done');
  const day = addDays(T, 10);
  const before = s.xp;
  for (let i = 0; i < 30; i++) {
    s = award(s, q(`x-${i}`, cats[i % 9]), day).state;
    s = award(s, cond(`x-${i}`, cats[i % 9], `card-${i}`, { hasCap: true }), day).state;
    s = award(s, cmp(`x-${i}`, cats[i % 9]), day).state;
    s = award(s, { type: 'place', ch: `y-${i}`, cat: cats[i % 9] }, day).state;
  }
  assert.equal(s.xp - before, 26);
  assert.deepEqual(s.day.n, { query: 5, cond: 5, compare: 3 });
});

test('沒有「點了官方來源」這種事件：不認得的 type 完全不改變狀態', () => {
  const s = award(fresh(), q('pxmart', 'cat-supermarket'), T).state;
  for (const type of ['source', 'click', 'visit', 'checkin', 'share', '', undefined, null, 5, 'toString', '__proto__', 'constructor']) {
    const r = award(s, { type, ch: 'pxmart', cat: 'cat-supermarket', owner: 'card-a', url: 'https://example.com' }, T);
    assert.equal(r.state, s, String(type));
    assert.equal(r.gained, 0);
    assert.deepEqual(r.unlocked, []);
    assert.equal(r.changed, false);
  }
  // 過了一天也一樣：不認得的事件連換日都不會觸發
  assert.equal(award(s, { type: 'source', ch: 'pxmart' }, addDays(T, 1)).state, s);
  // 事件本身不是物件
  for (const ev of [null, undefined, 'query', 7, []]) assert.equal(award(s, ev, T).state, s);
});

test('自動觸發的查詢（auto:true）不完成任務一，但照常計分', () => {
  const r = award(fresh(), q('pxmart', 'cat-supermarket', { auto: true }), T);
  assert.equal(r.gained, 7); // 2＋方位 5
  assert.equal(r.state.quests.q1, undefined);
  assert.equal(r.state.stats.q, 1);
  assert.equal(r.state.badges['first-query'], T);
  // 之後手動查另一個通路才完成
  const r2 = award(r.state, q('carrefour', 'cat-supermarket'), T);
  assert.equal(r2.state.quests.q1, T);
  assert.equal(r2.gained, 12);
  // 手動查同一個通路（當天已算過）：不加查詢的分，但任務一照樣完成
  const r3 = award(r.state, q('pxmart', 'cat-supermarket'), T);
  assert.equal(r3.state.quests.q1, T);
  assert.equal(r3.gained, 10);
});

test('任務三：勾選自己的卡（size 大於 0）或選「沒有信用卡」都能完成，經驗值相同', () => {
  const a = award(fresh(), { type: 'owned', size: 1 }, T);
  const b = award(fresh(), { type: 'nocard' }, T);
  assert.equal(a.state.quests.q3, T);
  assert.equal(b.state.quests.q3, T);
  assert.equal(a.gained, 10);
  assert.equal(b.gained, 10);
  assert.equal(a.state.xp, b.state.xp);
  assert.equal(a.state.flags.wallet, 1);
  assert.equal(b.state.flags.noCard, 1);
  assert.equal(a.state.badges['wallet-set'], T);
  assert.equal(b.state.badges['wallet-set'], T);
  // 持卡張數不影響：1 張與 30 張一樣
  assert.equal(award(fresh(), { type: 'owned', size: 30 }, T).state.xp, a.state.xp);
  // 全部取消勾選（size 0）不算
  assert.equal(award(fresh(), { type: 'owned', size: 0 }, T).changed, false);
  assert.equal(award(fresh(), { type: 'owned', size: 'x' }, T).changed, false);
  // 兩個都做也只拿一次
  assert.equal(award(a.state, { type: 'nocard' }, T).gained, 0);
});

test('任務五：同一天展開兩張不同卡的條件後完成；同一張展開兩次不算', () => {
  const one = award(fresh(), cond('pxmart', 'cat-supermarket', 'card-a'), T).state;
  assert.equal(one.quests.q2, T);
  assert.equal(one.quests.q5, undefined);
  const again = award(one, cond('pxmart', 'cat-supermarket', 'card-a'), T);
  assert.equal(again.state.quests.q5, undefined);
  assert.equal(again.changed, false);
  const two = award(one, cond('pxmart', 'cat-supermarket', 'card-b'), T);
  assert.equal(two.state.quests.q5, T);
  assert.deepEqual(kinds(two), ['quest:q5']);
});

test('五項任務都完成後 onboard 是 done；每項任務都有 text 與 short，short 不含「這一頁」', () => {
  const { state, steps } = run(fresh(), [
    q('pxmart', 'cat-supermarket'),
    cond('pxmart', 'cat-supermarket', 'card-a'),
    { type: 'nocard' },
    cmp('pxmart', 'cat-supermarket'),
  ]);
  assert.equal(state.onboard, 'open');
  assert.deepEqual(Object.keys(state.quests).sort(), ['q1', 'q2', 'q3', 'q4']);
  assert.equal(steps[3].state.quests.q4, T);
  const done = award(state, cond('pxmart', 'cat-supermarket', 'card-b'), T).state;
  assert.equal(done.onboard, 'done');
  assert.equal(Object.keys(done.quests).length, 5);
  assert.deepEqual(QUESTS.map((x) => x.id), ['q1', 'q2', 'q3', 'q4', 'q5']);
  for (const x of QUESTS) {
    assert.ok(typeof x.text === 'string' && x.text.length > 0, x.id);
    assert.ok(typeof x.short === 'string' && x.short.length > 0, x.id);
    assert.ok(!x.short.includes('這一頁'), x.id);
    assert.ok(x.short.length <= 20, `${x.id} 的 short 要短到放得進任務條與通知`);
  }
  assert.equal(QUESTS[2].short, '告訴羅盤你有哪些卡，沒有也可以');
});

test('附近清單（place）：算一次查詢、設 flags.nearby、取得「附近也先查」；和同通路的查詢互相去重', () => {
  const r = award(fresh(), { type: 'place', ch: 'seven-eleven', cat: 'cat-convenience' }, T);
  assert.equal(r.gained, 17);
  assert.equal(r.state.flags.nearby, 1);
  assert.equal(r.state.badges['nearby-first'], T);
  assert.equal(r.state.quests.q1, T);
  assert.equal(r.state.stats.q, 1);
  assert.deepEqual(r.state.day.seen, ['q:seven-eleven']);
  // 先 place 再 query：第二次不計
  const after = award(r.state, q('seven-eleven', 'cat-convenience'), T);
  assert.equal(after.changed, false);
  // 先 query 再 place：查詢不再計，只多了附近的註記與徽章
  const first = award(fresh(), q('seven-eleven', 'cat-convenience'), T).state;
  const then = award(first, { type: 'place', ch: 'seven-eleven', cat: 'cat-convenience' }, T);
  assert.equal(then.gained, 0);
  assert.equal(then.state.stats.q, 1);
  assert.equal(then.state.flags.nearby, 1);
  assert.deepEqual(kinds(then), ['badge:nearby-first']);
});

test('定位無關：多傳 lat、lng、gps、anchor 不改變結果，回傳的狀態裡也沒有這些值', () => {
  const plain = { type: 'place', ch: 'seven-eleven', cat: 'cat-convenience' };
  const noisy = { ...plain, lat: 25.0478, lng: 121.517, gps: true, anchor: 'gps', accuracy: 12.5, cell: '1215_250', branch: '測試一店', distance: 110 };
  const a = award(fresh(), plain, T);
  const b = award(fresh(), noisy, T);
  assert.deepEqual(b.state, a.state);
  assert.equal(b.gained, a.gained);
  assert.deepEqual(b.unlocked, a.unlocked);
  const text = JSON.stringify(b);
  for (const bad of ['25.0478', '121.517', 'gps', 'anchor', 'lat', 'lng', '1215_250', '測試一店', 'accuracy', '12.5', 'distance']) assert.ok(!text.includes(bad), bad);
  // 徽章與任務的條件文字也不要求定位
  for (const x of [...BADGES.map((b2) => b2.cond), ...QUESTS.map((x2) => x2.text + x2.short)]) assert.ok(!/允許定位|開啟定位|打卡/.test(x), x);
});

test('有上限的條件（hasCap:true）取得「上限心裡有數」；查詢與比較帶任何欄位都拿不到', () => {
  const a = award(fresh(), cond('pxmart', 'cat-supermarket', 'card-a', { hasCap: true }), T);
  assert.equal(a.state.flags.capKnown, 1);
  assert.equal(a.state.badges['cap-known'], T);
  const b = award(fresh(), cond('pxmart', 'cat-supermarket', 'card-a', { hasCap: false }), T);
  assert.equal(b.state.badges['cap-known'], undefined);
  // 只認 true：字串之類的值不算
  assert.equal(award(fresh(), cond('pxmart', 'cat-supermarket', 'card-a', { hasCap: 'yes' }), T).state.flags.capKnown, 0);
  for (const ev of [q('pxmart', 'cat-supermarket', { hasCap: true, capped: true, cap: 1 }), cmp('pxmart', 'cat-supermarket'), { ...cmp('pxmart', 'cat-supermarket'), hasCap: true, capKnown: 1 }, { type: 'place', ch: 'pxmart', cat: 'cat-supermarket', hasCap: true }]) {
    const r = award(fresh(), ev, T);
    assert.equal(r.state.flags.capKnown, 0);
    assert.equal(r.state.badges['cap-known'], undefined);
  }
  // 每日上限用完之後才展開有上限的條件：照樣拿得到（不受每日上限影響）
  const full = run(fresh(), ['a', 'b', 'c', 'd', 'e'].map((o) => cond('pxmart', 'cat-supermarket', `card-${o}`))).state;
  const late = award(full, cond('pxmart', 'cat-supermarket', 'card-z', { hasCap: true }), T);
  assert.equal(late.gained, 0);
  assert.equal(late.state.badges['cap-known'], T);
});

test('金額無關：多傳 amount、capped 不改變結果；同一事件不論金額大小分數相同', () => {
  for (const base of [q('pxmart', 'cat-supermarket'), cmp('pxmart', 'cat-supermarket'), cond('pxmart', 'cat-supermarket', 'card-a', { hasCap: true })]) {
    const a = award(fresh(), base, T);
    for (const amount of [1, 1000, 99999999]) {
      const b = award(fresh(), { ...base, amount, capped: true, value: amount * 0.05, saved: 123456 }, T);
      assert.deepEqual(b.state, a.state);
      assert.equal(b.gained, a.gained);
      assert.ok(!JSON.stringify(b).includes('99999999'));
      assert.ok(!JSON.stringify(b).includes('123456'));
      assert.ok(!JSON.stringify(b).includes('amount'));
    }
  }
});

test('羅盤：九區各一例；空字串不點亮；位元 2 只由展開條件點亮；八個方位都查過取得「八方通」（中心不算）', () => {
  const want = { 'cat-convenience': 'N', 'cat-supermarket': 'NE', 'cat-drugstore': 'E', 'cat-department': 'SE', 'cat-dining': 'S', 'cat-transport': 'SW', 'cat-fuel': 'W', 'cat-home': 'NW', 'cat-entertainment': 'NW', 'cat-online': 'C', 'cat-delivery': 'C', 'cat-streaming': 'C', 'cat-travel': 'C', 'cat-tax': 'C', 'cat-general': 'C' };
  for (const [cat, zone] of Object.entries(want)) assert.equal(zoneOf(cat), zone, cat);
  assert.deepEqual(ROSE.map((z) => z.key), ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'C']);
  for (const bad of ['', null, undefined, 5, {}, '<script>', 'CAT', 'a b', 'x'.repeat(39)]) assert.equal(zoneOf(bad), null, String(bad));
  // 類別讀不到：照樣計查詢，但不點亮任何方位
  const none = award(fresh(), q('pxmart', ''), T);
  assert.equal(none.gained, 12);
  assert.ok(Object.values(none.state.rose).every((v) => v === 0));
  // 查詢、附近清單、比較都不會點亮位元 2
  let s = run(fresh(), [q('pxmart', 'cat-supermarket'), cmp('pxmart', 'cat-supermarket'), { type: 'place', ch: 'pxmart', cat: 'cat-supermarket' }]).state;
  assert.equal(s.rose.NE, 1);
  s = award(s, cond('pxmart', 'cat-supermarket', 'card-a'), T).state;
  assert.equal(s.rose.NE, 3);
  // 只看條件沒查過：只有位元 2
  assert.equal(award(fresh(), cond('cpc', 'cat-fuel', 'card-a'), T).state.rose.W, 2);
  // 八方通：七區不夠；中心不能頂替；第八區查到才有
  const eight = ['cat-convenience', 'cat-supermarket', 'cat-drugstore', 'cat-department', 'cat-dining', 'cat-transport', 'cat-fuel', 'cat-home'];
  let r = fresh();
  eight.slice(0, 7).forEach((c, i) => { r = award(r, q(`ch-${i}`, c), addDays(T, i)).state; });
  r = award(r, q('momo', 'cat-online'), addDays(T, 8)).state;
  assert.equal(r.rose.C, 1);
  assert.equal(r.badges['rose-8'], undefined);
  assert.deepEqual(BADGES.find((b) => b.id === 'rose-8').progress(r), [7, 8]);
  const last = award(r, q('ikea', 'cat-home'), addDays(T, 9));
  assert.equal(last.state.badges['rose-8'], addDays(T, 9));
  // 只看過條件（位元 2）不算「查過」
  let onlyCond = fresh();
  eight.forEach((c, i) => { onlyCond = award(onlyCond, cond(`ch-${i}`, c, 'card-a'), addDays(T, i)).state; });
  assert.equal(onlyCond.badges['rose-8'], undefined);
});

test('等級：每個門檻的前後；30 分是等級 2；740 分以上 next 是 null；查一個通路加看一筆條件（34 分）就到等級 2', () => {
  LEVELS.forEach(([min, title], i) => {
    assert.equal(levelOf(min).level, i + 1);
    assert.equal(levelOf(min).title, title);
    assert.equal(levelOf(min).floor, min);
    if (i > 0) assert.equal(levelOf(min - 1).level, i);
    assert.equal(levelOf(min + 1).level, i + 1);
  });
  assert.deepEqual(levelOf(29), { level: 1, title: '新手上路', floor: 0, next: 30 });
  assert.deepEqual(levelOf(30), { level: 2, title: '先查再付', floor: 30, next: 80 });
  assert.equal(levelOf(739).next, 740);
  assert.equal(levelOf(740).next, null);
  assert.equal(levelOf(740).level, 8);
  assert.equal(levelOf(1000000).level, 8);
  for (const bad of [-5, NaN, 'x', null, undefined, Infinity]) assert.equal(levelOf(bad).level, bad === Infinity ? 1 : 1);
  const { state, steps } = run(fresh(), [q('pxmart', 'cat-supermarket'), cond('pxmart', 'cat-supermarket', 'card-a')]);
  assert.equal(state.xp, 34);
  assert.equal(levelOf(state.xp).level, 2);
  assert.ok(steps[1].unlocked.some((u) => u.kind === 'level' && u.id === 2));
  assert.ok(!steps[0].unlocked.some((u) => u.kind === 'level'));
});

test('「先查再付 7 天／14 天」：累計不同日期各查一次後取得，中間隔幾天不影響；同一天查很多次只算一天', () => {
  let s = fresh();
  // 日期之間刻意不連續（隔 1、3、10 天不等）
  const gaps = [0, 1, 4, 5, 15, 16, 30, 31, 40, 45, 60, 61, 62, 90];
  gaps.forEach((g, i) => {
    const day = addDays(T, g);
    s = award(s, q('pxmart', 'cat-supermarket'), day).state;
    s = award(s, q('carrefour', 'cat-supermarket'), day).state; // 同一天第二個通路：日子不多算
    assert.equal(s.stats.days, i + 1);
    assert.equal(!!s.badges['days-7'], i + 1 >= 7, `第 ${i + 1} 天`);
    assert.equal(!!s.badges['days-14'], i + 1 >= 14, `第 ${i + 1} 天`);
  });
  assert.equal(s.badges['days-7'], addDays(T, 30));
  assert.equal(s.badges['days-14'], addDays(T, 90));
  // 沒有連續天數這種東西：狀態裡沒有 streak 之類的欄位
  assert.ok(!/streak|consecutive|連續/.test(JSON.stringify(s)));
  // 自動觸發的查詢也算「有查詢的日子」
  assert.equal(award(fresh(), q('pxmart', 'cat-supermarket', { auto: true }), T).state.stats.days, 1);
});

test('徽章清單沒有隱藏項目：每個都有名稱、非空的條件文字、test 與 progress；文案沒有催促字眼', () => {
  const ids = new Set();
  for (const b of BADGES) {
    assert.ok(/^[a-z0-9-]+$/.test(b.id) && !ids.has(b.id), b.id);
    ids.add(b.id);
    assert.ok(typeof b.name === 'string' && b.name.trim().length > 0, b.id);
    assert.ok(typeof b.cond === 'string' && b.cond.trim().length >= 5, b.id);
    assert.ok(!('hidden' in b) && !('secret' in b), b.id);
    assert.equal(b.test(defaults(T)), false, b.id);
    const [now, goal] = b.progress(defaults(T));
    assert.equal(now, 0, b.id);
    assert.ok(Number.isInteger(goal) && goal >= 1, b.id);
  }
  assert.deepEqual([...ids], ['first-query', 'days-7', 'days-14', 'cond-10', 'compare-10', 'wallet-set', 'rose-8', 'cap-known', 'nearby-first']);
  assert.deepEqual(BADGES.filter((b) => b.geo).map((b) => b.id), ['nearby-first']);
  const copy = [...BADGES.flatMap((b) => [b.name, b.cond]), ...QUESTS.flatMap((x) => [x.text, x.short]), ...ROSE.flatMap((z) => [z.dir, z.label]), ...LEVELS.map((l) => l[1])].join('\n');
  for (const w of URGENCY_WORDS) assert.ok(!copy.includes(w), w);
  // 沒有獎品、兌換、排行、連續、每日報到這些機制的字樣
  assert.ok(!/兌換|抽獎|獎品|排行榜|連續 \d|每日報到|簽到/.test(BADGES.map((b) => b.name).join('')));
  // 進度會跟著走，而且不超過目標
  const s = run(fresh(), FIVE.map((c) => q(c, 'cat-supermarket'))).state;
  assert.deepEqual(BADGES.find((b) => b.id === 'first-query').progress(s), [1, 1]);
  assert.deepEqual(BADGES.find((b) => b.id === 'days-7').progress(s), [1, 7]);
});

test('關閉中（on 為否）或唯讀：狀態原樣回傳', () => {
  const off = fresh({ on: false });
  for (const ev of [q('pxmart', 'cat-supermarket'), cond('pxmart', 'cat-supermarket', 'card-a', { hasCap: true }), { type: 'nocard' }, { type: 'owned', size: 3 }, { type: 'place', ch: 'pxmart', cat: 'cat-supermarket' }]) {
    const r = award(off, ev, addDays(T, 1));
    assert.equal(r.state, off);
    assert.equal(r.gained, 0);
    assert.deepEqual(r.unlocked, []);
    assert.equal(r.changed, false);
  }
  const ro = { ...fresh(), readonly: true };
  assert.equal(award(ro, q('pxmart', 'cat-supermarket'), T).state, ro);
  // 只存了「不記錄」的最小狀態，或根本不是狀態
  const min = { v: 1, on: false, notice: 1 };
  assert.equal(award(min, q('pxmart', 'cat-supermarket'), T).state, min);
  for (const bad of [null, undefined, 'x', []]) assert.equal(award(bad, q('pxmart', 'cat-supermarket'), T).gained, 0);
});

test('讀不到通路或卡的事件不計分；id 不像 id 的也不計，不會把奇怪的字串存進狀態', () => {
  const s = fresh();
  for (const ev of [q('', 'cat-supermarket'), q(undefined, 'cat-supermarket'), q('<script>alert(1)</script>', 'cat-supermarket'), q('a:b', 'cat-supermarket'), q('x'.repeat(200), 'cat-supermarket'), q({ toString: () => 'pxmart' }, 'cat-supermarket'),
    cond('pxmart', 'cat-supermarket', ''), cond('pxmart', 'cat-supermarket', '"><img src=x>'), cond('', '', ''), cmp('PXMART', 'cat-supermarket'), { type: 'place', ch: '../etc', cat: 'cat-convenience' }]) {
    const r = award(s, ev, T);
    assert.equal(r.state, s, JSON.stringify(ev));
  }
  // 類別是怪字串：通路照算，方位不點亮，怪字串不進狀態
  const r = award(s, q('pxmart', '<img src=x onerror=1>'), T);
  assert.equal(r.gained, 12);
  assert.ok(!JSON.stringify(r.state).includes('onerror'));
});

test('sanitize：壞資料一律回到合法狀態，不拋錯', () => {
  const D = defaults(T);
  for (const raw of [null, undefined, 'x', '', 0, 5, true, [], [1, 2], {}, { v: 0 }, { v: -1 }, { v: '1' }, { v: 1.5 }, { v: NaN }, { v: null }, { xp: 50 }]) {
    assert.deepEqual(sanitize(raw, T), D, JSON.stringify(raw));
  }
  // 欄位型別錯誤：各自回到預設，其他合格的欄位留著
  const seen1000 = Array.from({ length: 1000 }, (_, i) => `q:ch-${i}`);
  const s = sanitize({
    v: 1, on: true, notice: 1, since: 'yesterday', xp: '34',
    day: { d: T, n: { query: '1', cond: -2, compare: 2, extra: 9 }, seen: seen1000 },
    stats: { q: 3, days: 'x', cond: 1.5, cmp: 2, hack: 1 },
    rose: { N: 3, NE: 7, E: '1', SE: -1, S: 2, zz: 1 },
    badges: ['first-query'], quests: { q1: T, q2: 'someday', 'q<script>': T, q9: T },
    flags: { nearby: 1, capKnown: 'yes', wallet: true, noCard: 0, x: 1 },
    onboard: 'whatever', fresh: ['badge:first-query', '<script>alert(1)</script>', 5, 'badge:first-query'],
    extra: 'drop me', __proto__: { polluted: 1 },
  }, T);
  assert.equal(s.xp, 0);
  assert.equal(s.since, T);
  assert.deepEqual(s.day.n, { query: 0, cond: 0, compare: 2 });
  assert.equal(s.day.seen.length, 40);
  assert.deepEqual(s.stats, { q: 3, days: 0, cond: 0, cmp: 2 });
  assert.deepEqual(s.rose, { N: 3, NE: 0, E: 0, SE: 0, S: 2, SW: 0, W: 0, NW: 0, C: 0 });
  assert.deepEqual(s.badges, {});
  assert.deepEqual(s.quests, { q1: T });
  assert.deepEqual(s.flags, { nearby: 1, capKnown: 0, wallet: 1, noCard: 0 });
  assert.equal(s.onboard, 'open');
  assert.deepEqual(s.fresh, ['badge:first-query']);
  assert.deepEqual(Object.keys(s), Object.keys(D));
  assert.ok(!('extra' in s) && !('polluted' in s));
  // 超大數字、小數、負數
  for (const xp of [1e9, 1000001, -1, 3.5, Infinity, NaN, '10', null, [5], {}]) assert.equal(sanitize({ v: 1, on: true, notice: 1, xp }, T).xp, 0, String(xp));
  assert.equal(sanitize({ v: 1, on: true, notice: 1, xp: 1000000 }, T).xp, 1000000);
  assert.equal(sanitize({ v: 1, on: true, notice: 1, stats: { q: 1e12 } }, T).stats.q, 0);
  // id 含 <script>、去重鍵格式不對、重複的鍵
  const ids = sanitize({ v: 1, on: true, notice: 1, day: { d: T, seen: ['q:<script>', 'q:pxmart', 'q:pxmart', 'c:pxmart', 'c:pxmart:cathay-cube', 'm:pxmart', 'z:pxmart', 'q:', 7, null, 'q:' + 'a'.repeat(100)] }, badges: { '<script>': T, 'first-query': '2026-13-45', 'days-7': T } }, T);
  assert.deepEqual(ids.day.seen, ['q:pxmart', 'c:pxmart:cathay-cube', 'm:pxmart']);
  assert.deepEqual(ids.badges, { 'days-7': T });
  // 只有「不記錄」的最小狀態：補齊成完整的形狀，on 與 notice 保留
  const min = sanitize({ v: 1, on: false, notice: 1 }, T);
  assert.equal(min.on, false);
  assert.equal(min.notice, 1);
  assert.equal(min.xp, 0);
  assert.deepEqual({ ...min, on: true, notice: 0 }, defaults(T));
  // 沒有合格的「回應過告知」紀錄，就不算回應過：on 回到預設，呼叫端會先問
  for (const raw of [{ v: 1, on: 'no', notice: 1 }, { v: 1, notice: 1 }, { v: 1, on: false }, { v: 1, on: false, notice: '1' }, { v: 1, on: 0, notice: 1 }]) {
    const r = sanitize(raw, T);
    assert.equal(r.notice, 0, JSON.stringify(raw));
    assert.equal(r.on, true, JSON.stringify(raw));
  }
  // 五項任務都有日期時 onboard 一定是 done（不採信存下來的字串）
  assert.equal(sanitize({ v: 1, on: true, notice: 1, onboard: 'open', quests: { q1: T, q2: T, q3: T, q4: T, q5: T } }, T).onboard, 'done');
  assert.equal(sanitize({ v: 1, on: true, notice: 1, onboard: 'done' }, T).onboard, 'open');
  // 清洗過的狀態再清洗一次不變；清洗後可以直接拿去計分
  assert.deepEqual(sanitize(s, T), s);
  assert.doesNotThrow(() => award(s, q('pxmart', 'cat-supermarket'), T));
});

test('sanitize 的換日清除：day.d 是昨天的狀態，載入後當天清單是空的、日期是今天，其餘欄位不變', () => {
  const live = run(fresh(), [q('pxmart', 'cat-supermarket'), cond('pxmart', 'cat-supermarket', 'cathay-cube', { hasCap: true }), cmp('pxmart', 'cat-supermarket')], YESTERDAY).state;
  assert.equal(live.day.d, YESTERDAY);
  assert.equal(live.day.seen.length, 3);
  const s = sanitize(JSON.parse(JSON.stringify(live)), T);
  assert.deepEqual(s.day, { d: T, n: { query: 0, cond: 0, compare: 0 }, seen: [] });
  assert.deepEqual({ ...s, day: null }, { ...live, day: null });
  // 日期欄位壞掉也當成過期
  for (const d of ['', null, 20261224, '2026/12/24', T + ' ']) assert.deepEqual(sanitize({ ...live, day: { ...live.day, d } }, T).day.seen, [], String(d));
  // 同一天載入：清單留著
  assert.equal(sanitize(JSON.parse(JSON.stringify(live)), YESTERDAY).day.seen.length, 3);
});

test('sanitize：比程式新的版本（v:2、v:99）回傳 on:false、readonly:true，不帶入任何內容', () => {
  for (const v of [2, 99]) {
    const s = sanitize({ v, on: true, notice: 1, xp: 500, stats: { q: 9 }, future: { a: 1 } }, T);
    assert.equal(s.on, false);
    assert.equal(s.readonly, true);
    assert.equal(s.xp, 0);
    assert.equal(s.notice, 0);
    assert.ok(!('future' in s));
    assert.equal(award(s, q('pxmart', 'cat-supermarket'), T).state, s);
  }
  assert.equal(sanitize({ v: 1, on: true, notice: 1 }, T).readonly, undefined);
});

test('describe：列出今天查過的通路與看過條件的卡（用名稱）；純資料，不含座標、金額與 HTML', () => {
  const s = run(fresh(), [
    { ...q('pxmart', 'cat-supermarket'), amount: 98765, lat: 25.0478, lng: 121.517 },
    { ...cond('pxmart', 'cat-supermarket', 'cathay-cube', { hasCap: true }), amount: 98765 },
    cmp('pxmart', 'cat-supermarket'),
    { type: 'place', ch: 'seven-eleven', cat: 'cat-convenience', lat: 25.0478, lng: 121.517 },
    { type: 'nocard' },
  ]).state;
  const names = { channel: new Map([['pxmart', '全聯福利中心'], ['seven-eleven', '7-ELEVEN']]), owner: (id) => (id === 'cathay-cube' ? '國泰世華銀行 CUBE 卡' : undefined) };
  const rows = describe(s, names);
  assert.ok(Array.isArray(rows) && rows.length > 5);
  for (const r of rows) {
    assert.equal(typeof r.label, 'string');
    assert.equal(typeof r.value, 'string');
    if (r.items) assert.ok(r.items.every((x) => typeof x === 'string'));
  }
  const by = (label) => rows.find((r) => r.label === label);
  assert.deepEqual(by('今天查過的通路').items, ['全聯福利中心', '7-ELEVEN']);
  assert.deepEqual(by('今天看過條件的卡').items, ['全聯福利中心的國泰世華銀行 CUBE 卡']);
  assert.deepEqual(by('今天換條件比較過的通路').items, ['全聯福利中心']);
  assert.ok(by('經驗值與等級').value.includes(`經驗值 ${s.xp}`));
  assert.ok(by('註記').items.includes('選過「我目前沒有信用卡，或先不設定」'));
  assert.ok(by('徽章').items.some((x) => x.includes('初次啟航')));
  const text = JSON.stringify(rows);
  for (const bad of ['98765', '25.0478', '121.517', 'lat', 'lng', 'amount', '<', '>', 'NT$']) assert.ok(!text.includes(bad), bad);
  // 清單的說明照實寫：不是「隔天就清掉」，而是隔天以後再開啟時才清
  assert.ok(text.includes('隔天以後再開啟本站時'));
  for (const w of URGENCY_WORDS) assert.ok(!text.includes(w), w);
  // 沒給名稱對照：顯示 id；名稱對照可以是函式、Map 或物件
  assert.deepEqual(describe(s).find((r) => r.label === '今天查過的通路').items, ['pxmart', 'seven-eleven']);
  assert.deepEqual(describe(s, { channel: { pxmart: '全聯' } }).find((r) => r.label === '今天查過的通路').items, ['全聯', 'seven-eleven']);
  assert.deepEqual(describe(s, { channel: () => 5, owner: null }).find((r) => r.label === '今天查過的通路').items, ['pxmart', 'seven-eleven']);
  // 壞狀態、空狀態都不拋錯
  for (const bad of [null, undefined, 'x', {}, { v: 1, on: false, notice: 1 }, fresh()]) assert.doesNotThrow(() => describe(bad, names));
  assert.equal(describe(fresh()).find((r) => r.label === '今天查過的通路').value, '沒有');
});

test('經驗值與等級不會因為任何事件減少；徽章、任務、方位、統計也不會消失', () => {
  const pool = [
    q('pxmart', 'cat-supermarket'), q('pxmart', 'cat-supermarket', { auto: true }), q('seven-eleven', 'cat-convenience'), q('momo', 'cat-online'), q('', ''),
    cond('pxmart', 'cat-supermarket', 'card-a'), cond('pxmart', 'cat-supermarket', 'card-b', { hasCap: true }), cond('cpc', 'cat-fuel', 'card-a'),
    cmp('pxmart', 'cat-supermarket'), cmp('momo', 'cat-online'),
    { type: 'place', ch: 'watsons', cat: 'cat-drugstore' }, { type: 'owned', size: 2 }, { type: 'owned', size: 0 }, { type: 'nocard' },
    { type: 'source', ch: 'pxmart' }, { type: 'reset' }, { type: 'owned', size: -5 }, { type: 'query', ch: 'pxmart', cat: 'cat-supermarket', xp: -100, amount: -1 },
  ];
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let s = fresh();
  let day = T;
  for (let i = 0; i < 600; i++) {
    if (rnd(12) === 0) day = addDays(day, 1 + rnd(5));
    const r = award(s, pool[rnd(pool.length)], day);
    assert.ok(r.gained >= 0);
    assert.ok(r.state.xp >= s.xp, `第 ${i} 步經驗值減少`);
    assert.ok(levelOf(r.state.xp).level >= levelOf(s.xp).level);
    for (const k of Object.keys(s.badges)) assert.equal(r.state.badges[k], s.badges[k]);
    for (const k of Object.keys(s.quests)) assert.equal(r.state.quests[k], s.quests[k]);
    for (const k of Object.keys(s.rose)) assert.ok(r.state.rose[k] >= s.rose[k]);
    for (const k of Object.keys(s.stats)) assert.ok(r.state.stats[k] >= s.stats[k]);
    for (const k of Object.keys(s.flags)) assert.ok(r.state.flags[k] >= s.flags[k]);
    assert.equal(r.gained, r.state.xp - s.xp);
    assert.ok(r.state.day.seen.length <= 40);
    s = r.state;
  }
  assert.ok(s.xp > 100);
  assert.deepEqual(sanitize(JSON.parse(JSON.stringify(s)), s.day.d), s); // 存進去再讀回來是同一個狀態
});

// ----- 查核後補的 -----
test('沒有變動的事件：任務或徽章不是照規則表順序取得時，重送同一事件仍然是 changed:false、回傳同一個物件', () => {
  // 任務：先展開兩筆條件（q2、q5）再換條件比較（q4），取得順序和表上的 q2、q4、q5 不同
  const a = run(fresh(), [cond('pxmart', 'cat-supermarket', 'card-a'), cond('pxmart', 'cat-supermarket', 'card-b'), cmp('pxmart', 'cat-supermarket')]).state;
  assert.deepEqual(Object.keys(a.quests).sort(), ['q2', 'q4', 'q5']);
  for (const ev of [cmp('pxmart', 'cat-supermarket'), cond('pxmart', 'cat-supermarket', 'card-a'), { type: 'owned', size: 0 }]) {
    const r = award(a, ev, T);
    assert.equal(r.changed, false, JSON.stringify(ev));
    assert.equal(r.state, a, JSON.stringify(ev));
    assert.equal(r.gained, 0);
    assert.deepEqual(r.unlocked, []);
  }
  // 徽章：先選「沒有信用卡」（wallet-set）再查詢（first-query），和表上的順序相反
  const b = run(fresh(), [{ type: 'nocard' }, q('pxmart', 'cat-supermarket')]).state;
  for (const ev of [{ type: 'nocard' }, { type: 'owned', size: 0 }, { type: 'owned', size: 3 }, q('pxmart', 'cat-supermarket')]) {
    const r = award(b, ev, T);
    if (ev.type === 'owned' && ev.size > 0) { assert.equal(r.changed, true); continue; } // 這一個真的有變動：多了「勾選過自己的卡」
    assert.equal(r.changed, false, JSON.stringify(ev));
    assert.equal(r.state, b, JSON.stringify(ev));
  }
  // 手動把鍵的順序弄亂的狀態（例如舊版程式存的）：沒有變動的事件一樣不算變動
  const shuffled = { ...a, quests: { q5: T, q4: T, q2: T }, badges: {} };
  assert.equal(award(shuffled, cmp('pxmart', 'cat-supermarket'), T).changed, false);
});

test('存下來的內容不因取得的先後而不同：任務與徽章的鍵一律照規則表的順序', () => {
  const a = run(fresh(), [cond('pxmart', 'cat-supermarket', 'card-a'), cond('pxmart', 'cat-supermarket', 'card-b'), cmp('pxmart', 'cat-supermarket'), { type: 'nocard' }, q('pxmart', 'cat-supermarket')]).state;
  assert.deepEqual(Object.keys(a.quests), QUESTS.map((x) => x.id));
  assert.deepEqual(Object.keys(a.badges), BADGES.filter((x) => a.badges[x.id]).map((x) => x.id));
  // 每一步回傳的狀態，存進去再讀回來都是逐字相同的字串（不會因為重新清洗而換順序）
  let s = fresh();
  for (const ev of [{ type: 'nocard' }, cond('cpc', 'cat-fuel', 'card-a', { hasCap: true }), cmp('cpc', 'cat-fuel'), q('cpc', 'cat-fuel'), cond('cpc', 'cat-fuel', 'card-b')]) {
    s = award(s, ev, T).state;
    assert.equal(JSON.stringify(sanitize(JSON.parse(JSON.stringify(s)), T)), JSON.stringify(s), JSON.stringify(ev));
  }
});

test('跨日仍然算變動：昨天的狀態收到不計分的事件，當天的紀錄照樣換成今天的空紀錄', () => {
  const y = run({ ...defaults(YESTERDAY), notice: 1 }, [q('pxmart', 'cat-supermarket')], YESTERDAY).state;
  assert.equal(y.day.seen.length, 1);
  const r = award(y, { type: 'owned', size: 0 }, T);
  assert.equal(r.changed, true);
  assert.equal(r.gained, 0);
  assert.equal(r.state.day.d, T);
  assert.deepEqual(r.state.day.seen, []);
  assert.equal(r.state.xp, y.xp);
});

test('等級稱號只描述有計入的行為：不用評價使用者省錢能力或成果的字眼', () => {
  const titles = LEVELS.map((l) => l[1]);
  assert.equal(new Set(titles).size, titles.length);
  for (const t of titles) assert.ok(typeof t === 'string' && t.length >= 2 && t.length <= 6, t);
  // 系統只計查詢、看條件、比較、整理自己的卡；量不到省了多少，也不評價理財能力
  assert.ok(!/達人|高手|大師|專家|神|王|精打細算|省最多|最會省|理財|賺|富/.test(titles.join('｜')), titles.join('｜'));
});

test('game.js 的匯出只有契約凍結的那幾個', async () => {
  const mod = await import('../src/assets/game.js');
  assert.deepEqual(Object.keys(mod).sort(), ['ACTIONS', 'BADGES', 'LEVELS', 'ONCE', 'QUESTS', 'ROSE', 'VERSION', 'award', 'defaults', 'describe', 'levelOf', 'sanitize', 'zoneOf']);
});
