// Compare the opening prices of the 14:45 and 15:15 IST candles.
export function calculateLateSessionMoves(candles, threshold = 2) {
  const days = new Map();
  for (const candle of Array.isArray(candles) ? candles : []) {
    const timestamp = new Date(candle?.date).getTime();
    if (!Number.isFinite(timestamp) || !Number.isFinite(candle.open) || candle.open <= 0) continue;
    const ist = new Date(timestamp + 330 * 60_000).toISOString();
    const time = ist.slice(11, 16);
    if (time !== '14:45' && time !== '15:15') continue;
    const date = ist.slice(0, 10);
    if (!days.has(date)) days.set(date, {});
    days.get(date)[time] = candle.open;
  }
  const results = {};
  for (const [date, prices] of days) {
    const start = prices['14:45'];
    const end = prices['15:15'];
    if (!start || !end) continue;
    const percent = (end - start) / start * 100;
    results[date] = {
      green: end > start * (1 + threshold / 100),
      red: end < start * (1 - threshold / 100),
      percent,
    };
  }
  return results;
}
