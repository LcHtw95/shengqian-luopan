// 店家活動的期間解析：規格附錄 B 的 53 個案例（驗收條件 P01），加上幾個補強的反例。
// 不連網路、不讀任何設定檔。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePeriod, resolvePeriod, parseListedDates, NO_YEAR } from '../scripts/promo-dates.mjs';

const X = 'X'; // 無法判定
// 預期結果的寫法：[from, until] 或 [from, until, { month, inferred, rolled }]；null 表示沒有那一端
const want = (from, until, o = {}) => ({ from, until, precision: o.month ? 'month' : 'day', yearInferred: !!o.inferred, rolled: !!o.rolled });
const check = (got, expected, label) => {
  if (expected === X) {
    assert.equal(typeof got.ambiguous, 'string', `${label} 應該無法判定，卻得到 ${JSON.stringify(got)}`);
    assert.ok(got.ambiguous.length > 0, `${label} 的理由不可以是空的`);
    assert.equal(got.from, undefined, `${label} 無法判定時不應該帶日期`);
  } else {
    assert.deepEqual(got, expected, label);
  }
};

// 一、parsePeriod：第一版的 19 例。[官方字串, 參考年, 預期]
const A = [
  ['2026/12/2(三) -12/28(一)', null, want('2026-12-02', '2026-12-28')],
  ['2026/12/24-12/26 限時3天', null, want('2026-12-24', '2026-12-26')],
  ['2026/12/26(六)-12/27(日)', null, want('2026-12-26', '2026-12-27')],
  ['12/09▼01/05', 2026, want('2026-12-09', '2027-01-05', { inferred: true, rolled: true })],
  ['12/25-12/27', 2026, want('2026-12-25', '2026-12-27', { inferred: true })],
  ['115/12/23~116/2/2', null, want('2026-12-23', '2027-02-02')],
  ['2026.12~2027.02', null, want('2026-12-01', '2027-02-28', { month: true })],
  ['2026/12/01 - 2027/01/05', null, want('2026-12-01', '2027-01-05')],
  ['2026.12.23~12.27', null, want('2026-12-23', '2026-12-27')],
  ['2023年1月1日起，每日19:00過後', null, want('2023-01-01', null)],
  ['2025/02/12起', null, want('2025-02-12', null)],
  ['即日起至8/9(日)', 2026, want(null, '2026-08-09', { inferred: true })],
  ['活動期間｜08.26－09.25', 2026, want('2026-08-26', '2026-09-25', { inferred: true })],
  ['2026/12/19-12/27（88 折只限 12/19–12/20、12/25–12/27）', null, X],
  ['即日起至12/25 或 12/31', 2026, X],
  ['12/25-12/27', null, X],
  ['2026/12/15、12/22、12/29每週二', null, X],
  ['2026/11/31-12/05', null, X],
  ['即日起～售完為止', null, X],
];

// 二、parsePeriod：第二版新增的 15 例（單日、時刻、新的分隔寫法、反例）。[官方字串, 預期]
const B = [
  ['2026/12/24 (四)', want('2026-12-24', '2026-12-24')],
  ['2026/12/24(四) 11:00-20:00', want('2026-12-24', '2026-12-24')],
  ['2026 年 10 月 28 日~2027 年 2 月 28 日', want('2026-10-28', '2027-02-28')],
  ['2026 10.1(四)～12.31(四)', want('2026-10-01', '2026-12-31')],
  ['115.12.23▸116.2.9', want('2026-12-23', '2027-02-09')],
  ['2026/11/11 10:00–2027/01/05', want('2026-11-11', '2027-01-05')],
  ['2026/07/01(三)-12/31(四)', want('2026-07-01', '2026-12-31')],
  ['2026/07/01(三)-12/31(四) 每週一、二', want('2026-07-01', '2026-12-31')],
  ['2026.12.1~2027.1.3', want('2026-12-01', '2027-01-03')],
  ['2026/10/1–12/31每週二', want('2026-10-01', '2026-12-31')],
  ['2026/12/31-12/30', want('2026-12-31', '2027-12-30', { rolled: true })],
  ['2026/12/28-2026/12/02', X],
  ['2026/10/30~2027/02/25(換購至2027/03/04)', X],
  ['2026/11/4-12/25，兌換至2026/12/30(三)', X],
  ['2026/12/24、12/26', X],
];

// 三、resolvePeriod：官方沒寫年份，三個候選年（14 例）。[官方字串, 第一次看到, 預期]
const C = [
  ['12/25-12/27', '2026-12-24', want('2026-12-25', '2026-12-27', { inferred: true })],
  ['1/2-1/5', '2026-12-30', want('2027-01-02', '2027-01-05', { inferred: true })],
  ['1/1-1/3', '2026-12-31', want('2027-01-01', '2027-01-03', { inferred: true })],
  ['1/5-1/12', '2026-12-30', want('2027-01-05', '2027-01-12', { inferred: true })],
  ['12/09▼01/05', '2026-12-24', want('2026-12-09', '2027-01-05', { inferred: true, rolled: true })],
  ['12/09▼01/05', '2027-01-02', want('2026-12-09', '2027-01-05', { inferred: true, rolled: true })],
  ['即日起至1/5(二)', '2026-12-28', want(null, '2027-01-05', { inferred: true })],
  ['即日起至8/9(日)', '2026-07-20', want(null, '2026-08-09', { inferred: true })],
  ['12/19(六)▶12/27(日)', '2026-12-24', want('2026-12-19', '2026-12-27', { inferred: true })],
  ['11.20→12.24', '2026-12-01', want('2026-11-20', '2026-12-24', { inferred: true })],
  ['12/24', '2026-12-24', want('2026-12-24', '2026-12-24', { inferred: true })],
  ['活動期間｜08.26－09.25', '2026-08-20', want('2026-08-26', '2026-09-25', { inferred: true })],
  ['3/1-3/31', '2026-12-24', X],
  ['即日起至6/30', '2026-12-24', X],
];

// 四、parseListedDates：指定日期清單（5 例）。[官方字串, 第一次看到, 預期]
const D = [
  ['2026/12/15、12/22、12/29', undefined, ['2026-12-15', '2026-12-22', '2026-12-29']],
  ['12/29、1/5', '2026-12-24', ['2026-12-29', '2027-01-05']],
  ['1/5、1/12', '2026-12-30', ['2027-01-05', '2027-01-12']],
  ['2026/12/15、12/32', undefined, null],
  ['12/29、1/5', undefined, null],
];

test('附錄 B 的案例數是 53', () => {
  assert.deepEqual([A.length, B.length, C.length, D.length], [19, 15, 14, 5]);
  assert.equal(A.length + B.length + C.length + D.length, 53);
});

test('附錄 B 一：parsePeriod 第一版的 19 例', async (t) => {
  for (const [text, refYear, expected] of A) {
    await t.test(`${text}${refYear ? `（參考年 ${refYear}）` : ''}`, () => check(parsePeriod(text, refYear ? { refYear } : {}), expected, text));
  }
});

test('附錄 B 二：parsePeriod 第二版新增的 15 例（單日、時刻、新的分隔寫法、反例）', async (t) => {
  for (const [text, expected] of B) await t.test(text, () => check(parsePeriod(text), expected, text));
});

test('附錄 B 三：resolvePeriod 的 14 例（官方沒寫年份，三個候選年）', async (t) => {
  for (const [text, seen, expected] of C) await t.test(`${text}（第一次看到 ${seen}）`, () => check(resolvePeriod(text, seen), expected, text));
});

test('附錄 B 四：parseListedDates 的 5 例', async (t) => {
  for (const [text, seen, expected] of D) await t.test(`${text}${seen ? `（第一次看到 ${seen}）` : ''}`, () => assert.deepEqual(parseListedDates(text, seen), expected));
});

test('parsePeriod：每一種分隔符號都解析得出同一個期間', () => {
  for (const sep of ['-', '–', '—', '－', '~', '～', '▼', '▶', '▸', '►', '→', '➜', '至', '到']) {
    assert.deepEqual(parsePeriod(`2026/12/1${sep}12/5`), want('2026-12-01', '2026-12-05'), `分隔符號「${sep}」`);
  }
});

test('parsePeriod：沒有年份時的理由是 NO_YEAR，給了參考年就解析得出來', () => {
  assert.equal(parsePeriod('12/25-12/27').ambiguous, NO_YEAR);
  assert.equal(parsePeriod('即日起至1/5').ambiguous, NO_YEAR);
  assert.equal(parsePeriod('12/24').ambiguous, NO_YEAR);
  assert.deepEqual(parsePeriod('12/24', { refYear: 2026 }), want('2026-12-24', '2026-12-24', { inferred: true }));
  // 其他無法判定的情況不是 NO_YEAR（resolvePeriod 不會拿候選年去試）
  assert.notEqual(parsePeriod('2026/11/31-12/05').ambiguous, NO_YEAR);
  assert.notEqual(parsePeriod('即日起～售完為止').ambiguous, NO_YEAR);
});

test('parsePeriod：民國年與只有結束日帶年份的寫法', () => {
  assert.deepEqual(parsePeriod('115年12月23日至116年2月2日'), want('2026-12-23', '2027-02-02'));
  // 只有結束日寫了年份：起始日的月日比較大就是前一年
  assert.deepEqual(parsePeriod('12/20-2027/1/5'), want('2026-12-20', '2027-01-05'));
  assert.deepEqual(parsePeriod('1/2-2027/1/5'), want('2027-01-02', '2027-01-05'));
});

test('parsePeriod：寧可判定不了的反例', () => {
  // 結束日只寫了日：不可以當成單日活動
  check(parsePeriod('2026/12/24-26'), X, '2026/12/24-26');
  check(parsePeriod('2026/12/24(四)~26(六)'), X, '2026/12/24(四)~26(六)');
  // 閏年：2027 不是閏年
  check(parsePeriod('2027/2/1-2/29'), X, '2027/2/1-2/29');
  assert.deepEqual(parsePeriod('2028/2/1-2/29'), want('2028-02-01', '2028-02-29'));
  // 月份不存在
  check(parsePeriod('2026/13/1-13/5'), X, '2026/13/1-13/5');
  check(parsePeriod('2026.13~2027.02'), X, '2026.13~2027.02');
  // 金額被看成民國年（民國 199 年）：年份不合理
  check(parsePeriod('滿199 12/25-12/27'), X, '滿199 12/25-12/27');
  // 兩組不同的期間
  check(parsePeriod('2026/12/1-12/5、2026/12/8-12/10'), X, '兩組期間');
  // 同一組期間寫兩次不算衝突
  assert.deepEqual(parsePeriod('2026/12/1-12/5（2026/12/1-12/5）'), want('2026-12-01', '2026-12-05'));
  // 空字串、不是字串
  check(parsePeriod(''), X, '空字串');
  check(parsePeriod(null), X, 'null');
  check(parsePeriod(undefined), X, 'undefined');
});

test('parsePeriod：只寫到月份的精度是月，結束日是該月最後一天', () => {
  assert.deepEqual(parsePeriod('2028.01~2028.02'), want('2028-01-01', '2028-02-29', { month: true }));
  check(parsePeriod('2027.03~2027.01'), X, '月份倒過來');
});

test('resolvePeriod：字串自己有年份時不看第一次看到的日期', () => {
  assert.deepEqual(resolvePeriod('2026/12/2–12/28', '2030-01-01'), want('2026-12-02', '2026-12-28'));
  check(resolvePeriod('2026/11/31-12/05', '2026-12-24'), X, '日期不存在');
});

test('resolvePeriod：候選年的範圍限制（各邊界）', () => {
  // 起始日最晚是第一次看到的日期加 31 天
  assert.deepEqual(resolvePeriod('1/24-1/30', '2026-12-24'), want('2027-01-24', '2027-01-30', { inferred: true }));
  check(resolvePeriod('1/25-1/30', '2026-12-24'), X, '起始日在 32 天後');
  // 結束日不早於第一次看到的日期（等於也算）
  assert.deepEqual(resolvePeriod('12/20-12/24', '2026-12-24'), want('2026-12-20', '2026-12-24', { inferred: true }));
  check(resolvePeriod('12/20-12/23', '2026-12-24'), X, '已經結束');
  // 只有結束日：最晚是加 92 天
  assert.deepEqual(resolvePeriod('即日起至3/26', '2026-12-24'), want(null, '2027-03-26', { inferred: true }));
  check(resolvePeriod('即日起至3/27', '2026-12-24'), X, '結束日在 93 天後');
  // 沒有第一次看到的日期就推不出來
  check(resolvePeriod('12/25-12/27', undefined), X, '沒有參考日期');
  check(resolvePeriod('12/25-12/27', '不是日期'), X, '參考日期不合法');
});

test('resolvePeriod：只有起始日又沒寫年份時，推不出唯一年份就不算數', () => {
  // 去年與今年的 10/1 都不晚於第一次看到的日期：兩個候選
  check(resolvePeriod('10/1起', '2026-12-24'), X, '10/1起');
  // 只有去年的 12/30 符合，而且在 92 天內
  assert.deepEqual(resolvePeriod('12/30起', '2026-01-05'), want('2025-12-30', null, { inferred: true }));
  // 只有去年的符合，但已經是五個月前：沒有結束日可以對照，不算數
  check(resolvePeriod('12/30起', '2026-06-01'), X, '12/30起（五個月後才看到）');
});

test('parseListedDates：補強的案例', () => {
  // 沒有年份、跨年、三個候選年只有一個符合
  assert.deepEqual(parseListedDates('12/15、12/22、12/29', '2026-12-24'), ['2026-12-15', '2026-12-22', '2026-12-29']);
  // 單一日期
  assert.deepEqual(parseListedDates('2026/12/24', undefined), ['2026-12-24']);
  // 帶星期
  assert.deepEqual(parseListedDates('2026/12/15(二)、12/22(二)', undefined), ['2026-12-15', '2026-12-22']);
  // 中間換了年份
  assert.deepEqual(parseListedDates('2026/12/29、2027/1/5', undefined), ['2026-12-29', '2027-01-05']);
  // 日期沒有遞增
  assert.equal(parseListedDates('2026/12/22、12/22', undefined), null);
  assert.equal(parseListedDates('2026/12/22、2026/12/15', undefined), null);
  // 兩個日期之間是起訖分隔符號：那是期間，不是清單
  assert.equal(parseListedDates('2026/12/15-12/22', undefined), null);
  assert.equal(parseListedDates('2026/12/19(六)～12/20(日)、12/25', undefined), null);
  // 全部已經過去，或都還太遠
  assert.equal(parseListedDates('3/1、3/8', '2026-12-24'), null);
  // 沒有日期
  assert.equal(parseListedDates('每週二', '2026-12-24'), null);
  assert.equal(parseListedDates('', '2026-12-24'), null);
  assert.equal(parseListedDates(null, '2026-12-24'), null);
});

test('三個函式都是純函式：同樣的輸入得到同樣的結果，不受目前時間影響', () => {
  const realNow = Date.now;
  try {
    const a = [parsePeriod('12/25-12/27', { refYear: 2026 }), resolvePeriod('12/25-12/27', '2026-12-24'), parseListedDates('12/29、1/5', '2026-12-24')];
    Date.now = () => Date.parse('2031-07-01T00:00:00Z');
    const b = [parsePeriod('12/25-12/27', { refYear: 2026 }), resolvePeriod('12/25-12/27', '2026-12-24'), parseListedDates('12/29、1/5', '2026-12-24')];
    assert.deepEqual(a, b);
  } finally { Date.now = realNow; }
});

test('ISO 日期（全聯頁面的寫法）：年月日都寫齊才認，波浪號與連字號都可以；缺一塊、順序相反、不存在的日期照樣不明確', () => {
  const day = (t) => { const r = parsePeriod(t); return r.ambiguous ? 'ambiguous' : [r.from, r.until]; };
  for (const t of ['2026-12-18 ~ 2026-12-30', '活動日期 2026-12-18 ~ 2026-12-30', '2026-12-18-2026-12-30', '2026-12-18～2026-12-30', '2026-12-18 - 2026-12-30']) assert.deepEqual(day(t), ['2026-12-18', '2026-12-30'], t);
  assert.deepEqual(day('2026-12-18'), ['2026-12-18', '2026-12-18']);
  for (const t of ['2026-12-18-30', '2026-12-18~12-30', '12-18 ~ 12-30', '2026-13-18 ~ 2026-13-30', '2026-12-30 ~ 2026-12-18', '2026-12', '編號 12026-12-18']) assert.equal(day(t), 'ambiguous', t);
});

test('ISO 日期不把編號看成日期：前面接英文字母或連字號、後面接「-數字」的都不認；指定日期清單不會默默漏掉只寫一半的', () => {
  for (const t of ['編號2026-12-18-001', '商品 4710-2020-12-31', '門市 A2026-12-18', '編號 2026-12-18-01-02']) {
    assert.ok(parsePeriod(t).ambiguous, t);
    assert.equal(parseListedDates(t, '2026-12-24'), null, t);
  }
  assert.deepEqual([parsePeriod('2026-12-18-2026-12-30').until, parsePeriod('活動日期2026-12-18').from], ['2026-12-30', '2026-12-18']);
  for (const t of ['2026-12-18~12-30', '2026-12-18、12-22', '2026-12-18 ~ 30', '2026/12/15、12/24-26']) assert.equal(parseListedDates(t, '2026-12-24'), null, t);
  assert.deepEqual(parseListedDates('2026-12-18、2026-12-22', '2026-12-24'), ['2026-12-18', '2026-12-22']);
  assert.deepEqual(parseListedDates('2026/12/15、12/22 滿199-299元', '2026-12-24'), ['2026-12-15', '2026-12-22'], '價格區間不是日期');
});
