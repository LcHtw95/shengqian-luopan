// 由帳戶級距的條件文字推得短期優惠的月數（官方多以「開戶後 N 個月」表示）。
// 這只是備援：data/catalog 的條件文字只要提到「N 個月」「N 天」，驗證就要求明填 durationMonths（見 validate-research.mjs），
// 所以這裡只會用在文字沒有寫出數字的情況（例如「至次月底」），以及首次建站留下的 data/research 舊紀錄。
// 推得的結果會列在 merge-report.json 的 inferredDurations 供人工複核。

const ZH = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function zhToInt(s) {
  const i = s.indexOf('十');
  if (i === -1) return s.length === 1 ? ZH[s] : NaN;
  const tens = i === 0 ? 1 : ZH[s[0]];
  const ones = s.length > i + 1 ? ZH[s[i + 1]] : 0;
  return tens * 10 + ones;
}

// 同一句裡有這些字，「N 個月內」就是要在期限內完成某件事，不是優惠給幾個月
const DEADLINE = /完成|達成|辦理|設定|申請|申辦|登錄|存入|轉入|累積|消費/;
// 與利率給幾個月無關的句子：手續費、轉帳等其他權益；平均餘額門檻；「開戶前 N 個月未持有帳戶」這類資格的回溯期；
// 回饋金幾個月後入帳；活動（申請）期間有幾天
const UNRELATED = /手續費|跨行|轉帳|提款|平均餘額|未持有|未曾|入帳|回饋金|活動期間/;

/** 回傳月數（正整數），推不出來回傳 null。 */
export function durationFromText(text, audience) {
  // 國字數字先換成阿拉伯數字（前三個月 → 前3個月）
  const t = (text || '').replace(/[一二兩三四五六七八九十]{1,3}(?=\s*(?:個月|天))/g, (s) => { const n = zhToInt(s); return Number.isNaN(n) ? s : String(n); });
  // 逐句判斷
  for (const clause of t.split(/[，。；;、,（）()]/)) {
    if (UNRELATED.test(clause)) continue;
    let m;
    // 「自…起 N 個月內」而且同一句沒有要完成的事：是優惠期間（自開戶日起 6 個月內享 3%）
    if ((m = clause.match(/起算?\s*(\d+)\s*個月(?:以內|之內|內)/)) && !DEADLINE.test(clause)) return Number(m[1]);
    // 其餘的「N 個月內」是完成條件的期限，不採用。
    // 數字前面要有明確指優惠期間的字：單獨的「後」不算（完成任務後 2 個月入帳），「開戶前 N 個月」的「前」也不算（那是回溯期）
    if ((m = clause.match(/(?:只給|只有|享|起算?|適用|給|(?:開戶|開立|核准|核卡|生效|成功)後前?|(?<!開戶|開立|申請|申辦|核准|核卡|活動|之)前)\s*(\d+)\s*個月(?!\s*(?:以內|之內|內))/))
      || (m = clause.match(/(?<!(?:近|過去)\s*)(\d+)\s*個月(?:適用|優利|優惠|階梯)/))) return Number(m[1]);
    if ((m = clause.match(/(?:起算|優惠期間|為期)\s*(\d+)\s*天/))) return Math.max(1, Math.round(Number(m[1]) / 30));
  }
  if (audience === 'new' && /至次月底/.test(t)) return 2;
  return null;
}
