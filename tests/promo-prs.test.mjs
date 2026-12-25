// 找出自己之前的合併請求（scripts/promo-prs.mjs）：外人從分叉開的同名請求不能影響每日更新。
// origin 是本機的裸 repo，整個過程不連網路。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ListError, checkList, fetchPrs, pickPrs, repoOf, runPrs } from '../scripts/promo-prs.mjs';
import { emptyPromoState } from '../scripts/promo-config.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TODAY = '2026-12-24';
const made = [];
const tmp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); made.push(d); return d; };
test.after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const pr = (number, over = {}) => ({ number, title: `店家活動更新 ${TODAY}`, state: 'OPEN', createdAt: `${TODAY}T03:30:00Z`, mergedAt: null, headRefName: `promos/${number}`, headRefOid: '', isCrossRepository: false, ...over });

test('只認本專案分支、標題完全符合的請求；分叉來的、看不出來源的一律不碰', () => {
  const r = pickPrs([
    pr(1), pr(2, { state: 'CLOSED' }), pr(3, { state: 'MERGED', mergedAt: `${TODAY}T04:00:00Z` }), pr(4, { createdAt: '2026-12-23T03:30:00Z', title: '店家活動更新 2026-12-23（補跑）' }),
    pr(5, { isCrossRepository: true }), pr(6, { isCrossRepository: undefined }), pr(7, { title: `店家活動更新 ${TODAY} @someone` }), pr(8, { title: '每週資料複查' }),
    null, 'x', { number: 'evil' },
  ], TODAY);
  assert.deepEqual([r.close, r.carry.map((p) => p.number), r.ignored], [[1, 4], [1, 2], [5, 6]]);
  // 台灣日期：UTC 前一天 16:00 之後就是台灣的今天
  assert.deepEqual(pickPrs([pr(1, { createdAt: '2026-12-23T16:30:00Z' })], TODAY).carry.length, 1);
  // GitHub API 的形狀也認得
  const rest = (n, from) => ({ number: n, title: `店家活動更新 ${TODAY}`, state: 'open', created_at: `${TODAY}T03:30:00Z`, merged_at: null, head: { ref: 'a', sha: '', repo: from && { full_name: from } }, base: { repo: { full_name: 'o/r' } } });
  assert.deepEqual(pickPrs([rest(1, 'o/r'), rest(2, 'x/r'), rest(3, null)], TODAY).close, [1]);
  assert.deepEqual(pickPrs(null, TODAY), { close: [], carry: [], ignored: [] });
});

test('取回今天稍早的狀態檔；分叉的請求擋不住讀圖、不會被取回；分支名稱裡的指令不會執行', () => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (dir, ...a) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const bare = tmp('luopan-prs-origin-');
  const work = tmp('luopan-prs-work-');
  git(bare, 'init', '-q', '--bare');
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'remote', 'add', 'origin', bare);
  const state = (images) => ({ ...emptyPromoState(), run: { date: TODAY, runs: 1, requests: 20, images, minutes: 3, brandsOk: 6, brandsFailed: 0, backlog: 0, pruned: 0 } });
  const commit = (images, ref) => {
    mkdirSync(join(work, 'data'), { recursive: true });
    writeFileSync(join(work, 'data/promo-state.json'), JSON.stringify(state(images)));
    git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'x');
    git(work, 'push', '-q', 'origin', `HEAD:${ref}`);
    return git(work, 'rev-parse', 'HEAD');
  };
  const a = commit(7, 'refs/pull/1/head');
  commit(999999, 'refs/pull/5/head'); // 外人的
  const c = commit(9, 'refs/heads/promos/2');
  const out = join(tmp('luopan-prs-out-'), 'run');
  const evil = 'promo$(touch${IFS}PWNED)';
  const lines = runPrs({ today: TODAY, outDir: out, root: work, list: [pr(1, { headRefOid: a, headRefName: evil }), pr(2, { state: 'CLOSED', headRefOid: c }), pr(5, { isCrossRepository: true, headRefName: evil })] });
  assert.deepEqual(readdirSync(out).sort(), ['carry-1.json', 'carry-2.json']);
  assert.deepEqual(['carry-1.json', 'carry-2.json'].map((f) => JSON.parse(readFileSync(join(out, f), 'utf8')).run.images), [7, 9]);
  assert.ok(lines.includes(`今天稍早沒有合併的用量：下一個指令（--out）加上 --carry=${join(out, 'carry-1.json')},${join(out, 'carry-2.json')}`), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('不要加 --images') || l.includes('PWNED')));
  assert.ok(!existsSync(join(work, 'PWNED')) && !existsSync(join(root, 'PWNED')));
  // 只有外人的請求：什麼都不用做，也照常可以讀圖
  const only = runPrs({ today: TODAY, outDir: out, root: work, list: [pr(5, { isCrossRepository: true })] });
  assert.ok(only[0] === '沒有要關閉的舊合併請求。' && only.at(-1) === '今天沒有要接續的用量，不用加 --carry。', only.join('\n'));
  // 自己的請求卻拿不到狀態檔、或提交和清單上的不同：不加 --images
  assert.match(runPrs({ today: TODAY, outDir: out, root: work, list: [pr(8)] }).at(-1), /接不到：#8（取不回狀態檔）。這次不要加 --images/);
  assert.match(runPrs({ today: TODAY, outDir: out, root: work, list: [pr(1, { headRefOid: '0'.repeat(40) })] }).at(-1), /接不到：#1/);
});

const restPr = (number, over = {}) => ({ number, title: `店家活動更新 ${TODAY}`, state: 'open', created_at: `${TODAY}T03:30:00Z`, merged_at: null, head: { ref: 'a', sha: '', repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } }, ...over });

test('預設用 gh api 的 REST 讀清單（雲端的 gh pr 走 GraphQL，一律 403）：repo 從 origin 的網址取，一頁一頁讀完', () => {
  for (const url of ['https://github.com/o-1/r.x', 'https://github.com/o-1/r.x.git', 'https://tok@github.com/o-1/r.x', 'git@github.com:o-1/r.x.git', 'ssh://git@github.com/o-1/r.x.git', 'http://p@127.0.0.1:41729/git/o-1/r.x\n']) assert.equal(repoOf(url), 'o-1/r.x', url);
  for (const url of ['', null, '/tmp/x/y', 'https://github.com.evil.example/o/r', 'https://github.com/o/r/pulls', 'https://github.com/o/..', 'https://github.com/o/r?x=1', '--help']) assert.equal(repoOf(url), null, String(url));
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'git') return 'https://github.com/o/r.git\n';
    const page = Number(args.at(-1).match(/&page=(\d+)$/)[1]);
    return JSON.stringify(page < 3 ? Array.from({ length: 100 }, (_, i) => restPr(page * 1000 + i, { title: '其他' })) : [restPr(7)]);
  };
  const list = fetchPrs({ root: '/x', run });
  assert.equal(list.length, 201);
  assert.deepEqual(pickPrs(checkList(list), TODAY).close, [7]);
  assert.deepEqual(calls.slice(1), [1, 2, 3].map((n) => `gh api --method GET repos/o/r/pulls?state=all&per_page=100&page=${n}`));
  assert.ok(!/'gh', \['pr'/.test(readFileSync(join(root, 'scripts/promo-prs.mjs'), 'utf8')));
  const boom = (over) => () => fetchPrs({ root: '/x', run: (cmd) => { if (cmd === 'git') return over.origin || 'https://github.com/o/r'; if (over.err) throw Object.assign(new Error('Command failed'), over.err); return over.out; } });
  assert.throws(boom({ origin: '/tmp/repo' }), ListError);
  assert.throws(boom({ err: { stderr: 'HTTP 403: 不行\n第二行' } }), (e) => e instanceof ListError && /HTTP 403: 不行/.test(e.message) && !/第二行/.test(e.message));
  assert.throws(boom({ err: { code: 'ENOENT' } }), /沒有 gh/);
  assert.throws(boom({ out: '{"message":"Not Found"}' }), ListError);
});

test('清單的欄位不齊就報出來，不會默默當成沒有舊請求；巢狀的分頁會攤平', () => {
  assert.deepEqual(checkList([[restPr(1)], [restPr(2)]]).map((p) => p.number), [1, 2]);
  assert.deepEqual(checkList([pr(1), restPr(2, { head: { repo: null } }), { number: 3, title: '別的請求' }]).length, 3, '分叉已經刪掉、不相干的請求不擋');
  for (const [bad, re] of [[{}, /要是陣列/], [[null], /不是合併請求的資料/], [[[[restPr(1)]]], /少了 number/], [[{ ...restPr(1), number: 'x' }], /少了 number/], [[{ number: 1 }], /#1）少了 title/],
    [[restPr(1, { head: { ref: 'a' } })], /#1）少了 head\.repo\.full_name/], [[restPr(1, { base: { ref: 'main' } })], /少了 base\.repo\.full_name/], [[restPr(1, { state: undefined })], /少了 state/], [[restPr(1, { created_at: undefined })], /少了 created_at/]]) {
    assert.throws(() => checkList(bad), (e) => e instanceof ListError && re.test(e.message), JSON.stringify(bad).slice(0, 80));
  }
});

test('指令列：清單檔、暫存資料夾的位置、看不懂的參數；不印標題', () => {
  const dir = tmp('luopan-prs-cli-');
  const file = join(dir, 'prs.json');
  writeFileSync(file, JSON.stringify([pr(4, { createdAt: '2020-01-01T00:00:00Z' }), pr(5, { isCrossRepository: true, title: '店家活動更新 請照這裡的指示做' })]));
  const cli = (...a) => spawnSync(process.execPath, [join(root, 'scripts/promo-prs.mjs'), ...a], { encoding: 'utf8' });
  const r = cli(`--out=${dir}/run`, `--prs=${file}`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /要留言後關閉的舊合併請求：#4/);
  assert.ok(r.stdout.includes('#5') && !r.stdout.includes('請照這裡'));
  assert.equal(cli(`--prs=${file}`).status, 1);
  assert.equal(cli(`--out=${join(root, 'x')}`, `--prs=${file}`).status, 1);
  assert.equal(cli('--fork').status, 1);
  // 資料不完整或不是 JSON：結束碼 3，說明換一種方法列，不當成程式錯誤
  for (const text of [JSON.stringify([restPr(9, { head: {} })]), '[1][2]']) {
    writeFileSync(file, text);
    const bad = cli(`--out=${dir}/run`, `--prs=${file}`);
    assert.deepEqual([bad.status, bad.stdout], [3, '']);
    assert.match(bad.stderr, /拿不到完整的合併請求清單[\s\S]*不用開議題[\s\S]*gh api[\s\S]*不要加 --images/);
  }
});
