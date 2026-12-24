#!/usr/bin/env node
// 把示範店點（tests/fixtures/geo/）複製到 tests/.tmp/geo-osm/，並把檔頭改成「真實資料」的寫法
// （fixture 改成 false、授權與出處改成 OpenStreetMap 的值）。
// 只給「真實資料的出處寫法」那幾項測試與驗收用：內容仍然是虛構的店點，不可以拿去建置正式站。
// 用法：node tests/make-geo-osm.mjs　→ 印出產生的資料夾路徑。也可以 import { makeGeoOsm } 直接呼叫。
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serialize } from '../scripts/geo-match.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** 產生 tests/.tmp/geo-osm（或指定的資料夾），回傳它的絕對路徑。 */
export function makeGeoOsm(out = join(here, '.tmp/geo-osm')) {
  const src = join(here, 'fixtures/geo');
  const dir = resolve(out);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of ['areas.json', 'brands.json', 'meta.json']) cpSync(join(src, f), join(dir, f));
  const doc = JSON.parse(readFileSync(join(src, 'places.json'), 'utf8'));
  // serialize() 依 fixture 決定檔頭的授權與出處，和管線寫出真實快照時用的是同一段程式
  writeFileSync(join(dir, 'places.json'), serialize({ ...doc, fixture: false, osmBase: `${doc.generatedAt}T00:00:00Z` }));
  return dir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(makeGeoOsm(process.argv[2]));
