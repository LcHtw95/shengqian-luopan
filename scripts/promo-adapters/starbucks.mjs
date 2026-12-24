// 省錢羅盤｜店家活動轉接器：星巴克（規格附錄 C）
// 入口是一份 HTML，裡面有五個分頁。收 #tabs-1（全店活動）與 #tabs-3（星禮程活動）；
// 不收 #tabs-2（單店活動）與 #tabs-4（外部合作活動）；#tabs-5（重要公告）只回報標題。
// 清單上的日期是活動期間。官方會沿用同一個內頁編號換新日期，所以日期字串算進指紋。
import { abs, countSections, decode, getList, onHost, textOf, uniq } from './_util.mjs';

export const id = 'starbucks';
const HOST = 'www.starbucks.com.tw';
const LIST_URL = `https://${HOST}/stores/allevent.jspx`;
const KEEP = ['tabs-1', 'tabs-3'];
const NOTICE_TAB = 'tabs-5';
const ITEM = /<li>\s*<a\s+href\s*=\s*"([^"]*show\.jspx\?n=(\d+))"[^>]*>\s*<h3>([\s\S]*?)<\/h3>\s*(?:<p>([\s\S]*?)<\/p>)?/gi;

/** 把清單頁切成各個分頁的 HTML。 */
function tabs(html) {
  const out = {};
  const marks = [...String(html).matchAll(/<div\s+id="(tabs-\d+)"/gi)];
  marks.forEach((m, i) => { out[m[1]] = html.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : html.length); });
  return out;
}

/** 解析清單頁（純函式，測試直接用存檔呼叫）。 */
export function parseList(html, baseUrl = LIST_URL) {
  const byTab = tabs(html);
  const items = [];
  const seen = new Set();
  for (const tab of KEEP) {
    for (const m of (byTab[tab] || '').matchAll(ITEM)) {
      const key = `n${m[2]}`;
      const url = abs(m[1], baseUrl);
      if (seen.has(key) || !url || !onHost(url, HOST)) continue;
      seen.add(key);
      const dateText = textOf(m[4] || '');
      items.push({ key, title: textOf(m[3]), dateText: dateText || null, listedAt: null, url, assets: [], section: tab });
    }
  }
  const notices = [...(byTab[NOTICE_TAB] || '').matchAll(ITEM)]
    .map((m) => ({ title: textOf(m[3]), url: abs(m[1], baseUrl) }))
    .filter((n) => n.title && n.url && onHost(n.url, HOST));
  return { items, sections: countSections(items, KEEP), notices };
}

export async function list(request, { today } = {}) {
  const res = await getList(request, LIST_URL);
  return parseList(res.text(), res.finalUrl || LIST_URL);
}

/** 已結束的活動會轉回清單頁並回 200：最終網址要還是內頁，而且頁面上有活動標題元素。 */
export function isDetail(res) {
  if (!res || res.status !== 200) return false;
  if (!/\/stores\/allevent\/show\.jspx\?n=\d+/.test(String(res.finalUrl || ''))) return false;
  return /<h3[^>]*class="[^"]*\bpage_title\b[^"]*"/i.test(res.text());
}

/** 內頁的活動圖與文件（只看活動內容那一塊，不含頁首頁尾的圖）。 */
export function detailAssets(html, baseUrl) {
  const s = String(html);
  const start = s.search(/<div\s+class="event_content"/i);
  if (start < 0) return [];
  const end = s.indexOf('class="fields"', start);
  const block = s.slice(start, end < 0 ? s.length : end);
  const found = [
    ...[...block.matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)].map((m) => m[1]),
    ...[...block.matchAll(/<a[^>]*\shref\s*=\s*['"]([^'"]+\.pdf(?:\?[^'"]*)?)['"]/gi)].map((m) => m[1]),
  ];
  return uniq(found.map((u) => abs(decode(u), baseUrl))).filter((u) => onHost(u, HOST));
}
