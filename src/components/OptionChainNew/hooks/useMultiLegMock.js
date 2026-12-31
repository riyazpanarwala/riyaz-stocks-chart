import { useCallback, useEffect, useMemo, useState } from "react";
import {
  closeMultiLegTrade,
  computeMultiLegStats,
  createMultiLegTrade,
  evaluateMultiLegTick,
  getMultiLegLiveMetrics,
} from "../utils/multiLegMock.js";

const STORAGE_KEY = "multi-leg-mock-trades:v1";

function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* ignore quota/private mode errors */ }
}

export function useMultiLegMock({
  instrument,
  activeExpiry,
  rows = [],
  spot = 0,
  now = Date.now(),
}) {
  const [trades, setTrades] = useState(() => readStorage(STORAGE_KEY, []));

  useEffect(() => {
    writeStorage(STORAGE_KEY, trades);
  }, [trades]);

  const symbol = instrument?.symbol ?? null;
  const lotSize = instrument?.lot ?? 1;

  const isMatchingMarket = useCallback(
    (trade) => {
      if (!trade || trade.status !== "OPEN") return false;
      if (trade.symbol !== symbol) return false;
      if (activeExpiry && trade.expiry && trade.expiry !== activeExpiry) return false;
      return true;
    },
    [symbol, activeExpiry],
  );

  // Live MTM P&L and leg quotes for matching open trades (and saved values for closed trades)
  const liveMetricsById = useMemo(() => {
    const map = {};
    for (const t of trades) {
      if (t.status === "CLOSED") {
        map[t.id] = getMultiLegLiveMetrics(t, []);
      } else if (isMatchingMarket(t)) {
        map[t.id] = getMultiLegLiveMetrics(t, rows);
      } else {
        map[t.id] = {
          pnlRs: 0,
          legDetails: t.legs.map((l) => ({ ...l, currentPrice: 0, pnlPts: 0, pnlRs: 0 })),
          missingQuote: true,
          pausedSymbol: true,
        };
      }
    }
    return map;
  }, [trades, rows, isMatchingMarket]);

  // Update MFE/MAE & evaluate optional strategy-level SL / Target auto-exits
  useEffect(() => {
    if (!rows?.length || !(spot > 0)) return;
    setTrades((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        if (!isMatchingMarket(t)) return t;
        const updated = evaluateMultiLegTick(t, { rows, spot, now });
        if (updated !== t) changed = true;
        return updated;
      });
      return changed ? next : prev;
    });
  }, [rows, spot, isMatchingMarket, now]);

  const placeStrategyTrade = useCallback(
    ({ name, preset = "custom", legs = [], fillMode = "bidask", slRs = null, targetRs = null, note = "" }) => {
      if (!symbol || !legs.length) return false;
      const trade = createMultiLegTrade({
        name,
        preset,
        symbol,
        expiry: activeExpiry || "Near",
        lotSize,
        spot,
        legs,
        rows,
        fillMode,
        slRs,
        targetRs,
        note,
        now: Date.now(),
      });
      setTrades((prev) => [trade, ...prev]);
      return true;
    },
    [symbol, activeExpiry, lotSize, spot, rows],
  );

  const closeTrade = useCallback(
    (tradeId, reason = "MANUAL_EXIT") => {
      const ts = Date.now();
      setTrades((prev) =>
        prev.map((t) => {
          if (t.id !== tradeId || t.status !== "OPEN") return t;
          const matching = isMatchingMarket(t);
          return closeMultiLegTrade(t, {
            rows: matching ? rows : [],
            spot: matching && spot > 0 ? spot : t.entrySpot,
            reason,
            now: ts,
          });
        }),
      );
    },
    [isMatchingMarket, rows, spot],
  );

  const closeAllOpen = useCallback(() => {
    const ts = Date.now();
    setTrades((prev) =>
      prev.map((t) => {
        if (t.status !== "OPEN") return t;
        const matching = isMatchingMarket(t);
        return closeMultiLegTrade(t, {
          rows: matching ? rows : [],
          spot: matching && spot > 0 ? spot : t.entrySpot,
          reason: "SQUARE_OFF_ALL",
          now: ts,
        });
      }),
    );
  }, [isMatchingMarket, rows, spot]);

  const updateTradeRisk = useCallback((tradeId, { slRs, targetRs }) => {
    setTrades((prev) =>
      prev.map((t) => {
        if (t.id !== tradeId || t.status !== "OPEN") return t;
        const nextSl = slRs === "" || slRs == null ? null : (Number(slRs) > 0 ? Number(slRs) : null);
        const nextTarget = targetRs === "" || targetRs == null ? null : (Number(targetRs) > 0 ? Number(targetRs) : null);
        return { ...t, slRs: nextSl, targetRs: nextTarget };
      }),
    );
  }, []);

  const deleteTrade = useCallback((tradeId) => {
    setTrades((prev) => prev.filter((t) => t.id !== tradeId));
  }, []);

  const clearClosedTrades = useCallback(() => {
    setTrades((prev) => prev.filter((t) => t.status === "OPEN"));
  }, []);

  const stats = useMemo(() => computeMultiLegStats(trades, liveMetricsById), [trades, liveMetricsById]);

  const openTrades = useMemo(() => trades.filter((t) => t.status === "OPEN"), [trades]);
  const closedTrades = useMemo(() => trades.filter((t) => t.status === "CLOSED"), [trades]);

  const crossSymbolOpenTrades = useMemo(
    () => openTrades.filter((t) => !isMatchingMarket(t)),
    [openTrades, isMatchingMarket],
  );

  return {
    trades,
    openTrades,
    closedTrades,
    liveMetricsById,
    stats,
    currentSymbol: symbol,
    currentExpiry: activeExpiry,
    lotSize,
    crossSymbolOpenTrades,
    placeStrategyTrade,
    closeTrade,
    closeAllOpen,
    updateTradeRisk,
    deleteTrade,
    clearClosedTrades,
  };
}
