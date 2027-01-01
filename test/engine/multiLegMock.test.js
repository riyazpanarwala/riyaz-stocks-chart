import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMultiLegCsvReport,
  buildPresetLegs,
  canAutoEnterMultiLeg,
  closeMultiLegTrade,
  computeLegPnl,
  computeMultiLegStats,
  createMultiLegTrade,
  evaluateMultiLegTick,
  evaluateStrategyReadiness,
  getMultiLegLiveMetrics,
  suggestStrategyRisk,
  summarizeStrategyPayoff,
} from "../../src/components/OptionChainNew/utils/multiLegMock.js";

const SAMPLE_ROWS = [
  {
    strikePrice: 24000,
    CE: { lastPrice: 200, bidprice: 199, askPrice: 201 },
    PE: { lastPrice: 120, bidprice: 119, askPrice: 121 },
  },
  {
    strikePrice: 24100,
    CE: { lastPrice: 140, bidprice: 139, askPrice: 141 },
    PE: { lastPrice: 170, bidprice: 169, askPrice: 171 },
  },
  {
    strikePrice: 24200,
    CE: { lastPrice: 90, bidprice: 89, askPrice: 91 },
    PE: { lastPrice: 230, bidprice: 229, askPrice: 231 },
  },
];

test("computeLegPnl handles BUY and SELL legs accurately", () => {
  const buyPnl = computeLegPnl({ action: "BUY", entryPrice: 100, lots: 2, qty: 100 }, 125, 50);
  assert.deepEqual(buyPnl, { pnlPts: 25, pnlRs: 2500 });

  const sellProfit = computeLegPnl({ action: "SELL", entryPrice: 100, lots: 1, qty: 50 }, 70, 50);
  assert.deepEqual(sellProfit, { pnlPts: 30, pnlRs: 1500 });

  const sellLoss = computeLegPnl({ action: "SELL", entryPrice: 100, lots: 1, qty: 50 }, 130, 50);
  assert.deepEqual(sellLoss, { pnlPts: -30, pnlRs: -1500 });
});

test("Bull Call Spread creates bid/ask fills and computes live MTM P&L", () => {
  const strikes = [24000, 24100, 24200];
  const legs = buildPresetLegs("bull-call", strikes, 0);
  assert.equal(legs.length, 2);
  assert.equal(legs[0].action, "BUY");
  assert.equal(legs[0].strike, 24000);
  assert.equal(legs[1].action, "SELL");
  assert.equal(legs[1].strike, 24200);

  const trade = createMultiLegTrade({
    name: "Bull Call Spread",
    preset: "bull-call",
    symbol: "NIFTY",
    expiry: "31-DEC-2026",
    lotSize: 75,
    spot: 24010,
    legs,
    rows: SAMPLE_ROWS,
    fillMode: "bidask",
    now: 1700000000000,
  });

  // BUY 24000 CE enters at ask 201, SELL 24200 CE enters at bid 89
  assert.equal(trade.legs[0].entryPrice, 201);
  assert.equal(trade.legs[1].entryPrice, 89);
  assert.equal(trade.netEntryCashflowRs, (89 - 201) * 75);

  const movedRows = [
    { strikePrice: 24000, CE: { lastPrice: 250, bidprice: 249, askPrice: 251 } },
    { strikePrice: 24200, CE: { lastPrice: 115, bidprice: 114, askPrice: 116 } },
  ];
  const metrics = getMultiLegLiveMetrics(trade, movedRows);
  // BUY leg exits at bid 249 (+48), SELL leg exits at ask 116 (-27) => net +21 * 75 = +1575
  assert.equal(metrics.pnlRs, 1575);
});

test("evaluateMultiLegTick updates MFE/MAE and triggers Target/SL auto-exit", () => {
  const trade = createMultiLegTrade({
    name: "Bull Call Spread",
    preset: "bull-call",
    symbol: "NIFTY",
    expiry: "31-DEC-2026",
    lotSize: 50,
    spot: 24000,
    legs: [
      { action: "BUY", side: "CE", strike: 24000, lots: 1 },
      { action: "SELL", side: "CE", strike: 24200, lots: 1 },
    ],
    rows: SAMPLE_ROWS,
    fillMode: "ltp",
    slRs: 1000,
    targetRs: 2000,
    now: 1700000000000,
  });

  // Small gain (+1000) -> stays OPEN and records maxPnlRs
  const midRows = [
    { strikePrice: 24000, CE: { lastPrice: 230 } },
    { strikePrice: 24200, CE: { lastPrice: 100 } },
  ];
  const ticked = evaluateMultiLegTick(trade, { rows: midRows, spot: 24050, now: 1700000010000 });
  assert.equal(ticked.status, "OPEN");
  assert.equal(ticked.maxPnlRs, 1000);

  // Target hit (+2500 >= 2000) -> auto-closes
  const tgtRows = [
    { strikePrice: 24000, CE: { lastPrice: 270 } },
    { strikePrice: 24200, CE: { lastPrice: 110 } },
  ];
  const closed = evaluateMultiLegTick(ticked, { rows: tgtRows, spot: 24180, now: 1700000020000 });
  assert.equal(closed.status, "CLOSED");
  assert.equal(closed.exitReason, "TARGET_HIT");
  assert.equal(closed.pnlRs, 2500);
});

test("summarizeStrategyPayoff, stats, and CSV export work cleanly", () => {
  const strikes = [24000, 24100, 24200];
  const legs = buildPresetLegs("bull-call", strikes, 0);
  const summary = summarizeStrategyPayoff(legs, SAMPLE_ROWS, strikes, 24000, 75, "ltp");
  assert.equal(summary.unlimitedProfit, false);
  assert.equal(summary.unlimitedLoss, false);
  assert.equal(summary.maxProfitRs, (200 - 110) * 75);
  assert.equal(summary.maxLossRs, -110 * 75);

  const openTrade = createMultiLegTrade({
    name: "Bull Call Spread",
    preset: "bull-call",
    symbol: "NIFTY",
    expiry: "31-DEC-2026",
    lotSize: 75,
    spot: 24000,
    legs,
    rows: SAMPLE_ROWS,
    fillMode: "ltp",
  });
  const closedTrade = closeMultiLegTrade(openTrade, { rows: SAMPLE_ROWS, spot: 24000, reason: "MANUAL_EXIT" });
  const stats = computeMultiLegStats([closedTrade], {});
  assert.equal(stats.closedCount, 1);
  assert.equal(stats.netPnlRs, 0);

  const csv = buildMultiLegCsvReport([closedTrade], {});
  assert.match(csv, /Bull Call Spread/);
  assert.match(csv, /B 24000CE \/ S 24200CE/);
});

test("suggestStrategyRisk auto-computes SL and Target per strategy type", () => {
  // Bull Call Spread: max profit 6750, max loss -8250 -> SL 50% (4150), Tgt 60% (4050)
  const bcs = suggestStrategyRisk(
    { maxProfitRs: 6750, maxLossRs: -8250, netCashflowRs: -8250 },
    "bull-call",
  );
  assert.equal(bcs.slRs, 4150);
  assert.equal(bcs.targetRs, 4050);

  // Iron Condor: credit 3000, max loss -7000 -> SL 1.5x credit (4500), Tgt 50% (1500)
  const ic = suggestStrategyRisk(
    { maxProfitRs: 3000, maxLossRs: -7000, netCashflowRs: 3000 },
    "iron-condor",
  );
  assert.equal(ic.slRs, 4500);
  assert.equal(ic.targetRs, 1500);

  // Long Straddle: debit 10000 -> SL 35% (3500), Tgt 60% (6000)
  const ls = suggestStrategyRisk(
    { maxProfitRs: null, maxLossRs: -10000, netCashflowRs: -10000 },
    "long-straddle",
  );
  assert.equal(ls.slRs, 3500);
  assert.equal(ls.targetRs, 6000);

  // Short Straddle: credit 10000 -> SL 1.0x (10000), Tgt 40% (4000)
  const ss = suggestStrategyRisk(
    { maxProfitRs: 10000, maxLossRs: null, netCashflowRs: 10000 },
    "short-straddle",
  );
  assert.equal(ss.slRs, 10000);
  assert.equal(ss.targetRs, 4000);
});

test("evaluateStrategyReadiness and canAutoEnterMultiLeg gate auto-entries", () => {
  const legs = [
    { action: "BUY", side: "CE", strike: 24000, lots: 1 },
    { action: "SELL", side: "CE", strike: 24200, lots: 1 },
  ];
  const goodRows = [
    { strikePrice: 24000, CE: { lastPrice: 200, bidprice: 199.8, askPrice: 200.2 } },
    { strikePrice: 24200, CE: { lastPrice: 90, bidprice: 89.8, askPrice: 90.2 } },
  ];

  const pass = evaluateStrategyReadiness({
    preset: "bull-call",
    rows: goodRows,
    legs,
    preview: { rrNum: 1.8, missingLegPrice: false },
    spot: 24010,
    marketOpen: true,
    sig: { rawSignal: "BUY CALL", isLatched: false },
  });
  assert.equal(pass.verdict, "FAVORABLE");
  assert.equal(pass.canAutoEnter, true);

  const wrongSig = evaluateStrategyReadiness({
    preset: "bull-call",
    rows: goodRows,
    legs,
    preview: { rrNum: 1.8, missingLegPrice: false },
    spot: 24010,
    marketOpen: true,
    sig: { rawSignal: "BUY PUT", isLatched: false },
  });
  assert.equal(wrongSig.canAutoEnter, false);
  assert.equal(wrongSig.verdict, "AVOID");

  // Cooldown & open-duplicate gates
  const now = 1700000000000;
  const openAuto = { symbol: "NIFTY", expiry: "31-DEC-2026", preset: "bull-call", status: "OPEN", isAuto: true, entryTime: now - 60_000 };
  assert.equal(canAutoEnterMultiLeg([openAuto], { symbol: "NIFTY", expiry: "31-DEC-2026", preset: "bull-call", now }).allowed, false);

  const recentClosed = { ...openAuto, status: "CLOSED", entryTime: now - 5 * 60_000 };
  assert.equal(canAutoEnterMultiLeg([recentClosed], { symbol: "NIFTY", expiry: "31-DEC-2026", preset: "bull-call", now }).reason, "COOLDOWN");

  const oldClosed = { ...openAuto, status: "CLOSED", entryTime: now - 40 * 60_000 };
  assert.equal(canAutoEnterMultiLeg([oldClosed], { symbol: "NIFTY", expiry: "31-DEC-2026", preset: "bull-call", now }).allowed, true);
});

test("summarizeStrategyPayoff includes spot = 0 for unhedged put and suggestStrategyRisk uses credit rule", () => {
  const strikes = [24000, 24100, 24200];
  const legs = [{ action: "SELL", side: "PE", strike: 24000, lots: 1 }];
  const summary = summarizeStrategyPayoff(legs, SAMPLE_ROWS, strikes, 24100, 50, "ltp");
  assert.equal(summary.hasUncoveredShortPut, true);
  assert.equal(summary.maxProfitRs, 120 * 50);
  // At spot = 0, short 24000 PE loses (24000 - 120) * 50 = 1,194,000
  assert.equal(summary.maxLossRs, -(24000 - 120) * 50);

  const risk = suggestStrategyRisk(summary, "custom");
  // Uses credit rule (1.0x credit = 6000, 50% credit = 3000) instead of 50% of spot=0 loss
  assert.equal(risk.slRs, 6000);
  assert.equal(risk.targetRs, 3000);
});

test("closeMultiLegTrade refuses to book breakeven exits when quotes are missing", () => {
  const trade = createMultiLegTrade({
    name: "Bull Call Spread",
    preset: "bull-call",
    symbol: "NIFTY",
    expiry: "31-DEC-2026",
    lotSize: 50,
    spot: 24000,
    legs: [
      { action: "BUY", side: "CE", strike: 24000, lots: 1 },
      { action: "SELL", side: "CE", strike: 24200, lots: 1 },
    ],
    rows: SAMPLE_ROWS,
    fillMode: "ltp",
  });

  const stayedOpen = closeMultiLegTrade(trade, { rows: [], spot: 24000, reason: "SQUARE_OFF_ALL" });
  assert.equal(stayedOpen.status, "OPEN");

  // Incomplete valuation is excluded from unrealized P&L and CSV final/MTM column
  const metrics = { [trade.id]: { pnlRs: 500, legDetails: trade.legs, missingQuote: true } };
  const stats = computeMultiLegStats([trade], metrics);
  assert.equal(stats.incompleteOpenCount, 1);
  assert.equal(stats.unrealizedPnlRs, 0);

  const csv = buildMultiLegCsvReport([trade], metrics);
  const dataRow = csv.split("\n")[1];
  assert.match(dataRow, /,,$/);
});

test("evaluateStrategyReadiness blocks auto-entry when quotes are stale", () => {
  const legs = [
    { action: "BUY", side: "CE", strike: 24000, lots: 1 },
    { action: "SELL", side: "CE", strike: 24200, lots: 1 },
  ];
  const stale = evaluateStrategyReadiness({
    preset: "bull-call",
    rows: SAMPLE_ROWS,
    legs,
    preview: { rrNum: 1.8, missingLegPrice: false },
    spot: 24010,
    marketOpen: true,
    quotesFresh: false,
    sig: { rawSignal: "BUY CALL", isLatched: false },
  });
  assert.equal(stale.canAutoEnter, false);
  assert.equal(stale.verdict, "AVOID");
  assert.ok(stale.checks.some((c) => c.label === "Stale quotes" && c.level === "fail"));
});
