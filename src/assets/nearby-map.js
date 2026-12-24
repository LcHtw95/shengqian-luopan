// 省錢羅盤｜附近店點的地圖（Leaflet）。
// 階段 0 的空殼：匯出的簽章是最終版，功能由地圖線實作（規格 4.9）。這個檔只由 nearby.js 動態載入。

/**
 * 建立地圖。
 * el：#n-map。
 * cfg：#nearby 的 data-* 解析結果，加上 { calm, areas, base, spa, fixture }。
 * hooks：{ onPick(ch, i), onBubble(group), onMoved({ lat, lng, zoom, canSearch }), onTiles(state) }。
 * 回傳：{ setOverview(index), setAnchor(a), setStores(markers), select(ch, i), setTiles(on), retryTiles(), center(), remove() }。
 * Leaflet 載入失敗時拋出錯誤（nearby.js 會改成只有清單）。
 */
export async function createMap(el, cfg, hooks) {
  return {
    setOverview() {},
    setAnchor() {},
    setStores() {},
    select() {},
    setTiles() {},
    retryTiles() {},
    center() { return null; },
    remove() {},
  };
}
