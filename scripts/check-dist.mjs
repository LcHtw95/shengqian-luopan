#!/usr/bin/env node
// 建置產物檢查：內部連結與資產都存在、每頁必要標記齊全、沒有外部資源與追蹤碼、
// 沒有行內指令（內容安全政策不允許）、連結只有 https、正式網址一致；
// 內容安全政策只為 map.config.json 設定的圖磚網域放寬；有店點資料時，地圖程式、授權標示與隱私說明都要齊全；
// 「我的羅盤」的文案不含催促字眼；店家活動的卡片資訊齊全、收合時看得到限制與可信度、靜態頁不帶相對日期、不外流官方原文（開關關著時確認什麼都沒輸出）。
// 用法：node scripts/check-dist.mjs [dist]
// 這個檔案另外匯出 checkPromoCard()，給 scripts/promo-render-check.mjs 共用；被匯入時不會執行下面的產物檢查。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSiteUrl } from './site-url.mjs';
import { loadSiteConfig, URGENCY_WORDS } from './site-config.mjs';
import { loadPromoConfig, promoBrand, RELATIVE_DAY_WORDS } from './promo-config.mjs';
import { PROMO_TEXT, promoTextEntries, fill as promoFill } from '../src/assets/promo-text.js';

const promoUnescape = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** 一張活動卡片和它的資料（data/promos.json 的一筆）對不對得起來。回傳問題清單，沒有問題是空陣列。 */
export function promoCardVsRecord(html, rec) {
  const T = PROMO_TEXT.card;
  const out = [];
  const plain = (h) => promoUnescape(h.replace(/<[^>]+>/g, '')).trim();
  const clean = (v) => (typeof v === 'string' ? v.trim() : '');
  const one = (re) => plain((html.match(re) || ['', ''])[1]);
  const conds = [...(html.match(/<ul class="p-cond">([\s\S]*?)<\/ul>/)?.[1] || '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => plain(m[1]));
  const want = (rec.conditions || []).map(clean).filter(Boolean);
  if (JSON.stringify(conds) !== JSON.stringify(want)) out.push(`條件和資料不同：卡片 ${conds.length} 條、資料 ${want.length} 條${conds.length === want.length ? `，第 ${conds.findIndex((c, i) => c !== want[i]) + 1} 條的字不一樣` : ''}`);
  const tags = [rec.source?.method === 'image' ? T.tagImage : rec.source?.confidence === 'high' ? '' : rec.source?.confidence === 'medium' ? T.tagPartial : T.tagLow, rec.confirmed === true ? '' : T.tagUnconfirmed].filter(Boolean).join(T.sep);
  const tag = one(/<span class="p-tag">([\s\S]*?)<\/span>/);
  if (tag !== tags) out.push(`可信度短標是「${tag}」，依資料應該是「${tags}」`);
  const pay = one(/<p class="p-pay">([\s\S]*?)<\/p>/);
  if (pay !== clean(rec.payLimit)) out.push(`付款限制（.p-pay）是「${pay}」，資料是「${clean(rec.payLimit)}」`);
  const how = one(/<li class="p-how">([\s\S]*?)<\/li>/);
  if (how !== clean(rec.howLimit)) out.push(`怎麼買才算（.p-how）是「${how}」，資料是「${clean(rec.howLimit)}」`);
  return out;
}
const promoDayOrEmpty = /^(?:\d{4}-\d{2}-\d{2})?$/;

/**
 * 檢查一張活動卡片的 HTML（promoCard() 的輸出，或從產物裡取出的 <article class="p-card">…</article>）。
 * 回傳問題的陣列；空陣列表示通過。
 * ctx：{
 *   hosts,         // 這個品牌允許連出去的主機（字串陣列）；沒給就不檢查主機
 *   static,        // 預設 true：靜態頁的卡片，狀態用語必須是空的。false：帶著某一天畫出來的卡片（渲染預檢用），狀態用語可以有字
 *   relativeWords, // 卡片文字不得出現的相對日期用語；預設是 promo-config.mjs 的 RELATIVE_DAY_WORDS
 * }
 * 檢查的事：標題、期限、會員與門市說明、官方來源連結在同一張卡片裡齊全；付款限制緊接在標題下面而且和 data-pay 一致；
 * 收合時：條件數和實際條數一致、可信度的短標看得到、付款／會員／怎麼買才算／門市四種限制只要存在就看得到對應的字；
 * 圖片來源一定有標示；文字與屬性沒有字面的 null、undefined、NaN；除了瀏覽器端填的狀態用語以外沒有相對日期；
 * 連結只有 https 而且在品牌的主機白名單裡；沒有圖片、行內樣式；裡面的 <details> 不帶 cond 類別。
 */
export function checkPromoCard(html, ctx = {}) {
  const out = [];
  const isStatic = ctx.static !== false;
  const words = Array.isArray(ctx.relativeWords) ? ctx.relativeWords : RELATIVE_DAY_WORDS;
  const open = typeof html === 'string' ? (html.match(/^\s*<article\b([^>]*)>/) || [])[1] : undefined;
  if (open === undefined || !/\sclass="p-card"/.test(open) || !/<\/article>\s*$/.test(html)) return ['不是完整的活動卡片（<article class="p-card">…</article>）'];
  const attr = (name) => (open.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];
  const flag = (name) => new RegExp(`\\s${name}(?=\\s|=|$)`).test(open);
  /** 第一個帶這個類別的元素：[整段, 標籤名, 內容]；找不到是 null。卡片裡同一種標籤不會巢狀，所以取到最近的結束標籤就好 */
  const el = (cls, src = html) => src.match(new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\sclass="(?:[^"]*\\s)?${cls}(?:\\s[^"]*)?"[^>]*>([\\s\\S]*?)</\\1>`));
  const textOf = (h) => promoUnescape(h.replace(/<[^>]+>/g, '')).trim();
  const hostOf = (u) => { try { return new URL(promoUnescape(u)).hostname; } catch { return ''; } };

  if (!/^[a-z][a-z-]*-?[a-z0-9][a-z0-9-]*$/.test(attr('id') || '')) out.push('卡片沒有合格的 id');
  if (!flag('data-promo')) out.push('少了 data-promo');
  for (const k of ['data-ch', 'data-from', 'data-until', 'data-eff', 'data-weekdays', 'data-dates', 'data-timed', 'data-first', 'data-checked', 'data-method', 'data-confirmed']) if (attr(k) === undefined) out.push(`少了 ${k}`);
  for (const k of ['data-from', 'data-until', 'data-eff']) if (attr(k) !== undefined && !promoDayOrEmpty.test(attr(k))) out.push(`${k} 不是日期`);
  for (const k of ['data-first', 'data-checked']) if (!/^\d{4}-\d{2}-\d{2}$/.test(attr(k) || '')) out.push(`${k} 不是日期`);
  if (!attr('data-from') && !attr('data-until')) out.push('data-from 與 data-until 都是空的');
  if (!['page', 'pdf', 'image'].includes(attr('data-method'))) out.push('data-method 不是認得的值');
  for (const k of ['data-timed', 'data-confirmed']) if (!['0', '1'].includes(attr(k))) out.push(`${k} 必須是 0 或 1`);

  // 內容、期限、限制、來源齊全
  const title = el('p-title');
  if (!title || !textOf(title[2])) out.push('少了標題（.p-title）');
  if (!el('p-mech') || !textOf(el('p-mech')[2])) out.push('少了活動類型（.p-mech）');
  if (!el('p-what') || !textOf(el('p-what')[2])) out.push('少了內容（.p-what）');
  const when = el('p-when');
  const status = html.match(/<span class="p-status" data-p-status>([^<]*)<\/span>/);
  if (!when) out.push('少了期限（.p-when）');
  else if (!/\d{4}\/\d{1,2}\/\d{1,2}/.test(textOf(when[2].replace(status ? status[0] : '', '')))) out.push('期限（.p-when）沒有寫出帶年份的日期');
  if (!status) out.push('少了給瀏覽器端填狀態用語的位置（[data-p-status]）');
  else if (isStatic && status[1] !== '') out.push('靜態頁的狀態用語（[data-p-status]）必須是空的');
  const facts = el('p-facts');
  if (!facts) out.push('少了 .p-facts');
  else {
    if (!el('p-member', facts[2]) || !textOf(el('p-member', facts[2])[2])) out.push('少了會員說明（.p-member）');
    if (!el('p-stores', facts[2]) || !textOf(el('p-stores', facts[2])[2])) out.push('少了門市說明（.p-stores）');
  }
  const pay = el('p-pay');
  if (flag('data-pay') && attr('data-pay') !== '1') out.push('data-pay 只能是 1');
  if (attr('data-pay') === '1' && !pay) out.push('data-pay="1" 的卡片沒有 .p-pay');
  if (pay && attr('data-pay') !== '1') out.push('有 .p-pay 的卡片沒有 data-pay="1"');
  if (pay && (!/<h[2-6] class="p-title"[^>]*>(?:(?!<\/h[2-6]>)[\s\S])*<\/h[2-6]>\s*<p class="p-pay">/.test(html) || !textOf(pay[2]))) out.push('.p-pay 必須緊接在標題（.p-title）下面，而且有文字');
  if ((attr('data-timed') === '1') !== !!el('p-time')) out.push('data-timed 和時段文字（.p-time）不一致');
  const src = el('p-src');
  const srcLinks = src ? [...src[2].matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((m) => m[1]) : [];
  if (!src) out.push('少了官方來源（.p-src）');
  else {
    if (srcLinks.length !== 1 || !/^https:\/\//.test(srcLinks[0] || '')) out.push('.p-src 必須正好有一個 https 連結');
    if (!el('p-checked', src[2]) || !/\d{4}\/\d{1,2}\/\d{1,2}/.test(textOf(el('p-checked', src[2])[2]))) out.push('少了內容查核日（.p-checked）');
  }
  if (attr('data-method') === 'image' && !el('p-conf')) out.push('圖片來源的卡片沒有標示（.p-conf）');
  if (attr('data-confirmed') === '0' && !el('p-conf')) out.push('還沒複核的卡片沒有標示（.p-conf）');

  // 收合與展開：正好一個預設收合的 <details class="p-more">；細節都在裡面，限制與可信度在外面或收合鈕上也看得到
  const T = PROMO_TEXT.card;
  const mores = [...html.matchAll(/<details class="p-more">([\s\S]*?)<\/details>/g)];
  if (mores.length !== 1 || (html.match(/<details\b/g) || []).length !== 1) out.push('卡片必須正好有一個預設收合的 <details class="p-more">');
  else {
    const outside = textOf(html.replace(mores[0][0], '\n'));
    const [, sumAttrs, sum] = mores[0][1].match(/^<summary\b([^>]*)>([\s\S]*?)<\/summary>/) || [null, '', ''];
    const inside = mores[0][1].slice(mores[0][1].indexOf('</summary>'));
    for (const cls of ['p-what', 'p-when', 'p-facts', 'p-src']) if (!el(cls, inside)) out.push(`.${cls} 不在展開區裡`);
    for (const cls of ['p-title', 'p-line', 'p-due']) if (el(cls, inside) || !el(cls) || !textOf(el(cls)[2])) out.push(`.${cls} 必須在收合時看得到，而且有文字`);
    const sid = (sumAttrs.match(/\sid="([^"]+)"/) || [])[1];
    const tid = (html.match(/<h[1-6]\b[^>]*\sclass="p-title"[^>]*\sid="([^"]+)"/) || [])[1];
    if (!sid || !tid || (sumAttrs.match(/\saria-labelledby="([^"]+)"/) || [])[1] !== `${sid} ${tid}`) out.push('收合鈕的名稱沒有帶這張卡片的標題（aria-labelledby 要指向收合鈕自己與 .p-title）');
    // 一、收合鈕寫的條件數＝實際條數
    const n = (inside.match(/<ul class="p-cond">([\s\S]*?)<\/ul>/)?.[1].match(/<li>/g) || []).length;
    const label = textOf(el('p-more-t', sum)?.[2] || '');
    const want = n ? promoFill(T.more, { n }) : T.moreNone;
    if (label !== want) out.push(`收合鈕寫的是「${label}」，實際有 ${n} 項條件，應該是「${want}」`);
    // 二、依活動圖、還沒複核、部分待複核：展開區有幾句說明，收合鈕上就要有幾個對應的短標
    const conf = [...(el('p-conf', inside)?.[2] || '').matchAll(/<span>([^<]*)<\/span>/g)].map((m) => m[1]);
    const tags = el('p-tag', sum) ? textOf(el('p-tag', sum)[2]).split(T.sep).filter(Boolean) : [];
    if (conf.length !== tags.length) out.push(`可信度的說明有 ${conf.length} 句，收合時看得到的短標（.p-tag）有 ${tags.length} 個`);
    if (attr('data-method') === 'image' && !tags.includes(T.tagImage)) out.push(`圖片來源的卡片，收合時沒有「${T.tagImage}」`);
    if (attr('data-confirmed') === '0' && !tags.includes(T.tagUnconfirmed)) out.push(`還沒複核的卡片，收合時沒有「${T.tagUnconfirmed}」`);
    if (tags.some((t) => ![T.tagImage, T.tagUnconfirmed, T.tagPartial, T.tagLow].includes(t))) out.push(`認不得的短標「${tags.join(T.sep)}」`);
    // 三、付款、會員、怎麼買才算、門市：存在的限制，收合時看得到對應的字
    if (pay && !outside.includes(textOf(pay[2]))) out.push('付款限制（.p-pay）在收合時看不到');
    const fact = (cls) => textOf(el(cls, inside)?.[2] || '');
    const member = fact('p-member');
    if (member && ![T.memberOpen, T.memberUnstated].includes(member) && !outside.includes(member) && !(pay && /會員|卡友|憑卡/.test(textOf(pay[2])))) out.push(`有會員限制（${member}），收合時看不到`);
    if (fact('p-how') && !outside.includes(fact('p-how'))) out.push(`有怎麼買才算的限制（${fact('p-how')}），收合時看不到`);
    const stores = fact('p-stores');
    if (stores && ![T.storesAll, T.storesUnstated].includes(stores) && !outside.includes(T.limitStores)) out.push(`有門市限制，收合時看不到「${T.limitStores}」`);
    if (!pay && !textOf(el('p-limit', html.replace(mores[0][0], ''))?.[2] || '')) out.push('收合時沒有任何限制或條件的說明（.p-limit）');
  }

  // 連結：只有 https，而且在這個品牌的主機白名單裡
  for (const m of html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)) {
    if (!/^https:\/\//.test(m[1])) out.push(`連結不是 https：${m[1].slice(0, 80)}`);
    else if (Array.isArray(ctx.hosts) && !ctx.hosts.includes(hostOf(m[1]))) out.push(`連結的主機不在這個品牌的白名單裡：${hostOf(m[1]) || m[1].slice(0, 80)}`);
  }
  // 同一個品牌每張卡片的連結文字都一樣：連結的名稱要由「自己的文字＋這張卡片的標題」組成，脫離卡片也分得出是哪一筆
  const titleId = (html.match(/<h[1-6]\b[^>]*\sclass="p-title"[^>]*\sid="([^"]+)"/) || [])[1];
  for (const m of html.matchAll(/<a\b([^>]*)>/g)) {
    const id = (m[1].match(/\sid="([^"]+)"/) || [])[1];
    const by = (m[1].match(/\saria-labelledby="([^"]+)"/) || [])[1];
    if (!titleId || !id || by !== `${id} ${titleId}`) { out.push('連結的名稱沒有帶這張卡片的標題（aria-labelledby 要指向連結自己與 .p-title）'); break; }
  }
  if (/<img\b/i.test(html)) out.push('卡片裡有圖片');
  if (/<[a-z][^>]*\sstyle\s*=/i.test(html)) out.push('卡片裡有行內樣式');
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) out.push('卡片裡有行內事件屬性');
  for (const m of html.matchAll(/<details\b([^>]*)>/g)) if (/\sclass="(?:[^"]*\s)?cond(?:\s[^"]*)?"/.test(m[1])) out.push('卡片裡的 <details> 帶了 cond 類別（展開時會發遊戲層事件）');

  // 文字
  const text = textOf(html);
  const values = [...open.matchAll(/="([^"]*)"/g)].map((m) => m[1]).join(' ');
  const literal = `${text} ${values}`.match(/(?<![A-Za-z0-9])(?:null|undefined|NaN)(?![A-Za-z0-9])|\[object Object\]/);
  if (literal) out.push(`文字或屬性含字面的 ${literal[0]}`);
  const body = textOf(status ? html.replace(status[0], '') : html);
  const rel = words.filter((w) => body.includes(w));
  if (rel.length) out.push(`卡片文字含相對日期用語「${rel.join('」「')}」（只能由瀏覽器端填在狀態用語裡）`);
  return out;
}

// 以下是產物檢查，只在直接執行這個檔案時跑（被匯入時只提供上面的函式）。為了不動到既有的內容，整段包在一個區塊裡、不另外縮排
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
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
const anchors = [];
const idsOf = new Map();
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
    if (!u) { // 同一頁的錨點：這一頁要真的有那個 id（單頁版的 # 是路由，另外檢查）
      if (!isSpa && m[2] && m[2] !== '#') anchors.push([rel, m[2], f, decodeURIComponent(m[2].slice(1))]);
      continue;
    }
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
    if (!existsSync(target)) { errors.push(`${rel}：連結失效 ${u}`); continue; }
    // 連到別頁某一段的，那一頁要真的有那個錨點（單頁版的 # 是路由，另外檢查）
    if (m[2] && m[2] !== '#' && target.endsWith('.html')) anchors.push([rel, u + m[2], target, decodeURIComponent(m[2].slice(1))]);
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  idsOf.set(f, new Set(ids));
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dup.length) errors.push(`${rel}：重複 id ${[...new Set(dup)].join(',')}`);
}
for (const [rel, u, target, id] of anchors) if (idsOf.has(target) && !idsOf.get(target).has(id)) errors.push(`${rel}：連結的錨點不存在 ${u}`);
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
    // 首頁只有入口（舊連結 /#nearby 停在這裡），互動區在「附近」頁
    const entry = sectionOf(pageHtml(''), isSpa ? 'nearby-entry' : 'nearby', /<\/section>/);
    if (!entry) errors.push('有店點資料，但首頁沒有「附近」的入口 #nearby');
    else if (!(isSpa ? /<a [^>]*href="#nearby"/ : /<a [^>]*href="[^"#]*nearby\/(?:index\.html)?"/).test(entry)) errors.push('首頁的「附近」入口（#nearby）沒有連到「附近」頁');
    if (isSpa && /\sid="nearby"/.test(pageHtml(''))) errors.push('單頁版首頁不可以有 id="nearby"：和「附近」頁的路由同名，瀏覽器會先捲過去');
    if (/\bdata-geo-ver=/.test(entry)) errors.push('首頁的 #nearby 只能是入口，不可以是「附近」頁的互動區');
    const near = pageHtml('nearby/');
    if (!near) errors.unshift('有店點資料，但沒有「附近」頁（nearby/）'); // 放最前面：後面每一頁的失效連結都是它造成的
    const nearby = sectionOf(near, 'nearby', /<\/section>/);
    if (near && !nearby) errors.push('「附近」頁沒有 #nearby');
    if (near && !isSpa && !/<section class="no-js-only" id="nearby-nojs">[\s\S]*?channels\//.test(near)) errors.push('「附近」頁少了沒有 JavaScript 時的替代內容（#nearby-nojs）');
    if (!isSpa && !/<nav id="site-nav"[\s\S]*?<a href="[^"]*" aria-current="page">附近<\/a>/.test(near)) errors.push('「附近」頁的主選單沒有標出目前位置');
    if (nearby && nearby.includes('id="n-only"') !== /<body[^>]* data-promos="1"/.test(readFileSync(join(dist, 'index.html'), 'utf8'))) errors.push('「附近」頁的「只看有活動的」（#n-only）要和店家活動的總開關一致');
    // 直接看得到的短版隱私說明：方格、底圖業者會收到 IP；完整的說法收在同一區塊的「了解詳情」
    if (nearby) {
      const short = textOf((nearby.match(/<p[^>]* id="n-privacy">([\s\S]*?)<\/p>/) || [])[1] || '');
      for (const w of ['方格', ...(tiles ? ['IP', '還沒選過時', '先問你', '直接載入'] : [])]) if (!short.includes(w)) errors.push(`「附近」頁的短版隱私說明（#n-privacy）必須提到「${w}」`);
      const full = textOf((nearby.match(/<details[^>]* id="n-privacy-more">([\s\S]*?)<\/details>/) || [])[1] || '');
      for (const w of ['不會把座標傳到任何伺服器', '本站主機看得出你在哪一個約', '不會寫進瀏覽器的儲存空間', '本站的代管商因此可能從連線紀錄', ...(tiles ? [tiles.provider, '對方的伺服器會收到你的 IP 位址', '還沒選過時，定位後載入前會先問你；選地區、示範或點地圖時會直接載入'] : [])]) if (!full.includes(w)) errors.push(`「附近」頁的「了解詳情」（#n-privacy-more）必須有「${w}」`);
    }
    // 在代管平台上建置（要上線的）而有定位功能，就要有聯絡管道；示範資料另有規則擋
    if (nearby && idx.fixture !== true && (process.env.VERCEL || process.env.CF_PAGES) && /\bdata-contact=""/.test((near.match(/<section[^>]*\bid="nearby"[^>]*>/) || [''])[0])) errors.push('有「附近」頁但沒有聯絡管道（data-contact 是空的）：請設定 CONTACT_URL 或 REPO_URL');
    if (typeof idx.license !== 'string') errors.push('data/geo/index.json 缺少 license 欄位');
    if (idx.fixture === true) {
      if (!textOf(nearby).includes('示範用的虛構店點')) errors.push('示範資料的「附近」頁 #nearby 必須標示「示範用的虛構店點」');
      if (textOf(nearby).includes('© OpenStreetMap 貢獻者，依')) errors.push('示範資料不可以掛 OpenStreetMap 的店點出處');
      if (site.from !== 'default') errors.push('這是示範用的虛構店點（fixture），不能用正式網址建置上線');
    } else {
      if (idx.license !== 'ODbL-1.0') errors.push('data/geo/index.json 的 license 必須是 ODbL-1.0');
      if (!nearby.includes('href="https://www.openstreetmap.org/copyright"')) errors.push('「附近」頁 #nearby 必須有連到 https://www.openstreetmap.org/copyright 的出處連結');
    }
    // 圖磚來源的稱呼：告訴使用者「載入底圖時資料交給誰」的句子，要用設定檔的 tiles.name（換了供應者，不能留著上一家的名字）
    if (tiles && nearby) {
      const inner = (re) => textOf((nearby.match(re) || [])[1] || '');
      const spots = [['常駐短說明（#n-privacy-tiles）', /<span id="n-privacy-tiles">([\s\S]*?)<\/span>/], ['底圖詢問（#n-tiles-ask-t）', /<p id="n-tiles-ask-t">([\s\S]*?)<\/p>/],
        ['底圖勾選框的標籤（label.n-tiles）', /<label class="n-tiles">([\s\S]*?)<\/label>/], ['勾選框旁的說明（#n-tiles-note）', /<p[^>]* id="n-tiles-note">([\s\S]*?)<\/p>/]];
      for (const [label, re] of spots) {
        const t = inner(re);
        if (!t.includes(tiles.name)) errors.push(`「附近」頁 #nearby 的${label}必須寫出圖磚來源「${tiles.name}」（map.config.json 的 tiles.name）`);
        else if (!tiles.name.includes('OpenStreetMap') && t.includes('OpenStreetMap')) errors.push(`「附近」頁 #nearby 的${label}寫的是 OpenStreetMap，但設定的圖磚來源是「${tiles.name}」`);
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
// 沒有店點資料的建置：不可以留下「附近」頁或它的入口
if (!hasGeo && (pageHtml('nearby/') || /\sid="nearby(?:-entry)?"/.test(pageHtml('')))) errors.push('沒有店點資料，卻有「附近」頁或首頁的入口');
// 單頁版：# 是路由，內文裡連到路由的要真的有那一頁
if (isSpa && existsSync(join(dist, 'data/pages'))) {
  const routes = new Set(['home']);
  const mains = [];
  for (const f of readdirSync(join(dist, 'data/pages'))) try { for (const p of JSON.parse(readFileSync(join(dist, 'data/pages', f), 'utf8'))) { if (p.path) routes.add(p.path.split('/').filter(Boolean).join('--')); mains.push([p.path || '首頁', String(p.main || '')]); } } catch { /* 格式另外檢查 */ }
  mains.push(['index.html', readFileSync(join(dist, 'index.html'), 'utf8')]);
  const bad = new Set();
  for (const [name, html] of mains) {
    const here = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of html.matchAll(/<a\b[^>]*\shref="#([^"]*)"/g)) if (m[1] && !routes.has(m[1]) && !here.has(m[1])) bad.add(`${name}：#${m[1]}`);
  }
  if (bad.size) errors.push(`單頁版的連結沒有對應的頁面：${[...bad].slice(0, 5).join('、')}`);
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
// 店家活動：開關看首頁的 <body data-promos="1">。開著時檢查卡片與各區塊；關著時確認什麼都沒有輸出
{
  for (const f of ['assets/promos.js', 'assets/promo-core.js', 'assets/promo-text.js', 'assets/promo-render.js']) if (!existsSync(join(dist, f))) errors.push(`缺少 ${f}`);
  const read = (f) => { try { return readFileSync(join(dist, f), 'utf8'); } catch { return ''; } };
  const on = /<body[^>]* data-promos="1"/.test(read('index.html'));
  // 所有頁面的內文：HTML 檔，加上單頁版放在 data/pages/*.json 裡的各頁
  const docs = files.map((f) => [f.slice(dist.length + 1), readFileSync(f, 'utf8')]);
  if (isSpa && existsSync(join(dist, 'data/pages'))) {
    for (const f of readdirSync(join(dist, 'data/pages'))) {
      try { for (const p of JSON.parse(read(`data/pages/${f}`))) docs.push([`data/pages/${f}（${p.path}）`, String(p.main || '')]); } catch { errors.push(`data/pages/${f} 不是合法的 JSON`); }
    }
  }
  for (const f of files) {
    const has = /<body[^>]* data-promos=/.test(readFileSync(f, 'utf8'));
    if (has !== on) { errors.push(`${f.slice(dist.length + 1)}：<body> 的 data-promos 和首頁不一致`); break; }
  }
  const promoPage = pageHtml('promos/');
  if (!on) {
    if (existsSync(join(dist, 'promos')) || promoPage) errors.push('店家活動關著，卻有店家活動頁（promos/）');
    if (existsSync(join(dist, 'data/promos.json'))) errors.push('店家活動關著，卻有 data/promos.json');
    for (const [name, html] of docs) {
      const hit = ['class="p-card"', 'id="home-promos"', 'id="promos"', 'data-p-brand', 'data-p-nojs'].filter((w) => html.includes(w));
      if (hit.length) { errors.push(`${name}：店家活動關著，卻輸出了 ${hit.join('、')}`); break; }
    }
  } else {
    const PT = PROMO_TEXT;
    let cfg = null;
    try { cfg = loadPromoConfig(root, process.env); } catch (e) { errors.push(e.message); }
    if (!cfg) errors.push('店家活動開著，但讀不到設定檔（promos.config.json）');
    let pub = null;
    try { pub = JSON.parse(read('data/promos.json')); } catch { /* 下面回報 */ }
    if (!pub || pub.kind !== 'promos' || !Array.isArray(pub.brands) || !Array.isArray(pub.promos)) errors.push('店家活動開著，但 data/promos.json 不存在或格式不對');
    if (!promoPage) errors.push('店家活動開著，但沒有店家活動頁（promos/）');
    try { if (Object.hasOwn(JSON.parse(read('data/site-data.json')), 'promos')) errors.push('data/site-data.json 不該有 promos（店家活動另外放在 data/promos.json）'); } catch { /* 上面已經檢查過檔案在不在 */ }

    // 送到瀏覽器的資料不帶官方原文與整理過程的欄位
    for (const p of pub?.promos || []) {
      const extra = [...Object.keys(p.period || {}).filter((k) => !['basis', 'hasAlt'].includes(k)).map((k) => `period.${k}`),
        ...Object.keys(p.source || {}).filter((k) => !['url', 'method', 'verifiedAt', 'confidence'].includes(k)).map((k) => `source.${k}`),
        ...['hold', 'withdrawnAt', 'supersedes', 'sourceKey'].filter((k) => Object.hasOwn(p, k))];
      if (extra.length) { errors.push(`data/promos.json 的 ${p.id} 帶了不該公開的欄位：${extra.join('、')}`); break; }
    }
    // 官方的原文（完整的引句、12 個字以上的標題）不得出現在任何頁面或資料檔。原文在合併結果裡，讀得到才檢查
    let merged = null;
    try { merged = JSON.parse(readFileSync(join(resolve(root, process.env.DATA_DIR || 'data'), 'site/promos.json'), 'utf8')); } catch { warnings.push('讀不到合併結果（data/site/promos.json），略過「官方原文不外流」的檢查'); }
    const escHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const secret = (merged?.promos || []).flatMap((p) => [p.source?.quote, [...String(p.source?.title || '')].length >= 12 ? p.source.title : null]
      .filter((t) => typeof t === 'string' && t.trim()).map((t) => [p.id, t]));
    const haystacks = [...docs, ['data/promos.json', read('data/promos.json')]];
    outer: for (const [id, t] of secret) {
      for (const [name, body] of haystacks) if (body.includes(t) || body.includes(escHtml(t)) || body.includes(JSON.stringify(t).slice(1, -1))) { errors.push(`${name}：出現了 ${id} 的官方原文（標題或引句不得照登）`); break outer; }
    }

    // 每一張卡片
    let cards = 0;
    const cardErrors = [];
    for (const [name, html] of docs) {
      for (const m of html.matchAll(/<article class="p-card"[\s\S]*?<\/article>/g)) {
        cards++;
        const ch = (m[0].match(/\sdata-ch="([^"]*)"/) || [])[1] || '';
        const id = (m[0].match(/\sid="([^"]*)"/) || [])[1] || '？';
        const brand = promoBrand(cfg, ch);
        const bad = checkPromoCard(m[0], { hosts: brand?.hosts || [] });
        if (!brand) bad.push(`設定檔裡沒有 ${ch || '（空的 data-ch）'} 這個品牌`);
        // 和資料逐張比對：條件一條不少、一字不差，短標、付款限制與怎麼買才算都要和資料相同。
        // checkPromoCard() 只看卡片自己前後一致，同時少一條條件、少一個條件數時看不出來
        const rec = pub?.promos?.find((p) => id.endsWith(`-${p.id}`) || id === p.id);
        if (rec) bad.push(...promoCardVsRecord(m[0], rec)); else bad.push('data/promos.json 裡沒有這一筆');
        // 信心不是「高」的（圖片來源另有自己的標示）：卡片一定有說明，收合時也有短標
        if (rec && rec.source.confidence !== 'high' && !/<span class="p-tag">[^<]+<\/span>/.test(m[0])) bad.push('資料的信心不是「高」，收合時卻沒有短標（.p-tag）');
        for (const b of bad) cardErrors.push(`${name}：活動卡片 ${id}：${b}`);
      }
    }
    errors.push(...cardErrors.slice(0, 20));
    if (cardErrors.length > 20) errors.push(`（活動卡片另有 ${cardErrors.length - 20} 個問題）`);

    // 品牌區塊：開著的品牌有三段預先印好的說明（收起用的那段帶官方入口連結）；其餘狀態沒有卡片、有官方入口連結
    const link = /<a\b[^>]*\shref="https:\/\/[^"]+"/;
    for (const [name, html] of docs) {
      for (const m of html.matchAll(/<section\b([^>]*\sdata-p-brand\b[^>]*)>([\s\S]*?)<\/section>/g)) {
        const state = (m[1].match(/\sdata-state="([^"]*)"/) || [])[1] || '';
        const ch = (m[1].match(/\sdata-ch="([^"]*)"/) || [])[1] || '？';
        const at = `${name}：${ch} 的店家活動區塊`;
        const para = (cls) => (m[2].match(new RegExp(`<p class="${cls}"[^>]*>[\\s\\S]*?</p>`)) || [''])[0];
        if (/<img\b|<noscript\b/i.test(m[2])) errors.push(`${at}不得有圖片或 <noscript>`);
        if (!['ok', 'suspect', 'review', 'stale', 'paused', 'off'].includes(state)) errors.push(`${at}的 data-state 不是認得的值`);
        for (const k of ['data-reconciled', 'data-aging', 'data-hide', 'data-note-days', 'data-hide-days']) if (!new RegExp(`\\s${k}="`).test(m[1])) errors.push(`${at}少了 ${k}`);
        if (state === 'ok' || state === 'suspect') {
          for (const cls of ['p-aging', 'p-stale', 'p-suspect']) if (!para(cls)) errors.push(`${at}少了預先印好的說明 .${cls}`);
          if (para('p-stale') && !link.test(para('p-stale'))) errors.push(`${at}的收起說明（.p-stale）沒有官方入口連結`);
          if (para('p-stale') && !/^<p class="p-stale" hidden>/.test(para('p-stale'))) errors.push(`${at}還沒收起，.p-stale 必須帶 hidden`);
        } else {
          if (m[2].includes('class="p-card"')) errors.push(`${at}的狀態是 ${state}，不該有活動卡片`);
          if (!link.test(m[2])) errors.push(`${at}沒有官方入口連結`);
        }
      }
      // 有卡片的頁面一定有「程式沒有執行時」的說明：一般元素、沒有 hidden、不在 <noscript> 裡
      if (html.includes('class="p-card"')) {
        if (!/<p class="p-nojs" data-p-nojs>/.test(html)) errors.push(`${name}：有活動卡片，卻沒有預設看得見的說明（[data-p-nojs]）`);
        if (/<noscript>(?:(?!<\/noscript>)[\s\S])*data-p-nojs/.test(html)) errors.push(`${name}：[data-p-nojs] 不可以放在 <noscript> 裡`);
      }
      // 首頁區塊：整段與每張卡片預設都是隱藏的，而且沒有限定付款方式或還沒複核的卡片
      const home = (html.match(/<section id="home-promos"[^>]*>[\s\S]*?<\/section>/) || [''])[0];
      if (home) {
        if (!/^<section id="home-promos"[^>]*\shidden>/.test(home)) errors.push(`${name}：#home-promos 在靜態頁必須是隱藏的`);
        if (!home.includes('data-p-nojs')) errors.push(`${name}：#home-promos 少了 [data-p-nojs]`);
        for (const c of home.matchAll(/<article class="p-card"[^>]*>/g)) {
          const id = (c[0].match(/\sid="([^"]*)"/) || [])[1];
          if (/\sdata-pay="1"/.test(c[0])) errors.push(`${name}：#home-promos 不得有限定付款方式的卡片（${id}）`);
          if (/\sdata-confirmed="0"/.test(c[0])) errors.push(`${name}：#home-promos 不得有還沒複核的卡片（${id}）`);
          if (!/\shidden>$/.test(c[0])) errors.push(`${name}：#home-promos 的卡片在靜態頁必須帶 hidden（${id}）`);
          // 首頁把不同品牌混在一起，上面沒有品牌小標：每張卡片的標題都要有通路名，不然看不出是哪一家的活動
          const shop = (home.slice(c.index, home.indexOf('</article>', c.index)).match(/<h[2-6] class="p-title"[^>]*><span class="p-shop">([^<]*)<\/span>/) || [])[1];
          const ch = (c[0].match(/\sdata-ch="([^"]*)"/) || [])[1];
          const want = pub?.brands?.find((b) => b.channel === ch)?.name;
          if (!shop || (want && promoUnescape(shop) !== want)) errors.push(`${name}：#home-promos 的卡片標題沒有寫通路名（${id}）`);
          if (!/\sdata-reconciled="\d{4}-\d{2}-\d{2}"/.test(c[0]) || !/\sdata-state="ok"/.test(c[0])) errors.push(`${name}：#home-promos 的卡片要帶所屬品牌的對照日與狀態（${id}）`);
        }
      }
    }

    // 首頁：沒有 JavaScript 也看得到的提醒句、品牌格（不印會過期的項數）與「看全部」，都在隱藏的那一段外面
    const homeHtml = pageHtml('');
    const outside = homeHtml.replace(/<section id="home-promos"[^>]*>[\s\S]*?<\/section>/, '');
    if (!/<section id="home-promos"/.test(homeHtml)) errors.push('首頁少了 #home-promos');
    if (!textOf(outside).includes(PT.home.note)) errors.push('首頁少了 H1 下面的提醒句（#p-today）');
    if (!/<p id="home-promos-all"><a [^>]*href="[^"]*promos[^"]*"/.test(outside)) errors.push('首頁少了「看全部店家活動」的連結（#home-promos-all）');
    for (const m of outside.matchAll(/<small data-p-tile="[^"]*">([^<]*)<\/small>/g)) if (/\d/.test(m[1])) { errors.push('首頁的品牌格在靜態頁不可以印數字（由瀏覽器端依當天日期填）'); break; }
    // 有活動的品牌頁：活動要在排行前面，而且有直接跳到排行的頁內連結
    for (const b of pub?.brands || []) {
      const html = pageHtml(`channels/${b.channel}/`);
      const at = html.indexOf('<section id="promos"');
      if (at < 0) { errors.push(`channels/${b.channel}/：少了店家活動的段落（#promos）`); continue; }
      if (at > html.indexOf('id="r-cards"')) errors.push(`channels/${b.channel}/：店家活動要在信用卡排行前面`);
      if (html.includes('class="p-card"') && !/<nav class="p-jump"[\s\S]*?<a href="#r-cards">[\s\S]*?<\/nav>/.test(html)) errors.push(`channels/${b.channel}/：少了跳到信用卡排行的頁內連結`);
    }

    // 店家活動頁：收錄範圍一品牌一列、兩句聲明、每個品牌最多列幾項跟著設定值
    if (promoPage) {
      const text = textOf(promoPage);
      const coverage = (promoPage.match(/<section id="promo-coverage">[\s\S]*?<\/section>/) || [''])[0];
      const rows = [...coverage.matchAll(/<tr><th scope="row">[\s\S]*?<\/tr>/g)].map((m) => m[0]);
      // 一個品牌一列：和送到瀏覽器的資料一致，而且都是設定檔裡的品牌。設定檔比合併結果多出品牌（合併之後才加的）只提醒，重新合併就會補上
      if (pub && rows.length !== pub.brands.length) errors.push(`promos/：收錄範圍有 ${rows.length} 列，data/promos.json 有 ${pub.brands.length} 個品牌`);
      for (const b of pub?.brands || []) if (cfg && !promoBrand(cfg, b.channel)) errors.push(`promos/：收錄範圍列了設定檔裡沒有的品牌 ${b.channel}`);
      if (cfg && pub && cfg.brands.length !== pub.brands.length) warnings.push(`店家活動：設定檔有 ${cfg.brands.length} 個品牌，合併結果有 ${pub.brands.length} 個（合併之後改過設定？重新合併後收錄範圍才會一致）`);
      for (const r of rows) if (!link.test(r)) { errors.push('promos/：收錄範圍有一列沒有官方入口連結'); break; }
      const offRows = rows.filter((r) => Object.values(PT.offReason).some((reason) => r.includes(reason))).length;
      if (pub && offRows !== pub.brands.filter((b) => b.state === 'off').length) errors.push('promos/：收錄範圍裡不收錄的品牌，每一列都要寫原因');
      if (!promoPage.includes('id="p-intro"') || !textOf((promoPage.match(/<p id="p-intro">[\s\S]*?<\/p>/) || [''])[0]).includes('沒有合作或贊助關係')) errors.push('promos/：#p-intro 必須寫明「沒有合作或贊助關係」');
      for (const w of ['沒收錄不代表沒有活動', '不代表品牌同意或和本站有任何合作']) if (!textOf(coverage).includes(w)) errors.push(`promos/：收錄範圍必須有「${w}」`);
      if (pub && !textOf(coverage).includes(promoFill(PT.coverage.scope, { perBrand: pub.perBrandPublished }))) errors.push('promos/：收錄範圍的「每個品牌最多列幾項」和設定值不一致');
      if (cfg && pub && cfg.limits?.perBrandPublished !== pub.perBrandPublished) warnings.push(`店家活動：每個品牌最多列幾項，合併結果是 ${pub.perBrandPublished}，設定檔是 ${cfg.limits?.perBrandPublished}（合併之後改過設定？）`);
      // 沒有收錄的品牌：併成一段、直接看得到（不在收合區裡），每一個都有原因、官方入口與原本的錨點；其餘品牌一定有自己的區塊
      const off = (promoPage.match(/<section id="p-off">[\s\S]*?<\/section>/) || [''])[0];
      if (off && promoPage.slice(0, promoPage.indexOf(off)).lastIndexOf('<details') > promoPage.slice(0, promoPage.indexOf(off)).lastIndexOf('</details>')) errors.push('promos/：沒有收錄的品牌（#p-off）不可以放在收合區裡');
      for (const b of pub?.brands || []) {
        if (b.state !== 'off') { if (!new RegExp(`<section class="p-brand" id="p-b-${b.channel}"[^>]*\\sdata-p-brand`).test(promoPage)) errors.push(`promos/：少了 ${b.channel} 的品牌區塊`); continue; }
        const row = [...off.matchAll(/<li data-off="([^"]*)">([\s\S]*?)<\/li>/g)].find((m) => m[2].includes(`id="p-b-${b.channel}"`));
        if (!row) errors.push(`promos/：沒有收錄的 ${b.channel} 不在「直接看官網」那一段（#p-off）`);
        else if (!PT.offList.reason[row[1]] || !row[2].includes(PT.offList.reason[row[1]]) || !new RegExp(`<a id="p-b-${b.channel}" href="https://`).test(row[2])) errors.push(`promos/：沒有收錄的 ${b.channel} 少了原因或官方入口連結`);
      }
      if (off && !textOf(off).includes('不代表沒有活動')) errors.push('promos/：#p-off 必須寫明沒有收錄不代表沒有活動');
      if (!textOf((promoPage.match(/<p id="p-caveat"[^>]*>[\s\S]*?<\/p>/) || [''])[0]).includes('不代表沒有限制')) errors.push('promos/：#p-caveat 必須提醒沒標出限制不代表沒有限制');
      for (const id of ['p-caveat', 'p-asof', 'p-list', 'p-filter', 'p-f-all', 'p-f-today', 'p-f-bogo', 'p-f-soon', 'p-f-reset', 'p-brands', 'p-status', 'p-more', 'promo-method']) if (!promoPage.includes(`id="${id}"`)) errors.push(`promos/：少了 #${id}`);
      if (!promoPage.includes(`>${PT.page.filterToday}<span class="sr">${PT.page.filterTodayRest}</span>`)) errors.push(`promos/：篩選鈕的文字必須是「${PT.page.filterToday}」，並給螢幕閱讀器「${PT.page.filterTodayRest}」`);
      if (text.includes('不限付款方式')) errors.push('promos/：不得出現「不限付款方式」（這一頁有限定付款方式的活動）');
    }
    if (isSpa && !existsSync(join(dist, 'data/pages/promos.json'))) errors.push('單頁版缺少 data/pages/promos.json');
    if (!textOf(pageHtml('about/')).includes(PT.about.lead)) errors.push('關於頁必須有店家活動怎麼保持最新的那一項');

    // 固定文案：「不限付款方式」只能出現在首頁區塊的說明（那一段保證沒有限定付款方式的卡片）；說和付款方式無關的句子要帶「多數」
    for (const [key, t] of promoTextEntries()) {
      if (t.includes('不限付款方式') && key !== 'PROMO_TEXT.home.lead') errors.push(`${key}：「不限付款方式」只能出現在首頁區塊的說明`);
      for (const sentence of t.split(/[。；]/)) if (/(付款|支付|哪張卡)[^。；]*無關/.test(sentence) && !sentence.includes('多數')) errors.push(`${key}：說和付款方式無關的句子必須帶「多數」`);
    }
    if (!cards && pub?.promos?.length) errors.push('data/promos.json 有活動，頁面上卻沒有任何活動卡片');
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
  if (hasGeo && locs.length && !locs.some((u) => /\/nearby\/(?:index\.html)?$/.test(u))) errors.push('有店點資料，但 sitemap.xml 沒有「附近」頁（nearby/）');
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
}
