#!/usr/bin/env node
// 驗證網站實際使用的 data/site/*.json（建置前的最後一道檢查）。
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDoc } from './validate-research.mjs';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (n) => JSON.parse(readFileSync(join(root, 'data/site', n), 'utf8'));
if (!existsSync(join(root, 'data/site/cards.json'))) { console.error('找不到 data/site，請先執行 npm run merge'); process.exit(1); }
const channels = read('channels.json');
const base = JSON.parse(readFileSync(join(root, 'data/channels.json'), 'utf8'));
const baseIds = new Set([...base.channels, ...base.categories].map((c) => c.id));
const newChannels = channels.channels.filter((c) => !baseIds.has(c.id));
const wrap = { cards: 'cards', accounts: 'accounts', payments: 'payments', merchants: 'merchants', invest: 'items' };
let errors = [];
for (const [kind, key] of Object.entries(wrap)) {
  const list = read(`${kind}.json`);
  errors = errors.concat(validateDoc({ kind, [key]: list, newChannels }, `data/site/${kind}.json`).map((e) => `${kind}: ${e}`));
}
// 「每張卡至少一筆回饋、必須有一般消費基本回饋」是編寫 data/catalog 時的規則；
// 合併後的資料會隨日期剔除過期紀錄（例如換期當天），這兩條不適用，否則每日建置會在換期日中斷。
errors = errors.filter((e) => !/rewards: (至少一筆|缺少 cat-general 基本回饋)|tiers: 至少一筆/.test(e));
if (errors.length) { console.error(errors.slice(0, 50).join('\n')); console.error(`\n${errors.length} 個錯誤`); process.exit(1); }
// 合併報告中需要人工整理的項目：不擋建置，但要在檢查輸出中看得到
if (existsSync(join(root, 'data/site/merge-report.json'))) {
  const report = read('merge-report.json');
  const dups = (report.dropped || []).filter((d) => d.includes('：重複'));
  if (dups.length) console.error(`提醒：合併時有 ${dups.length} 筆重複的 id 未採用，請整理 data/catalog：\n  ${dups.join('\n  ')}`);
  const inferred = report.inferredDurations || [];
  if (inferred.length) console.error(`提醒：有 ${inferred.length} 筆級距的優惠月數是由條件文字推得，請在 data/catalog 明填 durationMonths：${inferred.map((d) => `${d.account} ${d.rate}% → ${d.months} 個月`).join('、')}`);
}
console.log('data/site 驗證通過');
