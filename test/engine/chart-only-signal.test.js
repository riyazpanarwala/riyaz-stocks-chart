import assert from "node:assert/strict";
import test from "node:test";
import {
  computeSessionVwap,
  evaluateChartOnly5m,
  resample5mTo15m,
} from "../../src/components/OptionChainNew/utils/chartSignalEngine.js";
import { generateSignal } from "../../src/components/OptionChainNew/utils/signalEngine.js";

function makeBar(startMs, open, high, low, close, volume = 1000) {
  return { date: new Date(startMs).toISOString(), open, high, low, close, volume };
}

function buildBullishTrendFixture() {
  // Base IST 2026-12-29 09:15 = 2026-12-29T03:45:00Z
  const dayStart = Date.parse("2026-12-29T03:45:00.000Z");

  // 35 completed 15m bars (strong steady uptrend so ADX >= 20 and EMA9 > EMA15)
  const candles15m = [];
  let p = 24000;
  for (let i = 0; i < 35; i++) {
    const start = dayStart - (35 - i) * 15 * 60_000;
    const open = p;
    const close = p + 18;
    const high = close + 8;
    const low = open - 4;
    candles15m.push(makeBar(start, open, high, low, close, 5000));
    p = close;
  }

  // 28 completed 5m bars ending at 11:35 IST (06:05 UTC), with a pullback on bar -2 and return on bar -1
  const candles5m = [];
  let q = 24500;
  const endBarStart = dayStart + 27 * 5 * 60_000; // 11:30 IST -> closes at 11:35 IST
  for (let i = 0; i < 26; i++) {
    const start = dayStart + i * 5 * 60_000;
    const open = q;
    const close = q + 6;
    candles5m.push(makeBar(start, open, close + 4, open - 3, close, 2000));
    q = close;
  }
  // Bar 26: pullback touching down into/below EMA zone
  const pbOpen = q;
  const pbClose = q - 18;
  candles5m.push(makeBar(dayStart + 26 * 5 * 60_000, pbOpen, pbOpen + 2, pbClose - 4, pbClose, 2000));
  // Bar 27: strong bullish return close back above both EMAs and above VWAP
  const trigOpen = pbClose;
  const trigClose = pbClose + 32;
  candles5m.push(makeBar(endBarStart, trigOpen, trigClose + 2, trigOpen - 2, trigClose, 3000));

  const now = endBarStart + 5 * 60_000 + 30_000; // 30s after bar close
  return { candles15m, candles5m, spot: trigClose, now };
}

test("evaluateChartOnly5m triggers bullish BUY CALL with ATR SL and 1:2R / 1:3R targets", () => {
  const { candles15m, candles5m, spot, now } = buildBullishTrendFixture();
  const res = evaluateChartOnly5m({ candles15m, candles5m, spot, now, isIndex: true });

  assert.equal(res.triggered, true, `Expected trigger, got stage=${res.stage} blocker=${res.blocker}`);
  assert.equal(res.direction, 1);
  assert.equal(res.side, "CE");
  assert.equal(res.trend15m.trend, "BULLISH");
  assert.ok(res.trend15m.adx >= 20, `Expected ADX >= 20, got ${res.trend15m.adx}`);
  assert.ok(res.stopSpot < spot);
  assert.ok(res.target1Spot > spot);
  assert.ok(res.target2Spot > res.target1Spot);
  assert.equal(res.blocker, null);
});

test("generateSignal(mode: 'chart') emits BUY CALL even without liquid option bid/ask quote", () => {
  const { candles15m, candles5m, spot, now } = buildBullishTrendFixture();
  const rows = [
    {
      strikePrice: 24700,
      CE: { openInterest: 1000, changeinOpenInterest: 0, lastPrice: 120, bidprice: 0, askPrice: 0, totalTradedVolume: 0, expiryDate: "31-Dec-2026" },
      PE: { openInterest: 1000, changeinOpenInterest: 0, lastPrice: 110, bidprice: 0, askPrice: 0, totalTradedVolume: 0, expiryDate: "31-Dec-2026" },
    },
  ];
  const sig = generateSignal(rows, 24700, 1.0, spot, {
    mode: "chart",
    candles15m,
    candles5m,
    marketOpen: true,
    isIndex: true,
    now,
  });

  assert.equal(sig.rawSignal, "BUY CALL");
  assert.equal(sig.confirmed, true);
  assert.equal(sig.tradePlan.chartOnly, true);
  assert.equal(sig.tradePlan.quoteVerified, false);
  assert.equal(sig.tradePlan.riskRewardRatio, 2);
  assert.equal(sig.chartStrategy.triggered, true);
});

test("evaluateChartOnly5m blocks when ADX < 20 and reports explicit blocker", () => {
  const { candles15m, candles5m, spot, now } = buildBullishTrendFixture();
  const res = evaluateChartOnly5m({
    candles15m,
    candles5m,
    spot,
    now,
    isIndex: true,
    config: { minAdx: 101 }, // guarantee ADX filter blocks (max possible ADX is 100)
  });

  assert.equal(res.triggered, false);
  assert.equal(res.stage, "LOW_ADX");
  assert.match(res.blocker, /ADX/);
});

test("computeSessionVwap falls back to typical price mean when volume is zero", () => {
  const dayStart = Date.parse("2026-12-29T03:45:00.000Z");
  const bars = [
    { ts: dayStart, open: 100, high: 110, low: 90, close: 100, volume: 0 },
    { ts: dayStart + 300_000, open: 100, high: 120, low: 100, close: 110, volume: 0 },
  ];
  const vwap = computeSessionVwap(bars);
  assert.equal(vwap.usesVolume, false);
  assert.equal(vwap.value, 105);
});

test("resample5mTo15m aggregates 3 five-minute bars into one 15-minute bar", () => {
  const base = Date.parse("2026-12-29T03:45:00.000Z");
  const bars5 = [
    { ts: base, open: 100, high: 105, low: 98, close: 102, volume: 10 },
    { ts: base + 300_000, open: 102, high: 110, low: 101, close: 108, volume: 20 },
    { ts: base + 600_000, open: 108, high: 109, low: 104, close: 107, volume: 30 },
  ];
  const res = resample5mTo15m(bars5);
  assert.equal(res.length, 1);
  assert.equal(res[0].open, 100);
  assert.equal(res[0].high, 110);
  assert.equal(res[0].low, 98);
  assert.equal(res[0].close, 107);
  assert.equal(res[0].volume, 60);
});

test("generateSignal(mode: 'chart') returns NO TRADE when market is closed", () => {
  const { candles15m, candles5m, spot, now } = buildBullishTrendFixture();
  const rows = [
    {
      strikePrice: 24700,
      CE: { openInterest: 1000, changeinOpenInterest: 0, lastPrice: 120, expiryDate: "31-Dec-2026" },
      PE: { openInterest: 1000, changeinOpenInterest: 0, lastPrice: 110, expiryDate: "31-Dec-2026" },
    },
  ];
  const sig = generateSignal(rows, 24700, 1.0, spot, {
    mode: "chart",
    candles15m,
    candles5m,
    marketOpen: false,
    isIndex: true,
    now,
  });

  assert.equal(sig.rawSignal, "NO TRADE");
  assert.match(sig.reason, /Market closed/);
});
