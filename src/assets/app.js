// 省錢羅盤｜瀏覽器端互動（查詢器、到期標示、我的卡、帳戶試算）
import { buildIndex, rank, validity, todayTaipei, daysBetween, fmtDate, fmtMoney, fmtRate, searchChannels, accountInterest, headlineRate } from './engine.js';
import { esc, resultsList } from './render.js';

const body = document.body;
const BASE = body.dataset.base || './';
const EXPLICIT = body.dataset.explicit === '1';
const TODAY = todayTaipei();
const href = (p) => BASE + p + (EXPLICIT && (p === '' || p.endsWith('/')) ? 'index.html' : '');
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕或停用時略過 */ } },
};

// ----- 深色模式與選單 -----
$('.theme-toggle')?.addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('luopan.theme', root.dataset.theme); } catch { /* 略過 */ }
});
const navBtn = $('.nav-toggle');
navBtn?.addEventListener('click', () => {
  const open = navBtn.getAttribute('aria-expanded') !== 'true';
  navBtn.setAttribute('aria-expanded', String(open));
  $('#site-nav').classList.toggle('open', open);
});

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
refreshValidity();

const built = body.dataset.built;
if (built && daysBetween(built, TODAY) > 30) {
  const n = document.createElement('p');
  n.className = 'stale';
  n.setAttribute('role', 'status');
  n.textContent = `本站資料建置於 ${fmtDate(built)}，距今已超過 30 天，部分優惠可能已變更，請務必點官方來源確認。`;
  $('main')?.prepend(n);
}

// ----- 清單篩選 -----
for (const input of $$('#chan-filter, #card-filter')) {
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    for (const g of $$('[data-filter-group]')) {
      let any = false;
      for (const it of $$('[data-filter-item]', g)) {
        const show = !q || it.dataset.filterItem.includes(q);
        it.hidden = !show;
        if (show) any = true;
      }
      g.hidden = !any;
    }
  });
}

// ----- 我有的卡 -----
const owned = new Set(store.get('luopan.owned', []));
for (const cb of $$('[data-own]')) {
  cb.checked = owned.has(cb.dataset.own);
  cb.addEventListener('change', () => {
    if (cb.checked) owned.add(cb.dataset.own); else owned.delete(cb.dataset.own);
    store.set('luopan.owned', [...owned]);
  });
}

// ----- 資料載入（查詢器與帳戶試算共用） -----
let dataPromise;
const loadData = () => (dataPromise ||= fetch(BASE + 'data/site-data.json').then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }));

// ----- 查詢器 -----
const finder = $('#finder');
if (finder) initFinder().catch((e) => {
  console.error(e);
  const box = $('#results');
  if (box && !finder.dataset.channel) box.innerHTML = '<p class="empty">資料載入失敗，請重新整理頁面，或改從「通路」頁進入。</p>';
});

async function initFinder() {
  const data = await loadData();
  const index = buildIndex(data.channels);
  const q = $('#f-q'), sel = $('#f-channel'), amt = $('#f-amount'), own = $('#f-owned'), neu = $('#f-new'), sug = $('#f-suggest');
  const onChannelPage = !!finder.dataset.channel;
  let current = finder.dataset.channel || '';
  const saved = store.get('luopan.finder', {});
  if (saved.amount > 0) amt.value = saved.amount;
  own.checked = !!saved.owned && owned.size > 0;
  neu.checked = !!saved.includeNew;

  const go = (id) => {
    if (!id) return;
    if (onChannelPage && id !== current) { location.href = href(`channels/${id}/`); return; }
    current = id; sel.value = id; render();
  };
  const render = () => {
    const target = index.get(current);
    if (!target) return;
    const amount = Math.max(1, Math.round(Number(amt.value) || 1000));
    store.set('luopan.finder', { amount, owned: own.checked, includeNew: neu.checked });
    const opts = { today: TODAY, amount, includeNew: neu.checked, owned: own.checked ? owned : null };
    const cardList = rank(data.cards, target, opts);
    const payList = rank(data.payments, target, { ...opts, owned: null });
    const cctx = { today: TODAY, amount, ownerHref: (id) => href(`cards/${id}/`), kind: 'card' };
    const pctx = { today: TODAY, amount, ownerHref: () => href('payments/'), kind: 'payment' };
    const ownNote = own.checked ? (owned.size ? `只比較你勾選的 ${owned.size} 張卡。` : '你還沒有勾選任何卡，請到「信用卡」頁勾選「我有這張」。') : '';
    const note = `依消費 ${fmtMoney(amount)} 估算，共 ${cardList.length} 張卡有資料。${ownNote}排序只看估算回饋金額，標示「待確認」的資料不列為首選。`;
    const cardsHtml = resultsList(cardList.slice(0, 12), cctx) + (cardList.length > 12 ? `<details class="more"><summary>顯示其餘 ${cardList.length - 12} 張</summary>${resultsList(cardList.slice(12), cctx)}</details>` : '');
    if (onChannelPage) {
      $('#r-note').textContent = note;
      $('#r-card-list').innerHTML = cardsHtml;
      const pl = $('#r-pay-list');
      if (pl) pl.innerHTML = payList.length ? resultsList(payList, pctx) : '';
    } else {
      $('#results').innerHTML = `<h2>${esc(target.name)}：信用卡回饋排行</h2><p class="muted">${esc(note)}</p>${cardsHtml}` +
        (payList.length ? `<h2>支付工具本身的回饋</h2>${resultsList(payList, pctx)}` : '') +
        `<p><a class="btn" href="${href(`channels/${target.id}/`)}">看${esc(target.name)}的完整頁面（含會員疊加攻略）→</a></p>`;
    }
    refreshValidity($('#results'));
  };

  sel.addEventListener('change', () => go(sel.value));
  for (const el of [amt, own, neu]) el.addEventListener('input', () => { if (current) render(); });
  finder.addEventListener('submit', (e) => { e.preventDefault(); const f = searchChannels(index, q.value)[0]; if (q.value.trim() && f) { hide(); go(f.id); } });

  let active = -1;
  const hide = () => { sug.hidden = true; sug.innerHTML = ''; active = -1; };
  const show = () => {
    const s = q.value.trim();
    if (!s) return hide();
    const found = searchChannels(index, s).slice(0, 8);
    sug.innerHTML = found.length
      ? found.map((c, i) => `<li role="option" id="sg-${i}" data-id="${c.id}">${esc(c.name)}<small>${c.isCategory ? '類別' : esc(index.get(c.category)?.name || '')}</small></li>`).join('')
      : '<li class="none">找不到這個通路，可以改選相近的類別（例如「網購」「餐飲」）。</li>';
    sug.hidden = false; active = -1;
  };
  q.addEventListener('input', show);
  q.addEventListener('focus', show);
  q.addEventListener('keydown', (e) => {
    const items = $$('li[data-id]', sug);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((li, i) => li.classList.toggle('active', i === active));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const pick = items[active] || items[0];
      if (pick) { q.value = ''; hide(); go(pick.dataset.id); }
    } else if (e.key === 'Escape') hide();
  });
  sug.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-id]');
    if (li) { e.preventDefault(); q.value = ''; hide(); go(li.dataset.id); }
  });
  q.addEventListener('blur', () => setTimeout(hide, 120));

  if (onChannelPage) render();
}

// ----- 數位帳戶試算 -----
const calc = $('#acct-calc');
if (calc) loadData().then((data) => {
  const bal = $('#a-balance'), neu = $('#a-new'), tbody = $('#acct-table tbody');
  const byId = new Map(data.accounts.map((a) => [a.id, a]));
  calc.addEventListener('submit', (e) => e.preventDefault());
  const run = () => {
    const balance = Math.max(0, Math.round(Number(bal.value) || 0));
    const includeNew = neu.checked;
    const rows = $$('tr[data-account]', tbody).map((tr) => {
      const a = byId.get(tr.dataset.account);
      const res = a ? accountInterest(a, balance, TODAY, { includeNew }) : { interest: 0, effective: 0 };
      const head = a ? headlineRate(a, TODAY, { includeNew }) : 0;
      $('[data-cell="rate"]', tr).textContent = head ? fmtRate(head) : '—';
      $('[data-cell="interest"]', tr).innerHTML = balance > 0 && res.interest > 0 ? `${esc(fmtMoney(res.interest))}<br><small>約 ${esc(fmtRate(res.effective))}</small>` : '—';
      return { tr, interest: res.interest, head };
    });
    rows.sort((x, y) => y.interest - x.interest || y.head - x.head).forEach((r) => tbody.appendChild(r.tr));
    $('#acct-note').textContent = `依存入 ${fmtMoney(balance)} 估算一年的稅前利息（假設利率與條件全年不變，實際多為短期活動）。${includeNew ? '' : '已排除新戶限定利率。'}`;
  };
  bal.addEventListener('input', run); neu.addEventListener('input', run);
  run();
}).catch((e) => console.error(e));
