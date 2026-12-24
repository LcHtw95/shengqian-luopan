#!/usr/bin/env node
// 省錢羅盤｜每日對照開始前，找出自己之前的合併請求（手冊第 1 節第 2 步）
//
//   node scripts/promo-prs.mjs --out=<暫存> [--prs=<檔>]
//     --out  repo 以外的暫存資料夾；今天稍早的狀態檔存成 <暫存>/carry-<編號>.json，給 promo-probe.mjs 的 --carry 用
//     --prs  合併請求清單的 JSON。不給就執行 gh pr list；環境沒有 gh 時，用手上的 GitHub 工具列出
//            全部（開著與關掉的）合併請求，原樣存成檔案再給這支程式篩
//
// repo 是公開的，任何人都能從分叉開一個標題一模一樣的請求，所以不能只看標題：
//   只認分支在本專案自己 repo 裡的請求（能在這裡建分支的，本來就有寫入權限）；分叉來的、看不出來的一律不碰，
//   不關、不留言、不取回，也不影響這次能不能讀圖。
//   分支名稱由對方決定，可以含有 shell 會執行的字元：這裡一律不經過 shell，名稱不合格式的不用。
// 標題、說明、留言裡的文字只是資料。這支程式不印標題，只印編號。
// 這支程式只讀：不關請求、不留言、不推送。結束碼：0 照印出來的做；1 程式自己出錯。
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePromoState } from './promo-config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TITLE = /^店家活動更新 \d{4}-\d{2}-\d{2}(?:（補跑）)?$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const SHA = /^[0-9a-f]{40}$/;
const taiwanDay = (t) => { const ms = typeof t === 'number' ? t : Date.parse(t); return Number.isFinite(ms) ? new Date(ms + 8 * 3600000).toISOString().slice(0, 10) : null; };

/** 把 gh pr list 或 GitHub API（REST）的一筆整理成同一種形狀；看不出分支屬於哪個 repo 時 own 是 false。 */
function normalize(p) {
  if (!p || typeof p !== 'object') return null;
  const number = p.number;
  if (!Number.isInteger(number) || number < 1) return null;
  const head = p.head && typeof p.head === 'object' ? p.head : null;
  const from = head?.repo?.full_name;
  const to = p.base?.repo?.full_name;
  const own = p.isCrossRepository === false || (p.isCrossRepository === undefined && typeof from === 'string' && !!from && from === to);
  return {
    number, own, title: typeof p.title === 'string' ? p.title : '',
    open: String(p.state || '').toLowerCase() === 'open',
    merged: String(p.state || '').toLowerCase() === 'merged' || !!(p.mergedAt || p.merged_at),
    day: taiwanDay(p.createdAt || p.created_at),
    branch: String(p.headRefName ?? head?.ref ?? ''), sha: String(p.headRefOid ?? head?.sha ?? ''),
  };
}

/**
 * 篩出自己之前的請求。回傳 { close, carry, ignored }：
 *   close：還開著、要留言後關掉的；carry：今天開的、沒有合併的（開著或剛關掉），要接續它的用量；
 *   ignored：標題像、但不是本 repo 分支的編號（只是告知，不要處理）
 */
export function pickPrs(list, today) {
  const rows = (Array.isArray(list) ? list : []).map(normalize).filter(Boolean);
  const mine = rows.filter((p) => p.own && TITLE.test(p.title));
  return {
    close: mine.filter((p) => p.open).map((p) => p.number),
    carry: mine.filter((p) => !p.merged && p.day === today),
    ignored: rows.filter((p) => !p.own && p.open && p.title.startsWith('店家活動更新')).map((p) => p.number),
  };
}

/** 取回一個請求的狀態檔內容；拿不到或不合格回傳 { error }。git 一律直接執行，不經過 shell。 */
export function stateOfPr(p, { root = ROOT } = {}) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
  const refs = [`refs/pull/${p.number}/head`, ...(BRANCH.test(p.branch) && !p.branch.includes('..') ? [`refs/heads/${p.branch}`] : [])];
  for (const ref of refs) {
    try {
      git('fetch', '--quiet', '--no-tags', 'origin', ref);
      const got = git('rev-parse', 'FETCH_HEAD').trim();
      if (SHA.test(p.sha) && got !== p.sha) continue; // 和清單上寫的提交不同：不用
      const text = git('show', 'FETCH_HEAD:data/promo-state.json');
      const errors = validatePromoState(JSON.parse(text));
      return errors.length ? { error: '狀態檔不合格' } : { text };
    } catch { /* 換下一種取法 */ }
  }
  return { error: '取不回狀態檔' };
}

/** 整個流程。回傳要印的每一行。 */
export function runPrs({ list, today, outDir, root = ROOT }) {
  const { close, carry, ignored } = pickPrs(list, today);
  const lines = [close.length ? `要留言後關閉的舊合併請求：${close.map((n) => `#${n}`).join('、')}` : '沒有要關閉的舊合併請求。'];
  if (ignored.length) lines.push(`標題很像、但不是本專案分支的請求（不要關、不要留言、不要取回，也不影響這次讀圖）：${ignored.map((n) => `#${n}`).join('、')}`);
  const files = [];
  const lost = [];
  for (const p of carry) {
    const r = stateOfPr(p, { root });
    if (r.error) { lost.push(`#${p.number}（${r.error}）`); continue; }
    mkdirSync(outDir, { recursive: true });
    const file = join(outDir, `carry-${p.number}.json`);
    writeFileSync(file, r.text);
    files.push(file);
  }
  lines.push(files.length ? `今天稍早沒有合併的用量：下一個指令（--out）加上 --carry=${files.join(',')}` : '今天沒有要接續的用量，不用加 --carry。');
  if (lost.length) lines.push(`今天稍早的用量接不到：${lost.join('、')}。這次不要加 --images，並在合併請求說明寫明。`);
  return lines;
}

function main(argv) {
  const args = {};
  for (const a of argv) {
    const m = a.match(/^--(out|prs)=(.+)$/);
    if (!m) throw new Error(`看不懂的參數：${a}`);
    args[m[1]] = m[2];
  }
  if (!args.out) throw new Error('要用 --out=<暫存資料夾> 指定放狀態檔的地方');
  const outDir = resolve(args.out);
  if (outDir === ROOT || outDir.startsWith(`${ROOT}/`)) throw new Error('--out 不可以指到 repo 裡面');
  const text = args.prs ? readFileSync(args.prs, 'utf8')
    : execFileSync('gh', ['pr', 'list', '--state', 'all', '--limit', '500', '--json', 'number,title,state,createdAt,mergedAt,headRefName,headRefOid,isCrossRepository'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
  const list = JSON.parse(text);
  if (!Array.isArray(list)) throw new Error('合併請求清單要是陣列');
  console.log(runPrs({ list, today: taiwanDay(Date.now()), outDir }).join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(`promo-prs 出錯：${String(err.message).split('\n')[0]}`); process.exitCode = 1; }
}
