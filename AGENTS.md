# ORBIT 專案共同規範（給所有 AI 助手：Codex、Claude 等）

修改本專案前請先讀完本檔。這是使用者與所有協作 AI 的共同約定。

## 實驗是什麼
- GPT 以虛擬本金 NT$100,000 自主投資，期間 2026/12/01–2027/12/01。半年（2027/06/01）目標 NT$110,000／挑戰 NT$150,000。
- 2026/12/01 不交易；**第一次決策是 2026/12/02 03:00（台北）美股**。
- 每天兩次檢查（台北時間，由使用者的 ChatGPT App 排程）：**03:00 美股**、**12:50 台股**（週一至週五）。買進、賣出、不交易都要留下理由並公開。
- 純紙上模擬，不連接任何券商，不下真實委託。

## 分工
| 角色 | 負責 | 不做 |
| --- | --- | --- |
| 使用者手機的 ChatGPT App | 研究、決策、寫理由（JSON，含 `slot`） | 不決定成交價 |
| 系統（`scripts/run-cycle.mjs`） | 以收盤價結算、費用、風控、估值、發布 `data/portfolio.json` | 不替 GPT 做決策 |
| 網站（`index.html`／`app.js`） | 唯讀顯示 | 不計算或編造持股、損益 |
| 使用者 | 打開網站查看；ChatGPT 自動寫入失敗時，手動把 JSON 放進 `inbox/`（可延後、可一次補多個時段，須依時間順序） | — |
| Codex／Claude | 維護程式與網站 | **絕不替 GPT 做投資決定、絕不編造交易、價格或決策** |

## 不可違反
1. 成交價 = 委託建立後的第一個官方收盤價（規則 v2.0.0，`NEXT_CLOSE`）。不得倒填、挑價、用盤中高低價。
2. `data/ledger.json` 只能追加事件；已發生的事件不可修改或刪除，錯誤用更正事件處理。規則變更要新增版本。`scripts/check-history.mjs` 在每次推送時檢查這點，以及已登錄的 `inbox/` 原始決策檔不可修改（ChatGPT 連接器的 commit 掛在使用者名下，無法用作者區分，所以用內容檢查）。
3. 不可在真實的 `data/` 寫入測試資料。測試請複製到暫存資料夾，或用 `test/core.test.mjs`。
4. 證交所／Yahoo 收盤價是**成交裁判與估值**用，不是替 GPT 做決策。
5. 會讓「GPT 每天能決策、成交並顯示在網站」無法運作的規則，可以修改，但必須保留第 1、2 條的誠信底線，並在 README 記錄原因。

## 自動化流程（GitHub Actions，全部免費）
`inbox/*.json` 推送或 Actions 表單 → `.github/workflows/orbit-cycle.yml` 執行 `run-cycle.mjs --inbox --write`：依 `slot` 時間順序登錄決策、以收盤價結算、重算每日資產曲線、發布、驗證（失敗自動還原）→ 推送 → `pages.yml` 驗證後發布到 GitHub Pages。台北 05:37、15:07 另有收盤後結算（16:37 備援）。`scripts/ask-gpt.mjs`（GitHub Models）僅為備援。`.github/workflows/market-snapshot.yml` 在台北 02:22／02:38／12:22／12:38 更新 `data/market-snapshot.json`（證交所盤中即時＋Yahoo），只供 ChatGPT 參考，不影響帳本與成交。

## 修改後必跑
```sh
node --test test/core.test.mjs
node scripts/validate-data.mjs
```
前端：桌面版與手機版共用 `index.html`／`app.js`，以 `styles.css` 斷點切換（≥1280、900–1279、<900）；持股與交易同時有桌面表格與手機清單，兩邊都要改。
