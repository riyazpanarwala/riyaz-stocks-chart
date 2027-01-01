// Pure multi-leg strategy mock trading engine for Option Chain.
// Supports BUY and SELL option legs (e.g. Bull Call Spread, Bear Put Spread,
// Straddles, Iron Condor, or custom spreads) with realistic bid/ask or LTP fills,
// live MTM P&L, MFE/MAE tracking, optional strategy-level SL/Target, and CSV export.

import { formatIstTime, getTradingDateKey } from "./mockTrading.js";

function round2(n) {
  return Math.round(n * 100) / 100;
}

export const MULTI_LEG_PRESETS = Object.freeze([
  { id: "bull-call", label: "Bull Call Spread" },
  { id: "bear-put", label: "Bear Put Spread" },
  { id: "long-straddle", label: "Long Straddle" },
  { id: "short-straddle", label: "Short Straddle" },
  { id: "iron-condor", label: "Iron Condor" },
]);

export function getPresetLabel(preset) {
  const found = MULTI_LEG_PRESETS.find((p) => p.id === preset);
  return found ? found.label : "Custom Strategy";
}

export function buildPresetLegs(preset, strikes = [], atmIdx = 0) {
  if (!strikes.length) return [];
  const at = (offset) => strikes[Math.max(0, Math.min(strikes.length - 1, atmIdx + offset))];
  const make = (action, side, offset, lots = 1) => ({
    id: `${action}-${side}-${offset}-${Math.random().toString(36).slice(2, 7)}`,
    action,
    side,
    strike: at(offset),
    lots,
  });

  switch (preset) {
    case "bull-call":
      return [make("BUY", "CE", 0), make("SELL", "CE", 2)];
    case "bear-put":
      return [make("BUY", "PE", 0), make("SELL", "PE", -2)];
    case "long-straddle":
      return [make("BUY", "CE", 0), make("BUY", "PE", 0)];
    case "short-straddle":
      return [make("SELL", "CE", 0), make("SELL", "PE", 0)];
    case "iron-condor":
      return [
        make("SELL", "CE", 2),
        make("BUY", "CE", 4),
        make("SELL", "PE", -2),
        make("BUY", "PE", -4),
      ];
    default:
      return [make("BUY", "CE", 0), make("SELL", "CE", 2)];
  }
}

export function getLegQuote(rows = [], strike, side) {
  const row = rows.find((r) => r.strikePrice === strike);
  const opt = row?.[side];
  const ltp = Number.isFinite(opt?.lastPrice) && opt.lastPrice > 0 ? opt.lastPrice : 0;
  const bid = Number.isFinite(opt?.bidprice) && opt.bidprice > 0 ? opt.bidprice : 0;
  const ask = Number.isFinite(opt?.askPrice) && opt.askPrice > 0 ? opt.askPrice : 0;
  return { ltp, bid, ask };
}

/**
 * Returns execution price for entering or exiting a leg.
 * - fillMode "ltp": always uses lastPrice (if > 0)
 * - fillMode "bidask" (default):
 *   - entering BUY  -> ask (fallback ltp)
 *   - entering SELL -> bid (fallback ltp)
 *   - exiting BUY   -> bid (fallback ltp)
 *   - exiting SELL  -> ask (fallback ltp)
 */
export function resolveLegPrice(quote, action, { phase = "entry", fillMode = "bidask" } = {}) {
  const { ltp = 0, bid = 0, ask = 0 } = quote || {};
  if (fillMode === "ltp") return round2(ltp);
  const isBuyOrder = phase === "entry" ? action === "BUY" : action === "SELL";
  const preferred = isBuyOrder ? ask : bid;
  return round2(preferred > 0 ? preferred : ltp);
}

export function computeLegPnl(leg, currentPrice, lotSize) {
  if (!leg || !(currentPrice > 0)) return { pnlPts: 0, pnlRs: 0 };
  const entry = Number(leg.entryPrice) || 0;
  const safeLots = Math.max(1, Number(leg.lots) || 1);
  const safeLotSize = Math.max(1, Number(lotSize) || 1);
  const qty = Number(leg.qty) > 0 ? Number(leg.qty) : safeLots * safeLotSize;
  const pnlPts = leg.action === "SELL" ? entry - currentPrice : currentPrice - entry;
  return {
    pnlPts: round2(pnlPts),
    pnlRs: round2(pnlPts * qty),
  };
}

export function legExpiryPnl(leg, expirySpot, premium, lotSize) {
  const intrinsic = leg.side === "CE"
    ? Math.max(0, expirySpot - leg.strike)
    : Math.max(0, leg.strike - expirySpot);
  const perUnit = leg.action === "BUY" ? intrinsic - premium : premium - intrinsic;
  return perUnit * Math.max(1, Number(leg.lots) || 1) * Math.max(1, Number(lotSize) || 1);
}

export function summarizeStrategyPayoff(legs = [], rows = [], strikes = [], spot = 0, lotSize = 1, fillMode = "bidask") {
  if (!legs.length || !strikes.length) return null;
  const resolvedLegs = legs.map((l) => {
    const quote = getLegQuote(rows, l.strike, l.side);
    const price = resolveLegPrice(quote, l.action, { phase: "entry", fillMode });
    return { ...l, quote, premium: price };
  });

  const minStrike = Math.min(...resolvedLegs.map((l) => l.strike), strikes[0]);
  const maxStrike = Math.max(...resolvedLegs.map((l) => l.strike), strikes.at(-1));
  const step = strikes.length >= 2 ? strikes[1] - strikes[0] : Math.max(50, Math.round(spot * 0.005) || 50);
  const pad = Math.max(step * 6, (maxStrike - minStrike) * 0.35);
  const low = Math.max(0, Math.floor((minStrike - pad) / step) * step);
  const high = Math.ceil((maxStrike + pad) / step) * step;

  const sampleSet = new Set();
  const points = 80;
  const inc = (high - low) / points || 1;
  for (let i = 0; i <= points; i += 1) {
    sampleSet.add(Math.round(low + i * inc));
  }
  for (const l of resolvedLegs) sampleSet.add(l.strike);

  const sampleSpots = Array.from(sampleSet).sort((a, b) => a - b);
  const series = sampleSpots.map((s) => ({
    spot: s,
    pnl: Math.round(resolvedLegs.reduce((sum, l) => sum + legExpiryPnl(l, s, l.premium, lotSize), 0)),
  }));

  const highSlope = resolvedLegs.reduce((sum, l) => {
    if (l.side !== "CE") return sum;
    return sum + (l.action === "BUY" ? 1 : -1) * l.lots * lotSize;
  }, 0);

  const netPutSlopeAtZero = resolvedLegs.reduce((sum, l) => {
    if (l.side !== "PE") return sum;
    return sum + (l.action === "SELL" ? -1 : 1) * l.lots * lotSize;
  }, 0);
  const hasUncoveredShortPut = netPutSlopeAtZero < 0;

  // Include spot = 0 and all strikes when computing global finite bounds
  // so unhedged puts report their true expiry extreme at spot = 0.
  const boundSpots = new Set([0, ...sampleSpots, ...resolvedLegs.map((l) => l.strike)]);
  const boundPnls = Array.from(boundSpots).map((s) =>
    Math.round(resolvedLegs.reduce((sum, l) => sum + legExpiryPnl(l, s, l.premium, lotSize), 0)),
  );
  const maxVal = Math.max(...boundPnls);
  const minVal = Math.min(...boundPnls);
  const unlimitedProfit = highSlope > 0;
  const unlimitedLoss = highSlope < 0;

  const breakevens = [];
  for (let i = 1; i < series.length; i += 1) {
    const prev = series[i - 1];
    const cur = series[i];
    if ((prev.pnl < 0 && cur.pnl >= 0) || (prev.pnl > 0 && cur.pnl <= 0)) {
      const ratio = Math.abs(prev.pnl) / (Math.abs(prev.pnl) + Math.abs(cur.pnl) || 1);
      breakevens.push(Math.round(prev.spot + ratio * (cur.spot - prev.spot)));
    }
  }

  const netCashflowRs = round2(
    resolvedLegs.reduce(
      (sum, l) => sum + (l.action === "BUY" ? -1 : 1) * l.premium * l.lots * lotSize,
      0,
    ),
  );

  const rrNum = !unlimitedProfit && !unlimitedLoss && minVal < 0 ? maxVal / Math.abs(minVal) : null;

  return {
    resolvedLegs,
    maxProfitRs: unlimitedProfit ? null : maxVal,
    maxLossRs: unlimitedLoss ? null : minVal,
    unlimitedProfit,
    unlimitedLoss,
    hasUncoveredShortPut,
    breakevens,
    rrNum,
    netCashflowRs,
    missingLegPrice: resolvedLegs.some((l) => !(l.premium > 0)),
  };
}

export function suggestStrategyRisk(preview, preset = "custom") {
  if (!preview) return { slRs: null, targetRs: null, ruleLabel: "" };

  const round50 = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.max(50, Math.round(n / 50) * 50);
  };

  const maxProfit = Number.isFinite(preview.maxProfitRs) && preview.maxProfitRs > 0 ? preview.maxProfitRs : null;
  const maxLossAbs = Number.isFinite(preview.maxLossRs) && preview.maxLossRs < 0 ? Math.abs(preview.maxLossRs) : null;
  const netCredit = preview.netCashflowRs > 0 ? preview.netCashflowRs : 0;
  const netDebit = preview.netCashflowRs < 0 ? Math.abs(preview.netCashflowRs) : 0;

  if (preset === "bull-call" || preset === "bear-put") {
    if (maxProfit && maxLossAbs) {
      return {
        slRs: round50(maxLossAbs * 0.5),
        targetRs: round50(maxProfit * 0.6),
        ruleLabel: "SL 50% of Max Loss · Tgt 60% of Max Profit",
      };
    }
  }

  if (preset === "iron-condor") {
    if (maxProfit && maxLossAbs) {
      const slBase = netCredit > 0 ? Math.min(netCredit * 1.5, maxLossAbs * 0.75) : maxLossAbs * 0.5;
      return {
        slRs: round50(slBase),
        targetRs: round50(maxProfit * 0.5),
        ruleLabel: "SL 1.5× Credit (max 75% loss) · Tgt 50% of Max Profit",
      };
    }
  }

  if (preset === "long-straddle" && netDebit > 0) {
    return {
      slRs: round50(netDebit * 0.35),
      targetRs: round50(netDebit * 0.6),
      ruleLabel: "SL 35% of Net Debit · Tgt 60% of Net Debit",
    };
  }

  if (preset === "short-straddle" && netCredit > 0) {
    return {
      slRs: round50(netCredit * 1.0),
      targetRs: round50(netCredit * 0.4),
      ruleLabel: "SL 1.0× Credit · Tgt 40% of Credit",
    };
  }

  // Custom / fallback logic
  if (maxProfit && maxLossAbs && !preview.hasUncoveredShortPut) {
    return {
      slRs: round50(maxLossAbs * 0.5),
      targetRs: round50(maxProfit * 0.6),
      ruleLabel: "SL 50% of Max Loss · Tgt 60% of Max Profit",
    };
  }
  if (netCredit > 0) {
    return {
      slRs: round50(netCredit * 1.0),
      targetRs: round50(netCredit * 0.5),
      ruleLabel: "SL 1.0× Credit · Tgt 50% of Credit",
    };
  }
  if (netDebit > 0) {
    return {
      slRs: round50(netDebit * 0.4),
      targetRs: round50(netDebit * 0.6),
      ruleLabel: "SL 40% of Debit · Tgt 60% of Debit",
    };
  }

  return { slRs: null, targetRs: null, ruleLabel: "" };
}

export function getWorstLegSpreadPct(rows = [], legs = []) {
  let worst = null;
  for (const leg of legs) {
    const quote = getLegQuote(rows, leg.strike, leg.side);
    if (quote.bid > 0 && quote.ask >= quote.bid) {
      const mid = (quote.bid + quote.ask) / 2;
      const pct = mid > 0 ? ((quote.ask - quote.bid) / mid) * 100 : 0;
      if (worst == null || pct > worst) worst = pct;
    }
  }
  return worst != null ? round2(worst) : null;
}

/**
 * Evaluates live market conditions for auto-entering a multi-leg strategy mock trade.
 * Mirrors the Payoff tab's Live Conditions Checklist, adding strict signal/price gates
 * for automated entries.
 */
export function evaluateStrategyReadiness({
  preset = "bull-call",
  rows = [],
  legs = [],
  preview = null,
  spot = 0,
  straddleInfo = null,
  vix = null,
  marketOpen = false,
  quotesFresh = true,
  sig = null,
} = {}) {
  const checks = [];
  const regimeStatus = straddleInfo?.regime?.status || null;
  const vixVal = Number(vix?.value) || 0;
  const vixPct = Number(vix?.percentChange) || 0;

  if (!marketOpen) {
    checks.push({ level: "fail", label: "Market closed", detail: "Auto-entry only runs during live market hours." });
  } else {
    checks.push({ level: "pass", label: "Market live", detail: "Live option chain active." });
  }

  if (!quotesFresh) {
    checks.push({ level: "fail", label: "Stale quotes", detail: "Waiting for a fresh quote timestamp before auto-entry." });
  }

  if (!legs.length || preview?.missingLegPrice) {
    checks.push({ level: "fail", label: "Missing leg prices", detail: "All strategy legs need live prices > 0." });
  } else {
    checks.push({ level: "pass", label: "Prices valid", detail: "All legs have live quotes." });
  }

  if (preset === "bull-call" || preset === "bear-put") {
    const wantBull = preset === "bull-call";
    const expectedSig = wantBull ? "BUY CALL" : "BUY PUT";
    const soldLeg = legs.find((l) => l.action === "SELL");
    const wallOk = soldLeg && spot > 0
      ? (wantBull ? soldLeg.strike > spot : soldLeg.strike < spot)
      : false;

    if (sig?.rawSignal === expectedSig && !sig?.isLatched) {
      checks.push({ level: "pass", label: `Signal: ${expectedSig}`, detail: "Matches live directional signal." });
    } else if (sig?.rawSignal === expectedSig && sig?.isLatched) {
      checks.push({ level: "warn", label: `Signal latched`, detail: `Waiting for fresh ${expectedSig} trigger.` });
    } else {
      checks.push({ level: "fail", label: `Need ${expectedSig}`, detail: `Current signal is ${sig?.rawSignal || "WAIT"}.` });
    }

    const rr = preview?.rrNum;
    if (rr != null) {
      if (rr >= 1.5) {
        checks.push({ level: "pass", label: `Good R:R (1 : ${rr.toFixed(2)})`, detail: "Reward comfortably exceeds risk." });
      } else if (rr >= 1.0) {
        checks.push({ level: "warn", label: `Moderate R:R (1 : ${rr.toFixed(2)})`, detail: "R:R below 1:1.5 preferred threshold." });
      } else {
        checks.push({ level: "fail", label: `Weak R:R (1 : ${rr.toFixed(2)})`, detail: "Max profit is less than max loss." });
      }
    }

    checks.push({
      level: wallOk ? "pass" : "fail",
      label: wallOk ? "Sold strike beyond spot" : "Spot past sold strike",
      detail: wallOk ? "Spot has room toward the short strike." : "Spot has already crossed the short leg.",
    });
  } else if (preset === "long-straddle") {
    if (regimeStatus === "EXPANDING") {
      checks.push({ level: "pass", label: "Volatility Expanding", detail: "Straddle premium is rising." });
    } else if (regimeStatus === "DECAYING") {
      checks.push({ level: "fail", label: "Theta Crush active", detail: "Avoid buying straddle in decay." });
    } else {
      checks.push({ level: "fail", label: "No vol expansion", detail: "Waiting for EXPANDING straddle regime." });
    }

    if (vixVal > 0) {
      if (vixPct >= 5) {
        checks.push({ level: "fail", label: `VIX spiked (+${vixPct.toFixed(1)}%)`, detail: "Risk of IV crush." });
      } else if (vixVal <= 15) {
        checks.push({ level: "pass", label: `Calm VIX (${vixVal.toFixed(2)})`, detail: "Favorable entry IV." });
      } else {
        checks.push({ level: "warn", label: `Elevated VIX (${vixVal.toFixed(2)})`, detail: "Needs a bigger move." });
      }
    }
  } else if (preset === "iron-condor" || preset === "short-straddle") {
    if (regimeStatus === "DECAYING") {
      checks.push({ level: "pass", label: "Theta Crush active", detail: "Favorable for selling premium." });
    } else if (regimeStatus === "EXPANDING") {
      checks.push({ level: "fail", label: "Volatility Expanding", detail: "Avoid selling into expansion." });
    } else {
      checks.push({ level: "warn", label: "Premium Balanced", detail: "Prefer DECAYING regime for short vol." });
    }

    if (vixVal > 0) {
      if (vixPct >= 5) {
        checks.push({ level: "fail", label: `VIX jumping (+${vixPct.toFixed(1)}%)`, detail: "Avoid selling during IV spike." });
      } else {
        checks.push({ level: "pass", label: `Stable VIX (${vixVal.toFixed(2)})`, detail: "No sharp IV spike." });
      }
    }
  }

  const worstSpreadPct = getWorstLegSpreadPct(rows, legs);
  if (worstSpreadPct != null) {
    if (worstSpreadPct <= 0.5) {
      checks.push({ level: "pass", label: `Tight spread (${worstSpreadPct.toFixed(2)}%)`, detail: "Low slippage." });
    } else if (worstSpreadPct <= 1.5) {
      checks.push({ level: "warn", label: `Moderate spread (${worstSpreadPct.toFixed(2)}%)`, detail: "Acceptable slippage." });
    } else {
      checks.push({ level: "fail", label: `Wide spread (${worstSpreadPct.toFixed(2)}%)`, detail: "Illiquid leg — skipping auto-entry." });
    }
  }

  const fails = checks.filter((c) => c.level === "fail").length;
  const warns = checks.filter((c) => c.level === "warn").length;
  const verdict = fails > 0 ? "AVOID" : warns > 0 ? "CAUTION" : "FAVORABLE";
  const canAutoEnter = fails === 0 && warns === 0;

  return {
    verdict,
    canAutoEnter,
    checks,
    firstBlocker: checks.find((c) => c.level === "fail")?.label || checks.find((c) => c.level === "warn")?.label || null,
  };
}

export function canAutoEnterMultiLeg(trades = [], { symbol, expiry, preset, cooldownMs = 30 * 60_000, now = Date.now() } = {}) {
  const sameKey = (t) => t.symbol === symbol && t.expiry === expiry && t.preset === preset;

  if (trades.some((t) => t.status === "OPEN" && sameKey(t))) {
    return { allowed: false, reason: "OPEN_EXISTS", label: `Already have an open ${getPresetLabel(preset)}` };
  }

  const recent = trades
    .filter((t) => sameKey(t) && t.isAuto)
    .sort((a, b) => (b.entryTime ?? 0) - (a.entryTime ?? 0))[0];

  if (recent && Number.isFinite(recent.entryTime) && now - recent.entryTime < cooldownMs) {
    const mins = Math.max(1, Math.ceil((cooldownMs - (now - recent.entryTime)) / 60_000));
    return { allowed: false, reason: "COOLDOWN", label: `Cooldown: ${mins}m left` };
  }

  return { allowed: true, reason: null, label: "Ready" };
}

export function createMultiLegTrade({
  name,
  preset = "custom",
  symbol,
  expiry,
  lotSize = 1,
  spot = 0,
  legs = [],
  rows = [],
  fillMode = "bidask",
  slRs = null,
  targetRs = null,
  note = "",
  isAuto = false,
  now = Date.now(),
}) {
  const safeLotSize = Math.max(1, Number(lotSize) || 1);
  const normalizedLegs = legs.map((leg, idx) => {
    const lots = Math.max(1, Math.floor(Number(leg.lots) || 1));
    const qty = lots * safeLotSize;
    const quote = getLegQuote(rows, leg.strike, leg.side);
    const providedEntry = Number(leg.entryPrice);
    const entryPrice = Number.isFinite(providedEntry) && providedEntry > 0
      ? round2(providedEntry)
      : resolveLegPrice(quote, leg.action, { phase: "entry", fillMode });

    return {
      id: leg.id || `${leg.action}-${leg.side}-${leg.strike}-${idx}`,
      action: leg.action === "SELL" ? "SELL" : "BUY",
      side: leg.side === "PE" ? "PE" : "CE",
      strike: Number(leg.strike),
      lots,
      qty,
      entryPrice,
      entryLtp: round2(quote.ltp || entryPrice),
      exitPrice: null,
      pnlPts: 0,
      pnlRs: 0,
    };
  });

  // Positive = Net Credit received, Negative = Net Debit paid
  const netEntryCashflowRs = round2(
    normalizedLegs.reduce(
      (sum, l) => sum + (l.action === "SELL" ? 1 : -1) * l.entryPrice * l.qty,
      0,
    ),
  );

  const safeSl = Number.isFinite(Number(slRs)) && Number(slRs) > 0 ? round2(Number(slRs)) : null;
  const safeTarget = Number.isFinite(Number(targetRs)) && Number(targetRs) > 0 ? round2(Number(targetRs)) : null;

  return {
    id: `ml-${symbol || "SYM"}-${preset}-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name: (name || "").trim() || getPresetLabel(preset),
    preset,
    symbol: symbol || "NIFTY",
    expiry: expiry || "Near",
    lotSize: safeLotSize,
    fillMode: fillMode === "ltp" ? "ltp" : "bidask",
    dateKey: getTradingDateKey(now),
    entryTime: now,
    entrySpot: round2(Number(spot) || 0),
    legs: normalizedLegs,
    netEntryCashflowRs,
    slRs: safeSl,
    targetRs: safeTarget,
    note: String(note || "").trim(),
    isAuto: Boolean(isAuto),
    status: "OPEN",
    maxPnlRs: 0,
    minPnlRs: 0,
    exitTime: null,
    exitSpot: null,
    exitReason: null,
    pnlRs: 0,
  };
}

export function getMultiLegLiveMetrics(trade, rows = []) {
  if (!trade) return { pnlRs: 0, legDetails: [], missingQuote: false };

  if (trade.status === "CLOSED") {
    return {
      pnlRs: round2(trade.pnlRs || 0),
      legDetails: trade.legs.map((l) => ({
        ...l,
        currentPrice: l.exitPrice ?? l.entryPrice,
        pnlPts: l.pnlPts ?? 0,
        pnlRs: l.pnlRs ?? 0,
      })),
      missingQuote: false,
    };
  }

  let totalPnlRs = 0;
  let missingQuote = false;
  const legDetails = trade.legs.map((l) => {
    const quote = getLegQuote(rows, l.strike, l.side);
    const live = resolveLegPrice(quote, l.action, { phase: "exit", fillMode: trade.fillMode || "bidask" });
    if (!(live > 0)) {
      missingQuote = true;
      return {
        ...l,
        currentPrice: 0,
        pnlPts: 0,
        pnlRs: 0,
      };
    }
    const { pnlPts, pnlRs } = computeLegPnl(l, live, trade.lotSize);
    totalPnlRs += pnlRs;
    return {
      ...l,
      currentPrice: live,
      pnlPts,
      pnlRs,
    };
  });

  return {
    pnlRs: round2(totalPnlRs),
    legDetails,
    missingQuote,
  };
}

export function closeMultiLegTrade(trade, { rows = [], spot = null, reason = "MANUAL_EXIT", now = Date.now() } = {}) {
  if (!trade || trade.status !== "OPEN") return trade;
  const metrics = getMultiLegLiveMetrics(trade, rows);
  if (metrics.missingQuote) return trade;

  let totalPnlRs = 0;
  const closedLegs = metrics.legDetails.map((l) => {
    const exitPrice = l.currentPrice;
    const { pnlPts, pnlRs } = computeLegPnl(l, exitPrice, trade.lotSize);
    totalPnlRs += pnlRs;
    return {
      id: l.id,
      action: l.action,
      side: l.side,
      strike: l.strike,
      lots: l.lots,
      qty: l.qty,
      entryPrice: l.entryPrice,
      entryLtp: l.entryLtp,
      exitPrice: round2(exitPrice),
      pnlPts,
      pnlRs,
    };
  });

  const finalPnlRs = round2(totalPnlRs);
  return {
    ...trade,
    status: "CLOSED",
    legs: closedLegs,
    exitTime: now,
    exitSpot: spot != null && spot > 0 ? round2(spot) : trade.entrySpot,
    exitReason: reason,
    pnlRs: finalPnlRs,
    maxPnlRs: round2(Math.max(trade.maxPnlRs ?? 0, finalPnlRs)),
    minPnlRs: round2(Math.min(trade.minPnlRs ?? 0, finalPnlRs)),
  };
}

export function evaluateMultiLegTick(trade, { rows = [], spot = 0, now = Date.now() } = {}) {
  if (!trade || trade.status !== "OPEN" || !rows.length) return trade;

  const metrics = getMultiLegLiveMetrics(trade, rows);
  if (metrics.missingQuote) return trade;

  const pnlRs = metrics.pnlRs;
  const nextMax = round2(Math.max(trade.maxPnlRs ?? 0, pnlRs));
  const nextMin = round2(Math.min(trade.minPnlRs ?? 0, pnlRs));

  if (trade.targetRs != null && trade.targetRs > 0 && pnlRs >= trade.targetRs) {
    return closeMultiLegTrade(
      { ...trade, maxPnlRs: nextMax, minPnlRs: nextMin },
      { rows, spot, reason: "TARGET_HIT", now },
    );
  }

  if (trade.slRs != null && trade.slRs > 0 && pnlRs <= -Math.abs(trade.slRs)) {
    return closeMultiLegTrade(
      { ...trade, maxPnlRs: nextMax, minPnlRs: nextMin },
      { rows, spot, reason: "STOP_LOSS_HIT", now },
    );
  }

  if (nextMax !== trade.maxPnlRs || nextMin !== trade.minPnlRs) {
    return { ...trade, maxPnlRs: nextMax, minPnlRs: nextMin };
  }
  return trade;
}

export function computeMultiLegStats(trades = [], liveMetricsById = {}) {
  let openCount = 0;
  let incompleteOpenCount = 0;
  let closedCount = 0;
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let realizedPnlRs = 0;
  let unrealizedPnlRs = 0;
  let grossWinRs = 0;
  let grossLossRs = 0;
  let equity = 0;
  let peak = 0;
  let maxDrawdownRs = 0;

  const closedSorted = [...trades]
    .filter((t) => t.status === "CLOSED")
    .sort((a, b) => (a.exitTime ?? a.entryTime ?? 0) - (b.exitTime ?? b.entryTime ?? 0));

  for (const t of trades) {
    if (t.status === "OPEN") {
      openCount += 1;
      const m = liveMetricsById[t.id];
      if (!m || m.missingQuote || m.pausedSymbol) {
        incompleteOpenCount += 1;
      } else {
        unrealizedPnlRs += m.pnlRs ?? 0;
      }
    } else {
      closedCount += 1;
      const pnl = Number(t.pnlRs) || 0;
      realizedPnlRs += pnl;
      if (pnl > 0) {
        wins += 1;
        grossWinRs += pnl;
      } else if (pnl < 0) {
        losses += 1;
        grossLossRs += Math.abs(pnl);
      } else {
        breakeven += 1;
      }
    }
  }

  for (const t of closedSorted) {
    equity += Number(t.pnlRs) || 0;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDrawdownRs) maxDrawdownRs = dd;
  }

  return {
    totalTrades: trades.length,
    openCount,
    incompleteOpenCount,
    closedCount,
    wins,
    losses,
    breakeven,
    winRatePct: closedCount > 0 ? round2((wins / closedCount) * 100) : 0,
    realizedPnlRs: round2(realizedPnlRs),
    unrealizedPnlRs: round2(unrealizedPnlRs),
    netPnlRs: round2(realizedPnlRs + unrealizedPnlRs),
    avgWinRs: wins > 0 ? round2(grossWinRs / wins) : 0,
    avgLossRs: losses > 0 ? round2(grossLossRs / losses) : 0,
    maxDrawdownRs: round2(maxDrawdownRs),
  };
}

export function formatLegsSummary(legs = []) {
  return legs
    .map((l) => `${l.action === "SELL" ? "S" : "B"} ${l.strike}${l.side}${l.lots > 1 ? `×${l.lots}` : ""}`)
    .join(" / ");
}

function csvCell(val) {
  const s = String(val ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildMultiLegCsvReport(trades = [], liveMetricsById = {}) {
  const header = [
    "ID", "Strategy", "Symbol", "Expiry", "Status", "Entry Date", "Entry Time (IST)",
    "Exit Time (IST)", "Entry Spot", "Exit Spot", "Fill Mode", "Legs",
    "Net Cashflow (INR)", "SL (INR)", "Target (INR)", "Max P&L (INR)", "Min P&L (INR)",
    "Exit Reason", "Final/MTM P&L (INR)", "Note",
  ];
  const rows = trades.map((t) => {
    const liveMetric = t.status === "OPEN" ? liveMetricsById[t.id] : null;
    const incompleteOpen = t.status === "OPEN" && (!liveMetric || liveMetric.missingQuote || liveMetric.pausedSymbol);
    const livePnl = t.status === "OPEN"
      ? (incompleteOpen ? "" : round2(liveMetric.pnlRs ?? 0))
      : round2(t.pnlRs ?? 0);
    return [
      t.id,
      t.name,
      t.symbol,
      t.expiry,
      t.status,
      t.dateKey || "",
      formatIstTime(t.entryTime),
      t.exitTime ? formatIstTime(t.exitTime) : "",
      t.entrySpot,
      t.exitSpot ?? "",
      t.fillMode || "bidask",
      formatLegsSummary(t.legs),
      t.netEntryCashflowRs,
      t.slRs ?? "",
      t.targetRs ?? "",
      t.maxPnlRs ?? 0,
      t.minPnlRs ?? 0,
      t.exitReason || "",
      livePnl,
      t.note || "",
    ].map(csvCell).join(",");
  });
  return [header.map(csvCell).join(","), ...rows].join("\n");
}
