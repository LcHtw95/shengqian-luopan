// 由帳戶級距的條件文字推得短期優惠的月數（官方多以「開戶後 N 個月」表示）。
// 這只是備援：data/catalog 應直接填 durationMonths。推得的結果會列在 merge-report.json 的 inferredDurations 供人工複核。

const ZH = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function zhToInt(s) {
  const i = s.indexOf('十');
  if (i === -1) return s.length === 1 ? ZH[s] : NaN;
  const tens = i === 0 ? 1 : ZH[s[0]];
  const ones = s.length > i + 1 ? ZH[s[i + 1]] : 0;
  return tens * 10 + ones;
}

/** 回傳月數（正整數），推不出來回傳 null。 */
export function durationFromText(text, audience) {
  // 國字數字先換成阿拉伯數字（前三個月 → 前3個月）
  const t = (text || '').replace(/[一二兩三四五六七八九十]{1,3}(?=\s*(?:個月|天))/g, (s) => { const n = zhToInt(s); return Number.isNaN(n) ? s : String(n); });
  // 逐句判斷；講手續費、轉帳、提款優惠或平均餘額門檻的句子與利率期間無關，略過
  for (const clause of t.split(/[，。；;、,（）()]/)) {
    if (/手續費|跨行|轉帳|提款|平均餘額/.test(clause)) continue;
    let m;
    // 「N 個月內」是完成條件的期限，不是優惠月數
    if ((m = clause.match(/(?:只給|只有|享|起算?|適用|給|前|後)\s*(\d+)\s*個月(?!\s*(?:以內|之內|內))/))
      || (m = clause.match(/(?<!(?:近|過去)\s*)(\d+)\s*個月(?:適用|優利|優惠|階梯)/))) return Number(m[1]);
    if ((m = clause.match(/(?:起算|期間|為期)\s*(\d+)\s*天/))) return Math.max(1, Math.round(Number(m[1]) / 30));
  }
  if (audience === 'new' && /至次月底/.test(t)) return 2;
  return null;
}
