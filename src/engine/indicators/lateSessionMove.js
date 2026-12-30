const istStamp = (value) => {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms + 330 * 60_000).toISOString() : '';
};

const isDateKey = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

// Compare the 15:00 IST candle open with the completed daily candle close.
// Supports a single YYYY-MM-DD date string, an array of date strings, or null/undefined for all completed sessions.
export function calculateLateSessionMoves(candles, dailyCandles, date, threshold = 2) {
  const startByDate = new Map();
  for (const c of Array.isArray(candles) ? candles : []) {
    const stamp = istStamp(c?.date);
    if (stamp.slice(11, 16) === '15:00' && Number.isFinite(c?.open) && c.open > 0) {
      startByDate.set(stamp.slice(0, 10), c.open);
    }
  }

  const endByDate = new Map();
  for (const c of Array.isArray(dailyCandles) ? dailyCandles : []) {
    const day = istStamp(c?.date).slice(0, 10);
    if (isDateKey(day) && Number.isFinite(c?.close) && c.close > 0) {
      endByDate.set(day, c.close);
    }
  }

  const targetDates = isDateKey(date)
    ? [date]
    : Array.isArray(date)
      ? date.filter(isDateKey)
      : date == null
        ? [...endByDate.keys()]
        : [];

  const now = Date.now();
  const moves = {};
  for (const day of targetDates) {
    if (now < Date.parse(`${day}T15:30:00+05:30`)) continue;
    const start = startByDate.get(day);
    const end = endByDate.get(day);
    if (!Number.isFinite(start) || start <= 0 || !Number.isFinite(end) || end <= 0) continue;
    moves[day] = {
      green: end > start * (1 + threshold / 100),
      red: end < start * (1 - threshold / 100),
      percent: (end - start) / start * 100,
    };
  }
  return moves;
}
