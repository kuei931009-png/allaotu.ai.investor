# ORBIT / 01 — GPT-6 Autonomous Investment Lab

這是獨立的 **NT$100,000 紙上模擬投資實驗**。起始日為 2026/12/01，半年驗收日為 2027/06/01（基本目標 NT$110,000、進階目標 NT$150,000），一年驗收日為 2027/12/01。沒有真實下單功能，也不連接任何真實券商帳戶。

網站目前是純靜態 HTML／CSS／JavaScript。`index.html` 與 `app.js` 同時服務桌面和手機；`styles.css` 在 ≥1280、900–1279、<900 三個寬度區間切換版面。所有帳戶與行情數據都從 `data/portfolio.json` 讀取。**瀏覽器不重建持股或編造交易、報價、損益。** 多處顯示相同數值時使用 `data-k` 和 `bind()` 同步；持股與交易各有桌面表格、手機清單，須同步維護。

## 本機啟動與檢查

```sh
python3 -m http.server 8766 --bind 127.0.0.1
# 開啟 http://127.0.0.1:8766/
node scripts/validate-data.mjs
node --test test/core.test.mjs
```

不要直接以 `file://` 開啟，因為瀏覽器需要透過 HTTP 讀取 JSON。本機預覽預設讀取 GitHub Pages 已發布的正式 `portfolio.json`，在分頁顯示時每 60 秒重讀；要檢查本機資料，開啟 `http://127.0.0.1:8766/?data=local`。本機伺服器不會自動執行 `git pull`，程式碼與 CSS 修改也需要重新整理頁面。此工作區的 8765 Port 由另一個專案佔用，請使用 8766。

## 頁面與資料狀態

網站共六個分頁：`#overview`（總覽）、`#portfolio`（投資組合：持股＋交易紀錄）、`#journal`（AI 決策日誌，單筆用 `#journal/<id>`）、`#performance`（績效分析）、`#search`（股價查詢）、`#about`（關於 ORBIT：起源、實驗規則、資料與排程）。分頁內段落可用 `#portfolio/trades`、`#about/rules`、`#about/data` 直接跳到；舊網址 `#holdings`、`#trades`、`#rules`、`#data` 會自動導向新位置。手機底部列放總覽、組合、日誌、績效、查詢，「關於 ORBIT」在頂部次導覽。

若 `portfolio.json` 只有一筆起始快照，頁面顯示空狀態，不畫虛假的歷史曲線。收盤價與匯率已接上證交所與 Yahoo Finance（見「行情來源」）；決策由使用者的 ChatGPT App 產生，登錄到 `inbox/` 後由 GitHub Actions 自動處理並發布（見「自動化與部署」）。使用者可手動重新讀取資料，網站在前景每 60 秒檢查一次 JSON。

## 發布資料格式

`data/portfolio.json` 是網站唯一公開資料來源。必要欄位：`schemaVersion`、`createdAt`、`startingCapitalTwd`、`cashTwd`、`investedTwd`、`equityTwd`、`cumulativePnlTwd`、`returnPct`、`maxDrawdownPct`、`holdings`、`trades`、`orders`、`journal`、`snapshots`。金額以 TWD 評價，外幣持倉仍保留原幣價格及幣別。缺少選填資料時顯示「—」。目前實際的起始 JSON 就是無交易資料的參考範本。

| 資料 | 主要欄位 | 說明 |
| --- | --- | --- |
| 持倉 `holdings[]` | `symbol`, `name`, `market`, `assetClass`, `exchange`, `currency`, `quantity`, `avgCost`, `lastPrice`, `quoteTimestamp`, `quoteProvider`, `quoteSourceUrl`, `quoteStale`, `costBasisTwd`, `marketValueTwd`, `unrealizedPnlTwd`, `returnPct`, `weightPct`, `lastAssessment` | 市值、損益與比率由發布流程計算。過期報價要標記，未核實的估值不可填零冒充有效價格。 |
| 交易 `trades[]` | `id`, `decision_id`, `order_id`, `evidence_id`, `market`, `symbol`, `side`, `status`, `planned_quantity`, `filled_quantity`, `order_type`, `limit_price`, `currency`, `scheduled_at`, `started_at`, `quote_timestamp`, `decision_at`, `order_created_at`, `fill_quote_timestamp`, `filled_at`, `fill_price`, `amount`, `feesTwd`, `taxesTwd`, `fxCostTwd`, `provider`, `source_url`, `reason`, `cash_after_currency`, `cash_after_twd`, `position_after_quantity` | 僅 `FILLED_SIMULATED` 或 `PARTIALLY_FILLED` 有成交價、數量與金額。所有成交須能回溯帳本的決策、委託與報價事件，並保留交易後原幣現金與部位。 |
| 委託 `orders[]` | 同交易的 ID、時間、方向、數量、限價與狀態 | 未成交時成交欄位保持空值。 |
| 決策 `journal[]` | `id`, `time`, `market`, `action`, `symbols`, `title`, `summary`, `details`, `observations`, `risks`, `nextSteps` | 每次策略檢查都保存，包括不交易。沒有證據的觀點顯示資料不足。 |
| 快照 `snapshots[]` | `date`, `equityTwd`, `asOf` | 每日一筆，代表當日最新估值。同一天多次排程（03:00、12:50）會更新當日快照；較早日期一律封存，發布流程拒絕改寫。本金另存於 `startingCapitalTwd`。 |
| 對照基準 `benchmarks[]`／`benchmarkSnapshots[]` | `name`, `returnPct` 或 `date`／`equityTwd`, `provider`, `source_url`, `asOf` | 只有具來源與同期日期的已發布基準才顯示；曲線需要至少兩筆快照。 |
| 資料源 `dataSources[]` | `market`, `name`, `url`, `status`, `delay_status`, `quote_timestamp`, `last_updated_at`, `license_status`, `market_status` | 未連線、延遲、收盤、參考匯率、授權與市場狀態分開標示。 |
| 風控 `rules` | `version`, `effectiveAt`, `maxPositionPct`, `minCashPct`, `feeSchedule`, `fillPolicy` | 規則變更需保存新的版本與生效時間。 |

交易狀態只接受 `PROPOSED`、`PENDING`、`FILLED_SIMULATED`、`PARTIALLY_FILLED`、`EXPIRED`、`CANCELLED`、`REJECTED`。所有時刻使用含時區的 ISO 8601 字串。`scheduled_at` 是排程開始時間，絕非成交時間。`source_url` 必須指向可核實來源；「資料與排程」不會把收盤資料稱為即時報價。

## 每日執行（ChatGPT 決策 → 網站）

```sh
# 平常不需要在本機執行：把 ChatGPT 的 JSON 放進 GitHub 的 inbox/ 即可。以下為本機手動方式。
# 1. 把 ChatGPT 產生的決策 JSON 存成檔案，例如 inbox/2026-12-02-0300.json
node scripts/run-cycle.mjs --decision inbox/2026-12-02-0300.json          # 試跑：顯示將成交／被拒絕的委託
node scripts/run-cycle.mjs --decision inbox/2026-12-02-0300.json --write  # 寫入帳本並發布 portfolio.json
# 2. 推送到 GitHub，Netlify 會自動更新網站
git add data && git commit -m "ORBIT cycle 2026-12-02 03:00" && git push

# 只結算與更新估值（沒有新決策時，例如收盤後）
node scripts/run-cycle.mjs --write
```

`run-cycle.mjs` 依序：寫入規則（首次）→ 以收盤價結算未成交委託 → 匯入新決策並做下單前風控 → 抓收盤價與匯率估值 → `publish.mjs` 發布 → `validate-data.mjs` 驗證。任何一步失敗都會還原 `ledger.json` 與 `portfolio.json`。給 ChatGPT 的排程指令範本在 [docs/chatgpt-prompt.md](docs/chatgpt-prompt.md)。

### ChatGPT 決策檔

```jsonc
{
  "market": "US",                         // US | TW | GOLD | GLOBAL
  "title": "美股盤中檢查",
  "slot": "2026-12-02 03:00",            // 決策時段（台北時間，必填）；可用 {"decisions":[…]} 一次多個時段
  "summary": "一到三句判斷摘要（必填）",
  "details": ["完整推理"], "observations": ["市場觀察"], "risks": ["風險"], "nextSteps": ["下次檢查重點"],
  "confidence": 0.6,
  "orders": [                             // 不交易就給空陣列
    { "market": "US", "symbol": "VT", "name": "Vanguard Total World", "assetClass": "ETF",
      "side": "buy", "quantity": 5,       // 或 "amountTwd": 20000（自動換算股數）
      "orderType": "MARKET",              // 或 "LIMIT" 搭配 "limitPrice"
      "reason": "這筆委託的理由" }
  ]
}
```

## 交易規則（v2.0.0，存於帳本 `RULE_CHANGE`）

| 項目 | 規則 |
| --- | --- |
| 成交價 | **委託建立後的第一個官方收盤價**。市價單直接成交；限價單於收盤價達到限價時成交，否則當日失效。決策當下不可能知道這個價格，因此無法事後挑價。 |
| 時間 | 台股 12:50 決策 → 當日 13:30 收盤成交；美股 03:00 決策 → 當日美股收盤（台北 05:00／夏令 04:00）成交，於下一次執行時結算。假日順延到下一個收盤。 |
| 風控（下單當下） | 不得負現金、不得放空／融資／衍生商品；成交後單一標的 ≤ 30% 總資產、現金 ≥ 5%。違反者記為 `REJECTED` 並保存原因。之後的價格漲跌不會阻擋發布。 |
| 費用 | 台股手續費 0.1425%（最低 NT$20，無條件捨去）、證交稅 0.3%（ETF 0.1%）；美股零手續費；台幣換美元按參考匯率外加 0.1% 換匯成本（獨立 `FX` 事件）。 |
| 數量 | 台股整數股（可零股）；美股可小數股至 0.0001 股。 |

規則變更須新增 `RULE_CHANGE`（新版本、生效時間不得早於記錄時間）；已發生的事件只能追加更正，不能改寫。

## 帳本與驗證

- `data/ledger.json` 是單一事件帳本，證據鏈為 `DECISION → ORDER → QUOTE(CLOSE) → FILL`。`QUOTE` 保存收盤時刻 `timestamp` 與系統讀到資料的 `observed_at`；成交驗證拒絕早於委託的收盤、跳過較早收盤改用較好價格、或價格被竄改的紀錄。
- `lib/accounting.mjs` 依事件重算現金（台幣／美元）、成本、持股、已實現與未實現損益、費用與總資產，`equityTwd = cashTwd + investedTwd`。
- 每日快照代表當日最新估值；同一天兩次排程會更新當日快照，較早日期封存不可改寫。
- `scripts/import-events.mjs`、`scripts/publish.mjs` 仍可單獨使用（進階／手動更正）。

## 行情來源

| 市場 | 來源 | 說明 |
| --- | --- | --- |
| 台股上市 | [臺灣證券交易所 個股日成交資訊](https://www.twse.com.tw/) | 官方收盤價，可查指定日期；失敗時改用 Yahoo |
| 台股上櫃 | Yahoo Finance（`代號.TWO`） | |
| 美股、黃金 ETF（GLD 等） | [Yahoo Finance 日線](https://finance.yahoo.com/) | 公開網站資料，只取已完成的收盤，不使用盤中價 |
| 美元兌台幣 | Yahoo Finance `TWD=X` | 參考匯率；成交時只用已結束的日線，避免看到未來匯率 |

以上皆為免費、無需 API Key 的公開資料，僅供非商業的紙上模擬展示。若日後要商業使用或需要即時行情，再改接授權供應商。

## 自動化與部署（全部免費）

- **決策來源：使用者手機的 ChatGPT App**（台北 03:00 美股、12:50 台股排程）。指令範本與手機登錄步驟見 [docs/chatgpt-prompt.md](docs/chatgpt-prompt.md)。
- **登錄**：把 ChatGPT 的 JSON 以新檔案放進 `inbox/`（GitHub 網頁即可）或貼到 Actions 表單。`.github/workflows/orbit-cycle.yml` 偵測到後執行 `run-cycle.mjs --inbox --write` 並推送結果。決策時間以 JSON 的 `slot` 為準，可一次補登多個時段，但須依時間順序。
- **每日結算**：台北 05:37（美股收盤後）與 15:07（台股收盤後，16:37 備援）自動結算未成交委託、更新估值與每日資產曲線。
- **GitHub Pages**（`.github/workflows/pages.yml`）：推送到 `main` 或處理完成後，先跑資料驗證與測試，通過才發布。網址：https://kuei931009-png.github.io/allaotu.ai.investor/
- **備援**：Actions 表單可選 GitHub Models 的 GPT 代為決策（`scripts/ask-gpt.mjs`，免費額度、不能上網）；平常不使用。
- 決策原文存在 `inbox/`，與帳本一起公開。網站「關於 ORBIT → 資料與排程」會顯示最近一次處理的提示（例如被略過的時段）。
- `netlify.toml` 保留給日後改用 Netlify。不要把 API Key 或券商憑證放進公開儲存庫。
