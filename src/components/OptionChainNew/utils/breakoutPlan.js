// Pure helper functions for locking BreakoutActionCard entry, stop, and target levels
// when a signal triggers so they remain constant while the signal is active.
import { liquidQuote } from "./tradeRules.js";

export const DEFAULT_MAX_CAPITAL_PER_LOT = 10_000;

/**
 * Selects the recommended option strike: defaults to 1-strike ITM (Delta ~0.62),
 * and steps down to ATM (Delta ~0.50) when 1-ITM lot cost exceeds maxCapitalPerLot.
 */
export function selectRecommendedOption({
  rows = [],
  atm = 0,
  pitch = 50,
  isBull = false,
  isBear = false,
  activeBreakout = null,
  lotSize = 1,
  maxCapitalPerLot = DEFAULT_MAX_CAPITAL_PER_LOT,
}) {
  if (!rows?.length || (!isBull && !isBear)) return null;

  const side = isBull ? "CE" : "PE";
  const itm1Strike = isBull
    ? (activeBreakout?.strike ? activeBreakout.strike - pitch : atm - pitch)
    : (activeBreakout?.strike ? activeBreakout.strike + pitch : atm + pitch);
  const safeLot = lotSize > 0 ? lotSize : 1;

  const readCandidate = (strike, estDelta, strikeTag) => {
    const row = rows.find((r) => r.strikePrice === strike) ?? null;
    const leg = row?.[side] ?? null;
    const quote = liquidQuote(leg);
    const ltp = leg?.lastPrice ?? 0;
    const ask = quote.ask ?? 0;
    const entryOptionPrice = ltp > 0 ? ltp : ask;
    const valid = Boolean(row && entryOptionPrice > 0);
    return {
      strike,
      side,
      row,
      leg,
      quote,
      ltp,
      ask,
      entryOptionPrice,
      estDelta,
      strikeTag,
      lotCost: Math.round(entryOptionPrice * safeLot),
      valid,
      cappedToAtm: false,
    };
  };

  const itm1 = readCandidate(itm1Strike, 0.62, "1-ITM");
  const overBudget =
    maxCapitalPerLot > 0 && itm1.valid && itm1.entryOptionPrice * safeLot > maxCapitalPerLot;

  if (itm1.valid && !overBudget) {
    return itm1;
  }

  if (atm > 0 && atm !== itm1Strike) {
    const atmCandidate = readCandidate(atm, 0.5, "ATM");
    if (atmCandidate.valid) {
      return { ...atmCandidate, cappedToAtm: overBudget };
    }
  }

  return itm1.valid ? itm1 : null;
}

export function buildBreakoutPlan({
  signalKey,
  isBull,
  spot,
  pitch,
  ltp = 0,
  ask = 0,
  estDelta = 0.75,
  now = Date.now(),
}) {
  const entryOptionPrice = ltp > 0 ? ltp : (ask > 0 ? ask : 0);
  const spotRisk = Math.round(pitch * 0.45);
  const spotStop = isBull ? Math.round(spot - spotRisk) : Math.round(spot + spotRisk);
  const spotTgt1 = isBull ? Math.round(spot + spotRisk * 1.5) : Math.round(spot - spotRisk * 1.5);
  const spotTgt2 = isBull ? Math.round(spot + spotRisk * 2.2) : Math.round(spot - spotRisk * 2.2);

  const optStop = Math.max(1, Math.round(entryOptionPrice - spotRisk * estDelta));
  const optTgt1 = Math.round(entryOptionPrice + (spotRisk * 1.5) * estDelta);
  const optTgt2 = Math.round(entryOptionPrice + (spotRisk * 2.2) * estDelta);

  return {
    key: signalKey,
    entrySpot: spot,
    entryOptionPrice,
    spotRisk,
    spotStop,
    spotTgt1,
    spotTgt2,
    optStop,
    optTgt1,
    optTgt2,
    estDelta,
    lockedAt: now,
  };
}

export function resolveLockedPlan(prevPlan, params) {
  if (!params?.hasAction || !params?.signalKey) return null;
  if (prevPlan && prevPlan.key === params.signalKey) return prevPlan;
  return buildBreakoutPlan(params);
}

export function computeLivePnl({ entryOptionPrice, liveOptionPrice, lotSize = 1 }) {
  if (!(entryOptionPrice > 0) || !(liveOptionPrice > 0)) return null;
  const pnlPts = Math.round((liveOptionPrice - entryOptionPrice) * 100) / 100;
  const pnlRs = Math.round(pnlPts * (lotSize > 0 ? lotSize : 1) * 100) / 100;
  return { pnlPts, pnlRs };
}
