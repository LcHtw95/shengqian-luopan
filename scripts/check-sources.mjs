#!/usr/bin/env node
// 新鮮度檢查：每天由排程執行，找出「需要重新查核」的資料。
//   1. 官方來源頁面內容和上次不同（data/source-state.json 記錄每個網址的內容指紋）
//   2. 原本讀得到的官方來源連續三次讀不到（可能下架或改網址；從未讀到過的不算，多半是對方擋機房連線）
//   3. 優惠即將到期（預設 14 天內），需要找接續的優惠
//   4. 查核日太久（預設超過 45 天）
// 輸出 data/freshness.json（給網站與更新流程讀）與 Markdown 報告（給 issue 或更新代理讀）。
// 用法：node scripts/check-sources.mjs [--offline] [--soon=14] [--stale=45] [--report=檔名]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => { const a = process.argv.find((x) => x.startsWith(`--${name}`)); return a ? (a.includes('=') ? a.split('=')[1] : true) : dflt; };
const offline = arg('offline', false) === true;
const SOON = Number(arg('soon', 14));
const STALE = Number(arg('stale', 45));
const reportFile = arg('report', null);
const today = process.env.BUILD_DATE || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const UA = 'Mozilla/5.0 (compatible; shengqian-luopan-freshness/1.0)';
const MAX_BYTES = 5 * 1024 * 1024;

// ---- 1. 蒐集所有帶官方來源的紀錄 ----
const SECTIONS = ['cards', 'accounts', 'payments', 'merchants', 'invest'];
const records = [];
function walk(node, ctx) {
  if (Array.isArray(node)) { for (const n of node) walk(n, ctx); return; }
  if (!node || typeof node !== 'object') return;
  if (node.source && typeof node.source === 'object' && node.source.url) {
    records.push({
      section: ctx.section, ownerId: ctx.ownerId, owner: ctx.owner,
      id: node.id || `${ctx.ownerId}#${records.length}`,
      title: node.title || node.label || node.name || node.text || '',
      validUntil: node.validUntil || null, verifiedAt: node.source.verifiedAt || null, url: node.source.url,
    });
  }
  for (const [k, v] of Object.entries(node)) if (k !== 'source' && v && typeof v === 'object') walk(v, ctx);
}
const channelName = new Map();
try { for (const c of JSON.parse(readFileSync(join(root, 'data/channels.json'), 'utf8')).channels || []) channelName.set(c.id, c.name); } catch { /* 沒有通路表時只顯示 id */ }
for (const section of SECTIONS) {
  const file = join(root, 'data/site', `${section}.json`);
  if (!existsSync(file)) continue;
  for (const owner of JSON.parse(readFileSync(file, 'utf8'))) {
    // 商家攻略以通路為單位，沒有自己的 id 與名稱：用通路 id 與通路名稱
    const ownerId = owner.id || owner.channelId || section;
    walk(owner, { section, ownerId, owner: owner.name || owner.title || channelName.get(owner.channelId) || ownerId });
  }
}
// 通路的付款限制（payOnly）決定排行列哪些卡，官方依據 paySource 也要監看與定期複查
try {
  for (const c of JSON.parse(readFileSync(join(root, 'data/site/channels.json'), 'utf8')).channels || []) {
    if (c.payOnly && c.paySource?.url) records.push({ section: 'channels', ownerId: c.id, owner: c.name, id: c.id, title: `付款限制：${c.payNote}`, validUntil: null, verifiedAt: c.paySource.verifiedAt || null, url: c.paySource.url });
  }
} catch { /* 還沒合併過時沒有這個檔 */ }

// ---- 2. 讀官方頁面，比對內容指紋 ----
function normalize(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}
const fingerprint = (text) => createHash('sha256').update(text).digest('hex').slice(0, 20);
function grab(url) {
  return new Promise((resolve) => {
    // 起始網址只准 https；轉址只准 http／https（有些官方網站會經 http 轉一手），最多 5 次；回應超過 5 MB 就放棄
    execFile('curl', ['-sL', '--compressed', '--max-time', '25', '--proto', '=https', '--proto-redir', '=http,https', '--max-redirs', '5', '--max-filesize', String(MAX_BYTES),
      '-A', UA, '-H', 'Accept-Language: zh-TW,zh;q=0.9', '-w', '\n%{http_code}', url],
      { maxBuffer: MAX_BYTES + 1024 * 1024 }, (err, stdout) => {
        // 沒有內容、內容超過大小限制（curl 結束碼 63）或撐爆緩衝區，都當作這次沒讀到，不拿殘缺的內容算指紋
        if (err && (!stdout || err.code === 63 || err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) return resolve({ status: 0, text: '' });
        const cut = stdout.lastIndexOf('\n');
        resolve({ status: Number(stdout.slice(cut + 1)) || 0, text: normalize(stdout.slice(0, cut)) });
      });
  });
}
const stateFile = join(root, 'data/source-state.json');
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
const urls = [...new Set(records.map((r) => r.url))].sort();
if (!offline) {
  let i = 0;
  const worker = async () => {
    while (i < urls.length) {
      const url = urls[i++];
      const prev = state[url] || {};
      const a = await grab(url);
      const next = { ...prev, status: a.status, checkedAt: today };
      if (a.status !== 200) next.failCount = (prev.failCount || 0) + 1;
      else {
        next.failCount = 0;
        next.everOk = true;
        next.okAt = today; // 最後一次讀取成功的日期（checkedAt 是最後一次嘗試，失敗也會更新）
        const b = await grab(url); // 讀兩次：兩次不同代表頁面帶有隨機內容，指紋不可靠
        const hash = fingerprint(a.text);
        next.len = a.text.length;
        next.watch = b.status === 200 && fingerprint(b.text) === hash && a.text.length >= 400 ? 'hash' : 'date-only';
        if (next.watch === 'hash') {
          if (prev.watch === 'hash' && prev.hash && prev.hash !== hash) next.changedAt = today;
          next.hash = hash;
        } else delete next.hash;
      }
      state[url] = next;
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  for (const url of Object.keys(state)) if (!urls.includes(url)) delete state[url];
  writeFileSync(stateFile, JSON.stringify(Object.fromEntries(Object.keys(state).sort().map((u) => [u, state[u]])), null, 1) + '\n');
}

// ---- 3. 彙整 ----
const byUrl = new Map();
for (const r of records) (byUrl.get(r.url) || byUrl.set(r.url, []).get(r.url)).push(r);
const brief = (r) => ({ section: r.section, owner: r.owner, id: r.id, title: r.title });
const changed = [], unreachable = [];
for (const [url, list] of byUrl) {
  const s = state[url];
  if (!s) continue;
  const lastVerified = list.map((r) => r.verifiedAt || '').sort().pop();
  if (s.changedAt && s.changedAt > lastVerified) changed.push({ url, changedAt: s.changedAt, lastVerified, items: list.map(brief) });
  if (s.everOk && (s.failCount || 0) >= 3) unreachable.push({ url, status: s.status, failCount: s.failCount, items: list.map(brief) });
}
const expiring = records.filter((r) => r.validUntil && days(today, r.validUntil) >= 0 && days(today, r.validUntil) <= SOON)
  .map((r) => ({ ...brief(r), validUntil: r.validUntil, daysLeft: days(today, r.validUntil), url: r.url })).sort((a, b) => a.daysLeft - b.daysLeft);
const stale = records.filter((r) => r.verifiedAt && days(r.verifiedAt, today) > STALE)
  .map((r) => ({ ...brief(r), verifiedAt: r.verifiedAt, age: days(r.verifiedAt, today), url: r.url })).sort((a, b) => b.age - a.age);
const verifiedDates = records.map((r) => r.verifiedAt).filter(Boolean).sort();
const watchable = Object.values(state).filter((s) => s.watch === 'hash').length;
const out = {
  generatedAt: today,
  counts: { records: records.length, sources: urls.length, watchedByFingerprint: watchable, changed: changed.length, unreachable: unreachable.length, expiring: expiring.length, stale: stale.length },
  oldestVerifiedAt: verifiedDates[0] || null, newestVerifiedAt: verifiedDates.at(-1) || null,
  changed, unreachable, expiring, stale,
};
writeFileSync(join(root, 'data/freshness.json'), JSON.stringify(out, null, 1) + '\n');

const md = [];
md.push(`# 資料新鮮度報告（${today}）`, '',
  `共 ${records.length} 筆資料、${urls.length} 個官方來源（其中 ${watchable} 個可用內容指紋監看，其餘只能靠查核日與到期日）。`, '',
  `- 官方頁面有變動、尚未複查：**${changed.length}** 個來源`,
  `- 官方頁面連續讀不到：**${unreachable.length}** 個來源`,
  `- ${SOON} 天內到期：**${expiring.length}** 筆`,
  `- 查核超過 ${STALE} 天：**${stale.length}** 筆`, '');
const itemLine = (x) => `  - \`${x.id}\`（${x.owner}）${x.title}`;
if (changed.length) { md.push('## 官方頁面有變動', ''); for (const c of changed) md.push(`- ${c.url}（${c.changedAt} 偵測到變動，上次查核 ${c.lastVerified || '無'}）`, ...c.items.map(itemLine)); md.push(''); }
if (unreachable.length) { md.push('## 官方頁面讀不到', ''); for (const c of unreachable) md.push(`- ${c.url}（HTTP ${c.status}，連續 ${c.failCount} 次）`, ...c.items.map(itemLine)); md.push(''); }
if (expiring.length) { md.push(`## ${SOON} 天內到期（需確認是否延續或有接續方案）`, ''); for (const e of expiring) md.push(`- ${e.validUntil}（剩 ${e.daysLeft} 天）\`${e.id}\`（${e.owner}）${e.title} — ${e.url}`); md.push(''); }
if (stale.length) { md.push(`## 查核超過 ${STALE} 天`, ''); for (const e of stale.slice(0, 80)) md.push(`- ${e.verifiedAt}（${e.age} 天前）\`${e.id}\`（${e.owner}）${e.title} — ${e.url}`); if (stale.length > 80) md.push(`- …另有 ${stale.length - 80} 筆，見 data/freshness.json`); md.push(''); }
const report = md.join('\n');
if (reportFile) writeFileSync(reportFile, report + '\n'); else console.log(report);
const needs = changed.length + unreachable.length + expiring.length + stale.length > 0;
if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `needs_refresh=${needs}\nchanged=${changed.length}\nexpiring=${expiring.length}\n`, { flag: 'a' });
console.error(`新鮮度：變動 ${changed.length}、讀不到 ${unreachable.length}、即將到期 ${expiring.length}、過舊 ${stale.length}（${offline ? '離線模式，未讀官方頁面' : `已讀 ${urls.length} 個來源`}）`);
