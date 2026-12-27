// ═══════════════════════════════════════════════════════════════
// useChainDerived HOOK
// Derives ALL computed values from raw API data.
// Centralises memoisation so child components don't recompute.
// ═══════════════════════════════════════════════════════════════
import { useEffect, useMemo, useState } from "react";
import {
  parseIndexChain, parseStockChain,
  calcPCRFull, calcPCR, calcMaxPain, calcMaxPainFull, findATM,
  parseNSEExpiry,
} from "../utils/parsers.js";
import { generateSignal } from "../utils/signalEngine.js";
import { beforeEntryCutoff, marketTimestamp } from "../utils/tradeRules.js";
import { calcATMStraddle } from "../utils/greeksEngine.js";
import { NORMAL_RANGE, SCALP_RANGE, resolveNoiseThresholds } from "../constants.js";

const SIGNAL_HOLD_MS = 60_000;

/**
 * @param {{
 *   rawData:      object|null,
 *   prevRawData:  object|null,
 *   isIndex:      boolean,
 *   selectedExpiry: string|null,
 *   scalpMode:    boolean,
 *   lotSize?:     number,
 * }} opts
 */
export function useChainDerived({ rawData, prevRawData, isIndex, isCommodity = false, selectedExpiry, scalpMode, lotSize = 1, symbol = "", candles = [], candles5m = [], candles15m = [], candles1m = [], signalMode = "intraday", marketOpen = false, now, signalInterval = 5 }) {
  // ── Parse current rows ─────────────────────────────────────
  const { rows, expiries, selectedExpiry: activeExpiry, underlyingValue } = useMemo(() => {
    if (!rawData) return { rows: [], expiries: [], selectedExpiry: null, underlyingValue: 0 };

    if (isIndex || rawData.source === "shoonya") {
      const allExpiries = rawData.expiries ?? [];
      const currentExpiry = (selectedExpiry && allExpiries.includes(selectedExpiry))
        ? selectedExpiry
        : rawData.expiry ?? allExpiries[0] ?? null;

      return {
        rows: parseIndexChain(rawData),
        expiries: allExpiries,
        selectedExpiry: currentExpiry,
        underlyingValue: rawData.underlyingValue ?? 0,
      };
    }

    const parsed = parseStockChain(rawData, selectedExpiry);
    return {
      rows: parsed.rows,
      expiries: parsed.expiries,
      selectedExpiry: parsed.selectedExpiry,
      underlyingValue: rawData.underlyingValue ?? 0,
    };
  }, [rawData, isIndex, selectedExpiry]);

  // ── Parse previous rows (for diff analysis) ────────────────
  const prevRows = useMemo(() => {
    if (!prevRawData) return [];
    if (isIndex || prevRawData.source === "shoonya") return prevRawData.expiry === activeExpiry ? parseIndexChain(prevRawData) : [];
    if (!activeExpiry) return [];
    const parsedPrev = parseStockChain(prevRawData, activeExpiry);
    return parsedPrev.selectedExpiry === activeExpiry ? parsedPrev.rows : [];
  }, [prevRawData, isIndex, activeExpiry]);

  // ── Derived scalars ────────────────────────────────────────
  const atm = useMemo(() => findATM(rows, underlyingValue), [rows, underlyingValue]);

  // Use the already-parsed `rows` instead of re-calling parseStockChain here.
  // `rows` is the full unfiltered set; `displayRows` (range-filtered) is derived
  // later, so PCR is never skewed by scalp-mode.
  const pcr = useMemo(() => {
    if ((isIndex || rawData?.source === "shoonya") && rawData?.fullOI?.length) return calcPCRFull(rawData.fullOI);
    return calcPCR(rows);
  }, [isIndex, rawData, rows]);

  const fullOI = rawData?.fullOI;  // stable reference used in dep array below
  const maxPain = useMemo(() => {
    try {
      return (isIndex || rawData?.source === "shoonya") ? calcMaxPainFull(fullOI) : calcMaxPain(rows);
    } catch (err) {
      if (process.env.NODE_ENV !== "production") {
        console.warn("[useChainDerived] maxPain calculation failed:", err, { isIndex, rows });
      }
      return 0;
    }
  }, [isIndex, fullOI, rows, rawData?.source]);

  // ── Range filter (scalp vs normal) ────────────────────────
  // FIX #11: range constants are used symmetrically — both scalpMode and
  // normal-mode ranges come from the same constants object, ensuring the
  // footer label ("Showing ±N points") and the actual slice always agree.
  const range = scalpMode
    ? (isIndex ? SCALP_RANGE.index  : SCALP_RANGE.stock)
    : (isIndex ? NORMAL_RANGE.index : NORMAL_RANGE.stock);

  const displayRows = useMemo(
    () => rows.filter((r) => Math.abs(r.strikePrice - atm) <= range),
    [rows, atm, range],
  );

  const prevDisplayRows = useMemo(
    () => prevRows.filter((r) => Math.abs(r.strikePrice - atm) <= range),
    [prevRows, atm, range],
  );

  const noiseThresholds = useMemo(
    () => resolveNoiseThresholds({ isIndex, isCommodity }),
    [isIndex, isCommodity],
  );

  // ── Top-level signal (with 60s hysteresis latch to prevent tick flicker) ──
  const rawSig = useMemo(
    () => (rows.length ? generateSignal(rows, atm, pcr, underlyingValue, {
      prevRows: prevRawData?.expiry === rawData?.expiry ? prevRows : [],
      prevSpot: prevRawData?.underlyingValue, expiry: activeExpiry, prevExpiry: isIndex ? prevRawData?.expiry : activeExpiry,
      timestamp: rawData?.timestamp, prevTimestamp: prevRawData?.timestamp, timestampSource: rawData?.timestampSource ?? null, candles, candles5m, candles15m, candles1m, mode: signalMode, symbol, marketOpen, now, intervalMinutes: signalInterval, isIndex, isCommodity,
      ...noiseThresholds,
    }) : null),
    [rows, atm, pcr, underlyingValue, prevRows, rawData, prevRawData, activeExpiry, isIndex, isCommodity, symbol, candles, candles5m, candles15m, candles1m, signalMode, marketOpen, now, signalInterval, noiseThresholds],
  );

  const chainKey = `${activeExpiry || ""}:${signalInterval}:${signalMode}:${isCommodity}`;
  const [latchedSig, setLatchedSig] = useState(null);

  useEffect(() => {
    const nowMs = now || Date.now();
    if (!rawSig || !marketOpen || !beforeEntryCutoff(nowMs, isCommodity)) {
      setLatchedSig(null);
      return;
    }
    if (rawSig.rawSignal === "BUY CALL" || rawSig.rawSignal === "BUY PUT") {
      setLatchedSig({ chainKey, sig: rawSig, lastSeenAt: nowMs });
      return;
    }
    setLatchedSig((prev) => {
      if (!prev) return null;
      if (prev.chainKey !== chainKey || nowMs - prev.lastSeenAt > SIGNAL_HOLD_MS) return null;
      return prev;
    });
  }, [rawSig, chainKey, marketOpen, isCommodity, now]);

  const sig = useMemo(() => {
    if (!rawSig) return null;
    if (rawSig.rawSignal === "BUY CALL" || rawSig.rawSignal === "BUY PUT") return { ...rawSig, isLatched: false };
    const nowMs = now || Date.now();
    if (
      marketOpen &&
      beforeEntryCutoff(nowMs, isCommodity) &&
      latchedSig &&
      latchedSig.chainKey === chainKey &&
      nowMs - latchedSig.lastSeenAt <= SIGNAL_HOLD_MS
    ) {
      return {
        ...latchedSig.sig,
        isLatched: true,
        pcr: rawSig.pcr,
        pcrBias: rawSig.pcrBias,
        distToRes: rawSig.distToRes,
        distToSup: rawSig.distToSup,
        topSupport: rawSig.topSupport,
        topResistance: rawSig.topResistance,
        nearestSupport: rawSig.nearestSupport,
        nearestResistance: rawSig.nearestResistance,
      };
    }
    return rawSig;
  }, [rawSig, latchedSig, chainKey, marketOpen, isCommodity, now]);

  // ── Chart data (memoised without `sig` — avoids spurious recomputes) ──
  // FIX #4 (documentation): `sig` is intentionally excluded from this memo's
  // deps.  chartData feeds chart rendering only; it does not need to reflect
  // the signal colours directly (those are applied per-Cell inside Charts.jsx).
  // Including `sig` would cause the chart to re-render on every signal change
  // even when the underlying OI numbers haven't changed.
  const chartData = useMemo(
    () => displayRows.map((r) => ({
      strike: r.strikePrice,
      "Call OI": r.CE.openInterest,
      "Put OI": r.PE.openInterest,
      "CE ΔOI": r.CE.changeinOpenInterest,
      "PE ΔOI": r.PE.changeinOpenInterest,
      isATM: r.strikePrice === atm,
    })),
    [displayRows, atm],
  );

  // ── Time to Expiry (years) ────────────────────────────────
  const tYears = useMemo(() => {
    if (!activeExpiry) return 7 / 365;
    const closeTime = isCommodity ? "23:30:00" : "15:30:00";
    const istExpiryMs = marketTimestamp(`${activeExpiry} ${closeTime}`);
    const expiryMs = Number.isFinite(istExpiryMs) ? istExpiryMs : parseNSEExpiry(activeExpiry);
    if (!Number.isFinite(expiryMs)) return 7 / 365;
    const nowMs = Number.isFinite(now) ? now : Date.now();
    const diffMs = expiryMs - nowMs;
    const days = Math.max(0.1, diffMs / (1000 * 60 * 60 * 24));
    return days / 365;
  }, [activeExpiry, isCommodity, now]);

  // ── ATM Straddle & Expected Move ───────────────────────────
  const straddleInfo = useMemo(() => {
    return rows.length ? calcATMStraddle(rows, atm, underlyingValue, tYears, lotSize) : null;
  }, [rows, atm, underlyingValue, tYears, lotSize]);

  return {
    rows, prevRows, displayRows, prevDisplayRows,
    expiries, activeExpiry, underlyingValue,
    atm, pcr, maxPain, sig, chartData,
    straddleInfo, tYears,
    // Expose the active range so the UI label always matches the actual slice.
    activeRange: range,
  };
}
