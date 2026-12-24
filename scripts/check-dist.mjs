#!/usr/bin/env node
// 建置產物檢查：內部連結與資產都存在、每頁必要標記齊全、沒有外部資源與追蹤碼、
// 沒有行內指令（內容安全政策不允許）、連結只有 https、正式網址一致；
// 內容安全政策只為 map.config.json 設定的圖磚網域放寬；有店點資料時，地圖程式、授權標示與隱私說明都要齊全；
// 「我的羅盤」的文案不含催促字眼。
// 用法：node scripts/check-dist.mjs [dist]
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSiteUrl } from './site-url.mjs';
import { loadSiteConfig, URGENCY_WORDS } from './site-config.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, process.argv[2] || 'dist');
/**
 * Leaflet 1.9.4 官方發行檔的 SHA-256（和 tests/build-geo.test.mjs 釘的是同一組）。寫死在這裡，不從 src/vendor/leaflet/VERSION.json 讀：
 * 建置時的檢查比對的是 repo 裡那一份 VERSION.json，一個同時改掉程式與雜湊檔的提交過得了建置；這裡是部署前最後一關，
 * 對「產出資料夾裡實際要上線的檔案」重算一次。升級 Leaflet 時這裡、VERSION.json 與測試要一起改。
 */
const LEAFLET_SHA256 = {
  'leaflet.js': 'db49d009c841f5ca34a888c96511ae936fd9f5533e90d8b2c4d57596f4e5641a',
  'leaflet.css': 'a7837102824184820dfa198d1ebcd109ff6d0ff9a2672a074b9a1b4d147d04c6',
  LICENSE: '53e8dc25862014e4324741ca18fbe3611e11d42ef69f59f86ea8c5389647d4cb',
  'images/layers.png': '1dbbe9d028e292f36fcba8f8b3a28d5e8932754fc2215b9ac69e4cdecf5107c6',
  'images/layers-2x.png': '066daca850d8ffbef007af00b06eac0015728dee279c51f3cb6c716df7c42edf',
  'images/marker-icon.png': '574c3a5cca85f4114085b6841596d62f00d7c892c7b03f28cbfa301deb1dc437',
  'images/marker-icon-2x.png': '00179c4c1ee830d3a108412ae0d294f55776cfeb085c60129a39aa6fc4ae2528',
  'images/marker-shadow.png': '264f5c640339f042dd729062cfc04c17f8ea0f29882b538e3848ed8f10edb4da',
};
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(dist).filter((f) => f.endsWith('.html'));
const errors = [];
const warnings = [];
const titles = new Map();
const origins = new Set();
let links = 0;
let metaCsp = null;
// 追蹤碼：常見的分析與廣告指令，加上代管商的流量與效能分析（後台打開時會被自動注入；關於頁承諾了沒有流量分析）
const TRACKERS = /googletagmanager|google-analytics|gtag\(|fbq\(|doubleclick|\/_vercel\/insights|\/_vercel\/speed-insights|va\.vercel-scripts\.com|static\.cloudflareinsights\.com/;
let isSpa = false;
const unescape = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
for (const f of files) {
  const html = readFileSync(f, 'utf8');
  const rel = f.slice(dist.length + 1);
  const spa = /<body[^>]* data-spa="1"/.test(html);
  if (spa) isSpa = true;
  const need = [[/^<!DOCTYPE html>/, 'DOCTYPE'], [/<html lang="zh-Hant-TW">/, 'lang'], [/<title>[^<]+<\/title>\s*<meta name="claude:search"/, 'title 與 claude:search'],
    [/<meta name="description" content="[^"]{20,}/, 'description'], [/<link rel="canonical"/, 'canonical'], [/<h1[ >]/, 'h1'], [/<main id="main"/, 'main'], [/不構成個別的財務、投資/, '頁尾聲明'],
    [/<meta property="og:image" content="https?:\/\/[^"]+\/assets\/og\.png"/, 'og:image'], [/<meta name="twitter:card"/, 'twitter:card']];
  for (const [re, name] of need) if (!re.test(html)) errors.push(`${rel}：缺少 ${name}`);
  if ((html.match(/<h1[ >]/g) || []).length !== 1) errors.push(`${rel}：h1 數量不是 1`);
  if (/<(script|link|img|iframe)[^>]+(src|href)="https?:\/\//.test(html.replace(/<link rel="canonical"[^>]*>/, ''))) errors.push(`${rel}：載入了外部資源`);
  if (TRACKERS.test(html)) errors.push(`${rel}：含追蹤碼`);
  if (/undefined|\[object Object\]|NaN%|NT\$NaN/.test(html.replace(/<script[\s\S]*?<\/script>/g, ''))) errors.push(`${rel}：輸出含 undefined／NaN`);

  // 內容安全政策：一般版每頁都要有 meta 的政策，而且頁面裡不能有它會擋掉的東西（行內指令、事件屬性、行內樣式）。
  // 單頁版帶有代管環境規定的行內片段（src/hot-snippet.html），不加 meta 政策，行內指令的檢查也不適用。
  const csp = (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1];
  if (!spa) {
    if (!csp) errors.push(`${rel}：缺少 Content-Security-Policy 的 meta`);
    else {
      metaCsp ??= unescape(csp);
      if (unescape(csp) !== metaCsp) errors.push(`${rel}：Content-Security-Policy 與其他頁面不一致`);
      if (/unsafe-inline|unsafe-eval/.test(csp)) errors.push(`${rel}：Content-Security-Policy 不可含 unsafe-inline／unsafe-eval`);
    }
    for (const m of html.matchAll(/<script\b([^>]*)>/g)) {
      if (!/\ssrc="/.test(m[1]) && !/type="application\/ld\+json"/.test(m[1])) errors.push(`${rel}：含行內指令（會被內容安全政策擋掉，請改成 assets 裡的檔案）`);
    }
    if (/<style[\s>]/.test(html)) errors.push(`${rel}：含行內樣式區塊`);
    for (const m of html.matchAll(/<(link|script)\b[^>]*(?:href|src)="([^"]*assets\/[^"?#]+\.(?:js|css))(\?[^"]*)?"/g)) {
      if (!/^\?v=[0-9a-f]{6,}$/.test(m[3] || '')) errors.push(`${rel}：${m[2]} 沒有帶版本（?v=），改版後快取可能拿到舊檔`);
    }
  }
  const tags = html.replace(/<script[\s\S]*?<\/script>/g, '');
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(tags)) errors.push(`${rel}：含行內事件屬性（on…=）`);
  if (/<[a-z][^>]*\sstyle\s*=/i.test(tags)) errors.push(`${rel}：含行內 style 屬性`);

  const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
  (titles.get(title) || titles.set(title, []).get(title)).push(rel);
  // 搜尋結果依顯示寬度截斷：英數與半形符號算半個字，其餘算一個字
  const width = [...unescape(title)].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x2000 ? 0.5 : 1), 0);
  if (width > 36) warnings.push(`${rel}：title 的寬度約 ${Math.ceil(width)} 個全形字，搜尋結果可能截斷`);
  const canonical = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1];
  if (canonical) { try { origins.add(new URL(unescape(canonical)).origin); } catch { errors.push(`${rel}：canonical 不是合法網址`); } }

  for (const m of html.matchAll(/(?:href|src)="([^"#]*)(#[^"]*)?"/g)) {
    const u = m[1];
    if (!u) continue; // 頁內錨點
    if (/^[a-z][a-z0-9+.-]*:/i.test(u)) {
      // 帶協定的連結只接受 https（資料檔裡的 javascript:、data:、http: 都不該變成連結）；
      // 唯一的例外是關於頁的聯絡管道可以是 mailto: 加一個信箱（建置時由 CONTACT_URL 設定，不是來自資料檔）
      if (!/^https:\/\//i.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(u) && !/^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(u)) errors.push(`${rel}：非 https 連結 ${u.slice(0, 80)}`);
      continue;
    }
    links++;
    if (u.startsWith('/')) { if (rel !== '404.html') errors.push(`${rel}：使用了絕對路徑 ${u}`); continue; }
    let target = resolve(dirname(f), u.split('?')[0]);
    if (existsSync(target) && statSync(target).isDirectory()) target = join(target, 'index.html');
    if (!existsSync(target)) errors.push(`${rel}：連結失效 ${u}`);
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dup.length) errors.push(`${rel}：重複 id ${[...new Set(dup)].join(',')}`);
}
for (const [t, list] of titles) if (list.length > 1) errors.push(`title 重複（${list.join('、')}）：${t}`);
const hasGeo = existsSync(join(dist, 'data/geo/index.json'));
// 單頁版沒有 sitemap 與 robots（只有一個網址，放在不給搜尋引擎的預覽環境）
for (const f of [...(isSpa ? [] : ['sitemap.xml', 'robots.txt']), 'data/site-data.json', 'assets/app.js', 'assets/engine.js', 'assets/render.js', 'assets/theme.js', 'assets/style.css', 'assets/favicon.svg', 'assets/og.png',
  'assets/geo.js', 'assets/game.js', 'assets/game-ui.js', ...(hasGeo ? ['assets/nearby.js', 'assets/nearby-map.js', 'data/geo/areas.json'] : [])]) if (!existsSync(join(dist, f))) errors.push(`缺少 ${f}`);

// 讀某一頁的內文：一般版是那一頁的 index.html；單頁版的首頁是 index.html，其餘在 data/pages/<第一段>.json
const pageHtml = (path) => {
  try {
    if (!isSpa || path === '') return readFileSync(join(dist, path, 'index.html'), 'utf8');
    const list = JSON.parse(readFileSync(join(dist, 'data/pages', `${path.split('/')[0]}.json`), 'utf8'));
    return (list.find((p) => p.path === path) || {}).main || '';
  } catch { return ''; }
};
const textOf = (html) => unescape(html.replace(/<[^>]+>/g, ''));
/** 取出某個 id 的區塊（到下一個同層的 h2 或檔尾為止；只用來找文字）。 */
const sectionOf = (html, id, end = /<h2[ >]/) => {
  const at = html.indexOf(`id="${id}"`);
  if (at < 0) return '';
  const rest = html.slice(at);
  const stop = rest.slice(1).search(end);
  return stop < 0 ? rest : rest.slice(0, stop + 1);
};
let site = { from: 'default' };
try { site = resolveSiteUrl(process.env); } catch { /* 下面檢查正式網址時會回報 */ }
const vercelHeaders = existsSync(join(root, 'vercel.json'))
  ? (JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).headers || []).flatMap((h) => h.headers || []) : null;

// 內容安全政策的 img-src 只為設定檔裡的圖磚網域放寬；政策裡不能有其他外部網域
let tileOrigin = '';
let tiles = null;
try { const cfg = loadSiteConfig(root, process.env); tileOrigin = cfg.tileOrigin; tiles = cfg.map.tiles; } catch (e) { errors.push(e.message); }
if (metaCsp) {
  const img = metaCsp.split(';').map((x) => x.trim().replace(/\s+/g, ' ')).find((x) => x.startsWith('img-src ')) || '';
  const want = `img-src 'self' data:${tileOrigin ? ` ${tileOrigin}` : ''}`;
  if (img !== want) errors.push(`Content-Security-Policy 的 img-src 必須正好是「${want.slice(8)}」（依 map.config.json 的圖磚網域），目前是「${img.slice(8)}」`);
  for (const m of metaCsp.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s;]+/gi)) if (m[0] !== tileOrigin) errors.push(`Content-Security-Policy 含有設定檔以外的外部網域：${m[0]}`);
}

// 店點資料：格子檔與索引一致、地圖程式與它的授權條款都在、出處與隱私說明齊全、示範資料不能上正式站
if (hasGeo) {
  let idx = null;
  try { idx = JSON.parse(readFileSync(join(dist, 'data/geo/index.json'), 'utf8')); } catch { errors.push('data/geo/index.json 不是合法的 JSON'); }
  // 地圖程式：每個檔都要在，而且內容和官方發行檔一模一樣（重算雜湊）；資料夾裡也不可以多出清單以外的檔案
  const leafletDir = join(dist, 'assets/vendor/leaflet');
  for (const [f, want] of Object.entries(LEAFLET_SHA256)) {
    if (!existsSync(join(leafletDir, f))) { errors.push(`缺少 assets/vendor/leaflet/${f}`); continue; }
    const got = createHash('sha256').update(readFileSync(join(leafletDir, f))).digest('hex');
    if (got !== want) errors.push(`assets/vendor/leaflet/${f} 的內容和 Leaflet 1.9.4 官方發行檔不符（sha256 ${got.slice(0, 12)}…，應為 ${want.slice(0, 12)}…）`);
  }
  if (existsSync(leafletDir)) for (const f of walk(leafletDir)) { const rel = f.slice(leafletDir.length + 1).split('\\').join('/'); if (!(rel in LEAFLET_SHA256)) errors.push(`assets/vendor/leaflet/ 多了清單以外的檔案：${rel}`); }
  if (idx) {
    const keys = Object.keys(idx.cells || {});
    const cellFiles = existsSync(join(dist, 'data/geo/c')) ? readdirSync(join(dist, 'data/geo/c')) : [];
    if (cellFiles.length !== keys.length) errors.push(`data/geo/c 有 ${cellFiles.length} 個檔，索引寫的是 ${keys.length} 格`);
    for (const k of keys) {
      let n = -1;
      try { n = JSON.parse(readFileSync(join(dist, 'data/geo/c', `${k}.json`), 'utf8')).p.length; } catch { /* 下面回報 */ }
      if (n !== idx.cells[k]) { errors.push(`data/geo/c/${k}.json 的筆數（${n < 0 ? '讀不到' : n}）和索引的 ${idx.cells[k]} 不符`); break; }
    }
    const home = pageHtml('');
    const nearby = sectionOf(home, 'nearby', /<\/section>/);
    if (!nearby) errors.push('有店點資料，但首頁沒有 #nearby');
    // 在代管平台上建置（要上線的）而首頁有定位功能，就要有聯絡管道；示範資料另有規則擋
    if (nearby && idx.fixture !== true && (process.env.VERCEL || process.env.CF_PAGES) && /\bdata-contact=""/.test((home.match(/<section[^>]*\bid="nearby"[^>]*>/) || [''])[0])) errors.push('首頁有「附近的實體通路」但沒有聯絡管道（data-contact 是空的）：請設定 CONTACT_URL 或 REPO_URL');
    if (typeof idx.license !== 'string') errors.push('data/geo/index.json 缺少 license 欄位');
    if (idx.fixture === true) {
      if (!textOf(nearby).includes('示範用的虛構店點')) errors.push('示範資料的首頁 #nearby 必須標示「示範用的虛構店點」');
      if (textOf(nearby).includes('© OpenStreetMap 貢獻者，依')) errors.push('示範資料不可以掛 OpenStreetMap 的店點出處');
      if (site.from !== 'default') errors.push('這是示範用的虛構店點（fixture），不能用正式網址建置上線');
    } else {
      if (idx.license !== 'ODbL-1.0') errors.push('data/geo/index.json 的 license 必須是 ODbL-1.0');
      if (!nearby.includes('href="https://www.openstreetmap.org/copyright"')) errors.push('首頁 #nearby 必須有連到 https://www.openstreetmap.org/copyright 的出處連結');
    }
    // 圖磚來源的稱呼：告訴使用者「載入底圖時資料交給誰」的句子，要用設定檔的 tiles.name（換了供應者，不能留著上一家的名字）
    if (tiles && nearby) {
      const inner = (re) => textOf((nearby.match(re) || [])[1] || '');
      const spots = [['常駐短說明（#n-privacy-tiles）', /<span id="n-privacy-tiles">([\s\S]*?)<\/span>/], ['底圖詢問（#n-tiles-ask-t）', /<p id="n-tiles-ask-t">([\s\S]*?)<\/p>/],
        ['底圖勾選框的標籤（label.n-tiles）', /<label class="n-tiles">([\s\S]*?)<\/label>/], ['勾選框旁的說明（#n-tiles-note）', /<p[^>]* id="n-tiles-note">([\s\S]*?)<\/p>/]];
      for (const [label, re] of spots) {
        const t = inner(re);
        if (!t.includes(tiles.name)) errors.push(`首頁 #nearby 的${label}必須寫出圖磚來源「${tiles.name}」（map.config.json 的 tiles.name）`);
        else if (!tiles.name.includes('OpenStreetMap') && t.includes('OpenStreetMap')) errors.push(`首頁 #nearby 的${label}寫的是 OpenStreetMap，但設定的圖磚來源是「${tiles.name}」`);
      }
    }
    const about = pageHtml('about/');
    for (const w of ['Leaflet', ...(idx.fixture === true ? [] : ['OpenStreetMap', 'ODbL', 'data/geo/index.json'])]) if (!about.includes(w)) errors.push(`關於頁必須提到 ${w}`);
  }
  if (vercelHeaders) {
    const pp = vercelHeaders.find((h) => h.key === 'Permissions-Policy')?.value || '';
    if (!pp.includes('geolocation=(self)')) errors.push('vercel.json：有店點資料時 Permissions-Policy 必須含 geolocation=(self)，否則定位會直接失敗');
  }
}
// 關於頁的隱私說明：絕對句後面一定接例外與限制；正式站有店點資料時要有聯絡管道
{
  const privacy = sectionOf(pageHtml('about/'), 'privacy');
  if (!privacy.includes('例外與限制')) errors.push('關於頁的隱私說明（#privacy）必須有「例外與限制」的段落');
  if (hasGeo && site.from !== 'default' && !/可以從這裡聯絡：<a href="(?:https:\/\/|mailto:)/.test(privacy)) errors.push('正式站有店點資料時，關於頁的隱私說明必須有聯絡管道的連結（設定 CONTACT_URL 或 REPO_URL）');
}
// 「我的羅盤」：靜態頁就要寫明不能兌換；頁面與遊戲化的程式都不得出現催促字眼
{
  const me = pageHtml('me/');
  if (!me) errors.push('缺少「我的羅盤」頁（me/）');
  else if (!textOf(me).includes('不能兌換')) errors.push('me/：必須寫明等級與徽章「不能兌換」');
  const read = (f) => { try { return readFileSync(join(dist, f), 'utf8'); } catch { return ''; } };
  for (const [name, text] of [['me/', me], ['assets/game.js', read('assets/game.js')], ['assets/game-ui.js', read('assets/game-ui.js')]]) {
    const hit = URGENCY_WORDS.filter((w) => text.includes(w));
    if (hit.length) errors.push(`${name}：含催促字眼「${hit.join('」「')}」（遊戲化文案不得催促）`);
  }
}
// 單頁版其餘頁面的內文放在 data/pages/*.json，追蹤碼一樣不能有
if (isSpa && existsSync(join(dist, 'data/pages'))) {
  for (const f of readdirSync(join(dist, 'data/pages'))) if (TRACKERS.test(readFileSync(join(dist, 'data/pages', f), 'utf8'))) errors.push(`data/pages/${f}：含追蹤碼`);
}

// 正式網址：canonical、sitemap、robots 要指向同一個網域。
// 用和建置相同的規則（scripts/site-url.mjs）算出這個環境的正式網址：SITE_URL，或 Vercel、Cloudflare Pages 提供的變數；
// 算得出來時產物必須就是它，算不出來（本機、沒有設定）才以 sitemap 的第一筆當基準，只檢查彼此一致。
if (origins.size > 1) errors.push(`canonical 指向多個網域：${[...origins].join('、')}`);
if (existsSync(join(dist, 'sitemap.xml')) && existsSync(join(dist, 'robots.txt'))) {
  const locs = [...readFileSync(join(dist, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => unescape(m[1]));
  const robots = (readFileSync(join(dist, 'robots.txt'), 'utf8').match(/^Sitemap: (.+)$/m) || [])[1] || '';
  try { resolveSiteUrl(process.env); } catch (e) { errors.push(e.message); }
  const want = site.from !== 'default' ? site.url : locs[0] ? locs[0].replace(/\/$/, '') : '';
  if (!locs.length) errors.push('sitemap.xml 沒有任何網址');
  for (const u of [...locs, robots]) if (!(u === want || u.startsWith(want + '/'))) { errors.push(`sitemap／robots 的網址不在正式網址 ${want} 底下：${u}`); break; }
  if (origins.size === 1 && want && new URL(want).origin !== [...origins][0]) errors.push(`canonical 的網域（${[...origins][0]}）與 sitemap（${want}）不一致`);
}

// vercel.json 的回應標頭要和頁面裡的 meta 政策一致（多一條只能寫在標頭的 frame-ancestors）
if (metaCsp && vercelHeaders) {
  const value = vercelHeaders.find((h) => h.key === 'Content-Security-Policy')?.value || '';
  const split = (s) => s.split(';').map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
  if (/unsafe-inline|unsafe-eval/.test(value)) errors.push('vercel.json：Content-Security-Policy 不可含 unsafe-inline／unsafe-eval');
  for (const d of split(metaCsp)) if (!split(value).includes(d)) errors.push(`vercel.json：Content-Security-Policy 缺少與頁面一致的「${d}」`);
}

console.log(`檢查 ${files.length} 個頁面、${links} 個內部連結：${errors.length ? errors.length + ' 個問題' : '全部通過'}`);
if (warnings.length) console.log(`提醒 ${warnings.length} 項（不擋建置）：\n${warnings.slice(0, 20).join('\n')}`);
if (errors.length) { console.log(errors.slice(0, 40).join('\n')); process.exit(1); }
