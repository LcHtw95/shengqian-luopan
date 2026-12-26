// 省錢羅盤｜店家活動的瀏覽器端（app.js 只在 <body> 有 data-promos="1" 時才動態匯入；nearby.js 透過 deps.loadPromos 與 deps.promoView 使用）
//
// 簽名與回傳值是凍結的介面（規格 5.3、6.2 到 6.5）。
//
// 開關：<body> 沒有 data-promos="1" 時，四個函式都直接回傳空值、不發任何請求、不改任何 DOM。
// 有的時候，頁面上的判斷只用卡片與 [data-p-brand]、#home-promos 上的 data-* 屬性；
// dist/data/promos.json 只給附近清單用，抓取時帶 { cache: 'no-cache' }。
// 展開活動卡片、點活動的任何連結、切換篩選，都不發 luopan:* 事件，也不寫任何儲存空間（篩選只寫在網址的 ?show=）。
//
// 「今天」一律取頁面建置日與裝置日期兩者較晚的那一個：裝置時鐘調回過去時，不會把已經收起的活動救回來。
// 這裡的判斷只會讓東西收起來或加上說明，不會把建置時沒有輸出的活動變出來。
import { esc, safeUrl } from './render.js';
import { PROMO_TEXT, fill, promoDay } from './promo-text.js';
import { isDate, nextDay, promoStatus, brandFreshness, contentFreshness, liveToday, sortPromos, sortBoard, endsSoon, isBogo, SOON_DAYS, homeEligible, nearbyCounts, fromDataset } from './promo-core.js';
import { promoCard, promoStatusText } from './promo-render.js';

const T = PROMO_TEXT;
// 首頁區塊：每個品牌最多幾張、總共最多幾張；附近清單展開區最多幾張（規格 6.4、6.5）
const HOME_PER_BRAND = 2;
const HOME_MAX = 6;
// 窄螢幕（單欄）先列幾張：其餘的由樣式表收起來，並在 #home-promos-more 寫明收起幾筆
const HOME_NARROW = 2;
const NEARBY_MAX = 3;
const ID = /^[a-z0-9][a-z0-9-]*$/;

/** 這一頁有沒有開店家活動。沒有 document（在 Node 裡把兩個純函式拿來測）時不擋。 */
const off = () => typeof document !== 'undefined' && document.body?.dataset.promos !== '1';
/** 要動到頁面或發請求的兩個函式用：沒有 document 就等於關著。 */
const noPage = () => typeof document === 'undefined' || off();
const builtDay = () => (typeof document !== 'undefined' ? document.body?.dataset.built || '' : '');
const plain = (d) => promoDay(d, { plain: true });
const isLive = (s) => s === 'today' || s === 'today-timed';

/** 元素上的新鮮度門檻（data-aging、data-hide、data-note-days、data-hide-days）；缺的或不是數字的由 promo-core 補預設值。 */
function freshOf(el) {
  const n = (v) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const d = el?.dataset || {};
  return { agingDays: n(d.aging), hideDays: n(d.hide), contentNoteDays: n(d.noteDays), contentHideDays: n(d.hideDays) };
}

/**
 * 依今天的日期處理一張卡片：已結束或內容查核過久的收起來，其餘填上狀態用語；內容查核偏久的加一句說明。
 * 回傳 { rec, status, content, gone }。
 */
function refreshCard(card, today, fresh) {
  const rec = fromDataset(card.dataset, card.id);
  const status = promoStatus(rec, today);
  const content = contentFreshness(rec.source.verifiedAt, today, fresh);
  const gone = status === 'ended' || content === 'hide';
  const slot = card.querySelector('[data-p-status]');
  if (slot) slot.textContent = gone ? '' : promoStatusText(status, { next: nextDay(rec, today), from: rec.validFrom });
  // 靜態頁先寫的起始日：填了狀態就不必再寫一次
  const start = card.querySelector('[data-p-from]');
  if (start) start.hidden = true;
  let note = card.querySelector('.p-note');
  if (!gone && content === 'note') {
    if (!note) { note = document.createElement('p'); note.className = 'p-note'; card.append(note); }
    note.textContent = fill(T.card.contentNote, { date: plain(rec.source.verifiedAt) });
  } else note?.remove();
  return { rec, status, content, gone };
}

/** 活動卡片外面那個框：一張看得見的都沒有時整個收起來，不留一條空框。 */
function syncFrame(sec) {
  for (const box of sec.querySelectorAll('.p-cards')) box.hidden = ![...box.children].some((c) => !c.hidden);
}

const sorted = new WeakSet();
/** 頁面不是當天建置的時候，照今天的日期重排一次。只在第一次處理時做：頁面開著換日不重排，使用者正在看的卡片不會跳走。 */
function sortCards(sec, cards, today) {
  if (sorted.has(sec)) return;
  sorted.add(sec);
  const byRec = new Map(cards.map((c) => [c.rec, c.card]));
  const want = sortBoard(cards.map((c) => c.rec), today).map((rec) => byRec.get(rec));
  if (want.some((card, i) => card !== cards[i].card)) for (const card of want) card.parentElement.append(card);
}

/** 店家活動頁與通路頁的一個品牌區塊（規格 5.3 的 L1、L6 到 L8、L11、L12）。回傳這個品牌目前的樣子，給篩選鈕、跳轉列、全站空狀態與收錄範圍表用。 */
function refreshBrand(sec, today) {
  const state = sec.dataset.state;
  const out = { sec, ch: sec.dataset.ch || '', open: false, cards: [], listed: 0, withheld: false, notice: false };
  // 建置時就沒有卡片的狀態（收起、等人確認、暫停、不收錄）：說明已經印在頁面上，這裡不動。
  // 其中等人確認、暫停、對照過但太久沒再對照的品牌是「收著沒列」，不是沒有活動
  if (state !== 'ok' && state !== 'suspect') {
    out.withheld = state === 'review' || state === 'paused' || (state === 'stale' && isDate(sec.dataset.reconciled));
    out.notice = true;
    return out;
  }
  const fresh = freshOf(sec);
  const freshness = brandFreshness(sec.dataset.reconciled, today, fresh);
  const stale = freshness === 'stale';
  const cards = [...sec.querySelectorAll('[data-promo]')].map((card) => {
    const r = refreshCard(card, today, fresh);
    const gone = r.gone || stale;
    card.hidden = gone;
    return { card, rec: r.rec, gone, live: isLive(r.status), bogo: isBogo(r.rec), soon: !gone && endsSoon(r.rec, today) };
  });
  if (cards.length) sortCards(sec, cards, today);
  syncFrame(sec);
  const shown = cards.filter((c) => !c.gone).length;
  for (const n of sec.querySelectorAll('[data-p-count]')) n.textContent = String(shown);
  const set = (sel, show) => { for (const el of sec.querySelectorAll(sel)) el.hidden = !show; };
  // 一張都不剩時改用建置時預先印好的空狀態說明；整個品牌收起時兩段都不顯示，只留收起的原因
  set('[data-p-listed]', !stale && shown > 0);
  set('[data-p-none]', !stale && shown === 0);
  set('.p-aging', freshness === 'aging');
  set('.p-stale', stale);
  set('.p-suspect', !stale && state === 'suspect');
  return { ...out, open: true, cards, listed: shown, withheld: stale, notice: stale || state === 'suspect' || freshness === 'aging' };
}

// 四種篩選（單選）。鍵也是網址參數 ?show= 的值；「全部」不寫進網址
const FILTERS = {
  all: { keep: () => true, status: T.page.statusAll },
  today: { keep: (c) => c.live, status: T.page.statusToday },
  bogo: { keep: (c) => c.bogo, status: T.page.statusBogo },
  soon: { keep: (c) => c.soon, status: T.page.statusSoon },
};
const isFilter = (v) => typeof v === 'string' && Object.hasOwn(FILTERS, v);
const inSpa = () => document.body?.dataset.spa === '1';
/** 網址上的篩選；單頁版的網址只有路由，不讀也不寫。 */
function showFromUrl() {
  if (inSpa()) return 'all';
  const v = new URLSearchParams(location.search).get('show');
  return isFilter(v) ? v : 'all';
}
function showToUrl(show) {
  if (inSpa()) return;
  const url = new URL(location.href);
  if (show === 'all') url.searchParams.delete('show'); else url.searchParams.set('show', show);
  if (url.href !== location.href) history.replaceState(history.state, '', url);
}

// 篩選鈕的狀態（放在網址與記憶體，不存檔）。鍵是 #p-filter 這個元素：單頁版換頁回來時畫面是重新放進去的，
// 會是新的元素、回到預設的「全部」；同一個畫面重跑（頁面開著換了日期）則沿用使用者選的那一顆
const filters = new WeakMap();
let shownFilter = null; // 目前畫面上那一組篩選鈕的狀態（列印前後要用）
let printBound = false;

/** 店家活動頁的篩選鈕、跳轉列、全站空狀態與收錄範圍表的項數。 */
function initList(root, brands) {
  const empty = root.querySelector('#p-empty');
  // 全站空狀態說的是「沒有收錄到」：有品牌只是收著沒列（太久沒對照、等人確認、暫停）時不能這樣說，讓各品牌自己的說明去講
  if (empty) empty.hidden = brands.some((b) => b.withheld || b.cards.some((c) => !c.gone));
  // 收錄範圍表的「目前項數」跟著品牌區塊的項數（不受篩選鈕影響）；整個品牌收起時是 0
  const byCh = new Map(brands.map((b) => [b.ch, b]));
  for (const el of root.querySelectorAll('[data-p-cov]')) {
    const b = byCh.get(el.dataset.pCov);
    if (b && b.open) el.textContent = String(b.listed);
  }
  const box = root.querySelector('#p-filter');
  const buttons = box ? [...box.querySelectorAll('button[data-show]')].filter((b) => isFilter(b.dataset.show)) : [];
  const reset = root.querySelector('#p-f-reset');
  const status = root.querySelector('#p-status');
  if (!buttons.length) return;
  let st = filters.get(box);
  const first = !st;
  if (first) { st = { box, show: 'all', printing: false, said: false }; filters.set(box, st); }
  st.brands = brands;
  // 每顆鈕上的件數：依今天的日期算，不受目前選哪一顆影響
  const cards = brands.flatMap((b) => b.cards).filter((c) => !c.gone);
  for (const b of buttons) { const n = b.querySelector('[data-p-n]'); if (n) n.textContent = String(cards.filter(FILTERS[b.dataset.show].keep).length); }
  st.apply = (show, announce) => {
    st.show = show;
    const all = show === 'all';
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.show === show));
    let n = 0;
    for (const b of st.brands) {
      let k = 0;
      for (const c of b.cards) {
        const on = !c.gone && FILTERS[show].keep(c);
        c.card.hidden = !on;
        if (on) k++;
      }
      syncFrame(b.sec);
      // 品牌標題下的「n 項」跟著畫面上看得見的張數：篩選時不改的話，數字會和底下的卡片對不起來
      if (b.open) for (const el of b.sec.querySelectorAll('[data-p-count]')) el.textContent = String(k);
      // 沒有符合項目的品牌整段收起；有加註、收起或清單異常說明的品牌照留，說明不能因為篩選而消失
      const gone = !all && k === 0 && !b.notice;
      b.sec.hidden = gone;
      for (const el of root.querySelectorAll('[data-p-bn]')) {
        if (el.dataset.pBn !== b.ch) continue;
        if (b.open) el.textContent = b.withheld ? T.page.jumpPending : String(k);
        const link = el.closest('a');
        if (link) link.hidden = gone;
      }
      n += k;
    }
    if (reset) reset.hidden = all;
    if (announce && status) { st.said = true; status.textContent = n === 0 && !all ? T.page.statusNone : fill(FILTERS[show].status, { n, days: SOON_DAYS }); }
  };
  shownFilter = st;
  if (!first) {
    // 同一個畫面重跑：維持原本選的那一顆；狀態列已經報過數字的話跟著更新
    st.apply(st.show, st.said);
    return;
  }
  const pick = (show) => { st.apply(show, true); showToUrl(show); };
  for (const b of buttons) b.addEventListener('click', () => pick(b.dataset.show));
  // 「看全部」按了就會消失：焦點交給「全部」那一顆，不掉回頁面最前面
  reset?.addEventListener('click', () => { pick('all'); buttons.find((b) => b.dataset.show === 'all')?.focus({ preventScroll: true }); });
  // 網址帶著篩選進來；但網址的錨點指到某一張卡片、篩選又會把它藏起來時，以那一張為準
  const want = showFromUrl();
  const target = hashTarget();
  const aimed = target && cards.find((c) => c.card.contains(target));
  const start = aimed && !FILTERS[want].keep(aimed) ? 'all' : want;
  st.apply(start, start !== 'all');
  if (start !== want) showToUrl(start);
  // 列印：紙上沒有篩選鈕也沒有狀態列，看不出印的是篩選過的子集，所以列印時一律印「全部」，印完再換回來
  if (printBound) return;
  printBound = true;
  addEventListener('beforeprint', () => {
    const f = shownFilter;
    if (!f || !f.box.isConnected || f.show === 'all') return;
    f.printing = f.show;
    f.apply('all', false);
  });
  addEventListener('afterprint', () => {
    const f = shownFilter;
    if (!f || !f.printing) return;
    const back = f.printing;
    f.printing = false;
    if (f.box.isConnected) f.apply(back, false);
  });
}

/** 網址的錨點指到的元素；沒有錨點、找不到，或單頁版（那裡的 # 是路由）時是 null。 */
function hashTarget() {
  if (inSpa()) return null;
  let id = location.hash.slice(1);
  try { id = decodeURIComponent(id); } catch { /* 不是合法的編碼：照原字找 */ }
  return id ? document.getElementById(id) : null;
}
/** 錨點指到某一張活動卡片時把它展開；指到收合區裡面的東西時把收合區打開。位置由 app.js 的 keepAnchor() 對齊。 */
function openTarget() {
  const el = hashTarget();
  if (!el) return;
  if (el.matches('.p-card')) { const d = el.querySelector('details.p-more'); if (d) d.open = true; return; }
  if (!el.closest('.p-card, #p-more')) return;
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
}
let hashBound = false;

// 首頁區塊的卡片在建置時的順序（挑出來的卡片會被搬到最前面，重跑時還要用原本的順序排同一天收錄的）
const homeOrder = new WeakMap();

/** 首頁區塊（規格 6.4）：只顯示今天符合條件的卡片，每個品牌與總數都有上限；一張都沒有就整段不出現。窄螢幕只看得到其中 HOME_NARROW 張。 */
function refreshHome(sec, today) {
  const fresh = freshOf(sec);
  const box = sec.querySelector('#home-promos-list');
  const picked = [];
  const perBrand = new Map();
  const cards = [...sec.querySelectorAll('[data-promo]')].map((card, at) => {
    if (!homeOrder.has(card)) homeOrder.set(card, at);
    const r = refreshCard(card, today, fresh);
    card.hidden = true;
    const ok = !r.gone && homeEligible(r.rec, { state: card.dataset.state, reconciledAt: card.dataset.reconciled }, today, fresh);
    return { card, i: homeOrder.get(card), ok, first: r.rec.firstSeenAt || '' };
  });
  // 第一次看到的日期新到舊；同一天的維持建置時的順序（設定檔的品牌順序、id）
  for (const c of cards.filter((x) => x.ok).sort((a, b) => (a.first > b.first ? -1 : a.first < b.first ? 1 : a.i - b.i))) {
    const ch = c.card.dataset.ch;
    if (picked.length >= HOME_MAX || (perBrand.get(ch) || 0) >= HOME_PER_BRAND) continue;
    perBrand.set(ch, (perBrand.get(ch) || 0) + 1);
    picked.push(c.card);
  }
  // 窄螢幕留下的優先取不同品牌，不夠再依順序補；這裡只做記號，要不要收起來由樣式表依螢幕寬度決定（轉向、縮放都不用重跑）
  const keep = new Set();
  const seen = new Set();
  for (const card of picked) if (keep.size < HOME_NARROW && !seen.has(card.dataset.ch)) { seen.add(card.dataset.ch); keep.add(card); }
  for (const card of picked) if (keep.size < HOME_NARROW) keep.add(card);
  for (const card of picked) { card.hidden = false; card.classList.toggle('p-rest', !keep.has(card)); box?.append(card); }
  const more = sec.querySelector('#home-promos-more');
  if (more) {
    const rest = picked.length - keep.size;
    more.hidden = rest === 0;
    more.textContent = rest ? fill(T.home.narrowMore, { shown: keep.size, rest }) : '';
  }
  sec.hidden = picked.length === 0;
}

/**
 * 頁面載入（或單頁版換頁）後呼叫一次：依當下的「今天」收起已結束的卡片、填狀態文字、
 * 切換品牌的加註與收起說明、處理首頁區塊與篩選鈕；成功跑完才把 [data-p-nojs] 的說明藏起來。
 * root：document 或剛換上的頁面節點；deps：app.js 傳入的那一組（用得到 TODAY；有 today() 時以它為準）。
 * 頁面開著跨過午夜時，app.js 會用新的日期再呼叫一次：重跑只會依新的日期重新判斷，不會重複綁定，也不會動使用者選的篩選。
 * 沒有回傳值。
 */
export function initPromos(root, deps) {
  if (noPage() || !root) return;
  try { refreshAll(root, deps); } catch (e) {
    // 中途出錯：讓「這份清單產生於…」的說明顯示出來、收起按了沒反應的篩選鈕（樣式看 p-failed），錯誤照常往外丟
    document.documentElement.classList.add('p-failed');
    throw e;
  }
}
function refreshAll(root, deps) {
  const device = typeof deps?.today === 'function' ? deps.today() : deps?.TODAY;
  const today = liveToday(builtDay(), device);
  if (!isDate(today)) return;
  const brands = [...root.querySelectorAll('[data-p-brand]')].map((sec) => refreshBrand(sec, today));
  if (root.querySelector('#p-list')) initList(root, brands);
  const home = root.querySelector('#home-promos');
  if (home) refreshHome(home, today);
  for (const el of root.querySelectorAll('[data-p-nojs]')) el.hidden = true;
  if (!hashBound) {
    hashBound = true;
    openTarget();
    addEventListener('hashchange', openTarget);
  }
}

let cache = null;
const cleanData = (doc) => {
  if (!doc || doc.kind !== 'promos' || doc.enabled !== true || doc.paused === true) return null;
  if (!isDate(doc.builtFor) || !Array.isArray(doc.brands) || !Array.isArray(doc.promos)) return null;
  return {
    ok: true, builtFor: doc.builtFor, fresh: doc.fresh && typeof doc.fresh === 'object' ? doc.fresh : {},
    brands: doc.brands.filter((b) => b && typeof b.channel === 'string' && ID.test(b.channel)),
    promos: doc.promos.filter((p) => p && typeof p.channelId === 'string'),
  };
};

/**
 * 載入 dist/data/promos.json（只給附近清單用）。回傳快取的 Promise，不會 reject：
 *   成功：{ ok: true, builtFor, fresh, brands, promos }
 *   失敗：{ ok: false }（失敗的結果不留在快取裡，下一次呼叫會重新載入）
 *   功能關閉（<body> 沒有 data-promos）：{ ok: false, off: true }，而且不發請求
 */
export function loadPromos(deps) {
  if (noPage()) return Promise.resolve({ ok: false, off: true });
  if (!cache) {
    const mine = cache = fetch((deps?.BASE || './') + 'data/promos.json', { cache: 'no-cache' })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((doc) => { const data = cleanData(doc); if (!data) throw new Error('店家活動資料的格式不對'); return data; })
      .catch((e) => { console.warn(e); if (cache === mine) cache = null; return { ok: false }; });
  }
  return cache;
}

// ----- 附近清單用的兩個純函式 -----
const nameOf = (ctx, ch, brand) => (typeof brand?.name === 'string' && brand.name) || (typeof ctx?.channelName === 'function' ? ctx.channelName(ch) : ctx?.channelName) || '';
const hrefOf = (ctx, path) => (typeof ctx?.href === 'function' ? ctx.href(path) : path);
const brandOf = (data, ch) => (data && data.ok && Array.isArray(data.brands) ? data.brands.find((b) => b && b.channel === ch) || null : null);
const promosOf = (data, ch) => (Array.isArray(data.promos) ? data.promos.filter((p) => p && p.channelId === ch) : []);
const todayOf = (data, ctx) => liveToday(data.builtFor, ctx?.today);
/** 展開區與收合列列得出來的紀錄：還沒結束、已複核、內容查核沒有過久（和 nearbyCounts 的 n 同一個條件）。 */
const listable = (p, today, fresh) => p.confirmed === true && promoStatus(p, today) !== 'ended' && contentFreshness(p.source?.verifiedAt, today, fresh) === 'ok';

/**
 * 附近清單收合列的那一行（<p class="n-promo" id="n-p-<通路>">…），純函式，回傳 HTML 字串。
 * ch：通路 id；data：loadPromos 解析出來的物件，還沒載入時是 null；
 * ctx：{ today, href, spa, channelName }。
 * 只在品牌清單對照是 fresh、狀態是 ok，而且 nearbyCounts() 的 n 至少是 1 時輸出；其他情況回傳空字串。
 * 只給件數：不放標題、金額、日期，也不下「可用」這類結論。
 */
export function nearbyPromoLine(ch, data, ctx) {
  if (off() || typeof ch !== 'string' || !ID.test(ch)) return '';
  const brand = brandOf(data, ch);
  if (!brand) return '';
  const today = todayOf(data, ctx);
  const { n, m } = nearbyCounts(promosOf(data, ch), { state: brand.state, reconciledAt: brand.reconciledAt, channel: ch }, today, data.fresh);
  if (!(n >= 1)) return '';
  return `<p class="n-promo" id="n-p-${esc(ch)}">${esc(m >= 1 ? fill(T.nearby.lineWithToday, { n, m }) : fill(T.nearby.line, { n }))}</p>`;
}

/**
 * 附近清單展開區的店家活動段落（<div class="n-promos" id="n-pd-<通路>">…），純函式，回傳 HTML 字串。
 * 參數同 nearbyPromoLine。功能關閉、還沒載入、設定檔沒有這個品牌時回傳空字串
 * （功能關閉時，展開區的 HTML 必須和沒有這個功能時逐字相同）。
 */
export function nearbyPromoDetail(ch, data, ctx) {
  if (off() || !data || data.off || typeof ch !== 'string' || !ID.test(ch)) return '';
  const pageLink = `<a href="${esc(hrefOf(ctx, 'promos/'))}">${esc(T.nearby.pageLink)}</a>`;
  const wrap = (name, inner) => `<div class="n-promos" id="n-pd-${esc(ch)}">${name ? `<h5>${esc(fill(T.brand.heading, { brand: name }))}</h5>` : ''}${inner}</div>`;
  // 載入失敗：不知道這個通路有沒有收錄，只說資料沒載到
  if (!data.ok) return wrap('', `<p>${esc(T.nearby.loadFailed)}${pageLink}</p>`);
  const brand = brandOf(data, ch);
  if (!brand) return '';
  const name = nameOf(ctx, ch, brand);
  if (!name) return '';
  const url = safeUrl(brand.promoUrl);
  const official = url ? `<a href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(fill(T.brand.officialLink, { brand: name }))} ↗</a>` : '';
  const p = (textHtml, link = '') => wrap(name, `<p>${textHtml}${link}</p>`);
  const state = brand.state;
  if (state === 'off') {
    const reason = T.offReason[brand.offReason];
    return reason ? p(esc(fill(T.nearby.off, { brand: name, reason })), official) : '';
  }
  if (state === 'paused') return p(esc(fill(T.brand.paused, { brand: name })), official);
  if (state === 'review') return p(esc(fill(T.brand.review, { brand: name })), official);
  const today = todayOf(data, ctx);
  const fresh = data.fresh;
  const freshness = brandFreshness(brand.reconciledAt, today, fresh);
  const date = isDate(brand.reconciledAt) ? plain(brand.reconciledAt) : '';
  if (state === 'stale' || freshness === 'stale') return p(esc(date ? fill(T.brand.stale, { brand: name, date }) : fill(T.brand.staleNever, { brand: name })), official);
  if (state !== 'ok' && state !== 'suspect') return '';
  if (state === 'suspect') return p(esc(fill(T.nearby.suspect, { brand: name })), pageLink);
  if (freshness === 'aging') return p(esc(fill(T.nearby.aging, { brand: name, date })), pageLink);

  const mine = promosOf(data, ch);
  // 店家活動頁與通路頁上看得到的筆數（含還沒複核與加註的）：「看全部 n 項」連過去會看到的就是這麼多
  const onPage = mine.filter((x) => promoStatus(x, today) !== 'ended' && contentFreshness(x.source?.verifiedAt, today, fresh) !== 'hide');
  const cards = sortPromos(onPage.filter((x) => listable(x, today, fresh)), today).slice(0, NEARBY_MAX)
    .map((x) => promoCard(x, { idPrefix: 'np-', heading: 'h6', brandName: name, today })).filter(Boolean);
  if (!cards.length) {
    // 件數只算點過去真的看得到的；保留與還沒整理的公告在店家活動頁上沒有東西可看，只說有這回事，連到官方活動入口
    if (onPage.length) return p(esc(fill(T.nearby.noneMore, { date, brand: name, n: onPage.length })), pageLink);
    const unread = [brand.held, brand.backlog].some((v) => Number.isInteger(v) && v > 0);
    return unread ? p(esc(fill(T.nearby.noneUnread, { date, brand: name })), official) : p(esc(fill(T.nearby.none, { date, brand: name })));
  }
  // 通路頁的那一段（單頁版的網址只有路由，不能再接錨點）
  const all = `<p><a href="${esc(hrefOf(ctx, `channels/${ch}/`) + (ctx?.spa ? '' : '#promos'))}">${esc(fill(T.nearby.all, { brand: name, n: onPage.length }))}</a></p>`;
  return wrap(name, `<p class="muted small">${esc(T.nearby.lead)}</p><div class="p-cards">${cards.join('')}</div>${all}`);
}
