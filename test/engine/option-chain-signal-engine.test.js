// test/engine/option-chain-signal-engine.test.js
import test from "node:test";
import assert from "node:assert/strict";

import {
  generateSignal,
  evaluateTrend15m,
  evaluateEntry1m,
} from "../../src/components/OptionChainNew/utils/signalEngine.js";
import { buildupType } from "../../src/components/OptionChainNew/utils/parsers.js";
import { calcInstitutional } from "../../src/components/OptionChainNew/utils/institutionalAnalysis.js";

const NOW = Date.parse("2026-10-09T05:00:00Z"); // 10:30 IST
const EXPIRY = "13-Oct-2026";

function buildMockRow(strikePrice, {
  ceLtp = 120, ceChg = 0, ceOi = 50000, ceOiChg = 0, ceVol = 10000,
  peLtp = 100, peChg = 0, peOi = 50000, peOiChg = 0, peVol = 10000,
} = {}) {
  return {
    strikePrice,
    CE: {
      lastPrice: ceLtp,
      change: ceChg,
      openInterest: ceOi,
      changeinOpenInterest: ceOiChg,
      totalTradedVolume: ceVol,
      bidprice: ceLtp - 0.5,
      askPrice: ceLtp + 0.5,
      expiryDate: EXPIRY,
    },
    PE: {
      lastPrice: peLtp,
      change: peChg,
      openInterest: peOi,
      changeinOpenInterest: peOiChg,
      totalTradedVolume: peVol,
      bidprice: peLtp - 0.5,
      askPrice: peLtp + 0.5,
      expiryDate: EXPIRY,
    },
  };
}

function makeCandles(closes, intervalMinutes, now = NOW, extra = {}) {
  const intervalMs = intervalMinutes * 60_000;
  return closes.map((close, idx) => {
    const startMs = now - (closes.length - idx) * intervalMs;
    const prev = idx > 0 ? closes[idx - 1] : close;
    const open = extra.opens?.[idx] ?? prev;
    const high = extra.highs?.[idx] ?? Math.max(open, close) + 1;
    const low = extra.lows?.[idx] ?? Math.min(open, close) - 1;
    return {
      date: new Date(startMs).toISOString(),
      open,
      high,
      low,
      close,
      volume: 1000,
    };
  });
}

// 15m bullish trend: steadily rising above both EMA 9 and EMA 15
function bullish15mCandles(now = NOW) {
  const closes = Array.from({ length: 24 }, (_, i) => 24400 + i * 8);
  return makeCandles(closes, 15, now);
}

// 15m bearish trend: steadily falling below both EMA 9 and EMA 15
function bearish15mCandles(now = NOW) {
  const closes = Array.from({ length: 24 }, (_, i) => 24650 - i * 8);
  return makeCandles(closes, 15, now);
}

// 1m cross-and-return CALL setup: starts above both EMAs -> dips below both -> returns above both with green candle
function bullish1mCrossReturn(now = NOW) {
  const closes = [
    24500, 24502, 24504, 24506, 24508, 24510, 24512, 24514, 24516, 24518,
    24520, 24522, 24524, 24526, 24528, 24530, // Warmup & Phase 1: above both EMAs
    24532, 24535, 24536, // Still above both
    24522, 24515, 24510, 24512, // Phase 2: pullback below both EMAs
    24538, // Phase 3: fresh return close above both EMAs (green candle)
  ];
  const opens = [...closes.slice(0, -1).map((c, i) => (i === 0 ? c - 1 : closes[i - 1])), 24514];
  const lows = closes.map((c, i) => (i === 21 ? 24500 : c - 2)); // Swing low = 24500
  return makeCandles(closes, 1, now, { opens, lows });
}

// 1m cross-and-return PUT setup: starts below both EMAs -> rallies above both -> returns below both with red candle
function bearish1mCrossReturn(now = NOW) {
  const closes = [
    24580, 24578, 24576, 24574, 24572, 24570, 24568, 24566, 24564, 24562,
    24560, 24558, 24556, 24554, 24552, 24550, // Warmup & Phase 1: below both EMAs
    24548, 24545, 24544, // Still below both
    24562, 24568, 24574, 24570, // Phase 2: pullback above both EMAs
    24542, // Phase 3: fresh return close below both EMAs (red candle)
  ];
  const opens = [...closes.slice(0, -1).map((c, i) => (i === 0 ? c + 1 : closes[i - 1])), 24568];
  const highs = closes.map((c, i) => (i === 21 ? 24582 : c + 2)); // Swing high = 24582
  return makeCandles(closes, 1, now, { opens, highs });
}

function defaultRows() {
  return [24400, 24500, 24550, 24600, 24700].map((sp) => buildMockRow(sp));
}

test("EMA 9/15 Strategy: 15m bullish + 1m cross-and-return triggers BUY CALL with swing low SL and real OI target R:R >= 1.5", () => {
  // Place opposing CE OI wall far enough above spot (24650) for >= 1:1.5 R:R
  const rows = [
    buildMockRow(24400, { ceOi: 10000, peOi: 90000 }),
    buildMockRow(24500, { ceOi: 10000, peOi: 120000 }),
    buildMockRow(24550, { ceOi: 10000, peOi: 50000 }),
    buildMockRow(24650, { ceOi: 200000, peOi: 10000 }),
    buildMockRow(24750, { ceOi: 180000, peOi: 10000 }),
    buildMockRow(24850, { ceOi: 150000, peOi: 10000 }),
  ];
  const spot = 24538;
  const sig = generateSignal(rows, 24550, 1.1, spot, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    candles15m: bullish15mCandles(),
    candles1m: bullish1mCrossReturn(),
  });

  assert.equal(sig.rawSignal, "BUY CALL");
  assert.equal(sig.strengthLabel, "Strong");
  assert.equal(sig.emaStrategy.trend15m.trend, "BULLISH");
  assert.equal(sig.emaStrategy.entry1m.stage, "TRIGGERED");
  assert.equal(sig.emaStrategy.entry1m.pullbackSwing, 24500);
  assert.equal(sig.tradePlan.invalidationSpot, 24500);
  // Real wall target (24650) minus 5% median pitch buffer (100 * 0.05 = 5)
  assert.equal(sig.tradePlan.targetSpot, 24645);
  assert.ok(sig.tradePlan.roundTripCost >= 2);
  assert.ok(sig.tradePlan.riskRewardRatio >= 1.5);
  assert.equal(sig.emaStrategy.checklist.every((c) => c.passed), true);
});

test("EMA 9/15 Strategy: 15m bearish + 1m cross-and-return triggers BUY PUT with swing high SL and real OI target R:R >= 1.5", () => {
  // Place opposing PE OI wall far enough below spot (24400) for >= 1:1.5 net-of-cost R:R
  const rows = [
    buildMockRow(24200, { ceOi: 10000, peOi: 150000 }),
    buildMockRow(24300, { ceOi: 10000, peOi: 180000 }),
    buildMockRow(24400, { ceOi: 10000, peOi: 200000 }),
    buildMockRow(24500, { ceOi: 50000, peOi: 10000 }),
    buildMockRow(24550, { ceOi: 80000, peOi: 10000 }),
    buildMockRow(24600, { ceOi: 120000, peOi: 10000 }),
  ];
  const spot = 24542;
  const sig = generateSignal(rows, 24550, 0.9, spot, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    candles15m: bearish15mCandles(),
    candles1m: bearish1mCrossReturn(),
  });

  assert.equal(sig.rawSignal, "BUY PUT");
  assert.equal(sig.strengthLabel, "Strong");
  assert.equal(sig.emaStrategy.trend15m.trend, "BEARISH");
  assert.equal(sig.emaStrategy.entry1m.stage, "TRIGGERED");
  assert.equal(sig.emaStrategy.entry1m.pullbackSwing, 24582);
  assert.equal(sig.tradePlan.invalidationSpot, 24582);
  // Real wall target (24400) plus 5% median pitch buffer (100 * 0.05 = 5)
  assert.equal(sig.tradePlan.targetSpot, 24405);
  assert.ok(sig.tradePlan.roundTripCost >= 2);
  assert.ok(sig.tradePlan.riskRewardRatio >= 1.5);
});

test("EMA 9/15 Strategy: Rejects BUY CALL when nearby opposing OI wall blocks 1:1.5 R:R", () => {
  // Nearest resistance strike 24550 has massive OI, leaving only ~12 pts room vs 38 pts risk
  const rows = defaultRows();
  const spot = 24538;
  const sig = generateSignal(rows, 24550, 1.1, spot, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    candles15m: bullish15mCandles(),
    candles1m: bullish1mCrossReturn(),
  });

  assert.equal(sig.rawSignal, "NO TRADE");
  assert.equal(sig.tradePlan, null);
  assert.match(sig.reason, /Opposing OI wall at 24550/);
});

test("EMA 9/15 Strategy: Never takes CALL in bearish 15m trend or PUT in bullish 15m trend", () => {
  const rows = defaultRows();
  // Bullish 1m trigger during bearish 15m trend
  const againstBear = generateSignal(rows, 24550, 1.5, 24538, {
    now: NOW,
    marketOpen: true,
    candles15m: bearish15mCandles(),
    candles1m: bullish1mCrossReturn(),
  });
  assert.equal(againstBear.rawSignal, "NO TRADE");
  assert.notEqual(againstBear.rawSignal, "BUY CALL");

  // Bearish 1m trigger during bullish 15m trend
  const againstBull = generateSignal(rows, 24550, 0.5, 24542, {
    now: NOW,
    marketOpen: true,
    candles15m: bullish15mCandles(),
    candles1m: bearish1mCrossReturn(),
  });
  assert.equal(againstBull.rawSignal, "NO TRADE");
  assert.notEqual(againstBull.rawSignal, "BUY PUT");
});

test("EMA 9/15 Strategy: Flat/tangled 15m EMAs and price between EMAs produce NO TRADE", () => {
  const flatCloses = Array.from({ length: 24 }, (_, i) => 24500 + (i % 2 === 0 ? 1 : -1));
  const flatTrend = evaluateTrend15m(makeCandles(flatCloses, 15, NOW), { now: NOW });
  assert.equal(flatTrend.trend, "SIDEWAYS");
  assert.equal(flatTrend.direction, 0);

  // Price closing between EMA 9 and EMA 15
  const rising = Array.from({ length: 22 }, (_, i) => 24400 + i * 10);
  // Final close falls between fast EMA9 (~24570) and slow EMA15 (~24540)
  const betweenCloses = [...rising, 24565];
  const betweenTrend = evaluateTrend15m(makeCandles(betweenCloses, 15, NOW), { now: NOW });
  assert.equal(betweenTrend.trend, "NEUTRAL");
  assert.equal(betweenTrend.direction, 0);
});

test("EMA 9/15 Strategy: Tangled EMAs and unaligned counter-trend spikes produce NO TRADE", () => {
  // EMAs slowly drifting upward together (barely separated < 0.05% and flat slope < 0.03%) -> SIDEWAYS
  const tangledCloses = Array.from({ length: 24 }, (_, i) => 24500 + i * 2);
  const tangledTrend = evaluateTrend15m(makeCandles(tangledCloses, 15, NOW), { now: NOW });
  assert.equal(tangledTrend.trend, "SIDEWAYS");
  assert.equal(tangledTrend.emaFlat, true);
  assert.equal(tangledTrend.direction, 0);

  // Downtrend followed by a sharp spike closing above both EMAs while EMA 9 is still < EMA 15
  const down = Array.from({ length: 22 }, (_, i) => 24700 - i * 12);
  const spikeCandles = makeCandles([...down, 24580, 24610], 15, NOW);
  const spikeTrend = evaluateTrend15m(spikeCandles, { now: NOW });
  assert.equal(spikeTrend.emaAligned, false);

  const rows = [
    buildMockRow(24400, { ceOi: 10000, peOi: 90000 }),
    buildMockRow(24500, { ceOi: 10000, peOi: 120000 }),
    buildMockRow(24550, { ceOi: 10000, peOi: 50000 }),
    buildMockRow(24650, { ceOi: 200000, peOi: 10000 }),
    buildMockRow(24750, { ceOi: 180000, peOi: 10000 }),
  ];
  const sig = generateSignal(rows, 24550, 1.1, 24538, {
    now: NOW,
    marketOpen: true,
    candles15m: spikeCandles,
    candles1m: bullish1mCrossReturn(),
  });
  assert.equal(sig.rawSignal, "NO TRADE");
});

test("EMA 9/15 Strategy: 1m pullback in progress or missing momentum does NOT trigger", () => {
  const rows = defaultRows();
  // Currently above both EMAs in a bearish trend -> IN_PULLBACK
  const pullbackCandles = bearish1mCrossReturn().slice(0, -1);
  const pullbackEntry = evaluateEntry1m(pullbackCandles, -1, { now: NOW });
  assert.equal(pullbackEntry.triggered, false);
  assert.equal(pullbackEntry.stage, "IN_PULLBACK");

  // Same return close, but green candle (no bearish momentum)
  const noMom = bearish1mCrossReturn();
  noMom[noMom.length - 1] = { ...noMom[noMom.length - 1], open: 24535, close: 24542 };
  const noMomEntry = evaluateEntry1m(noMom, -1, { now: NOW });
  assert.equal(noMomEntry.triggered, false);
  assert.equal(noMomEntry.stage, "WAITING_MOMENTUM");

  // Unclosed forming candle is ignored
  const futureCandle = {
    date: new Date(NOW - 30_000).toISOString(), // opened 30s ago, closes in 30s
    open: 24568,
    high: 24570,
    low: 24530,
    close: 24532,
    volume: 500,
  };
  const withForming = [...pullbackCandles, futureCandle];
  const formingEntry = evaluateEntry1m(withForming, -1, { now: NOW });
  assert.equal(formingEntry.triggered, false);
  assert.equal(formingEntry.stage, "IN_PULLBACK");

  const sig = generateSignal(rows, 24550, 0.9, 24542, {
    now: NOW,
    marketOpen: true,
    candles15m: bearish15mCandles(),
    candles1m: withForming,
  });
  assert.equal(sig.rawSignal, "NO TRADE");
});

test("EMA 9/15 Strategy: Rejects weak doji body, out-of-range SL, and stale quote/candles", () => {
  const rows = [
    buildMockRow(24400, { ceOi: 10000, peOi: 90000 }),
    buildMockRow(24500, { ceOi: 10000, peOi: 120000 }),
    buildMockRow(24550, { ceOi: 10000, peOi: 50000 }),
    buildMockRow(24650, { ceOi: 200000, peOi: 10000 }),
    buildMockRow(24750, { ceOi: 180000, peOi: 10000 }),
  ];

  // 1. Weak doji / rejection wick (body 1 pt vs range 25 pts < 0.5)
  const doji = bullish1mCrossReturn();
  doji[doji.length - 1] = {
    ...doji[doji.length - 1],
    open: 24537,
    close: 24538,
    high: 24560,
    low: 24535,
  };
  const dojiEntry = evaluateEntry1m(doji, 1, { now: NOW });
  assert.equal(dojiEntry.triggered, false);
  assert.equal(dojiEntry.stage, "WAITING_MOMENTUM");

  // 2. Stop-loss too tight (< 0.05% of spot ~12 pts)
  const tightRows = [
    buildMockRow(24400, { ceOi: 10000, peOi: 90000 }),
    buildMockRow(24500, { ceOi: 10000, peOi: 120000 }),
    buildMockRow(24550, { ceOi: 10000, peOi: 50000 }),
    buildMockRow(24650, { ceOi: 200000, peOi: 10000 }),
  ];
  const tightSig = generateSignal(tightRows, 24550, 1.1, 24508, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    candles15m: bullish15mCandles(),
    candles1m: bullish1mCrossReturn(),
  });
  assert.equal(tightSig.rawSignal, "NO TRADE");
  assert.match(tightSig.reason, /too tight/i);

  // 3. Stop-loss too wide (> 0.20% of spot ~49 pts)
  const wideSig = generateSignal(rows, 24550, 1.1, 24560, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    candles15m: bullish15mCandles(),
    candles1m: bullish1mCrossReturn(),
  });
  assert.equal(wideSig.rawSignal, "NO TRADE");
  assert.match(wideSig.reason, /too wide/i);

  // 4. Stale option-chain quote timestamp (> 2 minutes old)
  const staleQuoteSig = generateSignal(rows, 24550, 1.1, 24538, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW - 5 * 60_000,
    candles15m: bullish15mCandles(),
    candles1m: bullish1mCrossReturn(),
  });
  assert.equal(staleQuoteSig.rawSignal, "NO TRADE");
  assert.match(staleQuoteSig.reason, /quote is stale/i);

  // 5. Stale 1m trigger candle (> 3 minutes old)
  const staleCandleSig = generateSignal(rows, 24550, 1.1, 24538, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW - 10_000,
    candles15m: bullish15mCandles(),
    candles1m: bullish1mCrossReturn(NOW - 5 * 60_000),
  });
  assert.equal(staleCandleSig.rawSignal, "NO TRADE");
  assert.match(staleCandleSig.reason, /trigger candle is stale/i);
});

test("EMA 9/15 Strategy: Rejects borderline gross R:R after costs and blocks 0DTE afternoon entries", () => {
  // Borderline PUT trade: gross R:R is ~1.68, net of ₹2 round-trip cost drops to ~1.43 (< 1.5)
  const borderlinePutRows = [
    buildMockRow(24270, { ceOi: 10000, peOi: 150000 }),
    buildMockRow(24370, { ceOi: 10000, peOi: 180000 }),
    buildMockRow(24470, { ceOi: 10000, peOi: 200000 }),
    buildMockRow(24500, { ceOi: 50000, peOi: 10000 }),
    buildMockRow(24550, { ceOi: 80000, peOi: 10000 }),
    buildMockRow(24600, { ceOi: 120000, peOi: 10000 }),
  ];
  const costRejected = generateSignal(borderlinePutRows, 24550, 0.9, 24542, {
    now: NOW,
    marketOpen: true,
    candles15m: bearish15mCandles(),
    candles1m: bearish1mCrossReturn(),
  });
  assert.equal(costRejected.rawSignal, "NO TRADE");
  assert.equal(costRejected.tradePlan, null);

  // Expiry-day afternoon: 13-Oct-2026 at 14:15 IST (08:45 UTC)
  const expiryAfternoonNow = Date.parse("2026-10-13T08:45:00Z");
  const rows = [
    buildMockRow(24400, { ceOi: 10000, peOi: 90000 }),
    buildMockRow(24500, { ceOi: 10000, peOi: 120000 }),
    buildMockRow(24550, { ceOi: 10000, peOi: 50000 }),
    buildMockRow(24650, { ceOi: 200000, peOi: 10000 }),
    buildMockRow(24750, { ceOi: 180000, peOi: 10000 }),
  ];
  const zeroDteSig = generateSignal(rows, 24550, 1.1, 24538, {
    now: expiryAfternoonNow,
    marketOpen: true,
    timestamp: expiryAfternoonNow - 5_000,
    candles15m: bullish15mCandles(expiryAfternoonNow),
    candles1m: bullish1mCrossReturn(expiryAfternoonNow),
  });
  assert.equal(zeroDteSig.rawSignal, "NO TRADE");
  assert.match(zeroDteSig.reason, /0DTE/i);
});

test("EMA 9/15 Strategy: Uses real Black-Scholes delta and attaches 40m theta bleed estimate", () => {
  const rows = [
    buildMockRow(24400, { ceOi: 10000, peOi: 90000 }),
    buildMockRow(24500, { ceOi: 10000, peOi: 120000 }),
    buildMockRow(24550, { ceOi: 10000, peOi: 50000 }),
    buildMockRow(24650, { ceOi: 200000, peOi: 10000 }),
    buildMockRow(24750, { ceOi: 180000, peOi: 10000 }),
    buildMockRow(24850, { ceOi: 150000, peOi: 10000 }),
  ];
  // Spot 24538 vs ATM strike 24550 (4 DTE, 6.5% r) -> Black-Scholes delta ~0.509, not hardcoded 0.5
  const sig = generateSignal(rows, 24550, 1.1, 24538, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    candles15m: bullish15mCandles(),
    candles1m: bullish1mCrossReturn(),
  });

  assert.equal(sig.rawSignal, "BUY CALL");
  assert.notEqual(sig.tradePlan.delta, 0.5);
  assert.ok(sig.tradePlan.delta > 0.1 && sig.tradePlan.delta < 0.95);
  assert.ok(sig.tradePlan.greeks);
  assert.ok(Number.isFinite(sig.tradePlan.maxHoldTheta) && sig.tradePlan.maxHoldTheta > 0);
});

test("EMA 9/15 Strategy: Warns (does not hard-block) BUY CALL when intraday option-chain flow is bearish", () => {
  // Previous snapshot -> current snapshot shows heavy Call short buildup & Put long buildup (bearish)
  const prevRows = [
    buildMockRow(24400, { ceOi: 10000, peOi: 90000 }),
    buildMockRow(24500, { ceOi: 50000, peOi: 100000, ceLtp: 140, peLtp: 90 }),
    buildMockRow(24550, { ceOi: 60000, peOi: 80000, ceLtp: 120, peLtp: 100 }),
    buildMockRow(24650, { ceOi: 200000, peOi: 10000, ceLtp: 70, peLtp: 160 }),
    buildMockRow(24750, { ceOi: 180000, peOi: 10000 }),
    buildMockRow(24850, { ceOi: 150000, peOi: 10000 }),
  ];
  const currRows = [
    buildMockRow(24400, { ceOi: 10000, peOi: 90000 }),
    buildMockRow(24500, { ceOi: 80000, peOi: 120000, ceLtp: 128, peLtp: 102 }),
    buildMockRow(24550, { ceOi: 95000, peOi: 100000, ceLtp: 108, peLtp: 114 }),
    buildMockRow(24650, { ceOi: 230000, peOi: 10000, ceLtp: 62, peLtp: 172 }),
    buildMockRow(24750, { ceOi: 180000, peOi: 10000 }),
    buildMockRow(24850, { ceOi: 150000, peOi: 10000 }),
  ];

  const sig = generateSignal(currRows, 24550, 0.85, 24538, {
    now: NOW,
    marketOpen: true,
    prevRows,
    timestamp: NOW - 10_000,
    prevTimestamp: NOW - 40_000,
    expiry: EXPIRY,
    prevExpiry: EXPIRY,
    candles15m: bullish15mCandles(),
    candles1m: bullish1mCrossReturn(),
  });

  assert.equal(sig.activity.bias, -1);
  assert.equal(sig.rawSignal, "BUY CALL");
  assert.match(sig.reason, /flow conflicts/i);
  assert.equal(sig.emaStrategy.checklist.find((c) => c.id === "oiNoConflict")?.passed, false);
});

test("EMA 9/15 Strategy: Neutral / empty data handled gracefully", () => {
  const emptySig = generateSignal([], 0, 0, 0);
  assert.equal(emptySig.rawSignal, "NO TRADE");
  assert.equal(emptySig.strength, 0);

  const nullSig = generateSignal(null, 0, 0, 0);
  assert.equal(nullSig.rawSignal, "NO TRADE");
  assert.equal(nullSig.strength, 0);

  const neutralSig = generateSignal(defaultRows(), 24550, 1.0, 24550, { now: NOW, marketOpen: true });
  assert.equal(neutralSig.rawSignal, "NO TRADE");
  assert.equal(neutralSig.strength, 0);
  assert.equal(neutralSig.strengthLabel, "Weak");
});

test("EMA 9/15 Strategy: 1m EMA touch-and-reject triggers BUY PUT without full close past both EMAs", () => {
  // Steadily falling 1m candles staying below both EMAs (no full opposite-side close).
  // Final candle wicks up into the EMA 9-15 zone (high 24570) and closes red below both with >=50% body.
  const closes = [
    24600, 24596, 24592, 24588, 24584, 24580, 24576, 24572, 24568, 24564,
    24560, 24556, 24552, 24548, 24544, 24540, 24536, 24532, 24528, 24524,
    24520, 24516, 24512,
  ];
  const opens = [...closes.slice(0, -1).map((c, i) => (i === 0 ? c + 1 : closes[i - 1])), 24552];
  const highs = closes.map((c, i) => (i === closes.length - 1 ? 24560 : c + 1));
  const lows = closes.map((c, i) => (i === closes.length - 1 ? 24510 : c - 1));
  const touchCandles = makeCandles(closes, 1, NOW, { opens, highs, lows });

  const entry = evaluateEntry1m(touchCandles, -1, { now: NOW });
  assert.equal(entry.triggered, true);
  assert.equal(entry.entryType, "EMA_TOUCH");
  assert.equal(entry.pullbackSwing, 24560);

  // Weak body on touch-and-reject -> WAITING_MOMENTUM
  const weakCandles = [...touchCandles];
  weakCandles[weakCandles.length - 1] = {
    ...weakCandles[weakCandles.length - 1],
    open: 24514,
    close: 24512,
    high: 24560,
    low: 24510,
  };
  const weakEntry = evaluateEntry1m(weakCandles, -1, { now: NOW });
  assert.equal(weakEntry.triggered, false);
  assert.equal(weakEntry.stage, "WAITING_MOMENTUM");

  // End-to-end BUY PUT with real OI support wall leaving >= 1:1.5 net R:R
  const rows = [
    buildMockRow(24200, { ceOi: 10000, peOi: 150000 }),
    buildMockRow(24300, { ceOi: 10000, peOi: 180000 }),
    buildMockRow(24400, { ceOi: 10000, peOi: 200000 }),
    buildMockRow(24500, { ceOi: 50000, peOi: 10000 }),
    buildMockRow(24550, { ceOi: 80000, peOi: 10000 }),
  ];
  const sig = generateSignal(rows, 24500, 0.8, 24512, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    candles15m: bearish15mCandles(),
    candles1m: touchCandles,
  });
  assert.equal(sig.rawSignal, "BUY PUT");
  assert.equal(sig.emaStrategy.entry1m.entryType, "EMA_TOUCH");
  assert.equal(sig.strength, 60);
  assert.equal(sig.strengthLabel, "Moderate");
  assert.equal(sig.tradePlan.invalidationSpot, 24560);
});

test("EMA 9/15 Strategy: Scalp mode uses 5m trend and fixed quick targets (NIFTY 35 pts, SENSEX 105 pts)", () => {
  // 5m bullish trend
  const closes5m = Array.from({ length: 24 }, (_, i) => 24400 + i * 8);
  const candles5m = makeCandles(closes5m, 5, NOW);

  // Tight 1m touch-and-reject CALL setup (step 2.5 -> EMA9 ~24578, low 24577 -> risk 11 pts <= 18 pts max on NIFTY)
  const closes1m = Array.from({ length: 23 }, (_, i) => 24533 + i * 2.5); // ends at 24588
  const opens1m = [...closes1m.slice(0, -1).map((c, i) => (i === 0 ? c - 1 : closes1m[i - 1])), 24579];
  const lows1m = closes1m.map((c, i) => (i === closes1m.length - 1 ? 24577 : c - 1));
  const highs1m = closes1m.map((c, i) => (i === closes1m.length - 1 ? 24589 : c + 1));
  const candles1m = makeCandles(closes1m, 1, NOW, { opens: opens1m, highs: highs1m, lows: lows1m });

  const niftyRows = [
    buildMockRow(24550, { ceOi: 50000, peOi: 90000 }),
    buildMockRow(24600, { ceOi: 250000, peOi: 20000 }), // close OI wall — ignored in scalp mode
  ];
  const niftyScalp = generateSignal(niftyRows, 24600, 1.1, 24588, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    mode: "scalp",
    symbol: "NIFTY",
    candles5m,
    candles1m,
  });
  assert.equal(niftyScalp.rawSignal, "BUY CALL");
  assert.equal(niftyScalp.emaStrategy.mode, "scalp");
  assert.equal(niftyScalp.emaStrategy.trendIntervalMinutes, 5);
  assert.equal(niftyScalp.tradePlan.invalidationSpot, 24577);
  assert.equal(niftyScalp.tradePlan.targetSpot, 24623); // 24588 + 35 pts

  // Same 1m setup but with wide SL (> 20 pts on NIFTY) -> rejected
  const wideLows = closes1m.map((c, i) => (i === closes1m.length - 1 ? 24565 : c - 1));
  const wideOpens = [...closes1m.slice(0, -1).map((c, i) => (i === 0 ? c - 1 : closes1m[i - 1])), 24570];
  const wideScalp = generateSignal(niftyRows, 24600, 1.1, 24588, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    mode: "scalp",
    symbol: "NIFTY",
    candles5m,
    candles1m: makeCandles(closes1m, 1, NOW, { opens: wideOpens, highs: highs1m, lows: wideLows }),
  });
  assert.equal(wideScalp.rawSignal, "NO TRADE");
  assert.match(wideScalp.reason, /too wide/i);

  // SENSEX scalp target = +75 pts (risk = 40 pts <= 50 pts max)
  const sensexCloses5m = Array.from({ length: 24 }, (_, i) => 82000 + i * 25);
  const sensexCloses1m = Array.from({ length: 23 }, (_, i) => 82300 + i * 10);
  const sLast = sensexCloses1m[sensexCloses1m.length - 1]; // 82520
  const sensexOpens1m = [...sensexCloses1m.slice(0, -1).map((c, i) => (i === 0 ? c - 1 : sensexCloses1m[i - 1])), sLast - 35];
  const sensexLows1m = sensexCloses1m.map((c, i) => (i === sensexCloses1m.length - 1 ? sLast - 40 : c - 2));
  const sensexHighs1m = sensexCloses1m.map((c, i) => (i === sensexCloses1m.length - 1 ? sLast + 2 : c + 2));
  const sensexRows = [
    buildMockRow(82500, { ceOi: 50000, peOi: 90000 }),
    buildMockRow(82600, { ceOi: 150000, peOi: 20000 }),
  ];
  const sensexScalp = generateSignal(sensexRows, 82500, 1.1, sLast, {
    now: NOW,
    marketOpen: true,
    timestamp: NOW,
    mode: "scalp",
    symbol: "SENSEX",
    candles5m: makeCandles(sensexCloses5m, 5, NOW),
    candles1m: makeCandles(sensexCloses1m, 1, NOW, { opens: sensexOpens1m, highs: sensexHighs1m, lows: sensexLows1m }),
  });
  assert.equal(sensexScalp.rawSignal, "BUY CALL");
  assert.equal(sensexScalp.tradePlan.invalidationSpot, sLast - 40);
  assert.equal(sensexScalp.tradePlan.targetSpot, sLast + 105);
});

test("Strike Table Buildup: Side-aware buildup correctly differentiates CE and PE", () => {
  const supportPutRow = buildMockRow(24300, { peLtp: 45, peChg: -5, peOiChg: 35000 });
  assert.equal(buildupType(supportPutRow, "PE"), "Short Build-up");

  const resistCallRow = buildMockRow(24700, { ceLtp: 40, ceChg: -6, ceOiChg: 40000 });
  assert.equal(buildupType(resistCallRow, "CE"), "Short Build-up");

  const squeezeCallRow = buildMockRow(24600, { ceLtp: 75, ceChg: 15, ceOiChg: -15000 });
  assert.equal(buildupType(squeezeCallRow, "CE"), "Short Covering");
});

test("Institutional Analysis: OI barriers alone do not confirm direction without fresh snapshots and candles", () => {
  const rows = [
    buildMockRow(80, { peOi: 10000 }),
    buildMockRow(90, { peOi: 50000, peOiChg: 5000, peChg: -1 }),
    buildMockRow(100, { ceOi: 50000, ceOiChg: 5000, ceChg: -1 }),
    buildMockRow(110, { ceOi: 10000 }),
  ];

  const analysis = calcInstitutional(rows, 91, 90, 1.3);
  assert.ok(analysis);
  assert.equal(analysis.smartBias, "NEUTRAL");
  assert.equal(analysis.topSup[0].zoneState, "Inferred writing");
});

test("Institutional Analysis: Reads the exact leg matching closestRes rather than topRes3[0]", () => {
  const rows = [
    buildMockRow(24400, { peOi: 80000, peOiChg: 2000 }),
    buildMockRow(24500, { peOi: 120000, peOiChg: 5000 }),
    buildMockRow(24600, { ceOi: 60000, ceOiChg: 10000, ceChg: -5 }),
    buildMockRow(25000, { ceOi: 200000, ceOiChg: -20000, ceChg: 10 }),
  ];

  const analysis = calcInstitutional(rows, 24590, 24500, 1.0);
  assert.ok(analysis);
  assert.notEqual(analysis.smartBias, "BULLISH");
});
