#!/usr/bin/env node
// 店家活動的渲染預檢：不用建置，直接把目錄檔裡每一筆「未保留、未下架」的紀錄畫成卡片檢查一遍。
//
// 為什麼要有這一步：某筆紀錄今天還沒到上架的日子（或還排不進每個品牌的上限），建置時不會被畫出來；
// 等到幾天後第一次被畫出來才發現畫壞了，就來不及了。所以在合併之前，先用幾個日期各畫一次：
// 今天、加 1 天、加 7 天、加 15 天、這筆的起始日、這筆的最後適用日；已複核與還沒複核兩種狀態都畫，
// 再加一次靜態頁的畫法（不帶日期）。每一張都交給 check-dist.mjs 的 checkPromoCard() 檢查。
//
// 用法：node scripts/promo-render-check.mjs [目錄或檔案…]
//   沒給參數時讀 <DATA_DIR 或 data>/catalog/promos-*.json；給目錄時讀裡面的 promos-*.json。
//   環境變數：BUILD_DATE=YYYY-MM-DD（把哪一天當成今天）、PROMO_CONFIG（測試用的設定檔）、DATA_DIR。
// 條件裡寫了「限實體門市」這類話、howLimit 卻空著的，只印提醒，不算錯誤（卡片收合時程式會自己補上那一小句）。
// 有任何一張畫不出來或檢查不過就以代碼 1 結束，並指出是哪一筆、哪一天。
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPromoCard } from './check-dist.mjs';
import { loadPromoConfig, promoBrand } from './promo-config.mjs';
import { promoCard, promoCardProblem, placeLimitInConditions } from '../src/assets/promo-render.js';
import { isDate, addDays, effectiveUntil, NO_DAY } from '../src/assets/promo-core.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const todayTaipei = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const TODAY = process.env.BUILD_DATE || todayTaipei();
if (!isDate(TODAY)) { console.error(`BUILD_DATE 必須是 YYYY-MM-DD：${TODAY}`); process.exit(1); }

const isCatalog = (f) => /^promos-[a-z0-9-]+\.json$/.test(basename(f));
const inDir = (d) => (existsSync(d) ? readdirSync(d).filter(isCatalog).sort().map((f) => join(d, f)) : []);
const args = process.argv.slice(2);
const files = args.length
  ? args.flatMap((a) => { const p = resolve(a); return existsSync(p) && statSync(p).isDirectory() ? inDir(p) : [p]; })
  : inDir(join(resolve(root, process.env.DATA_DIR || 'data'), 'catalog'));
if (!files.length) { console.log('渲染預檢：沒有店家活動的目錄檔（promos-*.json），略過'); process.exit(0); }

const errors = [];
const hints = []; // 不擋合併的提醒
let cfg = null;
try { cfg = loadPromoConfig(root, process.env); } catch (e) { errors.push(e.message); }
if (!cfg && !errors.length) errors.push('讀不到店家活動的設定檔（promos.config.json），沒辦法核對連結的主機');
let names = new Map();
try { names = new Map(JSON.parse(readFileSync(join(root, 'data/channels.json'), 'utf8')).channels.map((c) => [c.id, c.name])); } catch { /* 讀不到就用通路代號當名稱，不影響檢查 */ }

let records = 0;
let renders = 0;
for (const file of files) {
  const label = basename(file);
  let doc;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { errors.push(`${label}：讀不到或不是合法的 JSON（${e.message}）`); continue; }
  if (!doc || doc.kind !== 'promos' || typeof doc.channelId !== 'string' || !Array.isArray(doc.promos)) { errors.push(`${label}：不是店家活動的目錄檔（要有 kind: "promos"、channelId、promos）`); continue; }
  const brand = promoBrand(cfg, doc.channelId);
  if (cfg && !brand) errors.push(`${label}：設定檔裡沒有 ${doc.channelId} 這個品牌`);
  const brandName = names.get(doc.channelId) || doc.channelId;
  for (const raw of doc.promos) {
    // 保留中與已下架的不會上架，也就不會被畫出來
    if (!raw || raw.hold || raw.withdrawnAt) continue;
    records++;
    const id = typeof raw.id === 'string' ? raw.id : '（沒有 id）';
    const eff = effectiveUntil(raw);
    const days = [...new Set([TODAY, addDays(TODAY, 1), addDays(TODAY, 7), addDays(TODAY, 15), raw.validFrom, eff].filter((d) => isDate(d) && d !== NO_DAY))];
    const span = `起始日 ${isDate(raw.validFrom) ? raw.validFrom : '沒有'}、最後適用日 ${isDate(eff) && eff !== NO_DAY ? eff : '沒有'}`;
    const why = promoCardProblem({ ...raw, channelId: doc.channelId });
    if (why) { errors.push(`${label}：${id}（${span}）：畫不出卡片：${why}`); continue; }
    const place = placeLimitInConditions(raw);
    if (place) hints.push(`${label}：${id}：條件裡寫了「${place}」，howLimit 卻是空的，請補進 howLimit`);
    const seen = new Set();
    for (const confirmed of [true, false]) {
      const rec = { ...raw, channelId: doc.channelId, confirmed };
      for (const day of [null, ...days]) {
        renders++;
        const at = `${label}：${id}（${day ? `${day} 當天` : '靜態頁'}；${span}）`;
        let html = '';
        try { html = promoCard(rec, { idPrefix: 'p-', heading: 'h3', brandName, today: day }); } catch (e) { errors.push(`${at}：渲染時出錯：${e.message}`); continue; }
        if (!html) { errors.push(`${at}：畫不出卡片`); continue; }
        for (const bad of checkPromoCard(html, { hosts: brand?.hosts, static: day === null })) {
          // 同一筆的同一個問題只報第一次出現的那一天
          if (seen.has(bad)) continue;
          seen.add(bad);
          errors.push(`${at}：${bad}`);
        }
      }
    }
  }
}

console.log(`渲染預檢（以 ${TODAY} 為今天）：${files.length} 個檔、${records} 筆未保留未下架的紀錄、畫了 ${renders} 張卡片：${errors.length ? `${errors.length} 個問題` : '全部通過'}`);
if (hints.length) console.log(hints.map((h) => `提醒：${h}`).join('\n'));
if (errors.length) { console.log(errors.slice(0, 40).join('\n')); process.exit(1); }
