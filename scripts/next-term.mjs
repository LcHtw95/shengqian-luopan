// 省錢羅盤｜到期清單用：逐筆判斷一筆快到期的回饋（或利率級距）有沒有收錄下一期（純函式，無外部相依）

/** 去掉 id 裡的期別（-2026、-2027h1、-2027q1…），同一個方案的前後期會得到同一個字串。 */
export const termlessId = (id) => String(id || '').replace(/-20\d\d(?:[hq]\d)?(?=-|$)/g, '');

const scopeOf = (r) => [...(r.channels || [])].sort().join(',');
const who = (r) => r.audience || 'all';

/**
 * records：同一張卡（支付工具、帳戶、通路）收錄的全部紀錄。回傳其中「已收錄下一期」的紀錄（Set）。
 * 下一期：生效日在這一筆到期日之後的另一筆紀錄。只認得出是同一個方案的才算，不因為同一張卡有別的新活動就算：
 * 1. 回饋：去掉期別的 id 相同。
 * 2. 回饋：剩下的（沒有被第 1 步認走的）適用通路與適用對象都完全相同，優先取回饋率最接近的一筆；一筆新的只接一筆舊的。
 *    對象不同的不接：人人可用的檔期活動到期後，同通路新出的會員等級制或新戶活動是另一個方案。
 * 3. 利率級距（沒有 id 也沒有通路）：適用對象與起始金額相同。
 * 其他（例如通路攻略的文字）認不出前後期，一律當作沒有。判斷和建置日無關，舊頁面與重建版的結果相同。
 */
export function withNextTerm(records) {
  const out = new Set();
  const after = (a, b) => !!a.validUntil && !!b.validFrom && b.validFrom > a.validUntil;
  const used = new Set();
  const rewards = records.filter((r) => r.id && Array.isArray(r.channels));
  for (const a of rewards) for (const b of rewards) {
    if (a !== b && after(a, b) && termlessId(a.id) === termlessId(b.id)) { out.add(a); used.add(b); }
  }
  for (const a of rewards) {
    if (out.has(a)) continue;
    const b = rewards.filter((x) => !used.has(x) && after(a, x) && scopeOf(x) === scopeOf(a) && who(x) === who(a))
      .sort((x, y) => Math.abs(x.rate - a.rate) - Math.abs(y.rate - a.rate))[0];
    if (b) { out.add(a); used.add(b); }
  }
  const tiers = records.filter((r) => !r.channels && typeof r.rate === 'number' && 'from' in r);
  for (const a of tiers) if (tiers.some((b) => after(a, b) && b.from === a.from && b.audience === a.audience)) out.add(a);
  return out;
}
