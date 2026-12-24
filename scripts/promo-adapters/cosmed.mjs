// 省錢羅盤｜店家活動轉接器：康是美（規格附錄 C）
// 公告清單一頁約 50 到 60 項；標題是數字字元實體，要先解碼；項目的 li 有四種樣式類別（list--1 到 list--4），都收。
// - 清單上的日期是公告日（listedAt）；活動日期寫在標題開頭、沒有年份（回報成 dateText）。已結束的項目仍掛在清單上。
// - 官方會沿用同一個內頁編號換新一輪的標題與日期，靠指紋發現。
// - 連到別的網站（網購、短網址）的項目不回報。
import { abs, countSections, decode, getList, onHost, skipBy, textOf, uniq } from './_util.mjs';

export const id = 'cosmed';
const HOST = 'www.cosmed.com.tw';
const LIST_URL = `https://${HOST}/news.aspx?c=1`;
const DEFAULT_PIC = /\/images\/idx_news_default\./i;
// 標題開頭的月日（「12/25-12/27」「10/1~12/31」「12/15、12/22、12/29」）
const LEAD_DATES = /^\s*(\d{1,2}\/\d{1,2}(?:\s*[-~～–、]\s*\d{1,2}\/\d{1,2})*)/;
// 一定不收的公告類別。看的是康是美固定的公告標題格式；標題開頭寫了活動月日的只套用 dated 的那一條（其他的可能是真的活動）。
// 標題看起來像優惠（折、滿額、送、買、價格）的不略過，留給讀的人判斷；只有開頭就是【中獎公告】的例外（標題會帶到抽獎商品的價格）
const OFFER = /折|滿\s*[$＄]?\s*[\d千百萬]|送|贈|買|特價|優惠|半價|加購|[$＄]\s*\d|\d\s*元/;
const SKIP = [
  { code: 'anti-fraud', why: '防詐騙提醒，不是活動', test: (it) => /防詐騙/.test(it.title) && !OFFER.test(it.title) },
  { code: 'winners', why: '中獎公告，不是活動', test: (it) => /^\s*【中獎(?:公告|名單)】/.test(it.title) },
  { code: 'recruit', why: '徵才公告，不是活動', test: (it) => /徵才|儲備藥師/.test(it.title) && !OFFER.test(it.title) },
  { code: 'store-list', why: '門市清單，不是活動', test: (it) => /(?:限店販[售賣]|設置專櫃店|全妝服務)門市$/.test(it.title) && !OFFER.test(it.title) },
  { code: 'store-opening', why: '單一門市的開幕活動', dated: true, test: (it) => /^(?:[\d/~～–、-]+\s*)?(?!全|各)[^\s，,。\d]{2,8}門市\s*(?:歡慶|盛大|全新|隆重)?\s*開幕(?!.*週年)/.test(it.title) && !OFFER.test(it.title) },
];
/** 排在前面的先做（0 最前、9 最後）：標題開頭有活動日期的優先；限支付工具或 LINE 的排後面一點，規則與注意事項這類說明頁再後面。 */
const rankOf = (it) => (it.dateText ? (/icash|pay|信用卡|LINE|點數加購/i.test(it.title) ? 6 : 3) : /注意事項|使用規則|說明|公告|通知|專區|停用|領藥|不列入|限店販[售賣]/.test(it.title) ? 8 : 5);

/** 解析清單頁（純函式）。 */
export function parseList(html, baseUrl = LIST_URL) {
  const items = [];
  const seen = new Set();
  for (const m of String(html).matchAll(/<li\s+class="(list--[1-4])"[^>]*>([\s\S]*?)<\/li>/gi)) {
    const b = m[2];
    const href = (b.match(/<a\s+href="([^"]*)"/i) || [])[1];
    const url = href ? abs(href, baseUrl) : null;
    const n = url && onHost(url, HOST) ? (url.match(/\/news_detail\.aspx\?id=(\d+)$/i) || [])[1] : null;
    if (!n || seen.has(n)) continue;
    const title = textOf((b.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '');
    if (!title) continue;
    seen.add(n);
    const posted = textOf((b.match(/<span[^>]*>([\s\S]*?)<\/span>/i) || [])[1] || '');
    const pic = (b.match(/\spicurl="([^"]+)"/i) || [])[1];
    const picUrl = pic && !DEFAULT_PIC.test(pic) ? abs(decode(pic), baseUrl) : null;
    const it = {
      key: `id${n}`, title, dateText: (title.match(LEAD_DATES) || [])[1] || null,
      listedAt: /^\d{4}-\d{2}-\d{2}$/.test(posted) && !Number.isNaN(Date.parse(posted)) ? posted : null,
      url: `https://${HOST}/news_detail.aspx?id=${n}`, assets: picUrl && onHost(picUrl, HOST) ? [picUrl] : [],
      section: 'news', group: m[1],
    };
    items.push({ ...it, rank: rankOf(it), skip: skipBy(it.dateText ? SKIP.filter((r) => r.dated) : SKIP, it) });
  }
  return { items, sections: countSections(items, ['news']), notices: [] };
}

export async function list(request, { today } = {}) {
  const res = await getList(request, LIST_URL);
  return parseList(res.text(), res.finalUrl || LIST_URL);
}

/** 內頁：最終網址還是 news_detail，而且有內文區塊。 */
export function isDetail(res) {
  if (!res || res.status !== 200) return false;
  if (!/\/news_detail\.aspx\?id=\d+/i.test(String(res.finalUrl || ''))) return false;
  return /id="ContentPlaceHolder1_lblContent"/.test(res.text());
}

/** 內文裡的活動圖與文件。 */
export function detailAssets(html, baseUrl) {
  const s = String(html);
  const start = s.indexOf('id="ContentPlaceHolder1_lblContent"');
  if (start < 0) return [];
  const end = s.search(/<footer|class="footer/i);
  const block = s.slice(start, end > start ? end : s.length);
  const found = [
    ...[...block.matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)].map((m) => m[1]),
    ...[...block.matchAll(/<a[^>]*\shref\s*=\s*['"]([^'"]+\.pdf(?:\?[^'"]*)?)['"]/gi)].map((m) => m[1]),
  ];
  return uniq(found.map((u) => abs(decode(u), baseUrl))).filter((u) => onHost(u, HOST)).slice(0, 12);
}
