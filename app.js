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
const PAGES = ['overview', 'holdings', 'trades', 'journal', 'rules'];
const mobileMQ = window.matchMedia('(max-width: 899px)');

const state = { p: null, d: null, raw: '', range: 'all', filter: 'all', page: '', journalId: null };

/* ---------- 格式化 ---------- */
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const has = (x) => x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x));
const nt = (n) => 'NT$' + Math.round(num(n)).toLocaleString('en-US');
const sign = (n) => (n > 0 ? '+' : n < 0 ? '−' : '');
const ntSigned = (n) => sign(n) + nt(Math.abs(n));
const pct = (n, d = 2) => num(n).toFixed(d) + '%';
const pctSigned = (n, d = 2) => sign(n) + pct(Math.abs(n), d);
const fmt = (n, d = 4) => num(n).toLocaleString('en-US', { maximumFractionDigits: d });
const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');
const safe = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wan = (v) => +(v / 10000).toFixed(2) + '萬';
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
const tradeTime = (t) => t.executedAt || t.time || t.date;
const sideOf = (t) => (String(t.side || '').toLowerCase() === 'sell' ? 'sell' : 'buy');
const asList = (x) => (Array.isArray(x) ? x : x ? [x] : []);

function derive(p) {
  const start = num(p.startingCapitalTwd) || 100000;
  const cash = num(p.cashTwd);
  const holdings = (p.holdings || []).filter((h) => num(h.quantity) > 0).map((h) => {
    const qty = num(h.quantity);
    const value = has(h.marketValueTwd) ? num(h.marketValueTwd) : qty * num(h.lastPriceTwd ?? h.priceTwd);
    const costBasis = has(h.costBasisTwd) ? num(h.costBasisTwd) : null;
    const pnl = has(h.unrealizedPnlTwd) ? num(h.unrealizedPnlTwd) : costBasis !== null ? value - costBasis : null;
    const basis = costBasis ?? (pnl !== null ? value - pnl : null);
    return { ...h, qty, value, pnl, pnlPct: pnl !== null && basis ? (100 * pnl) / basis : null };
  });
  const invested = holdings.reduce((s, h) => s + h.value, 0);
  const equity = has(p.equityTwd) ? num(p.equityTwd) : cash + invested;
  holdings.sort((a, b) => b.value - a.value);
  holdings.forEach((h, i) => { h.weight = equity ? (100 * h.value) / equity : 0; h.color = PALETTE[i % PALETTE.length]; });

  const snaps = (p.snapshots || []).filter((s) => s.date && has(s.equityTwd))
    .map((s) => ({ date: s.date, t: ts(s.date), v: num(s.equityTwd) })).sort((a, b) => a.t - b.t);
  let peak = start, mdd = 0;
  for (const s of snaps) { peak = Math.max(peak, s.v); mdd = Math.min(mdd, (100 * (s.v - peak)) / peak); }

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
    gain: equity - start, ret: (100 * (equity - start)) / start, startDate, endDate, totalDays, dayN };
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
  $('equityChange').innerHTML = `<span class="delta ${tone(d.gain)}">${ntSigned(d.gain)}（${pctSigned(d.ret)}）</span><span class="since">自 ${safe(dFmt.format(d.startDate).replace(/\//g, '.'))} 起算</span>`;

  // 帳戶概況
  bind('returnPct', pctSigned(d.ret)); bindTone('returnPct', d.ret);
  bind('maxDrawdown', d.mdd < 0 ? '−' + pct(Math.abs(d.mdd)) : '0.00%'); bindTone('maxDrawdown', d.mdd);
  bind('cash', nt(d.cash));
  bind('cashRatio', `佔總資產 ${pct(d.equity ? (100 * d.cash) / d.equity : 0, 1)}`);
  bind('invested', nt(d.invested));
  bind('holdingsCount', `${d.holdings.length} 檔標的`);
  const realized = num(p.realizedPnlTwd), unrealized = num(p.unrealizedPnlTwd);
  bind('realized', ntSigned(realized)); bindTone('realized', realized);
  bind('unrealized', ntSigned(unrealized)); bindTone('unrealized', unrealized);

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
    ...(p.benchmarks || []).filter((b) => has(b.returnPct)).map((b) => ({ name: b.name || '基準', ret: num(b.returnPct) }))];
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.ret)));
  $('benchList').innerHTML = rows.map((r) => {
    const w = (50 * Math.abs(r.ret)) / max;
    const pos = r.ret >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`;
    return `<div class="bench-row${r.self ? ' self' : ''}"><span class="b-name">${safe(r.name)}</span><div class="b-track"><i class="b-fill" style="${pos}"></i></div><span class="b-val num ${tone(r.ret)}">${pctSigned(r.ret)}</span></div>`;
  }).join('') + (rows.length === 1 ? '<p class="bench-note">尚無同期基準資料（如 0050、VT）。</p>' : '');
}

function renderAllocation(d) {
  const items = [
    ...d.holdings.map((h) => ({ name: h.symbol || h.name || '標的', title: h.name || '', value: h.value, color: h.color })),
    { name: '現金', title: '', value: d.cash, color: CASH_COLOR },
  ];
  const total = d.invested + d.cash;
  const share = (v) => (total ? (100 * v) / total : 0);
  let acc = 0;
  const segs = items.map((it) => { const a = acc; acc += share(it.value); return `${it.color} ${a}% ${acc}%`; });
  bindStyle('donut', 'background', total ? `conic-gradient(${segs.join(',')})` : `conic-gradient(${CASH_COLOR} 0 100%)`);
  bind('allocationPct', pct(share(d.invested), 1));
  bindHTML('allocLegend', items.map((it) =>
    `<li><i class="swatch" style="background:${it.color}"></i><span class="name" title="${safe(it.title)}">${safe(it.name)}</span><span class="pct num">${pct(share(it.value), 1)}</span></li>`).join(''));
  bindHTML('stackBar', items.filter((it) => it.value > 0).map((it) =>
    `<i style="width:${share(it.value)}%;background:${it.color}" title="${safe(it.name)} ${pct(share(it.value), 1)}"></i>`).join(''));
}

function renderRecentTrades(d) {
  $('recentTrades').innerHTML = d.trades.length ? d.trades.slice(0, 5).map((t) => `
    <div class="row row-trade">
      ${actionTag(sideOf(t))}
      <div class="row-main"><strong>${safe(t.symbol || '—')}</strong> <small>${safe(t.name || '')}${t.name ? ' · ' : ''}${fmt(t.quantity)} 股 @ ${fmt(t.price)} ${safe(t.currency || '')}</small></div>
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
  const maxW = Math.max(1, ...d.holdings.map((h) => h.weight));
  $('topPositions').innerHTML = d.holdings.length ? d.holdings.slice(0, 6).map((h) => `
    <div class="row row-pos">
      <div class="row-main"><strong>${safe(h.symbol || h.name || '')}</strong><small>${safe(h.symbol ? h.name || h.market || '' : h.market || '')}</small></div>
      <div class="w-bar"><span class="bar"><span class="bar-fill" style="width:${(100 * h.weight) / maxW}%;background:${h.color}"></span></span><span class="num">${pct(h.weight, 1)}</span></div>
      <div class="row-end"><strong class="num">${nt(h.value)}</strong></div>
      <span class="pnl num ${tone(h.pnl)}">${h.pnlPct !== null ? pctSigned(h.pnlPct) : '—'}</span>
    </div>`).join('') : empty('目前全部持有現金，尚未建立部位。', 'holdings');
}

/* ---------- 績效圖（電腦與手機共用，依容器尺寸繪製） ---------- */
function renderChart() {
  const el = $('performanceChart');
  const d = state.d;
  if (!d || !el || !el.offsetParent) return;
  let rows = d.snaps;
  if (!rows.length) { el.innerHTML = '<div class="chart-empty">尚無績效歷史資料</div>'; bind('chartFoot', '—'); return; }
  if (state.range !== 'all') {
    const last = rows[rows.length - 1].t, days = Number(state.range);
    const f = rows.filter((r) => last - r.t <= days * DAY);
    if (f.length) rows = f;
  }

  const W = Math.max(260, el.clientWidth), H = Math.max(160, el.clientHeight);
  const L = W < 500 ? 42 : 52, R = 10, T = 12, B = 26;
  const vals = rows.map((r) => r.v).concat(d.start);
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
    ${pts.length > 1 ? `<path class="line" d="${line}"/>` : ''}
    ${pts.length <= 40 ? pts.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="${pts.length === 1 ? 5 : 3}" fill="#d5fe5d"/>`).join('') : ''}
    ${xLabels}
    <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
    <circle class="hover-dot" r="5" fill="#d5fe5d" stroke="#111718" stroke-width="2" visibility="hidden"/>
  </svg><div class="chart-tip"></div>`;
  bind('chartFoot', rows.length === 1 ? '目前只有起始日資料' : `${rows.length} 筆每日快照`);

  const svg = el.querySelector('svg'), tip = el.querySelector('.chart-tip'), cross = svg.querySelector('.cross'), dot = svg.querySelector('.hover-dot');
  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    const mx = ((ev.clientX - rect.left) / rect.width) * W;
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p[0] - mx) < Math.abs(pts[best][0] - mx)) best = i; });
    const [px, py] = pts[best], r = rows[best], g = r.v - d.start;
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
    tip.innerHTML = `<span>${safe(dateOnly(r.date))}</span><b class="num">${nt(r.v)}</b><span class="${tone(g)}">${pctSigned((100 * g) / d.start)}</span>`;
    tip.style.left = Math.min(rect.width - 64, Math.max(64, (px / W) * rect.width)) + 'px';
    tip.style.top = Math.max(-8, (py / H) * rect.height - 72) + 'px';
    tip.classList.add('show');
  };
  const leave = () => { tip.classList.remove('show'); cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', leave);
}

/* ====================================================================
   持股明細：同一份資料 → 電腦表格 + 手機可展開清單
   ==================================================================== */
function renderHoldings(p, d) {
  const unreal = num(p.unrealizedPnlTwd);
  $('holdingsSummary').innerHTML = `
    <div><span>持股市值</span><strong class="num">${nt(d.invested)}</strong></div>
    <div><span>未實現損益</span><strong class="num ${tone(unreal)}">${ntSigned(unreal)}</strong></div>
    <div><span>持有檔數</span><strong class="num">${d.holdings.length}</strong></div>
    <div><span>現金比重</span><strong class="num">${pct(d.equity ? (100 * d.cash) / d.equity : 0, 1)}</strong></div>`;
  bind('holdingsCountPill', `${d.holdings.length} 檔`);

  const view = d.holdings.map((h) => {
    const cur = h.currency ? ' ' + h.currency : '';
    const cost = h.avgCost ?? h.costPerShare, last = h.lastPrice ?? h.lastPriceTwd ?? h.priceTwd;
    return { h, sym: h.symbol || h.name || '', sub: h.symbol ? h.name || '' : '', cost: has(cost) ? fmt(cost) + cur : '—', last: has(last) ? fmt(last) + cur : '—',
      pnl: h.pnl === null ? '—' : ntSigned(h.pnl), pnlPct: h.pnlPct === null ? '—' : pctSigned(h.pnlPct) };
  });
  const none = '目前全部持有現金，尚未建立任何部位。';

  $('holdingsBody').innerHTML = view.length ? view.map((v) => `<tr>
      <td><strong>${safe(v.sym)}</strong>${v.sub ? `<small>${safe(v.sub)}</small>` : ''}</td>
      <td>${safe(v.h.market || '—')}</td>
      <td class="r num">${fmt(v.h.qty)}</td>
      <td class="r num">${safe(v.cost)}</td>
      <td class="r num">${safe(v.last)}</td>
      <td class="r num">${nt(v.h.value)}</td>
      <td class="r num">${pct(v.h.weight, 1)}</td>
      <td class="r num ${tone(v.h.pnl)}">${v.pnl}</td>
      <td class="r num ${tone(v.h.pnl)}">${v.pnlPct}</td></tr>`).join('')
    : `<tr><td class="empty" colspan="9">${none}</td></tr>`;

  $('holdingsList').innerHTML = view.length ? view.map((v) => `
    <details class="m-row">
      <summary>
        <div class="m-main"><strong>${safe(v.sym)}</strong><small>${safe(v.sub || v.h.market || '')} · 權重 ${pct(v.h.weight, 1)}</small></div>
        <div class="m-end"><strong class="num">${nt(v.h.value)}</strong><small class="num ${tone(v.h.pnl)}">${v.pnlPct}</small></div>
        ${icon('chev')}
      </summary>
      <div class="m-more">
        <div><span>數量</span><b class="num">${fmt(v.h.qty)}</b></div>
        <div><span>市場</span><b>${safe(v.h.market || '—')}</b></div>
        <div><span>平均成本</span><b class="num">${safe(v.cost)}</b></div>
        <div><span>最新價</span><b class="num">${safe(v.last)}</b></div>
        <div><span>未實現損益</span><b class="num ${tone(v.h.pnl)}">${v.pnl}</b></div>
        <div><span>權重</span><b class="num">${pct(v.h.weight, 1)}</b></div>
      </div>
    </details>`).join('') : empty(none, 'holdings');
}

/* ====================================================================
   交易紀錄
   ==================================================================== */
function renderTrades(d) {
  const buys = d.trades.filter((t) => sideOf(t) === 'buy').length;
  const fees = d.trades.reduce((s, t) => s + num(t.feesTwd ?? t.feeTwd), 0);
  $('tradesSummary').innerHTML = `
    <div><span>總交易筆數</span><strong class="num">${d.trades.length}</strong></div>
    <div><span>買進</span><strong class="num">${buys}</strong></div>
    <div><span>賣出</span><strong class="num">${d.trades.length - buys}</strong></div>
    <div><span>累計手續費</span><strong class="num">${nt(fees)}</strong></div>`;

  const rows = d.trades.filter((t) => state.filter === 'all' || sideOf(t) === state.filter);
  const amount = (t) => (has(t.quantity) && has(t.price) ? `${fmt(num(t.quantity) * num(t.price), 2)} ${t.currency || ''}` : '—');
  const none = state.filter === 'all' ? '目前還沒有模擬成交紀錄。' : '沒有符合條件的交易。';

  $('tradesBody').innerHTML = rows.length ? rows.map((t) => `<tr>
      <td class="num">${safe(dateTime(tradeTime(t)))}</td>
      <td><strong>${safe(t.symbol || '—')}</strong>${t.name ? `<small>${safe(t.name)}</small>` : ''}</td>
      <td>${actionTag(sideOf(t))}</td>
      <td class="r num">${fmt(t.quantity)}</td>
      <td class="r num">${fmt(t.price)} ${safe(t.currency || '')}</td>
      <td class="r num">${safe(amount(t))}</td>
      <td class="r num">${nt(t.feesTwd ?? t.feeTwd)}</td>
      <td class="wide">${safe(t.reason || '—')}</td></tr>`).join('')
    : `<tr><td class="empty" colspan="8">${none}</td></tr>`;

  $('tradesList').innerHTML = rows.length ? rows.map((t) => `
    <details class="m-row trade">
      <summary>
        ${actionTag(sideOf(t))}
        <div class="m-main"><strong>${safe(t.symbol || '—')}</strong><small>${safe(t.name || '')}${t.name ? ' · ' : ''}${fmt(t.quantity)} 股 @ ${fmt(t.price)}</small></div>
        <div class="m-end"><small>${safe(shortDT(tradeTime(t)))}</small></div>
        ${icon('chev')}
      </summary>
      <div class="m-more">
        <div><span>成交價</span><b class="num">${fmt(t.price)} ${safe(t.currency || '')}</b></div>
        <div><span>成交金額</span><b class="num">${safe(amount(t))}</b></div>
        <div><span>手續費</span><b class="num">${nt(t.feesTwd ?? t.feeTwd)}</b></div>
        <div><span>時間</span><b class="num">${safe(dateTime(tradeTime(t)))}</b></div>
        <div class="full"><span>決策理由</span><p>${safe(t.reason || '—')}</p></div>
      </div>
    </details>`).join('') : empty(none, 'trades');
}

/* ====================================================================
   AI 決策日誌：電腦版左右主從；手機版清單 → 全螢幕詳情
   ==================================================================== */
function section(title, x, full = false) {
  const list = asList(x).filter(Boolean);
  if (!list.length) return '';
  const body = list.length === 1 ? `<p>${safe(list[0])}</p>` : `<ul>${list.map((s) => `<li>${safe(s)}</li>`).join('')}</ul>`;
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
  const related = d.trades.filter((t) => symbols.includes(t.symbol) && dateOnly(tradeTime(t)) === dateOnly(j.time || j.date));
  const meta = [j.market && `市場<b>${safe(j.market)}</b>`, has(j.confidence) && `信心度<b>${confPct(j.confidence)}%</b>`].filter(Boolean);
  const sections = section('完整推理', j.details, true) + section('市場觀察', j.observations) + section('風險與反方觀點', j.risks) + section('下次檢查重點', j.nextSteps);

  detail.innerHTML = `
    <a class="j-back" href="#journal">${icon('back')}決策日誌</a>
    <div class="j-detail-head">${actionTag(j.action)}<time>${safe(dateTime(j.time || j.date))}</time><h2>${safe(j.title || '自主投資檢查')}</h2></div>
    ${symbolsHTML(symbols)}
    <p class="ai-quote">${safe(j.summary || j.reason || '')}</p>
    ${meta.length ? `<div class="j-meta">${meta.map((m) => `<span>${m}</span>`).join('')}</div>` : ''}
    ${sections ? `<div class="j-sections">${sections}</div>` : ''}
    ${related.length ? `<div class="j-related"><h4>當日相關交易</h4><div class="rows" style="padding:0">${related.map((t) => `
      <div class="row row-trade">${actionTag(sideOf(t))}<div class="row-main"><strong>${safe(t.symbol)}</strong> <small>${fmt(t.quantity)} 股 @ ${fmt(t.price)} ${safe(t.currency || '')}</small></div><div class="row-end"><small>${safe(shortDT(tradeTime(t)))}</small></div></div>`).join('')}</div></div>` : ''}`;
  setSheet(mobile && !!state.journalId);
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
  [['總覽', () => renderOverview(p, d)], ['持股', () => renderHoldings(p, d)], ['交易', () => renderTrades(d)], ['日誌', () => renderJournal(d)]]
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
  btns.forEach((b) => b.classList.add('spinning'));
  try {
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + '_=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw Error('HTTP ' + res.status);
    const raw = await res.text();
    const p = JSON.parse(raw);
    if (!p || !Number.isFinite(Number(p.equityTwd)) || !Array.isArray(p.holdings) || !Array.isArray(p.trades)) throw Error('資料格式有誤');
    const changed = raw !== state.raw;
    $('statusBanner').hidden = true;
    if (changed) { state.raw = raw; state.p = p; renderAll(); }
    else if (state.renderFailed) $('statusBanner').hidden = false;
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
    renderChart();
  }));
  document.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((x) => x.classList.toggle('active', x === b));
    if (state.d) renderTrades(state.d);
  }));
  document.querySelectorAll('.js-refresh').forEach((b) => b.addEventListener('click', () => loadData(true)));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('journal').classList.contains('is-open')) location.hash = 'journal';
  });

  // 尺寸改變（含電腦 ↔ 手機切換）時重畫圖表與日誌版面
  let rt;
  new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(renderChart, 80); }).observe($('performanceChart'));
  mobileMQ.addEventListener('change', () => { if (state.d) renderJournal(state.d); });

  loadData();
  setInterval(() => { if (!document.hidden) loadData(); }, Math.max(30000, num(cfg.refreshIntervalMs) || 60000));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadData(); });
}

document.addEventListener('DOMContentLoaded', init);
