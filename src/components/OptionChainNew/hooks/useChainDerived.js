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
export function useChainDerived({ rawData, prevRawData, isIndex, isCommodity = false, selectedExpiry, scalpMode, lotSize = 1, symbol = "", candles = [], candles5m = [], candles15m = [], candles1m = [], signalMode = "both", marketOpen = false, now, signalInterval = 5 }) {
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

  // ── Parallel signals: Chart 5m + Scalp 5m (zero extra API calls) ──
  const baseSigContext = useMemo(
    () => ({
      prevRows: prevRawData?.expiry === rawData?.expiry ? prevRows : [],
      prevSpot: prevRawData?.underlyingValue,
      expiry: activeExpiry,
      prevExpiry: isIndex ? prevRawData?.expiry : activeExpiry,
      timestamp: rawData?.timestamp,
      prevTimestamp: prevRawData?.timestamp,
      timestampSource: rawData?.timestampSource ?? null,
      candles,
      candles5m,
      candles15m,
      candles1m,
      symbol,
      marketOpen,
      now,
      intervalMinutes: signalInterval,
      isIndex,
      isCommodity,
      ...noiseThresholds,
    }),
    [prevRows, rawData, prevRawData, activeExpiry, isIndex, isCommodity, symbol, candles, candles5m, candles15m, candles1m, marketOpen, now, signalInterval, noiseThresholds],
  );

  const chartRawSig = useMemo(
    () => (rows.length ? generateSignal(rows, atm, pcr, underlyingValue, { ...baseSigContext, mode: "chart" }) : null),
    [rows, atm, pcr, underlyingValue, baseSigContext],
  );
  const scalpRawSig = useMemo(
    () => (rows.length ? generateSignal(rows, atm, pcr, underlyingValue, { ...baseSigContext, mode: "scalp" }) : null),
    [rows, atm, pcr, underlyingValue, baseSigContext],
  );

  const chainKey = `${activeExpiry || ""}:${signalInterval}:${isCommodity}`;
  const [latched, setLatched] = useState({ chart: null, scalp: null });

  useEffect(() => {
    const nowMs = now || Date.now();
    if (!marketOpen || !beforeEntryCutoff(nowMs, isCommodity)) {
      setLatched((prev) => (prev.chart === null && prev.scalp === null ? prev : { chart: null, scalp: null }));
      return;
    }
    setLatched((prev) => {
      const updateSlot = (slot, raw) => {
        if (raw && (raw.rawSignal === "BUY CALL" || raw.rawSignal === "BUY PUT")) {
          return { chainKey, sig: raw, lastSeenAt: nowMs };
        }
        if (slot && slot.chainKey === chainKey && nowMs - slot.lastSeenAt <= SIGNAL_HOLD_MS) {
          return slot;
        }
        return null;
      };
      const nextChart = updateSlot(prev.chart, chartRawSig);
      const nextScalp = updateSlot(prev.scalp, scalpRawSig);
      if (nextChart === prev.chart && nextScalp === prev.scalp) return prev;
      return { chart: nextChart, scalp: nextScalp };
    });
  }, [chartRawSig, scalpRawSig, chainKey, marketOpen, isCommodity, now]);

  const applyLatch = (raw, slot) => {
    if (!raw) return null;
    if (raw.rawSignal === "BUY CALL" || raw.rawSignal === "BUY PUT") return { ...raw, isLatched: false };
    const nowMs = now || Date.now();
    if (
      marketOpen &&
      beforeEntryCutoff(nowMs, isCommodity) &&
      slot &&
      slot.chainKey === chainKey &&
      nowMs - slot.lastSeenAt <= SIGNAL_HOLD_MS
    ) {
      return {
        ...slot.sig,
        isLatched: true,
        pcr: raw.pcr,
        pcrBias: raw.pcrBias,
        distToRes: raw.distToRes,
        distToSup: raw.distToSup,
        topSupport: raw.topSupport,
        topResistance: raw.topResistance,
        nearestSupport: raw.nearestSupport,
        nearestResistance: raw.nearestResistance,
      };
    }
    return raw;
  };

  const chartSig = useMemo(() => applyLatch(chartRawSig, latched.chart), [chartRawSig, latched.chart, chainKey, marketOpen, isCommodity, now]);
  const scalpSig = useMemo(() => applyLatch(scalpRawSig, latched.scalp), [scalpRawSig, latched.scalp, chainKey, marketOpen, isCommodity, now]);

  const sig = useMemo(() => {
    if (signalMode === "scalp") return scalpSig;
    if (signalMode === "chart") return chartSig;
    // "both" parallel mode: pick active BUY CALL / BUY PUT (prefer fresh signal, then chartSig on tie)
    const chartActive = chartSig?.rawSignal === "BUY CALL" || chartSig?.rawSignal === "BUY PUT";
    const scalpActive = scalpSig?.rawSignal === "BUY CALL" || scalpSig?.rawSignal === "BUY PUT";
    const confluence = chartActive && scalpActive && chartSig.rawSignal === scalpSig.rawSignal
      ? chartSig.rawSignal
      : null;
    let primary = chartSig ?? scalpSig;
    if (!chartActive && scalpActive) primary = scalpSig;
    else if (chartActive && scalpActive && chartSig.isLatched && !scalpSig.isLatched) primary = scalpSig;
    if (!primary) return null;
    return {
      ...primary,
      strategyLabel: primary === scalpSig ? "Scalp 5m" : "Chart 5m",
      bothSignals: {
        chart: chartSig,
        scalp: scalpSig,
        confluence,
      },
    };
  }, [signalMode, chartSig, scalpSig]);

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
    atm, pcr, maxPain, sig, chartSig, scalpSig, chartData,
    straddleInfo, tYears,
    // Expose the active range so the UI label always matches the actual slice.
    activeRange: range,
  };
}
