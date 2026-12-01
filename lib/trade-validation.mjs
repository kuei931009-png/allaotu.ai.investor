// 離線模擬成交驗證。本模組永遠不會送出真實委託。
//
// 成交規則（NEXT_CLOSE）：
//   以委託建立之後「第一個官方收盤價」成交。收盤價在決策當下尚未產生，因此無法事後挑價。
//   市價單：直接以該收盤價成交。
//   限價單：買進需收盤價 ≤ 限價、賣出需收盤價 ≥ 限價；未達到則該委託失效（EXPIRED）。

export const TRADE_STATUSES = Object.freeze([
  'PROPOSED', 'PENDING', 'FILLED_SIMULATED', 'PARTIALLY_FILLED',
  'EXPIRED', 'CANCELLED', 'REJECTED',
]);

const validTime = (value) => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
const ms = (value) => Date.parse(value);
const finitePositive = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
const MAX_FILL_DELAY_MS = 10 * 86400000; // 委託後超過 10 天仍無收盤（長假）視為異常

export function validateTimeline(order) {
  const errors = ['decision_at', 'order_created_at'].filter((f) => !validTime(order[f])).map((f) => `${f}: missing or invalid timezone timestamp`);
  for (const f of ['scheduled_at', 'started_at', 'quote_timestamp']) if (order[f] != null && !validTime(order[f])) errors.push(`${f}: invalid timezone timestamp`);
  if (errors.length) return errors;
  if (order.started_at && order.scheduled_at && ms(order.started_at) < ms(order.scheduled_at)) errors.push('started_at precedes scheduled_at');
  if (order.quote_timestamp && ms(order.quote_timestamp) > ms(order.decision_at)) errors.push('reference quote is after decision_at');
  if (order.started_at && ms(order.decision_at) < ms(order.started_at)) errors.push('decision_at precedes started_at');
  if (ms(order.order_created_at) < ms(order.decision_at)) errors.push('order_created_at precedes decision_at');
  return errors;
}

/** quote：type QUOTE、kind CLOSE，timestamp = 收盤時刻，observed_at = 系統讀到資料的時刻 */
export function validateSimulatedFill(order, quote) {
  const alerts = validateTimeline(order);
  if (!order.id || !order.decision_id) alerts.push('missing order or decision ID');
  if (!['buy', 'sell'].includes(order.side)) alerts.push('invalid side');
  if (!finitePositive(order.planned_quantity)) alerts.push('invalid planned quantity');
  if (!['LIMIT', 'MARKET'].includes(order.order_type)) alerts.push('invalid order type');
  if (order.order_type === 'LIMIT' && !finitePositive(order.limit_price)) alerts.push('invalid limit price');
  if (alerts.length) return { status: 'REJECTED', alerts, fill: null };

  if (!quote || quote.kind !== 'CLOSE' || quote.symbol !== order.symbol || quote.currency !== order.currency ||
      !quote.provider || !/^https:\/\//.test(quote.source_url || '') || !validTime(quote.timestamp) || !validTime(quote.observed_at) || !finitePositive(quote.price)) {
    return { status: 'PENDING', alerts: ['尚無委託後的官方收盤價'], fill: null };
  }
  if (ms(quote.timestamp) <= ms(order.order_created_at)) return { status: 'PENDING', alerts: ['收盤價早於委託，不能用來成交（防止倒填）'], fill: null };
  if (ms(quote.observed_at) < ms(quote.timestamp)) return { status: 'PENDING', alerts: ['收盤前不可能取得收盤價'], fill: null };
  if (ms(quote.observed_at) > Date.now() + 60_000) return { status: 'PENDING', alerts: ['未來時間的觀測紀錄'], fill: null };
  if (ms(quote.timestamp) - ms(order.order_created_at) > MAX_FILL_DELAY_MS) return { status: 'PENDING', alerts: ['收盤價距離委託過久'], fill: null };

  const price = quote.price;
  if (order.order_type === 'LIMIT' && (order.side === 'buy' ? price > order.limit_price : price < order.limit_price)) {
    return { status: 'EXPIRED', alerts: [`收盤價 ${price} 未達限價 ${order.limit_price}，委託失效`], fill: null };
  }
  return {
    status: 'FILLED_SIMULATED', alerts: [],
    fill: { quantity: order.planned_quantity, price, currency: order.currency, filled_at: quote.timestamp,
      evidence_id: quote.id, provider: quote.provider, source_url: quote.source_url },
  };
}

export function verifyFillChain(events, fill) {
  const byId = new Map(events.map((event) => [event.id, event]));
  const decision = byId.get(fill.decision_id);
  const order = byId.get(fill.order_id);
  const quote = byId.get(fill.evidence_id);
  if (decision?.type !== 'DECISION' || order?.type !== 'ORDER' || quote?.type !== 'QUOTE') throw Error(`incomplete evidence chain: ${fill.id}`);
  if (order.decision_id !== decision.id || order.symbol !== fill.symbol || order.market !== fill.market || order.currency !== fill.currency ||
      quote.symbol !== fill.symbol || quote.market !== fill.market) throw Error(`evidence chain mismatch: ${fill.id}`);
  if (decision.decision_at && decision.decision_at !== order.decision_at) throw Error(`decision time mismatch: ${fill.id}`);
  if (events.some((e) => e.type === 'ORDER_STATUS' && e.order_id === order.id && ['EXPIRED', 'CANCELLED', 'REJECTED'].includes(e.status) && Date.parse(e.at) <= Date.parse(fill.at))) throw Error(`fill after closed order: ${fill.id}`);
  // 必須是委託後「第一個」收盤：帳本中不得有同標的、時間更早的委託後收盤報價
  const earlier = events.find((e) => e.type === 'QUOTE' && e.kind === 'CLOSE' && e.symbol === quote.symbol && e.market === quote.market && e.id !== quote.id &&
    Date.parse(e.timestamp) > Date.parse(order.order_created_at) && Date.parse(e.timestamp) < Date.parse(quote.timestamp));
  if (earlier) throw Error(`fill skipped an earlier close (${earlier.id}): ${fill.id}`);
  const prior = events.filter((e) => e.type === 'FILL' && e.order_id === order.id && e.id !== fill.id);
  if (prior.length) throw Error(`order already filled: ${fill.id}`);
  const result = validateSimulatedFill(order, quote);
  if (result.status !== fill.status || !result.fill || result.fill.price !== fill.price ||
      result.fill.quantity !== fill.quantity || result.fill.filled_at !== fill.filled_at) throw Error(`fill does not match next-close rule: ${fill.id}`);
  return true;
}
