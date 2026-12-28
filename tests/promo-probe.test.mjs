// 店家活動的每日對照：轉接器（P46）、受控請求（P47）、--apply（P48）、流程一致（P51）。
// 全部用 tests/fixtures/promos/raw/ 的自製樣本（依官方頁面結構編寫、內容虛構）與注入的假執行器，不連網路、不碰品牌官網。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NOTICE_WORDS, WHY_EXPIRED, WHY_GAVE_UP, createRequester, curlArgs, fingerprint, imagesLeft, loadLedger, pageText, parseRobots,
  netContext, readMatches, robotsAllows, runApply, runFetch, runProbe, safeHref, squash, tilePlan, todayStatus,
  WHY_STALE, applyNotes, carryUsage, curlExec, run, listedPeriod, pdfDpi, runFetchLinks, shareSlots,
} from '../scripts/promo-probe.mjs';
import { guardCheck } from '../scripts/promo-guard.mjs';
import { AUDIT_JOB, AUDIT_PR_PREFIX, auditMark } from '../scripts/promo-health.mjs';
import { imageResult } from '../scripts/promo-audit.mjs';
import { pickPrs } from '../scripts/promo-prs.mjs';
import { PROMO_CARD_UNSTATED, URGENCY_WORDS, emptyPromoState, promoAttestHash, validatePromoState } from '../scripts/promo-config.mjs';
import * as starbucks from '../scripts/promo-adapters/starbucks.mjs';
import * as louisa from '../scripts/promo-adapters/louisa.mjs';
import * as sevenEleven from '../scripts/promo-adapters/seven-eleven.mjs';
import * as mos from '../scripts/promo-adapters/mos.mjs';
import * as pxmart from '../scripts/promo-adapters/pxmart.mjs';
import * as cosmed from '../scripts/promo-adapters/cosmed.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const RAW = join(root, 'tests/fixtures/promos/raw');
const raw = (f) => readFileSync(join(RAW, f), 'utf8');
const manifest = JSON.parse(raw('manifest.json'));
const CFG = JSON.parse(readFileSync(join(root, 'tests/fixtures/promos/promos.config.json'), 'utf8'));
const brandCfg = (id) => CFG.brands.find((b) => b.channel === id);
const TODAY = '2026-12-24';
const KEY = /^[a-z0-9][a-z0-9-]{1,39}$/;
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const writeJson = (f, d) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(d, null, 2) + '\n'); };

const made = [];
const tmp = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; };
test.after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

// ---------- 假的執行器：照 manifest 把網址對到存檔 ----------

const reply = (status, body = '', headers = {}) => ({ exit: 0, connect: 200, status, headers, body: Buffer.isBuffer(body) ? body : Buffer.from(body) });
const html = (body) => reply(200, body, { 'content-type': 'text/html; charset=utf-8' });

// 全聯的樣本只有六個分頁裡的三個；另外三個用最小的內嵌資料合成（測試樣本，不是官網內容）
const PX_TAB1 = pxmart.nextData(raw('pxmart/best-buy-tab-1.html'));
const pxTab = (name, goods) => `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: { pageProps: { parentCategories: PX_TAB1.props.pageProps.parentCategories, categories: [{ group: goods }] } }, query: { parentCategory: name },
})}</script></body></html>`;
const PX_EXTRA = Object.fromEntries([
  ['抗漲專區', [{ name: '樣本甲', startDate: '2026-12-17T16:00:00.000Z', endDate: '2026-12-30T15:59:00.000Z' }, { name: '樣本乙', startDate: '2026-12-17T16:00:00.000Z', endDate: '2026-12-24T15:59:00.000Z' }]],
  ['卡友特惠價', [{ name: '樣本丙', startDate: '2026-12-17T16:00:00.000Z', endDate: '2026-12-30T15:59:00.000Z' }]],
  ['買一送一大集合', [{ name: '樣本丁', startDate: '2026-12-17T16:00:00.000Z', endDate: '2026-12-30T15:59:00.000Z' }]],
].map(([name, goods]) => [pxmart.tabUrl(name), html(pxTab(name, goods))]));

/**
 * extra：{ 網址: 回應 | (req) => 回應 }，優先於存檔。回傳 { exec, calls }。
 * 沒有存檔的網址回 404。
 */
function archive(extra = {}) {
  const files = new Map(manifest.files.map((f) => [f.url, f]));
  const all = { ...PX_EXTRA, ...extra };
  const calls = [];
  const exec = async (req) => {
    calls.push({ url: req.url, method: req.method || 'GET', body: req.body ?? null, userAgent: req.userAgent, cookieFile: req.cookieFile, headers: req.headers || {}, maxBytes: req.maxBytes });
    if (Object.hasOwn(all, req.url)) return typeof all[req.url] === 'function' ? all[req.url](req) : all[req.url];
    const f = files.get(req.url);
    if (!f) return reply(404, 'not found');
    if (f.file.endsWith('robots-404.txt')) return reply(404, raw(f.file));
    if (f.file.endsWith('best-buy-redirect.txt')) return reply(302, '', { location: raw(f.file).trim() });
    return reply(200, readFileSync(join(RAW, f.file)), { 'content-type': f.file.endsWith('.jpg') ? 'image/jpeg' : f.file.endsWith('.xml') ? 'text/xml' : 'text/html; charset=utf-8' });
  };
  return { exec, calls };
}

/** 假的時鐘與等待：等待只把時鐘往前撥，並記下每次等了多久。 */
function clock(start = `${TODAY}T03:23:00Z`) {
  const c = { t: Date.parse(start), sleeps: [] };
  c.now = () => c.t;
  c.sleep = async (ms) => { c.sleeps.push(ms); c.t += ms; };
  return c;
}
/** 假的切圖工具：不真的處理圖檔，只照給的高度回報並寫出空的段。 */
const fakeTools = (h = 4644) => ({
  size: async () => ({ w: 1320, h }),
  crop: async (file, fmt, geo, out) => writeFileSync(out, `tile ${geo.y}+${geo.h}`),
  pdfText: async () => '',
  pdfPage: async (file, page, prefix) => { writeFileSync(`${prefix}.png`, 'page'); return `${prefix}.png`; },
});
const depsOf = (a, c = clock(), tools = fakeTools()) => ({ exec: a.exec, sleep: c.sleep, now: c.now, tools });

function makeRoot({ cfg = CFG, state = null, docs = {} } = {}) {
  const dir = tmp('luopan-promo-root-');
  mkdirSync(join(dir, 'data/catalog'), { recursive: true });
  writeJson(join(dir, 'promos.config.json'), cfg);
  if (state) writeJson(join(dir, 'data/promo-state.json'), state);
  for (const [id, promos] of Object.entries(docs)) writeJson(join(dir, 'data/catalog', `promos-${id}.json`), { kind: 'promos', channelId: id, promos });
  return dir;
}
const docOf = (dir, id) => readJson(join(dir, 'data/catalog', `promos-${id}.json`)).promos;
const setDoc = (dir, id, promos) => writeJson(join(dir, 'data/catalog', `promos-${id}.json`), { kind: 'promos', channelId: id, promos });
const stateOf = (dir) => readJson(join(dir, 'data/promo-state.json'));
const envOf = (today = TODAY) => ({ BUILD_DATE: today });

/** 一筆活動紀錄（只填這些測試用得到的欄位）。 */
function rec(id, sourceKey, over = {}) {
  const { source, period, ...rest } = over;
  return {
    id, sourceKey, title: '樣本套餐價', summary: '樣本可頌加蛋糕的組合 188 元。', mechanic: 'bundle', items: [],
    validFrom: '2026-12-02', validUntil: '2026-12-28', ongoing: false,
    period: { text: '2026/12/2–12/28', basis: 'stated', alt: null, ...period },
    weekdays: null, onDates: null, firstSeenAt: TODAY, withdrawnAt: null, supersedes: null, hold: null,
    source: { url: `https://www.starbucks.com.tw/stores/allevent/show.jspx?n=${sourceKey.slice(1)}`, type: 'merchant', method: 'page', image: null, verifiedAt: TODAY, confidence: 'high', quote: '樣本套餐 188元', ...source },
    ...rest,
  };
}
const brandState = (over = {}) => ({ checkedAt: null, reconciledAt: null, status: 'ok', failStreak: 0, recent: '', listed: 0, backlog: 0, review: false, paused: false, ...over });

/** 星巴克清單頁的最小樣本（測試樣本）：tab1、tab3 各是 [編號, 標題, 日期字串] 的陣列。 */
const sbList = (tab1, tab3) => {
  const lis = (rows) => rows.map(([n, title, date]) => `<li><a href="allevent/show.jspx?n=${n}"><h3>${title}</h3>${date ? `<p>${date}</p>` : ''}</a></li>`).join('\n');
  return html(`<html><body><div id="tabs-1"><ul>\n${lis(tab1)}\n</ul></div><div id="tabs-3"><ul>\n${lis(tab3)}\n</ul></div><div id="tabs-5"><ul></ul></div></body></html>`);
};
const SB_LIST = 'https://www.starbucks.com.tw/stores/allevent.jspx';
const sbUrl = (n) => `https://www.starbucks.com.tw/stores/allevent/show.jspx?n=${n}`;
const nine = (extra1 = []) => [[...extra1, ...[1, 2, 3, 4, 5].map((n) => [9000 + n, `全門市活動樣本 ${n}`, '2026/12/1-2027/1/31'])].slice(0, 5 + extra1.length), [6, 7, 8, 9].map((n) => [9000 + n, `星禮程樣本 ${n}`, '2026/12/1-2027/1/31'])];

// =====================================================================================
// P46 轉接器
// =====================================================================================

// 六個品牌一起跑一次清單（經過真正的請求層，所以轉址、POST、robots 都走過）
const all = await (async () => {
  const dir = makeRoot();
  const out = tmp('luopan-promo-out-');
  const a = archive();
  const probe = await runProbe({ root: dir, env: envOf(), outDir: out, deps: depsOf(a) });
  const lists = Object.fromEntries(Object.keys(probe.brands).map((id) => [id, readJson(join(out, id, 'list.json')).items]));
  return { dir, out, a, probe, lists };
})();

test('P46 六個品牌的存檔都解析得出清單：筆數不少於下限、分區都大於 0、每一項有合格而且不重複的 key', () => {
  assert.deepEqual(Object.keys(all.probe.brands), ['starbucks', 'louisa', 'seven-eleven', 'mos', 'pxmart', 'cosmed']);
  for (const [id, b] of Object.entries(all.probe.brands)) {
    assert.equal(b.status, 'ok', `${id}：${b.note || ''}`);
    const items = all.lists[id];
    assert.equal(b.listed, items.length);
    assert.ok(items.length >= brandCfg(id).minItems, `${id} 的項目數不少於 minItems`);
    assert.ok(Object.keys(b.sections).length > 0 && Object.values(b.sections).every((n) => n > 0), `${id} 的分區都大於 0`);
    assert.equal(new Set(items.map((it) => it.key)).size, items.length, `${id} 的 key 不重複`);
    const hosts = brandCfg(id).hosts;
    for (const it of items) {
      assert.match(it.key, KEY);
      assert.ok(it.title && it.url.startsWith('https://') && hosts.includes(new URL(it.url).hostname), `${id}/${it.key} 有標題與白名單內的網址`);
      assert.ok(it.assets.every((u) => hosts.includes(new URL(u).hostname)));
      assert.match(it.fp, /^[0-9a-f]{16}$/);
    }
    // 第一次看到：全部是新的，沒有任何「不在清單上」
    assert.equal(b.diff.new.length + b.diff.expired.length, items.length);
    assert.deepEqual([b.diff.gone, b.diff.missing, b.diff.returned, b.diff.changed], [[], [], [], []]);
  }
  // 請求只發給這六個品牌的主機，而且沒有任何一個是根網址
  const allowed = new Set(CFG.brands.flatMap((b) => b.hosts || []));
  for (const c of all.a.calls) { const u = new URL(c.url); assert.ok(allowed.has(u.hostname) && u.pathname !== '/', c.url); }
});

test('P46 星巴克：只收全門市活動與星禮程兩區，重要公告列成 notices；轉回清單頁的回應不是內頁', () => {
  const r = starbucks.parseList(raw('starbucks/allevent.html'));
  assert.deepEqual(r.sections, { 'tabs-1': 11, 'tabs-3': 10 });
  assert.deepEqual([...new Set(r.items.map((it) => it.section))], ['tabs-1', 'tabs-3']);
  assert.ok(r.items.every((it) => /^n\d+$/.test(it.key) && it.url === sbUrl(it.key.slice(1))));
  assert.equal(r.items.find((it) => it.key === 'n5542').dateText, '2026/12/2(三) - 12/28(一)');
  assert.ok(r.notices.some((n) => n.url === sbUrl(4982)) && !r.items.some((it) => it.key === 'n4982'), '重要公告不進清單，只列標題');
  const res = (file, finalUrl) => ({ status: 200, finalUrl, text: () => raw(file) });
  assert.equal(starbucks.isDetail(res('starbucks/show-n5542.html', sbUrl(5542))), true);
  assert.equal(starbucks.isDetail(res('starbucks/show-n5558-list-instead.html', sbUrl(5558))), false, '網址是內頁、內容卻是清單');
  assert.equal(starbucks.isDetail(res('starbucks/show-n5542.html', SB_LIST)), false, '被轉回清單頁');
  assert.deepEqual(starbucks.detailAssets(raw('starbucks/show-n5520.html'), sbUrl(5520)), ['https://www.starbucks.com.tw/common/objects/images/storeevent/sample-n5520_20.jpg']);
});

test('P46 路易莎：清單日期是公告日；往後翻頁只翻到有紀錄的 key 都出現為止，最多三頁', async () => {
  const page1 = louisa.parsePage(raw('louisa/news.html'));
  assert.deepEqual(page1.map((it) => it.key), ['id467', 'id466', 'id465', 'id464', 'id463']);
  assert.equal(page1[1].listedAt, '2026-11-30');
  assert.equal(page1[1].url, 'https://www.louisacoffee.co/newsDetail/466');
  assert.ok(page1.every((it) => typeof it.content === 'string' && it.content.includes(it.title)));
  const run = async (keys) => {
    const dir = makeRoot({ docs: { louisa: keys.map((k) => rec(`louisa-20261201-${k}`, k, { validUntil: '2027-01-31' })) } });
    const a = archive();
    const probe = await runProbe({ root: dir, env: envOf(), outDir: tmp('luopan-promo-out-'), only: ['louisa'], deps: depsOf(a) });
    return { b: probe.brands.louisa, pages: a.calls.filter((c) => c.url.includes('/news')).map((c) => c.url) };
  };
  const one = await run([]);
  assert.deepEqual(one.pages, ['https://www.louisacoffee.co/news']);
  assert.equal(one.b.listed, 5);
  const two = await run(['id459']);
  assert.deepEqual(two.pages, ['https://www.louisacoffee.co/news', 'https://www.louisacoffee.co/news?page=2']);
  assert.deepEqual([two.b.status, two.b.listed, two.b.diff.missing], ['ok', 10, []]);
  const three = await run(['id1']); // 找不到的 key：翻到第三頁就停，回報 missing（不自動下架）
  assert.equal(three.pages.length, 3);
  assert.deepEqual([three.b.status, three.b.listed, three.b.diff.missing, three.b.diff.gone], ['ok', 15, ['id1'], []]);
  const res = { status: 200, finalUrl: 'https://www.louisacoffee.co/newsDetail/466', text: () => raw('louisa/newsDetail-466.html') };
  assert.equal(louisa.isDetail(res), true);
  assert.equal(louisa.isDetail({ ...res, finalUrl: 'https://www.louisacoffee.co/news' }), false);
  assert.equal(louisa.isDetail({ ...res, finalUrl: 'https://www.louisacoffee.co/newsDetail/999' }), false, '頁面上不是這一則');
  assert.equal(louisa.isDetail({ ...res, text: () => raw('louisa/news.html').replace('<a name="466"></a>', '') }), false);
  assert.deepEqual(louisa.detailAssets(raw('louisa/newsDetail-466.html'), res.finalUrl).map((u) => new URL(u).pathname.slice(0, 13)), ['/upload/news/']);
});

test('P46 7-ELEVEN：用表單方式取清單、key 由三個欄位組成、自己用上下架日過濾、清單就是內容', () => {
  const post = all.a.calls.find((c) => c.url === 'https://www.7-11.com.tw/readxml.aspx');
  assert.deepEqual([post.method, post.body], ['POST', 'num=0']);
  assert.match(post.headers['Content-Type'], /x-www-form-urlencoded/);
  const xml = raw('seven-eleven/readxml.xml');
  const items = sevenEleven.parseXml(xml, TODAY);
  assert.equal(items.length, 32);
  assert.ok(items.every((it) => /^[a-z0-9]+-[a-z0-9]+-\d+$/.test(it.key)), 'IType、ID、PK 三段');
  assert.ok(items.some((it) => it.key === 'event-e051-20261222001'));
  assert.ok(sevenEleven.parseXml(xml, '2027-06-30').length < items.length, '今天不在上下架日之間的不回報');
  assert.ok(items.every((it) => it.url.startsWith('https://www.7-11.com.tw/')), '連到別的網站的連結不回報');
  const food = items.find((it) => it.key.startsWith('food-g045'));
  assert.match(food.content, /活動期間：2026\/5\/11-12\/28/);
  const ep = sevenEleven.parseEpoint(raw('seven-eleven/epointprima.html'));
  assert.equal(ep.length, 56);
  assert.equal(ep[0].key, 'ep-488');
  assert.match(ep[0].url, /\/upload3\/ePoint\/488\/index_event\.pdf$/);
  assert.deepEqual(all.probe.brands['seven-eleven'].sections, { readxml: 32, epointprima: 56 });
  assert.ok(all.probe.brands['seven-eleven'].diff.expired.includes('ep-479') && !all.probe.brands['seven-eleven'].todo.includes('ep-479'), '集點頁上期間已經結束的直接略過');
});

test('P46 摩斯漢堡：只從 index.aspx 進入、每一項都有活動圖、驗證頁不是內頁', () => {
  const urls = all.a.calls.filter((c) => c.url.includes('mos.com.tw')).map((c) => c.url);
  assert.deepEqual(urls, ['https://www.mos.com.tw/robots.txt', 'https://www.mos.com.tw/index.aspx', 'https://www.mos.com.tw/news/news.aspx?id=1034']);
  const items = all.lists.mos;
  assert.equal(items.length, 10);
  assert.ok(items.every((it) => it.assets.length > 0 && /^id\d+$/.test(it.key)), '每一項的 assets 不是空的');
  assert.ok(items.some((it) => it.key === 'id1091'));
  assert.equal(mos.findOverview(raw('mos/index.html')), 'https://www.mos.com.tw/news/news.aspx?id=1034');
  const res = (file, finalUrl) => ({ status: 200, finalUrl, text: () => raw(file) });
  assert.equal(mos.isDetail(res('mos/news-1091.html', 'https://www.mos.com.tw/news/news.aspx?id=1091')), true);
  assert.equal(mos.isDetail(res('mos/root-challenge.html', 'https://www.mos.com.tw/news/news.aspx?id=1091')), false);
  assert.equal(mos.detailAssets(raw('mos/news-1091.html'), 'https://www.mos.com.tw/news/news.aspx?id=1091').length, 1);
});

test('P46 全聯：資料取自頁面內嵌的 JSON；時間換成台灣日期；最新活動的結束日取 closeDate', () => {
  const urls = all.a.calls.filter((c) => c.url.includes('pxmart.com.tw')).map((c) => decodeURIComponent(c.url));
  assert.ok(urls.includes('https://www.pxmart.com.tw/campaign/life-will/best-buy/本檔必買'), 'best-buy 的轉址有跟到第一個分頁');
  assert.ok(!urls.some((u) => u.includes('猜你喜歡') || u.includes('recommend') || u.includes('/_next/data/')));
  assert.deepEqual(all.probe.brands.pxmart.sections, { edm: 1, 'best-buy': 6, latest: 34 });
  const [edm] = pxmart.parseEdm(raw('pxmart/life-will-edm.html'));
  assert.deepEqual([edm.key, edm.dateText], ['edm-20261218', '2026/12/18-2026/12/30']);
  assert.ok(edm.assets[0].endsWith('.pdf'));
  // 品項的起始時間是 2026-12-17T16:00Z：台灣已經是 12/18
  const [tab] = pxmart.parseTab(raw('pxmart/best-buy-tab-1.html'));
  assert.deepEqual([tab.title, tab.dateText], ['本檔必買', '2026/12/18-2026/12/24']);
  assert.match(tab.key, /^bb-20261218-[0-9a-f]{6}$/);
  assert.match(pxmart.parseTab(raw('pxmart/best-buy-tab-daily.html'))[0].key, /^bb-[0-9a-f]{6}$/, '沒有品項日期的分頁');
  const latest = pxmart.parseLatest(raw('pxmart/campaign-latest.html'));
  const first = pxmart.nextData(raw('pxmart/campaign-latest.html')).props.pageProps.campaigns[0].attributes;
  assert.equal(latest[0].dateText, `${first.openDate.replace(/-/g, '/')}-${first.closeDate.replace(/-/g, '/')}`);
  assert.ok(latest.every((it) => /^lt-[0-9a-f]{6}$/.test(it.key)));
  const res = { status: 200, finalUrl: 'https://www.pxmart.com.tw/campaign/life-will/edm', text: () => raw('pxmart/life-will-edm.html') };
  assert.equal(pxmart.isDetail(res), true);
  assert.equal(pxmart.isDetail({ ...res, text: () => '<html></html>' }), false);
  // 程式換算的期間只出現在 composedText，不在當成原文的 detailText
  assert.match(pxmart.composedText(raw('pxmart/life-will-edm.html')), /活動期間（台灣日期）：2026\/12\/18-2026\/12\/30/);
  assert.ok(!/台灣日期/.test(pxmart.detailText(raw('pxmart/life-will-edm.html'))));
  assert.equal(pxmart.detailText(raw('pxmart/best-buy-tab-1.html')), '');
});

test('P46 康是美：四種樣式類別都收、標題先解字元實體、清單日期是公告日、連到別的網站的不收', () => {
  const r = cosmed.parseList(raw('cosmed/news-c1.html'));
  assert.equal(r.items.length, 51);
  const byKey = new Map(r.items.map((it) => [it.key, it]));
  assert.deepEqual(['id3205', 'id2999', 'id1252', 'id3153'].map((k) => byKey.get(k)?.group), ['list--1', 'list--2', 'list--3', 'list--4']);
  assert.ok(r.items.every((it) => !/&#\d+;/.test(it.title) && it.url.startsWith('https://www.cosmed.com.tw/news_detail.aspx?id=')));
  const it = byKey.get('id3205');
  assert.deepEqual([it.listedAt, it.dateText], ['2026-12-24', '12/25-12/27']);
  assert.equal(byKey.get('id2999').dateText, '12/15、12/22、12/29');
  const res = { status: 200, finalUrl: 'https://www.cosmed.com.tw/news_detail.aspx?id=3066', text: () => raw('cosmed/news_detail-3066.html') };
  assert.equal(cosmed.isDetail(res), true);
  assert.equal(cosmed.isDetail({ ...res, finalUrl: 'https://www.cosmed.com.tw/news.aspx?c=1' }), false);
  assert.ok(cosmed.detailAssets(raw('cosmed/news_detail-3066.html'), res.finalUrl).some((u) => decodeURIComponent(u).endsWith('樣本-金卡1.jpg')));
});

// =====================================================================================
// P47 受控請求
// =====================================================================================

/** 直接拿請求層來測：回傳 { rq, a, c, ledger, out }。 */
function requester(id, extra = {}, { cfg = CFG, out = tmp('luopan-promo-out-'), c = clock(), state = null, robotsRules = [] } = {}) {
  const a = archive(extra);
  const ledger = loadLedger(out, TODAY, state);
  const rq = createRequester({ cfg, brand: cfg.brands.find((b) => b.channel === id), ledger, deps: { exec: a.exec, sleep: c.sleep, now: c.now, save: () => writeJson(join(out, 'ledger.json'), ledger) }, outDir: out, robotsRules });
  return { rq, a, c, ledger, out };
}

test('P47 白名單外的主機、http、根網址：直接拒絕，沒有發出請求', async () => {
  const { rq, a } = requester('starbucks');
  for (const url of ['https://example.invalid/x', 'https://www.mos.com.tw/index.aspx', 'http://www.starbucks.com.tw/stores/allevent.jspx', 'https://www.starbucks.com.tw:8443/x', 'not a url']) {
    assert.equal((await rq.request(url)).fail, 'host-denied', url);
  }
  assert.equal((await rq.request('https://www.starbucks.com.tw/')).fail, 'root-denied');
  assert.equal(a.calls.length, 0);
  assert.equal(rq.failure(), null, '單一請求被拒不會讓品牌停下');
  // 設定檔裡不是 auto 的品牌：一個主機都不能連
  const off = { ...CFG, brands: CFG.brands.map((b) => (b.channel === 'starbucks' ? { ...b, tier: 'off', offReason: 'blocked' } : b)) };
  const r2 = requester('starbucks', {}, { cfg: off });
  assert.equal((await r2.rq.request(SB_LIST)).fail, 'host-denied');
  assert.equal(r2.a.calls.length, 0);
});

test('P47 用戶端名稱固定用設定檔的值；同一主機兩次請求至少隔 delayMs，跨兩次指令呼叫也成立', async () => {
  assert.equal(CFG.userAgent, 'Mozilla/5.0 (compatible; promo-freshness-check/1.0)');
  const first = requester('starbucks');
  await first.rq.request(SB_LIST);
  await first.rq.request(sbUrl(5542));
  assert.deepEqual(first.c.sleeps, [CFG.limits.delayMs]);
  assert.ok(first.a.calls.every((c) => c.userAgent === CFG.userAgent));
  // 第二次「指令呼叫」：新的請求層、同一個暫存資料夾。時鐘只過了 1 秒，所以要再等 2 秒
  const c2 = clock(); c2.t = first.c.t + 1000;
  const second = requester('starbucks', {}, { out: first.out, c: c2 });
  await second.rq.request(sbUrl(5404));
  assert.deepEqual(c2.sleeps, [CFG.limits.delayMs - 1000]);
  assert.equal(second.ledger.requests, 3, '帳本跨呼叫累計');
  assert.equal(readJson(join(first.out, 'ledger.json')).brands.starbucks.requests, 3);
  // 被擋之後也不換名稱：之後根本不再發請求（見下一個測試），已發出的每一個都是同一個名稱
  assert.ok(all.a.calls.every((c) => c.userAgent === CFG.userAgent));
});

test('P47 robots.txt：禁止的路徑不讀（robots-denied）；404 視為沒有限制；讀不到就當天不讀', async () => {
  const rules = parseRobots('User-agent: *\nDisallow: /starbuckschannel/\n\nUser-agent: promo-freshness-check\nDisallow: /stores/private/\nAllow: /stores/private/open\n', CFG.userAgent);
  assert.equal(robotsAllows(rules, '/stores/allevent.jspx'), true);
  assert.equal(robotsAllows(rules, '/stores/private/x'), false);
  assert.equal(robotsAllows(rules, '/stores/private/open/1'), true, '最長的規則說了算');
  assert.equal(robotsAllows(rules, '/starbuckschannel/a'), true, '有指名的那一組優先於 *');
  assert.equal(robotsAllows(parseRobots(raw('starbucks/robots.txt'), CFG.userAgent), '/starbuckschannel/a'), false);
  assert.deepEqual(parseRobots('', CFG.userAgent), []);

  const denied = requester('starbucks', { 'https://www.starbucks.com.tw/robots.txt': reply(200, 'User-agent: *\nDisallow: /stores/\n') }, { robotsRules: null });
  assert.ok(Array.isArray(await denied.rq.robots()));
  assert.equal((await denied.rq.request(SB_LIST)).fail, 'robots-denied');
  assert.equal(denied.rq.failure(), 'robots-denied');
  assert.equal(denied.a.calls.length, 1, '只讀了 robots.txt');

  const none = requester('mos', {}, { robotsRules: null }); // 存檔：摩斯的 robots.txt 是 404
  assert.deepEqual(await none.rq.robots(), []);
  assert.equal((await none.rq.request('https://www.mos.com.tw/index.aspx')).status, 200);

  const dead = requester('cosmed', { 'https://www.cosmed.com.tw/robots.txt': reply(302, '', { location: 'https://example.invalid/robots.txt' }) }, { robotsRules: null });
  assert.equal(await dead.rq.robots(), null);
  assert.equal(dead.rq.failure(), 'redirect-out');
  assert.equal(dead.a.calls.length, 1);

  // 整個流程：robots 不允許 → 品牌狀態 robots-denied、沒有讀清單
  const a = archive({ 'https://www.cosmed.com.tw/robots.txt': reply(200, 'User-agent: *\nDisallow: /news\n') });
  const probe = await runProbe({ root: makeRoot(), env: envOf(), outDir: tmp('luopan-promo-out-'), only: ['cosmed'], deps: depsOf(a) });
  assert.equal(probe.brands.cosmed.status, 'robots-denied');
  assert.deepEqual(a.calls.map((c) => c.url), ['https://www.cosmed.com.tw/robots.txt']);
});

test('P47 官網回 403、429、978：這個品牌今天到此為止，不重試，之後不再發請求', async () => {
  for (const [status, want] of [[403, 'http-403'], [429, 'http-429'], [978, 'http-403']]) {
    const { rq, a, c } = requester('mos', { 'https://www.mos.com.tw/index.aspx': reply(status, 'blocked') });
    const res = await rq.request('https://www.mos.com.tw/index.aspx');
    assert.deepEqual([res.fail, res.blocked], [want, null]);
    assert.equal((await rq.request('https://www.mos.com.tw/news/news.aspx?id=1034')).fail, want);
    assert.equal(a.calls.length, 1, `${status} 之後沒有第二個請求`);
    assert.deepEqual(c.sleeps, [], '沒有等待重試');
    assert.equal(rq.failure(), want);
  }
});

test('P47 逾時與 5xx：等 60 秒重試一次，再失敗就停', async () => {
  let n = 0;
  const flaky = requester('starbucks', { [SB_LIST]: () => (++n === 1 ? reply(503, 'busy') : html(raw('starbucks/allevent.html'))) });
  assert.equal((await flaky.rq.request(SB_LIST)).status, 200);
  assert.deepEqual([flaky.a.calls.length, flaky.c.sleeps.includes(60000)], [2, true]);

  const down = requester('starbucks', { [SB_LIST]: reply(502, 'bad') });
  assert.equal((await down.rq.request(SB_LIST)).fail, 'http-5xx');
  assert.equal(down.a.calls.length, 2);
  assert.equal((await down.rq.request(sbUrl(5542))).fail, 'http-5xx');
  assert.equal(down.a.calls.length, 2);

  const slow = requester('starbucks', { [SB_LIST]: { exit: 28, connect: 200, status: 0, headers: {}, body: Buffer.alloc(0) } });
  assert.equal((await slow.rq.request(SB_LIST)).fail, 'timeout');
  assert.equal(slow.a.calls.length, 2);
});

test('P47 代理拒絕連線記 proxy-blocked，官網自己回的 403 記 http-403', async () => {
  const proxy = requester('starbucks', { [SB_LIST]: { exit: 56, connect: 403, status: 0, headers: {}, body: Buffer.alloc(0) } });
  const res = await proxy.rq.request(SB_LIST);
  assert.deepEqual([res.fail, res.blocked], ['proxy-blocked', 'proxy']);
  assert.equal(proxy.a.calls.length, 1, '不重試');
  const site = requester('starbucks', { [SB_LIST]: reply(403, 'forbidden') });
  assert.deepEqual([(await site.rq.request(SB_LIST)).fail, site.rq.failure()], ['http-403', 'http-403']);
  // 整個流程：狀態寫進 probe.json
  const a = archive({ 'https://www.starbucks.com.tw/robots.txt': { exit: 56, connect: 403, status: 0, headers: {}, body: Buffer.alloc(0) } });
  const probe = await runProbe({ root: makeRoot(), env: envOf(), outDir: tmp('luopan-promo-out-'), only: ['starbucks'], deps: depsOf(a) });
  assert.equal(probe.brands.starbucks.status, 'proxy-blocked');
  assert.equal(a.calls.length, 1);
});

test('P47 轉址逐跳檢查：轉到白名單外就不發第二個請求（redirect-out）；超過 3 次停止', async () => {
  const outside = requester('starbucks', { [SB_LIST]: reply(302, '', { location: 'https://example.invalid/landing' }) });
  assert.equal((await outside.rq.request(SB_LIST)).fail, 'redirect-out');
  assert.deepEqual(outside.a.calls.map((c) => c.url), [SB_LIST], '沒有發出第二個請求');
  assert.equal(outside.rq.failure(), 'redirect-out');

  const hop = (n) => `https://www.starbucks.com.tw/hop/${n}`;
  const chain = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [hop(n), reply(301, '', { location: `/hop/${n + 1}` })]));
  const long = requester('starbucks', chain);
  assert.equal((await long.rq.request(hop(1))).fail, 'too-many-redirects');
  assert.equal(long.a.calls.length, CFG.limits.maxRedirects + 1, '第一個請求加 3 次轉址');

  const ok = requester('pxmart');
  const res = await ok.rq.request('https://www.pxmart.com.tw/campaign/life-will/best-buy');
  assert.equal(res.status, 200);
  assert.equal(decodeURIComponent(res.finalUrl), 'https://www.pxmart.com.tw/campaign/life-will/best-buy/本檔必買');
  assert.equal(ok.a.calls.length, 2);
});

test('P47 POST 與 cookie 可用；curl 的固定參數；超過大小上限記 too-large', async () => {
  const post = requester('seven-eleven');
  const res = await post.rq.request('https://www.7-11.com.tw/readxml.aspx', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'num=0' });
  assert.equal(res.status, 200);
  assert.match(res.text(), /<Item/);
  const call = post.a.calls[0];
  assert.deepEqual([call.method, call.body], ['POST', 'num=0']);
  assert.equal(call.cookieFile, join(post.out, 'seven-eleven', 'cookies.txt'), '每個品牌一個只活在這次執行的 cookie 檔');
  assert.ok(existsSync(join(post.out, 'seven-eleven')));

  const args = curlArgs({ url: 'https://www.7-11.com.tw/readxml.aspx', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'num=0', userAgent: CFG.userAgent, cookieFile: '/x/cookies.txt', maxBytes: 5242880, headFile: '/x/h', bodyFile: '/x/b' });
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.deepEqual([at('--proto'), at('--max-filesize'), at('-A'), at('-b'), at('-c'), at('-w'), at('--data-raw')], ['=https', '5242880', CFG.userAgent, '/x/cookies.txt', '/x/cookies.txt', '%{http_connect} %{http_code}', 'num=0']);
  assert.ok(Number(at('--max-time')) > 0);
  assert.ok(!args.includes('-L') && !args.includes('--location') && !args.includes('-k') && !args.includes('--insecure'), '不自動跟隨轉址、不關憑證檢查');
  assert.deepEqual(args.slice(-2), ['--', 'https://www.7-11.com.tw/readxml.aspx']);
  assert.throws(() => curlArgs({ url: 'https://x.invalid/', method: 'DELETE', userAgent: 'x', cookieFile: 'c', maxBytes: 1, headFile: 'h', bodyFile: 'b' }));

  const big = requester('starbucks', { [SB_LIST]: reply(200, Buffer.alloc(CFG.limits.maxBytes + 1)), [sbUrl(1)]: { exit: 63, connect: 200, status: 200, headers: {}, body: Buffer.alloc(0) } });
  assert.equal((await big.rq.request(SB_LIST)).fail, 'too-large');
  assert.equal((await big.rq.request(sbUrl(1))).fail, 'too-large');
  assert.equal(big.rq.failure(), null, '只是這一項不抓，品牌不停');
});

test('P47 上限：每個品牌、每次執行、每天（接續主線狀態檔的用量）、時間；到上限就停，記 quota', async () => {
  const small = (limits, brandMax) => ({ ...CFG, limits: { ...CFG.limits, ...limits }, brands: CFG.brands.map((b) => (b.channel === 'starbucks' && brandMax ? { ...b, maxRequests: brandMax } : b)) });
  // 每個品牌
  const perBrand = requester('starbucks', {}, { cfg: small({}, 2) });
  await perBrand.rq.request(SB_LIST); await perBrand.rq.request(sbUrl(5542));
  assert.equal((await perBrand.rq.request(sbUrl(5404))).fail, 'quota');
  assert.deepEqual([perBrand.a.calls.length, perBrand.rq.failure()], [2, 'quota']);
  // 每次執行：跨兩次指令呼叫累計
  const cfgRun = small({ requestsPerRun: 3 });
  const run1 = requester('starbucks', {}, { cfg: cfgRun });
  await run1.rq.request(SB_LIST); await run1.rq.request(sbUrl(5542));
  const run2 = requester('louisa', {}, { cfg: cfgRun, out: run1.out, c: run1.c });
  assert.equal((await run2.rq.request('https://www.louisacoffee.co/news')).status, 200);
  assert.equal((await run2.rq.request('https://www.louisacoffee.co/newsDetail/466')).fail, 'quota');
  assert.equal(run2.a.calls.length, 1);
  // 每天：當天稍早已經合併的執行，用量從主線狀態檔的 run 接續算
  const state = { ...emptyPromoState(), run: { date: TODAY, runs: 1, requests: 198, images: 0, minutes: 5, brandsOk: 6, brandsFailed: 0, backlog: 0, pruned: 0 } };
  const day = requester('starbucks', {}, { state });
  assert.equal(day.ledger.base.requests, 198);
  await day.rq.request(SB_LIST); await day.rq.request(sbUrl(5542));
  assert.equal((await day.rq.request(sbUrl(5404))).fail, 'quota');
  assert.equal(day.a.calls.length, 2);
  // 不是今天的 run 不接續
  assert.equal(loadLedger(tmp('luopan-promo-out-'), TODAY, { ...state, run: { ...state.run, date: '2026-12-23' } }).base.requests, 0);
  // 時間
  const timed = requester('starbucks');
  await timed.rq.request(SB_LIST);
  timed.c.t += CFG.limits.minutesPerRun * 60000;
  assert.equal((await timed.rq.request(sbUrl(5542))).fail, 'quota');
  assert.equal(timed.a.calls.length, 1);
  // 整個流程：品牌狀態記 quota，其他品牌不受某一個品牌自己的上限影響
  const a = archive();
  const probe = await runProbe({ root: makeRoot({ cfg: small({}, 1) }), env: envOf(), outDir: tmp('luopan-promo-out-'), only: ['starbucks', 'cosmed'], deps: depsOf(a) });
  assert.deepEqual([probe.brands.starbucks.status, probe.brands.cosmed.status], ['quota', 'ok']);
});

test('P47 高度 4644 的圖切成 4 段以上、相鄰兩段重疊，每段計入圖片額度；額度不夠就不切', async () => {
  const plan = tilePlan(4644, 1600);
  assert.ok(plan.length >= 4);
  assert.deepEqual(plan, [{ y: 0, h: 1600 }, { y: 1440, h: 1600 }, { y: 2880, h: 1600 }, { y: 4320, h: 324 }]);
  assert.deepEqual(tilePlan(1600, 1600), [{ y: 0, h: 1600 }]);
  assert.deepEqual(tilePlan(660, 1600), [{ y: 0, h: 660 }]);

  const out = tmp('luopan-promo-out-');
  const dir = makeRoot();
  const a = archive();
  const c = clock();
  await runProbe({ root: dir, env: envOf(), outDir: out, only: ['starbucks'], deps: depsOf(a, c) });
  const report = await runFetch({ root: dir, env: envOf(), outDir: out, brandId: 'starbucks', keys: ['n5520'], images: true, deps: depsOf(a, c, fakeTools(4644)) });
  const e = report.items.starbucks.n5520;
  assert.deepEqual([e.status, e.images, e.vs], ['ok', 4, 'first']);
  assert.deepEqual(e.files.find((f) => f.kind === 'image').tiles, ['tile-01.png', 'tile-02.png', 'tile-03.png', 'tile-04.png']);
  assert.ok(existsSync(join(out, 'starbucks/n5520/tile-04.png')) && existsSync(join(out, 'starbucks/n5520/asset-01.jpg')) && existsSync(join(out, 'starbucks/n5520/content.txt')));
  const ledger = readJson(join(out, 'ledger.json'));
  assert.deepEqual([ledger.images, ledger.brands.starbucks.images], [4, 4]);
  assert.equal(ledger.requests, 4, 'robots、清單、內頁、圖：跨兩次指令呼叫累計');
  // 額度：每個品牌保留 4 張，其餘 16 張共用
  assert.equal(imagesLeft(ledger, CFG, 'starbucks'), 16);
  assert.equal(imagesLeft(ledger, CFG, 'mos'), 20);
  // 今天稍早用了 14 張（舊的狀態檔沒有分品牌）：全部算在共用的份上
  assert.equal(imagesLeft({ ...ledger, base: { requests: 0, images: 14 } }, CFG, 'starbucks'), 2);
  // 當天稍早已經用了 38 張：剩下的不夠切 4 段，這張圖就不切、內容不算完整
  const state = { ...emptyPromoState(), run: { date: TODAY, runs: 1, requests: 10, images: 38, minutes: 5, brandsOk: 6, brandsFailed: 0, backlog: 0, pruned: 0 } };
  const dir2 = makeRoot({ state });
  const out2 = tmp('luopan-promo-out-');
  await runProbe({ root: dir2, env: envOf(), outDir: out2, only: ['mos'], deps: depsOf(a, c) });
  const poster = 'https://www.mos.com.tw/Upload/images/202612/202612-%E6%A8%A3%E6%9C%AC%E6%AD%A1%E8%81%9A%E7%B6%B2%E8%B7%AF%E5%9C%96_EDM.jpg';
  const a2 = archive({ [poster]: reply(200, 'fake image bytes', { 'content-type': 'image/jpeg' }) });
  const r2 = await runFetch({ root: dir2, env: envOf(), outDir: out2, brandId: 'mos', keys: ['id1091'], images: true, deps: depsOf(a2, c, fakeTools(4644 * 2)) });
  const m = r2.items.mos.id1091;
  assert.deepEqual([m.images, m.dh, m.files.find((f) => f.kind === 'image').note], [0, null, '圖片額度用完']);
});

test('P47 假的 200：內容不是內頁就把這個 key 當成已經不在，不留下內容給人讀', async () => {
  const out = tmp('luopan-promo-out-');
  const dir = makeRoot();
  const list = raw('starbucks/allevent.html').replace('<div id="tabs-1"', '<div id="tabs-1"').replace(/(<div id="tabs-1"[\s\S]*?<ul[^>]*>)/, '$1<li><a href="allevent/show.jspx?n=5558"><h3>已經結束的活動樣本</h3><p>2026/12/20-2027/1/5</p></a></li>');
  const a = archive({ [SB_LIST]: html(list) });
  const c = clock();
  const probe = await runProbe({ root: dir, env: envOf(), outDir: out, only: ['starbucks'], deps: depsOf(a, c) });
  assert.ok(probe.brands.starbucks.diff.new.includes('n5558'));
  const report = await runFetch({ root: dir, env: envOf(), outDir: out, brandId: 'starbucks', keys: ['n5558', 'n5542'], deps: depsOf(a, c) });
  assert.equal(report.items.starbucks.n5558.status, 'gone');
  assert.ok(!existsSync(join(out, 'starbucks/n5558/content.txt')) && !existsSync(join(out, 'starbucks/n5558/page.html')));
  assert.equal(report.items.starbucks.n5542.status, 'ok');
  assert.match(readFileSync(join(out, 'starbucks/n5542/content.txt'), 'utf8'), /2026\/12\/2–12\/28/);
  // 最終網址和請求的不同（被轉走）也一樣
  const a2 = archive({ [SB_LIST]: html(list), [sbUrl(5558)]: reply(302, '', { location: '/stores/allevent.jspx' }) });
  const r2 = await runFetch({ root: dir, env: envOf(), outDir: out, brandId: 'starbucks', keys: ['n5558'], deps: depsOf(a2, c) });
  assert.deepEqual([r2.items.starbucks.n5558.status, r2.items.starbucks.n5558.note], ['gone', '被轉到別的網址']);
  // 不合格式的 key、不是 auto 的品牌、沒有先跑 --out：都直接拒絕
  await assert.rejects(runFetch({ root: dir, env: envOf(), outDir: out, brandId: 'starbucks', keys: ['../x'], deps: depsOf(a, c) }), /清單鍵/);
  await assert.rejects(runFetch({ root: dir, env: envOf(), outDir: out, brandId: 'hilife', keys: ['n1'], deps: depsOf(a, c) }), /auto/);
  await assert.rejects(runFetch({ root: dir, env: envOf(), outDir: tmp('luopan-promo-out-'), brandId: 'starbucks', keys: ['n5542'], deps: depsOf(a, c) }), /--out/);
});

// =====================================================================================
// P48 --apply
// =====================================================================================

/** 跑一輪 --out（只跑指定品牌），回傳 { probe, out, a, c }。 */
async function probeDay(dir, { today = TODAY, only = ['starbucks'], extra = {}, out = tmp('luopan-promo-out-'), tools } = {}) {
  const a = archive(extra);
  const c = clock(`${today}T03:23:00Z`);
  const probe = await runProbe({ root: dir, env: envOf(today), outDir: out, only, deps: depsOf(a, c, tools) });
  // 摩斯全靠圖，測試裡預設切圖；其他品牌和真的程式一樣預設不切
  const fetch = (brandId, keys, opts = {}) => runFetch({ root: dir, env: envOf(today), outDir: out, brandId, keys, images: brandId === 'mos', ...opts, deps: depsOf(a, c, tools) });
  const apply = (review = null) => runApply({ root: dir, env: envOf(today), outDir: out, review });
  return { probe, out, a, c, dir, fetch, apply };
}
const codes = (r) => r.problems.map((p) => `${p.code}:${p.id}`);

test('P48 原文比對：period.text 不在取回的文字裡 → 結束碼 2 並列出該 id；改正後 → 0，狀態檔出現核對憑據', async () => {
  const dir = makeRoot();
  const d = await probeDay(dir);
  await d.fetch('starbucks', ['n5542']);
  const id = 'starbucks-20261202-n5542';
  setDoc(dir, 'starbucks', [rec(id, 'n5542', { period: { text: '2026/12/2–12/29' } })]);
  const bad = d.apply();
  assert.deepEqual(codes(bad), [`text-mismatch:${id}`]);
  assert.match(bad.problems[0].text, /period\.text/);
  assert.equal(stateOf(dir).attest[id], undefined);
  assert.equal(stateOf(dir).seen.starbucks.n5542.fp, readJson(join(d.out, 'starbucks/list.json')).items.find((it) => it.key === 'n5542').fp, '有紀錄的新項目算結清（紀錄還沒通過核對：這裡列為問題，護欄也會擋）');
  const cli = (args) => spawnSync(process.execPath, [join(root, 'scripts/promo-probe.mjs'), `--root=${dir}`, ...args], { env: { ...process.env, BUILD_DATE: TODAY, PROMO_CONFIG: '', PROMO_STATE: '' }, encoding: 'utf8' });
  const r2 = cli(['--apply', `--out=${d.out}`]);
  assert.equal(r2.status, 2, r2.stderr);
  assert.match(r2.stdout, new RegExp(`\\[text-mismatch\\]（starbucks）${id}`));
  // 沒有今天取回的內容也不行
  setDoc(dir, 'starbucks', [rec('starbucks-20261202-n5520', 'n5520', {})]);
  assert.deepEqual(codes(d.apply()), ['no-content:starbucks-20261202-n5520']);
  // 改正：逐字抄官方的期間與一句原文（空白、全形半形不影響）
  setDoc(dir, 'starbucks', [rec(id, 'n5542', { period: { text: '2026/12/2 – 12/28' }, source: { quote: '樣本套餐　１８８元' } })]);
  const r3 = cli(['--apply', `--out=${d.out}`]);
  assert.equal(r3.status, 0, r3.stdout + r3.stderr);
  const st = stateOf(dir);
  assert.deepEqual(st.attest[id], { at: TODAY, kind: 'text', h: promoAttestHash(docOf(dir, 'starbucks')[0]), reads: 1 });
  assert.match(st.seen.starbucks.n5542.dh, /^[0-9a-f]{16}$/);
  assert.equal(st.seen.starbucks.n5542.cls, 'promo');
  assert.deepEqual(validatePromoState(st), []);
  // --out 不可以指到 repo 裡面
  assert.equal(cli(['--apply', `--out=${join(dir, 'x')}`]).status, 1);
  assert.equal(squash('１２／２８ （一）\n　全門市'), '12/28(一)全門市');
  assert.equal(pageText('<p>A&amp;B&#65;</p><script>x()</script><div>&#x4e2d;文</div>'), 'A&BA\n中文');
});

test('P48 清單日期交叉比對：紀錄期間超出清單上寫的期間 → 列為問題；落在其中 → 通過', async () => {
  const dir = makeRoot();
  const d = await probeDay(dir);
  await d.fetch('starbucks', ['n5542']);
  const id = 'starbucks-20261202-n5542';
  // 內頁第二處寫的期間抄對了，但起訖日比清單上的「2026/12/2(三) - 12/28(一)」晚一天結束
  setDoc(dir, 'starbucks', [rec(id, 'n5542', { validUntil: '2026-12-29' })]);
  const bad = d.apply();
  assert.deepEqual(codes(bad), [`list-period:${id}`]);
  assert.match(bad.problems[0].text, /2026-12-28/);
  setDoc(dir, 'starbucks', [rec(id, 'n5542', { validFrom: '2026-12-01' })]);
  assert.deepEqual(codes(d.apply()), [`list-period:${id}`]);
  // 拆成多筆、各自比整檔短：可以
  setDoc(dir, 'starbucks', [rec(`${id}-a`, 'n5542', { validUntil: '2026-12-14' }), rec('starbucks-20261215-n5542-b', 'n5542', { validFrom: '2026-12-15' })]);
  assert.deepEqual(codes(d.apply()), []);
});

const POSTER = 'https://www.mos.com.tw/Upload/images/202612/202612-%E6%A8%A3%E6%9C%AC%E6%AD%A1%E8%81%9A%E7%B6%B2%E8%B7%AF%E5%9C%96_EDM.jpg';
const MOS_EXTRA = { [POSTER]: reply(200, 'poster bytes (test sample)', { 'content-type': 'image/jpeg' }) };
const mosRec = (over = {}) => rec('mos-20261201-id1091-hotdog', 'id1091', {
  title: 'MOS 熱狗第二件半價', summary: '上午 10:30 以後一次買兩支，合計 75 元。', validFrom: '2026-12-01', validUntil: '2027-01-03',
  period: { text: '2026.12.1~2027.1.3' }, ...over,
  source: { url: 'https://www.mos.com.tw/news/news.aspx?id=1091', method: 'image', image: POSTER, confidence: 'medium', quote: '2026.12.1~2027.1.3 MOS熱狗第二件半價 優惠價$75', ...over.source },
});
const readTable = (today, over = {}) => ({ key: 'id1091', readAt: today, entries: [
  { label: '加購玩具', periodText: '2026.12.1~12.25', validFrom: '2026-12-01', validUntil: '2026-12-25', onDates: null, weekdays: null, numbers: ['99'] },
  { label: '熱狗第二件半價', periodText: '2026.12.1~2027.1.3', validFrom: '2026-12-01', validUntil: '2027-01-03', onDates: null, weekdays: null, numbers: ['75', '100', '10:30'], ...over },
] });

test('P48 讀圖表：兩份不一樣 → 列為問題；兩份都一致 → reads 1；隔天的 read-c 一致 → reads 2，同一天再跑不會變成 3', async () => {
  const dir = makeRoot();
  const id = 'mos-20261201-id1091-hotdog';
  const d = await probeDay(dir, { only: ['mos'], extra: MOS_EXTRA });
  await d.fetch('mos', ['id1091']);
  const kdir = join(d.out, 'mos/id1091');
  assert.ok(existsSync(join(kdir, 'tile-04.png')));
  setDoc(dir, 'mos', [mosRec()]);
  assert.deepEqual(codes(d.apply()), [`read-missing:${id}`], '圖片來源不能只靠原文比對');
  writeJson(join(kdir, 'read-a.json'), readTable(TODAY));
  writeJson(join(kdir, 'read-b.json'), readTable(TODAY, { validUntil: '2027-01-13', periodText: '2026.12.1~2027.1.13' }));
  assert.deepEqual(codes(d.apply()), [`read-mismatch:${id}`], 'read-a 與 read-b 的結束日不同');
  assert.equal(stateOf(dir).attest[id], undefined);
  // 不是今天寫的讀圖表不算
  writeJson(join(kdir, 'read-b.json'), readTable('2026-12-23'));
  assert.deepEqual(codes(d.apply()), [`read-missing:${id}`]);
  // 紀錄裡的數字圖上沒有
  writeJson(join(kdir, 'read-b.json'), readTable(TODAY, { numbers: ['100', '10:30'] }));
  assert.deepEqual(codes(d.apply()), [`read-mismatch:${id}`]);
  writeJson(join(kdir, 'read-b.json'), readTable(TODAY));
  assert.deepEqual(codes(d.apply()), []);
  const h = promoAttestHash(mosRec());
  assert.deepEqual(stateOf(dir).attest[id], { at: TODAY, kind: 'image', h, reads: 1 });
  assert.equal(stateOf(dir).brands.mos.reconciledAt, TODAY);

  // 隔天：列進 confirm；read-c 一致 → reads 2，程式把查核日改成當天
  const next = '2026-12-25';
  const d2 = await probeDay(dir, { today: next, only: ['mos'], extra: MOS_EXTRA });
  assert.deepEqual(d2.probe.brands.mos.confirm, ['id1091']);
  await d2.fetch('mos', ['id1091']);
  assert.deepEqual(codes(d2.apply()), [], '還沒寫 read-c：不算問題，明天再列一次');
  assert.equal(stateOf(dir).attest[id].reads, 1);
  writeJson(join(d2.out, 'mos/id1091/read-c.json'), readTable(next));
  assert.deepEqual(codes(d2.apply()), []);
  assert.deepEqual(stateOf(dir).attest[id], { at: next, kind: 'image', h, reads: 2 });
  assert.equal(docOf(dir, 'mos')[0].source.verifiedAt, next);
  d2.apply();
  assert.equal(stateOf(dir).attest[id].reads, 2, '同一個資料夾重跑');
  // 同一天的另一次執行（補跑）：不再列進 confirm，也不會變成 3
  const d3 = await probeDay(dir, { today: next, only: ['mos'], extra: MOS_EXTRA });
  assert.deepEqual(d3.probe.brands.mos.confirm, []);
  await d3.fetch('mos', ['id1091']);
  writeJson(join(d3.out, 'mos/id1091/read-c.json'), readTable(next));
  assert.deepEqual(codes(d3.apply()), []);
  assert.equal(stateOf(dir).attest[id].reads, 2);

  // 複核不一致 → 列為問題；設成保留就不再是問題
  const dir2 = makeRoot({ state: { ...emptyPromoState(), attest: { [id]: { at: TODAY, kind: 'image', h, reads: 1 } } }, docs: { mos: [mosRec()] } });
  const e = await probeDay(dir2, { today: next, only: ['mos'], extra: MOS_EXTRA });
  await e.fetch('mos', ['id1091']);
  writeJson(join(e.out, 'mos/id1091/read-c.json'), readTable(next, { validUntil: '2027-01-08', periodText: '2026.12.1~2027.1.8' }));
  assert.deepEqual(codes(e.apply()), [`confirm-mismatch:${id}`]);
  setDoc(dir2, 'mos', [mosRec({ hold: { reason: 'image-unclear', since: next, note: '兩次讀的結束日不同' } })]);
  assert.deepEqual(codes(e.apply()), []);

  // 比對的細節
  const r = mosRec();
  assert.equal(readMatches(readTable(TODAY).entries[1], r), true);
  assert.equal(readMatches(readTable(TODAY).entries[0], r), false);
  assert.equal(readMatches({ ...readTable(TODAY).entries[1], weekdays: [1] }, r), false);
  assert.equal(readMatches(null, r), false);
});

test('P48 指紋只在結清時前進：紀錄沒處理 → 明天仍報 changed；沒分類的新項目明天仍是 new；品牌檔沒動 → 既有的指紋全部不變', async () => {
  const live = rec('starbucks-20261202-n5542', 'n5542', { firstSeenAt: '2026-12-20', source: { verifiedAt: '2026-12-20' } });
  const old = 'aaaaaaaaaaaaaaaa';
  const seen = { starbucks: {
    n5542: { fp: old, dh: null, first: '2026-12-20', last: '2026-12-23', cls: 'promo' },
    n5404: { fp: 'bbbbbbbbbbbbbbbb', dh: null, first: '2026-12-20', last: '2026-12-23', cls: 'skip', why: '限定某張卡的純付款優惠' },
  } };
  const state = { ...emptyPromoState(), seen, brands: { starbucks: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-23', recent: '1', listed: 21 }) }, attest: { [live.id]: { at: '2026-12-20', kind: 'text', h: promoAttestHash(live), reads: 1 } } };
  const dir = makeRoot({ state, docs: { starbucks: [live] } });
  const d = await probeDay(dir);
  const b = d.probe.brands.starbucks;
  assert.deepEqual(b.diff.changed.sort(), ['n5404', 'n5542']);
  assert.equal(b.diff.new.length + b.diff.expired.length, 19);
  assert.ok(b.todo.includes('n5404') && !b.todo.includes('n5542'), '原本不收錄的要重新判斷；有紀錄的不進 todo');
  assert.ok(b.todo.length <= CFG.limits.newItemsPerBrand);
  assert.deepEqual(codes(d.apply()), []);
  const st = stateOf(dir);
  // (a)(c) 品牌檔和快照相同：既有的指紋全部不變，只有 last 更新
  assert.deepEqual([st.seen.starbucks.n5542.fp, st.seen.starbucks.n5404.fp], [old, 'bbbbbbbbbbbbbbbb']);
  assert.deepEqual([st.seen.starbucks.n5542.last, st.seen.starbucks.n5404.last], [TODAY, TODAY]);
  // (b) 沒有紀錄也沒有 skip 的新項目不寫進 seen
  const auto = b.skipped.map((x) => x.key); // 星禮程的純兌換與贈星：程式依類別略過，記成不收錄
  assert.equal(auto.length, 6);
  assert.deepEqual(Object.keys(st.seen.starbucks).sort(), ['n5404', 'n5542', ...auto].sort());
  // 對照不成立：已上架紀錄的 key 變了而沒處理
  assert.deepEqual([st.brands.starbucks.reconciledAt, st.brands.starbucks.status, st.brands.starbucks.recent, st.brands.starbucks.failStreak], ['2026-12-23', 'ok', '10', 0]);
  assert.equal(st.brands.starbucks.backlog, 14, '19 個新項目扣掉依類別略過的 6 個，加 1 個要重新判斷的');
  assert.equal(readFileSync(join(dir, 'data/catalog/promos-starbucks.json'), 'utf8'), readFileSync(join(d.out, 'snapshot/promos-starbucks.json'), 'utf8'), '品牌檔沒有被程式改動');
  // 用產生的狀態檔再跑一次 --out（隔天）：仍報 changed 與 new
  const d2 = await probeDay(dir, { today: '2026-12-25' });
  assert.deepEqual(d2.probe.brands.starbucks.diff.changed.sort(), ['n5404', 'n5542']);
  assert.ok(d2.probe.brands.starbucks.diff.new.includes('n5552'));
  // 這次處理：重新核對那筆紀錄、把不收的記成 skip → 指紋前進、對照成立
  await d2.fetch('starbucks', ['n5542']);
  setDoc(dir, 'starbucks', [{ ...live, source: { ...live.source, verifiedAt: '2026-12-25' } }]);
  writeJson(join(d2.out, 'classify.json'), { starbucks: { n5404: { cls: 'skip', why: '限定聯名卡，另外處理' }, n5552: { cls: 'skip', why: '集點兌換，不是門市活動' } } });
  assert.deepEqual(codes(d2.apply()), []);
  const st2 = stateOf(dir);
  const fpOf = (k) => readJson(join(d2.out, 'starbucks/list.json')).items.find((it) => it.key === k).fp;
  assert.deepEqual([st2.seen.starbucks.n5542.fp, st2.seen.starbucks.n5404.fp, st2.seen.starbucks.n5552.fp], [fpOf('n5542'), fpOf('n5404'), fpOf('n5552')]);
  assert.deepEqual([st2.seen.starbucks.n5404.why, st2.seen.starbucks.n5552.cls], ['限定聯名卡，另外處理', 'skip']);
  const expired2 = d2.probe.brands.starbucks.diff.expired.length; // 12/24 當天結束的活動，隔天就是過期的
  assert.deepEqual([st2.brands.starbucks.reconciledAt, st2.brands.starbucks.backlog, st2.brands.starbucks.recent], ['2026-12-25', 21 - 3 - 6 - expired2, '101']);
  assert.equal(st2.attest[live.id].at, '2026-12-25');
  // 第三天：都一樣了
  const d3 = await probeDay(dir, { today: '2026-12-26' });
  assert.deepEqual(d3.probe.brands.starbucks.diff.changed, []);
  assert.equal(d3.probe.brands.starbucks.diff.same, 3 + 6 + expired2);
});

test('P48 指紋：同一個 key、同樣的標題，圖檔網址不同就是 changed', async () => {
  const item = { title: '活動', dateText: '2026/12/1-12/31', url: sbUrl(1), assets: ['https://www.starbucks.com.tw/a.jpg', 'https://www.starbucks.com.tw/b.jpg'] };
  assert.equal(fingerprint(item), fingerprint({ ...item, assets: [...item.assets].reverse() }), '圖檔順序不影響');
  assert.notEqual(fingerprint(item), fingerprint({ ...item, assets: ['https://www.starbucks.com.tw/a.jpg', 'https://www.starbucks.com.tw/c.jpg'] }));
  assert.notEqual(fingerprint(item), fingerprint({ ...item, dateText: '2026/12/1-12/30' }));
  assert.notEqual(fingerprint(item), fingerprint({ ...item, title: '活動 ' + '改' }));
  // 摩斯：清單上的活動圖換了檔名
  const dir = makeRoot();
  const d = await probeDay(dir, { only: ['mos'] });
  writeJson(join(d.out, 'classify.json'), { mos: Object.fromEntries(d.probe.brands.mos.diff.new.map((k) => [k, { cls: 'skip', why: '測試：先全部記成不收' }])) });
  d.apply();
  const swapped = raw('mos/news-1034.html').replace(/(news\.aspx\?id=1094"><img[^>]*src=")[^"]+/, '$1/Upload/images/202612/new-banner.jpg');
  assert.notEqual(swapped, raw('mos/news-1034.html'));
  const d2 = await probeDay(dir, { today: '2026-12-25', only: ['mos'], extra: { 'https://www.mos.com.tw/news/news.aspx?id=1034': html(swapped) } });
  assert.deepEqual([d2.probe.brands.mos.diff.changed, d2.probe.brands.mos.diff.same], [['id1094'], 9]);
});

test('P48 對照成立：兩個條件都成立 → 今天；有新項目沒分類 → 仍是今天，backlog 是筆數', async () => {
  const dir = makeRoot();
  const d = await probeDay(dir);
  await d.fetch('starbucks', ['n5542']);
  setDoc(dir, 'starbucks', [rec('starbucks-20261202-n5542', 'n5542')]);
  writeJson(join(d.out, 'classify.json'), { starbucks: { n5552: { cls: 'skip', why: '集點兌換' }, n5404: { cls: 'skip', why: '' }, n5410: { cls: 'promo' } } });
  assert.deepEqual(codes(d.apply()), []);
  const st = stateOf(dir);
  assert.deepEqual([st.brands.starbucks.reconciledAt, st.brands.starbucks.checkedAt, st.brands.starbucks.recent, st.brands.starbucks.listed], [TODAY, TODAY, '1', 21]);
  assert.equal(st.brands.starbucks.backlog, 13, '21 項裡一項有紀錄、一項記了 skip（沒寫原因的 skip 不算）、6 項程式依類別略過');
  assert.deepEqual([st.run.date, st.run.runs, st.run.brandsOk, st.run.brandsFailed, st.run.backlog, st.run.pruned], [TODAY, 1, 1, 5, 13, 0]);
  assert.deepEqual([st.run.requests, st.run.images], [3, 0]);
  assert.ok(st.run.minutes >= 0);
  // --only 沒選到的品牌：狀態照抄快照（這裡是完全沒有）
  assert.deepEqual(Object.keys(st.brands), ['starbucks']);
});

test('P48 筆數檢查：比上次少一半以上 → shrunk，不產生 gone，對照日不變；某個分區是 0、少於下限 → structure', async () => {
  const live = rec('starbucks-20261202-n5542', 'n5542', { firstSeenAt: '2026-12-20', source: { verifiedAt: '2026-12-20' } });
  const state = () => ({ ...emptyPromoState(), brands: { starbucks: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-23', recent: '1111', listed: 21 }) } });
  const run = async (list, st = state()) => {
    const dir = makeRoot({ state: st, docs: { starbucks: [live] } });
    const d = await probeDay(dir, { extra: { [SB_LIST]: list } });
    const r = d.apply();
    return { b: d.probe.brands.starbucks, after: stateOf(dir).brands.starbucks, problems: r.problems, dir, d };
  };
  // 上次 21 項、這次 9 項，而且有紀錄的 n5542 不在清單上
  const shrunk = await run(sbList(...nine()));
  assert.deepEqual([shrunk.b.status, shrunk.b.listed, shrunk.b.diff.gone, shrunk.b.diff.missing], ['shrunk', 9, [], []]);
  assert.deepEqual([shrunk.after.status, shrunk.after.reconciledAt, shrunk.after.failStreak, shrunk.after.recent, shrunk.after.listed], ['shrunk', '2026-12-23', 1, '11110', 21], '清單不正常的日子不更新 listed：下一次比的仍然是上一次正常時的筆數');
  assert.equal(docOf(shrunk.dir, 'starbucks')[0].withdrawnAt, null);
  assert.deepEqual(stateOf(shrunk.dir).seen.starbucks ?? {}, {}, '清單不可信的日子不記任何指紋');
  // 上次就是 9 項：筆數正常，n5542 不在清單上 → gone（星巴克的清單保證列出全部）
  const st9 = state(); st9.brands.starbucks.listed = 9;
  const gone = await run(sbList(...nine()), st9);
  assert.deepEqual([gone.b.status, gone.b.diff.gone], ['ok', ['n5542']]);
  assert.equal(gone.after.reconciledAt, '2026-12-23', '紀錄還沒處理（沒有設 withdrawnAt）：對照不成立');
  setDoc(gone.dir, 'starbucks', [{ ...live, withdrawnAt: TODAY }]);
  gone.d.apply();
  assert.equal(stateOf(gone.dir).brands.starbucks.reconciledAt, TODAY);
  // 星禮程那一區是 0
  const [t1] = nine([[5542, '樣本滿足套餐', '2026/12/2(三) - 12/28(一)'], [9101, '樣本', null], [9102, '樣本', null], [9103, '樣本', null]]);
  const zero = await run(sbList(t1, []));
  assert.deepEqual([zero.b.status, zero.b.listed, zero.b.diff.gone], ['structure', 9, []]);
  assert.match(zero.b.note, /tabs-3/);
  assert.equal(zero.after.reconciledAt, '2026-12-23');
  // 少於下限
  const few = await run(sbList(t1.slice(0, 3), [[9006, '樣本', null]]));
  assert.deepEqual([few.b.status, few.b.diff.gone], ['structure', []]);
  // 清單頁本身讀不到（404）或解析不出東西
  const missing = await run(reply(404, 'gone'));
  assert.deepEqual([missing.b.status, missing.after.listed, missing.after.failStreak], ['structure', 21, 1]);
});

test('P48 冪等：同一個 --out 資料夾連跑兩次，狀態檔逐位元組相同，failStreak 只加一次', async () => {
  const state = { ...emptyPromoState(), brands: {
    louisa: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-22', status: 'timeout', failStreak: 1, recent: '110', listed: 5 }),
    cosmed: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-23', recent: '111', listed: 51, review: true }),
  } };
  const dir = makeRoot({ state });
  const d = await probeDay(dir, { only: ['starbucks', 'louisa'], extra: { 'https://www.louisacoffee.co/news': reply(403, 'no') } });
  assert.equal(d.probe.brands.louisa.status, 'http-403');
  await d.fetch('starbucks', ['n5542']);
  setDoc(dir, 'starbucks', [rec('starbucks-20261202-n5542', 'n5542')]);
  d.apply();
  const first = readFileSync(join(dir, 'data/promo-state.json'));
  const doc1 = readFileSync(join(dir, 'data/catalog/promos-starbucks.json'));
  d.apply();
  assert.ok(first.equals(readFileSync(join(dir, 'data/promo-state.json'))), '狀態檔逐位元組相同');
  assert.ok(doc1.equals(readFileSync(join(dir, 'data/catalog/promos-starbucks.json'))));
  const st = stateOf(dir);
  assert.deepEqual([st.brands.louisa.failStreak, st.brands.louisa.status, st.brands.louisa.reconciledAt, st.brands.louisa.recent, st.brands.louisa.listed], [2, 'http-403', '2026-12-22', '1100', 5]);
  assert.equal(st.run.runs, 1);
  assert.deepEqual(st.brands.cosmed, state.brands.cosmed, '--only 沒選到的品牌照抄快照');
  // 同一天重跑 --out 不覆蓋快照
  await runProbe({ root: dir, env: envOf(), outDir: d.out, only: ['starbucks', 'louisa'], deps: depsOf(d.a, d.c) });
  assert.deepEqual(readJson(join(d.out, 'snapshot/promo-state.json')), state);
  d.apply();
  assert.equal(stateOf(dir).brands.louisa.failStreak, 2);
});

test('P48 重讀省工：內容雜湊相同 → 程式把查核日改成今天；不同 → 列為問題', async () => {
  const id = 'starbucks-20261202-n5542';
  const first = '2026-12-16';
  const dir = makeRoot();
  const d = await probeDay(dir, { today: first });
  await d.fetch('starbucks', ['n5542']);
  setDoc(dir, 'starbucks', [rec(id, 'n5542', { firstSeenAt: first, source: { verifiedAt: first } })]);
  assert.deepEqual(codes(d.apply()), []);
  const dh = stateOf(dir).seen.starbucks.n5542.dh;
  assert.match(dh, /^[0-9a-f]{16}$/);
  const copy = (from) => { const to = makeRoot({ state: stateOf(from), docs: { starbucks: docOf(from, 'starbucks') } }); return to; };

  // 8 天後：列進 reread；內容沒變（頁面上每次不同的腳本片段不影響）
  const same = copy(dir);
  const d2 = await probeDay(same);
  assert.deepEqual(d2.probe.brands.starbucks.reread, ['n5542']);
  const fetched = await d2.fetch('starbucks', ['n5542']);
  assert.deepEqual([fetched.items.starbucks.n5542.vs, fetched.items.starbucks.n5542.dh], ['same', dh]);
  assert.deepEqual(codes(d2.apply()), []);
  assert.equal(docOf(same, 'starbucks')[0].source.verifiedAt, TODAY);
  assert.deepEqual(stateOf(same).attest[id], { at: TODAY, kind: 'text', h: promoAttestHash(docOf(same, 'starbucks')[0]), reads: 1 });
  assert.equal(stateOf(same).brands.starbucks.reconciledAt, TODAY);

  // 內頁的文字改了（清單上看不出來）
  const changed = copy(dir);
  const page = raw('starbucks/show-n5542.html').replace('188元', '198元');
  const d3 = await probeDay(changed, { extra: { [sbUrl(5542)]: html(page) } });
  const f3 = await d3.fetch('starbucks', ['n5542']);
  assert.equal(f3.items.starbucks.n5542.vs, 'changed');
  assert.deepEqual(codes(d3.apply()), ['reread-changed:n5542']);
  assert.equal(docOf(changed, 'starbucks')[0].source.verifiedAt, first, '程式不替人更新查核日');
  // 照 changed 處理之後就不再是問題
  setDoc(changed, 'starbucks', [rec(id, 'n5542', { firstSeenAt: first, summary: '樣本可頌加蛋糕的組合 198 元。', source: { verifiedAt: TODAY, quote: '樣本套餐 198元' } })]);
  assert.deepEqual(codes(d3.apply()), []);
  assert.notEqual(stateOf(changed).seen.starbucks.n5542.dh, dh);

  // 內頁已經不在
  const gone = copy(dir);
  const d4 = await probeDay(gone, { extra: { [sbUrl(5542)]: html(raw('starbucks/show-n5558-list-instead.html')) } });
  await d4.fetch('starbucks', ['n5542']);
  assert.deepEqual(codes(d4.apply()), ['reread-gone:n5542']);

  // 沒滿 7 天的不列
  const early = await probeDay(copy(dir), { today: '2026-12-22' });
  assert.deepEqual(early.probe.brands.starbucks.reread, []);
});

test('P48 清理：過期 14 天以上的紀錄移除、保留超過 holdMaxDays（7）天補不齊的移除並記成不收錄、人工保留不動', async () => {
  const ended = rec('starbucks-20261101-n5001', 'n5001', { validFrom: '2026-11-01', validUntil: '2026-12-09', firstSeenAt: '2026-11-01', source: { verifiedAt: '2026-12-01' } });
  const withdrawn = rec('starbucks-20261101-n5002', 'n5002', { validUntil: '2027-01-31', withdrawnAt: '2026-12-08', firstSeenAt: '2026-11-01', source: { verifiedAt: '2026-12-01' } });
  const recent = rec('starbucks-20261101-n5003', 'n5003', { validFrom: '2026-11-01', validUntil: '2026-12-10', firstSeenAt: '2026-11-01', source: { verifiedAt: '2026-12-01' } });
  const heldOld = rec('starbucks-20261216-n5004', 'n5004', { validFrom: null, validUntil: null, firstSeenAt: '2026-12-16', hold: { reason: 'image-unclear', since: '2026-12-16', note: '數字看不清楚' }, source: { verifiedAt: '2026-12-16' } });
  const heldManual = rec('starbucks-20261101-n5005', 'n5005', { validFrom: null, validUntil: null, firstSeenAt: '2026-11-01', hold: { reason: 'manual', since: '2026-11-01', note: '站主保留' }, source: { verifiedAt: '2026-11-01' } });
  const heldManualOld = rec('starbucks-20261101-n5007', 'n5007', { validUntil: '2026-11-30', withdrawnAt: '2026-11-30', firstSeenAt: '2026-11-01', hold: { reason: 'manual', since: '2026-11-01', note: '站主保留' }, source: { verifiedAt: '2026-11-01' } });
  const heldNew = rec('starbucks-20261217-n5006', 'n5006', { validFrom: null, validUntil: null, firstSeenAt: '2026-12-17', hold: { reason: 'date-ambiguous', since: '2026-12-17', note: '兩個結束日' }, source: { verifiedAt: '2026-12-17' } });
  const att = (r) => ({ at: r.source.verifiedAt, kind: 'text', h: promoAttestHash(r), reads: 1 });
  const seenOf = (cls, last) => ({ fp: 'cccccccccccccccc', dh: null, first: '2026-11-01', last, cls });
  const state = { ...emptyPromoState(),
    brands: { starbucks: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-23', recent: '1', listed: 21 }) },
    seen: { starbucks: { n5001: seenOf('promo', '2026-12-09'), n5004: seenOf('hold', '2026-12-23'), n5005: seenOf('hold', '2026-12-23'), n4000: seenOf('skip', '2026-12-01'), n4001: seenOf('skip', '2026-12-12') } },
    attest: { [ended.id]: att(ended), [withdrawn.id]: att(withdrawn), [recent.id]: att(recent), 'starbucks-20260101-n1': { at: '2026-11-01', kind: 'text', h: 'dddddddddddddddd', reads: 1 } } };
  state.seen.starbucks.n4000.why = '舊公告'; state.seen.starbucks.n4001.why = '舊公告';
  const dir = makeRoot({ state, docs: { starbucks: [ended, withdrawn, recent, heldOld, heldManual, heldManualOld, heldNew] } });
  const d = await probeDay(dir);
  assert.deepEqual(d.probe.brands.starbucks.held.sort(), ['n5004', 'n5006'], '人工保留的不列');
  assert.deepEqual(d.probe.brands.starbucks.diff.gone, ['n5004', 'n5006'], '保留中的紀錄也算有對應紀錄；人工保留的不列');
  const r = d.apply();
  assert.deepEqual(codes(r), []);
  assert.deepEqual(docOf(dir, 'starbucks').map((x) => x.id), [recent.id, heldManual.id, heldManualOld.id, heldNew.id]);
  const st = stateOf(dir);
  assert.equal(st.run.pruned, 3);
  assert.deepEqual(Object.keys(st.attest), [recent.id], '對應紀錄已不存在的核對憑據一起移除');
  assert.deepEqual([st.seen.starbucks.n5004.cls, st.seen.starbucks.n5004.why], ['skip', WHY_GAVE_UP]);
  assert.equal(st.seen.starbucks.n5005.cls, 'hold');
  assert.deepEqual([st.seen.starbucks.n5001, st.seen.starbucks.n4000], [undefined, undefined], '很久沒在清單上看到、也沒有紀錄引用的 seen 移除');
  assert.ok(st.seen.starbucks.n4001, '還沒滿 14 天的留著');
  // 重跑：移除數不會變成 6
  d.apply();
  assert.equal(stateOf(dir).run.pruned, 3);
  assert.equal(docOf(dir, 'starbucks').length, 4);
});

test('清理：保留逾期、但今天重讀讀準而解除保留的紀錄（id 沒變）照常上架；還在保留的照樣移除，改 hold.since 也沒有用', async () => {
  const id = 'starbucks-20261202-n5542';
  const held = rec(id, 'n5542', { firstSeenAt: '2026-12-16', hold: { reason: 'image-unclear', since: '2026-12-16', note: '數字看不清楚' }, source: { verifiedAt: '2026-12-16' } });
  const freed = { ...held, hold: null, source: { ...held.source, verifiedAt: TODAY } };
  const run = async (now) => {
    const dir = makeRoot({ docs: { starbucks: [held] } });
    const d = await probeDay(dir, { only: ['starbucks'] });
    assert.deepEqual(d.probe.brands.starbucks.held, ['n5542'], '第 8 天仍然列進重讀');
    await d.fetch('starbucks', ['n5542']);
    setDoc(dir, 'starbucks', [now]);
    const once = () => { const problems = codes(d.apply()); const st = stateOf(dir); return [problems, docOf(dir, 'starbucks').map((r) => [r.id, r.hold]), st.seen.starbucks.n5542?.cls ?? null, st.run.pruned]; };
    const first = once();
    assert.deepEqual(once(), first, '重跑結果相同');
    return first;
  };
  assert.deepEqual(await run(freed), [[], [[id, null]], 'promo', 0]);
  const [problems, left, , pruned] = await run(held);
  assert.deepEqual([problems, left, pruned], [[], [], 1]);
  assert.deepEqual((await run({ ...held, hold: { ...held.hold, since: TODAY } })).slice(1, 2), [[]], '逾期那天才把 since 改成今天，仍然以快照為準移除');
});

test('P48 清單日期已過期的新項目：列在 expired、記成不收錄、不進 todo；沒有年份也沒有公告日的進 todo', async () => {
  // 星巴克樣本：帶年份的過期日期、沒有年份的日期（清單沒有公告日，推不出年份）
  const [t1, t3] = nine([[9201, '上個月的活動', '2026/11/01-11/30'], [9202, '沒寫年份的活動', '11/25-11/30'], [9203, '後天結束的活動', '2026/12/1-12/26']]);
  const dir = makeRoot();
  const d = await probeDay(dir, { extra: { [SB_LIST]: sbList(t1, t3) } });
  const b = d.probe.brands.starbucks;
  assert.deepEqual(b.diff.expired, ['n9201']);
  assert.ok(b.diff.new.includes('n9202') && b.todo.includes('n9202') && !b.todo.includes('n9201'));
  assert.equal(b.todo[0], 'n9203', '三天內開始或結束的排前面');
  assert.equal(d.a.calls.length, 2, '過期的項目不發請求');
  d.apply();
  const st = stateOf(dir);
  assert.deepEqual([st.seen.starbucks.n9201.cls, st.seen.starbucks.n9201.why], ['skip', WHY_EXPIRED]);
  assert.equal(st.seen.starbucks.n9202, undefined);
  assert.equal(st.brands.starbucks.backlog, 11);
  // 康是美樣本：標題開頭的月日沒有年份，但清單有公告日 2026-11-20 → 推得出是 2026/11/25-11/30，已經結束
  const li = (n, date, title) => `<li class="list--1"><span>${date}</span><p >${title}</p><a href="news_detail.aspx?id=${n}">more</a></li>`;
  const rows = [li(9301, '2026-11-20', '11/25-11/30 指定商品第二件六折'), li(9302, '2026-12-20', '12/25-12/27 會員日'), ...Array.from({ length: 20 }, (_, i) => li(9400 + i, '2026-12-01', `門市公告樣本 ${i}`))];
  const d2 = await probeDay(makeRoot(), { only: ['cosmed'], extra: { 'https://www.cosmed.com.tw/news.aspx?c=1': html(`<ul>${rows.join('\n')}</ul>`) } });
  const c = d2.probe.brands.cosmed;
  assert.deepEqual([c.status, c.diff.expired], ['ok', ['id9301']]);
  assert.equal(c.todo[0], 'id9302');
  assert.equal(c.todo.length, CFG.limits.newItemsPerBrand);
  // 全部品牌合計的上限
  const total = Object.values(all.probe.brands).reduce((n, x) => n + x.todo.length, 0);
  assert.equal(total, CFG.limits.newItemsPerRun);
  assert.ok(Object.values(all.probe.brands).every((x) => x.todo.length <= CFG.limits.newItemsPerBrand));
});

test('P48 returned：已下架的 key 重新出現在清單上；notices 只列要留意的公告', async () => {
  const back = rec('starbucks-20261202-n5520', 'n5520', { withdrawnAt: '2026-12-22', firstSeenAt: '2026-12-02', source: { verifiedAt: '2026-12-22' } });
  const over = rec('starbucks-20261101-n5404', 'n5404', { validFrom: '2026-11-01', validUntil: '2026-12-20', withdrawnAt: '2026-12-15', firstSeenAt: '2026-11-01', source: { verifiedAt: '2026-12-15' } });
  const list = raw('starbucks/allevent.html').replace(/(<div id="tabs-5"[\s\S]*?<ul[^>]*>)/, '$1<li><a href="allevent/show.jspx?n=7001"><h3>好友分享活動提前結束公告（樣本）</h3></a></li><li><a href="allevent/show.jspx?n=7002"><h3>一般公告（樣本）</h3></a></li>');
  const dir = makeRoot({ docs: { starbucks: [back, over] } });
  const d = await probeDay(dir, { extra: { [SB_LIST]: html(list) } });
  const b = d.probe.brands.starbucks;
  assert.deepEqual(b.diff.returned, ['n5520'], '已經過了最後適用日的下架紀錄不算');
  assert.deepEqual(b.diff.gone, []);
  assert.deepEqual(b.notices, [{ title: '好友分享活動提前結束公告（樣本）', url: sbUrl(7001) }]);
  assert.ok(NOTICE_WORDS.includes('提前結束') && NOTICE_WORDS.includes('延長'));
});

test('P48 --review 把品牌的 review 設成 true，之後不帶參數仍然是 true；程式不動 paused', async () => {
  const state = { ...emptyPromoState(), paused: true, brands: { mos: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-23', recent: '1', listed: 10, paused: true }) } };
  const dir = makeRoot({ state });
  const d = await probeDay(dir);
  d.apply('mos');
  let st = stateOf(dir);
  assert.deepEqual([st.brands.mos.review, st.brands.mos.paused, st.paused, st.brands.mos.reconciledAt], [true, true, true, '2026-12-23']);
  assert.equal(st.brands.starbucks.review, false);
  const d2 = await probeDay(dir, { today: '2026-12-25', only: ['mos'] });
  d2.apply();
  st = stateOf(dir);
  assert.deepEqual([st.brands.mos.review, st.brands.mos.paused, st.paused, st.brands.mos.checkedAt], [true, true, true, '2026-12-25']);
  assert.throws(() => d2.apply('no-such-brand'), /--review/);
});

test('解開之後超過上限的內容：途中就停、不讀進記憶體，回報太大；切圖與讀 PDF 的工具到時間就強制結束', async () => {
  const dir = tmp('luopan-promo-bin-');
  // 假的 curl：把 -o 指到的檔案一直寫大（壓縮炸彈解開後的樣子）；第一個參數是 small 的網址只寫一點點
  const fake = (body) => writeFileSync(join(dir, 'curl'), `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; [ "$1" = "--output" ] && out="$2"; shift; done\n${body}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  const go = (maxBytes) => curlExec({ url: 'https://www.starbucks.com.tw/x', userAgent: 't', cookieFile: join(dir, 'ck'), maxBytes, tmpDir: dir });
  try {
    process.env.PATH = `${dir}:${path}`;
    fake('exec cat /dev/zero > "$out"');
    const t = Date.now();
    const endless = await go(1024 * 1024);
    assert.deepEqual([endless.exit, endless.body.length], [63, 0]);
    assert.ok(Date.now() - t < 10000);
    fake('head -c 3000000 /dev/zero > "$out"; echo "0 200"');
    const quick = await go(1024 * 1024);
    assert.deepEqual([quick.exit, quick.body.length], [63, 0], '在兩次檢查之間就寫完的也一樣');
    fake('head -c 1000 /dev/zero > "$out"; echo "0 200"');
    const fine = await go(1024 * 1024);
    assert.deepEqual([fine.exit, fine.status, fine.body.length], [0, 200, 1000]);
  } finally { process.env.PATH = path; }
  await assert.rejects(run('sleep', ['30'], { timeout: 200 }), (e) => e.killed === true && e.signal === 'SIGKILL');
  assert.match(readFileSync(join(root, 'scripts/promo-probe.mjs'), 'utf8'), /timeout: TOOL_TIMEOUT_MS, killSignal: 'SIGKILL'/);
});

test('--review 可以給好幾個品牌，連續執行也都記得；指令列接受逗號與重複的寫法', async () => {
  const dir = makeRoot();
  const d = await probeDay(dir, { only: ['starbucks', 'mos'] });
  const on = () => Object.entries(stateOf(dir).brands).filter(([, b]) => b.review).map(([id]) => id).sort();
  d.apply('mos');
  assert.deepEqual(on(), ['mos']);
  d.apply('starbucks');
  assert.deepEqual(on(), ['mos', 'starbucks'], '第二個品牌不會蓋掉第一個');
  d.apply();
  assert.deepEqual(on(), ['mos', 'starbucks'], '之後不帶參數再跑也還在');
  const cli = (out, ...args) => spawnSync(process.execPath, [join(root, 'scripts/promo-probe.mjs'), `--root=${dir}`, '--apply', `--out=${out}`, ...args], { env: { ...process.env, BUILD_DATE: TODAY, PROMO_CONFIG: '', PROMO_STATE: '' }, encoding: 'utf8' });
  for (const args of [['--review=mos,starbucks'], ['--review=mos', '--review=starbucks']]) {
    rmSync(join(d.out, 'review.json'));
    const r = cli(d.out, ...args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /整個收起來等人確認的品牌：/);
    assert.deepEqual(on(), ['mos', 'starbucks'], args.join(' '));
  }
  for (const bad of ['--review', '--review=', '--review=mos,Bad!']) assert.equal(cli(d.out, bad).status, 1, bad);
  // 別的日子留下的不算
  writeFileSync(join(d.out, 'review.json'), JSON.stringify({ today: '2026-12-01', brands: ['mos'] }));
  d.apply();
  assert.deepEqual(on(), []);
});

test('大量消失的多日演練：被護欄擋下後收起來等人確認，站主清掉 review 不會讓消失的活動重新上架，隔天正式下架；清單讀錯的會自己恢復', async () => {
  const dir = makeRoot();
  const keys = ['n5542', 'n9001', 'n9002', 'n9003']; // 後三個不在（測試用的）官方清單上
  const live = keys.map((k) => { const r = rec(`starbucks-20261202-${k}`, k, {}); r.firstSeenAt = '2026-12-23'; r.source.verifiedAt = '2026-12-23'; return r; });
  const gone = live.slice(1).map((r) => r.id);
  setDoc(dir, 'starbucks', live);
  const attest = Object.fromEntries(live.map((r) => [r.id, { at: '2026-12-23', kind: 'text', h: promoAttestHash(r), reads: 1 }]));
  const seen = { starbucks: Object.fromEntries(keys.map((k) => [k, { fp: '0123456789abcdef', dh: null, first: '2026-12-23', last: '2026-12-23', cls: 'promo' }])) };
  writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify({ ...emptyPromoState(), attest, seen, brands: { starbucks: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-23', recent: '1', listed: 10 }) } }));
  const guard = (before) => guardCheck({ config: CFG, base: before, head: world(), committed: ['data/promo-state.json'], uncommitted: [], today: stateOf(dir).run.date }).violations.map((v) => v.rule);
  const world = () => ({ state: structuredClone(stateOf(dir)), files: { starbucks: structuredClone(docOf(dir, 'starbucks')) } });
  const day = async (today, { withdraw = false, review = null, extra = {} } = {}) => {
    const before = world();
    const d = await probeDay(dir, { today, extra });
    if (d.probe.brands.starbucks.diff.changed.includes('n5542')) {
      await d.fetch('starbucks', ['n5542']);
      setDoc(dir, 'starbucks', docOf(dir, 'starbucks').map((r) => (r.sourceKey === 'n5542' ? { ...r, source: { ...r.source, verifiedAt: today } } : r)));
    }
    if (withdraw) setDoc(dir, 'starbucks', docOf(dir, 'starbucks').map((r) => (gone.includes(r.id) && !r.withdrawnAt ? { ...r, withdrawnAt: today } : r)));
    const r = d.apply(review);
    return { d, r, before, rules: guard(before) };
  };
  // 第一天：照 gone 下架 → G2 擋下；還原品牌檔、改用 --review → 通過
  const first = await day(TODAY, { withdraw: true });
  assert.deepEqual(first.d.probe.brands.starbucks.diff.gone.sort(), ['n9001', 'n9002', 'n9003']);
  assert.deepEqual(first.rules, ['G2']);
  setDoc(dir, 'starbucks', docOf(dir, 'starbucks').map((r) => ({ ...r, withdrawnAt: null })));
  first.d.apply('starbucks');
  assert.deepEqual(guard(first.before), []);
  assert.deepEqual([stateOf(dir).brands.starbucks.review, stateOf(dir).brands.starbucks.vanished, stateOf(dir).brands.starbucks.reconciledAt], [true, gone, TODAY]);
  assert.deepEqual(validatePromoState(stateOf(dir)), []);
  // 站主把 review 改回 false：那三筆在合併時就不輸出（tests/promo-data.test.mjs），隔天正式下架不再被擋，之後也不再循環
  const parked = world();
  const clear = () => { const s = stateOf(dir); s.brands.starbucks.review = false; writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify(s)); };
  clear();
  const second = await day('2026-12-25', { withdraw: true });
  assert.deepEqual(second.rules, []);
  assert.deepEqual([stateOf(dir).brands.starbucks.review, stateOf(dir).brands.starbucks.vanished], [false, undefined]);
  const third = await day('2026-12-26');
  assert.deepEqual([third.d.probe.brands.starbucks.diff.gone, third.rules], [[], []]);
  // 另一種結局：清單其實讀錯了，隔天又看得到 → 程式自己把它從 vanished 拿掉，恢復上架
  setDoc(dir, 'starbucks', parked.files.starbucks);
  writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify(parked.state));
  clear();
  const list = raw('starbucks/allevent.html').replace(/(<div id="tabs-1"[\s\S]*?<ul[^>]*>)/, `$1${['9001', '9002', '9003'].map((n) => `<li><a href="allevent/show.jspx?n=${n}"><h3>測試活動 ${n}</h3><p>2026/12/2-2026/12/28</p></a></li>`).join('')}`);
  const back = await day('2026-12-25', { extra: { [SB_LIST]: html(list) } });
  assert.deepEqual([back.d.probe.brands.starbucks.diff.gone, back.rules, stateOf(dir).brands.starbucks.vanished], [[], [], undefined]);
});

test('同一則公告只剩一部分的多日演練：公告還在清單上，被拿掉的那幾筆在站主清掉 review 之後不會重新上架，隔天正式下架；讀錯的要重讀過才恢復', async () => {
  const dir = makeRoot();
  const tails = ['a', 'b', 'c', 'd'];
  const live = tails.map((t) => { const r = rec(`starbucks-20261202-n5542-${t}`, 'n5542', {}); r.firstSeenAt = '2026-12-23'; r.source.verifiedAt = '2026-12-23'; return r; });
  const cut = live.slice(1).map((r) => r.id);
  const ids = () => docOf(dir, 'starbucks').filter((r) => !r.withdrawnAt).map((r) => r.id);
  setDoc(dir, 'starbucks', live);
  // 主線的指紋和今天的清單不同：這一則是 changed，不是 gone
  writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify({ ...emptyPromoState(),
    attest: Object.fromEntries(live.map((r) => [r.id, { at: '2026-12-23', kind: 'text', h: promoAttestHash(r), reads: 1 }])),
    seen: { starbucks: { n5542: { fp: '0123456789abcdef', dh: null, first: '2026-12-23', last: '2026-12-23', cls: 'promo' } } },
    brands: { starbucks: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-23', recent: '1', listed: 10 }) } }));
  const world = () => ({ state: structuredClone(stateOf(dir)), files: { starbucks: structuredClone(docOf(dir, 'starbucks')) } });
  const guard = (before) => guardCheck({ config: CFG, base: before, head: world(), committed: ['data/promo-state.json'], uncommitted: [], today: stateOf(dir).run.date }).violations.map((v) => v.rule);
  const brand = () => stateOf(dir).brands.starbucks;
  const clear = () => { const s = stateOf(dir); s.brands.starbucks.review = false; writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify(s)); };
  // keep：今天重讀後還在的那幾筆；其他的設下架
  const day = async (today, keep) => {
    const before = world();
    const d = await probeDay(dir, { today });
    assert.deepEqual([d.probe.brands.starbucks.diff.changed, d.probe.brands.starbucks.diff.gone], [['n5542'], []]);
    await d.fetch('starbucks', ['n5542']);
    setDoc(dir, 'starbucks', docOf(dir, 'starbucks').map((r) => (keep.includes(r.id) ? { ...r, source: { ...r.source, verifiedAt: today } } : { ...r, withdrawnAt: today })));
    assert.deepEqual(codes(d.apply()), []);
    return { d, before, rules: guard(before) };
  };
  const first = await day(TODAY, [live[0].id]);
  assert.deepEqual(first.rules, ['G2']);
  setDoc(dir, 'starbucks', first.before.files.starbucks);
  // 還原後先不帶參數跑一次、再加 --review、之後又漏寫：結果都一樣
  first.d.apply();
  for (const review of ['starbucks', null]) {
    first.d.apply(review);
    assert.deepEqual([brand().review, brand().vanished, brand().partial], [true, cut, cut]);
  }
  assert.deepEqual([guard(first.before), validatePromoState(stateOf(dir))], [[], []]);
  const parked = world();
  // 站主還沒確認：隔天一樣被擋、一樣記著
  const wait = await day('2026-12-25', [live[0].id]);
  assert.deepEqual(wait.rules, ['G2']);
  setDoc(dir, 'starbucks', wait.before.files.starbucks);
  wait.d.apply('starbucks');
  assert.deepEqual([guard(wait.before), brand().vanished, brand().partial], [[], cut, cut]);
  // 站主清掉 review：隔天正式下架，不再被擋
  clear();
  assert.deepEqual((await day('2026-12-26', [live[0].id])).rules, []);
  assert.deepEqual([ids(), brand().review, brand().vanished, brand().partial, brand().reconciledAt], [[live[0].id], false, undefined, undefined, '2026-12-26']);
  // 另一種結局：第一天讀錯了，b 其實還在 → 重讀過的恢復，其他照樣下架
  const restart = () => { setDoc(dir, 'starbucks', parked.files.starbucks); writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify(parked.state)); clear(); };
  restart();
  assert.deepEqual((await day('2026-12-25', [live[0].id, live[1].id])).rules, []);
  assert.deepEqual([ids(), brand().vanished], [[live[0].id, live[1].id], undefined]);
  // 清單上看得到那則公告、但今天沒有處理：那幾筆仍然不恢復
  restart();
  const idle = world();
  (await probeDay(dir, { today: '2026-12-25' })).apply();
  assert.deepEqual([guard(idle), brand().vanished, brand().partial], [[], cut, cut]);
});

test('改了已上架紀錄看得到的內容卻沒有今天重讀過：--apply 列為問題', async () => {
  const dir = makeRoot();
  const id = 'starbucks-20261202-n5542';
  const r = rec(id, 'n5542', { source: { quote: '樣本套餐' } });
  r.firstSeenAt = '2026-12-23'; r.source.verifiedAt = '2026-12-23'; r.conditions = ['每人限購一組', '外送不適用'];
  setDoc(dir, 'starbucks', [r]);
  writeFileSync(join(dir, 'data/promo-state.json'), JSON.stringify({ ...emptyPromoState(), attest: { [id]: { at: '2026-12-23', kind: 'text', h: promoAttestHash(r), reads: 1 } } }));
  const d = await probeDay(dir);
  assert.deepEqual(codes(d.apply()), []);
  for (const edit of [(p) => { p.conditions = ['每人限購一組']; }, (p) => { p.storeScope = { type: 'excludes', note: '只有離島門市不適用', listUrl: null }; }, (p) => { p.payLimit = '限另一張卡'; }]) {
    const p = structuredClone(r); edit(p);
    setDoc(dir, 'starbucks', [p]);
    assert.deepEqual(codes(d.apply()), [`changed-unverified:${id}`]);
  }
  // 今天取回並重讀過就通過，憑據換成新的雜湊
  await d.fetch('starbucks', ['n5542']);
  const p = structuredClone(r); p.conditions = ['每人限購一組']; p.source.verifiedAt = TODAY;
  setDoc(dir, 'starbucks', [p]);
  assert.deepEqual(codes(d.apply()), []);
  assert.deepEqual(stateOf(dir).attest[id], { at: TODAY, kind: 'text', h: promoAttestHash(p), reads: 1 });
});

test('上架總數快到上限：--out 只給剩下的名額；超過時 --apply 列出各品牌筆數與今天新寫的紀錄', async () => {
  const cfg = structuredClone(CFG);
  cfg.limits.totalPublished = 5;
  const dir = makeRoot();
  writeFileSync(join(dir, 'promos.config.json'), JSON.stringify(cfg));
  const mk = (k, day) => { const r = rec(`mos-20261202-${k}`, k, {}); r.firstSeenAt = day; r.source.verifiedAt = day; return r; };
  setDoc(dir, 'mos', ['id1', 'id2', 'id3', 'id4'].map((k) => mk(k, '2026-12-23')));
  const d = await probeDay(dir);
  assert.deepEqual([d.probe.limits.newItemsPerRun, d.probe.limits.room, d.probe.brands.starbucks.todo.length], [1, 1, 1]);
  await d.fetch('starbucks', ['n5542']);
  setDoc(dir, 'starbucks', [rec('starbucks-20261202-n5542', 'n5542', {})]);
  assert.ok(!codes(d.apply()).some((c) => c.startsWith('total-cap')), '剛好 5 筆');
  setDoc(dir, 'starbucks', [rec('starbucks-20261202-n5542', 'n5542', {}), rec('starbucks-20261202-n5542-b', 'n5542', {})]);
  const over = d.apply().problems.find((p) => p.code === 'total-cap');
  assert.match(over.text, /上架紀錄共 6 筆，超過上限 5 筆.*starbucks 2 筆、mos 4 筆.*今天新寫的公告，同一則的幾筆要一起刪掉[^：]*：starbucks n5542（多 2 筆：starbucks-20261202-n5542、starbucks-20261202-n5542-b）/);
  assert.ok(!over.text.includes('還原成主線的樣子'));
  // 照做整則刪掉：那則留在待辦，隔天還是新的
  setDoc(dir, 'starbucks', []);
  assert.ok(!codes(d.apply()).some((c) => c.startsWith('total-cap')));
  assert.ok((await probeDay(dir, { today: '2026-12-25' })).probe.brands.starbucks.diff.new.includes('n5542'));
});

test('total-cap：先前下架、今天重新上架的紀錄不叫人刪掉，寫明還原成主線的樣子', async () => {
  const cfg = structuredClone(CFG);
  cfg.limits.totalPublished = 1;
  const dir = makeRoot();
  writeFileSync(join(dir, 'promos.config.json'), JSON.stringify(cfg));
  const old = rec('starbucks-20261202-n5542', 'n5542', {});
  Object.assign(old, { firstSeenAt: '2026-12-22', withdrawnAt: '2026-12-23' });
  old.source.verifiedAt = '2026-12-22';
  const other = rec('mos-20261202-id1', 'id1', {});
  other.firstSeenAt = '2026-12-23'; other.source.verifiedAt = '2026-12-23';
  setDoc(dir, 'starbucks', [old]);
  setDoc(dir, 'mos', [other]);
  const d = await probeDay(dir);
  await d.fetch('starbucks', ['n5542']);
  setDoc(dir, 'starbucks', [{ ...old, withdrawnAt: null, source: { ...old.source, verifiedAt: TODAY } }]);
  const text = d.apply().problems.find((p) => p.code === 'total-cap').text;
  assert.match(text, /不可以刪掉原本的紀錄，把那則的紀錄全部還原成主線的樣子[^：]*：starbucks n5542（多 1 筆：starbucks-20261202-n5542）/);
  assert.ok(!text.includes('今天新寫的公告'));
  setDoc(dir, 'starbucks', [old]);
  assert.ok(!codes(d.apply()).some((c) => c.startsWith('total-cap')));
});

test('P48 --today：全部對照成功而且沒有待辦 → 今天已完成；否則 → 需要執行與品牌清單', () => {
  const autos = CFG.brands.filter((b) => b.tier === 'auto').map((b) => b.channel);
  const done = { ...emptyPromoState(), run: { date: TODAY, runs: 1, requests: 30, images: 0, minutes: 3, brandsOk: 6, brandsFailed: 0, backlog: 0, pruned: 0 },
    brands: Object.fromEntries(autos.map((id) => [id, brandState({ checkedAt: TODAY, reconciledAt: TODAY, recent: '1', listed: 10 })])) };
  const cli = (dir, today = TODAY) => spawnSync(process.execPath, [join(root, 'scripts/promo-probe.mjs'), '--today', `--root=${dir}`], { env: { ...process.env, BUILD_DATE: today, PROMO_CONFIG: '', PROMO_STATE: '' }, encoding: 'utf8' });
  const ok = makeRoot({ state: done });
  assert.deepEqual(todayStatus({ root: ok, env: envOf() }), { today: TODAY, done: true, brands: [] });
  const out = cli(ok);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /今天的台灣日期：2026-12-24\n今天已完成/);
  // 有一個品牌沒成功
  const one = structuredClone(done); one.brands.louisa.reconciledAt = '2026-12-23';
  const r1 = cli(makeRoot({ state: one }));
  assert.match(r1.stdout, /需要執行\n品牌：louisa\n/);
  // 有待辦
  const two = structuredClone(done); two.brands.cosmed.backlog = 3;
  assert.deepEqual(todayStatus({ root: makeRoot({ state: two }), env: envOf() }).brands, ['cosmed']);
  // 隔天、或還沒有狀態檔：全部品牌
  assert.deepEqual(todayStatus({ root: ok, env: envOf('2026-12-25') }), { today: '2026-12-25', done: false, brands: autos });
  assert.deepEqual(todayStatus({ root: makeRoot(), env: envOf() }).brands, autos);
  // 看不懂的參數
  assert.equal(spawnSync(process.execPath, [join(root, 'scripts/promo-probe.mjs'), '--tody'], { encoding: 'utf8' }).status, 1);
});

// =====================================================================================
// P51 流程一致
// =====================================================================================

test('P51 data-pr.yml 的 check 每一個指令步驟都在 promos:precheck 裡（護欄的 --base 除外）；checkout 深度 2、不留權杖', () => {
  const pr = readFileSync(join(root, '.github/workflows/data-pr.yml'), 'utf8');
  const [checkJob, mergeJob] = pr.split(/\n  merge:\n/);
  const check = checkJob.split(/\n  check:\n/)[1];
  assert.match(check, /uses: actions\/checkout@v4\n\s+with:\n(?:\s+#.*\n)*\s+fetch-depth: 2\n\s+persist-credentials: false\n/);
  const steps = [...check.matchAll(/^\s+- run: (.+)$/gm)].map((m) => m[1].trim());
  const norm = (s) => s.replace(/--base=\S+/, '--base=');
  const commands = steps.flatMap((s) => s.split(' && ')).map(norm);
  assert.deepEqual(commands, [
    'PROMOS_STRICT=1 node scripts/validate-research.mjs data/catalog/*.json',
    'node scripts/merge-research.mjs',
    'PROMOS_STRICT=1 node scripts/validate-site-data.mjs',
    'node scripts/promo-guard.mjs --base=',
    'node scripts/promo-render-check.mjs',
    'node --test tests/*.test.mjs',
    'node build.mjs', 'node scripts/check-dist.mjs',
    'PROMOS_PREVIEW=1 OUT_DIR=dist-precheck node build.mjs', 'node scripts/check-dist.mjs dist-precheck',
  ]);
  assert.ok(steps.includes('node scripts/promo-guard.mjs --base=HEAD^1'), '護欄用 HEAD^1 當比較基準');
  // 護欄只在「含 data/ 以外檔案」的請求略過（那種請求不會自動合併）；判斷不出來時照樣跑
  assert.match(check, /- id: scope\n\s+name: .+\n\s+run: \|\n\s+if git diff --name-only HEAD\^1 HEAD \| grep -qv '\^data\/'; then\n\s+echo "data_only=false" >> "\$GITHUB_OUTPUT"\n/);
  assert.match(check, /- run: node scripts\/promo-guard\.mjs --base=HEAD\^1\n\s+if: steps\.scope\.outputs\.data_only != 'false'\n/);
  assert.equal([...check.matchAll(/^\s+if: /gm)].length, 1, '只有護欄這一步有條件，其他檢查每個請求都跑');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const precheck = pkg.scripts?.['promos:precheck'];
  assert.ok(precheck, 'package.json 要有 promos:precheck');
  const local = precheck.split(' && ').map(norm);
  for (const c of commands) assert.ok(local.includes(c), `promos:precheck 少了：${c}`);
  assert.deepEqual(local, commands, '兩邊是同一組指令、同樣的順序');
  // 既有的自動合併條件沒有變
  assert.match(mergeJob, /if echo "\$files" \| grep -qv '\^data\/'/);
  assert.match(mergeJob, /if echo "\$files" \| grep -q '\^data\/geo\/'/);
  assert.match(mergeJob, /vars\.AUTO_MERGE_DATA != 'off'/);
  assert.ok(!/promo/.test(mergeJob), '店家活動沒有另外的合併通道');
  assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /^dist-\*\/$/m);
});

test('P51 ci.yml 開與關各跑一輪；promos-daily.yml 的排程、權限與不依賴密鑰的重建', () => {
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /PROMOS_STRICT=1 node scripts\/validate-research\.mjs data\/catalog\/\*\.json/);
  assert.match(ci, /PROMOS_STRICT=1 node scripts\/validate-site-data\.mjs/);
  assert.match(ci, /PROMOS_PREVIEW=1 OUT_DIR=dist-preview node build\.mjs/);
  assert.match(ci, /node scripts\/check-dist\.mjs dist-preview/);
  // 第一輪照設定檔的現況，第二輪把總開關反過來、從合併開始重跑，所以開與關一定各一次
  const [first, second] = ci.split('node scripts/promo-switch.mjs --set=flip');
  assert.ok(second, '要有把總開關反過來的那一步');
  for (const [name, part] of [['第一輪', first], ['第二輪', second]]) {
    for (const c of ['node scripts/merge-research.mjs', 'PROMOS_STRICT=1 node scripts/validate-site-data.mjs', 'node --test tests/*.test.mjs', 'PROMOS_STRICT=1 node build.mjs', 'node scripts/check-dist.mjs', 'node scripts/promo-switch.mjs --verify'])
      assert.ok(part.includes(c), `${name}少了：${c}`);
  }

  const daily = readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8');
  assert.match(daily, /- cron: '12 16 \* \* \*'/);
  assert.match(daily, /- cron: '37 8 \* \* \*'/);
  assert.match(daily, /job: \{ description: 'health 或 rebuild', default: 'health' \}/);
  assert.match(daily, /\npermissions: \{ contents: read, issues: write, pull-requests: read \}\n/);
  const [rebuild, health] = daily.split(/\n  health:\n/);
  // 重建：有 Deploy Hook 就呼叫；沒有就提交日期戳記。沒有設定密鑰不會失敗
  assert.match(rebuild, /curl -fsS --proto =https --max-time 30 -X POST -o \/dev\/null "\$DEPLOY_HOOK_URL"/);
  assert.match(rebuild, /data\/rebuild-stamp\.json/);
  // 總開關關著的排程執行什麼都不做：判斷要在 Deploy Hook 與戳記之前
  const guard = rebuild.indexOf(`if [ "$EVENT" = "schedule" ] && [ "$(jq -r '.enabled' promos.config.json)" != "true" ]; then`);
  assert.ok(guard > 0 && guard < rebuild.indexOf('if [ -n "$DEPLOY_HOOK_URL" ]') && guard < rebuild.indexOf('git commit'));
  assert.match(rebuild, /TZ=Asia\/Taipei date \+%F/);
  assert.match(rebuild, /printf '\{"date":"%s"\}\\n' "\$today" > data\/rebuild-stamp\.json/);
  assert.match(rebuild, /git fetch origin main\n\s+git reset --hard origin\/main/, '寫戳記前先接上最新的 main');
  assert.match(rebuild, /今天（\$today）的戳記已經在 main 上，不再提交/);
  // 人手動執行：不看當天有沒有戳記，戳記多帶這次執行的編號（實際跑一遍的測試在下一個）
  assert.match(rebuild, /if \[ "\$EVENT" != "workflow_dispatch" \] && \[ -f data\/rebuild-stamp\.json \]/);
  assert.match(rebuild, /RUN: \$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(rebuild, /contents: write/);
  assert.ok(!/secrets\./.test(rebuild.replace('${{ secrets.DEPLOY_HOOK_URL }}', '')), '只用到這一個選用的密鑰');
  // 看門狗：只有讀取權限加議題；不留權杖；不讀品牌官網
  assert.ok(!/contents: write/.test(health));
  assert.match(health, /persist-credentials: false/);
  assert.match(health, /node scripts\/promo-health\.mjs --prs=/);
  assert.match(health, /--label promo-health/);
  assert.match(health, /--label promo-audit/);
  const hosts = CFG.brands.flatMap((b) => b.hosts || []);
  assert.ok(hosts.every((h) => !daily.includes(h)));
});

// 從流程檔取出「觸發重新部署」的腳本，對本機的假遠端實際跑
function rebuildRig({ enabled = true } = {}) {
  const wf = readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8');
  const step = wf.slice(wf.indexOf('- name: 觸發重新部署'), wf.indexOf('\n  # 看門狗。'));
  const script = step.slice(step.indexOf('run: |\n') + 7).replace(/^ {10}/gm, '');
  const dir = tmp('luopan-promo-rebuild-');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(k)) delete env[k];
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const remote = join(dir, 'remote.git'), work = join(dir, 'work');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'clone', '-q', remote, work);
  git(work, 'checkout', '-q', '-B', 'main');
  writeJson(join(work, 'promos.config.json'), { enabled });
  mkdirSync(join(work, 'data'), { recursive: true });
  writeFileSync(join(work, 'data/keep'), '');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'init');
  git(work, 'push', '-q', 'origin', 'HEAD:main');
  const count = () => Number(git(remote, 'rev-list', '--count', 'main'));
  const stamp = () => JSON.parse(git(remote, 'show', 'main:data/rebuild-stamp.json'));
  const go = (EVENT, RUN, AUTO = '') => { const r = spawnSync('bash', ['-e', '-c', script], { cwd: work, env: { ...env, EVENT, RUN, AUTO, DEPLOY_HOOK_URL: '' }, encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  const subject = () => git(remote, 'log', '-1', '--format=%s', 'main');
  return { go, count, stamp, subject };
}

test('P51 半夜重建實際跑一遍（本機的假遠端）：排程一天只提交一次；手動執行每次都有提交，之後的排程照樣不重複', () => {
  const { go, count, stamp } = rebuildRig();
  assert.match(go('schedule', '11-1'), /已推送/);
  assert.equal(count(), 2);
  assert.deepEqual(Object.keys(stamp()), ['date']);
  assert.match(go('schedule', '12-1'), /不再提交/);
  assert.equal(count(), 2, '排程當天第二次不提交');
  assert.match(go('workflow_dispatch', '13-1'), /已推送/);
  assert.equal(count(), 3, '手動執行一定有新的提交');
  assert.equal(stamp().run, '13-1');
  go('workflow_dispatch', '13-2');
  assert.equal(count(), 4, '同一次手動執行按重跑也有');
  assert.match(go('schedule', '14-1'), /不再提交/);
  assert.equal(count(), 4, '手動提交過的戳記，排程也認得');
});

test('派工代替排程（auto=yes）：觸發兩次只提交一次，之後遲到的排程也不再提交；戳記與提交訊息和排程那一種相同；人手動執行仍然每次都提交', () => {
  const { go, count, stamp, subject } = rebuildRig();
  assert.match(go('workflow_dispatch', '21-1', 'yes'), /已推送/);
  assert.equal(count(), 2);
  assert.deepEqual(Object.keys(stamp()), ['date'], '戳記是排程那一種，不帶執行編號');
  assert.equal(subject(), `半夜重建：日期戳記 ${stamp().date}`);
  assert.match(go('workflow_dispatch', '22-1', 'yes'), /不再提交/);
  assert.equal(count(), 2, '派工重複觸發不重複部署');
  assert.match(go('schedule', '23-1'), /不再提交/);
  assert.equal(count(), 2, 'GitHub 的排程晚到，不重複部署');
  // 人手動執行：不帶輸入（空字串）或留在預設的 no，都一定再部署一次
  go('workflow_dispatch', '24-1');
  assert.equal(count(), 3);
  go('workflow_dispatch', '25-1', 'no');
  assert.equal(count(), 4);
  assert.equal(stamp().run, '25-1');
  assert.equal(subject(), `手動重建：日期戳記 ${stamp().date}（執行 25-1）`);
  assert.match(go('workflow_dispatch', '26-1', 'yes'), /不再提交/);
  assert.equal(count(), 4, '人手動重建過，派工也認得');
});

test('總開關關著：派工代替排程（auto=yes）不提交，人手動執行照做', () => {
  const { go, count } = rebuildRig({ enabled: false });
  assert.match(go('workflow_dispatch', '31-1', 'yes'), /總開關關著/);
  assert.match(go('schedule', '32-1'), /總開關關著/);
  assert.equal(count(), 1);
  assert.match(go('workflow_dispatch', '33-1', 'no'), /已推送/);
  assert.equal(count(), 2);
});

test('派工的輸入：預設不是自動、接到重建的腳本；兩份文件的指令和流程檔的輸入一致', () => {
  const wf = readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8');
  assert.match(wf, /\n {6}auto: \{ [^\n]*type: choice, options: \['no', 'yes'\], default: 'no' \}\n/);
  assert.match(wf.slice(0, wf.indexOf('\n  health:\n')), /\n {10}AUTO: \$\{\{ github\.event\.inputs\.auto \}\}\n/);
  for (const doc of ['docs/AUTO_UPDATE.md', 'docs/PROMOS_RUNBOOK.md']) {
    const text = readFileSync(join(root, doc), 'utf8');
    for (const job of ['rebuild', 'health']) assert.ok(text.includes(`gh api -X POST repos/LcHtw95/shengqian-luopan/actions/workflows/promos-daily.yml/dispatches -f ref=main -f 'inputs[job]=${job}' -f 'inputs[auto]=yes'`), `${doc} 的 ${job} 指令`);
  }
});

test('遲到的排程看門狗：跨過台灣午夜才開始的略過，準時或當天晚到的照樣檢查；手動與派工不受限', () => {
  const wf = readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8');
  const health = wf.slice(wf.indexOf('\n  health:\n'));
  const steps = health.slice(health.indexOf('\n    steps:\n') + 12).split(/^ {6}- /m).slice(1);
  assert.match(steps[0], /^id: due\n/, '第一步就要判斷');
  const script = steps[0].slice(steps[0].indexOf('run: |\n') + 7).replace(/^ {10}/gm, '');
  const out = join(tmp('luopan-promo-late-'), 'out');
  const go = (EVENT, at) => {
    writeFileSync(out, '');
    const r = spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, TZ: 'UTC', EVENT, GITHUB_OUTPUT: out, HEALTH_NOW: String(Date.parse(`${at}+08:00`) / 1000) }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const got = readFileSync(out, 'utf8');
    const late = /^late=yes$/m.test(got);
    assert.equal(/前一天的排程遲到了/.test(r.stdout), late, '略過時要印說明，沒略過時不印');
    return [late, got.match(/^today=(.*)$/m)[1]];
  };
  // 準時、早幾秒、當天晚到（2026-12-25 實際是 23:57）
  for (const t of ['16:37:00', '16:36:55', '16:36:30', '18:00:00', '23:57:00', '23:59:59']) assert.deepEqual(go('schedule', `2026-12-25T${t}`), [false, '2026-12-25'], t);
  // 跨過午夜：午夜整、補零的時間（不能當成八進位）、更新之前與之後、門檻前一秒
  for (const t of ['00:00:00', '00:08:00', '08:09:00', '11:23:00', '15:07:00', '16:36:00', '16:36:29']) assert.deepEqual(go('schedule', `2026-12-26T${t}`), [true, '2026-12-26'], t);
  for (const t of ['00:00:00', '08:09:00', '16:37:00']) assert.equal(go('workflow_dispatch', `2026-12-26T${t}`)[0], false, `手動與派工 ${t}`);
  // 判斷要真的管到後面每一步；最後一步看 health 的輸出，health 略過時沒有輸出，自然不執行
  assert.ok(steps.length >= 8);
  for (const s of steps.slice(1, -1)) assert.match(s, /^ {8}if: steps\.due\.outputs\.late != 'yes'$/m, s.split('\n')[0]);
  assert.match(steps.at(-1), /^ {8}if: steps\.health\.outputs\.audit == 'yes'$/m);
  // 檢查的日期用開始時的那一天，跑到一半跨過午夜不會改查新的一天
  assert.match(steps.find((s) => s.startsWith('id: health\n')), /^ {10}BUILD_DATE: \$\{\{ steps\.due\.outputs\.today \}\}$/m);
});

test('P51 手冊與設定：流程文件存在、指示全文附在手冊裡、預設的用戶端名稱不帶網站名稱', () => {
  const runbook = readFileSync(join(root, 'docs/PROMOS_RUNBOOK.md'), 'utf8');
  for (const s of ['--today', '--out=', '--fetch=', '--apply', '--review=', '--only=', 'promos:precheck', 'classify.json', 'read-a.json', 'read-b.json', 'read-c.json', '## 附錄：給排程代理人的指示全文', '## 第 0 步', '## 第 6 步', '## 最後回報'])
    assert.ok(runbook.includes(s), `手冊要提到 ${s}`);
  for (const code of ['no-content', 'text-mismatch', 'read-missing', 'read-mismatch', 'confirm-mismatch', 'list-period', 'reread-gone', 'reread-changed', 'reread-unverified'])
    assert.ok(runbook.includes(`\`${code}\``), `手冊要說明問題代碼 ${code}`);
  for (let i = 1; i <= 10; i++) assert.match(runbook, new RegExp(`\\| H${i} \\|`));
  const auto = readFileSync(join(root, 'docs/AUTO_UPDATE.md'), 'utf8');
  assert.match(auto, /## 店家活動（每天）/);
  assert.match(auto, /data\/rebuild-stamp\.json/);
  for (const h of CFG.brands.flatMap((b) => b.hosts || [])) assert.ok(auto.includes(`\`${h}\``), `主機表要有 ${h}`);
  const cfg = JSON.parse(readFileSync(join(root, 'promos.config.json'), 'utf8'));
  assert.equal(cfg.userAgent, 'Mozilla/5.0 (compatible; promo-freshness-check/1.0)');
  assert.ok(auto.includes(cfg.userAgent) && runbook.includes(cfg.userAgent));
  // 請求層沒有用 Node 內建的 fetch，轉接器沒有自己連線
  const probeSrc = readFileSync(join(root, 'scripts/promo-probe.mjs'), 'utf8');
  assert.ok(!/\bfetch\(/.test(probeSrc.replace(/runFetch\(/g, '')) && /execFile\('curl'/.test(probeSrc));
  for (const id of ['starbucks', 'louisa', 'seven-eleven', 'mos', 'pxmart', 'cosmed', '_util']) {
    const src = readFileSync(join(root, 'scripts/promo-adapters', `${id}.mjs`), 'utf8');
    assert.ok(!/node:(http|https|net|child_process)|\bfetch\(/.test(src), `${id} 不自己連線`);
  }
});

// =====================================================================================
// 查核發現的回歸測試
// =====================================================================================

test('P47 網址解析落差：帶反斜線、空白、帳號密碼的網址不發請求；交給執行器的一律是正規化後的網址；curl 不展開 [] 與 {}', async () => {
  const HOST = 'www.starbucks.com.tw';
  const { rq, a } = requester('starbucks', { [sbUrl(1)]: reply(302, '', { location: `https://${HOST}\\@other.invalid/x` }) });
  // 判斷主機的解析器把反斜線當成斜線（主機是白名單主機），curl 卻會去連 @ 後面那個主機：這種字串一律不收
  const denied = [`https://${HOST}\\@other.invalid/x`, `https://${HOST}\\.other.invalid/x`, `https:\\\\${HOST}/x`, `https://:pw@${HOST}/x`, `https://user:pw@${HOST}/x`,
    ` https://${HOST}/x`, `https://${HOST}/a\tb`, `https://${HOST}/a b`, `https://${HOST}/a\nb`, `https://${HOST}/a\u0000b`];
  for (const url of denied) {
    assert.equal((await rq.request(url)).fail, 'host-denied', JSON.stringify(url));
    assert.equal(safeHref(url, [HOST]), null, JSON.stringify(url));
  }
  assert.equal(a.calls.length, 0, '一個請求都沒有發出去');
  assert.equal(rq.failure(), null);
  // 通過檢查的：執行器收到的是做判斷的那個解析器正規化後的字串，不是原始字串
  const res = await rq.request('https://WWW.STARBUCKS.COM.TW:443/stores/allevent.jspx');
  assert.deepEqual([res.status, res.finalUrl, a.calls.at(-1).url], [200, SB_LIST, SB_LIST]);
  // 轉址的 Location 帶反斜線：照解析器的解讀留在白名單主機上，送出去的字串裡沒有反斜線
  const hop = await rq.request(sbUrl(1));
  assert.equal(a.calls.at(-1).url, `https://${HOST}/@other.invalid/x`);
  assert.equal(hop.finalUrl, `https://${HOST}/@other.invalid/x`);
  for (const c of a.calls) {
    assert.ok(!/[\\\s]/.test(c.url) && new URL(c.url).hostname === HOST && new URL(c.url).href === c.url, c.url);
    assert.ok(!c.url.slice('https://'.length).split('/')[0].includes('@'), '主機那一段沒有 @');
  }
  assert.equal(safeHref(`https://${HOST}/x[1-3].jpg?q={a,b}`, new Set([HOST])), `https://${HOST}/x[1-3].jpg?q={a,b}`);
  assert.equal(safeHref(`https://${HOST}.other.invalid/x`, [HOST]), null);
  assert.equal(safeHref(null, [HOST]), null);
  const args = curlArgs({ url: SB_LIST, userAgent: CFG.userAgent, cookieFile: '/tmp/c', maxBytes: 1, headFile: '/tmp/h', bodyFile: '/tmp/b' });
  assert.ok(args.includes('--globoff'), '網址裡的 [] 與 {} 不讓 curl 展開成多個請求');
  assert.deepEqual(args.slice(-2), ['--', SB_LIST]);
});

test('P47 內嵌資料與紀錄裡的網址：全聯回報的是正規化後的網址；不合格的網址進不了 list.json，也不會被 --fetch 交給執行器', async () => {
  const EDM = 'https://www.pxmart.com.tw/campaign/life-will/edm';
  const evil = 'https://www.pxmart.com.tw\\@other.invalid/dm.pdf';
  const withFile = (url) => raw('pxmart/life-will-edm.html').replace(/(<script id="__NEXT_DATA__"[^>]*>)([\s\S]*?)(<\/script>)/, (m, open, json, close) => {
    const d = JSON.parse(json);
    d.props.pageProps.model.attributes.file = { data: { attributes: { url } } };
    return open + JSON.stringify(d) + close;
  });
  const normal = 'https://www.pxmart.com.tw/@other.invalid/dm.pdf';
  assert.deepEqual(pxmart.parseEdm(withFile(evil))[0].assets, [normal], '和其他轉接器一樣經過正規化，不把資料裡的原始字串原樣回報');
  assert.deepEqual(pxmart.detailAssets(withFile(evil), EDM), [normal]);
  assert.deepEqual(pxmart.parseEdm(withFile('https://other.invalid/dm.pdf'))[0].assets, []);
  assert.deepEqual(pxmart.parseEdm(withFile(''))[0].assets, [], '空字串不會變成檔期頁自己的網址');
  const safe = (calls) => { for (const c of calls) assert.ok(!/[\\\s]/.test(c.url) && !new URL(c.url).hostname.endsWith('.invalid') && new URL(c.url).href === c.url, c.url); };

  // 全聯：走過 --out 與 --fetch，執行器收到的每一個網址都合格
  const dir = makeRoot();
  const d = await probeDay(dir, { only: ['pxmart'], extra: { [EDM]: html(withFile(evil)) } });
  assert.equal(d.probe.brands.pxmart.status, 'ok');
  const edm = readJson(join(d.out, 'pxmart/list.json')).items.find((it) => it.section === 'edm');
  assert.deepEqual(edm.assets, [normal]);
  await d.fetch('pxmart', [edm.key]);
  safe(d.a.calls);

  // 就算轉接器把原始字串交出來（用注入的轉接器模擬）：圖檔網址不合格的不收；項目自己的網址不合格，整個品牌當成結構變了
  const rawAsset = async (bad) => ({ ...starbucks, list: async (request, ctx) => {
    const r = await starbucks.list(request, ctx);
    r.items[0] = { ...r.items[0], ...bad };
    return r;
  } });
  const out2 = tmp('luopan-promo-out-');
  const a2 = archive();
  const sbEvil = 'https://www.starbucks.com.tw\\@other.invalid/a.jpg';
  const p2 = await runProbe({ root: makeRoot(), env: envOf(), outDir: out2, only: ['starbucks'], deps: { ...depsOf(a2), loadAdapter: () => rawAsset({ assets: [sbEvil, 'https://www.starbucks.com.tw/a.jpg', 'https://www.starbucks.com.tw/a.jpg'] }) } });
  assert.equal(p2.brands.starbucks.status, 'ok');
  assert.deepEqual(readJson(join(out2, 'starbucks/list.json')).items[0].assets, ['https://www.starbucks.com.tw/a.jpg']);
  const p3 = await runProbe({ root: makeRoot(), env: envOf(), outDir: tmp('luopan-promo-out-'), only: ['starbucks'], deps: { ...depsOf(archive()), loadAdapter: () => rawAsset({ url: 'https://www.starbucks.com.tw\\@other.invalid/show.jspx?n=1' }) } });
  assert.deepEqual([p3.brands.starbucks.status, /白名單/.test(p3.brands.starbucks.note)], ['structure', true]);

  // 品牌檔裡代理寫的 source.url、source.image 帶反斜線：--fetch 不會把它交給執行器
  const dir4 = makeRoot();
  const d4 = await probeDay(dir4, { only: ['mos'], extra: MOS_EXTRA });
  setDoc(dir4, 'mos', [
    mosRec({ source: { image: 'https://www.mos.com.tw\\@other.invalid/a.jpg' } }),
    rec('mos-20261201-idx9', 'idx9', { source: { url: 'https://www.mos.com.tw\\@other.invalid/news/news.aspx?id=9', method: 'image', image: 'https://www.mos.com.tw\\@other.invalid/b.jpg' } }),
  ]);
  const before = d4.a.calls.length;
  const r4 = await d4.fetch('mos', ['id1091', 'idx9']);
  safe(d4.a.calls);
  assert.deepEqual(d4.a.calls.slice(before).map((c) => c.url), ['https://www.mos.com.tw/news/news.aspx?id=1091', POSTER]);
  assert.deepEqual([r4.items.mos.idx9.status, r4.items.mos.idx9.url], ['failed', null], '清單上沒有、紀錄的網址又不合格：不發請求');
  assert.ok(r4.items.mos.id1091.files.every((f) => !f.url.includes('other.invalid')));
});

test('P48 清單縮水：同一天補跑仍然是 shrunk、沒有 gone；持續到另一個日曆天才接受新的筆數；中間不正常的日子不動基準', async () => {
  const Y = '2026-12-23';
  const live = rec('starbucks-20261202-n5542', 'n5542', { firstSeenAt: '2026-12-20', source: { verifiedAt: '2026-12-20' } });
  const start = (over = {}) => makeRoot({ docs: { starbucks: [live] }, state: { ...emptyPromoState(), brands: { starbucks: brandState({ checkedAt: Y, reconciledAt: Y, recent: '1111', listed: 21, ...over }) } } });
  const extra = { [SB_LIST]: sbList(...nine()) }; // 9 項，而且有紀錄的 n5542 不在上面
  const brand = (dir) => stateOf(dir).brands.starbucks;
  const pick = (b) => [b.status, b.reconciledAt, b.failStreak, b.recent, b.listed];
  const dir = start();
  // 上午：21 → 9
  const am = await probeDay(dir, { extra });
  assert.deepEqual([am.probe.brands.starbucks.status, am.probe.brands.starbucks.diff.gone], ['shrunk', []]);
  am.apply();
  assert.deepEqual(pick(brand(dir)), ['shrunk', Y, 1, '11110', 21]);
  // 同一天補跑（新的暫存資料夾、新的快照，主線已經是上午合併後的狀態）：基準還是 21，照樣擋下
  const pm = await probeDay(dir, { extra });
  assert.deepEqual([pm.probe.brands.starbucks.status, pm.probe.brands.starbucks.diff.gone, pm.probe.brands.starbucks.diff.missing], ['shrunk', [], []]);
  pm.apply();
  assert.deepEqual(pick(brand(dir)), ['shrunk', Y, 1, '11110', 21], '同一天第二次不重複算：failStreak 還是 1、recent 還是同一格');
  assert.equal(docOf(dir, 'starbucks')[0].withdrawnAt, null);
  // 隔天還是 9 項：前一天已經因為這件事停過、看門狗報過，今天起以新的筆數為準，這時才產生 gone
  const next = '2026-12-25';
  const d2 = await probeDay(dir, { today: next, extra });
  assert.deepEqual([d2.probe.brands.starbucks.status, d2.probe.brands.starbucks.diff.gone], ['ok', ['n5542']]);
  assert.match(d2.probe.brands.starbucks.note, /從 21 項變成 9 項；2026-12-24 已經因為這件事停過一天/);
  setDoc(dir, 'starbucks', [{ ...live, withdrawnAt: next }]);
  d2.apply();
  assert.deepEqual(pick(brand(dir)), ['ok', next, 0, '111101', 9]);

  // 前一次記的不是 shrunk（例如縮水隔天官網回 503）：不放行，重新算一天
  const dir2 = start({ checkedAt: TODAY, status: 'http-5xx', failStreak: 2, recent: '111100' });
  const d3 = await probeDay(dir2, { today: next, extra });
  assert.deepEqual([d3.probe.brands.starbucks.status, d3.probe.brands.starbucks.diff.gone], ['shrunk', []]);
  d3.apply();
  assert.deepEqual(pick(brand(dir2)), ['shrunk', Y, 3, '1111000', 21]);

  // 解析出 0 項（structure）的日子也不把基準寫成 0：隔天少一半仍然擋得住
  const dir3 = start();
  const zero = await probeDay(dir3, { extra: { [SB_LIST]: sbList([], []) } });
  assert.deepEqual([zero.probe.brands.starbucks.status, zero.probe.brands.starbucks.listed], ['structure', 0]);
  zero.apply();
  assert.deepEqual(pick(brand(dir3)), ['structure', Y, 1, '11110', 21]);
  const d4 = await probeDay(dir3, { today: next, extra });
  assert.deepEqual([d4.probe.brands.starbucks.status, d4.probe.brands.starbucks.diff.gone], ['shrunk', []]);
});

test('P48 failStreak 與 recent 算的是天：同一天的補跑（新的快照）不重複加；今天任何一次對照成功，那一格就是 1', async () => {
  const Y = '2026-12-23';
  const LOUISA = 'https://www.louisacoffee.co/news';
  const down = { [LOUISA]: reply(503, 'busy') };
  const start = () => makeRoot({ state: { ...emptyPromoState(), brands: { louisa: brandState({ checkedAt: Y, reconciledAt: Y, recent: '1111111', listed: 5 }) } } });
  const brand = (dir) => stateOf(dir).brands.louisa;
  const pick = (b) => [b.status, b.reconciledAt, b.failStreak, b.recent];
  const day = async (dir, today, extra) => { const d = await probeDay(dir, { today, only: ['louisa'], extra }); d.apply(); return d; };

  // 上午與補跑都回 503：是「一天」失敗，不是兩次
  const dir = start();
  await day(dir, TODAY, down);
  assert.deepEqual(pick(brand(dir)), ['http-5xx', Y, 1, '1111110']);
  await day(dir, TODAY, down);
  assert.deepEqual(pick(brand(dir)), ['http-5xx', Y, 1, '1111110']);
  assert.equal(stateOf(dir).run.runs, 2);
  // 隔天再失敗才是連續 2 天
  await day(dir, '2026-12-25', down);
  assert.deepEqual(pick(brand(dir)), ['http-5xx', Y, 2, '1111100']);

  // 上午失敗、補跑成功：failStreak 歸零，今天那一格改寫成 1（不是 01 兩格）
  const dir2 = start();
  await day(dir2, TODAY, down);
  await day(dir2, TODAY, {});
  assert.deepEqual(pick(brand(dir2)), ['ok', TODAY, 0, '1111111']);
  // 連續七天都是「上午失敗、補跑成功」：recent 仍然全是 1，看門狗不會建議把它改成 off
  let date = TODAY;
  for (let i = 0; i < 7; i++) {
    date = new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    await day(dir2, date, down);
    assert.equal(brand(dir2).recent, '1111110');
    await day(dir2, date, {});
  }
  assert.deepEqual(pick(brand(dir2)), ['ok', date, 0, '1111111']);

  // 上午成功、補跑失敗：今天已經對照過，那一格仍是 1；狀態記最後一次，failStreak 是 1
  const dir3 = start();
  await day(dir3, TODAY, {});
  assert.deepEqual(pick(brand(dir3)), ['ok', TODAY, 0, '1111111']);
  await day(dir3, TODAY, down);
  assert.deepEqual(pick(brand(dir3)), ['http-5xx', TODAY, 1, '1111111']);
  assert.deepEqual(validatePromoState(stateOf(dir3)), []);
});

test('P46 摩斯：有項目找不到活動圖就當成結構變了，不默默拿掉（不產生 gone、基準不變）；少數幾項看不到圖時多讀內頁補上', async () => {
  const Y = '2026-12-23';
  const OV = 'https://www.mos.com.tw/news/news.aspx?id=1034';
  const items = all.lists.mos;
  assert.equal(items.length, 10);
  // 把指定內頁編號的橫幅改成延遲載入（<img data-src>）：總覽頁上就看不到那幾項的圖
  const lazy = (ids) => html(raw('mos/news-1034.html').replace(/<a\s+[^>]*href="[^"]*news\.aspx\?id=(\d+)"[^>]*>[\s\S]*?<\/a>/gi,
    (m, n) => (!ids || ids.includes(n) ? m.replace(/<img([^>]*?)\ssrc=/gi, '<img$1 data-src=') : m)));
  const inner = (key) => html(`<html><body><div class="wrap"><p><img src="/Upload/images/202612/${key}.jpg" alt=""></p></div><footer></footer></body></html>`);
  const start = () => makeRoot({
    docs: { mos: items.map((it) => rec(`mos-20261201-${it.key}`, it.key, { firstSeenAt: Y, source: { url: it.url, method: 'image', image: it.assets[0], verifiedAt: Y } })) },
    state: { ...emptyPromoState(), brands: { mos: brandState({ checkedAt: Y, reconciledAt: Y, recent: '1', listed: items.length }) },
      seen: { mos: Object.fromEntries(items.map((it) => [it.key, { fp: it.fp, dh: null, first: Y, last: Y, cls: 'promo' }])) } },
  });
  const mosCalls = (d) => d.a.calls.map((c) => c.url).filter((u) => u.includes('mos.com.tw'));

  // 整個總覽頁都改成延遲載入，每個內頁都正常、也有圖：原本會變成「6 項正常、4 項 gone」
  const dir = start();
  const all10 = await probeDay(dir, { only: ['mos'], extra: { [OV]: lazy(null), ...Object.fromEntries(items.map((it) => [it.url, inner(it.key)])) } });
  const b = all10.probe.brands.mos;
  assert.deepEqual([b.status, b.diff.gone, b.diff.changed, b.todo], ['structure', [], [], []]);
  assert.match(b.note, /總覽頁有 10 項看不到活動圖.*超過可以多讀內頁的上限 6 項/);
  assert.deepEqual(mosCalls(all10), ['https://www.mos.com.tw/robots.txt', 'https://www.mos.com.tw/index.aspx', OV], '已經知道超過上限，就不再多讀內頁');
  all10.apply();
  const after = stateOf(dir).brands.mos;
  assert.deepEqual([after.status, after.reconciledAt, after.listed, after.failStreak], ['structure', Y, 10, 1]);
  assert.ok(docOf(dir, 'mos').every((r) => r.withdrawnAt === null));

  // 只有兩項看不到圖：各多讀一次內頁補上，清單照常是 10 項
  const two = await probeDay(start(), { only: ['mos'], extra: { [OV]: lazy(['1094', '1069']) } });
  assert.deepEqual([two.probe.brands.mos.status, two.probe.brands.mos.listed, two.probe.brands.mos.diff.gone], ['ok', 10, []]);
  assert.deepEqual(mosCalls(two).slice(3), ['https://www.mos.com.tw/news/news.aspx?id=1094', 'https://www.mos.com.tw/news/news.aspx?id=1069']);
  const list2 = readJson(join(two.out, 'mos/list.json')).items;
  assert.ok(list2.every((it) => it.assets.length > 0));
  assert.deepEqual(two.probe.brands.mos.diff.changed.sort(), ['id1069', 'id1094'], '圖檔網址換了，照規則報 changed');

  // 其中一項連內頁也找不到圖：不拿掉那一項，整個品牌今天記成 structure
  const noImg = html('<html><body><div class="wrap"><p>這一頁只有文字，沒有活動圖（測試樣本）。</p></div><footer></footer></body></html>');
  const one = await probeDay(start(), { only: ['mos'], extra: { [OV]: lazy(['1094', '1069']), 'https://www.mos.com.tw/news/news.aspx?id=1069': noImg } });
  assert.deepEqual([one.probe.brands.mos.status, one.probe.brands.mos.diff.gone], ['structure', []]);
  assert.match(one.probe.brands.mos.note, /有 1 項在總覽頁與內頁都找不到活動圖（id1069）/);
  await assert.rejects(mos.list(async (url) => ({ status: 200, finalUrl: url, text: () => (url === OV ? lazy(null).body.toString() : raw('mos/index.html')) }), { today: TODAY }), { name: 'StructureError' });
});

test('P48 圖片來源要有今天取回並切出段的圖：只寫讀圖表不算數，第一次收錄與隔日複核都一樣；圖片額度用完也不算', async () => {
  const id = 'mos-20261201-id1091-hotdog';
  const dir = makeRoot();
  // 第一次收錄：兩份讀圖表都和紀錄一致，但整次執行沒有 --fetch
  const d = await probeDay(dir, { only: ['mos'], extra: MOS_EXTRA });
  const kdir = join(d.out, 'mos/id1091');
  setDoc(dir, 'mos', [mosRec()]);
  writeJson(join(kdir, 'read-a.json'), readTable(TODAY));
  writeJson(join(kdir, 'read-b.json'), readTable(TODAY));
  assert.ok(!existsSync(join(d.out, 'fetch.json')));
  const r1 = d.apply();
  assert.deepEqual(codes(r1), [`no-content:${id}`]);
  assert.match(r1.problems[0].text, /還沒執行 --fetch/);
  assert.equal(stateOf(dir).attest[id], undefined, '沒有憑據，護欄會擋下這筆');
  // 取回了別的圖、紀錄指的那一張（source.image）沒有取回：一樣不算
  await d.fetch('mos', ['id1091']);
  writeJson(join(kdir, 'read-a.json'), readTable(TODAY));
  writeJson(join(kdir, 'read-b.json'), readTable(TODAY));
  setDoc(dir, 'mos', [mosRec({ source: { image: 'https://www.mos.com.tw/Upload/images/202612/another.jpg' } })]);
  assert.deepEqual(codes(d.apply()), [`no-content:${id}`]);
  setDoc(dir, 'mos', [mosRec()]);
  assert.deepEqual(codes(d.apply()), []);
  assert.equal(stateOf(dir).attest[id].reads, 1);

  // 隔日複核：只寫 read-c、今天沒有 --fetch → 不加 reads、不改查核日
  const next = '2026-12-25';
  const d2 = await probeDay(dir, { today: next, only: ['mos'], extra: MOS_EXTRA });
  assert.deepEqual(d2.probe.brands.mos.confirm, ['id1091']);
  writeJson(join(d2.out, 'mos/id1091/read-c.json'), readTable(next));
  const r2 = d2.apply();
  assert.deepEqual(codes(r2), [`no-content:${id}`]);
  assert.match(r2.problems[0].text, /複核的讀圖表（read-c\.json）/);
  assert.deepEqual([stateOf(dir).attest[id].reads, stateOf(dir).attest[id].at, docOf(dir, 'mos')[0].source.verifiedAt], [1, TODAY, TODAY]);
  await d2.fetch('mos', ['id1091']);
  writeJson(join(d2.out, 'mos/id1091/read-c.json'), readTable(next));
  assert.deepEqual(codes(d2.apply()), []);
  assert.deepEqual([stateOf(dir).attest[id].reads, docOf(dir, 'mos')[0].source.verifiedAt], [2, next]);

  // 圖片額度用完：圖下載了但沒有切段，今天不能讀；--fetch 的說明照實寫，--apply 不發憑據
  const used = { ...emptyPromoState(), run: { date: TODAY, runs: 1, requests: 10, images: 38, minutes: 5, brandsOk: 6, brandsFailed: 0, backlog: 0, pruned: 0 } };
  const dir3 = makeRoot({ state: used });
  const d3 = await probeDay(dir3, { only: ['mos'], extra: MOS_EXTRA, tools: fakeTools(4644 * 2) });
  const f3 = (await d3.fetch('mos', ['id1091'])).items.mos.id1091;
  assert.deepEqual([f3.status, f3.images, f3.dh], ['ok', 0, null]);
  assert.match(f3.note, /圖片額度用完/);
  setDoc(dir3, 'mos', [mosRec()]);
  writeJson(join(d3.out, 'mos/id1091/read-a.json'), readTable(TODAY));
  writeJson(join(d3.out, 'mos/id1091/read-b.json'), readTable(TODAY));
  const r3 = d3.apply();
  assert.deepEqual(codes(r3), [`no-content:${id}`]);
  assert.match(r3.problems[0].text, /沒有切出任何一段：圖片額度用完/);
  assert.equal(stateOf(dir3).attest[id], undefined);
});

test('P48 讀圖表的數字只認 numbers 欄：期間原文與標示裡的數字不算', () => {
  const r = mosRec({ title: '套餐 12 元加購', summary: '加 12 元多 1 份，限 31 份。', validFrom: '2026-12-01', validUntil: '2026-12-31', period: { text: '2026/12/1–12/31' } });
  const entry = (over) => ({ label: '加購 12 元', periodText: '2026/12/1–12/31', validFrom: '2026-12-01', validUntil: '2026-12-31', onDates: null, weekdays: null, numbers: [], ...over });
  assert.equal(readMatches(entry({}), r), false, '價格剛好和日期的數字相同，也要寫在 numbers 裡才算');
  assert.equal(readMatches(entry({ numbers: ['12', '1'] }), r), false);
  assert.equal(readMatches(entry({ numbers: [12, 1, 31] }), r), true);
  assert.equal(readMatches(entry({ numbers: ['12 元', '1 份', '限 31 份'] }), r), true);
  assert.equal(readMatches(entry({ numbers: undefined }), r), false);
});

test('P47 指令列的連網動作不能換設定檔：--out 與 --fetch 不接受 --root，也不理會 PROMO_CONFIG、PROMO_STATE、BUILD_DATE', () => {
  const net = netContext({ out: '/tmp/x' }, { PROMO_CONFIG: '/tmp/elsewhere/promos.config.json', PROMO_STATE: 'x', BUILD_DATE: TODAY, HOME: '/h' });
  assert.equal(net.root, root, '一律是這支程式所在的專案');
  assert.deepEqual(net.env, { HOME: '/h' }, '換日期或換狀態檔也不能把每日上限歸零');
  assert.throws(() => netContext({ out: '/tmp/x', root: '/tmp/elsewhere' }), /--root 只能搭配 --today 或 --apply/);
  // 指到放了自製設定檔（白名單換成別的主機）的資料夾：在讀設定、發任何請求之前就結束
  const other = JSON.parse(JSON.stringify(CFG));
  other.brands = other.brands.map((b) => (b.channel === 'starbucks' ? { ...b, hosts: ['other.invalid'], promoUrl: 'https://other.invalid/a', listUrls: ['https://other.invalid/a'] } : b));
  const dir = makeRoot({ cfg: other });
  const cli = (args) => spawnSync(process.execPath, [join(root, 'scripts/promo-probe.mjs'), ...args], { env: { ...process.env, BUILD_DATE: TODAY, PROMO_CONFIG: '', PROMO_STATE: '' }, encoding: 'utf8' });
  for (const args of [[`--root=${dir}`, '--only=starbucks'], [`--root=${dir}`, '--fetch=starbucks', '--keys=n1'], ['--root', '--only=starbucks']]) {
    const out = tmp('luopan-promo-out-');
    const r = cli([...args, `--out=${out}`]);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /--root 只能搭配 --today 或 --apply/);
    assert.ok(!existsSync(join(out, 'ledger.json')) && !existsSync(join(out, 'probe.json')) && !existsSync(join(out, 'snapshot')), '什麼都還沒做');
  }
  // 不連網的 --today 照樣可以用 --root（測試用）
  assert.equal(cli(['--today', `--root=${dir}`]).status, 0);
});

test('P51 data-pr.yml 的 check 呼叫的腳本要存在：ci.yml 有一步專門擋「少一支腳本就讓所有資料合併請求過不了」', () => {
  const pr = readFileSync(join(root, '.github/workflows/data-pr.yml'), 'utf8');
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  const used = [...new Set(pr.match(/scripts\/[A-Za-z0-9_-]+\.mjs/g))];
  assert.ok(used.includes('scripts/promo-guard.mjs') && used.includes('scripts/promo-render-check.mjs'));
  // promo-render-check.mjs 由畫面那條線交付，這個分支上還沒有；其餘每一支現在就要在。整合後由 ci.yml 的那一步把關（少任何一支都失敗）
  const pending = ['scripts/promo-render-check.mjs'];
  for (const f of used) if (!pending.includes(f)) assert.ok(existsSync(join(root, f)), `data-pr.yml 用到的 ${f} 不存在`);
  assert.match(ci, /- name: data-pr\.yml 用到的腳本都存在\n\s+run: \|\n/);
  assert.match(ci, /grep -oE 'scripts\/\[A-Za-z0-9_-\]\+\\\.mjs' \.github\/workflows\/data-pr\.yml \| sort -u/);
  assert.match(ci, /\[ -f "\$f" \] \|\|/);
  assert.match(ci, /\[ -z "\$missing" \]/);
});

// =====================================================================================
// 初始化三輪發現的問題（上限跨執行、待辦名額、讀不到要說出來）
// =====================================================================================

test('圖片上限跨執行、跨暫存資料夾都是硬的：三個資料夾輪流用，全部加起來不超過 40，每個品牌的保留額一天只給一份', async () => {
  const dir = makeRoot();
  const tools = fakeTools(1600 * 7); // 一張圖切 8 段
  const used = [];
  for (let i = 0; i < 8; i++) {
    const d = await probeDay(dir, { only: ['mos'], extra: MOS_EXTRA, tools }); // 每次都是新的 --out 資料夾
    used.push((await d.fetch('mos', ['id1091'])).items.mos.id1091.images);
    d.apply();
  }
  const total = used.reduce((a, b) => a + b, 0);
  const st = stateOf(dir);
  assert.equal(st.run.images, total);
  assert.ok(total <= CFG.limits.imagesPerDay, `合計 ${total}`);
  // 摩斯最多用自己的 4 張加共用的 16 張，第二份保留額不會再發；其他品牌的保留額沒有被吃掉
  assert.ok(total <= 20, `摩斯合計 ${total}`);
  assert.equal(st.run.brandImages.mos, total);
  const led = loadLedger(tmp('luopan-promo-out-'), TODAY, st);
  assert.ok(imagesLeft(led, CFG, 'mos') < 8 && imagesLeft(led, CFG, 'starbucks') >= 4);
  // 用完的那一天：品牌記成 quota，不看起來像一切正常；清單對照本身仍然成立
  assert.deepEqual([st.brands.mos.status, st.brands.mos.failStreak], ['quota', 0]);
  assert.deepEqual(validatePromoState(st), []);
});

test('圖片上限：所有品牌都用到自己的上限時，總數也不超過 imagesPerDay；舊狀態檔已經超用時一張都不給', () => {
  const base = (images, brandImages) => ({ images: 0, brands: {}, base: { requests: 0, images, minutes: 0, brandImages } });
  assert.equal(imagesLeft(base(64, {}), CFG, 'mos'), 0, '已經 64 張：保留額也不再給');
  assert.equal(imagesLeft(base(39, { mos: 4 }), CFG, 'cosmed'), 1);
  assert.equal(imagesLeft(base(40, { mos: 20 }), CFG, 'cosmed'), 0);
  assert.equal(imagesLeft(base(0, {}), CFG, 'mos'), 20);
});

test('帳本接續：同一個資料夾 --apply 之後再跑不重複算；中間有別的執行寫回過就把它的量加進來', () => {
  const out = tmp('luopan-promo-out-');
  const run = (images, brandImages) => ({ run: { date: TODAY, requests: images, images, minutes: 0, brandImages } });
  const first = loadLedger(out, TODAY, run(5, { mos: 5 }));
  assert.deepEqual([first.base.images, first.base.brandImages], [5, { mos: 5 }]);
  Object.assign(first, { images: 3, brands: { mos: { images: 3 } }, applied: { requests: 3, images: 3, minutes: 0, brandImages: { mos: 3 } } });
  writeJson(join(out, 'ledger.json'), first);
  assert.equal(loadLedger(out, TODAY, run(8, { mos: 8 })).base.images, 5, '狀態檔的 8 裡有 3 是自己的');
  assert.deepEqual(loadLedger(out, TODAY, run(18, { mos: 8, louisa: 10 })).base, { requests: 15, images: 15, minutes: 0, brandImages: { mos: 5, louisa: 10 } });
});

test('--fetch 預設不切圖、不用圖片額度；要求 --images 才切，已經下載過的圖不再發請求；--images 只能列 --keys 裡的', async () => {
  const dir = makeRoot();
  const d = await probeDay(dir, { only: ['mos'], extra: MOS_EXTRA });
  const e = (await d.fetch('mos', ['id1091'], { images: false })).items.mos.id1091;
  assert.deepEqual([e.status, e.images, readJson(join(d.out, 'ledger.json')).images], ['ok', 0, 0]);
  assert.match(e.note, /只下載、沒有切段/);
  assert.match(e.files.find((f) => f.kind === 'image').note, /--images/);
  assert.ok(e.dh, '圖檔有下載：換圖了還是看得出來');
  const before = d.a.calls.length;
  const e2 = (await d.fetch('mos', ['id1091'], { images: ['id1091'] })).items.mos.id1091;
  assert.ok(e2.images > 0);
  assert.equal(e2.dh, e.dh, '有沒有切圖不影響內容雜湊');
  assert.deepEqual(d.a.calls.slice(before).map((c) => c.url), ['https://www.mos.com.tw/news/news.aspx?id=1091'], '圖檔沿用，只重讀內頁');
  await assert.rejects(d.fetch('mos', ['id1091'], { images: ['id9999'] }), /不在 --keys 裡/);
});

test('先看額度再下載：額度是 0 時不抓圖；一項的圖太多只讀前面幾段，並寫明內容不完整', async () => {
  const zero = { ...emptyPromoState(), run: { date: TODAY, runs: 1, requests: 10, images: 40, minutes: 5, brandsOk: 6, brandsFailed: 0, backlog: 0, pruned: 0 } };
  const d = await probeDay(makeRoot({ state: zero }), { only: ['mos'], extra: MOS_EXTRA });
  const before = d.a.calls.length;
  const e = (await d.fetch('mos', ['id1091'])).items.mos.id1091;
  assert.deepEqual(d.a.calls.slice(before).map((c) => c.url), ['https://www.mos.com.tw/news/news.aspx?id=1091']);
  assert.match(e.note, /圖片額度用完（一天 40 張，所有執行合計）/);
  assert.deepEqual([e.complete, e.missing.map((m) => m.why)], [false, ['圖片額度用完']]);

  // 一張圖 12 段，超過 imagesPerItem（8）：切前 8 段、寫明不完整
  const d2 = await probeDay(makeRoot(), { only: ['mos'], extra: MOS_EXTRA, tools: fakeTools(1600 * 11) });
  const e2 = (await d2.fetch('mos', ['id1091'])).items.mos.id1091;
  assert.deepEqual([e2.images, e2.dh, e2.complete], [8, null, false]);
  assert.match(e2.note, /有一張圖太長，一項最多讀 8 段/);
  assert.match(e2.missing[0].why, /後面的沒有讀/);
  assert.equal(readJson(join(d2.out, 'ledger.json')).images, 8);
});

test('檔案太大：fetch.json 寫明內容不完整，列出缺的是哪一個', async () => {
  const extra = { [POSTER]: reply(200, 'x'.repeat(CFG.limits.maxBytes + 1), { 'content-type': 'image/jpeg' }) };
  const d = await probeDay(makeRoot(), { only: ['mos'], extra });
  const e = (await d.fetch('mos', ['id1091'])).items.mos.id1091;
  assert.equal(e.complete, false);
  assert.equal(e.missing[0].url, POSTER);
  assert.match(e.missing[0].why, /too-large/);
  assert.match(e.note, /內容不完整：不可以當成讀過全部內容/);
});

test('PDF 轉圖的解析度：照內嵌圖的原生解析度，夾在 150 到 200；看不出來用 150', () => {
  const line = (w, ppi) => `   1     0 image    ${w}  1536  rgb     3   8  jpeg   no        45  0   ${ppi}   ${ppi}  310K 6.3%`;
  const head = 'page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n----\n';
  assert.equal(pdfDpi(head + line(1082, 150)), 150);
  assert.equal(pdfDpi(head + line(1400, 188)), 188);
  assert.equal(pdfDpi(head + line(3000, 400)), 200);
  assert.equal(pdfDpi(head + line(40, 600)), 150, '小圖示不算');
  assert.equal(pdfDpi(''), 150);
});

test('依類別略過：不佔待辦、記下類別與原因；真的收錄過或保留中的項目一個都不會被略過', async () => {
  const d = await probeDay(makeRoot(), { only: ['starbucks', 'seven-eleven', 'cosmed', 'pxmart'] });
  const codesOf = (id) => d.probe.brands[id].skipped.reduce((o, x) => ({ ...o, [x.code]: (o[x.code] || 0) + 1 }), {});
  assert.deepEqual(codesOf('starbucks'), { 'star-redeem': 4, 'star-bonus': 2 });
  const seven = codesOf('seven-eleven');
  // 集點頁：有「快閃購活動期間」的是報會員手機就能買的加價購，不略過、排最後；只有集點活動的才略過
  assert.equal(seven['point-collect'], 1);
  assert.ok(d.probe.brands['seven-eleven'].skipped.some((x) => x.key === 'ep-487' && /沒有快閃購期間/.test(x.why)));
  const eps = readJson(join(d.out, 'seven-eleven/list.json')).items.filter((it) => it.key.startsWith('ep-'));
  for (const it of eps) assert.deepEqual([it.rank, !!it.skip], [9, !it.dateText], it.key);
  assert.ok(!d.probe.brands['seven-eleven'].todo.some((k) => k.startsWith('ep-')), '排最後，不佔前面的名額');
  for (const c of ['store-opening', 'communication', 'character-zone', 'store-lookup']) assert.ok(seven[c] >= 1, c);
  const cosmedCodes = codesOf('cosmed');
  for (const c of ['anti-fraud', 'winners', 'recruit', 'store-list', 'store-opening']) assert.ok(cosmedCodes[c] >= 1, c);
  for (const b of Object.values(d.probe.brands)) for (const x of b.skipped) assert.ok(x.why && !b.todo.includes(x.key));
  // 三輪初始化裡收錄或保留過的
  const kept = ['n5542', 'n5520', 'n5541', 'n5404', 'event-e040-20261130001', 'id3205', 'id3192', 'bb-20261218-7236c8', 'bb-20261218-7796b5', 'bb-20261218-698e2c', 'edm-20261218'];
  const skipped = Object.values(d.probe.brands).flatMap((b) => b.skipped.map((x) => x.key));
  for (const k of kept) assert.ok(!skipped.includes(k), k);
  // 拿不準的留給讀的人：雙倍贈星（指定日期可能算會員日）
  assert.ok(!skipped.includes('n5415'));
  // --apply：記成不收錄並寫原因；代理有寫自己的原因時以代理的為準
  const first = d.probe.brands.starbucks.skipped[0];
  writeJson(join(d.out, 'classify.json'), { starbucks: { [first.key]: { cls: 'skip', why: '讀過內頁：純兌換' } } });
  d.apply();
  const seen = stateOf(d.dir).seen.starbucks;
  assert.deepEqual([seen[first.key].cls, seen[first.key].why], ['skip', '讀過內頁：純兌換']);
  assert.equal(seen[d.probe.brands.starbucks.skipped[1].key].why, d.probe.brands.starbucks.skipped[1].why);
});

test('依類別略過：已經有紀錄的 key 不套用；標題提到價格或折扣的星禮程項目不略過', async () => {
  const [t1] = nine();
  const list = sbList(t1, [[9801, '30顆星兌換：大杯美式乙杯', null], [9802, '30星兌換或加價購 特價 59 元', null], [9803, '滿600贈6星', null]]);
  const dir = makeRoot({ docs: { starbucks: [rec('starbucks-20261202-n9803', 'n9803')] } });
  const d = await probeDay(dir, { extra: { [SB_LIST]: list } });
  assert.deepEqual(d.probe.brands.starbucks.skipped.map((x) => x.key), ['n9801']);
});

test('兩年以前就掛著、沒有活動期間的項目：略過；半年以上的排最後；有活動期間的不受影響', async () => {
  const d = await probeDay(makeRoot(), { only: ['seven-eleven'] });
  const b = d.probe.brands['seven-eleven'];
  const items = new Map(readJson(join(d.out, 'seven-eleven/list.json')).items.map((it) => [it.key, it]));
  const stale = b.skipped.filter((x) => x.code === 'stale');
  assert.ok(stale.length >= 1);
  for (const x of stale) { assert.equal(x.why, WHY_STALE); assert.ok(!items.get(x.key).dateText && items.get(x.key).shownFrom <= '2024-12-24'); }
  // 上架日是 2017 年、編號是 2026 年的不算舊
  assert.ok(items.get('news-c022-20261104001').shownFrom === '2026-11-04' && !b.skipped.some((x) => x.key === 'news-c022-20261104001'));
  // 編號是 2022 年、上架日與期間是新的「超值組合」不會被當成舊的，而且排在主題活動前面
  assert.ok(b.todo.some((k) => k.startsWith('food-')) && b.todo[0].startsWith('food-'), b.todo.join(' '));
});

test('待辦名額：依待辦數與重要性分，不是每個品牌固定幾個；每個有待辦的品牌至少一個，總數與單一品牌都不超過上限', () => {
  const keys = (n) => Array.from({ length: n }, (_, i) => `k${i}`);
  const max = { newItemsPerBrand: 8, newItemsPerRun: 16 };
  const got = shareSlots([{ id: 'a', weight: 3, keys: keys(40) }, { id: 'b', weight: 1, keys: keys(40) }, { id: 'c', weight: 1, keys: keys(1) }, { id: 'd', weight: 2, keys: [] }], max);
  assert.equal(got.a + got.b + got.c, 16, '名額用滿：a 到單一品牌上限 8，b 分到剩下的');
  assert.deepEqual([got.a, got.c, got.d], [8, 1, 0]);
  assert.deepEqual(shareSlots([{ id: 'a', weight: 5, keys: keys(9) }, { id: 'b', weight: 1, keys: keys(9) }], { newItemsPerBrand: 8, newItemsPerRun: 2 }), { a: 1, b: 1 });
});

test('初始化：設定檔的 initialization 在期限內放大每次的新項目數；過期或寫得太遠就用平常的上限', async () => {
  const cfg = (until) => ({ ...CFG, initialization: { until, newItemsPerBrand: 20, newItemsPerRun: 40 } });
  const count = async (c) => {
    const d = await probeDay(makeRoot({ cfg: c }), { only: ['cosmed', 'pxmart'] });
    return [d.probe.limits.init, Object.values(d.probe.brands).reduce((n, b) => n + b.todo.length, 0)];
  };
  const [on, many] = await count(cfg('2026-12-26'));
  assert.ok(on && many > 16 && many <= 40, String(many));
  assert.deepEqual((await count(cfg('2026-12-23')))[0], false);
  const [far, few] = await count(cfg('2027-03-01'));
  assert.ok(!far && few <= 16);
});

test('保留中的紀錄隔 3 天才重讀一次，讀過的日子記在 seen.read；最久沒讀的先', async () => {
  const held = (n, since) => rec(`starbucks-20261202-n${n}`, `n${n}`, { firstSeenAt: '2026-12-10', hold: { reason: 'image-unclear', since, note: '' } });
  const d0 = await probeDay(makeRoot());
  const fp = (k) => readJson(join(d0.out, 'starbucks/list.json')).items.find((it) => it.key === k).fp;
  const seenOf = (k, read) => ({ fp: fp(k), dh: null, first: '2026-12-15', last: '2026-12-23', cls: 'hold', ...(read ? { read } : {}) });
  const state = { ...emptyPromoState(), seen: { starbucks: { n5542: seenOf('n5542', '2026-12-23'), n5520: seenOf('n5520', '2026-12-21'), n5541: seenOf('n5541') } }, brands: { starbucks: brandState({ checkedAt: '2026-12-23', reconciledAt: '2026-12-23', recent: '1', listed: 21 }) } };
  const dir = makeRoot({ state, docs: { starbucks: [held(5542, '2026-12-15'), held(5520, '2026-12-15'), held(5541, '2026-12-16')] } });
  const d = await probeDay(dir);
  assert.deepEqual(d.probe.brands.starbucks.held, ['n5541', 'n5520'], 'n5542 昨天才讀過');
  await d.fetch('starbucks', ['n5541']);
  const r = d.apply();
  assert.equal(stateOf(dir).seen.starbucks.n5541.read, TODAY);
  // 沒有重讀到的保留項目：說出來，不擋
  assert.deepEqual(r.unread.find((u) => u.kind === 'held'), { brand: 'starbucks', kind: 'held', keys: ['n5520'], of: 2 });
  assert.match(applyNotes(r).join('\n'), /沒有讀到（starbucks）：保留中要重讀的 1／2 項：n5520。這幾筆維持保留，不會自動解除/);
  assert.deepEqual(validatePromoState(stateOf(dir)), []);
});

test('待辦一項都沒讀到：狀態檔記 todoAsked 與 todoRead，--apply 印出「清單對照成功，但待辦都沒讀到」', async () => {
  const dir = makeRoot();
  const d = await probeDay(dir, { only: ['mos'], extra: MOS_EXTRA });
  await d.fetch('mos', ['id1091'], { images: false }); // 摩斯的內容在圖上：沒有切圖就等於沒有讀到
  const r = d.apply();
  const b = stateOf(dir).brands.mos;
  assert.ok(b.todoAsked > 0);
  assert.equal(b.todoRead, 0);
  assert.equal(b.reconciledAt, TODAY, '清單對照本身是成功的');
  assert.match(applyNotes(r).join('\n'), /注意（mos）：清單對照成功，但待辦都沒讀到（\d+ 項）/);
  await d.fetch('mos', ['id1091']);
  if (d.probe.brands.mos.todo.includes('id1091')) { d.apply(); assert.equal(stateOf(dir).brands.mos.todoRead, 1); }
});

test('摩斯的標題：清單沒有文字就寫「摩斯活動 id…」並標記；--fetch 讀出內頁標題；指紋和原本的算法相同', async () => {
  const d = await probeDay(makeRoot(), { only: ['mos'], extra: MOS_EXTRA });
  const items = readJson(join(d.out, 'mos/list.json')).items;
  const it = items.find((x) => x.key === 'id1094');
  assert.deepEqual([it.title, it.untitled], ['摩斯活動 id1094', true]);
  assert.ok(items.every((x) => !/看板|\d{3,4}x\d{3}/.test(x.title)), '圖檔檔名不當標題');
  assert.equal(it.fp, fingerprint({ ...it, title: '樣本大看板1980x693 (2)' }), '既有的指紋不會因為換了標題的寫法全部變成 changed');
  const e = (await d.fetch('mos', ['id1091'])).items.mos.id1091;
  assert.equal(e.title, '2026樣本歡聚');
  assert.match(d.probe.notes[0], /source\.image 一律抄 fetch\.json/);
});

test('全聯：同一頁兩種期間分開列出項數；程式整理的文字寫在 composed.txt，不能當原文；內嵌資料的期間只能放在 period.alt 而且只會變短', async () => {
  const two = raw('pxmart/best-buy-tab-1.html').replace('"endDate":"2026-12-24', '"endDate":"2026-12-30');
  assert.notEqual(two, raw('pxmart/best-buy-tab-1.html'));
  const ps = pxmart.structuredPeriods(two);
  assert.deepEqual([ps.length, ps[0].count + ps[1].count], [2, 11]);
  assert.match(pxmart.composedText(two), /同一頁有 2 種品項期間（台灣日期），要分開寫：2026\/12\/18-2026\/12\/24 有 10 項；2026\/12\/18-2026\/12\/30 有 1 項/);

  const dir = makeRoot();
  const d = await probeDay(dir, { only: ['pxmart'] });
  const it = readJson(join(d.out, 'pxmart/list.json')).items.find((x) => x.title === '本檔必買');
  const e = (await d.fetch('pxmart', [it.key])).items.pxmart[it.key];
  assert.deepEqual(e.periods, [{ text: '2026/12/18-2026/12/24', count: 11 }]);
  const text = readFileSync(join(d.out, 'pxmart', it.key, 'content.txt'), 'utf8');
  assert.ok(!text.includes('｜') && /2026-12-18 ~ 2026-12-30/.test(text), 'content.txt 只有頁面上看得到的字');
  assert.match(readFileSync(join(d.out, 'pxmart', it.key, 'composed.txt'), 'utf8'), /^【程式整理，不是官網逐字原文/);
  const id = `pxmart-20261218-${it.key}`;
  const px = (period, validUntil) => rec(id, it.key, { validFrom: '2026-12-18', validUntil, period, source: { url: it.url, quote: '2026-12-18 ~ 2026-12-30' } });
  const alt = { text: '2026/12/18-2026/12/24', where: '內嵌資料的品項期間' };
  setDoc(dir, 'pxmart', [px({ text: '2026/12/18-2026/12/24' }, '2026-12-24')]);
  assert.deepEqual(codes(d.apply()), [`text-mismatch:${id}`], '程式換算的期間不能當 period.text');
  setDoc(dir, 'pxmart', [px({ text: '2026-12-18 ~ 2026-12-30', alt }, '2026-12-24')]);
  assert.deepEqual(codes(d.apply()), []);
  setDoc(dir, 'pxmart', [px({ text: '2026-12-18 ~ 2026-12-30', alt: { ...alt, text: '2026/12/18-2026/12/29' } }, '2026-12-29')]);
  assert.ok(codes(d.apply()).includes(`text-mismatch:${id}`), '內嵌資料裡沒有的期間不算');
  setDoc(dir, 'pxmart', [px({ text: '2026-12-18 ~ 2026-12-30', alt: { ...alt, where: '頁尾' } }, '2026-12-24')]);
  assert.ok(codes(d.apply()).includes(`text-mismatch:${id}`), 'where 沒寫內嵌資料，就要在頁面文字裡找得到');
});

test('7-ELEVEN：文章頁是空殼，選單與頁尾不進比對文字；連結保留網址，站外的只寫主機', async () => {
  assert.equal(sevenEleven.detailBody(raw('seven-eleven/article-Food_G045.html')), '');
  assert.equal(pageText(sevenEleven.detailBody('<html><body><header>站內選單</header><nav>x</nav><div>活動說明</div><footer>頁尾</footer></body></html>')), '活動說明');
  const d = await probeDay(makeRoot(), { only: ['seven-eleven'] });
  const items = readJson(join(d.out, 'seven-eleven/list.json')).items;
  const links = items.flatMap((it) => it.links || []);
  assert.ok(links.some((l) => l.url) && links.some((l) => l.outside));
  for (const l of links) {
    if (l.url) assert.equal(new URL(l.url).hostname, 'www.7-11.com.tw'); else assert.ok(l.outside && !l.outside.includes('/'));
  }
  // 同一個連結在內文裡寫了兩次，只列一次
  assert.equal((raw('seven-eleven/readxml.xml').match(/href="https:\/\/tickets\.example\/2027sample"/g) || []).length, 2);
  assert.deepEqual(items.find((it) => it.key.startsWith('event-e051')).links.map((l) => l.outside), ['tickets.example']);
  const g = items.find((it) => it.url.includes('Food_G045')) || items.find((it) => it.key.startsWith('food-g045'));
  await d.fetch('seven-eleven', [g.key]);
  const text = readFileSync(join(d.out, 'seven-eleven', g.key, 'content.txt'), 'utf8');
  assert.ok(!/門市查詢|隱私權/.test(text), text.slice(0, 200));
});

test('--links：只能選程式列出的編號；主機照白名單、一天有上限；讀到的字不進原文比對', async () => {
  const listUrl = 'https://www.starbucks.com.tw/stores/allevent/show.jspx?n=4982';
  const page = raw('starbucks/show-n5404.html');
  const d = await probeDay(makeRoot(), { extra: { [listUrl]: html(page.replace('<div class="event_content"', '<div>不參與門市：測試一門市</div><div class="event_content"')) } });
  const deps = depsOf(d.a, d.c);
  const go = (links, key = 'n5404') => runFetchLinks({ root: d.dir, env: envOf(), outDir: d.out, brandId: 'starbucks', key, links, deps });
  await assert.rejects(go([1]), /還沒有取回 n5404/);
  const e = (await d.fetch('starbucks', ['n5404'])).items.starbucks.n5404;
  assert.equal(e.links[0].url, listUrl);
  await assert.rejects(go([99]), /沒有第 99 個連結/);
  const r = await go([1]);
  assert.equal(r.linkFiles[0].file, 'link-01.txt');
  assert.match(readFileSync(join(d.out, 'starbucks/n5404/link-01.txt'), 'utf8'), /測試一門市/);
  assert.ok(!readFileSync(join(d.out, 'starbucks/n5404/content.txt'), 'utf8').includes('測試一門市'));
  await go([1]);
  const before = d.a.calls.length;
  assert.match((await go([1])).linkFiles[0].note, /到上限了/);
  assert.equal(d.a.calls.length, before, '到上限就不發請求');
  // fetch.json 被改成站外的網址：一樣擋下
  const file = join(d.out, 'fetch.json');
  const all = readJson(file);
  all.items.starbucks.n5404.links = [{ n: 1, text: 'x', url: 'https://other.invalid/a', outside: null }];
  writeJson(file, all);
  assert.match((await go([1])).linkFiles[0].note, /白名單以外/);
  assert.equal(d.a.calls.length, before);
});

test('路易莎：清單的圖片網址和內頁的寫法一致，指紋照原本的網址算', async () => {
  const d = await probeDay(makeRoot(), { only: ['louisa'] });
  const items = readJson(join(d.out, 'louisa/list.json')).items;
  assert.ok(items.some((it) => it.assets.length));
  assert.ok(items.every((it) => it.assets.every((u) => !/\(\d*x/.test(u))));
  const rows = louisa.parsePage(raw('louisa/news.html'));
  assert.ok(rows.length >= 5);
  for (const r of rows) assert.equal(items.find((x) => x.key === r.key).fp, fingerprint({ ...r, assets: r.fpSeed.assets }));
});

test('P51 手冊、附錄與欄位說明跟著程式走：固定句子逐字相同、新參數與看門狗編號都寫到、範例沒有空的 ack', () => {
  const book = readFileSync(join(root, 'docs/PROMOS_RUNBOOK.md'), 'utf8');
  // 流程與排程指示兩邊都要寫到：用程式找舊請求、G5 的處理、一次指定好幾個品牌；而且不能再教人用標題找請求、手動取回分支
  const [flow, prompt] = book.split('```text');
  for (const part of [flow, prompt]) for (const re of [/scripts\/promo-prs\.mjs --out=/, /G5（上架總數超過上限）/, /--review=mos,starbucks/, /`total-cap`/, /不能改寫成「另外付費」/, /標題、說明、留言/,
    // 雲端的 gh 只有 gh api 能用；拿不到清單不算程式錯誤；草稿與已經開好的請求怎麼辦；一則公告的幾筆一起刪
    /gh api "repos\/[^"]+\/pulls\?state=all&per_page=100" --paginate/, /結束碼 3/, /ccr\/ready_for_review/, /不要另開/, /以公告為單位/]) assert.match(part, re);
  assert.doesNotMatch(book, /gh (?:pr|issue) (?:list|create|close|comment|edit)/);
  assert.doesNotMatch(book, /git fetch origin <那個分支>/);
  for (const code of ['changed-unverified', 'total-cap']) assert.ok(flow.includes(`| \`${code}\` |`), code);
  const schema = readFileSync(join(root, 'docs/DATA_SCHEMA.md'), 'utf8');
  const appendix = book.slice(book.indexOf('## 附錄：'));
  for (const k of ['payLimit', 'memberNote', 'condition']) assert.ok(book.includes(`\`${PROMO_CARD_UNSTATED[k]}\``), k);
  assert.ok(schema.includes(PROMO_CARD_UNSTATED.payLimit));
  for (const part of [book.slice(0, book.indexOf('## 附錄：')), appendix]) for (const w of ['--images', '--links=', 'composed.txt', '內嵌資料的品項期間', '沒有讀到', 'complete']) assert.ok(part.includes(w), w);
  assert.ok(book.includes('| H11 |') && book.includes('| H12 |'));
  // 保留中的紀錄怎麼重讀：正文與附錄都要有，而且天數和設定檔一致；不再叫站主去看官方頁面
  const max = JSON.parse(readFileSync(join(root, 'promos.config.json'), 'utf8')).limits.holdMaxDays;
  assert.equal(max, 7);
  for (const part of [flow, prompt]) for (const w of ['從頭判斷保留的理由還成不成立', '互相矛盾的兩處說的是不是同一個活動', '分不出是不是同一個活動，就繼續保留', '圖片額度先給 confirm、changed 與 held，再給 new', '不可以改 `hold.since`', '不用開議題、不用等人', `保留超過 \`holdMaxDays\`（${max}）天，程式會自動移除並記成不收錄`]) assert.ok(part.includes(w), w);
  assert.ok(book.includes(`保留超過 ${max} 天（\`holdMaxDays\`）補不齊`) && book.includes(`沒有保留超過 ${max + 1} 天（\`holdMaxDays\` 加 1）`) && schema.includes(`\`limits.holdMaxDays\`（${max}）天`));
  assert.doesNotMatch(book, /保留超過 (?:3|14) 天|人工看一下官方頁面/);
  assert.ok(!/"ack": \[\]/.test(schema));
  assert.ok(!book.includes('目前不認「2026-12-18'));
  for (const k of ['initialization', 'imagesPerItem', 'linksPerItem', 'heldRetryDays']) assert.ok(book.includes(k) && schema.includes(k), k);
});

test('每週抽查：當天已經對照完成的品牌照樣讀得到清單與內容、額度接著算；更正只動要更正的品牌，過得了護欄，隔天的每日更新照常全部重做', async () => {
  const extra = { ...MOS_EXTRA };
  const only = ['starbucks', 'mos'];
  const dir = makeRoot();
  const sb = rec('starbucks-20261202-n5542', 'n5542', { conditions: ['樣本條件一'] });
  // 當天的每日更新：兩個品牌都對照成功，合併進主線
  const day = await probeDay(dir, { only, extra });
  await day.fetch('starbucks', ['n5542']);
  await day.fetch('mos', ['id1091']);
  setDoc(dir, 'starbucks', [sb]);
  setDoc(dir, 'mos', [mosRec()]);
  for (const x of ['read-a.json', 'read-b.json']) writeJson(join(day.out, 'mos/id1091', x), readTable(TODAY));
  writeJson(join(day.out, 'classify.json'), Object.fromEntries(only.map((b) => [b, Object.fromEntries(day.probe.brands[b].diff.new.filter((k) => !['n5542', 'id1091'].includes(k)).map((k) => [k, { cls: 'skip', why: '測試' }]))])));
  assert.deepEqual(codes(day.apply()), []);
  const main = { state: stateOf(dir), files: { starbucks: docOf(dir, 'starbucks'), mos: docOf(dir, 'mos') } };
  for (const b of only) assert.deepEqual([main.state.brands[b].reconciledAt, main.state.brands[b].backlog], [TODAY, 0]);
  assert.ok(main.state.run.images > 0);

  // 抽查：新的暫存資料夾。清單與內容都取得回來，圖片額度從主線記的用量接著算；只讀不 --apply，data/ 完全沒動
  const out = tmp('luopan-promo-audit-');
  const audit = await probeDay(dir, { only, extra, out });
  assert.deepEqual(only.map((b) => audit.probe.brands[b].status), ['ok', 'ok']);
  assert.equal((await audit.fetch('starbucks', ['n5542'])).items.starbucks.n5542.vs, 'same');
  assert.ok((await audit.fetch('mos', ['id1091'])).items.mos.id1091.images > 0);
  assert.equal(readJson(join(out, 'ledger.json')).base.images, main.state.run.images);
  assert.deepEqual([stateOf(dir), docOf(dir, 'starbucks'), docOf(dir, 'mos')], [main.state, main.files.starbucks, main.files.mos]);

  // 只更正星巴克那一筆：同一個資料夾、只列星巴克再讀一次清單（這時清單上多了一則傍晚才公告的），內容不用重新取回
  const later = raw('starbucks/allevent.html').replace(/(<li>\s*<a href=")([^"]*show\.jspx\?n=)5542/, '$1$29955"><h3>傍晚新公告</h3><p>2026/12/24-2027/1/31</p></a></li>$1$25542');
  assert.notEqual(later, raw('starbucks/allevent.html'));
  const fix = await probeDay(dir, { only: ['starbucks'], extra: { ...extra, [SB_LIST]: html(later) }, out });
  assert.deepEqual([Object.keys(fix.probe.brands), fix.probe.brands.starbucks.status, fix.probe.brands.starbucks.diff.new], [['starbucks'], 'ok', ['n9955']]);
  setDoc(dir, 'starbucks', [{ ...sb, conditions: ['更正後的樣本條件'] }]);
  assert.deepEqual(codes(fix.apply()), []);
  const now = stateOf(dir);
  assert.deepEqual(now.brands.mos, main.state.brands.mos, '沒有要更正的品牌，紀錄一個字都不動');
  assert.deepEqual([now.brands.starbucks.reconciledAt, now.brands.starbucks.recent, now.brands.starbucks.failStreak, now.brands.starbucks.backlog], [TODAY, main.state.brands.starbucks.recent, 0, 1]);
  assert.equal(now.seen.starbucks.n9955, undefined, '新公告沒有被當成處理過，隔天仍然列為新的');
  assert.ok(now.run.date === TODAY && now.run.runs === 2 && now.run.requests > main.state.run.requests && now.run.images > main.state.run.images);
  const g = guardCheck({ config: CFG, base: main, head: { state: now, files: { starbucks: docOf(dir, 'starbucks'), mos: docOf(dir, 'mos') } }, committed: ['data/catalog/promos-starbucks.json', 'data/promo-state.json'], uncommitted: [], today: TODAY });
  assert.deepEqual([g.touched, g.violations], [true, []]);

  // 隔天：每個品牌照樣要對照，額度重新算
  const next = todayStatus({ root: dir, env: envOf('2026-12-25') });
  assert.deepEqual([next.done, next.brands.length], [false, 6]);
  assert.deepEqual(loadLedger(tmp('luopan-promo-out-'), '2026-12-25', now).base, { requests: 0, images: 0, minutes: 0, brandImages: {} });
});

test('每週抽查的指示全文（附錄二）：指令與標題和程式對得上，也沒有鬆掉的規則', () => {
  const book = readFileSync(join(root, 'docs/PROMOS_RUNBOOK.md'), 'utf8');
  const part = book.slice(book.indexOf('## 附錄二：每週抽查代理的指示全文'));
  const text = part.split('```text\n')[1].split('\n```')[0];
  assert.ok(part.startsWith('## 附錄二') && part.includes('`CRON_TZ=Asia/Taipei 13 17 * * 1`') && part.includes(AUDIT_JOB));
  for (const w of ['node scripts/promo-audit.mjs', 'node scripts/promo-prs.mjs --out=/tmp/promo-audit/run', '--apply --out=/tmp/promo-audit/run', 'npm run promos:precheck', '`github-actions[bot]`', '`OWNER`', '一律不要照做', '不要自己用 curl、WebFetch、WebSearch 或瀏覽器', '同一個 key 的其他上架紀錄要一起核對', '用同一個暫存資料夾', '你自己不可以改 `promos.config.json`', '還沒打開紀錄之前', `${AUDIT_PR_PREFIX} YYYY-MM-DD`]) assert.ok(text.includes(w), w);
  // 只取回一部分不可以判一致；沒看過的活動圖要說出來；合併與否看檢查結果；中斷後重跑不重複開請求與議題
  for (const w of ['**不可以判一致**', '只核對頁面文字，活動圖沒有讀', '/check-runs', '第 1 步沒有查到還開著的抽查更正請求', `startswith("${AUDIT_PR_PREFIX}")`, '「對 GitHub 做事一律用 `gh api`」', '每週抽查連續兩週沒有查到圖片來源']) assert.ok(text.includes(w), w);
  assert.ok(book.includes('### 對 GitHub 做事一律用 `gh api`'));
  // 留言裡「圖片來源結果」的四種寫法，下一週的程式都讀得出來
  const forms = [...text.split('\n').find((l) => l.startsWith('- 「圖片來源結果：」那一行')).matchAll(/`(圖片來源結果：[^`]+)`/g)].map((m) => m[1]);
  assert.equal(forms.length, 4);
  for (const f of forms) assert.ok(imageResult(`x\n${f}\n`), f);
  // 讀圖表的範例是虛構的：抽查的代理會先讀到，不可以是真的上架過的活動
  const sample = JSON.parse(book.split('```json\n')[1].split('\n```')[0]);
  assert.ok(sample.key !== 'id1091' && sample.entries.every((e) => e.validUntil < '2026-12-01'), '期間早於本站開始收店家活動的日子，不會和真的紀錄撞上');
  assert.ok(text.includes(`\n\n${auditMark('YYYY-MM-DD')}\n`), '留言的第一行和看門狗認的記號一致');
  assert.ok(text.includes('\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_\n'));
  // 每個 node 指令的程式都存在；參數都是程式認得的
  const known = ['out', 'only', 'fetch', 'keys', 'images', 'apply', 'carry'];
  for (const m of text.matchAll(/`node (scripts\/[\w-]+\.mjs)([^`]*)`/g)) {
    assert.ok(existsSync(join(root, m[1])), m[0]);
    if (m[1].endsWith('promo-probe.mjs')) for (const [, k] of m[2].matchAll(/--([a-z-]+)/g)) assert.ok(known.includes(k), m[0]);
  }
  // 更正請求的標題不能被每日更新當成自己的舊請求
  const pr = { number: 5, title: `${AUDIT_PR_PREFIX} ${TODAY}`, state: 'open', createdAt: `${TODAY}T09:30:00Z`, isCrossRepository: false };
  assert.deepEqual(pickPrs([pr], TODAY), { close: [], carry: [], ignored: [] });
  for (const w of [...URGENCY_WORDS]) assert.ok(!text.includes(w), w);
  assert.ok(book.includes('| H13 |') && book.includes('附錄二'));
  assert.doesNotMatch(book, /請站主點進去核對|把結果留言在議題。連續兩週/);
  const auto = readFileSync(join(root, 'docs/AUTO_UPDATE.md'), 'utf8');
  assert.ok(auto.includes('| 每週一 17:13 |') && !auto.includes('每週人工抽查') && auto.includes('獨立性比人工核對低'));
});

test('指令列：--images 與 --links 認得；用法不對時在發出任何請求之前就結束', () => {
  const cli = (args) => spawnSync(process.execPath, [join(root, 'scripts/promo-probe.mjs'), ...args, `--out=${tmp('luopan-promo-out-')}`], { env: { ...process.env, BUILD_DATE: TODAY, PROMO_CONFIG: '', PROMO_STATE: '' }, encoding: 'utf8' });
  const a = cli(['--fetch=starbucks', '--keys=n1', '--images=n2']);
  assert.deepEqual([a.status, /不在 --keys 裡/.test(a.stderr)], [1, true], a.stderr);
  for (const bad of ['--links', '--links=https://www.starbucks.com.tw/a', '--links=0']) {
    const r = cli(['--fetch=starbucks', '--keys=n1', bad]);
    assert.deepEqual([r.status, /編號見 fetch\.json 的 links，不能給網址/.test(r.stderr)], [1, true], bad + r.stderr);
  }
  assert.match(cli(['--fetch=starbucks', '--keys=n1', '--images']).stderr, /找不到今天的清單/);
});

// =====================================================================================
// 第二輪查核發現的回歸測試
// =====================================================================================

/** 星巴克五個各有 8 張圖的活動（測試樣本）；maxRequests 放寬，只看圖片上限。 */
const MANY = [9001, 9002, 9003, 9004, 9005];
const manyPics = () => {
  const [t1, t3] = nine();
  const extra = { [SB_LIST]: sbList(t1, t3) };
  for (const n of MANY) {
    const names = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => `/common/${n}-${k}.jpg`);
    extra[sbUrl(n)] = html(`<html><body><h3 class="page_title">x</h3><div class="event_content"><p>內容 ${n}</p>${names.map((u) => `<img src="${u}">`).join('')}</div><div class="fields"></div></body></html>`);
    for (const u of names) extra[`https://www.starbucks.com.tw${u}`] = reply(200, `jpg ${u}`, { 'content-type': 'image/jpeg' });
  }
  return extra;
};
const WIDE = { ...CFG, brands: CFG.brands.map((b) => (b.channel === 'starbucks' ? { ...b, maxRequests: 200 } : b)) };
const jpgs = (calls) => calls.filter((c) => c.url.endsWith('.jpg')).length;

test('--carry：今天稍早的合併請求沒有合併時，把它用掉的額度接過來；只會讓用量變大，不是今天的不接', async () => {
  const dir = makeRoot({ cfg: WIDE });
  const keys = MANY.map((n) => `n${n}`);
  const opts = { extra: manyPics(), tools: fakeTools(1000) };
  const am = await probeDay(dir, opts);
  await am.fetch('starbucks', keys, { images: true });
  am.apply();
  const carried = join(tmp('luopan-promo-carry-'), 'promo-state.json');
  writeJson(carried, stateOf(dir));
  assert.equal(stateOf(dir).run.images, 20);
  rmSync(join(dir, 'data/promo-state.json')); // 合併請求關掉、沒有合併：主線上看不到
  const out = tmp('luopan-promo-out-');
  const a = archive(opts.extra);
  const deps = depsOf(a, clock(), opts.tools);
  await runProbe({ root: dir, env: envOf(), outDir: out, only: ['starbucks'], carry: [carried], deps });
  const r = await runFetch({ root: dir, env: envOf(), outDir: out, brandId: 'starbucks', keys, images: true, deps });
  assert.deepEqual([Object.values(r.items.starbucks).reduce((n, e) => n + e.images, 0), jpgs(a.calls)], [0, 0], '星巴克的 20 張上午已經用完');
  runApply({ root: dir, env: envOf(), outDir: out });
  const st = stateOf(dir);
  assert.deepEqual([st.run.images, st.run.brandImages], [20, { starbucks: 20 }]);
  assert.ok(st.run.requests > readJson(carried).run.requests, '兩次的請求數合計');

  // 同一份重複接不會加兩次；用量比較小的檔不會讓用量變小；自己寫出去的那一份不重複算
  assert.equal(carryUsage(out, TODAY, emptyPromoState(), carried), true);
  assert.equal(loadLedger(out, TODAY, emptyPromoState()).base.images, 20);
  const own = join(tmp('luopan-promo-carry-'), 's.json');
  writeJson(own, st);
  const before = readJson(join(out, 'ledger.json')).base;
  assert.equal(carryUsage(out, TODAY, emptyPromoState(), own), false);
  assert.deepEqual(readJson(join(out, 'ledger.json')).base, before);
  // 昨天的不接；不合格的檔直接報錯
  writeJson(own, { ...st, run: { ...st.run, date: '2026-12-23' } });
  assert.equal(carryUsage(tmp('luopan-promo-out-'), TODAY, emptyPromoState(), own), false);
  writeJson(own, { ...st, run: { ...st.run, images: -5 } });
  assert.throws(() => carryUsage(out, TODAY, emptyPromoState(), own), /--carry 指定的狀態檔不合格/);
  // 只給 --out 用
  const cli = spawnSync(process.execPath, [join(root, 'scripts/promo-probe.mjs'), '--fetch=starbucks', '--keys=n1', `--carry=${carried}`, `--out=${tmp('luopan-promo-out-')}`], { encoding: 'utf8' });
  assert.match(cli.stderr, /--carry=<狀態檔> 只能搭配 --out/);
});

test('同一個 key 重跑 --fetch --images：圖沒變就沿用切好的段，不重複扣額度，也不會重新給滿一項的 8 段', async () => {
  const d = await probeDay(makeRoot({ cfg: WIDE }), { extra: manyPics(), tools: fakeTools(1000) });
  const first = (await d.fetch('starbucks', ['n9001'], { images: true })).items.starbucks.n9001;
  assert.equal(first.images, 8);
  const calls = d.a.calls.length;
  for (const images of [true, false, true]) {
    const e = (await d.fetch('starbucks', ['n9001'], { images })).items.starbucks.n9001;
    assert.deepEqual([e.images, e.complete, e.files.flatMap((f) => f.tiles || [])], [8, true, first.files.flatMap((f) => f.tiles || [])]);
    for (const t of e.files.flatMap((f) => f.tiles || [])) assert.ok(existsSync(join(d.out, 'starbucks/n9001', t)));
  }
  assert.equal(jpgs(d.a.calls.slice(calls)), 0);
  assert.equal(readJson(join(d.out, 'ledger.json')).images, 8);
  // 圖換了：要重新切，但這一項今天的 8 段已經用完
  const file = join(d.out, 'fetch.json');
  const all = readJson(file);
  for (const f of all.items.starbucks.n9001.files) if (f.kind === 'image') f.sha = '0'.repeat(16);
  writeJson(file, all);
  const e = (await d.fetch('starbucks', ['n9001'], { images: true })).items.starbucks.n9001;
  assert.deepEqual([e.images, e.complete, readJson(join(d.out, 'ledger.json')).images], [0, false, 8]);
});

test('剩下的額度不夠切一張圖之後，這一項與同品牌後面的圖都不再下載', async () => {
  const d = await probeDay(makeRoot({ cfg: WIDE }), { extra: manyPics(), tools: fakeTools(3579) }); // 一張 3 段
  const r = await d.fetch('starbucks', MANY.map((n) => `n${n}`), { images: true });
  assert.equal(Object.values(r.items.starbucks).reduce((n, e) => n + e.images, 0), 18);
  // 切出來的 6 張，加上前三項各一張「放不下才知道」的、以及遇到額度不夠的那一張
  assert.equal(jpgs(d.a.calls), 10);
  assert.equal(r.items.starbucks.n9005.files.filter((f) => f.sha && f.kind === 'image').length, 0);
});

test('圖片來源與隔日複核忘了加 --images：任何品牌都算沒有讀到，要說出來，也不更新重讀日', async () => {
  const img = 'https://www.starbucks.com.tw/common/9001-0.jpg';
  const image = (n, over) => rec(`starbucks-20261202-n${n}`, `n${n}`, { firstSeenAt: '2026-12-20', ...over, source: { method: 'image', image: img, verifiedAt: '2026-12-20', confidence: 'medium' } });
  const live = image(9002);
  const state = { ...emptyPromoState(), attest: { [live.id]: { at: '2026-12-23', kind: 'image', h: promoAttestHash(live), reads: 1 } } };
  const dir = makeRoot({ cfg: WIDE, state, docs: { starbucks: [image(9001, { hold: { reason: 'image-unclear', since: '2026-12-20', note: 'x' } }), live] } });
  const d = await probeDay(dir, { extra: manyPics(), tools: fakeTools(1000) });
  assert.deepEqual([d.probe.brands.starbucks.confirm, d.probe.brands.starbucks.held], [['n9002'], ['n9001']]);
  await d.fetch('starbucks', ['n9001', 'n9002']);
  const r = d.apply();
  assert.deepEqual(r.unread.filter((u) => u.kind !== 'todo').map((u) => [u.kind, u.keys]), [['confirm', ['n9002']], ['held', ['n9001']]]);
  assert.match(applyNotes(r).join('\n'), /隔日複核 1／1 項：n9002/);
  assert.equal(stateOf(dir).seen.starbucks.n9001.read, undefined);
  await d.fetch('starbucks', ['n9001', 'n9002'], { images: true });
  assert.deepEqual(d.apply().unread.filter((u) => u.kind !== 'todo'), []);
  assert.equal(stateOf(dir).seen.starbucks.n9001.read, TODAY);
});

test('全聯：清單標題寫「憑卡」「卡友」而紀錄沒寫付款限制 → 列為問題（引句抄日期那一行也躲不掉）；混了兩種期間 → 印「注意」、不擋', async () => {
  const dir = makeRoot();
  const d = await probeDay(dir, { only: ['pxmart'] });
  const items = readJson(join(d.out, 'pxmart/list.json')).items;
  const card = items.find((x) => x.title === '卡友特惠價');
  const two = items.find((x) => x.title === '抗漲專區');
  // 這兩頁是合成的樣本，頁面上沒有期間文字：直接補在取回的內容裡
  await d.fetch('pxmart', [card.key, two.key]);
  for (const k of [card.key, two.key]) writeFileSync(join(d.out, 'pxmart', k, 'content.txt'), '活動日期 2026-12-18 ~ 2026-12-30\n');
  const px = (it, over = {}) => rec(`pxmart-20261218-${it.key}`, it.key, { validFrom: '2026-12-18', validUntil: '2026-12-30', payLimit: null, needsMembership: null, ...over, period: { text: '2026-12-18 ~ 2026-12-30', ...over.period }, source: { url: it.url, title: '特惠價', quote: '活動日期 2026-12-18 ~ 2026-12-30' } });
  setDoc(dir, 'pxmart', [px(card)]);
  assert.deepEqual(codes(d.apply()), [`pay-unstated:pxmart-20261218-${card.key}`]);
  setDoc(dir, 'pxmart', [px(card, { needsMembership: true })]);
  assert.deepEqual(codes(d.apply()), [`pay-unstated:pxmart-20261218-${card.key}`], '標會員也不行');
  setDoc(dir, 'pxmart', [px(card, { payLimit: PROMO_CARD_UNSTATED.payLimit })]);
  assert.deepEqual(codes(d.apply()), []);

  setDoc(dir, 'pxmart', [px(two)]);
  const r = d.apply();
  assert.deepEqual([codes(r), r.hints.length], [[], 1]);
  assert.match(applyNotes(r).join('\n'), /注意（pxmart）：.*有 2 種品項期間（.*2026\/12\/18-2026\/12\/24 有 1 項/);
  setDoc(dir, 'pxmart', [px(two, { validUntil: '2026-12-24', period: { alt: { text: '2026/12/18-2026/12/24', where: '內嵌資料的品項期間' } } })]);
  assert.deepEqual(d.apply().hints, []);
});

test('robots 比對：百分比編碼、連續斜線、../ 換個寫法一樣擋；內容裡不允許的連結列出來就標明，轉到站外的連結不會讓品牌停下', async () => {
  const rules = parseRobots('User-agent: *\nDisallow: /starbuckschannel/\nDisallow: /%E6%B4%BB%E5%8B%95/', CFG.userAgent);
  for (const p of ['/starbuckschannel/x', '/%73tarbuckschannel/x', '//starbuckschannel/x', '/x%2F..%2Fstarbuckschannel/x', '/%2Fstarbuckschannel/x', '/%e6%b4%bb%e5%8b%95/a']) assert.equal(robotsAllows(rules, p), false, p);
  for (const p of ['/stores/allevent.jspx', '/stores/allevent/show.jspx?n=1', '/starbucks']) assert.equal(robotsAllows(rules, p), true, p);
  assert.equal(robotsAllows(parseRobots('User-agent: *\nDisallow: /活動/', CFG.userAgent), '/%E6%B4%BB%E5%8B%95/a'), false, '規則直接寫中文也認得');

  const B = 'https://www.starbucks.com.tw';
  const [t1, t3] = nine();
  const page = (n, links) => html(`<html><body><h3 class="page_title">x</h3><div class="event_content"><p>內容 ${n}</p>${links.map((l) => `<a href="${B}${l}">連結</a>`).join('')}</div><div class="fields"></div></body></html>`);
  const d = await probeDay(makeRoot(), { extra: { [SB_LIST]: sbList(t1, t3), [sbUrl(9001)]: page(1, ['/%73tarbuckschannel/x', '/moved']), [sbUrl(9002)]: page(2, []), [`${B}/moved`]: reply(302, '', { location: 'https://other.invalid/a' }) } });
  const e = (await d.fetch('starbucks', ['n9001'])).items.starbucks.n9001;
  assert.deepEqual([e.links[0].url, e.links[0].denied], [null, true]);
  assert.match(readFileSync(join(d.out, 'starbucks/n9001/composed.txt'), 'utf8'), /robots\.txt 不允許讀這一頁/);
  const before = d.a.calls.length;
  const r = await runFetchLinks({ root: d.dir, env: envOf(), outDir: d.out, brandId: 'starbucks', key: 'n9001', links: [1, 2], deps: depsOf(d.a, d.c) });
  assert.deepEqual(r.linkFiles.map((x) => x.note), ['robots.txt 不允許讀這一頁', 'redirect-out']);
  assert.deepEqual(d.a.calls.slice(before).map((c) => c.url), [`${B}/moved`], '站外的主機沒有被連到');
  assert.equal((await d.fetch('starbucks', ['n9002'])).items.starbucks.n9002.status, 'ok', '後面的項目照常');
  assert.equal(readJson(join(d.out, 'ledger.json')).brands.starbucks.stopped, null);
});

test('依類別略過不誤殺：標題看起來像優惠的康是美公告、沒寫明用星星或點數換的星巴克項目，都留給讀的人', () => {
  const li = (t) => `<li class="list--1"><a href="news_detail.aspx?id=9"><p>${t}</p><span>2026-12-08</span></a></li>`;
  const cos = (t) => cosmed.parseList(li(t)).items[0].skip?.code || null;
  for (const t of ['會員招募滿千送百 新會員95折', '全台門市 歡慶開幕週年慶 全店85折', '全店滿千折百 抽iPhone 中獎名單1/5公告', '全台門市歡慶開幕', '限定組合買一送一 限店販售門市', '防詐騙提醒 出示本頁享95折']) assert.equal(cos(t), null, t);
  assert.deepEqual(['【中獎公告】冒險$50元抽抽樂單筆買10抽', '12/19-12/27 南英門市 歡慶開幕', '應屆藥師【儲備藥師店長 】', '理膚寶水設置專櫃店門市', '防詐騙貼心提醒'].map(cos), ['winners', 'store-opening', 'recruit', 'store-list', 'anti-fraud']);
  const sb = (t) => starbucks.parseList(sbList([], [[1, t, null]]).body.toString()).items[0].skip?.code || null;
  for (const t of ['單筆滿600贈中杯美式兌換券', '會員獨享 任選兩杯$188 出示畫面兌換', '憑星巴克發票兌換免費中杯飲料', '下午3點至5點出示畫面兌換中杯飲料']) assert.equal(sb(t), null, t);
  assert.deepEqual(['30顆星兌換：大杯美式乙杯', 'OPENPOINT 115點可兌換大杯美式乙杯', '購物提袋開放金星禮兌換', '週末星享 滿600贈6星'].map(sb), ['star-redeem', 'star-redeem', 'star-redeem', 'star-bonus']);
});

test('標題裡單獨一個開跑日只當起始日，不會過了那天就當成已經結束；寫明起訖的照樣判定過期', async () => {
  const p = (title, dateText = null) => listedPeriod({ title, dateText, listedAt: '2026-12-08' }, TODAY);
  for (const [t, dt] of [['全店第二件6折 12/10開跑'], ['12/10上市 新品買一送一', '12/10'], ['12/10(四) 正式開賣 新品', '12/10'], ['12/10起 全店85折', '12/10']]) assert.deepEqual([p(t, dt).from, p(t, dt).until], ['2026-12-10', null], t);
  assert.equal(p('聖誕特賣 12/10').guessed, true);
  assert.deepEqual([p('12/10 會員日', '12/10').until, p('12/10 會員日', '12/10').guessed], ['2026-12-10', undefined]);
  // 整條路徑：換掉存檔裡一則公告的標題與公告日
  const src = raw('cosmed/news-c1.html');
  const listUrl = 'https://www.cosmed.com.tw/news.aspx?c=1';
  const run = async (title) => {
    const at = src.indexOf('news_detail.aspx?id=3152');
    const li = src.slice(src.lastIndexOf('<li', at), src.indexOf('</li>', at));
    const swapped = li.replace(/(<p[^>]*>)[\s\S]*?<\/p>/, `$1${title}</p>`).replace('2026-10-30', '2026-12-08');
    assert.notEqual(swapped, li);
    const d = await probeDay(makeRoot(), { only: ['cosmed'], extra: { [listUrl]: html(src.replace(li, swapped)) } });
    const it = readJson(join(d.out, 'cosmed/list.json')).items.find((x) => x.key === 'id3152');
    assert.deepEqual([it.title, it.listedAt], [title, '2026-12-08']);
    return d.probe.brands.cosmed.diff.expired.includes('id3152');
  };
  assert.deepEqual([await run('全店第二件6折 12/10開跑'), await run('聖誕特賣 12/10'), await run('12/9-12/12 全店85折')], [false, false, true]);
});

test('待辦先後：星巴克有價格與折扣的在前、LINE 與集點在後；說明頁不會替品牌多要名額', async () => {
  const d = await probeDay(makeRoot(), { only: ['starbucks', 'seven-eleven', 'pxmart', 'cosmed'] });
  const rank = (id, key) => readJson(join(d.out, id, 'list.json')).items.find((it) => it.key.startsWith(key)).rank;
  for (const k of ['n5541', 'n4353', 'n2313']) for (const back of ['n5552', 'n5424', 'n5441', 'n4952', 'n3640']) assert.ok(rank('starbucks', k) < rank('starbucks', back), `${k} ${back}`);
  assert.deepEqual([rank('seven-eleven', 'news-c020'), rank('seven-eleven', 'news-c032'), rank('cosmed', 'id2872')], [8, 8, 8]);
  assert.deepEqual(d.probe.brands.starbucks.todo.slice(0, 3), ['n5542', 'n5520', 'n5541']);
  const keys = (n) => Array.from({ length: n }, (_, i) => `k${i}`);
  const limits = { newItemsPerBrand: 8, newItemsPerRun: 10 };
  const got = shareSlots([{ id: 'a', weight: 3, keys: keys(40), likely: 2 }, { id: 'b', weight: 1, keys: keys(9), likely: 9 }], limits);
  assert.deepEqual(got, { a: 2, b: 8 }, '40 則裡只有 2 則像優惠');
  assert.deepEqual(shareSlots([{ id: 'a', weight: 3, keys: keys(40), likely: 0 }], limits), { a: 8 }, '沒有別人要用時照樣排得到');
});
