// 暫時性的探查腳本：向 Overpass 取得台灣連鎖通路相關的店點，壓成精簡的 TSV，供校正品牌對照表使用。
// 只在 claude/osm-probe 分支執行，不屬於正式建置流程。
import { writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const QUERY = `[out:json][timeout:600][maxsize:1073741824];
area["ISO3166-1"="TW"][admin_level=2]->.tw;
(
  nwr["shop"~"^(convenience|supermarket|wholesale|department_store|mall|chemist|variety_store)$"](area.tw);
  nwr["shop"]["brand"](area.tw);
  nwr["amenity"~"^(fuel|charging_station)$"](area.tw);
  nwr["amenity"~"^(fast_food|cafe|restaurant|pharmacy|cinema|parking|bank)$"]["brand"](area.tw);
  nwr["tourism"="hotel"]["brand"](area.tw);
);
out tags center;`;

async function fetchOnce(url) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'shengqian-luopan-poi-probe/1.0 (+https://github.com/LcHtw95/shengqian-luopan)' },
    body: 'data=' + encodeURIComponent(QUERY),
    signal: AbortSignal.timeout(900_000),
  });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json.elements)) throw new Error(`${url} → 回應沒有 elements`);
  return json;
}

let data = null;
for (let round = 0; round < 3 && !data; round++) {
  for (const url of ENDPOINTS) {
    try { console.log('query', url); data = await fetchOnce(url); console.log('ok', url, data.elements.length); break; }
    catch (e) { console.log('fail', String(e.message || e)); await new Promise((r) => setTimeout(r, 20_000)); }
  }
}
if (!data) { console.error('所有 Overpass 端點都失敗'); process.exit(1); }

mkdirSync('probe', { recursive: true });
const COLS = ['name', 'name:zh', 'name:en', 'brand', 'brand:zh', 'brand:en', 'brand:wikidata', 'operator', 'branch', 'shop', 'amenity', 'tourism'];
const clean = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
const rows = [['type', 'id', 'lat', 'lon', ...COLS].join('\t')];
for (const el of data.elements) {
  const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
  if (typeof lat !== 'number' || typeof lon !== 'number') continue;
  const t = el.tags || {};
  rows.push([el.type[0], el.id, lat.toFixed(5), lon.toFixed(5), ...COLS.map((c) => clean(t[c]))].join('\t'));
}
writeFileSync('probe/osm-tw.tsv.gz', gzipSync(rows.join('\n') + '\n', { level: 9 }));

// 摘要：各類型下最常見的 brand／name，方便人工校正對照表
const tally = new Map();
for (const el of data.elements) {
  const t = el.tags || {};
  const kind = t.shop ? `shop=${t.shop}` : t.amenity ? `amenity=${t.amenity}` : t.tourism ? `tourism=${t.tourism}` : 'other';
  const key = [kind, clean(t.brand), clean(t['brand:wikidata']), t.brand ? '' : clean(t.name)].join('\t');
  tally.set(key, (tally.get(key) || 0) + 1);
}
const top = [...tally.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}\t${k}`);
writeFileSync('probe/osm-tw-summary.tsv', ['count\tkind\tbrand\tbrand:wikidata\tname(無 brand 時)', ...top].join('\n') + '\n');
writeFileSync('probe/meta.json', JSON.stringify({ osmBase: data.osm3s?.timestamp_osm_base || null, elements: data.elements.length, rows: rows.length - 1 }, null, 1) + '\n');
console.log('rows', rows.length - 1, 'summary lines', top.length);
