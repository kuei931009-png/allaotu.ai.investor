// 帳本只能追加：舊版本的每一筆事件，都必須原封不動出現在新版本的最前面。
// ChatGPT 寫入 GitHub 的 commit 與使用者本人無法區分，所以用內容檢查保護歷史紀錄。
const sortDeep = (v) => (Array.isArray(v) ? v.map(sortDeep) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])])) : v);
const canon = (v) => JSON.stringify(sortDeep(v));

export function assertAppendOnly(oldLedger, newLedger) {
  const before = oldLedger?.events || [];
  const after = newLedger?.events || [];
  if (oldLedger && newLedger && oldLedger.startingCapitalTwd !== newLedger.startingCapitalTwd) throw Error('帳本起始資金被修改');
  if (after.length < before.length) throw Error(`帳本事件被刪除：${before.length} → ${after.length} 筆`);
  for (let i = 0; i < before.length; i++) {
    if (canon(before[i]) !== canon(after[i])) throw Error(`帳本第 ${i + 1} 筆事件（${before[i].id}）被修改或移動`);
  }
  return { added: after.length - before.length };
}

/** inbox 中已經處理過的原始決策檔不可修改或刪除（保留 AI 原始判斷供稽核） */
export function assertInboxImmutable(changes, processedFiles) {
  const touched = changes.filter((c) => c.status !== 'A' && processedFiles.has(c.path));
  if (touched.length) throw Error(`已登錄的原始決策檔被修改或刪除：${touched.map((c) => c.path).join(', ')}`);
}
