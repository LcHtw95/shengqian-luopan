// 省錢羅盤｜店家活動轉接器：全聯（規格附錄 C）
// 檔期頁把資料內嵌在 <script id="__NEXT_DATA__"> 裡，從那裡取（不走 /_next/data/，那條路的網址會隨網站改版變動）。
// - 讀 /campaign/life-will/edm（本檔起訖日、主打摘要、DM 的 PDF）、/campaign/life-will/best-buy/<分頁名>（每個分頁一項）、
//   /campaign/latest（最新活動，每個活動一項）。印花積分與預購第一版不讀。
// - 帶時間的欄位是 UTC，先轉成台灣日期再用（直接取日期字串會早一天）。
// - latest 的 closeDate 是活動結束；endDate 是頁面下架時間，不拿來當期限。
// - 「本檔必買」每週換品項，品項的起訖日比整檔短，所以每週會是新的一項（key 帶起始日）。
// - key：頁面別加起始日，名稱是中文的再加名稱雜湊前 6 碼（edm-20261218、bb-20261218-3fa91c、lt-7be20d）。
import { abs, countSections, decode, getList, hash6, onHost, slashRange, textOf, twDate, uniq } from './_util.mjs';

export const id = 'pxmart';
const HOST = 'www.pxmart.com.tw';
const EDM_URL = `https://${HOST}/campaign/life-will/edm`;
const BEST_BUY_URL = `https://${HOST}/campaign/life-will/best-buy`;
const LATEST_URL = `https://${HOST}/campaign/latest`;
const compact = (d) => String(d || '').replace(/-/g, '');

/** 取出頁面內嵌的資料；沒有或不是合法 JSON 就回 null。 */
export function nextData(html) {
  const m = String(html).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}
const props = (html) => nextData(html)?.props?.pageProps || null;
/** 內嵌資料裡的檔案網址。回傳的是正規化後的網址（和其他轉接器一樣經過 abs），不把資料裡的原始字串原樣往下傳。 */
const mediaUrl = (node) => {
  const raw = node?.data?.attributes?.url;
  const u = typeof raw === 'string' && raw.trim() ? abs(raw, EDM_URL) : null;
  return u && onHost(u, HOST) ? u : null;
};

/** 檔期頁（edm）：一項。 */
export function parseEdm(html) {
  const a = props(html)?.model?.attributes;
  if (!a) return [];
  const from = twDate(a.startDate);
  const until = twDate(a.endDate);
  if (!from) return [];
  const pdf = mediaUrl(a.file);
  return [{
    key: `edm-${compact(from)}`, title: `生活誌 ${textOf(a.title || '')}`.trim(), dateText: slashRange(from, until), listedAt: null,
    url: EDM_URL, assets: uniq([pdf]), section: 'edm',
  }];
}

/** best-buy 分頁的名稱清單（「猜你喜歡」是推薦區，不是活動分頁）。 */
export function tabNames(html) {
  const cats = props(html)?.parentCategories;
  if (!Array.isArray(cats)) return [];
  return uniq(cats.filter((c) => c && c.id > 0 && c.attributes?.name).map((c) => String(c.attributes.name)));
}
export const tabUrl = (name) => `${BEST_BUY_URL}/${encodeURIComponent(name)}`;

/** 一個 best-buy 分頁：一項（不逐品項）。起訖日取品項的最早起始與最晚結束，轉成台灣日期。 */
export function parseTab(html) {
  const data = nextData(html);
  const p = data?.props?.pageProps;
  const name = data?.query?.parentCategory;
  if (!p || typeof name !== 'string' || !name) return [];
  const goods = (Array.isArray(p.categories) ? p.categories : []).flatMap((c) => (Array.isArray(c?.group) ? c.group : []));
  const starts = goods.map((g) => twDate(g.startDate)).filter(Boolean).sort();
  const ends = goods.map((g) => twDate(g.endDate)).filter(Boolean).sort();
  const from = starts[0] || null;
  const until = ends.at(-1) || null;
  const own = (Array.isArray(p.parentCategories) ? p.parentCategories : []).find((c) => c?.attributes?.name === name)?.attributes || {};
  const paragraphImgs = [...String(own.paragraph || '').matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)].map((m) => abs(decode(m[1]), BEST_BUY_URL));
  const assets = uniq([mediaUrl(own.keyVisual), ...paragraphImgs]).filter((u) => onHost(u, HOST));
  return [{
    key: from ? `bb-${compact(from)}-${hash6(name)}` : `bb-${hash6(name)}`,
    title: name, dateText: slashRange(from, until), listedAt: null, url: tabUrl(name), assets, section: 'best-buy',
  }];
}

/** 最新活動：每個活動一項。清單不會拿掉過期的項目。 */
export function parseLatest(html) {
  const list = props(html)?.campaigns;
  if (!Array.isArray(list)) return [];
  const items = [];
  const seen = new Set();
  for (const c of list) {
    const a = c?.attributes;
    const title = typeof a?.title === 'string' ? a.title.trim() : '';
    if (!title) continue;
    const key = `lt-${hash6(title)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      key, title, dateText: slashRange(twDate(a.openDate), twDate(a.closeDate)), listedAt: null,
      url: `${LATEST_URL}/${encodeURIComponent(title)}`, assets: uniq([mediaUrl(a.listCover)]), section: 'latest',
    });
  }
  return items;
}

export async function list(request, { today } = {}) {
  const edm = await getList(request, EDM_URL);
  // best-buy 的網址會轉到第一個分頁；分頁名稱從那一頁的內嵌資料取，不寫死
  const first = await getList(request, BEST_BUY_URL);
  const firstName = nextData(first.text())?.query?.parentCategory;
  const items = [...parseEdm(edm.text()), ...parseTab(first.text())];
  for (const name of tabNames(first.text())) {
    if (name === firstName) continue;
    const res = await getList(request, tabUrl(name));
    items.push(...parseTab(res.text()));
  }
  const latest = await getList(request, LATEST_URL);
  items.push(...parseLatest(latest.text()));
  const seen = new Set();
  const kept = items.filter((it) => !seen.has(it.key) && seen.add(it.key));
  return { items: kept, sections: countSections(kept, ['edm', 'best-buy', 'latest']), notices: [] };
}

/** 內頁：沒有被轉走，而且內嵌資料裡有這一頁自己的內容。 */
export function isDetail(res) {
  if (!res || res.status !== 200 || !onHost(String(res.finalUrl || ''), HOST)) return false;
  const data = nextData(res.text());
  const p = data?.props?.pageProps;
  if (!p) return false;
  if (p.model?.attributes) return true; // 檔期頁與最新活動的內頁
  return typeof data.query?.parentCategory === 'string' && Array.isArray(p.parentCategories); // best-buy 的分頁
}

export function detailAssets(html, baseUrl) {
  const p = props(html);
  if (!p) return [];
  const a = p.model?.attributes;
  if (a) {
    const inBody = [...String(a.description || '').matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)].map((m) => abs(decode(m[1]), baseUrl));
    return uniq([mediaUrl(a.file), ...inBody]).filter((u) => onHost(u, HOST)).slice(0, 12);
  }
  return parseTab(html)[0]?.assets || [];
}

/**
 * 選用的匯出：內嵌資料裡、頁面文字上看不到（或寫法不同）的內容，整理成文字附在取回的內容後面，供原文比對。
 * 時間一律已經換成台灣日期；期間寫成 YYYY/MM/DD-YYYY/MM/DD。
 */
export function detailText(html) {
  const data = nextData(html);
  const p = data?.props?.pageProps;
  if (!p) return '';
  const lines = [];
  const a = p.model?.attributes;
  if (a) {
    const range = slashRange(twDate(a.startDate || a.openDate), twDate(a.endDate && a.startDate ? a.endDate : a.closeDate));
    if (range) lines.push(`活動期間（台灣日期）：${range}`);
    for (const k of ['topics', 'description']) if (a[k]) lines.push(...String(a[k]).split(/<\/(?:p|h\d|li)>/i).map(textOf).filter(Boolean));
  }
  const tab = parseTab(html)[0];
  if (tab) {
    if (tab.dateText) lines.push(`${tab.title} 品項期間（台灣日期）：${tab.dateText}`);
    for (const c of Array.isArray(p.categories) ? p.categories : []) {
      for (const g of Array.isArray(c?.group) ? c.group : []) {
        const range = slashRange(twDate(g.startDate), twDate(g.endDate));
        lines.push([g.name, g.promotionTag, g.priceRemarks, g.price != null ? `${g.price}元` : '', range].map((x) => textOf(x ?? '')).filter(Boolean).join('｜'));
      }
    }
  }
  return lines.join('\n');
}
