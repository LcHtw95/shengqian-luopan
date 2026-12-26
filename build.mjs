#!/usr/bin/env node
// 省錢羅盤｜靜態網站建置腳本（零相依）。
// 用法：node build.mjs
// 環境變數：SITE_URL（正式網址；沒設時依序讀 Vercel、Cloudflare Pages 提供的變數，見 scripts/site-url.mjs）、
//   LINK_STYLE=clean|explicit、BUILD_DATE=YYYY-MM-DD、REPO_URL、OUT_DIR、SPA=1、DATA_DIR（測試用，預設 data）、
//   GEO_DIR（店點資料夾，預設 <DATA_DIR>/geo；只讀）、GEO_STRICT=1（店點快照不可用時中止；預設是不輸出地圖、建置照常）、
//   CONTACT_URL（聯絡管道：https 網址或 mailto:；沒設而有 REPO_URL 時用它的議題頁）、SITE_OPERATOR（經營者名稱，預設「省錢羅盤站方」）、
//   HOSTING_NAME（代管商的名稱與所在國；沒設時依 VERCEL、CF_PAGES、GITHUB_ACTIONS 判斷）、
//   MAP_CONFIG、GAME_CONFIG（測試用；預設是根目錄的 map.config.json、game.config.json）、
//   店家活動：PROMO_CONFIG（測試用；預設是根目錄的 promos.config.json）、PROMOS_STRICT=1（店家活動的資料有問題時中止；
//   預設是印警告、這次不輸出店家活動）、PROMOS_OFF=1（這次不輸出店家活動）、
//   PROMOS_PREVIEW=1（檢查用：開關關著也把店家活動畫出來；只能搭配預設以外的 OUT_DIR）
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildIndex, rank, upcoming, validity, isLive, matchLevel, addDays, todayTaipei, fmtDate, fmtRate, fmtMoney, daysBetween, pendingStats, lapsedRewards, goneAt, accountView, compareAccounts, applyClosed } from './src/assets/engine.js';
import { esc, safeUrl, resultsList, rewardRow, sourceLine, validityBadge, confidenceLabel, interestCell, answerLine, bestFree, isFree, reqChips, pendingText, scopeNote, tierRange, rateCell, textItem, TOP_STATIC, MAX_AMOUNT, pendingListText, nextChip, payNoteLine, applyChip } from './src/assets/render.js';
import { withNextTerm, briefText } from './scripts/next-term.mjs';
import { sliceCells, inTaiwan, validBranch } from './src/assets/geo.js';
import { validatePlaces, validateAreas } from './scripts/geo-match.mjs';
import { resolveSiteUrl } from './scripts/site-url.mjs';
import { loadSiteConfig, safeContact, shortText, hostingName } from './scripts/site-config.mjs';
import { PROMO_TEXT, fill as promoFill, promoDay } from './src/assets/promo-text.js';
import { promoCard, promoCardProblem } from './src/assets/promo-render.js';
import * as promoCore from './src/assets/promo-core.js';
import { loadPromoConfig, promoBrand, PROMO_BRAND_STATES, PROMO_TIERS } from './scripts/promo-config.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, process.env.OUT_DIR || 'dist');
// 建置會先清空輸出資料夾：只允許專案底下的子資料夾，設錯環境變數時不會刪到別的地方
if (!resolve(dist).startsWith(root + '/') || /^(src|data|scripts|tests|docs|\.git|\.github|node_modules)(\/|$)/.test(resolve(dist).slice(root.length + 1))) throw new Error(`OUT_DIR 必須是專案底下專用的輸出資料夾：${process.env.OUT_DIR}`);
const dataDir = resolve(root, process.env.DATA_DIR || 'data');
const siteUrl = resolveSiteUrl(process.env);
if (siteUrl.warning) console.warn(siteUrl.warning);
const SITE_URL = siteUrl.url;
const EXPLICIT = (process.env.LINK_STYLE || 'clean') === 'explicit';
// SPA=1：輸出單一 index.html，其餘頁面內容放在 data/pages/*.json，以 #name 切換（供只支援 hash 的代管環境）
const SPA = process.env.SPA === '1';
const routeName = (p) => (p === '' ? 'home' : p.split('/').filter(Boolean).join('--'));
const TODAY = process.env.BUILD_DATE || todayTaipei();
if (!/^\d{4}-\d{2}-\d{2}$/.test(TODAY) || Number.isNaN(Date.parse(TODAY))) throw new Error(`BUILD_DATE 必須是 YYYY-MM-DD：${TODAY}`);
// 原始碼與回報錯誤的連結只在明確設定 REPO_URL 時輸出（GitHub Pages 由 pages.yml 傳入）：
// 沒有設定就不對外宣稱「公開在 GitHub」，也不放一個建置時無法確認存在的網址。
const REPO_URL = process.env.REPO_URL ? safeUrl(process.env.REPO_URL.trim().replace(/\/+$/, '')) : '';
if (process.env.REPO_URL && !REPO_URL) throw new Error('REPO_URL 必須是 https 網址');
if (!REPO_URL && (process.env.CI || process.env.VERCEL || process.env.CF_PAGES || process.env.GITHUB_ACTIONS)) console.warn('提醒：沒有設定 REPO_URL，頁尾的「回報錯誤」與關於頁的原始碼連結不會輸出。repo 已公開並開啟 Issues 時，請設定環境變數 REPO_URL 後重新部署。');
const BASE_PATH = new URL(SITE_URL + '/').pathname;
// 店點資料夾只讀不寫不刪，所以不限制路徑（測試會把 DATA_DIR 放在系統暫存區）
const geoDir = resolve(root, process.env.GEO_DIR || join(dataDir, 'geo'));
const GEO_STRICT = process.env.GEO_STRICT === '1';
// 圖磚與遊戲化的設定放在根目錄的設定檔（不合格就中止）：圖磚網域決定 CSP 放寬到哪裡，不讓只改 data/ 的自動合併動到
const siteConfig = loadSiteConfig(root, process.env);
const MAP = siteConfig.map;
const TILES = MAP.tiles;
const TILE_ORIGIN = siteConfig.tileOrigin;
const GAME_DEFAULT = siteConfig.game.default;
// 聯絡管道：加了定位功能就要有地方讓人聯絡站方。沒有另外設定時用 repo 的議題頁
const CONTACT_ENV = (process.env.CONTACT_URL || '').trim();
if (CONTACT_ENV && !safeContact(CONTACT_ENV)) throw new Error('CONTACT_URL 必須是 https 網址，或 mailto: 加信箱');
const CONTACT = CONTACT_ENV
  ? { url: CONTACT_ENV, text: CONTACT_ENV.replace(/^mailto:/, ''), external: !CONTACT_ENV.startsWith('mailto:') }
  : REPO_URL ? { url: `${REPO_URL}/issues`, text: 'GitHub 議題（公開）', external: true } : null;
const SITE_OPERATOR = shortText(process.env.SITE_OPERATOR, 'SITE_OPERATOR') || '省錢羅盤站方';
const HOSTING_NAME = hostingName(process.env);
const SITE = '省錢羅盤';
const REF_AMOUNT = 1000;

const load = (name, fallback) => {
  const p = join(dataDir, 'site', name);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback;
};
const loadOpt = (name) => (existsSync(join(dataDir, name)) ? JSON.parse(readFileSync(join(dataDir, name), 'utf8')) : null);
const channelsDoc = load('channels.json', JSON.parse(readFileSync(join(dataDir, 'channels.json'), 'utf8')));
const cards = load('cards.json', []);
const accounts = load('accounts.json', []);
const payments = load('payments.json', []);
const merchants = load('merchants.json', []);
const invest = load('invest.json', []);

// 資料檔的 id 會變成網址路徑、檔名與 HTML 屬性。驗證腳本與 CI 之外，建置時自己再擋一次：
// 格式不對就中止，不產生任何頁面（輸出時另外一律經過 esc，網址只接受 https，見 safeUrl）。
{
  const ID = /^[a-z0-9][a-z0-9-]*$/;
  const bad = [];
  const check = (list, kind, key = 'id') => { for (const x of list || []) if (typeof x?.[key] !== 'string' || !ID.test(x[key])) bad.push(`${kind} ${JSON.stringify(x?.[key])}`); };
  check(channelsDoc.categories, '類別'); check(channelsDoc.channels, '通路'); check(channelsDoc.channels, '通路的類別', 'category');
  check(cards, '信用卡'); check(accounts, '帳戶'); check(payments, '支付'); check(invest, '理財項目'); check(merchants, '通路攻略', 'channelId');
  if (bad.length) throw new Error(`資料檔的 id 格式不合法（只能用小寫英數與連字號），已中止建置：${bad.slice(0, 10).join('、')}`);
}
const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : 0);
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

// 新鮮度檢查結果（scripts/check-sources.mjs 產生）：官方頁面在查核後有變動的資料，標上 changedSince
const fresh = loadOpt('freshness.json');
if (fresh) {
  const changedAt = new Map((fresh.changed || []).filter((c) => isDay(c.changedAt)).map((c) => [c.url, c.changedAt]));
  const mark = (n) => {
    if (Array.isArray(n)) return n.forEach(mark);
    if (!n || typeof n !== 'object') return;
    if (n.source?.url && changedAt.has(n.source.url) && changedAt.get(n.source.url) > (n.source.verifiedAt || '')) n.source.changedSince = changedAt.get(n.source.url);
    for (const [k, v] of Object.entries(n)) if (k !== 'source' && v && typeof v === 'object') mark(v);
  };
  if (changedAt.size) [cards, accounts, payments, merchants, invest].forEach(mark);
}
// 官方來源實際被讀取的紀錄（每個網址最後一次讀取的日期與能不能用內容指紋比對）。
// checkedAt 是「最後一次嘗試」的日期，讀取失敗也會寫；對外說「讀取官方來源做比對」只算讀取成功的那一次：
// okAt（check-sources.mjs 在成功時寫入），舊紀錄沒有 okAt 時看最後一次嘗試是不是成功（status 200）。
const sourceState = Object.values(loadOpt('source-state.json') || {}).filter((x) => x && typeof x === 'object');
const okDay = (x) => (isDay(x.okAt) ? x.okAt : x.status === 200 && isDay(x.checkedAt) ? x.checkedAt : null);
const lastFetch = sourceState.map(okDay).filter(Boolean).sort().pop() || null;
const lastTry = sourceState.map((x) => x.checkedAt).filter(isDay).sort().pop() || null;
const index = buildIndex(channelsDoc);
const merchantBy = new Map(merchants.map((m) => [m.channelId, m]));
const channelName = (id) => index.get(id)?.name || '';
const kidsOf = (catId) => channelsDoc.channels.filter((c) => c.category === catId);
const RANK = { today: TODAY, amount: REF_AMOUNT };
// 這個通路或類別在建置當天有沒有任何回饋資料（含限新戶與已公告尚未生效的）
const hasData = (t) => rank(cards, t, { ...RANK, includeNew: true }).length + rank(payments, t, { ...RANK, includeNew: true }).length
  + upcoming(cards, t, TODAY).length + upcoming(payments, t, TODAY).length > 0;
const emptyIds = new Set([...index.values()].filter((t) => !hasData(t)).map((t) => t.id));
// 沒有「整個類別都適用」的回饋的類別（保費、電信費等：回饋規則指名的是底下的通路）：查詢器不列「整個類別」這個選項。
const emptyCats = channelsDoc.categories.filter((c) => emptyIds.has(c.id)).map((c) => c.id);
// 其中只有一個通路的類別不產生類別頁（內容只會是「沒有資料」，而且和那個通路的頁面重複）；有多個通路的改成導覽頁。
const noPage = new Set(emptyCats.filter((id) => kidsOf(id).length <= 1));
const hasPage = (id) => index.has(id) && !noPage.has(id);

// ---------- 店點資料（「附近」頁 /nearby/；沒有可用的快照時，這次建置完全不輸出地圖） ----------
/** 檔案不存在回傳 undefined；存在但不是合法 JSON 回傳 null。 */
const readJsonIf = (file) => { if (!existsSync(file)) return undefined; try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const LEAFLET_DIR = join(root, 'src/vendor/leaflet');
const LEAFLET_FILES = ['leaflet.js', 'leaflet.css', 'LICENSE', 'images/layers.png', 'images/layers-2x.png', 'images/marker-icon.png', 'images/marker-icon-2x.png', 'images/marker-shadow.png'];
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
/** 索引檔的 osmBase 只接受這個格式（Overpass 的 timestamp_osm_base，例如 2026-12-24T03:43:06Z）。 */
const OSM_BASE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** geo：這次建置要輸出的店點資料；null 表示不輸出地圖，原因寫在 geoWhy（結尾會印出來）。 */
let geo = null;
let geoWhy = '沒有店點快照';
if (existsSync(join(geoDir, 'places.json'))) {
  const doc = readJsonIf(join(geoDir, 'places.json'));
  // 檢查分兩類（見 scripts/geo-match.mjs 的 validatePlaces）：政策性過濾只是警告；資料完整性問題超過 1% 整份不用
  const v = validatePlaces(doc, { channels: channelsDoc.channels, emptyIds });
  for (const w of v.warnings) console.warn(`店點資料：${w}`);
  const fixture = !!doc && doc.fixture === true;
  if (v.unusable) {
    const pct = v.total ? ((v.badRows.length / v.total) * 100).toFixed(2) : '0.00';
    const why = v.structural
      ? '快照有結構性錯誤（檔頭欄位、排序或格式不對）'
      : `壞掉的資料有 ${v.badRows.length} 筆／共 ${v.total} 筆（${pct}%），超過 1% 的上限`;
    const detail = [...v.errors.slice(0, 8).map((e) => `  ${e}`), ...(v.errors.length > 8 ? [`  （另有 ${v.errors.length - 8} 項）`] : [])];
    if (GEO_STRICT) throw new Error(`店點快照不可用，已中止建置（GEO_STRICT=1）：${why}。\n${detail.join('\n')}`);
    console.warn(['', '==================== 店點資料警告 ====================',
      '店點快照不可用，這次建置不輸出地圖（不會有「附近」頁，首頁也沒有它的入口）。其餘頁面照常建置。',
      `原因：${why}。`, ...detail,
      '請修正 data/geo/places.json（或重新執行店點管線）後再建置。要讓這種情況直接中止，設定 GEO_STRICT=1。',
      '======================================================', ''].join('\n'));
    geoWhy = '快照不可用';
  } else {
    if (v.badRows.length) console.warn(`店點資料：丟掉 ${v.badRows.length} 筆格式不合的店點（共 ${v.total} 筆，未超過 1% 的上限）。`);
    // 品牌對照表（本站自編）：和快照放在同一個資料夾的那一份決定「哪些通路上地圖」。
    // 通路從對照表拿掉之後，快照裡還留著的列這次建置就不輸出（下架整個通路只要改一個檔，不必等店點管線重跑）。
    // 資料夾裡沒有對照表、或它不是預期的格式時不過濾（對照表本身的錯誤由 validate-site-data 擋）。
    const ownBrands = readJsonIf(join(geoDir, 'brands.json'));
    const listed = ownBrands && Array.isArray(ownBrands.brands) && ownBrands.brands.length
      ? new Set(ownBrands.brands.filter((b) => b && typeof b.channel === 'string').map((b) => b.channel)) : null;
    let places = v.places;
    if (listed && listed.size) {
      const gone = new Map();
      places = v.places.filter((p) => listed.has(p[0]) || (gone.set(p[0], (gone.get(p[0]) || 0) + 1), false));
      for (const [id, n] of gone) console.warn(`店點資料：通路 ${id} 不在品牌對照表（brands.json）裡，略過它的 ${n} 筆店點`);
    }
    // 部署用的建置：明確指定或從代管平台讀到正式網址，或正在 Vercel／Cloudflare Pages 上建置（讀不到正式網域時網址會退回預設值，但一樣是要上線的）。
    // CI 不算：ci.yml 的建置沒有聯絡管道，仍要輸出地圖來測。
    const deploying = siteUrl.from !== 'default' || !!process.env.VERCEL || !!process.env.CF_PAGES;
    if (!places.length) geoWhy = '快照裡沒有可用的店點';
    else if (fixture && siteUrl.from !== 'default') {
      // 示範資料（fixture）不上正式站：當成沒有可用的快照，其餘頁面照常建置（壞掉的 data/geo 不可以讓正式站的建置失敗）。
      // check-dist 另有一條「示範資料不能用正式網址上線」當最後防線。
      if (GEO_STRICT) throw new Error('店點快照是示範用的虛構店點（fixture），不能用正式網址建置，已中止建置（GEO_STRICT=1）。');
      console.warn(['', '==================== 店點資料警告 ====================',
        '店點快照是示範用的虛構店點（fixture），示範資料不上正式站，沒有輸出地圖。其餘頁面照常建置。',
        '請換回真實的店點快照（重新執行店點管線），或不要指定正式網址。要讓這種情況直接中止，設定 GEO_STRICT=1。',
        '======================================================', ''].join('\n'));
      geoWhy = '示範資料不上正式站';
    } else if (!fixture && deploying && !CONTACT) {
      console.warn(['', '==================== 店點資料警告 ====================',
        '沒有設定聯絡管道，這次建置不輸出地圖。',
        '「附近」頁的定位功能要有地方讓使用者聯絡站方：請設定 CONTACT_URL（https 網址或 mailto:），或設定 REPO_URL（用它的議題頁）。',
        '======================================================', ''].join('\n'));
      geoWhy = '沒有聯絡管道';
    } else {
      // 格子大小：一般版 0.1°；單頁版放在只認檔名的環境，用 0.5° 減少檔案數
      const cellE5 = SPA ? 50000 : 10000;
      const sliced = sliceCells(places, cellE5);
      // 寫出去之前自己再擋一次（validatePlaces 已經檢查過；這裡是最後一道）
      for (const p of places) if (!inTaiwan(p[2] / 1e5, p[3] / 1e5) || (p[4] !== '' && !validBranch(p[4]))) throw new Error('店點資料沒有通過輸出前的檢查，已中止建置');
      // 通路的簡稱與補充說明來自品牌對照表（本站自編）；沒有對照表時簡稱取通路名稱的前兩個字
      const brandsDoc = ownBrands ?? readJsonIf(join(dataDir, 'geo', 'brands.json'));
      const brandBy = new Map((brandsDoc && Array.isArray(brandsDoc.brands) ? brandsDoc.brands : []).filter((b) => b && typeof b.channel === 'string').map((b) => [b.channel, b]));
      const channels = sliced.channels.map((id) => {
        const b = brandBy.get(id) || {};
        const abbr = typeof b.abbr === 'string' && /^[\p{L}\p{N}-]{1,4}$/u.test(b.abbr) ? b.abbr : [...channelName(id)].slice(0, 2).join('');
        const note = typeof b.note === 'string' && b.note && [...b.note].length <= 60 && !/[<>&"'`]/.test(b.note) ? b.note : '';
        return { id, abbr, ...(note ? { note } : {}) };
      });
      // osmBase 來自 Overpass 回應（外部字串）：只接受固定的時間格式，其他一律當成沒有（不讓任意文字進公開的索引檔）
      const osmBase = typeof doc.osmBase === 'string' && OSM_BASE_RE.test(doc.osmBase) && !Number.isNaN(Date.parse(doc.osmBase)) ? doc.osmBase : null;
      if (doc.osmBase != null && osmBase === null) console.warn('店點資料：places.json 的 osmBase 不是 YYYY-MM-DDTHH:MM:SSZ 格式，索引檔不帶這個欄位的值。');
      const indexDoc = {
        v: 1, fixture,
        license: fixture ? 'none' : 'ODbL-1.0', licenseUrl: fixture ? null : 'https://opendatacommons.org/licenses/odbl/1-0/',
        attribution: fixture ? '示範用的虛構店點' : '© OpenStreetMap contributors', source: fixture ? null : 'https://www.openstreetmap.org/copyright',
        generatedAt: doc.generatedAt, osmBase, cellE5, channels, cells: sliced.counts, total: sliced.total,
      };
      const indexText = JSON.stringify(indexDoc);
      const cells = new Map([...sliced.cells].map(([key, rows]) => [key, JSON.stringify({ v: 1, p: rows })]));
      // 店點檔的版本：所有輸出內容（索引加各格）的雜湊，內容有變網址才變
      const h = createHash('sha256').update(indexText);
      for (const [key, text] of cells) h.update('\0' + key + '\0').update(text);
      // 地名表：管線產生的版本優先，其次是資料夾裡的種子，最後是 repo 的種子；都沒有或不合格就是空清單
      let areasDoc = null;
      for (const [file, label] of [[join(geoDir, 'areas.json'), 'areas.json'], [join(geoDir, 'areas.seed.json'), 'areas.seed.json'], [join(dataDir, 'geo', 'areas.seed.json'), 'areas.seed.json']]) {
        const a = readJsonIf(file);
        if (a === undefined) continue;
        const errs = validateAreas(a, { label });
        if (!errs.length) { areasDoc = a; break; }
        console.warn(`店點資料：地名表 ${file} 不合格，略過（${errs.length} 個問題，例如：${errs[0]}）`);
      }
      const areas = (areasDoc ? areasDoc.areas : []).map((a) => ({ id: a.id, name: a.name, group: a.group, lat: a.lat, lng: a.lng, kind: a.kind }));
      const areasOsm = !fixture && !!areasDoc && areasDoc.src === 'osm';
      const meta = readJsonIf(join(geoDir, 'meta.json'));
      // Leaflet 是原封不動放進 repo 的檔案：版本與雜湊記在 VERSION.json，對不上就不輸出
      const leaflet = JSON.parse(readFileSync(join(LEAFLET_DIR, 'VERSION.json'), 'utf8'));
      if (!/^\d+\.\d+\.\d+$/.test(leaflet.version || '')) throw new Error('src/vendor/leaflet/VERSION.json 的 version 格式不對');
      for (const f of LEAFLET_FILES) if (sha256(readFileSync(join(LEAFLET_DIR, f))) !== leaflet.sha256?.[f]) throw new Error(`src/vendor/leaflet/${f} 和 VERSION.json 記錄的雜湊不符，已中止建置`);
      geo = {
        fixture, generatedAt: doc.generatedAt, cellE5, cellKm: Math.round(cellE5 / 1000), channels, total: sliced.total, cellCount: cells.size,
        indexText, cells, ver: h.digest('hex').slice(0, 10),
        // 管線從 OpenStreetMap 產生的地名表是衍生資料：和索引檔一樣帶授權與出處；本站自編的種子與示範資料不掛
        areasText: JSON.stringify({ v: 1, src: areasDoc ? areasDoc.src : 'none', ...(areasOsm ? { license: indexDoc.license, licenseUrl: indexDoc.licenseUrl, attribution: indexDoc.attribution, source: indexDoc.source } : {}), areas }),
        areasOsm,
        hasDemo: areas.some((a) => a.id === 'taipei-main-station'),
        areasChecked: !!meta && meta.areasChecked === true,
        leafletVer: leaflet.version,
      };
      geoWhy = '';
    }
  }
}
const pending = pendingStats(cards, index, TODAY); // 換期提醒的張數：{ full, partial }，算法和瀏覽器端相同
const maxDate = (list) => list.filter(isDay).sort().pop() || null;
const verifiedOf = (recs) => maxDate(recs.map((r) => r?.source?.verifiedAt));
/**
 * 一頁內容最後變動的日期（sitemap 的 lastmod）：各筆資料的查核日之外，也算進「依日期發生的變動」——
 * 新一期生效（validFrom）與優惠到期（validUntil 的隔天），換期後內容大改的頁面才不會還掛著舊的查核日。只取建置日以前的日期。
 * gone：已經不在頁面上、但到期日要算進去的紀錄（合併時剔除的過期資料，見各筆資料的 expired）。
 */
const dayAfter = (d) => (isDay(d) ? addDays(d, 1) : null);
const changedOf = (recs, gone = []) => maxDate([
  ...recs.map((r) => r?.source?.verifiedAt), ...recs.map((r) => r?.validFrom), ...[...recs, ...gone].map((r) => dayAfter(r?.validUntil)), ...recs.map((r) => dayAfter(r?.applyUntil)),
].filter((d) => isDay(d) && d <= TODAY));
/** 這個通路（或類別）曾經適用、現在已到期的回饋：還留在資料裡的過期紀錄，加上合併時剔除的。 */
const goneFor = (target) => [...cards, ...payments].flatMap((o) => [...(o.rewards || []), ...(o.expired || [])])
  .filter((r) => isDay(r.validUntil) && r.validUntil < TODAY && Array.isArray(r.channels) && matchLevel(r, target) >= 0);
const DATA_DATE = verifiedOf([...cards.flatMap((c) => c.rewards), ...payments.flatMap((p) => p.rewards || []), ...accounts.flatMap((a) => a.tiers), ...merchants.flatMap((m) => m.tips || []), ...invest.flatMap((i) => i.facts || [])]);
/** 網頁標題用的短名稱：去掉全形括號裡的補充說明（頁面內文仍用完整名稱）。 */
const shortName = (s) => String(s).replace(/（[^）]*）/g, '').trim() || String(s);

// 靜態資產的版本：內容有變，網址（?v=）就跟著變，瀏覽器與代管平台的快取不會拿舊腳本配新頁面。
// 單頁版放在只認檔名的代管環境，不加查詢字串。
const ASSET_VER = (() => {
  const h = createHash('sha256');
  for (const f of readdirSync(join(root, 'src/assets')).sort()) h.update(f + '\0').update(readFileSync(join(root, 'src/assets', f)));
  return h.digest('hex').slice(0, 10);
})();
const asset = (base, name) => `${base}assets/${name}${SPA ? '' : `?v=${ASSET_VER}`}`;

// ---------- 版面 ----------
// 主選單：看得見的主要入口是「店家活動｜附近｜刷哪張卡」，其餘分三組收在「更多」裡。
// 「店家活動」與「附近」只在這次建置有輸出那兩頁時才有。「附近」沒有 JavaScript 時也有內容（通路清單），所以一律顯示。
const NAV_MORE = [
  ['卡片與帳戶', [['cards/', '信用卡'], ['payments/', '行動支付'], ['accounts/', '數位帳戶'], ['deadlines/', '到期清單']]],
  ['學怎麼省', [['guides/', '攻略'], ['invest/', '理財']]],
  ['本站', [['', '首頁'], ['me/', '我的羅盤'], ['about/', '關於']]],
];
function siteNav(path, href) {
  const here = (p) => (p === '' ? path === '' : path.startsWith(p));
  const cur = (p) => (here(p) ? ' aria-current="page"' : '');
  const more = NAV_MORE.map(([name, items], i) => `<div class="nav-group" role="group" aria-labelledby="nav-g${i}"><p id="nav-g${i}">${name}</p>${items.map(([p, t]) => (p === 'me/'
    // 「我的羅盤」的內容全靠瀏覽器端，沒有 JavaScript 時不顯示；等級小字由 game-ui.js 填
    ? `<a class="js-only" id="me-link" href="${href(p)}"${cur(p)}>${t}<span id="me-lv"></span></a>`
    : `<a href="${href(p)}"${cur(p)}>${t}</a>`)).join('')}</div>`).join('');
  // 目前這一頁收在「更多」裡時，按鈕也標示目前位置；首頁除外（剛進站的人會以為「更多」已經被選取）
  return [
    PROMOS ? `<a href="${href('promos/')}"${cur('promos/')}>${PT.nav}</a>` : '',
    geo ? `<a href="${href('nearby/')}"${cur('nearby/')}>附近</a>` : '',
    // 手機上看到的是「刷卡」：中間兩個字用樣式藏起來，報讀器唸的仍是完整的「刷哪張卡」
    `<a href="${href('channels/')}"${cur('channels/')}>刷<span class="nav-wide">哪張</span>卡</a>`,
    `<div class="nav-more"><button class="nav-toggle" type="button" aria-expanded="false" aria-controls="nav-more"${NAV_MORE.some(([, items]) => items.some(([p]) => p !== '' && here(p))) ? ' aria-current="true"' : ''}>更多</button><div id="nav-more" class="nav-panel">${more}<button class="nav-theme" type="button">切換深色或淺色</button></div></div>`,
  ].join('');
}
const pages = [];
// 頁面產生超過這麼多天，瀏覽器端會在頁面上方提醒（每天重建的設計下，正常不會超過 1 天）
const STALE_DAYS = 2;
// 代管環境重新發布時會重載頁面；這段依該環境的規範保留使用者已輸入的欄位值
const HOT_SNIPPET = existsSync(join(root, 'src/hot-snippet.html')) ? readFileSync(join(root, 'src/hot-snippet.html'), 'utf8').trim() : '';

function mk(path) {
  const segs = path === '' ? [] : path.replace(/\/$/, '').split('/');
  const depth = path.endsWith('.html') ? segs.length - 1 : segs.length;
  // 404 頁會在任意深度的網址被送出，資產與連結必須用站台根路徑
  const base = path === '404.html' ? BASE_PATH : depth === 0 ? './' : '../'.repeat(depth);
  // href 的結果直接寫進 HTML 屬性，所以在這裡就跳脫（路徑由已檢查過格式的 id 組成，跳脫只是多一層保險）
  if (SPA) return { path, base: './', href: (p) => esc('#' + routeName(p)) };
  const href = (p) => esc(base + p + (EXPLICIT && (p === '' || p.endsWith('/')) ? 'index.html' : ''));
  return { path, base, href };
}

// 沒有伺服器標頭可設的代管環境（GitHub Pages、Cloudflare Pages）也要有內容安全政策：不允許任何行內指令或外部資源。
// 單頁版不加：它必須帶 src/hot-snippet.html 的行內指令，代管環境也有自己的政策。frame-ancestors 寫在 meta 無效，留在 vercel.json。
// img-src 只為 map.config.json 設定的圖磚網域放寬（使用者開啟街道底圖後才會用到）。只看設定檔、不看這次有沒有店點資料，
// 這裡和 vercel.json 的標頭才不會因為資料有無而對不上（check-dist 會比對）。
const CSP = `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:${TILE_ORIGIN ? ` ${TILE_ORIGIN}` : ''}; connect-src 'self'; base-uri 'self'; form-action 'none'; object-src 'none'`;
// 與 style.css 的 --surface 相同（頁首底色）；手動切換深淺色時由 theme.js 與 app.js 改寫
const THEME_COLOR = { light: '#ffffff', dark: '#18201d' };
const OSM_COPYRIGHT = 'https://www.openstreetmap.org/copyright';
const ODBL_URL = 'https://opendatacommons.org/licenses/odbl/1-0/';
/** 開新分頁的外部連結。url 來自設定檔或環境變數，已驗證過是 https。 */
const ext = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener">${text}</a>`;

// 分享圖的替代文字與給搜尋用的整站說明：有店家活動時把它寫在信用卡前面；開關關著時不提
const siteAlt = () => (PROMOS ? `${SITE}：${PT.home.metaTitle}` : `${SITE}：消費前先查，信用卡與行動支付回饋比較`);
const siteSearch = () => `省錢羅盤是台灣消費優惠與理財資訊整理站。${PROMOS ? '列出本站收錄的品牌門市活動，附期限、條件與官方來源；也可以選擇' : '選擇'}消費通路與金額，${PROMOS ? '' : '就能'}比較本站收錄的信用卡、行動支付的估算回饋、上限、條件與到期日，並查看數位帳戶活存利率與通路省錢攻略。每筆資料附官方來源與查核日。`;
function layout(path, { title, description, body, jsonld, noindex }) {
  const { base, href } = mk(path);
  const canonical = `${SITE_URL}/${path}`;
  const full = path === '' ? `${SITE}｜${PROMOS ? PT.home.metaTitle : '消費前先查：信用卡與行動支付回饋比較'}` : `${title}｜${SITE}`;
  const ld = [].concat(jsonld || []).map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`).join('\n');
  const html = `<!DOCTYPE html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${SPA ? '' : `<meta http-equiv="Content-Security-Policy" content="${esc(CSP)}">`}
<title>${esc(full)}</title>
<meta name="claude:search" content="${esc(siteSearch())}">
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
${noindex ? '<meta name="robots" content="noindex">' : ''}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE}">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:locale" content="zh_TW">
<meta property="og:image" content="${esc(SITE_URL)}/assets/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(siteAlt())}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="${THEME_COLOR.light}">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${THEME_COLOR.dark}">
<link rel="icon" href="${base}assets/favicon.svg" type="image/svg+xml">
<script src="${asset(base, 'theme.js')}"></script>
<link rel="stylesheet" href="${asset(base, 'style.css')}">
${ld}
</head>
<body data-base="${base}" data-built="${TODAY}" data-stale-days="${STALE_DAYS}" data-explicit="${EXPLICIT ? '1' : ''}" data-spa="${SPA ? '1' : ''}"${geo ? ' data-geo="1"' : ''}${PROMOS ? ' data-promos="1"' : ''} data-game="${GAME_DEFAULT}">
<a class="skip" href="#main">跳到主要內容</a>
<header class="site-header">
  <div class="wrap bar">
    <a class="brand" href="${href('')}"><svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true"><circle cx="16" cy="16" r="14" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="M21.5 10.5 18 18l-7.5 3.5L14 14z" fill="currentColor"/><circle cx="16" cy="16" r="1.6" fill="var(--bg)"/></svg><span>${SITE}</span></a>
    <nav id="site-nav" class="nav" aria-label="主選單">${siteNav(path, href)}</nav>
    <button class="theme-toggle" type="button" aria-label="切換深色或淺色模式" title="切換深色或淺色模式">◐</button>
  </div>
</header>
<div class="g-toast js-only" id="g-toast" hidden></div>
<main id="main" class="wrap">
${body}
</main>
<footer class="site-footer">
  <div class="wrap">
    <p><strong>${SITE}</strong>是民間獨立整理的資訊站，不是銀行、發卡機構、支付業者或政府機關；不代辦、不收件、不經手金流，目前未收受任何金融機構或商家的報酬。</p>
    <p>優惠內容、回饋上限、適用通路與活動期間，一律以各機構官方公告為準；本站的回饋金額為估算值，排行只比較本站收錄的卡片與支付工具。內容屬一般性資訊，不構成個別的財務、投資、稅務或法律建議。請量入為出，不要為了回饋而超額消費。</p>
    <p class="muted">資料建置日 ${esc(fmtDate(TODAY))}　·　<a href="${href('about/')}">資料來源、方法與聲明</a>${REPO_URL ? `　·　<a href="${esc(REPO_URL)}/issues" target="_blank" rel="noopener">回報錯誤 ↗</a>` : ''}${geo && !geo.fixture ? `　·　<a href="${OSM_COPYRIGHT}" target="_blank" rel="noopener">地圖與店點資料 © OpenStreetMap 貢獻者 ↗</a>` : ''}</p>
  </div>
</footer>
<script type="module" src="${asset(base, 'app.js')}"></script>
${SPA ? HOT_SNIPPET : ''}
</body>
</html>`;
  return { html, full };
}

/**
 * 登記一頁。opts.crumbs：麵包屑 [[路徑或 null, 名稱], ...]，會畫在內文最上面，並輸出成 BreadcrumbList 結構化資料；
 * opts.lastmod：這一頁內容最後更新的日期（寫進 sitemap，沒有就不寫）。
 */
function page(path, opts) {
  const ctx = mk(path);
  const body = (opts.crumbs ? crumbs(ctx, opts.crumbs) + '\n' : '') + opts.body;
  const jsonld = [].concat(opts.jsonld || []);
  if (opts.crumbs) {
    // 沒有連結的中間層不列；最後一層（本頁）用本頁網址
    const items = opts.crumbs.map(([p, t], i) => ({ name: t, url: p !== null ? `${SITE_URL}/${p}` : i === opts.crumbs.length - 1 ? `${SITE_URL}/${path}` : null })).filter((x) => x.url);
    jsonld.push({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map((x, i) => ({ '@type': 'ListItem', position: i + 1, name: x.name, item: x.url })) });
  }
  const { html, full } = layout(path, { ...opts, body, jsonld });
  pages.push({ path, html, title: full, main: body, noindex: !!opts.noindex, lastmod: isDay(opts.lastmod) ? opts.lastmod : null });
}

// 只有「首頁 › 這一頁」一層的，手機上收起來（crumbs-one），讓內容早一點出現；結構化資料照樣輸出
const crumbs = (ctx, items) => `<nav class="crumbs${items.length === 2 ? ' crumbs-one' : ''}" aria-label="目前位置">${items.map(([p, t]) => (p === null ? `<span>${esc(t)}</span>` : `<a href="${esc(ctx.href(p))}">${esc(t)}</a>`)).join('<span aria-hidden="true">›</span>')}</nav>`;

// ---------- 店家活動（品牌自己辦的門市活動；開關關著或資料不可用時，這一整段什麼都不輸出） ----------
// 資料只讀合併好的 data/site/promos.json。檔案不存在、enabled 是 false、全站暫停或 PROMOS_OFF=1 都當成關閉；
// 形狀不對時依 PROMOS_STRICT 決定中止，或印警告後當成關閉（店家活動的問題不拖住整站每天的重建）。
// 合併時已經套過的下架規則裡，和日期有關的三條在這裡用這次的建置日再套一次：
// 最後適用日已過的不列、品牌太久沒對照官網的整個收起、內容太久沒重新確認的不列（同一份合併結果可能隔幾天才建置）。
const PT = PROMO_TEXT;
const PROMOS_STRICT = process.env.PROMOS_STRICT === '1';
let PROMOS = (() => {
  const strict = PROMOS_STRICT;
  const preview = process.env.PROMOS_PREVIEW === '1';
  if (preview && resolve(dist) === join(root, 'dist')) throw new Error('PROMOS_PREVIEW=1 只給檢查用的預覽建置：請把 OUT_DIR 設成 dist 以外的資料夾');
  if (process.env.PROMOS_OFF === '1') return null;
  const file = join(dataDir, 'site', 'promos.json');
  if (!existsSync(file)) return null;
  const giveUp = (why) => {
    if (strict) throw new Error(`店家活動的資料不可用，已中止建置（PROMOS_STRICT=1）：${why}`);
    console.warn(['', '==================== 店家活動警告 ====================',
      '店家活動的資料不可用，這次建置不輸出店家活動（沒有店家活動頁、通路頁與首頁的活動區塊）。其餘頁面照常建置。',
      `原因：${why}`,
      '請修正 data/site/promos.json（或重新執行合併）後再建置。要讓這種情況直接中止，設定 PROMOS_STRICT=1。',
      '======================================================', ''].join('\n'));
    return null;
  };
  const doc = readJsonIf(file);
  if (doc === null) return giveUp('data/site/promos.json 不是合法的 JSON');
  let cfg;
  try { cfg = loadPromoConfig(root, process.env); } catch (e) { return giveUp(e.message); }
  if (!cfg) return giveUp('找不到店家活動的設定檔（promos.config.json）');
  const int = (v, min = 0) => Number.isInteger(v) && v >= min;
  const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
  const bad = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return giveUp('data/site/promos.json 必須是物件');
  if (doc.kind !== 'promos') bad.push('kind 必須是 "promos"');
  if (!isDay(doc.builtFor)) bad.push('builtFor 必須是日期');
  for (const k of ['enabled', 'paused']) if (typeof doc[k] !== 'boolean') bad.push(`${k} 必須是 true 或 false`);
  const f = doc.fresh;
  if (!f || typeof f !== 'object' || !['agingDays', 'hideDays', 'contentNoteDays', 'contentHideDays'].every((k) => int(f[k], 1)) || f.agingDays >= f.hideDays || f.contentNoteDays >= f.contentHideDays) bad.push('fresh 必須有四個天數（agingDays 小於 hideDays、contentNoteDays 小於 contentHideDays）');
  if (!int(doc.perBrandPublished, 1)) bad.push('perBrandPublished 必須是正整數');
  if (!Array.isArray(doc.brands) || !Array.isArray(doc.promos)) bad.push('brands 與 promos 必須是陣列');
  if (bad.length) return giveUp(bad.join('；'));
  const stateOf = new Map();
  for (const b of doc.brands) {
    const id = b && typeof b === 'object' ? b.channel : undefined;
    const at = `brands（${typeof id === 'string' ? id : '？'}）`;
    if (typeof id !== 'string' || !index.has(id) || index.get(id).isCategory) { bad.push(`${at}：不是站上的通路`); continue; }
    if (stateOf.has(id)) bad.push(`${at}：重複`);
    stateOf.set(id, b.state);
    if (!promoBrand(cfg, id)) bad.push(`${at}：設定檔裡沒有這個品牌`);
    if (!PROMO_TIERS.includes(b.tier) || !PROMO_BRAND_STATES.includes(b.state)) bad.push(`${at}：tier 或 state 不是認得的值`);
    if (b.state === 'off' && !Object.hasOwn(PT.offReason, b.offReason ?? '')) bad.push(`${at}：不收錄的品牌要有認得的 offReason`);
    if (b.reconciledAt !== null && !isDay(b.reconciledAt)) bad.push(`${at}：reconciledAt 必須是日期或 null`);
    if ((b.state === 'ok' || b.state === 'suspect') && !isDay(b.reconciledAt)) bad.push(`${at}：沒有對照日，狀態卻是 ${b.state}`);
    if (!safeUrl(b.promoUrl)) bad.push(`${at}：promoUrl 必須是 https 網址`);
    for (const k of ['held', 'overflow', 'backlog']) if (!int(b[k])) bad.push(`${at}：${k} 必須是不小於 0 的整數`);
  }
  const seen = new Set();
  for (const p of doc.promos) {
    const at = `promos（${p && typeof p.id === 'string' ? p.id : '？'}）`;
    const why = promoCardProblem(p);
    if (why) { bad.push(`${at}：${why}`); continue; }
    if (seen.has(p.id)) bad.push(`${at}：id 重複`);
    seen.add(p.id);
    if (typeof p.confirmed !== 'boolean') bad.push(`${at}：confirmed 必須是 true 或 false`);
    // 合併結果不帶保留中與已下架的紀錄（規格 3.10）。帶著就表示合併出了錯：這種紀錄絕不能當成上架的活動畫出來
    if (p.hold != null) bad.push(`${at}：帶著 hold（保留中的紀錄不該出現在合併結果）`);
    if (p.withdrawnAt != null) bad.push(`${at}：帶著 withdrawnAt（已下架的紀錄不該出現在合併結果）`);
    const st = stateOf.get(p.channelId);
    if (st !== 'ok' && st !== 'suspect') bad.push(`${at}：所屬品牌的狀態不是 ok 或 suspect，不該有上架的紀錄`);
    // 連出去的網址只能在該品牌的主機白名單裡（官方來源與官方門市名單）
    const hosts = promoBrand(cfg, p.channelId)?.hosts || [];
    for (const u of [p.source.url, p.storeScope.listUrl].filter(Boolean)) if (!hosts.includes(hostOf(u))) bad.push(`${at}：網址的主機不在這個品牌的白名單裡（${hostOf(u)}）`);
  }
  if (bad.length) return giveUp([...bad.slice(0, 8), ...(bad.length > 8 ? [`（另有 ${bad.length - 8} 項）`] : [])].join('；'));
  if (doc.paused || (!doc.enabled && !preview)) return null;

  const fresh = { agingDays: f.agingDays, hideDays: f.hideDays, contentNoteDays: f.contentNoteDays, contentHideDays: f.contentHideDays };
  const brands = doc.brands.map((b) => {
    const open = b.state === 'ok' || b.state === 'suspect';
    // 太久沒對照官網（這次的建置日算起）：整個品牌收起
    const state = open && promoCore.brandFreshness(b.reconciledAt, TODAY, fresh) === 'stale' ? 'stale' : b.state;
    const list = state === 'ok' || state === 'suspect'
      ? promoCore.sortBoard(doc.promos.filter((p) => p.channelId === b.channel && promoCore.promoStatus(p, TODAY) !== 'ended' && promoCore.contentFreshness(p.source.verifiedAt, TODAY, fresh) !== 'hide'), TODAY)
      : [];
    // 「清單異常」是哪一天讀到的：合併輸出有帶就用它，沒有就用合併當天
    const checkedAt = isDay(b.checkedAt) ? b.checkedAt : doc.builtFor;
    return { channel: b.channel, name: channelName(b.channel), tier: b.tier, state, reconciledAt: b.reconciledAt, checkedAt, offReason: b.offReason ?? null, promoUrl: b.promoUrl, held: b.held, overflow: b.overflow, backlog: b.backlog, list };
  });
  // 自動對照的品牌在前、不收錄的在後；各自維持設定檔的順序
  brands.sort((a, b) => (a.tier === 'auto' ? 0 : 1) - (b.tier === 'auto' ? 0 : 1));
  // 有品牌是「收著沒列」（對照過但太久沒再對照、等人確認、暫停）：那不是沒有活動，全站的空狀態不能說「沒有收錄到」
  const withheld = brands.some((b) => b.state === 'review' || b.state === 'paused' || (b.state === 'stale' && b.reconciledAt));
  return { fresh, perBrand: doc.perBrandPublished, rereadDays: cfg.limits.rereadAfterDays, brands, byChannel: new Map(brands.map((b) => [b.channel, b])), total: brands.reduce((n, b) => n + b.list.length, 0), withheld };
})();

const pPlain = (d) => promoDay(d, { plain: true });
const pMonthDay = (d) => promoDay(d, { short: true });
const pOfficial = (b) => `<a href="${esc(b.promoUrl)}" target="_blank" rel="noopener nofollow">${esc(promoFill(PT.brand.officialLink, { brand: b.name }))} ↗</a>`;
/** 品牌區塊上給瀏覽器端判斷用的屬性：對照日、狀態與四個天數門檻。 */
const pFresh = () => `data-aging="${PROMOS.fresh.agingDays}" data-hide="${PROMOS.fresh.hideDays}" data-note-days="${PROMOS.fresh.contentNoteDays}" data-hide-days="${PROMOS.fresh.contentHideDays}"`;
const pBrandAttrs = (b) => `data-p-brand data-ch="${esc(b.channel)}" data-reconciled="${esc(b.reconciledAt || '')}" data-state="${esc(b.state)}" ${pFresh()}`;
/** 預設看得見的說明：瀏覽器端的程式成功跑完才會把它藏起來（沒有 JavaScript、腳本沒載到或出錯時都還在）。 */
const pNoJs = () => `<p class="p-nojs" data-p-nojs>${esc(promoFill(PT.brand.nojs, { date: pPlain(TODAY) }))}</p>`;
/**
 * 品牌區塊標題以下的內容（店家活動頁與通路頁共用）：對照到哪一天、列了幾項與沒列出來的、三段預先印好的說明、活動卡片。
 * 靜態頁只印絕對日期；建置當下就成立的說明（已經兩三天沒對照、清單異常）直接顯示，其餘帶 hidden 由瀏覽器端依當天日期切換。
 */
function promoBrandBody(b, { channelPage = false } = {}) {
  const link = pOfficial(b);
  if (b.state === 'off') return `<p class="p-brand-note">${esc(promoFill(PT.brand.off, { reason: PT.offReason[b.offReason] }))}${link}</p>`;
  if (b.state === 'paused') return `<p class="p-brand-note">${esc(promoFill(PT.brand.paused, { brand: b.name }))}${link}</p>`;
  if (b.state === 'review') return `<p class="p-brand-note">${esc(promoFill(PT.brand.review, { brand: b.name }))}${link}</p>`;
  if (b.state === 'stale') return `<p class="p-stale">${esc(b.reconciledAt ? promoFill(PT.brand.stale, { brand: b.name, date: pPlain(b.reconciledAt) }) : promoFill(PT.brand.staleNever, { brand: b.name }))}${link}</p>`;
  const date = pPlain(b.reconciledAt);
  const n = b.list.length;
  const day = pMonthDay(b.reconciledAt);
  const left = [
    b.held > 0 ? promoFill(PT.brand.held, { n: b.held }) : '',
    b.overflow > 0 ? promoFill(PT.brand.overflow, { n: b.overflow, perBrand: PROMOS.perBrand }) : '',
    b.backlog > 0 ? promoFill(PT.brand.backlog, { n: b.backlog }) : '',
  ].filter(Boolean);
  const extras = left.length ? promoFill(PT.brand.more, { items: left.join(PT.date.join) }) : '';
  // 件數包在 data-p-count 裡：瀏覽器端收起已結束的卡片或篩選後會跟著改
  const listed = n ? `<p class="p-brand-note" data-p-listed>${esc(promoFill(PT.brand.reconciled, { day, n: '\u0000' })).replace('\u0000', `<span data-p-count>${n}</span>`)}${esc(extras)}${extras ? link : ''}${channelPage ? esc((extras ? '。' : '') + PT.brand.caveat) : ''}</p>` : '';
  const none = `<p class="p-brand-note" data-p-none${n ? ' hidden' : ''}>${esc(extras ? promoFill(PT.brand.reconciledOnly, { day }) + extras : promoFill(PT.brand.empty, { day }))}${link}</p>`;
  const aging = promoCore.brandFreshness(b.reconciledAt, TODAY, PROMOS.fresh) === 'aging';
  const notes = `<p class="p-aging"${aging ? '' : ' hidden'}>${esc(promoFill(PT.brand.aging, { date }))}</p>
  <p class="p-stale" hidden>${esc(promoFill(PT.brand.stale, { brand: b.name, date }))}${link}</p>
  <p class="p-suspect"${b.state === 'suspect' ? '' : ' hidden'}>${esc(promoFill(PT.brand.suspect, { date: pPlain(b.checkedAt), brand: b.name }))}</p>`;
  const cards = b.list.map((p) => promoCard(p, { idPrefix: 'p-', heading: 'h3', brandName: b.name, today: null })).join('\n');
  return `${listed}${none}
  ${channelPage ? `${pNoJs()}\n  ` : ''}${notes}${cards ? `\n  <div class="p-cards">\n${cards}\n  </div>` : ''}`;
}

/** 設定檔裡的這個通路（類別頁與設定檔沒有的通路是 null）。 */
const promoBrandOf = (target) => (PROMOS && !target.isCategory && PROMOS.byChannel.get(target.id)) || null;
/** 這一頁是不是「先活動、再刷卡」的品牌頁：這次建置有列得出來的活動才是。 */
const hasPromos = (b) => !!b && b.list.length > 0;

/**
 * 通路頁的店家活動段落，放在 H1 下面；設定檔沒有這個通路時不輸出。
 * 有活動的品牌：標題、對照日、卡片。沒有收錄、對照過但 0 項、收起或確認中的：只有一行說明與官方入口，不佔版面。
 */
function promoChannel(target) {
  const b = promoBrandOf(target);
  if (!b) return '';
  if (!hasPromos(b)) {
    const line = b.state === 'off' ? `<p class="p-brand-note">${esc(promoFill(PT.brand.offLine, { brand: b.name }))}${pOfficial(b)}</p>` : promoBrandBody(b, { channelPage: true });
    return `
<section id="promos" class="p-brand p-brief" aria-label="${esc(PT.nav)}" ${pBrandAttrs(b)}>
  ${line}
</section>`;
  }
  return `
<section id="promos" class="p-brand" ${pBrandAttrs(b)}>
  <h2 id="promos-h">${esc(promoFill(PT.brand.heading, { brand: b.name }))}</h2>
  ${promoBrandBody(b, { channelPage: true })}
  <p class="muted small" data-p-listed>${esc(PT.brand.channelNote)}</p>
</section>`;
}
/** 品牌頁 H1 下面的兩顆頁內連結；項數（data-p-jump）由瀏覽器端依當天日期填。單頁版的 #promos 是店家活動頁的路由，改接標題的 id。 */
const promoJump = () => `<nav class="p-jump" aria-label="這一頁的內容"><a href="${SPA ? '#promos-h' : '#promos'}">${esc(PT.brand.jumpPromos)}<span data-p-jump></span><span aria-hidden="true"> ↓</span></a><a href="#r-cards">${esc(PT.brand.jumpCards)}<span aria-hidden="true"> ↓</span></a></nav>`;

/** 首頁最上面：H1、今天的項數（瀏覽器端填）、品牌格。沒有收錄的品牌不放進來。 */
function promoHero(ctx) {
  // 收著沒列的品牌寫原因，不寫數字；其餘的項數由瀏覽器端依當天日期填
  const word = { stale: PT.page.jumpPending, review: PT.page.jumpReview, paused: PT.page.jumpPaused };
  const open = PROMOS.brands.filter((b) => b.state !== 'off');
  return `<section class="p-hero">
  <h1>${esc(PT.home.h1)}</h1>
  <p id="p-today">${esc(PT.home.note)}</p>
  ${open.length ? `<nav id="p-home-brands" aria-label="${esc(PT.home.brandsLabel)}">${open.map((b) => `<a class="tile" href="${esc(ctx.href(`channels/${b.channel}/`) + (SPA ? '' : '#promos'))}"><span>${esc(b.name)}</span><small data-p-tile="${esc(b.channel)}">${esc(word[b.state] || '')}</small></a>`).join('')}</nav>` : ''}
</section>`;
}

/**
 * 首頁的活動清單：整段預設 hidden，卡片也都帶 hidden，由瀏覽器端依當天日期決定顯示哪幾張；一張都沒有時改印一句說明，不把整段藏起來。
 * 候選：建置日、隔天、後天任一天在適用日內，沒有付款限制、已複核、內容查核沒有過久，而且品牌這兩天對照過官網、狀態正常；最多 16 張。
 * 「看全部」的按鈕在這一段外面，沒有 JavaScript 時也看得到。
 */
function promoHome(ctx) {
  const { fresh, brands } = PROMOS;
  const pools = brands.map((b) => (b.state === 'ok' && promoCore.brandFreshness(b.reconciledAt, TODAY, fresh) === 'fresh'
    ? b.list.filter((p) => !p.payLimit && p.confirmed === true && promoCore.contentFreshness(p.source.verifiedAt, TODAY, fresh) === 'ok') : []));
  const picked = new Set();
  for (const d of [0, 1, 2]) {
    // 每一天各照瀏覽器端的規則挑一次（先每個品牌一張、再第二張，總共最多 8 張），三天的結果合起來
    const day = promoCore.addDays(TODAY, d);
    const lists = pools.map((l) => promoCore.sortBoard(l.filter((p) => promoCore.appliesOn(p, day)), day).slice(0, 2));
    for (const p of [0, 1].flatMap((turn) => lists.map((l) => l[turn]).filter(Boolean)).slice(0, 8)) if (picked.size < 16) picked.add(p);
  }
  const cards = brands.flatMap((b, i) => pools[i].filter((p) => picked.has(p))
    .map((p) => promoCard(p, { idPrefix: 'hp-', heading: 'h3', brandName: b.name, showBrand: true, today: null, hidden: true, brand: { reconciledAt: b.reconciledAt, state: b.state } }))).join('\n');
  return `
<section id="home-promos" class="p-home" data-p-home ${pFresh()} hidden>
  <h2>${esc(PT.home.title)}</h2>
  ${pNoJs()}
  <div id="home-promos-list" class="p-cards">${cards}</div>
  <p id="home-promos-empty" hidden>${esc(PT.home.empty)}</p>
  <p id="home-promos-lead" class="muted small">${esc(PT.home.lead)}</p>
</section>
<p id="home-promos-all"><a class="btn" href="${ctx.href('promos/')}"><span data-p-all>${esc(PT.home.all)}</span><span aria-hidden="true"> →</span></a></p>`;
}

/** 店家活動頁（promos/）。 */
function promoPage(ctx) {
  const { brands, fresh, perBrand, rereadDays } = PROMOS;
  // 「目前只有幾個品牌能自動讀取」：只算這次建置時對照得到的（狀態正常或清單異常）。
  // 設定成自動對照、卻從沒對照成功、太久沒對照、等人確認或暫停的品牌不算，不然會高估實際讀得到的品牌數
  const auto = brands.filter((b) => b.state === 'ok' || b.state === 'suspect').length;
  // 兩個短欄位帶 data-label（欄名）：窄螢幕把一列疊成一塊時，樣式用它當小標。
  // 「目前項數」包在 data-p-cov 裡：瀏覽器端收起已結束的卡片或整個品牌之後，這一格跟著品牌區塊的項數一起改
  const rows = brands.map((b) => {
    const off = b.state === 'off';
    return `<tr><th scope="row">${esc(b.name)}</th><td>${esc(off ? promoFill(PT.coverage.off, { reason: PT.offReason[b.offReason] }) : PT.coverage.auto)}</td><td data-label="${esc(PT.coverage.columns[2])}">${off ? '—' : esc(b.reconciledAt ? pPlain(b.reconciledAt) : PT.coverage.never)}</td><td class="num" data-label="${esc(PT.coverage.columns[3])}">${off ? '—' : `<span data-p-cov="${esc(b.channel)}">${b.list.length}</span>`}</td><td>${pOfficial(b)}</td></tr>`;
  }).join('\n');
  // 已知限制裡有一句要寫地圖上有幾個通路：這次建置沒有地圖時不印那一句
  const vars = { rereadDays, noteDays: fresh.contentNoteDays, hideDays: fresh.contentHideDays, auto, ...(geo ? { total: geo.channels.length } : {}) };
  const limits = PT.method.limits.filter((t) => geo || !t.includes('{total}')).map((t) => promoFill(t, vars));
  const ul = (items) => `<ul class="plain">${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;
  // 篩選鈕：件數（data-p-n）由瀏覽器端依當天日期填，靜態頁不印
  const btn = (show, label, rest = '') => `<button type="button" class="btn-ghost" id="p-f-${show}" data-show="${show}" aria-pressed="${show === 'all'}">${esc(label)}${rest ? `<span class="sr">${esc(rest)}</span>` : ''} <span data-p-n></span></button>`;
  const open = brands.filter((b) => b.state !== 'off');
  const closed = brands.filter((b) => b.state === 'off');
  // 跳轉列的件數：收著沒列的品牌寫原因，不寫 0（那不是沒有活動）
  const jumpWord = { stale: PT.page.jumpPending, review: PT.page.jumpReview, paused: PT.page.jumpPaused };
  const jump = `<nav id="p-brands" aria-label="${esc(PT.page.jumpLabel)}">${open.map((b) => `<a href="#p-b-${esc(b.channel)}">${esc(b.name)} <span data-p-bn="${esc(b.channel)}">${esc(jumpWord[b.state] ?? String(b.list.length))}</span></a>`).join('')}${closed.length ? `<a href="#p-off">${esc(PT.page.jumpOff)} ${closed.length}</a>` : ''}</nav>`;
  // 不收錄的品牌：併成一段、依原因分行，直接看得到；每個品牌的連結帶原本的錨點，舊連結不會失效
  const offRows = Object.keys(PT.offReason).map((k) => [k, closed.filter((b) => b.offReason === k)]).filter(([, l]) => l.length)
    .map(([k, l]) => `<li data-off="${esc(k)}"><strong>${esc(PT.offList.reason[k])}</strong><span>${l.map((b) => `<a id="p-b-${esc(b.channel)}" href="${esc(b.promoUrl)}" target="_blank" rel="noopener nofollow">${esc(b.name)}<span class="sr">${esc(PT.offList.linkRest)}</span> ↗</a>`).join('')}</span></li>`).join('\n');
  const offHtml = closed.length ? `
<section id="p-off">
  <h2>${esc(promoFill(PT.offList.title, { n: closed.length }))}</h2>
  <p>${esc(PT.offList.lead)}</p>
  <ul>
${offRows}
  </ul>
</section>` : '';
  // 在這家店刷哪張卡（每家看到的字都一樣，名稱後面補上品牌，報讀器列出連結時才分得出來）：一般版直接跳到排行；單頁版的網址只有路由，不能再接錨點
  const cardsLink = (b) => `<a class="p-to-cards" aria-label="${esc(`${PT.brand.cardsLink}：${b.name}`)}" href="${esc(ctx.href(`channels/${b.channel}/`) + (SPA ? '' : '#r-cards'))}">${esc(PT.brand.cardsLink)}<span aria-hidden="true"> →</span></a>`;
  const body = `<h1>${esc(PT.page.title)}</h1>
<p id="p-caveat" class="notice">${esc(PT.page.caveat)}</p>
${pNoJs()}
<div id="p-filter" class="js-only" role="group" aria-label="${esc(PT.page.filterLabel)}">
  ${btn('all', PT.page.filterAll)}
  ${btn('today', PT.page.filterToday, PT.page.filterTodayRest)}
  ${btn('bogo', PT.page.filterBogo)}
  ${btn('soon', PT.page.filterSoon)}
</div>
<div id="p-status-row"><p id="p-status" role="status" aria-live="polite">${esc(PT.page.order)}</p><button type="button" class="btn-ghost" id="p-f-reset" hidden>${esc(PT.page.showAll)}</button></div>
${jump}
<div id="p-list">
<p id="p-empty" class="muted"${PROMOS.total || PROMOS.withheld ? ' hidden' : ''}>${esc(PT.page.allEmpty)}</p>
${open.map((b) => `<section class="p-brand" id="p-b-${esc(b.channel)}" ${pBrandAttrs(b)}>
  <div class="p-brand-head"><h2>${esc(b.name)}</h2>${cardsLink(b)}</div>
  ${promoBrandBody(b)}
</section>`).join('\n')}
</div>${offHtml}
<details class="more" id="p-more">
<summary>${esc(PT.page.aboutTitle)}</summary>
<p id="p-intro">${esc(PT.page.intro)}</p>
<p>${esc(PT.page.scope)}</p>
<p>${esc(PT.page.caveatFull)}</p>
<p>${esc(PT.brand.channelNote)}</p>
<p id="p-asof">${esc(PT.page.asof)}</p>
<section id="promo-coverage">
  <h2>${esc(PT.coverage.title)}</h2>
  <div class="table-wrap"><table>
<thead><tr>${PT.coverage.columns.map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>
<tbody>
${rows}
</tbody></table></div>
  <p>${esc(promoFill(PT.coverage.scope, { perBrand }))}</p>
  <p>${esc(PT.coverage.noEndorsement)}</p>
</section>
<section id="promo-method">
  <h2>${esc(PT.method.title)}</h2>
  ${ul(PT.method.how)}
  ${ul(PT.method.skipped)}
  ${ul(limits)}
</section>
</details>`;
  // lastmod：已上架紀錄裡最新的內容查核日
  return { title: PT.page.title, description: PT.page.description, body, crumbs: [['', '首頁'], [null, PT.nav]], lastmod: maxDate(brands.flatMap((b) => b.list.map((p) => p.source.verifiedAt))) };
}

/** 關於頁「資料怎麼保持最新」多的那一項。 */
const promoAbout = () => `
  <li><strong>${esc(PT.about.lead)}</strong>${esc(promoFill(PT.about.body, { rereadDays: PROMOS.rereadDays, noteDays: PROMOS.fresh.contentNoteDays, hideDays: PROMOS.fresh.contentHideDays }))}</li>`;

/** 送到瀏覽器的那一份（只給附近清單用）：不帶官方原文（標題、引句、期間原文）與整理過程的備註。 */
function promoPublicDoc() {
  const { fresh, perBrand, brands } = PROMOS;
  const slim = (p) => ({
    channelId: p.channelId, id: p.id, title: p.title, summary: p.summary, mechanic: p.mechanic, items: p.items || [],
    validFrom: p.validFrom ?? null, validUntil: p.validUntil ?? null, ongoing: p.ongoing === true, effectiveUntil: promoCore.effectiveUntil(p),
    period: { basis: p.period?.basis ?? null, hasAlt: !!p.period?.alt },
    weekdays: p.weekdays ?? null, onDates: p.onDates ?? null, timeText: p.timeText ?? null, howLimit: p.howLimit ?? null,
    conditions: p.conditions || [], needsMembership: p.needsMembership, memberNote: p.memberNote ?? null, payLimit: p.payLimit ?? null,
    storeScope: { type: p.storeScope.type, note: p.storeScope.note ?? null, listUrl: p.storeScope.listUrl ?? null },
    firstSeenAt: p.firstSeenAt, confirmed: p.confirmed === true,
    source: { url: p.source.url, method: p.source.method, verifiedAt: p.source.verifiedAt, confidence: p.source.confidence },
  });
  return {
    kind: 'promos', builtFor: TODAY, enabled: true, paused: false, fresh, perBrandPublished: perBrand,
    brands: brands.map((b) => ({ channel: b.channel, name: b.name, tier: b.tier, state: b.state, reconciledAt: b.reconciledAt, offReason: b.offReason, promoUrl: b.promoUrl, count: b.list.length, held: b.held, overflow: b.overflow, backlog: b.backlog })),
    promos: brands.flatMap((b) => b.list.map(slim)),
  };
}
if (PROMOS) {
  // 先把每一種畫面都畫一遍：畫不出來（例如文案少了要帶入的數字）就在這裡發現並退回「不輸出店家活動」，不要等到頁面寫到一半
  try {
    promoPage(mk('promos/')); promoHero(mk('')); promoHome(mk('')); promoJump(); promoAbout(); promoPublicDoc();
    for (const b of PROMOS.brands) promoChannel(index.get(b.channel));
  } catch (e) {
    if (PROMOS_STRICT) throw new Error(`店家活動的畫面產生失敗，已中止建置（PROMOS_STRICT=1）：${e.message}`);
    console.warn(`\n店家活動警告：畫面產生失敗，這次建置不輸出店家活動，其餘頁面照常建置。原因：${e.message}\n`);
    PROMOS = null;
  }
}

// ---------- 查詢器（伺服端先畫好，瀏覽器端再接手互動） ----------
function finderBox(ctx, target) {
  // 首頁列出完整清單；通路頁只先放目前這一個選項，其餘由瀏覽器端用同一份資料補上
  //（同一份 121 個選項的清單不必在每個通路頁各寫一次；沒有 JavaScript 時查詢器本來就不顯示）。
  const groups = target ? '' : channelsDoc.categories.map((cat) => {
    const opts = kidsOf(cat.id).map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    return `<optgroup label="${esc(cat.name)}">${emptyIds.has(cat.id) ? '' : `<option value="${esc(cat.id)}">${esc(cat.name)}（整個類別）</option>`}${opts}</optgroup>`;
  }).join('');
  const current = target ? `<option value="${esc(target.id)}" selected>${esc(target.name)}${target.isCategory ? '（整個類別）' : ''}</option>` : '<option value="">請選擇通路</option>';
  // 首頁是精簡版：手機上先只留搜尋框與金額，下拉選單與篩選條件收在「更多選項」裡（展開與否由 app.js 與 style.css 處理；DOM 順序不變）
  const home = !target;
  // 首頁的查詢結果會先列這家店的活動：把設定檔裡有的通路記在表單上，沒有的通路就不必等活動資料、也不多印一段
  const promoCh = home && PROMOS ? ` data-promo-ch="${esc(PROMOS.brands.map((b) => b.channel).join(' '))}"` : '';
  return `<form class="finder${home ? ' compact' : ''}" id="finder" data-channel="${target ? esc(target.id) : ''}"${promoCh} novalidate>
  <div class="field grow">
    <label for="f-q">${PROMOS ? '要去哪家店？' : '要去哪裡消費？'}</label>
    <input id="f-q" type="text" inputmode="search" enterkeyhint="search" placeholder="例如：${PROMOS ? '星巴克、全聯、蝦皮' : '全聯、蝦皮、高鐵'}" autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="f-suggest">
    <ul id="f-suggest" class="suggest" role="listbox" aria-label="${promoCh ? '通路與活動建議' : '通路建議'}" hidden></ul>
    <p id="f-none" class="suggest none" hidden>找不到這個通路，可以改選相近的類別（例如「網購」「餐飲」）。</p>
  </div>
  <div class="field"${home ? ' id="f-channel-field"' : ''}>
    <label for="f-channel">或從清單選</label>
    <select id="f-channel">${current}${groups}</select>
  </div>
  <div class="field narrow">
    <label for="f-amount">消費金額（元）</label>
    <input id="f-amount" type="number" inputmode="numeric" min="1" max="${MAX_AMOUNT}" step="1" value="${REF_AMOUNT}" aria-describedby="f-amount-err">
  </div>${home ? `
  <button type="button" class="btn-ghost f-more js-only" id="f-more" aria-expanded="false" aria-controls="f-channel-field f-opts">更多選項</button>` : ''}
  <p id="f-amount-err" class="field-err" hidden>請輸入 1 到 ${MAX_AMOUNT.toLocaleString('en-US')} 元之間的金額，排行才會重新估算。</p>
  <fieldset class="opts"${home ? ' id="f-opts"' : ''}>
    <legend class="sr">篩選條件</legend>
    <label><input id="f-owned" type="checkbox"> 只看我有的卡</label>
    <label><input id="f-new" type="checkbox"> 包含新戶限定優惠</label>
    <label><input id="f-nocond" type="checkbox"> 不看需達成資格或任務的優惠</label>
  </fieldset>
  <p id="r-status" class="sr" role="status"></p>
</form>`;
}

/** 換期提醒：有卡片的優惠全數到期（或部分到期而沒有接續）、新一期還沒補上時，說明排行為什麼變少。沒有這種卡時輸出隱藏的空位，瀏覽器端依當天日期再判斷一次。 */
const pendingNote = (target = null) => { const p = target ? pendingStats(cards, index, TODAY, target) : pending; const t = pendingText(p.full, cards.length, p.partial); return `<p class="stale" id="pending-note"${t ? '' : ' hidden'}>${esc(t)}</p>`; };

function channelResults(ctx, target, cardList) {
  const payList = rank(payments, target, { today: TODAY, amount: REF_AMOUNT });
  const soon = [...upcoming(cards, target, TODAY), ...upcoming(payments, target, TODAY)];
  const m = merchantBy.get(target.id);
  const rctx = { today: TODAY, amount: REF_AMOUNT, ownerHref: (id) => ctx.href(`cards/${id}/`), kind: 'card', target, channelName, free: bestFree(cardList) };
  // 支付工具連到支付頁的該段落（單頁版的網址只有路由，不能再接錨點）
  const pctx = { today: TODAY, amount: REF_AMOUNT, ownerHref: (id) => ctx.href('payments/') + (SPA ? '' : `#${id}`), kind: 'payment', target, channelName, free: bestFree(payList) };
  // 靜態頁先列前 12 名，瀏覽器端接手後換成完整排行（先列 5 張，其餘可以展開）；沒有 JavaScript 時這段說明就是最後的狀態，所以不寫「載入完成後會顯示」
  const rest = cardList.length > TOP_STATIC ? `<p class="muted" id="r-rest">以上是估算回饋最高的 ${TOP_STATIC} 張，另有 ${cardList.length - TOP_STATIC} 張卡有資料；完整排行需要瀏覽器執行 JavaScript 才會顯示。</p>` : '';
  // data-ch、data-cat：這一頁查的通路與它的類別（瀏覽器端發事件時用；首頁的由 app.js 在畫排行時補上）
  return `<section id="results" data-ch="${esc(target.id)}" data-cat="${esc(target.isCategory ? target.id : target.category)}">
  <h2 id="r-cards" tabindex="-1">信用卡回饋排行</h2>
  <p class="muted" id="r-note">${esc(scopeNote({ amount: REF_AMOUNT, total: cards.length, matched: cardList.length }))}</p>
  <div id="r-card-list">${SPA ? '<p class="hint">排行計算中…</p>' : resultsList(cardList.slice(0, TOP_STATIC), rctx) + rest}</div>
  <section id="r-pay"${payList.length ? '' : ' hidden'}><h2>支付工具本身的回饋</h2><p class="muted">行動支付的回饋通常可以和信用卡回饋疊加，但部分卡片綁定行動支付後回饋會變動，請看各卡的付款方式說明。</p><div id="r-pay-list">${SPA ? '' : resultsList(payList, pctx)}</div></section>
  ${soon.length ? `<section data-live-group="upcoming" data-live-hide-empty><h2>已公告、尚未生效</h2><ul class="plain">${soon.slice(0, 8).map((e) => `<li data-live-row><strong>${esc(e.owner.issuer ? e.owner.issuer + ' ' : '')}${esc(e.owner.name)}</strong>：${esc(e.reward.title)}（${esc(fmtRate(e.reward.rate))}）${validityBadge(e.reward, TODAY)}</li>`).join('')}</ul></section>` : ''}
  ${m ? merchantBlock(m) : ''}
</section>`;
}

function merchantBlock(m) {
  return `<section class="merchant">
  <h2>${esc(channelName(m.channelId))}的會員制度與疊加順序</h2>
  <p>${esc(m.program)}</p>
  ${m.ownPay ? `<p><strong>自有支付：</strong>${esc(m.ownPay)}</p>` : ''}
  ${m.stacking?.length ? `<h3>疊加順序</h3><ol class="steps">${m.stacking.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : ''}
  ${m.tips?.length ? `<h3>省錢作法</h3><ul class="tips">${m.tips.map((t) => `<li data-reward><p>${esc(t.text)} ${validityBadge(t, TODAY)}</p>${sourceLine(t)}</li>`).join('')}</ul>` : ''}
</section>`;
}

// ---------- 首頁 ----------
/** 收錄數量：有店家活動時放在關於頁，首頁把位置讓給活動；開關關著時留在首頁。#stat-rules 由 app.js 依當天日期更新。 */
const statGrid = `<section class="stats">
  <ul class="grid stat-grid">
    <li><b>${cards.length}</b><span>張信用卡與簽帳卡</span></li>
    <li><b id="stat-rules">${cards.reduce((n, c) => n + c.rewards.filter((r) => validity(r, TODAY) !== 'expired').length, 0)}</b><span>筆回饋規則</span></li>
    <li><b>${accounts.length}</b><span>個數位帳戶</span></li>
    <li><b>${payments.length}</b><span>種支付與點數</span></li>
  </ul>
</section>`;
// 「N 天內到期」的清單多輸出這麼多天的項目，先隱藏；站台還沒重建時，瀏覽器端依當天日期往前推（app.js 的 refreshWindow）
const DL_BUFFER = 30;
/**
 * days 天內到期的清單，依「到期日＋對象」分組。回傳 { groups, shown, count }：groups 含緩衝天數內、目前先隱藏的組。
 * 每組：items（{ …紀錄, on: 建置當天要不要列出, next: 有沒有收錄下一期 }）、n（列出幾筆）、m（其中幾筆有下一期）。
 * 建置時還沒生效、但會在這段期間到期的項目也收進來（先隱藏）。
 */
function deadlineGroups(days) {
  const all = collectDeadlines();
  // 有沒有下一期：同一張卡（支付工具、帳戶、通路）自己的紀錄之間逐筆比
  const own = new Map();
  for (const i of all) { const k = `${i.kind}|${i.href}|${i.anchor}`; if (!own.has(k)) own.set(k, []); own.get(k).push(i.rec); }
  const next = new Set([...own.values()].flatMap((recs) => [...withNextTerm(recs)]));
  const map = new Map();
  for (const i of all) {
    const { rec } = i;
    if (!rec.validUntil || validity(rec, TODAY) === 'expired' || daysBetween(TODAY, rec.validUntil) > days + DL_BUFFER) continue;
    const key = rec.validUntil + '|' + i.owner;
    if (!map.has(key)) map.set(key, { date: rec.validUntil, owner: i.owner, kind: i.kind, href: i.href, anchor: i.anchor, items: [] });
    map.get(key).items.push({ ...i, on: isLive(rec, TODAY) && daysBetween(TODAY, rec.validUntil) <= days, next: next.has(rec) });
  }
  const groups = [...map.values()].map((g) => { const on = g.items.filter((i) => i.on); return { ...g, n: on.length, m: on.filter((i) => i.next).length }; })
    .sort((a, b) => a.date.localeCompare(b.date) || b.n - a.n || b.items.length - a.items.length);
  return { groups, shown: groups.filter((g) => g.n), count: groups.reduce((s, g) => s + g.n, 0) };
}
/** 一組的標記，瀏覽器端用來依當天日期重算：到期日，以及每一筆的「生效日|有沒有下一期」。 */
const dlAttrs = (g) => ` data-live-row data-until="${esc(g.date)}" data-items="${g.items.map((i) => `${esc(i.rec.validFrom || '')}|${i.next ? 1 : 0}`).join(',')}"`;
const dlBadge = (g) => validityBadge({ validUntil: g.date }, TODAY);
const dlNext = (g) => ` <span data-live-next>${nextChip(g.m, g.n)}</span>`;
/** 清單是空的時候的說明，平常寫「目前沒有」。頁面舊到超出緩衝天數時清單已經不完整：不管還剩幾筆，瀏覽器端都換成 data-over 那一句並顯示。 */
const dlEmpty = (none, days, shown) => `<p class="muted" data-live-empty data-over="這一頁太久沒有更新，這裡只列得到 ${esc(fmtDate(addDays(TODAY, days + DL_BUFFER)))} 為止到期的項目，清單可能不完整。"${shown ? ' hidden' : ''}>${esc(none)}</p>`;
/** 到期清單的連結：帶上該頁的錨點（單頁版的網址只有路由，不能再接錨點）。 */
const dlHref = (ctx, i) => ctx.href(i.href) + (i.anchor && !SPA ? `#${i.anchor}` : '');
function collectDeadlines() {
  const items = [];
  // anchor：連到該頁的哪一段（支付頁的段落、帳戶表的那一列）
  const push = (kind, owner, rec, title, href, anchor = '') => items.push({ kind, owner, rec, title, href, anchor });
  for (const c of cards) for (const r of c.rewards) push('信用卡', `${c.issuer} ${c.name}`, r, r.title, `cards/${c.id}/`);
  for (const p of payments) for (const r of p.rewards || []) push('行動支付', p.name, r, r.title, 'payments/', p.id);
  for (const a of accounts) for (const t of a.tiers) push('數位帳戶', `${a.bank} ${a.name}`, t, `活存年利率 ${fmtRate(t.rate)}`, 'accounts/', a.id);
  for (const m of merchants) for (const t of m.tips || []) push('通路', channelName(m.channelId), t, briefText(t.text), `channels/${m.channelId}/`);
  return items;
}

// 「附近」頁的標題：有店家活動時活動在前；總開關關著時用原本的說法
const NEARBY_H1 = () => (PROMOS ? '附近的店家活動與刷卡回饋' : '附近的實體通路');
/** 首頁的入口：一句話加一顆按鈕。id="nearby" 留在這裡，舊連結 /#nearby 才有地方停；沒有 data-geo-ver，app.js 不會在首頁載入附近模組。
 *  單頁版的 #nearby 是「附近」頁的路由：入口用同名的 id 的話，瀏覽器會在換頁之前先捲到入口，所以改用 nearby-entry。 */
const nearbyEntry = (ctx) => `<section class="nearby-entry" id="${SPA ? 'nearby-entry' : 'nearby'}" aria-label="附近">
  <p>看附近有哪些店、${PROMOS ? '本站收錄的活動、' : ''}刷哪張卡，不提供位置也能用。</p>
  <a class="btn" href="${ctx.href('nearby/')}">找附近的店</a>
</section>`;
/**
 * 「附近」頁（/nearby/）的互動區。只在有店點資料時輸出；互動全部在 nearby.js（這裡只有外框與固定文案，見規格第 5 章）。
 * H1（#n-h）在這一段外面，沒有 JavaScript 時才不會跟著不見。
 * DOM 由上到下就是手機上的視覺順序：主要按鈕 → 位置說明（短版常駐，完整的在「了解詳情」）→ 地圖 → 地區與範圍 → 估算設定 → 清單。
 */
function nearbyBox(ctx) {
  const N = geo.cellKm;
  const t = TILES;
  // 圖磚來源在畫面上的稱呼（map.config.json 的 tiles.name）：告訴使用者「資料交給誰」的句子都用它，換供應者時才不會留著上一家的名字
  const tn = t ? esc(t.name) : '';
  const attrs = {
    'geo-ver': geo.ver, 'geo-date': geo.generatedAt, fixture: geo.fixture ? '1' : '', 'cell-km': N, 'areas-checked': geo.areasChecked ? '1' : '',
    tiles: t ? t.url : '', 'tile-attr': t ? t.attribution : '', 'tile-attr-url': t ? t.attributionUrl : '', 'tile-cors': t && t.crossOrigin ? t.crossOrigin : '', 'tile-max': t ? t.maxZoom : '', 'tile-name': t ? t.name : '',
    'min-zoom': MAP.minZoom, 'max-zoom': MAP.maxZoom, bounds: MAP.bounds.flat().join(','), center: MAP.center.join(','), zoom: MAP.zoom,
    leaflet: 'assets/vendor/leaflet/', 'leaflet-ver': geo.leafletVer, contact: CONTACT ? CONTACT.url : '',
  };
  const data = Object.entries(attrs).map(([k, v]) => `data-${k}="${esc(String(v))}"`).join(' ');
  const finder = `<a href="${ctx.href('')}${SPA ? '' : '#finder'}">首頁的查詢器</a>`;
  const more = [
    // 按鈕旁邊只放短版；這兩句是完整的說法
    `按「用我的位置找附近」：按下後瀏覽器會先問你要不要提供位置。本站的程式只在你的瀏覽器裡用座標算距離，不會把座標傳到任何伺服器；為了下載附近的店點檔，本站主機看得出你在哪一個約 ${N} 公里見方的方格。`,
    t ? `街道底圖來自 ${tn}：還沒選過時，定位後載入前會先問你；選地區、示範或點地圖時會直接載入。不想連過去，先取消勾選「載入街道底圖」。` : '',
    '本站的程式不會把你的座標傳出去，也不會寫進瀏覽器的儲存空間；重新整理或關掉頁面就不再保留。瀏覽器或裝置本身的定位服務如何取得位置（例如是否連到作業系統或瀏覽器廠商的服務），依其廠商的說明，不是本站能控制的。',
    `你在這一區按下任何一個找附近的按鈕（定位、示範、上次選的地區）、選了地區、點了地圖上的數字，或按「搜尋這個區域」之後，瀏覽器會向本站主機下載那個位置所在方格與相鄰方格的店點檔（每格約 ${N} 公里見方）。本站的代管商因此可能從連線紀錄（IP 位址、時間、檔名）看出你查的是哪一個方格，但看不出你在方格裡的哪裡。換範圍不會再下載。`,
    t ? `街道底圖由 ${esc(t.provider)} 提供。只有在上面那些動作之後才可能載入。還沒選過要不要載入底圖時，這次瀏覽用過定位找附近的話會先問你，你按「載入底圖」才會連過去。選過之後照你的選擇，不再問：只要你勾選過「載入街道底圖」（不論當時有沒有用定位），之後用定位找附近也會直接載入，範圍以你的位置為中心。沒用過定位時，選地區、示範、上次選的地區、點地圖上的數字或按「搜尋這個區域」會直接載入，這時地圖範圍和你的位置無關。載入時，對方的伺服器會收到你的 IP 位址、瀏覽器資訊、你是從本站連過去的，以及正在看的地圖範圍（定位時就是以你的位置為中心的範圍）。不想連到外部伺服器，取消勾選「載入街道底圖」就好，門市與回饋資訊照常顯示。${ext(t.privacyUrl, `${esc(t.provider)}的隱私政策 ↗`)}` : '',
    '不提供位置也能用：選地區、點地圖上的數字、拖曳地圖後按「搜尋這個區域」，或直接用首頁的查詢器。',
    SPA ? '這個預覽版放在第三方環境，可能沒有開放定位，也可能載不到街道底圖。這兩種情況都可以用「選地區」與簡圖操作。這個環境重新載入頁面時，會暫存你在欄位裡選的地區、範圍與勾選狀態以便還原。' : '',
  ].filter(Boolean).map((p) => `<p>${p}</p>`).join('');
  const attr = geo.fixture
    ? '示範用的虛構店點，不是 OpenStreetMap 資料。'
    : `店點資料 ${ext(OSM_COPYRIGHT, '© OpenStreetMap 貢獻者')}，依${ext(ODBL_URL, '開放資料庫授權（ODbL）')}提供，資料時間 ${esc(fmtDate(geo.generatedAt))}。`;
  return `<section class="nearby js-only" id="nearby" aria-labelledby="n-h" ${data}>
  <h2 class="sr">用位置、地區或地圖找</h2>
  <div class="n-main">
    <button type="button" class="btn" id="n-locate" aria-describedby="n-privacy-loc">用我的位置找附近</button>
    ${geo.hasDemo ? `<button type="button" class="btn-ghost" id="n-demo"${t ? ' aria-describedby="n-privacy-tiles"' : ''}>先用台北車站示範</button>` : ''}
  </div>
  <p class="muted small" id="n-privacy"><span id="n-privacy-loc">座標只在瀏覽器裡用；主機看得出你在哪個約 ${N} 公里方格。</span>${t ? `<span id="n-privacy-tiles">開底圖時 ${tn} 會收到你的 IP；還沒選過時，定位後先問你，示範、選地區直接載入。</span>` : ''}</p>
  <details class="more" id="n-privacy-more"><summary>了解詳情</summary>${more}</details>
  <p id="n-status" class="sr" role="status"></p>
  <div id="n-msg" tabindex="-1" hidden></div>
  <div class="n-body">
    <div class="n-mapwrap">
      <a class="skip" href="#n-list-h">跳過地圖，到附近清單</a>
      ${t ? `<div id="n-tiles-ask" class="n-ask" role="group" aria-labelledby="n-tiles-ask-t" hidden>
        <p id="n-tiles-ask-t">要載入街道底圖嗎？會連到 ${tn}，對方會收到你的 IP 位址，以及以你的位置為中心的地圖範圍（可以推知你大約在哪裡）。不載入也能用：門市位置、距離與清單都一樣。這個選擇會記在瀏覽器裡，之後可以用「載入街道底圖」勾選框更改。</p>
        <button type="button" class="btn-ghost" id="n-tiles-yes">載入底圖</button>
        <button type="button" class="btn-ghost" id="n-tiles-no">先用簡圖</button>
      </div>` : ''}
      <p id="n-map-note" class="n-map-note" hidden></p>
      <div id="n-map" role="region" aria-label="附近店點地圖" aria-describedby="n-map-desc"></div>
      ${geo.fixture ? '<span class="n-fixture-tag">示範資料</span>' : ''}
      <p id="n-map-desc" class="sr">地圖上的門市和清單相同。用方向鍵移動地圖、加號減號縮放。</p>
      <button type="button" class="btn-ghost" id="n-search-here" hidden>搜尋這個區域</button>
    </div>
    <div class="n-side">
      ${geo.fixture ? '<p class="stale" id="n-fixture">這是示範用的虛構店點，不是真實門市，也不是 OpenStreetMap 資料，只用來預覽功能。</p>' : ''}
      <div class="n-tools">
        <div class="field"><label for="n-area">選地區</label><select id="n-area"><option value="">請選擇地區</option></select></div>
        <div class="field narrow"><label for="n-radius">範圍</label><select id="n-radius"><option value="500">500 公尺</option><option value="1000" selected>1 公里</option><option value="2000">2 公里</option><option value="5000">5 公里</option></select></div>
        <button type="button" class="btn-ghost" id="n-last" hidden></button>
        ${t ? `<label class="n-tiles"><input type="checkbox" id="n-tiles" aria-describedby="n-tiles-note"> 載入街道底圖（${tn}）</label>
        <p class="muted small" id="n-tiles-note">勾選時，${tn} 的伺服器會收到你的 IP 位址，以及你正在看的地圖範圍。勾選之後，用定位找附近也會直接載入，範圍以你的位置為中心。</p>` : ''}
      </div>
      <details class="more" id="n-finder"><summary><span id="n-basis">以 ${fmtMoney(REF_AMOUNT)} 估算（預設金額）</span>・更改</summary>
        <div class="field narrow"><label for="n-amount">消費金額（元）</label><input id="n-amount" type="number" inputmode="numeric" min="1" max="${MAX_AMOUNT}" step="1" value="${REF_AMOUNT}" aria-describedby="n-amount-err"></div>
        <p class="field-err" id="n-amount-err" hidden>請輸入 1 到 ${MAX_AMOUNT.toLocaleString('en-US')} 元之間的金額，清單才會重新估算。</p>
        <fieldset class="opts">
          <legend class="sr">篩選條件</legend>
          <label><input id="n-owned" type="checkbox"> 只看我有的卡</label>
          <label><input id="n-new" type="checkbox"> 包含新戶限定優惠</label>
          <label><input id="n-nocond" type="checkbox"> 不看需達成資格或任務的優惠</label>
        </fieldset>
        <p class="muted small">這裡的更改只用在這一頁，不會儲存。要指定一家店來比較，請用${finder}。</p>
      </details>
      <div class="n-listwrap">
        <h3 id="n-list-h" tabindex="-1">附近清單</h3>
        <p id="n-summary" class="muted">按「用我的位置找附近」、選一個地區，或直接點地圖上的數字，這裡會列出那一帶的實體通路${PROMOS ? '、有收錄的店家活動，以及刷哪張卡' : '，以及在那裡刷哪張卡'}、用哪個支付的回饋率。</p>
        <p class="muted small" id="n-attr">${attr}</p>
${PROMOS ? `        <p class="n-only" id="n-only-row" hidden><label><input type="checkbox" id="n-only" autocomplete="off"> <span id="n-only-t"></span></label></p>
        <p class="muted small" id="n-only-note" hidden></p>
` : ''}        <ol id="n-list" class="n-list"></ol>
        <button type="button" class="btn-ghost" id="n-more" hidden></button>
        <p class="muted small" id="n-tail">找不到要去的店？回饋是看通路、不是看分店，直接用${finder}搜尋通路名稱。一般餐廳、停車場、醫院診所這類不限品牌的通路不會標在地圖上。</p>
      </div>
    </div>
  </div>
</section>`;
}
/**
 * 沒有 JavaScript（或附近模組載入失敗）時的替代內容：這次建置的店點資料裡有哪些通路，依類別列出連結。
 * 不用「通路的 kind 是 physical」當條件：那會把行動支付、計程車、醫院診所也列在「實體通路」底下。
 */
function nearbyNoJs(ctx) {
  const list = geo.channels.map((c) => index.get(c.id)).filter((c) => c && hasPage(c.id));
  const rows = channelsDoc.categories.map((cat) => [cat, list.filter((c) => c.category === cat.id)]).filter(([, kids]) => kids.length)
    .map(([cat, kids]) => `<li><strong>${esc(cat.name)}</strong>：${kids.map((c) => `<a href="${ctx.href(`channels/${c.id}/`)}">${esc(c.name)}</a>`).join('、')}</li>`).join('');
  return `<section class="no-js-only" id="nearby-nojs">
  <h2>實體通路</h2>
  <p class="muted">附近店點與地圖需要 JavaScript。下面是本站有收錄店點的實體通路，點進去可以看各通路的信用卡回饋排行。${PROMOS ? `品牌辦的門市活動列在<a href="${ctx.href('promos/')}">店家活動</a>頁。` : ''}</p>
  <ul class="plain">${rows}</ul>
</section>`;
}

{
  const ctx = mk('');
  const HOME_MAX = PROMOS ? 3 : 8; // 到期清單最多列幾組
  const dl = deadlineGroups(21);
  // 先列前 8 組；其餘的（含緩衝天數內的）先隱藏，前面的到期後由瀏覽器端補上。同一天的最多只會用到 8 組，多的不輸出
  const dlRows = dl.groups.filter((g) => dl.groups.filter((x) => x.date === g.date).indexOf(g) < HOME_MAX);
  // 常用通路：上面的品牌格（promoHero）已經有的品牌不再列一次；沒有品牌格時（總開關關著）全部都列
  const onTiles = new Set(PROMOS ? PROMOS.brands.filter((b) => b.state !== 'off').map((b) => b.channel) : []);
  const popular = ['pxmart', 'seven-eleven', 'costco', 'momo', 'shopee', 'ubereats', 'thsr', 'cpc', 'japan', 'agoda', 'insurance-premium', 'netflix'].filter((id) => index.has(id) && !onTiles.has(id));
  // 有附近入口時，這段說明搬到下面「這個站怎麼幫你省」，讓查詢器與入口進手機的第一屏
  const lead = `<p class="lead">選通路、填金額，比較本站收錄的 ${cards.length} 張信用卡與 ${payments.length} 種支付工具的估算回饋、上限、條件與到期日。每筆資料都附官方來源與查核日，過期自動標示。</p>`;
  // 開關關著：查詢器在最上面的舊順序。開著：店家活動打頭，查詢器、附近、常用通路依序往下，說明文字收起來
  const finderBlock = `${pendingNote()}
  ${finderBox(ctx, null)}
  <div id="results"><p class="hint js-only">先選一個通路，結果會顯示在這裡。也可以直接點下方的常用通路。</p><p class="hint no-js-only">${SPA
      ? '這個單頁版需要 JavaScript 才能查詢與換頁，目前沒有啟用，或程式沒有載入成功。請開啟 JavaScript 後重新整理頁面；下方與選單裡的連結在這之前不會有作用。'
      : '查詢器需要 JavaScript 才能使用，目前沒有啟用，或程式沒有載入成功。請從下方的「常用通路」或「看全部通路」進入，各通路頁都有信用卡回饋排行。'}</p></div>`;
  const popularBlock = `<section>
  <h2>常用通路</h2>
  <ul class="grid chips-grid">${popular.map((id) => `<li><a class="tile" href="${ctx.href(`channels/${id}/`)}"><span>${esc(channelName(id))}</span><small>${esc(channelName(index.get(id).category))}</small></a></li>`).join('')}</ul>
  <p><a href="${ctx.href('channels/')}">看全部 ${channelsDoc.channels.length} 個通路與 ${channelsDoc.categories.length} 個類別 →</a></p>
</section>`;
  const howBody = `${geo || PROMOS ? lead : ''}
  <ol class="steps">
    <li><strong>先看通路：</strong>同一張卡在不同通路的回饋差很多，先選你要去的地方。</li>
    <li><strong>再看上限與條件：</strong>高回饋多半有每月上限、需登錄或需切換方案，頁面會直接列出來；需要特定資格或登錄才有的回饋會另外標示。</li>
    <li><strong>最後疊加：</strong>商家會員點數、行動支付、信用卡、導購平台可以一層一層疊，<a href="${ctx.href('guides/')}">攻略頁</a>有順序說明。</li>
  </ol>
  <p class="muted">排行只比較本站收錄的 ${cards.length} 張卡，金額是依你輸入的消費估算，不是保證拿得到的回饋。本站不放辦卡導流連結、不收推薦佣金，排序只看估算回饋金額。</p>`;
  const nearbyBlock = geo ? nearbyEntry(ctx) : '';
  const strip = '<p class="g-strip js-only" id="g-strip" hidden></p>';
  const rest = dl.shown.length - HOME_MAX;
  const allDl = PROMOS
    ? `<p><a href="${ctx.href('deadlines/')}">看<span data-live-sure>完整</span>清單${rest > 0 ? `<span data-live-total>（另有 ${rest} 個項目）</span>` : ''}→</a></p>`
    : `<p><a href="${ctx.href('deadlines/')}">看<span data-live-sure>完整</span>到期清單${dl.shown.length ? `<span data-live-total>（${dl.shown.length} 個項目、共 ${dl.count} 筆）</span>` : ''}→</a></p>`;
  const deadlineBlock = `<section data-live-group="hide" data-live-window="21" data-live-buffer="${DL_BUFFER}" data-live-max="${HOME_MAX}">
  <h2>${PROMOS ? '快到期的優惠' : '21 天內到期'}</h2>
  ${dlRows.length ? `<ul class="deadline-list">${dlRows.map((g) => `<li${dlAttrs(g)}${dl.shown.slice(0, HOME_MAX).includes(g) ? '' : ' hidden'}><span class="tag">${esc(g.kind)}</span> <a href="${esc(dlHref(ctx, g))}"><strong>${esc(g.owner)}</strong></a>　<span data-live-n>${g.n}</span> 筆於 ${esc(fmtDate(g.date))} 到期 ${dlBadge(g)}${dlNext(g)}</li>`).join('')}</ul>` : ''}${dlEmpty('目前沒有即將到期的資料。', 21, dl.shown.length)}${allDl}
</section>`;
  const body = PROMOS ? `${promoHero(ctx)}${promoHome(ctx)}
<section class="hero${geo ? ' has-nearby' : ''}" id="find">
  <h2>查一家店：活動與刷哪張卡</h2>
  ${finderBlock}
</section>
${nearbyBlock}
${popularBlock}
${deadlineBlock}
<details class="more how">
  <summary>刷卡回饋怎麼算、怎麼排</summary>
  ${howBody}
</details>
${strip}` : `<section class="hero${geo ? ' has-nearby' : ''}">
  <h1>消費前先查：刷哪張、怎麼付比較划算</h1>
  ${geo ? '' : lead}
  ${finderBlock}
</section>
${nearbyBlock}
${strip}
${popularBlock}
${statGrid}
${deadlineBlock}
<section class="how">
  <h2>這個站怎麼幫你省</h2>
  ${howBody}
</section>`;
  page('', {
    title: SITE,
    description: PROMOS ? `今天有哪些店家活動：本站收錄的品牌門市活動，附期限、條件與官方來源。再選通路與金額，比較本站收錄的 ${cards.length} 張卡的估算回饋，每筆附官方來源、查核日與到期日。`
      : `省錢羅盤整理台灣信用卡回饋、行動支付、數位帳戶活存利率與通路省錢攻略。選通路與金額，就能比較本站收錄的 ${cards.length} 張卡的估算回饋，每筆附官方來源、查核日與到期日。`,
    body,
    lastmod: TODAY,
    jsonld: { '@context': 'https://schema.org', '@type': 'WebSite', name: SITE, url: SITE_URL + '/', inLanguage: 'zh-Hant-TW', description: '台灣消費優惠與理財資訊整理站' },
  });
}

// ---------- 通路 ----------
{
  const ctx = mk('channels/');
  // 這次建置有列出店家活動的品牌：磁磚加一行小字
  const withPromos = new Set(PROMOS ? PROMOS.brands.filter((b) => b.list.length).map((b) => b.channel) : []);
  const body = `<h1>刷哪張卡：先選一家店</h1>
<p class="lead">共 ${channelsDoc.channels.length} 個通路。點進去可以看本站收錄的信用卡在該通路的估算回饋排行、支付工具回饋與會員疊加攻略。</p>
<input id="chan-filter" class="filter" type="search" placeholder="篩選通路名稱" aria-label="篩選通路名稱">
<p id="filter-status" class="filter-status" role="status"></p>
${channelsDoc.categories.map((cat) => {
    const list = kidsOf(cat.id);
    // 沒有整類適用回饋的類別：標題不連結，也不放「整個類別」的磁磚；類別名稱改併進底下各通路的篩選字串，輸入「繳稅」「水電瓦斯」仍找得到
    const whole = !emptyIds.has(cat.id);
    return `<section class="cat" data-filter-group><h2>${whole ? `<a href="${ctx.href(`channels/${cat.id}/`)}">${esc(cat.name)}</a>` : esc(cat.name)}</h2>
<ul class="grid chips-grid">${list.map((c) => `<li data-filter-item="${esc([c.name, ...(c.aliases || []), ...(whole ? [] : [cat.name])].join(' ').toLowerCase())}"><a class="tile" href="${ctx.href(`channels/${c.id}/`)}"><span>${esc(c.name)}</span>${withPromos.has(c.id) ? `<small>${esc(PT.brand.tile)}</small>` : ''}</a></li>`).join('')}
${whole ? `<li data-filter-item="${esc(cat.name.toLowerCase())}"><a class="tile ghost" href="${ctx.href(`channels/${cat.id}/`)}"><span>${esc(cat.name)}（整個類別）</span></a></li>` : ''}</ul></section>`;
  }).join('')}`;
  page('channels/', { title: '依通路比較付款回饋', description: '全聯、7-ELEVEN、好市多、momo、蝦皮、高鐵、加油、海外消費等通路的信用卡估算回饋排行與疊加攻略，比較範圍為本站收錄的卡片。', body, crumbs: [['', '首頁'], [null, '通路']], lastmod: DATA_DATE });

  for (const target of index.values()) {
    if (noPage.has(target.id)) continue;
    const c = mk(`channels/${target.id}/`);
    const catId = target.isCategory ? null : target.category;
    // 所屬類別沒有自己的頁面時，麵包屑不列那一層
    const trail = [['', '首頁'], ['channels/', '通路'], ...(catId && hasPage(catId) ? [[`channels/${catId}/`, channelName(catId)]] : []), [null, target.name]];
    const kids = target.isCategory ? `<ul class="grid chips-grid">${kidsOf(target.id).map((x) => `<li><a class="tile" href="${c.href(`channels/${x.id}/`)}"><span>${esc(x.name)}</span></a></li>`).join('')}</ul>` : '';
    if (target.isCategory && emptyIds.has(target.id)) {
      // 類別本身沒有整類適用的回饋：不畫空的排行，改成帶去底下通路的導覽頁，也不列入 sitemap
      page(`channels/${target.id}/`, {
        title: `${shortName(target.name)}類別的通路`,
        description: `「${target.name}」類別底下的通路：${kidsOf(target.id).map((x) => x.name).join('、')}。本站沒有收錄整個類別都適用的回饋，請從各通路頁查看信用卡回饋排行。`,
        crumbs: trail, noindex: true,
        body: `<h1>${esc(target.name)}：這個類別的通路</h1>
<p class="lead">本站目前沒有收錄整個「${esc(target.name)}」類別都適用的回饋，回饋規則是分別指定底下各個通路的。請選一個通路看它的信用卡回饋排行。</p>
${kids}
<p><a href="${c.href('channels/')}">看全部通路 →</a></p>`,
      });
      continue;
    }
    const cardList = rank(cards, target, RANK);
    const top = cardList[0];
    const free = bestFree(cardList);
    const answer = answerLine(cardList, { amount: REF_AMOUNT, kind: 'card' });
    // 說明文字不點名單一卡片，並寫明比較範圍與估算條件；需要資格、任務或登錄才有的回饋另外標示
    const scope = `本站收錄的 ${cards.length} 張卡中，以消費 ${fmtMoney(REF_AMOUNT)} 估算`;
    const both = free && top && !isFree(top.reward) && top.est.value > free.est.value;
    const figure = !top || !(top.est.value > 0) ? ''
      : both ? `${scope}：不需特定資格或登錄的回饋最高約 ${fmtMoney(free.est.value)}，達成指定資格、任務或登錄後最高約 ${fmtMoney(top.est.value)}。`
        : free ? `${scope}，回饋最高約 ${fmtMoney(free.est.value)}（不需特定資格或登錄）。`
          : `${scope}，達成指定資格、任務或登錄後回饋最高約 ${fmtMoney(top.est.value)}。`;
    // 類別頁的標題帶「類別」兩個字，和同名的通路頁（例如「保費」）區分開來
    const label = target.isCategory ? `${target.name}類別` : target.name;
    const plainDesc = figure ? `${label}刷哪張卡回饋較高？${figure}各筆回饋的上限、條件與到期日都附官方來源。`
      : `${label}的信用卡回饋整理：本站收錄的 ${cards.length} 張卡目前沒有查到適用的現行回饋資料。這不代表沒有優惠，請以各發卡機構的官方公告為準。`;
    // 有活動的品牌：先活動、再刷卡。其餘通路維持以刷卡為主；設定檔裡沒有的通路完全不變
    const brand = promoBrandOf(target);
    const asBrand = hasPromos(brand);
    const desc = (asBrand ? promoFill(PT.brand.docLead, { brand: brand.name }) : '') + plainDesc;
    const body = `<h1>${asBrand ? esc(promoFill(PT.brand.pageTitle, { brand: brand.name })).replace(/：(.+)$/, '：<span class="nb">$1</span>') : `${esc(label)}：刷哪張、怎麼付回饋較高`}</h1>${asBrand ? `\n${promoJump()}` : ''}
${target.aliases?.length ? `<p class="muted">也稱：${target.aliases.map(esc).join('、')}</p>` : ''}${promoChannel(target)}${asBrand ? `\n<h2>${esc(PT.brand.jumpCards)}</h2>` : ''}
${pendingNote(target)}
${payNoteLine(target)}
<p class="answer" id="r-answer"${answer ? '' : ' hidden'}>${answer}</p>
${finderBox(c, target)}
${channelResults(c, target, cardList)}
${target.isCategory ? `<section><h2>這個類別的通路</h2>${kids}</section>` : ''}`;
    const m = merchantBy.get(target.id);
    // 有卡片的優惠全數到期時，通路頁會出現換期提醒，所以那一天也算這一頁的變動（payOnly 的通路只看指名它的卡）
    const lastmod = changedOf([...rank(cards, target, { ...RANK, includeNew: true }), ...rank(payments, target, { ...RANK, includeNew: true }), ...upcoming(cards, target, TODAY), ...upcoming(payments, target, TODAY)].map((e) => e.reward).concat(m?.tips || [], brand?.list || []),
      [...goneFor(target), ...(m?.expired || []), ...goneAt(cards, target).map((c) => ({ validUntil: c.pendingRefresh }))]);
    // 完全沒有資料（沒有回饋、也沒有會員攻略）的通路頁不列入 sitemap
    page(`channels/${target.id}/`, { title: asBrand ? promoFill(PT.brand.docTitle, { brand: brand.name }) : `${shortName(target.name)}${target.isCategory ? '類別' : ''}刷哪張卡？信用卡回饋比較`, description: desc, body, crumbs: trail, lastmod, noindex: emptyIds.has(target.id) && !m && !asBrand });
  }
}

// ---------- 店家活動頁（內容見上面「店家活動」那一段；開關關著時沒有這一頁） ----------
if (PROMOS) page('promos/', promoPage(mk('promos/')));

// ---------- 附近（有店點資料才有這一頁；總開關關著也有，只是不提活動） ----------
if (geo) {
  const ctx = mk('nearby/');
  page('nearby/', {
    title: PROMOS ? NEARBY_H1() : '附近的實體通路刷哪張卡',
    description: `${PROMOS ? '附近有哪些店、本站收錄的店家活動、刷哪張卡' : '附近有哪些實體通路、刷哪張卡'}：用地圖與清單列出本站收錄的連鎖門市，依距離排序。可以定位、選地區或點地圖，不提供位置也能用；定位座標不離開你的瀏覽器。`,
    crumbs: [['', '首頁'], [null, '附近']],
    lastmod: geo.generatedAt,
    body: `<h1 id="n-h">${NEARBY_H1()}</h1>
${nearbyBox(ctx)}
${SPA ? '' : nearbyNoJs(ctx)}`,
  });
}

// ---------- 信用卡 ----------
/** 這張卡在 day 當天如果收錄的回饋已經全數到期，回傳最晚的到期日；還有沒到期的（含尚未生效的）就回傳 null。 */
function cardPendingAt(c, day) {
  if (c.rewards.some((r) => validity(r, day) !== 'expired')) return null;
  return c.pendingRefresh || maxDate([...c.rewards, ...(c.expired || [])].map((r) => r.validUntil));
}
/** 這張卡在 day 當天已到期、又沒有收錄到接續的回饋（判斷在 engine.js 的 lapsedRewards，和換期提醒的張數共用），到期日晚的排前面。 */
const cardLapsedAt = (c, day) => lapsedRewards(c, index, day)
  .sort((a, b) => b.validUntil.localeCompare(a.validUntil) || b.rate - a.rate || (lapsedName(a) < lapsedName(b) ? -1 : 1));
const lapsedName = (r) => {
  const name = r.title || r.channels.map(channelName).filter(Boolean).join('、') || '部分通路';
  return /%/.test(name) || !Number.isFinite(r.rate) ? name : `${name} ${fmtRate(r.rate)}`;
};
/**
 * 內容會隨日期改變的片段：從建置日起，每逢這張卡有回饋生效或到期就算一段，每段各輸出一份，只有建置日那一段不隱藏。
 * 頁面沒有重建時，瀏覽器端依當天日期換成對應的那一段（app.js 的 refreshDays）；挑選與計算的規則只在這裡寫一次。
 * fn(day, attrs)：回傳那一天的 HTML（attrs 放進最外層標籤），沒有內容就回傳空字串。
 */
function byDay(c, fn) {
  const cuts = [...new Set([...c.rewards, ...(c.expired || [])].flatMap((r) => [r.validFrom, dayAfter(r.validUntil), dayAfter(r.applyUntil)]))].filter((d) => isDay(d) && d > TODAY).sort();
  const segs = [];
  for (const day of [TODAY, ...cuts]) {
    const html = fn(day, '');
    if (!segs.length || segs[segs.length - 1].html !== html) segs.push({ day, html });
  }
  return segs.map((s, i) => fn(s.day, `${i ? ` data-day-from="${s.day}"` : ''}${segs[i + 1] ? ` data-day-until="${addDays(segs[i + 1].day, -1)}"` : ''}${i ? ' hidden' : ''}`)).join('');
}
/** 摘要前面的說明：優惠全數到期後，摘要寫的是哪一天以前的內容。 */
const summaryAsOf = (c) => byDay(c, (day, attrs) => { const p = cardPendingAt(c, day); return p ? `<span${attrs}>${esc(fmtDate(p))} 以前的內容：</span>` : ''; });
{
  const ctx = mk('cards/');
  const issuers = [...new Set(cards.map((c) => c.issuer))];
  const body = `<h1>信用卡與簽帳卡資料庫</h1>
<p class="lead">本站收錄 ${cards.length} 張現行卡片（不是市面上所有的卡）。勾選「我有這張」後，查詢器可以只比較你手上的卡（紀錄只存在你的瀏覽器）。</p>
<p class="muted">每張卡下方的「收錄的回饋中最高」是單一筆回饋規則的回饋率，通常限指定通路或方案，並有上限、條件與期限，詳見卡片頁。</p>
<input id="card-filter" class="filter" type="search" placeholder="篩選銀行或卡名" aria-label="篩選銀行或卡名">
<p id="filter-status" class="filter-status" role="status"></p>
${issuers.map((iss) => `<section data-filter-group><h2>${esc(iss)}</h2><ul class="card-list">${cards.filter((c) => c.issuer === iss).map((c) => {
    const line = byDay(c, (day, attrs) => {
      const pending = cardPendingAt(c, day);
      if (pending) return `<p class="muted"${attrs}>本站收錄的優惠已於 ${esc(fmtDate(pending))} 到期，新一期權益查核中</p>`;
      // 代表數字不用「待確認」的資料（排行與卡片頁也不把它列為首選）；整張卡只有待確認的資料時才用，並標出來
      const liveList = [...c.rewards].filter((r) => isLive(r, day) && r.audience !== 'new' && !applyClosed(r, day)).sort((a, b) => b.rate - a.rate);
      const best = liveList.find((r) => r.source?.confidence !== 'low') || liveList[0];
      // 回饋率旁邊一定帶條件標籤與有效狀態；有效狀態由瀏覽器端依當天日期更新
      const bestHtml = best ? `<span class="card-best" data-reward>收錄的回饋中最高 <b>${esc(fmtRate(best.rate))}</b>（${esc(best.title)}）${reqChips(best)}${best.source?.confidence === 'low' ? ' <span class="conf low">待確認</span>' : ''} ${validityBadge(best, TODAY)}</span>　·　` : '';
      return `<p class="muted"${attrs}>${bestHtml}${c.rewards.filter((r) => validity(r, day) !== 'expired').length} 筆回饋規則${cardLapsedAt(c, day).length ? '　·　部分回饋已到期，新一期查核中' : ''}</p>`;
    });
    return `<li class="card" data-filter-item="${esc((c.issuer + ' ' + c.name).toLowerCase())}">
  <h3><a href="${ctx.href(`cards/${c.id}/`)}">${esc(c.name)}</a></h3>
  <p>${summaryAsOf(c)}${esc(c.summary)}</p>
  ${line}
  <label class="own"><input type="checkbox" data-own="${esc(c.id)}"> 我有這張</label>
</li>`;
  }).join('')}</ul></section>`).join('')}`;
  page('cards/', { title: '信用卡與簽帳卡資料庫', description: `本站收錄 ${cards.length} 張台灣現行信用卡與簽帳卡的回饋規則、上限、條件與到期日，逐筆附官方來源。`, body, crumbs: [['', '首頁'], [null, '信用卡']], lastmod: changedOf(cards.flatMap((c) => c.rewards), cards.flatMap((c) => [...(c.expired || []), { validUntil: c.pendingRefresh }])) });

  for (const c of cards) {
    const cc = mk(`cards/${c.id}/`);
    // 「現行」只列今天有效的；已過期的資料不混在裡面（合併時通常已剔除，這裡是沒有先合併就建置時的保險）
    const live = c.rewards.filter((r) => isLive(r, TODAY)).sort((a, b) => b.rate - a.rate);
    const soon = c.rewards.filter((r) => validity(r, TODAY) === 'upcoming').sort((a, b) => b.rate - a.rate);
    const rctx = { today: TODAY, channelName, channelHref: (id) => (hasPage(id) ? cc.href(`channels/${id}/`) : null) };
    // 在資料裡的順序：同回饋率時照它排，瀏覽器端重排（app.js 的 refreshGroups）才會和重建的版本一樣
    const order = (r) => ` data-order="${c.rewards.indexOf(r)}"`;
    const official = safeUrl(c.officialUrl);
    const officialLink = official ? `<a href="${esc(official)}" target="_blank" rel="noopener nofollow">官方卡片頁 ↗</a>` : '';
    const pending = cardPendingAt(c, TODAY);
    const lapsed = pending ? [] : cardLapsedAt(c, TODAY);
    // 全數到期的提醒放在標題之後、摘要之前（手機第一屏就看得到）；部分到期的列在「現行回饋」底下
    const pendingHtml = byDay(c, (day, attrs) => { const p = cardPendingAt(c, day); return p ? `<p class="stale" role="status"${attrs}>本站收錄的這張卡優惠已於 ${esc(fmtDate(p))} 到期，新一期權益還在查核。請先以${officialLink || '官方卡片頁'}為準。</p>\n` : ''; });
    const partial = (day) => (cardPendingAt(c, day) ? [] : cardLapsedAt(c, day));
    const leadNote = byDay(c, (day, attrs) => (partial(day).length ? `<span${attrs}>（部分回饋已到期，請以下方「現行回饋」為準）</span>` : ''));
    const lapsedHtml = byDay(c, (day, attrs) => { const l = partial(day); return l.length ? `<div class="stale"${attrs}><ul class="plain">${l.map((r) => `<li>${esc(lapsedName(r))} 已於 ${esc(fmtDate(r.validUntil))} 到期，新一期查核中</li>`).join('')}</ul></div>\n` : ''; });
    const body = `<h1>${esc(c.issuer)} ${esc(c.name)}</h1>
${pendingHtml}<p class="lead">${summaryAsOf(c)}${esc(c.summary)}${leadNote}</p>
<dl class="facts">
  <div><dt>發卡機構</dt><dd>${esc(c.issuer)}</dd></div>
  ${c.networks?.length ? `<div><dt>卡別</dt><dd>${c.networks.map(esc).join('、')}</dd></div>` : ''}
  <div><dt>年費</dt><dd>${esc(c.annualFee)}</dd></div>
  ${c.rewardCurrency ? `<div><dt>回饋形式</dt><dd>${esc(c.rewardCurrency)}</dd></div>` : ''}
</dl>
<p><label class="own"><input type="checkbox" data-own="${esc(c.id)}"> 我有這張（查詢時可只比較我有的卡）</label>　${officialLink}</p>
${pending ? '' : `<section data-live-group="count"><h2>現行回饋（<span data-live-count>${live.length}</span> 筆）</h2>
<p class="stale" data-live-gone hidden>這一頁產生之後，下面列出的回饋都已經到期，僅供對照。新一期權益請以${officialLink || '官方卡片頁'}為準。</p>
<p class="stale" data-live-moved hidden>這一頁產生之後，原本列在「已公告、尚未生效」的回饋已經生效，改列在這裡；已經到期的回饋排在後面並標示「已過期」。</p>
<p class="stale" data-live-some hidden>這一頁產生之後，有部分回饋已經到期，排在後面並標示「已過期」，僅供對照。</p>
${lapsedHtml}<p class="muted" data-live-empty${live.length ? ' hidden' : ''}>目前沒有生效中的回饋。</p>
<ul class="rewards" id="live-rewards">${live.map((r) => rewardRow(r, rctx, order(r))).join('')}</ul></section>`}
${soon.length ? `<section data-live-group="upcoming" data-live-move="live-rewards" data-live-hide-empty><h2>已公告、尚未生效（<span data-live-count>${soon.length}</span> 筆）</h2><ul class="rewards">${soon.map((r) => rewardRow(r, rctx, ` data-live-row${order(r)}`)).join('')}</ul></section>` : ''}
${c.notes?.length ? `<h2>注意事項</h2><ul class="plain">${c.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
<p class="muted">本頁為自行整理的摘要，未包含全部條款。申辦或消費前請以${esc(c.issuer)}官方公告為準。</p>`;
    // 搜尋結果與社群分享只看得到這一段：有回饋到期、新一期還沒收錄時，不把摘要裡的回饋率寫成現行
    const description = pending ? `${c.issuer} ${c.name}：本站收錄的優惠已於 ${fmtDate(pending)} 到期，新一期權益查核中，請先以官方公告為準。`
      : lapsed.length ? `${c.issuer} ${c.name}的回饋整理：${lapsed.slice(0, 2).map(lapsedName).join('、')}${lapsed.length > 2 ? ` 等 ${lapsed.length} 筆回饋` : ' '}已到期，新一期查核中；其餘 ${c.rewards.filter((r) => validity(r, TODAY) !== 'expired').length} 筆的回饋率、上限、條件與到期日附官方來源。`
        : `${c.issuer} ${c.name}的現行回饋率、上限、條件與到期日整理：${c.summary}`;
    page(`cards/${c.id}/`, { title: `${c.issuer} ${shortName(c.name)} 回饋整理`, description, body, crumbs: [['', '首頁'], ['cards/', '信用卡'], [null, `${c.issuer} ${c.name}`]], lastmod: changedOf(c.rewards, [...(c.expired || []), { validUntil: c.pendingRefresh }]) });
  }
}

// ---------- 數位帳戶 ----------
{
  const ctx = mk('accounts/');
  const sorted = accounts.map((a) => ({ a, v: accountView(a, 100000, TODAY) })).sort((x, y) => compareAccounts(x.v, y.v));
  const body = `<h1>數位帳戶與高利活存比較</h1>
<p class="lead">比較本站收錄的 ${accounts.length} 個帳戶的活存利率級距、適用金額、條件與期限。高利活存多半有金額上限、期間或任務條件，請看清楚再搬錢。</p>
<form class="calc" id="acct-calc" novalidate>
  <div class="field"><label for="a-balance">預計存入金額（元）</label><input id="a-balance" type="number" inputmode="numeric" min="0" step="1000" value="100000"></div>
  <label><input id="a-new" type="checkbox" checked> 包含新戶限定利率</label>
</form>
<p class="muted" id="acct-note" role="status">依存入 ${fmtMoney(100000)} 放一年估算稅前利息，假設各級距的條件都有達成。</p>
<details class="more calc-how"><summary>估算方式與假設</summary>
<p class="muted small">假設今天存入並放滿一年，逐月計算。每個利率只在自己的有效期間內計入，到期後改用已收錄的下一期利率或牌告利率；標示「限前 N 個月」的短期優惠只計入那幾個月。到期後如果沒有收錄後續利率，那段期間不計息，金額下方會註明從哪一天起未計入。存款超過已收錄級距的額度時，超過的部分同樣不計息，金額下方會註明從多少錢以上未計入；實際上銀行多半會以牌告利率計息，所以這類帳戶的估算可能偏低。同一家銀行有不能同時適用的方案（例如限新戶與限舊戶）時，各方案分開算，只採計利息最高的一種，最高年利率也列那一種的。標示「待確認」的利率不計入估算與排序，除非那個帳戶沒有其他現行利率。假設任務條件都有達成；實際利息以銀行計算為準。</p>
</details>
<p class="js-only"><button type="button" class="btn-ghost" id="tiers-toggle">展開全部級距與條件</button></p>
<div class="table-wrap"><table class="accounts" id="acct-table">
<thead><tr><th scope="col">帳戶</th><th scope="col">最高年利率</th><th scope="col">估算一年利息</th><th scope="col">利率級距與條件</th></tr></thead>
<tbody>${sorted.map(({ a, v }) => `<tr id="${esc(a.id)}" data-account="${esc(a.id)}">
  <th scope="row"><strong>${esc(a.bank)}</strong><br>${esc(a.name)}${safeUrl(a.officialUrl) ? `<br><a href="${esc(safeUrl(a.officialUrl))}" target="_blank" rel="noopener nofollow">官方頁 ↗</a>` : ''}</th>
  <td class="num" data-cell="rate">${rateCell(v.tier, v.ended, v)}</td>
  <td class="num" data-cell="interest">${interestCell(v)}</td>
  <td><details class="more tiers-wrap" data-live-group="count"><summary>看 <span data-live-count>${a.tiers.length}</span> 個利率級距、條件與官方來源</summary><ul class="tiers">${a.tiers.map((t) => `<li data-reward><b>${esc(fmtRate(t.rate))}</b>　${esc(tierRange(t))}${t.audience === 'new' ? ' <span class="chip warn">限新戶</span>' : ''}${t.audience === 'condition' ? ' <span class="chip">需達成條件</span>' : ''}${t.durationMonths ? ` <span class="chip warn">限前 ${esc(num(t.durationMonths))} 個月</span>` : ''} ${validityBadge(t, TODAY)}${t.condition ? `<br><span class="muted">${esc(t.condition)}</span>` : ''}${sourceLine(t)}</li>`).join('')}</ul>
  ${perks(a)}</details></td>
</tr>`).join('')}</tbody></table></div>
<h2>看利率之前先知道</h2>
<ul class="plain">
  <li>活動利率通常只適用一定金額以內，超過的部分回到一般活儲利率。</li>
  <li>「新戶」的定義各家不同，多數指從未開過該行任何存款帳戶。</li>
  <li>存款保險對每一存款人在同一家要保機構有最高保額，細節見<a href="${ctx.href('invest/')}">理財頁</a>。</li>
</ul>`;
  page('accounts/', { title: '數位帳戶與高利活存比較', description: `比較 ${accounts.length} 個數位帳戶的活存年利率、適用金額上限、新戶與任務條件、活動期限與跨行免手續費次數，附官方來源。`, body, crumbs: [['', '首頁'], [null, '數位帳戶']], lastmod: changedOf(accounts.flatMap((a) => a.tiers), accounts.flatMap((a) => [...(a.expired || []), ...accountTexts(a)])) });
}
/** 帳戶的權益與說明，依顯示順序：每一項是純文字或 { text, validUntil }。 */
function accountTexts(a) {
  const p = a.perks || {};
  return [p.freeTransfers, p.freeWithdrawals, ...(p.other || []), ...(a.notes || [])].filter(Boolean);
}
function perks(a) {
  const li = accountTexts(a).map((n) => textItem(n, TODAY)).join('');
  return li ? `<ul class="plain small">${li}</ul>` : '';
}

// ---------- 行動支付 ----------
{
  const ctx = mk('payments/');
  const rctx = { today: TODAY, channelName, channelHref: (id) => (hasPage(id) ? ctx.href(`channels/${id}/`) : null) };
  const body = `<h1>行動支付、電子支付與點數</h1>
<p class="lead">支付工具本身的回饋，加上它和信用卡回饋怎麼疊。感應式錢包（Apple Pay、Google Pay）本身沒有回饋，回饋取決於綁定的卡。</p>
${payments.map((p) => {
    // 過期的通常已在合併時剔除，這裡是沒有先合併就建置時的保險；頁面沒有重建時由 app.js 的 refreshGroups 排到後面並標示
    const list = (p.rewards || []).filter((r) => validity(r, TODAY) !== 'expired');
    const none = '目前沒有收錄此支付工具自身的現行回饋活動。';
    return `<section class="pay" id="${esc(p.id)}">
  <h2>${esc(p.name)}</h2>
  <p>${esc(p.summary)}</p>
  <dl class="facts">
    <div><dt>經營者</dt><dd>${esc(p.operator)}</dd></div>
    ${p.pointsCurrency ? `<div><dt>點數</dt><dd>${esc(p.pointsCurrency)}</dd></div>` : ''}
    <div><dt>與信用卡疊加</dt><dd>${esc(p.howItStacks)}</dd></div>
  </dl>
  ${list.length ? `<div data-live-group="count"><p class="stale" data-live-gone hidden>${none}下面列出的回饋在這一頁產生之後都已經到期，僅供對照。</p>
  <p class="stale" data-live-some hidden>這一頁產生之後，有部分回饋已經到期，排在後面並標示「已過期」，僅供對照。</p>
  <ul class="rewards" data-live-order>${list.map((r, i) => rewardRow(r, rctx, ` data-order="${i}"`)).join('')}</ul></div>` : `<p class="muted">${none}</p>`}
  ${p.notes?.length ? `<ul class="plain small">${p.notes.map((n) => textItem(n, TODAY)).join('')}</ul>` : ''}
  ${safeUrl(p.officialUrl) ? `<p><a href="${esc(safeUrl(p.officialUrl))}" target="_blank" rel="noopener nofollow">官方網站 ↗</a></p>` : ''}
</section>`;
  }).join('')}`;
  page('payments/', { title: '行動支付、電子支付與點數', description: 'LINE Pay、街口支付、全支付、icash Pay、悠遊付、Pi 拍錢包等支付工具的回饋、點數價值與信用卡疊加方式，附官方來源。', body, crumbs: [['', '首頁'], [null, '行動支付']], lastmod: changedOf(payments.flatMap((p) => p.rewards || []), payments.flatMap((p) => [...(p.expired || []), ...(p.notes || [])])) });
}

// ---------- 攻略 ----------
{
  const ctx = mk('guides/');
  const body = `<h1>省錢攻略：回饋怎麼一層一層疊</h1>
<p class="lead">同一筆消費最多可以拿到四層回饋。順序對了，不用多花錢就多拿一點。</p>
<ol class="layers">
  <li><h2>第一層：商家自己的會員與點數</h2><p>結帳前先出示會員條碼或登入會員。商家點數（例如超商、超市、百貨的會員點數）和你用什麼付款通常無關，是最容易漏掉的一層。</p></li>
  <li><h2>第二層：支付工具</h2><p>行動支付或電子支付自己會給點數或折抵。重點是確認「這個支付綁信用卡付款」時，信用卡回饋還在不在，有些卡綁定特定支付後只剩基本回饋。</p></li>
  <li><h2>第三層：信用卡</h2><p>從你手上的卡裡，選在該通路回饋較高、而且這個月上限還沒用完的那張。需要登錄或切換方案的，先做完再刷。</p></li>
  <li><h2>第四層：導購平台（限網購）</h2><p>網購前先從導購平台點進商店再下單，可以另外拿到一筆回饋。注意要在同一個瀏覽器完成、不要中途改用 App，並留意哪些商品類別不計回饋。</p></li>
</ol>
<h2>五個容易踩到的地方</h2>
<ul class="plain">
  <li><strong>上限：</strong>回饋率再高，超過每月上限的部分只剩基本回饋。大額消費先算上限。</li>
  <li><strong>登錄：</strong>需登錄的活動多半有名額，月初或活動開始當天先登錄。</li>
  <li><strong>海外交易手續費：</strong>外幣計價或在海外結帳，發卡機構多半會另收國外交易手續費（常見約為交易金額的 1.5%，實際費率以各卡官方費用表為準），海外回饋要扣掉這筆才是實拿。</li>
  <li><strong>不計回饋的項目：</strong>保費、稅款、水電瓦斯、儲值、代扣繳，多數卡的一般回饋不適用，要看專屬卡或專屬活動。</li>
  <li><strong>期限：</strong>多數權益半年一換（6 月底、12 月底），到期前後記得回來看。</li>
</ul>
<h2>各通路的疊加攻略</h2>
<ul class="grid chips-grid">${merchants.filter((m) => index.has(m.channelId)).map((m) => `<li><a class="tile" href="${ctx.href(`channels/${m.channelId}/`)}"><span>${esc(channelName(m.channelId))}</span><small>${esc(channelName(index.get(m.channelId).category))}</small></a></li>`).join('')}</ul>`;
  page('guides/', { title: '省錢攻略：回饋怎麼疊', description: '商家會員點數、行動支付、信用卡、導購平台四層回饋的疊加順序，以及上限、登錄、海外手續費等常見陷阱。', body, crumbs: [['', '首頁'], [null, '攻略']] });
}

// ---------- 理財 ----------
{
  const ctx = mk('invest/');
  const SECTIONS = [['safety', '保障與風險'], ['deposit', '存款與利率'], ['tax', '稅務與健保補充保費'], ['broker', '投資的交易成本'], ['basics', '基本觀念與制度']];
  const body = `<h1>理財資訊：制度、利率與費用</h1>
<p class="lead">這裡只整理制度、官方利率與費用規則，不推薦任何個別股票、基金、ETF 或保險商品。</p>
${SECTIONS.map(([id, name]) => {
    const items = invest.filter((i) => i.section === id);
    if (!items.length) return '';
    return `<section><h2>${name}</h2>${items.map((it) => `<article class="info" id="${esc(it.id)}">
  <h3>${esc(it.title)}</h3>
  <p>${esc(it.body)}</p>
  ${it.facts?.length ? `<div class="table-wrap"><table class="factable"><tbody>${it.facts.map((f) => {
      const c = confidenceLabel(f.source);
      return `<tr><th scope="row">${esc(f.label)}</th><td><strong>${esc(f.value)}</strong><br><span class="src"><span class="conf ${c.cls}">${esc(c.text)}</span><span>資料日 ${esc(fmtDate(f.asOf))}</span>${safeUrl(f.source?.url) ? `<a href="${esc(safeUrl(f.source.url))}" target="_blank" rel="noopener nofollow">${esc(f.source.title)} ↗</a>` : `<span>${esc(f.source?.title)}</span>`}</span></td></tr>`;
    }).join('')}</tbody></table></div>` : ''}
</article>`).join('')}</section>`;
  }).join('')}
<p class="muted">本頁內容為一般性資訊，不是投資建議。政府機關資料依各機關的資料開放宣告使用並標示出處。</p>`;
  page('invest/', { title: '理財資訊：制度、利率與費用', description: '存款保險、定存牌告利率、利息與股利的稅務門檻、健保補充保費、台股交易成本等制度性資訊，逐筆附官方來源。', body, crumbs: [['', '首頁'], [null, '理財']], lastmod: verifiedOf(invest.flatMap((i) => i.facts || [])) });
}

// ---------- 到期清單 ----------
{
  const ctx = mk('deadlines/');
  const all = collectDeadlines();
  const ending = deadlineGroups(60);
  const soon = all.filter((i) => validity(i.rec, TODAY) === 'upcoming').sort((a, b) => a.rec.validFrom.localeCompare(b.rec.validFrom));
  // 需要登錄的：還沒生效的也輸出，先隱藏，到了生效日由瀏覽器端顯示（站台還沒重建時才不會漏掉）
  const reg = all.filter((i) => i.rec.needRegistration && validity(i.rec, TODAY) !== 'expired');
  const regLive = reg.filter((i) => isLive(i.rec, TODAY)).length;
  // data-live-*：站台還沒重建時，瀏覽器端依當天日期把已過期的列收起來、重算標題裡的筆數（見 app.js 的 refreshGroups）
  const row = (i, { attrs = '', from = false, extra = '' } = {}) => `<li data-reward${attrs}><span class="tag">${esc(i.kind)}</span> <a href="${esc(dlHref(ctx, i))}"><strong>${esc(i.owner)}</strong>　${esc(i.title)}</a> ${validityBadge(i.rec, TODAY)}${applyChip(i.rec, TODAY)}${extra}<span class="muted">　${from ? `${esc(fmtDate(i.rec.validFrom))} 起` : i.rec.validUntil ? `${esc(fmtDate(i.rec.validUntil))} 止` : '官方未載明期限'}</span></li>`;
  const nextTag = (i) => (i.next ? ' <span class="chip">已收錄下一期</span>' : ' <span class="chip warn">未見下一期</span>');
  const groupBlock = (g) => {
    // 全部都有或都沒有後續時，標題的標籤已經講完；有的有、有的沒有時才逐筆標
    const mixed = new Set(g.items.map((i) => i.next)).size > 1;
    return `<details class="dl-group"${dlAttrs(g)}${g.n ? '' : ' hidden'}><summary><span class="tag">${esc(g.kind)}</span> <strong>${esc(g.owner)}</strong>　<span data-live-n>${g.n}</span> 筆 ${dlBadge(g)}${dlNext(g)}</summary><ul class="deadline-list">${g.items.map((i) => row(i, { attrs: ` data-live-item${i.on ? '' : ' hidden'}`, extra: mixed ? nextTag(i) : '' })).join('')}</ul></details>`;
  };
  const dates = [...new Set(ending.groups.map((g) => g.date))];
  const pendList = pendingListText(pending.full, cards.length, pending.partial);
  const body = `<h1>到期與即將生效清單</h1>
<p class="lead">60 天內到期的回饋與利率，以及已公告但尚未生效的新權益。銀行權益多在 6 月底與 12 月底換檔。</p>
<p class="stale" id="dl-pending"${pendList ? '' : ' hidden'}>${esc(pendList)}</p>
<p class="muted">「後續權益未見公告」表示查核當天在官方頁面還沒看到下一期的內容，不代表優惠一定結束；「部分已收錄」表示只有其中幾筆找得到同一個方案的下一期，展開可以看是哪幾筆。請在到期前後回官方頁面確認。</p>
<section data-live-group="hide" data-live-window="60" data-live-buffer="${DL_BUFFER}">
<h2>60 天內到期（<span data-live-sure><span data-live-count>${ending.shown.length}</span> 個項目、共 <span data-live-items>${ending.count}</span> 筆</span><span data-live-unsure hidden>清單可能不完整</span>）</h2>
${dlEmpty('目前沒有。', 60, ending.shown.length)}
${dates.map((d) => { const gs = ending.groups.filter((g) => g.date === d); const n = gs.filter((g) => g.n).length; return `<div data-live-block${n ? '' : ' hidden'}><h3>${esc(fmtDate(d))} 到期（<span data-live-block-n>${n}</span> 個項目）</h3>${gs.map(groupBlock).join('')}</div>`; }).join('')}
</section>
<section data-live-group="upcoming">
<h2>已公告、尚未生效（<span data-live-count>${soon.length}</span> 筆）</h2>
${soon.length ? `<ul class="deadline-list">${soon.map((i) => row(i, { attrs: ' data-live-row', from: true })).join('')}</ul><p class="muted" data-live-empty hidden>列在這裡的項目都已經生效或到期。</p>` : '<p class="muted">目前沒有收錄到已公告的新權益。</p>'}
</section>
<section data-live-group="live">
<h2>需要登錄才有回饋（<span data-live-count>${regLive}</span> 筆）</h2>
${reg.length ? `<ul class="deadline-list">${reg.map((i) => row(i, { attrs: ` data-live-row${isLive(i.rec, TODAY) ? '' : ' hidden'}` })).join('')}</ul><p class="muted" data-live-empty${regLive ? ' hidden' : ''}>${regLive ? '這一頁產生時列出的項目都已到期。' : '目前沒有。'}</p>` : '<p class="muted">目前沒有。</p>'}
</section>`;
  page('deadlines/', { title: '到期與即將生效清單', description: '60 天內到期的信用卡回饋、數位帳戶利率與通路優惠，以及已公告尚未生效的新權益與需登錄的活動。', body, crumbs: [['', '首頁'], [null, '到期清單']], lastmod: TODAY });
}

// ---------- 關於 ----------
{
  const ctx = mk('about/');
  const stat = (() => {
    let page = 0, search = 0, low = 0, total = 0;
    const scan = (s) => { if (!s) return; total++; if (s.confidence === 'low') low++; if (s.method === 'search') search++; else page++; };
    for (const c of cards) for (const r of c.rewards) scan(r.source);
    for (const p of payments) for (const r of p.rewards || []) scan(r.source);
    for (const a of accounts) for (const t of a.tiers) scan(t.source);
    for (const m of merchants) for (const t of m.tips || []) scan(t.source);
    for (const it of invest) for (const f of it.facts || []) scan(f.source);
    return { page, search, low, total };
  })();
  // 來源監看的數字一律轉成數字再輸出；日期格式不對就當作沒有
  const watch = sourceState.length
    ? { sources: sourceState.length, hash: sourceState.filter((x) => x.watch === 'hash').length }
    : fresh ? { sources: num(fresh.counts?.sources), hash: num(fresh.counts?.watchedByFingerprint) } : null;
  const fetchAge = lastFetch ? daysBetween(lastFetch, TODAY) : null;
  const fetchedOn = sourceState.filter((x) => lastFetch && okDay(x) === lastFetch);
  const fetched = { ok: fetchedOn.length, hash: fetchedOn.filter((x) => x.watch === 'hash').length };
  const listDate = fresh && isDay(fresh.generatedAt) ? fresh.generatedAt : null;
  const body = `<h1>關於省錢羅盤：資料來源、方法與聲明</h1>
<h2 id="what">這個站是什麼</h2>
<p>省錢羅盤是民間獨立整理的資訊站，協助你在消費前${PROMOS ? '查店家活動、' : ''}比較各信用卡與支付工具的估算回饋，並整理存款與理財的制度性資訊。比較範圍只限本站收錄的 ${cards.length} 張卡與 ${payments.length} 種支付工具，不是市面上所有的卡。本站不是銀行、發卡機構、電子支付機構或政府機關，不代辦、不收件、不經手金流。</p>
${PROMOS ? `${statGrid}\n` : ''}<h2 id="method">資料怎麼來</h2>
<ul class="plain">
  <li><strong>以官方來源為依據：</strong>資料來自銀行、支付業者、商家與政府機關的官方頁面或文件。官方頁面當下無法直接讀取時，改依搜尋引擎顯示的官方頁面摘要整理，並逐筆標示。不轉載、不爬取其他比較網站或部落格的整理內容。</li>
  <li><strong>每筆都有三個欄位：</strong>官方來源連結、最後查核日（依搜尋摘要整理的資料標為「整理」日）、有效期間。官方沒寫期限的會標示「官方未載明期限」。</li>
  <li><strong>查核方式會標出來：</strong>「已對照官方頁面」表示查核時實際開啟官方頁面比對；「已讀官方頁面，部分條件待複核」表示讀過官方頁面，但還有條件沒有經過第二次核對；「依官方資訊的搜尋摘要整理」表示沒有直接讀到官方頁面本身；「待確認」的資料不會被列為首選。</li>
  <li><strong>過期自動標示：</strong>頁面會依你開啟當天的日期判斷，到期的資料標為「已過期」，不參與排行。</li>
  <li><strong>文字為自行改寫的摘要：</strong>不含全部條款，細節請點官方來源。</li>
  ${geo ? (geo.fixture
    ? '<li><strong>店點位置：</strong>這個版本用的是示範用的虛構店點，不是真實門市。地圖程式使用 Leaflet（BSD 二條款授權）。</li>'
    : `<li><strong>店點位置：</strong>實體門市的位置${geo.areasOsm ? '與「選地區」的鄉鎮市區地名' : ''}來自 OpenStreetMap（© ${ext(OSM_COPYRIGHT, 'OpenStreetMap 貢獻者')}），依${ext(ODBL_URL, '開放資料庫授權（ODbL）')}提供。本站依品牌篩選後的店點資料${geo.areasOsm ? '與地名表' : ''}同樣依 ODbL 提供，可以在 <a href="${esc(`${SITE_URL}/data/geo/index.json`)}">${esc(`${SITE_URL}/data/geo/index.json`)}</a>${geo.areasOsm ? '、同資料夾的 <code>areas.json</code>' : ''} 與同資料夾 <code>c/</code> 底下的格子檔取得${REPO_URL ? `，原始快照在 ${ext(`${REPO_URL}/tree/HEAD/data/geo`, 'repo 的 data/geo/')}` : ''}。少數標示「本站人工標註」的點是站方自己加的，不是 OpenStreetMap 資料。店點資料設計為每週重新整理一次，這一版的資料時間是 ${esc(fmtDate(geo.generatedAt))}。它不是完整的門市清單，位置也可能有誤。地圖程式使用 Leaflet（BSD 二條款授權）。</li>`) : ''}
</ul>
<p>目前收錄 ${stat.total} 筆資料，其中 ${stat.page} 筆為直接讀取官方頁面或文件、${stat.search} 筆為依搜尋摘要整理（沒有直接讀到官方頁面）、${stat.low} 筆標示為待確認。${DATA_DATE ? `各筆資料最近一次查核或整理的日期是 ${esc(fmtDate(DATA_DATE))}。` : ''}這一頁產生於 ${esc(fmtDate(TODAY))}。</p>
<h2 id="update">資料怎麼保持最新</h2>
<p>以下是本站設計的更新方式。這些步驟由原始碼專案的排程執行，排程沒有啟用或執行失敗時不會自動進行；實際的執行情形，請看這一節最後照實列出的日期，以及每頁頁尾的資料建置日。</p>
<ul class="plain">
  <li><strong>重新產生網站：</strong>本站設計為每天依當天日期重新產生一次，把已過期的優惠下架，並更新「到期清單」與各頁統計。不論有沒有重新產生，你開啟頁面時瀏覽器都會依當天日期再判斷一次到期狀態；頁面產生超過 ${STALE_DAYS} 天時，頁面上方會出現提醒。</li>
  <li><strong>比對官方頁面：</strong>程式設計為每天讀取可以自動比對的官方來源${watch ? `（目前 ${watch.sources} 個來源中的 ${watch.hash} 個）` : ''}，和上次讀到的內容比對。官方頁面有變動、本站還沒複查的資料，會標上「官方頁面有更新，待複查」。</li>
  <li><strong>無法自動比對的來源：</strong>其餘官方頁面需要執行程式才顯示內容，或會擋自動讀取，只能依查核日與到期日排入人工複查。自動比對也只能發現既有頁面的變動，發現不了銀行另開新頁面公告的新活動。</li>
  <li><strong>複查：</strong>有變動、14 天內到期、或查核超過 45 天的資料會列入待複查清單，由維護者或自動化工具重新對照官方頁面後才更新查核日；到期的優惠會一併查有沒有接續方案。複查不是每天進行，也不保證在優惠到期前完成，每筆資料最後一次查核的日期都標在該筆資料上。</li>${PROMOS ? promoAbout() : ''}
</ul>
<p>${lastFetch ? `最近一次成功讀取官方來源做比對：${esc(fmtDate(lastFetch))}（當天 ${fetched.ok} 個來源讀取成功，其中 ${fetched.hash} 個可以自動比對內容${fetchAge > 1 ? `；這一頁產生時已是 ${fetchAge} 天前` : ''}）。${lastTry > lastFetch ? `之後在 ${esc(fmtDate(lastTry))} 又試過一次，沒有任何來源讀取成功。` : ''}` : `目前還沒有成功讀取官方來源做比對的紀錄。${lastTry ? `最近一次嘗試是 ${esc(fmtDate(lastTry))}，沒有任何來源讀取成功。` : ''}`}${listDate ? `待複查清單最近一次整理於 ${esc(fmtDate(listDate))}：${num(fresh.counts?.changed)} 個來源的頁面有變動待複查、${num(fresh.counts?.expiring)} 筆資料在 14 天內到期。` : ''}</p>
<h2 id="rank">排行怎麼算</h2>
<ul class="plain">
  <li>只比較本站收錄的 ${cards.length} 張卡與 ${payments.length} 種支付工具；「估算最高」是指這個範圍之內，不代表市面上所有卡片。</li>
  <li>依你輸入的消費金額（預設 ${fmtMoney(REF_AMOUNT)}），用各筆回饋的回饋率與上限估算回饋金額，由高到低排列。</li>
  <li>達到上限後，超出的消費以該卡的基本回饋計算；未達最低消費門檻的不計。</li>
  <li>需要特定資格、任務或登錄才有的回饋會標示「需達成條件」「需登錄」；排行第一名有這類門檻時，另外標出不需資格或登錄的最高回饋。也可以勾選「不看需達成資格或任務的優惠」。</li>
  <li>估算沒有考慮你當月已經用掉多少上限、是否完成登錄或任務，實際回饋以帳單為準。</li>
  <li>限新戶的優惠預設不列入，可以自行勾選加入。申辦期限已過的，勾選後也不列入；期限內已經申辦的人，請到該卡片頁看條件與回饋到期日。</li>
  <li>本站沒有辦卡導流連結、推薦碼或廣告，排序不受任何合作關係影響。</li>
  ${geo ? '<li><strong>地圖上出現哪些通路：</strong>只取決於本站有沒有該通路的回饋資料，以及 OpenStreetMap 有沒有它的店點。沒有付費露出或贊助圖釘；所有通路的圖釘大小、顏色都一樣，清單只依距離排序。</li>' : ''}
</ul>
<h2 id="disclaimer">聲明</h2>
<ol class="plain">
  <li><strong>以官方為準：</strong>優惠內容、回饋上限、適用通路、登錄名額與活動期間，以發卡機構或商家的官方公告與契約為準。優惠可能提前結束、額滿或變更。</li>
  <li><strong>不保證即時與完整：</strong>本站盡力查核，但不保證資料即時、完整、無誤。${REPO_URL ? `發現錯誤請到 <a href="${esc(REPO_URL)}/issues" target="_blank" rel="noopener">GitHub 回報 ↗</a>。` : '本站內容與官方公告不同時，請以官方公告為準。'}</li>
  <li><strong>不是個別建議：</strong>內容是一般性資訊，不是個別的財務、投資、稅務或法律建議；本站不對任何有價證券、基金或保險商品做分析或推介。</li>
  <li><strong>利益揭露：</strong>本站目前未收受任何金融機構或商家的報酬，沒有推薦連結、推薦碼、贊助或廣告。日後若有，會在該內容上方清楚標示。</li>
  <li><strong>商標：</strong>各銀行、支付與商家的名稱及商標屬各權利人所有，本站僅作指示性說明，不表示有合作、授權或贊助關係。本站不使用卡面圖片與機構標誌。</li>
  <li><strong>風險提醒：</strong>信用卡循環利率與各項費用以各行公告為準。請量入為出，不要為了回饋而超額消費。高利活存多有金額上限、期間與任務條件。</li>
  <li><strong>外部連結：</strong>連到第三方網站後，適用該網站的條款與隱私政策。${geo && TILES ? `「附近」頁地圖的街道底圖來自 ${esc(TILES.name)}，是使用者開啟後才載入的外部內容。` : ''}</li>
  <li><strong>政府資料：</strong>引用政府機關資料時，依各機關的資料開放宣告與政府資料開放授權條款使用，並於該筆資料標示提供機關與出處。</li>
  <li><strong>等級與徽章：</strong>「我的羅盤」的等級與徽章只是使用紀錄，沒有價值、不能兌換，不是鼓勵申辦或消費，也不以未成年人為對象。信用卡須成年並經發卡機構審核才能申辦。</li>
</ol>
<h2 id="privacy">隱私</h2>
<p>本站是純靜態網站，沒有會員、留言，也沒有安裝流量分析或廣告追蹤程式，不蒐集個人資料。頁面上的查詢器與試算欄位只在你的瀏覽器裡計算，不會送出。你勾選的「我有這張卡」、查詢器的消費金額與篩選條件、深色模式設定只存在你自己的瀏覽器（localStorage），不會傳到任何伺服器，清除瀏覽器的網站資料就能刪除。網站代管商可能保留一般的連線紀錄。${SPA ? '這個單頁版放在第三方的代管環境：該環境重新載入頁面時，會暫時保留你在欄位裡輸入的內容以便還原，並適用該環境自己的條款與隱私政策。' : ''}</p>
<p>例外與限制如下。</p>
<p><strong>經營者與聯絡方式</strong>：本站由${esc(SITE_OPERATOR)}經營。${CONTACT
    ? `對這一頁的內容或你的資料有疑問，可以從這裡聯絡：<a href="${esc(CONTACT.url)}"${CONTACT.external ? ' target="_blank" rel="noopener"' : ''}>${esc(CONTACT.text)}${CONTACT.external ? ' ↗' : ''}</a>。`
    : '本站目前沒有設定聯絡管道。'}</p>
<p><strong>代管商與連線紀錄</strong>：${HOSTING_NAME ? `本站由 ${esc(HOSTING_NAME)} 代管。` : '本站放在第三方的靜態網站代管服務上。'}你連到本站時，代管商會依其政策保存一般的連線紀錄（IP 位址、時間、請求的檔名）${geo ? '；使用附近店點功能時，檔名會包含你查的方格編號' : ''}。站方不會用這些紀錄分析個別使用者的位置，也沒有啟用代管商的流量分析功能或把紀錄轉送到別處。保存多久依代管商的政策，站方無法代為刪除。</p>
${geo ? `<p><strong>位置與地圖</strong>：「附近」頁只有在你按下「用我的位置找附近」之後，才會向瀏覽器要求位置。本站的程式只在你的瀏覽器裡用座標計算距離與排序，不會把座標傳到任何伺服器，也不會寫進瀏覽器的儲存空間；重新整理或關掉頁面就不再保留。瀏覽器或裝置本身的定位服務如何運作，依其廠商的說明。你自己選的地區、範圍與要不要載入街道底圖，會記在瀏覽器裡方便下次帶入。估算用的金額與篩選：你同意「我的羅盤」記錄時，沿用你在查詢器填過的；其餘一律用預設的 ${fmtMoney(REF_AMOUNT)}、比較全部的卡。在「附近」頁更改的不會儲存。</p>
<p>你在「附近」頁按下任何一個找附近的按鈕、選了地區、點了地圖上的數字或按「搜尋這個區域」之後，瀏覽器會向本站主機下載那個位置所在方格與相鄰方格的店點檔（每格約 ${geo.cellKm} 公里見方）。代管商因此可能從連線紀錄看出你查的是哪一個方格，但看不出你在方格裡的哪裡。</p>
${TILES ? `<p>街道底圖（圖磚）由 ${esc(TILES.provider)} 提供，只有在上述動作之後才可能載入：還沒選過要不要載入底圖時，這次瀏覽用過定位找附近的話會先問你；你勾選過「載入街道底圖」之後（不論當時有沒有用定位），用定位找附近也會直接載入，範圍以你的位置為中心。沒用過定位時（選地區、示範、點地圖上的數字或搜尋這個區域）會直接載入。載入時，對方會收到你的 IP 位址、瀏覽器資訊、你是從本站連過去的，以及你正在看的地圖範圍（定位時是以你的位置為中心的範圍，可以推知你大約在哪裡），並適用${ext(TILES.privacyUrl, '對方的隱私政策 ↗')}。不想連到外部伺服器，取消勾選「載入街道底圖」即可。每間門市旁的「在 OpenStreetMap 查看或回報」連結也會連到 OpenStreetMap 網站。</p>` : ''}` : ''}
<p><strong>進度與徽章</strong>：「我的羅盤」的等級、徽章與任務<strong>要你按「好，開始記錄」之後才會儲存</strong>，而且只存在你的瀏覽器裡，不會上傳。會記下次數與有查詢的天數、查過哪些通路類別、開始記錄與取得徽章、完成任務的日期、有沒有整理過自己的卡${geo ? '、看過有上限的條件、用過附近清單' : '與看過有上限的條件'}的註記，以及當天查過的通路、看過條件的卡與比較過的通路（只用來避免重複計算；隔天以後再開啟本站時才會清掉，在那之前會留在瀏覽器裡）；不記金額，也不記位置。可以在「我的羅盤」暫停、關閉並清除，或看到實際存了什麼。使用共用電腦時，建議用完後清除。</p>
<p>另外有兩個只留在這個分頁、關掉分頁就消失的註記（sessionStorage），都不含查詢內容：通知區問過你要不要記錄、而你沒有回答時，記下「這個分頁問過了」，免得每換一頁就再問一次（這一個在你回答之前就會留下）；你按過「清除所有資料」之後，記下「這次瀏覽不記錄、不詢問」。兩者在「我的羅盤」的「看看存了什麼」都看得到。</p>
${REPO_URL ? `<h2 id="source">原始碼與資料</h2>
<p>網站程式與資料檔公開在 <a href="${esc(REPO_URL)}" target="_blank" rel="noopener">GitHub ↗</a>，資料的每次修改都有版本紀錄。</p>` : ''}`;
  page('about/', { title: '關於、資料來源與聲明', description: '省錢羅盤的資料來源、查核方法、排行計算方式與比較範圍、免責聲明與隱私說明。', body, crumbs: [['', '首頁'], [null, '關於']] });
}

// ---------- 我的羅盤（內容全部由 game-ui.js 在瀏覽器端畫；這裡只有頁殼） ----------
page('me/', {
  title: '我的羅盤',
  description: '省錢羅盤的個人頁：你勾選的卡、查詢進度與徽章，全部只存在自己的瀏覽器裡，可以隨時關閉或清除。',
  noindex: true,
  crumbs: [['', '首頁'], [null, '我的羅盤']],
  body: `<h1>我的羅盤</h1>
<p class="lead">這一頁的內容都只存在這台裝置的這個瀏覽器。本站沒有帳號，也收不到這些資料。清除瀏覽資料、換裝置或使用無痕模式，紀錄就不會保留；部分瀏覽器（例如 iPhone 的 Safari）對久未造訪的網站也可能自動清除。</p>
<p class="muted" id="me-rule">等級與徽章只是你自己的使用紀錄：沒有價值、不能兌換、不會抽獎，也和任何回饋點數無關。</p>
<p class="hint no-js-only">這一頁需要 JavaScript 才能顯示。本站不需要帳號，你勾選的卡與進度只存在自己的瀏覽器裡。</p>
<div id="me-app" class="js-only"><p class="hint">載入中…</p></div>`,
});

// ---------- 404 ----------
page('404.html', { title: '找不到這個頁面', description: '找不到這個頁面，網址可能已經變更，請回省錢羅盤首頁重新查詢。', noindex: true, body: `<h1>找不到這個頁面</h1><p>網址可能已經變更。</p><p><a href="${BASE_PATH}">回首頁</a>　<a href="${BASE_PATH}channels/">看全部通路</a></p>` });

// ---------- 輸出 ----------
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'assets'), { recursive: true });
mkdirSync(join(dist, 'data'), { recursive: true });
cpSync(join(root, 'src/assets'), join(dist, 'assets'), { recursive: true });
if (!SPA) {
  // 模組之間的 import 也帶上同一個版本，才不會出現新 app.js 配到快取裡的舊 engine.js
  for (const f of readdirSync(join(dist, 'assets')).filter((x) => x.endsWith('.js'))) {
    const file = join(dist, 'assets', f);
    // 靜態匯入（from './x.js'）與動態匯入（import('./x.js')）都要補；動態匯入一定要寫成字面字串這裡才認得
    writeFileSync(file, readFileSync(file, 'utf8')
      .replace(/(from\s+['"]\.\/[\w.-]+\.js)(['"])/g, `$1?v=${ASSET_VER}$2`)
      .replace(/(\bimport\(\s*['"]\.\/[\w.-]+\.js)(['"]\s*\))/g, `$1?v=${ASSET_VER}$2`));
  }
}
if (SPA) {
  writeFileSync(join(dist, 'index.html'), pages.find((p) => p.path === '').html);
  mkdirSync(join(dist, 'data/pages'), { recursive: true });
  const bySection = new Map();
  for (const p of pages) {
    if (p.path.endsWith('.html')) continue;
    const section = p.path === '' ? 'home' : p.path.split('/')[0];
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section).push(JSON.stringify({ path: p.path, title: p.title, main: p.main }));
  }
  for (const [section, list] of bySection) writeFileSync(join(dist, 'data/pages', `${section}.json`), `[\n${list.join(',\n')}\n]\n`);
} else {
  for (const p of pages) {
    const file = p.path.endsWith('.html') ? join(dist, p.path) : join(dist, p.path, 'index.html');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, p.html);
  }
}
// 瀏覽器端只需要試算與顯示會用到的欄位：整理過程的備註（source.note、quote、type）與內部 id 不送出去；空值也省略
const KEEP = ['title', 'channels', 'excludeChannels', 'rate', 'baseRate', 'cap', 'minSpend', 'requirements', 'needRegistration', 'paymentNote', 'exclusions', 'audience', 'validFrom', 'validUntil', 'applyUntil'];
const KEEP_SOURCE = ['url', 'title', 'method', 'verifiedAt', 'confidence', 'changedSince'];
const pickKeys = (o, keys) => {
  const out = {};
  for (const k of keys) { const v = o[k]; if (v == null || v === false || (Array.isArray(v) && !v.length)) continue; out[k] = v; }
  return out;
};
const slimReward = (r) => ({ ...pickKeys(r, KEEP), channels: r.channels || [], ...(r.source ? { source: pickKeys(r.source, KEEP_SOURCE) } : {}) });
const siteData = {
  builtAt: TODAY,
  channels: { ...channelsDoc, channels: channelsDoc.channels.map((c) => (c.paySource ? { ...c, paySource: pickKeys(c.paySource, ['url']) } : c)) },
  // 查詢器不列「整個類別」的類別（沒有整類適用的回饋）；noPage 是其中沒有類別頁的
  emptyCats, noPage: [...noPage],
  cards: cards.map((c) => ({ id: c.id, issuer: c.issuer, name: c.name, rewards: c.rewards.map(slimReward),
    // 合併時剔除的過期回饋（只留 lapsedRewards 判斷有沒有接續要用的欄位）：換期提醒的張數要用
    ...(c.expired?.length ? { expired: c.expired.map((r) => ({ ...pickKeys(r, ['channels', 'excludeChannels', 'validUntil', 'audience']), ...(r.source?.confidence === 'low' ? { source: { confidence: 'low' } } : {}) })) } : {}) })),
  payments: payments.map((p) => ({ id: p.id, name: p.name, rewards: (p.rewards || []).map(slimReward) })),
  accounts: accounts.map((a) => ({ id: a.id, tiers: a.tiers.map((t) => ({ rate: t.rate, from: t.from, upTo: t.upTo, audience: t.audience, validFrom: t.validFrom, validUntil: t.validUntil, durationMonths: t.durationMonths || null, ...(t.group ? { group: t.group } : {}), ...(t.source?.confidence === 'low' ? { source: { confidence: 'low' } } : {}) })), ...(a.expired?.length ? { expired: a.expired.map((x) => ({ validUntil: x.validUntil })) } : {}) })),
};
writeFileSync(join(dist, 'data/site-data.json'), JSON.stringify(siteData));
// 店家活動另外一個檔（不併進 site-data.json）：只有附近清單會讀
if (PROMOS) writeFileSync(join(dist, 'data/promos.json'), JSON.stringify(promoPublicDoc()));
if (geo) {
  // 店點：索引、各格、地名表（公開的衍生資料，授權資訊寫在索引裡）；地圖程式原封不動複製，連同它的授權條款
  mkdirSync(join(dist, 'data/geo/c'), { recursive: true });
  writeFileSync(join(dist, 'data/geo/index.json'), geo.indexText);
  for (const [key, text] of geo.cells) writeFileSync(join(dist, 'data/geo/c', `${key}.json`), text);
  writeFileSync(join(dist, 'data/geo/areas.json'), geo.areasText);
  for (const f of LEAFLET_FILES) {
    const to = join(dist, 'assets/vendor/leaflet', f);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(LEAFLET_DIR, f), to);
  }
}
if (!SPA) {
  // lastmod 用各頁資料最後查核、生效或到期的日期（見 changedOf）；沒有對應資料的頁面（攻略、關於）不寫，避免每天重建就全站換日期
  const urls = pages.filter((p) => !p.noindex).map((p) => `<url><loc>${esc(`${SITE_URL}/${p.path}`)}</loc>${p.lastmod ? `<lastmod>${p.lastmod}</lastmod>` : ''}</url>`).join('\n');
  writeFileSync(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
  writeFileSync(join(dist, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
}
console.log(`built ${pages.length} pages → ${dist}（cards ${cards.length}, accounts ${accounts.length}, payments ${payments.length}, merchants ${merchants.length}, invest ${invest.length}; date ${TODAY}; links ${SPA ? 'spa' : EXPLICIT ? 'explicit' : 'clean'}; site ${SITE_URL}〔${siteUrl.from}〕；${geo
  ? `店點 ${geo.total} 筆、${geo.cellCount} 格（每格 ${geo.cellKm} 公里）${geo.fixture ? '、示範資料' : ''}、版本 ${geo.ver}`
  : `沒有輸出地圖：${geoWhy}`}）`);
