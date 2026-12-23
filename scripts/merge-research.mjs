#!/usr/bin/env node
// 把 data/research/*.verified.json 合併成網站使用的 data/site/*.json。
// 規則：只採用通過 schema 驗證的檔案；有 .verified 版就用查核版，否則用蒐集版並把信心降一級；
// 已過期的紀錄不收；重複 id 以先出現者為準。
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDoc } from './validate-research.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'data/research');
const outDir = join(root, 'data/site');
mkdirSync(outDir, { recursive: true });
const today = process.env.BUILD_DATE || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
const keys = [...new Set(files.map((f) => f.replace(/\.verified\.json$|\.json$/, '')))].sort();
const channelsDoc = JSON.parse(readFileSync(join(root, 'data/channels.json'), 'utf8'));
const chanIds = new Set([...channelsDoc.channels.map((c) => c.id), ...channelsDoc.categories.map((c) => c.id)]);

const out = { cards: [], accounts: [], payments: [], merchants: [], invest: [] };
const report = { today, sources: [], dropped: [], blockedHosts: new Set() };
const seen = { cards: new Set(), accounts: new Set(), payments: new Set(), merchants: new Set(), invest: new Set(), rewards: new Set() };
const expired = (r) => r.validUntil && r.validUntil < today;
const downgrade = (s) => { if (s && s.confidence === 'high') s.confidence = 'medium'; if (s) s.unverified = true; };

for (const key of keys) {
  const verified = existsSync(join(dir, `${key}.verified.json`));
  const file = join(dir, verified ? `${key}.verified.json` : `${key}.json`);
  let doc;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { report.sources.push({ key, verified, status: 'JSON 解析失敗：' + e.message }); continue; }
  const errors = validateDoc(doc);
  if (errors.length) { report.sources.push({ key, verified, status: `schema 驗證失敗（${errors.length}）`, errors: errors.slice(0, 8) }); continue; }
  for (const h of doc.blockedHosts || []) report.blockedHosts.add(h);
  for (const n of doc.newChannels || []) {
    if (!chanIds.has(n.id)) { channelsDoc.channels.push({ id: n.id, name: n.name, category: n.category, kind: n.kind || 'both', aliases: n.aliases || [] }); chanIds.add(n.id); }
  }
  let kept = 0, dropped = 0;
  const cleanRewards = (list, ownerId) => (list || []).filter((r) => {
    if (expired(r)) { dropped++; report.dropped.push(`${ownerId}/${r.id}：已過期（${r.validUntil}）`); return false; }
    if (seen.rewards.has(r.id)) { dropped++; report.dropped.push(`${ownerId}/${r.id}：id 重複`); return false; }
    seen.rewards.add(r.id);
    if (!verified) downgrade(r.source);
    kept++;
    return true;
  });
  if (doc.kind === 'cards') {
    for (const c of doc.cards) {
      if (seen.cards.has(c.id)) { report.dropped.push(`card ${c.id}：重複`); continue; }
      c.rewards = cleanRewards(c.rewards, c.id);
      if (!c.rewards.length) { report.dropped.push(`card ${c.id}：沒有現行回饋`); continue; }
      seen.cards.add(c.id); c.sourceKey = key; out.cards.push(c);
    }
  } else if (doc.kind === 'payments') {
    for (const p of doc.payments) {
      if (seen.payments.has(p.id)) continue;
      p.rewards = cleanRewards(p.rewards, p.id);
      seen.payments.add(p.id); out.payments.push(p);
    }
  } else if (doc.kind === 'accounts') {
    for (const a of doc.accounts) {
      if (seen.accounts.has(a.id)) continue;
      a.tiers = (a.tiers || []).filter((t) => { if (expired(t)) { dropped++; report.dropped.push(`account ${a.id}：級距已過期（${t.validUntil}）`); return false; } if (!verified) downgrade(t.source); kept++; return true; });
      if (!a.tiers.length) { report.dropped.push(`account ${a.id}：沒有現行利率`); continue; }
      seen.accounts.add(a.id); out.accounts.push(a);
    }
  } else if (doc.kind === 'merchants') {
    for (const m of doc.merchants) {
      if (seen.merchants.has(m.channelId)) continue;
      m.tips = (m.tips || []).filter((t) => { if (expired(t)) { dropped++; return false; } if (!verified) downgrade(t.source); kept++; return true; });
      seen.merchants.add(m.channelId); out.merchants.push(m);
    }
  } else if (doc.kind === 'invest') {
    for (const it of doc.items) {
      if (seen.invest.has(it.id)) continue;
      for (const f of it.facts || []) { if (!verified) downgrade(f.source); kept++; }
      seen.invest.add(it.id); out.invest.push(it);
    }
  }
  report.sources.push({ key, kind: doc.kind, verified, status: 'ok', kept, dropped });
}

writeFileSync(join(outDir, 'channels.json'), JSON.stringify(channelsDoc, null, 1));
for (const k of Object.keys(out)) writeFileSync(join(outDir, `${k}.json`), JSON.stringify(out[k], null, 1));
report.blockedHosts = [...report.blockedHosts].sort();
report.counts = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length]));
writeFileSync(join(outDir, 'merge-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ counts: report.counts, sources: report.sources.map((s) => `${s.key}:${s.verified ? 'V' : 'U'}:${s.status}:${s.kept ?? '-'}`), dropped: report.dropped.length, blockedHosts: report.blockedHosts }, null, 1));
