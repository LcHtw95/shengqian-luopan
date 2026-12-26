// 建置產物、部署設定與本機工具的測試：實際執行 build.mjs（輸出到 dist-test-*，測完刪除）。
// 資料用 repo 裡當下的 data/site；會隨日期變動的數字不寫死，只檢查結構與說法。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, cpSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, rank, validity, addDays, accountView, compareAccounts, pendingStats, applyClosed } from '../src/assets/engine.js';
import { esc, resultsList, bestFree, rateCell, interestCell, untilText, applyText } from '../src/assets/render.js';
import { PROMO_TEXT } from '../src/assets/promo-text.js';
import { resolveSiteUrl, DEFAULT_SITE_URL } from '../scripts/site-url.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// 不讓外面的環境變數（CI 平台的網址、其他測試的設定）影響這裡的建置；BUILD_DATE 保留，方便用指定日期（例如換期日）跑同一組測試
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SITE_URL|REPO_URL|OUT_DIR|DATA_DIR|LINK_STYLE|SPA|CI|GITHUB_ACTIONS|VERCEL.*|CF_PAGES.*|GEO_DIR|MAP_CONFIG|GAME_CONFIG|GEO_STRICT|CONTACT_URL|SITE_OPERATOR|HOSTING_NAME|PROMO_CONFIG|PROMO_STATE|PROMOS_STRICT|PROMOS_PREVIEW|PROMOS_OFF)$/.test(k)));
const made = [];
after(() => { for (const p of made) rmSync(p, { recursive: true, force: true }); });

let seq = 0;
function build(env = {}) {
  const name = `dist-test-${process.pid}-${seq++}`;
  made.push(join(root, name));
  const r = spawnSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...baseEnv, OUT_DIR: name, ...env }, encoding: 'utf8' });
  return { name, dir: join(root, name), status: r.status, out: r.stdout + r.stderr };
}
const run = (script, args = [], env = {}) => {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: root, env: { ...baseEnv, ...env }, encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
};
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const meta = (html, name) => (html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`)) || [])[1] || '';
const text = (html) => html.replace(/<[^>]+>/g, '');
/** 複製一份資料夾供竄改（只帶建置會讀的檔案）。 */
function dataCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'luopan-data-'));
  made.push(dir);
  mkdirSync(join(dir, 'site'));
  for (const f of ['channels', 'cards', 'accounts', 'payments', 'merchants', 'invest']) cpSync(join(root, 'data/site', `${f}.json`), join(dir, 'site', `${f}.json`));
  for (const f of ['channels.json', 'freshness.json', 'source-state.json']) if (existsSync(join(root, 'data', f))) cpSync(join(root, 'data', f), join(dir, f));
  const edit = (rel, fn) => { const p = join(dir, rel); const doc = JSON.parse(readFileSync(p, 'utf8')); const out = fn(doc); writeFileSync(p, JSON.stringify(out === undefined ? doc : out)); };
  mutate(edit, dir);
  return dir;
}

const main = build();
const pagesOf = (dir) => walk(dir).filter((f) => f.endsWith('.html'));
const site = JSON.parse(read(main.dir, 'data/site-data.json'));
const index = buildIndex(site.channels);

test('建置成功，產物通過 check-dist', () => {
  assert.equal(main.status, 0, main.out);
  const chk = run('scripts/check-dist.mjs', [main.name]);
  assert.equal(chk.status, 0, chk.out);
});

test('「最高」「最省」的說法都帶範圍與條件：說明文字不點名單一卡片、寫明本站收錄與估算金額', () => {
  const total = site.cards.length;
  for (const f of pagesOf(main.dir)) {
    const html = readFileSync(f, 'utf8');
    const rel = f.slice(main.dir.length + 1);
    const title = (html.match(/<title>([^<]*)/) || [])[1];
    const desc = meta(html, 'description');
    assert.ok(!/最省/.test(title + desc + meta(html, 'og:description') + (html.match(/<h1[^>]*>([^<]*)/) || [])[1]), `${rel}：標題或說明不用「最省」`);
    assert.equal(meta(html, 'og:description'), desc, rel);
    if (/^channels\/[^/]+\//.test(rel) && /最高/.test(desc)) {
      assert.ok(desc.includes(`本站收錄的 ${total} 張卡中，以消費 NT$1,000 估算`), `${rel}：${desc}`);
      assert.ok(!/最高為/.test(desc), `${rel}：不點名單一卡片`);
      // 有門檻的數字一定和「達成指定資格、任務或登錄後」寫在一起；沒有門檻的寫明不需資格或登錄
      assert.ok(/不需特定資格或登錄/.test(desc) || /達成指定資格、任務或登錄後/.test(desc), `${rel}：${desc}`);
    }
  }
  // 通路頁的排行說明寫明比較範圍
  const px = read(main.dir, 'channels/pxmart/index.html');
  assert.match(px, new RegExp(`<p class="muted" id="r-note">依消費 NT\\$1,000 估算；只比較本站收錄的 ${total} 張卡，其中 \\d+ 張在這裡有回饋資料。`));
  assert.ok(!px.includes('實際回饋率') && !px.includes('實際有效回饋率'));
});

test('通路頁：排行第一名有門檻時，答案與說明都把「不需條件」與「達成條件後」分開', () => {
  let checked = 0;
  for (const t of index.values()) {
    if ((site.noPage || []).includes(t.id) || (t.isCategory && site.emptyCats.includes(t.id))) continue;
    const list = rank(site.cards, t, { today: site.builtAt, amount: 1000 });
    const top = list[0];
    if (!top || !(top.est.value > 0) || top.reward.source?.confidence === 'low') continue;
    const html = read(main.dir, `channels/${t.id}/index.html`);
    const answer = (html.match(/<p class="answer" id="r-answer"[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '';
    const free = bestFree(list);
    const gated = top.reward.audience === 'condition' || top.reward.needRegistration;
    if (gated && free && free.est.value < top.est.value) {
      assert.match(answer, /不需資格或登錄，估算最高[\s\S]*(達成條件後最高|登錄後最高)/, t.id);
      assert.match(html, /<span class="pick">估算最高（(需達成條件|需登錄)）<\/span>/, t.id);
      assert.match(meta(html, 'description'), /不需特定資格或登錄的回饋最高約 NT\$[\d,]+，達成指定資格、任務或登錄後最高約 NT\$[\d,]+/, t.id);
      checked++;
    } else if (!gated) {
      assert.match(answer, /^<span class="answer-k">估算最高<\/span>/, t.id);
      assert.match(html, /<span class="pick">估算最高<\/span>/, t.id);
    }
  }
  assert.ok(checked > 0 || site.cards.every((c) => c.rewards.every((r) => r.audience !== 'condition')), '至少檢查到一個第一名有門檻的通路');
});

test('信用卡列表：「收錄的回饋中最高」帶條件標籤與可由瀏覽器更新的有效狀態', () => {
  const html = read(main.dir, 'cards/index.html');
  const bests = [...html.matchAll(/<span class="card-best" data-reward>([\s\S]*?)<\/span>　·/g)].map((m) => m[1]);
  assert.ok(bests.length > 0 || /新一期權益查核中/.test(html));
  for (const b of bests) {
    assert.match(b, /^收錄的回饋中最高 <b>[\d.]+%<\/b>（/);
    assert.match(b, /<span class="badge [a-z]+" data-validity data-from="[^"]*" data-until="[^"]*">/);
  }
  assert.ok(!/<p class="muted">最高 /.test(html));
  assert.match(html, /通常限指定通路或方案，並有上限、條件與期限/);
});

test('沒有整類適用回饋的類別：不列「整個類別」選項；只有一個通路的不產生類別頁，其餘改成不列入 sitemap 的導覽頁', () => {
  const home = read(main.dir, 'index.html');
  const sitemap = read(main.dir, 'sitemap.xml');
  const kids = (id) => site.channels.channels.filter((c) => c.category === id);
  // 資料面的定義：類別本身排不出任何卡或支付工具
  for (const cat of site.channels.categories) {
    const n = rank(site.cards, index.get(cat.id), { today: site.builtAt, includeNew: true }).length + rank(site.payments, index.get(cat.id), { today: site.builtAt, includeNew: true }).length;
    if (n > 0) assert.ok(!site.emptyCats.includes(cat.id), cat.id);
  }
  for (const id of site.emptyCats) {
    assert.ok(!home.includes(`<option value="${id}"`), `${id} 不該出現在首頁清單`);
    assert.ok(!sitemap.includes(`/channels/${id}/`), `${id} 不該在 sitemap`);
    const file = join(main.dir, 'channels', id, 'index.html');
    if (kids(id).length <= 1) {
      assert.ok(site.noPage.includes(id) && !existsSync(file), `${id} 只有一個通路，不產生類別頁`);
    } else {
      const html = readFileSync(file, 'utf8');
      assert.match(html, /<meta name="robots" content="noindex">/);
      assert.ok(!html.includes('id="finder"') && !html.includes('目前沒有查到適用此通路'), `${id} 的導覽頁不畫空的排行`);
      for (const k of kids(id)) assert.ok(html.includes(`channels/${k.id}/`), `${id} 導覽頁連到 ${k.id}`);
    }
  }
  // 沒有類別頁的類別：通路總覽與子通路的麵包屑都不連過去
  for (const id of site.noPage) for (const f of pagesOf(main.dir)) assert.ok(!readFileSync(f, 'utf8').includes(`channels/${id}/`), `${f} 連到不存在的 ${id}`);
  // 標題不重複（同名的類別與通路，例如「保費」）
  const titles = pagesOf(main.dir).map((f) => (readFileSync(f, 'utf8').match(/<title>([^<]*)/) || [])[1]);
  assert.equal(new Set(titles).size, titles.length);
  assert.ok(Math.max(...titles.map((t) => [...t].length)) <= 45, '標題去掉括號說明後不超過 45 個字');
});

test('通路頁的下拉選單只先放目前這一個選項（其餘由瀏覽器端補上），首頁保留完整清單', () => {
  const page = read(main.dir, 'channels/pxmart/index.html');
  const sel = page.match(/<select id="f-channel">([\s\S]*?)<\/select>/)[1];
  assert.equal(sel.match(/<option/g).length, 1);
  assert.match(sel, /<option value="pxmart" selected>/);
  const home = read(main.dir, 'index.html').match(/<select id="f-channel">([\s\S]*?)<\/select>/)[1];
  assert.equal(home.match(/<option/g).length, 1 + site.channels.channels.length + site.channels.categories.length - site.emptyCats.length);
});

test('內容安全政策：每頁有不含 unsafe-inline 的 meta、沒有行內指令；vercel.json 的標頭一致', () => {
  // img-src 多出來的那個網域是 map.config.json 設定的街道底圖來源（使用者同意後才載入）；其餘指令不變
  const want = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; base-uri 'self'; form-action 'none'; object-src 'none'";
  for (const f of pagesOf(main.dir)) {
    const html = readFileSync(f, 'utf8');
    const csp = (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1];
    assert.equal(csp && csp.replace(/&#39;/g, "'"), want, f);
    for (const m of html.matchAll(/<script\b([^>]*)>/g)) assert.ok(/\ssrc="/.test(m[1]) || /application\/ld\+json/.test(m[1]), `${f} 有行內指令`);
    assert.ok(html.indexOf('http-equiv="Content-Security-Policy"') < html.indexOf('<script'), `${f}：政策要在第一個指令之前`);
  }
  const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  const headers = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value]));
  assert.equal(headers['Content-Security-Policy'], `${want}; frame-ancestors 'none'`);
  assert.ok(!/interest-cohort/.test(headers['Permissions-Policy']));
  // 定位只開放給本站自己（首頁的「用我的位置找附近」），相機與麥克風照舊關閉
  assert.equal(headers['Permissions-Policy'], 'camera=(), microphone=(), geolocation=(self)');
  // Vercel 每次部署都重新合併（依當天日期剔除過期資料）、驗證、建置、檢查；
  // 產物檢查不過時，改成不輸出店家活動再建一次，第二次還不過才讓部署失敗
  assert.equal(vercel.buildCommand, 'node scripts/merge-research.mjs && node scripts/validate-site-data.mjs && node build.mjs && (node scripts/check-dist.mjs || (PROMOS_OFF=1 node build.mjs && node scripts/check-dist.mjs))');
});

test('check-dist 會擋下行內指令、javascript: 連結與重複的標題', () => {
  const t = build();
  const file = join(t.dir, 'about/index.html');
  const orig = readFileSync(file, 'utf8');
  const expectFail = (html, re) => { writeFileSync(file, html); const r = run('scripts/check-dist.mjs', [t.name]); assert.equal(r.status, 1, r.out); assert.match(r.out, re); };
  expectFail(orig.replace('</body>', '<script>alert(1)</script></body>'), /含行內指令/);
  expectFail(orig.replace('<main id="main" class="wrap">', '<main id="main" class="wrap"><a href="javascript:alert(1)">x</a>'), /非 https 連結 javascript:/);
  expectFail(orig.replace('<main id="main" class="wrap">', '<main id="main" class="wrap"><img src="x.png" onerror="alert(1)">'), /行內事件屬性/);
  expectFail(orig.replace(/<title>[^<]*<\/title>/, `<title>${(readFileSync(join(t.dir, 'guides/index.html'), 'utf8').match(/<title>([^<]*)/))[1]}</title>`), /title 重複/);
  expectFail(orig.replace(/assets\/app\.js\?v=[0-9a-f]+/, 'assets/app.js'), /沒有帶版本/);
  writeFileSync(file, orig);
  assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
  // 指定了正式網址，產物卻指向別的網域時要擋
  const wrong = run('scripts/check-dist.mjs', [t.name], { SITE_URL: 'https://example.org' });
  assert.equal(wrong.status, 1);
  assert.match(wrong.out, /不在正式網址 https:\/\/example\.org 底下/);
});

test('資料被竄改時建置自己擋：網址只輸出 https、數字與文字一律跳脫', () => {
  const dir = dataCopy((edit, d) => {
    edit('site/cards.json', (cards) => { cards[0].officialUrl = 'javascript:alert(document.domain)'; cards.find((c) => c.rewards.length).rewards[0].source.url = 'javascript:alert(1)//https://x'; });
    edit('site/accounts.json', (a) => { a[0].tiers[0].durationMonths = '<img src=x onerror=alert(3)>'; a[0].officialUrl = 'http://insecure.example/'; });
    edit('site/payments.json', (p) => { p[0].officialUrl = 'data:text/html,<script>alert(4)</script>'; });
    edit('site/invest.json', (items) => { const it = items.find((i) => (i.facts || []).length); it.facts[0].source.url = 'JaVaScRiPt:alert(5)'; });
    edit('freshness.json', (f) => { for (const k of Object.keys(f.counts)) f.counts[k] = '<img src=x onerror=alert(1)>'; f.generatedAt = '"><script>alert(6)</script>'; });
    rmSync(join(d, 'source-state.json'), { force: true }); // 讓關於頁改用 freshness.json 的數字
  });
  const t = build({ DATA_DIR: dir });
  assert.equal(t.status, 0, t.out);
  for (const f of pagesOf(t.dir)) {
    const html = readFileSync(f, 'utf8');
    assert.ok(!/javascript:/i.test(html), `${f} 含 javascript: 連結`);
    assert.ok(!/<img src=x/.test(html) && !/onerror=alert/.test(html.replace(/&lt;img src=x onerror=alert/g, '')), `${f} 含未跳脫的內容`);
    assert.ok(!/href="(http:|data:)/.test(html), `${f} 含非 https 連結`);
    assert.ok(!html.includes('<script>alert('), f);
  }
  const chk = run('scripts/check-dist.mjs', [t.name]);
  assert.equal(chk.status, 0, chk.out);
  // 同一份資料交給驗證器會被擋下（建置前的第一道）
  const v = run('scripts/validate-site-data.mjs', [], { DATA_DIR: dir });
  assert.equal(v.status, 1);
  assert.match(v.out, /officialUrl/);
  assert.match(v.out, /durationMonths/);
  assert.match(v.out, /data\/freshness\.json: counts\.sources 必須是非負整數/);
  assert.match(v.out, /data\/freshness\.json: generatedAt 必須是 YYYY-MM-DD/);
});

test('通路或卡片的 id 格式不對（會變成網址與屬性）時，建置中止、驗證也擋', () => {
  for (const bad of ['zz" autofocus onfocus="alert(2)', '../../evil', 'UPPER', '']) {
    const dir = dataCopy((edit) => edit('site/channels.json', (ch) => { ch.channels.push({ id: bad, name: '壞通路', category: 'cat-general', aliases: [] }); }));
    const t = build({ DATA_DIR: dir });
    assert.notEqual(t.status, 0, bad);
    assert.match(t.out, /id 格式不合法/);
    assert.ok(!existsSync(t.dir), '中止時不留下產物');
    const v = run('scripts/validate-site-data.mjs', [], { DATA_DIR: dir });
    assert.equal(v.status, 1, bad);
    assert.match(v.out, /通路 id 格式錯誤/);
  }
  const dir = dataCopy((edit) => edit('site/cards.json', (cards) => { cards[0].id = 'x"><script>'; }));
  assert.match(build({ DATA_DIR: dir }).out, /id 格式不合法/);
  // 輸出資料夾只能是專案底下專用的資料夾
  const r = spawnSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...baseEnv, OUT_DIR: '../outside' }, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /OUT_DIR/);
  assert.match(spawnSync(process.execPath, ['build.mjs'], { cwd: root, env: { ...baseEnv, OUT_DIR: 'src' }, encoding: 'utf8' }).stderr, /OUT_DIR/);
});

test('正式網址：SITE_URL 優先，其次是代管平台提供的網域，都沒有才用預設值', () => {
  assert.deepEqual(resolveSiteUrl({}), { url: DEFAULT_SITE_URL, from: 'default', warning: undefined });
  assert.equal(resolveSiteUrl({ SITE_URL: 'https://example.com/' }).url, 'https://example.com');
  assert.equal(resolveSiteUrl({ SITE_URL: 'https://user.github.io/repo', VERCEL_PROJECT_PRODUCTION_URL: 'x.vercel.app' }).url, 'https://user.github.io/repo');
  assert.deepEqual(resolveSiteUrl({ VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'luopan.example.com' }), { url: 'https://luopan.example.com', from: 'VERCEL_PROJECT_PRODUCTION_URL' });
  // Cloudflare Pages 給的是單次部署的網址：去掉前面的雜湊，用專案固定的 pages.dev 網域
  assert.deepEqual(resolveSiteUrl({ CF_PAGES: '1', CF_PAGES_URL: 'https://a1b2c3d4.shengqian-luopan.pages.dev' }), { url: 'https://shengqian-luopan.pages.dev', from: 'CF_PAGES_URL' });
  assert.equal(resolveSiteUrl({ CF_PAGES_URL: 'https://shengqian-luopan.pages.dev/' }).url, 'https://shengqian-luopan.pages.dev');
  // 認不出來的格式不拿來當正式網址，改用預設值並提醒
  const odd = resolveSiteUrl({ CF_PAGES: '1', CF_PAGES_URL: 'https://preview.branch.example.net' });
  assert.equal(odd.url, DEFAULT_SITE_URL);
  assert.match(odd.warning, /沒有設定 SITE_URL/);
  assert.match(resolveSiteUrl({ CI: 'true' }).warning, /SITE_URL/);
  assert.throws(() => resolveSiteUrl({ SITE_URL: 'javascript:alert(1)' }), /https/);
  assert.throws(() => resolveSiteUrl({ SITE_URL: 'http://example.com' }), /https/);
  assert.equal(resolveSiteUrl({ SITE_URL: 'http://localhost:4173' }).url, 'http://localhost:4173');

  const t = build({ VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'luopan.example.com' });
  assert.equal(t.status, 0, t.out);
  const html = read(t.dir, 'channels/pxmart/index.html');
  assert.match(html, /<link rel="canonical" href="https:\/\/luopan\.example\.com\/channels\/pxmart\/">/);
  assert.equal(meta(html, 'og:url'), 'https://luopan.example.com/channels/pxmart/');
  assert.equal(meta(html, 'og:image'), 'https://luopan.example.com/assets/og.png');
  assert.match(read(t.dir, 'robots.txt'), /Sitemap: https:\/\/luopan\.example\.com\/sitemap\.xml/);
  assert.ok(read(t.dir, 'sitemap.xml').includes('<loc>https://luopan.example.com/</loc>'));
  assert.ok(!walk(t.dir).filter((f) => /\.(html|xml|txt)$/.test(f)).some((f) => readFileSync(f, 'utf8').includes('shengqian-luopan.vercel.app')));
});

test('分享預覽圖與結構化資料：og:image、twitter:card、BreadcrumbList', () => {
  const png = readFileSync(join(main.dir, 'assets/og.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  // 圖上的標語和 og:image:alt 是同一句：make-og.mjs 把畫上去的那一句寫進圖檔的文字區塊；改了文案沒有重新產生圖，這裡會失敗
  assert.ok(png.includes(Buffer.from(PROMO_TEXT.home.metaTitle, 'utf8')), '分享圖的標語和文案不同，請重跑 node scripts/make-og.mjs');
  assert.match(readFileSync(join(root, 'scripts/make-og.mjs'), 'utf8'), /<p class="lead">\$\{tagline\}<\/p>/);
  const html = read(main.dir, 'channels/pxmart/index.html');
  assert.equal(meta(html, 'og:image'), `${DEFAULT_SITE_URL}/assets/og.png`);
  assert.equal(meta(html, 'twitter:card'), 'summary_large_image');
  const lds = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  const bc = lds.find((x) => x['@type'] === 'BreadcrumbList');
  assert.deepEqual(bc.itemListElement.map((x) => x.position), bc.itemListElement.map((_, i) => i + 1));
  assert.equal(bc.itemListElement[0].item, `${DEFAULT_SITE_URL}/`);
  assert.equal(bc.itemListElement.at(-1).item, `${DEFAULT_SITE_URL}/channels/pxmart/`);
  assert.equal(bc.itemListElement.at(-1).name, index.get('pxmart').name);
  for (const x of bc.itemListElement) assert.match(x.item, /^https:\/\//);
  // 畫面上的麵包屑與結構化資料是同一份
  const crumbs = text(html.match(/<nav class="crumbs"[^>]*>([\s\S]*?)<\/nav>/)[1]).split('›');
  assert.deepEqual(crumbs, bc.itemListElement.map((x) => x.name));
  // 只有一層的麵包屑（首頁 › 這一頁）才標上手機收起來的記號，兩層以上的照樣看得到；結構化資料兩種都有
  assert.ok(!html.includes('crumbs-one'));
  const cards = read(main.dir, 'cards/index.html');
  assert.ok(cards.includes('<nav class="crumbs crumbs-one"') && cards.includes('"@type":"BreadcrumbList"'));
  const home = read(main.dir, 'index.html');
  assert.equal(JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@type'], 'WebSite');
});

test('站內連結：卡片頁連到通路頁、支付與帳戶的連結帶錨點', () => {
  const card = site.cards.find((c) => c.rewards.some((r) => r.channels.includes('cat-general')));
  const html = read(main.dir, `cards/${card.id}/index.html`);
  assert.match(html, /<p class="muted">適用：<a href="\.\.\/\.\.\/channels\/[a-z0-9-]+\/">/);
  const acct = read(main.dir, 'accounts/index.html');
  for (const a of site.accounts) assert.ok(acct.includes(`<tr id="${a.id}" data-account="${a.id}">`), a.id);
  const dl = read(main.dir, 'deadlines/index.html').split('<main')[1].split('</main>')[0]; // 不含主選單的連結
  for (const m of dl.matchAll(/href="\.\.\/(payments|accounts)\/([^"]*)"/g)) assert.match(m[2], /^#[a-z0-9-]+$/, m[0]);
  const withPay = [...index.values()].find((t) => !site.noPage.includes(t.id) && rank(site.payments, t, { today: site.builtAt }).length);
  if (withPay) assert.match(read(main.dir, `channels/${withPay.id}/index.html`), /<div id="r-pay-list">[\s\S]*?<a href="\.\.\/\.\.\/payments\/#[a-z0-9-]+">/);
});

test('sitemap：lastmod 用各頁資料的查核、生效或到期日，沒有對應資料的頁面不寫；不列入 noindex 的頁面', () => {
  const xml = read(main.dir, 'sitemap.xml');
  const entry = (path) => (xml.match(new RegExp(`<url><loc>${DEFAULT_SITE_URL.replace(/[.]/g, '\\.')}/${path}</loc>(.*?)</url>`)) || [])[1];
  assert.equal(entry('about/'), '');
  assert.equal(entry('guides/'), '');
  assert.equal(entry(''), `<lastmod>${site.builtAt}</lastmod>`);
  const card = site.cards.find((c) => c.rewards.length);
  // 合併時剔除的過期優惠（expired）也算：到期的隔天，頁面內容就變了。它只在合併結果裡，公開的資料檔沒有
  const gone = JSON.parse(readFileSync(join(root, 'data/site/cards.json'), 'utf8')).find((c) => c.id === card.id).expired || [];
  const newest = [...card.rewards, ...gone].flatMap((r) => [r.source?.verifiedAt, r.validFrom, r.validUntil && addDays(r.validUntil, 1)]).filter((d) => d && d <= site.builtAt).sort().pop();
  assert.equal(entry(`cards/${card.id}/`), `<lastmod>${newest}</lastmod>`);
  for (const f of pagesOf(main.dir)) {
    const rel = f.slice(main.dir.length + 1).replace(/index\.html$/, '');
    if (/<meta name="robots" content="noindex">/.test(readFileSync(f, 'utf8'))) assert.ok(!xml.includes(`<loc>${DEFAULT_SITE_URL}/${rel}</loc>`), rel);
  }
  // 「我的羅盤」只是這個瀏覽器的個人紀錄頁：頁面存在、不給搜尋引擎、不列入 sitemap
  assert.match(read(main.dir, 'me/index.html'), /<meta name="robots" content="noindex">/);
  assert.ok(!xml.includes('/me/'));
});

test('靜態資產帶版本：內容變了網址就變，模組之間的 import 也用同一個版本', () => {
  const html = read(main.dir, 'channels/pxmart/index.html');
  const v = html.match(/assets\/app\.js\?v=([0-9a-f]{10})"/)[1];
  assert.ok(html.includes(`<script src="../../assets/theme.js?v=${v}"></script>`));
  assert.ok(html.includes(`href="../../assets/style.css?v=${v}"`));
  assert.ok(read(main.dir, 'assets/app.js').includes(`from './engine.js?v=${v}'`) && read(main.dir, 'assets/app.js').includes(`from './render.js?v=${v}'`));
  assert.ok(read(main.dir, 'assets/render.js').includes(`from './engine.js?v=${v}'`));
  assert.ok(!/from '\.\/[a-z]+\.js'/.test(read(main.dir, 'assets/app.js')));
  // 動態匯入（附近店點、我的羅盤）也帶同一個版本
  assert.ok(read(main.dir, 'assets/app.js').includes(`import('./nearby.js?v=${v}')`) && read(main.dir, 'assets/app.js').includes(`import('./game-ui.js?v=${v}')`));
  assert.ok(!/import\(\s*'\.\/[a-z-]+\.js'\s*\)/.test(read(main.dir, 'assets/app.js')));
  const cache = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).headers.find((h) => h.source === '/assets/(.*)').headers[0].value;
  assert.match(cache, /^public, max-age=\d+$/);
});

test('theme-color：淺色與深色各一個，顏色和樣式表的頁首底色相同', () => {
  const html = read(main.dir, 'index.html');
  const css = read(main.dir, 'assets/style.css');
  const light = css.match(/:root \{[\s\S]*?--surface: (#[0-9a-f]{6});/)[1];
  const dark = css.match(/:root\[data-theme="dark"\] \{[\s\S]*?--surface: (#[0-9a-f]{6});/)[1];
  assert.ok(html.includes(`<meta name="theme-color" media="(prefers-color-scheme: light)" content="${light}">`));
  assert.ok(html.includes(`<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${dark}">`));
  const theme = read(main.dir, 'assets/theme.js');
  assert.ok(theme.includes(`'${dark}'`) && theme.includes(`'${light}'`));
});

test('site-data.json 只帶瀏覽器端用得到的欄位，畫出來的排行與完整資料相同', () => {
  const full = JSON.parse(readFileSync(join(root, 'data/site/cards.json'), 'utf8'));
  const raw = read(main.dir, 'data/site-data.json');
  for (const k of ['"quote"', '"note"', '"sourceKey"']) assert.ok(!raw.includes(k), k);
  assert.ok(site.cards.every((c) => c.rewards.every((r) => !('id' in r) && !('type' in (r.source || {})))));
  assert.ok(raw.length < JSON.stringify(full).length, '比完整資料小');
  const ctx = (target) => ({ today: site.builtAt, amount: 3000, kind: 'card', target, channelName: (id) => index.get(id)?.name || '', ownerHref: (id) => `cards/${id}/` });
  // changedSince 是建置時依來源監看結果加上的。重點那一行的標籤前面帶一個空白（render.js 的 keyLine），要一起拿掉，
  // 否則每日檢查一標出有更新的來源，這項測試就會因為多一個空白而失敗
  const strip = (html) => html.replace(/ ?<span class="conf low">官方頁面[^<]*<\/span>/g, '');
  for (const id of ['pxmart', 'momo', 'japan', 'cat-general', 'insurance-premium'].filter((x) => index.has(x))) {
    const t = index.get(id);
    const a = rank(full, t, { today: site.builtAt, amount: 3000, includeNew: true });
    const b = rank(site.cards, t, { today: site.builtAt, amount: 3000, includeNew: true });
    assert.deepEqual(b.map((e) => [e.owner.id, e.est.value]), a.map((e) => [e.owner.id, e.est.value]), id);
    assert.equal(strip(resultsList(b, ctx(t))), strip(resultsList(a, ctx(t))), id);
  }
});

test('換期日：卡片優惠全數到期時，首頁、通路頁、卡片頁都有說明', () => {
  let n = 0;
  const dir = dataCopy((edit) => edit('site/cards.json', (cards) => {
    cards.forEach((c, i) => { if (i % 2 === 0) { c.rewards = []; c.pendingRefresh = '2026-12-31'; } });
    n = cards.filter((c) => c.pendingRefresh || !c.rewards.some((r) => validity(r, site.builtAt) !== 'expired')).length;
  }));
  const t = build({ DATA_DIR: dir });
  assert.equal(t.status, 0, t.out);
  const total = site.cards.length;
  const note = new RegExp(`<p class="stale" id="pending-note">換期提醒：本站收錄的 ${total} 張卡中，有 ${n} 張的優惠已經到期、新一期權益還在查核，目前的排行不含這些卡`);
  assert.match(read(t.dir, 'index.html'), note);
  const ch = read(t.dir, 'channels/cat-general/index.html');
  assert.match(ch, note);
  assert.ok(ch.indexOf('id="pending-note"') < ch.indexOf('id="r-answer"'), '提醒在答案之前');
  assert.match(read(t.dir, 'cards/index.html'), /本站收錄的優惠已於 2026\/12\/31 到期，新一期權益查核中/);
  assert.match(read(t.dir, `cards/${site.cards[0].id}/index.html`), /新一期權益還在查核。請先以<a href="https:\/\//);
  assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
  // 平常沒有這種卡時，提醒是隱藏的空位（瀏覽器端依當天日期再判斷）
  const none = pendingStats(site.cards, index, site.builtAt);
  if (!none.full && !none.partial) assert.match(read(main.dir, 'index.html'), /<p class="stale" id="pending-note" hidden><\/p>/);
});

test('關於頁：更新機制用「設計為」描述並照實列出日期，來源說法與隱私說明和實際一致', () => {
  const html = read(main.dir, 'about/index.html');
  const body = text(html);
  assert.ok(!/每天自動重建：|每天比對官方頁面：|程式每天讀取每筆資料/.test(body));
  assert.match(body, /本站設計為每天依當天日期重新產生一次/);
  assert.match(body, /程式設計為每天讀取可以自動比對的官方來源/);
  assert.match(body, /排程沒有啟用或執行失敗時不會自動進行/);
  assert.ok(!body.includes('只用官方一手來源'));
  assert.match(body, /改依搜尋引擎顯示的官方頁面摘要整理，並逐筆標示/);
  assert.match(body, /查詢器的消費金額與篩選條件、深色模式設定只存在你自己的瀏覽器（localStorage）/);
  assert.match(body, new RegExp(`只比較本站收錄的 ${site.cards.length} 張卡`));
  // 來源監看的日期與數字來自實際的紀錄檔
  const state = Object.values(JSON.parse(readFileSync(join(root, 'data/source-state.json'), 'utf8')));
  // 「讀取官方來源做比對」只算讀取成功的那一次（okAt；舊紀錄看最後一次嘗試是不是 200），並寫出當天成功的來源數
  const okDay = (s) => s.okAt || (s.status === 200 ? s.checkedAt : null);
  const last = state.map(okDay).filter(Boolean).sort().pop();
  if (last) {
    const on = state.filter((s) => okDay(s) === last);
    assert.ok(body.includes(`最近一次成功讀取官方來源做比對：${last.replace(/-/g, '/')}（當天 ${on.length} 個來源讀取成功，其中 ${on.filter((s) => s.watch === 'hash').length} 個可以自動比對內容`), body.match(/最近一次[^。]*。/)?.[0]);
  }
  assert.ok(!body.includes('最近一次實際讀取'));
  assert.ok(body.includes(`目前 ${state.length} 個來源中的 ${state.filter((s) => s.watch === 'hash').length} 個`));
  // 排程有跑、但每個來源都讀取失敗：不宣稱當天有讀取官方來源做比對
  const failed = dataCopy((edit) => edit('source-state.json', (st) => { for (const v of Object.values(st)) { v.status = 0; v.checkedAt = '2026-12-20'; delete v.okAt; } }));
  const tf = build({ DATA_DIR: failed });
  const bf = text(read(tf.dir, 'about/index.html'));
  assert.match(bf, /目前還沒有成功讀取官方來源做比對的紀錄。最近一次嘗試是 2026\/12\/20，沒有任何來源讀取成功。/);
  assert.ok(!bf.includes('最近一次成功讀取官方來源做比對：'));
  // 之前成功過、最近一次全部失敗：日期用成功的那一次，並說明之後那次沒有成功
  const mixed = dataCopy((edit) => edit('source-state.json', (st) => { Object.values(st).forEach((v, i) => { v.status = 0; v.checkedAt = '2026-12-20'; if (i < 3) v.okAt = '2026-12-18'; else delete v.okAt; }); }));
  const bm = text(read(build({ DATA_DIR: mixed }).dir, 'about/index.html'));
  assert.match(bm, /最近一次成功讀取官方來源做比對：2026\/12\/18（當天 3 個來源讀取成功，其中 \d+ 個可以自動比對內容[^）]*）。之後在 2026\/12\/20 又試過一次，沒有任何來源讀取成功。/);
  assert.equal(run('scripts/validate-site-data.mjs', [], { DATA_DIR: mixed }).status, 0);
  assert.match(readFileSync(join(root, 'scripts/check-sources.mjs'), 'utf8'), /next\.okAt = today/);
  // 沒有任何紀錄時不宣稱有在比對
  const dir = dataCopy((edit, d) => { rmSync(join(d, 'source-state.json'), { force: true }); rmSync(join(d, 'freshness.json'), { force: true }); });
  const t = build({ DATA_DIR: dir });
  assert.match(text(read(t.dir, 'about/index.html')), /目前還沒有成功讀取官方來源做比對的紀錄。/);
  // 攻略頁的手續費說法指向官方費用表
  assert.match(text(read(main.dir, 'guides/index.html')), /實際費率以各卡官方費用表為準/);
});

test('單頁版：單一 index.html、保留代管環境的行內片段、不加 meta 政策、資產不帶查詢字串、下拉選單不重複輸出', () => {
  const t = build({ SPA: '1' });
  assert.equal(t.status, 0, t.out);
  assert.deepEqual(pagesOf(t.dir).map((f) => f.slice(t.dir.length + 1)), ['index.html']);
  const html = read(t.dir, 'index.html');
  const snippet = readFileSync(join(root, 'src/hot-snippet.html'), 'utf8').trim();
  assert.ok(html.includes(snippet), '行內片段原樣保留');
  assert.ok(!html.includes('Content-Security-Policy'));
  assert.ok(html.includes('<script src="./assets/theme.js"></script>') && html.includes('<script type="module" src="./assets/app.js"></script>'));
  assert.ok(!/assets\/[a-z.]+\?v=/.test(html) && !/\?v=/.test(read(t.dir, 'assets/app.js')));
  assert.ok(!/href="(?!#|https:\/\/)[^"]/.test(html.replace(/<link [^>]*>/g, '')), '站內連結只用 #hash');
  const pages = JSON.parse(read(t.dir, 'data/pages/channels.json'));
  const options = pages.filter((p) => p.main.includes('id="f-channel"')).map((p) => p.main.match(/<select id="f-channel">([\s\S]*?)<\/select>/)[1].match(/<option/g).length);
  assert.ok(options.length > 50 && options.every((n) => n === 1), '通路頁各只帶一個選項');
  assert.ok(statSync(join(t.dir, 'data/pages/channels.json')).size < 1024 * 1024, 'channels.json 小於 1 MB');
  assert.ok(!pages.some((p) => /payments#|accounts#/.test(p.main)), '單頁版的連結不接錨點');
  assert.match(text(JSON.parse(read(t.dir, 'data/pages/about.json'))[0].main), /這個單頁版放在第三方的代管環境/);
});

test('自動合併與部署的工作流程：鎖定檢查過的 commit、只合併到 main、寫入權限只給需要的工作', () => {
  const pr = readFileSync(join(root, '.github/workflows/data-pr.yml'), 'utf8');
  assert.match(pr, /\nbranches: \[main\]|\n    branches: \[main\]/);
  assert.match(pr, /\npermissions:\n  contents: read\n/);
  assert.match(pr, /persist-credentials: false/);
  assert.match(pr, /github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(pr, /gh pr merge "\$PR" --squash --delete-branch --match-head-commit "\$HEAD_SHA"/);
  // 檔案清單含改名前的路徑：把 data/ 以外的檔案搬進 data/ 的請求不會被當成只改資料
  assert.match(pr.split(/\n  merge:\n/)[1], /--jq '\.\[\] \| \.filename, \(\.previous_filename \/\/ empty\)'/);
  assert.match(pr, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  const [checkJob, mergeJob] = pr.split(/\n  merge:\n/);
  assert.ok(!/contents: write/.test(checkJob) && /contents: write/.test(mergeJob) && /needs: check/.test(mergeJob));
  assert.ok(!/actions\/checkout/.test(mergeJob), '合併的工作不取出、不執行合併請求裡的程式');
  const pages = readFileSync(join(root, '.github/workflows/pages.yml'), 'utf8');
  const [buildJob, deployJob] = pages.split(/\n  deploy:\n/);
  assert.ok(!/pages: write|id-token: write/.test(buildJob) && /pages: write/.test(deployJob) && /id-token: write/.test(deployJob));
  assert.match(buildJob, /SITE_URL: \$\{\{ steps\.pages\.outputs\.base_url \}\}/);
});

test('來源檢查的 curl：起始網址只准 https，限制轉址協定、次數與回應大小', () => {
  const src = readFileSync(join(root, 'scripts/check-sources.mjs'), 'utf8');
  for (const flag of ["'--proto', '=https'", "'--proto-redir', '=http,https'", "'--max-redirs', '5'", "'--max-filesize', String(MAX_BYTES)"]) assert.ok(src.includes(flag), flag);
  // 這些選項本機的 curl 都認得（不連線，只檢查參數）
  const r = spawnSync('curl', ['-s', '--proto', '=https', '--proto-redir', '=http,https', '--max-redirs', '5', '--max-filesize', '5000000', '--max-time', '1', 'http://127.0.0.1:9/'], { encoding: 'utf8' });
  if (r.error?.code !== 'ENOENT') assert.equal(r.status, 1, '起始網址不是 https 時 curl 以「不支援的協定」結束');
});

test('本機預覽伺服器：只監聽 127.0.0.1，讀不到指定資料夾以外的檔案（含同層、名稱開頭相同的資料夾）', async () => {
  const sibling = `${main.dir}-secret`;
  made.push(sibling);
  mkdirSync(sibling, { recursive: true });
  writeFileSync(join(sibling, 'secret.txt'), 'top-secret');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['scripts/serve.mjs', main.name, String(port)], { cwd: root, env: baseEnv, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise((res, rej) => { child.stdout.once('data', res); child.once('exit', () => rej(new Error('伺服器沒有啟動'))); });
    const get = async (path, host = '127.0.0.1') => { const r = await fetch(`http://${host}:${port}${path}`); return { status: r.status, body: await r.text(), type: r.headers.get('content-type') }; };
    assert.equal((await get('/')).status, 200);
    assert.equal((await get('/assets/og.png')).type, 'image/png');
    const leak = await get(`/..%2f${main.name}-secret/secret.txt`);
    assert.equal(leak.status, 404);
    assert.ok(!leak.body.includes('top-secret'));
    for (const p of ['/..%2f..%2f..%2fetc%2fpasswd', '/..%2fpackage.json', '/%zz']) assert.equal((await get(p)).status, 404, p);
    const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
    if (lan) await assert.rejects(get('/', lan.address), '不該從其他網路介面連得到');
  } finally {
    child.kill();
  }
});

test('sitemap：換期之後，有回饋到期或生效的頁面 lastmod 會前進（不超過建置日）', () => {
  const dir = dataCopy((edit) => edit('site/cards.json', (cards) => {
    const old = { url: 'https://example.com/a', title: '官方頁', type: 'official', method: 'page', verifiedAt: '2026-12-01', confidence: 'high', quote: '原文' };
    const mk = (id, o) => ({ id, title: id, channels: ['cat-general'], rate: 1, baseRate: null, cap: { type: 'none' }, minSpend: null, requirements: [], needRegistration: false, audience: 'all', validFrom: null, validUntil: null, source: old, ...o });
    // 第一張：一筆 12/31 到期、一筆 1/3 生效；第二張：過期的那筆已在合併時剔除，只留下 expired 紀錄
    cards[0].rewards = [mk('t-old', { validUntil: '2026-12-31' }), mk('t-next', { validFrom: '2027-01-03', validUntil: '2027-06-30' })];
    cards[1].rewards = [mk('t-keep', {})];
    cards[1].expired = [{ validUntil: '2026-12-31', channels: ['pxmart'] }];
    delete cards[0].pendingRefresh; delete cards[1].pendingRefresh;
  }));
  const lastmod = (t, path) => (read(t.dir, 'sitemap.xml').match(new RegExp(`/${path}</loc><lastmod>([^<]+)</lastmod>`)) || [])[1];
  const [a, b] = [site.cards[0].id, site.cards[1].id];
  const before = build({ DATA_DIR: dir, BUILD_DATE: '2026-12-30' });
  assert.equal(before.status, 0, before.out);
  assert.equal(lastmod(before, `cards/${a}/`), '2026-12-01');
  assert.equal(lastmod(before, `cards/${b}/`), '2026-12-01');
  const day1 = build({ DATA_DIR: dir, BUILD_DATE: '2027-01-02' });
  assert.equal(day1.status, 0, day1.out);
  assert.equal(lastmod(day1, `cards/${a}/`), '2027-01-01', '到期的隔天');
  assert.equal(lastmod(day1, `cards/${b}/`), '2027-01-01', '合併時剔除的過期紀錄也算');
  const pxBefore = lastmod(before, 'channels/pxmart/');
  assert.ok(lastmod(day1, 'channels/pxmart/') >= '2027-01-01' && lastmod(day1, 'channels/pxmart/') <= '2027-01-02' && pxBefore <= '2026-12-30', `${pxBefore} → ${lastmod(day1, 'channels/pxmart/')}`);
  const day5 = build({ DATA_DIR: dir, BUILD_DATE: '2027-01-05' });
  assert.equal(lastmod(day5, `cards/${a}/`), '2027-01-03', '新一期生效日');
  // 只有卡片頁與受影響的頁面前進：攻略、關於仍然不寫
  assert.ok(!/guides\/<\/loc><lastmod>/.test(read(day5.dir, 'sitemap.xml')));
});

test('信用卡列表：「收錄的回饋中最高」不拿待確認的資料當代表；整張卡只有待確認的資料時標出來', () => {
  const pick = site.cards.filter((c) => c.rewards.filter((r) => validity(r, site.builtAt) !== 'expired' && validity(r, site.builtAt) !== 'upcoming' && r.audience !== 'new').length >= 2).slice(0, 2);
  assert.equal(pick.length, 2);
  const dir = dataCopy((edit) => edit('site/cards.json', (cards) => {
    const liveOf = (c) => c.rewards.filter((r) => validity(r, site.builtAt) !== 'expired' && validity(r, site.builtAt) !== 'upcoming' && r.audience !== 'new');
    // 第一張：回饋率最高的那筆是待確認，其餘不是；第二張：全部都是待確認
    const [x, y] = pick.map((p) => cards.find((c) => c.id === p.id));
    liveOf(x).forEach((r, i) => { r.rate = i === 0 ? 88 : 2 + i * 0.01; r.source.confidence = i === 0 ? 'low' : 'medium'; });
    liveOf(y).forEach((r, i) => { r.rate = i === 0 ? 77 : 3; r.source.confidence = 'low'; });
  }));
  const t = build({ DATA_DIR: dir });
  assert.equal(t.status, 0, t.out);
  const html = read(t.dir, 'cards/index.html');
  const item = (id) => html.match(new RegExp(`<li class="card"[^>]*>\\s*<h3><a href="[^"]*cards/${id}/"[\\s\\S]*?</li>`))[0];
  const [x, y] = pick.map((p) => item(p.id));
  assert.ok(!x.includes('88%') && !x.includes('待確認'), text(x).replace(/\s+/g, ' '));
  assert.match(y, /收錄的回饋中最高 <b>77%<\/b>[\s\S]*?<span class="conf low">待確認<\/span>/);
  // 現行資料：代表數字是待確認的資料時一定帶標記
  const lowBest = [...read(main.dir, 'cards/index.html').matchAll(/<span class="card-best" data-reward>([\s\S]*?)<\/span>　·/g)].map((m) => m[1]);
  for (const c of site.cards) {
    const live = c.rewards.filter((r) => ['active', 'ending'].includes(validity(r, site.builtAt)) && r.audience !== 'new').sort((p, q) => q.rate - p.rate);
    if (!live.length || live.every((r) => r.source?.confidence === 'low')) continue;
    const best = live.find((r) => r.source?.confidence !== 'low');
    assert.ok(lowBest.some((b) => b.includes(`（${esc(best.title)}）`) && !b.includes('待確認')), `${c.id}：${best.title}`);
  }
});

test('原始碼與回報錯誤的連結：沒有明確設定 REPO_URL 就不輸出，設定了才有，而且只接受 https', () => {
  for (const f of ['index.html', 'about/index.html', 'channels/pxmart/index.html']) {
    const html = read(main.dir, f);
    assert.ok(!/github\.com/.test(html) && !html.includes('回報錯誤') && !html.includes('GitHub'), f);
  }
  assert.ok(!read(main.dir, 'about/index.html').includes('id="source"'));
  assert.match(text(read(main.dir, 'about/index.html')), /不保證資料即時、完整、無誤。本站內容與官方公告不同時，請以官方公告為準。/);
  const t = build({ REPO_URL: 'https://github.com/example/luopan/' });
  assert.equal(t.status, 0, t.out);
  assert.match(read(t.dir, 'index.html'), /<a href="https:\/\/github\.com\/example\/luopan\/issues" target="_blank" rel="noopener">回報錯誤 ↗<\/a>/);
  const about = read(t.dir, 'about/index.html');
  assert.match(about, /<h2 id="source">原始碼與資料<\/h2>\s*<p>網站程式與資料檔公開在 <a href="https:\/\/github\.com\/example\/luopan" /);
  assert.match(about, /發現錯誤請到 <a href="https:\/\/github\.com\/example\/luopan\/issues"/);
  assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
  for (const bad of ['http://github.com/example/luopan', 'javascript:alert(1)']) {
    const b = build({ REPO_URL: bad });
    assert.notEqual(b.status, 0);
    assert.match(b.out, /REPO_URL 必須是 https 網址/);
  }
  // 代管平台上沒設定時印出提醒
  assert.match(build({ VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'luopan.example.com' }).out, /沒有設定 REPO_URL/);
});

test('check-dist 用和建置相同的規則決定正式網址：代管平台的網域和產物不同時失敗', () => {
  // 產物用預設網域建置，檢查時的環境卻指向別的正式網域
  const wrong = run('scripts/check-dist.mjs', [main.name], { VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'real-site.example' });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.out, /不在正式網址 https:\/\/real-site\.example 底下/);
  assert.notEqual(run('scripts/check-dist.mjs', [main.name], { CF_PAGES: '1', CF_PAGES_URL: 'https://a1b2c3d4.other.pages.dev' }).status, 0);
  assert.notEqual(run('scripts/check-dist.mjs', [main.name], { SITE_URL: 'https://other.example' }).status, 0);
  // 同一組變數建置再檢查：通過
  const env = { VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'luopan.example.com' };
  const t = build(env);
  assert.equal(run('scripts/check-dist.mjs', [t.name], env).status, 0);
  assert.notEqual(run('scripts/check-dist.mjs', [t.name], { VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'other.example' }).status, 0);
  // 讀不到代管平台的網域（本機、一般 CI）：只檢查產物彼此一致
  assert.equal(run('scripts/check-dist.mjs', [t.name]).status, 0);
});

test('通路總覽的篩選字串：沒有「整個類別」磁磚的類別，類別名稱併進底下各通路', () => {
  const html = read(main.dir, 'channels/index.html');
  const items = [...html.matchAll(/data-filter-item="([^"]*)"/g)].map((m) => m[1]);
  let checked = 0;
  for (const cat of site.channels.categories) {
    const name = cat.name.toLowerCase();
    assert.ok(items.some((x) => x.includes(name)), `篩選「${cat.name}」找得到項目`);
    if (!site.emptyCats.includes(cat.id)) continue;
    for (const c of site.channels.channels.filter((k) => k.category === cat.id)) { assert.ok(items.some((x) => x.startsWith(c.name.toLowerCase()) && x.endsWith(name)), `${c.name} 帶類別名稱 ${cat.name}`); checked++; }
  }
  assert.ok(checked > 0 || site.emptyCats.length === 0);
});

test('頁面過了換期日還沒重建時要用的標記：卡片頁與通路頁的「已公告、尚未生效」由瀏覽器端重排或收起', () => {
  const soonCard = site.cards.find((c) => c.rewards.some((r) => validity(r, site.builtAt) === 'upcoming') && c.rewards.some((r) => ['active', 'ending'].includes(validity(r, site.builtAt))));
  const anyCard = site.cards.find((c) => c.rewards.length);
  const html = read(main.dir, `cards/${(soonCard || anyCard).id}/index.html`);
  assert.match(html, /<section data-live-group="count"><h2>現行回饋（<span data-live-count>\d+<\/span> 筆）<\/h2>/);
  assert.match(html, /<p class="stale" data-live-moved hidden>/);
  assert.match(html, /<ul class="rewards" id="live-rewards">/);
  if (soonCard) {
    const sec = html.match(/<section data-live-group="upcoming" data-live-move="live-rewards" data-live-hide-empty>[\s\S]*?<\/section>/);
    assert.ok(sec, '尚未生效的區塊有標記');
    const n = soonCard.rewards.filter((r) => validity(r, site.builtAt) === 'upcoming').length;
    assert.ok(sec[0].includes(`已公告、尚未生效（<span data-live-count>${n}</span> 筆）`));
    assert.equal((sec[0].match(/<li class="reward" data-reward data-live-row data-order="\d+">/g) || []).length, n);
  }
  // 只有尚未生效的回饋的卡：現行區塊仍然輸出（0 筆），生效後瀏覽器端才有地方放
  const dir = dataCopy((edit) => edit('site/cards.json', (cards) => { const c = cards.find((x) => x.id === anyCard.id); c.rewards = c.rewards.slice(0, 1).map((r) => ({ ...r, validFrom: addDays(site.builtAt, 5), validUntil: addDays(site.builtAt, 90) })); }));
  const only = read(build({ DATA_DIR: dir }).dir, `cards/${anyCard.id}/index.html`);
  assert.match(only, /現行回饋（<span data-live-count>0<\/span> 筆）/);
  assert.match(only, /<p class="muted" data-live-empty>目前沒有生效中的回饋。<\/p>\s*<ul class="rewards" id="live-rewards"><\/ul>/);
  assert.match(only, /data-live-move="live-rewards"/);
  // 通路頁的清單：生效後收起（排行本身會依當天日期重算）
  const chan = pagesOf(main.dir).map((f) => readFileSync(f, 'utf8')).find((h) => h.includes('<h2>已公告、尚未生效</h2>'));
  if (chan) assert.match(chan, /<section data-live-group="upcoming" data-live-hide-empty><h2>已公告、尚未生效<\/h2><ul class="plain"><li data-live-row>/);
});

test('沒有 JavaScript 或模組沒載入成功時的說明：一般版指向通路頁，單頁版不把人引到走不通的連結', () => {
  const home = read(main.dir, 'index.html');
  assert.ok(!home.includes('<noscript>'));
  assert.match(home, /<p class="hint no-js-only">查詢器需要 JavaScript 才能使用，目前沒有啟用，或程式沒有載入成功。請從下方的「常用通路」或「看全部通路」進入/);
  assert.match(readFileSync(join(root, 'src/assets/style.css'), 'utf8'), /\.js \.no-js-only \{ display: none; \}/);
  // theme.js 在 DOMContentLoaded 時看不到 app.js 留下的記號就收回 js 類別；app.js 一開始就留記號
  assert.match(readFileSync(join(root, 'src/assets/theme.js'), 'utf8'), /DOMContentLoaded[\s\S]*?if \(!root\.dataset\.app\) root\.classList\.remove\('js'\)/);
  assert.match(readFileSync(join(root, 'src/assets/app.js'), 'utf8'), /\ndocument\.documentElement\.dataset\.app = '1';\n/);
  const spa = build({ SPA: '1' });
  const spaHome = read(spa.dir, 'index.html');
  assert.match(spaHome, /<p class="hint no-js-only">這個單頁版需要 JavaScript 才能查詢與換頁/);
  assert.ok(!spaHome.includes('請從下方的「常用通路」'));
});

// ---------- 換期日：信用卡列表頁與卡片頁 ----------
/** 模擬合併：把 day 當天已過期的回饋移到 expired（和 merge-research.mjs 的輸出一樣）。 */
const mergedOn = (cards, day) => cards.forEach((c) => {
  const gone = c.rewards.filter((r) => validity(r, day) === 'expired');
  if (!gone.length) return;
  c.rewards = c.rewards.filter((r) => !gone.includes(r));
  c.expired = [...(c.expired || []), ...gone.map((r) => ({ validUntil: r.validUntil, channels: r.channels, title: r.title, rate: r.rate, audience: r.audience, ...(r.source?.confidence === 'low' ? { source: { confidence: 'low' } } : {}) }))];
  if (!c.rewards.length) c.pendingRefresh = gone.map((r) => r.validUntil).sort().pop();
});
/** 瀏覽器在 day 這一天看到的內容：隨日期改變的片段只留對應的那一段（和 app.js 的 refreshDays 同一條規則）。不給 day 時是沒有 JavaScript 的樣子。 */
const seenOn = (html, day) => html.replace(/<(p|span|div)([^>]*\bdata-day-(?:from|until)[^>]*)>([\s\S]*?)<\/\1>/g, (all, tag, attrs, inner) => {
  const at = (k) => (attrs.match(new RegExp(`data-day-${k}="([^"]+)"`)) || [])[1];
  const off = day ? (at('from') && day < at('from')) || (at('until') && day > at('until')) : / hidden$/.test(attrs);
  return off ? '' : `<${tag}${attrs.replace(/ data-day-(from|until)="[^"]+"| hidden/g, '')}>${inner}</${tag}>`;
});
const plain = (html) => text(html.replace(/<span class="badge[\s\S]*?<\/span>/g, '')).replace(/\s+/g, ' ').trim();
const listItem = (html, id) => html.match(new RegExp(`<li class="card"[^>]*>\\s*<h3><a href="[^"]*cards/${id}/"[\\s\\S]*?</li>`))[0];
/** 卡片頁上隨日期改變的說法：到期提醒、摘要、部分到期的清單。 */
const cardSays = (html) => ({
  notice: plain((html.match(/<p class="stale" role="status">[\s\S]*?<\/p>/) || [''])[0]),
  lead: plain(html.match(/<p class="lead">[\s\S]*?<\/p>/)[0]),
  lapsed: plain((html.match(/<div class="stale">[\s\S]*?<\/div>/) || [''])[0]),
});
const fixReward = (id, o) => ({ id, title: id, channels: ['cat-general'], rate: 1, baseRate: null, cap: { type: 'none' }, minSpend: null, requirements: [], needRegistration: false, audience: 'all', validFrom: null, validUntil: '2026-12-31', source: { url: 'https://example.com/a', title: '官方頁', type: 'official', method: 'page', verifiedAt: '2026-12-01', confidence: 'high', quote: '原文' }, ...o });
const NEXT = { validFrom: '2027-01-01', validUntil: '2027-06-30' };
/** 前四張卡換成固定情況：全數到期、部分到期、有新一期、沒有新一期但還有別的回饋。 */
const rollCards = (cards) => {
  const low = { ...fixReward('x').source, confidence: 'low' };
  const sets = [
    [fixReward('r-all-1', { title: '一般消費 2.8%', rate: 2.8 }), fixReward('r-all-2', { title: '海外 1%', channels: ['cat-overseas'], validUntil: '2026-11-30' })],
    [fixReward('r-part-1', { title: '一般消費 1%' }), fixReward('r-part-2', { title: '日幣消費 2.5%', rate: 2.5, channels: ['japan'] }), fixReward('r-part-3', { title: '日本行動支付 5%', rate: 5, channels: ['japan'], audience: 'condition', source: low, ...NEXT })],
    [fixReward('r-next-1', { title: '一般消費 0.5%', rate: 0.5 }), fixReward('r-next-2', { title: '新一期 3%', rate: 3, ...NEXT }), fixReward('r-next-3', { title: '新戶 9%', rate: 9, audience: 'new', ...NEXT }), fixReward('r-next-4', { title: '待確認 8%', rate: 8, source: low, ...NEXT })],
    [fixReward('r-keep-1', { title: '高鐵 6%', rate: 6, channels: ['thsr'] }), fixReward('r-keep-2', { title: '一般消費 1.5%', rate: 1.5, validUntil: null })],
  ];
  sets.forEach((rewards, i) => { cards[i].rewards = rewards; delete cards[i].pendingRefresh; delete cards[i].expired; });
};
const rollBuild = (day, merge) => build({ BUILD_DATE: day, DATA_DIR: dataCopy((edit) => edit('site/cards.json', (cards) => { rollCards(cards); if (merge) mergedOn(cards, day); })) });
let rolled = null;
const rolledPair = () => (rolled ??= { old: rollBuild('2026-12-25', false), fresh: rollBuild('2027-01-01', true) });

test('換期日重建：全數到期的卡，說明、摘要與列表都不把舊回饋率寫成現行，到期提醒在標題之後、摘要之前', () => {
  const { fresh } = rolledPair();
  assert.equal(fresh.status, 0, fresh.out);
  const c = site.cards[0];
  const html = read(fresh.dir, `cards/${c.id}/index.html`);
  for (const k of ['description', 'og:description']) {
    assert.match(meta(html, k), /本站收錄的優惠已於 2026\/12\/31 到期，新一期權益查核中/, k);
    assert.ok(!/現行回饋率|\d%/.test(meta(html, k)), meta(html, k));
  }
  const [h1, notice, lead] = ['<h1>', '<p class="stale" role="status">本站收錄的這張卡優惠已於 2026/12/31 到期', '<p class="lead"><span>2026/12/31 以前的內容：</span>'].map((x) => html.indexOf(x));
  assert.ok(h1 > 0 && h1 < notice && notice < lead, `${h1} ${notice} ${lead}`);
  assert.ok(!html.includes('id="live-rewards"'));
  const item = plain(seenOn(listItem(read(fresh.dir, 'cards/index.html'), c.id)));
  assert.match(item, /2026\/12\/31 以前的內容：.*本站收錄的優惠已於 2026\/12\/31 到期，新一期權益查核中/);
  assert.ok(!item.includes('收錄的回饋中最高'));
});

test('換期日重建：部分回饋到期又沒有接續的卡，現行回饋區逐筆列出，說明不寫成現行回饋率；有接續的不列', () => {
  const { fresh } = rolledPair();
  const page = (i) => read(fresh.dir, `cards/${site.cards[i].id}/index.html`);
  const part = seenOn(page(1));
  assert.equal(cardSays(part).lapsed, '日幣消費 2.5% 已於 2026/12/31 到期，新一期查核中一般消費 1% 已於 2026/12/31 到期，新一期查核中');
  assert.ok(part.indexOf('現行回饋（') < part.indexOf('<div class="stale">') && part.indexOf('<div class="stale">') < part.indexOf('id="live-rewards"'));
  assert.match(cardSays(part).lead, /（部分回饋已到期，請以下方「現行回饋」為準）$/);
  assert.ok(!meta(part, 'description').includes('現行回饋率') && !meta(part, 'description').includes(esc(site.cards[1].name + '的現行')));
  assert.match(meta(part, 'description'), /日幣消費 2\.5%、一般消費 1% 已到期，新一期查核中；其餘 1 筆/);
  assert.match(plain(seenOn(listItem(read(fresh.dir, 'cards/index.html'), site.cards[1].id))), /1 筆回饋規則 · 部分回饋已到期，新一期查核中/);
  // 已收錄新一期的卡不算；沒有到期紀錄的說明維持原本的寫法
  const next = seenOn(page(2));
  assert.deepEqual([cardSays(next).lapsed, cardSays(next).notice], ['', '']);
  assert.match(meta(next, 'description'), /的現行回饋率、上限、條件與到期日整理：/);
  assert.equal(cardSays(seenOn(page(3))).lapsed, '高鐵 6% 已於 2026/12/31 到期，新一期查核中');
});

test('換期日重建：只剩有門檻的一般消費、或新一期的類別排除了這個通路時，仍列為已到期未接續', () => {
  const r = build({ BUILD_DATE: '2027-01-01', DATA_DIR: dataCopy((edit) => edit('site/cards.json', (cards) => {
    cards[0].rewards = [fixReward('g-1', { title: '基本 1%' }), fixReward('g-2', { title: '達成任務 3%', rate: 3, audience: 'condition', ...NEXT }),
      fixReward('g-3', { title: '全聯 2%', rate: 2, channels: ['pxmart'] }), fixReward('g-4', { title: '家樂福 2%', rate: 2, channels: ['carrefour'] }),
      fixReward('g-5', { title: '超市量販 2%', rate: 2, channels: [index.get('pxmart').category], excludeChannels: ['pxmart'], ...NEXT })];
    delete cards[0].pendingRefresh; delete cards[0].expired; mergedOn(cards, '2027-01-01');
  })) });
  assert.equal(r.status, 0, r.out);
  assert.equal(cardSays(seenOn(read(r.dir, `cards/${site.cards[0].id}/index.html`))).lapsed, '全聯 2% 已於 2026/12/31 到期，新一期查核中基本 1% 已於 2026/12/31 到期，新一期查核中');
});

test('舊頁面配新日期：列表頁的最高回饋與筆數依當天重選，沒有 JavaScript 時以建置日為準', () => {
  const { old } = rolledPair();
  assert.equal(old.status, 0, old.out);
  const html = read(old.dir, 'cards/index.html');
  const at = (i, day) => plain(seenOn(listItem(html, site.cards[i].id), day));
  assert.match(at(0), /收錄的回饋中最高 2\.8%（一般消費 2\.8%）/);
  assert.equal(at(0), at(0, '2026-12-31'), '到期日當天仍然有效');
  assert.match(at(0, '2027-01-01'), /新一期權益查核中/);
  assert.ok(!at(0, '2027-01-01').includes('收錄的回饋中最高'));
  // 不拿新戶與待確認的當代表；筆數不含已到期的
  assert.match(at(2), /最高 0\.5%（一般消費 0\.5%）.*4 筆回饋規則/);
  assert.match(at(2, '2027-01-02'), /最高 3%（新一期 3%）.*3 筆回饋規則/);
  assert.match(at(2, '2027-07-01'), /本站收錄的優惠已於 2027\/06\/30 到期/);
  assert.match(at(3, '2027-01-02'), /最高 1\.5%（一般消費 1\.5%）.*1 筆回饋規則.*部分回饋已到期，新一期查核中/);
});

test('舊頁面配新日期：信用卡列表頁與卡片頁和同一天重建的版本說同樣的話（固定情況與現行資料）', () => {
  const next = site.cards.flatMap((c) => c.rewards.map((r) => r.validUntil)).filter((d) => d && d >= site.builtAt).sort().map((d) => addDays(d, 1))[0];
  const pairs = [{ ...rolledPair(), day: '2027-01-01' }];
  if (next) pairs.push({ old: main, day: next, fresh: build({ BUILD_DATE: next, DATA_DIR: dataCopy((edit) => edit('site/cards.json', (cards) => mergedOn(cards, next))) }) });
  for (const { old, fresh, day } of pairs) {
    assert.equal(fresh.status, 0, fresh.out);
    const [a, b] = [old, fresh].map((t) => read(t.dir, 'cards/index.html'));
    for (const { id } of site.cards) {
      assert.equal(plain(seenOn(listItem(a, id), day)), plain(seenOn(listItem(b, id))), `列表 ${id} ${day}`);
      const [x, y] = [old, fresh].map((t) => read(t.dir, `cards/${id}/index.html`));
      assert.deepEqual(cardSays(seenOn(x, day)), cardSays(seenOn(y)), `卡片頁 ${id} ${day}`);
    }
  }
});

test('舊頁面配新日期（app.js）：依日期切換片段；卡片頁沒有新一期可移入時，過期的回饋也排到後面並說明', () => {
  const js = readFileSync(join(root, 'src/assets/app.js'), 'utf8');
  const fn = (name) => js.match(new RegExp(`\\nfunction ${name}\\([\\s\\S]*?\\n}\\n`))[0];
  // 依日期重算的三步收在 refreshToday()，開頁（initPage）與換日（rollDay）都走它，順序不能換
  assert.match(js, /function refreshToday\(\) \{\n  refreshDays\(\);\n  refreshValidity\(\);\n  refreshGroups\(\);\n  staleNotice\(\);\n\}/);
  assert.match(fn('initPage'), /\n  dayTasks = \[\];\n  refreshToday\(\);\n/);
  const days = (TODAY) => {
    const els = [{ dayUntil: '2026-12-31' }, { dayFrom: '2027-01-01', dayUntil: '2027-06-30' }, { dayFrom: '2027-07-01' }].map((dataset, i) => ({ dataset, hidden: i > 0 }));
    new Function('$$', 'TODAY', 'document', `${fn('refreshDays')}refreshDays();`)(() => els, TODAY, {});
    return els.map((e) => !e.hidden);
  };
  assert.deepEqual(days('2026-12-31'), [true, false, false]);
  assert.deepEqual(days('2027-01-01'), [false, true, false]);
  assert.deepEqual(days('2027-07-01'), [false, false, true]);
  // 只有現行區塊的卡片頁：假的節點只回答 refreshGroups 會問的選擇器
  const groups = (states, rates = [], orders = [], sel = '#live-rewards') => {
    const list = { children: states.map((s, i) => ({ id: `${s}${i}`, textContent: `${rates[i] ?? 1}%`, className: `badge ${s}`, dataset: orders.length ? { order: String(orders[i]) } : {} })), append(row) { this.children = [...this.children.filter((r) => r !== row), row]; } };
    const [some, gone, count, moved] = [{ hidden: true }, { hidden: true }, {}, { hidden: true }];
    const g = { dataset: { liveGroup: 'count' } };
    const map = { [sel]: [list], '[data-live-group]': [g], '[data-live-some]': [some], '[data-live-gone]': [gone], '[data-live-count]': [count], '[data-live-moved]': [moved] };
    new Function('$', '$$', 'document', `${fn('refreshGroups')}refreshGroups();`)((s, row) => row, (s) => (s === '[data-reward]' ? list.children : map[s] || []), {});
    return { order: list.children.map((r) => r.id), some: !some.hidden, gone: !gone.hidden, count: count.textContent };
  };
  assert.deepEqual(groups(['expired', 'active', 'expired', 'ending']), { order: ['active1', 'ending3', 'expired0', 'expired2'], some: true, gone: false, count: 2 });
  // 移入的新一期接在後面，要照回饋率重排，順序才和重建的版本一樣
  assert.deepEqual(groups(['active', 'expired', 'active', 'active'], [0.3, 6, 10, 3]).order, ['active2', 'active3', 'active0', 'expired1']);
  // 同回饋率時照資料裡的順序（data-order），不是照移入的先後
  assert.deepEqual(groups(['active', 'expired', 'active', 'active'], [7, 7, 7, 9], [10, 1, 2, 11]).order, ['active3', 'active2', 'active0', 'expired1']);
  const tie = [fixReward('t-next', { title: '新一期 7%', rate: 7, ...NEXT }), fixReward('t-now', { title: '新戶 7%', rate: 7, audience: 'new', validUntil: '2027-03-31' })];
  const tied = (day) => read(build({ BUILD_DATE: day, DATA_DIR: dataCopy((edit) => edit('site/cards.json', (cards) => { cards[0].rewards = tie; delete cards[0].pendingRefresh; delete cards[0].expired; })) }).dir, `cards/${site.cards[0].id}/index.html`);
  const orders = (html) => [...html.matchAll(/<li class="reward" data-reward(?: data-live-row)? data-order="(\d+)">[\s\S]*?<h3>(.*?7%)/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual(orders(tied('2026-12-25')), [['新戶 7%', '1'], ['新一期 7%', '0']]);
  assert.deepEqual(orders(tied('2027-01-01')), [['新一期 7%', '0'], ['新戶 7%', '1']]);
  assert.deepEqual(groups(['expired', 'expired']), { order: ['expired0', 'expired1'], some: false, gone: true, count: 0 });
  // 支付頁：一樣把過期的排到後面，但不看回饋率，照資料裡的順序
  assert.deepEqual(groups(['expired', 'active', 'ending'], [2, 1, 3], [0, 1, 2], '[data-live-order]'), { order: ['active1', 'ending2', 'expired0'], some: true, gone: false, count: 2 });
  assert.deepEqual(groups(['active', 'ending']), { order: ['active0', 'ending1'], some: false, gone: false, count: 2 });
  assert.match(read(rolledPair().old.dir, `cards/${site.cards[3].id}/index.html`), /<p class="stale" data-live-some hidden>/);
});

test('數位帳戶與支付：換期後重建的頁面，和舊頁面配新日期算出來的內容相同', () => {
  const old = { url: 'https://example.com/a', title: '官方頁', type: 'official', method: 'page', verifiedAt: '2026-12-01', confidence: 'high', quote: '原文' };
  const tier = (o) => ({ rate: 0.8, from: 0, upTo: null, audience: 'all', condition: null, durationMonths: null, validFrom: null, validUntil: null, source: old, ...o });
  const acct = (id, tiers, o = {}) => ({ id, bank: '測試銀行', name: id, summary: '測試', officialUrl: 'https://example.com/', tiers, notes: [], ...o });
  const dated = { text: '每月跨行轉帳 5 次', validUntil: '2026-12-31' };
  const accounts = [
    acct('t-ended', [tier({ rate: 5, audience: 'new', upTo: 50000, validUntil: '2026-12-31' }), tier({})], { perks: { freeTransfers: dated, freeWithdrawals: '跨行提款 3 次', other: [{ text: '其他權益', validUntil: '2027-06-30' }] }, notes: ['一般說明', { text: '試算說明', validUntil: '2026-12-31' }] }),
    acct('t-next', [tier({ rate: 2, upTo: 50000, validUntil: '2026-12-31' }), tier({ rate: 1.5, upTo: 80000, validFrom: '2027-01-01', validUntil: '2027-12-31' })]),
    acct('t-low', [tier({ rate: 3, audience: 'condition', source: { ...old, confidence: 'low' } }), tier({})]),
    acct('t-group', [tier({ rate: 3.5, audience: 'new', group: '新戶', upTo: 30000 }), tier({ rate: 1.8, audience: 'condition', group: '舊戶' }), tier({})]),
    acct('t-group-end', [tier({ rate: 9, audience: 'new', group: '新戶', upTo: 90000, validUntil: '2026-12-31' }), tier({ rate: 1.7, audience: 'condition', group: '舊戶' }), tier({})]),
    acct('t-only-low', [tier({ rate: 9, source: { ...old, confidence: 'low' } })]),
  ];
  const day = '2027-01-01';
  const make = (merged) => dataCopy((edit) => {
    // 重建前會先合併：過期級距剔除，只留下到期日
    edit('site/accounts.json', () => accounts.map((a) => {
      const gone = merged ? a.tiers.filter((t) => t.validUntil && t.validUntil < day).map((t) => ({ validUntil: t.validUntil })) : [];
      return { ...a, tiers: a.tiers.filter((t) => !gone.length || !t.validUntil || t.validUntil >= day), ...(gone.length ? { expired: gone } : {}) };
    }));
    edit('site/payments.json', (list) => { list[0].notes = ['一般說明', dated]; });
  });
  const before = build({ DATA_DIR: make(false), BUILD_DATE: '2026-12-25' });
  const after = build({ DATA_DIR: make(true), BUILD_DATE: day });
  assert.equal(before.status, 0, before.out);
  assert.equal(after.status, 0, after.out);
  const [h0, h1] = [before, after].map((t) => read(t.dir, 'accounts/index.html'));
  const cell = (html, id, k) => html.split(`<tr id="${id}"`)[1].match(new RegExp(`data-cell="${k}">([\\s\\S]*?)</td>`))[1];
  assert.match(cell(h1, 't-ended', 'rate'), /^0\.8%[\s\S]*優利已於 2026\/12\/31 到期，本站尚未收錄新一期/);
  assert.ok(!h0.includes('優利已於'), '到期前不寫');
  assert.ok(!cell(h1, 't-next', 'rate').includes('優利已於'), '已收錄下一期');
  assert.match(cell(h0, 't-low', 'rate'), /^0\.8%[\s\S]*另有 3%（不限金額）待確認，未計入估算與排序/);
  assert.match(cell(h1, 't-only-low', 'rate'), /^9%[\s\S]*・<span>待確認<\/span>/);
  assert.match(cell(h1, 't-group', 'rate'), /^1\.8%[\s\S]*以「舊戶」的級距試算/);
  assert.match(cell(h1, 't-group', 'interest'), /^NT\$1,800</);
  assert.ok(!cell(h1, 't-group-end', 'rate').includes('的級距試算'), '另一組已到期，不用選');
  const order = (html) => [...html.matchAll(/<tr id="[^"]+" data-account="([^"]+)"/g)].map((x) => x[1]);
  assert.equal(order(h0).at(-1), 't-only-low', '只有待確認資料的排最後');
  assert.match(cell(h0, 't-next', 'interest'), /超過 NT\$50,000 的部分，全年或部分期間的利率未收錄，未計入/);
  assert.match(cell(h1, 't-next', 'interest'), /超過 NT\$80,000 的部分利率未收錄，未計入/);
  assert.match(h1, /存款超過已收錄級距的額度時/);
  // 級距筆數：重建後不含已到期的；舊頁面由前端依 data-live-count 重算（實機驗收另外檢查）
  for (const [h, n] of [[h0, 2], [h1, 1]]) assert.ok(h.split('<tr id="t-ended"')[1].split('</tr>')[0].includes(`<details class="more tiers-wrap" data-live-group="count"><summary>看 <span data-live-count>${n}</span> 個利率級距`), String(n));
  // 前端用的資料檔：舊的與重建後的，在同一天都要算出重建頁面上的內容
  for (const t of [before, after]) {
    const list = JSON.parse(read(t.dir, 'data/site-data.json')).accounts;
    const views = list.map((a) => ({ id: a.id, v: accountView(a, 100000, day) }));
    for (const { id, v } of views) {
      assert.equal(rateCell(v.tier, v.ended, v), cell(h1, id, 'rate'), id);
      assert.equal(interestCell(v), cell(h1, id, 'interest'), id);
    }
    assert.deepEqual(views.sort((x, y) => compareAccounts(x.v, y.v)).map((x) => x.id), order(h1));
  }
  // 同分的先後：前端重排時照資料順序，不沿用畫面上前一天的先後（分頁開著跨日才會和重新打開的頁面一樣）
  assert.match(readFileSync(join(root, 'src/assets/app.js'), 'utf8'), /rows\.sort\(\(x, y\) => compareAccounts\(x\.v, y\.v\) \|\| x\.i - y\.i\)/);
  // 有期限的權益與說明：把舊頁面的標示依新日期改寫（和 app.js 同一個函式），等於重建後的內容
  const texts = (html, file = 't-ended') => html.split(`id="${file}"`)[1].match(/<ul class="plain small">([\s\S]*?)<\/ul>/)[1];
  const roll = (html) => html.replace(/<span class="text-until[^"]*" data-text-until="([^"]+)">[^<]*<\/span>/g, (_, d) => `<span class="text-until${d < day ? ' ended' : ''}" data-text-until="${d}">${untilText(d, day)}</span>`);
  assert.equal(text(texts(h0)), '每月跨行轉帳 5 次（至 2026/12/31 止）跨行提款 3 次其他權益（至 2027/06/30 止）一般說明試算說明（至 2026/12/31 止）');
  assert.equal(text(texts(h1)), '每月跨行轉帳 5 次（已於 2026/12/31 到期）跨行提款 3 次其他權益（至 2027/06/30 止）一般說明試算說明（已於 2026/12/31 到期）');
  assert.equal(roll(texts(h0)), texts(h1));
  const [p0, p1] = [before, after].map((t) => texts(read(t.dir, 'payments/index.html'), site.payments[0].id));
  assert.equal(text(p1), '一般說明每月跨行轉帳 5 次（已於 2026/12/31 到期）');
  assert.equal(roll(p0), p1);
  assert.match(readFileSync(join(root, 'src/assets/app.js'), 'utf8'), /untilText\(el\.dataset\.textUntil, TODAY\)/);
});

test('只收指定付款方式的通路（payOnly）：通路頁只列指名它的回饋，第一屏寫明原因；同品牌的線上購物不受影響', () => {
  for (const [id, words] of [['costco', '好市多賣場只收現金與好市多聯名卡'], ['costco-gas', '好市多自助加油站只收好市多聯名卡與現金儲值卡']]) {
    const t = index.get(id);
    assert.equal(t.payOnly, true, id);
    for (const list of [site.cards, site.payments]) for (const e of rank(list, t, { today: site.builtAt, amount: 50000, includeNew: true })) {
      for (const x of [e, ...e.alternatives]) assert.ok(x.reward.channels.includes(id), `${id} ${e.owner.id}`);
    }
    const html = read(main.dir, `channels/${id}/index.html`);
    assert.ok(!/一般消費回饋<\/small>|類別適用<\/small>/.test(html), id);
    const at = html.indexOf('<p class="pay-note">');
    assert.ok(at > 0 && at < html.indexOf('id="r-answer"') && at < html.indexOf('id="finder"'), `${id}：說明在答案與查詢器之前`);
    assert.ok(html.slice(at).startsWith(`<p class="pay-note">${words}`), id);
    assert.match(html.slice(at, at + 600), /所以這裡只列指名這個通路的回饋。 <a href="https:\/\/www\.costco\.com\.tw\//, id);
  }
  assert.ok(!index.get('costco-online').payOnly);
  assert.ok(!read(main.dir, 'channels/costco-online/index.html').includes('class="pay-note"'));
  assert.ok(rank(site.cards, index.get('costco-online'), { today: site.builtAt, amount: 1000 }).some((e) => e.matchedId === 'cat-general'));
});

test('來源監看：通路付款限制的官方依據（paySource）也會監看並列入定期複查', () => {
  const dir = dataCopy(() => {});
  mkdirSync(join(dir, 'data'));
  mkdirSync(join(dir, 'scripts'));
  cpSync(join(dir, 'site'), join(dir, 'data/site'), { recursive: true });
  cpSync(join(root, 'scripts/check-sources.mjs'), join(dir, 'scripts/check-sources.mjs'));
  const r = spawnSync(process.execPath, ['scripts/check-sources.mjs', '--offline'], { cwd: dir, env: { ...baseEnv, BUILD_DATE: '2099-01-01' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const stale = JSON.parse(readFileSync(join(dir, 'data/freshness.json'), 'utf8')).stale.filter((x) => x.section === 'channels');
  const want = site.channels.channels.filter((c) => c.payOnly);
  assert.ok(want.length >= 2);
  assert.deepEqual(stale.map((x) => [x.id, x.url]).sort(), want.map((c) => [c.id, c.paySource.url]).sort());
});

test('申辦期已截止的新戶回饋：卡片頁仍列出並標示，前端資料檔帶 applyUntil，舊頁面由 app.js 改寫標籤', () => {
  const list = [fixReward('ap-1', { title: '新申辦 7%', rate: 7, audience: 'new', validUntil: '2027-03-31', applyUntil: '2026-12-31' }), fixReward('ap-2', { title: '基本 1%', validUntil: null }), fixReward('ap-3', { title: '限期加入 5%', rate: 5, audience: 'condition', validUntil: '2027-03-31', applyUntil: '2026-12-31' })];
  const at = (day) => build({ BUILD_DATE: day, DATA_DIR: dataCopy((edit) => edit('site/cards.json', (cards) => { cards[0].rewards = list; delete cards[0].pendingRefresh; delete cards[0].expired; })) });
  const [before, after] = [at('2026-12-25'), at('2027-01-01')];
  const id = site.cards[0].id;
  const page = (t) => read(t.dir, `cards/${id}/index.html`);
  assert.equal(before.status, 0, before.out);
  assert.equal(after.status, 0, after.out);
  assert.match(page(before), /新申辦 7% [\s\S]*?申辦截止 2026\/12\/31/);
  assert.match(page(after), /新申辦 7% [\s\S]*?限 2026\/12\/31 前申辦者，現在申辦不適用/);
  // 信用卡列表的代表數字：截止後不再用這一筆，舊頁面換日後也一樣
  const line = (t, day) => plain(seenOn(listItem(read(t.dir, 'cards/index.html'), id), day));
  assert.match(line(before), /最高 5%/);
  for (const s of [line(before, '2027-01-01'), line(after)]) assert.match(s, /最高 1%/);
  // 排行說明要講清楚：勾了包含新戶，申辦期限已過的也不列入，已經申辦的人要到卡片頁看
  assert.match(plain(read(after.dir, 'about/index.html')), /限新戶的優惠預設不列入，可以自行勾選加入。申辦期限已過的，勾選後也不列入；期限內已經申辦的人，請到該卡片頁看/);
  // 舊頁面的資料檔配新日期，也不進排行
  const doc = JSON.parse(read(before.dir, 'data/site-data.json'));
  assert.equal(doc.cards[0].rewards[0].applyUntil, '2026-12-31');
  const best = (today) => rank([doc.cards[0]], index.get('cat-general'), { today, amount: 1000, includeNew: true })[0].reward.title;
  assert.deepEqual([best('2026-12-31'), best('2027-01-01')], ['新申辦 7%', '基本 1%']);
  const js = readFileSync(join(root, 'src/assets/app.js'), 'utf8');
  const el = { dataset: { applyUntil: '2026-12-31' }, classList: { toggle(k, on) { el.warn = on; } } };
  const roll = (TODAY) => { new Function('$$', 'TODAY', 'document', 'applyText', 'applyClosed', `${js.match(/\nfunction refreshValidity\([\s\S]*?\n}\n/)[0]}refreshValidity();`)((s) => (s === '[data-apply-until]' ? [el] : []), TODAY, {}, applyText, applyClosed); return [el.textContent, el.warn]; };
  assert.deepEqual(roll('2026-12-31'), ['申辦截止 2026/12/31', false]);
  assert.deepEqual(roll('2027-01-01'), ['限 2026/12/31 前申辦者，現在申辦不適用', true]);
});

test('支付頁：每個工具的回饋都能依日期重排並說明；重建版不列已過期的，全數過期時寫目前沒有收錄', () => {
  const at = (day) => build({ BUILD_DATE: day, DATA_DIR: dataCopy((edit) => edit('site/payments.json', (list) => {
    list[0].rewards = [fixReward('py-1', { title: '聖誕 2%', rate: 2 }), fixReward('py-2', { title: '長期 1%', validUntil: null })];
    list[1].rewards = [fixReward('py-3', { title: '只到年底 3%', rate: 3 })];
  })) });
  const [before, after] = [at('2026-12-25'), at('2027-01-01')];
  const sec = (t, i) => read(t.dir, 'payments/index.html').split(`<section class="pay" id="${site.payments[i].id}">`)[1].split('</section>')[0];
  for (const i of [0, 1]) {
    assert.match(sec(before, i), /<div data-live-group="count"><p class="stale" data-live-gone hidden>目前沒有收錄此支付工具自身的現行回饋活動。/);
    assert.match(sec(before, i), /data-live-some hidden>[\s\S]*<ul class="rewards" data-live-order><li class="reward" data-reward data-order="0">/);
  }
  assert.ok(sec(after, 0).includes('長期 1%') && !sec(after, 0).includes('聖誕 2%'));
  assert.match(sec(after, 1), /<p class="muted">目前沒有收錄此支付工具自身的現行回饋活動。<\/p>/);
  assert.ok(!sec(after, 1).includes('只到年底'));
});
