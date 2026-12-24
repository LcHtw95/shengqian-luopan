#!/usr/bin/env node
// 省錢羅盤｜店家活動的總開關（promos.config.json 的 enabled）：切換，以及確認建置結果和開關一致。
//
//   node scripts/promo-switch.mjs --set=on|off|flip   只改 enabled 這一個值，檔案其他地方一個字都不動
//   node scripts/promo-switch.mjs --verify[=<輸出資料夾>]   建置完之後用（預設 dist）：開著就要有店家活動頁，關著就不能有
//
// ci.yml 用它把「關」與「開」各跑一輪；要打開或關掉正式站的店家活動時也可以用它改檔，改完照一般審核送出（這個檔不會自動合併）。
// --verify 比的是合併結果（data/site/promos.json）寫的狀態：全站暫停（paused）時本來就不該有店家活動，不算錯。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 把設定檔文字裡最上層的 enabled 改成 mode（on、off、flip）指定的值，其他文字不動。改不成就丟錯。 */
export function setEnabled(text, mode) {
  const before = JSON.parse(text);
  if (typeof before.enabled !== 'boolean') throw new Error('promos.config.json 的 enabled 必須是 true 或 false');
  if (!['on', 'off', 'flip'].includes(mode)) throw new Error('--set 只能是 on、off 或 flip');
  const want = mode === 'flip' ? !before.enabled : mode === 'on';
  const after = text.replace(/^(\s*\{\s*"enabled"\s*:\s*)(?:true|false)/, `$1${want}`);
  const doc = JSON.parse(after);
  if (doc.enabled !== want || JSON.stringify({ ...doc, enabled: null }) !== JSON.stringify({ ...before, enabled: null })) throw new Error('改不動 enabled：它必須是 promos.config.json 的第一個欄位');
  return { text: after, enabled: want };
}

/** 建置結果和開關對不對得上。回傳問題（空陣列表示一致）。merged 是 data/site/promos.json 的內容。 */
export function verifyBuild(config, merged, has) {
  const out = [];
  if (!merged || merged.kind !== 'promos') return ['讀不到合併結果 data/site/promos.json：先執行 node scripts/merge-research.mjs'];
  if (merged.enabled !== config.enabled) out.push(`設定檔的 enabled 是 ${config.enabled}，合併結果卻是 ${merged.enabled}：合併後又改了設定，或合併時店家活動的資料有問題`);
  const want = merged.enabled === true && merged.paused !== true;
  for (const f of ['promos/index.html', 'data/promos.json']) if (has(f) !== want) out.push(`店家活動${want ? '開著' : '關著（或全站暫停）'}，輸出${want ? '卻沒有' : '卻有'} ${f}`);
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const file = join(root, 'promos.config.json');
  const [arg = ''] = process.argv.slice(2);
  try {
    if (arg.startsWith('--set=')) {
      const r = setEnabled(readFileSync(file, 'utf8'), arg.slice(6));
      writeFileSync(file, r.text);
      console.log(`店家活動的總開關：${r.enabled ? '開（true）' : '關（false）'}。要重新合併與建置才會生效`);
    } else if (arg === '--verify' || arg.startsWith('--verify=')) {
      const dist = resolve(root, arg.slice(9) || 'dist');
      let merged = null;
      try { merged = JSON.parse(readFileSync(join(root, 'data/site/promos.json'), 'utf8')); } catch { /* verifyBuild 會說明 */ }
      const problems = verifyBuild(JSON.parse(readFileSync(file, 'utf8')), merged, (f) => existsSync(join(dist, f)));
      if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
      console.log(`店家活動${merged.enabled && !merged.paused ? '開著，輸出有店家活動頁' : '關著，輸出沒有店家活動'}：和設定一致`);
    } else throw new Error('用法：node scripts/promo-switch.mjs --set=on|off|flip，或 --verify[=<輸出資料夾>]');
  } catch (e) { console.error(e.message); process.exit(1); }
}
