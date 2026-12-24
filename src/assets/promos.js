// 省錢羅盤｜店家活動的瀏覽器端（由 app.js 靜態匯入；nearby.js 透過 deps.loadPromos 與這裡的兩個純函式使用）
//
// 【階段 0 的殼】這個檔目前只有簽名與註解：四個函式都照「功能關閉」的結果回傳，不發請求、不改 DOM。
// 實作由畫面這條線完成（規格 5.3、6.2 到 6.5）。簽名與回傳值是凍結的介面。
//
// 開關：<body> 沒有 data-promos="1" 時，四個函式都必須直接回傳空值、不發任何請求、不改任何 DOM。
// 有的時候，頁面上的判斷只用卡片與 [data-p-brand]、#home-promos 上的 data-* 屬性；
// dist/data/promos.json 只給附近清單用，抓取時帶 { cache: 'no-cache' }。
// 展開活動卡片的條件、點活動的任何連結、切換篩選，都不發 luopan:* 事件。

/**
 * 頁面載入（或單頁版換頁）後呼叫一次：依當下的「今天」收起已結束的卡片、填狀態文字、
 * 切換品牌的加註與收起說明、處理首頁區塊與篩選鈕；成功跑完才把 [data-p-nojs] 的說明藏起來。
 * root：document 或剛換上的頁面節點；deps：app.js 傳入的那一組（用得到 TODAY、href、SPA）。
 * 沒有回傳值。
 */
export function initPromos(root, deps) {}

/**
 * 載入 dist/data/promos.json（只給附近清單用）。回傳快取的 Promise，不會 reject：
 *   成功：{ ok: true, builtFor, fresh, brands, promos }
 *   失敗：{ ok: false }
 *   功能關閉（<body> 沒有 data-promos）：{ ok: false, off: true }，而且不發請求
 */
export function loadPromos(deps) {
  return Promise.resolve({ ok: false, off: true });
}

/**
 * 附近清單收合列的那一行（<p class="n-promo" id="n-p-<通路>">…），純函式，回傳 HTML 字串。
 * ch：通路 id；data：loadPromos 解析出來的物件，還沒載入時是 null；
 * ctx：{ today, href, spa, channelName }。
 * 只在品牌清單對照是 fresh、狀態是 ok，而且 nearbyCounts() 的 n 至少是 1 時輸出；其他情況回傳空字串。
 * 只給件數：不放標題、金額、日期，也不下「可用」這類結論。
 */
export function nearbyPromoLine(ch, data, ctx) {
  return '';
}

/**
 * 附近清單展開區的店家活動段落（<div class="n-promos" id="n-pd-<通路>">…），純函式，回傳 HTML 字串。
 * 參數同 nearbyPromoLine。功能關閉、還沒載入、設定檔沒有這個品牌時回傳空字串
 * （功能關閉時，展開區的 HTML 必須和沒有這個功能時逐字相同）。
 */
export function nearbyPromoDetail(ch, data, ctx) {
  return '';
}
