// 合併腳本、資料驗證與優惠月數推測的測試。合併腳本在暫存目錄的資料副本上執行，不動到 repo 的 data/。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { durationFromText } from '../scripts/duration.mjs';
import { validateDoc, dataWarnings, wordingIssues } from '../scripts/validate-research.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = { url: 'https://example.com/a', title: '官方頁', type: 'official', method: 'page', verifiedAt: '2026-12-23', confidence: 'high', quote: '原文' };
const reward = (o) => ({ id: 'r1', title: '一般消費 1%', channels: ['cat-general'], rate: 1, baseRate: null, cap: { type: 'none' }, minSpend: null, requirements: [], needRegistration: false, paymentNote: null, exclusions: null, audience: 'all', validFrom: null, validUntil: null, source: src, ...o });
const card = (id, o = {}) => ({ id, issuer: '測試銀行', name: id, networks: [], annualFee: '免年費', summary: '測試', officialUrl: 'https://example.com/', notes: [], rewards: [reward({ id: `${id}-general` })], ...o });
const cardsDoc = (cards, o = {}) => ({ kind: 'cards', verified: true, cards, ...o });
const payment = (id, o = {}) => ({ id, name: id, operator: '測試', type: 'epay', summary: '測試', howItStacks: '可疊加', officialUrl: 'https://example.com/', rewards: [], notes: [], ...o });
const tier = (o) => ({ rate: 1, from: 0, upTo: null, audience: 'all', condition: null, validFrom: null, validUntil: null, source: src, ...o });
const account = (id, tiers) => ({ id, bank: '測試銀行', name: id, summary: '測試', officialUrl: 'https://example.com/', tiers });

/** 建立只有 scripts/ 與指定 catalog 的暫存專案，執行合併腳本。 */
function runMerge(catalog, { research = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-merge-'));
  cpSync(join(root, 'scripts'), join(dir, 'scripts'), { recursive: true });
  // 合併腳本會匯入店家活動的日期函式（和瀏覽器端共用的那一份）
  mkdirSync(join(dir, 'src/assets'), { recursive: true });
  cpSync(join(root, 'src/assets/promo-core.js'), join(dir, 'src/assets/promo-core.js'));
  mkdirSync(join(dir, 'data/catalog'), { recursive: true });
  if (research) mkdirSync(join(dir, 'data/research'));
  cpSync(join(root, 'data/channels.json'), join(dir, 'data/channels.json'));
  for (const [name, doc] of Object.entries(catalog)) writeFileSync(join(dir, 'data/catalog', `${name}.json`), JSON.stringify(doc));
  const res = spawnSync(process.execPath, [join(dir, 'scripts/merge-research.mjs')], { encoding: 'utf8', env: { ...process.env, BUILD_DATE: '2026-12-24' } });
  const read = (n) => JSON.parse(readFileSync(join(dir, 'data/site', n), 'utf8'));
  return { res, read, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('合併：有 data/catalog 時不需要 data/research', () => {
  const m = runMerge({ 'cards-a': cardsDoc([card('card-a')]) });
  try {
    assert.equal(m.res.status, 0, m.res.stderr);
    assert.deepEqual(m.read('cards.json').map((c) => c.id), ['card-a']);
  } finally { m.cleanup(); }
});

test('合併：完全沒有資料檔時以錯誤結束，不產生空網站', () => {
  const m = runMerge({});
  try {
    assert.equal(m.res.status, 1);
    assert.match(m.res.stderr, /找不到任何資料檔/);
  } finally { m.cleanup(); }
});

test('合併：重複 id 以已查核的檔案為準，各類重複都寫進報告，輸出順序維持檔名字母序', () => {
  const m = runMerge({
    // 檔名在前但未查核
    'cards-a': cardsDoc([card('dup-card', { summary: '未查核版' }), card('only-a')], { verified: false }),
    'cards-b': cardsDoc([card('dup-card', { summary: '已查核版' }), card('only-b')]),
    'payments-a': { kind: 'payments', verified: true, payments: [payment('dup-pay', { name: '第一筆' })] },
    'payments-b': { kind: 'payments', verified: true, payments: [payment('dup-pay', { name: '第二筆' })] },
  });
  try {
    assert.equal(m.res.status, 0, m.res.stderr);
    const cards = m.read('cards.json');
    assert.deepEqual(cards.map((c) => c.id), ['only-a', 'dup-card', 'only-b']);
    const kept = cards.find((c) => c.id === 'dup-card');
    assert.equal(kept.summary, '已查核版'); assert.equal(kept.sourceKey, 'cards-b');
    assert.equal(kept.rewards[0].source.confidence, 'high');
    assert.equal(kept.rewards[0].source.unverified, undefined);
    // 未查核檔案的其他紀錄照樣降一級信心
    assert.equal(cards.find((c) => c.id === 'only-a').rewards[0].source.confidence, 'medium');
    // 同為已查核時取檔名在前者
    assert.equal(m.read('payments.json')[0].name, '第一筆');
    const report = m.read('merge-report.json');
    assert.deepEqual(report.sources.map((s) => s.key), ['cards-a', 'cards-b', 'payments-a', 'payments-b']);
    const dups = report.dropped.filter((d) => d.includes('：重複'));
    assert.equal(dups.length, 2);
    assert.ok(dups.some((d) => d.startsWith('card dup-card') && d.includes('cards-a.json')));
    assert.ok(dups.some((d) => d.startsWith('payment dup-pay') && d.includes('payments-b.json')));
    assert.match(m.res.stderr, /2 筆重複的 id 未採用/);
  } finally { m.cleanup(); }
});

test('合併：優惠月數以明填為準；沒填才由條件文字推得並列入報告', () => {
  const m = runMerge({ accounts: { kind: 'accounts', verified: true, accounts: [account('acct', [
    tier({ rate: 5, audience: 'new', condition: '優惠只有開戶完成日起 3 個月', durationMonths: 1 }),
    tier({ rate: 4, audience: 'new', condition: '新戶享 6 個月優利', durationMonths: null }),
    // 條件文字沒有寫出月數（寫了就必須明填，見下一個測試）：這時才由文字推得
    tier({ rate: 3, audience: 'new', condition: '新戶自開戶核准次日起至次月底適用' }),
    tier({ rate: 1, condition: '活儲牌告利率' }),
  ])] } });
  try {
    assert.equal(m.res.status, 0, m.res.stderr);
    assert.deepEqual(m.read('accounts.json')[0].tiers.map((t) => t.durationMonths ?? null), [1, null, 2, null]);
    const inferred = m.read('merge-report.json').inferredDurations;
    assert.equal(inferred.length, 1);
    assert.deepEqual({ account: inferred[0].account, rate: inferred[0].rate, months: inferred[0].months }, { account: 'acct', rate: 3, months: 2 });
    assert.match(m.res.stderr, /優惠月數是由條件文字推得/);
  } finally { m.cleanup(); }
});

test('帳戶級距的 group：格式不對擋下，合併時原樣帶進 data/site', () => {
  const doc = (...t) => ({ kind: 'accounts', verified: true, accounts: [account('a', t.map((x) => tier(x)))] });
  for (const group of ['', ' 新戶', 1, '一二三四五六七八九十一二三']) assert.match(validateDoc(doc({ group })).join(), /tiers\[0\]\.group/, String(group));
  assert.deepEqual(validateDoc(doc({ group: '新戶' }, { group: null }, {})), []);
  const m = runMerge({ accounts: doc({ group: '新戶' }, { group: '舊戶' }, {}) });
  try { assert.deepEqual(m.read('accounts.json')[0].tiers.map((t) => t.group), ['新戶', '舊戶', undefined]); } finally { m.cleanup(); }
});

test('驗證：條件文字提到月數或天數的級距必須明填 durationMonths，不靠程式猜', () => {
  const doc = (t) => ({ kind: 'accounts', accounts: [account('a', [tier(t)])] });
  for (const condition of ['限新戶；開戶前 6 個月未持有任何本行帳戶者適用，優惠至 2027-06-30', '新戶自開戶日起 6 個月內，10 萬元以內享 4% 優惠利率', '優惠自開戶成功日起算 180 天', '開戶後前三個月享優利']) {
    for (const audience of ['new', 'condition', 'all']) {
      const errs = validateDoc(doc({ audience, condition }));
      assert.equal(errs.length, 1, condition);
      assert.match(errs[0], /tiers\[0\]\.durationMonths: condition 提到月數或天數時必須明填/);
    }
    assert.deepEqual(validateDoc(doc({ audience: 'new', condition, durationMonths: null })), []);
    assert.deepEqual(validateDoc(doc({ audience: 'new', condition, durationMonths: 6 })), []);
    // 首次建站留下的舊紀錄不套用這條
    assert.deepEqual(validateDoc(doc({ audience: 'new', condition }), '', { legacy: true }), []);
  }
  assert.deepEqual(validateDoc(doc({ audience: 'new', condition: '限新戶，活動期間內適用' })), []);
  // 合併時也擋：沒填的檔案不採用，不會靜默推出一個月數（或推不出來而照到期日算滿）
  const m = runMerge({
    'accounts-a': { kind: 'accounts', verified: true, accounts: [account('ok', [tier({})])] },
    'accounts-b': { kind: 'accounts', verified: true, accounts: [account('bad', [tier({ audience: 'new', condition: '新戶自開戶日起 6 個月內，10 萬元以內享 4% 優惠利率', validUntil: '2027-06-30' })])] },
  });
  try {
    assert.deepEqual(m.read('accounts.json').map((a) => a.id), ['ok']);
    const bad = m.read('merge-report.json').sources.find((x) => x.key === 'accounts-b');
    assert.match(bad.status, /schema 驗證失敗/);
    assert.match(bad.errors[0], /durationMonths/);
  } finally { m.cleanup(); }
});

test('驗證：條件寫了要另外申請或設定才有的回饋，不可標成不需資格（audience: all）', () => {
  const doc = (o) => cardsDoc([card('c', { rewards: [reward({ id: 'c-general', ...o })] })]);
  for (const q of ['須申請電子化帳單', '需申辦電子帳單（不含行動帳單，且須取消紙本帳單）；未申辦僅 0.5%', '國外消費須以永豐外幣帳戶自動扣繳外幣帳款', 'P 幣回饋需註冊 App 綁定本卡並申請帳單 e 化']) {
    const errs = validateDoc(doc({ requirements: [q] }));
    assert.equal(errs.length, 1, q);
    assert.match(errs[0], /c-general\)\.audience: requirements 寫了要另外申請或設定才有的門檻/);
    assert.deepEqual(validateDoc(doc({ requirements: [q], audience: 'condition' })), []);
    assert.deepEqual(validateDoc(doc({ requirements: [q], needRegistration: true })), [], '需登錄的回饋本來就不算不需資格');
    assert.deepEqual(validateDoc(doc({ requirements: [q] }), '', { legacy: true }), []);
  }
  // 否定句與一般說明不算門檻
  for (const q of ['不需申請電子帳單也有回饋', '免申辦、免登錄，刷卡即享', '卡片須綁定 LINE Pay 才能取得點數', '海外消費另有國外交易服務費']) {
    assert.deepEqual(validateDoc(doc({ requirements: [q] })), [], q);
  }
});

test('合併：剔除的過期紀錄留下到期日與適用通路（建置用來算各頁最後變動的日期）', () => {
  const m = runMerge({
    'cards-a': cardsDoc([card('card-a', { rewards: [reward({ id: 'a-general' }), reward({ id: 'a-old', channels: ['pxmart'], excludeChannels: ['costco'], validUntil: '2026-11-30' })] })]),
    accounts: { kind: 'accounts', verified: true, accounts: [account('acct', [tier({}), tier({ rate: 3, validUntil: '2026-10-31' })])] },
  });
  try {
    assert.equal(m.res.status, 0, m.res.stderr);
    const c = m.read('cards.json')[0];
    assert.deepEqual(c.rewards.map((r) => r.id), ['a-general']);
    // 信用卡另外留名稱、回饋率與適用對象，卡片頁用來列出「哪一筆已到期、新一期查核中」；帳戶等其他資料不變
    assert.deepEqual(c.expired, [{ validUntil: '2026-11-30', channels: ['pxmart'], excludeChannels: ['costco'], title: '一般消費 1%', rate: 1, audience: 'all' }]);
    assert.deepEqual(m.read('accounts.json')[0].expired, [{ validUntil: '2026-10-31' }]);
  } finally { m.cleanup(); }
});

test('durationFromText：只認優惠期間，不把完成期限或其他權益的月數當成優惠月數', () => {
  // 現行資料中的寫法
  assert.equal(durationFromText('自開戶成功的次一營業日起只給 1 個月，依帳戶日終餘額分級計息。'), 1);
  assert.equal(durationFromText('首次自他行單筆轉（匯）入 5 萬元以上到臺幣活儲帳戶，該帳戶自次一營業日起 6 個月適用（限一次）。'), 6);
  assert.equal(durationFromText('優惠自開戶成功日起算 180 天'), 6);
  assert.equal(durationFromText('成為社群圈圈主或圈友，享 6 個月、5 萬元額度的優惠利率'), 6);
  assert.equal(durationFromText('自開戶核准次日起至次月底適用', 'new'), 2);
  assert.equal(durationFromText('自開戶核准次日起至次月底適用', 'all'), null);
  // 原本會誤判的句子
  assert.equal(durationFromText('須自開戶日起 3 個月內完成薪轉設定，優惠利率適用至 2027-12-31'), null);
  assert.equal(durationFromText('薪轉戶享 12 個月跨行轉帳免手續費，活存利率不限期間'), null);
  assert.equal(durationFromText('限近 6 個月優惠存款平均餘額未達 10 萬者'), null);
  assert.equal(durationFromText('符合條件後次二個營業日起，至次二個月第一個營業日止適用。'), null);
  // 原本漏掉的寫法
  assert.equal(durationFromText('開戶後前三個月享優利'), 3);
  assert.equal(durationFromText('優惠利率期間為開戶後 6 個月'), 6);
  assert.equal(durationFromText('優惠期間 90 天'), 3);
  assert.equal(durationFromText('新戶享十二個月優惠利率'), 12);
  assert.equal(durationFromText(null), null);
  // 資格的回溯期、回饋金入帳時間、活動天數都不是優惠月數（單獨的「前」「後」「期間 N 天」不再當成線索）
  assert.equal(durationFromText('開戶前 6 個月未持有任何帳戶者適用', 'new'), null);
  assert.equal(durationFromText('限新戶；開戶前 6 個月未持有任何本行帳戶者適用，優惠至 2027-06-30', 'new'), null);
  assert.equal(durationFromText('完成任務後 2 個月入帳回饋金；活存 1.5% 不限期間', 'new'), null);
  assert.equal(durationFromText('活動期間 180 天，新戶享 3%', 'new'), null);
  assert.equal(durationFromText('申請前 3 個月無薪轉紀錄者', 'condition'), null);
  // 「自…起 N 個月內」沒有要完成的事，是優惠期間；有要完成的事就是期限
  assert.equal(durationFromText('自開戶日起 6 個月內，10 萬元以內享 3% 優惠利率', 'new'), 6);
  assert.equal(durationFromText('開戶次月起 3 個月內適用優惠利率 2%', 'new'), 3);
  assert.equal(durationFromText('自開戶日起 3 個月內存入 10 萬元者享 2%', 'new'), null);
  assert.equal(durationFromText('新戶前 3 個月享 5%', 'new'), 3);
});

test('驗證：回饋上限有基本回饋時必須填 scope，且值與回饋率要合理', () => {
  const errs = (cap, o = {}) => validateDoc(cardsDoc([card('c', { rewards: [reward({ id: 'c-general', rate: 3, baseRate: 1, cap, ...o })] })])).filter((e) => e.includes('cap.'));
  assert.equal(errs({ type: 'reward', amount: 100, period: 'month' }).length, 1);
  assert.match(errs({ type: 'reward', amount: 100, period: 'month' })[0], /cap\.scope/);
  assert.deepEqual(errs({ type: 'reward', scope: 'bonus', amount: 100, period: 'month' }), []);
  assert.deepEqual(errs({ type: 'reward', scope: 'total', amount: 100, period: 'statement' }), []);
  assert.deepEqual(errs({ type: 'reward', scope: 'bonus', amount: 45, period: 'transaction' }), []);
  assert.equal(errs({ type: 'reward', scope: 'partial', amount: 100, period: 'month' }).length, 1);
  assert.equal(errs({ type: 'spend', scope: 'bonus', amount: 100, period: 'month' }).length, 1);
  // bonus 需要 rate 大於 baseRate
  assert.equal(errs({ type: 'reward', scope: 'bonus', amount: 100, period: 'month' }, { rate: 1 }).length, 1);
  // 沒有基本回饋時兩種算法相同，可不填
  assert.deepEqual(errs({ type: 'reward', amount: 100, period: 'month' }, { baseRate: null }), []);
  // 首次建站的原始紀錄（legacy）不要求 scope
  const legacy = validateDoc(cardsDoc([card('c', { rewards: [reward({ id: 'c-general', rate: 3, baseRate: 1, cap: { type: 'reward', amount: 100, period: 'month' } })] })]), '', { legacy: true });
  assert.deepEqual(legacy, []);
});

test('驗證：顯示文字不可含內部整理用語或「線下」，source.note 不在此限', () => {
  const doc = cardsDoc([card('c', {
    notes: ['2027 年的條件尚待官方公告'],
    rewards: [reward({ id: 'c-general', paymentNote: '商家以線下一般交易請款不算', requirements: ['本筆只列出部分通路'], source: { ...src, note: '同上；搜尋摘要，待複核' } })],
  })]);
  const errs = validateDoc(doc);
  assert.equal(errs.length, 2);
  assert.ok(errs.some((e) => e.includes('paymentNote') && e.includes('線下')));
  assert.ok(errs.some((e) => e.includes('requirements[0]') && e.includes('本筆')));
  assert.deepEqual(wordingIssues({ id: 'x', condition: '同上新戶優利的第二級距' }).length, 1);
  assert.deepEqual(validateDoc({ kind: 'accounts', accounts: [account('a', [tier({ durationMonths: 0 })])] }).length, 1);
  assert.deepEqual(validateDoc({ kind: 'accounts', accounts: [account('a', [tier({ durationMonths: 6 }), tier({ durationMonths: null })])] }), []);
});

test('現行資料：data/catalog 每個檔案都通過驗證', async () => {
  const { readdirSync } = await import('node:fs');
  for (const f of readdirSync(join(root, 'data/catalog')).filter((x) => x.endsWith('.json'))) {
    assert.deepEqual(validateDoc(JSON.parse(readFileSync(join(root, 'data/catalog', f), 'utf8')), f), [], f);
  }
});

test('驗證：帳戶與支付工具的權益、說明可以寫成 { text, validUntil }，格式不對時擋下；合併後原樣保留', () => {
  const dated = { text: '跨行轉帳每月 5 次免手續費', validUntil: '2026-12-31' };
  const acct = (o) => ({ kind: 'accounts', verified: true, accounts: [{ ...account('a', [tier()]), ...o }] });
  const pay = (notes) => ({ kind: 'payments', verified: true, payments: [payment('p', { notes })] });
  const good = acct({ perks: { freeTransfers: dated, freeWithdrawals: null, other: ['純文字', { text: '沒有期限', validUntil: null }] }, notes: [dated, '純文字'] });
  assert.deepEqual(validateDoc(good), []);
  assert.deepEqual(validateDoc(pay(['純文字', dated])), []);
  for (const [bad, re] of [
    [{ validUntil: '2026-12-31' }, /\.text: 必填/],
    [{ text: '權益', validUntil: '2026/12/31' }, /\.validUntil: YYYY-MM-DD 或 null/],
    [{ text: '權益', validUntil: '2026-11-31' }, /\.validUntil: YYYY-MM-DD 或 null/],
    [{ text: '權益', until: '2026-12-31' }, /多了 until/],
    [5, /必須是文字，或 \{ text, validUntil \}/],
  ]) {
    for (const doc of [acct({ perks: { freeTransfers: bad } }), acct({ perks: { freeWithdrawals: bad } }), acct({ perks: { other: [bad] } }), acct({ notes: [bad] }), pay([bad])]) {
      const errs = validateDoc(doc);
      assert.equal(errs.length, 1, JSON.stringify(errs));
      assert.match(errs[0], re);
    }
  }
  assert.match(validateDoc(acct({ notes: '一句話' }))[0], /notes: 必須是陣列/);
  assert.match(validateDoc(acct({ perks: [] }))[0], /perks: 必須是物件/);
  // 卡片頁的注意事項還不支援有期限的寫法，要擋下來
  assert.deepEqual(validateDoc(cardsDoc([{ ...card('c'), notes: ['純文字'] }])), []);
  assert.match(validateDoc(cardsDoc([{ ...card('c'), notes: [dated] }]))[0], /notes: 必須是文字陣列/);
  // 有期限的文字一樣檢查用語
  assert.equal(validateDoc(acct({ notes: [{ text: '線下通路', validUntil: null }] })).length, 1);
  const m = runMerge({ accounts: good });
  try {
    assert.equal(m.res.status, 0, m.res.stderr);
    assert.deepEqual(m.read('accounts.json')[0].notes, [dated, '純文字']);
    assert.deepEqual(m.read('accounts.json')[0].perks.freeTransfers, dated);
  } finally { m.cleanup(); }
});

test('提醒：支付工具的回饋掛在 cat-general 而沒有收窄；通路沒有期限的欄位寫了百分比', () => {
  const pay = { kind: 'payments', payments: [payment('p', { rewards: [reward({ id: 'wide' }), reward({ id: 'narrow', channels: ['cat-convenience'] })] })] };
  const w = dataWarnings(pay);
  assert.equal(w.length, 1);
  assert.match(w[0], /rewards\(wide\)\.channels: 掛在 cat-general[\s\S]*只在收得到這個支付工具的商店成立/);
  assert.deepEqual(dataWarnings(pay, { overrides: { wide: { channels: ['cat-convenience'] } } }), [], '人工覆寫已收窄');
  assert.equal(dataWarnings(pay, { overrides: { wide: { excludeChannels: ['cat-tax'] } } }).length, 1, '只排除部分通路不算收窄');
  assert.equal(dataWarnings(pay, { overrides: { wide: { channels: ['cat-general'] } } }).length, 1);
  assert.deepEqual(dataWarnings(cardsDoc([card('c')])), [], '信用卡的一般消費回饋不在此限');
  assert.deepEqual(validateDoc(pay), [], '只是提醒，不算錯誤');

  const shop = (o) => ({ kind: 'merchants', merchants: [{ channelId: 'pxmart', program: '會員累點', ownPay: null, tips: [], stacking: ['步驟 1：出示會員條碼'], ...o }] });
  assert.deepEqual(dataWarnings(shop({})), []);
  assert.deepEqual(dataWarnings(shop({ tips: [{ text: '回饋 3%', validFrom: null, validUntil: '2026-12-31', source: src }] })), [], 'tips 有期限，不提醒');
  for (const [o, at] of [[{ program: '回饋 0.33%' }, 'program'], [{ ownPay: '自有支付回饋 3％' }, 'ownPay'], [{ stacking: ['步驟 1', '步驟 2：聯名卡 3 % 回饋'] }, 'stacking[1]']]) {
    const r = dataWarnings(shop(o));
    assert.equal(r.length, 1, at);
    assert.ok(r[0].startsWith(`merchants(pxmart).${at}: `) && r[0].includes('沒有期限'), r[0]);
    assert.deepEqual(validateDoc(shop(o)), []);
  }
});

test('提醒：命令列印出提醒，但結束碼仍是 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-warn-'));
  try {
    const file = join(dir, 'payments.json');
    writeFileSync(file, JSON.stringify({ kind: 'payments', payments: [payment('p', { rewards: [reward({ id: 'zz-wide' })] })] }));
    const r = spawnSync(process.execPath, [join(root, 'scripts/validate-research.mjs'), file], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /✓ /);
    assert.match(r.stderr, /提醒 1 項，不影響驗證結果[\s\S]*zz-wide/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('通路的付款限制：合併時帶進 newChannels 的 payOnly、payNote、paySource；缺說明或來源、值不對時驗證擋下', () => {
  const club = { id: 'club-gas', name: '會員加油站', category: 'cat-fuel', aliases: [], payOnly: true, payNote: '只收聯名卡與儲值卡', paySource: src };
  const doc = (o) => cardsDoc([card('card-a')], { newChannels: [{ ...club, ...o }] });
  const m = runMerge({ 'cards-a': doc({}) });
  try {
    assert.equal(m.res.status, 0, m.res.stderr);
    const c = m.read('channels.json').channels.find((x) => x.id === 'club-gas');
    assert.deepEqual([c.payOnly, c.payNote, c.paySource], [true, club.payNote, src]);
  } finally { m.cleanup(); }
  assert.deepEqual(validateDoc(doc({})), []);
  for (const [o, re] of [[{ payOnly: 'yes' }, /payOnly: 只能是 true/], [{ payNote: undefined }, /payNote: payOnly 的通路必填/], [{ payNote: '只收現金。' }, /payNote: 結尾不要加標點/],
    [{ paySource: undefined }, /paySource: source 必填/], [{ paySource: { ...src, url: 'http://example.com' } }, /paySource\.url/], [{ payOnly: undefined }, /payNote: 只有 payOnly/]]) {
    assert.match(validateDoc(doc(o)).join('\n'), re, JSON.stringify(o));
  }
});

test('驗證與合併：applyUntil 選填；格式錯誤、填 null 或晚於回饋到期日不接受；合併後原樣帶到 data/site', () => {
  const doc = (o) => cardsDoc([card('c', { rewards: [reward({ id: 'c-general', validUntil: '2027-03-31', ...o })] })]);
  assert.deepEqual(validateDoc(doc({})), []);
  assert.deepEqual(validateDoc(doc({ applyUntil: '2026-12-31' })), []);
  assert.deepEqual(validateDoc(doc({ applyUntil: '2027-03-31' })), []);
  for (const v of ['2026/12/31', '2026-02-30', null, '', '2027-04-01']) {
    const errs = validateDoc(doc({ applyUntil: v }));
    assert.equal(errs.length, 1, String(v));
    assert.match(errs[0], /c-general\)\.applyUntil/);
  }
  const m = runMerge({ cards: doc({ applyUntil: '2026-12-31' }) });
  try { assert.equal(m.read('cards.json')[0].rewards[0].applyUntil, '2026-12-31'); } finally { m.cleanup(); }
});
