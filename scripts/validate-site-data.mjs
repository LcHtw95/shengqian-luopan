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
if (errors.length) { console.error(errors.slice(0, 50).join('\n')); console.error(`\n${errors.length} 個錯誤`); process.exit(1); }
console.log('data/site 驗證通過');
