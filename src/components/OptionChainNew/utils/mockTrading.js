// Pure mock/paper trading engine and Excel (SpreadsheetML) EOD report generator
// for evaluating Option Chain signals on localhost without real broker orders.

export function getTradingDateKey(now = Date.now()) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(now));
    const y = parts.find((p) => p.type === "year")?.value ?? "1970";
    const m = parts.find((p) => p.type === "month")?.value ?? "01";
    const d = parts.find((p) => p.type === "day")?.value ?? "01";
    return `${y}-${m}-${d}`;
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}

export function formatIstTime(ts) {
  if (!Number.isFinite(ts)) return "—";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(11, 19);
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

export function isBreakevenExit(trade) {
  return Boolean(trade && trade.exitReason === "BREAKEVEN_TRAIL");
}

export const SL_STEP1_TRIGGER_RATIO = 0.30;
export const SL_STEP1_RISK_REMAINING = 0.75; // tighten SL from -1.0R to -0.75R
export const SL_STEP2_TRIGGER_RATIO = 0.50;
export const SL_STEP2_RISK_REMAINING = 0.50; // tighten SL from -0.75R to -0.50R
export const BREAKEVEN_TRIGGER_RATIO = 0.65;
export const PRE_T1_LOCK_TRIGGER_RATIO = 0.80;
export const PRE_T1_LOCK_RATIO = 0.30;
export const T1_TO_T2_STEP1_TRIGGER_RATIO = 0.40;
export const T1_TO_T2_STEP1_LOCK_RATIO = 0.85;
export const T1_TO_T2_STEP2_TRIGGER_RATIO = 0.75;
export const T1_TO_T2_STEP2_LOCK_RATIO = 1.00;
export const T2_FLOOR_LOCK_RATIO = 0.80;
export const T2_TRAIL_BUFFER_RATIO = 0.20;

export const DEFAULT_AUTO_LIMITS = {
  maxDailyAutoTrades: 10,
  maxConsecutiveLosses: 3,
  maxDailyLossRs: 2000,
  cooldownMs: 5 * 60_000,
  stopLossCooldownMs: 15 * 60_000,
  twoLossCooldownMs: 25 * 60_000,
  twoLossMinStrength: 75,
  manualExitCooldownMs: 0,
  maxSignalAgeMs: 60_000,
};

export function getAutoMockBlockStatus(trades = [], options = {}) {
  const {
    now = Date.now(),
    strength = null,
    overridePause = false,
    maxDailyAutoTrades = DEFAULT_AUTO_LIMITS.maxDailyAutoTrades,
    maxConsecutiveLosses = DEFAULT_AUTO_LIMITS.maxConsecutiveLosses,
    maxDailyLossRs = DEFAULT_AUTO_LIMITS.maxDailyLossRs,
    cooldownMs = DEFAULT_AUTO_LIMITS.cooldownMs,
    stopLossCooldownMs = DEFAULT_AUTO_LIMITS.stopLossCooldownMs,
    twoLossCooldownMs = DEFAULT_AUTO_LIMITS.twoLossCooldownMs,
    twoLossMinStrength = DEFAULT_AUTO_LIMITS.twoLossMinStrength,
    manualExitCooldownMs = DEFAULT_AUTO_LIMITS.manualExitCooldownMs,
  } = options;

  if (trades.some((t) => t.status === "OPEN")) {
    return { blocked: true, reason: "OPEN_POSITION", label: "Position open (1 max)", remainingMs: 0 };
  }
  if (trades.length >= maxDailyAutoTrades) {
    return { blocked: true, reason: "MAX_TRADES", label: `Daily cap (${maxDailyAutoTrades} trades) reached`, remainingMs: 0 };
  }

  const closed = trades
    .filter((t) => t.status === "CLOSED")
    .sort((a, b) => (b.exitTime ?? b.entryTime ?? 0) - (a.exitTime ?? a.entryTime ?? 0));

  if (closed.length > 0) {
    const realizedPnlRs = closed.reduce((sum, t) => sum + (t.pnlRs ?? 0), 0);
    if (!overridePause && maxDailyLossRs > 0 && realizedPnlRs <= -Math.abs(maxDailyLossRs)) {
      return { blocked: true, reason: "DAILY_LOSS_CAP", label: `Paused: -₹${Math.abs(maxDailyLossRs)} daily loss cap`, remainingMs: 0 };
    }

    let consecutiveLosses = 0;
    for (const t of closed) {
      if (isBreakevenExit(t)) continue;
      if ((t.pnlRs ?? 0) < 0) consecutiveLosses += 1;
      else break;
    }
    if (!overridePause && consecutiveLosses >= maxConsecutiveLosses) {
      return { blocked: true, reason: "CONSECUTIVE_LOSSES", label: `Paused: ${maxConsecutiveLosses} consecutive losses`, remainingMs: 0 };
    }

    const latest = closed[0];
    const baseWaitMs =
      latest.exitReason === "STOP_LOSS"
        ? stopLossCooldownMs
        : latest.exitReason === "MANUAL_EXIT"
          ? manualExitCooldownMs
          : cooldownMs;
    const waitMs = !overridePause && consecutiveLosses >= 2 ? Math.max(baseWaitMs, twoLossCooldownMs) : baseWaitMs;
    if (Number.isFinite(latest.exitTime) && now - latest.exitTime < waitMs) {
      const remainingMs = waitMs - (now - latest.exitTime);
      const mins = Math.max(1, Math.ceil(remainingMs / 60_000));
      return {
        blocked: true,
        reason: "COOLDOWN",
        label: `Cooldown: ${mins}m left${!overridePause && consecutiveLosses >= 2 ? " (2-loss)" : ""}`,
        remainingMs,
      };
    }

    if (!overridePause && consecutiveLosses >= 2 && Number.isFinite(Number(strength)) && Number(strength) < twoLossMinStrength) {
      return {
        blocked: true,
        reason: "LOW_STRENGTH_AFTER_2_LOSSES",
        label: `Waiting for ${twoLossMinStrength}%+ setup (2-loss guard)`,
        remainingMs: 0,
      };
    }
  }

  return { blocked: false, reason: null, label: "Ready", remainingMs: 0 };
}

export function estimateMockChargesRs(trade) {
  if (!trade || trade.status !== "CLOSED") return 0;
  const entry = Number(trade.entryPrice) || 0;
  const exit = Number(trade.exitPrice) || 0;
  const qty = Number(trade.qty) || 0;
  if (!(entry > 0) || !(exit > 0) || !(qty > 0)) return 0;
  // ~₹40 flat brokerage (₹20 buy + ₹20 sell) + ~0.12% statutory taxes/STT/exchange/GST/stamp
  const turnover = (entry + exit) * qty;
  return round2(40 + turnover * 0.0012);
}

export function canAutoEnterMockTrade(trades = [], signalKey, lastEnteredSignalKey = null, options = {}) {
  if (!signalKey) return false;
  if (trades.some((t) => t.status === "OPEN")) return false;
  if (lastEnteredSignalKey === signalKey) return false;

  const {
    now = Date.now(),
    signalFirstSeenAt = null,
    strength = null,
    overridePause = false,
    maxDailyAutoTrades = DEFAULT_AUTO_LIMITS.maxDailyAutoTrades,
    maxConsecutiveLosses = DEFAULT_AUTO_LIMITS.maxConsecutiveLosses,
    maxDailyLossRs = DEFAULT_AUTO_LIMITS.maxDailyLossRs,
    cooldownMs = DEFAULT_AUTO_LIMITS.cooldownMs,
    stopLossCooldownMs = DEFAULT_AUTO_LIMITS.stopLossCooldownMs,
    twoLossCooldownMs = DEFAULT_AUTO_LIMITS.twoLossCooldownMs,
    twoLossMinStrength = DEFAULT_AUTO_LIMITS.twoLossMinStrength,
    manualExitCooldownMs = DEFAULT_AUTO_LIMITS.manualExitCooldownMs,
    maxSignalAgeMs = DEFAULT_AUTO_LIMITS.maxSignalAgeMs,
  } = options;

  // Reject stale signals that were generated earlier (e.g., during cooldown) to avoid chasing late entries
  if (Number.isFinite(signalFirstSeenAt) && now - signalFirstSeenAt > maxSignalAgeMs) {
    return false;
  }

  if (trades.length >= maxDailyAutoTrades) return false;

  const closed = trades
    .filter((t) => t.status === "CLOSED")
    .sort((a, b) => (b.exitTime ?? b.entryTime ?? 0) - (a.exitTime ?? a.entryTime ?? 0));

  if (closed.length > 0) {
    const realizedPnlRs = closed.reduce((sum, t) => sum + (t.pnlRs ?? 0), 0);
    if (!overridePause && maxDailyLossRs > 0 && realizedPnlRs <= -Math.abs(maxDailyLossRs)) {
      return false;
    }

    let consecutiveLosses = 0;
    for (const t of closed) {
      if (isBreakevenExit(t)) continue;
      if ((t.pnlRs ?? 0) < 0) consecutiveLosses += 1;
      else break;
    }
    if (!overridePause && consecutiveLosses >= maxConsecutiveLosses) return false;

    // After 2 consecutive losses, require higher conviction (75%+) before taking a 3rd trade
    if (!overridePause && consecutiveLosses >= 2 && Number.isFinite(Number(strength)) && Number(strength) < twoLossMinStrength) {
      return false;
    }

    const latest = closed[0];
    const baseWaitMs =
      latest.exitReason === "STOP_LOSS"
        ? stopLossCooldownMs
        : latest.exitReason === "MANUAL_EXIT"
          ? manualExitCooldownMs
          : cooldownMs;
    const waitMs = !overridePause && consecutiveLosses >= 2 ? Math.max(baseWaitMs, twoLossCooldownMs) : baseWaitMs;
    if (Number.isFinite(latest.exitTime) && now - latest.exitTime < waitMs) {
      return false;
    }
  }

  return true;
}

export function createMockTrade({
  signalKey,
  symbol,
  expiry,
  side,
  strike,
  lotSize = 1,
  lots = 1,
  plan,
  strength = null,
  triggerTitle = "",
  now = Date.now(),
}) {
  const safeLot = lotSize > 0 ? lotSize : 1;
  const safeLots = lots > 0 ? Math.floor(lots) : 1;
  const qty = safeLot * safeLots;
  const entryPrice = round2(plan.entryOptionPrice);

  return {
    id: `${signalKey}|${now}`,
    signalKey,
    symbol,
    expiry: expiry ?? "Near",
    side,
    strike,
    lotSize: safeLot,
    lots: safeLots,
    qty,
    entryTime: now,
    entrySpot: plan.entrySpot,
    entryPrice,
    spotStop: plan.spotStop,
    spotTgt1: plan.spotTgt1,
    spotTgt2: plan.spotTgt2,
    optStop: plan.optStop,
    optTgt1: plan.optTgt1,
    optTgt2: plan.optTgt2,
    strength,
    triggerTitle,
    beLocked: false,
    beLockedAt: null,
    slReducedStep: 0,
    preT1Locked: false,
    preT1LockedAt: null,
    t1Hit: false,
    t1HitAt: null,
    t1TrailStep: 0,
    t2Hit: false,
    t2HitAt: null,
    trailingStop: null,
    maxPrice: entryPrice,
    minPrice: entryPrice,
    status: "OPEN",
    exitTime: null,
    exitSpot: null,
    exitPrice: null,
    exitReason: null,
    pnlPts: 0,
    pnlRs: 0,
  };
}

export function closeMockTradeManually(trade, { spot = null, liveOptionPrice = 0, reason = "MANUAL_EXIT", now = Date.now() }) {
  if (!trade || trade.status !== "OPEN") return trade;
  const exitPrice = round2(liveOptionPrice > 0 ? liveOptionPrice : trade.entryPrice);
  const pnlPts = round2(exitPrice - trade.entryPrice);
  const pnlRs = round2(pnlPts * trade.qty);
  return {
    ...trade,
    status: "CLOSED",
    exitTime: now,
    exitSpot: spot ?? trade.entrySpot,
    exitPrice,
    exitReason: reason,
    pnlPts,
    pnlRs,
  };
}

export function isPlausibleOptionPrice(liveOptionPrice, entryPrice, spot = 0) {
  if (!(liveOptionPrice > 0) || !Number.isFinite(liveOptionPrice)) return false;
  // Reject spot-price leaks (e.g. 84589.1 on an option whose entry was ~311)
  if (spot > 0 && entryPrice > 0 && entryPrice < spot * 0.25 && liveOptionPrice >= spot * 0.5) {
    return false;
  }
  return true;
}

export function evaluateMockTradeTick(
  trade,
  {
    spot = 0,
    liveOptionPrice = 0,
    now = Date.now(),
    maxHoldMins = 40,
    sameDirectionSignal = false,
    oppositeSignal = false,
  }
) {
  if (!trade || trade.status !== "OPEN") return trade;
  const isEntryTick = Number.isFinite(trade.entryTime) && Number.isFinite(now) && now <= trade.entryTime;

  const isBull = trade.side === "CE";
  const hasOpt = isPlausibleOptionPrice(liveOptionPrice, trade.entryPrice, spot);
  const hasSpot = spot > 0;

  let next = trade;
  if (hasOpt) {
    const maxPrice = Math.max(trade.maxPrice ?? trade.entryPrice, liveOptionPrice);
    const minPrice = Math.min(trade.minPrice ?? trade.entryPrice, liveOptionPrice);
    if (maxPrice !== trade.maxPrice || minPrice !== trade.minPrice) {
      next = { ...next, maxPrice: round2(maxPrice), minPrice: round2(minPrice) };
    }
  }

  // Check progressive pre-T1 SL tightening:
  //   30% of T1 -> tighten SL to -0.75R (REDUCED_SL_TRAIL)
  //   50% of T1 -> tighten SL to -0.50R (REDUCED_SL_TRAIL)
  //   65% of T1 -> breakeven (BREAKEVEN_TRAIL)
  //   80% of T1 -> lock +30% of T1 gain (PROFIT_LOCK_TRAIL)
  if (hasOpt && !next.t1Hit && next.optTgt1 > next.entryPrice) {
    const t1Gain = next.optTgt1 - next.entryPrice;
    const riskPts = next.entryPrice > next.optStop ? next.entryPrice - next.optStop : 0;

    if (riskPts > 0) {
      const step1Trigger = round2(next.entryPrice + t1Gain * SL_STEP1_TRIGGER_RATIO);
      const step2Trigger = round2(next.entryPrice + t1Gain * SL_STEP2_TRIGGER_RATIO);

      if ((next.slReducedStep ?? 0) < 1 && liveOptionPrice >= step1Trigger) {
        const reducedSl1 = round2(next.entryPrice - riskPts * SL_STEP1_RISK_REMAINING);
        if (next.trailingStop == null || reducedSl1 > next.trailingStop) {
          next = {
            ...next,
            slReducedStep: 1,
            trailingStop: reducedSl1,
          };
        }
      }

      if ((next.slReducedStep ?? 0) < 2 && liveOptionPrice >= step2Trigger) {
        const reducedSl2 = round2(next.entryPrice - riskPts * SL_STEP2_RISK_REMAINING);
        if (next.trailingStop == null || reducedSl2 > next.trailingStop) {
          next = {
            ...next,
            slReducedStep: 2,
            trailingStop: reducedSl2,
          };
        }
      }
    }

    const beTrigger = round2(next.entryPrice + t1Gain * BREAKEVEN_TRIGGER_RATIO);
    const preT1Trigger = round2(next.entryPrice + t1Gain * PRE_T1_LOCK_TRIGGER_RATIO);

    if (!next.beLocked && liveOptionPrice >= beTrigger) {
      next = {
        ...next,
        beLocked: true,
        beLockedAt: now,
        trailingStop: next.trailingStop != null ? Math.max(next.trailingStop, next.entryPrice) : next.entryPrice,
      };
    }

    if (!next.preT1Locked && liveOptionPrice >= preT1Trigger) {
      const preT1Lock = round2(next.entryPrice + t1Gain * PRE_T1_LOCK_RATIO);
      if (next.trailingStop == null || preT1Lock > next.trailingStop) {
        next = {
          ...next,
          beLocked: true,
          beLockedAt: next.beLockedAt ?? now,
          preT1Locked: true,
          preT1LockedAt: now,
          trailingStop: preT1Lock,
        };
      }
    }
  }

  // Check Target 1 hit to activate profit-lock trailing stop (+60% of T1 gain)
  // Use live option price when available; fall back to spot only when option quote is unavailable
  if (!next.t1Hit) {
    const hitT1 = hasOpt
      ? liveOptionPrice >= next.optTgt1
      : (hasSpot && (isBull ? spot >= next.spotTgt1 : spot <= next.spotTgt1));
    if (hitT1) {
      const profitLock = next.optTgt1 > next.entryPrice
        ? round2(next.entryPrice + (next.optTgt1 - next.entryPrice) * 0.6)
        : next.entryPrice;
      next = {
        ...next,
        t1Hit: true,
        t1HitAt: now,
        t1TrailStep: next.t1TrailStep ?? 0,
        trailingStop: next.trailingStop != null ? Math.max(next.trailingStop, profitLock) : profitLock,
      };
    }
  }

  // Progressive post-T1 trailing between T1 and T2:
  //   40% of T1 -> T2 => lock +85% of T1 gain (T1 (+85%))
  //   75% of T1 -> T2 => lock 100% of T1 gain (T1 Lock)
  if (next.t1Hit && !next.t2Hit && hasOpt && next.optTgt2 > next.optTgt1 && next.optTgt1 > next.entryPrice) {
    const t1Gain = next.optTgt1 - next.entryPrice;
    const t1ToT2 = next.optTgt2 - next.optTgt1;
    const step1Trigger = round2(next.optTgt1 + t1ToT2 * T1_TO_T2_STEP1_TRIGGER_RATIO);
    const step2Trigger = round2(next.optTgt1 + t1ToT2 * T1_TO_T2_STEP2_TRIGGER_RATIO);

    if ((next.t1TrailStep ?? 0) < 1 && liveOptionPrice >= step1Trigger) {
      const lock1 = round2(next.entryPrice + t1Gain * T1_TO_T2_STEP1_LOCK_RATIO);
      next = {
        ...next,
        t1TrailStep: 1,
        trailingStop: next.trailingStop != null ? Math.max(next.trailingStop, lock1) : lock1,
      };
    }

    if ((next.t1TrailStep ?? 0) < 2 && liveOptionPrice >= step2Trigger) {
      const lock2 = round2(next.entryPrice + t1Gain * T1_TO_T2_STEP2_LOCK_RATIO);
      next = {
        ...next,
        t1TrailStep: 2,
        trailingStop: next.trailingStop != null ? Math.max(next.trailingStop, lock2) : lock2,
      };
    }
  }

  // 0. If already trailing past T2, ratchet stop upward monotonically (never loosen)
  if (next.t2Hit && hasOpt) {
    if (oppositeSignal) {
      return closeMockTradeManually(next, {
        spot,
        liveOptionPrice,
        reason: "SIGNAL_FLIP_EXIT",
        now,
      });
    }
    const t2Gain = Math.max(0, next.optTgt2 - next.entryPrice);
    const t2Floor = round2(next.entryPrice + t2Gain * T2_FLOOR_LOCK_RATIO);
    const trailBuffer = round2(t2Gain * T2_TRAIL_BUFFER_RATIO);
    const peakTrail = round2((next.maxPrice ?? liveOptionPrice) - trailBuffer);
    const ratchetedStop = round2(Math.max(next.trailingStop ?? t2Floor, t2Floor, peakTrail));
    if (ratchetedStop !== next.trailingStop) {
      next = { ...next, trailingStop: ratchetedStop };
    }
    if (liveOptionPrice <= next.trailingStop) {
      return closeMockTradeManually(next, {
        spot,
        liveOptionPrice,
        reason: "T2_TRAIL_EXIT",
        now,
      });
    }
    if (now - next.entryTime >= maxHoldMins * 60000) {
      return closeMockTradeManually(next, {
        spot,
        liveOptionPrice,
        reason: `TIME_STOP_${maxHoldMins}M`,
        now,
      });
    }
    return next;
  }

  // 1. Stop loss (or breakeven / profit-lock trailing stop if activated)
  if (!next.t1Hit) {
    if (hasOpt && next.trailingStop != null && (next.beLocked || (next.slReducedStep ?? 0) > 0)) {
      if (liveOptionPrice <= next.trailingStop) {
        const reason =
          next.preT1Locked || next.trailingStop > next.entryPrice
            ? "PROFIT_LOCK_TRAIL"
            : next.trailingStop < next.entryPrice
              ? "REDUCED_SL_TRAIL"
              : "BREAKEVEN_TRAIL";
        return closeMockTradeManually(next, {
          spot,
          liveOptionPrice,
          reason,
          now,
        });
      }
    } else {
      const hitSl = hasOpt
        ? liveOptionPrice <= next.optStop
        : (hasSpot && (isBull ? spot <= next.spotStop : spot >= next.spotStop));
      if (hitSl && !isEntryTick) {
        return closeMockTradeManually(next, {
          spot,
          liveOptionPrice: hasOpt ? liveOptionPrice : next.optStop,
          reason: "STOP_LOSS",
          now,
        });
      }
    }
  } else if (hasOpt && next.trailingStop != null && liveOptionPrice <= next.trailingStop) {
    return closeMockTradeManually(next, {
      spot,
      liveOptionPrice,
      reason: "PROFIT_LOCK_TRAIL",
      now,
    });
  }

  // 2. Target 2 hit — if signal still aligns in same direction, enter dynamic T2 trailing mode
  const hitT2 = hasOpt
    ? liveOptionPrice >= next.optTgt2
    : (hasSpot && (isBull ? spot >= next.spotTgt2 : spot <= next.spotTgt2));
  if (hitT2) {
    if (sameDirectionSignal && hasOpt && next.optTgt2 > next.entryPrice) {
      const t2Gain = next.optTgt2 - next.entryPrice;
      const t2Floor = round2(next.entryPrice + t2Gain * T2_FLOOR_LOCK_RATIO);
      const trailBuffer = round2(t2Gain * T2_TRAIL_BUFFER_RATIO);
      const peakTrail = round2((next.maxPrice ?? liveOptionPrice) - trailBuffer);
      const ratchetedStop = round2(Math.max(next.trailingStop ?? t2Floor, t2Floor, peakTrail));
      return {
        ...next,
        t1Hit: true,
        t1HitAt: next.t1HitAt ?? now,
        t2Hit: true,
        t2HitAt: now,
        trailingStop: ratchetedStop,
      };
    }
    return closeMockTradeManually(next, {
      spot,
      liveOptionPrice: hasOpt ? liveOptionPrice : next.optTgt2,
      reason: "TARGET_2",
      now,
    });
  }

  // 3. Max holding time stop (40 mins)
  if (now - next.entryTime >= maxHoldMins * 60000 && hasOpt) {
    return closeMockTradeManually(next, {
      spot,
      liveOptionPrice,
      reason: `TIME_STOP_${maxHoldMins}M`,
      now,
    });
  }

  return next;
}

export function getTrailStepLabel(trade) {
  if (!trade) return "";
  if (trade.t2Hit) return "T2 Open";
  if (trade.t1Hit) {
    if ((trade.t1TrailStep ?? 0) >= 2) return "T1 Lock";
    if ((trade.t1TrailStep ?? 0) === 1) return "T1 (+85%)";
    return "T1 (+60%)";
  }
  if (trade.preT1Locked) return "Pre-T1 (+30%)";
  if (trade.beLocked) return "BE";
  if ((trade.slReducedStep ?? 0) === 2) return "SL -0.5R";
  if ((trade.slReducedStep ?? 0) === 1) return "SL -0.75R";
  return "";
}

export function getTradeLivePnl(trade, liveOptionPrice = 0) {
  if (!trade) return { pnlPts: 0, pnlRs: 0 };
  if (trade.status === "CLOSED") {
    return { pnlPts: trade.pnlPts ?? 0, pnlRs: trade.pnlRs ?? 0 };
  }
  if (!(liveOptionPrice > 0)) return { pnlPts: 0, pnlRs: 0 };
  const pnlPts = round2(liveOptionPrice - trade.entryPrice);
  const pnlRs = round2(pnlPts * trade.qty);
  return { pnlPts, pnlRs };
}

export function getSignalBucket(strength) {
  if (!Number.isFinite(Number(strength))) return "Unknown";
  const s = Number(strength);
  if (s >= 65) return "65%+ (High-Conviction)";
  if (s >= 50) return "50-64% (Moderate)";
  return "<50% (Weak)";
}

export function computeMockStats(trades = [], livePricesById = {}) {
  let openCount = 0;
  let closedCount = 0;
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let t1HitCount = 0;
  let realizedPnlRs = 0;
  let unrealizedPnlRs = 0;
  let estChargesRs = 0;
  let grossWinRs = 0;
  let grossLossRs = 0;

  let equity = 0;
  let peak = 0;
  let maxDrawdownRs = 0;

  const emptyBucket = () => ({
    total: 0, closed: 0, wins: 0, losses: 0, winRatePct: 0, realizedPnlRs: 0, unrealizedPnlRs: 0, netPnlRs: 0,
  });
  const byStrength = {
    moderate: emptyBucket(),
    highConviction: emptyBucket(),
  };

  for (const t of trades) {
    if (t.t1Hit) t1HitCount += 1;
    const s = Number(t.strength);
    const bucket = Number.isFinite(s) && s >= 65
      ? byStrength.highConviction
      : Number.isFinite(s) && s >= 50
        ? byStrength.moderate
        : null;
    if (bucket) bucket.total += 1;

    if (t.status === "OPEN") {
      openCount += 1;
      const live = livePricesById[t.id] ?? 0;
      const unrl = getTradeLivePnl(t, live).pnlRs;
      unrealizedPnlRs += unrl;
      if (bucket) bucket.unrealizedPnlRs = round2(bucket.unrealizedPnlRs + unrl);
    } else {
      closedCount += 1;
      const pnl = t.pnlRs ?? 0;
      realizedPnlRs += pnl;
      estChargesRs += estimateMockChargesRs(t);
      if (bucket) {
        bucket.closed += 1;
        bucket.realizedPnlRs = round2(bucket.realizedPnlRs + pnl);
      }
      if (pnl > 0) {
        wins += 1;
        grossWinRs += pnl;
        if (bucket) bucket.wins += 1;
      } else if (pnl < 0) {
        // Keep slipped negative BREAKEVEN_TRAIL P&L in grossLossRs so profitFactor stays accurate
        grossLossRs += Math.abs(pnl);
        if (isBreakevenExit(t)) {
          breakeven += 1;
        } else {
          losses += 1;
          if (bucket) bucket.losses += 1;
        }
      } else {
        breakeven += 1;
      }
      equity += pnl;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDrawdownRs) maxDrawdownRs = dd;
    }
  }

  for (const b of [byStrength.moderate, byStrength.highConviction]) {
    b.winRatePct = b.closed > 0 ? round2((b.wins / b.closed) * 100) : 0;
    b.netPnlRs = round2(b.realizedPnlRs + b.unrealizedPnlRs);
  }

  const winRatePct = closedCount > 0 ? round2((wins / closedCount) * 100) : 0;
  const avgWinRs = wins > 0 ? round2(grossWinRs / wins) : 0;
  const avgLossRs = losses > 0 ? round2(grossLossRs / losses) : 0;
  const profitFactor = grossLossRs > 0 ? round2(grossWinRs / grossLossRs) : (grossWinRs > 0 ? Infinity : 0);

  return {
    totalTrades: trades.length,
    openCount,
    closedCount,
    wins,
    losses,
    breakeven,
    t1HitCount,
    winRatePct,
    realizedPnlRs: round2(realizedPnlRs),
    unrealizedPnlRs: round2(unrealizedPnlRs),
    netPnlRs: round2(realizedPnlRs + unrealizedPnlRs),
    estChargesRs: round2(estChargesRs),
    afterChargesPnlRs: round2(realizedPnlRs + unrealizedPnlRs - estChargesRs),
    avgWinRs,
    avgLossRs,
    profitFactor,
    maxDrawdownRs: round2(maxDrawdownRs),
    byStrength,
  };
}

function escapeXml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function xmlCell(value, type = "String", styleId = "Default") {
  const safeType = type === "Number" && Number.isFinite(Number(value)) ? "Number" : "String";
  const text = safeType === "Number" ? String(Number(value)) : escapeXml(value ?? "");
  return `<Cell ss:StyleID="${styleId}"><Data ss:Type="${safeType}">${text}</Data></Cell>`;
}

export function buildExcelXmlReport({ dateKey, trades = [], stats, livePricesById = {} }) {
  const s = stats ?? computeMockStats(trades, livePricesById);
  const summaryRows = [
    ["EOD Mock Trading Report", dateKey],
    ["Generated At (IST)", formatIstTime(Date.now())],
    ["Total Trades", s.totalTrades],
    ["Open Trades", s.openCount],
    ["Closed Trades", s.closedCount],
    ["Wins", s.wins],
    ["Losses", s.losses],
    ["Win Rate (%)", s.winRatePct],
    ["T1 Hit Count", s.t1HitCount],
    ["Realized P&L (INR)", s.realizedPnlRs],
    ["Unrealized P&L (INR)", s.unrealizedPnlRs],
    ["Net P&L (INR)", s.netPnlRs],
    ["Average Win (INR)", s.avgWinRs],
    ["Average Loss (INR)", s.avgLossRs],
    ["Profit Factor", Number.isFinite(s.profitFactor) ? s.profitFactor : "INF"],
    ["Max Drawdown (INR)", s.maxDrawdownRs],
  ];

  const summaryXml = summaryRows
    .map(([k, v], idx) => {
      const style = idx === 0 ? "Header" : "Default";
      const valType = typeof v === "number" ? "Number" : "String";
      const valStyle = idx === 0 ? "Header" : (k.includes("P&L") && typeof v === "number" ? (v >= 0 ? "Profit" : "Loss") : "Default");
      return `<Row>${xmlCell(k, "String", style)}${xmlCell(v, valType, valStyle)}</Row>`;
    })
    .join("\n      ");

  const mod = s.byStrength?.moderate ?? { total: 0, closed: 0, wins: 0, losses: 0, winRatePct: 0, netPnlRs: 0 };
  const high = s.byStrength?.highConviction ?? { total: 0, closed: 0, wins: 0, losses: 0, winRatePct: 0, netPnlRs: 0 };
  const breakdownHeader = `<Row>${["Signal Strength Bucket", "Trades", "Closed", "Wins", "Losses", "Win Rate (%)", "Net P&L (INR)"].map((h) => xmlCell(h, "String", "Header")).join("")}</Row>`;
  const breakdownRowsXml = [
    ["50-64% (Moderate)", mod],
    ["65%+ (High-Conviction)", high],
  ].map(([label, b]) => {
    const pnlStyle = b.netPnlRs > 0 ? "Profit" : b.netPnlRs < 0 ? "Loss" : "Default";
    return `<Row>${[
      xmlCell(label),
      xmlCell(b.total, "Number"),
      xmlCell(b.closed, "Number"),
      xmlCell(b.wins, "Number"),
      xmlCell(b.losses, "Number"),
      xmlCell(b.winRatePct, "Number"),
      xmlCell(b.netPnlRs, "Number", pnlStyle),
    ].join("")}</Row>`;
  }).join("\n      ");

  const headers = [
    "#", "Symbol", "Expiry", "Strike", "Side", "Qty",
    "Entry Time", "Entry Spot", "Entry Price", "Option SL", "Target 1", "Target 2",
    "T1 Hit", "T2 Hit", "Trail SL", "Trail Step", "Exit Time", "Exit Spot", "Exit Price", "Exit Reason",
    "Max Price (MFE)", "Min Price (MAE)", "P&L (Pts)", "P&L (INR)",
    "Strength %", "Signal Bucket", "Trigger", "Status",
  ];

  const headerXml = `<Row>${headers.map((h) => xmlCell(h, "String", "Header")).join("")}</Row>`;

  const tradeRowsXml = trades.map((t, idx) => {
    const live = livePricesById[t.id] ?? 0;
    const { pnlPts, pnlRs } = getTradeLivePnl(t, live);
    const pnlStyle = pnlRs > 0 ? "Profit" : pnlRs < 0 ? "Loss" : "Default";
    const trailLabel = getTrailStepLabel(t);
    const cells = [
      xmlCell(idx + 1, "Number"),
      xmlCell(t.symbol),
      xmlCell(t.expiry),
      xmlCell(t.strike, "Number"),
      xmlCell(t.side),
      xmlCell(t.qty, "Number"),
      xmlCell(formatIstTime(t.entryTime)),
      xmlCell(t.entrySpot, "Number"),
      xmlCell(t.entryPrice, "Number"),
      xmlCell(t.optStop, "Number"),
      xmlCell(t.optTgt1, "Number"),
      xmlCell(t.optTgt2, "Number"),
      xmlCell(t.t1Hit ? "YES" : "NO"),
      xmlCell(t.t2Hit ? "YES" : "NO"),
      xmlCell(t.trailingStop ?? "—", t.trailingStop != null ? "Number" : "String"),
      xmlCell(trailLabel || "—"),
      xmlCell(t.exitTime ? formatIstTime(t.exitTime) : "—"),
      xmlCell(t.exitSpot ?? "—", t.exitSpot != null ? "Number" : "String"),
      xmlCell(t.exitPrice ?? (live > 0 ? live : "—"), (t.exitPrice ?? live) > 0 ? "Number" : "String"),
      xmlCell(t.exitReason ?? "OPEN"),
      xmlCell(t.maxPrice ?? t.entryPrice, "Number"),
      xmlCell(t.minPrice ?? t.entryPrice, "Number"),
      xmlCell(pnlPts, "Number", pnlStyle),
      xmlCell(pnlRs, "Number", pnlStyle),
      xmlCell(t.strength ?? "—", t.strength != null ? "Number" : "String"),
      xmlCell(getSignalBucket(t.strength)),
      xmlCell(t.triggerTitle ?? ""),
      xmlCell(t.status),
    ];
    return `<Row>${cells.join("")}</Row>`;
  }).join("\n      ");

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Default"><Font ss:Size="10"/></Style>
    <Style ss:ID="Header"><Font ss:Bold="1" ss:Size="10" ss:Color="#FFFFFF"/><Interior ss:Color="#1F2937" ss:Pattern="Solid"/></Style>
    <Style ss:ID="Profit"><Font ss:Bold="1" ss:Color="#15803D"/></Style>
    <Style ss:ID="Loss"><Font ss:Bold="1" ss:Color="#B91C1C"/></Style>
  </Styles>
  <Worksheet ss:Name="Summary">
    <Table>
      <Column ss:Width="170"/>
      <Column ss:Width="130"/>
      ${summaryXml}
      <Row/>
      ${breakdownHeader}
      ${breakdownRowsXml}
    </Table>
  </Worksheet>
  <Worksheet ss:Name="Trade Log">
    <Table>
      ${headerXml}
      ${tradeRowsXml}
    </Table>
  </Worksheet>
</Workbook>`;
}

export function buildCsvReport({ trades = [], livePricesById = {} }) {
  const esc = (v) => {
    const str = String(v ?? "");
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const headers = [
    "#", "Symbol", "Expiry", "Strike", "Side", "Qty",
    "Entry Time", "Entry Spot", "Entry Price", "Option SL", "Target 1", "Target 2",
    "T1 Hit", "T2 Hit", "Trail SL", "Trail Step", "Exit Time", "Exit Spot", "Exit Price", "Exit Reason",
    "Max Price (MFE)", "Min Price (MAE)", "P&L (Pts)", "P&L (INR)",
    "Strength %", "Signal Bucket", "Trigger", "Status",
  ];
  const rows = trades.map((t, idx) => {
    const live = livePricesById[t.id] ?? 0;
    const { pnlPts, pnlRs } = getTradeLivePnl(t, live);
    const trailLabel = getTrailStepLabel(t);
    return [
      idx + 1, t.symbol, t.expiry, t.strike, t.side, t.qty,
      formatIstTime(t.entryTime), t.entrySpot, t.entryPrice, t.optStop, t.optTgt1, t.optTgt2,
      t.t1Hit ? "YES" : "NO", t.t2Hit ? "YES" : "NO", t.trailingStop ?? "", trailLabel,
      t.exitTime ? formatIstTime(t.exitTime) : "", t.exitSpot ?? "",
      t.exitPrice ?? (live > 0 ? live : ""), t.exitReason ?? "OPEN",
      t.maxPrice ?? t.entryPrice, t.minPrice ?? t.entryPrice, pnlPts, pnlRs,
      t.strength ?? "", getSignalBucket(t.strength), t.triggerTitle ?? "", t.status,
    ].map(esc).join(",");
  });
  return [headers.map(esc).join(","), ...rows].join("\n");
}
