// 店點管線的純函式：把 Overpass 回傳的元素比對成通路店點、清理門市名、去重、把關、輸出。
// 不連網路、不讀寫檔（那些在 fetch-places.mjs）。資料格式見 docs/DATA_SCHEMA.md 與 data/geo/README.md。
//
// Overpass 回傳的內容（名稱、品牌等標記）是任何人都能編輯的外部資料：
// 這裡只拿來和對照表比對；會寫進快照的只有通路 id、元素編號、座標，以及通過正面表列（geo.js 的 validBranch()）的門市名。
import { inTaiwan, distanceM, toE5, validBranch, hasBannedWord, norm } from '../src/assets/geo.js';

/**
 * 正規化：NFKC → 小寫 →「臺」改「台」→ 去掉空白與 -－‐·・.'’_。例：'7-ELEVEN' → '7eleven'、'7－11' → '711'。
 * 實作在 src/assets/geo.js（validBranch() 檢查禁用字樣也要用，而瀏覽器端不能匯入 scripts/ 底下的檔）。
 */
export { norm };

// 第一版的門市名字元規則。現在只用在兩個地方：去重時判斷「是不是同一個門市名」（不輸出），
// 以及過渡期的 validatePlacesDoc()。會寫進快照的門市名一律要過 validBranch()。
const LEGACY_BRANCH_RE = /^[\p{Script=Han}\p{L}\p{N} \-()（）]{1,24}$/u;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const OSM_RE = /^(?:[nwr][1-9]\d{0,17}|x[1-9]\d{0,5})$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ABBR_RE = /^[\p{L}\p{N}-]{1,4}$/u;
const TYPE_RE = /^[a-z_]+=[a-z0-9_]+$/;
const WIKIDATA_RE = /^Q[1-9]\d*$/;
/** 查詢批次的代號。對照表的 batch 必須是其中之一，或 null（不靠查詢、只由 overrides.json 指定的通路）。 */
export const BATCH_IDS = ['A', 'B', 'C', 'D', 'E', 'F'];

const BRAND_FIELDS = ['brand', 'brand:zh', 'brand:en'];
const NAME_FIELDS = ['name', 'name:zh', 'name:en', 'official_name'];
const TYPE_KEYS = ['shop', 'amenity', 'tourism', 'leisure', 'office'];
const LETTER = { node: 'n', way: 'w', relation: 'r' };

const tagsOf = (el) => (el && el.tags && typeof el.tags === 'object' ? el.tags : {});
const str = (v) => (typeof v === 'string' ? v : '');

/** 元素的來源編號：'n123'、'w456'、'r789'；型別或 id 不對回 ''。 */
export function osmRef(el) {
  const letter = el && LETTER[el.type];
  return letter && Number.isSafeInteger(el.id) && el.id > 0 ? `${letter}${el.id}` : '';
}

/** 元素的類型標記（'shop=convenience' 這種字串）。 */
export function typesOf(el) {
  const tags = tagsOf(el);
  const out = [];
  for (const k of TYPE_KEYS) if (typeof tags[k] === 'string' && tags[k]) out.push(`${k}=${tags[k]}`);
  return out;
}

function matchOne(el, brand, kinds) {
  if (!Array.isArray(brand.types) || !brand.types.some((t) => kinds.includes(t))) return null;
  const tags = tagsOf(el);
  const brandVals = BRAND_FIELDS.map((f) => norm(tags[f])).filter(Boolean);
  const nameVals = NAME_FIELDS.map((f) => norm(tags[f])).filter(Boolean);
  const opVals = brand.operator ? [norm(tags.operator)].filter(Boolean) : [];
  const all = [...brandVals, ...nameVals, ...opVals];
  if ((brand.exclude || []).some((x) => x && all.some((v) => v.includes(x)))) return null;
  // match：'prefix'（預設）是「以 names 之一開頭」，'contains' 是「包含 names 之一」（名稱常帶地名前綴的百貨用）
  const hit = brand.match === 'contains' ? (v, n) => v.includes(n) : (v, n) => v.startsWith(n);
  const has = (vals) => (brand.names || []).some((n) => n && vals.some((v) => hit(v, n)));
  if (str(tags['brand:wikidata']) && (brand.wikidata || []).includes(tags['brand:wikidata'])) return 'wikidata';
  if (has(brandVals)) return 'brand';
  if (has(nameVals)) return 'name';
  if (has(opVals)) return 'operator';
  return null;
}

const BY_RANK = { wikidata: 0, brand: 1, name: 2, operator: 3 };

/**
 * 元素屬於哪個通路。
 * 每個通路的比對方式看它的 match：'prefix'（預設）是 brand／name 系列欄位正規化後以 names 之一開頭，
 * 'contains' 是包含 names 之一（名稱常帶地名或母品牌前綴的百貨用）。元素的類型要在通路的 types 裡，exclude 命中就不算。
 * 證據強的優先：brand:wikidata → brand 系列 → name 系列 → operator；同一層級有多個通路符合時取 brands 陣列前面的。
 * （實測有 name 與 brand 互相矛盾的元素，例如 name:zh 寫全家、brand 與 brand:wikidata 都是 OK 超商：以 brand 為準。）
 * 同時符合的其他通路記在 also。
 * 回傳 { channel, branch, by: 'wikidata'|'brand'|'name'|'operator', also: [通路 id] }，都不符合回 null。
 */
export function matchElement(el, brands) {
  const kinds = typesOf(el);
  if (!kinds.length) return null;
  const hits = [];
  for (const b of brands) {
    const by = matchOne(el, b, kinds);
    if (by) hits.push({ brand: b, by });
  }
  if (!hits.length) return null;
  let best = hits[0];
  for (const h of hits) if (BY_RANK[h.by] < BY_RANK[best.by]) best = h;
  return { channel: best.brand.channel, branch: cleanBranch(el, best.brand), by: best.by, also: hits.filter((h) => h !== best).map((h) => h.brand.channel) };
}

// 從原字串開頭去掉品牌名（比對用正規化後的字串，所以 '7-ELEVEN 松高門市'、'7－11松高門市' 都去得掉）。
// 品牌名之後緊接的全名尾巴（便利商店、福利中心…）一併去掉，否則「全家便利商店松高店」會留下「便利商店松高店」。
const TAILS = ['便利商店', '便利店', '超商', '福利中心', '量販店', '量販', '超市', '百貨公司', '百貨', '加油站', '石油', '咖啡', '漢堡'];
// 去掉品牌名之後只剩這些字，等於沒有門市名
const GENERIC = new Set([...TAILS, '購物中心', '商場', '商店', '門市', '店', '生活館', '藥局', '餐廳', '直營', '加盟', '自助', '含自助', '含自助加油', '股份有限公司']);
const SEP = /^[\s\-－‐—–·・.'’_:：,，、/|@+＋]+|[\s\-－‐—–·・.'’_:：,，、/|@+＋]+$/gu;
function stripBrandPrefix(raw, brand) {
  let s = raw.trim().replace(SEP, '');
  const names = (brand.names || []).filter(Boolean);
  for (let round = 0; round < 3; round++) {
    let cut = 0;
    const chars = [...s];
    let acc = '';
    for (let i = 0; i < chars.length && i < 40; i++) {
      acc += chars[i];
      if (names.includes(norm(acc))) cut = i + 1; // 取最長的那個品牌名
    }
    if (!cut) break;
    s = chars.slice(cut).join('').replace(SEP, '');
    for (const t of TAILS) if (s.startsWith(t) && s.length > t.length) { s = s.slice(t.length).replace(SEP, ''); break; }
  }
  // 整個包在括號裡的（'（松高店）'）去掉外層括號
  const m = /^[(（]([^()（）]+)[)）]$/u.exec(s);
  s = (m ? m[1] : s).replace(/\s+/gu, ' ').trim();
  return GENERIC.has(s) ? '' : s;
}

/**
 * 門市名的三種結果：
 *   branch：會寫進快照的門市名。依序試 branch 欄位、name 去掉品牌字首，取第一個通過 validBranch() 的；都不過是 ''。
 *   label：去重時用來判斷「是不是同一個門市名」的字串（第一版的字元規則，不要求結尾字，不輸出）。
 *          這樣「信義新天地A8」「信義新天地A9」雖然不合正面表列、輸出是空白，去重時仍然知道是兩棟不同的建築。
 *   rejected：有候選名稱卻沒有任何一個通過 validBranch() 時，第一個候選（外部文字，只給報告當樣本，使用前要過濾）。
 */
function branchInfo(el, brand) {
  const tags = tagsOf(el);
  const sources = [str(tags.branch).trim(), str(tags.name).trim()].filter(Boolean);
  let branch = '';
  let rejected = '';
  let label = '';
  sources.forEach((src, i) => {
    const s = stripBrandPrefix(src, brand || {});
    if (!s) return;
    if (i === 0 && LEGACY_BRANCH_RE.test(s) && /\p{Script=Han}/u.test(s)) label = s;
    if (branch) return;
    if (validBranch(s)) branch = s;
    else if (!rejected) rejected = s;
  });
  return { branch, label: label || branch, rejected: branch ? '' : rejected.slice(0, 60) };
}

/**
 * 門市名：優先 branch 欄位，否則 name 去掉品牌字首；不過 validBranch()（geo.js 的正面表列）就回空字串。
 * branch 欄位不過而 name 去掉品牌字首後會過時，用後者（例：branch 是「松高」、name 是「7-ELEVEN 松高門市」）。
 */
export function cleanBranch(el, brand) {
  return branchInfo(el, brand).branch;
}

const LIFECYCLE = ['disused', 'abandoned', 'demolished', 'removed', 'razed'];

/** 元素是否該排除（歇業、廢棄、不對外）。回傳原因字串，不排除回 ''。 */
export function dropReason(el, today) {
  const tags = tagsOf(el);
  if (tags.shop === 'vacant') return 'shop=vacant';
  const oh = str(tags.opening_hours).trim().toLowerCase();
  if (oh === 'closed' || oh === 'off') return `opening_hours=${oh}`;
  for (const p of LIFECYCLE) {
    if (tags[p] === 'yes') return `${p}=yes`;
    for (const k of TYPE_KEYS) if (tags[`${p}:${k}`] !== undefined) return `${p}:${k}`;
  }
  const end = str(tags.end_date).trim();
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(end) && today && end < today.slice(0, end.length)) return 'end_date 已過';
  if (tags.access === 'private' || tags.access === 'no') return `access=${tags.access}`;
  return '';
}

const coordsOf = (el) => {
  const c = el.type === 'node' ? el : el.center;
  return c && Number.isFinite(c.lat) && Number.isFinite(c.lon) ? [c.lat, c.lon] : null;
};

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** 快照的排序：通路 id 升冪，再依來源元素的字母與數字升冪。 */
export function comparePlaces(a, b) {
  return cmpStr(a[0], b[0]) || cmpStr(a[1][0], b[1][0]) || Number(a[1].slice(1)) - Number(b[1].slice(1));
}

/** 「沒比對到」統計用的名稱：品牌優先（同品牌的各分店才會加總在一起），其次名稱、經營者。 */
function labelOf(el) {
  const tags = tagsOf(el);
  const s = str(tags.brand) || str(tags.name) || str(tags['name:zh']) || str(tags.operator);
  return s.replace(/\s+/g, ' ').trim().slice(0, 60) || '（沒有名稱）';
}

/**
 * 把 Overpass 的元素轉成店點。
 * elements：各批回應的 elements 合在一起（同一個元素出現兩次只算一次）；brands：brands.json 的 brands；
 * overrides：overrides.json；opts.today：YYYY-MM-DD（判斷 end_date 用）；
 * opts.onMatch(el, 結果)、opts.onUnmatched(el, 名稱)：選填的回呼（校正對照表、分批統計用）。
 * 回傳 {
 *   places,                          // 已去重、已排序的 [通路, 來源元素, 緯度E5, 經度E5, 門市名]
 *   unmatched: Map<名稱, 次數>,        // 類型在白名單內卻沒比對到任何通路
 *   unmatchedByType: Map<類型, Map<名稱, 次數>>,
 *   dual: [{ osm, channel, also, name }],      // 同時符合兩個以上通路（取 channel）
 *   outside: [{ osm, channel, lat, lng, name }], // 被 inTaiwan() 擋掉
 *   dropped: [{ osm, channel, reason }],        // 歇業、沒有座標、人工排除、去重
 *   by: { 通路: { wikidata, brand, name, operator, assign, add } },
 *   blanked: Map<通路, 樣本[]>,        // 門市名被 validBranch() 清空的樣本，每個通路最多 5 個（外部文字，寫進報告前要過濾）
 *   blankedCount: { 通路: 筆數 },      // 留在 places 裡、門市名被清空的筆數
 * }
 */
export function toPlaces(elements, brands, overrides = {}, opts = {}) {
  const today = opts.today || '';
  const whitelist = new Set(brands.flatMap((b) => b.types || []));
  const brandOf = new Map(brands.map((b) => [b.channel, b]));
  const excluded = new Map((overrides.exclude || []).map((o) => [o.osm, o]));
  const assigned = new Map((overrides.assign || []).map((o) => [o.osm, o]));
  const out = { places: [], unmatched: new Map(), unmatchedByType: new Map(), dual: [], outside: [], dropped: [], by: {}, blanked: new Map(), blankedCount: {} };
  const rejectedOf = new Map(); // 來源元素 → 沒通過 validBranch() 的候選門市名
  const count = (channel, by) => { (out.by[channel] ||= {})[by] = (out.by[channel][by] || 0) + 1; };
  const seen = new Set();
  let raw = [];
  for (const el of Array.isArray(elements) ? elements : []) {
    const osm = osmRef(el);
    if (!osm || seen.has(osm)) continue;
    seen.add(osm);
    if (excluded.has(osm)) { out.dropped.push({ osm, channel: '', reason: '人工排除（overrides.json）' }); continue; }
    let res = null;
    let forcedBranch = ''; // 人工指定時給的門市名（要過 validBranch()）
    const forced = assigned.get(osm);
    if (forced && brandOf.has(forced.channel)) {
      forcedBranch = validBranch(forced.branch) ? forced.branch.trim() : '';
      res = { channel: forced.channel, branch: forcedBranch, by: 'assign', also: [] };
    } else {
      const kinds = typesOf(el);
      if (!kinds.some((k) => whitelist.has(k))) continue;
      res = matchElement(el, brands);
      if (!res) {
        const label = labelOf(el);
        out.unmatched.set(label, (out.unmatched.get(label) || 0) + 1);
        if (opts.onUnmatched) opts.onUnmatched(el, label);
        for (const k of kinds) {
          if (!whitelist.has(k)) continue;
          if (!out.unmatchedByType.has(k)) out.unmatchedByType.set(k, new Map());
          const m = out.unmatchedByType.get(k);
          m.set(label, (m.get(label) || 0) + 1);
        }
        continue;
      }
    }
    const pos = coordsOf(el);
    if (!pos) { out.dropped.push({ osm, channel: res.channel, reason: '沒有座標' }); continue; }
    const why = dropReason(el, today);
    if (why) { out.dropped.push({ osm, channel: res.channel, reason: why }); continue; }
    if (!inTaiwan(pos[0], pos[1])) { out.outside.push({ osm, channel: res.channel, lat: pos[0], lng: pos[1], name: labelOf(el) }); continue; }
    if (res.also.length) out.dual.push({ osm, channel: res.channel, also: res.also, name: labelOf(el) });
    // 人工指定而且給了合格的門市名就用它；其餘情況都從元素自己的標記清理出來
    const info = forcedBranch ? { branch: forcedBranch, label: forcedBranch, rejected: '' } : branchInfo(el, brandOf.get(res.channel));
    res.branch = info.branch;
    if (info.rejected) rejectedOf.set(osm, info.rejected);
    if (opts.onMatch) opts.onMatch(el, res);
    raw.push({ row: [res.channel, osm, toE5(pos[0]), toE5(pos[1]), info.branch, info.label], by: res.by });
  }
  (overrides.add || []).forEach((a, i) => {
    if (!a || !brandOf.has(a.channel) || !Number.isFinite(a.lat) || !Number.isFinite(a.lng) || !inTaiwan(a.lat, a.lng)) {
      out.dropped.push({ osm: `x${i + 1}`, channel: str(a && a.channel), reason: '人工新增的資料不合規則（通路不在對照表或座標不在台灣）' });
      return;
    }
    const branch = validBranch(a.branch) ? a.branch.trim() : '';
    raw.push({ row: [a.channel, `x${i + 1}`, toE5(a.lat), toE5(a.lng), branch, branch], by: 'add' });
  });
  const byOf = new Map(raw.map((r) => [r.row[1], r.by]));
  const kept = dedupe(raw.map((r) => r.row), brands, (gone, keep) => out.dropped.push({ osm: gone[1], channel: gone[0], reason: `與 ${keep[1]} 重複` }));
  for (const p of kept) {
    count(p[0], byOf.get(p[1]));
    const sample = rejectedOf.get(p[1]);
    if (sample === undefined) continue;
    out.blankedCount[p[0]] = (out.blankedCount[p[0]] || 0) + 1;
    if (!out.blanked.has(p[0])) out.blanked.set(p[0], []);
    if (out.blanked.get(p[0]).length < 5) out.blanked.get(p[0]).push(sample);
  }
  out.places = kept.map((p) => p.slice(0, 5)); // 第六欄（去重用的名稱）不輸出
  return out;
}

/**
 * 去重：同一個通路在 dedupeM 公尺內只留一筆（優先留有門市名的、節點、編號小的）。
 * dedupeSameBranch 為真的通路（百貨）只有在門市名相同、或其中一筆沒有門市名時才合併：
 * 信義新天地 A4、A8、A9、A11 是不同建築，不能因為靠得近就併成一筆。
 * 每一列可以多帶第六欄「比較用的名稱」（toPlaces() 內部使用：不合正面表列、輸出是空白的名稱，
 * 去重時仍然拿來分辨是不是同一家）；沒有第六欄就用門市名。
 * 回傳已排序的陣列（原本的列，不複製）。onDrop(被丟掉的, 留下的) 選填。
 */
export function dedupe(places, brands, onDrop) {
  const brandOf = new Map(brands.map((b) => [b.channel, b]));
  const dedupeName = (p) => (typeof p[5] === 'string' ? p[5] : p[4]);
  const order = (p) => [p[4] ? 0 : dedupeName(p) ? 1 : 2, p[1][0] === 'n' ? 0 : p[1][0] === 'x' ? 1 : 2];
  const sorted = [...places].sort((a, b) => {
    const [a1, a2] = order(a);
    const [b1, b2] = order(b);
    return cmpStr(a[0], b[0]) || a1 - b1 || a2 - b2 || comparePlaces(a, b);
  });
  const kept = [];
  const grids = new Map();
  for (const p of sorted) {
    const b = brandOf.get(p[0]);
    const limit = b && Number.isFinite(b.dedupeM) ? b.dedupeM : 25;
    const sameBranchOnly = !!(b && b.dedupeSameBranch);
    // 1 E5 在台灣的緯度約 1.11 公尺、經度約 1.0 公尺：格子邊長取 limit × 1.1 個 E5，查九宮格就不會漏
    const size = Math.max(50, Math.ceil(limit * 1.1));
    if (!grids.has(p[0])) grids.set(p[0], new Map());
    const grid = grids.get(p[0]);
    const gx = Math.floor(p[3] / size);
    const gy = Math.floor(p[2] / size);
    let dup = null;
    for (let x = gx - 1; x <= gx + 1 && !dup; x++) {
      for (let y = gy - 1; y <= gy + 1 && !dup; y++) {
        for (const q of grid.get(`${x}_${y}`) || []) {
          if (sameBranchOnly && dedupeName(q) !== dedupeName(p) && dedupeName(q) && dedupeName(p)) continue;
          if (distanceM(p[2] / 1e5, p[3] / 1e5, q[2] / 1e5, q[3] / 1e5) <= limit) { dup = q; break; }
        }
      }
    }
    if (dup) { if (onDrop) onDrop(p, dup); continue; }
    const key = `${gx}_${gy}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(p);
    kept.push(p);
  }
  return kept.sort(comparePlaces);
}

const countBy = (places) => {
  const m = new Map();
  for (const p of places) m.set(p[0], (m.get(p[0]) || 0) + 1);
  return m;
};

/**
 * 把關：決定每個通路用新資料、沿用舊資料或不收，以及整次要不要放棄。
 * prev：上一份快照 { places, meta } 或 null；next：{ places, generatedAt, osmBase }；
 * failedBatches：失敗的查詢批次；acceptDrop：這一次明確放行的通路 id。
 * 回傳 { places, meta, carried: [{ channel, reason }], rejected: [{ channel, reason }], abort, reasons: [] }。
 * abort 為真時 places 是空陣列，呼叫端不可寫檔。
 */
export function gate(prev, next, brands, { failedBatches = [], acceptDrop = [] } = {}) {
  const failed = new Set(failedBatches);
  const accept = new Set(acceptDrop);
  const prevPlaces = prev && Array.isArray(prev.places) ? prev.places : [];
  const prevMeta = (prev && prev.meta && prev.meta.channels) || {};
  const prevDate = (prev && ((prev.meta && prev.meta.generatedAt) || prev.generatedAt)) || null;
  const oldN = countBy(prevPlaces);
  const newN = countBy(next.places);
  const known = new Set(brands.map((b) => b.channel));
  const carried = [];
  const rejected = [];
  const reasons = [];
  const places = [];
  const channels = {};
  for (const b of brands) {
    const ch = b.channel;
    const o = oldN.get(ch) || 0;
    const n = newN.get(ch) || 0;
    const useNew = () => {
      if (!n) return;
      for (const p of next.places) if (p[0] === ch) places.push(p);
      channels[ch] = { count: n, fetchedAt: next.generatedAt, carried: false };
    };
    const carry = (reason) => {
      for (const p of prevPlaces) if (p[0] === ch) places.push(p);
      channels[ch] = { count: o, fetchedAt: (prevMeta[ch] && prevMeta[ch].fetchedAt) || prevDate || next.generatedAt, carried: true };
      carried.push({ channel: ch, reason });
    };
    if (b.batch && failed.has(b.batch)) {
      if (o) carry(`第 ${b.batch} 批查詢失敗，沿用上一份的 ${o} 筆`);
      else rejected.push({ channel: ch, reason: `第 ${b.batch} 批查詢失敗，而且沒有舊資料可沿用` });
      continue;
    }
    if (accept.has(ch)) {
      if (!n && o) reasons.push(`${ch}：已放行，這一輪 0 筆，從快照移除（上一份 ${o} 筆）`);
      else if (o) reasons.push(`${ch}：已放行，${o} → ${n} 筆`);
      useNew();
      continue;
    }
    if (o) {
      const floor = o >= 20 ? Math.ceil(o * 0.8) : Math.max(1, o - 3);
      if (n < floor) carry(`新資料 ${n} 筆低於門檻 ${floor} 筆（上一份 ${o} 筆），沿用上一份`);
      else useNew();
      continue;
    }
    const [lo, hi] = Array.isArray(b.expect) ? b.expect : [1, Infinity];
    if (n < lo || n > hi) rejected.push({ channel: ch, reason: `沒有舊資料，新資料 ${n} 筆不在預期範圍 ${lo} 到 ${hi} 筆內，這一輪不收` });
    else useNew();
  }
  for (const [ch, o] of oldN) if (!known.has(ch)) reasons.push(`${ch}：對照表已沒有這個通路，上一份的 ${o} 筆不再保留`);
  // 總量檢查不算「已放行」與「對照表已移除」的通路：那是人明確決定的變動
  const skip = (ch) => accept.has(ch) || !known.has(ch);
  const oldTotal = [...oldN].reduce((s, [ch, v]) => s + (skip(ch) ? 0 : v), 0);
  const newTotal = places.reduce((s, p) => s + (skip(p[0]) ? 0 : 1), 0);
  let abort = false;
  if (!places.length) { abort = true; reasons.push('結果是 0 筆：整次放棄，不寫出空的快照'); }
  else if (oldTotal && newTotal < Math.ceil(oldTotal * 0.85)) {
    abort = true;
    reasons.push(`套用沿用之後共 ${newTotal} 筆，低於上一份 ${oldTotal} 筆的 85%（${Math.ceil(oldTotal * 0.85)} 筆）：整次放棄`);
  }
  if (abort) return { places: [], meta: null, carried, rejected, abort, reasons };
  places.sort(comparePlaces);
  const sortedChannels = {};
  for (const ch of Object.keys(channels).sort(cmpStr)) sortedChannels[ch] = channels[ch];
  const meta = { v: 1, generatedAt: next.generatedAt, osmBase: next.osmBase ?? null, total: places.length, channels: sortedChannels };
  return { places, meta, carried, rejected, abort, reasons };
}

// 授權與出處跟著 fixture 走：示範資料是虛構的，不掛 OpenStreetMap 的名字。
const LICENSE_REAL = 'ODbL-1.0';
const ATTRIBUTION_REAL = '© OpenStreetMap contributors';
const LICENSE_FIXTURE = 'none';
const ATTRIBUTION_FIXTURE = '示範用的虛構店點';

/**
 * 快照的文字內容：固定欄位順序、依 comparePlaces 排序、一筆一行。同一份輸入逐位元相同。
 * doc：{ fixture, generatedAt, osmBase, places }。license 與 attribution 由 fixture 決定，不看 doc 上的值：
 * 真實資料是 ODbL-1.0／© OpenStreetMap contributors；示範資料是 none／示範用的虛構店點。
 */
export function serialize(doc) {
  const fixture = !!doc.fixture;
  const head = `{"v":1,"fixture":${fixture ? 'true' : 'false'},"license":${JSON.stringify(fixture ? LICENSE_FIXTURE : LICENSE_REAL)},"attribution":${JSON.stringify(fixture ? ATTRIBUTION_FIXTURE : ATTRIBUTION_REAL)},\n`
    + `"generatedAt":${JSON.stringify(doc.generatedAt)},"osmBase":${JSON.stringify(doc.osmBase ?? null)},"places":[\n`;
  const rows = [...doc.places].sort(comparePlaces).map((p) => JSON.stringify([p[0], p[1], p[2], p[3], p[4]]));
  return `${head}${rows.join(',\n')}\n]}\n`;
}

/** meta.json 的文字內容。 */
export function serializeMeta(meta) {
  const rows = Object.entries(meta.channels).map(([ch, v]) => ` ${JSON.stringify(ch)}:${JSON.stringify({ count: v.count, fetchedAt: v.fetchedAt, carried: !!v.carried })}`);
  return `{"v":1,"generatedAt":${JSON.stringify(meta.generatedAt)},"osmBase":${JSON.stringify(meta.osmBase ?? null)},"total":${meta.total},\n"channels":{\n${rows.join(',\n')}\n}}\n`;
}

/**
 * 把不合正面表列的門市名清成空字串（座標與通路不動）。
 * 用途：validBranch() 的規則變嚴之後，舊快照裡會有現在不合規則的門市名；
 * 管線讀上一份快照當比較基準、或站方要先把現有快照整理成合格的內容時用。
 * 回傳 { places: 新陣列（不改動輸入）, blanked: 被清空的筆數 }。
 */
export function scrubBranches(places) {
  let blanked = 0;
  const out = (Array.isArray(places) ? places : []).map((p) => {
    if (!Array.isArray(p) || p[4] === '' || (typeof p[4] === 'string' && validBranch(p[4]) && p[4] === p[4].trim())) return p;
    blanked++;
    return [p[0], p[1], p[2], p[3], '', ...p.slice(5)];
  });
  return { places: out, blanked };
}

/** 壞掉的筆數超過總數的這個比例（1%），整份快照視為不可用。正好 1% 還算可用。 */
export const BAD_ROW_LIMIT = 0.01;

// validatePlaces() 與過渡期的 validatePlacesDoc() 共用的核心。
// rule.branchOk：門市名（非空字串）合不合規則；rule.dupKey：判斷「同一來源元素重複」用的鍵。
function checkPlaces(doc, ctx, rule) {
  const res = { errors: [], warnings: [], skipChannels: new Set(), structural: false, badRows: [], total: 0, unusable: true, places: [] };
  const fatal = [];
  const rowErrors = [];
  const finish = () => {
    res.errors = [...fatal, ...rowErrors];
    res.structural = fatal.length > 0;
    res.unusable = res.structural || res.badRows.length * Math.round(1 / BAD_ROW_LIMIT) > res.total; // 用整數比較，避開浮點誤差
    return res;
  };
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) { fatal.push('places.json: 必須是物件'); return finish(); }
  if (doc.v !== 1) fatal.push('places.json: v 必須是 1');
  if (typeof doc.fixture !== 'boolean') fatal.push('places.json: fixture 必須是布林值');
  else if (doc.fixture) {
    if (doc.license !== LICENSE_FIXTURE) fatal.push(`places.json: 示範資料（fixture 為真）的 license 必須是 ${LICENSE_FIXTURE}`);
    if (doc.attribution !== ATTRIBUTION_FIXTURE) fatal.push(`places.json: 示範資料（fixture 為真）的 attribution 必須是「${ATTRIBUTION_FIXTURE}」，不可以掛 OpenStreetMap 的名字`);
  } else {
    if (doc.license !== LICENSE_REAL) fatal.push(`places.json: license 必須是 ${LICENSE_REAL}`);
    if (typeof doc.attribution !== 'string' || !doc.attribution.includes('OpenStreetMap')) fatal.push('places.json: attribution 必須標示 OpenStreetMap');
  }
  if (typeof doc.generatedAt !== 'string' || !DAY_RE.test(doc.generatedAt) || Number.isNaN(Date.parse(doc.generatedAt))) fatal.push('places.json: generatedAt 必須是 YYYY-MM-DD');
  if (doc.osmBase !== null && (typeof doc.osmBase !== 'string' || Number.isNaN(Date.parse(doc.osmBase)))) fatal.push('places.json: osmBase 必須是時間字串或 null');
  if (!Array.isArray(doc.places)) { fatal.push('places.json: places 必須是陣列'); return finish(); }
  res.total = doc.places.length;

  const bad = new Set();
  const counts = new Map(); // 通路 id（格式正確的）→ 筆數
  const seen = new Set();
  let prev = null;
  let unsorted = false;
  for (const [i, p] of doc.places.entries()) {
    const why = [];
    let ch = null;
    let osm = null;
    if (!Array.isArray(p) || p.length !== 5) why.push('必須是 5 個欄位的陣列');
    else {
      const [c, o, lat, lng, branch] = p;
      if (typeof c !== 'string' || !ID_RE.test(c)) why.push('通路 id 格式錯誤'); else ch = c;
      if (typeof o !== 'string' || !OSM_RE.test(o)) why.push('來源元素格式錯誤'); else osm = o;
      if (!Number.isInteger(lat) || !Number.isInteger(lng)) why.push('座標不是整數');
      else if (!inTaiwan(lat / 1e5, lng / 1e5)) why.push('座標不在台灣');
      if (typeof branch !== 'string') why.push('門市名必須是字串');
      else if (branch !== '' && (branch !== branch.trim() || !rule.branchOk(branch))) why.push('門市名不合規則');
      if (ch) counts.set(ch, (counts.get(ch) || 0) + 1);
      if (ch && osm) {
        const key = rule.dupKey(ch, osm);
        if (seen.has(key)) why.push('來源元素重複');
        seen.add(key);
        if (prev && !unsorted && comparePlaces(prev, p) > 0) { unsorted = true; fatal.push(`places.json: 排序不對（第 ${i + 1} 筆應該排在前一筆之前；要依通路 id、來源元素升冪）`); }
        prev = p;
      }
    }
    if (why.length) {
      bad.add(i);
      rowErrors.push(`places.json: 第 ${i + 1} 筆${ch && osm ? `（${ch} ${osm}）` : ''}${why.join('、')}`);
    }
  }
  res.badRows = [...bad];
  if (ctx.meta !== undefined) {
    const t = ctx.meta && typeof ctx.meta === 'object' ? ctx.meta.total : undefined;
    if (t !== res.total) fatal.push(`places.json: meta.json 的 total（${Number.isInteger(t) ? t : '沒有或不是整數'}）和快照的 ${res.total} 筆不符`);
  }

  // 政策性過濾：整個通路略過，不算錯誤
  const table = Array.isArray(ctx.channels) ? new Map(ctx.channels.filter((c) => c && typeof c.id === 'string').map((c) => [c.id, c])) : null;
  const empty = new Set(ctx.emptyIds || []);
  for (const ch of [...counts.keys()].sort(cmpStr)) {
    let why = '';
    if (table && !table.has(ch)) why = '不在通路表裡';
    else if (table && table.get(ch).kind === 'online') why = '是純線上通路';
    else if (empty.has(ch)) why = '目前沒有任何回饋資料';
    if (!why) continue;
    res.skipChannels.add(ch);
    res.warnings.push(`places.json: 通路 ${ch} ${why}，略過它的 ${counts.get(ch)} 筆店點`);
  }
  finish();
  if (!res.unusable) res.places = doc.places.filter((p, i) => !bad.has(i) && !res.skipChannels.has(p[0]));
  return res;
}

/**
 * 檢查店點快照，把問題分成兩類。管線寫檔前、validate-site-data.mjs、build.mjs 共用這一份邏輯。
 *
 * doc：places.json 解析後的物件。
 * ctx（都選填；直接給陣列時當成 channels）：
 *   channels：通路表（data/site/channels.json 的 channels 陣列，每筆至少有 id 與 kind）。沒給就不做通路表的過濾。
 *   emptyIds：沒有任何回饋資料的通路 id（Set 或陣列；只有建置知道）。
 *   meta：meta.json 解析後的物件。有給就檢查 meta.total 和快照筆數相符（不符是結構性錯誤）。
 *
 * 回傳 {
 *   errors,        // 資料完整性問題的訊息：結構性錯誤在前，之後每筆壞資料一則（訊息不含門市名等外部文字）
 *   warnings,      // 政策性過濾的訊息：每個被略過的通路一則
 *   skipChannels,  // Set<通路 id>：通路不在通路表裡、是純線上（kind 為 online）、或在 emptyIds 裡。整個通路略過，不算錯誤、不計入 1%
 *   structural,    // 有結構性錯誤：不是物件、v 不是 1、fixture／license／attribution／generatedAt／osmBase 不對、
 *                  // places 不是陣列、排序不對、meta.total 與筆數不符
 *   badRows,       // 壞掉的列在 doc.places 裡的位置（0 起算，升冪）：欄位數或型別不對、通路 id 或來源元素格式不對、
 *                  // 座標不是整數或 inTaiwan() 為否、門市名不過 validBranch()（空字串可以）、同一來源元素重複
 *   total,         // doc.places 的筆數
 *   unusable,      // 這份快照不可用：structural 為真，或壞掉的筆數超過總數的 1%（BAD_ROW_LIMIT）
 *   places,        // 可以用的列：去掉 badRows 與 skipChannels 的通路之後的 doc.places（順序不變）；unusable 時是空陣列
 * }
 *
 * 呼叫端的處理（規格 4.7）：warnings 印出來、建置照常；unusable 時這次建置不輸出地圖（GEO_STRICT=1 才中止）；
 * 否則用 places，badRows.length 大於 0 時印出丟掉幾筆。
 */
export function validatePlaces(doc, ctx = {}) {
  const c = Array.isArray(ctx) ? { channels: ctx } : (ctx && typeof ctx === 'object' ? ctx : {});
  return checkPlaces(doc, c, { branchOk: validBranch, dupKey: (ch, osm) => osm });
}

/**
 * 過渡期保留給 fetch-places.mjs 的舊介面，管線升級到第二版後移除。新的呼叫端請用 validatePlaces()。
 * 和 validatePlaces() 的差別：門市名只檢查第一版的字元規則（所以讀得進第一版管線寫出的快照）、
 * 「重複」以通路加來源元素判斷、channelIds 有給時通路不在清單裡算錯誤。回傳錯誤訊息陣列。
 * @deprecated
 */
export function validatePlacesDoc(doc, { channelIds } = {}) {
  const r = checkPlaces(doc, {}, { branchOk: (s) => LEGACY_BRANCH_RE.test(s), dupKey: (ch, osm) => `${ch}|${osm}` });
  const errors = [...r.errors];
  if (channelIds && doc && Array.isArray(doc.places)) {
    const allow = new Set(channelIds);
    for (const [i, p] of doc.places.entries()) {
      if (Array.isArray(p) && typeof p[0] === 'string' && ID_RE.test(p[0]) && !allow.has(p[0])) errors.push(`places.json: 第 ${i + 1} 筆通路不在允許的清單：${p[0]}`);
    }
  }
  return errors;
}

/**
 * 檢查 meta.json；有給快照（placesDoc）就一併檢查兩邊一致。回傳錯誤訊息陣列。
 * 第二版新增的兩個欄位都是選填：pending（待觀察的新元素，每筆是快照的五欄加「第一次看到的日期」）
 * 與 areasChecked（布林值）。有出現才檢查格式。
 */
export function validateMeta(meta, placesDoc) {
  const errors = [];
  if (!meta || typeof meta !== 'object' || meta.v !== 1) return ['meta.json: v 必須是 1'];
  if (typeof meta.generatedAt !== 'string' || !DAY_RE.test(meta.generatedAt)) errors.push('meta.json: generatedAt 必須是 YYYY-MM-DD');
  if (!Number.isInteger(meta.total) || meta.total < 0) errors.push('meta.json: total 必須是非負整數');
  if (meta.areasChecked !== undefined && typeof meta.areasChecked !== 'boolean') errors.push('meta.json: areasChecked 必須是布林值');
  if (meta.pending !== undefined) {
    if (!Array.isArray(meta.pending)) errors.push('meta.json: pending 必須是陣列');
    else {
      for (const [i, p] of meta.pending.entries()) {
        const ok = Array.isArray(p) && p.length === 6 && typeof p[0] === 'string' && ID_RE.test(p[0]) && typeof p[1] === 'string' && OSM_RE.test(p[1])
          && Number.isInteger(p[2]) && Number.isInteger(p[3]) && inTaiwan(p[2] / 1e5, p[3] / 1e5)
          && typeof p[4] === 'string' && (p[4] === '' || (validBranch(p[4]) && p[4] === p[4].trim())) && typeof p[5] === 'string' && DAY_RE.test(p[5]);
        if (!ok) { errors.push(`meta.json: pending 第 ${i + 1} 筆格式不對（要是快照的五個欄位加第一次看到的日期）`); if (errors.length > 20) break; }
      }
    }
  }
  if (!meta.channels || typeof meta.channels !== 'object') return [...errors, 'meta.json: channels 必須是物件'];
  let sum = 0;
  for (const [ch, v] of Object.entries(meta.channels)) {
    if (!ID_RE.test(ch)) errors.push(`meta.json: 通路 id 格式錯誤 ${JSON.stringify(ch)}`);
    if (!v || !Number.isInteger(v.count) || v.count < 1) errors.push(`meta.json: ${ch} 的 count 必須是正整數`);
    else sum += v.count;
    if (!v || typeof v.fetchedAt !== 'string' || !DAY_RE.test(v.fetchedAt)) errors.push(`meta.json: ${ch} 的 fetchedAt 必須是 YYYY-MM-DD`);
    if (!v || typeof v.carried !== 'boolean') errors.push(`meta.json: ${ch} 的 carried 必須是布林值`);
  }
  if (sum !== meta.total) errors.push(`meta.json: 各通路筆數合計 ${sum} 和 total ${meta.total} 不同`);
  if (placesDoc && Array.isArray(placesDoc.places)) {
    if (placesDoc.places.length !== meta.total) errors.push(`meta.json: total ${meta.total} 和快照的 ${placesDoc.places.length} 筆不同`);
    const n = countBy(placesDoc.places);
    for (const [ch, c] of n) if (!meta.channels[ch] || meta.channels[ch].count !== c) errors.push(`meta.json: ${ch} 的筆數和快照不同`);
  }
  return errors;
}

/**
 * 檢查品牌對照表，把問題分成兩類（validate-site-data.mjs 用）。
 * channels：通路表的 channels 陣列（選填；有給才檢查通路存在而且不是純線上）。
 * 回傳 { errors, warnings }：
 *   errors：格式問題（人工維護的檔，錯了要修）——channel、abbr、batch、types、match、wikidata、names 與 exclude
 *           沒有正規化（norm(x) !== x）、operator、expect、dedupeM、dedupeSameBranch、note、channel 重複。
 *   warnings：通路不在通路表裡、或是純線上通路（通路表每天會重新合併，這不算對照表寫錯）。
 */
export function checkBrands(doc, channels) {
  const errors = [];
  const warnings = [];
  if (!doc || doc.v !== 1 || !Array.isArray(doc.brands)) return { errors: ['brands.json: 必須是 { v: 1, brands: [...] }'], warnings };
  const kind = Array.isArray(channels) ? new Map(channels.filter((c) => c && typeof c.id === 'string').map((c) => [c.id, c.kind])) : null;
  const seen = new Set();
  for (const [i, b] of doc.brands.entries()) {
    const at = `brands.json: 第 ${i + 1} 筆${b && typeof b.channel === 'string' && ID_RE.test(b.channel) ? `（${b.channel}）` : ''}`;
    if (!b || typeof b !== 'object') { errors.push(`${at} 必須是物件`); continue; }
    if (typeof b.channel !== 'string' || !ID_RE.test(b.channel)) { errors.push(`${at} channel 格式錯誤`); continue; }
    if (seen.has(b.channel)) errors.push(`${at} channel 重複`);
    seen.add(b.channel);
    if (kind) {
      if (!kind.has(b.channel)) warnings.push(`${at} 通路不在通路表裡`);
      else if (kind.get(b.channel) === 'online') warnings.push(`${at} 是純線上通路，不上地圖`);
    }
    if (typeof b.abbr !== 'string' || !ABBR_RE.test(b.abbr)) errors.push(`${at} abbr 必須是 1 到 4 個字（字母、數字、連字號）`);
    if (b.batch !== null && !BATCH_IDS.includes(b.batch)) errors.push(`${at} batch 必須是 A 到 F 或 null`);
    if (!Array.isArray(b.types) || !b.types.every((t) => typeof t === 'string' && TYPE_RE.test(t))) errors.push(`${at} types 必須是 key=value 字串的陣列`);
    else if (b.batch !== null && !b.types.length) errors.push(`${at} 有查詢批次就必須有 types`);
    if (b.match !== undefined && b.match !== 'prefix' && b.match !== 'contains') errors.push(`${at} match 必須是 prefix 或 contains（省略就是 prefix）`);
    if (!Array.isArray(b.wikidata) || !b.wikidata.every((w) => typeof w === 'string' && WIKIDATA_RE.test(w))) errors.push(`${at} wikidata 必須是 Q 開頭代號的陣列`);
    for (const f of ['names', 'exclude']) {
      if (!Array.isArray(b[f]) || !b[f].every((s) => typeof s === 'string' && s && s === norm(s))) errors.push(`${at} ${f} 必須是已正規化的非空字串陣列`);
    }
    if (typeof b.operator !== 'boolean') errors.push(`${at} operator 必須是布林值`);
    if (!Array.isArray(b.expect) || b.expect.length !== 2 || !b.expect.every((n) => Number.isInteger(n) && n >= 0) || b.expect[0] > b.expect[1]) errors.push(`${at} expect 必須是 [下限, 上限]（非負整數，下限不大於上限）`);
    if (!Number.isFinite(b.dedupeM) || b.dedupeM < 0 || b.dedupeM > 500) errors.push(`${at} dedupeM 必須是 0 到 500 的數字`);
    if (b.dedupeSameBranch !== undefined && typeof b.dedupeSameBranch !== 'boolean') errors.push(`${at} dedupeSameBranch 必須是布林值`);
    if (b.note !== undefined && (typeof b.note !== 'string' || [...b.note].length > 60 || /[<>&"'`]/.test(b.note))) errors.push(`${at} note 必須是 60 字內的純文字`);
  }
  return { errors, warnings };
}

/**
 * 過渡期保留給 fetch-places.mjs 的舊介面：把 checkBrands() 的 errors 與 warnings 合成一個陣列回傳
 * （通路不在通路表或是純線上，在這裡仍然算錯誤）。新的呼叫端請用 checkBrands()。
 * @deprecated
 */
export function validateBrands(doc, channels) {
  const r = checkBrands(doc, channels);
  return [...r.errors, ...r.warnings];
}

/**
 * 檢查人工覆寫檔。brands：選填（brands.json 的 brands 陣列），有給就檢查通路在對照表裡。回傳錯誤訊息陣列。
 * 每筆必填 reason；add 的座標要 inTaiwan()；assign 與 add 的 branch（選填）要過 validBranch()。
 */
export function validateOverrides(doc, brands) {
  const errors = [];
  if (!doc || doc.v !== 1) return ['overrides.json: v 必須是 1'];
  const known = brands ? new Set(brands.map((b) => b.channel)) : null;
  const reason = (o, at) => { if (!o || typeof o.reason !== 'string' || !o.reason.trim()) errors.push(`${at} 必須填 reason`); };
  const branch = (o, at) => { if (o && o.branch !== undefined && !validBranch(o.branch)) errors.push(`${at} branch 不合門市名的規則（結尾要是店、門市、館、站等，見 geo.js 的 validBranch）`); };
  for (const k of ['exclude', 'assign', 'add']) if (!Array.isArray(doc[k])) errors.push(`overrides.json: ${k} 必須是陣列`);
  for (const [i, o] of (Array.isArray(doc.exclude) ? doc.exclude : []).entries()) {
    const at = `overrides.json: exclude 第 ${i + 1} 筆`;
    reason(o, at);
    if (!o || typeof o.osm !== 'string' || !/^[nwr][1-9]\d*$/.test(o.osm)) errors.push(`${at} osm 格式錯誤`);
  }
  for (const [i, o] of (Array.isArray(doc.assign) ? doc.assign : []).entries()) {
    const at = `overrides.json: assign 第 ${i + 1} 筆`;
    reason(o, at);
    if (!o || typeof o.osm !== 'string' || !/^[nwr][1-9]\d*$/.test(o.osm)) errors.push(`${at} osm 格式錯誤`);
    if (!o || typeof o.channel !== 'string' || (known && !known.has(o.channel))) errors.push(`${at} channel 不在對照表`);
    branch(o, at);
  }
  for (const [i, o] of (Array.isArray(doc.add) ? doc.add : []).entries()) {
    const at = `overrides.json: add 第 ${i + 1} 筆`;
    reason(o, at);
    if (!o || typeof o.channel !== 'string' || (known && !known.has(o.channel))) errors.push(`${at} channel 不在對照表`);
    if (!o || !Number.isFinite(o.lat) || !Number.isFinite(o.lng) || !inTaiwan(o.lat, o.lng)) errors.push(`${at} 座標不在台灣`);
    branch(o, at);
  }
  return errors;
}

const AREA_KINDS = ['city', 'district', 'station'];
const DISTRICT_RE = /^[\p{Script=Han}]{1,5}[區鄉鎮市]$/u;
const AREA_GROUP_RE = /^[\p{Script=Han}]{2,3}[縣市]$/u;
const AREA_NAME_RE = /^[\p{Script=Han}A-Za-z0-9 ()（）]{1,20}$/u;

/**
 * 管線從 OpenStreetMap 產生的鄉鎮市區地名合不合規則：一到五個漢字加「區、鄉、鎮、市」，而且不含禁用字樣。
 * （規格寫的是二到五個漢字；台中、台南、新竹、嘉義有東區、南區、西區、北區、中區，實測 12 筆，所以放寬成一到五個。）
 */
export function validAreaName(s) {
  return typeof s === 'string' && DISTRICT_RE.test(s) && !hasBannedWord(s);
}

/**
 * 檢查地名表（data/geo/areas.seed.json 或管線產生的 areas.json）。回傳錯誤訊息陣列。
 * 格式：{ v: 1, src: 'seed' | 'osm', areas: [{ id, name, group, lat, lng, kind }] }
 *   id 符合 ^[a-z0-9][a-z0-9-]*$ 而且不重複；kind 是 city、district、station 之一；group 是縣市名；
 *   座標要 inTaiwan()；一定要有 taipei-main-station（「先用台北車站示範」按鈕用）。
 *   name：kind 是 district 而且 src 是 osm 的（來自 OpenStreetMap）要過 validAreaName()；
 *         其餘（站方自編的縣市中心與車站）是 1 到 20 個字的漢字、英數、空白與括號，不含禁用字樣。
 * label：訊息開頭的檔名，預設 'areas.json'。
 */
export function validateAreas(doc, { label = 'areas.json' } = {}) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || doc.v !== 1) return [`${label}: v 必須是 1`];
  if (doc.src !== 'seed' && doc.src !== 'osm') errors.push(`${label}: src 必須是 seed 或 osm`);
  if (!Array.isArray(doc.areas)) return [...errors, `${label}: areas 必須是陣列`];
  const seen = new Set();
  for (const [i, a] of doc.areas.entries()) {
    const at = `${label}: 第 ${i + 1} 筆${a && typeof a.id === 'string' && ID_RE.test(a.id) ? `（${a.id}）` : ''}`;
    if (!a || typeof a !== 'object') { errors.push(`${at} 必須是物件`); continue; }
    if (typeof a.id !== 'string' || !ID_RE.test(a.id) || a.id.length > 60) errors.push(`${at} id 格式錯誤`);
    else if (seen.has(a.id)) errors.push(`${at} id 重複`);
    else seen.add(a.id);
    if (!AREA_KINDS.includes(a.kind)) errors.push(`${at} kind 必須是 city、district 或 station`);
    if (typeof a.group !== 'string' || !AREA_GROUP_RE.test(a.group)) errors.push(`${at} group 必須是縣市名`);
    if (a.kind === 'district' && doc.src === 'osm') { if (!validAreaName(a.name)) errors.push(`${at} name 不合鄉鎮市區地名的規則`); }
    else if (typeof a.name !== 'string' || !AREA_NAME_RE.test(a.name) || a.name !== a.name.trim() || hasBannedWord(a.name)) errors.push(`${at} name 必須是 1 到 20 個字的純文字`);
    if (!Number.isFinite(a.lat) || !Number.isFinite(a.lng) || !inTaiwan(a.lat, a.lng)) errors.push(`${at} 座標不在台灣`);
    if (errors.length > 50) break;
  }
  if (!seen.has('taipei-main-station')) errors.push(`${label}: 必須包含 taipei-main-station`);
  return errors;
}
