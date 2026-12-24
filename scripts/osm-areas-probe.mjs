// 暫時性的探查腳本：取得台灣的行政區（中心點）與鐵路車站，供建立地名表使用。只在 claude/osm-probe 分支執行。
import { writeFileSync, mkdirSync } from 'node:fs';
const URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const UA = 'shengqian-luopan-poi-probe/1.0 (+https://github.com/LcHtw95/shengqian-luopan)';
async function q(query) {
  for (let i = 1; i <= 8; i++) {
    try {
      const URL_ = URLS[(i - 1) % URLS.length]; console.log('try', URL_);
      const res = await fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA }, body: 'data=' + encodeURIComponent(query), signal: AbortSignal.timeout(400_000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      if (j.remark) throw new Error('remark: ' + j.remark);
      return j.elements;
    } catch (e) { console.log('retry', i, String(e.message || e), String(e.cause?.code || e.cause?.message || '')); await new Promise((r) => setTimeout(r, 45_000)); }
  }
  throw new Error('failed');
}
const clean = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
mkdirSync('probe', { recursive: true });
const places = await q(`[out:json][timeout:300];area["ISO3166-1"="TW"][admin_level=2]->.tw;node["place"~"^(city|town|suburb|village)$"](area.tw);out body;`);
console.log('places', places.length);
const P = ['name', 'name:zh', 'name:en', 'place', 'is_in', 'population', 'wikidata', 'admin_level'];
writeFileSync('probe/place-nodes.tsv', [['id', 'lat', 'lon', ...P].join('\t'), ...places.filter((e) => typeof e.lat === 'number').map((e) => [e.id, e.lat.toFixed(5), e.lon.toFixed(5), ...P.map((k) => clean(e.tags?.[k]))].join('\t'))].join('\n') + '\n');
await new Promise((r) => setTimeout(r, 15_000));
const st = await q(`[out:json][timeout:300];area["ISO3166-1"="TW"][admin_level=2]->.tw;(nwr["railway"="station"](area.tw);nwr["public_transport"="station"]["train"="yes"](area.tw););out tags center;`);
console.log('stations', st.length);
const S = ['name', 'name:zh', 'name:en', 'railway', 'station', 'network', 'operator', 'subway', 'light_rail', 'train', 'highspeed', 'usage', 'wikidata'];
writeFileSync('probe/stations.tsv', [['type', 'id', 'lat', 'lon', ...S].join('\t'), ...st.map((e) => { const la = e.lat ?? e.center?.lat, lo = e.lon ?? e.center?.lon; return la == null ? null : [e.type[0], e.id, la.toFixed(5), lo.toFixed(5), ...S.map((k) => clean(e.tags?.[k]))].join('\t'); }).filter(Boolean)].join('\n') + '\n');
