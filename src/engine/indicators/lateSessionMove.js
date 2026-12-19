// Compare the 15:00 IST candle open with the completed daily candle close.
export function calculateLateSessionMoves(candles, dailyCandles, date, threshold = 2) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Date.now() < Date.parse(`${date}T15:30:00+05:30`)) return {};
  const istStamp = (value) => {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? new Date(ms + 330 * 60_000).toISOString() : '';
  };
  const start = (Array.isArray(candles) ? candles : []).find((c) => istStamp(c.date).slice(0, 16) === `${date}T15:00`)?.open;
  const end = (Array.isArray(dailyCandles) ? dailyCandles : []).find((c) => istStamp(c.date).slice(0, 10) === date)?.close;
  if (!Number.isFinite(start) || start <= 0 || !Number.isFinite(end) || end <= 0) return {};
  return {
    [date]: {
      green: end > start * (1 + threshold / 100),
      red: end < start * (1 - threshold / 100),
      percent: (end - start) / start * 100,
    },
  };
}
