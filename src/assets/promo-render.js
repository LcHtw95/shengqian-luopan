// 省錢羅盤｜店家活動的卡片與文字（建置時與瀏覽器端用同一份，比照 render.js）
//
// 簽名、ctx 的形狀、卡片上的 data-* 屬性與 CSS 類別是凍結的介面，要改得先和其他用到的程式一起談。
//
// 守住的事：
// - 卡片只有一種畫法：收合時是短卡，點開 <details class="p-more"> 才看細節。官方來源、內容查核日、全部條件、可信度的完整句子
//   一定在同一張卡片裡，點一下就看得到，而且一條都不能少。
// - 付款、會員、怎麼買才算、門市四種限制，只要存在，收合時就一定看得到對應的字：.p-pay（付款限制）緊接在標題下面，
//   其餘在 .p-limit（promoLimitText）。都沒有時改印一條條件（先挑「只買一件不是這個價」這類會多花錢的），不讓卡片看起來像沒有限制。
// - 收合鈕寫出實際的條件數；依圖整理、還沒複核、部分待複核的短標（.p-tag）寫在收合鈕上，收合時就看得到。
//   這幾條由 check-dist.mjs 的 checkPromoCard() 逐張檢查。
// - 靜態 HTML 只印絕對日期；.p-status 留空，由瀏覽器端依當下日期填入（文字見 PROMO_TEXT.status）。
// - 不顯示官方標題、官方引句、官方圖片（source.title、source.quote、period.text 都不輸出）。
// - 所有文字經 esc()；連結只接受 https（safeUrl）；卡片裡的 <details> 不帶 cond 類別（那個類別展開時會發遊戲層事件）。
// - 文字一律取自 promo-text.js 的 PROMO_TEXT，日期判斷一律用 promo-core.js，不在這裡另寫一份。
// - 寧可不顯示：少了任何一樣必要的資料（期間、會員說明、門市說法、官方來源…）就整張不畫，不畫出缺一塊的卡片。
import { esc, safeUrl, confidenceLabel } from './render.js';
import { PROMO_TEXT, fill, promoDay } from './promo-text.js';
import { isDate, effectiveUntil, nextDay, promoStatus, isBogo, NO_DAY } from './promo-core.js';

const T = PROMO_TEXT;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const yearOf = (d) => d.slice(0, 4);
/** 和基準日同一年就不重複印年份。 */
const dayNear = (d, base) => promoDay(d, { long: !base || yearOf(d) !== yearOf(base) });

/**
 * 這筆紀錄為什麼畫不成卡片（空字串表示可以畫）。建置用它印警告，渲染預檢用它指出是哪一樣資料不對。
 * 這裡只擋「畫出來會缺一塊或說錯話」的情況；欄位的完整規則由資料驗證負責。
 */
export function promoCardProblem(p) {
  if (!p || typeof p !== 'object') return '不是物件';
  if (typeof p.id !== 'string' || !ID.test(p.id)) return 'id 格式不對';
  if (typeof p.channelId !== 'string' || !ID.test(p.channelId)) return 'channelId 格式不對';
  if (!text(p.title) || !text(p.summary)) return '少了標題或摘要';
  if (typeof p.mechanic !== 'string' || !Object.hasOwn(T.mechanic, p.mechanic)) return 'mechanic 不是認得的活動類型';
  for (const k of ['validFrom', 'validUntil']) if (p[k] != null && !isDate(p[k])) return `${k} 不是日期`;
  if (!isDate(p.validFrom) && !isDate(p.validUntil)) return '沒有起始日也沒有結束日';
  if (!isDate(p.validUntil) && p.ongoing !== true) return '沒有結束日，也不是官方沒寫結束日的活動';
  if (isDate(p.validFrom) && isDate(p.validUntil) && p.validFrom > p.validUntil) return '起始日晚於結束日';
  if (p.weekdays != null && (!Array.isArray(p.weekdays) || !p.weekdays.length || !p.weekdays.every((w) => Number.isInteger(w) && w >= 1 && w <= 7))) return 'weekdays 不是 1 到 7 的整數陣列';
  if (p.onDates != null && (!Array.isArray(p.onDates) || !p.onDates.length || !p.onDates.every(isDate))) return 'onDates 不是日期陣列';
  if (effectiveUntil(p) === NO_DAY) return '期間內沒有任何一天適用';
  for (const k of ['timeText', 'howLimit', 'payLimit', 'memberNote']) if (p[k] != null && typeof p[k] !== 'string') return `${k} 必須是字串或 null`;
  for (const k of ['items', 'conditions']) if (p[k] != null && (!Array.isArray(p[k]) || !p[k].every((x) => typeof x === 'string'))) return `${k} 必須是字串陣列`;
  if (p.needsMembership !== true && p.needsMembership !== false && p.needsMembership !== null) return 'needsMembership 必須是 true、false 或 null';
  if (p.needsMembership === true && !text(p.memberNote)) return '限會員但沒有寫是哪一種會員（memberNote）';
  const s = p.storeScope;
  if (!s || !['all', 'excludes', 'listed', 'unstated'].includes(s.type)) return 'storeScope.type 不是認得的值';
  if ((s.type === 'excludes' || s.type === 'listed') && !text(s.note)) return '有門市限制但沒有說明（storeScope.note）';
  if (s.listUrl != null && !safeUrl(s.listUrl)) return 'storeScope.listUrl 不是 https 網址';
  const src = p.source;
  if (!src || !safeUrl(src.url)) return '官方來源不是 https 網址';
  if (!['page', 'pdf', 'image'].includes(src.method)) return 'source.method 不是認得的值';
  if (!isDate(src.verifiedAt)) return '沒有內容查核日';
  if (!isDate(p.firstSeenAt)) return '沒有第一次收錄的日期';
  return '';
}

/**
 * 期限那一行的文字（未跳脫，只有絕對日期）：起訖日、指定的星期或日期、最後一個適用日，以及年份與月份是推定的註記。
 * 畫不出來時回傳空字串。
 */
export function promoWhenText(p) {
  const from = isDate(p?.validFrom) ? p.validFrom : null;
  const until = isDate(p?.validUntil) ? p.validUntil : null;
  let out;
  if (from && until) out = from === until ? fill(T.card.whenSingle, { day: promoDay(from, { long: true }) }) : fill(T.card.whenRange, { from: promoDay(from, { long: true }), until: dayNear(until, from) });
  else if (from) out = fill(T.card.whenFromOnly, { from: promoDay(from, { long: true }) });
  else if (until) out = fill(T.card.whenUntilOnly, { until: promoDay(until, { long: true }) });
  else return '';
  const base = from || until;
  const dates = Array.isArray(p.onDates) ? p.onDates.filter(isDate) : [];
  const days = Array.isArray(p.weekdays) ? p.weekdays.filter((w) => Number.isInteger(w) && w >= 1 && w <= 7) : [];
  if (dates.length) out += fill(T.card.whenDates, { dates: dates.map((d) => dayNear(d, base)).join(T.date.join) });
  else if (days.length) out += fill(T.card.whenWeekdays, { days: weekNames(days) });
  const eff = effectiveUntil(p);
  if ((dates.length || days.length) && eff && eff !== NO_DAY && eff !== until) out += fill(T.card.whenLastDay, { day: dayNear(eff, base) });
  return [out, ...periodNotes(p)].join('。');
}

/** 期間的註記：年份或月份是推定的、官方兩處寫的不一致。 */
function periodNotes(p) {
  const notes = [];
  if (p.period?.basis === 'year-inferred') notes.push(T.card.noteYearInferred);
  if (p.period?.basis === 'month-only') notes.push(T.card.noteMonthOnly);
  // 送到瀏覽器的那一份不帶官方原文（period.alt 的文字），只留 hasAlt 這個記號
  if (p.period?.alt || p.period?.hasAlt === true) notes.push(T.card.noteAlt);
  return notes;
}

const weekNames = (days) => days.map((w) => fill(T.date.weekName, { w: T.date.weekdayNames[w - 1] })).join(T.date.join);

/**
 * 收合時的到期日（未跳脫，只有絕對日期）：取最後一個適用日，和起始日不同年（或沒有起始日）時帶年份；
 * 指定星期的寫「每週二，到 …」；期間有註記的在後面提一句，全文在展開區。畫不出來時回傳空字串。
 */
export function promoDueText(p) {
  const eff = effectiveUntil(p);
  if (eff === NO_DAY) return '';
  const from = isDate(p.validFrom) ? p.validFrom : null;
  const days = Array.isArray(p.weekdays) ? p.weekdays : [];
  const day = eff ? dayNear(eff, from) : '';
  let out;
  if (!eff) out = T.card.dueOngoing;
  else if (Array.isArray(p.onDates)) out = fill(T.card.dueDates, { day });
  else out = fill(from === eff && !days.length ? T.card.dueSingle : T.card.dueUntil, { day });
  if (days.length && !Array.isArray(p.onDates)) out = fill(T.card.dueWeekdays, { days: weekNames(days) }) + out;
  return out + (periodNotes(p).length ? T.card.dueNoted : '');
}

// 付款限制的字已經講到要有會員卡或憑卡時，會員那一項不必再講一次
const PAY_COVERS_MEMBER = /會員|卡友|憑卡/;

// 條件裡「在哪裡買才算」的那一小句（限實體門市、限內用…）：howLimit 沒填時，收合的卡片靠這個補上
const PLACE_LIMIT = /^只?限(?:實體門市|門市|內用|外帶|店內|現場)/;
// 沒注意到就會多花錢的條件：標的是平均價、只買一件不是那個價
const COSTLY = /只買一件|單買|要一次|平均價/;
// 說明本站怎麼分筆的條件，不是買東西的限制
const FILING = /同一頁另有|另外列一筆|沒算進來/;

/** howLimit 沒填，條件裡卻寫了「限實體門市」「限內用」這類話時，回傳那一小句；沒有就是空字串。渲染預檢也用它提醒補 howLimit。 */
export function placeLimitInConditions(p) {
  if (text(p?.howLimit)) return '';
  return list(p?.conditions).flatMap((c) => c.split(/[；，。]/)).map(text).find((c) => PLACE_LIMIT.test(c)) || '';
}

/**
 * 收合時的限制（未跳脫）：會員→怎麼買才算→門市，存在的一定寫出來；有付款限制時它自己在標題下面（.p-pay），這裡不重複。
 * howLimit 沒填而條件裡寫了「限實體門市」這類話時，補上那一小句。
 * 會員、怎麼買、門市的欄位都沒有時，再印一條條件：先挑會讓人多花錢的，沒有就用第一條（跳過說明分筆的那種）；
 * 有付款限制時只補會讓人多花錢的那一條，沒有就不補。連條件也沒有時照實說官方沒有寫。
 */
export function promoLimitText(p) {
  const pay = text(p.payLimit);
  const s = p.storeScope || {};
  const parts = [];
  if (p.needsMembership === true && !PAY_COVERS_MEMBER.test(pay)) {
    const who = text(p.memberNote);
    parts.push(who.includes('限') ? who : fill(T.card.limitMember, { who }));
  }
  const place = placeLimitInConditions(p);
  if (text(p.howLimit) || place) parts.push(text(p.howLimit) || place);
  if (s.type === 'excludes' || s.type === 'listed') parts.push(T.card.limitStores);
  if (parts.length && parts.join() !== place) return parts.join(T.card.limitJoin);
  const conds = list(p.conditions);
  const main = conds.find((c) => COSTLY.test(c)) || (pay ? '' : conds.find((c) => !FILING.test(c)) || conds[0] || '');
  if (place || main) return [main.includes(place) ? '' : place, main].filter(Boolean).join(T.card.limitJoin);
  if (pay) return '';
  // 官方寫明不限會員，或寫全門市適用時，不能說「沒有寫」
  if (p.needsMembership === false || s.type === 'all') return [p.needsMembership === false ? T.card.memberOpen : T.card.memberUnstated, s.type === 'all' ? T.card.storesAll : T.card.storesUnstated].join(T.card.limitJoin);
  return T.card.limitNone;
}

/** 可信度：[收合時的短標, 展開後的完整句子] 的清單；已對照文字頁面、信心高、已複核的是空陣列。 */
function confOf(p) {
  const out = [];
  if (p.source.method === 'image') out.push([T.card.tagImage, T.card.confImage]);
  else if (p.source.confidence !== 'high') out.push([p.source.confidence === 'medium' ? T.card.tagPartial : T.card.tagLow, confidenceLabel(p.source).text]);
  if (p.confirmed !== true) out.push([T.card.tagUnconfirmed, T.card.confUnconfirmed]);
  return out;
}

/**
 * 狀態用語（未跳脫）。status 是 promoStatus() 的回傳值；
 * info：{ next（下一個適用日）, from（起始日） }。少了需要的資料就回傳空字串。時段的文字在卡片上緊接在狀態後面，這裡不重複。
 */
export function promoStatusText(status, info = {}) {
  if (status === 'today') return T.status.today;
  if (status === 'today-timed') return T.status['today-timed'];
  if (status === 'offday') return isDate(info.next) ? fill(T.status.offday, { day: promoDay(info.next) }) : '';
  if (status === 'upcoming') return isDate(info.from) ? fill(T.status.upcoming, { day: promoDay(info.from) }) : '';
  return '';
}

/**
 * 一張活動卡片的 HTML（<article class="p-card" …>）。資料不足以畫出完整的卡片時回傳空字串（原因見 promoCardProblem）。
 *
 * p：合併輸出的活動紀錄（data/site/promos.json 的 promos[] 一項：規格 3.3 的欄位，外加 channelId、effectiveUntil、confirmed）。
 * ctx：{
 *   idPrefix,   // 卡片 id 的前綴：店家活動頁與通路頁 'p-'、首頁區塊 'hp-'、附近清單 'np-'
 *   heading,    // 標題用的元素：'h2' | 'h3' | 'h4' | 'h6'
 *   brandName,  // 通路名（官方來源連結的文字用）
 *   today,      // 'YYYY-MM-DD' 或 null；null 表示靜態輸出（.p-status 留空）
 *   // 以下三個是選用的，只有首頁區塊會給：
 *   showBrand,  // true：標題最前面印通路名（首頁把不同品牌混在一起，上面沒有品牌小標）
 *   hidden,     // true：卡片帶 hidden（由瀏覽器端決定要不要顯示）
 *   brand,      // { reconciledAt, state }：卡片另外帶所屬品牌的 data-reconciled 與 data-state
 * }
 *
 * 卡片上的 data-* 屬性（瀏覽器端只靠這些判斷，promo-core.js 的 fromDataset() 會把它們還原成紀錄）：
 *   data-promo、data-ch、data-from、data-until、data-eff、data-weekdays、data-dates、data-timed、
 *   data-first、data-checked、data-method、data-confirmed，有付款限制時另加 data-pay="1"，買一送一的另加 data-bogo="1"。
 * 收合時看得到：p-title（p-shop）、p-pay、p-line（p-status p-from p-time p-due）、p-limit、收合鈕（p-tag）；瀏覽器端加的 p-note 也不收合。
 * 展開後：p-body 裡的 p-what（p-mech）、p-when、p-facts（p-how p-member p-stores）、p-cond、p-src（p-checked）、p-conf。
 * 卡片裡另有四個 id（卡片 id 加底線與一個字母）：標題 _t、收合鈕 _m、官方來源連結 _s、官方門市名單連結 _l，
 * 只給 aria-labelledby 用（名稱＝自己的文字＋這張卡片的標題）。
 */
export function promoCard(p, ctx) {
  if (promoCardProblem(p)) return '';
  const c = ctx || {};
  const h = ['h2', 'h3', 'h4', 'h6'].includes(c.heading) ? c.heading : 'h3';
  const prefix = typeof c.idPrefix === 'string' && /^[a-z][a-z-]*$/.test(c.idPrefix) ? c.idPrefix : 'p-';
  const brandName = text(c.brandName);
  const when = promoWhenText(p);
  if (!when || !brandName) return '';
  const eff = effectiveUntil(p);
  const timeText = text(p.timeText);
  const pay = text(p.payLimit);
  const how = text(p.howLimit);
  const confirmed = p.confirmed === true;
  const today = isDate(c.today) ? c.today : null;
  const status = today ? promoStatus(p, today) : '';
  const statusText = today ? promoStatusText(status, { next: nextDay(p, today), from: p.validFrom }) : '';

  const attrs = [
    `id="${esc(prefix + p.id)}"`, 'data-promo', `data-ch="${esc(p.channelId)}"`,
    `data-from="${esc(p.validFrom || '')}"`, `data-until="${esc(p.validUntil || '')}"`, `data-eff="${esc(eff || '')}"`,
    `data-weekdays="${esc(Array.isArray(p.weekdays) ? p.weekdays.join(',') : '')}"`, `data-dates="${esc(Array.isArray(p.onDates) ? p.onDates.join(',') : '')}"`,
    `data-timed="${timeText ? '1' : '0'}"`, `data-first="${esc(p.firstSeenAt)}"`, `data-checked="${esc(p.source.verifiedAt)}"`,
    `data-method="${esc(p.source.method)}"`, `data-confirmed="${confirmed ? '1' : '0'}"`,
    ...(pay ? ['data-pay="1"'] : []),
    ...(isBogo(p) ? ['data-bogo="1"'] : []),
    ...(c.brand ? [`data-reconciled="${esc(isDate(c.brand.reconciledAt) ? c.brand.reconciledAt : '')}"`, `data-state="${esc(text(c.brand.state))}"`] : []),
    ...(c.hidden || status === 'ended' ? ['hidden'] : []),
  ].join(' ');

  const items = list(p.items);
  const what = `<p class="p-what"><span class="p-mech">${esc(T.mechanic[p.mechanic])}</span>${esc(text(p.summary))}${items.length ? `<br>${esc(fill(items.length > 1 ? T.card.itemsSome : T.card.itemOnly, { items: items.join(T.date.join) }))}` : ''}</p>`;

  // 收合時的那一行：狀態（瀏覽器端填）、時段、到期日。收錄時還沒開始的，靜態頁先寫起始日，不讓「到 12/30」看起來像已經開始；
  // 瀏覽器端填了狀態就把它收起來
  const notYet = !today && isDate(p.validFrom) && p.validFrom > p.source.verifiedAt && p.validFrom !== eff;
  const line = `<p class="p-line"><span class="p-status" data-p-status>${esc(statusText)}</span>${notYet ? `<span class="p-from" data-p-from>${esc(fill(T.card.dueFrom, { day: promoDay(p.validFrom) }) + T.card.sep)}</span>` : ''}${timeText ? `<span class="p-time">${esc(timeText)}</span>${T.card.sep}` : ''}<span class="p-due">${esc(promoDueText(p))}</span></p>`;
  const limit = promoLimitText(p);

  // 每張卡片的連結文字都一樣（「官方來源：某品牌官方活動頁」），脫離卡片就分不出是哪一筆：
  // 連結的名稱由「自己的文字＋這張卡片的標題」組成（aria-labelledby），看得見的字不變。
  // 底線不會出現在活動 id 裡，所以這三個 id 不會和任何卡片的 id 撞在一起
  const uid = esc(prefix + p.id);
  const named = (k) => `id="${uid}_${k}" aria-labelledby="${uid}_${k} ${uid}_t"`;
  const member = p.needsMembership === true ? text(p.memberNote) : p.needsMembership === false ? T.card.memberOpen : T.card.memberUnstated;
  const s = p.storeScope;
  const listUrl = safeUrl(s.listUrl);
  const stores = s.type === 'all' ? esc(T.card.storesAll)
    : s.type === 'unstated' ? esc(T.card.storesUnstated)
      : `${esc(text(s.note))}${listUrl ? ` <a ${named('l')} href="${esc(listUrl)}" target="_blank" rel="noopener nofollow">${esc(T.card.storesList)} ↗</a>` : ''}`;
  const facts = `<ul class="p-facts">${how ? `<li class="p-how">${esc(how)}</li>` : ''}<li class="p-member">${esc(member)}</li><li class="p-stores">${stores}</li></ul>`;

  const conds = list(p.conditions);
  const li = (x) => `<li>${esc(x)}</li>`;
  const cond = conds.length ? `\n  <ul class="p-cond">${conds.map(li).join('')}</ul>` : '';

  const url = safeUrl(p.source.url);
  const pdf = p.source.method === 'pdf' || /\.pdf$/i.test(url.split(/[?#]/)[0]);
  const src = `<p class="p-src"><a ${named('s')} href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(fill(pdf ? T.card.sourcePdf : T.card.sourcePage, { brand: brandName }))} ↗</a><span class="p-checked">${esc(fill(T.card.checked, { date: promoDay(p.source.verifiedAt, { plain: true }) }))}</span></p>`;

  // 圖片來源一定標明；還沒複核的再多一句。其餘只有信心不是「高」的才標（沿用全站的說法）
  const conf = confOf(p);
  const confHtml = conf.length ? `\n  <p class="p-conf">${conf.map(([, full]) => `<span>${esc(full)}</span>`).join('')}</p>` : '';
  const summary = `<summary ${named('m')}><span class="p-more-t">${esc(conds.length ? fill(T.card.more, { n: conds.length }) : T.card.moreNone)}</span>${conf.length ? `<span class="p-tag">${esc(conf.map(([tag]) => tag).join(T.card.sep))}</span>` : ''}</summary>`;

  return `<article class="p-card" ${attrs}>
  <${h} class="p-title" id="${uid}_t">${c.showBrand === true ? `<span class="p-shop">${esc(brandName)}</span>` : ''}${esc(text(p.title))}</${h}>${pay ? `\n  <p class="p-pay">${esc(pay)}</p>` : ''}
  ${line}${limit ? `\n  <p class="p-limit">${esc(limit)}</p>` : ''}
  <details class="p-more">${summary}<div class="p-body">
  ${what}
  <p class="p-when">${esc(when)}</p>
  ${facts}${cond}
  ${src}${confHtml}
  </div></details>
</article>`;
}
