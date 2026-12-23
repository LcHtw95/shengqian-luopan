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
console.log('data/site 驗證通過');
