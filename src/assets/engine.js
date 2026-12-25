// 省錢羅盤｜回饋試算引擎（建置腳本與瀏覽器共用的純函式，無外部相依）

export const DAY = 86400000;

/** 以台灣時區取得今天的 YYYY-MM-DD。 */
export function todayTaipei(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / DAY);
}

/** YYYY-MM-DD 加上 n 天。 */
export function addDays(date, n) {
  return new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
}

/** YYYY-MM-DD 加上 n 個月；目標月份沒有那一天時取該月最後一天（1/31 加 1 個月是 2 月底）。 */
export function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

/**
 * 有效期間狀態。
 * active：現行有效；ending：14 天內到期；upcoming：尚未生效；expired：已過期。
 */
export function validity(rec, today) {
  if (rec.validFrom && rec.validFrom > today) return 'upcoming';
  if (rec.validUntil && rec.validUntil < today) return 'expired';
  if (rec.validUntil && daysBetween(today, rec.validUntil) <= 14) return 'ending';
  return 'active';
}

export const isLive = (rec, today) => {
  const v = validity(rec, today);
  return v === 'active' || v === 'ending';
};

/** 申辦（或取得資格）的截止日已經過了：回饋可能還在發，但現在才申辦的人拿不到。沒有填 applyUntil 的一律算還沒截止。 */
export const applyClosed = (rec, today) => !!rec.applyUntil && rec.applyUntil < today;

/**
 * 建立通路索引：id → 通路或類別，並附上回退類別鏈。
 * payOnly 的通路只收指定的付款方式（例如好市多賣場只收現金與聯名卡），比對鏈只留它自己：
 * 沒有指名它的一般消費與類別回饋都不適用，所有用到排行的地方都從這裡得到同樣的結果。
 */
export function buildIndex(channelsDoc) {
  const cats = new Map(channelsDoc.categories.map((c) => [c.id, c]));
  const byId = new Map();
  for (const c of channelsDoc.categories) byId.set(c.id, { ...c, isCategory: true, chain: [c.id, ...(c.fallback || [])] });
  for (const c of channelsDoc.channels) {
    const cat = cats.get(c.category);
    byId.set(c.id, { ...c, isCategory: false, chain: c.payOnly ? [c.id] : [c.id, c.category, ...((cat && cat.fallback) || [])] });
  }
  return byId;
}

/**
 * 某筆回饋對某通路的比對層級：
 * 0＝指名該通路；1＝該通路所屬類別；2 以上＝回退類別（例如國內一般消費）；-1＝不適用。
 */
export function matchLevel(reward, target) {
  // 明確排除：條款寫明不適用此通路（或它所屬的整個類別）。回退類別（例如一般消費）被排除時也不適用。
  const ex = reward.excludeChannels;
  if (ex && ex.length && target.chain.some((id) => ex.includes(id))) return -1;
  let best = -1;
  target.chain.forEach((id, i) => {
    if (reward.channels.includes(id) && (best === -1 || i < best)) best = i;
  });
  return best;
}

/**
 * 估算單筆消費的回饋金額（元或等值點數）。
 * 回饋上限（cap.type = reward）分兩種：
 * - scope = bonus：上限只限加碼部分（rate − baseRate），基本回饋不受限。
 *   回饋＝金額×基本回饋率＋min(金額×加碼率, 上限)。每筆固定加碼的活動也用這種寫法（上限＝每筆加碼金額）。
 * - scope = total（或未填）：上限含基本回饋。先以總回饋率算到上限為止，超出的消費只剩基本回饋。
 */
export function estimate(reward, amount) {
  const rate = reward.rate / 100;
  const base = (reward.baseRate ?? 0) / 100;
  if (reward.minSpend && amount < reward.minSpend) {
    return { value: 0, effective: 0, capped: false, belowMin: true };
  }
  let value = amount * rate;
  let capped = false;
  const cap = reward.cap || { type: 'unknown' };
  if (cap.type === 'reward' && typeof cap.amount === 'number') {
    const bonusOnly = cap.scope === 'bonus' && reward.rate > (reward.baseRate ?? 0);
    // 以百分比相減再換算，避免 0.03 − 0.01 這類浮點誤差讓「剛好達上限」被判成超過
    const cappedPart = bonusOnly ? (amount * (reward.rate - (reward.baseRate ?? 0))) / 100 : value;
    if (cappedPart > cap.amount + 1e-9) {
      value = bonusOnly ? amount * base + cap.amount : cap.amount + (amount - cap.amount / rate) * base;
      capped = true;
    }
  } else if (cap.type === 'spend' && typeof cap.amount === 'number' && amount > cap.amount) {
    value = cap.amount * rate + (amount - cap.amount) * base;
    capped = true;
  }
  value = Math.round(value * 100) / 100;
  return { value, effective: amount > 0 ? Math.round((value / amount) * 10000) / 100 : reward.rate, capped, belowMin: false };
}

const CONF = { high: 0, medium: 1, low: 2 };

/**
 * 依通路與金額排出各卡（或各支付工具）的最佳回饋。
 * opts：{ today, amount, includeNew, owned(Set|null), includeUpcoming }
 * 申辦期限已過的回饋（applyClosed）不列，includeNew 也一樣：現在才申辦的人拿不到。
 * 回傳陣列：{ owner, reward, level, matchedId, est, status, alternatives[] }，由高到低。
 */
export function rank(owners, target, opts) {
  const { today, amount = 1000, includeNew = false, owned = null, noCondition = false } = opts;
  const out = [];
  for (const owner of owners) {
    if (owned && owned.size && !owned.has(owner.id)) continue;
    const cands = [];
    for (const reward of owner.rewards || []) {
      const level = matchLevel(reward, target);
      if (level < 0) continue;
      if (!isLive(reward, today) || applyClosed(reward, today)) continue;
      if (!includeNew && reward.audience === 'new') continue;
      if (noCondition && reward.audience === 'condition') continue;
      const est = estimate(reward, amount);
      // matchedId：實際命中的通路或類別 id（顯示「指名此通路／某類別適用／一般消費回饋」用，不能只看回退鏈的位置）
      cands.push({ owner, reward, level, matchedId: target.chain[level], est, status: validity(reward, today) });
    }
    if (!cands.length) continue;
    cands.sort(compare);
    const [best, ...alternatives] = cands;
    out.push({ ...best, alternatives });
  }
  out.sort(compare);
  return out;
}

function compare(a, b) {
  // 待確認（low）的資料不當首選：先比信心是否為 low，再比回饋金額
  const la = a.reward.source?.confidence === 'low' ? 1 : 0;
  const lb = b.reward.source?.confidence === 'low' ? 1 : 0;
  if (la !== lb) return la - lb;
  if (b.est.value !== a.est.value) return b.est.value - a.est.value;
  if (a.level !== b.level) return a.level - b.level;
  const ca = CONF[a.reward.source?.confidence] ?? 1;
  const cb = CONF[b.reward.source?.confidence] ?? 1;
  if (ca !== cb) return ca - cb;
  return (a.reward.requirements?.length || 0) - (b.reward.requirements?.length || 0);
}

/** 這些卡（gone，通常是優惠已全數到期的）裡，和這個通路有關的：payOnly 的通路只留回饋曾經指名它的卡，其他卡本來就不能用，不說成等新一期。 */
export const goneAt = (gone, target) => (target?.payOnly ? gone.filter((c) => [...(c.rewards || []), ...(c.expired || [])].some((r) => (r.channels || []).includes(target.id))) : gone);

/** 收錄的回饋全數到期的卡（沒有任何一筆現行或已公告的回饋）。 */
export const allExpired = (card, today) => !(card.rewards || []).some((r) => validity(r, today) !== 'expired');

/**
 * 這張卡在 day 當天已到期、又沒有收錄到接續的回饋（卡片頁的清單、信用卡列表的標示、換期提醒的張數都用這一個判斷）。
 * 接續＝到期日更晚、適用同一個通路（或它直接所屬類別；payOnly 的通路不看類別）的另一筆。限新戶的不算接續一般回饋；
 * 待確認的資料只接續適用對象相同的回饋，不拿來頂替沒有門檻的基本回饋。
 * 沒有門檻的一般消費回饋，只有同樣沒有門檻的才算接續；以類別接續時，條款排除的通路不算。
 * 一筆回饋的通路全部沒有接續，或一般消費沒有接續時才列；只少了其中幾個通路的是新一期改了內容，不說成「查核中」。
 * 過期的回饋有兩個來源：還留在 rewards 裡的（頁面是舊的），以及合併時剔除、記在 expired 的（重建過的）。
 */
export function lapsedRewards(card, index, day) {
  const all = [...(card.rewards || []), ...(card.expired || [])].filter((r) => Array.isArray(r.channels) && r.channels.length);
  const covers = (s, r, id) => (!s.validUntil || s.validUntil > r.validUntil) && (s.audience !== 'new' || r.audience === 'new')
    && (s.source?.confidence !== 'low' || s.audience === r.audience) && (id !== 'cat-general' || r.audience !== 'all' || s.audience === 'all')
    && (s.channels.includes(id) || (!index.get(id)?.payOnly && s.channels.includes(index.get(id)?.category) && !(s.excludeChannels || []).includes(id)));
  return all.filter((r) => r.validUntil && r.validUntil < day).filter((r) => {
    const open = r.channels.filter((id) => !all.some((s) => s !== r && covers(s, r, id)));
    return open.length === r.channels.length || open.includes('cat-general');
  });
}

/**
 * 換期提醒用的張數（建置、查詢器與附近清單共用，重建版與還沒重建的舊頁面才會算出同樣的數字）。
 * full：收錄的回饋全數到期的卡。
 * partial：還有其他回饋，但有過期的回饋沒有接續的卡（見 lapsedRewards），和信用卡列表標示「部分回饋已到期」的是同一批。
 * target：選填，提醒放在哪個通路的排行。payOnly 的通路只算指名它的回饋：其他卡、或同一張卡在別處的回饋到期，都不影響那裡的名次。
 */
export function pendingStats(cards, index, today, target = null) {
  let full = 0, partial = 0;
  for (const c of goneAt(cards, target)) {
    if (allExpired(c, today)) full++;
    else if (lapsedRewards(c, index, today).some((r) => !target?.payOnly || r.channels.includes(target.id))) partial++;
  }
  return { full, partial };
}

/**
 * 到期清單的一組（同一個到期日）在 today 要列出哪幾筆：現行而且 days 天內到期的。
 * spec 是建置時寫在 HTML 的「生效日|有沒有下一期」（逗號分隔）；回傳逐筆的 [{ on, next }]。
 */
export const windowItems = (until, spec, days, today) => spec.split(',').map((x) => {
  const [from, next] = x.split('|');
  return { on: isLive({ validFrom: from || null, validUntil: until }, today) && daysBetween(today, until) <= days, next: next === '1' };
});

/** 尚未生效但已公告的回饋（供「即將生效」區塊）。 */
export function upcoming(owners, target, today) {
  const out = [];
  for (const owner of owners) {
    for (const reward of owner.rewards || []) {
      if (matchLevel(reward, target) < 0) continue;
      if (validity(reward, today) === 'upcoming') out.push({ owner, reward });
    }
  }
  return out.sort((a, b) => b.reward.rate - a.reward.rate);
}

/**
 * 活存利息試算：今天存入、放滿一年的利息（稅前、單利估算），逐月計算。
 * - 一般級距只在自己的有效期間內計入：到期後不再計，已收錄的下一期級距從生效日起接續；
 *   月中到期或生效時，該月依天數比例拆開計算。
 * - 短期優惠（durationMonths）的 validUntil 是申請期限而非計息期限：今天申請得到就計入前 N 個月，不受 validUntil 截斷。
 * - 某段期間沒有任何收錄的利率時，那段期間不計息，並以 uncoveredFrom 回報最早的日期，供畫面註明。
 * - 存款超過所有級距涵蓋的額度時，超額部分不計息，並以 uncoveredAbove 回報從多少錢以上沒有收錄利率（各時段中最低的那個金額）；
 *   只有部分時段如此、或各時段的額度不同時，uncoveredPartial 是 true。整段期間都沒有利率的時段由 uncoveredFrom 說明，不算在這裡。
 * - 級距標了不同 group 的不能疊用（例如限新戶與限舊戶）：每一組和沒有標的級距合起來各算一次，取利息最高的一組；
 *   一樣高時取利率較高的，再一樣就取排在前面的。採用的組名放在 group；不用選（沒有標，或只剩一組）時是 null。
 * - 待確認的級距不計入（見 usableTiers）；只有待確認的級距可算時才用，這時 low 是 true。
 * 回傳 { interest, effective, uncoveredFrom, uncoveredAbove, uncoveredPartial, group, low }。
 */
export function accountInterest(account, balance, today, { includeNew = true } = {}) {
  const pool = usableTiers(account, today, includeNew);
  const groups = [...new Set(pool.map((t) => t.group).filter(Boolean))];
  let best = null;
  for (const group of groups.length > 1 ? groups : [null]) {
    const own = pool.filter((t) => inGroup(t, group));
    const x = { ...yearInterest(own, balance, today), group, top: topTier(own, today)?.rate ?? 0 };
    if (!best || x.interest > best.interest || (x.interest === best.interest && x.top > best.top)) best = x;
  }
  const { top, ...res } = best;
  return { ...res, low: pool.some((t) => isLive(t, today) && isLow(t)) };
}

const isLow = (t) => t.source?.confidence === 'low';
const inGroup = (t, group) => !group || !t.group || t.group === group;
/** 還沒到期、可以拿來試算的級距。和信用卡排行同一條規則：有其他現行級距時不用待確認的，只有待確認的可用時才用。 */
function usableTiers(account, today, includeNew) {
  const all = (account.tiers || []).filter((t) => validity(t, today) !== 'expired' && (includeNew || t.audience !== 'new'));
  const sure = all.filter((t) => !isLow(t));
  return sure.some((t) => isLive(t, today)) ? sure : all;
}
/** 現行級距中利率最高的（同利率取排在前面的）；沒有時回傳 null。 */
const topTier = (tiers, today) => tiers.filter((t) => isLive(t, today)).reduce((a, t) => (!a || t.rate > a.rate ? t : a), null);

/** 一組可以同時適用的級距，今天存入、放滿一年的利息。 */
function yearInterest(pool, balance, today) {
  const none = { interest: 0, effective: 0, uncoveredFrom: null, uncoveredAbove: null, uncoveredPartial: false };
  if (!pool.some((t) => isLive(t, today)) || !(balance > 0)) return none;
  const liveOn = (t, d) => !(t.validFrom && t.validFrom > d) && !(t.validUntil && t.validUntil < d);
  let total = 0;
  let uncoveredFrom = null;
  const tops = new Set(); // 各時段的額度上緣；null 代表那個時段整筆存款都有利率
  for (let m = 1; m <= 12; m++) {
    const start = addMonths(today, m - 1);
    const end = addMonths(today, m); // 這個月涵蓋 start（含）到 end（不含）
    const days = daysBetween(start, end);
    // 這個月內有級距生效或到期時，在那一天切開
    const cuts = new Set([start]);
    for (const t of pool) {
      if (t.durationMonths) continue;
      if (t.validFrom && t.validFrom > start && t.validFrom < end) cuts.add(t.validFrom);
      if (t.validUntil && t.validUntil >= start && addDays(t.validUntil, 1) < end) cuts.add(addDays(t.validUntil, 1));
    }
    const xs = [...cuts].sort();
    xs.forEach((d, i) => {
      const ok = pool.filter((t) => (t.durationMonths ? liveOn(t, today) && m <= t.durationMonths : liveOn(t, d)));
      if (!ok.length && !uncoveredFrom) uncoveredFrom = d;
      const year = annualByTiers(ok, balance);
      if (ok.length) tops.add(year.above);
      total += (year.interest / 12) * (daysBetween(d, xs[i + 1] || end) / days);
    });
  }
  const above = [...tops].filter((x) => x > 0);
  return {
    interest: Math.round(total), effective: Math.round((total / balance) * 10000) / 100, uncoveredFrom,
    uncoveredAbove: above.length ? Math.min(...above) : null, uncoveredPartial: above.length > 0 && tops.size > 1,
  };
}

/** 一年的利息，以及最上面沒有級距涵蓋的那一段從多少錢開始（above；整筆都涵蓋到時是 null）。 */
function annualByTiers(tiers, balance) {
  if (!tiers.length) return { interest: 0, above: null };
  // 同一金額區間取最高利率
  const points = new Set([0, balance]);
  for (const t of tiers) { points.add(Math.min(t.from, balance)); if (t.upTo != null) points.add(Math.min(t.upTo, balance)); }
  const xs = [...points].sort((a, b) => a - b);
  let interest = 0;
  let above = null;
  for (let i = 0; i < xs.length - 1; i++) {
    const lo = xs[i], hi = xs[i + 1];
    if (hi <= lo) continue;
    let best = null;
    for (const t of tiers) {
      // 級距起點常寫成 100001（十萬零一元起），以 from-1 容許這種寫法
      if (Math.max(0, t.from - 1) <= lo && (t.upTo == null || t.upTo >= hi)) if (!best || t.rate > best.rate) best = t;
    }
    if (best) { interest += (hi - lo) * best.rate / 100; above = null; } else above ??= lo;
  }
  return { interest, above };
}

/**
 * 優利已到期、現在只剩沒有期限的牌告級距時，回傳最近一次到期的日期；其他情況回傳 null
 * （還有其他優利、或已收錄尚未生效的下一期時，都不算）。
 * 重建後過期級距已在合併時剔除，看 account.expired；頁面還沒重建時，看 tiers 裡已經過期的。
 */
export function endedPromoDate(account, today) {
  const tiers = account.tiers || [];
  const left = tiers.filter((t) => validity(t, today) !== 'expired');
  if (left.some((t) => t.validUntil || t.audience !== 'all' || !isLive(t, today))) return null;
  return [...tiers, ...(account.expired || [])].map((t) => t.validUntil).filter((d) => d && d < today).sort().pop() || null;
}

/** 帳戶現行利率最高的那一個級距；沒有現行級距時回傳 null。待確認的規則同試算；group 填試算採用的那一組，就不會挑到別組的利率。 */
export function headlineTier(account, today, { includeNew = true, group = null } = {}) {
  return topTier(usableTiers(account, today, includeNew).filter((t) => inGroup(t, group)), today);
}

/**
 * 帳戶列表一列要顯示的內容（建置與瀏覽器共用）：accountInterest 的結果，加上
 * tier（採用的那一組裡利率最高的級距）、ended（endedPromoDate）、omitted（因為待確認而沒有計入的現行級距中利率最高的，沒有就是 null）。
 */
export function accountView(account, balance, today, { includeNew = true } = {}) {
  const res = accountInterest(account, balance, today, { includeNew });
  const low = (account.tiers || []).filter((t) => isLow(t) && (includeNew || t.audience !== 'new'));
  return { ...res, tier: headlineTier(account, today, { includeNew, group: res.group }), ended: endedPromoDate(account, today), omitted: res.low ? null : topTier(low, today) };
}

/** 帳戶列表的排序（比較兩個 accountView）：待確認的不排在前面，再比利息、最高利率。 */
export function compareAccounts(a, b) {
  const zero = (x) => (x.interest > 0 ? 0 : 1);
  return zero(a) - zero(b) || (a.low ? 1 : 0) - (b.low ? 1 : 0) || b.interest - a.interest || (b.tier?.rate ?? 0) - (a.tier?.rate ?? 0);
}

/** 帳戶的最高現行年利率（供排序）。 */
export function headlineRate(account, today, opts = {}) {
  return headlineTier(account, today, opts)?.rate ?? 0;
}

export function fmtMoney(n) {
  return 'NT$' + Math.round(n).toLocaleString('en-US');
}
export function fmtRate(n) {
  return (Math.round(n * 100) / 100).toString() + '%';
}
export function fmtDate(d) {
  if (!d) return '官方未載明期限';
  const [y, m, dd] = d.split('-');
  return `${y}/${m}/${dd}`;
}

/**
 * 通路搜尋：名稱與別名的不分大小寫子字串比對，依相關程度排序
 * （名稱完全相同＞別名完全相同＞名稱開頭＞別名開頭＞名稱包含＞別名包含；同分維持原本順序）。
 * prefer(通路)：選填。相關程度相同時，回傳 true 的排前面（查詢器用來把查得到回饋的通路排在沒有資料的前面）。
 */
export function searchChannels(index, q, prefer = null) {
  const s = q.trim().toLowerCase();
  const all = [...index.values()];
  if (!s) return all;
  const score = (c) => {
    const name = c.name.toLowerCase();
    const aliases = (c.aliases || []).map((t) => t.toLowerCase());
    if (name === s) return 0;
    if (aliases.includes(s)) return 1;
    if (name.startsWith(s)) return 2;
    if (aliases.some((t) => t.startsWith(s))) return 3;
    if (name.includes(s)) return 4;
    if (aliases.some((t) => t.includes(s))) return 5;
    return -1;
  };
  return all
    .map((c, i) => ({ c, i, score: score(c) }))
    .filter((x) => x.score >= 0)
    .map((x) => ({ ...x, low: prefer && !prefer(x.c) ? 1 : 0 }))
    .sort((a, b) => a.score - b.score || a.low - b.low || a.i - b.i)
    .map((x) => x.c);
}
