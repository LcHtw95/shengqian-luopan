#!/usr/bin/env node
// 店點管線：向 Overpass 取得台灣連鎖通路的店點（OpenStreetMap），比對、清理、把關後寫成 data/geo/places.json 與 meta.json。
// 每週由 .github/workflows/geo.yml 執行；設計前提是「這一輪失敗就沿用上一輪」，所以任何一步有疑問都寧可不寫檔。
//
// 用法：
//   node scripts/fetch-places.mjs [--out=data/geo] [--from-dir=<資料夾>] [--dry-run]
//                                 [--accept-drop=<通路 id,…>] [--report=geo-report.md] [--config-dir=data/geo]
//   --from-dir     不連網路，改讀資料夾裡的 A.json 到 F.json（Overpass 的回應原樣；缺檔視為那一批失敗）。開發與測試都用這個模式。
//   --dry-run      不寫 places.json 與 meta.json，只出報告。
//   --accept-drop  這一次放行的通路（筆數掉很多也照收）。格式 ^[a-z0-9-]+(,[a-z0-9-]+)*$
//   --report       把 Markdown 報告寫到這個檔案（不給就只印在標準輸出）。
//   --config-dir   brands.json 與 overrides.json 的位置（預設 repo 的 data/geo；測試用）。
// 環境變數：
//   OVERPASS_URLS      端點清單，逗號分隔，依序嘗試（預設只有 https://overpass-api.de/api/interpreter）
//   OVERPASS_CONTACT   接在 User-Agent 後面的聯絡方式（網址或電子郵件）
//   OVERPASS_BUDGET_S  整次連線的時間預算（秒，預設 1200）；用完就不再嘗試，剩下的批次視為失敗
//   GEO_DRY_RUN、GEO_ACCEPT_DROP   同 --dry-run、--accept-drop（給工作流程從輸入欄位傳入，不直接內插到指令列）
//   BUILD_DATE         把「今天」固定成某一天（YYYY-MM-DD，測試用）
// 結束碼：0 表示已寫檔或資料沒有變動；2 表示整次放棄（舊檔原封不動）；其他表示程式或設定錯誤。
// 在 GitHub Actions 裡另外寫 needs_attention、changed、aborted 到 $GITHUB_OUTPUT。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BATCH_IDS, gate, osmRef, serialize, serializeMeta, toPlaces, validateBrands, validateMeta, validateOverrides, validatePlacesDoc,
} from './geo-match.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- Overpass 查詢 ----

export const DEFAULT_URLS = ['https://overpass-api.de/api/interpreter'];
/** 查詢的伺服器端逾時（秒）。用戶端逾時是它加 60 秒。 */
export const QUERY_TIMEOUT_S = 180;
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
 * 改 brands.json 的 types 時，這裡要跟著改（tests/geo-match.test.mjs 會檢查兩邊一致）。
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

const WIKIDATA_RE = /^Q[1-9]\d*$/;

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

/** 一批的完整查詢文字。 */
export function buildQuery(batch, brands) {
  return `[out:json][timeout:${QUERY_TIMEOUT_S}][maxsize:268435456];\n${AREA}\n(\n${batchStatements(batch, brands).map((s) => `  ${s}`).join('\n')}\n);\nout tags center;`;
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

/** User-Agent。contact 只接受看起來像網址或電子郵件、沒有控制字元的短字串。 */
export function userAgent(contact) {
  const c = typeof contact === 'string' ? contact.trim() : '';
  const ok = c.length <= 200 && (/^https:\/\/[\w.~:/?#@!$&'*+,;=%-]+$/.test(c) || /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(c));
  return `shengqian-luopan-geo/1.0${ok ? ` (+${c})` : ''}`;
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

/**
 * 送一次查詢。不丟例外，回傳結果物件：
 *   { kind: 'ok', status, ms, bytes, elements, osmBase }
 *   { kind: 'http', status, retryAfter, ms, detail }        非 200
 *   { kind: 'remark', status, ms, bytes, detail }           200 但回應帶 remark（Overpass 逾時或記憶體不足就是這樣回）
 *   { kind: 'not-json', status, ms, bytes, detail }         200 但不是 JSON、或沒有 elements 陣列
 *   { kind: 'timeout', ms } | { kind: 'network', ms, detail }
 */
export async function requestOverpass(url, query, { timeoutMs = (QUERY_TIMEOUT_S + 60) * 1000, ua = userAgent(), fetchImpl = fetch, now = Date.now } = {}) {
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
    const base = json.osm3s && typeof json.osm3s.timestamp_osm_base === 'string' && !Number.isNaN(Date.parse(json.osm3s.timestamp_osm_base)) ? json.osm3s.timestamp_osm_base : null;
    return { kind: 'ok', status: 200, ms, bytes, elements: json.elements, osmBase: base, fixture: json.fixture === true };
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
 * 取得一批資料，含重試與端點輪替。不丟例外。
 * 規則：
 *   - 每批最多 maxAttempts 次（預設 4）。每次失敗後換下一個端點（只有一個端點就重試同一個）。
 *   - 429：依 Retry-After 等待，沒有就等 60 秒 × 次數，上限 300 秒。503、504、逾時、連線錯誤、帶 remark、不是 JSON：等 60 秒 × 次數。
 *   - 下一個端點在這一批還沒試過時只等 switchPauseMs（預設 5 秒）：換一台不必等原本那台的冷卻時間。
 *   - 400：查詢寫錯，直接失敗，不重試。
 *   - 資料時間比現在舊 staleDays 天（預設 3）以上：視為鏡像落後，換下一個端點；都落後就用最新的那一份並標記 stale。
 *   - 超過 deadline（毫秒時間戳）就不再嘗試。
 * 回傳 { ok, elements, osmBase, stale, endpoint, attempts: [{ n, url, kind, status, ms, note }], error }。
 */
export async function fetchBatch(batch, query, opts = {}) {
  const {
    urls = DEFAULT_URLS, start = 0, maxAttempts = 4, staleDays = 3, switchPauseMs = 5000, baseWaitMs = 60000, maxWaitMs = 300000,
    timeoutMs = (QUERY_TIMEOUT_S + 60) * 1000, deadline = Infinity, sleep = sleepMs, now = Date.now, log = console.log, fetchImpl = fetch, ua = userAgent(),
  } = opts;
  const attempts = [];
  const tried = new Set();
  let idx = start % urls.length;
  let fallback = null;
  let error = '';
  for (let n = 1; n <= maxAttempts; n++) {
    const left = deadline - now();
    if (left < 5000) { error = '超過整次連線的時間預算'; log(`  [${batch.id}] 第 ${n} 次：${error}，不再嘗試`); break; }
    const url = urls[idx];
    tried.add(idx);
    log(`  [${batch.id}] 第 ${n} 次 → ${url}`);
    const r = await requestOverpass(url, query, { timeoutMs: Math.min(timeoutMs, left), ua, fetchImpl, now });
    const note = describe(r);
    log(`  [${batch.id}] 第 ${n} 次 ← ${note}（${secs(r.ms)}）`);
    attempts.push({ n, url, kind: r.kind, status: r.status ?? null, ms: r.ms, note });
    const next = (idx + 1) % urls.length;
    if (r.kind === 'ok') {
      const ageDays = r.osmBase ? (now() - Date.parse(r.osmBase)) / 86400000 : 0;
      if (!(ageDays > staleDays)) return { ok: true, elements: r.elements, osmBase: r.osmBase, fixture: r.fixture, stale: false, endpoint: url, index: idx, attempts, error: '' };
      log(`  [${batch.id}] 這個端點的資料時間比現在舊 ${ageDays.toFixed(1)} 天（超過 ${staleDays} 天），視為鏡像落後`);
      attempts[attempts.length - 1].note += `；資料落後 ${ageDays.toFixed(1)} 天`;
      if (!fallback || Date.parse(r.osmBase) > Date.parse(fallback.osmBase)) fallback = { elements: r.elements, osmBase: r.osmBase, fixture: r.fixture, endpoint: url, index: idx };
      if (tried.has(next)) break; // 每個端點都試過了：不重抓落後的資料
      idx = next;
      if (n < maxAttempts) await sleep(switchPauseMs);
      continue;
    }
    error = note;
    if (r.kind === 'http' && r.status === 400) { log(`  [${batch.id}] HTTP 400 表示查詢寫錯，這一批不重試`); break; }
    if (n === maxAttempts) break;
    let wait = Math.min(baseWaitMs * n, maxWaitMs);
    if (r.kind === 'http' && r.status === 429 && r.retryAfter != null) wait = Math.min(r.retryAfter * 1000, maxWaitMs);
    if (!tried.has(next)) wait = Math.min(wait, switchPauseMs);
    idx = next;
    if (now() + wait >= deadline - 5000) { error = `${note}；剩下的時間預算不夠再等 ${secs(wait)}`; log(`  [${batch.id}] 剩下的時間預算不夠再等 ${secs(wait)}，不再嘗試`); break; }
    log(`  [${batch.id}] 等 ${secs(wait)} 後${urls.length > 1 ? `改用 ${urls[idx]}` : '重試'}`);
    await sleep(wait);
  }
  if (fallback) {
    log(`  [${batch.id}] 沒有端點提供夠新的資料，採用 ${fallback.endpoint} 的那一份（資料時間 ${fallback.osmBase}）`);
    return { ok: true, elements: fallback.elements, osmBase: fallback.osmBase, fixture: fallback.fixture, stale: true, endpoint: fallback.endpoint, index: fallback.index, attempts, error: '' };
  }
  return { ok: false, elements: [], osmBase: null, stale: false, endpoint: null, index: idx, attempts, error: error || '沒有成功的回應' };
}

/** 連線取得全部批次。一律循序，兩批之間等 batchPauseMs（預設 15 秒）。 */
export async function fetchAll(brands, opts = {}) {
  const { batchPauseMs = 15000, sleep = sleepMs, log = console.log, now = Date.now, urls = DEFAULT_URLS, budgetMs = 1200000 } = opts;
  const deadline = opts.deadline ?? now() + budgetMs;
  const results = {};
  let start = 0;
  for (const [i, batch] of BATCHES.entries()) {
    if (i > 0 && now() + batchPauseMs < deadline) await sleep(batchPauseMs);
    const query = buildQuery(batch, brands);
    log(`第 ${batch.id} 批（${batch.label}）：查詢 ${Buffer.byteLength(query)} 位元組，${batchStatements(batch, brands).length} 個條件`);
    const t0 = now();
    const r = await fetchBatch(batch, query, { ...opts, urls, start, deadline, sleep, log, now });
    r.ms = now() - t0;
    results[batch.id] = r;
    if (r.ok) start = r.index; // 下一批從這次成功的端點開始
    log(`第 ${batch.id} 批：${r.ok ? `成功，${r.elements.length} 個元素${r.stale ? '（資料落後）' : ''}` : `失敗：${r.error}`}，共 ${r.attempts.length} 次嘗試，${secs(r.ms)}`);
  }
  return results;
}

/** 離線重播：讀資料夾裡的 A.json 到 F.json。缺檔、不是 JSON、帶 remark、沒有 elements 都算那一批失敗。 */
export function readBatchesFromDir(dir, log = console.log) {
  const results = {};
  for (const batch of BATCHES) {
    const file = join(dir, `${batch.id}.json`);
    const fail = (error) => { results[batch.id] = { ok: false, elements: [], osmBase: null, stale: false, endpoint: file, attempts: [], error, ms: 0 }; log(`第 ${batch.id} 批（${batch.label}）：${file} → 失敗：${error}`); };
    if (!existsSync(file)) { fail('檔案不存在'); continue; }
    let json;
    try { json = JSON.parse(readFileSync(file, 'utf8')); } catch { fail('不是 JSON'); continue; }
    if (json && typeof json === 'object' && json.remark !== undefined) { fail(`回應帶 remark：${String(json.remark).replace(/\s+/g, ' ').slice(0, 200)}`); continue; }
    if (!json || typeof json !== 'object' || !Array.isArray(json.elements)) { fail('回應沒有 elements 陣列'); continue; }
    const base = json.osm3s && typeof json.osm3s.timestamp_osm_base === 'string' && !Number.isNaN(Date.parse(json.osm3s.timestamp_osm_base)) ? json.osm3s.timestamp_osm_base : null;
    results[batch.id] = { ok: true, elements: json.elements, osmBase: base, fixture: json.fixture === true, stale: false, endpoint: file, attempts: [], error: '', ms: 0 };
    log(`第 ${batch.id} 批（${batch.label}）：${file} → ${json.elements.length} 個元素，資料時間 ${base || '（沒有）'}`);
  }
  return results;
}

// ---- 報告 ----

// 報告會貼進 GitHub 議題。OpenStreetMap 的名稱是任何人都能編輯的文字：一律放進行內程式碼，
// 並去掉反引號、直線、角括號與控制字元，裡面的 @、連結與 HTML 就不會被當成標記。
const code = (s) => `\`${String(s ?? '').replace(/[`|<>\\\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || ' '}\``;
const host = (u) => { try { return new URL(u).host; } catch { return String(u || ''); } };

export function buildReport(ctx) {
  const { today, mode, dryRun, outcome, batches, brands, prevCounts, matchedCounts, result, gated, unmatchedByBatch, stale, outDir } = ctx;
  const L = [];
  L.push(`# 店點更新報告 ${today}`, '');
  L.push(`- 模式：${mode}${dryRun ? '（dry-run，不寫檔）' : ''}`);
  L.push(`- 結果：**${outcome}**`);
  L.push(`- 輸出資料夾：${code(outDir)}`);
  L.push(`- OpenStreetMap 資料時間：${ctx.osmBase || '（沒有）'}${stale.length ? `（第 ${stale.join('、')} 批的資料落後超過 3 天）` : ''}`);
  if (gated) L.push(`- 筆數：上一份 ${ctx.prevTotal} 筆 → 這一輪 ${gated.abort ? '（放棄，不寫檔）' : `${gated.places.length} 筆`}`);
  L.push('', '## 各批查詢', '', '| 批 | 內容 | 結果 | 端點 | 嘗試 | 耗時 | 元素數 | 資料時間 |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const b of ctx.BATCHES) {
    const r = batches[b.id];
    L.push(`| ${b.id} | ${b.label} | ${r.ok ? (r.stale ? '成功（資料落後）' : '成功') : '**失敗**'} | ${code(r.ok ? host(r.endpoint) : '')} | ${r.attempts.length} | ${secs(r.ms || 0)} | ${r.ok ? r.elements.length : ''} | ${r.osmBase || ''} |`);
  }
  const tries = ctx.BATCHES.flatMap((b) => batches[b.id].attempts.map((a) => `- 第 ${b.id} 批第 ${a.n} 次：${code(host(a.url))} → ${code(a.note)}（${secs(a.ms)}）`));
  const fails = ctx.BATCHES.filter((b) => !batches[b.id].ok).map((b) => `- 第 ${b.id} 批失敗：${code(batches[b.id].error)}`);
  if (fails.length) L.push('', ...fails);
  if (tries.length) L.push('', '<details><summary>每一次嘗試</summary>', '', ...tries, '', '</details>');

  L.push('', '## 各通路筆數', '', '| 通路 | 批 | 上一份 | 這一輪比對到 | 寫入 | 狀態 | 比對依據 |', '| --- | --- | --- | --- | --- | --- | --- |');
  const carried = new Map((gated ? gated.carried : []).map((c) => [c.channel, c.reason]));
  const rejected = new Map((gated ? gated.rejected : []).map((c) => [c.channel, c.reason]));
  for (const b of brands) {
    const by = result.by[b.channel] || {};
    const byText = ['wikidata', 'brand', 'name', 'operator', 'assign', 'add'].filter((k) => by[k]).map((k) => `${k} ${by[k]}`).join('、');
    const written = gated && !gated.abort && gated.meta.channels[b.channel] ? gated.meta.channels[b.channel].count : 0;
    const state = carried.has(b.channel) ? '**沿用上一份**' : rejected.has(b.channel) ? '**不收**' : gated && gated.abort ? '（整次放棄）' : written ? '更新' : '沒有資料';
    L.push(`| ${b.channel} | ${b.batch || '—'} | ${prevCounts.get(b.channel) || 0} | ${matchedCounts.get(b.channel) || 0} | ${gated && gated.abort ? '' : written} | ${state} | ${byText} |`);
  }
  if (gated) {
    L.push('', '## 沿用、不收與放棄', '');
    const lines = [...gated.carried.map((c) => `- 沿用 ${code(c.channel)}：${c.reason}`), ...gated.rejected.map((c) => `- 不收 ${code(c.channel)}：${c.reason}`), ...gated.reasons.map((r) => `- ${r}`)];
    L.push(...(lines.length ? lines : ['（沒有）']));
    if (gated.carried.length || gated.rejected.length) L.push('', '確認筆數下降是真的（例如品牌改名、收掉門市）之後，可以手動執行工作流程並在 `accept_drop` 填通路 id 放行；`expect` 的範圍在 `data/geo/brands.json` 調整。');
  }
  L.push('', '## 沒比對到的名稱（類型在白名單內；各批前 50 名）', '', '有該收的寫法就加進 `data/geo/brands.json` 的 `names`（要先正規化）。', '');
  for (const b of ctx.BATCHES) {
    const m = unmatchedByBatch.get(b.id) || new Map();
    const top = [...m].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, 50);
    const total = [...m.values()].reduce((s, v) => s + v, 0);
    L.push(`**第 ${b.id} 批（${b.label}）**：${total} 個元素、${m.size} 種名稱`, '', top.length ? top.map(([k, v]) => `${code(k)}×${v}`).join('、') : '（沒有）', '');
  }
  L.push('## 同時符合兩個通路的元素', '');
  L.push(...(result.dual.length ? result.dual.slice(0, 100).map((d) => `- ${code(d.osm)} ${code(d.name)}：取 ${code(d.channel)}，也符合 ${d.also.map(code).join('、')}`) : ['（沒有）']));
  if (result.dual.length > 100) L.push(`- …另外 ${result.dual.length - 100} 筆`);
  L.push('', '## 被台灣範圍（inTaiwan）擋掉的元素', '');
  L.push(...(result.outside.length ? result.outside.slice(0, 100).map((d) => `- ${code(d.osm)} ${code(d.name)}（${code(d.channel)}）：${Number(d.lat).toFixed(5)}, ${Number(d.lng).toFixed(5)}`) : ['（沒有）']));
  if (result.outside.length > 100) L.push(`- …另外 ${result.outside.length - 100} 筆`);
  const why = new Map();
  for (const d of result.dropped) { const k = d.reason.startsWith('與 ') ? '與同通路的另一筆重複（去重）' : d.reason; why.set(k, (why.get(k) || 0) + 1); }
  L.push('', '## 排除的元素（歇業、沒有座標、人工排除、去重）', '');
  L.push(...(why.size ? [...why].sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}：${v} 筆`) : ['（沒有）']));
  L.push('', '---', '資料來源：© OpenStreetMap contributors，採 ODbL 1.0。這份報告裡的名稱是 OpenStreetMap 上的原始文字，只供校正對照表使用。', '');
  return L.join('\n');
}

// ---- 主流程 ----

function parseArgs(argv, env) {
  const known = new Set(['out', 'from-dir', 'dry-run', 'accept-drop', 'report', 'config-dir']);
  const a = {};
  for (const s of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(s);
    if (!m || !known.has(m[1])) throw new Error(`不認得的參數：${s}`);
    a[m[1]] = m[2] === undefined ? true : m[2];
  }
  for (const k of ['out', 'from-dir', 'accept-drop', 'report', 'config-dir']) if (a[k] === true || a[k] === '') throw new Error(`--${k} 需要一個值`);
  const dryRun = a['dry-run'] !== undefined ? a['dry-run'] === true || a['dry-run'] === 'true' : /^(1|true)$/i.test(env.GEO_DRY_RUN || '');
  const acceptRaw = (a['accept-drop'] ?? env.GEO_ACCEPT_DROP ?? '').trim();
  if (acceptRaw && !/^[a-z0-9-]+(,[a-z0-9-]+)*$/.test(acceptRaw)) throw new Error('--accept-drop（或 GEO_ACCEPT_DROP）的格式必須是用逗號分隔的通路 id');
  return {
    outDir: a.out ? resolve(process.cwd(), a.out) : join(root, 'data/geo'),
    fromDir: a['from-dir'] ? resolve(process.cwd(), a['from-dir']) : null,
    dryRun,
    acceptDrop: acceptRaw ? acceptRaw.split(',') : [],
    report: a.report ? resolve(process.cwd(), a.report) : null,
    configDir: a['config-dir'] ? resolve(process.cwd(), a['config-dir']) : join(root, 'data/geo'),
  };
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

export async function main(argv = process.argv.slice(2), env = process.env, hooks = {}) {
  const log = hooks.log || console.log;
  const args = parseArgs(argv, env);
  const today = env.BUILD_DATE || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('BUILD_DATE 必須是 YYYY-MM-DD');

  // 1. 設定檔
  const brandsDoc = readJson(join(args.configDir, 'brands.json'));
  const channels = readJson(join(root, 'data/channels.json')).channels;
  const overrides = existsSync(join(args.configDir, 'overrides.json')) ? readJson(join(args.configDir, 'overrides.json')) : { v: 1, exclude: [], assign: [], add: [] };
  const cfgErrors = [...validateBrands(brandsDoc, channels), ...validateOverrides(overrides, brandsDoc.brands || [])];
  if (cfgErrors.length) throw new Error(`設定檔有誤：\n  ${cfgErrors.slice(0, 20).join('\n  ')}`);
  const brands = brandsDoc.brands;
  const known = new Set(brands.map((b) => b.channel));
  for (const ch of args.acceptDrop) if (!known.has(ch)) throw new Error(`--accept-drop 指定的通路不在對照表：${ch}`);
  log(`店點管線 ${today}：${brands.length} 個通路、${BATCHES.length} 批查詢；輸出到 ${args.outDir}${args.dryRun ? '（dry-run）' : ''}`);

  // 2. 取得資料
  let batches;
  let mode;
  if (args.fromDir) {
    mode = `離線重播（${args.fromDir}）`;
    log(`模式：離線重播，讀 ${args.fromDir}`);
    batches = readBatchesFromDir(args.fromDir, log);
  } else {
    const urls = parseUrls(env.OVERPASS_URLS);
    const list = urls.length ? urls : DEFAULT_URLS;
    const budget = Number(env.OVERPASS_BUDGET_S || 1200);
    if (!(budget >= 30 && budget <= 7200)) throw new Error('OVERPASS_BUDGET_S 必須是 30 到 7200 的數字');
    const ua = userAgent(env.OVERPASS_CONTACT);
    mode = `連線（${list.map(host).join('、')}）`;
    log(`模式：連線。端點：${list.join('、')}；User-Agent：${ua}；時間預算 ${budget} 秒`);
    batches = await fetchAll(brands, { urls: list, ua, budgetMs: budget * 1000, log, ...(hooks.net || {}) });
  }
  const failedBatches = BATCHES.filter((b) => !batches[b.id].ok).map((b) => b.id);
  const stale = BATCHES.filter((b) => batches[b.id].stale).map((b) => b.id);
  // 示範資料的標記看成功的批次；這一輪一批都沒成功時無從判斷，稍後沿用上一份快照的標記
  const anyOk = failedBatches.length < BATCHES.length;
  let fixture = BATCHES.some((b) => batches[b.id].fixture === true);
  const bases = BATCHES.map((b) => batches[b.id].osmBase).filter(Boolean).sort();
  const osmBase = bases.length ? bases[0] : null; // 各批裡最舊的那個時間：快照的資料至少有這麼新

  // 3. 比對
  // 各批的元素合在一起比對（同一個元素被兩批查到只算一次）；「沒比對到」的統計則記在每一個查到它的批次底下
  const elements = [];
  const batchesOf = new Map();
  for (const b of BATCHES) {
    for (const el of batches[b.id].elements) {
      const ref = osmRef(el);
      if (!ref) continue;
      if (!batchesOf.has(ref)) { batchesOf.set(ref, []); elements.push(el); }
      if (!batchesOf.get(ref).includes(b.id)) batchesOf.get(ref).push(b.id);
    }
  }
  const unmatchedByBatch = new Map();
  const result = toPlaces(elements, brands, overrides, {
    today,
    onUnmatched(el, label) {
      for (const id of batchesOf.get(osmRef(el)) || []) {
        if (!unmatchedByBatch.has(id)) unmatchedByBatch.set(id, new Map());
        const m = unmatchedByBatch.get(id);
        m.set(label, (m.get(label) || 0) + 1);
      }
    },
  });
  const matchedCounts = new Map();
  for (const p of result.places) matchedCounts.set(p[0], (matchedCounts.get(p[0]) || 0) + 1);
  log(`比對：${elements.length} 個元素 → ${result.places.length} 筆店點（去重後）；沒比對到 ${[...result.unmatched.values()].reduce((s, v) => s + v, 0)} 個、同時符合兩個通路 ${result.dual.length} 個、範圍外 ${result.outside.length} 個、排除 ${result.dropped.length} 個`);

  // 4. 上一份快照
  const placesFile = join(args.outDir, 'places.json');
  const metaFile = join(args.outDir, 'meta.json');
  let prev = null;
  let prevText = null;
  if (existsSync(placesFile)) {
    prevText = readFileSync(placesFile, 'utf8');
    const doc = JSON.parse(prevText);
    const errs = validatePlacesDoc(doc);
    if (errs.length) throw new Error(`現有的 ${placesFile} 格式不對，請先處理：\n  ${errs.slice(0, 5).join('\n  ')}`);
    if (!anyOk) fixture = doc.fixture;
    if (doc.fixture !== fixture) log(`上一份快照的 fixture 是 ${doc.fixture}，這一輪是 ${fixture}：不拿它當比較基準`);
    else prev = { places: doc.places, generatedAt: doc.generatedAt, meta: existsSync(metaFile) ? readJson(metaFile) : null };
  }
  const prevCounts = new Map();
  for (const p of prev ? prev.places : []) prevCounts.set(p[0], (prevCounts.get(p[0]) || 0) + 1);
  log(prev ? `上一份快照：${prev.places.length} 筆（${prev.generatedAt}）` : '沒有上一份快照：各通路用 expect 的範圍把關');

  // 5. 把關
  // 示範資料（測試用的一小塊樣本）不可能落在 expect 的範圍內：不套用那一條，其餘把關照舊
  if (fixture) log('這一輪是示範資料（fixture）：不套用 expect 的筆數範圍');
  const gateBrands = fixture ? brands.map((b) => ({ ...b, expect: [0, Number.MAX_SAFE_INTEGER] })) : brands;
  const gated = gate(prev, { places: result.places, generatedAt: today, osmBase }, gateBrands, { failedBatches, acceptDrop: args.acceptDrop });
  for (const c of gated.carried) log(`沿用 ${c.channel}：${c.reason}`);
  for (const c of gated.rejected) log(`不收 ${c.channel}：${c.reason}`);
  for (const r of gated.reasons) log(r);

  // 6. 寫檔
  let outcome;
  let changed = false;
  let code0 = 0;
  if (gated.abort) { outcome = '整次放棄，舊檔原封不動'; code0 = 2; }
  else {
    const doc = { fixture, generatedAt: today, osmBase, places: gated.places };
    const text = serialize(doc);
    const metaText = serializeMeta(gated.meta);
    // 寫檔前的自我檢查：序列化後重新解析，格式與筆數都要對
    const back = JSON.parse(text);
    const errs = [...validatePlacesDoc(back, { channelIds: known }), ...validateMeta(JSON.parse(metaText), back)];
    if (errs.length) throw new Error(`產生的快照沒有通過檢查，不寫檔：\n  ${errs.slice(0, 10).join('\n  ')}`);
    if (fixture && resolve(args.outDir) === resolve(root, 'data/geo')) throw new Error('示範資料（fixture）不可以寫進 repo 的 data/geo，請用 --out 指定其他資料夾');
    const sameMeta = existsSync(metaFile) && readFileSync(metaFile, 'utf8') === metaText;
    // 每個通路都是沿用的（這一輪什麼都沒更新）：不重寫，快照的日期才不會在沒有新資料時往前跳
    const allCarried = Object.values(gated.meta.channels).every((c) => c.carried);
    if (allCarried) outcome = '這一輪沒有任何通路更新（全部沿用上一份），不重寫';
    else if (prevText === text && sameMeta) outcome = '資料沒有變動，不重寫';
    else if (args.dryRun) outcome = `dry-run：會寫入 ${gated.places.length} 筆（沒有寫檔）`;
    else {
      mkdirSync(args.outDir, { recursive: true });
      const tmpP = `${placesFile}.tmp-${process.pid}`;
      const tmpM = `${metaFile}.tmp-${process.pid}`;
      try {
        writeFileSync(tmpP, text);
        writeFileSync(tmpM, metaText);
        // 重新讀回暫存檔再檢查一次，通過才改名取代
        const reread = JSON.parse(readFileSync(tmpP, 'utf8'));
        const rereadMeta = JSON.parse(readFileSync(tmpM, 'utf8'));
        const errs2 = [...validatePlacesDoc(reread, { channelIds: known }), ...validateMeta(rereadMeta, reread)];
        if (errs2.length || reread.places.length !== rereadMeta.total) throw new Error(`暫存檔沒有通過檢查，不取代舊檔：\n  ${errs2.slice(0, 10).join('\n  ')}`);
        renameSync(tmpP, placesFile);
        renameSync(tmpM, metaFile);
      } finally {
        rmSync(tmpP, { force: true });
        rmSync(tmpM, { force: true });
      }
      changed = true;
      outcome = `已寫入 ${gated.places.length} 筆`;
      log(`寫入 ${placesFile}（${Buffer.byteLength(text)} 位元組）與 ${metaFile}`);
    }
  }
  log(`結果：${outcome}`);

  // 7. 報告與輸出
  const needsAttention = gated.abort || gated.carried.length > 0 || gated.rejected.length > 0 || failedBatches.length > 0 || stale.length > 0;
  const report = buildReport({
    today, mode, dryRun: args.dryRun, outcome, batches, BATCHES, brands, prevCounts, prevTotal: prev ? prev.places.length : 0, matchedCounts, result, gated, unmatchedByBatch, stale, osmBase, outDir: args.outDir,
  });
  if (args.report) { writeFileSync(args.report, report); log(`報告：${args.report}`); }
  else log(`\n${report}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `needs_attention=${needsAttention}\nchanged=${changed}\naborted=${gated.abort}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${report.slice(0, 60000)}\n`);
  log(`needs_attention=${needsAttention} changed=${changed} aborted=${gated.abort}`);
  return { code: code0, outcome, changed, needsAttention, gated, result, batches };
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
