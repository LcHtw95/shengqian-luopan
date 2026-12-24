// 省錢羅盤｜「我的羅盤」的畫面：主選單入口、通知與第一次詢問、首頁任務條、me/ 頁。
// 這個檔只由 app.js 動態載入；規則與計分在 game.js（純函式），這裡只管「要不要記、存在哪、畫面怎麼講」。
//
// deps（app.js 傳入）：{ loadData, store, href, BASE, TODAY, SPA, owned, saveOwned, calm, emit, drain }
//   drain()：取走 app.js 在這個模組載入前暫存的事件（[{ type, detail }]），並讓 app.js 停止暫存。只呼叫一次。
// 會聽的事件（document 上）：luopan:query、luopan:compare、luopan:cond、luopan:owned、luopan:place。
//   不聽 luopan:prefs（有金額）；沒有「點了官方來源」的事件，外部連結的點擊不記。
//
// 先問再記（硬規則）：
// - 使用者按「好，開始記錄」（或在設定裡親手勾選）之前，localStorage 不會有 luopan.game；進度只放在這個模組的變數裡，離開頁面就沒了。
// - 光是打開「我的羅盤」頁不寫入任何東西。頁面載入時自動觸發的事件，在同意之前連記憶體都不記。
// - 按「不用」或「關閉並清除紀錄」：只存 { v:1, on:false, notice:1 }。「暫停」：on 改成 false，進度留著。
// - 按過「清除這個瀏覽器裡本站的所有資料」之後，這次瀏覽不再記錄、不再詢問；為了讓一般版換頁之後也算數，
//   在 sessionStorage 留一個 luopan.muted（關掉分頁就消失），「看看存了什麼」會照實列出來。
// 來自 localStorage 與事件的字串都當成不可信：畫面一律用 textContent 與 createElement 組，不用 innerHTML。
// 文案不得出現催促字眼，清單見 scripts/check-dist.mjs 的 URGENCY_WORDS。

import { VERSION, LEVELS, ROSE, QUESTS, BADGES, defaults, sanitize, levelOf, award, describe } from './game.js';
import { todayTaipei, fmtDate, fmtMoney, validity } from './engine.js';

const KEY = 'luopan.game';
const MUTE_KEY = 'luopan.muted'; // sessionStorage：這次瀏覽不記錄、不詢問
const PREFIX = 'luopan.';
const OPT_OUT = { v: VERSION, on: false, notice: 1 };
const EVENTS = ['query', 'compare', 'cond', 'owned', 'place'];
const ASK_DELAY = 1500; // 讓查詢器的播報先講完
const ASK_STAY = 20000;
const NOTE_DELAY = 1500;
const NOTE_STAY = 8000;
const NOTE_GAP = 10000; // 兩則通知之間至少隔這麼久
const NOTE_MAX = 40; // 一則通知最多幾個字
const TICK = 250;

const T = {
  ask: '要不要讓省錢羅盤在這個瀏覽器裡記下你的查詢進度？會記下次數、查過哪些通路類別，以及當天查過的通路與看過條件的卡（只用來避免重複計算；隔天以後再開啟本站時才會清掉）；不記金額，也不記位置。用來顯示等級與徽章，沒有獎品，不能兌換任何東西。紀錄不會上傳，可以隨時關閉或清除。你按「好」之前，這些都不會存。',
  stripAsk: '第一次來？五步學會「消費前先查」。要記進度的話，會在這個瀏覽器裡記下查詢次數、查過的通路類別，以及當天查過的通路與看過條件的卡（隔天以後再開啟本站時清掉）；不記金額與位置，不會上傳，沒有獎品。',
  yes: '好，開始記錄',
  no: '不用',
  later: '先收起，這次不回答',
  askLabel: '要不要記錄查詢進度',
  saidYes: '已開始記錄。可以隨時在「我的羅盤」關閉或清除。',
  saidNo: '好，不會記錄。之後想用，可以到「我的羅盤」打開。',
  paused: '已關閉，不再記錄。先前的進度還留在這個瀏覽器，可以到「我的羅盤」清除或重新打開。',
  close: '關閉通知',
  memNote: '這次瀏覽的進度會在你按「好，開始記錄」之後保留；不按就不會存下來。',
  // 「沒有價值、不能兌換、不會抽獎」那一句已經固定寫在頁殼的 #me-rule（等級區塊正上方、沒有 JavaScript 也看得到），這裡只補每日上限的規則
  rule: '經驗值不能兌換任何東西。每種行為每天計入的次數有上限，超過之後照常可以查，只是不再增加經驗值。',
  questNote: '任務只需要在本站查詢與閱讀。結果卡裡的「官方來源」是各機構自己的網站，可能有申辦廣告；本站沒有推薦連結，不因你點擊而獲益，點不點都不影響進度。',
  roseNote: '方位只看你查過哪些類別，和消費無關。不需要為了點亮方位去消費。',
  offKept: '目前不再記錄。先前的進度還留在這個瀏覽器，可以按下方「清除等級與徽章紀錄」刪掉。我的卡與查詢設定不受影響。',
  offCleared: '目前不再記錄，先前的進度已從這個瀏覽器清除。我的卡與查詢設定不受影響。',
  offNever: '目前沒有記錄，這個瀏覽器裡也沒有儲存任何等級與徽章紀錄。想顯示等級、任務與徽章，可以在下方「設定」勾選開關；勾選之後才會開始儲存。',
  mutedNote: '這次瀏覽不會記錄，也不會再問你。想現在就開始記錄，可以在下方「設定」勾選開關。',
  readonly: '這個瀏覽器裡的進度紀錄是比較新的格式，這個版本的程式讀不懂，所以這次瀏覽不會記錄，也不會改動它。重新整理頁面通常就會拿到新版的程式。',
  cardsEmpty: '還沒有告訴羅盤你有哪些卡。有卡可以到「信用卡」頁勾選「我有這張」，查詢時就能只比較自己的卡；沒有卡或不想設定也完全可以。',
  toCards: '到信用卡頁勾選',
  noCard: '我目前沒有信用卡，或先不設定',
  noCardSaved: '已記下：先不設定。之後隨時可以到「信用卡」頁勾選。',
  noCardMem: '這次瀏覽先記著：先不設定。你按「好，開始記錄」之後才會存下來；之後隨時可以到「信用卡」頁勾選。',
  noCardOff: '好，先不設定。目前沒有在記錄進度，所以這個選擇不會存下來；之後隨時可以到「信用卡」頁勾選。',
  toggle: '記錄並顯示等級、任務與徽章',
  pause: '保留進度，只是暫停',
  wipe: '關閉並清除紀錄',
  cancel: '取消',
  stored: '看看這個瀏覽器存了什麼',
  storedNone: '等級與徽章：目前沒有儲存任何紀錄。',
  raw: '原始內容',
  clearGame: '清除等級與徽章紀錄',
  clearGameDone: '已清除等級與徽章紀錄。',
  clearGameNone: '目前沒有儲存任何等級與徽章紀錄，沒有東西需要清除。',
  clearAll: '清除這個瀏覽器裡本站的所有資料',
  clearAllAsk: '確定清除？這會一併清掉我的卡、查詢設定、地圖設定與深淺色設定。',
  clearAllAskKeep: '確定清除？這會一併清掉我的卡、查詢設定、地圖設定與深淺色設定；會保留「不記錄」這個選擇。',
  clearAllDone: '已清除這個瀏覽器裡本站的所有資料。這次瀏覽不會再記錄；之後再查詢時，會先問你要不要記錄。',
  clearAllDoneKeep: '已清除。只保留了「不記錄」這個選擇。',
  confirm: '確定清除',
};

const root = document.documentElement;
const byId = (id) => document.getElementById(id);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const today = () => todayTaipei();

/** 組 DOM：字串一律變成文字節點；on 開頭的屬性是事件。不接受 HTML 字串。 */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false && kid !== '') el.append(kid);
  return el;
}

// ----- 狀態 -----
let deps = null;
let ready = false;
let mem = null; // 目前的狀態（同意之前只在這裡）
let consented = false; // localStorage 裡已經有回應過告知的紀錄
let muted = false; // 這次瀏覽按過「清除所有資料」：不記錄、不詢問、不寫入
let lastRaw = null; // 上次讀到或寫入的 luopan.game 原始字串：別的分頁改了就重新讀
let cfgOff = false; // 建置設定 game.default 是 off：不問、不記，要使用者自己到「我的羅盤」打開
let hasGeo = false;

const getRaw = (k, area) => { try { return (area || localStorage).getItem(k); } catch { return null; } }; // 第二個參數給 sessionStorage 用
const parse = (raw) => { if (raw == null) return null; try { return JSON.parse(raw); } catch { return undefined; } };
const session = () => { try { return sessionStorage; } catch { return null; } };
const local = () => { try { return localStorage; } catch { return null; } };
/** 兩種儲存空間裡本站的鍵（luopan. 開頭）。 */
function siteKeys(area) {
  const out = [];
  try { for (let i = 0; i < area.length; i++) { const k = area.key(i); if (typeof k === 'string' && k.startsWith(PREFIX)) out.push(k); } } catch { /* 無痕或停用 */ }
  return out.sort();
}
function setMuted(on) {
  muted = on;
  try { if (on) session()?.setItem(MUTE_KEY, '1'); else session()?.removeItem(MUTE_KEY); } catch { /* 略過 */ }
}

/** 從 localStorage 讀出狀態。沒有合格的「回應過告知」紀錄就當成全新的訪客（存著的怪東西不採用，也不去動它）。 */
function load() {
  lastRaw = getRaw(KEY);
  const raw = parse(lastRaw);
  const t = today();
  const s = sanitize(raw, t);
  consented = isObj(raw) && !s.readonly && s.notice === 1;
  mem = consented || s.readonly ? s : defaults(t);
  muted = !consented && getRaw(MUTE_KEY, session()) === '1';
  if (!consented && !mem.readonly && cfgOff) mem.on = false;
  // 已同意的人：昨天的「當天查過什麼」清單一載入就清掉並寫回，不會無限期留在共用電腦上
  if (consented && isObj(raw.day) && raw.day.d !== t) save();
}
function save(value = mem) {
  deps.store.set(KEY, value);
  lastRaw = getRaw(KEY);
}
/** 別的分頁（或使用者自己）改了 luopan.game：重新讀，免得拿舊狀態蓋掉人家剛做的關閉或清除。有變動回傳 true。 */
function sync() {
  if (getRaw(KEY) === lastRaw) return false;
  load();
  return true;
}
const recording = () => consented && mem.on && !mem.readonly;
/** 這個（清洗過的）狀態有沒有任何進度：用來分辨「暫停，進度還在」與「已經清掉」。 */
const hasProgress = (s) => s.xp > 0 || [s.stats, s.rose, s.flags].some((o) => Object.values(o).some((v) => v > 0))
  || Object.keys(s.badges).length > 0 || Object.keys(s.quests).length > 0;

// ----- 主選單入口 -----
function refreshEntry() {
  const link = byId('me-link'), lv = byId('me-lv');
  if (!link || !lv) return;
  const show = recording() && mem.xp > 0;
  const n = levelOf(mem.xp).level;
  const text = show ? ` Lv ${n}` : '';
  if (lv.textContent !== text) lv.textContent = text; // 只更新文字，不放進 live region
  if (show) link.setAttribute('aria-label', `我的羅盤：等級 ${n}，查看進度與設定`); else link.removeAttribute('aria-label');
}

// ----- 通知區（#g-toast：第一次詢問、回應後的確認、升級與徽章的通知共用） -----
const toast = { kind: '', timer: 0, left: 0, hover: false, back: null, token: 0 };
const ask = { state: 'idle', timer: 0 }; // idle → scheduled → shown → done（同一次頁面載入只跳一次）
const notes = { pending: [], last: -Infinity, timer: 0, waiting: false };

function stopToastTimer() { clearInterval(toast.timer); toast.timer = 0; }
function focusInside(el) {
  try { return !!el.querySelector(':focus-visible'); } catch { return el.contains(document.activeElement); }
}
function tick() {
  const el = byId('g-toast');
  if (!el || el.hidden) { stopToastTimer(); return; }
  // 游標停在上面、鍵盤焦點在裡面、或分頁在背景時暫停計時
  if (toast.hover || document.hidden || focusInside(el)) return;
  toast.left -= TICK;
  if (toast.left <= 0) closeToast();
}
/** 把焦點還給進通知區之前的元素；那個元素不在了就給主要內容。 */
function focusBack() {
  const t = toast.back;
  toast.back = null;
  if (t && t.isConnected && t.getClientRects().length) { t.focus({ preventScroll: true }); return; }
  const m = byId('main');
  if (!m) return;
  if (!m.hasAttribute('tabindex')) m.setAttribute('tabindex', '-1');
  m.focus({ preventScroll: true });
}
/**
 * 顯示通知區。不搶焦點：只有使用者剛按的按鈕會因為這次更新而消失時（takeFocus），才把焦點移到新內容的第一顆按鈕。
 * 區塊原本是藏著的話先讓它出現、下一拍才放內容，螢幕閱讀器才會把它當成 role=status 的更新播報。
 */
function openToast(kind, nodes, stay, takeFocus = false) {
  const el = byId('g-toast');
  if (!el) return;
  stopToastTimer();
  const token = ++toast.token;
  const wasHidden = el.hidden;
  const inside = el.contains(document.activeElement);
  toast.kind = kind;
  toast.left = stay;
  toast.hover = false;
  el.textContent = '';
  el.classList.toggle('g-ask', kind === 'ask');
  el.classList.toggle('g-note', kind !== 'ask');
  el.hidden = false;
  root.classList.add('g-toast-on');
  root.classList.toggle('g-toast-tall', kind === 'ask');
  const fill = () => {
    if (token !== toast.token) return;
    el.append(...nodes);
    if (takeFocus || inside) el.querySelector('button')?.focus({ preventScroll: true });
  };
  if (wasHidden && !takeFocus) setTimeout(fill, 40); else fill();
  toast.timer = setInterval(tick, TICK);
}
function closeToast() {
  const el = byId('g-toast');
  stopToastTimer();
  toast.token++;
  if (toast.kind === 'ask') ask.state = 'done'; // 收起等於這次沒有回答：什麼都不寫，這次頁面載入也不再跳
  toast.kind = '';
  if (!el) return;
  const inside = el.contains(document.activeElement);
  el.hidden = true;
  el.textContent = '';
  root.classList.remove('g-toast-on', 'g-toast-tall');
  if (inside) focusBack();
  if (notes.pending.length) pumpLater(300);
}
function initToast() {
  const el = byId('g-toast');
  if (!el) return;
  el.setAttribute('role', 'status');
  el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') toast.hover = true; });
  el.addEventListener('pointerleave', () => { toast.hover = false; });
  el.addEventListener('focusin', (e) => { if (e.relatedTarget && !el.contains(e.relatedTarget)) toast.back = e.relatedTarget; });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && toast.kind) { e.stopPropagation(); closeToast(); } });
  // 通知區浮在畫面下方：鍵盤焦點移到被它蓋住的元素時，把頁面往上捲到看得見。
  // 平常靠 html 的 scroll-padding-bottom（瀏覽器捲到焦點時會避開）；這裡是補救：等瀏覽器自己的捲動結束後再檢查一次。
  let coverTimer = 0;
  document.addEventListener('focusin', (e) => {
    clearTimeout(coverTimer);
    if (!toast.kind || !(e.target instanceof Element) || el.contains(e.target)) return;
    const target = e.target;
    coverTimer = setTimeout(() => {
      if (!toast.kind || el.hidden || document.activeElement !== target) return;
      const a = target.getBoundingClientRect(), b = el.getBoundingClientRect();
      if (a.width && a.bottom > b.top && a.top < b.bottom && a.right > b.left && a.left < b.right) window.scrollBy({ top: a.bottom - b.top + 12, behavior: 'instant' });
    }, 450);
  });
}
// 關閉鈕用 aria-describedby 指到訊息：焦點被移到這顆按鈕時（原本的按鈕消失了），螢幕閱讀器會連訊息一起唸
const noteNodes = (text) => [
  h('p', { class: 'g-toast-text', id: 'g-toast-text' }, text),
  h('button', { type: 'button', class: 'btn-ghost g-close', id: 'g-close', 'aria-describedby': 'g-toast-text', onclick: closeToast }, T.close),
];
/** 回應之後的確認訊息（同一個通知區，8 秒後收起）。 */
function confirmToast(text, takeFocus) {
  openToast('note', noteNodes(text), NOTE_STAY, takeFocus);
}

// 第一次詢問
/** 已經在別處回應了：不必再跳。closeOpen：正開著的詢問也收起來（接下來不會被確認訊息取代時）。 */
function cancelAsk(closeOpen = true) {
  clearTimeout(ask.timer);
  ask.state = 'done';
  if (closeOpen && toast.kind === 'ask') closeToast();
}
function scheduleAsk() {
  if (ask.state !== 'idle' || consented || muted || cfgOff || mem.readonly) return;
  if (byId('me-app')) return; // 「我的羅盤」頁最上面就是同一段詢問，不另外跳
  ask.state = 'scheduled';
  ask.timer = setTimeout(() => {
    if (consented || muted || !mem.on || byId('me-app')) { ask.state = consented || muted ? 'done' : 'idle'; return; }
    ask.state = 'shown';
    openToast('ask', [
      h('p', { class: 'g-toast-text', id: 'g-toast-text' }, T.ask),
      h('div', { class: 'g-actions', role: 'group', 'aria-label': T.askLabel },
        h('button', { type: 'button', class: 'btn-ghost', id: 'g-ask-yes', onclick: () => answer(true, 'toast') }, T.yes),
        h('button', { type: 'button', class: 'btn-ghost', id: 'g-ask-no', onclick: () => answer(false, 'toast') }, T.no),
        h('button', { type: 'button', class: 'btn-ghost g-later', id: 'g-ask-later', 'aria-label': T.later, title: T.later, onclick: closeToast }, '×')),
    ], ASK_STAY);
  }, ASK_DELAY);
}

// 升級、徽章、任務的通知（只有已同意的人會看到；羅盤方位只在「我的羅盤」頁看得到）
function pumpLater(ms) { clearTimeout(notes.timer); notes.timer = setTimeout(pump, ms); }
function noteText(items) {
  const rank = { level: 0, badge: 1, quest: 2 };
  const top = Math.max(0, ...items.filter((u) => u.kind === 'level').map((u) => u.id));
  const list = items.filter((u) => u.kind !== 'level' || u.id === top).sort((a, b) => rank[a.kind] - rank[b.kind]);
  const first = list[0];
  let text = first.kind === 'level' ? `等級 ${first.id}：${LEVELS[first.id - 1]?.[1] || ''}`
    : first.kind === 'badge' ? `拿到徽章「${BADGES.find((b) => b.id === first.id)?.name || ''}」`
      : `完成新手任務：${QUESTS.find((q) => q.id === first.id)?.short || ''}`;
  if (list.length > 1) text += `，另有 ${list.length - 1} 項新進度`;
  const chars = [...text];
  return chars.length > NOTE_MAX ? chars.slice(0, NOTE_MAX - 1).join('') + '…' : text;
}
function pump() {
  if (!notes.pending.length) return;
  if (!recording() || muted) { notes.pending = []; return; }
  if (toast.kind) return; // 目前有別的訊息：等它收起（closeToast 會再叫一次）
  const wait = notes.last + NOTE_GAP - Date.now();
  if (wait > 0) { pumpLater(wait); return; }
  // 正在打字或選選單時不打擾：等焦點離開再出現
  const a = document.activeElement;
  if (a && a.matches?.('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), select, textarea')) {
    if (!notes.waiting) {
      notes.waiting = true;
      a.addEventListener('blur', () => { notes.waiting = false; pumpLater(300); }, { once: true });
    }
    return;
  }
  const text = noteText(notes.pending);
  notes.pending = [];
  notes.last = Date.now();
  openToast('note', noteNodes(text), NOTE_STAY);
}
function notify(unlocked) {
  const items = unlocked.filter((u) => u.kind === 'level' || u.kind === 'badge' || u.kind === 'quest');
  if (!items.length) return;
  notes.pending.push(...items);
  pumpLater(NOTE_DELAY);
}

// ----- 事件 → 計分 -----
/**
 * 處理一個事件。還沒同意時只記在記憶體並排一次詢問；已同意才寫入與通知。回傳 award() 的結果（沒處理回傳 null）。
 */
function handle(ev) {
  sync();
  if (!mem.on || mem.readonly || muted) return null;
  if (!consented && ev.auto) return null; // 還沒同意：頁面載入自動觸發的事件連記憶體都不記
  const r = award(mem, ev, today());
  if (!r.changed) return r;
  // 新取得的項目先記著，到「我的羅盤」頁標「新」
  const fresh = [...r.state.fresh, ...r.unlocked.map((u) => `${u.kind}:${u.id}`)].filter((k, i, all) => all.indexOf(k) === i).slice(-20);
  mem = { ...r.state, fresh };
  refreshEntry();
  renderStrip();
  if (consented) {
    save();
    if (!ev.auto) notify(r.unlocked); // 自動觸發的：靜默入帳，不通知、不寫任何 live region
  } else scheduleAsk();
  return r;
}
function onEvent(type, detail) {
  try {
    const d = isObj(detail) ? detail : {};
    // 只取用得到的欄位；事件多帶了什麼（金額、座標）都不會進到計分
    handle({ type, ch: d.ch, cat: d.cat, owner: d.owner, auto: d.auto === true, hasCap: d.hasCap === true, size: d.size });
  } catch (e) { console.error(e); } // 遊戲化出錯不可以拖垮查詢器
}

// ----- 同意、拒絕、暫停、清除 -----
/** 「好，開始記錄」或在設定裡親手勾選：這次瀏覽在記憶體累積的進度一起寫入。 */
function accept() {
  sync();
  if (mem.readonly) return false;
  const t = today();
  const since = consented && hasProgress(mem) ? mem.since : t;
  mem = sanitize({ ...mem, on: true, notice: 1, since }, t);
  consented = true;
  setMuted(false);
  save();
  return true;
}
/** 關閉並清除：只留下「不記錄」這個選擇。 */
function wipe() {
  mem = sanitize(OPT_OUT, today());
  consented = true;
  setMuted(false);
  save(OPT_OUT);
}
/** 暫停：不再記錄，進度留著。沒有任何進度可留時，存的就只是「不記錄」。 */
function pause() {
  sync();
  if (mem.readonly) return;
  if (!consented || !hasProgress(mem)) { wipe(); return; }
  mem = { ...mem, on: false };
  save();
}
/** 「不用」：之後不再詢問、不再記錄。回傳確認文字。 */
function decline() {
  sync();
  if (mem.readonly) return '';
  if (consented && hasProgress(mem)) { pause(); return T.paused; } // 別的分頁已經開始記錄過：不替使用者刪進度
  wipe();
  return T.saidNo;
}
/** 清除等級與徽章紀錄：重置成 { v, on:原本的值, notice:1 }。還沒同意時沒有東西可清，也不因此寫入。 */
function clearGame() {
  sync();
  const t = today();
  if (!consented && !mem.readonly) {
    mem = defaults(t);
    if (cfgOff) mem.on = false;
    return T.clearGameNone;
  }
  const raw = parse(lastRaw);
  const on = mem.readonly ? isObj(raw) && raw.on === true : mem.on;
  const value = { v: VERSION, on, notice: 1 };
  mem = sanitize(value, t);
  consented = true;
  save(value);
  return T.clearGameDone;
}
/** 清除這個瀏覽器裡本站的所有資料。原本是「不記錄」的話，清完把這個選擇寫回去，否則下次查詢又會被問。 */
function clearAll() {
  sync();
  const keep = consented && !mem.readonly && !mem.on;
  for (const area of [local(), session()]) {
    if (!area) continue;
    for (const k of siteKeys(area)) { try { area.removeItem(k); } catch { /* 略過 */ } }
  }
  deps.owned.clear();
  root.removeAttribute('data-theme');
  // app.js 手動切換深淺色時把兩個 theme-color 都改成同一個顏色：清掉之後填回目前配色的頁首底色
  const color = getComputedStyle(root).getPropertyValue('--surface').trim();
  if (color) for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute('content', color);
  lastRaw = null;
  notes.pending = [];
  if (keep) { wipe(); return T.clearAllDoneKeep; }
  mem = defaults(today());
  if (cfgOff) mem.on = false;
  consented = false;
  setMuted(true);
  return T.clearAllDone;
}

/** 三個地方的詢問（通知區、任務條、「我的羅盤」頁）共用：任何一處回應都算。 */
function answer(yes, origin) {
  const active = document.activeElement;
  const host = origin === 'strip' ? byId('g-strip') : origin === 'toast' ? byId('g-toast') : byId('me-app');
  const inside = !!host && host.contains(active);
  let text;
  if (yes) text = accept() ? T.saidYes : '';
  else text = decline();
  cancelAsk(origin === 'me' || !text); // 其餘情況由下面的確認訊息直接取代開著的詢問（焦點才接得上）
  refreshEntry();
  renderStrip();
  if (!text) return;
  if (origin === 'me') { renderMe({ focus: 'me-level-h', sayAt: 'me-level-h', say: text }); return; }
  if (byId('me-app')) renderMe();
  // 任務條還在（按了「好」）：焦點留在任務條；按鈕所在的區塊消失了：焦點移到確認訊息的關閉鈕
  const strip = byId('g-strip');
  const stay = origin === 'strip' && inside && strip && !strip.hidden;
  if (stay) strip.querySelector('a, button')?.focus({ preventScroll: true });
  confirmToast(text, inside && !stay);
}

// ----- 首頁任務條（#g-strip；建置設定是 ask 才會出現） -----
let wantCards = false; // 單頁版不能用 #cards 當錨點（那是信用卡頁的路由）：記著，畫完「我的羅盤」再捲過去
function renderStrip() {
  const el = byId('g-strip');
  if (!el) return;
  const mode = cfgOff || muted || mem.readonly ? '' : !consented ? 'ask' : mem.on && mem.onboard === 'open' ? 'task' : '';
  if (!mode) {
    el.hidden = true;
    el.textContent = '';
    el.removeAttribute('data-mode');
    return;
  }
  if (mode === 'ask') {
    if (el.dataset.mode === 'ask') return;
    el.replaceChildren(
      h('span', { class: 'g-strip-text' }, T.stripAsk),
      h('span', { class: 'g-actions', role: 'group', 'aria-label': T.askLabel },
        h('button', { type: 'button', class: 'btn-ghost', id: 'g-strip-yes', onclick: () => answer(true, 'strip') }, T.yes),
        h('button', { type: 'button', class: 'btn-ghost', id: 'g-strip-no', onclick: () => answer(false, 'strip') }, T.no)));
  } else {
    const done = QUESTS.filter((q) => mem.quests[q.id]).length;
    const next = QUESTS.find((q) => !mem.quests[q.id]);
    const text = `新手任務 ${done}／${QUESTS.length}，下一步：${next.short}`;
    const toCards = next.id === 'q3';
    const href = deps.href('me/') + (toCards && !deps.SPA ? '#cards' : '');
    if (el.dataset.mode !== 'task') {
      el.replaceChildren(
        h('span', { class: 'g-strip-text', id: 'g-strip-text' }),
        h('span', { class: 'g-strip-more' },
          h('a', { id: 'g-strip-link', href, onclick: () => { wantCards = byId('g-strip-link')?.dataset.cards === '1'; } }, '看我的羅盤'),
          h('button', { type: 'button', class: 'btn-ghost', id: 'g-strip-off', onclick: () => {
            const inside = el.contains(document.activeElement);
            pause();
            refreshEntry();
            renderStrip();
            confirmToast(T.paused, inside);
          } }, '不用了')));
    }
    const span = byId('g-strip-text'), link = byId('g-strip-link');
    if (span.textContent !== text) span.textContent = text;
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
    link.dataset.cards = toCards ? '1' : '';
  }
  el.dataset.mode = mode;
  el.hidden = false;
}

// ----- 「我的羅盤」頁（畫進 #me-app） -----
const ui = { pendingOff: false, confirm: '', armedAt: 0, fresh: new Set(), status: null, said: null, sayToken: 0, rawOpen: false };
const names = { state: 'idle', channel: new Map(), owner: new Map(), cards: new Map(), order: [] };
const areas = { state: 'idle', name: new Map() };

/** 通路、卡與支付工具的名稱（「我的卡」與「看看存了什麼」用）。載入完成或失敗後重畫一次。 */
function loadNames() {
  if (names.state !== 'idle') return;
  names.state = 'loading';
  deps.loadData().then((data) => {
    for (const c of [...data.channels.categories, ...data.channels.channels]) names.channel.set(c.id, c.name);
    for (const c of data.cards) { names.owner.set(c.id, `${c.issuer} ${c.name}`); names.cards.set(c.id, c); }
    for (const p of data.payments) names.owner.set(p.id, p.name);
    names.order = data.cards.map((c) => c.id);
    names.state = 'ready';
  }).catch((e) => { console.error(e); names.state = 'failed'; }).then(() => { if (byId('me-app')) renderMe(); });
}
/** 「上次選的地區」要顯示名稱時才去拿地名表（本站自己的靜態檔）；拿不到就顯示代號。 */
function loadAreas() {
  if (areas.state !== 'idle' || !hasGeo) return;
  areas.state = 'loading';
  fetch(deps.BASE + 'data/geo/areas.json').then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then((doc) => {
    for (const a of doc.areas) if (typeof a.id === 'string' && typeof a.name === 'string') areas.name.set(a.id, a.name);
    areas.state = 'ready';
  }).catch(() => { areas.state = 'failed'; }).then(() => { if (byId('me-stored')?.open) renderMe(); });
}

const newTag = () => h('span', { class: 'g-new' }, '新');
const isNew = (kind, id) => (id == null ? [...ui.fresh].some((k) => k.startsWith(kind + ':')) : ui.fresh.has(`${kind}:${id}`));
/** 頁內的播報（role=status）：放在剛操作的地方旁邊；先放進去、下一拍才填字，螢幕閱讀器才會唸。 */
function say(anchorId, text, announce = true) {
  const anchor = byId(anchorId);
  if (!anchor) return;
  const st = ui.status || (ui.status = h('p', { class: 'g-status', role: 'status' }));
  ui.said = { anchorId, text };
  const token = ++ui.sayToken;
  if (!announce) { st.textContent = text; anchor.after(st); return; }
  st.textContent = '';
  anchor.after(st);
  setTimeout(() => { if (token === ui.sayToken && st.isConnected) st.textContent = text; }, 60);
}

function askBlock() {
  return [
    h('p', {}, T.ask),
    hasProgress(mem) && h('p', { class: 'muted' }, T.memNote),
    h('div', { class: 'g-actions', role: 'group', 'aria-label': T.askLabel },
      h('button', { type: 'button', class: 'btn-ghost', id: 'me-ask-yes', onclick: () => answer(true, 'me') }, T.yes),
      h('button', { type: 'button', class: 'btn-ghost', id: 'me-ask-no', onclick: () => answer(false, 'me') }, T.no)),
  ];
}
function levelSection() {
  const sec = h('section', { id: 'me-level', 'aria-labelledby': 'me-level-h' }, h('h2', { id: 'me-level-h', tabindex: '-1' }, '等級'));
  if (mem.readonly) sec.append(h('p', { class: 'hint' }, T.readonly));
  else if (muted) sec.append(h('p', { class: 'hint' }, T.mutedNote));
  else if (!consented) sec.append(...(cfgOff ? [h('p', { class: 'hint' }, T.offNever)] : askBlock().filter(Boolean)));
  else if (!mem.on) sec.append(h('p', { class: 'hint', id: 'me-off-note' }, hasProgress(mem) ? T.offKept : T.offCleared));
  else {
    const lv = levelOf(mem.xp);
    sec.append(
      h('p', { class: 'g-level' }, `等級 ${lv.level}　${lv.title}`, isNew('level') && newTag()),
      h('progress', { class: 'g-xp', id: 'me-xp', value: lv.next ? mem.xp - lv.floor : 1, max: lv.next ? lv.next - lv.floor : 1, 'aria-label': '這一級的進度' }),
      h('p', { id: 'me-xp-text' }, lv.next ? `經驗值 ${mem.xp}，離下一級還有 ${lv.next - mem.xp}` : `經驗值 ${mem.xp}，已經是最高等級`),
      h('p', { class: 'muted small' }, T.rule));
  }
  return sec;
}
function questsSection() {
  return h('section', { id: 'me-quests', 'aria-labelledby': 'me-quests-h' },
    h('h2', { id: 'me-quests-h' }, '新手任務'),
    h('ol', { class: 'g-quests' }, QUESTS.map((q) => {
      const date = mem.quests[q.id];
      return h('li', { 'data-quest': q.id },
        h('span', { class: 'g-what' }, q.text, isNew('quest', q.id) && newTag()),
        h('span', { class: date ? 'g-state done' : 'g-state' }, date ? `已完成（${fmtDate(date)}）` : '未完成'));
    })),
    h('p', { class: 'muted small' }, T.questNote));
}
function roseSection() {
  const state = (v) => (v === 3 ? '已查過，也看過條件' : v === 1 ? '已查過' : v === 2 ? '看過條件，還沒查過排行' : '還沒查過');
  return h('section', { id: 'me-rose', 'aria-labelledby': 'me-rose-h' },
    h('h2', { id: 'me-rose-h' }, '羅盤方位'),
    h('ul', { class: 'g-rose' }, ROSE.map((z) => h('li', { 'data-zone': z.key },
      h('span', { class: 'g-dir' }, z.dir),
      h('span', { class: 'g-cat' }, z.label, isNew('rose', z.key) && newTag()),
      h('span', { class: mem.rose[z.key] ? 'g-state done' : 'g-state' }, state(mem.rose[z.key]))))),
    h('p', { class: 'muted small' }, T.roseNote));
}
function badgesSection() {
  return h('section', { id: 'me-badges', 'aria-labelledby': 'me-badges-h' },
    h('h2', { id: 'me-badges-h' }, '徽章'),
    h('ul', { class: 'g-badges' }, BADGES.filter((b) => !b.geo || hasGeo).map((b) => {
      const date = mem.badges[b.id];
      const [now, goal] = b.progress(mem);
      return h('li', { 'data-badge': b.id, class: date ? 'got' : '' },
        h('span', { class: 'g-what' }, h('b', {}, b.name), isNew('badge', b.id) && newTag()),
        h('span', { class: date ? 'g-state done' : 'g-state' }, date ? `${fmtDate(date)} 取得` : `尚未取得（${now}／${goal}）`),
        h('span', { class: 'g-cond' }, `條件：${b.cond}`));
    })));
}
function uncheck(id, label) {
  deps.owned.delete(id);
  deps.saveOwned(); // 寫回 luopan.owned 並發 luopan:owned（和信用卡頁的勾選共用同一個 Set）
  renderMe({ focus: 'me-cards-h', sayAt: 'me-cards-h', say: `已取消勾選：${label}。` });
}
function pressNoCard() {
  handle({ type: 'nocard' });
  const live = mem.on && !mem.readonly && !muted;
  renderMe({ focus: 'me-cards-h', sayAt: 'me-cards-h', say: !live ? T.noCardOff : consented ? T.noCardSaved : T.noCardMem });
}
function cardsSection() {
  const sec = h('section', { id: 'cards', 'aria-labelledby': 'me-cards-h' }, h('h2', { id: 'me-cards-h', tabindex: '-1' }, '我的卡'));
  const ids = [...deps.owned].filter((x) => typeof x === 'string');
  const cardsLink = (id) => h('a', { class: 'g-opt', id, href: deps.href('cards/') }, T.toCards);
  if (!ids.length) {
    const noted = mem.flags.noCard && mem.on && !mem.readonly && !muted;
    if (noted) sec.append(h('p', {}, consented ? T.noCardSaved : T.noCardMem), h('p', { class: 'g-pair' }, cardsLink('me-to-cards')));
    else {
      sec.append(h('p', {}, T.cardsEmpty), h('div', { class: 'g-pair' },
        cardsLink('me-to-cards'),
        h('button', { type: 'button', class: 'g-opt', id: 'me-nocard', onclick: pressNoCard }, T.noCard)));
    }
    return sec;
  }
  if (names.state === 'failed') { sec.append(h('p', {}, `你勾選了 ${ids.length} 張卡。卡片名稱載入失敗，請重新整理頁面。`)); return sec; }
  sec.append(h('p', {}, `你勾選了 ${ids.length} 張卡。查詢時勾「只看我有的卡」，就只比較這幾張。`));
  if (names.state !== 'ready') { sec.append(h('p', { class: 'muted' }, '卡片名稱載入中…')); return sec; }
  const known = names.order.filter((id) => deps.owned.has(id));
  const unknown = ids.filter((id) => !names.cards.has(id));
  sec.append(h('ul', { class: 'g-cards' }, [...known, ...unknown].map((id, i) => {
    const card = names.cards.get(id);
    const label = card ? `${card.issuer} ${card.name}` : `本站目前沒有資料的卡（${id.slice(0, 40)}）`;
    return h('li', {},
      card ? h('a', { id: `me-card-${i}`, href: deps.href(`cards/${id}/`) }, label) : h('span', { class: 'muted' }, label),
      h('button', { type: 'button', class: 'btn-ghost', id: `me-un-${i}`, 'aria-label': `取消勾選：${label}`, onclick: () => uncheck(id, label) }, '取消勾選'));
  })));
  // 純資訊：勾選的卡裡 14 天內到期的回饋有幾筆（和卡片頁的到期標示同一個算法）
  const t = today();
  const ending = known.reduce((n, id) => n + names.cards.get(id).rewards.filter((r) => validity(r, t) === 'ending').length, 0);
  if (ending) sec.append(h('p', { id: 'me-ending' }, `你勾選的卡有 ${ending} 筆回饋 14 天內到期，新一期內容請以官方公告為準。`, h('a', { href: deps.href('deadlines/') }, '看到期清單')));
  return sec;
}

const yesNo = (v) => (v === true ? '是' : '否');
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…（以下省略 ${s.length - n} 字）` : s);
/** 「看看存了什麼」的內容：把這個瀏覽器裡本站的每一個鍵用白話列出來。全部是文字節點。 */
function storedView() {
  const out = [];
  const group = (title, key, ...kids) => out.push(h('div', { class: 'g-store', 'data-key': key }, h('h3', {}, title), ...kids));
  const line = (text) => h('p', {}, text);
  const list = (items) => h('ul', {}, items.map((x) => h('li', {}, x)));
  const odd = '內容不是本站認得的格式，程式不會使用它（原始內容見最下面）。';

  const theme = getRaw('luopan.theme');
  group('深淺色設定', 'luopan.theme', line(theme == null ? '沒有儲存（跟著裝置的設定）。' : theme === 'dark' ? '深色。' : theme === 'light' ? '淺色。' : odd));

  const ownedRaw = getRaw('luopan.owned');
  const owned = parse(ownedRaw);
  if (ownedRaw == null) group('勾選的卡', 'luopan.owned', line('沒有儲存。'));
  else if (!Array.isArray(owned)) group('勾選的卡', 'luopan.owned', line(odd));
  else {
    const ids = owned.filter((x) => typeof x === 'string');
    group('勾選的卡', 'luopan.owned', ids.length ? list(ids.map((id) => names.owner.get(id) || `本站目前沒有資料的卡（${id.slice(0, 40)}）`)) : line('存了一份空的清單（沒有勾選任何卡）。'));
  }

  const finderRaw = getRaw('luopan.finder');
  const finder = parse(finderRaw);
  if (finderRaw == null) group('查詢器的金額與篩選', 'luopan.finder', line('沒有儲存。'));
  else if (!isObj(finder)) group('查詢器的金額與篩選', 'luopan.finder', line(odd));
  else {
    group('查詢器的金額與篩選', 'luopan.finder', list([
      `上次試算的金額：${typeof finder.amount === 'number' && Number.isFinite(finder.amount) ? fmtMoney(finder.amount) : '沒有'}`,
      `只看我有的卡：${yesNo(finder.owned)}`, `包含新戶限定優惠：${yesNo(finder.includeNew)}`, `不看需達成資格或任務的優惠：${yesNo(finder.noCondition)}`]));
  }

  const nearRaw = getRaw('luopan.nearby');
  const near = parse(nearRaw);
  if (nearRaw == null) group('附近地圖的設定', 'luopan.nearby', line('沒有儲存。'));
  else if (!isObj(near)) group('附近地圖的設定', 'luopan.nearby', line(odd));
  else {
    const radius = [500, 1000, 2000, 5000].includes(near.radius) ? (near.radius < 1000 ? `${near.radius} 公尺` : `${near.radius / 1000} 公里`) : '沒有';
    let area = '沒有';
    if (typeof near.area === 'string' && near.area) { loadAreas(); area = areas.name.get(near.area) || `代號 ${near.area.slice(0, 60)}`; }
    const tiles = near.tiles === 'on' ? '載入' : near.tiles === 'off' ? '不載入' : '還沒選過';
    group('附近地圖的設定', 'luopan.nearby', list([`範圍：${radius}`, `上次自己選的地區：${area}`, `街道底圖：${tiles}`]), line('只存你自己選的地區，不存定位得到的座標。'));
  }

  const raw = parse(lastRaw);
  const kids = [];
  if (lastRaw == null) kids.push(line(T.storedNone));
  else if (!isObj(raw)) kids.push(line(odd));
  else if (Number.isInteger(raw.v) && raw.v > VERSION) kids.push(line('存的是比較新的格式，這個版本的程式讀不懂，不會使用也不會改動它（原始內容見最下面）。'));
  else if (!consented) kids.push(line('存著一份沒有「已回應告知」註記的內容，程式不會使用它；你回應要不要記錄之後會被取代（原始內容見最下面）。'));
  else if (!mem.on && !hasProgress(mem)) kids.push(line('只存了「不記錄」這個選擇，沒有其他紀錄。'));
  else {
    const rows = describe(sanitize(raw, today()), { channel: names.channel, owner: names.owner });
    kids.push(h('dl', {}, rows.flatMap((r) => [h('dt', {}, r.label), h('dd', {}, r.value, r.items?.length ? list(r.items) : null)])));
    if (names.state === 'failed') kids.push(line('通路與卡片的名稱載入失敗，上面先用代號顯示。'));
  }
  if (!consented && hasProgress(mem)) kids.push(line(`這次瀏覽暫時記在記憶體裡、還沒有儲存的進度：經驗值 ${mem.xp}。你按「${T.yes}」才會存下來；離開或重新整理頁面就會消失。`));
  group('等級與徽章', KEY, ...kids);

  const known = new Set(['luopan.theme', 'luopan.owned', 'luopan.finder', 'luopan.nearby', KEY]);
  const localKeys = siteKeys(local());
  const extra = localKeys.filter((k) => !known.has(k));
  if (extra.length) group('其他', '', line(`還有這些本站不認得的項目：${extra.map((k) => cut(k, 60)).join('、')}。按「${T.clearAll}」會一起清掉。`));
  const sess = session();
  const sessKeys = sess ? siteKeys(sess) : [];
  if (sessKeys.includes(MUTE_KEY)) group('這個分頁的暫時註記', MUTE_KEY, line('你按過「清除所有資料」，所以這次瀏覽不記錄、也不詢問。這個註記只在這個分頁有效，關掉分頁就消失。'));

  const dump = [
    ...localKeys.map((k) => `${cut(k, 60)}\n${cut(getRaw(k) ?? '', 4000)}`),
    ...sessKeys.map((k) => `${cut(k, 60)}（只在這個分頁，關掉就消失）\n${cut(getRaw(k, sess) ?? '', 4000)}`),
  ].join('\n\n');
  out.push(h('details', { id: 'me-raw', class: 'g-raw', open: ui.rawOpen },
    h('summary', {}, T.raw),
    h('pre', { tabindex: '0', 'aria-label': T.raw }, dump || '（這個瀏覽器裡沒有本站的任何資料）')));
  return out;
}

function confirmRow(kind, label, question, yes) {
  const row = h('div', { class: 'g-row', id: `me-${kind}-row` });
  if (ui.confirm !== kind) {
    row.append(h('button', { type: 'button', class: 'btn-ghost', id: `me-${kind}`, onclick: () => {
      ui.confirm = kind;
      ui.said = null;
      ui.armedAt = performance.now();
      renderMe({ focus: `me-${kind}-ask` });
    } }, label));
    return row;
  }
  // 兩步確認：焦點放在問句上，不直接落在「確定」；連點兩下也不會直接清掉
  row.append(h('div', { class: 'g-confirm', id: `me-${kind}-ask`, role: 'group', 'aria-label': label, tabindex: '-1' },
    h('p', {}, question),
    h('div', { class: 'g-actions' },
      h('button', { type: 'button', class: 'btn-ghost', id: `me-${kind}-yes`, onclick: () => {
        if (performance.now() - ui.armedAt < 400) return;
        ui.confirm = '';
        const text = yes();
        refreshEntry();
        renderStrip();
        renderMe({ focus: `me-${kind}`, sayAt: `me-${kind}-row`, say: text });
      } }, T.confirm),
      h('button', { type: 'button', class: 'btn-ghost', id: `me-${kind}-no`, onclick: () => { ui.confirm = ''; renderMe({ focus: `me-${kind}` }); } }, T.cancel))));
  return row;
}
function settingsSection(open) {
  const on = recording();
  const box = h('input', { type: 'checkbox', id: 'me-on', checked: on && !ui.pendingOff, disabled: mem.readonly });
  box.addEventListener('change', () => {
    if (!box.checked) { ui.pendingOff = true; ui.said = null; renderMe({ focus: 'me-off' }); return; }
    if (ui.pendingOff) { ui.pendingOff = false; renderMe({ focus: 'me-on' }); return; } // 親手勾回去等於取消
    if (!accept()) { renderMe({ focus: 'me-on' }); return; }
    cancelAsk();
    refreshEntry();
    renderStrip();
    renderMe({ focus: 'me-on', sayAt: 'me-on-row', say: T.saidYes });
  });
  const turnOff = (fn, text) => () => {
    ui.pendingOff = false;
    fn();
    refreshEntry();
    renderStrip();
    renderMe({ focus: 'me-on', sayAt: 'me-on-row', say: text });
  };
  const row = h('div', { class: 'g-row', id: 'me-on-row' }, h('label', { class: 'g-check' }, box, T.toggle));
  if (ui.pendingOff) {
    // 取消勾選不立刻生效：先選要保留進度還是清掉（兩顆同等樣式），或取消
    row.append(h('div', { class: 'g-confirm', id: 'me-off', role: 'group', 'aria-label': '關閉記錄', tabindex: '-1' },
      h('p', {}, '要怎麼關閉？兩種都會停止記錄。'),
      h('div', { class: 'g-actions' },
        h('button', { type: 'button', class: 'btn-ghost', id: 'me-off-pause', onclick: turnOff(pause, T.offKept) }, T.pause),
        h('button', { type: 'button', class: 'btn-ghost', id: 'me-off-wipe', onclick: turnOff(wipe, T.offCleared) }, T.wipe)),
      h('p', {}, h('button', { type: 'button', class: 'g-link', id: 'me-off-cancel', onclick: () => { ui.pendingOff = false; renderMe({ focus: 'me-on' }); } }, T.cancel))));
  }
  const keepChoice = consented && !mem.readonly && !mem.on;
  const stored = h('details', { id: 'me-stored', class: 'g-stored', open: open.stored }, h('summary', {}, T.stored));
  if (open.stored) stored.append(...storedView());
  stored.addEventListener('toggle', () => {
    if (stored.open && stored.children.length === 1) stored.append(...storedView());
  });
  return h('section', { id: 'me-settings', 'aria-labelledby': 'me-settings-h' },
    h('h2', { id: 'me-settings-h' }, '設定'),
    row,
    stored,
    confirmRow('clear-game', T.clearGame, '確定清除？我的卡與查詢設定會保留。', clearGame),
    confirmRow('clear-all', T.clearAll, keepChoice ? T.clearAllAskKeep : T.clearAllAsk, clearAll));
}

/**
 * 畫「我的羅盤」頁。進頁面時不寫入任何東西；唯一的例外是已同意的人有「新」項目時，標完之後把它清掉並寫回。
 * opts.focus：畫完後把焦點放到這個 id（按鈕按完會被重畫掉，焦點要有地方去）；沒給就留在原本那個 id 上。
 * opts.say／opts.sayAt：在這個 id 的元素後面播報一句。
 */
function renderMe(opts = {}) {
  const app = byId('me-app');
  if (!app) return;
  const active = document.activeElement;
  const focusId = opts.focus || (app.contains(active) && active.id) || '';
  const open = { stored: !!byId('me-stored')?.open };
  ui.rawOpen = !!byId('me-raw')?.open;
  for (const k of mem.fresh) ui.fresh.add(k);
  const on = recording();
  ui.status?.remove();
  app.replaceChildren(h('div', { class: 'g-me' },
    levelSection(), on && questsSection(), on && roseSection(), on && badgesSection(), cardsSection(), settingsSection(open)));
  if (mem.fresh.length && !mem.readonly) {
    mem = { ...mem, fresh: [] };
    if (consented) save();
  }
  if (opts.say) say(opts.sayAt, opts.say);
  else if (ui.said && ui.status) say(ui.said.anchorId, ui.said.text, false); // 重畫（例如卡片名稱載入完成）時把剛才那句放回去，不重唸
  if (focusId) {
    const t = byId(focusId);
    if (t && app.contains(t)) t.focus({ preventScroll: !opts.focus });
  }
  loadNames();
}

/** 以 me/#cards 進來（任務條的「告訴羅盤你有哪些卡」）：內容是後來才畫的，瀏覽器自己捲不到，這裡補捲。 */
function revealCards() {
  const want = wantCards || (!deps.SPA && location.hash === '#cards');
  wantCards = false;
  const sec = byId('cards');
  if (!want || !sec) return;
  sec.scrollIntoView({ block: 'start', behavior: deps.calm() ? 'auto' : 'smooth' });
  byId('me-cards-h')?.focus({ preventScroll: true });
}

// ----- 對外 -----
/** 只呼叫一次：讀狀態、註冊事件、更新主選單入口、取走暫存事件。 */
export function init(d) {
  if (ready) return;
  deps = d;
  cfgOff = document.body.dataset.game === 'off';
  hasGeo = document.body.dataset.geo === '1';
  load();
  initToast();
  for (const t of EVENTS) document.addEventListener(`luopan:${t}`, (e) => onEvent(t, e.detail));
  // 別的分頁改了這個鍵（或整個清掉）：跟上，畫面也重畫
  addEventListener('storage', (e) => {
    if (e.key !== null && e.key !== KEY) return;
    try { if (sync()) { refreshEntry(); renderStrip(); renderMe(); } } catch (err) { console.error(err); }
  });
  ready = true;
  refreshEntry();
  // 這個模組載入前就發生的事件（app.js 暫存的）
  for (const q of deps.drain()) if (q && typeof q.type === 'string' && q.type.startsWith('luopan:')) onEvent(q.type.slice(7), q.detail);
}

/** app.js 在匯入完成後呼叫一次，之後每次換頁（initPage）再呼叫：畫首頁任務條；頁面有 #me-app 就畫「我的羅盤」。 */
export function page() {
  if (!ready) return;
  ui.pendingOff = false;
  ui.confirm = '';
  ui.fresh = new Set();
  ui.said = null;
  if (names.state === 'failed') names.state = 'idle'; // 上次載入失敗：這次換頁再試
  sync();
  refreshEntry();
  renderStrip();
  if (byId('me-app')) {
    renderMe();
    // 單頁版換頁時 app.js 在這之後才把焦點放到主要內容並捲到頁首：等它做完再捲到「我的卡」
    if (deps.SPA) setTimeout(revealCards, 0); else revealCards();
  } else wantCards = false;
}
