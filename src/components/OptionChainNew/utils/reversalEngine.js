// ═══════════════════════════════════════════════════════════════
// 5-MINUTE REVERSAL / BOTTOM-CAPTURE ENGINE  (pure functions)
// Strategy: Liquidity Sweep & Reclaim on completed 5m candles
//   - Works on NIFTY, SENSEX, indices, and F&O stocks using
//     percentage-based risk bounds rather than hardcoded points.
//   - Designed as a SEPARATE mode from EMA 9/15 trend-continuation
//     so early reversal attempts are clearly labeled and require
//     higher net R:R (>= 1:2.0) to offset a lower win rate.
// ═══════════════════════════════════════════════════════════════
import { numeric } from "./analysis.js";
import { marketTimestamp } from "./tradeRules.js";

export const REVERSAL_INTERVAL_MINUTES = 5;
export const MIN_REVERSAL_RISK_REWARD = 2.0;
export const REVERSAL_MIN_BODY_RATIO = 0.45;
export const REVERSAL_MAX_CANDLE_AGE_MS = 10 * 60_000; // 2 completed 5m bars
export const REVERSAL_MIN_PRIOR_MOVE_PCT = 0.004; // 0.40% minimum prior swing
export const REVERSAL_START_TIME_IST = "09:30";
export const REVERSAL_END_TIME_IST = "14:30";

const IST_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

// Percentage-based bounds so indices (NIFTY/SENSEX) and stocks share one formula
export const REVERSAL_RISK_BOUNDS = Object.freeze({
  index: Object.freeze({ minPct: 0.0006, maxPct: 0.0035 }),     // 0.06% – 0.35%
  stock: Object.freeze({ minPct: 0.0012, maxPct: 0.0080 }),     // 0.12% – 0.80%
  commodity: Object.freeze({ minPct: 0.0008, maxPct: 0.0045 }), // 0.08% – 0.45%
});

function round(val, digits = 2) {
  if (!Number.isFinite(val)) return null;
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

/**
 * Chronologically sorted completed 5m candles whose close time <= now.
 */
function completedCandles5m(candles = [], now = Date.now(), intervalMinutes = REVERSAL_INTERVAL_MINUTES) {
  const intervalMs = Math.max(1, Number(intervalMinutes) || REVERSAL_INTERVAL_MINUTES) * 60_000;
  return (candles ?? [])
    .filter((c) => {
      if (!c) return false;
      const ts = marketTimestamp(c.date ?? c.timestamp);
      if (!Number.isFinite(ts)) return false;
      if (Number.isFinite(now) && ts + intervalMs > now) return false;
      return [c.open, c.high, c.low, c.close].map(Number).every(Number.isFinite);
    })
    .map((c) => ({
      date: c.date ?? c.timestamp,
      ts: marketTimestamp(c.date ?? c.timestamp),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume || 0),
    }))
    .sort((a, b) => a.ts - b.ts);
}

/**
 * Resolve min/max spot risk bounds (in price units) for the given instrument class.
 */
export function resolveReversalRiskBounds(spot, { isIndex = true, isCommodity = false } = {}) {
  const s = numeric(spot) ?? 0;
  const pct = isCommodity
    ? REVERSAL_RISK_BOUNDS.commodity
    : isIndex
      ? REVERSAL_RISK_BOUNDS.index
      : REVERSAL_RISK_BOUNDS.stock;
  return {
    minRiskPoints: s * pct.minPct,
    maxRiskPoints: s * pct.maxPct,
  };
}

/**
 * Evaluate a 5-minute bottom/top liquidity sweep & reclaim setup.
 *
 * Bottom reversal (CALL, direction = +1):
 *   1. Prior completed 5m bars show a downswing (recent high > recent low,
 *      and current move is coming off the lower half of the lookback range).
 *   2. Trigger candle or previous candle swept at/below a key support level
 *      (PE OI support wall or prior swing low) and closed back above it.
 *   3. Trigger candle is bullish (close > open) with body ratio >= 0.45.
 *   4. Stop-loss / invalidation is strictly the sweep swing low.
 *
 * Top reversal (PUT, direction = -1): exact mirror at resistance / swing high.
 *
 * @param {Array<object>} candles5m
 * @param {{ supportLevels?: number[], resistanceLevels?: number[] }} [levels]
 * @param {object} [options]
 */
export function evaluateReversal5m(candles5m = [], levels = {}, options = {}) {
  const now = options.now ?? Date.now();
  const intervalMinutes = options.intervalMinutes ?? REVERSAL_INTERVAL_MINUTES;
  const lookback = Math.max(6, Number(options.lookback) || 12);
  const minBodyRatio = options.minBodyRatio ?? REVERSAL_MIN_BODY_RATIO;

  const completed = completedCandles5m(candles5m, now, intervalMinutes);
  if (completed.length < 6) {
    return {
      triggered: false,
      direction: 0,
      side: null,
      stage: "INSUFFICIENT_DATA",
      entryType: null,
      level: null,
      swingInvalidation: null,
      bosConfirmed: false,
      bodyRatio: 0,
      triggerCandleTs: null,
      candleCount: completed.length,
      reason: `Need at least 6 completed ${intervalMinutes}m candles for reversal detection (have ${completed.length}).`,
    };
  }

  const i = completed.length - 1;
  const curr = completed[i];
  const prev = completed[i - 1];

  const startTime = options.startTime ?? REVERSAL_START_TIME_IST;
  const endTime = options.endTime ?? REVERSAL_END_TIME_IST;
  if (startTime && endTime) {
    const barTime = IST_TIME_FMT.format(curr.ts);
    if (barTime < startTime || barTime > endTime) {
      return {
        triggered: false,
        direction: 0,
        side: null,
        stage: "OUTSIDE_WINDOW",
        entryType: null,
        level: null,
        swingInvalidation: null,
        bosConfirmed: false,
        bodyRatio: 0,
        triggerCandleTs: curr.date,
        candleCount: completed.length,
        reason: `Outside reversal entry window (${startTime}–${endTime} IST).`,
      };
    }
  }

  const priorStart = Math.max(0, i - lookback);
  // Prior context excludes trigger bar (and sweep bar when checking swing extremes)
  const prior = completed.slice(priorStart, i);
  const swingBasis = completed.slice(priorStart, i - 1);

  const priorLow = Math.min(...swingBasis.map((c) => c.low));
  const priorHigh = Math.max(...swingBasis.map((c) => c.high));
  const priorRange = priorHigh - priorLow;
  const startClose = prior[0].close;
  const prevClose = prev.close;

  // Require meaningful prior movement so flat sideways chop or tiny pullbacks
  // aren't misread as exhausted reversals (backtest-calibrated >= 0.40%).
  const netMove = prevClose - startClose;
  const minTrendPct = options.minPriorMovePct ?? REVERSAL_MIN_PRIOR_MOVE_PCT;
  const hadDownswing =
    priorRange > 0 &&
    netMove < 0 &&
    Math.abs(netMove) / startClose >= minTrendPct &&
    prev.low <= priorLow + priorRange * 0.35;
  const hadUpswing =
    priorRange > 0 &&
    netMove > 0 &&
    Math.abs(netMove) / startClose >= minTrendPct &&
    prev.high >= priorHigh - priorRange * 0.35;

  if (!hadDownswing && !hadUpswing) {
    return {
      triggered: false,
      direction: 0,
      side: null,
      stage: "WAITING_CONTEXT",
      entryType: null,
      level: null,
      swingInvalidation: null,
      bosConfirmed: false,
      bodyRatio: 0,
      triggerCandleTs: curr.date,
      candleCount: completed.length,
      reason: `No clear prior ${intervalMinutes}m swing to reverse — waiting for directional extension into a key level.`,
    };
  }

  const supportCandidates = [
    ...(levels.supportLevels ?? []).filter((v) => numeric(v) > 0),
    priorLow,
  ];
  const resistanceCandidates = [
    ...(levels.resistanceLevels ?? []).filter((v) => numeric(v) > 0),
    priorHigh,
  ];

  const candleRange = curr.high - curr.low;
  const candleBody = Math.abs(curr.close - curr.open);
  const bodyRatio = candleRange > 0 ? candleBody / candleRange : 0;

  // ── Check Bottom Reversal (CALL) ────────────────────────────
  if (hadDownswing) {
    const sweepLow = Math.min(curr.low, prev.low);
    const sweptSupport = supportCandidates
      .filter((lvl) => sweepLow <= lvl && curr.close > lvl)
      .sort((a, b) => b - a)[0] ?? null; // highest reclaimed support closest to price

    if (sweptSupport != null) {
      const bullishBody = curr.close > curr.open && bodyRatio >= minBodyRatio;
      const bosConfirmed = curr.close > prev.high;
      if (!bullishBody) {
        return {
          triggered: false,
          direction: 1,
          side: "CE",
          stage: "WAITING_CONFIRMATION",
          entryType: null,
          level: round(sweptSupport),
          swingInvalidation: round(sweepLow),
          bosConfirmed,
          bodyRatio: round(bodyRatio, 2),
          triggerCandleTs: curr.date,
          candleCount: completed.length,
          reason: `${intervalMinutes}m swept and reclaimed support ${round(sweptSupport)}, but close lacks bullish body conviction.`,
        };
      }
      return {
        triggered: true,
        direction: 1,
        side: "CE",
        stage: "TRIGGERED",
        entryType: bosConfirmed ? "SWEEP_RECLAIM_BOS" : "SWEEP_RECLAIM",
        level: round(sweptSupport),
        swingInvalidation: round(sweepLow),
        bosConfirmed,
        bodyRatio: round(bodyRatio, 2),
        triggerCandleTs: curr.date,
        candleCount: completed.length,
        reason: bosConfirmed
          ? `${intervalMinutes}m bottom sweep & reclaim of ${round(sweptSupport)} with structure break above ${round(prev.high)}.`
          : `${intervalMinutes}m bottom sweep & reclaim of ${round(sweptSupport)} with bullish rejection close.`,
      };
    }
  }

  // ── Check Top Reversal (PUT) ────────────────────────────────
  if (hadUpswing) {
    const sweepHigh = Math.max(curr.high, prev.high);
    const sweptResistance = resistanceCandidates
      .filter((lvl) => sweepHigh >= lvl && curr.close < lvl)
      .sort((a, b) => a - b)[0] ?? null; // lowest reclaimed resistance closest to price

    if (sweptResistance != null) {
      const bearishBody = curr.close < curr.open && bodyRatio >= minBodyRatio;
      const bosConfirmed = curr.close < prev.low;
      if (!bearishBody) {
        return {
          triggered: false,
          direction: -1,
          side: "PE",
          stage: "WAITING_CONFIRMATION",
          entryType: null,
          level: round(sweptResistance),
          swingInvalidation: round(sweepHigh),
          bosConfirmed,
          bodyRatio: round(bodyRatio, 2),
          triggerCandleTs: curr.date,
          candleCount: completed.length,
          reason: `${intervalMinutes}m swept and rejected resistance ${round(sweptResistance)}, but close lacks bearish body conviction.`,
        };
      }
      return {
        triggered: true,
        direction: -1,
        side: "PE",
        stage: "TRIGGERED",
        entryType: bosConfirmed ? "SWEEP_RECLAIM_BOS" : "SWEEP_RECLAIM",
        level: round(sweptResistance),
        swingInvalidation: round(sweepHigh),
        bosConfirmed,
        bodyRatio: round(bodyRatio, 2),
        triggerCandleTs: curr.date,
        candleCount: completed.length,
        reason: bosConfirmed
          ? `${intervalMinutes}m top sweep & rejection of ${round(sweptResistance)} with structure break below ${round(prev.low)}.`
          : `${intervalMinutes}m top sweep & rejection of ${round(sweptResistance)} with bearish rejection close.`,
      };
    }
  }

  return {
    triggered: false,
    direction: hadDownswing ? 1 : -1,
    side: hadDownswing ? "CE" : "PE",
    stage: "NO_SWEEP",
    entryType: null,
    level: null,
    swingInvalidation: null,
    bosConfirmed: false,
    bodyRatio: round(bodyRatio, 2),
    triggerCandleTs: curr.date,
    candleCount: completed.length,
    reason: hadDownswing
      ? `Downswing active — waiting for ${intervalMinutes}m sweep and reclaim above support.`
      : `Upswing active — waiting for ${intervalMinutes}m sweep and rejection below resistance.`,
  };
}
