// 省錢羅盤｜地理純函式（建置腳本、店點管線、單元測試與瀏覽器共用；不碰 document、fetch，無外部相依）
//
// 座標一律用 E5：度乘以 100000 後四捨五入的整數（精度約 1.1 公尺）。
// 格子編號用整數算：x = floor(經度E5 / cellE5)、y = floor(緯度E5 / cellE5)，寫成 'x_y'。

/** 台灣（含金門、馬祖、澎湖等離島）的外框。這個框含福建沿海，所以 inTaiwan() 還有第二層規則。 */
export const TW_BOX = { minLat: 21.7, maxLat: 26.5, minLng: 117.9, maxLng: 122.3 };

// 緯度範圍 × 經度範圍。金門、烏坵、馬祖、東引貼著福建沿海，各用一個小矩形。
// 2026-12-24 用 OpenStreetMap 台灣區域內的 37,506 個店點座標實測：沒有任何一筆被擋掉
// （金門 76、馬祖 32、東引 4、澎湖 98、蘭嶼 5、綠島 8、小琉球 11 筆全數通過）。
const ISLAND_BOXES = [
  [24.35, 24.55, 118.21, 118.55], // 金門、烈嶼
  [24.95, 25.02, 119.42, 119.49], // 烏坵
  [25.93, 26.30, 119.90, 120.10], // 馬祖：南竿、北竿、莒光
  [26.33, 26.40, 120.44, 120.53], // 東引
];

/**
 * 座標是否在台灣（中華民國實際管轄的範圍）。
 * 先看外框，再看是否落在離島特例矩形，或本島與其餘離島的三條規則之一。
 * 規則是粗略的，目的是擋掉廈門、福州、平潭沿海的同品牌門市；被擋掉的元素會寫進管線報告。
 */
export function inTaiwan(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < TW_BOX.minLat || lat > TW_BOX.maxLat || lng < TW_BOX.minLng || lng > TW_BOX.maxLng) return false;
  for (const [s, n, w, e] of ISLAND_BOXES) if (lat >= s && lat <= n && lng >= w && lng <= e) return true;
  if (lng >= 119.6 && lat <= 25.35) return true; // 本島、澎湖東半、小琉球、綠島、蘭嶼
  if (lng >= 119.3 && lat <= 24.0) return true; // 澎湖西側（花嶼、貓嶼）
  if (lng >= 121.0 && lat <= 25.7) return true; // 北方三島（彭佳嶼、棉花嶼、花瓶嶼）、基隆嶼
  return false;
}

export const toE5 = (deg) => Math.round(deg * 1e5);

/** 格子編號。台北 101（2503400, 12156450）在 0.1° 是 '1215_250'。格線上的值歸到右上那一格。 */
export function cellKey(latE5, lngE5, cellE5) {
  return `${Math.floor(lngE5 / cellE5)}_${Math.floor(latE5 / cellE5)}`;
}

const byCell = (a, b) => {
  const [ax, ay] = a.split('_').map(Number);
  const [bx, by] = b.split('_').map(Number);
  return ax - bx || ay - by;
};

/** 經緯度方框涵蓋的所有格子（升冪：先 x 後 y）。 */
export function cellsForBox(south, west, north, east, cellE5) {
  const x0 = Math.floor(toE5(Math.min(west, east)) / cellE5);
  const x1 = Math.floor(toE5(Math.max(west, east)) / cellE5);
  const y0 = Math.floor(toE5(Math.min(south, north)) / cellE5);
  const y1 = Math.floor(toE5(Math.max(south, north)) / cellE5);
  const out = [];
  // 防呆：範圍異常大時不產生上萬個格子（台灣全境在 0.1° 約 2,100 格）
  if (!(x1 - x0 < 500 && y1 - y0 < 500)) return out;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${x}_${y}`);
  return out;
}

const M_PER_LAT = 110574;
const M_PER_LNG = 111320;
const rad = (d) => (d * Math.PI) / 180;

/** 以某點為圓心、半徑（公尺）換成經緯度範圍後涵蓋的所有格子（升冪）。 */
export function cellsAround(lat, lng, radiusM, cellE5) {
  const dLat = radiusM / M_PER_LAT;
  const dLng = radiusM / (M_PER_LNG * Math.cos(rad(lat)));
  return cellsForBox(lat - dLat, lng - dLng, lat + dLat, lng + dLng, cellE5);
}

/** 兩點距離（公尺）。等距圓柱近似，10 公里內的誤差遠小於定位誤差。 */
export function distanceM(lat1, lng1, lat2, lng2) {
  const dx = (lng2 - lng1) * Math.cos(rad((lat1 + lat2) / 2)) * M_PER_LNG;
  const dy = (lat2 - lat1) * M_PER_LAT;
  return Math.sqrt(dx * dx + dy * dy);
}

const BEARINGS = ['北方', '東北方', '東方', '東南方', '南方', '西南方', '西方', '西北方'];

/** 從第一點看第二點的方位。正北為 0°、順時針，每 45° 一區，北方是 337.5° 到 22.5°。 */
export function bearingText(lat1, lng1, lat2, lng2) {
  const dx = (lng2 - lng1) * Math.cos(rad((lat1 + lat2) / 2)) * M_PER_LNG;
  const dy = (lat2 - lat1) * M_PER_LAT;
  const deg = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  return BEARINGS[Math.floor(((deg + 22.5) % 360) / 45)];
}

/** 距離的顯示文字：'不到 10 公尺'｜'350 公尺'｜'1.2 公里'。 */
export function fmtDistance(m) {
  if (!Number.isFinite(m) || m < 10) return '不到 10 公尺';
  const tens = Math.round(m / 10) * 10;
  if (tens < 1000) return `${tens} 公尺`;
  return `${(Math.round(m / 100) / 10).toFixed(1)} 公里`;
}

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 把快照的店點陣列（[通路, 來源元素, 緯度E5, 經度E5, 門市名]）切成格子。建置用。
 * 回傳 { channels: 通路 id（升冪）, cells: Map<格子, rows>, counts: { 格子: 筆數 }, total }。
 * rows 的每筆是 [格內經度位移, 格內緯度位移, 通路序號, 門市名]，依通路序號、dy、dx、門市名升冪。
 */
export function sliceCells(places, cellE5) {
  const channels = [...new Set(places.map((p) => p[0]))].sort(cmpStr);
  const idx = new Map(channels.map((c, i) => [c, i]));
  const cells = new Map();
  for (const p of places) {
    const latE5 = p[2];
    const lngE5 = p[3];
    const x = Math.floor(lngE5 / cellE5);
    const y = Math.floor(latE5 / cellE5);
    const key = `${x}_${y}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push([lngE5 - x * cellE5, latE5 - y * cellE5, idx.get(p[0]), String(p[4] ?? '')]);
  }
  const sorted = new Map();
  const counts = {};
  for (const key of [...cells.keys()].sort(byCell)) {
    const rows = cells.get(key).sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0] - b[0] || cmpStr(a[3], b[3]));
    sorted.set(key, rows);
    counts[key] = rows.length;
  }
  return { channels, cells: sorted, counts, total: places.length };
}

/**
 * 把一個格子檔還原成店點。
 * key：格子編號；cell：格子檔（{ v, p: [...] }）或它的 p 陣列；channels：索引檔的通路表（字串或 { id } 物件的陣列）。
 * 回傳 [{ ch, lat, lng, branch }]；通路序號對不到的列略過。
 */
export function decodeCell(key, cell, cellE5, channels) {
  const [x, y] = String(key).split('_').map(Number);
  const rows = Array.isArray(cell) ? cell : (cell && Array.isArray(cell.p) ? cell.p : []);
  const out = [];
  if (!Number.isInteger(x) || !Number.isInteger(y)) return out;
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const c = channels[r[2]];
    const ch = typeof c === 'string' ? c : c && c.id;
    if (!ch || !Number.isFinite(r[0]) || !Number.isFinite(r[1])) continue;
    out.push({ ch, lat: (y * cellE5 + r[1]) / 1e5, lng: (x * cellE5 + r[0]) / 1e5, branch: typeof r[3] === 'string' ? r[3] : '' });
  }
  return out;
}

/**
 * 半徑內的門市依通路分組（一個通路只有一組）。
 * points：decodeCell() 的結果；anchor：{ lat, lng }；radiusM：公尺（等於半徑算在內）。
 * 回傳 [{ ch, count, nearest, items: [{ lat, lng, branch, d, dir }] }]；
 * 組內依距離升冪，各組依最近距離升冪，同距離依通路 id。
 */
export function groupNearby(points, anchor, radiusM) {
  const groups = new Map();
  for (const p of points) {
    const d = distanceM(anchor.lat, anchor.lng, p.lat, p.lng);
    if (!(d <= radiusM)) continue;
    if (!groups.has(p.ch)) groups.set(p.ch, []);
    groups.get(p.ch).push({ lat: p.lat, lng: p.lng, branch: p.branch || '', d, dir: bearingText(anchor.lat, anchor.lng, p.lat, p.lng) });
  }
  const out = [];
  for (const [ch, items] of groups) {
    items.sort((a, b) => a.d - b.d || cmpStr(a.branch, b.branch) || a.lat - b.lat || a.lng - b.lng);
    out.push({ ch, count: items.length, nearest: items[0], items });
  }
  return out.sort((a, b) => a.nearest.d - b.nearest.d || cmpStr(a.ch, b.ch));
}
