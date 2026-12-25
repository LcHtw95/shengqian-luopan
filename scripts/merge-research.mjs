#!/usr/bin/env node
// 把 data/catalog/*.json（唯一的資料來源）合併成網站使用的 data/site/*.json。
// 規則：只採用通過 schema 驗證的檔案；標示 verified:false 的檔案信心降一級；
// 已過期的紀錄不收；同一個 id 出現在多個檔案時以已查核的檔案為準（同為已查核或未查核時取檔名在前者），
// 被捨棄的重複紀錄一律寫進 merge-report.json。
// 店家活動（kind = "promos"）另外處理：依當天日期、設定檔與狀態檔套用下架規則後寫成 data/site/promos.json，
// 不進 out、不列在 sources，既有各類資料的輸出不受影響。
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDoc } from './validate-research.mjs';
import { durationFromText } from './duration.mjs';
import { loadPromoConfig, loadPromoState, promoAttestHash } from './promo-config.mjs';
// 日期與可見性的判斷和瀏覽器端用同一份，不另寫
import { NO_DAY, effectiveUntil, contentFreshness, brandFreshness, sortPromos, addDays, isDate, FRESH_DEFAULTS } from '../src/assets/promo-core.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'data/research');
const outDir = join(root, 'data/site');
mkdirSync(outDir, { recursive: true });
const today = process.env.BUILD_DATE || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

// data/research 只供追溯，可能已被移除；只有在沒有 data/catalog 或執行 --consolidate 時才會用到
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
const keys = [...new Set(files.map((f) => f.replace(/\.(verified|final)\.json$|\.json$/, '')))].sort();
// 整理版（final）必須與查核版（verified）的事實欄位完全一致，否則退回查核版
const FACT = ['id', 'rate', 'baseRate', 'minSpend', 'audience', 'needRegistration', 'validFrom', 'validUntil', 'applyUntil', 'from', 'upTo', 'group', 'value', 'asOf'];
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
// 只有店家活動的檔不算有資料：不能產生一個沒有卡片、帳戶與支付的空網站
if (!keyList.some((k) => !k.startsWith('promos-'))) { console.error('找不到任何資料檔：data/catalog 沒有 .json 檔（data/research 也沒有可用的原始紀錄），無法合併'); process.exit(1); }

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
const promoFiles = []; // 店家活動的檔：{ key, file, doc }，讀不進來時是 { key, file, error }

for (const key of processOrder) {
  let verified = useCatalog ? true : existsSync(join(dir, `${key}.verified.json`));
  let file = useCatalog ? join(catalogDir, `${key}.json`) : join(dir, verified ? `${key}.verified.json` : `${key}.json`);
  let doc;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    if (useCatalog && key.startsWith('promos-')) { promoFiles.push({ key, file, error: 'JSON 解析失敗：' + e.message }); continue; }
    report.sources.push({ key, verified, status: 'JSON 解析失敗：' + e.message }); continue;
  }
  // 檔名是店家活動的檔而內容不是物件（null、陣列、字串）：算店家活動的問題，不能讓整個合併停在這裡
  if (useCatalog && key.startsWith('promos-') && (doc === null || typeof doc !== 'object' || Array.isArray(doc))) { promoFiles.push({ key, file, error: '內容必須是物件（{ kind, channelId, promos }）' }); continue; }
  if (doc && doc.kind === 'promos') { if (useCatalog) promoFiles.push({ key, file, doc }); continue; }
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
    if (!chanIds.has(n.id)) { const ch = { id: n.id, name: n.name, category: n.category, kind: n.kind || 'both', aliases: n.aliases || [], ...(n.payOnly ? { payOnly: true, payNote: n.payNote, paySource: n.paySource } : {}) }; keyOf.set(ch, key); addedChannels.push(ch); chanIds.add(n.id); }
  }
  let kept = 0, dropped = 0;
  // gone：剔除的過期紀錄只留到期日與適用通路，寫在該筆資料的 expired 欄位。
  // 建置時用來判斷「這一頁的內容在哪一天因為優惠到期而改變」（sitemap 的 lastmod）；除了信用卡（見 goneCard），不顯示在網站上。
  const goneOf = (r) => ({ validUntil: r.validUntil, ...(r.channels ? { channels: r.channels } : {}), ...(r.excludeChannels?.length ? { excludeChannels: r.excludeChannels } : {}) });
  // 信用卡另外留名稱、回饋率與適用對象：卡片頁要列出「哪一筆已到期、新一期查核中」
  const goneCard = (r) => ({ ...goneOf(r), title: r.title, rate: r.rate, audience: r.audience, ...(r.source?.confidence === 'low' ? { source: { confidence: 'low' } } : {}) });
  const cleanRewards = (list, ownerId, gone, keep = goneOf) => (list || []).filter((r) => {
    if (expired(r)) { dropped++; gone.push(keep(r)); report.dropped.push(`${ownerId}/${r.id}：已過期（${r.validUntil}）`); return false; }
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
      c.rewards = cleanRewards(c.rewards, c.id, gone, goneCard);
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

// ---------- 店家活動 ----------
// 規則 B1 到 B11（docs/DATA_SCHEMA.md「kind = "promos"」）。「今天」和其他資料一樣取 BUILD_DATE，沒有才取台灣日期。
// 資料、設定檔或狀態檔有問題時：印警告，並把店家活動整個當成關閉（店家活動的問題不能擋住整站每天的重建）；
// PROMOS_STRICT=1 時改成失敗（CI 與資料合併請求的檢查用）。沒有設定檔或沒有任何 promos 檔不算問題，寫出關閉的空結果。
const emptyPromoSum = () => ({ enabled: false, files: promoFiles.length, published: 0, held: 0, withdrawn: 0, expired: 0, early: 0, overflow: 0, staleContent: 0, imageOff: 0, unconfirmed: 0, brandHidden: 0, staleBrands: [], suspectBrands: [], reviewBrands: [] });
/** 店家活動關閉的空結果。 */
const promosOff = (note, problems = []) => ({
  site: { kind: 'promos', builtFor: today, enabled: false, paused: false, fresh: { ...FRESH_DEFAULTS }, perBrandPublished: 8, brands: [], promos: [] },
  sum: { ...emptyPromoSum(), note, ...(problems.length ? { problems } : {}) },
  problems,
});
function mergePromos() {
  const sum = emptyPromoSum();
  const off = promosOff;
  let cfg;
  try { cfg = loadPromoConfig(root, process.env); } catch (e) { return off('設定檔不合格', [e.message]); }
  if (!cfg) return off('沒有 promos.config.json');
  if (!promoFiles.length) return off('沒有任何 promos 檔');
  const problems = [];
  let state = null;
  try { state = loadPromoState(root, process.env); } catch (e) { problems.push(e.message); }
  const docs = new Map();
  const idAt = new Map();
  for (const f of promoFiles) {
    if (f.error) { problems.push(`${f.key}.json：${f.error}`); continue; }
    const errors = validateDoc(f.doc, f.file, { promoConfig: cfg });
    if (errors.length) { problems.push(`${f.key}.json：schema 驗證失敗（${errors.length}）：${errors.slice(0, 5).join('；')}`); continue; }
    docs.set(f.doc.channelId, f.doc);
    for (const p of f.doc.promos) {
      if (idAt.has(p.id)) problems.push(`${f.key}.json：id「${p.id}」和 ${idAt.get(p.id)}.json 重複`);
      idAt.set(p.id, f.key);
    }
  }
  if (problems.length) return off('資料有問題，店家活動整個關閉', problems);

  const fresh = { agingDays: cfg.fresh.agingDays, hideDays: cfg.fresh.hideDays, contentNoteDays: cfg.fresh.contentNoteDays, contentHideDays: cfg.fresh.contentHideDays };
  const cap = cfg.limits.perBrandPublished;
  const names = new Map(channelsDoc.channels.map((c) => [c.id, c.name]));
  const brands = [];
  const promos = [];
  for (const b of cfg.brands) {
    const row = { channel: b.channel, name: names.get(b.channel) || b.channel, tier: b.tier, state: 'off', reconciledAt: null, offReason: b.offReason ?? null, promoUrl: b.promoUrl, count: 0, held: 0, overflow: 0, backlog: 0 };
    brands.push(row);
    // B5：不是 auto 的品牌不輸出（檔案可以留著）
    if (b.tier !== 'auto') continue;
    const st = state.brands[b.channel] || null;
    row.offReason = null;
    row.reconciledAt = st && isDate(st.reconciledAt) ? st.reconciledAt : null;
    row.backlog = st ? st.backlog : 0;
    if (state.paused === true || (st && st.paused === true)) row.state = 'paused'; // B5
    else if (st && st.review === true) row.state = 'review'; // B11
    else if (brandFreshness(row.reconciledAt, today, fresh) === 'stale') row.state = 'stale'; // B6
    else if ((st.status === 'shrunk' || st.status === 'structure') && isDate(st.checkedAt) && st.checkedAt > row.reconciledAt) { row.state = 'suspect'; row.checkedAt = st.checkedAt; } // B11（checkedAt 給畫面寫「哪一天讀到的清單怪怪的」）
    else row.state = 'ok';
    if (row.state === 'stale') sum.staleBrands.push(b.channel);
    if (row.state === 'suspect') sum.suspectBrands.push(b.channel);
    if (row.state === 'review') sum.reviewBrands.push(b.channel);

    const live = [];
    const vanished = new Set(st?.vanished || []);
    for (const p of docs.get(b.channel)?.promos || []) {
      const last = effectiveUntil(p);
      // B1：保留中的。已經過了最後適用日的保留算過期，不算進「另有 n 項本站讀不準」；沒有寫出結束日的照算
      if (p.hold) { if (last !== null && last !== NO_DAY && last < today) sum.expired++; else { row.held++; sum.held++; } continue; }
      if (p.withdrawnAt || vanished.has(p.id)) { sum.withdrawn++; continue; } // B2（vanished：已經從官方清單消失、等每日流程正式下架的）
      if (last !== null && last < today) { sum.expired++; continue; } // B3
      if (p.validFrom && p.validFrom > addDays(today, 14)) { sum.early++; continue; } // B4
      if (contentFreshness(p.source.verifiedAt, today, fresh) === 'hide') { sum.staleContent++; continue; } // B9
      if (cfg.imageSources === 'off' && p.source.method === 'image') { sum.imageOff++; continue; } // B10
      live.push(p);
    }
    // 品牌整個收起（暫停、等人確認、對照太久）時，本來可以上架的紀錄另外計數
    if (row.state !== 'ok' && row.state !== 'suspect') { sum.brandHidden += live.length; continue; }
    // B7：每個品牌的上限。排序和畫面用同一個函式
    const sorted = sortPromos(live, today);
    const keep = sorted.slice(0, cap);
    row.count = keep.length;
    row.overflow = sorted.length - keep.length;
    sum.overflow += row.overflow;
    for (const p of keep) {
      const { hold, withdrawnAt, supersedes, ...rest } = p;
      // 圖片來源要在不同日子讀過兩次（狀態檔的核對憑據）才算複核過；還沒複核的照常輸出，但畫面不放進首頁與附近清單。
      // 憑據要是圖片的、而且和紀錄現況相符（期間、引句或圖上的數字改過之後雜湊會對不上）；對不上就當成還沒複核
      const a = state.attest[p.id];
      const confirmed = p.source.method === 'image' ? !!a && a.kind === 'image' && a.h === promoAttestHash(p) && a.reads >= 2 : true;
      if (!confirmed) sum.unconfirmed++;
      promos.push({ channelId: b.channel, effectiveUntil: effectiveUntil(p), confirmed, ...rest });
    }
  }
  sum.published = promos.length;
  // B8：總開關關著時照算（供檢查與預覽），建置不輸出任何畫面
  sum.enabled = cfg.enabled === true;
  return { site: { kind: 'promos', builtFor: today, enabled: cfg.enabled === true, paused: state.paused === true, fresh, perBrandPublished: cap, brands, promos }, sum, problems };
}
// 店家活動這一段不管出什麼錯（沒料到的資料形狀、BUILD_DATE 不是日期）都不能讓其他資料寫不出來：當成關閉並留下訊息
let promoResult;
try { promoResult = mergePromos(); } catch (e) { promoResult = promosOff('合併店家活動時發生錯誤，店家活動整個關閉', [`合併店家活動時發生錯誤：${e && e.message ? e.message : e}`]); }
const PROMOS_STRICT = process.env.PROMOS_STRICT === '1';
if (promoResult.problems.length) {
  console.error(`店家活動：有 ${promoResult.problems.length} 個問題${PROMOS_STRICT ? '' : '（只是警告，不擋合併；店家活動整個當成關閉。設定 PROMOS_STRICT=1 會改成失敗）'}：\n  ${promoResult.problems.slice(0, 20).join('\n  ')}`);
}

writeFileSync(join(outDir, 'channels.json'), JSON.stringify(channelsDoc, null, 1));
for (const k of Object.keys(out)) writeFileSync(join(outDir, `${k}.json`), JSON.stringify(out[k], null, 1));
report.blockedHosts = [...report.blockedHosts].sort();
report.counts = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length]));
// 店家活動不放進 out（上面的通用迴圈會把 out 的每個鍵寫成陣列並計數），另外寫出
writeFileSync(join(outDir, 'promos.json'), JSON.stringify(promoResult.site, null, 1));
report.promos = promoResult.sum;
writeFileSync(join(outDir, 'merge-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ counts: report.counts, sources: report.sources.map((s) => `${s.key}:${s.verified ? 'V' : 'U'}${s.polished ? 'P' : ''}:${s.status}:${s.kept ?? '-'}`), dropped: report.dropped.length, blockedHosts: report.blockedHosts }, null, 1));
{
  const p = promoResult.sum;
  console.log(p.note
    ? `店家活動：關閉（${p.note}）`
    : `店家活動：${p.enabled ? '' : '總開關關著；'}上架 ${p.published} 筆（其中圖片來源還沒複核 ${p.unconfirmed}）；保留 ${p.held}、下架 ${p.withdrawn}、過期 ${p.expired}、還沒開始 ${p.early}、超過每品牌上限 ${p.overflow}、內容查核過久 ${p.staleContent}、圖片來源關閉 ${p.imageOff}、品牌收起 ${p.brandHidden}`);
}
if (promoResult.problems.length && PROMOS_STRICT) process.exit(1);
