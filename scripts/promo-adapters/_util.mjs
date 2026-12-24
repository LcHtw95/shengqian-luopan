// 省錢羅盤｜店家活動轉接器共用的小工具（純函式；不連線、不讀檔）
// 轉接器只做解析：把官網回應裡的清單整理成固定形狀，不判斷「這算不算優惠」。
import { createHash } from 'node:crypto';

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', times: '×', middot: '·', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
const cp = (n) => { try { return String.fromCodePoint(n); } catch { return ''; } };

/** 解開 HTML 字元實體（數字、十六進位與常見的具名實體）。認不得的原樣留著。 */
export const decode = (s) => String(s ?? '')
  .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => cp(parseInt(h, 16)))
  .replace(/&#(\d{1,7});/g, (_, n) => cp(Number(n)))
  .replace(/&([a-z]+);/gi, (m, name) => NAMED[name.toLowerCase()] ?? m);

/** 去掉腳本、樣式、註解與標籤，解開實體，把連續空白收成一個。 */
export const textOf = (html) => decode(String(html ?? '')
  .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' '))
  .replace(/[\s\u00a0\u3000]+/g, ' ').trim();

/** 相對網址轉成絕對網址；不是 https 或解析不了就回 null。 */
export const abs = (href, base) => {
  try {
    const u = new URL(decode(String(href ?? '').trim()), base);
    return u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
};

/** 網址的主機是不是指定的那一個（完整比對）。 */
export const onHost = (url, host) => { try { return new URL(url).hostname === host; } catch { return false; } };

/** 名稱的 SHA-256 前 6 碼（中文名稱放不進清單鍵時用）。 */
export const hash6 = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 6);

/** 陣列去重，保留第一次出現的順序。 */
export const uniq = (list) => [...new Set(list.filter(Boolean))];

/** 清單請求沒有成功時丟出的錯誤。呼叫端依請求層記下的原因決定品牌今天的狀態。 */
export class ListError extends Error {
  constructor(url, res) {
    super(`清單請求沒有成功：${url}（${res?.fail || `HTTP ${res?.status ?? 0}`}）`);
    this.name = 'ListError';
    this.url = url;
    this.status = res?.status ?? 0;
    this.fail = res?.fail || null;
  }
}

/**
 * 轉接器自己判定「頁面結構變了」時丟出的錯誤（例如全靠活動圖的品牌有項目找不到圖）。
 * 呼叫端把這個品牌當天記成 structure：不產生 gone、不算對照成功，訊息原樣寫進說明。
 */
export class StructureError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StructureError';
  }
}

/** 發一個清單請求；不是 200 就丟 ListError（清單的任何一頁讀不到，今天就不算對照成功）。 */
export async function getList(request, url, opts) {
  const res = await request(url, opts);
  if (!res || res.status !== 200 || res.blocked || res.fail) throw new ListError(url, res);
  return res;
}

/** 依 section 欄位算各分區筆數；names 列出的分區即使是 0 也會出現（呼叫端靠 0 發現結構變了）。 */
export const countSections = (items, names = []) => {
  const out = Object.fromEntries(names.map((n) => [n, 0]));
  for (const it of items) out[it.section] = (out[it.section] || 0) + 1;
  return out;
};

/** 'YYYYMMDD' 或 ISO 時間字串轉成台灣日期 'YYYY-MM-DD'。帶時間的一律先加 8 小時再取日期（官網給的是 UTC）。 */
export const twDate = (v) => {
  const s = String(v ?? '').trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t + 8 * 3600000).toISOString().slice(0, 10);
  }
  return null;
};

/** 兩個 'YYYY-MM-DD' 排成期間解析認得的寫法（'2026/12/18-2026/12/24'）；缺一邊就回 null。 */
export const slashRange = (from, until) => (from && until ? `${from.replace(/-/g, '/')}-${until.replace(/-/g, '/')}` : null);
