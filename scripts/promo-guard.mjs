#!/usr/bin/env node
// 省錢羅盤｜店家活動進自動合併前的護欄（G1 到 G12）。
// 資料的合併請求會自動合併，所以在檢查裡多一道「和主線比」的關卡：一次新增太多、大量消失、
// 把已上架的期間改寬、沒有經過核對就改期間、動到站主的緊急開關，都會被擋下，合併請求留著等人看。
// 規格的 G 表以外另外多擋三件事（都併在既有的編號下，說明見 docs/DATA_SCHEMA.md）：
// 圖片來源的複核次數憑空變大（G9）、解除保留卻沒有當天重讀（G9）、已上架的紀錄改了任何看得到的欄位卻沒有當天重讀（G3）。
//
// 用法：node scripts/promo-guard.mjs --base=<git ref> [--root=<專案資料夾>]
//   --base  比較基準。資料合併請求的檢查用 HEAD^1（取出的是合併提交，第一個上代就是它對應的主線）；
//           本機用 origin/main（預設）。實際比較的是「基準與 HEAD 的共同祖先」到工作目錄，
//           所以本機分支落後主線時，主線後來的提交不會被當成這次的變更。
//   --root  專案資料夾（測試用），預設是這支程式所在的專案。
// 結束碼：0 通過、1 擋下。擋下時每一行訊息的開頭是規則編號與品牌，例如「G2 [starbucks] …」；
// 指不出品牌的寫「[全站]」。G0 表示護欄自己無法完成檢查（讀不到基準、檔案壞掉），一樣算擋下。
//
// 「今天」一律指合併請求狀態檔的 run.date，不讀時鐘（重跑較早的檢查不會因為日期變了而誤判）；
// 唯一讀時鐘的是 G6 的「狀態檔不得有晚於今天的日期」（有設 BUILD_DATE 時用它，測試用）。
// 設定檔讀基準那一版的 promos.config.json：合併請求不能靠改設定放寬自己的上限。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPromoConfig, validatePromoConfig, validatePromoState, emptyPromoState, promoBrand, promoAttestHash } from './promo-config.mjs';
import { promoIdInfo } from './validate-research.mjs';
import { effectiveUntil, addDays, daysBetween, isDate } from '../src/assets/promo-core.js';

const PROMO_FILE = /^data\/catalog\/promos-([a-z0-9][a-z0-9-]*)\.json$/;
const STATE_FILE = 'data/promo-state.json';
const CONFIG_FILE = 'promos.config.json';
/** 店家活動的合併請求可以動的檔。 */
const allowed = (f) => PROMO_FILE.test(f) || f === STATE_FILE;
/** 一次新增的上限（以公告計）：單一品牌、全部品牌合計。每日流程自己的上限比這裡小，正常情況碰不到。 */
export const GUARD_NEW_PER_BRAND = 10;
export const GUARD_NEW_TOTAL = 20;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
const urlsOf = (p) => [p?.source?.url, p?.source?.image, p?.storeScope?.listUrl].filter((u) => typeof u === 'string' && u);
/** 陣列 a 是不是 b 的子集。null 表示「每天都適用」：從 null 變成陣列是變嚴，從陣列變回 null 是變寬。 */
const subsetOf = (a, b) => b === null || b === undefined || (Array.isArray(a) && Array.isArray(b) && a.every((x) => b.includes(x)));
/** title、summary、items 裡出現的每一個數字（價格、折數、件數），排序後串起來比。 */
const numbersOf = (p) => [...new Set([p?.title, p?.summary, ...(Array.isArray(p?.items) ? p.items : [])].flatMap((t) => String(t ?? '').normalize('NFKC').match(/\d+(?:[.,]\d+)*/g) || []))].sort().join(' ');
/** 畫面上看得到、期間以外的欄位（G3 用）；和 promo-config.mjs 的 promoAttestHash 納入的是同一批。 */
const SHOWN = ['title', 'summary', 'items', 'mechanic', 'conditions', 'payLimit', 'needsMembership', 'memberNote', 'timeText', 'howLimit', 'storeScope'];
const SHOWN_SOURCE = ['url', 'method', 'confidence', 'quote'];
/**
 * 已上架的紀錄改了哪些看得到的欄位（G3 用）。條件少一條、門市說明換一句、付款限制換一張卡，都可能讓人白跑一趟，
 * 所以不分變寬或變嚴，只要改了就要當天重讀過。放寬的幾種另外寫清楚，訊息比較好懂。回傳說明文字的陣列。
 */
function shownChanges(old, p) {
  const out = [];
  for (const k of ['payLimit', 'memberNote', 'timeText', 'howLimit']) if (typeof old[k] === 'string' && old[k] && (p[k] === null || p[k] === undefined || p[k] === '')) out.push(`${k} 從有值變成空的`);
  if (old.needsMembership === true && p.needsMembership !== true) out.push(`needsMembership 從 true 改成 ${p.needsMembership}`);
  const narrow = (t) => t === 'excludes' || t === 'listed';
  if (narrow(old.storeScope?.type) && !narrow(p.storeScope?.type)) out.push(`storeScope.type 從 ${old.storeScope.type} 改成 ${p.storeScope?.type}`);
  if (Array.isArray(old.conditions) && old.conditions.length && !(Array.isArray(p.conditions) && p.conditions.length)) out.push('conditions 整個清空');
  if (numbersOf(old) !== numbersOf(p)) out.push('title、summary、items 裡的數字有變動');
  const fields = [...SHOWN.filter((k) => !same(old[k] ?? null, p[k] ?? null)), ...SHOWN_SOURCE.filter((k) => !same(old.source?.[k] ?? null, p.source?.[k] ?? null)).map((k) => `source.${k}`),
    ...(same(old.period ?? null, p.period ?? null) ? [] : ['period'])];
  if (fields.length) out.push(`改了 ${fields.join('、')}`);
  return out;
}

/**
 * 護欄本體（純函式，不碰 git 與檔案）。
 *   config：promos.config.json 的內容
 *   base、head：{ state, files }。state 是狀態檔的內容（主線沒有這個檔時給 null），files 是 { 通路 id: 活動紀錄陣列 }
 *   committed：共同祖先到 HEAD 之間改到的檔；uncommitted：還沒提交的變更（含沒有追蹤的新檔）
 *   today：台灣日期（只給 G6 用）
 * 回傳 { touched, violations: [{ rule, brand, msg }], stats }。touched 是 false 表示這次沒有動到店家活動，全部規則直接通過。
 */
export function guardCheck({ config, base, head, committed = [], uncommitted = [], today }) {
  const violations = [];
  const add = (rule, brand, msg) => violations.push({ rule, brand: brand || '全站', msg });
  const changed = [...new Set([...committed, ...uncommitted])];
  if (!changed.some(allowed)) return { touched: false, violations, stats: null };

  // G12（檔案）：提交裡只能有這兩類檔。還沒提交的 data/site/ 是合併腳本剛產生的輸出，不算（它不該被提交）
  const extra = [...new Set([...committed.filter((f) => !allowed(f)), ...uncommitted.filter((f) => !allowed(f) && !f.startsWith('data/site/'))])];
  if (extra.length) add('G12', null, `變更含店家活動的檔時，整個合併請求只能動 data/catalog/promos-*.json 與 ${STATE_FILE}；多了：${extra.slice(0, 8).join('、')}${extra.length > 8 ? ` 等 ${extra.length} 個` : ''}`);

  const baseState = base.state || emptyPromoState();
  const state = head.state;
  const stateErrors = state ? validatePromoState(state) : [`${STATE_FILE} 不存在`];
  if (stateErrors.length) { add('G0', null, `狀態檔不合格：${stateErrors.slice(0, 5).join('；')}`); return { touched: true, violations, stats: null }; }
  const runDate = state.run ? state.run.date : null;
  if (!isDate(runDate)) { add('G0', null, '狀態檔沒有 run.date：店家活動的變更必須經過 promo-probe --apply 更新狀態檔'); return { touched: true, violations, stats: null }; }
  if (!config) { add('G0', null, `讀不到 ${CONFIG_FILE}，無法檢查`); return { touched: true, violations, stats: null }; }

  const index = (files) => {
    const m = new Map();
    for (const [ch, list] of Object.entries(files || {})) for (const p of list) m.set(p.id, { ch, p });
    return m;
  };
  const B = index(base.files);
  const H = index(head.files);
  const last = (p) => effectiveUntil(p);
  /** 上架紀錄：沒有保留、沒有下架、最後適用日不早於 run.date。不套每品牌的顯示上限。 */
  const listed = (p) => !p.hold && !p.withdrawnAt && (last(p) === null || last(p) >= runDate);
  const seriesOf = (ch, p) => { const i = promoIdInfo(p, ch); return i.ok ? i.series : `${p.sourceKey}|#${p.id}`; };
  const attested = (p) => {
    const a = state.attest[p.id];
    return !!a && a.at === p.source?.verifiedAt && a.h === promoAttestHash(p) && (a.kind === 'image') === (p.source?.method === 'image');
  };
  const prune = config.limits?.pruneAfterDays ?? 14;
  /** 符合每日流程的清理條件：最後適用日或下架日已經過了 pruneAfterDays 天。 */
  const prunable = (p) => (last(p) !== null && daysBetween(last(p), runDate) >= prune) || (isDate(p.withdrawnAt) && daysBetween(p.withdrawnAt, runDate) >= prune);
  const brands = [...new Set([...Object.keys(base.files || {}), ...Object.keys(head.files || {})])].sort();
  const headListed = [...H.values()].filter(({ p }) => listed(p));

  // G1：新增的上架紀錄，以 sourceKey 計（一則公告拆成多筆算一個）
  const fresh = new Map();
  for (const { ch, p } of headListed) {
    const old = B.get(p.id);
    if (old && listed(old.p)) continue;
    if (!fresh.has(ch)) fresh.set(ch, new Set());
    fresh.get(ch).add(p.sourceKey);
  }
  const freshCount = [...fresh].map(([ch, keys]) => [ch, keys.size]).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const [ch, n] of freshCount) if (n > GUARD_NEW_PER_BRAND) add('G1', ch, `一次新增 ${n} 則公告的上架紀錄，超過單一品牌的上限 ${GUARD_NEW_PER_BRAND} 則`);
  const freshTotal = freshCount.reduce((n, [, k]) => n + k, 0);
  if (freshTotal > GUARD_NEW_TOTAL) add('G1', null, `全部品牌合計新增 ${freshTotal} 則公告的上架紀錄，超過上限 ${GUARD_NEW_TOTAL} 則（由多到少：${freshCount.map(([ch, n]) => `${ch} ${n}`).join('、')}）`);

  // G2：大量消失。只看主線上「還會繼續」的上架紀錄：最後適用日在 run.date 當天或隔天的本來就要結束，不計。
  // 唯一不用再等人確認的：主線的狀態檔已經把它列在 vanished（從官網拿掉了），而且主線上這個品牌的 review 是 false。
  // vanished 只能在 review 是 true 的時候寫進去（見下面的 G8），review 又只有人能改回 false，所以走到這裡代表人已經確認過了
  for (const ch of brands) {
    const agreed = new Set(baseState.brands?.[ch]?.review === true ? [] : baseState.brands?.[ch]?.vanished || []);
    const going = (base.files[ch] || []).filter((p) => !agreed.has(p.id) && !p.hold && !p.withdrawnAt && (last(p) === null || last(p) > addDays(runDate, 1)));
    if (going.length < 2) continue;
    const mine = headListed.filter((x) => x.ch === ch);
    const keys = new Set(mine.map(({ p }) => seriesOf(ch, p)));
    // 同一則公告延長或換期（同一個 sourceKey 與短尾還有上架紀錄）不算消失
    const gone = going.filter((p) => !mine.some((x) => x.p.id === p.id) && !keys.has(seriesOf(ch, p)));
    if ((going.length >= 4 && gone.length > going.length / 2) || (going.length <= 3 && gone.length === going.length)) {
      add('G2', ch, `主線上還會繼續的 ${going.length} 筆上架紀錄，這次有 ${gone.length} 筆不再上架（${gone.slice(0, 6).map((p) => p.id).join('、')}${gone.length > 6 ? ' 等' : ''}）；大量消失要先由人確認`);
    }
  }

  for (const [id, { ch, p }] of H) {
    const old = B.get(id) ? B.get(id).p : null;
    const brand = promoBrand(config, ch);
    const touchedRecord = !old || !same(old, p);

    // G3：主線上已上架的 id，期間只能變嚴，不能變寬
    if (old && !old.hold && !old.withdrawnAt) {
      const wider = [];
      if (p.validFrom !== old.validFrom) wider.push(`validFrom 從 ${old.validFrom} 改成 ${p.validFrom}`);
      if (p.period?.basis !== old.period?.basis) wider.push(`period.basis 從 ${old.period?.basis} 改成 ${p.period?.basis}`);
      if (p.ongoing !== old.ongoing) wider.push(`ongoing 從 ${old.ongoing} 改成 ${p.ongoing}`);
      if (old.validUntil !== null && (p.validUntil === null || p.validUntil > old.validUntil)) wider.push(`validUntil 從 ${old.validUntil} 改成 ${p.validUntil}`);
      if (!subsetOf(p.onDates, old.onDates)) wider.push('onDates 不是原來的子集');
      if (!subsetOf(p.weekdays, old.weekdays)) wider.push('weekdays 不是原來的子集');
      if (wider.length) add('G3', ch, `${id}：已上架的紀錄期間只能變嚴（${wider.join('；')}）。延長或更正要把舊的設 withdrawnAt，另外新增一筆修訂尾碼 -r2 的紀錄`);
      else {
        const narrower = p.validUntil !== old.validUntil || !same(p.onDates, old.onDates) || !same(p.weekdays, old.weekdays);
        if (narrower && p.source?.verifiedAt !== runDate) add('G3', ch, `${id}：縮短期間或減少適用日時，source.verifiedAt 必須是 ${runDate}（當天重讀過）`);
      }
      // G3（補充，規格的 G 表沒有列）：畫面上看得到的欄位只要改了，
      // 就和縮短期間同一套要求：當天重讀過，而且有當次的核對憑據。還在保留中、或這次改成下架的不查（不會上架）
      const shown = !p.hold && !p.withdrawnAt ? shownChanges(old, p) : [];
      if (shown.length && !(p.source?.verifiedAt === runDate && attested(p))) add('G3', ch, `${id}：已上架的紀錄改了畫面上看得到的內容（${shown.join('；')}），source.verifiedAt 必須是 ${runDate}（當天重讀過），而且要有當次的核對憑據`);
    }

    // G4：來源換主機，或網址的主機不在白名單內
    if (old && hostOf(old.source?.url) !== hostOf(p.source?.url)) add('G4', ch, `${id}：source.url 換了主機（${hostOf(old.source?.url)} → ${hostOf(p.source?.url)}）`);
    if (touchedRecord) {
      if (!brand || brand.tier !== 'auto') add('G4', ch, `${id}：這個品牌不是設定檔裡自動對照的品牌，不可以新增或修改紀錄`);
      else for (const u of urlsOf(p)) if (!brand.hosts.includes(hostOf(u))) add('G4', ch, `${id}：網址的主機不在這個品牌的 hosts 白名單內（${hostOf(u) || u}）`);
    }

    // G7：查核日不能倒退，第一次看到的日期不能改
    if (old) {
      if (isDate(old.source?.verifiedAt) && !(p.source?.verifiedAt >= old.source.verifiedAt)) add('G7', ch, `${id}：source.verifiedAt 從 ${old.source.verifiedAt} 改成更早的 ${p.source?.verifiedAt}`);
      if (p.firstSeenAt !== old.firstSeenAt) add('G7', ch, `${id}：firstSeenAt 不可以改（${old.firstSeenAt} → ${p.firstSeenAt}）`);
    } else if (p.firstSeenAt !== runDate) {
      // 解除保留時 id 的日期段會重算，firstSeenAt 沿用原本保留中那一筆的
      const fromHeld = (base.files[ch] || []).some((b) => b.hold && b.sourceKey === p.sourceKey && b.firstSeenAt === p.firstSeenAt);
      if (!fromHeld) add('G7', ch, `${id}：新紀錄的 firstSeenAt 必須是 ${runDate}（或沿用主線上同一個 sourceKey 保留中紀錄的日期），現在是 ${p.firstSeenAt}`);
    }

    // G8：站主手動保留的紀錄，自動流程不得設、不得解、不得改
    const manualNow = p.hold?.reason === 'manual';
    const manualOld = old?.hold?.reason === 'manual';
    if (manualNow && !manualOld) add('G8', ch, `${id}：hold.reason 是 manual 的保留只能由站主設定`);
    else if (manualOld && !manualNow) add('G8', ch, `${id}：站主手動保留（manual）的紀錄不得由自動流程解除`);
    else if (manualOld && !same(old, p)) add('G8', ch, `${id}：站主手動保留（manual）的紀錄不得修改`);

    // G9：核對憑據。新的、剛解除保留的、期間欄位或引句或查核日和主線不同的，都要有當次核對留下的憑據
    if (!p.hold) {
      const need = !old || !!old.hold || promoAttestHash(old) !== promoAttestHash(p) || old.source?.verifiedAt !== p.source?.verifiedAt;
      if (need && !attested(p)) add('G9', ch, `${id}：沒有和紀錄現況相符的核對憑據（狀態檔 attest.${id} 的 at 要等於 source.verifiedAt、h 要等於紀錄現況的雜湊）；紀錄要經過 promo-probe --apply 核對，不能手改`);
      // 新上架與解除保留比照 G10 把下架改回上架：一定是當天讀過的。保留期間留在狀態檔裡的舊憑據不能拿來沿用
      else if ((!old || old.hold) && p.source?.verifiedAt !== runDate) add('G9', ch, `${id}：${old ? '解除保留' : '新的紀錄'}時 source.verifiedAt 必須是 ${runDate}（當天重讀過），不能沿用先前的核對憑據`);
    }

    // G10：把下架改回上架
    if (old && old.withdrawnAt && !p.withdrawnAt) {
      const seen = state.seen[ch]?.[p.sourceKey];
      const why = [];
      if (!seen || seen.last !== runDate) why.push(`清單上 ${runDate} 沒有看到這一項（seen.last）`);
      if (p.source?.verifiedAt !== runDate) why.push(`source.verifiedAt 不是 ${runDate}`);
      if (!attested(p)) why.push('沒有相符的核對憑據');
      if (why.length) add('G10', ch, `${id}：withdrawnAt 從 ${old.withdrawnAt} 改回 null，但${why.join('、')}`);
    }

    // G11：延長或更正（有 supersedes 的新紀錄）
    if (!old && p.supersedes) {
      const prev = B.get(p.supersedes);
      if (!prev || prev.ch !== ch || prev.p.sourceKey !== p.sourceKey) add('G11', ch, `${id}：supersedes 指的「${p.supersedes}」必須是主線上同品牌、同一個 sourceKey 的紀錄`);
      else {
        const now = H.get(p.supersedes);
        const ended = last(prev.p) !== null && last(prev.p) < runDate;
        // 主線上早就下架、這次仍然是下架的（例如前幾天從清單消失，現在延長後重新出現）一樣算已經下架
        const withdrawn = !!now && (now.p.withdrawnAt === runDate || (!!prev.p.withdrawnAt && !!now.p.withdrawnAt));
        if (!ended && !withdrawn) add('G11', ch, `${id}：被取代的「${p.supersedes}」必須在這次變更裡設 withdrawnAt ${runDate}（除非它已經過了最後適用日）`);
      }
    }
  }

  // G8：manual 的紀錄被移除；G12（紀錄）：被刪掉的紀錄只能是主線上保留中的，或符合清理條件的
  for (const [id, { ch, p }] of B) {
    if (H.has(id)) continue;
    if (p.hold?.reason === 'manual') add('G8', ch, `${id}：站主手動保留（manual）的紀錄不得由自動流程移除`);
    else if (!p.hold && !prunable(p)) add('G12', ch, `${id}：紀錄被刪掉了。只有主線上保留中的、或最後適用日（或下架日）已經過了 ${prune} 天的紀錄可以移除；要下架請設 withdrawnAt`);
  }

  // G9（複核次數）：圖片來源要在不同日子讀過兩次才進首頁與附近清單，依據就是 attest.<id>.reads，所以它不能憑空變大。
  // 新出現的憑據、種類或雜湊和主線不同的憑據（紀錄改過，視同第一次收錄）只能是 1；
  // 沿用主線的憑據一次最多加 1，而且要是今天對著主線上早就有的同一筆紀錄複核的（at 是 run.date、主線那一筆的 at 更早、紀錄的查核日是今天）。
  // 頁面文字的憑據不計次數，一律不得變動。
  const baseAttest = baseState.attest && typeof baseState.attest === 'object' ? baseState.attest : {};
  for (const [id, a] of Object.entries(state.attest)) {
    // 主線那一筆形狀不對（不該發生）就當成沒有
    const b = baseAttest[id];
    const was = b && typeof b === 'object' && (b.kind === 'text' || b.kind === 'image') && Number.isInteger(b.reads) && b.reads >= 1 ? b : null;
    const ch = H.get(id)?.ch || B.get(id)?.ch || null;
    if (a.kind !== 'image') {
      const want = was && was.kind === 'text' ? was.reads : 1;
      if (a.reads !== want) add('G9', ch, `${id}：頁面文字的核對憑據不計複核次數，attest.${id}.reads 必須是 ${want}，現在是 ${a.reads}`);
      continue;
    }
    const carried = !!was && was.kind === 'image' && was.h === a.h;
    if (!carried) {
      if (a.reads !== 1) add('G9', ch, `${id}：圖片來源新的核對憑據（主線上沒有，或紀錄改過）reads 必須是 1，現在是 ${a.reads}；複核要等另一天的執行`);
      continue;
    }
    if (a.reads <= was.reads) continue;
    const rec = H.get(id)?.p;
    const why = [];
    if (a.reads !== was.reads + 1) why.push(`一次只能加 1（主線是 ${was.reads}，現在是 ${a.reads}）`);
    if (a.at !== runDate) why.push(`at 必須是 ${runDate}`);
    if (!(isDate(was.at) && was.at < runDate)) why.push(`主線那一筆的 at（${was.at}）必須早於 ${runDate}（同一天讀兩次不算複核）`);
    if (!B.has(id)) why.push('主線上沒有這筆紀錄');
    if (!rec || rec.hold || rec.source?.verifiedAt !== runDate || !attested(rec)) why.push(`紀錄要是今天複核過的（未保留、source.verifiedAt 是 ${runDate}、憑據和紀錄現況相符）`);
    if (why.length) add('G9', ch, `${id}：圖片來源的複核次數（attest.${id}.reads）從 ${was.reads} 變成 ${a.reads}，但${why.join('、')}`);
  }

  // G5：合併後的上架總數
  const cap = config.limits?.totalPublished ?? 60;
  if (headListed.length > cap) {
    const per = brands.map((ch) => [ch, headListed.filter((x) => x.ch === ch).length, fresh.get(ch)?.size || 0]).filter(([, n]) => n).sort((a, b) => b[2] - a[2] || b[1] - a[1]);
    add('G5', null, `合併後的上架紀錄共 ${headListed.length} 筆，超過上限 ${cap} 筆（這次新增由多到少：${per.map(([ch, n, k]) => `${ch} 共 ${n} 筆、新增 ${k} 則公告`).join('；')}）。照手冊第 7 節從新增最多的品牌開始拿掉今天新寫的紀錄`);
  }

  // G6：狀態檔的日期
  const future = [];
  const day = (label, v) => { if (isDate(v) && isDate(today) && v > today) future.push(`${label} ${v}`); };
  day('run.date', runDate);
  for (const [ch, b] of Object.entries(state.brands)) { day(`brands.${ch}.checkedAt`, b.checkedAt); day(`brands.${ch}.reconciledAt`, b.reconciledAt); }
  for (const [ch, items] of Object.entries(state.seen)) for (const [k, s] of Object.entries(items)) { day(`seen.${ch}.${k}.first`, s.first); day(`seen.${ch}.${k}.last`, s.last); }
  for (const [id, a] of Object.entries(state.attest)) day(`attest.${id}.at`, a.at);
  if (future.length) add('G6', null, `狀態檔有晚於今天（${today}）的日期：${future.slice(0, 6).join('、')}${future.length > 6 ? ` 等 ${future.length} 個` : ''}`);
  if (baseState.run && isDate(baseState.run.date) && runDate < baseState.run.date) add('G6', null, `run.date（${runDate}）比主線的（${baseState.run.date}）更早`);
  for (const [ch, b] of Object.entries(baseState.brands || {})) {
    if (!isDate(b.reconciledAt)) continue;
    const now = state.brands[ch]?.reconciledAt ?? null;
    if (!(isDate(now) && now >= b.reconciledAt)) add('G6', ch, `reconciledAt（${now}）比主線的（${b.reconciledAt}）更早`);
  }

  // G8：緊急開關與等人確認的旗標
  if (state.paused !== baseState.paused) add('G8', null, `全站的 paused 和主線不同（${baseState.paused} → ${state.paused}）；這個開關只能由站主改`);
  for (const ch of new Set([...Object.keys(baseState.brands || {}), ...Object.keys(state.brands)])) {
    const was = baseState.brands?.[ch] || null;
    const now = state.brands[ch] || null;
    if ((was?.paused === true) !== (now?.paused === true)) add('G8', ch, `品牌的 paused 和主線不同（${was?.paused === true} → ${now?.paused === true}）；這個開關只能由站主改`);
    if (was?.review === true && now?.review !== true) add('G8', ch, 'review 從 true 變成 false；等人確認的旗標只能由人清掉');
    // 已經從官方清單消失的紀錄（vanished）：只有品牌整個收起來等人確認時才能新增；拿掉要有理由，不能讓它又上架
    const had = new Set(was?.vanished || []);
    const more = (now?.vanished || []).filter((id) => !had.has(id));
    if (more.length && now?.review !== true) add('G8', ch, `vanished 多了 ${more.slice(0, 6).join('、')}，但 review 不是 true；要先由人確認的消失紀錄只能和 review 一起寫入`);
    // 公告還在清單上、只有這一筆被拿掉的（partial）：光是清單上看得到那則公告不算數，要今天重讀過、確認還在才能恢復；
    // 也不能只把它從 partial 拿掉、留在 vanished（那樣下次清單上一看到就會直接恢復）
    const cut = new Set(was?.partial || []);
    for (const id of had) {
      const x = H.get(id);
      const still = (now?.vanished || []).includes(id);
      if (cut.has(id)) {
        if (still && !(now?.partial || []).includes(id)) add('G10', ch, `${id}：不能只從 partial 拿掉；它是公告還在、只有這一筆被拿掉的，要重讀過才能恢復`);
        if (!still && x && listed(x.p) && !(x.p.source?.verifiedAt === runDate && attested(x.p) && !same(B.get(id)?.p, x.p))) add('G10', ch, `${id}：從 vanished 拿掉等於重新上架，但這一筆 ${runDate} 沒有重讀過（source.verifiedAt 與核對憑據）`);
        continue;
      }
      if (!(now?.vanished || []).includes(id) && x && listed(x.p) && state.seen[ch]?.[x.p.sourceKey]?.last !== runDate) add('G10', ch, `${id}：從 vanished 拿掉等於重新上架，但清單上 ${runDate} 沒有看到這一項（seen.last）`);
    }
  }

  return { touched: true, violations, stats: { runDate, listed: headListed.length, newAnnouncements: freshTotal } };
}

// ---------- 指令列：從 git 與工作目錄取出兩邊的內容 ----------
function run(argv, env) {
  const arg = (name, fallback) => { const hit = argv.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : fallback; };
  const root = resolve(arg('root', join(dirname(fileURLToPath(import.meta.url)), '..')));
  const baseRef = arg('base', 'origin/main');
  const fail = (lines) => {
    for (const l of lines) console.error(l);
    console.error(`店家活動護欄：擋下 ${lines.length} 項（比較基準 ${baseRef}）。合併請求留著等人看；每日流程請照手冊把指到的品牌還原後重跑。`);
    return 1;
  };
  const git = (args) => spawnSync('git', ['-C', root, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const names = (r) => (r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null);

  if (!/^[\w./^~@{}-]+$/.test(baseRef) || baseRef.startsWith('-')) return fail([`G0 [全站] --base 不是合法的 git 參照：${baseRef}`]);
  const baseSha = git(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
  if (baseSha.status !== 0) return fail([`G0 [全站] 找不到比較基準「${baseRef}」（本機請先 git fetch origin main；資料合併請求的檢查要用 fetch-depth: 2 取出合併提交）`]);
  // 和 HEAD 的共同祖先；歷史太淺算不出來時就用基準本身
  const mbRun = git(['merge-base', baseSha.stdout.trim(), 'HEAD']);
  const mb = mbRun.status === 0 && mbRun.stdout.trim() ? mbRun.stdout.trim() : baseSha.stdout.trim();

  const committed = names(git(['diff', '--name-only', '--no-renames', '--relative', '-z', mb, 'HEAD']));
  const dirty = names(git(['diff', '--name-only', '--no-renames', '--relative', '-z', 'HEAD']));
  const untracked = names(git(['ls-files', '--others', '--exclude-standard', '-z']));
  if (!committed || !dirty || !untracked) return fail(['G0 [全站] 讀不到 git 的變更清單']);
  const uncommitted = [...new Set([...dirty, ...untracked])];
  if (![...committed, ...uncommitted].some(allowed)) {
    console.log(`店家活動護欄：這次的變更沒有動到店家活動的檔（比較基準 ${baseRef}），直接通過`);
    return 0;
  }

  const show = (path) => { const r = git(['show', `${mb}:./${path}`]); return r.status === 0 ? r.stdout : null; };
  const problems = [];
  const parse = (text, label, brand) => { try { return JSON.parse(text); } catch (e) { problems.push(`G0 [${brand || '全站'}] ${label} 不是合法的 JSON：${e.message}`); return null; } };

  // 設定檔：讀基準那一版；基準沒有才讀工作目錄的
  let config = null;
  const baseConfig = show(CONFIG_FILE);
  if (baseConfig !== null) {
    config = parse(baseConfig, `基準的 ${CONFIG_FILE}`);
    const errors = config ? validatePromoConfig(config) : [];
    if (errors.length) { problems.push(`G0 [全站] 基準的 ${CONFIG_FILE} 不合格：${errors.slice(0, 3).join('；')}`); config = null; }
  } else {
    try { config = loadPromoConfig(root, {}); } catch (e) { problems.push(`G0 [全站] ${e.message.split('\n').slice(0, 4).join('；')}`); }
  }

  // 主線那一邊。主線上壞掉的檔當成沒有紀錄（這次的紀錄就全部算新增）
  const base = { state: null, files: {} };
  const baseStateText = show(STATE_FILE);
  if (baseStateText !== null) { try { base.state = JSON.parse(baseStateText); } catch { base.state = null; } }
  for (const f of names(git(['ls-tree', '-r', '--name-only', '-z', mb, '--', 'data/catalog/'])) || []) {
    const rel = f.slice(f.indexOf('data/catalog/'));
    const m = rel.match(PROMO_FILE);
    if (!m) continue;
    let doc = null;
    try { doc = JSON.parse(show(rel)); } catch { doc = null; }
    base.files[m[1]] = doc && Array.isArray(doc.promos) ? doc.promos.filter((p) => p && typeof p === 'object') : [];
  }

  // 合併請求這一邊：工作目錄
  const head = { state: null, files: {} };
  if (existsSync(join(root, STATE_FILE))) head.state = parse(readFileSync(join(root, STATE_FILE), 'utf8'), STATE_FILE);
  const catalog = join(root, 'data/catalog');
  for (const name of existsSync(catalog) ? readdirSync(catalog).sort() : []) {
    const m = `data/catalog/${name}`.match(PROMO_FILE);
    if (!m) continue;
    const text = readFileSync(join(catalog, name), 'utf8');
    const doc = parse(text, `data/catalog/${name}`, m[1]);
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
      // 內容是 null、陣列或字串這種合法的 JSON：不能靜靜略過（那個品牌會被當成沒有動到）。解析失敗的上面已經記了
      if (!problems.some((x) => x.includes(`data/catalog/${name} `))) problems.push(`G0 [${m[1]}] data/catalog/${name} 的內容必須是物件（{ kind, channelId, promos }）`);
      continue;
    }
    if (!Array.isArray(doc.promos) || doc.promos.some((p) => !p || typeof p !== 'object' || typeof p.id !== 'string')) { problems.push(`G0 [${m[1]}] data/catalog/${name} 的 promos 必須是活動紀錄的陣列`); continue; }
    head.files[m[1]] = doc.promos;
  }
  if (problems.length) return fail(problems);

  const today = isDate(env.BUILD_DATE) ? env.BUILD_DATE : new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const result = guardCheck({ config, base, head, committed, uncommitted, today });
  if (result.violations.length) {
    return fail(result.violations.map((v) => `${v.rule} [${v.brand}] ${v.msg}`));
  }
  const s = result.stats;
  console.log(`店家活動護欄：通過（比較基準 ${baseRef}，run.date ${s.runDate}；新增 ${s.newAnnouncements} 則公告的上架紀錄，合併後上架 ${s.listed} 筆）`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(run(process.argv.slice(2), process.env));
