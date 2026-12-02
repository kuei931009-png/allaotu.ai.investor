// ChatGPT 排程時段（台北時間）與缺漏偵測。
// 美股：台北週二至週六 03:00；台股：週一至週五 12:50。第一個時段：2026-12-02 03:00。
// 只能偵測「GitHub 沒有收到某時段的決策」；無法觀察或重新觸發 ChatGPT 排程本身。

export const SLOTS = [
  { time: '03:00', market: 'US', weekdays: [2, 3, 4, 5, 6] },
  { time: '12:50', market: 'TW', weekdays: [1, 2, 3, 4, 5] },
];
export const FIRST_SLOT = '2026-12-02T03:00:00+08:00';
const DAY = 86400000;
const tpeDate = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

/** 決策 ID（與 run-cycle 相同規則）：D-YYYYMMDDHHmm-MARKET，由 slot 推得 */
export const decisionIdFor = (slotIso, market) => `D-${slotIso.slice(0, 16).replace(/[-:T]/g, '')}-${market}`;

/** 列出 [fromIso, nowMs - graceMin] 之間所有應該執行的時段 */
export function expectedSlots(nowMs, { from = FIRST_SLOT, graceMin = 15 } = {}) {
  const out = [];
  const fromMs = Date.parse(from);
  for (let d = Date.parse(`${tpeDate(fromMs)}T00:00:00+08:00`); d <= nowMs; d += DAY) {
    const date = tpeDate(d);
    const weekday = new Date(Date.parse(`${date}T12:00:00+08:00`) + 8 * 3600000).getUTCDay();
    for (const s of SLOTS) {
      const iso = `${date}T${s.time}:00+08:00`;
      const at = Date.parse(iso);
      if (!s.weekdays.includes(weekday) || at < fromMs || at + graceMin * 60000 > nowMs) continue;
      out.push({ slot: `${date} ${s.time}`, iso, market: s.market, id: decisionIdFor(iso, s.market) });
    }
  }
  return out;
}

/**
 * 比對應有時段與已登錄的決策。
 * awaiting：晚於最後一筆已登錄決策，仍可補登 → 需要提醒
 * missed  ：早於最後一筆已登錄決策，依時間順序規則已無法補登 → 只做紀錄
 */
export function scheduleCheck(nowMs, recordedIds, lastDecisionMs, opts) {
  const expected = expectedSlots(nowMs, opts);
  const missing = expected.filter((s) => !recordedIds.has(s.id))
    .map((s) => ({ slot: s.slot, market: s.market, id: s.id, status: Date.parse(s.iso) > lastDecisionMs ? 'awaiting' : 'missed' }));
  return { checkedAt: nowMs, expected: expected.length, recorded: expected.length - missing.length, missing };
}
