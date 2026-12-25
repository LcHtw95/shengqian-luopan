#!/usr/bin/env node
// 驗證 data/catalog/*.json（以及合併後的 data/site）是否符合 docs/DATA_SCHEMA.md。
// 用法：node scripts/validate-research.mjs <file> [<file> ...]
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadPromoConfig, promoBrand, URGENCY_WORDS, PROMO_HYPE, RELATIVE_DAY_WORDS,
  PROMO_MECHANICS, PROMO_PERIOD_BASES, PROMO_HOLD_REASONS, PROMO_STORE_SCOPES, PROMO_METHODS, PROMO_ACKS,
  PROMO_TIERS, PROMO_OFF_REASONS, PROMO_BRAND_STATES, PROMO_CARD_UNSTATED, PROMO_CARD_WORDS, promoCardNeedsLimit, promoNamedCard,
} from './promo-config.mjs';
import { parsePeriod, resolvePeriod, parseListedDates, NO_YEAR } from './promo-dates.mjs';
import { effectiveUntil, contentFreshness, brandFreshness, daysBetween, addDays, NO_DAY } from '../src/assets/promo-core.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ch = JSON.parse(readFileSync(join(root, 'data/channels.json'), 'utf8'));
const knownIds = new Set([...ch.channels.map((c) => c.id), ...ch.categories.map((c) => c.id)]);
const catIds = new Set(ch.categories.map((c) => c.id));
const channelIds = new Set(ch.channels.map((c) => c.id));

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v) => typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v));
// 店家活動用的日期判斷：還要是真的存在的那一天。Date.parse 對 2026-11-31 不回 NaN（會算成 12/1），
// 這種日期進了 onDates 會讓畫面寫出不存在的「下次」。其他種類的資料沿用上面的 isDate，不受影響。
const isDay = (v) => isDate(v) && new Date(Date.parse(v)).toISOString().slice(0, 10) === v;
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isUrl = (v) => typeof v === 'string' && /^https:\/\/[^\s]+$/.test(v);
const ID = /^[a-z0-9][a-z0-9-]*$/;

// 顯示給讀者看的文字不可出現整理過程的內部用語，也不用非台灣的說法（例：「線下」應寫「實體」）。
// source 底下的欄位（含 source.note）不顯示，不在檢查範圍。
export const BANNED_WORDING = ['本筆', '同上', '待複核', '未能讀取', '此處參照', '低信心', '搜尋摘要', '搜尋結果摘要', '線下'];
const NOT_DISPLAYED = new Set(['source', 'researchNotes', 'blockedHosts', 'newChannels']);
// 店家活動另外不顯示的鍵：官方期間原文、清單鍵、保留說明、被取代的 id
const PROMO_NOT_DISPLAYED = new Set([...NOT_DISPLAYED, 'period', 'sourceKey', 'hold', 'supersedes']);
export function wordingIssues(node, path = '', skip = NOT_DISPLAYED) {
  const out = [];
  if (typeof node === 'string') {
    const hit = BANNED_WORDING.filter((w) => node.includes(w));
    if (hit.length) out.push(`${path}: 顯示文字含內部或非台灣用語「${hit.join('」「')}」（整理過程的說明請寫在 source.note）`);
  } else if (Array.isArray(node)) {
    node.forEach((v, i) => out.push(...wordingIssues(v, `${path}[${i}]`, skip)));
  } else if (node && typeof node === 'object') {
    const here = node.id || node.channelId ? `${path}(${node.id || node.channelId})` : path;
    for (const [k, v] of Object.entries(node)) if (!skip.has(k)) out.push(...wordingIssues(v, `${here}.${k}`, skip));
  }
  return out;
}

// 「不需資格或登錄」是網站上的正面說法，完全看 audience 與 needRegistration。
// 條件寫了要另外申請、申辦或設定自動扣繳才有的回饋，不能標成 all（否則會被列為不需資格的最高回饋）。
const GATED = /須申請|需申請|須申辦|需申辦|電子(?:化)?帳單|帳單\s*e\s*化|自動扣繳/;
const NOT_GATED = /(?:不需|不須|不必|不用|無須|無需|免)(?:另外|另行|再)?(?:申請|申辦|設定|使用)[^，。；、]*/g;
export const gatedRequirement = (r) => (r.requirements || []).find((q) => typeof q === 'string' && GATED.test(q.replace(NOT_GATED, ''))) || null;
// 帳戶級距的條件文字提到月數或天數時，優惠給幾個月不能靠程式猜
const MENTIONS_PERIOD = /[\d一二兩三四五六七八九十]+\s*(?:個月|天)/;

// ---------- 店家活動（kind = "promos"，規格見 docs/DATA_SCHEMA.md） ----------
// 這一段的規則都不看今天的日期，只看紀錄自己的日期彼此的關係：
// 主線上的檔不會因為時間經過而自己變成不合格（過期、太舊這些由合併與建置依當天日期處理）。
const SOURCE_KEY = /^[a-z0-9][a-z0-9-]{1,39}$/;
const PROMO_FILE_KEYS = ['kind', 'channelId', 'promos'];
const PROMO_KEYS = ['id', 'sourceKey', 'title', 'summary', 'mechanic', 'items', 'validFrom', 'validUntil', 'ongoing', 'period', 'weekdays', 'onDates', 'timeText', 'howLimit', 'conditions', 'needsMembership', 'memberNote', 'payLimit', 'storeScope', 'firstSeenAt', 'withdrawnAt', 'supersedes', 'hold', 'source'];
const PROMO_SOURCE_KEYS = ['url', 'title', 'type', 'method', 'image', 'verifiedAt', 'confidence', 'quote', 'ack', 'note'];
const CONTROL = /[\u0000-\u001f\u007f]/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const chars = (s) => [...s].length;
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
// 比對用的路徑：解開百分比編碼、連續的斜線併成一條、去掉結尾的斜線、轉小寫。
// 「//」「/stores//allevent.jspx」「AllEvent.jspx」「allevent%2Ejspx」在多數伺服器上都回到同一頁，不能靠這些寫法繞過 V9。
const pathOf = (x) => { let p = x.pathname; try { p = decodeURIComponent(p); } catch { /* 解不開就照原樣比 */ } return p.replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase(); };
// 清單入口的比對只看主機與路徑：同一個路徑換個查詢參數仍然是清單頁
const pageOf = (u) => { try { const x = new URL(u); return `${x.hostname}${pathOf(x)}`; } catch { return ''; } };
// 沒有查詢參數的 index、default、home（含副檔名）就是首頁
const HOME_FILE = /^\/(?:index|default|home)(?:\.[a-z0-9]{1,5})?$/;

// 關鍵字交叉檢查（V18 到 V21）：畫面上的「今天在活動期間內」與首頁、附近清單的篩選完全取決於結構化欄位，
// 文字提到付款工具、會員、星期或時段，而對應的欄位是空的，這一筆就不能進主線（真正的例外寫在 source.ack）。
// 比對前一律先正規化（全形轉半形、去掉零寬字元），所以下面的樣式只寫半形。詞表寧可多抓：誤判用 source.ack 放行。
// 看不見的字元：格式字元（零寬、雙向控制、標籤字元…）、行與段落分隔、韓文填充字元、組合連接字元
const HIDDEN = /[\p{Cf}\p{Zl}\p{Zp}\u034f\u115f\u1160\u3164\uffa0]/gu;
const fold = (v) => v.normalize('NFKC').replace(HIDDEN, '');
/**
 * 給人看的文字裡不該有的東西（V11）：外站的網址與網域、社群帳號、要人加好友、電話或帳號那樣的長數字、
 * 標籤用的角括號、看不見或會把文字反過來排的字元。官方內頁如果被動了手腳，這些最容易把人帶到別的地方去；
 * 要給讀者的連結一律放在 source.url 與 storeScope.listUrl（主機有白名單）。回傳原因的陣列。
 * 這是擋常見寫法的清單，不是完整的防線：換個說法總是寫得出來。真正的防線是主機白名單、原文比對、當天重讀與人工抽查。
 */
const DOMAIN = /[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\s?\.\s?(?:com|net|org|tw|cc|io|me|co|info|biz|shop|store|app|xyz|top|site|online|link|vip|club|live|page|gg|ly|cn|hk|jp|us|tv|dev|ai|gl|be|id|im|la|to|ws|asia|click|icu|fun|pro|win|bid|work|today)(?![a-z0-9])/i;
// 清單以外的結尾：後面接斜線的一律算網址；短的英文字結尾只認中間沒有空白的（「Dr. Men」不是網址）
const DOMAIN_MORE = [
  /(?<![a-z0-9])[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\//i,
  /[a-z0-9]\.(?:ee|is|men|space|cfd|lat|de)(?![a-z0-9])/i,
  /[a-z\u4e00-\u9fff]\.台[灣湾]/i,
  /(?:點|(?<![a-z])dot|[[(]\s?\.\s?[\])]|。)\s?(?:com|net|org|tw|cc|ee)(?![a-z0-9])/i,
  /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/,
];
const CONTACT_WORDS = [
  /加(?:入|為|個)?\s*(?:官方)?\s*(?:line|賴)?\s*(?:官方)?(?:帳號)?(?:為|成)?\s*好友|(?:加|私)\s*個?\s*(?:l\s*i\s*n\s*e|賴)|line\s*(?:id|搜尋)|私\s*訊|(?<![親秘])密我(?!們)|掃(?:描)?\s*(?:qr|二維碼)/i,
  /追蹤\s*(?:ig|fb|line|instagram|facebook|粉專|粉絲)|(?<![a-z])(?:telegram|whatsapp)(?![a-z])|(?<![a-z])wechat(?!\s*pay|[a-z])|微信(?!\s*(?:支付|pay))/i,
  // 「LINE:帳號」「賴 abc123」：冒號或「帳號」後面 4 個以上英數字；只隔空白的要同時有英文字母與數字（LINE POINTS、LINE Friends 是品名）
  /(?:(?<![a-z])(?:line|ig|instagram)|賴)\s*(?:官方)?\s*(?:帳號\s*:?|:)\s*(?!pay|points|bank|friends)[a-z0-9._-]{4,}/i,
  /(?:(?<![a-z])(?:line|ig|instagram)|賴)\s+(?!pay|points|bank|friends)(?=[a-z._-]*\d)(?=[\d._-]*[a-z])[a-z0-9._-]{4,}/i,
];
export function contactLike(v) {
  const out = [];
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v) || v.search(HIDDEN) >= 0) out.push('不可以有看不見的字元或改變文字方向的字元');
  if (/\p{Script=Cyrillic}/u.test(v)) out.push('不可以有西里爾字母（和英文字母長得一樣，會讓假網址看起來像真的）');
  const t = fold(v);
  if (/http|www\.|:\/\//i.test(t) || DOMAIN.test(t) || DOMAIN_MORE.some((re) => re.test(t))) out.push('不寫網址');
  if (/@/.test(t)) out.push('不寫社群帳號或電子郵件（@）');
  if (CONTACT_WORDS.some((re) => re.test(t))) out.push('不寫要人加好友、私訊或掃碼的話，也不寫社群帳號');
  if (/[<>]/.test(t)) out.push('不可以有角括號');
  // 電話、帳號：把連字號、空白、括號、點拿掉後有 8 個以上連著的數字。先拿掉日期（2026-12-18、2026/12/18）與時間（11:00-14:00），那些不是號碼
  const plain = t.replace(/(?<!\d)20\d{2}\s?[-/.]\s?\d{1,2}\s?[-/.]\s?\d{1,2}(?!\d)/g, '日').replace(/(?<!\d)\d{1,2}:\d{2}(?!\d)/g, '時');
  // 用斜線、逗號、頓號、波浪號、底線或「轉」隔開的只看 0 開頭的，不然「75/95/110/125 元」會被當成電話；先拿掉月/日與民國年/月/日，並要有 3 個以上連著的數字
  const phone = (plain.replace(/(?<![\d/])(?:1\d{2}\/)?(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])(?![\d/])/g, '日').match(/(?<![\d.,/])0\d(?:(?:[-‐-―\s().+/,、~_]{0,3}|\s?轉\s?)\d){6,}/g) || []).some((x) => /\d{3}/.test(x));
  if (phone || /\d(?:[-‐-―\s().+]{0,3}\d){7,}/.test(plain) || /[零〇一二三四五六七八九]{8,}/.test(t)) out.push('不寫連續 8 個以上的數字（電話、帳號，中間有連字號或空白的也算）');
  return out;
}
const PAY_WORDS = /聯名卡|信用卡|刷卡|簽帳|pay|支付|icash|悠遊|一卡通|卡友|持卡|刷[^,;，。；、\s]{0,6}卡|憑(?!卡)(?![^,;，。；、\s]{0,6}(?:會員|福利)卡)[^,;，。；、\s]{1,6}卡|街口|儲值|隨行卡|錢包/i;
// payLimit 說「不知道是哪一種」或根本沒寫出限制的寫法（V24 用）
const PAY_UNKNOWN = /未(?:說明|寫|提|標|註明)|沒有?(?:說明|寫|提|標|講|註明)|不明|不清楚|不確定|不知|不詳|^(?:無|沒有|不限|無限制|沒有限制|皆可|都可以|任何卡)$/;
// App 只抓「要用 App 才有」的寫法：條件裡順帶提到（例：綁在 App 付款不算）不算會員限制
const MEMBER_WORDS = /會員|金卡|黑卡|福利卡|星禮程|報手機|報電話|貴賓|(?<![a-z])vip(?![a-z])|openpoint|登入|帳號|點數|(?:限|須|需|請|透過|使用|下載|開啟|出示)[^,;，。；、]{0,8}(?<![a-z])app(?![a-z])|(?<![a-z])app\s*(?:限定|專屬|獨享|獨家|才有)/i;
/** timeText、howLimit 一律不得出現的星期用語（沒有 ack 可以放行，所以只收不會誤判的）。 */
const WEEKDAY_STRICT = /每週|每周|[週周][一二三四五六日末間]|星期|禮拜|平日|假日/;
// 「提到就要填 weekdays 或 onDates」的寫法另外多收：每逢、逢幾、每月幾日、括號裡的星期（緊接在日期後面的是註記，不算）、
// 「一至五」、英文縮寫。「每月限購一次」這種次數限制不算。
const WEEKDAY_WORDS = new RegExp([
  WEEKDAY_STRICT.source,
  '每逢|逢[一二三四五六日\\d]',
  '每月\\s*\\d|每月[^,;，。；、]{0,6}[日號]|每月第',
  '(?<![\\d日號]\\s{0,2})\\([一二三四五六日]\\)',
  '[一二三四五六]\\s*[至到~]\\s*[二三四五六日](?![件個杯份人次張盒組入瓶包片項種款名位點元折倍])',
  '(?<![a-z])(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?(?![a-z])',
].join('|'), 'i');
// 時刻與時段。「集滿 5 點」「滿 10 點兌換」「1 點心」是點數與品名，不是幾點鐘。
const TIME_WORDS = new RegExp([
  '\\d{1,2}:\\d{2}|點前|點後|點以後|點以前|時段',
  '(?<![集滿扣積贈送得每換饋高達共計抵需花]\\s*)(?<!\\d)\\d{1,2}\\s*點(?![數心餐選])',
  '[一二兩三四五六七八九十]{1,3}\\s*點(?:起|半|整|到|至|開始|開賣|之前|之後)',
  '(?<!\\d)\\d{1,2}\\s*時(?![數間尚令光刻])',
  '(?<![a-z\\d])\\d{1,2}(?:\\s*:\\s*\\d{2})?\\s*[ap]\\.?m\\.?(?![a-z])|(?<![a-z])[ap]\\.?m\\.?\\s*\\d{1,2}(?!\\d)',
  '(?:早餐|早午餐|午餐|晚餐|下午茶|宵夜|消夜)(?:時間|限定|供應)',
  '打烊|閉店前|關店前',
].join('|'), 'i');
const MD_DATE = /\d{1,2}\s*\/\s*\d{1,2}|\d{1,2}\s*月\s*\d{1,2}/;
const CLOCK = /\d{1,2}[:：]\d{2}/;
// 文字裡寫到的日期：「12/25」「2026/12/25」「12 月 25 日」，以及單獨的「15 日」「28 號」（「7 日內」「1 號餐」不是日期）
const DATE_TOKEN = /(?<![\d/])(?:\d{2,4}\s*[/年]\s*)?(\d{1,2})\s*[/月]\s*(\d{1,2})(?!\d)\s*[日號]?|(?<![\d月/.年-]\s*)(\d{1,2})\s*[日號](?![內圓元幣份鮮遊線櫃桌餐店出起前後])/g;
// 官方引句裡的日期，後面緊接著這些字才算「另外限定或排除某一天」（引句常常帶著整則公告的期間，日期本身不算）
const DATE_LIMIT = /^[^,;，。；]{0,8}(?:不適用|除外|不提供|不供應|不販售|不參加|不參與|暫停|公休|限定|才有)/;
/** 一段文字（已正規化）裡的日期 [月（單獨的「幾日」是 null）, 日, 原文, 日期之後的文字]。月、日不合理的（24/7、1/50）不算。 */
function datesIn(text) {
  const out = [];
  for (const m of text.matchAll(DATE_TOKEN)) {
    const month = m[1] === undefined ? null : Number(m[1]);
    const day = Number(m[1] === undefined ? m[3] : m[2]);
    if ((month === null || (month >= 1 && month <= 12)) && day >= 1 && day <= 31) out.push([month, day, m[0].trim(), text.slice(m.index + m[0].length)]);
  }
  return out;
}

/** 兩個字串的最長共同子字串長度（以 Unicode 字元計）。 */
function commonRun(a, b) {
  const x = [...a];
  const y = [...b];
  let best = 0;
  const row = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    let prev = 0;
    for (let j = 1; j <= y.length; j++) {
      const keep = row[j];
      row[j] = x[i - 1] === y[j - 1] ? prev + 1 : 0;
      if (row[j] > best) best = row[j];
      prev = keep;
    }
  }
  return best;
}

/**
 * 依紀錄的欄位拆解 id：<channelId>-<日期段>-<sourceKey>[-<短尾>][-r<n>]。
 * 回傳 { ok, tail, rev, base, series, error }。
 *   base：去掉修訂尾碼的 id；series：「sourceKey 加短尾」，同一則公告拆出來的同一筆跨修訂、跨期都相同。
 * 前綴一律用欄位組出來比對，不用連字號去切（sourceKey 本身可以有連字號）。
 */
export function promoIdInfo(p, channelId) {
  const fail = (error) => ({ ok: false, tail: null, rev: null, base: null, series: null, error });
  const id = typeof p?.id === 'string' ? p.id : '';
  const key = typeof p?.sourceKey === 'string' ? p.sourceKey : '';
  if (!ID.test(id)) return fail('id 格式錯誤');
  if (!SOURCE_KEY.test(key)) return fail('sourceKey 格式錯誤，無法檢查 id');
  const head = `${channelId}-`;
  if (!id.startsWith(head)) return fail(`必須以「${head}」開頭`);
  let rest = id.slice(head.length);
  const seg = rest.match(/^(ongoing|\d{8})-/);
  if (!seg) return fail('通路 id 之後必須是日期段（8 位數的日期，或 ongoing）');
  rest = rest.slice(seg[0].length);
  if (!(rest === key || rest.startsWith(`${key}-`))) return fail(`日期段之後必須接 sourceKey「${key}」`);
  rest = rest.slice(key.length);
  let rev = null;
  const r = rest.match(/-r(\d)$/);
  if (r) {
    rev = Number(r[1]);
    if (rev < 2) return fail('修訂尾碼只能是 -r2 到 -r9（短尾不得長得像修訂尾碼）');
    rest = rest.slice(0, -r[0].length);
  }
  let tail = null;
  if (rest) {
    const t = rest.match(/^-([a-z0-9]{1,8})$/);
    if (!t) return fail('sourceKey 之後只能接一段短尾（1 到 8 個小寫英數字）與修訂尾碼');
    if (/^r\d$/.test(t[1])) return fail('短尾不得長得像修訂尾碼（r 加一位數字）');
    tail = t[1];
  }
  const compact = (d) => d.replaceAll('-', '');
  const want = p.ongoing === true ? 'ongoing' : isDay(p.validFrom) ? compact(p.validFrom) : isDay(p.firstSeenAt) ? compact(p.firstSeenAt) : null;
  // 延長或更正（有修訂尾碼）而且官方只寫結束日：id 沿用被取代那一筆的日期段，它是舊紀錄的第一次看到日，不會晚於這一筆的
  const inherited = rev !== null && p.ongoing !== true && p.validFrom === null && /^\d{8}$/.test(seg[1]) && isDay(p.firstSeenAt) && seg[1] <= compact(p.firstSeenAt);
  if (want === null || (seg[1] !== want && !inherited)) return fail(`日期段和紀錄不一致（應該是 ${want ?? '起始日或第一次看到的日期'}：沒有結束日用 ongoing，其餘用 validFrom，validFrom 是 null 時用 firstSeenAt）`);
  const base = rev === null ? id : id.slice(0, -3);
  return { ok: true, tail, rev, base, series: `${key}|${tail ?? ''}`, error: null };
}

/** period.text（與 period.alt）是否和起訖日一致。回傳 { errors, rolled }；rolled 表示結束日是自動算成隔年的。 */
function promoPeriodIssues(p) {
  const { text, basis, alt } = p.period;
  const errors = [];
  const span = (r) => `${r.from ?? '（沒有起始日）'} 到 ${r.until ?? '（沒有結束日）'}`;
  const same = (r) => r.from === p.validFrom && r.until === p.validUntil;
  const cannot = (s, r) => `期間字串「${s}」解析不出唯一的期間（${r.ambiguous}）；請設 hold: date-ambiguous，或拆成多筆各抄一段乾淨的期間字串，不可以改起訖日去湊`;
  if (alt) {
    if (basis !== 'stated' && basis !== 'year-inferred') return { errors: ['有 period.alt 時 period.basis 只能是 stated 或 year-inferred'], rolled: false };
    const parts = [text, alt.text].map((s) => {
      const direct = parsePeriod(s);
      if (direct.ambiguous === NO_YEAR) return { s, r: resolvePeriod(s, p.firstSeenAt), inferred: true };
      return { s, r: direct, inferred: false };
    });
    for (const { s, r } of parts) {
      if (r.ambiguous) errors.push(`${cannot(s, r)}（官方兩處寫的對不起來時設 hold: source-conflict）`);
      else if (r.precision !== 'day' || r.from === null || r.until === null) errors.push(`期間字串「${s}」必須有起有訖、寫到日，才能和另一處取交集`);
    }
    if (errors.length) return { errors, rolled: false };
    const inferred = parts.some((x) => x.inferred);
    if (basis === 'stated' && inferred) errors.push('period.basis 是 stated，但有一個期間字串沒有寫年份（請用 year-inferred）');
    if (basis === 'year-inferred' && !inferred) errors.push('period.basis 是 year-inferred，但兩個期間字串都寫了年份（請用 stated）');
    const from = parts[0].r.from > parts[1].r.from ? parts[0].r.from : parts[1].r.from;
    const until = parts[0].r.until < parts[1].r.until ? parts[0].r.until : parts[1].r.until;
    if (from > until) errors.push('官方兩處寫的期間沒有交集；請設 hold: source-conflict');
    else if (from !== p.validFrom || until !== p.validUntil) errors.push(`起訖日必須等於官方兩處期間的交集（${from} 到 ${until}）`);
    return { errors, rolled: parts.some((x) => x.r.rolled) };
  }
  let r = null;
  if (basis === 'listed-dates') {
    const dates = parseListedDates(text, p.firstSeenAt);
    if (!Array.isArray(p.onDates)) errors.push('period.basis 是 listed-dates 時 onDates 必填');
    else if (!dates) errors.push(`期間字串「${text}」解析不出指定日期清單`);
    else if (dates.length !== p.onDates.length || dates.some((d, i) => d !== p.onDates[i])) errors.push(`onDates 和期間字串解析的結果不一致（解析：${dates.join('、')}）`);
    else if (p.validFrom !== dates[0] || p.validUntil !== dates[dates.length - 1]) errors.push(`validFrom、validUntil 必須是指定日期裡最早與最晚的一天（${dates[0]}、${dates[dates.length - 1]}）`);
    return { errors, rolled: false };
  }
  if (basis === 'year-inferred') {
    const direct = parsePeriod(text);
    if (direct.ambiguous !== NO_YEAR) return { errors: [direct.ambiguous ? cannot(text, direct) : 'period.basis 是 year-inferred，但期間字串有寫年份（請用 stated）'], rolled: false };
    r = resolvePeriod(text, p.firstSeenAt);
  } else r = parsePeriod(text);
  if (r.ambiguous) return { errors: [r.ambiguous === NO_YEAR ? `期間字串「${text}」沒有寫年份；period.basis 請用 year-inferred` : cannot(text, r)], rolled: false };
  if (basis === 'month-only') {
    if (r.precision !== 'month') errors.push('period.basis 是 month-only，但期間字串寫到了日');
  } else if (r.precision !== 'day') errors.push('期間字串只寫到月份；period.basis 請用 month-only');
  if (errors.length) return { errors, rolled: false };
  if (basis === 'ongoing') {
    if (r.until !== null) errors.push('period.basis 是 ongoing，但期間字串有結束日');
    else if (r.from !== p.validFrom) errors.push(`validFrom 和期間字串解析的結果不一致（解析：${span(r)}）`);
  } else if (r.until === null) errors.push('期間字串沒有結束日；請用 ongoing: true 與 period.basis: ongoing');
  else if (!same(r)) errors.push(`validFrom、validUntil 和期間字串解析的結果不一致（解析：${span(r)}）；不可以改起訖日去湊`);
  return { errors, rolled: !!r.rolled };
}

/**
 * 一筆活動紀錄的檢查（V2 到 V14、V16 到 V22、V24）。err(路徑, 訊息)。
 * ctx.channelId：所屬品牌；ctx.brand：設定檔裡那個品牌（沒給就不檢查主機與清單入口）；
 * ctx.maxPeriodDays：期間長度上限（沒給就不檢查 V17）；ctx.site：合併輸出的紀錄（沒有 supersedes，不檢查它和修訂尾碼的關係）。
 * 回傳 promoIdInfo() 的結果。
 */
function checkPromoRecord(p, q, err, ctx) {
  if (!isObj(p)) { err(q, '必須是物件'); return null; }
  for (const k of PROMO_KEYS) if (!(k in p)) err(`${q}.${k}`, '必填（鍵一定要在；允許 null 的欄位填 null）');
  // V16：needsApp 只有 false 可以留著（true、"true"、1 都擋）；verified 是檔案層的舊欄位，紀錄層不論值是什麼都不認
  if ('needsApp' in p && p.needsApp !== false) err(`${q}.needsApp`, p.needsApp === true ? '只能用 App 的活動不在收錄範圍' : '只能是 false（只能用 App 的活動不在收錄範圍），或不要這個鍵');
  if (p.verified === false) err(`${q}.verified`, '店家活動沒有「未查核先上架」這條路');
  for (const k of Object.keys(p)) if (!PROMO_KEYS.includes(k) && k !== 'needsApp' && !(k === 'verified' && p.verified === false)) err(`${q}.${k}`, '不是活動紀錄的欄位');

  const held = p.hold !== null && p.hold !== undefined;
  const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v === v.trim() && !CONTROL.test(v) && chars(v) <= max;
  const need = (path, v, max) => { if (!text(v, max)) err(path, `必填，${max} 字以內（前後不留空白、不含換行）`); };
  const opt = (path, v, max) => { if (v !== null && !text(v, max)) err(path, `${max} 字以內的文字，或 null`); };
  const list = (path, v, maxItems, maxLen) => {
    if (!Array.isArray(v) || v.length > maxItems) { err(path, `必須是陣列，最多 ${maxItems} 項`); return []; }
    v.forEach((s, i) => { if (!text(s, maxLen)) err(`${path}[${i}]`, `${maxLen} 字以內的文字`); });
    return v.filter((s) => typeof s === 'string');
  };
  const dateOrNull = (path, v) => { if (v !== null && !isDay(v)) err(path, 'YYYY-MM-DD 或 null'); };

  // V2：型別、必填、列舉、字數
  if (!SOURCE_KEY.test(p.sourceKey || '')) err(`${q}.sourceKey`, '格式錯誤（小寫英數字與連字號，2 到 40 個字）');
  need(`${q}.title`, p.title, 30);
  need(`${q}.summary`, p.summary, 80);
  if (!PROMO_MECHANICS.includes(p.mechanic)) err(`${q}.mechanic`, PROMO_MECHANICS.join('|'));
  const items = list(`${q}.items`, p.items, 6, 30);
  dateOrNull(`${q}.validFrom`, p.validFrom);
  dateOrNull(`${q}.validUntil`, p.validUntil);
  if (typeof p.ongoing !== 'boolean') err(`${q}.ongoing`, '必須是布林');
  const period = isObj(p.period) ? p.period : null;
  if (!period) err(`${q}.period`, '必須是物件 { text, basis, alt }');
  else {
    for (const k of ['text', 'basis', 'alt']) if (!(k in period)) err(`${q}.period.${k}`, '必填');
    for (const k of Object.keys(period)) if (!['text', 'basis', 'alt'].includes(k)) err(`${q}.period.${k}`, '不是認得的欄位');
    // V10：逐字抄錄的期間字串 40 字以內
    if (period.text !== null && !text(period.text, 40)) err(`${q}.period.text`, '逐字抄錄的官方期間字串，40 字以內');
    if (!PROMO_PERIOD_BASES.includes(period.basis)) err(`${q}.period.basis`, PROMO_PERIOD_BASES.join('|'));
    if (period.alt !== null && period.alt !== undefined) {
      if (!isObj(period.alt) || !text(period.alt.text, 40) || !text(period.alt.where, 20)) err(`${q}.period.alt`, '必須是 { text（逐字抄錄，40 字以內）, where（在哪裡，20 字以內） } 或 null');
      else for (const k of Object.keys(period.alt)) if (k !== 'text' && k !== 'where') err(`${q}.period.alt.${k}`, '不是認得的欄位');
    }
  }
  const altOk = !!period && isObj(period.alt) && text(period.alt.text, 40);
  let weekdaysOk = p.weekdays === null;
  if (p.weekdays !== null) {
    weekdaysOk = Array.isArray(p.weekdays) && p.weekdays.length > 0 && p.weekdays.every((w, i) => Number.isInteger(w) && w >= 1 && w <= 7 && (i === 0 || w > p.weekdays[i - 1]));
    if (!weekdaysOk) err(`${q}.weekdays`, 'ISO 星期的陣列（1 是週一、7 是週日；至少一項、不重複、由小到大），或 null');
  }
  let onDatesOk = p.onDates === null;
  if (p.onDates !== null) {
    onDatesOk = Array.isArray(p.onDates) && p.onDates.length > 0 && p.onDates.every((d, i) => isDay(d) && (i === 0 || d > p.onDates[i - 1]));
    if (!onDatesOk) err(`${q}.onDates`, '日期的陣列（至少一項、不重複、由小到大），或 null');
    else if ((isDay(p.validFrom) && p.onDates[0] < p.validFrom) || (isDay(p.validUntil) && p.onDates[p.onDates.length - 1] > p.validUntil)) err(`${q}.onDates`, '每個日期都要在 validFrom 與 validUntil 之內');
  }
  opt(`${q}.timeText`, p.timeText, 30);
  opt(`${q}.howLimit`, p.howLimit, 30);
  const conditions = list(`${q}.conditions`, p.conditions, 6, 60);
  if (![true, false, null].includes(p.needsMembership)) err(`${q}.needsMembership`, 'true、false 或 null（官方沒寫就是 null）');
  opt(`${q}.memberNote`, p.memberNote, 20);
  opt(`${q}.payLimit`, p.payLimit, 30);
  const scope = isObj(p.storeScope) ? p.storeScope : null;
  if (!scope) err(`${q}.storeScope`, '必須是物件 { type, note, listUrl }');
  else {
    for (const k of ['type', 'note', 'listUrl']) if (!(k in scope)) err(`${q}.storeScope.${k}`, '必填（可為 null）');
    for (const k of Object.keys(scope)) if (!['type', 'note', 'listUrl'].includes(k)) err(`${q}.storeScope.${k}`, '不是認得的欄位');
    if (!PROMO_STORE_SCOPES.includes(scope.type)) err(`${q}.storeScope.type`, PROMO_STORE_SCOPES.join('|'));
    if (scope.note !== null && scope.note !== undefined && !text(scope.note, 60)) err(`${q}.storeScope.note`, '60 字以內的文字，或 null');
    // V13
    const wantNote = scope.type === 'excludes' || scope.type === 'listed';
    if (wantNote && (scope.note === null || scope.note === undefined)) err(`${q}.storeScope.note`, 'type 是 excludes 或 listed 時必填（官方沒有列名單就照實寫）');
    if (!wantNote && PROMO_STORE_SCOPES.includes(scope.type) && scope.note !== null && scope.note !== undefined) err(`${q}.storeScope.note`, 'type 是 all 或 unstated 時必須是 null（「限實體門市」這類說明寫進 conditions）');
    // V9
    if (scope.listUrl !== null && scope.listUrl !== undefined && !isUrl(scope.listUrl)) err(`${q}.storeScope.listUrl`, '必須是 https 網址，或 null');
  }
  if (!isDay(p.firstSeenAt)) err(`${q}.firstSeenAt`, 'YYYY-MM-DD');
  dateOrNull(`${q}.withdrawnAt`, p.withdrawnAt);
  if (p.supersedes !== null && !(typeof p.supersedes === 'string' && ID.test(p.supersedes))) err(`${q}.supersedes`, '被取代的 id，或 null');
  // V14
  if (held) {
    if (!isObj(p.hold)) err(`${q}.hold`, '必須是物件 { reason, since, note } 或 null');
    else {
      if (!PROMO_HOLD_REASONS.includes(p.hold.reason)) err(`${q}.hold.reason`, PROMO_HOLD_REASONS.join('|'));
      if (!isDay(p.hold.since)) err(`${q}.hold.since`, 'YYYY-MM-DD（必填）');
      if (p.hold.note !== undefined && p.hold.note !== null && !(typeof p.hold.note === 'string' && !CONTROL.test(p.hold.note) && chars(p.hold.note) <= 200)) err(`${q}.hold.note`, '200 字以內的文字，或 null');
      for (const k of Object.keys(p.hold)) if (!['reason', 'since', 'note'].includes(k)) err(`${q}.hold.${k}`, '不是認得的欄位');
    }
  }
  if (isDay(p.withdrawnAt) && isDay(p.firstSeenAt) && p.withdrawnAt < p.firstSeenAt) err(`${q}.withdrawnAt`, '不可以早於 firstSeenAt');
  const s = checkPromoSource(p.source, `${q}.source`, err);

  // V3：id
  const info = promoIdInfo(p, ctx.channelId);
  if (!info.ok) err(`${q}.id`, info.error);
  else if (!ctx.site) {
    const prev = info.rev === null ? null : info.rev === 2 ? info.base : `${info.base}-r${info.rev - 1}`;
    if (info.rev !== null && p.supersedes === null) err(`${q}.supersedes`, 'id 有修訂尾碼時必填（被取代的那一筆的 id）');
    else if (info.rev !== null && p.supersedes !== prev) err(`${q}.supersedes`, `修訂尾碼 -r${info.rev} 取代的應該是「${prev}」`);
    else if (info.rev === null && p.supersedes !== null) err(`${q}.supersedes`, '只有延長或更正期限的紀錄（id 是被取代的 id 加修訂尾碼）才填');
  }

  // V4：日期彼此的關係。保留中的紀錄，日期是 null 的部分跳過
  const datesOk = (p.validFrom === null || isDay(p.validFrom)) && (p.validUntil === null || isDay(p.validUntil)) && typeof p.ongoing === 'boolean';
  if (isDay(p.validFrom) && isDay(p.validUntil) && p.validFrom > p.validUntil) err(q, 'validFrom 晚於 validUntil');
  if (p.ongoing === true && p.validUntil !== null) err(`${q}.validUntil`, 'ongoing 是 true 時必須是 null');
  if (weekdaysOk && onDatesOk && p.weekdays !== null && p.onDates !== null) err(`${q}.onDates`, 'weekdays 與 onDates 不能同時有值');

  // V5：沒有保留的紀錄必須通過期間核對
  let rolled = false;
  let periodOk = false;
  if (!held && datesOk && period && PROMO_PERIOD_BASES.includes(period.basis)) {
    if (period.text === null) err(`${q}.period.text`, '沒有保留的紀錄必填（逐字抄錄官方的活動期間）');
    else if (p.ongoing === false && p.validUntil === null) err(`${q}.validUntil`, '沒有保留的紀錄，ongoing 是 false 時必填');
    else if ((p.ongoing === true) !== (period.basis === 'ongoing')) err(`${q}.period.basis`, 'ongoing 是 true 若且唯若 period.basis 是 ongoing');
    else if (text(period.text, 40) && isDay(p.firstSeenAt) && (period.alt === null || period.alt === undefined || altOk) && (p.onDates === null || onDatesOk)) {
      const r = promoPeriodIssues(p);
      for (const m of r.errors) err(`${q}.period`, m);
      periodOk = r.errors.length === 0;
      rolled = r.rolled;
    }
  }
  // V6：指定星期或日期時，期間內至少要有一天適用
  const hasPeriod = datesOk && (p.ongoing === true || p.validUntil !== null);
  if (hasPeriod && weekdaysOk && onDatesOk && (p.weekdays !== null) !== (p.onDates !== null) && effectiveUntil(p) === NO_DAY) err(`${q}.${p.weekdays !== null ? 'weekdays' : 'onDates'}`, '期間內沒有任何一天適用（算不出最後適用日）');

  // V7、V8：信心與圖片來源
  if (s && s.confidence === 'high') {
    if (s.method === 'image') err(`${q}.source.confidence`, '圖片來源最高只能 medium');
    if (period && period.basis === 'month-only') err(`${q}.source.confidence`, '官方只寫到月份時最高只能 medium');
    if (period && period.alt) err(`${q}.source.confidence`, '官方兩處寫的期間不一致（period.alt）時最高只能 medium');
  }

  // V9：主機白名單、首頁與清單入口（品牌是 auto 時才檢查；改成 off 之後 hosts 可以清空）
  const brand = ctx.brand && ctx.brand.tier === 'auto' ? ctx.brand : null;
  if (brand && s) {
    const hosts = new Set(Array.isArray(brand.hosts) ? brand.hosts : []);
    for (const [path, u] of [[`${q}.source.url`, s.url], [`${q}.source.image`, s.image], [`${q}.storeScope.listUrl`, scope ? scope.listUrl : null]]) {
      if (isUrl(u) && !hosts.has(hostOf(u))) err(path, `主機「${hostOf(u)}」不在這個品牌的 hosts 白名單內`);
    }
    if (isUrl(s.url)) {
      let path = '';
      let bare = true;
      try { const x = new URL(s.url); path = pathOf(x); bare = x.search === '' || x.search === '?'; } catch { /* 上面已經報過 */ }
      const onList = (brand.listUrls || []).some((u) => pageOf(u) === pageOf(s.url));
      // 清單頁本身就是內容的品牌（detailOnList），清單入口剛好叫 index 時不算首頁
      if (path === '' || (bare && HOME_FILE.test(path) && !(onList && brand.detailOnList === true))) err(`${q}.source.url`, '來源不能是網站首頁，必須是看得到這筆活動的內頁或文件');
      else if (brand.detailOnList !== true && onList) err(`${q}.source.url`, '來源不能是品牌的清單入口（listUrls），必須是看得到這筆活動的內頁或文件');
    }
  }

  // V11：給人看的欄位不寫催促、誇大、相對日期、網址與一長串數字
  const shown = [['title', p.title], ['summary', p.summary], ...items.map((v, i) => [`items[${i}]`, v]), ['timeText', p.timeText], ['howLimit', p.howLimit], ['memberNote', p.memberNote], ['payLimit', p.payLimit], ['storeScope.note', scope ? scope.note : null]]
    .filter(([, v]) => typeof v === 'string');
  for (const [k, v] of shown) {
    const hit = [...URGENCY_WORDS, ...PROMO_HYPE].filter((w) => v.includes(w));
    if (hit.length) err(`${q}.${k}`, `不寫催促或誇大的用語「${hit.join('」「')}」`);
  }
  for (const [k, v] of [...shown, ...conditions.map((c, i) => [`conditions[${i}]`, c])]) {
    const hit = RELATIVE_DAY_WORDS.filter((w) => v.includes(w));
    if (hit.length) err(`${q}.${k}`, `不寫相對日期「${hit.join('」「')}」（日期一律填在結構化欄位，畫面上的「今天」由瀏覽器依當下日期補上）`);
    for (const why of contactLike(v)) err(`${q}.${k}`, why);
  }

  // V12：日期和查核日、第一次看到日的關係（日期是 null 的部分跳過）
  if (s && isDay(p.firstSeenAt) && isDay(s.verifiedAt) && p.firstSeenAt > s.verifiedAt) err(`${q}.firstSeenAt`, '不可以晚於 source.verifiedAt');
  if (s && isDay(p.validFrom) && isDay(s.verifiedAt) && p.validFrom > addDays(s.verifiedAt, 31)) err(`${q}.validFrom`, '不可以晚於 source.verifiedAt 加 31 天');
  if (isDay(p.validUntil) && isDay(p.firstSeenAt) && p.validUntil < p.firstSeenAt) err(`${q}.validUntil`, '不可以早於 firstSeenAt（第一次看到時就已經結束的活動不收）');

  // V17：期間長度。只有結束日（validFrom 是 null）時從 firstSeenAt 起算
  if (!held && periodOk && ctx.maxPeriodDays && p.ongoing === false && isDay(p.validUntil)) {
    const start = isDay(p.validFrom) ? p.validFrom : p.firstSeenAt;
    const days = daysBetween(start, p.validUntil);
    if (days > 400) err(`${q}.validUntil`, `期間長達 ${days} 天（超過 400 天一律不收）`);
    else if (days > ctx.maxPeriodDays && !(period.basis === 'stated' && !rolled && s && s.method !== 'image' && !period.alt)) {
      err(`${q}.validUntil`, `期間長達 ${days} 天（超過 ${ctx.maxPeriodDays} 天時，必須是官方寫明年份的頁面文字，沒有自動跨年、不是圖片來源、沒有 period.alt）`);
    }
  }

  // V18 到 V21：關鍵字交叉檢查。每一類都掃所有寫得到字的欄位，只排除本來就該寫那一類字的欄位
  // （payLimit 不查付款字、memberNote 不查會員字、timeText 不查時段字）。
  const ack = s && Array.isArray(s.ack) ? s.ack : [];
  const written = [['title', p.title], ['summary', p.summary], ...items.map((v, i) => [`items[${i}]`, v]), ...conditions.map((c, i) => [`conditions[${i}]`, c]), ['howLimit', p.howLimit], ['storeScope.note', scope ? scope.note : null]];
  const official = [['source.title', s ? s.title : null], ['source.quote', s ? s.quote : null]];
  const fields = (...more) => [...written, ...more.map((k) => [k, p[k]]), ...official].filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, fold(v)]);
  const mention = (re, list) => { for (const [k, v] of list) { const m = v.match(re); if (m) return `${k} 提到「${m[0]}」`; } return null; };
  const pay = mention(PAY_WORDS, fields('memberNote', 'timeText'));
  if (pay && p.payLimit === null && !ack.includes('pay')) err(`${q}.payLimit`, `${pay}，限定付款方式時必填；確認這個字不構成限制的話，在 source.ack 列 pay 並在 source.note 寫理由`);
  // V24：官網只寫「憑卡」「卡友」、沒有說是哪一種卡。payLimit 只有這一句固定的寫法可以說「不知道是哪一種卡」，
  // 而且條件要全部成立：設定允許的品牌、官方原文真的有這兩個詞之一、原文裡沒有寫出卡名、三個欄位照固定的句子寫、條件排第一、信心最高 medium。
  // payLimit 有值，所以這一筆照舊不會被當成「沒有付款限制」算進首頁與附近清單。
  const U = PROMO_CARD_UNSTATED;
  const src = fold(official.map(([, v]) => (typeof v === 'string' ? v : '')).join(' '));
  if (p.payLimit === null && U.brands.includes(ctx.channelId) && promoCardNeedsLimit(src, p.needsMembership)) {
    err(`${q}.payLimit`, `官方原文寫了「${src.match(PROMO_CARD_WORDS)[0]}」，payLimit 必填（這兩個詞不能用 source.ack 放行）：寫出是哪一種卡；官網沒說明時用固定的寫法「${U.payLimit}」`);
  }
  if (typeof p.payLimit === 'string') {
    if (p.payLimit === U.payLimit) {
      if (!U.brands.includes(ctx.channelId)) err(`${q}.payLimit`, `「${U.payLimit}」只給 ${U.brands.join('、')} 用；其他品牌請寫出是哪一種卡，寫不出來就不收`);
      if (!PROMO_CARD_WORDS.test(src)) err(`${q}.payLimit`, `「${U.payLimit}」只能用在官方原文寫「憑卡」或「卡友」的活動（source.title 或 source.quote 要抄到那個詞）`);
      const named = promoNamedCard(src);
      if (named) err(`${q}.payLimit`, `官方原文寫了「${named}」，payLimit 要照寫是哪一種卡，不能寫未說明`);
      if (p.needsMembership !== true || p.memberNote !== U.memberNote) err(`${q}.memberNote`, `payLimit 是「${U.payLimit}」時，needsMembership 必須是 true、memberNote 必須是「${U.memberNote}」`);
      if (conditions[0] !== U.condition) err(`${q}.conditions[0]`, `payLimit 是「${U.payLimit}」時，第一條必須是「${U.condition}」`);
      if (s && s.confidence === 'high') err(`${q}.source.confidence`, '官網沒有說明是哪一種卡時最高只能 medium');
    } else if (PAY_UNKNOWN.test(p.payLimit)) err(`${q}.payLimit`, `要寫出是哪一種付款方式；官網只寫憑卡或卡友時，只能用固定的寫法「${U.payLimit}」`);
  }
  const member = mention(MEMBER_WORDS, fields('payLimit', 'timeText'));
  if (member && p.needsMembership !== true && !ack.includes('member')) err(`${q}.needsMembership`, `${member}，限會員時填 true；確認這個字不構成限制的話，在 source.ack 列 member 並在 source.note 寫理由`);
  if ((p.needsMembership === true) !== (p.memberNote !== null && p.memberNote !== undefined)) err(`${q}.memberNote`, 'needsMembership 是 true 時必填（寫是哪一種會員），其他情況必須是 null');
  if (p.needsMembership === false && !(s && isStr(s.note))) err(`${q}.source.note`, 'needsMembership 是 false 時必填：寫出官方是哪一句寫明不限會員（官方沒寫就填 null）');
  if (p.weekdays === null && p.onDates === null && !ack.includes('weekday')) {
    const dayFields = fields('payLimit', 'memberNote', 'timeText');
    let weekday = mention(WEEKDAY_WORDS, dayFields);
    if (!weekday) {
      // 文字裡另外寫到的日期（例：「12/25 當天不適用」）。起訖日、期間字串裡本來就有的日期不算。
      // 自己寫的欄位只要出現別的日期就算；官方引句常常帶著整則公告的期間（拆成多筆、延長時都對不上這一筆的起訖日），
      // 所以引句裡的日期要後面緊接著「不適用、除外、限定」這類字才算；官方頁面標題不查。
      const known = [p.validFrom, p.validUntil].filter(isDay).map((d) => [Number(d.slice(5, 7)), Number(d.slice(8, 10))]);
      for (const t of [period ? period.text : null, period && isObj(period.alt) ? period.alt.text : null]) if (typeof t === 'string') known.push(...datesIn(fold(t)));
      const explained = ([month, day]) => known.some(([m, d]) => d === day && (month === null || m === null || m === month));
      for (const [k, v] of dayFields) {
        if (k === 'source.title') continue;
        const stray = datesIn(v).find((d) => !explained(d) && (k !== 'source.quote' || DATE_LIMIT.test(d[3])));
        if (stray) { weekday = `${k} 提到日期「${stray[2]}」`; break; }
      }
    }
    if (weekday) err(`${q}.weekdays`, `${weekday}，只有某幾天適用時要填 weekdays 或 onDates；確認這個字不構成限制的話，在 source.ack 列 weekday 並在 source.note 寫理由`);
  }
  for (const k of ['timeText', 'howLimit']) {
    if (typeof p[k] !== 'string') continue;
    if (WEEKDAY_STRICT.test(fold(p[k])) || MD_DATE.test(fold(p[k]))) err(`${q}.${k}`, '不得寫星期與日期（那要填 weekdays 或 onDates）');
  }
  if (typeof p.howLimit === 'string' && CLOCK.test(fold(p.howLimit))) err(`${q}.howLimit`, '不得寫時刻（時段寫在 timeText）');
  const time = mention(TIME_WORDS, fields('payLimit', 'memberNote'));
  if (time && p.timeText === null && !ack.includes('time')) err(`${q}.timeText`, `${time}，有時段限制時必填；確認這個字不構成限制的話，在 source.ack 列 time 並在 source.note 寫理由`);

  // V22：不照抄官方原文。比對前先正規化、去掉空白與標點符號，並把 items 裡的品名從兩邊拿掉
  // （兩邊換成不同的記號，品名本身不算相同）。
  // 算品名的 items：兩個字以上（單一個字會被拿來切斷相同的字串），而且不像一句話（沒有句讀、沒有「優惠、活動、半價、買幾送幾」這類字）。
  // 不算品名的 items 和其他欄位一樣要比對；任何一項 items 都不得包含整句引句。
  if (s && isStr(s.quote) && isStr(s.title)) {
    const squash = (v) => fold(v).replace(/[\s\p{P}\p{S}]+/gu, '');
    const SENTENCE = /[,;!?，。；！？]|優惠|活動|即可|半價|折扣|[買滿][^,;，。；、\s]{0,6}[送折]|第二[件杯個份]|\d\s*折/;
    const isName = (v) => chars(squash(v)) >= 2 && !SENTENCE.test(fold(v));
    const whole = squash(s.quote);
    const hasQuote = (v) => whole !== '' && squash(v).includes(whole);
    const names = items.filter((v) => isName(v) && !hasQuote(v)).map(squash).sort((a, b) => b.length - a.length);
    const strip = (v, mark) => { let t = squash(v); for (const n of names) t = t.split(n).join(mark); return t; };
    const quote = strip(s.quote, '\u0001');
    const title = strip(s.title, '\u0001');
    items.forEach((v, i) => { if (hasQuote(v)) err(`${q}.items[${i}]`, '不得包含完整的 source.quote（items 只列品名）'); });
    const mine = [['title', p.title], ['summary', p.summary], ...items.map((v, i) => [`items[${i}]`, v]).filter(([, v]) => !isName(v) && !hasQuote(v)), ...conditions.map((c, i) => [`conditions[${i}]`, c]), ['howLimit', p.howLimit], ['timeText', p.timeText], ['memberNote', p.memberNote]]
      .filter(([, v]) => typeof v === 'string');
    for (const [k, v] of mine) {
      const t = strip(v, '\u0002');
      if (quote && t.includes(quote)) err(`${q}.${k}`, '不得包含完整的 source.quote（請自己改寫）');
      else if (chars(title) >= 12 && t.includes(title)) err(`${q}.${k}`, '不得包含完整的 source.title（請自己改寫）');
      else {
        const run = Math.max(commonRun(t, quote), commonRun(t, title));
        if (run >= 15) err(`${q}.${k}`, `和官方原文（source.quote 或 source.title）有連續 ${run} 個字相同（上限 14 個字，品名除外），請自己改寫`);
      }
    }
  }
  return info;
}

/** 店家活動的來源（不沿用 checkSource：方法與字數上限不同）。回傳 source 物件，形狀不對時回傳 null。 */
function checkPromoSource(s, q, err) {
  if (!isObj(s)) { err(q, 'source 必填'); return null; }
  for (const k of Object.keys(s)) if (!PROMO_SOURCE_KEYS.includes(k)) err(`${q}.${k}`, '不是認得的欄位');
  if (!isUrl(s.url)) err(`${q}.url`, '必須是 https 網址');
  if (!isStr(s.title) || CONTROL.test(s.title) || chars(s.title) > 200) err(`${q}.title`, '必填（官方頁面標題原文，200 字以內）');
  if (s.type !== 'merchant') err(`${q}.type`, '固定是 merchant');
  // V7：不接受 search（搜尋摘要不算讀過官方內容）與 low
  if (!PROMO_METHODS.includes(s.method)) err(`${q}.method`, `${PROMO_METHODS.join('|')}（不接受 search）`);
  // V8
  if (s.method === 'image' && !isUrl(s.image)) err(`${q}.image`, 'method 是 image 時必填：讀的那張官方圖或那份 PDF 的 https 網址');
  else if (s.image !== undefined && s.image !== null && !isUrl(s.image)) err(`${q}.image`, '必須是 https 網址');
  if (!isDay(s.verifiedAt)) err(`${q}.verifiedAt`, 'YYYY-MM-DD');
  if (!['high', 'medium'].includes(s.confidence)) err(`${q}.confidence`, 'high|medium（不接受 low）');
  // V10：引句 80 字以內，不沿用其他資料的 120 字寬限
  if (!isStr(s.quote) || CONTROL.test(s.quote)) err(`${q}.quote`, '必填（官方原文短句）');
  else if (chars(s.quote) > 80) err(`${q}.quote`, `引句過長（${chars(s.quote)} 字，上限 80 字）`);
  if (s.note !== undefined && typeof s.note !== 'string') err(`${q}.note`, '必須是文字');
  if (s.ack !== undefined) {
    if (!Array.isArray(s.ack) || !s.ack.length || s.ack.some((a) => !PROMO_ACKS.includes(a)) || new Set(s.ack).size !== s.ack.length) err(`${q}.ack`, `確認過的項目（${PROMO_ACKS.join('|')}，不重複）；沒有就不要這個鍵`);
    else if (!isStr(s.note)) err(`${q}.note`, '有 source.ack 時必填：寫明為什麼那個字不構成限制');
  }
  return s;
}

let promoConfigCache; // 第一次遇到 promos 檔才讀（不在模組載入時讀）
function promoConfigOf(injected) {
  if (injected !== undefined) return { cfg: injected, error: null };
  if (promoConfigCache === undefined) {
    try { promoConfigCache = { cfg: loadPromoConfig(root, process.env), error: null }; }
    catch (e) { promoConfigCache = { cfg: null, error: e.message }; }
  }
  return promoConfigCache;
}

/** promos 檔的檢查（V1 到 V24）。 */
function checkPromosDoc(doc, file, err, injected) {
  const { cfg, error } = promoConfigOf(injected);
  if (error) { err('promos', error); return; }
  if (!cfg) { err('promos', '缺少 promos.config.json（品牌分級、網域白名單與上限都在這個檔，沒有它就無法驗證店家活動）'); return; }
  // V1、V16：檔案層
  for (const k of Object.keys(doc)) {
    if (k === 'verified' && doc.verified === false) err('verified', '店家活動沒有「未查核先上架、信心降一級」這條路');
    else if (!PROMO_FILE_KEYS.includes(k)) err(k, `promos 檔只有 ${PROMO_FILE_KEYS.join('、')} 三個鍵（不使用 verified、polished、newChannels）`);
  }
  const id = doc.channelId;
  if (typeof id !== 'string' || !ID.test(id)) { err('channelId', '必填（通路 id）'); return; }
  if (file) {
    const m = basename(file).match(/^promos-(.+)\.json$/);
    if (!m) err('channelId', `promos 檔的檔名必須是 promos-<channelId>.json（${basename(file)}）`);
    else if (m[1] !== id) err('channelId', `必須等於檔名裡的通路 id（${m[1]}）`);
  }
  if (!channelIds.has(id)) err('channelId', `未知通路 id「${id}」（必須是 channels.json 的通路）`);
  const brand = promoBrand(cfg, id);
  if (!brand) err('channelId', `「${id}」沒有列在 promos.config.json 裡（層級不限，但一定要列）`);
  if (!Array.isArray(doc.promos)) { err('promos', '必須是陣列（可空）'); return; }
  const maxRecords = cfg.limits?.maxRecordsPerFile ?? 40;
  if (doc.promos.length > maxRecords) err('promos', `最多 ${maxRecords} 筆（含已到期、等著清掉的），現在有 ${doc.promos.length} 筆`);

  const ids = new Set();
  const infos = new Map();
  doc.promos.forEach((p, i) => {
    const q = `promos[${i}](${p && typeof p === 'object' ? p.id : ''})`;
    const info = checkPromoRecord(p, q, err, { channelId: id, brand, maxPeriodDays: cfg.limits?.maxPeriodDays ?? 120 });
    if (!info) return;
    if (ids.has(p.id)) err(`${q}.id`, `重複 id ${p.id}`);
    ids.add(p.id);
    infos.set(p, { q, info });
  });
  const byId = new Map(doc.promos.filter((p) => p && typeof p === 'object').map((p) => [p.id, p]));
  const live = [];
  for (const [p, { q, info }] of infos) {
    // V3：被取代的紀錄還在檔裡時，必須是同一個 sourceKey 而且已經下架（被清掉之後不檢查）
    const old = typeof p.supersedes === 'string' ? byId.get(p.supersedes) : null;
    if (old && old !== p) {
      if (old.sourceKey !== p.sourceKey) err(`${q}.supersedes`, '被取代的紀錄必須是同一個 sourceKey');
      if (old.withdrawnAt === null || old.withdrawnAt === undefined) err(`${q}.supersedes`, `被取代的「${old.id}」必須已經下架（withdrawnAt 有值）`);
    }
    if (old === p) err(`${q}.supersedes`, '不可以指向自己');
    if (p.hold === null && p.withdrawnAt === null && info.ok) live.push({ p, q, info });
  }
  // V15：沒有結束日的活動，每個品牌未下架、未保留的最多 2 筆
  const open = live.filter(({ p }) => p.ongoing === true);
  if (open.length > 2) err('promos', `ongoing 是 true 而且未下架、未保留的紀錄最多 2 筆（現在 ${open.length} 筆：${open.map(({ p }) => p.id).join('、')}）`);
  // V23：同一個 sourceKey 加短尾，未保留、未下架的紀錄期間不得重疊
  const from = (p) => (isDay(p.validFrom) ? p.validFrom : '0000-00-00');
  const until = (p) => (isDay(p.validUntil) ? p.validUntil : '9999-99-99');
  for (let a = 0; a < live.length; a++) for (let b = a + 1; b < live.length; b++) {
    const x = live[a];
    const y = live[b];
    if (x.info.series === y.info.series && from(x.p) <= until(y.p) && from(y.p) <= until(x.p)) err(`${y.q}.id`, `和「${x.p.id}」是同一個 sourceKey 與短尾，期間不得重疊（延長或更正時舊的那筆要設 withdrawnAt）`);
  }
}

/**
 * 合併輸出 data/site/promos.json 的檢查（空陣列表示合格）。
 * 一律和檔內的 builtFor 比，不讀時鐘：主線上的檔不會隨時間自己變成不合格。
 * siteChannels：data/site/channels.json 的 channels（用來確認品牌是站上的通路）；沒給就用 data/channels.json。
 */
export function validatePromoSite(site, { siteChannels } = {}) {
  const F = 'data/site/promos.json';
  if (!isObj(site)) return [`${F}: 必須是物件`];
  const e = [];
  const err = (path, msg) => e.push(`${F}: ${path}: ${msg}`);
  const known = Array.isArray(siteChannels) ? new Set(siteChannels.map((c) => c && c.id)) : channelIds;
  const isInt = (v, min = 0, max = 1e6) => Number.isInteger(v) && v >= min && v <= max;
  if (site.kind !== 'promos') err('kind', '必須是 promos');
  if (!isDay(site.builtFor)) err('builtFor', 'YYYY-MM-DD');
  for (const k of ['enabled', 'paused']) if (typeof site[k] !== 'boolean') err(k, '必須是布林');
  if (!isObj(site.fresh)) err('fresh', '必須是物件');
  else for (const k of ['agingDays', 'hideDays', 'contentNoteDays', 'contentHideDays']) if (!isInt(site.fresh[k], 1, 365)) err(`fresh.${k}`, '必須是 1 到 365 的整數');
  if (!isInt(site.perBrandPublished, 1, 40)) err('perBrandPublished', '必須是 1 到 40 的整數');
  if (!Array.isArray(site.brands)) err('brands', '必須是陣列');
  if (!Array.isArray(site.promos)) err('promos', '必須是陣列');
  if (e.length) return e;

  const T = site.builtFor;
  const rows = new Map();
  site.brands.forEach((b, i) => {
    const q = `brands[${i}]${isObj(b) && typeof b.channel === 'string' ? `(${b.channel})` : ''}`;
    if (!isObj(b)) return err(q, '必須是物件');
    if (typeof b.channel !== 'string' || !ID.test(b.channel)) return err(`${q}.channel`, '必須是通路 id');
    if (rows.has(b.channel)) err(`${q}.channel`, '重複');
    rows.set(b.channel, b);
    if (!known.has(b.channel)) err(`${q}.channel`, '不是站上的通路');
    if (!isStr(b.name)) err(`${q}.name`, '必填');
    if (!PROMO_TIERS.includes(b.tier)) err(`${q}.tier`, PROMO_TIERS.join('|'));
    if (!PROMO_BRAND_STATES.includes(b.state)) err(`${q}.state`, PROMO_BRAND_STATES.join('|'));
    if ((b.tier === 'off') !== (b.state === 'off')) err(`${q}.state`, 'tier 是 off 若且唯若 state 是 off');
    if (b.reconciledAt !== null && !isDay(b.reconciledAt)) err(`${q}.reconciledAt`, 'YYYY-MM-DD 或 null');
    else if ((b.state === 'ok' || b.state === 'suspect') && brandFreshness(b.reconciledAt, T, site.fresh) === 'stale') err(`${q}.state`, `清單對照日（${b.reconciledAt ?? '沒有對照過'}）距 builtFor（${T}）已達 hideDays，狀態應該是 stale`);
    if (b.checkedAt !== undefined && (b.state !== 'suspect' || !isDay(b.checkedAt) || b.checkedAt > T)) err(`${q}.checkedAt`, '只有 suspect 的品牌才帶，必須是不晚於 builtFor 的日期');
    if (b.offReason !== null && !PROMO_OFF_REASONS.includes(b.offReason)) err(`${q}.offReason`, `${PROMO_OFF_REASONS.join('|')} 或 null`);
    if (!isUrl(b.promoUrl)) err(`${q}.promoUrl`, '必須是 https 網址');
    for (const k of ['count', 'held', 'overflow', 'backlog']) if (!isInt(b[k])) err(`${q}.${k}`, '必須是不小於 0 的整數');
    if (isInt(b.count) && b.count > site.perBrandPublished) err(`${q}.count`, '超過每個品牌的上限 perBrandPublished');
  });
  const counts = new Map();
  const ids = new Set();
  site.promos.forEach((p, i) => {
    const q = `promos[${i}](${isObj(p) ? p.id : ''})`;
    if (!isObj(p)) return err(q, '必須是物件');
    for (const k of ['hold', 'withdrawnAt', 'supersedes']) if (k in p) err(`${q}.${k}`, '合併輸出不含這個欄位');
    const { channelId, effectiveUntil: last, confirmed, ...rest } = p;
    const row = typeof channelId === 'string' ? rows.get(channelId) : null;
    if (!row) return err(`${q}.channelId`, '必須是 brands 裡的品牌');
    counts.set(channelId, (counts.get(channelId) || 0) + 1);
    if (ids.has(p.id)) err(`${q}.id`, `重複 id ${p.id}`);
    ids.add(p.id);
    if (typeof confirmed !== 'boolean') err(`${q}.confirmed`, '必須是布林');
    checkPromoRecord({ ...rest, hold: null, withdrawnAt: null, supersedes: null }, q, err, { channelId, brand: null, maxPeriodDays: null, site: true });
    if (row.state !== 'ok' && row.state !== 'suspect') err(`${q}.channelId`, `品牌的狀態是 ${row.state}，不應該有輸出的紀錄`);
    const calc = effectiveUntil(rest);
    if (last !== null && !isDay(last)) err(`${q}.effectiveUntil`, 'YYYY-MM-DD 或 null');
    else if (calc === NO_DAY) err(`${q}.effectiveUntil`, '這筆紀錄算不出最後適用日，不應該輸出');
    else if (last !== calc) err(`${q}.effectiveUntil`, `和紀錄算出來的最後適用日不一致（${calc}）`);
    else if (last !== null && last < T) err(`${q}.effectiveUntil`, `最後適用日 ${last} 早於這份檔的 builtFor（${T}），不應該輸出`);
    if (isDay(rest.validFrom) && rest.validFrom > addDays(T, 14)) err(`${q}.validFrom`, `距 builtFor（${T}）超過 14 天才開始，不應該輸出`);
    if (isObj(rest.source) && isDay(rest.source.verifiedAt) && contentFreshness(rest.source.verifiedAt, T, site.fresh) === 'hide') err(`${q}.source.verifiedAt`, `內容查核日距 builtFor（${T}）已達 contentHideDays，不應該輸出`);
  });
  for (const [id, b] of rows) if (isInt(b.count) && b.count !== (counts.get(id) || 0)) err(`brands(${id}).count`, `和 promos 裡這個品牌的筆數（${counts.get(id) || 0}）不一致`);
  if (site.paused && site.promos.length) err('promos', '全站 paused 時不應該有輸出的紀錄');
  e.push(...wordingIssues(site.promos, `${F}: promos`, PROMO_NOT_DISPLAYED));
  return e;
}

function sourceIssues(s, p, err) {
  if (!s || typeof s !== 'object') return err(p, 'source 必填');
  if (!isUrl(s.url)) err(`${p}.url`, '必須是 https 網址');
  if (!isStr(s.title)) err(`${p}.title`, '必填');
  if (!['official', 'gov', 'merchant'].includes(s.type)) err(`${p}.type`, 'official|gov|merchant');
  if (!['page', 'pdf', 'search'].includes(s.method)) err(`${p}.method`, 'page|pdf|search');
  if (!isDate(s.verifiedAt)) err(`${p}.verifiedAt`, 'YYYY-MM-DD');
  if (!['high', 'medium', 'low'].includes(s.confidence)) err(`${p}.confidence`, 'high|medium|low');
  if (s.method === 'search' && s.confidence === 'high') err(`${p}.confidence`, 'method=search 時最高只能 medium');
  if (s.method !== 'search' && !isStr(s.quote)) err(`${p}.quote`, 'method 為 page/pdf 時必填原文短句');
  if (isStr(s.quote) && [...s.quote].length > 120) err(`${p}.quote`, '引句過長（上限 80 字，寬限 120）');
}

/** 通路的付款限制（data/channels.json 與各檔的 newChannels 共用）：payOnly 只能是 true，而且要一起寫說明文字與官方來源。err(path, msg)。 */
export function payOnlyIssues(c, p, err) {
  if (c.payOnly === undefined) {
    for (const k of ['payNote', 'paySource']) if (c[k] !== undefined) err(`${p}.${k}`, '只有 payOnly 為 true 的通路才能填');
    return;
  }
  if (c.payOnly !== true) err(`${p}.payOnly`, '只能是 true（沒有付款限制就不要寫這個欄位）');
  if (!isStr(c.payNote)) err(`${p}.payNote`, 'payOnly 的通路必填（只收哪些付款方式）');
  else {
    if (/[。，；、！？.!?\s]$/.test(c.payNote)) err(`${p}.payNote`, '結尾不要加標點，畫面會接「，所以這裡只列…」');
    for (const m of wordingIssues(c.payNote)) err(`${p}.payNote`, m.replace(/^: /, ''));
  }
  sourceIssues(c.paySource, `${p}.paySource`, err);
}

/**
 * opts.legacy：驗證首次建站留下的 data/research 原始紀錄時使用，
 * 略過之後才加入的規則（cap.scope 必填、顯示文字用語、有門檻的回饋不可標成 all、提到月數時 durationMonths 必須明填），其餘規則相同。
 * opts.promoConfig：promos 檔用的設定（promos.config.json 的內容）。沒給時讀環境變數 PROMO_CONFIG 指的檔，
 * 再沒有才讀 repo 根目錄的 promos.config.json；都沒有時 promos 檔回報「缺少 promos.config.json」，其他種類的檔不受影響。
 */
export function validateDoc(doc, file = '', { legacy = false, promoConfig } = {}) {
  const errors = [];
  const err = (path, msg) => errors.push(`${path}: ${msg}`);
  const extraIds = new Set();

  if (!doc || typeof doc !== 'object') return ['根節點必須是物件'];
  for (const [i, n] of (doc.newChannels || []).entries()) {
    if (!ID.test(n.id || '')) err(`newChannels[${i}].id`, 'id 格式錯誤');
    if (!isStr(n.name)) err(`newChannels[${i}].name`, '必填');
    if (!catIds.has(n.category)) err(`newChannels[${i}].category`, `必須是既有類別 id（${n.category}）`);
    extraIds.add(n.id);
  }

  const checkSource = (s, p) => sourceIssues(s, p, err);
  for (const [i, n] of (doc.newChannels || []).entries()) payOnlyIssues(n, `newChannels[${i}]`, err);
  const checkDates = (o, p) => {
    for (const k of ['validFrom', 'validUntil']) {
      if (!(k in o)) err(`${p}.${k}`, '必填（可為 null）');
      else if (o[k] !== null && !isDate(o[k])) err(`${p}.${k}`, 'YYYY-MM-DD 或 null');
    }
    if (isDate(o.validFrom) && isDate(o.validUntil) && o.validFrom > o.validUntil) err(p, 'validFrom 晚於 validUntil');
  };
  // 權益與說明文字：純文字，或有期限時寫成 { text, validUntil }
  const checkText = (n, p) => {
    if (typeof n === 'string') return;
    if (!isObj(n)) return err(p, '必須是文字，或 { text, validUntil }');
    if (!isStr(n.text)) err(`${p}.text`, '必填');
    if (n.validUntil != null && !isDay(n.validUntil)) err(`${p}.validUntil`, 'YYYY-MM-DD 或 null');
    const extra = Object.keys(n).filter((k) => k !== 'text' && k !== 'validUntil');
    if (extra.length) err(p, `只能有 text 與 validUntil，多了 ${extra.join('、')}`);
  };
  const checkTexts = (list, p) => {
    if (list == null) return;
    if (!Array.isArray(list)) return err(p, '必須是陣列');
    list.forEach((n, i) => checkText(n, `${p}[${i}]`));
  };
  const checkReward = (r, p, seen) => {
    if (!ID.test(r.id || '')) err(`${p}.id`, 'id 格式錯誤');
    if (seen.has(r.id)) err(`${p}.id`, `重複 id ${r.id}`);
    seen.add(r.id);
    if (!isStr(r.title)) err(`${p}.title`, '必填');
    if (!Array.isArray(r.channels) || r.channels.length === 0) err(`${p}.channels`, '至少一個');
    for (const c of r.channels || []) if (!knownIds.has(c) && !extraIds.has(c)) err(`${p}.channels`, `未知通路 id「${c}」（請用 channels.json 的 id 或加到 newChannels）`);
    if (r.excludeChannels !== undefined) {
      if (!Array.isArray(r.excludeChannels)) err(`${p}.excludeChannels`, '必須是陣列');
      else for (const c of r.excludeChannels) {
        if (!knownIds.has(c) && !extraIds.has(c)) err(`${p}.excludeChannels`, `未知通路 id「${c}」`);
        if ((r.channels || []).includes(c)) err(`${p}.excludeChannels`, `「${c}」同時出現在 channels 與 excludeChannels`);
      }
    }
    if (typeof r.rate !== 'number' || !(r.rate >= 0) || r.rate > 100) err(`${p}.rate`, '必須是 0–100 的數字（%）');
    if (r.baseRate != null && typeof r.baseRate !== 'number') err(`${p}.baseRate`, '數字或 null');
    const cap = r.cap;
    if (!cap || !['reward', 'spend', 'none', 'unknown'].includes(cap.type)) err(`${p}.cap.type`, 'reward|spend|none|unknown');
    else {
      if (['reward', 'spend'].includes(cap.type) && typeof cap.amount !== 'number') err(`${p}.cap.amount`, 'type 為 reward/spend 時必須是數字');
      if (['reward', 'spend'].includes(cap.type) && !['month', 'quarter', 'half', 'year', 'campaign', 'statement', 'transaction'].includes(cap.period)) err(`${p}.cap.period`, 'month|quarter|half|year|campaign|statement|transaction');
      // 回饋上限必須說明範圍：bonus＝只限加碼部分（基本回饋無上限）；total＝含基本回饋的合計上限
      if (cap.scope !== undefined && cap.type !== 'reward') err(`${p}.cap.scope`, '只有 type 為 reward 時才填');
      if (cap.type === 'reward') {
        if (cap.scope !== undefined && !['bonus', 'total'].includes(cap.scope)) err(`${p}.cap.scope`, 'bonus|total');
        if (cap.scope === undefined && r.baseRate > 0 && !legacy) err(`${p}.cap.scope`, 'type 為 reward 且有 baseRate 時必填：bonus（上限只限加碼部分）或 total（上限含基本回饋；條款看不出來時填這個）');
        if (cap.scope === 'bonus' && !(r.rate > (r.baseRate ?? 0))) err(`${p}.cap.scope`, 'bonus 代表上限只限 rate − baseRate 的加碼部分，rate 必須大於 baseRate');
      }
    }
    if (r.minSpend != null && typeof r.minSpend !== 'number') err(`${p}.minSpend`, '數字或 null');
    if (!Array.isArray(r.requirements)) err(`${p}.requirements`, '必須是陣列（可空）');
    if (typeof r.needRegistration !== 'boolean') err(`${p}.needRegistration`, '必須是布林');
    if (!['all', 'new', 'condition'].includes(r.audience)) err(`${p}.audience`, 'all|new|condition');
    if (!legacy && r.audience === 'all' && r.needRegistration === false) {
      const gate = gatedRequirement(r);
      if (gate) err(`${p}.audience`, `requirements 寫了要另外申請或設定才有的門檻（「${gate.slice(0, 24)}」），audience 請填 condition；標成 all 會被當成不需資格或登錄的回饋`);
    }
    checkDates(r, p);
    // 申辦截止日（選填）：過了這一天不再進排行。晚於回饋到期日代表兩個日期填反或抄錯
    if (r.applyUntil !== undefined && !isDay(r.applyUntil)) err(`${p}.applyUntil`, 'YYYY-MM-DD（沒有申辦截止日就不要填這個欄位）');
    else if (r.applyUntil && isDay(r.validUntil) && r.applyUntil > r.validUntil) err(`${p}.applyUntil`, '不可以晚於 validUntil');
    checkSource(r.source, `${p}.source`);
  };

  const seen = new Set();
  switch (doc.kind) {
    case 'cards': {
      if (!Array.isArray(doc.cards)) { err('cards', '必須是陣列'); break; }
      const cardIds = new Set();
      doc.cards.forEach((c, i) => {
        const p = `cards[${i}](${c.id})`;
        if (!ID.test(c.id || '')) err(`${p}.id`, 'id 格式錯誤');
        if (cardIds.has(c.id)) err(`${p}.id`, '重複');
        cardIds.add(c.id);
        for (const k of ['issuer', 'name', 'annualFee', 'summary']) if (!isStr(c[k])) err(`${p}.${k}`, '必填');
        if (!isUrl(c.officialUrl)) err(`${p}.officialUrl`, 'https 網址');
        if (!Array.isArray(c.networks)) err(`${p}.networks`, '陣列');
        if (!Array.isArray(c.rewards) || c.rewards.length === 0) err(`${p}.rewards`, '至少一筆');
        (c.rewards || []).forEach((r, j) => checkReward(r, `${p}.rewards[${j}](${r.id})`, seen));
        if (!(c.rewards || []).some((r) => (r.channels || []).includes('cat-general'))) err(`${p}.rewards`, '缺少 cat-general 基本回饋');
        // 卡片頁的注意事項只支援純文字；寫成 { text, validUntil } 會顯示成 [object Object]
        if (c.notes != null && !(Array.isArray(c.notes) && c.notes.every((n) => typeof n === 'string'))) err(`${p}.notes`, '必須是文字陣列（有期限的寫法只支援帳戶與支付工具）');
      });
      break;
    }
    case 'accounts': {
      if (!Array.isArray(doc.accounts)) { err('accounts', '必須是陣列'); break; }
      doc.accounts.forEach((a, i) => {
        const p = `accounts[${i}](${a.id})`;
        if (!ID.test(a.id || '')) err(`${p}.id`, 'id 格式錯誤');
        for (const k of ['bank', 'name', 'summary']) if (!isStr(a[k])) err(`${p}.${k}`, '必填');
        if (!isUrl(a.officialUrl)) err(`${p}.officialUrl`, 'https 網址');
        if (!Array.isArray(a.tiers) || a.tiers.length === 0) err(`${p}.tiers`, '至少一筆');
        (a.tiers || []).forEach((t, j) => {
          const q = `${p}.tiers[${j}]`;
          if (typeof t.rate !== 'number' || t.rate < 0 || t.rate > 30) err(`${q}.rate`, '0–30 的數字（年利率 %）');
          if (typeof t.from !== 'number') err(`${q}.from`, '數字');
          if (t.upTo !== null && typeof t.upTo !== 'number') err(`${q}.upTo`, '數字或 null');
          if (!['all', 'new', 'condition'].includes(t.audience)) err(`${q}.audience`, 'all|new|condition');
          if (t.group != null && !(isStr(t.group) && t.group === t.group.trim() && t.group.length <= 12)) err(`${q}.group`, '12 字以內的方案名稱（前後不留空白），沒有互斥就不要填');
          if (t.durationMonths != null && !(Number.isInteger(t.durationMonths) && t.durationMonths >= 1 && t.durationMonths <= 120)) err(`${q}.durationMonths`, '正整數（月數），或 null 表示沒有月數限制');
          if (!legacy && t.durationMonths === undefined && typeof t.condition === 'string' && MENTIONS_PERIOD.test(t.condition)) err(`${q}.durationMonths`, 'condition 提到月數或天數時必須明填：優惠只給前幾個月就填月數，沒有月數限制填 null（不填的話利息試算可能照到期日算滿）');
          checkDates(t, q);
          checkSource(t.source, `${q}.source`);
        });
        if (a.perks != null && !isObj(a.perks)) err(`${p}.perks`, '必須是物件');
        else if (a.perks) {
          for (const k of ['freeTransfers', 'freeWithdrawals']) if (a.perks[k] != null) checkText(a.perks[k], `${p}.perks.${k}`);
          checkTexts(a.perks.other, `${p}.perks.other`);
        }
        checkTexts(a.notes, `${p}.notes`);
      });
      break;
    }
    case 'payments': {
      if (!Array.isArray(doc.payments)) { err('payments', '必須是陣列'); break; }
      doc.payments.forEach((a, i) => {
        const p = `payments[${i}](${a.id})`;
        if (!ID.test(a.id || '')) err(`${p}.id`, 'id 格式錯誤');
        for (const k of ['name', 'operator', 'summary', 'howItStacks']) if (!isStr(a[k])) err(`${p}.${k}`, '必填');
        if (!['epay', 'wallet', 'stored-value', 'points'].includes(a.type)) err(`${p}.type`, 'epay|wallet|stored-value|points');
        if (!isUrl(a.officialUrl)) err(`${p}.officialUrl`, 'https 網址');
        if (!Array.isArray(a.rewards)) err(`${p}.rewards`, '陣列（可空）');
        (a.rewards || []).forEach((r, j) => checkReward(r, `${p}.rewards[${j}](${r.id})`, seen));
        checkTexts(a.notes, `${p}.notes`);
      });
      break;
    }
    case 'merchants': {
      if (!Array.isArray(doc.merchants)) { err('merchants', '必須是陣列'); break; }
      doc.merchants.forEach((m, i) => {
        const p = `merchants[${i}](${m.channelId})`;
        if (!knownIds.has(m.channelId) && !extraIds.has(m.channelId)) err(`${p}.channelId`, '未知通路 id');
        if (!isStr(m.program)) err(`${p}.program`, '必填');
        if (!Array.isArray(m.tips)) err(`${p}.tips`, '陣列');
        (m.tips || []).forEach((t, j) => {
          const q = `${p}.tips[${j}]`;
          if (!isStr(t.text)) err(`${q}.text`, '必填');
          checkDates(t, q);
          checkSource(t.source, `${q}.source`);
        });
        if (!Array.isArray(m.stacking)) err(`${p}.stacking`, '陣列');
      });
      break;
    }
    case 'invest': {
      if (!Array.isArray(doc.items)) { err('items', '必須是陣列'); break; }
      doc.items.forEach((it, i) => {
        const p = `items[${i}](${it.id})`;
        if (!ID.test(it.id || '')) err(`${p}.id`, 'id 格式錯誤');
        if (!['safety', 'deposit', 'tax', 'broker', 'basics'].includes(it.section)) err(`${p}.section`, 'safety|deposit|tax|broker|basics');
        for (const k of ['title', 'body']) if (!isStr(it[k])) err(`${p}.${k}`, '必填');
        if (!Array.isArray(it.facts)) err(`${p}.facts`, '陣列');
        (it.facts || []).forEach((f, j) => {
          const q = `${p}.facts[${j}]`;
          for (const k of ['label', 'value']) if (!isStr(f[k])) err(`${q}.${k}`, '必填');
          if (!isDate(f.asOf)) err(`${q}.asOf`, 'YYYY-MM-DD');
          checkSource(f.source, `${q}.source`);
        });
      });
      break;
    }
    case 'promos':
      checkPromosDoc(doc, file, err, promoConfig);
      break;
    default:
      err('kind', 'cards|accounts|payments|merchants|invest|promos');
  }
  if (doc.kind === 'promos') errors.push(...wordingIssues(Array.isArray(doc.promos) ? doc.promos : [], 'promos', PROMO_NOT_DISPLAYED));
  else if (!legacy) errors.push(...wordingIssues(doc.cards || doc.accounts || doc.payments || doc.merchants || doc.items || [], doc.kind || ''));
  return errors;
}

const PERCENT = /\d\s*[%％]|百分之/;
/**
 * 不影響驗證結果的提醒（資料格式沒有錯，但換期或查詢時容易出問題）。overrides：data/overrides.json 的 rewards。
 * - 支付工具的回饋掛在 cat-general，而且人工覆寫沒有收窄；
 * - 通路的 program、ownPay、stacking 寫了百分比：這三個欄位沒有期限，活動到期後不會自動下架。
 */
export function dataWarnings(doc, { overrides = {} } = {}) {
  const out = [];
  if (!isObj(doc)) return out;
  const each = (list) => (Array.isArray(list) ? list.filter(isObj) : []);
  if (doc.kind === 'payments') {
    for (const p of each(doc.payments)) for (const r of each(p.rewards)) {
      const channels = overrides[r.id]?.channels || r.channels;
      if (Array.isArray(channels) && channels.includes('cat-general')) out.push(`payments(${p.id}).rewards(${r.id}).channels: 掛在 cat-general，會被套到所有通路；支付工具的回饋只在收得到這個支付工具的商店成立。請改列確定可用的通路，或在 data/overrides.json 收窄 channels`);
    }
  }
  if (doc.kind === 'merchants') {
    for (const m of each(doc.merchants)) for (const k of ['program', 'ownPay', 'stacking']) {
      for (const [i, s] of [m[k]].flat().entries()) {
        if (typeof s === 'string' && PERCENT.test(s)) out.push(`merchants(${m.channelId}).${k}${k === 'stacking' ? `[${i}]` : ''}: 寫了百分比，但這個欄位沒有期限，活動到期後不會自動下架。有期限的回饋率請改寫在 tips（有 validUntil）或 reward；長期不變的規則可以保留`);
      }
    }
  }
  return out;
}

if (process.argv[1] && process.argv[1].endsWith('validate-research.mjs')) {
  let overrides = {};
  try { overrides = JSON.parse(readFileSync(join(root, 'data/overrides.json'), 'utf8')).rewards || {}; } catch { /* 沒有覆寫檔就當成沒有收窄；檔案本身的問題由合併腳本回報 */ }
  let bad = 0;
  for (const f of process.argv.slice(2)) {
    let doc;
    try { doc = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { console.error(`✗ ${f}: JSON 解析失敗 ${e.message}`); bad++; continue; }
    const errors = validateDoc(doc, f);
    // 店家活動的問題預設只印警告（比照店點資料：不能擋住其他資料的檢查）；PROMOS_STRICT=1 時算失敗（CI 與資料合併請求的檢查用）
    const soft = doc && doc.kind === 'promos' && process.env.PROMOS_STRICT !== '1';
    if (errors.length && soft) { console.error(`⚠ ${f}（店家活動：${errors.length} 個問題。只是警告；合併時店家活動會整個關閉，設定 PROMOS_STRICT=1 會改成失敗）`); for (const e of errors.slice(0, 60)) console.error('  - ' + e); }
    else if (errors.length) { bad++; console.error(`✗ ${f}（${errors.length} 個問題）`); for (const e of errors.slice(0, 60)) console.error('  - ' + e); }
    else console.log(`✓ ${f}`);
    const warnings = dataWarnings(doc, { overrides });
    if (warnings.length) console.error(`⚠ ${f}（提醒 ${warnings.length} 項，不影響驗證結果）\n${warnings.map((w) => `  - ${w}`).join('\n')}`);
  }
  process.exit(bad ? 1 : 0);
}
