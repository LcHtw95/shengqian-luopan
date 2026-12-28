#!/usr/bin/env node
// 省錢羅盤｜每週抽查的第一步：找出這次要核對哪幾筆（手冊附錄二）
//
//   node scripts/promo-audit.mjs
//
// 用 gh api 讀 GitHub 上的抽查議題與留言，加上 repo 裡的品牌檔與狀態檔，印出：要不要做、樣本日期、每一筆的品牌與清單鍵、
// 哪些品牌今天不能讀、哪些品牌可以當場更正、上週的圖片來源結果。不連任何品牌官網，不寫任何檔，不留言。
//
// repo 是公開的，議題與留言任何人都能寫，所以：
//   只認 github-actions[bot] 建立的抽查議題，而且只從內文取樣本日期與紀錄 id；留言只認 repo 擁有者帳號留、第一行是固定記號的。
//   其他文字一律不印。本站寫的期間、價格與摘要也不印：核對的人要先自己讀完官方內容，才打開紀錄比對。
// 第一行是結論：「要核對」以外的都不用往下做。
// 結束碼：0 照印出來的做；1 參數或程式自己出錯；3 讀不到 GitHub 上的議題或留言。
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPromoConfig, loadPromoState } from './promo-config.mjs';
import { isAuditResult, isLive, loadDocs, parseAuditIssue } from './promo-health.mjs';
import { repoOf } from './promo-prs.mjs';
import { addDays, isDate, isoWeekday } from '../src/assets/promo-core.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BOT = 'github-actions[bot]';
/** 今天的每日更新遇到這些就不再讀：官網或網路規則已經說了不行，換一個時間再試也算重試。 */
const NO_READ = ['http-403', 'http-429', 'robots-denied', 'redirect-out', 'proxy-blocked'];
/** 每日更新的補跑 15:07 開始、最多 30 分鐘；在這之前而今天還沒做完，就不要和它搶額度與狀態檔。 */
const DAILY_DONE_BY = '16:00';
/** 結果留言裡給下一週看的那一行（格式見手冊附錄二）。 */
const IMAGE_RESULT = /^圖片來源結果：(有不一致|沒有不一致|沒有查到任何一筆|這週樣本沒有圖片來源)(.*)$/m;
/** 那一行裡的紀錄 id 與原因：只取合格的 id 與三種固定的原因，其他字不取。 */
const IMAGE_CAUSE = /`([a-z0-9][a-z0-9-]{2,119})`(?:：(本站讀錯|官網後來改了|分不出來))?/g;
export function imageResult(body) {
  const m = String(body ?? '').match(IMAGE_RESULT);
  if (!m) return null;
  const ids = m[1] === '有不一致' ? [...m[2].matchAll(IMAGE_CAUSE)].map(([, id, why]) => `${id}（${why || '沒有寫原因'}）`) : [];
  return `${m[1]}${ids.length ? `：${ids.join('、')}` : ''}`;
}

export class ReadError extends Error {}

/** 讀抽查議題與留言。run(指令, 參數陣列) → 標準輸出，可以換掉（測試用）。回傳 { issue: { number, body } 或 null, comments }。 */
export function fetchAudit({ root = ROOT, run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] }) } = {}) {
  let slug = null;
  try { slug = repoOf(run('git', ['-C', root, 'remote', 'get-url', 'origin'])); } catch { /* 下面一起報 */ }
  if (!slug) throw new ReadError('從 origin 的網址看不出是哪個 GitHub repo');
  const get = (path) => {
    const all = [];
    for (let page = 1; page <= 50; page++) {
      let rows;
      try { rows = JSON.parse(run('gh', ['api', '--method', 'GET', `repos/${slug}/${path}per_page=100&page=${page}`])); }
      catch (err) { throw new ReadError(`gh api 讀不到（${err.code === 'ENOENT' ? '這個環境沒有 gh' : (String(err.stderr || '').trim() || err.message).split('\n')[0]}）`); }
      if (!Array.isArray(rows)) throw new ReadError('gh api 回傳的不是清單');
      all.push(...rows);
      if (rows.length < 100) return all;
    }
    throw new ReadError('超過 5000 筆，沒有讀完');
  };
  const mine = get('issues?state=open&labels=promo-audit&').filter((x) => x?.user?.login === BOT && !x.pull_request && Number.isInteger(x.number));
  const issue = mine.sort((a, b) => b.number - a.number)[0];
  if (!issue) return { issue: null, comments: [] };
  return {
    issue: { number: issue.number, body: String(issue.body ?? '') },
    comments: get(`issues/${issue.number}/comments?`).map((c) => ({ author_association: c?.author_association, first: String(c?.body ?? ''), body: String(c?.body ?? '') })),
  };
}

/** 整理成要印的內容（純函式）。hhmm 是現在的台灣時間，例如 17:13。回傳 { verdict, lines, sample }。 */
export function planAudit({ cfg, state, docs, audit, today, hhmm }) {
  const stop = (verdict, ...lines) => ({ verdict, lines, sample: [] });
  if (!audit.issue) return stop('沒有要核對的：找不到機器人建立、還開著的抽查議題');
  const { date, ids } = parseAuditIssue(audit.issue.body);
  const at = `抽查議題 #${audit.issue.number}`;
  if (!date) return stop(`沒有要核對的：${at} 的內文第一行讀不出樣本日期`);
  if (!ids.length) return stop(`沒有要核對的：${at} 的樣本（${date}）是空的`);
  const monday = addDays(today, 1 - isoWeekday(today));
  const stale = date === monday ? [] : [`注意：樣本日期是 ${date}，不是這週一（${monday}），代表看門狗這週一沒有更新樣本。寫進最後回報。`];
  if (audit.comments.some((c) => isAuditResult(c, date))) return stop(`已經核對過：${at} 的樣本 ${date} 已經有結果留言，不用再做`, ...stale);

  const autos = cfg.brands.filter((b) => b.tier === 'auto').map((b) => b.channel);
  const doneToday = (id) => state.run?.date === today && state.brands[id]?.checkedAt === today && state.brands[id]?.reconciledAt === today;
  if (hhmm < DAILY_DONE_BY && !autos.every(doneToday)) return stop(`還不能核對：今天的每日更新還沒做完，${DAILY_DONE_BY} 之後再執行`, ...stale);

  const records = new Map(autos.flatMap((id) => (docs[id] || []).map((r) => [r.id, { r, brand: id }])));
  const blocked = (id) => (state.brands[id]?.checkedAt === today && NO_READ.includes(state.brands[id].status) ? state.brands[id].status : null);
  const sample = ids.map((id) => {
    const hit = records.get(id);
    if (!hit || !isLive(hit.r, today)) return { id, state: 'gone' };
    const { r, brand } = hit;
    return { id, brand, key: r.sourceKey, image: r.source.method === 'image', state: blocked(brand) ? 'blocked' : 'read', why: blocked(brand) };
  });
  const read = sample.filter((x) => x.state === 'read');
  const brands = [...new Set(read.map((x) => x.brand))];
  const fixable = brands.filter((id) => doneToday(id) && ['ok', 'quota'].includes(state.brands[id].status) && state.paused !== true && state.brands[id].paused !== true && state.brands[id].review !== true);
  const last = audit.comments.filter((c) => isAuditResult(c, addDays(date, -7))).at(-1);
  const lines = [
    `今天的台灣日期：${today}`,
    `${at}，樣本日期 ${date}，${sample.length} 筆：`,
    ...sample.map((x, i) => `${i + 1}. ${x.id}　${x.state === 'gone' ? '樣本已不在架上' : `品牌 ${x.brand}　key ${x.key}　${x.image ? '圖片來源' : '文字來源'}${x.why ? `　今天不讀（每日更新記的是 ${x.why}）` : ''}`}`),
    `要讀的品牌（--only）：${brands.join(',') || '沒有'}`,
    ...brands.map((id) => {
      const of = read.filter((x) => x.brand === id);
      const pics = [...new Set(of.filter((x) => x.image).map((x) => x.key))];
      return `  ${id}：--fetch=${id} --keys=${[...new Set(of.map((x) => x.key))].join(',')}${pics.length ? ` --images=${pics.join(',')}` : ''}`;
    }),
    `可以當場更正的品牌：${fixable.join('、') || '沒有'}${fixable.length < brands.length ? '（其他品牌今天的每日更新沒有對照成功，或正由站主收起來，這次只回報不更正）' : ''}`,
    `上週（樣本日期 ${addDays(date, -7)}）的圖片來源結果：${last ? imageResult(last.body) || '留言裡讀不出來' : '沒有紀錄'}`,
    ...stale,
  ];
  return { verdict: '要核對', lines, sample };
}

function main(argv) {
  if (argv.length) throw new Error(`看不懂的參數：${argv[0]}`);
  const cfg = loadPromoConfig(ROOT);
  if (!cfg) throw new Error('缺少 promos.config.json');
  const env = process.env.BUILD_DATE; // 測試用，和 --today 一樣
  const now = new Date(Date.now() + 8 * 3600000).toISOString();
  const r = planAudit({ cfg, state: loadPromoState(ROOT), docs: loadDocs(ROOT, cfg), audit: fetchAudit(), today: env && isDate(env) ? env : now.slice(0, 10), hhmm: now.slice(11, 16) });
  console.log([r.verdict, ...r.lines].join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (err) {
    console.error(err instanceof ReadError ? `讀不到抽查議題：${err.message}` : `promo-audit 出錯：${String(err.message).split('\n')[0]}`);
    process.exitCode = err instanceof ReadError ? 3 : 1;
  }
}
