// 讀取並驗證 repo 根目錄的 map.config.json、game.config.json，以及建置用的聯絡管道等環境變數。
// build.mjs、scripts/check-dist.mjs、scripts/validate-site-data.mjs 共用同一份規則。
// 這兩個設定檔放在根目錄而不是 data/：data/ 的合併請求會自動合併，而圖磚網址決定 CSP 放寬到哪個網域。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const HTTPS = /^https:\/\/[^\s"'<>`]+$/;
const TEXT = /^[^\u0000-\u001f\u007f<>]*$/;
const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/** map.config.json 的錯誤訊息（空陣列表示合格）。規則見規格 3.6。 */
export function validateMapConfig(doc) {
  const e = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['map.config.json: 必須是物件'];
  if (doc.v !== 1) e.push('map.config.json: v 必須是 1');
  const t = doc.tiles;
  if (t !== null) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) e.push('map.config.json: tiles 必須是物件或 null');
    else {
      const u = t.url;
      if (typeof u !== 'string' || !HTTPS.test(u)) e.push('map.config.json: tiles.url 必須是 https 網址');
      else {
        for (const k of ['{z}', '{x}', '{y}']) if (!u.includes(k)) e.push(`map.config.json: tiles.url 必須含 ${k}`);
        if (u.includes('*') || u.includes('{s}')) e.push('map.config.json: tiles.url 不可以含 * 或 {s}（CSP 只放寬單一網域）');
        try { if (/[{}*]/.test(new URL(u).host)) e.push('map.config.json: tiles.url 的網域不可以含變數'); } catch { e.push('map.config.json: tiles.url 不是合法網址'); }
      }
      for (const k of ['attributionUrl', 'privacyUrl']) if (typeof t[k] !== 'string' || !HTTPS.test(t[k])) e.push(`map.config.json: tiles.${k} 必須是 https 網址`);
      for (const k of ['attribution', 'provider']) if (typeof t[k] !== 'string' || !t[k].trim() || t[k].length > 60 || !TEXT.test(t[k])) e.push(`map.config.json: tiles.${k} 必須是 1 到 60 個字的純文字`);
      // name：畫面上稱呼這個圖磚來源的短名稱（「街道底圖來自 {name}」「{name} 的伺服器會收到你的 IP 位址」）。
      // 必填：換供應者時，告訴使用者「資料交給誰」的那幾句話要跟著換，不能留著上一家的名字
      if (typeof t.name !== 'string' || !t.name.trim() || t.name !== t.name.trim() || [...t.name].length > 20 || !TEXT.test(t.name) || /[&"'`]/.test(t.name)) e.push('map.config.json: tiles.name 必須是 1 到 20 個字的純文字（畫面上稱呼圖磚來源的短名稱，例如 OpenStreetMap）');
      if (t.crossOrigin !== 'anonymous' && t.crossOrigin !== null) e.push('map.config.json: tiles.crossOrigin 必須是 "anonymous" 或 null');
      if (!isInt(t.maxZoom, 1, 22)) e.push('map.config.json: tiles.maxZoom 必須是 1 到 22 的整數');
    }
  }
  if (!isInt(doc.minZoom, 0, 22) || !isInt(doc.maxZoom, 0, 22) || doc.minZoom > doc.maxZoom) e.push('map.config.json: minZoom、maxZoom 必須是 0 到 22 的整數，而且 minZoom 不大於 maxZoom');
  if (!isInt(doc.zoom, 0, 22) || (isInt(doc.minZoom, 0, 22) && isInt(doc.maxZoom, 0, 22) && (doc.zoom < doc.minZoom || doc.zoom > doc.maxZoom))) e.push('map.config.json: zoom 必須在 minZoom 與 maxZoom 之間');
  const b = doc.bounds;
  const okPt = (p) => Array.isArray(p) && p.length === 2 && isNum(p[0], -90, 90) && isNum(p[1], -180, 180);
  if (!Array.isArray(b) || b.length !== 2 || !okPt(b[0]) || !okPt(b[1]) || !(b[0][0] < b[1][0]) || !(b[0][1] < b[1][1])) e.push('map.config.json: bounds 必須是 [[南, 西], [北, 東]]');
  if (!okPt(doc.center)) e.push('map.config.json: center 必須是 [緯度, 經度]');
  return e;
}

/** game.config.json 的錯誤訊息。default 只能是 ask（先問再記）或 off（不問、不記）；沒有「不問就記」這個選項。 */
export function validateGameConfig(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['game.config.json: 必須是物件'];
  const e = [];
  if (doc.v !== 1) e.push('game.config.json: v 必須是 1');
  if (doc.default !== 'ask' && doc.default !== 'off') e.push('game.config.json: default 必須是 "ask" 或 "off"');
  return e;
}

const readJson = (file, label) => {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { throw new Error(`讀不到 ${label}（${file}）`); }
  try { return JSON.parse(text); } catch (err) { throw new Error(`${label} 不是合法的 JSON：${err.message}`); }
};

/** 圖磚網域（CSP 的 img-src 要放寬的那一個）；沒有設定圖磚時是空字串。 */
export const tileOrigin = (mapConfig) => (mapConfig && mapConfig.tiles ? new URL(mapConfig.tiles.url).origin : '');

/**
 * 讀兩個設定檔並驗證；不合格就丟出錯誤（呼叫端中止）。
 * 測試可用環境變數 MAP_CONFIG、GAME_CONFIG 指到別的檔（相對於專案根目錄或絕對路徑）。
 * 回傳 { map, game, tileOrigin }。
 */
export function loadSiteConfig(root, env = process.env) {
  const map = readJson(resolve(root, env.MAP_CONFIG || 'map.config.json'), 'map.config.json');
  const game = readJson(resolve(root, env.GAME_CONFIG || 'game.config.json'), 'game.config.json');
  const errors = [...validateMapConfig(map), ...validateGameConfig(game)];
  if (errors.length) throw new Error(`設定檔不合格，已中止：\n${errors.join('\n')}`);
  return { map, game, tileOrigin: tileOrigin(map) };
}

/** 聯絡管道：只接受 https 網址或 mailto: 加信箱。合格回傳原字串，否則回傳空字串。 */
export const safeContact = (u) => (typeof u === 'string' && (HTTPS.test(u) || /^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(u)) ? u : '');

/** 會印在頁面上的短文字（經營者名稱、代管商名稱）：純文字、最多 40 個字。不合格丟出錯誤。 */
export function shortText(value, name) {
  const s = String(value ?? '').trim();
  if ([...s].length > 40 || !TEXT.test(s)) throw new Error(`${name} 必須是 40 個字以內的純文字`);
  return s;
}

/** 沒有設定 HOSTING_NAME 時，依代管平台的環境變數判斷（名稱已含國別）；都沒有就是空字串。 */
export function hostingName(env = process.env) {
  if (env.HOSTING_NAME) return shortText(env.HOSTING_NAME, 'HOSTING_NAME');
  if (env.VERCEL) return 'Vercel（美國公司）';
  if (env.CF_PAGES) return 'Cloudflare Pages（美國公司）';
  if (env.GITHUB_ACTIONS) return 'GitHub Pages（美國公司）';
  return '';
}

/** 遊戲化文案不得出現的催促字眼（check-dist 會檢查 me/ 頁、game.js、game-ui.js）。 */
export const URGENCY_WORDS = ['把握', '最後機會', '倒數', '限時', '明天再來'];
