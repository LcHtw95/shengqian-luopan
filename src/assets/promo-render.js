// 省錢羅盤｜店家活動的卡片與文字（建置時與瀏覽器端用同一份，比照 render.js）
//
// 【階段 0 的殼】這個檔目前只有簽名與註解，函式一律回傳空字串；實作由畫面這條線完成（規格 6.1）。
// 簽名、ctx 的形狀、卡片上的 data-* 屬性與 CSS 類別是凍結的介面，要改得先和其他用到的程式一起談。
//
// 實作時要守住的事：
// - 四樣不拆：內容、期限、條件、官方來源一定一起出現；.p-facts（付款限制→怎麼買才算→會員→門市）永遠顯示、不收合。
// - 靜態 HTML 只印絕對日期；.p-status 留空，由瀏覽器端依當下日期填入（文字見 PROMO_TEXT.status）。
// - 不顯示官方標題、官方引句、官方圖片（source.title、source.quote、period.text 都不輸出）。
// - 所有文字經 esc()；連結只接受 https（safeUrl）；卡片裡的 <details> 不得帶 cond 類別。
// - 文字一律取自 promo-text.js 的 PROMO_TEXT，日期判斷一律用 promo-core.js，不在這裡另寫一份。

/**
 * 一張活動卡片的 HTML（<article class="p-card" …>）。
 *
 * p：合併輸出的活動紀錄（data/site/promos.json 的 promos[] 一項：規格 3.3 的欄位，外加 channelId、effectiveUntil、confirmed）。
 * ctx：{
 *   idPrefix,   // 卡片 id 的前綴：店家活動頁與通路頁 'p-'、首頁區塊 'hp-'、附近清單 'np-'
 *   heading,    // 標題用的元素：'h3' | 'h4' | 'h6'
 *   variant,    // 'full'（條件全部列出）| 'compact'（只印第一條，其餘收進 <details class="p-cond">）
 *   brandName,  // 通路名（官方來源連結的文字用）
 *   today,      // 'YYYY-MM-DD' 或 null；null 表示靜態輸出（.p-status 留空）
 * }
 *
 * 卡片上的 data-* 屬性（瀏覽器端只靠這些判斷，promo-core.js 的 fromDataset() 會把它們還原成紀錄）：
 *   data-promo、data-ch、data-from、data-until、data-eff、data-weekdays、data-dates、data-timed、
 *   data-first、data-checked、data-method、data-confirmed，有付款限制時另加 data-pay="1"。
 * 類別：p-card p-title p-mech p-what p-when p-status p-time p-facts p-pay p-how p-member p-stores
 *       p-cond p-src p-checked p-conf p-note
 */
export function promoCard(p, ctx) {
  return '';
}
