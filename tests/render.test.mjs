import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, rank, headlineTier, headlineRate } from '../src/assets/engine.js';
import { resultsList, matchLabel, answerLine, isPick, rateCell, tierRange, rewardDetail } from '../src/assets/render.js';

const T = '2026-12-24';
const src = { url: 'https://example.com/a', title: '官方頁', verifiedAt: '2026-12-23', confidence: 'high', method: 'page' };
const channels = {
  categories: [
    { id: 'cat-general', name: '國內一般消費', fallback: [] },
    { id: 'cat-online', name: '網購', fallback: ['cat-general'] },
    { id: 'cat-streaming', name: '影音與數位訂閱', fallback: ['cat-online', 'cat-general'] },
    { id: 'cat-dining', name: '餐飲', fallback: ['cat-general'] },
  ],
  channels: [
    { id: 'netflix', name: 'Netflix', category: 'cat-streaming', aliases: [] },
    { id: 'momo', name: 'momo 購物網', category: 'cat-online', aliases: [] },
  ],
};
const idx = buildIndex(channels);
const channelName = (id) => idx.get(id)?.name || '';
const R = (o) => ({ id: 'r', title: '回饋', channels: ['cat-general'], rate: 1, cap: { type: 'none' }, audience: 'all', validFrom: null, validUntil: null, source: src, ...o });
const card = (id, rewards) => ({ id, issuer: '測試銀行', name: `${id} 卡`, rewards });
const ctxFor = (target, extra = {}) => ({ today: T, amount: 1000, kind: 'card', target, channelName, ownerHref: (id) => `cards/${id}/`, ...extra });
const count = (html, re) => (html.match(re) || []).length;

test('rank：每筆結果帶上實際命中的通路或類別 id', () => {
  const cards = [
    card('named', [R({ channels: ['netflix'], rate: 5 })]),
    card('stream', [R({ channels: ['cat-streaming'], rate: 4 })]),
    card('online', [R({ channels: ['cat-online'], rate: 3 })]),
    card('general', [R({ rate: 2 })]),
  ];
  const out = rank(cards, idx.get('netflix'), { today: T });
  assert.deepEqual(out.map((e) => [e.owner.id, e.level, e.matchedId]), [['named', 0, 'netflix'], ['stream', 1, 'cat-streaming'], ['online', 2, 'cat-online'], ['general', 3, 'cat-general']]);
});

test('matchLabel：文字依命中的 id，而不是回退鏈的位置', () => {
  const netflix = idx.get('netflix');
  const label = (target, matchedId, level) => matchLabel({ matchedId, level }, { target, channelName });
  assert.equal(label(netflix, 'netflix', 0), '指名此通路');
  assert.equal(label(netflix, 'cat-streaming', 1), '影音與數位訂閱類別適用');
  // 多層回退：第 2 層是網購類別，不能寫成一般消費
  assert.equal(label(netflix, 'cat-online', 2), '網購類別適用');
  assert.equal(label(netflix, 'cat-general', 3), '一般消費回饋');
  // 類別頁：第 0 層是類別本身，第 1 層就已經是一般消費
  const dining = idx.get('cat-dining');
  assert.equal(label(dining, 'cat-dining', 0), '餐飲類別適用');
  assert.equal(label(dining, 'cat-general', 1), '一般消費回饋');
  assert.equal(label(idx.get('cat-general'), 'cat-general', 0), '一般消費回饋');
  // 舊資料沒有 matchedId 時，從回退鏈推回去
  assert.equal(matchLabel({ level: 2 }, { target: netflix, channelName }), '網購類別適用');
});

test('resultsList：分段輸出時「估算最高」只會出現在整份排行的第一名', () => {
  const cards = Array.from({ length: 15 }, (_, i) => card(`c${i}`, [R({ rate: 15 - i })]));
  const target = idx.get('momo');
  const list = rank(cards, target, { today: T });
  const ctx = ctxFor(target);
  const head = resultsList(list.slice(0, 12), ctx);
  const tail = resultsList(list.slice(12), ctx, 12);
  assert.equal(count(head, /class="pick"/g), 1);
  assert.equal(count(head, /class="result top"/g), 1);
  assert.equal(count(tail, /class="pick"/g), 0);
  assert.equal(count(tail, /class="result top"/g), 0);
  assert.match(tail, /<ol class="results" start="13">/);
  // 待確認的資料或估不出回饋時不標首選
  assert.equal(isPick(list[0]), true);
  assert.equal(isPick({ ...list[0], reward: { ...list[0].reward, source: { ...src, confidence: 'low' } } }), false);
  assert.equal(isPick({ ...list[0], est: { value: 0 } }), false);
  assert.equal(isPick(undefined), false);
});

test('結果卡：上限與到期日在摺疊外，條件與官方來源收在 details 裡但都還在', () => {
  const reward = R({ channels: ['momo'], rate: 3, baseRate: 1, title: '網購 3%', validUntil: '2026-12-31', cap: { type: 'reward', scope: 'bonus', amount: 300, period: 'month' },
    minSpend: 500, requirements: ['需登錄', '限正卡'], paymentNote: '限實體卡', exclusions: '不含禮券', needRegistration: true });
  const target = idx.get('momo');
  const html = resultsList(rank([card('a', [reward, R({ rate: 1, title: '一般 1%' })])], target, { today: T, amount: 1000 }), ctxFor(target));
  const [outside, inside] = html.split('<details class="cond">');
  assert.ok(inside, '有 details.cond');
  assert.match(outside, /每月加碼回饋上限 300（基本回饋不受此限）/);
  assert.match(outside, /至 2026\/12\/31 止/);
  assert.match(outside, /需登錄/); // 提醒標籤
  assert.match(outside, /約回饋 <strong>NT\$30<\/strong>/);
  assert.match(inside, /<summary>條件 5 項、官方來源與查核日<\/summary>/);
  for (const t of ['單筆或累積需滿 NT$500', '限正卡', '付款方式：限實體卡', '不適用：不含禮券', '其他方案', '一般 1%：1%', 'href="https://example.com/a"', '查核 2026/12/23']) assert.ok(inside.includes(t), t);
  assert.ok(!/<details[^>]* open/.test(html), '預設收合');
  // 待確認與官方頁面有更新的提醒要留在摺疊外
  const low = resultsList(rank([card('b', [R({ channels: ['momo'], source: { ...src, confidence: 'low', changedSince: '2026-12-20' } })])], target, { today: T }), ctxFor(target));
  assert.match(low.split('<details')[0], /待確認/);
  assert.match(low.split('<details')[0], /官方頁面有更新，待複查/);
  // 卡片頁的條件清單維持完整（含上限）
  assert.match(rewardDetail(reward), /每月加碼回饋上限 300/);
  assert.equal(rewardDetail(R({}), { cap: false }), '');
});

test('answerLine：通路頁最上面的一行答案', () => {
  const target = idx.get('momo');
  const list = rank([card('a', [R({ channels: ['momo'], rate: 3, audience: 'condition' })]), card('b', [R({ rate: 1 })])], target, { today: T, amount: 2000 });
  const html = answerLine(list, { amount: 2000, kind: 'card' });
  assert.match(html, /估算最高/);
  assert.match(html, /測試銀行 a 卡<\/strong> 3%/);
  assert.match(html, /消費 NT\$2,000 約回饋 <strong>NT\$60<\/strong>/);
  assert.match(html, /需達成條件/);
  assert.match(html, /href="#r-cards"/);
  assert.equal(answerLine([], { amount: 1000, kind: 'card' }), '');
  assert.equal(answerLine([{ ...list[0], reward: { ...list[0].reward, source: { ...src, confidence: 'low' } } }], { amount: 1000, kind: 'card' }), '');
});

test('帳戶：最高利率的級距與它的適用條件', () => {
  const acct = { tiers: [
    { rate: 1.5, from: 0, upTo: null, audience: 'all', validFrom: null, validUntil: null },
    { rate: 3, from: 0, upTo: 100000, audience: 'new', validFrom: null, validUntil: '2026-12-31', durationMonths: 6 },
    { rate: 2, from: 0, upTo: 50000, audience: 'condition', validFrom: null, validUntil: '2027-06-30' },
    { rate: 9, from: 0, upTo: 10000, audience: 'all', validFrom: null, validUntil: '2026-11-30' }, // 已過期，不算
  ] };
  assert.equal(headlineTier(acct, T), acct.tiers[1]);
  assert.equal(headlineTier(acct, T, { includeNew: false }), acct.tiers[2]);
  assert.equal(headlineRate(acct, T), 3);
  assert.equal(headlineRate(acct, T, { includeNew: false }), 2);
  assert.equal(headlineTier({ tiers: [acct.tiers[3]] }, T), null);
  assert.equal(headlineRate({ tiers: [] }, T), 0);
  const text = (html) => html.replace(/<[^>]+>/g, '');
  assert.equal(text(rateCell(acct.tiers[1])), '3%NT$100,000 以內・限新戶・限前 6 個月・2026/12/31 前申請');
  assert.equal(text(rateCell(acct.tiers[2])), '2%NT$50,000 以內・需達成條件・至 2027/06/30 止');
  assert.equal(text(rateCell(acct.tiers[0])), '1.5%不限金額・官方未載明期限');
  assert.equal(rateCell(null), '—');
  assert.equal(tierRange({ from: 100001, upTo: 200000 }), 'NT$100,001–NT$200,000');
  assert.equal(tierRange({ from: 300000, upTo: null }), 'NT$300,000 以上');
});
