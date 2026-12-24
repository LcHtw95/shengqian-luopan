// 省錢羅盤｜店家活動轉接器：7-ELEVEN（規格附錄 C）
// 清單走官網自己的資料端點（POST readxml.aspx，表單 num=0，回 XML）與另一個檔期頁（epointprima）。
// 這個品牌「清單就是內容」：每一項的文字（期間與說明）隨清單一起回報在 content，原文比對就是對它。
// - SDate／EDate 是上架區間，不是活動期間；官網靠瀏覽器時鐘過濾，這裡用台灣日期自己過濾。
// - 活動期間取自由文字欄 Period（回報成 dateText；民國年與西元年混用，也有只寫月日的）。
// - key 由 IType、ID、PK 三個欄位組成（ID 會重複使用，PK 也不唯一）。
// - 連到白名單外主機的項目不回報。首頁主視覺（num=1）不讀。
import { abs, countSections, decode, getList, linksOf, onHost, skipBy, textOf, twDate, uniq } from './_util.mjs';

export const id = 'seven-eleven';
const HOST = 'www.7-11.com.tw';
const XML_URL = `https://${HOST}/readxml.aspx`;
const EPOINT_URL = `https://${HOST}/event/epointprima/index.aspx`;
/** 官網顯示這份清單的活動總覽頁（項目自己沒有連結時用它當來源頁）。 */
export const OVERVIEW_URL = `https://${HOST}/special/newsList.aspx`;
const KEY = /^[a-z0-9][a-z0-9-]{1,39}$/;

// 一定不收的類別：看分區、連結路徑與固定的頁面名稱。
// 集點頁上有「快閃購活動期間」的不略過：那一段是報會員手機就能買的加價購，不必集點（多半沒寫加購價，收不收由讀的人判斷，所以排最後）
const SKIP = [
  { code: 'point-collect', why: '這一項只有集點活動、沒有快閃購期間，要累積或用點數兌換', test: (it) => it.section === 'epointprima' && it.flash !== true },
  { code: 'communication', why: '多國語言的購物溝通說明頁，不是活動', test: (it) => /^\/event\/\d{4}communication\//i.test(new URL(it.url).pathname) },
  { code: 'store-lookup', why: '門市或主題店查詢頁，不是活動', test: (it) => /門市(?:主題店)?查詢$/.test(it.title) },
  { code: 'character-zone', why: '卡通周邊商品的上市清單，不是活動', test: (it) => /^OPEN!卡通專區$/.test(it.title) },
  { code: 'store-opening', why: '單一門市的開幕活動', test: (it) => it.key.startsWith('event-') && /開幕$/.test(it.title) && !it.dateText },
];
/** 精選美味（food）最前面，其次嚴選商品（product）、便利生活（news）；主題活動（event）多半是宣傳，排後面。有寫活動期間的再往前一級。
 * 標題就看得出是儲值、發票、集點或支付加碼的多半不收，排到說明頁那一級（不略過）。 */
const LATER = /儲值|發票|集點|支付工具|點數加贈|購物金/;
const RANK = { food: 3, product: 5, news: 6, event: 6 };
const rankOf = (it) => (LATER.test(it.title) ? 8 : (RANK[it.key.split('-')[0]] ?? 7)) - (it.dateText && !LATER.test(it.title) ? 1 : 0);

// 項目有多新：上架日（SDate）與編號裡的日期取比較晚的。只看一邊都會看錯：
// 「超值組合」一直沿用 2022 年的編號、上架日是新的；「2026年ibon票券優惠」的上架日是 2017 年、編號是新的。
function newer(from, key) {
  const m = key.match(/-(20\d{2})(\d{2})(\d{2})\d{3}$/);
  const d = m && `${m[1]}-${m[2]}-${m[3]}`;
  return d && !Number.isNaN(Date.parse(d)) && d > from ? d : from;
}

const field = (block, tag) => {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  if (!m) return '';
  return m[1].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '').trim();
};

/** 解析 readxml 的回應（純函式）。today 落在 SDate 到 EDate 之間的才回報。 */
export function parseXml(xml, today) {
  const items = [];
  const seen = new Set();
  for (const m of String(xml).matchAll(/<Item\b[^>]*>([\s\S]*?)<\/Item>/g)) {
    const b = m[1];
    const from = twDate(field(b, 'SDate'));
    const until = twDate(field(b, 'EDate'));
    if (!from || !until || today < from || today > until) continue;
    const key = [field(b, 'IType'), field(b, 'ID'), field(b, 'PK')].join('-').toLowerCase().replace(/[^a-z0-9-]/g, '');
    const title = textOf(field(b, 'APP_BannerTitle'));
    if (!KEY.test(key) || seen.has(key) || !title) continue;
    const link = decode(field(b, 'Link'));
    const url = link ? abs(link, XML_URL) : OVERVIEW_URL;
    if (!url || !onHost(url, HOST)) continue; // 連到白名單外主機（或不是 https）的項目不回報
    seen.add(key);
    const period = textOf(field(b, 'Period'));
    const remark = field(b, 'Remark').split(/\r?\n/).map(textOf).filter(Boolean).join('\n');
    const image = abs(field(b, 'Image'), XML_URL);
    const it = {
      key, title, dateText: period || null, listedAt: null, shownFrom: newer(from, key), url,
      assets: image && onHost(image, HOST) ? [image] : [], section: 'readxml',
      content: [title, period && `活動期間：${period}`, textOf(field(b, 'Content')), remark].filter(Boolean).join('\n'),
      links: linksOf(`${decode(field(b, 'Content'))}\n${decode(field(b, 'Remark'))}`, XML_URL, HOST),
    };
    items.push({ ...it, rank: rankOf(it), skip: skipBy(SKIP, it) });
  }
  return items;
}

/** 解析 epointprima 檔期頁（純函式）。每一個活動區塊一項；key 是區塊的編號。 */
export function parseEpoint(html, baseUrl = EPOINT_URL) {
  const s = String(html).replace(/<!--[\s\S]*?-->/g, ' ');
  const marks = [...s.matchAll(/<div\s+class="box_content"/gi)];
  const items = [];
  const seen = new Set();
  marks.forEach((m, i) => {
    const block = s.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : s.length);
    const cid = (block.match(/contentId="(\d+)"/i) || [])[1];
    const h1 = block.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const title = textOf(h1 ? h1[1] : '');
    if (!cid || !title || seen.has(cid)) return;
    const href = (block.match(/<h1[^>]*>\s*<a[^>]*\shref="([^"]+)"/i) || block.match(/class="box_pic"[^>]*>\s*<a[^>]*\shref="([^"]+)"/i) || [])[1];
    const url = href ? abs(href, baseUrl) : baseUrl;
    if (!url || !onHost(url, HOST)) return;
    seen.add(cid);
    // 「快閃購活動期間」是加價購那一段；集點與兌換的期間不當成活動期間
    const flash = block.match(/<h2[^>]*>\s*快閃購活動期間\s*<\/h2>\s*<p[^>]*>([\s\S]*?)<\/p>/i);
    const pic = (block.match(/class="box_pic"[\s\S]*?<img[^>]*\ssrc="([^"]+)"/i) || [])[1];
    const assets = uniq([pic && abs(pic, baseUrl), /\.pdf(?:\?|$)/i.test(url) ? url : null]).filter((u) => onHost(u, HOST));
    const text = block.split(/<\/(?:p|li|h1|h2|div)>/i).map(textOf).filter(Boolean).join('\n');
    const it = { key: `ep-${cid}`, title, dateText: flash ? textOf(flash[1]) || null : null, listedAt: null, url, assets, section: 'epointprima', content: text, rank: 9 };
    items.push({ ...it, skip: skipBy(SKIP, { ...it, flash: !!it.dateText }) });
  });
  return items;
}

export async function list(request, { today } = {}) {
  const xml = await getList(request, XML_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'num=0' });
  const page = await getList(request, EPOINT_URL);
  const items = [...parseXml(xml.text(), today), ...parseEpoint(page.text(), page.finalUrl || EPOINT_URL)];
  return { items, sections: countSections(items, ['readxml', 'epointprima']), notices: [] };
}

/** 清單就是內容；項目自己連到的活動頁或文件只要讀得到（200、沒有被轉走）就算數。 */
export function isDetail(res) {
  return !!res && res.status === 200 && onHost(String(res.finalUrl || ''), HOST);
}

/** 活動頁裡的圖與文件（文章頁的內容區塊；找不到區塊就不回報，避免把整站的圖都抓下來）。 */
export function detailAssets(html, baseUrl) {
  const s = String(html);
  const start = s.search(/<div[^>]*class="[^"]*\b(?:article|content_box|news_content)\b/i);
  if (start < 0) return [];
  const block = s.slice(start, s.indexOf('<footer', start) < 0 ? s.length : s.indexOf('<footer', start));
  const found = [
    ...[...block.matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)].map((m) => m[1]),
    ...[...block.matchAll(/<a[^>]*\shref\s*=\s*['"]([^'"]+\.pdf(?:\?[^'"]*)?)['"]/gi)].map((m) => m[1]),
  ];
  return uniq(found.map((u) => abs(decode(u), baseUrl))).filter((u) => onHost(u, HOST)).slice(0, 12);
}

/**
 * 選用的匯出：這一頁裡屬於這則活動的 HTML（不含站內選單、頁尾與「同期優惠」）。
 * 文章頁（article_new.aspx）是空殼，活動文字由瀏覽器另外載入（就是清單回報的那一份），所以回空字串，不把選單當成活動內容。
 */
export function detailBody(html) {
  const s = String(html).replace(/<!--[\s\S]*?-->/g, ' ');
  if (/<section[^>]*class="[^"]*\bm-article-main\b/i.test(s)) return '';
  const start = s.search(/<body\b/i);
  return (start < 0 ? s : s.slice(start))
    .replace(/<(script|style|header|footer|nav|aside|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<section[^>]*class="[^"]*\bm-topbar\b[\s\S]*?<\/section>/gi, ' ')
    .replace(/<ul[^>]*class="[^"]*\b(?:nav|menu)\b[^"]*"[\s\S]*?<\/ul>/gi, ' ');
}
