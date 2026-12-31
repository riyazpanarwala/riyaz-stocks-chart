import { useCallback, useEffect, useMemo, useState } from "react";
import {
  buildPresetLegs,
  canAutoEnterMultiLeg,
  closeMultiLegTrade,
  computeMultiLegStats,
  createMultiLegTrade,
  evaluateMultiLegTick,
  evaluateStrategyReadiness,
  getMultiLegLiveMetrics,
  getPresetLabel,
  suggestStrategyRisk,
  summarizeStrategyPayoff,
} from "../utils/multiLegMock.js";

const STORAGE_KEY = "multi-leg-mock-trades:v1";
const SETTINGS_KEY = "multi-leg-mock-settings:v1";
const DEFAULT_SETTINGS = { autoEntry: false, autoPreset: "bull-call", fillMode: "bidask" };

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
  atm = 0,
  straddleInfo = null,
  vix = null,
  marketOpen = false,
  sig = null,
  now = Date.now(),
}) {
  const [trades, setTrades] = useState(() => readStorage(STORAGE_KEY, []));
  const [autoSettings, setAutoSettings] = useState(() => ({
    ...DEFAULT_SETTINGS,
    ...readStorage(SETTINGS_KEY, {}),
  }));

  useEffect(() => {
    writeStorage(STORAGE_KEY, trades);
  }, [trades]);

  useEffect(() => {
    writeStorage(SETTINGS_KEY, autoSettings);
  }, [autoSettings]);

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

  // Live readiness evaluation for the configured auto-entry preset
  const autoEvaluation = useMemo(() => {
    const strikes = rows
      .map((r) => r.strikePrice)
      .filter((s) => Number.isFinite(s))
      .sort((a, b) => a - b);
    if (!strikes.length || !symbol) {
      return {
        legs: [],
        preview: null,
        suggestedRisk: { slRs: null, targetRs: null, ruleLabel: "" },
        readiness: {
          verdict: "AVOID",
          canAutoEnter: false,
          checks: [{ level: "fail", label: "No chain data", detail: "Waiting for strikes to load." }],
          firstBlocker: "No chain data",
        },
        gate: { allowed: false, reason: "NO_DATA", label: "Waiting for option chain" },
      };
    }
    const target = atm || spot || strikes[Math.floor(strikes.length / 2)];
    const atmIdx = strikes.reduce(
      (best, s, idx) => (Math.abs(s - target) < Math.abs(strikes[best] - target) ? idx : best),
      0,
    );
    const legs = buildPresetLegs(autoSettings.autoPreset, strikes, atmIdx);
    const preview = summarizeStrategyPayoff(legs, rows, strikes, spot, lotSize, autoSettings.fillMode);
    const suggestedRisk = suggestStrategyRisk(preview, autoSettings.autoPreset);
    const readiness = evaluateStrategyReadiness({
      preset: autoSettings.autoPreset,
      rows,
      legs,
      preview,
      spot,
      straddleInfo,
      vix,
      marketOpen,
      sig,
    });
    const gate = canAutoEnterMultiLeg(trades, {
      symbol,
      expiry: activeExpiry || "Near",
      preset: autoSettings.autoPreset,
      now,
    });
    return { legs, preview, suggestedRisk, readiness, gate };
  }, [rows, symbol, activeExpiry, atm, spot, lotSize, straddleInfo, vix, marketOpen, sig, autoSettings.autoPreset, autoSettings.fillMode, trades, now]);

  // Auto-enter when enabled, all readiness checks pass (FAVORABLE), and gate allows
  useEffect(() => {
    if (!autoSettings.autoEntry || !marketOpen) return;
    if (!autoEvaluation.readiness.canAutoEnter || !autoEvaluation.gate.allowed) return;
    if (!autoEvaluation.legs.length) return;

    const { legs, suggestedRisk, readiness } = autoEvaluation;
    const preset = autoSettings.autoPreset;
    const trade = createMultiLegTrade({
      name: `${getPresetLabel(preset)} (Auto)`,
      preset,
      symbol,
      expiry: activeExpiry || "Near",
      lotSize,
      spot,
      legs,
      rows,
      fillMode: autoSettings.fillMode,
      slRs: suggestedRisk.slRs,
      targetRs: suggestedRisk.targetRs,
      note: `AUTO · ${readiness.verdict}${suggestedRisk.ruleLabel ? ` · ${suggestedRisk.ruleLabel}` : ""}`,
      isAuto: true,
      now,
    });
    setTrades((prev) => {
      const check = canAutoEnterMultiLeg(prev, {
        symbol,
        expiry: activeExpiry || "Near",
        preset,
        now,
      });
      if (!check.allowed) return prev;
      return [trade, ...prev];
    });
  }, [autoSettings.autoEntry, autoSettings.autoPreset, autoSettings.fillMode, marketOpen, autoEvaluation, symbol, activeExpiry, lotSize, spot, rows, now]);

  const placeStrategyTrade = useCallback(
    ({ name, preset = "custom", legs = [], fillMode = "bidask", slRs = null, targetRs = null, note = "", isAuto = false }) => {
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
        isAuto,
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
    autoSettings,
    setAutoSettings,
    autoStatus: {
      readiness: autoEvaluation.readiness,
      gate: autoEvaluation.gate,
      suggestedRisk: autoEvaluation.suggestedRisk,
    },
    placeStrategyTrade,
    closeTrade,
    closeAllOpen,
    updateTradeRisk,
    deleteTrade,
    clearClosedTrades,
  };
}
