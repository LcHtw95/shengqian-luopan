import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIndex, rank, headlineTier, headlineRate } from '../src/assets/engine.js';
import { resultsList, matchLabel, answerLine, isPick, isFree, bestFree, pickNote, scopeNote, pendingText, safeUrl, sourceLine, rewardRow, rateCell, tierRange, rewardDetail, placeSummary, interestCell, textItem, untilText, hasCap, capText, capBrief, capUnit, CAP_BRIEF_MAX, payNoteLine } from '../src/assets/render.js';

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

test('answerLine：第一名有門檻時，先講不需資格或登錄的最高回饋，再另列達成條件後的最高回饋', () => {
  const target = idx.get('momo');
  const list = rank([card('a', [R({ channels: ['momo'], rate: 3, audience: 'condition' })]), card('b', [R({ rate: 1 })])], target, { today: T, amount: 2000 });
  const html = answerLine(list, { amount: 2000, kind: 'card' });
  const rows = html.split('<span class="answer-row">').slice(1);
  assert.equal(rows.length, 2);
  // 第一列：不需條件的最高（b 卡 1%），帶完整的估算金額
  assert.match(rows[0], /不需資格或登錄，估算最高/);
  assert.match(rows[0], /測試銀行 b 卡<\/strong> 1%/);
  assert.match(rows[0], /消費 NT\$2,000 約回饋 <strong>NT\$20<\/strong>/);
  assert.ok(!rows[0].includes('a 卡'));
  // 第二列：有門檻的最高（a 卡 3%），一定帶條件標籤
  assert.match(rows[1], /達成條件後最高/);
  assert.match(rows[1], /測試銀行 a 卡<\/strong> 3%（約 NT\$60）/);
  assert.match(rows[1], /需達成條件/);
  assert.equal(html.match(/href="#r-cards"/g).length, 1);
  assert.equal(answerLine([], { amount: 1000, kind: 'card' }), '');
  assert.equal(answerLine([{ ...list[0], reward: { ...list[0].reward, source: { ...src, confidence: 'low' } } }], { amount: 1000, kind: 'card' }), '');
});

test('answerLine：第一名沒有門檻時只有一行；全部都有門檻時標明需達成條件', () => {
  const target = idx.get('momo');
  const free = rank([card('a', [R({ channels: ['momo'], rate: 3 })]), card('b', [R({ rate: 5, audience: 'condition' }), R({ rate: 1 })])], target, { today: T, amount: 1000, noCondition: true });
  const one = answerLine(free, { amount: 1000, kind: 'card' });
  assert.match(one, /<span class="answer-k">估算最高<\/span><strong>測試銀行 a 卡<\/strong> 3%　消費 NT\$1,000 約回饋 <strong>NT\$30<\/strong>/);
  assert.ok(!one.includes('answer-row'));
  const onlyCond = rank([card('a', [R({ channels: ['momo'], rate: 3, needRegistration: true })])], target, { today: T });
  assert.match(answerLine(onlyCond, { amount: 1000, kind: 'card' }), /估算最高（需登錄）<\/span><strong>測試銀行 a 卡/);
  const newOnly = rank([card('a', [R({ channels: ['momo'], rate: 9, audience: 'new' })]), card('b', [R({ rate: 1 })])], target, { today: T, includeNew: true });
  assert.match(answerLine(newOnly, { amount: 1000, kind: 'card' }), /新戶限定最高/);
});

test('bestFree：不需資格或登錄的最高回饋，也會看各卡排在後面的其他方案', () => {
  const target = idx.get('momo');
  const list = rank([
    card('a', [R({ channels: ['momo'], rate: 5, audience: 'condition' }), R({ channels: ['momo'], rate: 3 })]),
    card('b', [R({ channels: ['momo'], rate: 4, needRegistration: true }), R({ rate: 2 })]),
    card('c', [R({ rate: 2.5 })]),
  ], target, { today: T });
  assert.equal(list[0].owner.id, 'a');
  const free = bestFree(list);
  assert.equal(free.owner.id, 'a');
  assert.equal(free.reward.rate, 3); // a 卡的第二個方案，比 c 卡的 2.5% 高
  assert.equal(isFree(list[0].reward), false);
  assert.equal(isFree({ audience: 'all', needRegistration: true }), false);
  assert.equal(isFree({ audience: 'new' }), false);
  assert.equal(isFree({ audience: 'all', needRegistration: false }), true);
  assert.equal(bestFree(rank([card('a', [R({ channels: ['momo'], rate: 5, audience: 'condition' })])], target, { today: T })), null);
  assert.deepEqual([pickNote({ audience: 'condition' }), pickNote({ audience: 'all', needRegistration: true }), pickNote({ audience: 'new' }), pickNote({ audience: 'all' })], ['需達成條件', '需登錄', '限新戶', '']);
});

test('resultsList：有門檻的第一名在標示上寫明條件，並另外標出不需資格或登錄的最高那一列', () => {
  const target = idx.get('momo');
  const list = rank([card('a', [R({ channels: ['momo'], rate: 5, audience: 'condition' })]), card('b', [R({ channels: ['momo'], rate: 3 })]), card('c', [R({ rate: 1 })])], target, { today: T });
  const html = resultsList(list, { ...ctxFor(target), free: bestFree(list) });
  const items = html.split('<li class="result').slice(1);
  assert.match(items[0], /<span class="pick">估算最高（需達成條件）<\/span>/);
  assert.match(items[1], /<span class="pick-free">不需資格或登錄的最高<\/span>/);
  assert.ok(!items[2].includes('pick'));
  assert.equal(html.match(/class="pick"/g).length, 1);
  // 第一名本身沒有門檻：只有「估算最高」，不重複標
  const plain = rank([card('b', [R({ channels: ['momo'], rate: 3 })]), card('c', [R({ rate: 1 })])], target, { today: T });
  const html2 = resultsList(plain, { ...ctxFor(target), free: bestFree(plain) });
  assert.match(html2, /<span class="pick">估算最高<\/span>/);
  assert.ok(!html2.includes('pick-free'));
});

test('估算值不寫成「實際」回饋率；範圍說明寫明只比較本站收錄的卡', () => {
  const target = idx.get('momo');
  const capped = rank([card('a', [R({ channels: ['momo'], rate: 10, baseRate: 1, cap: { type: 'reward', amount: 50, period: 'month', scope: 'total' } })])], target, { today: T, amount: 1000 });
  const html = resultsList(capped, ctxFor(target));
  assert.match(html, /換算回饋率約 5\.5%/);
  assert.ok(!html.includes('實際'));
  const note = scopeNote({ amount: 1000, total: 45, matched: 33, own: '你勾選了只看自己的 3 張卡。' });
  assert.match(note, /^依消費 NT\$1,000 估算；只比較本站收錄的 45 張卡，其中 33 張在這裡有回饋資料。你勾選了只看自己的 3 張卡。/);
  assert.match(note, /不代表市面上所有卡片/);
  assert.match(pendingText(25, 45), /本站收錄的 45 張卡中，有 25 張的優惠已經到期、新一期權益還在查核/);
});

test('連結只接受 https：其他協定不輸出成連結', () => {
  assert.equal(safeUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  for (const bad of ['javascript:alert(1)', 'javascript:alert(1)//https://x', 'http://example.com', 'data:text/html,x', ' https://example.com', 'https://exa mple.com', 'https://x"onmouseover="y', '//example.com', '', null, undefined, 5, {}]) assert.equal(safeUrl(bad), '', String(bad));
  const reward = R({ source: { ...src, url: 'javascript:alert(document.domain)', title: '壞連結' } });
  const html = sourceLine(reward);
  assert.ok(!html.includes('javascript:'));
  assert.ok(!html.includes('<a '));
  assert.match(html, /官方來源：壞連結/);
  assert.match(sourceLine(R({})), /<a href="https:\/\/example\.com\/a" target="_blank" rel="noopener nofollow">/);
});

test('依搜尋摘要整理的資料，日期寫「整理」而不是「查核」', () => {
  assert.match(sourceLine(R({ source: { ...src, method: 'search', confidence: 'medium' } })), /<span>整理 2026\/12\/23<\/span>/);
  assert.match(sourceLine(R({})), /<span>查核 2026\/12\/23<\/span>/);
});

test('rewardRow：有對應頁面的通路輸出成連結，沒有的維持文字', () => {
  const ctx = { today: T, channelName: (id) => idx.get(id)?.name || '', channelHref: (id) => (id === 'momo' ? '../../channels/momo/' : null) };
  const html = rewardRow(R({ channels: ['momo', 'cat-general'] }), ctx);
  assert.match(html, /適用：<a href="\.\.\/\.\.\/channels\/momo\/">[^<]+<\/a>、[^<]+<\/p>/);
  assert.equal(html.match(/<a href="\.\.\//g).length, 1);
  assert.ok(!rewardRow(R({ channels: ['momo'] }), { today: T, channelName: ctx.channelName }).includes('<a href="../'));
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
  // 優利已到期的說明另起一行；待確認的級距在外層就標出來
  assert.equal(text(rateCell(acct.tiers[0], '2026-12-31')), '1.5%不限金額・官方未載明期限優利已於 2026/12/31 到期，本站尚未收錄新一期');
  assert.equal(text(rateCell({ ...acct.tiers[2], source: { confidence: 'low' } })), '2%NT$50,000 以內・需達成條件・至 2027/06/30 止・待確認');
  assert.ok(!rateCell({ ...acct.tiers[2], source: { confidence: 'medium' } }).includes('待確認'));
  assert.equal(text(rateCell(acct.tiers[0], null, { group: '舊戶' })), '1.5%不限金額・官方未載明期限以「舊戶」的級距試算，不和其他方案疊用');
  assert.equal(text(rateCell(acct.tiers[0], null, { omitted: acct.tiers[2] })), '1.5%不限金額・官方未載明期限另有 2%（NT$50,000 以內）待確認，未計入估算與排序');
  assert.ok(!rateCell(acct.tiers[0], null, { group: '<b>' }).includes('<b>'));
  assert.equal(tierRange({ from: 100001, upTo: 200000 }), 'NT$100,001–NT$200,000');
  assert.equal(tierRange({ from: 300000, upTo: null }), 'NT$300,000 以上');
});

test('帳戶：利息儲存格註明沒有收錄利率的金額與期間', () => {
  const text = (html) => html.replace(/<[^>]+>/g, '');
  const res = { interest: 3000, effective: 0.3, uncoveredFrom: null, uncoveredAbove: null, uncoveredPartial: false };
  assert.equal(text(interestCell(res)), 'NT$3,000約 0.3%');
  assert.equal(text(interestCell({ ...res, uncoveredAbove: 150000 })), 'NT$3,000約 0.3%超過 NT$150,000 的部分利率未收錄，未計入');
  assert.equal(text(interestCell({ ...res, uncoveredAbove: 120000, uncoveredPartial: true })), 'NT$3,000約 0.3%超過 NT$120,000 的部分，全年或部分期間的利率未收錄，未計入');
  assert.equal(text(interestCell({ ...res, uncoveredFrom: '2027-07-01', uncoveredAbove: 300000 })), 'NT$3,000約 0.3%2027/07/01 起的利率尚未收錄，未計入超過 NT$300,000 的部分利率未收錄，未計入');
});

test('權益與說明文字：純文字照舊；有期限的寫出到期日，過期後標示已到期', () => {
  assert.equal(textItem('跨行轉帳 <5 次>', T), '<li>跨行轉帳 &lt;5 次&gt;</li>');
  assert.equal(textItem({ text: '長期權益', validUntil: null }, T), '<li>長期權益</li>');
  const n = { text: '跨行轉帳 5 次', validUntil: '2026-12-31' };
  assert.equal(textItem(n, '2026-12-31'), '<li>跨行轉帳 5 次<span class="text-until" data-text-until="2026-12-31">（至 2026/12/31 止）</span></li>');
  assert.equal(textItem(n, '2027-01-01'), '<li>跨行轉帳 5 次<span class="text-until ended" data-text-until="2026-12-31">（已於 2026/12/31 到期）</span></li>');
  // 瀏覽器在舊頁面上改寫時用的是同一個函式
  assert.equal(untilText('2026-12-31', '2027-01-02'), '（已於 2026/12/31 到期）');
});

// ---------- 附近清單用到的寫法（地圖與遊戲化共用的契約） ----------
const capReward = { type: 'reward', amount: 300, period: 'month' };
const capSpend = { type: 'spend', amount: 10000, period: 'month' };

test('answerLine：link:false 不輸出頁內連結；amount:false 不寫金額，改在回饋率後面接上限', () => {
  const target = idx.get('momo');
  const list = rank([card('a', [R({ channels: ['momo'], rate: 5, cap: capReward })]), card('b', [R({ rate: 1 })])], target, { today: T, amount: 10000 });
  const full = answerLine(list, ctxFor(target, { amount: 10000 }));
  assert.ok(full.includes('<a href="#r-cards">看排行與條件</a>') && full.includes('消費 NT$10,000 約回饋') && full.includes('（已達上限）'));
  const noLink = answerLine(list, ctxFor(target, { amount: 10000, link: false }));
  assert.ok(!noLink.includes('<a ') && noLink.includes('消費 NT$10,000 約回饋'));
  assert.equal(noLink, full.replace(' <a href="#r-cards">看排行與條件</a>', ''));
  const noAmount = answerLine(list, ctxFor(target, { amount: false }));
  assert.equal(noAmount, '<span class="answer-k">估算最高</span><strong>測試銀行 a 卡</strong> 5%，每月回饋上限 300 <a href="#r-cards">看排行與條件</a>');
  assert.ok(!/消費|約回饋|已達上限|NT\$/.test(noAmount));
  // 沒有上限就不接；適用消費上限照結果卡上的同一段文字
  const plain = rank([card('c', [R({ channels: ['momo'], rate: 3 })])], target, { today: T, amount: 1000 });
  assert.equal(answerLine(plain, ctxFor(target, { amount: false, link: false })), '<span class="answer-k">估算最高</span><strong>測試銀行 c 卡</strong> 3%');
  const spend = rank([card('d', [R({ channels: ['momo'], rate: 3, cap: capSpend })])], target, { today: T, amount: 1000 });
  assert.equal(answerLine(spend, ctxFor(target, { amount: false, link: false })), '<span class="answer-k">估算最高</span><strong>測試銀行 d 卡</strong> 3%，每月適用消費上限 NT$10,000');
  // 第一名要登錄、另有不需登錄的：兩列都不寫金額，條件標籤照舊
  const two = rank([card('e', [R({ channels: ['momo'], rate: 8, needRegistration: true, cap: capReward })]), card('f', [R({ channels: ['momo'], rate: 2 })])], target, { today: T, amount: 1000 });
  const both = answerLine(two, ctxFor(target, { amount: false, link: false }));
  assert.ok(both.includes('<span class="answer-k">不需資格或登錄，估算最高</span><strong>測試銀行 f 卡</strong> 2%</span>'));
  assert.ok(both.includes('<span class="answer-k alt">登錄後最高</span><strong>測試銀行 e 卡</strong> 8%，每月回饋上限 300 '));
  assert.ok(!/約 NT\$|約回饋|<a /.test(both));
  // 沒有可當首選的資料時照舊回傳空字串
  const low = rank([card('g', [R({ channels: ['momo'], source: { ...src, confidence: 'low' } })])], target, { today: T, amount: 1000 });
  assert.equal(answerLine(low, ctxFor(target, { amount: false, link: false })), '');
});

test('placeSummary：四種情況，輸出不含金額', () => {
  const target = idx.get('momo');
  const ctx = ctxFor(target);
  // 一、有可當首選的資料：回饋率、上限、比對層級
  const named = rank([card('a', [R({ channels: ['momo'], rate: 5, cap: capReward })]), card('b', [R({ rate: 1 })])], target, { today: T, amount: 1000 });
  const html = placeSummary(named, ctx);
  assert.equal(html, '<p class="n-sum"><span class="answer-k">估算最高</span><strong>測試銀行 a 卡</strong> 5%，每月回饋上限 300 <span class="n-level">指名此通路</span></p>');
  assert.ok(!html.includes('消費') && !html.includes('約回饋') && !html.includes('NT$') && !html.includes('<a '));
  const cat = placeSummary(rank([card('c', [R({ channels: ['cat-online'], rate: 3 })])], target, { today: T, amount: 1000 }), ctx);
  assert.equal(cat, '<p class="n-sum"><span class="answer-k">估算最高</span><strong>測試銀行 c 卡</strong> 3% <span class="n-level">網購類別適用</span></p>');
  // 第一名只命中一般消費：外層多 only-general
  const general = placeSummary(rank([card('d', [R({ rate: 1.5 })])], target, { today: T, amount: 1000 }), ctx);
  assert.equal(general, '<p class="n-sum only-general"><span class="answer-k">估算最高</span><strong>測試銀行 d 卡</strong> 1.5% <span class="n-level">一般消費回饋</span></p>');
  assert.ok(!general.includes('約回饋') && !/消費 NT\$/.test(general));
  // 二、有資料但沒有可當首選的
  const low = rank([card('e', [R({ channels: ['momo'], source: { ...src, confidence: 'low' } })])], target, { today: T, amount: 1000 });
  assert.equal(placeSummary(low, ctx), '<p class="n-sum none">沒有可列為首選的資料。</p>');
  // 三、沒有資料；四、只看自己的卡而沒有資料
  assert.equal(placeSummary([], ctx), '<p class="n-sum none">目前沒有查到適用的現行回饋資料。</p>');
  assert.equal(placeSummary(null, ctx), '<p class="n-sum none">目前沒有查到適用的現行回饋資料。</p>');
  assert.equal(placeSummary([], { ...ctx, ownedOnly: true }), '<p class="n-sum none">你勾選的卡在這裡沒有查到現行回饋資料。</p>');
  // 傳進來的 ctx 帶著金額也一樣不寫金額
  for (const out of [html, cat, general]) assert.ok(!/約回饋|已達上限|消費 NT\$|href=/.test(out));
});

test('結果卡：標題層級預設 h3、可以指定成 h6；回饋有上限時帶 data-cap', () => {
  const target = idx.get('momo');
  const list = rank([card('a', [R({ channels: ['momo'], rate: 5, cap: capReward })]), card('b', [R({ channels: ['momo'], rate: 4, cap: capSpend })]), card('c', [R({ channels: ['momo'], rate: 3 })]), card('d', [R({ channels: ['momo'], rate: 2, cap: { type: 'unknown' } })])], target, { today: T, amount: 1000 });
  const h3 = resultsList(list, ctxFor(target));
  assert.equal(count(h3, /<h3>/g), 4);
  assert.equal(count(h3, /<h6>/g), 0);
  const h6 = resultsList(list, ctxFor(target, { heading: 'h6' }));
  assert.equal(count(h6, /<h6>/g), 4);
  assert.equal(count(h6, /<\/h6>/g), 4);
  assert.equal(count(h6, /<h3>/g), 0);
  assert.equal(h6.replace(/<(\/?)h6>/g, '<$1h3>'), h3, '只有標籤名稱不同');
  // 不是 h2 到 h6 的值一律當成 h3（不讓外面傳進來的字串變成標籤）
  for (const bad of ['h1', 'script', 'h3 onclick=x', '']) assert.equal(resultsList(list, ctxFor(target, { heading: bad })), h3);
  assert.match(h3, /<li class="result top" data-owner="a" data-cap="1">/);
  assert.match(h3, /<li class="result" data-owner="b" data-cap="1">/);
  assert.match(h3, /<li class="result" data-owner="c">/);
  assert.match(h3, /<li class="result" data-owner="d">/);
  assert.deepEqual([capReward, capSpend, { type: 'none' }, { type: 'unknown' }, null].map((cap) => hasCap({ cap })), [true, true, false, false, false]);
});

// 查核發現（C-2）：真實資料裡 27 個有店點的通路有 24 個是兩列，而且兩列常常不是同一個比對層級；上限說明多半是一整段
const LONG_BONUS = '加碼 4% 部分每月帳單週期上限 1,000 元（國內外合併，正附卡合併計算）；超過後仍有基本 1%（無上限）';
const LONG_SPEND = '加碼 3% 每期帳單上限 888 點，餐飲、購物、娛樂三類共用，約等於當期合計 29,600 元消費可拿滿 3.88%；超過部分只剩 0.88%';
const plain = (html) => html.replace(/<[^>]+>/g, '');

test('capBrief：說明夠短照用；太長時只留週期、種類、數字與單位（估算用的同一個數字）', () => {
  // 沒有自訂說明：和 capText 完全相同
  for (const cap of [null, undefined, { type: 'none' }, { type: 'unknown' }, capReward, capSpend, { type: 'reward', scope: 'bonus', amount: 300, period: 'month' }]) assert.equal(capBrief(cap), capText(cap));
  // 自訂說明不超過上限：照用（正好等於上限也照用）
  assert.equal(capBrief({ type: 'reward', scope: 'total', amount: 6000, period: 'month', text: '每月每戶回饋上限 6,000 元' }), '每月每戶回饋上限 6,000 元');
  const edge = '字'.repeat(CAP_BRIEF_MAX);
  assert.equal(capBrief({ type: 'reward', amount: 1, period: 'month', text: edge }), edge);
  // （回饋上限的單位從完整說明讀；這一筆的說明裡沒有那個數字，讀不出單位，就寫明「單位見條件」，不留一個光禿禿的數字）
  assert.equal(capBrief({ type: 'reward', amount: 1, period: 'month', text: edge + '字' }), '每月回饋上限 1（單位見條件）');
  // 太長：回饋上限（加碼的寫明是加碼）、適用消費上限（數字是換算的，加「約」）、未載明、沒有固定上限
  assert.equal(capBrief({ type: 'reward', scope: 'bonus', amount: 1000, period: 'statement', text: LONG_BONUS }), '每期帳單加碼回饋上限 1,000 元');
  assert.equal(capBrief({ type: 'reward', scope: 'total', amount: 2000, period: 'statement', text: LONG_BONUS }), '每期帳單回饋上限 2,000（單位見條件）', '說明裡沒有 2,000 這個數字：不猜單位');
  assert.equal(capBrief({ type: 'reward', scope: 'bonus', amount: 888, period: 'statement', text: LONG_SPEND }), '每期帳單加碼回饋上限 888 點', '單位是點的不可以寫成元');
  assert.equal(capBrief({ type: 'spend', amount: 29600, period: 'statement', text: LONG_SPEND }), '每期帳單適用消費上限約 NT$29,600');
  assert.equal(capBrief({ type: 'unknown', amount: null, period: null, text: '官方使用分享頁載明天天 2% 的部分每月上限 200 元；週一加碼 2% 官方未載明上限' }), '上限：官方未載明');
  assert.equal(capBrief({ type: 'none', amount: null, period: null, text: '沒有固定的點數上限；每月指定消費累計金額以「當日信用額度＋50 萬元」為限，超過部分只有 0.3%' }), '無固定回饋上限');
  // 數字不對的資料不會印出 NaN 或 undefined
  for (const amount of [null, undefined, NaN, 0, -5, '300']) assert.equal(capBrief({ type: 'reward', amount, period: 'month', text: LONG_BONUS }), '上限：官方未載明');
  // 任何輸入都不超過上限太多（週期 4 字＋種類 8 字＋數字；回饋上限另外加單位，最長的是 7 個字的「（單位見條件）」）
  assert.ok([...capBrief({ type: 'spend', amount: 10000000, period: 'statement', text: LONG_SPEND })].length <= 26);
  assert.ok([...capBrief({ type: 'reward', scope: 'bonus', amount: 10000000, period: 'statement', text: LONG_BONUS })].length <= 26 + 7);
});

// 查核發現（J-7）：收合列的回饋上限只有數字沒有單位，和旁邊的「適用消費上限約 NT$29,600」混在一起，看不出是元還是點
test('capUnit：回饋上限的單位從完整說明裡那個數字後面讀出來；讀不出來不猜', () => {
  const u = (amount, text) => capUnit({ type: 'reward', amount, period: 'month', text });
  assert.equal(u(1000, LONG_BONUS), '元');
  assert.equal(u(888, LONG_SPEND), '點');
  assert.equal(u(500, '每月上限 500 P 幣（此為官方公告的上限）'), 'P 幣');
  assert.equal(u(300, '每月上限 300 mo 幣（含加碼）'), 'mo 幣');
  assert.equal(u(200, '每月回饋上限 200 元街口幣；超過不回饋'), '元街口幣', '「元街口幣」不可以只讀成「元」');
  assert.equal(u(1000, '每月上限1,000元'), '元', '數字和單位之間沒有空白也讀得到');
  assert.equal(u(1000, '每月上限 1000 點'), '點', '沒有千分位的寫法也讀得到');
  // 數字要完整比對：不可以把更長的數字的一部分當成那個數字
  assert.equal(u(100, '每月上限 1,100 元，另有 100 點'), '點');
  assert.equal(u(100, '上限 2100 元'), '');
  assert.equal(u(100, '上限 100.5 元'), '');
  assert.equal(u(100, '上限 100,000 元'), '');
  // 後面接的不是認得的單位、說明裡沒有那個數字、資料不完整：都回空字串
  assert.equal(u(100, '上限 100 次'), '');
  assert.equal(u(800, '加碼 1.5% 每帳單週期上限 300 點＋新戶再加碼 6% 上限 500 點'), '');
  for (const cap of [null, undefined, {}, { type: 'reward', amount: 100 }, { type: 'reward', amount: NaN, text: '上限 100 元' }, { type: 'reward', amount: 0, text: '上限 0 元' }, { type: 'reward', amount: '100', text: '上限 100 元' }]) assert.equal(capUnit(cap), '');
});

test('真實資料：每一筆回饋上限放進收合列的短句，都帶單位或寫明「單位見條件」，沒有光禿禿的數字', () => {
  const docs = ['cards', 'payments', 'accounts'].flatMap((n) => JSON.parse(readFileSync(new URL(`../data/site/${n}.json`, import.meta.url), 'utf8')));
  const caps = [];
  const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (o.cap && o.cap.type === 'reward') caps.push(o.cap); Object.values(o).forEach(walk); } };
  walk(docs);
  // 合併時會剔除過期的優惠，筆數會隨日期變少（年度換期當天會少一截），所以只確認有讀到，不寫死筆數
  assert.ok(caps.length > 0, '沒有讀到任何回饋上限');
  let withUnit = 0;
  for (const cap of caps) {
    const brief = capBrief(cap);
    if (brief === cap.text) continue; // 說明夠短：照用原文
    assert.match(brief, /回饋上限 [\d,]+(?: (?:元街口幣|元街口券|P 幣|mo 幣|N 點|全點|元|點)|（單位見條件）)$/, brief);
    if (!brief.endsWith('（單位見條件）')) withUnit++;
  }
  // 讀不出單位的只能是少數（目前 1 筆：說明裡沒有寫出合計的數字）
  assert.ok(withUnit >= caps.filter((c) => capBrief(c) !== c.text).length - 3, `讀得出單位的 ${withUnit} 筆`);
});

test('payOnly 的通路：排行上方的說明由通路資料帶入；只看自己的卡而列不出來時說明原因', () => {
  const target = { id: 'club', name: '會員賣場', payOnly: true, payNote: '只收現金與<聯名卡>', paySource: { url: 'https://example.com/pay' }, chain: ['club'] };
  assert.equal(payNoteLine(target), '<p class="pay-note">只收現金與&lt;聯名卡&gt;，所以這裡只列指名這個通路的回饋。 <a href="https://example.com/pay" target="_blank" rel="noopener nofollow">官方說明 ↗</a></p>');
  assert.equal(payNoteLine({ id: 'x', name: 'x', chain: ['x'] }), '');
  assert.ok(!payNoteLine({ ...target, paySource: { url: 'javascript:alert(1)' } }).includes('<a '));
  const ctx = { kind: 'card', target, ownedOnly: true, ownGone: [] };
  assert.match(resultsList([], ctx), /你勾選的卡裡，沒有查到指名這個通路的現行回饋。這裡只收指定的付款方式/);
  assert.match(placeSummary([], ctx), /只收現金與&lt;聯名卡&gt;；你勾選的卡裡沒有查到指名這個通路的現行回饋/);
  assert.match(resultsList([], { ...ctx, target: { id: 'x', chain: ['x'] } }), /目前沒有查到適用此通路的現行回饋資料/);
});

test('placeSummary：兩列時比對層級跟著各自那一列；每一列都只命中一般消費才加 only-general；長的上限說明不帶進摘要', () => {
  const target = idx.get('momo');
  const ctx = ctxFor(target);
  const opts = { today: T, amount: 1000 };
  const condGeneral = (id) => card(id, [R({ rate: 5, audience: 'condition', cap: { type: 'reward', scope: 'bonus', amount: 1000, period: 'statement', text: LONG_BONUS } })]);
  // 一、不需條件的那一列指名此通路，達成條件後的那一列是一般消費回饋（好市多聯名卡對上高回饋的一般消費卡就是這種）
  const mixed = placeSummary(rank([card('x', [R({ channels: ['momo'], rate: 2 })]), condGeneral('y')], target, opts), ctx);
  assert.equal(mixed, '<p class="n-sum"><span class="answer-row"><span class="answer-k">不需資格或登錄，估算最高</span><strong>測試銀行 x 卡</strong> 2% <span class="n-level">指名此通路</span></span>'
    + '<span class="answer-row"><span class="answer-k alt">達成條件後最高</span><strong>測試銀行 y 卡</strong> 5%，每期帳單加碼回饋上限 1,000 元 <span class="chip">需達成條件</span> <span class="n-level">一般消費回饋</span></span></p>');
  assert.ok(!mixed.includes('only-general'), '第一列是指名此通路的回饋，整段不可以標成只有一般消費');
  assert.equal(count(mixed, /class="n-level"/g), 2, '兩列各有自己的層級標籤');
  // 二、反過來：不需條件的是一般消費，達成條件後的是指名此通路
  const flipped = placeSummary(rank([card('g', [R({ rate: 1.2 })]), card('n', [R({ channels: ['momo'], rate: 7, needRegistration: true, cap: { type: 'spend', amount: 29600, period: 'statement', text: LONG_SPEND } })])], target, opts), ctx);
  assert.equal(flipped, '<p class="n-sum"><span class="answer-row"><span class="answer-k">不需資格或登錄，估算最高</span><strong>測試銀行 g 卡</strong> 1.2% <span class="n-level">一般消費回饋</span></span>'
    + '<span class="answer-row"><span class="answer-k alt">登錄後最高</span><strong>測試銀行 n 卡</strong> 7%，每期帳單適用消費上限約 NT$29,600 <span class="chip warn">需登錄</span> <span class="n-level">指名此通路</span></span></p>');
  // 三、兩列都只命中一般消費：才加 only-general
  const both = placeSummary(rank([card('g', [R({ rate: 1.2 })]), condGeneral('y')], target, opts), ctx);
  assert.match(both, /^<p class="n-sum only-general"><span class="answer-row">/);
  assert.deepEqual([...both.matchAll(/<span class="n-level">([^<]*)<\/span>/g)].map((m) => m[1]), ['一般消費回饋', '一般消費回饋']);
  // 四、不需條件的最高回饋是某張卡的「其他方案」（不是排行上的第一筆）：層級照那個方案自己命中的
  const alt = placeSummary(rank([card('z', [R({ id: 'r1', rate: 6, audience: 'condition' }), R({ id: 'r2', channels: ['cat-online'], rate: 2 })])], target, opts), ctx);
  assert.deepEqual([...alt.matchAll(/<span class="n-level">([^<]*)<\/span>/g)].map((m) => m[1]), ['網購類別適用', '一般消費回饋']);
  assert.ok(!alt.includes('only-general'));
  // 五、只有一列、而且有門檻（沒有不需條件的回饋）：標籤寫明門檻，層級照舊接在後面
  const only = placeSummary(rank([condGeneral('y')], target, opts), ctx);
  assert.equal(only, '<p class="n-sum only-general"><span class="answer-k alt">估算最高（需達成條件）</span><strong>測試銀行 y 卡</strong> 5%，每期帳單加碼回饋上限 1,000 元 <span class="n-level">一般消費回饋</span></p>');
  // 長的上限說明不會整段帶進摘要；摘要仍然不含金額估算
  for (const out of [mixed, flipped, both, alt, only]) {
    assert.ok(!out.includes('國內外合併') && !out.includes('三類共用'), out);
    assert.ok(!/約回饋|已達上限|消費 NT\$|href=/.test(out), out);
    assert.ok([...plain(out)].length <= 100, `摘要 ${[...plain(out)].length} 字：${plain(out)}`);
  }
  // 展開後的結果卡照舊顯示完整的上限說明
  assert.ok(resultsList(rank([condGeneral('y')], target, opts), ctx).includes(LONG_BONUS));
});

test('申辦期限的標籤：截止前寫截止日，過了改寫成現在申辦不適用；沒有 applyUntil 的不標', () => {
  const r = R({ audience: 'new', applyUntil: '2026-12-31', validUntil: '2027-03-31' });
  const row = (today, x = r) => rewardRow(x, { today, channelName });
  assert.match(row('2026-12-31'), /<span class="chip apply" data-apply-until="2026-12-31">申辦截止 2026\/12\/31<\/span>/);
  assert.match(row('2027-01-01'), /<span class="chip apply warn" data-apply-until="2026-12-31">限 2026\/12\/31 前申辦者，現在申辦不適用<\/span>/);
  assert.ok(!row('2027-01-01', R({})).includes('data-apply-until'));
  const target = idx.get('momo');
  assert.match(resultsList(rank([card('a', [r])], target, { today: T, includeNew: true }), ctxFor(target)), /申辦截止 2026\/12\/31/);
});
