// 店家活動的純函式與固定文案（驗收條件 P18 到 P22）。
// 資料用 tests/fixtures/promos/ 的固定檔（含規格 3.7 的六個範例），不連網路、不讀 repo 根目錄的設定檔。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appliesOn, effectiveUntil, nextDay, promoStatus, brandFreshness, contentFreshness, liveToday, sortPromos,
  homeEligible, nearbyCounts, fromDataset, isoWeekday, addDays, daysBetween, isDate, NO_DAY, FRESH_DEFAULTS, sortBoard, liveOn, liveCounts, endsSoon, isBogo, SOON_DAYS,
} from '../src/assets/promo-core.js';
import { PROMO_TEXT, fill, promoDay, promoTextEntries } from '../src/assets/promo-text.js';
import { PROMO_HYPE, RELATIVE_DAY_WORDS, URGENCY_WORDS, PROMO_MECHANICS, PROMO_OFF_REASONS } from '../scripts/promo-config.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/promos');
const load = (name) => JSON.parse(readFileSync(join(FIX, name), 'utf8'));
const byId = Object.fromEntries(['starbucks', 'cosmed', 'mos', 'pxmart'].flatMap((ch) => load(`promos-${ch}.json`).promos).map((p) => [p.id, p]));
const EX1 = byId['mos-20261201-id1091-hotdog']; // 圖片來源、跨年、有時段
const EX2 = byId['starbucks-20261202-n5542']; // 頁面文字、12/2 到 12/28
const EX3 = byId['cosmed-20261225-id3205']; // 12/25 才開始
const EX4 = byId['cosmed-20261215-id2999']; // 只有三個指定日期
const EX5 = byId['starbucks-20260701-n5404-mon']; // 只有週一、限定付款方式
const EX6 = byId['mos-20261224-example']; // 保留中，期間全是 null
const FRESH = { agingDays: 2, hideDays: 4, contentNoteDays: 14, contentHideDays: 21 };
const T = '2026-12-24';
// 最小的活動紀錄（只放日期判斷用得到的欄位）
const P = (o = {}) => ({ id: 'x', validFrom: '2026-12-01', validUntil: '2026-12-31', ongoing: false, weekdays: null, onDates: null, timeText: null, payLimit: null,
  firstSeenAt: '2026-12-01', confirmed: true, source: { verifiedAt: T }, ...o });
const OK_BRAND = { state: 'ok', reconciledAt: T };

test('固定資料裡有規格 3.7 的六個範例', () => {
  for (const p of [EX1, EX2, EX3, EX4, EX5, EX6]) assert.ok(p && p.id);
});

test('日期小工具：星期、加減天數、天數差、日期格式', () => {
  assert.equal(isoWeekday('2026-12-24'), 4); // 2026/12/24 是週四
  assert.equal(isoWeekday('2026-12-27'), 7); // 週日是 7，不是 0
  assert.equal(isoWeekday('2026-12-28'), 1);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
  assert.equal(daysBetween('2026-12-20', '2026-12-24'), 4);
  assert.equal(daysBetween('2026-12-24', '2026-12-20'), -4);
  assert.equal(isDate('2026-12-24'), true);
  for (const bad of ['2026-13-01', '2026-11-31', '2027-02-29', '2026/12/24', '', null, undefined, 20261224]) assert.equal(isDate(bad), false, String(bad));
});

test('P18 promoStatus：範例 5（只有週一、帳面到 12/31）', () => {
  assert.equal(promoStatus(EX5, '2026-12-24'), 'offday');
  assert.equal(nextDay(EX5, '2026-12-24'), '2026-12-28');
  assert.equal(promoStatus(EX5, '2026-12-28'), 'today');
  assert.equal(promoStatus(EX5, '2026-12-29'), 'ended');
  // 帳面結束日是 12/31（四），最後一個適用日是 12/28（一）
  assert.equal(effectiveUntil(EX5), '2026-12-28');
  assert.equal(nextDay(EX5, '2026-12-29'), null);
});

test('P18 promoStatus：範例 4（只有三個指定日期）', () => {
  assert.equal(promoStatus(EX4, '2026-12-24'), 'offday');
  assert.equal(nextDay(EX4, '2026-12-24'), '2026-12-29');
  assert.equal(promoStatus(EX4, '2026-12-29'), 'today');
  assert.equal(promoStatus(EX4, '2026-12-30'), 'ended');
  assert.equal(effectiveUntil(EX4), '2026-12-29');
  assert.equal(promoStatus(EX4, '2026-12-22'), 'today');
});

test('P18 promoStatus：範例 3 還沒開始、範例 1 有時段、沒有起始日的紀錄', () => {
  assert.equal(promoStatus(EX3, '2026-12-24'), 'upcoming');
  assert.equal(nextDay(EX3, '2026-12-24'), '2026-12-25');
  assert.equal(promoStatus(EX3, '2026-12-25'), 'today');
  assert.equal(promoStatus(EX3, '2026-12-28'), 'ended');
  // 有時段的活動不得顯示成 today
  assert.equal(promoStatus(EX1, '2026-12-24'), 'today-timed');
  assert.equal(promoStatus(EX1, '2027-01-03'), 'today-timed');
  assert.equal(promoStatus(EX1, '2027-01-04'), 'ended');
  // validFrom 是 null 視為已經開始
  const untilOnly = P({ validFrom: null, validUntil: '2026-12-31' });
  assert.equal(promoStatus(untilOnly, '2026-12-24'), 'today');
  assert.equal(promoStatus(untilOnly, '2026-01-01'), 'today');
  assert.equal(promoStatus(untilOnly, '2027-01-01'), 'ended');
});

test('promoStatus：結束日當天仍然有效，隔天才結束；範例 2 的邊界', () => {
  assert.equal(promoStatus(EX2, '2026-12-01'), 'upcoming');
  assert.equal(promoStatus(EX2, '2026-12-02'), 'today');
  assert.equal(promoStatus(EX2, '2026-12-28'), 'today');
  assert.equal(promoStatus(EX2, '2026-12-29'), 'ended');
  assert.equal(effectiveUntil(EX2), '2026-12-28');
});

test('promoStatus：官方沒寫結束日（ongoing）不會結束；單日活動只有那一天', () => {
  const ongoing = byId['starbucks-ongoing-n2313'];
  assert.equal(effectiveUntil(ongoing), null);
  assert.equal(promoStatus(ongoing, '2026-12-24'), 'today-timed');
  assert.equal(promoStatus(ongoing, '2030-01-01'), 'today-timed');
  assert.equal(promoStatus(ongoing, '2022-12-31'), 'upcoming');
  assert.equal(nextDay(ongoing, '2026-12-24'), '2026-12-24');
  const oneDay = byId['starbucks-20261224-n5601'];
  assert.equal(promoStatus(oneDay, '2026-12-23'), 'upcoming');
  assert.equal(promoStatus(oneDay, '2026-12-24'), 'today');
  assert.equal(promoStatus(oneDay, '2026-12-25'), 'ended');
  // 沒有結束日、只限某幾個星期：不會結束，非適用日是 offday
  const weekly = P({ validUntil: null, ongoing: true, weekdays: [2] });
  assert.equal(effectiveUntil(weekly), null);
  assert.equal(promoStatus(weekly, '2026-12-24'), 'offday');
  assert.equal(nextDay(weekly, '2026-12-24'), '2026-12-29');
  assert.equal(promoStatus(weekly, '2026-12-29'), 'today');
});

test('期間不明或沒有任何適用日的紀錄一律當成已結束（寧可不列）', () => {
  // 範例 6：保留中，期間全是 null、ongoing 是 false
  assert.equal(effectiveUntil(EX6), NO_DAY);
  assert.equal(promoStatus(EX6, T), 'ended');
  assert.equal(appliesOn(EX6, T), false);
  assert.equal(nextDay(EX6, T), null);
  // 期間只有三天、限週一，但這三天沒有週一
  const noMonday = P({ validFrom: '2026-12-22', validUntil: '2026-12-24', weekdays: [1] });
  assert.equal(effectiveUntil(noMonday), NO_DAY);
  assert.equal(promoStatus(noMonday, '2026-12-23'), 'ended');
  // 指定日期都落在期間外；空的陣列
  assert.equal(effectiveUntil(P({ onDates: ['2027-01-05'] })), NO_DAY);
  assert.equal(promoStatus(P({ onDates: [] }), T), 'ended');
  assert.equal(promoStatus(P({ weekdays: [] }), T), 'ended');
  assert.equal(promoStatus(P({ weekdays: [9] }), T), 'ended');
  // NO_DAY 早於任何今天，照「最後適用日早於今天就不列」處理就會被擋下
  assert.ok(NO_DAY < '1900-01-01');
  // today 不是日期
  assert.equal(promoStatus(EX2, ''), 'ended');
  assert.equal(promoStatus(EX2, undefined), 'ended');
  assert.equal(promoStatus(null, T), 'ended');
});

test('appliesOn：只看期間、指定日期與星期，不看時段', () => {
  assert.equal(appliesOn(EX1, '2026-12-24'), true); // 有時段也算在期間內
  assert.equal(appliesOn(EX5, '2026-12-21'), true); // 週一
  assert.equal(appliesOn(EX5, '2026-12-22'), false);
  assert.equal(appliesOn(EX5, '2027-01-04'), false); // 期間外的週一
  assert.equal(appliesOn(EX5, '2026-06-29'), false); // 開始前的週一
  assert.equal(appliesOn(EX4, '2026-12-22'), true);
  assert.equal(appliesOn(EX4, '2026-12-23'), false);
  assert.equal(appliesOn(EX3, '2026-12-24'), false);
  // 同時有星期與指定日期（驗證不允許；真的出現時兩個都要符合）
  assert.equal(appliesOn(P({ weekdays: [4], onDates: ['2026-12-24', '2026-12-25'] }), '2026-12-24'), true);
  assert.equal(appliesOn(P({ weekdays: [4], onDates: ['2026-12-24', '2026-12-25'] }), '2026-12-25'), false);
});

test('effectiveUntil 與 nextDay：星期與指定日期的邊界', () => {
  // 結束日剛好是適用的星期
  assert.equal(effectiveUntil(P({ validUntil: '2026-12-28', weekdays: [1] })), '2026-12-28');
  // 多個星期取最後一個
  assert.equal(effectiveUntil(P({ weekdays: [2, 6] })), '2026-12-29');
  // 指定日期沒有照順序寫也取最晚的
  assert.equal(effectiveUntil(P({ onDates: ['2026-12-22', '2026-12-08', '2026-12-15'] })), '2026-12-22');
  assert.equal(nextDay(P({ onDates: ['2026-12-22', '2026-12-08', '2026-12-15'] }), '2026-12-09'), '2026-12-15');
  // 還沒開始：下一個適用日從起始日算
  assert.equal(nextDay(P({ validFrom: '2027-01-01', validUntil: '2027-01-31', weekdays: [1] }), T), '2027-01-04');
  assert.equal(nextDay(P({ validFrom: '2027-01-01', validUntil: '2027-01-31' }), T), '2027-01-01');
  // 已經結束
  assert.equal(nextDay(EX2, '2026-12-29'), null);
  assert.equal(nextDay(EX2, 'x'), null);
});

test('P19 brandFreshness：0、1 天 fresh；2、3 天 aging；4 天以上與 null 是 stale', () => {
  const at = (n) => addDays(T, -n);
  assert.equal(brandFreshness(at(0), T, FRESH), 'fresh');
  assert.equal(brandFreshness(at(1), T, FRESH), 'fresh');
  assert.equal(brandFreshness(at(2), T, FRESH), 'aging');
  assert.equal(brandFreshness(at(3), T, FRESH), 'aging');
  assert.equal(brandFreshness(at(4), T, FRESH), 'stale');
  assert.equal(brandFreshness(at(40), T, FRESH), 'stale');
  assert.equal(brandFreshness(null, T, FRESH), 'stale');
  assert.equal(brandFreshness(undefined, T, FRESH), 'stale');
  assert.equal(brandFreshness('不是日期', T, FRESH), 'stale');
  assert.equal(brandFreshness(T, null, FRESH), 'stale');
  // 門檻跟著設定走；沒給設定時用預設值
  assert.equal(brandFreshness(at(2), T, { ...FRESH, agingDays: 3 }), 'fresh');
  assert.equal(brandFreshness(at(4), T, { ...FRESH, hideDays: 6 }), 'aging');
  assert.equal(brandFreshness(at(2), T), 'aging');
  assert.deepEqual({ ...FRESH_DEFAULTS }, FRESH);
});

test('P19 contentFreshness：13 天 ok；14 到 20 天 note；21 天以上 hide', () => {
  const at = (n) => addDays(T, -n);
  assert.equal(contentFreshness(at(0), T, FRESH), 'ok');
  assert.equal(contentFreshness(at(13), T, FRESH), 'ok');
  assert.equal(contentFreshness(at(14), T, FRESH), 'note');
  assert.equal(contentFreshness(at(20), T, FRESH), 'note');
  assert.equal(contentFreshness(at(21), T, FRESH), 'hide');
  assert.equal(contentFreshness(at(22), T, FRESH), 'hide');
  assert.equal(contentFreshness(null, T, FRESH), 'hide');
  assert.equal(contentFreshness('x', T, FRESH), 'hide');
  // 固定資料：12/08 查核的在 12/24 是 note、12/29 是 hide；12/02 查核的在 12/24 是 hide
  assert.equal(contentFreshness(byId['cosmed-20261201-id3150'].source.verifiedAt, '2026-12-24', FRESH), 'note');
  assert.equal(contentFreshness(byId['cosmed-20261201-id3150'].source.verifiedAt, '2026-12-29', FRESH), 'hide');
  assert.equal(contentFreshness(byId['cosmed-20261120-id3101'].source.verifiedAt, '2026-12-24', FRESH), 'hide');
});

test('P20 liveToday：取頁面建置日與裝置日期較晚的那一個', () => {
  assert.equal(liveToday('2026-12-24', '2026-12-20'), '2026-12-24');
  assert.equal(liveToday('2026-12-24', '2026-12-26'), '2026-12-26');
  assert.equal(liveToday('2026-12-24', '2026-12-24'), '2026-12-24');
  // 其中一個不是日期時用另一個
  assert.equal(liveToday('2026-12-24', ''), '2026-12-24');
  assert.equal(liveToday(undefined, '2026-12-26'), '2026-12-26');
  assert.equal(liveToday(null, null), null);
});

test('P21 homeEligible：一般的今天在期間內的紀錄可以進首頁，五種情況各自不行', () => {
  assert.equal(homeEligible(P(), OK_BRAND, T, FRESH), true);
  assert.equal(homeEligible(P({ payLimit: '限某張聯名卡' }), OK_BRAND, T, FRESH), false);
  assert.equal(homeEligible(P({ confirmed: false }), OK_BRAND, T, FRESH), false);
  assert.equal(homeEligible(P({ source: { verifiedAt: addDays(T, -14) } }), OK_BRAND, T, FRESH), false);
  assert.equal(homeEligible(P(), { state: 'ok', reconciledAt: addDays(T, -2) }, T, FRESH), false); // 品牌 aging
  assert.equal(homeEligible(P(), { state: 'suspect', reconciledAt: T }, T, FRESH), false);
});

test('homeEligible：其他不該進首頁的情況', () => {
  // 有時段的可以進（畫面會標「今天有時段限制」）
  assert.equal(homeEligible(P({ timeText: '每天 19:00 之後' }), OK_BRAND, T, FRESH), true);
  // 還沒開始、今天不是適用日、已經結束
  assert.equal(homeEligible(P({ validFrom: '2026-12-25' }), OK_BRAND, T, FRESH), false);
  assert.equal(homeEligible(P({ weekdays: [1] }), OK_BRAND, T, FRESH), false);
  assert.equal(homeEligible(P({ validUntil: '2026-12-23' }), OK_BRAND, T, FRESH), false);
  // 沒有 confirmed 欄位當成還沒複核
  const { confirmed, ...noFlag } = P();
  assert.equal(homeEligible(noFlag, OK_BRAND, T, FRESH), false);
  // 品牌的其他狀態、沒有品牌資料
  for (const state of ['review', 'stale', 'paused', 'off']) assert.equal(homeEligible(P(), { state, reconciledAt: T }, T, FRESH), false, state);
  assert.equal(homeEligible(P(), { state: 'ok', reconciledAt: null }, T, FRESH), false);
  assert.equal(homeEligible(P(), null, T, FRESH), false);
  assert.equal(homeEligible(P(), undefined, T, FRESH), false);
  // 內容查核日距 13 天還可以
  assert.equal(homeEligible(P({ source: { verifiedAt: addDays(T, -13) } }), OK_BRAND, T, FRESH), true);
  // 固定資料：範例 5 限定付款方式、範例 1 還沒複核（合併輸出才有 confirmed）、範例 2 可以
  assert.equal(homeEligible({ ...EX5, confirmed: true }, OK_BRAND, '2026-12-28', FRESH), false);
  assert.equal(homeEligible({ ...EX1, confirmed: false }, OK_BRAND, T, FRESH), false);
  assert.equal(homeEligible({ ...EX2, confirmed: true }, OK_BRAND, T, FRESH), true);
});

// 舊算法把有時段與限付款的整筆排除在 m 之外，和店家活動頁的「今天」對不起來；現在 m 用同一個判斷（liveOn），限制另外數出來
test('P21 nearbyCounts：3 筆未結束，一筆有時段、一筆限定付款方式、一筆一般 → n 與 m 都是 3，限時段、限付款的各數出 1', () => {
  const list = [P({ id: 'a', timeText: '每天 10:30 以後' }), P({ id: 'b', payLimit: '限某張聯名卡' }), P({ id: 'c' })];
  assert.deepEqual(nearbyCounts(list, OK_BRAND, T, FRESH), { n: 3, m: 3, timed: 1, pay: 1, member: 0 });
  // 同一筆又限時段又限付款：兩邊都算
  assert.deepEqual(liveCounts([P({ timeText: '晚上', payLimit: '限聯名卡' })], T), { m: 1, timed: 1, pay: 1, member: 0 });
  // 今天不在期間內的限卡活動不算進今天的限制
  assert.deepEqual(liveCounts([P({ payLimit: '限聯名卡', weekdays: [1] }), P()], T), { m: 1, timed: 0, pay: 0, member: 0 });
  // 限會員的也數出來；官方沒寫（null）與寫明不限（false）的不算，今天不在期間內的不算
  assert.deepEqual(liveCounts([P({ needsMembership: true }), P({ needsMembership: true, payLimit: '限聯名卡' }), P({ needsMembership: null }), P({ needsMembership: false }), P({ needsMembership: true, weekdays: [1] })], T), { m: 4, timed: 0, pay: 1, member: 2 });
  assert.deepEqual(liveCounts(null, T), { m: 0, timed: 0, pay: 0, member: 0 });
  // 和狀態用語是同一件事
  for (const p of [P(), P({ timeText: '晚上' }), P({ weekdays: [1] }), P({ validFrom: '2026-12-26' }), P({ validUntil: '2026-12-23' })]) assert.equal(liveOn(p, T), ['today', 'today-timed'].includes(promoStatus(p, T)));
});

test('nearbyCounts：不計入的紀錄與不輸出的品牌狀態', () => {
  const list = [
    P({ id: 'a' }),
    P({ id: 'b', validUntil: '2026-12-23' }), // 已結束
    P({ id: 'c', confirmed: false }), // 還沒複核
    P({ id: 'd', source: { verifiedAt: addDays(T, -14) } }), // 內容查核過久
    P({ id: 'e', validFrom: '2026-12-26' }), // 還沒開始：算在 n，不算在 m
    P({ id: 'f', weekdays: [1] }), // 今天不是適用日：算在 n，不算在 m
  ];
  assert.deepEqual(nearbyCounts(list, OK_BRAND, T, FRESH), { n: 3, m: 1, timed: 0, pay: 0, member: 0 });
  assert.deepEqual(nearbyCounts(list, { state: 'ok', reconciledAt: addDays(T, -2) }, T, FRESH), { n: 0, m: 0, timed: 0, pay: 0, member: 0 });
  assert.deepEqual(nearbyCounts(list, { state: 'suspect', reconciledAt: T }, T, FRESH), { n: 0, m: 0, timed: 0, pay: 0, member: 0 });
  assert.deepEqual(nearbyCounts(list, null, T, FRESH), { n: 0, m: 0, timed: 0, pay: 0, member: 0 });
  assert.deepEqual(nearbyCounts([], OK_BRAND, T, FRESH), { n: 0, m: 0, timed: 0, pay: 0, member: 0 });
  assert.deepEqual(nearbyCounts(null, OK_BRAND, T, FRESH), { n: 0, m: 0, timed: 0, pay: 0, member: 0 });
  // 傳進來的清單混了別的品牌時，只算自己的
  const mixed = [P({ id: 'a', channelId: 'mos' }), P({ id: 'b', channelId: 'cosmed' })];
  assert.deepEqual(nearbyCounts(mixed, { ...OK_BRAND, channel: 'mos' }, T, FRESH), { n: 1, m: 1, timed: 0, pay: 0, member: 0 });
});

test('sortPromos：今天在期間內的在前，其次下一個適用日較早的，再來第一次看到的日期新到舊，最後 id', () => {
  const list = [
    P({ id: 'later', validFrom: '2026-12-30', validUntil: '2027-01-05' }),
    P({ id: 'old-today', firstSeenAt: '2026-12-01' }),
    P({ id: 'offday', weekdays: [6] }), // 下一個適用日 12/26
    P({ id: 'new-today', firstSeenAt: '2026-12-20' }),
    P({ id: 'ended', validUntil: '2026-12-20' }),
    P({ id: 'b-same', firstSeenAt: '2026-12-10' }),
    P({ id: 'a-same', firstSeenAt: '2026-12-10', timeText: '每天 19:00 之後' }),
    P({ id: 'soon', validFrom: '2026-12-25' }),
  ];
  const before = list.map((p) => p.id);
  assert.deepEqual(sortPromos(list, T).map((p) => p.id), ['new-today', 'a-same', 'b-same', 'old-today', 'soon', 'offday', 'later', 'ended']);
  assert.deepEqual(list.map((p) => p.id), before, '不改動原本的陣列');
  assert.deepEqual(sortPromos(null, T), []);
});

test('fromDataset：從卡片的 data-* 屬性還原，判斷結果和原紀錄一致', () => {
  const ds = (p, confirmed = true) => ({
    ch: 'x', from: p.validFrom || '', until: p.validUntil || '', eff: effectiveUntil(p) || '',
    weekdays: (p.weekdays || []).join(','), dates: (p.onDates || []).join(','), timed: p.timeText ? '1' : '0',
    first: p.firstSeenAt, checked: p.source.verifiedAt, method: p.source.method, confirmed: confirmed ? '1' : '0', ...(p.payLimit ? { pay: '1' } : {}),
  });
  const live = Object.values(byId).filter((p) => !p.hold);
  assert.ok(live.length >= 20);
  for (const p of live) {
    const q = fromDataset(ds(p), p.id);
    for (const day of ['2026-06-30', '2026-12-22', '2026-12-24', '2026-12-25', '2026-12-28', '2026-12-29', '2027-01-04']) {
      assert.equal(promoStatus(q, day), promoStatus(p, day), `${p.id} ${day}`);
      assert.equal(nextDay(q, day), nextDay(p, day), `${p.id} ${day}`);
    }
    assert.equal(effectiveUntil(q), effectiveUntil(p), p.id);
    assert.equal(homeEligible(q, OK_BRAND, T, FRESH), homeEligible({ ...p, confirmed: true }, OK_BRAND, T, FRESH), p.id);
  }
  // 屬性壞掉時不可以變得比較寬：看不懂的結束日不當成沒有期限，看不懂的星期不當成每天
  assert.equal(promoStatus(fromDataset({ from: '2026-12-01', until: 'null' }), T), 'ended');
  assert.equal(promoStatus(fromDataset({ from: '2026-12-01', until: '2026-12-31', weekdays: 'x' }), T), 'ended');
  assert.equal(promoStatus(fromDataset({ from: '2026-12-01', until: '2026-12-31', dates: 'x' }), T), 'ended');
  assert.equal(fromDataset({ from: '2026-12-01', until: '2026-12-31' }).confirmed, false);
  assert.equal(homeEligible(fromDataset(undefined), OK_BRAND, T, FRESH), false);
});

// ----- 店家活動頁的排序與篩選 -----

test('sortBoard：當天適用的在前、快結束的更前面、沒寫結束日的排這一組最後；其餘依下一個適用日；同一天依 id', () => {
  const p = (id, extra) => ({ id, validFrom: '2026-12-01', validUntil: '2026-12-31', ongoing: false, timeText: null, onDates: null, weekdays: null, ...extra });
  const l = [
    p('z-open', { validUntil: null, ongoing: true }),
    p('y-later', { validFrom: '2026-12-26' }),
    p('x-mon', { weekdays: [1] }),
    p('w-far', { validUntil: '2027-01-31' }),
    p('v-timed', { validUntil: '2026-12-25', timeText: '每天 19:00 之後' }),
    p('b-same', { validUntil: '2026-12-28' }),
    p('a-same', { validUntil: '2026-12-28' }),
  ];
  const before = structuredClone(l);
  assert.deepEqual(sortBoard(l, '2026-12-24').map((x) => x.id), ['v-timed', 'a-same', 'b-same', 'w-far', 'z-open', 'y-later', 'x-mon']);
  assert.deepEqual(l, before, '不改動傳進來的陣列');
  assert.deepEqual(sortBoard([...l].reverse(), '2026-12-24').map((x) => x.id), sortBoard(l, '2026-12-24').map((x) => x.id), '和原本的順序無關');
  // 星期一當天：x-mon 適用了，最後適用日是 12/28，排到前面
  assert.equal(sortBoard(l, '2026-12-28').map((x) => x.id).indexOf('x-mon') < 4, true);
  assert.deepEqual(sortBoard(null, '2026-12-24'), []);
});

test('endsSoon：最後適用日在當天起 3 天內；看的是最後一個適用日，不是期間的最後一天', () => {
  assert.equal(SOON_DAYS, 3);
  const p = (extra) => ({ validFrom: '2026-12-01', validUntil: '2026-12-31', ongoing: false, onDates: null, weekdays: null, ...extra });
  assert.equal(endsSoon(p({ validUntil: '2026-12-26' }), '2026-12-26'), true, '當天就結束');
  assert.equal(endsSoon(p({ validUntil: '2026-12-29' }), '2026-12-26'), true);
  assert.equal(endsSoon(p({ validUntil: '2026-12-30' }), '2026-12-26'), false);
  assert.equal(endsSoon(p({ validUntil: '2026-12-25' }), '2026-12-26'), false, '已經結束的不算');
  assert.equal(endsSoon(p({ weekdays: [1] }), '2026-12-26'), true, '期間到 12/31，但最後一個週一是 12/28');
  assert.equal(endsSoon(p({ validUntil: null, ongoing: true }), '2026-12-26'), false);
  assert.equal(endsSoon(p({ onDates: ['2027-05-01'] }), '2026-12-26'), false, '一天都不適用');
});

test('isBogo：看活動類型、標題與摘要；只在條件裡提到的不算', () => {
  const p = (extra) => ({ mechanic: 'price-off', title: '指定品項特價', summary: '第二件半價。', conditions: [], ...extra });
  assert.equal(isBogo(p({ mechanic: 'bogo' })), true);
  assert.equal(isBogo(p({ title: '憑卡買一送一：米與奶粉' })), true);
  assert.equal(isBogo(p({ summary: '指定飲料買 1 送 1。' })), true);
  assert.equal(isBogo(p({ conditions: ['買一送一商品不列入'] })), false);
  assert.equal(isBogo(p({})), false);
  for (const bad of [null, undefined, {}, { title: 3 }]) assert.equal(isBogo(bad), false);
  // 瀏覽器端從卡片屬性還原的紀錄，判斷要一樣
  assert.equal(isBogo(fromDataset({ from: '2026-12-01', until: '2026-12-31', bogo: '1' })), true);
  assert.equal(isBogo(fromDataset({ from: '2026-12-01', until: '2026-12-31' })), false);
});

// ----- 固定文案 -----

const FORBIDDEN = [...URGENCY_WORDS, ...PROMO_HYPE, '線下', '都適用', '今天適用', '今天限時段'];
const DATE_LIKE = [/\d{1,2}\/\d{1,2}/, /\d{4}/];
const badWords = (s) => [...FORBIDDEN.filter((w) => s.includes(w)), ...DATE_LIKE.filter((re) => re.test(s)).map(String)];

test('P22 PROMO_TEXT：每一個字串都不含催促與誇大用語、「線下」、「都適用」，也不含具體日期', () => {
  const entries = promoTextEntries();
  assert.ok(entries.length > 80, `字串數 ${entries.length}`);
  for (const [path, s] of entries) {
    assert.equal(typeof s, 'string', path);
    assert.deepEqual(badWords(s), [], `${path}：「${s}」`);
  }
});

test('P22 五種狀態用語逐一通過同一個檢查，鍵就是 promoStatus 的回傳值', () => {
  assert.deepEqual(Object.keys(PROMO_TEXT.status).sort(), ['ended', 'offday', 'today', 'today-timed', 'upcoming']);
  assert.equal(PROMO_TEXT.status.today, '今天在期間內');
  assert.equal(PROMO_TEXT.status['today-timed'], '今天有時段限制');
  assert.equal(PROMO_TEXT.status.offday, '今天不在適用日，下次 {day}');
  assert.equal(PROMO_TEXT.status.upcoming, '{day}開始');
  assert.equal(PROMO_TEXT.status.ended, '');
  for (const [k, s] of Object.entries(PROMO_TEXT.status)) assert.deepEqual(badWords(s), [], k);
  // 帶入實際的值之後（日期只有月日與星期）也不含催促用語
  const filled = [
    `${PROMO_TEXT.status['today-timed']}：${EX1.timeText}`, // 卡片上時段緊接在狀態後面（冒號由樣式表加）
    fill(PROMO_TEXT.status.offday, { day: promoDay(nextDay(EX5, T)) }),
    fill(PROMO_TEXT.status.upcoming, { day: promoDay(EX3.validFrom) }),
  ];
  assert.deepEqual(filled, ['今天有時段限制：每天 10:30 以後', '今天不在適用日，下次 12/28（一）', '12/25（五）開始']);
  for (const s of filled) assert.deepEqual(FORBIDDEN.filter((w) => s.includes(w)), [], s);
});

test('PROMO_TEXT：鍵和列舉一致，驗收條件會檢查的句子都在', () => {
  assert.deepEqual(Object.keys(PROMO_TEXT.mechanic).sort(), [...PROMO_MECHANICS].sort());
  assert.deepEqual(Object.keys(PROMO_TEXT.offReason).sort(), [...PROMO_OFF_REASONS].sort());
  assert.equal(PROMO_TEXT.date.weekdayNames.length, 7);
  assert.equal(PROMO_TEXT.coverage.columns.length, 5);
  assert.equal(PROMO_TEXT.page.filterToday + PROMO_TEXT.page.filterTodayRest, '今天在期間內');
  assert.ok(PROMO_TEXT.page.intro.includes('沒有合作或贊助關係'));
  assert.ok(PROMO_TEXT.page.scope.includes('多數和你用哪張卡、哪種支付無關'));
  assert.ok(PROMO_TEXT.page.caveat.includes('沒標出限制，不代表沒有限制'));
  assert.ok(PROMO_TEXT.page.caveatFull.includes('活動內容以品牌官方公告與門市現場為準'));
  assert.ok(PROMO_TEXT.offList.lead.includes('不代表沒有活動'));
  assert.deepEqual(Object.keys(PROMO_TEXT.offList.reason).sort(), [...PROMO_OFF_REASONS].sort());
  assert.deepEqual([PROMO_TEXT.card.tagImage, PROMO_TEXT.card.tagUnconfirmed, PROMO_TEXT.card.tagPartial], ['依活動圖', '未複核', '部分待複核']);
  assert.ok(PROMO_TEXT.coverage.scope.includes('沒收錄不代表沒有活動'));
  assert.ok(PROMO_TEXT.coverage.noEndorsement.includes('不代表品牌同意或和本站有任何合作'));
  assert.equal(PROMO_TEXT.brand.channelNote, '能不能和刷卡回饋一起用，本站沒有逐一核對，請看各筆條件。');
  assert.equal(PROMO_TEXT.brand.caveat, '以官方公告與門市現場為準。沒標出限制，不代表沒有限制。');
  assert.equal(PROMO_TEXT.brand.offLine, '本站沒有收錄{brand}的活動，不代表沒有活動。');
  assert.equal(PROMO_TEXT.home.h1, '今天有哪些店家活動');
  assert.equal(PROMO_TEXT.home.lead, '先列已複核、不限付款方式的活動，每家最多 2 項。能不能用，請點開看條件。');
  assert.ok(PROMO_TEXT.about.body.includes('設計為每天對照'));
  assert.ok(!/每天逐筆比對|即時/.test(PROMO_TEXT.about.body));
  assert.equal(PROMO_TEXT.card.confImage, '依官方活動圖整理，數字以圖為準');
});

test('PROMO_TEXT：「不限付款方式」只出現在首頁區塊的說明；沒有不帶「多數」的「和付款方式無關」', () => {
  const hits = promoTextEntries().filter(([, s]) => s.includes('不限付款方式')).map(([path]) => path);
  assert.deepEqual(hits, ['PROMO_TEXT.home.lead']);
  for (const [path, s] of promoTextEntries()) {
    if (/付款方式無關|支付無關/.test(s)) assert.ok(s.includes('多數'), path);
    assert.ok(!s.includes('和付款方式無關'), path);
  }
});

test('PROMO_TEXT：靜態頁面會直接印出來的字串不含相對日期用語', () => {
  // 這幾段由瀏覽器端依當下日期顯示，可以說「今天」；其他都會印在靜態 HTML 上（規格 5.2 的 D1）
  const browserOnly = /^PROMO_TEXT\.(status|nearby|home|finder)\.|^PROMO_TEXT\.page\.filterToday$/;
  for (const [path, s] of promoTextEntries()) {
    if (browserOnly.test(path)) continue;
    assert.deepEqual(RELATIVE_DAY_WORDS.filter((w) => s.includes(w)), [], `${path}：「${s}」`);
  }
});

test('PROMO_TEXT：會變的數字都留空由設定帶入，帶入之後沒有殘留的空格', () => {
  const vars = { brand: '星巴克', date: '2026/12/24', day: '12/28（一）', from: '2026/7/1（三）', until: '12/31（四）', n: 3, m: 1, all: 5, perBrand: 8,
    agingDays: 2, who: '金卡會員', rereadDays: 7, noteDays: 14, hideDays: 21, total: 27, auto: 6, reason: PROMO_TEXT.offReason.blocked, items: 'A、B', days: '週一', dates: '12/15（二）',
    k: 2, title: '大杯那堤買一送一', state: '待對照',
    brands: 6, what: '限卡', tile: '今天 3 項', timeText: '每天 19:00 之後', y: 2026, m2: 0, d: 24, w: '四' };
  for (const [path, s] of promoTextEntries()) {
    const out = fill(s, { ...vars, m: path.includes('.date.') ? 12 : 1 });
    assert.ok(!/[{}]/.test(out), `${path}：「${out}」`);
    assert.ok(!/undefined|null|NaN/.test(out), `${path}：「${out}」`);
  }
  assert.equal(fill(PROMO_TEXT.brand.overflow, { n: 2, perBrand: 5 }), '2 項沒有列出（每個品牌最多列 5 項）');
  assert.equal(fill(PROMO_TEXT.coverage.scope, { perBrand: 5 }), '沒有列在這裡的品牌，本站還沒有研究。沒收錄不代表沒有活動。每個品牌最多列 5 項。');
  assert.equal(fill(PROMO_TEXT.nearby.lineMore, { n: 3, title: '大杯那堤買一送一' }), '活動 3 項｜大杯那堤買一送一等');
  assert.equal(PROMO_TEXT.nearby.lead, '這一家有沒有參加、還有沒有貨，請問門市。');
  assert.ok(PROMO_TEXT.nearby.held.includes('不代表沒有活動') && PROMO_TEXT.nearby.onlyHeld.includes('不代表沒有活動'));
  // 少給就丟出錯誤，不把空格印出來
  assert.throws(() => fill(PROMO_TEXT.brand.overflow, { n: 2 }), /perBrand/);
  assert.throws(() => fill('{n} 項', { n: null }), /n/);
  // 帶入的值裡有大括號不會被再換一次
  assert.equal(fill('{brand}的活動', { brand: '{date}' }), '{date}的活動');
});

test('promoDay：月日加星期，可以帶年份；不是日期時回傳空字串', () => {
  assert.equal(promoDay('2026-12-28'), '12/28（一）');
  assert.equal(promoDay('2026-07-01', { long: true }), '2026/7/1（三）');
  assert.equal(promoDay('2026-12-27'), '12/27（日）');
  assert.equal(promoDay('2026-12-24', { plain: true }), '2026/12/24');
  for (const bad of ['', null, undefined, '2026/12/24', '2026-13-40']) assert.equal(promoDay(bad), '');
  // 範例 5 的日期列（規格 6.1 的例子）可以用這些字串組出來
  const when = fill(PROMO_TEXT.card.whenRange, { from: promoDay(EX5.validFrom, { long: true }), until: promoDay(EX5.validUntil) }) +
    fill(PROMO_TEXT.card.whenWeekdays, { days: EX5.weekdays.map((w) => fill(PROMO_TEXT.date.weekName, { w: PROMO_TEXT.date.weekdayNames[w - 1] })).join(PROMO_TEXT.date.join) }) +
    fill(PROMO_TEXT.card.whenLastDay, { day: promoDay(effectiveUntil(EX5)) });
  assert.equal(when, '2026/7/1（三）到 12/31（四），期間內每週一。最後一個適用日是 12/28（一）');
});
