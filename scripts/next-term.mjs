// 省錢羅盤｜到期清單用：逐筆判斷一筆快到期的回饋（或利率級距）有沒有收錄下一期（純函式，無外部相依）

const OPEN = '（「『(［〔【';
const CLOSE = '）」』)］〕】';
/**
 * 清單上一行放得下的短句：不超過 max 個字就照原文；要截斷時停在最後一個標點，沒有合適的標點才在字與字之間切，後面加「…」。
 * 不切在數字或英文字中間（「滿 300 元」不會變成「滿 30」），也不留下只有前半的括號與引號。全文在連過去的那一頁。
 */
export function briefText(text, max = 40) {
  const s = [...String(text)];
  if (s.length <= max) return String(text);
  const least = Math.floor(max / 3); // 太短的片段看不出在講什麼
  // 切在 i 之前時，還沒關上的括號或引號從哪裡開始（都關上了就是 -1）
  const unclosed = (i) => {
    const st = [];
    for (let k = 0; k < i; k++) { if (OPEN.includes(s[k])) st.push(k); else if (CLOSE.includes(s[k])) st.pop(); }
    return st.length ? st[0] : -1;
  };
  let cut = 0;
  for (let i = max; i >= least && !cut; i--) if ('，。；！？'.includes(s[i]) && unclosed(i) < 0) cut = i;
  if (!cut) {
    const open = unclosed(max);
    cut = open >= least ? open : max;
    // 數字、英文字與它們前後的符號（小數點、千分位、日期的斜線、%）算同一段；數字後面的單位也不拆開
    const word = (c) => !!c && /[A-Za-z0-9.,/%~–+-]/.test(c);
    const joined = (i) => (word(s[i - 1]) && word(s[i])) || /\d/.test(s[i - 1]) || (s[i - 1] === ' ' && /\d/.test(s[i - 2] || ''));
    while (cut > least && joined(cut)) cut--;
  }
  return `${s.slice(0, cut).join('').trimEnd()}…`;
}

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
