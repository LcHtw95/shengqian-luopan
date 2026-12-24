#!/usr/bin/env node
// 店點管線：向 Overpass 取得台灣連鎖通路的店點（OpenStreetMap），比對、清理、把關後寫成
// data/geo/places.json、meta.json，以及鄉鎮市區地名表 areas.json。
// 每週由 .github/workflows/geo.yml 執行；設計前提是「這一輪失敗就沿用上一輪」，所以任何一步有疑問都寧可不寫檔。
//
// 用法：
//   node scripts/fetch-places.mjs [--out=data/geo] [--from-dir=<資料夾>] [--save-raw=<資料夾>] [--dry-run]
//                                 [--accept-drop=<通路 id,…|all>] [--accept-new=<通路 id,…|all>]
//                                 [--min-pending-days=6] [--budget-min=20] [--report=geo-report.md] [--names=geo-names.txt] [--config-dir=data/geo] [--no-areas]
//   --from-dir     不連網路，改讀資料夾裡的 A.json 到 F.json（Overpass 的回應原樣；缺檔視為那一批失敗）與 G.json（地名，有才用）。
//                  開發與測試都用這個模式；也是備援路徑（在別的機器取得各批 JSON 後在本機產生快照）。
//   --save-raw     把每一批成功的原始回應存成 A.json…（工作流程會上傳成 artifact），之後可以用 --from-dir 重播來校正對照表。
//   --dry-run      不寫 places.json、meta.json、areas.json，只出報告。
//   --accept-drop  這一次放行「筆數掉太多」的通路。    兩個放行參數的格式都是 ^(all|[a-z0-9-]+(,[a-z0-9-]+)*)$
//   --accept-new   這一次放行「筆數增加太多」與新元素隔離的通路（待觀察的直接採用）。
//   --min-pending-days  待觀察的新元素、新名稱至少要放幾天才轉正（預設 6；排程一週一次，所以正常是下一輪轉正）。
//                  同一天重跑（改了設定檔推上去、手動再跑一次）不會讓待觀察的項目提早轉正。
//   --budget-min   整支腳本連網路的總時限（分鐘，預設 20）。用完時還沒完成的批次一律當作失敗，照常產生報告並正常結束。
//   --report       把 Markdown 報告寫到這個檔案（不給就只印在標準輸出）。
//   --names        把這一輪新增、轉正、改名的門市名（以及第一次收進來的通路的全量門市名）寫成純文字檔。
//   --config-dir   brands.json、overrides.json、areas.seed.json 的位置（預設 repo 的 data/geo；測試用）。
//   --no-areas     不做地名檢核、不查地名批（G）、不產生 areas.json（地名批一直失敗時的開關）。
//   --diagnose     規格的診斷查詢（可砍項 C2）沒有實作；給了只會印一行提醒。
// 環境變數：
//   OVERPASS_URLS      端點清單，逗號分隔，依序嘗試（預設只有 https://overpass-api.de/api/interpreter）
//   OVERPASS_CONTACT   接在 User-Agent 後面的聯絡方式（網址或電子郵件）；沒有就用 SITE_URL 加 about/；都沒有就不接
//   GEO_DRY_RUN、GEO_ACCEPT_DROP、GEO_ACCEPT_NEW   同 --dry-run、--accept-drop、--accept-new
//                      （給工作流程從輸入欄位傳入，由這支腳本自己檢查格式，不直接內插到指令列）
//   GEO_NO_AREAS       設成 1 或 true 等同 --no-areas
//   BUILD_DATE         把「今天」固定成某一天（YYYY-MM-DD，測試用）
// 結束碼：0 表示已寫檔或資料沒有變動；2 表示整次放棄（舊檔原封不動）；其他表示程式或設定錯誤。
// 在 GitHub Actions 裡另外寫 needs_attention、changed、aborted 到 $GITHUB_OUTPUT。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_SITE_URL } from './site-url.mjs';
import {
  BATCH_IDS, COUNTIES, checkAreas, checkBrands, gate, namesText, osmRef, report, scrubBranches, serialize, serializeAreas, serializeMeta,
  splitAreaBlocks, toAreas, toPlaces, validateAreas, validateMeta, validateOverrides, validOsmBase, validatePlaces,
} from './geo-match.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- Overpass 查詢 ----

export const DEFAULT_URLS = ['https://overpass-api.de/api/interpreter'];
/**
 * 查詢宣告的資源（伺服器端逾時秒數、記憶體上限位元組）。宣告得越大越容易被拒，也占用公共資源，所以先用小的；
 * 回應帶 remark（逾時或記憶體不足）或不是 JSON 時，下一次重試調高一級，最多調一次。用戶端逾時是宣告的秒數加 30 秒。
 */
export const QUERY_LEVELS = [{ timeout: 90, maxsize: 134217728 }, { timeout: 180, maxsize: 268435456 }];
/** 台灣的區域。用 ISO 代碼找，不寫死區域 id，也不用經緯度框（那會把廈門、福州沿海的同品牌門市抓進來）。 */
export const AREA = 'area["ISO3166-1"="TW"][admin_level=2]->.tw;';

// 跨類型的補充條件用的名稱樣式（Overpass 的正規表示式，不分大小寫）。只用 |、?、空白與一般文字，不放引號與反斜線。
const RE_B = '家樂福|萬家福|樂家康|美廉社|Carrefour|Prosperity|Simple ?Mart';
const RE_C_PHARMACY = '屈臣氏|Watsons|康是美|COSMED';
const RE_C_POYA = '寶雅|POYA';
const RE_F = '麥當勞|McDonald|星巴克|Starbucks|路易莎|Louisa|肯德基|KFC|摩斯|MOS ?Burger';

/**
 * 六批查詢。每一批要涵蓋 brands.json 裡同一批通路的全部 types：
 *   tag：[標記, 值的正規表示式]，整個類型全抓；
 *   any：只抓 name 或 brand 符合樣式、或 brand:wikidata 在對照表裡的（用在量大、只有少數屬於這一批的類型）。
 * 改 brands.json 的 types 時，這裡與 geo-match.mjs 的 typesOfBatch() 要跟著改（tests/geo-match.test.mjs 會檢查三邊一致）。
 */
export const BATCHES = [
  { id: 'A', label: '超商', parts: [{ tag: ['shop', '^convenience$'] }] },
  { id: 'B', label: '超市量販', parts: [
    // 全聯、家樂福、愛買、好市多有標成 shop=mall 或 department_store 的，所以這兩種也整個抓（全台約 370 筆）
    { tag: ['shop', '^(supermarket|wholesale|mall|department_store)$'] },
    // 家樂福超市、美廉社有標成超商或雜貨店的：只抓名稱或品牌符合的
    { tag: ['shop', '^(convenience|variety_store)$'], any: RE_B },
  ] },
  { id: 'C', label: '藥妝', parts: [
    { tag: ['shop', '^(chemist|cosmetics|variety_store)$'] },
    { tag: ['amenity', '^pharmacy$'], any: RE_C_PHARMACY },
    // 寶雅有標成超市、商場、百貨的
    { tag: ['shop', '^(supermarket|mall|department_store)$'], any: RE_C_POYA },
  ] },
  { id: 'D', label: '百貨', parts: [{ tag: ['shop', '^(department_store|mall)$'] }] },
  { id: 'E', label: '加油', parts: [{ tag: ['amenity', '^fuel$'] }] },
  { id: 'F', label: '速食咖啡', parts: [{ tag: ['amenity', '^(fast_food|cafe|restaurant)$'], any: RE_F }] },
];
/** 地名批（規格的可砍項 C1）：不影響店點；失敗就沿用上一份地名表或種子。 */
export const AREA_BATCH = { id: 'G', label: '地名' };

const WIKIDATA_RE = /^Q[1-9]\d*$/;
const header = (level) => { const q = QUERY_LEVELS[Math.min(level, QUERY_LEVELS.length - 1)]; return `[out:json][timeout:${q.timeout}][maxsize:${q.maxsize}];`; };

/** 把一批的條件展開成 Overpass 的敘述（每個元素是一行 nwr[...]…(area.tw);）。 */
export function batchStatements(batch, brands) {
  const wd = [...new Set(brands.filter((b) => b.batch === batch.id).flatMap((b) => b.wikidata || []))].filter((w) => WIKIDATA_RE.test(w));
  const out = [];
  for (const p of batch.parts) {
    const head = `nwr["${p.tag[0]}"~"${p.tag[1]}"]`;
    if (!p.any) { out.push(`${head}(area.tw);`); continue; }
    out.push(`${head}["name"~"${p.any}",i](area.tw);`);
    out.push(`${head}["brand"~"${p.any}",i](area.tw);`);
    if (wd.length) out.push(`${head}["brand:wikidata"~"^(${wd.join('|')})$"](area.tw);`);
  }
  return out;
}

/** 一批的完整查詢文字。level 是宣告資源的級別（QUERY_LEVELS 的位置）。 */
export function buildQuery(batch, brands, level = 0) {
  return `${header(level)}\n${AREA}\n(\n${batchStatements(batch, brands).map((s) => `  ${s}`).join('\n')}\n);\nout tags center qt;`;
}

/**
 * 地名批的查詢：22 個縣市各一段，每段後面的 out count 當成縣市之間的分隔（回應裡是 type 為 count 的元素）。
 * 節點用 out body 才帶座標。這個寫法沒有在真實的 Overpass 上驗過：回應對不回 22 個縣市時整批不採用。
 */
export function buildAreaQuery(level = 0) {
  return `${header(level)}\n${COUNTIES.map(([iso]) => `area["ISO3166-2"="${iso}"]->.a; node["place"~"^(city|town|suburb)$"](area.a); out body qt; out count;`).join('\n')}`;
}

/** 元素是否會被這一批查詢選到（離線把整份資料切成六批時用；和 batchStatements 的條件一致）。 */
export function batchSelects(batch, brands, el) {
  const tags = (el && el.tags) || {};
  const wd = new Set(brands.filter((b) => b.batch === batch.id).flatMap((b) => b.wikidata || []));
  return batch.parts.some((p) => {
    if (typeof tags[p.tag[0]] !== 'string' || !new RegExp(p.tag[1]).test(tags[p.tag[0]])) return false;
    if (!p.any) return true;
    const re = new RegExp(p.any, 'i');
    return (typeof tags.name === 'string' && re.test(tags.name)) || (typeof tags.brand === 'string' && re.test(tags.brand)) || wd.has(tags['brand:wikidata']);
  });
}

// ---- 連線 ----

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
const host = (u) => { try { return new URL(u).host; } catch { return String(u || ''); } };

/** User-Agent。contact 只接受看起來像網址或電子郵件、沒有控制字元的短字串。 */
export function userAgent(contact) {
  const c = typeof contact === 'string' ? contact.trim() : '';
  const ok = c.length <= 200 && (/^https:\/\/[\w.~:/?#@!$&'*+,;=%-]+$/.test(c) || /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(c));
  return `shengqian-luopan-geo/1.0${ok ? ` (+${c})` : ''}`;
}

/**
 * User-Agent 要帶的聯絡資訊：OVERPASS_CONTACT；沒有就用 SITE_URL 加 about/（正式站的關於頁，上面有聯絡方式）；
 * 兩個都沒有設定時退回建置用的同一個預設正式網址（scripts/site-url.mjs 的 DEFAULT_SITE_URL）加 about/，不送出沒有聯絡資訊的請求。
 * 不預設帶 repo 網址（repo 可能是私有的，對 Overpass 的管理者沒有用）。SITE_URL 有設定但不是 https 時不採用，同樣退回預設。
 */
export function contactOf(env) {
  const c = typeof env.OVERPASS_CONTACT === 'string' ? env.OVERPASS_CONTACT.trim() : '';
  if (c) return c;
  const site = typeof env.SITE_URL === 'string' ? env.SITE_URL.trim() : '';
  return `${(/^https:\/\//.test(site) ? site : DEFAULT_SITE_URL).replace(/\/+$/, '')}/about/`;
}
/** 聯絡資訊是不是退回預設值（兩個變數都沒有可用的值）：報告開頭會提醒站主設定。 */
export function contactIsDefault(env) {
  const c = typeof env.OVERPASS_CONTACT === 'string' ? env.OVERPASS_CONTACT.trim() : '';
  const site = typeof env.SITE_URL === 'string' ? env.SITE_URL.trim() : '';
  return !c && !/^https:\/\//.test(site);
}

/** 端點清單：https 才收（本機測試用的 http://127.0.0.1 與 localhost 例外），去重，最多 5 個。 */
export function parseUrls(value) {
  const out = [];
  for (const s of String(value || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    let u;
    try { u = new URL(s); } catch { throw new Error(`OVERPASS_URLS 裡有不是網址的值：${s.slice(0, 80)}`); }
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local)) || u.username || u.password) throw new Error(`OVERPASS_URLS 只接受 https 網址：${s.slice(0, 80)}`);
    if (!out.includes(u.href)) out.push(u.href);
  }
  return out.slice(0, 5);
}

function retryAfterSeconds(value, nowMs) {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : Math.max(0, Math.round((t - nowMs) / 1000));
}

/** 端點的名額查詢網址：.../api/interpreter → .../api/status；其他形式就用同一台主機的 /api/status。 */
export function statusUrl(url) {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  u.pathname = /\/interpreter\/?$/.test(u.pathname) ? u.pathname.replace(/\/interpreter\/?$/, '/status') : '/api/status';
  return u.href;
}

/**
 * 讀懂 /api/status 的文字。回傳：
 *   { kind: 'available' }           有「N slots available now」（N 至少 1）
 *   { kind: 'wait', seconds }       沒有可用名額，只有「Slot available after: …, in N seconds」（取最小的 N）
 *   { kind: 'unknown' }             讀不懂（呼叫端直接送出查詢）
 */
export function parseStatus(text) {
  const s = String(text || '');
  const m = /(\d+)\s+slots?\s+available\s+now/i.exec(s);
  if (m && Number(m[1]) >= 1) return { kind: 'available' };
  const waits = [...s.matchAll(/Slot available after:[^\n]*?\bin\s+(-?\d+)\s+seconds/gi)].map((x) => Math.max(0, Number(x[1])));
  if (waits.length) return { kind: 'wait', seconds: Math.min(...waits) };
  return { kind: 'unknown' };
}

/** 查一次名額。不丟例外；連不上、逾時、不是 200 都回 { kind: 'unknown' }。 */
export async function checkStatus(url, { ua = userAgent(), fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  try {
    const res = await fetchImpl(statusUrl(url), { method: 'GET', headers: { accept: 'text/plain', 'user-agent': ua }, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    return res.status === 200 ? parseStatus(text.slice(0, 4000)) : { kind: 'unknown' };
  } catch { return { kind: 'unknown' }; }
}

/**
 * 送一次查詢。不丟例外，回傳結果物件：
 *   { kind: 'ok', status, ms, bytes, elements, osmBase, text }   text 是回應原文（--save-raw 用）
 *   { kind: 'http', status, retryAfter, ms, detail }        非 200
 *   { kind: 'remark', status, ms, bytes, detail }           200 但回應帶 remark（Overpass 逾時或記憶體不足就是這樣回）
 *   { kind: 'not-json', status, ms, bytes, detail }         200 但不是 JSON、或沒有 elements 陣列
 *   { kind: 'timeout', ms } | { kind: 'network', ms, detail }
 */
export async function requestOverpass(url, query, { timeoutMs = (QUERY_LEVELS[0].timeout + 30) * 1000, ua = userAgent(), fetchImpl = fetch, now = Date.now } = {}) {
  const t0 = now();
  const clip = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 200);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': ua },
      body: `data=${encodeURIComponent(query)}`,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    const ms = now() - t0;
    const bytes = Buffer.byteLength(text);
    if (res.status !== 200) return { kind: 'http', status: res.status, retryAfter: retryAfterSeconds(res.headers.get('retry-after'), now()), ms, bytes, detail: clip(text.replace(/<[^>]*>/g, ' ')) };
    let json;
    try { json = JSON.parse(text); } catch { return { kind: 'not-json', status: 200, ms, bytes, detail: clip(text.replace(/<[^>]*>/g, ' ')) }; }
    if (json && typeof json === 'object' && json.remark !== undefined) return { kind: 'remark', status: 200, ms, bytes, detail: clip(json.remark) };
    if (!json || typeof json !== 'object' || !Array.isArray(json.elements)) return { kind: 'not-json', status: 200, ms, bytes, detail: '回應沒有 elements 陣列' };
    const base = json.osm3s && validOsmBase(json.osm3s.timestamp_osm_base) ? json.osm3s.timestamp_osm_base : null; // 格式不對就當成沒有（這個字串會寫進快照與報告）
    return { kind: 'ok', status: 200, ms, bytes, elements: json.elements, osmBase: base, fixture: json.fixture === true, text };
  } catch (e) {
    const ms = now() - t0;
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return { kind: 'timeout', ms };
    const cause = e && e.cause ? ` (${e.cause.code || e.cause.message || e.cause})` : '';
    return { kind: 'network', ms, detail: clip(`${(e && e.message) || e}${cause}`) };
  }
}

const describe = (r) => {
  if (r.kind === 'ok') return `HTTP 200，${r.elements.length} 個元素，${r.bytes} 位元組，資料時間 ${r.osmBase || '（沒有）'}`;
  if (r.kind === 'http') return `HTTP ${r.status}${r.retryAfter != null ? `，Retry-After ${r.retryAfter} 秒` : ''}${r.detail ? `：${r.detail}` : ''}`;
  if (r.kind === 'remark') return `HTTP 200 但帶 remark：${r.detail}`;
  if (r.kind === 'not-json') return `HTTP 200 但內容不是預期的 JSON：${r.detail}`;
  if (r.kind === 'timeout') return '用戶端逾時';
  return `連線錯誤：${r.detail}`;
};

/**
 * 取得一批資料，含名額檢查、重試與端點輪替。不丟例外。
 * query：查詢文字，或 (level) => 查詢文字（level 是宣告資源的級別；給函式才會在 remark 之後調高宣告）。
 * 規則：
 *   - 送出前先查端點的 /api/status：有名額就送；只有「幾秒後才有名額」就等那個秒數加 2 秒（上限 300 秒）再查，最多查 3 次；讀不懂就直接送。
 *   - 每批最多 maxAttempts 次（預設 3）。每次失敗後換下一個端點（只有一個端點就重試同一個）。
 *   - 429：先查 /api/status 依它回報的秒數等待；沒有可用資訊就依 Retry-After；再沒有就等 60 秒 × 次數。上限 300 秒。
 *   - 503、504、逾時、連線錯誤、帶 remark、不是 JSON：等 60 秒 × 次數。帶 remark 或不是 JSON 時，下一次把宣告調高一級（最多調一次）。
 *   - 下一個端點在這一批還沒試過時只等 switchPauseMs（預設 5 秒）：換一台不必等原本那台的冷卻時間。
 *   - 400：查詢寫錯，直接失敗，不重試。
 *   - 資料時間比現在舊 staleDays 天（預設 3）以上：視為鏡像落後，換下一個端點；都落後就用最新的那一份並標記 stale。
 *   - 任何等待都先看 deadline（毫秒時間戳）夠不夠；不夠就不等、不再嘗試，並回報 budgetHit（呼叫端把剩下的批次也記為失敗）。
 * 回傳 { ok, elements, osmBase, text, stale, endpoint, index, level, attempts: [{ n, url, kind, status, ms, note }], error, budgetHit }。
 */
export async function fetchBatch(batch, query, opts = {}) {
  const {
    urls = DEFAULT_URLS, start = 0, maxAttempts = 3, staleDays = 3, switchPauseMs = 5000, baseWaitMs = 60000, maxWaitMs = 300000,
    deadline = Infinity, sleep = sleepMs, now = Date.now, log = console.log, fetchImpl = fetch, ua = userAgent(), statusCheck = true, statusTimeoutMs = 15000,
  } = opts;
  const queryOf = typeof query === 'function' ? query : () => query;
  const canEscalate = typeof query === 'function';
  const attempts = [];
  const tried = new Set();
  let idx = start % urls.length;
  let level = 0;
  let fallback = null;
  let error = '';
  let budgetHit = false;
  const outOfTime = (waitMs) => now() + waitMs >= deadline - 5000;
  const status = (url) => checkStatus(url, { ua, fetchImpl, timeoutMs: Math.max(1000, Math.min(statusTimeoutMs, deadline - now())) });

  // 送出前的名額檢查
  if (statusCheck && deadline - now() >= 5000) {
    for (let i = 0; i < 3; i++) {
      const st = await status(urls[idx]);
      if (st.kind !== 'wait') { if (st.kind === 'available') log(`  [${batch.id}] ${host(urls[idx])} 有可用名額`); break; }
      const wait = Math.min((st.seconds + 2) * 1000, maxWaitMs);
      if (outOfTime(wait)) { budgetHit = true; error = `沒有可用名額，剩下的時間預算不夠再等 ${secs(wait)}`; log(`  [${batch.id}] ${error}`); break; }
      log(`  [${batch.id}] ${host(urls[idx])} 目前沒有可用名額，等 ${secs(wait)} 再查`);
      await sleep(wait);
    }
  }

  for (let n = 1; n <= maxAttempts && !budgetHit; n++) {
    const left = deadline - now();
    if (left < 5000) { budgetHit = true; error = '超過整次連線的時間預算'; log(`  [${batch.id}] 第 ${n} 次：${error}，不再嘗試`); break; }
    const url = urls[idx];
    tried.add(idx);
    const timeoutMs = opts.timeoutMs ?? (QUERY_LEVELS[level].timeout + 30) * 1000;
    log(`  [${batch.id}] 第 ${n} 次 → ${url}（宣告 timeout:${QUERY_LEVELS[level].timeout}）`);
    const r = await requestOverpass(url, queryOf(level), { timeoutMs: Math.min(timeoutMs, left), ua, fetchImpl, now });
    const note = describe(r);
    log(`  [${batch.id}] 第 ${n} 次 ← ${note}（${secs(r.ms)}）`);
    attempts.push({ n, url, kind: r.kind, status: r.status ?? null, ms: r.ms, note });
    const next = (idx + 1) % urls.length;
    if (r.kind === 'ok') {
      const ageDays = r.osmBase ? (now() - Date.parse(r.osmBase)) / 86400000 : 0;
      if (!(ageDays > staleDays)) return { ok: true, elements: r.elements, osmBase: r.osmBase, fixture: r.fixture, text: r.text, stale: false, endpoint: url, index: idx, level, attempts, error: '', budgetHit: false };
      log(`  [${batch.id}] 這個端點的資料時間比現在舊 ${ageDays.toFixed(1)} 天（超過 ${staleDays} 天），視為鏡像落後`);
      attempts[attempts.length - 1].note += `；資料落後 ${ageDays.toFixed(1)} 天`;
      if (!fallback || Date.parse(r.osmBase) > Date.parse(fallback.osmBase)) fallback = { elements: r.elements, osmBase: r.osmBase, fixture: r.fixture, text: r.text, endpoint: url, index: idx };
      if (tried.has(next)) break; // 每個端點都試過了：不重抓落後的資料
      idx = next;
      if (n < maxAttempts) {
        if (outOfTime(switchPauseMs)) { budgetHit = true; break; }
        await sleep(switchPauseMs);
      }
      continue;
    }
    error = note;
    if (r.kind === 'http' && r.status === 400) { log(`  [${batch.id}] HTTP 400 表示查詢寫錯，這一批不重試`); break; }
    if (n === maxAttempts) break;
    if ((r.kind === 'remark' || r.kind === 'not-json') && canEscalate && level < QUERY_LEVELS.length - 1) {
      level++;
      log(`  [${batch.id}] 下一次把宣告調高到 timeout:${QUERY_LEVELS[level].timeout}、maxsize:${QUERY_LEVELS[level].maxsize}`);
    }
    let wait = Math.min(baseWaitMs * n, maxWaitMs);
    if (r.kind === 'http' && r.status === 429) {
      const st = statusCheck ? await status(url) : { kind: 'unknown' };
      if (st.kind === 'wait') wait = Math.min((st.seconds + 2) * 1000, maxWaitMs);
      else if (r.retryAfter != null) wait = Math.min(r.retryAfter * 1000, maxWaitMs);
    }
    if (!tried.has(next)) wait = Math.min(wait, switchPauseMs);
    idx = next;
    if (outOfTime(wait)) { budgetHit = true; error = `${note}；剩下的時間預算不夠再等 ${secs(wait)}`; log(`  [${batch.id}] 剩下的時間預算不夠再等 ${secs(wait)}，不再嘗試`); break; }
    log(`  [${batch.id}] 等 ${secs(wait)} 後${urls.length > 1 ? `改用 ${urls[idx]}` : '重試'}`);
    await sleep(wait);
  }
  if (fallback) {
    log(`  [${batch.id}] 沒有端點提供夠新的資料，採用 ${fallback.endpoint} 的那一份（資料時間 ${fallback.osmBase}）`);
    return { ok: true, elements: fallback.elements, osmBase: fallback.osmBase, fixture: fallback.fixture, text: fallback.text, stale: true, endpoint: fallback.endpoint, index: fallback.index, level, attempts, error: '', budgetHit };
  }
  return { ok: false, elements: [], osmBase: null, stale: false, endpoint: null, index: idx, level, attempts, error: error || '沒有成功的回應', budgetHit };
}

/**
 * 連線取得全部批次。一律循序，兩批之間等 batchPauseMs（預設 15 秒）。opts.areas 為真時最後多跑地名批（G）。
 * 時間預算（budgetMs，或直接給 deadline）用完之後，還沒做的批次直接記為失敗。
 */
export async function fetchAll(brands, opts = {}) {
  const { batchPauseMs = 15000, sleep = sleepMs, log = console.log, now = Date.now, urls = DEFAULT_URLS, budgetMs = 1200000 } = opts;
  const deadline = opts.deadline ?? now() + budgetMs;
  const results = {};
  const list = [...BATCHES.map((b) => ({ ...b, query: (level) => buildQuery(b, brands, level) })), ...(opts.areas ? [{ ...AREA_BATCH, query: (level) => buildAreaQuery(level) }] : [])];
  let start = 0;
  let out = false; // 時間預算用完了
  for (const [i, batch] of list.entries()) {
    // 時間預算用完，或剩下的時間不夠等到下一批：這一批與之後的批次都不執行
    if (!out && (deadline - now() < 5000 || (i > 0 && now() + batchPauseMs >= deadline - 5000))) out = true;
    if (out) {
      results[batch.id] = { ok: false, elements: [], osmBase: null, stale: false, endpoint: null, index: start, level: 0, attempts: [], error: '超過整次連線的時間預算，沒有執行', budgetHit: true, ms: 0 };
      log(`第 ${batch.id} 批（${batch.label}）：超過整次連線的時間預算，沒有執行`);
      continue;
    }
    if (i > 0) await sleep(batchPauseMs);
    const q0 = batch.query(0);
    log(`第 ${batch.id} 批（${batch.label}）：查詢 ${Buffer.byteLength(q0)} 位元組`);
    const t0 = now();
    const r = await fetchBatch(batch, batch.query, { ...opts, urls, start, deadline, sleep, log, now });
    r.ms = now() - t0;
    results[batch.id] = r;
    if (r.ok) start = r.index; // 下一批從這次成功的端點開始
    if (r.budgetHit && !r.ok) out = true;
    log(`第 ${batch.id} 批：${r.ok ? `成功，${r.elements.length} 個元素${r.stale ? '（資料落後）' : ''}` : `失敗：${r.error}`}，共 ${r.attempts.length} 次嘗試，${secs(r.ms)}`);
  }
  return results;
}

/**
 * 離線重播：讀資料夾裡的 A.json 到 F.json。缺檔、不是 JSON、帶 remark、沒有 elements 都算那一批失敗。
 * G.json（地名）有才讀；沒有這個檔不算失敗（結果標 skipped）。
 */
export function readBatchesFromDir(dir, log = console.log) {
  const results = {};
  for (const batch of [...BATCHES, AREA_BATCH]) {
    const file = join(dir, `${batch.id}.json`);
    const base0 = { elements: [], osmBase: null, stale: false, endpoint: file, attempts: [], ms: 0 };
    const fail = (error) => { results[batch.id] = { ok: false, ...base0, error }; log(`第 ${batch.id} 批（${batch.label}）：${file} → 失敗：${error}`); };
    if (!existsSync(file)) {
      if (batch.id === AREA_BATCH.id) { results[batch.id] = { ok: false, skipped: true, ...base0, error: '沒有提供 G.json' }; continue; }
      fail('檔案不存在');
      continue;
    }
    const text = readFileSync(file, 'utf8');
    let json;
    try { json = JSON.parse(text); } catch { fail('不是 JSON'); continue; }
    if (json && typeof json === 'object' && json.remark !== undefined) { fail(`回應帶 remark：${String(json.remark).replace(/\s+/g, ' ').slice(0, 200)}`); continue; }
    if (!json || typeof json !== 'object' || !Array.isArray(json.elements)) { fail('回應沒有 elements 陣列'); continue; }
    const base = json.osm3s && validOsmBase(json.osm3s.timestamp_osm_base) ? json.osm3s.timestamp_osm_base : null; // 格式不對就當成沒有（這個字串會寫進快照與報告）
    results[batch.id] = { ok: true, ...base0, elements: json.elements, osmBase: base, fixture: json.fixture === true, text, error: '' };
    log(`第 ${batch.id} 批（${batch.label}）：${file} → ${json.elements.length} 個元素，資料時間 ${base || '（沒有）'}`);
  }
  return results;
}

// ---- 主流程 ----

const ACCEPT_RE = /^(all|[a-z0-9-]+(,[a-z0-9-]+)*)$/;

function parseArgs(argv, env) {
  const valued = ['out', 'from-dir', 'save-raw', 'accept-drop', 'accept-new', 'budget-min', 'min-pending-days', 'report', 'names', 'config-dir'];
  const known = new Set([...valued, 'dry-run', 'diagnose', 'no-areas']);
  const a = {};
  for (const s of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(s);
    if (!m || !known.has(m[1])) throw new Error(`不認得的參數：${s}`);
    a[m[1]] = m[2] === undefined ? true : m[2];
  }
  for (const k of valued) if (a[k] === true || a[k] === '') throw new Error(`--${k} 需要一個值`);
  const dryRun = a['dry-run'] !== undefined ? a['dry-run'] === true || a['dry-run'] === 'true' : /^(1|true)$/i.test(env.GEO_DRY_RUN || '');
  const accept = (flag, envName) => {
    const raw = String(a[flag] ?? env[envName] ?? '').trim();
    if (raw && !ACCEPT_RE.test(raw)) throw new Error(`--${flag}（或 ${envName}）的格式必須是 all，或用逗號分隔的通路 id`);
    return raw ? raw.split(',') : [];
  };
  const budgetMin = a['budget-min'] === undefined ? 20 : Number(a['budget-min']);
  if (!/^\d+(\.\d+)?$/.test(String(a['budget-min'] ?? '20')) || !(budgetMin >= 0 && budgetMin <= 120)) throw new Error('--budget-min 必須是 0 到 120 的數字（分鐘）');
  if (a['min-pending-days'] !== undefined && !/^([0-9]|[1-5][0-9]|60)$/.test(a['min-pending-days'])) throw new Error('--min-pending-days 必須是 0 到 60 的整數（天）');
  const path = (k) => (a[k] ? resolve(process.cwd(), a[k]) : null);
  return {
    outDir: path('out') || join(root, 'data/geo'),
    fromDir: path('from-dir'),
    saveRaw: path('save-raw'),
    dryRun,
    diagnose: a.diagnose !== undefined,
    noAreas: a['no-areas'] !== undefined || /^(1|true)$/i.test(env.GEO_NO_AREAS || ''),
    acceptDrop: accept('accept-drop', 'GEO_ACCEPT_DROP'),
    acceptNew: accept('accept-new', 'GEO_ACCEPT_NEW'),
    budgetMin,
    minPendingDays: a['min-pending-days'] === undefined ? 6 : Number(a['min-pending-days']),
    report: path('report'),
    names: path('names'),
    configDir: path('config-dir') || join(root, 'data/geo'),
  };
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
/** 先寫暫存檔、讀回檢查（check 回傳錯誤訊息陣列）、通過才一起改名取代。任何一個沒過就全部不動。 */
function replaceFiles(files) {
  const tmps = files.map((f) => ({ ...f, tmp: `${f.file}.tmp-${process.pid}` }));
  try {
    for (const f of tmps) writeFileSync(f.tmp, f.text);
    for (const f of tmps) {
      const errs = f.check(readFileSync(f.tmp, 'utf8'));
      if (errs.length) throw new Error(`暫存檔 ${basename(f.file)} 沒有通過檢查，不取代舊檔：\n  ${errs.slice(0, 10).join('\n  ')}`);
    }
    for (const f of tmps) renameSync(f.tmp, f.file);
  } finally {
    for (const f of tmps) rmSync(f.tmp, { force: true });
  }
}

export async function main(argv = process.argv.slice(2), env = process.env, hooks = {}) {
  const log = hooks.log || console.log;
  const args = parseArgs(argv, env);
  const today = env.BUILD_DATE || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('BUILD_DATE 必須是 YYYY-MM-DD');

  // 1. 設定檔
  const brandsDoc = readJson(join(args.configDir, 'brands.json'));
  // 通路表以建置實際使用的為準：有 data/site/ 就用它，否則退回 data/channels.json
  const channelsFile = existsSync(join(root, 'data/site/channels.json')) ? join(root, 'data/site/channels.json') : join(root, 'data/channels.json');
  const channels = readJson(channelsFile).channels;
  const overrides = existsSync(join(args.configDir, 'overrides.json')) ? readJson(join(args.configDir, 'overrides.json')) : { v: 1, exclude: [], assign: [], add: [] };
  const brandCheck = checkBrands(brandsDoc, channels);
  const cfgErrors = [...brandCheck.errors, ...validateOverrides(overrides, brandsDoc.brands || [])];
  if (cfgErrors.length) throw new Error(`設定檔有誤：\n  ${cfgErrors.slice(0, 20).join('\n  ')}`);
  const cfgWarnings = brandCheck.warnings; // 通路不在通路表或是純線上：照常抓，建置時會略過那個通路
  for (const w of cfgWarnings) log(`提醒：${w}`);
  const brands = brandsDoc.brands;
  const known = new Set(brands.map((b) => b.channel));
  for (const [flag, list] of [['--accept-drop', args.acceptDrop], ['--accept-new', args.acceptNew]]) {
    for (const ch of list) if (ch !== 'all' && !known.has(ch)) throw new Error(`${flag} 指定的通路不在對照表：${ch}`);
  }
  let seed = null;
  let seedNote = ''; // 種子有問題時的說明（要人處理）
  const seedFile = join(args.configDir, 'areas.seed.json');
  if (args.noAreas) log('這一輪關掉了地名檢核與地名表（--no-areas 或 GEO_NO_AREAS）');
  else if (existsSync(seedFile)) {
    try {
      const doc = readJson(seedFile);
      const errs = validateAreas(doc, { label: 'areas.seed.json' });
      if (errs.length) seedNote = `種子地名表（\`areas.seed.json\`）有 ${errs.length} 個格式問題，這一輪不做地名檢核，也不產生地名表。`;
      else seed = doc;
      for (const e of errs.slice(0, 5)) log(`提醒：${e}`);
    } catch { seedNote = '種子地名表（`areas.seed.json`）不是合法的 JSON，這一輪不做地名檢核，也不產生地名表。'; }
  }
  log(`店點管線 ${today}：${brands.length} 個通路、${BATCHES.length} 批查詢${seed ? '，另加地名批' : ''}；輸出到 ${args.outDir}${args.dryRun ? '（dry-run）' : ''}`);
  if (args.diagnose) log('提醒：--diagnose（診斷查詢）沒有實作，這個參數不起作用');

  // 2. 取得資料
  let batches;
  let mode;
  let budgetHit = false;
  let uaNote = '';
  if (args.fromDir) {
    mode = `離線重播（${args.fromDir}）`;
    log(`模式：離線重播，讀 ${args.fromDir}`);
    batches = readBatchesFromDir(args.fromDir, log);
  } else {
    const urls = parseUrls(env.OVERPASS_URLS);
    const list = urls.length ? urls : DEFAULT_URLS;
    const ua = userAgent(contactOf(env));
    if (contactIsDefault(env)) {
      uaNote = '這次請求的 User-Agent 帶的是預設正式網址的關於頁，不是你設定的聯絡方式。請在 repo 變數設定 OVERPASS_CONTACT（網址或電子郵件）或 SITE_URL，讓 Overpass 的管理者找得到你';
      log(`提醒：${uaNote}（目前帶的是 ${contactOf(env)}）`);
    }
    mode = `連線（${list.map(host).join('、')}）`;
    log(`模式：連線。端點：${list.join('、')}；User-Agent：${ua}；時間預算 ${args.budgetMin} 分鐘`);
    batches = await fetchAll(brands, { urls: list, ua, budgetMs: args.budgetMin * 60000, areas: !!seed, log, ...(hooks.net || {}) });
    budgetHit = Object.values(batches).some((r) => r.budgetHit);
  }
  if (!batches[AREA_BATCH.id]) batches[AREA_BATCH.id] = { ok: false, skipped: true, elements: [], osmBase: null, stale: false, endpoint: null, attempts: [], ms: 0, error: '沒有執行' };
  if (args.saveRaw) {
    mkdirSync(args.saveRaw, { recursive: true });
    const saved = [];
    for (const b of [...BATCHES, AREA_BATCH]) {
      const r = batches[b.id];
      if (!r.ok || typeof r.text !== 'string') continue;
      writeFileSync(join(args.saveRaw, `${b.id}.json`), r.text);
      saved.push(b.id);
    }
    log(`原始回應：${saved.length ? `第 ${saved.join('、')} 批存到 ${args.saveRaw}` : '沒有成功的批次，沒有東西可存'}`);
  }
  const failedBatches = BATCHES.filter((b) => !batches[b.id].ok).map((b) => b.id);
  const stale = BATCHES.filter((b) => batches[b.id].stale).map((b) => b.id);
  // 示範資料的標記看成功的批次；這一輪一批都沒成功時無從判斷，稍後沿用上一份快照的標記
  const anyOk = failedBatches.length < BATCHES.length;
  let fixture = BATCHES.some((b) => batches[b.id].fixture === true);
  const bases = BATCHES.map((b) => batches[b.id].osmBase).filter(Boolean).sort();
  const osmBase = bases.length ? bases[0] : null; // 各批裡最舊的那個時間：快照的資料至少有這麼新

  // 3. 上一份快照（比對之前就要讀：去重時上一份已有的元素優先留下）
  const placesFile = join(args.outDir, 'places.json');
  const metaFile = join(args.outDir, 'meta.json');
  const areasFile = join(args.outDir, 'areas.json');
  let prev = null;
  let prevText = null;
  let scrubbed = 0;
  if (existsSync(placesFile)) {
    prevText = readFileSync(placesFile, 'utf8');
    const doc = JSON.parse(prevText);
    // 門市名的規則變嚴之後，舊快照裡會有現在不合規則的名稱：比較時當成空白，其餘的完整性檢查照舊
    const scrub = scrubBranches(doc && doc.places);
    scrubbed = scrub.blanked;
    const chk = validatePlaces({ ...doc, places: scrub.places });
    if (chk.unusable) throw new Error(`現有的 ${placesFile} 沒有通過檢查，請先處理（修好，或確認後把它移走讓管線重新開始）：\n  ${chk.errors.slice(0, 5).join('\n  ')}`);
    if (scrubbed) log(`上一份快照裡有 ${scrubbed} 筆門市名不合現在的規則，比較時當成空白`);
    if (chk.badRows.length) log(`上一份快照裡有 ${chk.badRows.length} 筆壞資料，不拿來比較`);
    if (!anyOk) fixture = doc.fixture;
    if (doc.fixture !== fixture) log(`上一份快照的 fixture 是 ${doc.fixture}，這一輪是 ${fixture}：不拿它當比較基準`);
    else {
      let meta = null;
      if (existsSync(metaFile)) {
        try { meta = readJson(metaFile); } catch { meta = null; }
        if (!meta || typeof meta !== 'object' || meta.v !== 1) { log('上一份 meta.json 讀不懂：不沿用它的日期與待觀察清單'); meta = null; }
      }
      prev = { places: chk.places, generatedAt: doc.generatedAt, meta };
    }
  }
  const prevCounts = new Map();
  for (const p of prev ? prev.places : []) prevCounts.set(p[0], (prevCounts.get(p[0]) || 0) + 1);
  log(prev ? `上一份快照：${prev.places.length} 筆（${prev.generatedAt}）${prev.meta && Array.isArray(prev.meta.pending) ? `，待觀察 ${prev.meta.pending.length} 筆` : ''}` : '沒有上一份快照：各通路用 expect 的範圍把關，不隔離');

  // 4. 比對
  // 各批的元素合在一起比對（同一個元素被兩批查到只算一次）；「沒比對到」的統計則記在每一個查到它的批次底下
  const elements = [];
  const batchesOfEl = new Map();
  for (const b of BATCHES) {
    for (const el of batches[b.id].elements) {
      const ref = osmRef(el);
      if (!ref) continue;
      if (!batchesOfEl.has(ref)) { batchesOfEl.set(ref, []); elements.push(el); }
      if (!batchesOfEl.get(ref).includes(b.id)) batchesOfEl.get(ref).push(b.id);
    }
  }
  const unmatchedByBatch = new Map();
  const result = toPlaces(elements, brands, overrides, {
    today,
    known: prev ? prev.places : null,
    onUnmatched(el, label) {
      for (const id of batchesOfEl.get(osmRef(el)) || []) {
        if (!unmatchedByBatch.has(id)) unmatchedByBatch.set(id, new Map());
        const m = unmatchedByBatch.get(id);
        m.set(label, (m.get(label) || 0) + 1);
      }
    },
  });
  const matchedCounts = new Map();
  for (const p of result.places) matchedCounts.set(p[0], (matchedCounts.get(p[0]) || 0) + 1);
  const blankTotal = Object.values(result.blankedCount).reduce((s, v) => s + v, 0);
  log(`比對：${elements.length} 個元素 → ${result.places.length} 筆店點（去重後）；沒比對到 ${[...result.unmatched.values()].reduce((s, v) => s + v, 0)} 個、同時符合兩個通路 ${result.dual.length} 個、範圍外 ${result.outside.length} 個、排除 ${result.dropped.length} 個、門市名清空 ${blankTotal} 筆`);

  // 5. 把關
  // 示範資料（測試用的一小塊樣本）不可能落在 expect 的範圍內：不套用那一條，其餘把關照舊
  if (fixture) log('這一輪是示範資料（fixture）：不套用 expect 的筆數範圍');
  const gateBrands = fixture ? brands.map((b) => ({ ...b, expect: [0, Number.MAX_SAFE_INTEGER] })) : brands;
  const prevMeta = prev ? (prev.meta || { generatedAt: prev.generatedAt }) : null;
  const gated = gate(prev ? prev.places : null, prevMeta, { places: result.places, generatedAt: today, osmBase }, gateBrands, {
    failedBatches, acceptDrop: args.acceptDrop, acceptNew: args.acceptNew, today, minPendingDays: args.minPendingDays,
  });
  for (const c of gated.carried) log(`沿用 ${c.channel}：${c.reason}`);
  for (const c of gated.rejected) log(`不收 ${c.channel}：${c.reason}`);
  for (const r of gated.reasons) log(r);
  if (gated.quarantined.length || gated.promoted.length || gated.held.length) log(`隔離：這一輪 ${gated.quarantined.length} 筆進待觀察、${gated.promoted.length} 筆轉正或放行${gated.held.length ? `、${gated.held.length} 筆繼續觀察（還沒滿 ${args.minPendingDays} 天）` : ''}`);

  // 6. 地名：檢核種子座標，並由地名批產生鄉鎮市區地名表（失敗不影響店點）
  const areas = { seed: !!seed, check: [], checked: false, gen: null, note: args.noAreas ? '這一輪關掉了地名檢核與地名表（`--no-areas` 或 `GEO_NO_AREAS`）。' : seedNote };
  let areasText = null;
  let areasPending = prev && prev.meta && Array.isArray(prev.meta.areasPending) ? prev.meta.areasPending : [];
  const g = batches[AREA_BATCH.id];
  let areaTrouble = !!seedNote;
  if (seed && gated.abort) { areas.seed = false; areas.note = '這一輪整次放棄，沒有做地名檢核。'; }
  if (seed && !gated.abort) {
    areas.check = checkAreas(seed, gated.places);
    areas.checked = areas.check.length > 0 && areas.check.every((c) => !c.pending);
    const waiting = areas.check.filter((c) => c.pending);
    log(`地名檢核：種子 ${areas.check.length} 筆，${waiting.length ? `${waiting.length} 筆待確認（${waiting.slice(0, 8).map((c) => c.id).join('、')}${waiting.length > 8 ? '…' : ''}）` : '全部通過'}`);
    if (g.ok) {
      const split = splitAreaBlocks(g.elements);
      let prevAreas = null;
      if (existsSync(areasFile)) { try { const d = readJson(areasFile); if (!validateAreas(d).length) prevAreas = d; } catch { prevAreas = null; } }
      areas.gen = split.ok
        // 示範資料只有幾個地名：和店點的 expect 一樣，不套用筆數範圍
        ? toAreas(split.blocks, seed, gated.places, { prevAreas, pending: areasPending, today, check: areas.check, minPendingDays: args.minPendingDays, ...(g.fixture ? { min: 1 } : {}) })
        : { ok: false, reason: `地名批的回應對不回 ${COUNTIES.length} 個縣市：${split.error}` };
      if (areas.gen.ok) {
        const text = serializeAreas(areas.gen.doc);
        const errs = validateAreas(JSON.parse(text));
        if (errs.length) areas.gen = { ...areas.gen, ok: false, reason: `產生的地名表沒有通過檢查：${errs[0]}` };
        else { areasText = text; areasPending = areas.gen.pending; }
      }
      if (!areas.gen.ok) areaTrouble = true;
      log(`地名表：${areas.gen.ok ? `合格 ${areas.gen.count} 筆，輸出 ${areas.gen.doc.areas.length} 筆；待觀察 ${areas.gen.quarantined.length} 筆` : `不採用（${areas.gen.reason}）`}`);
    } else if (!g.skipped) {
      areas.note = `地名批（G）失敗，沿用上一份地名表或種子。`;
      areaTrouble = true;
      log('地名表：地名批失敗，沿用上一份或種子');
    } else if (!args.fromDir) areas.note = '這一輪沒有執行地名批（G）。';
  }

  // 7. 寫檔
  let outcome;
  let changed = false;
  let code0 = 0;
  if (gated.abort) { outcome = '整次放棄，舊檔原封不動'; code0 = 2; }
  else {
    gated.meta.areasChecked = args.noAreas ? !!(prev && prev.meta && prev.meta.areasChecked === true) : areas.checked;
    if (areasPending.length) gated.meta.areasPending = areasPending;
    const doc = { fixture, generatedAt: today, osmBase, places: gated.places };
    const text = serialize(doc);
    const metaText = serializeMeta(gated.meta);
    // 寫檔前的自我檢查：序列化後重新解析，要通過 validatePlaces()（沒有任何 errors）與 validateMeta()
    const checkPlacesText = (t, m) => { const d = JSON.parse(t); return [...validatePlaces(d, { meta: JSON.parse(m) }).errors, ...validateMeta(JSON.parse(m), d)]; };
    const errs = checkPlacesText(text, metaText);
    if (errs.length) throw new Error(`產生的快照沒有通過檢查，不寫檔：\n  ${errs.slice(0, 10).join('\n  ')}`);
    if (fixture && resolve(args.outDir) === resolve(root, 'data/geo')) throw new Error('示範資料（fixture）不可以寫進 repo 的 data/geo，請用 --out 指定其他資料夾');
    const sameMeta = existsSync(metaFile) && readFileSync(metaFile, 'utf8') === metaText;
    const sameAreas = areasText === null || (existsSync(areasFile) && readFileSync(areasFile, 'utf8') === areasText);
    // 每個通路都是沿用的（這一輪什麼都沒更新）：不重寫，快照的日期才不會在沒有新資料時往前跳
    const allCarried = Object.values(gated.meta.channels).every((c) => c.carried);
    if (allCarried) outcome = '這一輪沒有任何通路更新（全部沿用上一份），不重寫';
    else if (prevText === text && sameMeta && sameAreas) outcome = '資料沒有變動，不重寫';
    else if (args.dryRun) outcome = `dry-run：會寫入 ${gated.places.length} 筆（沒有寫檔）`;
    else {
      mkdirSync(args.outDir, { recursive: true });
      const files = [
        { file: placesFile, text, check: (t) => checkPlacesText(t, metaText) },
        { file: metaFile, text: metaText, check: (t) => validateMeta(JSON.parse(t), JSON.parse(text)) },
      ];
      if (areasText !== null && !sameAreas) files.push({ file: areasFile, text: areasText, check: (t) => validateAreas(JSON.parse(t)) });
      replaceFiles(files);
      changed = true;
      outcome = `已寫入 ${gated.places.length} 筆`;
      log(`寫入 ${placesFile}（${Buffer.byteLength(text)} 位元組）與 ${metaFile}${files.length > 2 ? `、${areasFile}（${areas.gen.doc.areas.length} 個地名）` : ''}`);
    }
  }
  log(`結果：${outcome}`);

  // 8. 報告與輸出
  // 示範資料只涵蓋一小塊地方，種子地名一定大半「待確認」：不因此標記需要處理
  const areaWaiting = !fixture && areas.seed && !gated.abort && !areas.checked;
  const needsAttention = gated.abort || gated.carried.length > 0 || gated.rejected.length > 0 || failedBatches.length > 0 || stale.length > 0 || budgetHit || areaTrouble || areaWaiting;
  const ctx = {
    today, mode, dryRun: args.dryRun, outcome, batches, batchList: [...BATCHES, AREA_BATCH], brands, prevCounts, prevTotal: prev ? prev.places.length : 0, matchedCounts, result, gated,
    unmatchedByBatch, stale, osmBase, outDir: args.outDir, budget: args.fromDir ? null : { minutes: args.budgetMin, hit: budgetHit }, accept: { drop: args.acceptDrop, new: args.acceptNew },
    scrubbed, warnings: cfgWarnings, uaNote, minPendingDays: args.minPendingDays, namesFile: args.names ? basename(args.names) : 'geo-names.txt', areas,
  };
  const reportText = report(ctx);
  if (args.names) { writeFileSync(args.names, namesText(ctx)); log(`門市名清單：${args.names}`); }
  if (args.report) { writeFileSync(args.report, reportText); log(`報告：${args.report}`); }
  else log(`\n${reportText}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `needs_attention=${needsAttention}\nchanged=${changed}\naborted=${gated.abort}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${reportText.slice(0, 60000)}\n`);
  log(`needs_attention=${needsAttention} changed=${changed} aborted=${gated.abort}`);
  return { code: code0, outcome, changed, needsAttention, gated, result, batches, areas, report: reportText };
}

// 檢查批次定義和 geo-match.mjs 的代號一致（改了其中一邊忘了另一邊時，一啟動就會發現）
if (BATCHES.map((b) => b.id).join() !== BATCH_IDS.join()) throw new Error('BATCHES 和 BATCH_IDS 不一致');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((r) => { process.exitCode = r.code; }).catch((e) => {
    console.error(`店點管線中止：${(e && e.message) || e}`);
    if (process.env.GITHUB_OUTPUT) { try { appendFileSync(process.env.GITHUB_OUTPUT, 'needs_attention=true\nchanged=false\naborted=true\n'); } catch { /* 寫不進去就算了 */ } }
    process.exitCode = 1;
  });
}
