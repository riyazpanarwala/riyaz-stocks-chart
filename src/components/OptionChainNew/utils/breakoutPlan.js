// Pure helper functions for locking BreakoutActionCard entry, stop, and target levels
// when a signal triggers so they remain constant while the signal is active.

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
