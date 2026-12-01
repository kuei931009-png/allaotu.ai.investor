// 網站設定
window.AI_PORTFOLIO_CONFIG = {
  // 資料來源：預設讀取本站的 /data/portfolio.json。
  // 若改用其他公開 JSON（HTTPS），該網址必須允許跨網域讀取（CORS）。
  dataUrl: './data/portfolio.json',

  // 自動重新讀取間隔（毫秒），最低 30 秒；分頁在背景時不會讀取。
  refreshIntervalMs: 60000,

  // 漲跌顏色：'tw' = 紅漲綠跌（台股慣例）；'intl' = 綠漲紅跌（美股慣例）
  priceColors: 'tw',
};
