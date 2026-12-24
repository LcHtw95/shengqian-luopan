#!/usr/bin/env node
// 驗證網站實際使用的 data/site/*.json（建置前的最後一道檢查）。
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDoc } from './validate-research.mjs';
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
