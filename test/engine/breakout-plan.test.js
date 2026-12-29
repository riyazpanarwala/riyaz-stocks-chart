import test from "node:test";
import assert from "node:assert/strict";
import { buildBreakoutPlan, resolveLockedPlan, computeLivePnl, selectRecommendedOption } from "../../src/components/OptionChainNew/utils/breakoutPlan.js";

test("resolveLockedPlan locks entry, stop, and targets and keeps them constant across price ticks", () => {
  const signalKey = "SENSEX|10-DEC-2026|PE|85100";
  const initial = resolveLockedPlan(null, {
    hasAction: true,
    signalKey,
    isBull: false,
    spot: 84852.7,
    pitch: 100,
    ltp: 503.3,
    ask: 504.0,
    now: 1000,
  });

  assert.ok(initial);
  assert.equal(initial.entryOptionPrice, 504);
  assert.equal(initial.entrySpot, 84852.7);
  assert.equal(initial.spotStop, 84980);
  assert.equal(initial.spotTgt1, 84662);
  assert.equal(initial.spotTgt2, 84573);
  assert.equal(initial.estDelta, 0.5);
  assert.equal(initial.optStop, 440);
  assert.equal(initial.optTgt1, 600);
  assert.equal(initial.source, "breakoutPlan");

  // Subsequent live tick with moved spot and ltp must preserve the locked plan unchanged
  const nextTick = resolveLockedPlan(initial, {
    hasAction: true,
    signalKey,
    isBull: false,
    spot: 84810.0,
    pitch: 100,
    ltp: 535.0,
    ask: 536.0,
    now: 2000,
  });

  assert.strictEqual(nextTick, initial);
  assert.equal(nextTick.entryOptionPrice, 504);
  assert.equal(nextTick.spotTgt1, 84662);
  assert.equal(nextTick.optTgt1, 600);
});

test("resolveLockedPlan clears when signal disappears and locks fresh levels on a new signal", () => {
  const plan1 = buildBreakoutPlan({
    signalKey: "NIFTY|12-DEC-2026|CE|24000",
    isBull: true,
    spot: 24100,
    pitch: 50,
    ltp: 180,
  });

  const cleared = resolveLockedPlan(plan1, {
    hasAction: false,
    signalKey: null,
    isBull: false,
    spot: 24090,
    pitch: 50,
    ltp: 170,
  });
  assert.equal(cleared, null);

  const plan2 = resolveLockedPlan(cleared, {
    hasAction: true,
    signalKey: "NIFTY|12-DEC-2026|CE|24000",
    isBull: true,
    spot: 24120,
    pitch: 50,
    ltp: 195,
  });
  assert.equal(plan2.entryOptionPrice, 195);
  assert.equal(plan2.entrySpot, 24120);
});

test("computeLivePnl calculates points and rupee P&L per lot", () => {
  const profit = computeLivePnl({ entryOptionPrice: 503.3, liveOptionPrice: 523.3, lotSize: 20 });
  assert.equal(profit.pnlPts, 20);
  assert.equal(profit.pnlRs, 400);

  const loss = computeLivePnl({ entryOptionPrice: 503.3, liveOptionPrice: 493.3, lotSize: 20 });
  assert.equal(loss.pnlPts, -10);
  assert.equal(loss.pnlRs, -200);

  assert.equal(computeLivePnl({ entryOptionPrice: 0, liveOptionPrice: 500, lotSize: 20 }), null);
});

test("selectRecommendedOption picks 1-ITM under cap and steps to ATM when 1-ITM exceeds ₹10,000/lot", () => {
  const rowsUnderCap = [
    { strikePrice: 25600, CE: { lastPrice: 145, bidPrice: 144.5, askPrice: 145.5 }, PE: { lastPrice: 90, bidPrice: 89.5, askPrice: 90.5 } },
    { strikePrice: 25650, CE: { lastPrice: 112, bidPrice: 111.5, askPrice: 112.5 }, PE: { lastPrice: 115, bidPrice: 114.5, askPrice: 115.5 } },
    { strikePrice: 25700, CE: { lastPrice: 85, bidPrice: 84.5, askPrice: 85.5 }, PE: { lastPrice: 148, bidPrice: 147.5, askPrice: 148.5 } },
  ];

  // 145 * 65 = 9425 <= 10000 -> picks 1-ITM (25600 CE) with Delta ~0.62
  const bullUnder = selectRecommendedOption({
    rows: rowsUnderCap,
    atm: 25650,
    pitch: 50,
    isBull: true,
    lotSize: 65,
  });
  assert.equal(bullUnder.strike, 25600);
  assert.equal(bullUnder.side, "CE");
  assert.equal(bullUnder.strikeTag, "1-ITM");
  assert.equal(bullUnder.estDelta, 0.62);
  assert.equal(bullUnder.cappedToAtm, false);

  // 148 * 65 = 9620 <= 10000 -> picks 1-ITM (25700 PE)
  const bearUnder = selectRecommendedOption({
    rows: rowsUnderCap,
    atm: 25650,
    pitch: 50,
    isBear: true,
    lotSize: 65,
  });
  assert.equal(bearUnder.strike, 25700);
  assert.equal(bearUnder.side, "PE");
  assert.equal(bearUnder.strikeTag, "1-ITM");
  assert.equal(bearUnder.cappedToAtm, false);

  // When 1-ITM exceeds 10,000/lot (165 * 65 = 10725), step down to ATM (25650 PE) with Delta ~0.50
  const rowsOverCap = [
    { strikePrice: 25650, PE: { lastPrice: 132, bidPrice: 131.5, askPrice: 132.5 } },
    { strikePrice: 25700, PE: { lastPrice: 165, bidPrice: 164.5, askPrice: 165.5 } },
  ];
  const bearCapped = selectRecommendedOption({
    rows: rowsOverCap,
    atm: 25650,
    pitch: 50,
    isBear: true,
    lotSize: 65,
  });
  assert.equal(bearCapped.strike, 25650);
  assert.equal(bearCapped.side, "PE");
  assert.equal(bearCapped.strikeTag, "ATM");
  assert.equal(bearCapped.estDelta, 0.5);
  assert.equal(bearCapped.cappedToAtm, true);
});

test("buildBreakoutPlan enforces minimum 12% option risk buffer on high-premium SENSEX contracts", () => {
  const plan = buildBreakoutPlan({
    signalKey: "SENSEX|24-DEC-2026|PE|83200",
    isBull: false,
    spot: 83233,
    pitch: 100,
    ltp: 581.7,
    estDelta: 0.5,
  });
  // 0.15% of 83233 = 125 pts spot risk; 12% of 581.7 = ~70 pts option risk (vs old 22.5 pts / 3.9%)
  assert.equal(plan.spotRisk, 125);
  assert.ok(plan.entryOptionPrice - plan.optStop >= 69, `Expected >= 69 pts SL buffer, got ${plan.entryOptionPrice - plan.optStop}`);
  assert.ok(plan.optTgt1 - plan.entryOptionPrice >= 100);
});

test("buildBreakoutPlan preserves validated signalPlan levels verbatim when provided", () => {
  const signalPlan = {
    side: "CE",
    entryPrice: 120.5,
    entrySpot: 24538,
    invalidationSpot: 24500,
    targetSpot: 24645,
    target2Spot: 24745,
    stopLoss: 101.2,
    target1: 175.4,
    target2: 226.4,
    delta: 0.51,
    roundTripCost: 2,
    riskRewardRatio: 2.48,
    eligible: true,
  };
  const plan = buildBreakoutPlan({
    signalKey: "NIFTY|13-Oct-2026|CE|24550",
    isBull: true,
    spot: 24538,
    pitch: 50,
    ltp: 119,
    ask: 120.5,
    signalPlan,
  });
  assert.equal(plan.source, "signalPlan");
  assert.equal(plan.entryOptionPrice, 120.5);
  assert.equal(plan.spotStop, 24500);
  assert.equal(plan.spotTgt1, 24645);
  assert.equal(plan.optStop, 101);
  assert.equal(plan.optTgt1, 175);
  assert.equal(plan.riskRewardRatio, 2.48);
  assert.equal(plan.eligible, true);
});

test("buildBreakoutPlan honors custom minOptRiskPct and maxOptRiskPct for scalp SL buffer", () => {
  const plan = buildBreakoutPlan({
    signalKey: "NIFTY|29-DEC-2026|PE|25400",
    isBull: false,
    spot: 25330,
    pitch: 50,
    ltp: 84.8,
    ask: 84.8,
    estDelta: 0.62,
    minOptRiskPct: 0.16,
    maxOptRiskPct: 0.20,
    spotStopOverride: 25342, // 12-pt spot risk -> 12 * 0.62 = 7.44 pts, floored up to 16% (~14 pts)
  });
  assert.equal(plan.spotRisk, 12);
  assert.equal(plan.optStop, 71); // 84.8 - 14 = 70.8 -> rounded to 71
  assert.ok(plan.entryOptionPrice - plan.optStop >= 13);
});
