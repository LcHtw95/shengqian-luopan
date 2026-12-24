// 店點管線的測試：比對、門市名清理、去重、把關、輸出格式、離線重播，以及用本機假伺服器測連線的重試與輪替。
// 不連外部網路；會寫檔的測試都寫在暫存資料夾，不動 repo 的 data/geo。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BAD_ROW_LIMIT, BATCH_IDS, checkBrands, cleanBranch, dedupe, dropReason, gate, matchElement, norm, osmRef, scrubBranches, serialize, serializeMeta, toPlaces,
  validAreaName, validateAreas, validateBrands, validateMeta, validateOverrides, validatePlaces, validatePlacesDoc,
} from '../scripts/geo-match.mjs';
import {
  AREA, BATCHES, batchSelects, batchStatements, buildQuery, buildReport, fetchAll, fetchBatch, main, parseUrls, readBatchesFromDir, requestOverpass, userAgent,
} from '../scripts/fetch-places.mjs';
import { inTaiwan, norm as geoNorm, validBranch } from '../src/assets/geo.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(root, 'tests/fixtures/overpass');
const SCRIPT = join(root, 'scripts/fetch-places.mjs');
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const brandsDoc = readJson(join(root, 'data/geo/brands.json'));
const brands = brandsDoc.brands;
const overrides = readJson(join(root, 'data/geo/overrides.json'));
const channels = readJson(join(root, 'data/channels.json')).channels;
const brand = (id) => brands.find((b) => b.channel === id);
const TODAY = '2026-12-24';

// 示範資料：六批合在一起，依元素編號查
const fixtureElements = BATCH_IDS.flatMap((id) => readJson(join(FIX, `${id}.json`)).elements);
const byRef = new Map(fixtureElements.map((e) => [osmRef(e), e]));
const el = (ref) => { const e = byRef.get(ref); assert.ok(e, `示範資料裡要有 ${ref}`); return e; };
const node = (id, tags, lat = 25.0478, lon = 121.517) => ({ type: 'node', id, lat, lon, tags });
const tmp = () => mkdtempSync(join(tmpdir(), 'luopan-geo-'));
const cli = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, BUILD_DATE: TODAY, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', GEO_DRY_RUN: '', GEO_ACCEPT_DROP: '', ...env } });

// ---- 正規化與比對 ----

test('norm：全形、大小寫、臺與台、空白與連字號', () => {
  assert.equal(norm('7-ELEVEN'), '7eleven');
  assert.equal(norm('7－11'), '711');
  assert.equal(norm('７－ＥＬＥＶＥＮ'), '7eleven');
  assert.equal(norm('臺灣中油'), '台灣中油');
  assert.equal(norm('Hi-Life'), 'hilife');
  assert.equal(norm, geoNorm, '和 geo.js 的 norm 是同一個函式（validBranch 檢查禁用字樣用的也是它）');
  assert.equal(norm(' Family Mart '), 'familymart');
  assert.equal(norm("McDonald's"), 'mcdonalds');
  assert.equal(norm('MOS·Burger'), 'mosburger');
  assert.equal(norm(null), '');
  assert.equal(norm(undefined), '');
});

test('matchElement：brand:wikidata、只有名稱、全形名稱', () => {
  const m = matchElement(el('n2326369629'), brands);
  assert.deepEqual([m.channel, m.by, m.branch], ['seven-eleven', 'wikidata', '萬翔門市']);
  const nameOnly = matchElement(el('n99000000000001'), brands);
  assert.deepEqual([nameOnly.channel, nameOnly.by, nameOnly.branch], ['seven-eleven', 'name', '測試門市']);
  assert.equal(matchElement(node(1, { shop: 'convenience', name: '7-ELEVEN 松高門市' }), brands).branch, '松高門市');
  assert.equal(matchElement(node(1, { shop: 'convenience', name: '統一超商松高門市' }), brands).channel, 'seven-eleven');
  assert.equal(matchElement(node(1, { amenity: 'cafe', 'name:en': 'Starbucks Coffee', name: '某某' }), brands).channel, 'starbucks');
  assert.equal(matchElement(node(1, { amenity: 'fuel', name: '臺灣中油 大同站' }), brands).channel, 'cpc', '臺要當成台');
});

test('matchElement：類型不在白名單就不算（7-ELEVEN 的 ATM）', () => {
  assert.equal(matchElement(el('n99000000000002'), brands), null);
  assert.equal(matchElement(node(1, { name: '7-ELEVEN', brand: '7-ELEVEN', 'brand:wikidata': 'Q259340' }), brands), null, '沒有類型標記');
  assert.equal(matchElement(node(1, { amenity: 'fuel', name: '7-ELEVEN', 'brand:wikidata': 'Q259340' }), brands), null, '超商品牌標在加油站上');
  assert.equal(matchElement(node(1, { shop: 'convenience', name: '隔壁的雜貨店' }), brands), null);
});

test('matchElement：exclude 擋掉不是同一家的（廣三SOGO、全家福、微風的醫院商店街、蝦皮店到店、預定地）', () => {
  assert.equal(matchElement(el('w238906708'), brands), null, '廣三SOGO');
  assert.equal(matchElement(el('n7825520109'), brands), null, '微風台大醫院商場');
  assert.equal(matchElement(el('n3024920769'), brands), null, '蝦皮店到店（brand 誤標成萊爾富）');
  assert.equal(matchElement(el('w1470790233'), brands), null, '加油站預定地');
  assert.equal(matchElement(node(1, { shop: 'convenience', name: '全家福商店' }), brands), null);
  assert.equal(matchElement(node(1, { shop: 'supermarket', name: '頂好 Wellcome', brand: '家樂福' }), brands), null);
});

test('matchElement：名稱與品牌互相矛盾時以證據強的為準，並回報也符合的通路', () => {
  const m = matchElement(el('n2175739159'), brands); // name:zh 寫全家，brand 與 brand:wikidata 是 OK 超商
  assert.equal(m.channel, 'okmart');
  assert.equal(m.by, 'wikidata');
  assert.deepEqual(m.also, ['familymart']);
  // 同一層級都符合時取對照表前面的
  const both = matchElement(node(1, { shop: 'convenience', name: '全家 7-ELEVEN 聯合門市' }), brands);
  assert.equal(both.channel, 'familymart');
  assert.deepEqual(both.also, []);
  const tie = matchElement(node(1, { shop: 'convenience', name: '7-ELEVEN', 'name:zh': '全家' }), brands);
  assert.equal(tie.channel, 'seven-eleven');
  assert.deepEqual(tie.also, ['familymart']);
});

test('matchElement：SOGO 與遠百同時出現取 SOGO（遠百的 exclude 有 sogo，不算同時符合）', () => {
  const m = matchElement(el('w99000000000014'), brands);
  assert.equal(m.channel, 'sogo');
  assert.deepEqual(m.also, []);
  assert.equal(matchElement(node(1, { shop: 'department_store', name: '遠東百貨 板橋店' }), brands).channel, 'feds');
  assert.equal(matchElement(node(1, { shop: 'mall', name: 'Mega City 板橋大遠百' }), brands).channel, 'feds');
});

test('matchElement：operator 只有加油站通路採用', () => {
  const m = matchElement(el('n279848397'), brands); // 名稱只有「大立加油站」，operator 是台灣中油
  assert.deepEqual([m.channel, m.by, m.branch], ['cpc', 'operator', '大立加油站']);
  assert.equal(matchElement(node(1, { shop: 'convenience', name: '小店', operator: '統一超商' }), brands), null, '超商不看 operator');
  assert.equal(matchElement(node(1, { amenity: 'fuel', name: '山隆加油站', operator: '山隆通運' }), brands), null);
});

test('matchElement：改名與併入的品牌（萬家福、樂家康歸家樂福；大全聯歸全聯）', () => {
  assert.equal(matchElement(el('n14030423088'), brands).channel, 'carrefour');
  assert.equal(matchElement(el('n3016290804'), brands).channel, 'carrefour');
  assert.equal(matchElement(el('w155313302'), brands).channel, 'pxmart');
  assert.equal(matchElement(node(1, { shop: 'supermarket', name: '樂家康 內湖店' }), brands).branch, '內湖店');
  assert.equal(matchElement(el('w64566862'), brands).channel, 'taipei101', '台北101購物中心是 shop=mall');
});

test('matchElement：match 設成 contains 時，帶地名或母品牌前綴的百貨名稱比對得到；prefix 比對不到', () => {
  const dept = (name, tags = {}) => node(1, { shop: 'department_store', name, ...tags });
  const cases = [['feds', '台中大遠百'], ['feds', '板橋大遠百'], ['uni-ustyle', '統一夢時代購物中心'], ['sogo', '新竹SOGO'], ['skm', '台南新光三越']];
  for (const [id, name] of cases) {
    const b = brand(id);
    assert.ok(b.match === undefined || b.match === 'prefix', `${id} 目前在對照表裡是 prefix`);
    assert.equal(matchElement(dept(name), [{ ...b, match: 'prefix' }]), null, `${name}：prefix 比對不到`);
    assert.equal(matchElement(dept(name), [b]), null, `${name}：省略 match 就是 prefix`);
    const m = matchElement(dept(name), [{ ...b, match: 'contains' }]);
    assert.deepEqual([m.channel, m.by], [id, 'name'], `${name}：contains 比對得到`);
    assert.equal(matchElement(dept('某某百貨', { 'brand:zh': name }), [{ ...b, match: 'contains' }]).by, 'brand', 'brand 系列也用 contains');
  }
  // contains 仍然看類型白名單與 exclude
  assert.equal(matchElement(node(1, { amenity: 'parking', name: '台中大遠百停車場' }), [{ ...brand('feds'), match: 'contains' }]), null, '類型不在白名單');
  assert.equal(matchElement(dept('廣三SOGO'), [{ ...brand('sogo'), match: 'contains' }]), null, 'exclude 照樣擋');
  // 同時符合兩個 contains 的通路：取對照表前面的，另一個記在 also
  const both = matchElement(dept('遠東SOGO 大遠百館'), [{ ...brand('sogo'), match: 'contains' }, { ...brand('feds'), match: 'contains', exclude: [] }]);
  assert.deepEqual([both.channel, both.also], ['sogo', ['feds']]);
});

test('cleanBranch：去品牌字首、全名尾巴、括號；不過 validBranch() 的回空字串', () => {
  const f = brand('familymart');
  const c = (tags, b = f) => cleanBranch({ tags }, b);
  assert.equal(c({ name: '全家便利商店 松高店' }), '松高店');
  assert.equal(c({ name: '全家便利商店松高店' }), '松高店');
  assert.equal(c({ name: 'FamilyMart - 松高店' }), '松高店');
  assert.equal(c({ name: '全家便利商店（松高店）' }), '松高店');
  assert.equal(c({ name: '全家便利商店', branch: '松高店' }), '松高店', 'branch 欄位優先');
  assert.equal(c({ name: '全家便利商店', branch: ' 全家 松高店 ' }), '松高店');
  assert.equal(c({ name: '全家便利商店' }), '');
  assert.equal(c({ name: '全家' }), '');
  assert.equal(c({}), '');
  assert.equal(c({ name: '全家便利商店<script>alert(1)</script>' }), '', '帶標籤');
  assert.equal(cleanBranch(el('n99000000000003'), f), '');
  assert.equal(c({ name: '全家 https://example.com/x' }), '', '網址');
  assert.equal(c({ name: '全家 松高店 & 咖啡' }), '', '特殊符號');
  assert.equal(c({ branch: '這個門市名超過二十四個字所以應該要被清空才對喔真的很長很長' }), '');
  assert.equal(c({ name: 'FamilyMart Songgao' }), '', '沒有漢字');
  assert.equal(c({ name: '星巴克 Reserve' }, brand('starbucks')), '');
  assert.equal(c({ name: '台灣中油 加油站' }, brand('cpc')), '', '只剩通稱');
  assert.equal(c({ name: '7－11 松高門市' }, brand('seven-eleven')), '松高門市');
  assert.equal(c({ name: '新光三越 信義新天地A8館' }, brand('skm')), '信義新天地A8館');
  assert.equal(c({ name: '好市多 Costco (內湖店)' }, brand('costco')), '內湖店');
  // 第二版：門市名採正面表列（geo.js 的 validBranch）。沒有結尾字、帶招攬字樣、像電話號碼的一律清空
  assert.equal(c({ name: '全家便利商店', branch: '松高' }), '', '沒有結尾字');
  assert.equal(c({ name: '全家便利商店 松高' }), '');
  assert.equal(c({ name: '7-ELEVEN 松高門市', branch: '松高' }, brand('seven-eleven')), '松高門市', 'branch 欄位不合規則而 name 合規則時用 name');
  assert.equal(c({ name: '7-ELEVEN 忠孝門市', branch: '松高門市' }, brand('seven-eleven')), '松高門市', '兩個都合規則時 branch 欄位優先');
  assert.equal(c({ name: '全家便利商店', branch: '刷卡回饋5成加賴abc123' }), '');
  assert.equal(c({ name: '全家 加我line領優惠店' }), '');
  assert.equal(c({ name: '全家 0912345678店' }), '');
  assert.equal(c({ name: '全家 賴厝店' }), '', '寧可錯殺');
  assert.equal(c({ name: '肯德基 台北承德餐廳' }, brand('kfc')), '', '「餐廳」不在結尾字清單裡');
  assert.equal(c({ name: '台灣中油 大同站' }, brand('cpc')), '大同站');
  assert.equal(c({ name: '全家便利商店 松高店 (二樓)' }), '松高店 (二樓)');
  for (const tags of [{ name: '全家便利商店 松高店' }, { branch: ' 松高店 ' }, { name: '全家', branch: '松高' }, { name: '全家 <b>店' }]) {
    const s = c(tags);
    assert.ok(s === '' || (validBranch(s) && s === s.trim()), JSON.stringify(tags));
  }
});

test('dropReason：歇業、廢棄、已過的結束日、不對外', () => {
  const r = (tags) => dropReason({ tags }, TODAY);
  assert.equal(r({ shop: 'convenience' }), '');
  assert.equal(r({ shop: 'vacant' }), 'shop=vacant');
  assert.equal(dropReason(el('n99000000000005'), TODAY), 'shop=vacant');
  assert.equal(r({ shop: 'convenience', opening_hours: 'closed' }), 'opening_hours=closed');
  assert.equal(r({ shop: 'convenience', opening_hours: 'Mo-Su 00:00-24:00' }), '');
  assert.equal(r({ shop: 'convenience', disused: 'yes' }), 'disused=yes');
  assert.equal(r({ shop: 'supermarket', 'disused:shop': 'supermarket' }), 'disused:shop');
  assert.equal(r({ amenity: 'fuel', 'abandoned:amenity': 'fuel' }), 'abandoned:amenity');
  assert.equal(r({ shop: 'convenience', end_date: '2025-06-30' }), 'end_date 已過');
  assert.equal(r({ shop: 'convenience', end_date: '2026-12-24' }), '', '結束日是今天還算營業');
  assert.equal(r({ shop: 'convenience', end_date: '2027' }), '');
  assert.equal(r({ shop: 'convenience', end_date: '2025' }), 'end_date 已過');
  assert.equal(r({ shop: 'convenience', end_date: '不知道' }), '');
  assert.equal(r({ shop: 'convenience', access: 'private' }), 'access=private');
  assert.equal(r({ shop: 'convenience', access: 'customers' }), '');
});

// ---- 示範資料整批比對 ----

test('toPlaces：示範資料的整體結果', () => {
  const r = toPlaces(fixtureElements, brands, overrides, { today: TODAY });
  const at = (ref) => r.places.find((p) => p[1] === ref);
  const droppedWhy = (ref) => (r.dropped.find((d) => d.osm === ref) || {}).reason;
  assert.equal(r.places.length, 121);
  const checked = validatePlaces({ v: 1, fixture: true, license: 'none', attribution: '示範用的虛構店點', generatedAt: TODAY, osmBase: null, places: r.places }, { channels });
  assert.deepEqual([checked.errors, checked.warnings, checked.unusable, checked.places.length], [[], [], false, 121], '輸出通過 validatePlaces()');
  assert.ok(r.places.every((p) => p.length === 5 && (p[4] === '' || validBranch(p[4]))), '每一筆都是五欄，門市名不是空白就是通過正面表列');
  // 被 validBranch() 清空的：各通路的筆數與樣本（樣本是外部文字，只給報告用）
  assert.deepEqual(r.blankedCount, { breeze: 1, familymart: 1, kfc: 1, mitsui: 1, poya: 1, 'seven-eleven': 1 });
  assert.deepEqual(r.blanked.get('kfc'), ['台北承德餐廳']);
  assert.deepEqual(r.blanked.get('familymart'), ['<script>alert(1)</script>']);
  assert.ok([...r.blanked.values()].every((list) => list.length >= 1 && list.length <= 5 && list.every((s) => typeof s === 'string' && s.length <= 60)));
  assert.ok(Object.values(r.blankedCount).reduce((a, b) => a + b, 0) <= r.places.filter((p) => p[4] === '').length, '被清空的一定是門市名空白的列');
  for (const [ch, list] of r.blanked) assert.ok(r.blankedCount[ch] >= list.length, ch);
  // 全形名稱、標籤名稱
  assert.deepEqual(at('n99000000000001'), ['seven-eleven', 'n99000000000001', 2504601, 12151712, '測試門市']);
  assert.equal(at('n99000000000003')[4], '', '帶 <script> 的名稱：店點留著、門市名清空');
  assert.ok(!JSON.stringify(r.places).includes('<'), '快照裡不可以有角括號');
  // 類型不符、歇業、沒有座標、不對外
  assert.equal(at('n99000000000002'), undefined);
  assert.equal(at('n99000000000005'), undefined);
  assert.equal(droppedWhy('n99000000000006'), 'disused:shop');
  assert.equal(droppedWhy('n99000000000007'), 'opening_hours=closed');
  assert.equal(droppedWhy('n99000000000008'), 'end_date 已過');
  assert.equal(droppedWhy('w99000000000009'), '沒有座標');
  assert.equal(droppedWhy('n99000000000013'), 'access=private');
  // 廈門的同品牌門市被台灣範圍擋掉
  assert.deepEqual(r.outside.map((o) => o.osm), ['n99000000000004']);
  assert.equal(at('n99000000000004'), undefined);
  // 節點與建築重複：留節點
  assert.ok(at('n99000000000010'));
  assert.equal(droppedWhy('w99000000000011'), '與 n99000000000010 重複');
  assert.equal(at('n99000000000012')[4], '', '超過 24 個字的門市名清空');
  // 畫成建築的好市多用 center
  const costco = r.places.filter((p) => p[0] === 'costco');
  assert.equal(costco.length, 2);
  assert.ok(costco.every((p) => p[1][0] === 'w'));
  assert.deepEqual(at('r22787240').slice(0, 2), ['pxmart', 'r22787240'], 'relation 也用 center');
  // 人工指定、同時符合兩個通路
  assert.equal(at('w255990927')[0], 'feds');
  assert.equal(r.by.feds.assign, 1);
  assert.deepEqual(r.dual, [{ osm: 'n2175739159', channel: 'okmart', also: ['familymart'], name: 'OK超商' }]);
  assert.equal(at('w99000000000014')[0], 'sogo');
  // exclude 擋掉的不進快照，記在沒比對到
  for (const ref of ['w238906708', 'n7825520109', 'n3024920769', 'w1470790233']) assert.equal(at(ref), undefined, ref);
  assert.ok(r.unmatched.get('そごう') >= 1);
  // 百貨：信義新天地四棟不合併；天母兩棟同名合併
  for (const ref of ['w274647896', 'w274647897', 'w269773067', 'w391309615', 'w258262896']) assert.ok(at(ref), ref);
  assert.equal(droppedWhy('w258262897'), '與 w258262896 重複');
  // 加油站：不同站名相距 78 公尺不合併；沒有站名的相距 58 公尺合併
  assert.ok(at('n4580663191') && at('n4580676989'));
  assert.equal(droppedWhy('n4629610678'), '與 n3303524173 重複');
  // 量販：商場建築與店內節點合併
  assert.ok(at('n14030423088'));
  assert.equal(droppedWhy('w158795703'), '與 n14030423088 重複');
  // 離島：金門與澎湖都有店點
  assert.ok(r.places.filter((p) => p[3] < 11900000).length >= 8, '金門');
  assert.ok(r.places.filter((p) => p[3] > 11940000 && p[3] < 11970000).length >= 10, '澎湖');
  assert.ok(r.places.every((p) => inTaiwan(p[2] / 1e5, p[3] / 1e5)));
  // 同一個元素在兩批都出現只算一次
  assert.equal(new Set(r.places.map((p) => p[1])).size, r.places.length);
  assert.ok(fixtureElements.length > new Set(fixtureElements.map(osmRef)).size, '示範資料裡要有跨批重複的元素');
});

test('toPlaces：overrides 的 exclude、assign、add', () => {
  const els = [node(11, { shop: 'convenience', name: '7-ELEVEN 甲門市' }), node(12, { shop: 'convenience', name: '全家 乙店' }, 25.05, 121.52), node(13, { tourism: 'attraction', name: '觀景台' }, 25.0336, 121.5648)];
  const ov = { v: 1, exclude: [{ osm: 'n11', reason: '測試' }], assign: [{ osm: 'n13', channel: 'taipei101', branch: '購物中心', reason: '測試' }], add: [{ channel: 'costco', lat: 25.06, lng: 121.58, branch: '手動店', reason: '測試' }, { channel: 'costco', lat: 24.48, lng: 118.09, reason: '廈門，應該被擋' }, { channel: 'no-such', lat: 25, lng: 121.5, reason: '通路不存在' }] };
  const r = toPlaces(els, brands, ov, { today: TODAY });
  assert.deepEqual(r.places, [['costco', 'x1', 2506000, 12158000, '手動店'], ['familymart', 'n12', 2505000, 12152000, '乙店'], ['taipei101', 'n13', 2503360, 12156480, '購物中心']]);
  // 人工指定與人工新增的 branch 也要過 validBranch()：不過就改用元素自己的名稱（assign）或留空白（add）
  const loose = { v: 1, exclude: [], assign: [{ osm: 'n12', channel: 'familymart', branch: '觀景台', reason: '測試' }, { osm: 'n13', channel: 'taipei101', branch: '加我line店', reason: '測試' }], add: [{ channel: 'costco', lat: 25.06, lng: 121.58, branch: '手動', reason: '測試' }] };
  assert.deepEqual(toPlaces(els.slice(1), brands, loose, { today: TODAY }).places, [['costco', 'x1', 2506000, 12158000, ''], ['familymart', 'n12', 2505000, 12152000, '乙店'], ['taipei101', 'n13', 2503360, 12156480, '']]);
  assert.equal(r.dropped.filter((d) => d.reason.startsWith('人工')).length, 3);
  // 不合規則的輸入不會讓它丟例外
  assert.deepEqual(toPlaces([null, 1, 'x', {}, { type: 'node', id: -1 }, { type: 'node', id: 5, tags: 'x' }, { type: 'area', id: 5, tags: { shop: 'convenience' } }], brands, {}).places, []);
  assert.deepEqual(toPlaces(undefined, brands).places, []);
});

test('dedupe：同通路 25 公尺內留一筆（有門市名、節點、編號小的優先）；不同通路不合併', () => {
  const b = [{ channel: 'a', dedupeM: 25 }, { channel: 'b', dedupeM: 25 }, { channel: 'd', dedupeM: 200, dedupeSameBranch: true }];
  const lat = 2504780;
  const dropped = [];
  const out = dedupe([
    ['a', 'w5', lat, 12151700, ''],
    ['a', 'n9', lat + 10, 12151700, ''], // 約 11 公尺
    ['a', 'n7', lat + 15, 12151700, '甲店'], // 有門市名
    ['a', 'n8', lat + 40, 12151700, ''], // 離 n7 約 28 公尺：留著
    ['b', 'n6', lat, 12151700, ''], // 不同通路
  ], b, (gone, keep) => dropped.push(`${gone[1]}→${keep[1]}`));
  assert.deepEqual(out.map((p) => p[1]), ['n7', 'n8', 'n6']);
  assert.deepEqual(dropped.sort(), ['n9→n7', 'w5→n7']);
  // 邊界：22 公尺合併、28 公尺不合併
  assert.equal(dedupe([['a', 'n1', lat, 12151700, ''], ['a', 'n2', lat + 20, 12151700, '']], b).length, 1);
  assert.equal(dedupe([['a', 'n1', lat, 12151700, ''], ['a', 'n2', lat + 26, 12151700, '']], b).length, 2);
  // dedupeSameBranch：門市名不同不合併；相同或其中一筆沒有門市名才合併
  assert.equal(dedupe([['d', 'w1', lat, 12151700, 'A8館'], ['d', 'w2', lat + 100, 12151700, 'A9館']], b).length, 2);
  assert.equal(dedupe([['d', 'w1', lat, 12151700, 'A8館'], ['d', 'w2', lat + 100, 12151700, 'A8館']], b).length, 1);
  assert.deepEqual(dedupe([['d', 'w1', lat, 12151700, ''], ['d', 'n2', lat + 100, 12151700, 'A8館']], b).map((p) => p[1]), ['n2']);
  // 第六欄是比較用的名稱（toPlaces 內部用）：輸出的門市名是空白，仍然分得出是不是同一家
  assert.equal(dedupe([['d', 'w1', lat, 12151700, '', '信義新天地A8'], ['d', 'w2', lat + 100, 12151700, '', '信義新天地A9']], b).length, 2);
  assert.equal(dedupe([['d', 'w1', lat, 12151700, '', '信義新天地A8'], ['d', 'w2', lat + 100, 12151700, '', '信義新天地A8']], b).length, 1);
  assert.equal(dedupe([['d', 'w1', lat, 12151700, '', ''], ['d', 'w2', lat + 100, 12151700, '', '信義新天地A8']], b).length, 1);
  assert.deepEqual(dedupe([['a', 'n1', lat, 12151700, '', '甲'], ['a', 'n2', lat + 10, 12151700, '甲店', '甲店'], ['a', 'n3', lat + 12, 12151700, '', '']], b).map((p) => p[1]), ['n2'], '有合格門市名的優先，其次是有比較用名稱的');
  assert.deepEqual(dedupe([['a', 'n3', lat + 12, 12151700, '', ''], ['a', 'n1', lat, 12151700, '', '甲']], b).map((p) => p[1]), ['n1']);
  // toPlaces：兩棟相鄰、名稱不合正面表列（沒有結尾字）的百貨不會被併成一筆，輸出的門市名是空白
  const twin = toPlaces([
    { type: 'way', id: 71, center: { lat: 25.0383, lon: 121.5668 }, tags: { shop: 'department_store', name: '新光三越 信義新天地A8' } },
    { type: 'way', id: 72, center: { lat: 25.0366, lon: 121.5667 }, tags: { shop: 'department_store', name: '新光三越 信義新天地A9' } },
  ], brands, {}, { today: TODAY });
  assert.deepEqual(twin.places.map((p) => [p[1], p[4], p.length]), [['w71', '', 5], ['w72', '', 5]]);
  assert.deepEqual(twin.blankedCount, { skm: 2 });
  // 結果與輸入順序無關
  const many = [];
  for (let i = 0; i < 60; i++) many.push(['a', `n${i + 1}`, lat + ((i * 37) % 200), 12151700 + ((i * 53) % 200), i % 3 ? '' : `店${i}`]);
  assert.deepEqual(dedupe([...many].reverse(), b), dedupe(many, b));
});

// ---- 把關 ----

const P = (ch, n, start = 0) => Array.from({ length: n }, (_, i) => [ch, `n${start + i + 1}`, 2500000 + i, 12150000 + i, '']);
const GB = [
  { channel: 'a', batch: 'A', expect: [50, 200] },
  { channel: 'b', batch: 'B', expect: [5, 20] },
  { channel: 'c', batch: 'C', expect: [1, 5] },
];
const next = (places) => ({ places, generatedAt: '2026-12-24', osmBase: '2026-12-23T00:00:00Z' });
const prevOf = (places) => ({ places, generatedAt: '2026-12-17', meta: { v: 1, generatedAt: '2026-12-17', channels: Object.fromEntries(['a', 'b', 'c'].filter((ch) => places.some((p) => p[0] === ch)).map((ch) => [ch, { count: places.filter((p) => p[0] === ch).length, fetchedAt: ch === 'b' ? '2026-12-10' : '2026-12-17', carried: ch === 'b' }])) } });

test('gate：第一次（沒有舊資料）用 expect 把關', () => {
  const g = gate(null, next([...P('a', 100), ...P('b', 3), ...P('c', 2)]), GB);
  assert.equal(g.abort, false);
  assert.deepEqual(g.rejected.map((r) => r.channel), ['b']);
  assert.deepEqual(g.meta.channels, { a: { count: 100, fetchedAt: '2026-12-24', carried: false }, c: { count: 2, fetchedAt: '2026-12-24', carried: false } });
  assert.equal(g.meta.total, 102);
  assert.equal(g.places.length, 102);
  assert.deepEqual(gate(null, next([...P('a', 201), ...P('c', 2)]), GB).rejected.map((r) => r.channel), ['a', 'b'], '超過上限也不收');
});

test('gate：舊資料 20 筆以上，新資料低於 80% 就沿用；剛好 80% 收下', () => {
  const prev = prevOf([...P('a', 100), ...P('b', 10), ...P('c', 2)]);
  const low = gate(prev, next([...P('a', 79, 1000), ...P('b', 10), ...P('c', 2)]), GB);
  assert.deepEqual(low.carried.map((c) => c.channel), ['a']);
  assert.equal(low.meta.channels.a.count, 100);
  assert.equal(low.meta.channels.a.carried, true);
  assert.equal(low.meta.channels.a.fetchedAt, '2026-12-17');
  assert.ok(low.places.some((p) => p[0] === 'a' && p[1] === 'n1'), '沿用的是舊資料');
  assert.ok(!low.places.some((p) => p[1] === 'n1001'));
  assert.equal(low.abort, false);
  // 剛好 80%。另外放一個大通路 z，免得這個小例子的總量掉到 85% 以下
  const GZ = [...GB, { channel: 'z', batch: 'C', expect: [1, 999] }];
  const prevZ = prevOf([...P('a', 100), ...P('b', 10), ...P('c', 2), ...P('z', 300, 5000)]);
  const ok = gate(prevZ, next([...P('a', 80, 1000), ...P('b', 10), ...P('c', 2), ...P('z', 300, 5000)]), GZ);
  assert.equal(ok.abort, false);
  assert.deepEqual(ok.carried, []);
  assert.equal(ok.meta.channels.a.count, 80);
  assert.equal(ok.meta.channels.a.fetchedAt, '2026-12-24');
  // 沒有 z 撐著的話，112 筆掉到 92 筆低於 85%，整次放棄
  assert.equal(gate(prev, next([...P('a', 80, 1000), ...P('b', 10), ...P('c', 2)]), GB).abort, true);
});

test('gate：舊資料不到 20 筆，門檻是舊筆數減 3（至少 1）', () => {
  const prev = prevOf([...P('a', 100), ...P('b', 10), ...P('c', 2)]);
  assert.deepEqual(gate(prev, next([...P('a', 100), ...P('b', 6), ...P('c', 2)]), GB).carried.map((c) => c.channel), ['b']);
  assert.deepEqual(gate(prev, next([...P('a', 100), ...P('b', 7), ...P('c', 2)]), GB).carried, []);
  assert.deepEqual(gate(prev, next([...P('a', 100), ...P('b', 10), ...P('c', 1)]), GB).carried, []);
  const zero = gate(prev, next([...P('a', 100), ...P('b', 10)]), GB);
  assert.deepEqual(zero.carried.map((c) => c.channel), ['c'], '掉到 0 筆要沿用');
  assert.equal(zero.meta.channels.c.count, 2);
  // 舊資料沒有上限：新資料超過 expect 的上限也收（expect 只管第一次）
  assert.equal(gate(prev, next([...P('a', 300), ...P('b', 10), ...P('c', 2)]), GB).meta.channels.a.count, 300);
});

test('gate：查詢失敗的批次沿用舊資料，fetchedAt 保留原本那一天；沒有舊資料就不收', () => {
  const prev = prevOf([...P('a', 100), ...P('b', 10), ...P('c', 2)]);
  const g = gate(prev, next([...P('a', 110), ...P('c', 2)]), GB, { failedBatches: ['B'] });
  assert.deepEqual(g.carried.map((c) => c.channel), ['b']);
  assert.deepEqual(g.meta.channels.b, { count: 10, fetchedAt: '2026-12-10', carried: true });
  assert.equal(g.meta.total, 122);
  // 失敗的批次就算有元素（另一批順便查到的）也不拿來用
  const partial = gate(prev, next([...P('a', 110), ...P('b', 9, 500), ...P('c', 2)]), GB, { failedBatches: ['B'] });
  assert.ok(!partial.places.some((p) => p[1] === 'n501'));
  const first = gate(null, next([...P('a', 100), ...P('c', 2)]), GB, { failedBatches: ['B'] });
  assert.deepEqual(first.rejected.map((r) => r.channel), ['b']);
  assert.equal(first.abort, false);
});

test('gate：accept-drop 放行的通路跳過門檻與 expect，也不計入總量檢查', () => {
  const prev = prevOf([...P('a', 100), ...P('b', 10), ...P('c', 2)]);
  const g = gate(prev, next([...P('a', 40, 1000), ...P('b', 10), ...P('c', 2)]), GB, { acceptDrop: ['a'] });
  assert.equal(g.abort, false);
  assert.deepEqual(g.carried, []);
  assert.equal(g.meta.channels.a.count, 40);
  const gone = gate(prev, next([...P('b', 10), ...P('c', 2)]), GB, { acceptDrop: ['a'] });
  assert.equal(gone.abort, false);
  assert.equal(gone.meta.channels.a, undefined, '放行後 0 筆：從快照移除');
  assert.equal(gate(null, next([...P('a', 100), ...P('b', 3), ...P('c', 2)]), GB, { acceptDrop: ['b'] }).meta.channels.b.count, 3);
});

test('gate：總量低於上一份的 85% 整次放棄；0 筆整次放棄', () => {
  const small = [{ channel: 'a', batch: 'A', expect: [1, 9] }, { channel: 'b', batch: 'A', expect: [1, 9] }, { channel: 'c', batch: 'A', expect: [1, 9] }];
  const prev = { places: [...P('a', 4), ...P('b', 4), ...P('c', 4)], generatedAt: '2026-12-17', meta: null };
  const g = gate(prev, next([...P('a', 1), ...P('b', 1), ...P('c', 4)]), small); // 每個通路都在各自的門檻內，合計 6 < 12 × 85%
  assert.equal(g.abort, true);
  assert.deepEqual(g.places, []);
  assert.equal(g.meta, null);
  assert.ok(g.reasons.some((r) => r.includes('85%')));
  assert.equal(gate(prev, next([...P('a', 3), ...P('b', 4), ...P('c', 4)]), small).abort, false, '11 筆，門檻是 11 筆');
  assert.equal(gate(prev, next([...P('a', 2), ...P('b', 4), ...P('c', 4)]), small).abort, true, '10 筆');
  const empty = gate(null, next([]), GB);
  assert.equal(empty.abort, true);
  assert.ok(empty.reasons.some((r) => r.includes('0 筆')));
  assert.equal(gate(null, next(P('a', 100)), GB, { failedBatches: ['A', 'B', 'C'] }).abort, true, '全部失敗又沒有舊資料');
  // 對照表拿掉的通路：舊資料不保留，也不計入總量檢查
  const removed = gate(prevOf([...P('a', 100), ...P('b', 10), ...P('c', 2)]), next([...P('b', 10), ...P('c', 2)]), GB.slice(1));
  assert.equal(removed.abort, false);
  assert.equal(removed.meta.total, 12);
});

// ---- 輸出格式與設定檔 ----

test('serialize：一筆一行、固定排序、來回一致；過渡期的 validatePlacesDoc 抓得到各種錯誤', () => {
  const places = [['b', 'w2', 2500000, 12150000, ''], ['a', 'n10', 2500001, 12150001, '乙店'], ['a', 'n9', 2500002, 12150002, ''], ['a', 'w1', 2500003, 12150003, '']];
  const text = serialize({ fixture: false, generatedAt: TODAY, osmBase: '2026-12-23T00:00:00Z', places });
  const doc = JSON.parse(text);
  assert.deepEqual(doc.places.map((p) => p[1]), ['n9', 'n10', 'w1', 'w2'], '編號依數字排序，不是字串排序');
  assert.equal(text.split('\n').length, 2 + 4 + 2);
  assert.equal(doc.license, 'ODbL-1.0');
  assert.equal(doc.attribution, '© OpenStreetMap contributors');
  assert.equal(serialize({ ...doc, places: [...places].reverse() }), text);
  assert.deepEqual(validatePlacesDoc(doc), []);
  assert.deepEqual(validatePlaces(doc).errors, []);
  // 示範資料不掛 OpenStreetMap 的名字：license 是 none，出處是「示範用的虛構店點」（由 fixture 決定，不看 doc 上寫什麼）
  const demo = JSON.parse(serialize({ fixture: true, license: 'ODbL-1.0', attribution: '© OpenStreetMap contributors', generatedAt: TODAY, places }));
  assert.deepEqual([demo.fixture, demo.license, demo.attribution, demo.osmBase], [true, 'none', '示範用的虛構店點', null]);
  assert.ok(!serialize({ fixture: true, generatedAt: TODAY, places }).includes('OpenStreetMap'));
  assert.deepEqual(validatePlaces(demo).errors, []);
  assert.deepEqual(validatePlacesDoc(demo), []);
  assert.equal(JSON.parse(serialize({ fixture: true, generatedAt: TODAY, places: [] })).osmBase, null);
  const bad = (patch, places2) => validatePlacesDoc({ ...doc, ...patch, places: places2 || doc.places }).length > 0;
  assert.ok(bad({ license: 'MIT' }));
  assert.ok(bad({ fixture: 'no' }));
  assert.ok(bad({ generatedAt: '2026/12/24' }));
  assert.ok(bad({}, [['a', 'n1', 2500000, 12150000, '<b>']]), '門市名帶標籤');
  assert.ok(bad({}, [['a', 'n1', 25.0, 121.5, '']]), '座標不是整數');
  assert.ok(bad({}, [['a', 'n1', 2448000, 11809000, '']]), '廈門');
  assert.ok(bad({}, [['a', 'q1', 2500000, 12150000, '']]), '來源元素格式');
  assert.ok(bad({}, [['A', 'n1', 2500000, 12150000, '']]), '通路 id 格式');
  assert.ok(bad({}, [['a', 'n2', 2500000, 12150000, ''], ['a', 'n1', 2500000, 12150000, '']]), '排序');
  assert.ok(bad({}, [['a', 'n1', 2500000, 12150000, ''], ['a', 'n1', 2500000, 12150000, '']]), '重複');
  assert.ok(bad({}, [['a', 'n1', 2500000, 12150000]]), '欄位數');
  assert.ok(validatePlacesDoc(doc, { channelIds: ['a'] }).length > 0, '通路不在允許的清單');
  const meta = { v: 1, generatedAt: TODAY, osmBase: null, total: 4, channels: { a: { count: 3, fetchedAt: TODAY, carried: false }, b: { count: 1, fetchedAt: '2026-12-17', carried: true } } };
  assert.deepEqual(validateMeta(JSON.parse(serializeMeta(meta)), doc), []);
  assert.ok(validateMeta({ ...meta, total: 5 }, doc).length > 0);
  assert.ok(validateMeta({ ...meta, channels: { a: meta.channels.a } }, doc).length > 0);
});

test('brands.json：27 個通路、格式正確、expect 涵蓋 2026-12-24 的實測筆數', () => {
  assert.deepEqual(validateBrands(brandsDoc, channels), []);
  assert.equal(brands.length, 27);
  const want = ['seven-eleven', 'familymart', 'hilife', 'okmart', 'pxmart', 'carrefour', 'costco', 'amart', 'simplemart', 'watsons', 'cosmed', 'poya', 'sogo', 'feds', 'skm', 'breeze', 'mitsui', 'uni-ustyle', 'taipei101', 'mcdonalds', 'starbucks', 'louisa', 'kfc', 'mos', 'cpc', 'formosa-fuel', 'npc'];
  assert.deepEqual(brands.map((b) => b.channel).sort(), [...want].sort());
  const measured = { 'seven-eleven': 5967, familymart: 3648, hilife: 1720, okmart: 525, pxmart: 1104, carrefour: 289, costco: 14, amart: 15, simplemart: 488, watsons: 392, cosmed: 329, poya: 276, sogo: 8, feds: 11, skm: 17, breeze: 7, mitsui: 4, 'uni-ustyle': 2, taipei101: 1, mcdonalds: 401, starbucks: 458, louisa: 270, kfc: 175, mos: 225, cpc: 1352, 'formosa-fuel': 222, npc: 89 };
  for (const b of brands) {
    assert.ok(b.expect[0] <= measured[b.channel] && measured[b.channel] <= b.expect[1], `${b.channel} 的 expect`);
    assert.ok(b.expect[0] >= 1, `${b.channel} 的下限不可以是 0`);
    assert.ok(BATCH_IDS.includes(b.batch), `${b.channel} 的 batch`);
    assert.ok(b.operator === (b.batch === 'E'), 'operator 只有加油站通路開');
  }
  // 驗證器抓得到的錯誤
  const broken = (patch) => validateBrands({ v: 1, brands: [{ ...brands[0], ...patch }] }, channels).length > 0;
  assert.ok(broken({ names: ['7-ELEVEN'] }), 'names 沒有正規化');
  assert.ok(broken({ channel: 'no-such-channel' }));
  assert.ok(broken({ channel: 'momo' }), '純線上通路');
  assert.ok(broken({ batch: 'Z' }));
  assert.ok(broken({ types: ['convenience'] }));
  assert.ok(broken({ wikidata: ['259340'] }));
  assert.ok(broken({ expect: [10, 5] }));
  assert.ok(broken({ note: '<b>粗體</b>' }));
  assert.ok(broken({ abbr: '太長的縮寫' }));
  assert.ok(validateBrands({ v: 1, brands: [brands[0], brands[0]] }, channels).length > 0, '重複');
});

test('checkBrands：格式問題是 errors；通路不在通路表或是純線上只是 warnings', () => {
  assert.deepEqual(checkBrands(brandsDoc, channels), { errors: [], warnings: [] });
  assert.deepEqual(checkBrands(brandsDoc), { errors: [], warnings: [] }, '沒給通路表就只檢查格式');
  const one = (patch) => checkBrands({ v: 1, brands: [{ ...brands[0], ...patch }] }, channels);
  // 政策性：通路表每天會重新合併，通路被拿掉或變成純線上不算對照表寫錯
  const gone = one({ channel: 'no-such-channel' });
  assert.deepEqual([gone.errors, gone.warnings.length], [[], 1]);
  assert.match(gone.warnings[0], /no-such-channel.*不在通路表/);
  const online = one({ channel: 'momo' });
  assert.deepEqual([online.errors, online.warnings.length], [[], 1]);
  assert.match(online.warnings[0], /純線上/);
  assert.deepEqual(checkBrands({ v: 1, brands: [brands[0]] }, channels.filter((c) => c.id !== brands[0].channel)).errors, []);
  // 格式：人工維護的檔，錯了要修
  const broken = (patch) => { const r = one(patch); return r.errors.length > 0 && r.warnings.length === 0; };
  assert.ok(broken({ names: ['7-ELEVEN'] }), 'names 沒有正規化');
  assert.ok(broken({ exclude: ['蝦 皮'] }), 'exclude 沒有正規化');
  assert.ok(broken({ abbr: '太長的縮寫' }));
  assert.ok(broken({ abbr: '7 11' }));
  assert.ok(broken({ note: '<b>粗體</b>' }));
  assert.ok(broken({ note: '字'.repeat(61) }));
  assert.ok(broken({ expect: [10, 5] }), 'expect 要遞增');
  assert.ok(broken({ expect: [-1, 5] }));
  assert.ok(broken({ expect: [1.5, 5] }));
  assert.ok(broken({ match: 'regex' }), 'match 只能是 prefix 或 contains');
  assert.ok(broken({ match: '' }));
  assert.ok(broken({ batch: 'Z' }));
  assert.ok(broken({ types: ['convenience'] }));
  assert.ok(broken({ wikidata: ['259340'] }));
  for (const match of ['prefix', 'contains']) assert.deepEqual(one({ match }), { errors: [], warnings: [] }, match);
  assert.ok(checkBrands({ v: 1, brands: [brands[0], brands[0]] }, channels).errors.length > 0, '重複');
  assert.ok(checkBrands({ v: 2, brands: [] }).errors.length > 0);
  assert.ok(checkBrands(null).errors.length > 0);
  // 過渡期的 validateBrands 把兩類合在一起回傳（管線目前仍把通路對不上當成設定錯誤）
  assert.equal(validateBrands({ v: 1, brands: [{ ...brands[0], channel: 'momo' }] }, channels).length, 1);
});

test('overrides.json：格式正確，每一筆都有 reason', () => {
  assert.deepEqual(validateOverrides(overrides, brands), []);
  assert.ok(validateOverrides({ v: 1, exclude: [{ osm: 'n1' }], assign: [], add: [] }, brands).length > 0, '缺 reason');
  assert.ok(validateOverrides({ v: 1, exclude: [], assign: [{ osm: 'n1', channel: 'no-such', reason: 'x' }], add: [] }, brands).length > 0);
  assert.ok(validateOverrides({ v: 1, exclude: [], assign: [], add: [{ channel: 'costco', lat: 24.48, lng: 118.09, reason: '廈門' }] }, brands).length > 0);
  assert.ok(validateOverrides({ v: 1, exclude: [{ osm: 'x1', reason: 'x' }], assign: [], add: [] }, brands).length > 0);
  assert.ok(validateOverrides({ v: 1, exclude: [] }, brands).length > 0);
  // branch（選填）要過 validBranch()
  const withBranch = (branch) => validateOverrides({ v: 1, exclude: [], assign: [{ osm: 'w456', channel: 'breeze', branch, reason: '名稱比對不到' }], add: [{ channel: 'taipei101', lat: 25.034, lng: 121.5645, branch, reason: '大樓本體不是商場標記' }] }, brands);
  assert.deepEqual(withBranch('台北車站店'), []);
  assert.deepEqual(withBranch('購物中心'), []);
  assert.equal(withBranch('松高').length, 2, '沒有結尾字：assign 與 add 各一則');
  assert.equal(withBranch('加我line店').length, 2);
  assert.equal(withBranch(123).length, 2);
  assert.equal(withBranch('').length, 2, '不要門市名就省略 branch，不是給空字串');
  assert.deepEqual(validateOverrides({ v: 1, exclude: [], assign: [], add: [{ channel: 'taipei101', lat: 25.034, lng: 121.5645, reason: '沒有 branch 也可以' }] }, brands), []);
  assert.deepEqual(validateOverrides({ v: 1, exclude: [{ osm: 'n123', reason: '已歇業' }], assign: [], add: [] }), [], '沒給對照表就不檢查通路');
});

// ---- validatePlaces：完整性與政策性兩類 ----

const CH = [{ id: 'a', kind: 'physical' }, { id: 'b', kind: 'both' }, { id: 'shop', kind: 'online' }, { id: 'quiet', kind: 'physical' }];
const rowsOf = (ch, n, start = 0) => Array.from({ length: n }, (_, i) => [ch, `n${start + i + 1}`, 2500000 + i, 12150000 + i, i % 2 ? '測試一店' : '']);
const docOf = (places, patch = {}) => ({ v: 1, fixture: false, license: 'ODbL-1.0', attribution: '© OpenStreetMap contributors', generatedAt: TODAY, osmBase: '2026-12-23T00:00:00Z', places, ...patch });

test('validatePlaces：乾淨的快照沒有 errors、warnings，places 原樣回傳', () => {
  const places = [...rowsOf('a', 150), ...rowsOf('b', 50, 500)];
  const r = validatePlaces(docOf(places), { channels: CH, emptyIds: new Set() });
  assert.deepEqual(Object.keys(r).sort(), ['badRows', 'errors', 'places', 'skipChannels', 'structural', 'total', 'unusable', 'warnings']);
  assert.deepEqual([r.errors, r.warnings, [...r.skipChannels], r.structural, r.badRows, r.total, r.unusable], [[], [], [], false, [], 200, false]);
  assert.deepEqual(r.places, places);
  assert.ok(r.skipChannels instanceof Set);
  // 第二個參數可以直接給通路表陣列（規格 4.2 的寫法），也可以省略（不做通路表的過濾）
  assert.deepEqual(validatePlaces(docOf(places), CH).warnings, []);
  assert.deepEqual(validatePlaces(docOf([...places, ['zzz', 'n9999', 2500000, 12150000, '']])).warnings, []);
  assert.equal(validatePlaces(docOf(places), null).unusable, false);
  assert.equal(BAD_ROW_LIMIT, 0.01);
});

test('validatePlaces：通路不在表裡、是 online、在 emptyIds → 只有 warnings 與 skipChannels，errors 是空的', () => {
  const places = [...rowsOf('a', 100), ...rowsOf('gone', 30, 200), ...rowsOf('quiet', 40, 300), ...rowsOf('shop', 50, 400)];
  for (const emptyIds of [new Set(['quiet']), ['quiet']]) {
    const r = validatePlaces(docOf(places), { channels: CH, emptyIds });
    assert.deepEqual(r.errors, []);
    assert.deepEqual([...r.skipChannels].sort(), ['gone', 'quiet', 'shop']);
    assert.equal(r.warnings.length, 3, '每個被略過的通路一則');
    assert.match(r.warnings.find((w) => w.includes(' gone ')), /不在通路表裡.*30 筆/);
    assert.match(r.warnings.find((w) => w.includes(' shop ')), /純線上.*50 筆/);
    assert.match(r.warnings.find((w) => w.includes(' quiet ')), /沒有任何回饋資料.*40 筆/);
    assert.deepEqual([r.structural, r.badRows, r.unusable, r.total], [false, [], false, 220], '政策性過濾不算錯誤，也不計入 1%');
    assert.deepEqual(r.places, rowsOf('a', 100), '整個通路略過，其他通路照常');
  }
  // 全部通路都被略過：仍然不是錯誤，可用的列是 0 筆（建置當成沒有店點資料）
  const none = validatePlaces(docOf(rowsOf('gone', 5)), { channels: CH });
  assert.deepEqual([none.errors, none.unusable, none.places], [[], false, []]);
  // 沒給通路表時只看 emptyIds
  assert.deepEqual([...validatePlaces(docOf(places), { emptyIds: ['a'] }).skipChannels], ['a']);
});

test('validatePlaces：座標在廈門、門市名不合規則等壞資料 → errors，每筆一則；超過 1% 整份不可用', () => {
  const good = rowsOf('a', 297);
  const xiamen = ['a', 'n9001', 2448000, 11809000, ''];
  const spam = ['a', 'n9002', 2500000, 12150000, '刷卡回饋5成加賴abc123'];
  const noSuffix = ['a', 'n9003', 2500000, 12150000, '松高'];
  // 300 筆裡 3 筆壞的：正好 1%，還能用；丟掉那 3 筆
  const r = validatePlaces(docOf([...good, xiamen, spam, noSuffix]), { channels: CH });
  assert.deepEqual([r.structural, r.badRows, r.total, r.unusable], [false, [297, 298, 299], 300, false]);
  assert.equal(r.errors.length, 3, '每筆一則');
  assert.match(r.errors[0], /第 298 筆（a n9001）座標不在台灣/);
  assert.match(r.errors[1], /第 299 筆（a n9002）門市名不合規則/);
  assert.ok(!r.errors.join('\n').includes('加賴'), '訊息不帶出門市名這種外部文字');
  assert.deepEqual(r.places, good);
  assert.deepEqual(r.warnings, []);
  // 299 筆裡 3 筆壞的：超過 1%，整份不可用，places 是空的
  const over = validatePlaces(docOf([...good.slice(0, 296), xiamen, spam, noSuffix]), { channels: CH });
  assert.deepEqual([over.structural, over.badRows.length, over.total, over.unusable, over.places], [false, 3, 299, true, []]);
  // 「正好 1%」用整數比較，不受浮點誤差影響
  for (const n of [100, 700, 1100, 2900, 5700]) {
    const rows = rowsOf('a', n);
    const dirty = (k) => validatePlaces(docOf(rows.map((p, i) => (i < k ? [p[0], p[1], p[2], p[3], '松高'] : p)))).unusable;
    assert.deepEqual([dirty(n / 100), dirty(n / 100 + 1)], [false, true], `${n} 筆`);
  }
  // 規格的 geo-bad 示範：40 筆裡 2 筆在廈門、1 筆是招攬文字
  const bad40 = validatePlaces(docOf([...rowsOf('a', 37), ['a', 'n9001', 2448000, 11809000, ''], spam, ['a', 'n9004', 2448000, 11809000, '']], { fixture: true, license: 'none', attribution: '示範用的虛構店點' }), { channels: CH });
  assert.deepEqual([bad40.structural, bad40.badRows.length, bad40.unusable], [false, 3, true]);
  // 各種壞掉的列；一筆有好幾個問題也只算一則
  const one = (row) => validatePlaces(docOf([...rowsOf('a', 299), row]));
  const kinds = {
    欄位數: ['a', 'n9001', 2500000, 12150000], 多一欄: ['a', 'n9001', 2500000, 12150000, '', 1], 不是陣列: { ch: 'a' }, 通路格式: ['A', 'n9001', 2500000, 12150000, ''],
    來源元素格式: ['a', 'q1', 2500000, 12150000, ''], 座標不是整數: ['a', 'n9001', 25.0, 121.5, ''], 座標是字串: ['a', 'n9001', '2500000', '12150000', ''],
    門市名不是字串: ['a', 'n9001', 2500000, 12150000, null], 門市名帶標籤: ['a', 'n9001', 2500000, 12150000, '<b>店'], 門市名前後有空白: ['a', 'n9001', 2500000, 12150000, ' 松高店 '],
    來源元素重複: ['a', 'n299', 2500000, 12150000, ''], 好幾個問題: ['a', 'n9001', 2448000, 11809000, '加我line店'],
  };
  for (const [name, row] of Object.entries(kinds)) {
    const k = one(row);
    assert.deepEqual([k.errors.length, k.badRows, k.structural, k.unusable, k.places.length], [1, [299], false, false, 299], name);
  }
  assert.match(one(kinds.好幾個問題).errors[0], /座標不在台灣、門市名不合規則/);
  // 同一來源元素出現在兩個通路也算重複（一個元素只會屬於一個通路）
  const twice = validatePlaces(docOf([...rowsOf('a', 300), ['b', 'n1', 2500000, 12150000, '']]));
  assert.deepEqual([twice.badRows, twice.structural], [[300], false]);
  assert.match(twice.errors[0], /來源元素重複/);
  // 人工新增的點（x 開頭）是合法的來源元素
  assert.deepEqual(validatePlaces(docOf([['taipei101', 'x1', 2503400, 12156450, '購物中心']])).errors, []);
});

test('validatePlaces：v、排序、筆數不符等結構性錯誤 → 整份不可用', () => {
  const places = rowsOf('a', 200);
  const st = (doc, ctx) => { const r = validatePlaces(doc, ctx); assert.equal(r.unusable, true); assert.deepEqual(r.places, []); return r; };
  assert.equal(st(docOf(places, { v: 2 })).structural, true);
  assert.match(st(docOf(places, { v: 2 })).errors[0], /v 必須是 1/);
  // 排序：只報一次，而且不算進壞掉的列
  const swapped = [...places.slice(0, 50), places[51], places[50], ...places.slice(52)];
  const order = st(docOf(swapped));
  assert.deepEqual([order.structural, order.badRows, order.errors.length], [true, [], 1]);
  assert.match(order.errors[0], /排序不對/);
  assert.equal(st(docOf([...places].reverse())).errors.length, 1);
  assert.equal(st(docOf([...rowsOf('b', 3), ...rowsOf('a', 3, 10)])).structural, true, '通路 id 也要升冪');
  // meta.total 與筆數不符（有給 meta 才檢查）
  assert.equal(validatePlaces(docOf(places), { meta: { v: 1, total: 200 } }).unusable, false);
  assert.match(st(docOf(places), { meta: { v: 1, total: 199 } }).errors[0], /total（199）.*200 筆不符/);
  assert.equal(st(docOf(places), { meta: null }).structural, true);
  assert.equal(st(docOf(places), { meta: {} }).structural, true);
  // 檔頭
  for (const patch of [{ fixture: 'no' }, { license: 'MIT' }, { attribution: '某某圖資' }, { generatedAt: '2026/12/24' }, { generatedAt: '2026-13-45' }, { osmBase: 'yesterday' }, { places: 'x' }, { places: undefined }]) {
    assert.equal(st(docOf(places, patch)).structural, true, JSON.stringify(patch));
  }
  // 示範資料不可以掛 OpenStreetMap 的名字；真實資料不可以沒有授權與出處
  assert.equal(st(docOf(places, { fixture: true })).structural, true);
  assert.equal(st(docOf(places, { fixture: true, license: 'none' })).structural, true);
  assert.equal(st(docOf(places, { license: 'none', attribution: '示範用的虛構店點' })).structural, true);
  assert.equal(validatePlaces(docOf(places, { fixture: true, license: 'none', attribution: '示範用的虛構店點', osmBase: null })).unusable, false);
  for (const doc of [null, undefined, [], 'x', 42]) assert.deepEqual([st(doc).structural, st(doc).total], [true, 0]);
  // 結構性錯誤排在前面，之後才是每筆壞資料
  const mixed = validatePlaces(docOf([...places, ['a', 'n9001', 2448000, 11809000, '']], { v: 3 }));
  assert.match(mixed.errors[0], /v 必須是 1/);
  assert.match(mixed.errors[1], /第 201 筆/);
  assert.deepEqual([mixed.badRows, mixed.structural, mixed.unusable], [[200], true, true]);
  // 政策性過濾照樣回報（建置在嚴格模式中止前仍然印得出通路的狀況）
  assert.deepEqual([...validatePlaces(docOf(rowsOf('gone', 3), { v: 2 }), { channels: CH }).skipChannels], ['gone']);
});

test('validatePlaces 與 validatePlacesDoc：第一版管線寫出的門市名（沒有結尾字）只有過渡期的舊介面讀得進去', () => {
  const v1 = docOf([['a', 'n1', 2500000, 12150000, '松高'], ['a', 'n2', 2500001, 12150001, '景美店'], ['a', 'n3', 2500002, 12150002, '台中永福餐廳']]);
  assert.deepEqual(validatePlacesDoc(v1), []);
  const strict = validatePlaces(v1);
  assert.deepEqual([strict.badRows, strict.unusable], [[0, 2], true]);
  // scrubBranches：把不合正面表列的門市名清成空字串，座標與通路不動，不改動輸入
  const before = JSON.stringify(v1.places);
  const s = scrubBranches(v1.places);
  assert.equal(s.blanked, 2);
  assert.deepEqual(s.places, [['a', 'n1', 2500000, 12150000, ''], ['a', 'n2', 2500001, 12150001, '景美店'], ['a', 'n3', 2500002, 12150002, '']]);
  assert.equal(JSON.stringify(v1.places), before);
  assert.deepEqual(validatePlaces(docOf(s.places)).errors, []);
  assert.equal(serialize(docOf(s.places)), serialize(docOf(scrubBranches(s.places).places)), '再清一次不會變');
  assert.deepEqual(scrubBranches([['a', 'n1', 1, 2, ' 松高店 '], ['a', 'n2', 1, 2, null]]), { places: [['a', 'n1', 1, 2, ''], ['a', 'n2', 1, 2, '']], blanked: 2 });
  assert.deepEqual(scrubBranches(undefined), { places: [], blanked: 0 });
});

test('validateMeta：第二版的 pending 與 areasChecked 是選填，有出現才檢查格式', () => {
  const doc = docOf(rowsOf('a', 3));
  const meta = { v: 1, generatedAt: TODAY, osmBase: null, total: 3, channels: { a: { count: 3, fetchedAt: TODAY, carried: false } } };
  assert.deepEqual(validateMeta(meta, doc), []);
  assert.deepEqual(validateMeta({ ...meta, areasChecked: true, pending: [] }, doc), []);
  assert.deepEqual(validateMeta({ ...meta, areasChecked: false, pending: [['familymart', 'n222', 2503500, 12156600, '市府二店', '2026-12-28'], ['a', 'w5', 2503500, 12156600, '', TODAY]] }, doc), []);
  assert.ok(validateMeta({ ...meta, areasChecked: 'yes' }, doc).length > 0);
  assert.ok(validateMeta({ ...meta, pending: {} }, doc).length > 0);
  for (const row of [['a', 'n1', 2503500, 12156600, '市府二店'], ['a', 'n1', 2503500, 12156600, '市府二店', '12/28'], ['a', 'n1', 2448000, 11809000, '', TODAY], ['a', 'n1', 2503500, 12156600, '加我line店', TODAY], ['a', 'q1', 2503500, 12156600, '', TODAY]]) {
    assert.equal(validateMeta({ ...meta, pending: [row] }, doc).length, 1, JSON.stringify(row));
  }
});

test('validateAreas 與 validAreaName：種子與管線產生的地名表', () => {
  const seed = { v: 1, src: 'seed', areas: [
    { id: 'taipei-main-station', name: '台北車站', group: '台北市', lat: 25.05, lng: 121.52, kind: 'station' },
    { id: 'kaohsiung-city', name: '高雄市政府', group: '高雄市', lat: 22.62, lng: 120.31, kind: 'city' },
    { id: 'hsr-zuoying', name: '高鐵左營站', group: '高雄市', lat: 22.69, lng: 120.31, kind: 'station' },
    { id: 'lienchiang-county', name: '連江縣政府（南竿）', group: '連江縣', lat: 26.16, lng: 119.95, kind: 'city' },
  ] };
  assert.deepEqual(validateAreas(seed, { label: 'areas.seed.json' }), []);
  const osm = { v: 1, src: 'osm', areas: [...seed.areas, { id: 'd-123', name: '板橋區', group: '新北市', lat: 25.011, lng: 121.462, kind: 'district' }, { id: 'd-124', name: '東區', group: '台中市', lat: 24.137, lng: 120.697, kind: 'district' }] };
  assert.deepEqual(validateAreas(osm), []);
  const bad = (doc, re) => { const e = validateAreas(doc); assert.ok(e.length > 0, JSON.stringify(doc).slice(0, 80)); if (re) assert.match(e.join('\n'), re); };
  const withArea = (a, src = 'seed') => ({ v: 1, src, areas: [seed.areas[0], a] });
  bad({ v: 1, src: 'seed', areas: seed.areas.slice(1) }, /必須包含 taipei-main-station/);
  bad({ v: 1, src: 'seed', areas: [seed.areas[0], seed.areas[0]] }, /id 重複/);
  bad(withArea({ ...seed.areas[1], id: 'Kaohsiung' }), /id 格式錯誤/);
  bad(withArea({ ...seed.areas[1], kind: 'village' }), /kind/);
  bad(withArea({ ...seed.areas[1], group: '高雄' }), /group/);
  bad(withArea({ ...seed.areas[1], lat: 24.48, lng: 118.09 }), /座標不在台灣/);
  bad(withArea({ ...seed.areas[1], lat: '22.62' }), /座標不在台灣/);
  bad(withArea({ ...seed.areas[1], name: '<b>高雄</b>' }), /name/);
  bad(withArea({ ...seed.areas[1], name: '加我line領優惠' }), /name/);
  bad(withArea({ id: 'd-1', name: '某某商圈', group: '台北市', lat: 25.05, lng: 121.52, kind: 'district' }, 'osm'), /鄉鎮市區地名/);
  bad(withArea({ id: 'd-1', name: '賴厝區', group: '台北市', lat: 25.05, lng: 121.52, kind: 'district' }, 'osm'), /鄉鎮市區地名/);
  bad({ v: 1, src: 'web', areas: seed.areas }, /src/);
  bad({ v: 2, src: 'seed', areas: seed.areas }, /v 必須是 1/);
  bad({ v: 1, src: 'seed', areas: 'x' }, /areas 必須是陣列/);
  bad(null);
  assert.match(validateAreas({ v: 1, src: 'seed', areas: [] }, { label: 'areas.seed.json' })[0], /^areas\.seed\.json: /);
  // 鄉鎮市區的名稱規則
  for (const s of ['板橋區', '中正區', '東區', '太麻里鄉', '竹北市', '阿里山鄉', '那瑪夏區', '三地門鄉', '頭份市', '羅東鎮']) assert.equal(validAreaName(s), true, s);
  for (const s of ['板橋', '區', 'Banqiao區', '板橋 區', '台北車站', '優惠鎮', '賴厝鄉', '一二三四五六區', '', null, 42]) assert.equal(validAreaName(s), false, String(s));
});

// ---- 查詢 ----

test('查詢：每個通路的 types 都被它那一批查詢涵蓋；語法固定的部分都在', () => {
  assert.deepEqual(BATCHES.map((b) => b.id), BATCH_IDS);
  for (const b of brands) {
    const batch = BATCHES.find((x) => x.id === b.batch);
    for (const t of b.types) {
      const [k, v] = t.split('=');
      assert.ok(batch.parts.some((p) => p.tag[0] === k && new RegExp(p.tag[1]).test(v)), `${b.channel} 的 ${t} 不在第 ${b.batch} 批的查詢裡`);
    }
  }
  for (const batch of BATCHES) {
    const q = buildQuery(batch, brands);
    const lines = q.split('\n');
    assert.equal(lines[0], '[out:json][timeout:180][maxsize:268435456];');
    assert.equal(lines[1], AREA);
    assert.equal(AREA, 'area["ISO3166-1"="TW"][admin_level=2]->.tw;');
    assert.equal(lines.at(-1), 'out tags center;');
    const st = batchStatements(batch, brands);
    assert.ok(st.length >= 1 && st.length <= 12);
    for (const s of st) {
      assert.match(s, /^nwr\["[a-z]+"~"\^[^"\\]+\$"\](\["[a-z:]+"~"[^"\\]+"(,i)?\])?\(area\.tw\);$/u, s);
      assert.ok(!s.includes('\n'));
    }
    assert.ok(Buffer.byteLength(q) < 4000);
  }
  assert.ok(buildQuery(BATCHES[5], brands).includes('["brand:wikidata"~"^(Q38076|Q37158|Q96390921|Q524757|Q1204169)$"]'));
  assert.deepEqual(batchStatements(BATCHES[0], brands), ['nwr["shop"~"^convenience$"](area.tw);']);
});

test('查詢：實測過的標記方式都選得到（商場裡的全聯、標成超商的家樂福、標成超市的寶雅、只有名稱的星巴克）', () => {
  const sel = (id, tags) => batchSelects(BATCHES.find((b) => b.id === id), brands, { type: 'node', id: 1, tags });
  assert.ok(sel('B', { shop: 'mall', name: '全聯福利中心' }));
  assert.ok(sel('B', { shop: 'department_store', name: '家樂福' }));
  assert.ok(sel('B', { shop: 'convenience', name: '家樂福超市' }));
  assert.ok(sel('B', { shop: 'convenience', brand: 'Carrefour Market' }));
  assert.ok(sel('B', { shop: 'variety_store', 'brand:wikidata': 'Q15914017' }));
  assert.ok(!sel('B', { shop: 'convenience', name: '7-ELEVEN' }));
  assert.ok(sel('C', { shop: 'supermarket', name: '寶雅' }));
  assert.ok(sel('C', { amenity: 'pharmacy', brand: 'Watsons' }));
  assert.ok(!sel('C', { amenity: 'pharmacy', name: '丁丁藥局' }));
  assert.ok(sel('D', { shop: 'mall', name: '台北101購物中心' }));
  assert.ok(sel('F', { amenity: 'cafe', name: '星巴克' }));
  assert.ok(sel('F', { amenity: 'restaurant', 'brand:wikidata': 'Q38076' }));
  assert.ok(!sel('F', { amenity: 'cafe', name: '巷口咖啡' }));
  // 示範資料裡會被收進快照的元素，都至少被它那個通路的那一批選到
  const r = toPlaces(fixtureElements, brands, overrides, { today: TODAY });
  for (const p of r.places) {
    const batch = BATCHES.find((b) => b.id === brand(p[0]).batch);
    assert.ok(batchSelects(batch, brands, byRef.get(p[1])), `${p[1]} 沒被第 ${batch.id} 批選到`);
  }
});

test('userAgent 與 parseUrls：只接受安全的值', () => {
  assert.equal(userAgent(), 'shengqian-luopan-geo/1.0');
  assert.equal(userAgent('https://github.com/example/repo'), 'shengqian-luopan-geo/1.0 (+https://github.com/example/repo)');
  assert.equal(userAgent('ops@example.com'), 'shengqian-luopan-geo/1.0 (+ops@example.com)');
  assert.equal(userAgent('x\r\nHost: evil'), 'shengqian-luopan-geo/1.0', '不可以夾帶換行');
  assert.equal(userAgent('javascript:alert(1)'), 'shengqian-luopan-geo/1.0');
  assert.deepEqual(parseUrls(''), []);
  assert.deepEqual(parseUrls(' https://a.example/api/interpreter , https://b.example/api/interpreter,https://a.example/api/interpreter '), ['https://a.example/api/interpreter', 'https://b.example/api/interpreter']);
  assert.deepEqual(parseUrls('http://127.0.0.1:4273/api'), ['http://127.0.0.1:4273/api']);
  assert.throws(() => parseUrls('http://overpass.example/api'), /https/);
  assert.throws(() => parseUrls('file:///etc/passwd'));
  assert.throws(() => parseUrls('https://user:pw@a.example/'));
  assert.throws(() => parseUrls('not a url'));
});

// ---- 離線重播（命令列） ----

test('--from-dir：示範資料跑得出快照；跑兩次逐位元相同；fixture 標記帶到輸出', () => {
  const out = tmp();
  try {
    const first = cli([`--from-dir=${FIX}`, `--out=${out}`, `--report=${join(out, 'report.md')}`]);
    assert.equal(first.status, 0, first.stderr + first.stdout);
    const text = readFileSync(join(out, 'places.json'), 'utf8');
    const metaText = readFileSync(join(out, 'meta.json'), 'utf8');
    const doc = JSON.parse(text);
    const meta = JSON.parse(metaText);
    assert.equal(doc.fixture, true);
    assert.deepEqual([doc.license, doc.attribution], ['none', '示範用的虛構店點'], '示範資料不掛 OpenStreetMap 的名字');
    assert.ok(!text.includes('OpenStreetMap'));
    const strict = validatePlaces(doc, { channels, meta });
    assert.deepEqual([strict.errors, strict.warnings, strict.unusable, strict.places.length], [[], [], false, 121], '輸出通過 validatePlaces()');
    assert.equal(doc.generatedAt, TODAY);
    assert.equal(doc.osmBase, '2026-12-24T02:58:17Z');
    assert.equal(doc.places.length, 121);
    assert.deepEqual(validatePlacesDoc(doc, { channelIds: brands.map((b) => b.channel) }), []);
    assert.deepEqual(validateMeta(meta, doc), []);
    assert.ok(Object.values(meta.channels).every((c) => c.carried === false && c.fetchedAt === TODAY));
    assert.deepEqual(readdirSync(out).sort(), ['meta.json', 'places.json', 'report.md'], '不留暫存檔');
    const report = readFileSync(join(out, 'report.md'), 'utf8');
    assert.match(report, /已寫入 121 筆/);
    assert.match(report, /`n99000000000004`/, '報告列出被台灣範圍擋掉的元素');
    assert.match(report, /`そごう`/, '報告列出沒比對到的名稱');
    assert.ok(!report.includes('<script'), '報告不可以原樣帶出標籤');
    assert.match(first.stdout, /needs_attention=false changed=true aborted=false/);
    const mtime = statSync(join(out, 'places.json')).mtimeMs;
    const second = cli([`--from-dir=${FIX}`, `--out=${out}`]);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /資料沒有變動/);
    assert.equal(readFileSync(join(out, 'places.json'), 'utf8'), text);
    assert.equal(readFileSync(join(out, 'meta.json'), 'utf8'), metaText);
    assert.equal(statSync(join(out, 'places.json')).mtimeMs, mtime);
    // 換一個資料夾重跑，內容逐位元相同
    const out2 = tmp();
    try {
      assert.equal(cli([`--from-dir=${FIX}`, `--out=${out2}`]).status, 0);
      assert.equal(readFileSync(join(out2, 'places.json'), 'utf8'), text);
      assert.equal(readFileSync(join(out2, 'meta.json'), 'utf8'), metaText);
    } finally { rmSync(out2, { recursive: true, force: true }); }
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('--from-dir：缺一批（或那一批是 remark 回應）時那一批的通路沿用舊資料，並標記需要注意', () => {
  const out = tmp();
  const dir = tmp();
  const ghOut = join(out, 'gh-output.txt');
  try {
    assert.equal(cli([`--from-dir=${FIX}`, `--out=${out}`], { BUILD_DATE: '2026-12-17' }).status, 0);
    const before = JSON.parse(readFileSync(join(out, 'places.json'), 'utf8'));
    for (const id of BATCH_IDS) if (id !== 'A') cpSync(join(FIX, `${id}.json`), join(dir, `${id}.json`));
    for (const variant of ['missing', 'remark', 'not-json']) {
      if (variant === 'remark') cpSync(join(FIX, 'remark.json'), join(dir, 'A.json'));
      if (variant === 'not-json') writeFileSync(join(dir, 'A.json'), '<html><body>502 Bad Gateway</body></html>');
      writeFileSync(ghOut, '');
      const res = cli([`--from-dir=${dir}`, `--out=${out}`, `--report=${join(out, 'report.md')}`], { GITHUB_OUTPUT: ghOut });
      assert.equal(res.status, 0, res.stderr + res.stdout);
      const doc = JSON.parse(readFileSync(join(out, 'places.json'), 'utf8'));
      const meta = JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8'));
      assert.equal(doc.places.length, before.places.length, variant);
      assert.deepEqual(doc.places, before.places);
      assert.equal(doc.generatedAt, TODAY);
      for (const ch of ['seven-eleven', 'familymart', 'hilife', 'okmart']) assert.deepEqual(meta.channels[ch].carried && meta.channels[ch].fetchedAt, '2026-12-17', `${variant} ${ch}`);
      assert.deepEqual([meta.channels.cpc.carried, meta.channels.cpc.fetchedAt], [false, TODAY]);
      assert.deepEqual(validateMeta(meta, doc), []);
      // 第一種情況寫了檔；後兩種的結果和它逐位元相同，所以不重寫
      assert.equal(readFileSync(ghOut, 'utf8'), `needs_attention=true\nchanged=${variant === 'missing'}\naborted=false\n`);
      assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /第 A 批失敗/);
    }
    // 再跑一次：A 批還是失敗，沿用的日期不可以被洗成今天
    const again = cli([`--from-dir=${dir}`, `--out=${out}`], { BUILD_DATE: '2026-12-31' });
    assert.equal(again.status, 0, again.stderr);
    assert.equal(JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8')).channels['seven-eleven'].fetchedAt, '2026-12-17');
  } finally { rmSync(out, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
});

test('--from-dir：全部失敗時，有舊資料就原封不動（結束碼 0）、沒有舊資料就放棄（結束碼 2）', () => {
  const out = tmp();
  const empty = tmp();
  try {
    const none = cli([`--from-dir=${empty}`, `--out=${out}`]);
    assert.equal(none.status, 2, none.stderr + none.stdout);
    assert.match(none.stdout, /aborted=true/);
    assert.equal(existsSync(join(out, 'places.json')), false, '不寫出空的快照');
    assert.equal(cli([`--from-dir=${FIX}`, `--out=${out}`], { BUILD_DATE: '2026-12-17' }).status, 0);
    const text = readFileSync(join(out, 'places.json'), 'utf8');
    const mtime = statSync(join(out, 'places.json')).mtimeMs;
    const res = cli([`--from-dir=${empty}`, `--out=${out}`]);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stdout, /全部沿用上一份/);
    assert.match(res.stdout, /needs_attention=true changed=false aborted=false/);
    assert.equal(readFileSync(join(out, 'places.json'), 'utf8'), text);
    assert.equal(statSync(join(out, 'places.json')).mtimeMs, mtime);
  } finally { rmSync(out, { recursive: true, force: true }); rmSync(empty, { recursive: true, force: true }); }
});

/** 準備一份「上一份快照」：只有百貨批次的資料，再替幾個小通路各補幾筆假資料，讓下一輪的總量掉到 85% 以下。 */
function seedShrinkingSnapshot(out, dir) {
  cpSync(join(FIX, 'D.json'), join(dir, 'D.json'));
  assert.equal(cli([`--from-dir=${dir}`, `--out=${out}`], { BUILD_DATE: '2026-12-17' }).status, 0);
  const doc = JSON.parse(readFileSync(join(out, 'places.json'), 'utf8'));
  const extra = [];
  let id = 88000000000000;
  for (const ch of ['taipei101', 'uni-ustyle', 'mitsui', 'feds']) for (let i = 0; i < 3; i++) extra.push([ch, `n${++id}`, 2400000 + extra.length * 500, 12060000, '']);
  const places = [...doc.places, ...extra];
  const count = {};
  for (const p of places) count[p[0]] = (count[p[0]] || 0) + 1;
  const meta = { v: 1, generatedAt: '2026-12-17', osmBase: doc.osmBase, total: places.length, channels: Object.fromEntries(Object.keys(count).sort().map((ch) => [ch, { count: count[ch], fetchedAt: '2026-12-17', carried: false }])) };
  writeFileSync(join(out, 'places.json'), serialize({ ...doc, places }));
  writeFileSync(join(out, 'meta.json'), serializeMeta(meta));
  return { before: doc.places.length, seeded: places.length };
}

test('整次放棄時舊檔原封不動（內容與修改時間都不變），結束碼 2；--dry-run 不寫檔；--accept-drop 放行', () => {
  const out = tmp();
  const dir = tmp();
  const ghOut = join(out, 'gh-output.txt');
  try {
    const { before, seeded } = seedShrinkingSnapshot(out, dir);
    assert.ok(before < Math.ceil(seeded * 0.85), '這個情境要能觸發總量檢查');
    const text = readFileSync(join(out, 'places.json'), 'utf8');
    const metaText = readFileSync(join(out, 'meta.json'), 'utf8');
    const mtime = statSync(join(out, 'places.json')).mtimeMs;
    writeFileSync(ghOut, '');
    const res = cli([`--from-dir=${dir}`, `--out=${out}`, `--report=${join(out, 'report.md')}`], { GITHUB_OUTPUT: ghOut });
    assert.equal(res.status, 2, res.stderr + res.stdout);
    assert.match(res.stdout, /85%/);
    assert.equal(readFileSync(join(out, 'places.json'), 'utf8'), text);
    assert.equal(readFileSync(join(out, 'meta.json'), 'utf8'), metaText);
    assert.equal(statSync(join(out, 'places.json')).mtimeMs, mtime);
    assert.equal(readFileSync(ghOut, 'utf8'), 'needs_attention=true\nchanged=false\naborted=true\n');
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /整次放棄/);
    assert.deepEqual(readdirSync(out).filter((f) => f.includes('tmp')), []);
    // 放行那幾個通路：收下新資料；先用 --dry-run 看結果，確定不寫檔
    const accept = '--accept-drop=taipei101,uni-ustyle,mitsui,feds';
    const dry = cli([`--from-dir=${dir}`, `--out=${out}`, accept, '--dry-run']);
    assert.equal(dry.status, 0, dry.stderr + dry.stdout);
    assert.match(dry.stdout, /dry-run：會寫入/);
    assert.match(dry.stdout, /changed=false/);
    assert.equal(readFileSync(join(out, 'places.json'), 'utf8'), text);
    assert.equal(statSync(join(out, 'places.json')).mtimeMs, mtime);
    // 工作流程是用環境變數傳這兩個值
    const viaEnv = cli([`--from-dir=${dir}`, `--out=${out}`], { GEO_ACCEPT_DROP: 'taipei101,uni-ustyle,mitsui,feds', GEO_DRY_RUN: 'true' });
    assert.equal(viaEnv.status, 0, viaEnv.stderr);
    assert.match(viaEnv.stdout, /dry-run：會寫入/);
    const ok = cli([`--from-dir=${dir}`, `--out=${out}`, accept]);
    assert.equal(ok.status, 0, ok.stderr + ok.stdout);
    assert.equal(JSON.parse(readFileSync(join(out, 'places.json'), 'utf8')).places.length, before);
  } finally { rmSync(out, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
});

test('命令列：參數錯誤、放行不存在的通路、把示範資料寫進 data/geo 都以結束碼 1 中止，不寫檔', () => {
  const out = tmp();
  try {
    for (const args of [['--no-such-flag'], ['--accept-drop=Seven Eleven;rm'], ['--accept-drop=no-such-channel'], ['--out'], ['positional']]) {
      const res = cli([`--from-dir=${FIX}`, `--out=${out}`, ...args]);
      assert.equal(res.status, 1, `${args.join(' ')}：${res.stdout}`);
      assert.match(res.stderr, /店點管線中止/);
    }
    assert.equal(existsSync(join(out, 'places.json')), false);
    const before = existsSync(join(root, 'data/geo/places.json')) ? readFileSync(join(root, 'data/geo/places.json'), 'utf8') : null;
    const res = cli([`--from-dir=${FIX}`, '--dry-run']); // 預設輸出就是 repo 的 data/geo
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, /示範資料/);
    const after = existsSync(join(root, 'data/geo/places.json')) ? readFileSync(join(root, 'data/geo/places.json'), 'utf8') : null;
    assert.equal(after, before);
    // 設定檔有錯就不跑
    const cfg = join(out, 'cfg');
    mkdirSync(cfg);
    writeFileSync(join(cfg, 'brands.json'), JSON.stringify({ v: 1, brands: [{ ...brands[0], names: ['7-ELEVEN'] }] }));
    const bad = cli([`--from-dir=${FIX}`, `--out=${out}`, `--config-dir=${cfg}`]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /設定檔有誤/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('readBatchesFromDir 與 buildReport：報告裡的外部文字都放在行內程式碼，危險字元換掉', () => {
  const batches = readBatchesFromDir(FIX, () => {});
  assert.ok(BATCH_IDS.every((id) => batches[id].ok && batches[id].fixture === true));
  const evil = node(77, { shop: 'convenience', name: '壞名字 `|<img src=x onerror=alert(1)> @everyone [連結](https://evil.example)\n# 標題' });
  const result = toPlaces([evil], brands, {}, { today: TODAY });
  const report = buildReport({
    today: TODAY, mode: '測試', dryRun: true, outcome: '測試', batches, BATCHES, brands, prevCounts: new Map(), prevTotal: 0, matchedCounts: new Map(), result,
    gated: null, unmatchedByBatch: new Map([['A', result.unmatched]]), stale: [], osmBase: null, outDir: '/tmp/x',
  });
  const line = report.split('\n').find((l) => l.includes('壞名字'));
  assert.ok(line, '報告要列出沒比對到的名稱');
  assert.match(line, /^`壞名字 [^`]*`×1$/u);
  assert.ok(!/[<>|]/.test(line));
  assert.ok(!report.includes('\n# 標題'));
});

// ---- 連線（本機假伺服器） ----

/** 啟動假的 Overpass。handler(req, body, n) 回傳 { status, headers, body } 或 'hang'（不回應）。 */
async function fakeOverpass(handler) {
  const hits = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      hits.push({ method: req.method, url: req.url, headers: req.headers, body });
      const r = handler(req, body, hits.length);
      if (r === 'hang') return;
      res.writeHead(r.status || 200, { 'content-type': 'application/json', ...(r.headers || {}) });
      res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}/api/interpreter`, hits, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}
const okBody = (elements, base = '2026-12-24T02:58:17Z') => ({ version: 0.6, osm3s: { timestamp_osm_base: base }, elements });
const NOW = () => Date.parse('2026-12-24T04:00:00Z');
const quiet = (waits = []) => ({ sleep: async (ms) => { waits.push(ms); }, log: () => {}, now: NOW });
const A = BATCHES[0];

test('連線：成功時送出的是 POST、表單編碼的 data=、自訂 User-Agent', async () => {
  const s = await fakeOverpass(() => ({ body: okBody([el('n2326369629')]) }));
  try {
    const query = buildQuery(A, brands);
    const r = await requestOverpass(s.url, query, { ua: userAgent('https://example.com/repo') });
    assert.equal(r.kind, 'ok');
    assert.equal(r.status, 200);
    assert.equal(r.elements.length, 1);
    assert.equal(r.osmBase, '2026-12-24T02:58:17Z');
    assert.ok(r.bytes > 0 && r.ms >= 0);
    const hit = s.hits[0];
    assert.equal(hit.method, 'POST');
    assert.equal(hit.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.equal(hit.headers['user-agent'], 'shengqian-luopan-geo/1.0 (+https://example.com/repo)');
    assert.ok(hit.body.startsWith('data='));
    assert.equal(decodeURIComponent(hit.body.slice(5)), query);
    const waits = [];
    const b = await fetchBatch(A, query, { urls: [s.url], ...quiet(waits) });
    assert.equal(b.ok, true);
    assert.equal(b.attempts.length, 1);
    assert.deepEqual(waits, []);
    assert.equal(b.endpoint, s.url);
  } finally { await s.close(); }
});

test('連線：429 依 Retry-After 等待後重試；沒有 Retry-After 就等 60 秒 × 次數', async () => {
  const s = await fakeOverpass((req, body, n) => (n === 1 ? { status: 429, headers: { 'retry-after': '7' }, body: 'Too Many Requests' } : n === 2 ? { status: 429, body: 'rate_limited' } : { body: okBody([]) }));
  try {
    const waits = [];
    const logs = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], ...quiet(waits), log: (l) => logs.push(l) });
    assert.equal(b.ok, true);
    assert.deepEqual(b.attempts.map((a) => [a.kind, a.status]), [['http', 429], ['http', 429], ['ok', 200]]);
    assert.deepEqual(waits, [7000, 120000]);
    assert.ok(logs.some((l) => l.includes('HTTP 429') && l.includes('Retry-After 7 秒')), '記錄要看得出狀態碼');
    assert.ok(logs.some((l) => l.includes(s.url)), '記錄要看得出端點');
    assert.ok(logs.some((l) => /（\d+\.\d 秒）/.test(l)), '記錄要看得出耗時');
    assert.ok(logs.some((l) => l.includes('0 個元素')), '記錄要看得出筆數');
  } finally { await s.close(); }
});

test('連線：一直 429 最多試 4 次就放棄；Retry-After 太長以 300 秒為上限', async () => {
  const s = await fakeOverpass(() => ({ status: 429, headers: { 'retry-after': '86400' }, body: 'x' }));
  try {
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], ...quiet(waits) });
    assert.equal(b.ok, false);
    assert.equal(s.hits.length, 4);
    assert.deepEqual(waits, [300000, 300000, 300000]);
    assert.match(b.error, /HTTP 429/);
    assert.deepEqual(b.elements, []);
  } finally { await s.close(); }
});

test('連線：200 但帶 remark 算失敗（不可以當成 0 筆）', async () => {
  const remark = readJson(join(FIX, 'remark.json'));
  const s = await fakeOverpass((req, body, n) => (n <= 2 ? { body: remark } : { body: okBody([el('n2326369629')]) }));
  try {
    const one = await requestOverpass(s.url, 'q');
    assert.equal(one.kind, 'remark');
    assert.match(one.detail, /timed out/);
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], ...quiet(waits) });
    assert.deepEqual(b.attempts.map((a) => a.kind), ['remark', 'ok']);
    assert.deepEqual(waits, [60000]);
    assert.equal(b.elements.length, 1);
  } finally { await s.close(); }
  const always = await fakeOverpass(() => ({ body: remark }));
  try {
    const b = await fetchBatch(A, 'q', { urls: [always.url], ...quiet() });
    assert.equal(b.ok, false);
    assert.equal(always.hits.length, 4);
    assert.match(b.error, /remark/);
  } finally { await always.close(); }
});

test('連線：200 但不是 JSON、或沒有 elements 陣列，都算失敗', async () => {
  const pages = ['<html><body><h1>504 Gateway Time-out</h1><script>x()</script></body></html>', '{"version":0.6', JSON.stringify({ version: 0.6 }), JSON.stringify([1, 2]), JSON.stringify({ elements: 'many' })];
  const s = await fakeOverpass((req, body, n) => ({ headers: { 'content-type': 'text/html' }, body: pages[(n - 1) % pages.length] }));
  try {
    for (const p of pages) {
      const r = await requestOverpass(s.url, 'q');
      assert.equal(r.kind, 'not-json', p);
      assert.ok(!r.detail.includes('<'), '錯誤訊息不帶出標籤');
    }
    const b = await fetchBatch(A, 'q', { urls: [s.url], maxAttempts: 2, ...quiet() });
    assert.equal(b.ok, false);
    assert.match(b.error, /不是預期的 JSON/);
  } finally { await s.close(); }
});

test('連線：伺服器不回應時用戶端逾時，之後重試', async () => {
  const s = await fakeOverpass((req, body, n) => (n === 1 ? 'hang' : { body: okBody([]) }));
  try {
    const t0 = Date.now();
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], timeoutMs: 300, sleep: async (ms) => { waits.push(ms); }, log: () => {} });
    assert.ok(Date.now() - t0 < 5000);
    assert.deepEqual(b.attempts.map((a) => a.kind), ['timeout', 'ok']);
    assert.deepEqual(waits, [60000]);
    assert.equal(b.ok, true);
  } finally { await s.close(); }
});

test('連線：連不上、503、504 會重試；400 是查詢寫錯，不重試', async () => {
  const dead = await fakeOverpass(() => ({ body: okBody([]) }));
  const deadUrl = dead.url;
  await dead.close(); // 這個埠現在沒有人在聽
  const net = await requestOverpass(deadUrl, 'q');
  assert.equal(net.kind, 'network');
  assert.ok(net.detail.length > 0);
  const s = await fakeOverpass((req, body, n) => (n === 1 ? { status: 503, body: 'busy' } : n === 2 ? { status: 504, body: '<html>Gateway Timeout</html>' } : { body: okBody([]) }));
  try {
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], ...quiet(waits) });
    assert.deepEqual(b.attempts.map((a) => a.status), [503, 504, 200]);
    assert.deepEqual(waits, [60000, 120000]);
  } finally { await s.close(); }
  const bad = await fakeOverpass(() => ({ status: 400, body: '<p>Error: line 3: parse error: Unknown type "nwrr"</p>' }));
  try {
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [bad.url], ...quiet(waits) });
    assert.equal(b.ok, false);
    assert.equal(bad.hits.length, 1);
    assert.deepEqual(waits, []);
    assert.match(b.error, /HTTP 400/);
    assert.match(b.error, /parse error/);
  } finally { await bad.close(); }
});

test('連線：端點輪替。第一個端點失敗就換下一個（不必等冷卻時間），成功的端點留給下一批先用', async () => {
  const down = await fakeOverpass(() => ({ status: 503, body: 'down' }));
  const up = await fakeOverpass((req, body) => {
    const q = decodeURIComponent(body.slice(5));
    const batch = BATCHES.find((b) => buildQuery(b, brands) === q);
    return { body: readFileSync(join(FIX, `${batch.id}.json`), 'utf8') };
  });
  try {
    const waits = [];
    const b = await fetchBatch(A, buildQuery(A, brands), { urls: [down.url, up.url], ...quiet(waits) });
    assert.equal(b.ok, true);
    assert.deepEqual(b.attempts.map((a) => a.url), [down.url, up.url]);
    assert.deepEqual(waits, [5000]);
    assert.equal(b.endpoint, up.url);
    assert.equal(b.index, 1);
    // 整輪六批：第一批換到第二個端點之後，後面五批都直接用它
    down.hits.length = 0;
    up.hits.length = 0;
    const all = await fetchAll(brands, { urls: [down.url, up.url], batchPauseMs: 15000, ...quiet(waits) });
    assert.ok(BATCH_IDS.every((id) => all[id].ok));
    assert.equal(down.hits.length, 1);
    assert.equal(up.hits.length, 6);
    assert.equal(all.A.elements.length, readJson(join(FIX, 'A.json')).elements.length);
    assert.equal(waits.filter((w) => w === 15000).length, 5, '兩批之間各等 15 秒');
  } finally { await down.close(); await up.close(); }
  // 兩個端點都壞：輪流各試兩次後放棄
  const d1 = await fakeOverpass(() => ({ status: 503, body: 'x' }));
  const d2 = await fakeOverpass(() => ({ status: 504, body: 'x' }));
  try {
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [d1.url, d2.url], ...quiet(waits) });
    assert.equal(b.ok, false);
    assert.deepEqual(b.attempts.map((a) => a.status), [503, 504, 503, 504]);
    assert.deepEqual(waits, [5000, 120000, 180000]);
  } finally { await d1.close(); await d2.close(); }
});

test('連線：鏡像的資料時間落後超過 3 天就換下一個端點；都落後就用最新的那一份並標記', async () => {
  const stale = await fakeOverpass(() => ({ body: okBody([el('n2326369629')], '2026-12-10T00:00:00Z') }));
  const fresh = await fakeOverpass(() => ({ body: okBody([el('n2326369629'), el('n2418982087')], '2026-12-24T02:00:00Z') }));
  const older = await fakeOverpass(() => ({ body: okBody([], '2026-12-01T00:00:00Z') }));
  try {
    const b = await fetchBatch(A, 'q', { urls: [stale.url, fresh.url], ...quiet() });
    assert.equal(b.ok, true);
    assert.equal(b.stale, false);
    assert.equal(b.endpoint, fresh.url);
    assert.equal(b.elements.length, 2);
    stale.hits.length = 0;
    const both = await fetchBatch(A, 'q', { urls: [older.url, stale.url], ...quiet() });
    assert.equal(both.ok, true);
    assert.equal(both.stale, true);
    assert.equal(both.osmBase, '2026-12-10T00:00:00Z');
    assert.equal(both.endpoint, stale.url);
    assert.equal(older.hits.length + stale.hits.length, 2, '每個端點只問一次');
    const only = await fetchBatch(A, 'q', { urls: [stale.url], ...quiet() });
    assert.equal(only.stale, true);
    assert.equal(only.attempts.length, 1);
  } finally { await stale.close(); await fresh.close(); await older.close(); }
});

test('連線：超過時間預算就不再嘗試（工作流程有 30 分鐘上限）', async () => {
  const s = await fakeOverpass(() => ({ status: 503, body: 'x' }));
  try {
    let t = 0;
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], deadline: 100000, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; }, log: () => {} });
    assert.equal(b.ok, false);
    assert.equal(s.hits.length, 2, '第一次失敗等 60 秒，第二次失敗後剩下的時間不夠等 120 秒');
    assert.deepEqual(waits, [60000]);
    assert.match(b.error, /時間預算/);
    const none = await fetchBatch(A, 'q', { urls: [s.url], deadline: 1000, now: () => 0, sleep: async () => {}, log: () => {} });
    assert.equal(none.attempts.length, 0);
    assert.equal(none.ok, false);
  } finally { await s.close(); }
});

test('連線整輪（main）：走假伺服器取得六批，結果和離線重播逐位元相同；其中一批一直失敗時沿用舊資料', async () => {
  const out = tmp();
  const offline = tmp();
  let failBatch = null;
  const s = await fakeOverpass((req, body) => {
    const q = decodeURIComponent(body.slice(5));
    const batch = BATCHES.find((b) => buildQuery(b, brands) === q);
    if (!batch) return { status: 400, body: 'unknown query' };
    if (batch.id === failBatch) return { body: readFileSync(join(FIX, 'remark.json'), 'utf8') };
    return { body: readFileSync(join(FIX, `${batch.id}.json`), 'utf8') };
  });
  const env = { OVERPASS_URLS: s.url, OVERPASS_CONTACT: 'https://example.com/repo', BUILD_DATE: '2026-12-17' };
  const hooks = { log: () => {}, net: { sleep: async () => {}, batchPauseMs: 0 } };
  try {
    const r = await main([`--out=${out}`, `--report=${join(out, 'report.md')}`], env, hooks);
    assert.equal(r.code, 0);
    assert.equal(r.changed, true);
    assert.equal(r.needsAttention, false);
    assert.equal(s.hits.length, 6);
    assert.ok(s.hits.every((h) => h.headers['user-agent'] === 'shengqian-luopan-geo/1.0 (+https://example.com/repo)'));
    assert.equal(cli([`--from-dir=${FIX}`, `--out=${offline}`], { BUILD_DATE: '2026-12-17' }).status, 0);
    assert.equal(readFileSync(join(out, 'places.json'), 'utf8'), readFileSync(join(offline, 'places.json'), 'utf8'));
    assert.equal(readFileSync(join(out, 'meta.json'), 'utf8'), readFileSync(join(offline, 'meta.json'), 'utf8'));
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /`127\.0\.0\.1:\d+`/);
    // 下一輪：E 批（加油）一直回 remark
    failBatch = 'E';
    s.hits.length = 0;
    const r2 = await main([`--out=${out}`], { ...env, BUILD_DATE: TODAY }, hooks);
    assert.equal(r2.code, 0);
    assert.equal(r2.needsAttention, true);
    assert.equal(s.hits.length, 5 + 4, '失敗的那一批試滿 4 次');
    const meta = JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8'));
    assert.deepEqual(meta.channels.cpc, { count: 5, fetchedAt: '2026-12-17', carried: true });
    assert.deepEqual([meta.channels['seven-eleven'].carried, meta.channels['seven-eleven'].fetchedAt], [false, TODAY]);
    assert.deepEqual(r2.gated.carried.map((c) => c.channel), ['cpc']);
  } finally { await s.close(); rmSync(out, { recursive: true, force: true }); rmSync(offline, { recursive: true, force: true }); }
});

test('連線整輪（main）：端點全部連不上而且沒有舊資料時，結束碼 2、不寫檔', async () => {
  const out = tmp();
  const dead = await fakeOverpass(() => ({ body: okBody([]) }));
  const url = dead.url;
  await dead.close();
  try {
    const r = await main([`--out=${out}`], { OVERPASS_URLS: url, BUILD_DATE: TODAY }, { log: () => {}, net: { sleep: async () => {}, batchPauseMs: 0 } });
    assert.equal(r.code, 2);
    assert.equal(r.changed, false);
    assert.equal(r.needsAttention, true);
    assert.deepEqual(readdirSync(out), []);
    await assert.rejects(main([`--out=${out}`], { OVERPASS_URLS: 'http://overpass.example/api', BUILD_DATE: TODAY }, { log: () => {} }), /https/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
