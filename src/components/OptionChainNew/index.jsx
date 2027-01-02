// ═══════════════════════════════════════════════════════════════
// MAIN APP COMPONENT
// Thin orchestrator — all logic lives in hooks & utilities.
// ═══════════════════════════════════════════════════════════════
import React, { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { C } from "./constants.js";
import FO_LIST from "./FOlist.js";
import { playBreakoutChime } from "./utils/soundAlerts.js";
import {
  sendBreakoutSignalTelegramAction,
  sendMockTradeTelegramAction,
  sendOpenTradeSignalWarningTelegramAction,
} from "../../app/actions/optionSignalTelegram.js";

// ── Hooks ─────────────────────────────────────────────────────
import { useOptionChain }     from "./hooks/useOptionChain.js";
import { useChainDerived }    from "./hooks/useChainDerived.js";
import { useSnapshotHistory } from "./hooks/useSnapshotHistory.js";
import { useSignalCandles } from "./hooks/useSignalCandles.js";
import { useMockTrading } from "./hooks/useMockTrading.js";
import { useMultiLegMock } from "./hooks/useMultiLegMock.js";
import { useShoonyaLiveOrder } from "./hooks/useShoonyaLiveOrder.js";
import { PositionPanel } from "./ui/PositionPanel.jsx";

// ── UI components ─────────────────────────────────────────────
import { SymbolPicker }       from "./ui/SymbolPicker.jsx";
import { ShoonyaAuthControl } from "./ui/ShoonyaAuthControl.jsx";
import { MultiIndexStrip }    from "./ui/MultiIndexStrip.jsx";
import { SignalBanner, ZoneBadges, RefreshCountdown, DataStaleWarning, LoadingSkeleton, ErrorPanel } from "./ui/StatusComponents.jsx";
import { BreakoutActionCard } from "./ui/BreakoutActionCard.jsx";
import { OIChart, DeltaOIChart } from "./ui/Charts.jsx";
import { StrikeTable }        from "./ui/StrikeTable.jsx";
import { InstitutionalPanel } from "./ui/InstitutionalPanel.jsx";
import { BreakoutPanel }      from "./ui/BreakoutPanel.jsx";
import { UnusualActivityPanel } from "./ui/UnusualActivityPanel.jsx";
import { ExpiryCards }        from "./ui/ExpiryCards.jsx";
import { MaxPainPcrTracker }  from "./ui/MaxPainPcrTracker.jsx";
import { NextDaySignalPanel }  from "./ui/NextDaySignalPanel.jsx";
import { StraddleBanner }     from "./ui/StraddleBanner.jsx";
import { OptionSpotChart }    from "./ui/OptionSpotChart.jsx";
import { ExpiryGammaWatch } from "./ui/ExpiryGammaWatch.jsx";
import { IVChangeTracker, OITimeline } from "./ui/ChainHistoryPanels.jsx";
import { MockTradingPanel } from "./ui/MockTradingPanel.jsx";
import { MultiLegMockPanel } from "./ui/MultiLegMockPanel.jsx";
import { OrderConfirmModal } from "./ui/OrderConfirmModal.jsx";
import { PayoffBuilder } from "./ui/PayoffBuilder.jsx";
import OptionPremiumChart from "./ui/OptionPremiumChart.jsx";

function getDteBadge(expiryStr, nowMs) {
  if (!expiryStr || typeof expiryStr !== "string") return null;
  const trimmed = expiryStr.trim();
  const mNamed = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(trimmed);
  const mNumeric = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(trimmed);
  const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  let expiryCloseMs = NaN;
  if (mNamed && MONTHS[mNamed[2].toUpperCase()] !== undefined) {
    // 15:30 IST = 10:00 UTC
    expiryCloseMs = Date.UTC(Number(mNamed[3]), MONTHS[mNamed[2].toUpperCase()], Number(mNamed[1]), 10, 0, 0);
  } else if (mNumeric) {
    // NSE option-chain-v3 returns DD-MM-YYYY; parse explicitly as 15:30 IST (10:00 UTC)
    expiryCloseMs = Date.UTC(Number(mNumeric[3]), Number(mNumeric[2]) - 1, Number(mNumeric[1]), 10, 0, 0);
  } else {
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) expiryCloseMs = parsed;
  }
  if (!Number.isFinite(expiryCloseMs)) return null;
  const diffMs = expiryCloseMs - nowMs;
  if (diffMs <= 0) return { label: "Expired", color: C.red, bg: "#2d1212" };
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  const label = days > 0 ? `${days}d ${hours}h left` : `${hours}h ${mins}m left`;
  const color = days === 0 ? C.red : days <= 2 ? C.yellow : C.purple;
  const bg = days === 0 ? "#2d1212" : days <= 2 ? "#2d2200" : "#1a0a1a";
  return { label, color, bg };
}

// ─── Tab groups (UI-only organization; internal tab IDs unchanged) ───
const TAB_GROUPS = [
  { id: "oi_iv",   label: "OI & IV",  tabs: ["oi", "doi", "oiTimeline", "ivTracker", "trend"] },
  { id: "chain",   label: "Chain",    tabs: ["table"] },
  { id: "charts",  label: "Charts",   tabs: ["candle", "optionPremium"] },
  { id: "signals", label: "Signals",  tabs: ["breakout", "unusual", "inst", "nextday"] },
  { id: "trade",   label: "Trade",    tabs: ["mock", "multiLegMock", "payoff"] },
  { id: "expiry",  label: "Expiries", tabs: ["expiry"] },
];

function getTabGroup(tabId) {
  return TAB_GROUPS.find((g) => g.tabs.includes(tabId))?.id ?? "oi_iv";
}

function Tab({ id, label, activeTab, setActiveTab }) {
  return (
    <motion.button
      onClick={() => setActiveTab(id)}
      whileHover={{ y: -1 }}
      whileTap={{ scale: 0.96 }}
      animate={{ color: activeTab === id ? C.text : C.muted }}
      style={{
        padding: "5px 12px", borderRadius: 5, border: "none", cursor: "pointer",
        fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, fontWeight: 600,
        background: activeTab === id ? C.surface2 : "transparent",
        color:      activeTab === id ? C.text     : C.muted,
      }}
    >
      {label}
    </motion.button>
  );
}

/**
 * Finds a matching instrument in FO_LIST by symbol or name.
 * @param {string} query - The symbol or instrument name to match.
 * @returns {Object|null} The matching instrument object, or null.
 */
const findInstrument = (query) => {
  if (!query) return null;
  const param = query.trim().toUpperCase();
  return (
    FO_LIST.find(
      (item) =>
        item.symbol.toUpperCase() === param ||
        item.name.toUpperCase() === param
    ) || null
  );
};

// ═══════════════════════════════════════════════════════════════
// APP
// ═══════════════════════════════════════════════════════════════
/**
 * Option Chain client application component.
 * @param {Object} props - Component properties.
 * @param {Object|null} props.initialSymbol - Explicit initial instrument, if provided.
 * @returns {React.ReactElement} The Option Chain dashboard.
 */
export default function App({ initialSymbol = null }) {
  const [instrument,     setInstrument]     = useState(() => initialSymbol ?? FO_LIST[0]);
  const [scalpMode,      setScalpMode]      = useState(false);
  const [signalInterval, setSignalInterval] = useState(5);
  const [signalMode,     setSignalMode]     = useState("all");
  const [activeTab,      setActiveTab]      = useState("oi");
  const [pendingMultiLeg, setPendingMultiLeg] = useState(null);
  const [selectedExpiry, setSelectedExpiry] = useState(null);
  const [premiumSelection, setPremiumSelection] = useState(null);
  const [showSignalControls, setShowSignalControls] = useState(false);
  const [showMarketContext, setShowMarketContext] = useState(false);
  const isInitializedRef = useRef(false);

  const handleOpenStrikeChart = useCallback((strike, optionType) => {
    setPremiumSelection({ strike, optionType, token: Date.now() });
    setActiveTab("optionPremium");
  }, []);

  // Sound alert state (Point 4)
  const [soundEnabled, setSoundEnabled] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem("optionchain_sound_alerts") === "true") {
        setSoundEnabled(true);
      }
    } catch {}
  }, []);

  const toggleSound = useCallback(() => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    try {
      localStorage.setItem("optionchain_sound_alerts", String(next));
    } catch {}
    if (next) playBreakoutChime(); // Sound sample on enable
  }, [soundEnabled]);

  // Resolve URL parameter after client mount to prevent SSR hydration mismatch
  useEffect(() => {
    if (!initialSymbol) {
      const urlParams = new URLSearchParams(window.location.search);
      const param = urlParams.get("symbol") || urlParams.get("q");
      if (param) {
        const found = findInstrument(param);
        if (found && found.symbol !== instrument.symbol) {
          setInstrument(found);
        }
      }
    }
    isInitializedRef.current = true;
  }, [initialSymbol]);

  // Synchronize selected instrument back to URL query parameter
  useEffect(() => {
    if (!isInitializedRef.current || !instrument?.symbol) return;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("symbol") !== instrument.symbol) {
        url.searchParams.set("symbol", instrument.symbol);
        window.history.replaceState(window.history.state, "", `${url.pathname}?${url.searchParams.toString()}`);
      }
    } catch (e) {}
  }, [instrument]);

  const isIndex = instrument.type === "index";
  const isCommodity = instrument.type === "commodity";
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(id); }, []);

  // ── Data fetching ─────────────────────────────────────────
  const {
    rawData,
    prevRawData,
    loading,
    error,
    fetchedAt,
    retry,
    mktStatus,
    dataSource,
    isWsConnected,
    wsStatus,
    wsHealth,
  } = useOptionChain(instrument, selectedExpiry);
  const candles = useSignalCandles(instrument, signalInterval, {
    spot: rawData?.underlyingValue,
    isWsConnected: dataSource === "shoonya" && isWsConnected,
  });
  const candles5m = useSignalCandles(instrument, 5, {
    spot: rawData?.underlyingValue,
    isWsConnected: dataSource === "shoonya" && isWsConnected,
  });
  const candles15m = useSignalCandles(instrument, 15, {
    spot: rawData?.underlyingValue,
    isWsConnected: dataSource === "shoonya" && isWsConnected,
  });
  const candles1m = useSignalCandles(instrument, 1, {
    spot: rawData?.underlyingValue,
    isWsConnected: dataSource === "shoonya" && isWsConnected,
  });

  // ── Reset UI state on symbol change ──────────────────────
  useEffect(() => {
    setSelectedExpiry(null);
    setActiveTab("oi");
  }, [instrument]);

  // ── Derived chain data (all memoised in one place) ────────
  const {
    rows, prevRows, displayRows, prevDisplayRows,
    expiries, activeExpiry, underlyingValue,
    atm, pcr, maxPain, sig, chartSig, scalpSig, chartData,
    straddleInfo, tYears,
    activeRange,
  } = useChainDerived({ rawData, prevRawData, isIndex, isCommodity, selectedExpiry, scalpMode, lotSize: instrument.lot, symbol: instrument.symbol,
    candles, candles5m, candles15m, candles1m, signalMode, marketOpen: mktStatus?.open && !error, now, signalInterval });

  // ── Snapshot history + breakout signals ──────────────────
  const { breakoutSignals, snapshots } = useSnapshotHistory({
    rows, displayRows, prevDisplayRows,
    underlyingValue, atm, pcr, maxPain,
    instrument, activeExpiry, timestamp: error ? null : rawData?.timestamp, candles, now, marketOpen: mktStatus?.open && !error,
  });

  // ── Localhost Mock Trading Engine ────────────────────────
  const mockTrading = useMockTrading({
    instrument,
    activeExpiry,
    rows,
    spot: underlyingValue,
    atm,
    pcr,
    sig,
    breakoutSignals,
    candles5m,
    snapshots,
    signalMode,
    marketOpen: Boolean(mktStatus?.open && !error),
    now,
  });

  // ── Multi-Leg Strategy Mock Trading Engine ───────────────
  const snapshotExpiry = error || !rawData
    ? null
    : (isIndex || rawData.source === "shoonya"
        ? (rawData.sourceExpiry ?? rawData.expiry ?? null)
        : (rawData.sourceExpiry ?? activeExpiry ?? null));

  const multiLegMock = useMultiLegMock({
    instrument,
    activeExpiry,
    snapshotSymbol: error ? null : (rawData?.sourceSymbol ?? null),
    snapshotExpiry,
    snapshotTimestamp: error ? null : (rawData?.timestamp ?? null),
    rows,
    spot: underlyingValue,
    atm,
    straddleInfo,
    vix: rawData?.vix || null,
    marketOpen: Boolean(mktStatus?.open && !error),
    sig,
    now,
  });

  const handleSendPayoffToMock = useCallback((payload) => {
    setPendingMultiLeg(payload);
    setActiveTab("multiLegMock");
  }, []);

  const clearPendingMultiLeg = useCallback(() => {
    setPendingMultiLeg(null);
  }, []);

  // ── 1-Click Shoonya Live Order Prompt + SL/Trail Manager ─
  // Respect selected signalMode for new live-order candidates while keeping exit management active.
  const liveOrder = useShoonyaLiveOrder({
    instrument,
    activeExpiry,
    rows,
    spot: underlyingValue,
    atm,
    sig: signalMode === "vshape" ? null : sig,
    breakoutSignals: signalMode === "vshape" ? [] : breakoutSignals,
    now,
  });

  // ── Audio alert trigger for 65%+ high-conviction breakouts ─
  const lastAlertedBreakoutRef = useRef(null);
  useEffect(() => {
    const topBreakout = breakoutSignals?.find((s) => (s.strength ?? 0) >= 65);
    if (!topBreakout) {
      lastAlertedBreakoutRef.current = null;
      return;
    }
    const key = `${instrument?.symbol}:${activeExpiry}:${topBreakout.id}`;
    if (key !== lastAlertedBreakoutRef.current) {
      lastAlertedBreakoutRef.current = key;
      if (soundEnabled) playBreakoutChime();
      sendBreakoutSignalTelegramAction({
        symbol: instrument?.symbol,
        expiry: activeExpiry,
        spot: underlyingValue,
        signal: topBreakout,
      }).catch(() => {});
    }
  }, [breakoutSignals, soundEnabled, instrument?.symbol, activeExpiry, underlyingValue]);

  // ── Telegram alert trigger for BUY CALL / BUY PUT when a mock trade opens (breakouts handled above) ─
  const seenMockTradeIdsRef = useRef(null);
  useEffect(() => {
    const todayTrades = mockTrading.todayTrades ?? [];
    if (seenMockTradeIdsRef.current === null) {
      // Seed with already-persisted trades on initial mount so reloads don't re-alert
      seenMockTradeIdsRef.current = new Set(todayTrades.map((t) => t.id));
      return;
    }
    for (const trade of todayTrades) {
      if (!trade?.id || seenMockTradeIdsRef.current.has(trade.id)) continue;
      seenMockTradeIdsRef.current.add(trade.id);
      if (trade.status !== "OPEN") continue;
      const isBreakout = String(trade.strategyLabel || "").trim().toLowerCase() === "breakout"
        || String(trade.signalKey || "").startsWith("Breakout|");
      if (isBreakout) continue;
      sendMockTradeTelegramAction(trade).catch(() => {});
    }
  }, [mockTrading.todayTrades]);

  // ── Alert-only Telegram warnings when a strong/opposite signal appears during an OPEN mock trade ─
  const sentOpenTradeWarningsRef = useRef(new Set());
  const inFlightOpenTradeWarningsRef = useRef(new Set());
  useEffect(() => {
    const openTrade = (mockTrading.todayTrades ?? []).find(
      (t) => t?.status === "OPEN"
        && t.symbol === instrument?.symbol
        && (!activeExpiry || t.expiry === activeExpiry)
    );
    if (!openTrade) return;

    const vRev = mockTrading.vReversal;
    const vRevSig = vRev?.triggered
      ? {
          rawSignal: vRev.direction === 1 ? "BUY CALL" : "BUY PUT",
          isLatched: false,
          strength: vRev.strength,
          triggerToken: vRev.triggerCandleTs,
          reason: vRev.reason,
        }
      : null;

    const candidates = signalMode === "all"
      ? [
          { label: "Chart 5m", s: chartSig },
          { label: "Scalp 5m", s: scalpSig },
          ...(vRevSig ? [{ label: "V-Reversal", s: vRevSig }] : []),
        ]
      : signalMode === "vshape"
        ? (vRevSig ? [{ label: "V-Reversal", s: vRevSig }] : [])
        : [
            { label: signalMode === "scalp" ? "Scalp 5m" : "Chart 5m", s: sig },
          ];

    const openStrength = Number.isFinite(Number(openTrade.strength)) ? Number(openTrade.strength) : 0;

    for (const { label, s } of candidates) {
      if (!s || s.isLatched) continue;
      if (s.rawSignal !== "BUY CALL" && s.rawSignal !== "BUY PUT") continue;
      const newStrength = Number(s.strength);
      if (!Number.isFinite(newStrength) || newStrength < 75) continue;

      const newSide = s.rawSignal === "BUY CALL" ? "CE" : "PE";
      const warningType = newSide !== openTrade.side
        ? "OPPOSITE"
        : newStrength >= openStrength + 10
          ? "STRONGER"
          : null;
      if (!warningType) continue;

      const triggerToken = s.triggerToken
        ?? s.emaStrategy?.entry1m?.triggerCandleTs
        ?? s.chartStrategy?.triggerCandleTs
        ?? "na";
      const key = `warn:${warningType}:${openTrade.id}:${label}:${newSide}:${triggerToken}`;
      if (sentOpenTradeWarningsRef.current.has(key) || inFlightOpenTradeWarningsRef.current.has(key)) continue;
      inFlightOpenTradeWarningsRef.current.add(key);

      sendOpenTradeSignalWarningTelegramAction({
        warningType,
        symbol: instrument?.symbol,
        expiry: activeExpiry,
        spot: underlyingValue,
        openTrade: {
          id: openTrade.id,
          side: openTrade.side,
          strike: openTrade.strike,
          entryPrice: openTrade.entryPrice,
          strength: openTrade.strength,
          strategyLabel: openTrade.strategyLabel,
          signalKey: openTrade.signalKey,
        },
        newSignal: {
          strategyLabel: label,
          side: newSide,
          rawSignal: s.rawSignal,
          strength: newStrength,
          triggerToken,
          reason: s.reason,
        },
      })
        .then((res) => {
          if (res?.sent || res?.duplicate) {
            if (sentOpenTradeWarningsRef.current.size >= 200) {
              sentOpenTradeWarningsRef.current.delete(sentOpenTradeWarningsRef.current.values().next().value);
            }
            sentOpenTradeWarningsRef.current.add(key);
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlightOpenTradeWarningsRef.current.delete(key);
        });
    }
  }, [
    mockTrading.todayTrades,
    mockTrading.vReversal,
    sig,
    chartSig,
    scalpSig,
    signalMode,
    instrument?.symbol,
    activeExpiry,
    underlyingValue,
  ]);

  // ── Handlers ─────────────────────────────────────────────
  const handleSymbolChange = useCallback((ins) => setInstrument(ins), []);
  const handleExpirySelect = useCallback((ex) => {
    setSelectedExpiry(ex);
    setActiveTab("oi");
  }, []);

  const timestamp = rawData?.timestamp ?? "—";
  const pcrVal    = sig ? parseFloat(sig.pcr) : 0;
  const pcrColor  = pcrVal > 1.2 ? C.green : pcrVal < 0.8 ? C.red : C.yellow;

  return (
    <div style={{ background: C.bg, minHeight: "100vh", color: C.text, fontFamily: "'IBM Plex Mono',monospace" }}>
      <div style={{ maxWidth: 1200, margin: "0 auto", padding: "12px 12px 24px" }}>

        {/* Live Multi-Index Quick-Switch Strip (Shoonya WS) */}
        <MultiIndexStrip
          enabled={dataSource === "shoonya"}
          activeSymbol={instrument.symbol}
          onSelectInstrument={handleSymbolChange}
        />

        {/* ═══ TOP BAR ══════════════════════════════════════ */}
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
            <SymbolPicker selected={instrument} onChange={handleSymbolChange} />

            {expiries.length > 0 && (
              <select
                aria-label="Select Expiry"
                value={activeExpiry || ""}
                onChange={(e) => setSelectedExpiry(e.target.value)}
                style={{
                  padding: "8px 10px", borderRadius: 8, cursor: "pointer",
                  border: `1px solid ${C.border}`, background: C.surface, color: C.text,
                  fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, flexShrink: 0,
                }}
              >
                {expiries.map((ex) => <option key={ex} value={ex}>{ex}</option>)}
              </select>
            )}

            <button
              onClick={() => setScalpMode((s) => !s)}
              style={{
                padding: "7px 12px", borderRadius: 7, flexShrink: 0, cursor: "pointer",
                border: `1px solid ${scalpMode ? C.yellow : C.border}`,
                background: scalpMode ? "#2d2200" : "transparent",
                color: scalpMode ? C.yellow : C.muted,
                fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, fontWeight: 600,
              }}
            >
              ⚡ {scalpMode ? "NEARBY ONLY" : "NEARBY STRIKES"}
            </button>

            {/* Collapsible Signal Controls toggle (TF, Strategy Mode, Chime) */}
            <button
              type="button"
              onClick={() => setShowSignalControls((v) => !v)}
              title="Show or hide signal timeframe, strategy mode, and sound alert controls"
              style={{
                padding: "7px 11px", borderRadius: 7, flexShrink: 0, cursor: "pointer",
                border: `1px solid ${showSignalControls ? C.blue : C.border}`,
                background: showSignalControls ? "#14253d" : "transparent",
                color: showSignalControls ? C.blue : C.muted,
                fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, fontWeight: 600,
                display: "inline-flex", alignItems: "center", gap: 6,
              }}
            >
              <span>⚙ Controls</span>
              <span style={{ fontSize: 10, color: C.text, opacity: 0.85 }}>
                {signalInterval}m · {signalMode === "all" ? "All" : signalMode === "chart" ? "Chart" : signalMode === "scalp" ? "Scalp" : "V-Shape"}{soundEnabled ? " · 🔔" : ""}
              </span>
              <span style={{ fontSize: 9 }}>{showSignalControls ? "▴" : "▾"}</span>
            </button>

            <button
              onClick={retry}
              disabled={loading}
              title="Refresh now"
              style={{
                padding: "7px 10px", borderRadius: 7, flexShrink: 0,
                border: `1px solid ${C.border}`, background: "transparent",
                color: loading ? C.muted : C.text,
                cursor: loading ? "not-allowed" : "pointer",
                fontFamily: "'IBM Plex Mono',monospace", fontSize: 13, opacity: loading ? 0.5 : 1,
              }}
            >
              ↺
            </button>

            <div style={{ marginLeft: "auto" }}>
              {loading   ? <span style={{ fontSize: 10, color: C.blue }}>● Loading…</span>
             : fetchedAt ? <RefreshCountdown fetchedAt={fetchedAt} timestamp={error ? null : rawData?.timestamp} now={now} marketOpen={Boolean(mktStatus?.open && !error)} />
             : null}
            </div>
          </div>

          {/* Collapsible advanced signal controls bar */}
          {showSignalControls && (
            <div style={{
              display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
              padding: "8px 10px", marginBottom: 8, borderRadius: 8,
              background: C.surface, border: `1px solid ${C.border}`,
            }}>
              {/* Signal Candle Timeframe Selector (Scalping vs Swing) */}
              <div
                title="Signal candle timeframe: 1m/3m for fast scalping, 5m/15m for swing"
                style={{
                  display: "flex", alignItems: "center", gap: 2, flexShrink: 0,
                  border: `1px solid ${C.border}`, borderRadius: 7, padding: 2, background: C.bg,
                }}
              >
                <span style={{ fontSize: 10, color: C.muted, padding: "0 5px", fontWeight: 600 }}>TF</span>
                {[
                  { id: 1, label: "1m" },
                  { id: 3, label: "3m" },
                  { id: 5, label: "5m" },
                  { id: 15, label: "15m" },
                ].map((tf) => {
                  const active = signalInterval === tf.id;
                  return (
                    <button
                      key={tf.id}
                      type="button"
                      onClick={() => setSignalInterval(tf.id)}
                      style={{
                        border: 0, borderRadius: 5, padding: "5px 8px", cursor: "pointer",
                        background: active ? "#14253d" : "transparent",
                        color: active ? C.blue : C.muted,
                        fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, fontWeight: active ? 700 : 500,
                      }}
                    >
                      {tf.label}
                    </button>
                  );
                })}
              </div>

              {/* Strategy Mode Toggle: All (parallel) vs Chart 5m vs Scalp 5m vs V-Shape */}
              <div
                title="Strategy mode: All runs Chart 5m, Scalp 5m, and V-Shape in parallel and tags Telegram/mock trades by strategy"
                style={{
                  display: "flex", alignItems: "center", gap: 2, flexShrink: 0,
                  border: `1px solid ${signalMode === "all" ? C.green : signalMode === "chart" ? "#2dd4bf" : signalMode === "vshape" ? C.purple : C.yellow}`,
                  borderRadius: 7, padding: 2, background: C.bg,
                }}
              >
                {[
                  { id: "all", label: "All", activeBg: "#0d2a16", activeColor: C.green },
                  { id: "chart", label: "Chart 5m", activeBg: "#0d2b24", activeColor: "#2dd4bf" },
                  { id: "scalp", label: "Scalp 5m", activeBg: "#2e240b", activeColor: C.yellow },
                  { id: "vshape", label: "V-Shape", activeBg: "#241336", activeColor: C.purple },
                ].map((m) => {
                  const active = signalMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setSignalMode(m.id)}
                      style={{
                        border: 0, borderRadius: 5, padding: "5px 8px", cursor: "pointer",
                        background: active ? m.activeBg : "transparent",
                        color: active ? m.activeColor : C.muted,
                        fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, fontWeight: active ? 700 : 500,
                      }}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>

              {/* Sound Toggle (Point 4) */}
              <button
                onClick={toggleSound}
                title={soundEnabled ? "Breakout audio alerts: ON (Chime on >=80% strength)" : "Breakout audio alerts: OFF"}
                style={{
                  padding: "6px 11px", borderRadius: 7, flexShrink: 0, cursor: "pointer",
                  border: `1px solid ${soundEnabled ? C.green : C.border}`,
                  background: soundEnabled ? "#0d2a16" : "transparent",
                  color: soundEnabled ? C.green : C.muted,
                  fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, fontWeight: 600,
                }}
              >
                {soundEnabled ? "🔔 Chime: ON" : "🔕 Chime: OFF"}
              </button>
            </div>
          )}

          {/* Title row */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 20, fontWeight: 800, color: isIndex ? C.blue : C.purple }}>
              {instrument.symbol}
            </span>
            {underlyingValue > 0 && (
              <span style={{ fontSize: 18, fontWeight: 700, color: C.text }}>
                ₹{underlyingValue.toLocaleString("en-IN")}
              </span>
            )}
            <span style={{ fontSize: 11, color: C.muted }}>{instrument.name}</span>
            <Link
              href={`/?symbol=${encodeURIComponent(instrument.symbol)}`}
              title={`Open ${instrument.symbol} in Interactive Candlestick Chart`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "3px 8px",
                borderRadius: 5,
                fontSize: 11,
                fontWeight: 600,
                background: C.surface2,
                color: C.blue,
                border: `1px solid ${C.border}`,
                textDecoration: "none",
                marginLeft: 4,
              }}
            >
              📈 Chart ↗
            </Link>
            <Link
              href={`/TradingView?symbol=NSE:${encodeURIComponent(instrument.symbol)}`}
              title={`Open ${instrument.symbol} in TradingView`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "3px 8px",
                borderRadius: 5,
                fontSize: 11,
                fontWeight: 600,
                background: C.surface2,
                color: C.text,
                border: `1px solid ${C.border}`,
                textDecoration: "none",
              }}
            >
              ⚡ TradingView ↗
            </Link>
            <span style={{ fontSize: 10, color: C.muted, marginLeft: "auto" }}>{timestamp}</span>
          </div>

          {/* Meta pills */}
          <div style={{ marginTop: 4, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {/* Live Data Source / Fallback indicator */}
            <span
              title={
                dataSource === "shoonya"
                  ? (isWsConnected
                      ? `Streaming live ticks via Shoonya WebSocket · ${wsHealth?.ticksPerMin ?? 0} ticks/min${wsHealth?.lastTickAt ? ` · last tick ${Math.max(0, Math.round((now - wsHealth.lastTickAt) / 1000))}s ago` : ""}`
                      : `Shoonya WebSocket: ${wsStatus}`)
                  : "Shoonya offline or unconfigured. Operating on NSE fallback with 30s auto-refresh."
              }
              style={{
                fontSize: 10,
                fontWeight: 600,
                padding: "2px 8px",
                borderRadius: 4,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                background:
                  dataSource === "shoonya"
                    ? (isWsConnected ? "#052e16" : "#2d2200")
                    : "#2a1e05",
                color:
                  dataSource === "shoonya"
                    ? (isWsConnected ? C.green : C.yellow)
                    : C.yellow,
                border: `1px solid ${
                  dataSource === "shoonya"
                    ? (isWsConnected ? "#14532d" : "#713f12")
                    : "#713f12"
                }`,
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: "50%",
                  background:
                    dataSource === "shoonya"
                      ? (isWsConnected ? C.green : C.yellow)
                      : C.yellow,
                  boxShadow:
                    dataSource === "shoonya" && isWsConnected
                      ? `0 0 6px ${C.green}`
                      : "none",
                  display: "inline-block",
                }}
              />
              {dataSource === "shoonya"
                ? (isWsConnected ? "Shoonya (Live WS)" : "Shoonya (Connecting…)")
                : (rawData?.shoonyaAuthExpired ? "Shoonya Token Expired · NSE Fallback" : "NSE (Fallback · 30s)")}
            </span>

            <ShoonyaAuthControl
              dataSource={dataSource}
              isWsConnected={isWsConnected}
              authExpired={Boolean(rawData?.shoonyaAuthExpired)}
              authStatus={rawData?.shoonyaStatus || null}
              onConnected={retry}
            />

            {rawData?.vix?.value > 0 && (
              <span
                title={`Live India VIX via Shoonya${rawData.vix.close > 0 ? ` (Prev close: ${rawData.vix.close.toFixed(2)})` : ""}`}
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: "2px 8px",
                  borderRadius: 4,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  background: rawData.vix.percentChange >= 2 ? "#2d1212" : rawData.vix.percentChange <= -2 ? "#052e16" : C.surface2,
                  color: rawData.vix.percentChange > 0 ? C.red : rawData.vix.percentChange < 0 ? C.green : C.yellow,
                  border: `1px solid ${rawData.vix.percentChange > 0 ? "#7f1d1d" : rawData.vix.percentChange < 0 ? "#14532d" : C.border}`,
                }}
              >
                VIX {rawData.vix.value.toFixed(2)}
                {Number.isFinite(rawData.vix.percentChange) && rawData.vix.percentChange !== 0 && (
                  <span>
                    ({rawData.vix.percentChange > 0 ? "+" : ""}{rawData.vix.percentChange.toFixed(2)}%)
                  </span>
                )}
              </span>
            )}

            <span style={{ fontSize: 10, background: C.surface2, color: C.muted, padding: "2px 8px", borderRadius: 4 }}>
              Lot size: <b style={{ color: C.text }}>{instrument.lot}</b>
            </span>
            {activeExpiry && (() => {
              const dte = getDteBadge(activeExpiry, now);
              return (
                <>
                  <span style={{ fontSize: 10, background: "#1a0a1a", color: C.purple, padding: "2px 8px", borderRadius: 4 }}>
                    Expiry: {activeExpiry}
                  </span>
                  {dte && (
                    <span
                      title="Time remaining until expiry close (15:30 IST)"
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        background: dte.bg,
                        color: dte.color,
                        border: `1px solid ${dte.color}44`,
                        padding: "2px 8px",
                        borderRadius: 4,
                      }}
                    >
                      ⏳ {dte.label}
                    </span>
                  )}
                </>
              );
            })()}
            {scalpMode && (
              <span style={{ fontSize: 10, background: "#2d2200", color: C.yellow, padding: "2px 8px", borderRadius: 4 }}>
                Showing ±{activeRange} points from current price
              </span>
            )}
          </div>
        </div>

        {/* Data Stale Warning (Point 2) */}
        <DataStaleWarning timestamp={error ? null : rawData?.timestamp} now={now} marketOpen={mktStatus?.open && !error} />

        {/* ═══ ERROR / LOADING ══════════════════════════════ */}
        {error && <ErrorPanel error={error} onRetry={retry} instrument={instrument} />}
        {loading && !rawData && <LoadingSkeleton />}

        {/* ═══ MAIN CONTENT ════════════════════════════════ */}
        {rawData && (
          <>
            {/* Buyer Cockpit Action Card (Point 1) */}
            <BreakoutActionCard
              breakoutSignals={breakoutSignals}
              rows={rows}
              spot={underlyingValue}
              atm={atm}
              activeExpiry={activeExpiry}
              sig={sig}
              lotSize={instrument.lot}
              instrument={instrument}
            />

            {sig && <SignalBanner sig={sig} atm={atm} maxPain={maxPain} spot={underlyingValue} />}
            <PositionPanel
              key={`${instrument.symbol}:${activeExpiry}`}
              sig={sig}
              rows={rows}
              spot={underlyingValue}
              storageKey={`${instrument.symbol}:${activeExpiry}:main`}
              timestamp={error ? null : rawData.timestamp}
              now={now}
              marketOpen={mktStatus?.open}
              expiry={activeExpiry}
              isCommodity={isCommodity}
              isShoonya={dataSource === "shoonya"}
            />
            {/* Collapsible secondary context: Zones, ATM Straddle, Expiry Gamma Watch */}
            <div style={{ marginBottom: 10 }}>
              <button
                type="button"
                onClick={() => setShowMarketContext((v) => !v)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                  padding: "7px 12px",
                  borderRadius: 8,
                  border: `1px solid ${C.border}`,
                  background: C.surface,
                  color: C.muted,
                  cursor: "pointer",
                  fontFamily: "'IBM Plex Mono',monospace",
                  fontSize: 11,
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, color: C.text }}>
                  <span>{showMarketContext ? "▾" : "▸"} Market Context</span>
                  <span style={{ fontSize: 10, color: C.muted, fontWeight: 400 }}>
                    Zones · ATM Straddle · Gamma Watch
                  </span>
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 10 }}>
                  {straddleInfo && (
                    <span>
                      Straddle <b style={{ color: C.text }}>₹{straddleInfo.straddlePremium.toFixed(1)}</b>{" "}
                      <span style={{ color: C.blue }}>(±{straddleInfo.expectedMovePts} pts)</span>
                    </span>
                  )}
                  {sig && (
                    <span>
                      PCR <b style={{ color: pcrColor }}>{sig.pcr}</b>
                    </span>
                  )}
                  {maxPain > 0 && (
                    <span>
                      Max Pain <b style={{ color: C.yellow }}>{maxPain}</b>
                    </span>
                  )}
                </span>
              </button>
              {showMarketContext && (
                <div style={{ marginTop: 8 }}>
                  {sig && <ZoneBadges sig={sig} />}
                  {straddleInfo && <StraddleBanner straddleInfo={straddleInfo} lotSize={instrument.lot} />}
                  <ExpiryGammaWatch rows={rows} spot={underlyingValue} tYears={tYears} candles={candles} expiry={activeExpiry} />
                </div>
              )}
            </div>

            {/* Grouped Tab bar (UI-only organization; internal activeTab IDs preserved) */}
            {(() => {
              const activeGroupId = getTabGroup(activeTab);
              const visibleGroups = TAB_GROUPS.filter((g) => g.id !== "expiry" || !isIndex);
              const currentGroup = visibleGroups.find((g) => g.id === activeGroupId) ?? visibleGroups[0];
              const totalMockOpen = (mockTrading.stats.openCount || 0) + (multiLegMock.stats.openCount || 0);
              const tabLabels = {
                oi: "OI Chart",
                doi: "ΔOI Activity",
                oiTimeline: "OI Timeline",
                ivTracker: "IV Tracker",
                trend: "🎯 Max Pain & PCR",
                table: "Strike Table",
                candle: "🕯️ Candle Chart",
                optionPremium: "Option Premium",
                breakout: `⚡ Breakouts${breakoutSignals.length ? ` (${breakoutSignals.length})` : ""}`,
                unusual: "🔥 Unusual Vol/OI",
                inst: "🧠 Smart Money",
                nextday: "🔮 3:15 Next-Day Setup",
                mock: `🧪 Mock Trading${mockTrading.trades.length ? ` (${mockTrading.stats.openCount > 0 ? `${mockTrading.stats.openCount} Open · ` : ""}${mockTrading.stats.netPnlRs >= 0 ? "+" : "-"}₹${Math.abs(Math.round(mockTrading.stats.netPnlRs))})` : ""}`,
                multiLegMock: `🧩 Multi-Leg Mock${multiLegMock.trades.length ? ` (${multiLegMock.stats.openCount > 0 ? `${multiLegMock.stats.openCount} Open · ` : ""}${multiLegMock.stats.netPnlRs >= 0 ? "+" : "-"}₹${Math.abs(Math.round(multiLegMock.stats.netPnlRs))})` : ""}`,
                payoff: "📐 Payoff",
                expiry: "All Expiries",
              };
              const availableSubTabs = currentGroup.tabs.filter(
                (t) => t !== "nextday" || instrument.symbol === "NIFTY"
              );

              return (
                <div style={{ marginBottom: 10 }}>
                  {/* Primary group row */}
                  <div style={{ display: "flex", gap: 4, borderBottom: `1px solid ${C.border}`, paddingBottom: 6, flexWrap: "wrap" }}>
                    {visibleGroups.map((g) => {
                      const isActive = g.id === currentGroup.id;
                      const badge = g.id === "signals" && breakoutSignals.length > 0
                        ? ` (${breakoutSignals.length})`
                        : g.id === "trade" && totalMockOpen > 0
                          ? ` (${totalMockOpen} open)`
                          : "";
                      return (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => {
                            if (g.id !== currentGroup.id) {
                              const nextTab = g.tabs.find((t) => t !== "nextday" || instrument.symbol === "NIFTY") ?? g.tabs[0];
                              setActiveTab(nextTab);
                            }
                          }}
                          style={{
                            padding: "6px 14px",
                            borderRadius: 6,
                            border: `1px solid ${isActive ? C.blue : C.border}`,
                            background: isActive ? "#14253d" : C.surface,
                            color: isActive ? C.text : C.muted,
                            cursor: "pointer",
                            fontFamily: "'IBM Plex Mono',monospace",
                            fontSize: 11,
                            fontWeight: isActive ? 700 : 600,
                          }}
                        >
                          {g.label}{badge}
                        </button>
                      );
                    })}
                  </div>

                  {/* Secondary sub-tab row */}
                  {availableSubTabs.length > 1 && (
                    <div style={{ display: "flex", gap: 3, paddingTop: 6, flexWrap: "wrap" }}>
                      {availableSubTabs.map((id) => (
                        <Tab
                          key={id}
                          id={id}
                          label={tabLabels[id]}
                          activeTab={activeTab}
                          setActiveTab={setActiveTab}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Refresh overlay */}
            <motion.div
              style={{ position: "relative" }}
              layout
              transition={{ duration: 0.22 }}
            >
              {loading && rawData && (
                <div style={{
                  position: "absolute", inset: 0, zIndex: 10, borderRadius: 10,
                  background: `${C.bg}55`, display: "flex", alignItems: "center", justifyContent: "center",
                  backdropFilter: "blur(1px)",
                }}>
                  <span style={{ color: C.blue, fontSize: 11 }}>● Refreshing data…</span>
                </div>
              )}

              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={activeTab}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -5 }}
                  transition={{ duration: 0.2 }}
                >
                  {activeTab === "oi"      && <OIChart chartData={chartData} atm={atm} maxPain={maxPain} sig={sig} />}
                  {activeTab === "candle"  && (
                    <OptionSpotChart
                      instrument={instrument}
                      spot={underlyingValue}
                      atm={atm}
                      maxPain={maxPain}
                      sig={sig}
                      straddleInfo={straddleInfo}
                    />
                  )}
                  {activeTab === "optionPremium" && (
                    <OptionPremiumChart
                      instrument={instrument}
                      activeExpiry={activeExpiry}
                      expiries={expiries}
                      atm={atm}
                      rows={rows}
                      spot={underlyingValue}
                      externalSelection={premiumSelection}
                    />
                  )}
                  {activeTab === "doi"     && <DeltaOIChart chartData={chartData} atm={atm} />}
                  {activeTab === "oiTimeline" && <OITimeline snapshots={snapshots} rows={rows} atm={atm} now={now} />}
                  {activeTab === "ivTracker" && <IVChangeTracker snapshots={snapshots} rows={rows} atm={atm} now={now} />}
                  {activeTab === "trend"   && (
                    <MaxPainPcrTracker
                      instrument={instrument}
                      activeExpiry={activeExpiry}
                      rows={rows}
                      fullOI={rawData?.fullOI}
                      isIndex={isIndex}
                      underlyingValue={underlyingValue}
                      atm={atm}
                      pcr={pcr}
                      maxPain={maxPain}
                      fetchedAt={fetchedAt} timestamp={error ? null : rawData.timestamp} now={now} marketOpen={mktStatus?.open && !error}
                    />
                  )}
                  {activeTab === "table"   && sig && (
                    <StrikeTable
                      displayRows={displayRows}
                      rows={rows}
                      atm={atm}
                      sig={sig}
                      spot={underlyingValue}
                      tYears={tYears}
                      lotSize={instrument.lot}
                      snapshots={snapshots}
                      timestamp={error ? null : rawData?.timestamp}
                      now={now}
                      onOpenChart={handleOpenStrikeChart}
                      onOpenOrder={dataSource === "shoonya" ? liveOrder.openConfirmForStrike : null}
                    />
                  )}
                  {activeTab === "payoff"  && (
                    <PayoffBuilder
                      rows={rows}
                      spot={underlyingValue}
                      atm={atm}
                      lotSize={instrument.lot}
                      straddleInfo={straddleInfo}
                      vix={rawData?.vix || null}
                      marketOpen={Boolean(mktStatus?.open && !error)}
                      sig={sig}
                      onSendToMock={handleSendPayoffToMock}
                    />
                  )}
                  {activeTab === "inst"    && (
                    <InstitutionalPanel
                      rows={rows} prevRows={prevRows}
                      timestamp={error ? null : rawData.timestamp} prevTimestamp={prevRawData?.timestamp}
                      expiry={activeExpiry} prevExpiry={isIndex ? prevRawData?.expiry : activeExpiry}
                      candles={candles} now={now} marketOpen={mktStatus?.open && !error}
                      spot={underlyingValue} atm={atm} maxPain={maxPain} pcr={pcr} sig={sig}
                    />
                  )}
                  {activeTab === "nextday" && instrument.symbol === "NIFTY" && <NextDaySignalPanel rows={rows} spot={underlyingValue}
                    timestamp={error ? null : rawData.timestamp} candles={candles} now={now} marketOpen={mktStatus?.open} expiry={activeExpiry} sig={sig} />}
                  {activeTab === "breakout" && <BreakoutPanel signals={breakoutSignals} fetchedAt={fetchedAt} />}
                  {activeTab === "unusual" && (
                    <UnusualActivityPanel
                      rows={rows}
                      atm={atm}
                      snapshots={snapshots}
                      timestamp={error ? null : rawData?.timestamp}
                      now={now}
                      onOpenChart={handleOpenStrikeChart}
                    />
                  )}
                  {activeTab === "mock" && <MockTradingPanel {...mockTrading} liveOrder={liveOrder} now={now} />}
                  {activeTab === "multiLegMock" && (
                    <MultiLegMockPanel
                      {...multiLegMock}
                      rows={rows}
                      spot={underlyingValue}
                      atm={atm}
                      pendingPreset={pendingMultiLeg}
                      onClearPendingPreset={clearPendingMultiLeg}
                    />
                  )}
                  {activeTab === "expiry" && !isIndex && (
                    <ExpiryCards
                      rawData={rawData} expiries={expiries} activeExpiry={activeExpiry}
                      instrument={instrument} onSelectExpiry={handleExpirySelect}
                    />
                  )}
                </motion.div>
              </AnimatePresence>
            </motion.div>

            {/* Footer */}
            <div style={{
              display: "flex", alignItems: "center", justifyContent: "space-between",
              flexWrap: "wrap", gap: 8, fontSize: 10, color: C.muted,
              marginTop: 4, paddingTop: 8, borderTop: `1px solid ${C.border}`,
            }}>
              <span>Last updated: {timestamp}</span>
              <span style={{
                padding: "1px 7px", borderRadius: 4, fontSize: 9, fontWeight: 700, letterSpacing: 0.5,
                background: mktStatus?.open ? "#0d2a16" : "#1c2128",
                color:      mktStatus?.open ? "#3fb950" : "#8b949e",
                border:     `1px solid ${mktStatus?.open ? "#3fb95044" : "#30363d"}`,
              }}>
                {mktStatus?.label ?? "—"}
              </span>
            </div>
          </>
        )}
      </div>

      {/* Shoonya 1-Click Live Order Confirmation Popup */}
      <OrderConfirmModal
        pendingSignal={liveOrder.pendingSignal}
        availableMargin={liveOrder.availableMargin}
        marginError={liveOrder.marginError}
        submitting={liveOrder.submitting}
        orderError={liveOrder.orderError}
        defaultLots={mockTrading.lots}
        now={now}
        onConfirm={liveOrder.confirmAndBuy}
        onCancel={liveOrder.cancelPendingSignal}
      />
    </div>
  );
}
