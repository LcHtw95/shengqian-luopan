#!/usr/bin/env node
// 驗證 data/research/*.json 是否符合 docs/DATA_SCHEMA.md。
// 用法：node scripts/validate-research.mjs <file> [<file> ...]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ch = JSON.parse(readFileSync(join(root, 'data/channels.json'), 'utf8'));
const knownIds = new Set([...ch.channels.map((c) => c.id), ...ch.categories.map((c) => c.id)]);
const catIds = new Set(ch.categories.map((c) => c.id));

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v) => typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v));
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isUrl = (v) => typeof v === 'string' && /^https:\/\/[^\s]+$/.test(v);
const ID = /^[a-z0-9][a-z0-9-]*$/;

export function validateDoc(doc, file = '') {
  const errors = [];
  const err = (path, msg) => errors.push(`${path}: ${msg}`);
  const extraIds = new Set();

  if (!doc || typeof doc !== 'object') return ['根節點必須是物件'];
  for (const [i, n] of (doc.newChannels || []).entries()) {
    if (!ID.test(n.id || '')) err(`newChannels[${i}].id`, 'id 格式錯誤');
    if (!isStr(n.name)) err(`newChannels[${i}].name`, '必填');
    if (!catIds.has(n.category)) err(`newChannels[${i}].category`, `必須是既有類別 id（${n.category}）`);
    extraIds.add(n.id);
  }

  const checkSource = (s, p) => {
    if (!s || typeof s !== 'object') return err(p, 'source 必填');
    if (!isUrl(s.url)) err(`${p}.url`, '必須是 https 網址');
    if (!isStr(s.title)) err(`${p}.title`, '必填');
    if (!['official', 'gov', 'merchant'].includes(s.type)) err(`${p}.type`, 'official|gov|merchant');
    if (!['page', 'pdf', 'search'].includes(s.method)) err(`${p}.method`, 'page|pdf|search');
    if (!isDate(s.verifiedAt)) err(`${p}.verifiedAt`, 'YYYY-MM-DD');
    if (!['high', 'medium', 'low'].includes(s.confidence)) err(`${p}.confidence`, 'high|medium|low');
    if (s.method === 'search' && s.confidence === 'high') err(`${p}.confidence`, 'method=search 時最高只能 medium');
    if (s.method !== 'search' && !isStr(s.quote)) err(`${p}.quote`, 'method 為 page/pdf 時必填原文短句');
    if (isStr(s.quote) && [...s.quote].length > 120) err(`${p}.quote`, '引句過長（上限 80 字，寬限 120）');
  };
  const checkDates = (o, p) => {
    for (const k of ['validFrom', 'validUntil']) {
      if (!(k in o)) err(`${p}.${k}`, '必填（可為 null）');
      else if (o[k] !== null && !isDate(o[k])) err(`${p}.${k}`, 'YYYY-MM-DD 或 null');
    }
    if (isDate(o.validFrom) && isDate(o.validUntil) && o.validFrom > o.validUntil) err(p, 'validFrom 晚於 validUntil');
  };
  const checkReward = (r, p, seen) => {
    if (!ID.test(r.id || '')) err(`${p}.id`, 'id 格式錯誤');
    if (seen.has(r.id)) err(`${p}.id`, `重複 id ${r.id}`);
    seen.add(r.id);
    if (!isStr(r.title)) err(`${p}.title`, '必填');
    if (!Array.isArray(r.channels) || r.channels.length === 0) err(`${p}.channels`, '至少一個');
    for (const c of r.channels || []) if (!knownIds.has(c) && !extraIds.has(c)) err(`${p}.channels`, `未知通路 id「${c}」（請用 channels.json 的 id 或加到 newChannels）`);
    if (r.excludeChannels !== undefined) {
      if (!Array.isArray(r.excludeChannels)) err(`${p}.excludeChannels`, '必須是陣列');
      else for (const c of r.excludeChannels) {
        if (!knownIds.has(c) && !extraIds.has(c)) err(`${p}.excludeChannels`, `未知通路 id「${c}」`);
        if ((r.channels || []).includes(c)) err(`${p}.excludeChannels`, `「${c}」同時出現在 channels 與 excludeChannels`);
      }
    }
    if (typeof r.rate !== 'number' || !(r.rate >= 0) || r.rate > 100) err(`${p}.rate`, '必須是 0–100 的數字（%）');
    if (r.baseRate != null && typeof r.baseRate !== 'number') err(`${p}.baseRate`, '數字或 null');
    const cap = r.cap;
    if (!cap || !['reward', 'spend', 'none', 'unknown'].includes(cap.type)) err(`${p}.cap.type`, 'reward|spend|none|unknown');
    else {
      if (['reward', 'spend'].includes(cap.type) && typeof cap.amount !== 'number') err(`${p}.cap.amount`, 'type 為 reward/spend 時必須是數字');
      if (['reward', 'spend'].includes(cap.type) && !['month', 'quarter', 'half', 'year', 'campaign', 'statement'].includes(cap.period)) err(`${p}.cap.period`, 'month|quarter|half|year|campaign|statement');
    }
    if (r.minSpend != null && typeof r.minSpend !== 'number') err(`${p}.minSpend`, '數字或 null');
    if (!Array.isArray(r.requirements)) err(`${p}.requirements`, '必須是陣列（可空）');
    if (typeof r.needRegistration !== 'boolean') err(`${p}.needRegistration`, '必須是布林');
    if (!['all', 'new', 'condition'].includes(r.audience)) err(`${p}.audience`, 'all|new|condition');
    checkDates(r, p);
    checkSource(r.source, `${p}.source`);
  };

  const seen = new Set();
  switch (doc.kind) {
    case 'cards': {
      if (!Array.isArray(doc.cards)) { err('cards', '必須是陣列'); break; }
      const cardIds = new Set();
      doc.cards.forEach((c, i) => {
        const p = `cards[${i}](${c.id})`;
        if (!ID.test(c.id || '')) err(`${p}.id`, 'id 格式錯誤');
        if (cardIds.has(c.id)) err(`${p}.id`, '重複');
        cardIds.add(c.id);
        for (const k of ['issuer', 'name', 'annualFee', 'summary']) if (!isStr(c[k])) err(`${p}.${k}`, '必填');
        if (!isUrl(c.officialUrl)) err(`${p}.officialUrl`, 'https 網址');
        if (!Array.isArray(c.networks)) err(`${p}.networks`, '陣列');
        if (!Array.isArray(c.rewards) || c.rewards.length === 0) err(`${p}.rewards`, '至少一筆');
        (c.rewards || []).forEach((r, j) => checkReward(r, `${p}.rewards[${j}](${r.id})`, seen));
        if (!(c.rewards || []).some((r) => (r.channels || []).includes('cat-general'))) err(`${p}.rewards`, '缺少 cat-general 基本回饋');
      });
      break;
    }
    case 'accounts': {
      if (!Array.isArray(doc.accounts)) { err('accounts', '必須是陣列'); break; }
      doc.accounts.forEach((a, i) => {
        const p = `accounts[${i}](${a.id})`;
        if (!ID.test(a.id || '')) err(`${p}.id`, 'id 格式錯誤');
        for (const k of ['bank', 'name', 'summary']) if (!isStr(a[k])) err(`${p}.${k}`, '必填');
        if (!isUrl(a.officialUrl)) err(`${p}.officialUrl`, 'https 網址');
        if (!Array.isArray(a.tiers) || a.tiers.length === 0) err(`${p}.tiers`, '至少一筆');
        (a.tiers || []).forEach((t, j) => {
          const q = `${p}.tiers[${j}]`;
          if (typeof t.rate !== 'number' || t.rate < 0 || t.rate > 30) err(`${q}.rate`, '0–30 的數字（年利率 %）');
          if (typeof t.from !== 'number') err(`${q}.from`, '數字');
          if (t.upTo !== null && typeof t.upTo !== 'number') err(`${q}.upTo`, '數字或 null');
          if (!['all', 'new', 'condition'].includes(t.audience)) err(`${q}.audience`, 'all|new|condition');
          checkDates(t, q);
          checkSource(t.source, `${q}.source`);
        });
      });
      break;
    }
    case 'payments': {
      if (!Array.isArray(doc.payments)) { err('payments', '必須是陣列'); break; }
      doc.payments.forEach((a, i) => {
        const p = `payments[${i}](${a.id})`;
        if (!ID.test(a.id || '')) err(`${p}.id`, 'id 格式錯誤');
        for (const k of ['name', 'operator', 'summary', 'howItStacks']) if (!isStr(a[k])) err(`${p}.${k}`, '必填');
        if (!['epay', 'wallet', 'stored-value', 'points'].includes(a.type)) err(`${p}.type`, 'epay|wallet|stored-value|points');
        if (!isUrl(a.officialUrl)) err(`${p}.officialUrl`, 'https 網址');
        if (!Array.isArray(a.rewards)) err(`${p}.rewards`, '陣列（可空）');
        (a.rewards || []).forEach((r, j) => checkReward(r, `${p}.rewards[${j}](${r.id})`, seen));
      });
      break;
    }
    case 'merchants': {
      if (!Array.isArray(doc.merchants)) { err('merchants', '必須是陣列'); break; }
      doc.merchants.forEach((m, i) => {
        const p = `merchants[${i}](${m.channelId})`;
        if (!knownIds.has(m.channelId) && !extraIds.has(m.channelId)) err(`${p}.channelId`, '未知通路 id');
        if (!isStr(m.program)) err(`${p}.program`, '必填');
        if (!Array.isArray(m.tips)) err(`${p}.tips`, '陣列');
        (m.tips || []).forEach((t, j) => {
          const q = `${p}.tips[${j}]`;
          if (!isStr(t.text)) err(`${q}.text`, '必填');
          checkDates(t, q);
          checkSource(t.source, `${q}.source`);
        });
        if (!Array.isArray(m.stacking)) err(`${p}.stacking`, '陣列');
      });
      break;
    }
    case 'invest': {
      if (!Array.isArray(doc.items)) { err('items', '必須是陣列'); break; }
      doc.items.forEach((it, i) => {
        const p = `items[${i}](${it.id})`;
        if (!ID.test(it.id || '')) err(`${p}.id`, 'id 格式錯誤');
        if (!['safety', 'deposit', 'tax', 'broker', 'basics'].includes(it.section)) err(`${p}.section`, 'safety|deposit|tax|broker|basics');
        for (const k of ['title', 'body']) if (!isStr(it[k])) err(`${p}.${k}`, '必填');
        if (!Array.isArray(it.facts)) err(`${p}.facts`, '陣列');
        (it.facts || []).forEach((f, j) => {
          const q = `${p}.facts[${j}]`;
          for (const k of ['label', 'value']) if (!isStr(f[k])) err(`${q}.${k}`, '必填');
          if (!isDate(f.asOf)) err(`${q}.asOf`, 'YYYY-MM-DD');
          checkSource(f.source, `${q}.source`);
        });
      });
      break;
    }
    default:
      err('kind', 'cards|accounts|payments|merchants|invest');
  }
  return errors;
}

if (process.argv[1] && process.argv[1].endsWith('validate-research.mjs')) {
  let bad = 0;
  for (const f of process.argv.slice(2)) {
    let doc;
    try { doc = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { console.error(`✗ ${f}: JSON 解析失敗 ${e.message}`); bad++; continue; }
    const errors = validateDoc(doc, f);
    if (errors.length) { bad++; console.error(`✗ ${f}（${errors.length} 個問題）`); for (const e of errors.slice(0, 60)) console.error('  - ' + e); }
    else console.log(`✓ ${f}`);
  }
  process.exit(bad ? 1 : 0);
}
