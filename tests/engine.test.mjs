import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validity, estimate, buildIndex, matchLevel, rank, accountInterest, headlineRate, searchChannels, todayTaipei, upcoming } from '../src/assets/engine.js';

const T = '2026-12-24';
const src = { confidence: 'high', method: 'page' };
const channels = {
  categories: [
    { id: 'cat-general', name: '一般', fallback: [] },
    { id: 'cat-supermarket', name: '超市', fallback: ['cat-general'] },
    { id: 'cat-tax', name: '稅', fallback: [] },
  ],
  channels: [
    { id: 'pxmart', name: '全聯', category: 'cat-supermarket', aliases: ['PX Mart', '全聯福利中心'] },
    { id: 'income-tax', name: '綜所稅', category: 'cat-tax', aliases: [] },
  ],
};
const idx = buildIndex(channels);
const R = (o) => ({ id: 'r', title: 't', channels: ['cat-general'], rate: 1, cap: { type: 'none' }, audience: 'all', validFrom: null, validUntil: null, source: src, ...o });

test('validity：有效、即將到期、未生效、已過期', () => {
  assert.equal(validity({ validFrom: null, validUntil: null }, T), 'active');
  assert.equal(validity({ validUntil: '2026-12-31' }, T), 'ending');
  assert.equal(validity({ validUntil: '2026-12-24' }, T), 'ending');
  assert.equal(validity({ validUntil: '2026-12-23' }, T), 'expired');
  assert.equal(validity({ validFrom: '2027-01-01', validUntil: '2027-06-30' }, T), 'upcoming');
  assert.equal(validity({ validUntil: '2027-06-30' }, T), 'active');
});

test('todayTaipei：UTC 16:00 之後已是台灣隔天', () => {
  assert.equal(todayTaipei(new Date('2026-12-23T16:30:00Z')), '2026-12-24');
  assert.equal(todayTaipei(new Date('2026-12-23T15:59:00Z')), '2026-12-23');
});

test('estimate：無上限', () => {
  assert.deepEqual(estimate(R({ rate: 2 }), 1000), { value: 20, effective: 2, capped: false, belowMin: false });
});
test('estimate：回饋上限，超出部分回到基本回饋', () => {
  const e = estimate(R({ rate: 5, baseRate: 1, cap: { type: 'reward', amount: 100 } }), 5000);
  // 前 2000 元拿滿 100，其餘 3000 元拿 1% = 30
  assert.equal(e.value, 130); assert.equal(e.capped, true); assert.equal(e.effective, 2.6);
});
test('estimate：消費上限', () => {
  const e = estimate(R({ rate: 10, cap: { type: 'spend', amount: 1000 } }), 3000);
  assert.equal(e.value, 100); assert.equal(e.capped, true);
});
test('estimate：未達最低消費', () => {
  const e = estimate(R({ rate: 10, minSpend: 500 }), 300);
  assert.equal(e.value, 0); assert.equal(e.belowMin, true);
});
test('estimate：未知上限不設限', () => {
  assert.equal(estimate(R({ rate: 3, cap: { type: 'unknown' } }), 1000).value, 30);
});

test('matchLevel：指名通路＞類別＞回退；無回退的類別不吃一般消費', () => {
  assert.equal(matchLevel(R({ channels: ['pxmart'] }), idx.get('pxmart')), 0);
  assert.equal(matchLevel(R({ channels: ['cat-supermarket'] }), idx.get('pxmart')), 1);
  assert.equal(matchLevel(R({ channels: ['cat-general'] }), idx.get('pxmart')), 2);
  assert.equal(matchLevel(R({ channels: ['cat-general'] }), idx.get('income-tax')), -1);
});

const cards = [
  { id: 'a', issuer: 'A', name: 'a', rewards: [R({ id: 'a1', rate: 1 }), R({ id: 'a2', rate: 5, channels: ['pxmart'], cap: { type: 'reward', amount: 30 } })] },
  { id: 'b', issuer: 'B', name: 'b', rewards: [R({ id: 'b1', rate: 2 })] },
  { id: 'c', issuer: 'C', name: 'c', rewards: [R({ id: 'c1', rate: 8, audience: 'new' }), R({ id: 'c2', rate: 0.5 })] },
  { id: 'd', issuer: 'D', name: 'd', rewards: [R({ id: 'd1', rate: 9, validUntil: '2026-11-30' }), R({ id: 'd2', rate: 9, validFrom: '2027-01-01' })] },
  { id: 'e', issuer: 'E', name: 'e', rewards: [R({ id: 'e1', rate: 20, source: { confidence: 'low', method: 'search' } })] },
];

test('rank：小額時高回饋卡領先，大額時因上限被超越', () => {
  const small = rank(cards, idx.get('pxmart'), { today: T, amount: 500 });
  assert.equal(small[0].owner.id, 'a'); assert.equal(small[0].est.value, 25);
  const big = rank(cards, idx.get('pxmart'), { today: T, amount: 10000 });
  assert.equal(big[0].owner.id, 'b'); assert.equal(big[0].est.value, 200);
  // a 在大額時：加碼 30 封頂（無 baseRate → 30），一般 1% = 100，應改採一般消費那筆
  assert.equal(big.find((x) => x.owner.id === 'a').est.value, 100);
});
test('rank：預設排除新戶、過期與未生效；待確認資料不當首選', () => {
  const list = rank(cards, idx.get('pxmart'), { today: T, amount: 1000 });
  assert.equal(list.find((x) => x.owner.id === 'c').reward.id, 'c2');
  assert.equal(list.find((x) => x.owner.id === 'd'), undefined);
  assert.equal(list.at(-1).owner.id, 'e');
  const withNew = rank(cards, idx.get('pxmart'), { today: T, amount: 1000, includeNew: true });
  assert.equal(withNew[0].owner.id, 'c');
});
test('rank：只看我有的卡', () => {
  const list = rank(cards, idx.get('pxmart'), { today: T, amount: 1000, owned: new Set(['b']) });
  assert.deepEqual(list.map((x) => x.owner.id), ['b']);
});
test('excludeChannels：條款排除的通路或類別不適用，連同一般消費回退也擋下', () => {
  assert.equal(matchLevel(R({ channels: ['cat-general'], excludeChannels: ['pxmart'] }), idx.get('pxmart')), -1);
  assert.equal(matchLevel(R({ channels: ['cat-general'], excludeChannels: ['cat-supermarket'] }), idx.get('pxmart')), -1);
  assert.equal(matchLevel(R({ channels: ['cat-general'], excludeChannels: ['cat-supermarket'] }), idx.get('cat-general')), 0);
  assert.equal(matchLevel(R({ channels: ['cat-general'], excludeChannels: [] }), idx.get('pxmart')), 2);
});
test('rank：可排除需達成條件的回饋', () => {
  const cs = [{ id: 'x', issuer: 'X', name: 'x', rewards: [R({ id: 'x1', rate: 6, audience: 'condition' }), R({ id: 'x2', rate: 1 })] }];
  assert.equal(rank(cs, idx.get('pxmart'), { today: T, amount: 1000 })[0].reward.id, 'x1');
  assert.equal(rank(cs, idx.get('pxmart'), { today: T, amount: 1000, noCondition: true })[0].reward.id, 'x2');
});

test('upcoming：列出尚未生效者', () => {
  assert.deepEqual(upcoming(cards, idx.get('pxmart'), T).map((x) => x.reward.id), ['d2']);
});

test('accountInterest：分級距計息，重疊區間取最高', () => {
  const acct = { tiers: [
    { rate: 3, from: 0, upTo: 100000, audience: 'new', validFrom: null, validUntil: null },
    { rate: 1.5, from: 0, upTo: 300000, audience: 'all', validFrom: null, validUntil: null },
    { rate: 0.5, from: 300000, upTo: null, audience: 'all', validFrom: null, validUntil: null },
    { rate: 9, from: 0, upTo: 50000, audience: 'all', validFrom: null, validUntil: '2026-01-01' },
  ] };
  assert.equal(accountInterest(acct, 500000, T).interest, 3000 + 3000 + 1000);
  assert.equal(accountInterest(acct, 500000, T, { includeNew: false }).interest, 4500 + 1000);
  assert.equal(accountInterest(acct, 50000, T).interest, 1500);
  assert.equal(accountInterest(acct, 0, T).interest, 0);
  assert.equal(headlineRate(acct, T), 3);
  assert.equal(headlineRate(acct, T, { includeNew: false }), 1.5);
});

test('accountInterest：短期優惠只計入優惠月數，起點 100001 的級距可銜接', () => {
  const acct = { tiers: [
    { rate: 12, from: 0, upTo: 100000, audience: 'new', durationMonths: 1, validFrom: null, validUntil: null },
    { rate: 2.4, from: 100001, upTo: 200000, audience: 'new', durationMonths: 1, validFrom: null, validUntil: null },
    { rate: 1.2, from: 0, upTo: null, audience: 'all', validFrom: null, validUntil: null },
  ] };
  // 10 萬：首月 12%（1000 元）＋其餘 11 個月 1.2%（1100 元）
  assert.equal(accountInterest(acct, 100000, T).interest, 2100);
  // 20 萬：首月 (12000+2400)/12=1200，其餘 11 個月 2400*11/12=2200
  assert.equal(accountInterest(acct, 200000, T).interest, 3400);
  assert.equal(accountInterest(acct, 100000, T, { includeNew: false }).interest, 1200);
});

test('searchChannels：名稱與別名、不分大小寫', () => {
  assert.equal(searchChannels(idx, 'px mart')[0].id, 'pxmart');
  assert.equal(searchChannels(idx, '福利')[0].id, 'pxmart');
  assert.equal(searchChannels(idx, 'zzz').length, 0);
});
