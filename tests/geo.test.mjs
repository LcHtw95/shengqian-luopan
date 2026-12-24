// src/assets/geo.js 的單元測試：格子、固定九格、泡泡合併、距離、方位、台灣範圍、分組、標記挑選、切格、門市名正面表列。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TW_BOX, aggregateCells, bearingText, cellKey, cellsAround, cellsForBox, decodeCell, densePoint, distanceM, fmtDistance, groupNearby,
  BRANCH_ENDS, hasBannedWord, inTaiwan, norm, pickMarkers, sliceCells, toE5, validBranch,
} from '../src/assets/geo.js';
import * as geo from '../src/assets/geo.js';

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

test('匯出：規格 4.1 列的每一個都在', () => {
  const want = ['TW_BOX', 'inTaiwan', 'toE5', 'cellKey', 'cellsAround', 'cellsForBox', 'aggregateCells', 'decodeCell', 'distanceM', 'bearingText', 'fmtDistance', 'groupNearby', 'pickMarkers', 'densePoint', 'sliceCells', 'validBranch'];
  for (const name of want) assert.ok(name in geo, name);
  for (const name of want.filter((n) => n !== 'TW_BOX')) assert.equal(typeof geo[name], 'function', name);
});

test('sliceCells → decodeCell 來回後座標與原值相同；來源是 x 開頭的列帶 manual', () => {
  const places = [
    ['seven-eleven', 'n1', 2504880, 12151700, '北一門市'],
    ['familymart', 'n2', 2504780, 12149900, ''],
    ['seven-eleven', 'w3', 2262000, 12031000, '左營門市'],
    ['costco', 'w4', 2500000, 12150000, '格線店'],
    ['seven-eleven', 'n5', 2443317, 11832048, '金民門市'],
    ['taipei101', 'x1', 2503400, 12156450, '購物中心'],
  ];
  for (const cellE5 of [10000, 50000]) {
    const s = sliceCells(places, cellE5);
    assert.deepEqual(s.channels, ['costco', 'familymart', 'seven-eleven', 'taipei101']);
    assert.equal(s.total, places.length);
    assert.equal(Object.values(s.counts).reduce((a, b) => a + b, 0), places.length);
    const back = [];
    for (const [key, rows] of s.cells) {
      for (const r of rows) { assert.ok(r[0] >= 0 && r[0] < cellE5 && r[1] >= 0 && r[1] < cellE5, '格內位移要在 0 到 cellE5 − 1'); }
      back.push(...decodeCell(key, { v: 1, p: rows }, cellE5, s.channels.map((id) => ({ id, abbr: 'x' }))));
    }
    const want = places.map((p) => `${p[0]}|${p[2]}|${p[3]}|${p[4]}|${p[1][0] === 'x'}`).sort();
    const got = back.map((p) => `${p.ch}|${toE5(p.lat)}|${toE5(p.lng)}|${p.branch}|${p.manual}`).sort();
    assert.deepEqual(got, want);
    // 第五欄只在人工新增的點出現，值是 1
    const rows = [...s.cells.values()].flat();
    assert.deepEqual(rows.filter((r) => r.length === 5).map((r) => [r[3], r[4]]), [['購物中心', 1]]);
    assert.ok(rows.filter((r) => r.length !== 5).every((r) => r.length === 4));
    assert.deepEqual(back.filter((p) => p.manual).map((p) => p.ch), ['taipei101']);
  }
  // 台北 101 那一格（0.1°）的內容和規格 3.8 的例子相同
  assert.deepEqual(sliceCells(places, 10000).cells.get('1215_250').find((r) => r[4] === 1), [6450, 3400, 3, '購物中心', 1]);
  // 通路表也可以是字串陣列；格子檔可以直接給 p 陣列
  const s = sliceCells(places, 10000);
  const [key, rows] = [...s.cells][0];
  assert.equal(decodeCell(key, rows, 10000, s.channels).length, rows.length);
  // 通路序號對不到、列的形狀不對：略過而不是丟例外
  assert.deepEqual(decodeCell('1215_250', { v: 1, p: [[1, 2, 99, 'x'], 'bad', [null, 2, 0, 'y']] }, 10000, ['a']), []);
  assert.deepEqual(decodeCell('1215_250', { v: 1, p: [[1, 2, 0, 'x']] }, 10000, undefined), []);
  // 第五欄不是 1 就不算人工標註
  assert.deepEqual(decodeCell('1215_250', [[1, 2, 0, '甲店', 0], [1, 2, 0, '乙店', '1'], [1, 2, 0, '丙店', 1]], 10000, ['a']).map((p) => p.manual), [false, false, true]);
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

test('cellsAround：一律回 9 個；同一格裡的格心、四個格角、格線上的點，回傳的集合完全相同；沒有半徑參數', () => {
  const nine = ['1214_249', '1214_250', '1214_251', '1215_249', '1215_250', '1215_251', '1216_249', '1216_250', '1216_251'];
  assert.deepEqual(cellsAround(25.05, 121.55, 10000), nine, '格心；升冪（先 x 後 y）');
  // 格子 1215_250 是緯度 25.0 到 25.1、經度 121.5 到 121.6（格線上的值歸到右上那一格，所以西邊與南邊的格線屬於這一格）
  const same = {
    西南角: [25.0, 121.5], 西北角內側: [25.09999, 121.5], 東南角內側: [25.0, 121.59999], 東北角內側: [25.09999, 121.59999],
    西邊格線上: [25.05, 121.5], 南邊格線上: [25.0, 121.55], 台北車站: [STATION.lat, STATION.lng], 台北101: [25.034, 121.5645],
  };
  for (const [name, [lat, lng]] of Object.entries(same)) assert.deepEqual(cellsAround(lat, lng, 10000), nine, name);
  // 過了格線就是另一格的九格
  assert.deepEqual(cellsAround(25.1, 121.6, 10000)[4], '1216_251');
  assert.deepEqual(cellsAround(24.99999, 121.49999, 10000)[4], '1214_249');
  // 台北車站往西 1.8 公里那一格（1214_250）一定在九格裡：換半徑不必再下載
  assert.ok(nine.includes(cellKey(toE5(STATION.lat), toE5(121.499), 10000)));
  // 單頁版的 0.5° 格子也是 9 個
  assert.deepEqual(cellsAround(STATION.lat, STATION.lng, 50000), ['242_49', '242_50', '242_51', '243_49', '243_50', '243_51', '244_49', '244_50', '244_51']);
  for (const [lat, lng] of [[21.9055, 120.8509], [26.3675, 120.4885], [24.4325, 118.318], [23.5655, 119.566]]) {
    for (const cellE5 of [10000, 50000]) {
      const cells = cellsAround(lat, lng, cellE5);
      assert.equal(cells.length, 9);
      assert.equal(new Set(cells).size, 9);
      assert.equal(cells[4], cellKey(toE5(lat), toE5(lng), cellE5), '正中間是所在格');
    }
  }
  // 沒有半徑參數：簽章只有三個參數；照第一版的方式多給一個參數會丟例外，不會悄悄算錯
  assert.equal(cellsAround.length, 3);
  assert.throws(() => cellsAround(STATION.lat, STATION.lng, 1000, 10000), TypeError);
  assert.deepEqual(cellsAround(NaN, 121, 10000), []);
  assert.deepEqual(cellsAround(25, 121, 0), []);
});

test('aggregateCells：目標 50000 時把 25 個 0.1° 格併成一個；目標等於格子邊長時原樣；輸出順序固定', () => {
  const counts = {};
  let sum = 0;
  for (let x = 1215; x < 1220; x++) for (let y = 250; y < 255; y++) { counts[`${x}_${y}`] = x - 1214 + (y - 250); sum += counts[`${x}_${y}`]; }
  counts['1214_250'] = 7; // 隔壁的大格
  counts['1183_244'] = 3; // 金門
  const big = aggregateCells(counts, 10000, 50000);
  assert.deepEqual(big.map((b) => [b.key, b.n, b.cells.length]), [['236_48', 3, 1], ['242_50', 7, 1], ['243_50', sum, 25]]);
  const taipei = big[2];
  assert.deepEqual([taipei.south, taipei.west, taipei.north, taipei.east], [25, 121.5, 25.5, 122]);
  assert.deepEqual([taipei.lat, taipei.lng], [25.25, 121.75], '幾何中心');
  assert.deepEqual(taipei.cells.slice(0, 3), ['1215_250', '1215_251', '1215_252']);
  assert.equal(taipei.key, cellKey(2500000, 12150000, 50000), '大格的編號就是用大格邊長算的格子編號');
  // 目標等於格子邊長：原樣
  const same = aggregateCells(counts, 10000, 10000);
  assert.equal(same.length, Object.keys(counts).length);
  assert.ok(same.every((b) => b.cells.length === 1 && b.cells[0] === b.key && b.n === counts[b.key]));
  assert.deepEqual(same.find((b) => b.key === '1215_250'), { key: '1215_250', n: 1, lat: 25.05, lng: 121.55, south: 25, west: 121.5, north: 25.1, east: 121.6, cells: ['1215_250'] });
  // 中間的目標：20000 是 2×2
  const mid = aggregateCells(counts, 10000, 20000);
  assert.equal(mid.reduce((s, b) => s + b.n, 0), sum + 10);
  assert.ok(mid.every((b) => b.cells.length <= 4));
  // 單頁版（格子邊長 50000）三種目標都不再細分
  const spa = { '243_50': 120, '242_50': 8, '240_45': 30 };
  for (const target of [10000, 20000, 50000]) {
    assert.deepEqual(aggregateCells(spa, 50000, target).map((b) => [b.key, b.n, b.cells]), [['240_45', 30, ['240_45']], ['242_50', 8, ['242_50']], ['243_50', 120, ['243_50']]]);
  }
  // 目標比格子大時照樣合併：1° 的大格把 242_50 與 243_50 併在一起
  assert.deepEqual(aggregateCells(spa, 50000, 100000).map((b) => [b.key, b.n, b.cells]), [['120_22', 30, ['240_45']], ['121_25', 128, ['242_50', '243_50']]]);
  // 輸出順序固定：和輸入的鍵順序無關
  const reversed = Object.fromEntries(Object.entries(counts).reverse());
  assert.deepEqual(aggregateCells(reversed, 10000, 50000), big);
  assert.deepEqual(aggregateCells(reversed, 10000, 10000), same);
  // 不合規則的項目略過，不丟例外
  assert.deepEqual(aggregateCells({ bad: 3, '1_2': 0, '3_4': -1, '5_6': 'x', '1215_250': 2 }, 10000, 10000).map((b) => b.key), ['1215_250']);
  assert.deepEqual(aggregateCells(null, 10000, 50000), []);
  assert.deepEqual(aggregateCells({}, 10000, 50000), []);
});

test('densePoint：回傳的一定是輸入裡的某一點；空陣列回 null', () => {
  assert.equal(densePoint([]), null);
  assert.equal(densePoint(undefined), null);
  assert.deepEqual(densePoint([{ lat: 25.04, lng: 121.51, ch: 'a' }]), { lat: 25.04, lng: 121.51 });
  // 一群在台北車站附近、一個離群的在基隆：選到的是群裡的點，不是兩地中間的空地
  const cluster = [[25.0478, 121.517], [25.0488, 121.517], [25.0468, 121.518], [25.0475, 121.5155], [25.0481, 121.5169]].map(([lat, lng]) => ({ lat, lng }));
  const pts = [...cluster, { lat: 25.13, lng: 121.74 }];
  const d = densePoint(pts);
  assert.ok(pts.some((p) => p.lat === d.lat && p.lng === d.lng));
  assert.ok(distanceM(d.lat, d.lng, STATION.lat, STATION.lng) < 200);
  assert.deepEqual(densePoint([...pts].reverse()), d, '和輸入順序無關');
  // 兩個點：中位數在中間，仍然回其中一點
  const two = [{ lat: 25.0, lng: 121.5 }, { lat: 25.05, lng: 121.55 }];
  assert.ok(two.some((p) => p.lat === densePoint(two).lat && p.lng === densePoint(two).lng));
  // 用在 groupNearby 的基準點時，範圍內至少有一間
  assert.ok(groupNearby(pts.map((p) => ({ ...p, ch: 'a', branch: '' })), d, 500).length >= 1);
  assert.deepEqual(densePoint([{ lat: NaN, lng: 1 }, null]), null, '不合規則的點略過');
});

test('pickMarkers：每個通路至少一間；總數不超過上限；其餘依距離補滿', () => {
  const north = (m) => ({ lat: STATION.lat + m / 110574, lng: STATION.lng });
  const points = [];
  for (let i = 0; i < 50; i++) points.push({ ch: 'seven-eleven', ...north(20 + i * 10), branch: `甲${i}門市` }); // 20 到 510 公尺
  for (let i = 0; i < 30; i++) points.push({ ch: 'familymart', ...north(-(30 + i * 10)), branch: `乙${i}店` }); // 30 到 320 公尺
  points.push({ ch: 'costco', ...north(4500), branch: '遠方店' });
  points.push({ ch: 'cpc', ...north(-4800), branch: '', manual: true });
  const groups = groupNearby(points, STATION, 5000);
  const picked = pickMarkers(groups);
  assert.equal(picked.length, 60, '預設上限 60');
  assert.deepEqual([...new Set(picked.map((m) => m.ch))].sort(), ['costco', 'cpc', 'familymart', 'seven-eleven'], '遠處只有一間的通路也有名額');
  for (let i = 1; i < picked.length; i++) assert.ok(picked[i - 1].d <= picked[i].d, '依距離升冪');
  // 補滿的 56 個是其餘門市裡最近的
  const rest = groups.flatMap((g) => g.items.slice(1)).map((it) => it.d).sort((a, b) => a - b);
  const pickedRest = picked.filter((m) => m.i > 0).map((m) => m.d).sort((a, b) => a - b);
  assert.deepEqual(pickedRest, rest.slice(0, 56));
  // 每個標記帶通路、在該通路 items 裡的位置，以及 groupNearby 的欄位
  const far = picked.find((m) => m.ch === 'cpc');
  assert.deepEqual(Object.keys(far).sort(), ['branch', 'ch', 'd', 'dir', 'i', 'lat', 'lng', 'manual']);
  assert.deepEqual([far.i, far.manual, far.dir, far.branch], [0, true, '南方', '']);
  for (const m of picked) assert.equal(groups.find((g) => g.ch === m.ch).items[m.i].d, m.d);
  // 指定上限；通路數超過上限時取最近的幾個通路各一間
  assert.equal(pickMarkers(groups, 10).length, 10);
  assert.equal(new Set(pickMarkers(groups, 10).map((m) => m.ch)).size, 4);
  assert.deepEqual(pickMarkers(groups, 2).map((m) => [m.ch, m.i]), [['seven-eleven', 0], ['familymart', 0]]);
  assert.deepEqual(pickMarkers(groups, 0), []);
  assert.equal(pickMarkers(groups, 1000).length, points.length, '不到上限就全部');
  assert.deepEqual(pickMarkers([]), []);
  assert.deepEqual(pickMarkers(undefined), []);
  assert.deepEqual(pickMarkers(groups), pickMarkers([...groups].reverse()), '和各組的順序無關');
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
  // 金門北邊的對岸（廈門翔安的大嶝、小嶝、角嶼一帶）與福建平潭外海：修正前落在範圍內
  for (const [lat, lng] of [[24.544, 118.355], [24.549, 118.413], [24.56, 118.38], [24.54, 118.30], [25.33, 119.70], [25.35, 119.73], [25.30, 119.65]]) assert.equal(inTaiwan(lat, lng), false, `${lat},${lng}`);
  // 金門本島最北的馬山、古寧頭、烈嶼、大膽，以及本島西北角（富貴角、淡水、桃園外海的離岸）不受影響
  for (const [lat, lng] of [[24.527, 118.41], [24.526, 118.415], [24.48, 118.31], [24.43, 118.24], [24.39, 118.22], [24.4325, 118.318], [25.29, 121.53], [25.18, 121.41], [25.12, 121.24], [23.57, 119.58], [23.2, 119.43], [26.22, 119.99], [26.37, 120.49], [24.99, 122.0]]) {
    assert.equal(inTaiwan(lat, lng), true, `${lat},${lng}`);
  }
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
  assert.deepEqual(Object.keys(g[0].nearest).sort(), ['branch', 'd', 'dir', 'lat', 'lng', 'manual']);
  assert.ok(g.every((x) => x.items.every((i) => i.manual === false)));
  assert.equal(groupNearby([{ ch: 'taipei101', lat: STATION.lat, lng: STATION.lng, branch: '購物中心', manual: true }], STATION, 100)[0].nearest.manual, true);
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

test('norm：全形、大小寫、臺與台、空白與連字號', () => {
  assert.equal(norm('7-ELEVEN'), '7eleven');
  assert.equal(norm('7－11'), '711');
  assert.equal(norm('臺灣中油'), '台灣中油');
  assert.equal(norm('Hi-Life'), 'hilife');
  assert.equal(norm(null), '');
});

test('validBranch：門市名正面表列', () => {
  const yes = ['松高店', '市府門市', '信義新天地A8館', '左營站', '購物中心', '統一時代百貨', '京站時尚廣場', '南港車站大樓', '第二航廈', '清水服務區', '夢時代商場',
    '內湖店 (二樓)', '松高店（含自助）', '林口A9門市', '台北101店', '松江-南京店', '  松高店  '];
  const no = {
    '松高': '沒有結尾字', '刷卡回饋5成加賴abc123': '招攬', '加我line領優惠店': '招攬', '0912345678店': '連續 4 個以上的數字', '<script>alert(1)</script>店': '角括號',
    'http店': '網址', 'www店': '網址', 'Welcome店': '含 com', '賴厝店': '寧可錯殺', '九折店': '優惠用語', '免費店': '優惠用語', '現金店': '', '貸款中心': '', '借錢中心': '',
    '代辦中心': '', '額度中心': '', '私訊店': '', '客服中心': '', 'LINE店': '大小寫都擋', 'Ｌｉｎｅ店': '全形字母不在字元白名單', '松高店@': '', '5%店': '', '松高店$': '',
    '這個門市名超過二十四個字所以應該要被清空才對喔真的很長很長店': '超過 24 字', '': '空字串', '   ': '只有空白', '松高店\n二店': '換行', '松高店/二店': '斜線', '松高店&二店': '',
    '松高店"': '引號', "松高店'": '', '松高（店）': '結尾字在括號裡', '松高店)': '結尾是沒有成對的括號', '（含自助）': '只有括號段', '2024店1234': '',
  };
  for (const s of yes) assert.equal(validBranch(s), true, s);
  for (const [s, why] of Object.entries(no)) assert.equal(validBranch(s), false, `${JSON.stringify(s)} ${why}`);
  for (const v of [null, undefined, 123, ['松高店'], { toString: () => '松高店' }]) assert.equal(validBranch(v), false, '不是字串');
  // 長度以字計：24 個字可以，25 個不行
  assert.equal(validBranch(`${'松'.repeat(23)}店`), true);
  assert.equal(validBranch(`${'松'.repeat(24)}店`), false);
  // 3 個連續數字可以，4 個不行
  assert.equal(validBranch('松高123店'), true);
  assert.equal(validBranch('松高1234店'), false);
  // 禁用字樣的檢查先正規化：中間插空白或連字號也擋
  assert.equal(validBranch('l i n e 店'), false);
  assert.equal(validBranch('回-饋店'), false);
  assert.equal(hasBannedWord('加我 LINE'), true);
  assert.equal(hasBannedWord('５％'), true);
  assert.equal(hasBannedWord('松高門市'), false);
});

test('validBranch：結構規則（數字總量、中文數字、英文字、相容字元）擋下繞過禁用字樣的寫法', () => {
  // 獨立驗證找到的繞過寫法：每一個在修正前都會通過
  const no = {
    '幹你娘店': '粗話', '操你媽門市': '粗話', '09 12 34 56 78店': '數字用空白隔開', '09-12-34-56-78店': '數字用連字號隔開', '0 9 1 2 3 4 5 6店': '',
    '加微信abc888店': '通訊軟體', 'Telegram abc888店': '通訊軟體', 'L1NE abc888店': '替換字母', '零九一二三四五六七八店': '中文數字的電話', '〇九一二三四五六店': '',
    '松高店 (TG abc123)': '括號裡的帳號', '松高店（IG abc）': '', '卐卐卐店': '符號', '徵才時薪兩百門市': '徵才', '投資保證獲利中心': '投資', '套現中心': '', '買一送一店': '優惠用語',
    '某某某下台門市': '政治口號', 'WeChat店': '', 'whatsapp店': '', '小紅書店': '', '抖音店': '', '我愛你店': '人稱', '請勿停車店': '告示', '已歇業店': '假的營業狀態', '沒開店': '',
    '松高abc店': '三個字母以上、不在允許清單的英文字', 'ab cd店': '零散的英文字母合計超過兩個', 'xyz123店': '', '壹貳參肆伍陸店': '大寫的中文數字', '12a34店': '數字合計超過三個',
    '松高㈱店': '相容字元（NFKC 會變形）', '松高①店': '', 'ｓｏｇｏ店': '全形字母', '松高ﬁ店': '連字',
  };
  for (const [s, why] of Object.entries(no)) assert.equal(validBranch(s), false, `${JSON.stringify(s)} ${why}`);
  // 2026-12-24 實測資料裡出現過的寫法都要過（8,592 個通過舊規則的門市名，新規則沒有擋掉任何一個）
  const yes = ['明德195站', '中山536站', '101門市', '東來站（加盟）', '興隆加油站（加盟）', '林口A9門市', '信義A13店', '台北101店', '新竹SOGO店', '忠孝SOGO館', 'Formosa站', 'SOHO門市', 'mini店',
    'Store門市', 'Mitsui店', '三井Outlet店', 'LaLaport店', 'F門市', 'B1店', 'X門市', '一二三門市', '三重二店', '第二航廈', '九如一門市', '五福四店', '台北承德餐廳', '台北松江二餐廳', '廣福藥局',
    '大同站', '松江-南京店', '內湖店 (二樓)'];
  for (const s of yes) assert.equal(validBranch(s), true, s);
  // 邊界：數字最多 3 個（不論連不連續）；中文數字連續最多 3 個；數字加中文數字合計最多 5 個；零散的英文字母最多 2 個
  assert.equal(validBranch('1松2高3店'), true);
  assert.equal(validBranch('1松2高3路4店'), false);
  assert.equal(validBranch('一二三門市'), true);
  assert.equal(validBranch('一二三四門市'), false);
  assert.equal(validBranch('一二松三四高五店'), true);
  assert.equal(validBranch('一二松三四高五六店'), false);
  assert.equal(validBranch('12三四五店'), true);
  assert.equal(validBranch('123四五六店'), false);
  assert.equal(validBranch('A松B店'), true);
  assert.equal(validBranch('A松B高C店'), false);
  // 結尾字清單：有「餐廳」「藥局」，而且匯出給管線檢查對照表的 branchSuffix 用
  assert.ok(BRANCH_ENDS.includes('餐廳') && BRANCH_ENDS.includes('藥局') && BRANCH_ENDS.includes('店'));
  for (const e of BRANCH_ENDS) assert.equal(validBranch(`松高${e}`), true, e);
  assert.ok(BRANCH_ENDS.every((e) => typeof e === 'string' && e.length >= 1 && e.length <= 3));
  // 禁用字樣清單不可能列完：這條只是其中一層，另外還有一週的隔離期、每週報告的清單、以及結構規則
  assert.equal(hasBannedWord('加我微信'), true);
  assert.equal(hasBannedWord('Tele gram'), true);
  assert.equal(validBranch('北港笨港店'), true, '笨港是地名，不列入禁用字樣');
});
