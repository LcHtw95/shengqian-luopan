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
  BAD_ROW_LIMIT, BATCH_IDS, COUNTIES, MOVE_LIMIT_M, SAME_NAME_DEDUPE_M, batchesOf, checkAreas, checkBrands, cleanBranch, dedupe, dropReason, gate, lifecycleTag, matchElement, mdSafe, namesText, norm, osmRef,
  report, scrubBranches, serialize, serializeAreas, serializeMeta, splitAreaBlocks, toAreas, toPlaces, typesOf, typesOfBatch,
  validAreaName, validOsmBase, validateAreas, validateBrands, validateMeta, validateOverrides, validatePlaces, validatePlacesDoc,
} from '../scripts/geo-match.mjs';
import {
  AREA, AREA_BATCH, BATCHES, QUERY_LEVELS, batchSelects, batchStatements, buildAreaQuery, buildQuery, checkStatus, contactIsDefault, contactOf, fetchAll, fetchBatch, main, parseStatus, parseUrls,
  readBatchesFromDir, requestOverpass, statusUrl, userAgent,
} from '../scripts/fetch-places.mjs';
import { DEFAULT_SITE_URL } from '../scripts/site-url.mjs';
import { BRANCH_ENDS, inTaiwan, norm as geoNorm, validBranch } from '../src/assets/geo.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(root, 'tests/fixtures/overpass');
const SCRIPT = join(root, 'scripts/fetch-places.mjs');
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
// 測試用的對照表與人工修正是固定的一份（tests/fixtures/overpass/config/），不讀 repo 的 data/geo：
// 實際的對照表會跟著營運調整（下架一個通路、加一筆人工修正），不可以因此讓示範資料的斷言失敗。
// 實際那一份另外有測試檢查它本身合不合規則（見「實際的 brands.json 與 overrides.json」）。
const CFG = join(FIX, 'config');
const brandsDoc = readJson(join(CFG, 'brands.json'));
const brands = brandsDoc.brands;
const overrides = readJson(join(CFG, 'overrides.json'));
const realBrandsDoc = readJson(join(root, 'data/geo/brands.json'));
const realOverrides = readJson(join(root, 'data/geo/overrides.json'));
const channels = readJson(join(root, 'data/channels.json')).channels;
const brand = (id) => brands.find((b) => b.channel === id);
const TODAY = '2026-12-24';

// 示範資料：六批合在一起，依元素編號查
const fixtureElements = BATCH_IDS.flatMap((id) => readJson(join(FIX, `${id}.json`)).elements);
const byRef = new Map(fixtureElements.map((e) => [osmRef(e), e]));
const el = (ref) => { const e = byRef.get(ref); assert.ok(e, `示範資料裡要有 ${ref}`); return e; };
const node = (id, tags, lat = 25.0478, lon = 121.517) => ({ type: 'node', id, lat, lon, tags });
const tmp = () => mkdtempSync(join(tmpdir(), 'luopan-geo-'));
/** 測試用的設定資料夾：固定的那一份 brands.json 與 overrides.json，加上指定的種子地名表（不給就沒有，管線不做地名的部分）。patch(對照表) 選填。 */
const cfgDir = (seed, patch) => {
  const d = tmp();
  for (const f of ['brands.json', 'overrides.json']) cpSync(join(CFG, f), join(d, f));
  if (patch) writeFileSync(join(d, 'brands.json'), JSON.stringify(patch(readJson(join(CFG, 'brands.json')))));
  if (seed) writeFileSync(join(d, 'areas.seed.json'), JSON.stringify(seed));
  return d;
};
const cli = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...(args.some((a) => a.startsWith('--config-dir=')) ? [] : [`--config-dir=${CFG}`]), ...args], { encoding: 'utf8', env: { ...process.env, BUILD_DATE: TODAY, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', GEO_DRY_RUN: '', GEO_ACCEPT_DROP: '', GEO_ACCEPT_NEW: '', ...env } });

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
    assert.equal(b.match, 'contains', `${id} 在對照表裡是 contains`);
    assert.equal(matchElement(dept(name), [{ ...b, match: 'prefix' }]), null, `${name}：prefix 比對不到`);
    const { match: _omit, ...noMatch } = b;
    assert.equal(matchElement(dept(name), [noMatch]), null, `${name}：省略 match 就是 prefix`);
    const m = matchElement(dept(name), brands);
    assert.deepEqual([m.channel, m.by], [id, 'name'], `${name}：用整張對照表比對得到`);
    assert.equal(matchElement(dept('某某百貨', { 'brand:zh': name }), [{ ...b, match: 'contains' }]).by, 'brand', 'brand 系列也用 contains');
  }
  // 微風與台北 101 維持 prefix：微風的 names 有單獨的「微風」兩個字，用 contains 太容易誤中
  assert.deepEqual(['breeze', 'taipei101'].map((id) => brand(id).match), [undefined, undefined]);
  assert.equal(matchElement(dept('晚風微風小舖'), brands), null);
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
  // 「餐廳」「藥局」是結尾字（麥當勞、肯德基的門市叫「○○餐廳」，康是美有「○○藥局」）；只剩通稱的不算門市名
  assert.equal(c({ name: '肯德基 台北承德餐廳' }, brand('kfc')), '台北承德餐廳');
  assert.equal(c({ name: '麥當勞', branch: '台北木柵餐廳' }, brand('mcdonalds')), '台北木柵餐廳');
  assert.equal(c({ name: '康是美 廣福藥局' }, brand('cosmed')), '廣福藥局');
  assert.equal(c({ name: '屈臣氏大藥局' }, brand('watsons')), '', '只剩通稱');
  assert.equal(c({ name: '肯德基餐廳' }, brand('kfc')), '');
  assert.equal(c({ name: '康是美藥局' }, brand('cosmed')), '');
  // 對照表有 branchSuffix 的通路（百貨）：OpenStreetMap 上只寫地名的，補上結尾字再檢查
  assert.equal(brand('breeze').branchSuffix, '店');
  assert.equal(c({ name: '微風信義' }, brand('breeze')), '信義店');
  assert.equal(c({ name: 'Mitsui Outlet Park 台中港' }, brand('mitsui')), '台中港店');
  assert.equal(c({ name: '遠東百貨 信義A13' }, brand('feds')), '信義A13店');
  assert.equal(c({ name: '新光三越', branch: '小西門' }, brand('skm')), '小西門店');
  assert.equal(c({ name: '新光三越 信義新天地A8館' }, brand('skm')), '信義新天地A8館', '本來就合規則的不動');
  assert.equal(c({ name: '微風 加我line' }, brand('breeze')), '', '補了結尾字還是要過 validBranch()');
  assert.equal(c({ name: '微風 加賴領獎' }, brand('breeze')), '');
  assert.equal(c({ name: '微風 信義 0912345678' }, brand('breeze')), '', '只有純地名（漢字，後面可以接一個 A13 這種館別）才補');
  assert.equal(c({ name: '微風 Xinyi' }, brand('breeze')), '');
  assert.equal(c({ name: '微風 信' }, brand('breeze')), '', '至少兩個字');
  assert.equal(c({ name: '全家便利商店 松高' }, { ...f, branchSuffix: '店' }), '松高店', '任何通路開了都一樣');
  assert.equal(c({ name: '全家便利商店 松高' }, { ...f, branchSuffix: '好康' }), '', 'branchSuffix 不是允許的結尾字就不補');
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
  // 生命週期前綴有兩個意思：「這家店歇業了」與「這裡以前是別的店」。現行的類型標記還在、而且和前綴記的不一樣，就是後者，要收
  assert.equal(r({ shop: 'convenience', 'brand:wikidata': 'Q259340', 'disused:amenity': 'restaurant' }), '', '以前是餐廳，現在是超商');
  assert.equal(r({ shop: 'convenience', 'disused:shop': 'supermarket' }), '', '以前是超市，現在是超商');
  assert.equal(r({ amenity: 'cafe', 'abandoned:shop': 'clothes', 'was:shop': 'clothes' }), '');
  assert.equal(r({ 'disused:shop': 'convenience', name: '7-ELEVEN 松高門市' }), 'disused:shop', '沒有現行的類型標記：歇業');
  assert.equal(r({ 'disused:amenity': 'fuel', building: 'yes' }), 'disused:amenity');
  assert.equal(r({ shop: 'convenience', 'disused:shop': 'yes' }), 'disused:shop', '值是 yes：整個元素停用');
  assert.equal(r({ shop: 'convenience', 'disused:shop': 'convenience' }), 'disused:shop', '同一個鍵、同一個值：停用了但現行標記忘了拿掉');
  assert.equal(r({ shop: 'convenience', 'demolished:building': 'yes' }), '', '不是類型標記的前綴不看');
  assert.equal(r({ shop: 'convenience', 'disused:amenity': 'restaurant', disused: 'yes' }), 'disused=yes');
  assert.equal(lifecycleTag({ tags: { shop: 'convenience', 'disused:amenity': 'restaurant' } }), 'disused:amenity');
  assert.equal(lifecycleTag({ tags: { shop: 'convenience' } }), '');
  assert.equal(lifecycleTag({}), '');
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
  assert.equal(r.places.length, 132);
  const checked = validatePlaces({ v: 1, fixture: true, license: 'none', attribution: '示範用的虛構店點', generatedAt: TODAY, osmBase: null, places: r.places }, { channels });
  assert.deepEqual([checked.errors, checked.warnings, checked.unusable, checked.places.length], [[], [], false, 132], '輸出通過 validatePlaces()');
  assert.ok(r.places.every((p) => p.length === 5 && (p[4] === '' || validBranch(p[4]))), '每一筆都是五欄，門市名不是空白就是通過正面表列');
  // 被 validBranch() 清空的：各通路的筆數與樣本（樣本是外部文字，只給報告用）
  assert.deepEqual(r.blankedCount, { familymart: 2, hilife: 1, okmart: 1, poya: 1, 'seven-eleven': 4, sogo: 1 });
  assert.deepEqual(r.blanked.get('sogo'), ['新竹SOGO'], '帶英文的地名不補結尾字');
  // 「餐廳」結尾的門市名收得進來；百貨只寫地名的補上「店」
  assert.equal(at('n4205230073')[4], '台北承德餐廳');
  assert.deepEqual(['n3186194979', 'n99000000000021', 'w1009409905'].map((ref) => at(ref)[4]), ['信義店', '台中大遠百店', '南港店']);
  assert.deepEqual(r.lifecycleKept, [], '示範資料裡沒有「以前是別的店」的元素');
  assert.deepEqual(r.blanked.get('familymart'), ['<script>alert(1)</script>', '加我line領優惠店']);
  // 樣本裡可疑的（禁用字樣、不允許的字元）排在單純少了結尾字的前面
  assert.deepEqual(r.blanked.get('seven-eleven').slice(0, 3), ['刷卡回饋5成加賴abc123', 'someuser 來領獎', '![x](https://example.com/a.png)']);
  // 手寫的惡意名稱：店點留著（那個位置確實有一家店），門市名一律清空或只留合規則的部分
  for (const ref of ['n99000000000015', 'n99000000000016', 'n99000000000018', 'n99000000000019', 'n99000000000020']) assert.equal(at(ref)[4], '', ref);
  assert.equal(at('n99000000000017')[4], '', '「@someuser 來領獎」沒有結尾字');
  assert.ok(!/[@<>[\]!]|https?|line/i.test(r.places.map((p) => p[4]).join('\n')), '快照的門市名沒有提及、標籤、連結語法');
  // 帶地名或母品牌前綴的百貨：對照表裡這幾個通路的 match 是 contains
  assert.deepEqual(['n99000000000021', 'n99000000000022', 'n99000000000023', 'n99000000000024', 'n99000000000025'].map((ref) => at(ref)[0]), ['feds', 'feds', 'uni-ustyle', 'sogo', 'skm']);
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
  ], brands.map((x) => (x.channel === 'skm' ? { ...x, branchSuffix: undefined } : x)), {}, { today: TODAY });
  assert.deepEqual(twin.places.map((p) => [p[1], p[4], p.length]), [['w71', '', 5], ['w72', '', 5]]);
  assert.deepEqual(twin.blankedCount, { skm: 2 });
  // 對照表開了 branchSuffix（固定的那一份有開）：兩棟各自補上結尾字，一樣不合併
  const twin2 = toPlaces([
    { type: 'way', id: 71, center: { lat: 25.0383, lon: 121.5668 }, tags: { shop: 'department_store', name: '新光三越 信義新天地A8' } },
    { type: 'way', id: 72, center: { lat: 25.0366, lon: 121.5667 }, tags: { shop: 'department_store', name: '新光三越 信義新天地A9' } },
  ], brands, {}, { today: TODAY });
  assert.deepEqual(twin2.places.map((p) => [p[1], p[4]]), [['w71', '信義新天地A8店'], ['w72', '信義新天地A9店']]);
  assert.deepEqual(twin2.blankedCount, {});
  // 結果與輸入順序無關
  const many = [];
  for (let i = 0; i < 60; i++) many.push(['a', `n${i + 1}`, lat + ((i * 37) % 200), 12151700 + ((i * 53) % 200), i % 3 ? '' : `店${i}`]);
  assert.deepEqual(dedupe([...many].reverse(), b), dedupe(many, b));
});

// ---- 把關 ----

test('dedupe：上一份已有的元素優先留下；新出現的帶名稱節點擠不掉既有的店', () => {
  const b = [{ channel: 'a', dedupeM: 25 }];
  const lat = 2504780;
  const old = ['a', 'n100', lat, 12151700, ''];
  const intruder = ['a', 'n999', lat + 10, 12151700, '松高門市']; // 既有門市旁邊 11 公尺，新加的、帶名稱的節點
  // 沒有上一份：有門市名的優先（原本的規則）
  assert.deepEqual(dedupe([old, intruder], b).map((p) => p[1]), ['n999']);
  // 有上一份：既有的留下，新來的被當成重複
  const dropped = [];
  assert.deepEqual(dedupe([old, intruder], b, (gone, keep) => dropped.push([gone[1], keep[1]]), { known: new Set(['a|n100']) }).map((p) => p[1]), ['n100']);
  assert.deepEqual(dropped, [['n999', 'n100']]);
  // 兩筆都在上一份裡：照原本的順序
  assert.deepEqual(dedupe([old, intruder], b, null, { known: new Set(['a|n100', 'a|n999']) }).map((p) => p[1]), ['n999']);
  // known 記的是「通路|元素」：元素在上一份屬於別的通路不算
  assert.deepEqual(dedupe([old, intruder], b, null, { known: new Set(['b|n100']) }).map((p) => p[1]), ['n999']);
  // toPlaces 的 opts.known 收上一份的列（陣列）或 Set
  const seven = (id, name, la) => node(id, { shop: 'convenience', 'brand:wikidata': 'Q259340', name }, la, 121.517);
  const els = [seven(100, '7-ELEVEN', 25.0478), seven(999, '7-ELEVEN 松高門市', 25.0479)];
  assert.deepEqual(toPlaces(els, brands, {}, { today: TODAY }).places.map((p) => p[1]), ['n999']);
  const prevRows = [['seven-eleven', 'n100', 2504780, 12151700, '']];
  for (const known of [prevRows, new Set(['seven-eleven|n100'])]) {
    const r = toPlaces(els, brands, {}, { today: TODAY, known });
    assert.deepEqual(r.places, prevRows);
    assert.deepEqual(r.dropped, [{ osm: 'n999', channel: 'seven-eleven', reason: '與 n100 重複' }]);
  }
  // 一整輪：既有的店不會消失，新節點也不會進待觀察（它被當成重複，根本不在這一輪的比對結果裡）
  const G = [{ channel: 'seven-eleven', batch: 'A', expect: [1, 99] }];
  const now = toPlaces(els, brands, {}, { today: TODAY, known: prevRows });
  const g = gate(prevRows, { generatedAt: '2026-12-17', pending: [] }, { places: now.places, generatedAt: TODAY, osmBase: null }, G);
  assert.deepEqual([g.places, g.meta.pending, g.removed], [prevRows, [], {}]);
  // 沒有把上一份傳進去的話（修正前的行為）：既有的被擠掉、當輪移除，新節點待觀察，這家店從地圖上消失一輪
  const before = toPlaces(els, brands, {}, { today: TODAY });
  const gb = gate(prevRows, { generatedAt: '2026-12-17', pending: [] }, { places: before.places, generatedAt: TODAY, osmBase: null }, G, { acceptDrop: 'all' });
  assert.deepEqual(gb.places, []);
});

test('dedupe：門市名正規化後去掉結尾字再比；同名的兩筆 100 公尺內合併；兩筆都有合格門市名而且不同就不合併', () => {
  const b = [{ channel: 'a', dedupeM: 25 }, { channel: 'f', dedupeM: 60, dedupeSameBranch: true }];
  const lat = 2504780;
  const ids = (rows, opts) => dedupe(rows, b, null, opts).map((p) => p[1]);
  assert.equal(SAME_NAME_DEDUPE_M, 100);
  // 加油站（dedupeSameBranch）：「金旺加油站」與「金旺站」是同一站
  assert.deepEqual(ids([['f', 'n1', lat, 12151700, '金旺加油站'], ['f', 'w2', lat + 8, 12151700, '金旺站']]), ['n1']);
  assert.deepEqual(ids([['f', 'n1', lat, 12151700, '新平加油站'], ['f', 'w2', lat + 8, 12151700, '', '中油新平站']]), ['n1', 'w2'], '比較用的名稱不同（中油新平 與 新平）不合併');
  assert.deepEqual(ids([['f', 'n1', lat, 12151700, '新平加油站'], ['f', 'w2', lat + 8, 12151700, '新平站', '新平站']]), ['n1']);
  assert.deepEqual(ids([['f', 'n1', lat, 12151700, '大同站'], ['f', 'n2', lat + 8, 12151700, '大安站']]), ['n1', 'n2']);
  // 全形、大小寫、空白不同也算同名
  assert.deepEqual(ids([['f', 'n1', lat, 12151700, '林口A9站'], ['f', 'n2', lat + 8, 12151700, '林口 a9站']]), ['n1']);
  // 一般通路：有一筆沒名稱就照距離合併；兩筆都有合格的門市名而且不同 → 兩家店
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '路思義門市'], ['a', 'n2', lat + 12, 12151700, '校友會館門市']]), ['n1', 'n2']);
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '路思義門市'], ['a', 'n2', lat + 12, 12151700, '']]), ['n1']);
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '豐原成功店'], ['a', 'w2', lat + 12, 12151700, '', '豐原成功']]), ['n1'], '輸出是空白的那一筆照距離合併');
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '松高門市'], ['a', 'n2', lat + 12, 12151700, '松高店']]), ['n1'], '只差結尾字：同一家');
  // 同通路同名：超過 dedupeM（25 公尺）但在 100 公尺內也合併；超過 100 公尺不合併
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '潭濟門市'], ['a', 'n2', lat + 80, 12151700, '潭濟門市']]), ['n1']);
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '潭濟門市'], ['a', 'n2', lat + 95, 12151700, '潭濟門市']]), ['n1', 'n2'], '約 105 公尺');
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '', '潭濟'], ['a', 'n2', lat + 80, 12151700, '', '潭濟']]), ['n1'], '比較用的名稱相同也算');
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '', '甲'], ['a', 'n2', lat + 80, 12151700, '', '甲']]), ['n1', 'n2'], '名稱只有一個字不適用（太容易撞名）');
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, ''], ['a', 'n2', lat + 80, 12151700, '']]), ['n1', 'n2'], '沒有名稱不適用');
  // 不同通路同名不合併
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '潭濟門市'], ['f', 'n2', lat + 5, 12151700, '潭濟門市']]), ['n1', 'n2']);
  // 上一份已有的優先，同名合併時也一樣
  assert.deepEqual(ids([['a', 'n1', lat, 12151700, '潭濟門市'], ['a', 'n2', lat + 80, 12151700, '潭濟門市']], { known: new Set(['a|n2']) }), ['n2']);
});

// 同一個來源元素只會屬於一個通路（validatePlaces 會擋重複），所以 b、c 兩個通路預設從別的編號起跳
const P_START = { b: 100000, c: 200000 };
const P = (ch, n, start = P_START[ch] ?? 0) => Array.from({ length: n }, (_, i) => [ch, `n${start + i + 1}`, 2500000 + i, 12150000 + i, '']);
const GB = [
  { channel: 'a', batch: 'A', expect: [50, 200] },
  { channel: 'b', batch: 'B', expect: [5, 20] },
  { channel: 'c', batch: 'C', expect: [1, 5] },
];
const next = (places) => ({ places, generatedAt: '2026-12-24', osmBase: '2026-12-23T00:00:00Z' });
const metaOf = (places, pending = []) => ({ v: 1, generatedAt: '2026-12-17', pending, channels: Object.fromEntries(['a', 'b', 'c'].filter((ch) => places.some((p) => p[0] === ch)).map((ch) => [ch, { count: places.filter((p) => p[0] === ch).length, fetchedAt: ch === 'b' ? '2026-12-10' : '2026-12-17', carried: ch === 'b' }])) });
// 有舊資料時的呼叫：gate(舊的 places, 舊的 meta, 新資料, 對照表, 選項)
const gatePrev = (places, nextPlaces, brandsList = GB, opts = {}, pending = []) => gate(places, metaOf(places, pending), next(nextPlaces), brandsList, opts);
const PREV = [...P('a', 100), ...P('b', 10), ...P('c', 2)];

test('gate：第一次（沒有舊資料）用 expect 把關，不隔離', () => {
  const g = gate(null, null, next([...P('a', 100), ...P('b', 3), ...P('c', 2)]), GB);
  assert.equal(g.abort, false);
  assert.deepEqual(g.rejected.map((r) => r.channel), ['b']);
  assert.deepEqual(g.meta.channels, { a: { count: 100, fetchedAt: '2026-12-24', carried: false }, c: { count: 2, fetchedAt: '2026-12-24', carried: false } });
  assert.equal(g.meta.total, 102);
  assert.equal(g.places.length, 102);
  assert.deepEqual(g.meta.pending, [], '沒有舊資料：不隔離');
  assert.deepEqual(g.quarantined, []);
  assert.deepEqual(g.fresh, ['a', 'c'], '第一次收進來的通路要另外列出全量門市名');
  assert.deepEqual(gate(null, null, next([...P('a', 201), ...P('c', 2)]), GB).rejected.map((r) => r.channel), ['a', 'b'], '超過上限也不收');
  // 有舊快照、但某個通路是這一輪才加進對照表的：那個通路同樣用 expect，全收、不隔離
  const added = gatePrev([...P('a', 100), ...P('c', 2)], [...P('a', 100), ...P('b', 8, 500), ...P('c', 2)]);
  assert.equal(added.meta.channels.b.count, 8);
  assert.deepEqual(added.fresh, ['b']);
  assert.deepEqual(added.meta.pending, []);
  // prev 也可以給帶 places 的物件
  assert.equal(gate({ places: PREV }, metaOf(PREV), next(PREV), GB).meta.total, 112);
});

test('gate：舊資料 20 筆以上，新資料低於 80% 就沿用；剛好 80% 收下', () => {
  const low = gatePrev(PREV, [...P('a', 79), ...P('b', 10), ...P('c', 2)]);
  assert.deepEqual(low.carried.map((c) => c.channel), ['a']);
  assert.equal(low.meta.channels.a.count, 100);
  assert.equal(low.meta.channels.a.carried, true);
  assert.equal(low.meta.channels.a.fetchedAt, '2026-12-17');
  assert.ok(low.places.some((p) => p[0] === 'a' && p[1] === 'n100'), '沿用的是舊資料');
  assert.equal(low.abort, false);
  // 剛好 80%。另外放一個大通路 z，免得這個小例子的總量掉到 85% 以下
  const GZ = [...GB, { channel: 'z', batch: 'C', expect: [1, 999] }];
  const prevZ = [...PREV, ...P('z', 300, 5000)];
  const ok = gatePrev(prevZ, [...P('a', 80), ...P('b', 10), ...P('c', 2), ...P('z', 300, 5000)], GZ);
  assert.equal(ok.abort, false);
  assert.deepEqual(ok.carried, []);
  assert.equal(ok.meta.channels.a.count, 80);
  assert.equal(ok.meta.channels.a.fetchedAt, '2026-12-24');
  assert.deepEqual(ok.removed, { a: 20 }, '舊資料有、這一輪沒有的元素當輪移除');
  // 沒有 z 撐著的話，112 筆掉到 92 筆低於 85%，整次放棄
  assert.equal(gatePrev(PREV, [...P('a', 80), ...P('b', 10), ...P('c', 2)]).abort, true);
});

test('gate：舊資料不到 20 筆，門檻是舊筆數減 3（至少 1）', () => {
  assert.deepEqual(gatePrev(PREV, [...P('a', 100), ...P('b', 6), ...P('c', 2)]).carried.map((c) => c.channel), ['b']);
  assert.deepEqual(gatePrev(PREV, [...P('a', 100), ...P('b', 7), ...P('c', 2)]).carried, []);
  assert.deepEqual(gatePrev(PREV, [...P('a', 100), ...P('b', 10), ...P('c', 1)]).carried, []);
  const zero = gatePrev(PREV, [...P('a', 100), ...P('b', 10)]);
  assert.deepEqual(zero.carried.map((c) => c.channel), ['c'], '掉到 0 筆要沿用');
  assert.equal(zero.meta.channels.c.count, 2);
});

test('gate：成長上限。舊 100 筆，新 111 筆沿用、110 筆通過；舊不到 100 筆的上限是 10 筆', () => {
  // 規格 6.1：舊 100 → 新 111（超過 max(10, 一成)）沿用；新 110 通過
  const over = gatePrev(PREV, [...P('a', 111), ...P('b', 10), ...P('c', 2)]);
  assert.deepEqual(over.carried.map((c) => c.channel), ['a']);
  assert.match(over.carried[0].reason, /成長上限 10 筆/);
  assert.equal(over.meta.channels.a.count, 100);
  assert.equal(over.meta.channels.a.carried, true);
  assert.deepEqual(over.meta.pending, [], '被成長上限擋下的通路不產生新的待觀察');
  assert.equal(over.abort, false);
  const at = gatePrev(PREV, [...P('a', 110), ...P('b', 10), ...P('c', 2)]);
  assert.deepEqual(at.carried, []);
  assert.equal(at.meta.channels.a.count, 100, '多出來的 10 筆是新元素，先待觀察');
  assert.equal(at.meta.pending.length, 10);
  // 第一版的行為是「有舊資料就沒有上限，300 筆也收」；第二版改成沿用
  assert.equal(gatePrev(PREV, [...P('a', 300), ...P('b', 10), ...P('c', 2)]).meta.channels.a.count, 100);
  // 小通路：舊 10 筆，多 10 筆通過、多 11 筆沿用
  assert.deepEqual(gatePrev(PREV, [...P('a', 100), ...P('b', 20), ...P('c', 2)]).carried, []);
  assert.deepEqual(gatePrev(PREV, [...P('a', 100), ...P('b', 21), ...P('c', 2)]).carried.map((c) => c.channel), ['b']);
  // 大通路：舊 250 筆，上限是 25 筆
  const big = [{ channel: 'a', batch: 'A', expect: [1, 999] }];
  assert.deepEqual(gate(P('a', 250), null, next(P('a', 275)), big).carried, []);
  assert.deepEqual(gate(P('a', 250), null, next(P('a', 276)), big).carried.map((c) => c.channel), ['a']);
  // accept-new 放行：全部直接採用，不隔離
  const acc = gatePrev(PREV, [...P('a', 300), ...P('b', 10), ...P('c', 2)], GB, { acceptNew: ['a'] });
  assert.equal(acc.abort, false);
  assert.equal(acc.meta.channels.a.count, 300);
  assert.deepEqual(acc.meta.pending, []);
  assert.equal(acc.promoted.length, 200);
  assert.ok(acc.promoted.every((p) => p.by === 'accept-new' && p.kind === 'new'));
  assert.equal(gatePrev(PREV, [...P('a', 300), ...P('b', 10), ...P('c', 2)], GB, { acceptNew: 'all' }).meta.channels.a.count, 300, 'all 與逗號分隔的字串都收');
  // 沒有舊資料時，accept-new 放行 expect 的上限、accept-drop 放行下限
  assert.equal(gate(null, null, next([...P('a', 201), ...P('c', 2)]), GB, { acceptNew: 'a' }).meta.channels.a.count, 201);
  assert.deepEqual(gate(null, null, next([...P('a', 201), ...P('c', 2)]), GB, { acceptDrop: 'a' }).rejected.map((r) => r.channel), ['a', 'b']);
});

test('gate：合計成長超過 110% 整次放棄（各通路都沒超過自己的上限也一樣）', () => {
  // 規格 6.1：有舊資料的通路合計 1000 → 1101 筆
  const G10 = Array.from({ length: 10 }, (_, i) => ({ channel: `c${i}`, batch: 'A', expect: [1, 999] }));
  const prev = G10.flatMap((b, i) => P(b.channel, 100, i * 1000));
  const grow = (extra) => G10.flatMap((b, i) => P(b.channel, 100 + extra[i], i * 1000));
  const g = gate(prev, null, next(grow([11, 10, 10, 10, 10, 10, 10, 10, 10, 10])), G10);
  assert.equal(g.abort, false, '第一個通路超過自己的上限 → 個別沿用；合計以沿用後的筆數計 1090 筆，不放棄');
  assert.deepEqual(g.carried.map((c) => c.channel), ['c0']);
  // 小通路的上限是 10 筆（不是一成），所以合計可能超過 110% 而每個通路都沒超過自己的上限
  const G5 = Array.from({ length: 5 }, (_, i) => ({ channel: `s${i}`, batch: 'A', expect: [1, 99] }));
  const prevS = G5.flatMap((b, i) => P(b.channel, 20, i * 1000));
  const all = gate(prevS, null, next(G5.flatMap((b, i) => P(b.channel, 30, i * 1000))), G5);
  assert.equal(all.abort, true);
  assert.deepEqual(all.places, []);
  assert.equal(all.meta, null);
  assert.ok(all.reasons.some((r) => r.includes('110%')));
  assert.equal(gate(prevS, null, next(G5.flatMap((b, i) => P(b.channel, 22, i * 1000))), G5).abort, false, '100 → 110 筆，剛好 110%');
  assert.equal(gate(prevS, null, next(G5.flatMap((b, i) => P(b.channel, i ? 22 : 23, i * 1000))), G5).abort, true, '100 → 111 筆');
  // accept-new 放行的通路不計入
  assert.equal(gate(prevS, null, next(G5.flatMap((b, i) => P(b.channel, 30, i * 1000))), G5, { acceptNew: 'all' }).abort, false);
  // 沒有舊資料的通路（這一輪才收進來）不計入合計
  const withNew = gate(prevS, null, next([...G5.flatMap((b, i) => P(b.channel, 22, i * 1000)), ...P('n', 50, 9000)]), [...G5, { channel: 'n', batch: 'A', expect: [1, 99] }]);
  assert.equal(withNew.abort, false);
  assert.equal(withNew.meta.channels.n.count, 50);
});

// 逐筆隔離的測試用：另外墊一個 100 筆不變的通路 z，免得 3 筆變 4 筆這種小例子撞到「合計成長超過 110%」；回傳的 places 不含 z
const Z = P('z', 100, 5000);
const gz = (prevA, meta, nx, brandsList, opts) => {
  const r = gate([...prevA, ...Z], meta, { ...nx, places: [...nx.places, ...Z] }, [...brandsList, { channel: 'z', batch: 'A', expect: [1, 999] }], opts);
  return { ...r, places: r.places.filter((p) => p[0] !== 'z') };
};

test('gate：新元素隔離一輪；下一輪名稱與位置都沒變才轉正；變了就重新計；消失就一起消失', () => {
  const old = [['a', 'n1', 2500000, 12150000, '一店'], ['a', 'n2', 2500100, 12150100, '二店'], ['a', 'n3', 2500200, 12150200, '']];
  const G1 = [{ channel: 'a', batch: 'A', expect: [1, 99] }];
  const fresh = ['a', 'n9', 2500900, 12150900, '九店'];
  // 第一輪：n9 是新元素 → 進 pending，places 沒有它
  const r1 = gz(old, { generatedAt: '2026-12-17', pending: [] }, next([...old, fresh]), G1, { today: '2026-12-24' });
  assert.deepEqual(r1.places, old);
  assert.deepEqual(r1.meta.pending, [['a', 'n9', 2500900, 12150900, '九店', '2026-12-24']]);
  assert.deepEqual(r1.quarantined, [{ channel: 'a', osm: 'n9', lat: 2500900, lng: 12150900, branch: '九店', kind: 'new', was: null }]);
  assert.deepEqual(r1.meta.channels.a, { count: 3, fetchedAt: '2026-12-24', carried: false });
  assert.equal(r1.meta.total, 103, 'total 不含待觀察的（3 筆加上墊底的 100 筆）');
  // 第二輪：一樣 → 轉正
  const r2 = gz(r1.places, r1.meta, { ...next([...old, fresh]), generatedAt: '2026-12-31' }, G1);
  assert.deepEqual(r2.places.map((p) => p[1]), ['n1', 'n2', 'n3', 'n9']);
  assert.deepEqual(r2.meta.pending, []);
  assert.deepEqual(r2.promoted.map((p) => [p.osm, p.kind, p.by]), [['n9', 'new', 'confirmed']]);
  // 第二輪：位置只差幾公尺（50 公尺內）也算沒變
  const near = gz(r1.places, r1.meta, next([...old, ['a', 'n9', 2500920, 12150900, '九店']]), G1);
  assert.deepEqual(near.places.find((p) => p[1] === 'n9'), ['a', 'n9', 2500920, 12150900, '九店'], '採用這一輪的座標');
  // 第二輪：名稱又變了 → 重新計，日期換成這一輪
  const again = gz(r1.places, r1.meta, { ...next([...old, ['a', 'n9', 2500900, 12150900, '九號店']]), generatedAt: '2026-12-31' }, G1);
  assert.ok(!again.places.some((p) => p[1] === 'n9'));
  assert.deepEqual(again.meta.pending, [['a', 'n9', 2500900, 12150900, '九號店', '2026-12-31']]);
  // 第二輪：搬了 100 公尺以上 → 重新計
  assert.deepEqual(gz(r1.places, r1.meta, next([...old, ['a', 'n9', 2501000, 12150900, '九店']]), G1).meta.pending.map((p) => p[2]), [2501000]);
  // 第二輪：元素不見了 → pending 也清掉
  const gone = gz(r1.places, r1.meta, next(old), G1);
  assert.deepEqual(gone.places, old);
  assert.deepEqual(gone.meta.pending, []);
  // minPendingDays：還沒放滿天數的不轉正，留在 pending、日期不變；滿了才轉正（同一天重跑不算「下一輪」）
  const same = { ...next([...old, fresh]) };
  const early = gz(r1.places, r1.meta, { ...same, generatedAt: '2026-12-24' }, G1, { minPendingDays: 6 });
  assert.ok(!early.places.some((p) => p[1] === 'n9'));
  assert.deepEqual(early.meta.pending, r1.meta.pending);
  assert.deepEqual([early.promoted, early.quarantined], [[], []]);
  assert.deepEqual(early.held, [{ channel: 'a', osm: 'n9', lat: 2500900, lng: 12150900, branch: '九店', kind: 'new', was: null, since: '2026-12-24' }]);
  assert.equal(gz(r1.places, r1.meta, { ...same, generatedAt: '2026-12-29' }, G1, { minPendingDays: 6 }).promoted.length, 0, '5 天');
  assert.equal(gz(r1.places, r1.meta, { ...same, generatedAt: '2026-12-30' }, G1, { minPendingDays: 6 }).promoted.length, 1, '6 天');
  assert.equal(gz(r1.places, r1.meta, { ...same, generatedAt: '2026-12-24' }, G1, { minPendingDays: 6, acceptNew: 'a' }).promoted.length, 1, 'accept-new 不必等');
  // pending 裡格式不對的列（被改過的 meta.json）不會被拿來轉正
  const tampered = gz(old, { generatedAt: '2026-12-17', pending: [['a', 'n9', 2500900, 12150900, '加我line店', '2026-12-17'], ['a', 'n9', 2500900, 12150900, '九店']] }, next([...old, fresh]), G1);
  assert.ok(!tampered.places.some((p) => p[1] === 'n9'));
});

test('gate：既有元素改名或移動超過 50 公尺 → 先輸出舊值，新值待觀察；下一輪一樣才換', () => {
  const old = [['a', 'n1', 2500000, 12150000, '一店'], ['a', 'n2', 2500100, 12150100, '二店'], ['a', 'n3', 2500200, 12150200, '']];
  const G1 = [{ channel: 'a', batch: 'A', expect: [1, 99] }];
  const renamed = ['a', 'n2', 2500100, 12150100, '二號店'];
  const r1 = gz(old, null, next([old[0], renamed, old[2]]), G1);
  assert.deepEqual(r1.places, old, '這一輪照舊');
  assert.deepEqual(r1.meta.pending, [['a', 'n2', 2500100, 12150100, '二號店', '2026-12-24']]);
  assert.deepEqual(r1.quarantined.map((q) => [q.osm, q.kind, q.was, q.branch]), [['n2', 'renamed', '二店', '二號店']]);
  const r2 = gz(r1.places, r1.meta, next([old[0], renamed, old[2]]), G1);
  assert.deepEqual(r2.places[1], renamed);
  assert.deepEqual(r2.meta.pending, []);
  assert.deepEqual(r2.promoted.map((p) => [p.osm, p.kind, p.was]), [['n2', 'renamed', '二店']]);
  // 改回原本的名字 → pending 清掉，什麼都沒發生
  const back = gz(r1.places, r1.meta, next(old), G1);
  assert.deepEqual([back.places, back.meta.pending, back.promoted], [old, [], []]);
  // 門市名被清空（管線把不合規則的名稱變成空字串）也是改名
  assert.deepEqual(gz(old, null, next([old[0], ['a', 'n2', 2500100, 12150100, ''], old[2]]), G1).quarantined.map((q) => q.kind), ['renamed']);
  // 移動：49 公尺不算、超過 50 公尺才算（緯度 1e-5 度約 1.11 公尺）
  assert.deepEqual(gz(old, null, next([['a', 'n1', 2500044, 12150000, '一店'], old[1], old[2]]), G1).quarantined, []);
  const moved = gz(old, null, next([['a', 'n1', 2500050, 12150000, '一店'], old[1], old[2]]), G1);
  assert.deepEqual(moved.quarantined.map((q) => [q.osm, q.kind]), [['n1', 'moved']]);
  assert.deepEqual(moved.places[0], old[0], '先輸出舊位置');
  // 人工新增的（x 開頭）不隔離；accept-new 指名的通路直接採用
  const manual = gz(old, null, next([...old, ['a', 'x1', 2500900, 12150900, '手動店']]), G1);
  assert.equal(manual.places.length, 4);
  assert.deepEqual(manual.meta.pending, []);
  const acc = gz(old, null, next([old[0], renamed, old[2], ['a', 'n9', 2500900, 12150900, '九店']]), G1, { acceptNew: ['a'] });
  assert.deepEqual(acc.places.map((p) => p[4]), ['一店', '二號店', '', '九店']);
  assert.deepEqual(acc.promoted.map((p) => p.by), ['accept-new', 'accept-new']);
});

test('gate：整批元素換了編號（刪掉重畫）時，隔離不可以把通路清空：這一輪沿用，下一輪換過去', () => {
  const G1 = [{ channel: 'a', batch: 'A', expect: [1, 99] }];
  const old = P('a', 30);
  const redrawn = P('a', 30, 1000);
  const r1 = gate(old, null, next(redrawn), G1);
  assert.equal(r1.abort, false);
  assert.deepEqual(r1.carried.map((c) => c.channel), ['a']);
  assert.match(r1.carried[0].reason, /套用隔離之後只剩 0 筆/);
  assert.deepEqual(r1.places, old);
  assert.equal(r1.meta.pending.length, 30);
  const r2 = gate(r1.places, r1.meta, next(redrawn), G1);
  assert.deepEqual(r2.carried, []);
  assert.deepEqual(r2.places, redrawn);
  assert.deepEqual(r2.removed, { a: 30 });
});

test('gate：門市持續汰換的通路不會永遠沿用：期滿的留在 pending 等下一輪一起換（第一次看到的日期不變）', () => {
  // 100 家店；第一週 30 家換了編號、第二週又有 30 家換了編號，之後不再變
  const G = [{ channel: 'a', batch: 'A', expect: [1, 999] }, { channel: 'z', batch: 'A', expect: [1, 9999] }];
  const z = P('z', 1000, 90000); // 墊一個不變的大通路，免得撞到總量檢查
  const week = (day, prev, meta, a) => gate(prev, meta, { places: [...a, ...z], generatedAt: day, osmBase: null }, G, { minPendingDays: 6 });
  const w1 = week('2027-01-08', [...P('a', 100), ...z], { generatedAt: '2027-01-01', pending: [] }, [...P('a', 70), ...P('a', 30, 1000)]);
  assert.deepEqual(w1.carried.map((c) => c.channel), ['a']);
  assert.equal(w1.meta.pending.length, 30);
  const after = [...P('a', 40), ...P('a', 30, 1000), ...P('a', 30, 2000)];
  const w2 = week('2027-01-15', w1.places, w1.meta, after);
  assert.deepEqual(w2.carried.map((c) => c.channel), ['a'], '第一批期滿了，但加上去也只有 70 筆，低於門檻 80 筆：再沿用一輪');
  assert.match(w2.carried[0].reason, /套用隔離之後只剩 70 筆，低於門檻 80 筆（上一份 100 筆；有 60 筆新元素或新值在觀察中，其中 30 筆已觀察期滿、下一輪一起換）.*accept_new/);
  assert.equal(w2.places.filter((p) => p[0] === 'a').length, 100);
  assert.equal(w2.meta.pending.length, 60, '期滿的 30 筆沒有被丟掉');
  assert.deepEqual([...new Set(w2.meta.pending.filter((p) => Number(p[1].slice(1)) <= 1030).map((p) => p[5]))], ['2027-01-08'], '第一次看到的日期不變');
  assert.deepEqual([...new Set(w2.meta.pending.filter((p) => Number(p[1].slice(1)) > 2000).map((p) => p[5]))], ['2027-01-15']);
  assert.deepEqual([w2.promoted, w2.quarantined.length], [[], 30], '沿用的那一輪不算轉正');
  assert.equal(w2.held.filter((h) => h.ready).length, 30);
  assert.deepEqual(w2.held[0], { channel: 'a', osm: 'n1001', lat: 2500000, lng: 12150000, branch: '', kind: 'new', was: null, since: '2027-01-08', ready: true });
  const w3 = week('2027-01-22', w2.places, w2.meta, after);
  assert.deepEqual(w3.carried, [], '第三週兩批都期滿：一起換過去');
  assert.equal(w3.promoted.length, 60);
  assert.deepEqual(w3.meta.pending, []);
  assert.deepEqual(w3.places.filter((p) => p[0] === 'a'), after.sort((x, y) => (x[1].length - y[1].length) || (x[1] < y[1] ? -1 : 1)));
  assert.deepEqual(w3.removed, { a: 60 });
  assert.deepEqual(week('2027-01-29', w3.places, w3.meta, after).carried, []);
  // 修正前：w2 把期滿的 30 筆丟掉、w3 又把它們當成新元素，於是每一週都沿用、pending 在兩批之間來回，永遠換不過去
  // 期滿的那一筆這一輪改了名字：照規則重新計，不是留著舊值
  const renamed = after.map((r) => (r[1] === 'n1001' ? [r[0], r[1], r[2], r[3], '松高門市'] : r));
  const w2b = week('2027-01-15', w1.places, w1.meta, renamed);
  assert.deepEqual(w2b.meta.pending.find((p) => p[1] === 'n1001'), ['a', 'n1001', 2500000, 12150000, '松高門市', '2027-01-15']);
  assert.equal(w2b.held.filter((h) => h.ready).length, 29);
});

test('gate：沿用的通路裡，來源元素這一輪已經歸到別的通路的那幾列拿掉（同一個元素不出現兩次）', () => {
  const G = [{ channel: 'a', batch: 'A', expect: [1, 999] }, { channel: 'b', batch: 'B', expect: [1, 999] }];
  const check = (g, day) => {
    const doc = JSON.parse(serialize({ fixture: false, generatedAt: day, osmBase: null, places: g.places }));
    const meta = JSON.parse(serializeMeta(g.meta));
    return [...validatePlaces(doc, { meta }).errors, ...validateMeta(meta, doc)];
  };
  const ids = (g) => g.places.map((p) => p[1]);
  const moved = ['b', 'n5', 2500004, 12150004, ''];
  // 一、第 A 批失敗（a 沿用），n5 這一輪歸到 b。b 沒有舊資料：第一次收進來不隔離，當輪就會重複
  const fresh = gate(P('a', 30), { generatedAt: '2027-01-01', pending: [] }, { places: [moved], generatedAt: '2027-01-08', osmBase: null }, G, { failedBatches: ['A'] });
  assert.equal(ids(fresh).filter((id) => id === 'n5').length, 1);
  assert.deepEqual(fresh.places.find((p) => p[1] === 'n5'), moved, '留下的是這一輪查到的那一列');
  assert.deepEqual([fresh.meta.channels.a.count, fresh.meta.channels.a.carried, fresh.meta.channels.b.count, fresh.meta.total], [29, true, 1, 30]);
  assert.deepEqual(fresh.moved, { a: 1 });
  assert.ok(fresh.reasons.some((r) => /^a：沿用的 30 筆裡有 1 筆的來源元素這一輪已經歸到別的通路/.test(r)));
  assert.deepEqual(check(fresh, '2027-01-08'), []);
  // 二、b 有舊資料：n5 先觀察一輪（這一輪還沒重複），下一輪轉正時才拿掉 a 的那一列
  const prev = [...P('a', 30), ...P('b', 30)];
  const next = [...P('b', 30), moved];
  const w1 = gate(prev, { generatedAt: '2027-01-01', pending: [] }, { places: next, generatedAt: '2027-01-08', osmBase: null }, G, { failedBatches: ['A'], minPendingDays: 6 });
  assert.deepEqual([w1.places.length, w1.moved, w1.meta.pending.map((p) => p[1])], [60, {}, ['n5']]);
  assert.deepEqual(check(w1, '2027-01-08'), []);
  const w2 = gate(w1.places, w1.meta, { places: next, generatedAt: '2027-01-15', osmBase: null }, G, { failedBatches: ['A'], minPendingDays: 6 });
  assert.equal(ids(w2).filter((id) => id === 'n5').length, 1);
  assert.deepEqual([w2.places.length, w2.meta.channels.a.count, w2.meta.channels.b.count, w2.moved], [60, 29, 31, { a: 1 }]);
  assert.deepEqual(check(w2, '2027-01-15'), []);
  // 三、沒有批次失敗：a 掉到門檻以下而沿用（對照表把 10 家改歸到 b）
  const G2 = [G[0], { channel: 'b', batch: 'A', expect: [1, 999] }];
  const prev3 = [...P('a', 30), ...P('b', 300)];
  const next3 = [...P('a', 20), ...P('b', 300), ...P('a', 30).slice(20).map((r) => ['b', ...r.slice(1)])];
  const d1 = gate(prev3, { generatedAt: '2027-01-01', pending: [] }, { places: next3, generatedAt: '2027-01-08', osmBase: null }, G2, { minPendingDays: 6 });
  const d2 = gate(d1.places, d1.meta, { places: next3, generatedAt: '2027-01-15', osmBase: null }, G2, { minPendingDays: 6 });
  assert.deepEqual(d2.carried.map((c) => c.channel), ['a']);
  assert.equal(new Set(ids(d2)).size, d2.places.length, '沒有重複的來源元素');
  assert.deepEqual([d2.meta.channels.a.count, d2.meta.channels.b.count, d2.moved], [20, 310, { a: 10 }]);
  assert.deepEqual(check(d2, '2027-01-15'), []);
  // 四、兩個通路都沿用（兩批都失敗）：舊資料原樣保留，不互相刪
  const both = gate(prev, { generatedAt: '2027-01-01', pending: [] }, { places: next, generatedAt: '2027-01-08', osmBase: null }, G, { failedBatches: ['A', 'B'] });
  assert.deepEqual([both.places.length, both.moved], [60, {}]);
  // 五、沿用的列全部都歸到別的通路：那個通路從快照消失，不留 0 筆的項目
  const all = gate(P('a', 3), { generatedAt: '2027-01-01', pending: [] }, { places: P('a', 3).map((r) => ['b', ...r.slice(1)]), generatedAt: '2027-01-08', osmBase: null }, G, { failedBatches: ['A'] });
  assert.deepEqual([Object.keys(all.meta.channels), all.places.length, all.moved], [['b'], 3, { a: 3 }]);
  assert.deepEqual(check(all, '2027-01-08'), []);
});

test('gate：查詢失敗的批次沿用舊資料，fetchedAt 與 pending 都保留；沒有舊資料就不收', () => {
  const pend = [['b', 'n77', 2500000, 12150000, '', '2026-12-17']];
  const g = gatePrev(PREV, [...P('a', 110), ...P('c', 2)], GB, { failedBatches: ['B'] }, pend);
  assert.deepEqual(g.carried.map((c) => c.channel), ['b']);
  assert.deepEqual(g.meta.channels.b, { count: 10, fetchedAt: '2026-12-10', carried: true });
  assert.equal(g.meta.total, 112);
  assert.deepEqual(g.meta.pending.filter((p) => p[0] === 'b'), pend, '沿用的通路，它的待觀察原樣保留（日期不變）');
  // 失敗的批次就算有元素（另一批順便查到的）也不拿來用
  const partial = gatePrev(PREV, [...P('a', 100), ...P('b', 9, 500), ...P('c', 2)], GB, { failedBatches: 'B' });
  assert.ok(!partial.places.some((p) => p[1] === 'n501'));
  assert.ok(!partial.meta.pending.some((p) => p[1] === 'n501'));
  const first = gate(null, null, next([...P('a', 100), ...P('c', 2)]), GB, { failedBatches: ['B'] });
  assert.deepEqual(first.rejected.map((r) => r.channel), ['b']);
  assert.equal(first.abort, false);
  // 沒寫 batch 的通路依 types 推算依賴的批次：好市多的類型（超市、量販、商場、百貨）依賴 B 與 D，任何一批失敗就沿用
  const costcoLike = [{ channel: 'a', types: ['shop=wholesale', 'shop=supermarket', 'shop=mall', 'shop=department_store'], expect: [1, 999] }];
  assert.deepEqual(batchesOf(costcoLike[0]), ['B', 'D']);
  assert.deepEqual(gate(P('a', 100), null, next(P('a', 100)), costcoLike, { failedBatches: ['D'] }).carried.map((c) => c.channel), ['a']);
  assert.deepEqual(gate(P('a', 100), null, next(P('a', 100)), costcoLike, { failedBatches: ['E'] }).carried, []);
});

test('gate：accept-drop 放行的通路跳過門檻與 expect 的下限，也不計入總量檢查', () => {
  const g = gatePrev(PREV, [...P('a', 40), ...P('b', 10), ...P('c', 2)], GB, { acceptDrop: ['a'] });
  assert.equal(g.abort, false);
  assert.deepEqual(g.carried, []);
  assert.equal(g.meta.channels.a.count, 40);
  const gone = gatePrev(PREV, [...P('b', 10), ...P('c', 2)], GB, { acceptDrop: ['a'] });
  assert.equal(gone.abort, false);
  assert.equal(gone.meta.channels.a, undefined, '放行後 0 筆：從快照移除');
  assert.equal(gate(null, null, next([...P('a', 100), ...P('b', 3), ...P('c', 2)]), GB, { acceptDrop: ['b'] }).meta.channels.b.count, 3);
});

test('gate：總量低於上一份的 85% 整次放棄；0 筆整次放棄', () => {
  const small = [{ channel: 'a', batch: 'A', expect: [1, 9] }, { channel: 'b', batch: 'A', expect: [1, 9] }, { channel: 'c', batch: 'A', expect: [1, 9] }];
  const prev = [...P('a', 4), ...P('b', 4), ...P('c', 4)];
  const g = gate(prev, null, next([...P('a', 1), ...P('b', 1), ...P('c', 4)]), small); // 每個通路都在各自的門檻內，合計 6 < 12 × 85%
  assert.equal(g.abort, true);
  assert.deepEqual(g.places, []);
  assert.equal(g.meta, null);
  assert.ok(g.reasons.some((r) => r.includes('85%')));
  assert.equal(gate(prev, null, next([...P('a', 3), ...P('b', 4), ...P('c', 4)]), small).abort, false, '11 筆，門檻是 11 筆');
  assert.equal(gate(prev, null, next([...P('a', 2), ...P('b', 4), ...P('c', 4)]), small).abort, true, '10 筆');
  const empty = gate(null, null, next([]), GB);
  assert.equal(empty.abort, true);
  assert.ok(empty.reasons.some((r) => r.includes('0 筆')));
  assert.equal(gate(null, null, next(P('a', 100)), GB, { failedBatches: ['A', 'B', 'C'] }).abort, true, '全部失敗又沒有舊資料');
  // 對照表拿掉的通路：舊資料不保留，也不計入總量檢查
  const removed = gatePrev(PREV, [...P('b', 10), ...P('c', 2)], GB.slice(1));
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

const MEASURED = { 'seven-eleven': 5967, familymart: 3648, hilife: 1720, okmart: 525, pxmart: 1104, carrefour: 289, costco: 14, amart: 15, simplemart: 488, watsons: 392, cosmed: 329, poya: 276, sogo: 8, feds: 11, skm: 17, breeze: 7, mitsui: 4, 'uni-ustyle': 2, taipei101: 1, mcdonalds: 401, starbucks: 458, louisa: 270, kfc: 175, mos: 225, cpc: 1350, 'formosa-fuel': 222, npc: 89 };

test('測試用的對照表（固定的一份）：27 個通路、格式正確、expect 涵蓋 2026-12-24 的實測筆數', () => {
  assert.deepEqual(validateBrands(brandsDoc, channels), []);
  assert.equal(brands.length, 27);
  const want = ['seven-eleven', 'familymart', 'hilife', 'okmart', 'pxmart', 'carrefour', 'costco', 'amart', 'simplemart', 'watsons', 'cosmed', 'poya', 'sogo', 'feds', 'skm', 'breeze', 'mitsui', 'uni-ustyle', 'taipei101', 'mcdonalds', 'starbucks', 'louisa', 'kfc', 'mos', 'cpc', 'formosa-fuel', 'npc'];
  assert.deepEqual(brands.map((b) => b.channel).sort(), [...want].sort());
  const measured = MEASURED;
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
  assert.ok(broken({ match: 'fuzzy' }), 'match 只能是 prefix 或 contains');
  for (const b of brands) {
    assert.ok([undefined, 'prefix', 'contains'].includes(b.match), `${b.channel} 的 match`);
    for (const n of [...b.names, ...b.exclude]) assert.equal(norm(n), n, `${b.channel} 的 ${n} 要先正規化`);
  }
  // 建置實際使用的通路表（有 data/site/ 就用它）：格式不可以有錯；對不上的通路只是警告。
  // 只斷言「至少 20 個對得上」，免得通路表調整就讓測試失敗
  const siteFile = join(root, 'data/site/channels.json');
  const siteChannels = existsSync(siteFile) ? readJson(siteFile).channels : channels;
  const chk = checkBrands(brandsDoc, siteChannels);
  assert.deepEqual(chk.errors, []);
  assert.ok(brands.length - chk.warnings.length >= 20, `對得上的通路只有 ${brands.length - chk.warnings.length} 個`);
});

test('實際的 brands.json 與 overrides.json：只檢查本身合不合規則，不寫死有哪些通路（下架一個通路不可以讓測試失敗）', () => {
  const real = realBrandsDoc.brands;
  assert.deepEqual(checkBrands(realBrandsDoc, channels).errors, []);
  assert.ok(Array.isArray(real) && real.length >= 1);
  for (const b of real) {
    assert.ok(b.expect[0] >= 1, `${b.channel} 的下限不可以是 0`);
    assert.ok(BATCH_IDS.includes(b.batch), `${b.channel} 的 batch`);
    assert.ok(b.operator === (b.batch === 'E'), 'operator 只有加油站通路開');
    assert.ok([undefined, 'prefix', 'contains'].includes(b.match), `${b.channel} 的 match`);
    assert.ok(b.branchSuffix === undefined || BRANCH_ENDS.includes(b.branchSuffix), `${b.channel} 的 branchSuffix`);
    for (const n of [...b.names, ...b.exclude]) assert.equal(norm(n), n, `${b.channel} 的 ${n} 要先正規化`);
    // 有實測筆數的通路：expect 要涵蓋它。新加的通路沒有實測值，不檢查
    if (MEASURED[b.channel] !== undefined) assert.ok(b.expect[0] <= MEASURED[b.channel] && MEASURED[b.channel] <= b.expect[1], `${b.channel} 的 expect`);
    // 每個通路的類型都查得到：它那一批（或依類型推算的批）的查詢涵蓋得到
    assert.ok(batchesOf(b).length >= 1 && batchesOf(b).every((id) => BATCH_IDS.includes(id)), `${b.channel} 的類型沒有對應的批次`);
  }
  assert.deepEqual(validateOverrides(realOverrides, real), [], '人工修正指到的通路都在對照表裡（下架通路時要一起清掉它的 assign 與 add）');
  // 實際的那一份跑示範資料：不當掉、輸出通過檢查。筆數不寫死
  const r = toPlaces(fixtureElements, real, realOverrides, { today: TODAY });
  const doc = JSON.parse(serialize({ fixture: true, generatedAt: TODAY, places: r.places }));
  assert.deepEqual(validatePlaces(doc, { channels }).errors, []);
  assert.ok(r.places.length >= 1);
  const ids = new Set(real.map((b) => b.channel));
  assert.ok(r.places.every((p) => ids.has(p[0])));
});

test('下架一個通路（從對照表拿掉）：管線照跑，那個通路的店點當輪從快照消失，其他通路不受影響', () => {
  const out = tmp();
  const full = cfgDir();
  const less = cfgDir(null, (doc) => ({ ...doc, brands: doc.brands.filter((b) => b.channel !== 'seven-eleven') }));
  try {
    assert.equal(cli([`--from-dir=${FIX}`, `--out=${out}`, `--config-dir=${full}`], { BUILD_DATE: '2026-12-17' }).status, 0);
    const before = readJson(join(out, 'places.json')).places;
    const had = before.filter((p) => p[0] === 'seven-eleven').length;
    assert.ok(had >= 30, '7-ELEVEN 是示範資料裡最大的通路（占四分之一以上）');
    const res = cli([`--from-dir=${FIX}`, `--out=${out}`, `--config-dir=${less}`, `--report=${join(out, 'report.md')}`]);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stdout, /aborted=false/, '拿掉的通路不計入總量檢查，不會因為少了四分之一就整次放棄');
    const doc = readJson(join(out, 'places.json'));
    const meta = readJson(join(out, 'meta.json'));
    assert.deepEqual(doc.places, before.filter((p) => p[0] !== 'seven-eleven'));
    assert.equal(meta.channels['seven-eleven'], undefined);
    assert.deepEqual(validatePlaces(doc, { channels, meta }).errors, []);
    assert.deepEqual(validateMeta(meta, doc), []);
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), new RegExp(`seven-eleven：對照表已沒有這個通路，上一份的 ${had} 筆不再保留`));
    // 加回來：當成第一次收進來的通路，不隔離
    assert.equal(cli([`--from-dir=${FIX}`, `--out=${out}`, `--config-dir=${full}`], { BUILD_DATE: '2026-12-31' }).status, 0);
    assert.deepEqual(readJson(join(out, 'places.json')).places, before);
    // 對照表拿掉了通路，但 overrides.json 還有指到它的人工修正：設定錯誤，結束碼 1，不寫檔
    const stale = cfgDir(null, (doc) => ({ ...doc, brands: doc.brands.filter((b) => b.channel !== 'feds') }));
    try {
      const text = readFileSync(join(out, 'places.json'), 'utf8');
      const bad = cli([`--from-dir=${FIX}`, `--out=${out}`, `--config-dir=${stale}`]);
      assert.equal(bad.status, 1);
      assert.match(bad.stderr + bad.stdout, /overrides\.json: assign 第 1 筆 channel 不在對照表/);
      assert.equal(readFileSync(join(out, 'places.json'), 'utf8'), text);
    } finally { rmSync(stale, { recursive: true, force: true }); }
  } finally { for (const d of [out, full, less]) rmSync(d, { recursive: true, force: true }); }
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
  // branchSuffix（選填）：只能是門市名允許的結尾字，免得對照表寫錯就把任意文字接到每一家的名稱後面
  for (const branchSuffix of BRANCH_ENDS) assert.deepEqual(one({ branchSuffix }), { errors: [], warnings: [] }, branchSuffix);
  for (const branchSuffix of ['', '好康', '店 ', 'line店', 5, null]) assert.ok(broken({ branchSuffix }), String(branchSuffix));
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
  const v1 = docOf([['a', 'n1', 2500000, 12150000, '松高'], ['a', 'n2', 2500001, 12150001, '景美店'], ['a', 'n3', 2500002, 12150002, '台南仁德']]);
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
  assert.deepEqual(validateMeta({ ...meta, areasChecked: false, pending: [['a', 'w5', 2503500, 12156600, '', TODAY], ['familymart', 'n222', 2503500, 12156600, '市府二店', '2026-12-28']] }, doc), []);
  assert.ok(validateMeta({ ...meta, pending: [['familymart', 'n222', 2503500, 12156600, '市府二店', '2026-12-28'], ['a', 'w5', 2503500, 12156600, '', TODAY]] }, doc).length > 0, 'pending 要依通路、元素排序');
  assert.deepEqual(validateMeta({ ...meta, areasPending: [['d-123', '信義區', TODAY]] }, doc), []);
  assert.ok(validateMeta({ ...meta, areasPending: [['d-123', '加我line區', TODAY]] }, doc).length > 0);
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
  // geo-match.mjs 的 typesOfBatch()（把關用來推算通路依賴哪幾批）要和這裡的查詢條件一致
  for (const batch of BATCHES) {
    const expand = (parts) => parts.flatMap((p) => p.tag[1].replace(/^\^\(?|\)?\$$/g, '').split('|').map((v) => `${p.tag[0]}=${v}`)).sort();
    assert.deepEqual([...typesOfBatch(batch.id, { onlyFull: true })].sort(), expand(batch.parts.filter((p) => !p.any)), `第 ${batch.id} 批整個類型全抓的部分`);
    assert.deepEqual([...typesOfBatch(batch.id)].sort(), [...new Set(expand(batch.parts))].sort(), `第 ${batch.id} 批涵蓋的類型`);
  }
  assert.deepEqual(typesOfBatch('Z'), []);
  for (const b of brands) {
    assert.deepEqual(batchesOf(b), [b.batch], `${b.channel}：寫了 batch 就依賴那一批`);
    for (const t of b.types) assert.ok(typesOfBatch(b.batch).includes(t), `${b.channel} 的 ${t}`);
    assert.deepEqual(typesOf({ tags: Object.fromEntries([b.types[0].split('=')]) }), [b.types[0]]);
  }
  assert.deepEqual(batchesOf({ channel: 'x', types: ['shop=convenience', 'shop=supermarket'] }), ['A', 'B'], '沒寫 batch：由 types 推算');
  assert.deepEqual(batchesOf({ channel: 'x', types: ['amenity=cafe'] }), [], '只被「部分抓」的批次涵蓋的類型推算不出來，對照表要寫 batch');
  for (const batch of BATCHES) {
    const q = buildQuery(batch, brands);
    const lines = q.split('\n');
    assert.equal(lines[0], '[out:json][timeout:90][maxsize:134217728];', '先宣告小的資源');
    assert.equal(buildQuery(batch, brands, 1).split('\n')[0], '[out:json][timeout:180][maxsize:268435456];', '調高一級');
    assert.equal(buildQuery(batch, brands, 9).split('\n')[0], '[out:json][timeout:180][maxsize:268435456];', '最多調一次');
    assert.equal(buildQuery(batch, brands, 1).split('\n').slice(1).join('\n'), lines.slice(1).join('\n'), '只有宣告不同');
    assert.equal(lines[1], AREA);
    assert.equal(AREA, 'area["ISO3166-1"="TW"][admin_level=2]->.tw;');
    assert.equal(lines.at(-1), 'out tags center qt;');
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
  assert.deepEqual(QUERY_LEVELS, [{ timeout: 90, maxsize: 134217728 }, { timeout: 180, maxsize: 268435456 }]);
  // 地名批：22 個縣市各一段，每段用 out count 當分隔
  const g = buildAreaQuery().split('\n');
  assert.equal(g[0], '[out:json][timeout:90][maxsize:134217728];');
  assert.equal(g.length, 1 + COUNTIES.length);
  assert.equal(COUNTIES.length, 22);
  assert.equal(new Set(COUNTIES.map((c) => c[0])).size, 22);
  for (const [i, [iso]] of COUNTIES.entries()) {
    assert.match(iso, /^TW-[A-Z]{3}$/);
    assert.equal(g[i + 1], `area["ISO3166-2"="${iso}"]->.a; node["place"~"^(city|town|suburb)$"](area.a); out body qt; out count;`);
  }
  assert.equal(AREA_BATCH.id, 'G');
  assert.ok(!BATCH_IDS.includes('G'), '地名批不算在店點的批次裡（失敗不影響店點）');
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
  // 聯絡資訊：OVERPASS_CONTACT 優先；沒有就用 SITE_URL 加 about/；都沒有就不接（不預設帶 repo 網址）
  assert.equal(contactOf({ OVERPASS_CONTACT: ' ops@example.com ', SITE_URL: 'https://example.com/' }), 'ops@example.com');
  assert.equal(contactOf({ SITE_URL: 'https://example.com/luopan/' }), 'https://example.com/luopan/about/');
  assert.equal(contactOf({ SITE_URL: 'https://example.com' }), 'https://example.com/about/');
  // 查核發現（PH-3）：兩個變數都沒有（或 SITE_URL 不是 https）時，原本 User-Agent 不帶任何聯絡資訊就送出去。
  // 改成退回建置用的同一個預設正式網址的關於頁；repo 網址仍然不帶
  assert.equal(contactOf({ SITE_URL: 'http://example.com/' }), `${DEFAULT_SITE_URL}/about/`);
  assert.equal(contactOf({ GITHUB_REPOSITORY: 'someone/private-repo' }), `${DEFAULT_SITE_URL}/about/`);
  assert.equal(contactOf({ OVERPASS_CONTACT: '', SITE_URL: '' }), `${DEFAULT_SITE_URL}/about/`, 'GitHub Actions 的 vars 沒設時是空字串');
  assert.equal(userAgent(contactOf({})), `shengqian-luopan-geo/1.0 (+${DEFAULT_SITE_URL}/about/)`);
  assert.match(DEFAULT_SITE_URL, /^https:\/\/[a-z0-9.-]+$/);
  assert.deepEqual([{}, { SITE_URL: '' }, { SITE_URL: 'http://example.com' }, { SITE_URL: 'https://example.com' }, { OVERPASS_CONTACT: 'ops@example.com' }, { OVERPASS_CONTACT: ' ' }].map((e) => contactIsDefault(e)), [true, true, true, false, false, true]);
  // 名額查詢
  assert.equal(statusUrl('https://overpass-api.de/api/interpreter'), 'https://overpass-api.de/api/status');
  assert.equal(statusUrl('http://127.0.0.1:4301/api/interpreter?x=1'), 'http://127.0.0.1:4301/api/status');
  assert.equal(statusUrl('https://mirror.example/overpass'), 'https://mirror.example/api/status');
  assert.deepEqual(parseStatus('Connected as: 123\nCurrent time: 2026-12-24T04:00:00Z\nRate limit: 2\n2 slots available now.\nCurrently running queries (pid, space limit, time limit, start time):\n'), { kind: 'available' });
  assert.deepEqual(parseStatus('Rate limit: 2\nSlot available after: 2026-12-24T04:00:40Z, in 40 seconds.\nSlot available after: 2026-12-24T04:00:12Z, in 12 seconds.\n'), { kind: 'wait', seconds: 12 });
  assert.deepEqual(parseStatus('Rate limit: 2\n1 slots available now.\nSlot available after: 2026-12-24T04:00:40Z, in 40 seconds.\n'), { kind: 'available' }, '還有一個名額就可以送');
  assert.deepEqual(parseStatus('0 slots available now.\n'), { kind: 'unknown' });
  assert.deepEqual(parseStatus('<html>502 Bad Gateway</html>'), { kind: 'unknown' });
  assert.deepEqual(parseStatus(undefined), { kind: 'unknown' });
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
    assert.deepEqual([strict.errors, strict.warnings, strict.unusable, strict.places.length], [[], [], false, 132], '輸出通過 validatePlaces()');
    assert.equal(doc.generatedAt, TODAY);
    assert.equal(doc.osmBase, '2026-12-24T02:58:17Z');
    assert.equal(doc.places.length, 132);
    assert.deepEqual([meta.pending, meta.areasChecked], [[], false], '第一次產生：沒有待觀察；示範資料不夠做地名檢核');
    assert.deepEqual(validatePlacesDoc(doc, { channelIds: brands.map((b) => b.channel) }), []);
    assert.deepEqual(validateMeta(meta, doc), []);
    assert.ok(Object.values(meta.channels).every((c) => c.carried === false && c.fetchedAt === TODAY));
    assert.deepEqual(readdirSync(out).sort(), ['meta.json', 'places.json', 'report.md'], '不留暫存檔');
    const report = readFileSync(join(out, 'report.md'), 'utf8');
    assert.match(report, /已寫入 132 筆/);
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

test('readBatchesFromDir：缺檔、不是 JSON、帶 remark 都算失敗；G.json 沒給不算失敗', () => {
  const batches = readBatchesFromDir(FIX, () => {});
  assert.ok(BATCH_IDS.every((id) => batches[id].ok && batches[id].fixture === true && typeof batches[id].text === 'string'));
  assert.deepEqual([batches.G.ok, batches.G.skipped], [false, true]);
  const dir = tmp();
  try {
    cpSync(join(FIX, 'remark.json'), join(dir, 'A.json'));
    writeFileSync(join(dir, 'B.json'), '<html>');
    writeFileSync(join(dir, 'C.json'), '{"version":0.6}');
    cpSync(AREA_FIX, join(dir, 'G.json'));
    const r = readBatchesFromDir(dir, () => {});
    assert.deepEqual(BATCH_IDS.map((id) => [r[id].ok, !!r[id].skipped]), BATCH_IDS.map(() => [false, false]));
    assert.match(r.A.error, /remark/);
    assert.equal(r.D.error, '檔案不存在');
    assert.deepEqual([r.G.ok, r.G.fixture, r.G.elements.length], [true, true, 34]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- 報告 ----

const EVIL = ['@someuser', '![x](https://example.com/a.png)', '<img src=x>', '[點我](https://example.com)', '有`反引號`的字', '第一行\n# 第二行', '超過四十個字'.repeat(10), 'www.example.com/x', 'javascript://x', '@a\u200b@b\u202e'];

test('mdSafe：外部字串一律變成一段行內程式碼，沒有提及、連結、圖片語法', () => {
  for (const s of EVIL) {
    const out = mdSafe(s);
    assert.match(out, /^`[^`]+`$/u, `${JSON.stringify(s)}：包在一對反引號裡，中間沒有反引號`);
    assert.ok(!out.includes('@'), `${JSON.stringify(s)}：沒有半形 @`);
    assert.ok(!/http/i.test(out), `${JSON.stringify(s)}：沒有 http`);
    assert.ok(!/[<>[\]()!#|\n\r]/.test(out), `${JSON.stringify(s)}：語法字元都換成全形`);
    assert.ok([...out].length <= 42, `${JSON.stringify(s)}：長度不超過 42`);
  }
  assert.equal(mdSafe('@someuser'), '`＠someuser`');
  assert.equal(mdSafe('![x](https://example.com/a.png)'), '`！［x］（［網址］example.com/a.png）`');
  assert.equal(mdSafe('<img src=x>'), '`＜img src=x＞`');
  assert.equal(mdSafe('[點我](https://example.com)'), '`［點我］（［網址］example.com）`');
  assert.equal(mdSafe('松高門市'), '`松高門市`');
  assert.equal(mdSafe(''), '` `');
  assert.equal(mdSafe(null), '` `');
  assert.equal(mdSafe('```'), '` `');
  assert.equal(mdSafe('一二三四五六七八九十', 5), '`一二三四五`', '可以指定長度');
  assert.equal(mdSafe('ftp://x.example/a'), '`［網址］x.example/a`', '其他通訊協定也換掉');
});

/** 組一份 report() 的輸入：用真的 toPlaces() 與 gate() 的結果，批次結果用假的。 */
function reportCtx({ elements, prev = null, prevMeta = null, opts = {}, patch = {} }) {
  const result = toPlaces(elements, brands, {}, { today: TODAY });
  const gateBrands = brands.map((b) => ({ ...b, expect: [0, 99999] }));
  const gated = gate(prev, prevMeta, { places: result.places, generatedAt: TODAY, osmBase: null }, gateBrands, opts);
  const prevCounts = new Map();
  for (const p of prev || []) prevCounts.set(p[0], (prevCounts.get(p[0]) || 0) + 1);
  const matchedCounts = new Map();
  for (const p of result.places) matchedCounts.set(p[0], (matchedCounts.get(p[0]) || 0) + 1);
  const batch = (els) => ({ ok: true, elements: els, osmBase: null, stale: false, endpoint: 'https://overpass.example/api/interpreter', attempts: [], ms: 1200, error: '' });
  const batches = Object.fromEntries(BATCH_IDS.map((id) => [id, batch(id === 'A' ? elements : [])]));
  batches.G = { ok: false, skipped: true, elements: [], osmBase: null, stale: false, endpoint: null, attempts: [], ms: 0, error: '沒有執行' };
  return {
    today: TODAY, mode: '測試', dryRun: false, outcome: gated.abort ? '整次放棄，舊檔原封不動' : `已寫入 ${gated.places.length} 筆`, outDir: '/tmp/x', osmBase: null, stale: [],
    batchList: [...BATCHES, AREA_BATCH], batches, brands, prevCounts, prevTotal: (prev || []).length, matchedCounts, result, gated,
    unmatchedByBatch: new Map([['A', result.unmatched]]), budget: { minutes: 20, hit: false }, accept: { drop: [], new: [] }, scrubbed: 0, warnings: [], namesFile: 'geo-names.txt',
    areas: { seed: false, check: [], checked: false, gen: null, note: '' }, ...patch,
  };
}
const seven = (id, branch, lat = 25.04, lon = 121.5) => node(id, { shop: 'convenience', brand: '7-ELEVEN', 'brand:wikidata': 'Q259340', name: '7-ELEVEN', branch }, lat, lon);

test('report：惡意名稱不會變成可解析的提及、連結或圖片；本週新增、轉正與改名一節列出全部項目', () => {
  // 上一份：100 家 7-ELEVEN。這一輪：其中 4 家被改成惡意名稱、另外新增 6 家（名稱也是惡意的），外加沒比對到與範圍外的惡意名稱
  const base = Array.from({ length: 100 }, (_, i) => seven(1000 + i, `第${'一二三四五六七八九十'[i % 10]}${'甲乙丙丁戊己庚辛壬癸'[Math.floor(i / 10)]}門市`, 25.04 + (i % 20) * 0.001, 121.5 + Math.floor(i / 20) * 0.001));
  const prev = toPlaces(base, brands, {}, { today: TODAY }).places;
  assert.equal(prev.length, 100);
  const evilNames = ['@someuser 來領獎店', '![x](https://example.com/a.png)', '<img src=x onerror=alert(1)>', '[點我](https://example.com)店', '加我line領優惠店', '刷卡回饋5成加賴abc123'];
  const changed = base.map((e, i) => (i < 4 ? seven(e.id, evilNames[i], e.lat, e.lon) : e));
  const added = evilNames.map((n, i) => seven(2000 + i, n, 25.08 + i * 0.001));
  const noise = [
    node(3001, { shop: 'convenience', name: '壞名字 `|<img src=x onerror=alert(1)> @everyone [連結](https://evil.example)\n# 標題' }),
    node(3002, { shop: 'convenience', name: '@org/team 請看 https://evil.example/login' }),
    seven(3003, '![y](http://evil.example/b.png)', 24.48, 118.09), // 廈門：被台灣範圍擋掉，名稱會出現在報告
    node(3004, { shop: 'convenience', brand: 'OK超商', name: '全家便利商店 @both <b>' }), // 同時符合兩個通路
  ];
  const ctx = reportCtx({ elements: [...changed, ...added, ...noise], prev, prevMeta: { generatedAt: '2026-12-17', pending: [] } });
  ctx.batches.E = { ...ctx.batches.E, ok: false, error: 'HTTP 429：<html>@admin see https://evil.example/status</html>', attempts: [{ n: 1, url: 'https://overpass.example/api/interpreter', kind: 'http', status: 429, ms: 10, note: 'HTTP 429：@admin [x](https://evil.example)' }] };
  ctx.areas = { seed: true, checked: false, note: '', check: [{ id: 'taipei-city', name: '台北市政府', group: '台北市', kind: 'city', stores2km: 0, convenienceM: null, pending: true }],
    gen: { ok: true, reason: '', count: 3, first: false, doc: { v: 1, src: 'osm', areas: [] }, dropped: { badName: 1, sameAsGroup: 0, duplicate: 0, outside: 0, noStore: 0, seedPending: 0 },
      badSamples: ['加我line領優惠區 @someuser [點我](https://example.com)'], noStore: [], quarantined: [{ id: 'd-5', name: '信義區', group: '台北市', kind: 'renamed', was: '大安區' }], promoted: [], pending: [] } };
  assert.equal(ctx.gated.abort, false);
  const text = report(ctx);
  // 整份報告：沒有可解析的提及、連結、圖片，也沒有任何來自輸入的網址
  assert.ok(!text.includes('@'), '沒有半形 @');
  assert.ok(!text.includes(']('), '沒有 Markdown 連結或圖片語法');
  assert.ok(!/<img|<b>|<html|<script/i.test(text), '沒有來自輸入的標籤');
  assert.ok(!/https?:|:\/\/|www\./i.test(text), '整份報告沒有網址的開頭（http:、https:、://、www.）');
  assert.ok(!/example|evil/i.test(text.replace(/`[^`\n]*`/g, '')), '來自輸入的文字都在行內程式碼裡');
  assert.ok(!text.includes('\n# 標題'), '名稱裡的換行不會變成標題');
  assert.deepEqual(text.split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => l.replace(/ \d{4}-\d{2}-\d{2}$/, '')), [
    '# 店點更新報告', '## 各通路筆數', '## 沿用、不收與放棄', '## 本週新增（待觀察）、轉正與改名的門市', '## 門市名不合規則而清空的（畫面顯示「未命名門市」）',
    '## 沒比對到的名稱（類型在白名單內；各批前 50 名）', '## 同時符合兩個通路的元素', '## 被台灣範圍（inTaiwan）擋掉的元素', '## 排除的元素（歇業、沒有座標、人工排除、去重）', '## 地名檢核與地名表', '## 各批查詢',
  ], '報告的章節固定，外部文字不會多出標題');
  // 沒比對到的名稱放在行內程式碼裡
  const line = text.split('\n').find((l) => l.includes('壞名字'));
  assert.ok(line, '報告要列出沒比對到的名稱');
  assert.match(line, /`壞名字 [^`]*`×1/u);
  // 本週新增、轉正與改名：10 列全部列出（4 筆改名、6 筆新增），都是待觀察
  const section = text.slice(text.indexOf('## 本週新增'), text.indexOf('## 門市名不合規則'));
  const rows = section.split('\n').filter((l) => l.startsWith('| 待觀察 |'));
  assert.equal(rows.length, 10);
  assert.equal(rows.filter((l) => l.includes('| 改名 |')).length, 4);
  assert.equal(rows.filter((l) => l.includes('| 新增 |')).length, 6);
  assert.ok(rows.every((l) => /\| `seven-eleven` \| `n\d+` \|/.test(l)), '每列有通路與來源元素');
  assert.match(section, /`第一甲門市`/, '改名的列出原本的門市名');
  assert.match(section, /共 10 列。/);
  assert.equal(ctx.gated.quarantined.length, 10);
  assert.ok(ctx.gated.places.every((p) => p[4] === '' || /門市$/.test(p[4])), '這一輪輸出的還是舊值');
  // 清空的樣本、失敗的批次、地名的樣本都過濾過
  assert.match(text, /`加我line領優惠店`/);
  assert.match(text, /`someuser 來領獎店`/, '去掉開頭的 @ 之後看起來像門市名的招攬字樣，一樣被清空並列在樣本裡');
  assert.match(text, /第 E 批失敗：`HTTP 429：＜html＞＠admin see ［網址］evil\.example\/status＜\/html＞`/u);
  assert.match(text, /`加我line領優惠區 ＠someuser ［點我］（［網址］exampl`/u, '超過 40 個字的截斷');
  assert.match(text, /連線的時間預算：20 分鐘，沒有用完/);
  // 門市名清單（純文字，上傳成 artifact）：列出同樣的 10 列，裡面的門市名都已通過 validBranch()
  const names = namesText(ctx).split('\n');
  const listed = names.filter((l) => l.startsWith('待觀察\t'));
  assert.equal(listed.length, 10);
  assert.ok(listed.every((l) => { const f = l.split('\t'); return f.length === 7 && (f[5] === '' || validBranch(f[5])); }));
  assert.ok(!names.join('\n').includes('@') && !/http|<|\]\(/i.test(names.join('\n')));
});

test('report：本週新增超過 300 列時截斷並註明；第一次收進來的通路註明不隔離；放行、預算、放棄都寫出來', () => {
  const base = Array.from({ length: 20 }, (_, i) => seven(1000 + i, '', 25.04 + i * 0.001));
  const prev = toPlaces(base, brands, {}, { today: TODAY }).places;
  const many = Array.from({ length: 350 }, (_, i) => seven(5000 + i, `模擬${i}號門市`, 24.0 + Math.floor(i / 50) * 0.01, 120.6 + (i % 50) * 0.002));
  const ctx = reportCtx({ elements: [...base, ...many], prev, opts: { acceptNew: ['seven-eleven'] }, patch: { accept: { drop: [], new: ['seven-eleven'] }, scrubbed: 12, warnings: ['通路 momo 是純線上通路'] } });
  assert.equal(ctx.gated.promoted.length, 350);
  const text = report(ctx);
  const section = text.slice(text.indexOf('## 本週新增'), text.indexOf('## 門市名不合規則'));
  assert.equal(section.split('\n').filter((l) => l.startsWith('| 已放行 |')).length, 300);
  assert.match(section, /共 350 列，這裡只列前 300 列；完整清單在這次執行的 artifact 裡的 `geo-names\.txt`。/);
  assert.equal(namesText(ctx).split('\n').filter((l) => l.startsWith('已放行\t')).length, 350, '門市名清單不截斷');
  assert.match(text, /這一次放行：accept_new=`seven-eleven`/);
  assert.match(text, /上一份快照裡有 12 筆門市名不合現在的規則/);
  assert.match(text, /設定檔提醒：`通路 momo 是純線上通路`/);
  assert.equal(report({ ...ctx, limit: 5 }).split('\n').filter((l) => l.startsWith('| 已放行 |')).length, 5, '上限可以調');
  // 沒有舊資料：全部第一次收，不隔離，全量門市名列在清單檔
  const first = reportCtx({ elements: [...base, ...many.slice(0, 30)] });
  const firstText = report(first);
  assert.match(firstText, /第一次收進來的通路（`seven-eleven`，共 50 筆）不隔離，直接上線/);
  assert.equal(namesText(first).split('\n').filter((l) => l.startsWith('seven-eleven\t')).length, 50);
  // 整次放棄、時間預算用完
  const aborted = reportCtx({ elements: [], patch: { budget: { minutes: 0, hit: true } } });
  assert.equal(aborted.gated.abort, true);
  const abortedText = report(aborted);
  assert.match(abortedText, /整次放棄/);
  assert.match(abortedText, /連線的時間預算：0 分鐘，\*\*已用完\*\*/);
  assert.ok(namesText(aborted).includes('：0 列'));
});

// ---- 地名表與地名檢核 ----

const AREA_FIX = join(FIX, 'areas/G.json');
const SEED = { v: 1, src: 'seed', areas: [
  { id: 'taipei-main-station', name: '台北車站', group: '台北市', lat: 25.048, lng: 121.517, kind: 'station' },
  { id: 'taipei-city', name: '台北市政府', group: '台北市', lat: 25.04, lng: 121.56, kind: 'city' },
  { id: 'kinmen-county', name: '金門縣政府', group: '金門縣', lat: 24.43, lng: 118.32, kind: 'city' },
  { id: 'thsr-zuoying', name: '高鐵左營站', group: '高雄市', lat: 22.687, lng: 120.308, kind: 'station' },
] };
const fixturePlaces = () => toPlaces(fixtureElements, brands, overrides, { today: TODAY }).places;

test('splitAreaBlocks：依 count 分隔對回 22 個縣市；分隔數或筆數對不上就整批不採用', () => {
  const g = readJson(AREA_FIX);
  assert.equal(g.fixture, true);
  const sp = splitAreaBlocks(g.elements);
  assert.equal(sp.ok, true, sp.error);
  assert.deepEqual(sp.blocks.map((b) => b.group), COUNTIES.map((c) => c[1]));
  assert.deepEqual(sp.blocks.filter((b) => b.nodes.length).map((b) => [b.group, b.nodes.length]), [['台北市', 7], ['澎湖縣', 2], ['金門縣', 3]]);
  const counts = g.elements.filter((e) => e.type === 'count');
  assert.equal(counts.length, 22);
  // 少一個分隔、多一個分隔、筆數對不上、最後一段沒有分隔
  const idx = g.elements.findIndex((e) => e.type === 'count');
  assert.equal(splitAreaBlocks(g.elements.filter((_, i) => i !== idx)).ok, false);
  assert.equal(splitAreaBlocks([...g.elements, counts[0]]).ok, false);
  assert.equal(splitAreaBlocks(g.elements.map((e) => (e === counts[1] ? { ...e, tags: { ...e.tags, total: '99' } } : e))).ok, false);
  assert.equal(splitAreaBlocks([...g.elements, g.elements.find((e) => e.type === 'node')]).ok, false);
  assert.equal(splitAreaBlocks([]).ok, false);
  assert.equal(splitAreaBlocks(null).ok, false);
  assert.match(splitAreaBlocks([]).error, /應該是 22 個/);
  // 縣市清單可以換（測試用）
  const two = splitAreaBlocks([{ type: 'node', id: 1 }, { type: 'count', tags: { nodes: '1' } }, { type: 'count', tags: { total: 0 } }], [['TW-AAA', '甲市'], ['TW-BBB', '乙縣']]);
  assert.deepEqual(two.blocks.map((b) => [b.group, b.nodes.length]), [['甲市', 1], ['乙縣', 0]]);
});

test('checkAreas：1 公里內沒有超商的縣市中心與車站列為待確認', () => {
  const places = fixturePlaces();
  const chk = checkAreas(SEED, places);
  assert.deepEqual(chk.map((c) => [c.id, c.pending]), [['taipei-main-station', false], ['taipei-city', true], ['kinmen-county', false], ['thsr-zuoying', true]]);
  assert.ok(chk[0].stores2km > 50 && chk[0].convenienceM < 100, '台北車站旁邊就有超商');
  assert.ok(chk[1].convenienceM > 1000, '示範資料沒有涵蓋市政府一帶');
  assert.equal(chk[3].stores2km, 0);
  assert.deepEqual(checkAreas(SEED, []).map((c) => [c.convenienceM, c.pending]), [[null, true], [null, true], [null, true], [null, true]]);
  // 只有超商算數：附近只有加油站不算通過
  const st = { id: 's', name: '某車站', group: '台北市', lat: 25.0, lng: 121.5, kind: 'station' };
  assert.equal(checkAreas([st], [['cpc', 'n1', 2500000, 12150000, '']])[0].pending, true);
  assert.deepEqual(checkAreas([st], [['familymart', 'n1', 2500500, 12150000, '']])[0], { id: 's', name: '某車站', group: '台北市', kind: 'station', stores2km: 1, convenienceM: 553, pending: false });
  assert.equal(checkAreas([st], [['familymart', 'n1', 2500950, 12150000, '']])[0].pending, true, '約 1,050 公尺');
  assert.equal(checkAreas([st], [['familymart', 'n1', 2500900, 12150000, '']])[0].pending, false, '約 995 公尺');
  // 鄉鎮市區（district）不列待確認
  assert.equal(checkAreas([{ ...st, kind: 'district' }], [])[0].pending, false);
  // 全部通過時 areasChecked 才是真（管線的寫法）
  const allOk = (list) => list.length > 0 && list.every((c) => !c.pending);
  assert.equal(allOk(chk), false);
  assert.equal(allOk(checkAreas({ areas: [SEED.areas[0], SEED.areas[2]] }, places)), true);
});

test('toAreas：名稱不合規則的丟掉、筆數不在範圍內不採用、輸出含 taipei-main-station、新地名隔離一輪', () => {
  const places = fixturePlaces();
  const blocks = splitAreaBlocks(readJson(AREA_FIX).elements).blocks;
  // 預設門檻 150 到 500：示範資料只有 7 筆合格，不採用
  const few = toAreas(blocks, SEED, places, { today: TODAY });
  assert.deepEqual([few.ok, few.doc, few.count], [false, null, 7]);
  assert.match(few.reason, /7 筆，不在 150 到 500 筆的範圍內/);
  assert.equal(toAreas(blocks, SEED, places, { min: 1, max: 6 }).ok, false, '太多也不採用');
  const t = toAreas(blocks, SEED, places, { min: 5, max: 10, today: TODAY });
  assert.equal(t.ok, true, t.reason);
  assert.equal(t.first, true);
  assert.deepEqual(t.dropped, { badName: 2, sameAsGroup: 1, duplicate: 1, outside: 1, noStore: 2, seedPending: 2 });
  assert.deepEqual(t.badSamples, ['天母', '加我line領優惠區 @someuser [點我](https://example.com)']);
  assert.deepEqual(t.noStore, ['湖西鄉', '金湖鎮'], '5 公里內沒有店點的不輸出');
  assert.deepEqual(t.doc.areas.map((a) => [a.id, a.name, a.group, a.kind]), [
    ['taipei-main-station', '台北車站', '台北市', 'station'],
    ['d-99000000000101', '中正區', '台北市', 'district'],
    ['d-99000000000103', '信義區', '台北市', 'district'],
    ['d-99000000000102', '大安區', '台北市', 'district'],
    ['d-99000000000108', '馬公市', '澎湖縣', 'district'],
    ['kinmen-county', '金門縣政府', '金門縣', 'city'],
    ['d-99000000000110', '金城鎮', '金門縣', 'district'],
  ], '種子裡通過檢核的在各縣市最前面；沒通過檢核的種子（市政府、左營）不輸出');
  assert.deepEqual(t.doc.areas[1], { id: 'd-99000000000101', name: '中正區', group: '台北市', lat: 25.032, lng: 121.518, kind: 'district' }, '座標四捨五入到小數 3 位');
  assert.deepEqual([t.pending, t.quarantined], [[], []], '第一次產生不隔離');
  const text = serializeAreas(t.doc);
  assert.deepEqual(validateAreas(JSON.parse(text)), []);
  assert.equal(text, serializeAreas(JSON.parse(text)), '來回一致');
  assert.equal(text.split('\n').length, t.doc.areas.length + 3, '一筆一行');
  assert.ok(!/[@<>(]|http|line/i.test(text), '地名表裡沒有不合規則的名稱');
  // taipei-main-station 不管檢核結果都帶著；種子沒有它就不採用
  assert.ok(toAreas(blocks, SEED, [], { min: 0, max: 10 }).doc.areas.some((a) => a.id === 'taipei-main-station'));
  assert.equal(toAreas(blocks, { areas: SEED.areas.slice(1) }, places, { min: 1 }).ok, false);
  // 第二輪：多了一個新地名、一個改名 → 都先隔離；下一輪一樣才採用
  const rename = (bs, from, to) => bs.map((b) => ({ ...b, nodes: b.nodes.map((n) => (n.tags.name === from ? { ...n, tags: { ...n.tags, name: to } } : n)) }));
  const added = blocks.map((b) => (b.group === '台北市' ? { ...b, nodes: [...b.nodes, { type: 'node', id: 99000000000199, lat: 25.045, lon: 121.52, tags: { name: '萬華區', place: 'suburb' } }] } : b));
  const second = toAreas(rename(added, '大安區', '文山區'), SEED, places, { min: 5, max: 10, prevAreas: t.doc, pending: [], today: '2026-12-31' });
  assert.equal(second.first, false);
  assert.deepEqual(second.quarantined.map((q) => [q.id, q.name, q.kind, q.was]), [['d-99000000000102', '文山區', 'renamed', '大安區'], ['d-99000000000199', '萬華區', 'new', null]]);
  assert.deepEqual(second.pending, [['d-99000000000102', '文山區', '2026-12-31'], ['d-99000000000199', '萬華區', '2026-12-31']]);
  const names2 = second.doc.areas.map((a) => a.name);
  assert.ok(names2.includes('大安區') && !names2.includes('文山區') && !names2.includes('萬華區'), '這一輪照舊');
  const tooEarly = toAreas(rename(added, '大安區', '文山區'), SEED, places, { min: 5, max: 10, prevAreas: second.doc, pending: second.pending, today: '2027-01-01', minPendingDays: 6 });
  assert.deepEqual([tooEarly.promoted, tooEarly.quarantined, tooEarly.pending], [[], [], second.pending], '還沒放滿天數：繼續觀察，日期不變');
  const third = toAreas(rename(added, '大安區', '文山區'), SEED, places, { min: 5, max: 10, prevAreas: second.doc, pending: second.pending, today: '2027-01-07', minPendingDays: 6 });
  assert.deepEqual(third.promoted.map((p) => p.name), ['文山區', '萬華區']);
  assert.deepEqual(third.pending, []);
  assert.ok(third.doc.areas.some((a) => a.name === '萬華區') && !third.doc.areas.some((a) => a.name === '大安區'));
  // 上一份是種子（src 不是 osm）：當成第一次產生
  assert.equal(toAreas(blocks, SEED, places, { min: 5, max: 10, prevAreas: SEED }).first, true);
});

// ---- 第二週、時間預算、地名批（命令列） ----

test('第二週（命令列）：新元素與改名先待觀察、下一輪轉正；--names 列出全部；--accept-new 直接放行', () => {
  const out = tmp();
  const dir = tmp();
  const cfg = cfgDir();
  const names = join(out, 'names.txt');
  const run = (day, extra = [], env = {}) => cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`, `--report=${join(out, 'report.md')}`, `--names=${names}`, ...extra], { BUILD_DATE: day, ...env });
  try {
    for (const id of BATCH_IDS) cpSync(join(FIX, `${id}.json`), join(dir, `${id}.json`));
    // 第一週：沒有舊資料，全收、不隔離；全量門市名列在清單檔
    assert.equal(run('2026-12-17').status, 0);
    const week1 = readJson(join(out, 'places.json'));
    assert.equal(week1.places.length, 132);
    assert.deepEqual(readJson(join(out, 'meta.json')).pending, []);
    assert.equal(readFileSync(names, 'utf8').split('\n').filter((l) => /^[a-z0-9-]+\tn|^[a-z0-9-]+\t[wr]/.test(l)).length, 132, '第一次收進來的通路全量列出');
    // 第二週：A 批多了 3 家新門市（其中一家的名稱是惡意的），另有一家既有門市被改名
    const a = readJson(join(FIX, 'A.json'));
    const target = a.elements.find((e) => e.id === 2326369629);
    target.tags = { ...target.tags, branch: '加我line領優惠店' };
    a.elements.push(seven(99000000000201, '模擬一門市', 25.0601, 121.5305), seven(99000000000202, '模擬二門市', 25.0611, 121.5305), seven(99000000000203, '[點我](https://example.com)門市', 25.0621, 121.5305));
    writeFileSync(join(dir, 'A.json'), JSON.stringify({ ...a }));
    const r2 = run('2026-12-24');
    assert.equal(r2.status, 0, r2.stderr + r2.stdout);
    assert.match(r2.stdout, /這一輪 4 筆進待觀察、0 筆轉正或放行/);
    assert.match(r2.stdout, /needs_attention=false changed=true aborted=false/, '有待觀察的項目不算需要處理');
    const week2 = readJson(join(out, 'places.json'));
    const meta2 = readJson(join(out, 'meta.json'));
    assert.deepEqual(week2.places, week1.places, '這一輪網站上看到的和上週一樣');
    assert.deepEqual(meta2.pending.map((p) => [p[1], p[4], p[5]]), [['n2326369629', '', '2026-12-24'], ['n99000000000201', '模擬一門市', '2026-12-24'], ['n99000000000202', '模擬二門市', '2026-12-24'], ['n99000000000203', '', '2026-12-24']]);
    const strict = validatePlaces(week2, { channels, meta: meta2 });
    assert.deepEqual([strict.errors, strict.unusable], [[], false]);
    assert.deepEqual(validateMeta(meta2, week2), []);
    const report2 = readFileSync(join(out, 'report.md'), 'utf8');
    assert.equal(report2.split('\n').filter((l) => l.startsWith('| 待觀察 |')).length, 4);
    assert.match(report2, /\| 待觀察 \| 改名 \| `seven-eleven` \| `n2326369629` \| （未命名） \| `萬翔門市` \|/);
    assert.ok(!report2.includes('](') && !/https?:/.test(report2));
    assert.equal(readFileSync(names, 'utf8').split('\n').filter((l) => l.startsWith('待觀察\t')).length, 4);
    // 同一天、隔天重跑（改了設定檔推上去、手動再跑一次）：待觀察的不會提早轉正，第一次看到的日期也不變
    for (const day of ['2026-12-24', '2026-12-25', '2026-12-29']) {
      const early = run(day);
      assert.equal(early.status, 0, early.stderr + early.stdout);
      assert.match(early.stdout, /這一輪 0 筆進待觀察、0 筆轉正或放行、4 筆繼續觀察（還沒滿 6 天）/, day);
      assert.deepEqual(readJson(join(out, 'places.json')).places, week1.places, day);
      assert.deepEqual(readJson(join(out, 'meta.json')).pending, meta2.pending, day);
    }
    assert.equal(readFileSync(join(out, 'report.md'), 'utf8').split('\n').filter((l) => l.startsWith('| 觀察中 |')).length, 4);
    // 滿 6 天之後的下一輪（排程是一週一次）：轉正
    const r3 = run('2026-12-31');
    assert.equal(r3.status, 0, r3.stderr + r3.stdout);
    assert.match(r3.stdout, /這一輪 0 筆進待觀察、4 筆轉正或放行/);
    const week3 = readJson(join(out, 'places.json'));
    assert.equal(week3.places.length, 135);
    assert.equal(week3.places.find((p) => p[1] === 'n2326369629')[4], '', '改名的換成新值（不合規則，所以是空白）');
    assert.equal(week3.places.find((p) => p[1] === 'n99000000000203')[4], '');
    assert.deepEqual(readJson(join(out, 'meta.json')).pending, []);
    assert.equal(readFileSync(join(out, 'report.md'), 'utf8').split('\n').filter((l) => l.startsWith('| 轉正 |')).length, 4);
    // --accept-new：再多 2 家，指名放行就直接採用；環境變數 GEO_ACCEPT_NEW 也可以
    a.elements.push(seven(99000000000204, '模擬四門市', 25.0631, 121.5305), seven(99000000000205, '模擬五門市', 25.0641, 121.5305));
    writeFileSync(join(dir, 'A.json'), JSON.stringify({ ...a }));
    const dry = run('2027-01-07', ['--dry-run'], { GEO_ACCEPT_NEW: 'seven-eleven' });
    assert.match(dry.stdout, /這一輪 0 筆進待觀察、2 筆轉正或放行/);
    assert.match(dry.stdout, /dry-run：會寫入 137 筆/);
    const r4 = run('2027-01-07', ['--accept-new=all']);
    assert.equal(r4.status, 0, r4.stderr + r4.stdout);
    assert.equal(readJson(join(out, 'places.json')).places.length, 137);
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /這一次放行：accept_new=`all`/);
    assert.equal(readFileSync(names, 'utf8').split('\n').filter((l) => l.startsWith('已放行\t')).length, 2);
    // 格式不對的放行值、不存在的通路：中止
    assert.equal(run('2027-01-07', ['--accept-new=Seven Eleven;rm']).status, 1);
    assert.equal(run('2027-01-07', [], { GEO_ACCEPT_NEW: 'no-such-channel' }).status, 1);
  } finally { for (const d of [out, dir, cfg]) rmSync(d, { recursive: true, force: true }); }
});

test('第二週（命令列）：既有門市旁邊多了一個帶名稱的新節點 → 既有的那一筆留著，快照不變', () => {
  const out = tmp();
  const dir = tmp();
  const cfg = cfgDir();
  const run = (day) => cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`, `--report=${join(out, 'report.md')}`], { BUILD_DATE: day });
  try {
    for (const id of BATCH_IDS) cpSync(join(FIX, `${id}.json`), join(dir, `${id}.json`));
    assert.equal(run('2026-12-17').status, 0);
    const week1 = readJson(join(out, 'places.json'));
    // 挑一家沒有門市名的 7-ELEVEN，在它旁邊約 6 公尺加一個帶名稱的新節點
    const victim = week1.places.find((p) => p[0] === 'seven-eleven' && p[4] === '' && p[1][0] === 'n' && week1.places.filter((q) => q[0] === p[0] && Math.abs(q[2] - p[2]) < 200 && Math.abs(q[3] - p[3]) < 200).length === 1);
    assert.ok(victim, '示範資料裡要有一家沒有門市名、附近沒有別家的 7-ELEVEN');
    const a = readJson(join(FIX, 'A.json'));
    a.elements.push(seven(99000000000301, '松高門市', victim[2] / 1e5 + 0.00005, victim[3] / 1e5));
    writeFileSync(join(dir, 'A.json'), JSON.stringify(a));
    for (const day of ['2026-12-24', '2026-12-31', '2027-01-07']) {
      const r = run(day);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.ok(!/進待觀察/.test(r.stdout), day);
      const doc = readJson(join(out, 'places.json'));
      assert.deepEqual(doc.places, week1.places, `${day}：既有的那一筆還在，新節點沒有取代它`);
      assert.deepEqual(readJson(join(out, 'meta.json')).pending, [], day);
    }
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /與同通路的另一筆重複（去重）：5 筆/, '示範資料原本就有 4 筆重複，加上新節點這一筆');
    // 既有的那個元素真的被刪掉之後，新節點才照一般的新元素處理（先觀察一輪）
    a.elements = a.elements.filter((e) => `n${e.id}` !== victim[1]);
    writeFileSync(join(dir, 'A.json'), JSON.stringify(a));
    assert.equal(run('2027-01-14').status, 0);
    assert.deepEqual(readJson(join(out, 'meta.json')).pending.map((p) => [p[1], p[4]]), [['n99000000000301', '松高門市']]);
    assert.ok(!readJson(join(out, 'places.json')).places.some((p) => p[1] === victim[1]));
  } finally { for (const d of [out, dir, cfg]) rmSync(d, { recursive: true, force: true }); }
});

test('toPlaces 與 report：「以前是別的店」的元素照常收錄，並在報告列出來讓人複查', () => {
  const els = [
    seven(1, '甲門市', 25.04),
    node(2, { shop: 'convenience', 'brand:wikidata': 'Q259340', name: '7-ELEVEN 乙門市', 'disused:amenity': 'restaurant' }, 25.05, 121.52), // 以前是餐廳
    node(3, { shop: 'convenience', 'brand:wikidata': 'Q259340', name: '7-ELEVEN 丙門市', 'abandoned:shop': 'clothes' }, 25.06, 121.52),
    node(4, { 'disused:shop': 'convenience', 'brand:wikidata': 'Q259340', name: '7-ELEVEN 丁門市' }, 25.07, 121.52), // 歇業：沒有現行類型（不在白名單，連比對都不會進）
    node(5, { shop: 'convenience', 'disused:shop': 'convenience', 'brand:wikidata': 'Q259340', name: '7-ELEVEN 戊門市' }, 25.08, 121.52), // 歇業但現行標記沒拿掉
    node(6, { shop: 'convenience', 'brand:wikidata': 'Q259340', name: '7-ELEVEN 己門市', 'disused:amenity': 'restaurant' }, 25.04002, 121.517), // 和甲門市重複的話不列
  ];
  const r = toPlaces(els, brands, {}, { today: TODAY });
  assert.deepEqual(r.places.map((p) => p[1]), ['n1', 'n2', 'n3', 'n6']);
  assert.deepEqual(r.lifecycleKept, [{ osm: 'n2', channel: 'seven-eleven', tag: 'disused:amenity' }, { osm: 'n3', channel: 'seven-eleven', tag: 'abandoned:shop' }, { osm: 'n6', channel: 'seven-eleven', tag: 'disused:amenity' }]);
  assert.deepEqual(r.dropped, [{ osm: 'n5', channel: 'seven-eleven', reason: 'disused:shop' }]);
  const text = report(reportCtx({ elements: els }));
  assert.match(text, /另有 3 筆帶著「這裡以前是什麼」的標記（`disused:amenity` 2 筆、`abandoned:shop` 1 筆），但現行的類型標記還在，照常收錄。.*`data\/geo\/overrides\.json` 的 `exclude`。前 3 筆：`n2`、`n3`、`n6`/);
  assert.match(text, /- disused:shop：1 筆/);
  // 沒有這種元素就不出現那一段
  assert.ok(!report(reportCtx({ elements: [seven(1, '甲門市', 25.04)] })).includes('以前是什麼'));
});

test('資料時間（osmBase）只認 YYYY-MM-DDTHH:MM:SSZ：Date.parse 讀得懂的其他寫法一律當成沒有', async () => {
  const evil = '24 Dec 2026 02:58:17 GMT (@everyone [x](https://evil.example/a) <img src=x>)';
  assert.ok(!Number.isNaN(Date.parse(evil)), '這個字串 Date.parse 讀得懂（括號裡的字被當成註解），所以不能只靠 Date.parse 把關');
  assert.equal(validOsmBase('2026-12-24T02:58:17Z'), true);
  for (const bad of [evil, '2026-12-24', '2026-12-24T02:58:17+08:00', '2026-12-24T02:58:17.123Z', '2026-12-24 02:58:17Z', ' 2026-12-24T02:58:17Z', '2026-12-24T02:58:17Z\n', '2026-13-45T00:00:00Z', 'Dec 24, 2026 (<b>)', '', null, undefined, 1798081097000, {}]) {
    assert.equal(validOsmBase(bad), false, JSON.stringify(bad));
  }
  // 快照與 meta 的驗證器
  assert.equal(validatePlaces(docOf(rowsOf('a', 3), { osmBase: evil })).unusable, true);
  assert.equal(validatePlaces(docOf(rowsOf('a', 3), { osmBase: '2026-12-24' })).unusable, true);
  assert.equal(validatePlaces(docOf(rowsOf('a', 3))).unusable, false);
  const doc = docOf(rowsOf('a', 3));
  const meta = { v: 1, generatedAt: TODAY, osmBase: doc.osmBase, total: 3, channels: { a: { count: 3, fetchedAt: TODAY, carried: false } } };
  assert.deepEqual(validateMeta(meta, doc), []);
  assert.deepEqual(validateMeta({ ...meta, osmBase: null }, doc), []);
  assert.ok(validateMeta({ ...meta, osmBase: evil }, doc).some((e) => /osmBase/.test(e)));
  // 連線：伺服器回的資料時間格式不對 → 當成沒有
  const s = await fakeOverpass(() => ({ body: okBody([el('n2326369629')], evil) }));
  try {
    const r = await requestOverpass(s.url, buildQuery(A, brands), {});
    assert.deepEqual([r.kind, r.elements.length, r.osmBase], ['ok', 1, null]);
  } finally { await s.close(); }
  // 離線重播：六批的資料時間都被換成那個字串 → 快照的 osmBase 是 null，報告與標準輸出都沒有它
  const dir = tmp();
  const out = tmp();
  try {
    for (const id of BATCH_IDS) { const j = readJson(join(FIX, `${id}.json`)); j.osm3s = { ...j.osm3s, timestamp_osm_base: evil }; writeFileSync(join(dir, `${id}.json`), JSON.stringify(j)); }
    assert.ok(BATCH_IDS.every((id) => readBatchesFromDir(dir, () => {})[id].osmBase === null));
    const res = cli([`--from-dir=${dir}`, `--out=${out}`, `--report=${join(out, 'report.md')}`]);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const written = readJson(join(out, 'places.json'));
    assert.equal(written.osmBase, null);
    assert.deepEqual(validatePlaces(written, { channels, meta: readJson(join(out, 'meta.json')) }).errors, []);
    for (const text of [readFileSync(join(out, 'report.md'), 'utf8'), readFileSync(join(out, 'places.json'), 'utf8'), readFileSync(join(out, 'meta.json'), 'utf8'), res.stdout]) {
      assert.ok(!/everyone|evil\.example|<img/.test(text));
    }
  } finally { for (const d of [dir, out]) rmSync(d, { recursive: true, force: true }); }
});

test('report 與 splitAreaBlocks：地名表不採用的原因、資料時間都過濾過；分隔的筆數只認純數字', () => {
  const evil = '@everyone [x](https://evil.example/a) <img src=x>';
  // 分隔元素的 total 來自伺服器：不是純數字就不採用，錯誤訊息裡不帶原字串
  const two = [['TW-AAA', '甲市'], ['TW-BBB', '乙縣']];
  const bad = splitAreaBlocks([{ type: 'node', id: 1 }, { type: 'count', tags: { total: evil } }, { type: 'count', tags: { total: '0' } }], two);
  assert.equal(bad.ok, false);
  assert.equal(bad.error, '第 1 段的分隔回報的不是數字，實際是 1 筆');
  for (const total of ['1e0', '0x1', ' 1', '1 ', '1.0', '-1', '１', true, [1], { a: 1 }, null]) {
    const r = splitAreaBlocks([{ type: 'node', id: 1 }, { type: 'count', tags: { total } }, { type: 'count', tags: { total: '0' } }], two);
    assert.equal(r.ok, false, JSON.stringify(total));
    assert.ok(!/[@<[\]]|https?/.test(r.error));
  }
  assert.equal(splitAreaBlocks([{ type: 'node', id: 1 }, { type: 'count', tags: { total: '1' } }, { type: 'count', tags: { total: 0 } }], two).ok, true, '字串或數字的純數字都收');
  assert.equal(splitAreaBlocks([{ type: 'node', id: 1 }, { type: 'count', tags: { total: '2' } }, { type: 'count', tags: { total: '0' } }], two).error, '第 1 段的分隔回報 2 筆，實際是 1 筆');
  // 報告：就算哪天有外部字串被接進原因或資料時間，也不會變成提及、連結、圖片
  const ctx = reportCtx({ elements: [seven(1, '甲門市', 25.04)], patch: { osmBase: `2026-12-24T02:58:17Z ${evil}` } });
  ctx.batches.A = { ...ctx.batches.A, osmBase: evil };
  ctx.areas = { seed: true, checked: false, note: '', check: [], gen: { ok: false, reason: `地名批的回應對不回 22 個縣市：${evil}` } };
  const text = report(ctx);
  assert.ok(!text.includes('@') && !text.includes('](') && !/<img|https?:|:\/\//.test(text));
  assert.match(text, /鄉鎮市區地名表：\*\*這一輪不採用\*\*（地名批的回應對不回 22 個縣市：＠everyone ［x］（［網址］evil\.example\/a） ＜img src=x＞），沿用上一份或種子。/u);
  assert.match(text, /- OpenStreetMap 資料時間：`2026-12-24T02:58:17Z ＠everyone/u);
});

test('第二週（命令列）：一個通路暴增就沿用上一份並標記需要處理；--from-dir 也能存原始回應', () => {
  const out = tmp();
  const dir = tmp();
  const cfg = cfgDir();
  const ghOut = join(out, 'gh-output.txt');
  try {
    for (const id of BATCH_IDS) cpSync(join(FIX, `${id}.json`), join(dir, `${id}.json`));
    assert.equal(cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`], { BUILD_DATE: '2026-12-17' }).status, 0);
    const before = readFileSync(join(out, 'places.json'), 'utf8');
    // 全家原本 24 筆，一口氣多 11 筆（上限是 10 筆）
    const a = readJson(join(FIX, 'A.json'));
    for (let i = 0; i < 11; i++) a.elements.push(node(99000000000300 + i, { shop: 'convenience', brand: '全家便利商店', 'brand:wikidata': 'Q10891564', name: '全家便利商店', branch: `灌水${i}店` }, 25.07 + i * 0.001, 121.54));
    writeFileSync(join(dir, 'A.json'), JSON.stringify(a));
    writeFileSync(ghOut, '');
    const raw = join(out, 'raw');
    const res = cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`, `--report=${join(out, 'report.md')}`, `--save-raw=${raw}`], { GITHUB_OUTPUT: ghOut });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stdout, /沿用 familymart：新資料 35 筆比上一份 24 筆多出 11 筆，超過成長上限 10 筆/);
    assert.equal(readFileSync(ghOut, 'utf8'), 'needs_attention=true\nchanged=true\naborted=false\n');
    const doc = readJson(join(out, 'places.json'));
    assert.deepEqual(doc.places, JSON.parse(before).places, '店點和上一份一樣');
    const meta = readJson(join(out, 'meta.json'));
    assert.deepEqual(meta.channels.familymart, { count: 24, fetchedAt: '2026-12-17', carried: true });
    assert.deepEqual(meta.pending, []);
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /accept_new/);
    assert.deepEqual(readdirSync(raw).sort(), BATCH_IDS.map((id) => `${id}.json`));
    assert.equal(readFileSync(join(raw, 'A.json'), 'utf8'), readFileSync(join(dir, 'A.json'), 'utf8'));
  } finally { for (const d of [out, dir, cfg]) rmSync(d, { recursive: true, force: true }); }
});

test('--budget-min=0：所有批次視為失敗，照常產生報告，結束碼不是程式錯誤', () => {
  const out = tmp();
  const cfg = cfgDir(SEED);
  const ghOut = join(out, 'gh-output.txt');
  // 不會真的連線：時間預算是 0，一個請求都不送（端點指到本機沒有人在聽的埠，萬一送了也到不了外面）
  const net = { OVERPASS_URLS: 'http://127.0.0.1:9/api/interpreter', GITHUB_OUTPUT: ghOut };
  try {
    writeFileSync(ghOut, '');
    const none = cli([`--out=${out}`, `--config-dir=${cfg}`, '--budget-min=0', `--report=${join(out, 'report.md')}`, `--names=${join(out, 'names.txt')}`, `--save-raw=${join(out, 'raw')}`], net);
    assert.equal(none.status, 2, none.stderr + none.stdout);
    assert.equal(readFileSync(ghOut, 'utf8'), 'needs_attention=true\nchanged=false\naborted=true\n');
    assert.equal(existsSync(join(out, 'places.json')), false);
    const text = readFileSync(join(out, 'report.md'), 'utf8');
    assert.match(text, /連線的時間預算：0 分鐘，\*\*已用完\*\*/);
    for (const id of [...BATCH_IDS, 'G']) assert.match(text, new RegExp(`第 ${id} 批失敗：\`超過整次連線的時間預算，沒有執行\``));
    assert.match(text, /整次放棄/);
    assert.ok(existsSync(join(out, 'names.txt')));
    assert.deepEqual(existsSync(join(out, 'raw')) ? readdirSync(join(out, 'raw')) : [], [], '沒有成功的批次就沒有原始回應可存');
    // 有舊資料時：全部沿用，結束碼 0，舊檔不動
    assert.equal(cli([`--from-dir=${FIX}`, `--out=${out}`, `--config-dir=${cfg}`], { BUILD_DATE: '2026-12-17' }).status, 0);
    const before = readFileSync(join(out, 'places.json'), 'utf8');
    const mtime = statSync(join(out, 'places.json')).mtimeMs;
    writeFileSync(ghOut, '');
    const kept = cli([`--out=${out}`, `--config-dir=${cfg}`, '--budget-min=0', `--report=${join(out, 'report.md')}`], net);
    assert.equal(kept.status, 0, kept.stderr + kept.stdout);
    assert.equal(readFileSync(ghOut, 'utf8'), 'needs_attention=true\nchanged=false\naborted=false\n');
    assert.equal(readFileSync(join(out, 'places.json'), 'utf8'), before);
    assert.equal(statSync(join(out, 'places.json')).mtimeMs, mtime);
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /全部沿用上一份/);
    // 格式不對的值
    for (const v of ['-1', 'abc', '999', '']) assert.equal(cli([`--out=${out}`, `--config-dir=${cfg}`, `--budget-min=${v}`], net).status, 1, v);
  } finally { rmSync(out, { recursive: true, force: true }); rmSync(cfg, { recursive: true, force: true }); }
});

test('--from-dir：資料夾裡有 G.json 而且有種子地名表時產生 areas.json；跑兩次逐位元相同；種子有錯就不做地名的部分', () => {
  const out = tmp();
  const dir = tmp();
  const cfg = cfgDir(SEED);
  try {
    for (const id of BATCH_IDS) cpSync(join(FIX, `${id}.json`), join(dir, `${id}.json`));
    cpSync(AREA_FIX, join(dir, 'G.json'));
    const res = cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`, `--report=${join(out, 'report.md')}`]);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.deepEqual(readdirSync(out).sort(), ['areas.json', 'meta.json', 'places.json', 'report.md']);
    const areasText = readFileSync(join(out, 'areas.json'), 'utf8');
    const areas = JSON.parse(areasText);
    assert.deepEqual(validateAreas(areas), []);
    assert.deepEqual([areas.v, areas.src, areas.areas.length, areas.areas[0].id], [1, 'osm', 7, 'taipei-main-station']);
    const meta = readJson(join(out, 'meta.json'));
    assert.equal(meta.areasChecked, false, '種子裡的市政府與左營站在示範資料裡 1 公里內沒有超商');
    assert.equal(meta.areasPending, undefined);
    const text = readFileSync(join(out, 'report.md'), 'utf8');
    assert.match(text, /種子地名 4 筆，\*\*2 筆待確認\*\*/);
    assert.match(text, /鄉鎮市區地名表：合格 7 筆，輸出 7 筆（含種子的車站與縣市中心）；第一次產生，不隔離/);
    assert.match(text, /`加我line領優惠區 ＠someuser ［點我］（［網址］exampl`/u);
    assert.match(res.stdout, /needs_attention=false changed=true aborted=false/);
    const again = cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`]);
    assert.match(again.stdout, /資料沒有變動/);
    assert.equal(readFileSync(join(out, 'areas.json'), 'utf8'), areasText);
    // 下一輪多了一個新地名：先待觀察，記在 meta.areasPending；店點沒變但 meta 與 areas 的狀態有變所以重寫
    const g = readJson(AREA_FIX);
    const at = g.elements.findIndex((e) => e.type === 'count' && e.tags.total === '7');
    g.elements.splice(at, 1, { type: 'node', id: 99000000000199, lat: 25.045, lon: 121.52, tags: { name: '萬華區', place: 'suburb' } }, { type: 'count', id: 0, tags: { nodes: '8', total: '8' } });
    writeFileSync(join(dir, 'G.json'), JSON.stringify(g));
    const r2 = cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`], { BUILD_DATE: '2026-12-31' });
    assert.equal(r2.status, 0, r2.stderr + r2.stdout);
    const meta2 = readJson(join(out, 'meta.json'));
    assert.deepEqual(meta2.areasPending, [['d-99000000000199', '萬華區', '2026-12-31']]);
    assert.deepEqual(validateMeta(meta2, readJson(join(out, 'places.json'))), []);
    assert.equal(readFileSync(join(out, 'areas.json'), 'utf8'), areasText, '新地名這一輪不輸出');
    const r3 = cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`], { BUILD_DATE: '2027-01-07' });
    assert.equal(r3.status, 0, r3.stderr + r3.stdout);
    assert.ok(readJson(join(out, 'areas.json')).areas.some((x) => x.name === '萬華區'));
    assert.equal(readJson(join(out, 'meta.json')).areasPending, undefined);
    // G.json 對不回 22 個縣市：不採用，areas.json 留著上一份，並標記需要處理
    const kept = readFileSync(join(out, 'areas.json'), 'utf8');
    writeFileSync(join(dir, 'G.json'), JSON.stringify({ ...g, elements: g.elements.slice(0, 5) }));
    const r4 = cli([`--from-dir=${dir}`, `--out=${out}`, `--config-dir=${cfg}`, `--report=${join(out, 'report.md')}`], { BUILD_DATE: '2027-01-14' });
    assert.equal(r4.status, 0, r4.stderr + r4.stdout);
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /鄉鎮市區地名表：\*\*這一輪不採用\*\*（地名批的回應對不回 22 個縣市/);
    assert.equal(readFileSync(join(out, 'areas.json'), 'utf8'), kept);
    assert.match(r4.stdout, /needs_attention=true/);
    // 種子格式有錯：不做地名的部分，店點照常
    writeFileSync(join(cfg, 'areas.seed.json'), JSON.stringify({ v: 1, src: 'seed', areas: [{ id: 'x', name: '<b>', group: '台北市', lat: 25, lng: 121.5, kind: 'city' }] }));
    const out2 = tmp();
    try {
      const bad = cli([`--from-dir=${dir}`, `--out=${out2}`, `--config-dir=${cfg}`, `--report=${join(out2, 'report.md')}`]);
      assert.equal(bad.status, 0, bad.stderr + bad.stdout);
      assert.equal(existsSync(join(out2, 'areas.json')), false);
      assert.match(readFileSync(join(out2, 'report.md'), 'utf8'), /種子地名表（`areas\.seed\.json`）有 \d+ 個格式問題/);
      assert.match(bad.stdout, /needs_attention=true/);
      // --no-areas：完全不碰地名
      const off = cli([`--from-dir=${dir}`, `--out=${out2}`, `--config-dir=${cfg}`, '--no-areas', `--report=${join(out2, 'report.md')}`]);
      assert.match(off.stdout, /needs_attention=false/);
      assert.match(readFileSync(join(out2, 'report.md'), 'utf8'), /關掉了地名檢核與地名表/);
    } finally { rmSync(out2, { recursive: true, force: true }); }
  } finally { for (const d of [out, dir, cfg]) rmSync(d, { recursive: true, force: true }); }
});

// ---- 連線（本機假伺服器） ----

/**
 * 啟動假的 Overpass。handler(req, body, n) 回傳 { status, headers, body } 或 'hang'（不回應）；n 是第幾次查詢。
 * 名額查詢（GET /api/status）另外處理、另外計數（statusHits）：status(n) 回傳文字或 { status, body }，預設回「有 2 個名額」。
 */
const SLOTS_OK = 'Connected as: 1\nCurrent time: 2026-12-24T04:00:00Z\nRate limit: 2\n2 slots available now.\nCurrently running queries (pid, space limit, time limit, start time):\n';
const slotsIn = (n) => `Connected as: 1\nRate limit: 2\nSlot available after: 2026-12-24T04:00:${String(n).padStart(2, '0')}Z, in ${n} seconds.\nSlot available after: 2026-12-24T04:05:00Z, in 300 seconds.\n`;
async function fakeOverpass(handler, status = () => SLOTS_OK) {
  const hits = [];
  const statusHits = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url.startsWith('/api/status')) {
        statusHits.push({ url: req.url, headers: req.headers });
        const st = status(statusHits.length);
        res.writeHead(typeof st === 'string' ? 200 : st.status, { 'content-type': 'text/plain' });
        res.end(typeof st === 'string' ? st : st.body);
        return;
      }
      hits.push({ method: req.method, url: req.url, headers: req.headers, body });
      const r = handler(req, body, hits.length);
      if (r === 'hang') return;
      res.writeHead(r.status || 200, { 'content-type': 'application/json', ...(r.headers || {}) });
      res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}/api/interpreter`, hits, statusHits, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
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
    // 送出前先查過名額，帶同一個 User-Agent
    assert.equal(s.statusHits.length, 1);
    assert.equal(s.statusHits[0].url, '/api/status');
    assert.match(s.statusHits[0].headers['user-agent'], /^shengqian-luopan-geo\/1\.0/);
    assert.equal(s.hits.length, 2, '名額查詢不算查詢次數');
  } finally { await s.close(); }
});

test('連線：送出前查 /api/status。沒有名額就等它說的秒數加 2 秒再查；讀不懂就直接送', async () => {
  const s = await fakeOverpass(() => ({ body: okBody([]) }), (n) => (n === 1 ? slotsIn(12) : n === 2 ? slotsIn(3) : SLOTS_OK));
  try {
    const waits = [];
    const logs = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], ...quiet(waits), log: (l) => logs.push(l) });
    assert.equal(b.ok, true);
    assert.deepEqual(waits, [14000, 5000], '取最近的那個名額，加 2 秒');
    assert.equal(s.statusHits.length, 3);
    assert.equal(s.hits.length, 1);
    assert.ok(logs.some((l) => l.includes('沒有可用名額')));
    assert.deepEqual(await checkStatus(s.url), { kind: 'available' });
  } finally { await s.close(); }
  // 一直沒有名額：查 3 次之後照樣送出（讓伺服器自己決定要不要回 429）
  const busy = await fakeOverpass(() => ({ body: okBody([]) }), () => slotsIn(400));
  try {
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [busy.url], ...quiet(waits) });
    assert.equal(b.ok, true);
    assert.deepEqual(waits, [300000, 300000, 300000], '等待上限 300 秒');
    assert.equal(busy.statusHits.length, 3);
  } finally { await busy.close(); }
  // 讀不懂（不是 200、內容不是預期的格式）或連不上：直接送
  for (const st of [() => ({ status: 404, body: 'not found' }), () => '<html>hello</html>']) {
    const odd = await fakeOverpass(() => ({ body: okBody([]) }), st);
    try {
      const waits = [];
      assert.deepEqual(await checkStatus(odd.url), { kind: 'unknown' });
      const b = await fetchBatch(A, 'q', { urls: [odd.url], ...quiet(waits) });
      assert.deepEqual([b.ok, waits], [true, []]);
    } finally { await odd.close(); }
  }
  const dead = await fakeOverpass(() => ({ body: okBody([]) }));
  await dead.close();
  assert.deepEqual(await checkStatus(dead.url), { kind: 'unknown' });
  // statusCheck: false 可以關掉
  const off = await fakeOverpass(() => ({ body: okBody([]) }));
  try {
    await fetchBatch(A, 'q', { urls: [off.url], statusCheck: false, ...quiet() });
    assert.equal(off.statusHits.length, 0);
  } finally { await off.close(); }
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

test('連線：429 先看 /api/status 回報的秒數，再看 Retry-After', async () => {
  // 第 1 次名額查詢是送出前的（有名額）；429 之後再查，這次說 20 秒後才有
  const s = await fakeOverpass((req, body, n) => (n === 1 ? { status: 429, headers: { 'retry-after': '7' }, body: 'x' } : { body: okBody([]) }), (n) => (n === 1 ? SLOTS_OK : slotsIn(20)));
  try {
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], ...quiet(waits) });
    assert.equal(b.ok, true);
    assert.deepEqual(waits, [22000], '以 /api/status 為準，不用 Retry-After 的 7 秒');
    assert.equal(s.statusHits.length, 2);
  } finally { await s.close(); }
});

test('連線：一直 429 最多試 3 次就放棄；Retry-After 太長以 300 秒為上限', async () => {
  const s = await fakeOverpass(() => ({ status: 429, headers: { 'retry-after': '86400' }, body: 'x' }));
  try {
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [s.url], ...quiet(waits) });
    assert.equal(b.ok, false);
    assert.equal(s.hits.length, 3);
    assert.deepEqual(waits, [300000, 300000]);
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
    assert.equal(always.hits.length, 3);
    assert.match(b.error, /remark/);
    // 查詢給函式時：帶 remark（逾時或記憶體不足）之後，下一次把宣告調高一級，最多調一次
    always.hits.length = 0;
    const esc = await fetchBatch(A, (level) => buildQuery(A, brands, level), { urls: [always.url], ...quiet() });
    assert.equal(esc.ok, false);
    assert.deepEqual(always.hits.map((h) => decodeURIComponent(h.body.slice(5)).split('\n')[0]), [
      '[out:json][timeout:90][maxsize:134217728];', '[out:json][timeout:180][maxsize:268435456];', '[out:json][timeout:180][maxsize:268435456];',
    ]);
    assert.equal(esc.level, 1);
  } finally { await always.close(); }
  // 429、503 這類不是資源不足：不調高宣告
  const busy = await fakeOverpass(() => ({ status: 503, body: 'busy' }));
  try {
    await fetchBatch(A, (level) => buildQuery(A, brands, level), { urls: [busy.url], ...quiet() });
    assert.ok(busy.hits.every((h) => decodeURIComponent(h.body.slice(5)).startsWith('[out:json][timeout:90]')));
  } finally { await busy.close(); }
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
  // 兩個端點都壞：輪流試滿 3 次後放棄
  const d1 = await fakeOverpass(() => ({ status: 503, body: 'x' }));
  const d2 = await fakeOverpass(() => ({ status: 504, body: 'x' }));
  try {
    const waits = [];
    const b = await fetchBatch(A, 'q', { urls: [d1.url, d2.url], ...quiet(waits) });
    assert.equal(b.ok, false);
    assert.deepEqual(b.attempts.map((a) => a.status), [503, 504, 503]);
    assert.deepEqual(waits, [5000, 120000]);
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
    assert.deepEqual([b.budgetHit, none.budgetHit], [true, true]);
    // 整輪：時間預算是 0 時六批（加地名批）都不執行、都記為失敗，一個請求都不送
    s.hits.length = 0;
    s.statusHits.length = 0;
    const all = await fetchAll(brands, { urls: [s.url], budgetMs: 0, areas: true, now: () => 0, sleep: async () => {}, log: () => {} });
    assert.deepEqual(Object.keys(all), [...BATCH_IDS, 'G']);
    assert.ok(Object.values(all).every((r) => r.ok === false && r.budgetHit === true && r.attempts.length === 0 && /時間預算/.test(r.error)));
    assert.deepEqual([s.hits.length, s.statusHits.length], [0, 0]);
    // 預算在中途用完：做完的照用，剩下的不執行
    let clock = 0;
    const up = await fakeOverpass(() => ({ body: okBody([]) }));
    try {
      const part = await fetchAll(brands, { urls: [up.url], budgetMs: 40000, batchPauseMs: 15000, now: () => clock, sleep: async (ms) => { clock += ms; }, log: () => {} });
      assert.deepEqual(BATCH_IDS.map((id) => part[id].ok), [true, true, true, false, false, false], '0、15、30 秒各送一批；45 秒超過預算');
      assert.equal(up.hits.length, 3);
    } finally { await up.close(); }
  } finally { await s.close(); }
});

test('連線整輪（main）：走假伺服器取得六批，結果和離線重播逐位元相同；其中一批一直失敗時沿用舊資料', async () => {
  const out = tmp();
  const offline = tmp();
  let failBatch = null;
  const s = await fakeOverpass((req, body) => {
    const q = decodeURIComponent(body.slice(5));
    const batch = BATCHES.find((b) => buildQuery(b, brands) === q || buildQuery(b, brands, 1) === q);
    if (!batch) return { status: 400, body: 'unknown query' };
    if (batch.id === failBatch) return { body: readFileSync(join(FIX, 'remark.json'), 'utf8') };
    return { body: readFileSync(join(FIX, `${batch.id}.json`), 'utf8') };
  });
  const env = { OVERPASS_URLS: s.url, OVERPASS_CONTACT: 'https://example.com/repo', BUILD_DATE: '2026-12-17' };
  const hooks = { log: () => {}, net: { sleep: async () => {}, batchPauseMs: 0, now: NOW } }; // 時鐘固定：示範資料的資料時間是寫死的，用真的時鐘過幾天就會被當成過舊
  const cfg = cfgDir(); // 沒有種子地名表：只跑六批
  const raw = join(out, 'raw');
  try {
    const r = await main([`--out=${out}`, `--config-dir=${cfg}`, `--report=${join(out, 'report.md')}`, `--save-raw=${raw}`], env, hooks);
    assert.equal(r.code, 0);
    assert.equal(r.changed, true);
    assert.equal(r.needsAttention, false);
    assert.equal(s.hits.length, 6);
    assert.ok(s.hits.every((h) => h.headers['user-agent'] === 'shengqian-luopan-geo/1.0 (+https://example.com/repo)'));
    assert.equal(s.statusHits.length, 6, '每一批送出前查一次名額');
    assert.equal(cli([`--from-dir=${FIX}`, `--out=${offline}`, `--config-dir=${cfg}`], { BUILD_DATE: '2026-12-17' }).status, 0);
    assert.equal(readFileSync(join(out, 'places.json'), 'utf8'), readFileSync(join(offline, 'places.json'), 'utf8'));
    assert.equal(readFileSync(join(out, 'meta.json'), 'utf8'), readFileSync(join(offline, 'meta.json'), 'utf8'));
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /`127\.0\.0\.1:\d+`/);
    // --save-raw：每一批的原始回應原樣存檔，之後可以用 --from-dir 重播
    assert.deepEqual(readdirSync(raw).sort(), BATCH_IDS.map((id) => `${id}.json`));
    for (const id of BATCH_IDS) assert.equal(readFileSync(join(raw, `${id}.json`), 'utf8'), readFileSync(join(FIX, `${id}.json`), 'utf8'), id);
    const replay = tmp();
    try {
      assert.equal(cli([`--from-dir=${raw}`, `--out=${replay}`, `--config-dir=${cfg}`], { BUILD_DATE: '2026-12-17' }).status, 0);
      assert.equal(readFileSync(join(replay, 'places.json'), 'utf8'), readFileSync(join(out, 'places.json'), 'utf8'));
    } finally { rmSync(replay, { recursive: true, force: true }); }
    // 下一輪：E 批（加油）一直回 remark
    failBatch = 'E';
    s.hits.length = 0;
    const r2 = await main([`--out=${out}`, `--config-dir=${cfg}`, `--save-raw=${raw}`], { ...env, BUILD_DATE: TODAY }, hooks);
    assert.equal(r2.code, 0);
    assert.equal(r2.needsAttention, true);
    assert.equal(s.hits.length, 5 + 3, '失敗的那一批試滿 3 次');
    assert.equal(decodeURIComponent(s.hits.filter((h) => decodeURIComponent(h.body.slice(5)).includes('"amenity"~"^fuel$"')).at(-1).body.slice(5)).split('\n')[0], '[out:json][timeout:180][maxsize:268435456];', '帶 remark 之後調高宣告');
    const meta = JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8'));
    assert.deepEqual(meta.channels.cpc, { count: 5, fetchedAt: '2026-12-17', carried: true });
    assert.deepEqual([meta.channels['seven-eleven'].carried, meta.channels['seven-eleven'].fetchedAt], [false, TODAY]);
    assert.deepEqual(r2.gated.carried.map((c) => c.channel), ['cpc']);
  } finally { await s.close(); for (const d of [out, offline, cfg]) rmSync(d, { recursive: true, force: true }); }
});

test('連線整輪（main）：測試不看真的時鐘。系統時間往後撥 3 天、400 天，結果都一樣；沒固定時鐘才會把示範資料當成過舊', async () => {
  const s = await fakeOverpass((req, body) => {
    const q = decodeURIComponent(body.slice(5));
    const batch = BATCHES.find((b) => buildQuery(b, brands) === q || buildQuery(b, brands, 1) === q);
    return batch ? { body: readFileSync(join(FIX, `${batch.id}.json`), 'utf8') } : { status: 400, body: 'unknown query' };
  });
  const cfg = cfgDir();
  const offline = tmp();
  const realNow = Date.now;
  const outs = [];
  try {
    assert.equal(cli([`--from-dir=${FIX}`, `--out=${offline}`, `--config-dir=${cfg}`], { BUILD_DATE: '2026-12-17' }).status, 0);
    const want = readFileSync(join(offline, 'places.json'), 'utf8');
    const round = async (shiftDays, net) => {
      const out = tmp();
      outs.push(out);
      Date.now = () => realNow() + shiftDays * 86400000;
      try {
        const r = await main([`--out=${out}`, `--config-dir=${cfg}`], { OVERPASS_URLS: s.url, BUILD_DATE: '2026-12-17' }, { log: () => {}, net: { sleep: async () => {}, batchPauseMs: 0, ...net } });
        return { r, text: existsSync(join(out, 'places.json')) ? readFileSync(join(out, 'places.json'), 'utf8') : null };
      } finally { Date.now = realNow; }
    };
    for (const days of [0, 3, 10, 400, -400]) {
      const { r, text } = await round(days, { now: NOW });
      assert.deepEqual([r.code, r.needsAttention, text === want], [0, false, true], `系統時間位移 ${days} 天`);
    }
    // 對照：把「現在」設成資料時間的 3 天多以後（等於沒固定時鐘、過幾天再跑），每一批都被當成鏡像落後
    const late = await round(0, { now: () => Date.parse('2026-12-27T04:00:00Z') });
    assert.deepEqual([late.r.code, late.r.needsAttention], [0, true]);
  } finally { Date.now = realNow; await s.close(); for (const d of [cfg, offline, ...outs]) rmSync(d, { recursive: true, force: true }); }
});

test('連線整輪（main）：有種子地名表時多跑地名批（G）；G 失敗不影響店點，只標記需要注意', async () => {
  const out = tmp();
  const cfg = cfgDir(SEED);
  let areaOk = true;
  const s = await fakeOverpass((req, body) => {
    const q = decodeURIComponent(body.slice(5));
    if (q === buildAreaQuery() || q === buildAreaQuery(1)) return areaOk ? { body: readFileSync(AREA_FIX, 'utf8') } : { status: 400, body: 'parse error' };
    const batch = BATCHES.find((b) => buildQuery(b, brands) === q);
    return batch ? { body: readFileSync(join(FIX, `${batch.id}.json`), 'utf8') } : { status: 400, body: 'unknown query' };
  });
  const hooks = { log: () => {}, net: { sleep: async () => {}, batchPauseMs: 0, now: NOW } }; // 時鐘固定：示範資料的資料時間是寫死的，用真的時鐘過幾天就會被當成過舊
  try {
    const r = await main([`--out=${out}`, `--config-dir=${cfg}`], { OVERPASS_URLS: s.url, BUILD_DATE: '2026-12-17' }, hooks);
    assert.equal(r.code, 0);
    assert.equal(s.hits.length, 7);
    assert.ok(s.hits.every((h) => h.headers['user-agent'] === `shengqian-luopan-geo/1.0 (+${DEFAULT_SITE_URL}/about/)`), '沒有設定聯絡資訊時 User-Agent 帶預設正式網址的關於頁，不是空的');
    assert.match(r.report, /- 提醒：這次請求的 User-Agent 帶的是預設正式網址的關於頁，不是你設定的聯絡方式。請在 repo 變數設定 OVERPASS_CONTACT（網址或電子郵件）或 SITE_URL/);
    // 有設定就照設定的帶，報告不提醒
    const out2 = tmp();
    const n0 = s.hits.length;
    const rSet = await main([`--out=${out2}`, `--config-dir=${cfg}`], { OVERPASS_URLS: s.url, BUILD_DATE: '2026-12-17', OVERPASS_CONTACT: 'ops@example.com' }, hooks);
    assert.equal(rSet.code, 0);
    assert.ok(s.hits.slice(n0).length > 0 && s.hits.slice(n0).every((h) => h.headers['user-agent'] === 'shengqian-luopan-geo/1.0 (+ops@example.com)'));
    assert.ok(!rSet.report.includes('User-Agent'));
    s.hits.length = n0;
    const areas = readJson(join(out, 'areas.json'));
    assert.deepEqual(validateAreas(areas), []);
    assert.equal(areas.src, 'osm');
    assert.deepEqual(areas.areas.map((a) => a.name), ['台北車站', '中正區', '信義區', '大安區', '馬公市', '金門縣政府', '金城鎮']);
    assert.equal(readJson(join(out, 'meta.json')).areasChecked, false, '種子裡有待確認的項目');
    assert.equal(r.needsAttention, false, '示範資料不因為地名待確認而標記');
    // 下一輪 G 批失敗：店點照常更新，areas.json 留著上一份
    areaOk = false;
    const before = readFileSync(join(out, 'areas.json'), 'utf8');
    const r2 = await main([`--out=${out}`, `--config-dir=${cfg}`], { OVERPASS_URLS: s.url, BUILD_DATE: TODAY }, hooks);
    assert.equal(r2.code, 0);
    assert.equal(r2.needsAttention, true);
    assert.equal(r2.gated.carried.length, 0);
    assert.equal(readFileSync(join(out, 'areas.json'), 'utf8'), before);
    assert.match(r2.report, /地名批（G）失敗，沿用上一份地名表或種子/);
    // --no-areas（或 GEO_NO_AREAS）關掉地名批
    s.hits.length = 0;
    const r3 = await main([`--out=${out}`, `--config-dir=${cfg}`], { OVERPASS_URLS: s.url, BUILD_DATE: TODAY, GEO_NO_AREAS: '1' }, hooks);
    assert.deepEqual([r3.code, r3.needsAttention, s.hits.length], [0, false, 6]);
  } finally { await s.close(); rmSync(out, { recursive: true, force: true }); rmSync(cfg, { recursive: true, force: true }); }
});

test('連線整輪（main）：端點全部連不上而且沒有舊資料時，結束碼 2、不寫檔', async () => {
  const out = tmp();
  const dead = await fakeOverpass(() => ({ body: okBody([]) }));
  const url = dead.url;
  await dead.close();
  try {
    const r = await main([`--out=${out}`, '--no-areas', `--config-dir=${CFG}`], { OVERPASS_URLS: url, BUILD_DATE: TODAY }, { log: () => {}, net: { sleep: async () => {}, batchPauseMs: 0, now: NOW } });
    assert.equal(r.code, 2);
    assert.equal(r.changed, false);
    assert.equal(r.needsAttention, true);
    assert.deepEqual(readdirSync(out), []);
    await assert.rejects(main([`--out=${out}`], { OVERPASS_URLS: 'http://overpass.example/api', BUILD_DATE: TODAY }, { log: () => {} }), /https/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
