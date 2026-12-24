// 店點管線的純函式：把 Overpass 回傳的元素比對成通路店點、清理門市名、去重、把關、輸出。
// 不連網路、不讀寫檔（那些在 fetch-places.mjs）。資料格式見 docs/DATA_SCHEMA.md 與 data/geo/README.md。
//
// Overpass 回傳的內容（名稱、品牌等標記）是任何人都能編輯的外部資料：
// 這裡只拿來和對照表比對；會寫進快照的只有通路 id、元素編號、座標，以及通過正面表列（geo.js 的 validBranch()）的門市名。
import { inTaiwan, distanceM, toE5, validBranch, hasBannedWord, norm, BRANCH_ENDS } from '../src/assets/geo.js';

/**
 * 正規化：NFKC → 小寫 →「臺」改「台」→ 去掉空白與 -－‐·・.'’_。例：'7-ELEVEN' → '7eleven'、'7－11' → '711'。
 * 實作在 src/assets/geo.js（validBranch() 檢查禁用字樣也要用，而瀏覽器端不能匯入 scripts/ 底下的檔）。
 */
export { norm };

// 第一版的門市名字元規則。現在只用在兩個地方：去重時判斷「是不是同一個門市名」（不輸出），
// 以及過渡期的 validatePlacesDoc()。會寫進快照的門市名一律要過 validBranch()。
const LEGACY_BRANCH_RE = /^[\p{Script=Han}\p{L}\p{N} \-()（）]{1,24}$/u;
// 門市名允許的字元（和 geo.js 的 validBranch() 第一條相同；這裡只用來挑報告的樣本）
const BRANCH_CHARS_RE = /^[\p{Script=Han}A-Za-z0-9 \-()（）]{1,24}$/u;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const OSM_RE = /^(?:[nwr][1-9]\d{0,17}|x[1-9]\d{0,5})$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ABBR_RE = /^[\p{L}\p{N}-]{1,4}$/u;
const TYPE_RE = /^[a-z_]+=[a-z0-9_]+$/;
const WIKIDATA_RE = /^Q[1-9]\d*$/;
const OSM_BASE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * Overpass 回報的資料時間（osm3s.timestamp_osm_base）合不合格式：只收 'YYYY-MM-DDTHH:MM:SSZ' 而且是真的時間。
 * 這個字串來自 Overpass 伺服器，會寫進快照、meta.json 與報告；Date.parse() 讀得懂的寫法太寬
 * （前後可以夾任意文字），所以用固定樣式。連線、離線重播、快照檢查三處共用。
 */
export function validOsmBase(s) {
  return typeof s === 'string' && OSM_BASE_RE.test(s) && !Number.isNaN(Date.parse(s));
}
/** 查詢批次的代號。對照表的 batch 必須是其中之一，或 null（不靠查詢、只由 overrides.json 指定的通路）。 */
export const BATCH_IDS = ['A', 'B', 'C', 'D', 'E', 'F'];

// 每一批查詢涵蓋的類型。full：整個類型全抓；some：只抓名稱、品牌或 brand:wikidata 符合那一批通路的。
// 查詢條件本身在 fetch-places.mjs 的 BATCHES（兩邊要一致，tests/geo-match.test.mjs 會檢查）。
const BATCH_TYPES = {
  A: { full: ['shop=convenience'], some: [] },
  B: { full: ['shop=supermarket', 'shop=wholesale', 'shop=mall', 'shop=department_store'], some: ['shop=convenience', 'shop=variety_store'] },
  C: { full: ['shop=chemist', 'shop=cosmetics', 'shop=variety_store'], some: ['amenity=pharmacy', 'shop=supermarket', 'shop=mall', 'shop=department_store'] },
  D: { full: ['shop=department_store', 'shop=mall'], some: [] },
  E: { full: ['amenity=fuel'], some: [] },
  F: { full: [], some: ['amenity=fast_food', 'amenity=cafe', 'amenity=restaurant'] },
};

/** 這一批查詢涵蓋的類型（'shop=convenience' 這種字串）。onlyFull 為真時只回「整個類型全抓」的那些。不認得的批次回 []。 */
export function typesOfBatch(id, { onlyFull = false } = {}) {
  const t = Object.hasOwn(BATCH_TYPES, id) ? BATCH_TYPES[id] : null;
  return t ? [...t.full, ...(onlyFull ? [] : t.some)] : [];
}

/**
 * 這個通路依賴哪幾批查詢：其中任何一批失敗，這一輪就沿用舊資料。
 * 對照表有寫 batch 就是那一批（實測校正後每一批的查詢都涵蓋了同批通路的全部 types，
 * 例如 B 批連 mall 與 department_store 也整個抓，好市多不必另外等 D 批）；
 * 沒寫 batch（null 或省略）時由 types 推導：整個類型全抓的批次裡，和這個通路的 types 有交集的都算。
 */
export function batchesOf(brand) {
  if (!brand) return [];
  if (BATCH_IDS.includes(brand.batch)) return [brand.batch];
  const types = Array.isArray(brand.types) ? brand.types : [];
  return BATCH_IDS.filter((id) => BATCH_TYPES[id].full.some((t) => types.includes(t)));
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
const GENERIC = new Set([...TAILS, '購物中心', '商場', '商店', '門市', '店', '生活館', '藥局', '大藥局', '藥妝', '藥妝店', '餐廳', '直營', '加盟', '自助', '含自助', '含自助加油', '股份有限公司']);
const SEP = /^[\s\-－‐—–·・.'’_:：,，、/|@+＋]+|[\s\-－‐—–·・.'’_:：,，、/|@+＋]+$/gu;
// 可以補結尾字的候選：2 到 8 個漢字，後面最多再接一個棟別（A8、A13）
const SUFFIXABLE_RE = /^[\p{Script=Han}]{2,8}(?: ?[A-Z][0-9]{1,2})?$/u;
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
  const cands = [];
  sources.forEach((src, i) => {
    const s = stripBrandPrefix(src, brand || {});
    if (!s) return;
    cands.push(s);
    if (i === 0 && LEGACY_BRANCH_RE.test(s) && /\p{Script=Han}/u.test(s)) label = s;
    if (branch) return;
    if (validBranch(s)) branch = s;
    else if (!rejected) rejected = s;
  });
  // 對照表有 branchSuffix 的通路（百貨）：候選是純地名（「信義」「台中港」「信義A13」）時補上結尾字再檢查一次。
  // 百貨要靠名稱才分得出是哪一間，而 OpenStreetMap 上多半只寫地名、不寫「店」。
  const suffix = brand && BRANCH_ENDS.includes(brand.branchSuffix) ? brand.branchSuffix : '';
  if (!branch && suffix) {
    for (const s of cands) if (SUFFIXABLE_RE.test(s) && validBranch(s + suffix)) { branch = s + suffix; break; }
  }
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

/**
 * 元素帶著的「生命週期前綴」類型標記（disused:shop、abandoned:amenity 這種），回傳第一個的鍵；沒有回 ''。
 * 這種標記有兩個意思，要看現行標記才分得出來（見 dropReason）。
 */
export function lifecycleTag(el) {
  const tags = tagsOf(el);
  for (const p of LIFECYCLE) for (const k of TYPE_KEYS) if (tags[`${p}:${k}`] !== undefined) return `${p}:${k}`;
  return '';
}

/**
 * 元素是否該排除（歇業、廢棄、不對外）。回傳原因字串，不排除回 ''。
 *
 * 生命週期前綴（disused:、abandoned:、demolished:、removed:、razed: 加 shop、amenity 等）的判斷：
 * OpenStreetMap 上常把「這個位置以前是什麼」記成 disused:amenity=restaurant，同一個元素仍有現行的 shop=convenience
 * 與品牌標記——那是一間營業中的超商，不能排除。所以只有下面兩種情況才因為它排除：
 *   - 元素沒有任何現行的類型標記（shop、amenity…都沒有）：整個元素就是歇業的；
 *   - 同一個鍵的現行值和前綴值相同（shop=supermarket 加 disused:shop=supermarket），或前綴值是 yes：
 *     標記互相矛盾，寧可不收。
 * 其餘（現行標記還在、前綴標記講的是別的鍵或別的值）照常收錄，toPlaces() 會把它們記在 lifecycleKept 給報告列出來。
 * 2026-12-24 第一次真實抓取因為舊規則（有前綴標記就排除）少了約 145 間有現行標記的門市。
 */
export function dropReason(el, today) {
  const tags = tagsOf(el);
  if (tags.shop === 'vacant') return 'shop=vacant';
  const oh = str(tags.opening_hours).trim().toLowerCase();
  if (oh === 'closed' || oh === 'off') return `opening_hours=${oh}`;
  const live = TYPE_KEYS.some((k) => typeof tags[k] === 'string' && tags[k]);
  for (const p of LIFECYCLE) {
    if (tags[p] === 'yes') return `${p}=yes`;
    for (const k of TYPE_KEYS) {
      const was = tags[`${p}:${k}`];
      if (was === undefined) continue;
      if (!live || was === 'yes' || (typeof tags[k] === 'string' && tags[k] === was)) return `${p}:${k}`;
    }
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
 *   blanked: Map<通路, 樣本[]>,        // 門市名被 validBranch() 清空的樣本，每個通路最多 5 個，可疑的排前面（外部文字，寫進報告前要過濾）
 *   blankedCount: { 通路: 筆數 },      // 留在 places 裡、門市名被清空的筆數
 *   lifecycleKept: [{ osm, channel, tag }], // 帶 disused:* 這類標記、但現行標記仍在而照常收錄的（見 dropReason）
 * }
 * opts.known：上一份快照的列（或 '通路|來源元素' 的 Set）。去重時上一份已有的元素優先留下，
 *   新出現的元素不可以把既有的擠掉（見 dedupe）。
 */
export function toPlaces(elements, brands, overrides = {}, opts = {}) {
  const today = opts.today || '';
  const whitelist = new Set(brands.flatMap((b) => b.types || []));
  const brandOf = new Map(brands.map((b) => [b.channel, b]));
  const excluded = new Map((overrides.exclude || []).map((o) => [o.osm, o]));
  const assigned = new Map((overrides.assign || []).map((o) => [o.osm, o]));
  const out = { places: [], unmatched: new Map(), unmatchedByType: new Map(), dual: [], outside: [], dropped: [], by: {}, blanked: new Map(), blankedCount: {}, lifecycleKept: [] };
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
    const past = lifecycleTag(el);
    if (past) out.lifecycleKept.push({ osm, channel: res.channel, tag: past });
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
  const known = opts.known instanceof Set ? opts.known : new Set((Array.isArray(opts.known) ? opts.known : []).map((p) => `${p[0]}|${p[1]}`));
  const kept = dedupe(raw.map((r) => r.row), brands, (gone, keep) => out.dropped.push({ osm: gone[1], channel: gone[0], reason: `與 ${keep[1]} 重複` }), { known });
  const keptIds = new Set(kept.map((p) => p[1]));
  out.lifecycleKept = out.lifecycleKept.filter((x) => keptIds.has(x.osm));
  const samples = new Map();
  for (const p of kept) {
    count(p[0], byOf.get(p[1]));
    const sample = rejectedOf.get(p[1]);
    if (sample === undefined) continue;
    out.blankedCount[p[0]] = (out.blankedCount[p[0]] || 0) + 1;
    if (!samples.has(p[0])) samples.set(p[0], []);
    samples.get(p[0]).push(sample);
  }
  // 每個通路留 5 個不重複的樣本。含禁用字樣或不允許的字元的排前面：單純少了結尾字的（「松高」）每週都有一大堆，
  // 不能讓它們把真正可疑的名稱擠出樣本
  const odd = (x) => (hasBannedWord(x) || !BRANCH_CHARS_RE.test(x) || /\d{4,}/.test(x) ? 0 : 1);
  for (const [ch, list] of samples) out.blanked.set(ch, [...new Set(list)].map((x, i) => [odd(x), i, x]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 5).map((t) => t[2]));
  out.places = kept.map((p) => p.slice(0, 5)); // 第六欄（去重用的名稱）不輸出
  return out;
}

/** 同通路、門市名相同的兩筆，相距這個距離（公尺）以內就當成同一家（即使超過通路的 dedupeM）。 */
export const SAME_NAME_DEDUPE_M = 100;

// 比較門市名用：正規化後去掉結尾字，「金旺加油站」「金旺站」「金旺」都當成同一個名稱
const NAME_TAILS = ['加油站', ...BRANCH_ENDS, '分店'].sort((x, y) => y.length - x.length);
function nameKey(s) {
  const n = norm(s);
  for (const t of NAME_TAILS) if (n.endsWith(t) && n.length > t.length) return n.slice(0, -t.length);
  return n;
}

/**
 * 去重：同一個通路在 dedupeM 公尺內只留一筆。
 * 留哪一筆的順序：上一份快照已有的（opts.known）→ 有門市名的 → 節點 → 編號小的。
 *   「上一份已有」排最前面，是為了不讓新出現的元素把既有的擠掉：任何人都能在既有門市旁邊加一個帶名稱的新節點，
 *   如果新節點贏了，既有的那一筆會被當成「消失」當輪移除，新節點又要先觀察一輪，這家店就從地圖上消失至少一輪，
 *   之後上線的還是新節點自己帶的名稱。
 * dedupeSameBranch 為真的通路（百貨、加油站）只有在門市名相同、或其中一筆沒有門市名時才合併：
 *   信義新天地 A4、A8、A9、A11 是不同建築，不能因為靠得近就併成一筆。
 * 門市名的比較先正規化並去掉結尾字（「金旺加油站」與「金旺站」、「豐原成功」與「豐原成功店」算相同）。
 * 其他通路：兩筆都有合格的門市名（輸出的第五欄）而且不一樣時不合併；有一筆沒有門市名就照距離合併。
 * 另外，同通路、門市名相同（至少兩個字）的兩筆，相距 SAME_NAME_DEDUPE_M 公尺以內也合併：
 *   同一家店的節點與建築、或重複畫的兩個點，常常相距超過 dedupeM。
 * 每一列可以多帶第六欄「比較用的名稱」（toPlaces() 內部使用：不合正面表列、輸出是空白的名稱，
 * 去重時仍然拿來分辨是不是同一家）；沒有第六欄就用門市名。
 * opts.known：'通路|來源元素' 的 Set（上一份快照已有的）。
 * 回傳已排序的陣列（原本的列，不複製）。onDrop(被丟掉的, 留下的) 選填。
 */
export function dedupe(places, brands, onDrop, opts = {}) {
  const brandOf = new Map(brands.map((b) => [b.channel, b]));
  const known = opts.known instanceof Set ? opts.known : new Set();
  const dedupeName = (p) => (typeof p[5] === 'string' ? p[5] : p[4]);
  const keyOf = new Map();
  const key = (p) => { if (!keyOf.has(p)) keyOf.set(p, nameKey(dedupeName(p))); return keyOf.get(p); };
  const order = (p) => [known.has(`${p[0]}|${p[1]}`) ? 0 : 1, p[4] ? 0 : dedupeName(p) ? 1 : 2, p[1][0] === 'n' ? 0 : p[1][0] === 'x' ? 1 : 2];
  const sorted = [...places].sort((a, b) => {
    const [a0, a1, a2] = order(a);
    const [b0, b1, b2] = order(b);
    return cmpStr(a[0], b[0]) || a0 - b0 || a1 - b1 || a2 - b2 || comparePlaces(a, b);
  });
  const kept = [];
  const grids = new Map();
  const byName = new Map(); // '通路|名稱' → 已留下的列
  const dist = (p, q) => distanceM(p[2] / 1e5, p[3] / 1e5, q[2] / 1e5, q[3] / 1e5);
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
    const k = key(p);
    let dup = null;
    for (let x = gx - 1; x <= gx + 1 && !dup; x++) {
      for (let y = gy - 1; y <= gy + 1 && !dup; y++) {
        for (const q of grid.get(`${x}_${y}`) || []) {
          if (sameBranchOnly && k && key(q) && key(q) !== k) continue;
          // 兩筆都有合格的門市名而且不一樣：是兩家店（同一棟樓的兩個門市），不合併
          if (p[4] && q[4] && nameKey(p[4]) !== nameKey(q[4])) continue;
          if (dist(p, q) <= limit) { dup = q; break; }
        }
      }
    }
    const nk = [...k].length >= 2 ? `${p[0]}|${k}` : '';
    if (!dup && nk) dup = (byName.get(nk) || []).find((q) => dist(p, q) <= Math.max(limit, SAME_NAME_DEDUPE_M)) || null;
    if (dup) { if (onDrop) onDrop(p, dup); continue; }
    const cell = `${gx}_${gy}`;
    if (!grid.has(cell)) grid.set(cell, []);
    grid.get(cell).push(p);
    if (nk) { if (!byName.has(nk)) byName.set(nk, []); byName.get(nk).push(p); }
    kept.push(p);
  }
  return kept.sort(comparePlaces);
}

const countBy = (places) => {
  const m = new Map();
  for (const p of places) m.set(p[0], (m.get(p[0]) || 0) + 1);
  return m;
};

/** 既有元素的位置移動超過這個距離（公尺）就當成「新值」，要隔離一輪。 */
export const MOVE_LIMIT_M = 50;

const sameSpot = (a, b) => distanceM(a[2] / 1e5, a[3] / 1e5, b[2] / 1e5, b[3] / 1e5) <= MOVE_LIMIT_M;
const pendingRowOk = (p) => Array.isArray(p) && p.length === 6 && typeof p[0] === 'string' && ID_RE.test(p[0]) && typeof p[1] === 'string' && OSM_RE.test(p[1])
  && Number.isInteger(p[2]) && Number.isInteger(p[3]) && inTaiwan(p[2] / 1e5, p[3] / 1e5)
  && typeof p[4] === 'string' && (p[4] === '' || (validBranch(p[4]) && p[4] === p[4].trim())) && typeof p[5] === 'string' && DAY_RE.test(p[5]);
/** 兩個 YYYY-MM-DD 相差幾天（b − a）；有一邊不是日期就回 Infinity（當成夠久了，交給其他檢查）。 */
const dayDiff = (a, b) => {
  const d = (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;
  return Number.isFinite(d) ? d : Infinity;
};
const groupBy = (rows) => {
  const m = new Map();
  for (const r of rows) { if (!m.has(r[0])) m.set(r[0], []); m.get(r[0]).push(r); }
  return m;
};

/**
 * 把關：決定每個通路用新資料、沿用舊資料或不收，哪些新元素先隔離一輪，以及整次要不要放棄。
 *
 * prev：上一份快照的 places 陣列（或帶 places 的物件），沒有就給 null。
 * prevMeta：上一份 meta.json（讀它的 channels[*].fetchedAt 與 pending），沒有就給 null。
 * next：{ places, generatedAt, osmBase }，places 是這一輪比對、去重後的列（還沒套用隔離）。
 * opts：{ failedBatches: 失敗的查詢批次, acceptDrop: 放行驟減的通路 id, acceptNew: 放行暴增與新元素的通路 id（或 'all'）,
 *         today: 第一次看到的日期（預設 next.generatedAt）,
 *         minPendingDays: 待觀察的項目至少要放幾天才能轉正（預設 0，也就是下一輪就可以） }。
 *       acceptDrop、acceptNew 可給陣列或逗號分隔的字串。
 *       minPendingDays 是為了「同一天重跑」：改了 overrides.json 推上去、或手動再跑一次，都會讓工作流程在同一天跑第二輪，
 *       要是那樣就算「下一輪」，隔離就形同沒有。管線給 6（排程是一週一次）。
 *
 * 規則（「舊筆數」是上一份快照裡同通路的筆數，「新筆數」是 next.places 裡同通路的筆數）：
 *   1. 通路依賴的任何一批查詢失敗：沿用舊資料（carried），它的 pending 原樣保留；沒有舊資料就不收。
 *   2. 沒有舊資料：新筆數在 expect 範圍內就全收、不隔離；不在就不收。
 *      （acceptDrop 指名的通路不看下限、acceptNew 指名的不看上限。）
 *   3. 有舊資料，新筆數低於門檻：沿用。門檻：舊筆數 20 以上是八成（無條件進位），不到 20 是 max(1, 舊筆數 − 3)。acceptDrop 跳過。
 *   4. 有舊資料，新筆數比舊筆數多出超過 max(10, 舊筆數的一成（無條件進位）)：沿用。acceptNew 跳過。
 *   5. 其餘逐筆比：
 *        舊資料沒有的元素 → 進 pending，這一輪不輸出；上一輪就在 pending、通路相同、門市名相同、位置相差 50 公尺內 → 轉正
 *        （還沒放滿 minPendingDays 天的繼續留在 pending，第一次看到的日期不變，記在 held）。
 *        既有元素改了門市名或移動超過 50 公尺 → 先輸出舊值，新值進 pending；上一輪 pending 的就是這個新值 → 改用新值。
 *        舊資料有、這一輪沒有的元素 → 當輪移除。x 開頭（人工新增）的不隔離。acceptNew 指名的通路全部直接採用。
 *        隔離之後剩下的筆數低於第 3 條的門檻（例如整批元素被刪掉重畫、編號全換）：這一輪先沿用舊資料，新元素照樣進 pending；
 *        這一輪已經觀察期滿、本來可以轉正的項目也留在 pending（第一次看到的日期不變，記在 held），下一輪和後來的一起換。
 *        （要是把期滿的丟掉，門市持續汰換的通路會永遠湊不滿門檻、一直沿用。）
 *   5b. 沿用舊資料的通路，其中的元素這一輪已經出現在別的通路的輸出裡（對照表改了歸屬、或元素的品牌標記改了）：
 *        沿用的那一列拿掉，同一個來源元素不會在快照裡出現兩次。
 *   6. 有舊資料的通路合計，候選筆數（沿用的通路算舊筆數；acceptNew 指名的不計）超過舊合計的 110%：整次放棄。
 *   7. 套用以上之後的總筆數低於舊總筆數的 85%（acceptDrop 指名與對照表已移除的通路不計）：整次放棄。
 *   8. 結果是 0 筆：整次放棄，永遠不寫出空檔。
 *
 * 回傳 {
 *   places, meta,             // meta 含 pending（已排序）；abort 時 places 是 []、meta 是 null，呼叫端不可寫檔
 *   carried: [{ channel, reason }], rejected: [{ channel, reason }],
 *   quarantined: [{ channel, osm, lat, lng, branch, kind: 'new'|'renamed'|'moved', was }],   // 這一輪進 pending 的（lat、lng 是 E5 整數；was 是原本的門市名）
 *   promoted: [{ channel, osm, lat, lng, branch, kind, was, by: 'confirmed'|'accept-new' }], // 這一輪採用的新元素與新值
 *   held: [{ channel, osm, lat, lng, branch, kind, was, since, ready }],                   // 上一輪就在觀察、這一輪沒變，但還沒放滿天數的；
 *                                                                                          // ready 為真：天數滿了，但通路這一輪沿用，下一輪才換
 *   removed: { 通路: 筆數 },    // 當輪移除的既有元素
 *   moved: { 通路: 筆數 },      // 沿用的通路裡，因為元素已經歸到別的通路而拿掉的筆數（第 5b 條）
 *   fresh: [通路 id],          // 沒有舊資料、這一輪第一次收進來的通路（全量門市名要另外列給人看）
 *   abort, reasons: [],
 * }
 */
export function gate(prev, prevMeta, next, brands, opts = {}) {
  const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',') : []);
  const failed = new Set(list(opts.failedBatches));
  const dropList = list(opts.acceptDrop);
  const newList = list(opts.acceptNew);
  const acceptDrop = (ch) => dropList.includes('all') || dropList.includes(ch);
  const acceptNew = (ch) => newList.includes('all') || newList.includes(ch);
  const today = opts.today || next.generatedAt;
  const minDays = Number.isFinite(opts.minPendingDays) && opts.minPendingDays > 0 ? opts.minPendingDays : 0;
  const prevPlaces = Array.isArray(prev) ? prev : (prev && Array.isArray(prev.places) ? prev.places : []);
  const meta0 = prevMeta && typeof prevMeta === 'object' ? prevMeta : {};
  const prevChannels = meta0.channels && typeof meta0.channels === 'object' ? meta0.channels : {};
  const prevDate = typeof meta0.generatedAt === 'string' ? meta0.generatedAt : null;
  const oldBy = groupBy(prevPlaces);
  const newBy = groupBy(next.places);
  const pendBy = groupBy((Array.isArray(meta0.pending) ? meta0.pending : []).filter(pendingRowOk));
  const known = new Set(brands.map((b) => b.channel));

  const res = { places: [], meta: null, carried: [], rejected: [], quarantined: [], promoted: [], held: [], removed: {}, moved: {}, fresh: [], abort: false, reasons: [] };
  const outOf = new Map(); // 通路 → { rows, carried }：全部通路決定之後再組成 places（第 5b 條要先看別的通路輸出了什麼）
  const pending = [];
  let growOld = 0; // 第 6 條用：有舊資料的通路合計
  let growNew = 0;

  for (const b of brands) {
    const ch = b.channel;
    const oldRows = oldBy.get(ch) || [];
    const newRows = newBy.get(ch) || [];
    const pendRows = pendBy.get(ch) || [];
    const o = oldRows.length;
    const n = newRows.length;
    const put = (rows, carried) => { if (rows.length) outOf.set(ch, { rows, carried }); };
    const carry = (reason, keepPending = true) => {
      put(oldRows, true);
      if (keepPending) for (const p of pendRows) pending.push(p);
      res.carried.push({ channel: ch, reason });
      if (!acceptNew(ch)) { growOld += o; growNew += o; }
    };

    const failedOf = batchesOf(b).filter((id) => failed.has(id));
    if (failedOf.length) {
      if (o) carry(`第 ${failedOf.join('、')} 批查詢失敗，沿用上一份的 ${o} 筆`);
      else res.rejected.push({ channel: ch, reason: `第 ${failedOf.join('、')} 批查詢失敗，而且沒有舊資料可沿用` });
      continue;
    }
    if (!o) {
      const [lo, hi] = Array.isArray(b.expect) ? b.expect : [1, Infinity];
      const low = n < lo && !acceptDrop(ch);
      const high = n > hi && !acceptNew(ch);
      if (low || high) { res.rejected.push({ channel: ch, reason: `沒有舊資料，新資料 ${n} 筆不在預期範圍 ${lo} 到 ${hi} 筆內，這一輪不收` }); continue; }
      if (n) { put(newRows, false); res.fresh.push(ch); }
      continue;
    }
    const floor = o >= 20 ? Math.ceil(o * 0.8) : Math.max(1, o - 3);
    if (n < floor && !acceptDrop(ch)) { carry(`新資料 ${n} 筆低於門檻 ${floor} 筆（上一份 ${o} 筆），沿用上一份`); continue; }
    const room = Math.max(10, Math.ceil(o * 0.1));
    if (n - o > room && !acceptNew(ch)) {
      carry(`新資料 ${n} 筆比上一份 ${o} 筆多出 ${n - o} 筆，超過成長上限 ${room} 筆，沿用上一份（可能是大量假資料，也可能是對照表剛校正；確認後用 accept_new 放行）`);
      continue;
    }
    if (acceptDrop(ch) && n < floor) res.reasons.push(n ? `${ch}：已放行（accept_drop），${o} → ${n} 筆` : `${ch}：已放行（accept_drop），這一輪 0 筆，從快照移除（上一份 ${o} 筆）`);
    if (acceptNew(ch) && n - o > room) res.reasons.push(`${ch}：已放行（accept_new），${o} → ${n} 筆`);

    // 逐筆比對：新元素與新值隔離一輪
    const bypass = acceptNew(ch);
    const oldOf = new Map(oldRows.map((r) => [r[1], r]));
    const pendOf = new Map(pendRows.map((r) => [r[1], r]));
    const seen = new Set();
    const out = [];
    const pend = [];
    const quarantined = [];
    const promoted = [];
    const held = [];
    for (const r of newRows) {
      const id = r[1];
      seen.add(id);
      const old = oldOf.get(id);
      if (id[0] === 'x' || (old && old[4] === r[4] && sameSpot(old, r))) { out.push(r); continue; }
      const kind = !old ? 'new' : old[4] !== r[4] ? 'renamed' : 'moved';
      const item = { channel: ch, osm: id, lat: r[2], lng: r[3], branch: r[4], kind, was: old ? old[4] : null };
      const p = pendOf.get(id);
      const same = !!p && p[4] === r[4] && sameSpot(p, r);
      const confirmed = same && dayDiff(p[5], today) >= minDays;
      if (bypass || confirmed) { out.push(r); promoted.push({ ...item, by: confirmed ? 'confirmed' : 'accept-new' }); continue; }
      if (old) out.push(old);
      if (same) { pend.push(p); held.push({ ...item, since: p[5] }); continue; } // 沒變但還沒放滿天數：原樣留著
      pend.push([ch, id, r[2], r[3], r[4], today]);
      quarantined.push(item);
    }
    const gone = oldRows.filter((r) => !seen.has(r[1])).length;
    if (out.length < floor && !acceptDrop(ch)) {
      // 隔離之後筆數掉太多：這一輪先沿用舊資料，新元素照樣進 pending（下一輪就能轉正）。
      // 這一輪已經觀察期滿的也要留在 pending（日期不變）：丟掉的話下一輪又從頭算，門市持續汰換的通路永遠湊不滿門檻
      const ready = promoted.map((q) => ({ item: q, row: pendOf.get(q.osm) })).filter((x) => x.row);
      const waiting = pend.length + ready.length;
      carry(`套用隔離之後只剩 ${out.length} 筆，低於門檻 ${floor} 筆（上一份 ${o} 筆；有 ${waiting} 筆新元素或新值在觀察中${ready.length ? `，其中 ${ready.length} 筆已觀察期滿、下一輪一起換` : ''}），這一輪先沿用上一份${ready.length ? '。連續幾輪都這樣，表示這個通路的門市汰換得比觀察期快：確認是真的之後用 accept_new 放行' : ''}`, false);
      for (const p of pend) pending.push(p);
      for (const x of ready) {
        pending.push(x.row);
        const { by, ...item } = x.item;
        res.held.push({ ...item, since: x.row[5], ready: true });
      }
      res.quarantined.push(...quarantined);
      res.held.push(...held);
      continue;
    }
    put(out, false);
    for (const p of pend) pending.push(p);
    res.quarantined.push(...quarantined);
    res.promoted.push(...promoted);
    res.held.push(...held);
    if (gone) res.removed[ch] = gone;
    if (!bypass) { growOld += o; growNew += n; }
  }
  for (const [ch, rows] of oldBy) if (!known.has(ch)) res.reasons.push(`${ch}：對照表已沒有這個通路，上一份的 ${rows.length} 筆不再保留`);

  // 第 5b 條：沿用的舊列裡，來源元素這一輪已經出現在別的通路的輸出 → 拿掉舊的那一列（同一個元素不可以出現兩次）
  const liveIds = new Set();
  for (const e of outOf.values()) if (!e.carried) for (const r of e.rows) liveIds.add(r[1]);
  const places = [];
  const channels = {};
  for (const [ch, e] of outOf) {
    let rows = e.rows;
    if (e.carried) {
      rows = rows.filter((r) => !liveIds.has(r[1]));
      const gone = e.rows.length - rows.length;
      if (gone) {
        res.moved[ch] = gone;
        res.reasons.push(`${ch}：沿用的 ${e.rows.length} 筆裡有 ${gone} 筆的來源元素這一輪已經歸到別的通路，不重複保留`);
      }
    }
    if (!rows.length) continue;
    for (const r of rows) places.push(r);
    channels[ch] = e.carried
      ? { count: rows.length, fetchedAt: (prevChannels[ch] && prevChannels[ch].fetchedAt) || prevDate || next.generatedAt, carried: true }
      : { count: rows.length, fetchedAt: next.generatedAt, carried: false };
  }

  // 總量檢查。驟減那一條不算「已放行」與「對照表已移除」的通路：那是人明確決定的變動
  const skip = (ch) => acceptDrop(ch) || !known.has(ch);
  const oldTotal = prevPlaces.reduce((s, p) => s + (skip(p[0]) ? 0 : 1), 0);
  const newTotal = places.reduce((s, p) => s + (skip(p[0]) ? 0 : 1), 0);
  if (!places.length) { res.abort = true; res.reasons.push('結果是 0 筆：整次放棄，不寫出空的快照'); }
  else if (growOld && growNew * 10 > growOld * 11) {
    res.abort = true;
    res.reasons.push(`有舊資料的通路合計 ${growNew} 筆，超過上一份 ${growOld} 筆的 110%：整次放棄（確認是真的成長之後用 accept_new 放行）`);
  } else if (oldTotal && newTotal < Math.ceil(oldTotal * 0.85)) {
    res.abort = true;
    res.reasons.push(`套用沿用與隔離之後共 ${newTotal} 筆，低於上一份 ${oldTotal} 筆的 85%（${Math.ceil(oldTotal * 0.85)} 筆）：整次放棄`);
  }
  if (res.abort) return res;
  places.sort(comparePlaces);
  pending.sort(comparePlaces);
  const sortedChannels = {};
  for (const ch of Object.keys(channels).sort(cmpStr)) sortedChannels[ch] = channels[ch];
  res.places = places;
  res.meta = { v: 1, generatedAt: next.generatedAt, osmBase: next.osmBase ?? null, total: places.length, channels: sortedChannels, pending };
  return res;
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

/**
 * meta.json 的文字內容。固定欄位順序；channels 與 pending 一筆一行。
 * pending 沒有就輸出空陣列；areasChecked 不是 true 就輸出 false；areasPending（待觀察的地名）有內容才輸出。
 */
export function serializeMeta(meta) {
  const rows = Object.entries(meta.channels).map(([ch, v]) => ` ${JSON.stringify(ch)}:${JSON.stringify({ count: v.count, fetchedAt: v.fetchedAt, carried: !!v.carried })}`);
  const pending = [...(Array.isArray(meta.pending) ? meta.pending : [])].sort(comparePlaces).map((p) => JSON.stringify([p[0], p[1], p[2], p[3], p[4], p[5]]));
  const areasPending = Array.isArray(meta.areasPending) && meta.areasPending.length
    ? `"areasPending":[\n${meta.areasPending.map((p) => JSON.stringify([p[0], p[1], p[2]])).join(',\n')}\n],\n` : '';
  return `{"v":1,"generatedAt":${JSON.stringify(meta.generatedAt)},"osmBase":${JSON.stringify(meta.osmBase ?? null)},"total":${meta.total},\n`
    + `"channels":{\n${rows.join(',\n')}\n},\n`
    + `"pending":[${pending.length ? `\n${pending.join(',\n')}\n` : ''}],\n`
    + `${areasPending}"areasChecked":${meta.areasChecked === true ? 'true' : 'false'}}\n`;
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
  if (doc.osmBase !== null && !validOsmBase(doc.osmBase)) fatal.push('places.json: osmBase 必須是 YYYY-MM-DDTHH:MM:SSZ 或 null');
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
 * 第二版新增的欄位都是選填，有出現才檢查格式：pending（待觀察的新元素，每筆是快照的五欄加「第一次看到的日期」）、
 * areasChecked（布林值）、areasPending（待觀察的地名，每筆是 [地名 id, 名稱, 第一次看到的日期]）。
 */
export function validateMeta(meta, placesDoc) {
  const errors = [];
  if (!meta || typeof meta !== 'object' || meta.v !== 1) return ['meta.json: v 必須是 1'];
  if (typeof meta.generatedAt !== 'string' || !DAY_RE.test(meta.generatedAt)) errors.push('meta.json: generatedAt 必須是 YYYY-MM-DD');
  if (meta.osmBase !== undefined && meta.osmBase !== null && !validOsmBase(meta.osmBase)) errors.push('meta.json: osmBase 必須是 YYYY-MM-DDTHH:MM:SSZ 或 null');
  if (!Number.isInteger(meta.total) || meta.total < 0) errors.push('meta.json: total 必須是非負整數');
  if (meta.areasChecked !== undefined && typeof meta.areasChecked !== 'boolean') errors.push('meta.json: areasChecked 必須是布林值');
  if (meta.pending !== undefined) {
    if (!Array.isArray(meta.pending)) errors.push('meta.json: pending 必須是陣列');
    else {
      for (const [i, p] of meta.pending.entries()) {
        if (!pendingRowOk(p)) { errors.push(`meta.json: pending 第 ${i + 1} 筆格式不對（要是快照的五個欄位加第一次看到的日期）`); if (errors.length > 20) break; }
        else if (i > 0 && pendingRowOk(meta.pending[i - 1]) && comparePlaces(meta.pending[i - 1], p) > 0) { errors.push(`meta.json: pending 的排序不對（第 ${i + 1} 筆；要依通路 id、來源元素升冪）`); break; }
      }
    }
  }
  if (meta.areasPending !== undefined) {
    const ok = Array.isArray(meta.areasPending) && meta.areasPending.every((p) => Array.isArray(p) && p.length === 3 && typeof p[0] === 'string' && /^d-[1-9]\d{0,17}$/.test(p[0]) && validAreaName(p[1]) && typeof p[2] === 'string' && DAY_RE.test(p[2]));
    if (!ok) errors.push('meta.json: areasPending 必須是 [地名 id, 名稱, 第一次看到的日期] 的陣列');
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
 *           沒有正規化（norm(x) !== x）、operator、expect、dedupeM、dedupeSameBranch、branchSuffix、note、channel 重複。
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
    if (b.branchSuffix !== undefined && !BRANCH_ENDS.includes(b.branchSuffix)) errors.push(`${at} branchSuffix 必須是門市名允許的結尾字之一（${BRANCH_ENDS.join('、')}）`);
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

// ---- 地名表（規格的可砍項 C1）與地名檢核 ----

/**
 * 22 個縣市：ISO 3166-2 代碼與下拉選單的分組名稱。G 批查詢依這個順序一個縣市一段，
 * 回應用 `out count` 的輸出當分隔，再依序對回縣市。
 */
export const COUNTIES = [
  ['TW-KEE', '基隆市'], ['TW-TPE', '台北市'], ['TW-NWT', '新北市'], ['TW-TAO', '桃園市'], ['TW-HSZ', '新竹市'], ['TW-HSQ', '新竹縣'],
  ['TW-MIA', '苗栗縣'], ['TW-TXG', '台中市'], ['TW-CHA', '彰化縣'], ['TW-NAN', '南投縣'], ['TW-YUN', '雲林縣'], ['TW-CYI', '嘉義市'],
  ['TW-CYQ', '嘉義縣'], ['TW-TNN', '台南市'], ['TW-KHH', '高雄市'], ['TW-PIF', '屏東縣'], ['TW-ILA', '宜蘭縣'], ['TW-HUA', '花蓮縣'],
  ['TW-TTT', '台東縣'], ['TW-PEN', '澎湖縣'], ['TW-KIN', '金門縣'], ['TW-LIE', '連江縣'],
];

/** 預設當成「超商」的通路：地名檢核用它們確認種子座標真的落在市區。 */
export const CONVENIENCE_CHANNELS = ['seven-eleven', 'familymart', 'hilife', 'okmart'];

/**
 * 把 G 批的回應切回各縣市。elements 是回應的 elements：每個縣市一段節點，後面跟一個 type 是 count 的元素。
 * 分隔的個數要和縣市數相同、每個分隔回報的筆數要和那一段的節點數相同，否則整批不採用
 * （這個查詢寫法沒有在真實的 Overpass 上驗過，寧可不用也不要把地名配到錯的縣市）。
 * 回傳 { ok, blocks: [{ group, nodes }], error }。
 */
export function splitAreaBlocks(elements, counties = COUNTIES) {
  const blocks = [];
  let nodes = [];
  for (const el of Array.isArray(elements) ? elements : []) {
    if (el && el.type === 'count') {
      const t = el.tags && typeof el.tags === 'object' ? el.tags : {};
      // 分隔的內容來自 Overpass 伺服器：只認純數字，訊息裡也只放數字（這段文字會進報告）
      const raw = t.total ?? t.nodes;
      const said = (typeof raw === 'string' || typeof raw === 'number') && /^\d{1,9}$/.test(String(raw)) ? Number(raw) : NaN;
      if (said !== nodes.length) return { ok: false, blocks: [], error: `第 ${blocks.length + 1} 段的分隔回報${Number.isNaN(said) ? '的不是數字' : ` ${said} 筆`}，實際是 ${nodes.length} 筆` };
      if (blocks.length >= counties.length) return { ok: false, blocks: [], error: `分隔比縣市數（${counties.length}）多` };
      blocks.push({ group: counties[blocks.length][1], nodes });
      nodes = [];
    } else if (el && el.type === 'node') nodes.push(el);
  }
  if (nodes.length) return { ok: false, blocks: [], error: '最後一段後面沒有分隔' };
  if (blocks.length !== counties.length) return { ok: false, blocks: [], error: `分隔有 ${blocks.length} 個，應該是 ${counties.length} 個` };
  return { ok: true, blocks, error: '' };
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const areaList = (areas) => (Array.isArray(areas) ? areas : areas && Array.isArray(areas.areas) ? areas.areas : []);

/**
 * 地名檢核（種子與管線產生的都用）。areas：地名陣列（或帶 areas 的物件）；places：快照的列。
 * 每個地名算「2 公里內的已比對店點數」與「最近一間超商的距離」。
 * kind 是 city、station 而且 1 公里內沒有超商的列為待確認（pending）：座標可能寫錯了。
 * opts.convenience：當成超商的通路 id（預設 CONVENIENCE_CHANNELS）。
 * 回傳 [{ id, name, group, kind, stores2km, convenienceM（公尺，四捨五入；完全沒有超商是 null）, pending }]，順序同輸入。
 */
export function checkAreas(areas, places, opts = {}) {
  const conv = new Set(opts.convenience || CONVENIENCE_CHANNELS);
  const rows = Array.isArray(places) ? places : [];
  return areaList(areas).map((a) => {
    let stores = 0;
    let best = Infinity;
    if (a && Number.isFinite(a.lat) && Number.isFinite(a.lng)) {
      const latE5 = a.lat * 1e5;
      for (const p of rows) {
        const isConv = conv.has(p[0]);
        // 先用緯度差粗篩：2 公里約 1,810 個 E5；超商另外要找最近的，所以還沒找到 2 公里內的之前不能跳過
        if (Math.abs(p[2] - latE5) > 2000 && !(isConv && best > 2000)) continue;
        const d = distanceM(a.lat, a.lng, p[2] / 1e5, p[3] / 1e5);
        if (d <= 2000) stores++;
        if (isConv && d < best) best = d;
      }
    }
    const kind = a && a.kind;
    return { id: a && a.id, name: a && a.name, group: a && a.group, kind, stores2km: stores, convenienceM: best === Infinity ? null : Math.round(best), pending: (kind === 'city' || kind === 'station') && !(best <= 1000) };
  });
}

/**
 * 由 G 批的回應產生地名表（規格的可砍項 C1）。
 * blocks：[{ group: 縣市名, nodes: [Overpass 的 place 節點] }]（splitAreaBlocks() 的結果）；
 * seed：areas.seed.json 解析後的物件；places：這一輪要寫出的店點。
 * opts：{ min = 150, max = 500   // 合格地名的筆數不在這個範圍就不採用
 *         prevAreas              // 上一份 areas.json（src 是 osm 才當比較基準）；沒有就是第一次產生，不隔離
 *         pending                // 上一輪待觀察的地名 [[id, name, 第一次看到的日期]]
 *         today, nearM = 5000    // 5 公里內沒有任何已比對店點的地名不輸出
 *         minPendingDays = 0     // 待觀察的地名至少要放幾天才能採用（同 gate()）
 *         check }                // 種子的檢核結果（checkAreas(seed, places)）；沒給就自己算
 * 規則：名稱取 name（沒有就 name:zh），要過 validAreaName()；和縣市同名的節點（縣市本身）不收；同縣市同名只留編號小的；
 *       id 是 d- 加節點編號；座標四捨五入到小數 3 位；5 公里內沒有店點的不輸出；其餘新出現或改名的地名隔離一輪；
 *       再併入種子裡 kind 是 station、city 而且通過檢核的項目（taipei-main-station 一定帶著）。
 * 回傳 { ok, reason, doc: { v: 1, src: 'osm', areas }, count, first,
 *        quarantined: [{ id, name, group, kind: 'new'|'renamed', was }], promoted: [{ id, name, group }],
 *        pending: [[id, name, date]], dropped: { badName, sameAsGroup, duplicate, outside, noStore, seedPending },
 *        badSamples: [不合規則的名稱樣本（外部文字）], noStore: [沒有店點而不輸出的地名] }
 * ok 為否時 doc 是 null（呼叫端沿用上一份 areas.json，沒有就用種子）。
 */
export function toAreas(blocks, seed, places, opts = {}) {
  const { min = 150, max = 500, prevAreas = null, today = '', nearM = 5000 } = opts;
  const out = { ok: false, reason: '', doc: null, count: 0, first: true, quarantined: [], promoted: [], pending: [], dropped: { badName: 0, sameAsGroup: 0, duplicate: 0, outside: 0, noStore: 0, seedPending: 0 }, badSamples: [], noStore: [] };
  const seedAreas = areaList(seed);
  if (!seedAreas.some((a) => a && a.id === 'taipei-main-station')) { out.reason = '種子地名表沒有 taipei-main-station'; return out; }
  // 分組名稱以種子的寫法為準（「台」「臺」不一致時畫面上才不會分成兩組）
  const seedGroup = new Map(seedAreas.filter((a) => a && typeof a.group === 'string').map((a) => [norm(a.group), a.group]));
  const order = new Map(COUNTIES.map(([, g], i) => [norm(g), i]));
  const districts = [];
  const seenName = new Map();
  for (const b of Array.isArray(blocks) ? blocks : []) {
    const group = seedGroup.get(norm(b.group)) || b.group;
    const nodes = [...(b.nodes || [])].filter((n) => n && n.type === 'node' && Number.isSafeInteger(n.id) && n.id > 0).sort((x, y) => x.id - y.id);
    for (const n of nodes) {
      const tags = tagsOf(n);
      const name = (str(tags.name) || str(tags['name:zh'])).trim();
      if (!validAreaName(name)) { out.dropped.badName++; if (name && out.badSamples.length < 20) out.badSamples.push(name.slice(0, 60)); continue; }
      if (norm(name) === norm(group)) { out.dropped.sameAsGroup++; continue; }
      if (!Number.isFinite(n.lat) || !Number.isFinite(n.lon) || !inTaiwan(n.lat, n.lon)) { out.dropped.outside++; continue; }
      const key = `${norm(group)}|${name}`;
      if (seenName.has(key)) { out.dropped.duplicate++; continue; }
      seenName.set(key, true);
      districts.push({ id: `d-${n.id}`, name, group, lat: round3(n.lat), lng: round3(n.lon), kind: 'district' });
    }
  }
  out.count = districts.length;
  if (districts.length < min || districts.length > max) { out.reason = `合格的鄉鎮市區地名有 ${districts.length} 筆，不在 ${min} 到 ${max} 筆的範圍內，不採用`; return out; }

  // 5 公里內沒有任何已比對店點的地名不輸出（選了也是空的）。先濾掉再談隔離：
  // 不輸出的地名不會出現在上一份 areas.json 裡，放進隔離只會每一輪都被當成「新出現」
  const rows = Array.isArray(places) ? places : [];
  const span = Math.ceil(nearM / 1.1) + 10; // 緯度差的粗篩（E5）
  const withStore = districts.filter((d) => {
    const latE5 = d.lat * 1e5;
    const near = rows.some((p) => Math.abs(p[2] - latE5) <= span && distanceM(d.lat, d.lng, p[2] / 1e5, p[3] / 1e5) <= nearM);
    if (!near) { out.dropped.noStore++; out.noStore.push(d.name); }
    return near;
  });
  // 隔離：新出現或改名的地名先觀察一輪（第一次產生時不隔離）
  const prevList = prevAreas && prevAreas.src === 'osm' ? areaList(prevAreas).filter((a) => a && a.kind === 'district') : null;
  out.first = !prevList;
  const prevOf = new Map((prevList || []).map((a) => [a.id, a]));
  const pendOf = new Map((Array.isArray(opts.pending) ? opts.pending : []).filter((p) => Array.isArray(p) && typeof p[0] === 'string').map((p) => [p[0], p]));
  const kept = [];
  for (const d of withStore) {
    const old = prevOf.get(d.id);
    if (out.first || (old && old.name === d.name)) { kept.push(d); continue; }
    const p = pendOf.get(d.id);
    const same = !!p && p[1] === d.name;
    if (same && dayDiff(p[2], today) >= (opts.minPendingDays > 0 ? opts.minPendingDays : 0)) { kept.push(d); out.promoted.push({ id: d.id, name: d.name, group: d.group }); continue; }
    out.pending.push(same ? [p[0], p[1], p[2]] : [d.id, d.name, today]);
    if (!same) out.quarantined.push({ id: d.id, name: d.name, group: d.group, kind: old ? 'renamed' : 'new', was: old ? old.name : null });
    if (old && validAreaName(old.name)) kept.push({ id: old.id, name: old.name, group: d.group, lat: old.lat, lng: old.lng, kind: 'district' }); // 改名的先保留舊名
  }
  // 種子裡通過檢核的車站與縣市中心
  const check = new Map((opts.check || checkAreas(seedAreas, rows)).map((c) => [c.id, c]));
  const fromSeed = [];
  for (const a of seedAreas) {
    if (!a || (a.kind !== 'station' && a.kind !== 'city')) continue;
    const c = check.get(a.id);
    if (a.id !== 'taipei-main-station' && c && c.pending) { out.dropped.seedPending++; continue; }
    fromSeed.push({ id: a.id, name: a.name, group: a.group, lat: a.lat, lng: a.lng, kind: a.kind });
  }
  const rank = (a) => (order.has(norm(a.group)) ? order.get(norm(a.group)) : COUNTIES.length);
  const seedPos = new Map(fromSeed.map((a, i) => [a.id, i]));
  const areas = [...fromSeed, ...kept].sort((x, y) => rank(x) - rank(y) || cmpStr(x.group, y.group)
    || (seedPos.has(x.id) ? 0 : 1) - (seedPos.has(y.id) ? 0 : 1)
    || (seedPos.has(x.id) ? seedPos.get(x.id) - seedPos.get(y.id) : cmpStr(x.name, y.name) || cmpStr(x.id, y.id)));
  out.ok = true;
  out.doc = { v: 1, src: 'osm', areas };
  return out;
}

/** areas.json 的文字內容：固定欄位順序，一筆一行。 */
export function serializeAreas(doc) {
  const rows = doc.areas.map((a) => JSON.stringify({ id: a.id, name: a.name, group: a.group, lat: a.lat, lng: a.lng, kind: a.kind }));
  return `{"v":1,"src":${JSON.stringify(doc.src)},"areas":[\n${rows.join(',\n')}\n]}\n`;
}

// ---- 報告 ----

const FULLWIDTH = { '<': '＜', '>': '＞', '[': '［', ']': '］', '(': '（', ')': '）', '!': '！', '#': '＃', '|': '｜' };

/**
 * 報告用的字串過濾。報告會變成 GitHub 議題的內文，而 OpenStreetMap 的名稱任何人都能改成含 @帳號、
 * Markdown 連結或圖片語法的字串，所以報告裡所有來自外部的字串（OpenStreetMap 的標記、Overpass 伺服器回的訊息）都要先過這一關：
 * 截到 max 個字（預設 40）→ 去掉控制字元、換行與看不見的格式字元 → 移除反引號 → @ 換成全形 →
 * 網址開頭（http:、https:、www. 與其他「xxx://」）換成 [網址] → < > [ ] ( ) ! # | 換成全形 → 包進行內程式碼。
 */
export function mdSafe(s, max = 40) {
  let t = '';
  for (const c of String(s ?? '')) { if (t.length + c.length > max) break; t += c; }
  t = t.replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, ' ')
    .replace(/`/g, '')
    .replace(/@/g, '＠')
    .replace(/[a-z][a-z0-9+.-]*:\/\/|https?:|www\./giu, '[網址]')
    .replace(/[<>[\]()!#|]/g, (c) => FULLWIDTH[c])
    .replace(/\s+/gu, ' ')
    .trim();
  return `\`${t || ' '}\``;
}

// 管線自己組出來的句子（不採用的原因這類）：照 mdSafe() 過濾但不包成行內程式碼。
// 這些句子本來就只該有本站的文字與數字；多這一層是防呆，哪天有人把外部字串接進去也不會變成提及、連結或圖片。
const plain = (s, max = 200) => mdSafe(s, max).slice(1, -1);
// 本站自己的值（通路 id、檔名、設定值）：放進行內程式碼，只去掉反引號與換行
const code = (s) => `\`${String(s ?? '').replace(/[`\r\n]/g, ' ').trim() || ' '}\``;
const secs = (ms) => `${((ms || 0) / 1000).toFixed(1)} 秒`;
const hostOf = (u) => { try { return new URL(u).host; } catch { return String(u || ''); } };
const deg3 = (e5) => (e5 / 1e5).toFixed(3);
const KIND_TEXT = { new: '新增', renamed: '改名', moved: '位置移動' };

/** 「本週新增、轉正與改名」的全部項目（報告與門市名清單共用）。依通路、來源元素排序。 */
function changeRows(gated) {
  if (!gated) return [];
  const rows = [
    ...gated.quarantined.map((q) => ({ ...q, state: '待觀察' })),
    ...(gated.held || []).map((q) => ({ ...q, state: q.ready ? '期滿待換' : '觀察中' })),
    ...gated.promoted.map((q) => ({ ...q, state: q.by === 'accept-new' ? '已放行' : '轉正' })),
  ];
  return rows.sort((a, b) => comparePlaces([a.channel, a.osm], [b.channel, b.osm]));
}

/**
 * 門市名清單（純文字，給 --names 指定的檔案；工作流程會上傳成 artifact）。
 * 內容：這一輪待觀察、轉正、放行的全部項目，以及第一次收進來的通路的全量門市名。
 * 每列以 Tab 分隔：狀態、類別、通路、來源元素、緯度,經度（小數 3 位）、門市名、原本的門市名。
 * 這裡的門市名都已通過 validBranch()（或是空字串）。
 */
export function namesText(ctx) {
  const { today, gated } = ctx;
  const L = [`# 店點更新 ${today}：門市名清單`, '# 名稱來自 OpenStreetMap（任何人都能編輯），只供人工檢視；欄位以 Tab 分隔', ''];
  const rows = changeRows(gated);
  L.push(`## 本週新增（待觀察）、轉正與改名：${rows.length} 列`, '# 狀態\t類別\t通路\t來源元素\t緯度,經度\t門市名\t原本的門市名');
  for (const r of rows) L.push([r.state, KIND_TEXT[r.kind], r.channel, r.osm, `${deg3(r.lat)},${deg3(r.lng)}`, r.branch, r.was ?? ''].join('\t'));
  const fresh = new Set(gated && !gated.abort ? gated.fresh : []);
  const first = gated && !gated.abort ? gated.places.filter((p) => fresh.has(p[0])) : [];
  L.push('', `## 第一次收進來的通路（不隔離，全量列出）：${fresh.size} 個通路、${first.length} 列`, '# 通路\t來源元素\t緯度,經度\t門市名');
  for (const p of first) L.push([p[0], p[1], `${deg3(p[2])},${deg3(p[3])}`, p[4]].join('\t'));
  return `${L.join('\n')}\n`;
}

/**
 * 產生 Markdown 報告。ctx 由 fetch-places.mjs 的 main() 組出來：
 *   today, mode, dryRun, outcome, outDir, osmBase, stale: [批],
 *   batchList: [{ id, label }], batches: { 批: { ok, stale, endpoint, attempts, ms, elements, osmBase, error } },
 *   brands, prevCounts: Map, prevTotal, matchedCounts: Map, result: toPlaces() 的結果, gated: gate() 的結果（或 null）,
 *   unmatchedByBatch: Map<批, Map<名稱, 次數>>, budget: { minutes, hit }, accept: { drop: [], new: [] },
 *   scrubbed: 上一份快照裡被清空的舊門市名筆數, warnings: [設定檔的警告], uaNote: User-Agent 用了預設聯絡網址時的提醒（沒有就是空字串）, namesFile: 門市名清單的檔名,
 *   areas: { seed: 有沒有種子, check: checkAreas() 的結果, checked: 布林, gen: toAreas() 的結果或 null, note: 文字 },
 *   limit: 「本週新增」一節最多列幾列（預設 300）, minPendingDays: 待觀察至少放幾天（只用在說明文字，預設 6）。
 * 報告裡所有來自外部的字串都經 mdSafe()；報告本身不輸出任何來自外部資料的 URL。
 */
export function report(ctx) {
  const { today, mode, dryRun, outcome, batches, batchList, brands, prevCounts, matchedCounts, result, gated, unmatchedByBatch, osmBase, outDir } = ctx;
  const stale = ctx.stale || [];
  const limit = ctx.limit || 300;
  const names = ctx.namesFile || 'geo-names.txt';
  const areas = ctx.areas || null;
  const L = [];
  const num = (n) => String(n ?? 0);
  L.push(`# 店點更新報告 ${today}`, '');
  L.push(`- 模式：${mdSafe(mode, 120)}${dryRun ? '（dry-run，不寫檔）' : ''}`);
  L.push(`- 結果：**${outcome}**`);
  L.push(`- 輸出資料夾：${code(outDir)}`);
  L.push(`- OpenStreetMap 資料時間：${osmBase ? mdSafe(osmBase) : '（沒有）'}${stale.length ? `（第 ${stale.join('、')} 批的資料落後超過 3 天）` : ''}`);
  if (gated) L.push(`- 筆數：上一份 ${num(ctx.prevTotal)} 筆 → 這一輪 ${gated.abort ? '（放棄，不寫檔）' : `${gated.places.length} 筆；另有 ${gated.meta.pending.length} 筆在觀察中（不會出現在網站上）`}`);
  if (ctx.budget) L.push(`- 連線的時間預算：${ctx.budget.minutes} 分鐘，${ctx.budget.hit ? '**已用完**，沒做完的批次視為失敗' : '沒有用完'}`);
  if (ctx.accept && (ctx.accept.drop.length || ctx.accept.new.length)) L.push(`- 這一次放行：${[ctx.accept.drop.length ? `accept_drop=${code(ctx.accept.drop.join(','))}` : '', ctx.accept.new.length ? `accept_new=${code(ctx.accept.new.join(','))}` : ''].filter(Boolean).join('、')}`);
  if (ctx.scrubbed) L.push(`- 上一份快照裡有 ${ctx.scrubbed} 筆門市名不合現在的規則，比較時已當成空白`);
  for (const w of ctx.warnings || []) L.push(`- 設定檔提醒：${mdSafe(w, 120)}`);
  if (ctx.uaNote) L.push(`- 提醒：${ctx.uaNote}`); // 本站自己寫死的句子（fetch-places.mjs），不是外部字串

  // 1. 各通路筆數
  const carried = new Map((gated ? gated.carried : []).map((c) => [c.channel, c.reason]));
  const rejected = new Map((gated ? gated.rejected : []).map((c) => [c.channel, c.reason]));
  const countOf = (list) => { const m = new Map(); for (const x of list) m.set(x.channel, (m.get(x.channel) || 0) + 1); return m; };
  const quar = countOf(gated ? [...gated.quarantined, ...(gated.held || [])] : []);
  const prom = countOf(gated ? gated.promoted : []);
  L.push('', '## 各通路筆數', '', '| 通路 | 批 | 上一份 | 這一輪比對到 | 寫入 | 待觀察 | 轉正 | 移除 | 門市名清空 | 狀態 | 比對依據 |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const b of brands) {
    const ch = b.channel;
    const by = result.by[ch] || {};
    const byText = ['wikidata', 'brand', 'name', 'operator', 'assign', 'add'].filter((k) => by[k]).map((k) => `${k} ${by[k]}`).join('、');
    const written = gated && !gated.abort && gated.meta.channels[ch] ? gated.meta.channels[ch].count : 0;
    const state = carried.has(ch) ? '**沿用上一份**' : rejected.has(ch) ? '**不收**' : gated && gated.abort ? '（整次放棄）' : written ? (gated && gated.fresh.includes(ch) ? '第一次收' : '更新') : '沒有資料';
    L.push(`| ${code(ch)} | ${batchesOf(b).join('、') || '—'} | ${num(prevCounts.get(ch))} | ${num(matchedCounts.get(ch))} | ${gated && gated.abort ? '' : written} | ${num(quar.get(ch))} | ${num(prom.get(ch))} | ${num(gated && gated.removed[ch])} | ${num(result.blankedCount[ch])} | ${state} | ${byText} |`);
  }
  if (gated) {
    L.push('', '## 沿用、不收與放棄', '');
    const lines = [...gated.carried.map((c) => `- 沿用 ${code(c.channel)}：${c.reason}`), ...gated.rejected.map((c) => `- 不收 ${code(c.channel)}：${c.reason}`), ...gated.reasons.map((r) => `- ${r}`)];
    L.push(...(lines.length ? lines : ['（沒有）']));
    if (gated.carried.length || gated.rejected.length || gated.abort) {
      L.push('', '先分辨原因再決定要不要放行（手動執行工作流程時填）：筆數下降是真的（品牌改名、收掉門市）填 `accept_drop`；筆數增加是真的（對照表剛校正、品牌展店）填 `accept_new`。只是比對規則漏掉新寫法時，改 `data/geo/brands.json`，不要放行。`expect` 的範圍也在那個檔調整。');
    }
  }

  // 2. 本週新增（待觀察）、轉正與改名
  const rows = changeRows(gated);
  L.push('', '## 本週新增（待觀察）、轉正與改名的門市', '');
  L.push(`「待觀察」的項目這一輪不會出現在網站上，下一輪（至少隔 ${ctx.minPendingDays ?? 6} 天）名稱與位置都沒變才轉正；「觀察中」是之前就在觀察、還沒滿天數的；「期滿待換」是天數滿了、但那個通路這一輪沿用上一份，下一輪才換；「轉正」「已放行」的從這一輪開始出現。名稱是 OpenStreetMap 上的文字，請看一眼有沒有不該出現的內容；要下架某一筆，把它的來源元素加進 \`data/geo/overrides.json\` 的 \`exclude\`。`, '');
  if (!rows.length) L.push('（沒有）');
  else {
    L.push('| 狀態 | 類別 | 通路 | 來源元素 | 門市名 | 原本的門市名 | 座標 |', '| --- | --- | --- | --- | --- | --- | --- |');
    for (const r of rows.slice(0, limit)) {
      L.push(`| ${r.state} | ${KIND_TEXT[r.kind]} | ${code(r.channel)} | ${code(r.osm)} | ${r.branch ? mdSafe(r.branch) : '（未命名）'} | ${r.kind === 'new' ? '' : r.was ? mdSafe(r.was) : '（未命名）'} | ${deg3(r.lat)}, ${deg3(r.lng)} |`);
    }
    L.push('', rows.length > limit ? `共 ${rows.length} 列，這裡只列前 ${limit} 列；完整清單在這次執行的 artifact 裡的 ${code(names)}。` : `共 ${rows.length} 列。`);
  }
  if (gated && !gated.abort && gated.fresh.length) {
    const n = gated.fresh.reduce((s, ch) => s + gated.meta.channels[ch].count, 0);
    L.push('', `第一次收進來的通路（${gated.fresh.map(code).join('、')}，共 ${n} 筆）不隔離，直接上線；全量門市名清單在這次執行的 artifact 裡的 ${code(names)}。`);
  }

  // 3. 門市名被清空
  L.push('', '## 門市名不合規則而清空的（畫面顯示「未命名門市」）', '');
  const blankTotal = Object.values(result.blankedCount).reduce((s, v) => s + v, 0);
  if (!blankTotal) L.push('（沒有）');
  else {
    L.push(`共 ${blankTotal} 筆。門市名採正面表列（結尾要是店、門市、館、站等，不可含禁用字樣）；下面是各通路的筆數與最多 5 個樣本（原始文字，已過濾）。`, '');
    for (const b of brands) {
      const n = result.blankedCount[b.channel];
      if (!n) continue;
      L.push(`- ${code(b.channel)} ${n} 筆：${(result.blanked.get(b.channel) || []).map((s) => mdSafe(s)).join('、')}`);
    }
  }

  // 4. 沒比對到、同時符合、範圍外、排除
  L.push('', '## 沒比對到的名稱（類型在白名單內；各批前 50 名）', '', '有該收的寫法就加進 `data/geo/brands.json` 的 `names`（要先正規化）。', '');
  for (const b of batchList.filter((x) => BATCH_IDS.includes(x.id))) {
    const m = unmatchedByBatch.get(b.id) || new Map();
    const top = [...m].sort((x, y) => y[1] - x[1] || cmpStr(x[0], y[0])).slice(0, 50);
    const total = [...m.values()].reduce((s, v) => s + v, 0);
    L.push(`**第 ${b.id} 批（${b.label}）**：${total} 個元素、${m.size} 種名稱`, '', top.length ? top.map(([k, v]) => `${mdSafe(k)}×${v}`).join('、') : '（沒有）', '');
  }
  L.push('## 同時符合兩個通路的元素', '');
  L.push(...(result.dual.length ? result.dual.slice(0, 100).map((d) => `- ${code(d.osm)} ${mdSafe(d.name)}：取 ${code(d.channel)}，也符合 ${d.also.map(code).join('、')}`) : ['（沒有）']));
  if (result.dual.length > 100) L.push(`- …另外 ${result.dual.length - 100} 筆`);
  L.push('', '## 被台灣範圍（inTaiwan）擋掉的元素', '');
  L.push(...(result.outside.length ? result.outside.slice(0, 100).map((d) => `- ${code(d.osm)} ${mdSafe(d.name)}（${code(d.channel)}）：${Number(d.lat).toFixed(5)}, ${Number(d.lng).toFixed(5)}`) : ['（沒有）']));
  if (result.outside.length > 100) L.push(`- …另外 ${result.outside.length - 100} 筆`);
  const why = new Map();
  for (const d of result.dropped) { const k = d.reason.startsWith('與 ') ? '與同通路的另一筆重複（去重）' : d.reason; why.set(k, (why.get(k) || 0) + 1); }
  L.push('', '## 排除的元素（歇業、沒有座標、人工排除、去重）', '');
  L.push(...(why.size ? [...why].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0])).map(([k, v]) => `- ${k}：${v} 筆`) : ['（沒有）']));
  const past = result.lifecycleKept || [];
  if (past.length) {
    const tagCount = new Map();
    for (const x of past) tagCount.set(x.tag, (tagCount.get(x.tag) || 0) + 1);
    L.push('', `另有 ${past.length} 筆帶著「這裡以前是什麼」的標記（${[...tagCount].sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0])).map(([k, v]) => `${code(k)} ${v} 筆`).join('、')}），但現行的類型標記還在，照常收錄。裡面如果有已經歇業的，把來源元素加進 \`data/geo/overrides.json\` 的 \`exclude\`。前 ${Math.min(60, past.length)} 筆：${past.slice(0, 60).map((x) => code(x.osm)).join('、')}`);
  }

  // 5. 地名
  L.push('', '## 地名檢核與地名表', '');
  if (!areas || !areas.seed) L.push(areas && areas.note ? areas.note : '沒有種子地名表（`data/geo/areas.seed.json`），這一輪不做地名檢核。');
  else {
    const waiting = areas.check.filter((c) => c.pending);
    L.push(`種子地名 ${areas.check.length} 筆，${waiting.length ? `**${waiting.length} 筆待確認**（縣市中心或車站 1 公里內沒有超商，座標可能寫錯）` : '全部通過檢核'}；\`areasChecked\` 是 ${areas.checked ? '`true`' : '`false`'}。`);
    for (const c of waiting) L.push(`- 待確認 ${code(c.id)}（${mdSafe(c.name)}）：2 公里內 ${c.stores2km} 間店點，最近的超商${c.convenienceM == null ? '找不到' : `在 ${c.convenienceM} 公尺外`}`);
    if (areas.note) L.push('', areas.note);
    const g = areas.gen;
    if (g) {
      if (!g.ok) L.push('', `鄉鎮市區地名表：**這一輪不採用**（${plain(g.reason, 200)}），沿用上一份或種子。`);
      else {
        L.push('', `鄉鎮市區地名表：合格 ${g.count} 筆，輸出 ${g.doc.areas.length} 筆（含種子的車站與縣市中心）${g.first ? '；第一次產生，不隔離' : ''}。`);
        const d = g.dropped;
        L.push(`- 沒收的：名稱不合規則 ${d.badName}、和縣市同名 ${d.sameAsGroup}、同縣市重複 ${d.duplicate}、座標不在台灣 ${d.outside}、5 公里內沒有店點 ${d.noStore}、種子待確認 ${d.seedPending}`);
        if (g.badSamples.length) L.push(`- 名稱不合規則的樣本：${g.badSamples.map((s) => mdSafe(s)).join('、')}`);
        if (g.noStore.length) L.push(`- 5 公里內沒有店點而不輸出：${g.noStore.slice(0, 60).map((s) => mdSafe(s)).join('、')}${g.noStore.length > 60 ? `…共 ${g.noStore.length} 筆` : ''}`);
        if (g.quarantined.length) L.push(`- 新增或改名（待觀察，這一輪不輸出新值）：${g.quarantined.map((q) => `${mdSafe(q.group)} ${mdSafe(q.name)}${q.was ? `（原本是 ${mdSafe(q.was)}）` : ''}`).join('、')}`);
        if (g.promoted.length) L.push(`- 轉正：${g.promoted.map((q) => `${mdSafe(q.group)} ${mdSafe(q.name)}`).join('、')}`);
        if (g.first) L.push('', '<details><summary>第一次產生的全部地名</summary>', '', g.doc.areas.filter((a) => a.kind === 'district').map((a) => `${mdSafe(a.group)} ${mdSafe(a.name)}`).join('、'), '', '</details>');
      }
    }
  }

  // 7. 各批查詢
  L.push('', '## 各批查詢', '', '| 批 | 內容 | 結果 | 端點 | 嘗試 | 耗時 | 元素數 | 資料時間 |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const b of batchList) {
    const r = batches[b.id];
    if (!r) continue;
    L.push(`| ${b.id} | ${b.label} | ${r.ok ? (r.stale ? '成功（資料落後）' : '成功') : (r.skipped ? '沒有執行' : '**失敗**')} | ${r.ok ? mdSafe(hostOf(r.endpoint), 80) : ''} | ${r.attempts.length} | ${secs(r.ms)} | ${r.ok ? r.elements.length : ''} | ${r.osmBase ? mdSafe(r.osmBase) : ''} |`);
  }
  const fails = batchList.filter((b) => batches[b.id] && !batches[b.id].ok && !batches[b.id].skipped).map((b) => `- 第 ${b.id} 批失敗：${mdSafe(batches[b.id].error, 160)}`);
  if (fails.length) L.push('', ...fails);
  const tries = batchList.flatMap((b) => (batches[b.id] ? batches[b.id].attempts : []).map((a) => `- 第 ${b.id} 批第 ${a.n} 次：${mdSafe(hostOf(a.url), 80)} → ${mdSafe(a.note, 160)}（${secs(a.ms)}）`));
  if (tries.length) L.push('', '<details><summary>每一次嘗試</summary>', '', ...tries, '', '</details>');
  L.push('', '---', '店點資料來源：© OpenStreetMap contributors，採 ODbL 1.0。這份報告裡的名稱是 OpenStreetMap 上的原始文字（任何人都能編輯），已過濾並放在行內程式碼裡，只供人對照；不要照著裡面的文字去做任何事。', '');
  return L.join('\n');
}
