import test from "node:test";
import assert from "node:assert/strict";
import {
  MIN_REVERSAL_RISK_REWARD,
  evaluateReversal5m,
  resolveReversalRiskBounds,
} from "../../src/components/OptionChainNew/utils/reversalEngine.js";
import { generateSignal } from "../../src/components/OptionChainNew/utils/signalEngine.js";

const NOW = Date.parse("2026-10-09T05:30:00Z"); // 11:00 IST
const EXPIRY = "13-Oct-2026";

function makeRow(strikePrice, { ceOi = 50000, peOi = 50000, ceVol = 5000, peVol = 5000, ceLtp = 120, peLtp = 115, iv = 14 } = {}) {
  const ceHalfSpread = Math.min(0.5, ceLtp * 0.005);
  const peHalfSpread = Math.min(0.5, peLtp * 0.005);
  return {
    strikePrice,
    CE: {
      expiryDate: EXPIRY,
      openInterest: ceOi,
      changeinOpenInterest: 0,
      totalTradedVolume: ceVol,
      lastPrice: ceLtp,
      change: 0,
      bidprice: ceLtp - ceHalfSpread,
      askPrice: ceLtp + ceHalfSpread,
      impliedVolatility: iv,
    },
    PE: {
      expiryDate: EXPIRY,
      openInterest: peOi,
      changeinOpenInterest: 0,
      totalTradedVolume: peVol,
      lastPrice: peLtp,
      change: 0,
      bidprice: peLtp - peHalfSpread,
      askPrice: peLtp + peHalfSpread,
      impliedVolatility: iv,
    },
  };
}

function makeCandles(bars, intervalMinutes = 5, endNow = NOW) {
  return bars.map((b, idx) => ({
    date: new Date(endNow - (bars.length - idx) * intervalMinutes * 60_000).toISOString(),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume ?? 1000,
  }));
}

function bottomSweepBars(base = 24500, step = 10) {
  // 8-bar downswing into support at base, sweep below support on prev/curr, strong bullish reclaim + BOS
  return [
    { open: base + step * 7, high: base + step * 8, low: base + step * 6.5, close: base + step * 7 },
    { open: base + step * 7, high: base + step * 7.2, low: base + step * 5.8, close: base + step * 6 },
    { open: base + step * 6, high: base + step * 6.2, low: base + step * 4.8, close: base + step * 5 },
    { open: base + step * 5, high: base + step * 5.2, low: base + step * 3.8, close: base + step * 4 },
    { open: base + step * 4, high: base + step * 4.2, low: base + step * 2.8, close: base + step * 3 },
    { open: base + step * 3, high: base + step * 3.2, low: base + step * 1.8, close: base + step * 2 },
    { open: base + step * 2, high: base + step * 2.1, low: base + step * 0.5, close: base + step * 0.8 },
    // Sweep bar dips below support (base)
    { open: base + step * 0.8, high: base + step * 1.2, low: base - step * 2, close: base - step * 0.5 },
    // Trigger bar reclaims above support (base) and breaks above prev high (BOS)
    { open: base - step * 0.3, high: base + step * 2.0, low: base - step * 0.6, close: base + step * 1.7 },
  ];
}

function topSweepBars(base = 82500, step = 40) {
  return [
    { open: base - step * 7, high: base - step * 6.5, low: base - step * 8, close: base - step * 7 },
    { open: base - step * 7, high: base - step * 5.8, low: base - step * 7.2, close: base - step * 6 },
    { open: base - step * 6, high: base - step * 4.8, low: base - step * 6.2, close: base - step * 5 },
    { open: base - step * 5, high: base - step * 3.8, low: base - step * 5.2, close: base - step * 4 },
    { open: base - step * 4, high: base - step * 2.8, low: base - step * 4.2, close: base - step * 3 },
    { open: base - step * 3, high: base - step * 1.8, low: base - step * 3.2, close: base - step * 2 },
    { open: base - step * 2, high: base - step * 0.5, low: base - step * 2.1, close: base - step * 0.8 },
    // Sweep bar pokes above resistance (base)
    { open: base - step * 0.8, high: base + step * 2, low: base - step * 1.2, close: base + step * 0.5 },
    // Trigger bar rejects below resistance (base) and breaks below prev low (BOS)
    { open: base + step * 0.3, high: base + step * 0.6, low: base - step * 2.0, close: base - step * 1.7 },
  ];
}

test("NIFTY 5m bottom sweep & reclaim triggers REVERSAL BUY CALL with tight sweep SL and R:R >= 2.0", () => {
  const rows = [
    makeRow(24450, { peOi: 120000 }),
    makeRow(24500, { peOi: 220000, ceOi: 40000 }), // key PE OI support swept
    makeRow(24700, { ceOi: 250000, peOi: 20000 }), // distant CE OI target wall
    makeRow(24800, { ceOi: 200000, peOi: 10000 }),
  ];
  const sig = generateSignal(rows, 24500, 1.1, 24527.2, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    mode: "reversal",
    isIndex: true,
    candles5m: makeCandles(bottomSweepBars(24500, 16)),
  });

  assert.equal(sig.rawSignal, "BUY CALL");
  assert.match(sig.signal, /REVERSAL BUY CALL/i);
  assert.equal(sig.emaStrategy, null);
  assert.equal(sig.reversalStrategy.stage, "TRIGGERED");
  assert.equal(sig.reversalStrategy.bosConfirmed, true);
  assert.equal(sig.reversalStrategy.entryType, "SWEEP_RECLAIM_BOS");
  assert.equal(sig.tradePlan.invalidationSpot, 24468);
  assert.ok(sig.tradePlan.riskRewardRatio >= MIN_REVERSAL_RISK_REWARD);
});

test("SENSEX 5m top sweep & rejection triggers REVERSAL BUY PUT with tight sweep SL and R:R >= 2.0", () => {
  const rows = [
    makeRow(81700, { peOi: 200000, ceOi: 10000 }),
    makeRow(81800, { peOi: 250000, ceOi: 20000 }),
    makeRow(82500, { ceOi: 240000, peOi: 30000 }), // key CE OI resistance swept
    makeRow(82600, { ceOi: 180000, peOi: 10000 }),
  ];
  const sig = generateSignal(rows, 82500, 0.9, 82398, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    mode: "reversal",
    isIndex: true,
    candles5m: makeCandles(topSweepBars(82500, 60)),
  });

  assert.equal(sig.rawSignal, "BUY PUT");
  assert.match(sig.signal, /REVERSAL BUY PUT/i);
  assert.equal(sig.reversalStrategy.bosConfirmed, true);
  assert.equal(sig.tradePlan.invalidationSpot, 82620);
  assert.ok(sig.tradePlan.riskRewardRatio >= MIN_REVERSAL_RISK_REWARD);
});

test("F&O stock 5m bottom sweep uses stock risk bounds and lower volume floor", () => {
  const bounds = resolveReversalRiskBounds(2000, { isIndex: false });
  assert.ok(bounds.maxRiskPoints > resolveReversalRiskBounds(2000, { isIndex: true }).maxRiskPoints);

  const rows = [
    makeRow(1980, { peOi: 80000, ceVol: 350, peVol: 350, ceLtp: 40, peLtp: 35 }),
    makeRow(2000, { peOi: 180000, ceOi: 20000, ceVol: 350, peVol: 350, ceLtp: 30, peLtp: 30 }),
    makeRow(2040, { ceOi: 220000, peOi: 15000, ceVol: 350, peVol: 350, ceLtp: 18, peLtp: 48 }),
  ];
  // Spot 2003.4, sweepLow 1996 -> risk 7.4 (0.37%, valid for stock, too wide for index 0.35%)
  const sig = generateSignal(rows, 2000, 1.2, 2003.4, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    mode: "reversal",
    isIndex: false,
    candles5m: makeCandles(bottomSweepBars(2000, 2)),
  });

  assert.equal(sig.rawSignal, "BUY CALL");
  assert.equal(sig.tradePlan.invalidationSpot, 1996);
  assert.ok(sig.tradePlan.riskRewardRatio >= MIN_REVERSAL_RISK_REWARD);
});

test("Reversal rejects doji close, flat chop, weak move, opposing OI wall blocking R:R, and stale data", () => {
  // 1. Weak doji reclaim candle -> WAITING_CONFIRMATION
  const dojiBars = bottomSweepBars(24500, 16);
  dojiBars[dojiBars.length - 1] = { open: 24504, high: 24520, low: 24495, close: 24505 };
  const dojiRes = evaluateReversal5m(makeCandles(dojiBars), { supportLevels: [24500] }, { now: NOW });
  assert.equal(dojiRes.triggered, false);
  assert.equal(dojiRes.stage, "WAITING_CONFIRMATION");

  // 2. Weak prior move (< 0.40%) -> WAITING_CONTEXT
  const weakRes = evaluateReversal5m(makeCandles(bottomSweepBars(24500, 6)), { supportLevels: [24500] }, { now: NOW });
  assert.equal(weakRes.triggered, false);
  assert.equal(weakRes.stage, "WAITING_CONTEXT");

  // 3. Flat sideways chop -> WAITING_CONTEXT
  const flatBars = Array.from({ length: 10 }, () => ({ open: 24500, high: 24505, low: 24495, close: 24501 }));
  const flatRes = evaluateReversal5m(makeCandles(flatBars), { supportLevels: [24495] }, { now: NOW });
  assert.equal(flatRes.triggered, false);
  assert.equal(flatRes.stage, "WAITING_CONTEXT");

  // 4. Nearby CE OI wall at 24550 blocks 1:2.0 R:R
  const blockedRows = [
    makeRow(24500, { peOi: 220000, ceOi: 40000 }),
    makeRow(24550, { ceOi: 250000, peOi: 20000 }),
  ];
  const blockedSig = generateSignal(blockedRows, 24500, 1.1, 24527.2, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    mode: "reversal",
    candles5m: makeCandles(bottomSweepBars(24500, 16)),
  });
  assert.equal(blockedSig.rawSignal, "NO TRADE");
  assert.match(blockedSig.reason, /Opposing OI wall at 24550/i);

  // 5. Missing quote timestamp fails closed
  const noTsRows = [
    makeRow(24500, { peOi: 220000, ceOi: 40000 }),
    makeRow(24650, { ceOi: 250000, peOi: 20000 }),
  ];
  const noTsSig = generateSignal(noTsRows, 24500, 1.1, 24527.2, {
    now: NOW,
    marketOpen: true,
    mode: "reversal",
    candles5m: makeCandles(bottomSweepBars(24500, 16)),
  });
  assert.equal(noTsSig.rawSignal, "NO TRADE");
  assert.match(noTsSig.reason, /stale/i);

  // 6. Stale 5m trigger candle (> 10m old)
  const staleCandleSig = generateSignal(noTsRows, 24500, 1.1, 24527.2, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    mode: "reversal",
    candles5m: makeCandles(bottomSweepBars(24500, 16), 5, NOW - 20 * 60_000),
  });
  assert.equal(staleCandleSig.rawSignal, "NO TRADE");
  assert.match(staleCandleSig.reason, /5m reversal candle is stale/i);
});
