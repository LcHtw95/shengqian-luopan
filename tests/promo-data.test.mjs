// 店家活動的資料驗證（V1 到 V24）、合併（B1 到 B11）與合併輸出的檢查。
// 一律用 tests/fixtures/promos/ 的固定資料與固定設定檔，不連網路，也不依賴 repo 根目錄 promos.config.json 的現況。
// 合併腳本在暫存目錄的專案副本上執行，不動到 repo 的 data/。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDoc, validatePromoSite, promoIdInfo, wordingIssues } from '../scripts/validate-research.mjs';
import { PROMO_CARD_UNSTATED } from '../scripts/promo-config.mjs';
import { promoStatus, nextDay } from '../src/assets/promo-core.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'tests/fixtures/promos');
const T = '2026-12-24';
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));
const fixConfig = () => json(join(FIX, 'promos.config.json'));
const fixState = () => json(join(FIX, 'promo-state.json'));
const fixFile = (ch) => json(join(FIX, `promos-${ch}.json`));
const BRAND_FILES = ['starbucks', 'cosmed', 'mos', 'pxmart'];
const channelOf = (id) => BRAND_FILES.find((ch) => id.startsWith(`${ch}-`));
/** 固定資料裡的一筆紀錄（複本）。 */
const rec = (id) => clone(fixFile(channelOf(id)).promos.find((p) => p.id === id));
const doc = (ch, promos) => ({ kind: 'promos', channelId: ch, promos });
/** 驗證一個品牌檔，設定一律注入固定設定檔。 */
const check = (ch, promos, cfg = fixConfig()) => validateDoc(doc(ch, promos), `data/catalog/promos-${ch}.json`, { promoConfig: cfg });
const hit = (errors, re) => errors.filter((e) => re.test(e));
const mustFail = (errors, re, label = '') => assert.ok(hit(errors, re).length >= 1, `${label} 應該有符合 ${re} 的錯誤，實際：${JSON.stringify(errors)}`);
const mustPass = (errors, label = '') => assert.deepEqual(errors, [], label);
/** 規格範例 2（星巴克鹹甜套餐）：頁面文字、期間寫明年份、沒有任何限制欄位，拿來當各種反例的底。 */
const good = (edit) => { const p = rec('starbucks-20261202-n5542'); if (edit) edit(p); return p; };
/** 改了期間或來源鍵之後，依 id 規則重組 id。 */
const reid = (p, ch = 'starbucks', tail = '') => { p.id = `${ch}-${p.ongoing ? 'ongoing' : (p.validFrom || p.firstSeenAt).replaceAll('-', '')}-${p.sourceKey}${tail}`; return p; };
const EXAMPLES = ['mos-20261201-id1091-hotdog', 'starbucks-20261202-n5542', 'cosmed-20261225-id3205', 'cosmed-20261215-id2999', 'starbucks-20260701-n5404-mon', 'mos-20261224-example'];

// ---------- 驗證 ----------

test('P02 規格的六個範例各自放進品牌檔，驗證都沒有錯誤；固定資料的四個品牌檔也都合格', () => {
  for (const id of EXAMPLES) mustPass(check(channelOf(id), [rec(id)]), id);
  for (const ch of BRAND_FILES) mustPass(validateDoc(fixFile(ch), join(FIX, `promos-${ch}.json`), { promoConfig: fixConfig() }), ch);
  mustPass(check('louisa', []), '空的品牌檔');
});

test('P03 期間核對：起訖日和官方期間字串解析的結果不一致就擋下；period.alt 取兩邊的交集', () => {
  const off = check('starbucks', [good((p) => { p.validUntil = '2026-12-29'; })]);
  mustFail(off, /period: validFrom、validUntil 和期間字串解析的結果不一致/, '結束日多一天');
  assert.equal(off.length, 1, JSON.stringify(off));

  const withAlt = (edit) => good((p) => {
    p.period.alt = { text: '2026/12/5–12/31', where: '活動圖' };
    p.validFrom = '2026-12-05';
    p.source.confidence = 'medium';
    p.source.note = '頁面文字寫 12/2 到 12/28，活動圖寫 12/5 到 12/31。';
    if (edit) edit(p);
    reid(p);
  });
  mustPass(check('starbucks', [withAlt()]), '起訖日等於交集');
  mustFail(check('starbucks', [withAlt((p) => { p.validFrom = '2026-12-02'; })]), /起訖日必須等於官方兩處期間的交集（2026-12-05 到 2026-12-28）/);
  mustFail(check('starbucks', [withAlt((p) => { p.period.alt.text = '2027/1/5–1/31'; })]), /沒有交集/);
  // V7：有 period.alt 的信心最高 medium；只有起始日的字串不能拿來取交集；basis 要和有沒有年份相符
  mustFail(check('starbucks', [withAlt((p) => { p.source.confidence = 'high'; })]), /period\.alt）時最高只能 medium/);
  mustFail(check('starbucks', [withAlt((p) => { p.period.alt.text = '2026/12/5 起'; })]), /必須有起有訖/);
  mustFail(check('starbucks', [withAlt((p) => { p.period.alt.text = '12/5–12/31'; })]), /沒有寫年份（請用 year-inferred）/);
  mustPass(check('starbucks', [withAlt((p) => { p.period.alt.text = '12/5–12/31'; p.period.basis = 'year-inferred'; })]), '一邊沒寫年份');
});

test('期間核對：各種 basis 的條文', () => {
  // year-inferred 只用在官方沒寫年份的字串；stated 的字串不能沒有年份
  mustFail(check('starbucks', [good((p) => { p.period.basis = 'year-inferred'; })]), /year-inferred，但期間字串有寫年份/);
  mustFail(check('starbucks', [good((p) => { p.period.text = '12/2–12/28'; })]), /沒有寫年份；period\.basis 請用 year-inferred/);
  mustPass(check('starbucks', [good((p) => { p.period.text = '12/2–12/28'; p.period.basis = 'year-inferred'; })]));
  // 只寫到月份
  const monthly = good((p) => { p.period = { text: '2026.12~2027.01', basis: 'month-only', alt: null }; p.validFrom = '2026-12-01'; p.validUntil = '2027-01-31'; p.source.confidence = 'medium'; });
  mustPass(check('starbucks', [reid(monthly)]), '只寫到月份');
  mustFail(check('starbucks', [reid({ ...clone(monthly), source: { ...monthly.source, confidence: 'high' } })]), /只寫到月份時最高只能 medium/);
  mustFail(check('starbucks', [reid({ ...clone(monthly), period: { ...monthly.period, basis: 'stated' } })]), /請用 month-only/);
  // 單日、只有結束日、沒有結束日
  mustPass(check('starbucks', [reid(good((p) => { p.period.text = '2026/12/24 (四)'; p.validFrom = '2026-12-24'; p.validUntil = '2026-12-24'; }))]), '單日');
  mustPass(check('starbucks', [reid(good((p) => { p.period.text = '即日起至 2026/12/28'; p.validFrom = null; }))]), '只有結束日');
  mustFail(check('starbucks', [reid(good((p) => { p.period.text = '即日起至 2026/12/28'; }))]), /和期間字串解析的結果不一致/);
  mustFail(check('starbucks', [good((p) => { p.ongoing = true; p.validUntil = null; p.id = 'starbucks-ongoing-n5542'; })]), /ongoing 是 true 若且唯若 period\.basis 是 ongoing/);
  mustFail(check('starbucks', [good((p) => { p.period.text = '2026/12/2 起'; })]), /期間字串沒有結束日/);
  // 指定日期清單
  const listed = rec('cosmed-20261215-id2999');
  mustFail(check('cosmed', [{ ...clone(listed), onDates: ['2026-12-15', '2026-12-22'] }]), /onDates 和期間字串解析的結果不一致/);
  mustFail(check('cosmed', [{ ...clone(listed), onDates: null }]), /listed-dates 時 onDates 必填/);
  // 解析不出來的字串：不能上架
  mustFail(check('starbucks', [good((p) => { p.period.text = '2026/12/2–12/28，兌換至 12/31'; })]), /解析不出唯一的期間/);
});

test('P04 V1：檔案層', () => {
  const p = good();
  mustFail(validateDoc(doc('starbucks', [p]), 'data/catalog/promos-mos.json', { promoConfig: fixConfig() }), /channelId: 必須等於檔名裡的通路 id（mos）/);
  mustFail(validateDoc(doc('starbucks', [p]), 'data/catalog/extra.json', { promoConfig: fixConfig() }), /檔名必須是 promos-<channelId>\.json/);
  mustFail(check('no-such-brand', []), /未知通路 id「no-such-brand」/);
  // 是站上的通路，但沒有列在設定檔裡
  mustFail(check('carrefour', []), /沒有列在 promos\.config\.json 裡/);
  mustFail(validateDoc({ kind: 'promos', channelId: 'starbucks' }, '', { promoConfig: fixConfig() }), /promos: 必須是陣列/);
  mustFail(validateDoc({ kind: 'promos', promos: [] }, '', { promoConfig: fixConfig() }), /channelId: 必填/);
  // 不使用 verified、polished、newChannels
  mustFail(validateDoc({ ...doc('starbucks', []), verified: false }, '', { promoConfig: fixConfig() }), /verified: 店家活動沒有「未查核先上架、信心降一級」這條路/);
  mustFail(validateDoc({ ...doc('starbucks', []), newChannels: [{ id: 'x-shop', name: '新通路', category: 'cat-general' }] }, '', { promoConfig: fixConfig() }), /newChannels: promos 檔只有/);
  // 單檔 41 筆
  const many = Array.from({ length: 41 }, (_, i) => reid(good((q) => { q.sourceKey = `n${6000 + i}`; })));
  const over = check('starbucks', many);
  mustFail(over, /最多 40 筆/);
  assert.equal(over.length, 1, JSON.stringify(over));
  mustPass(check('starbucks', many.slice(0, 40)));
  // 其他種類的錯誤訊息列出 promos
  mustFail(validateDoc({ kind: 'nothing' }), /cards\|accounts\|payments\|merchants\|invest\|promos/);
});

test('P04 V2：欄位的型別、必填、列舉與字數', () => {
  const cases = [
    [(p) => { delete p.howLimit; }, /howLimit: 必填（鍵一定要在/],
    [(p) => { p.extra = 1; }, /extra: 不是活動紀錄的欄位/],
    [(p) => { p.title = '字'.repeat(31); }, /title: 必填，30 字以內/],
    [(p) => { p.title = ''; }, /title: 必填/],
    [(p) => { p.summary = '字'.repeat(81); }, /summary: 必填，80 字以內/],
    [(p) => { p.summary = '第一行\n第二行'; }, /summary: 必填/],
    [(p) => { p.mechanic = 'points'; }, /mechanic: bogo\|/],
    [(p) => { p.items = Array.from({ length: 7 }, (_, i) => `品項${i}`); }, /items: 必須是陣列，最多 6 項/],
    [(p) => { p.items = ['字'.repeat(31)]; }, /items\[0\]: 30 字以內/],
    [(p) => { p.conditions = ['字'.repeat(61)]; }, /conditions\[0\]: 60 字以內/],
    [(p) => { p.conditions = Array.from({ length: 7 }, (_, i) => `條件${i}`); }, /conditions: 必須是陣列，最多 6 項/],
    [(p) => { p.validFrom = '2026/12/02'; }, /validFrom: YYYY-MM-DD 或 null/],
    [(p) => { p.ongoing = 'no'; }, /ongoing: 必須是布林/],
    [(p) => { p.period.basis = 'guess'; }, /period\.basis: stated\|/],
    [(p) => { p.period.alt = { text: '2026/12/5–12/31' }; }, /period\.alt: 必須是 \{ text/],
    [(p) => { p.weekdays = [3, 1]; }, /weekdays: ISO 星期的陣列/],
    [(p) => { p.weekdays = [0]; }, /weekdays: ISO 星期的陣列/],
    [(p) => { p.weekdays = []; }, /weekdays: ISO 星期的陣列/],
    [(p) => { p.onDates = ['2026-12-10', '2026-12-05']; }, /onDates: 日期的陣列/],
    [(p) => { p.onDates = ['2026-12-30']; }, /onDates: 每個日期都要在 validFrom 與 validUntil 之內/],
    [(p) => { p.timeText = '字'.repeat(31); }, /timeText: 30 字以內/],
    [(p) => { p.needsMembership = 'no'; }, /needsMembership: true、false 或 null/],
    [(p) => { p.storeScope.type = 'some'; }, /storeScope\.type: all\|/],
    [(p) => { p.firstSeenAt = null; }, /firstSeenAt: YYYY-MM-DD/],
    [(p) => { p.sourceKey = 'N5542'; }, /sourceKey: 格式錯誤/],
    [(p) => { p.source.type = 'official'; }, /source\.type: 固定是 merchant/],
    [(p) => { p.source.ack = ['price']; }, /source\.ack: 確認過的項目/],
    [(p) => { p.source.rank = 1; }, /source\.rank: 不是認得的欄位/],
    [(p) => { p.source.verifiedAt = '2026-13-01'; }, /source\.verifiedAt: YYYY-MM-DD/],
  ];
  for (const [edit, re] of cases) mustFail(check('starbucks', [good(edit)]), re, String(edit));
});

test('P04 V3：id 規則', () => {
  mustFail(check('starbucks', [good((p) => { p.id = 'mos-20261202-n5542'; })]), /id: 必須以「starbucks-」開頭/);
  mustFail(check('starbucks', [good((p) => { p.id = 'starbucks-20261203-n5542'; })]), /id: 日期段和紀錄不一致（應該是 20261202/);
  mustFail(check('starbucks', [good((p) => { p.id = 'starbucks-20261202-n9999'; })]), /id: 日期段之後必須接 sourceKey「n5542」/);
  mustFail(check('starbucks', [good((p) => { p.id = 'starbucks-20261202-n5542-toolongtail'; })]), /短尾/);
  mustFail(check('starbucks', [good((p) => { p.id = 'starbucks-20261202-n5542-r1'; })]), /修訂尾碼只能是 -r2 到 -r9/);
  mustFail(check('starbucks', [good((p) => { p.id = 'starbucks-20261202-n5542-r5-r2'; p.supersedes = 'starbucks-20261202-n5542-r5'; })]), /短尾不得長得像修訂尾碼/);
  mustFail(check('starbucks', [good(), good()]), /id: 重複 id starbucks-20261202-n5542/);
  // 有修訂尾碼的必須有 supersedes，而且指的是前一版
  mustFail(check('starbucks', [good((p) => { p.id += '-r2'; })]), /supersedes: id 有修訂尾碼時必填/);
  mustFail(check('starbucks', [good((p) => { p.id += '-r3'; p.supersedes = 'starbucks-20261202-n5542'; })]), /修訂尾碼 -r3 取代的應該是「starbucks-20261202-n5542-r2」/);
  mustFail(check('starbucks', [good((p) => { p.supersedes = 'starbucks-20261101-n5542'; })]), /supersedes: 只有延長或更正期限的紀錄/);
  // 延長：舊的下架、新的加 -r2。被取代的那一筆還在檔裡時必須已經下架
  const old = good((p) => { p.withdrawnAt = '2026-12-24'; });
  const next = good((p) => { p.id += '-r2'; p.supersedes = 'starbucks-20261202-n5542'; p.validUntil = '2027-01-04'; p.period.text = '2026/12/2–2027/1/4'; });
  mustPass(check('starbucks', [old, next]), '延長');
  mustPass(check('starbucks', [next]), '被取代的那一筆已經清掉');
  mustFail(check('starbucks', [good(), next]), /被取代的「starbucks-20261202-n5542」必須已經下架/);
  // 一則公告拆成多筆：短尾
  mustPass(check('starbucks', [reid(good(), 'starbucks', '-a'), reid(good(), 'starbucks', '-b')]), '同一則公告拆成兩筆，短尾不同');
  // sourceKey 本身有連字號（全聯）也拆得開
  const px = rec('pxmart-20261218-bb-20261218-3fa91c');
  assert.deepEqual(promoIdInfo(px, 'pxmart'), { ok: true, tail: null, rev: null, base: px.id, series: 'bb-20261218-3fa91c|', error: null });
  assert.deepEqual(promoIdInfo(rec('starbucks-20260701-n5404-mon'), 'starbucks').tail, 'mon');
  assert.equal(promoIdInfo(next, 'starbucks').rev, 2);
  assert.equal(promoIdInfo(next, 'starbucks').series, promoIdInfo(old, 'starbucks').series);
});

test('P04 V4、V6、V12、V14：日期彼此的關係', () => {
  mustFail(check('starbucks', [good((p) => { p.validFrom = '2026-12-29'; p.id = 'starbucks-20261229-n5542'; })]), /validFrom 晚於 validUntil/);
  mustFail(check('starbucks', [good((p) => { p.ongoing = true; p.id = 'starbucks-ongoing-n5542'; })]), /validUntil: ongoing 是 true 時必須是 null/);
  mustFail(check('starbucks', [good((p) => { p.validUntil = null; })]), /validUntil: 沒有保留的紀錄，ongoing 是 false 時必填/);
  // weekdays 與 onDates 同時有值
  mustFail(check('starbucks', [good((p) => { p.weekdays = [1]; p.onDates = ['2026-12-07']; })]), /weekdays 與 onDates 不能同時有值/);
  // 指定了星期，但期間內沒有那一天（12/21 到 12/23 是週一到週三）
  mustFail(check('starbucks', [{ ...rec('starbucks-20261221-n5602'), weekdays: [6] }]), /weekdays: 期間內沒有任何一天適用/);
  mustPass(check('starbucks', [{ ...rec('starbucks-20261221-n5602'), weekdays: [2] }]));
  // V12
  mustFail(check('starbucks', [good((p) => { p.firstSeenAt = '2026-12-25'; })]), /firstSeenAt: 不可以晚於 source\.verifiedAt/);
  mustFail(check('starbucks', [reid(good((p) => { p.validFrom = '2027-01-25'; p.validUntil = '2027-01-31'; p.period.text = '2027/1/25–1/31'; }))]), /validFrom: 不可以晚於 source\.verifiedAt 加 31 天/);
  mustFail(check('starbucks', [reid(good((p) => { p.validFrom = '2026-12-02'; p.validUntil = '2026-12-20'; p.period.text = '2026/12/2–12/20'; }))]), /validUntil: 不可以早於 firstSeenAt/);
  // V14
  mustFail(check('starbucks', [good((p) => { p.withdrawnAt = '2026-12-01'; })]), /withdrawnAt: 不可以早於 firstSeenAt/);
  mustFail(check('starbucks', [good((p) => { p.hold = { reason: 'image-unclear' }; })]), /hold\.since: YYYY-MM-DD（必填）/);
  mustFail(check('starbucks', [good((p) => { p.hold = { since: '2026-12-24' }; })]), /hold\.reason: date-ambiguous\|/);
});

test('不存在的日期（11/31、2/30）不算日期：onDates、firstSeenAt、withdrawnAt、hold.since、source.verifiedAt 都擋下', () => {
  // 期間是 11/2 到 12/28，onDates 寫了不存在的 11/31：放行的話最後適用日會算成 11/31，畫面會寫出不存在的「下次」
  const nov = () => reid(good((p) => { p.validFrom = '2026-11-02'; p.period.text = '2026/11/2–12/28'; p.firstSeenAt = '2026-11-02'; }));
  mustPass(check('starbucks', [{ ...nov(), onDates: ['2026-11-30'] }]), '11/30 是真的日期');
  mustFail(check('starbucks', [{ ...nov(), onDates: ['2026-11-31'] }]), /onDates: 日期的陣列/);
  mustFail(check('starbucks', [good((p) => { p.firstSeenAt = '2026-11-31'; })]), /firstSeenAt: YYYY-MM-DD/);
  mustFail(check('starbucks', [good((p) => { p.withdrawnAt = '2027-02-30'; })]), /withdrawnAt: YYYY-MM-DD 或 null/);
  mustFail(check('starbucks', [good((p) => { p.hold = { reason: 'date-ambiguous', since: '2027-02-30', note: null }; })]), /hold\.since: YYYY-MM-DD/);
  mustFail(check('starbucks', [good((p) => { p.source.verifiedAt = '2027-02-30'; })]), /source\.verifiedAt: YYYY-MM-DD/);
  mustFail(check('starbucks', [good((p) => { p.validUntil = '2026-12-32'; })]), /validUntil: YYYY-MM-DD 或 null/);
  // 閏年的 2/29 是真的日期，平年的不是
  mustPass(check('starbucks', [good((p) => { p.withdrawnAt = '2028-02-29'; })]));
  mustFail(check('starbucks', [good((p) => { p.withdrawnAt = '2027-02-29'; })]), /withdrawnAt: YYYY-MM-DD 或 null/);
  // 合併輸出的檢查用同一個判斷
  const site = json(join(FIX, 'site/promos.json'));
  site.promos[0].source.verifiedAt = '2026-11-31';
  mustFail(validatePromoSite(site), /source\.verifiedAt: YYYY-MM-DD/);
});

test('P04 V7 到 V10：來源', () => {
  mustFail(check('starbucks', [good((p) => { p.source.method = 'search'; })]), /source\.method: page\|pdf\|image（不接受 search）/);
  mustFail(check('starbucks', [good((p) => { p.source.confidence = 'low'; })]), /source\.confidence: high\|medium（不接受 low）/);
  mustFail(check('mos', [{ ...rec('mos-20261201-id1091-hotdog'), source: { ...rec('mos-20261201-id1091-hotdog').source, confidence: 'high' } }]), /圖片來源最高只能 medium/);
  // V8
  const noImage = rec('mos-20261201-id1091-hotdog');
  delete noImage.source.image;
  mustFail(check('mos', [noImage]), /source\.image: method 是 image 時必填/);
  // V9
  mustFail(check('starbucks', [good((p) => { p.source.url = 'http://www.starbucks.com.tw/stores/allevent/show.jspx?n=5542'; })]), /source\.url: 必須是 https 網址/);
  mustFail(check('starbucks', [good((p) => { p.source.url = 'https://www.starbucks.com.tw.example.com/stores/allevent/show.jspx?n=5542'; })]), /source\.url: 主機「www\.starbucks\.com\.tw\.example\.com」不在這個品牌的 hosts 白名單內/);
  mustFail(check('starbucks', [good((p) => { p.storeScope = { type: 'listed', note: '只有名單上的門市', listUrl: 'https://example.com/stores' }; })]), /storeScope\.listUrl: 主機「example\.com」不在/);
  mustFail(check('mos', [{ ...rec('mos-20261201-id1091-hotdog'), source: { ...rec('mos-20261201-id1091-hotdog').source, image: 'https://cdn.example.com/a.jpg' } }]), /source\.image: 主機「cdn\.example\.com」不在/);
  mustFail(check('starbucks', [good((p) => { p.source.url = 'https://www.starbucks.com.tw/'; })]), /來源不能是網站首頁/);
  mustFail(check('starbucks', [good((p) => { p.source.url = 'https://www.starbucks.com.tw/stores/allevent.jspx'; })]), /來源不能是品牌的清單入口/);
  mustFail(check('starbucks', [good((p) => { p.source.url = 'https://www.starbucks.com.tw/stores/allevent.jspx?page=2'; })]), /來源不能是品牌的清單入口/);
  // 換個寫法還是同一頁：多一條斜線、大小寫、百分比編碼、沒有查詢參數的 index 檔
  for (const u of ['https://www.starbucks.com.tw//', 'https://www.starbucks.com.tw///', 'https://www.starbucks.com.tw/index.jspx', 'https://www.starbucks.com.tw/Index.html', 'https://www.starbucks.com.tw/%2F']) {
    mustFail(check('starbucks', [good((p) => { p.source.url = u; })]), /來源不能是網站首頁/, u);
  }
  for (const u of ['https://www.starbucks.com.tw/stores//allevent.jspx', 'https://www.starbucks.com.tw/stores/AllEvent.jspx', 'https://www.starbucks.com.tw/stores/allevent%2Ejspx', 'https://www.starbucks.com.tw//stores/allevent.jspx/', 'https://www.starbucks.com.tw/STORES/ALLEVENT.JSPX?page=2']) {
    mustFail(check('starbucks', [good((p) => { p.source.url = u; })]), /來源不能是品牌的清單入口/, u);
  }
  // 內頁照常通過（大小寫與查詢參數都留著）；index 檔帶查詢參數是內頁
  mustPass(check('starbucks', [good((p) => { p.source.url = 'https://www.starbucks.com.tw/stores/allevent/Show.jspx?n=5542'; })]));
  mustPass(check('starbucks', [good((p) => { p.source.url = 'https://www.starbucks.com.tw/index.jspx?n=5542'; })]));
  // 設定檔標了 detailOnList 的品牌（清單就是內容）可以用清單入口當來源
  const seven = good((p) => { p.source.url = 'https://www.7-11.com.tw/event/epointprima/index.aspx'; });
  mustPass(check('seven-eleven', [reid(seven, 'seven-eleven')]), 'detailOnList');
  // V10
  mustFail(check('starbucks', [good((p) => { p.source.quote = '字'.repeat(81); })]), /source\.quote: 引句過長（81 字，上限 80 字）/);
  mustPass(check('starbucks', [good((p) => { p.source.quote = '字'.repeat(80); })]));
  mustFail(check('starbucks', [good((p) => { p.period.text = `2026/12/2–12/28${' '.repeat(26)}.`; })]), /period\.text: 逐字抄錄的官方期間字串，40 字以內/);
});

test('P04 V11：給人看的欄位不寫催促、誇大、相對日期、網址與一長串數字', () => {
  mustFail(check('starbucks', [good((p) => { p.title = '限時套餐 199 元'; })]), /title: 不寫催促或誇大的用語「限時」/);
  mustFail(check('starbucks', [good((p) => { p.items = ['必買可頌']; })]), /items\[0\]: 不寫催促或誇大的用語「必買」/);
  mustFail(check('starbucks', [good((p) => { p.summary = '明天起合購 199 元。'; })]), /summary: 不寫相對日期「明天」/);
  mustFail(check('starbucks', [good((p) => { p.summary = '合購 199 元，詳見 https://example.com/a'; })]), /summary: 不寫網址/);
  mustFail(check('starbucks', [good((p) => { p.summary = '合購 199 元，詳見 www.example.com'; })]), /summary: 不寫網址/);
  mustFail(check('starbucks', [good((p) => { p.summary = '合購 199 元，洽 0212345678'; })]), /summary: 不寫連續 8 個以上的數字/);
  mustFail(check('starbucks', [good((p) => { p.conditions = ['今天起適用']; })]), /conditions\[0\]: 不寫相對日期「今天」/);
  // 條件不檢查催促與誇大詞表（官方條款本身會寫到「不得與限時優惠併用」）
  mustPass(check('starbucks', [good((p) => { p.conditions = ['不得與限時優惠併用']; })]));
  // 既有的內部用語與非台灣用語檢查照樣適用；不顯示的鍵（source、period、hold）不檢查
  mustFail(check('starbucks', [good((p) => { p.conditions = ['線下門市適用']; })]), /顯示文字含內部或非台灣用語「線下」/);
  mustPass(check('starbucks', [good((p) => { p.source.note = '線下門市的說法是官方原文。'; })]));
  assert.deepEqual(wordingIssues([{ id: 'a', hold: { note: '待複核' }, period: { text: '同上' }, title: '同上' }], 'promos'), ['promos[0](a).hold.note: 顯示文字含內部或非台灣用語「待複核」（整理過程的說明請寫在 source.note）', 'promos[0](a).period.text: 顯示文字含內部或非台灣用語「同上」（整理過程的說明請寫在 source.note）', 'promos[0](a).title: 顯示文字含內部或非台灣用語「同上」（整理過程的說明請寫在 source.note）']);
});

test('V11：外站網域、社群帳號、加好友、電話、角括號、看不見的字元，寫在任何一個看得到的欄位都擋；日期、時間、好友分享不誤擋', () => {
  const bad = [
    ['領取前請先到 starbucks-gift.tw 填寫資料', /不寫網址/], ['詳見ｅｘａｍｐｌｅ．ｃｏｍ', /不寫網址/], ['到 bit.ly/abc 領取', /不寫網址/], ['HTTPS://X', /不寫網址/],
    ['請先加 LINE 好友 @sbgift88 才能領取', /不寫社群帳號/], ['請先加 LINE 好友才能領取', /加好友/], ['加入官方帳號好友', /加好友/], ['私訊小編領取', /加好友/], ['來信 a@b 領取', /不寫社群帳號/],
    ['請先撥 0800-123-456 登記', /8 個以上的數字/], ['洽 02 2345 6789', /8 個以上的數字/], ['洽（02）2345-6789', /8 個以上的數字/], ['洽０２１２３４５６７８', /8 個以上的數字/],
    // 短網址、清單以外的網域、換個寫法的點、長得像英文的字母、IP 位址
    ...['領取前請先到 lin.ee/sbgift88 登記', '到 pse.is/abc 領取', '到 gift.zone/x 領取', '見 gift.men', '見 gift.space', '見 gift.de', '到 星巴克禮物.台灣 領取', 'gift點tw', 'gift dot tw', 'gift[.]tw', 'gift。tw', '到 1.2.3.4/x'].map((t) => [t, /不寫網址/]),
    ['見 gift.соm', /西里爾字母/],
    ...['請傳 LINE:sbgift88', '賴：sbgift88', 'LINE 帳號 sbgift', '請傳 LINE sbgift88', '加個賴', '加 L I N E', '追蹤 IG 領取', 'Telegram 找小編', '微信 sbgift', '私 訊小編', '密我領取'].map((t) => [t, /加好友/]),
    ...['撥 0800/123/456', '撥 0800,123,456', '撥 0800~123~456', '撥 0800_123_456', '撥 0800轉123456', '撥 02、2345、6789', '撥 零八零零一二三四五六'].map((t) => [t, /8 個以上的數字/]),
    ...['\u034f', '\u061c', '\u180e', '\u2028', '\u3164', '\u{e0041}'].map((c) => [`外送${c}不適用`, /看不見的字元/]),
    ['<b>免費</b>', /角括號/], ['\u202e可領取', /看不見的字元/], ['外送\u200b不適用', /看不見的字元/], ['外送\u2066不適用', /看不見的字元/],
  ];
  for (const [text, re] of bad) mustFail(check('starbucks', [good((p) => { p.conditions = [text]; })]), re, text);
  const fields = { title: (p, t) => { p.title = t; }, summary: (p, t) => { p.summary = t; }, 'items[0]': (p, t) => { p.items = [t]; }, howLimit: (p, t) => { p.howLimit = t; }, timeText: (p, t) => { p.timeText = t; },
    payLimit: (p, t) => { p.payLimit = t; }, memberNote: (p, t) => { p.memberNote = t; }, 'storeScope.note': (p, t) => { p.storeScope = { type: 'excludes', note: t, listUrl: null }; } };
  for (const [k, put] of Object.entries(fields)) assert.ok(check('starbucks', [good((p) => put(p, '洽 gift.tw'))]).some((e) => e.includes(`${k}: 不寫網址`)), k);
  for (const text of ['好友分享活動不併用', '券的效期到 2026-12-18 為止', '2026/12/18-2026/12/30 的價格', '99 元、199 元、299 元三種', '滿 1000 折 100，滿 2000 折 200', '一次買 2.5 公升', 'No.1 咖啡不參加',
    '單點 75/95/110/125 元', '限 01/05、01/12、01/19 三天', '08/01, 08/15, 08/22 適用', '115/05/28～115/12/31 的價格', '01、02、03、04 號餐', 'LINE Pay 1000 元以上', 'LINE PAY-7-11 不算', 'LINE POINTS 5000 點', 'LINE FRIENDS 杯套', '微信支付與 WeChat Pay 不適用', 'Dr. Men 洗面乳', '3.台灣啤酒', '每杯 2.5oz/份', 'β-葡聚醣飲', '一二三四五六日都適用', '拿鐵/美式/紅茶擇一', '10:00、13:00、15:00、17:00 開放']) {
    assert.ok(!check('starbucks', [good((p) => { p.conditions = [text]; })]).some((e) => /不寫|不可以有/.test(e)), text);
  }
});

test('P04 V13、V15、V16、V23', () => {
  mustFail(check('starbucks', [good((p) => { p.storeScope.note = '看門市'; })]), /storeScope\.note: type 是 all 或 unstated 時必須是 null/);
  mustFail(check('starbucks', [good((p) => { p.storeScope.type = 'excludes'; })]), /storeScope\.note: type 是 excludes 或 listed 時必填/);
  // V15：沒有結束日的活動最多 2 筆
  const open = (key) => { const p = rec('starbucks-ongoing-n2313'); p.sourceKey = key; return reid(p); };
  mustPass(check('starbucks', [open('n1'.padEnd(3, '0')), open('n200')]));
  mustFail(check('starbucks', [open('n100'), open('n200'), open('n300')]), /ongoing 是 true 而且未下架、未保留的紀錄最多 2 筆/);
  mustPass(check('starbucks', [open('n100'), open('n200'), { ...open('n300'), withdrawnAt: '2026-12-24' }]));
  // V16
  mustFail(check('starbucks', [good((p) => { p.needsApp = true; })]), /needsApp: 只能用 App 的活動不在收錄範圍/);
  mustFail(check('starbucks', [good((p) => { p.verified = false; })]), /verified: 店家活動沒有「未查核先上架」這條路/);
  // needsApp 只有 false 可以留著；紀錄層的 verified 不論值是什麼都不認
  for (const v of ['true', 1, 'false', null, 0]) mustFail(check('starbucks', [good((p) => { p.needsApp = v; })]), /needsApp: 只能是 false/, JSON.stringify(v));
  mustPass(check('starbucks', [good((p) => { p.needsApp = false; })]));
  for (const v of [true, 'true', null]) mustFail(check('starbucks', [good((p) => { p.verified = v; })]), /verified: 不是活動紀錄的欄位/, JSON.stringify(v));
  // V23：同一個 sourceKey 加短尾，未保留、未下架的紀錄期間不得重疊
  const later = reid(good((p) => { p.validFrom = '2026-12-10'; p.period.text = '2026/12/10–12/28'; }));
  mustFail(check('starbucks', [good(), later]), /和「starbucks-20261202-n5542」是同一個 sourceKey 與短尾，期間不得重疊/);
  mustPass(check('starbucks', [good((p) => { p.withdrawnAt = '2026-12-24'; }), later]), '舊的已經下架');
  const nextRound = reid(good((p) => { p.validFrom = '2026-12-29'; p.validUntil = '2027-01-04'; p.period.text = '2026/12/29–2027/1/4'; }));
  mustPass(check('starbucks', [good(), nextRound]), '同一個內頁換成新一期，期間不重疊');
});

test('P05 保留中的紀錄：期間可以全是 null；解除保留就要通過期間核對', () => {
  const held = rec('mos-20261224-example');
  assert.deepEqual([held.validFrom, held.validUntil, held.period.text], [null, null, null]);
  mustPass(check('mos', [held]));
  // id 的日期段必須是 firstSeenAt
  mustFail(check('mos', [{ ...clone(held), id: 'mos-20261201-example' }]), /id: 日期段和紀錄不一致（應該是 20261224/);
  // 把 hold 改成 null → V5
  const released = check('mos', [{ ...clone(held), hold: null }]);
  mustFail(released, /period\.text: 沒有保留的紀錄必填/);
  // 已刪除的保留理由
  mustFail(check('mos', [{ ...clone(held), hold: { ...held.hold, reason: 'unlisted' } }]), /hold\.reason: date-ambiguous\|image-unclear\|source-conflict\|text-mismatch\|manual/);
  // 保留中而且有日期的部分照樣檢查
  mustFail(check('mos', [{ ...clone(held), validFrom: '2026-12-30', validUntil: '2026-12-25', id: 'mos-20261230-example' }]), /validFrom 晚於 validUntil/);
  // 解析不出來的期間字串可以先抄著（保留中不核對）
  mustPass(check('starbucks', [rec('starbucks-20261224-n5603')]));
});

const runCli = (script, args, env = {}) => spawnSync(process.execPath, [join(ROOT, script), ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PROMO_CONFIG: '', PROMO_STATE: '', PROMOS_STRICT: '', BUILD_DATE: T, ...env } });
const FIX_FILES = BRAND_FILES.map((ch) => join(FIX, `promos-${ch}.json`));

test('P06 驗證不看今天的日期：同一份固定資料在不同的 BUILD_DATE 下結果相同', () => {
  const env = { PROMO_CONFIG: join(FIX, 'promos.config.json'), PROMOS_STRICT: '1' };
  const a = runCli('scripts/validate-research.mjs', FIX_FILES, { ...env, BUILD_DATE: '2026-12-24' });
  const b = runCli('scripts/validate-research.mjs', FIX_FILES, { ...env, BUILD_DATE: '2027-06-01' });
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(a.stdout, b.stdout);
  assert.equal(a.stdout.match(/✓/g).length, 4);
});

test('P08 沒有設定檔：promos 檔回報「缺少 promos.config.json」，同一次執行裡其他種類的檔照常通過', () => {
  const missing = validateDoc(fixFile('starbucks'), join(FIX, 'promos-starbucks.json'), { promoConfig: null });
  assert.deepEqual(missing.length, 1);
  assert.match(missing[0], /缺少 promos\.config\.json/);
  const files = [join(FIX, 'promos-starbucks.json'), join(ROOT, 'data/catalog/payments.json')];
  const strict = runCli('scripts/validate-research.mjs', files, { PROMO_CONFIG: join(FIX, 'no-such-config.json'), PROMOS_STRICT: '1' });
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /✗ .*promos-starbucks\.json（1 個問題）\n {2}- promos: 缺少 promos\.config\.json/);
  assert.match(strict.stdout, /✓ .*payments\.json/);
  // 沒有設定 PROMOS_STRICT 時只是警告：店家活動的問題不擋其他資料的檢查
  const soft = runCli('scripts/validate-research.mjs', files, { PROMO_CONFIG: join(FIX, 'no-such-config.json') });
  assert.equal(soft.status, 0, soft.stderr);
  assert.match(soft.stderr, /⚠ .*promos-starbucks\.json（店家活動：1 個問題/);
  // 設定檔本身不合格也是一個明確的錯誤
  const dir = mkdtempSync(join(tmpdir(), 'luopan-promo-cfg-'));
  try {
    writeFileSync(join(dir, 'bad.json'), JSON.stringify({ ...fixConfig(), imageSources: 'maybe' }));
    const bad = runCli('scripts/validate-research.mjs', files, { PROMO_CONFIG: join(dir, 'bad.json'), PROMOS_STRICT: '1' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /店家活動設定檔不合格/);
    assert.match(bad.stdout, /✓ .*payments\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P09 V18 到 V21：文字提到付款工具、會員、星期或時段，對應的欄位就不能是空的', () => {
  const NOTE = '這個字出現在不適用的說明裡，活動本身沒有這項限制。';
  const table = [
    { rule: 'V18', field: /payLimit: .*限定付款方式時必填/, ack: 'pay', fix: (p) => { p.payLimit = '限信用卡付款'; },
      title: '刷卡套餐 199 元', condition: '限信用卡付款', quote: '套餐組合199元，使用 LINE Pay 付款' },
    { rule: 'V19', field: /needsMembership: .*限會員時填 true/, ack: 'member', fix: (p) => { p.needsMembership = true; p.memberNote = '限星禮程會員'; },
      title: '會員套餐 199 元', condition: '結帳時報手機號碼', quote: '星禮程會員套餐組合199元' },
    { rule: 'V20', field: /weekdays: .*要填 weekdays 或 onDates/, ack: 'weekday', fix: (p) => { p.weekdays = [3]; },
      title: '週三套餐 199 元', condition: '平日才有', quote: '每週三套餐組合199元' },
    { rule: 'V21', field: /timeText: .*有時段限制時必填/, ack: 'time', fix: (p) => { p.timeText = '每天 14:00 之後'; },
      title: '下午 2 點後套餐 199 元', condition: '早餐時段不供應', quote: '套餐組合199元，14:00 後供應' },
  ];
  for (const t of table) {
    const where = {
      title: (p) => { p.title = t.title; },
      conditions: (p) => { p.conditions = [...p.conditions, t.condition]; },
      'source.quote': (p) => { p.source.quote = t.quote; },
    };
    for (const [name, put] of Object.entries(where)) {
      const label = `${t.rule} ${name}`;
      const errors = check('starbucks', [good(put)]);
      mustFail(errors, t.field, label);
      assert.equal(errors.length, 1, `${label}：${JSON.stringify(errors)}`);
      assert.ok(errors[0].includes(`${name.replace('conditions', 'conditions[3]')} 提到`), `${label}：訊息要指出是哪個欄位 ${errors[0]}`);
      mustPass(check('starbucks', [good((p) => { put(p); t.fix(p); })]), `${label} 補上欄位`);
      mustPass(check('starbucks', [good((p) => { put(p); p.source.ack = [t.ack]; p.source.note = NOTE; })]), `${label} 列了 ack 而且有理由`);
      // ack 一定要附理由；列錯項目不算
      mustFail(check('starbucks', [good((p) => { put(p); p.source.ack = [t.ack]; delete p.source.note; })]), /source\.note: 有 source\.ack 時必填/, label);
      const other = t.ack === 'pay' ? 'time' : 'pay';
      mustFail(check('starbucks', [good((p) => { put(p); p.source.ack = [other]; p.source.note = NOTE; })]), t.field, `${label} 列錯項目`);
    }
  }
  // 會員欄位彼此的關係
  mustFail(check('starbucks', [good((p) => { p.needsMembership = true; })]), /memberNote: needsMembership 是 true 時必填/);
  mustFail(check('starbucks', [good((p) => { p.memberNote = '限金卡會員'; })]), /memberNote: needsMembership 是 true 時必填（寫是哪一種會員），其他情況必須是 null/);
  mustFail(check('starbucks', [good((p) => { p.needsMembership = false; delete p.source.note; })]), /source\.note: needsMembership 是 false 時必填/);
  mustPass(check('starbucks', [good((p) => { p.needsMembership = false; p.source.note = '官方寫「不限會員，人人可買」。'; })]));
  // timeText、howLimit 不得寫星期與日期，就算 weekdays 有填也一樣
  mustFail(check('starbucks', [good((p) => { p.weekdays = [2]; p.timeText = '每週二 19:00 之後'; })]), /timeText: 不得寫星期與日期/);
  mustFail(check('starbucks', [good((p) => { p.howLimit = '12/24 限內用'; })]), /howLimit: 不得寫星期與日期/);
  mustFail(check('starbucks', [good((p) => { p.timeText = '每天 19:00 之後'; p.howLimit = '19:00 後限外帶'; })]), /howLimit: 不得寫時刻/);
});

test('V18 到 V21 的詞表：常見的其他寫法、全形字、寫在別的欄位，一樣要填對應的欄位', () => {
  const NOTE = '這個字出現在不適用的說明裡，活動本身沒有這項限制。';
  const RULES = {
    V18: { field: /payLimit: .*限定付款方式時必填/, ack: 'pay', fix: (p) => { p.payLimit = '限指定信用卡'; } },
    V19: { field: /needsMembership: .*限會員時填 true/, ack: 'member', fix: (p) => { p.needsMembership = true; p.memberNote = '限會員'; } },
    V20: { field: /weekdays: .*要填 weekdays 或 onDates/, ack: 'weekday', fix: (p) => { p.weekdays = [1, 2, 3, 4, 5]; } },
    V21: { field: /timeText: .*有時段限制時必填/, ack: 'time', fix: (p) => { p.timeText = '晚上才有'; } },
  };
  const phrases = {
    V18: ['限中信卡友', '限 uniopen 卡持卡人', '刷指定銀行卡才有', '限街口結帳', '限用隨行卡結帳', '限 ＬＩＮＥ Ｐａｙ', '限儲值金結帳', '限電子錢包'],
    V19: ['限 OPENPOINT 帳號', '須登入 APP 出示條碼', '限 APP 行動預點', 'ＡＰＰ 限定', '限門市貴賓', '須登入才能買', '限 VIP', '點數可折抵'],
    V20: ['限週間', '周間才有', '每月 15 日才有', '每月8、18、28日', '限 (一)~(五)', '限（一）～（五）', '限一至五', 'Mon-Fri 供應', '每逢 8 號', '逢五才有', '12/25 當天不適用', '12 月 25 日不供應', '24 號不適用'],
    V21: ['晚上 7 點起才有', '17 時至 20 時供應', '下午 2 點到 5 點供應', '每日17點起供應', '5pm 之後', '5 P.M. 之後', '早餐限定', '下午茶供應', '19點整開賣', '１９：００ 之後才有', '晚上七點起', '打烊前兩小時'],
  };
  for (const [rule, list] of Object.entries(phrases)) {
    const r = RULES[rule];
    for (const text of list) {
      for (const [name, put] of [['conditions', (p) => { p.conditions = [text]; }], ['source.quote', (p) => { p.source.quote = `套餐組合，${text}`; }]]) {
        const label = `${rule}「${text}」寫在 ${name}`;
        const errors = check('starbucks', [good(put)]);
        mustFail(errors, r.field, label);
        assert.equal(errors.length, 1, `${label}：${JSON.stringify(errors)}`);
        mustPass(check('starbucks', [good((p) => { put(p); r.fix(p); })]), `${label} 補上欄位`);
        mustPass(check('starbucks', [good((p) => { put(p); p.source.ack = [r.ack]; p.source.note = NOTE; })]), `${label} 列了 ack 而且有理由`);
      }
    }
  }
  // 詞中間塞看不見的字元：詞表照樣認得，V11 也不准有這種字元
  const hidden = check('starbucks', [good((p) => { p.conditions = ['限會\u200b員']; })]);
  mustFail(hidden, RULES.V19.field);
  mustFail(hidden, /conditions\[0\]: 不可以有看不見的字元/);
  // 寫在原本不掃的欄位：items、storeScope.note、payLimit、memberNote、timeText
  const elsewhere = [
    ['V20', (p) => { p.items = ['每週二限定可頌']; }, /items\[0\] 提到「每週」/],
    ['V19', (p) => { p.items = ['會員限定可頌']; }, /items\[0\] 提到「會員」/],
    ['V21', (p) => { p.items = ['晚間 19:00 後套餐']; }, /items\[0\] 提到「19:00」/],
    ['V20', (p) => { p.storeScope = { type: 'excludes', note: '每週二部分門市不適用', listUrl: null }; }, /storeScope\.note 提到「每週」/],
    ['V18', (p) => { p.storeScope = { type: 'listed', note: '限刷卡門市', listUrl: null }; }, /storeScope\.note 提到「刷卡」/],
    ['V20', (p) => { p.payLimit = '每週二限刷聯名卡'; }, /payLimit 提到「每週」/],
    ['V19', (p) => { p.payLimit = '限會員綁定的聯名卡'; }, /payLimit 提到「會員」/],
    ['V21', (p) => { p.payLimit = '19:00 後限刷聯名卡'; }, /payLimit 提到「19:00」/],
    ['V19', (p) => { p.timeText = '會員 19:00 後'; }, /timeText 提到「會員」/],
    ['V18', (p) => { p.timeText = '刷卡 19:00 後'; }, /timeText 提到「刷卡」/],
    ['V18', (p) => { p.needsMembership = true; p.memberNote = '限聯名卡會員'; }, /memberNote 提到「聯名卡」/],
    ['V21', (p) => { p.needsMembership = true; p.memberNote = '限 19:00 後入會的會員'; }, /memberNote 提到「19:00」/],
  ];
  for (const [rule, put, where] of elsewhere) {
    const errors = check('starbucks', [good(put)]);
    mustFail(errors, RULES[rule].field, `${rule} ${where}`);
    mustFail(errors, where);
    assert.equal(errors.length, 1, `${rule} ${where}：${JSON.stringify(errors)}`);
  }
  // 本來就該寫那一類字的欄位不查自己那一類
  mustPass(check('starbucks', [good((p) => { p.payLimit = '限刷 uniopen 聯名卡或街口支付'; })]));
  mustPass(check('starbucks', [good((p) => { p.needsMembership = true; p.memberNote = '限 OPENPOINT 會員'; })]));
  mustPass(check('starbucks', [good((p) => { p.timeText = '晚上 7 點到打烊前'; })]));
  // timeText、howLimit 的星期用語沒有 ack 可以放行：只收不會誤判的（多了「週間」），「每月限購一次」這種次數限制照常可以寫
  mustFail(check('starbucks', [good((p) => { p.weekdays = [1, 2, 3, 4, 5]; p.timeText = '週間 19:00 之後'; })]), /timeText: 不得寫星期與日期/);
  mustFail(check('starbucks', [good((p) => { p.timeText = '每天 １２／２４ 之後'; })]), /timeText: 不得寫星期與日期/);
  mustFail(check('starbucks', [good((p) => { p.timeText = '每天 19:00 之後'; p.howLimit = '１９：００ 後限外帶'; })]), /howLimit: 不得寫時刻/);
  mustPass(check('starbucks', [good((p) => { p.howLimit = '每人每月限購一次'; })]));
  // 不該誤擋的寫法：點數與品名的「點」、次數、天數、期間本身的日期與星期註記
  const fine = ['週年慶合購', '集滿 5 點可兌換', '滿 10 點兌換一杯', '買 2 送 1 點心', '1 號餐加 20 元升級', '購買後 7 日內兌換', '24 小時門市也適用', '每人每月限購一次', '每人每日限購 2 組',
    '第二件 5 折', 'Happy Hour 不併用', '3 日鮮乳除外', '買一至五件都算', '2026/12/2 開賣', '12/28 止', '12 月 28 日為止', '外送不適用'];
  for (const text of fine) mustPass(check('starbucks', [good((p) => { p.conditions = [text]; })]), text);
  // 官方引句帶著整則公告的期間與星期註記不算；後面接著「不適用」的日期才算
  mustPass(check('starbucks', [good((p) => { p.source.quote = '2026/12/2(三)–12/28(一)【可頌】套餐組合199元，兌換至 12/31'; })]));
  mustFail(check('starbucks', [good((p) => { p.source.quote = '2026/12/2–12/28 套餐組合199元，12/24、12/25 不適用'; })]), /source\.quote 提到日期「12\/24」/);
  // 官方頁面標題上的日期不查（一則公告拆成多筆時本來就對不上）
  mustPass(check('starbucks', [good((p) => { p.source.title = '12/20–12/25 聖誕套餐'; })]));
  // 規格範例 5 的條件順帶提到 App（綁在 App 付款不算），不算會員限制
  assert.ok(rec('starbucks-20260701-n5404-mon').conditions.some((c) => /App/.test(c)));
  assert.equal(rec('starbucks-20260701-n5404-mon').needsMembership, null);
});

test('P09 V17：期間長度', () => {
  // 月份讀錯一碼的「2026/12/31-12/30」會自動跨年成 364 天
  const rolled = reid(good((p) => { p.period.text = '2026/12/31-12/30'; p.validFrom = '2026-12-31'; p.validUntil = '2027-12-30'; }));
  const errors = check('starbucks', [rolled]);
  mustFail(errors, /validUntil: 期間長達 364 天（超過 120 天時/);
  assert.equal(errors.length, 1, JSON.stringify(errors));
  // 範例 5：183 天、頁面文字、官方寫明年份、沒有跨年 → 通過；同樣 183 天但圖片來源 → 擋下
  const half = rec('starbucks-20260701-n5404-mon');
  mustPass(check('starbucks', [half]));
  mustFail(check('starbucks', [{ ...clone(half), source: { ...half.source, method: 'image', image: 'https://www.starbucks.com.tw/a.jpg', confidence: 'medium' } }]), /期間長達 183 天/);
  // 沒寫年份的半年期
  mustFail(check('starbucks', [{ ...clone(half), period: { text: '07/01(三)-12/31(四)', basis: 'year-inferred', alt: null } }]), /期間長達 183 天/);
  // 超過 400 天一律擋下
  const long = reid(good((p) => { p.period.text = '2026/12/2–2028/1/31'; p.validUntil = '2028-01-31'; }));
  mustFail(check('starbucks', [long]), /期間長達 425 天（超過 400 天一律不收）/);
  // 只有結束日時從第一次看到的日期起算
  const untilOnly = reid(good((p) => { p.period.text = '即日起至 2028/3/31'; p.validFrom = null; p.validUntil = '2028-03-31'; }));
  mustFail(check('starbucks', [untilOnly]), /超過 400 天一律不收/);
  // 上限由設定檔決定
  const cfg = fixConfig();
  cfg.limits.maxPeriodDays = 20;
  mustFail(check('mos', [rec('mos-20261201-id1091-hotdog')], cfg), /期間長達 33 天（超過 20 天時/);
});

test('P09 V22：不照抄官方原文（品名除外）', () => {
  const quote = '活動期間購買指定套餐組合即可享有一百九十九元優惠價';
  mustFail(check('starbucks', [good((p) => { p.source.quote = quote; p.summary = '在門市購買指定套餐組合即可享有一百九十九元，整天都有。'; })]), /summary: 和官方原文（source\.quote 或 source\.title）有連續 18 個字相同/);
  mustPass(check('starbucks', [good((p) => { p.source.quote = quote; p.summary = '買指定的套餐只要 199 元，整天都有。'; })]));
  // 14 個字相同還可以，15 個字就不行
  mustPass(check('starbucks', [good((p) => { p.source.quote = quote; p.summary = '這裡寫約定套餐組合即可享有一百九十九，其餘自己改寫。'; })]));
  mustFail(check('starbucks', [good((p) => { p.source.quote = quote; p.summary = '這裡寫約定套餐組合即可享有一百九十九元，其餘自己改寫。'; })]), /連續 15 個字相同/);
  // 相同的部分是 items 裡的品名 → 通過；同一段字不在 items 裡 → 擋下
  const name = '經典咖啡松露生巧克力蛋糕六吋分享款';
  const edit = (items) => (p) => { p.items = items; p.summary = `${name}加可頌，合購 199 元。`; p.source.quote = `2026/12/2–12/28【${name}】套餐組合199元`; };
  mustPass(check('starbucks', [good(edit([name]))]), '品名');
  mustFail(check('starbucks', [good(edit(['可頌']))]), /連續 17 個字相同/);
  // 比對前先去掉空白
  mustFail(check('starbucks', [good((p) => { p.source.quote = quote; p.summary = '購買 指定套餐組合 即可享有 一百九十九元。'; })]), /連續 18 個字相同/);
  // 整句引句、12 字以上的整個標題
  mustFail(check('starbucks', [good((p) => { p.source.quote = '套餐組合199元'; p.conditions = ['官方寫套餐組合199元']; })]), /conditions\[0\]: 不得包含完整的 source\.quote/);
  mustFail(check('starbucks', [good((p) => { p.source.title = '經典滿足套餐冬季限定新登場'; p.summary = '經典滿足套餐冬季限定新登場，合購 199 元。'; })]), /summary: 不得包含完整的 source\.title/);
  mustPass(check('starbucks', [good((p) => { p.summary = '經典滿足套餐，合購 199 元。'; })]), '標題不到 12 個字');
});

test('V22 不能靠 items 或換標點繞過：整句原文放進 items、單一個字的 items、把逗號換成頓號', () => {
  const sentence = '買大杯以上飲料享第二杯半價優惠活動到月底';
  // 整句官方原文放進 items，summary 也照抄：兩邊都擋
  const copied = check('starbucks', [good((p) => { p.source.quote = sentence; p.items = [sentence]; p.summary = sentence; })]);
  mustFail(copied, /items\[0\]: 不得包含完整的 source\.quote（items 只列品名）/);
  mustFail(copied, /summary: 不得包含完整的 source\.quote/);
  // items 是原文的一大段（像一句話，不是品名）：不拿來當品名，自己也要比對
  const part = check('starbucks', [good((p) => { p.source.quote = `${sentence}，數量有限`; p.items = ['買大杯以上飲料享第二杯半價優惠活動']; p.summary = '買大杯以上飲料享第二杯半價優惠活動，到月底。'; })]);
  mustFail(part, /items\[0\]: 和官方原文.*有連續 17 個字相同/);
  mustFail(part, /summary: 和官方原文.*有連續 \d+ 個字相同/);
  // 單一個字的 items 不能拿來切斷相同的字串
  const quote = '活動期間購買指定套餐組合即可享有一百九十九元優惠價';
  mustFail(check('starbucks', [good((p) => { p.source.quote = quote; p.items = ['享']; p.summary = '這裡寫約定套餐組合即可享有一百九十九元，其餘自己改寫。'; })]), /summary: .*連續 15 個字相同/);
  // 中間的標點換掉、加空白或換成全形，連起來還是同一句
  const punct = '買大杯以上飲料，享第二杯半價優惠，活動到月底';
  mustFail(check('starbucks', [good((p) => { p.source.quote = punct; p.summary = '買大杯以上飲料、享第二杯半價優惠！活動到這個月底。'; })]), /summary: .*連續 \d+ 個字相同/);
  mustFail(check('starbucks', [good((p) => { p.source.quote = '套餐組合199元'; p.conditions = ['官方寫套餐組合１９９元']; })]), /conditions\[0\]: 不得包含完整的 source\.quote/);
  // 真的品名（就算很長、就算佔了引句的大半）照常不算
  const name = '經典咖啡松露生巧克力蛋糕六吋分享款';
  mustPass(check('starbucks', [good((p) => { p.items = [name]; p.summary = `${name}，合購 199 元。`; p.source.quote = `【${name}】套餐組合199元`; })]), '長品名');
});

// ---------- 合併 ----------

const SRC = { url: 'https://example.com/a', title: '官方頁', type: 'official', method: 'page', verifiedAt: '2026-12-23', confidence: 'high', quote: '原文' };
const CARD = { id: 'card-a', issuer: '測試銀行', name: '測試卡', networks: [], annualFee: '免年費', summary: '測試', officialUrl: 'https://example.com/', notes: [],
  rewards: [{ id: 'card-a-general', title: '一般消費 1%', channels: ['cat-general'], rate: 1, baseRate: null, cap: { type: 'none' }, minSpend: null, requirements: [], needRegistration: false, paymentNote: null, exclusions: null, audience: 'all', validFrom: null, validUntil: null, source: SRC }] };

/**
 * 建立暫存專案並執行合併腳本。
 *   promos：{ 通路 id: 活動紀錄陣列 }；config、state：寫進暫存專案的設定檔與狀態檔（null 表示不寫）
 *   raw：{ 檔名: 內容字串 }，直接寫進 data/catalog（測壞掉的檔用）
 */
function runMerge({ promos = {}, config = fixConfig(), state = fixState(), date = T, env = {}, raw = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-promo-merge-'));
  cpSync(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'src/assets'), { recursive: true });
  cpSync(join(ROOT, 'src/assets/promo-core.js'), join(dir, 'src/assets/promo-core.js'));
  mkdirSync(join(dir, 'data/catalog'), { recursive: true });
  cpSync(join(ROOT, 'data/channels.json'), join(dir, 'data/channels.json'));
  writeFileSync(join(dir, 'data/catalog/cards-a.json'), JSON.stringify({ kind: 'cards', verified: true, cards: [CARD] }));
  for (const [ch, list] of Object.entries(promos)) writeFileSync(join(dir, 'data/catalog', `promos-${ch}.json`), JSON.stringify(doc(ch, list)));
  for (const [name, text] of Object.entries(raw)) writeFileSync(join(dir, 'data/catalog', name), text);
  if (config) writeFileSync(join(dir, 'promos.config.json'), JSON.stringify(config));
  if (state) writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify(state));
  const res = spawnSync(process.execPath, [join(dir, 'scripts/merge-research.mjs')], { encoding: 'utf8', env: { ...process.env, PROMO_CONFIG: '', PROMO_STATE: '', PROMOS_STRICT: '', BUILD_DATE: date, ...env } });
  const file = (n) => join(dir, 'data/site', n);
  const read = (n) => JSON.parse(readFileSync(file(n), 'utf8'));
  const out = { res, dir, read, bytes: (n) => readFileSync(file(n), 'utf8'), has: (n) => existsSync(file(n)), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  if (existsSync(file('promos.json'))) { out.site = read('promos.json'); out.report = read('merge-report.json'); }
  return out;
}
/** 執行合併並把結果交給 fn，結束後清掉暫存目錄。 */
const merged = (opts, fn) => { const m = runMerge(opts); try { assert.equal(m.res.status, opts.status ?? 0, m.res.stderr); return fn(m); } finally { m.cleanup(); } };
const allPromos = () => Object.fromEntries(BRAND_FILES.map((ch) => [ch, fixFile(ch).promos]));
const row = (site, ch) => site.brands.find((b) => b.channel === ch);
const idsOf = (site, ch) => site.promos.filter((p) => p.channelId === ch).map((p) => p.id);
/** 改固定狀態檔裡某個品牌的欄位。 */
const stateWith = (ch, patch, top = {}) => { const s = fixState(); Object.assign(s.brands[ch], patch); return Object.assign(s, top); };

test('合併：四個品牌的固定資料合併出來和固定的合併輸出（site/promos.json）完全一致', () => {
  merged({ promos: allPromos() }, (m) => {
    assert.deepEqual(m.site, json(join(FIX, 'site/promos.json')));
    assert.deepEqual(m.report.promos, { enabled: true, files: 4, published: 19, held: 4, withdrawn: 1, expired: 1, early: 1, overflow: 2, staleContent: 1, imageOff: 0, unconfirmed: 1, brandHidden: 0, staleBrands: ['seven-eleven'], suspectBrands: [], reviewBrands: [] });
    assert.match(m.res.stdout, /店家活動：上架 19 筆/);
    // 不放進通用的 out：counts 與 sources 都沒有店家活動
    assert.deepEqual(Object.keys(m.report.counts), ['cards', 'accounts', 'payments', 'merchants', 'invest']);
    assert.deepEqual(m.report.sources.map((s) => s.key), ['cards-a']);
    assert.deepEqual(validatePromoSite(m.site), []);
  });
});

test('P10 保留、下架、過期的不輸出；結束日是當天的仍然有效', () => {
  merged({ promos: { starbucks: fixFile('starbucks').promos } }, (m) => {
    const ids = m.site.promos.map((p) => p.id);
    for (const gone of ['starbucks-20261224-n5603', 'starbucks-20261202-n5520', 'starbucks-20261221-n5602']) assert.ok(!ids.includes(gone), gone);
    assert.ok(ids.includes('starbucks-20261224-n5601'));
    assert.equal(rec('starbucks-20261221-n5602').validUntil, '2026-12-23');
    assert.equal(rec('starbucks-20261224-n5601').validUntil, T);
    assert.deepEqual([m.report.promos.held, m.report.promos.withdrawn, m.report.promos.expired], [1, 1, 1]);
    assert.equal(m.report.promos.published, 4);
    // 輸出的紀錄多了 channelId、effectiveUntil、confirmed，不含 hold、withdrawnAt、supersedes
    for (const p of m.site.promos) {
      assert.deepEqual(Object.keys(p).slice(0, 3), ['channelId', 'effectiveUntil', 'confirmed']);
      for (const k of ['hold', 'withdrawnAt', 'supersedes']) assert.ok(!(k in p), `${p.id} 不該有 ${k}`);
    }
  });
});

test('P10 已經過了最後適用日的保留算過期，不算進「另有 n 項讀不準」；沒寫結束日的保留照算；等人確認過的消失紀錄不輸出', () => {
  const list = fixFile('starbucks').promos;
  const hold = { reason: 'text-mismatch', since: '2026-12-20', note: '測試' };
  const past = { ...structuredClone(rec('starbucks-20261221-n5602')), hold };
  const now = { ...structuredClone(rec('starbucks-20261224-n5601')), hold };
  merged({ promos: { starbucks: list.map((p) => (p.id === past.id ? past : p.id === now.id ? now : p)) } }, (m) => {
    assert.equal(row(m.site, 'starbucks').held, 2, '原本就保留、沒有期間的那一筆，加上今天是最後一天的這一筆');
    assert.deepEqual([m.report.promos.held, m.report.promos.expired], [2, 1]);
  });
  // vanished：review 已經被人清掉、每日流程還沒正式下架的這段時間，也不能重新出現
  merged({ promos: { starbucks: list }, state: stateWith('starbucks', { vanished: ['starbucks-20261224-n5601'] }) }, (m) => {
    assert.equal(row(m.site, 'starbucks').state, 'ok');
    assert.ok(!m.site.promos.some((p) => p.id === 'starbucks-20261224-n5601') && m.site.promos.length === 3);
  });
});

test('P11 指定星期的活動：最後一個適用日當天還在，隔天就不輸出', () => {
  const only = [rec('starbucks-20260701-n5404-mon')];
  assert.deepEqual([only[0].validUntil, only[0].weekdays], ['2026-12-31', [1]]);
  merged({ promos: { starbucks: only }, date: '2026-12-28', state: stateWith('starbucks', { reconciledAt: '2026-12-28', checkedAt: '2026-12-28' }) }, (m) => {
    assert.deepEqual(m.site.promos.map((p) => [p.id, p.effectiveUntil]), [['starbucks-20260701-n5404-mon', '2026-12-28']]);
  });
  merged({ promos: { starbucks: only }, date: '2026-12-29', state: stateWith('starbucks', { reconciledAt: '2026-12-29', checkedAt: '2026-12-29' }) }, (m) => {
    assert.deepEqual(m.site.promos, []);
    assert.equal(m.report.promos.expired, 1);
    assert.equal(row(m.site, 'starbucks').state, 'ok');
  });
});

test('P12 品牌的清單對照太久就整個收起；清單讀起來不對勁時照常輸出但標成 suspect；等人確認時收起', () => {
  const promos = { starbucks: fixFile('starbucks').promos };
  merged({ promos, state: stateWith('starbucks', { reconciledAt: '2026-12-20' }) }, (m) => {
    assert.deepEqual([row(m.site, 'starbucks').state, row(m.site, 'starbucks').count, m.site.promos.length], ['stale', 0, 0]);
    assert.ok(m.report.promos.staleBrands.includes('starbucks'));
    assert.equal(m.report.promos.brandHidden, 4);
    // 收起的品牌，保留中的筆數照樣算
    assert.equal(row(m.site, 'starbucks').held, 1);
  });
  merged({ promos, state: stateWith('starbucks', { reconciledAt: '2026-12-21' }) }, (m) => {
    assert.deepEqual([row(m.site, 'starbucks').state, row(m.site, 'starbucks').count], ['ok', 4]);
  });
  merged({ promos, state: stateWith('starbucks', { reconciledAt: null }) }, (m) => assert.equal(row(m.site, 'starbucks').state, 'stale'));
  for (const status of ['shrunk', 'structure']) {
    merged({ promos, state: stateWith('starbucks', { status, checkedAt: '2026-12-24', reconciledAt: '2026-12-23', failStreak: 1 }) }, (m) => {
      assert.deepEqual([row(m.site, 'starbucks').state, row(m.site, 'starbucks').count], ['suspect', 4], status);
      assert.equal(row(m.site, 'starbucks').checkedAt, '2026-12-24', '畫面要寫哪一天讀到的清單不對勁');
      assert.deepEqual(m.site.brands.filter((b) => 'checkedAt' in b).map((b) => b.channel), ['starbucks'], '其他狀態不帶');
      assert.deepEqual(validatePromoSite(m.site), []);
      assert.deepEqual(m.report.promos.suspectBrands, ['starbucks']);
    });
  }
  // 隔天半夜重建時還沒有新的對照：寫的是真正讀到的那一天，不是建置當天
  merged({ promos, date: '2026-12-25', state: stateWith('starbucks', { status: 'shrunk', checkedAt: '2026-12-24', reconciledAt: '2026-12-23', failStreak: 1 }) }, (m) => {
    assert.deepEqual([m.site.builtFor, row(m.site, 'starbucks').state, row(m.site, 'starbucks').checkedAt], ['2026-12-25', 'suspect', '2026-12-24']);
  });
  // 別種失敗（逾時）不算清單異常；清單異常但同一天後來對照成功了也不算
  merged({ promos, state: stateWith('starbucks', { status: 'timeout', checkedAt: '2026-12-24', reconciledAt: '2026-12-23', failStreak: 1 }) }, (m) => assert.equal(row(m.site, 'starbucks').state, 'ok'));
  merged({ promos, state: stateWith('starbucks', { status: 'shrunk', checkedAt: '2026-12-24', reconciledAt: '2026-12-24' }) }, (m) => assert.equal(row(m.site, 'starbucks').state, 'ok'));
  merged({ promos, state: stateWith('starbucks', { review: true }) }, (m) => {
    assert.deepEqual([row(m.site, 'starbucks').state, row(m.site, 'starbucks').count, m.site.promos.length], ['review', 0, 0]);
    assert.deepEqual(m.report.promos.reviewBrands, ['starbucks']);
  });
  // 狀態檔完全沒有這個品牌（還沒跑過）：當成沒對照過
  merged({ promos, state: { version: 1, paused: false, run: null, brands: {}, seen: {}, attest: {} } }, (m) => {
    assert.deepEqual([row(m.site, 'starbucks').state, row(m.site, 'starbucks').reconciledAt, row(m.site, 'starbucks').backlog, m.site.promos.length], ['stale', null, 0, 0]);
  });
});

test('P13 站主的緊急開關：全站暫停時什麼都不輸出；單一品牌暫停只收那個品牌', () => {
  merged({ promos: allPromos(), state: stateWith('starbucks', {}, { paused: true }) }, (m) => {
    assert.equal(m.site.paused, true);
    assert.deepEqual(m.site.promos, []);
    for (const b of m.site.brands) assert.equal(b.state, b.tier === 'auto' ? 'paused' : 'off', b.channel);
    assert.deepEqual(validatePromoSite(m.site), []);
  });
  merged({ promos: allPromos(), state: stateWith('mos', { paused: true }) }, (m) => {
    assert.equal(m.site.paused, false);
    assert.deepEqual([row(m.site, 'mos').state, row(m.site, 'mos').count, idsOf(m.site, 'mos').length], ['paused', 0, 0]);
    assert.deepEqual([row(m.site, 'starbucks').state, row(m.site, 'starbucks').count], ['ok', 4]);
    assert.equal(m.site.promos.length, 17);
  });
});

test('P14 每個品牌最多輸出 8 筆：超過的依 B7 的順序留下前 8 筆，其餘計入 overflow', () => {
  const list = fixFile('pxmart').promos;
  assert.deepEqual([list.filter((p) => !p.hold).length, list.filter((p) => p.hold).length, fixState().brands.pxmart.backlog], [10, 2, 3]);
  merged({ promos: { pxmart: list } }, (m) => {
    const r = row(m.site, 'pxmart');
    assert.deepEqual([r.count, r.overflow, r.held, r.backlog], [8, 2, 2, 3]);
    assert.equal(m.site.promos.length, 8);
    assert.equal(m.report.promos.overflow, 2);
    // B7 的順序（這裡另外寫一次，不用被測的排序函式）：當天適用的、下一個適用日較早的、firstSeenAt 較新的、id 字母序
    const key = (p) => [['today', 'today-timed'].includes(promoStatus(p, T)) ? 0 : 1, nextDay(p, T) ?? '9999', [...p.firstSeenAt].map((c) => String.fromCharCode(255 - c.charCodeAt(0))).join(''), p.id];
    const before = (a, b) => { const x = key(a); const y = key(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false; };
    const kept = m.site.promos;
    const dropped = list.filter((p) => !p.hold && !kept.some((k) => k.id === p.id));
    assert.equal(dropped.length, 2);
    for (let i = 1; i < kept.length; i++) assert.ok(before(kept[i - 1], kept[i]), `${kept[i - 1].id} 應該排在 ${kept[i].id} 前面`);
    for (const d of dropped) assert.ok(before(kept[kept.length - 1], d), `${d.id} 不應該排在留下的紀錄前面`);
    // 當天適用的都留下了，被擠掉的都不是當天適用的
    assert.ok(['today', 'today-timed'].includes(promoStatus(kept[0], T)));
    for (const d of dropped) assert.ok(!['today', 'today-timed'].includes(promoStatus(d, T)), d.id);
  });
});

test('P15 沒有設定檔或沒有任何 promos 檔：合併成功，店家活動是關閉的空結果，其他輸出不受影響', () => {
  const others = ['channels.json', 'cards.json', 'accounts.json', 'payments.json', 'merchants.json', 'invest.json'];
  const withPromos = runMerge({ promos: allPromos() });
  const noConfig = runMerge({ promos: allPromos(), config: null });
  const noFiles = runMerge({});
  const nothing = runMerge({ config: null, state: null });
  try {
    for (const m of [withPromos, noConfig, noFiles, nothing]) assert.equal(m.res.status, 0, m.res.stderr);
    for (const [m, note] of [[noConfig, '沒有 promos.config.json'], [noFiles, '沒有任何 promos 檔'], [nothing, '沒有 promos.config.json']]) {
      assert.deepEqual(m.site, { kind: 'promos', builtFor: T, enabled: false, paused: false, fresh: { agingDays: 2, hideDays: 4, contentNoteDays: 14, contentHideDays: 21 }, perBrandPublished: 8, brands: [], promos: [] });
      assert.equal(m.report.promos.note, note);
      assert.equal(m.report.promos.enabled, false);
      assert.ok(!('problems' in m.report.promos));
      assert.ok(!('promos' in m.report.counts));
      assert.match(m.res.stdout, new RegExp(`店家活動：關閉（${note}）`));
      assert.equal(m.res.stderr, '');
      assert.deepEqual(validatePromoSite(m.site), []);
    }
    // 既有的輸出逐位元組相同：有沒有店家活動都一樣
    for (const n of others) for (const m of [noConfig, noFiles, nothing]) assert.equal(m.bytes(n), withPromos.bytes(n), n);
    const { promos: _, ...rest } = withPromos.report;
    const { promos: __, ...bare } = nothing.report;
    assert.deepEqual(rest, bare);
    assert.ok(!('promos' in withPromos.report.counts));
    // PROMOS_STRICT=1 時這兩種情況也不算失敗
    const strict = runMerge({ promos: allPromos(), config: null, env: { PROMOS_STRICT: '1' } });
    try { assert.equal(strict.res.status, 0, strict.res.stderr); } finally { strict.cleanup(); }
  } finally { for (const m of [withPromos, noConfig, noFiles, nothing]) m.cleanup(); }
});

test('合併：只有店家活動的檔不算有資料，不產生空網站', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-promo-only-'));
  try {
    cpSync(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true });
    mkdirSync(join(dir, 'src/assets'), { recursive: true });
    cpSync(join(ROOT, 'src/assets/promo-core.js'), join(dir, 'src/assets/promo-core.js'));
    mkdirSync(join(dir, 'data/catalog'), { recursive: true });
    cpSync(join(ROOT, 'data/channels.json'), join(dir, 'data/channels.json'));
    writeFileSync(join(dir, 'data/catalog/promos-starbucks.json'), JSON.stringify(doc('starbucks', [])));
    const res = spawnSync(process.execPath, [join(dir, 'scripts/merge-research.mjs')], { encoding: 'utf8', env: { ...process.env, BUILD_DATE: T } });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /找不到任何資料檔/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P08 品牌改成不收錄（off、hosts 清空）：檔案驗證仍通過，合併輸出 0 筆、狀態是 off', () => {
  const cfg = fixConfig();
  const b = cfg.brands.find((x) => x.channel === 'starbucks');
  Object.assign(b, { tier: 'off', offReason: 'blocked', hosts: [] });
  mustPass(validateDoc(fixFile('starbucks'), join(FIX, 'promos-starbucks.json'), { promoConfig: cfg }));
  merged({ promos: allPromos(), config: cfg }, (m) => {
    assert.deepEqual(row(m.site, 'starbucks'), { channel: 'starbucks', name: '星巴克', tier: 'off', state: 'off', reconciledAt: null, offReason: 'blocked', promoUrl: b.promoUrl, count: 0, held: 0, overflow: 0, backlog: 0 });
    assert.deepEqual(idsOf(m.site, 'starbucks'), []);
    assert.equal(m.site.promos.length, 15);
    assert.deepEqual(validatePromoSite(m.site), []);
  });
});

test('P17 內容查核過久的不輸出；圖片來源可以整個關掉；圖片來源要讀過兩次才算複核過', () => {
  assert.equal(rec('cosmed-20261120-id3101').source.verifiedAt, '2026-12-02');
  merged({ promos: { cosmed: fixFile('cosmed').promos } }, (m) => {
    assert.ok(!idsOf(m.site, 'cosmed').includes('cosmed-20261120-id3101'));
    assert.equal(m.report.promos.staleContent, 1);
    // 查核日距 20 天的還在
    assert.ok(idsOf(m.site, 'cosmed').includes('cosmed-20261201-id3150'));
    assert.equal(m.report.promos.early, 1);
  });
  merged({ promos: { cosmed: fixFile('cosmed').promos }, date: '2026-12-29', state: stateWith('cosmed', { reconciledAt: '2026-12-29', checkedAt: '2026-12-29' }) }, (m) => {
    assert.ok(!idsOf(m.site, 'cosmed').includes('cosmed-20261201-id3150'), '查核日距 21 天就不列');
  });
  const mos = fixFile('mos').promos;
  merged({ promos: { mos } }, (m) => {
    assert.deepEqual(m.site.promos.map((p) => [p.id, p.confirmed]), [['mos-20261201-id1091-hotdog', false], ['mos-20261216-id1091-tea', true]]);
    assert.equal(m.report.promos.unconfirmed, 1);
  });
  merged({ promos: { mos }, config: { ...fixConfig(), imageSources: 'off' } }, (m) => {
    assert.deepEqual(m.site.promos, []);
    assert.deepEqual([m.report.promos.imageOff, m.report.promos.held, row(m.site, 'mos').state], [2, 1, 'ok']);
  });
  // 狀態檔沒有這一筆的核對憑據：當成還沒複核
  const noAttest = fixState();
  delete noAttest.attest['mos-20261216-id1091-tea'];
  merged({ promos: { mos }, state: noAttest }, (m) => assert.deepEqual(m.site.promos.map((p) => p.confirmed), [false, false]));
  // 光有 reads: 2 不夠：憑據要是圖片的，而且雜湊要和紀錄現況相符
  const TEA = 'mos-20261216-id1091-tea';
  assert.deepEqual([fixState().attest[TEA].kind, fixState().attest[TEA].reads], ['image', 2]);
  const attestWith = (patch) => { const s = fixState(); Object.assign(s.attest[TEA], patch); return s; };
  merged({ promos: { mos }, state: attestWith({ kind: 'text' }) }, (m) => assert.deepEqual(m.site.promos.map((p) => p.confirmed), [false, false], '文字憑據'));
  merged({ promos: { mos }, state: attestWith({ h: '0'.repeat(16) }) }, (m) => assert.deepEqual(m.site.promos.map((p) => p.confirmed), [false, false], '雜湊不符'));
  merged({ promos: { mos }, state: attestWith({ reads: 9 }) }, (m) => assert.deepEqual(m.site.promos.map((p) => p.confirmed), [false, true], '次數夠而且相符'));
  // 複核之後紀錄上的數字被改了（圖片來源的雜湊含數字）：回到還沒複核
  const edited = clone(mos);
  const tea = edited.find((p) => p.id === TEA);
  assert.match(tea.summary, /\d/);
  tea.summary = tea.summary.replace(/\d+/, '9');
  merged({ promos: { mos: edited } }, (m) => {
    assert.deepEqual(m.site.promos.map((p) => p.confirmed), [false, false]);
    assert.equal(m.report.promos.unconfirmed, 2);
  });
  // 頁面文字來源一律算複核過，不看憑據
  merged({ promos: { starbucks: fixFile('starbucks').promos }, state: { ...fixState(), attest: {} } }, (m) => {
    assert.equal(m.site.promos.length, 4);
    assert.ok(m.site.promos.every((p) => p.confirmed === true));
  });
});

test('合併：總開關關著時照算（供檢查與預覽），只是 enabled 是 false', () => {
  merged({ promos: allPromos(), config: { ...fixConfig(), enabled: false } }, (m) => {
    assert.equal(m.site.enabled, false);
    assert.equal(m.site.promos.length, 19);
    assert.equal(m.site.brands.length, 9);
    assert.match(m.res.stdout, /店家活動：總開關關著；上架 19 筆/);
  });
});

test('合併：店家活動的資料、設定檔或狀態檔有問題時整個關閉並印警告；PROMOS_STRICT=1 時失敗', () => {
  const bad = allPromos();
  bad.starbucks = [good((p) => { p.validUntil = '2026-12-29'; }), ...bad.starbucks.slice(1)];
  const cases = [
    [{ promos: bad }, /promos-starbucks\.json：schema 驗證失敗（1）/],
    [{ promos: allPromos(), raw: { 'promos-louisa.json': '{ 壞掉的 JSON' } }, /promos-louisa\.json：JSON 解析失敗/],
    [{ promos: allPromos(), state: { ...fixState(), version: 2 } }, /店家活動狀態檔不合格/],
    [{ promos: allPromos(), config: { ...fixConfig(), imageSources: 'maybe' } }, /店家活動設定檔不合格/],
    // 設定檔沒有列的品牌
    [{ promos: allPromos(), config: { ...fixConfig(), brands: fixConfig().brands.filter((b) => b.channel !== 'mos') } }, /promos-mos\.json：schema 驗證失敗.*沒有列在 promos\.config\.json 裡/],
    // 內容是合法的 JSON 但不是物件：一樣只是店家活動的問題，卡片照常寫出來
    [{ promos: allPromos(), raw: { 'promos-louisa.json': 'null' } }, /promos-louisa\.json：內容必須是物件/],
    [{ promos: allPromos(), raw: { 'promos-louisa.json': '[]' } }, /promos-louisa\.json：內容必須是物件/],
    [{ promos: allPromos(), raw: { 'promos-louisa.json': '"x"' } }, /promos-louisa\.json：內容必須是物件/],
    // 合併店家活動的過程丟出例外（BUILD_DATE 不是日期，算日期時會出錯）：接住，當成關閉
    [{ promos: allPromos(), date: '2026-13-45' }, /合併店家活動時發生錯誤/],
  ];
  for (const [opts, re] of cases) {
    merged(opts, (m) => {
      assert.match(m.res.stderr, /店家活動：有 1 個問題（只是警告，不擋合併/);
      assert.match(m.res.stderr, re);
      assert.deepEqual([m.site.enabled, m.site.brands, m.site.promos], [false, [], []]);
      assert.match(m.report.promos.problems[0], re);
      // 其他資料照常輸出
      assert.deepEqual(m.read('cards.json').map((c) => c.id), ['card-a']);
    });
    merged({ ...opts, env: { PROMOS_STRICT: '1' }, status: 1 }, (m) => {
      assert.match(m.res.stderr, re);
      assert.equal(m.site.enabled, false);
    });
  }
});

// ---------- 合併輸出的檢查 ----------

const fixSite = () => json(join(FIX, 'site/promos.json'));
/** 把一筆活動紀錄變成合併輸出的樣子。 */
const asOutput = (p, ch, effectiveUntil, confirmed = true) => { const { hold, withdrawnAt, supersedes, ...rest } = p; return { channelId: ch, effectiveUntil, confirmed, ...rest }; };

test('validatePromoSite：固定的合併輸出合格；形狀與規則不對的各種情況', () => {
  assert.deepEqual(validatePromoSite(fixSite()), []);
  const bad = (edit, re) => { const s = fixSite(); edit(s); mustFail(validatePromoSite(s), re, String(edit)); };
  bad((s) => { s.kind = 'cards'; }, /kind: 必須是 promos/);
  bad((s) => { s.builtFor = 'today'; }, /builtFor: YYYY-MM-DD/);
  bad((s) => { s.enabled = 1; }, /enabled: 必須是布林/);
  bad((s) => { delete s.fresh.hideDays; }, /fresh\.hideDays: 必須是 1 到 365 的整數/);
  bad((s) => { s.promos = {}; }, /promos: 必須是陣列/);
  bad((s) => { s.brands[0].state = 'unknown'; }, /brands\[0\]\(starbucks\)\.state: ok\|suspect\|review\|stale\|paused\|off/);
  bad((s) => { s.brands[0].channel = 'no-such-brand'; }, /不是站上的通路/);
  bad((s) => { s.brands[0].promoUrl = 'javascript:alert(1)'; }, /promoUrl: 必須是 https 網址/);
  bad((s) => { s.brands[0].count = 3; }, /brands\(starbucks\)\.count: 和 promos 裡這個品牌的筆數（4）不一致/);
  bad((s) => { s.brands[0].held = -1; }, /held: 必須是不小於 0 的整數/);
  bad((s) => { s.brands.push({ ...s.brands[0] }); }, /channel: 重複/);
  // 品牌收起了卻還有紀錄；對照日已經過久卻還標成 ok
  bad((s) => { s.brands[0].state = 'stale'; }, /品牌的狀態是 stale，不應該有輸出的紀錄/);
  bad((s) => { s.brands[0].reconciledAt = '2026-12-20'; }, /清單對照日（2026-12-20）距 builtFor（2026-12-24）已達 hideDays，狀態應該是 stale/);
  bad((s) => { s.paused = true; }, /全站 paused 時不應該有輸出的紀錄/);
  bad((s) => { s.promos[0].channelId = 'costco'; }, /品牌的狀態是 off/);
  bad((s) => { s.promos[0].channelId = 'carrefour'; }, /channelId: 必須是 brands 裡的品牌/);
  bad((s) => { s.promos[0].hold = null; }, /hold: 合併輸出不含這個欄位/);
  bad((s) => { s.promos[0].confirmed = 'yes'; }, /confirmed: 必須是布林/);
  bad((s) => { s.promos[0].effectiveUntil = '2026-12-31'; }, /effectiveUntil: 和紀錄算出來的最後適用日不一致（2026-12-28）/);
  bad((s) => { s.promos.push(clone(s.promos[0])); }, /重複 id/);
  bad((s) => { s.promos[0].title = '<b>標題</b>'.repeat(4); }, /title: 必填，30 字以內/);
  bad((s) => { s.promos[0].source.url = 'http://www.starbucks.com.tw/a'; }, /source\.url: 必須是 https 網址/);
  bad((s) => { s.promos[0].summary = '明天再來看看這個套餐。'; }, /summary: 不寫相對日期/);
  // 太早公告的、內容查核過久的
  bad((s) => { s.builtFor = '2026-11-01'; }, /距 builtFor（2026-11-01）超過 14 天才開始，不應該輸出/);
  bad((s) => { s.promos.find((p) => p.id === 'cosmed-20261201-id3150').source.verifiedAt = '2026-12-03'; }, /內容查核日距 builtFor（2026-12-24）已達 contentHideDays/);
  assert.deepEqual(validatePromoSite(null), ['data/site/promos.json: 必須是物件']);
});

/** 給 validate-site-data 用的資料夾：repo 現有的 data/site 六個檔，加上指定的 promos.json（null 表示不放）。 */
function siteDir(promoSite, report) {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-promo-site-'));
  mkdirSync(join(dir, 'site'));
  for (const f of ['channels', 'cards', 'accounts', 'payments', 'merchants', 'invest']) cpSync(join(ROOT, 'data/site', `${f}.json`), join(dir, 'site', `${f}.json`));
  cpSync(join(ROOT, 'data/channels.json'), join(dir, 'channels.json'));
  if (promoSite !== null) writeFileSync(join(dir, 'site/promos.json'), typeof promoSite === 'string' ? promoSite : JSON.stringify(promoSite));
  if (report) writeFileSync(join(dir, 'site/merge-report.json'), JSON.stringify(report));
  return dir;
}
const validateSite = (dir, env = {}) => runCli('scripts/validate-site-data.mjs', [], { DATA_DIR: dir, GEO_DIR: join(dir, 'no-geo'), ...env });

test('P16 validate-site-data：合併結果通過；過期的紀錄在 PROMOS_STRICT=1 時失敗、沒設時只警告；一律和 builtFor 比，不讀時鐘', () => {
  const dirs = [];
  const make = (...a) => { const d = siteDir(...a); dirs.push(d); return d; };
  try {
    const ok = make(fixSite());
    for (const env of [{}, { PROMOS_STRICT: '1' }, { PROMOS_STRICT: '1', BUILD_DATE: '2027-01-15' }]) {
      const r = validateSite(ok, env);
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stderr, /店家活動/);
    }
    // 手動塞一筆最後適用日早於 builtFor 的紀錄
    const stale = fixSite();
    stale.promos.push(asOutput(rec('starbucks-20261221-n5602'), 'starbucks', '2026-12-23'));
    row(stale, 'starbucks').count += 1;
    const dir = make(stale);
    const strict = validateSite(dir, { PROMOS_STRICT: '1' });
    assert.equal(strict.status, 1);
    assert.match(strict.stderr, /店家活動：data\/site\/promos\.json: promos\[19\]\(starbucks-20261221-n5602\)\.effectiveUntil: 最後適用日 2026-12-23 早於這份檔的 builtFor（2026-12-24）/);
    const soft = validateSite(dir);
    assert.equal(soft.status, 0, soft.stderr);
    assert.match(soft.stderr, /店家活動：有 1 個問題（只是警告，不擋建置/);
    assert.match(soft.stdout, /data\/site 驗證通過/);
    // 檔案不存在 → 通過；不是合法的 JSON → 依 PROMOS_STRICT
    assert.equal(validateSite(make(null), { PROMOS_STRICT: '1' }).status, 0);
    const broken = make('{ 壞掉');
    assert.equal(validateSite(broken, { PROMOS_STRICT: '1' }).status, 1);
    assert.equal(validateSite(broken).status, 0);
    // 合併時因為資料有問題而整個關閉的情況，檢查也看得到
    const off = { kind: 'promos', builtFor: T, enabled: false, paused: false, fresh: fixSite().fresh, perBrandPublished: 8, brands: [], promos: [] };
    const report = { dropped: [], promos: { enabled: false, note: '資料有問題，店家活動整個關閉', problems: ['promos-mos.json：schema 驗證失敗（1）'] } };
    const closed = make(off, report);
    const r = validateSite(closed, { PROMOS_STRICT: '1' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /店家活動：合併時的問題：promos-mos\.json：schema 驗證失敗/);
    assert.equal(validateSite(closed).status, 0);
    assert.equal(validateSite(make(off), { PROMOS_STRICT: '1' }).status, 0);
  } finally { for (const d of dirs) rmSync(d, { recursive: true, force: true }); }
});

test('repo 的資料：自動對照的品牌各有一個活動檔、有狀態檔，npm scripts 照規格的名稱', () => {
  // 這裡只看檔案在不在、是不是對的品牌；內容合不合格是 npm run validate 的事
  // （每天更新的資料有問題時只該讓店家活動關閉，不該讓整套測試失敗）
  const root = json(join(ROOT, 'promos.config.json'));
  const auto = root.brands.filter((b) => b.tier === 'auto').map((b) => b.channel);
  for (const ch of auto) {
    const file = join(ROOT, 'data/catalog', `promos-${ch}.json`);
    assert.ok(existsSync(file), `缺少 ${file}`);
    const d = json(file);
    assert.deepEqual([d.kind, d.channelId, Array.isArray(d.promos)], ['promos', ch, true]);
  }
  assert.equal(json(join(ROOT, 'data/promo-state.json')).version, 1);
  const scripts = json(join(ROOT, 'package.json')).scripts;
  assert.equal(scripts['promos:probe'], 'node scripts/promo-probe.mjs');
  assert.equal(scripts['promos:guard'], 'node scripts/promo-guard.mjs --base=${PROMO_BASE:-origin/main}');
  // 每日流程的本機檢查：規格 7.5 列的每一步都在，而且順序不變
  const steps = [
    'PROMOS_STRICT=1 node scripts/validate-research.mjs data/catalog/*.json',
    'node scripts/merge-research.mjs',
    'PROMOS_STRICT=1 node scripts/validate-site-data.mjs',
    'node scripts/promo-guard.mjs --base=${PROMO_BASE:-origin/main}',
    'node scripts/promo-render-check.mjs',
    'node --test tests/*.test.mjs',
    'node build.mjs && node scripts/check-dist.mjs',
    'PROMOS_PREVIEW=1 OUT_DIR=dist-precheck node build.mjs && node scripts/check-dist.mjs dist-precheck',
  ];
  assert.equal(scripts['promos:precheck'], steps.join(' && '));
  // 既有的指令不變
  assert.equal(scripts.validate, 'node scripts/validate-research.mjs data/catalog/*.json && node scripts/validate-site-data.mjs');
  assert.equal(scripts.merge, 'node scripts/merge-research.mjs');
});

test('V24 全聯「憑卡」「卡友」：官網沒說是哪一種卡時只能用固定的寫法，條件要全部成立，不能拿來當成「不知道就寫未說明」的後門', () => {
  const U = PROMO_CARD_UNSTATED;
  const card = (edit) => {
    const p = rec('pxmart-20261218-bb-20261218-7c20de');
    Object.assign(p, { title: '指定商品買一送一', summary: '憑卡同品項買兩件，只收一件的錢。', payLimit: U.payLimit, needsMembership: true, memberNote: U.memberNote, conditions: [U.condition, '要同品項一次買兩件'] });
    Object.assign(p.source, { title: '憑卡買一送一', quote: '2026/12/18-12/30 憑卡買一送一', confidence: 'medium' });
    if (edit) edit(p);
    return p;
  };
  mustPass(check('pxmart', [card()]));
  mustPass(check('pxmart', [card((p) => { p.source.title = '卡友特惠價'; p.source.quote = '2026/12/18-12/30 卡友特惠價'; })]));
  const cases = [
    [(p) => { p.source.title = '本檔必買'; p.source.quote = '2026/12/18-12/30 買一送一'; }, /只能用在官方原文寫「憑卡」或「卡友」/],
    [(p) => { p.source.quote = '2026/12/18-12/30 憑玉山聯名卡買一送一'; p.source.title = '憑卡買一送一'; }, /官方原文寫了「玉山聯名卡」/],
    [(p) => { p.needsMembership = null; p.memberNote = null; }, /memberNote 必須是/],
    [(p) => { p.memberNote = '限福利卡'; }, /memberNote 必須是/],
    [(p) => { p.conditions.reverse(); }, /conditions\[0\]: .*第一條必須是/],
    [(p) => { p.source.confidence = 'high'; }, /最高只能 medium/],
    [(p) => { p.payLimit = '限指定卡，官網未說明'; }, /只能用固定的寫法/],
    [(p) => { p.payLimit = '卡別不明'; }, /只能用固定的寫法/],
    // 不寫限制、改用 ack 放行：這兩個詞不行
    [(p) => { p.payLimit = null; p.source.ack = ['pay', 'member']; p.source.note = '不構成限制'; }, /payLimit: 官方原文寫了「憑卡」.*不能用 source\.ack 放行/],
  ];
  for (const [edit, re] of cases) mustFail(check('pxmart', [card(edit)]), re);
  // 沒寫 payLimit 的唯一例外是會員卡或福利卡；原文同時有付款卡或支付就不適用，也不能用 ack 放行
  const member = (quote, ack) => card((p) => { p.payLimit = null; p.memberNote = '限會員卡'; p.conditions = ['要同品項一次買兩件']; p.source.quote = `2026/12/18-12/30 ${quote}`; if (ack) { p.source.ack = ['pay']; p.source.note = '不構成限制'; } });
  mustPass(check('pxmart', [member('福利卡 憑卡買一送一')]));
  for (const q of ['限玉山銀行 憑卡買一送一', '限玉山信用卡 憑卡買一送一', 'PX Pay 卡友特惠價', '福利卡 玉山信用卡 憑卡買一送一']) mustFail(check('pxmart', [member(q, true)]), /payLimit: 官方原文寫了「(?:憑卡|卡友)」/);
  // 「憑某某卡」是付款限制
  mustFail(check('pxmart', [card((p) => { p.payLimit = null; p.summary = '同品項買兩件，只收一件的錢。'; p.memberNote = '限會員'; p.conditions = ['要同品項一次買兩件']; p.source.title = '買一送一'; p.source.quote = '2026/12/18-12/30 憑中信卡買一送一'; })]), /payLimit: source\.quote 提到「憑中信卡」/);
  // 原文寫了付款方式就不能說未說明；「第一波憑卡」不是第一銀行
  for (const w of ['刷卡', '街口', '樂天卡友']) mustFail(check('pxmart', [card((p) => { p.source.quote = `2026/12/18-12/30 ${w} 憑卡買一送一`; })]), /payLimit 要照寫是哪一種卡/);
  mustPass(check('pxmart', [card((p) => { p.source.title = '第一波憑卡買一送一'; })]));
  for (const v of ['無', '沒有限制', '需憑卡（卡別官網沒提）']) mustFail(check('pxmart', [card((p) => { p.payLimit = v; })]), /只能用固定的寫法/);
  // 其他品牌不能用
  mustFail(check('starbucks', [good((p) => { p.payLimit = U.payLimit; p.needsMembership = true; p.memberNote = U.memberNote; p.conditions = [U.condition]; p.source.quote = '憑卡套餐組合199元'; p.source.confidence = 'medium'; })]), /只給 pxmart 用/);
});
