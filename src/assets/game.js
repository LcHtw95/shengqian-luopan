// 省錢羅盤｜「我的羅盤」的規則（純函式：不碰 document、localStorage、網路）。
// 規則寫成資料（ACTIONS、ONCE、LEVELS、ROSE、QUESTS、BADGES），引擎只有 sanitize() 與 award()。
//
// 硬規則（要改必須先經站主與法遵檢視）：
// 1. 經驗值、等級、徽章永遠不得兌換任何有價物；不辦抽獎；不做排行榜與分享；不與任何機構合作發放。
// 2. 只計「消費前先查、看條件、換條件比較、整理自己的卡」。不計：消費金額、省下多少、持卡張數、去過幾家店或幾個行政區、
//    允許定位、連續天數、每日報到、點擊任何外部連結（包含官方來源）。
// 3. award() 的輸入沒有金額、座標、定位狀態；多傳了也不讀、不存。
// 4. 文案不得出現催促字眼，清單見 scripts/check-dist.mjs 的 URGENCY_WORDS。
// 5. 經驗值、等級、徽章不會減少；沒有任何因為沒來或資料消失而受罰的機制。

export const VERSION = 1;
/** 可重複的行為：每次的經驗值與每日上限。 */
export const ACTIONS = {
  query: { xp: 2, cap: 5 },
  cond: { xp: 2, cap: 5 },
  compare: { xp: 2, cap: 3 },
};
/** 一次性的經驗值：每項新手任務、羅盤每個新點亮的位元。 */
export const ONCE = { quest: 10, rose: 5 };
/**
 * 等級門檻與稱號：[經驗值下限, 稱號]。
 * 稱號只描述「查、看條件、比較」這些有計入的行為；系統量不到省了多少、理財能力好不好，所以不用「達人」「精打細算」這類評價使用者的字眼。
 */
export const LEVELS = [[0, '新手上路'], [30, '先查再付'], [80, '條件看得懂'], [150, '查得仔細'], [250, '比較熟手'], [380, '查詢熟手'], [540, '羅盤領航員'], [740, '掌舵人']];

/**
 * 羅盤方位：每區兩個位元——1 是查過這個類別的任一通路，2 是看過這個類別某筆回饋的條件。
 * cats 是對應的類別 id；null 表示「其餘所有類別」。沒有「在這個類別消費過」這一環。
 */
export const ROSE = [
  { key: 'N', dir: '北', label: '超商', cats: ['cat-convenience'] },
  { key: 'NE', dir: '東北', label: '超市量販', cats: ['cat-supermarket'] },
  { key: 'E', dir: '東', label: '藥妝', cats: ['cat-drugstore'] },
  { key: 'SE', dir: '東南', label: '百貨購物中心', cats: ['cat-department'] },
  { key: 'S', dir: '南', label: '餐飲', cats: ['cat-dining'] },
  { key: 'SW', dir: '西南', label: '交通', cats: ['cat-transport'] },
  { key: 'W', dir: '西', label: '加油充電', cats: ['cat-fuel'] },
  { key: 'NW', dir: '西北', label: '居家與娛樂', cats: ['cat-home', 'cat-entertainment'] },
  { key: 'C', dir: '中心', label: '其他類別（網購、外送、訂閱、旅遊、繳費等）', cats: null },
];
const ZONE_OF_CAT = new Map(ROSE.flatMap((z) => (z.cats || []).map((c) => [c, z.key])));
const OUTER = ROSE.filter((z) => z.cats).map((z) => z.key); // 八個方位；中心不算

/**
 * 新手任務（各 ONCE.quest）。text 給「我的羅盤」頁，short 給首頁任務條（任務條不在「我的羅盤」頁，所以 short 不能寫「這一頁」）。
 * test(state, ev)：這次事件處理完之後算不算完成。沒有任何一項需要定位、地圖、消費或點外部連結。
 */
export const QUESTS = [
  { id: 'q1', text: '查一個你常去的通路', short: '查一個你常去的通路',
    test: (s, ev) => (ev.type === 'query' && !ev.auto) || ev.type === 'place' },
  { id: 'q2', text: '打開一張結果卡的「條件、官方來源與查核日」，看看門檻、上限與資料是哪一天核對的', short: '打開一張結果卡的條件',
    test: (s, ev) => ev.type === 'cond' },
  { id: 'q3', text: '告訴羅盤你有哪些卡：到信用卡頁勾選，或在這一頁選「我目前沒有信用卡，或先不設定」', short: '告訴羅盤你有哪些卡，沒有也可以',
    test: (s) => !!(s.flags.wallet || s.flags.noCard) },
  { id: 'q4', text: '換個金額或篩選條件，再比一次', short: '換個金額或篩選條件再比一次',
    test: (s, ev) => ev.type === 'compare' },
  { id: 'q5', text: '再打開另一張卡（或另一個通路）的條件，比一比兩邊的門檻與上限', short: '再看另一張卡的條件，比一比',
    test: (s) => s.stats.cond >= 2 },
];

const upTo = (n, goal) => [Math.min(n, goal), goal];
/**
 * 徽章（不另外給經驗值）。條件全部公開：cond 是畫面上原樣顯示的文字，沒有隱藏徽章。
 * test(state) 判斷是否取得；progress(state) → [目前, 目標]。geo 為真的只在有店點資料的建置顯示。
 */
export const BADGES = [
  { id: 'first-query', name: '初次啟航', cond: '第一次查通路排行',
    test: (s) => s.stats.q >= 1, progress: (s) => upTo(s.stats.q, 1) },
  { id: 'days-7', name: '先查再付 7 天', cond: '累計 7 個有查詢的日子，不必連續，也不必天天來',
    test: (s) => s.stats.days >= 7, progress: (s) => upTo(s.stats.days, 7) },
  { id: 'days-14', name: '先查再付 14 天', cond: '累計 14 個有查詢的日子，不必連續，也不必天天來',
    test: (s) => s.stats.days >= 14, progress: (s) => upTo(s.stats.days, 14) },
  { id: 'cond-10', name: '條款閱讀者', cond: '累計展開 10 筆回饋的條件',
    test: (s) => s.stats.cond >= 10, progress: (s) => upTo(s.stats.cond, 10) },
  { id: 'compare-10', name: '貨比三家', cond: '累計 10 次換金額或篩選條件重新比較',
    test: (s) => s.stats.cmp >= 10, progress: (s) => upTo(s.stats.cmp, 10) },
  { id: 'wallet-set', name: '知道自己手上有什麼', cond: '勾選過自己有的卡，或選了「我目前沒有信用卡，或先不設定」',
    test: (s) => !!(s.flags.wallet || s.flags.noCard), progress: (s) => upTo(s.flags.wallet || s.flags.noCard ? 1 : 0, 1) },
  { id: 'rose-8', name: '八方通', cond: '羅盤的八個方位都查過',
    test: (s) => OUTER.every((k) => s.rose[k] & 1), progress: (s) => upTo(OUTER.filter((k) => s.rose[k] & 1).length, OUTER.length) },
  { id: 'cap-known', name: '上限心裡有數', cond: '展開過一筆有回饋上限的條件',
    test: (s) => !!s.flags.capKnown, progress: (s) => upTo(s.flags.capKnown ? 1 : 0, 1) },
  { id: 'nearby-first', name: '附近也先查', cond: '在「附近的實體通路」點開一個通路。選地區或用示範也算，不需要提供位置', geo: true,
    test: (s) => !!s.flags.nearby, progress: (s) => upTo(s.flags.nearby ? 1 : 0, 1) },
];

// ----- 狀態的格式與清洗 -----
const XP_MAX = 1000000;
const COUNT_MAX = 1000000;
const SEEN_MAX = 40;
const FRESH_MAX = 20;
const ID_RE = /^[a-z0-9-]{1,38}$/; // 通路、類別、卡與支付工具的 id；兩個 id 加前綴組成的去重鍵不超過 80 字
const SEEN_RE = /^(?:[qm]:[a-z0-9-]{1,38}|c:[a-z0-9-]{1,38}:[a-z0-9-]{1,38})$/;
const FRESH_RE = /^(?:level|badge|quest|rose):[A-Za-z0-9-]{1,40}$/;
const DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const FLAGS = ['nearby', 'capKnown', 'wallet', 'noCard'];
const STATS = ['q', 'days', 'cond', 'cmp'];
const STAT_OF = { query: 'q', cond: 'cond', compare: 'cmp' };
const TYPES = new Set(['query', 'compare', 'cond', 'place', 'owned', 'nocard']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isDate = (v) => typeof v === 'string' && DATE_RE.test(v);
const idOf = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : '');
const count = (v, max = COUNT_MAX) => (Number.isInteger(v) && v >= 0 && v <= max ? v : 0);
const emptyDay = (today) => ({ d: today, n: { query: 0, cond: 0, compare: 0 }, seen: [] });

/** 全新的狀態（格式見規格 3.9 的 luopan.game）。 */
export function defaults(today) {
  return {
    v: VERSION, on: true, notice: 0, since: today, xp: 0,
    day: emptyDay(today),
    stats: { q: 0, days: 0, cond: 0, cmp: 0 },
    rose: { N: 0, NE: 0, E: 0, SE: 0, S: 0, SW: 0, W: 0, NW: 0, C: 0 },
    badges: {}, quests: {},
    flags: { nearby: 0, capKnown: 0, wallet: 0, noCard: 0 },
    onboard: 'open', fresh: [],
  };
}

/** 將來改格式時在這裡加：{ 1: (舊狀態) => 第 2 版的狀態, … }，sanitize() 會依序套用到目前的版本。 */
const MIGRATIONS = {};

/** 日期對照表（徽章、任務）：只留認得的 id 與合格的日期。 */
function dated(raw, list) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const { id } of list) if (own(raw, id) && isDate(raw[id])) out[id] = raw[id];
  return out;
}

/**
 * 清洗 localStorage 讀出來的內容（可能被改壞、被塞進奇怪的東西，或是別的版本）。一律回傳合法的完整狀態，不拋錯。
 * - 不是物件、v 不是正整數：全新的預設狀態（on:true、notice:0）。
 * - v 比這支程式新（使用者拿到舊的快取程式）：預設狀態加 on:false、readonly:true；呼叫端這次瀏覽不記錄，也不寫回。
 * - v 認得：只留白名單欄位，型別或範圍不對的欄位各自回到預設。
 * - 換日清除在這裡就做：day.d 不是今天，就換成今天的空紀錄（當天查過什麼的清單不留到隔天之後）。
 */
export function sanitize(raw, today) {
  const s = defaults(today);
  if (!isObj(raw) || !Number.isInteger(raw.v) || raw.v < 1) return s;
  if (raw.v > VERSION) return { ...s, on: false, readonly: true };
  for (let v = raw.v; v < VERSION; v++) {
    raw = MIGRATIONS[v] ? MIGRATIONS[v](raw) : null;
    if (!isObj(raw)) return s;
  }
  // 「回應過告知」要有合格的 on 才算數；沒回應過的狀態一律是預設的 on:true（要不要記由呼叫端先問）
  s.notice = raw.notice === 1 && typeof raw.on === 'boolean' ? 1 : 0;
  s.on = s.notice === 1 ? raw.on : true;
  if (isDate(raw.since)) s.since = raw.since;
  s.xp = count(raw.xp, XP_MAX);
  if (isObj(raw.day) && raw.day.d === today) {
    const n = isObj(raw.day.n) ? raw.day.n : {};
    for (const k of Object.keys(ACTIONS)) s.day.n[k] = count(n[k], 1000);
    if (Array.isArray(raw.day.seen)) {
      for (const k of raw.day.seen) {
        if (s.day.seen.length >= SEEN_MAX) break;
        if (typeof k === 'string' && SEEN_RE.test(k) && !s.day.seen.includes(k)) s.day.seen.push(k);
      }
    }
  }
  if (isObj(raw.stats)) for (const k of STATS) s.stats[k] = count(raw.stats[k]);
  if (isObj(raw.rose)) for (const z of ROSE) s.rose[z.key] = count(raw.rose[z.key], 3);
  s.badges = dated(raw.badges, BADGES);
  s.quests = dated(raw.quests, QUESTS);
  if (isObj(raw.flags)) for (const k of FLAGS) s.flags[k] = raw.flags[k] === 1 || raw.flags[k] === true ? 1 : 0;
  s.onboard = QUESTS.every((q) => s.quests[q.id]) ? 'done' : 'open';
  if (Array.isArray(raw.fresh)) {
    for (const k of raw.fresh) {
      if (s.fresh.length >= FRESH_MAX) break;
      if (typeof k === 'string' && FRESH_RE.test(k) && !s.fresh.includes(k)) s.fresh.push(k);
    }
  }
  return s;
}

/** 經驗值對應的等級：{ level, title, floor, next }；最高級時 next 是 null。 */
export function levelOf(xp) {
  const x = Number.isFinite(xp) && xp > 0 ? xp : 0;
  let i = 0;
  while (i + 1 < LEVELS.length && x >= LEVELS[i + 1][0]) i++;
  return { level: i + 1, title: LEVELS[i][1], floor: LEVELS[i][0], next: i + 1 < LEVELS.length ? LEVELS[i + 1][0] : null };
}

/** 類別 id → 方位鍵；空字串或不像 id 的值回 null。表上沒列的類別都歸「中心」。 */
export function zoneOf(cat) {
  const id = idOf(cat);
  return id ? ZONE_OF_CAT.get(id) || 'C' : null;
}

/**
 * 依一個事件計分（純函式：不改傳入的 state）。
 * ev：{ type, ch, cat, owner, auto, hasCap, size }；type 是 query、compare、cond、place、owned、nocard 之一。
 * 其他欄位一律不讀、不存（金額、座標、定位狀態傳進來也一樣）。不認得的 type、讀不到通路的事件都不計。
 * 回傳 { state, gained, unlocked: [{ kind: 'level'|'badge'|'quest'|'rose', id }], changed }；
 * 沒有任何變動時 state 就是傳入的那一個物件、changed 是 false。等級的 id 是等級數字，其餘是各自的 id。
 */
export function award(state, ev, today) {
  const same = { state, gained: 0, unlocked: [], changed: false };
  if (!isObj(state) || !state.on || state.readonly) return same;
  if (!isObj(ev) || !TYPES.has(ev.type)) return same;
  const type = ev.type;
  const ch = idOf(ev.ch);
  const owner = idOf(ev.owner);
  if (type !== 'owned' && type !== 'nocard' && !ch) return same;
  if (type === 'cond' && !owner) return same;

  const s = sanitize(state, today); // 複本；頁面開著跨日的話，當天的紀錄在這裡換成今天的空紀錄
  // 「有沒有變動」的比較基準：同一份狀態用同一套清洗（鍵的順序、白名單都一樣），但日期留著傳進來的那一天——
  // 這樣跨日造成的重置算變動，而任務或徽章不是照規則表順序取得（清洗會把鍵排回表上的順序）不算。
  const before = JSON.stringify(sanitize(state, isObj(state.day) && isDate(state.day.d) ? state.day.d : today));
  const xpBefore = s.xp;
  const levelBefore = levelOf(s.xp).level;
  const unlocked = [];

  // 整理自己的卡、附近清單：只記「做過」，沒有可重複的經驗值
  if (type === 'place') s.flags.nearby = 1;
  if (type === 'owned' && Number.isFinite(ev.size) && ev.size > 0) s.flags.wallet = 1;
  if (type === 'nocard') s.flags.noCard = 1;

  // 可重複的行為：同一天同一個對象只算一次，而且各有每日上限；沒計分就不加統計
  const act = type === 'place' ? 'query' : type;
  const rule = own(ACTIONS, act) ? ACTIONS[act] : null;
  if (rule) {
    const key = act === 'query' ? `q:${ch}` : act === 'cond' ? `c:${ch}:${owner}` : `m:${ch}`;
    if (!s.day.seen.includes(key) && s.day.n[act] < rule.cap) {
      s.xp += rule.xp;
      if (act === 'query' && s.day.n.query === 0) s.stats.days++; // 有查詢的日子；不另外加分
      s.day.n[act]++;
      if (s.day.seen.length < SEEN_MAX) s.day.seen.push(key);
      s.stats[STAT_OF[act]]++;
    }
  }
  if (type === 'cond' && ev.hasCap === true) s.flags.capKnown = 1;

  // 羅盤方位：一輩子只點亮一次，不受每日上限與去重影響
  const zone = zoneOf(ev.cat);
  const bit = act === 'query' ? 1 : act === 'cond' ? 2 : 0;
  if (zone && bit && !(s.rose[zone] & bit)) {
    s.rose[zone] |= bit;
    s.xp += ONCE.rose;
    unlocked.push({ kind: 'rose', id: zone });
  }

  // 任務與徽章：也不受每日上限影響
  const seenEv = { type, auto: ev.auto === true };
  for (const q of QUESTS) {
    if (s.quests[q.id] || !q.test(s, seenEv)) continue;
    s.quests[q.id] = today;
    s.xp += ONCE.quest;
    unlocked.push({ kind: 'quest', id: q.id });
  }
  if (QUESTS.every((q) => s.quests[q.id])) s.onboard = 'done';
  for (const b of BADGES) {
    if (s.badges[b.id] || !b.test(s)) continue;
    s.badges[b.id] = today;
    unlocked.push({ kind: 'badge', id: b.id });
  }

  s.xp = Math.min(s.xp, XP_MAX);
  const level = levelOf(s.xp).level;
  if (level > levelBefore) unlocked.push({ kind: 'level', id: level });

  // 新取得的任務與徽章是加在最後面的：排回規則表的順序，存下來的內容才不會因為取得的先後而長得不一樣
  s.quests = dated(s.quests, QUESTS);
  s.badges = dated(s.badges, BADGES);
  if (JSON.stringify(s) === before) return same;
  return { state: s, gained: s.xp - xpBefore, unlocked, changed: true };
}

const lookup = (src, id) => {
  let v;
  if (typeof src === 'function') v = src(id);
  else if (src instanceof Map) v = src.get(id);
  else if (isObj(src) && own(src, id)) v = src[id];
  return typeof v === 'string' && v ? v : id;
};

const ymd = (d) => String(d).replace(/-/g, '/'); // 和站上其他地方的日期寫法一致（2026/12/24）
/**
 * 「看看存了什麼」用：把狀態轉成白話的條列（純資料，不含 HTML）。
 * names：{ channel, owner }，各是把 id 換成名稱的函式、Map 或物件（通路與類別／卡與支付工具）；查不到就顯示 id。
 * 回傳 [{ label, value, items? }]：items 是要逐項列出的字串。內容只來自 state，本來就沒有金額與座標。
 */
export function describe(state, names = {}) {
  const s = sanitize(state, isObj(state) && isObj(state.day) && isDate(state.day.d) ? state.day.d : '1970-01-01');
  const chName = (id) => lookup(names && names.channel, id);
  const ownerName = (id) => lookup(names && names.owner, id);
  const seen = { q: [], c: [], m: [] };
  for (const k of s.day.seen) {
    const [kind, ch, owner] = k.split(':');
    if (kind === 'c') seen.c.push(`${chName(ch)}的${ownerName(owner)}`); else seen[kind].push(chName(ch));
  }
  const lv = levelOf(s.xp);
  const zones = ROSE.filter((z) => s.rose[z.key]).map((z) => `${z.dir}（${z.label}）：${s.rose[z.key] & 1 ? '已查過' : '還沒查過'}${s.rose[z.key] & 2 ? '，看過條件' : ''}`);
  const flagText = { wallet: '勾選過自己有的卡', noCard: '選過「我目前沒有信用卡，或先不設定」', nearby: '在「附近的實體通路」點開過通路', capKnown: '展開過一筆有回饋上限的條件' };
  const flags = FLAGS.filter((k) => s.flags[k]).map((k) => flagText[k]);
  const out = [
    { label: '記錄狀態', value: s.on ? '記錄中' : '不記錄（已暫停或關閉）' },
    { label: '開始記錄的日期', value: ymd(s.since) },
    { label: '經驗值與等級', value: `經驗值 ${s.xp}，等級 ${lv.level}（${lv.title}）` },
    { label: '累計次數', value: `查通路 ${s.stats.q} 次；有查詢的日子 ${s.stats.days} 天；展開條件 ${s.stats.cond} 筆；換金額或篩選條件重新比較 ${s.stats.cmp} 次` },
    { label: `當天（${ymd(s.day.d)}）已計入的次數`, value: `查通路 ${s.day.n.query} 次；展開條件 ${s.day.n.cond} 筆；重新比較 ${s.day.n.compare} 次` },
    { label: '今天查過的通路', value: seen.q.length ? '' : '沒有', items: seen.q },
    { label: '今天看過條件的卡', value: seen.c.length ? '' : '沒有', items: seen.c },
    { label: '今天換條件比較過的通路', value: seen.m.length ? '' : '沒有', items: seen.m },
    { label: '關於今天的清單', value: '上面三份清單只用來避免同一天重複計算；隔天以後再開啟本站時就會清掉，在那之前會留在瀏覽器裡。' },
    { label: '羅盤方位', value: zones.length ? '' : '還沒有點亮任何方位', items: zones },
    { label: '徽章', value: Object.keys(s.badges).length ? '' : '還沒有', items: BADGES.filter((b) => s.badges[b.id]).map((b) => `${b.name}（${ymd(s.badges[b.id])} 取得）`) },
    { label: '新手任務', value: Object.keys(s.quests).length ? '' : '還沒有完成的項目', items: QUESTS.filter((q) => s.quests[q.id]).map((q) => `${q.short}（${ymd(s.quests[q.id])} 完成）`) },
    { label: '註記', value: flags.length ? '' : '沒有', items: flags },
  ];
  if (s.fresh.length) out.push({ label: '還沒在「我的羅盤」看過的新項目', value: `${s.fresh.length} 項` });
  return out;
}
