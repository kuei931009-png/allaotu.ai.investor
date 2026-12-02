import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSimulatedFill, verifyFillChain } from '../lib/trade-validation.mjs';
import { projectLedger, reconcilePortfolio } from '../lib/accounting.mjs';
import { twseDailyCloses, yahooDailyCloses, zonedTime, firstCloseAfter, closeAtOrBefore } from '../lib/providers.mjs';
import { DEFAULT_RULES, tradeCosts, normalizeQuantity, preTradeCheck } from '../lib/rules.mjs';

const order = { id: 'O1', decision_id: 'D1', market: 'TW', symbol: '2330', currency: 'TWD', side: 'buy',
  planned_quantity: 10, order_type: 'MARKET', limit_price: null,
  quote_timestamp: '2026-11-30T13:30:00+08:00', decision_at: '2026-12-01T09:00:00+08:00',
  order_created_at: '2026-12-01T09:00:05+08:00' };
const close = { id: 'Q-CLOSE-TW-2330-2026-12-01', type: 'QUOTE', kind: 'CLOSE', market: 'TW', symbol: '2330', currency: 'TWD',
  trading_date: '2026-12-01', timestamp: '2026-12-01T13:30:00+08:00', observed_at: '2026-12-01T15:00:00+08:00',
  provider: 'TWSE', source_url: 'https://www.twse.com.tw/', price: 1000 };

test('next-close fill: only a close after the order can fill; no look-ahead', () => {
  assert.equal(validateSimulatedFill(order, null).status, 'PENDING');
  // 前一日收盤（早於委託）不能拿來成交
  assert.equal(validateSimulatedFill(order, { ...close, timestamp: '2026-11-30T13:30:00+08:00' }).status, 'PENDING');
  // 收盤前就「讀到」收盤價 → 不合理
  assert.equal(validateSimulatedFill(order, { ...close, observed_at: '2026-12-01T13:00:00+08:00' }).status, 'PENDING');
  const ok = validateSimulatedFill(order, close);
  assert.equal(ok.status, 'FILLED_SIMULATED');
  assert.equal(ok.fill.price, 1000);
  assert.equal(ok.fill.filled_at, close.timestamp);
  // 研究參考價晚於決策 → 拒絕
  assert.equal(validateSimulatedFill({ ...order, quote_timestamp: '2026-12-01T10:00:00+08:00' }, close).status, 'REJECTED');
});

test('limit orders fill only when the close meets the limit, otherwise expire', () => {
  const limit = { ...order, order_type: 'LIMIT', limit_price: 990 };
  assert.equal(validateSimulatedFill(limit, close).status, 'EXPIRED');
  assert.equal(validateSimulatedFill({ ...limit, limit_price: 1000 }, close).status, 'FILLED_SIMULATED');
  const sell = { ...order, side: 'sell', order_type: 'LIMIT', limit_price: 1001 };
  assert.equal(validateSimulatedFill(sell, close).status, 'EXPIRED');
});

test('fill chain must use the FIRST close after the order', () => {
  const events = [{ id: 'D1', type: 'DECISION', at: order.decision_at, decision_at: order.decision_at },
    { ...order, type: 'ORDER', at: order.order_created_at }, close,
    { id: 'F1', type: 'FILL', at: '2026-12-01T15:00:01+08:00', decision_id: 'D1', order_id: 'O1', evidence_id: close.id,
      market: 'TW', symbol: '2330', currency: 'TWD', side: 'buy', status: 'FILLED_SIMULATED', quantity: 10, price: 1000, filled_at: close.timestamp }];
  assert.equal(verifyFillChain(events, events[3]), true);
  // 跳過較早的收盤、改用之後較便宜的收盤 → 拒絕
  const later = { ...close, id: 'Q2', trading_date: '2026-12-02', timestamp: '2026-12-02T13:30:00+08:00', observed_at: '2026-12-02T15:00:00+08:00', price: 950 };
  const skip = [...events.slice(0, 3), later, { ...events[3], evidence_id: 'Q2', price: 950, filled_at: later.timestamp }];
  assert.throws(() => verifyFillChain(skip, skip[4]), /skipped an earlier close/);
  // 價格被竄改 → 拒絕
  assert.throws(() => verifyFillChain([...events.slice(0, 3), { ...events[3], price: 999 }], { ...events[3], price: 999 }), /next-close rule/);
});

test('Taiwan fees and taxes follow the versioned rules', () => {
  assert.deepEqual(tradeCosts({ side: 'buy', symbol: '2330', currency: 'TWD', gross: 10000 }), { fees_twd: 20, taxes_twd: 0 }); // 14.25 → 最低 20
  assert.deepEqual(tradeCosts({ side: 'buy', symbol: '0050', currency: 'TWD', gross: 20167.4 }), { fees_twd: 28, taxes_twd: 0 });
  assert.deepEqual(tradeCosts({ side: 'sell', symbol: '2330', currency: 'TWD', gross: 100000 }), { fees_twd: 142, taxes_twd: 300 });
  assert.deepEqual(tradeCosts({ side: 'sell', symbol: '0050', currency: 'TWD', gross: 100000 }), { fees_twd: 142, taxes_twd: 100 }); // ETF 0.1%
  assert.deepEqual(tradeCosts({ side: 'buy', symbol: 'VT', currency: 'USD', gross: 600, fx: 33 }), { fees_twd: 0, taxes_twd: 0 });
  assert.equal(normalizeQuantity(206.9, 'TWD'), 206);
  assert.equal(normalizeQuantity(3.123456, 'USD'), 3.1234);
});

test('pre-trade risk check blocks shorting, overspending and concentration', () => {
  const state = { cash: { TWD: 100000 }, positions: new Map() };
  const base = { market: 'TW', symbol: '2330', currency: 'TWD', side: 'buy', planned_quantity: 10 };
  assert.equal(preTradeCheck({ order: base, refPrice: 1000, fx: 1, state, equityTwd: 100000, pending: [] }).ok, true);
  assert.equal(preTradeCheck({ order: { ...base, planned_quantity: 40 }, refPrice: 1000, fx: 1, state, equityTwd: 100000, pending: [] }).ok, false); // 40% > 30%
  assert.equal(preTradeCheck({ order: { ...base, side: 'sell' }, refPrice: 1000, fx: 1, state, equityTwd: 100000, pending: [] }).ok, false); // 放空
  assert.equal(preTradeCheck({ order: { ...base, planned_quantity: 1.5 }, refPrice: 1000, fx: 1, state, equityTwd: 100000, pending: [] }).ok, false); // 台股非整數
  const reserved = [{ side: 'buy', market: 'TW', symbol: '0050', currency: 'TWD', planned_quantity: 1, estimated_cost_twd: 70000 }];
  assert.equal(preTradeCheck({ order: { ...base, planned_quantity: 28 }, refPrice: 1000, fx: 1, state, equityTwd: 100000, pending: reserved }).ok, false); // 未成交買單已占用現金
});

test('accounting: TWD buy/sell, USD purchase with FX, dividends and splits reconcile', () => {
  const events = [
    { id: 'B1', type: 'FILL', status: 'FILLED_SIMULATED', evidence_id: 'Q1', decision_id: 'D1', at: '2026-12-01T13:30:00+08:00', market: 'TW', symbol: '2330', currency: 'TWD', side: 'buy', quantity: 10, price: 100, fees_twd: 20 },
    { id: 'S1', type: 'FILL', status: 'FILLED_SIMULATED', evidence_id: 'Q3', decision_id: 'D2', at: '2026-12-02T13:30:00+08:00', market: 'TW', symbol: '2330', currency: 'TWD', side: 'sell', quantity: 4, price: 110, fees_twd: 20, taxes_twd: 1 },
    { id: 'FX1', type: 'FX', at: '2026-12-02T15:00:00+08:00', from_currency: 'TWD', to_currency: 'USD', from_amount: 3300, to_amount: 100, cost_twd: 3.3 },
    { id: 'UB1', type: 'FILL', status: 'FILLED_SIMULATED', evidence_id: 'Q4', decision_id: 'D3', at: '2026-12-02T15:00:01+08:00', market: 'US', symbol: 'VT', currency: 'USD', side: 'buy', quantity: 0.5, price: 150, fx_rate_twd: 33, fees_twd: 0 },
    { id: 'DIV1', type: 'DIVIDEND', at: '2026-12-03T11:00:00+08:00', currency: 'USD', amount: 1 },
    { id: 'SP1', type: 'SPLIT', at: '2026-12-03T12:00:00+08:00', market: 'US', symbol: 'VT', currency: 'USD', ratio: 2 },
  ];
  const quotes = { 'TW:2330:TWD': { price: 108, fx_rate_twd: 1, timestamp: '2026-12-03T13:30:00+08:00', provider: 'test' },
    'US:VT:USD': { price: 76, fx_rate_twd: 34, timestamp: '2026-12-03T05:00:00+08:00', provider: 'test' },
    'FX:USD:TWD': { price: 34, timestamp: '2026-12-03T05:00:00+08:00', provider: 'test' } };
  const r = projectLedger(events, { quotes });
  assert.equal(r.holdings.find((h) => h.symbol === 'VT').quantity, 1);
  assert.equal(r.fxCostsTwd, 3.3);
  assert.equal(reconcilePortfolio(r), true);
  assert.equal(r.equityTwd, +(r.cashTwd + r.investedTwd).toFixed(6));
  assert.throws(() => projectLedger([...events, events[0]], { quotes }), /duplicate event ID/);
  const st = projectLedger(events, { valuation: false });
  assert.equal(st.positions.get('TW:2330:TWD').quantity, 6);
});

test('providers: close timestamps carry the exchange time zone (DST aware) and skip unfinished bars', async () => {
  assert.equal(zonedTime('2026-12-01', '16:00', 'America/New_York'), '2026-12-01T16:00:00-05:00');
  assert.equal(zonedTime('2027-06-01', '16:00', 'America/New_York'), '2027-06-01T16:00:00-04:00');
  assert.equal(zonedTime('2026-12-01', '13:30', 'Asia/Taipei'), '2026-12-01T13:30:00+08:00');

  const twse = async () => ({ ok: true, json: async () => ({ stat: 'OK', data: [['115/11/30', '1,000', '0', '95', '97', '94', '96.90', '+1', '1', ''], ['115/12/01', '1,000', '0', '97', '99', '96', '97.90', '+1', '1', '']] }) });
  const rows = await twseDailyCloses('0050', { fetchImpl: twse, now: Date.parse('2026-12-01T15:00:00+08:00') });
  assert.equal(rows.at(-1).close, 97.9);
  assert.equal(rows.at(-1).close_at, '2026-12-01T13:30:00+08:00');
  assert.equal(firstCloseAfter(rows, '2026-12-01T09:00:00+08:00').date, '2026-12-01');
  assert.equal(closeAtOrBefore(rows, '2026-12-01T09:00:00+08:00').date, '2026-11-30');

  const t = (iso) => Date.parse(iso) / 1000;
  const yahoo = async () => ({ ok: true, json: async () => ({ chart: { result: [{ meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
    timestamp: [t('2026-11-30T09:30:00-05:00'), t('2026-12-01T09:30:00-05:00')], indicators: { quote: [{ close: [150.92, 151.5], volume: [1, 1] }] } }] } }) });
  const us = await yahooDailyCloses('VT', { fetchImpl: yahoo, now: Date.parse('2026-12-01T15:00:00-05:00') }); // 12/01 尚未收盤
  assert.deepEqual(us.rows.map((r) => r.date), ['2026-11-30']);
});

test('Yahoo daily bars are only used after the close has settled (Taiwan quotes are delayed ~20 min)', async () => {
  const t = (iso) => Date.parse(iso) / 1000;
  const tw = async () => ({ ok: true, json: async () => ({ chart: { result: [{ meta: { currency: 'TWD', exchangeTimezoneName: 'Asia/Taipei' },
    timestamp: [t('2026-12-01T09:00:00+08:00'), t('2026-12-02T09:00:00+08:00')], indicators: { quote: [{ close: [97.9, 97.0], volume: [1, 1] }] } }] } }) });
  // 13:39：收盤 9 分鐘，Yahoo 的 12/02 收盤（97.0）是延遲價，不可採用
  assert.deepEqual((await yahooDailyCloses('0050.TW', { fetchImpl: tw, now: Date.parse('2026-12-02T13:39:00+08:00') })).rows.map((r) => r.date), ['2026-12-01']);
  // 15:01：收盤 91 分鐘，可以採用
  assert.deepEqual((await yahooDailyCloses('0050.TW', { fetchImpl: tw, now: Date.parse('2026-12-02T15:01:00+08:00') })).rows.map((r) => r.date), ['2026-12-01', '2026-12-02']);
  // 美股收盤後 30 分鐘（台北 05:30 結算）仍可採用，不影響美股結算時間
  const us = async () => ({ ok: true, json: async () => ({ chart: { result: [{ meta: { currency: 'USD', exchangeTimezoneName: 'America/New_York' },
    timestamp: [t('2026-12-01T09:30:00-05:00')], indicators: { quote: [{ close: [152.25], volume: [1] }] } }] } }) });
  assert.equal((await yahooDailyCloses('VT', { fetchImpl: us, now: Date.parse('2026-12-01T16:30:00-05:00') })).rows.length, 1);
});

test('default rules are usable: fees and minimum cash are defined before the first fill', () => {
  assert.equal(DEFAULT_RULES.fillPolicy, 'NEXT_CLOSE');
  assert.ok(Number.isFinite(DEFAULT_RULES.minCashPct));
  assert.ok(DEFAULT_RULES.feeSchedule && !/尚未設定/.test(DEFAULT_RULES.feeSchedule));
});

test('ledger history is append-only and processed inbox files are immutable', async () => {
  const { assertAppendOnly, assertInboxImmutable } = await import('../lib/history.mjs');
  const a = { id: 'R1', type: 'RULE_CHANGE', fees: { TWD: { rate: 0.001425, min: 20 } } };
  const b = { id: 'D1', type: 'DECISION', summary: 'x' };
  const old = { startingCapitalTwd: 100000, events: [a, b] };
  assert.equal(assertAppendOnly(old, { startingCapitalTwd: 100000, events: [a, b, { id: 'D2' }] }).added, 1);
  // 鍵的順序不同不算修改
  assert.equal(assertAppendOnly(old, { startingCapitalTwd: 100000, events: [{ fees: { TWD: { min: 20, rate: 0.001425 } }, type: 'RULE_CHANGE', id: 'R1' }, b] }).added, 0);
  assert.throws(() => assertAppendOnly(old, { startingCapitalTwd: 100000, events: [a] }), /被刪除/);
  assert.throws(() => assertAppendOnly(old, { startingCapitalTwd: 100000, events: [a, { ...b, summary: '改過' }] }), /被修改/);
  assert.throws(() => assertAppendOnly(old, { startingCapitalTwd: 100000, events: [{ ...a, fees: { TWD: { rate: 0.001, min: 20 } } }, b] }), /被修改/); // 巢狀欄位也要檢查
  assert.throws(() => assertAppendOnly(old, { startingCapitalTwd: 999999, events: [a, b] }), /起始資金/);
  const processed = new Set(['inbox/2026-12-02_0300_US.json']);
  assert.doesNotThrow(() => assertInboxImmutable([{ status: 'A', path: 'inbox/2026-12-03_0300_US.json' }], processed));
  assert.throws(() => assertInboxImmutable([{ status: 'M', path: 'inbox/2026-12-02_0300_US.json' }], processed), /原始決策檔/);
});

test('schedule check lists expected slots (US Tue-Sat 03:00, TW Mon-Fri 12:50) and flags missing ones', async () => {
  const { expectedSlots, scheduleCheck } = await import('../lib/schedule.mjs');
  // 2026-12-02（週三）13:20：03:00 US、12:50 TW 都已過 15 分鐘
  const now = Date.parse('2026-12-02T13:20:00+08:00');
  assert.deepEqual(expectedSlots(now).map((s) => s.id), ['D-202612020300-US', 'D-202612021250-TW']);
  // 12:55 時 12:50 尚未過 15 分鐘寬限
  assert.deepEqual(expectedSlots(Date.parse('2026-12-02T12:55:00+08:00')).map((s) => s.id), ['D-202612020300-US']);
  // 週日（12/06）：無台股；週一（12/07）03:00 無美股
  const wk = expectedSlots(Date.parse('2026-12-08T00:00:00+08:00')).map((s) => s.id);
  assert.ok(wk.includes('D-202612050300-US') && !wk.includes('D-202612060300-US') && !wk.includes('D-202612070300-US'));
  assert.ok(wk.includes('D-202612041250-TW') && !wk.includes('D-202612051250-TW') && !wk.includes('D-202612061250-TW') && wk.includes('D-202612071250-TW'));
  // 缺漏分類：晚於最後決策 → awaiting（可補登）；早於 → missed
  const r = scheduleCheck(Date.parse('2026-12-03T03:30:00+08:00'), new Set(['D-202612020300-US', 'D-202612021250-TW']), Date.parse('2026-12-02T13:09:00+08:00'));
  assert.deepEqual(r.missing.map((m) => `${m.id}:${m.status}`), ['D-202612030300-US:awaiting']);
  const r2 = scheduleCheck(Date.parse('2026-12-03T13:30:00+08:00'), new Set(['D-202612020300-US', 'D-202612031250-TW']), Date.parse('2026-12-03T12:52:00+08:00'));
  assert.deepEqual(r2.missing.map((m) => `${m.id}:${m.status}`), ['D-202612021250-TW:missed', 'D-202612030300-US:missed']);
});
