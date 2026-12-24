// 省錢羅盤｜店家活動的期間解析（純函式，不連網路、沒有任何相依；驗證、每日對照與測試共用）
//
// 用途：活動紀錄的 period.text 是逐字抄錄的官方期間字串。這裡把它解析成起訖日，
// 由驗證規則比對「解析結果是否等於紀錄的 validFrom／validUntil」，防止期間抄錯或手動改日期去湊。
// 原則是寧可判定不了也不要猜：字串裡有兩組期間、還剩其他日期、日期不存在、結束日早於起始日，
// 一律回報無法判定（{ ambiguous: 理由 }），那一筆就不能上架。
//
// 三個函式的簽名與回傳值是凍結的介面，支援的寫法與 53 個案例見 tests/promo-dates.test.mjs。

const pad = (n) => String(n).padStart(2, '0');
const lastDom = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const realDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= lastDom(y, m);
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const addDays = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
const isIsoDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** parsePeriod 回報「字串裡的日期沒有年份」時用的理由；resolvePeriod 與驗證規則靠它分辨「缺年份」和其他無法判定的情況。 */
export const NO_YEAR = '沒有年份';

// 西元四位數或民國三位數；解析出來的年份必須落在這個範圍，否則當成無法判定
// （「滿199 12/25-12/27」的 199 會被看成民國 199 年，這一條擋下）
const YEAR_MIN = 2000;
const YEAR_MAX = 2099;
const toYear = (s) => (s == null ? null : Number(s) < 1000 ? Number(s) + 1911 : Number(s));
const yearOk = (y) => y == null || (y >= YEAR_MIN && y <= YEAR_MAX);

// 起訖之間的分隔符號
const SEP = '(?:-|–|—|－|~|～|▼|▶|▸|►|→|➜|至|到)';
// 日期後面可以有星期「(三)」與時刻「10:00」
const WD = '(?:\\s*[（(][一二三四五六日][）)])?';
const TM = '(?:\\s*\\d{1,2}[:：]\\d{2})?';
// 年（可省略）月日。年份後面可以接 / . - 年，或一個空白（「2026 10.1」）；「年」「月」「日」前後可以有空白
const YMD = '(?:(\\d{4}|1\\d{2})\\s*(?:[/.年-]\\s*|\\s))?(\\d{1,2})\\s*[/.月]\\s*(\\d{1,2})(?:\\s*日)?';
const RANGE = new RegExp(`${YMD}${WD}${TM}\\s*${SEP}\\s*${YMD}${WD}`, 'g');
// 只寫到月份：「2026.12~2027.02」
const MONTHS = new RegExp(`(\\d{4})[.](\\d{1,2})\\s*${SEP}\\s*(\\d{4})[.](\\d{1,2})(?![./\\d])`, 'g');
const UNTIL = new RegExp(`(?:即日起)?\\s*(?:至|到)\\s*${YMD}`, 'g');
const FROM = new RegExp(`${YMD}${WD}\\s*起`, 'g');
const SINGLE = new RegExp(`${YMD}${WD}`, 'g');
// 完整的 ISO 日期「2026-12-18」（全聯頁面的寫法）：先換成「2026/12/18」再解析。只認年份四位、月日各兩位都寫齊的，
// 前面不得接數字、英文字母或連字號，後面不得接數字或「-數字」（兩個完整日期用連字號相連的例外）；
// 「2026-12」「12-18」「2026-1-2」「A2026-12-18」「2026-12-18-001」都不認，避免把編號、電話或區間看成日期。
const ISO_YMD = /(?<![\dA-Za-z])(?<!(?<!20\d{2}-\d{2}-\d{2}\s*)-)(20\d{2})-(\d{2})-(\d{2})(?![\dT])(?!-(?!20\d{2}-\d{2}-\d{2}(?!\d))\d)/g;
const unIso = (s) => s.replace(ISO_YMD, '$1/$2/$3');
// 解析完還剩下像日期的東西（「兌換至 12/30」「或 12/31」）就不能算數
const DATEISH = /\d{1,2}\s*[/.月]\s*\d{1,2}/;
// 單一日期後面緊接分隔符號與數字（「2026/12/24-26」）：結束日只寫了日，不能當成單日活動。
// 後面是時刻（「12/24 -20:00」）的不算
const DANGLING = new RegExp(`^\\s*${SEP}\\s*\\d{1,2}(?![\\d:：])`);

/**
 * 解析官方的活動期間字串。
 * refYear：字串沒有年份時用的參考年（不給就回報 NO_YEAR）。
 * 回傳 { from, until, precision: 'day'|'month', yearInferred, rolled } 或 { ambiguous: 理由 }。
 *   from／until：'YYYY-MM-DD'；只寫「至某日」時 from 是 null，只寫「某日起」時 until 是 null。
 *   yearInferred：年份是由 refYear 補上的。
 *   rolled：結束日沒寫年份、月日又比起始日小，所以算成隔年。
 */
export function parsePeriod(text, { refYear } = {}) {
  const s = unIso(String(text ?? ''));
  const out = [];
  let used = s;

  for (const m of s.matchAll(MONTHS)) {
    const [, y1, m1, y2, m2] = m.map(Number);
    if (!yearOk(y1) || !yearOk(y2)) out.push({ ambiguous: '年份不合理' });
    else if (m1 < 1 || m1 > 12 || m2 < 1 || m2 > 12) out.push({ ambiguous: '日期不存在' });
    else {
      const from = iso(y1, m1, 1);
      const until = iso(y2, m2, lastDom(y2, m2));
      out.push(until < from ? { ambiguous: '結束日早於起始日' } : { from, until, precision: 'month', yearInferred: false, rolled: false });
    }
    used = used.replace(m[0], ' ');
  }

  for (const m of used.matchAll(RANGE)) {
    let y1 = toYear(m[1]);
    let y2 = toYear(m[4]);
    const [m1, d1, m2, d2] = [m[2], m[3], m[5], m[6]].map(Number);
    let yearInferred = false;
    let rolled = false;
    if (!yearOk(y1) || !yearOk(y2)) { out.push({ ambiguous: '年份不合理' }); continue; }
    if (y1 == null && y2 == null) {
      if (!refYear) { out.push({ ambiguous: NO_YEAR }); continue; }
      y1 = refYear;
      yearInferred = true;
    }
    // 只有結束日寫了年份：起始日的月日比結束日大，就是前一年
    if (y1 == null) y1 = (m1 > m2 || (m1 === m2 && d1 > d2)) ? y2 - 1 : y2;
    // 只有起始日有年份：結束日的月日比起始日小，就是隔年
    if (y2 == null) { rolled = m2 < m1 || (m2 === m1 && d2 < d1); y2 = rolled ? y1 + 1 : y1; }
    if (!realDate(y1, m1, d1) || !realDate(y2, m2, d2)) { out.push({ ambiguous: '日期不存在' }); continue; }
    const from = iso(y1, m1, d1);
    const until = iso(y2, m2, d2);
    if (until < from) { out.push({ ambiguous: '結束日早於起始日' }); continue; }
    out.push({ from, until, precision: 'day', yearInferred, rolled });
  }
  used = used.replace(RANGE, ' ');

  // 只有一個日期的三種寫法，依序試；前一種有結果就不再試下一種
  const one = (re, make) => {
    for (const m of used.matchAll(re)) {
      let y = toYear(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      let yearInferred = false;
      if (!yearOk(y)) { out.push({ ambiguous: '年份不合理' }); continue; }
      if (y == null) {
        if (!refYear) { out.push({ ambiguous: NO_YEAR }); continue; }
        y = refYear;
        yearInferred = true;
      }
      if (!realDate(y, mo, d)) { out.push({ ambiguous: '日期不存在' }); continue; }
      out.push({ ...make(iso(y, mo, d)), precision: 'day', yearInferred, rolled: false });
    }
    used = used.replace(re, ' ');
  };
  if (!out.length) one(UNTIL, (d) => ({ from: null, until: d }));
  if (!out.length) one(FROM, (d) => ({ from: d, until: null }));
  if (!out.length) {
    // 單一日期：整個字串只有一個日期（「2026/12/24 (四)」）→ 單日活動，起訖同一天
    const ms = [...used.matchAll(SINGLE)];
    if (ms.length === 1) {
      if (DANGLING.test(used.slice(ms[0].index + ms[0][0].length))) return { ambiguous: '結束日只寫了日，沒有寫月份' };
      one(SINGLE, (d) => ({ from: d, until: d }));
    }
  }

  if (!out.length) return { ambiguous: DATEISH.test(s) ? '有多個日期，請改用指定日期清單' : '找不到日期' };
  if (DATEISH.test(used)) return { ambiguous: '字串裡還有其他日期' };
  const bad = out.find((o) => o.ambiguous);
  if (bad) return { ambiguous: bad.ambiguous };
  const uniq = [...new Map(out.map((o) => [`${o.from}|${o.until}`, o])).values()];
  if (uniq.length !== 1) return { ambiguous: `有 ${uniq.length} 組不同的期間` };
  return uniq[0];
}

/**
 * 官方沒寫年份時用：候選年取 firstSeenAt（本站第一次看到這一筆的日期）的前一年、當年、隔年，
 * 各自解析後必須「恰有一個」同時滿足：
 *   起始日不晚於 firstSeenAt 加 31 天；結束日不早於 firstSeenAt；
 *   只有結束日的字串（「即日起至 1/5」），結束日不晚於 firstSeenAt 加 92 天。
 * 另外，只有起始日、又沒寫年份的字串（「12/1 起」），選出來的起始日距 firstSeenAt 超過 92 天就不算數：
 * 沒有結束日可以對照，隔太久的年份猜不準。
 * 零個或多於一個候選都回報無法判定。字串自己有年份時直接回傳 parsePeriod 的結果。
 */
export function resolvePeriod(text, firstSeenAt) {
  const direct = parsePeriod(text);
  if (!direct.ambiguous || direct.ambiguous !== NO_YEAR) return direct;
  if (!isIsoDate(firstSeenAt)) return { ambiguous: '沒有年份，也沒有可以推算年份的日期' };
  const y0 = Number(firstSeenAt.slice(0, 4));
  const hits = [];
  for (const y of [y0 - 1, y0, y0 + 1]) {
    const r = parsePeriod(text, { refYear: y });
    if (r.ambiguous) continue;
    const startOk = r.from == null || r.from <= addDays(firstSeenAt, 31);
    const endOk = r.until == null || r.until >= firstSeenAt;
    const untilOnlyOk = r.from != null || r.until == null || r.until <= addDays(firstSeenAt, 92);
    if (startOk && endOk && untilOnlyOk) hits.push(r);
  }
  if (hits.length !== 1) return { ambiguous: hits.length ? '年份有不只一個可能' : '沒有年份，而且推不出唯一的年份' };
  const [hit] = hits;
  if (hit.until == null && hit.from != null && hit.from < addDays(firstSeenAt, -92)) return { ambiguous: '沒有年份也沒有結束日，推算的起始日距第一次看到的日期太遠' };
  return hit;
}

const LISTED = new RegExp(YMD, 'g');
// 清單裡還剩用連字號寫的月日（「2026-12-18~12-30」的後半）：不能只回傳認得的那幾天
const DASHED_MD = /(?<![\d-])(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])(?![\d-])/;
const SEP_ONLY = new RegExp(`^\\s*(?:[（(][一二三四五六日][）)])?\\s*${SEP}\\s*$`);

/**
 * 解析指定日期清單（「2026/12/15、12/22、12/29」）。回傳由小到大的日期陣列，無法判定時回傳 null。
 * 第一個日期帶年份就沿用；後面的月份變小就跨到隔年。
 * 都沒寫年份時用 firstSeenAt 的前一年、當年、隔年三個候選，必須恰有一個滿足：
 *   第一天不晚於 firstSeenAt 加 31 天、最後一天不早於 firstSeenAt。
 * 任何一個日期不存在、日期沒有遞增、還剩下用連字號寫的月日、兩個日期之間是起訖分隔符號（那是期間，不是清單），都回傳 null。
 */
export function parseListedDates(text, firstSeenAt) {
  const s = unIso(String(text ?? ''));
  const ms = [...s.matchAll(LISTED)];
  if (!ms.length) return null;
  if (DASHED_MD.test(s.replace(LISTED, ' '))) return null;
  if (ms.some((m) => DANGLING.test(s.slice(m.index + m[0].length)))) return null; // 「12/24-26」：結束日只寫了日
  for (let i = 1; i < ms.length; i++) {
    const gap = s.slice(ms[i - 1].index + ms[i - 1][0].length, ms[i].index);
    if (SEP_ONLY.test(gap)) return null;
  }
  const build = (y0) => {
    const out = [];
    let y = y0;
    let lastMonth = null;
    for (const m of ms) {
      if (m[1]) y = toYear(m[1]);
      else if (y == null) return null;
      if (!yearOk(y)) return null;
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (!m[1] && lastMonth != null && mo < lastMonth) y += 1;
      lastMonth = mo;
      if (!realDate(y, mo, d)) return null;
      out.push(iso(y, mo, d));
    }
    for (let i = 1; i < out.length; i++) if (out[i] <= out[i - 1]) return null;
    return out;
  };
  if (ms[0][1]) return build(null);
  if (!isIsoDate(firstSeenAt)) return null;
  const y0 = Number(firstSeenAt.slice(0, 4));
  const hits = [y0 - 1, y0, y0 + 1].map(build)
    .filter((a) => a && a[0] <= addDays(firstSeenAt, 31) && a[a.length - 1] >= firstSeenAt);
  return hits.length === 1 ? hits[0] : null;
}
