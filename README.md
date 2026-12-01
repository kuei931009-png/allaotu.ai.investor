# allaotu.ai.investor
紀錄 ChatGPT 自主投資全球市場（初始本金 NT$100,000）

純靜態網站（HTML / CSS / JS），部署在 Netlify。網站只負責**顯示** `data/portfolio.json`，不會自行計算或編造持股與損益。

## 檔案
| 檔案 | 用途 |
|---|---|
| `index.html` | 頁面結構（總覽、持股明細、交易紀錄、AI 決策日誌、實驗規則） |
| `styles.css` | 所有樣式；顏色集中在 `:root` 變數 |
| `app.js` | 讀取資料並渲染 |
| `config.js` | 資料網址、更新頻率、漲跌顏色（紅漲綠跌 / 綠漲紅跌） |
| `data/portfolio.json` | 帳戶資料，由 AI 每次檢查後更新 |

各分頁可直接用網址開啟，例如 `/#journal`；單筆決策為 `/#journal/<id>`（id 取 `journal[].id`，沒有則用 `time`）。

## 版面（同一份 HTML／JS，CSS 依寬度切換）
| 寬度 | 版面 |
|---|---|
| ≥ 1280px | 電腦版完整儀表板：左側側邊欄（含實驗進度、檢查排程）＋ 多欄總覽 |
| 900–1279px | 側邊欄收成圖示列，總覽改兩欄 |
| < 900px | 手機版：頂部標題列＋底部分頁列；總覽依「資產 → 數字 → 最新交易 → AI 判斷 → 持股」重排；持股／交易改為可展開清單；決策詳情全螢幕開啟 |

已針對 iPhone 14（390px）與 iPhone 17（402px）的瀏海／動態島與 Home 指示條做安全區域處理。可在 Safari「加入主畫面」以全螢幕方式開啟。

## 資料格式（`data/portfolio.json`）

必要欄位：`equityTwd`（數字）、`holdings`（陣列）、`trades`（陣列）。其餘欄位選填，缺少時網站會顯示「—」。

```jsonc
{
  "createdAt": "2026-12-01",
  "endsAt": "2027-12-01",              // 選填，預設為 createdAt + 1 年
  "startingCapitalTwd": 100000,
  "cashTwd": 60000,
  "equityTwd": 101250,
  "realizedPnlTwd": 0,
  "unrealizedPnlTwd": 1250,
  "status": "active",                  // awaiting_first_trade | active | paused | ended
  "lastRunAt": "2026-12-02T13:10:00+08:00",
  "lastDataUpdateAt": "2026-12-02T13:12:00+08:00",
  "nextReviewAt": "2026-12-03T03:00:00+08:00",

  "holdings": [{
    "symbol": "2330", "name": "台積電", "market": "TW", "currency": "TWD",
    "quantity": 20,
    "avgCost": 1000,                   // 原幣平均成本
    "lastPrice": 1062.5,               // 原幣最新價
    "marketValueTwd": 21250,
    "costBasisTwd": 20000,             // 用來算報酬率
    "unrealizedPnlTwd": 1250
  }],

  "trades": [{
    "executedAt": "2026-12-02T13:10:00+08:00",
    "symbol": "2330", "name": "台積電",
    "side": "buy",                     // buy | sell
    "quantity": 20, "price": 1000, "currency": "TWD",
    "feesTwd": 28,
    "reason": "一句話說明為什麼買"
  }],

  "journal": [{
    "time": "2026-12-02T13:10:00+08:00",
    "title": "台股收盤前檢查",
    "action": "buy",                   // buy | sell | hold | rebalance | watch | no_trade
    "symbols": ["2330"],
    "market": "TW",
    "confidence": 0.65,                // 0–1 或 0–100
    "summary": "顯示在卡片上的重點摘要（1–3 句）",
    "details": ["完整推理第 1 點", "第 2 點"],
    "observations": ["市場觀察"],
    "risks": ["風險 / 反方觀點"],
    "nextSteps": ["下次檢查要確認的事"]
  }],

  "benchmarks": [
    { "name": "0050", "returnPct": 1.8 }   // 同期報酬率（%），顯示在總覽「對照基準」
  ],

  "snapshots": [
    { "date": "2026-12-01", "equityTwd": 100000 },
    { "date": "2026-12-02", "equityTwd": 101250 }
  ]
}
```

`details`、`observations`、`risks`、`nextSteps` 可以是字串或字串陣列，會收在日誌卡片的「展開完整判斷依據」中。
