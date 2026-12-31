// ═══════════════════════════════════════════════════════════════
// V-SHAPE REVERSAL DETECTOR (pure)
// Separate from Chart 5m pullback logic so trend-continuation rules
// stay untouched. Detects sharp V-bottom recoveries (and inverted-V
// tops) ONLY when completed 5m structure reclaim AND PCR shift agree.
// ═══════════════════════════════════════════════════════════════
import { ema } from "../../../engine/indicators/ema.js";
import { completedCandles } from "./chartSignalEngine.js";
import { marketTimestamp } from "./tradeRules.js";

export const V_REVERSAL_CONFIG = Object.freeze({
  entryIntervalMinutes: 5,
  fastPeriod: 9,
  slowPeriod: 15,
  swingLookbackBars: 4,          // prior 4 completed 5m bars (~20m) define cap/floor to reclaim
  minBaseLookbackBars: 8,        // minimum completed 5m bars (~40m) to evaluate base
  maxBaseLookbackBars: 24,       // up to 2 hours of same-day 5m bars for double-bottom/top
  doubleExtremeTolPct: 0.0008,   // 0.08% tolerance (~65 pts on SENSEX)
  minPriorRangePct: 0.0015,      // 0.15% minimum prior extension (~122 pts on SENSEX)
  minReclaimBodyRatio: 0.50,     // reclaim candle body >= 50% of high-low range
  minPcrDelta: 0.04,             // PCR must shift >= +0.04 (CE) or <= -0.04 (PE)
  pcrMinLookbackMs: 2 * 60_000,  // at least 2m span between PCR readings
  pcrMaxLookbackMs: 12 * 60_000, // look up to 12m back for PCR shift
  maxCandleAgeMs: 10 * 60_000,   // trigger candle must be <= 2 completed 5m bars old
  startTimeIst: "09:45",
  endTimeIst: "14:45",
  target1R: 1.8,
  target2R: 2.8,
  strength: 80,
});

export const V_REVERSAL_RISK_BOUNDS = Object.freeze({
  index: Object.freeze({ minPct: 0.0006, maxPct: 0.0040 }),     // 0.06% – 0.40%
  stock: Object.freeze({ minPct: 0.0012, maxPct: 0.0090 }),     // 0.12% – 0.90%
  commodity: Object.freeze({ minPct: 0.0008, maxPct: 0.0050 }), // 0.08% – 0.50%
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
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function toMs(ts) {
  if (Number.isFinite(ts)) return ts;
  const parsed = marketTimestamp(ts);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * Compute PCR change over a recent elapsed-time window using snapshots.
 * Works with both useSnapshotHistory objects ({ ts: number, pcr }) and
 * OI JSONL snapshots ({ ts: ISO string, pcr }).
 */
export function computePcrShift(snapshots = [], {
  now = Date.now(),
  currentPcr = null,
  minLookbackMs = V_REVERSAL_CONFIG.pcrMinLookbackMs,
  maxLookbackMs = V_REVERSAL_CONFIG.pcrMaxLookbackMs,
} = {}) {
  const valid = (snapshots ?? [])
    .map((s) => ({
      ts: toMs(s?.ts),
      pcr: Number(s?.pcr),
    }))
    .filter((s) => Number.isFinite(s.ts) && Number.isFinite(s.pcr) && s.pcr > 0 && s.ts <= now)
    .sort((a, b) => a.ts - b.ts);

  const latestTs = valid.length ? valid[valid.length - 1].ts : NaN;
  const latestPcr = Number.isFinite(Number(currentPcr)) && Number(currentPcr) > 0
    ? Number(currentPcr)
    : (valid.length ? valid[valid.length - 1].pcr : null);

  if (!Number.isFinite(latestPcr) || valid.length === 0 || !Number.isFinite(latestTs)) {
    return { ok: false, currentPcr: latestPcr, prevPcr: null, delta: null, elapsedSec: null };
  }

  // Reject stale PCR endpoints rather than treating historical shifts as current confirmation
  if (Number.isFinite(now) && now - latestTs > maxLookbackMs) {
    return { ok: false, currentPcr: round(latestPcr, 3), prevPcr: null, delta: null, elapsedSec: null };
  }

  const windowStart = latestTs - maxLookbackMs;
  const windowEnd = latestTs - minLookbackMs;
  const candidates = valid.filter((s) => s.ts >= windowStart && s.ts <= windowEnd);
  if (!candidates.length) {
    return { ok: false, currentPcr: round(latestPcr, 3), prevPcr: null, delta: null, elapsedSec: null };
  }

  // Pick the earliest snapshot inside the valid lookback window to capture the full shift
  const baseline = candidates[0];
  const delta = latestPcr - baseline.pcr;
  const elapsedSec = Math.round((latestTs - baseline.ts) / 1000);

  return {
    ok: true,
    currentPcr: round(latestPcr, 3),
    prevPcr: round(baseline.pcr, 3),
    delta: round(delta, 3),
    elapsedSec,
  };
}

function resolveRiskBounds(spot, { isIndex = true, isCommodity = false } = {}) {
  const s = Number.isFinite(spot) && spot > 0 ? spot : 0;
  const b = isCommodity
    ? V_REVERSAL_RISK_BOUNDS.commodity
    : isIndex
      ? V_REVERSAL_RISK_BOUNDS.index
      : V_REVERSAL_RISK_BOUNDS.stock;
  return { minRisk: s * b.minPct, maxRisk: s * b.maxPct };
}

/**
 * Detect a V-shape recovery (BULLISH_V_REVERSAL -> CE) or inverted-V reversal
 * (BEARISH_V_REVERSAL -> PE) using completed 5m bars + PCR shift confirmation.
 */
export function evaluateVReversal({
  candles5m = [],
  snapshots = [],
  spot = 0,
  pcr = null,
  now = Date.now(),
  isIndex = true,
  isCommodity = false,
  config = {},
} = {}) {
  const cfg = { ...V_REVERSAL_CONFIG, ...config };
  const empty = (stage, blocker, reason, extra = {}) => ({
    triggered: false,
    direction: 0,
    side: null,
    type: null,
    strength: 0,
    stage,
    blocker,
    reason,
    baseLevel: null,
    reclaimedLevel: null,
    pcrCurrent: null,
    pcrPrev: null,
    pcrDelta: null,
    pcrElapsedSec: null,
    stopSpot: null,
    target1Spot: null,
    target2Spot: null,
    riskPoints: null,
    target1R: cfg.target1R,
    target2R: cfg.target2R,
    triggerCandleTs: null,
    ...extra,
  });

  const bars5m = completedCandles(candles5m, cfg.entryIntervalMinutes, now);
  if (bars5m.length < cfg.slowPeriod + cfg.swingLookbackBars) {
    return empty(
      "INSUFFICIENT_DATA",
      `Need ${cfg.slowPeriod + cfg.swingLookbackBars} completed 5m bars (have ${bars5m.length})`,
      `Waiting for more completed 5m candles (${bars5m.length}/${cfg.slowPeriod + cfg.swingLookbackBars}).`,
    );
  }

  const curr = bars5m[bars5m.length - 1];
  const barDay = IST_DAY_FMT.format(curr.ts);
  const barTime = IST_TIME_FMT.format(curr.ts);
  const inWindow = isCommodity
    ? barTime < "23:20"
    : (!cfg.startTimeIst || !cfg.endTimeIst
        ? true
        : (barTime >= cfg.startTimeIst && barTime <= cfg.endTimeIst));

  if (!inWindow) {
    const windowLabel = isCommodity ? "before 23:20 IST" : `${cfg.startTimeIst}–${cfg.endTimeIst} IST`;
    return empty(
      "OUTSIDE_WINDOW",
      `Outside V-reversal window (${windowLabel})`,
      `Current 5m bar (${barTime} IST) is outside the V-reversal entry window.`,
      { triggerCandleTs: curr.date },
    );
  }

  const closes = bars5m.map((b) => b.close);
  const ema9Series = ema(closes, cfg.fastPeriod);
  const ema15Series = ema(closes, cfg.slowPeriod);
  const i = bars5m.length - 1;
  const e9 = ema9Series[i];
  const e15 = ema15Series[i];
  if (!Number.isFinite(e9) || !Number.isFinite(e15)) {
    return empty("INSUFFICIENT_DATA", "5m EMA 9/15 unavailable", "Waiting for valid 5m EMA values.");
  }

  const sameDay = bars5m.filter((b) => IST_DAY_FMT.format(b.ts) === barDay);
  const priorSameDay = sameDay.slice(0, -1);
  if (priorSameDay.length < cfg.minBaseLookbackBars) {
    return empty(
      "INSUFFICIENT_DATA",
      `Need ${cfg.minBaseLookbackBars} same-day prior 5m bars (have ${priorSameDay.length})`,
      "Waiting for intraday structure to form before checking V-reversals.",
      { triggerCandleTs: curr.date },
    );
  }

  const baseWindow = priorSameDay.slice(-cfg.maxBaseLookbackBars);
  const swingWindow = priorSameDay.slice(-cfg.swingLookbackBars);
  const baseLow = Math.min(...baseWindow.map((b) => b.low));
  const baseHigh = Math.max(...baseWindow.map((b) => b.high));
  const swingHigh = Math.max(...swingWindow.map((b) => b.high));
  const swingLow = Math.min(...swingWindow.map((b) => b.low));
  const priorRange = baseHigh - baseLow;

  const entryRef = Number.isFinite(spot) && spot > 0 ? spot : curr.close;
  const range5 = curr.high - curr.low;
  const body5 = Math.abs(curr.close - curr.open);
  const bodyRatio = range5 > 0 ? body5 / range5 : 0;

  const pcrInfo = computePcrShift(snapshots, {
    now,
    currentPcr: pcr,
    minLookbackMs: cfg.pcrMinLookbackMs,
    maxLookbackMs: cfg.pcrMaxLookbackMs,
  });

  // Require a meaningful prior intraday move so flat chop never triggers
  if (priorRange < entryRef * cfg.minPriorRangePct) {
    return empty(
      "WAITING",
      `Prior range ${round(priorRange, 0)} pts too narrow`,
      "Waiting for a meaningful extension before checking V-shape reversal.",
      {
        pcrCurrent: pcrInfo.currentPcr,
        pcrPrev: pcrInfo.prevPcr,
        pcrDelta: pcrInfo.delta,
        pcrElapsedSec: pcrInfo.elapsedSec,
        triggerCandleTs: curr.date,
      },
    );
  }

  const maxE = Math.max(e9, e15);
  const minE = Math.min(e9, e15);
  const recentLow = Math.min(...swingWindow.map((b) => b.low), curr.low);
  const recentHigh = Math.max(...swingWindow.map((b) => b.high), curr.high);
  const tol = entryRef * cfg.doubleExtremeTolPct;

  // Bullish V-reversal: held/swept base low, strong green bar reclaims both EMAs & prior swing high
  const bullCandidate =
    recentLow <= baseLow + tol &&
    curr.close > curr.open &&
    bodyRatio >= cfg.minReclaimBodyRatio &&
    curr.close > maxE &&
    curr.close > swingHigh;

  // Bearish inverted-V: held/swept base high, strong red bar breaks both EMAs & prior swing low
  const bearCandidate =
    recentHigh >= baseHigh - tol &&
    curr.close < curr.open &&
    bodyRatio >= cfg.minReclaimBodyRatio &&
    curr.close < minE &&
    curr.close < swingLow;

  if (!bullCandidate && !bearCandidate) {
    return empty(
      "WAITING",
      "No V-reversal structure reclaim on latest 5m close",
      "Waiting for a strong 5m reclaim across EMA 9/15 and prior swing high/low.",
      {
        baseLevel: round(baseLow),
        pcrCurrent: pcrInfo.currentPcr,
        pcrPrev: pcrInfo.prevPcr,
        pcrDelta: pcrInfo.delta,
        pcrElapsedSec: pcrInfo.elapsedSec,
        triggerCandleTs: curr.date,
      },
    );
  }

  // Prefer the direction matching the candle if both somehow fire
  const direction = bullCandidate ? 1 : -1;
  const side = direction === 1 ? "CE" : "PE";
  const type = direction === 1 ? "BULLISH_V_REVERSAL" : "BEARISH_V_REVERSAL";
  const baseLevel = round(direction === 1 ? recentLow : recentHigh);
  const reclaimedLevel = round(direction === 1 ? swingHigh : swingLow);

  // Confirm with OI/PCR shift to filter dead-cat bounces
  const pcrConfirmed = pcrInfo.ok && (
    direction === 1 ? pcrInfo.delta >= cfg.minPcrDelta : pcrInfo.delta <= -cfg.minPcrDelta
  );

  if (!pcrConfirmed) {
    const deltaLabel = pcrInfo.delta != null ? `${pcrInfo.delta >= 0 ? "+" : ""}${pcrInfo.delta}` : "unavailable";
    return empty(
      "WAITING_PCR",
      `PCR shift ${deltaLabel} does not confirm ${side} V-reversal`,
      `5m ${side} V-reclaim detected above/below ${reclaimedLevel}, waiting for PCR shift ${direction === 1 ? "≥ +" : "≤ -"}${cfg.minPcrDelta}.`,
      {
        direction,
        side,
        type,
        baseLevel,
        reclaimedLevel,
        pcrCurrent: pcrInfo.currentPcr,
        pcrPrev: pcrInfo.prevPcr,
        pcrDelta: pcrInfo.delta,
        pcrElapsedSec: pcrInfo.elapsedSec,
        triggerCandleTs: curr.date,
      },
    );
  }

  // Stop below V-bottom/reclaim candle low (or above V-top/reclaim candle high)
  const rawStop = direction === 1
    ? Math.min(curr.low, swingWindow[swingWindow.length - 1].low)
    : Math.max(curr.high, swingWindow[swingWindow.length - 1].high);
  // Use signed risk so an already-breached stop on the wrong side of live spot is rejected
  const rawRisk = direction * (entryRef - rawStop);
  const { minRisk, maxRisk } = resolveRiskBounds(entryRef, { isIndex, isCommodity });

  if (!(rawRisk >= minRisk && rawRisk <= maxRisk)) {
    return empty(
      "RISK_BOUNDS",
      `V-reversal SL (${round(rawRisk)} pts) outside allowed range (${round(minRisk)}–${round(maxRisk)} pts)`,
      `${type} confirmed by PCR (${pcrInfo.prevPcr} → ${pcrInfo.currentPcr}), but stop distance (${round(rawRisk)} pts) is outside risk bounds.`,
      {
        direction,
        side,
        type,
        baseLevel,
        reclaimedLevel,
        pcrCurrent: pcrInfo.currentPcr,
        pcrPrev: pcrInfo.prevPcr,
        pcrDelta: pcrInfo.delta,
        pcrElapsedSec: pcrInfo.elapsedSec,
        riskPoints: round(rawRisk),
        triggerCandleTs: curr.date,
      },
    );
  }

  const stopSpot = round(rawStop);
  const target1Spot = round(entryRef + direction * rawRisk * cfg.target1R);
  const target2Spot = round(entryRef + direction * rawRisk * cfg.target2R);

  return {
    triggered: true,
    direction,
    side,
    type,
    strength: cfg.strength,
    stage: "TRIGGERED",
    blocker: null,
    reason: direction === 1
      ? `Bullish V-reversal: reclaimed ${reclaimedLevel} & 5m EMAs off base ${baseLevel}, PCR ${pcrInfo.prevPcr}→${pcrInfo.currentPcr} (+${pcrInfo.delta} in ${pcrInfo.elapsedSec}s).`
      : `Bearish inverted-V: broke ${reclaimedLevel} & 5m EMAs off top ${baseLevel}, PCR ${pcrInfo.prevPcr}→${pcrInfo.currentPcr} (${pcrInfo.delta} in ${pcrInfo.elapsedSec}s).`,
    baseLevel,
    reclaimedLevel,
    pcrCurrent: pcrInfo.currentPcr,
    pcrPrev: pcrInfo.prevPcr,
    pcrDelta: pcrInfo.delta,
    pcrElapsedSec: pcrInfo.elapsedSec,
    stopSpot,
    target1Spot,
    target2Spot,
    riskPoints: round(rawRisk),
    target1R: cfg.target1R,
    target2R: cfg.target2R,
    triggerCandleTs: curr.date,
  };
}
