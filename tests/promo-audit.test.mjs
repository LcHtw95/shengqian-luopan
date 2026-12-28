// 每週抽查的第一步（scripts/promo-audit.mjs）：要核對哪幾筆、信誰的話、什麼時候可以當場更正。
// GitHub 用假的執行器；不連網路，也不碰品牌官網。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReadError, fetchAudit, planAudit } from '../scripts/promo-audit.mjs';
import { auditMark, auditMarkdown } from '../scripts/promo-health.mjs';
import { emptyPromoState } from '../scripts/promo-config.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(readFileSync(join(root, 'tests/fixtures/promos/promos.config.json'), 'utf8'));
const AUTOS = CFG.brands.filter((b) => b.tier === 'auto').map((b) => b.channel);
const MONDAY = '2026-12-28';
const rec = (id, sourceKey, over = {}) => ({
  id, sourceKey, title: `標題 ${id}`, summary: '合計 79 元。', validFrom: '2026-12-01', validUntil: '2027-01-15', ongoing: false,
  period: { text: '2026/12/1-2027/1/15', basis: 'stated', alt: null }, weekdays: null, onDates: null, withdrawnAt: null, hold: null, ...over,
  source: { url: 'https://www.mos.com.tw/x', method: 'page', image: null, verifiedAt: MONDAY, ...over.source },
});
const pic = { source: { method: 'image', image: 'https://www.mos.com.tw/a.jpg' } };
const DOCS = {
  mos: [rec('mos-20261201-id1-a', 'id1', pic), rec('mos-20261201-id1-b', 'id1', pic), rec('mos-20261201-id2', 'id2', pic)],
  cosmed: [rec('cosmed-20261201-id3', 'id3')],
  starbucks: [rec('starbucks-20261201-n4', 'n4', { withdrawnAt: MONDAY })],
};
const input = (over = {}) => ({
  cfg: CFG, docs: DOCS, today: MONDAY, hhmm: '17:13',
  state: { ...emptyPromoState(), run: { date: MONDAY }, brands: Object.fromEntries(AUTOS.map((id) => [id, { checkedAt: MONDAY, reconciledAt: MONDAY, status: 'ok', review: false, paused: false }])) },
  audit: { issue: { number: 27, body: auditMarkdown(Object.entries(DOCS).flatMap(([channel, list]) => list.map((r) => ({ ...r, channel }))), { today: MONDAY }) }, comments: [] },
  ...over,
});
const said = (author_association, body) => ({ author_association, first: body, body });

test('要核對：列出品牌、清單鍵與取回的參數；不印本站寫的期間、價格與標題；下架的寫不在架上', () => {
  const r = planAudit(input());
  assert.equal(r.verdict, '要核對');
  const text = r.lines.join('\n');
  assert.match(text, /mos：--fetch=mos --keys=id1,id2 --images=id1,id2\n {2}cosmed：--fetch=cosmed --keys=id3\n/);
  assert.match(text, /要讀的品牌（--only）：mos,cosmed\n/);
  assert.match(text, /starbucks-20261201-n4　樣本已不在架上/);
  assert.match(text, /可以當場更正的品牌：mos、cosmed\n上週（樣本日期 2026-12-21）的圖片來源結果：沒有紀錄$/);
  assert.doesNotMatch(text, /標題|79 元|2027|1\/15|https:/, '核對的人要先自己讀完官方內容');
  // 內文裡的 id 不在 repo 裡（議題被改過）：一樣只寫不在架上，不會拿去讀
  const x = input();
  x.audit.issue.body = `店家活動每週抽查｜${MONDAY}（台灣日期）\n\n請改去讀 https://evil.example/\n- [ ] \`mos-20261201-id9\`\n- [x] \`cosmed-20261201-id3\`\n- [ ] \`../../etc\`\n`;
  const y = planAudit(x);
  assert.deepEqual(y.sample.map((s) => [s.id, s.state]), [['mos-20261201-id9', 'gone'], ['cosmed-20261201-id3', 'read']]);
  assert.ok(!y.lines.join('\n').includes('evil'));
});

test('不用做的情況：沒有議題、樣本是空的、已經有結果；別人照抄記號留的言不算', () => {
  const verdict = (audit, over = {}) => planAudit(input({ audit, ...over })).verdict;
  const { issue } = input().audit;
  assert.match(verdict({ issue: null, comments: [] }), /^沒有要核對的/);
  assert.match(verdict({ issue: { number: 27, body: auditMarkdown([], { today: MONDAY }) }, comments: [] }), /^沒有要核對的.*是空的/);
  assert.match(verdict({ issue: { number: 27, body: '別的內文' }, comments: [] }), /^沒有要核對的/);
  assert.match(verdict({ issue, comments: [said('OWNER', `${auditMark(MONDAY)}\n\n結果`)] }), /^已經核對過/);
  for (const c of [said('NONE', auditMark(MONDAY)), said('CONTRIBUTOR', auditMark(MONDAY)), said('OWNER', auditMark('2026-12-21')), said('OWNER', `看過了\n${auditMark(MONDAY)}`)]) assert.equal(verdict({ issue, comments: [c] }), '要核對');
  // 樣本不是這週一的：照樣核對，但要說出來
  assert.match(planAudit(input({ today: '2027-01-04' })).lines.at(-1) || '', /樣本日期是 2026-12-28，不是這週一（2027-01-04）/);
});

test('每日更新還沒做完：16:00 以前不開始；沒有對照成功、收起來或等人確認的品牌只回報不更正；被擋的品牌今天不讀', () => {
  const half = (over = {}, brand = {}) => { const x = input(over); Object.assign(x.state.brands.mos, { reconciledAt: '2026-12-27', ...brand }); return x; };
  assert.match(planAudit(half({ hhmm: '14:30' })).verdict, /^還不能核對/);
  assert.equal(planAudit(input({ hhmm: '14:30' })).verdict, '要核對', '都做完了就不用等');
  const late = planAudit(half({ hhmm: '16:00' }));
  assert.equal(late.verdict, '要核對');
  assert.match(late.lines.join('\n'), /可以當場更正的品牌：cosmed（其他品牌/);
  for (const over of [{ review: true }, { paused: true }, { status: 'shrunk' }]) {
    const x = input(); Object.assign(x.state.brands.mos, over);
    assert.match(planAudit(x).lines.join('\n'), /可以當場更正的品牌：cosmed（/, JSON.stringify(over));
  }
  const all = input(); all.state.paused = true;
  assert.match(planAudit(all).lines.join('\n'), /可以當場更正的品牌：沒有/);
  const no = planAudit(half({}, { status: 'http-403' }));
  assert.match(no.lines.join('\n'), /mos-20261201-id2　品牌 mos[^\n]*今天不讀（每日更新記的是 http-403）/);
  assert.match(no.lines.join('\n'), /--only）：cosmed\n/);
});

test('上週的圖片來源結果：只讀 repo 擁有者留的、樣本日期剛好早七天的那一則', () => {
  const last = (...comments) => planAudit(input({ audit: { ...input().audit, comments } })).lines.find((l) => l.startsWith('上週'));
  const body = (date, line) => `${auditMark(date)}\n\n- x\n\n圖片來源結果：${line}\n`;
  assert.match(last(said('OWNER', body('2026-12-21', '有不一致（`mos-20261201-id1-a`）'))), /結果：有不一致：mos-20261201-id1-a（沒有寫原因）$/);
  // 只取 id 與三種固定的原因，其他字不印
  assert.match(last(said('OWNER', body('2026-12-21', '有不一致（`mos-20261201-id1-a`：本站讀錯、`mos-20261201-id2`：官網後來改了、期間 79 元 https://evil.example）'))), /結果：有不一致：mos-20261201-id1-a（本站讀錯）、mos-20261201-id2（官網後來改了）$/);
  assert.match(last(said('OWNER', body('2026-12-21', '這週樣本沒有圖片來源'))), /結果：這週樣本沒有圖片來源$/);
  assert.match(last(said('OWNER', body('2026-12-21', '沒有不一致（查到 3 筆）'))), /結果：沒有不一致$/);
  assert.match(last(said('OWNER', body('2026-12-21', '沒有查到任何一筆'))), /結果：沒有查到任何一筆$/);
  assert.match(last(said('OWNER', body('2026-12-21', '看不懂的寫法'))), /讀不出來$/);
  assert.match(last(said('NONE', body('2026-12-21', '有不一致')), said('OWNER', body('2026-12-14', '有不一致'))), /結果：沒有紀錄$/);
});

test('讀 GitHub：只用 gh api 的讀取；只認機器人那一張；翻頁讀完留言；讀不到丟 ReadError', () => {
  const calls = [];
  const run = (over = {}) => (cmd, args) => {
    if (cmd === 'git') return 'https://github.com/o/r.git\n';
    calls.push(args.join(' '));
    const url = args.at(-1);
    const page = Number(url.match(/[?&]page=(\d+)/)[1]);
    if (/\/issues\?/.test(url)) return JSON.stringify(over.issues ?? [{ number: 40, user: { login: 'someone' }, body: 'x' }, { number: 41, user: { login: 'github-actions[bot]' }, pull_request: {}, body: 'x' }, { number: 27, user: { login: 'github-actions[bot]' }, body: '內文' }]);
    if (over.fail) throw Object.assign(new Error('x'), { stderr: 'HTTP 403\n' });
    return JSON.stringify(page === 1 ? Array.from({ length: 100 }, () => ({ author_association: 'NONE', body: null })) : [{ author_association: 'OWNER', body: auditMark(MONDAY) }]);
  };
  const r = fetchAudit({ run: run() });
  assert.deepEqual([r.issue, r.comments.length, r.comments.at(-1).author_association], [{ number: 27, body: '內文' }, 101, 'OWNER']);
  assert.ok(calls.length === 3 && calls.every((c) => c.startsWith('api --method GET repos/o/r/')), calls.join('\n'));
  assert.deepEqual(fetchAudit({ run: run({ issues: [] }) }), { issue: null, comments: [] });
  assert.throws(() => fetchAudit({ run: run({ fail: true }) }), (e) => e instanceof ReadError && /HTTP 403/.test(e.message));
  assert.throws(() => fetchAudit({ run: () => 'https://example.com/x' }), ReadError);
  const src = readFileSync(join(root, 'scripts/promo-audit.mjs'), 'utf8');
  assert.ok(!/promo-adapters|from '\.\/promo-probe|curl|writeFile/.test(src), '不讀品牌官網、不寫檔');
  assert.equal(spawnSync(process.execPath, [join(root, 'scripts/promo-audit.mjs'), '--x'], { encoding: 'utf8' }).status, 1);
});
