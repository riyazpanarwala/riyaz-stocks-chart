// ═══════════════════════════════════════════════════════════════
// UNUSUAL VOLUME & OI ACTIVITY DETECTOR
// Pure functions — no React, no side effects, no signal mutations.
// ═══════════════════════════════════════════════════════════════
import { buildupType } from "./parsers.js";

/**
 * Map side + buildup classification into concise trader bias metadata.
 * @param {"CE"|"PE"} side
 * @param {string} buildup
 * @returns {{ label: string, bias: "BULLISH"|"BEARISH"|"NEUTRAL" }}
 */
export function interpretBuildup(side, buildup) {
  if (buildup === "No Change") return { label: "Churn / Flat OI", bias: "NEUTRAL" };
  if (side === "CE") {
    switch (buildup) {
      case "Long Build-up":  return { label: "Call Long Buildup", bias: "BULLISH" };
      case "Short Build-up": return { label: "Call Short Buildup (Res)", bias: "BEARISH" };
      case "Short Covering": return { label: "Call Short Covering", bias: "BULLISH" };
      case "Long Unwinding": return { label: "Call Long Unwinding", bias: "BEARISH" };
      default:               return { label: buildup, bias: "NEUTRAL" };
    }
  }
  switch (buildup) {
    case "Long Build-up":  return { label: "Put Long Buildup", bias: "BEARISH" };
    case "Short Build-up": return { label: "Put Short Buildup (Sup)", bias: "BULLISH" };
    case "Short Covering": return { label: "Put Short Covering", bias: "BEARISH" };
    case "Long Unwinding": return { label: "Put Long Unwinding", bias: "BULLISH" };
    default:               return { label: buildup, bias: "NEUTRAL" };
  }
}

/**
 * Detect strikes with unusual Volume/OI ratios or sharp OI changes.
 * Filters out illiquid strikes using minimum OI & activity floors.
 *
 * @param {Array} rows Normalized option chain rows
 * @param {object} [opts]
 * @param {number} [opts.minOi=500] Minimum open interest floor
 * @param {number} [opts.minVolume=500] Minimum traded volume floor
 * @param {number} [opts.volOiThreshold=1.5] Volume/OI ratio trigger
 * @param {number} [opts.oiChangePctThreshold=15] Abs day OI % change trigger
 * @param {number} [opts.maxItems=16] Max watchlist rows returned
 * @param {Map<number, {ce:number|null, pe:number|null}>|null} [opts.delta15mMap=null] Optional 15m delta map
 * @param {number} [opts.atm=0] Optional ATM strike for moneyness tagging
 * @returns {{ items: Array, strikeMap: Map<number, object> }}
 */
export function detectUnusualActivity(rows = [], opts = {}) {
  const {
    minOi = 500,
    minVolume = 500,
    volOiThreshold = 1.5,
    oiChangePctThreshold = 15,
    maxItems = 16,
    delta15mMap = null,
    atm = 0,
  } = opts;

  const candidates = [];
  const strikeMap = new Map();

  for (const row of rows) {
    const sp = row?.strikePrice;
    if (!Number.isFinite(sp) || sp <= 0) continue;

    for (const side of ["CE", "PE"]) {
      const leg = row[side];
      if (!leg) continue;

      const oi = Number(leg.openInterest) || 0;
      const doi = Number(leg.changeinOpenInterest) || 0;
      const vol = Number(leg.totalTradedVolume) || 0;
      const ltp = Number(leg.lastPrice) || 0;
      const chg = Number(leg.change) || 0;

      // Liquidity floor to avoid noisy low-contract spikes
      if (oi < minOi || (vol < minVolume && Math.abs(doi) < minVolume)) continue;

      const volOiRatio = oi > 0 ? vol / oi : 0;
      const prevOi = oi - doi;
      const oiChangePct = prevOi > 0 ? (doi / prevOi) * 100 : (doi !== 0 ? 100 : 0);

      const d15 = delta15mMap?.get?.(sp) ?? null;
      const delta15m = d15 ? (side === "CE" ? d15.ce : d15.pe) : null;
      const delta15mPct = delta15m != null && oi - delta15m > 0
        ? (delta15m / (oi - delta15m)) * 100
        : null;

      const flags = [];
      if (volOiRatio >= volOiThreshold) flags.push("VOL/OI");
      if (oiChangePct >= oiChangePctThreshold) flags.push("OI SURGE");
      else if (oiChangePct <= -oiChangePctThreshold) flags.push("OI UNWIND");
      if (delta15mPct != null && Math.abs(delta15mPct) >= 8) flags.push("15m SPIKE");

      if (flags.length === 0) continue;

      const buildup = buildupType(row, side);
      const { label: interpretation, bias } = interpretBuildup(side, buildup);

      // Composite ranking score (capped per component for balanced sorting)
      const volScore = Math.min(volOiRatio, 10) * 10;
      const oiScore = Math.min(Math.abs(oiChangePct), 150) * 0.6;
      const spikeScore = delta15mPct != null ? Math.min(Math.abs(delta15mPct), 50) * 1.2 : 0;
      const score = Math.round(volScore + oiScore + spikeScore);

      const distance = atm > 0 ? sp - atm : null;

      candidates.push({
        id: `${sp}-${side}`,
        strikePrice: sp,
        side,
        distance,
        oi,
        doi,
        oiChangePct,
        vol,
        volOiRatio,
        ltp,
        chg,
        iv: Number(leg.impliedVolatility) || 0,
        delta15m,
        buildup,
        interpretation,
        bias,
        flags,
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const items = candidates.slice(0, maxItems);

  for (const item of items) {
    const existing = strikeMap.get(item.strikePrice) ?? {
      score: 0,
      topFlag: item.flags[0],
      bias: item.bias,
    };
    existing[item.side] = item;
    if (item.score >= existing.score) {
      existing.score = item.score;
      existing.topFlag = item.flags[0];
      existing.bias = item.bias;
    }
    strikeMap.set(item.strikePrice, existing);
  }

  return { items, strikeMap };
}
