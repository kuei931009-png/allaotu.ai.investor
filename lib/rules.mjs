// 交易規則（紙上模擬）。規則以 RULE_CHANGE 事件存入帳本，變更須新增版本。

export const DEFAULT_RULES = Object.freeze({
  version: '2.0.0',
  maxPositionPct: 30,       // 下單當下，單一標的佔總資產上限
  minCashPct: 5,            // 下單當下，成交後現金（含外幣）不得低於總資產的比例
  fillPolicy: 'NEXT_CLOSE', // 以決策後第一個官方收盤價成交
  fees: {
    TWD: { rate: 0.001425, min: 20, sellTax: 0.003, etfSellTax: 0.001 }, // 台股：手續費 0.1425%（最低 20 元，無條件捨去），證交稅 0.3%／ETF 0.1%
    USD: { rate: 0, min: 0 },                                            // 美股：零手續費
    fxSpread: 0.001,                                                      // 台幣換美元：參考匯率外加 0.1% 換匯成本
  },
  quantity: { TWD: { step: 1 }, USD: { step: 0.0001 } }, // 台股整股或零股（最小 1 股）；美股允許小數股（至萬分之一股）
  feeSchedule: '台股手續費 0.1425%（最低 NT$20）、證交稅 0.3%（ETF 0.1%）；美股零手續費；台幣換美元加計 0.1% 換匯成本',
  fillPolicyText: '以決策（委託建立）之後的第一個官方收盤價成交：市價單直接成交；限價單於該收盤價達到限價時成交，否則當日失效。不使用盤中價、最高最低價或事後挑選價格。',
});

const isEtf = (symbol) => /^00/.test(String(symbol));

/** 交易費用（TWD）。gross 為原幣成交金額，fx 為成交時匯率。 */
export function tradeCosts({ side, symbol, currency, gross, fx = 1 }, rules = DEFAULT_RULES) {
  const f = rules.fees?.[currency] || { rate: 0, min: 0 };
  const grossTwd = gross * fx;
  let fee = Math.floor(grossTwd * (f.rate || 0));
  if (f.min && gross > 0) fee = Math.max(fee, f.min);
  let tax = 0;
  if (side === 'sell' && currency === 'TWD') tax = Math.floor(grossTwd * (isEtf(symbol) ? f.etfSellTax ?? 0.001 : f.sellTax ?? 0.003));
  return { fees_twd: fee, taxes_twd: tax };
}

export function normalizeQuantity(qty, currency, rules = DEFAULT_RULES) {
  const step = rules.quantity?.[currency]?.step ?? 1;
  return +(Math.floor(qty / step + 1e-9) * step).toFixed(6);
}

/**
 * 下單前風控。state 來自 projectLedger(…, { valuation: false })，prices 為參考價（最近收盤）。
 * 回傳 { ok, reasons[] }。不會修改任何資料。
 */
export function preTradeCheck({ order, refPrice, fx, state, equityTwd, pending, rules = DEFAULT_RULES }) {
  const reasons = [];
  const { side, symbol, currency } = order;
  const qty = order.planned_quantity;
  if (!['buy', 'sell'].includes(side)) reasons.push('方向必須是 buy 或 sell（禁止放空、融資與衍生商品）');
  if (!(qty > 0)) reasons.push('數量必須大於 0');
  if (currency === 'TWD' && !Number.isInteger(qty)) reasons.push('台股數量必須是整數股');
  if (!(refPrice > 0)) reasons.push('取不到最近收盤參考價');
  if (reasons.length) return { ok: false, reasons };

  const key = `${order.market}:${symbol}:${currency}`;
  const held = state.positions.get(key)?.quantity || 0;
  const gross = qty * refPrice;
  if (side === 'sell') {
    const pendingSell = pending.filter((o) => o.side === 'sell' && `${o.market}:${o.symbol}:${o.currency}` === key).reduce((s, o) => s + o.planned_quantity, 0);
    if (qty > held - pendingSell + 1e-9) reasons.push(`賣出數量 ${qty} 超過可賣持股 ${held - pendingSell}（禁止放空）`);
    return { ok: !reasons.length, reasons };
  }
  // 買進：現金（台幣＋外幣折算）扣除其他未成交買單預估金額
  const { fees_twd } = tradeCosts({ side, symbol, currency, gross, fx }, rules);
  const fxCost = currency === 'TWD' ? 0 : gross * fx * (rules.fees?.fxSpread || 0);
  const needTwd = gross * fx + fees_twd + fxCost;
  const reserved = pending.filter((o) => o.side === 'buy').reduce((s, o) => s + (o.estimated_cost_twd || 0), 0);
  const cashTwd = Object.entries(state.cash).reduce((s, [cur, amt]) => s + amt * (cur === 'TWD' ? 1 : fx), 0);
  const available = cashTwd - reserved;
  if (needTwd > available + 1e-6) reasons.push(`預估金額 NT$${Math.round(needTwd).toLocaleString()} 超過可用現金 NT$${Math.round(available).toLocaleString()}（不得負現金）`);
  const minCash = equityTwd * (rules.minCashPct || 0) / 100;
  if (available - needTwd < minCash - 1e-6) reasons.push(`成交後現金將低於最低現金比例 ${rules.minCashPct}%`);
  const heldValue = held * refPrice * fx;
  const pendingBuy = pending.filter((o) => o.side === 'buy' && `${o.market}:${o.symbol}:${o.currency}` === key).reduce((s, o) => s + (o.estimated_cost_twd || 0), 0);
  const weight = 100 * (heldValue + pendingBuy + gross * fx) / equityTwd;
  if (weight > rules.maxPositionPct + 1e-6) reasons.push(`成交後 ${symbol} 佔總資產約 ${weight.toFixed(1)}%，超過單一標的上限 ${rules.maxPositionPct}%`);
  return { ok: !reasons.length, reasons, estimated_cost_twd: needTwd };
}
