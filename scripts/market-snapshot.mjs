#!/usr/bin/env node
// 行情快照：產生 data/market-snapshot.json，供 ChatGPT 決策前用 GitHub 連接器讀取的「參考資料」。
// 只寫這一個檔案，不影響帳本、持股或成交；成交價仍一律以決策後的官方收盤價結算。
//
//   node scripts/market-snapshot.mjs          # 產生並寫入
//   node scripts/market-snapshot.mjs --print  # 只顯示，不寫入
import fs from 'node:fs';
import { yahooDailyCloses, localDate, zonedTime, CLOSE_TIME } from '../lib/providers.mjs';

const WATCH = [
  // 核心研究標的
  { symbol: '0050', name: '元大台灣50', group: '核心', tw: 'tse_0050.tw', yahoo: '0050.TW' },
  { symbol: 'VTI', name: 'Vanguard Total Stock Market', group: '核心', yahoo: 'VTI' },
  { symbol: 'QQQM', name: 'Invesco Nasdaq 100', group: '核心', yahoo: 'QQQM' },
  { symbol: 'IEMG', name: 'iShares Core MSCI Emerging Markets', group: '核心', yahoo: 'IEMG' },
  { symbol: 'IAU', name: 'iShares Gold Trust', group: '核心', yahoo: 'IAU' },
  // 觀察標的
  { symbol: '006208', name: '富邦台50', group: '觀察', tw: 'tse_006208.tw', yahoo: '006208.TW' },
  { symbol: 'VT', name: 'Vanguard Total World Stock', group: '觀察', yahoo: 'VT' },
  { symbol: 'GLD', name: 'SPDR Gold Shares', group: '觀察', yahoo: 'GLD' },
  { symbol: '00635U', name: '期元大S&P黃金', group: '觀察', tw: 'tse_00635U.tw', yahoo: '00635U.TW' },
  // 市場指標
  { symbol: 'TAIEX', name: '台灣加權指數', group: '指標', tw: 'tse_t00.tw', yahoo: '^TWII' },
  { symbol: 'SPX', name: 'S&P 500', group: '指標', yahoo: '^GSPC' },
  { symbol: 'NDX', name: 'Nasdaq 100', group: '指標', yahoo: '^NDX' },
  { symbol: 'VIX', name: 'VIX 恐慌指數', group: '指標', yahoo: '^VIX' },
  { symbol: 'US10Y', name: '美國10年期公債殖利率（%）', group: '指標', yahoo: '^TNX', unit: '%' },
  // 匯率
  { symbol: 'USDTWD', name: '美元兌台幣', group: '匯率', yahoo: 'TWD=X' },
];

const now = new Date();
const fmt = (d, timeZone) => new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d);
const tpe = (d) => fmt(d, 'Asia/Taipei');
const round = (n, d = 4) => (Number.isFinite(n) ? +n.toFixed(d) : null);

/* 證交所盤中即時資訊（台股上市）：約 5 秒更新，比 Yahoo 準確 */
async function twseRealtime(chs) {
  const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(chs.join('|'))}&json=1&delay=0`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://mis.twse.com.tw/stock/index.jsp' } });
    const j = await res.json();
    return new Map((j.msgArray || []).map((m) => [`${m.ex}_${m.ch}`.toLowerCase(), m]));
  } catch { return new Map(); }
}

async function item(w, tw) {
  const base = { symbol: w.symbol, name: w.name, group: w.group, unit: w.unit || null };
  // 日線：取得「上一個已完成交易日收盤」，用來計算漲跌（Yahoo meta 的 previousClose 不一定是前一日）
  let daily = null, meta = null;
  try { const r = await yahooDailyCloses(w.yahoo, { range: '1mo' }); daily = r.rows; meta = r.meta; } catch { /* 下面處理 */ }
  const m = w.tw ? tw.get(w.tw.toLowerCase()) : null;
  const twPrice = m && Number(m.z) > 0 ? Number(m.z) : null; // z = 最新成交價；'-' 表示尚未成交
  if (twPrice) {
    const t = new Date(Number(m.tlong));
    const prev = Number(m.y) || null;
    const closeTime = new Date(`${m.d.slice(0, 4)}-${m.d.slice(4, 6)}-${m.d.slice(6, 8)}T13:30:00+08:00`);
    return { ...base, currency: 'TWD', price: twPrice, previousClose: prev, changePct: prev ? round(100 * (twPrice / prev - 1), 2) : null,
      priceTime: t.toISOString(), priceTimeLocal: `${tpe(t)} Asia/Taipei`, priceTimeTaipei: tpe(t),
      session: t >= closeTime ? 'closed' : 'intraday', delay: '證交所盤中即時資訊，約 5 秒更新',
      source: '臺灣證券交易所 基本市況報導（mis.twse.com.tw）', sourceUrl: 'https://mis.twse.com.tw/stock/index.jsp',
      // 前一交易日收盤以證交所的 y 為準；Yahoo 日線可能晚一天，日期對不上時不填日期
      lastClose: prev ? { date: daily?.length && Math.abs(daily.at(-1).close - prev) < 1e-6 * prev ? daily.at(-1).date : null, price: prev } : null };
  }
  if (!meta) return { ...base, error: '無法取得報價' };
  const t = meta.regularMarketTime ? new Date(meta.regularMarketTime) : null;
  const tz = meta.timeZone;
  let last = daily?.at(-1) || null;
  // 最新報價屬於「比最後一根日線更新的交易日」：Yahoo 日線常晚一天才補上，因此用該日的收盤時刻判斷盤中或已收盤
  const tDate = t ? localDate(t.toISOString(), tz) : null;
  const newDay = !!(t && last && tDate > last.date);
  const dayClose = newDay && CLOSE_TIME[tz] ? Date.parse(zonedTime(tDate, CLOSE_TIME[tz], tz)) : null;
  const intraday = newDay && (dayClose == null || t.getTime() < dayClose);
  const price = meta.regularMarketPrice ?? last?.close ?? null;
  let prev = newDay ? last?.close : daily?.at(-2)?.close;
  // 證交所盤中暫無成交價（z 為 '-'）而改用 Yahoo 時：Yahoo 日線可能少一天，昨收仍以證交所當日資料的 y 為準
  const twPrev = m && Number(m.y) > 0 ? Number(m.y) : null;
  if (twPrev && newDay && m.d === tDate?.replaceAll('-', '')) {
    prev = twPrev;
    if (last && Math.abs(last.close - twPrev) >= 1e-6 * twPrev) last = { date: null, close: twPrev };
  }
  if (newDay && !intraday && price != null) last = { date: tDate, close: price }; // 日線尚未收錄的最新收盤
  return { ...base, currency: w.unit === '%' ? null : meta.currency, price: round(price), previousClose: round(prev ?? null),
    changePct: price && prev ? round(100 * (price / prev - 1), 2) : null,
    priceTime: t ? t.toISOString() : null, priceTimeLocal: t ? `${fmt(t, tz)} ${tz}` : null, priceTimeTaipei: t ? tpe(t) : null,
    session: intraday ? 'intraday' : 'closed', delay: 'Yahoo Finance 公開報價，延遲時間未保證（美股通常即時至 15 分鐘）',
    source: 'Yahoo Finance', sourceUrl: meta.source_url, lastClose: last ? { date: last.date, price: last.close } : null };
}

const tw = await twseRealtime(WATCH.filter((w) => w.tw).map((w) => w.tw));
const items = [];
for (const w of WATCH) items.push(await item(w, tw));
const snapshot = {
  generatedAt: now.toISOString(),
  generatedAtTaipei: tpe(now),
  purpose: '供 ChatGPT 決策參考的行情快照。不是成交價：模擬成交一律以決策時間（slot 與 generatedAt 較晚者）之後的第一個官方收盤價結算。',
  sessionLegend: { intraday: '盤中最新成交價（尚未收盤）', closed: '最近一次收盤或停止交易時的價格' },
  failed: items.filter((i) => i.error).map((i) => i.symbol),
  items,
};
if (process.argv.includes('--print')) { console.log(JSON.stringify(snapshot, null, 2)); process.exit(0); }
fs.writeFileSync(new URL('../data/market-snapshot.json', import.meta.url), JSON.stringify(snapshot, null, 2) + '\n');
console.log(`行情快照完成：${items.length - snapshot.failed.length}/${items.length} 筆（${snapshot.generatedAtTaipei} 台北）${snapshot.failed.length ? '；失敗：' + snapshot.failed.join('、') : ''}`);
