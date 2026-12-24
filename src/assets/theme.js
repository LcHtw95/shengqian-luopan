// 省錢羅盤｜在樣式表之前執行的一小段：標記「有 JavaScript」、套用使用者選過的深淺色（避免畫面先閃一下預設配色）；
// 主要的 app.js 沒有載入成功時把標記收回。
// 獨立成檔案而不寫在頁面裡，內容安全政策才能完全不允許行內指令。
(function () {
  var root = document.documentElement;
  root.classList.add('js');
  // app.js（module）會在 DOMContentLoaded 之前執行並留下 data-app 記號。記號不在，代表它或它匯入的模組沒有載入成功：
  // 把 js 類別拿掉，版面退回沒有 JavaScript 的樣子（選單展開、無作用的查詢器與按鈕不顯示、改顯示說明文字）。
  document.addEventListener('DOMContentLoaded', function () {
    if (!root.dataset.app) root.classList.remove('js');
  });
  try {
    var t = localStorage.getItem('luopan.theme');
    if (t === 'dark' || t === 'light') {
      root.dataset.theme = t;
      // 瀏覽器介面的顏色（theme-color）跟著手動選的主題，不跟系統設定；顏色與 style.css 的 --surface 相同
      var metas = document.querySelectorAll('meta[name="theme-color"]');
      for (var i = 0; i < metas.length; i++) {
        metas[i].removeAttribute('media');
        metas[i].setAttribute('content', t === 'dark' ? '#18201d' : '#ffffff');
      }
    }
  } catch (e) { /* 無痕模式或停用儲存時略過 */ }
})();
