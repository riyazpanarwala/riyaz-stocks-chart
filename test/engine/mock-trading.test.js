import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCsvReport,
  buildExcelXmlReport,
  canAutoEnterMockTrade,
  closeMockTradeManually,
  computeMockStats,
  createMockTrade,
  estimateMockChargesRs,
  evaluateMockTradeTick,
  getAutoMockBlockStatus,
} from "../../src/components/OptionChainNew/utils/mockTrading.js";

const samplePlan = {
  entrySpot: 24100,
  entryOptionPrice: 200,
  spotStop: 24075,
  spotTgt1: 24138,
  spotTgt2: 24155,
  optStop: 181,
  optTgt1: 228,
  optTgt2: 241,
};

test("evaluateMockTradeTick closes on STOP_LOSS when stop is breached", () => {
  const trade = createMockTrade({
    signalKey: "NIFTY|12-DEC|CE|24000",
    symbol: "NIFTY",
    expiry: "12-DEC",
    side: "CE",
    strike: 24000,
    lotSize: 65,
    lots: 1,
    plan: samplePlan,
    strength: 75,
    triggerTitle: "Bullish Breakout",
    now: 1000,
  });

  const closed = evaluateMockTradeTick(trade, { spot: 24074, liveOptionPrice: 180, now: 2000 });
  assert.equal(closed.status, "CLOSED");
  assert.equal(closed.exitReason, "STOP_LOSS");
  assert.equal(closed.exitPrice, 180);
  assert.equal(closed.pnlPts, -20);
  assert.equal(closed.pnlRs, -1300);
});

test("evaluateMockTradeTick activates breakeven trail after T1 and exits at TARGET_2 or BREAKEVEN_TRAIL", () => {
  const trade = createMockTrade({
    signalKey: "NIFTY|12-DEC|CE|24000",
    symbol: "NIFTY",
    expiry: "12-DEC",
    side: "CE",
    strike: 24000,
    lotSize: 50,
    lots: 2,
    plan: samplePlan,
    now: 1000,
  });

  const afterT1 = evaluateMockTradeTick(trade, { spot: 24140, liveOptionPrice: 230, now: 2000 });
  assert.equal(afterT1.status, "OPEN");
  assert.equal(afterT1.t1Hit, true);
  // 200 + (228 - 200) * 0.6 = 216.8
  assert.equal(afterT1.trailingStop, 216.8);
  assert.equal(afterT1.maxPrice, 230);

  const afterT2 = evaluateMockTradeTick(afterT1, { spot: 24156, liveOptionPrice: 242, now: 3000 });
  assert.equal(afterT2.status, "CLOSED");
  assert.equal(afterT2.exitReason, "TARGET_2");
  assert.equal(afterT2.pnlPts, 42);
  assert.equal(afterT2.pnlRs, 4200);

  const trailedOut = evaluateMockTradeTick(afterT1, { spot: 24098, liveOptionPrice: 210, now: 3000 });
  assert.equal(trailedOut.status, "CLOSED");
  assert.equal(trailedOut.exitReason, "PROFIT_LOCK_TRAIL");
  assert.equal(trailedOut.pnlPts, 10);
});

test("evaluateMockTradeTick closes on 40-minute time stop", () => {
  const trade = createMockTrade({
    signalKey: "SENSEX|10-DEC|PE|85100",
    symbol: "SENSEX",
    expiry: "10-DEC",
    side: "PE",
    strike: 85100,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 84850,
      entryOptionPrice: 500,
      spotStop: 84895,
      spotTgt1: 84780,
      spotTgt2: 84750,
      optStop: 465,
      optTgt1: 550,
      optTgt2: 575,
    },
    now: 0,
  });

  const closed = evaluateMockTradeTick(trade, {
    spot: 84840,
    liveOptionPrice: 510,
    now: 40 * 60000,
  });
  assert.equal(closed.status, "CLOSED");
  assert.equal(closed.exitReason, "TIME_STOP_40M");
  assert.equal(closed.pnlPts, 10);
  assert.equal(closed.pnlRs, 200);
});

test("computeMockStats and Excel/CSV report builders produce valid EOD output", () => {
  const t1 = closeMockTradeManually(
    createMockTrade({
      signalKey: "A", symbol: "NIFTY", expiry: "12-DEC", side: "CE", strike: 24000,
      lotSize: 50, lots: 1, plan: samplePlan, strength: 75, triggerTitle: "Breakout & Short Covering", now: 1000,
    }),
    { spot: 24150, liveOptionPrice: 240, reason: "TARGET_2", now: 5000 }
  );
  const t2 = closeMockTradeManually(
    createMockTrade({
      signalKey: "B", symbol: "SENSEX", expiry: "10-DEC", side: "PE", strike: 85100,
      lotSize: 20, lots: 1, plan: samplePlan, strength: 55, triggerTitle: "Breakdown", now: 6000,
    }),
    { spot: 24070, liveOptionPrice: 180, reason: "STOP_LOSS", now: 9000 }
  );

  const stats = computeMockStats([t1, t2]);
  assert.equal(stats.totalTrades, 2);
  assert.equal(stats.wins, 1);
  assert.equal(stats.losses, 1);
  assert.equal(stats.winRatePct, 50);
  assert.equal(stats.realizedPnlRs, 1600);
  assert.equal(stats.maxDrawdownRs, 400);
  assert.equal(stats.byStrength.highConviction.netPnlRs, 2000);
  assert.equal(stats.byStrength.moderate.netPnlRs, -400);

  const xls = buildExcelXmlReport({ dateKey: "2026-12-09", trades: [t1, t2], stats });
  assert.ok(xls.includes("<?mso-application progid=\"Excel.Sheet\"?>"));
  assert.ok(xls.includes("Worksheet ss:Name=\"Summary\""));
  assert.ok(xls.includes("Worksheet ss:Name=\"Trade Log\""));
  assert.ok(xls.includes("50-64% (Moderate)"));
  assert.ok(xls.includes("65%+ (High-Conviction)"));
  assert.ok(xls.includes("Breakout &amp; Short Covering"));

  const csv = buildCsvReport({ trades: [t1, t2] });
  assert.ok(csv.includes("NIFTY,12-DEC,24000,CE,50"));
  assert.ok(csv.includes("65%+ (High-Conviction)"));
  assert.ok(csv.includes("50-64% (Moderate)"));
  assert.ok(csv.includes("SENSEX,10-DEC,85100,PE,20"));
});

test("canAutoEnterMockTrade enforces at most one open trade at a time across strikes and sides", () => {
  const openCe = createMockTrade({
    signalKey: "SENSEX|10-DEC-2026|CE|84400",
    symbol: "SENSEX",
    expiry: "10-DEC-2026",
    side: "CE",
    strike: 84400,
    lotSize: 20,
    lots: 1,
    plan: samplePlan,
    now: 1000,
  });

  // While 84400 CE is open, shifting to 84500 CE or a PE signal must NOT open a second trade
  assert.equal(canAutoEnterMockTrade([openCe], "SENSEX|10-DEC-2026|CE|84500", "SENSEX|10-DEC-2026|CE|84400"), false);
  assert.equal(canAutoEnterMockTrade([openCe], "SENSEX|10-DEC-2026|PE|84600", null), false);

  // Once closed, a new signalKey must wait 5m after a win (and 10m after STOP_LOSS)
  const closedCe = closeMockTradeManually(openCe, { spot: 84700, liveOptionPrice: 240, reason: "TARGET_2", now: 2000 });
  assert.equal(canAutoEnterMockTrade([closedCe], "SENSEX|10-DEC-2026|CE|84500", "SENSEX|10-DEC-2026|CE|84400", { now: 60_000 }), false);
  assert.equal(canAutoEnterMockTrade([closedCe], "SENSEX|10-DEC-2026|CE|84400", "SENSEX|10-DEC-2026|CE|84400", { now: 6 * 60_000 }), false);
  assert.equal(canAutoEnterMockTrade([closedCe], "SENSEX|10-DEC-2026|CE|84500", "SENSEX|10-DEC-2026|CE|84400", { now: 6 * 60_000 }), true);

  // After STOP_LOSS, requires 15m cooldown
  const stopped = closeMockTradeManually(openCe, { spot: 84300, liveOptionPrice: 170, reason: "STOP_LOSS", now: 2000 });
  assert.equal(canAutoEnterMockTrade([stopped], "SENSEX|10-DEC-2026|CE|84500", null, { now: 11 * 60_000 }), false);
  assert.equal(canAutoEnterMockTrade([stopped], "SENSEX|10-DEC-2026|CE|84500", null, { now: 16 * 60_000 }), true);

  // After 2 consecutive losses, requires 25m cooldown AND 75%+ conviction
  const twoLosses = [1, 2].map((i) =>
    closeMockTradeManually(
      createMockTrade({
        signalKey: `L${i}`, symbol: "SENSEX", expiry: "10-DEC-2026", side: "CE", strike: 84400 + i * 100,
        lotSize: 20, lots: 1, plan: samplePlan, now: i * 1000,
      }),
      { spot: 84300, liveOptionPrice: 170, reason: "STOP_LOSS", now: i * 1000 + 500 }
    )
  );
  assert.equal(canAutoEnterMockTrade(twoLosses, "SENSEX|10-DEC-2026|PE|84800", null, { now: 20 * 60_000, strength: 80 }), false);
  assert.equal(canAutoEnterMockTrade(twoLosses, "SENSEX|10-DEC-2026|PE|84800", null, { now: 26 * 60_000, strength: 65 }), false);
  assert.equal(canAutoEnterMockTrade(twoLosses, "SENSEX|10-DEC-2026|PE|84800", null, { now: 26 * 60_000, strength: 75 }), true);

  // Daily rupee loss cap (-₹2000) stops auto-trading even with fewer than 3 losses
  const bigLoss = closeMockTradeManually(
    createMockTrade({
      signalKey: "BIG1", symbol: "NIFTY", expiry: "10-DEC-2026", side: "CE", strike: 25700,
      lotSize: 65, lots: 1, plan: samplePlan, now: 1000,
    }),
    { spot: 25650, liveOptionPrice: 168, reason: "STOP_LOSS", now: 2000 } // -32 * 65 = -2080
  );
  assert.equal(canAutoEnterMockTrade([bigLoss], "NIFTY|10-DEC-2026|PE|25600", null, { now: 30 * 60_000, strength: 85 }), false);

  // 3 consecutive losses pause auto-trading for the day
  const threeLosses = [1, 2, 3].map((i) =>
    closeMockTradeManually(
      createMockTrade({
        signalKey: `K${i}`, symbol: "SENSEX", expiry: "10-DEC-2026", side: "CE", strike: 84400 + i * 100,
        lotSize: 20, lots: 1, plan: samplePlan, now: i * 1000,
      }),
      { spot: 84300, liveOptionPrice: 170, reason: "STOP_LOSS", now: i * 1000 + 500 }
    )
  );
  assert.equal(canAutoEnterMockTrade(threeLosses, "SENSEX|10-DEC-2026|PE|84800", null, { now: 60 * 60_000 }), false);

  // Stale signal generated >60s earlier (e.g. during cooldown) must NOT enter late after cooldown expires
  assert.equal(
    canAutoEnterMockTrade([closedCe], "SENSEX|10-DEC-2026|PE|84800", null, {
      now: 6 * 60_000,
      signalFirstSeenAt: 2 * 60_000, // 4 minutes old
    }),
    false
  );
  // Fresh signal (<= 60s old) after cooldown expires IS allowed
  assert.equal(
    canAutoEnterMockTrade([closedCe], "SENSEX|10-DEC-2026|PE|84800", null, {
      now: 6 * 60_000,
      signalFirstSeenAt: 5 * 60_000 + 30_000, // 30s old
    }),
    true
  );

  // Fresh signal after MANUAL_EXIT does not wait 5 minutes
  const manualClosed = closeMockTradeManually(openCe, { spot: 84620, liveOptionPrice: 225, reason: "MANUAL_EXIT", now: 60_000 });
  assert.equal(
    canAutoEnterMockTrade([manualClosed], "SENSEX|10-DEC-2026|PE|84800", openCe.signalKey, {
      now: 90_000,
      signalFirstSeenAt: 85_000,
    }),
    true
  );
});

test("evaluateMockTradeTick ignores spot-sized option price leaks like 84589.1 on a 311.9 option", () => {
  const trade = createMockTrade({
    signalKey: "SENSEX|10-DEC-2026|PE|84800",
    symbol: "SENSEX",
    expiry: "10-DEC-2026",
    side: "PE",
    strike: 84800,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 84646,
      entryOptionPrice: 311.9,
      spotStop: 84691,
      spotTgt1: 84579,
      spotTgt2: 84547,
      optStop: 278,
      optTgt1: 363,
      optTgt2: 386,
    },
    now: 1000,
  });

  const ticked = evaluateMockTradeTick(trade, { spot: 84590, liveOptionPrice: 84589.1, now: 2000 });
  assert.equal(ticked.status, "OPEN");
  assert.equal(ticked.maxPrice, 311.9);
  assert.equal(ticked.exitPrice, null);
});

test("evaluateMockTradeTick does not exit STOP_LOSS when option price is profitable above optStop", () => {
  const trade = createMockTrade({
    signalKey: "SENSEX|10-DEC-2026|PE|84600",
    symbol: "SENSEX",
    expiry: "10-DEC-2026",
    side: "PE",
    strike: 84600,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 84387,
      entryOptionPrice: 306.4,
      spotStop: 84432,
      spotTgt1: 84319,
      spotTgt2: 84288,
      optStop: 273,
      optTgt1: 357,
      optTgt2: 381,
    },
    now: 1000,
  });

  // Even though spot moved above spotStop (84433 >= 84432), option price is 314.1 (> entry 306.4 and > optStop 273)
  const ticked = evaluateMockTradeTick(trade, { spot: 84433, liveOptionPrice: 314.1, now: 2000 });
  assert.equal(ticked.status, "OPEN");
  assert.equal(ticked.exitReason, null);
});

test("getAutoMockBlockStatus and estimateMockChargesRs report cooldowns, caps, and net after charges", () => {
  const closedWin = closeMockTradeManually(
    createMockTrade({
      signalKey: "W1", symbol: "NIFTY", expiry: "22-DEC-2026", side: "CE", strike: 25700,
      lotSize: 65, lots: 1, plan: samplePlan, now: 1000,
    }),
    { spot: 25750, liveOptionPrice: 210, reason: "TARGET_2", now: 2000 }
  );
  const charges = estimateMockChargesRs(closedWin);
  assert.ok(charges > 40 && charges < 120, `Expected realistic charges, got ${charges}`);

  const stats = computeMockStats([closedWin]);
  assert.equal(stats.estChargesRs, charges);
  assert.equal(stats.afterChargesPnlRs, Math.round((stats.netPnlRs - charges) * 100) / 100);

  const cooldownStatus = getAutoMockBlockStatus([closedWin], { now: 2 * 60_000 });
  assert.equal(cooldownStatus.blocked, true);
  assert.equal(cooldownStatus.reason, "COOLDOWN");
  assert.match(cooldownStatus.label, /Cooldown: 4m left/);

  const readyStatus = getAutoMockBlockStatus([closedWin], { now: 6 * 60_000 });
  assert.equal(readyStatus.blocked, false);
});

test("evaluateMockTradeTick locks breakeven at 65% of T1 and exits with BREAKEVEN_TRAIL on reversal", () => {
  const trade = createMockTrade({
    signalKey: "NIFTY|29-DEC-2026|PE|25300",
    symbol: "NIFTY",
    expiry: "29-DEC-2026",
    side: "PE",
    strike: 25300,
    lotSize: 65,
    lots: 1,
    plan: {
      entrySpot: 25273,
      entryOptionPrice: 56.5,
      spotStop: 25290,
      spotTgt1: 25250,
      spotTgt2: 25230,
      optStop: 49,
      optTgt1: 68,
      optTgt2: 74,
    },
    now: 1000,
  });

  // Below 65% trigger (56.5 + 11.5 * 0.65 = 63.98): stays unlocked
  const belowBe = evaluateMockTradeTick(trade, { spot: 25265, liveOptionPrice: 63.0, now: 2000 });
  assert.equal(belowBe.beLocked, false);
  assert.equal(belowBe.trailingStop, null);

  // At MFE ₹65.3 (>= ₹63.98): locks SL to entry ₹56.5
  const beLocked = evaluateMockTradeTick(belowBe, { spot: 25260, liveOptionPrice: 65.3, now: 3000 });
  assert.equal(beLocked.status, "OPEN");
  assert.equal(beLocked.beLocked, true);
  assert.equal(beLocked.t1Hit, false);
  assert.equal(beLocked.trailingStop, 56.5);

  // Pullback to entry ₹56.5 closes with BREAKEVEN_TRAIL instead of hitting SL ₹49
  const beExit = evaluateMockTradeTick(beLocked, { spot: 25273, liveOptionPrice: 56.5, now: 4000 });
  assert.equal(beExit.status, "CLOSED");
  assert.equal(beExit.exitReason, "BREAKEVEN_TRAIL");
  assert.equal(beExit.pnlPts, 0);
  assert.equal(beExit.pnlRs, 0);

  // If trade continues to T1 after BE lock, trailingStop upgrades to +60% profit lock
  const t1Hit = evaluateMockTradeTick(beLocked, { spot: 25248, liveOptionPrice: 68.5, now: 4000 });
  assert.equal(t1Hit.status, "OPEN");
  assert.equal(t1Hit.t1Hit, true);
  assert.equal(t1Hit.trailingStop, 63.4); // 56.5 + (68 - 56.5) * 0.6 = 63.4
});

test("overridePause keeps losses intact while resuming auto-mock after 3 consecutive losses", () => {
  const threeLosses = [1, 2, 3].map((i) =>
    closeMockTradeManually(
      createMockTrade({
        signalKey: `O${i}`, symbol: "NIFTY", expiry: "29-DEC-2026", side: "PE", strike: 25300 + i * 50,
        lotSize: 65, lots: 1, plan: samplePlan, now: i * 1000,
      }),
      { spot: 25300, liveOptionPrice: 192, reason: "STOP_LOSS", now: i * 1000 + 500 }
    )
  );

  // Without override: paused
  assert.equal(getAutoMockBlockStatus(threeLosses, { now: 30 * 60_000 }).reason, "CONSECUTIVE_LOSSES");
  assert.equal(canAutoEnterMockTrade(threeLosses, "NIFTY|29-DEC-2026|PE|25250", null, { now: 30 * 60_000, strength: 65 }), false);

  // With override: resumed (still respects normal 15m STOP_LOSS cooldown, but ignores 3-loss/2-loss/daily-cap pauses)
  assert.equal(getAutoMockBlockStatus(threeLosses, { now: 5 * 60_000, overridePause: true }).reason, "COOLDOWN");
  assert.equal(getAutoMockBlockStatus(threeLosses, { now: 30 * 60_000, overridePause: true }).blocked, false);
  assert.equal(
    canAutoEnterMockTrade(threeLosses, "NIFTY|29-DEC-2026|PE|25250", null, {
      now: 30 * 60_000,
      strength: 65,
      overridePause: true,
    }),
    true
  );
});
