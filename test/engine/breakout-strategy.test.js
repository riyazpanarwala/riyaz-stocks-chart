import test from "node:test";
import assert from "node:assert/strict";
import { evaluateBreakoutSetup, evaluateBreakoutAtIndex } from "../../src/engine/strategy/breakoutStrategy.js";
import { analyzeStock } from "../../src/engine/quick/analyzeStock.js";

function makeCandle(dayIndex, open, high, low, close, volume = 100000) {
  const base = Date.UTC(2026, 0, 1);
  return {
    timestamp: new Date(base + dayIndex * 86_400_000).toISOString(),
    open,
    high,
    low,
    close,
    volume,
  };
}

/**
 * Generates an uptrending series followed by a tight consolidation base.
 */
function buildUptrendWithTightBase({ totalBars = 90, baseBars = 15 } = {}) {
  const candles = [];
  const trendBars = totalBars - baseBars;

  // Steady uptrend from 100 -> ~160 with normal volatility (~3% daily range)
  for (let i = 0; i < trendBars; i++) {
    const mid = 100 + i * 0.8;
    const swing = i % 2 === 0 ? 1.5 : -1.2;
    const close = mid + swing;
    const open = mid - swing * 0.5;
    const high = Math.max(open, close) + 1.8;
    const low = Math.min(open, close) - 1.8;
    candles.push(makeCandle(i, open, high, low, close, 100000));
  }

  // Tight consolidation near highs (VCP + BB squeeze)
  const anchor = candles[candles.length - 1].close;
  for (let j = 0; j < baseBars; j++) {
    const idx = trendBars + j;
    const offset = (j % 3 === 0 ? 0.3 : -0.2);
    const close = anchor + offset;
    const open = anchor;
    const high = anchor + 0.6;
    const low = anchor - 0.6;
    candles.push(makeCandle(idx, open, high, low, close, 60000));
  }

  return { candles, anchor };
}

test("evaluateBreakoutSetup returns INSUFFICIENT_DATA when candles < minimum", () => {
  const short = Array.from({ length: 20 }, (_, i) => makeCandle(i, 100, 102, 99, 101, 10000));
  const res = evaluateBreakoutSetup(short);
  assert.equal(res.status, "INSUFFICIENT_DATA");
  assert.equal(res.setupStage, "NONE");
  assert.equal(res.isBreakout, false);
});

test("evaluateBreakoutSetup detects SQUEEZE_WATCH in tight consolidation near resistance", () => {
  const { candles } = buildUptrendWithTightBase({ totalBars: 90, baseBars: 18 });
  const res = evaluateBreakoutSetup(candles);

  assert.equal(res.status, "READY");
  assert.equal(res.checks.trendAligned, true);
  assert.equal(res.checks.volatilityCompressed, true);
  assert.equal(res.checks.nearBreakout, true);
  assert.equal(res.checks.priceBreakout, false);
  assert.equal(res.setupStage, "SQUEEZE_WATCH");
  assert.equal(res.isSqueezeWatch, true);
  assert.ok(res.score >= 60);
  assert.ok(res.risk?.stopLoss != null && res.risk?.target1 != null);
});

test("evaluateBreakoutSetup detects BREAKOUT_CONFIRMED on high-volume close above resistance", () => {
  const { candles, anchor } = buildUptrendWithTightBase({ totalBars: 90, baseBars: 18 });
  const nextIdx = candles.length;
  // Strong breakout candle closing near high with 2.5x volume
  candles.push(makeCandle(nextIdx, anchor, anchor + 5.2, anchor - 0.2, anchor + 5.0, 250000));

  const res = evaluateBreakoutSetup(candles);
  assert.equal(res.status, "READY");
  assert.equal(res.checks.priceBreakout, true);
  assert.equal(res.checks.volumeConfirmed, true);
  assert.equal(res.checks.strongClose, true);
  assert.equal(res.setupStage, "BREAKOUT_CONFIRMED");
  assert.equal(res.isBreakout, true);
  assert.ok(res.score >= 85);
  assert.equal(res.risk?.entry, Number((anchor + 5.0).toFixed(2)));
});

test("evaluateBreakoutSetup flags low-volume breakout as BREAKOUT_UNCONFIRMED", () => {
  const { candles, anchor } = buildUptrendWithTightBase({ totalBars: 90, baseBars: 18 });
  const nextIdx = candles.length;
  // Weak volume (0.5x avg) breakout
  candles.push(makeCandle(nextIdx, anchor, anchor + 4.0, anchor - 0.1, anchor + 3.8, 30000));

  const res = evaluateBreakoutSetup(candles);
  assert.equal(res.checks.priceBreakout, true);
  assert.equal(res.checks.volumeConfirmed, false);
  assert.equal(res.setupStage, "BREAKOUT_UNCONFIRMED");
  assert.equal(res.isBreakout, false);
});

test("evaluateBreakoutAtIndex has zero lookahead bias", () => {
  const { candles, anchor } = buildUptrendWithTightBase({ totalBars: 90, baseBars: 18 });
  const targetIdx = candles.length - 1;
  const before = evaluateBreakoutAtIndex(candles, targetIdx);

  const extended = [
    ...candles,
    makeCandle(candles.length, anchor, anchor + 10, anchor, anchor + 9.5, 500000),
    makeCandle(candles.length + 1, anchor + 9.5, anchor + 15, anchor + 9, anchor + 14, 600000),
  ];
  const after = evaluateBreakoutAtIndex(extended, targetIdx);

  assert.deepEqual(after, before);
});

test("analyzeStock attaches breakoutSetup to the analysis result", async () => {
  const { candles, anchor } = buildUptrendWithTightBase({ totalBars: 90, baseBars: 18 });
  candles.push(makeCandle(candles.length, anchor, anchor + 5, anchor, anchor + 4.8, 250000));

  const result = await analyzeStock("RELIANCE", {
    includeLiveCandle: false,
    downloader: async () => ({
      candles,
      metadata: { source: "mock" },
    }),
  });

  assert.ok(result.breakoutSetup);
  assert.equal(result.breakoutSetup.setupStage, "BREAKOUT_CONFIRMED");
  assert.equal(result.breakoutSetup.isBreakout, true);
});
