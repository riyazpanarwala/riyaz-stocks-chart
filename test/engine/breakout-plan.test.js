import test from "node:test";
import assert from "node:assert/strict";
import { buildBreakoutPlan, resolveLockedPlan, computeLivePnl } from "../../src/components/OptionChainNew/utils/breakoutPlan.js";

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
  assert.equal(initial.entryOptionPrice, 503.3);
  assert.equal(initial.entrySpot, 84852.7);
  assert.equal(initial.spotStop, 84898);
  assert.equal(initial.spotTgt1, 84785);
  assert.equal(initial.spotTgt2, 84754);
  assert.equal(initial.optStop, 470);
  assert.equal(initial.optTgt1, 554);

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
  assert.equal(nextTick.entryOptionPrice, 503.3);
  assert.equal(nextTick.spotTgt1, 84785);
  assert.equal(nextTick.optTgt1, 554);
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
