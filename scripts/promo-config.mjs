// 省錢羅盤｜店家活動的設定檔與狀態檔：讀取、驗證，以及驗證規則與產物檢查共用的詞表與列舉。
// promos.config.json 放在 repo 根目錄而不是 data/：data/ 的合併請求會自動合併，
// 而這個檔決定「可以對哪些網站發請求」與總開關，必須由人審過才生效。
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { URGENCY_WORDS } from './site-config.mjs';

export { URGENCY_WORDS };

/** 誇大用語：活動紀錄給人看的欄位（條件除外）與固定文案都不得出現。 */
export const PROMO_HYPE = ['必買', '必搶', '超殺', '爆殺', '瘋搶', '手刀', '快衝', '錯過', '最划算', '史上', '獨家', '不買可惜'];

/** 相對日期用語：靜態頁面與活動紀錄只寫絕對日期；「今天」這類字只能由瀏覽器端依當下日期補上。 */
export const RELATIVE_DAY_WORDS = ['今天', '今日', '本日', '明天', '明日', '後天', '昨天'];

// 列舉（規格 2.2、3.3、3.8、3.9、3.10）。驗證、合併、每日對照都讀這一份，不各寫各的。
export const PROMO_MECHANICS = ['bogo', 'nth-discount', 'price-off', 'bundle', 'gift', 'add-on', 'member-day'];
export const PROMO_PERIOD_BASES = ['stated', 'year-inferred', 'month-only', 'listed-dates', 'ongoing'];
export const PROMO_HOLD_REASONS = ['date-ambiguous', 'image-unclear', 'source-conflict', 'text-mismatch', 'manual'];
export const PROMO_STORE_SCOPES = ['all', 'excludes', 'listed', 'unstated'];
export const PROMO_METHODS = ['page', 'pdf', 'image'];
export const PROMO_ACKS = ['pay', 'member', 'weekday', 'time'];
export const PROMO_TIERS = ['auto', 'off'];
export const PROMO_OFF_REASONS = ['blocked', 'host-closed', 'terms', 'unreadable'];
export const PROMO_ABSENT = ['gone', 'ignore'];
/** 狀態檔 brands.<id>.status 的值。 */
export const PROMO_BRAND_STATUS = ['ok', 'http-403', 'http-429', 'http-5xx', 'timeout', 'proxy-blocked', 'robots-denied', 'redirect-out', 'structure', 'shrunk', 'quota'];
/** 合併輸出 brands[].state 的值。 */
export const PROMO_BRAND_STATES = ['ok', 'suspect', 'review', 'stale', 'paused', 'off'];

/** limits 每個鍵允許的整數範圍 [最小, 最大]。下限用來擋住會讓請求變密、變多到不合理的設定。 */
export const PROMO_LIMIT_BOUNDS = {
  minutesPerRun: [1, 120], requestsPerRun: [1, 500], requestsPerDay: [1, 1000],
  imagesPerDay: [0, 200], imagesReservedPerBrand: [0, 50], delayMs: [1000, 60000],
  maxRedirects: [0, 5], maxBytes: [1024, 20971520], maxPdfBytes: [1024, 52428800], tileHeight: [400, 4000],
  newItemsPerBrand: [1, 50], newItemsPerRun: [1, 100],
  rereadPerRun: [0, 100], rereadAfterDays: [1, 30], confirmPerRun: [0, 100], heldPerRun: [0, 100],
  holdMaxDays: [1, 60], pruneAfterDays: [1, 90],
  perBrandPublished: [1, 40], totalPublished: [1, 400], maxPeriodDays: [1, 400], maxRecordsPerFile: [1, 200],
};

/** 可以不寫的 limits（沒寫就用這裡的預設值）：每一項最多切幾段圖、每一項最多讀幾個連結、同一筆保留幾天重讀一次。 */
export const PROMO_LIMIT_OPTIONAL = {
  imagesPerItem: { min: 1, max: 40, dflt: 8 },
  linksPerItem: { min: 0, max: 5, dflt: 2 },
  heldRetryDays: { min: 1, max: 14, dflt: 3 },
};
/** 某一個 limits 的值；沒寫的用預設值。 */
export const promoLimit = (cfg, k) => cfg.limits[k] ?? PROMO_LIMIT_OPTIONAL[k]?.dflt;

/** 初始化期間（設定檔的 initialization）最多可以開到多少、最多可以開幾天。 */
export const PROMO_INIT_BOUNDS = { newItemsPerBrand: [1, 30], newItemsPerRun: [1, 60] };
export const PROMO_INIT_MAX_DAYS = 14;
/**
 * 今天每次執行可以處理幾個新項目。平常是 limits 的值；設定檔寫了 initialization 而且還在期限內時用它的。
 * 期限最多寫到今天起 14 天：寫得更遠的一律不生效（避免把暫時的放寬留成常態）。
 */
export function newItemLimits(cfg, today) {
  const i = cfg.initialization;
  const days = i ? Math.round((Date.parse(i.until) - Date.parse(today)) / 86400000) : -1;
  const init = days >= 0 && days <= PROMO_INIT_MAX_DAYS;
  const from = init ? i : cfg.limits;
  return { newItemsPerBrand: from.newItemsPerBrand, newItemsPerRun: from.newItemsPerRun, init };
}

/**
 * 全聯的「憑卡買一送一」「卡友特惠價」：官網只寫憑卡或卡友，沒有說是哪一種卡。
 * 收錄時一律用這三句固定的寫法，不自己猜卡名；驗證（V24）只認這三句，而且只給列在這裡的品牌用。
 */
export const PROMO_CARD_UNSTATED = {
  brands: ['pxmart'],
  payLimit: '需憑卡，官網未說明是哪一種卡',
  memberNote: '官網只寫憑卡或卡友，未說明卡別',
  condition: '有卡才適用；官網只寫憑卡或卡友，沒有說明是哪一種卡，請先向門市確認',
};

/** 官網沒說是哪一種卡的兩種寫法。 */
export const PROMO_CARD_WORDS = /憑\s*卡|卡友/;
const MEMBER_CARD = /(?:會員|福利)卡/g;
const PAY_CARD = /聯名卡|信用卡|金融卡|簽帳|刷卡|悠遊|一卡通|icash|pay|街口|儲值|隨行卡|錢包|敬老|愛心|銀行|(?:中信|中國信託|玉山|國泰|台新|星展|富邦|永豐|元大|聯邦|兆豐|華南|華銀|彰化|彰銀|合庫|土銀|一銀|台企|臺企|凱基|樂天|匯豐|渣打|遠東|遠銀|新光|陽信|安泰|王道|上海|台中商|花旗|美國運通|第一(?![波檔次件杯組天名週周個期階站屆份張盒包瓶季月年]))[^,;，。；、\s]{0,6}卡/i;
const nfkc = (s) => String(s ?? '').normalize('NFKC');
/** 官方原文裡看得出是哪一種卡時，回傳那個寫法；看不出來回 null。有寫卡名就不能說「未說明是哪一種卡」。 */
export function promoNamedCard(text) {
  const t = nfkc(text);
  return (t.match(PAY_CARD) || t.match(new RegExp(MEMBER_CARD.source)) || [null])[0];
}
/**
 * 官方原文寫「憑卡」「卡友」時，是不是一定要填 payLimit。
 * 唯一的例外：原文寫明是會員卡或福利卡、紀錄標了要會員，而且原文沒有同時出現任何付款卡或支付的字樣。
 */
export function promoCardNeedsLimit(text, needsMembership) {
  const t = nfkc(text);
  if (!PROMO_CARD_WORDS.test(t)) return false;
  const rest = t.replace(MEMBER_CARD, ' ');
  return !(needsMembership === true && rest !== t && !PAY_CARD.test(rest));
}

const HTTPS = /^https:\/\/[^\s"'<>`]+$/;
const TEXT = /^[^\u0000-\u001f\u007f<>]*$/;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HEX16 = /^[0-9a-f]{16}$/;
// 用戶端名稱不可以長得像一般瀏覽器（自報身分、被擋就停，不換名稱去試）
const BROWSER_UA = /(Chrome|Chromium|Safari|Firefox|Edg|OPR|AppleWebKit|Gecko|Trident|MSIE)\//i;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isDate = (v) => typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v));
const isText = (v, max) => typeof v === 'string' && TEXT.test(v) && [...v].length <= max;
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

/** 通路 id 的集合。channels 可以是 channels.json 的內容、通路物件的陣列、id 的陣列或 Set；沒給時回傳 null（不檢查）。 */
function channelIds(channels) {
  if (!channels) return null;
  if (channels instanceof Set) return channels;
  const list = Array.isArray(channels) ? channels : channels.channels;
  if (!Array.isArray(list)) return null;
  return new Set(list.map((c) => (typeof c === 'string' ? c : c && c.id)).filter(Boolean));
}

/**
 * promos.config.json 的錯誤訊息（空陣列表示合格）。規則見規格 3.8。
 * channels：data/channels.json 的內容（用來確認品牌是站上的通路）；沒給就不做這項檢查。
 */
export function validatePromoConfig(cfg, channels) {
  const F = 'promos.config.json';
  if (!isObj(cfg)) return [`${F}: 必須是物件`];
  const e = [];
  const err = (m) => e.push(`${F}: ${m}`);
  if (typeof cfg.enabled !== 'boolean') err('enabled 必須是 true 或 false');
  if (cfg.imageSources !== 'on' && cfg.imageSources !== 'off') err('imageSources 必須是 "on" 或 "off"');
  const ua = cfg.userAgent;
  if (typeof ua !== 'string' || !/^[\x20-\x7e]{8,200}$/.test(ua) || ua !== ua.trim()) err('userAgent 必須是 8 到 200 個字的英數與符號（不含換行）');
  else if (BROWSER_UA.test(ua)) err('userAgent 不可以偽裝成一般瀏覽器（不得含 Chrome/、Safari/、Firefox/ 這類字樣）');

  const f = cfg.fresh;
  if (!isObj(f)) err('fresh 必須是物件');
  else {
    for (const k of ['agingDays', 'hideDays', 'contentNoteDays', 'contentHideDays']) if (!isInt(f[k], 1, 365)) err(`fresh.${k} 必須是 1 到 365 的整數`);
    if (isInt(f.agingDays, 1, 365) && isInt(f.hideDays, 1, 365) && f.agingDays >= f.hideDays) err('fresh.agingDays 必須小於 fresh.hideDays');
    if (isInt(f.contentNoteDays, 1, 365) && isInt(f.contentHideDays, 1, 365) && f.contentNoteDays >= f.contentHideDays) err('fresh.contentNoteDays 必須小於 fresh.contentHideDays');
  }

  const l = cfg.limits;
  if (!isObj(l)) err('limits 必須是物件');
  else {
    for (const [k, [min, max]] of Object.entries(PROMO_LIMIT_BOUNDS)) if (!isInt(l[k], min, max)) err(`limits.${k} 必須是 ${min} 到 ${max} 的整數`);
    for (const k of Object.keys(l)) if (!(k in PROMO_LIMIT_BOUNDS) && !(k in PROMO_LIMIT_OPTIONAL)) err(`limits.${k} 不是認得的設定`);
    for (const [k, o] of Object.entries(PROMO_LIMIT_OPTIONAL)) if (k in l && !isInt(l[k], o.min, o.max)) err(`limits.${k} 必須是 ${o.min} 到 ${o.max} 的整數（也可以不寫，預設 ${o.dflt}）`);
    if (isInt(l.requestsPerRun, 1, 500) && isInt(l.requestsPerDay, 1, 1000) && l.requestsPerRun > l.requestsPerDay) err('limits.requestsPerRun 不可以大於 limits.requestsPerDay');
    if (isInt(l.newItemsPerBrand, 1, 50) && isInt(l.newItemsPerRun, 1, 100) && l.newItemsPerBrand > l.newItemsPerRun) err('limits.newItemsPerBrand 不可以大於 limits.newItemsPerRun');
  }

  const init = cfg.initialization;
  if (init !== undefined && init !== null) {
    if (!isObj(init)) err('initialization 必須是物件 { until, newItemsPerBrand, newItemsPerRun } 或 null');
    else {
      if (!isDate(init.until)) err('initialization.until 必須是日期（過了這一天自動恢復平常的上限）');
      for (const [k, [min, max]] of Object.entries(PROMO_INIT_BOUNDS)) if (!isInt(init[k], min, max)) err(`initialization.${k} 必須是 ${min} 到 ${max} 的整數`);
      if (isInt(init.newItemsPerBrand, 1, 30) && isInt(init.newItemsPerRun, 1, 60) && init.newItemsPerBrand > init.newItemsPerRun) err('initialization.newItemsPerBrand 不可以大於 initialization.newItemsPerRun');
      for (const k of Object.keys(init)) if (k !== 'until' && !(k in PROMO_INIT_BOUNDS)) err(`initialization.${k} 不是認得的設定`);
    }
  }

  const known = channelIds(channels);
  if (!Array.isArray(cfg.brands) || !cfg.brands.length) { err('brands 必須是至少一項的陣列'); return e; }
  const seen = new Set();
  cfg.brands.forEach((b, i) => {
    if (!isObj(b)) { err(`brands[${i}] 必須是物件`); return; }
    const id = typeof b.channel === 'string' ? b.channel : '';
    const p = `brands[${i}]${id ? `（${id}）` : ''}`;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) err(`${p}.channel 必須是通路 id`);
    else {
      if (seen.has(id)) err(`${p}.channel 重複`);
      seen.add(id);
      if (known && !known.has(id)) err(`${p}.channel 不在 data/channels.json 裡`);
    }
    if (!PROMO_TIERS.includes(b.tier)) err(`${p}.tier 必須是 ${PROMO_TIERS.join('、')} 之一`);
    const hosts = Array.isArray(b.hosts) ? b.hosts : null;
    let hostsOk = !!hosts;
    if (!hosts) err(`${p}.hosts 必須是陣列`);
    else {
      for (const h of hosts) if (typeof h !== 'string' || !HOST.test(h)) { hostsOk = false; err(`${p}.hosts 只能放完整的主機名稱（小寫，不接受萬用字元、協定、路徑與連接埠）：${JSON.stringify(h)}`); }
      if (new Set(hosts).size !== hosts.length) err(`${p}.hosts 有重複的項目`);
    }
    if (typeof b.promoUrl !== 'string' || !HTTPS.test(b.promoUrl) || !hostOf(b.promoUrl)) err(`${p}.promoUrl 必須是 https 網址`);
    if (b.note !== undefined && !isText(b.note, 300)) err(`${p}.note 必須是 300 個字以內的純文字`);
    if (b.priority !== undefined && !isInt(b.priority, 1, 5)) err(`${p}.priority 必須是 1 到 5 的整數（待辦名額的權重；不寫就是 1）`);
    if (b.detailOnList !== undefined && typeof b.detailOnList !== 'boolean') err(`${p}.detailOnList 必須是 true 或 false`);

    if (b.tier === 'off') {
      if (!PROMO_OFF_REASONS.includes(b.offReason)) err(`${p}.offReason 必須是 ${PROMO_OFF_REASONS.join('、')} 之一（tier 是 off 時必填）`);
      return;
    }
    if (b.tier !== 'auto') return;
    if (b.offReason !== undefined && b.offReason !== null) err(`${p}.offReason 只有 tier 是 off 時才能填`);
    // hosts 本身不合格時已經報過錯，不再連帶報「主機不在 hosts 裡」
    const allowed = new Set(hosts || []);
    const inHosts = (u) => !hostsOk || !hosts.length || allowed.has(hostOf(u));
    if (hosts && !hosts.length) err(`${p}.hosts 至少要有一個主機（tier 是 auto）`);
    if (typeof b.promoUrl === 'string' && HTTPS.test(b.promoUrl) && !inHosts(b.promoUrl)) err(`${p}.promoUrl 的主機不在 hosts 裡`);
    if (!Array.isArray(b.listUrls) || !b.listUrls.length) err(`${p}.listUrls 必須是至少一項的陣列`);
    else for (const u of b.listUrls) {
      if (typeof u !== 'string' || !HTTPS.test(u) || !hostOf(u)) err(`${p}.listUrls 必須都是 https 網址：${JSON.stringify(u)}`);
      else if (!inHosts(u)) err(`${p}.listUrls 的主機不在 hosts 裡：${u}`);
    }
    if (!PROMO_ABSENT.includes(b.absent)) err(`${p}.absent 必須是 ${PROMO_ABSENT.join('、')} 之一`);
    if (!isInt(b.minItems, 1, 500)) err(`${p}.minItems 必須是 1 到 500 的整數`);
    if (!isInt(b.maxRequests, 1, 200)) err(`${p}.maxRequests 必須是 1 到 200 的整數`);
    for (const k of ['robots', 'terms']) {
      const v = b[k];
      if (!isObj(v) || !isDate(v.checkedAt) || typeof v.summary !== 'string' || !v.summary.trim() || !isText(v.summary, 200)) err(`${p}.${k} 必須有 checkedAt（日期）與 summary（200 個字以內的摘要；tier 是 auto 時必填）`);
    }
  });
  return e;
}

const readJson = (file, label) => {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { throw new Error(`讀不到 ${label}（${file}）`); }
  try { return JSON.parse(text); } catch (err) { throw new Error(`${label} 不是合法的 JSON：${err.message}`); }
};

/** 設定檔的位置：環境變數 PROMO_CONFIG（測試用，相對於專案根目錄或絕對路徑），沒有才是根目錄的 promos.config.json。 */
export const promoConfigPath = (root, env = process.env) => resolve(root, env.PROMO_CONFIG || 'promos.config.json');

/**
 * 讀設定檔並驗證。
 * 檔案不存在時回傳 null（呼叫端各自決定：合併當成沒有這個功能，驗證回報「缺少 promos.config.json」）。
 * 檔案存在但不是合法 JSON 或不合格時丟出錯誤，訊息列出每一項問題。
 */
export function loadPromoConfig(root, env = process.env) {
  const file = promoConfigPath(root, env);
  if (!existsSync(file)) return null;
  const cfg = readJson(file, 'promos.config.json');
  const chFile = resolve(root, 'data/channels.json');
  const channels = existsSync(chFile) ? readJson(chFile, 'data/channels.json') : null;
  const errors = validatePromoConfig(cfg, channels);
  if (errors.length) throw new Error(`店家活動設定檔不合格：\n${errors.join('\n')}`);
  return cfg;
}

/** 設定檔裡某個品牌的那一項；沒有列就是 null。 */
export const promoBrand = (cfg, channelId) => (cfg && Array.isArray(cfg.brands) ? cfg.brands.find((b) => b.channel === channelId) || null : null);

/** 主線初始的狀態檔內容（還沒有任何一次執行）。每次呼叫回傳新的物件。 */
export const emptyPromoState = () => ({ version: 1, paused: false, run: null, brands: {}, seen: {}, attest: {} });

/** data/promo-state.json 的錯誤訊息（空陣列表示合格）。形狀見規格 3.9。 */
export function validatePromoState(state) {
  const F = 'promo-state.json';
  if (!isObj(state)) return [`${F}: 必須是物件`];
  const e = [];
  const err = (m) => e.push(`${F}: ${m}`);
  if (state.version !== 1) err('version 必須是 1');
  if (typeof state.paused !== 'boolean') err('paused 必須是 true 或 false');
  const r = state.run;
  if (r !== null) {
    if (!isObj(r) || !isDate(r.date)) err('run 必須是 null，或有 date（日期）的物件');
    else for (const k of ['runs', 'requests', 'images', 'minutes', 'brandsOk', 'brandsFailed', 'backlog', 'pruned']) if (!isInt(r[k], 0, 1e6)) err(`run.${k} 必須是不小於 0 的整數`);
    if (isObj(r) && r.brandImages !== undefined && (!isObj(r.brandImages) || Object.values(r.brandImages).some((n) => !isInt(n, 0, 1e6)))) err('run.brandImages 必須是 { 品牌: 今天用掉的圖片數 }');
  }
  if (!isObj(state.brands)) err('brands 必須是物件');
  else for (const [id, b] of Object.entries(state.brands)) {
    const p = `brands.${id}`;
    if (!isObj(b)) { err(`${p} 必須是物件`); continue; }
    for (const k of ['checkedAt', 'reconciledAt']) if (b[k] !== null && !isDate(b[k])) err(`${p}.${k} 必須是日期或 null`);
    if (!PROMO_BRAND_STATUS.includes(b.status)) err(`${p}.status 不是認得的值`);
    for (const k of ['failStreak', 'listed', 'backlog']) if (!isInt(b[k], 0, 1e6)) err(`${p}.${k} 必須是不小於 0 的整數`);
    for (const k of ['todoAsked', 'todoRead']) if (b[k] !== undefined && !isInt(b[k], 0, 1e6)) err(`${p}.${k} 必須是不小於 0 的整數（可以不寫）`);
    if (typeof b.recent !== 'string' || !/^[01]{0,7}$/.test(b.recent)) err(`${p}.recent 必須是最多 7 個 0 或 1`);
    for (const k of ['review', 'paused']) if (typeof b[k] !== 'boolean') err(`${p}.${k} 必須是 true 或 false`);
    for (const k of ['vanished', 'partial']) if (b[k] !== undefined && (!Array.isArray(b[k]) || !b[k].length || new Set(b[k]).size !== b[k].length || b[k].some((x) => typeof x !== 'string' || !/^[a-z0-9][a-z0-9-]{1,119}$/.test(x)))) err(`${p}.${k} 必須是不重複、不是空的紀錄 id 陣列（可以不寫）`);
    if (Array.isArray(b.partial) && b.partial.some((x) => !(Array.isArray(b.vanished) && b.vanished.includes(x)))) err(`${p}.partial 的每一個 id 都要同時在 vanished 裡`);
  }
  if (!isObj(state.seen)) err('seen 必須是物件');
  else for (const [id, items] of Object.entries(state.seen)) {
    if (!isObj(items)) { err(`seen.${id} 必須是物件`); continue; }
    for (const [key, s] of Object.entries(items)) {
      const p = `seen.${id}.${key}`;
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(key)) err(`${p}: 鍵不符合 sourceKey 的格式`);
      if (!isObj(s)) { err(`${p} 必須是物件`); continue; }
      if (typeof s.fp !== 'string' || !HEX16.test(s.fp)) err(`${p}.fp 必須是 16 碼的十六進位字串`);
      if (s.dh !== null && (typeof s.dh !== 'string' || !HEX16.test(s.dh))) err(`${p}.dh 必須是 16 碼的十六進位字串或 null`);
      for (const k of ['first', 'last']) if (!isDate(s[k])) err(`${p}.${k} 必須是日期`);
      if (s.read !== undefined && !isDate(s.read)) err(`${p}.read 必須是日期（可以不寫）`);
      if (isDate(s.first) && isDate(s.last) && s.first > s.last) err(`${p}.first 不可以晚於 last`);
      if (!['promo', 'skip', 'hold'].includes(s.cls)) err(`${p}.cls 必須是 promo、skip、hold 之一`);
      if (s.cls === 'skip' && (typeof s.why !== 'string' || !s.why.trim())) err(`${p}.why 必填（cls 是 skip 時寫原因）`);
    }
  }
  if (!isObj(state.attest)) err('attest 必須是物件');
  else for (const [id, a] of Object.entries(state.attest)) {
    const p = `attest.${id}`;
    if (!isObj(a)) { err(`${p} 必須是物件`); continue; }
    if (!isDate(a.at)) err(`${p}.at 必須是日期`);
    if (a.kind !== 'text' && a.kind !== 'image') err(`${p}.kind 必須是 text 或 image`);
    if (typeof a.h !== 'string' || !HEX16.test(a.h)) err(`${p}.h 必須是 16 碼的十六進位字串`);
    if (!isInt(a.reads, 1, 1e6)) err(`${p}.reads 必須是不小於 1 的整數`);
  }
  return e;
}

/**
 * 核對憑據的雜湊（狀態檔 attest.<id>.h）：紀錄的期間欄位、引句與畫面上看得到的每一個欄位的 SHA-256 前 16 碼。
 * 每日對照的程式在核對通過時寫入，護欄依紀錄現況重算後比對；紀錄被手改而沒有重新核對時會對不上。
 * 納入的欄位（順序固定）：validFrom、validUntil、ongoing、period.text、period.basis、period.alt 的 text 與 where、
 * weekdays、onDates、source.method、source.quote、title、summary、items、mechanic、conditions、payLimit、needsMembership、
 * memberNote、timeText、howLimit、storeScope 的 type、note、listUrl、source.url、source.confidence。
 * 只改條件或門市說明也會讓使用者白跑，所以和改期間同一套要求：重新讀過官方內容才能更新。
 */
export function promoAttestHash(p) {
  const alt = p?.period?.alt || null;
  const list = (v) => (Array.isArray(v) ? v : null);
  const parts = [
    p?.validFrom ?? null, p?.validUntil ?? null, p?.ongoing === true,
    p?.period?.text ?? null, p?.period?.basis ?? null, alt ? alt.text ?? null : null, alt ? alt.where ?? null : null,
    Array.isArray(p?.weekdays) ? p.weekdays : null, Array.isArray(p?.onDates) ? p.onDates : null,
    p?.source?.method ?? null, p?.source?.quote ?? null,
    p?.title ?? null, p?.summary ?? null, list(p?.items), p?.mechanic ?? null, list(p?.conditions),
    p?.payLimit ?? null, p?.needsMembership ?? null, p?.memberNote ?? null, p?.timeText ?? null, p?.howLimit ?? null,
    p?.storeScope?.type ?? null, p?.storeScope?.note ?? null, p?.storeScope?.listUrl ?? null,
    p?.source?.url ?? null, p?.source?.confidence ?? null,
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

/** 狀態檔的位置：環境變數 PROMO_STATE（測試用），沒有才是 data/promo-state.json。 */
export const promoStatePath = (root, env = process.env) => resolve(root, env.PROMO_STATE || 'data/promo-state.json');

/**
 * 讀狀態檔並驗證。檔案不存在時回傳初始的空狀態（沒有任何品牌對照過，所以什麼都不會上架）。
 * 檔案存在但不是合法 JSON 或形狀不對時丟出錯誤。
 */
export function loadPromoState(root, env = process.env) {
  const file = promoStatePath(root, env);
  if (!existsSync(file)) return emptyPromoState();
  const state = readJson(file, 'promo-state.json');
  const errors = validatePromoState(state);
  if (errors.length) throw new Error(`店家活動狀態檔不合格：\n${errors.join('\n')}`);
  return state;
}
