// 省錢羅盤｜店家活動轉接器：星巴克（規格附錄 C）
// 入口是一份 HTML，裡面有五個分頁。收 #tabs-1（全店活動）與 #tabs-3（星禮程活動）；
// 不收 #tabs-2（單店活動）與 #tabs-4（外部合作活動）；#tabs-5（重要公告）只回報標題。
// 清單上的日期是活動期間。官方會沿用同一個內頁編號換新日期，所以日期字串算進指紋。
import { abs, countSections, decode, getList, linksOf, onHost, skipBy, textOf, uniq } from './_util.mjs';

export const id = 'starbucks';
const HOST = 'www.starbucks.com.tw';
const LIST_URL = `https://${HOST}/stores/allevent.jspx`;
const KEEP = ['tabs-1', 'tabs-3'];
const NOTICE_TAB = 'tabs-5';
const ITEM = /<li>\s*<a\s+href\s*=\s*"([^"]*show\.jspx\?n=(\d+))"[^>]*>\s*<h3>([\s\S]*?)<\/h3>\s*(?:<p>([\s\S]*?)<\/p>)?/gi;

// 星禮程分區（tabs-3）裡純粹用星星或點數兌換、或滿額多贈幾顆星的項目一定不收。
// 標題提到價格、折扣、買一送一這類字的，或寫的是「幾倍」（指定日期的倍數可能算會員日），一律留給讀的人判斷。
const MAYBE_OFFER = /折|半價|特價|優惠價|\d\s*元(?!件)|[$＄]\s*\d|買[^，。\s]{0,4}送|第[二2]|倍|滿\s*[$＄]?\s*\d+\s*元?[^，。\d]{0,6}(?:送|贈)(?!\s*\d+\s*[星顆])/;
// 標題要寫明用幾顆星、幾點或金星禮來換；只寫「兌換」的（兌換券、憑發票兌換）不算
const WITH_POINTS = /\d+\s*顆?\s*星(?!期|巴克|冰樂|級|禮程)|\d+\s*點\s*(?:可|即可|就能|免費)?\s*兌換|金星禮/;
const SKIP = [
  { code: 'star-redeem', why: '用星星或點數兌換，不是門市優惠', test: (it) => it.section === 'tabs-3' && /兌換/.test(it.title) && WITH_POINTS.test(it.title) && !MAYBE_OFFER.test(it.title) },
  { code: 'star-bonus', why: '滿額或加碼贈星，不是門市優惠', test: (it) => it.section === 'tabs-3' && /(?:多|加|滿\s*\d+\s*)贈\s*\d+\s*[星顆]/.test(it.title) && !MAYBE_OFFER.test(it.title) },
];
/**
 * 全店活動（tabs-1）排在星禮程（tabs-3）前面。全店活動裡再看標題：有價格、折扣、贈送、套餐的往前，
 * LINE、集點、聯名、綁定、儲值的往後。只影響先後，不影響收不收。
 */
const FRONT = /\d\s*元|折|半價|特價|送|套餐|好友分享|第[二2]/;
const BACK = /LINE|貼圖|集點|聯名|綁定|儲值/i;
const rankOf = (tab, title) => (tab !== 'tabs-1' ? 6 : BACK.test(title) ? (FRONT.test(title) ? 3 : 4) : FRONT.test(title) ? 1 : 2);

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
      const it = { key, title: textOf(m[3]), dateText: dateText || null, listedAt: null, url, assets: [], section: tab, rank: rankOf(tab, textOf(m[3])) };
      items.push({ ...it, skip: skipBy(SKIP, it) });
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

/** 內頁的活動內容區塊；找不到回 ''。 */
function eventBlock(html) {
  const s = String(html);
  const start = s.search(/<div\s+class="event_content"/i);
  if (start < 0) return '';
  const end = s.indexOf('class="fields"', start);
  return s.slice(start, end < 0 ? s.length : end);
}

/** 活動內容裡連到的頁面（例如「不參與門市名單」）。只給程式列出來選，不會自動去讀。 */
export const detailLinks = (html, baseUrl) => linksOf(eventBlock(html), baseUrl, HOST);

/** 內頁的活動圖與文件（只看活動內容那一塊，不含頁首頁尾的圖）。 */
export function detailAssets(html, baseUrl) {
  const block = eventBlock(html);
  const found = [
    ...[...block.matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)].map((m) => m[1]),
    ...[...block.matchAll(/<a[^>]*\shref\s*=\s*['"]([^'"]+\.pdf(?:\?[^'"]*)?)['"]/gi)].map((m) => m[1]),
  ];
  return uniq(found.map((u) => abs(decode(u), baseUrl))).filter((u) => onHost(u, HOST));
}
