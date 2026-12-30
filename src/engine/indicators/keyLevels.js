const IST_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function toDayKey(dateValue) {
  const d = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(d.getTime())) return null;
  return IST_DAY_FMT.format(d);
}

function isValidCandle(c) {
  return (
    c &&
    Number.isFinite(Number(c.high)) &&
    Number.isFinite(Number(c.low)) &&
    Number.isFinite(Number(c.close)) &&
    Number(c.high) > 0 &&
    Number(c.low) > 0 &&
    Number(c.close) > 0
  );
}

/**
 * Compute Previous Day High/Low/Close (PDH/PDL/PDC) and Classic Pivot Points
 * from the previous completed trading day in IST.
 * Works on both intraday and daily candle arrays.
 *
 * @param {Array<{date: Date|string|number, high: number, low: number, close: number}>} candles
 * @returns {null | {
 *   prevDay: string,
 *   pdh: number,
 *   pdl: number,
 *   pdc: number,
 *   pivot: number,
 *   r1: number,
 *   s1: number,
 *   r2: number,
 *   s2: number,
 * }}
 */
export function calculateKeyLevels(candles) {
  if (!Array.isArray(candles) || candles.length < 2) return null;

  const byDay = new Map();
  for (const c of candles) {
    if (!isValidCandle(c)) continue;
    const key = toDayKey(c.date);
    if (!key) continue;

    const high = Number(c.high);
    const low = Number(c.low);
    const close = Number(c.close);

    const bucket = byDay.get(key);
    if (!bucket) {
      byDay.set(key, { key, high, low, close });
    } else {
      if (high > bucket.high) bucket.high = high;
      if (low < bucket.low) bucket.low = low;
      bucket.close = close;
    }
  }

  const days = Array.from(byDay.keys()).sort();
  if (days.length < 2) return null;

  const prevKey = days[days.length - 2];
  const prev = byDay.get(prevKey);
  if (!prev) return null;

  const pdh = prev.high;
  const pdl = prev.low;
  const pdc = prev.close;
  const pivot = (pdh + pdl + pdc) / 3;
  const r1 = 2 * pivot - pdl;
  const s1 = 2 * pivot - pdh;
  const r2 = pivot + (pdh - pdl);
  const s2 = pivot - (pdh - pdl);

  const round2 = (n) => Math.round(n * 100) / 100;

  return {
    prevDay: prevKey,
    pdh: round2(pdh),
    pdl: round2(pdl),
    pdc: round2(pdc),
    pivot: round2(pivot),
    r1: round2(r1),
    s1: round2(s1),
    r2: round2(r2),
    s2: round2(s2),
  };
}
