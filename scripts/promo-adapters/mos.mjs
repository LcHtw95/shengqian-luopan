// 省錢羅盤｜店家活動轉接器：摩斯漢堡（規格附錄 C）
// 內容幾乎都在活動圖上，全部屬圖片來源。
// - 只從 index.aspx 進入，不讀根網址（根網址回的是防護的驗證頁）。
// - 兩層：首頁找出「最新活動」總覽頁的連結（每次從首頁取，不寫死編號）→ 總覽頁上每個連到內頁的橫幅各列成一項。
// - 每一項的 assets 不得是空的：同一個內頁編號換了圖，要靠圖檔網址發現。總覽頁上看不到圖的項目，多讀那個內頁一次。
// - 清單上沒有日期，期間只印在海報上。
import { abs, countSections, decode, getList, onHost, textOf, uniq } from './_util.mjs';

export const id = 'mos';
const HOST = 'www.mos.com.tw';
const INDEX_URL = `https://${HOST}/index.aspx`;
const DETAIL = /\/news\/news\.aspx\?id=(\d+)\s*$/i;
/** 總覽頁上看不到圖、要多讀內頁的項目數上限（計入品牌的請求上限）。 */
const MAX_EXTRA = 6;

const imgs = (html, baseUrl) => uniq([...String(html).matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)]
  .map((m) => abs(decode(m[1]), baseUrl))).filter((u) => onHost(u, HOST) && /\/upload\//i.test(new URL(u).pathname));

/** 圖檔名稱（去掉副檔名、解開百分比編碼）；清單上沒有文字標題時拿它當標題。 */
const nameOf = (url) => { try { return decodeURIComponent(new URL(url).pathname.split('/').pop()).replace(/\.[a-z0-9]+$/i, ''); } catch { return ''; } };

/** 內頁的內容區塊（<div class="wrap">…</div>，到頁尾為止）。 */
const wrapOf = (html) => {
  const s = String(html);
  const start = s.search(/<div\s+class="wrap"/i);
  if (start < 0) return '';
  const end = s.indexOf('<footer', start);
  return s.slice(start, end < 0 ? s.length : end);
};

/** 從首頁找出「最新活動」總覽頁的網址（純函式）。找不到就回 null。 */
export function findOverview(html, baseUrl = INDEX_URL) {
  for (const m of String(html).matchAll(/<li\s+class="news_box"[^>]*>\s*<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (!/最新活動/.test(textOf(m[2]))) continue;
    const url = abs(m[1], baseUrl);
    if (url && onHost(url, HOST) && DETAIL.test(url)) return url.trim();
  }
  return null;
}

/** 解析總覽頁（純函式）：每個連到內頁的連結一項，同一個內頁的多張橫幅合成一項。連到別的網站的不回報。 */
export function parseOverview(html, baseUrl) {
  const block = wrapOf(html);
  const byKey = new Map();
  for (const m of block.matchAll(/<a\s+[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = abs(m[1], baseUrl);
    const n = url && onHost(url, HOST) ? (url.match(DETAIL) || [])[1] : null;
    if (!n) continue;
    const key = `id${n}`;
    const it = byKey.get(key) || { key, title: '', dateText: null, listedAt: null, url: `https://${HOST}/news/news.aspx?id=${n}`, assets: [], section: 'overview' };
    it.assets = uniq([...it.assets, ...imgs(m[2], baseUrl)]);
    const label = textOf(m[2]);
    if (!it.title) it.title = label || (it.assets[0] ? nameOf(it.assets[0]) : '');
    byKey.set(key, it);
  }
  return [...byKey.values()];
}

export async function list(request, { today } = {}) {
  const home = await getList(request, INDEX_URL);
  const overviewUrl = findOverview(home.text(), home.finalUrl || INDEX_URL);
  // 首頁上找不到總覽頁的連結：回報空清單，呼叫端會依筆數不足判定頁面結構變了
  if (!overviewUrl) return { items: [], sections: { overview: 0 }, notices: [] };
  const overview = await getList(request, overviewUrl);
  const items = parseOverview(overview.text(), overview.finalUrl || overviewUrl);
  let extra = 0;
  for (const it of items) {
    if (it.assets.length || extra >= MAX_EXTRA) continue;
    extra++;
    const res = await getList(request, it.url);
    it.assets = detailAssets(res.text(), res.finalUrl || it.url);
    if (!it.title && it.assets[0]) it.title = nameOf(it.assets[0]);
  }
  // 還是沒有圖的項目不回報（沒有辦法發現它換了內容）；標題一定要有
  const kept = items.filter((it) => it.assets.length).map((it) => ({ ...it, title: it.title || it.key }));
  return { items: kept, sections: countSections(kept, ['overview']), notices: [] };
}

/** 內頁：最終網址還是 news.aspx?id=，有內容區塊，而且不是防護的驗證頁。 */
export function isDetail(res) {
  if (!res || res.status !== 200) return false;
  if (!/\/news\/news\.aspx\?id=\d+/i.test(String(res.finalUrl || ''))) return false;
  const html = res.text();
  if (/startPow\(|\/\.anticc\//.test(html)) return false;
  const block = wrapOf(html);
  return !!block && (imgs(block, res.finalUrl).length > 0 || textOf(block).length > 20);
}

export function detailAssets(html, baseUrl) {
  return imgs(wrapOf(html), baseUrl);
}
