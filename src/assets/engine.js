// 省錢羅盤｜回饋試算引擎（建置腳本與瀏覽器共用的純函式，無外部相依）

export const DAY = 86400000;

/** 以台灣時區取得今天的 YYYY-MM-DD。 */
export function todayTaipei(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / DAY);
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

/** 建立通路索引：id → 通路或類別，並附上回退類別鏈。 */
export function buildIndex(channelsDoc) {
  const cats = new Map(channelsDoc.categories.map((c) => [c.id, c]));
  const byId = new Map();
  for (const c of channelsDoc.categories) byId.set(c.id, { ...c, isCategory: true, chain: [c.id, ...(c.fallback || [])] });
  for (const c of channelsDoc.channels) {
    const cat = cats.get(c.category);
    byId.set(c.id, { ...c, isCategory: false, chain: [c.id, c.category, ...((cat && cat.fallback) || [])] });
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

/** 估算單筆消費的回饋金額（元或等值點數）。 */
export function estimate(reward, amount) {
  const rate = reward.rate / 100;
  const base = (reward.baseRate ?? 0) / 100;
  if (reward.minSpend && amount < reward.minSpend) {
    return { value: 0, effective: 0, capped: false, belowMin: true };
  }
  let value = amount * rate;
  let capped = false;
  const cap = reward.cap || { type: 'unknown' };
  if (cap.type === 'reward' && typeof cap.amount === 'number' && value > cap.amount) {
    // 加碼部分達上限後，超出的消費只剩基本回饋
    const spendAtCap = cap.amount / rate;
    value = cap.amount + Math.max(0, amount - spendAtCap) * base;
    capped = true;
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
 * 回傳陣列：{ owner, reward, level, est, status, alternatives[] }，由高到低。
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
      if (!isLive(reward, today)) continue;
      if (!includeNew && reward.audience === 'new') continue;
      if (noCondition && reward.audience === 'condition') continue;
      const est = estimate(reward, amount);
      cands.push({ owner, reward, level, est, status: validity(reward, today) });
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

/** 活存利息試算：依級距計算一年利息（稅前、單利估算）。 */
export function accountInterest(account, balance, today, { includeNew = true } = {}) {
  const live = (account.tiers || []).filter((t) => isLive(t, today) && (includeNew || t.audience !== 'new'));
  if (!live.length || !(balance > 0)) return { interest: 0, effective: 0 };
  // 短期優惠（durationMonths）只計入優惠月數，其餘月份改用沒有月數限制的級距
  let total = 0;
  for (let m = 1; m <= 12; m++) {
    total += annualByTiers(live.filter((t) => !t.durationMonths || m <= t.durationMonths), balance) / 12;
  }
  const interest = Math.round(total);
  return { interest, effective: Math.round((total / balance) * 10000) / 100 };
}

function annualByTiers(tiers, balance) {
  if (!tiers.length) return 0;
  // 同一金額區間取最高利率
  const points = new Set([0, balance]);
  for (const t of tiers) { points.add(Math.min(t.from, balance)); if (t.upTo != null) points.add(Math.min(t.upTo, balance)); }
  const xs = [...points].sort((a, b) => a - b);
  let interest = 0;
  for (let i = 0; i < xs.length - 1; i++) {
    const lo = xs[i], hi = xs[i + 1];
    if (hi <= lo) continue;
    let best = null;
    for (const t of tiers) {
      // 級距起點常寫成 100001（十萬零一元起），以 from-1 容許這種寫法
      if (Math.max(0, t.from - 1) <= lo && (t.upTo == null || t.upTo >= hi)) if (!best || t.rate > best.rate) best = t;
    }
    if (best) interest += (hi - lo) * best.rate / 100;
  }
  return interest;
}

/** 帳戶的最高現行年利率（供排序）。 */
export function headlineRate(account, today, { includeNew = true } = {}) {
  let best = 0;
  for (const t of account.tiers || []) {
    if (!isLive(t, today)) continue;
    if (!includeNew && t.audience === 'new') continue;
    if (t.rate > best) best = t.rate;
  }
  return best;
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

/** 通路搜尋：名稱與別名的不分大小寫子字串比對。 */
export function searchChannels(index, q) {
  const s = q.trim().toLowerCase();
  const all = [...index.values()];
  if (!s) return all;
  return all.filter((c) => [c.name, ...(c.aliases || [])].some((t) => t.toLowerCase().includes(s)));
}
