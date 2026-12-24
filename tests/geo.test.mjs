// src/assets/geo.js 的單元測試：格子、距離、方位、台灣範圍、分組、切格。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TW_BOX, bearingText, cellKey, cellsAround, cellsForBox, decodeCell, distanceM, fmtDistance, groupNearby, inTaiwan, sliceCells, toE5,
} from '../src/assets/geo.js';

const STATION = { lat: 25.0478, lng: 121.517 }; // 台北車站

test('toE5 與 cellKey：台北 101 在 0.1° 是 1215_250、在 0.5° 是 243_50', () => {
  assert.equal(toE5(25.034), 2503400);
  assert.equal(toE5(121.5645), 12156450);
  assert.equal(cellKey(2503400, 12156450, 10000), '1215_250');
  assert.equal(cellKey(2503400, 12156450, 50000), '243_50');
});

test('cellKey：格線上的值歸到右上那一格', () => {
  assert.equal(cellKey(2500000, 12150000, 10000), '1215_250');
  assert.equal(cellKey(2499999, 12149999, 10000), '1214_249');
  assert.equal(cellKey(2500000, 12149999, 10000), '1214_250');
});

test('sliceCells → decodeCell 來回後座標與原值相同', () => {
  const places = [
    ['seven-eleven', 'n1', 2504880, 12151700, '北一門市'],
    ['familymart', 'n2', 2504780, 12149900, ''],
    ['seven-eleven', 'w3', 2262000, 12031000, '左營門市'],
    ['costco', 'w4', 2500000, 12150000, '格線店'],
    ['seven-eleven', 'n5', 2443317, 11832048, '金民門市'],
  ];
  for (const cellE5 of [10000, 50000]) {
    const s = sliceCells(places, cellE5);
    assert.deepEqual(s.channels, ['costco', 'familymart', 'seven-eleven']);
    assert.equal(s.total, places.length);
    assert.equal(Object.values(s.counts).reduce((a, b) => a + b, 0), places.length);
    const back = [];
    for (const [key, rows] of s.cells) {
      for (const r of rows) { assert.ok(r[0] >= 0 && r[0] < cellE5 && r[1] >= 0 && r[1] < cellE5, '格內位移要在 0 到 cellE5 − 1'); }
      back.push(...decodeCell(key, { v: 1, p: rows }, cellE5, s.channels.map((id) => ({ id, abbr: 'x' }))));
    }
    const want = places.map((p) => `${p[0]}|${p[2]}|${p[3]}|${p[4]}`).sort();
    const got = back.map((p) => `${p.ch}|${toE5(p.lat)}|${toE5(p.lng)}|${p.branch}`).sort();
    assert.deepEqual(got, want);
  }
  // 通路表也可以是字串陣列；格子檔可以直接給 p 陣列
  const s = sliceCells(places, 10000);
  const [key, rows] = [...s.cells][0];
  assert.equal(decodeCell(key, rows, 10000, s.channels).length, rows.length);
  // 通路序號對不到、列的形狀不對：略過而不是丟例外
  assert.deepEqual(decodeCell('1215_250', { v: 1, p: [[1, 2, 99, 'x'], 'bad', [null, 2, 0, 'y']] }, 10000, ['a']), []);
});

test('sliceCells：輸出排序固定，同一份輸入跑兩次、打亂順序再跑結果都相同', () => {
  const places = [];
  for (let i = 0; i < 200; i++) places.push([['b', 'a', 'c'][i % 3], `n${i + 1}`, 2500000 + ((i * 7919) % 30000), 12150000 + ((i * 104729) % 30000), i % 4 ? `店${i}` : '']);
  const dump = (s) => JSON.stringify({ channels: s.channels, cells: [...s.cells], counts: s.counts, total: s.total });
  const a = dump(sliceCells(places, 10000));
  assert.equal(dump(sliceCells(places, 10000)), a);
  assert.equal(dump(sliceCells([...places].reverse(), 10000)), a);
  const s = sliceCells(places, 10000);
  const keys = [...s.cells.keys()];
  assert.deepEqual(keys, [...keys].sort((x, y) => { const [ax, ay] = x.split('_').map(Number); const [bx, by] = y.split('_').map(Number); return ax - bx || ay - by; }));
  for (const rows of s.cells.values()) {
    for (let i = 1; i < rows.length; i++) {
      const [p, q] = [rows[i - 1], rows[i]];
      assert.ok(p[2] < q[2] || (p[2] === q[2] && (p[1] < q[1] || (p[1] === q[1] && (p[0] < q[0] || (p[0] === q[0] && p[3] <= q[3]))))), '依通路序號、dy、dx、門市名升冪');
    }
  }
});

test('cellsAround：格子正中央 1 格、角落 4 格；台北車站 1 公里 1 格、2 公里 2 格', () => {
  assert.deepEqual(cellsAround(25.05, 121.55, 1000, 10000), ['1215_250']);
  assert.deepEqual(cellsAround(25.0, 121.5, 1000, 10000), ['1214_249', '1214_250', '1215_249', '1215_250']);
  assert.deepEqual(cellsAround(STATION.lat, STATION.lng, 1000, 10000), ['1215_250']);
  assert.deepEqual(cellsAround(STATION.lat, STATION.lng, 2000, 10000), ['1214_250', '1215_250']);
  // 單頁版的 0.5° 格子：1 公里 1 格；5 公里往西跨過東經 121.5 度，所以是 2 格
  assert.deepEqual(cellsAround(STATION.lat, STATION.lng, 1000, 50000), ['243_50']);
  assert.deepEqual(cellsAround(STATION.lat, STATION.lng, 5000, 50000), ['242_50', '243_50']);
});

test('cellsForBox：涵蓋方框的所有格子，升冪；範圍異常大時回空陣列', () => {
  assert.deepEqual(cellsForBox(24.95, 121.45, 25.05, 121.55, 10000), ['1214_249', '1214_250', '1215_249', '1215_250']);
  assert.deepEqual(cellsForBox(25.05, 121.55, 24.95, 121.45, 10000), ['1214_249', '1214_250', '1215_249', '1215_250'], '南北、東西寫反也可以');
  assert.deepEqual(cellsForBox(-90, -180, 90, 180, 10000), []);
});

test('distanceM：正北 0.001° 是 110.574 公尺', () => {
  assert.ok(Math.abs(distanceM(STATION.lat, STATION.lng, STATION.lat + 0.001, STATION.lng) - 110.574) < 0.01);
  assert.equal(distanceM(25, 121, 25, 121), 0);
  // 東西向依緯度縮短：赤道上 0.001° 是 111.32 公尺，台北約 100.9 公尺
  assert.ok(Math.abs(distanceM(0, 121, 0, 121.001) - 111.32) < 0.01);
  assert.ok(Math.abs(distanceM(25.0478, 121.517, 25.0478, 121.518) - 100.85) < 0.1);
});

test('fmtDistance：分界 9、10、994、995、1049、1050', () => {
  assert.equal(fmtDistance(9), '不到 10 公尺');
  assert.equal(fmtDistance(9.99), '不到 10 公尺');
  assert.equal(fmtDistance(10), '10 公尺');
  assert.equal(fmtDistance(110.574), '110 公尺');
  assert.equal(fmtDistance(350), '350 公尺');
  assert.equal(fmtDistance(994), '990 公尺');
  assert.equal(fmtDistance(995), '1.0 公里');
  assert.equal(fmtDistance(1049), '1.0 公里');
  assert.equal(fmtDistance(1050), '1.1 公里');
  assert.equal(fmtDistance(1234), '1.2 公里');
  assert.equal(fmtDistance(0), '不到 10 公尺');
  assert.equal(fmtDistance(NaN), '不到 10 公尺');
});

test('bearingText：八個方位，以及 22.4° 與 22.6° 的分界', () => {
  const at = (deg, m = 500) => {
    const r = (deg * Math.PI) / 180;
    return [STATION.lat + (m * Math.cos(r)) / 110574, STATION.lng + (m * Math.sin(r)) / (111320 * Math.cos((STATION.lat * Math.PI) / 180))];
  };
  const dir = (deg) => bearingText(STATION.lat, STATION.lng, ...at(deg));
  assert.deepEqual([0, 45, 90, 135, 180, 225, 270, 315].map(dir), ['北方', '東北方', '東方', '東南方', '南方', '西南方', '西方', '西北方']);
  assert.equal(dir(22.4), '北方');
  assert.equal(dir(22.6), '東北方');
  assert.equal(dir(337.4), '西北方');
  assert.equal(dir(337.6), '北方');
  assert.equal(bearingText(STATION.lat, STATION.lng, STATION.lat + 0.001, STATION.lng), '北方');
});

test('inTaiwan：本島與離島為真，福建沿海與外國為否', () => {
  const yes = { 台北: [25.0478, 121.517], 高雄: [22.62, 120.31], 澎湖馬公: [23.5655, 119.566], 金門金城: [24.4325, 118.318], 馬祖南竿: [26.16, 119.95], 東引: [26.3675, 120.4885], 蘭嶼: [22.05, 121.55], 綠島: [22.66, 121.475], 小琉球: [22.34, 120.37], 烈嶼: [24.4283, 118.2428], 馬祖北竿: [26.2247, 119.9975], 莒光: [25.96, 119.94], 澎湖花嶼: [23.4, 119.3212], 烏坵: [24.99, 119.45], 富貴角: [25.2921, 121.568], 鵝鑾鼻: [21.9055, 120.8509], 彭佳嶼: [25.63, 122.07] };
  const no = { 廈門: [24.48, 118.09], 福州: [26.07, 119.3], 平潭: [25.5, 119.79], 東京: [35.68, 139.76], 泉州: [24.87, 118.68], 香港: [22.3, 114.17], 石垣島: [24.34, 124.16], 馬尼拉: [14.6, 120.98], 連江縣城對岸: [26.2, 119.54] };
  for (const [name, [lat, lng]] of Object.entries(yes)) assert.equal(inTaiwan(lat, lng), true, name);
  for (const [name, [lat, lng]] of Object.entries(no)) assert.equal(inTaiwan(lat, lng), false, name);
  assert.equal(inTaiwan(NaN, 121), false);
  assert.equal(inTaiwan('25', '121'), false, '不接受字串');
  assert.equal(inTaiwan(TW_BOX.minLat - 0.01, 121), false);
});

test('groupNearby：一個通路只有一組；組內與各組的排序；等於半徑算在內', () => {
  const north = (m) => ({ lat: STATION.lat + m / 110574, lng: STATION.lng });
  const points = [
    { ch: 'familymart', ...north(300), branch: '乙店' },
    { ch: 'seven-eleven', ...north(500), branch: '遠門市' },
    { ch: 'seven-eleven', lat: STATION.lat + 0.001, lng: STATION.lng, branch: '近門市' },
    { ch: 'seven-eleven', ...north(-200), branch: '南門市' },
    { ch: 'costco', ...north(3000), branch: '太遠店' },
    { ch: 'cpc', ...north(300), branch: '' },
  ];
  const g = groupNearby(points, STATION, 1000);
  assert.deepEqual(g.map((x) => x.ch), ['seven-eleven', 'cpc', 'familymart'], '各組依最近距離，同距離依通路 id');
  assert.equal(new Set(g.map((x) => x.ch)).size, g.length);
  const seven = g[0];
  assert.equal(seven.count, 3);
  assert.deepEqual(seven.items.map((i) => i.branch), ['近門市', '南門市', '遠門市']);
  assert.equal(seven.nearest, seven.items[0]);
  assert.equal(fmtDistance(seven.nearest.d), '110 公尺');
  assert.equal(seven.nearest.dir, '北方');
  assert.equal(seven.items[1].dir, '南方');
  assert.ok(!g.some((x) => x.ch === 'costco'), '半徑外的不算');
  // 半徑邊界
  const p = { ch: 'kfc', lat: STATION.lat + 0.004, lng: STATION.lng + 0.003, branch: '' };
  const d = distanceM(STATION.lat, STATION.lng, p.lat, p.lng);
  assert.equal(groupNearby([p], STATION, d).length, 1, '等於半徑算在內');
  assert.equal(groupNearby([p], STATION, d - 0.001).length, 0);
  assert.deepEqual(groupNearby([], STATION, 1000), []);
});
