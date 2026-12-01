import fs from 'node:fs';
import { TRADE_STATUSES, verifyFillChain } from '../lib/trade-validation.mjs';

const inputPath = process.argv[2];
const write = process.argv.includes('--write');
if (!inputPath) throw Error('Usage: node scripts/import-events.mjs <events.json> [--write]');
const file = new URL('../data/ledger.json', import.meta.url);
const ledger = JSON.parse(fs.readFileSync(file, 'utf8'));
const currentPortfolio = JSON.parse(fs.readFileSync(new URL('../data/portfolio.json', import.meta.url), 'utf8'));
if (new Set(ledger.events.map((e) => e.id)).size !== ledger.events.length) throw Error('existing ledger contains duplicate IDs');
const incoming = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
if (!Array.isArray(incoming)) throw Error('input must be an array of events');
const known = new Map(ledger.events.map((e) => [e.id, e]));
const additions = [];
let lastEventTime = ledger.events.length ? Date.parse(ledger.events.at(-1).at) : -Infinity;
for (const event of incoming) {
  if (!event.id || !event.type || !event.at || !Number.isFinite(Date.parse(event.at))) throw Error('event ID, type and timestamp required');
  if (known.has(event.id)) {
    if (JSON.stringify(known.get(event.id)) !== JSON.stringify(event)) throw Error(`historical event changed: ${event.id}; append a correction event`);
    continue; // idempotent retry
  }
  if (additions.some((e) => e.id === event.id)) throw Error(`duplicate input ID: ${event.id}`);
  if (Date.parse(event.at) < lastEventTime) throw Error(`events must be appended in time order: ${event.id}`);
  lastEventTime = Date.parse(event.at);
  if (event.type === 'ORDER' && !['PROPOSED', 'PENDING'].includes(event.status)) throw Error(`initial order status invalid: ${event.id}`);
  if (event.type === 'ORDER_STATUS' && !['PENDING', 'EXPIRED', 'CANCELLED', 'REJECTED'].includes(event.status)) throw Error(`order transition invalid: ${event.id}`);
  if (event.type === 'QUOTE' && (event.kind !== 'CLOSE' || !/(?:Z|[+-]\d\d:\d\d)$/.test(event.timestamp || '') || !/(?:Z|[+-]\d\d:\d\d)$/.test(event.observed_at || '') || Date.parse(event.observed_at) < Date.parse(event.timestamp) || !(event.price > 0) || !/^https:\/\//.test(event.source_url || ''))) throw Error(`close quote invalid: ${event.id}`);
  if (event.type === 'DECISION' && (!event.decision_at || !Number.isFinite(Date.parse(event.decision_at)) || !event.summary)) throw Error(`decision requires decision_at and summary: ${event.id}`);
  if (event.type === 'RULE_CHANGE' && (!event.version || !event.effectiveAt || !Number.isFinite(Date.parse(event.effectiveAt)) || Date.parse(event.effectiveAt) < Date.parse(event.at) || !Number.isFinite(event.maxPositionPct) || event.maxPositionPct <= 0 || event.maxPositionPct > 100 || !Number.isFinite(event.minCashPct) || event.minCashPct < 0 || event.minCashPct > 100 || !event.feeSchedule || !event.fillPolicy)) throw Error(`rule change invalid or retroactive: ${event.id}`);
  if (event.type === 'FILL') {
    if (!TRADE_STATUSES.includes(event.status) || !['FILLED_SIMULATED', 'PARTIALLY_FILLED'].includes(event.status)) throw Error(`fill status invalid: ${event.id}`);
    if (!event.decision_id || !event.order_id || !event.evidence_id) throw Error(`fill evidence missing: ${event.id}`);
    if (!Number.isFinite(event.cash_after_currency) || !Number.isFinite(event.position_after_quantity)) throw Error(`post-fill balances missing: ${event.id}`);
    if (!Number.isFinite(event.fees_twd) || event.fees_twd < 0 || !Number.isFinite(event.taxes_twd) || event.taxes_twd < 0 || !Number.isFinite(event.fx_cost_twd) || event.fx_cost_twd < 0) throw Error(`explicit nonnegative costs required: ${event.id}`);
    if (event.currency !== 'TWD' && (!Number.isFinite(event.fx_rate_twd) || event.fx_rate_twd <= 0)) throw Error(`FX rate required: ${event.id}`);
    if (event.fx_cost_twd > 0 && !event.fx_event_id) throw Error(`FX cost must link to FX event: ${event.id}`);
  }
  if (event.type === 'CORRECTION' && (!event.corrects_event_id || !event.reason)) throw Error(`correction reference and reason required: ${event.id}`);
  additions.push(event);
}
for (const event of additions) {
  if (event.type === 'FILL') verifyFillChain([...ledger.events, ...additions], event);
  if (event.type === 'ORDER_STATUS') {
    const order = [...ledger.events, ...additions].find((e) => e.id === event.order_id && e.type === 'ORDER');
    if (!order || Date.parse(event.at) < Date.parse(order.order_created_at)) throw Error(`order transition lacks prior order: ${event.id}`);
  }
  if (event.type === 'FILL' && event.fx_cost_twd > 0 && ![...ledger.events, ...additions].some((e) => e.id === event.fx_event_id && e.type === 'FX' && e.cost_twd >= event.fx_cost_twd)) throw Error(`FX cost link invalid: ${event.id}`);
  if (event.type === 'CORRECTION' && ![...ledger.events, ...additions].some((e) => e.id === event.corrects_event_id)) throw Error(`unknown corrected event: ${event.id}`);
}
for (const order of [...ledger.events, ...additions].filter((e) => e.type === 'ORDER')) {
  const filled = [...ledger.events, ...additions].filter((e) => e.type === 'FILL' && e.order_id === order.id).reduce((sum, e) => sum + e.quantity, 0);
  if (filled > order.planned_quantity + 1e-8) throw Error(`order overfilled: ${order.id}`);
}
const ruleVersions = [...ledger.events, ...additions].filter((e) => e.type === 'RULE_CHANGE').map((e) => e.version);
if (new Set(ruleVersions).size !== ruleVersions.length) throw Error('duplicate rule version');
if (additions.some((e) => e.type === 'RULE_CHANGE' && (currentPortfolio.rulesHistory || []).some((r) => r.version === e.version))) throw Error('rule version already published');
console.log(`${additions.length} new events, ${incoming.length - additions.length} already present; ${write ? 'writing' : 'dry run'}`);
if (write && additions.length) {
  const temp = new URL('../data/ledger.json.tmp', import.meta.url);
  fs.writeFileSync(temp, JSON.stringify({ ...ledger, events: [...ledger.events, ...additions] }, null, 2) + '\n');
  fs.renameSync(temp, file);
}
