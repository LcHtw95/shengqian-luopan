// 省錢羅盤｜首頁「附近的實體通路」。
// 階段 0 的空殼：匯出的簽章是最終版，功能由地圖線實作（規格 4.8）。這個檔只由 app.js 動態載入。
//
// deps（app.js 傳入）：{ loadData, store, href, BASE, TODAY, SPA, owned, saveOwned, calm, emit, drain }
//   這個模組用得到的是 loadData、store、href、BASE、TODAY、SPA、owned、calm、emit；drain 是 game-ui.js 專用的，不要呼叫。
// 會發的事件：emit('luopan:place', { ch, cat })（展開清單的一個通路時；不帶座標）。
// 會聽的事件：document 上的 luopan:prefs（查詢器的金額與篩選條件有變動，detail 是 { amount, owned, includeNew, noCondition }）、
//   luopan:owned（「我有這張」有變動）。

let root = null;

/**
 * 初始化附近區塊。root 是 #nearby；可重複呼叫（單頁版回到首頁時，root 是新的元素）。
 * 載入時不連第三方、不要求定位權限。
 */
export async function init(el, deps) {
  root = el;
  // 功能還沒接上：把還不能用的控制項與它們的說明收起來，不留按了沒反應的按鈕
  for (const x of el.querySelectorAll('.n-main, #n-privacy, .n-tools, #n-tiles-ask, #n-search-here, #n-last, #n-more, #n-privacy-more, .n-mapwrap > .skip')) x.hidden = true;
  const summary = el.querySelector('#n-summary');
  if (summary) summary.textContent = '附近店點功能尚未啟用。';
}

/** 單頁版換頁、#nearby 不在文件裡時由 app.js 呼叫：停掉計時器與監聽、移除地圖。 */
export function destroy() {
  root = null;
}
