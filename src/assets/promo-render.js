// 省錢羅盤｜店家活動的卡片與文字（建置時與瀏覽器端用同一份，比照 render.js）
//
// 簽名、ctx 的形狀、卡片上的 data-* 屬性與 CSS 類別是凍結的介面，要改得先和其他用到的程式一起談。
//
// 守住的事：
// - 四樣不拆：內容、期限、條件、官方來源一定一起出現；.p-pay（付款限制）緊接在標題下面，.p-facts（怎麼買才算→會員→門市）永遠顯示、不收合。
// - 靜態 HTML 只印絕對日期；.p-status 留空，由瀏覽器端依當下日期填入（文字見 PROMO_TEXT.status）。
// - 不顯示官方標題、官方引句、官方圖片（source.title、source.quote、period.text 都不輸出）。
// - 所有文字經 esc()；連結只接受 https（safeUrl）；卡片裡的 <details> 不帶 cond 類別（那個類別展開時會發遊戲層事件）。
// - 文字一律取自 promo-text.js 的 PROMO_TEXT，日期判斷一律用 promo-core.js，不在這裡另寫一份。
// - 寧可不顯示：少了任何一樣必要的資料（期間、會員說明、門市說法、官方來源…）就整張不畫，不畫出缺一塊的卡片。
import { esc, safeUrl, confidenceLabel } from './render.js';
import { PROMO_TEXT, fill, promoDay } from './promo-text.js';
import { isDate, effectiveUntil, nextDay, promoStatus, NO_DAY } from './promo-core.js';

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
  else if (days.length) out += fill(T.card.whenWeekdays, { days: days.map((w) => fill(T.date.weekName, { w: T.date.weekdayNames[w - 1] })).join(T.date.join) });
  const eff = effectiveUntil(p);
  if ((dates.length || days.length) && eff && eff !== NO_DAY && eff !== until) out += fill(T.card.whenLastDay, { day: dayNear(eff, base) });
  const notes = [];
  if (p.period?.basis === 'year-inferred') notes.push(T.card.noteYearInferred);
  if (p.period?.basis === 'month-only') notes.push(T.card.noteMonthOnly);
  // 送到瀏覽器的那一份不帶官方原文（period.alt 的文字），只留 hasAlt 這個記號
  if (p.period?.alt || p.period?.hasAlt === true) notes.push(T.card.noteAlt);
  return [out, ...notes].join('。');
}

/**
 * 狀態用語（未跳脫）。status 是 promoStatus() 的回傳值；
 * info：{ timeText（有時段時的文字）, next（下一個適用日）, from（起始日） }。少了需要的資料就回傳空字串。
 */
export function promoStatusText(status, info = {}) {
  if (status === 'today') return T.status.today;
  if (status === 'today-timed') return text(info.timeText) ? fill(T.status['today-timed'], { timeText: text(info.timeText) }) : '';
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
 *   heading,    // 標題用的元素：'h3' | 'h4' | 'h6'
 *   variant,    // 'full'（條件全部列出）| 'compact'（只印第一條，其餘收進 <details class="p-cond">）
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
 *   data-first、data-checked、data-method、data-confirmed，有付款限制時另加 data-pay="1"。
 * 類別：p-card p-title p-shop p-mech p-what p-when p-status p-time p-facts p-pay p-how p-member p-stores
 *       p-cond p-src p-checked p-conf p-note
 * 卡片裡另有三個 id（卡片 id 加底線與一個字母）：標題 _t、官方來源連結 _s、官方門市名單連結 _l，
 * 只給連結的 aria-labelledby 用（連結的名稱＝連結自己的文字＋這張卡片的標題）。
 */
export function promoCard(p, ctx) {
  if (promoCardProblem(p)) return '';
  const c = ctx || {};
  const h = ['h3', 'h4', 'h6'].includes(c.heading) ? c.heading : 'h3';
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
  const statusText = today ? promoStatusText(status, { timeText, next: nextDay(p, today), from: p.validFrom }) : '';

  const attrs = [
    `id="${esc(prefix + p.id)}"`, 'data-promo', `data-ch="${esc(p.channelId)}"`,
    `data-from="${esc(p.validFrom || '')}"`, `data-until="${esc(p.validUntil || '')}"`, `data-eff="${esc(eff || '')}"`,
    `data-weekdays="${esc(Array.isArray(p.weekdays) ? p.weekdays.join(',') : '')}"`, `data-dates="${esc(Array.isArray(p.onDates) ? p.onDates.join(',') : '')}"`,
    `data-timed="${timeText ? '1' : '0'}"`, `data-first="${esc(p.firstSeenAt)}"`, `data-checked="${esc(p.source.verifiedAt)}"`,
    `data-method="${esc(p.source.method)}"`, `data-confirmed="${confirmed ? '1' : '0'}"`,
    ...(pay ? ['data-pay="1"'] : []),
    ...(c.brand ? [`data-reconciled="${esc(isDate(c.brand.reconciledAt) ? c.brand.reconciledAt : '')}"`, `data-state="${esc(text(c.brand.state))}"`] : []),
    ...(c.hidden || status === 'ended' ? ['hidden'] : []),
  ].join(' ');

  const items = list(p.items);
  const what = `<p class="p-what">${esc(text(p.summary))}${items.length ? `<br>${esc(fill(items.length > 1 ? T.card.itemsSome : T.card.itemOnly, { items: items.join(T.date.join) }))}` : ''}</p>`;
  const whenHtml = `<p class="p-when"><span class="p-status" data-p-status>${esc(statusText)}</span>${esc(when)}${timeText ? `<br><span class="p-time">${esc(timeText)}</span>` : ''}</p>`;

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
  let cond = '';
  if (conds.length && c.variant === 'compact') {
    cond = `\n  <ul class="p-cond">${li(conds[0])}</ul>`;
    if (conds.length > 1) cond += `\n  <details class="p-cond"><summary>${esc(fill(T.card.moreConditions, { n: conds.length - 1 }))}</summary><ul>${conds.slice(1).map(li).join('')}</ul></details>`;
  } else if (conds.length) {
    cond = `\n  <ul class="p-cond">${conds.map(li).join('')}</ul>`;
  }

  const url = safeUrl(p.source.url);
  const pdf = p.source.method === 'pdf' || /\.pdf$/i.test(url.split(/[?#]/)[0]);
  const src = `<p class="p-src"><a ${named('s')} href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(fill(pdf ? T.card.sourcePdf : T.card.sourcePage, { brand: brandName }))} ↗</a><span class="p-checked">${esc(fill(T.card.checked, { date: promoDay(p.source.verifiedAt, { plain: true }) }))}</span></p>`;

  // 圖片來源一定標明；還沒複核的再多一句。其餘只有信心不是「高」的才標（沿用全站的說法）
  const conf = [];
  if (p.source.method === 'image') conf.push(T.card.confImage);
  else if (p.source.confidence !== 'high') conf.push(confidenceLabel(p.source).text);
  if (!confirmed) conf.push(T.card.confUnconfirmed);
  const confHtml = conf.length ? `\n  <p class="p-conf">${conf.map((x) => `<span>${esc(x)}</span>`).join('')}</p>` : '';

  return `<article class="p-card" ${attrs}>
  <${h} class="p-title" id="${uid}_t">${c.showBrand === true ? `<span class="p-shop">${esc(brandName)}</span>` : ''}<span class="p-mech">${esc(T.mechanic[p.mechanic])}</span>${esc(text(p.title))}</${h}>${pay ? `\n  <p class="p-pay">${esc(pay)}</p>` : ''}
  ${what}
  ${whenHtml}
  ${facts}${cond}
  ${src}${confHtml}
</article>`;
}
