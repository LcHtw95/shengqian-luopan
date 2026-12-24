// 店家活動進自動合併前的護欄（scripts/promo-guard.mjs，G1 到 G12）。
// 每個案例在暫存目錄建一個小的 git repo：先提交「主線」的資料，再放上「合併請求」的資料，執行護欄看結束碼與訊息。
// 「今天」固定成 2026-12-24（BUILD_DATE），不連網路，也不動到這個 repo 自己的 git。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guardCheck, GUARD_NEW_PER_BRAND, GUARD_NEW_TOTAL } from '../scripts/promo-guard.mjs';
import { promoAttestHash } from '../scripts/promo-config.mjs';
import { validateDoc } from '../scripts/validate-research.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'tests/fixtures/promos');
const T = '2026-12-24'; // 合併請求的 run.date
const Y = '2026-12-23'; // 主線上一次執行的日期
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));
const fixConfig = () => json(join(FIX, 'promos.config.json'));
const TEMPLATE = json(join(FIX, 'promos-starbucks.json')).promos.find((p) => p.id === 'starbucks-20261202-n5542');
const HOSTS = Object.fromEntries(fixConfig().brands.filter((b) => b.hosts.length).map((b) => [b.channel, b.hosts[0]]));
const slash = (d) => { const [y, m, day] = d.split('-').map(Number); return `${y}/${m}/${day}`; };

/**
 * 產生一筆活動紀錄（預設是星巴克、12/2 到 12/31、主線上一次執行時寫下並查核）。
 * o：ch、from、until、first（firstSeenAt）、verified、tail（短尾，含連字號）、rev（修訂尾碼，含連字號），其餘鍵直接蓋到紀錄上。
 */
function P(key, o = {}) {
  const { ch = 'starbucks', from = '2026-12-02', until = '2026-12-31', first = Y, verified, tail = '', rev = '', ...rest } = o;
  const p = clone(TEMPLATE);
  p.sourceKey = key;
  p.validFrom = from;
  p.validUntil = until;
  p.period.text = !until ? null : from ? `${slash(from)}–${slash(until)}` : `即日起至 ${slash(until)}`;
  p.firstSeenAt = first;
  p.source.verifiedAt = verified || first;
  p.source.url = `https://${HOSTS[ch]}/event/show?n=${key}`;
  Object.assign(p, rest);
  p.id = `${ch}-${(from || first).replaceAll('-', '')}-${key}${tail}${rev}`;
  return p;
}
const held = (key, o = {}) => P(key, { from: null, until: null, hold: { reason: 'date-ambiguous', since: o.first || Y, note: '期間讀不準' }, ...o, period: { text: null, basis: 'stated', alt: null } });
const attestOf = (p) => ({ at: p.source.verifiedAt, kind: p.source.method === 'image' ? 'image' : 'text', h: promoAttestHash(p), reads: 1 });

/** 由各品牌的紀錄產生對得起來的狀態檔：每個品牌當天對照成功、每筆沒有保留的紀錄都有核對憑據、清單上當天都看得到。 */
function stateFor(files, date) {
  const state = { version: 1, paused: false, run: { date, runs: 1, requests: 12, images: 0, minutes: 3, brandsOk: Object.keys(files).length, brandsFailed: 0, backlog: 0, pruned: 0 }, brands: {}, seen: {}, attest: {} };
  for (const [ch, list] of Object.entries(files)) {
    state.brands[ch] = { checkedAt: date, reconciledAt: date, status: 'ok', failStreak: 0, recent: '1', listed: list.length, backlog: 0, review: false, paused: false };
    state.seen[ch] = {};
    for (const p of list) {
      state.seen[ch][p.sourceKey] = { fp: '0123456789abcdef', dh: null, first: p.firstSeenAt, last: date, cls: p.hold ? 'hold' : 'promo' };
      if (!p.hold) state.attest[p.id] = attestOf(p);
    }
  }
  return state;
}
const world = (files, date) => ({ files, state: stateFor(files, date) });
/** 主線：昨天跑過的狀態。 */
const main = (files) => world(files, Y);
/** 合併請求：從主線的紀錄改起（edit 可以就地改，也可以回傳新的），狀態檔是今天重新算過的；tweak 再動狀態檔。 */
function pr(base, edit, tweak) {
  const files = clone(base.files);
  const out = (edit && edit(files)) || files;
  const w = world(out, T);
  if (tweak) tweak(w.state, w.files);
  return w;
}

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-promo-guard-'));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: GIT_ENV });
    assert.equal(r.status, 0, `git ${args.join(' ')}\n${r.stderr}`);
    return r.stdout;
  };
  const put = (path, content) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`); };
  const putWorld = (w) => {
    for (const [ch, promos] of Object.entries(w.files)) put(`data/catalog/promos-${ch}.json`, { kind: 'promos', channelId: ch, promos });
    if (w.state) put('data/promo-state.json', w.state);
  };
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', msg); };
  git('init', '-q', '-b', 'main');
  return { dir, git, put, putWorld, commit, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const runGuard = (dir, base, env = {}) => spawnSync(process.execPath, [join(ROOT, 'scripts/promo-guard.mjs'), `--base=${base}`, `--root=${dir}`], { encoding: 'utf8', env: { ...GIT_ENV, BUILD_DATE: T, ...env } });

/**
 * 跑一個案例：主線提交 base，再放上 head。
 *   mode 'commit'（預設）：head 也提交，基準是 HEAD^1（資料合併請求的檢查）；'worktree'：head 留在工作目錄不提交，基準是 HEAD（每日流程在本機）
 *   before(repo)：主線提交前多放的檔；extra(repo)：head 提交前多放的檔；after(repo)：head 提交後留在工作目錄的變更
 */
function scenario({ base, head, mode = 'commit', config = fixConfig(), before, extra, after, env }) {
  const repo = makeRepo();
  try {
    repo.put('promos.config.json', config);
    repo.put('data/catalog/cards-a.json', { kind: 'cards', cards: [] });
    repo.put('README.md', '測試用\n');
    if (before) before(repo);
    repo.putWorld(base);
    repo.commit('主線');
    for (const ch of Object.keys(base.files)) if (!(ch in head.files)) rmSync(join(repo.dir, `data/catalog/promos-${ch}.json`));
    repo.putWorld(head);
    if (extra) extra(repo);
    if (mode === 'commit') repo.commit('店家活動更新');
    if (after) after(repo);
    const r = runGuard(repo.dir, mode === 'commit' ? 'HEAD^1' : 'HEAD', env);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines: r.stderr.split('\n').filter(Boolean) };
  } finally { repo.cleanup(); }
}
const passes = (opts, label = '') => { const r = scenario(opts); assert.equal(r.status, 0, `${label}\n${r.stderr}`); assert.match(r.stdout, /店家活動護欄：通過/); return r; };
/** 應該被擋下：結束碼 1，而且第一行訊息的開頭是規則編號與品牌。 */
const blocked = (opts, rule, brand, re, label = '') => {
  const r = scenario(opts);
  assert.equal(r.status, 1, `${label} 應該被擋下\n${r.stdout}`);
  const prefix = `${rule} [${brand}] `;
  const mine = r.lines.filter((l) => l.startsWith(prefix));
  assert.ok(mine.length >= 1, `${label} 應該有以「${prefix}」開頭的訊息：\n${r.stderr}`);
  if (re) assert.ok(mine.some((l) => re.test(l)), `${label} 訊息應該符合 ${re}：\n${mine.join('\n')}`);
  // 每一行都以規則編號與品牌開頭（最後一行是總結）
  for (const l of r.lines.slice(0, -1)) assert.match(l, /^G\d+ \[[^\]]+\] /, l);
  assert.match(r.lines.at(-1), /^店家活動護欄：擋下 \d+ 項/);
  return r;
};
/** 不經過 git，直接呼叫護欄本體（子案例用）。回傳訊息開頭的規則編號。 */
const rules = (base, head, o = {}) => {
  const changed = ['data/promo-state.json', ...new Set([...Object.keys(base.files), ...Object.keys(head.files)])].map((f) => (f.includes('/') ? f : `data/catalog/promos-${f}.json`));
  const r = guardCheck({ config: fixConfig(), base, head, committed: changed, uncommitted: [], today: T, ...o });
  return r.violations.map((v) => `${v.rule} [${v.brand}]`);
};

const A = () => P('n1001');
const B = () => P('n1002');
const C = () => P('n1003');
const BASE3 = () => main({ starbucks: [A(), B(), C()] });
/** 今天新增的紀錄。 */
const fresh = (key, o = {}) => P(key, { first: T, ...o });
/** 把一筆已上架的紀錄改成今天重讀過（查核日是今天）。 */
const reread = (p, edit) => { edit(p); p.source.verifiedAt = T; return p; };

test('測試用的紀錄本身合格（護欄的案例不是靠不合格的資料撐起來的）', () => {
  const list = [A(), B(), fresh('n2001'), held('n7000'), P('n1001', { rev: '-r2', supersedes: 'starbucks-20261202-n1001', until: '2027-01-10', first: T })];
  list[0].withdrawnAt = T;
  assert.deepEqual(validateDoc({ kind: 'promos', channelId: 'starbucks', promos: list }, 'data/catalog/promos-starbucks.json', { promoConfig: fixConfig() }), []);
  assert.deepEqual(rules(BASE3(), pr(BASE3())), []);
});

test('P49 正常案例 (a)：新增 2 筆、下架 1 筆、狀態檔更新 → 通過', () => {
  const base = BASE3();
  const head = pr(base, (f) => { f.starbucks[1].withdrawnAt = T; f.starbucks.push(fresh('n2001'), fresh('n2002')); });
  const r = passes({ base, head });
  assert.match(r.stdout, /新增 2 則公告的上架紀錄，合併後上架 4 筆/);
  // 每日流程在本機：變更還沒提交，合併腳本剛產生的 data/site 也在工作目錄裡
  passes({ base, head, mode: 'worktree', after: (repo) => repo.put('data/site/promos.json', { kind: 'promos' }) }, '本機');
});

test('P49 正常案例 (b)：把一筆的 validUntil 改早，有今天的核對憑據 → 通過', () => {
  const base = BASE3();
  const head = pr(base, (f) => { reread(f.starbucks[0], (p) => { p.validUntil = '2026-12-28'; p.period.text = '2026/12/2–2026/12/28'; }); });
  passes({ base, head });
  // 適用日變少也是變嚴
  const days = main({ starbucks: [P('n1001', { onDates: ['2026-12-15', '2026-12-22', '2026-12-29'], from: '2026-12-15', until: '2026-12-29' }), B(), C()] });
  assert.deepEqual(rules(days, pr(days, (f) => { reread(f.starbucks[0], (p) => { p.onDates = ['2026-12-15', '2026-12-29']; }); })), []);
  const weekly = main({ starbucks: [A(), B(), C()] });
  assert.deepEqual(rules(weekly, pr(weekly, (f) => { reread(f.starbucks[0], (p) => { p.weekdays = [1, 3]; }); })), []);
});

test('P49 正常案例 (c)：延長 → 舊的下架、新增 -r2 並填 supersedes → 通過', () => {
  const base = BASE3();
  const head = pr(base, (f) => {
    f.starbucks[0].withdrawnAt = T;
    f.starbucks.push(P('n1001', { rev: '-r2', supersedes: f.starbucks[0].id, until: '2027-01-10', first: T }));
  });
  passes({ base, head });
  // 四筆裡延長三筆：同一則公告還有上架紀錄，不算大量消失
  const four = main({ starbucks: [A(), B(), C(), P('n1004')] });
  const extended = pr(four, (f) => {
    for (const p of f.starbucks.slice(0, 3)) { p.withdrawnAt = T; f.starbucks.push(P(p.sourceKey, { rev: '-r2', supersedes: p.id, until: '2027-01-10', first: T })); }
  });
  assert.deepEqual(rules(four, extended), []);
});

test('P49 正常案例 (d)：解除保留，id 的日期段跟著變 → 通過', () => {
  const base = main({ starbucks: [A(), B(), held('n7000', { first: '2026-12-20' })] });
  assert.equal(base.files.starbucks[2].id, 'starbucks-20261220-n7000');
  const head = pr(base, (f) => { f.starbucks[2] = P('n7000', { from: '2026-12-01', first: '2026-12-20', verified: T }); });
  assert.equal(head.files.starbucks[2].id, 'starbucks-20261201-n7000');
  passes({ base, head });
  // 保留中的紀錄可以改任何欄位（還是保留中，不需要憑據）
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks[2].title = '改過的標題'; f.starbucks[2].hold.note = '還是讀不準'; })), []);
});

test('P49 正常案例 (e)：程式清掉 3 筆過期已久的紀錄 → 通過', () => {
  const old = (key) => P(key, { from: '2026-11-20', until: '2026-12-05', first: '2026-11-20', verified: '2026-12-01' });
  const base = main({ starbucks: [A(), B(), old('n0901'), old('n0902'), { ...old('n0903'), validUntil: '2026-12-31', withdrawnAt: '2026-12-08' }] });
  const head = pr(base, (f) => { f.starbucks = f.starbucks.slice(0, 2); }, (s) => { s.run.pruned = 3; });
  passes({ base, head });
  // 保留太久而被放棄的也可以移除
  const stuck = main({ starbucks: [A(), B(), held('n7000', { first: '2026-12-05' })] });
  assert.deepEqual(rules(stuck, pr(stuck, (f) => { f.starbucks.pop(); })), []);
});

test('P49 正常案例 (f)：主線上 3 筆裡 2 筆今天到期而消失 → 通過', () => {
  const base = main({ starbucks: [A(), P('n1002', { until: T }), P('n1003', { until: T })] });
  const head = pr(base, (f) => { f.starbucks[1].withdrawnAt = T; f.starbucks[2].withdrawnAt = T; });
  passes({ base, head });
  // 明天到期的也不計
  const tomorrow = main({ starbucks: [P('n1001', { until: '2026-12-25' }), P('n1002', { until: '2026-12-25' }), P('n1003', { until: '2026-12-25' })] });
  assert.deepEqual(rules(tomorrow, pr(tomorrow, (f) => { for (const p of f.starbucks) p.withdrawnAt = T; })), []);
});

test('P49 正常案例 (g)：下架的紀錄重新出現在清單上，重讀一致後把 withdrawnAt 改回 null，有憑據 → 通過', () => {
  const base = main({ starbucks: [A(), B(), { ...C(), withdrawnAt: '2026-12-22' }] });
  const head = pr(base, (f) => { reread(f.starbucks[2], (p) => { p.withdrawnAt = null; }); });
  passes({ base, head });
});

test('P49 正常案例 (h)：完全沒動店家活動的資料合併請求，基準是 HEAD^1、主線比分支新 → 通過', () => {
  const repo = makeRepo();
  try {
    const base = BASE3();
    repo.put('promos.config.json', fixConfig());
    repo.put('data/catalog/cards-a.json', { kind: 'cards', cards: [] });
    repo.putWorld(base);
    repo.commit('主線');
    // 另一個資料更新的分支：只改卡片資料
    repo.git('checkout', '-q', '-b', 'data-update');
    repo.put('data/catalog/cards-a.json', { kind: 'cards', cards: [], verified: true });
    repo.commit('卡片資料更新');
    // 主線這段時間合進了店家活動的更新（狀態檔的日期比分支上的新）
    repo.git('checkout', '-q', 'main');
    repo.putWorld(pr(base, (f) => { f.starbucks.push(fresh('n2001')); }));
    repo.commit('店家活動更新');
    // 檢查取出的是合併提交：第一個上代是主線
    repo.git('merge', '-q', '--no-ff', '-m', '合併', 'data-update');
    const r = runGuard(repo.dir, 'HEAD^1');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /沒有動到店家活動的檔.*直接通過/);
    // 合併腳本在檢查裡先跑過，工作目錄多了 data/site 的輸出，一樣不算
    repo.put('data/site/promos.json', { kind: 'promos' });
    assert.equal(runGuard(repo.dir, 'HEAD^1').status, 0);
    // 對照：同一個合併提交拿分支當基準（第二個上代）就會看到店家活動的變更，而且照常檢查
    const other = runGuard(repo.dir, 'HEAD^2');
    assert.equal(other.status, 0, other.stderr);
    assert.match(other.stdout, /店家活動護欄：通過（比較基準 HEAD\^2/);
  } finally { repo.cleanup(); }
});

test('比較的是共同祖先到工作目錄：本機分支落後主線時，主線後來的提交不算這次的變更', () => {
  const repo = makeRepo();
  try {
    const base = BASE3();
    repo.put('promos.config.json', fixConfig());
    repo.put('README.md', '測試用\n');
    repo.putWorld(base);
    repo.commit('主線');
    repo.git('checkout', '-q', '-b', 'promos-today');
    repo.git('checkout', '-q', 'main');
    repo.put('README.md', '主線後來改了別的檔\n');
    repo.put('data/site/cards.json', []);
    repo.commit('別的更新');
    repo.git('checkout', '-q', 'promos-today');
    repo.putWorld(pr(base, (f) => { f.starbucks.push(fresh('n2001')); }));
    const r = runGuard(repo.dir, 'main');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /店家活動護欄：通過/);
  } finally { repo.cleanup(); }
});

test('P49 收斂案例：連續兩天清單各有 15 個新項目，每天處理 8 個，兩天都通過，第二天結束時 backlog 是 0', () => {
  const keys = Array.from({ length: 15 }, (_, i) => `n30${String(i).padStart(2, '0')}`);
  const day0 = world({ starbucks: [A()] }, '2026-12-22');
  // 第一天（12/23）：15 個新項目，處理 8 個，剩 7 個
  const day1Files = { starbucks: [A(), ...keys.slice(0, 8).map((k) => P(k, { first: Y }))] };
  const day1 = world(day1Files, Y);
  day1.state.brands.starbucks.backlog = 7;
  day1.state.run.backlog = 7;
  // 第二天（12/24）：剩下的 7 個
  const day2Files = { starbucks: [...clone(day1Files.starbucks), ...keys.slice(8).map((k) => fresh(k))] };
  const day2 = world(day2Files, T);
  assert.deepEqual([day2.state.brands.starbucks.backlog, day2.state.run.backlog], [0, 0]);
  const first = scenario({ base: day0, head: day1, env: { BUILD_DATE: Y } });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /新增 8 則公告/);
  const second = scenario({ base: day1, head: day2 });
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /新增 7 則公告的上架紀錄，合併後上架 16 筆/);
  // 每日流程自己的上限（每品牌 8、每次 16）比護欄小
  const limits = fixConfig().limits;
  assert.ok(limits.newItemsPerBrand < GUARD_NEW_PER_BRAND && limits.newItemsPerRun < GUARD_NEW_TOTAL);
});

test('P49 G1：一次新增太多（以公告計）', () => {
  const base = BASE3();
  const many = (n, o = {}) => Array.from({ length: n }, (_, i) => fresh(`n40${String(i).padStart(2, '0')}`, o));
  blocked({ base, head: pr(base, (f) => { f.starbucks.push(...many(11)); }) }, 'G1', 'starbucks', /一次新增 11 則公告的上架紀錄，超過單一品牌的上限 10 則/);
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks.push(...many(10)); })), []);
  // 一則公告拆成 12 筆只算一則
  const split = pr(base, (f) => { f.starbucks.push(...Array.from({ length: 12 }, (_, i) => fresh('n4000', { tail: `-p${i}` }))); });
  assert.deepEqual(rules(base, split), []);
  // 全部品牌合計超過 20 則：訊息列出各品牌新增幾則，由多到少
  const three = main({ starbucks: [A()], cosmed: [P('id1', { ch: 'cosmed' })], mos: [P('id1', { ch: 'mos' })] });
  const total = guardCheck({ config: fixConfig(), base: three, head: pr(three, (f) => { f.starbucks.push(...many(6)); f.cosmed.push(...many(8, { ch: 'cosmed' })); f.mos.push(...many(7, { ch: 'mos' })); }), committed: ['data/promo-state.json'], today: T });
  assert.deepEqual(total.violations.map((v) => `${v.rule} [${v.brand}]`), ['G1 [全站]']);
  assert.match(total.violations[0].msg, /合計新增 21 則.*由多到少：cosmed 8、mos 7、starbucks 6/);
  // 保留中的新紀錄不算上架，不計入
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks.push(...many(10), ...Array.from({ length: 5 }, (_, i) => held(`n50${i}0`, { first: T }))); })), []);
});

test('P49 G2：大量消失', () => {
  const four = main({ starbucks: [A(), B(), C(), P('n1004')] });
  blocked({ base: four, head: pr(four, (f) => { for (const p of f.starbucks.slice(0, 3)) p.withdrawnAt = T; }) }, 'G2', 'starbucks', /主線上還會繼續的 4 筆上架紀錄，這次有 3 筆不再上架/);
  assert.deepEqual(rules(four, pr(four, (f) => { for (const p of f.starbucks.slice(0, 2)) p.withdrawnAt = T; })), [], '4 筆裡 2 筆：剛好一半，不算超過');
  // 2 到 3 筆的品牌全部不再上架
  const base = BASE3();
  assert.deepEqual(rules(base, pr(base, (f) => { for (const p of f.starbucks) p.withdrawnAt = T; })), ['G2 [starbucks]']);
  assert.deepEqual(rules(base, pr(base, (f) => { for (const p of f.starbucks.slice(0, 2)) p.withdrawnAt = T; })), []);
  // 改成保留也算不再上架；只有 1 筆的品牌不適用
  assert.deepEqual(rules(base, pr(base, (f) => { for (const p of f.starbucks) p.hold = { reason: 'image-unclear', since: T, note: '' }; })), ['G2 [starbucks]']);
  const one = main({ starbucks: [A()] });
  assert.deepEqual(rules(one, pr(one, (f) => { f.starbucks[0].withdrawnAt = T; })), []);
});

test('P49 G3：已上架的 id，期間只能變嚴', () => {
  const base = BASE3();
  blocked({ base, head: pr(base, (f) => { reread(f.starbucks[0], (p) => { p.validUntil = '2027-01-10'; p.period.text = '2026/12/2–2027/1/10'; }); }) }, 'G3', 'starbucks', /starbucks-20261202-n1001：已上架的紀錄期間只能變嚴（validUntil 從 2026-12-31 改成 2027-01-10）/);
  const bad = (edit) => rules(base, pr(base, (f) => { reread(f.starbucks[0], edit); }));
  assert.deepEqual(bad((p) => { p.validFrom = '2026-12-01'; }), ['G3 [starbucks]']);
  assert.deepEqual(bad((p) => { p.period.basis = 'year-inferred'; }), ['G3 [starbucks]']);
  assert.deepEqual(bad((p) => { p.ongoing = true; p.validUntil = null; }), ['G3 [starbucks]']);
  // 指定日期、指定星期只能變成原來的子集
  const days = main({ starbucks: [P('n1001', { onDates: ['2026-12-15', '2026-12-22'], from: '2026-12-15', until: '2026-12-22' }), P('n1002', { weekdays: [1, 2] }), C()] });
  const wider = (i, edit) => rules(days, pr(days, (f) => { reread(f.starbucks[i], edit); }));
  assert.deepEqual(wider(0, (p) => { p.onDates = ['2026-12-15', '2026-12-16', '2026-12-22']; }), ['G3 [starbucks]']);
  assert.deepEqual(wider(0, (p) => { p.onDates = null; }), ['G3 [starbucks]']);
  assert.deepEqual(wider(1, (p) => { p.weekdays = [1, 2, 3]; }), ['G3 [starbucks]']);
  assert.deepEqual(wider(1, (p) => { p.weekdays = [2]; }), []);
  // 縮短是允許的，但查核日必須是今天
  const stale = pr(base, (f) => { f.starbucks[0].validUntil = '2026-12-28'; });
  assert.deepEqual(rules(base, stale), ['G3 [starbucks]']);
  // 已上架的紀錄改成保留時只加上 hold，期間先不動
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks[0].hold = { reason: 'image-unclear', since: T, note: '' }; })), []);
  assert.deepEqual(rules(base, pr(base, (f) => { Object.assign(f.starbucks[0], { hold: { reason: 'image-unclear', since: T, note: '' }, validUntil: '2027-01-10' }); })), ['G3 [starbucks]']);
});

test('P49 G4：來源換主機、網址的主機不在白名單內、動到不是自動對照的品牌', () => {
  const base = BASE3();
  const r = blocked({ base, head: pr(base, (f) => { reread(f.starbucks[0], (p) => { p.source.url = 'https://promo.example.com/a'; }); }) }, 'G4', 'starbucks', /source\.url 換了主機（www\.starbucks\.com\.tw → promo\.example\.com）/);
  assert.ok(r.lines.some((l) => /不在這個品牌的 hosts 白名單內（promo\.example\.com）/.test(l)));
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks.push(fresh('n2001', { storeScope: { type: 'listed', note: '名單上的門市', listUrl: 'https://example.com/stores' } })); })), ['G4 [starbucks]']);
  const image = fresh('n2002');
  Object.assign(image.source, { method: 'image', image: 'https://cdn.example.com/a.jpg', confidence: 'medium' });
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks.push(image); })), ['G4 [starbucks]']);
  // 設定檔裡不收錄的品牌、設定檔沒有列的品牌
  const off = P('n1', { ch: 'hilife', first: T, source: { ...clone(TEMPLATE.source), url: 'https://www.hilife.com.tw/a', verifiedAt: T } });
  assert.deepEqual(rules(base, pr(base, (f) => { f.hilife = [off]; })), ['G4 [hilife]']);
  // 沒有被動到的紀錄不重新檢查（品牌改成不收錄之後，留著的檔不會讓別的品牌過不了）
  const withOff = main({ starbucks: [A(), B(), C()], hilife: [P('n1', { ch: 'hilife', source: { ...clone(TEMPLATE.source), url: 'https://www.hilife.com.tw/a', verifiedAt: Y } })] });
  assert.deepEqual(rules(withOff, pr(withOff, (f) => { f.starbucks.push(fresh('n2001')); })), []);
});

test('P49 G5：合併後的上架總數超過上限', () => {
  const cfg = fixConfig();
  cfg.limits.totalPublished = 4;
  const base = BASE3();
  blocked({ base, head: pr(base, (f) => { f.starbucks.push(fresh('n2001'), fresh('n2002')); }), config: cfg }, 'G5', '全站', /合併後的上架紀錄共 5 筆，超過上限 4 筆/);
  // 下架、保留、已經過了最後適用日的不算
  const head = pr(base, (f) => { f.starbucks[0].withdrawnAt = T; f.starbucks.push(fresh('n2001'), fresh('n2002'), held('n7000', { first: T })); });
  assert.deepEqual(rules(base, head, { config: cfg }), []);
});

test('P49 G6：狀態檔的日期不能在未來，也不能比主線的更早', () => {
  const base = BASE3();
  blocked({ base, head: pr(base, null, (s) => { s.seen.starbucks.n1001.last = '2026-12-25'; }) }, 'G6', '全站', /狀態檔有晚於今天（2026-12-24）的日期：seen\.starbucks\.n1001\.last 2026-12-25/);
  assert.deepEqual(rules(base, pr(base, null, (s) => { s.attest['starbucks-20261202-n1001'].at = '2027-01-01'; })), ['G6 [全站]']);
  assert.deepEqual(rules(base, pr(base, null, (s) => { s.brands.starbucks.checkedAt = '2026-12-25'; })), ['G6 [全站]']);
  // 整份狀態檔寫成明天的
  const tomorrow = world(clone(base.files), '2026-12-25');
  assert.ok(rules(base, tomorrow).includes('G6 [全站]'));
  // run.date 比主線的更早
  const newer = world({ starbucks: [A(), B(), C()] }, T);
  const older = world(clone(newer.files), Y);
  assert.deepEqual(rules(newer, older), ['G6 [全站]', 'G6 [starbucks]']);
  // 品牌的 reconciledAt 比主線的更早、或整個品牌從狀態檔消失
  assert.deepEqual(rules(base, pr(base, null, (s) => { s.brands.starbucks.reconciledAt = '2026-12-22'; })), ['G6 [starbucks]']);
  assert.deepEqual(rules(base, pr(base, null, (s) => { s.brands.starbucks.reconciledAt = null; })), ['G6 [starbucks]']);
  // 今天沒對照成功，reconciledAt 留在主線的值：可以
  assert.deepEqual(rules(base, pr(base, null, (s) => { Object.assign(s.brands.starbucks, { reconciledAt: Y, status: 'timeout', failStreak: 1 }); })), []);
});

test('P49 G7：查核日不能倒退、firstSeenAt 不能改、新紀錄的 firstSeenAt 必須是今天', () => {
  const base = main({ starbucks: [A(), B(), C(), held('n7000', { first: '2026-12-20' })] });
  blocked({ base, head: pr(base, (f) => { f.starbucks[0].source.verifiedAt = '2026-12-20'; f.starbucks[0].firstSeenAt = '2026-12-20'; }) }, 'G7', 'starbucks', /source\.verifiedAt 從 2026-12-23 改成更早的 2026-12-20/);
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks[0].firstSeenAt = '2026-12-10'; })), ['G7 [starbucks]']);
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks.push(P('n2001', { first: Y, verified: T })); })), ['G7 [starbucks]']);
  // 解除保留可以沿用保留中那一筆的 firstSeenAt；別的 sourceKey 或別的日期不行
  const release = (o) => pr(base, (f) => { f.starbucks[3] = P('n7000', { from: '2026-12-01', verified: T, ...o }); });
  assert.deepEqual(rules(base, release({ first: '2026-12-20' })), []);
  assert.deepEqual(rules(base, release({ first: '2026-12-19' })), ['G7 [starbucks]']);
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks.push(P('n7001', { from: '2026-12-01', first: '2026-12-20', verified: T })); })), ['G7 [starbucks]']);
});

test('P49 G8：站主的緊急開關、等人確認的旗標與手動保留，自動流程都不能動', () => {
  const base = BASE3();
  blocked({ base, head: pr(base, null, (s) => { s.paused = true; }) }, 'G8', '全站', /全站的 paused 和主線不同（false → true）/);
  assert.deepEqual(rules(base, pr(base, null, (s) => { s.brands.starbucks.paused = true; })), ['G8 [starbucks]']);
  const paused = main({ starbucks: [A(), B(), C()] });
  paused.state.paused = true;
  paused.state.brands.starbucks.paused = true;
  paused.state.brands.starbucks.review = true;
  assert.deepEqual(rules(paused, pr(paused)), ['G8 [全站]', 'G8 [starbucks]', 'G8 [starbucks]']);
  assert.deepEqual(rules(paused, pr(paused, null, (s) => { s.paused = true; s.brands.starbucks.paused = true; s.brands.starbucks.review = true; })), []);
  // review 只能從 false 變成 true
  assert.deepEqual(rules(base, pr(base, null, (s) => { s.brands.starbucks.review = true; })), []);
  // 手動保留：不能新增、不能解除、不能移除、不能改
  const manual = (o = {}) => held('n8000', { hold: { reason: 'manual', since: '2026-12-10', note: '站主手動保留' }, first: '2026-12-10', ...o });
  blocked({ base, head: pr(base, (f) => { f.starbucks.push(manual({ first: T })); }) }, 'G8', 'starbucks', /hold\.reason 是 manual 的保留只能由站主設定/);
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks[0].hold = { reason: 'manual', since: T, note: '' }; })), ['G8 [starbucks]']);
  const withManual = main({ starbucks: [A(), B(), manual()] });
  assert.deepEqual(rules(withManual, pr(withManual)), []);
  assert.deepEqual(rules(withManual, pr(withManual, (f) => { f.starbucks.pop(); })), ['G8 [starbucks]']);
  assert.deepEqual(rules(withManual, pr(withManual, (f) => { f.starbucks[2].hold.reason = 'date-ambiguous'; })), ['G8 [starbucks]']);
  assert.deepEqual(rules(withManual, pr(withManual, (f) => { f.starbucks[2].title = '改了標題'; })), ['G8 [starbucks]']);
});

test('P49 G9：新的或改過期間、引句、查核日的紀錄，都要有和現況相符的核對憑據', () => {
  const base = BASE3();
  const id = 'starbucks-20261224-n2001';
  blocked({ base, head: pr(base, (f) => { f.starbucks.push(fresh('n2001', { from: T })); }, (s) => { delete s.attest[id]; }) }, 'G9', 'starbucks', new RegExp(`${id}：沒有和紀錄現況相符的核對憑據`));
  const noAttest = (edit) => rules(base, pr(base, (f) => { edit(f.starbucks[0]); }, (s) => { s.attest['starbucks-20261202-n1001'] = clone(base.state.attest['starbucks-20261202-n1001']); }));
  // 憑據還是主線上那一份（沒有重新核對）
  assert.deepEqual(noAttest((p) => { p.source.quote = '改過的引句'; }), ['G9 [starbucks]']);
  assert.deepEqual(noAttest((p) => { p.period.text = '2026/12/02–2026/12/31'; }), ['G9 [starbucks]']);
  assert.deepEqual(noAttest((p) => { p.source.verifiedAt = T; }), ['G9 [starbucks]']);
  assert.deepEqual(noAttest((p) => { p.weekdays = [1]; p.source.verifiedAt = T; }), ['G9 [starbucks]']);
  // 只改說明文字（不在憑據範圍內）不需要重新核對
  assert.deepEqual(noAttest((p) => { p.conditions = ['外送不適用']; }), []);
  // 憑據的日期或種類不對
  const head = (tweak) => pr(base, (f) => { f.starbucks.push(fresh('n2001')); }, tweak);
  const fid = 'starbucks-20261202-n2001';
  assert.deepEqual(rules(base, head((s) => { s.attest[fid].at = Y; })), ['G9 [starbucks]']);
  assert.deepEqual(rules(base, head((s) => { s.attest[fid].h = '0'.repeat(16); })), ['G9 [starbucks]']);
  assert.deepEqual(rules(base, head((s) => { s.attest[fid].kind = 'image'; })), ['G9 [starbucks]']);
  // 解除保留（同一個 id）也要有憑據
  const withHeld = main({ starbucks: [A(), B(), P('n7000', { hold: { reason: 'text-mismatch', since: Y, note: '' } })] });
  assert.equal(withHeld.state.attest['starbucks-20261202-n7000'], undefined);
  const released = (tweak) => pr(withHeld, (f) => { reread(f.starbucks[2], (p) => { p.hold = null; }); }, tweak);
  assert.deepEqual(rules(withHeld, released()), []);
  assert.deepEqual(rules(withHeld, released((s) => { delete s.attest['starbucks-20261202-n7000']; })), ['G9 [starbucks]']);
});

test('P49 G10：把下架改回上架，要清單上今天看得到、今天重讀過、有憑據', () => {
  const base = main({ starbucks: [A(), B(), { ...C(), withdrawnAt: '2026-12-22' }] });
  const id = 'starbucks-20261202-n1003';
  blocked({ base, head: pr(base, (f) => { f.starbucks[2].withdrawnAt = null; }) }, 'G10', 'starbucks', /withdrawnAt 從 2026-12-22 改回 null，但source\.verifiedAt 不是 2026-12-24/);
  const back = (tweak) => pr(base, (f) => { reread(f.starbucks[2], (p) => { p.withdrawnAt = null; }); }, tweak);
  assert.deepEqual(rules(base, back()), []);
  assert.deepEqual(rules(base, back((s) => { s.seen.starbucks.n1003.last = Y; })), ['G10 [starbucks]']);
  assert.deepEqual(rules(base, back((s) => { delete s.seen.starbucks.n1003; })), ['G10 [starbucks]']);
  assert.deepEqual(rules(base, back((s) => { delete s.attest[id]; })), ['G9 [starbucks]', 'G10 [starbucks]']);
});

test('P49 G11：延長或更正的新紀錄，被取代的那一筆要在主線上、同一則公告，而且這次下架', () => {
  const base = BASE3();
  const next = (o = {}) => P('n1001', { rev: '-r2', supersedes: 'starbucks-20261202-n1001', until: '2027-01-10', first: T, ...o });
  blocked({ base, head: pr(base, (f) => { f.starbucks.push(next()); }) }, 'G11', 'starbucks', /被取代的「starbucks-20261202-n1001」必須在這次變更裡設 withdrawnAt 2026-12-24/);
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks[0].withdrawnAt = T; f.starbucks.push(next()); })), []);
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks[0].withdrawnAt = Y; f.starbucks.push(next()); })), ['G11 [starbucks]'], '下架日不是今天');
  // 被取代的 id 不在主線上、或不是同一個 sourceKey
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks.push(next({ supersedes: 'starbucks-20261202-n9999' })); })), ['G11 [starbucks]']);
  assert.deepEqual(rules(base, pr(base, (f) => { f.starbucks[1].withdrawnAt = T; f.starbucks.push(next({ supersedes: 'starbucks-20261202-n1002' })); })), ['G11 [starbucks]']);
  // 被取代的那一筆本來就過了最後適用日，或主線上早就下架：不用再設
  const ended = main({ starbucks: [P('n1001', { until: '2026-12-20' }), B(), C()] });
  assert.deepEqual(rules(ended, pr(ended, (f) => { f.starbucks.push(next()); })), []);
  const gone = main({ starbucks: [{ ...A(), withdrawnAt: '2026-12-21' }, B(), C()] });
  assert.deepEqual(rules(gone, pr(gone, (f) => { f.starbucks.push(next()); })), []);
});

test('P49 G12：店家活動的合併請求只能動活動檔與狀態檔；紀錄不能直接刪掉', () => {
  const base = BASE3();
  const head = pr(base, (f) => { f.starbucks.push(fresh('n2001')); });
  blocked({ base, head, extra: (repo) => { repo.put('README.md', '順手改了別的檔\n'); repo.put('data/site/promos.json', { kind: 'promos' }); } }, 'G12', '全站', /只能動 data\/catalog\/promos-\*\.json 與 data\/promo-state\.json；多了：README\.md、data\/site\/promos\.json|多了：data\/site\/promos\.json、README\.md/);
  blocked({ base, head, extra: (repo) => repo.put('data/catalog/cards-a.json', { kind: 'cards', cards: [], verified: true }) }, 'G12', '全站', /多了：data\/catalog\/cards-a\.json/);
  blocked({ base, head, extra: (repo) => repo.put('promos.config.json', { ...fixConfig(), enabled: false }) }, 'G12', '全站', /多了：promos\.config\.json/);
  // 還沒提交的變更也算（data/site 除外）
  blocked({ base, head, mode: 'worktree', after: (repo) => repo.put('scripts/x.mjs', '// 多的檔\n') }, 'G12', '全站', /多了：scripts\/x\.mjs/);
  // 已上架的紀錄被刪掉
  blocked({ base, head: pr(base, (f) => { f.starbucks.shift(); }) }, 'G12', 'starbucks', /starbucks-20261202-n1001：紀錄被刪掉了/);
  // 整個品牌檔被刪掉
  const two = main({ starbucks: [A()], cosmed: [P('id1', { ch: 'cosmed' })] });
  const dropped = blocked({ base: two, head: pr(two, (f) => { delete f.cosmed; }) }, 'G12', 'cosmed', /cosmed-20261202-id1：紀錄被刪掉了/);
  assert.ok(!dropped.lines.some((l) => l.startsWith('G2 ')), '只有 1 筆的品牌不適用大量消失');
  // 過期不到 14 天的還不能清；滿 14 天可以
  const recent = main({ starbucks: [A(), B(), P('n0901', { from: '2026-11-20', until: '2026-12-11', first: '2026-11-20' }), P('n0902', { from: '2026-11-20', until: '2026-12-10', first: '2026-11-20' })] });
  assert.deepEqual(rules(recent, pr(recent, (f) => { f.starbucks.splice(2, 1); })), ['G12 [starbucks]']);
  assert.deepEqual(rules(recent, pr(recent, (f) => { f.starbucks.splice(3, 1); })), []);
});

test('護欄自己無法完成檢查時一樣擋下（G0）：狀態檔沒更新、檔案壞掉、找不到基準', () => {
  const base = BASE3();
  const head = pr(base, (f) => { f.starbucks.push(fresh('n2001')); });
  // 改了活動檔，狀態檔卻沒有 run（沒有經過每日對照的程式）
  blocked({ base: { files: base.files, state: null }, head: { files: head.files, state: { version: 1, paused: false, run: null, brands: {}, seen: {}, attest: {} } } }, 'G0', '全站', /狀態檔沒有 run\.date/);
  blocked({ base, head: { files: head.files, state: { ...head.state, version: 2 } } }, 'G0', '全站', /狀態檔不合格/);
  blocked({ base, head, extra: (repo) => repo.put('data/catalog/promos-starbucks.json', '{ 壞掉') }, 'G0', 'starbucks', /不是合法的 JSON/);
  blocked({ base, head, extra: (repo) => repo.put('data/catalog/promos-starbucks.json', { kind: 'promos', channelId: 'starbucks', promos: 'x' }) }, 'G0', 'starbucks', /promos 必須是活動紀錄的陣列/);
  const repo = makeRepo();
  try {
    repo.put('promos.config.json', fixConfig());
    repo.putWorld(base);
    repo.commit('主線');
    const r = runGuard(repo.dir, 'origin/main');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^G0 \[全站\] 找不到比較基準「origin\/main」/);
    assert.equal(runGuard(repo.dir, '--upload-pack=x').status, 1);
    // 主線還沒有狀態檔與活動檔（功能第一次合進來之後的第一次執行）：全部算新增，照常檢查
    const empty = makeRepo();
    try {
      empty.put('promos.config.json', fixConfig());
      empty.commit('主線');
      empty.putWorld(world({ starbucks: [fresh('n2001'), fresh('n2002')] }, T));
      empty.commit('店家活動更新');
      const first = runGuard(empty.dir, 'HEAD^1');
      assert.equal(first.status, 0, first.stderr);
      assert.match(first.stdout, /新增 2 則公告/);
    } finally { empty.cleanup(); }
  } finally { repo.cleanup(); }
});

test('設定檔讀主線那一版：合併請求不能靠改設定放寬上限', () => {
  const tight = fixConfig();
  tight.limits.totalPublished = 4;
  const base = BASE3();
  const head = pr(base, (f) => { f.starbucks.push(fresh('n2001'), fresh('n2002')); });
  const r = blocked({ base, head, config: tight, extra: (repo) => repo.put('promos.config.json', fixConfig()) }, 'G5', '全站');
  assert.ok(r.lines.some((l) => l.startsWith('G12 [全站] ')));
});

test('沒有動到店家活動的變更：不看內容，直接通過', () => {
  const base = BASE3();
  // 狀態檔本身有問題（全站暫停、日期在未來），但這次沒有動到它
  base.state.paused = true;
  const r = scenario({ base, head: { files: base.files, state: base.state }, extra: (repo) => repo.put('data/catalog/cards-a.json', { kind: 'cards', cards: [], verified: true }) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /沒有動到店家活動的檔/);
  assert.deepEqual(guardCheck({ config: fixConfig(), base, head: base, committed: ['data/catalog/cards-a.json'], uncommitted: ['data/site/promos.json'], today: T }), { touched: false, violations: [], stats: null });
});
