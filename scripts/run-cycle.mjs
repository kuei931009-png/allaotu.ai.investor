#!/usr/bin/env node
// ORBIT 一鍵執行：依時間順序處理決策 → 收盤價結算 → 估值 → 重算每日資產 → 發布 → 驗證
//
//   node scripts/run-cycle.mjs                         # 試跑：只結算與估值
//   node scripts/run-cycle.mjs --inbox                 # 試跑：處理 inbox/ 中尚未登錄的決策檔
//   node scripts/run-cycle.mjs --decision 檔案.json     # 試跑：處理指定決策檔
//   …加上 --write 才會寫入帳本並發布 portfolio.json
//
// 決策時間 = ChatGPT 的時段（slot），與何時登錄無關；成交價 = 該時段之後的第一個官方收盤價。
// 只能依時間順序登錄：早於「已登錄最後一筆決策」的時段會被略過並提示。
// 所有成交都是紙上模擬，不連接券商。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projectLedger } from '../lib/accounting.mjs';
import { validateSimulatedFill } from '../lib/trade-validation.mjs';
import { DEFAULT_RULES, tradeCosts, normalizeQuantity, preTradeCheck } from '../lib/rules.mjs';
import { scheduleCheck } from '../lib/schedule.mjs';
import { dailyCloses, yahooDailyCloses, usdTwdCloses, instrumentOf, closeAtOrBefore, firstCloseAfter, localDate, SOURCES } from '../lib/providers.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const WRITE = args.includes('--write');
const NOW_MS = process.env.ORBIT_NOW ? Date.parse(process.env.ORBIT_NOW) : Date.now(); // ORBIT_NOW 僅供測試
if (!Number.isFinite(NOW_MS)) throw Error('ORBIT_NOW 格式錯誤');
const root = new URL('..', import.meta.url);
const file = (p) => new URL(p, root);
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const notes = []; // 給網站顯示的處理提示（略過的決策、讀取失敗等）
const log = (...m) => { const t = m.join(' '); if (/^\s*!/.test(t)) notes.push(t.replace(/^\s*!\s*/, '')); console.log(...m); };
const ms = (iso) => Date.parse(iso);

/** 台北時間 ISO 字串（+08:00） */
const tpe = (v) => new Date(v + 8 * 3600000).toISOString().replace('Z', '+08:00');
const NOW = tpe(NOW_MS);
let tick = 0;
const recordedAt = () => tpe(NOW_MS + tick++); // 帳本 at = 登錄時間，依記錄順序遞增

const ledger = readJson(file('data/ledger.json'));
const portfolio = readJson(file('data/portfolio.json'));
const events = [...ledger.events];
const additions = [];
const add = (e) => { additions.push(e); events.push(e); return e; };
const startIso = `${portfolio.createdAt}T00:00:00+08:00`;
if (NOW_MS < ms(startIso)) throw Error('實驗尚未開始');

/* ---------- 規則 ---------- */
let rules = events.filter((e) => e.type === 'RULE_CHANGE').at(-1);
if (!rules || rules.fillPolicyCode !== 'NEXT_CLOSE') {
  const at = recordedAt();
  rules = add({ id: `RULE-${DEFAULT_RULES.version}`, type: 'RULE_CHANGE', at, effectiveAt: at, version: DEFAULT_RULES.version,
    maxPositionPct: DEFAULT_RULES.maxPositionPct, minCashPct: DEFAULT_RULES.minCashPct, feeSchedule: DEFAULT_RULES.feeSchedule,
    fillPolicy: DEFAULT_RULES.fillPolicyText, fillPolicyCode: DEFAULT_RULES.fillPolicy, fees: DEFAULT_RULES.fees, quantity: DEFAULT_RULES.quantity,
    note: '改為「決策後第一個收盤價」成交；設定手續費、稅與最低現金。' });
  log(`＋ 規則 ${rules.version}`);
}

/* ---------- 行情 ---------- */
const cache = new Map();
const memo = (key, fn) => { if (!cache.has(key)) cache.set(key, fn()); return cache.get(key); };
// 成交與目前估值：台股以證交所官方收盤為主
const closesFor = (inst) => { const i = instrumentOf(inst); return memo(`c:${i.currency}:${i.symbol}`, () =>
  dailyCloses(i, { now: NOW_MS, log }).then((rows) => rows.filter((r) => ms(r.close_at) <= NOW_MS))
    .catch((e) => { log(`  ! ${i.symbol} 報價讀取失敗：${e.message}`); return []; })); };
// 每日資產曲線與基準：較早的歷史用 Yahoo（一次取兩年），最近兩個月以官方收盤（證交所）覆蓋。
// Yahoo 的長期日線常缺最新一天的台股收盤，只用 Yahoo 會把基準報酬算成 0。
const historyFor = (inst) => { const i = instrumentOf(inst); return memo(`h:${i.currency}:${i.symbol}`, async () => {
  let yahoo = [];
  const tickers = i.currency === 'TWD' ? [`${i.symbol}.TW`, `${i.symbol}.TWO`] : [i.symbol];
  for (const t of tickers) { try { const { rows } = await yahooDailyCloses(t, { now: NOW_MS }); if (rows.length) { yahoo = rows; break; } } catch { /* 下一個 */ } }
  const official = await closesFor(i);
  const byDate = new Map(yahoo.map((r) => [r.date, r]));
  for (const r of official) byDate.set(r.date, r); // 同一天以官方收盤為準
  const merged = [...byDate.values()].sort((a, b) => ms(a.close_at) - ms(b.close_at));
  return merged.length ? merged : dailyCloses(i, { now: NOW_MS, since: portfolio.createdAt }).catch(() => []);
}); };
const fxRows = () => memo('fx', () => usdTwdCloses({ now: NOW_MS }));
async function fxAt(iso) {
  const row = closeAtOrBefore(await fxRows(), iso);
  if (!row) throw Error(`取不到 ${iso} 之前的美元兌台幣匯率`);
  return row;
}

/* ---------- 帳務（依實際發生時間排序，而非登錄順序） ---------- */
const ECON = new Set(['CASH_FLOW', 'FX', 'FILL', 'DIVIDEND', 'SPLIT']);
const effTime = (e) => e.filled_at || e.effective_at || e.at;
const econUpTo = (iso) => events.filter((e) => ECON.has(e.type) && ms(effTime(e)) <= ms(iso)).sort((a, b) => ms(effTime(a)) - ms(effTime(b)));
const stateAt = (iso) => projectLedger(econUpTo(iso), { startingCapitalTwd: ledger.startingCapitalTwd, valuation: false });
const keyOf = (o) => `${o.market}:${o.symbol}:${o.currency}`;

/* ---------- 結算 ---------- */
const closedStatus = new Set(['EXPIRED', 'CANCELLED', 'REJECTED']);
const isOpen = (o) => !events.some((e) => e.type === 'FILL' && e.order_id === o.id) && !events.some((e) => e.type === 'ORDER_STATUS' && e.order_id === o.id && closedStatus.has(e.status));
function quoteEvent(o, row) {
  const id = `Q-CLOSE-${o.market}-${o.symbol}-${row.date}`;
  return events.find((e) => e.id === id) || add({ id, type: 'QUOTE', kind: 'CLOSE', at: recordedAt(), market: o.market, symbol: o.symbol, currency: o.currency,
    trading_date: row.date, timestamp: row.close_at, observed_at: NOW, price: row.close, volume: row.volume ?? null, provider: row.provider, source_url: row.source_url });
}
function reject(o, status, reasons) {
  add({ id: `${o.id}-${status}`, type: 'ORDER_STATUS', at: recordedAt(), order_id: o.id, status, reasons });
  log(`  × ${o.id} ${o.side} ${o.symbol}：${status}（${reasons.join('；')}）`);
}

/** 結算所有「第一個收盤」不晚於 untilIso 的未成交委託 */
async function settleUpTo(untilIso) {
  const open = events.filter((e) => e.type === 'ORDER' && isOpen(e)).sort((a, b) => ms(a.order_created_at) - ms(b.order_created_at));
  const due = [];
  for (const o of open) {
    const row = firstCloseAfter(await closesFor(o), o.order_created_at);
    if (row && ms(row.close_at) <= ms(untilIso)) due.push({ o, row });
  }
  due.sort((a, b) => ms(a.row.close_at) - ms(b.row.close_at));
  for (const { o, row } of due) {
    const quote = quoteEvent(o, row);
    const result = validateSimulatedFill(o, quote);
    if (result.status === 'PENDING') { log(`  … ${o.id}：${result.alerts.join('；')}`); continue; }
    if (result.status !== 'FILLED_SIMULATED') { reject(o, result.status, result.alerts); continue; }
    const fillAt = result.fill.filled_at;
    const fx = o.currency === 'TWD' ? null : await fxAt(fillAt);
    const rate = fx ? fx.close : 1;
    const gross = result.fill.quantity * result.fill.price;
    const costs = tradeCosts({ side: o.side, symbol: o.symbol, currency: o.currency, gross, fx: rate }, rules);
    const state = stateAt(fillAt);
    let fxEvent = null;
    if (o.side === 'sell') {
      const held = state.positions.get(keyOf(o))?.quantity || 0;
      if (held + 1e-9 < result.fill.quantity) { reject(o, 'REJECTED', [`收盤時持股 ${held} 不足賣出 ${result.fill.quantity}`]); continue; }
    } else {
      const needNative = gross + (costs.fees_twd + costs.taxes_twd) / rate;
      const haveNative = state.cash[o.currency] || 0;
      if (o.currency !== 'TWD' && haveNative < needNative - 1e-9) {
        const toAmount = Math.ceil((needNative - haveNative) * 100) / 100;
        const fromAmount = +(toAmount * rate).toFixed(2);
        const costTwd = +(fromAmount * (rules.fees?.fxSpread || 0)).toFixed(2);
        if ((state.cash.TWD || 0) < fromAmount + costTwd - 1e-9) { reject(o, 'REJECTED', ['收盤時台幣現金不足以換匯買進']); continue; }
        fxEvent = add({ id: `FX-${o.id}`, type: 'FX', at: recordedAt(), effective_at: fillAt, from_currency: 'TWD', to_currency: o.currency, from_amount: fromAmount, to_amount: toAmount,
          rate, cost_twd: costTwd, rate_source: fx.provider, rate_source_url: fx.source_url, rate_timestamp: fx.close_at, note: '參考匯率外加換匯成本' });
      } else if (haveNative < needNative - 1e-9) { reject(o, 'REJECTED', [`收盤時現金不足（需 ${needNative.toFixed(0)}，有 ${haveNative.toFixed(0)}）`]); continue; }
    }
    const fill = add({ id: `F-${o.id}`, type: 'FILL', at: recordedAt(), decision_id: o.decision_id, order_id: o.id, evidence_id: quote.id,
      market: o.market, symbol: o.symbol, name: o.name, assetClass: o.assetClass, exchange: o.exchange, currency: o.currency, side: o.side,
      status: 'FILLED_SIMULATED', quantity: result.fill.quantity, price: result.fill.price, filled_at: fillAt,
      ...(o.currency !== 'TWD' ? { fx_rate_twd: rate } : {}), ...costs, fx_cost_twd: 0, ...(fxEvent ? { fx_event_id: fxEvent.id } : {}) });
    const after = stateAt(fillAt);
    fill.cash_after_currency = after.cash[o.currency];
    fill.position_after_quantity = after.positions.get(keyOf(o))?.quantity || 0;
    log(`  ✓ ${o.symbol} ${o.side} ${fill.quantity} @ ${fill.price} ${o.currency}（${row.date} 收盤，費用 NT$${costs.fees_twd + costs.taxes_twd}${fxEvent ? `，換匯 NT$${fxEvent.from_amount}` : ''}）`);
  }
}

/* ---------- 讀取決策 ---------- */
const slotToIso = (s) => {
  const m = String(s).trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T]+(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${m[1]}-${p(m[2])}-${p(m[3])}T${p(m[4])}:${m[5]}:00+08:00`;
};
function decisionsFromFile(p) {
  const raw = readJson(p);
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.decisions) ? raw.decisions : [raw];
  return list.map((d) => ({ ...d, _file: path.relative(fileURLToPath(root), path.resolve(p)) }));
}
const files = [];
if (opt('--decision')) files.push(opt('--decision'));
if (args.includes('--inbox') && fs.existsSync(file('inbox'))) {
  for (const f of fs.readdirSync(file('inbox')).sort()) if (f.endsWith('.json') && !f.endsWith('-context.json')) files.push(fileURLToPath(file(`inbox/${f}`)));
}
const recordedDecisions = events.filter((e) => e.type === 'DECISION');
const lastDecisionMs = Math.max(-Infinity, ...recordedDecisions.map((e) => ms(e.decision_at)));
const pendingDecisions = [];
for (const f of files) {
  let list;
  try { list = decisionsFromFile(f); } catch (e) { log(`  ! 無法讀取 ${f}：${e.message}`); continue; }
  for (const d of list) {
    let decidedAt = d.slot ? slotToIso(d.slot) : d.decidedAt || d.decision_at || null;
    // ChatGPT 實際產生決策的時間若晚於排程時段（排程延遲），以較晚者為準，避免用「決策前已公布」的收盤價成交
    const generatedAt = d.generatedAt ? (slotToIso(d.generatedAt) || d.generatedAt) : null;
    if (decidedAt && generatedAt && /(?:Z|[+-]\d\d:\d\d)$/.test(generatedAt) && ms(generatedAt) > ms(decidedAt)) decidedAt = tpe(ms(generatedAt));
    if (!decidedAt || !/(?:Z|[+-]\d\d:\d\d)$/.test(decidedAt) || !Number.isFinite(ms(decidedAt))) { log(`  ! 略過（缺少時段 slot，例如 "2026-12-02 03:00"）：${d._file}`); continue; }
    if (!d.summary) { log(`  ! 略過 ${d.slot || decidedAt}：缺少 summary（判斷摘要）`); continue; }
    // 排程可能提前幾分鐘觸發：slot 在 15 分鐘內、且 generatedAt 不晚於現在時接受；決策時間仍為 max(slot, generatedAt)，
    // 委託建立於 slot，因此只會用 slot 之後的收盤價成交，不會在 slot 到達前結算。
    const earlyOk = d.slot && ms(decidedAt) - NOW_MS <= 15 * 60000 && (!generatedAt || ms(generatedAt) <= NOW_MS + 60000);
    if (ms(decidedAt) < ms(startIso) || (ms(decidedAt) > NOW_MS + 60000 && !earlyOk)) { log(`  ! 略過 ${d.slot || decidedAt}：時段不在實驗期間或晚於現在`); continue; }
    const market = String(d.market || 'GLOBAL').toUpperCase();
    const slotIso = d.slot ? slotToIso(d.slot) : decidedAt; // 去重以 slot + market 為準
    const id = d.id || `D-${tpe(ms(slotIso)).slice(0, 16).replace(/[-:T]/g, '')}-${market}`;
    if (events.some((e) => e.id === id) || pendingDecisions.some((x) => x.id === id)) continue; // 已登錄，重複貼上時直接略過
    if (ms(decidedAt) <= lastDecisionMs) { log(`  ! 略過 ${d.slot || decidedAt}：早於已登錄的最後一筆決策（${tpe(lastDecisionMs).slice(0, 16)}），請依時間順序登錄`); continue; }
    pendingDecisions.push({ ...d, id, market, decidedAt, generatedIso: generatedAt && Number.isFinite(ms(generatedAt)) ? generatedAt : null });
  }
}
pendingDecisions.sort((a, b) => ms(a.decidedAt) - ms(b.decidedAt));

/* ---------- 依時間順序：先結算到該時段，再登錄該時段的決策 ---------- */
async function priceAt(inst, at) {
  const row = closeAtOrBefore(await closesFor(inst), at);
  const fx = inst.currency === 'TWD' ? 1 : (await fxAt(at)).close;
  return { row, fx };
}
async function equityAt(at) {
  const st = stateAt(at);
  const fx = (await fxAt(at)).close;
  let total = Object.entries(st.cash).reduce((s, [c, a]) => s + a * (c === 'TWD' ? 1 : fx), 0);
  for (const p of st.positions.values()) if (p.quantity > 0) { const { row, fx: f } = await priceAt(p, at); total += p.quantity * (row?.close || 0) * f; }
  return { equityTwd: total, state: st };
}

let aiRunAt = portfolio.lastRunAt ?? null;
for (const d of pendingDecisions) {
  await settleUpTo(d.decidedAt);
  const T = d.decidedAt;
  const rawOrders = Array.isArray(d.orders) ? d.orders : [];
  const action = d.action || (!rawOrders.length ? 'no_trade' : rawOrders.every((o) => String(o.side).toLowerCase() === 'buy') ? 'buy' : rawOrders.every((o) => String(o.side).toLowerCase() === 'sell') ? 'sell' : 'rebalance');
  const source = d.source || (d.model && !d.chatgptLink ? `GitHub Models（${d.model}）` : 'ChatGPT App');
  add({ id: d.id, type: 'DECISION', at: recordedAt(), decision_at: T, slot: d.slot || null, scheduled_at: d.scheduledAt || null, started_at: d.startedAt || null,
    generated_at: d.generatedIso ? tpe(ms(d.generatedIso)) : d.generatedAt || null, generated_at_raw: d.generatedAt || null, title: d.title || (d.market === 'US' ? '美股盤中檢查' : d.market === 'TW' ? '台股收盤前檢查' : '投資組合檢查'), action, market: d.market,
    symbols: d.symbols || [...new Set(rawOrders.map((o) => String(o.symbol).toUpperCase()))], summary: d.summary,
    details: d.details, observations: d.observations, risks: d.risks, nextSteps: d.nextSteps, confidence: d.confidence ?? null,
    source, model: d.model || null, chatgpt_link: /^https:\/\//.test(d.chatgptLink || '') ? d.chatgptLink : null, input_file: d._file });
  aiRunAt = tpe(Math.min(ms(d.startedAt || d.generatedIso || T), NOW_MS));
  log(`＋ ${tpe(ms(T)).slice(0, 16).replace('T', ' ')} ${d.market} 決策（${action}）：${d.summary}`);

  if (!rawOrders.length) continue;
  const { equityTwd, state } = await equityAt(T);
  const pending = events.filter((e) => e.type === 'ORDER' && isOpen(e)).map((o) => ({ ...o }));
  for (const [i, ro] of rawOrders.entries()) {
    const side = String(ro.side || '').toLowerCase();
    const inst = instrumentOf({ market: String(ro.market || d.market).toUpperCase(), symbol: String(ro.symbol || '').trim().toUpperCase().replace(/\.(TW|TWO)$/, ''), currency: ro.currency });
    const { row, fx } = await priceAt(inst, T);
    let qty = Number(ro.quantity);
    if (!(qty > 0) && Number(ro.amountTwd) > 0 && row) qty = normalizeQuantity(Number(ro.amountTwd) / (row.close * fx), inst.currency, rules);
    const orderType = String(ro.orderType || ro.order_type || 'MARKET').toUpperCase();
    const o = add({ id: `O-${d.id.replace(/^D-/, '')}-${i + 1}`, type: 'ORDER', at: recordedAt(), decision_id: d.id,
      market: inst.market, symbol: inst.symbol, name: ro.name || null, assetClass: ro.assetClass || null, exchange: ro.exchange || null, currency: inst.currency,
      side, status: 'PENDING', planned_quantity: qty, order_type: orderType, limit_price: orderType === 'LIMIT' ? Number(ro.limitPrice ?? ro.limit_price) : null,
      reason: ro.reason || null, chatgpt_price: Number(ro.price) > 0 ? Number(ro.price) : null, chatgpt_amount_twd: Number(ro.amountTwd) > 0 ? Number(ro.amountTwd) : null,
      scheduled_at: d.scheduledAt || null, started_at: d.startedAt || null,
      quote_timestamp: row?.close_at || null, reference_price: row?.close || null, reference_source_url: row?.source_url || null,
      decision_at: T, order_created_at: T });
    const check = preTradeCheck({ order: o, refPrice: row?.close, fx, state, equityTwd, pending, rules });
    if (!check.ok) { reject(o, 'REJECTED', check.reasons); continue; }
    o.estimated_cost_twd = check.estimated_cost_twd ?? null;
    pending.push({ ...o });
    log(`  ＋ 委託 ${side} ${o.symbol} ${qty}（參考收盤 ${row.close} ${inst.currency}${o.limit_price ? `，限價 ${o.limit_price}` : ''}）`);
  }
}
await settleUpTo(NOW);

/* ---------- 估值、基準與每日資產曲線 ---------- */
const BENCH = [{ name: '0050', market: 'TW', symbol: '0050' }, { name: 'VT', market: 'US', symbol: 'VT' }];
async function quotesAt(cutoff, { official = false } = {}) {
  const st = stateAt(cutoff);
  const fx = await fxAt(cutoff);
  const quotes = { 'FX:USD:TWD': { price: fx.close, timestamp: fx.close_at, provider: fx.provider, source_url: fx.source_url } };
  for (const p of st.positions.values()) if (p.quantity > 0) {
    const rows = official ? await closesFor(p) : await historyFor(p);
    const row = closeAtOrBefore(rows, cutoff) || closeAtOrBefore(await closesFor(p), cutoff);
    if (!row) throw Error(`取不到 ${p.symbol} 在 ${cutoff} 之前的收盤價`);
    quotes[keyOf(p)] = { price: row.close, fx_rate_twd: p.currency === 'TWD' ? 1 : fx.close, timestamp: row.close_at, provider: row.provider, source_url: row.source_url };
  }
  return quotes;
}
const value = (cutoff, quotes) => projectLedger(econUpTo(cutoff), { startingCapitalTwd: ledger.startingCapitalTwd, quotes });

const quotes = await quotesAt(NOW, { official: true });
const benchmarks = [];
const benchRows = {};
for (const b of BENCH) {
  try {
    const rows = await historyFor(b);
    benchRows[b.name] = rows;
    const base = closeAtOrBefore(rows, startIso), last = closeAtOrBefore(rows, NOW);
    if (!base || !last) continue;
    benchmarks.push({ name: b.name, returnPct: +(100 * (last.close / base.close - 1)).toFixed(4), asOf: last.close_at, provider: last.provider, source_url: last.source_url,
      base_date: base.date, base_price: base.close, note: '實驗開始前最後收盤買入持有，原幣價格報酬' });
  } catch (e) { log(`  ! 基準 ${b.name} 讀取失敗：${e.message}`); }
}
// 每日資產：從實驗開始日到今天，每天以「當日結束時」的帳本與已公布收盤價重算（補登後曲線自動更新）
const today = localDate(NOW, 'Asia/Taipei');
const snapshots = [], cashRatioSnapshots = [], benchmarkSnapshots = [];
for (let d = portfolio.createdAt; d <= today; d = localDate(tpe(ms(`${d}T12:00:00+08:00`) + 86400000), 'Asia/Taipei')) {
  const cutoff = d === today ? NOW : `${d}T23:59:59+08:00`;
  const r = value(cutoff, d === today ? quotes : await quotesAt(cutoff));
  snapshots.push({ date: d, equityTwd: +r.equityTwd.toFixed(2), asOf: cutoff });
  cashRatioSnapshots.push({ date: d, cashPct: r.equityTwd ? +(100 * r.cashTwd / r.equityTwd).toFixed(4) : null });
  for (const b of benchmarks) {
    const row = closeAtOrBefore(benchRows[b.name], cutoff);
    if (row) benchmarkSnapshots.push({ name: b.name, date: d, equityTwd: +(ledger.startingCapitalTwd * row.close / b.base_price).toFixed(2), asOf: row.close_at, provider: row.provider, source_url: row.source_url });
  }
}
const src = (market, name, url, delay, license) => ({ market, name, url, status: 'connected', delay_status: delay, last_updated_at: NOW, license_status: license });
/* ---------- 排程缺漏偵測（只能偵測 GitHub 沒收到；無法重新觸發 ChatGPT） ---------- */
const decisions = events.filter((e) => e.type === 'DECISION');
const check = scheduleCheck(NOW_MS, new Set(decisions.map((e) => e.id)), Math.max(-Infinity, ...decisions.map((e) => ms(e.decision_at))));
for (const m of check.missing.filter((x) => x.status === 'awaiting')) log(`  ! 排程缺漏：尚未收到 ${m.slot} ${m.market} 的 ChatGPT 決策（應於時段後 15 分鐘內寫入 inbox/）`);
const scheduleSummary = { ...check, checkedAt: NOW };

const valuation = { asOf: NOW, runAt: aiRunAt, notes, scheduleCheck: scheduleSummary, quotes, benchmarks, snapshots, cashRatioSnapshots, benchmarkSnapshots,
  dataSources: [
    src('TW', SOURCES.TWSE.name, SOURCES.TWSE.home, 'close', '官方公開資料；僅用於非商業研究展示'),
    src('US', SOURCES.YAHOO.name, SOURCES.YAHOO.home, 'close', '公開網站資料；非授權即時行情，僅取收盤價'),
    src('GOLD', `黃金 ETF：美股 ${SOURCES.YAHOO.name}／台股 ${SOURCES.TWSE.name}`, SOURCES.YAHOO.home, 'close', '同上'),
    src('FX', 'USD/TWD 參考匯率（Yahoo TWD=X）', 'https://finance.yahoo.com/quote/TWD=X/', 'reference', '參考匯率，非銀行牌告；另計 0.1% 換匯成本'),
  ] };

const st = stateAt(NOW);
log(`\n現金：${Object.entries(st.cash).map(([c, a]) => `${c} ${a.toFixed(2)}`).join('、')}；持股：${[...st.positions.values()].filter((p) => p.quantity > 0).map((p) => `${p.symbol}×${p.quantity}`).join('、') || '無'}；總資產 NT$${snapshots.at(-1).equityTwd.toLocaleString()}`);
log(`新增帳本事件 ${additions.length} 筆`);

/* ---------- 寫入與發布 ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-'));
const eventsFile = path.join(tmp, 'events.json'), valuationFile = path.join(tmp, 'valuation.json');
fs.writeFileSync(eventsFile, JSON.stringify(additions, null, 2));
fs.writeFileSync(valuationFile, JSON.stringify(valuation, null, 2));
const node = (script, extra = []) => execFileSync(process.execPath, [fileURLToPath(new URL(script, root)), ...extra], { stdio: 'pipe', encoding: 'utf8', env: process.env });

if (additions.length) log(node('scripts/import-events.mjs', [eventsFile]).trim());
if (!WRITE) { log('\n試跑完成（未寫入）。確認無誤後加上 --write。'); process.exit(0); }

const backupLedger = fs.readFileSync(file('data/ledger.json'));
const backupPortfolio = fs.readFileSync(file('data/portfolio.json'));
try {
  if (additions.length) node('scripts/import-events.mjs', [eventsFile, '--write']);
  log(node('scripts/publish.mjs', ['--valuation', valuationFile, '--write']).trim());
  log(node('scripts/validate-data.mjs').trim());
  log('\n完成：已更新 data/ledger.json 與 data/portfolio.json。');
} catch (e) {
  fs.writeFileSync(file('data/ledger.json'), backupLedger);
  fs.writeFileSync(file('data/portfolio.json'), backupPortfolio);
  console.error('\n發布失敗，已還原帳本與 portfolio.json：\n' + (e.stderr || e.message));
  process.exit(1);
}
