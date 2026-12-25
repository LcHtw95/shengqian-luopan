#!/usr/bin/env node
// 驗證網站實際使用的 data/site/*.json（建置前的最後一道檢查）。
// 另外檢查店點資料（data/geo/，檔案存在才檢查）與根目錄的 map.config.json、game.config.json。
// 店點快照與管線產生的地名表有問題時預設只印警告、不改變結束碼（這支腳本排在每日重建的建置前面，
// 地圖資料的問題不能擋住整站更新；建置會自己決定不輸出地圖）。GEO_STRICT=1 時才算失敗。
// 店家活動的合併輸出（data/site/promos.json，檔案存在才檢查）比照辦理：有問題時預設只印警告，PROMOS_STRICT=1 時才算失敗。
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDoc, validatePromoSite, payOnlyIssues } from './validate-research.mjs';
import { validatePlaces, checkBrands, validateOverrides, validateAreas } from './geo-match.mjs';
import { loadSiteConfig } from './site-config.mjs';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// DATA_DIR：測試時指向另一份資料夾（預設 data）
const dataDir = resolve(root, process.env.DATA_DIR || 'data');
const read = (n) => JSON.parse(readFileSync(join(dataDir, 'site', n), 'utf8'));
if (!existsSync(join(dataDir, 'site/cards.json'))) { console.error('找不到 data/site，請先執行 npm run merge'); process.exit(1); }
const channels = read('channels.json');
const base = JSON.parse(readFileSync(join(dataDir, 'channels.json'), 'utf8'));
const baseIds = new Set([...base.channels, ...base.categories].map((c) => c.id));
const newChannels = channels.channels.filter((c) => !baseIds.has(c.id));
const wrap = { cards: 'cards', accounts: 'accounts', payments: 'payments', merchants: 'merchants', invest: 'items' };
let errors = [];
for (const [kind, key] of Object.entries(wrap)) {
  const list = read(`${kind}.json`);
  errors = errors.concat(validateDoc({ kind, [key]: list, newChannels }, `data/site/${kind}.json`).map((e) => `${kind}: ${e}`));
}
// 通路與類別的 id 會變成網址路徑與 HTML 屬性：分類表本身（不只各資料檔的 newChannels）也要檢查
const ID = /^[a-z0-9][a-z0-9-]*$/;
for (const [label, doc] of [['data/channels.json', base], ['data/site/channels.json', channels]]) {
  const cats = new Set((doc.categories || []).map((c) => c.id));
  for (const c of doc.categories || []) {
    if (typeof c.id !== 'string' || !ID.test(c.id)) errors.push(`${label}: 類別 id 格式錯誤 ${JSON.stringify(c.id)}`);
    if (typeof c.name !== 'string' || !c.name.trim()) errors.push(`${label}: 類別 ${c.id} 缺少名稱`);
    for (const f of c.fallback || []) if (!cats.has(f)) errors.push(`${label}: 類別 ${c.id} 的回退類別不存在 ${JSON.stringify(f)}`);
  }
  for (const c of doc.channels || []) {
    if (typeof c.id !== 'string' || !ID.test(c.id)) errors.push(`${label}: 通路 id 格式錯誤 ${JSON.stringify(c.id)}`);
    if (typeof c.name !== 'string' || !c.name.trim()) errors.push(`${label}: 通路 ${c.id} 缺少名稱`);
    if (!cats.has(c.category)) errors.push(`${label}: 通路 ${c.id} 的類別不存在 ${JSON.stringify(c.category)}`);
    if (c.aliases !== undefined && !(Array.isArray(c.aliases) && c.aliases.every((a) => typeof a === 'string'))) errors.push(`${label}: 通路 ${c.id} 的 aliases 必須是字串陣列`);
    payOnlyIssues(c, `${label}: 通路 ${c.id}`, (p, m) => errors.push(`${p} ${m}`));
  }
}
// 來源監看的結果檔（程式寫入）也會被建置讀取並顯示在關於頁：數字必須是數字、日期必須是日期、網址必須是 https
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v) => typeof v === 'string' && DAY.test(v) && !Number.isNaN(Date.parse(v));
const readOpt = (n) => (existsSync(join(dataDir, n)) ? JSON.parse(readFileSync(join(dataDir, n), 'utf8')) : null);
const fresh = readOpt('freshness.json');
if (fresh) {
  if (!isDay(fresh.generatedAt)) errors.push('data/freshness.json: generatedAt 必須是 YYYY-MM-DD');
  for (const k of ['oldestVerifiedAt', 'newestVerifiedAt']) if (fresh[k] != null && !isDay(fresh[k])) errors.push(`data/freshness.json: ${k} 必須是 YYYY-MM-DD 或 null`);
  for (const [k, v] of Object.entries(fresh.counts || {})) if (!(Number.isInteger(v) && v >= 0)) errors.push(`data/freshness.json: counts.${k} 必須是非負整數`);
  for (const [i, c] of (fresh.changed || []).entries()) {
    if (typeof c.url !== 'string' || !/^https:\/\/\S+$/.test(c.url)) errors.push(`data/freshness.json: changed[${i}].url 必須是 https 網址`);
    if (!isDay(c.changedAt)) errors.push(`data/freshness.json: changed[${i}].changedAt 必須是 YYYY-MM-DD`);
  }
}
const state = readOpt('source-state.json');
if (state) {
  for (const [url, v] of Object.entries(state)) {
    if (!/^https:\/\/\S+$/.test(url)) errors.push(`data/source-state.json: 網址必須是 https：${url.slice(0, 60)}`);
    if (v.checkedAt != null && !isDay(v.checkedAt)) errors.push(`data/source-state.json: ${url.slice(0, 60)} 的 checkedAt 必須是 YYYY-MM-DD`);
    if (v.changedAt != null && !isDay(v.changedAt)) errors.push(`data/source-state.json: ${url.slice(0, 60)} 的 changedAt 必須是 YYYY-MM-DD`);
    if (v.okAt != null && !isDay(v.okAt)) errors.push(`data/source-state.json: ${url.slice(0, 60)} 的 okAt 必須是 YYYY-MM-DD`);
  }
}
// ---------- 店點資料與設定檔 ----------
const geoDir = resolve(root, process.env.GEO_DIR || join(dataDir, 'geo'));
const GEO_STRICT = process.env.GEO_STRICT === '1';
/** 檔案不存在回傳 undefined；不是合法 JSON 回傳 null。 */
const readGeo = (n) => { const p = join(geoDir, n); if (!existsSync(p)) return undefined; try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const geoErrors = []; // 人工維護的檔：錯了要修，算失敗
const geoSoft = [];   // 管線產生的檔（OpenStreetMap 衍生資料）：預設只警告
const geoWarnings = [];
{
  const places = readGeo('places.json');
  if (places === null) geoSoft.push('places.json: 不是合法的 JSON');
  else if (places !== undefined) {
    if (places.fixture !== false) geoSoft.push('places.json: fixture 必須是 false（示範資料不能放進 data/geo）');
    const meta = readGeo('meta.json');
    const r = validatePlaces(places, { channels: channels.channels, ...(meta ? { meta } : {}) });
    geoSoft.push(...r.errors);
    geoWarnings.push(...r.warnings);
  }
  const brands = readGeo('brands.json');
  if (brands === null) geoErrors.push('brands.json: 不是合法的 JSON');
  else if (brands !== undefined) {
    const r = checkBrands(brands, channels.channels);
    geoErrors.push(...r.errors);
    geoWarnings.push(...r.warnings);
  }
  const overrides = readGeo('overrides.json');
  if (overrides === null) geoErrors.push('overrides.json: 不是合法的 JSON');
  else if (overrides !== undefined) geoErrors.push(...validateOverrides(overrides, brands && Array.isArray(brands.brands) ? brands.brands : undefined));
  const seed = readGeo('areas.seed.json');
  if (seed === null) geoErrors.push('areas.seed.json: 不是合法的 JSON');
  else if (seed !== undefined) geoErrors.push(...validateAreas(seed, { label: 'areas.seed.json' }));
  const areas = readGeo('areas.json');
  if (areas === null) geoSoft.push('areas.json: 不是合法的 JSON');
  else if (areas !== undefined) geoSoft.push(...validateAreas(areas, { label: 'areas.json' }));
}
errors = errors.concat(geoErrors.map((e) => `店點資料：${e}`));
if (GEO_STRICT) errors = errors.concat(geoSoft.map((e) => `店點資料：${e}`));
else if (geoSoft.length) {
  console.error(`店點資料：有 ${geoSoft.length} 個問題（只是警告，不擋建置；問題超過門檻時建置不會輸出地圖。設定 GEO_STRICT=1 會改成失敗）：\n  ${geoSoft.slice(0, 10).join('\n  ')}${geoSoft.length > 10 ? `\n  （另有 ${geoSoft.length - 10} 項）` : ''}`);
}
if (geoWarnings.length) console.error(`店點資料：提醒 ${geoWarnings.length} 項（不擋建置）：\n  ${geoWarnings.slice(0, 20).join('\n  ')}`);
// ---------- 店家活動 ----------
// 檔案不存在視為店家活動關閉，通過。所有日期一律和檔內的 builtFor 比，不讀時鐘：
// 主線上的檔（每天由排程提交）不會因為隔了幾天才檢查就自己變成不合格。
const PROMOS_STRICT = process.env.PROMOS_STRICT === '1';
const promoIssues = [];
if (existsSync(join(dataDir, 'site/promos.json'))) {
  let site = null;
  try { site = read('promos.json'); } catch { promoIssues.push('data/site/promos.json: 不是合法的 JSON'); }
  if (site !== null) promoIssues.push(...validatePromoSite(site, { siteChannels: channels.channels }));
  // 合併時發現資料、設定檔或狀態檔有問題而把店家活動整個關閉的情況，也要在這裡看得到
  if (existsSync(join(dataDir, 'site/merge-report.json'))) {
    try { for (const m of read('merge-report.json').promos?.problems || []) promoIssues.push(`合併時的問題：${m}`); } catch { /* 合併報告壞掉由下面的提醒處理 */ }
  }
}
if (PROMOS_STRICT) errors = errors.concat(promoIssues.map((e) => `店家活動：${e}`));
else if (promoIssues.length) {
  console.error(`店家活動：有 ${promoIssues.length} 個問題（只是警告，不擋建置；建置會把店家活動當成關閉。設定 PROMOS_STRICT=1 會改成失敗）：\n  ${promoIssues.slice(0, 10).join('\n  ')}${promoIssues.length > 10 ? `\n  （另有 ${promoIssues.length - 10} 項）` : ''}`);
}
// 根目錄的設定檔決定內容安全政策放寬到哪個網域、以及要不要詢問記錄進度：格式不對一律算失敗
try { loadSiteConfig(root, process.env); } catch (e) { errors.push(e.message); }

// 「每張卡至少一筆回饋、必須有一般消費基本回饋」是編寫 data/catalog 時的規則；
// 合併後的資料會隨日期剔除過期紀錄（例如換期當天），這兩條不適用，否則每日建置會在換期日中斷。
errors = errors.filter((e) => !/rewards: (至少一筆|缺少 cat-general 基本回饋)|tiers: 至少一筆/.test(e));
if (errors.length) { console.error(errors.slice(0, 50).join('\n')); console.error(`\n${errors.length} 個錯誤`); process.exit(1); }
// 合併報告中需要人工整理的項目：不擋建置，但要在檢查輸出中看得到
if (existsSync(join(dataDir, 'site/merge-report.json'))) {
  const report = read('merge-report.json');
  const dups = (report.dropped || []).filter((d) => d.includes('：重複'));
  if (dups.length) console.error(`提醒：合併時有 ${dups.length} 筆重複的 id 未採用，請整理 data/catalog：\n  ${dups.join('\n  ')}`);
  const inferred = report.inferredDurations || [];
  if (inferred.length) console.error(`提醒：有 ${inferred.length} 筆級距的優惠月數是由條件文字推得，請在 data/catalog 明填 durationMonths：${inferred.map((d) => `${d.account} ${d.rate}% → ${d.months} 個月`).join('、')}`);
}
console.log('data/site 驗證通過');
