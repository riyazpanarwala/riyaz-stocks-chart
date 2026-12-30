// Pure helpers for 1-click Shoonya live order preparation and position management
import { evaluateMockTradeTick } from "./mockTrading.js";

export function roundTick(price, tick = 0.05) {
  if (!Number.isFinite(price) || price <= 0) return 0;
  return Math.round(Math.round(price / tick) * tick * 100) / 100;
}

export function getShoonyaExchange(instrument) {
  if (!instrument) return "NFO";
  if (instrument.type === "commodity") return "MCX";
  const sym = String(instrument.symbol || "").toUpperCase();
  if (sym === "SENSEX" || sym === "BANKEX") return "BFO";
  return "NFO";
}

export function buildSlLimitPair(triggerPrice, bufferPts = 1.5) {
  const trg = roundTick(Math.max(0.1, triggerPrice));
  const lmt = roundTick(Math.max(0.05, trg - bufferPts));
  return { trgprc: trg, prc: lmt };
}

export function buildLiveOrderDraft({
  selection,
  plan,
  instrument,
  lots = 1,
  orderType = "LMT",
  product = "M",
  slippagePts = 0.5,
}) {
  if (!selection || !plan) return null;
  const exch = getShoonyaExchange(instrument);
  const lotSize = instrument?.lot > 0 ? instrument.lot : 1;
  const safeLots = lots > 0 ? Math.floor(lots) : 1;
  const qty = lotSize * safeLots;
  const liveAsk = selection.ask > 0 ? selection.ask : selection.entryOptionPrice;
  const basePrice = liveAsk > 0 ? liveAsk : plan.entryOptionPrice;
  const limitPrice = roundTick(basePrice + slippagePts);
  const estimatedCost = Math.round(basePrice * qty);
  const slPair = buildSlLimitPair(plan.optStop);

  return {
    exch,
    tsym: selection.leg?.tradingSymbol || null,
    qty,
    lots: safeLots,
    lotSize,
    prd: product,
    prctyp: orderType,
    prc: orderType === "MKT" ? 0 : limitPrice,
    basePrice: roundTick(basePrice),
    estimatedCost,
    slTriggerPrice: slPair.trgprc,
    slLimitPrice: slPair.prc,
    optTgt1: plan.optTgt1,
    optTgt2: plan.optTgt2,
  };
}

/**
 * Evaluates an open live Shoonya position tick-by-tick using the same
 * trailing-stop ladder as mockTrading.js so mock and live stay in parity:
 *   30% of T1 -> -0.75R (REDUCED_SL_TRAIL)
 *   50% of T1 -> -0.50R (REDUCED_SL_TRAIL)
 *   65% of T1 -> breakeven (BREAKEVEN_TRAIL)
 *   80% of T1 -> +30% of T1 gain (PROFIT_LOCK_TRAIL)
 *   100% of T1 -> +60% of T1 gain (PROFIT_LOCK_TRAIL)
 *   100% of T2 (sameDirectionSignal) -> 80% floor, ratcheting 20% below maxPrice
 * Returns { position, action } where action is null | { type: "TRAIL_SL", ... } | { type: "EXIT", reason }.
 */
export function evaluateLivePositionTick(
  position,
  {
    spot = 0,
    liveOptionPrice = 0,
    now = Date.now(),
    sameDirectionSignal = false,
    oppositeSignal = false,
    minTrailStepPts = 2,
  },
) {
  if (!position || position.status !== "OPEN") {
    return { position, action: null };
  }

  const evalResult = evaluateMockTradeTick(
    { ...position, status: "OPEN" },
    {
      spot,
      liveOptionPrice,
      now,
      maxHoldMins: 40,
      sameDirectionSignal,
      oppositeSignal,
    },
  );

  const prevMax = position.maxPrice ?? position.entryPrice;
  const prevMin = position.minPrice ?? position.entryPrice;
  const prevStop = position.trailingStop ?? null;

  const baseState = {
    maxPrice: evalResult.maxPrice ?? prevMax,
    minPrice: evalResult.minPrice ?? prevMin,
    slReducedStep: evalResult.slReducedStep ?? 0,
    beLocked: Boolean(evalResult.beLocked),
    beLockedAt: evalResult.beLockedAt ?? null,
    preT1Locked: Boolean(evalResult.preT1Locked),
    preT1LockedAt: evalResult.preT1LockedAt ?? null,
    t1Hit: Boolean(evalResult.t1Hit),
    t1HitAt: evalResult.t1HitAt ?? null,
    t2Hit: Boolean(evalResult.t2Hit),
    t2HitAt: evalResult.t2HitAt ?? null,
  };

  if (evalResult.status === "CLOSED") {
    const reason = evalResult.exitReason === "TIME_STOP_40M" ? "TIME_STOP" : evalResult.exitReason;
    return {
      position: {
        ...position,
        ...baseState,
        trailingStop: evalResult.trailingStop ?? prevStop,
      },
      action: { type: "EXIT", reason },
    };
  }

  const candidateStop = evalResult.trailingStop != null ? roundTick(evalResult.trailingStop) : null;
  const milestoneAdvanced =
    baseState.slReducedStep > (position.slReducedStep ?? 0) ||
    baseState.beLocked !== Boolean(position.beLocked) ||
    baseState.preT1Locked !== Boolean(position.preT1Locked) ||
    baseState.t1Hit !== Boolean(position.t1Hit) ||
    baseState.t2Hit !== Boolean(position.t2Hit);

  // Throttle incremental ratchets past T2 by minTrailStepPts so broker SL modify isn't spammed
  const minDelta = milestoneAdvanced ? 0.05 : minTrailStepPts;
  const stopImproved =
    candidateStop != null && (prevStop == null || candidateStop >= roundTick(prevStop + minDelta));

  let action = null;
  let nextTrailingStop = prevStop;
  if (stopImproved) {
    nextTrailingStop = candidateStop;
    const slPair = buildSlLimitPair(candidateStop);
    const label = baseState.t2Hit
      ? "T2 Trail"
      : baseState.t1Hit
        ? "T1 Lock (+60%)"
        : baseState.preT1Locked
          ? "Pre-T1 Lock (+30%)"
          : baseState.beLocked
            ? "Breakeven"
            : baseState.slReducedStep === 2
              ? "SL -0.5R"
              : "SL -0.75R";
    action = {
      type: "TRAIL_SL",
      label,
      newStop: candidateStop,
      trgprc: slPair.trgprc,
      prc: slPair.prc,
    };
  }

  const changed =
    baseState.maxPrice !== prevMax ||
    baseState.minPrice !== prevMin ||
    baseState.slReducedStep !== (position.slReducedStep ?? 0) ||
    baseState.beLocked !== Boolean(position.beLocked) ||
    baseState.preT1Locked !== Boolean(position.preT1Locked) ||
    baseState.t1Hit !== Boolean(position.t1Hit) ||
    baseState.t2Hit !== Boolean(position.t2Hit) ||
    nextTrailingStop !== prevStop;

  const nextPosition = changed
    ? { ...position, ...baseState, trailingStop: nextTrailingStop }
    : position;

  return { position: nextPosition, action };
}
