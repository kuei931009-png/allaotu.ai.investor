// 行情來源（只讀取公開收盤資料，不會、也無法下真實委託）
//
//   台股上市：臺灣證券交易所「個股日成交資訊」STOCK_DAY（官方，可查指定日期收盤）
//   台股上櫃／備援：Yahoo Finance（代號加 .TW / .TWO）
//   美股、美股掛牌的黃金 ETF：Yahoo Finance 日線
//   美元兌台幣：Yahoo Finance TWD=X（參考匯率，非銀行可成交牌價）
//
// 所有收盤價都帶「收盤時刻」(close_at，含時區)，讓成交驗證可以確認價格是在決策之後才產生。

export const SOURCES = {
  TWSE: { name: '臺灣證券交易所 STOCK_DAY', home: 'https://www.twse.com.tw/' },
  YAHOO: { name: 'Yahoo Finance 日線', home: 'https://finance.yahoo.com/' },
};

export const CLOSE_TIME = { 'Asia/Taipei': '13:30', 'America/New_York': '16:00', 'America/Chicago': '16:15' }; // 芝加哥：VIX、殖利率指標
// Yahoo 的台股報價延遲約 20 分鐘，收盤後一段時間內「當日收盤」其實是延遲的舊價格。
// 收盤後要等這麼久才採用 Yahoo 的當日日線（台股 90 分鐘＝15:00 之後；美股接近即時，20 分鐘）。
export const YAHOO_SETTLE_DELAY_MIN = { 'Asia/Taipei': 90, 'America/New_York': 20, 'America/Chicago': 20 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => {
  const n = Number(String(v ?? '').replaceAll(',', ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** 將某時區的當地日期＋時間轉成含時區偏移的 ISO 字串（自動處理夏令時間）。 */
export function zonedTime(date, time, timeZone) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  const offsetAt = (utc) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(utc)).map((p) => [p.type, p.value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute) - utc;
  };
  let utc = wall - offsetAt(wall);
  utc = wall - offsetAt(utc);
  const off = Math.round(offsetAt(utc) / 60000);
  const sign = off >= 0 ? '+' : '-';
  const pad = (n) => String(Math.abs(n)).padStart(2, '0');
  return `${date}T${time}:00${sign}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
}

/** 某瞬間在指定時區的日期 YYYY-MM-DD */
export const localDate = (iso, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(iso));

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': 'Mozilla/5.0 (ORBIT paper-trading research)', Accept: 'application/json' } });
  if (!res.ok) throw Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

/* ---------- 臺灣證券交易所 ---------- */
let lastTwseCall = 0;
async function twseMonth(fetchImpl, symbol, yyyymm) {
  const wait = 600 - (Date.now() - lastTwseCall); // 證交所有頻率限制，每次間隔至少 0.6 秒
  if (wait > 0) await sleep(wait);
  lastTwseCall = Date.now();
  const url = `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${yyyymm}01&stockNo=${encodeURIComponent(symbol)}&response=json`;
  let json;
  for (let attempt = 0; ; attempt++) { // 證交所偶爾拒絕連線，最多重試 2 次
    try { json = await getJson(fetchImpl, url); break; } catch (e) { if (attempt >= 2) throw e; await sleep(1500 * (attempt + 1)); }
  }
  if (json.stat !== 'OK' || !Array.isArray(json.data)) return { url, rows: [] };
  const rows = json.data.map((r) => {
    const [ry, rm, rd] = String(r[0]).split('/');
    const date = `${Number(ry) + 1911}-${rm}-${rd}`;
    return { date, close: num(r[6]), volume: num(r[1]) };
  }).filter((r) => r.close);
  return { url, rows };
}

export async function twseDailyCloses(symbol, { fetchImpl = fetch, since = null, now = Date.now() } = {}) {
  const end = new Date(now);
  // 預設抓最近兩個月；指定 since（YYYY-MM-DD）時從該月的前一個月抓到現在（計算基準用）
  const start = since ? new Date(Date.UTC(+since.slice(0, 4), +since.slice(5, 7) - 2, 1)) : new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1));
  const months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth() + 1;
  const out = [];
  let url = null;
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1));
    const res = await twseMonth(fetchImpl, symbol, `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    url = res.url;
    out.push(...res.rows);
  }
  return out.map((r) => ({ ...r, close_at: zonedTime(r.date, '13:30', 'Asia/Taipei'), provider: SOURCES.TWSE.name, source_url: url }));
}

/* ---------- Yahoo Finance ---------- */
export async function yahooDailyCloses(ticker, { fetchImpl = fetch, range = '2y', now = Date.now() } = {}) {
  const api = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=1d`;
  const json = await getJson(fetchImpl, api);
  const r = json?.chart?.result?.[0];
  if (!r || !Array.isArray(r.timestamp)) throw Error(`Yahoo 無資料：${ticker}`);
  const tz = r.meta.exchangeTimezoneName;
  const closes = r.indicators?.quote?.[0]?.close || [];
  const volumes = r.indicators?.quote?.[0]?.volume || [];
  const human = `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/history`;
  const rows = r.timestamp.map((t, i) => {
    const date = localDate(new Date(t * 1000).toISOString(), tz);
    const closeTime = CLOSE_TIME[tz];
    // 外匯（TWD=X）沒有收盤時刻，以該日倫敦 23:59 作為日線結束
    const close_at = closeTime ? zonedTime(date, closeTime, tz) : zonedTime(date, '23:59', tz);
    return { date, close: closes[i] == null ? null : +closes[i].toFixed(6), volume: volumes[i] ?? null, close_at, provider: SOURCES.YAHOO.name, source_url: human };
  }).filter((row) => row.close && Date.parse(row.close_at) + (YAHOO_SETTLE_DELAY_MIN[tz] || 0) * 60000 <= now); // 未收盤、或收盤後資料尚未確定的K棒不採用
  return { rows, meta: { currency: r.meta.currency, timeZone: tz, regularMarketPrice: r.meta.regularMarketPrice, regularMarketTime: r.meta.regularMarketTime ? new Date(r.meta.regularMarketTime * 1000).toISOString() : null, source_url: human } };
}

/* ---------- 依市場取得日收盤 ---------- */
/** market: TW | US | GOLD | GLOBAL；currency 決定交易所：TWD → 台灣，其餘 → Yahoo */
export function instrumentOf({ market, symbol, currency }) {
  const cur = currency || (market === 'TW' || /^\d/.test(symbol) ? 'TWD' : 'USD');
  return { market, symbol: String(symbol).toUpperCase(), currency: cur, timeZone: cur === 'TWD' ? 'Asia/Taipei' : 'America/New_York' };
}

export async function dailyCloses(instrument, opts = {}) {
  const { symbol, currency } = instrumentOf(instrument);
  if (currency === 'TWD') {
    try {
      const rows = await twseDailyCloses(symbol, opts);
      if (rows.length) return rows;
    } catch (e) { if (opts.log) opts.log(`證交所讀取失敗，改用 Yahoo：${e.message}`); }
    for (const suffix of ['.TW', '.TWO']) {
      try { const { rows } = await yahooDailyCloses(symbol + suffix, opts); if (rows.length) return rows; } catch { /* 嘗試下一個 */ }
    }
    throw Error(`找不到台股收盤資料：${symbol}`);
  }
  const { rows } = await yahooDailyCloses(symbol, opts);
  if (!rows.length) throw Error(`找不到收盤資料：${symbol}`);
  return rows;
}

/** 美元兌台幣日線（參考匯率） */
export async function usdTwdCloses(opts = {}) {
  const { rows } = await yahooDailyCloses('TWD=X', opts);
  return rows;
}

/** 取在某時刻（含）之前最後一筆已完成的收盤 */
export const closeAtOrBefore = (rows, iso) => [...rows].filter((r) => Date.parse(r.close_at) <= Date.parse(iso)).at(-1) || null;
/** 取某時刻之後的第一筆收盤（模擬成交用） */
export const firstCloseAfter = (rows, iso) => rows.find((r) => Date.parse(r.close_at) > Date.parse(iso)) || null;
