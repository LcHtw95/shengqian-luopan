// 省錢羅盤｜店家活動轉接器：摩斯漢堡（規格附錄 C）
// 內容幾乎都在活動圖上，全部屬圖片來源。
// - 只從 index.aspx 進入，不讀根網址（根網址回的是防護的驗證頁）。
// - 兩層：首頁找出「最新活動」總覽頁的連結（每次從首頁取，不寫死編號）→ 總覽頁上每個連到內頁的橫幅各列成一項。
// - 每一項的 assets 不得是空的：同一個內頁編號換了圖，要靠圖檔網址發現。總覽頁上看不到圖的項目，多讀那個內頁一次。
//   要多讀的超過上限、或讀了內頁還是找不到圖：不把那一項默默拿掉（摩斯不在清單上就算下架，拿掉等於誤下架），
//   而是整個品牌今天記成「頁面結構變了」（StructureError），不產生 gone、不算對照成功，看門狗當天會報。
// - 清單上沒有日期，期間只印在海報上。
import { StructureError, abs, countSections, decode, getList, onHost, textOf, uniq } from './_util.mjs';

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
    // 標題只用看得出活動的文字（連結文字、圖的 alt）。圖檔檔名（「官網大看板1980x693 (2)」）看不出是什麼活動，不當標題
    const alt = (m[2].match(/<img[^>]*\salt\s*=\s*['"]([^'"]*)['"]/i) || [])[1];
    const label = textOf(m[2]) || textOf(alt || '');
    if (!it.title) it.title = label;
    // 指紋沿用原本的算法（標題空著時用第一張圖的檔名），才不會因為改了標題的寫法讓每一項都變成「變了」
    if (!it.fpSeed?.title) it.fpSeed = { title: label || (it.assets[0] ? nameOf(it.assets[0]) : '') };
    byKey.set(key, it);
  }
  return [...byKey.values()];
}

/** 清單上完全沒有標題文字的項目：寫成「摩斯活動 id1094」，並標記沒有標題（內頁的標題由 --fetch 讀出來）。 */
const named = (it) => {
  const fpSeed = it.fpSeed?.title ? it.fpSeed : { title: it.assets[0] ? nameOf(it.assets[0]) || it.key : it.key };
  return it.title ? { ...it, fpSeed } : { ...it, fpSeed, title: `摩斯活動 ${it.key}`, untitled: true };
};
/** 圖檔放在 /Upload/images/YYYYMM/ 下：最近兩個月上傳的排前面，舊的排後面（只影響順序，不略過）。 */
function rankOf(it, today) {
  const months = it.assets.map((u) => (decodeURI(new URL(u).pathname).match(/\/images\/(20\d{2})(\d{2})\//) || []).slice(1).map(Number)).filter((x) => x.length === 2);
  if (!months.length || !today) return 5;
  const now = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7));
  return now - Math.max(...months.map(([y, m]) => y * 12 + m)) <= 1 ? 4 : 6;
}

export async function list(request, { today } = {}) {
  const home = await getList(request, INDEX_URL);
  const overviewUrl = findOverview(home.text(), home.finalUrl || INDEX_URL);
  // 首頁上找不到總覽頁的連結：回報空清單，呼叫端會依筆數不足判定頁面結構變了
  if (!overviewUrl) return { items: [], sections: { overview: 0 }, notices: [] };
  const overview = await getList(request, overviewUrl);
  const items = parseOverview(overview.text(), overview.finalUrl || overviewUrl);
  const keysOf = (list) => list.map((it) => it.key).join('、');
  const bare = items.filter((it) => !it.assets.length);
  // 太多項目在總覽頁上看不到圖：多半是總覽頁改版了（例如圖改成延遲載入）。不再多發請求，直接回報結構變了
  if (bare.length > MAX_EXTRA) throw new StructureError(`摩斯的總覽頁有 ${bare.length} 項看不到活動圖（${keysOf(bare)}），超過可以多讀內頁的上限 ${MAX_EXTRA} 項`);
  for (const it of bare) {
    const res = await getList(request, it.url);
    it.assets = detailAssets(res.text(), res.finalUrl || it.url);
  }
  const still = items.filter((it) => !it.assets.length);
  if (still.length) throw new StructureError(`摩斯有 ${still.length} 項在總覽頁與內頁都找不到活動圖（${keysOf(still)}）`);
  const kept = items.map(named).map((it) => ({ ...it, rank: rankOf(it, today) }));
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

/** 內容只在活動圖上：沒有讀到切好的圖，就等於沒有讀到這一項（--apply 用它判斷「待辦有沒有讀到」）。 */
export const imageOnly = true;

/** 內頁的活動標題：麵包屑最後一層（「首頁 / 2026聖誕歡聚」）。找不到回 ''。 */
export function detailTitle(html) {
  const crumb = (String(html).match(/<ul[^>]*class="[^"]*\bbreadcrumb\b[^"]*"[^>]*>([\s\S]*?)<\/ul>/i) || [])[1] || '';
  const parts = [...crumb.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => textOf(m[1])).filter(Boolean);
  return parts.length > 1 ? parts.at(-1) : '';
}
