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
// - 通知區的詢問被收起（按「先收起」、按 Esc、20 秒沒回應、點了「看完整說明」）之後，這個分頁不再用通知區問第二次：
//   在 sessionStorage 留一個 luopan.asked（只有「問過了」這件事，沒有任何查詢內容；關掉分頁就消失），同樣會列在「看看存了什麼」。
//   首頁任務條與「我的羅盤」頁的詢問是頁內的、不浮動，仍然在。
// - 寫不進去就不可以說「已經記下」：每次寫入都回頭確認；這個瀏覽器不讓本站儲存時（broken），不問、不記、不顯示等級，並照實說明。
// - 已經勾過的卡也算「告訴過羅盤你有哪些卡」：記錄中而且有勾選時補記一次（creditWallet），不然任務三會指向一個沒有東西可按的區塊。
// 來自 localStorage 與事件的字串都當成不可信：畫面一律用 textContent 與 createElement 組，不用 innerHTML。
// 文案不得出現催促字眼，清單見 scripts/check-dist.mjs 的 URGENCY_WORDS。

import { VERSION, LEVELS, ROSE, QUESTS, BADGES, defaults, sanitize, levelOf, award, describe } from './game.js';
import { todayTaipei, fmtDate, fmtMoney, validity } from './engine.js';

const KEY = 'luopan.game';
const MUTE_KEY = 'luopan.muted'; // sessionStorage：這次瀏覽不記錄、不詢問
const ASKED_KEY = 'luopan.asked'; // sessionStorage：這個分頁的通知區已經問過一次、沒有得到回答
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
  // 詢問的全文（「我的羅盤」頁、寬螢幕的通知區）。列的項目要和 luopan.game 實際存的一致：次數與天數（stats、day.n）、類別（rose）、
  // 日期（since、badges、quests）、註記（flags）、當天的清單（day.seen）。hasGeo 為否的建置沒有附近清單，不提它。
  ask: (geo) => `要不要讓省錢羅盤在這個瀏覽器裡記下你的查詢進度？會記下次數與有查詢的天數、查過哪些通路類別、開始記錄與取得徽章、完成任務的日期、你有沒有整理過自己的卡、看過有上限的條件${geo ? '、用過附近清單' : ''}，以及當天查過的通路與看過條件的卡、比較過的通路（只用來避免重複計算；隔天以後再開啟本站時才會清掉）；不記金額，也不記位置。用來顯示等級與徽章，沒有獎品，不能兌換任何東西。紀錄不會上傳，可以隨時關閉或清除。你按「好」之前，這些都不會存。`,
  // 窄螢幕或矮螢幕的通知區用短版（全文太高，會蓋掉半個畫面）：講重點，後面接到全文的連結
  askShort: '要在這個瀏覽器記下你的查詢進度嗎？會記次數、查過的類別、當天查過的通路與看過條件的卡等；不記金額，也不記位置，不會上傳，沒有獎品，可以隨時關閉或清除。',
  askMore: '看完整說明',
  stripAsk: '第一次來？五步學會「消費前先查」。要記進度的話，會在這個瀏覽器裡記下查詢次數與天數、查過的通路類別、取得徽章與完成任務的日期、有沒有整理過自己的卡這類註記，以及當天查過的通路與看過條件的卡（隔天以後再開啟本站時清掉）；不記金額與位置，不會上傳，沒有獎品。',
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
  // 這個瀏覽器不讓本站儲存（停用網站資料、隱私設定、空間已滿）：照實講，不可以說「已開始記錄」「不會記錄」
  broken: '這個瀏覽器目前不讓本站儲存資料（可能是停用了網站資料、隱私設定比較嚴，或儲存空間已滿），所以沒辦法記錄進度，也記不住你的選擇。查詢功能不受影響。',
  cantSave: '沒辦法開始記錄：這個瀏覽器目前不讓本站儲存資料（可能是停用了網站資料、隱私設定比較嚴，或儲存空間已滿）。什麼都沒有存下來；查詢功能不受影響。',
  cantSaveNo: '好，這次瀏覽不會記錄。不過這個瀏覽器目前不讓本站儲存資料，這個選擇存不下來，之後換頁或重新整理時可能會再問一次。',
  cantSaveNow: '這個瀏覽器目前存不下新的進度（可能是儲存空間已滿，或停用了網站資料），所以先停止記錄。查詢功能不受影響。',
  cantClear: '沒辦法清除：這個瀏覽器目前不讓本站改動儲存的資料。可以改用瀏覽器本身的「清除網站資料」。',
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
  clearAllDone: '已清除這個瀏覽器裡本站的所有資料。這次瀏覽不會再記錄；之後再查詢時，會先問你要不要記錄。為了這次瀏覽不再問你，這個分頁會暫時留一個「不記錄」的註記，關掉分頁就消失。',
  clearAllDoneKeep: '已清除。只保留了「不記錄」這個選擇。',
  clearAllDoneNoKeep: '已清除這個瀏覽器裡本站的所有資料。不過這個瀏覽器目前不讓本站儲存資料，「不記錄」這個選擇存不回去，之後換頁或重新整理時可能會再問一次。',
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
/** SVG 元素（羅盤圖用）：一樣只用 DOM API 與 class，不寫 style 屬性（CSP）。 */
function svg(tag, props, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props || {})) if (v != null && v !== false) el.setAttribute(k, String(v));
  for (const kid of kids.flat()) if (kid != null && kid !== false && kid !== '') el.append(kid);
  return el;
}
/** 進度點：done 個實心、其餘空心（形狀不同，不只靠顏色）。純裝飾（旁邊一定有「2／5」這樣的文字），所以 aria-hidden。 */
function dots(done, total, id) {
  const el = h('span', { class: 'g-dots', id, 'aria-hidden': 'true' });
  for (let i = 0; i < total; i++) el.append(h('i', { class: i < done ? 'g-dot is-done' : 'g-dot' }));
  return el;
}
const questsDone = () => QUESTS.filter((q) => mem.quests[q.id]).length;

// ----- 狀態 -----
let deps = null;
const keep = (d) => { deps = d; }; // init(deps) 的參數名稱是契約（測試會對簽章），和這個模組變數同名，所以經這裡存起來
let ready = false;
let mem = null; // 目前的狀態（同意之前只在這裡）
let consented = false; // localStorage 裡已經有回應過告知的紀錄
let muted = false; // 這次瀏覽按過「清除所有資料」：不記錄、不詢問、不寫入
let broken = false; // 這個瀏覽器不讓本站讀寫儲存空間：不問、不記、不顯示等級。寫入成功一次才解除
let toldBroken = false; // 「存不下新的進度」這一句，同一次頁面載入只講一次
let lastRaw = null; // 上次讀到或寫入的 luopan.game 原始字串：別的分頁改了就重新讀
let cfgOff = false; // 建置設定 game.default 是 off：不問、不記，要使用者自己到「我的羅盤」打開
let hasGeo = false;

/** 讀一個鍵的原始字串。第二個參數給 sessionStorage 用；傳了但拿不到那個儲存空間（null）就當成沒有，不退回去讀 localStorage。 */
const getRaw = (k, area) => { try { const a = area === undefined ? localStorage : area; return a ? a.getItem(k) : null; } catch { return null; } };
/** 讀得到 localStorage 嗎（停用網站資料時，光是存取就會丟例外）。只讀不寫。 */
const readable = () => { try { localStorage.getItem(KEY); return true; } catch { return false; } };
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
  if (on) setAsked(false); // 「不記錄、不詢問」已經涵蓋「不再用通知區問」：只留一個註記
}
/** 這個分頁的通知區已經問過、沒有得到回答：之後不再用通知區問（任務條與「我的羅盤」頁的詢問還在）。 */
const askedBefore = () => getRaw(ASKED_KEY, session()) === '1';
function setAsked(on) {
  try { if (on) session()?.setItem(ASKED_KEY, '1'); else session()?.removeItem(ASKED_KEY); } catch { /* 略過：存不下來就退回「每次頁面載入問一次」 */ }
}

/** 從 localStorage 讀出狀態。沒有合格的「回應過告知」紀錄就當成全新的訪客（存著的怪東西不採用，也不去動它）。 */
function load() {
  if (!readable()) broken = true;
  lastRaw = getRaw(KEY);
  const raw = parse(lastRaw);
  const t = today();
  const s = sanitize(raw, t);
  consented = isObj(raw) && !s.readonly && s.notice === 1;
  mem = consented || s.readonly ? s : defaults(t);
  muted = !consented && getRaw(MUTE_KEY, session()) === '1';
  if (!consented && !mem.readonly && cfgOff) mem.on = false;
  // 已同意的人：昨天的「當天查過什麼」清單一載入就清掉並寫回，不會無限期留在共用電腦上
  let dirty = consented && isObj(raw.day) && raw.day.d !== t;
  if (creditWallet()) dirty = true;
  if (dirty) save();
}
/**
 * 寫入 luopan.game，並回頭確認真的寫進去了（store.set 會吞掉例外：停用網站資料、空間已滿時畫面不可以照樣說「已記下」）。
 * 回傳有沒有成功；失敗就記著這個瀏覽器存不了（broken），成功則解除。
 */
function save(value = mem) {
  deps.store.set(KEY, value);
  lastRaw = getRaw(KEY);
  broken = lastRaw !== JSON.stringify(value);
  return !broken;
}
/** 別的分頁（或使用者自己）改了 luopan.game：重新讀，免得拿舊狀態蓋掉人家剛做的關閉或清除。有變動回傳 true。 */
function sync() {
  if (getRaw(KEY) === lastRaw) return false;
  load();
  return true;
}
const recording = () => consented && mem.on && !mem.readonly && !broken;
/** award() 的結果 → 新的狀態；這次新取得的項目先記在 fresh，到「我的羅盤」頁才標「新」。 */
const withFresh = (r) => ({ ...r.state, fresh: [...r.state.fresh, ...r.unlocked.map((u) => `${u.kind}:${u.id}`)].filter((k, i, all) => all.indexOf(k) === i).slice(-20) });
/**
 * 已經勾過的卡也算「告訴過羅盤你有哪些卡」。功能上線前就勾過卡的人、或是先在信用卡頁勾卡後來才按「好」的人，
 * 不會再有 luopan:owned 事件；不補記的話，任務三會把人帶到「我的卡」，那裡卻只有「取消勾選」可按。
 * 只在記錄中、有勾選、還沒有這個註記時補一次；靜默（不通知、不播報）。有變動回傳 true，由呼叫端決定何時寫入。
 */
function creditWallet() {
  if (!recording() || mem.flags.wallet || !deps.owned.size) return false;
  const r = award(mem, { type: 'owned', size: deps.owned.size }, today());
  if (!r.changed) return false;
  mem = withFresh(r);
  return true;
}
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
  refreshChip();
}
/**
 * 手機頁首的等級標記（#me-chip）：窄版面的主選單收在「選單」按鈕裡，同意記錄之後進度就沒有一個常駐看得到的地方。
 * 記錄中才出現（沒同意、已關閉、存不了的時候沒有），放在「選單」按鈕前面，連到「我的羅盤」；內容是等級，新手任務還沒做完時下面多一排進度點。
 * 寬版面主選單本來就看得到「我的羅盤 Lv N」，樣式表把它收起來；太窄放不下的版面（不到 22.5rem）也不顯示，頁首不因它多一列。
 */
function refreshChip() {
  const toggle = document.querySelector('.site-header .nav-toggle');
  let chip = byId('me-chip');
  if (!recording() || !toggle) { chip?.remove(); return; }
  const n = levelOf(mem.xp).level;
  const open = mem.onboard === 'open';
  const done = questsDone();
  const key = `${n}|${open ? done : '-'}`;
  if (chip && chip.dataset.key === key) return;
  const href = deps.href('me/');
  if (!chip) { chip = h('a', { id: 'me-chip', class: 'me-chip' }); toggle.before(chip); }
  chip.dataset.key = key;
  chip.setAttribute('href', href);
  // 看得到的字（Lv N）包含在名稱裡；進度點是裝飾，同樣的資訊寫進名稱
  chip.setAttribute('aria-label', `我的羅盤 Lv ${n}${open ? `，新手任務 ${done}／${QUESTS.length}` : ''}`);
  chip.replaceChildren(h('span', { class: 'me-chip-lv' }, `Lv ${n}`), open && dots(done, QUESTS.length));
}

// ----- 通知區（#g-toast：第一次詢問、回應後的確認、升級與徽章的通知共用） -----
const toast = { kind: '', timer: 0, left: 0, stay: 0, hover: false, back: null, token: 0 };
const ask = { state: 'idle', timer: 0 }; // idle → scheduled → shown → done（同一次頁面載入只跳一次；收起之後這個分頁也不再跳）
let lastTap = { el: null, at: 0 }; // 使用者最後按下的元素（焦點不一定跟著移過去，例如觸控點在不能聚焦的地方）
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
 * 通知區剛出現時：使用者正在操作的元素（鍵盤焦點所在，或剛按下的按鈕、摘要、欄位）如果被它蓋住，把頁面往上捲到看得見。
 * 剛點開的條件（details）連同展開的內容一起算：通知區佔掉多少原本看得到的部分，就捲多少；但不把操作的元素捲到黏頂的頁首後面。
 * 只在「操作的元素本身」被蓋住時才動，所以重複呼叫不會一直捲。
 * 例外是剛展開的一列（按鈕帶 aria-expanded="true" 與 aria-controls，例如附近清單的通路）：按鈕本身沒被蓋住、但它展開的內容
 * 看得到的部分不到 PANEL_MIN 時也捲——那一列的內容就是使用者剛要看的東西。捲到按鈕貼著頁首為止，所以同樣不會一直捲。
 */
const PANEL_MIN = 96;
const PANEL_SHOW = 160;
function expandedPanel(target) {
  const btn = target.closest('[aria-expanded="true"][aria-controls]');
  const panel = btn && document.getElementById(btn.getAttribute('aria-controls'));
  return panel && !panel.hidden && panel.getClientRects().length ? panel : null;
}
function uncover() {
  const el = byId('g-toast');
  if (!el || el.hidden || !toast.kind) return;
  const a = document.activeElement;
  let target = a instanceof Element && a !== document.body && a !== root && !el.contains(a) ? a : null;
  if (!target && lastTap.el && lastTap.el.isConnected && !el.contains(lastTap.el) && Date.now() - lastTap.at < 6000) {
    target = lastTap.el.closest('summary, button, a[href], input, select, textarea, label, [tabindex]');
  }
  if (!target) return;
  const r = target.getBoundingClientRect();
  const b = el.getBoundingClientRect();
  if (!r.width || !r.height || r.height > innerHeight * 0.6) return; // 整個區塊拿到焦點（例如換頁後的主要內容）不算「正在操作」
  const covered = r.bottom > b.top && r.top < b.bottom && r.right > b.left && r.left < b.right;
  const panel = expandedPanel(target);
  const pr = panel && panel.getBoundingClientRect();
  // 展開的內容被蓋住：和通知區左右有重疊，而且通知區上緣以上看得到的部分不到 PANEL_MIN（內容本來就短的，以整塊看得到為準）
  const panelCovered = !!pr && pr.right > b.left && pr.left < b.right && pr.bottom > b.top && b.top - pr.top < Math.min(PANEL_MIN, pr.height);
  if (!covered && !panelCovered) return;
  const box = target.closest('details[open]') || panel;
  const bottom = Math.min(box ? box.getBoundingClientRect().bottom : r.bottom, innerHeight);
  const header = document.querySelector('.site-header');
  const top = header && getComputedStyle(header).position === 'sticky' ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
  // 展開的內容露出不到 PANEL_MIN 時，一次捲到露出 PANEL_SHOW：按鈕和內容之間還隔著那一列的摘要（長短不一），
  // 只捲「被蓋住的高度」不一定夠（摘要長的那幾列會停在只露出五、六十 px 的地方）
  const need = panelCovered ? Math.min(PANEL_SHOW, pr.height) - (b.top - pr.top) + 12 : 0;
  const dy = Math.min(Math.max(Math.max(bottom, r.bottom) - b.top + 12, need), r.top - top - 8);
  if (dy > 0) window.scrollBy({ top: dy, behavior: 'instant' });
}
/**
 * 顯示通知區。不搶焦點：只有使用者剛按的按鈕會因為這次更新而消失時（takeFocus），才把焦點移到新內容的第一顆按鈕。
 * 區塊原本是藏著的話先讓它出現、下一拍才放內容，螢幕閱讀器才會把它當成 role=status 的更新播報。
 * tall：'tall'（詢問的全文）或 'mid'（詢問的短版）——出現期間頁面底部多留多少、捲到焦點時避開多高。
 */
function openToast(kind, nodes, stay, takeFocus = false, tall = '') {
  const el = byId('g-toast');
  if (!el) return;
  stopToastTimer();
  const token = ++toast.token;
  const wasHidden = el.hidden;
  const inside = el.contains(document.activeElement);
  toast.kind = kind;
  toast.left = stay;
  toast.stay = stay;
  toast.hover = false;
  el.textContent = '';
  el.classList.toggle('g-ask', kind === 'ask');
  el.classList.toggle('g-ask-short', kind === 'ask' && tall === 'mid');
  el.classList.toggle('g-note', kind !== 'ask');
  el.hidden = false;
  root.classList.add('g-toast-on');
  root.classList.toggle('g-toast-tall', tall === 'tall');
  root.classList.toggle('g-toast-mid', tall === 'mid');
  const fill = () => {
    if (token !== toast.token) return;
    el.append(...nodes);
    if (takeFocus || inside) el.querySelector('button')?.focus({ preventScroll: true });
    // 出現的當下就檢查有沒有蓋到正在操作的地方；頁面若還在捲（剛按的東西自己捲進畫面），停下來後再看一次
    uncover();
    setTimeout(() => { if (token === toast.token) uncover(); }, 300);
  };
  if (wasHidden && !takeFocus) setTimeout(fill, 40); else fill();
  toast.timer = setInterval(tick, TICK);
}
function closeToast() {
  const el = byId('g-toast');
  stopToastTimer();
  toast.token++;
  if (toast.kind === 'ask') {
    // 收起等於這次沒有回答：luopan.game 什麼都不寫，這次頁面載入不再跳。
    // 沒有回答就收起的（先收起、Esc、放著 20 秒、去看完整說明）：這個分頁之後也不再用通知區問，免得每換一頁就被問一次
    ask.state = 'done';
    if (!consented && !muted) setAsked(true);
  }
  toast.kind = '';
  if (!el) return;
  const inside = el.contains(document.activeElement);
  el.hidden = true;
  el.textContent = '';
  root.classList.remove('g-toast-on', 'g-toast-tall', 'g-toast-mid');
  if (inside) focusBack();
  if (notes.pending.length) pumpLater(300);
}
function initToast() {
  const el = byId('g-toast');
  if (!el) return;
  el.setAttribute('role', 'status');
  el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') toast.hover = true; });
  el.addEventListener('pointerleave', () => { toast.hover = false; });
  // 觸控沒有「游標停留」：手指點到、捲動通知區的內容，都代表還在讀，從頭重新計時（滑鼠與觸控筆也一樣）
  const again = () => { if (toast.kind) toast.left = toast.stay; };
  el.addEventListener('pointerdown', again);
  el.addEventListener('scroll', again, { passive: true });
  el.addEventListener('focusin', (e) => { if (e.relatedTarget && !el.contains(e.relatedTarget)) toast.back = e.relatedTarget; });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && toast.kind) { e.stopPropagation(); closeToast(); } });
  // 焦點不在通知區裡也能用 Esc 收起（不必先 Tab 回頁首再進來）。搜尋建議或手機選單開著時，這一下 Esc 留給它們
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !toast.kind || (e.target instanceof Node && el.contains(e.target))) return;
    if (document.querySelector('#f-q[aria-expanded="true"], #f-none:not([hidden]), .nav-toggle[aria-expanded="true"]')) return;
    closeToast();
  }, true);
  document.addEventListener('pointerdown', (e) => { if (e.target instanceof Element) lastTap = { el: e.target, at: Date.now() }; }, true);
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
/** 通知區的詢問用不用短版：畫面窄（通知區橫跨整個畫面下緣）或矮的時候，全文會佔掉三到五成的畫面。和 style.css 的斷點一致。 */
const shortAsk = () => !matchMedia('(min-width: 48rem) and (min-height: 43.75rem)').matches;
function scheduleAsk() {
  if (ask.state !== 'idle' || consented || muted || broken || cfgOff || mem.readonly) return;
  if (byId('me-app')) return; // 「我的羅盤」頁最上面就是同一段詢問，不另外跳
  if (askedBefore()) { ask.state = 'done'; return; } // 這個分頁問過了、對方沒回答：不再跳（頁內的詢問還在）
  ask.state = 'scheduled';
  ask.timer = setTimeout(() => {
    if (consented || muted || broken || !mem.on || byId('me-app')) { ask.state = consented || muted || broken ? 'done' : 'idle'; return; }
    ask.state = 'shown';
    const brief = shortAsk();
    openToast('ask', [
      brief
        ? h('p', { class: 'g-toast-text', id: 'g-toast-text' }, T.askShort, h('a', { id: 'g-ask-more', href: deps.href('me/'), onclick: closeToast }, T.askMore))
        : h('p', { class: 'g-toast-text', id: 'g-toast-text' }, T.ask(hasGeo)),
      h('div', { class: 'g-actions', role: 'group', 'aria-label': T.askLabel },
        h('button', { type: 'button', class: 'btn-ghost', id: 'g-ask-yes', onclick: () => answer(true, 'toast') }, T.yes),
        h('button', { type: 'button', class: 'btn-ghost', id: 'g-ask-no', onclick: () => answer(false, 'toast') }, T.no),
        h('button', { type: 'button', class: 'btn-ghost g-later', id: 'g-ask-later', 'aria-label': T.later, title: T.later, onclick: closeToast }, '×')),
    ], ASK_STAY, false, brief ? 'mid' : 'tall');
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
  if (broken || !mem.on || mem.readonly || muted) return null;
  if (!consented && ev.auto) return null; // 還沒同意：頁面載入自動觸發的事件連記憶體都不記
  const r = award(mem, ev, today());
  if (!r.changed) return r;
  mem = withFresh(r);
  if (consented && !save()) {
    // 寫不進去（多半是空間滿了）：不可以讓畫面顯示沒存下來的進度。退回實際存著的內容、停止記錄，並講一次
    load();
    refreshEntry();
    renderStrip();
    if (byId('me-app')) renderMe();
    if (!ev.auto && !toldBroken) { toldBroken = true; confirmToast(T.cantSaveNow); }
    return null;
  }
  refreshEntry();
  renderStrip();
  if (!consented) scheduleAsk();
  else if (!ev.auto) notify(r.unlocked); // 自動觸發的：靜默入帳，不通知、不寫任何 live region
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
/**
 * 「好，開始記錄」或在設定裡親手勾選：這次瀏覽在記憶體累積的進度一起寫入。
 * 回傳有沒有真的存下來；存不下來（這個瀏覽器不讓本站儲存）時狀態退回實際存著的內容，呼叫端要照實講。
 */
function accept() {
  sync();
  if (mem.readonly) return false;
  const t = today();
  const since = consented && hasProgress(mem) ? mem.since : t;
  mem = sanitize({ ...mem, on: true, notice: 1, since }, t);
  consented = true;
  broken = false; // 使用者明確要開始：再試寫一次（先前失敗過也一樣）
  creditWallet(); // 同意之前就勾好的卡
  if (!save()) { load(); setAsked(true); return false; } // 存不下來：這個分頁不再用通知區問（問了也存不了）
  setMuted(false);
  setAsked(false);
  return true;
}
/** 關閉並清除：只留下「不記錄」這個選擇。回傳有沒有真的存下來。 */
function wipe() {
  mem = sanitize(OPT_OUT, today());
  consented = true;
  if (!save(OPT_OUT)) { load(); return false; }
  setMuted(false);
  setAsked(false);
  return true;
}
/** 暫停：不再記錄，進度留著。沒有任何進度可留時，存的就只是「不記錄」。回傳有沒有真的存下來。 */
function pause() {
  sync();
  if (mem.readonly) return false;
  if (!consented || !hasProgress(mem)) return wipe();
  mem = { ...mem, on: false };
  if (!save()) { load(); return false; }
  return true;
}
/** 「不用」：之後不再詢問、不再記錄。回傳確認文字。 */
function decline() {
  sync();
  if (mem.readonly) return '';
  if (consented && hasProgress(mem)) return pause() ? T.paused : T.cantSaveNo; // 別的分頁已經開始記錄過：不替使用者刪進度
  if (wipe()) return T.saidNo;
  setMuted(true); // 選擇存不進 localStorage：至少這個分頁不再問（sessionStorage 也存不了的話，只有這次頁面載入有效）
  return T.cantSaveNo;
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
  if (!save(value)) { load(); return T.cantClear; }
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
  // 清完回頭看一眼：還有東西留著、或根本碰不到儲存空間（這個瀏覽器不讓本站改動）就不可以說「已清除」
  if (!readable() || siteKeys(local()).length) { broken = true; load(); return T.cantClear; }
  deps.owned.clear();
  root.removeAttribute('data-theme');
  // app.js 手動切換深淺色時把兩個 theme-color 都改成同一個顏色：清掉之後填回目前配色的頁首底色
  const color = getComputedStyle(root).getPropertyValue('--surface').trim();
  if (color) for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute('content', color);
  notes.pending = [];
  lastRaw = null;
  if (keep) {
    if (wipe()) return T.clearAllDoneKeep;
    setMuted(true); // 清掉了，但「不記錄」寫不回去：至少這次瀏覽不問、不記
    return T.clearAllDoneNoKeep;
  }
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
  if (yes) text = accept() ? T.saidYes : broken ? T.cantSave : '';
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
  const mode = cfgOff || muted || broken || mem.readonly ? '' : !consented ? 'ask' : mem.on && mem.onboard === 'open' ? 'task' : '';
  if (!mode) {
    el.hidden = true;
    el.textContent = '';
    el.removeAttribute('data-mode');
    return;
  }
  if (mode === 'ask') {
    if (el.dataset.mode === 'ask') return;
    el.replaceChildren(
      h('span', { class: 'g-strip-text' }, T.stripAsk, h('a', { id: 'g-strip-more', href: deps.href('me/') }, T.askMore)),
      h('span', { class: 'g-actions', role: 'group', 'aria-label': T.askLabel },
        h('button', { type: 'button', class: 'btn-ghost', id: 'g-strip-yes', onclick: () => answer(true, 'strip') }, T.yes),
        h('button', { type: 'button', class: 'btn-ghost', id: 'g-strip-no', onclick: () => answer(false, 'strip') }, T.no)));
  } else {
    const done = questsDone();
    const next = QUESTS.find((q) => !mem.quests[q.id]);
    const text = `新手任務 ${done}／${QUESTS.length}，下一步：${next.short}`;
    const toCards = next.id === 'q3';
    const href = deps.href('me/') + (toCards && !deps.SPA ? '#cards' : '');
    if (el.dataset.mode !== 'task') {
      el.replaceChildren(
        dots(0, QUESTS.length, 'g-strip-dots'),
        h('span', { class: 'g-strip-text', id: 'g-strip-text' }),
        h('span', { class: 'g-strip-more' },
          h('a', { id: 'g-strip-link', href, onclick: () => { wantCards = byId('g-strip-link')?.dataset.cards === '1'; } }, '看我的羅盤'),
          h('button', { type: 'button', class: 'btn-ghost', id: 'g-strip-off', onclick: () => {
            const inside = el.contains(document.activeElement);
            const text = pause() ? T.paused : T.cantSaveNo;
            refreshEntry();
            renderStrip();
            confirmToast(text, inside);
          } }, '不用了')));
    }
    const span = byId('g-strip-text'), link = byId('g-strip-link');
    [...byId('g-strip-dots').children].forEach((d, i) => d.classList.toggle('is-done', i < done));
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
    h('p', { id: 'me-ask-text' }, T.ask(hasGeo)),
    hasProgress(mem) && h('p', { class: 'muted' }, T.memNote),
    h('div', { class: 'g-actions', role: 'group', 'aria-label': T.askLabel },
      h('button', { type: 'button', class: 'btn-ghost', id: 'me-ask-yes', onclick: () => answer(true, 'me') }, T.yes),
      h('button', { type: 'button', class: 'btn-ghost', id: 'me-ask-no', onclick: () => answer(false, 'me') }, T.no)),
  ];
}
function levelSection() {
  const sec = h('section', { id: 'me-level', 'aria-labelledby': 'me-level-h' }, h('h2', { id: 'me-level-h', tabindex: '-1' }, '等級'));
  if (mem.readonly) sec.append(h('p', { class: 'hint' }, T.readonly));
  else if (broken) sec.append(h('p', { class: 'hint', id: 'me-broken' }, T.broken));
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
/**
 * 羅盤圖：八個方位各一片扇形（北在上），每片分內外兩圈——內圈是「查過」、外圈是「看過條件」，亮起來的才填色；中間的圓是「中心」那一區，一樣分內外。
 * 只是下面那份清單的圖像版（資訊相同），所以整張圖是一個 role=img、名稱寫總數；顏色與線條都由樣式表的類別決定。
 */
function compass() {
  const C = 120, R0 = 30, R1 = 60, R2 = 90;
  const at = (r, deg) => { const a = (deg - 90) * Math.PI / 180; return `${(C + r * Math.cos(a)).toFixed(1)} ${(C + r * Math.sin(a)).toFixed(1)}`; };
  // 一段環形（從 a0 到 a1 度、半徑 r0 到 r1）；每片之間留 3 度的縫
  const ring = (r0, r1, a0, a1) => `M${at(r0, a0)} L${at(r1, a0)} A${r1} ${r1} 0 0 1 ${at(r1, a1)} L${at(r0, a1)} A${r0} ${r0} 0 0 0 ${at(r0, a0)} Z`;
  const outer = ROSE.filter((z) => z.cats);
  const parts = [];
  outer.forEach((z, i) => {
    const mid = i * 45;
    const v = mem.rose[z.key];
    parts.push(
      svg('path', { class: v & 1 ? 'g-cmp-seg is-on' : 'g-cmp-seg', d: ring(R0 + 2, R1 - 1, mid - 21, mid + 21), 'data-zone': z.key, 'data-tier': 'looked' }),
      svg('path', { class: v & 2 ? 'g-cmp-seg g-cmp-out is-on' : 'g-cmp-seg g-cmp-out', d: ring(R1 + 1, R2, mid - 21, mid + 21), 'data-zone': z.key, 'data-tier': 'cond' }),
      svg('text', { class: 'g-cmp-dir', x: at(R2 + 14, mid).split(' ')[0], y: at(R2 + 14, mid).split(' ')[1], 'text-anchor': 'middle', 'dominant-baseline': 'central' }, z.dir));
  });
  const c = mem.rose.C;
  parts.push(
    svg('circle', { class: c & 2 ? 'g-cmp-seg g-cmp-out is-on' : 'g-cmp-seg g-cmp-out', cx: C, cy: C, r: R0 - 2, 'data-zone': 'C', 'data-tier': 'cond' }),
    svg('circle', { class: c & 1 ? 'g-cmp-seg is-on' : 'g-cmp-seg', cx: C, cy: C, r: 15, 'data-zone': 'C', 'data-tier': 'looked' }));
  const looked = ROSE.filter((z) => mem.rose[z.key] & 1).length;
  const cond = ROSE.filter((z) => mem.rose[z.key] & 2).length;
  return h('div', { class: 'g-cmp' },
    svg('svg', { id: 'me-compass', class: 'g-cmp-svg', viewBox: '0 0 240 240', role: 'img', 'aria-label': `羅盤圖：${ROSE.length} 區裡查過 ${looked} 區、看過條件 ${cond} 區。各區的狀態在下面的清單。`, focusable: 'false' }, parts),
    h('p', { class: 'g-cmp-key small' },
      h('span', {}, h('i', { class: 'g-cmp-swatch' }), '內圈：查過'),
      h('span', {}, h('i', { class: 'g-cmp-swatch g-cmp-out' }), '外圈：看過條件'),
      h('span', {}, '中間的圓：其他類別')));
}
function roseSection() {
  const state = (v) => (v === 3 ? '已查過，也看過條件' : v === 1 ? '已查過' : v === 2 ? '看過條件，還沒查過排行' : '還沒查過');
  return h('section', { id: 'me-rose', 'aria-labelledby': 'me-rose-h' },
    h('h2', { id: 'me-rose-h' }, '羅盤方位'),
    compass(),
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
  const live = mem.on && !mem.readonly && !muted && !broken;
  renderMe({ focus: 'me-cards-h', sayAt: 'me-cards-h', say: !live ? T.noCardOff : consented ? T.noCardSaved : T.noCardMem });
}
function cardsSection() {
  const sec = h('section', { id: 'cards', 'aria-labelledby': 'me-cards-h' }, h('h2', { id: 'me-cards-h', tabindex: '-1' }, '我的卡'));
  const ids = [...deps.owned].filter((x) => typeof x === 'string');
  const cardsLink = (id) => h('a', { class: 'g-opt', id, href: deps.href('cards/') }, T.toCards);
  if (!ids.length) {
    const noted = mem.flags.noCard && mem.on && !mem.readonly && !muted && !broken;
    if (noted) {
      // 剛按完的那一下，同一句話已經在正上方的播報裡（role=status）：這裡不重複；之後再進這一頁才由這一段說明
      const text = consented ? T.noCardSaved : T.noCardMem;
      const echoed = !!ui.said && ui.said.anchorId === 'me-cards-h' && ui.said.text === text;
      if (!echoed) sec.append(h('p', { id: 'me-nocard-note' }, text));
      sec.append(h('p', { class: 'g-pair' }, cardsLink('me-to-cards')));
    }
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
  syncEnding(sec);
  return sec;
}
/** 純資訊：勾選的卡裡 14 天內到期的回饋有幾筆（和卡片頁的到期標示同一個算法）。只動這一句，換日時單獨重算。 */
function syncEnding(sec) {
  const t = today();
  const ending = names.order.filter((id) => deps.owned.has(id)).reduce((n, id) => n + names.cards.get(id).rewards.filter((r) => validity(r, t) === 'ending').length, 0);
  const old = sec.querySelector('#me-ending');
  if (!ending) {
    const had = !!old && old.contains(document.activeElement);
    old?.remove();
    if (had) byId('me-cards-h')?.focus({ preventScroll: true }); // 焦點在這一句的連結上：放到這一區的標題
    return;
  }
  const text = `你勾選的卡有 ${ending} 筆回饋 14 天內到期，新一期內容請以官方公告為準。`;
  if (old) old.firstChild.textContent = text; // 連結留在原處，焦點不會掉
  else sec.append(h('p', { id: 'me-ending' }, text, h('a', { href: deps.href('deadlines/') }, '看到期清單')));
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
  if (sessKeys.includes(MUTE_KEY)) group('這個分頁的暫時註記', MUTE_KEY, line('你按過「清除所有資料」（或選了「不用」但這個瀏覽器存不下這個選擇），所以這次瀏覽不記錄、也不詢問。這個註記只在這個分頁有效，關掉分頁就消失。'));
  if (sessKeys.includes(ASKED_KEY)) group('這個分頁的暫時註記：已經問過', ASKED_KEY, line('畫面下方的通知已經問過你要不要記錄，你沒有回答（或按了「先收起」），所以這個分頁不會再跳出那則詢問；首頁與這一頁上方的詢問還在。只記了「問過了」這件事，沒有任何查詢內容；關掉分頁就消失。'));
  if (broken) group('儲存狀態', '', line(T.broken));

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
    if (!accept()) {
      refreshEntry();
      renderStrip();
      renderMe(broken ? { focus: 'me-on', sayAt: 'me-on-row', say: T.cantSave } : { focus: 'me-on' });
      return;
    }
    cancelAsk();
    refreshEntry();
    renderStrip();
    renderMe({ focus: 'me-on', sayAt: 'me-on-row', say: T.saidYes });
  });
  const turnOff = (fn, text) => () => {
    ui.pendingOff = false;
    const done = fn();
    refreshEntry();
    renderStrip();
    renderMe({ focus: 'me-on', sayAt: 'me-on-row', say: done ? text : T.cantSaveNo });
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
  if (opts.say) ui.said = { anchorId: opts.sayAt, text: opts.say }; // 先記著：畫各區塊時要知道哪一句已經在播報裡，不重複顯示
  ui.status?.remove();
  app.replaceChildren(h('div', { class: 'g-me' },
    levelSection(), on && questsSection(), on && roseSection(), on && badgesSection(), cardsSection(), settingsSection(open)));
  if (mem.fresh.length && !mem.readonly) {
    mem = { ...mem, fresh: [] };
    if (consented && !broken) save();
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
export function init(deps) {
  if (ready) return;
  keep(deps);
  cfgOff = document.body.dataset.game === 'off';
  hasGeo = document.body.dataset.geo === '1';
  load();
  initToast();
  for (const t of EVENTS) document.addEventListener(`luopan:${t}`, (e) => onEvent(t, e.detail));
  // 別的分頁改了這個鍵（或整個清掉）：跟上，畫面也重畫
  addEventListener('storage', (e) => {
    if (e.key !== null && e.key !== KEY) return;
    try {
      if (!sync()) return;
      // 已經在別的分頁回答了：這個分頁開著的詢問收起來（不然按它的「好」會把另一邊剛選的「不用」改回去），排著的也取消
      if (consented || muted) cancelAsk();
      if (!recording()) notes.pending = [];
      refreshEntry();
      renderStrip();
      renderMe();
    } catch (err) { console.error(err); }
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

/** 頁面開著換了日期（由 app.js 呼叫）：「我的羅盤」頁只更新到期筆數那一句，不整頁重畫——焦點、展開的區塊與進行到一半的確認都留著。 */
export function dayChanged() {
  const sec = ready && byId('me-app') && byId('cards');
  if (sec && deps.owned.size && names.state === 'ready') syncEnding(sec); // 名稱還在載入時，載完會依當天日期重畫
}
