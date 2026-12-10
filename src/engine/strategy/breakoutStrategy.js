import { ema } from "../indicators/ema.js";
import { atr } from "../indicators/atr.js";
import { volumeRatio, sma } from "../indicators/volume.js";
import { validateCandles } from "../data/candleValidator.js";
import { calculateAtrRisk } from "../risk/atrRisk.js";

export const DEFAULT_BREAKOUT_CONFIG = Object.freeze({
  lookbackBase: 20,
  squeezeLookback: 120,
  bbPeriod: 20,
  bbStdDev: 2,
  contractionShortWindow: 10,
  contractionLongWindow: 30,
  minVolumeRatio: 1.5,
  nearBreakoutPct: 3.0,
  min52WeekHighRatio: 0.85,
  maxSqueezePercentile: 0.35,
  maxVcpContractionRatio: 0.65,
  minCandleCloseStrength: 0.6,
  atrPeriod: 14,
  atrMultiplier: 1.5,
  target1R: 2,
  target2R: 3,
});

export function mergeBreakoutConfig(overrides = {}) {
  return { ...DEFAULT_BREAKOUT_CONFIG, ...overrides };
}

const round = (value, decimals = 4) =>
  value == null || !Number.isFinite(value) ? null : Number(value.toFixed(decimals));

/**
 * Computes Bollinger Band Width ((upper - lower) / middle) for each bar.
 */
function bollingerBandWidth(closes, period = 20, stdDevMult = 2) {
  const middle = sma(closes, period);
  const result = Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    const mid = middle[i];
    if (mid == null || mid === 0) continue;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = closes[j] - mid;
      variance += diff * diff;
    }
    const stdDev = Math.sqrt(variance / period);
    const upper = mid + stdDevMult * stdDev;
    const lower = mid - stdDevMult * stdDev;
    result[i] = (upper - lower) / mid;
  }
  return result;
}

/**
 * Computes the percentile rank (0..1) of the latest value within its lookback window.
 */
function percentileRank(series, index, lookback) {
  const current = series[index];
  if (current == null) return null;
  const start = Math.max(0, index - lookback + 1);
  let total = 0;
  let lessOrEqual = 0;
  for (let k = start; k <= index; k++) {
    if (series[k] == null) continue;
    total++;
    if (series[k] <= current) lessOrEqual++;
  }
  return total === 0 ? null : lessOrEqual / total;
}

/**
 * Computes high-low range percentage over a window ending at `endIndex` (inclusive).
 */
function windowRangePct(candles, endIndex, length) {
  const start = Math.max(0, endIndex - length + 1);
  let highest = -Infinity;
  let lowest = Infinity;
  for (let k = start; k <= endIndex; k++) {
    if (candles[k].high > highest) highest = candles[k].high;
    if (candles[k].low < lowest) lowest = candles[k].low;
  }
  if (!Number.isFinite(highest) || !Number.isFinite(lowest) || lowest <= 0) return null;
  return (highest - lowest) / lowest;
}

/**
 * Evaluates breakout setup quality at a specific candle index (without lookahead).
 * @param {Array<Object>} candles Chronological OHLCV candles
 * @param {number} index Target candle index
 * @param {Object} [options={}] Optional config overrides
 * @returns {Object} Breakout setup evaluation
 */
export function evaluateBreakoutAtIndex(candles, index, options = {}) {
  validateCandles(candles);
  if (!Number.isInteger(index) || index < 0 || index >= candles.length) {
    throw new RangeError("index is outside candle range");
  }

  const config = mergeBreakoutConfig(options.config);
  const minimum = Math.max(config.bbPeriod, config.lookbackBase + 1, config.atrPeriod + 1, 50);
  const slice = candles.slice(0, index + 1);
  const current = slice[index];

  if (slice.length < minimum) {
    return {
      status: "INSUFFICIENT_DATA",
      setupStage: "NONE",
      score: 0,
      isBreakout: false,
      isSqueezeWatch: false,
      price: current.close,
      timestamp: current.timestamp,
      resistanceLevel: null,
      supportLevel: null,
      distanceToResistancePct: null,
      metrics: {},
      checks: {},
      reasons: [`Requires at least ${minimum} candles for breakout evaluation`],
      risk: null,
    };
  }

  const closes = slice.map((c) => c.close);
  const volumes = slice.map((c) => c.volume);

  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const ema200 = slice.length >= 200 ? ema(closes, 200) : Array(slice.length).fill(null);
  const atrSeries = atr(slice, config.atrPeriod);
  const volRatioSeries = volumeRatio(volumes, config.bbPeriod);
  const bbWidthSeries = bollingerBandWidth(closes, config.bbPeriod, config.bbStdDev);

  const i = slice.length - 1;
  const ema20Val = ema20[i];
  const ema50Val = ema50[i];
  const ema200Val = ema200[i];
  const atrVal = atrSeries[i];
  const volRatioVal = volRatioSeries[i];
  const bbWidthVal = bbWidthSeries[i];
  const bbWidthPct = percentileRank(bbWidthSeries, i, config.squeezeLookback);

  // Prior base resistance & support (strictly excluding current candle to avoid lookahead)
  let priorBaseHigh = -Infinity;
  let priorBaseLow = Infinity;
  for (let k = i - config.lookbackBase; k < i; k++) {
    if (slice[k].high > priorBaseHigh) priorBaseHigh = slice[k].high;
    if (slice[k].low < priorBaseLow) priorBaseLow = slice[k].low;
  }

  // 52-week high (up to 252 bars)
  const lookback52w = Math.min(252, i + 1);
  let high52w = slice[i].high;
  for (let k = i - lookback52w + 1; k <= i; k++) {
    if (slice[k].high > high52w) high52w = slice[k].high;
  }
  const ratio52w = high52w > 0 ? current.close / high52w : 0;

  // VCP-style volatility contraction (prior 10 bars vs prior 30 bars, excluding breakout bar)
  const shortRange = windowRangePct(slice, i - 1, config.contractionShortWindow);
  const longRange = windowRangePct(slice, i - 1, config.contractionLongWindow);
  const vcpContractionRatio =
    shortRange != null && longRange != null && longRange > 0 ? shortRange / longRange : null;

  const candleRange = current.high - current.low;
  const closeStrength =
    candleRange > 0 ? (current.close - current.low) / candleRange : 1;

  const distanceToResistancePct =
    priorBaseHigh > 0 ? ((priorBaseHigh - current.close) / priorBaseHigh) * 100 : null;

  // Core boolean checks
  const aboveEma20 = ema20Val != null && current.close > ema20Val;
  const aboveEma50 = ema50Val != null && current.close > ema50Val;
  const aboveEma200 = ema200Val == null || (current.close > ema200Val && ema50Val > ema200Val);
  const trendAligned = aboveEma20 && aboveEma50 && aboveEma200;

  const near52wHigh = ratio52w >= config.min52WeekHighRatio;
  const isSqueezed = bbWidthPct != null && bbWidthPct <= config.maxSqueezePercentile;
  const isContracting =
    vcpContractionRatio != null && vcpContractionRatio <= config.maxVcpContractionRatio;
  const volatilityCompressed = isSqueezed || isContracting;

  const priceBreakout = current.close > priorBaseHigh;
  const volumeConfirmed = volRatioVal != null && volRatioVal >= config.minVolumeRatio;
  const strongClose = closeStrength >= config.minCandleCloseStrength;
  const nearBreakout =
    !priceBreakout &&
    distanceToResistancePct != null &&
    distanceToResistancePct >= 0 &&
    distanceToResistancePct <= config.nearBreakoutPct;

  // Stage classification
  let setupStage = "NONE";
  if (priceBreakout && trendAligned && volumeConfirmed && strongClose && near52wHigh) {
    setupStage = "BREAKOUT_CONFIRMED";
  } else if (priceBreakout) {
    setupStage = "BREAKOUT_UNCONFIRMED";
  } else if (trendAligned && volatilityCompressed && nearBreakout && near52wHigh) {
    setupStage = "SQUEEZE_WATCH";
  } else if (trendAligned && volatilityCompressed && near52wHigh) {
    setupStage = "BASE_BUILDING";
  }

  // Score (0..100)
  let score = 0;
  const reasons = [];

  if (aboveEma20) score += 5;
  if (aboveEma50) score += 10;
  if (ema200Val != null && ema50Val > ema200Val) score += 10;
  if (trendAligned) reasons.push("Uptrend aligned (Price > EMA20/50/200)");

  if (ratio52w >= 0.95) {
    score += 15;
    reasons.push("Within 5% of 52-week high");
  } else if (ratio52w >= 0.9) {
    score += 10;
    reasons.push("Within 10% of 52-week high");
  } else if (near52wHigh) {
    score += 5;
    reasons.push("Within 15% of 52-week high");
  }

  if (isSqueezed) {
    score += 15;
    reasons.push(`Bollinger Band squeeze (${Math.round(bbWidthPct * 100)}th pct)`);
  }
  if (isContracting) {
    score += 10;
    reasons.push(`VCP range contraction (${vcpContractionRatio.toFixed(2)}x)`);
  }

  if (priceBreakout) {
    score += 20;
    reasons.push(`Closed above ${config.lookbackBase}D resistance (${priorBaseHigh.toFixed(2)})`);
  } else if (nearBreakout) {
    score += 12;
    reasons.push(`Within ${distanceToResistancePct.toFixed(1)}% of ${config.lookbackBase}D resistance`);
  }

  if (volumeConfirmed) {
    score += 10;
    reasons.push(`Volume surge (${volRatioVal.toFixed(2)}x avg)`);
  }
  if (strongClose && priceBreakout) {
    score += 5;
    reasons.push("Strong candle close near high");
  }

  const risk =
    setupStage === "BREAKOUT_CONFIRMED" || setupStage === "SQUEEZE_WATCH"
      ? calculateAtrRisk(current.close, atrVal, {
          atrMultiplier: config.atrMultiplier,
          target1R: config.target1R,
          target2R: config.target2R,
        })
      : null;

  return {
    status: "READY",
    setupStage,
    score: Math.min(100, score),
    isBreakout: setupStage === "BREAKOUT_CONFIRMED",
    isSqueezeWatch: setupStage === "SQUEEZE_WATCH",
    price: current.close,
    timestamp: current.timestamp,
    resistanceLevel: round(priorBaseHigh, 2),
    supportLevel: round(priorBaseLow, 2),
    distanceToResistancePct: round(distanceToResistancePct, 2),
    metrics: {
      bbWidth: round(bbWidthVal, 4),
      bbWidthPercentile: round(bbWidthPct, 2),
      vcpContractionRatio: round(vcpContractionRatio, 2),
      volumeRatio: round(volRatioVal, 2),
      ratio52w: round(ratio52w, 3),
      high52w: round(high52w, 2),
      closeStrength: round(closeStrength, 2),
      atr: round(atrVal, 2),
    },
    checks: {
      trendAligned,
      near52wHigh,
      isSqueezed,
      isContracting,
      volatilityCompressed,
      priceBreakout,
      volumeConfirmed,
      strongClose,
      nearBreakout,
    },
    reasons,
    risk: risk
      ? Object.fromEntries(
          Object.entries(risk).map(([k, v]) => [k, typeof v === "number" ? round(v, 2) : v])
        )
      : null,
  };
}

/**
 * Evaluates breakout setup for the latest candle in the series.
 */
export function evaluateBreakoutSetup(candles, options = {}) {
  return evaluateBreakoutAtIndex(candles, candles.length - 1, options);
}
