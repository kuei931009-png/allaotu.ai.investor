'use strict';

/* ====================================================================
   股價查詢（獨立模組）
   - 只「讀取」臺灣證券交易所的公開資料（允許瀏覽器跨網站讀取的端點）與本站的行情快照。
   - 不讀寫 ORBIT 帳本、持股、委託或任何 data/portfolio.json 內容，與投資實驗完全分開。
   ==================================================================== */
(() => {
  const TWSE = 'https://www.twse.com.tw/rwd/zh';
  const $ = (id) => document.getElementById(id);
  const safe = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
  const fmt = (n, d = 2) => (n == null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const sign = (n) => (n > 0 ? '+' : n < 0 ? '−' : '');
  const toneVar = (n) => (n > 0 ? 'var(--up)' : n < 0 ? 'var(--down)' : 'var(--muted)');
  const tpeNow = () => new Date(Date.now() + 8 * 3600000);
  const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
  const rocToIso = (s) => { const [y, m, d] = String(s).split('/'); return `${Number(y) + 1911}-${m}-${d}`; };
  const store = { get: (k) => { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* 不保存 */ } } };

  /* ---------- 證交所請求：依序、間隔 400ms，避免觸發頻率限制 ---------- */
  let chain = Promise.resolve(), last = 0;
  function twse(path, as = 'json') {
    const run = async () => {
      const wait = 400 - (Date.now() - last);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      const res = await fetch(`${TWSE}${path}`);
      if (!res.ok) throw Error(`證交所回應 ${res.status}`);
      return as === 'text' ? res.text() : res.json();
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  }

  /* ---------- 上市股票清單（代號、名稱、當日行情） ---------- */
  let listPromise;
  function loadList() {
    if (listPromise) return listPromise;
    listPromise = (async () => {
      const cached = store.get('orbit-twse-all');
      if (cached && Date.now() - cached.at < 10 * 60000) return new Map(cached.rows.map((r) => [r.code, r]));
      const csv = await twse('/afterTrading/STOCK_DAY_ALL?response=json', 'text');
      const rows = csv.split('\n').map((line) => [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1])).filter((c) => c.length >= 10 && /^\d{7}$/.test(c[0]))
        .map((c) => ({ date: `${Number(c[0].slice(0, 3)) + 1911}-${c[0].slice(3, 5)}-${c[0].slice(5, 7)}`, code: c[1], name: c[2],
          volume: num(c[3]), open: num(c[5]), high: num(c[6]), low: num(c[7]), close: num(c[8]), change: num(c[9]) }));
      store.set('orbit-twse-all', { at: Date.now(), rows });
      return new Map(rows.map((r) => [r.code, r]));
    })().catch((e) => { listPromise = null; throw e; });
    return listPromise;
  }

  /* ---------- 上櫃股票最近收盤（GitHub 每天抓取存成本站檔案，因櫃買中心不允許瀏覽器直接讀取） ---------- */
  let otcPromise;
  const loadOtc = () => (otcPromise ||= fetch(`./data/tpex-quotes.json?_=${Date.now()}`).then((r) => (r.ok ? r.json() : null)).then((j) => (j ? {
    date: j.date, rows: new Map(j.rows.map(([code, name, open, high, low, close, change, volume]) => [code, { code, name, open, high, low, close, change, volume, date: j.date }])) } : null)).catch(() => null));

  /* ---------- 本站行情快照（美股 ETF 等證交所沒有的標的） ---------- */
  let snapPromise;
  const loadSnapshot = () => (snapPromise ||= fetch(`./data/market-snapshot.json?_=${Date.now()}`).then((r) => (r.ok ? r.json() : null)).catch(() => null));

  /* ---------- 日 K 線 ---------- */
  const monthCache = new Map();
  async function loadMonth(code, ym, isCurrent) {
    const key = `orbit-k-${code}-${ym}`;
    if (monthCache.has(key)) return monthCache.get(key);
    const cached = !isCurrent && store.get(key);
    if (cached) { monthCache.set(key, cached); return cached; }
    const j = await twse(`/afterTrading/STOCK_DAY?date=${ym}01&stockNo=${encodeURIComponent(code)}&response=json`);
    const rows = j.stat === 'OK' && Array.isArray(j.data) ? j.data.map((r) => ({ date: rocToIso(r[0]), volume: num(r[1]), open: num(r[3]), high: num(r[4]), low: num(r[5]), close: num(r[6]) }))
      .filter((r) => r.open && r.high && r.low && r.close) : [];
    monthCache.set(key, rows);
    if (!isCurrent) store.set(key, rows);
    return rows;
  }
  async function loadKline(code, months, onProgress) {
    const now = tpeNow();
    const list = [];
    for (let i = months - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      list.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    }
    const out = [];
    for (const [i, ym] of list.entries()) { onProgress?.(i + 1, list.length); out.push(...await loadMonth(code, ym, i === list.length - 1)); }
    return out;
  }

  /* ---------- 共用：刻度 ---------- */
  function niceTicks(lo, hi, count = 4) {
    const raw = (hi - lo) / count || 1, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const start = Math.floor(lo / step) * step, out = [];
    for (let v = start; v <= hi + step * 0.001; v += step) if (v >= lo - step * 0.001) out.push(+v.toFixed(6));
    return out;
  }
  const label = (v) => (Math.abs(v) >= 10000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : v.toLocaleString('en-US', { maximumFractionDigits: 2 }));

  /* ---------- 加權指數今日走勢 ---------- */
  let indexData = null, indexTimer = null;
  async function loadIndex() {
    const today = tpeNow();
    for (let back = 0; back < 8; back++) {
      const d = new Date(today.getTime() - back * 86400000);
      try {
        const j = await twse(`/TAIEX/MI_5MINS_INDEX?date=${ymd(d)}&response=json`);
        if (j.stat !== 'OK' || !Array.isArray(j.data) || !j.data.length) continue;
        const pts = j.data.map((r) => ({ time: r[0], v: num(r[1]) })).filter((p) => p.v)
          .filter((p, i, a) => p.time.endsWith(':00') || i === a.length - 1); // 每分鐘一點
        return { date: d.toISOString().slice(0, 10), isToday: back === 0, prev: pts[0].v, pts };
      } catch { /* 試前一天 */ }
    }
    throw Error('近 8 天沒有取得加權指數資料');
  }
  function renderIndex() {
    const el = $('indexChart');
    if (!indexData || !el || !el.offsetParent) return;
    const { pts, prev, date, isToday } = indexData;
    const lastP = pts.at(-1), chg = lastP.v - prev, pct = (100 * chg) / prev;
    $('indexQuote').innerHTML = `<strong class="num">${label(lastP.v)}</strong><span class="num" style="color:${toneVar(chg)}">${sign(chg)}${fmt(Math.abs(chg))}（${sign(chg)}${fmt(Math.abs(pct))}%）</span><small>${date} ${lastP.time}${isToday ? '' : '・最近交易日'}</small>`;
    $('indexMeta').textContent = isToday ? '每 5 秒統計・每分鐘更新' : `最近交易日 ${date}`;
    const W = Math.max(280, el.clientWidth), H = Math.max(160, el.clientHeight), L = 58, R = 10, T = 10, B = 24;
    const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    const m0 = 9 * 60, m1 = 13 * 60 + 30;
    const vals = pts.map((p) => p.v).concat(prev);
    let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.12 || hi * 0.002; lo -= pad; hi += pad;
    const x = (t) => L + ((W - L - R) * (Math.min(m1, Math.max(m0, toMin(t))) - m0)) / (m1 - m0);
    const y = (v) => T + ((H - T - B) * (hi - v)) / (hi - lo);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.time).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    const ticks = niceTicks(lo, hi).map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${label(v)}</text>`).join('');
    const xl = ['09:00', '10:00', '11:00', '12:00', '13:00', '13:30'].map((t) => `<text class="axis" x="${x(t)}" y="${H - 6}" text-anchor="middle">${t}</text>`).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${ticks}<line class="base" x1="${L}" x2="${W - R}" y1="${y(prev)}" y2="${y(prev)}"/>
      <path class="idx-line" style="stroke:${toneVar(chg)}" d="${line}"/>${xl}
      <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/><circle class="hover-dot" r="4" visibility="hidden"/></svg><div class="chart-tip"></div>`;
    hover(el, W, H, pts.map((p) => [x(p.time), y(p.v)]), (i) => {
      const p = pts[i], c = p.v - prev;
      return `<span>${date} ${p.time}</span><b class="num">${label(p.v)}</b><span style="color:${toneVar(c)}">${sign(c)}${fmt(Math.abs(c))}（${sign(c)}${fmt(Math.abs((100 * c) / prev))}%）</span>`;
    });
  }
  async function refreshIndex() {
    try { indexData = await loadIndex(); renderIndex(); }
    catch (e) { $('indexChart').innerHTML = `<div class="search-msg">${safe(e.message)}</div>`; $('indexMeta').textContent = '讀取失敗'; }
  }
  function scheduleIndex() {
    clearInterval(indexTimer);
    indexTimer = setInterval(() => {
      const t = tpeNow(), m = t.getUTCHours() * 60 + t.getUTCMinutes(), wd = t.getUTCDay();
      if (!document.hidden && location.hash.startsWith('#search') && wd >= 1 && wd <= 5 && m >= 9 * 60 && m <= 13 * 60 + 35) refreshIndex();
    }, 60000);
  }

  /* ---------- 滑鼠／觸控提示（共用） ---------- */
  function hover(el, W, H, pts, tipHtml) {
    const svg = el.querySelector('svg'), tip = el.querySelector('.chart-tip'), cross = svg.querySelector('.cross'), dot = svg.querySelector('.hover-dot');
    const show = (ev) => {
      const rect = svg.getBoundingClientRect(), mx = ((ev.clientX - rect.left) / rect.width) * W;
      let best = 0; pts.forEach((p, i) => { if (Math.abs(p[0] - mx) < Math.abs(pts[best][0] - mx)) best = i; });
      const [px, py] = pts[best];
      cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
      if (dot) { dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible'); }
      tip.innerHTML = tipHtml(best);
      tip.style.left = Math.min(rect.width - 80, Math.max(80, (px / W) * rect.width)) + 'px';
      tip.style.top = Math.max(-8, (py / H) * rect.height - 90) + 'px';
      tip.classList.add('show');
    };
    svg.addEventListener('pointermove', show);
    svg.addEventListener('pointerdown', show);
    svg.addEventListener('pointerleave', () => { tip.classList.remove('show'); cross.setAttribute('visibility', 'hidden'); dot?.setAttribute('visibility', 'hidden'); });
  }

  /* ---------- 日 K 線圖 ---------- */
  let current = null, months = 3, kRows = [];
  const ma = (rows, n) => rows.map((_, i) => (i + 1 < n ? null : rows.slice(i + 1 - n, i + 1).reduce((s, r) => s + r.close, 0) / n));
  function renderKline() {
    const el = $('klineChart');
    if (!el || !el.offsetParent || !kRows.length) return;
    const W = Math.max(280, el.clientWidth), H = Math.max(220, el.clientHeight), L = 52, R = 10, T = 10, B = 22;
    const ph = (H - T - B) * 0.74, vTop = T + ph + 10, vh = H - B - vTop;
    const n = kRows.length, step = (W - L - R) / n, cw = Math.max(1, Math.min(14, step * 0.62));
    const m5 = ma(kRows, 5), m20 = ma(kRows, 20);
    let lo = Math.min(...kRows.map((r) => r.low)), hi = Math.max(...kRows.map((r) => r.high)); const pad = (hi - lo) * 0.06 || hi * 0.01; lo -= pad; hi += pad;
    const vmax = Math.max(...kRows.map((r) => r.volume || 0)) || 1;
    const x = (i) => L + step * (i + 0.5), y = (v) => T + (ph * (hi - v)) / (hi - lo);
    const candles = kRows.map((r, i) => {
      const up = r.close >= r.open, cls = up ? 'candle-up' : 'candle-down', top = y(Math.max(r.open, r.close)), h = Math.max(1, Math.abs(y(r.open) - y(r.close)));
      const vH = (vh * (r.volume || 0)) / vmax;
      return `<line class="${cls}" x1="${x(i)}" x2="${x(i)}" y1="${y(r.high)}" y2="${y(r.low)}" stroke-width="1"/><rect class="${cls}" x="${x(i) - cw / 2}" y="${top}" width="${cw}" height="${h}"/>`
        + `<rect class="${up ? 'vol-up' : 'vol-down'}" x="${x(i) - cw / 2}" y="${vTop + vh - vH}" width="${cw}" height="${vH}"/>`;
    }).join('');
    const path = (arr) => arr.map((v, i) => (v == null ? '' : `${arr[i - 1] == null ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join('');
    const ticks = niceTicks(lo, hi).map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${label(v)}</text>`).join('');
    const xi = [0, Math.floor(n / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i);
    const xl = xi.map((i) => `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${kRows[i].date.slice(5).replace('-', '/')}</text>`).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${ticks}<line class="grid" x1="${L}" x2="${W - R}" y1="${vTop - 4}" y2="${vTop - 4}"/>${candles}
      <path class="ma5" d="${path(m5)}"/><path class="ma20" d="${path(m20)}"/>${xl}
      <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/></svg><div class="chart-tip"></div>`;
    hover(el, W, H, kRows.map((r, i) => [x(i), y(r.close)]), (i) => {
      const r = kRows[i], prev = kRows[i - 1]?.close, c = prev ? r.close - prev : 0;
      return `<span>${r.date}</span><b class="num">收 ${fmt(r.close)}</b><span style="color:${toneVar(c)}">${prev ? `${sign(c)}${fmt(Math.abs(c))}（${sign(c)}${fmt(Math.abs((100 * c) / prev))}%）` : ''}</span>`
        + `<span>開 ${fmt(r.open)}・高 ${fmt(r.high)}・低 ${fmt(r.low)}</span><span>量 ${Math.round((r.volume || 0) / 1000).toLocaleString()} 張</span>`
        + (m5[i] ? `<span>MA5 ${fmt(m5[i])}${m20[i] ? `・MA20 ${fmt(m20[i])}` : ''}</span>` : '');
    });
  }
  function renderQuote(row, prevClose, dateLabel, extra = '') {
    const chg = prevClose ? row.close - prevClose : row.change ?? 0, pct = prevClose ? (100 * chg) / prevClose : null;
    $('stockQuote').innerHTML = `
      <div class="big"><span>收盤</span><b style="color:${toneVar(chg)}">${fmt(row.close)}</b></div>
      <div><span>漲跌</span><b style="color:${toneVar(chg)}">${sign(chg)}${fmt(Math.abs(chg))}${pct != null ? `（${sign(chg)}${fmt(Math.abs(pct))}%）` : ''}</b></div>
      <div><span>開盤</span><b>${fmt(row.open)}</b></div><div><span>最高</span><b>${fmt(row.high)}</b></div><div><span>最低</span><b>${fmt(row.low)}</b></div>
      <div><span>${extra || '成交量'}</span><b>${extra ? '' : `${Math.round((row.volume || 0) / 1000).toLocaleString()} 張`}</b><small>${safe(dateLabel)}</small></div>`;
  }

  const showRange = (on) => { const seg = document.querySelector('#stockCard .seg'); if (seg) seg.hidden = !on; $('stockCard').classList.toggle('no-kline', !on); };
  async function selectStock(rawCode) {
    const code = String(rawCode).trim().toUpperCase();
    if (!code) return;
    hideSuggest();
    try { history.replaceState(null, '', `#search/${encodeURIComponent(code)}`); } catch { /* 忽略 */ }
    $('stockQuery').value = code;
    const card = $('stockCard'); card.hidden = false;
    let list = null;
    try { list = await loadList(); } catch { /* 清單失敗仍嘗試直接查 K 線 */ }
    const info = list?.get(code);
    if (!info && !/^\d{4,6}[A-Z]?$/.test(code)) {
      const snap = await loadSnapshot();
      const item = snap?.items?.find((i) => i.symbol.toUpperCase() === code || i.name.includes(rawCode));
      if (item && item.price != null) {
        current = null; kRows = []; showRange(false);
        $('stockTitle').textContent = `${item.symbol}　${item.name}`;
        $('stockQuote').innerHTML = `<div class="big"><span>${item.session === 'intraday' ? '盤中' : '收盤'}</span><b style="color:${toneVar(item.changePct)}">${fmt(item.price)}</b></div>
          <div><span>漲跌幅</span><b style="color:${toneVar(item.changePct)}">${item.changePct == null ? '—' : `${sign(item.changePct)}${fmt(Math.abs(item.changePct))}%`}</b></div>
          <div><span>前一交易日收盤</span><b>${fmt(item.previousClose)}</b></div><div><span>幣別</span><b>${safe(item.currency || item.unit || '—')}</b></div>
          <div><span>報價時間（台北）</span><b>${safe(item.priceTimeTaipei || '—')}</b></div><div><span>來源</span><b>${safe(item.source)}</b></div>`;
        $('klineChart').innerHTML = '<div class="search-msg">美股與其他市場沒有開放給瀏覽器讀取的 K 線資料，這裡顯示 ORBIT 行情快照（每天 02:22、02:38、12:22、12:38 更新）。</div>';
        $('klineNote').textContent = '';
        return;
      }
    }
    const otc = !info ? (await loadOtc())?.rows.get(code) : null;
    if (otc) {
      current = null; kRows = []; showRange(false);
      $('stockTitle').textContent = `${code}　${otc.name}（上櫃）`;
      renderQuote(otc, otc.change != null ? otc.close - otc.change : null, otc.date);
      $('klineChart').innerHTML = '<div class="search-msg">上櫃股票提供最近一個交易日的收盤行情（每天收盤後自動更新）。櫃買中心的 K 線資料不開放瀏覽器讀取，因此沒有 K 線。</div>';
      $('klineNote').textContent = `資料來源：證券櫃檯買賣中心・${otc.date}`;
      return;
    }
    if (!info && list) {
      current = null; kRows = []; showRange(false);
      $('stockTitle').textContent = code;
      $('stockQuote').innerHTML = '';
      $('klineChart').innerHTML = '<div class="search-msg">查無此代號。目前可查詢上市股票與 ETF（含 K 線）、上櫃股票（最近收盤），以及 ORBIT 觀察中的美股 ETF。</div>';
      return;
    }
    current = { code, name: info?.name || '' }; showRange(true);
    $('stockTitle').textContent = `${code}　${current.name}`;
    await drawKline(info);
  }
  async function drawKline(info) {
    const code = current.code;
    $('klineChart').innerHTML = '<div class="search-msg">讀取中…</div>';
    try {
      const rows = await loadKline(code, months, (i, nTotal) => { if (current?.code === code) $('klineChart').innerHTML = `<div class="search-msg">讀取第 ${i}／${nTotal} 個月…</div>`; });
      if (current?.code !== code) return; // 已切換到別的股票
      if (info && info.close && !rows.some((r) => r.date === info.date) && (!rows.length || info.date > rows.at(-1).date)) rows.push({ date: info.date, open: info.open, high: info.high, low: info.low, close: info.close, volume: info.volume });
      kRows = rows;
      if (!rows.length) { $('klineChart').innerHTML = '<div class="search-msg">這段期間沒有成交資料。</div>'; return; }
      const lastR = rows.at(-1);
      renderQuote(lastR, rows.at(-2)?.close, `${lastR.date}`);
      $('klineNote').textContent = `${rows.length} 個交易日・資料至 ${lastR.date}`;
      renderKline();
    } catch (e) {
      $('klineChart').innerHTML = `<div class="search-msg">讀取失敗：${safe(e.message)}。證交所有請求頻率限制，請稍後再試。</div>`;
    }
  }

  /* ---------- 搜尋建議 ---------- */
  let sel = -1, suggestions = [];
  function hideSuggest() { $('stockSuggest').hidden = true; sel = -1; }
  async function suggest(q) {
    const box = $('stockSuggest');
    q = q.trim();
    if (!q) { hideSuggest(); return; }
    let list;
    try { list = await loadList(); } catch { box.innerHTML = '<li><small>無法取得證交所股票清單，可直接輸入代號後按 Enter</small></li>'; box.hidden = false; return; }
    const Q = q.toUpperCase();
    const all = [...list.values()];
    const hits = [...all.filter((r) => r.code.startsWith(Q)), ...all.filter((r) => !r.code.startsWith(Q) && r.name.includes(q))].slice(0, 8)
      .map((r) => ({ code: r.code, name: r.name, note: r.close ? fmt(r.close) : '' }));
    const otc = await loadOtc();
    if (otc) {
      const o = [...otc.rows.values()];
      hits.push(...[...o.filter((r) => r.code.startsWith(Q)), ...o.filter((r) => !r.code.startsWith(Q) && r.name.includes(q))].slice(0, 6)
        .map((r) => ({ code: r.code, name: r.name, note: `上櫃 ${fmt(r.close)}` })));
    }
    const snap = await loadSnapshot();
    for (const i of snap?.items || []) if (!/^\d/.test(i.symbol) && i.group !== '指標' && (i.symbol.startsWith(Q) || i.name.toUpperCase().includes(Q))) hits.push({ code: i.symbol, name: i.name, note: '美股快照' });
    suggestions = hits.slice(0, 10);
    box.innerHTML = suggestions.length ? suggestions.map((h, i) => `<li role="option" data-i="${i}" aria-selected="${i === sel}"><span><b>${safe(h.code)}</b>　${safe(h.name)}</span><small>${safe(h.note)}</small></li>`).join('') : '<li><small>沒有符合的上市股票</small></li>';
    box.hidden = false;
  }

  /* ---------- 初始化（第一次進入查詢頁才載入，不影響其他頁面） ---------- */
  let started = false;
  function start() {
    if (started) { renderIndex(); renderKline(); return; }
    started = true;
    const input = $('stockQuery');
    let t;
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => suggest(input.value), 200); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, Math.min(suggestions.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1))); [...$('stockSuggest').children].forEach((li, i) => li.setAttribute('aria-selected', i === sel)); }
      if (e.key === 'Enter') { e.preventDefault(); selectStock(sel >= 0 && suggestions[sel] ? suggestions[sel].code : input.value); }
      if (e.key === 'Escape') hideSuggest();
    });
    $('stockSuggest').addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) selectStock(suggestions[Number(li.dataset.i)].code); });
    document.addEventListener('click', (e) => { if (!e.target.closest('.search-box')) hideSuggest(); });
    $('quickPicks').innerHTML = [['0050', '元大台灣50'], ['006208', '富邦台50'], ['2330', '台積電'], ['00635U', '黃金'], ['2317', '鴻海'], ['VTI', '美股快照']]
      .map(([c, n]) => `<button type="button" data-pick="${c}">${c} ${n}</button>`).join('');
    $('quickPicks').addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (b) selectStock(b.dataset.pick); });
    document.querySelectorAll('[data-kline]').forEach((b) => b.addEventListener('click', () => {
      months = Number(b.dataset.kline);
      document.querySelectorAll('[data-kline]').forEach((x) => x.classList.toggle('active', x === b));
      if (current) loadList().catch(() => null).then((list) => drawKline(list?.get(current.code)));
    }));
    let rt;
    const ro = new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { renderIndex(); renderKline(); }, 80); });
    ro.observe($('indexChart')); ro.observe($('klineChart'));
    refreshIndex();
    scheduleIndex();
    loadList().catch(() => {});
    const fromHash = decodeURIComponent(location.hash.split('/')[1] || '');
    if (fromHash) selectStock(fromHash);
  }

  document.addEventListener('orbit:page', (e) => {
    if (e.detail.page !== 'search') return;
    const wasStarted = started;
    start();
    const code = decodeURIComponent(location.hash.split('/')[1] || '');
    if (wasStarted && code && code !== current?.code) selectStock(code); // 網址 #search/代號 直接查詢
  });
  document.addEventListener('orbit:theme', () => { if (started) { renderIndex(); renderKline(); } });
  document.addEventListener('DOMContentLoaded', () => { if (location.hash.startsWith('#search')) setTimeout(start, 0); });
})();
