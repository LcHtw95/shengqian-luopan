// 店家活動的設定檔、狀態檔、固定測試資料與階段 0 的殼。
// 不連網路；要寫檔的測試都寫在系統暫存目錄，不動 repo 裡的檔案。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validatePromoConfig, loadPromoConfig, promoConfigPath, promoBrand, emptyPromoState, validatePromoState, loadPromoState, promoStatePath,
  promoAttestHash, PROMO_MECHANICS, PROMO_PERIOD_BASES, PROMO_HOLD_REASONS, PROMO_STORE_SCOPES, PROMO_METHODS, PROMO_BRAND_STATES, PROMO_LIMIT_BOUNDS, PROMO_LIMIT_OPTIONAL, newItemLimits, promoLimit,
} from '../scripts/promo-config.mjs';
import { parsePeriod, resolvePeriod, parseListedDates, NO_YEAR } from '../scripts/promo-dates.mjs';
import { effectiveUntil, contentFreshness, brandFreshness, sortPromos, addDays, daysBetween, promoStatus, NO_DAY } from '../src/assets/promo-core.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'tests/fixtures/promos');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const channels = json(join(ROOT, 'data/channels.json'));
const rootConfig = () => json(join(ROOT, 'promos.config.json'));
const fixConfig = () => json(join(FIX, 'promos.config.json'));
const fixState = () => json(join(FIX, 'promo-state.json'));
const BRAND_FILES = ['starbucks', 'cosmed', 'mos', 'pxmart'];
const catalog = Object.fromEntries(BRAND_FILES.map((ch) => [ch, json(join(FIX, `promos-${ch}.json`))]));
const T = '2026-12-24';
const AUTO = ['starbucks', 'louisa', 'seven-eleven', 'mos', 'pxmart', 'cosmed'];
const USER_AGENT = 'Mozilla/5.0 (compatible; promo-freshness-check/1.0)';

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'promo-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ----- 根目錄的設定檔 -----

test('根目錄的 promos.config.json：合格、用戶端名稱不含站名與網址', () => {
  const cfg = rootConfig();
  assert.deepEqual(validatePromoConfig(cfg, channels), []);
  // enabled、imageSources、initialization 是站主平常會切換的開關（手冊第 1、8 節與「上線與回復」），這裡不寫死現在的值：
  // 寫死的話，站主照手冊改了開關，CI 與每一個資料合併請求的檢查都會失敗。值合不合格由上面的 validatePromoConfig 管
  assert.equal(typeof cfg.enabled, 'boolean');
  assert.equal(cfg.userAgent, USER_AGENT);
  assert.ok(!/https?:|luopan|www\./i.test(cfg.userAgent));
  assert.deepEqual(cfg.fresh, { agingDays: 2, hideDays: 4, contentNoteDays: 14, contentHideDays: 21 });
  assert.deepEqual(Object.keys(cfg.limits).sort(), [...Object.keys(PROMO_LIMIT_BOUNDS), ...Object.keys(PROMO_LIMIT_OPTIONAL)].sort());
  assert.equal(cfg.limits.perBrandPublished, 8);
  assert.equal(cfg.limits.delayMs, 3000);
  assert.ok(cfg.limits.minutesPerRun <= 30);
});

test('根目錄的設定檔：自動對照的品牌只能是這 6 個、另外 9 個不收錄，原因照規格', () => {
  const cfg = rootConfig();
  assert.equal(cfg.brands.length, 15);
  // 站主可以照手冊第 8 節把 6 個裡的某一個改成 off（官網開始擋、讀不準），所以只要求「自動對照的不會多出別的」
  assert.deepEqual(cfg.brands.filter((b) => AUTO.includes(b.channel)).map((b) => b.channel), AUTO);
  assert.deepEqual(cfg.brands.filter((b) => b.tier === 'auto' && !AUTO.includes(b.channel)), []);
  assert.deepEqual(Object.fromEntries(cfg.brands.filter((b) => b.tier === 'off' && !AUTO.includes(b.channel)).map((b) => [b.channel, b.offReason])), {
    hilife: 'blocked', familymart: 'host-closed', carrefour: 'host-closed', kfc: 'host-closed',
    mcdonalds: 'blocked', okmart: 'blocked', watsons: 'blocked', poya: 'blocked', costco: 'terms',
  });
  // 可以發請求的主機只有這六個
  const HOSTS = ['www.7-11.com.tw', 'www.cosmed.com.tw', 'www.louisacoffee.co', 'www.mos.com.tw', 'www.pxmart.com.tw', 'www.starbucks.com.tw'];
  assert.deepEqual(cfg.brands.flatMap((b) => b.hosts).filter((h) => !HOSTS.includes(h)), []);
  for (const b of cfg.brands.filter((x) => x.tier === 'auto')) {
    assert.ok(b.robots.summary && b.terms.summary, b.channel);
    assert.ok(b.listUrls.every((u) => b.hosts.includes(new URL(u).hostname)), b.channel);
    assert.ok(b.note, b.channel);
  }
  for (const b of cfg.brands.filter((x) => x.tier === 'off' && !AUTO.includes(x.channel))) {
    assert.deepEqual(b.hosts, [], b.channel);
    assert.equal(b.listUrls, undefined, b.channel);
    assert.ok(b.note, b.channel);
  }
  // 只有清單就是內容的品牌才設 detailOnList
  assert.deepEqual(cfg.brands.filter((b) => b.detailOnList).map((b) => b.channel), ['seven-eleven']);
  assert.equal(promoBrand(cfg, 'mos').absent, 'gone');
  assert.equal(promoBrand(cfg, 'starbucks').absent, 'gone');
  assert.equal(promoBrand(cfg, 'cosmed').absent, 'ignore');
  assert.equal(promoBrand(cfg, 'momo'), null);
  assert.equal(promoBrand(null, 'mos'), null);
  // 讀圖用的工具在更新環境確認過，寫在摩斯那一項的備註
  assert.match(promoBrand(cfg, 'mos').note, /convert/);
  assert.match(promoBrand(cfg, 'mos').note, /pdftotext/);
});

// ----- validatePromoConfig -----

const oneError = (mutate, pattern) => {
  const cfg = fixConfig();
  mutate(cfg, (id) => cfg.brands.find((b) => b.channel === id));
  const errors = validatePromoConfig(cfg, channels);
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], pattern);
  assert.ok(errors[0].startsWith('promos.config.json: '));
};

test('P07 validatePromoConfig：規格列的七種錯誤各報一個', () => {
  oneError((c, b) => { delete b('hilife').offReason; }, /（hilife）\.offReason 必須是/);
  oneError((c, b) => { b('mos').hosts = ['*.mos.com.tw']; }, /brands\[3\]（mos）\.hosts.*萬用字元/);
  oneError((c, b) => { b('hilife').promoUrl = 'http://www.hilife.com.tw/page/activity'; }, /（hilife）\.promoUrl 必須是 https 網址/);
  oneError((c, b) => { b('costco').channel = 'no-such-shop'; }, /channel 不在 data\/channels\.json 裡/);
  oneError((c, b) => { delete b('cosmed').robots; }, /（cosmed）\.robots 必須有 checkedAt/);
  oneError((c, b) => { delete b('cosmed').terms; }, /（cosmed）\.terms 必須有 checkedAt/);
  oneError((c, b) => { b('louisa').absent = 'keep'; }, /（louisa）\.absent 必須是 gone、ignore 之一/);
  oneError((c) => { c.imageSources = 'auto'; }, /imageSources 必須是 "on" 或 "off"/);
  // 清單入口的主機不在白名單裡
  oneError((c, b) => { b('louisa').listUrls = ['https://louisacoffee.co/news']; }, /（louisa）\.listUrls 的主機不在 hosts 裡/);
});

test('validatePromoConfig：主機、網址與品牌欄位的其他錯誤', () => {
  for (const bad of ['www.mos.com.tw/news', 'https://www.mos.com.tw', 'WWW.MOS.COM.TW', 'www.mos.com.tw:8443', 'mos', '', ' www.mos.com.tw', '.mos.com.tw', 42]) {
    oneError((c, b) => { b('mos').hosts = [bad]; }, /hosts 只能放完整的主機名稱/);
  }
  oneError((c, b) => { b('mos').hosts = []; }, /hosts 至少要有一個主機/);
  oneError((c, b) => { b('mos').hosts = ['www.mos.com.tw', 'www.mos.com.tw']; }, /hosts 有重複/);
  oneError((c, b) => { b('mos').hosts = 'www.mos.com.tw'; }, /hosts 必須是陣列/);
  oneError((c, b) => { b('mos').promoUrl = 'http://www.mos.com.tw/index.aspx'; }, /promoUrl 必須是 https 網址/);
  oneError((c, b) => { b('mos').promoUrl = 'https://weborder.mos.com.tw/'; }, /promoUrl 的主機不在 hosts 裡/);
  oneError((c, b) => { b('hilife').promoUrl = 'javascript:alert(1)'; }, /promoUrl 必須是 https 網址/);
  oneError((c, b) => { b('mos').listUrls = []; }, /listUrls 必須是至少一項的陣列/);
  oneError((c, b) => { b('mos').listUrls = ['http://www.mos.com.tw/index.aspx']; }, /listUrls 必須都是 https 網址/);
  oneError((c, b) => { b('mos').absent = 'maybe'; }, /absent 必須是 gone、ignore 之一/);
  oneError((c, b) => { b('mos').minItems = 0; }, /minItems/);
  oneError((c, b) => { b('mos').maxRequests = 1000; }, /maxRequests/);
  oneError((c, b) => { b('mos').tier = 'manual'; }, /tier 必須是 auto、off 之一/);
  oneError((c, b) => { b('mos').offReason = 'blocked'; }, /offReason 只有 tier 是 off 時才能填/);
  oneError((c, b) => { b('hilife').offReason = 'lazy'; }, /offReason 必須是/);
  oneError((c, b) => { b('mos').robots = { checkedAt: '2026/12/24', summary: 'x' }; }, /robots 必須有 checkedAt/);
  oneError((c, b) => { b('mos').terms = { checkedAt: '2026-12-24', summary: '  ' }; }, /terms 必須有 checkedAt/);
  oneError((c, b) => { b('mos').detailOnList = 'yes'; }, /detailOnList/);
  oneError((c, b) => { b('mos').note = '<b>注意</b>'; }, /note 必須是 300 個字以內的純文字/);
  oneError((c) => { c.brands.push({ ...c.brands[0] }); }, /channel 重複/);
  oneError((c) => { c.brands = []; }, /brands 必須是至少一項的陣列/);
  oneError((c) => { c.brands[0] = 'starbucks'; }, /brands\[0\] 必須是物件/);
});

test('validatePromoConfig：總開關、用戶端名稱、新鮮度與上限', () => {
  oneError((c) => { c.enabled = 'true'; }, /enabled 必須是 true 或 false/);
  oneError((c) => { delete c.enabled; }, /enabled/);
  oneError((c) => { c.imageSources = true; }, /imageSources/);
  // 不可以偽裝成一般瀏覽器
  for (const ua of ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0']) {
    oneError((c) => { c.userAgent = ua; }, /userAgent 不可以偽裝成一般瀏覽器/);
  }
  for (const ua of ['', 'bot', 'x'.repeat(201), 'promo-check/1.0\nX-Extra: 1', ' promo-check/1.0', '省錢羅盤/1.0 活動檢查', null]) {
    oneError((c) => { c.userAgent = ua; }, /userAgent 必須是/);
  }
  // 站主之後可以改成自報站名與說明頁網址的寫法，這種是合格的
  const named = fixConfig();
  named.userAgent = 'ExampleSiteBot/1.0 (+https://example.com/about/)';
  assert.deepEqual(validatePromoConfig(named, channels), []);

  oneError((c) => { c.fresh.agingDays = 4; }, /fresh\.agingDays 必須小於 fresh\.hideDays/);
  oneError((c) => { c.fresh.contentNoteDays = 21; }, /fresh\.contentNoteDays 必須小於 fresh\.contentHideDays/);
  oneError((c) => { c.fresh.hideDays = 0; }, /fresh\.hideDays/);
  oneError((c) => { c.fresh = null; }, /fresh 必須是物件/);
  oneError((c) => { c.limits.delayMs = 200; }, /limits\.delayMs 必須是 1000 到 60000 的整數/);
  oneError((c) => { c.limits.maxRedirects = 10; }, /limits\.maxRedirects/);
  oneError((c) => { delete c.limits.tileHeight; }, /limits\.tileHeight/);
  oneError((c) => { c.limits.perBrandPublished = 5.5; }, /limits\.perBrandPublished/);
  oneError((c) => { c.limits.requestsPerSecond = 10; }, /limits\.requestsPerSecond 不是認得的設定/);
  oneError((c) => { c.limits.requestsPerRun = 300; }, /requestsPerRun 不可以大於 limits\.requestsPerDay/);
  oneError((c) => { c.limits.newItemsPerBrand = 20; }, /newItemsPerBrand 不可以大於 limits\.newItemsPerRun/);
  oneError((c) => { c.limits = []; }, /limits 必須是物件/);

  assert.deepEqual(validatePromoConfig(null, channels), ['promos.config.json: 必須是物件']);
  assert.deepEqual(validatePromoConfig([], channels), ['promos.config.json: 必須是物件']);
  // 沒給通路清單時不做「是不是站上的通路」這一項
  const unknown = fixConfig();
  unknown.brands.find((b) => b.channel === 'costco').channel = 'no-such-shop';
  assert.deepEqual(validatePromoConfig(unknown), []);
  assert.equal(validatePromoConfig(unknown, ['starbucks']).length, 8); // 9 個品牌裡只有星巴克認得
  assert.equal(validatePromoConfig(unknown, new Set(channels.channels.map((c) => c.id))).length, 1);
});

test('loadPromoConfig：沒有檔案回傳 null，PROMO_CONFIG 可以指到別的檔，不合格就丟錯', (t) => {
  const dir = tmp(t);
  assert.equal(loadPromoConfig(dir, {}), null);
  assert.equal(promoConfigPath(dir, {}), join(dir, 'promos.config.json'));
  assert.equal(promoConfigPath(dir, { PROMO_CONFIG: 'x/y.json' }), join(dir, 'x/y.json'));
  assert.equal(promoConfigPath(dir, { PROMO_CONFIG: '/abs/y.json' }), '/abs/y.json');

  // 專案根目錄：預設讀根目錄那一份，PROMO_CONFIG 指到固定資料（開著）
  assert.deepEqual(loadPromoConfig(ROOT, {}), rootConfig());
  const fixture = loadPromoConfig(ROOT, { PROMO_CONFIG: 'tests/fixtures/promos/promos.config.json' });
  assert.equal(fixture.enabled, true);
  assert.deepEqual(fixture, fixConfig());

  // 目錄裡沒有 data/channels.json 時照樣能讀（不檢查通路）
  writeFileSync(join(dir, 'promos.config.json'), JSON.stringify(fixConfig()));
  assert.equal(loadPromoConfig(dir, {}).brands.length, 9);
  // 有 data/channels.json 就會檢查品牌是不是站上的通路
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data/channels.json'), JSON.stringify({ channels: [{ id: 'starbucks' }] }));
  assert.throws(() => loadPromoConfig(dir, {}), /店家活動設定檔不合格[\s\S]*louisa[\s\S]*不在 data\/channels\.json 裡/);
  writeFileSync(join(dir, 'bad.json'), '{ "enabled": tru');
  assert.throws(() => loadPromoConfig(dir, { PROMO_CONFIG: 'bad.json' }), /不是合法的 JSON/);
  writeFileSync(join(dir, 'wild.json'), JSON.stringify({ ...fixConfig(), userAgent: 'x' }));
  assert.throws(() => loadPromoConfig(dir, { PROMO_CONFIG: 'wild.json' }), /userAgent/);
  assert.equal(loadPromoConfig(dir, { PROMO_CONFIG: 'missing.json' }), null);
});

// ----- 狀態檔 -----

test('狀態檔：固定資料合格；初始狀態是空的而且每次都是新物件', () => {
  assert.deepEqual(validatePromoState(fixState()), []);
  assert.deepEqual(emptyPromoState(), { version: 1, paused: false, run: null, brands: {}, seen: {}, attest: {} });
  assert.deepEqual(validatePromoState(emptyPromoState()), []);
  assert.notEqual(emptyPromoState(), emptyPromoState());
  assert.notEqual(emptyPromoState().brands, emptyPromoState().brands);
});

test('validatePromoState：形狀不對的各種情況各報一個錯誤', () => {
  const one = (mutate, pattern) => {
    const s = fixState();
    mutate(s);
    const errors = validatePromoState(s);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], pattern);
  };
  one((s) => { s.version = 2; }, /version 必須是 1/);
  one((s) => { s.paused = 'no'; }, /paused/);
  one((s) => { s.run.date = '12/24'; }, /run 必須是 null/);
  one((s) => { s.run.requests = -1; }, /run\.requests/);
  one((s) => { s.brands.mos.status = 'weird'; }, /brands\.mos\.status 不是認得的值/);
  one((s) => { s.brands.mos.reconciledAt = '2026-12-24T03:00:00Z'; }, /brands\.mos\.reconciledAt/);
  one((s) => { s.brands.mos.recent = '11111111'; }, /brands\.mos\.recent/);
  one((s) => { s.brands.mos.review = 1; }, /brands\.mos\.review/);
  one((s) => { delete s.brands.mos.backlog; }, /brands\.mos\.backlog/);
  one((s) => { s.seen.mos.id1091.fp = 'xyz'; }, /seen\.mos\.id1091\.fp/);
  one((s) => { s.seen.mos.id1091.dh = ''; }, /seen\.mos\.id1091\.dh/);
  one((s) => { s.seen.mos.id1091.first = '2026-12-25'; }, /first 不可以晚於 last/);
  one((s) => { s.seen.mos.id1091.cls = 'new'; }, /cls 必須是 promo、skip、hold 之一/);
  one((s) => { delete s.seen.starbucks.n5552.why; }, /why 必填/);
  one((s) => { s.seen.mos['ID 1091'] = s.seen.mos.id1091; }, /鍵不符合 sourceKey 的格式/);
  one((s) => { s.attest['mos-20261201-id1091-hotdog'].reads = 0; }, /reads 必須是不小於 1 的整數/);
  one((s) => { s.attest['mos-20261201-id1091-hotdog'].kind = 'pdf'; }, /kind 必須是 text 或 image/);
  one((s) => { s.attest['mos-20261201-id1091-hotdog'].h = 'ABCDEF0123456789'; }, /\.h 必須是 16 碼/);
  one((s) => { s.attest['mos-20261201-id1091-hotdog'].at = null; }, /\.at 必須是日期/);
  one((s) => { s.seen = []; }, /seen 必須是物件/);
  one((s) => { delete s.attest; }, /attest 必須是物件/);
  assert.deepEqual(validatePromoState(undefined), ['promo-state.json: 必須是物件']);
  // run 可以是 null（還沒跑過）
  const fresh = fixState();
  fresh.run = null;
  assert.deepEqual(validatePromoState(fresh), []);
});

test('loadPromoState：沒有檔案回傳初始狀態，PROMO_STATE 可以指到別的檔，不合格就丟錯', (t) => {
  const dir = tmp(t);
  assert.deepEqual(loadPromoState(dir, {}), emptyPromoState());
  assert.equal(promoStatePath(dir, {}), join(dir, 'data/promo-state.json'));
  assert.deepEqual(loadPromoState(ROOT, { PROMO_STATE: 'tests/fixtures/promos/promo-state.json' }), fixState());
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify({ ...fixState(), paused: true }));
  assert.equal(loadPromoState(dir, {}).paused, true);
  writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify({ version: 1 }));
  assert.throws(() => loadPromoState(dir, {}), /店家活動狀態檔不合格/);
  writeFileSync(join(dir, 'data/promo-state.json'), 'not json');
  assert.throws(() => loadPromoState(dir, {}), /不是合法的 JSON/);
});

// ----- 核對憑據的雜湊 -----

test('promoAttestHash：期間欄位、引句或畫面上看得到的任何一欄被改就變；查核日與保留不影響', () => {
  const text = catalog.starbucks.promos.find((p) => p.id === 'starbucks-20261202-n5542');
  const image = catalog.mos.promos.find((p) => p.id === 'mos-20261201-id1091-hotdog');
  const clone = (p, f) => { const q = structuredClone(p); f(q); return q; };
  const h = promoAttestHash(text);
  assert.match(h, /^[0-9a-f]{16}$/);
  assert.equal(promoAttestHash(structuredClone(text)), h);
  for (const f of [
    (q) => { q.validUntil = '2026-12-31'; }, (q) => { q.validFrom = '2026-12-01'; }, (q) => { q.ongoing = true; },
    (q) => { q.period.text = '2026/12/2(三) -12/31(四)'; }, (q) => { q.period.basis = 'year-inferred'; },
    (q) => { q.period.alt = { text: '12/2-12/30', where: '頁尾' }; }, (q) => { q.weekdays = [1]; }, (q) => { q.onDates = ['2026-12-02']; },
    (q) => { q.source.quote += '。'; }, (q) => { q.source.method = 'pdf'; },
  ]) assert.notEqual(promoAttestHash(clone(text, f)), h);
  // 畫面上看得到的欄位：改一個字也要重新核對
  for (const f of [(q) => { q.title = '好友分享：第二杯 5 折'; }, (q) => { q.summary += '。'; }, (q) => { q.items.push('x'); }, (q) => { q.mechanic = 'gift'; }, (q) => { q.conditions.push('x'); }, (q) => { q.conditions = q.conditions.slice(1); },
    (q) => { q.payLimit = '限某一張卡'; }, (q) => { q.needsMembership = q.needsMembership === true ? null : true; }, (q) => { q.memberNote = 'x'; }, (q) => { q.timeText = '每天 19:00 之後'; }, (q) => { q.howLimit = 'x'; },
    (q) => { q.storeScope.note = 'x'; }, (q) => { q.storeScope.type = 'excludes'; }, (q) => { q.storeScope.listUrl = 'https://www.starbucks.com.tw/x'; }, (q) => { q.source.url += '1'; }, (q) => { q.source.confidence = 'low'; }]) {
    assert.notEqual(promoAttestHash(clone(text, f)), h, String(f));
  }
  // 查核日、保留、第一次看到的日期不影響
  for (const f of [(q) => { q.source.verifiedAt = '2026-12-30'; }, (q) => { q.hold = null; }, (q) => { q.firstSeenAt = '2026-12-01'; }]) assert.equal(promoAttestHash(clone(text, f)), h);
  // 圖片來源也一樣
  const hi = promoAttestHash(image);
  assert.ok(image.summary.includes('75 元'));
  assert.notEqual(promoAttestHash(clone(image, (q) => { q.summary = q.summary.replace('75 元', '70 元'); })), hi);
  assert.notEqual(promoAttestHash(clone(image, (q) => { q.title += ' 2 件'; })), hi);
  assert.notEqual(promoAttestHash(clone(image, (q) => { q.summary += ' 原價 80 元'; })), hi);
  assert.notEqual(promoAttestHash(clone(image, (q) => { q.items.push('第 2 件'); })), hi);
  assert.notEqual(promoAttestHash(clone(image, (q) => { q.title += '（指定品項）'; })), hi);
  // 壞掉的輸入不丟錯
  assert.match(promoAttestHash({}), /^[0-9a-f]{16}$/);
  assert.match(promoAttestHash(null), /^[0-9a-f]{16}$/);
});

// ----- 固定測試資料 -----

test('固定資料的設定檔：開著、6 個自動對照加 3 個不收錄，其餘和根目錄那一份相同', () => {
  const cfg = fixConfig();
  const root = rootConfig();
  assert.deepEqual(validatePromoConfig(cfg, channels), []);
  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.brands.filter((b) => b.tier === 'auto').map((b) => b.channel), AUTO);
  assert.deepEqual(cfg.brands.filter((b) => b.tier === 'off').map((b) => b.offReason), ['blocked', 'host-closed', 'terms']);
  assert.equal(cfg.userAgent, USER_AGENT);
  assert.deepEqual(cfg.limits, root.limits);
  assert.deepEqual(cfg.fresh, root.fresh);
  for (const b of cfg.brands) {
    const r = promoBrand(root, b.channel);
    if (b.tier === 'auto' && r.tier === 'off') continue; // 站主把這個品牌改成不自動讀取了，固定資料照舊
    assert.deepEqual({ ...b, note: null }, { ...r, note: null }, b.channel);
  }
});

const all = BRAND_FILES.flatMap((ch) => catalog[ch].promos.map((p) => ({ ch, p })));
const find = (id) => all.find((x) => x.p.id === id).p;

test('固定資料的活動檔：形狀、id 規則與列舉', () => {
  const ids = new Set();
  for (const ch of BRAND_FILES) {
    const file = catalog[ch];
    assert.deepEqual(Object.keys(file), ['kind', 'channelId', 'promos']);
    assert.equal(file.kind, 'promos');
    assert.equal(file.channelId, ch);
    assert.ok(file.promos.length <= fixConfig().limits.maxRecordsPerFile);
    for (const p of file.promos) {
      assert.ok(!ids.has(p.id), `重複的 id ${p.id}`);
      ids.add(p.id);
      const seg = p.ongoing ? 'ongoing' : (p.validFrom || p.firstSeenAt).replaceAll('-', '');
      assert.match(p.sourceKey, /^[a-z0-9][a-z0-9-]{1,39}$/, p.id);
      const m = p.id.match(/^(.*?)(?:-r([2-9]))?$/);
      const base = `${ch}-${seg}-${p.sourceKey}`;
      assert.ok(m[1] === base || (m[1].startsWith(`${base}-`) && /^[a-z0-9]{1,8}$/.test(m[1].slice(base.length + 1))), `${p.id} 不符合 id 規則`);
      assert.ok(PROMO_MECHANICS.includes(p.mechanic), p.id);
      assert.ok(PROMO_PERIOD_BASES.includes(p.period.basis), p.id);
      assert.ok(PROMO_STORE_SCOPES.includes(p.storeScope.type), p.id);
      assert.ok(PROMO_METHODS.includes(p.source.method), p.id);
      assert.equal(p.source.type, 'merchant', p.id);
      if (p.hold) assert.ok(PROMO_HOLD_REASONS.includes(p.hold.reason), p.id);
      assert.ok([...p.title].length <= 30 && [...p.summary].length <= 80, p.id);
      assert.ok([...p.source.quote].length <= 80, p.id);
      const hosts = promoBrand(fixConfig(), ch).hosts;
      for (const u of [p.source.url, p.source.image, p.storeScope.listUrl].filter(Boolean)) assert.ok(hosts.includes(new URL(u).hostname), `${p.id} ${u}`);
      if (p.source.method === 'image') { assert.ok(p.source.image, p.id); assert.notEqual(p.source.confidence, 'high', p.id); }
    }
  }
  assert.equal(ids.size, 29);
});

test('固定資料的活動檔：期間欄位和官方期間字串解析出來的一致（每一筆沒有保留的紀錄）', () => {
  for (const { p } of all.filter((x) => !x.p.hold)) {
    const { text, basis } = p.period;
    assert.equal(p.ongoing, p.validUntil === null, p.id);
    if (basis === 'listed-dates') {
      const dates = parseListedDates(text, p.firstSeenAt);
      assert.deepEqual(dates, p.onDates, p.id);
      assert.deepEqual([dates[0], dates.at(-1)], [p.validFrom, p.validUntil], p.id);
      continue;
    }
    let r;
    if (basis === 'year-inferred') {
      assert.equal(parsePeriod(text).ambiguous, NO_YEAR, p.id);
      r = resolvePeriod(text, p.firstSeenAt);
    } else r = parsePeriod(text);
    assert.equal(r.ambiguous, undefined, `${p.id} ${JSON.stringify(r)}`);
    assert.deepEqual([r.from, r.until, r.precision], [p.validFrom, p.validUntil, 'day'], p.id);
    if (basis === 'ongoing') assert.equal(r.until, null, p.id);
    assert.notEqual(effectiveUntil(p), NO_DAY, p.id);
    assert.ok(p.firstSeenAt <= p.source.verifiedAt, p.id);
    if (p.validUntil) assert.ok(daysBetween(p.validFrom, p.validUntil) <= fixConfig().limits.maxPeriodDays || basis === 'stated', p.id);
  }
});

test('固定資料：規格 3.7 的六個範例與各種要測的情況都在', () => {
  // 六個範例
  assert.equal(find('mos-20261201-id1091-hotdog').source.method, 'image');
  assert.equal(find('mos-20261201-id1091-hotdog').validUntil, '2027-01-03');
  assert.deepEqual([find('starbucks-20261202-n5542').validFrom, find('starbucks-20261202-n5542').validUntil], ['2026-12-02', '2026-12-28']);
  assert.equal(find('cosmed-20261225-id3205').period.basis, 'year-inferred');
  assert.deepEqual(find('cosmed-20261215-id2999').onDates, ['2026-12-15', '2026-12-22', '2026-12-29']);
  assert.deepEqual(find('starbucks-20260701-n5404-mon').weekdays, [1]);
  assert.ok(find('starbucks-20260701-n5404-mon').payLimit);
  assert.equal(find('mos-20261224-example').hold.reason, 'image-unclear');
  // 星巴克這一個檔就有：保留 1、下架 1、過期 1、今天到期 1、沒有結束日 1
  const sb = catalog.starbucks.promos;
  assert.equal(sb.filter((p) => p.hold).length, 1);
  assert.equal(sb.filter((p) => p.withdrawnAt).length, 1);
  assert.deepEqual(sb.filter((p) => !p.hold && !p.withdrawnAt && promoStatus(p, T) === 'ended').map((p) => p.id), ['starbucks-20261221-n5602']);
  assert.equal(find('starbucks-20261224-n5601').validUntil, T);
  assert.equal(find('starbucks-ongoing-n2313').ongoing, true);
  assert.equal(find('starbucks-20261224-n5603').hold.reason, 'date-ambiguous');
  assert.ok(parsePeriod(find('starbucks-20261224-n5603').period.text).ambiguous);
  // 全聯：10 筆有效加 2 筆保留，超過每個品牌的上限
  const px = catalog.pxmart.promos;
  assert.equal(px.filter((p) => !p.hold).length, 10);
  assert.equal(px.filter((p) => p.hold).length, 2);
  assert.ok(px.filter((p) => !p.hold).length > fixConfig().limits.perBrandPublished);
  assert.ok(px.some((p) => p.needsMembership === true && p.memberNote));
  // 康是美：內容查核過久（加註、不列）與離開始還太久
  assert.equal(contentFreshness(find('cosmed-20261201-id3150').source.verifiedAt, T, fixConfig().fresh), 'note');
  assert.equal(contentFreshness(find('cosmed-20261120-id3101').source.verifiedAt, T, fixConfig().fresh), 'hide');
  assert.ok(find('cosmed-20270115-id3210').validFrom > addDays(T, 14));
  // 每一種狀態都有樣本
  const statuses = new Set(all.filter((x) => !x.p.hold && !x.p.withdrawnAt).map((x) => promoStatus(x.p, T)));
  assert.deepEqual([...statuses].sort(), ['ended', 'offday', 'today', 'today-timed', 'upcoming']);
});

test('固定資料的狀態檔：和設定檔、活動檔對得起來', () => {
  const state = fixState();
  const cfg = fixConfig();
  assert.equal(state.run.date, T);
  assert.deepEqual(Object.keys(state.brands), AUTO);
  for (const id of Object.keys(state.seen)) assert.ok(AUTO.includes(id), id);
  // 各種品牌狀態：正常、對照得比較久（aging）、從來沒對照成功過
  assert.equal(brandFreshness(state.brands.starbucks.reconciledAt, T, cfg.fresh), 'fresh');
  assert.equal(brandFreshness(state.brands.louisa.reconciledAt, T, cfg.fresh), 'aging');
  assert.equal(state.brands.louisa.failStreak, 2);
  assert.equal(state.brands['seven-eleven'].reconciledAt, null);
  assert.equal(state.brands.pxmart.backlog, 3);
  assert.equal(state.run.backlog, Object.values(state.brands).reduce((n, b) => n + b.backlog, 0));
  // 每一筆沒有保留的紀錄都有核對憑據，雜湊和紀錄現況一致；保留中的沒有
  for (const { ch, p } of all) {
    const seen = state.seen[ch][p.sourceKey];
    assert.ok(seen, `${p.id} 的來源鍵不在 seen 裡`);
    assert.ok(seen.first <= p.firstSeenAt, p.id);
    const a = state.attest[p.id];
    if (p.hold) { assert.equal(a, undefined, p.id); continue; }
    assert.equal(a.h, promoAttestHash(p), p.id);
    assert.equal(a.kind, p.source.method === 'image' ? 'image' : 'text', p.id);
    assert.equal(a.at, p.source.verifiedAt, p.id);
  }
  assert.equal(Object.keys(state.attest).length, all.filter((x) => !x.p.hold).length);
  // 圖片來源：一筆只讀過一次（還沒複核），一筆讀過兩次
  assert.equal(state.attest['mos-20261201-id1091-hotdog'].reads, 1);
  assert.equal(state.attest['mos-20261216-id1091-tea'].reads, 2);
  // 下架的那一筆，清單上最後一次看到它早於下架日
  assert.ok(state.seen.starbucks.n5520.last < find('starbucks-20261202-n5520').withdrawnAt);
  assert.ok(Object.values(state.seen).some((items) => Object.values(items).some((s) => s.cls === 'skip' && s.why)));
});

test('固定資料的合併輸出（site/promos.json）：照規格 3.10 的形狀，內容和活動檔、狀態檔、設定檔算出來的一致', () => {
  const site = json(join(FIX, 'site/promos.json'));
  const cfg = fixConfig();
  const state = fixState();
  assert.deepEqual(Object.keys(site), ['kind', 'builtFor', 'enabled', 'paused', 'fresh', 'perBrandPublished', 'brands', 'promos']);
  assert.deepEqual([site.kind, site.builtFor, site.enabled, site.paused], ['promos', T, true, false]);
  assert.deepEqual(site.fresh, cfg.fresh);
  assert.equal(site.perBrandPublished, cfg.limits.perBrandPublished);
  assert.deepEqual(site.brands.map((b) => b.channel), cfg.brands.map((b) => b.channel));

  const expected = [];
  for (const b of cfg.brands) {
    const row = site.brands.find((x) => x.channel === b.channel);
    assert.deepEqual(Object.keys(row), ['channel', 'name', 'tier', 'state', 'reconciledAt', 'offReason', 'promoUrl', 'count', 'held', 'overflow', 'backlog'], b.channel);
    assert.ok(PROMO_BRAND_STATES.includes(row.state), b.channel);
    assert.equal(row.name, channels.channels.find((c) => c.id === b.channel).name);
    assert.equal(row.promoUrl, b.promoUrl);
    const st = state.brands[b.channel];
    const list = catalog[b.channel] ? catalog[b.channel].promos : [];
    if (b.tier === 'off') {
      assert.deepEqual([row.state, row.offReason, row.count, row.reconciledAt], ['off', b.offReason, 0, null], b.channel);
      continue;
    }
    const stale = !st.reconciledAt || daysBetween(st.reconciledAt, T) >= cfg.fresh.hideDays;
    assert.equal(row.state, stale ? 'stale' : 'ok', b.channel);
    assert.equal(row.reconciledAt, st.reconciledAt, b.channel);
    assert.equal(row.offReason, null, b.channel);
    assert.equal(row.held, list.filter((p) => p.hold).length, b.channel);
    assert.equal(row.backlog, st.backlog, b.channel);
    // 規格 5.1：保留、下架、過期、離開始超過 14 天、內容查核過久的不列；再排序、每個品牌取前 8 筆
    const live = stale ? [] : sortPromos(list.filter((p) => !p.hold && !p.withdrawnAt
      && !(effectiveUntil(p) !== null && effectiveUntil(p) < T)
      && !(p.validFrom && p.validFrom > addDays(T, 14))
      && contentFreshness(p.source.verifiedAt, T, cfg.fresh) !== 'hide'), T);
    assert.equal(row.overflow, Math.max(0, live.length - cfg.limits.perBrandPublished), b.channel);
    assert.equal(row.count, Math.min(live.length, cfg.limits.perBrandPublished), b.channel);
    for (const p of live.slice(0, cfg.limits.perBrandPublished)) expected.push({ ch: b.channel, p });
  }
  assert.deepEqual(site.promos.map((p) => p.id), expected.map((x) => x.p.id));
  assert.ok(site.promos.length <= cfg.limits.totalPublished);
  for (const [i, out] of site.promos.entries()) {
    const { ch, p } = expected[i];
    const { hold, withdrawnAt, supersedes, ...rest } = p;
    const confirmed = p.source.method === 'image' ? state.attest[p.id].reads >= 2 : true;
    assert.deepEqual(out, { channelId: ch, effectiveUntil: effectiveUntil(p), confirmed, ...rest }, p.id);
    for (const k of ['hold', 'withdrawnAt', 'supersedes']) assert.ok(!(k in out), `${p.id} 不該有 ${k}`);
  }
  // 幾個具體的數字，改固定資料時不會不小心把要測的情況弄丟
  const row = (id) => site.brands.find((b) => b.channel === id);
  assert.deepEqual([row('starbucks').count, row('starbucks').held], [4, 1]);
  assert.deepEqual([row('pxmart').count, row('pxmart').held, row('pxmart').overflow, row('pxmart').backlog], [8, 2, 2, 3]);
  assert.deepEqual([row('cosmed').count, row('mos').count, row('mos').held], [5, 2, 1]);
  assert.deepEqual([row('louisa').state, row('louisa').count, row('louisa').reconciledAt], ['ok', 0, '2026-12-22']);
  assert.deepEqual([row('seven-eleven').state, row('seven-eleven').count], ['stale', 0]);
  assert.equal(site.promos.length, 19);
  assert.deepEqual(site.promos.filter((p) => !p.confirmed).map((p) => p.id), ['mos-20261201-id1091-hotdog']);
  assert.equal(site.promos.find((p) => p.id === 'starbucks-20260701-n5404-mon').effectiveUntil, '2026-12-28');
  assert.equal(site.promos.find((p) => p.id === 'starbucks-ongoing-n2313').effectiveUntil, null);
});

test('官網頁面的自製樣本（raw/）：清單和檔案一致，只有自動對照的品牌，整個資料夾不超過 300 KB', () => {
  const RAW = join(FIX, 'raw');
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const files = walk(RAW);
  const total = files.reduce((n, f) => n + statSync(f).size, 0);
  assert.ok(total <= 300 * 1024, `raw/ 共 ${total} 位元組`);
  const manifest = json(join(RAW, 'manifest.json'));
  assert.deepEqual(manifest.files.map((f) => f.file).sort(), files.map((f) => relative(RAW, f)).filter((f) => f !== 'manifest.json').sort());
  const cfg = fixConfig(); // 固定資料的設定：站主之後把某個品牌改成不自動讀取，存檔照樣有效
  for (const f of manifest.files) {
    const brand = promoBrand(cfg, f.channel);
    assert.ok(brand && brand.tier === 'auto', f.file);
    assert.ok(f.file.startsWith(`${f.channel}/`), f.file);
    assert.ok(brand.hosts.includes(new URL(f.url).hostname), f.file);
    assert.equal(statSync(join(RAW, f.file)).size, f.bytes, f.file);
    assert.ok(['list', 'detail', 'not-detail', 'image', 'robots', 'blocked', 'other'].includes(f.kind), f.file);
  }
  for (const id of AUTO) {
    const mine = manifest.files.filter((f) => f.channel === id);
    assert.ok(mine.some((f) => f.kind === 'list'), `${id} 沒有清單頁的存檔`);
    if (id !== 'seven-eleven') assert.ok(mine.some((f) => f.kind === 'robots'), `${id} 沒有 robots 的存檔`);
    // 設定檔列的每一個清單入口都有存檔
    for (const u of promoBrand(cfg, id).listUrls) assert.ok(mine.some((f) => f.url === u), `${id} 的清單入口 ${u} 沒有存檔`);
  }
  // 只放自製的樣本：沒有外部腳本、追蹤碼、內嵌樣式與 base64 資源
  for (const f of manifest.files.filter((x) => x.kind !== 'image'))
    assert.doesNotMatch(readFileSync(join(RAW, f.file), 'utf8'), /<script[^>]*\ssrc=|<style|;base64,|google-analytics|googletagmanager|gtag\(|fbq\(/i, f.file);
  // 圖片只留小的
  const images = manifest.files.filter((f) => f.kind === 'image');
  assert.ok(images.length >= 1 && images.length <= 2);
  for (const f of images) assert.ok(f.bytes <= 300 * 1024, f.file);
});

// ----- 階段 0 的殼 -----

test('殼：三個檔都能載入，簽名在；沒有頁面（功能關閉）時瀏覽器端的函式照「關閉」回傳', async () => {
  const render = await import('../src/assets/promo-render.js');
  assert.equal(typeof render.promoCard, 'function');
  assert.equal(render.promoCard.length, 2);
  // 卡片已經由畫面這條線實作（細節在 tests/promo-build.test.mjs）：這裡只確認簽名沒變、畫得出來。
  // 吃的是合併輸出的紀錄（多了 channelId 與 confirmed）；目錄檔的紀錄沒有 channelId，資料不齊就不畫
  const ctx = { idPrefix: 'p-', heading: 'h3', variant: 'full', brandName: '星巴克', today: null };
  assert.match(render.promoCard({ ...find('starbucks-20261202-n5542'), channelId: 'starbucks', confirmed: true }, ctx), /^<article class="p-card" id="p-starbucks-20261202-n5542" data-promo /);
  assert.equal(render.promoCard(find('starbucks-20261202-n5542'), ctx), '');

  const browser = await import('../src/assets/promos.js');
  assert.deepEqual(Object.keys(browser).sort(), ['askFilter', 'finderPromos', 'homeSummary', 'initPromos', 'loadPromos', 'nearbyOnlyText', 'nearbyPromoDetail', 'nearbyPromoKind', 'nearbyPromoLine', 'suggestBrand', 'suggestFilters']);
  assert.equal(browser.initPromos({}, {}), undefined);
  assert.deepEqual(await browser.loadPromos({}), { ok: false, off: true });
  assert.equal(browser.nearbyPromoLine('mos', null, { today: T }), '');
  assert.equal(browser.nearbyPromoDetail('mos', null, { today: T }), '');
  assert.equal(browser.finderPromos('mos', null, { today: T }), '');
  assert.equal(browser.homeSummary(null, { today: T }), null);
  assert.deepEqual(browser.suggestFilters('買一送一', null, { today: T }), []);
  assert.equal(browser.suggestBrand('mos', null, { today: T }), '');
  assert.equal(browser.homeSummary({ ok: false, off: true }, { today: T }), null);

  const adapter = await import('../scripts/promo-adapters/_template.mjs');
  assert.deepEqual(Object.keys(adapter).sort(), ['detailAssets', 'id', 'isDetail', 'list']);
  assert.equal(adapter.id, '_template');
  let called = 0;
  assert.deepEqual(await adapter.list(async () => { called++; }, { today: T }), { items: [], sections: {}, notices: [] });
  assert.equal(called, 0, '範本不發請求');
  assert.equal(adapter.isDetail({ status: 200, finalUrl: 'https://example.com/', text: () => '' }), false);
  assert.deepEqual(adapter.detailAssets('<img src="/a.jpg">', 'https://example.com/'), []);
});

test('瀏覽器也會載入的檔不匯入共用模組以外的東西；轉接器範本不自己連線', () => {
  // promo-core.js 會被合併測試單獨複製到暫存目錄執行；promo-text.js 與它都要能在瀏覽器直接載入
  for (const f of ['src/assets/promo-core.js', 'src/assets/promo-text.js', 'scripts/promo-dates.mjs']) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    assert.ok(!/^\s*import\s/m.test(src) && !/\bimport\s*\(/.test(src) && !/\brequire\s*\(/.test(src), `${f} 不該匯入其他模組`);
  }
  // 卡片（promo-render.js）建置時與瀏覽器端共用：文字取自 promo-text.js、日期判斷用 promo-core.js、跳脫用 render.js，
  // 所以只能匯入同一個資料夾裡這三個共用模組，不能有其他相依
  {
    const src = readFileSync(join(ROOT, 'src/assets/promo-render.js'), 'utf8');
    const from = [...src.matchAll(/^\s*import\s[^;]*?from\s+'([^']+)'/gm)].map((m) => m[1]).sort();
    assert.deepEqual(from, ['./promo-core.js', './promo-text.js', './render.js']);
    assert.ok(!/\bimport\s*\(/.test(src) && !/\brequire\s*\(/.test(src) && !/\bfetch\s*\(|localStorage|document\./.test(src), 'promo-render.js 應該是純函式');
  }
  for (const f of ['src/assets/promo-core.js', 'src/assets/promo-text.js', 'scripts/promo-dates.mjs']) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    assert.ok(!/\bfetch\s*\(|\bDate\.now\s*\(|new Date\(\s*\)|process\.env|localStorage|document\./.test(src), `${f} 應該是純函式`);
  }
  const tpl = readFileSync(join(ROOT, 'scripts/promo-adapters/_template.mjs'), 'utf8');
  assert.ok(!/^\s*import\s/m.test(tpl) && !/\bfetch\s*\(/.test(tpl));
});

test('選用的設定：沒寫就用預設值；超出範圍、寫錯鍵、初始化寫得不對都擋下', () => {
  const cfg = fixConfig();
  for (const k of Object.keys(PROMO_LIMIT_OPTIONAL)) delete cfg.limits[k];
  delete cfg.initialization;
  assert.deepEqual(validatePromoConfig(cfg, channels), []);
  assert.deepEqual(['imagesPerItem', 'linksPerItem', 'heldRetryDays'].map((k) => promoLimit(cfg, k)), [8, 2, 3]);
  const bad = (edit) => { const c = fixConfig(); edit(c); return validatePromoConfig(c, channels).join('\n'); };
  assert.match(bad((c) => { c.limits.imagesPerItem = 41; }), /limits\.imagesPerItem/);
  assert.match(bad((c) => { c.brands[0].priority = 6; }), /priority 必須是 1 到 5/);
  assert.match(bad((c) => { c.initialization = { until: '2026-12-26', newItemsPerBrand: 31, newItemsPerRun: 60 }; }), /initialization\.newItemsPerBrand/);
  assert.match(bad((c) => { c.initialization = { until: 'x', newItemsPerBrand: 9, newItemsPerRun: 5 }; }), /initialization\.until[\s\S]*不可以大於/);
  assert.match(bad((c) => { c.initialization = { until: '2026-12-26', newItemsPerBrand: 9, newItemsPerRun: 20, imagesPerDay: 99 }; }), /initialization\.imagesPerDay 不是認得的設定/);
  const c = { ...fixConfig(), initialization: { until: '2026-12-26', newItemsPerBrand: 20, newItemsPerRun: 40 } };
  assert.deepEqual(validatePromoConfig(c, channels), []);
  assert.deepEqual(newItemLimits(c, '2026-12-26'), { newItemsPerBrand: 20, newItemsPerRun: 40, init: true });
  assert.equal(newItemLimits(c, '2026-12-27').init, false, '過了期限自動恢復');
  assert.equal(newItemLimits(c, '2026-12-01').init, false, '期限寫得超過 14 天不生效');
  // 狀態檔的選用欄位
  const st = fixState();
  st.run.brandImages = { mos: -1 };
  assert.match(validatePromoState(st).join('\n'), /brandImages/);
});
