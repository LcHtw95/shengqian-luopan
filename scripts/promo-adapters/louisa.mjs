// 省錢羅盤｜店家活動轉接器：路易莎（規格附錄 C）
// 公告清單每頁 5 則、清單上就有全文；舊公告不下架，所以「不在清單上」不代表結束。
// 讀到涵蓋所有還沒結束的紀錄為止，最多 3 頁（呼叫端用 keys 告知還沒結束的紀錄有哪些清單鍵）。
// 清單上的日期是公告日（listedAt）；活動期間寫在內文，常只寫到月份。
import { parsePeriod, NO_YEAR } from '../promo-dates.mjs';
import { abs, decode, getList, onHost, textOf, uniq } from './_util.mjs';

export const id = 'louisa';
const HOST = 'www.louisacoffee.co';
const LIST_URL = `https://${HOST}/news`;
const MAX_PAGES = 3;
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** 「Nov 30th , 2026」→ '2026-11-30'；認不得就回 null。 */
function postedAt(text) {
  const m = String(text).match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\s*,\s*(\d{4})/);
  const mon = m && MONTHS[m[1].toLowerCase()];
  if (!mon) return null;
  const d = `${m[3]}-${String(mon).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  return Number.isNaN(Date.parse(d)) || new Date(Date.parse(d)).getUTCDate() !== Number(m[2]) ? null : d;
}

// 清單頁的圖是縮圖（檔名結尾「(750x_)」），內頁是同一張的原圖（「()」）。清單上回報的改成內頁的寫法，
// list.json 與 fetch.json 才對得起來；指紋仍照清單頁原本的網址算（fpSeed），不會因為這個改動讓每一則都變成「變了」。
const fullSize = (u) => u.replace(/\((?:\d*x\d*_?)\)(\.[a-z]+)$/i, '()$1');

// 整段只有日期、星期與分隔符號的段落才當成活動日期字串（「兌換至某日」這種句子不算）
const ONLY_DATES = /^[\d\s./\-~～–—－年月日()（）一二三四五六:：至到起即]+$/;
const periodLike = (t) => { const r = parsePeriod(t); return !r.ambiguous || r.ambiguous === NO_YEAR; };

/** 解析一頁公告清單（純函式）。 */
export function parsePage(html, baseUrl = LIST_URL) {
  const s = String(html);
  const marks = [...s.matchAll(/<a\s+name="(\d+)"\s*>\s*<\/a>/gi)];
  const items = [];
  marks.forEach((m, i) => {
    const block = s.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : s.length);
    const title = textOf((block.match(/<h3[^>]*class="[^"]*\bChText\b[^"]*"[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || '');
    if (!title) return;
    const bodyStart = block.search(/class="[^"]*\bnews_content\b/i);
    const bodyEnd = block.indexOf('<!--end of row-->', bodyStart);
    const body = bodyStart < 0 ? '' : block.slice(bodyStart, bodyEnd < 0 ? block.length : bodyEnd).replace(/^[^>]*>/, '');
    const paragraphs = body.split(/<\/p>|<br\s*\/?>/i).map(textOf).filter(Boolean);
    const dateText = paragraphs.find((p) => [...p].length <= 40 && ONLY_DATES.test(p) && periodLike(p)) || null;
    const assets = uniq([...body.matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)].map((x) => abs(decode(x[1]), baseUrl))).filter((u) => onHost(u, HOST));
    items.push({
      key: `id${m[1]}`, title, dateText,
      listedAt: postedAt(textOf((block.match(/<h6[^>]*>([\s\S]*?)<\/h6>/i) || [])[1] || '')),
      url: `https://${HOST}/newsDetail/${m[1]}`, assets: uniq(assets.map(fullSize)), fpSeed: { assets }, section: 'news',
      content: [title, ...paragraphs].join('\n'),
    });
  });
  return items;
}

/**
 * keys：這個品牌還沒結束的紀錄的清單鍵（呼叫端提供；沒給就只讀第一頁）。
 * 回傳多一個 paged: true：讀幾頁依紀錄而定，筆數不能和前一天直接比（呼叫端不做「比上次少一半」那道檢查）。
 */
export async function list(request, { today, keys = [] } = {}) {
  const items = [];
  const sections = {};
  const seen = new Set();
  const wanted = new Set(keys);
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = page === 1 ? LIST_URL : `${LIST_URL}?page=${page}`;
    const res = await getList(request, url);
    const found = parsePage(res.text(), url).filter((it) => !seen.has(it.key));
    for (const it of found) { seen.add(it.key); items.push({ ...it, section: `page-${page}` }); }
    // 後面的頁沒有新東西（到底了，或官網不認頁碼）不算分區變成 0；第一頁是空的才是結構變了
    if (found.length || page === 1) sections[`page-${page}`] = found.length;
    if (!found.length || [...wanted].every((k) => seen.has(k))) break;
  }
  return { items, sections, notices: [], paged: true };
}

/** 內頁裡那一則消息的區塊：從 <a name="編號"> 到分享按鈕之前。找不到回 ''。 */
function detailBlock(html, n) {
  const s = String(html);
  const m = s.match(new RegExp(`<a\\s+name="${n}"\\s*>\\s*</a>`, 'i'));
  if (!m) return '';
  const end = s.indexOf('class="tags', m.index);
  return s.slice(m.index, end < 0 ? s.length : end);
}
const detailId = (url) => (String(url || '').match(/\/newsDetail\/(\d+)(?:[?#].*)?$/) || [])[1] || null;

/** 內頁：最終網址還是 newsDetail/<編號>，而且頁面上有那一則消息（同一個編號的錨點加標題）。 */
export function isDetail(res) {
  if (!res || res.status !== 200) return false;
  const n = detailId(res.finalUrl);
  return !!n && /<h3[^>]*class="[^"]*\bChText\b[^"]*"[^>]*>\s*\S/.test(detailBlock(res.text(), n));
}

/** 內頁那一則消息裡的圖。 */
export function detailAssets(html, baseUrl) {
  const block = detailBlock(html, detailId(baseUrl));
  return uniq([...block.matchAll(/<img[^>]*\ssrc\s*=\s*['"]([^'"]+)['"]/gi)].map((m) => abs(decode(m[1]), baseUrl))).filter((u) => onHost(u, HOST));
}
