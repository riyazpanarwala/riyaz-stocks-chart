// ═══════════════════════════════════════════════════════════════
// SIGNAL GENERATION ENGINE  (pure functions)
// Strategy:
//   - chart:    15m EMA 9/15 + ADX>=20 + VWAP + 5m pullback + ATR SL (chartSignalEngine.js)
//   - scalp:    5m EMA 9/15 + ADX>=20 + VWAP + 1m cross-and-return + fixed quick targets
// ═══════════════════════════════════════════════════════════════
import { adx } from "../../../engine/indicators/adx.js";
import { ema } from "../../../engine/indicators/ema.js";
import { aggregateActivity, nearestLevels, wallState } from "./analysis.js";
import { pcrLabel } from "./formatters.js";
import { calcOptionGreeks } from "./greeksEngine.js";
import { topResistance, topSupport, strikePitch } from "./parsers.js";
import {
  CHART_ONLY_CONFIG,
  computeSessionVwap,
  evaluateChartOnly5m,
} from "./chartSignalEngine.js";
import {
  beforeEntryCutoff,
  buildPositionPlan,
  expiryIsActive,
  isFresh,
  liquidQuote,
  marketTimestamp,
} from "./tradeRules.js";

/**
 * @typedef {import("./parsers.js").OptionRow} OptionRow
 */

export const EMA_FAST_PERIOD = 9;
export const EMA_SLOW_PERIOD = 15;
export const EMA_ENTRY_INTERVAL_MINUTES = 1;
const DEFAULT_FLAT_SEPARATION_PCT = 0.0005; // 0.05% minimum EMA separation when flat (~12 pts on NIFTY @ 24k)
const DEFAULT_FLAT_SLOPE_PCT = 0.0003; // 0.03% over slopeLookback bars (~7 pts over 45m)
const DEFAULT_SLOPE_LOOKBACK = 3;
const DEFAULT_PULLBACK_LOOKBACK = 30;
export const MIN_RISK_REWARD = 1.2;
export const MIN_SCALP_RISK_REWARD = 1.2;
export const SCALP_TREND_INTERVAL_MINUTES = 5;
export const SCALP_MIN_ADX = 20;

function getScalpParams(symbol, spot) {
  const sym = String(symbol || "").toUpperCase();
  if (sym === "NIFTY") {
    return { targetPoints: 35, maxRiskPoints: 20, minRiskPoints: 8 };
  }
  if (sym === "SENSEX") {
    return { targetPoints: 105, maxRiskPoints: 60, minRiskPoints: 20 };
  }
  return {
    targetPoints: spot * 0.001,     // 0.10% of spot
    maxRiskPoints: spot * 0.0006,   // 0.06% of spot
    minRiskPoints: spot * 0.00025,  // 0.025% of spot
  };
}
const MIN_BODY_RATIO = 0.5;
const MAX_CANDLE_AGE_MS = 3 * 60_000; // 3 minutes max lag on latest 1m trigger candle
const MIN_ROUND_TRIP_COST = 2; // ₹/unit floor for brokerage, STT, GST, fees & slippage
const ROUND_TRIP_COST_PCT = 0.01; // 1% of option ask price

const IST_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const IST_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function isExpiryAfternoon(expiry, now = Date.now(), isCommodity = false) {
  if (!expiry) return false;
  const closeTime = isCommodity ? "23:30:00" : "15:30:00";
  const expiryTs = marketTimestamp(`${expiry} ${closeTime}`);
  if (!Number.isFinite(expiryTs) || !Number.isFinite(now)) return false;
  if (IST_DAY_FMT.format(expiryTs) !== IST_DAY_FMT.format(now)) return false;
  const cutoff = isCommodity ? "22:00" : "14:00";
  return IST_TIME_FMT.format(now) >= cutoff;
}

// ─── Helpers ──────────────────────────────────────────────────

/** Map rawSignal → colour-metadata used by the UI. */
export function sigMeta(rawSignal) {
  const MAP = {
    "BUY CALL": { color: "#3fb950", bg: "#0d2a16", icon: "▲" },
    "BUY PUT": { color: "#f85149", bg: "#2a0d0d", icon: "▼" },
    "NO TRADE": { color: "#8b949e", bg: "#1c2128", icon: "—" },
  };
  return MAP[rawSignal] ?? MAP["NO TRADE"];
}

function round(val, digits = 2) {
  if (!Number.isFinite(val)) return null;
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

/**
 * Return chronologically sorted completed candles whose close time <= now.
 */
export function getCompletedCandles(candles = [], intervalMinutes = 1, now = Date.now()) {
  const intervalMs = Math.max(1, Number(intervalMinutes) || 1) * 60_000;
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
 * Identify the main trend from completed 15-minute candles using EMA 9 & EMA 15.
 */
export function evaluateTrend15m(candles15m = [], options = {}) {
  const now = options.now ?? Date.now();
  const fastPeriod = options.fastPeriod ?? EMA_FAST_PERIOD;
  const slowPeriod = options.slowPeriod ?? EMA_SLOW_PERIOD;
  const flatSeparationPct = options.flatSeparationPct ?? DEFAULT_FLAT_SEPARATION_PCT;
  const flatSlopePct = options.flatSlopePct ?? DEFAULT_FLAT_SLOPE_PCT;
  const slopeLookback = options.slopeLookback ?? DEFAULT_SLOPE_LOOKBACK;
  const intervalMinutes = options.intervalMinutes ?? SCALP_TREND_INTERVAL_MINUTES;
  const tfLabel = `${intervalMinutes}m`;

  const completed = getCompletedCandles(candles15m, intervalMinutes, now);
  if (completed.length < slowPeriod) {
    return {
      trend: "UNKNOWN",
      direction: 0,
      ready: false,
      ema9: null,
      ema15: null,
      close: completed.length ? completed[completed.length - 1].close : null,
      emaAligned: false,
      emaFlat: false,
      candleCount: completed.length,
      reason: `Need at least ${slowPeriod} completed ${tfLabel} candles (have ${completed.length}).`,
    };
  }

  const closes = completed.map((c) => c.close);
  const ema9Series = ema(closes, fastPeriod);
  const ema15Series = ema(closes, slowPeriod);
  const i = completed.length - 1;
  const c = completed[i];
  const e9 = ema9Series[i];
  const e15 = ema15Series[i];

  if (!Number.isFinite(e9) || !Number.isFinite(e15) || c.close <= 0) {
    return {
      trend: "UNKNOWN",
      direction: 0,
      ready: false,
      ema9: null,
      ema15: null,
      close: c.close,
      emaAligned: false,
      emaFlat: false,
      candleCount: completed.length,
      reason: `Insufficient ${tfLabel} candle data to compute EMA 9 and EMA 15.`,
    };
  }

  const minEma = Math.min(e9, e15);
  const maxEma = Math.max(e9, e15);
  const separationPct = Math.abs(e9 - e15) / c.close;

  const prevIdx = Math.max(0, i - slopeLookback);
  const prevE9 = ema9Series[prevIdx];
  const prevE15 = ema15Series[prevIdx];
  const hasPrev = Number.isFinite(prevE9) && Number.isFinite(prevE15);
  const slope9Pct = hasPrev ? Math.abs(e9 - prevE9) / c.close : Infinity;
  const slope15Pct = hasPrev ? Math.abs(e15 - prevE15) / c.close : Infinity;

  const emaFlat =
    separationPct < flatSeparationPct &&
    slope9Pct < flatSlopePct &&
    slope15Pct < flatSlopePct;
  const betweenEmas = c.close >= minEma && c.close <= maxEma;

  if (emaFlat) {
    return {
      trend: "SIDEWAYS",
      direction: 0,
      ready: true,
      ema9: round(e9),
      ema15: round(e15),
      close: round(c.close),
      emaAligned: false,
      emaFlat: true,
      separationPct: round(separationPct * 100, 3),
      candleCount: completed.length,
      reason: `${tfLabel} EMA 9 and EMA 15 are flat/tangled (sideways market — no trade).`,
    };
  }

  if (betweenEmas) {
    return {
      trend: "NEUTRAL",
      direction: 0,
      ready: true,
      ema9: round(e9),
      ema15: round(e15),
      close: round(c.close),
      emaAligned: false,
      emaFlat: false,
      separationPct: round(separationPct * 100, 3),
      candleCount: completed.length,
      reason: `${tfLabel} close is between EMA 9 and EMA 15 (no clear trend).`,
    };
  }

  if (c.close < minEma) {
    const emaAligned = e9 < e15;
    return {
      trend: "BEARISH",
      direction: -1,
      ready: true,
      ema9: round(e9),
      ema15: round(e15),
      close: round(c.close),
      emaAligned,
      emaFlat: false,
      separationPct: round(separationPct * 100, 3),
      candleCount: completed.length,
      reason: emaAligned
        ? `${tfLabel} close below both EMAs (EMA 9 < EMA 15) — PUT side only.`
        : `${tfLabel} close below both EMAs — PUT side only (awaiting EMA 9 < EMA 15 alignment).`,
    };
  }

  const emaAligned = e9 > e15;
  return {
    trend: "BULLISH",
    direction: 1,
    ready: true,
    ema9: round(e9),
    ema15: round(e15),
    close: round(c.close),
    emaAligned,
    emaFlat: false,
    separationPct: round(separationPct * 100, 3),
    candleCount: completed.length,
    reason: emaAligned
      ? `${tfLabel} close above both EMAs (EMA 9 > EMA 15) — CALL side only.`
      : `${tfLabel} close above both EMAs — CALL side only (awaiting EMA 9 > EMA 15 alignment).`,
  };
}

/**
 * Evaluate the 1-minute cross-and-return entry setup aligned with the 15m trend.
 *
 * PUT (direction = -1):
 *   Phase 1: Candle started below both EMA 9 & EMA 15.
 *   Phase 2: Price moved above both EMA 9 & EMA 15 (pullback).
 *   Phase 3: Complete 1m candle closes back below both EMA 9 & EMA 15
 *            with bearish momentum (close < open).
 *   Stop-loss: recent pullback swing high.
 *
 * CALL (direction = +1): mirror of PUT.
 */
export function evaluateEntry1m(candles1m = [], trendDirection = 0, options = {}) {
  const now = options.now ?? Date.now();
  const fastPeriod = options.fastPeriod ?? EMA_FAST_PERIOD;
  const slowPeriod = options.slowPeriod ?? EMA_SLOW_PERIOD;
  const pullbackLookback = options.pullbackLookback ?? DEFAULT_PULLBACK_LOOKBACK;

  const completed = getCompletedCandles(candles1m, EMA_ENTRY_INTERVAL_MINUTES, now);
  if (completed.length < slowPeriod + 2) {
    return {
      triggered: false,
      stage: "INSUFFICIENT_DATA",
      ema9: null,
      ema15: null,
      close: completed.length ? completed[completed.length - 1].close : null,
      open: completed.length ? completed[completed.length - 1].open : null,
      momentumOk: false,
      pullbackSwing: null,
      candleCount: completed.length,
      reason: `Need at least ${slowPeriod + 2} completed 1m candles (have ${completed.length}).`,
    };
  }

  const closes = completed.map((c) => c.close);
  const ema9Series = ema(closes, fastPeriod);
  const ema15Series = ema(closes, slowPeriod);
  const i = completed.length - 1;
  const curr = completed[i];
  const prev = completed[i - 1];
  const e9 = ema9Series[i];
  const e15 = ema15Series[i];
  const prevE9 = ema9Series[i - 1];
  const prevE15 = ema15Series[i - 1];

  if (![e9, e15, prevE9, prevE15].every(Number.isFinite)) {
    return {
      triggered: false,
      stage: "INSUFFICIENT_DATA",
      ema9: null,
      ema15: null,
      close: round(curr.close),
      open: round(curr.open),
      momentumOk: false,
      pullbackSwing: null,
      candleCount: completed.length,
      reason: "Insufficient 1m candle data to compute EMA 9 and EMA 15.",
    };
  }

  if (trendDirection !== 1 && trendDirection !== -1) {
    return {
      triggered: false,
      stage: "WAITING_TREND",
      ema9: round(e9),
      ema15: round(e15),
      close: round(curr.close),
      open: round(curr.open),
      momentumOk: false,
      pullbackSwing: null,
      candleCount: completed.length,
      reason: "Waiting for a clear 15m trend before looking for 1m entry.",
    };
  }

  const isAboveBoth = (idx) => {
    const a = ema9Series[idx];
    const b = ema15Series[idx];
    return Number.isFinite(a) && Number.isFinite(b) && completed[idx].close > Math.max(a, b);
  };
  const isBelowBoth = (idx) => {
    const a = ema9Series[idx];
    const b = ema15Series[idx];
    return Number.isFinite(a) && Number.isFinite(b) && completed[idx].close < Math.min(a, b);
  };

  const onTrendSide = trendDirection === 1 ? isAboveBoth : isBelowBoth;
  const onOppositeSide = trendDirection === 1 ? isBelowBoth : isAboveBoth;
  const candleRange = curr.high - curr.low;
  const candleBody = Math.abs(curr.close - curr.open);
  const minBodyRatio = options.minBodyRatio ?? MIN_BODY_RATIO;
  const bodyRatioOk = candleRange > 0 && candleBody / candleRange >= minBodyRatio;
  const momentumOk =
    (trendDirection === 1 ? curr.close > curr.open : curr.close < curr.open) && bodyRatioOk;

  const startIdx = Math.max(slowPeriod - 1, i - pullbackLookback);

  // Check if latest completed candle is currently on the opposite side (pullback in progress)
  if (onOppositeSide(i)) {
    return {
      triggered: false,
      stage: "IN_PULLBACK",
      ema9: round(e9),
      ema15: round(e15),
      close: round(curr.close),
      open: round(curr.open),
      momentumOk,
      pullbackSwing: null,
      candleCount: completed.length,
      reason:
        trendDirection === -1
          ? "1m price is above both EMAs (pullback active) — wait for close back below both EMAs."
          : "1m price is below both EMAs (pullback active) — wait for close back above both EMAs.",
    };
  }

  // Must close back on the trend side to trigger
  if (!onTrendSide(i)) {
    return {
      triggered: false,
      stage: "WAITING_CLOSE",
      ema9: round(e9),
      ema15: round(e15),
      close: round(curr.close),
      open: round(curr.open),
      momentumOk,
      pullbackSwing: null,
      candleCount: completed.length,
      reason:
        trendDirection === -1
          ? "1m candle closed between EMA 9 & 15 — wait for close below both EMAs."
          : "1m candle closed between EMA 9 & 15 — wait for close above both EMAs.",
    };
  }

  // Avoid chasing: only trigger on the fresh return close (previous candle was not already cleanly on trend side)
  const freshReturnClose = !onTrendSide(i - 1);

  // Scan backward from i - 1 to locate the pullback phase (on opposite side)
  // and an earlier starting phase (on trend side).
  let pullbackIdx = -1;
  let pullbackEndIdx = -1;
  for (let k = i - 1; k >= startIdx; k--) {
    if (onOppositeSide(k)) {
      if (pullbackEndIdx === -1) pullbackEndIdx = k;
      pullbackIdx = k;
    } else if (pullbackIdx !== -1 && onTrendSide(k)) {
      // Found: start (k on trend side) -> pullback (pullbackIdx..pullbackEndIdx on opposite side) -> return (i on trend side)
      let swing = trendDirection === -1 ? completed[i].high : completed[i].low;
      for (let s = pullbackIdx; s <= i; s++) {
        swing =
          trendDirection === -1
            ? Math.max(swing, completed[s].high)
            : Math.min(swing, completed[s].low);
      }

      if (!freshReturnClose) {
        return {
          triggered: false,
          stage: "PASSED",
          ema9: round(e9),
          ema15: round(e15),
          close: round(curr.close),
          open: round(curr.open),
          momentumOk,
          pullbackSwing: round(swing),
          candleCount: completed.length,
          reason: "Return candle already passed — wait for a fresh cross-and-return setup.",
        };
      }

      if (!momentumOk) {
        return {
          triggered: false,
          stage: "WAITING_MOMENTUM",
          ema9: round(e9),
          ema15: round(e15),
          close: round(curr.close),
          open: round(curr.open),
          momentumOk: false,
          pullbackSwing: round(swing),
          candleCount: completed.length,
          reason:
            trendDirection === -1
              ? "1m candle closed below both EMAs, but lacks bearish momentum (close >= open)."
              : "1m candle closed above both EMAs, but lacks bullish momentum (close <= open).",
        };
      }

      return {
        triggered: true,
        stage: "TRIGGERED",
        ema9: round(e9),
        ema15: round(e15),
        close: round(curr.close),
        open: round(curr.open),
        momentumOk: true,
        pullbackSwing: round(swing),
        pullbackStartTs: completed[pullbackIdx].date,
        triggerCandleTs: curr.date,
        candleCount: completed.length,
        reason:
          trendDirection === -1
            ? "1m cross-and-return confirmed: moved above both EMAs, closed back below with bearish momentum."
            : "1m cross-and-return confirmed: moved below both EMAs, closed back above with bullish momentum.",
      };
    }
  }

  return {
    triggered: false,
    stage: "IDLE",
    ema9: round(e9),
    ema15: round(e15),
    close: round(curr.close),
    open: round(curr.open),
    momentumOk,
    pullbackSwing: null,
    candleCount: completed.length,
    reason:
      trendDirection === -1
        ? "Waiting for 1m price to cross above both EMAs and close back below both EMAs."
        : "Waiting for 1m price to cross below both EMAs and close back above both EMAs.",
  };
}

// ─── Main signal function ─────────────────────────────────────

/**
 * Derive a trade signal using the EMA 9 & EMA 15 Trend-Based strategy.
 *
 * @param {OptionRow[]} rows
 * @param {number}      atm
 * @param {number}      pcr
 * @param {number}      spot
 * @param {object}      context
 */
export function generateSignal(rows, atm, pcr, spot, context = {}) {
  if (!rows || !rows.length) {
    return {
      signal: "WAIT — No clear direction",
      rawSignal: "NO TRADE",
      strength: 0,
      strengthLabel: "Weak",
      reason: "No option chain rows available.",
      pcr: "—",
      pcrBias: "Neutral",
      oiChangeBias: "No data",
      topSupport: [],
      topResistance: [],
      distToRes: null,
      distToSup: null,
      emaStrategy: null,
    };
  }

  const now = context.now ?? Date.now();
  if (context.mode === "chart") {
    return generateChartOnlySignal(rows, atm, pcr, spot, context);
  }
  const atmRow = rows.find((r) => r.strikePrice === atm);
  const pitch = strikePitch(rows, spot);

  const resistance = topResistance(rows, spot);
  const support = topSupport(rows, spot);
  const levels = nearestLevels(rows, spot);
  const closestRes = levels.resistance;
  const closestSup = levels.support;
  const distToRes = closestRes != null ? closestRes - spot : null;
  const distToSup = closestSup != null ? spot - closestSup : null;

  const activityContext = { ...context, mode: "intraday" };
  const activity = aggregateActivity(rows, atm, pitch, activityContext);
  const levelRow = (level) => rows.find((r) => r.strikePrice === level);

  // Scalp dual timeframe candle inputs (5m trend + 1m entry)
  const trendIntervalMinutes = SCALP_TREND_INTERVAL_MINUTES;
  const trendLabel = `${trendIntervalMinutes}m`;
  const minRiskReward = MIN_SCALP_RISK_REWARD;
  const trendCandles = context.candles5m ?? (context.intervalMinutes === 5 ? context.candles : []);
  const candles1m = context.candles1m ?? (context.intervalMinutes === 1 ? context.candles : []);

  const trend15m = evaluateTrend15m(trendCandles, { now, intervalMinutes: trendIntervalMinutes });
  const entry1m = evaluateEntry1m(candles1m, trend15m.direction, { now });

  // Shoonya-backtested Scalp 5m chop filters: 5m ADX(14) >= 20 + session VWAP agreement
  const completed5m = getCompletedCandles(trendCandles, trendIntervalMinutes, now);
  const adxSeries5m = completed5m.length >= 15 ? adx(completed5m, 14)?.adx : null;
  const scalpAdx = adxSeries5m ? round(adxSeries5m[adxSeries5m.length - 1], 1) : null;
  const adxOk = Number.isFinite(scalpAdx) && scalpAdx >= SCALP_MIN_ADX;

  const completed1m = getCompletedCandles(candles1m, EMA_ENTRY_INTERVAL_MINUTES, now);
  const scalpVwap = computeSessionVwap(completed1m);
  const last1mClose = completed1m.length ? completed1m[completed1m.length - 1].close : spot;
  const vwapOk = scalpVwap?.value != null && (
    trend15m.direction === 1 ? last1mClose > scalpVwap.value
      : trend15m.direction === -1 ? last1mClose < scalpVwap.value
      : false
  );

  const isCommodity = Boolean(context.isCommodity);
  const minVolume = isCommodity ? 50 : 1000;
  const quoteFresh = isFresh(context.timestamp, now);
  const expiryAfternoonBlocked =
    isExpiryAfternoon(atmRow?.CE?.expiryDate, now, isCommodity) ||
    isExpiryAfternoon(atmRow?.PE?.expiryDate, now, isCommodity);
  const triggerCandleCloseTs = entry1m.triggerCandleTs != null
    ? marketTimestamp(entry1m.triggerCandleTs) + EMA_ENTRY_INTERVAL_MINUTES * 60_000
    : NaN;
  const candleFresh = !entry1m.triggered || (
    Number.isFinite(triggerCandleCloseTs) &&
    triggerCandleCloseTs <= now + 5000 &&
    now - triggerCandleCloseTs <= MAX_CANDLE_AGE_MS
  );
  const marketReady =
    context.marketOpen === true &&
    beforeEntryCutoff(now, isCommodity) &&
    Number.isFinite(spot) &&
    spot > 0 &&
    quoteFresh &&
    !expiryAfternoonBlocked &&
    expiryIsActive(atmRow?.CE?.expiryDate, now, isCommodity) &&
    expiryIsActive(atmRow?.PE?.expiryDate, now, isCommodity);

  const candidateSide = trend15m.direction === 1 ? "CE" : trend15m.direction === -1 ? "PE" : null;
  const quote = candidateSide ? liquidQuote(atmRow?.[candidateSide], minVolume) : { valid: false, bid: NaN, ask: NaN, spreadPct: Infinity };

  // Build SL & scalp target plan from pullback swing
  let plan = null;
  let riskBoundReason = null;
  if (candidateSide && entry1m.triggered && Number.isFinite(entry1m.pullbackSwing)) {
    const dir = candidateSide === "CE" ? 1 : -1;
    const riskPoints = dir * (spot - entry1m.pullbackSwing);
    const scalpParams = getScalpParams(context.symbol, spot);
    const minRiskPoints = scalpParams.minRiskPoints;
    const maxRiskPoints = scalpParams.maxRiskPoints;
    if (riskPoints > 0 && riskPoints < minRiskPoints) {
      riskBoundReason = `Stop-loss distance (${round(riskPoints)} pts) is too tight (< ${round(minRiskPoints)} pts) — likely 1m noise.`;
    } else if (riskPoints > maxRiskPoints) {
      riskBoundReason = `Stop-loss distance (${round(riskPoints)} pts) is too wide (> ${round(maxRiskPoints)} pts) — skip chasing.`;
    } else if (riskPoints > 0) {
      const target1Spot = round(spot + dir * scalpParams.targetPoints);
      const target2Spot = round(spot + dir * scalpParams.targetPoints * 1.5);
      const leg = atmRow?.[candidateSide];
      const expiryMs = marketTimestamp(`${leg?.expiryDate} ${isCommodity ? "23:30:00" : "15:30:00"}`);
      const tYears = Number.isFinite(expiryMs)
        ? Math.max(0.0005, (expiryMs - now) / (365 * 86_400_000))
        : 7 / 365;
      const greeks = calcOptionGreeks({
        spot,
        strike: atm,
        tYears,
        iv: leg?.impliedVolatility || 0,
        side: candidateSide,
      });
      // PE delta is negative in Black-Scholes; buildPositionPlan expects 0 < delta <= 1
      const effectiveDelta = Number.isFinite(greeks.delta)
        ? Math.min(0.95, Math.max(0.1, Math.abs(greeks.delta)))
        : 0.5;
      const sessionMinutes = isCommodity ? 14 * 60 + 30 : 375;
      const maxHoldTheta = Number.isFinite(greeks.thetaDaily)
        ? round(Math.abs(greeks.thetaDaily) * (40 / sessionMinutes))
        : null;

      const estRoundTripCost = Number.isFinite(quote.ask) && quote.ask > 0
        ? Math.max(MIN_ROUND_TRIP_COST, round(quote.ask * ROUND_TRIP_COST_PCT))
        : 0;
      const candidatePlan = buildPositionPlan({
        side: candidateSide,
        entryPrice: quote.ask,
        spot,
        invalidationSpot: entry1m.pullbackSwing,
        targetSpot: target1Spot,
        target2Spot,
        delta: effectiveDelta,
        roundTripCost: estRoundTripCost,
      });
      if (candidatePlan && candidatePlan.riskRewardRatio >= minRiskReward) {
        plan = { ...candidatePlan, greeks, maxHoldTheta };
      }
    }
  }

  const oiConflict =
    (trend15m.direction === 1 && activity.bias === -1) ||
    (trend15m.direction === -1 && activity.bias === 1);

  let rawSignal = "NO TRADE";
  if (
    marketReady &&
    candleFresh &&
    trend15m.direction !== 0 &&
    !trend15m.emaFlat &&
    trend15m.emaAligned &&
    adxOk &&
    vwapOk &&
    entry1m.triggered &&
    quote.valid &&
    plan?.riskRewardRatio >= minRiskReward
  ) {
    rawSignal = trend15m.direction === 1 ? "BUY CALL" : "BUY PUT";
  }

  const side = rawSignal === "BUY CALL" ? "CE" : rawSignal === "BUY PUT" ? "PE" : null;
  const contract = side
    ? { strike: atm, side, expiry: atmRow?.[side]?.expiryDate, ...quote }
    : null;

  // Compute rule score (0–100) for strict cross-and-return + ADX + VWAP scalp
  let score = 0;
  if (trend15m.direction !== 0) score += 20;
  if (trend15m.emaAligned) score += 10;
  if (adxOk) score += 15;
  if (vwapOk) score += 15;
  if (entry1m.triggered) score += 20;
  if (entry1m.triggered && entry1m.momentumOk) score += 10;
  if (quote.valid && plan?.eligible) score += 10;
  const strength = Math.min(100, Math.round(score));

  const strengthLabel =
    strength >= 75 ? "Strong" : strength >= 50 ? "Moderate" : "Weak";

  let reason;
  if (!marketReady) {
    reason = !quoteFresh
      ? "Option chain quote is stale — waiting for a fresh snapshot."
      : expiryAfternoonBlocked
        ? "Expiry-day afternoon cutoff reached — avoiding 0DTE theta decay."
        : "Waiting for active market session and valid expiry.";
  } else if (trend15m.direction === 0) {
    reason = trend15m.reason;
  } else if (!trend15m.emaAligned) {
    reason = trend15m.reason;
  } else if (!adxOk) {
    reason = `5m trend is ${trend15m.trend}, waiting for ADX(14) ≥ ${SCALP_MIN_ADX} (now ${scalpAdx ?? "—"}).`;
  } else if (!vwapOk) {
    reason = trend15m.direction === 1
      ? `5m is bullish (ADX ${scalpAdx}), waiting for 1m close above session VWAP (${scalpVwap?.value ?? "—"}).`
      : `5m is bearish (ADX ${scalpAdx}), waiting for 1m close below session VWAP (${scalpVwap?.value ?? "—"}).`;
  } else if (!entry1m.triggered) {
    reason = entry1m.reason;
  } else if (!candleFresh) {
    reason = "Latest 1m trigger candle is stale (> 3m old) — waiting for fresh candles.";
  } else if (!quote.valid) {
    reason = `${candidateSide} option quote is illiquid or bid-ask spread exceeds 3%.`;
  } else if (!plan) {
    reason = riskBoundReason
      ?? `No valid stop-loss or 1:${minRiskReward} risk-to-reward from recent pullback swing.`;
  } else {
    const conflictNote = oiConflict
      ? " (Warning: inferred option-chain flow conflicts.)"
      : "";
    const tsNote = context.timestampSource === "local"
      ? " (Note: tick used local receipt time.)"
      : "";
    reason =
      rawSignal === "BUY CALL"
        ? `EMA 9/15 ${trendLabel} bullish scalp (ADX ${scalpAdx}, > VWAP ${scalpVwap?.value}) + 1m cross-and-return confirmed. SL ${entry1m.pullbackSwing}.${conflictNote}${tsNote}`
        : `EMA 9/15 ${trendLabel} bearish scalp (ADX ${scalpAdx}, < VWAP ${scalpVwap?.value}) + 1m cross-and-return confirmed. SL ${entry1m.pullbackSwing}.${conflictNote}${tsNote}`;
  }

  const signal =
    rawSignal === "BUY CALL"
      ? `BUY CALL (CE) — ${trendLabel} Scalp + 1m Return`
      : rawSignal === "BUY PUT"
        ? `BUY PUT (PE) — ${trendLabel} Scalp + 1m Return`
        : trend15m.direction === 1
          ? `WAIT (CALL ONLY) — Awaiting 1m Scalp Setup`
          : trend15m.direction === -1
            ? `WAIT (PUT ONLY) — Awaiting 1m Scalp Setup`
            : `WAIT — No clear ${trendLabel} trend`;

  const checklist = [
    { id: "trend15m", label: `${trendLabel} trend clearly above/below both EMAs`, passed: trend15m.direction !== 0 },
    { id: "notFlat", label: "EMA 9 & EMA 15 not flat or tangled", passed: trend15m.ready && !trend15m.emaFlat },
    { id: "adx5m", label: `5m ADX(14) ≥ ${SCALP_MIN_ADX} (no chop)`, passed: adxOk },
    { id: "vwap", label: "1m close agrees with session VWAP", passed: vwapOk },
    { id: "crossReturn", label: "1m cross-and-return completed (no EMA touch)", passed: entry1m.triggered },
    { id: "momentumClose", label: "1m candle closed with momentum", passed: entry1m.triggered && entry1m.momentumOk },
    { id: "slTarget", label: `Stop-loss & 1:${minRiskReward} target identified`, passed: Boolean(plan?.eligible) },
    { id: "liquidity", label: "Option quote liquid (spread ≤ 3%)", passed: quote.valid },
  ];

  const oiChangeBiasLabel =
    activity.bias === 1
      ? "Inferred bullish positioning"
      : activity.bias === -1
        ? "Inferred bearish positioning"
        : "Mixed activity";

  return {
    signal,
    rawSignal,
    strength,
    strengthLabel,
    reason,
    confirmed: rawSignal !== "NO TRADE",
    reversalSignal: rawSignal,
    contract,
    tradePlan: side ? plan : null,
    pcr: Number.isFinite(pcr) ? pcr.toFixed(2) : "—",
    pcrBias: pcrLabel(pcr),
    oiChangeBias: oiChangeBiasLabel,
    activity,
    nearestSupport: closestSup,
    nearestResistance: closestRes,
    supportState: wallState(levelRow(closestSup), "PE", activityContext),
    resistanceState: wallState(levelRow(closestRes), "CE", activityContext),
    topSupport: support,
    topResistance: resistance,
    distToRes,
    distToSup,
    timestampSource: context.timestampSource ?? null,
    emaStrategy: {
      mode: "scalp",
      trendIntervalMinutes,
      minRiskReward,
      fastPeriod: EMA_FAST_PERIOD,
      slowPeriod: EMA_SLOW_PERIOD,
      trend15m,
      entry1m,
      adx: scalpAdx,
      minAdx: SCALP_MIN_ADX,
      adxOk,
      vwap: scalpVwap?.value ?? null,
      vwapOk,
      checklist,
      riskRewardRatio: plan?.riskRewardRatio ?? minRiskReward,
    },
  };
}

/**
 * Pure chart-only MTF EMA 9/15 + VWAP + ADX(14) + ATR(14) signal generator.
 * Does NOT block on liquidQuote, option-chain staleness, or OI walls.
 * If a live ATM quote is available, it enriches the trade plan with option
 * entry/SL/targets; otherwise it emits a clean spot-based trade plan.
 */
function generateChartOnlySignal(rows, atm, pcr, spot, context = {}) {
  const now = context.now ?? Date.now();
  const atmRow = rows.find((r) => r.strikePrice === atm);
  const pitch = strikePitch(rows, spot);

  const resistance = topResistance(rows, spot);
  const support = topSupport(rows, spot);
  const levels = nearestLevels(rows, spot);
  const closestRes = levels.resistance;
  const closestSup = levels.support;
  const distToRes = closestRes != null ? closestRes - spot : null;
  const distToSup = closestSup != null ? spot - closestSup : null;

  const activityContext = { ...context, mode: "intraday" };
  const activity = aggregateActivity(rows, atm, pitch, activityContext);
  const levelRow = (level) => rows.find((r) => r.strikePrice === level);

  const isCommodity = Boolean(context.isCommodity);
  const isIndex = context.isIndex !== false;
  const minVolume = context.minVolume ?? (isCommodity ? 50 : isIndex ? 1000 : 200);

  const candles15m = context.candles15m ?? (context.intervalMinutes === 15 ? context.candles : []);
  const candles5m = context.candles5m ?? (context.intervalMinutes === 5 ? context.candles : []);

  const chart = evaluateChartOnly5m({
    candles15m,
    candles5m,
    spot,
    now,
    isIndex,
    isCommodity,
    config: context.chartOptions,
  });

  const triggerCandleCloseTs = chart.triggerCandleTs != null
    ? marketTimestamp(chart.triggerCandleTs) + CHART_ONLY_CONFIG.entryIntervalMinutes * 60_000
    : NaN;
  const candleFresh = !chart.triggered || (
    Number.isFinite(triggerCandleCloseTs) &&
    triggerCandleCloseTs <= now + 5000 &&
    now - triggerCandleCloseTs <= CHART_ONLY_CONFIG.maxCandleAgeMs
  );
  const marketReady =
    context.marketOpen === true &&
    beforeEntryCutoff(now, isCommodity) &&
    Number.isFinite(spot) &&
    spot > 0;

  let rawSignal = "NO TRADE";
  if (marketReady && candleFresh && chart.triggered) {
    rawSignal = chart.direction === 1 ? "BUY CALL" : "BUY PUT";
  }

  const side = rawSignal === "BUY CALL" ? "CE" : rawSignal === "BUY PUT" ? "PE" : null;
  const leg = side ? atmRow?.[side] : null;
  const quote = side ? liquidQuote(leg, minVolume) : { valid: false, bid: NaN, ask: NaN, spreadPct: Infinity };

  let contract = null;
  let plan = null;
  if (side && Number.isFinite(chart.stopSpot) && Number.isFinite(chart.target1Spot)) {
    const expiryMs = marketTimestamp(`${leg?.expiryDate} ${isCommodity ? "23:30:00" : "15:30:00"}`);
    const tYears = Number.isFinite(expiryMs)
      ? Math.max(0.0005, (expiryMs - now) / (365 * 86_400_000))
      : 7 / 365;
    const greeks = leg
      ? calcOptionGreeks({ spot, strike: atm, tYears, iv: leg.impliedVolatility || 0, side })
      : null;
    const effectiveDelta = greeks && Number.isFinite(greeks.delta)
      ? Math.min(0.95, Math.max(0.1, Math.abs(greeks.delta)))
      : 0.5;
    const sessionMinutes = isCommodity ? 14 * 60 + 30 : 375;
    const maxHoldTheta = greeks && Number.isFinite(greeks.thetaDaily)
      ? round(Math.abs(greeks.thetaDaily) * (60 / sessionMinutes))
      : null;

    if (quote.valid) {
      const estRoundTripCost = Math.max(MIN_ROUND_TRIP_COST, round(quote.ask * ROUND_TRIP_COST_PCT));
      const optPlan = buildPositionPlan({
        side,
        entryPrice: quote.ask,
        spot,
        invalidationSpot: chart.stopSpot,
        targetSpot: chart.target1Spot,
        target2Spot: chart.target2Spot,
        delta: effectiveDelta,
        roundTripCost: estRoundTripCost,
      });
      if (optPlan) {
        plan = { ...optPlan, eligible: true, chartOnly: true, quoteVerified: true, greeks, maxHoldTheta };
      }
      contract = { strike: atm, side, expiry: leg?.expiryDate, ...quote };
    } else {
      // Chart-only fallback plan: never drop a valid chart signal because of missing/wide option quote
      contract = {
        strike: atm,
        side,
        expiry: leg?.expiryDate ?? null,
        bid: Number.isFinite(quote.bid) ? quote.bid : null,
        ask: Number.isFinite(quote.ask) ? quote.ask : null,
        spreadPct: Number.isFinite(quote.spreadPct) ? quote.spreadPct : null,
        valid: false,
      };
      plan = {
        side,
        entryPrice: leg?.lastPrice > 0 ? round(leg.lastPrice) : null,
        entrySpot: round(spot),
        invalidationSpot: chart.stopSpot,
        targetSpot: chart.target1Spot,
        target2Spot: chart.target2Spot,
        stopLoss: null,
        target1: null,
        target2: null,
        maxRisk: null,
        riskRewardRatio: chart.target1R,
        eligible: true,
        chartOnly: true,
        quoteVerified: false,
        delta: round(effectiveDelta, 2),
        roundTripCost: null,
        greeks,
        maxHoldTheta,
      };
    }
  }

  const passedCount = chart.checklist.filter((c) => c.passed).length;
  const strength = Math.round((passedCount / chart.checklist.length) * 100);
  const strengthLabel = strength >= 75 ? "Strong" : strength >= 50 ? "Moderate" : "Weak";

  let reason;
  if (rawSignal !== "NO TRADE") {
    const quoteNote = quote.valid ? "" : " (Chart-only: verify live ATM bid-ask before entering.)";
    reason = `${chart.reason}${quoteNote}`;
  } else if (!marketReady) {
    reason = context.marketOpen !== true
      ? `Market closed. Last chart status: ${chart.blocker ?? chart.reason}`
      : `Outside trading entry hours. Last chart status: ${chart.blocker ?? chart.reason}`;
  } else if (!candleFresh) {
    reason = "Latest 5m chart trigger candle is stale (> 10m old) — waiting for fresh 5m close.";
  } else {
    reason = chart.reason;
  }

  const signal =
    rawSignal === "BUY CALL"
      ? "CHART BUY CALL (CE) — 15m/5m EMA + VWAP + ADX"
      : rawSignal === "BUY PUT"
        ? "CHART BUY PUT (PE) — 15m/5m EMA + VWAP + ADX"
        : chart.direction === 1
          ? `WAIT (CALL BIAS) — ${chart.blocker ?? "Awaiting 5m trigger"}`
          : chart.direction === -1
            ? `WAIT (PUT BIAS) — ${chart.blocker ?? "Awaiting 5m trigger"}`
            : `WAIT — ${chart.blocker ?? "No clear 15m trend"}`;

  const oiChangeBiasLabel =
    activity.bias === 1
      ? "Inferred bullish positioning"
      : activity.bias === -1
        ? "Inferred bearish positioning"
        : "Mixed activity";

  return {
    signal,
    rawSignal,
    strength,
    strengthLabel,
    reason,
    confirmed: rawSignal !== "NO TRADE",
    reversalSignal: rawSignal,
    contract,
    tradePlan: side ? plan : null,
    pcr: Number.isFinite(pcr) ? pcr.toFixed(2) : "—",
    pcrBias: pcrLabel(pcr),
    oiChangeBias: oiChangeBiasLabel,
    activity,
    nearestSupport: closestSup,
    nearestResistance: closestRes,
    supportState: wallState(levelRow(closestSup), "PE", activityContext),
    resistanceState: wallState(levelRow(closestRes), "CE", activityContext),
    topSupport: support,
    topResistance: resistance,
    distToRes,
    distToSup,
    timestampSource: context.timestampSource ?? null,
    emaStrategy: null,
    chartStrategy: {
      mode: "chart",
      ...chart,
      riskRewardRatio: plan?.riskRewardRatio ?? chart.target1R,
    },
  };
}
