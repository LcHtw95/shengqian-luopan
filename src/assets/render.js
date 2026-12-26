// 省錢羅盤｜共用版面片段（建置時與瀏覽器端用同一份，確保兩邊顯示一致）
import { validity, applyClosed, fmtDate, fmtMoney, fmtRate, daysBetween, estimate } from './engine.js';

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 連結只接受 https 網址；其他協定（javascript:、data: 等）一律不輸出成連結。回傳網址或空字串。 */
export const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>`]+$/.test(u) ? u : '');

/** 排行先列幾張：靜態頁（沒有 JavaScript 時沒辦法再展開，所以多印一些）與瀏覽器端（其餘收在「顯示其餘」裡）。 */
export const TOP_STATIC = 12;
export const TOP_LIVE = 5;
/** 查詢器接受的金額上限（建置與瀏覽器共用同一個數字）。 */
export const MAX_AMOUNT = 10000000;

const PERIOD = { month: '每月', quarter: '每季', half: '每半年', year: '每年', campaign: '活動期間', statement: '每期帳單', transaction: '每筆' };

export function capText(cap) {
  if (!cap) return '上限：官方未載明';
  if (cap.text) return cap.text;
  if (cap.type === 'none') return '無回饋上限';
  if (cap.type === 'unknown') return '上限：官方未載明';
  const p = PERIOD[cap.period] || '';
  if (cap.type === 'spend') return `${p}適用消費上限 ${fmtMoney(cap.amount)}`;
  const n = cap.amount.toLocaleString('en-US');
  return cap.scope === 'bonus' ? `${p}加碼回饋上限 ${n}（基本回饋不受此限）` : `${p}回饋上限 ${n}`;
}

/** 摘要裡的上限文字最多幾個字；超過就改用結構化欄位組出來的短句（完整說明留在展開後的結果卡）。 */
export const CAP_BRIEF_MAX = 24;
/**
 * 上限的短句（附近清單收合的一列用）：資料裡的上限說明常是一整段（合併計算、換算、但書），放進一列摘要會變成六到九行。
 * 說明不超過 CAP_BRIEF_MAX 個字就照用；超過時只留「週期＋回饋上限或適用消費上限＋數字＋單位」，數字是估算回饋時用的同一個。
 * 回饋上限的單位（元、點…）從完整說明讀出來（capUnit）；讀不出來就寫「單位見條件」，不讓一個沒有單位的數字和旁邊的 NT$ 混在一起。
 */
export function capBrief(cap) {
  const full = capText(cap);
  if (!cap || !cap.text || [...full].length <= CAP_BRIEF_MAX) return full;
  const p = PERIOD[cap.period] || '';
  const ok = Number.isFinite(cap.amount) && cap.amount > 0;
  if (cap.type === 'spend' && ok) return `${p}適用消費上限約 ${fmtMoney(cap.amount)}`;
  if (cap.type === 'reward' && ok) return `${p}${cap.scope === 'bonus' ? '加碼' : ''}回饋上限 ${cap.amount.toLocaleString('en-US')}${capUnit(cap) ? ` ${capUnit(cap)}` : '（單位見條件）'}`;
  if (cap.type === 'none') return '無固定回饋上限';
  return '上限：官方未載明';
}

/** 回饋上限的單位只認這幾種寫法（資料裡實際出現的）；認不出來就不猜。長的排前面，「元街口幣」才不會只比對到「元」。 */
const CAP_UNITS = ['元街口幣', '元街口券', 'P 幣', 'mo 幣', 'N 點', '全點', '元', '點'];
/**
 * 回饋上限的單位：資料沒有獨立的單位欄位，從完整說明裡「那個數字後面接的字」讀出來（例如「上限 1,000 元」「上限 888 點」）。
 * 數字要完整比對（不是更長的數字的一部分），後面接的字要在 CAP_UNITS 裡；讀不出來回 ''，由呼叫端寫「單位見條件」，不猜是元還是點。
 */
export function capUnit(cap) {
  if (!cap || typeof cap.text !== 'string' || !Number.isFinite(cap.amount) || cap.amount <= 0) return '';
  for (const n of new Set([cap.amount.toLocaleString('en-US'), String(cap.amount)])) {
    let from = 0;
    for (;;) {
      const i = cap.text.indexOf(n, from);
      if (i < 0) break;
      from = i + 1;
      if (/[\d,.]/.test(cap.text[i - 1] || '')) continue;
      const rest = cap.text.slice(i + n.length);
      if (/^[\d,]|^\.\d/.test(rest)) continue;
      const unit = CAP_UNITS.find((u) => rest.replace(/^\s+/, '').startsWith(u));
      if (unit) return unit;
    }
  }
  return '';
}

/** 帳戶「估算一年利息」儲存格（建置與瀏覽器共用）。res 是 accountInterest 的結果。 */
export function interestCell(res) {
  if (!(res.interest > 0)) return '—';
  const gap = res.uncoveredFrom ? `<small class="gap">${esc(fmtDate(res.uncoveredFrom))} 起的利率尚未收錄，未計入</small>` : '';
  const over = res.uncoveredAbove ? `<small class="over">超過 ${esc(fmtMoney(res.uncoveredAbove))} 的部分${res.uncoveredPartial ? '，全年或部分期間的' : ''}利率未收錄，未計入</small>` : '';
  return `${esc(fmtMoney(res.interest))}<br><small>約 ${esc(fmtRate(res.effective))}</small>${gap}${over}`;
}

export function confidenceLabel(src) {
  if (!src) return { cls: 'low', text: '待確認' };
  if (src.confidence === 'low') return { cls: 'low', text: '待確認，請以官方為準' };
  if (src.method === 'search') return { cls: 'mid', text: '依官方資訊的搜尋摘要整理' };
  if (src.confidence === 'medium') return { cls: 'mid', text: '已讀官方頁面，部分條件待複核' };
  return { cls: 'high', text: '已對照官方頁面' };
}

export function validityBadge(rec, today) {
  const v = validity(rec, today);
  const attrs = `data-validity data-from="${esc(rec.validFrom || '')}" data-until="${esc(rec.validUntil || '')}"`;
  if (v === 'expired') return `<span class="badge expired" ${attrs}>已過期</span>`;
  if (v === 'upcoming') return `<span class="badge upcoming" ${attrs}>${esc(fmtDate(rec.validFrom))} 起生效</span>`;
  if (v === 'ending') {
    const d = daysBetween(today, rec.validUntil);
    return `<span class="badge ending" ${attrs}>${d <= 0 ? '今天到期' : `剩 ${d} 天`}</span>`;
  }
  return `<span class="badge active" ${attrs}>有效</span>`;
}

/** 申辦期限的文字（未跳脫）：截止日當天還算申辦得到。建置與瀏覽器共用。 */
export const applyText = (until, today) => (applyClosed({ applyUntil: until }, today) ? `限 ${fmtDate(until)} 前申辦者，現在申辦不適用` : `申辦截止 ${fmtDate(until)}`);
/** 申辦期限的標籤；沒有 applyUntil 就回傳空字串。標上 data-apply-until，舊頁面由瀏覽器依當天日期改寫（app.js 的 refreshValidity）。 */
export function applyChip(rec, today) {
  if (!rec.applyUntil) return '';
  return ` <span class="chip apply${applyClosed(rec, today) ? ' warn' : ''}" data-apply-until="${esc(rec.applyUntil)}">${esc(applyText(rec.applyUntil, today))}</span>`;
}

/** 有效期間的文字（未跳脫）。 */
export function periodText(rec) {
  return rec.validFrom && rec.validUntil ? `期間 ${fmtDate(rec.validFrom)}–${fmtDate(rec.validUntil)}`
    : rec.validUntil ? `至 ${fmtDate(rec.validUntil)} 止`
    : rec.validFrom ? `${fmtDate(rec.validFrom)} 起，官方未載明結束日`
    : '官方未載明期限';
}

export function sourceLine(rec) {
  const s = rec.source;
  if (!s) return '';
  const c = confidenceLabel(s);
  const period = esc(periodText(rec));
  const url = safeUrl(s.url);
  // 依搜尋摘要整理的資料沒有實際開啟官方頁面比對，日期寫「整理」而不是「查核」
  return `<p class="src"><span class="conf ${c.cls}">${esc(c.text)}</span>` +
    `<span>${period}</span><span>${s.method === 'search' ? '整理' : '查核'} ${esc(fmtDate(s.verifiedAt))}</span>` +
    (s.changedSince ? `<span class="conf low">官方頁面 ${esc(fmtDate(s.changedSince))} 有更新，待複查</span>` : '') +
    (url ? `<a href="${esc(url)}" target="_blank" rel="noopener nofollow">官方來源：${esc(s.title)} ↗</a>` : `<span>官方來源：${esc(s.title)}</span>`) + '</p>';
}

export function reqChips(r) {
  const chips = [];
  if (r.audience === 'new') chips.push('<span class="chip warn">限新戶</span>');
  if (r.needRegistration) chips.push('<span class="chip warn">需登錄</span>');
  if (r.audience === 'condition') chips.push('<span class="chip">需達成條件</span>');
  return chips.join('');
}

/** 條件清單。cap: false 時不列上限（結果卡已把上限放在摺疊外的重點列）。沒有任何項目時回傳空字串。 */
export function rewardDetail(r, { cap = true } = {}) {
  const li = [];
  if (cap) li.push(`<li>${esc(capText(r.cap))}</li>`);
  if (r.minSpend) li.push(`<li>單筆或累積需滿 ${esc(fmtMoney(r.minSpend))}</li>`);
  for (const q of r.requirements || []) li.push(`<li>${esc(q)}</li>`);
  if (r.paymentNote) li.push(`<li>付款方式：${esc(r.paymentNote)}</li>`);
  if (r.exclusions) li.push(`<li>不適用：${esc(r.exclusions)}</li>`);
  return li.length ? `<ul class="detail">${li.join('')}</ul>` : '';
}

const GENERAL = 'cat-general';

/**
 * 比對層級的說明文字：依「實際命中的是哪個 id」決定，而不是它在回退鏈的第幾個。
 * e：rank() 的結果項；ctx：{ target, channelName(id) }。
 */
export function matchLabel(e, ctx) {
  const id = e.matchedId ?? ctx.target?.chain?.[e.level];
  if (id === GENERAL) return '一般消費回饋';
  if (ctx.target && id === ctx.target.id && !ctx.target.isCategory) return '指名此通路';
  const name = (ctx.channelName && id && ctx.channelName(id)) || '';
  return name ? `${name}類別適用` : '同類別適用';
}

const ownerName = (o, kind) => (kind === 'payment' ? o.name : `${o.issuer} ${o.name}`);
/** 這筆排行項目能不能當首選：資料不是待確認、而且估得出回饋。 */
export const isPick = (e) => !!e && e.reward.source?.confidence !== 'low' && e.est.value > 0;

/** 這筆回饋是不是「不需特定資格、任務或登錄」：一般持卡人照條款刷就有（仍可能要切換方案或綁定支付，見條件清單）。 */
export const isFree = (r) => r.audience !== 'condition' && r.audience !== 'new' && !r.needRegistration;
/** 需要資格、任務或登錄時，標在「估算最高」旁邊的說明；不需要時回傳空字串。 */
export const pickNote = (r) => (r.audience === 'new' ? '限新戶' : r.audience === 'condition' ? '需達成條件' : r.needRegistration ? '需登錄' : '');

/**
 * 整份排行（含各卡的其他方案）中，不需資格或登錄、估算回饋最高的那一筆；沒有就回傳 null。
 * 用來在第一名需要達成條件時，另外標出一般人直接刷就有的最高回饋。
 */
export function bestFree(list) {
  let best = null;
  for (const e of list) for (const c of [e, ...(e.alternatives || [])]) {
    if (!isFree(c.reward) || !isPick(c)) continue;
    if (!best || c.est.value > best.est.value) best = c;
  }
  return best;
}

/** 排行上方的範圍說明（未跳脫）：估算用的金額，以及比較範圍只限本站收錄的卡。own：使用者只比較自己勾選的卡時的補充句。 */
export function scopeNote({ amount, total, matched, own = '' }) {
  return `依消費 ${fmtMoney(amount)} 估算；只比較本站收錄的 ${total} 張卡，其中 ${matched} 張在這裡有回饋資料。${own}` +
    '排序只看估算回饋金額，「估算最高」是指本站收錄的卡片之中，不代表市面上所有卡片；標示「待確認」的資料不列為首選。';
}

// ----- 換期提醒的文字（都未跳脫）：n 張卡的優惠全數到期、partial 張卡只有部分優惠到期而沒有接續（engine.js 的 pendingStats）。兩個都是 0 時回傳空字串 -----
const PARTIAL = '部分優惠（例如一般消費）';
/** 完整版：首頁與通路頁最上面。 */
export function pendingText(n, total, partial = 0) {
  const tail = '名次可能和實際情況不同。';
  const official = '請以各發卡機構的官方公告為準。';
  if (n) return `換期提醒：本站收錄的 ${total} 張卡中，有 ${n} 張的優惠已經到期、新一期權益還在查核，目前的排行不含這些卡，${tail}${partial ? `另有 ${partial} 張卡的${PARTIAL}也已到期、尚未補上新一期。` : ''}${official}`;
  return partial ? `換期提醒：本站收錄的 ${total} 張卡中，有 ${partial} 張的${PARTIAL}已經到期、尚未補上新一期，目前的排行不含這些優惠，${tail}${official}` : '';
}
/** 短版：首頁查詢結果與附近清單的排行旁邊。 */
export function pendingBrief(n, partial = 0) {
  if (n) return `換期提醒：目前的排行不含 ${n} 張優惠已到期、新一期還在查核的卡${partial ? `；另有 ${partial} 張卡的${PARTIAL}也已到期、尚未補上新一期` : ''}。`;
  return partial ? `換期提醒：有 ${partial} 張卡的${PARTIAL}已到期、尚未補上新一期，目前的排行不含這些優惠。` : '';
}
/** 到期清單頁：這一頁沒有排行，說的是「為什麼清單裡看不到它們」。 */
export function pendingListText(n, total, partial = 0) {
  if (!n && !partial) return '';
  const a = n ? `有 ${n} 張的優惠已經全數到期、新一期權益還在查核` : '';
  const b = partial ? `${n ? '另有' : '有'} ${partial} 張的${PARTIAL}${n ? '也' : ''}已到期、尚未補上新一期` : '';
  return `換期提醒：本站收錄的 ${total} 張卡中，${[a, b].filter(Boolean).join('；')}。已經到期的優惠不列在這份清單裡，後續請以各發卡機構的官方公告為準。`;
}

/** 到期清單一組（同一天、同一張卡）的後續權益標籤：n 筆裡有 m 筆已收錄下一期。 */
export const nextChip = (m, n) => (m >= n ? '<span class="chip">已收錄後續權益</span>'
  : m > 0 ? `<span class="chip warn">部分已收錄後續權益（${m}／${n} 筆）</span>` : '<span class="chip warn">後續權益未見公告</span>');

/** 只看自己的卡時，說明其中哪幾張是因為優惠全數到期才不在排行裡（未跳脫）。gone：那幾張卡；沒有就回傳空字串。 */
export const ownGoneNote = (gone) => (gone.length ? `你的卡中有 ${gone.length} 張優惠已全數到期、新一期權益查核中，不在排行裡：${gone.map((c) => `${c.issuer} ${c.name}`).join('、')}。` : '');

/** 只收指定付款方式的通路（payOnly）放在排行上方的說明；文字與來源由通路資料的 payNote、paySource 帶入。其他通路回傳空字串。 */
export function payNoteLine(target) {
  if (!target?.payOnly || !target.payNote) return '';
  const url = safeUrl(target.paySource?.url);
  return `<p class="pay-note">${esc(target.payNote)}，所以這裡只列指名這個通路的回饋。${url ? ` <a href="${esc(url)}" target="_blank" rel="noopener nofollow">官方說明 ↗</a>` : ''}</p>`;
}
/** payOnly 的通路在只看自己的卡、又沒有一張列得出來時的原因（未跳脫）。 */
export const PAY_ONLY_NONE = '你勾選的卡裡，沒有查到指名這個通路的現行回饋。這裡只收指定的付款方式，一般消費與類別回饋都不適用。';

/** 排行結果清單。ctx：{ today, amount, ownerHref(id), kind: 'card'|'payment', target, channelName(id), free, heading, ownedOnly }；offset：這一段在整份排行的起始名次。ownGone：只看自己的卡時，其中優惠全數到期的那幾張（空清單要說明原因）。free 是 bestFree(整份排行)；heading 是卡片名稱的標題標籤（預設 'h3'）。 */
export function resultsList(list, ctx, offset = 0) {
  if (!list.length) {
    if (ctx?.ownGone?.length) {
      const names = ctx.ownGone.map((c) => { const t = esc(`${c.issuer} ${c.name}`); return ctx.ownerHref ? `<a href="${esc(ctx.ownerHref(c.id))}">${t}</a>` : t; });
      return `<p class="empty">你勾選的卡在這裡目前沒有現行回饋資料。其中 ${ctx.ownGone.length} 張的優惠已全數到期、新一期權益查核中：${names.join('、')}。這不代表沒有優惠，請以各發卡機構官方公告為準。</p>`;
    }
    if (ctx?.ownedOnly && ctx.target?.payOnly) return `<p class="empty">${esc(PAY_ONLY_NONE)}</p>`;
    return '<p class="empty">目前沒有查到適用此通路的現行回饋資料。這不代表沒有優惠，請以各發卡機構官方公告為準。</p>';
  }
  return `<ol class="results"${offset ? ` start="${offset + 1}"` : ''}>${list.map((e, i) => resultItem(e, i + offset, ctx)).join('')}</ol>`;
}

/** 這筆回饋資料本身有沒有上限（回饋上限或適用消費上限）；和使用者輸入的金額無關。 */
export const hasCap = (r) => !!r && !!r.cap && (r.cap.type === 'reward' || r.cap.type === 'spend');

/**
 * 一行答案要列哪幾筆（answerLine 與 placeSummary 共用同一套判斷）。沒有可當首選的資料時回傳空陣列。
 * 回傳 [{ k: 標籤文字, alt: 標籤用淡色樣式, e: 排行項目, chips: 後面要不要接條件標籤 }]，一筆或兩筆：
 * 第一名需要資格、任務或登錄，而且另有不需條件的回饋時是兩筆（先列不需條件的最高，再列達成條件後的最高）。
 */
function answerRows(list) {
  const top = list[0];
  if (!isPick(top)) return [];
  const free = bestFree(list);
  if (isFree(top.reward) || (free && free.est.value >= top.est.value)) return [{ k: '估算最高', alt: false, e: isFree(top.reward) ? top : free, chips: false }];
  const note = pickNote(top.reward);
  if (!free) return [{ k: `估算最高（${note}）`, alt: true, e: top, chips: false }];
  const after = { 限新戶: '新戶限定最高', 需登錄: '登錄後最高' }[note] || '達成條件後最高';
  return [{ k: '不需資格或登錄，估算最高', alt: false, e: free, chips: false }, { k: after, alt: true, e: top, chips: true }];
}

/**
 * 通路頁最上方的答案（整份排行的摘要）。沒有可當首選的資料時回傳空字串。
 * 第一名需要資格、任務或登錄時，先講不需條件的最高回饋，再另列達成條件後的最高回饋，不把有門檻的數字當成唯一答案。
 * ctx.link === false：不輸出「看排行與條件」的頁內連結（頁面上沒有對應的錨點時用）。
 * ctx.amount === false：不輸出「消費 … 約回饋 …」與「已達上限」，改在回饋率後面接這筆回饋的上限文字（沒有上限就不接）。
 */
export function answerLine(list, ctx) {
  const rows = answerRows(list);
  if (!rows.length) return '';
  const noAmount = ctx.amount === false;
  const who = (e) => `<strong>${esc(ownerName(e.owner, ctx.kind))}</strong> ${esc(fmtRate(e.reward.rate))}`;
  // 不帶金額的寫法：回饋率後面接上限（和結果卡摺疊外顯示的是同一段文字）
  const capped = (e) => who(e) + (e.reward.cap?.type === 'none' ? '' : `，${esc(capText(e.reward.cap))}`);
  const full = (e) => (noAmount ? capped(e) : `${who(e)}　消費 ${esc(fmtMoney(ctx.amount))} 約回饋 <strong>${esc(fmtMoney(e.est.value))}</strong>${e.est.capped ? '（已達上限）' : ''}`);
  const link = ctx.link === false ? '' : '<a href="#r-cards">看排行與條件</a>';
  const tail = link ? ` ${link}` : '';
  const label = (r) => `<span class="answer-k${r.alt ? ' alt' : ''}">${r.k}</span>`;
  if (rows.length === 1) return `${label(rows[0])}${full(rows[0].e)}${tail}`;
  const top = rows[1].e;
  return `<span class="answer-row">${label(rows[0])}${full(rows[0].e)}</span>` +
    `<span class="answer-row">${label(rows[1])}${noAmount ? capped(top) : `${who(top)}（約 ${esc(fmtMoney(top.est.value))}${top.est.capped ? '，已達上限' : ''}）`} ${reqChips(top.reward)}${link}</span>`;
}

/**
 * 附近清單一列的回饋摘要：只有回饋率、上限與條件標籤，**不含金額**（金額估算要展開那一列才出現）。
 * cardList：rank() 對這個通路的結果；ctx：{ kind, target, channelName(id), ownedOnly, ownGone }（ownGone 同 resultsList）。
 * - 列哪幾筆和 answerLine 相同（一筆或兩筆）。**每一筆後面各自接它的比對層級**（指名此通路／某類別適用／一般消費回饋）：
 *   兩筆常常不是同一個層級（例如不需條件的是聯名卡指名此通路，達成條件後的是一般消費回饋），標籤要跟著各自那一筆。
 * - 顯示出來的**每一筆**都只命中「一般消費回饋」時，外層才加 class only-general（較淡的樣式）。
 * - 上限用 capBrief()：說明太長時只留週期與數字，完整說明在展開後的結果卡。
 */
export function placeSummary(cardList, ctx) {
  const list = cardList || [];
  if (!list.length && ctx.ownedOnly && ctx.target?.payOnly && !ctx.ownGone?.length) return `<p class="n-sum none">${esc(ctx.target.payNote ? `${ctx.target.payNote}；` : '')}你勾選的卡裡沒有查到指名這個通路的現行回饋。</p>`;
  if (!list.length) return `<p class="n-sum none">${ctx.ownedOnly ? `你勾選的卡在這裡沒有查到現行回饋資料${ctx.ownGone?.length ? `（其中 ${ctx.ownGone.length} 張的優惠已全數到期、新一期權益查核中）` : ''}。` : '目前沒有查到適用的現行回饋資料。'}</p>`;
  const rows = answerRows(list);
  if (!rows.length) return '<p class="n-sum none">沒有可列為首選的資料。</p>';
  const isGeneral = (e) => (e.matchedId ?? ctx.target?.chain?.[e.level]) === GENERAL;
  const one = (r) => `<span class="answer-k${r.alt ? ' alt' : ''}">${r.k}</span><strong>${esc(ownerName(r.e.owner, ctx.kind))}</strong> ${esc(fmtRate(r.e.reward.rate))}` +
    (r.e.reward.cap?.type === 'none' ? '' : `，${esc(capBrief(r.e.reward.cap))}`) +
    `${r.chips ? ` ${reqChips(r.e.reward)}` : ''} <span class="n-level">${esc(matchLabel(r.e, ctx))}</span>`;
  const body = rows.length === 1 ? one(rows[0]) : rows.map((r) => `<span class="answer-row">${one(r)}</span>`).join('');
  return `<p class="n-sum${rows.every((r) => isGeneral(r.e)) ? ' only-general' : ''}">${body}</p>`;
}

function resultItem(e, i, ctx) {
  const r = e.reward;
  const o = e.owner;
  const top = i === 0 && isPick(e);
  const note = top ? pickNote(r) : '';
  // 第一名有門檻時，另外標出不需資格或登錄的最高回饋是哪一列
  const freeTop = !top && !!ctx.free && ctx.free.reward === r;
  const name = esc(ownerName(o, ctx.kind));
  const href = ctx.ownerHref ? ctx.ownerHref(o.id) : null;
  const est = e.est.belowMin
    ? `<span class="est muted">未達最低消費 ${esc(fmtMoney(r.minSpend))}</span>`
    : `<span class="est">約回饋 <strong>${esc(fmtMoney(e.est.value))}</strong>${e.est.capped ? '（已達上限）' : ''}</span>` +
      (e.est.effective !== r.rate ? `<span class="muted">　換算回饋率約 ${esc(fmtRate(e.est.effective))}</span>` : '');
  // 摺疊外的重點列：上限、到期日，以及需要特別留意的資料狀態
  const flags = (r.source?.confidence === 'low' ? ' <span class="conf low">待確認</span>' : '') +
    (r.source?.changedSince ? ' <span class="conf low">官方頁面有更新，待複查</span>' : '');
  const key = `<p class="key"><span>${esc(capText(r.cap))}</span><span>${esc(r.validUntil ? `至 ${fmtDate(r.validUntil)} 止` : '官方未載明期限')}</span>${flags}</p>`;
  const conds = (r.minSpend ? 1 : 0) + (r.requirements || []).length + (r.paymentNote ? 1 : 0) + (r.exclusions ? 1 : 0);
  const alts = (e.alternatives || []).slice(0, 2).map((a) => `<li>${esc(a.reward.title)}：${esc(fmtRate(a.reward.rate))}</li>`).join('');
  // 卡片名稱的標題層級預設 h3；附近清單的展開區在 h5 底下，傳 'h6'
  const H = /^h[2-6]$/.test(ctx.heading || '') ? ctx.heading : 'h3';
  return `<li class="result${top ? ' top' : ''}" data-owner="${esc(o.id)}"${hasCap(r) ? ' data-cap="1"' : ''}>
  <div class="result-head">
    <div class="rate"><b>${esc(fmtRate(r.rate))}</b><small>${esc(matchLabel(e, ctx))}</small></div>
    <div class="who">
      <${H}>${href ? `<a href="${esc(href)}">${name}</a>` : name}${top ? `<span class="pick">估算最高${note ? `（${note}）` : ''}</span>` : ''}${freeTop ? '<span class="pick-free">不需資格或登錄的最高</span>' : ''}</${H}>
      <p class="title">${esc(r.title)} ${reqChips(r)} ${validityBadge(r, ctx.today)}${applyChip(r, ctx.today)}</p>
      <p>${est}</p>
    </div>
  </div>
  ${key}
  <details class="cond">
    <summary>${conds ? `條件 ${conds} 項、` : ''}官方來源與查核日</summary>
    ${rewardDetail(r, { cap: false })}
    ${alts ? `<p class="alts-h">${ctx.kind === 'payment' ? '這個支付工具' : '這張卡'}在此通路的其他方案</p><ul class="detail alts">${alts}</ul>` : ''}
    ${sourceLine(r)}
  </details>
</li>`;
}

// ----- 數位帳戶 -----
export function tierRange(t) {
  if (t.upTo == null) return t.from > 0 ? `${fmtMoney(t.from)} 以上` : '不限金額';
  return t.from > 0 ? `${fmtMoney(t.from)}–${fmtMoney(t.upTo)}` : `${fmtMoney(t.upTo)} 以內`;
}

/** 帳戶「最高年利率」儲存格：利率之外，把這個利率的適用金額、對象與期限寫在下面，級距收合時也看得到。t 是 headlineTier 的結果；ended、group、omitted 是 accountView 的同名欄位（選填）。 */
export function rateCell(t, ended = null, { group = null, omitted = null } = {}) {
  const note = (group ? `<small class="grp">以「${esc(group)}」的級距試算，不和其他方案疊用</small>` : '')
    + (omitted ? `<small class="omit">另有 ${esc(fmtRate(omitted.rate))}（${esc(tierRange(omitted))}）待確認，未計入估算與排序</small>` : '')
    + (ended ? `<small class="ended">優利已於 ${esc(fmtDate(ended))} 到期，本站尚未收錄新一期</small>` : '');
  if (!t) return `—${note}`;
  const bits = [tierRange(t)];
  if (t.audience === 'new') bits.push('限新戶');
  if (t.audience === 'condition') bits.push('需達成條件');
  if (t.durationMonths) bits.push(`限前 ${t.durationMonths} 個月`);
  bits.push(!t.validUntil ? '官方未載明期限' : t.durationMonths ? `${fmtDate(t.validUntil)} 前申請` : `至 ${fmtDate(t.validUntil)} 止`);
  if (t.source?.confidence === 'low') bits.push('待確認');
  return `${esc(fmtRate(t.rate))}<small class="cond-sum">${bits.map((x) => `<span>${esc(x)}</span>`).join('・')}</small>${note}`;
}

/** 有期限的說明文字後面接的字（未跳脫）：到期前寫到哪一天，到期後寫已經到期。建置與瀏覽器共用。 */
export const untilText = (until, today) => (until < today ? `（已於 ${fmtDate(until)} 到期）` : `（至 ${fmtDate(until)} 止）`);
/**
 * 帳戶與支付工具的權益、說明文字（一個 <li>）。n 是純文字，或 { text, validUntil }。
 * 有期限的標上 data-text-until，舊頁面由瀏覽器依當天日期改寫（app.js 的 refreshValidity）。
 */
export function textItem(n, today) {
  if (typeof n === 'string') return `<li>${esc(n)}</li>`;
  if (!n?.text) return '';
  if (!n.validUntil) return `<li>${esc(n.text)}</li>`;
  return `<li>${esc(n.text)}<span class="text-until${n.validUntil < today ? ' ended' : ''}" data-text-until="${esc(n.validUntil)}">${esc(untilText(n.validUntil, today))}</span></li>`;
}

/** 單筆回饋列（卡片詳情頁、支付頁使用）。ctx.channelHref(id) 有回傳網址時，適用通路會連到該通路頁。attrs：要加在這一列上的屬性（由呼叫端寫好的固定字串）。 */
export function rewardRow(r, ctx, attrs = '') {
  const chs = (r.channels || []).map((id) => {
    const name = ctx.channelName(id);
    if (!name) return '';
    const href = ctx.channelHref ? ctx.channelHref(id) : null;
    return href ? `<a href="${esc(href)}">${esc(name)}</a>` : esc(name);
  }).filter(Boolean);
  return `<li class="reward" data-reward${attrs}>
  <div class="reward-head"><span class="rate-sm">${esc(fmtRate(r.rate))}</span>
    <div><h3>${esc(r.title)} ${reqChips(r)} ${validityBadge(r, ctx.today)}${applyChip(r, ctx.today)}</h3>
    <p class="muted">適用：${chs.join('、') || '—'}</p></div></div>
  ${rewardDetail(r)}
  ${sourceLine(r)}
</li>`;
}

export { estimate };
