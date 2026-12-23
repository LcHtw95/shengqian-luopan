#!/usr/bin/env node
// 建置產物檢查：內部連結與資產都存在、每頁必要標記齊全、沒有外部資源與追蹤碼。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '..', process.argv[2] || 'dist');
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(dist).filter((f) => f.endsWith('.html'));
const errors = [];
let links = 0;
for (const f of files) {
  const html = readFileSync(f, 'utf8');
  const rel = f.slice(dist.length + 1);
  const need = [[/^<!DOCTYPE html>/, 'DOCTYPE'], [/<html lang="zh-Hant-TW">/, 'lang'], [/<title>[^<]+<\/title>\s*<meta name="claude:search"/, 'title 與 claude:search'],
    [/<meta name="description" content="[^"]{20,}/, 'description'], [/<link rel="canonical"/, 'canonical'], [/<h1[ >]/, 'h1'], [/<main id="main"/, 'main'], [/不構成個別的財務、投資/, '頁尾聲明']];
  for (const [re, name] of need) if (!re.test(html)) errors.push(`${rel}：缺少 ${name}`);
  if ((html.match(/<h1[ >]/g) || []).length !== 1) errors.push(`${rel}：h1 數量不是 1`);
  if (/<(script|link|img|iframe)[^>]+(src|href)="https?:\/\//.test(html.replace(/<link rel="canonical"[^>]*>/, ''))) errors.push(`${rel}：載入了外部資源`);
  if (/googletagmanager|google-analytics|gtag\(|fbq\(|doubleclick/.test(html)) errors.push(`${rel}：含追蹤碼`);
  if (/undefined|\[object Object\]|NaN%|NT\$NaN/.test(html.replace(/<script[\s\S]*?<\/script>/g, ''))) errors.push(`${rel}：輸出含 undefined／NaN`);
  for (const m of html.matchAll(/(?:href|src)="([^"#]+)(#[^"]*)?"/g)) {
    const u = m[1];
    if (/^(https?:|mailto:|data:)/.test(u)) { if (!/^https:/.test(u) && /^http:/.test(u)) errors.push(`${rel}：非 https 連結 ${u}`); continue; }
    links++;
    if (u.startsWith('/')) { if (rel !== '404.html') errors.push(`${rel}：使用了絕對路徑 ${u}`); continue; }
    let target = resolve(dirname(f), u);
    if (existsSync(target) && statSync(target).isDirectory()) target = join(target, 'index.html');
    if (!existsSync(target)) errors.push(`${rel}：連結失效 ${u}`);
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dup.length) errors.push(`${rel}：重複 id ${[...new Set(dup)].join(',')}`);
}
for (const f of ['sitemap.xml', 'robots.txt', 'data/site-data.json', 'assets/app.js', 'assets/engine.js', 'assets/render.js', 'assets/style.css', 'assets/favicon.svg']) if (!existsSync(join(dist, f))) errors.push(`缺少 ${f}`);
console.log(`檢查 ${files.length} 個頁面、${links} 個內部連結：${errors.length ? errors.length + ' 個問題' : '全部通過'}`);
if (errors.length) { console.log(errors.slice(0, 40).join('\n')); process.exit(1); }
