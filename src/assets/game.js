// 省錢羅盤｜「我的羅盤」的規則（純函式：不碰 document、localStorage、網路）。
// 階段 0 的空殼：匯出的名稱與簽章是最終版，規則與資料由遊戲化線實作（規格 4.11）。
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
/** 等級門檻與稱號：[經驗值下限, 稱號]。 */
export const LEVELS = [[0, '新手上路'], [30, '先查再付'], [80, '條件看得懂'], [150, '精打細算'], [250, '比較熟手'], [380, '省錢達人'], [540, '羅盤領航員'], [740, '掌舵人']];
/** 羅盤方位（空殼：資料由遊戲化線填）。 */
export const ROSE = [];
/** 新手任務；每項有 text（「我的羅盤」頁用）與 short（首頁任務條用）（空殼）。 */
export const QUESTS = [];
/** 徽章；每個有 test(state) 與 progress(state) → [目前, 目標]（空殼）。 */
export const BADGES = [];

/** 全新的狀態（格式見規格 3.9 的 luopan.game）。 */
export function defaults(today) {
  return {
    v: VERSION, on: true, notice: 0, since: today, xp: 0,
    day: { d: today, n: { query: 0, cond: 0, compare: 0 }, seen: [] },
    stats: { q: 0, days: 0, cond: 0, cmp: 0 },
    rose: { N: 0, NE: 0, E: 0, SE: 0, S: 0, SW: 0, W: 0, NW: 0, C: 0 },
    badges: {}, quests: {}, flags: {}, onboard: 'open', fresh: [],
  };
}

/** 清洗 localStorage 讀出來的內容（可能被改壞或是舊格式）；載入時就做換日清除。空殼：一律回傳全新的狀態。 */
export function sanitize(raw, today) {
  return defaults(today);
}

/** 經驗值對應的等級：{ level, title, floor, next }；最高級時 next 是 null。 */
export function levelOf(xp) {
  const x = Number.isFinite(xp) && xp > 0 ? xp : 0;
  let i = 0;
  while (i + 1 < LEVELS.length && x >= LEVELS[i + 1][0]) i++;
  return { level: i + 1, title: LEVELS[i][1], floor: LEVELS[i][0], next: i + 1 < LEVELS.length ? LEVELS[i + 1][0] : null };
}

/** 類別 id → 方位鍵；空字串回 null。空殼：一律回 null。 */
export function zoneOf(cat) {
  return null;
}

/**
 * 依一個事件計分。ev：{ type, ch, cat, owner, auto, hasCap, size }；type 是 query、compare、cond、place、owned、nocard 之一。
 * 回傳 { state, gained, unlocked: [{ kind: 'level'|'badge'|'quest'|'rose', id }] }。空殼：不計分。
 */
export function award(state, ev, today) {
  return { state, gained: 0, unlocked: [] };
}

/** 「看看存了什麼」用：把狀態轉成白話的條列（純資料，不含 HTML）。names：把通路與卡片 id 換成名稱用的對照（形狀由遊戲化線決定）。空殼：空清單。 */
export function describe(state, names) {
  return [];
}
