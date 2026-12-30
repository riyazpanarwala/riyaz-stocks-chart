// ═══════════════════════════════════════════════════════════════
// CHART-ONLY MTF EMA + VWAP + ADX + ATR SIGNAL ENGINE (pure)
// Backtest-selected chart-only strategy for option buying:
//   - 15m trend:  Close above/below both EMA 9 & EMA 15, aligned,
//                 separation >= 0.04%, and 15m ADX(14) >= 20.
//   - 5m trigger: Pullback/touch return close back across EMA 9/15
//                 with directional body ratio >= 0.45 and session
//                 VWAP agreement (CALL > VWAP, PUT < VWAP).
//   - Risk plan:  1.2 × ATR(14) stop-loss clamped to instrument %
//                 bounds, pure chart-only 1:2.0R (T1) and 1:3.0R (T2).
// ═══════════════════════════════════════════════════════════════
import { ema } from "../../../engine/indicators/ema.js";
import { adx } from "../../../engine/indicators/adx.js";
import { atr } from "../../../engine/indicators/atr.js";
import { marketTimestamp } from "./tradeRules.js";

export const CHART_ONLY_CONFIG = Object.freeze({
  trendIntervalMinutes: 15,
  entryIntervalMinutes: 5,
  fastPeriod: 9,
  slowPeriod: 15,
  minSeparationPct: 0.0004, // 0.04%
  adxPeriod: 14,
  minAdx: 20,
  atrPeriod: 14,
  atrMultiplier: 1.2,
  minBodyRatio: 0.45,
  target1R: 2.0,
  target2R: 3.0,
  maxCandleAgeMs: 10 * 60_000, // 2 completed 5m bars
  startTimeIst: "09:30",
  endTimeIst: "14:45",
});

export const CHART_RISK_BOUNDS = Object.freeze({
  index: Object.freeze({ minPct: 0.0006, maxPct: 0.0035 }),     // 0.06% – 0.35%
  stock: Object.freeze({ minPct: 0.0012, maxPct: 0.0080 }),     // 0.12% – 0.80%
  commodity: Object.freeze({ minPct: 0.0008, maxPct: 0.0045 }), // 0.08% – 0.45%
});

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

function round(val, digits = 2) {
  if (!Number.isFinite(val)) return null;
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

export function completedCandles(candles = [], intervalMinutes = 5, now = Date.now()) {
  const intervalMs = Math.max(1, Number(intervalMinutes) || 5) * 60_000;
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
 * Resample 5m bars into 15m completed bars chronologically.
 * Used as fallback if explicit 15m candles aren't provided or are sparse.
 */
export function resample5mTo15m(bars5m = []) {
  const buckets = new Map();
  for (const b of bars5m) {
    const bucketTs = Math.floor(b.ts / (15 * 60_000)) * (15 * 60_000);
    if (!buckets.has(bucketTs)) {
      buckets.set(bucketTs, {
        date: new Date(bucketTs).toISOString(),
        ts: bucketTs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 0,
      });
    } else {
      const k = buckets.get(bucketTs);
      k.high = Math.max(k.high, b.high);
      k.low = Math.min(k.low, b.low);
      k.close = b.close;
      k.volume += b.volume || 0;
    }
  }
  return [...buckets.values()].sort((a, b) => a.ts - b.ts);
}

/**
 * Compute same-session VWAP for the latest IST day in `bars`.
 * Falls back to cumulative typical price mean when volume is 0 (index spot feeds).
 */
export function computeSessionVwap(bars = []) {
  if (!bars.length) return null;
  const lastDay = IST_DAY_FMT.format(bars[bars.length - 1].ts);
  const sessionBars = bars.filter((b) => IST_DAY_FMT.format(b.ts) === lastDay);
  if (!sessionBars.length) return null;

  let pv = 0;
  let vol = 0;
  let tpSum = 0;
  let hasVol = false;
  let lastVwap = null;

  sessionBars.forEach((b, idx) => {
    const tp = (b.high + b.low + b.close) / 3;
    if (b.volume > 0) {
      hasVol = true;
      pv += tp * b.volume;
      vol += b.volume;
    }
    tpSum += tp;
    lastVwap = hasVol && vol > 0 ? pv / vol : tpSum / (idx + 1);
  });

  return {
    value: round(lastVwap),
    usesVolume: hasVol && vol > 0,
    sessionBars: sessionBars.length,
  };
}

export function resolveChartRiskBounds(spot, { isIndex = true, isCommodity = false } = {}) {
  const s = Number.isFinite(spot) && spot > 0 ? spot : 0;
  const pct = isCommodity
    ? CHART_RISK_BOUNDS.commodity
    : isIndex
      ? CHART_RISK_BOUNDS.index
      : CHART_RISK_BOUNDS.stock;
  return {
    minRiskPoints: s * pct.minPct,
    maxRiskPoints: s * pct.maxPct,
  };
}

/**
 * Evaluate the chart-only MTF EMA 9/15 + VWAP + ADX(14) + ATR(14) strategy.
 */
export function evaluateChartOnly5m({
  candles15m = [],
  candles5m = [],
  spot = 0,
  now = Date.now(),
  isIndex = true,
  isCommodity = false,
  config = {},
} = {}) {
  const cfg = { ...CHART_ONLY_CONFIG, ...config };
  const bars5m = completedCandles(candles5m, cfg.entryIntervalMinutes, now);
  let bars15m = completedCandles(candles15m, cfg.trendIntervalMinutes, now);
  if (bars15m.length < cfg.slowPeriod && bars5m.length >= cfg.slowPeriod * 3) {
    bars15m = resample5mTo15m(bars5m);
  }

  const baseChecklist = (overrides = {}) => [
    { id: "trend15m", label: "15m close & EMA 9/15 aligned", passed: Boolean(overrides.trend15m) },
    { id: "adx15", label: `15m ADX(14) ≥ ${cfg.minAdx} (no chop)`, passed: Boolean(overrides.adx15) },
    { id: "vwap", label: "5m close agrees with session VWAP", passed: Boolean(overrides.vwap) },
    { id: "pullback5m", label: "5m pullback/touch return close", passed: Boolean(overrides.pullback5m) },
    { id: "momentum5m", label: `5m candle body ≥ ${Math.round(cfg.minBodyRatio * 100)}%`, passed: Boolean(overrides.momentum5m) },
    { id: "riskBounds", label: "ATR(1.2×) SL within risk bounds", passed: Boolean(overrides.riskBounds) },
  ];

  if (bars15m.length < cfg.slowPeriod || bars5m.length < cfg.slowPeriod + 2) {
    return {
      triggered: false,
      direction: 0,
      side: null,
      stage: "INSUFFICIENT_DATA",
      blocker: `Need ${cfg.slowPeriod} completed 15m (have ${bars15m.length}) & ${cfg.slowPeriod + 2} completed 5m bars (have ${bars5m.length})`,
      trend15m: { trend: "UNKNOWN", direction: 0, ema9: null, ema15: null, adx: null, separationPct: null },
      entry5m: { stage: "INSUFFICIENT_DATA", ema9: null, ema15: null, bodyRatio: 0, close: null },
      vwap: null,
      atr5: null,
      stopSpot: null,
      target1Spot: null,
      target2Spot: null,
      riskPoints: null,
      triggerCandleTs: bars5m.length ? bars5m[bars5m.length - 1].date : null,
      checklist: baseChecklist(),
      reason: `Waiting for enough completed candles (15m: ${bars15m.length}/${cfg.slowPeriod}, 5m: ${bars5m.length}/${cfg.slowPeriod + 2}).`,
    };
  }

  // ── 1) 15m Trend + ADX(14) ──────────────────────────────────
  const c15 = bars15m.map((b) => b.close);
  const ema9_15Series = ema(c15, cfg.fastPeriod);
  const ema15_15Series = ema(c15, cfg.slowPeriod);
  const adx15Result = adx(bars15m, cfg.adxPeriod);
  const i15 = bars15m.length - 1;
  const e9_15 = ema9_15Series[i15];
  const e15_15 = ema15_15Series[i15];
  const close15 = bars15m[i15].close;
  const adxVal = adx15Result?.adx?.[i15];
  const sepPct = close15 > 0 && Number.isFinite(e9_15) && Number.isFinite(e15_15)
    ? Math.abs(e9_15 - e15_15) / close15
    : 0;

  let trend = "NEUTRAL";
  let direction = 0;
  if (!Number.isFinite(e9_15) || !Number.isFinite(e15_15)) {
    trend = "UNKNOWN";
  } else if (sepPct < cfg.minSeparationPct) {
    trend = "SIDEWAYS";
  } else if (close15 > Math.max(e9_15, e15_15) && e9_15 > e15_15) {
    trend = "BULLISH";
    direction = 1;
  } else if (close15 < Math.min(e9_15, e15_15) && e9_15 < e15_15) {
    trend = "BEARISH";
    direction = -1;
  }

  const trendOk = direction !== 0;
  const adxOk = Number.isFinite(adxVal) && adxVal >= cfg.minAdx;

  // ── 2) 5m EMA 9/15 + ATR(14) + Session VWAP ─────────────────
  const c5 = bars5m.map((b) => b.close);
  const ema9_5Series = ema(c5, cfg.fastPeriod);
  const ema15_5Series = ema(c5, cfg.slowPeriod);
  const atr5Series = atr(bars5m, cfg.atrPeriod);
  const vwapInfo = computeSessionVwap(bars5m);

  const i5 = bars5m.length - 1;
  const curr5 = bars5m[i5];
  const prev5 = bars5m[i5 - 1];
  const e9_5 = ema9_5Series[i5];
  const e15_5 = ema15_5Series[i5];
  const prevE9_5 = ema9_5Series[i5 - 1];
  const prevE15_5 = ema15_5Series[i5 - 1];
  const atrVal = atr5Series[i5];

  const barTime = IST_TIME_FMT.format(curr5.ts);
  const inWindow = !cfg.startTimeIst || !cfg.endTimeIst || isCommodity
    ? true
    : barTime >= cfg.startTimeIst && barTime <= cfg.endTimeIst;

  const range5 = curr5.high - curr5.low;
  const body5 = Math.abs(curr5.close - curr5.open);
  const bodyRatio = range5 > 0 ? body5 / range5 : 0;

  const maxE5 = Math.max(e9_5, e15_5);
  const minE5 = Math.min(e9_5, e15_5);
  const prevMaxE5 = Math.max(prevE9_5, prevE15_5);
  const prevMinE5 = Math.min(prevE9_5, prevE15_5);

  const bullTouchReturn = curr5.close > maxE5 && (prev5.close <= prevMaxE5 || curr5.low <= maxE5);
  const bearTouchReturn = curr5.close < minE5 && (prev5.close >= prevMinE5 || curr5.high >= minE5);

  const pullbackOk = direction === 1 ? bullTouchReturn : direction === -1 ? bearTouchReturn : false;
  const momentumOk = direction === 1
    ? curr5.close > curr5.open && bodyRatio >= cfg.minBodyRatio
    : direction === -1
      ? curr5.close < curr5.open && bodyRatio >= cfg.minBodyRatio
      : false;
  const vwapOk = vwapInfo?.value != null && (
    direction === 1 ? curr5.close > vwapInfo.value : direction === -1 ? curr5.close < vwapInfo.value : false
  );

  // ── 3) ATR Stop-Loss & Pure Chart R:R Targets ───────────────
  const entryRef = Number.isFinite(spot) && spot > 0 ? spot : curr5.close;
  let stopSpot = null;
  let target1Spot = null;
  let target2Spot = null;
  let riskPoints = null;
  let riskBoundsOk = false;

  if (direction !== 0 && Number.isFinite(atrVal) && atrVal > 0) {
    const rawRisk = atrVal * cfg.atrMultiplier;
    const { minRiskPoints, maxRiskPoints } = resolveChartRiskBounds(entryRef, { isIndex, isCommodity });
    riskPoints = round(rawRisk);
    if (rawRisk >= minRiskPoints && rawRisk <= maxRiskPoints) {
      riskBoundsOk = true;
      stopSpot = round(entryRef - direction * rawRisk);
      target1Spot = round(entryRef + direction * rawRisk * cfg.target1R);
      target2Spot = round(entryRef + direction * rawRisk * cfg.target2R);
    }
  }

  const checklist = baseChecklist({
    trend15m: trendOk,
    adx15: adxOk,
    vwap: vwapOk,
    pullback5m: pullbackOk,
    momentum5m: momentumOk,
    riskBounds: riskBoundsOk,
  });

  // Determine exact human-readable blocker & stage
  let stage = "WAITING";
  let blocker = null;
  let reason = "";
  const triggered = inWindow && trendOk && adxOk && vwapOk && pullbackOk && momentumOk && riskBoundsOk;

  if (triggered) {
    stage = "TRIGGERED";
    reason = direction === 1
      ? `Chart-only BUY CALL: 15m bullish (ADX ${round(adxVal, 1)}), 5m EMA pullback return > VWAP (${vwapInfo.value}), ATR SL ${stopSpot}.`
      : `Chart-only BUY PUT: 15m bearish (ADX ${round(adxVal, 1)}), 5m EMA pullback return < VWAP (${vwapInfo.value}), ATR SL ${stopSpot}.`;
  } else if (!inWindow) {
    stage = "OUTSIDE_WINDOW";
    blocker = `Outside entry window (${cfg.startTimeIst}–${cfg.endTimeIst} IST)`;
    reason = `Current 5m bar (${barTime} IST) is outside the chart entry window (${cfg.startTimeIst}–${cfg.endTimeIst} IST).`;
  } else if (!trendOk) {
    stage = trend === "SIDEWAYS" ? "SIDEWAYS" : "WAITING_TREND";
    blocker = trend === "SIDEWAYS"
      ? `15m EMAs flat (${round(sepPct * 100, 3)}% < ${round(cfg.minSeparationPct * 100, 2)}%)`
      : "15m close & EMA 9/15 not aligned";
    reason = trend === "SIDEWAYS"
      ? `15m EMA 9 & 15 are flat/tangled (${round(sepPct * 100, 3)}% separation) — no trade.`
      : `Waiting for 15m close above both EMAs (EMA9 > EMA15) or below both (EMA9 < EMA15).`;
  } else if (!adxOk) {
    stage = "LOW_ADX";
    blocker = `15m ADX ${Number.isFinite(adxVal) ? round(adxVal, 1) : "—"} < ${cfg.minAdx}`;
    reason = `15m trend is ${trend}, waiting for ADX(14) ≥ ${cfg.minAdx} (now ${Number.isFinite(adxVal) ? round(adxVal, 1) : "unavailable"}).`;
  } else if (!vwapOk) {
    stage = "VWAP_FILTER";
    blocker = direction === 1
      ? `5m close (${round(curr5.close)}) ≤ VWAP (${vwapInfo?.value ?? "—"})`
      : `5m close (${round(curr5.close)}) ≥ VWAP (${vwapInfo?.value ?? "—"})`;
    reason = direction === 1
      ? `15m is bullish (ADX ${round(adxVal, 1)}), waiting for 5m close above session VWAP (${vwapInfo?.value ?? "—"}).`
      : `15m is bearish (ADX ${round(adxVal, 1)}), waiting for 5m close below session VWAP (${vwapInfo?.value ?? "—"}).`;
  } else if (!pullbackOk) {
    stage = "WAITING_PULLBACK";
    blocker = direction === 1
      ? "Waiting for 5m pullback/touch return above EMA 9/15"
      : "Waiting for 5m pullback/touch return below EMA 9/15";
    reason = `15m ${trend}, ADX ${round(adxVal, 1)} & VWAP OK — waiting for a 5m pullback/touch return across EMA 9/15.`;
  } else if (!momentumOk) {
    stage = "WAITING_MOMENTUM";
    blocker = `5m body ${Math.round(bodyRatio * 100)}% < ${Math.round(cfg.minBodyRatio * 100)}%`;
    reason = `5m pullback returned, but candle body (${Math.round(bodyRatio * 100)}%) is below ${Math.round(cfg.minBodyRatio * 100)}% or wrong color.`;
  } else if (!riskBoundsOk) {
    stage = "RISK_BOUNDS";
    blocker = `ATR SL (${riskPoints ?? "—"} pts) outside allowed range`;
    reason = `All chart conditions passed, but ATR(1.2×) stop-loss (${riskPoints ?? "—"} pts) is outside instrument risk bounds.`;
  }

  return {
    triggered,
    direction,
    side: direction === 1 ? "CE" : direction === -1 ? "PE" : null,
    stage,
    blocker,
    reason,
    trend15m: {
      trend,
      direction,
      ema9: round(e9_15),
      ema15: round(e15_15),
      close: round(close15),
      adx: round(adxVal, 1),
      separationPct: round(sepPct * 100, 3),
    },
    entry5m: {
      stage,
      ema9: round(e9_5),
      ema15: round(e15_5),
      close: round(curr5.close),
      open: round(curr5.open),
      bodyRatio: round(bodyRatio, 2),
      pullbackOk,
      momentumOk,
      candleCount: bars5m.length,
    },
    vwap: vwapInfo,
    atr5: round(atrVal),
    stopSpot,
    target1Spot,
    target2Spot,
    riskPoints,
    target1R: cfg.target1R,
    target2R: cfg.target2R,
    minAdx: cfg.minAdx,
    triggerCandleTs: curr5.date,
    checklist,
  };
}
