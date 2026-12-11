// 網站設定
window.AI_PORTFOLIO_CONFIG = {
  // 本機預覽讀取 GitHub Pages 已發布的正式資料，避免本機 Git 副本停在舊日期。
  // 需檢查本機 JSON 時，加上 ?data=local；公開網站仍讀取同站的 JSON。
  dataUrl: ['localhost', '127.0.0.1'].includes(location.hostname) &&
    new URLSearchParams(location.search).get('data') !== 'local'
    ? 'https://kuei931009-png.github.io/allaotu.ai.investor/data/portfolio.json'
    : './data/portfolio.json',

  // 自動重新讀取間隔（毫秒），最低 30 秒；分頁在背景時不會讀取。
  refreshIntervalMs: 60000,

  // 漲跌顏色：'tw' = 紅漲綠跌（台股慣例）；'intl' = 綠漲紅跌（美股慣例）
  priceColors: 'tw',
};
