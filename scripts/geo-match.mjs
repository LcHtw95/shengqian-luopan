// 店點管線的純函式：把 Overpass 回傳的元素比對成通路店點、清理門市名、去重、把關、輸出。
// 不連網路、不讀寫檔（那些在 fetch-places.mjs）。資料格式見 docs/DATA_SCHEMA.md 與 data/geo/README.md。
//
// Overpass 回傳的內容（名稱、品牌等標記）是任何人都能編輯的外部資料：
// 這裡只拿來和對照表比對；會寫進快照的只有通路 id、元素編號、座標，以及通過字元白名單的門市名。
import { inTaiwan, distanceM, toE5 } from '../src/assets/geo.js';

/** 門市名的字元白名單（去頭尾空白後）：漢字、各語言字母、數字、空白、連字號與括號，1 到 24 個字。 */
export const BRANCH_RE = /^[\p{Script=Han}\p{L}\p{N} \-()（）]{1,24}$/u;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const OSM_RE = /^(?:[nwr][1-9]\d{0,17}|x[1-9]\d{0,5})$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ABBR_RE = /^[\p{L}\p{N}-]{1,4}$/u;
const TYPE_RE = /^[a-z_]+=[a-z0-9_]+$/;
const WIKIDATA_RE = /^Q[1-9]\d*$/;
/** 查詢批次的代號。對照表的 batch 必須是其中之一，或 null（不靠查詢、只由 overrides.json 指定的通路）。 */
export const BATCH_IDS = ['A', 'B', 'C', 'D', 'E', 'F'];

/** 正規化：NFKC → 小寫 →「臺」改「台」→ 去掉空白與 -－‐·・.'’_。例：'7-ELEVEN' → '7eleven'、'7－11' → '711'。 */
export function norm(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/臺/g, '台').replace(/[\s\-－‐·・.'’_]/g, '');
}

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
  const starts = (vals) => (brand.names || []).some((n) => n && vals.some((v) => v.startsWith(n)));
  if (str(tags['brand:wikidata']) && (brand.wikidata || []).includes(tags['brand:wikidata'])) return 'wikidata';
  if (starts(brandVals)) return 'brand';
  if (starts(nameVals)) return 'name';
  if (starts(opVals)) return 'operator';
  return null;
}

const BY_RANK = { wikidata: 0, brand: 1, name: 2, operator: 3 };

/**
 * 元素屬於哪個通路。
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
 * 門市名：優先 branch 欄位，否則 name 去掉品牌字首。
 * 不符合 BRANCH_RE（帶標籤、網址、特殊符號或超過 24 個字）、或沒有任何漢字的（'Reserve'、'petrol station'
 * 這類不是門市名的英文字），一律回空字串。
 */
export function cleanBranch(el, brand) {
  const tags = tagsOf(el);
  const src = str(tags.branch).trim() || str(tags.name).trim();
  if (!src) return '';
  const s = stripBrandPrefix(src, brand || {});
  return s && BRANCH_RE.test(s) && /\p{Script=Han}/u.test(s) ? s : '';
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
 * }
 */
export function toPlaces(elements, brands, overrides = {}, opts = {}) {
  const today = opts.today || '';
  const whitelist = new Set(brands.flatMap((b) => b.types || []));
  const brandOf = new Map(brands.map((b) => [b.channel, b]));
  const excluded = new Map((overrides.exclude || []).map((o) => [o.osm, o]));
  const assigned = new Map((overrides.assign || []).map((o) => [o.osm, o]));
  const out = { places: [], unmatched: new Map(), unmatchedByType: new Map(), dual: [], outside: [], dropped: [], by: {} };
  const count = (channel, by) => { (out.by[channel] ||= {})[by] = (out.by[channel][by] || 0) + 1; };
  const seen = new Set();
  let raw = [];
  for (const el of Array.isArray(elements) ? elements : []) {
    const osm = osmRef(el);
    if (!osm || seen.has(osm)) continue;
    seen.add(osm);
    if (excluded.has(osm)) { out.dropped.push({ osm, channel: '', reason: '人工排除（overrides.json）' }); continue; }
    let res = null;
    const forced = assigned.get(osm);
    if (forced && brandOf.has(forced.channel)) {
      const branch = typeof forced.branch === 'string' && BRANCH_RE.test(forced.branch.trim()) ? forced.branch.trim() : cleanBranch(el, brandOf.get(forced.channel));
      res = { channel: forced.channel, branch, by: 'assign', also: [] };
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
    if (opts.onMatch) opts.onMatch(el, res);
    raw.push({ row: [res.channel, osm, toE5(pos[0]), toE5(pos[1]), res.branch], by: res.by });
  }
  (overrides.add || []).forEach((a, i) => {
    if (!a || !brandOf.has(a.channel) || !Number.isFinite(a.lat) || !Number.isFinite(a.lng) || !inTaiwan(a.lat, a.lng)) {
      out.dropped.push({ osm: `x${i + 1}`, channel: str(a && a.channel), reason: '人工新增的資料不合規則（通路不在對照表或座標不在台灣）' });
      return;
    }
    const branch = typeof a.branch === 'string' && BRANCH_RE.test(a.branch.trim()) ? a.branch.trim() : '';
    raw.push({ row: [a.channel, `x${i + 1}`, toE5(a.lat), toE5(a.lng), branch], by: 'add' });
  });
  const byOf = new Map(raw.map((r) => [r.row[1], r.by]));
  const kept = dedupe(raw.map((r) => r.row), brands, (gone, keep) => out.dropped.push({ osm: gone[1], channel: gone[0], reason: `與 ${keep[1]} 重複` }));
  for (const p of kept) count(p[0], byOf.get(p[1]));
  out.places = kept;
  return out;
}

/**
 * 去重：同一個通路在 dedupeM 公尺內只留一筆（優先留有門市名的、節點、編號小的）。
 * dedupeSameBranch 為真的通路（百貨）只有在門市名相同、或其中一筆沒有門市名時才合併：
 * 信義新天地 A4、A8、A9、A11 是不同建築，不能因為靠得近就併成一筆。
 * 回傳已排序的陣列。onDrop(被丟掉的, 留下的) 選填。
 */
export function dedupe(places, brands, onDrop) {
  const brandOf = new Map(brands.map((b) => [b.channel, b]));
  const order = (p) => [p[4] ? 0 : 1, p[1][0] === 'n' ? 0 : p[1][0] === 'x' ? 1 : 2];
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
          if (sameBranchOnly && q[4] !== p[4] && q[4] && p[4]) continue;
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

/** 快照的文字內容：固定欄位順序、依 comparePlaces 排序、一筆一行。同一份輸入逐位元相同。 */
export function serialize(doc) {
  const head = `{"v":1,"fixture":${doc.fixture ? 'true' : 'false'},"license":"ODbL-1.0","attribution":"© OpenStreetMap contributors",\n`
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
 * 檢查快照的格式（寫檔前的自我檢查、單元測試與資料驗證共用）。
 * channelIds：選填，允許的通路 id（Set 或陣列）。回傳錯誤訊息陣列，沒有錯誤是空陣列。
 */
export function validatePlacesDoc(doc, { channelIds } = {}) {
  const errors = [];
  const allow = channelIds ? new Set(channelIds) : null;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['places.json: 必須是物件'];
  if (doc.v !== 1) errors.push('places.json: v 必須是 1');
  if (typeof doc.fixture !== 'boolean') errors.push('places.json: fixture 必須是布林值');
  if (doc.license !== 'ODbL-1.0') errors.push('places.json: license 必須是 ODbL-1.0');
  if (typeof doc.attribution !== 'string' || !doc.attribution.includes('OpenStreetMap')) errors.push('places.json: attribution 必須標示 OpenStreetMap');
  if (typeof doc.generatedAt !== 'string' || !DAY_RE.test(doc.generatedAt) || Number.isNaN(Date.parse(doc.generatedAt))) errors.push('places.json: generatedAt 必須是 YYYY-MM-DD');
  if (doc.osmBase !== null && (typeof doc.osmBase !== 'string' || Number.isNaN(Date.parse(doc.osmBase)))) errors.push('places.json: osmBase 必須是時間字串或 null');
  if (!Array.isArray(doc.places)) return [...errors, 'places.json: places 必須是陣列'];
  let prev = null;
  const seen = new Set();
  for (const [i, p] of doc.places.entries()) {
    const at = `places.json: 第 ${i + 1} 筆`;
    if (!Array.isArray(p) || p.length !== 5) { errors.push(`${at} 必須是 5 個欄位的陣列`); continue; }
    const [ch, osm, lat, lng, branch] = p;
    if (typeof ch !== 'string' || !ID_RE.test(ch)) errors.push(`${at} 通路 id 格式錯誤`);
    else if (allow && !allow.has(ch)) errors.push(`${at} 通路不在允許的清單：${ch}`);
    if (typeof osm !== 'string' || !OSM_RE.test(osm)) errors.push(`${at} 來源元素格式錯誤`);
    if (!Number.isInteger(lat) || !Number.isInteger(lng) || !inTaiwan(lat / 1e5, lng / 1e5)) errors.push(`${at} 座標不是整數或不在台灣`);
    if (typeof branch !== 'string' || (branch !== '' && (!BRANCH_RE.test(branch) || branch !== branch.trim()))) errors.push(`${at} 門市名不合字元規則`);
    if (typeof ch === 'string' && typeof osm === 'string' && OSM_RE.test(osm)) {
      const key = `${ch}|${osm}`;
      if (seen.has(key)) errors.push(`${at} 重複`);
      seen.add(key);
      if (prev && comparePlaces(prev, p) > 0) errors.push(`${at} 排序不對`);
      prev = p;
    }
    if (errors.length > 50) break;
  }
  return errors;
}

/** 檢查 meta.json 與快照是否一致。 */
export function validateMeta(meta, placesDoc) {
  const errors = [];
  if (!meta || typeof meta !== 'object' || meta.v !== 1) return ['meta.json: v 必須是 1'];
  if (typeof meta.generatedAt !== 'string' || !DAY_RE.test(meta.generatedAt)) errors.push('meta.json: generatedAt 必須是 YYYY-MM-DD');
  if (!Number.isInteger(meta.total) || meta.total < 0) errors.push('meta.json: total 必須是非負整數');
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
 * 檢查品牌對照表。channels：data/channels.json 的 channels 陣列（選填，有給就檢查通路存在而且不是純線上）。
 */
export function validateBrands(doc, channels) {
  const errors = [];
  if (!doc || doc.v !== 1 || !Array.isArray(doc.brands)) return ['brands.json: 必須是 { v: 1, brands: [...] }'];
  const kind = channels ? new Map(channels.map((c) => [c.id, c.kind])) : null;
  const seen = new Set();
  for (const [i, b] of doc.brands.entries()) {
    const at = `brands.json: 第 ${i + 1} 筆${b && typeof b.channel === 'string' ? `（${b.channel}）` : ''}`;
    if (!b || typeof b !== 'object') { errors.push(`${at} 必須是物件`); continue; }
    if (typeof b.channel !== 'string' || !ID_RE.test(b.channel)) { errors.push(`${at} channel 格式錯誤`); continue; }
    if (seen.has(b.channel)) errors.push(`${at} channel 重複`);
    seen.add(b.channel);
    if (kind) {
      if (!kind.has(b.channel)) errors.push(`${at} 通路不在 data/channels.json`);
      else if (kind.get(b.channel) === 'online') errors.push(`${at} 是純線上通路，不上地圖`);
    }
    if (typeof b.abbr !== 'string' || !ABBR_RE.test(b.abbr)) errors.push(`${at} abbr 必須是 1 到 4 個字（字母、數字、連字號）`);
    if (b.batch !== null && !BATCH_IDS.includes(b.batch)) errors.push(`${at} batch 必須是 A 到 F 或 null`);
    if (!Array.isArray(b.types) || !b.types.every((t) => typeof t === 'string' && TYPE_RE.test(t))) errors.push(`${at} types 必須是 key=value 字串的陣列`);
    else if (b.batch !== null && !b.types.length) errors.push(`${at} 有查詢批次就必須有 types`);
    if (!Array.isArray(b.wikidata) || !b.wikidata.every((w) => typeof w === 'string' && WIKIDATA_RE.test(w))) errors.push(`${at} wikidata 必須是 Q 開頭代號的陣列`);
    for (const f of ['names', 'exclude']) {
      if (!Array.isArray(b[f]) || !b[f].every((s) => typeof s === 'string' && s && s === norm(s))) errors.push(`${at} ${f} 必須是已正規化的非空字串陣列`);
    }
    if (typeof b.operator !== 'boolean') errors.push(`${at} operator 必須是布林值`);
    if (!Array.isArray(b.expect) || b.expect.length !== 2 || !b.expect.every((n) => Number.isInteger(n) && n >= 0) || b.expect[0] > b.expect[1]) errors.push(`${at} expect 必須是 [下限, 上限]`);
    if (!Number.isFinite(b.dedupeM) || b.dedupeM < 0 || b.dedupeM > 500) errors.push(`${at} dedupeM 必須是 0 到 500 的數字`);
    if (b.dedupeSameBranch !== undefined && typeof b.dedupeSameBranch !== 'boolean') errors.push(`${at} dedupeSameBranch 必須是布林值`);
    if (b.note !== undefined && (typeof b.note !== 'string' || [...b.note].length > 60 || /[<>&"'`]/.test(b.note))) errors.push(`${at} note 必須是 60 字內的純文字`);
  }
  return errors;
}

/** 檢查人工覆寫檔。brands：選填，有給就檢查通路在對照表裡。 */
export function validateOverrides(doc, brands) {
  const errors = [];
  if (!doc || doc.v !== 1) return ['overrides.json: v 必須是 1'];
  const known = brands ? new Set(brands.map((b) => b.channel)) : null;
  const reason = (o, at) => { if (!o || typeof o.reason !== 'string' || !o.reason.trim()) errors.push(`${at} 必須填 reason`); };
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
    if (o && o.branch !== undefined && (typeof o.branch !== 'string' || !BRANCH_RE.test(o.branch))) errors.push(`${at} branch 不合字元規則`);
  }
  for (const [i, o] of (Array.isArray(doc.add) ? doc.add : []).entries()) {
    const at = `overrides.json: add 第 ${i + 1} 筆`;
    reason(o, at);
    if (!o || typeof o.channel !== 'string' || (known && !known.has(o.channel))) errors.push(`${at} channel 不在對照表`);
    if (!o || !Number.isFinite(o.lat) || !Number.isFinite(o.lng) || !inTaiwan(o.lat, o.lng)) errors.push(`${at} 座標不在台灣`);
    if (o && o.branch !== undefined && (typeof o.branch !== 'string' || !BRANCH_RE.test(o.branch))) errors.push(`${at} branch 不合字元規則`);
  }
  return errors;
}
