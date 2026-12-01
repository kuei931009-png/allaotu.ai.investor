#!/usr/bin/env node
// 向 GPT 取得本次決策（GitHub Models 免費額度，在 GitHub Actions 中以 GITHUB_TOKEN 呼叫）
//
//   node scripts/ask-gpt.mjs --slot US     # 03:00 美股盤中檢查
//   node scripts/ask-gpt.mjs --slot TW     # 12:50 台股收盤前檢查
//
// 會產生兩個檔案並在最後一行印出決策檔路徑：
//   inbox/<時間>-<slot>.json          GPT 的決策（交給 run-cycle.mjs）
//   inbox/<時間>-<slot>-context.json  GPT 當時看到的所有資料（公開核對用）
// 本程式只產生「決策」，不會成交；成交一律由 run-cycle.mjs 以收盤價結算。
import fs from 'node:fs';
import { yahooDailyCloses } from '../lib/providers.mjs';
import { DEFAULT_RULES } from '../lib/rules.mjs';

const args = process.argv.slice(2);
const slot = String(args[args.indexOf('--slot') + 1] || '').toUpperCase();
if (!['US', 'TW'].includes(slot)) throw Error('用法：node scripts/ask-gpt.mjs --slot US|TW');
const TOKEN = process.env.ORBIT_MODEL_TOKEN || process.env.GITHUB_TOKEN;
const MODEL = process.env.ORBIT_MODEL || 'openai/gpt-4.1';
const ENDPOINT = process.env.ORBIT_MODEL_ENDPOINT || 'https://models.github.ai/inference/chat/completions';

const startedAt = new Date();
const tpe = (d) => new Date(d.getTime() + 8 * 3600000).toISOString().replace('Z', '+08:00').replace(/\.\d{3}/, '');
const root = new URL('..', import.meta.url);
const portfolio = JSON.parse(fs.readFileSync(new URL('data/portfolio.json', root), 'utf8'));

/* ---------- 市場資料（僅供 GPT 參考；成交價另由收盤價決定） ---------- */
const WATCH = {
  US: [['^GSPC', 'S&P 500'], ['^IXIC', 'Nasdaq'], ['^VIX', 'VIX 恐慌指數'], ['VT', '全球股票 ETF'], ['VOO', 'S&P 500 ETF'], ['QQQ', 'Nasdaq 100 ETF'], ['GLD', '黃金 ETF'], ['TLT', '美國長天期公債 ETF'], ['TWD=X', '美元兌台幣']],
  TW: [['^TWII', '台灣加權指數'], ['0050.TW', '元大台灣50'], ['2330.TW', '台積電'], ['0056.TW', '元大高股息'], ['00635U.TW', '期元大S&P黃金'], ['TWD=X', '美元兌台幣']],
};
const yahooTicker = (h) => (h.currency === 'TWD' ? `${h.symbol}.TW` : h.symbol);
async function snapshot(ticker, label) {
  try {
    const { rows, meta } = await yahooDailyCloses(ticker, { range: '1mo' });
    const last = rows.at(-1), prev5 = rows.at(-6);
    return { ticker, label, lastClose: last?.close ?? null, lastCloseDate: last?.date ?? null,
      change5dPct: last && prev5 ? +(100 * (last.close / prev5.close - 1)).toFixed(2) : null,
      // 盤中最新價（Yahoo 延遲報價）只給 GPT 參考，不用於成交
      latestPrice: meta.regularMarketPrice ?? null, latestPriceTime: meta.regularMarketTime };
  } catch (e) { return { ticker, label, error: e.message }; }
}
async function headlines(url, limit) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const xml = await res.text();
    return [...xml.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>[\s\S]*?(?:<pubDate>([\s\S]*?)<\/pubDate>)?[\s\S]*?<\/item>/g)]
      .slice(0, limit).map((m) => ({ title: m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim(), published: m[2] || null }));
  } catch { return []; }
}
const gnews = (q, lang) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&${lang === 'en' ? 'hl=en-US&gl=US&ceid=US:en' : 'hl=zh-TW&gl=TW&ceid=TW:zh-Hant'}`;

const holdings = (portfolio.holdings || []).map((h) => ({ symbol: h.symbol, name: h.name, market: h.market, currency: h.currency, quantity: h.quantity,
  avgCost: h.avgCost, lastPrice: h.lastPrice, marketValueTwd: Math.round(h.marketValueTwd), weightPct: +(h.weightPct ?? 0).toFixed(2), returnPct: h.returnPct == null ? null : +h.returnPct.toFixed(2) }));
const tickers = [...WATCH[slot], ...holdings.map((h) => [yahooTicker(h), `持股 ${h.name || h.symbol}`])].filter((t, i, a) => a.findIndex((x) => x[0] === t[0]) === i);
const market = await Promise.all(tickers.map(([t, l]) => snapshot(t, l)));
const news = slot === 'US'
  ? [...await headlines(gnews('stock market today', 'en'), 8), ...await headlines(gnews('美股', 'zh'), 6)]
  : [...await headlines(gnews('台股', 'zh'), 8), ...await headlines(gnews('台積電 外資', 'zh'), 4)];
for (const h of holdings.slice(0, 5)) news.push(...(await headlines(gnews(h.name || h.symbol, h.currency === 'TWD' ? 'zh' : 'en'), 2)).map((n) => ({ ...n, about: h.symbol })));

const rules = portfolio.rules || DEFAULT_RULES;
const context = {
  now: tpe(startedAt), slot: slot === 'US' ? '03:00 美股盤中檢查' : '12:50 台股收盤前檢查',
  experiment: { start: portfolio.createdAt, end: '2027-12-01', startingCapitalTwd: portfolio.startingCapitalTwd, halfYearGoals: ['2027-06-01 前達 NT$110,000（+10%）', '挑戰 NT$150,000（+50%）'] },
  account: { equityTwd: Math.round(portfolio.equityTwd), cashTwd: Math.round(portfolio.cashTwd), returnPct: +(portfolio.returnPct ?? 0).toFixed(2), holdings,
    openOrders: (portfolio.orders || []).filter((o) => ['PROPOSED', 'PENDING'].includes(o.status)).map((o) => ({ symbol: o.symbol, side: o.side, quantity: o.planned_quantity, type: o.order_type, limit: o.limit_price })) },
  recentDecisions: (portfolio.journal || []).slice(-5).map((j) => ({ time: j.time, action: j.action, title: j.title, summary: j.summary, nextSteps: j.nextSteps })),
  benchmarks: (portfolio.benchmarks || []).map((b) => ({ name: b.name, returnPctSinceStart: +b.returnPct.toFixed(2) })),
  rules: { maxPositionPct: rules.maxPositionPct, minCashPct: rules.minCashPct, fees: rules.feeSchedule, fill: rules.fillPolicy },
  market, news,
};

if (args.includes('--context-only')) { console.log(JSON.stringify(context, null, 2)); process.exit(0); } // 試跑：只看 GPT 會收到的資料
if (!TOKEN) throw Error('缺少 GITHUB_TOKEN（在 GitHub Actions 中執行，並開啟 permissions: models: read）');

/* ---------- 呼叫 GPT ---------- */
const SYSTEM = `你是 ORBIT 紙上模擬投資實驗的自主投資經理，獨立做出投資決策。初始資金 NT$100,000，期間 2026/12/01–2027/12/01。
這是模擬，不會下真實委託。使用者提供的資料是你本次唯一的資訊來源；不要編造未提供的數據，資料不足時請在理由中說明。

必須遵守：
1. 成交價 = 你決策之後的第一個官方收盤價（你現在無法知道）。可用限價單控制價格；限價未達到則委託失效。
2. 禁止放空、融資、期貨、選擇權與任何槓桿；現金不可為負。
3. 下單後單一標的 ≤ 總資產 ${rules.maxPositionPct}%，現金 ≥ 總資產 ${rules.minCashPct}%。違反的委託會被系統拒絕並公開。
4. 台股數量為整數股；美股可小數股。可用 amountTwd 指定台幣金額，由系統換算股數。
5. 費用：${rules.feeSchedule}。
6. 可交易：台股上市櫃股票與 ETF（代號如 0050、2330）、美股股票與 ETF（如 VT、VOO）、黃金 ETF（GLD、00635U）。
7. 本次是「${context.slot}」：${slot === 'US' ? '美股委託將以今天美股收盤價成交；台股委託會在下一個台股收盤成交' : '台股委託將以今天 13:30 收盤價成交；美股委託會在今晚美股收盤成交'}。
8. 買進、賣出或不交易都是有效決策；每一種都要寫清楚理由。

只輸出一個 JSON 物件，格式：
{"market":"${slot}","title":"${slot === 'US' ? '美股盤中檢查' : '台股收盤前檢查'}","summary":"一到三句判斷摘要",
 "details":["完整推理，逐點"],"observations":["引用提供的數據或新聞"],"risks":["風險與反方觀點"],"nextSteps":["下次檢查重點"],
 "confidence":0.0到1.0,
 "orders":[{"market":"US|TW|GOLD","symbol":"代號","name":"名稱","assetClass":"股票|ETF|黃金 ETF","side":"buy|sell","quantity":數量或省略,"amountTwd":台幣金額或省略,"orderType":"MARKET|LIMIT","limitPrice":限價或省略,"reason":"理由"}]}
不交易時 orders 為 []。`;

const body = { model: MODEL, temperature: 0.4, response_format: { type: 'json_object' },
  messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `本次資料（JSON）：\n${JSON.stringify(context)}` }] };
let reply;
for (let attempt = 0; attempt < 3; attempt++) {
  const res = await fetch(ENDPOINT, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  if (res.ok) { reply = JSON.parse(text); break; }
  if (attempt === 2 || ![429, 500, 502, 503, 504].includes(res.status)) throw Error(`GPT 呼叫失敗 HTTP ${res.status}：${text.slice(0, 300)}`);
  await new Promise((r) => setTimeout(r, 15000 * (attempt + 1)));
}
const content = reply?.choices?.[0]?.message?.content || '';
const jsonText = content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1);
let decision;
try { decision = JSON.parse(jsonText); } catch { throw Error(`GPT 回覆不是有效 JSON：${content.slice(0, 300)}`); }

/* ---------- 檢查與保存 ---------- */
if (!decision.summary || typeof decision.summary !== 'string') throw Error('GPT 回覆缺少 summary');
decision.orders = Array.isArray(decision.orders) ? decision.orders.filter((o) => o && o.symbol && ['buy', 'sell'].includes(String(o.side).toLowerCase())) : [];
const decidedAt = new Date();
const scheduled = new Date(`${tpe(startedAt).slice(0, 10)}T${slot === 'US' ? '03:00' : '12:50'}:00+08:00`);
Object.assign(decision, { market: decision.market || slot, decidedAt: tpe(decidedAt), startedAt: tpe(startedAt), scheduledAt: tpe(scheduled), model: reply.model || MODEL });
const stamp = tpe(decidedAt).slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
fs.mkdirSync(new URL('inbox/', root), { recursive: true });
const contextPath = `inbox/${stamp}-${slot}-context.json`;
const decisionPath = `inbox/${stamp}-${slot}.json`;
fs.writeFileSync(new URL(contextPath, root), JSON.stringify({ model: decision.model, system: SYSTEM, context, usage: reply.usage || null }, null, 2) + '\n');
fs.writeFileSync(new URL(decisionPath, root), JSON.stringify({ ...decision, contextFile: contextPath }, null, 2) + '\n');
console.error(`GPT（${decision.model}）決策：${decision.summary}｜委託 ${decision.orders.length} 筆`);
console.log(decisionPath);
