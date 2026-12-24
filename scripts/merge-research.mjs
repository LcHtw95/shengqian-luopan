#!/usr/bin/env node
// 把 data/catalog/*.json（唯一的資料來源）合併成網站使用的 data/site/*.json。
// 規則：只採用通過 schema 驗證的檔案；標示 verified:false 的檔案信心降一級；
// 已過期的紀錄不收；同一個 id 出現在多個檔案時以已查核的檔案為準（同為已查核或未查核時取檔名在前者），
// 被捨棄的重複紀錄一律寫進 merge-report.json。
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDoc } from './validate-research.mjs';
import { durationFromText } from './duration.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'data/research');
const outDir = join(root, 'data/site');
mkdirSync(outDir, { recursive: true });
const today = process.env.BUILD_DATE || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

// data/research 只供追溯，可能已被移除；只有在沒有 data/catalog 或執行 --consolidate 時才會用到
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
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
const report = { today, sources: [], dropped: [], inferredDurations: [], blockedHosts: new Set() };
const seen = { cards: new Set(), accounts: new Set(), payments: new Set(), merchants: new Set(), invest: new Set(), rewards: new Set() };
const expired = (r) => r.validUntil && r.validUntil < today;
const downgrade = (s) => { if (s && s.confidence === 'high') s.confidence = 'medium'; if (s) s.unverified = true; };

// data/catalog/<領域>.json 是唯一的資料來源（日後更新只改這裡）。
// data/research/ 是首次蒐集、查核、整理的原始紀錄；執行 --consolidate 會從中挑出每個領域最可信的版本寫進 catalog。
const catalogDir = join(root, 'data/catalog');
const consolidate = process.argv.includes('--consolidate');
const useCatalog = !consolidate && existsSync(catalogDir) && readdirSync(catalogDir).some((f) => f.endsWith('.json'));
if (consolidate) mkdirSync(catalogDir, { recursive: true });
const keyList = useCatalog ? readdirSync(catalogDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort() : keys;
if (!keyList.length) { console.error('找不到任何資料檔：data/catalog 沒有 .json 檔（data/research 也沒有可用的原始紀錄），無法合併'); process.exit(1); }

// 處理順序：已查核的檔案優先，重複 id 才會留下查核過的那一筆；輸出順序稍後還原成檔名字母序
const isVerified = (key) => {
  if (!useCatalog) return existsSync(join(dir, `${key}.verified.json`));
  try { return JSON.parse(readFileSync(join(catalogDir, `${key}.json`), 'utf8')).verified !== false; } catch { return true; }
};
const verifiedOf = new Map(keyList.map((k) => [k, isVerified(k)]));
const processOrder = [...keyList].sort((a, b) => (verifiedOf.get(b) - verifiedOf.get(a)) || keyList.indexOf(a) - keyList.indexOf(b));
const keyOf = new Map(); // 每筆輸出紀錄來自哪個檔案
const addedChannels = []; // 各檔 newChannels 增列的通路
const dup = (label, id, key) => report.dropped.push(`${label} ${id}：重複（${key}.json 的這筆未採用；已查核的檔案優先，其次取檔名在前者）`);

for (const key of processOrder) {
  let verified = useCatalog ? true : existsSync(join(dir, `${key}.verified.json`));
  let file = useCatalog ? join(catalogDir, `${key}.json`) : join(dir, verified ? `${key}.verified.json` : `${key}.json`);
  let doc;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { report.sources.push({ key, verified, status: 'JSON 解析失敗：' + e.message }); continue; }
  let polished = false;
  if (useCatalog) { verified = doc.verified !== false; polished = !!doc.polished; }
  if (!useCatalog && verified && existsSync(join(dir, `${key}.final.json`))) {
    try {
      const fin = JSON.parse(readFileSync(join(dir, `${key}.final.json`), 'utf8'));
      if (validateDoc(fin, '', { legacy: true }).length) report.dropped.push(`${key}.final.json：schema 驗證失敗，改用查核版`);
      else if (factSig(fin) !== factSig(doc)) report.dropped.push(`${key}.final.json：事實欄位與查核版不一致，改用查核版`);
      else { doc = fin; polished = true; }
    } catch (e) { report.dropped.push(`${key}.final.json：JSON 解析失敗，改用查核版`); }
  }
  const errors = validateDoc(doc, file, { legacy: !useCatalog });
  if (errors.length) { report.sources.push({ key, verified, status: `schema 驗證失敗（${errors.length}）`, errors: errors.slice(0, 8) }); continue; }
  if (consolidate) { writeFileSync(join(catalogDir, `${key}.json`), JSON.stringify({ ...doc, verified, polished }, null, 1) + '\n'); console.log(`catalog/${key}.json ← ${verified ? (polished ? '整理版' : '查核版') : '蒐集版（未查核）'}`); continue; }
  for (const h of doc.blockedHosts || []) report.blockedHosts.add(h);
  for (const n of doc.newChannels || []) {
    if (!chanIds.has(n.id)) { const ch = { id: n.id, name: n.name, category: n.category, kind: n.kind || 'both', aliases: n.aliases || [] }; keyOf.set(ch, key); addedChannels.push(ch); chanIds.add(n.id); }
  }
  let kept = 0, dropped = 0;
  // gone：剔除的過期紀錄只留到期日與適用通路，寫在該筆資料的 expired 欄位。
  // 建置時用來判斷「這一頁的內容在哪一天因為優惠到期而改變」（sitemap 的 lastmod），不顯示在網站上。
  const goneOf = (r) => ({ validUntil: r.validUntil, ...(r.channels ? { channels: r.channels } : {}), ...(r.excludeChannels?.length ? { excludeChannels: r.excludeChannels } : {}) });
  const cleanRewards = (list, ownerId, gone) => (list || []).filter((r) => {
    if (expired(r)) { dropped++; gone.push(goneOf(r)); report.dropped.push(`${ownerId}/${r.id}：已過期（${r.validUntil}）`); return false; }
    if (seen.rewards.has(r.id)) { dropped++; dup('reward', `${ownerId}/${r.id}`, key); return false; }
    seen.rewards.add(r.id);
    if (!verified) downgrade(r.source);
    kept++;
    return true;
  });
  if (doc.kind === 'cards') {
    for (const c of doc.cards) {
      if (seen.cards.has(c.id)) { dup('card', c.id, key); continue; }
      const lastUntil = (c.rewards || []).map((r) => r.validUntil).filter(Boolean).sort().pop() || null;
      const gone = [];
      c.rewards = cleanRewards(c.rewards, c.id, gone);
      if (gone.length) c.expired = gone;
      // 收錄的回饋全數到期時保留卡片頁並標示「更新中」，避免整張卡在換期當天消失
      if (!c.rewards.length) { c.pendingRefresh = lastUntil || today; report.dropped.push(`card ${c.id}：收錄的回饋都已到期（${lastUntil}），卡片頁標示更新中`); }
      seen.cards.add(c.id); c.sourceKey = key; keyOf.set(c, key); out.cards.push(c);
    }
  } else if (doc.kind === 'payments') {
    for (const p of doc.payments) {
      if (seen.payments.has(p.id)) { dup('payment', p.id, key); continue; }
      const gone = [];
      p.rewards = cleanRewards(p.rewards, p.id, gone);
      if (gone.length) p.expired = gone;
      seen.payments.add(p.id); keyOf.set(p, key); out.payments.push(p);
    }
  } else if (doc.kind === 'accounts') {
    for (const a of doc.accounts) {
      if (seen.accounts.has(a.id)) { dup('account', a.id, key); continue; }
      const gone = [];
      a.tiers = (a.tiers || []).filter((t) => { if (expired(t)) { dropped++; gone.push(goneOf(t)); report.dropped.push(`account ${a.id}：級距已過期（${t.validUntil}）`); return false; } if (!verified) downgrade(t.source); kept++; return true; });
      if (!a.tiers.length) { report.dropped.push(`account ${a.id}：沒有現行利率`); continue; }
      if (gone.length) a.expired = gone;
      let prev = null;
      for (const t of a.tiers) {
        // 明確填寫者優先：填了月數就用它，填 null 代表沒有月數限制、不要推測；完全沒填才從條件文字推得
        if (t.durationMonths === undefined) {
          const d = durationFromText(t.condition, t.audience);
          if (d) t.durationMonths = d;
          else if (prev && prev.durationMonths && t.audience === 'new' && prev.audience === 'new' && t.condition && prev.condition && t.condition.slice(0, 24) === prev.condition.slice(0, 24)) t.durationMonths = prev.durationMonths;
          if (t.durationMonths) report.inferredDurations.push({ account: a.id, rate: t.rate, months: t.durationMonths, source: key, text: (t.condition || '').slice(0, 60) });
        }
        prev = t;
      }
      seen.accounts.add(a.id); keyOf.set(a, key); out.accounts.push(a);
    }
  } else if (doc.kind === 'merchants') {
    for (const m of doc.merchants) {
      if (seen.merchants.has(m.channelId)) { dup('merchant', m.channelId, key); continue; }
      const gone = [];
      m.tips = (m.tips || []).filter((t) => { if (expired(t)) { dropped++; gone.push(goneOf(t)); return false; } if (!verified) downgrade(t.source); kept++; return true; });
      if (gone.length) m.expired = gone;
      seen.merchants.add(m.channelId); keyOf.set(m, key); out.merchants.push(m);
    }
  } else if (doc.kind === 'invest') {
    for (const it of doc.items) {
      if (seen.invest.has(it.id)) { dup('invest', it.id, key); continue; }
      for (const f of it.facts || []) { if (!verified) downgrade(f.source); kept++; }
      seen.invest.add(it.id); keyOf.set(it, key); out.invest.push(it);
    }
  }
  report.sources.push({ key, kind: doc.kind, verified, polished, status: 'ok', kept, dropped });
}

if (consolidate) process.exit(0);

// 還原成檔名字母序，網站上的排列才不會因為查核狀態改變而變動
const byKey = (a, b) => keyList.indexOf(a) - keyList.indexOf(b);
for (const list of [...Object.values(out), addedChannels]) list.sort((a, b) => byKey(keyOf.get(a), keyOf.get(b)));
channelsDoc.channels.push(...addedChannels);
report.sources.sort((a, b) => byKey(a.key, b.key));
const dups = report.dropped.filter((d) => d.includes('：重複'));
if (dups.length) console.error(`提醒：有 ${dups.length} 筆重複的 id 未採用，請整理 data/catalog：\n  ${dups.join('\n  ')}`);
if (report.inferredDurations.length) console.error(`提醒：有 ${report.inferredDurations.length} 筆級距的優惠月數是由條件文字推得，請在 data/catalog 明填 durationMonths（沒有月數限制填 null）：${report.inferredDurations.map((d) => `${d.account} ${d.rate}% → ${d.months} 個月`).join('、')}`);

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
