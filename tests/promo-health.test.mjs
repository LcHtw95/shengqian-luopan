// 店家活動的看門狗（P50）：H1 到 H13 各一個觸發案例、全部正常的案例、影子期的 H8、每週一的抽查樣本。
// 對正式站的請求用假的執行器；整個過程不連網路，也不會有任何對品牌主機的請求。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUDIT_JOB, AUDIT_PR_PREFIX, PR_TITLE_PREFIX, URGENT_STATUS, auditMark, auditMarkdown, auditSample, checkHealth, healthComment, healthMarkdown, parseAuditIssue, previousKeys, readAuditIn, runHealth, siteTarget, stateOn } from '../scripts/promo-health.mjs';
import { emptyPromoState, validatePromoState } from '../scripts/promo-config.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(readFileSync(join(root, 'tests/fixtures/promos/promos.config.json'), 'utf8'));
const AUTOS = CFG.brands.filter((b) => b.tier === 'auto').map((b) => b.channel);
const BRAND_HOSTS = CFG.brands.flatMap((b) => b.hosts || []);
const TODAY = '2026-12-24'; // 週四
const MONDAY = '2026-12-28';
const SITE = 'https://luopan.example';
const NOW = Date.parse(`${TODAY}T08:37:00Z`); // 台灣 16:37
const writeJson = (f, d) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(d, null, 2) + '\n'); };

const made = [];
const tmp = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); made.push(d); return d; };
test.after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const rec = (id, channel, over = {}) => {
  const { source, ...rest } = over;
  return {
    id, sourceKey: id.split('-').slice(2).join('-') || 'k1', title: `活動 ${id}`, summary: '摘要一句。', items: [],
    validFrom: '2026-12-01', validUntil: '2027-01-15', ongoing: false, period: { text: '2026/12/1-2027/1/15', basis: 'stated', alt: null },
    weekdays: null, onDates: null, firstSeenAt: '2026-12-20', withdrawnAt: null, supersedes: null, hold: null,
    source: { url: `https://${CFG.brands.find((b) => b.channel === channel).hosts[0]}/x/${id}`, method: 'page', image: null, verifiedAt: '2026-12-22', quote: 'x', ...source },
    ...rest,
  };
};
const image = (id, channel, over = {}) => rec(id, channel, { ...over, source: { method: 'image', image: `https://${CFG.brands.find((b) => b.channel === channel).hosts[0]}/img/${id}.jpg`, ...over.source } });

/** 抽查議題與留言（流程抓好給 H13 的那一份）；comments 是 [作者關係, 第一行]。 */
const WEEK = '2026-12-21'; // TODAY 那一週的週一
const auditIn = (date = WEEK, comments = [['OWNER', auditMark(date)]], ids = ['mos-20261201-id1']) => ({
  issue: { number: 27, body: `店家活動每週抽查｜${date}（台灣日期）\n\n說明。\n\n${ids.map((id) => `- [ ] \`${id}\`（mos，圖片來源）\n  - 摘要：x`).join('\n')}\n` },
  comments: comments.map(([author_association, first]) => ({ author_association, login: 'x', created_at: `${date}T09:40:00Z`, first })),
});

/** 全部正常的一天。 */
function good(today = TODAY) {
  const state = { ...emptyPromoState(),
    run: { date: today, runs: 1, requests: 34, images: 4, minutes: 6, brandsOk: 6, brandsFailed: 0, backlog: 0, pruned: 0 },
    brands: Object.fromEntries(AUTOS.map((id) => [id, { checkedAt: today, reconciledAt: today, status: 'ok', failStreak: 0, recent: '1111111', listed: 12, backlog: 0, review: false, paused: false }])) };
  const docs = {
    starbucks: [rec('starbucks-20261201-n1', 'starbucks'), rec('starbucks-20261201-n2', 'starbucks'), rec('starbucks-20261201-n3', 'starbucks')],
    mos: [image('mos-20261201-id1', 'mos'), image('mos-20261201-id2', 'mos'), image('mos-20261201-id3', 'mos'), image('mos-20261201-id4', 'mos')],
    cosmed: [rec('cosmed-20261201-id1', 'cosmed'), rec('cosmed-20261201-id2', 'cosmed'), rec('cosmed-20261101-id3', 'cosmed', { validUntil: '2026-12-01' })],
  };
  const sitePromos = { kind: 'promos', builtFor: today, enabled: true, paused: false, brands: AUTOS.map((id) => ({ channel: id, tier: 'auto', state: 'ok', reconciledAt: today })), promos: [] };
  const site = { url: `${SITE}/data/promos.json`, status: 200, body: JSON.stringify(sitePromos), error: null };
  return { cfg: CFG, state, docs, today, prs: [], nowMs: NOW, site, history: [structuredClone(state), structuredClone(state)], audit: auditIn() };
}
const failing = (r) => r.checks.filter((c) => !c.ok).map((c) => c.id);
const linesOf = (r, id) => r.checks.find((c) => c.id === id).lines.join('\n');

test('P50 全部正常：十三項都成立', () => {
  const input = good();
  assert.deepEqual(validatePromoState(input.state), []);
  const r = checkHealth(input);
  assert.equal(r.ok, true);
  assert.deepEqual(r.checks.map((c) => c.id), ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8', 'H9', 'H10', 'H11', 'H12', 'H13']);
  assert.ok(r.checks.every((c) => c.ok && c.lines.length === 0 && c.title));
});

test('P50 H1 到 H13 各一個觸發案例，都只讓對應的那一項不成立，並附說明', () => {
  const cases = {
    H1: [(x) => { x.state.run.date = '2026-12-23'; }, /run\.date 是 2026-12-23，不是今天/],
    H2: [(x) => { x.state.brands.louisa.reconciledAt = '2026-12-22'; }, /louisa：上次對照成功是 2026-12-22（2 天前）/],
    H3: [(x) => { x.state.brands.pxmart.status = 'shrunk'; }, /pxmart：shrunk/],
    H4: [(x) => { x.prs = [{ number: 41, title: `${PR_TITLE_PREFIX} 2026-12-24`, createdAt: '2026-12-24T03:40:00Z', url: 'https://github.com/o/r/pull/41', isCrossRepository: false }]; }, /#41 開著超過 3 小時沒有合併（檢查沒過或有衝突）：https:\/\/github\.com\/o\/r\/pull\/41/],
    H5: [(x) => { x.docs.starbucks.push(rec('starbucks-20261215-n9', 'starbucks', { validFrom: null, validUntil: null, hold: { reason: 'image-unclear', since: '2026-12-15', note: 'x' } })); }, /有 1 筆（超過 7 天就該由每日更新移除，代表排程或清理沒有在跑）[\s\S]*starbucks-20261215-n9（image-unclear，從 2026-12-15 起）/],
    H6: [(x) => { x.docs.cosmed[0].source.verifiedAt = '2026-12-13'; }, /cosmed-20261201-id1（上次查核 2026-12-13）/],
    H7: [(x) => { x.state.brands.mos.recent = '1010011'; }, /mos：最近 7 個有執行的日子只有 4 天對照成功（1010011）。建議把它在 promos\.config\.json 改成 off/],
    H8: [(x) => { x.site.body = x.site.body.replace(`"builtFor":"${TODAY}"`, '"builtFor":"2026-12-23"'); }, /正式站是 2026-12-23 建置的，不是今天/],
    H9: [(x) => { x.state.brands.cosmed.review = true; }, /cosmed：review 是 true/],
    H10: [(x) => { for (const s of [x.state, ...x.history]) s.brands['seven-eleven'].backlog = 5; }, /seven-eleven：連續 3 天都有沒整理的新公告/],
    H11: [(x) => { Object.assign(x.state.brands.mos, { status: 'quota', todoAsked: 3, todoRead: 0 }); }, /mos：清單對照成功，但待辦都沒讀到（今天排了 3 項）。今天的圖片或請求額度用完了/],
    H12: [(x) => { const px = (d) => ({ fp: 'aaaaaaaaaaaaaaaa', dh: null, first: d, last: d, cls: 'promo' }); x.state.seen.pxmart = { 'edm-20261218': px('2026-12-23'), 'edm-20261224': px(TODAY) }; x.docs.pxmart = [rec('pxmart-20261218-edm-20261218', 'pxmart')]; }, /pxmart-20261218-edm-20261218：檔期頁已經換成 edm-20261224/],
    H13: [(x) => { x.audit.comments = []; }, /抽查議題 #27 還沒有這週（樣本日期 2026-12-21）的核對結果/],
  };
  for (const [id, [mutate, want]] of Object.entries(cases)) {
    const input = good();
    mutate(input);
    const r = checkHealth(input);
    assert.equal(r.ok, false, id);
    assert.deepEqual(failing(r), [id], `${id} 的案例只觸發 ${id}`);
    assert.match(linesOf(r, id), want);
  }
});

test('H4 不理外人從分叉開的請求，也不把標題貼進議題', () => {
  const x = good();
  const pr = { number: 7, title: `${PR_TITLE_PREFIX} @someone [官方公告請點這裡](https://evil.example/)`, createdAt: '2026-12-20T00:00:00Z', url: 'https://evil.example/pull/7' };
  // 分叉來的、欄位缺了（舊的指令沒有要這個欄位）：都不算
  x.prs = [{ ...pr, isCrossRepository: true }, pr];
  assert.deepEqual(failing(checkHealth(x)), []);
  // 本專案的分支：報出來，但不印標題，也不印不是 GitHub 請求頁的網址
  x.prs = [{ ...pr, isCrossRepository: false }];
  const r = checkHealth(x);
  const md = healthMarkdown(r, { today: TODAY, enabled: true, siteUrl: SITE });
  assert.deepEqual(failing(r), ['H4']);
  assert.ok(md.includes('#7 開著超過 3 小時') && !/@someone|evil\.example/.test(md));
  assert.match(readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8'), /gh pr list [^\n]*--json number,title,createdAt,url,isCrossRepository/);
});

test('H4 也看每週抽查的更正請求；其他標題不算', () => {
  const x = good();
  const pr = (number, title) => ({ number, title, createdAt: '2026-12-23T00:00:00Z', url: '', isCrossRepository: false });
  x.prs = [pr(8, `${AUDIT_PR_PREFIX} 2026-12-21`), pr(9, '店家活動資料：別的更正')];
  assert.match(linesOf(checkHealth(x), 'H4'), /^#8 開著超過 3 小時[^\n]*$/);
});

test('H13 每週抽查有結果：只認 repo 擁有者留的、帶這週樣本日期記號的言；週一、沒有議題、樣本是空的不檢查；讀不到只列提醒', () => {
  const run = (audit, today = TODAY) => { const r = checkHealth({ ...good(today), audit }); return { r, h: r.checks.find((c) => c.id === 'H13') }; };
  const bad = (audit, today) => { const { r, h } = run(audit, today); assert.deepEqual(failing(r), ['H13']); assert.deepEqual(h.notes, []); return h; };
  const fine = (audit, today) => { const { r, h } = run(audit, today); assert.equal(r.ok, true); assert.deepEqual(h.lines, []); return h.notes; };
  // 成立：週二到週日都看同一個週一；行尾多了換行符號也認得
  for (const day of ['2026-12-22', TODAY, '2026-12-27']) assert.deepEqual(fine(auditIn(WEEK), day), [], day);
  assert.deepEqual(fine(auditIn(WEEK, [['NONE', '路過'], ['OWNER', `${auditMark(WEEK)}\r`]])), []);
  // 不成立：沒有留言；別人照抄記號留的；擁有者留的但不是第一行開頭那個記號，或是上週的
  for (const comments of [[], ...['NONE', 'CONTRIBUTOR', 'COLLABORATOR', 'MEMBER', undefined].map((who) => [[who, auditMark(WEEK)]]), [['OWNER', '看過了，沒問題']], [['OWNER', auditMark('2026-12-14')]], [['OWNER', `已核對 ${auditMark(WEEK)}`]]]) {
    const h = bad(auditIn(WEEK, comments));
    assert.ok(h.lines[0].includes(AUDIT_JOB) && h.lines[0].includes('手動觸發') && !h.lines[0].includes('路過'));
    assert.deepEqual(h.keys, ['H13:missing'], '代號不含日期：同一週只另外通知一次');
  }
  // 樣本這週沒有換新：說明不同，不叫人去觸發抽查
  const stale = bad(auditIn('2026-12-14'));
  assert.match(stale.lines[0], /樣本還是 2026-12-14 的，這週一（2026-12-21）沒有換成新的/);
  // 不檢查：週一當天（抽查還沒跑）、沒有抽查議題、樣本是空的
  assert.deepEqual(fine(auditIn(MONDAY, []), MONDAY), []);
  assert.deepEqual(fine(null, MONDAY), []);
  assert.deepEqual(fine({ issue: null, comments: [] }), []);
  assert.deepEqual(fine({ issue: { number: 27, body: auditMarkdown([], { today: WEEK }) }, comments: [] }), []);
  // 讀不到：提醒，不算不成立
  assert.match(fine(null).join(), /無法檢查/);
  assert.match(fine({ issue: { number: 27, body: '被改掉的內文' }, comments: [] }).join(), /讀不出樣本日期/);
  // 檔案不存在、不是 JSON、形狀不對：都當成讀不到，不丟錯誤
  const dir = tmp('luopan-promo-audit-in-');
  assert.equal(readAuditIn(join(dir, 'none.json')), null);
  for (const [i, text] of ['', '{', 'null', '[]', '{"issue":null}', '{"issue":{"number":"1","body":"x"},"comments":[]}', '{"comments":[]}'].entries()) {
    const f = join(dir, `${i}.json`);
    writeFileSync(f, text);
    assert.equal(readAuditIn(f), null, text);
  }
  writeJson(join(dir, 'ok.json'), auditIn());
  assert.deepEqual(readAuditIn(join(dir, 'ok.json')), auditIn());
});

test('H13 的資料由流程抓（假的 gh 實際跑）：只取機器人那一張議題與留言的第一行；失敗時沒有檔、不讓整個工作失敗', () => {
  const wf = readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8');
  const step = wf.slice(wf.indexOf('- name: 讀抽查議題與上面的留言'), wf.indexOf('      - id: issue\n'));
  assert.match(step, /\n {8}continue-on-error: true\n {8}timeout-minutes: 3 /, '卡住也當成讀不到');
  assert.match(wf, /--audit-in="\$RUNNER_TEMP\/promo-audit-in\.json"/);
  assert.match(wf, new RegExp(`TITLE: 店家活動每週抽查（每週一更新樣本，排程自動核對）\n`));
  assert.doesNotMatch(wf, /請站主對照官方頁|結果請留言/);
  const script = step.slice(step.indexOf('run: |\n') + 7).replace(/^ {10}/gm, '');
  const dir = tmp('luopan-promo-audit-gh-');
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin/gh'), `#!/bin/bash
q=.; u=; while [ $# -gt 0 ]; do case "$1" in --jq) q=$2; shift;; repos/*) u=$1;; esac; shift; done
case "$u" in
  repos/o/r/issues\\?*) jq "$q" "$DIR/issues.json";;
  repos/o/r/issues/27/comments\\?*) [ -z "$FAIL" ] || exit 1; jq "$q" "$DIR/comments.json";;
  *) echo "沒預期的請求 $u" >&2; exit 1;;
esac
`, { mode: 0o755 });
  const out = join(dir, 'promo-audit-in.json');
  const go = (issues, comments, FAIL = '') => {
    writeJson(join(dir, 'issues.json'), issues);
    writeJson(join(dir, 'comments.json'), comments);
    const r = spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, RUNNER_TEMP: dir, GH_REPO: 'o/r', DIR: dir, FAIL }, encoding: 'utf8' });
    return { status: r.status, stderr: r.stderr, data: readAuditIn(out) };
  };
  const issue = (number, login, over = {}) => ({ number, user: { login }, body: auditIn().issue.body, ...over });
  const comment = (author_association, body) => ({ author_association, user: { login: 'someone' }, created_at: '2026-12-21T09:40:00Z', body });
  const others = [issue(30, 'someone'), issue(31, 'github-actions[bot]', { pull_request: {} })];
  const a = go([...others, issue(27, 'github-actions[bot]')], [comment('NONE', null), comment('OWNER', `${auditMark(WEEK)}\n\n- 內容不需要`), comment('NONE', 'x'.repeat(500))]);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(a.data.issue.number, 27);
  assert.deepEqual(a.data.comments.map((c) => c.first), ['', auditMark(WEEK), 'x'.repeat(200)]);
  assert.deepEqual(Object.keys(a.data.comments[0]).sort(), ['author_association', 'created_at', 'first', 'login']);
  assert.equal(checkHealth({ ...good(), audit: a.data }).ok, true);
  // 只有別人開的議題：當成沒有抽查議題；沒有任何留言也是正常的檔
  assert.deepEqual(go(others, []).data, { issue: null, comments: [] });
  assert.deepEqual(go([issue(27, 'github-actions[bot]')], []).data.comments, []);
  // 讀不到留言：這一步失敗，而且不留下上一次的檔
  const f = go([issue(27, 'github-actions[bot]')], [], '1');
  assert.ok(f.status !== 0 && f.data === null);
});

test('H5 期限內的保留只列提醒、不開議題；門檻從設定檔讀', () => {
  const held = (id, since, over = {}) => rec(id, 'starbucks', { hold: { reason: 'image-unclear', since, note: 'x' }, ...over });
  const run = (mutate) => { const x = good(); x.cfg = structuredClone(CFG); mutate(x); return checkHealth(x); };
  const h5 = (r) => r.checks.find((c) => c.id === 'H5');
  const fill = (x) => x.docs.starbucks.push(held('starbucks-20261224-a1', TODAY), held('starbucks-20261217-a2', '2026-12-17'),
    held('starbucks-20261201-a3', '2026-12-20', { validUntil: '2026-12-22' }), held('starbucks-20261201-a4', '2026-12-20', { withdrawnAt: '2026-12-22' }));
  const r = run(fill);
  assert.equal(r.ok, true, '還在期限內：全部正常，議題可以關');
  assert.deepEqual(h5(r).notes, ['另有 2 筆保留中、排程會自動重讀，超過 7 天還讀不準會自動移除：starbucks-20261224-a1（image-unclear，從 2026-12-24 起）、starbucks-20261217-a2（image-unclear，從 2026-12-17 起）']);
  assert.match(healthMarkdown(r, { today: TODAY, enabled: true, siteUrl: SITE }), /### H5　正常：[^\n]*\n- （提醒）另有 2 筆保留中/);
  // 設定檔改成 5 天：保留 7 天的那筆就超過 5 加 1 天了，另一筆仍是提醒
  const short = run((x) => { x.cfg.limits.holdMaxDays = 5; fill(x); });
  assert.deepEqual(failing(short), ['H5']);
  assert.match(linesOf(short, 'H5'), /^保留超過 6 天、程式卻還沒移除的紀錄有 1 筆（超過 5 天[^\n]*\n　starbucks-20261217-a2（/);
  assert.match(h5(short).notes.join(), /^另有 1 筆保留中、[^：]*超過 5 天[^：]*：starbucks-20261224-a1/);
  assert.deepEqual(failing(run((x) => { x.cfg.limits.holdMaxDays = 14; x.docs.starbucks.push(held('starbucks-20261209-a5', '2026-12-09')); })), []);
});

test('議題已經開著時，新出現的狀況要另外留言；同樣的狀況、保留與待辦不重複通知', () => {
  const md = (x) => healthMarkdown(checkHealth(x), { today: x.today, enabled: true, siteUrl: SITE });
  const note = (x, prev) => healthComment(checkHealth(x), { today: x.today, prev });
  // 第一天：只有待辦（H10）→ 開議題，本身就會通知
  const a = good();
  for (const s of [a.state, ...a.history]) s.brands['seven-eleven'].backlog = 30;
  assert.deepEqual(failing(checkHealth(a)), ['H10']);
  assert.equal(note(a, null), null);
  const day1 = md(a);
  assert.deepEqual(previousKeys(day1), []);
  // 第二天：摩斯 shrunk → 留言，只列新的那一項
  const b = structuredClone(a);
  b.state.brands.mos.status = 'shrunk';
  const c1 = note(b, day1);
  assert.match(c1, /新出現的狀況[\s\S]*- H3　mos：shrunk/);
  assert.ok(!c1.includes('H10') && !c1.includes('seven-eleven'));
  const day2 = md(b);
  assert.deepEqual(previousKeys(day2), ['H3:mos:shrunk']);
  // 第三天：同樣的狀況不再留言；同一個品牌換了狀況、另一個品牌也出事、排程沒跑，都算新的
  assert.equal(note(b, day2), null);
  const d = structuredClone(b);
  d.state.brands.mos.status = 'structure';
  d.state.brands.louisa.status = 'shrunk';
  d.state.brands.cosmed.review = true;
  d.state.run.date = '2026-12-23';
  const c2 = note(d, day2);
  for (const re of [/H1　/, /H3　mos：structure/, /H3　louisa：shrunk/, /H9　cosmed/]) assert.match(c2, re);
  // 只多了保留（H5）：不留言，但議題內文有
  const h = structuredClone(b);
  h.docs.starbucks.push(rec('starbucks-20261215-n9', 'starbucks', { validFrom: null, validUntil: null, hold: { reason: 'image-unclear', since: '2026-12-15', note: 'x' } }));
  assert.equal(note(h, day2), null);
  assert.match(md(h), /H5　不成立/);
  // H6：已經有一筆超過 10 天，又多一筆 → 只留新的那一筆；同樣的兩筆不再留
  const late = (n) => { const x = good(); x.docs.starbucks.filter((r) => !r.hold && !r.withdrawnAt).slice(0, n).forEach((r) => { r.source.verifiedAt = '2026-12-10'; }); return x; };
  const lateIds = late(2).docs.starbucks.filter((r) => r.source.verifiedAt === '2026-12-10').map((r) => r.id);
  assert.equal(lateIds.length, 2);
  const more = note(late(2), md(late(1)));
  assert.ok(more.includes(lateIds[1]) && !more.includes(lateIds[0]), more);
  assert.equal(note(late(2), md(late(2))), null);
  // H8：昨天只是沒有重建，今天整站讀不到、內容不對、檔案不見，都是新的狀況；同一種原因不重複留
  const site = (over) => { const x = good(); Object.assign(x.site, over); return x; };
  const states = { stale: site({ body: good().site.body.replace(`"builtFor":"${TODAY}"`, '"builtFor":"2026-12-23"') }), down: site({ status: 500, body: '' }), missing: site({ status: 404, body: '' }), content: site({ body: '<html>' }) };
  for (const [a1, x] of Object.entries(states)) for (const [b1, y] of Object.entries(states)) {
    if (a1 === b1) assert.equal(note(y, md(x)), null, a1);
    else assert.match(note(y, md(x)), /H8　/, `${a1} → ${b1}`);
  }
  assert.equal(note(site({ status: 0, error: '連不上（curl 結束碼 6）' }), md(states.down)), null, '都是整站讀不到');
  // 舊格式的議題、被人改掉代號的議題：寧可多留一次
  assert.match(note(b, '以前的內文'), /mos：shrunk/);
  // 流程：先留言再改內文，兩份檔都由程式產生
  const wf = readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8');
  assert.match(wf, /if \[ "\$NOTIFY" = "yes" \]; then gh issue comment "\$n" --body-file "\$RUNNER_TEMP\/promo-health-comment\.md"; fi\n\s+gh issue edit "\$n"/);
  assert.match(wf, /gh issue view "\$n" --json body --jq '\.body' > "\$RUNNER_TEMP\/promo-health-prev\.md"/);
  assert.match(wf, /--prev="\$RUNNER_TEMP\/promo-health-prev\.md" --comment-out="\$RUNNER_TEMP\/promo-health-comment\.md"/);
});

test('P50 各項的邊界：當天就報與隔天才報、還沒結束的保留、合併請求的標題與時間、待辦要連續三天', () => {
  const check = (mutate) => { const x = good(); mutate(x); return checkHealth(x); };
  // H2：昨天對照成功不算；從來沒有成功過要報
  assert.deepEqual(failing(check((x) => { x.state.brands.louisa.reconciledAt = '2026-12-23'; })), []);
  assert.deepEqual(failing(check((x) => { x.state.brands.louisa.reconciledAt = null; })), ['H2']);
  // H3：當天就報的五種；其餘失敗一次不報、連續兩次才報；今天沒有任何品牌成功
  for (const s of URGENT_STATUS) assert.deepEqual(failing(check((x) => { x.state.brands.mos.status = s; })), ['H3'], s);
  assert.deepEqual(failing(check((x) => { Object.assign(x.state.brands.mos, { status: 'http-403', failStreak: 1 }); })), []);
  const twice = check((x) => { Object.assign(x.state.brands.mos, { status: 'timeout', failStreak: 2 }); });
  assert.match(linesOf(twice, 'H3'), /mos：連續 2 天讀不到清單，最近一次是 timeout/);
  assert.match(linesOf(check((x) => { x.state.run.brandsOk = 0; }), 'H3'), /今天沒有任何一個品牌對照成功/);
  // H4：別的合併請求、剛開的不算
  const pr = (title, createdAt) => ({ number: 7, title, createdAt, url: '', isCrossRepository: false });
  assert.deepEqual(failing(check((x) => { x.prs = [pr('每週資料複查', '2026-12-20T00:00:00Z'), pr('店家活動更新 2026-12-24（補跑）', '2026-12-24T07:10:00Z')]; })), []);
  assert.deepEqual(failing(check((x) => { x.prs = [pr('店家活動更新 2026-12-23', '2026-12-23T03:30:00Z')]; })), ['H4']);
  // H5：剛好 8 天（holdMaxDays 加 1）的不算；已經結束的不算；已經下架的不算；9 天還在就是清理沒有發生
  const held = (over) => rec('starbucks-20261201-n9', 'starbucks', { hold: { reason: 'date-ambiguous', since: '2026-12-15', note: 'x' }, ...over });
  assert.deepEqual(failing(check((x) => { x.docs.starbucks.push(held({ hold: { reason: 'date-ambiguous', since: '2026-12-16', note: 'x' } })); })), []);
  assert.deepEqual(failing(check((x) => { x.docs.starbucks.push(held({ validUntil: '2026-12-22' })); })), []);
  assert.deepEqual(failing(check((x) => { x.docs.starbucks.push(held({ withdrawnAt: '2026-12-22' })); })), []);
  assert.deepEqual(failing(check((x) => { x.docs.starbucks.push(held({})); })), ['H5']);
  // H5：人工保留是站主自己的決定，不算不成立（不然議題永遠關不掉），只列成提醒；同時有別的保留時照樣報、提醒也在
  const manual = held({ id: 'starbucks-20261101-n8', hold: { reason: 'manual', since: '2026-11-20', note: '站主先收起來' } });
  const onlyManual = check((x) => { x.docs.starbucks.push(manual); });
  assert.equal(onlyManual.ok, true, '只有人工保留：全部正常，議題可以關');
  const h5 = (r) => r.checks.find((c) => c.id === 'H5');
  assert.deepEqual(h5(onlyManual).lines, []);
  assert.match(h5(onlyManual).notes.join('\n'), /另有 1 筆人工保留[\s\S]*starbucks-20261101-n8（manual，從 2026-11-20 起）/);
  const both = check((x) => { x.docs.starbucks.push(manual, held({})); });
  assert.deepEqual(failing(both), ['H5']);
  assert.match(linesOf(both, 'H5'), /有 1 筆（[^\n]*）：\n　starbucks-20261201-n9（date-ambiguous/);
  assert.ok(!/manual/.test(linesOf(both, 'H5')) && /manual/.test(h5(both).notes.join('\n')));
  assert.ok(check(() => {}).checks.every((c) => Array.isArray(c.notes) && c.notes.length === 0));
  assert.match(healthMarkdown(both, { today: TODAY, enabled: true, siteUrl: SITE }), /### H5　不成立：[^\n]*\n- 保留超過 8 天[\s\S]*\n- （提醒）另有 1 筆人工保留/);
  // H6：剛好 10 天不算；已經結束、保留中的不算
  assert.deepEqual(failing(check((x) => { x.docs.cosmed[0].source.verifiedAt = '2026-12-14'; })), []);
  assert.deepEqual(failing(check((x) => { x.docs.cosmed[2].source.verifiedAt = '2026-11-01'; })), []);
  // H7：還沒有 7 次紀錄的不判
  assert.deepEqual(failing(check((x) => { x.state.brands.mos.recent = '000'; })), []);
  assert.deepEqual(failing(check((x) => { x.state.brands.mos.recent = '1101101'; })), []);
  // H10：只有兩天不算；讀不到前幾天的狀態檔不算
  assert.deepEqual(failing(check((x) => { x.state.brands.mos.backlog = 5; x.history[0].brands.mos.backlog = 2; })), []);
  assert.deepEqual(failing(check((x) => { x.state.brands.mos.backlog = 5; x.history = [null, null]; })), []);
});

test('P50 H8 讀正式站：建置日期、各品牌對照日不比主線舊；讀不到、檔案不存在都算不成立；影子期改查首頁的 data-built', () => {
  const check = (mutate) => { const x = good(); mutate(x); return checkHealth(x); };
  const stale = check((x) => { const d = JSON.parse(x.site.body); d.brands[0].reconciledAt = '2026-12-23'; x.site.body = JSON.stringify(d); });
  assert.match(linesOf(stale, 'H8'), /starbucks：正式站的對照日是 2026-12-23，比主線的 2026-12-24 舊/);
  assert.match(linesOf(check((x) => { x.site = { url: x.site.url, status: 404, body: '', error: null }; }), 'H8'), /讀不到正式站[\s\S]*HTTP 404[\s\S]*沒有 data\/promos\.json/);
  assert.match(linesOf(check((x) => { x.site = { url: x.site.url, status: 0, body: '', error: '連不上（curl 結束碼 6）' }; }), 'H8'), /連不上/);
  assert.match(linesOf(check((x) => { x.site.body = '<html>'; }), 'H8'), /不是預期的內容/);
  assert.deepEqual(failing(check((x) => { x.site = null; })), ['H8']);
  // 主線的對照日比正式站舊（主線今天沒寫回）不是 H8 的事
  assert.deepEqual(failing(check((x) => { x.state.brands.louisa.reconciledAt = '2026-12-23'; })), []);

  // 影子期（enabled: false）：照樣檢查，H8 改看首頁 <body> 的 data-built
  const shadow = (body) => { const x = good(); x.cfg = { ...CFG, enabled: false }; x.site = { url: `${SITE}/`, status: 200, body, error: null }; return checkHealth(x); };
  assert.equal(shadow(`<!doctype html><html><body data-base="/" data-built="${TODAY}" class="x"><main></main></body></html>`).ok, true);
  assert.match(linesOf(shadow('<html><body data-base="/" data-built="2026-12-23"></body></html>'), 'H8'), /正式站首頁是 2026-12-23 建置的，不是今天/);
  assert.match(linesOf(shadow('<html><body></body></html>'), 'H8'), /讀不到 data-built/);
  const off = shadow('<html><body data-built="2026-12-23"></body></html>');
  assert.deepEqual(failing(off), ['H8'], '影子期其他項目照樣檢查，這裡只有 H8 不成立');
  // 開關開著、站主把全站暫停：正式站本來就沒有 data/promos.json，H8 一樣改看首頁，不會每天誤報
  const paused = good();
  paused.state.paused = true;
  paused.site = { url: `${SITE}/`, status: 200, body: `<html><body data-built="${TODAY}"></body></html>`, error: null };
  assert.equal(checkHealth(paused).ok, true);
  assert.equal(siteTarget(CFG, { SITE_URL: SITE }, paused.state).target, `${SITE}/`);
});

test('P50 每週一輸出 5 筆抽查樣本，圖片來源至少 3 筆（不足就全抽）；不是週一不輸出', () => {
  const { docs } = good(MONDAY);
  assert.equal(auditSample({ cfg: CFG, docs, today: TODAY }), null);
  const sample = auditSample({ cfg: CFG, docs, today: MONDAY });
  assert.equal(sample.length, 5);
  assert.equal(new Set(sample.map((r) => r.id)).size, 5);
  assert.ok(sample.filter((r) => r.source.method === 'image').length >= 3);
  assert.ok(!sample.some((r) => r.id === 'cosmed-20261101-id3'), '已經結束的不抽');
  assert.deepEqual(auditSample({ cfg: CFG, docs, today: MONDAY }).map((r) => r.id), sample.map((r) => r.id), '同一天重跑抽到同一批');
  // 圖片來源只有 2 筆：全抽，其餘補到 5 筆
  const few = { ...docs, mos: docs.mos.slice(0, 2) };
  const s2 = auditSample({ cfg: CFG, docs: few, today: MONDAY });
  assert.deepEqual([s2.length, s2.filter((r) => r.source.method === 'image').length], [5, 2]);
  // 已上架的不到 5 筆：全抽
  const s3 = auditSample({ cfg: CFG, docs: { mos: docs.mos.slice(0, 1), starbucks: docs.starbucks.slice(0, 1) }, today: MONDAY });
  assert.equal(s3.length, 2);
  // 保留中、已下架的不抽
  const s4 = auditSample({ cfg: CFG, docs: { mos: [image('mos-20261201-id1', 'mos', { hold: { reason: 'manual', since: MONDAY, note: '' } }), image('mos-20261201-id2', 'mos', { withdrawnAt: MONDAY })] }, today: MONDAY });
  assert.deepEqual(s4, []);
});

// ---------- 整個流程：讀檔、假的正式站、輸出 ----------

function makeRoot(input, { enabled = true } = {}) {
  const dir = tmp('luopan-promo-health-');
  writeJson(join(dir, 'promos.config.json'), { ...CFG, enabled });
  writeJson(join(dir, 'data/promo-state.json'), input.state);
  for (const [id, promos] of Object.entries(input.docs)) writeJson(join(dir, 'data/catalog', `promos-${id}.json`), { kind: 'promos', channelId: id, promos });
  return dir;
}
function fakeSite(respond) {
  const calls = [];
  return { calls, fetchSite: async (url) => { calls.push(url); return { url, error: null, ...respond(url) }; } };
}

test('P50 整個流程：全部正常 → 要關議題；有狀況 → 要開議題與說明；只對本站自己的網址發請求', async () => {
  const input = good();
  const dir = makeRoot(input);
  const env = { BUILD_DATE: TODAY, SITE_URL: SITE };
  const site = fakeSite(() => ({ status: 200, body: input.site.body }));
  const history = [];
  const deps = { fetchSite: site.fetchSite, now: () => NOW, stateOn: async (date) => { history.push(date); return input.state; } };
  const ok = await runHealth({ root: dir, env, prs: [], deps });
  assert.equal(ok.output[0], '要關議題');
  assert.equal(ok.result.ok, true);
  assert.equal(ok.sample, null);
  assert.match(ok.markdown, /全部正常。/);
  assert.deepEqual(site.calls, [`${SITE}/data/promos.json`]);
  assert.deepEqual(history, ['2026-12-23', '2026-12-22'], 'H10 讀前兩天的狀態檔');

  // 有狀況：今天沒寫回、正式站也沒重建、有合併請求卡住
  const bad = structuredClone(input);
  bad.state.run.date = '2026-12-23';
  for (const id of AUTOS) Object.assign(bad.state.brands[id], { checkedAt: '2026-12-23', reconciledAt: '2026-12-22' });
  const dir2 = makeRoot(bad);
  const site2 = fakeSite(() => ({ status: 200, body: input.site.body.replace(`"builtFor":"${TODAY}"`, '"builtFor":"2026-12-23"') }));
  const r = await runHealth({ root: dir2, env, prs: [{ number: 9, title: '店家活動更新 2026-12-24', createdAt: '2026-12-24T03:30:00Z', url: 'https://github.com/o/r/pull/9', isCrossRepository: false }], deps: { ...deps, fetchSite: site2.fetchSite } });
  assert.equal(r.output[0], '要開議題');
  assert.deepEqual(failing(r.result), ['H1', 'H2', 'H4', 'H8']);
  assert.match(r.markdown, /有 4 項不成立：H1、H2、H4、H8。/);
  assert.match(r.markdown, /### H1　不成立：今天有寫回\n- 狀態檔的 run\.date 是 2026-12-23/);
  assert.match(r.markdown, /### H3　正常：/);
  assert.match(r.markdown, /docs\/PROMOS_RUNBOOK\.md/);
  assert.ok(r.output.some((l) => /^H8 不成立/.test(l)) && r.output.some((l) => /^  #9 開著超過 3 小時/.test(l)));

  // 影子期：請求的是首頁
  const dir3 = makeRoot(input, { enabled: false });
  const site3 = fakeSite(() => ({ status: 200, body: `<html><body data-base="/" data-built="${TODAY}"></body></html>` }));
  const shadow = await runHealth({ root: dir3, env, deps: { ...deps, fetchSite: site3.fetchSite } });
  assert.deepEqual(site3.calls, [`${SITE}/`]);
  assert.equal(shadow.output[0], '要關議題');
  assert.match(shadow.markdown, /影子期/);

  // 週一：另外輸出抽查樣本
  const mon = good(MONDAY);
  const dir4 = makeRoot(mon);
  const site4 = fakeSite(() => ({ status: 200, body: mon.site.body }));
  const m = await runHealth({ root: dir4, env: { BUILD_DATE: MONDAY, SITE_URL: SITE }, deps: { ...deps, now: () => Date.parse(`${MONDAY}T08:37:00Z`), fetchSite: site4.fetchSite, stateOn: async () => mon.state } });
  assert.equal(m.output[0], '要關議題');
  assert.equal(m.sample.length, 5);
  assert.ok(m.sample.filter((x) => x.source.method === 'image').length >= 3);
  assert.match(m.output.at(-1), /抽查樣本 5 筆（圖片來源 [345] 筆）/);
  for (const x of m.sample) assert.ok(m.auditMarkdown.includes(`\`${x.id}\``) && m.auditMarkdown.includes(x.source.url) && m.auditMarkdown.includes(x.period.text));
  assert.match(m.auditMarkdown, /imageSources 改成 off/);
  assert.match(m.auditMarkdown, /由排程代理在每週一下午自動對照官方頁面，結果會留言在這張議題/);
  assert.doesNotMatch(m.auditMarkdown, /請點開官方連結|把結果留言/);
  // 抽查議題的內文讀得回來：樣本日期與 id 一筆不差（H13 與抽查代理都靠它）
  assert.deepEqual(parseAuditIssue(m.auditMarkdown), { date: MONDAY, ids: m.sample.map((x) => x.id) });

  // 整個過程沒有任何對品牌主機的請求
  for (const url of [...site.calls, ...site2.calls, ...site3.calls, ...site4.calls]) {
    const host = new URL(url).hostname;
    assert.equal(host, 'luopan.example');
    assert.ok(!BRAND_HOSTS.includes(host));
  }
});

test('P50 看門狗不讀品牌官網：本站網址的主機出現在品牌白名單裡就拒絕執行；程式裡沒有品牌主機', async () => {
  assert.deepEqual(siteTarget(CFG, { SITE_URL: SITE }), { siteUrl: SITE, target: `${SITE}/data/promos.json` });
  assert.deepEqual(siteTarget({ ...CFG, enabled: false }, { SITE_URL: SITE }).target, `${SITE}/`);
  assert.equal(new URL(siteTarget(CFG, {}).siteUrl).protocol, 'https:');
  assert.throws(() => siteTarget(CFG, { SITE_URL: 'https://www.starbucks.com.tw' }), /不讀品牌官網/);
  const input = good();
  const site = fakeSite(() => ({ status: 200, body: input.site.body }));
  await assert.rejects(runHealth({ root: makeRoot(input), env: { BUILD_DATE: TODAY, SITE_URL: 'https://www.mos.com.tw' }, deps: { fetchSite: site.fetchSite, stateOn: async () => null } }), /不讀品牌官網/);
  assert.deepEqual(site.calls, []);
  const src = readFileSync(join(root, 'scripts/promo-health.mjs'), 'utf8');
  for (const h of BRAND_HOSTS) assert.ok(!src.includes(h));
  assert.ok(!/promo-adapters|promo-probe/.test(src), '看門狗不載入讀官網的程式');
});

test('P50 H10 用的歷史：從 git 讀主線在某個台灣日期結束時的狀態檔', async () => {
  const dir = tmp('luopan-promo-health-git-');
  const git = (args, date) => {
    const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) } });
    assert.equal(r.status, 0, r.stderr);
  };
  const commit = (backlog, date) => {
    const s = good().state; s.brands.mos.backlog = backlog;
    writeJson(join(dir, 'data/promo-state.json'), s);
    git(['add', 'data/promo-state.json']);
    git(['commit', '-q', '-m', `state ${backlog}`], date);
  };
  git(['init', '-q']);
  commit(3, '2026-12-22T11:40:00+08:00');
  commit(4, '2026-12-23T11:40:00+08:00');
  commit(5, '2026-12-23T15:20:00+08:00');
  commit(6, '2026-12-24T00:30:00+08:00'); // 台灣已經是 24 日，UTC 還是 23 日
  assert.equal((await stateOn(dir, '2026-12-22')).brands.mos.backlog, 3);
  assert.equal((await stateOn(dir, '2026-12-23')).brands.mos.backlog, 5, '取那一天最後一次提交');
  assert.equal(await stateOn(dir, '2026-12-21'), null, '那一天還沒有狀態檔');
  assert.equal(await stateOn(tmp('luopan-promo-health-nogit-'), '2026-12-23'), null);
});

test('抽查議題的內文一天只更新一次（假的 gh 實際跑）：備援當晚再跑，不換掉已經列出的樣本', () => {
  const wf = readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8');
  const step = wf.slice(wf.indexOf('- name: 每週一更新抽查樣本'));
  const script = step.slice(step.indexOf('run: |\n') + 7).replace(/^ {10}/gm, '');
  const dir = tmp('luopan-promo-audit-once-');
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin/gh'), `#!/bin/bash
case "$1 $2" in
  "issue list") echo "$N";;
  "issue view") [ -z "$FAIL" ] || exit 1; cat "$NOW";;
  "issue edit"|"issue create") echo "$2" >> "$CALLS";;
esac
`, { mode: 0o755 });
  const f = { CALLS: join(dir, 'calls'), NOW: join(dir, 'now') };
  const go = (now, { N = '27', FAIL = '' } = {}) => {
    writeFileSync(f.CALLS, '');
    writeFileSync(f.NOW, now);
    writeFileSync(join(dir, 'promo-audit.md'), auditMarkdown([], { today: MONDAY }));
    const r = spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, ...f, N, FAIL, TITLE: 't', PATH: `${join(dir, 'bin')}:${process.env.PATH}`, RUNNER_TEMP: dir }, encoding: 'utf8' });
    return [r.status, readFileSync(f.CALLS, 'utf8').trim()];
  };
  assert.deepEqual(go('', { N: '' }), [0, 'create']);
  assert.deepEqual(go(auditIn(WEEK).issue.body), [0, 'edit'], '上週的樣本：換成今天的');
  assert.deepEqual(go(auditIn(MONDAY).issue.body), [0, ''], '今天已經更新過：不動');
  assert.deepEqual(go(auditIn(MONDAY).issue.body.replaceAll('\n', '\r\n')), [0, ''], '換行符號不同也認得');
  assert.deepEqual(go('', { FAIL: '1' }), [1, ''], '讀不到現有內文：不覆蓋，這一步失敗');
});

test('看門狗的議題流程實際跑一遍（假的 gh）：只認自己那張標題，排程代理用同一個標籤開的議題不覆蓋、不關閉、不拿來比對', () => {
  const wf = readFileSync(join(root, '.github/workflows/promos-daily.yml'), 'utf8');
  const TITLE = wf.match(/\n {6}HEALTH_TITLE: (.+)\n/)?.[1];
  assert.ok(TITLE, '看門狗的標題只寫在一個地方');
  assert.ok(readFileSync(join(root, 'docs/PROMOS_RUNBOOK.md'), 'utf8').includes(TITLE), '手冊寫的標題要和流程一致');
  const script = (from, to) => { const s = wf.slice(wf.indexOf(from), wf.indexOf(to)); return s.slice(s.indexOf('run: |\n') + 7).replace(/^ {10}/gm, ''); };
  const find = script('- id: issue\n', '      - id: health\n');
  const act = script('- name: 開立、更新或關閉看門狗議題', '      - name: 每週一更新抽查樣本');
  const dir = tmp('luopan-promo-health-issue-');
  mkdirSync(join(dir, 'bin'));
  // 假的 gh：issue list 回傳準備好的清單（有 --jq 就照樣套用），其餘的呼叫記下來
  writeFileSync(join(dir, 'bin/gh'), `#!/bin/bash
if [ -n "$GH_FAIL" ]; then exit 1; fi
if [ "$1 $2" = "issue list" ]; then
  while [ $# -gt 0 ]; do if [ "$1" = "--jq" ]; then jq -r "$2" "$ISSUES"; exit; fi; shift; done
  cat "$ISSUES"; exit
fi
echo "$@" >> "$CALLS"
if [ "$1 $2" = "issue view" ]; then echo "body $3"; fi
`, { mode: 0o755 });
  const agent = { number: 9, title: 'promo-probe 出錯 2026-12-25' }, own = { number: 5, title: TITLE };
  const go = (issues, HEALTH, extra = {}) => {
    const f = { ISSUES: join(dir, 'issues.json'), CALLS: join(dir, 'calls'), GITHUB_OUTPUT: join(dir, 'out') };
    writeJson(f.ISSUES, issues);
    for (const x of [f.CALLS, f.GITHUB_OUTPUT]) writeFileSync(x, '');
    const env = { ...process.env, ...f, ...extra, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, RUNNER_TEMP: dir, HEALTH_TITLE: TITLE, HEALTH, NOTIFY: 'yes' };
    const a = spawnSync('bash', ['-e', '-c', find], { env, encoding: 'utf8' });
    if (a.status !== 0) return { failed: true };
    const n = readFileSync(f.GITHUB_OUTPUT, 'utf8').match(/^number=(.*)$/m)[1];
    const prev = readFileSync(join(dir, 'promo-health-prev.md'), 'utf8').trim();
    const b = spawnSync('bash', ['-e', '-c', act], { env: { ...env, n }, encoding: 'utf8' });
    assert.equal(b.status, 0, b.stderr);
    return { n, prev, calls: readFileSync(f.CALLS, 'utf8').split('\n').filter((l) => /^issue (create|edit|comment|close)/.test(l)) };
  };
  // 只有代理的議題：有狀況就另外開一張自己的；正常時什麼都不做
  const a = go([agent], 'open');
  assert.deepEqual([a.n, a.prev, a.calls.length], ['', '', 1]);
  assert.ok(a.calls[0].startsWith(`issue create --title ${TITLE} --label promo-health `), a.calls[0]);
  assert.deepEqual(go([agent], 'close').calls, []);
  // 兩張都開著（代理那張比較新、排在前面）：只動自己那張
  const b = go([agent, own], 'open');
  assert.deepEqual([b.n, b.prev], ['5', 'body 5']);
  assert.deepEqual(b.calls.map((l) => l.split(' ').slice(0, 3).join(' ')), ['issue comment 5', 'issue edit 5']);
  const c = go([agent, own], 'close').calls;
  assert.ok(c.length === 1 && c[0].startsWith('issue close 5 '), c.join());
  // 讀不到議題清單：整步失敗，不當成「沒有議題」又多開一張
  assert.ok(go([own], 'open', { GH_FAIL: '1' }).failed);
});
