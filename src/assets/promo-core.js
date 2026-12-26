// 省錢羅盤｜店家活動的日期與可見性判斷（純函式，沒有任何相依；合併、驗證、建置與瀏覽器端都用這一份）
//
// 這個檔不可以 import 別的模組：合併腳本的測試只會把它單獨複製到暫存專案。
// 這裡每個函式的簽名與回傳值是凍結的介面（規格 5.3）。這裡的「今天在期間內」只看日期，
// 不看時段、門市、付款方式與會員資格，所以畫面上只能說「今天在期間內」，不能說「今天適用」。

const DAY = 86400000;

/** 新鮮度門檻的預設值（設定檔 promos.config.json 的 fresh；呼叫端沒給或給的不是數字時用這一組）。 */
export const FRESH_DEFAULTS = Object.freeze({ agingDays: 2, hideDays: 4, contentNoteDays: 14, contentHideDays: 21 });

/**
 * effectiveUntil() 在「這筆紀錄沒有任何一天適用，或期間不明」時回傳的日期。
 * 它一定早於任何今天，所以呼叫端照「最後適用日早於今天就不列」的規則處理就會把這種紀錄擋下，不必另外判斷。
 * 驗證規則可以用 effectiveUntil(p) === NO_DAY 判斷「算不出最後適用日」。
 */
export const NO_DAY = '0001-01-01';

/** YYYY-MM-DD，而且是真的存在的那一天（Date.parse 對 2026-11-31 不回 NaN，會算成 12/1，所以要轉回來比對）。 */
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(Date.parse(s)).toISOString().slice(0, 10) === s;

/** YYYY-MM-DD 加上 n 天。 */
export const addDays = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);

/** 從 a 到 b 的天數（b 比較晚時是正數）。 */
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** ISO 星期：1 是週一、7 是週日。 */
export const isoWeekday = (date) => new Date(Date.parse(date)).getUTCDay() || 7;

const num = (v, fallback) => (Number.isFinite(v) && v >= 0 ? v : fallback);
const freshOf = (fresh) => ({
  agingDays: num(fresh?.agingDays, FRESH_DEFAULTS.agingDays),
  hideDays: num(fresh?.hideDays, FRESH_DEFAULTS.hideDays),
  contentNoteDays: num(fresh?.contentNoteDays, FRESH_DEFAULTS.contentNoteDays),
  contentHideDays: num(fresh?.contentHideDays, FRESH_DEFAULTS.contentHideDays),
});

const from = (p) => (isDate(p?.validFrom) ? p.validFrom : null);
const until = (p) => (isDate(p?.validUntil) ? p.validUntil : null);
// 不是「官方沒寫結束日」的活動卻沒有結束日：期間不明（例如保留中、期間還沒補齊的紀錄），當成沒有任何一天適用
const unknownPeriod = (p) => !p || (!until(p) && p.ongoing !== true);
const inRange = (p, date) => !(from(p) && date < from(p)) && !(until(p) && date > until(p));
// 指定日期、指定星期：陣列就是「有值」，空陣列表示沒有任何一天（寧可不列）
const onDay = (p, date) =>
  (!Array.isArray(p.onDates) || p.onDates.includes(date)) &&
  (!Array.isArray(p.weekdays) || p.weekdays.includes(isoWeekday(date)));

/** date 這一天在不在活動的適用日內：只看期間、指定日期與星期，不看時段。validFrom 是 null 視為已經開始。 */
export function appliesOn(p, date) {
  if (!isDate(date) || unknownPeriod(p)) return false;
  return inRange(p, date) && onDay(p, date);
}

/**
 * 最後一個適用日：沒有 weekdays／onDates 時就是 validUntil；有的話是期間內最後一個符合的日子。
 * 回傳 'YYYY-MM-DD'；官方沒寫結束日（ongoing）而且沒有指定日期時回傳 null；
 * 沒有任何一天適用或期間不明時回傳 NO_DAY。
 */
export function effectiveUntil(p) {
  if (unknownPeriod(p)) return NO_DAY;
  const end = until(p);
  if (Array.isArray(p.onDates)) {
    const days = p.onDates.filter((d) => isDate(d) && inRange(p, d) && onDay(p, d)).sort();
    return days.length ? days[days.length - 1] : NO_DAY;
  }
  if (!Array.isArray(p.weekdays)) return end;
  if (!p.weekdays.some((w) => Number.isInteger(w) && w >= 1 && w <= 7)) return NO_DAY;
  if (!end) return null;
  for (let i = 0; i < 7; i++) {
    const d = addDays(end, -i);
    if (from(p) && d < from(p)) break;
    if (p.weekdays.includes(isoWeekday(d))) return d;
  }
  return NO_DAY;
}

/** 從 date 起（含當天）下一個適用日；之後沒有適用日時回傳 null。 */
export function nextDay(p, date) {
  if (!isDate(date)) return null;
  const end = effectiveUntil(p);
  if (end === NO_DAY) return null;
  const start = from(p) && from(p) > date ? from(p) : date;
  if (end !== null && start > end) return null;
  if (Array.isArray(p.onDates)) {
    return p.onDates.filter((d) => isDate(d) && d >= start && inRange(p, d) && onDay(p, d)).sort()[0] ?? null;
  }
  if (!Array.isArray(p.weekdays)) return start;
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    if (end !== null && d > end) return null;
    if (p.weekdays.includes(isoWeekday(d))) return d;
  }
  return null;
}

/**
 * 活動在 today 的狀態：
 *   ended       today 晚於最後適用日（或沒有任何適用日、期間不明）
 *   upcoming    today 早於 validFrom
 *   today       today 在適用日內，而且沒有時段限制
 *   today-timed today 在適用日內，但有時段限制（timeText 有值）
 *   offday      在期間內，但 today 不是適用日
 */
export function promoStatus(p, today) {
  const end = effectiveUntil(p);
  if (!isDate(today) || (end !== null && end < today)) return 'ended';
  if (from(p) && today < from(p)) return 'upcoming';
  if (!appliesOn(p, today)) return 'offday';
  return p.timeText ? 'today-timed' : 'today';
}

/**
 * 品牌的清單對照新鮮度：對照日距 today 不到 agingDays 天是 fresh，不到 hideDays 天是 aging，其餘是 stale。
 * 沒有對照過（null 或不是日期）一律是 stale。
 */
export function brandFreshness(reconciledAt, today, fresh) {
  if (!isDate(reconciledAt) || !isDate(today)) return 'stale';
  const f = freshOf(fresh);
  const d = daysBetween(reconciledAt, today);
  if (d < f.agingDays) return 'fresh';
  return d < f.hideDays ? 'aging' : 'stale';
}

/**
 * 單筆內容的查核新鮮度：查核日距 today 不到 contentNoteDays 天是 ok，不到 contentHideDays 天是 note（加註），
 * 其餘是 hide（不列）。沒有查核日一律是 hide。
 */
export function contentFreshness(verifiedAt, today, fresh) {
  if (!isDate(verifiedAt) || !isDate(today)) return 'hide';
  const f = freshOf(fresh);
  const d = daysBetween(verifiedAt, today);
  if (d < f.contentNoteDays) return 'ok';
  return d < f.contentHideDays ? 'note' : 'hide';
}

/** 瀏覽時的「今天」：頁面建置日與裝置日期兩者較晚的那一個（裝置時鐘調回過去時，不會把過期的活動救回來）。 */
export function liveToday(builtDate, deviceDate) {
  const b = isDate(builtDate) ? builtDate : null;
  const d = isDate(deviceDate) ? deviceDate : null;
  if (!b || !d) return b || d;
  return b > d ? b : d;
}

/**
 * 「今天在期間內」的唯一判斷（含有時段限制與限定付款方式的）：店家活動頁的「今天」篩選、首頁的項數、查詢結果與附近清單都用這一個，
 * 同一個品牌在哪一頁看到的數字才會一樣。限時段、限付款的要在數字旁邊另外寫出來（liveCounts）。
 */
export function liveOn(p, today) {
  const s = promoStatus(p, today);
  return s === 'today' || s === 'today-timed';
}
/** list 裡 today 在期間內的項數 m，其中有時段限制的 timed 項、限定付款方式的 pay 項、限會員的 member 項（同一筆有好幾種時每一邊都算）。 */
export function liveCounts(list, today) {
  const live = (list || []).filter((p) => liveOn(p, today));
  return { m: live.length, timed: live.filter((p) => p.timeText).length, pay: live.filter((p) => p.payLimit).length, member: live.filter((p) => p.needsMembership === true).length };
}

const todayRank = (p, today) => (liveOn(p, today) ? 0 : 1);

/**
 * 排序（回傳新陣列）：today 當天在適用日內的在前，其次下一個適用日較早的，再來 firstSeenAt 新到舊，最後 id 字母序。
 * 沒有下一個適用日的排最後。
 */
export function sortPromos(list, today) {
  const key = (p) => ({ p, rank: todayRank(p, today), next: nextDay(p, today) ?? '9999-99-99', first: String(p.firstSeenAt ?? ''), id: String(p.id ?? '') });
  return [...(list || [])].map(key).sort((a, b) =>
    a.rank - b.rank ||
    (a.next < b.next ? -1 : a.next > b.next ? 1 : 0) ||
    (a.first > b.first ? -1 : a.first < b.first ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((x) => x.p);
}

/**
 * 店家活動頁與通路頁的排序（回傳新陣列）：today 當天在適用日內的在前，其中最後適用日近的在前、
 * 官方沒寫結束日的排這一組最後；其餘依下一個適用日。同一天的依 id。附近清單不用這一個，仍用 sortPromos()。
 */
export function sortBoard(list, today) {
  const LAST = '9999-99-99';
  const key = (p) => { const rank = todayRank(p, today); return { p, rank, at: (rank ? nextDay(p, today) : effectiveUntil(p)) ?? LAST, id: String(p.id ?? '') }; };
  return [...(list || [])].map(key).sort((a, b) =>
    a.rank - b.rank ||
    (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((x) => x.p);
}

/** 篩選「快結束」算幾天內（最後適用日在今天到今天加這麼多天）。 */
export const SOON_DAYS = 3;

/** 最後適用日在 today 起 SOON_DAYS 天內。已結束的、官方沒寫結束日的都不算。 */
export function endsSoon(p, today) {
  const end = effectiveUntil(p);
  return isDate(today) && end !== null && end !== NO_DAY && end >= today && end <= addDays(today, SOON_DAYS);
}

/**
 * 篩選「買一送一」：活動類型是買一送一，或標題、摘要提到「買一送一」「買 1 送 1」。
 * 條件裡提到的不算（多半是排除說明，例如「買一送一商品不列入」）。
 */
export function isBogo(p) {
  return p?.mechanic === 'bogo' || [p?.title, p?.summary].some((t) => typeof t === 'string' && /買\s*[一1１]\s*送\s*[一1１]/.test(t));
}

// brandState：{ state, reconciledAt }，也就是 data/site/promos.json 的 brands[] 那一項（多的欄位不看）。
// 品牌可以進首頁區塊與附近清單的條件：狀態是 ok，而且清單對照是 fresh
const brandLive = (brandState, today, fresh) =>
  !!brandState && brandState.state === 'ok' && brandFreshness(brandState.reconciledAt, today, fresh) === 'fresh';

// 單筆可以進首頁區塊與附近清單的共同條件：還沒結束、已複核、內容查核沒有過久
const recordLive = (p, today, fresh) =>
  !!p && p.confirmed === true && promoStatus(p, today) !== 'ended' && contentFreshness(p.source?.verifiedAt, today, fresh) === 'ok';

/**
 * 這一筆今天能不能出現在首頁區塊（規格 6.4）：
 * 今天在適用日內（含有時段的）、沒有付款限制、已複核、內容查核沒有過久，而且所屬品牌狀態是 ok、清單對照是 fresh。
 * p 是合併輸出的紀錄（含 confirmed）；brandState 是 { state, reconciledAt }。
 */
export function homeEligible(p, brandState, today, fresh) {
  if (!brandLive(brandState, today, fresh) || !recordLive(p, today, fresh)) return false;
  return liveOn(p, today) && !p.payLimit;
}

/**
 * 附近清單收合列的件數（規格 6.5）。list 是同一個品牌的紀錄。
 *   n：還沒結束、已複核、內容查核沒有過久的筆數。
 *   m、timed、pay、member：其中今天在期間內的筆數、有時段限制的筆數、限定付款方式的筆數、限會員的筆數（liveCounts，和店家活動頁同一個判斷）。
 * 品牌狀態不是 ok 或清單對照不是 fresh 時一律全部是 0（不寫件數）。
 * brandState 有 channel、紀錄有 channelId 時，只計入同一個品牌的紀錄。
 */
export function nearbyCounts(list, brandState, today, fresh) {
  const zero = { n: 0, m: 0, timed: 0, pay: 0, member: 0 };
  if (!brandLive(brandState, today, fresh)) return zero;
  const mine = (list || []).filter((p) => !brandState.channel || !p?.channelId || p.channelId === brandState.channel);
  const live = mine.filter((p) => recordLive(p, today, fresh));
  return { n: live.length, ...liveCounts(live, today) };
}

/**
 * 從活動卡片的 data-* 屬性（規格 6.1，凍結）還原成上面這些函式看得懂的最小紀錄。
 * d 是元素的 dataset，或有同名鍵的一般物件：
 *   from、until（空字串表示 null）、weekdays（「1,2」）、dates（「2026-12-15,2026-12-22」）、
 *   timed（「1」表示有時段）、pay（「1」表示有付款限制）、bogo（「1」表示買一送一）、confirmed（「1」表示已複核）、checked、first、ch。
 * until 是空的表示官方沒寫結束日（卡片只會由已上架的紀錄產生，不會是期間不明的）。
 * timeText、payLimit 只還原成有或沒有（true／null），不含原本的文字。
 */
export function fromDataset(d, id = '') {
  const list = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const rawUntil = String(d?.until ?? '');
  const rawWeekdays = list(d?.weekdays);
  const rawDates = list(d?.dates);
  return {
    id: String(id || ''),
    channelId: d?.ch || '',
    validFrom: isDate(d?.from) ? d.from : null,
    validUntil: isDate(rawUntil) ? rawUntil : null,
    // 屬性是空的才是「官方沒寫結束日」；有值但不是日期時當成期間不明（不列），不當成沒有期限
    ongoing: rawUntil === '',
    // 屬性有值就是有限制；裡面沒有一個看得懂的值時留空陣列（沒有任何一天適用），不當成每天適用
    weekdays: rawWeekdays.length ? rawWeekdays.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7) : null,
    onDates: rawDates.length ? rawDates.filter(isDate) : null,
    timeText: d?.timed === '1' ? true : null,
    payLimit: d?.pay === '1' ? true : null,
    confirmed: d?.confirmed === '1',
    mechanic: d?.bogo === '1' ? 'bogo' : null,
    firstSeenAt: isDate(d?.first) ? d.first : null,
    source: { verifiedAt: isDate(d?.checked) ? d.checked : null },
  };
}
