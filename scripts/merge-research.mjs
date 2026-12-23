#!/usr/bin/env node
// 把 data/catalog/*.json（唯一的資料來源）合併成網站使用的 data/site/*.json。
// 規則：只採用通過 schema 驗證的檔案；標示 verified:false 的檔案信心降一級；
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
const keys = [...new Set(files.map((f) => f.replace(/\.(verified|final)\.json$|\.json$/, '')))].sort();
// 整理版（final）必須與查核版（verified）的事實欄位完全一致，否則退回查核版
const FACT = ['id', 'rate', 'baseRate', 'minSpend', 'audience', 'needRegistration', 'validFrom', 'validUntil', 'from', 'upTo', 'value', 'asOf'];
function factSig(doc) {
  const out = [];
  const rec = (r) => { if (!r || typeof r !== 'object') return; out.push(FACT.map((k) => JSON.stringify(r[k] ?? null)).join('|') + '|' + JSON.stringify(r.channels ?? null) + '|' + JSON.stringify(r.cap ? [r.cap.type, r.cap.amount ?? null, r.cap.period ?? null] : null) + '|' + JSON.stringify(r.source ? [r.source.url, r.source.method, r.source.confidence, r.source.verifiedAt] : null)); };
  for (const c of doc.cards || []) { out.push('card:' + c.id); (c.rewards || []).forEach(rec); }
  for (const c of doc.payments || []) { out.push('pay:' + c.id); (c.rewards || []).forEach(rec); }
  for (const c of doc.accounts || []) { out.push('acct:' + c.id); (c.tiers || []).forEach(rec); }
  for (const c of doc.merchants || []) { out.push('mer:' + c.channelId); (c.tips || []).forEach(rec); }
  for (const c of doc.items || []) { out.push('item:' + c.id); (c.facts || []).forEach(rec); }
  return out.join('\n');
}
const channelsDoc = JSON.parse(readFileSync(join(root, 'data/channels.json'), 'utf8'));
const chanIds = new Set([...channelsDoc.channels.map((c) => c.id), ...channelsDoc.categories.map((c) => c.id)]);

const out = { cards: [], accounts: [], payments: [], merchants: [], invest: [] };
const report = { today, sources: [], dropped: [], blockedHosts: new Set() };
const seen = { cards: new Set(), accounts: new Set(), payments: new Set(), merchants: new Set(), invest: new Set(), rewards: new Set() };
const expired = (r) => r.validUntil && r.validUntil < today;
// 由條件文字推得短期優惠的月數（官方多以「開戶後 N 個月」表示）；推不出來就不設限
function durationFromText(text, audience) {
  const t = text || '';
  let m;
  if ((m = t.match(/(?:只給|只有|享|起算?|起|適用|給)\s*(\d+)\s*個月/)) || (m = t.match(/(\d+)\s*個月(?:適用|優利|優惠|階梯)/))) return Number(m[1]);
  if ((m = t.match(/起算\s*(\d+)\s*天/))) return Math.max(1, Math.round(Number(m[1]) / 30));
  if (audience === "new" && /至次月底/.test(t)) return 2;
  return null;
}
const downgrade = (s) => { if (s && s.confidence === 'high') s.confidence = 'medium'; if (s) s.unverified = true; };

// data/catalog/<領域>.json 是唯一的資料來源（日後更新只改這裡）。
// data/research/ 是首次蒐集、查核、整理的原始紀錄；執行 --consolidate 會從中挑出每個領域最可信的版本寫進 catalog。
const catalogDir = join(root, 'data/catalog');
const consolidate = process.argv.includes('--consolidate');
const useCatalog = !consolidate && existsSync(catalogDir) && readdirSync(catalogDir).some((f) => f.endsWith('.json'));
if (consolidate) mkdirSync(catalogDir, { recursive: true });
const keyList = useCatalog ? readdirSync(catalogDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort() : keys;

for (const key of keyList) {
  let verified = useCatalog ? true : existsSync(join(dir, `${key}.verified.json`));
  let file = useCatalog ? join(catalogDir, `${key}.json`) : join(dir, verified ? `${key}.verified.json` : `${key}.json`);
  let doc;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { report.sources.push({ key, verified, status: 'JSON 解析失敗：' + e.message }); continue; }
  let polished = false;
  if (useCatalog) { verified = doc.verified !== false; polished = !!doc.polished; }
  if (!useCatalog && verified && existsSync(join(dir, `${key}.final.json`))) {
    try {
      const fin = JSON.parse(readFileSync(join(dir, `${key}.final.json`), 'utf8'));
      if (validateDoc(fin).length) report.dropped.push(`${key}.final.json：schema 驗證失敗，改用查核版`);
      else if (factSig(fin) !== factSig(doc)) report.dropped.push(`${key}.final.json：事實欄位與查核版不一致，改用查核版`);
      else { doc = fin; polished = true; }
    } catch (e) { report.dropped.push(`${key}.final.json：JSON 解析失敗，改用查核版`); }
  }
  const errors = validateDoc(doc);
  if (errors.length) { report.sources.push({ key, verified, status: `schema 驗證失敗（${errors.length}）`, errors: errors.slice(0, 8) }); continue; }
  if (consolidate) { writeFileSync(join(catalogDir, `${key}.json`), JSON.stringify({ ...doc, verified, polished }, null, 1) + '\n'); console.log(`catalog/${key}.json ← ${verified ? (polished ? '整理版' : '查核版') : '蒐集版（未查核）'}`); continue; }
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
      const lastUntil = (c.rewards || []).map((r) => r.validUntil).filter(Boolean).sort().pop() || null;
      c.rewards = cleanRewards(c.rewards, c.id);
      // 收錄的回饋全數到期時保留卡片頁並標示「更新中」，避免整張卡在換期當天消失
      if (!c.rewards.length) { c.pendingRefresh = lastUntil || today; report.dropped.push(`card ${c.id}：收錄的回饋都已到期（${lastUntil}），卡片頁標示更新中`); }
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
      let prev = null;
      for (const t of a.tiers) {
        if (t.durationMonths == null) {
          const d = durationFromText(t.condition, t.audience);
          if (d) t.durationMonths = d;
          else if (/^同上/.test(t.condition || '') && prev?.durationMonths) t.durationMonths = prev.durationMonths;
          else if (prev && prev.durationMonths && t.audience === 'new' && prev.audience === 'new' && t.condition && prev.condition && t.condition.slice(0, 24) === prev.condition.slice(0, 24)) t.durationMonths = prev.durationMonths;
        }
        prev = t;
      }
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
  report.sources.push({ key, kind: doc.kind, verified, polished, status: 'ok', kept, dropped });
}

if (consolidate) process.exit(0);

// 人工覆寫：data/overrides.json 以回饋 id 為鍵，只允許收窄適用範圍（channels、excludeChannels），每筆須附理由
const ovFile = join(root, 'data/overrides.json');
report.overrides = { applied: 0, unused: [] };
if (existsSync(ovFile)) {
  const ov = JSON.parse(readFileSync(ovFile, 'utf8')).rewards || {};
  const used = new Set();
  for (const list of Object.values(out)) for (const owner of list) for (const r of owner.rewards || []) {
    const o = ov[r.id];
    if (!o) continue;
    used.add(r.id);
    for (const f of ['channels', 'excludeChannels']) {
      if (!o[f]) continue;
      const bad = o[f].filter((id) => !chanIds.has(id) && !channelsDoc.categories.some((c) => c.id === id));
      if (bad.length) throw new Error(`overrides.json ${r.id}.${f} 含未知通路：${bad.join(', ')}`);
      r[f] = f === 'excludeChannels' ? [...new Set([...(r.excludeChannels || []), ...o[f]])] : o[f];
    }
    if (r.excludeChannels) r.excludeChannels = r.excludeChannels.filter((id) => !r.channels.includes(id));
    report.overrides.applied++;
  }
  report.overrides.unused = Object.keys(ov).filter((id) => !used.has(id));
  if (report.overrides.unused.length) console.error(`提醒：data/overrides.json 有 ${report.overrides.unused.length} 筆對不到資料（可能已過期或改名）：${report.overrides.unused.join('、')}`);
}

writeFileSync(join(outDir, 'channels.json'), JSON.stringify(channelsDoc, null, 1));
for (const k of Object.keys(out)) writeFileSync(join(outDir, `${k}.json`), JSON.stringify(out[k], null, 1));
report.blockedHosts = [...report.blockedHosts].sort();
report.counts = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length]));
writeFileSync(join(outDir, 'merge-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ counts: report.counts, sources: report.sources.map((s) => `${s.key}:${s.verified ? 'V' : 'U'}${s.polished ? 'P' : ''}:${s.status}:${s.kept ?? '-'}`), dropped: report.dropped.length, blockedHosts: report.blockedHosts }, null, 1));
