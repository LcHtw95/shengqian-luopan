#!/usr/bin/env node
// 建置產物檢查：內部連結與資產都存在、每頁必要標記齊全、沒有外部資源與追蹤碼、
// 沒有行內指令（內容安全政策不允許）、連結只有 https、正式網址一致。
// 用法：node scripts/check-dist.mjs [dist]
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSiteUrl } from './site-url.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, process.argv[2] || 'dist');
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(dist).filter((f) => f.endsWith('.html'));
const errors = [];
const warnings = [];
const titles = new Map();
const origins = new Set();
let links = 0;
let metaCsp = null;
const unescape = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
for (const f of files) {
  const html = readFileSync(f, 'utf8');
  const rel = f.slice(dist.length + 1);
  const spa = /<body[^>]* data-spa="1"/.test(html);
  const need = [[/^<!DOCTYPE html>/, 'DOCTYPE'], [/<html lang="zh-Hant-TW">/, 'lang'], [/<title>[^<]+<\/title>\s*<meta name="claude:search"/, 'title 與 claude:search'],
    [/<meta name="description" content="[^"]{20,}/, 'description'], [/<link rel="canonical"/, 'canonical'], [/<h1[ >]/, 'h1'], [/<main id="main"/, 'main'], [/不構成個別的財務、投資/, '頁尾聲明'],
    [/<meta property="og:image" content="https?:\/\/[^"]+\/assets\/og\.png"/, 'og:image'], [/<meta name="twitter:card"/, 'twitter:card']];
  for (const [re, name] of need) if (!re.test(html)) errors.push(`${rel}：缺少 ${name}`);
  if ((html.match(/<h1[ >]/g) || []).length !== 1) errors.push(`${rel}：h1 數量不是 1`);
  if (/<(script|link|img|iframe)[^>]+(src|href)="https?:\/\//.test(html.replace(/<link rel="canonical"[^>]*>/, ''))) errors.push(`${rel}：載入了外部資源`);
  if (/googletagmanager|google-analytics|gtag\(|fbq\(|doubleclick/.test(html)) errors.push(`${rel}：含追蹤碼`);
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
      // 帶協定的連結只接受 https（資料檔裡的 javascript:、data:、http: 都不該變成連結）
      if (!/^https:\/\//i.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(u)) errors.push(`${rel}：非 https 連結 ${u.slice(0, 80)}`);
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
for (const f of ['sitemap.xml', 'robots.txt', 'data/site-data.json', 'assets/app.js', 'assets/engine.js', 'assets/render.js', 'assets/theme.js', 'assets/style.css', 'assets/favicon.svg', 'assets/og.png']) if (!existsSync(join(dist, f))) errors.push(`缺少 ${f}`);

// 正式網址：canonical、sitemap、robots 要指向同一個網域。
// 用和建置相同的規則（scripts/site-url.mjs）算出這個環境的正式網址：SITE_URL，或 Vercel、Cloudflare Pages 提供的變數；
// 算得出來時產物必須就是它，算不出來（本機、沒有設定）才以 sitemap 的第一筆當基準，只檢查彼此一致。
if (origins.size > 1) errors.push(`canonical 指向多個網域：${[...origins].join('、')}`);
if (existsSync(join(dist, 'sitemap.xml')) && existsSync(join(dist, 'robots.txt'))) {
  const locs = [...readFileSync(join(dist, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => unescape(m[1]));
  const robots = (readFileSync(join(dist, 'robots.txt'), 'utf8').match(/^Sitemap: (.+)$/m) || [])[1] || '';
  let site = { from: 'default' };
  try { site = resolveSiteUrl(process.env); } catch (e) { errors.push(e.message); }
  const want = site.from !== 'default' ? site.url : locs[0] ? locs[0].replace(/\/$/, '') : '';
  if (!locs.length) errors.push('sitemap.xml 沒有任何網址');
  for (const u of [...locs, robots]) if (!(u === want || u.startsWith(want + '/'))) { errors.push(`sitemap／robots 的網址不在正式網址 ${want} 底下：${u}`); break; }
  if (origins.size === 1 && want && new URL(want).origin !== [...origins][0]) errors.push(`canonical 的網域（${[...origins][0]}）與 sitemap（${want}）不一致`);
}

// vercel.json 的回應標頭要和頁面裡的 meta 政策一致（多一條只能寫在標頭的 frame-ancestors）
if (metaCsp && existsSync(join(root, 'vercel.json'))) {
  const headers = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).headers || [];
  const value = headers.flatMap((h) => h.headers || []).find((h) => h.key === 'Content-Security-Policy')?.value || '';
  const split = (s) => s.split(';').map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
  if (/unsafe-inline|unsafe-eval/.test(value)) errors.push('vercel.json：Content-Security-Policy 不可含 unsafe-inline／unsafe-eval');
  for (const d of split(metaCsp)) if (!split(value).includes(d)) errors.push(`vercel.json：Content-Security-Policy 缺少與頁面一致的「${d}」`);
}

console.log(`檢查 ${files.length} 個頁面、${links} 個內部連結：${errors.length ? errors.length + ' 個問題' : '全部通過'}`);
if (warnings.length) console.log(`提醒 ${warnings.length} 項（不擋建置）：\n${warnings.slice(0, 20).join('\n')}`);
if (errors.length) { console.log(errors.slice(0, 40).join('\n')); process.exit(1); }
