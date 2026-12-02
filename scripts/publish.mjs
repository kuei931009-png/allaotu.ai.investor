import fs from 'node:fs';
import { projectLedger, reconcilePortfolio } from '../lib/accounting.mjs';
import { verifyFillChain } from '../lib/trade-validation.mjs';

const args = process.argv.slice(2);
const input = args[args.indexOf('--valuation') + 1];
const write = args.includes('--write');
if (!input || input.startsWith('--')) throw Error('Usage: node scripts/publish.mjs --valuation <verified-valuation.json> [--write]');
const portfolioFile = new URL('../data/portfolio.json', import.meta.url);
const ledger = JSON.parse(fs.readFileSync(new URL('../data/ledger.json', import.meta.url), 'utf8'));
const previous = JSON.parse(fs.readFileSync(portfolioFile, 'utf8'));
const valuation = JSON.parse(fs.readFileSync(input, 'utf8'));
if (!valuation.asOf || !/(?:Z|[+-]\d\d:\d\d)$/.test(valuation.asOf) || !Number.isFinite(Date.parse(valuation.asOf))) throw Error('valuation.asOf requires a timezone timestamp');
if (Date.parse(valuation.asOf) > Date.now() + 60_000) throw Error('valuation.asOf is in the future');
if (previous.lastDataUpdateAt && Date.parse(valuation.asOf) < Date.parse(previous.lastDataUpdateAt)) throw Error('cannot publish an older valuation over newer public data');
if (!valuation.quotes || typeof valuation.quotes !== 'object') throw Error('valuation.quotes is required');
for (const [key, quote] of Object.entries(valuation.quotes)) {
  if (!quote.timestamp || !/(?:Z|[+-]\d\d:\d\d)$/.test(quote.timestamp) || !Number.isFinite(Date.parse(quote.timestamp)) || Date.parse(quote.timestamp) > Date.parse(valuation.asOf) || !quote.provider || !/^https:\/\//.test(quote.source_url || '')) throw Error(`unverifiable valuation quote: ${key}`);
}
for (const b of valuation.benchmarkSnapshots || []) {
  if (!b.name || !b.date || !b.asOf || !Number.isFinite(Date.parse(b.asOf)) || Date.parse(b.asOf) > Date.parse(valuation.asOf) || !Number.isFinite(b.equityTwd) || !b.provider || !/^https:\/\//.test(b.source_url || '')) throw Error('benchmark snapshot requires verifiable source, time and TWD equivalent');
}
for (const b of valuation.benchmarks || []) {
  if (!b.name || !b.asOf || !Number.isFinite(Date.parse(b.asOf)) || Date.parse(b.asOf) > Date.parse(valuation.asOf) || !Number.isFinite(b.returnPct) || !b.provider || !/^https:\/\//.test(b.source_url || '')) throw Error('benchmark return requires verifiable source and time');
}
for (const e of ledger.events) if (e.type === 'FILL') verifyFillChain(ledger.events, e);
if (ledger.events.some((e) => e.type === 'CASH_FLOW')) throw Error('external cash flows need flow-adjusted performance before publication');
const ruleChanges = ledger.events.filter((e) => e.type === 'RULE_CHANGE').sort((a, b) => Date.parse(a.effectiveAt) - Date.parse(b.effectiveAt));
const ruleAt = (at) => {
  const change = ruleChanges.filter((r) => Date.parse(r.effectiveAt) <= Date.parse(at)).at(-1);
  return change ? { version: change.version, effectiveAt: change.effectiveAt, maxPositionPct: change.maxPositionPct, minCashPct: change.minCashPct, feeSchedule: change.feeSchedule, fillPolicy: change.fillPolicy, fillPolicyCode: change.fillPolicyCode, fees: change.fees } : previous.rules;
};
for (const fill of ledger.events.filter((e) => e.type === 'FILL')) {
  const r = ruleAt(fill.filled_at);
  if (!r?.feeSchedule || /尚未設定/.test(r.feeSchedule) || !Number.isFinite(r.minCashPct)) throw Error(`fee schedule and minimum cash rule must be versioned before fill: ${fill.id}`);
}
const activeRules = ruleAt(valuation.asOf);
// 依實際發生時間（成交時刻）排序，補登的較早事件才會算在正確位置
const effTime = (e) => e.filled_at || e.effective_at || e.at;
const money = projectLedger(ledger.events.filter((e) => ['CASH_FLOW', 'FX', 'FILL', 'DIVIDEND', 'SPLIT'].includes(e.type)).sort((a, b) => Date.parse(effTime(a)) - Date.parse(effTime(b))), {
  startingCapitalTwd: ledger.startingCapitalTwd,
  quotes: valuation.quotes,
  receivablesTwd: valuation.receivablesTwd ?? 0,
  payablesTwd: valuation.payablesTwd ?? 0,
});
const exposureTwd = new Map();
for (const [currency, amount] of Object.entries(money.cashByCurrency)) {
  const rate = currency === 'TWD' ? 1 : valuation.quotes[`FX:${currency}:TWD`]?.price;
  exposureTwd.set(currency, (exposureTwd.get(currency) || 0) + amount * rate);
}
for (const holding of money.holdings) exposureTwd.set(holding.currency, (exposureTwd.get(holding.currency) || 0) + holding.marketValueTwd);
const currencyExposure = [...exposureTwd].filter(([, value]) => value > 0).map(([currency, valueTwd]) => ({ currency, valueTwd, pct: money.equityTwd ? 100 * valueTwd / money.equityTwd : null }));
// 單一標的上限與最低現金比例在「下單當下」檢查（scripts/run-cycle.mjs）。
// 之後的股價漲跌造成比例變動屬正常市場波動，不阻擋發布，交由 AI 自行再平衡。
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(valuation.asOf));
if (date < previous.createdAt) throw Error(`valuation date ${date} is before experiment start ${previous.createdAt}`);
// 每日快照 = 當日最新估值。同一天可有多次排程（03:00 美股、12:50 台股），
// 只允許更新「最後一天」的快照；更早的日期一律視為已封存，不可改寫。
const upsertDaily = (rows, row) => (rows.at(-1)?.date === row.date ? [...rows.slice(0, -1), row] : [...rows, row]);
// 每日資產曲線由帳本＋已公布收盤價完整重算（可重現，補登後自動更新）；當日最後一點以本次估值為準
function dailySeries(rows, field) {
  if (!Array.isArray(rows) || !rows.length) return null;
  rows.forEach((r, i) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || (i && r.date <= rows[i - 1].date)) throw Error('daily series must be sorted unique dates');
    if (r[field] !== null && !Number.isFinite(r[field])) throw Error(`invalid ${field} on ${r.date}`);
  });
  if (rows[0].date !== previous.createdAt || rows.at(-1).date !== date) throw Error('daily series must run from experiment start to valuation date');
  return rows;
}
let snapshots = dailySeries(valuation.snapshots, 'equityTwd');
if (snapshots) snapshots = [...snapshots.slice(0, -1), { ...snapshots.at(-1), equityTwd: money.equityTwd, asOf: valuation.asOf }];
else {
  const lastDate = (previous.snapshots || []).at(-1)?.date;
  if (lastDate && date < lastDate) throw Error(`snapshot ${date} is older than latest ${lastDate}`);
  snapshots = upsertDaily([...(previous.snapshots || [])], { date, equityTwd: money.equityTwd, asOf: valuation.asOf });
}
let peak = ledger.startingCapitalTwd, maxDrawdownPct = 0;
const drawdownSnapshots = [];
for (const s of snapshots) {
  peak = Math.max(peak, s.equityTwd);
  const drawdownPct = 100 * (s.equityTwd - peak) / peak;
  maxDrawdownPct = Math.min(maxDrawdownPct, drawdownPct);
  drawdownSnapshots.push({ date: s.date, drawdownPct });
}
const periodReturn = (period) => {
  const latest = snapshots.at(-1);
  const target = new Date(latest.date + 'T00:00:00Z');
  if (period === 'day') target.setUTCDate(target.getUTCDate() - 1);
  if (period === 'week') target.setUTCDate(target.getUTCDate() - 7);
  if (period === 'month') {
    const day = target.getUTCDate();
    target.setUTCDate(1);
    target.setUTCMonth(target.getUTCMonth() - 1);
    const endOfMonth = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, endOfMonth));
  }
  const prior = snapshots.find((s) => s.date === target.toISOString().slice(0, 10));
  return prior ? 100 * (latest.equityTwd - prior.equityTwd) / prior.equityTwd : null;
};
const periodReturns = { day: periodReturn('day'), week: periodReturn('week'), month: periodReturn('month') };
const newCashPct = money.equityTwd ? 100 * money.cashTwd / money.equityTwd : null;
const cashRatioSnapshots = dailySeries(valuation.cashRatioSnapshots, 'cashPct')?.map((r, i, a) => (i === a.length - 1 ? { ...r, cashPct: newCashPct } : r))
  || upsertDaily([...(previous.cashRatioSnapshots || [])], { date, cashPct: newCashPct });

// 排程時間：03:00 美股檢查（台北週二至週六，對應美股週一至週五盤中）、12:50 台股檢查（週一至週五）。
// 國定假日不在此推算，排程端若跳過某次檢查，下次發布會自動更新。
const REVIEW_SLOTS = valuation.reviewSlots || [{ time: '03:00', weekdays: [2, 3, 4, 5, 6] }, { time: '12:50', weekdays: [1, 2, 3, 4, 5] }];
function nextReviewAfter(iso) {
  const after = Date.parse(iso);
  const taipeiMidnight = Date.parse(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(after))}T00:00:00+08:00`);
  for (let day = 0; day < 8; day++) {
    for (const slot of [...REVIEW_SLOTS].sort((a, b) => a.time.localeCompare(b.time))) {
      const [h, m] = slot.time.split(':').map(Number);
      const at = taipeiMidnight + day * 86400000 + (h * 60 + m) * 60000;
      const weekday = new Date(at + 8 * 3600000).getUTCDay();
      if (at > after && slot.weekdays.includes(weekday)) return new Date(at + 8 * 3600000).toISOString().replace('Z', '+08:00').replace('.000', '');
    }
  }
  return null;
}
const runAt = valuation.runAt === undefined ? valuation.asOf : valuation.runAt; // null = 尚未有 AI 執行紀錄
if (runAt !== null && (!/(?:Z|[+-]\d\d:\d\d)$/.test(runAt) || Date.parse(runAt) > Date.parse(valuation.asOf))) throw Error('valuation.runAt must be a timezone timestamp not after asOf');
const benchmarkSnapshots = valuation.snapshots ? [] : [...(previous.benchmarkSnapshots || [])];
for (const row of valuation.benchmarkSnapshots || []) {
  const existing = benchmarkSnapshots.find((old) => old.name === row.name && old.date === row.date);
  if (existing && JSON.stringify(existing) !== JSON.stringify(row)) {
    if (row.date !== date) throw Error(`benchmark snapshot would change: ${row.name} ${row.date}`);
    benchmarkSnapshots.splice(benchmarkSnapshots.indexOf(existing), 1, row); // 當日最新值
  } else if (!existing) benchmarkSnapshots.push(row);
}
const journal = ledger.events.filter((e) => e.type === 'DECISION').map((e) => ({
  id: e.id, time: e.decision_at || e.at, recordedAt: e.at, slot: e.slot || null, source: e.source || null, chatgptLink: e.chatgpt_link || null, title: e.title, action: e.action,
  symbols: e.symbols || [], market: e.market, summary: e.summary,
  details: e.details, observations: e.observations, risks: e.risks, nextSteps: e.nextSteps, confidence: e.confidence,
  orders: ledger.events.filter((o) => o.type === 'ORDER' && o.decision_id === e.id).map((o) => o.id),
  pipeline: (() => {
    // SCHEDULE_TRIGGERED 由 ChatGPT 端掌握，網站無法觀察；以下四項以帳本與原始檔為依據
    const orderIds = ledger.events.filter((o) => o.type === 'ORDER' && o.decision_id === e.id).map((o) => o.id);
    const closed = orderIds.filter((id) => ledger.events.some((x) => (x.type === 'FILL' && x.order_id === id) || (x.type === 'ORDER_STATUS' && x.order_id === id && ['EXPIRED', 'CANCELLED', 'REJECTED'].includes(x.status))));
    return { decisionGenerated: e.generated_at || e.decision_at || null, githubFile: e.input_file || null, portfolioIngested: e.at,
      orderSettled: !orderIds.length ? 'NO_ORDERS' : closed.length === orderIds.length ? 'SETTLED' : 'PENDING', ordersTotal: orderIds.length, ordersClosed: closed.length };
  })(),
}));
const trades = ledger.events.filter((e) => e.type === 'FILL').map((e) => {
  const order = ledger.events.find((x) => x.id === e.order_id);
  const quote = ledger.events.find((x) => x.id === e.evidence_id);
  return { ...order, ...e, id: e.id, status: e.status, filled_quantity: e.quantity, fill_price: e.price,
    fill_quote_timestamp: quote.timestamp, provider: quote.provider, source_url: quote.source_url,
    feesTwd: e.fees_twd ?? 0, taxesTwd: e.taxes_twd ?? 0, fxCostTwd: e.fx_cost_twd ?? 0,
    amount: e.quantity * e.price };
});
const orders = ledger.events.filter((e) => e.type === 'ORDER').flatMap((order) => {
  const filledQty = trades.filter((trade) => trade.order_id === order.id).reduce((sum, trade) => sum + trade.filled_quantity, 0);
  if (filledQty >= order.planned_quantity) return [];
  const transition = ledger.events.filter((e) => e.type === 'ORDER_STATUS' && e.order_id === order.id).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  return [{ ...order, status: transition?.status || order.status, remaining_quantity: order.planned_quantity - filledQty }];
});
const published = {
  ...previous, cashTwd: money.cashTwd, investedTwd: money.investedTwd, equityTwd: money.equityTwd,
  cumulativePnlTwd: money.equityTwd - ledger.startingCapitalTwd,
  returnPct: 100 * (money.equityTwd - ledger.startingCapitalTwd) / ledger.startingCapitalTwd,
  todayChangeTwd: periodReturns.day === null ? null : snapshots.at(-1).equityTwd - snapshots.at(-2).equityTwd,
  maxDrawdownPct, realizedPnlTwd: money.realizedPnlTwd, unrealizedPnlTwd: money.unrealizedPnlTwd,
  receivablesTwd: money.receivablesTwd, payablesTwd: money.payablesTwd,
  totalFeesTwd: money.feesTwd, totalFxCostTwd: money.fxCostsTwd,
  currencyExposure,
  holdings: money.holdings.map((h) => ({ ...h, quantity: h.quantity,
    avgCost: h.costBasisNative / h.quantity,
    quoteStale: Date.parse(valuation.asOf) - Date.parse(h.quoteTimestamp) > (valuation.staleAfterMs ?? 86400000),
    returnPct: h.costBasisTwd ? 100 * h.unrealizedPnlTwd / h.costBasisTwd : null,
    weightPct: money.equityTwd ? 100 * h.marketValueTwd / money.equityTwd : null })),
  trades, orders, journal, snapshots, drawdownSnapshots, periodReturns, cashRatioSnapshots,
  benchmarkSnapshots, benchmarks: valuation.benchmarks || previous.benchmarks || [],
  dataSources: valuation.dataSources || previous.dataSources,
  lastRunNotes: Array.isArray(valuation.notes) ? valuation.notes.slice(0, 20) : [],
  scheduleCheck: valuation.scheduleCheck ?? previous.scheduleCheck ?? null,
  lastDataUpdateAt: valuation.asOf,
  lastRunAt: runAt,
  nextReviewAt: nextReviewAfter(valuation.asOf),
  status: trades.length ? 'active' : previous.status,
  rules: activeRules,
  rulesHistory: [...(previous.rulesHistory || []), ...ruleChanges.filter((r) => Date.parse(r.effectiveAt) <= Date.parse(valuation.asOf) && !(previous.rulesHistory || []).some((old) => old.version === r.version)).map((r) => ({ version: r.version, effectiveAt: r.effectiveAt, maxPositionPct: r.maxPositionPct, minCashPct: r.minCashPct, feeSchedule: r.feeSchedule, fillPolicy: r.fillPolicy, fillPolicyCode: r.fillPolicyCode, fees: r.fees, note: r.note || '' }))],
  ledgerVersion: `events:${ledger.events.length}`,
};
reconcilePortfolio(published);
console.log(`projection valid: ${money.equityTwd} TWD; ${trades.length} fills; ${snapshots.length} snapshots; ${write ? 'writing' : 'dry run'}`);
if (write) {
  const temp = new URL('../data/portfolio.json.tmp', import.meta.url);
  fs.writeFileSync(temp, JSON.stringify(published, null, 2) + '\n');
  fs.renameSync(temp, portfolioFile);
}
