// 省錢羅盤｜瀏覽器端互動（查詢器、到期標示、我的卡、帳戶試算）
import { buildIndex, rank, validity, todayTaipei, daysBetween, fmtDate, fmtMoney, searchChannels, accountInterest, headlineTier } from './engine.js';
import { esc, resultsList, interestCell, answerLine, rateCell, isPick, bestFree, pickNote, scopeNote, pendingText, TOP_N, MAX_AMOUNT } from './render.js';

// 這個模組（連同它匯入的 engine.js、render.js）載入成功的記號。theme.js 在 DOMContentLoaded 時看不到這個記號，
// 就把 <html> 的 js 類別拿掉，版面退回「沒有 JavaScript」的樣子（選單展開、只靠指令運作的元件不顯示）。
document.documentElement.dataset.app = '1';

const body = document.body;
const BASE = body.dataset.base || './';
const EXPLICIT = body.dataset.explicit === '1';
const TODAY = todayTaipei();
const SPA = body.dataset.spa === '1';
const TYPING_DELAY = 250; // 金額逐字輸入時，停手這麼久才重算
// 單頁模式（只能用 #name 的代管環境）：路徑 channels/pxmart/ ↔ #channels--pxmart
const routeName = (p) => (p === '' ? 'home' : p.split('/').filter(Boolean).join('--'));
const href = (p) => (SPA ? '#' + routeName(p) : BASE + p + (EXPLICIT && (p === '' || p.endsWith('/')) ? 'index.html' : ''));
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕或停用時略過 */ } },
};
const validAmount = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= MAX_AMOUNT;

// ----- 深色模式與選單 -----
$('.theme-toggle')?.addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('luopan.theme', root.dataset.theme); } catch { /* 略過 */ }
  // 瀏覽器介面的顏色跟著手動選的主題：直接讀樣式表裡頁首的底色，不另外寫一份色碼
  const color = getComputedStyle(root).getPropertyValue('--surface').trim();
  if (color) for (const m of $$('meta[name="theme-color"]')) { m.removeAttribute('media'); m.setAttribute('content', color); }
});
const header = $('.site-header');
const navBtn = $('.nav-toggle');
const nav = $('#site-nav');
const navOpen = () => navBtn?.getAttribute('aria-expanded') === 'true';
const setNav = (open) => { navBtn?.setAttribute('aria-expanded', String(open)); nav?.classList.toggle('open', open); };
navBtn?.addEventListener('click', () => setNav(!navOpen()));
// 展開的選單會讓黏頂頁首變高、蓋住內容：點了連結、按 Esc 或焦點離開頁首就收起來
nav?.addEventListener('click', (e) => { if (e.target.closest('a')) setNav(false); });
header?.addEventListener('keydown', (e) => { if (e.key === 'Escape' && navOpen()) { setNav(false); navBtn.focus(); } });
header?.addEventListener('focusout', (e) => { if (navOpen() && e.relatedTarget && !header.contains(e.relatedTarget)) setNav(false); });

// ----- 依今天日期重新標示有效狀態（靜態頁建置後仍能正確顯示過期） -----
function refreshValidity(rootEl = document) {
  for (const el of $$('[data-validity]', rootEl)) {
    const rec = { validFrom: el.dataset.from || null, validUntil: el.dataset.until || null };
    const v = validity(rec, TODAY);
    el.className = 'badge ' + v;
    if (v === 'expired') el.textContent = '已過期';
    else if (v === 'upcoming') el.textContent = `${fmtDate(rec.validFrom)} 起生效`;
    else if (v === 'ending') { const d = daysBetween(TODAY, rec.validUntil); el.textContent = d <= 0 ? '今天到期' : `剩 ${d} 天`; }
    else el.textContent = '有效';
    const host = el.closest('[data-reward], .result');
    if (host) host.classList.toggle('is-expired', v === 'expired');
  }
}
/**
 * 站台還沒重建、頁面上的資料已經過了期限時：清單、筆數與標題跟著今天的日期改，不把已過期的資料當成現行的。
 * 區塊標 data-live-group：hide＝過期的列收起來；upcoming＝只留尚未生效的；count＝不收，只重算筆數（卡片頁的現行回饋）。
 * upcoming 區塊另外標 data-live-move="清單 id" 時（卡片頁）：已經生效的列不是收起來，而是移到那個現行清單裡，
 * 「現行回饋」的筆數才會把它們算進去；標 data-live-hide-empty 的區塊在一列都不剩時整段收起來。
 * 要在 refreshValidity 之後執行（依它標好的狀態判斷）。
 */
function refreshGroups(rootEl = document) {
  const stateOf = (row) => ($('[data-validity]', row)?.className || '').replace('badge', '').trim();
  for (const g of $$('[data-live-move]', rootEl)) {
    const dest = document.getElementById(g.dataset.liveMove);
    const rows = dest ? $$('[data-live-row]', g).filter((row) => stateOf(row) !== 'upcoming') : [];
    if (!rows.length) continue;
    for (const row of rows) { row.removeAttribute('data-live-row'); dest.append(row); }
    // 還有效的排前面，已過期的留在後面對照
    for (const row of [...dest.children].filter((r) => stateOf(r) === 'expired')) dest.append(row);
    for (const n of $$('[data-live-moved]', dest.closest('[data-live-group]') || rootEl)) n.hidden = false;
  }
  for (const g of $$('[data-live-group]', rootEl)) {
    const mode = g.dataset.liveGroup;
    let shown = 0, items = 0, gone = 0;
    for (const row of $$(mode === 'count' ? '[data-reward]' : '[data-live-row]', g)) {
      const state = stateOf(row);
      const keep = mode === 'upcoming' ? state === 'upcoming' : state !== 'expired';
      if (mode !== 'count') row.hidden = !keep;
      if (keep) { shown++; items += Number(row.dataset.n) || 1; } else gone++;
    }
    for (const blk of $$('[data-live-block]', g)) blk.hidden = !$$('[data-live-row]', blk).some((r) => !r.hidden);
    for (const n of $$('[data-live-count]', g)) n.textContent = shown;
    for (const n of $$('[data-live-items]', g)) n.textContent = items;
    // count 區塊的「目前沒有」只在一列都沒有時顯示；有列但全數到期時由 data-live-gone 說明
    for (const n of $$('[data-live-empty]', g)) n.hidden = shown > 0 || (mode === 'count' && gone > 0);
    for (const n of $$('[data-live-total]', g)) n.hidden = gone > 0; // 建置當時算的總數已經不準，收起來
    for (const n of $$('[data-live-gone]', g)) n.hidden = !(gone > 0 && shown === 0);
    if ('liveHideEmpty' in g.dataset) g.hidden = shown === 0;
  }
}
const built = body.dataset.built;
const STALE_DAYS = Number(body.dataset.staleDays) || 2;
function staleNotice() {
  const age = built ? daysBetween(built, TODAY) : 0;
  if (!(age > STALE_DAYS) || $('#stale-note')) return;
  const n = document.createElement('p');
  n.className = 'stale';
  n.id = 'stale-note';
  n.setAttribute('role', 'status');
  n.textContent = `這一頁產生於 ${fmtDate(built)}（${age} 天前），之後沒有重新產生。在那之後到期的優惠已依今天的日期標示或收起，但新的優惠與條件變更不會出現在這裡，請務必點官方來源確認。`;
  $('main')?.prepend(n);
}

// ----- 清單篩選 -----
function initFilters() {
  const status = $('#filter-status');
  for (const input of $$('#chan-filter, #card-filter')) {
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      const q = raw.toLowerCase();
      let shown = 0;
      for (const g of $$('[data-filter-group]')) {
        let any = false;
        for (const it of $$('[data-filter-item]', g)) {
          const show = !q || it.dataset.filterItem.includes(q);
          it.hidden = !show;
          if (show) { any = true; shown++; }
        }
        g.hidden = !any;
      }
      if (status) {
        status.classList.toggle('none', !shown);
        status.textContent = !q ? '' : shown ? `符合「${raw}」的有 ${shown} 項。` : `找不到符合「${raw}」的項目，請換個關鍵字，或清空篩選看全部。`;
      }
    });
  }
}

// ----- 我有的卡 -----
// localStorage 的內容可能被改壞或是舊格式：型別不對就當作沒有，不讓整頁停擺
const ownedRaw = store.get('luopan.owned', []);
const owned = new Set(Array.isArray(ownedRaw) ? ownedRaw.filter((x) => typeof x === 'string') : []);
function initOwned() {
  for (const cb of $$('[data-own]')) {
    cb.checked = owned.has(cb.dataset.own);
    cb.addEventListener('change', () => {
      if (cb.checked) owned.add(cb.dataset.own); else owned.delete(cb.dataset.own);
      store.set('luopan.owned', [...owned]);
    });
  }
}

// ----- 資料載入（查詢器與帳戶試算共用） -----
let dataPromise;
const loadData = () => (dataPromise ||= fetch(BASE + 'data/site-data.json')
  .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
  .catch((e) => { dataPromise = undefined; throw e; })); // 失敗不留快取，下次呼叫才會重試

// ----- 查詢器 -----
function startFinder() {
  const finder = $('#finder');
  if (!finder) return;
  initFinder(finder).catch((e) => {
    console.error(e);
    let msg;
    if (finder.dataset.channel) {
      const list = $('#r-card-list');
      const hasStatic = !!(list && $('.result', list));
      msg = hasStatic
        ? `互動試算載入失敗。下方是以 ${fmtMoney(Number($('#f-amount')?.defaultValue) || 1000)} 估算的預設排行，只列前 ${TOP_N} 名；請重新整理頁面。`
        : '資料載入失敗，無法計算排行。請重新整理頁面。';
      const note = $('#r-note');
      if (note) note.textContent = msg;
      $('#r-rest')?.remove(); // 「完整排行需要 JavaScript」的說明在這個情況下會誤導，上面那句已經講清楚
      if (list && !hasStatic) list.innerHTML = '<p class="empty">資料載入失敗，請重新整理頁面。</p>';
    } else {
      msg = '資料載入失敗，請重新整理頁面，或改從「通路」頁進入。';
      const box = $('#results');
      if (box) box.innerHTML = `<p class="empty">${msg}</p>`;
    }
    // 互動已經失效：欄位停用，免得改了數字卻沒有反應
    for (const el of $$('input, select', finder)) el.disabled = true;
    const status = $('#r-status');
    if (status) status.textContent = msg;
  });
}

async function initFinder(finder) {
  const data = await loadData();
  const index = buildIndex(data.channels);
  const q = $('#f-q'), sel = $('#f-channel'), amt = $('#f-amount'), own = $('#f-owned'), neu = $('#f-new'), noc = $('#f-nocond');
  const sug = $('#f-suggest'), none = $('#f-none'), amtErr = $('#f-amount-err'), status = $('#r-status');
  const onChannelPage = !!finder.dataset.channel;
  const channelName = (id) => index.get(id)?.name || '';
  let current = finder.dataset.channel || '';
  // 沒有「整個類別都適用」的回饋的類別（保費、電信費等）：清單不列「整個類別」，搜尋到時換成它底下的通路
  const hiddenCats = new Set([...(data.emptyCats || []), ...(data.noPage || [])]);
  // 這個通路今天查不查得到回饋（含限新戶的）。相關程度相同時，查得到的排前面：
  // 搜尋「繳稅」按 Enter 才不會落在沒有資料的通路，而同類別的另一個通路其實有資料。
  const dataMemo = new Map();
  const hasRewards = (c) => {
    if (!dataMemo.has(c.id)) {
      const o = { today: TODAY, amount: 1000, includeNew: true };
      dataMemo.set(c.id, rank(data.cards, c, o).length + rank(data.payments, c, o).length > 0);
    }
    return dataMemo.get(c.id);
  };
  const search = (text) => {
    const out = [];
    for (const c of searchChannels(index, text, hasRewards)) {
      const kids = hiddenCats.has(c.id) ? data.channels.channels.filter((k) => k.category === c.id).map((k) => index.get(k.id)).filter(Boolean) : null;
      for (const x of kids ? [...kids.filter(hasRewards), ...kids.filter((k) => !hasRewards(k))] : [c]) if (!out.includes(x)) out.push(x);
    }
    return out;
  };
  // 通路頁的清單在 HTML 裡只有目前這一個選項，其餘在這裡補上（首頁的清單是建置時就寫好的）
  if (onChannelPage && sel.options.length <= 1) {
    sel.textContent = '';
    for (const cat of data.channels.categories) {
      const og = document.createElement('optgroup');
      og.label = cat.name;
      if (!hiddenCats.has(cat.id) || cat.id === current) og.append(new Option(`${cat.name}（整個類別）`, cat.id));
      for (const c of data.channels.channels) if (c.category === cat.id) og.append(new Option(c.name, c.id));
      sel.append(og);
    }
    sel.value = current;
  }
  // 換期提醒：依今天的日期算有幾張卡的優惠全數到期（站台還沒重建時也算得出來）
  const pendNote = $('#pending-note');
  if (pendNote) {
    const pend = data.cards.filter((c) => !c.rewards.some((r) => validity(r, TODAY) !== 'expired')).length;
    pendNote.hidden = !pend;
    pendNote.textContent = pend ? pendingText(pend, data.cards.length) : '';
  }
  const savedRaw = store.get('luopan.finder', {});
  const saved = savedRaw && typeof savedRaw === 'object' && !Array.isArray(savedRaw) ? savedRaw : {};
  if (validAmount(saved.amount)) amt.value = Math.round(saved.amount);
  own.checked = saved.owned === true && owned.size > 0;
  neu.checked = saved.includeNew === true;
  noc.checked = saved.noCondition === true;

  // 給螢幕閱讀器的簡短播報；整份排行不放進 live region
  const say = (text) => { if (status) status.textContent = text; };

  // 最後一次合理的金額：金額欄填了不合理的值時，換通路或改篩選條件仍用它重畫，結果區才會對得上所選的通路
  let lastAmount = Number(amt.defaultValue) || 1000;
  /** 讀金額欄：不合理的值不拿別的數字頂替，而是標示錯誤並回傳 null。 */
  const readAmount = () => {
    const raw = amt.value.trim() === '' ? NaN : Number(amt.value);
    const ok = Number.isFinite(raw) && raw >= 1 && raw <= MAX_AMOUNT;
    if (ok) amt.removeAttribute('aria-invalid'); else amt.setAttribute('aria-invalid', 'true');
    if (amtErr) amtErr.hidden = ok;
    if (ok) lastAmount = Math.round(raw);
    return ok ? lastAmount : null;
  };

  /**
   * 重畫排行。fromAmount：這次是金額欄觸發的。
   * 金額不合理時：金額欄自己觸發的維持原本的排行、只標示錯誤；換通路或改篩選條件觸發的，
   * 用最後一次合理的金額重畫（錯誤訊息照常顯示，說明列會寫出實際用來估算的金額），不合理的值不寫進 localStorage。
   */
  const render = ({ announce = true, fromAmount = false } = {}) => {
    const typed = readAmount();
    const bad = typed == null;
    if (bad && fromAmount) { if (announce && amtErr) say(amtErr.textContent); return; }
    const amount = lastAmount;
    const target = index.get(current);
    if (!target) { if (bad && announce && amtErr) say(amtErr.textContent); return; }
    store.set('luopan.finder', { amount, owned: own.checked, includeNew: neu.checked, noCondition: noc.checked });
    const opts = { today: TODAY, amount, includeNew: neu.checked, noCondition: noc.checked, owned: own.checked ? owned : null };
    const cardList = rank(data.cards, target, opts);
    const payList = rank(data.payments, target, { ...opts, owned: null });
    const cctx = { today: TODAY, amount, ownerHref: (id) => href(`cards/${id}/`), kind: 'card', target, channelName, free: bestFree(cardList) };
    // 支付工具連到支付頁的該段落（單頁版的網址只有路由，不能再接錨點）
    const pctx = { today: TODAY, amount, ownerHref: (id) => href('payments/') + (SPA ? '' : `#${id}`), kind: 'payment', target, channelName, free: bestFree(payList) };
    const ownNote = own.checked ? (owned.size ? `你勾選了只看自己的 ${owned.size} 張卡。` : '你還沒有勾選任何卡，請到「信用卡」頁勾選「我有這張」。') : '';
    const note = scopeNote({ amount, total: data.cards.length, matched: cardList.length, own: ownNote });
    // 重畫前記下使用者展開了哪些項目，重畫後還原
    const box = $('#results');
    const moreOpen = !!$('details.more', box)?.open;
    const opened = new Set($$('.result', box).filter((li) => $('details.cond', li)?.open).map((li) => li.dataset.owner));
    const cardsHtml = resultsList(cardList.slice(0, TOP_N), cctx) + (cardList.length > TOP_N
      ? `<details class="more"${moreOpen ? ' open' : ''}><summary>顯示其餘 ${cardList.length - TOP_N} 張</summary>${resultsList(cardList.slice(TOP_N), cctx, TOP_N)}</details>` : '');
    if (onChannelPage) {
      $('#r-note').textContent = note;
      $('#r-card-list').innerHTML = cardsHtml;
      const sec = $('#r-pay'), pl = $('#r-pay-list');
      if (sec && pl) { sec.hidden = !payList.length; pl.innerHTML = payList.length ? resultsList(payList, pctx) : ''; }
      const ans = $('#r-answer');
      if (ans) { const html = answerLine(cardList, cctx); ans.hidden = !html; ans.innerHTML = html; }
    } else {
      box.innerHTML = `<h2 id="r-cards" tabindex="-1">${esc(target.name)}：信用卡回饋排行</h2><p class="muted">${esc(note)}</p>${cardsHtml}` +
        (payList.length ? `<h2>支付工具本身的回饋</h2>${resultsList(payList, pctx)}` : '') +
        `<p><a class="btn" href="${esc(href(`channels/${target.id}/`))}">看${esc(target.name)}的完整頁面（含會員疊加攻略）→</a></p>`;
    }
    for (const li of $$('.result', box)) if (opened.has(li.dataset.owner)) $('details.cond', li).open = true;
    refreshValidity(box);
    if (announce) {
      const best = cardList[0];
      say((bad && amtErr ? `${amtErr.textContent}目前仍以 ${fmtMoney(amount)} 估算。` : '') + `${target.name}：消費 ${fmtMoney(amount)}，比較 ${cardList.length} 張卡，` + (isPick(best)
        ? `估算最高 ${best.owner.issuer} ${best.owner.name}${pickNote(best.reward) ? `（${pickNote(best.reward)}）` : ''}，約回饋 ${fmtMoney(best.est.value)}。`
        : cardList.length ? '沒有可列為首選的資料。' : '沒有查到現行回饋資料。'));
    }
  };

  /** 首頁：結果不在畫面上半部時捲過去；由搜尋框選定時順便把焦點移到結果標題（手機會收起鍵盤）。 */
  const reveal = (moveFocus) => {
    const box = $('#results');
    if (box.getBoundingClientRect().top < innerHeight / 2) return;
    if (moveFocus) $('h2', box)?.focus({ preventScroll: true });
    box.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
  };
  const go = (id, viaSearch = false) => {
    if (!id || !index.has(id) || (data.noPage || []).includes(id)) return;
    if (onChannelPage && id !== current) { location.href = href(`channels/${id}/`); return; }
    current = id; sel.value = id; render();
    if (onChannelPage) return;
    if (amt.getAttribute('aria-invalid') === 'true') {
      // 金額欄有錯：排行已用最後一次合理的金額畫好，但不捲到結果區，讓錯誤訊息留在畫面上；
      // 由搜尋框送出的，焦點移到金額欄方便直接改（從清單選的不搬動焦點）
      if (viaSearch) amt.focus({ preventScroll: true });
      (amtErr || amt).scrollIntoView({ block: 'nearest' });
    } else reveal(viaSearch);
  };

  sel.addEventListener('change', () => go(sel.value));
  let typing;
  amt.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => { typing = 0; render({ fromAmount: true }); }, TYPING_DELAY); });
  amt.addEventListener('change', () => { if (typing) { clearTimeout(typing); typing = 0; render({ fromAmount: true }); } });
  for (const el of [own, neu, noc]) el.addEventListener('change', () => render());

  // 搜尋建議：combobox（輸入框）＋ listbox（建議清單），焦點留在輸入框，用 aria-activedescendant 指出目前選項
  let active = -1;
  const options = () => $$('[role="option"]', sug);
  const setActive = (i) => {
    active = i;
    options().forEach((li, k) => {
      li.classList.toggle('active', k === i);
      li.setAttribute('aria-selected', String(k === i));
      if (k === i) li.scrollIntoView({ block: 'nearest' });
    });
    if (i >= 0) q.setAttribute('aria-activedescendant', `sg-${i}`); else q.removeAttribute('aria-activedescendant');
  };
  const hide = () => {
    sug.hidden = true; sug.innerHTML = ''; none.hidden = true; active = -1;
    q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant');
  };
  const show = () => {
    const s = q.value.trim();
    if (!s) return hide();
    const found = search(s).slice(0, 8);
    sug.innerHTML = found.map((c, i) => `<li role="option" id="sg-${i}" aria-selected="false" data-id="${esc(c.id)}"><span>${esc(c.name)}</span> <small>${c.isCategory ? '類別' : esc(channelName(c.category))}</small></li>`).join('');
    sug.hidden = !found.length; none.hidden = !!found.length; active = -1;
    q.setAttribute('aria-expanded', String(!!found.length)); q.removeAttribute('aria-activedescendant');
    say(found.length ? `有 ${found.length} 個建議，用上下鍵選擇，或直接按 Enter 選第一個。` : none.textContent);
  };
  const pick = (id) => { q.value = ''; hide(); go(id, true); };
  finder.addEventListener('submit', (e) => { e.preventDefault(); const f = q.value.trim() && search(q.value)[0]; if (f) pick(f.id); });
  q.addEventListener('input', show);
  q.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (sug.hidden) show();
      const n = options().length;
      if (!n) return;
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      setActive(active < 0 ? (down ? 0 : n - 1) : (active + (down ? 1 : -1) + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const li = options()[active] || options()[0];
      const id = li ? li.dataset.id : q.value.trim() && search(q.value)[0]?.id;
      if (id) pick(id);
    } else if (e.key === 'Escape' && !(sug.hidden && none.hidden)) {
      e.preventDefault(); hide();
    }
  });
  sug.addEventListener('mousedown', (e) => {
    const li = e.target.closest('[role="option"]');
    if (li) { e.preventDefault(); pick(li.dataset.id); }
  });
  q.addEventListener('blur', () => setTimeout(hide, 120));

  if (onChannelPage) render({ announce: false }); // 進頁面時的第一次計算不播報
}

// ----- 數位帳戶試算 -----
function startCalc() {
  const calc = $('#acct-calc');
  if (!calc) return;
  const bal = $('#a-balance'), neu = $('#a-new'), table = $('#acct-table'), tbody = $('tbody', table), note = $('#acct-note');
  calc.addEventListener('submit', (e) => e.preventDefault());
  // 一次展開或收合全部級距
  const toggle = $('#tiers-toggle');
  const wraps = () => $$('details.tiers-wrap', table);
  const syncToggle = () => { if (toggle) toggle.textContent = (wraps().every((d) => d.open) ? '收合' : '展開') + '全部級距與條件'; };
  toggle?.addEventListener('click', () => { const open = !wraps().every((d) => d.open); for (const d of wraps()) d.open = open; syncToggle(); });
  table.addEventListener('toggle', syncToggle, true);
  loadData().then((data) => {
    const byId = new Map(data.accounts.map((a) => [a.id, a]));
    const run = () => {
      const balance = Math.min(Math.max(0, Math.round(Number(bal.value) || 0)), 1e12);
      const includeNew = neu.checked;
      const rows = $$('tr[data-account]', tbody).map((tr) => {
        const a = byId.get(tr.dataset.account);
        const res = a ? accountInterest(a, balance, TODAY, { includeNew }) : { interest: 0, effective: 0 };
        const head = a ? headlineTier(a, TODAY, { includeNew }) : null;
        $('[data-cell="rate"]', tr).innerHTML = rateCell(head);
        $('[data-cell="interest"]', tr).innerHTML = interestCell(res);
        return { tr, interest: res.interest, head: head ? head.rate : 0 };
      });
      rows.sort((x, y) => y.interest - x.interest || y.head - x.head).forEach((r) => tbody.appendChild(r.tr));
      // role=status：內容沒變就不重寫，進頁面的第一次計算才不會被播報
      const text = `依存入 ${fmtMoney(balance)} 放一年估算稅前利息，假設各級距的條件都有達成。${includeNew ? '' : '已排除新戶限定利率。'}`;
      if (note.textContent !== text) note.textContent = text;
    };
    let typing;
    bal.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => { typing = 0; run(); }, TYPING_DELAY); });
    bal.addEventListener('change', () => { if (typing) { clearTimeout(typing); typing = 0; run(); } });
    neu.addEventListener('change', run);
    run();
  }).catch((e) => {
    console.error(e);
    note.textContent = `試算功能載入失敗。表格是存入 ${fmtMoney(Number(bal.defaultValue) || 100000)} 的預設估算，請重新整理頁面。`;
    bal.disabled = true; neu.disabled = true;
  });
}

function initPage() {
  refreshValidity();
  refreshGroups();
  staleNotice();
  initFilters();
  initOwned();
  startFinder();
  startCalc();
}

// ----- 列印：收合的條件、級距與其餘排行也要印出來 -----
let printOpened = [];
addEventListener('beforeprint', () => { printOpened = $$('details:not([open])'); for (const d of printOpened) d.open = true; });
addEventListener('afterprint', () => { for (const d of printOpened) d.open = false; printOpened = []; });

// ----- 單頁模式的路由 -----
const SECTIONS = ['home', 'channels', 'cards', 'accounts', 'payments', 'guides', 'invest', 'deadlines', 'about'];
const isRoute = (name) => { const parts = name.split('--'); return SECTIONS.includes(parts[0]) && parts.length <= 2; };
const pageCache = new Map();
function loadSection(section) {
  if (!pageCache.has(section)) {
    pageCache.set(section, fetch(BASE + 'data/pages/' + section + '.json')
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((list) => new Map(list.map((p) => [p.path, p])))
      .catch((e) => { pageCache.delete(section); throw e; }));
  }
  return pageCache.get(section);
}
let shown = 'home'; // 目前畫面上的路由；index.html 本身就是首頁。載入失敗時是空字串
/** 網址的 hash 對應的路由。沒有 hash、或不是路由的 hash（舊書籤的頁內錨點、不認得的名稱）都視為首頁，和重新整理時看到的一致。 */
const routeOf = () => { const raw = location.hash.slice(1); return raw && isRoute(raw) ? raw : 'home'; };
/** 依網址的 hash 換頁。 */
async function route(focus) {
  const name = routeOf();
  if (name === shown) return; // 例如以 #main 進站：首頁已經在畫面上
  const parts = name.split('--');
  const path = name === 'home' ? '' : parts.join('/') + '/';
  const main = $('main');
  let page = null, failed = false;
  try { page = (await loadSection(parts[0])).get(path); } catch (e) { console.error(e); failed = true; }
  if (routeOf() !== name) return; // 等待期間又換了頁，交給後面那次處理
  shown = name;
  if (page) {
    main.innerHTML = page.main;
    document.title = page.title;
  } else {
    const title = failed ? '頁面載入失敗' : '找不到這個頁面';
    // 「再試一次」連到同一個路由：hash 不會變，由下面的點擊處理直接重試
    main.innerHTML = `<h1>${title}</h1><p>${failed ? `請檢查網路連線後<a href="#${esc(name)}">再試一次</a>。` : '內容可能已經更新。'}</p><p><a href="#home">回首頁</a></p>`;
    document.title = `${title}｜省錢羅盤`;
    if (failed) shown = ''; // 再點同一個連結（或「再試一次」）時重試
  }
  for (const a of $$('#site-nav a')) {
    if (a.getAttribute('href') === '#' + parts[0]) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  setNav(false);
  initPage();
  if (focus) { window.scrollTo(0, 0); main.setAttribute('tabindex', '-1'); main.focus({ preventScroll: true }); }
}

if (SPA) {
  // 頁內連結（跳到主要內容、看排行）不能改 hash：hash 是路由，改掉後重新整理會掉回首頁
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const id = a.getAttribute('href').slice(1);
    if (!id) return;
    if (isRoute(id)) {
      // 上一次載入失敗後再點同一個路由：hash 沒變就不會有 hashchange，這裡直接重試
      if (shown === '' && id === routeOf()) { e.preventDefault(); route(true); }
      return;
    }
    e.preventDefault();
    const t = document.getElementById(id);
    if (!t) return;
    if (!t.hasAttribute('tabindex')) t.setAttribute('tabindex', '-1');
    t.focus({ preventScroll: true });
    t.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
  });
  addEventListener('hashchange', () => route(true));
  const start = location.hash.slice(1);
  if (start && start !== 'home' && isRoute(start)) route(false); else initPage();
} else {
  initPage();
}
