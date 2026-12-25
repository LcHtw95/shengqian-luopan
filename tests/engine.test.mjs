import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validity, estimate, buildIndex, matchLevel, rank, accountInterest, endedPromoDate, headlineRate, searchChannels, todayTaipei, upcoming, addMonths, addDays, goneAt, lapsedRewards, accountView, compareAccounts, headlineTier } from '../src/assets/engine.js';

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
test('estimate：合計上限（scope=total，含基本回饋），超出部分回到基本回饋', () => {
  const e = estimate(R({ rate: 5, baseRate: 1, cap: { type: 'reward', scope: 'total', amount: 100 } }), 5000);
  // 前 2000 元拿滿 100，其餘 3000 元拿 1% = 30
  assert.equal(e.value, 130); assert.equal(e.capped, true); assert.equal(e.effective, 2.6);
  // 沒填 scope 時比照 total（保守估算）
  assert.equal(estimate(R({ rate: 5, baseRate: 1, cap: { type: 'reward', amount: 100 } }), 5000).value, 130);
  // 指定通路 3%（含基本 1%）合計上限 2,000：未達上限不受影響，超過後以 1% 計
  const total = R({ rate: 3, baseRate: 1, cap: { type: 'reward', scope: 'total', amount: 2000 } });
  assert.deepEqual(estimate(total, 60000), { value: 1800, effective: 3, capped: false, belowMin: false });
  assert.equal(estimate(total, 100000).value, 2333.33);
});
test('estimate：加碼上限（scope=bonus），基本回饋不受上限影響', () => {
  // 3%＝基本 1%＋加碼 2%，加碼部分每月上限 1,000（約 5 萬元消費）
  const r = R({ rate: 3, baseRate: 1, cap: { type: 'reward', scope: 'bonus', amount: 1000 } });
  assert.deepEqual(estimate(r, 40000), { value: 1200, effective: 3, capped: false, belowMin: false });
  // 剛好達上限：拿滿但不算超過
  assert.deepEqual(estimate(r, 50000), { value: 1500, effective: 3, capped: false, belowMin: false });
  // 超過後：基本 1% 照算＋加碼封頂 1,000
  assert.deepEqual(estimate(r, 60000), { value: 1600, effective: 2.67, capped: true, belowMin: false });
  // 同樣的數字若是合計上限，4 萬元就已封頂
  const asTotal = estimate(R({ rate: 3, baseRate: 1, cap: { type: 'reward', scope: 'total', amount: 1000 } }), 40000);
  assert.equal(asTotal.value, 1066.67); assert.equal(asTotal.capped, true);
  // 小數回饋率在剛好達上限時不因浮點誤差誤判（2.15%＝0.15%＋2%，上限 20）
  const coupon = R({ rate: 2.15, baseRate: 0.15, minSpend: 1000, cap: { type: 'reward', scope: 'bonus', amount: 20 } });
  assert.deepEqual(estimate(coupon, 1000), { value: 21.5, effective: 2.15, capped: false, belowMin: false });
  assert.equal(estimate(coupon, 5000).value, 27.5);
  // 沒有基本回饋時 bonus 與 total 結果相同
  assert.equal(estimate(R({ rate: 3, cap: { type: 'reward', scope: 'bonus', amount: 300 } }), 20000).value, 300);
  assert.equal(estimate(R({ rate: 3, baseRate: 0, cap: { type: 'reward', scope: 'total', amount: 300 } }), 20000).value, 300);
});
test('estimate：每筆固定加碼（單筆滿 1,000 元加碼 45 點、基本 0.5%）不隨金額放大', () => {
  const r = R({ rate: 5, baseRate: 0.5, minSpend: 1000, cap: { type: 'reward', scope: 'bonus', amount: 45, period: 'transaction' } });
  assert.equal(estimate(r, 999).belowMin, true);
  assert.equal(estimate(r, 1000).value, 50);
  assert.equal(estimate(r, 3000).value, 60);
  assert.equal(estimate(r, 4500).value, 67.5);
  assert.equal(estimate(r, 10000).value, 95);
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

test('addMonths／addDays：月底與跨年', () => {
  assert.equal(addMonths('2026-12-24', 1), '2027-01-24');
  assert.equal(addMonths('2026-12-24', 12), '2027-12-24');
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('accountInterest：到期的利率不算滿一年，改用牌告利率或已收錄的下一期', () => {
  // 10% 活動再 8 天（12/24～12/31）到期，之後回到 1%
  const promo = { tiers: [
    { rate: 10, from: 0, upTo: 100000, audience: 'all', validFrom: null, validUntil: '2026-12-31' },
    { rate: 1, from: 0, upTo: null, audience: 'all', validFrom: null, validUntil: null },
  ] };
  const r = accountInterest(promo, 100000, T);
  // 第 1 個月（31 天）：8 天 10%、23 天 1%；其餘 11 個月 1%
  assert.equal(r.interest, Math.round((10000 / 12) * (8 / 31) + (1000 / 12) * (23 / 31) + (1000 * 11) / 12));
  assert.equal(r.interest, 1194);
  assert.equal(r.uncoveredFrom, null);
  // 已收錄 2027 年的接續級距（額度從 12 萬變 15 萬）：全年都有 2%
  const next = { tiers: [
    { rate: 2, from: 0, upTo: 120000, audience: 'all', validFrom: null, validUntil: '2026-12-31' },
    { rate: 2, from: 0, upTo: 150000, audience: 'all', validFrom: '2027-01-01', validUntil: '2027-12-31' },
  ] };
  assert.equal(accountInterest(next, 100000, T).interest, 2000);
  assert.equal(accountInterest(next, 100000, T).uncoveredFrom, null);
  // 15 萬：前 8 天只有 12 萬有息，之後 15 萬都有 2%
  assert.equal(accountInterest(next, 150000, T).interest, Math.round((2400 / 12) * (8 / 31) + (3000 / 12) * (23 / 31) + (3000 * 11) / 12));
  // 今天沒有任何現行利率（只有未生效的級距）就不估算
  assert.equal(accountInterest({ tiers: [next.tiers[1]] }, 100000, T).interest, 0);
});
test('accountInterest：到期後沒有收錄後續利率時不計息，並回報從哪一天起未計入', () => {
  const acct = { tiers: [{ rate: 1.5, from: 0, upTo: 120000, audience: 'all', validFrom: '2026-01-01', validUntil: '2026-12-31' }] };
  const r = accountInterest(acct, 100000, T);
  assert.equal(r.interest, Math.round((1500 / 12) * (8 / 31)));
  assert.equal(r.uncoveredFrom, '2027-01-01');
  // 有效期間涵蓋整年就沒有缺口
  assert.equal(accountInterest({ tiers: [{ ...acct.tiers[0], validUntil: '2027-12-31' }] }, 100000, T).uncoveredFrom, null);
});
test('accountInterest：有優惠月數的級距以申請當下為準，不受 validUntil（申請期限）截斷', () => {
  const acct = { tiers: [
    { rate: 2.6, from: 0, upTo: 50000, audience: 'condition', durationMonths: 6, validFrom: null, validUntil: '2026-12-31' },
    // 下一期的短期優惠是給之後才申請的人，今天存入的人用不到
    { rate: 9, from: 0, upTo: 50000, audience: 'condition', durationMonths: 6, validFrom: '2027-01-01', validUntil: '2027-12-31' },
    { rate: 1, from: 0, upTo: null, audience: 'all', validFrom: null, validUntil: null },
  ] };
  // 5 萬：前 6 個月 2.6%（650 元）＋後 6 個月 1%（250 元）
  assert.equal(accountInterest(acct, 50000, T).interest, 900);
  // 沒有牌告利率可接：6 個月後不計息，回報缺口起始日
  const only = accountInterest({ tiers: [acct.tiers[0]] }, 50000, T);
  assert.equal(only.interest, 650); assert.equal(only.uncoveredFrom, '2027-06-24');
});
test('accountInterest：存款超過所有級距的額度時，回報從多少錢以上沒有收錄利率', () => {
  const t = (o) => ({ rate: 2, from: 0, upTo: 150000, audience: 'all', validFrom: null, validUntil: null, ...o });
  const at = (tiers, balance, today = T, opts) => { const { uncoveredAbove, uncoveredPartial } = accountInterest({ tiers }, balance, today, opts); return [uncoveredAbove, uncoveredPartial]; };
  assert.equal(accountInterest({ tiers: [t()] }, 1000000, T).interest, 3000, '超過的部分照舊不計息');
  assert.deepEqual(at([t()], 1000000), [150000, false]);
  assert.deepEqual(at([t()], 150000), [null, false], '剛好等於額度');
  // 有不限金額的牌告級距、或下一段從 150001 起接續時沒有缺口
  assert.deepEqual(at([t(), t({ rate: 0.5, upTo: null })], 1000000), [null, false]);
  assert.deepEqual(at([t(), t({ rate: 0.5, from: 150001, upTo: null })], 1000000), [null, false]);
  // 換期前後的額度不同：取最低的金額，並標明只有一段期間；1/1 起（不論舊級距有沒有被剔除）只剩新一期的額度
  const now = t({ upTo: 120000, validUntil: '2026-12-31' });
  const next = t({ validFrom: '2027-01-01', validUntil: '2028-12-31' });
  assert.deepEqual(at([now, next], 1000000), [120000, true]);
  assert.deepEqual(at([now, next], 1000000, '2027-01-01'), [150000, false]);
  assert.deepEqual(at([next], 1000000, '2027-01-01'), [150000, false]);
  // 前幾個月由短期優惠涵蓋全額、之後只剩有額度的級距
  assert.deepEqual(at([t(), t({ rate: 3, upTo: null, durationMonths: 3 })], 1000000), [150000, true]);
  // 排除新戶級距後才出現缺口
  const mixed = [t(), t({ upTo: null, audience: 'new' })];
  assert.deepEqual(at(mixed, 1000000), [null, false]);
  assert.deepEqual(at(mixed, 1000000, T, { includeNew: false }), [150000, false]);
  // 整段期間沒有利率只由 uncoveredFrom 說明；完全沒有現行級距時兩者都沒有
  const ending = accountInterest({ tiers: [t({ validUntil: '2026-12-31' })] }, 1000000, T);
  assert.deepEqual([ending.uncoveredFrom, ending.uncoveredAbove, ending.uncoveredPartial], ['2027-01-01', 150000, false]);
  assert.deepEqual(at([now], 1000000, '2027-01-01'), [null, false]);
});
test('accountInterest：標了不同 group 的級距不疊用，取利息最高的一組，最高利率也只看那一組', () => {
  const base = { rate: 0.8, from: 0, upTo: null, audience: 'all', validFrom: null, validUntil: null };
  const neu = { ...base, rate: 3.5, upTo: 300000, audience: 'new', group: '新戶' };
  const old = { ...base, rate: 1.8, upTo: 1000000, audience: 'condition', group: '舊戶' };
  const acct = { tiers: [neu, old, base] };
  const at = (n, opts) => { const v = accountView(acct, n, T, opts); return [v.interest, v.group, v.tier.rate]; };
  // 手算：50 萬新戶 10500＋1600、舊戶 9000；100 萬新戶 10500＋5600、舊戶 18000；500 萬新戶 10500＋37600、舊戶 18000＋32000
  assert.deepEqual(at(500000), [12100, '新戶', 3.5]);
  assert.deepEqual(at(1000000), [18000, '舊戶', 1.8]);
  assert.deepEqual(at(5000000), [50000, '舊戶', 1.8]);
  assert.deepEqual(at(500000, { includeNew: false }), [9000, null, 1.8], '只剩一組就不用選');
  assert.deepEqual(at(0), [0, '新戶', 3.5], '利息一樣時取利率較高的');
  // 沒有標 group 的維持原本的行為：逐段取最高
  assert.equal(accountInterest({ tiers: [neu, old, base].map(({ group, ...t }) => t) }, 1000000, T).interest, 10500 + 12600);
  // 其中一組到期後，還留著過期級距的舊資料和剔除後的資料結果相同
  const ended = { ...neu, validUntil: '2026-12-31' };
  assert.deepEqual(accountView({ tiers: [ended, old, base] }, 1000000, '2027-01-01'), accountView({ tiers: [old, base], expired: [{ validUntil: '2026-12-31' }] }, 1000000, '2027-01-01'));
});
test('Richart 收錄的級距：50 萬、100 萬、500 萬的試算等於新戶與舊戶分開手算後較高的一方', () => {
  // 固定一份 2026-12-25 收錄的數字，日後改資料不影響這個測試
  const p = { validFrom: '2026-07-02', validUntil: '2027-04-01' };
  const acct = { tiers: [
    { rate: 3.5, from: 0, upTo: 300000, audience: 'new', group: '新戶', ...p },
    { rate: 1.8, from: 0, upTo: 1000000, audience: 'condition', group: '舊戶', ...p },
    { rate: 0.8, from: 0, upTo: null, audience: 'all', validFrom: null, validUntil: null },
  ] };
  // 1/1 起算：1～3 月整月有優利，第 4 個月（30 天）只有 4/1 一天，其餘照牌告 0.8%
  const promo = (3 + 1 / 30) / 12;
  const hand = (n, rate, cap) => n * 0.008 + Math.min(n, cap) * (rate - 0.8) / 100 * promo;
  for (const [n, neu, old] of [[500000, 6047, 5264], [1000000, 10048, 10528], [5000000, 42048, 42528]]) {
    // 50 萬新戶手算是 6047.5，剛好在四捨五入的邊界，容許半元
    assert.ok(Math.abs(hand(n, 3.5, 300000) - neu) <= 0.501 && Math.abs(hand(n, 1.8, 1000000) - old) <= 0.501, String(n));
    const r = accountInterest(acct, n, '2027-01-01');
    assert.deepEqual([r.interest, r.group], neu > old ? [neu, '新戶'] : [old, '舊戶'], String(n));
  }
});
test('帳戶排序：待確認的級距不計入利息與最高利率；只有待確認級距的帳戶排在後面', () => {
  const low = { confidence: 'low' };
  const t = (o) => ({ rate: 1.4, from: 0, upTo: null, audience: 'all', validFrom: null, validUntil: null, ...o });
  const mixed = { tiers: [t(), t({ rate: 3.4, upTo: 50000, audience: 'condition', durationMonths: 6, source: low })] };
  const sure = { tiers: [t({ rate: 2.3, upTo: 100000 })] };
  const only = { tiers: [t({ rate: 9, source: low })] };
  const [m, s, o] = [mixed, sure, only].map((a) => accountView(a, 50000, T));
  assert.deepEqual([m.interest, m.tier.rate, m.low, m.omitted.rate], [700, 1.4, false, 3.4]);
  assert.deepEqual([o.interest, o.tier.rate, o.low, o.omitted], [4500, 9, true, null]);
  assert.deepEqual([o, m, s].sort(compareAccounts), [s, m, o]);
  assert.equal(headlineTier(mixed, T), mixed.tiers[0]);
  // 有確認資料的級距還沒生效時，現行的只有待確認的：照樣算，但標成 low
  assert.equal(accountView({ tiers: [only.tiers[0], t({ validFrom: '2027-06-01' })] }, 50000, T).low, true);
});
test('endedPromoDate：優利都到期、只剩牌告級距時回傳到期日；重建與未重建的資料結果相同', () => {
  const base = { rate: 0.8, from: 0, upTo: null, audience: 'all', validFrom: null, validUntil: null };
  const a = { ...base, rate: 12, audience: 'new', validUntil: '2026-12-30' };
  const b = { ...base, rate: 2, audience: 'condition', validUntil: '2026-12-31' };
  const day = '2027-01-01';
  assert.equal(endedPromoDate({ tiers: [a, b, base] }, '2026-12-31'), null, '還有一檔優利');
  assert.equal(endedPromoDate({ tiers: [a, b, base] }, day), '2026-12-31', '頁面還沒重建');
  assert.equal(endedPromoDate({ tiers: [base], expired: [{ validUntil: a.validUntil }, { validUntil: b.validUntil }] }, day), '2026-12-31', '重建之後');
  assert.equal(endedPromoDate({ tiers: [base] }, day), null, '本來就只有牌告');
  // 已收錄下一期（不論生效了沒）、或還有其他優利時不寫「尚未公告」
  assert.equal(endedPromoDate({ tiers: [b, base, { ...b, validFrom: '2027-01-01', validUntil: '2027-06-30' }] }, day), null);
  assert.equal(endedPromoDate({ tiers: [b, base, { ...b, validFrom: '2027-02-01', validUntil: '2027-06-30' }] }, day), null);
  assert.equal(endedPromoDate({ tiers: [b, base, { ...base, audience: 'condition' }] }, day), null);
});

test('searchChannels：名稱與別名、不分大小寫', () => {
  assert.equal(searchChannels(idx, 'px mart')[0].id, 'pxmart');
  assert.equal(searchChannels(idx, '福利')[0].id, 'pxmart');
  assert.equal(searchChannels(idx, 'zzz').length, 0);
});
test('searchChannels：相關程度相同時，prefer 指定的（查得到回饋的通路）排前面，但不蓋過相關程度', () => {
  const ix = buildIndex({
    categories: [{ id: 'cat-tax', name: '繳稅', fallback: [] }],
    channels: [
      { id: 'income-tax', name: '綜合所得稅', category: 'cat-tax', aliases: ['報稅'] },
      { id: 'local-tax', name: '牌照稅／房屋稅／地價稅', category: 'cat-tax', aliases: ['牌照稅'] },
    ],
  });
  const ids = (q, prefer) => searchChannels(ix, q, prefer).map((c) => c.id);
  assert.deepEqual(ids('稅'), ['cat-tax', 'income-tax', 'local-tax']);
  assert.deepEqual(ids('稅', (c) => c.id === 'local-tax'), ['local-tax', 'cat-tax', 'income-tax']);
  // 名稱完全相同的仍然排第一，即使它沒有資料
  assert.deepEqual(ids('綜合所得稅', (c) => c.id === 'local-tax'), ['income-tax']);
  assert.deepEqual(ids('所得稅', (c) => c.id === 'local-tax')[0], 'income-tax');
});
test('searchChannels：依相關程度排序，名稱開頭優先於別名或名稱中間命中', () => {
  const ix = buildIndex({
    categories: [{ id: 'cat-general', name: '一般消費', fallback: [] }, { id: 'cat-pay', name: '行動支付', fallback: [] }],
    channels: [
      { id: 'taxi', name: '計程車（55688 等）', category: 'cat-general', aliases: ['台灣大車隊', 'LINE TAXI', 'yoxi'] },
      { id: 'familymart', name: '全家便利商店', category: 'cat-general', aliases: ['FamilyMart', '全家'] },
      { id: 'linepay', name: 'LINE Pay 付款', category: 'cat-pay', aliases: ['LINE Pay'] },
      { id: 'pxpay-plus', name: '全支付付款', category: 'cat-pay', aliases: ['全支付', 'PX Pay Plus'] },
      { id: 'apple-pay', name: 'Apple Pay／Google Pay 感應', category: 'cat-pay', aliases: [] },
    ],
  });
  const ids = (q) => searchChannels(ix, q).map((c) => c.id);
  // 原本照索引順序回傳，「line」的第一筆是別名含 LINE TAXI 的計程車
  assert.deepEqual(ids('line'), ['linepay', 'taxi']);
  // 別名完全相同＞名稱開頭
  assert.deepEqual(ids('全家'), ['familymart']);
  assert.deepEqual(ids('全支付'), ['pxpay-plus']);
  // 名稱開頭＞名稱中間＞別名中間；同分維持原順序
  assert.deepEqual(ids('pay'), ['linepay', 'apple-pay', 'pxpay-plus']);
  assert.deepEqual(ids('a').slice(0, 1), ['apple-pay']);
  assert.equal(searchChannels(ix, '  ').length, ix.size);
});

test('payOnly 的通路只比對指名它的回饋：一般消費與類別回饋都不適用，信用卡、支付與即將生效都一樣', () => {
  const ix = buildIndex({ ...channels, channels: [...channels.channels, { id: 'club', name: '會員賣場', category: 'cat-supermarket', payOnly: true, payNote: '只收現金與聯名卡' }] });
  const club = ix.get('club');
  assert.deepEqual(club.chain, ['club']);
  const owners = [
    { id: 'general', rewards: [R({ rate: 5 })] },
    { id: 'category', rewards: [R({ rate: 4, channels: ['cat-supermarket'] }), R({ rate: 9, validFrom: '2027-01-01' })] },
    { id: 'named', rewards: [R({ rate: 2, channels: ['club'] }), R({ rate: 6 })] },
  ];
  const got = rank(owners, club, { today: T, amount: 1000 });
  assert.deepEqual(got.map((e) => [e.owner.id, e.reward.rate, e.matchedId, e.alternatives.length]), [['named', 2, 'club', 0]]);
  assert.deepEqual(upcoming(owners, club, T), []);
  // 同類別的其他通路不受影響
  assert.deepEqual(rank(owners, ix.get('pxmart'), { today: T, amount: 1000 }).map((e) => e.owner.id), ['named', 'general', 'category']);
  // 指名它的回饋到期後，類別回饋不算接續
  const card = { id: 'x', rewards: [R({ rate: 4, channels: ['cat-supermarket'] })], expired: [{ validUntil: '2026-12-01', channels: ['club'], rate: 2, audience: 'all' }] };
  assert.equal(lapsedRewards(card, ix, T).length, 1);
  assert.equal(lapsedRewards({ ...card, expired: [{ ...card.expired[0], channels: ['pxmart'] }] }, ix, T).length, 0);
  // 優惠全數到期的卡：只有曾經指名它的才和它有關
  const gone = [{ id: 'g', rewards: [], expired: [{ channels: ['cat-general'] }] }, { id: 'n', rewards: [], expired: [{ channels: ['club'] }] }];
  assert.deepEqual(goneAt(gone, club).map((c) => c.id), ['n']);
  assert.deepEqual(goneAt(gone, ix.get('pxmart')).map((c) => c.id), ['g', 'n']);
});

test('rank：申辦期限（applyUntil）過了之後，勾了包含新戶也不進排行；截止日當天還算', () => {
  const owners = [{ id: 'a', rewards: [R({ id: 'a1', channels: ['pxmart'], rate: 7, audience: 'new', applyUntil: '2026-12-31', validUntil: '2027-03-31' }), R({ id: 'a2' })] }, { id: 'b', rewards: [R({ id: 'b1', rate: 2 })] }];
  const at = (today) => rank(owners, idx.get('pxmart'), { today, amount: 1000, includeNew: true }).map((e) => [e.owner.id, e.reward.id, e.alternatives.length]);
  assert.deepEqual(at('2026-12-31'), [['a', 'a1', 1], ['b', 'b1', 0]]);
  // 過了就整筆不列（也不出現在「其他方案」），同一張卡的其他回饋照常
  assert.deepEqual(at('2027-01-01'), [['b', 'b1', 0], ['a', 'a2', 0]]);
});
