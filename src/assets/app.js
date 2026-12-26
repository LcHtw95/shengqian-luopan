// 省錢羅盤｜瀏覽器端互動（查詢器、到期標示、我的卡、帳戶試算；附近店點與「我的羅盤」是另外動態載入的模組）
import { buildIndex, rank, validity, todayTaipei, daysBetween, fmtDate, fmtMoney, searchChannels, windowItems, allExpired, goneAt, pendingStats, accountView, compareAccounts, applyClosed } from './engine.js';
import { esc, resultsList, interestCell, answerLine, rateCell, isPick, bestFree, pickNote, scopeNote, pendingText, untilText, TOP_LIVE, MAX_AMOUNT, pendingBrief, pendingListText, nextChip, ownGoneNote, payNoteLine, PAY_ONLY_NONE, applyText } from './render.js';

// 這個模組（連同它匯入的 engine.js、render.js）載入成功的記號。theme.js 在 DOMContentLoaded 時看不到這個記號，
// 就把 <html> 的 js 類別拿掉，版面退回「沒有 JavaScript」的樣子（選單展開、只靠指令運作的元件不顯示）。
document.documentElement.dataset.app = '1';

const body = document.body;
const BASE = body.dataset.base || './';
const EXPLICIT = body.dataset.explicit === '1';
let TODAY = todayTaipei(); // 頁面開著跨過午夜時會更新（見 rollDay）
const SPA = body.dataset.spa === '1';
const TYPING_DELAY = 250; // 金額逐字輸入時，停手這麼久才重算
// 單頁模式（只能用 #name 的代管環境）：路徑 channels/pxmart/ ↔ #channels--pxmart
const routeName = (p) => (p === '' ? 'home' : p.split('/').filter(Boolean).join('--'));
const href = (p) => (SPA ? '#' + routeName(p) : BASE + p + (EXPLICIT && (p === '' || p.endsWith('/')) ? 'index.html' : ''));
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕或停用時略過 */ } },
};
const validAmount = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= MAX_AMOUNT;

// ----- 事件 -----
// 查詢器與附近清單只負責「發生了什麼」，在 document 上發 luopan:* 事件；要不要記、怎麼記是 game-ui.js 的事。
//   luopan:query   { ch, cat, auto }                       選定通路並畫出排行（auto：通路頁進頁面時自動算的那一次）
//   luopan:compare { ch, cat }                             換金額或篩選條件後重畫排行（「附近」頁由 nearby.js 替展開的那一列發）
//   luopan:cond    { ch, cat, owner, hasCap }              展開一張結果卡的條件
//   luopan:owned   { size }                                「我有這張」的勾選有變動
//   luopan:place   { ch, cat }                             在附近清單展開一個通路（nearby.js 發；不帶座標）
// 事件不帶金額以外的個人資料：沒有座標、沒有「是否已達上限」。
const emit = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));
// game-ui.js 是動態匯入的，它準備好之前發生的事件先暫存（最多 20 筆），由 deps.drain() 取走並停止暫存
const QUEUED = ['luopan:query', 'luopan:compare', 'luopan:cond', 'luopan:owned', 'luopan:place'];
let queue = [];
const enqueue = (e) => { if (queue && queue.length < 20) queue.push({ type: e.type, detail: e.detail }); };
for (const t of QUEUED) document.addEventListener(t, enqueue);
/** 取走暫存的事件（[{ type, detail }]，依發生順序）並停止暫存；之後再呼叫回傳空陣列。 */
const drain = () => {
  const out = queue || [];
  queue = null;
  for (const t of QUEUED) document.removeEventListener(t, enqueue);
  return out;
};

// ----- 深色模式與選單 -----
// 切換鈕有兩顆：寬版面在頁首，手機在「更多」裡（同一時間只看得到一顆）
for (const btn of $$('.theme-toggle, .nav-theme')) btn.addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('luopan.theme', root.dataset.theme); } catch { /* 略過 */ }
  // 瀏覽器介面的顏色跟著手動選的主題：直接讀樣式表裡頁首的底色，不另外寫一份色碼
  const color = getComputedStyle(root).getPropertyValue('--surface').trim();
  if (color) for (const m of $$('meta[name="theme-color"]')) { m.removeAttribute('media'); m.setAttribute('content', color); }
});
const header = $('.site-header');
const navBtn = $('.nav-toggle');
const nav = $('#site-nav');
const navOpen = () => navBtn?.getAttribute('aria-expanded') === 'true';
const setNav = (open) => { navBtn?.setAttribute('aria-expanded', String(open)); nav?.classList.toggle('open', open); };
navBtn?.addEventListener('click', () => setNav(!navOpen()));
// 展開的「更多」會蓋住內容：點了連結、點頁首以外的地方、按 Esc 或焦點離開頁首就收起來
nav?.addEventListener('click', (e) => { if (e.target.closest('a')) setNav(false); });
header?.addEventListener('keydown', (e) => { if (e.key === 'Escape' && navOpen()) { setNav(false); navBtn.focus(); } });
document.addEventListener('pointerdown', (e) => { if (navOpen() && !header.contains(e.target)) setNav(false); });
header?.addEventListener('focusout', (e) => { if (navOpen() && e.relatedTarget && !header.contains(e.relatedTarget)) setNav(false); });

// ----- 依今天日期重新標示有效狀態（靜態頁建置後仍能正確顯示過期） -----
function refreshValidity(rootEl = document) {
  for (const el of $$('[data-validity]', rootEl)) {
    const rec = { validFrom: el.dataset.from || null, validUntil: el.dataset.until || null };
    const v = validity(rec, TODAY);
    el.className = 'badge ' + v;
    if (v === 'expired') el.textContent = '已過期';
    else if (v === 'upcoming') el.textContent = `${fmtDate(rec.validFrom)} 起生效`;
    else if (v === 'ending') { const d = daysBetween(TODAY, rec.validUntil); el.textContent = d <= 0 ? '今天到期' : `剩 ${d} 天`; }
    else el.textContent = '有效';
    const host = el.closest('[data-reward], .result');
    if (host) host.classList.toggle('is-expired', v === 'expired');
  }
  // 申辦期限：過了截止日，改寫成「現在申辦不適用」
  for (const el of $$('[data-apply-until]', rootEl)) {
    const until = el.dataset.applyUntil;
    el.textContent = applyText(until, TODAY);
    el.classList.toggle('warn', applyClosed({ applyUntil: until }, TODAY));
  }
  // 帳戶與支付工具有期限的權益、說明文字
  for (const el of $$('[data-text-until]', rootEl)) {
    el.textContent = untilText(el.dataset.textUntil, TODAY);
    el.classList.toggle('ended', el.dataset.textUntil < TODAY);
  }
}
/** 隨日期改變的片段（信用卡列表頁與卡片頁）：建置時每一段日期各輸出一份，這裡依今天的日期只顯示對應的那一份（見 build.mjs 的 byDay）。 */
function refreshDays(rootEl = document) {
  for (const el of $$('[data-day-from], [data-day-until]', rootEl)) {
    const { dayFrom, dayUntil } = el.dataset;
    el.hidden = !!((dayFrom && TODAY < dayFrom) || (dayUntil && TODAY > dayUntil));
  }
}
/**
 * 站台還沒重建、頁面上的資料已經過了期限時：清單、筆數與標題跟著今天的日期改，不把已過期的資料當成現行的。
 * 區塊標 data-live-group：hide＝過期的列收起來；upcoming＝只留尚未生效的；count＝不收，只重算筆數（卡片頁的現行回饋、支付頁）。
 * upcoming 區塊另外標 data-live-move="清單 id" 時（卡片頁）：已經生效的列不是收起來，而是移到那個現行清單裡，
 * 「現行回饋」的筆數才會把它們算進去；標 data-live-hide-empty 的區塊在一列都不剩時整段收起來。
 * live＝只留現行的（還沒生效的先收著，生效當天出現）。標 data-live-window 的區塊由 refreshWindow 處理。
 * 要在 refreshValidity 之後執行（依它標好的狀態判斷）。
 */
function refreshGroups(rootEl = document) {
  const stateOf = (row) => ($('[data-validity]', row)?.className || '').replace('badge', '').trim();
  for (const g of $$('[data-live-move]', rootEl)) {
    const dest = document.getElementById(g.dataset.liveMove);
    const rows = dest ? $$('[data-live-row]', g).filter((row) => stateOf(row) !== 'upcoming') : [];
    if (!rows.length) continue;
    for (const row of rows) { row.removeAttribute('data-live-row'); dest.append(row); }
    for (const n of $$('[data-live-moved]', dest.closest('[data-live-group]') || rootEl)) n.hidden = false;
  }
  // 卡片頁的現行回饋：還有效的排前面，已過期的留在後面對照（沒有新一期可以移入時也一樣）；同一段裡照回饋率高到低，同率的照資料裡的順序（data-order），和建置時的順序一樣
  // 支付頁（data-live-order）也把已過期的排到後面，但不看回饋率：照資料裡的順序，和重建的版本一樣
  const rank = (row, byRate) => [stateOf(row) === 'expired' ? 1 : 0, byRate ? -(parseFloat($('.rate-sm', row)?.textContent) || 0) : 0, Number(row.dataset.order) || 0];
  for (const [list, byRate] of [...$$('#live-rewards', rootEl).map((l) => [l, true]), ...$$('[data-live-order]', rootEl).map((l) => [l, false])]) {
    const rows = [...list.children].map((row) => ({ row, k: rank(row, byRate) })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2]);
    for (const { row } of rows) list.append(row);
  }
  for (const g of $$('[data-live-group]', rootEl)) {
    const mode = g.dataset.liveGroup;
    if (g.dataset.liveWindow) { refreshWindow(g); continue; }
    let shown = 0, items = 0, gone = 0;
    for (const row of $$(mode === 'count' ? '[data-reward]' : '[data-live-row]', g)) {
      const state = stateOf(row);
      const keep = mode === 'upcoming' ? state === 'upcoming' : mode === 'live' ? state === 'active' || state === 'ending' : state !== 'expired';
      if (mode !== 'count') row.hidden = !keep;
      if (keep) { shown++; items += Number(row.dataset.n) || 1; } else gone++;
    }
    for (const blk of $$('[data-live-block]', g)) blk.hidden = !$$('[data-live-row]', blk).some((r) => !r.hidden);
    for (const n of $$('[data-live-count]', g)) n.textContent = shown;
    for (const n of $$('[data-live-items]', g)) n.textContent = items;
    // count 區塊的「目前沒有」只在一列都沒有時顯示；有列但全數到期時由 data-live-gone 說明
    for (const n of $$('[data-live-empty]', g)) n.hidden = shown > 0 || (mode === 'count' && gone > 0);
    for (const n of $$('[data-live-total]', g)) n.hidden = gone > 0; // 建置當時算的總數已經不準，收起來
    for (const n of $$('[data-live-gone]', g)) n.hidden = !(gone > 0 && shown === 0);
    // 部分到期的說明；有新一期移入時由 data-live-moved 說明，不重複
    for (const n of $$('[data-live-some]', g)) n.hidden = !(gone > 0 && shown > 0) || $$('[data-live-moved]', g).some((m) => !m.hidden);
    if ('liveHideEmpty' in g.dataset) g.hidden = shown === 0;
  }
}
/**
 * 「N 天內到期」的區塊（data-live-window="N"）：建置時多輸出 data-live-buffer 天的項目並先隱藏，這裡依今天的日期決定列哪幾組。
 * 每組的 data-until 是到期日，data-items 是每一筆的「生效日|有沒有下一期」；data-live-max 是最多列幾組（首頁）。
 */
function refreshWindow(g) {
  const days = Number(g.dataset.liveWindow);
  const max = Number(g.dataset.liveMax) || Infinity;
  const set = (root, sel, v) => { for (const n of $$(sel, root)) n.textContent = v; };
  let shown = 0, items = 0;
  for (const row of $$('[data-live-row]', g)) {
    const list = windowItems(row.dataset.until, row.dataset.items, days, TODAY);
    $$('[data-live-item]', row).forEach((li, i) => { li.hidden = !list[i]?.on; });
    const on = list.filter((x) => x.on);
    row.hidden = !on.length || shown >= max;
    if (row.hidden) continue;
    shown++;
    items += on.length;
    set(row, '[data-live-n]', on.length);
    for (const n of $$('[data-live-next]', row)) n.innerHTML = nextChip(on.filter((x) => x.next).length, on.length);
  }
  for (const blk of $$('[data-live-block]', g)) {
    const n = $$('[data-live-row]', blk).filter((r) => !r.hidden).length;
    blk.hidden = !n;
    set(blk, '[data-live-block-n]', n);
  }
  set(g, '[data-live-count]', shown);
  set(g, '[data-live-items]', items);
  const old = !!built && daysBetween(built, TODAY) > (Number(g.dataset.liveBuffer) || 0);
  // 超出緩衝天數：有些該列的項目根本不在這一頁裡，所以不寫確定的筆數，不管還剩幾筆都說明清單不完整
  for (const n of $$('[data-live-sure]', g)) n.hidden = old;
  for (const n of $$('[data-live-unsure]', g)) n.hidden = !old;
  for (const n of $$('[data-live-empty]', g)) { n.hidden = shown > 0 && !old; if (old && n.dataset.over) n.textContent = n.dataset.over; }
  for (const n of $$('[data-live-total]', g)) n.hidden = !!built && TODAY !== built; // 建置當時算的總數，換日之後就不準
}
const built = body.dataset.built;
const STALE_DAYS = Number(body.dataset.staleDays) || 2;
function staleNotice() {
  const age = built ? daysBetween(built, TODAY) : 0;
  if (!(age > STALE_DAYS)) return;
  const had = $('#stale-note'); // 頁面開著換日：只更新天數
  const n = had || document.createElement('p');
  n.className = 'stale';
  n.id = 'stale-note';
  n.setAttribute('role', 'status');
  n.textContent = `這一頁產生於 ${fmtDate(built)}（${age} 天前），之後沒有重新產生。在那之後到期的優惠已依今天的日期標示或收起，但新的優惠與條件變更不會出現在這裡，請務必點官方來源確認。`;
  if (!had) $('main')?.prepend(n);
}
/** 依今天日期重新標示靜態內容。進頁面時與頁面開著換日時（rollDay）都會執行，所以每一步都要能重複執行。 */
function refreshToday() {
  refreshDays();
  refreshValidity();
  refreshGroups();
  staleNotice();
}
// 目前這一頁在換日時還要重算的東西（查詢器、帳戶試算、到期清單的提醒）；換頁時清空
let dayTasks = [];

/** 到期清單頁的換期提醒：頁面不是今天建的才要重算（當天建置的，HTML 裡就是對的）。資料載不到時維持建置時的內容。 */
function startDeadlines() {
  const note = $('#dl-pending');
  if (!note) return;
  const sync = () => {
    if (TODAY === built) return;
    loadData().then((data) => {
      const p = pendingStats(data.cards, buildIndex(data.channels), TODAY);
      note.textContent = pendingListText(p.full, data.cards.length, p.partial);
      note.hidden = !note.textContent;
    }).catch((e) => console.error(e));
  };
  dayTasks.push(sync);
  sync();
}

// ----- 清單篩選 -----
function initFilters() {
  const status = $('#filter-status');
  for (const input of $$('#chan-filter, #card-filter')) {
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      const q = raw.toLowerCase();
      let shown = 0;
      for (const g of $$('[data-filter-group]')) {
        let any = false;
        for (const it of $$('[data-filter-item]', g)) {
          const show = !q || it.dataset.filterItem.includes(q);
          it.hidden = !show;
          if (show) { any = true; shown++; }
        }
        g.hidden = !any;
      }
      if (status) {
        status.classList.toggle('none', !shown);
        status.textContent = !q ? '' : shown ? `符合「${raw}」的有 ${shown} 項。` : `找不到符合「${raw}」的項目，請換個關鍵字，或清空篩選看全部。`;
      }
    });
  }
}

// ----- 我有的卡 -----
// localStorage 的內容可能被改壞或是舊格式：型別不對就當作沒有，不讓整頁停擺
const ownedRaw = store.get('luopan.owned', []);
const owned = new Set(Array.isArray(ownedRaw) ? ownedRaw.filter((x) => typeof x === 'string') : []);
/** 把 owned 寫回 localStorage 並通知其他模組（「我的羅盤」取消勾選時也用這個；兩邊共用同一個 Set）。 */
const saveOwned = () => { store.set('luopan.owned', [...owned]); emit('luopan:owned', { size: owned.size }); };
function initOwned() {
  for (const cb of $$('[data-own]')) {
    cb.checked = owned.has(cb.dataset.own);
    cb.addEventListener('change', () => {
      if (cb.checked) owned.add(cb.dataset.own); else owned.delete(cb.dataset.own);
      saveOwned();
    });
  }
}

// 展開結果卡的條件（通路頁、首頁、附近清單的排行都算）：在 document 上委派，重畫排行後不用重新綁。
// 只聽「展開」；官方來源連結的點擊不聽、不記。
document.addEventListener('click', (e) => {
  const sum = e.target.closest?.('details.cond > summary');
  if (!sum || sum.parentElement.open) return; // 點的當下是開著的：這次是收合
  const li = sum.closest('.result');
  const host = sum.closest('[data-ch]');
  emit('luopan:cond', { ch: host?.dataset.ch || '', cat: host?.dataset.cat || '', owner: li?.dataset.owner || '', hasCap: !!li && 'cap' in li.dataset });
});

// ----- 資料載入（查詢器與帳戶試算共用） -----
let dataPromise;
const loadData = () => (dataPromise ||= fetch(BASE + 'data/site-data.json')
  .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
  .catch((e) => { dataPromise = undefined; throw e; })); // 失敗不留快取，下次呼叫才會重試

// ----- 查詢器 -----
/**
 * 首頁的精簡查詢器：手機上「或從清單選」與篩選條件收在「更多選項」裡（顯示與否由 style.css 依表單的 more-open 決定）。
 * 下拉選單有值時自動展開，使用者才不會看到結果卻找不到通路選單。沒有 #f-more（通路頁）回傳 null。
 */
function initMore(finder) {
  const btn = $('#f-more', finder);
  if (!btn) return null;
  const sel = $('#f-channel', finder);
  const boxes = $$('#f-owned, #f-new, #f-nocond', finder);
  const sync = () => {
    const open = finder.classList.contains('more-open');
    const n = boxes.filter((b) => b.checked).length;
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? '收起選項' : n ? `更多選項（已套用 ${n} 項）` : '更多選項';
  };
  const openIfChosen = () => { if (sel?.value) finder.classList.add('more-open'); sync(); };
  btn.addEventListener('click', () => { finder.classList.toggle('more-open'); sync(); });
  // 任何欄位的 change（包含代管環境重新載入後由程式派發的）都重新判斷一次
  finder.addEventListener('change', openIfChosen);
  openIfChosen();
  return { sync, openIfChosen };
}

function startFinder() {
  const finder = $('#finder');
  if (!finder) return;
  const more = initMore(finder);
  initFinder(finder, more).catch((e) => {
    console.error(e);
    let msg;
    if (finder.dataset.channel) {
      const list = $('#r-card-list');
      const hasStatic = !!(list && $('.result', list));
      // 靜態頁印了幾張就說幾張（比 TOP_LIVE 多）；全部都印得下的通路沒有 #r-rest，就不說「只列」
      const partly = $('#r-rest') ? `，只列前 ${$$('.result', list).length} 名` : '';
      msg = hasStatic
        ? `互動試算載入失敗。下方是以 ${fmtMoney(Number($('#f-amount')?.defaultValue) || 1000)} 估算的預設排行${partly}；請重新整理頁面。`
        : '資料載入失敗，無法計算排行。請重新整理頁面。';
      const note = $('#r-note');
      if (note) note.textContent = msg;
      $('#r-rest')?.remove(); // 「完整排行需要 JavaScript」的說明在這個情況下會誤導，上面那句已經講清楚
      if (list && !hasStatic) list.innerHTML = '<p class="empty">資料載入失敗，請重新整理頁面。</p>';
    } else {
      msg = '資料載入失敗，請重新整理頁面，或改從「通路」頁進入。';
      const box = $('#results');
      if (box) box.innerHTML = `<p class="empty">${msg}</p>`;
    }
    // 互動已經失效：欄位停用，免得改了數字卻沒有反應
    for (const el of $$('input, select', finder)) el.disabled = true;
    const status = $('#r-status');
    if (status) status.textContent = msg;
  });
}

/**
 * 頁面開著換日、排行整段重畫之前呼叫：記下鍵盤焦點在 box 裡的位置，回傳重畫後放回去的函式。
 * 這次重畫不是使用者按出來的，焦點不能掉回頁首。先找同一張卡（或支付工具）的同一個連結、同一個摺疊標題；
 * 原本停在展開內容裡的連結不見了，就放到那一筆的摺疊標題；那一筆不在了（或被收進「顯示其餘」）就放到排行標題。
 */
function keepFocus(box) {
  const el = document.activeElement;
  const inAnswer = !!el?.closest('#r-answer'); // 通路頁最上方那一行答案也會重畫
  if (!box || !el || !(inAnswer || box.contains(el))) return () => {};
  const owner = el.closest('.result')?.dataset.owner;
  const link = el.getAttribute('href');
  const inMore = !owner && !!el.closest('details.more');
  const promoId = el.closest('.p-card') && el.id; // 查詢結果裡的活動卡片：收合鈕與連結各有自己的 id
  return () => {
    if (el.isConnected) return; // 通路頁只換掉排行的部分，焦點在別的段落時沒有動到
    const li = owner && $$('.result', box).find((x) => x.dataset.owner === owner);
    const root = inAnswer ? $('#r-answer') : li || (owner ? null : box);
    const same = link && root ? $$('a[href]', root).find((a) => a.getAttribute('href') === link) : null;
    for (const t of [same, li && $('details.cond > summary', li), inMore && $('details.more > summary', box), promoId && document.getElementById(promoId), $('#r-cards', box)]) {
      if (!t) continue;
      t.focus({ preventScroll: true });
      if (document.activeElement === t) return; // 收在沒展開的區塊裡的元素放不了焦點，換下一個
    }
  };
}

async function initFinder(finder, more) {
  const data = await loadData();
  const index = buildIndex(data.channels);
  const q = $('#f-q'), sel = $('#f-channel'), amt = $('#f-amount'), own = $('#f-owned'), neu = $('#f-new'), noc = $('#f-nocond');
  const sug = $('#f-suggest'), none = $('#f-none'), amtErr = $('#f-amount-err'), status = $('#r-status');
  const onChannelPage = !!finder.dataset.channel;
  const channelName = (id) => index.get(id)?.name || '';
  // 首頁：設定檔裡有的品牌，查詢結果先列店家活動；其餘通路維持原本的樣子，不等也不印
  const promoCh = new Set((finder.dataset.promoCh || '').split(' ').filter(Boolean));
  let promoData = null; // 載入成功的店家活動資料
  let current = finder.dataset.channel || '';
  // 沒有「整個類別都適用」的回饋的類別（保費、電信費等）：清單不列「整個類別」，搜尋到時換成它底下的通路
  const hiddenCats = new Set([...(data.emptyCats || []), ...(data.noPage || [])]);
  // 這個通路今天查不查得到回饋（含限新戶的）。相關程度相同時，查得到的排前面：
  // 搜尋「繳稅」按 Enter 才不會落在沒有資料的通路，而同類別的另一個通路其實有資料。
  const dataMemo = new Map();
  const hasRewards = (c) => {
    if (!dataMemo.has(c.id)) {
      const o = { today: TODAY, amount: 1000, includeNew: true };
      dataMemo.set(c.id, rank(data.cards, c, o).length + rank(data.payments, c, o).length > 0);
    }
    return dataMemo.get(c.id);
  };
  const search = (text) => {
    const out = [];
    for (const c of searchChannels(index, text, hasRewards)) {
      const kids = hiddenCats.has(c.id) ? data.channels.channels.filter((k) => k.category === c.id).map((k) => index.get(k.id)).filter(Boolean) : null;
      for (const x of kids ? [...kids.filter(hasRewards), ...kids.filter((k) => !hasRewards(k))] : [c]) if (!out.includes(x)) out.push(x);
    }
    return out;
  };
  // 通路頁的清單在 HTML 裡只有目前這一個選項，其餘在這裡補上（首頁的清單是建置時就寫好的）
  if (onChannelPage && sel.options.length <= 1) {
    sel.textContent = '';
    for (const cat of data.channels.categories) {
      const og = document.createElement('optgroup');
      og.label = cat.name;
      if (!hiddenCats.has(cat.id) || cat.id === current) og.append(new Option(`${cat.name}（整個類別）`, cat.id));
      for (const c of data.channels.channels) if (c.category === cat.id) og.append(new Option(c.name, c.id));
      sel.append(og);
    }
    sel.value = current;
  }
  // 換期提醒：依今天的日期算（站台還沒重建時也算得出來，和重建版同一套算法）
  const pendNote = $('#pending-note');
  let pend = { full: 0, partial: 0 };
  const syncPend = () => {
    pend = pendingStats(data.cards, index, TODAY, index.get(current));
    if (!pendNote) return;
    pendNote.textContent = pendingText(pend.full, data.cards.length, pend.partial);
    pendNote.hidden = !pendNote.textContent;
  };
  syncPend();
  const savedRaw = store.get('luopan.finder', {});
  const saved = savedRaw && typeof savedRaw === 'object' && !Array.isArray(savedRaw) ? savedRaw : {};
  if (validAmount(saved.amount)) amt.value = Math.round(saved.amount);
  own.checked = saved.owned === true && owned.size > 0;
  neu.checked = saved.includeNew === true;
  noc.checked = saved.noCondition === true;
  more?.openIfChosen(); // 勾選狀態是剛還原的：更新「更多選項（已套用 n 項）」

  // 給螢幕閱讀器的簡短播報；整份排行不放進 live region
  // 換日重算時文字要換成當天的，但不是使用者的操作，不可以唸出來：先關掉 aria-live 再換字（sayQuiet）。
  // 之後不自動打開——有些螢幕閱讀器在播報區重新啟用時會把裡面的字唸一次——等下一次真的要播報時，先清空、打開，下一拍才填字
  let sayTimer = 0;
  let saidResult = false; // 目前這段文字是不是排行的比較結果（也可能是搜尋建議的筆數或金額錯誤，那些和日期無關）
  const say = (text, isResult = false) => {
    if (!status) return;
    saidResult = isResult;
    clearTimeout(sayTimer);
    if (!status.hasAttribute('aria-live')) { status.textContent = text; return; }
    status.textContent = '';
    status.removeAttribute('aria-live');
    sayTimer = setTimeout(() => { status.textContent = text; }, 60);
  };
  const sayQuiet = (text) => {
    if (!status) return;
    clearTimeout(sayTimer);
    if (status.textContent === text) return;
    status.setAttribute('aria-live', 'off');
    status.textContent = text;
  };

  // 最後一次合理的金額：金額欄填了不合理的值時，換通路或改篩選條件仍用它重畫，結果區才會對得上所選的通路
  let lastAmount = Number(amt.defaultValue) || 1000;
  let moreOpen = false; // 使用者有沒有展開「顯示其餘 N 張」
  let drawn = ''; // 上一次畫的是哪一個通路
  /**
   * 通路頁的靜態排行印了 12 張。資料晚到、使用者已經捲到第 6 張以後時，接手畫的排行要直接展開：
   * 收起來的話，正在看的那一張會消失，畫面變成很後面的段落。
   */
  const readingRest = (box) => {
    const li = $$('#r-card-list .result', box);
    const bar = header ? header.getBoundingClientRect().bottom : 0;
    if (li.findIndex((x) => x.contains(document.activeElement)) >= TOP_LIVE) return true; // 用鍵盤走到第 6 張以後也一樣
    return li.length > TOP_LIVE && li[TOP_LIVE].getBoundingClientRect().top <= bar && li.at(-1).getBoundingClientRect().bottom > bar;
  };
  /** 通路頁的第一次重畫：記住正在看的那一張（焦點所在的，沒有就是畫面裡最上面、標題看得到的），畫完捲回同樣的高度（第 5 張後面多了「顯示其餘」那一列，內容會往下移）。 */
  const keepReading = (box) => {
    const bar = header ? header.getBoundingClientRect().bottom : 0;
    const find = (f) => $$('#r-card-list .result', box).find(f);
    const li = find((x) => x.contains(document.activeElement)) || find((x) => { const t = x.getBoundingClientRect().top; return t >= bar && t < innerHeight; }) || find((x) => x.getBoundingClientRect().bottom > bar);
    const top = li?.getBoundingClientRect().top;
    if (!li) return null;
    return () => {
      const now = find((x) => x.dataset.owner === li.dataset.owner);
      const d = now ? now.getBoundingClientRect().top - top : 0;
      if (Math.abs(d) > 1) scrollBy({ top: d, behavior: 'instant' });
    };
  };
  /** 讀金額欄：不合理的值不拿別的數字頂替，而是標示錯誤並回傳 null。 */
  const readAmount = () => {
    const raw = amt.value.trim() === '' ? NaN : Number(amt.value);
    const ok = Number.isFinite(raw) && raw >= 1 && raw <= MAX_AMOUNT;
    if (ok) amt.removeAttribute('aria-invalid'); else amt.setAttribute('aria-invalid', 'true');
    if (amtErr) amtErr.hidden = ok;
    if (ok) lastAmount = Math.round(raw);
    return ok ? lastAmount : null;
  };

  /**
   * 重畫排行。reason：為什麼重畫——'select'（選定通路）、'auto'（通路頁進頁面的第一次計算）、'amount'（金額欄）、'filter'（篩選條件）、'day'（頁面開著換日）。
   * 金額不合理時：金額欄自己觸發的維持原本的排行、只標示錯誤；換通路或改篩選條件觸發的，
   * 用最後一次合理的金額重畫（錯誤訊息照常顯示，說明列會寫出實際用來估算的金額），不合理的值不寫進 localStorage。
   * 畫完之後發事件：select 與 auto 發 luopan:query，amount 與 filter 發 luopan:compare（事件不帶金額）；day 不是使用者的操作，不發事件也不寫設定，
   * 也不播報；但 #r-status 裡原本有比較結果時，文字換成當天的（用螢幕閱讀器回頭讀得到），焦點在排行裡的放回原處。
   */
  const render = ({ announce = true, reason = 'filter' } = {}) => {
    const fromAmount = reason === 'amount';
    const typed = readAmount();
    const bad = typed == null;
    if (bad && fromAmount) { if (announce && amtErr) say(amtErr.textContent); return; }
    const amount = lastAmount;
    const target = index.get(current);
    // 金額與篩選條件記下來（還沒選通路也記：同意記錄的人到「附近」頁會沿用同一組設定）。金額欄的值不合理而且沒有通路可重畫時不寫
    if (reason !== 'day' && (!bad || target)) {
      store.set('luopan.finder', { amount, owned: own.checked, includeNew: neu.checked, noCondition: noc.checked });
    }
    if (!target) { if (bad && announce && amtErr) say(amtErr.textContent); return; }
    syncPend(); // 首頁換了通路：只收指定付款方式的通路，張數和其他通路不同
    const cat = target.isCategory ? target.id : target.category;
    const opts = { today: TODAY, amount, includeNew: neu.checked, noCondition: noc.checked, owned: own.checked ? owned : null };
    const cardList = rank(data.cards, target, opts);
    const payList = rank(data.payments, target, { ...opts, owned: null });
    // 只看自己的卡時，其中優惠全數到期的：有排行時寫在說明列，沒有排行時由空清單說明（附卡片連結）
    const ownedOnly = own.checked && owned.size > 0;
    const ownGone = ownedOnly ? goneAt(data.cards.filter((c) => owned.has(c.id) && allExpired(c, TODAY)), target) : [];
    const cctx = { today: TODAY, amount, ownerHref: (id) => href(`cards/${id}/`), kind: 'card', target, channelName, free: bestFree(cardList), ownGone, ownedOnly };
    // 支付工具連到支付頁的該段落（單頁版的網址只有路由，不能再接錨點）
    const pctx = { today: TODAY, amount, ownerHref: (id) => href('payments/') + (SPA ? '' : `#${id}`), kind: 'payment', target, channelName, free: bestFree(payList) };
    const ownNote = own.checked ? (owned.size ? `你勾選了只看自己的 ${owned.size} 張卡。${cardList.length ? ownGoneNote(ownGone) : ''}` : '你還沒有勾選任何卡，請到「信用卡」頁勾選「我有這張」。') : '';
    const note = scopeNote({ amount, total: data.cards.length, matched: cardList.length, own: ownNote });
    // 重畫前記下使用者展開了哪些項目，重畫後還原
    const box = $('#results');
    // 「顯示其餘」：勾選條件後可能少到不必收，那時沒有東西可看，沿用上一次的狀態；張數又變多時才不會自己收起來。
    // 換了一家店就回到先列 5 張：展開是對上一家店做的
    const moreEl = $('details.more', box);
    const reading = reason === 'auto' && readingRest(box);
    if (drawn && drawn !== target.id) moreOpen = false;
    else if (moreEl) moreOpen = moreEl.open;
    else if (reason === 'auto') moreOpen = reading;
    drawn = target.id;
    const putBack = reading ? keepReading(box) : null;
    const opened = new Set($$('.result', box).filter((li) => $('details.cond', li)?.open).map((li) => li.dataset.owner));
    const putFocus = reason === 'day' || reason === 'auto' ? keepFocus(box) : null;
    const cardsHtml = resultsList(cardList.slice(0, TOP_LIVE), cctx) + (cardList.length > TOP_LIVE
      ? `<details class="more"${moreOpen ? ' open' : ''}><summary>顯示其餘 ${cardList.length - TOP_LIVE} 張</summary>${resultsList(cardList.slice(TOP_LIVE), cctx, TOP_LIVE)}</details>` : '');
    if (onChannelPage) {
      $('#r-note').textContent = note;
      $('#r-card-list').innerHTML = cardsHtml;
      const sec = $('#r-pay'), pl = $('#r-pay-list');
      if (sec && pl) { sec.hidden = !payList.length; pl.innerHTML = payList.length ? resultsList(payList, pctx) : ''; }
      const ans = $('#r-answer');
      if (ans) { const html = answerLine(cardList, cctx); ans.hidden = !html; ans.innerHTML = html; }
    } else {
      box.dataset.ch = target.id;
      box.dataset.cat = cat;
      // 首頁已經有排行可看：手機上先收著的換期提醒（style.css 的 .hero.has-nearby:not(.has-results) #pending-note）這時要顯示
      box.closest('.hero')?.classList.add('has-results');
      // 手機會捲到排行、看不到頁首那一則提醒，所以標題下面放一行短版；頁首那一則這時不再給螢幕閱讀器唸，免得同一件事聽兩次
      const brief = pendingBrief(pend.full, pend.partial);
      if (brief) pendNote?.setAttribute('aria-hidden', 'true'); else pendNote?.removeAttribute('aria-hidden');
      const promo = promoCh.has(target.id);
      const promoOpen = promo ? new Set($$('#f-promos .p-card', box).filter((c) => $('details.p-more', c)?.open).map((c) => c.id)) : null;
      box.innerHTML = `${promo ? `<h2 id="f-shop" tabindex="-1">${esc(target.name)}</h2><div id="f-promos" data-ch="${esc(target.id)}">${promoHtml(target.id)}</div><h2 id="r-cards" tabindex="-1">刷哪張卡</h2>` : `<h2 id="r-cards" tabindex="-1">${esc(target.name)}：信用卡回饋排行</h2>`}${brief ? `<p class="n-pending small" id="r-pending">${esc(brief)}</p>` : ''}${payNoteLine(target)}<p class="muted">${esc(note)}</p>${cardsHtml}` +
        (payList.length ? `<h2>支付工具本身的回饋</h2>${resultsList(payList, pctx)}` : '') +
        `<p><a class="btn" href="${esc(href(`channels/${target.id}/`))}">看${esc(target.name)}的完整頁面（含會員疊加攻略）→</a></p>`;
      if (promo) {
        for (const c of $$('#f-promos .p-card', box)) if (promoOpen.has(c.id)) $('details.p-more', c).open = true;
        fillPromos(target.id);
      }
    }
    for (const li of $$('.result', box)) if (opened.has(li.dataset.owner)) $('details.cond', li).open = true;
    refreshValidity(box);
    putFocus?.();
    putBack?.();
    if (announce || (reason === 'day' && saidResult)) {
      const best = cardList[0];
      const text = (bad && amtErr ? `${amtErr.textContent}目前仍以 ${fmtMoney(amount)} 估算。` : '') + `${target.name}：消費 ${fmtMoney(amount)}，比較 ${cardList.length} 張卡，` + (isPick(best)
        ? `估算最高 ${best.owner.issuer} ${best.owner.name}${pickNote(best.reward) ? `（${pickNote(best.reward)}）` : ''}，約回饋 ${fmtMoney(best.est.value)}。`
        : cardList.length ? '沒有可列為首選的資料。' : ownGone.length ? `沒有查到現行回饋資料，你的卡中有 ${ownGone.length} 張優惠已全數到期、新一期權益查核中。` : ownedOnly && target.payOnly ? PAY_ONLY_NONE : '沒有查到現行回饋資料。');
      if (announce) say(text, true); else sayQuiet(text);
    }
    if (reason === 'day') return;
    if (reason === 'select' || reason === 'auto') emit('luopan:query', { ch: target.id, cat, auto: reason === 'auto' });
    else emit('luopan:compare', { ch: target.id, cat });
  };

  // ----- 首頁查詢結果的店家活動段落（排行上面的 #f-promos） -----
  const promoHtml = (ch) => {
    const v = promoData && deps.promoView();
    return v ? v.finderPromos(ch, promoData, { today: deps.today(), href, spa: SPA, channelName }) : '<p class="f-promos-wait muted">活動資料載入中…</p>';
  };
  /**
   * 資料晚到時只換這一塊：排行、焦點與使用者展開的項目都不動。ch 是發出請求時的通路，
   * 等待期間換了通路（或單頁版換了頁）就不寫，免得把別家店的活動放進來。
   */
  const fillPromos = (ch) => {
    if (promoData) return;
    deps.loadPromos().then((d) => {
      if (d?.ok) promoData = d;
      const el = $('#f-promos');
      if (!el || !finder.isConnected || current !== ch || el.dataset.ch !== ch) return;
      const next = el.nextElementSibling;
      const above = !!next && el.getBoundingClientRect().bottom < (header ? header.getBoundingClientRect().bottom : 0);
      const was = next?.getBoundingClientRect().top;
      el.innerHTML = d?.ok ? promoHtml(ch) : `<p class="muted">活動資料沒有載到，<a href="${esc(href('promos/'))}">看店家活動頁</a>。</p>`;
      // 使用者已經捲到排行：瀏覽器自己沒有對齊的話，把畫面移回原本的位置
      if (above) requestAnimationFrame(() => { const d2 = next.getBoundingClientRect().top - was; if (Math.abs(d2) > 1) scrollBy({ top: d2, behavior: 'instant' }); });
    }).catch((e) => console.error(e));
  };
  // 搜尋建議要用的活動資料：點進搜尋框就去拿（首頁本來就會載入，共用同一份）；沒載到的，下次點進來再試一次
  let asking = false; // 正在等：載到之前離開再點回來，不重複排隊（不然同一份清單會補兩次）
  const wantPromos = () => {
    if (promoData || asking) return;
    asking = true;
    deps.loadPromos().then((d) => { if (d?.ok) { promoData = d; lateSuggest(); } }).catch((e) => console.error(e)).finally(() => { asking = false; });
  };
  if (promoCh.size) {
    q.addEventListener('focus', wantPromos);
    if (document.activeElement === q) wantPromos(); // 這段程式準備好之前就點進來了
  }

  /**
   * 首頁：由搜尋框選定時一律把焦點移到結果標題（手機會收起鍵盤）；
   * 結果標題不在「黏頂頁首下緣」到「視窗高度一半」之間時才捲過去。
   */
  const reveal = (moveFocus) => {
    const box = $('#results');
    const head = $('h2', box);
    if (moveFocus) head?.focus({ preventScroll: true });
    const top = (head || box).getBoundingClientRect().top;
    const bar = header ? header.getBoundingClientRect().bottom : 0;
    if (top >= bar && top < innerHeight / 2) return;
    box.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
  };
  const go = (id, viaSearch = false) => {
    if (!id || !index.has(id) || (data.noPage || []).includes(id)) return;
    if (onChannelPage && id !== current) { location.href = href(`channels/${id}/`); return; }
    current = id; sel.value = id;
    more?.openIfChosen(); // 由搜尋框選定時下拉選單是程式設的值，不會有 change
    render({ reason: 'select' });
    if (onChannelPage) return;
    if (amt.getAttribute('aria-invalid') === 'true') {
      // 金額欄有錯：排行已用最後一次合理的金額畫好，但不捲到結果區，讓錯誤訊息留在畫面上；
      // 由搜尋框送出的，焦點移到金額欄方便直接改（從清單選的不搬動焦點）
      if (viaSearch) amt.focus({ preventScroll: true });
      (amtErr || amt).scrollIntoView({ block: 'nearest' });
    } else reveal(viaSearch);
  };

  sel.addEventListener('change', () => go(sel.value));
  let typing;
  amt.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => { typing = 0; render({ reason: 'amount' }); }, TYPING_DELAY); });
  amt.addEventListener('change', () => { if (typing) { clearTimeout(typing); typing = 0; render({ reason: 'amount' }); } });
  for (const el of [own, neu, noc]) el.addEventListener('change', () => render({ reason: 'filter' }));

  // 搜尋建議：combobox（輸入框）＋ listbox（建議清單），焦點留在輸入框，用 aria-activedescendant 指出目前選項
  let active = -1;
  const options = () => $$('[role="option"]', sug);
  const setActive = (i) => {
    active = i;
    options().forEach((li, k) => {
      li.classList.toggle('active', k === i);
      li.setAttribute('aria-selected', String(k === i));
      if (k === i) li.scrollIntoView({ block: 'nearest' });
    });
    if (i >= 0) q.setAttribute('aria-activedescendant', `sg-${i}`); else q.removeAttribute('aria-activedescendant');
  };
  const hide = () => {
    sug.hidden = true; sug.innerHTML = ''; none.hidden = true; active = -1;
    q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant');
  };
  // 活動類型的建議（買一送一、今天、快結束）與品牌今天的項數：只有首頁有，活動資料載到之後才有。
  // 活動類型一律排在通路後面：資料晚到時接在最後，已經列出來的不會移動
  const promoCtx = () => ({ today: deps.today(), channelName });
  const activityOf = (text) => (promoCh.size && promoData && deps.promoView()?.suggestFilters(text, promoData, promoCtx())) || [];
  const brandNote = (id) => (promoCh.has(id) && promoData && deps.promoView()?.suggestBrand(id, promoData, promoCtx())) || '';
  // 有項數時取代類別名稱，不並列：窄螢幕上一列還是一行，資料晚到補上時高度不變
  const smallHtml = (c) => { const t = brandNote(c.id); return t ? `<small class="sg-promo">${esc(t)}</small>` : `<small>${c.isCategory ? '類別' : esc(channelName(c.category))}</small>`; };
  const activityLi = (list, from) => list.map((a, i) => `<li role="option" id="sg-${from + i}" aria-selected="false" data-show="${esc(a.show)}"><span>${esc(a.label)}</span> <small>${esc(a.count)}</small></li>`).join('');
  const saySuggest = (n) => say(`有 ${n} 個建議，用上下鍵選擇，或直接按 Enter 選第一個。`);
  const show = () => {
    const s = q.value.trim();
    if (!s) return hide();
    const found = search(s).slice(0, 8);
    const acts = activityOf(s);
    const n = found.length + acts.length;
    sug.innerHTML = found.map((c, i) => `<li role="option" id="sg-${i}" aria-selected="false" data-id="${esc(c.id)}"><span>${esc(c.name)}</span> ${smallHtml(c)}</li>`).join('') + activityLi(acts, found.length);
    sug.hidden = !n; none.hidden = !!n; active = -1;
    q.setAttribute('aria-expanded', String(!!n)); q.removeAttribute('aria-activedescendant');
    if (n) saySuggest(n); else say(none.textContent);
  };
  /**
   * 活動資料在使用者打字途中才載到：補上品牌的項數，活動類型接在清單最後。
   * 已經列出來的選項、目前選到的那一個、焦點與打到一半的字都不動；清單是使用者自己收起來的就不再打開。
   */
  const lateSuggest = () => {
    if (document.activeElement !== q || !q.value.trim() || (sug.hidden && none.hidden)) return;
    const acts = activityOf(q.value);
    if (sug.hidden) { if (acts.length) show(); return; }
    for (const li of options().filter((x) => x.dataset.id)) $('small', li).outerHTML = smallHtml(index.get(li.dataset.id));
    if (!acts.length) return;
    sug.insertAdjacentHTML('beforeend', activityLi(acts, options().length));
    saySuggest(options().length);
  };
  const pick = (id) => { q.value = ''; hide(); go(id, true); };
  /** 選了活動類型：到店家活動頁，並套用那一種篩選（單頁版的網址帶不了參數，先交代給 promos.js）。 */
  const pickActivity = (kind) => {
    q.value = ''; hide();
    if (SPA) deps.promoView()?.askFilter(kind);
    location.href = href('promos/') + (SPA ? '' : `?show=${kind}`);
  };
  const choose = (li) => (li.dataset.show ? pickActivity(li.dataset.show) : pick(li.dataset.id));
  /** 沒有從清單挑就送出：第一個通路，沒有符合的通路才用活動類型（和清單的順序相同）。 */
  const submitTyped = () => {
    if (!q.value.trim()) return;
    const c = search(q.value)[0], a = c ? null : activityOf(q.value)[0];
    if (c) pick(c.id); else if (a) pickActivity(a.show);
  };
  finder.addEventListener('submit', (e) => { e.preventDefault(); submitTyped(); });
  q.addEventListener('input', show);
  q.addEventListener('keydown', (e) => {
    // 輸入法還在組字（注音選字按 Enter、上下鍵挑字）：那一下是給輸入法的，不送出也不移動選項。Safari 確認選字的那一下只看得出 keyCode 229
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (sug.hidden) show();
      const n = options().length;
      if (!n) return;
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      setActive(active < 0 ? (down ? 0 : n - 1) : (active + (down ? 1 : -1) + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const li = options()[active] || options()[0];
      if (li) choose(li); else submitTyped();
    } else if (e.key === 'Escape' && !(sug.hidden && none.hidden)) {
      e.preventDefault(); hide();
    }
  });
  sug.addEventListener('mousedown', (e) => {
    const li = e.target.closest('[role="option"]');
    if (li) { e.preventDefault(); choose(li); }
  });
  q.addEventListener('blur', () => setTimeout(hide, 120));

  if (onChannelPage) render({ announce: false, reason: 'auto' }); // 進頁面時的第一次計算不播報
  dayTasks.push(() => { if (!finder.isConnected) return; dataMemo.clear(); syncPend(); render({ announce: false, reason: 'day' }); });
}

// ----- 收錄數量 -----
/** 「幾筆回饋規則」（首頁或關於頁）：扣掉到期的。建置當天的數字本來就對，日期往後了才需要載資料重算。 */
function startStats() {
  const el = $('#stat-rules');
  if (!el) return;
  const run = () => {
    if (TODAY <= built) return;
    loadData().then((data) => { el.textContent = data.cards.reduce((n, c) => n + c.rewards.filter((r) => validity(r, TODAY) !== 'expired').length, 0); }).catch((e) => console.error(e));
  };
  run();
  dayTasks.push(run);
}

// ----- 數位帳戶試算 -----
function startCalc() {
  const calc = $('#acct-calc');
  if (!calc) return;
  const bal = $('#a-balance'), neu = $('#a-new'), table = $('#acct-table'), tbody = $('tbody', table), note = $('#acct-note');
  calc.addEventListener('submit', (e) => e.preventDefault());
  // 一次展開或收合全部級距
  const toggle = $('#tiers-toggle');
  const wraps = () => $$('details.tiers-wrap', table);
  const syncToggle = () => { if (toggle) toggle.textContent = (wraps().every((d) => d.open) ? '收合' : '展開') + '全部級距與條件'; };
  toggle?.addEventListener('click', () => { const open = !wraps().every((d) => d.open); for (const d of wraps()) d.open = open; syncToggle(); });
  table.addEventListener('toggle', syncToggle, true);
  loadData().then((data) => {
    const byId = new Map(data.accounts.map((a) => [a.id, a]));
    // 利息與利率都相同時照資料裡的順序排（和建置時一樣），不沿用畫面上前一次的先後
    const seq = new Map(data.accounts.map((a, i) => [a.id, i]));
    const run = () => {
      const balance = Math.min(Math.max(0, Math.round(Number(bal.value) || 0)), 1e12);
      const includeNew = neu.checked;
      const rows = $$('tr[data-account]', tbody).map((tr) => {
        const a = byId.get(tr.dataset.account);
        const v = a ? accountView(a, balance, TODAY, { includeNew }) : { interest: 0, effective: 0, tier: null };
        $('[data-cell="rate"]', tr).innerHTML = rateCell(v.tier, v.ended, v);
        $('[data-cell="interest"]', tr).innerHTML = interestCell(v);
        return { tr, v, i: seq.get(tr.dataset.account) ?? 1e9 };
      });
      rows.sort((x, y) => compareAccounts(x.v, y.v) || x.i - y.i).forEach((r) => tbody.appendChild(r.tr));
      // role=status：內容沒變就不重寫，進頁面的第一次計算才不會被播報
      const text = `依存入 ${fmtMoney(balance)} 放一年估算稅前利息，假設各級距的條件都有達成。${includeNew ? '' : '已排除新戶限定利率。'}`;
      if (note.textContent !== text) note.textContent = text;
    };
    let typing;
    bal.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => { typing = 0; run(); }, TYPING_DELAY); });
    bal.addEventListener('change', () => { if (typing) { clearTimeout(typing); typing = 0; run(); } });
    neu.addEventListener('change', run);
    run();
    dayTasks.push(run);
  }).catch((e) => {
    console.error(e);
    note.textContent = `試算功能載入失敗。表格是存入 ${fmtMoney(Number(bal.defaultValue) || 100000)} 的預設估算，請重新整理頁面。`;
    bal.disabled = true; neu.disabled = true;
  });
}

// ----- 動態載入的模組：附近店點（nearby.js）與「我的羅盤」（game-ui.js） -----
// 兩個模組拿到的是同一份 deps。動態匯入一定寫成字面字串，建置時才補得上版本（build.mjs）。
const deps = { loadData, store, href, BASE, TODAY, SPA, owned, saveOwned, calm, emit, drain };
// 店家活動（promos.js 與它匯入的三個檔）只在這次建置有輸出時才下載：總開關關著時不多載任何程式。
// 載入失敗不影響查詢器與其他功能；頁面上「程式沒有執行」的說明留著，按了沒反應的篩選鈕收起來。
let promosMod = null;
let promosFailed = false;
const promosReady = body.dataset.promos === '1'
  ? import('./promos.js').then((m) => { promosMod = m; startPromos(); return m; }, (e) => { console.error(e); promosFailed = true; startPromos(); return null; })
  : null;
function startPromos() {
  if (promosFailed) {
    document.documentElement.classList.add('p-failed'); // 平常先藏著的「這份清單產生於…」這時才顯示（樣式在 style.css）
    for (const el of $$('#p-filter')) el.hidden = true;
    return;
  }
  try { promosMod?.initPromos(document, deps); } catch (e) { console.error(e); }
}
// 程式遲遲沒載到（網路卡住、沒有成功也沒有失敗）：先把說明顯示出來，之後載到了會自己收起來
if (promosReady) setTimeout(() => { if (!promosMod) document.documentElement.classList.add('p-failed'); }, 8000);
// 店家活動的資料（首頁、查詢結果與附近清單共用一次下載）；<body> 沒有 data-promos 時不會發請求
deps.loadPromos = () => (promosReady ? promosReady.then((m) => (m ? m.loadPromos(deps) : { ok: false })) : Promise.resolve({ ok: false, off: true }));
// 附近清單那兩段的 HTML 由 promos.js 的純函式產生；還沒載到或功能關閉時是 null
deps.promoView = () => promosMod;
// 店家活動的「今天」：分頁開著沒重新整理、跨過午夜時要跟著換日，不然昨天就結束的活動還寫著「今天在期間內」。
// 日期只會往後，不會倒退；和 TODAY 一起由 rollDay 更新
let promoDay = TODAY;
deps.today = () => promoDay;

let nearbyMod = null;
/** 「附近」頁的互動區（帶 data-geo-ver 的 #nearby；首頁的同名入口沒有這個屬性）在畫面上就載入附近模組；沒有而模組載入過（單頁版換到別頁），就讓它收拾。 */
function startNearby() {
  const el = $('#nearby[data-geo-ver]');
  if (!el) { nearbyMod?.destroy(); return; }
  import('./nearby.js').then((m) => { nearbyMod = m; return m.init(el, deps); }).catch((e) => {
    console.error(e);
    if (!el.isConnected) return;
    // 不留按了沒反應的元件；有靜態的通路清單就把它顯示出來
    for (const x of $$('.n-main, #n-privacy, #n-privacy-more, .n-body', el)) x.hidden = true;
    const list = $('#nearby-nojs');
    list?.classList.remove('no-js-only');
    const msg = $('#n-msg', el);
    if (msg) {
      msg.innerHTML = `<h3>附近店點功能載入失敗</h3><p>請重新整理頁面。首頁的查詢器不受影響${list ? '；下面是本站收錄的實體通路清單' : ''}。</p>`;
      msg.hidden = false;
    }
  });
}

let gameUi = null;
let gameFailed = false;
/** 遊戲化模組載入失敗：入口與任務條收起來，「我的羅盤」頁改成說明。查詢器與其他功能不受影響。 */
function gameFail() {
  for (const el of $$('#me-link, #g-strip')) el.hidden = true;
  const app = $('#me-app');
  if (app) app.innerHTML = '<p class="empty">這一頁載入失敗，請重新整理。你勾選的卡與設定都還在瀏覽器裡，沒有遺失。</p>';
}
// then 裡自己呼叫一次 page()：檔尾的 initPage() 是同步執行的，那時匯入還沒完成
import('./game-ui.js').then((m) => { m.init(deps); gameUi = m; m.page(); }).catch((e) => {
  console.error(e);
  gameUi = null;
  gameFailed = true;
  gameFail();
});

function initPage() {
  dayTasks = [];
  refreshToday();
  initFilters();
  initOwned();
  startFinder();
  startCalc();
  startDeadlines();
  startStats();
  startNearby();
  if (gameFailed) gameFail(); else gameUi?.page(); // 單頁版換頁後重畫任務條與「我的羅盤」
  startPromos(); // 店家活動：前面的模組出錯不影響它，它出錯也不影響別人；程式還沒載到時，由載入完成的那一次補跑
}

// ----- 頁面開著換了日期就重新判斷一次：有效標示、清單、排行、換期提醒、附近清單、「我的羅盤」的到期筆數與店家活動 -----
// 手機分頁常常一放好幾天，換期日前後最容易看到昨天的排行。不重新載入頁面，使用者填的欄位、定位與展開的項目才留得住
function rollDay() {
  if (document.visibilityState === 'hidden') return;
  const now = todayTaipei();
  if (!(now > TODAY)) return;
  TODAY = promoDay = deps.TODAY = now;
  for (const task of [refreshToday, ...dayTasks, () => nearbyMod?.dayChanged(), () => gameUi?.dayChanged()]) { try { task(); } catch (e) { console.error(e); } }
  if (body.dataset.promos === '1') {
    startPromos();
    try { nearbyMod?.promoDayChanged?.(); } catch (e) { console.error(e); }
  }
}
// 回到這個分頁、從上一頁下一頁的快取回來、視窗重新取得焦點時檢查；一直開在前景的分頁每分鐘看一次
document.addEventListener('visibilitychange', rollDay);
addEventListener('pageshow', rollDay);
addEventListener('focus', rollDay);
setInterval(rollDay, 60000);

// ----- 列印：收合的條件、級距與其餘排行也要印出來 -----
let printOpened = [];
addEventListener('beforeprint', () => { printOpened = $$('details:not([open])'); for (const d of printOpened) d.open = true; });
addEventListener('afterprint', () => { for (const d of printOpened) d.open = false; printOpened = []; });

// ----- 單頁模式的路由 -----
const SECTIONS = ['home', 'channels', 'cards', 'accounts', 'payments', 'guides', 'invest', 'deadlines', 'about', 'me'];
if (body.dataset.promos === '1') SECTIONS.push('promos'); // 店家活動頁與附近頁只在這次建置有輸出時才是路由
if (body.dataset.geo === '1') SECTIONS.push('nearby');
const isRoute = (name) => { const parts = name.split('--'); return SECTIONS.includes(parts[0]) && parts.length <= 2; };
const pageCache = new Map();
function loadSection(section) {
  if (!pageCache.has(section)) {
    pageCache.set(section, fetch(BASE + 'data/pages/' + section + '.json')
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((list) => new Map(list.map((p) => [p.path, p])))
      .catch((e) => { pageCache.delete(section); throw e; }));
  }
  return pageCache.get(section);
}
let shown = 'home'; // 目前畫面上的路由；index.html 本身就是首頁。載入失敗時是空字串
/** 網址的 hash 對應的路由。沒有 hash、或不是路由的 hash（舊書籤的頁內錨點、不認得的名稱）都視為首頁，和重新整理時看到的一致。 */
const routeOf = () => { const raw = location.hash.slice(1); return raw && isRoute(raw) ? raw : 'home'; };
/** 依網址的 hash 換頁。 */
async function route(focus) {
  const name = routeOf();
  if (name === shown) return; // 例如以 #main 進站：首頁已經在畫面上
  const parts = name.split('--');
  const path = name === 'home' ? '' : parts.join('/') + '/';
  const main = $('main');
  let page = null, failed = false;
  try { page = (await loadSection(parts[0])).get(path); } catch (e) { console.error(e); failed = true; }
  if (routeOf() !== name) return; // 等待期間又換了頁，交給後面那次處理
  shown = name;
  if (page) {
    main.innerHTML = page.main;
    document.title = page.title;
  } else {
    const title = failed ? '頁面載入失敗' : '找不到這個頁面';
    // 「再試一次」連到同一個路由：hash 不會變，由下面的點擊處理直接重試
    main.innerHTML = `<h1>${title}</h1><p>${failed ? `請檢查網路連線後<a href="#${esc(name)}">再試一次</a>。` : '內容可能已經更新。'}</p><p><a href="#home">回首頁</a></p>`;
    document.title = `${title}｜省錢羅盤`;
    if (failed) shown = ''; // 再點同一個連結（或「再試一次」）時重試
  }
  for (const a of $$('#site-nav a')) {
    if (a.getAttribute('href') === '#' + parts[0]) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  // 目前這一頁收在「更多」裡時，按鈕也標示目前位置；首頁除外（剛進站的人會以為「更多」已經被選取）
  if ($('#nav-more [aria-current]:not([href="#home"])')) navBtn?.setAttribute('aria-current', 'true'); else navBtn?.removeAttribute('aria-current');
  setNav(false);
  initPage();
  if (focus) { window.scrollTo(0, 0); main.setAttribute('tabindex', '-1'); main.focus({ preventScroll: true }); }
  else if (document.getElementById(name)) window.scrollTo({ top: 0, behavior: 'instant' }); // 頁面裡有和路由同名的 id（「附近」頁的 #nearby）：直接打開網址時也從頁首開始
}

/**
 * 網址帶頁內錨點（例如 channels/<通路>/#promos）時，讓那一段的標題一直停在黏頂頁首下面。
 * 瀏覽器只在開頭捲一次，平滑捲動的終點也在那時就定好；排行載入資料後重畫、上方的高度變了，標題就會停在頁首後面。
 * 這裡在高度改變、畫面還沒畫出來之前重新對齊：還在捲的改捲到新的位置，已經停好的直接補上差額，看起來不會再跳一次。
 * 使用者一有操作（滾輪、觸控、按鍵、點按），或停好之後位置被別的方式捲走（輔助工具、捲軸），就不再動。
 */
function keepAnchor() {
  if (typeof ResizeObserver === 'undefined') return;
  let el = null, arrived = false, height = 0;
  const root = document.documentElement;
  const px = (v) => parseFloat(v) || 0;
  /** 還差多少才對齊；頁尾附近的錨點捲不到頂，以捲得到的最遠處為準。 */
  const gap = () => {
    const y = scrollY + el.getBoundingClientRect().top - px(getComputedStyle(root).scrollPaddingTop) - px(getComputedStyle(el).scrollMarginTop);
    return Math.min(Math.max(y, 0), root.scrollHeight - root.clientHeight) - scrollY;
  };
  const sizes = new ResizeObserver(() => {
    if (!el) return;
    height = root.scrollHeight;
    if (!el.getClientRects().length || Math.abs(gap()) < 2) return; // 這一段目前沒有顯示，或已經對齊
    el.scrollIntoView({ block: 'start', behavior: arrived || calm() ? 'instant' : 'smooth' });
  });
  const stop = () => { el = null; sizes.disconnect(); };
  const start = () => {
    stop();
    let id = location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch { /* 不是合法的編碼：照原字找 */ }
    el = id ? document.getElementById(id) : null;
    arrived = !!el && el.getClientRects().length > 0 && Math.abs(gap()) < 2;
    height = root.scrollHeight;
    if (el) sizes.observe(body);
  };
  addEventListener('scroll', () => {
    if (!el || !el.getClientRects().length) return;
    if (Math.abs(gap()) < 2) arrived = true;
    else if (arrived && root.scrollHeight === height) stop(); // 高度沒變卻離開了：是使用者捲走的
  }, { passive: true });
  for (const t of ['wheel', 'touchstart', 'pointerdown', 'keydown']) addEventListener(t, stop, { passive: true, capture: true });
  // 重新整理，或按上一頁、下一頁時（包括同一頁的兩個錨點之間），瀏覽器會放回使用者離開時的位置，不要搶：只有點連結換錨點才對齊
  let clicked = '';
  document.addEventListener('click', (e) => { clicked = e.target.closest?.('a[href*="#"]')?.href || ''; });
  addEventListener('hashchange', () => { if (clicked === location.href) start(); else stop(); clicked = ''; });
  const nav = performance.getEntriesByType?.('navigation')[0];
  if (!nav || nav.type === 'navigate') start();
}

if (SPA) {
  // 頁內連結（跳到主要內容、看排行）不能改 hash：hash 是路由，改掉後重新整理會掉回首頁
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const id = a.getAttribute('href').slice(1);
    if (!id) return;
    if (isRoute(id)) {
      // 上一次載入失敗後再點同一個路由：hash 沒變就不會有 hashchange，這裡直接重試
      if (shown === '' && id === routeOf()) { e.preventDefault(); route(true); }
      return;
    }
    e.preventDefault();
    const t = document.getElementById(id);
    if (!t) return;
    if (!t.hasAttribute('tabindex')) t.setAttribute('tabindex', '-1');
    t.focus({ preventScroll: true });
    t.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
  });
  addEventListener('hashchange', () => route(true));
  const start = location.hash.slice(1);
  if (start && start !== 'home' && isRoute(start)) route(false); else initPage();
} else {
  keepAnchor();
  initPage();
}
