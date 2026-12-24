// 省錢羅盤｜「我的羅盤」的畫面：主選單入口、通知與第一次詢問、首頁任務條、me/ 頁。
// 階段 0 的空殼：匯出的簽章是最終版，功能由遊戲化線實作（規格 4.12）。這個檔只由 app.js 動態載入。
//
// deps（app.js 傳入）：{ loadData, store, href, BASE, TODAY, SPA, owned, saveOwned, calm, emit, drain }
//   drain()：取走 app.js 在這個模組載入前暫存的事件（[{ type, detail }]），並讓 app.js 停止暫存。只呼叫一次。
// 會聽的事件（document 上）：luopan:query、luopan:compare、luopan:cond、luopan:owned、luopan:place。
// 先問再記：使用者按「好，開始記錄」之前，localStorage 不寫入 luopan.game。
// 文案不得出現催促字眼，清單見 scripts/check-dist.mjs 的 URGENCY_WORDS。

let ready = false;

/** 只呼叫一次：讀狀態、註冊事件、更新主選單入口、取走暫存事件。 */
export function init(deps) {
  if (ready) return;
  ready = true;
  deps.drain(); // 空殼不計分：取走就丟，app.js 才會停止暫存
}

/**
 * app.js 在匯入完成後呼叫一次，之後每次換頁（initPage）再呼叫：畫首頁任務條；頁面有 #me-app 就畫「我的羅盤」。
 * 空殼：任務條維持隱藏；「我的羅盤」頁說明功能還沒啟用，不停在「載入中…」。
 */
export function page() {
  const app = document.getElementById('me-app');
  if (app) app.innerHTML = '<p class="hint">「我的羅盤」的進度功能尚未啟用。你勾選的卡與查詢設定照常保存在這個瀏覽器裡。</p>';
}
