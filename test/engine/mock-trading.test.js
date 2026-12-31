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
  assert.ok(xls.includes("Trail SL"));
  assert.ok(xls.includes("Trail Step"));
  assert.ok(xls.includes("T2 Hit"));

  const csv = buildCsvReport({ trades: [t1, t2] });
  assert.ok(csv.includes("NIFTY,12-DEC,24000,CE,50"));
  assert.ok(csv.includes("65%+ (High-Conviction)"));
  assert.ok(csv.includes("T1 Hit,T2 Hit,Trail SL,Trail Step"));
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

  // Below 30% trigger (56.5 + 11.5 * 0.30 = 59.95): stays at original SL with no trailingStop
  const belowStep1 = evaluateMockTradeTick(trade, { spot: 25270, liveOptionPrice: 59.5, now: 1500 });
  assert.equal(belowStep1.slReducedStep, 0);
  assert.equal(belowStep1.beLocked, false);
  assert.equal(belowStep1.trailingStop, null);

  // At 55% of T1 (63.0): risk narrowed to -0.50R (56.5 - 7.5 * 0.50 = 52.75), BE still unlocked
  const belowBe = evaluateMockTradeTick(belowStep1, { spot: 25265, liveOptionPrice: 63.0, now: 2000 });
  assert.equal(belowBe.slReducedStep, 2);
  assert.equal(belowBe.beLocked, false);
  assert.equal(belowBe.trailingStop, 52.75);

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

test("evaluateMockTradeTick locks +30% of T1 gain at 80% progress before T1 (SENSEX 82700 CE replay)", () => {
  const trade = createMockTrade({
    signalKey: "SENSEX|31-DEC-2026|CE|82700",
    symbol: "SENSEX",
    expiry: "31-DEC-2026",
    side: "CE",
    strike: 82700,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 82792,
      entryOptionPrice: 346.9,
      spotStop: 82740,
      spotTgt1: 82860,
      spotTgt2: 82900,
      optStop: 291,
      optTgt1: 393,
      optTgt2: 415,
    },
    now: 1000,
  });

  // At MFE ₹387.3 (87.6% of T1 gain 46.1): pre-T1 lock activates at 346.9 + 46.1 * 0.3 = 360.73
  const locked = evaluateMockTradeTick(trade, { spot: 82840, liveOptionPrice: 387.3, now: 2000 });
  assert.equal(locked.status, "OPEN");
  assert.equal(locked.beLocked, true);
  assert.equal(locked.preT1Locked, true);
  assert.equal(locked.t1Hit, false);
  assert.equal(locked.trailingStop, 360.73);

  // Pullback to ₹360.5 exits with PROFIT_LOCK_TRAIL instead of falling back to entry for a loss
  const exited = evaluateMockTradeTick(locked, { spot: 82827, liveOptionPrice: 360.5, now: 3000 });
  assert.equal(exited.status, "CLOSED");
  assert.equal(exited.exitReason, "PROFIT_LOCK_TRAIL");
  assert.equal(exited.pnlPts, 13.6);
  assert.equal(exited.pnlRs, 272);

  // If it continues to T1 after pre-T1 lock, trailingStop upgrades to +60% of T1 (346.9 + 46.1 * 0.6 = 374.56)
  const hitT1 = evaluateMockTradeTick(locked, { spot: 82862, liveOptionPrice: 393.5, now: 3000 });
  assert.equal(hitT1.status, "OPEN");
  assert.equal(hitT1.t1Hit, true);
  assert.equal(hitT1.trailingStop, 374.56);
});

test("evaluateMockTradeTick trails past T2 when sameDirectionSignal is active and exits on ratchet or signal flip", () => {
  const trade = createMockTrade({
    signalKey: "SENSEX|31-DEC-2026|PE|82000",
    symbol: "SENSEX",
    expiry: "31-DEC-2026",
    side: "PE",
    strike: 82000,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 81912,
      entryOptionPrice: 273.7,
      spotStop: 81960,
      spotTgt1: 81875,
      spotTgt2: 81850,
      optStop: 230,
      optTgt1: 311,
      optTgt2: 329,
    },
    now: 1000,
  });

  // T2 gain = 55.3, 80% floor = 317.94, 20% trail buffer = 11.06
  const atT2 = evaluateMockTradeTick(trade, {
    spot: 81850,
    liveOptionPrice: 329,
    now: 2000,
    sameDirectionSignal: true,
  });
  assert.equal(atT2.status, "OPEN");
  assert.equal(atT2.t2Hit, true);
  assert.equal(atT2.trailingStop, 317.94);

  // Rises to 413.2 -> stop ratchets to 413.2 - 11.06 = 402.14
  const atPeak = evaluateMockTradeTick(atT2, {
    spot: 81680,
    liveOptionPrice: 413.2,
    now: 3000,
    sameDirectionSignal: true,
  });
  assert.equal(atPeak.status, "OPEN");
  assert.equal(atPeak.trailingStop, 402.14);

  // Neutral signal does not loosen the ratcheted stop
  const neutralPullback = evaluateMockTradeTick(atPeak, {
    spot: 81690,
    liveOptionPrice: 405,
    now: 4000,
    sameDirectionSignal: false,
  });
  assert.equal(neutralPullback.status, "OPEN");
  assert.equal(neutralPullback.trailingStop, 402.14);

  // Pullback to 402 exits with T2_TRAIL_EXIT
  const trailExit = evaluateMockTradeTick(neutralPullback, {
    spot: 81695,
    liveOptionPrice: 402,
    now: 5000,
    sameDirectionSignal: false,
  });
  assert.equal(trailExit.status, "CLOSED");
  assert.equal(trailExit.exitReason, "T2_TRAIL_EXIT");
  assert.equal(trailExit.pnlPts, 128.3);
  assert.equal(trailExit.pnlRs, 2566);

  // Opposite signal exits immediately at market
  const flipExit = evaluateMockTradeTick(atPeak, {
    spot: 81690,
    liveOptionPrice: 408,
    now: 4000,
    oppositeSignal: true,
  });
  assert.equal(flipExit.status, "CLOSED");
  assert.equal(flipExit.exitReason, "SIGNAL_FLIP_EXIT");
  assert.equal(flipExit.pnlPts, 134.3);
});

test("evaluateMockTradeTick tightens SL to -0.75R at 30% and -0.50R at 50% of T1 (REDUCED_SL_TRAIL)", () => {
  const trade = createMockTrade({
    signalKey: "SENSEX|31-DEC-2026|CE|82700",
    symbol: "SENSEX",
    expiry: "31-DEC-2026",
    side: "CE",
    strike: 82700,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 82792,
      entryOptionPrice: 346.9,
      spotStop: 82740,
      spotTgt1: 82860,
      spotTgt2: 82900,
      optStop: 291,
      optTgt1: 393,
      optTgt2: 415,
    },
    now: 1000,
  });

  // T1 gain = 46.1, risk = 55.9
  // At 30% trigger (346.9 + 46.1 * 0.30 = 360.73): SL moves to 346.9 - 55.9 * 0.75 = 304.98
  const step1 = evaluateMockTradeTick(trade, { spot: 82815, liveOptionPrice: 361.0, now: 2000 });
  assert.equal(step1.status, "OPEN");
  assert.equal(step1.slReducedStep, 1);
  assert.equal(step1.beLocked, false);
  assert.equal(step1.trailingStop, 304.98);

  // Pullback to 304.5 exits with REDUCED_SL_TRAIL instead of waiting for full SL at 291
  const exitStep1 = evaluateMockTradeTick(step1, { spot: 82760, liveOptionPrice: 304.5, now: 3000 });
  assert.equal(exitStep1.status, "CLOSED");
  assert.equal(exitStep1.exitReason, "REDUCED_SL_TRAIL");
  assert.equal(exitStep1.pnlPts, -42.4);

  // At 50% trigger (346.9 + 46.1 * 0.50 = 369.95): SL moves to 346.9 - 55.9 * 0.50 = 318.95
  const step2 = evaluateMockTradeTick(step1, { spot: 82825, liveOptionPrice: 370.0, now: 3000 });
  assert.equal(step2.status, "OPEN");
  assert.equal(step2.slReducedStep, 2);
  assert.equal(step2.beLocked, false);
  assert.equal(step2.trailingStop, 318.95);

  // Pullback to 318.5 exits with REDUCED_SL_TRAIL (roughly half the full SL loss)
  const exitStep2 = evaluateMockTradeTick(step2, { spot: 82770, liveOptionPrice: 318.5, now: 4000 });
  assert.equal(exitStep2.status, "CLOSED");
  assert.equal(exitStep2.exitReason, "REDUCED_SL_TRAIL");
  assert.equal(exitStep2.pnlPts, -28.4);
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

test("BREAKEVEN_TRAIL with minor negative slippage is counted as breakeven and excluded from consecutiveLosses", () => {
  const beTrades = [1, 2, 3].map((i) =>
    closeMockTradeManually(
      createMockTrade({
        signalKey: `BE${i}`, symbol: "SENSEX", expiry: "31-DEC-2026", side: "PE", strike: 81700,
        lotSize: 20, lots: 1,
        plan: {
          entrySpot: 81583,
          entryOptionPrice: 243.7,
          spotStop: 81630,
          spotTgt1: 81520,
          spotTgt2: 81480,
          optStop: 195,
          optTgt1: 317,
          optTgt2: 352,
        },
        strength: 100,
        now: i * 1000,
      }),
      { spot: 81571, liveOptionPrice: 243.0, reason: "BREAKEVEN_TRAIL", now: i * 1000 + 500 }
    )
  );

  // Stats classify slipped BE exits as breakeven, not losses, while preserving exact P&L
  const stats = computeMockStats(beTrades);
  assert.equal(stats.wins, 0);
  assert.equal(stats.losses, 0);
  assert.equal(stats.breakeven, 3);
  assert.equal(stats.realizedPnlRs, -42);
  assert.equal(stats.byStrength.highConviction.losses, 0);

  // 3 slipped BE exits must NOT pause auto-mock for consecutive losses
  assert.equal(getAutoMockBlockStatus(beTrades, { now: 10 * 60_000 }).blocked, false);
  assert.equal(
    canAutoEnterMockTrade(beTrades, "SENSEX|31-DEC-2026|PE|81600", null, {
      now: 10 * 60_000,
      strength: 65,
    }),
    true
  );

  // A BE exit between two real STOP_LOSS exits neither increments nor breaks the real loss streak
  const makeStopLoss = (id, ts) =>
    closeMockTradeManually(
      createMockTrade({
        signalKey: id, symbol: "SENSEX", expiry: "31-DEC-2026", side: "PE", strike: 81700,
        lotSize: 20, lots: 1, plan: samplePlan, strength: 70, now: ts,
      }),
      { spot: 81630, liveOptionPrice: 185, reason: "STOP_LOSS", now: ts + 500 }
    );
  const mixed = [makeStopLoss("SL1", 1000), beTrades[1], makeStopLoss("SL2", 5000)];
  assert.equal(getAutoMockBlockStatus(mixed, { now: 16 * 60_000 }).reason, "COOLDOWN");
  assert.equal(getAutoMockBlockStatus(mixed, { now: 26 * 60_000, strength: 65 }).reason, "LOW_STRENGTH_AFTER_2_LOSSES");

  // Slipped negative BREAKEVEN_TRAIL stays in grossLossRs so profitFactor is never distorted to Infinity
  const smallWin = closeMockTradeManually(
    createMockTrade({
      signalKey: "WIN_PF", symbol: "SENSEX", expiry: "31-DEC-2026", side: "PE", strike: 81700,
      lotSize: 20, lots: 1, plan: samplePlan, strength: 70, now: 6000,
    }),
    { spot: 81500, liveOptionPrice: 200.5, reason: "TARGET_2", now: 7000 } // +₹10
  );
  const pfStats = computeMockStats([beTrades[0], smallWin]); // -₹14 + ₹10 = -₹4
  assert.equal(pfStats.losses, 0);
  assert.equal(pfStats.breakeven, 1);
  assert.equal(pfStats.wins, 1);
  assert.equal(pfStats.profitFactor, 0.71);
});

test("evaluateMockTradeTick never closes on the exact same entryTime tick (prevents 0-second STOP_LOSS)", () => {
  const trade = createMockTrade({
    signalKey: "Chart 5m|SENSEX|31-DEC-2026|CE|81900|2026-12-31T09:10:00Z",
    symbol: "SENSEX",
    expiry: "31-DEC-2026",
    side: "CE",
    strike: 81900,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 81972,
      entryOptionPrice: 102.9,
      spotStop: 81940,
      spotTgt1: 82040,
      spotTgt2: 82080,
      optStop: 82,
      optTgt1: 134,
      optTgt2: 149,
    },
    now: 5000,
  });

  // Same timestamp as entry: must remain OPEN on SL, while still allowing favorable ticks to arm locks
  const sameTick = evaluateMockTradeTick(trade, { spot: 81948, liveOptionPrice: 81.5, now: 5000 });
  assert.equal(sameTick.status, "OPEN");
  assert.equal(sameTick.exitReason, null);

  const sameTickFav = evaluateMockTradeTick(trade, { spot: 82010, liveOptionPrice: 125, now: 5000 });
  assert.equal(sameTickFav.status, "OPEN");
  assert.equal(sameTickFav.beLocked, true);
  assert.equal(sameTickFav.trailingStop, 102.9);

  // Subsequent tick: closes normally on STOP_LOSS
  const nextTick = evaluateMockTradeTick(trade, { spot: 81948, liveOptionPrice: 81.5, now: 6000 });
  assert.equal(nextTick.status, "CLOSED");
  assert.equal(nextTick.exitReason, "STOP_LOSS");
  assert.equal(nextTick.exitPrice, 81.5);
});

test("evaluateMockTradeTick trails in 2 steps between T1 and T2 (81900 PE & 81700 PE replays)", () => {
  const pe81900 = createMockTrade({
    signalKey: "V-Reversal|SENSEX|31-DEC-2026|PE|81900",
    symbol: "SENSEX",
    expiry: "31-DEC-2026",
    side: "PE",
    strike: 81900,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 81809,
      entryOptionPrice: 142.3,
      spotStop: 81850,
      spotTgt1: 81750,
      spotTgt2: 81720,
      optStop: 114,
      optTgt1: 184,
      optTgt2: 204,
    },
    now: 1000,
  });

  // At T1 (184): locks +60% of T1 gain (142.3 + 41.7 * 0.6 = 167.32)
  const atT1 = evaluateMockTradeTick(pe81900, { spot: 81750, liveOptionPrice: 184, now: 2000 });
  assert.equal(atT1.t1Hit, true);
  assert.equal(atT1.t1TrailStep, 0);
  assert.equal(atT1.trailingStop, 167.32);

  // At 40% T1->T2 (184 + 20 * 0.4 = 192): locks +85% of T1 gain (142.3 + 41.7 * 0.85 = 177.75)
  const step1 = evaluateMockTradeTick(atT1, { spot: 81740, liveOptionPrice: 192, now: 3000 });
  assert.equal(step1.t1TrailStep, 1);
  assert.equal(step1.trailingStop, 177.75);

  // At peak 203.8 (99% of T1->T2): Step 2 locks T1 (184.0)
  const step2 = evaluateMockTradeTick(step1, { spot: 81722, liveOptionPrice: 203.8, now: 4000 });
  assert.equal(step2.t1TrailStep, 2);
  assert.equal(step2.trailingStop, 184);

  // Pullback to 183.5 exits at PROFIT_LOCK_TRAIL near T1 (+824) instead of falling to 167.3 (+498)
  const exited = evaluateMockTradeTick(step2, { spot: 81763, liveOptionPrice: 183.5, now: 5000 });
  assert.equal(exited.status, "CLOSED");
  assert.equal(exited.exitReason, "PROFIT_LOCK_TRAIL");
  assert.equal(exited.pnlPts, 41.2);
  assert.equal(exited.pnlRs, 824);

  // Replay 81700 PE (T1 277, T2 307, peak 300.6 >= 299.5 step 2 trigger)
  const pe81700 = createMockTrade({
    signalKey: "Chart 5m|SENSEX|31-DEC-2026|PE|81700",
    symbol: "SENSEX",
    expiry: "31-DEC-2026",
    side: "PE",
    strike: 81700,
    lotSize: 20,
    lots: 1,
    plan: {
      entrySpot: 81648,
      entryOptionPrice: 212.7,
      spotStop: 81700,
      spotTgt1: 81570,
      spotTgt2: 81530,
      optStop: 170,
      optTgt1: 277,
      optTgt2: 307,
    },
    now: 1000,
  });

  const pe81700Peak = evaluateMockTradeTick(pe81700, { spot: 81540, liveOptionPrice: 300.6, now: 2000 });
  assert.equal(pe81700Peak.t1Hit, true);
  assert.equal(pe81700Peak.t1TrailStep, 2);
  assert.equal(pe81700Peak.trailingStop, 277);
});
