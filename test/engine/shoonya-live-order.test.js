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

test("evaluateLivePositionTick emits TRAIL_SL at T1 and EXIT at T2 / BREAKEVEN_TRAIL / TIME_STOP", () => {
  const basePos = {
    id: "ORD1",
    entryTime: 1000,
    entryPrice: 145,
    optStop: 131,
    optTgt1: 166,
    optTgt2: 176,
    t1Hit: false,
    t1HitAt: null,
    trailingStop: null,
    maxPrice: 145,
    minPrice: 145,
    status: "OPEN",
  };

  // Hit T1 -> TRAIL_SL to breakeven (145)
  const t1Res = evaluateLivePositionTick(basePos, { spot: 25620, liveOptionPrice: 167, now: 60_000 });
  assert.equal(t1Res.position.t1Hit, true);
  assert.equal(t1Res.position.trailingStop, 145);
  assert.equal(t1Res.action.type, "TRAIL_SL");
  assert.deepEqual(buildSlLimitPair(145), { trgprc: 145, prc: 143.5 });

  // Pullback to breakeven -> EXIT BREAKEVEN_TRAIL
  const beExit = evaluateLivePositionTick(t1Res.position, { spot: 25645, liveOptionPrice: 144.8, now: 120_000 });
  assert.equal(beExit.action.type, "EXIT");
  assert.equal(beExit.action.reason, "BREAKEVEN_TRAIL");

  // Hit T2 -> EXIT TARGET_2
  const t2Exit = evaluateLivePositionTick(t1Res.position, { spot: 25600, liveOptionPrice: 177, now: 120_000 });
  assert.equal(t2Exit.action.type, "EXIT");
  assert.equal(t2Exit.action.reason, "TARGET_2");

  // 40-minute time stop -> EXIT TIME_STOP
  const timeExit = evaluateLivePositionTick(basePos, { spot: 25640, liveOptionPrice: 150, now: 1000 + 40 * 60_000 });
  assert.equal(timeExit.action.type, "EXIT");
  assert.equal(timeExit.action.reason, "TIME_STOP");
});
