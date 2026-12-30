import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLiveOrderDraft,
  buildSlLimitPair,
  evaluateLivePositionTick,
  getShoonyaExchange,
} from "../../src/components/OptionChainNew/utils/shoonyaLiveOrder.js";

test("getShoonyaExchange maps index, BSE, and MCX instruments correctly", () => {
  assert.equal(getShoonyaExchange({ symbol: "NIFTY", type: "index" }), "NFO");
  assert.equal(getShoonyaExchange({ symbol: "SENSEX", type: "index" }), "BFO");
  assert.equal(getShoonyaExchange({ symbol: "BANKEX", type: "index" }), "BFO");
  assert.equal(getShoonyaExchange({ symbol: "CRUDEOIL", type: "commodity" }), "MCX");
});

test("buildLiveOrderDraft computes qty, rounded limit price, and SL-LMT pair", () => {
  const draft = buildLiveOrderDraft({
    selection: {
      ask: 145.3,
      entryOptionPrice: 145.3,
      leg: { tradingSymbol: "NIFTY15DEC26P25700" },
    },
    plan: {
      entryOptionPrice: 145.3,
      optStop: 131,
      optTgt1: 166,
      optTgt2: 176,
    },
    instrument: { symbol: "NIFTY", type: "index", lot: 65 },
    lots: 2,
    orderType: "LMT",
    product: "M",
  });

  assert.equal(draft.exch, "NFO");
  assert.equal(draft.tsym, "NIFTY15DEC26P25700");
  assert.equal(draft.qty, 130);
  assert.equal(draft.prc, 145.8);
  assert.equal(draft.slTriggerPrice, 131);
  assert.equal(draft.slLimitPrice, 129.5);
});

test("evaluateLivePositionTick follows the shared progressive trailing ladder and T2 signal trail", () => {
  const basePos = {
    id: "ORD1",
    side: "CE",
    entryTime: 1000,
    entryPrice: 145,
    optStop: 131,
    optTgt1: 166,
    optTgt2: 176,
    slReducedStep: 0,
    beLocked: false,
    preT1Locked: false,
    t1Hit: false,
    t1HitAt: null,
    t2Hit: false,
    t2HitAt: null,
    trailingStop: null,
    maxPrice: 145,
    minPrice: 145,
    status: "OPEN",
  };

  // T1 gain = 21, risk = 14
  // 30% of T1 (151.3): SL tightens to -0.75R = 145 - 10.5 = 134.5
  const step1 = evaluateLivePositionTick(basePos, { spot: 25610, liveOptionPrice: 151.5, now: 10_000 });
  assert.equal(step1.position.slReducedStep, 1);
  assert.equal(step1.position.trailingStop, 134.5);
  assert.equal(step1.action.type, "TRAIL_SL");
  assert.equal(step1.action.label, "SL -0.75R");

  // 50% of T1 (155.5): SL tightens to -0.50R = 145 - 7 = 138.0
  const step2 = evaluateLivePositionTick(step1.position, { spot: 25612, liveOptionPrice: 156.0, now: 20_000 });
  assert.equal(step2.position.slReducedStep, 2);
  assert.equal(step2.position.trailingStop, 138);
  assert.equal(step2.action.type, "TRAIL_SL");
  assert.equal(step2.action.label, "SL -0.5R");

  // Hit T1 -> TRAIL_SL to +60% of T1 gain (145 + 21 * 0.6 = 157.6)
  const t1Res = evaluateLivePositionTick(step2.position, { spot: 25620, liveOptionPrice: 167, now: 60_000 });
  assert.equal(t1Res.position.t1Hit, true);
  assert.equal(t1Res.position.trailingStop, 157.6);
  assert.equal(t1Res.action.type, "TRAIL_SL");
  assert.equal(t1Res.action.label, "T1 Lock (+60%)");
  assert.deepEqual(buildSlLimitPair(157.6), { trgprc: 157.6, prc: 156.1 });

  // Pullback below 157.6 -> EXIT PROFIT_LOCK_TRAIL
  const lockExit = evaluateLivePositionTick(t1Res.position, { spot: 25615, liveOptionPrice: 157.0, now: 120_000 });
  assert.equal(lockExit.action.type, "EXIT");
  assert.equal(lockExit.action.reason, "PROFIT_LOCK_TRAIL");

  // Hit T2 without sameDirectionSignal -> EXIT TARGET_2
  const t2Exit = evaluateLivePositionTick(t1Res.position, { spot: 25600, liveOptionPrice: 177, now: 120_000 });
  assert.equal(t2Exit.action.type, "EXIT");
  assert.equal(t2Exit.action.reason, "TARGET_2");

  // Hit T2 with sameDirectionSignal -> enters T2 trail (T2 gain = 31, floor = 145 + 24.8 = 169.8)
  const t2Trail = evaluateLivePositionTick(t1Res.position, {
    spot: 25600,
    liveOptionPrice: 176,
    now: 120_000,
    sameDirectionSignal: true,
  });
  assert.equal(t2Trail.position.t2Hit, true);
  assert.equal(t2Trail.position.trailingStop, 169.8);
  assert.equal(t2Trail.action.type, "TRAIL_SL");
  assert.equal(t2Trail.action.label, "T2 Trail");

  // Tiny rise (+0.5 pts, less than minTrailStepPts=2) does NOT spam TRAIL_SL
  const tinyTick = evaluateLivePositionTick(t2Trail.position, {
    spot: 25602,
    liveOptionPrice: 176.5,
    now: 130_000,
    sameDirectionSignal: true,
  });
  assert.equal(tinyTick.action, null);
  assert.equal(tinyTick.position.trailingStop, 169.8);

  // Larger rise to 185 (trail = 185 - 6.2 = 178.8, +9 pts above 169.8) emits TRAIL_SL
  const bigTick = evaluateLivePositionTick(tinyTick.position, {
    spot: 25620,
    liveOptionPrice: 185,
    now: 140_000,
    sameDirectionSignal: true,
  });
  assert.equal(bigTick.action.type, "TRAIL_SL");
  assert.equal(bigTick.position.trailingStop, 178.8);

  // Opposite signal exits immediately
  const flipExit = evaluateLivePositionTick(bigTick.position, {
    spot: 25610,
    liveOptionPrice: 182,
    now: 150_000,
    oppositeSignal: true,
  });
  assert.equal(flipExit.action.type, "EXIT");
  assert.equal(flipExit.action.reason, "SIGNAL_FLIP_EXIT");

  // 40-minute time stop -> EXIT TIME_STOP
  const timeExit = evaluateLivePositionTick(basePos, { spot: 25640, liveOptionPrice: 150, now: 1000 + 40 * 60_000 });
  assert.equal(timeExit.action.type, "EXIT");
  assert.equal(timeExit.action.reason, "TIME_STOP");
});
