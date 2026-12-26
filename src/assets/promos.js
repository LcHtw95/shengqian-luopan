// 省錢羅盤｜店家活動的瀏覽器端（app.js 只在 <body> 有 data-promos="1" 時才動態匯入；nearby.js 透過 deps.loadPromos 與 deps.promoView 使用）
//
// 簽名與回傳值是凍結的介面（規格 5.3、6.2 到 6.5）。
//
// 開關：<body> 沒有 data-promos="1" 時，匯出的函式都直接回傳空值、不發任何請求、不改任何 DOM。
// 有的時候，頁面上的判斷只用卡片與 [data-p-brand]、#home-promos 上的 data-* 屬性；
// dist/data/promos.json 給首頁的品牌格與項數、查詢結果的活動段落、附近清單用，抓取時帶 { cache: 'no-cache' }。
// 展開活動卡片、點活動的任何連結、切換篩選，都不發 luopan:* 事件，也不寫任何儲存空間（篩選只寫在網址的 ?show=）。
//
// 「今天」一律取頁面建置日與裝置日期兩者較晚的那一個：裝置時鐘調回過去時，不會把已經收起的活動救回來。
// 這裡的判斷只會讓東西收起來或加上說明，不會把建置時沒有輸出的活動變出來。
import { esc, safeUrl } from './render.js';
import { PROMO_TEXT, fill, promoDay } from './promo-text.js';
import { isDate, nextDay, promoStatus, liveOn, liveCounts, brandFreshness, contentFreshness, liveToday, sortPromos, sortBoard, endsSoon, isBogo, SOON_DAYS, homeEligible, nearbyCounts, fromDataset } from './promo-core.js';
import { promoCard, promoStatusText } from './promo-render.js';

const T = PROMO_TEXT;
// 首頁清單：每個品牌最多幾張、總共最多幾張（手機與桌機一樣）；附近清單展開區與首頁查詢結果最多幾張
const HOME_PER_BRAND = 2;
const HOME_MAX = 8;
const NEARBY_MAX = 3;
const FINDER_MAX = 3;
const ID = /^[a-z0-9][a-z0-9-]*$/;

/** 這一頁有沒有開店家活動。沒有 document（在 Node 裡把兩個純函式拿來測）時不擋。 */
const off = () => typeof document !== 'undefined' && document.body?.dataset.promos !== '1';
/** 要動到頁面或發請求的兩個函式用：沒有 document 就等於關著。 */
const noPage = () => typeof document === 'undefined' || off();
const builtDay = () => (typeof document !== 'undefined' ? document.body?.dataset.built || '' : '');
const plain = (d) => promoDay(d, { plain: true });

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
    return { card, rec: r.rec, gone, ...marksOf(r.rec, today) };
  });
  if (cards.length) sortCards(sec, cards, today);
  syncFrame(sec);
  const shown = cards.filter((c) => !c.gone).length;
  for (const n of sec.querySelectorAll('[data-p-count]')) n.textContent = String(shown);
  // 品牌頁 H1 下面那顆「店家活動 n 項」：整個品牌收起時不寫數字，免得看起來像沒有活動
  for (const n of document.querySelectorAll('.p-jump [data-p-jump]')) n.textContent = stale ? '' : ` ${fill(T.brand.jumpCount, { n: shown })}`;
  const set = (sel, show) => { for (const el of sec.querySelectorAll(sel)) el.hidden = !show; };
  // 一張都不剩時改用建置時預先印好的空狀態說明；整個品牌收起時兩段都不顯示，只留收起的原因
  set('[data-p-listed]', !stale && shown > 0);
  set('[data-p-none]', !stale && shown === 0);
  set('.p-aging', freshness === 'aging');
  set('.p-stale', stale);
  set('.p-suspect', !stale && state === 'suspect');
  return { ...out, open: true, cards, listed: shown, withheld: stale, notice: stale || state === 'suspect' || freshness === 'aging' };
}

/** 一筆活動符合哪幾種篩選。店家活動頁的篩選與首頁搜尋建議的件數都用這一份，兩邊才不會各說各話。 */
const marksOf = (rec, today) => ({ live: liveOn(rec, today), bogo: isBogo(rec), soon: endsSoon(rec, today) });

// 四種篩選（單選）。鍵也是網址參數 ?show= 的值；「全部」不寫進網址
const FILTERS = {
  all: { keep: () => true, status: T.page.statusAll },
  today: { keep: (c) => c.live, status: T.page.statusToday },
  bogo: { keep: (c) => c.bogo, status: T.page.statusBogo },
  soon: { keep: (c) => c.soon, status: T.page.statusSoon },
};
const isFilter = (v) => typeof v === 'string' && Object.hasOwn(FILTERS, v);
const inSpa = () => document.body?.dataset.spa === '1';
let asked = ''; // 單頁版：從搜尋建議點過來時要套用的篩選，用過一次就清掉
/** 單頁版的網址帶不了篩選：換到店家活動頁之前先在這裡講好要看哪一種（只放在記憶體）。 */
export function askFilter(show) { asked = isFilter(show) ? show : ''; }
/** 網址上的篩選；單頁版的網址只有路由，不讀也不寫，改看 askFilter() 交代的那一種。 */
function showFromUrl() {
  if (inSpa()) { const v = asked || 'all'; asked = ''; return v; }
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
  const withheld = brands.some((b) => b.withheld);
  // 每顆鈕上的件數：依今天的日期算，不受目前選哪一顆影響。有品牌收著沒列時不印 0：那不是沒有活動
  const cards = brands.flatMap((b) => b.cards).filter((c) => !c.gone);
  for (const b of buttons) { const n = b.querySelector('[data-p-n]'); if (n) { const k = cards.filter(FILTERS[b.dataset.show].keep).length; n.textContent = k || !withheld ? String(k) : ''; } }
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
      // 品牌標題下的「n 項」：篩選時同時寫出符合幾項、共幾項。只寫符合的，0 項會被看成「對照過官網、沒有活動」
      if (b.open) for (const el of b.sec.querySelectorAll('[data-p-count]')) el.textContent = all ? String(k) : fill(T.page.countFiltered, { n: k, all: b.listed });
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
    if (announce && status) { st.said = true; const held = st.brands.some((b) => b.withheld); status.textContent = n === 0 && (held || !all) ? (held ? T.page.statusNoneWithheld : T.page.statusNone) : fill(FILTERS[show].status, { n, days: SOON_DAYS }); }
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

/**
 * 首頁的活動清單：只顯示今天符合條件的卡片，先每個品牌一張、再各出第二張。
 * 品牌照設定檔的順序，同一家裡先列比較快結束的（和店家活動頁同一套排序）。
 * 一張都沒有時改印「今天沒有可以列在這裡的活動」，不把整段藏起來。
 */
function refreshHome(sec, today) {
  const fresh = freshOf(sec);
  const box = sec.querySelector('#home-promos-list');
  const byBrand = new Map((sec.dataset.order || '').split(' ').filter(Boolean).map((ch) => [ch, []]));
  for (const card of sec.querySelectorAll('[data-promo]')) {
    const r = refreshCard(card, today, fresh);
    card.hidden = true;
    const ch = card.dataset.ch;
    if (!byBrand.has(ch)) byBrand.set(ch, []);
    if (!r.gone && homeEligible(r.rec, { state: card.dataset.state, reconciledAt: card.dataset.reconciled }, today, fresh)) byBrand.get(ch).push([r.rec, card]);
  }
  // 卡片會被搬動，重跑時品牌順序要和第一次一樣：記在區塊上
  sec.dataset.order = [...byBrand.keys()].join(' ');
  const lists = [...byBrand.values()].map((l) => {
    const cardOf = new Map(l);
    return sortBoard(l.map(([rec]) => rec), today).slice(0, HOME_PER_BRAND).map((rec) => cardOf.get(rec));
  });
  const picked = [];
  for (let turn = 0; turn < HOME_PER_BRAND; turn++) for (const l of lists) if (l[turn]) picked.push(l[turn]);
  // 已經照順序排在最前面的就不搬：分頁開著換日時，使用者正在看的卡片與焦點不會跳走
  const show = picked.slice(0, HOME_MAX);
  if (box && show.some((card, i) => box.children[i] !== card)) box.prepend(...show);
  for (const card of show) card.hidden = false;
  if (box) box.hidden = !show.length;
  for (const [sel, on] of [['#home-promos-lead', show.length > 0], ['#home-promos-empty', !show.length]]) { const el = sec.querySelector(sel); if (el) el.hidden = !on; }
  sec.hidden = false;
}

/** 品牌區塊在今天看得到的紀錄：還沒結束、內容查核沒有過久（含未複核與限定付款方式的）。 */
const onPageOf = (data, ch, today) => promosOf(data, ch).filter((p) => promoStatus(p, today) !== 'ended' && contentFreshness(p.source?.verifiedAt, today, data.fresh) !== 'hide');
/** 品牌今天的狀態：'ok'、'suspect'、'aging'，或收著沒列的 'stale'、'review'、'paused'、'off'。 */
function brandWord(brand, today, fresh) {
  if (brand.state !== 'ok' && brand.state !== 'suspect') return brand.state;
  const f = brandFreshness(brand.reconciledAt, today, fresh);
  return f === 'stale' ? 'stale' : brand.state === 'suspect' ? 'suspect' : f === 'aging' ? 'aging' : 'ok';
}

/** 一個品牌今天在期間內的項數怎麼寫（品牌格與搜尋建議共用）：有未複核的一定寫出來。 */
function tileText(mine) {
  const unsure = mine.filter((p) => p.confirmed !== true).length;
  return !mine.length ? T.home.tileNone : fill(!unsure ? T.home.tile : unsure === mine.length ? T.home.tileUnconfirmed : T.home.tilePartly, { n: mine.length });
}

/** 件數後面的「・含限卡、未複核與確認中」：算進去的有哪幾種就寫哪幾種，一種都沒有是空字串。 */
function withText(list, suspect = false, unsure = true) {
  const what = [list.some((p) => p.payLimit) && T.home.withPay, unsure && list.some((p) => p.confirmed !== true) && T.home.withUnconfirmed, suspect && T.finder.suggestSuspect].filter(Boolean);
  return what.length ? fill(T.finder.suggestWith, { what: [what.slice(0, -1).join(T.date.join), what.at(-1)].filter(Boolean).join(T.home.withJoin) }) : '';
}

/**
 * 首頁 H1 下一行與品牌格的字，純函式。回傳 { line, tiles: Map(通路 → 字), total }；資料沒載到時是 null。
 * 項數只算今天在期間內的，含限定付款方式與未複核的（那一行會寫出來）；
 * 收著沒列、或官網清單有異常還沒確認的品牌寫原因，不算進項數。
 */
export function homeSummary(data, ctx) {
  if (off() || !data || !data.ok) return null;
  const today = todayOf(data, ctx);
  if (!isDate(today)) return null;
  const word = { stale: T.page.jumpPending, review: T.page.jumpReview, suspect: T.page.jumpReview, paused: T.page.jumpPaused };
  const tiles = new Map();
  const live = [];
  let withheld = false;
  let aging = false;
  let brands = 0;
  let total = 0;
  for (const b of data.brands) {
    const state = brandWord(b, today, data.fresh);
    if (state === 'off') continue;
    const page = state === 'stale' || state === 'review' || state === 'paused' ? [] : onPageOf(data, b.channel, today);
    total += page.length;
    if (word[state]) { withheld = true; tiles.set(b.channel, word[state]); continue; }
    const mine = page.filter((p) => liveOn(p, today));
    if (mine.length) { brands++; if (state === 'aging') aging = true; }
    live.push(...mine);
    tiles.set(b.channel, tileText(mine));
  }
  const what = [live.some((p) => p.payLimit) && T.home.withPay, live.some((p) => p.confirmed !== true) && T.home.withUnconfirmed].filter(Boolean).join(T.home.withJoin);
  const day = promoDay(today);
  // 一項都沒有時分兩種：品牌都對照過、真的沒有；或有品牌收著沒列，那就不能說沒有
  const line = !live.length ? fill(withheld ? T.home.todayWithheld : T.home.todayNone, { day })
    : fill(what ? T.home.todayWith : T.home.today, { day, brands, n: live.length, what }) + (aging ? T.home.todayAging : '');
  return { line, tiles, total };
}
// 首頁搜尋框打哪些字會建議活動類型（1 已經換成一）。鍵同 FILTERS
const SUGGEST_WORDS = {
  bogo: ['買一送一的活動'],
  today: ['今天的活動', '今日活動'],
  soon: ['快結束的活動', '快到期的活動', '即將結束', '即將到期'],
};
/** 打的字對不對得上：從頭打起的一個字也算；兩個字以上時，包含在詞裡，或整個詞（不含「的活動」）包含在打的字裡，都算。 */
function wordHit(typed, word) {
  const core = word.replace(/的?活動$/, '');
  return word.startsWith(typed) || (typed.length > 1 && (word.includes(typed) || typed.includes(core)));
}

/**
 * 首頁搜尋框的活動類型建議，純函式。回傳 [{ show, label, count }]：show 是店家活動頁 ?show= 的值。
 * 件數和按下那顆篩選鈕看到的一樣多：同一份 FILTERS 與 marksOf，只算今天列得出來的（收著沒列的品牌不算）。
 * 算進了限定付款方式的、未複核的，或官網清單還在確認中的品牌（首頁那一行不算這種品牌，所以數字會不同）時，件數後面寫出來。
 * 資料沒載到、功能關著、或那一種一項都沒有時不建議，不印 0。
 */
export function suggestFilters(text, data, ctx) {
  if (off() || !data || !data.ok) return [];
  const typed = String(text ?? '').replace(/\s+/g, '').replace(/[1１]/g, '一');
  const today = todayOf(data, ctx);
  if (!typed || !isDate(today)) return [];
  const hit = Object.keys(SUGGEST_WORDS).filter((show) => SUGGEST_WORDS[show].some((w) => wordHit(typed, w)));
  if (!hit.length) return [];
  const all = data.brands.map((b) => [b, brandWord(b, today, data.fresh)]).filter(([, word]) => ['ok', 'suspect', 'aging'].includes(word))
    .flatMap(([b, word]) => onPageOf(data, b.channel, today).map((p) => ({ p, suspect: word === 'suspect', ...marksOf(p, today) })));
  return hit.map((show) => [show, all.filter(FILTERS[show].keep)]).filter(([, list]) => list.length)
    .map(([show, list]) => ({ show, label: fill(T.finder.suggest[show], { days: SOON_DAYS }), count: fill(T.finder.suggestCount, { n: list.length }) + withText(list.map((x) => x.p), list.some((x) => x.suspect)) }));
}
/** 搜尋建議裡品牌名後面的字：今天有幾項在期間內，其中有限定付款方式的就寫「含限卡」（未複核的 tileText 已經寫了）。沒有、收著沒列、清單異常還沒確認、沒收錄、資料沒載到時是空字串。 */
export function suggestBrand(ch, data, ctx) {
  const brand = !off() && brandOf(data, ch);
  const today = brand && todayOf(data, ctx);
  if (!isDate(today) || !['ok', 'aging'].includes(brandWord(brand, today, data.fresh))) return '';
  const mine = onPageOf(data, ch, today).filter((p) => liveOn(p, today));
  return mine.length ? fill(T.finder.suggestBrand, { tile: tileText(mine) }) + withText(mine, false, false) : '';
}

/** 首頁：資料載到之後填日期那一行、品牌格的項數與按鈕上的項數。沒載到就維持靜態頁原本的字。 */
function fillHome(root, deps) {
  if (!root.querySelector('#p-today')) return;
  loadPromos(deps).then((data) => {
    const s = homeSummary(data, { today: typeof deps?.today === 'function' ? deps.today() : deps?.TODAY });
    const line = root.querySelector('#p-today');
    if (!s || !line) return;
    line.textContent = s.line;
    for (const el of root.querySelectorAll('[data-p-tile]')) { const t = s.tiles.get(el.dataset.pTile); if (t !== undefined) el.textContent = t; }
    const all = root.querySelector('[data-p-all]');
    if (all && s.total) all.textContent = fill(T.home.allCount, { n: s.total });
  }).catch((e) => console.error(e));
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
  fillHome(root, deps);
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
 * 載入 dist/data/promos.json（首頁、查詢結果與附近清單共用同一次下載）。回傳快取的 Promise，不會 reject：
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

// ----- 附近清單與首頁查詢結果用的純函式 -----
const nameOf = (ctx, ch, brand) => (typeof brand?.name === 'string' && brand.name) || (typeof ctx?.channelName === 'function' ? ctx.channelName(ch) : ctx?.channelName) || '';
const hrefOf = (ctx, path) => (typeof ctx?.href === 'function' ? ctx.href(path) : path);
const brandOf = (data, ch) => (data && data.ok && Array.isArray(data.brands) ? data.brands.find((b) => b && b.channel === ch) || null : null);
/** 品牌頁的店家活動那一段（單頁版的網址只有路由，不能再接錨點）。 */
const brandHref = (ctx, ch) => hrefOf(ctx, `channels/${ch}/`) + (ctx?.spa ? '' : '#promos');
const promosOf = (data, ch) => (Array.isArray(data.promos) ? data.promos.filter((p) => p && p.channelId === ch) : []);
const todayOf = (data, ctx) => liveToday(data.builtFor, ctx?.today);
/** 展開區與收合列列得出來的紀錄：還沒結束、已複核、內容查核沒有過久（和 nearbyCounts 的 n 同一個條件）。 */
const listable = (p, today, fresh) => p.confirmed === true && promoStatus(p, today) !== 'ended' && contentFreshness(p.source?.verifiedAt, today, fresh) === 'ok';

/** 展開區列的那幾張（收合列的標題也從這裡挑，展開才找得到同一筆）。 */
const nearbyPicks = (page, today, fresh) => sortPromos(page.filter((x) => listable(x, today, fresh)), today).slice(0, NEARBY_MAX);
/** 收著沒列的品牌在附近清單寫的原因（對照落後的也算：附近清單只列最近對照過的）。 */
const HELD = { stale: T.page.jumpPending, aging: T.page.jumpPending, review: T.page.jumpReview, suspect: T.page.jumpReview, paused: T.page.jumpPaused };

/**
 * 附近清單裡這個通路的活動算哪一種，純函式：'has'（收合列寫得出「活動 N 項」，含全部未複核的）、
 * 'held'（品牌的活動收著沒列，不能當成沒有活動）、''（沒有收錄、對照過而沒有活動、資料還沒到或功能關閉）。
 * 參數同 nearbyPromoLine。「只看有活動的」用它篩選。
 */
export function nearbyPromoKind(ch, data, ctx) {
  if (off() || typeof ch !== 'string' || !ID.test(ch)) return '';
  const brand = brandOf(data, ch);
  if (!brand) return '';
  const today = todayOf(data, ctx);
  const word = brandWord(brand, today, data.fresh);
  if (Object.hasOwn(HELD, word)) return 'held';
  return word === 'ok' && onPageOf(data, ch, today).length ? 'has' : '';
}

/** 「只看有活動的」的文字（nearby.js 不匯入店家活動的程式，經 deps.promoView() 拿）。said(0) 是取消勾選。 */
export const nearbyOnlyText = {
  label: (n) => fill(T.nearby.only, { n }),
  note: (n, held) => (n ? fill(T.nearby.onlyNote, { n }) : T.nearby.onlyNone) + (held ? fill(T.nearby.onlyHeld, { k: held }) : ''),
  failed: T.nearby.loadFailed,
  found: (n) => (n ? fill(T.nearby.found, { n }) : ''),
  pick: (n, brand) => fill(T.nearby.pickOnly, { n, brand }),
  said: (n) => (n ? fill(T.nearby.onlySaid, { n }) : T.nearby.allSaid),
};

/**
 * 附近清單收合列的那一段（<p class="n-promo" id="n-p-<通路>">…），純函式，回傳 HTML 字串。
 * ch：通路 id；data：loadPromos 解析出來的物件，還沒載入時是 null；
 * ctx：{ today, href, spa, channelName, idPrefix }；idPrefix 是這一段 id 的前綴（預設 n-p-；地圖下方的小卡用另一個，同一頁才不會有兩個相同的 id）。
 * 有活動：「活動 N 項｜一筆標題等」，下一行是今天在期間內的項數，其中限時段、限定付款方式、限會員的各有幾項。
 * 已複核的今天都沒有、但沒列出來的（未複核等）今天在期間內時，只說已複核的沒有，並寫出另外那幾項。
 * 全部未複核（或太久沒重新確認）：只寫件數與原因，不放標題。收著沒列的品牌寫原因，不寫件數。其他情況回傳空字串。
 * 不放條件，也不下「可用」這類結論。
 */
export function nearbyPromoLine(ch, data, ctx) {
  const kind = nearbyPromoKind(ch, data, ctx);
  if (!kind) return '';
  const N = T.nearby;
  const brand = brandOf(data, ch);
  const today = todayOf(data, ctx);
  const wrap = (...lines) => `<p class="n-promo" id="${esc(ctx?.idPrefix || 'n-p-')}${esc(ch)}">${lines.map((t) => `<span>${esc(t)}</span>`).join(' ')}</p>`;
  if (kind === 'held') return wrap(fill(N.held, { state: HELD[brandWord(brand, today, data.fresh)] }));
  const page = onPageOf(data, ch, today);
  const { n, m, timed, pay, member } = nearbyCounts(promosOf(data, ch), { state: brand.state, reconciledAt: brand.reconciledAt, channel: ch }, today, data.fresh);
  const unconfirmed = (list) => list.every((p) => p.confirmed !== true);
  if (!n) return wrap(fill(unconfirmed(page) ? N.lineUnconfirmed : N.lineOld, { n: page.length }));
  // 標題只從展開區看得到的那幾張裡挑：今天在期間內的優先，其中沒有限定付款方式的再優先；挑到限定的就標明
  const picks = nearbyPicks(page, today, data.fresh);
  const live = picks.filter((p) => liveOn(p, today));
  const from = live.length ? live : picks;
  const one = from.find((p) => !p.payLimit) || from[0];
  const title = one.payLimit ? fill(N.titlePay, { title: one.title }) : one.title;
  const what = [timed && fill(N.limitTimed, { k: timed }), pay && fill(N.limitPay, { k: pay }), member && fill(N.limitMember, { k: member })].filter(Boolean).join(T.date.join);
  // 品牌頁上還有、但沒有算進來的：照實寫出來，「看全部」的項數才對得起來
  const rest = page.filter((p) => !listable(p, today, data.fresh));
  const restLive = m ? 0 : rest.filter((p) => liveOn(p, today)).length;
  const day = m ? fill(what ? N.todayWith : N.today, { m, what }) : !restLive ? N.todayNone : unconfirmed(rest) ? N.todayNoneListed : N.todayNoneFresh;
  return wrap(fill(n > 1 ? N.lineMore : N.line, { n, title }), `${day}${rest.length ? fill(unconfirmed(rest) ? N.restUnconfirmed : N.restOld, { k: rest.length }) : ''}${restLive ? fill(N.restLive, { k: restLive }) : ''}。`);
}

/**
 * 附近清單展開區的店家活動段落（<div class="n-promos" id="n-pd-<通路>">…），純函式，回傳 HTML 字串。
 * 參數同 nearbyPromoLine。功能關閉、還沒載入、設定檔沒有這個品牌時回傳空字串
 * （功能關閉時，展開區的 HTML 必須和沒有這個功能時逐字相同）。
 */
export function nearbyPromoDetail(ch, data, ctx) {
  if (off() || !data || data.off || typeof ch !== 'string' || !ID.test(ch)) return '';
  const pageLink = `<a href="${esc(hrefOf(ctx, 'promos/'))}">${esc(T.nearby.pageLink)}</a>`;
  const wrap = (name, inner, lead = '') => `<div class="n-promos" id="n-pd-${esc(ch)}">${lead ? `<p class="n-lead">${esc(lead)}</p>` : ''}${name ? `<h5>${esc(fill(T.brand.heading, { brand: name }))}</h5>` : ''}${inner}</div>`;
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

  // 店家活動頁與通路頁上看得到的筆數（含還沒複核與加註的）：「看全部 n 項」連過去會看到的就是這麼多
  const onPage = onPageOf(data, ch, today);
  // 通路頁的那一段（單頁版的網址只有路由，不能再接錨點）
  const brandLink = `<a href="${esc(brandHref(ctx, ch))}">${esc(fill(T.nearby.all, { brand: name, n: onPage.length }))}</a>`;
  const all = `<p class="n-all">${brandLink}</p>`; // 自己一段：手機上要按得到（至少 44px 高）
  const cards = nearbyPicks(onPage, today, fresh)
    .map((x) => promoCard(x, { idPrefix: 'np-', heading: 'h6', brandName: name, today })).filter(Boolean);
  if (!cards.length) {
    // 件數只算點過去真的看得到的；保留與還沒整理的公告在店家活動頁上沒有東西可看，只說有這回事，連到官方活動入口
    if (onPage.length) return wrap(name, `<p>${esc(fill(onPage.every((x) => x.confirmed !== true) ? T.nearby.noneUnconfirmed : T.nearby.noneOld, { brand: name, n: onPage.length }))}</p>${all}`, T.nearby.lead);
    const unread = [brand.held, brand.backlog].some((v) => Number.isInteger(v) && v > 0);
    return unread ? p(esc(fill(T.nearby.noneUnread, { date, brand: name })), official) : p(esc(fill(T.nearby.none, { date, brand: name })));
  }
  return wrap(name, `<div class="p-cards">${cards.join('')}</div>${all}`, T.nearby.lead);
}

/**
 * 首頁查詢結果裡、信用卡排行上面的店家活動段落，純函式，回傳 HTML 字串（不含外框）。
 * 參數同 nearbyPromoLine；data 一定是載入成功的那一份（載入中與載入失敗的話由 app.js 印，那時這個檔可能還沒到）。
 * 使用者自己選了這家店，所以限定付款方式與未複核的也列，由卡片上的標示說清楚。設定檔沒有的通路回傳空字串。
 */
export function finderPromos(ch, data, ctx) {
  if (off() || !data || !data.ok || typeof ch !== 'string' || !ID.test(ch)) return '';
  const brand = brandOf(data, ch);
  const name = brand && nameOf(ctx, ch, brand);
  if (!name) return '';
  const url = safeUrl(brand.promoUrl);
  const official = url ? `<a href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(fill(T.brand.officialLink, { brand: name }))} ↗</a>` : '';
  const say = (t, cls = 'p-brand-note') => `<p class="${cls}">${esc(t)}${official}</p>`;
  const today = todayOf(data, ctx);
  const state = brandWord(brand, today, data.fresh);
  const date = isDate(brand.reconciledAt) ? plain(brand.reconciledAt) : '';
  if (state === 'off') return say(fill(T.brand.offLine, { brand: name }));
  const head = `<h3>${esc(T.finder.title)}</h3>`;
  if (state === 'paused') return head + say(fill(T.brand.paused, { brand: name }));
  if (state === 'review') return head + say(fill(T.brand.review, { brand: name }));
  if (state === 'stale') return head + say(date ? fill(T.brand.stale, { brand: name, date }) : fill(T.brand.staleNever, { brand: name }), 'p-stale');
  if (!['ok', 'suspect', 'aging'].includes(state)) return '';
  const page = sortBoard(onPageOf(data, ch, today), today);
  const note = state === 'suspect' ? `<p class="p-suspect">${esc(fill(T.nearby.suspect, { brand: name }))}</p>` : state === 'aging' ? `<p class="p-aging">${esc(fill(T.brand.aging, { date }))}</p>` : '';
  const all = `<p><a href="${esc(brandHref(ctx, ch))}">${esc(fill(T.finder.all, { brand: name }))}<span aria-hidden="true"> →</span></a></p>`;
  // 官網清單有異常、還沒確認：不在這裡列內容，連到品牌頁（那裡有完整說明）
  if (state === 'suspect') return head + note + all;
  if (!page.length) return head + note + say(fill(T.brand.empty, { day: promoDay(brand.reconciledAt, { short: true }) }));
  const { m } = liveCounts(page, today);
  const count = fill(T.finder.count, { n: page.length, m }) + (page.every((p) => p.confirmed !== true) ? T.finder.unconfirmed : '');
  const cards = page.slice(0, FINDER_MAX).map((p) => promoCard(p, { idPrefix: 'fp-', heading: 'h4', brandName: name, today })).join('');
  // 刷卡排行在活動下面、常常在畫面外：先給一顆跳過去的連結。活動能不能和刷卡回饋一起用，本站沒有核對，緊接在卡片後面講
  const jump = `<div class="p-jump"><a href="#r-cards">${esc(T.brand.jumpCards)}<span aria-hidden="true"> ↓</span></a></div>`;
  return `${head}<p class="p-brand-note">${esc(count)}</p>${jump}${note}<div class="p-cards">${cards}</div><p class="muted small">${esc(T.brand.channelNote)}</p>${all}`;
}
