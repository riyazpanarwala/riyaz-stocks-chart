// Pure helpers for 1-click Shoonya live order preparation and position management
import { isPlausibleOptionPrice } from "./mockTrading.js";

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
 * Evaluates an open live Shoonya position tick-by-tick.
 * Returns { position, action } where action is null | { type: "TRAIL_SL", ... } | { type: "EXIT", reason }.
 */
export function evaluateLivePositionTick(position, { spot = 0, liveOptionPrice = 0, now = Date.now() }) {
  if (!position || position.status !== "OPEN") {
    return { position, action: null };
  }

  const maxHoldMs = 40 * 60_000;
  const elapsedMs = now - position.entryTime;
  const validLive = isPlausibleOptionPrice(liveOptionPrice, position.entryPrice, spot);

  const prevMax = position.maxPrice ?? position.entryPrice;
  const prevMin = position.minPrice ?? position.entryPrice;
  const maxPrice = validLive ? Math.max(prevMax, liveOptionPrice) : prevMax;
  const minPrice = validLive ? Math.min(prevMin, liveOptionPrice) : prevMin;

  let t1Hit = Boolean(position.t1Hit);
  let t1HitAt = position.t1HitAt ?? null;
  let trailingStop = position.trailingStop ?? null;
  let action = null;

  // Check T1 hit -> activate Breakeven Trail
  if (!t1Hit && validLive && liveOptionPrice >= position.optTgt1) {
    t1Hit = true;
    t1HitAt = now;
    const beStop = roundTick(Math.max(position.optStop, position.entryPrice));
    trailingStop = beStop;
    const slPair = buildSlLimitPair(beStop);
    action = {
      type: "TRAIL_SL",
      newStop: beStop,
      trgprc: slPair.trgprc,
      prc: slPair.prc,
    };
  }

  // Check Target 2
  if (validLive && liveOptionPrice >= position.optTgt2) {
    action = { type: "EXIT", reason: "TARGET_2" };
  } else if (t1Hit && trailingStop != null && validLive && liveOptionPrice <= trailingStop) {
    action = { type: "EXIT", reason: "BREAKEVEN_TRAIL" };
  } else if (elapsedMs >= maxHoldMs) {
    action = { type: "EXIT", reason: "TIME_STOP" };
  }

  const changed =
    maxPrice !== prevMax ||
    minPrice !== prevMin ||
    t1Hit !== Boolean(position.t1Hit) ||
    trailingStop !== (position.trailingStop ?? null);

  const nextPosition = changed
    ? { ...position, maxPrice, minPrice, t1Hit, t1HitAt, trailingStop }
    : position;

  return { position: nextPosition, action };
}
