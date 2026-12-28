#!/usr/bin/env node
// 省錢羅盤｜店家活動的看門狗（H1 到 H13）與每週一的抽查樣本（規格 7.7）
//
//   node scripts/promo-health.mjs [--prs=<檔>] [--prev=<檔>] [--out=<檔>] [--comment-out=<檔>] [--audit-out=<檔>] [--audit-in=<檔>]
//     --prs        開著的合併請求清單（gh pr list --state open --json number,title,createdAt,url,isCrossRepository 的輸出），給 H4 用
//     --prev       現在開著的看門狗議題的內文（沒有就不給）。和它比，挑出這次新出現的狀況
//     --out        看門狗議題的內文寫到這個檔（預設 promo-health.md）
//     --comment-out  有新出現的狀況時，要另外留言的內容寫到這個檔（預設 promo-health-comment.md；沒有就不寫）
//     --audit-out  每週一的抽查樣本寫到這個檔（預設 promo-audit.md；不是週一不寫）
//     --audit-in   現在開著的抽查議題與上面的留言，給 H13 用（流程先用 gh api 抓好，形狀見 readAuditIn）。
//                  沒給、檔案不存在或讀不懂時，H13 只列一行「無法檢查」的提醒，不算不成立
//
// 讀主線的設定檔、狀態檔與品牌檔，再對「本站自己的正式網址」發一個請求（H8）。
// 這支程式不發任何請求到品牌官網：唯一會連的主機是 scripts/site-url.mjs 算出來的本站網址，
// 而且那個主機如果出現在任何品牌的白名單裡，程式直接拒絕執行。
// 輸出的第一行是「要開議題」或「要關議題」；在 GitHub Actions 裡另外寫出 health=open|close、notify=yes|no 與 audit=yes|no。
// notify：議題已經開著時只改內文，GitHub 不會通知任何人，所以有新出現的狀況就要另外留言。
// 結束碼永遠是 0（有狀況是「要開議題」，不是工作失敗）；程式自己出錯才是 1。
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPromoConfig, loadPromoState } from './promo-config.mjs';
import { resolveSiteUrl } from './site-url.mjs';
import { NO_DAY, addDays, daysBetween, effectiveUntil, isDate, isoWeekday } from '../src/assets/promo-core.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const taiwanDate = (ms = Date.now()) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

/** 當天就要報的品牌狀態（其餘的失敗等 failStreak 達 2 才報）。 */
export const URGENT_STATUS = ['proxy-blocked', 'robots-denied', 'redirect-out', 'structure', 'shrunk'];
const STATUS_TEXT = {
  'proxy-blocked': '更新環境的網路規則擋下了連線（不是官網擋的），要站主檢查環境的網域設定',
  'robots-denied': '官網的 robots.txt 不允許讀取，或 robots.txt 讀不到',
  'redirect-out': '官網把請求轉到白名單以外的主機',
  structure: '清單解析出來的筆數不對（太少，或某個分區是 0），多半是官網改版',
  shrunk: '清單比上一次正常時少了一半以上；明天還是這樣的話，程式會接受新的筆數並把不在清單上的活動下架，不該接受請在明天上午之前把這個品牌改成不自動讀取',
  'http-403': '官網拒絕讀取（403）', 'http-429': '官網回應請求太頻繁（429）', 'http-5xx': '官網伺服器錯誤', timeout: '連線逾時',
  quota: '當天的請求或圖片額度用完', ok: '正常',
};
export const PR_TITLE_PREFIX = '店家活動更新';
/** 每週抽查的更正請求（手冊附錄二）：卡住時一樣由 H4 報。 */
export const AUDIT_PR_PREFIX = '店家活動資料：每週抽查更正';
/** 每週抽查的排程名稱（H13 的說明用；和手冊附錄二一致）。 */
export const AUDIT_JOB = '省錢羅盤每週抽查（派工）';
const PR_MAX_HOURS = 3;
const MANUAL_NOTE_DAYS = 3; // 人工保留超過這個天數才列成提醒
const VERIFIED_MAX_DAYS = 10;
const AUDIT_SIZE = 5;
const AUDIT_IMAGES = 3;

/** 抽查結果留言的第一行。date 是樣本日期（議題內文第一行的那一天），不是留言的日子。 */
export const auditMark = (date) => `<!-- promo-audit-result: ${date} -->`;
const firstLine = (text) => String(text ?? '').split('\n')[0].trim();
/** 抽查議題的內文 → { date, ids }：樣本日期與要核對的紀錄 id。其他文字一律不取；讀不出日期時 date 是 null。 */
export function parseAuditIssue(body) {
  const date = (firstLine(body).match(/^店家活動每週抽查｜(\d{4}-\d{2}-\d{2})（台灣日期）$/) || [])[1] ?? null;
  const ids = [...String(body ?? '').matchAll(/^- \[[ xX]\] `([a-z0-9][a-z0-9-]{2,119})`/gm)].map((m) => m[1]);
  return { date: isDate(date) ? date : null, ids: [...new Set(ids)] };
}
/** 這則留言是不是某個樣本日期的抽查結果。repo 是公開的，任何人都能留言：只認 repo 擁有者帳號留的。comment：{ author_association, first } */
export const isAuditResult = (comment, date) => comment?.author_association === 'OWNER' && firstLine(comment.first) === auditMark(date);

export const isLive = (r, today) => { if (r.hold || r.withdrawnAt) return false; const d = effectiveUntil(r); return d === null || (d !== NO_DAY && d >= today); };
const notEnded = (r, today) => { const d = effectiveUntil(r); return d === null || d === NO_DAY || d >= today; };
const periodOf = (r) => (r.ongoing ? `${r.validFrom || '即日'} 起（官方沒寫結束日）` : `${r.validFrom || '即日起'} 到 ${r.validUntil || '（沒寫）'}`);

/**
 * 看門狗本體（純函式）。
 *   cfg、state：設定檔與主線狀態檔；docs：{ 通路 id: 活動紀錄陣列 }；today：台灣日期
 *   prs：開著的合併請求 [{ number, title, createdAt, url }]；nowMs：現在時間（毫秒）
 *   site：讀正式站的結果 { url, status, body, error }（H8）
 *   audit：抽查議題與留言 { issue: { number, body } 或 null, comments: [{ author_association, login, created_at, first }] }（H13）；讀不到給 null
 *   history：[昨天的狀態檔, 前天的狀態檔]（主線在那一天結束時的內容；讀不到給 null）
 * 回傳 { ok, checks: [{ id, ok, title, lines, notes, keys }] }。lines 不是空的就是這一項不成立；
 * keys 和 lines 一一對應，是那一行的代號（例如 H3:mos:shrunk），不含日期與筆數，用來判斷是不是新出現的狀況；
 * notes 是不影響開關議題的提醒（例如站主自己設的人工保留），議題開著的時候一併列出。
 */
export function checkHealth({ cfg, state, docs = {}, today, prs = [], nowMs = Date.now(), site = null, history = [], audit = null }) {
  const autos = cfg.brands.filter((b) => b.tier === 'auto').map((b) => b.channel);
  const brand = (id) => state.brands?.[id] || null;
  const checks = [];
  // lines 裡的每一項是文字，或 [代號, 文字]；只有文字的代號就是檢查的編號
  const add = (id, title, rows, notes = []) => checks.push({ id, ok: rows.length === 0, title, lines: rows.map((r) => (Array.isArray(r) ? r[1] : r)), keys: rows.map((r) => (Array.isArray(r) ? `${id}:${r[0]}` : id)), notes });

  // H1
  add('H1', '今天有寫回', state.run?.date === today ? [] : [`狀態檔的 run.date 是 ${state.run?.date || '（沒有）'}，不是今天（${today}）：今天的兩次排程都沒有把結果合併進主線。`]);

  // H2
  add('H2', '每個自動更新的品牌都在兩天內對照過', autos.flatMap((id) => {
    const at = brand(id)?.reconciledAt;
    if (!isDate(at)) return [[id, `${id}：還沒有對照成功過。`]];
    const gap = daysBetween(at, today);
    return gap < 2 ? [] : [[id, `${id}：上次對照成功是 ${at}（${gap} 天前）。`]];
  }));

  // H3
  const h3 = [];
  if (state.run?.date === today && state.run.brandsOk === 0) h3.push('今天沒有任何一個品牌對照成功。');
  for (const id of autos) {
    const b = brand(id);
    if (!b) continue;
    if (URGENT_STATUS.includes(b.status)) h3.push([`${id}:${b.status}`, `${id}：${b.status}（${STATUS_TEXT[b.status]}）。`]);
    else if (b.failStreak >= 2) h3.push([`${id}:${b.status}`, `${id}：連續 ${b.failStreak} 天讀不到清單，最近一次是 ${b.status}（${STATUS_TEXT[b.status] || b.status}）。`]);
  }
  add('H3', '清單讀得到、結構正常', h3);

  // H4。只看本專案自己的分支：repo 是公開的，外人從分叉開一個同樣標題的請求不算。
  // 標題也不印出來（議題由機器人帳號發，不能替別人貼文字或連結），只印編號與本專案的請求網址
  add('H4', '沒有卡住的店家活動合併請求', prs
    .filter((p) => p?.isCrossRepository === false && Number.isInteger(p.number) && typeof p?.title === 'string' && [PR_TITLE_PREFIX, AUDIT_PR_PREFIX].some((t) => p.title.startsWith(t)) && Number.isFinite(Date.parse(p.createdAt)) && nowMs - Date.parse(p.createdAt) > PR_MAX_HOURS * 3600000)
    .map((p) => [String(p.number), `#${p.number} 開著超過 ${PR_MAX_HOURS} 小時沒有合併（檢查沒過或有衝突）${/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(p.url || '') ? `：${p.url}` : ''}`]));

  // H5、H6。保留中的紀錄由排程自動重讀，超過 limits.holdMaxDays 天由每日更新的 --apply 移除，不需要人處理。
  // 所以 H5 只在自動處理失靈時才不成立：清理該發生的那一天又多過了一天，紀錄卻還在。期限內的只列成提醒。
  // 人工保留（hold.reason 是 manual）是站主自己的決定，程式不清理、也不要求補齊：
  // 不算進 H5（不然議題永遠關不掉，真正的狀況會被淹沒），也只另外列成一行提醒
  const holdMax = cfg.limits.holdMaxDays;
  const stuck = [];
  const waiting = [];
  const manual = [];
  const old = [];
  for (const id of autos) {
    for (const r of docs[id] || []) {
      if (r.hold && !r.withdrawnAt && notEnded(r, today) && isDate(r.hold.since)) {
        const days = daysBetween(r.hold.since, today);
        const text = `${r.id}（${r.hold.reason}，從 ${r.hold.since} 起）`;
        if (r.hold.reason === 'manual') { if (days > MANUAL_NOTE_DAYS) manual.push(text); }
        else (days > holdMax + 1 ? stuck : waiting).push(text);
      }
      if (isLive(r, today) && daysBetween(r.source.verifiedAt, today) > VERIFIED_MAX_DAYS) old.push([r.id, `　${r.id}（上次查核 ${r.source.verifiedAt}）`]);
    }
  }
  add('H5', '沒有逾期還沒清理的保留紀錄', stuck.length ? [`保留超過 ${holdMax + 1} 天、程式卻還沒移除的紀錄有 ${stuck.length} 筆（超過 ${holdMax} 天就該由每日更新移除，代表排程或清理沒有在跑）：`, ...stuck.map((x) => `　${x}`)] : [], [
    ...(waiting.length ? [`另有 ${waiting.length} 筆保留中、排程會自動重讀，超過 ${holdMax} 天還讀不準會自動移除：${waiting.join('、')}`] : []),
    ...(manual.length ? [`另有 ${manual.length} 筆人工保留（站主自己設的，不算在這一項裡；要解除請改品牌檔）：${manual.join('、')}`] : []),
  ]);
  add('H6', `已上架的紀錄都在 ${VERIFIED_MAX_DAYS} 天內查核過`, old.length ? [`已上架而超過 ${VERIFIED_MAX_DAYS} 天沒有重新查核的紀錄有 ${old.length} 筆（重讀排不到，或內頁一直讀不到）：`, ...old] : []);

  // H7
  add('H7', '沒有時好時壞的品牌', autos.flatMap((id) => {
    const recent = brand(id)?.recent || '';
    const okCount = [...recent].filter((c) => c === '1').length;
    return recent.length >= 7 && okCount < 5 ? [[id, `${id}：最近 7 個有執行的日子只有 ${okCount} 天對照成功（${recent}）。建議把它在 promos.config.json 改成 off（要人改設定檔，不會自動合併）。`]] : [];
  }));

  // H8（全站暫停時正式站本來就沒有店家活動，和開關關著一樣改看首頁；見 siteTarget）
  const h8 = [];
  if (!site || site.error || site.status !== 200) h8.push([siteOpen(cfg, state) && site?.status === 404 ? 'missing' : 'down', `讀不到正式站${site?.url ? `（${site.url}）` : ''}：${site?.error || (site ? `HTTP ${site.status}` : '沒有執行')}。${siteOpen(cfg, state) && site?.status === 404 ? '店家活動已經打開，正式站卻沒有 data/promos.json（建置可能退回「不輸出店家活動」了）。' : ''}`]);
  else if (siteOpen(cfg, state)) {
    let data = null;
    try { data = JSON.parse(site.body); } catch { /* 下面一起報 */ }
    if (!data || data.kind !== 'promos' || !Array.isArray(data.brands)) h8.push(['content', `正式站的 data/promos.json 不是預期的內容（${site.url}）。`]);
    else {
      if (data.builtFor !== today) h8.push(['stale-build', `正式站是 ${data.builtFor || '（沒寫）'} 建置的，不是今天（${today}）：半夜的重建或今天的部署沒有成功。`]);
      for (const id of autos) {
        const main = brand(id)?.reconciledAt;
        const live = data.brands.find((b) => b.channel === id)?.reconciledAt || null;
        if (isDate(main) && (!isDate(live) || live < main)) h8.push([id, `${id}：正式站的對照日是 ${live || '（沒有）'}，比主線的 ${main} 舊（資料合併了但還沒部署上去）。`]);
      }
    }
  } else {
    const built = (String(site.body).match(/<body\b[^>]*\sdata-built="(\d{4}-\d{2}-\d{2})"/) || [])[1];
    if (built !== today) h8.push([built ? 'stale-build' : 'content', `正式站首頁是 ${built || '（讀不到 data-built）'} 建置的，不是今天（${today}）：半夜的重建沒有成功。`]);
  }
  add('H8', '正式站今天有重建', h8);

  // H9
  add('H9', '沒有等人確認的品牌', autos.filter((id) => brand(id)?.review === true)
    .map((id) => [id, `${id}：review 是 true（護欄擋下過大量消失，整個品牌先收起來了）。${brand(id).vanished?.length ? `已經從官網拿掉的是：${brand(id).vanished.join('、')}。` : ''}請對照官網確認後，在 GitHub 網頁上把 data/promo-state.json 裡這個品牌的 review 改回 false，vanished 與 partial 那兩行不要動：真的下架的不會再顯示，讀錯的之後會由每日更新恢復。`]));

  // H10
  add('H10', '新公告沒有連續三天整理不完', autos.flatMap((id) => {
    const days = [state, history[0], history[1]].map((s) => s?.brands?.[id]?.backlog);
    return days.every((n) => Number.isInteger(n) && n > 0) ? [[id, `${id}：連續 3 天都有沒整理的新公告（今天 ${days[0]} 則、昨天 ${days[1]} 則、前天 ${days[2]} 則）。`]] : [];
  }));

  // H11：清單讀到了，但今天排的新項目一項都沒讀到（例如內容全在圖上而圖片額度用完）。不報的話看起來和一切正常一樣
  const ran = autos.filter((id) => brand(id)?.checkedAt === today);
  add('H11', '清單對照成功的品牌，待辦也有讀到', ran.filter((id) => brand(id).todoAsked > 0 && brand(id).todoRead === 0)
    .map((id) => [id, `${id}：清單對照成功，但待辦都沒讀到（今天排了 ${brand(id).todoAsked} 項）。${brand(id).status === 'quota' ? '今天的圖片或請求額度用完了。' : ''}`]),
  ran.filter((id) => brand(id).status === 'quota').map((id) => `${id}：${STATUS_TEXT.quota}，有內容留到下一次。`));

  // H12：全聯的檔期頁（edm）每一檔共用同一個網址，換檔之後舊紀錄的官方連結會連到新的一檔
  const EDM = /^edm-(\d{8})$/;
  const seenPx = Object.entries(state.seen?.pxmart || {}).filter(([k, s]) => EDM.test(k) && s.last === state.brands?.pxmart?.checkedAt).map(([k]) => k).sort();
  const nowEdm = seenPx.at(-1);
  add('H12', '共用網址的檔期頁沒有連到別檔', nowEdm ? (docs.pxmart || [])
    .filter((r) => EDM.test(r.sourceKey) && r.sourceKey < nowEdm && isLive(r, today))
    .map((r) => [r.id, `${r.id}：檔期頁已經換成 ${nowEdm}，這筆的官方連結點過去是別檔的內容。請對照官網，已經換檔就把 withdrawnAt 設成今天。`]) : []);

  // H13：每週一的抽查樣本由排程代理核對並留言。週一當天不查（代理排在看門狗之後）；沒有抽查議題、樣本是空的也不查
  const h13 = [];
  const h13Notes = [];
  if (isoWeekday(today) !== 1) {
    const monday = addDays(today, 1 - isoWeekday(today));
    const sample = audit?.issue ? parseAuditIssue(audit.issue.body) : null;
    if (!audit) h13Notes.push('這次讀不到抽查議題或上面的留言，無法檢查這週的抽查有沒有結果；不算不成立，明天會再檢查。');
    else if (sample && !sample.date) h13Notes.push(`抽查議題 #${audit.issue.number} 的內文第一行讀不出樣本日期，無法檢查；下週一更新樣本時會整份覆蓋。`);
    else if (sample?.ids.length && !audit.comments.some((c) => isAuditResult(c, monday))) {
      if (sample.date === monday) h13.push(['missing', `抽查議題 #${audit.issue.number} 還沒有這週（樣本日期 ${monday}）的核對結果，代表每週抽查的排程沒有跑，或中途停下了。請看排程「${AUDIT_JOB}」的執行紀錄，也可以手動觸發它補做；結果留言出現後，下一次檢查（每天 16:37）這一項就恢復正常。由別的帳號留的言不算。`]);
      else h13.push(['stale-sample', `抽查議題 #${audit.issue.number} 的樣本還是 ${sample.date} 的，這週一（${monday}）沒有換成新的，代表看門狗週一沒有跑完，所以這週沒有東西可以核對。請看 promos-daily.yml 那天的執行紀錄；樣本只在週一更新，下週一會重新抽。`]);
    }
  }
  add('H13', '每週抽查有結果', h13, h13Notes);

  return { ok: checks.every((c) => c.ok), checks };
}

/** 不急著處理的項目：照樣列在議題裡，但不為它另外留言（H5 的原因是排程沒跑時，H1 會另外通知）。 */
export const QUIET_CHECKS = ['H5', 'H10'];
const MARK = 'promo-health-keys';
/** 這次不成立的代號（不含 QUIET_CHECKS）。 */
export const urgentKeys = (result) => [...new Set(result.checks.filter((c) => !c.ok && !QUIET_CHECKS.includes(c.id)).flatMap((c) => c.keys))].sort();
/** 議題內文最後一行藏著上一次的代號；讀不到（舊格式或被人改過）回傳 null。 */
export function previousKeys(body) {
  const m = String(body ?? '').match(new RegExp(`<!-- ${MARK}:([\\w:. -]*) -->`));
  return m ? m[1].split(' ').filter(Boolean) : null;
}
/**
 * 和上一次的議題內文比，這次新出現的狀況要另外留的言；沒有新的回傳 null。
 * prev 是 null 代表議題還沒開（開議題本身就會通知）。讀不到上一次的代號時，寧可多留一次。
 */
export function healthComment(result, { today, prev }) {
  if (prev === null || prev === undefined) return null;
  const old = new Set(previousKeys(prev) || []);
  const rows = result.checks.filter((c) => !c.ok && !QUIET_CHECKS.includes(c.id)).flatMap((c) => c.lines.filter((_, i) => !old.has(c.keys[i])).map((l) => `- ${c.id}　${l.trim()}`));
  return rows.length ? [`${today} 新出現的狀況（上面的內文已經更新成今天的完整結果）：`, '', ...rows].join('\n') + '\n' : null;
}

/** 看門狗議題的內文（每天覆蓋）。 */
export function healthMarkdown(result, { today, enabled, paused = false, siteUrl }) {
  const bad = result.checks.filter((c) => !c.ok);
  const lines = [
    `店家活動看門狗｜${today}（台灣日期）`,
    '',
    result.ok ? '全部正常。' : `有 ${bad.length} 項不成立：${bad.map((c) => c.id).join('、')}。每一項代表什麼、該怎麼處理，見 docs/PROMOS_RUNBOOK.md 的「看門狗議題」一節。`,
    !enabled ? '（店家活動目前是關閉的影子期：照樣檢查，正式站那一項改看首頁的建置日期。）' : paused ? '（店家活動目前由站主整個暫停：照樣檢查，正式站那一項改看首頁的建置日期。）' : '',
    '',
  ];
  for (const c of result.checks) {
    lines.push(`### ${c.id}　${c.ok ? '正常' : '不成立'}：${c.title}`);
    for (const l of c.lines) lines.push(`- ${l}`);
    for (const l of c.notes || []) lines.push(`- （提醒）${l}`);
    lines.push('');
  }
  lines.push(`這張議題由 promos-daily.yml 的 health 工作每天覆蓋；全部正常時自動關閉。檢查的正式站：${siteUrl || '（沒有）'}。這個工作不讀任何品牌官網。`);
  lines.push('', `<!-- ${MARK}: ${urgentKeys(result).join(' ')} -->`);
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n') + '\n';
}

// 用日期當種子的亂數：同一天重跑抽到同一批，方便對照
function seeded(seedText) {
  let h = 2166136261;
  for (const ch of seedText) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return () => { h += 0x6D2B79F5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const shuffle = (list, rand) => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/**
 * 每週一的抽查樣本：從已上架的紀錄裡抽 5 筆，圖片來源至少 3 筆（不足就全抽）。不是週一回傳 null。
 */
export function auditSample({ cfg, docs = {}, today, force = false }) {
  if (!force && isoWeekday(today) !== 1) return null;
  const autos = cfg.brands.filter((b) => b.tier === 'auto').map((b) => b.channel);
  const live = autos.flatMap((id) => (docs[id] || []).filter((r) => isLive(r, today)).map((r) => ({ ...r, channel: id })));
  const rand = seeded(`promo-audit ${today}`);
  const images = shuffle(live.filter((r) => r.source.method === 'image'), rand).slice(0, AUDIT_IMAGES);
  const rest = shuffle(live.filter((r) => !images.some((x) => x.id === r.id)), rand).slice(0, AUDIT_SIZE - images.length);
  return [...images, ...rest];
}

/** 抽查議題的內文。 */
export function auditMarkdown(sample, { today }) {
  const lines = [
    `店家活動每週抽查｜${today}（台灣日期）`,
    '',
    sample.length ? `下面 ${sample.length} 筆由排程代理在每週一下午自動對照官方頁面，結果會留言在這張議題。站主想自己抽看，直接點官方連結就可以。` : '目前沒有已上架的紀錄，這週沒有東西可以抽查。',
    '連續兩週發現圖片來源有錯時，代理會另外開一張標籤 promo-review 的議題，請站主決定要不要把 promos.config.json 的 imageSources 改成 off；代理不會自己改設定。',
    '',
  ];
  for (const r of sample) {
    lines.push(`- [ ] \`${r.id}\`（${r.channel}${r.source.method === 'image' ? '，圖片來源' : ''}）`);
    lines.push(`  - 本站寫的期間：${periodOf(r)}（官方原文：「${r.period?.text || ''}」）`);
    lines.push(`  - 摘要：${r.title}｜${r.summary}`);
    lines.push(`  - 官方連結：${r.source.url}${r.source.image ? `（活動圖：${r.source.image}）` : ''}`);
  }
  return lines.join('\n') + '\n';
}

// ---------- 讀檔、讀正式站、讀前幾天的狀態檔 ----------

/** 讀 --audit-in 的檔：{ issue: { number, body } 或 null, comments: [...] }。沒有檔、不是 JSON、形狀不對都回 null（H13 列成無法檢查）。 */
export function readAuditIn(file) {
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'));
    const issueOk = d?.issue === null || (Number.isInteger(d?.issue?.number) && typeof d.issue.body === 'string');
    return issueOk && Array.isArray(d.comments) ? { issue: d.issue, comments: d.comments } : null;
  } catch { return null; }
}

const run = (cmd, args, opts = {}) => new Promise((done) => {
  execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, ...opts }, (err, stdout, stderr) => done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

/** 對本站自己的正式網址發一個請求（比照 check-sources.mjs，用 curl）。 */
export async function curlSite(url) {
  const r = await run('curl', ['-sS', '--proto', '=https', '--max-time', '30', '--max-filesize', String(5 * 1024 * 1024), '--compressed',
    '-A', 'shengqian-luopan-health/1.0', '-o', '-', '-w', '\n%{http_code}', '--', url]);
  if (r.code !== 0) return { url, status: 0, body: '', error: `連不上（curl 結束碼 ${r.code}）` };
  const cut = r.stdout.lastIndexOf('\n');
  return { url, status: Number(r.stdout.slice(cut + 1)) || 0, body: r.stdout.slice(0, cut), error: null };
}

/** 正式站現在應不應該有店家活動：總開關開著，而且站主沒有整個暫停。 */
const siteOpen = (cfg, state) => cfg.enabled === true && state?.paused !== true;

/** H8 要讀的網址；主機出現在任何品牌的白名單裡就拒絕（這支程式不讀品牌官網）。 */
export function siteTarget(cfg, env = process.env, state = null) {
  const { url } = resolveSiteUrl(env);
  const host = new URL(url).hostname;
  if (cfg.brands.some((b) => (b.hosts || []).includes(host))) throw new Error(`本站網址的主機 ${host} 出現在品牌白名單裡，看門狗不讀品牌官網`);
  return { siteUrl: url, target: siteOpen(cfg, state) ? `${url}/data/promos.json` : `${url}/` };
}

/** 主線在某個台灣日期結束時的狀態檔（從 git 歷史讀；讀不到回 null）。 */
export async function stateOn(root, date) {
  const before = `${addDays(date, 0)}T23:59:59+08:00`;
  const log = await run('git', ['-C', root, 'log', '-1', '--format=%H', `--before=${before}`, '--', 'data/promo-state.json']);
  const sha = log.stdout.trim();
  if (log.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return null;
  const show = await run('git', ['-C', root, 'show', `${sha}:data/promo-state.json`]);
  if (show.code !== 0) return null;
  try { return JSON.parse(show.stdout); } catch { return null; }
}

export function loadDocs(root, cfg) {
  const docs = {};
  for (const b of cfg.brands) {
    const file = join(root, 'data/catalog', `promos-${b.channel}.json`);
    if (!existsSync(file)) continue;
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    docs[b.channel] = Array.isArray(doc?.promos) ? doc.promos : [];
  }
  return docs;
}

/**
 * 整個流程（讀檔 → 檢查 → 產生議題內文）。deps 可以換掉對外的部分（測試用）：
 *   fetchSite(url) → { url, status, body, error }；stateOn(date) → 狀態檔或 null；now() → 毫秒
 */
export async function runHealth({ root = ROOT, env = process.env, prs = [], prev = null, audit = null, deps = {} } = {}) {
  const cfg = loadPromoConfig(root, env);
  if (!cfg) throw new Error('缺少 promos.config.json');
  const state = loadPromoState(root, env);
  const now = deps.now ? deps.now() : Date.now();
  const today = env.BUILD_DATE && isDate(env.BUILD_DATE) ? env.BUILD_DATE : taiwanDate(now);
  const docs = loadDocs(root, cfg);
  const { siteUrl, target } = siteTarget(cfg, env, state);
  const site = await (deps.fetchSite || curlSite)(target);
  const past = deps.stateOn || ((date) => stateOn(root, date));
  const history = [await past(addDays(today, -1)), await past(addDays(today, -2))];
  const result = checkHealth({ cfg, state, docs, today, prs, nowMs: now, site, history, audit });
  const sample = auditSample({ cfg, docs, today });
  // 印給人看的摘要：第一行是結論
  const output = [result.ok ? '要關議題' : '要開議題'];
  for (const c of result.checks) {
    output.push(`${c.id} ${c.ok ? '正常' : '不成立'}：${c.title}`);
    for (const l of c.lines) output.push(`  ${l}`);
    for (const l of c.notes || []) output.push(`  （提醒）${l}`);
  }
  if (sample) output.push(`今天是週一：抽查樣本 ${sample.length} 筆（圖片來源 ${sample.filter((x) => x.source.method === 'image').length} 筆）`);
  return {
    today, result, sample, output, siteUrl, target,
    markdown: healthMarkdown(result, { today, enabled: cfg.enabled, paused: state.paused === true, siteUrl }),
    comment: healthComment(result, { today, prev }),
    auditMarkdown: sample ? auditMarkdown(sample, { today }) : null,
  };
}

async function main(argv) {
  const args = {};
  for (const a of argv) {
    const m = a.match(/^--(prs|prev|out|comment-out|audit-out|audit-in)=(.+)$/);
    if (!m) throw new Error(`看不懂的參數：${a}`);
    args[m[1]] = m[2];
  }
  let prs = [];
  if (args.prs) {
    prs = JSON.parse(readFileSync(args.prs, 'utf8'));
    if (!Array.isArray(prs)) throw new Error('--prs 的檔案內容要是陣列');
  }
  // 議題還沒開時，流程會給一個空的檔案
  const prevText = args.prev && existsSync(args.prev) ? readFileSync(args.prev, 'utf8') : '';
  const r = await runHealth({ prs, prev: prevText.trim() ? prevText : null, audit: args['audit-in'] ? readAuditIn(args['audit-in']) : null });
  writeFileSync(args.out || 'promo-health.md', r.markdown);
  if (r.comment) writeFileSync(args['comment-out'] || 'promo-health-comment.md', r.comment);
  if (r.auditMarkdown) writeFileSync(args['audit-out'] || 'promo-audit.md', r.auditMarkdown);
  console.log(r.output.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `health=${r.result.ok ? 'close' : 'open'}\nnotify=${r.comment ? 'yes' : 'no'}\naudit=${r.sample ? 'yes' : 'no'}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => { console.error(`promo-health 出錯：${err.message}`); process.exitCode = 1; });
}
