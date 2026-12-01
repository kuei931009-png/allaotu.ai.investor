// Offline ledger projection. Published JSON is produced from this result, never from the browser UI.
const money = (n, name) => {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw Error(`${name} must be a finite number`);
  return n;
};
const keyOf = (e) => `${e.market}:${e.symbol}:${e.currency}`;
const round = (n) => Math.round(n * 1e6) / 1e6;

export function projectLedger(events, { startingCapitalTwd = 100000, quotes = {}, receivablesTwd = 0, payablesTwd = 0, valuation = true } = {}) {
  money(startingCapitalTwd, 'startingCapitalTwd');
  const ids = new Set();
  const cash = { TWD: startingCapitalTwd };
  const positions = new Map();
  let realizedPnlTwd = 0, feesTwd = 0, fxCostsTwd = 0;
  for (const event of events) {
    if (!event.id || ids.has(event.id)) throw Error(`missing or duplicate event ID: ${event.id || '—'}`);
    ids.add(event.id);
    if (!event.at || !Number.isFinite(Date.parse(event.at))) throw Error(`invalid event time: ${event.id}`);
    if (event.type === 'CASH_FLOW') {
      cash[event.currency] = round((cash[event.currency] || 0) + money(event.amount, 'amount'));
      if (cash[event.currency] < -1e-8) throw Error(`negative cash: ${event.id}`);
    } else if (event.type === 'FX') {
      const source = event.from_currency, target = event.to_currency;
      const spent = money(event.from_amount, 'from_amount'), received = money(event.to_amount, 'to_amount');
      const cost = money(event.cost_twd ?? 0, 'cost_twd');
      if (spent <= 0 || received <= 0 || cost < 0) throw Error(`invalid FX event: ${event.id}`);
      if ((cash[source] || 0) + 1e-8 < spent + (source === 'TWD' ? cost : 0)) throw Error(`insufficient ${source} cash: ${event.id}`);
      if (source !== 'TWD' && (cash.TWD || 0) + 1e-8 < cost) throw Error(`insufficient TWD for FX cost: ${event.id}`);
      cash[source] = round((cash[source] || 0) - spent - (source === 'TWD' ? cost : 0));
      cash[target] = round((cash[target] || 0) + received);
      if (source !== 'TWD') cash.TWD = round((cash.TWD || 0) - cost);
      fxCostsTwd += cost;
    } else if (event.type === 'FILL') {
      if (!['FILLED_SIMULATED', 'PARTIALLY_FILLED'].includes(event.status) || !event.evidence_id || !event.decision_id) throw Error(`unverified fill: ${event.id}`);
      const quantity = money(event.quantity, 'quantity'), price = money(event.price, 'price');
      const fxRate = money(event.fx_rate_twd ?? (event.currency === 'TWD' ? 1 : NaN), 'fx_rate_twd');
      const fee = money(event.fees_twd ?? 0, 'fees_twd'), tax = money(event.taxes_twd ?? 0, 'taxes_twd');
      if (quantity <= 0 || price <= 0 || fxRate <= 0 || fee < 0 || tax < 0) throw Error(`invalid fill: ${event.id}`);
      const gross = quantity * price, costs = fee + tax;
      const k = keyOf(event), pos = positions.get(k) || { market: event.market, symbol: event.symbol, currency: event.currency, quantity: 0, costBasisTwd: 0, costBasisNative: 0 };
      // 顯示用的描述欄位（名稱、交易所、資產類別）沿用最近一次成交紀錄，不影響帳務計算
      for (const field of ['name', 'exchange', 'assetClass']) if (event[field]) pos[field] = event[field];
      if (event.side === 'buy') {
        const debit = gross + costs / fxRate;
        if ((cash[event.currency] || 0) + 1e-8 < debit) throw Error(`insufficient cash: ${event.id}`);
        cash[event.currency] = round(cash[event.currency] - debit);
        pos.quantity = round(pos.quantity + quantity);
        pos.costBasisTwd = round(pos.costBasisTwd + gross * fxRate + costs);
        pos.costBasisNative = round(pos.costBasisNative + gross + costs / fxRate);
      } else if (event.side === 'sell') {
        if (pos.quantity + 1e-8 < quantity) throw Error(`insufficient position: ${event.id}`);
        const removedCost = pos.costBasisTwd * quantity / pos.quantity;
        const removedNativeCost = pos.costBasisNative * quantity / pos.quantity;
        cash[event.currency] = round((cash[event.currency] || 0) + gross - costs / fxRate);
        pos.quantity = round(pos.quantity - quantity);
        pos.costBasisTwd = round(pos.quantity ? pos.costBasisTwd - removedCost : 0);
        pos.costBasisNative = round(pos.quantity ? pos.costBasisNative - removedNativeCost : 0);
        realizedPnlTwd = round(realizedPnlTwd + gross * fxRate - costs - removedCost);
      } else throw Error(`invalid side: ${event.id}`);
      feesTwd += costs;
      if (event.position_after_quantity !== undefined && Math.abs(pos.quantity - event.position_after_quantity) > 1e-6) throw Error(`position after fill mismatch: ${event.id}`);
      if (event.cash_after_currency !== undefined && Math.abs(cash[event.currency] - event.cash_after_currency) > 1e-6) throw Error(`cash after fill mismatch: ${event.id}`);
      positions.set(k, pos);
    } else if (event.type === 'DIVIDEND') {
      const amount = money(event.amount, 'amount');
      cash[event.currency] = round((cash[event.currency] || 0) + amount);
      // Income is already in cash and must not be added to equity again.
    } else if (event.type === 'SPLIT') {
      const pos = positions.get(keyOf(event));
      const ratio = money(event.ratio, 'ratio');
      if (!pos || ratio <= 0) throw Error(`invalid split: ${event.id}`);
      pos.quantity = round(pos.quantity * ratio);
    } else throw Error(`unsupported event type: ${event.id}`);
  }
  // valuation:false 只回傳現金與持股數量（下單前風控用），不需要報價
  if (!valuation) return { cash, positions, realizedPnlTwd, feesTwd: round(feesTwd), fxCostsTwd: round(fxCostsTwd) };
  const holdings = [...positions.values()].filter((p) => p.quantity > 0).map((p) => {
    const quote = quotes[keyOf(p)];
    if (!quote || !Number.isFinite(quote.price) || !Number.isFinite(quote.fx_rate_twd) || !quote.timestamp || !quote.provider) throw Error(`missing verified valuation: ${keyOf(p)}`);
    const marketValueTwd = round(p.quantity * quote.price * quote.fx_rate_twd);
    return { ...p, marketValueTwd, unrealizedPnlTwd: round(marketValueTwd - p.costBasisTwd),
      lastPrice: quote.price, quoteTimestamp: quote.timestamp, quoteProvider: quote.provider, quoteSourceUrl: quote.source_url || null };
  });
  const cashTwd = round(Object.entries(cash).reduce((total, [currency, amount]) => {
    if (currency === 'TWD') return total + amount;
    const rate = quotes[`FX:${currency}:TWD`];
    if (!rate || !Number.isFinite(rate.price) || !rate.timestamp || !rate.provider) throw Error(`missing FX valuation: ${currency}`);
    return total + amount * rate.price;
  }, 0));
  const investedTwd = round(holdings.reduce((total, h) => total + h.marketValueTwd, 0));
  const equityTwd = round(cashTwd + investedTwd + money(receivablesTwd, 'receivablesTwd') - money(payablesTwd, 'payablesTwd'));
  return { cashByCurrency: cash, cashTwd, holdings, investedTwd, receivablesTwd, payablesTwd,
    equityTwd, realizedPnlTwd, unrealizedPnlTwd: round(holdings.reduce((s, h) => s + h.unrealizedPnlTwd, 0)), feesTwd: round(feesTwd), fxCostsTwd: round(fxCostsTwd) };
}

export function reconcilePortfolio(p, tolerance = 0.01) {
  const invested = (p.holdings || []).reduce((s, h) => s + money(h.marketValueTwd, 'marketValueTwd'), 0);
  const expected = money(p.cashTwd, 'cashTwd') + invested + money(p.receivablesTwd ?? 0, 'receivablesTwd') - money(p.payablesTwd ?? 0, 'payablesTwd');
  if (Math.abs(money(p.equityTwd, 'equityTwd') - expected) > tolerance) throw Error(`equity reconciliation failed: ${p.equityTwd} vs ${expected}`);
  return true;
}
