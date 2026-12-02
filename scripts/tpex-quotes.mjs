#!/usr/bin/env node
// 上櫃股票最近收盤行情：產生 data/tpex-quotes.json，供網站「股價查詢」讀取。
// 櫃買中心的資料不允許瀏覽器直接讀取，所以由 GitHub 每天抓一次存成本站檔案。
// 只寫這一個檔案，與帳本、決策、成交完全無關。
import fs from 'node:fs';

const URL_ = 'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes';
const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const res = await fetch(URL_, { headers: { 'User-Agent': 'Mozilla/5.0 (ORBIT research)' } });
if (!res.ok) throw Error(`櫃買中心回應 ${res.status}`);
const all = await res.json();
// 只保留股票（4 碼）與 ETF（00 開頭），排除權證、債券等
const rows = all.filter((r) => /^(\d{4}|00\d{2,4}[A-Z]?)$/.test(r.SecuritiesCompanyCode) && num(r.Close))
  .map((r) => [r.SecuritiesCompanyCode, r.CompanyName.trim(), num(r.Open), num(r.High), num(r.Low), num(r.Close), num(r.Change), num(r.TradingShares)]);
const roc = all[0]?.Date || '';
const date = roc ? `${Number(roc.slice(0, 3)) + 1911}-${roc.slice(3, 5)}-${roc.slice(5, 7)}` : null;
const out = { generatedAt: new Date().toISOString(), date, source: '證券櫃檯買賣中心 OpenAPI（上櫃股票每日收盤行情）', sourceUrl: 'https://www.tpex.org.tw/',
  fields: ['code', 'name', 'open', 'high', 'low', 'close', 'change', 'volume'], rows };
const file = new URL('../data/tpex-quotes.json', import.meta.url);
const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
if (prev?.date === date && !process.argv.includes('--force')) { console.log(`上櫃行情仍為 ${date}，不需更新`); process.exit(0); }
fs.writeFileSync(file, JSON.stringify(out) + '\n');
console.log(`上櫃行情已更新：${date}，${rows.length} 檔`);
