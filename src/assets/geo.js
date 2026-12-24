// 省錢羅盤｜地理純函式（建置腳本、店點管線、單元測試與瀏覽器共用；不碰 document、fetch，無外部相依）
//
// 座標一律用 E5：度乘以 100000 後四捨五入的整數（精度約 1.1 公尺）。
// 格子編號用整數算：x = floor(經度E5 / cellE5)、y = floor(緯度E5 / cellE5)，寫成 'x_y'。
// 格子編號的「升冪」一律指先比 x、再比 y 的數字順序（台灣範圍內和字串順序相同）。

/** 台灣（含金門、馬祖、澎湖等離島）的外框。這個框含福建沿海，所以 inTaiwan() 還有第二層規則。 */
export const TW_BOX = { minLat: 21.7, maxLat: 26.5, minLng: 117.9, maxLng: 122.3 };

// 緯度範圍 × 經度範圍。金門、烏坵、馬祖、東引貼著福建沿海，各用一個小矩形。
// 2026-12-24 用 OpenStreetMap 台灣區域內的 37,506 個店點座標實測：沒有任何一筆被擋掉
// （金門 76、馬祖 32、東引 4、澎湖 98、蘭嶼 5、綠島 8、小琉球 11 筆全數通過）。
const ISLAND_BOXES = [
  [24.35, 24.535, 118.21, 118.55], // 金門、烈嶼。北緣只到金門本島最北端（約 24.53）再多一點：24.54 以北是對岸的大嶝、角嶼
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
  // 本島、澎湖東半、小琉球、綠島、蘭嶼。東經 120 度以西的緯度上限收到 25.25：
  // 那一段在北緯 24 度以北沒有台灣的陸地（本島最西端約東經 120.03 度），25.3 度附近是平潭南方的對岸島嶼
  if (lng >= 119.6 && lat <= (lng >= 120.0 ? 25.35 : 25.25)) return true;
  if (lng >= 119.3 && lat <= 24.0) return true; // 澎湖西側（花嶼、貓嶼）
  if (lng >= 121.0 && lat <= 25.7) return true; // 北方三島（彭佳嶼、棉花嶼、花瓶嶼）、基隆嶼
  return false;
}

export const toE5 = (deg) => Math.round(deg * 1e5);

/** 格子編號。台北 101（2503400, 12156450）在 0.1° 是 '1215_250'。格線上的值歸到右上那一格。 */
export function cellKey(latE5, lngE5, cellE5) {
  return `${Math.floor(lngE5 / cellE5)}_${Math.floor(latE5 / cellE5)}`;
}

const CELL_KEY_RE = /^-?\d+_-?\d+$/;
const byCell = (a, b) => {
  const [ax, ay] = a.split('_').map(Number);
  const [bx, by] = b.split('_').map(Number);
  return ax - bx || ay - by;
};

/**
 * 所在格加周圍 8 格：固定回傳 9 個格子編號（升冪）。
 * 不看半徑，也不看這個點在格子裡的哪個位置：同一格裡的任何一點，回傳的集合都相同。
 * 理由：如果只抓半徑涵蓋到的格子，抓 1 格、2 格還是 4 格就會洩漏使用者離格線多近；
 * 固定九格之後，代管商的連線紀錄最多看得出中心格。0.1° 的格子在台灣約 10 到 11 公里，
 * 半徑 5 公里以內一定被九格涵蓋，換半徑不必再下載。
 * 第一版的簽章是 (lat, lng, radiusM, cellE5)；為了不讓舊的呼叫方式悄悄算出錯的格子，多給參數會丟例外。
 * 座標不是數字、cellE5 不是正數時回空陣列。
 */
export function cellsAround(lat, lng, cellE5) {
  if (arguments.length > 3) throw new TypeError('cellsAround(lat, lng, cellE5)：固定回傳九格，沒有半徑參數');
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !(cellE5 > 0)) return [];
  const x = Math.floor(toE5(lng) / cellE5);
  const y = Math.floor(toE5(lat) / cellE5);
  const out = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) out.push(`${x + dx}_${y + dy}`);
  return out;
}

/** 經緯度方框涵蓋的所有格子（升冪：先 x 後 y）。地圖的「搜尋這個區域」用。 */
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

/**
 * 總覽泡泡用：把格子合併成邊長 targetE5 的大格。
 * counts：索引檔的 cells（{ 格子編號: 筆數 }）；cellE5：索引檔的格子邊長。
 * factor = max(1, round(targetE5 / cellE5))，以格子編號整除分組；factor 是 1 時等於原樣。
 * 回傳 [{ key, n, lat, lng, south, west, north, east, cells: [原格子編號…] }]，依 key 升冪：
 *   key 是大格的編號（用邊長 factor × cellE5 算出來的 'x_y'；factor 是 1 時就是原本的格子編號）；
 *   n 是筆數合計；lat、lng 是大格的幾何中心；south、west、north、east 是大格的邊界（度）；cells 升冪。
 * 編號格式不對、筆數不是正數的項目略過。
 */
export function aggregateCells(counts, cellE5, targetE5) {
  if (!counts || typeof counts !== 'object' || !(cellE5 > 0)) return [];
  const factor = Math.max(1, Math.round(targetE5 / cellE5) || 1);
  const size = factor * cellE5;
  const groups = new Map();
  for (const key of Object.keys(counts)) {
    const n = counts[key];
    if (!CELL_KEY_RE.test(key) || !Number.isFinite(n) || !(n > 0)) continue;
    const [x, y] = key.split('_').map(Number);
    const big = `${Math.floor(x / factor)}_${Math.floor(y / factor)}`;
    if (!groups.has(big)) groups.set(big, { n: 0, cells: [] });
    const g = groups.get(big);
    g.n += n;
    g.cells.push(key);
  }
  const out = [];
  for (const key of [...groups.keys()].sort(byCell)) {
    const g = groups.get(key);
    const [X, Y] = key.split('_').map(Number);
    out.push({
      key,
      n: g.n,
      lat: ((2 * Y + 1) * size) / 2e5,
      lng: ((2 * X + 1) * size) / 2e5,
      south: (Y * size) / 1e5,
      west: (X * size) / 1e5,
      north: ((Y + 1) * size) / 1e5,
      east: ((X + 1) * size) / 1e5,
      cells: g.cells.sort(byCell),
    });
  }
  return out;
}

const M_PER_LAT = 110574;
const M_PER_LNG = 111320;
const rad = (d) => (d * Math.PI) / 180;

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
 * rows 的每筆是 [格內經度位移, 格內緯度位移, 通路序號, 門市名]，依通路序號、dy、dx、門市名升冪；
 * 來源元素是 'x' 開頭的列（站方人工新增的點）多第五欄 1。cells 與 counts 的鍵都依格子編號升冪。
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
    const row = [lngE5 - x * cellE5, latE5 - y * cellE5, idx.get(p[0]), String(p[4] ?? '')];
    if (typeof p[1] === 'string' && p[1][0] === 'x') row.push(1);
    cells.get(key).push(row);
  }
  const sorted = new Map();
  const counts = {};
  for (const key of [...cells.keys()].sort(byCell)) {
    const rows = cells.get(key).sort((a, b) => a[2] - b[2] || a[1] - b[1] || a[0] - b[0] || cmpStr(a[3], b[3]) || (a[4] || 0) - (b[4] || 0));
    sorted.set(key, rows);
    counts[key] = rows.length;
  }
  return { channels, cells: sorted, counts, total: places.length };
}

/**
 * 把一個格子檔還原成店點。
 * key：格子編號；cell：格子檔（{ v, p: [...] }）或它的 p 陣列；channels：索引檔的通路表（字串或 { id } 物件的陣列）。
 * 回傳 [{ ch, lat, lng, branch, manual }]；manual 為真表示站方人工標註的點（列的第五欄是 1）。
 * 通路序號對不到、形狀不對的列略過。
 */
export function decodeCell(key, cell, cellE5, channels) {
  const [x, y] = String(key).split('_').map(Number);
  const rows = Array.isArray(cell) ? cell : (cell && Array.isArray(cell.p) ? cell.p : []);
  const out = [];
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Array.isArray(channels)) return out;
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const c = channels[r[2]];
    const ch = typeof c === 'string' ? c : c && c.id;
    if (!ch || !Number.isFinite(r[0]) || !Number.isFinite(r[1])) continue;
    out.push({ ch, lat: (y * cellE5 + r[1]) / 1e5, lng: (x * cellE5 + r[0]) / 1e5, branch: typeof r[3] === 'string' ? r[3] : '', manual: r[4] === 1 });
  }
  return out;
}

/**
 * 半徑內的門市依通路分組（一個通路只有一組）。
 * points：decodeCell() 的結果；anchor：{ lat, lng }；radiusM：公尺（等於半徑算在內）。
 * 回傳 [{ ch, count, nearest, items: [{ lat, lng, branch, manual, d, dir }] }]，nearest 就是 items[0]；
 * 組內依距離升冪，各組依最近距離升冪，同距離依通路 id。
 */
export function groupNearby(points, anchor, radiusM) {
  const groups = new Map();
  for (const p of points) {
    const d = distanceM(anchor.lat, anchor.lng, p.lat, p.lng);
    if (!(d <= radiusM)) continue;
    if (!groups.has(p.ch)) groups.set(p.ch, []);
    groups.get(p.ch).push({ lat: p.lat, lng: p.lng, branch: p.branch || '', manual: p.manual === true, d, dir: bearingText(anchor.lat, anchor.lng, p.lat, p.lng) });
  }
  const out = [];
  for (const [ch, items] of groups) {
    items.sort((a, b) => a.d - b.d || cmpStr(a.branch, b.branch) || a.lat - b.lat || a.lng - b.lng);
    out.push({ ch, count: items.length, nearest: items[0], items });
  }
  return out.sort((a, b) => a.nearest.d - b.nearest.d || cmpStr(a.ch, b.ch));
}

/**
 * 地圖要畫哪些標記：先給每個通路最近的一間，再依距離由近到遠補滿到 limit（預設 60）。
 * 半徑 5 公里時才不會 60 個名額全擠在中心、遠一點的通路一個都沒有。
 * groups：groupNearby() 的結果。回傳 [{ ch, i, lat, lng, branch, manual, d, dir }]，依距離升冪（同距離依通路 id）；
 * i 是這間門市在該通路 items 裡的位置（0 就是最近的那一間）。
 * 通路數超過 limit 時，只取最近的 limit 個通路各一間。
 */
export function pickMarkers(groups, limit = 60) {
  const max = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 60;
  const first = [];
  const rest = [];
  for (const g of Array.isArray(groups) ? groups : []) {
    if (!g || !Array.isArray(g.items)) continue;
    g.items.forEach((it, i) => (i ? rest : first).push({ ch: g.ch, i, lat: it.lat, lng: it.lng, branch: it.branch || '', manual: it.manual === true, d: it.d, dir: it.dir }));
  }
  const byDistance = (a, b) => a.d - b.d || cmpStr(a.ch, b.ch) || a.i - b.i;
  first.sort(byDistance);
  rest.sort(byDistance);
  const out = first.slice(0, max);
  for (const m of rest) {
    if (out.length >= max) break;
    out.push(m);
  }
  return out.sort(byDistance);
}

/**
 * 離「所有點的中位數座標」最近的那個點的座標（{ lat, lng }）；points 是空的回 null。
 * 點最細的總覽泡泡時用它當基準點，保證範圍內至少有一間門市。回傳的一定是輸入裡某一點的座標。
 */
export function densePoint(points) {
  const pts = (Array.isArray(points) ? points : []).filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (!pts.length) return null;
  const median = (vals) => {
    const s = vals.sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const mLat = median(pts.map((p) => p.lat));
  const mLng = median(pts.map((p) => p.lng));
  let best = null;
  let bestD = Infinity;
  for (const p of pts) {
    const d = distanceM(mLat, mLng, p.lat, p.lng);
    if (d < bestD || (d === bestD && (p.lat < best.lat || (p.lat === best.lat && p.lng < best.lng)))) { best = p; bestD = d; }
  }
  return { lat: best.lat, lng: best.lng };
}

/**
 * 正規化（比對品牌名稱與檢查禁用字樣用）：NFKC → 小寫 →「臺」改「台」→ 去掉空白與 -－‐·・.'’_。
 * 例：'7-ELEVEN' → '7eleven'、'7－11' → '711'。scripts/geo-match.mjs 匯出的 norm 就是這一個。
 */
export function norm(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/臺/g, '台').replace(/[\s\-－‐·・.'’_]/g, '');
}

// 門市名正面表列（規則寫在下面 validBranch() 的說明）。
const BRANCH_CHARS = /^[\p{Script=Han}A-Za-z0-9 \-()（）]{1,24}$/u;
/** 門市名允許的結尾字（去掉結尾的括號段之後）。brands.json 的 branchSuffix 也只能是其中之一。 */
export const BRANCH_ENDS = ['服務區', '門市', '中心', '廣場', '百貨', '商場', '大樓', '航廈', '餐廳', '藥局', '店', '館', '站'];
const BRANCH_TRAILING_PAREN = /\s*[(（][^()（）]*[)）]\s*$/u;
// 門市名裡可以出現的英文單字（小寫）。2026-12-24 的真實資料裡，通過檢查的 8,592 個門市名只有 19 個帶英文字母，
// 用到的單字就是前六個；其餘是百貨、商場名稱常見的字。不在這裡的英文字母，整個名稱最多只能有 2 個（A8、B1、1F 這種）。
const BRANCH_LATIN_OK = new Set(['sogo', 'soho', 'mini', 'store', 'mitsui', 'formosa', 'outlet', 'lalaport', 'park', 'mall', 'plaza', 'city']);
// 兩個字母以內、但常拿來指通訊軟體或社群帳號的縮寫
const BRANCH_LATIN_BAD = new Set(['ig', 'fb', 'tg', 'qq', 'wx', 'vx', 'dm']);
const CN_DIGITS = '零〇一二三四五六七八九壹貳參叁肆伍陸柒捌玖';
const CN_DIGIT_RUN = new RegExp(`[${CN_DIGITS}]{4,}`, 'u');
const CN_DIGIT_ALL = new RegExp(`[${CN_DIGITS}]`, 'gu');
// 已正規化（norm）的禁用字樣。全形的 ＠、％、＄ 正規化後就是半形。
// 寧可錯殺：「賴厝店」這種正常門市名也會被清空，代價只是少一個名稱，不是顯示錯誤資訊。
// 第二組以後是 2026-12-24 追加的；追加時逐一對過當天真實資料裡通過檢查的 8,592 個門市名，沒有任何一個因此被清空。
// 這是黑名單，一定列不完：它只是其中一層，另外還有字元與結尾的正面表列、數字與英文字母的限制、
// 新名稱先觀察一輪（scripts/geo-match.mjs 的 gate()）與每週議題的人工檢視。
const BANNED = [
  // 招攬、聯絡方式、網址與優惠用語（規格 3.1）
  '賴', 'line', 'http', 'www', 'com', '@', '%', '$', '回饋', '優惠', '折', '免費', '現金', '貸', '借', '代辦', '額度', '加我', '私訊', '客服',
  // 通訊軟體與聯絡方式
  '微信', 'wechat', 'weixin', 'telegram', '電報', '籟', '帳號', '密碼', '電話', '手機', '聯絡', '小紅書', '抖音', '臉書', '推特', '粉專', '直播',
  // 人稱與語氣詞：門市名不會是一句話
  '我', '你', '妳', '您', '嗎', '喔', '啦', '請', '勿', '已', '沒',
  // 金錢、招攬與徵人
  '投資', '獲利', '保證', '博弈', '娛樂城', '賭', '獎', '款', '儲值', '換匯', '貨幣', '幣', 'usdt', '盜', '詐', '騙', '賺', '好康', '贈', '刷卡',
  '賣', '售', '租', '徵', '打工', '兼職', '時薪', '月薪', '日領', '套現', '買一', '送一',
  // 假的營業狀態與評價
  '倒閉', '歇業', '停業', '不要', '別來', '黑店', '難吃', '難喝', '下台',
  // 不雅、色情與暴力字眼
  '幹', '操', '屌', '屄', '肏', '婊', '妓', '淫', '奸', '姦', '賤', '爛', '屎', '尿', '屁', '死', '殺', '毒', '槍', '臭', '髒', '滾', '廢物', '垃圾',
  '白癡', '白痴', '智障', '蠢', '醜', '恨', '媽的', '靠北', '靠腰', '機掰', '雞掰', '援交', '外送茶', '約炮', '色情', '成人', '情趣', '裸', '卐', '卍',
];

/** 字串正規化後是否含禁用字樣（門市名與管線產生的地名共用）。 */
export function hasBannedWord(s) {
  const n = norm(s);
  return BANNED.some((w) => n.includes(w));
}

/**
 * 門市名是否符合正面表列。管線、資料驗證、建置共用這一個函式；不合的一律存成空字串，畫面顯示「未命名門市」。
 * 去頭尾空白後要同時符合：
 *   1. 只有漢字、英文字母、數字、半形空白、連字號與括號，1 到 24 個字，而且已經是 NFKC 正規化後的寫法
 *      （相容字、部首字這類看起來一樣、正規化後才現形的字不收）。
 *   2. 去掉結尾的括號段之後，結尾是：店、門市、館、站、中心、廣場、百貨、商場、大樓、航廈、服務區、餐廳、藥局 之一。
 *   3. 數字：整個名稱（含括號段）的阿拉伯數字最多 3 個——不是「連續」3 個，中間插空白、連字號或文字都一樣；
 *      國字數字（零到九與大寫）不可以連續 4 個以上；兩種合計最多 5 個。電話號碼不管怎麼拆都過不了。
 *   4. 英文字母：只能是允許清單裡的單字（SOGO、Outlet、Mall 這類），此外整個名稱最多再 2 個字母（A8、B1、1F），
 *      而且不能是 IG、FB、TG 這類帳號縮寫。括號段裡的也算。
 *   5. 正規化後不含禁用字樣。
 * 不是字串回 false；空字串回 false（快照裡的空字串表示「沒有門市名」，由呼叫端另外允許）。
 */
export function validBranch(s) {
  if (typeof s !== 'string') return false;
  const t = s.trim();
  if (!BRANCH_CHARS.test(t)) return false;
  const bare = t.replace(/[（）]/g, ''); // 全形括號是明列允許的字元，不算
  if (bare !== bare.normalize('NFKC')) return false;
  let core = t;
  while (BRANCH_TRAILING_PAREN.test(core)) core = core.replace(BRANCH_TRAILING_PAREN, '');
  if (!BRANCH_ENDS.some((e) => core.endsWith(e))) return false;
  const digits = (t.match(/[0-9]/g) || []).length;
  if (digits > 3) return false;
  const n = norm(t); // 去掉空白與連字號之後再看「連續」
  if (CN_DIGIT_RUN.test(n) || digits + (n.match(CN_DIGIT_ALL) || []).length > 5) return false;
  let loose = 0;
  for (const w of t.toLowerCase().match(/[a-z]+/g) || []) {
    if (BRANCH_LATIN_OK.has(w)) continue;
    if (w.length > 2 || BRANCH_LATIN_BAD.has(w)) return false;
    loose += w.length;
  }
  if (loose > 2) return false;
  return !hasBannedWord(t);
}
