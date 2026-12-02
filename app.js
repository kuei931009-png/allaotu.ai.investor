'use strict';

/* ====================================================================
   ORBIT — AI 自主投資實驗儀表板
   單一資料來源（data/portfolio.json）+ 單一程式邏輯。
   電腦版與手機版共用同一份 HTML，版面差異全部交給 CSS。
   網站只顯示資料與衍生數字（權重、報酬率、最大回撤），不會編造持股或損益。
   ==================================================================== */

const cfg = window.AI_PORTFOLIO_CONFIG || {};
const $ = (id) => document.getElementById(id);
const TZ = 'Asia/Taipei';
const DAY = 86400000;
const PALETTE = ['#d5fe5d', '#a895ff', '#7cc8ff', '#e9b872', '#ff9fb8', '#5fe0c0', '#c7a6ff', '#f2e27a'];
const CASH_COLOR = '#5a6a72';
const PAGES = ['overview', 'markets', 'holdings', 'trades', 'journal', 'performance', 'data', 'rules'];
const mobileMQ = window.matchMedia('(max-width: 899px)');

const state = { p: null, d: null, raw: '', range: 'all', filter: 'all', market: 'TW', page: '', journalId: null };

/* ---------- 格式化 ---------- */
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const has = (x) => x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x));
const nt = (n) => 'NT$' + Math.round(num(n)).toLocaleString('en-US');
const ntMaybe = (n) => has(n) ? nt(n) : '—';
const sign = (n) => (n > 0 ? '+' : n < 0 ? '−' : '');
const ntSigned = (n) => sign(n) + nt(Math.abs(n));
const pct = (n, d = 2) => num(n).toFixed(d) + '%';
const pctSigned = (n, d = 2) => sign(n) + pct(Math.abs(n), d);
const ddText = (n) => (n === null ? '—' : n < 0 ? '−' + pct(Math.abs(n)) : '0.00%');
const fmt = (n, d = 4) => num(n).toLocaleString('en-US', { maximumFractionDigits: d });
const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');
const safe = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wan = (v) => +(v / 10000).toFixed(2) + '萬';
/* 文字中的網址改為可點擊的短連結（只顯示網站名稱） */
const linkify = (text) => safe(text).replace(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g, (raw) => {
  const url = raw.replace(/[.,;:)\]]+$/, ''), tail = raw.slice(url.length);
  let host = '連結';
  try { host = new URL(url.replace(/&amp;/g, '&')).hostname.replace(/^www\./, ''); } catch { /* 保留預設 */ }
  return `<a class="src-link" href="${url}" target="_blank" rel="noopener noreferrer">${host} ↗</a>${tail}`;
});
const icon = (name, cls = '') => `<svg class="ico ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

/* data-k 綁定：同一個值可同時出現在側邊欄、總覽卡等多處 */
const all = (k) => document.querySelectorAll(`[data-k="${k}"]`);
const bind = (k, text) => all(k).forEach((e) => { e.textContent = text; });
const bindHTML = (k, html) => all(k).forEach((e) => { e.innerHTML = html; });
const bindTone = (k, n) => all(k).forEach((e) => { e.classList.remove('up', 'down'); const t = tone(n); if (t) e.classList.add(t); });
const bindStyle = (k, prop, v) => all(k).forEach((e) => { e.style[prop] = v; });

/* ---------- 日期 ---------- */
const dtFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const dFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const sFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: TZ, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function parseDate(x) { if (!x) return null; const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(x) ? x + 'T00:00:00+08:00' : x); return Number.isNaN(d.valueOf()) ? null : d; }
const ts = (x) => parseDate(x)?.getTime() || 0;
function dateTime(x) { const d = parseDate(x); return d ? dtFmt.format(d) : (x || '—'); }
function dateOnly(x) { const d = parseDate(x); return d ? dFmt.format(d).replace(/\//g, '.') : (x || '—'); }
function shortDT(x) { const d = parseDate(x); return d ? sFmt.format(d) : (x || '—'); }
function relTime(x) {
  const d = parseDate(x); if (!d) return '—';
  const m = Math.round((Date.now() - d.getTime()) / 60000);
  if (m < 1) return '剛剛'; if (m < 60) return `${m} 分鐘前`;
  const h = Math.round(m / 60); if (h < 24) return `${h} 小時前`;
  const days = Math.round(h / 24); if (days < 30) return `${days} 天前`;
  return dateOnly(x);
}

/* ---------- 衍生數據 ---------- */
const tradeTime = (t) => t.filled_at || t.executedAt || t.decision_at || t.time || t.date;
const sideOf = (t) => ['buy', 'sell'].includes(String(t.side || '').toLowerCase()) ? String(t.side).toLowerCase() : 'unknown';
const asList = (x) => (Array.isArray(x) ? x : x ? [x] : []);

function derive(p) {
  const start = num(p.startingCapitalTwd) || 100000;
  const cash = has(p.cashTwd) ? num(p.cashTwd) : null;
  const holdings = (p.holdings || []).filter((h) => num(h.quantity) > 0).map((h) => {
    const qty = num(h.quantity);
    const value = has(h.marketValueTwd) ? num(h.marketValueTwd) : null;
    const pnl = has(h.unrealizedPnlTwd) ? num(h.unrealizedPnlTwd) : null;
    return { ...h, qty, value, pnl, pnlPct: has(h.returnPct) ? num(h.returnPct) : null };
  });
  const invested = has(p.investedTwd) ? num(p.investedTwd) : null;
  const equity = num(p.equityTwd);
  holdings.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  holdings.forEach((h, i) => { h.weight = has(h.weightPct) ? num(h.weightPct) : null; h.color = PALETTE[i % PALETTE.length]; });

  const snaps = (p.snapshots || []).filter((s) => s.date && has(s.equityTwd))
    .map((s) => ({ date: s.date, t: ts(s.date), v: num(s.equityTwd) })).sort((a, b) => a.t - b.t);
  const mdd = has(p.maxDrawdownPct) ? num(p.maxDrawdownPct) : null;

  const trades = (p.trades || []).slice().sort((a, b) => ts(tradeTime(b)) - ts(tradeTime(a)));
  const seen = new Set();
  const journal = (p.journal || []).slice().sort((a, b) => ts(b.time || b.date) - ts(a.time || a.date)).map((j, i) => {
    let id = String(j.id || j.time || j.date || i).replace(/[^\w:.+-]/g, '');
    if (seen.has(id)) id += '-' + i;
    seen.add(id);
    return { ...j, _id: id };
  });

  const startDate = parseDate(p.createdAt) || parseDate('2026-12-01');
  const endDate = parseDate(p.endsAt) || new Date(new Date(startDate).setFullYear(startDate.getFullYear() + 1));
  const totalDays = Math.max(1, Math.round((endDate - startDate) / DAY));
  const dayN = Math.min(totalDays, Math.max(1, Math.floor((Date.now() - startDate) / DAY) + 1));

  return { start, cash, equity, invested, holdings, snaps, mdd, trades, journal,
    gain: has(p.cumulativePnlTwd) ? num(p.cumulativePnlTwd) : null,
    ret: has(p.returnPct) ? num(p.returnPct) : null, startDate, endDate, totalDays, dayN };
}

/* ---------- 共用片段 ---------- */
const ACTIONS = {
  buy: ['買進', 'tag-buy'], sell: ['賣出', 'tag-sell'], hold: ['持有', 'tag-hold'], rebalance: ['再平衡', 'tag-hold'],
  watch: ['觀望', 'tag-skip'], no_trade: ['不交易', 'tag-skip'], skip: ['不交易', 'tag-skip'], review: ['檢查', 'tag-skip'],
};
function actionTag(a) { const [t, c] = ACTIONS[String(a || '').toLowerCase()] || [a ? String(a) : '檢查', 'tag-skip']; return `<span class="tag ${c}">${safe(t)}</span>`; }
const empty = (html, ico = 'journal') => `<div class="empty">${icon(ico)}${html}</div>`;
const confPct = (c) => Math.round(num(c) <= 1 ? num(c) * 100 : num(c));
const symbolsHTML = (list) => (list.length ? `<div class="symbols">${list.map((s) => `<span>${safe(s)}</span>`).join('')}</div>` : '');

/* ====================================================================
   總覽
   ==================================================================== */
const STATUS = {
  awaiting_first_trade: ['等待首次交易', 'is-waiting'],
  active: ['運行中', 'is-live'], running: ['運行中', 'is-live'], tracking: ['運行中', 'is-live'],
  paused: ['暫停中', 'is-waiting'], ended: ['實驗已結束', ''], completed: ['實驗已結束', ''],
};

function renderOverview(p, d) {
  const [label, cls] = STATUS[p.status] || ['運行中', 'is-live'];
  bind('systemState', label);
  all('statusPill').forEach((e) => { e.className = 'status-pill ' + cls; });
  all('statusDot').forEach((e) => { e.className = 'status-dot ' + cls; e.title = label; });
  bind('dataUpdated', p.lastDataUpdateAt ? relTime(p.lastDataUpdateAt) : '尚未估值');

  // 實驗進度
  bind('dayCounter', `第 ${d.dayN} 天`);
  bind('daysLeft', `剩 ${Math.max(0, d.totalDays - d.dayN)} 天`);
  bind('startDate', dFmt.format(d.startDate).replace(/\//g, '.'));
  bind('endDate', dFmt.format(d.endDate).replace(/\//g, '.'));
  bindStyle('dayBar', 'width', (100 * d.dayN) / d.totalDays + '%');
  bind('lastRunShort', p.lastRunAt ? relTime(p.lastRunAt) : '尚未執行');
  bind('nextRun', p.nextReviewAt ? shortDT(p.nextReviewAt) : '—');

  // 主卡
  bind('equity', nt(d.equity));
  $('equityChange').innerHTML = `<span class="delta ${tone(d.gain)}">${d.gain === null ? '累計損益尚無資料' : `${ntSigned(d.gain)}（${d.ret === null ? '—' : pctSigned(d.ret)}）`}</span><span class="since">自 ${safe(dFmt.format(d.startDate).replace(/\//g, '.'))} 起算</span>`;

  // 帳戶概況
  bind('returnPct', d.ret === null ? '—' : pctSigned(d.ret)); bindTone('returnPct', d.ret);
  bind('maxDrawdown', ddText(d.mdd)); bindTone('maxDrawdown', d.mdd);
  bind('cash', ntMaybe(d.cash));
  bind('cashRatio', d.cash === null ? '—' : `佔總資產 ${pct(d.equity ? (100 * d.cash) / d.equity : 0, 1)}`);
  bind('invested', ntMaybe(d.invested));
  bind('holdingsCount', `${d.holdings.length} 檔標的`);
  const realized = num(p.realizedPnlTwd), unrealized = num(p.unrealizedPnlTwd);
  bind('realized', has(p.realizedPnlTwd) ? ntSigned(realized) : '—'); bindTone('realized', realized);
  bind('unrealized', has(p.unrealizedPnlTwd) ? ntSigned(unrealized) : '—'); bindTone('unrealized', unrealized);
  const openOrders = (p.orders || []).filter((o) => ['PROPOSED', 'PENDING', 'PARTIALLY_FILLED'].includes(o.status));
  bind('pendingCount', String(openOrders.length));
  const previous = d.snaps.at(-2), current = d.snaps.at(-1);
  const lastDelta = has(p.todayChangeTwd) ? num(p.todayChangeTwd) : previous && current ? current.v - previous.v : null;
  bind('latestChange', lastDelta === null ? '尚無前一日可比' : ntSigned(lastDelta)); bindTone('latestChange', lastDelta);

  // 目標
  [[110000, '10'], [150000, '50']].forEach(([target, k]) => {
    const ratio = Math.max(0, Math.min(100, (100 * (d.equity - d.start)) / (target - d.start)));
    bindStyle('goal' + k + 'Bar', 'width', ratio + '%');
    bind('goal' + k + 'Pct', `完成 ${Math.round(ratio)}%`);
    bind('goal' + k + 'Text', d.equity >= target ? `已超越目標 ${nt(d.equity - target)}` : `還差 ${nt(target - d.equity)}`);
  });

  bind('dataNote', p.lastDataUpdateAt ? `最後估值 ${dateTime(p.lastDataUpdateAt)}・模擬交易，非投資建議。` : '模擬交易，非投資建議。尚未取得首次市場估值。');

  renderBench(p, d);
  renderAllocation(d);
  renderRecentTrades(d);
  renderLatestDecision(d);
  renderTopPositions(d);
  renderChart();
}

function renderBench(p, d) {
  const rows = [{ name: 'ORBIT', ret: d.ret, self: true },
    ...(p.benchmarks || []).filter((b) => has(b.returnPct) && b.provider && /^https:\/\//.test(b.source_url || '') && b.asOf).map((b) => ({ name: b.name || '基準', ret: num(b.returnPct) }))];
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.ret ?? 0)));
  $('benchList').innerHTML = rows.map((r) => {
    const w = (50 * Math.abs(r.ret ?? 0)) / max;
    const pos = r.ret >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`;
    return `<div class="bench-row${r.self ? ' self' : ''}"><span class="b-name">${safe(r.name)}</span><div class="b-track"><i class="b-fill" style="${r.ret === null ? '' : pos}"></i></div><span class="b-val num ${tone(r.ret)}">${r.ret === null ? '—' : pctSigned(r.ret)}</span></div>`;
  }).join('') + (rows.length === 1 ? '<p class="bench-note">尚無同期基準資料（如 0050、VT）。</p>' : `<p class="bench-note">${rows.slice(1).map((r) => safe(r.name)).join('、')} 是對照基準，不是持股：代表實驗開始時買進並一直持有的報酬。</p>`);
}

function renderAllocation(d) {
  if (d.cash === null || d.invested === null || d.holdings.some((h) => h.value === null) || Math.abs(d.equity - d.cash - d.invested) > 0.01) {
    bind('allocationPct', '—'); bindHTML('allocLegend', '<li>配置資料不足</li>'); bindHTML('stackBar', '');
    bindStyle('donut', 'background', `conic-gradient(${CASH_COLOR} 0 100%)`); return;
  }
  const groups = [
    { market: 'TW', name: '台灣市場', color: PALETTE[0] },
    { market: 'US', name: '美國市場', color: PALETTE[1] },
    { market: 'GOLD', name: '黃金商品', color: PALETTE[2] },
    { market: 'GLOBAL', name: '全球與其他', color: PALETTE[3] },
  ];
  const items = [...groups.map((g) => ({ ...g, value: d.holdings.filter((h) => h.market === g.market).reduce((sum, h) => sum + h.value, 0) })).filter((g) => g.value > 0),
    { name: '現金', value: d.cash, color: CASH_COLOR }];
  const total = d.invested + d.cash;
  const share = (v) => (total ? (100 * v) / total : 0);
  let acc = 0;
  const segs = items.map((it) => { const a = acc; acc += share(it.value); return `${it.color} ${a}% ${acc}%`; });
  bindStyle('donut', 'background', total ? `conic-gradient(${segs.join(',')})` : `conic-gradient(${CASH_COLOR} 0 100%)`);
  bind('allocationPct', pct(share(d.invested), 1));
  bindHTML('allocLegend', items.map((it) =>
    `<li><button type="button" class="alloc-item" data-alloc-name="${safe(it.name)}" data-alloc-pct="${pct(share(it.value), 1)}" aria-label="${safe(it.name)}，佔總資產 ${pct(share(it.value), 1)}"><i class="swatch" style="background:${it.color}"></i><span class="name">${safe(it.name)}</span><span class="pct num">${pct(share(it.value), 1)}</span></button></li>`).join(''));
  bindHTML('stackBar', items.filter((it) => it.value > 0).map((it) =>
    `<i style="width:${share(it.value)}%;background:${it.color}" title="${safe(it.name)} ${pct(share(it.value), 1)}"></i>`).join(''));
}

function renderRecentTrades(d) {
  const filled = d.trades.filter((t) => t.status === 'FILLED_SIMULATED' || t.status === 'PARTIALLY_FILLED');
  $('recentTrades').innerHTML = filled.length ? filled.slice(0, 5).map((t) => `
    <div class="row row-trade">
      ${actionTag(sideOf(t))}
      <div class="row-main"><strong>${safe(t.symbol || '—')}</strong> <small>${safe(t.name || '')}${t.name ? ' · ' : ''}${fmt(t.filled_quantity ?? t.quantity)} 股 @ ${fmt(t.fill_price ?? t.price)} ${safe(t.currency || '')}</small></div>
      <div class="row-end"><small>${safe(relTime(tradeTime(t)))}</small></div>
    </div>`).join('') : empty('還沒有任何模擬交易。<br>AI 第一次下單後會出現在這裡。', 'trades');
}

function renderLatestDecision(d) {
  const j = d.journal[0];
  const prev = d.journal.slice(1, 4);
  $('latestDecisionPrev').innerHTML = prev.length ? `<h4>先前判斷</h4>${prev.map((x) => `
    <a href="#journal/${encodeURIComponent(x._id)}">${actionTag(x.action)}<span>${safe(x.title || '自主投資檢查')}　${safe(x.summary || x.reason || '')}</span><time>${safe(relTime(x.time || x.date))}</time></a>`).join('')}` : '';
  $('latestDecisionPrev').hidden = !prev.length;
  $('latestDecision').innerHTML = j ? `
    <div class="ai">
      <div class="ai-head">${actionTag(j.action)}<h3>${safe(j.title || '自主投資檢查')}</h3><time>${safe(relTime(j.time || j.date))}</time></div>
      <p class="ai-quote">${safe(j.summary || j.reason || '')}</p>
      <div class="ai-foot">
        ${symbolsHTML(asList(j.symbols))}
        ${has(j.confidence) ? `<span class="conf">信心度<span class="bar"><span class="bar-fill" style="width:${confPct(j.confidence)}%"></span></span><b>${confPct(j.confidence)}%</b></span>` : ''}
        <a class="text-link ai-more" href="#journal/${encodeURIComponent(j._id)}">看完整推理${icon('arrow', 'ico-sm')}</a>
      </div>
    </div>` : empty('尚未開始市場決策。<br>每次檢查的判斷理由（包含選擇不交易）都會記錄下來。');
}

function renderTopPositions(d) {
  const maxW = Math.max(1, ...d.holdings.map((h) => h.weight ?? 0));
  $('topPositions').innerHTML = d.holdings.length ? d.holdings.slice(0, 6).map((h) => `
    <div class="row row-pos">
      <div class="row-main"><strong>${safe(h.symbol || h.name || '')}</strong><small>${safe(h.symbol ? h.name || h.market || '' : h.market || '')}</small></div>
      <div class="w-bar"><span class="bar"><span class="bar-fill" style="width:${(100 * (h.weight ?? 0)) / maxW}%;background:${h.color}"></span></span><span class="num">${h.weight === null ? '—' : pct(h.weight, 1)}</span></div>
      <div class="row-end"><strong class="num">${ntMaybe(h.value)}</strong></div>
      <span class="pnl num ${tone(h.pnl)}">${h.pnlPct !== null ? pctSigned(h.pnlPct) : '—'}</span>
    </div>`).join('') : empty('目前全部持有現金，尚未建立部位。', 'holdings');
}

/* ---------- 績效圖（電腦與手機共用，依容器尺寸繪製） ---------- */
function renderChart() {
  ['performanceChart', 'performanceChartDetail'].forEach((id) => renderChartIn($(id)));
}
function renderChartIn(el) {
  const d = state.d;
  if (!d || !el || !el.offsetParent) return;
  let rows = d.snaps;
  if (!rows.length) { el.tabIndex = -1; el.innerHTML = '<div class="chart-empty">尚無績效歷史資料</div>'; bind('chartFoot', '—'); return; }
  if (state.range !== 'all') {
    const last = rows[rows.length - 1].t, days = Number(state.range);
    const f = rows.filter((r) => last - r.t <= days * DAY);
    if (f.length) rows = f;
  }
  if (el.id === 'performanceChart' && rows.length === 1) {
    el.tabIndex = -1;
    el.setAttribute('aria-label', '目前只有 1 筆每日快照，累積兩天以上才會顯示走勢');
    el.classList.add('is-single');
    el.innerHTML = '<div class="chart-empty">目前只有 1 筆每日快照 · 累積兩天以上才會顯示走勢</div>';
    $('chartBenchmarkLegend').hidden = true;
    bind('chartFoot', `快照日期 ${dateOnly(rows[0].date)}`);
    return;
  }
  el.classList.remove('is-single');
  el.tabIndex = 0;

  const W = Math.max(260, el.clientWidth), H = Math.max(160, el.clientHeight);
  const L = W < 500 ? 42 : 52, R = 10, T = 12, B = 26;
  const tStart = rows[0].t, tEnd = rows.at(-1).t;
  const rawBench = (Array.isArray(state.p?.benchmarkSnapshots) ? state.p.benchmarkSnapshots : []).filter((s) => s.name && s.date && has(s.equityTwd) && s.provider && /^https:\/\//.test(s.source_url || '') && ts(s.date) >= tStart && ts(s.date) <= tEnd);
  const benchNames = [...new Set(rawBench.map((s) => s.name))].slice(0, 2);
  const bench = benchNames.map((name, i) => ({ name, color: [PALETTE[1], PALETTE[2]][i], sourceUrl: rawBench.find((s) => s.name === name).source_url, points: rawBench.filter((s) => s.name === name).map((s) => ({ t: ts(s.date), date: s.date, v: num(s.equityTwd) })).sort((a, b) => a.t - b.t) })).filter((s) => s.points.length > 1);
  const vals = rows.map((r) => r.v).concat(d.start, ...bench.flatMap((s) => s.points.map((point) => point.v)));
  const vmin = Math.min(...vals), vmax = Math.max(...vals);
  const span = Math.max(vmax - vmin, d.start * 0.03);
  const rawStep = span / 3, mag = 10 ** Math.floor(Math.log10(rawStep));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rawStep);
  const lo = Math.floor((vmin - span * 0.1) / step) * step;
  let hi = lo + step * 3;
  while (hi < vmax + span * 0.05) hi += step;
  const ticks = Math.round((hi - lo) / step);

  const t0 = rows[0].t, t1 = rows[rows.length - 1].t;
  const x = (t) => (t1 === t0 ? (L + W - R) / 2 : L + ((W - L - R) * (t - t0)) / (t1 - t0));
  const y = (v) => T + ((H - T - B) * (hi - v)) / (hi - lo);
  const pts = rows.map((r) => [x(r.t), y(r.v)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join('');
  const benchPaths = bench.map((series) => `<path class="benchmark-line" stroke="${series.color}" d="${series.points.map((point, i) => `${i ? 'L' : 'M'}${x(point.t).toFixed(1)},${y(point.v).toFixed(1)}`).join('')}"/>`).join('');
  const markers = d.trades.filter((trade) => FILLED.has(trade.status)).flatMap((trade) => {
    const index = rows.findIndex((row) => dateOnly(row.date) === dateOnly(trade.filled_at));
    return index < 0 ? [] : [`<circle class="trade-marker-${sideOf(trade) === 'sell' ? 'sell' : 'buy'}" cx="${pts[index][0]}" cy="${pts[index][1]}" r="5"><title>${safe(sideOf(trade) === 'sell' ? '賣出' : '買進')} ${safe(trade.symbol || '')} · ${safe(dateOnly(trade.filled_at))}</title></circle>`];
  }).join('');
  const area = pts.length > 1 ? `${line}L${pts[pts.length - 1][0].toFixed(1)},${H - B}L${pts[0][0].toFixed(1)},${H - B}Z` : '';
  const grid = Array.from({ length: ticks + 1 }, (_, i) => {
    const v = hi - step * i, yy = T + ((H - T - B) * i) / ticks;
    return `<line class="grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text class="axis" x="${L - 8}" y="${yy + 4}" text-anchor="end">${wan(v)}</text>`;
  }).join('');
  const xLabels = rows.length > 1
    ? `<text class="axis" x="${L}" y="${H - 5}">${safe(dateOnly(rows[0].date))}</text><text class="axis" x="${W - R}" y="${H - 5}" text-anchor="end">${safe(dateOnly(rows[rows.length - 1].date))}</text>`
    : `<text class="axis" x="${pts[0][0]}" y="${H - 5}" text-anchor="middle">${safe(dateOnly(rows[0].date))}</text>`;

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
    <defs><linearGradient id="areaFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#d5fe5d" stop-opacity=".22"/><stop offset="1" stop-color="#d5fe5d" stop-opacity="0"/></linearGradient></defs>
    ${grid}
    <line class="base" x1="${L}" x2="${W - R}" y1="${y(d.start)}" y2="${y(d.start)}"/>
    ${area ? `<path d="${area}" fill="url(#areaFill)"/>` : ''}
    ${benchPaths}
    ${pts.length > 1 ? `<path class="line" d="${line}"/>` : ''}
    ${pts.length <= 40 ? pts.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="${pts.length === 1 ? 5 : 3}" fill="#d5fe5d"/>`).join('') : ''}
    ${markers}
    ${xLabels}
    <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
    <circle class="hover-dot" r="5" fill="#d5fe5d" stroke="#111718" stroke-width="2" visibility="hidden"/>
  </svg><div class="chart-tip"></div>`;
  bind('chartFoot', rows.length === 1 ? '目前只有起始日資料' : `${rows.length} 筆每日快照`);
  $('chartBenchmarkLegend').hidden = !bench.length;
  bind('benchmarkName', bench.map((s) => s.name).join('、'));
  $('detailBenchmarkLegend').hidden = !bench.length;
  $('detailBenchmarkLegend').innerHTML = bench.length ? `對照基準：${bench.map((s) => `${safe(s.name)}（${evidenceLink(s.sourceUrl)}）`).join('、')} · 已發布的同期資產等值快照` : '';

  const svg = el.querySelector('svg'), tip = el.querySelector('.chart-tip'), cross = svg.querySelector('.cross'), dot = svg.querySelector('.hover-dot');
  let currentIndex = rows.length - 1;
  const showPoint = (best) => {
    currentIndex = best;
    const rect = svg.getBoundingClientRect();
    const [px, py] = pts[best], r = rows[best], g = r.v - d.start;
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
    const comparisons = bench.map((series) => { const point = series.points.find((p) => dateOnly(p.date) === dateOnly(r.date)); return point ? `<span>${safe(series.name)} ${nt(point.v)}</span>` : ''; }).join('');
    const tradeNotes = d.trades.filter((trade) => FILLED.has(trade.status) && dateOnly(trade.filled_at) === dateOnly(r.date)).map((trade) => `<span>${safe(sideOf(trade) === 'sell' ? '賣出' : '買進')} ${safe(trade.symbol || '')}</span>`).join('');
    tip.innerHTML = `<span>${safe(dateOnly(r.date))}</span><b class="num">${nt(r.v)}</b><span class="${tone(g)}">${pctSigned((100 * g) / d.start)}</span>${comparisons}${tradeNotes}`;
    tip.style.left = Math.min(rect.width - 64, Math.max(64, (px / W) * rect.width)) + 'px';
    tip.style.top = Math.max(-8, (py / H) * rect.height - 72) + 'px';
    tip.classList.add('show');
    el.setAttribute('aria-label', `${dateOnly(r.date)}，總資產 ${nt(r.v)}。使用左右方向鍵檢視快照`);
  };
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const mx = ((ev.clientX - rect.left) / rect.width) * W;
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p[0] - mx) < Math.abs(pts[best][0] - mx)) best = i; });
    showPoint(best);
  };
  const leave = () => { tip.classList.remove('show'); cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', leave);
  el.onfocus = () => showPoint(currentIndex);
  el.onblur = leave;
  el.onkeydown = (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    showPoint(Math.max(0, Math.min(rows.length - 1, currentIndex + (event.key === 'ArrowRight' ? 1 : -1))));
  };
}

/* ---------- 市場、績效與資料來源：只讀已發布資料 ---------- */
const MARKET_NAMES = { TW: '台灣市場', US: '美國市場', GOLD: '黃金', GLOBAL: '全球與其他市場' };
function renderMarkets(p, d) {
  const market = state.market;
  $('marketTitle').textContent = MARKET_NAMES[market];
  document.querySelectorAll('[data-market]').forEach((b) => b.classList.toggle('active', b.dataset.market === market));
  const source = (p.dataSources || []).find((s) => s.market === market);
  $('marketConnection').textContent = source?.status === 'connected' ? '已連線' : '未連線';
  const marketView = (p.marketViews || {})[market];
  const verifiedView = marketView?.source_url && /^https:\/\//.test(marketView.source_url) && Number.isFinite(Date.parse(marketView.asOf)) && Date.parse(marketView.asOf) <= Date.now();
  $('marketOverview').innerHTML = `<div class="market-facts"><div><span>指數／市場概況</span><strong>${safe(verifiedView ? marketView.overview || '資料不足' : '資料不足')}</strong></div><div><span>資料時間</span><strong>${safe(verifiedView ? dateTime(marketView.asOf) : '尚無資料')}</strong></div><div><span>市場狀態</span><strong>${safe(verifiedView ? marketView.marketStatus || '未提供' : '未提供')}</strong></div></div><p class="data-caption">${market === 'GOLD' ? '本區只顯示已明確標示商品類型與報價來源的黃金曝險標的。' : '沒有來源與時間的市場敘述會顯示為資料不足。'}${verifiedView ? ` ${evidenceLink(marketView.source_url)}` : ''}</p>`;
  const holdings = d.holdings.filter((h) => h.market === market);
  $('marketHoldings').innerHTML = holdings.length ? holdings.map((h) => `<div class="row"><div class="row-main"><strong>${safe(h.symbol || '—')}</strong><small>${safe(h.name || '')} · ${safe(h.assetClass || '類別未提供')}</small></div><div class="row-end"><strong>${ntMaybe(h.value)}</strong><small>${safe(h.quoteTimestamp ? dateTime(h.quoteTimestamp) : '報價時間未提供')}${h.quoteStale ? ' · 可能過期' : ''}</small></div></div>`).join('') : empty('目前沒有此市場的持倉。', 'holdings');
  const decision = d.journal.find((j) => j.market === market);
  $('marketDecision').innerHTML = decision ? `<a class="market-decision" href="#journal/${encodeURIComponent(decision._id)}">${actionTag(decision.action)}<strong>${safe(decision.title || '市場檢查')}</strong><p>${safe(decision.summary || '資料不足')}</p><small>${safe(dateTime(decision.time || decision.date))}</small></a>` : empty('尚無此市場的 AI 檢查紀錄；策略觀點目前為「資料不足」。');
  const records = [...d.trades, ...(p.orders || [])].filter((t) => t.market === market).slice(0, 3);
  $('marketTrades').innerHTML = records.length ? records.map((t) => `<div class="row row-trade">${actionTag(sideOf(t))}<div class="row-main"><strong>${safe(t.symbol || '—')}</strong><small>${safe(tradeStatus(t))}</small></div><div class="row-end"><small>${safe(shortDT(tradeTime(t)))}</small></div></div>`).join('') : empty('目前沒有此市場的交易或待處理委託。', 'trades');
}

function renderPerformance(p, d) {
  $('performanceSummary').innerHTML = `<div><span>目前總資產</span><strong class="num">${nt(d.equity)}</strong></div><div><span>累計報酬</span><strong class="num ${tone(d.ret)}">${d.ret === null ? '—' : pctSigned(d.ret)}</strong></div><div><span>最大回撤</span><strong class="num ${tone(d.mdd)}">${ddText(d.mdd)}</strong></div><div><span>快照數</span><strong class="num">${d.snaps.length}</strong></div>`;
  $('performanceRangeNote').textContent = state.range === 'all' ? '全部' : `${state.range} 天`;
  $('performanceSource').textContent = d.snaps.length === 1 ? '目前只有 1 筆每日快照，尚不能計算日、週、月區間績效或回撤曲線。' : `依 ${d.snaps.length} 筆已保存資產快照繪製；最後快照 ${dateOnly(d.snaps.at(-1).date)}。`;
  const periods = p.periodReturns || {};
  $('periodPerformance').innerHTML = `<div class="market-facts"><div><span>今日</span><strong>${has(periods.day) ? pctSigned(periods.day) : '—'}</strong></div><div><span>每週</span><strong>${has(periods.week) ? pctSigned(periods.week) : '—'}</strong></div><div><span>每月</span><strong>${has(periods.month) ? pctSigned(periods.month) : '—'}</strong></div><div><span>回撤曲線</span><strong>${Array.isArray(p.drawdownSnapshots) && p.drawdownSnapshots.length > 1 ? '已有快照' : '資料不足'}</strong></div></div><p class="data-caption">區間報酬與回撤須由發布流程產生，不能以單一快照推估。</p>`;
  const drawdown = (p.drawdownSnapshots || []).filter((s) => s.date && has(s.drawdownPct));
  if (drawdown.length > 1) {
    const low = Math.min(-0.01, ...drawdown.map((s) => num(s.drawdownPct)));
    const path = drawdown.map((s, i) => `${i ? 'L' : 'M'}${(i * 360 / (drawdown.length - 1)).toFixed(1)},${(8 + 72 * (0 - num(s.drawdownPct)) / (0 - low)).toFixed(1)}`).join('');
    $('periodPerformance').innerHTML += `<div class="mini-chart" role="img" aria-label="已保存快照的回撤曲線"><svg viewBox="0 0 360 90"><line x1="0" x2="360" y1="8" y2="8" stroke="#66766c" stroke-dasharray="4 4"/><path d="${path}"/></svg></div>`;
  }
  const exposure = (p.currencyExposure || []).map((x) => `${safe(x.currency)} ${has(x.pct) ? pct(x.pct, 1) : '—'}`).join(' · ');
  const cashRatios = p.cashRatioSnapshots || [];
  const cashTrend = cashRatios.length > 1 ? `${pct(cashRatios[0].cashPct, 1)} → ${pct(cashRatios.at(-1).cashPct, 1)}` : cashRatios.length ? `${pct(cashRatios[0].cashPct, 1)}（起始）` : '資料不足';
  const marketPnl = Object.entries(p.marketPnlTwd || {}).map(([market, value]) => `${safe(MARKET_NAMES[market] || market)} ${ntSigned(value)}`).join(' · ');
  $('performanceCosts').innerHTML = `<div class="market-facts"><div><span>累計手續費與稅費</span><strong>${ntMaybe(p.totalFeesTwd)}</strong></div><div><span>累計換匯成本</span><strong>${ntMaybe(p.totalFxCostTwd)}</strong></div><div><span>幣別曝險</span><strong>${exposure || '資料不足'}</strong></div><div><span>匯率損益影響</span><strong>${ntMaybe(p.fxImpactTwd)}</strong></div><div><span>現金比重變化</span><strong>${cashTrend}</strong></div><div><span>市場損益貢獻</span><strong>${marketPnl || '資料不足'}</strong></div></div><p class="data-caption">0050、VT 對照僅在提供同期可核實基準資料時顯示。</p>`;
  renderChart();
}

function renderDataCenter(p) {
  const sources = p.dataSources || [];
  const connected = sources.filter((s) => s.status === 'connected').length;
  $('dataStatus').innerHTML = `<div><span>已連線來源</span><strong class="num">${connected} / ${sources.length}</strong></div><div><span>帳戶資料發布</span><strong>${safe(p.lastDataUpdateAt ? dateTime(p.lastDataUpdateAt) : '尚未更新')}</strong></div><div><span>決策同步</span><strong>ChatGPT 自動寫入（驗證中）</strong></div><div><span>交易帳本</span><strong>${safe(p.ledgerVersion || '尚未匯入')}</strong></div>`;
  const sc = p.scheduleCheck;
  const awaiting = (sc?.missing || []).filter((m) => m.status === 'awaiting'), missed = (sc?.missing || []).filter((m) => m.status === 'missed');
  $('scheduleCheck').innerHTML = sc ? `<strong>排程檢查</strong>（${safe(dateTime(sc.checkedAt))}）：應有 ${sc.expected} 個時段，已收到 ${sc.recorded} 個。`
    + (awaiting.length ? `<br>⚠️ 尚未收到：${awaiting.map((m) => `${safe(m.slot)} ${safe(m.market)}`).join('、')}（可補登）` : '')
    + (missed.length ? `<br>未執行（已無法補登）：${missed.map((m) => `${safe(m.slot)} ${safe(m.market)}`).join('、')}` : '')
    + (!awaiting.length && !missed.length ? ' 全部正常。' : '') : '尚未執行排程檢查。';
  $('scheduleCheck').classList.toggle('warn', awaiting.length > 0);
  const notes = p.lastRunNotes || [];
  $('runNotes').hidden = !notes.length;
  $('runNotes').innerHTML = notes.length ? `<strong>最近一次處理的提示</strong><ul>${notes.map((n) => `<li>${safe(n)}</li>`).join('')}</ul>` : '';
  $('sourceList').innerHTML = sources.length ? sources.map((s) => {
    const age = s.last_updated_at ? Date.now() - ts(s.last_updated_at) : null;
    const freshness = age === null ? '未提供' : age > 24 * DAY / 24 ? '可能過期' : '24 小時內';
    return `<div class="source-row"><div><strong>${safe(s.name || '未命名來源')}</strong><small>${safe(MARKET_NAMES[s.market] || s.market || '外匯')}</small></div><div><span>連線</span><b>${s.status === 'connected' ? '已連線' : '未連線'}</b></div><div><span>資料類型</span><b>${safe({ close: '收盤價', reference: '參考匯率', unavailable: '無資料', delayed: '延遲行情', realtime: '即時' }[s.delay_status] || s.delay_status || '未提供')}</b></div><div><span>報價／更新時間</span><b>${safe(s.quote_timestamp ? dateTime(s.quote_timestamp) : s.last_updated_at ? dateTime(s.last_updated_at) : '尚無資料')}</b></div><div><span>新鮮度／休市</span><b>${safe(freshness)} · ${safe(s.market_status || '未提供')}</b></div><div><span>授權</span><b>${safe(s.license_status || '未確認')}</b></div><div>${evidenceLink(s.url)}</div></div>`;
  }).join('') : empty('尚未設定任何行情來源。');
}

function renderRules(p) {
  const r = p.rules || {};
  $('rulesVersion').innerHTML = `<div class="market-facts"><div><span>目前版本</span><strong>${safe(r.version || '未提供')}</strong></div><div><span>生效時間</span><strong>${safe(r.effectiveAt ? dateTime(r.effectiveAt) : '未提供')}</strong></div><div><span>單一標的上限</span><strong>${has(r.maxPositionPct) ? pct(r.maxPositionPct, 0) : '未設定'}</strong></div><div><span>最低現金比例</span><strong>${has(r.minCashPct) ? pct(r.minCashPct, 0) : '尚未設定'}</strong></div><div><span>交易費率假設</span><strong>${safe(r.feeSchedule || '未設定')}</strong></div><div><span>模擬成交規則</span><strong>${safe(r.fillPolicy || '未提供')}</strong></div></div><p class="data-caption">歷史版本：${(p.rulesHistory || []).map((v) => `${safe(v.version)}（${safe(v.effectiveAt ? dateTime(v.effectiveAt) : '時間未提供')}）`).join('、') || '尚無紀錄'}。規則變更須新增版本與生效時間；已完成的交易只能追加更正事件。</p>`;
}

/* ====================================================================
   持股明細：同一份資料 → 電腦表格 + 手機可展開清單
   ==================================================================== */
function renderHoldings(p, d) {
  const unreal = num(p.unrealizedPnlTwd);
  $('holdingsSummary').innerHTML = `
    <div><span>持股市值</span><strong class="num">${ntMaybe(d.invested)}</strong></div>
    <div><span>未實現損益</span><strong class="num ${tone(unreal)}">${has(p.unrealizedPnlTwd) ? ntSigned(unreal) : '—'}</strong></div>
    <div><span>持有檔數</span><strong class="num">${d.holdings.length}</strong></div>
    <div><span>現金比重</span><strong class="num">${d.cash === null ? '—' : pct(d.equity ? (100 * d.cash) / d.equity : 0, 1)}</strong></div>`;
  bind('holdingsCountPill', `${d.holdings.length} 檔`);

  const search = ($('holdingSearch')?.value || '').trim().toLowerCase();
  const market = $('holdingMarket')?.value || 'all';
  const sort = $('holdingSort')?.value || 'value';
  const selected = d.holdings.filter((h) => (market === 'all' || h.market === market) &&
    (!search || `${h.symbol || ''} ${h.name || ''}`.toLowerCase().includes(search)));
  selected.sort((a, b) => sort === 'symbol' ? String(a.symbol).localeCompare(String(b.symbol)) : sort === 'pnl' ? (b.pnl ?? -Infinity) - (a.pnl ?? -Infinity) : (b.value ?? -Infinity) - (a.value ?? -Infinity));
  const view = selected.map((h) => {
    const cur = h.currency ? ' ' + h.currency : '';
    const cost = h.avgCost ?? h.costPerShare, last = h.lastPrice ?? h.lastPriceTwd ?? h.priceTwd;
    return { h, sym: h.symbol || h.name || '', sub: h.symbol ? h.name || '' : '', cost: has(cost) ? fmt(cost) + cur : '—', last: has(last) ? fmt(last) + cur : '—',
      pnl: h.pnl === null ? '—' : ntSigned(h.pnl), pnlPct: h.pnlPct === null ? '—' : pctSigned(h.pnlPct) };
  });
  const none = d.holdings.length ? '沒有符合篩選條件的部位。' : '目前全部持有現金，尚未建立任何部位。';

  $('holdingsBody').innerHTML = view.length ? view.map((v) => `<tr>
      <td><strong>${safe(v.sym)}</strong>${v.sub ? `<small>${safe(v.sub)}</small>` : ''}<small>${safe(v.h.exchange || '交易所未提供')}</small></td>
      <td>${safe(v.h.market || '—')}<small>${safe(v.h.assetClass || '類別未提供')}</small></td>
      <td class="r num">${fmt(v.h.qty)}</td>
      <td class="r num">${safe(v.cost)}</td>
      <td class="r num">${safe(v.last)}<small>${safe(v.h.quoteTimestamp ? dateTime(v.h.quoteTimestamp) : '報價時間未提供')}${v.h.quoteStale ? ' · 可能過期' : ''}</small></td>
      <td class="r num">${ntMaybe(v.h.value)}</td>
      <td class="r num">${v.h.weight === null ? '—' : pct(v.h.weight, 1)}</td>
      <td class="r num ${tone(v.h.pnl)}">${v.pnl}</td>
      <td class="r num ${tone(v.h.pnl)}">${v.pnlPct}</td><td><details class="inline-detail"><summary>查看</summary><p>${safe(v.h.lastAssessment || '尚無 AI 評估紀錄')}</p><p>報價來源：${safe(v.h.quoteProvider || '未提供')} · ${evidenceLink(v.h.quoteSourceUrl)}</p></details></td></tr>`).join('')
    : `<tr><td class="empty" colspan="10">${none}</td></tr>`;

  $('holdingsList').innerHTML = view.length ? view.map((v) => `
    <details class="m-row">
      <summary>
        <div class="m-main"><strong>${safe(v.sym)}</strong><small>${safe(v.sub || v.h.market || '')} · 權重 ${v.h.weight === null ? '—' : pct(v.h.weight, 1)}</small></div>
        <div class="m-end"><strong class="num">${ntMaybe(v.h.value)}</strong><small class="num ${tone(v.h.pnl)}">${v.pnlPct}</small></div>
        ${icon('chev')}
      </summary>
      <div class="m-more">
        <div><span>數量</span><b class="num">${fmt(v.h.qty)}</b></div>
        <div><span>市場</span><b>${safe(v.h.market || '—')}</b></div>
        <div><span>類別／交易所</span><b>${safe(v.h.assetClass || '—')} · ${safe(v.h.exchange || '—')}</b></div>
        <div><span>平均成本</span><b class="num">${safe(v.cost)}</b></div>
        <div><span>最新價</span><b class="num">${safe(v.last)}</b></div>
        <div><span>未實現損益</span><b class="num ${tone(v.h.pnl)}">${v.pnl}</b></div>
        <div><span>權重</span><b class="num">${v.h.weight === null ? '—' : pct(v.h.weight, 1)}</b></div>
        <div><span>報價時間</span><b>${safe(v.h.quoteTimestamp ? dateTime(v.h.quoteTimestamp) : '—')}${v.h.quoteStale ? ' · 可能過期' : ''}</b></div>
        <div><span>報價來源</span><b>${safe(v.h.quoteProvider || '—')} · ${evidenceLink(v.h.quoteSourceUrl)}</b></div>
        <div class="full"><span>AI 最後評估</span><p>${safe(v.h.lastAssessment || '尚無紀錄')}</p></div>
      </div>
    </details>`).join('') : empty(none, 'holdings');
}

/* ====================================================================
   交易紀錄
   ==================================================================== */
const FILLED = new Set(['FILLED_SIMULATED', 'PARTIALLY_FILLED']);
const tradeStatus = (t) => ({ PROPOSED: '提案', PENDING: '待成交', FILLED_SIMULATED: '模擬成交', PARTIALLY_FILLED: '部分成交', EXPIRED: '已過期', CANCELLED: '已取消', REJECTED: '已拒絕' }[t.status] || '狀態未驗證');
const evidenceLink = (url) => /^https:\/\/[^\s]+$/i.test(url || '') ? `<a href="${safe(url)}" target="_blank" rel="noopener noreferrer">來源連結 ↗</a>` : '來源網址未提供';
function tradeEvidence(t) {
  const values = [['交易 ID', t.id], ['決策 ID', t.decision_id], ['排程', dateTime(t.scheduled_at)], ['實際啟動', dateTime(t.started_at)],
    ['研究參考價', dateTime(t.quote_timestamp)], ['決策時段', dateTime(t.decision_at)], ['建立委託', dateTime(t.order_created_at)], ['官方收盤（成交價）', dateTime(t.filled_at)], ['成交確認', t.filled_at ? dateTime(t.at) : null],
    ['報價供應商', t.provider], ['報價時間', dateTime(t.fill_quote_timestamp)], ['成交證據 ID', t.evidence_id],
    ['交易後原幣現金', has(t.cash_after_currency) ? `${fmt(t.cash_after_currency)} ${t.currency || ''}` : null],
    ['交易後 TWD 現金', has(t.cash_after_twd) ? nt(t.cash_after_twd) : null], ['交易後持倉', t.position_after_quantity],
    ['買賣理由', t.reason]];
  return `<div class="evidence-grid">${values.map(([k, v]) => `<div><span>${k}</span><b>${safe(v === null || v === undefined || v === '' ? '—' : v)}</b></div>`).join('')}</div><p>${evidenceLink(t.source_url)}</p>`;
}
function renderTrades(p, d) {
  const allRecords = [...d.trades, ...(p.orders || []).filter((o) => !FILLED.has(o.status))].sort((a, b) => ts(tradeTime(b)) - ts(tradeTime(a)));
  const filled = allRecords.filter((t) => FILLED.has(t.status));
  const buys = filled.filter((t) => sideOf(t) === 'buy').length;
  const fees = filled.reduce((s, t) => s + num(t.feesTwd ?? t.feeTwd) + num(t.taxesTwd) + num(t.fxCostTwd), 0);
  $('tradesSummary').innerHTML = `
    <div><span>已驗證成交</span><strong class="num">${filled.length}</strong></div>
    <div><span>買進</span><strong class="num">${buys}</strong></div>
    <div><span>待處理委託</span><strong class="num">${allRecords.filter((t) => ['PROPOSED', 'PENDING', 'PARTIALLY_FILLED'].includes(t.status)).length}</strong></div>
    <div><span>累計交易成本</span><strong class="num">${nt(fees)}</strong></div>`;

  const rows = allRecords.filter((t) => state.filter === 'all' || sideOf(t) === state.filter);
  const fillQty = (t) => t.filled_quantity ?? t.quantity;
  const fillPrice = (t) => t.fill_price ?? t.price;
  const amount = (t) => FILLED.has(t.status) && has(t.amount) ? `${fmt(t.amount, 2)} ${t.currency || ''}` : '—';
  const none = state.filter === 'all' ? '目前還沒有模擬成交紀錄。' : '沒有符合條件的交易。';

  $('tradesBody').innerHTML = rows.length ? rows.map((t) => `<tr>
      <td class="num">${safe(dateTime(t.decision_at || tradeTime(t)))}<small>成交 ${safe(t.filled_at ? dateTime(t.filled_at) : '—')}</small></td>
      <td><strong>${safe(t.symbol || '—')}</strong>${t.name ? `<small>${safe(t.name)}</small>` : ''}</td>
      <td>${actionTag(sideOf(t))}<small>${safe(tradeStatus(t))}</small></td>
      <td class="r num">${has(t.planned_quantity) ? fmt(t.planned_quantity) : '—'} / ${FILLED.has(t.status) && has(fillQty(t)) ? fmt(fillQty(t)) : '—'}</td>
      <td class="r num">${has(t.limit_price) ? fmt(t.limit_price) : '—'} / ${FILLED.has(t.status) && has(fillPrice(t)) ? fmt(fillPrice(t)) : '—'} ${safe(t.currency || '')}</td>
      <td class="r num">${safe(amount(t))}</td>
      <td class="r num">${FILLED.has(t.status) ? nt(num(t.feesTwd ?? t.feeTwd) + num(t.taxesTwd) + num(t.fxCostTwd)) : '—'}</td>
      <td class="wide"><details class="inline-detail"><summary>檢視證據鏈</summary>${tradeEvidence(t)}</details></td></tr>`).join('')
    : `<tr><td class="empty" colspan="8">${none}</td></tr>`;

  $('tradesList').innerHTML = rows.length ? rows.map((t) => `
    <details class="m-row trade">
      <summary>
        ${actionTag(sideOf(t))}
        <div class="m-main"><strong>${safe(t.symbol || '—')}</strong><small>${safe(t.name || '')}${t.name ? ' · ' : ''}${safe(tradeStatus(t))}</small></div>
        <div class="m-end"><small>${safe(shortDT(tradeTime(t)))}</small></div>
        ${icon('chev')}
      </summary>
      <div class="m-more">
        <div><span>交易 ID</span><b>${safe(t.id || '—')}</b></div>
        <div><span>決策 ID</span><b>${safe(t.decision_id || '—')}</b></div>
        <div><span>委託類型／限價</span><b>${safe(t.order_type || '—')} · ${has(t.limit_price) ? fmt(t.limit_price) : '—'}</b></div>
        <div><span>預定／成交量</span><b>${has(t.planned_quantity) ? fmt(t.planned_quantity) : '—'} / ${FILLED.has(t.status) && has(fillQty(t)) ? fmt(fillQty(t)) : '—'}</b></div>
        <div><span>成交價</span><b class="num">${FILLED.has(t.status) && has(fillPrice(t)) ? fmt(fillPrice(t)) : '—'} ${safe(t.currency || '')}</b></div>
        <div><span>成交金額</span><b class="num">${safe(amount(t))}</b></div>
        <div><span>手續費／稅／換匯</span><b class="num">${FILLED.has(t.status) ? `${ntMaybe(t.feesTwd ?? t.feeTwd)} / ${ntMaybe(t.taxesTwd)} / ${ntMaybe(t.fxCostTwd)}` : '—'}</b></div>
        <div><span>成交時間</span><b class="num">${safe(t.filled_at ? dateTime(t.filled_at) : '—')}</b></div>
        <div class="full"><span>完整證據鏈與理由</span>${tradeEvidence(t)}</div>
      </div>
    </details>`).join('') : empty(none, 'trades');
}

/* ====================================================================
   AI 決策日誌：電腦版左右主從；手機版清單 → 全螢幕詳情
   ==================================================================== */
function section(title, x, full = false) {
  const list = asList(x).filter(Boolean);
  if (!list.length) return '';
  const body = list.length === 1 ? `<p>${linkify(list[0])}</p>` : `<ul>${list.map((s) => `<li>${linkify(s)}</li>`).join('')}</ul>`;
  return `<div class="j-section${full ? ' full' : ''}"><h4>${title}</h4>${body}</div>`;
}

function renderJournal(d) {
  const list = $('journalList'), detail = $('journalDetail');
  if (!d.journal.length) {
    list.innerHTML = empty('尚未開始市場決策。<br>每次檢查的判斷理由（包含選擇不交易）都會記錄在這裡。');
    detail.innerHTML = empty('選擇左側的決策以查看完整推理。');
    $('journal').classList.remove('is-open');
    return;
  }
  const mobile = mobileMQ.matches;
  let current = d.journal.find((j) => j._id === state.journalId);
  if (!current && !mobile) current = d.journal[0];

  list.innerHTML = d.journal.map((j) => `
    <a class="j-row" role="listitem" href="#journal/${encodeURIComponent(j._id)}" aria-current="${current && j._id === current._id ? 'true' : 'false'}">
      <span class="j-row-top">${actionTag(j.action)}<strong>${safe(j.title || '自主投資檢查')}</strong>${icon('chev')}</span>
      <time>${safe(dateTime(j.time || j.date))}</time>
      <p>${safe(j.summary || j.reason || '')}</p>
    </a>`).join('');

  if (!current) { detail.innerHTML = ''; setSheet(false); return; }
  const j = current;
  const symbols = asList(j.symbols);
  const related = d.trades.filter((t) => t.decision_id && (t.decision_id === j.id || t.decision_id === j._id));
  const late = j.recordedAt && ts(j.recordedAt) - ts(j.time) > 3600000;
  const meta = [j.market && `市場<b>${safe(j.market)}</b>`, has(j.confidence) && `信心度<b>${confPct(j.confidence)}%</b>`, j.source && `決策來源<b>${safe(j.source)}</b>`,
    late && `登錄時間<b>${safe(dateTime(j.recordedAt))}</b>`, j.chatgptLink && `ChatGPT 對話<b>${evidenceLink(j.chatgptLink)}</b>`].filter(Boolean);
  const sections = section('完整推理', j.details, true) + section('市場觀察', j.observations) + section('風險與反方觀點', j.risks) + section('下次檢查重點', j.nextSteps);

  detail.innerHTML = `
    <a class="j-back" href="#journal">${icon('back')}決策日誌</a>
    <div class="j-detail-head">${actionTag(j.action)}<time>決策時段 ${safe(dateTime(j.time || j.date))}</time><h2>${safe(j.title || '自主投資檢查')}</h2></div>
    ${symbolsHTML(symbols)}
    <p class="ai-quote">${safe(j.summary || j.reason || '')}</p>
    ${pipelineHTML(j)}
    ${meta.length ? `<div class="j-meta">${meta.map((m) => `<span>${m}</span>`).join('')}</div>` : ''}
    ${sections ? `<div class="j-sections">${sections}</div>` : ''}
    ${related.length ? `<div class="j-related"><h4>此決策的模擬成交</h4><div class="rows" style="padding:0">${related.map((t) => `
      <div class="row row-trade">${actionTag(sideOf(t))}<div class="row-main"><strong>${safe(t.symbol)}</strong> <small>${safe(tradeStatus(t))} · ${fmt(t.filled_quantity ?? t.quantity)} 股 @ ${fmt(t.fill_price ?? t.price)} ${safe(t.currency || '')}</small></div><div class="row-end"><small>${safe(shortDT(tradeTime(t)))}</small></div></div>`).join('')}</div></div>` : ''}`;
  setSheet(mobile && !!state.journalId);
}

function pipelineHTML(j) {
  const p = j.pipeline;
  if (!p) return '';
  const settled = { NO_ORDERS: ['無委託', 'done'], SETTLED: [`完成 ${p.ordersClosed}/${p.ordersTotal}`, 'done'], PENDING: [`等待收盤 ${p.ordersClosed}/${p.ordersTotal}`, 'wait'] }[p.orderSettled] || ['—', 'wait'];
  const steps = [
    ['決策產生', p.decisionGenerated ? shortDT(p.decisionGenerated) : '—', p.decisionGenerated ? 'done' : 'wait'],
    ['GitHub 寫入', p.githubFile ? '已收到原始檔' : '手動登錄', p.githubFile ? 'done' : 'wait'],
    ['網站接收', p.portfolioIngested ? shortDT(p.portfolioIngested) : '—', p.portfolioIngested ? 'done' : 'wait'],
    ['成交判定', settled[0], settled[1]],
  ];
  return `<ol class="pipeline" aria-label="處理進度">${steps.map(([k, v, c]) => `<li class="${c}"><span>${k}</span><b>${safe(v)}</b></li>`).join('')}</ol>
    <p class="pipeline-note">排程是否觸發由 ChatGPT 端記錄，網站只能確認是否收到決策。</p>`;
}

function setSheet(open) {
  $('journal').classList.toggle('is-open', open);
  document.body.classList.toggle('sheet-open', open);
  if (open) $('journalDetail').scrollTop = 0;
}

/* ====================================================================
   路由：#overview、#holdings、#trades、#journal、#journal/<id>、#rules
   ==================================================================== */
function route() {
  const [rawPage, rawId] = location.hash.slice(1).split('/');
  const page = PAGES.includes(rawPage) ? rawPage : 'overview';
  const changed = page !== state.page;
  state.page = page;
  state.journalId = page === 'journal' && rawId ? decodeURIComponent(rawId) : null;

  document.querySelectorAll('.page').forEach((s) => { s.hidden = s.id !== 'page-' + page; });
  document.querySelectorAll('[data-page]').forEach((a) => {
    if (a.dataset.page === page) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const title = document.getElementById('page-' + page).dataset.title;
  bind('pageTitle', title);
  document.title = page === 'overview' ? 'ORBIT · AI 自主投資實驗' : `${title} · ORBIT`;

  if (state.d) {
    if (page === 'journal') renderJournal(state.d);
    if (page === 'markets') renderMarkets(state.p, state.d);
    if (page === 'performance') renderPerformance(state.p, state.d);
    if (page === 'data') renderDataCenter(state.p);
    if (page === 'overview') renderChart();
  }
  if (page !== 'journal') setSheet(false);
  if (changed) window.scrollTo(0, 0);
}

/* ====================================================================
   資料載入
   ==================================================================== */
function toast(t) {
  const e = $('toast'); if (!e) return;
  e.textContent = t; e.classList.add('show');
  clearTimeout(toast.tid); toast.tid = setTimeout(() => e.classList.remove('show'), 2800);
}

/* 各區塊獨立渲染：某一區資料有問題時，其他區塊照常顯示 */
function renderAll() {
  const p = state.p, d = (state.d = derive(p));
  const failed = [];
  [['總覽', () => renderOverview(p, d)], ['市場', () => renderMarkets(p, d)], ['持股', () => renderHoldings(p, d)], ['交易', () => renderTrades(p, d)], ['日誌', () => renderJournal(d)], ['績效', () => renderPerformance(p, d)], ['資料', () => renderDataCenter(p)], ['規則', () => renderRules(p)]]
    .forEach(([name, fn]) => { try { fn(); } catch (e) { failed.push(name); console.error(`[ORBIT] ${name}區塊渲染失敗`, e); } });
  state.renderFailed = failed.length > 0;
  if (failed.length) {
    const b = $('statusBanner');
    b.hidden = false;
    b.textContent = `部分資料格式異常，「${failed.join('、')}」區塊可能顯示不完整。請檢查 portfolio.json。`;
  }
}

async function loadData(manual = false) {
  const url = cfg.dataUrl || './data/portfolio.json';
  const btns = document.querySelectorAll('.js-refresh');
  if (!state.p) { $('statusBanner').hidden = false; $('statusBanner').textContent = '正在讀取模擬帳戶資料…'; }
  btns.forEach((b) => b.classList.add('spinning'));
  try {
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + '_=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw Error('HTTP ' + res.status);
    const raw = await res.text();
    const p = JSON.parse(raw);
    if (!p || !Number.isFinite(p.equityTwd) || !Array.isArray(p.holdings) || !Array.isArray(p.trades)) throw Error('資料格式有誤');
    const changed = raw !== state.raw;
    $('statusBanner').hidden = true;
    if (changed) { state.raw = raw; state.p = p; renderAll(); }
    else if (state.renderFailed) $('statusBanner').hidden = false;
    const awaitingSlots = (p.scheduleCheck?.missing || []).filter((m) => m.status === 'awaiting');
    if (!state.renderFailed && awaitingSlots.length) {
      $('statusBanner').hidden = false;
      $('statusBanner').textContent = `尚未收到 ChatGPT 的 ${awaitingSlots.map((m) => `${m.slot} ${m.market}`).join('、')} 決策。可能是排程未執行或寫入 GitHub 失敗；網站不會自行產生決策。`;
    }
    if (!state.renderFailed && !awaitingSlots.length && p.lastDataUpdateAt && Date.now() - ts(p.lastDataUpdateAt) > DAY && p.status === 'active') {
      $('statusBanner').hidden = false;
      $('statusBanner').textContent = `資料可能過期：最後估值 ${dateTime(p.lastDataUpdateAt)}。請在資料中心核對行情與來源。`;
    }
    if (manual) toast(changed ? '已載入最新資料' : '資料已是最新');
  } catch (err) {
    const b = $('statusBanner');
    b.hidden = false;
    b.textContent = `無法讀取最新的模擬帳戶資料（${err.message}）。畫面保留上次成功讀取的內容，不會自行編造持股或損益。`;
    if (manual) toast('資料更新失敗');
  } finally {
    setTimeout(() => btns.forEach((b) => b.classList.remove('spinning')), 400);
  }
}

function init() {
  if (String(cfg.priceColors || 'tw').toLowerCase() === 'intl') document.body.classList.add('intl-colors');

  window.addEventListener('hashchange', route);
  route();

  document.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => {
    state.range = b.dataset.range;
    document.querySelectorAll('[data-range]').forEach((x) => x.classList.toggle('active', x === b));
    if (state.page === 'performance' && state.p) renderPerformance(state.p, state.d);
    renderChart();
  }));
  document.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((x) => x.classList.toggle('active', x === b));
    if (state.d) renderTrades(state.p, state.d);
  }));
  document.querySelectorAll('[data-market]').forEach((b) => b.addEventListener('click', () => {
    state.market = b.dataset.market;
    if (state.d) renderMarkets(state.p, state.d);
  }));
  ['holdingSearch', 'holdingMarket', 'holdingSort'].forEach((id) => {
    $(id)?.addEventListener(id === 'holdingSearch' ? 'input' : 'change', () => { if (state.d) renderHoldings(state.p, state.d); });
  });
  document.querySelectorAll('.js-refresh').forEach((b) => b.addEventListener('click', () => loadData(true)));
  const showAllocation = (target, reset = false) => {
    const item = target.closest?.('.alloc-item'); if (!item || !state.d) return;
    const label = document.querySelector('.donut-hole small');
    if (label) label.textContent = reset ? '持股比例' : item.dataset.allocName;
    bind('allocationPct', reset ? pct(state.d.equity ? 100 * (state.d.invested ?? 0) / state.d.equity : 0, 1) : item.dataset.allocPct);
  };
  document.addEventListener('pointerover', (e) => showAllocation(e.target));
  document.addEventListener('focusin', (e) => showAllocation(e.target));
  document.addEventListener('pointerout', (e) => { if (!e.relatedTarget?.closest?.('.alloc-item')) showAllocation(e.target, true); });
  document.addEventListener('focusout', (e) => { if (!e.relatedTarget?.closest?.('.alloc-item')) showAllocation(e.target, true); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('journal').classList.contains('is-open')) location.hash = 'journal';
  });

  // 尺寸改變（含電腦 ↔ 手機切換）時重畫圖表與日誌版面
  let rt;
  const chartObserver = new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(renderChart, 80); });
  chartObserver.observe($('performanceChart'));
  chartObserver.observe($('performanceChartDetail'));
  mobileMQ.addEventListener('change', () => { if (state.d) renderJournal(state.d); });

  loadData();
  setInterval(() => { if (!document.hidden) loadData(); }, Math.max(30000, num(cfg.refreshIntervalMs) || 60000));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadData(); });
}

document.addEventListener('DOMContentLoaded', init);
