// 店家活動總開關的小工具（scripts/promo-switch.mjs）。只測純函式，不改 repo 的設定檔。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setEnabled, verifyBuild } from '../scripts/promo-switch.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const text = readFileSync(new URL('../promos.config.json', import.meta.url), 'utf8');

test('setEnabled：只動 enabled 這一個值，其他文字逐字不變；反過來兩次等於沒改', () => {
  const on = setEnabled(text, 'on').text;
  const off = setEnabled(text, 'off').text;
  assert.deepEqual([JSON.parse(on).enabled, JSON.parse(off).enabled], [true, false]);
  assert.ok([on, off].includes(text), '其中一份就是現在的檔案');
  const diff = on.split('\n').filter((l, i) => l !== off.split('\n')[i]);
  assert.deepEqual(diff, ['  "enabled": true,']);
  assert.equal(setEnabled(setEnabled(text, 'flip').text, 'flip').text, text);
  assert.throws(() => setEnabled(text, 'maybe'), /on、off 或 flip/);
  assert.throws(() => setEnabled('{"enabled":"yes"}', 'on'), /必須是 true 或 false/);
  assert.throws(() => setEnabled('{"a":1,"enabled":false}', 'on'), /第一個欄位/);
});

test('verifyBuild：開著要有頁面與資料、關著或暫停不能有；設定與合併結果不一致、沒有合併結果都算問題', () => {
  const all = () => true;
  const none = () => false;
  const m = (enabled, paused = false) => ({ kind: 'promos', enabled, paused });
  assert.deepEqual(verifyBuild({ enabled: true }, m(true), all), []);
  assert.deepEqual(verifyBuild({ enabled: false }, m(false), none), []);
  assert.deepEqual(verifyBuild({ enabled: true }, m(true, true), none), []);
  assert.equal(verifyBuild({ enabled: true }, m(true), none).length, 2);
  assert.equal(verifyBuild({ enabled: false }, m(false), all).length, 2);
  assert.match(verifyBuild({ enabled: true }, m(false), none)[0], /合併結果卻是 false/);
  assert.match(verifyBuild({ enabled: true }, null, none)[0], /merge-research/);
});

test('data/site/promos.json 不進版控：整個資料夾一起加也不會帶到它', () => {
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  if (git('rev-parse', '--is-inside-work-tree').status !== 0) return; // 不是 git 工作目錄（例如只有檔案的副本）
  assert.equal(git('check-ignore', '-q', '--no-index', 'data/site/promos.json').status, 0);
  assert.equal(git('ls-files', 'data/site/promos.json').stdout, '');
  assert.notEqual(git('check-ignore', '-q', '--no-index', 'data/site/cards.json').status, 0, '其他合併輸出照舊有追蹤');
});
