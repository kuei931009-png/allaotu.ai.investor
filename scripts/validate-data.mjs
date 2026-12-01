import fs from 'node:fs';
import { reconcilePortfolio } from '../lib/accounting.mjs';
import { TRADE_STATUSES, verifyFillChain } from '../lib/trade-validation.mjs';

const p = JSON.parse(fs.readFileSync(new URL('../data/portfolio.json', import.meta.url), 'utf8'));
const ledger = JSON.parse(fs.readFileSync(new URL('../data/ledger.json', import.meta.url), 'utf8'));
if (p.schemaVersion !== 1 || ledger.schemaVersion !== 1) throw Error('unsupported schema version');
if (!Array.isArray(p.holdings) || !Array.isArray(p.trades) || !Array.isArray(p.orders) || !Array.isArray(p.journal)) throw Error('missing public arrays');
if (!Array.isArray(ledger.events)) throw Error('ledger.events must be an array');
if (!Number.isFinite(p.startingCapitalTwd) || p.startingCapitalTwd <= 0 || !Number.isFinite(p.cumulativePnlTwd) || !Number.isFinite(p.returnPct) || !Number.isFinite(p.maxDrawdownPct)) throw Error('published financial fields missing');
// 第一筆快照必須是實驗起始日；當日若已成交，金額為當日最新估值（本金另存於 startingCapitalTwd）。
if (!Array.isArray(p.snapshots) || !p.snapshots.length || p.snapshots[0].date !== p.createdAt) throw Error('initial snapshot missing or not on experiment start date');
if (p.snapshots.length === 1 && !p.trades.length && p.snapshots[0].equityTwd !== p.startingCapitalTwd) throw Error('initial snapshot changed without any trade');
if (p.snapshots.some((s) => s.date < p.createdAt)) throw Error('snapshot before experiment start');
reconcilePortfolio(p);
if (Math.abs(p.investedTwd - p.holdings.reduce((sum, h) => sum + h.marketValueTwd, 0)) > 0.01) throw Error('investedTwd mismatch');
if (Math.abs(p.cumulativePnlTwd - (p.equityTwd - p.startingCapitalTwd)) > 0.01 || Math.abs(p.returnPct - 100 * (p.equityTwd - p.startingCapitalTwd) / p.startingCapitalTwd) > 1e-6) throw Error('published return mismatch');
const ids = new Set();
for (const event of ledger.events) {
  if (!event.id || ids.has(event.id)) throw Error(`duplicate or missing ledger event ID: ${event.id}`);
  ids.add(event.id);
  if (event.type === 'FILL') verifyFillChain(ledger.events, event);
  if (event.type === 'ORDER_STATUS' && !ledger.events.some((e) => e.id === event.order_id && e.type === 'ORDER')) throw Error(`orphan order status: ${event.id}`);
  if (event.type === 'FILL' && (!Number.isFinite(event.fees_twd) || !Number.isFinite(event.taxes_twd) || !Number.isFinite(event.fx_cost_twd))) throw Error(`fill costs missing: ${event.id}`);
}
for (const order of ledger.events.filter((e) => e.type === 'ORDER')) {
  const filled = ledger.events.filter((e) => e.type === 'FILL' && e.order_id === order.id).reduce((sum, e) => sum + e.quantity, 0);
  if (filled > order.planned_quantity + 1e-8) throw Error(`order overfilled: ${order.id}`);
}
const publicIds = new Set();
const decisionIds = new Set();
for (const decision of p.journal) {
  if (!decision.id || decisionIds.has(decision.id)) throw Error(`duplicate or missing decision ID: ${decision.id}`);
  decisionIds.add(decision.id);
}
for (const t of [...p.trades, ...p.orders]) {
  if (!t.id || publicIds.has(t.id)) throw Error(`duplicate or missing transaction ID: ${t.id}`);
  publicIds.add(t.id);
  if (!TRADE_STATUSES.includes(t.status)) throw Error(`invalid trade status: ${t.id}`);
  if (['FILLED_SIMULATED', 'PARTIALLY_FILLED'].includes(t.status)) {
    if (!Number.isFinite(t.cash_after_currency) || !Number.isFinite(t.position_after_quantity)) throw Error(`post-fill balances missing: ${t.id}`);
    if (!ids.has(t.id)) throw Error(`public fill missing from ledger: ${t.id}`);
    verifyFillChain(ledger.events, ledger.events.find((event) => event.id === t.id));
  }
}
const snapshotDates = (p.snapshots || []).map((s) => s.date);
if (new Set(snapshotDates).size !== snapshotDates.length || snapshotDates.some((date, i) => i && date < snapshotDates[i - 1])) throw Error('snapshots duplicate or out of order');
let peak = p.startingCapitalTwd, maxDrawdown = 0;
for (const [index, snapshot] of (p.snapshots || []).entries()) {
  peak = Math.max(peak, snapshot.equityTwd);
  const drawdown = 100 * (snapshot.equityTwd - peak) / peak;
  maxDrawdown = Math.min(maxDrawdown, drawdown);
  if (p.drawdownSnapshots?.length && (p.drawdownSnapshots[index]?.date !== snapshot.date || Math.abs(p.drawdownSnapshots[index].drawdownPct - drawdown) > 1e-6)) throw Error('drawdown curve mismatch');
}
if (Math.abs(p.maxDrawdownPct - maxDrawdown) > 1e-6) throw Error('max drawdown mismatch');
if (new Set((p.rulesHistory || []).map((r) => r.version)).size !== (p.rulesHistory || []).length) throw Error('duplicate public rule version');
for (const b of [...(p.benchmarks || []), ...(p.benchmarkSnapshots || [])]) {
  if (!b.provider || !/^https:\/\//.test(b.source_url || '') || !b.name || !b.asOf || !Number.isFinite(Date.parse(b.asOf))) throw Error('benchmark missing verifiable source or time');
}
console.log(`ORBIT data valid: ${p.holdings.length} holdings, ${p.trades.length} trades, ${ledger.events.length} ledger events`);
