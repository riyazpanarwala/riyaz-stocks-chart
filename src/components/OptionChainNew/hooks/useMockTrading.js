import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { strikePitch } from "../utils/parsers.js";
import { liquidQuote } from "../utils/tradeRules.js";
import { resolveLockedPlan, selectRecommendedOption } from "../utils/breakoutPlan.js";
import { evaluateVReversal, V_REVERSAL_CONFIG } from "../utils/vReversalDetector.js";
import { marketTimestamp } from "../utils/tradeRules.js";
import {
  canAutoEnterMockTrade,
  closeMockTradeManually,
  computeMockStats,
  createMockTrade,
  evaluateMockTradeTick,
  getAutoMockBlockStatus,
  getTradingDateKey,
  isPlausibleOptionPrice,
} from "../utils/mockTrading.js";

const SETTINGS_KEY = "mock-trading-settings";
const LEDGER_PREFIX = "mock-trades-ledger:";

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

function listLedgerDates(todayKey) {
  const dates = new Set([todayKey]);
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LEDGER_PREFIX)) {
        const d = k.slice(LEDGER_PREFIX.length);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) dates.add(d);
      }
    }
  } catch { /* ignore */ }
  return Array.from(dates).sort((a, b) => b.localeCompare(a));
}

export function useMockTrading({
  instrument,
  activeExpiry,
  rows = [],
  spot = 0,
  atm = 0,
  pcr = null,
  sig = null,
  breakoutSignals = [],
  candles5m = [],
  snapshots = [],
  signalMode = "all",
  marketOpen = true,
  now = Date.now(),
}) {
  const todayDateKey = getTradingDateKey(now);
  const ledgerKey = `${LEDGER_PREFIX}${todayDateKey}`;

  const [trades, setTrades] = useState(() => readStorage(ledgerKey, []));
  const [selectedDateKey, setSelectedDateKey] = useState(todayDateKey);
  const [autoMock, setAutoMock] = useState(() => readStorage(SETTINGS_KEY, { autoMock: true, lots: 1 }).autoMock ?? true);
  const [lots, setLots] = useState(() => readStorage(SETTINGS_KEY, { autoMock: true, lots: 1 }).lots ?? 1);
  const [pauseOverrideDate, setPauseOverrideDate] = useState(
    () => readStorage(SETTINGS_KEY, { autoMock: true, lots: 1, pauseOverrideDate: null }).pauseOverrideDate ?? null
  );
  const pauseOverride = pauseOverrideDate === todayDateKey;
  const lastEnteredSignalRef = useRef(null);
  const signalFirstSeenRef = useRef({ key: null, at: null });

  // Persist settings
  useEffect(() => {
    writeStorage(SETTINGS_KEY, { autoMock, lots, pauseOverrideDate });
  }, [autoMock, lots, pauseOverrideDate]);

  // Persist trades for today
  useEffect(() => {
    writeStorage(ledgerKey, trades);
  }, [ledgerKey, trades]);

  // Evaluate V-shape reversal detector separately from Chart 5m pullback rules
  const vReversal = useMemo(() => {
    if (!marketOpen || !candles5m?.length || !(spot > 0)) return null;
    const result = evaluateVReversal({
      candles5m,
      snapshots,
      spot,
      pcr,
      now,
      isIndex: instrument?.type === "index",
      isCommodity: instrument?.type === "commodity",
    });
    if (!result?.triggered) return result;
    const ts = marketTimestamp(result.triggerCandleTs);
    if (!Number.isFinite(ts) || now - ts > V_REVERSAL_CONFIG.maxCandleAgeMs) {
      return { ...result, triggered: false, stage: "STALE", blocker: "V-reversal trigger bar is older than 10m" };
    }
    return result;
  }, [marketOpen, candles5m, snapshots, spot, pcr, now, instrument?.type]);

  // Derive current active signal & plan whenever a directional signal is generated
  const activeSignalCandidate = useMemo(() => {
    if (!marketOpen || !rows?.length || !(spot > 0)) return null;
    const allowBreakout = signalMode !== "vshape";
    const allowChart = signalMode === "all" || signalMode === "chart" || signalMode === "scalp" || signalMode === "both";
    const allowVReversal = signalMode === "all" || signalMode === "vshape" || signalMode === "both";

    // Only BULLISH_BREAKOUT / BEARISH_BREAKDOWN (strength 85) confirm a level breakout;
    // BULLISH_MOMENTUM / BEARISH_MOMENTUM are always emitted at strength 60 (non-confirming).
    const activeBreakout = allowBreakout
      ? breakoutSignals.find(
          (s) => (s.strength ?? 0) >= 65 && ["BULLISH_BREAKOUT", "BEARISH_BREAKDOWN"].includes(s.type)
        )
      : null;
    const hasChartDirectional = allowChart && !activeBreakout && !sig?.isLatched && (sig?.rawSignal === "BUY CALL" || sig?.rawSignal === "BUY PUT") && (sig?.strength ?? 0) >= 65;
    const activeVReversal = allowVReversal && !activeBreakout && !hasChartDirectional && vReversal?.triggered ? vReversal : null;

    const pitch = strikePitch(rows, spot) || (instrument?.type === "index" ? 50 : 10);
    const isBull = activeBreakout
      ? activeBreakout.type.includes("BULLISH")
      : activeVReversal
        ? activeVReversal.direction === 1
        : (allowChart && !sig?.isLatched && sig?.rawSignal === "BUY CALL");
    const isBear = activeBreakout
      ? activeBreakout.type.includes("BEARISH")
      : activeVReversal
        ? activeVReversal.direction === -1
        : (allowChart && !sig?.isLatched && sig?.rawSignal === "BUY PUT");
    if (!isBull && !isBear) return null;

    const strength = activeBreakout
      ? activeBreakout.strength
      : activeVReversal
        ? activeVReversal.strength
        : (sig?.strength ?? 0);
    if (!activeBreakout && !activeVReversal && strength < 65) return null;

    const selection = selectRecommendedOption({
      rows,
      atm,
      pitch,
      isBull,
      isBear,
      activeBreakout,
      lotSize: instrument?.lot ?? 1,
    });
    if (!selection || !selection.quote?.valid) return null;

    const { strike: recommendedStrike, side, ltp, ask, estDelta } = selection;
    const isScalp = !activeBreakout && !activeVReversal && sig?.emaStrategy?.mode === "scalp";
    const strategyLabel = activeBreakout
      ? "Breakout"
      : activeVReversal
        ? "V-Reversal"
        : sig?.chartStrategy
          ? "Chart 5m"
          : isScalp
            ? "Scalp 5m"
            : (sig?.strategyLabel ?? "Directional");
    const triggerToken = activeBreakout?.id
      ?? activeVReversal?.triggerCandleTs
      ?? sig?.emaStrategy?.entry1m?.triggerCandleTs
      ?? sig?.chartStrategy?.triggerCandleTs
      ?? "";
    const signalKey = `${strategyLabel}|${instrument.symbol}|${activeExpiry ?? "near"}|${side}|${recommendedStrike}${triggerToken ? `|${triggerToken}` : ""}`;
    const minOptRiskPct = isScalp ? 0.16 : 0.12;
    const maxOptRiskPct = 0.20;
    const spotStopOverride = activeVReversal && Number.isFinite(activeVReversal.stopSpot)
      ? activeVReversal.stopSpot
      : (!activeBreakout && Number.isFinite(sig?.tradePlan?.invalidationSpot)
        ? sig.tradePlan.invalidationSpot
        : null);
    // Only reuse sig.tradePlan's option prices verbatim when the selected strike matches sig.contract.strike;
    // otherwise (e.g. 1-ITM selected while sig.tradePlan is ATM) price SL/T1/T2 off the selected strike's own ask/ltp.
    const matchingSignalPlan =
      !activeBreakout && !activeVReversal && sig?.contract?.strike === recommendedStrike
        ? (sig?.tradePlan ?? null)
        : null;
    const plan = resolveLockedPlan(null, {
      hasAction: true,
      signalKey,
      isBull,
      spot,
      pitch,
      ltp,
      ask,
      estDelta,
      minOptRiskPct,
      maxOptRiskPct,
      spotStopOverride,
      exactSpotStop: Boolean(activeVReversal),
      signalPlan: matchingSignalPlan,
      now,
    });

    // Reject entries where the live exit price (bid, else ltp) is already at or below optStop
    // (prevents instant 0-second stop-outs caused by stale LTP or wide expiry-day bid-ask mismatch).
    const liveExitRef = selection.quote?.bid > 0 ? selection.quote.bid : ltp;
    if (!(liveExitRef > 0) || !(plan?.optStop > 0) || liveExitRef <= plan.optStop) {
      return {
        rejected: true,
        rejectCode: "STOP_ALREADY_BREACHED",
        rejectLabel: `Live bid (₹${liveExitRef > 0 ? liveExitRef.toFixed(1) : "0"}) ≤ optStop (₹${plan?.optStop ?? 0})`,
        rejectDetail: `Skipped ${instrument.symbol} ${recommendedStrike} ${side}: live exit price is already at or below stop-loss.`,
        signalKey,
        symbol: instrument.symbol,
        expiry: activeExpiry ?? "Near",
        side,
        strike: recommendedStrike,
      };
    }

    return {
      signalKey,
      symbol: instrument.symbol,
      expiry: activeExpiry ?? "Near",
      side,
      strike: recommendedStrike,
      lotSize: instrument.lot ?? 1,
      strength,
      strategyLabel,
      triggerTitle: activeBreakout?.title
        ?? (activeVReversal ? `[V-Reversal] ${activeVReversal.reason}` : `[${strategyLabel}] ${sig?.reason ?? "Directional Signal"}`),
      plan,
    };
  }, [rows, spot, atm, sig, breakoutSignals, vReversal, signalMode, instrument, activeExpiry, marketOpen, now]);

  // Expose only non-rejected signal plans as actionable activeSignalInfo
  const activeSignalRejection = activeSignalCandidate?.rejected ? activeSignalCandidate : null;
  const activeSignalInfo = activeSignalCandidate?.rejected ? null : activeSignalCandidate;

  const autoMockStatus = useMemo(
    () => getAutoMockBlockStatus(trades, { now, strength: activeSignalInfo?.strength, overridePause: pauseOverride }),
    [trades, now, activeSignalInfo?.strength, pauseOverride]
  );

  // Track when each signalKey first became eligible and reset refs when signal clears
  // or while auto-mock is blocked (so cooldown expiry doesn't reject a still-active setup as stale).
  useEffect(() => {
    if (!activeSignalInfo) {
      lastEnteredSignalRef.current = null;
      signalFirstSeenRef.current = { key: null, at: null };
      return;
    }
    if (autoMockStatus.blocked || signalFirstSeenRef.current.key !== activeSignalInfo.signalKey) {
      signalFirstSeenRef.current = { key: activeSignalInfo.signalKey, at: now };
    }
  }, [activeSignalInfo, autoMockStatus.blocked, now]);

  // Auto-enter mock trade whenever Auto-Mock is ON, signal is fresh, and no other trade is currently open
  useEffect(() => {
    if (!autoMock || !activeSignalInfo || !marketOpen) return;
    const { signalKey } = activeSignalInfo;
    if (lastEnteredSignalRef.current === signalKey) return;

    const signalFirstSeenAt =
      signalFirstSeenRef.current.key === signalKey ? signalFirstSeenRef.current.at : now;

    if (!canAutoEnterMockTrade(trades, signalKey, lastEnteredSignalRef.current, {
      now,
      signalFirstSeenAt,
      strength: activeSignalInfo.strength,
      overridePause: pauseOverride,
    })) return;

    lastEnteredSignalRef.current = signalKey;
    const trade = createMockTrade({
      ...activeSignalInfo,
      lots,
      now,
    });
    setTrades((prev) => {
      if (prev.some((t) => t.status === "OPEN" || t.signalKey === signalKey)) return prev;
      return [trade, ...prev];
    });
  }, [autoMock, activeSignalInfo, marketOpen, trades, lots, pauseOverride, now]);

  // Map live option prices for all open trades matching current symbol & expiry
  const livePricesById = useMemo(() => {
    const map = {};
    for (const t of trades) {
      if (t.status !== "OPEN") continue;
      if (t.symbol !== instrument?.symbol) continue;
      if (activeExpiry && t.expiry !== activeExpiry) continue;
      const leg = rows.find((r) => r.strikePrice === t.strike)?.[t.side];
      const quote = liquidQuote(leg);
      const live = quote.bid > 0 ? quote.bid : (leg?.lastPrice ?? 0);
      if (isPlausibleOptionPrice(live, t.entryPrice, spot)) map[t.id] = live;
    }
    return map;
  }, [trades, rows, instrument?.symbol, activeExpiry, spot]);

  // Evaluate open trades tick-by-tick for SL / T1-Trail / T2 / 40-min Time Stop,
  // and auto-square-off at the intraday cutoff (15:20 IST, or 23:20 IST for MCX)
  useEffect(() => {
    const isCommodity = instrument?.type === "commodity";
    const cutoff = isCommodity ? "23:20" : "15:20";
    let istTime = "";
    try {
      istTime = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(now);
    } catch { /* ignore */ }
    const pastEodCutoff = Boolean(istTime && istTime >= cutoff);

    if ((!rows?.length || !(spot > 0)) && !pastEodCutoff) return;
    setTrades((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        if (t.status !== "OPEN") return t;
        if (t.symbol !== instrument?.symbol) return t;
        if (activeExpiry && t.expiry !== activeExpiry) return t;
        const leg = rows.find((r) => r.strikePrice === t.strike)?.[t.side];
        const quote = liquidQuote(leg);
        const liveOptionPrice = quote.bid > 0 ? quote.bid : (leg?.lastPrice ?? 0);
        if (pastEodCutoff) {
          changed = true;
          return closeMockTradeManually(t, {
            spot: spot > 0 ? spot : t.entrySpot,
            liveOptionPrice: isPlausibleOptionPrice(liveOptionPrice, t.entryPrice, spot) ? liveOptionPrice : t.entryPrice,
            reason: "EOD_AUTO_SQUARE_OFF",
            now,
          });
        }
        const sameDirectionSignal = Boolean(activeSignalInfo && activeSignalInfo.side === t.side);
        const oppositeSignal = Boolean(activeSignalInfo && activeSignalInfo.side !== t.side);
        const updated = evaluateMockTradeTick(t, {
          spot,
          liveOptionPrice,
          now,
          sameDirectionSignal,
          oppositeSignal,
        });
        if (updated !== t) changed = true;
        return updated;
      });
      return changed ? next : prev;
    });
  }, [rows, spot, instrument?.symbol, instrument?.type, activeExpiry, activeSignalInfo, now]);

  const placeManualMockTrade = useCallback(() => {
    if (!activeSignalInfo) return false;
    let placed = false;
    setTrades((prev) => {
      if (prev.some((t) => t.status === "OPEN")) return prev;
      placed = true;
      const trade = createMockTrade({
        ...activeSignalInfo,
        lots,
        now: Date.now(),
      });
      return [trade, ...prev];
    });
    return placed;
  }, [activeSignalInfo, lots]);

  const closeTrade = useCallback((tradeId) => {
    const ts = Date.now();
    setTrades((prev) =>
      prev.map((t) => {
        if (t.id !== tradeId || t.status !== "OPEN") return t;
        const live = livePricesById[t.id] ?? 0;
        return closeMockTradeManually(t, {
          spot: t.symbol === instrument?.symbol ? spot : t.entrySpot,
          liveOptionPrice: live,
          reason: "MANUAL_EXIT",
          now: ts,
        });
      })
    );
  }, [livePricesById, instrument?.symbol, spot]);

  const squareOffAllEod = useCallback(() => {
    const ts = Date.now();
    setTrades((prev) =>
      prev.map((t) => {
        if (t.status !== "OPEN") return t;
        const live = livePricesById[t.id] ?? 0;
        return closeMockTradeManually(t, {
          spot: t.symbol === instrument?.symbol ? spot : t.entrySpot,
          liveOptionPrice: live,
          reason: "EOD_SQUARE_OFF",
          now: ts,
        });
      })
    );
  }, [livePricesById, instrument?.symbol, spot]);

  const clearTodayTrades = useCallback(() => {
    setTrades([]);
    setPauseOverrideDate(null);
    lastEnteredSignalRef.current = null;
  }, []);

  const resumeAutoMock = useCallback(() => {
    setPauseOverrideDate(todayDateKey);
  }, [todayDateKey]);

  const resetPauseOverride = useCallback(() => {
    setPauseOverrideDate(null);
  }, []);

  const deleteTrade = useCallback((tradeId) => {
    setTrades((prev) => prev.filter((t) => t.id !== tradeId));
  }, []);

  const stats = useMemo(() => computeMockStats(trades, livePricesById), [trades, livePricesById]);
  const crossSymbolOpenTrades = useMemo(
    () => trades.filter((t) => t.status === "OPEN" && (t.symbol !== instrument?.symbol || (activeExpiry && t.expiry !== activeExpiry))),
    [trades, instrument?.symbol, activeExpiry]
  );

  // Live diagnostic explaining exactly why no mock trade is entering right now
  const noTradeDiagnostic = useMemo(() => {
    if (!autoMock) {
      return { code: "AUTO_MOCK_OFF", label: "Auto-Mock is OFF", detail: "Turn Auto-Mock ON to automatically enter qualifying signals.", tone: "muted" };
    }
    if (!marketOpen) {
      return { code: "MARKET_CLOSED", label: "Market closed or data error", detail: "Waiting for live market session and valid option chain data.", tone: "muted" };
    }
    if (!rows?.length || !(spot > 0)) {
      return { code: "NO_CHAIN_DATA", label: "Waiting for option chain", detail: "No strikes or spot price loaded yet.", tone: "muted" };
    }
    if (autoMockStatus.blocked) {
      return {
        code: autoMockStatus.reason ?? "BLOCKED",
        label: autoMockStatus.label,
        detail: "Risk guard is preventing a new auto-mock entry right now.",
        tone: autoMockStatus.reason === "COOLDOWN" ? "warn" : "danger",
      };
    }

    const allowBreakout = signalMode !== "vshape";
    const allowChart = signalMode === "all" || signalMode === "chart" || signalMode === "scalp" || signalMode === "both";
    const allowVReversal = signalMode === "all" || signalMode === "vshape" || signalMode === "both";

    const activeBreakout = allowBreakout
      ? breakoutSignals.find(
          (s) => (s.strength ?? 0) >= 65 && ["BULLISH_BREAKOUT", "BEARISH_BREAKDOWN"].includes(s.type)
        )
      : null;
    const hasFreshDirectional = Boolean(activeBreakout)
      || Boolean(allowVReversal && vReversal?.triggered)
      || Boolean(allowChart && !sig?.isLatched && (sig?.rawSignal === "BUY CALL" || sig?.rawSignal === "BUY PUT"));
    if (!hasFreshDirectional) {
      if (signalMode === "vshape") {
        return {
          code: vReversal?.stage ?? "NO_SIGNAL",
          label: "No V-Shape signal",
          detail: vReversal?.blocker ?? vReversal?.reason ?? "Waiting for 5m reclaim across EMA 9/15 + PCR shift confirmation.",
          tone: vReversal?.stage === "WAITING_PCR" ? "warn" : "muted",
        };
      }
      if (allowChart && sig?.isLatched && (sig?.rawSignal === "BUY CALL" || sig?.rawSignal === "BUY PUT")) {
        return { code: "LATCHED_ONLY", label: "Signal latched (not fresh)", detail: "Waiting for a fresh trigger candle before entering.", tone: "warn" };
      }
      const modeLabel = sig?.emaStrategy?.mode === "scalp"
        ? "Scalp 5m"
        : "Chart 5m";
      const vHint = allowVReversal && (vReversal?.stage === "WAITING_PCR" || vReversal?.stage === "RISK_BOUNDS")
        ? ` · V-Reversal: ${vReversal.blocker}`
        : "";
      return {
        code: "NO_SIGNAL",
        label: `No ${modeLabel} signal`,
        detail: `${sig?.reason ?? "Waiting for trend alignment and entry candle confirmation."}${vHint}`,
        tone: "muted",
      };
    }

    const strength = activeBreakout ? activeBreakout.strength : (vReversal?.triggered ? vReversal.strength : (sig?.strength ?? 0));
    if (!activeBreakout && !vReversal?.triggered && strength < 65) {
      return {
        code: "LOW_STRENGTH",
        label: `Signal strength ${strength}% (< 65%)`,
        detail: "Auto-mock requires at least 65% conviction to enter.",
        tone: "warn",
      };
    }

    if (!activeSignalInfo) {
      const pitch = strikePitch(rows, spot) || (instrument?.type === "index" ? 50 : 10);
      const isBull = activeBreakout ? activeBreakout.type.includes("BULLISH") : (vReversal?.triggered ? vReversal.direction === 1 : sig?.rawSignal === "BUY CALL");
      const isBear = activeBreakout ? activeBreakout.type.includes("BEARISH") : (vReversal?.triggered ? vReversal.direction === -1 : sig?.rawSignal === "BUY PUT");
      const selection = selectRecommendedOption({
        rows, atm, pitch, isBull, isBear, activeBreakout, lotSize: instrument?.lot ?? 1,
      });
      if (!selection) {
        return { code: "NO_STRIKE", label: "No valid option strike", detail: "Could not select an active ITM/ATM contract for this signal.", tone: "warn" };
      }
      if (activeSignalRejection) {
        return {
          code: activeSignalRejection.rejectCode,
          label: activeSignalRejection.rejectLabel,
          detail: activeSignalRejection.rejectDetail,
          tone: "danger",
        };
      }
      if (!selection.quote?.valid) {
        const spread = Number.isFinite(selection.quote?.spreadPct) ? `${selection.quote.spreadPct.toFixed(1)}%` : "missing bid/ask";
        return {
          code: "INVALID_QUOTE",
          label: `Option quote illiquid (${selection.strike} ${selection.side})`,
          detail: `Bid/ask validation failed (${spread}; requires spread ≤ 3% and min volume).`,
          tone: "danger",
        };
      }
    }

    if (activeSignalInfo) {
      const firstSeen = signalFirstSeenRef.current.key === activeSignalInfo.signalKey
        ? signalFirstSeenRef.current.at
        : now;
      if (lastEnteredSignalRef.current === activeSignalInfo.signalKey) {
        return {
          code: "ALREADY_ENTERED",
          label: "Signal already entered",
          detail: `Already processed ${activeSignalInfo.symbol} ${activeSignalInfo.strike} ${activeSignalInfo.side}. Waiting for next trigger candle.`,
          tone: "muted",
        };
      }
      if (Number.isFinite(firstSeen) && now - firstSeen > 60_000) {
        return {
          code: "STALE_SIGNAL",
          label: "Signal expired (> 60s old)",
          detail: "Skipped late entry to avoid chasing. Waiting for a fresh trigger.",
          tone: "warn",
        };
      }
      return {
        code: "READY",
        label: "Ready to enter",
        detail: `${activeSignalInfo.symbol} ${activeSignalInfo.strike} ${activeSignalInfo.side} (${activeSignalInfo.strength}%) meets all criteria.`,
        tone: "ok",
      };
    }

    return null;
  }, [autoMock, marketOpen, rows, spot, atm, sig, breakoutSignals, vReversal, signalMode, instrument, autoMockStatus, activeSignalInfo, activeSignalRejection, now]);

  const dailySummaries = useMemo(() => {
    const dates = listLedgerDates(todayDateKey);
    return dates.map((d) => {
      const dayTrades = d === todayDateKey ? trades : readStorage(`${LEDGER_PREFIX}${d}`, []);
      const dayStats = d === todayDateKey ? stats : computeMockStats(dayTrades, {});
      return {
        dateKey: d,
        isToday: d === todayDateKey,
        trades: dayTrades,
        stats: dayStats,
      };
    });
  }, [todayDateKey, trades, stats]);

  const activeDayEntry = dailySummaries.find((d) => d.dateKey === selectedDateKey) ?? dailySummaries[0];

  return {
    dateKey: activeDayEntry?.dateKey ?? todayDateKey,
    todayDateKey,
    selectedDateKey: activeDayEntry?.dateKey ?? todayDateKey,
    setSelectedDateKey,
    isViewingToday: (activeDayEntry?.dateKey ?? todayDateKey) === todayDateKey,
    trades: activeDayEntry?.trades ?? trades,
    todayTrades: trades,
    stats: activeDayEntry?.stats ?? stats,
    todayStats: stats,
    dailySummaries,
    livePricesById,
    autoMock,
    setAutoMock,
    pauseOverride,
    resumeAutoMock,
    resetPauseOverride,
    lots,
    setLots,
    activeSignalInfo,
    vReversal,
    autoMockStatus,
    noTradeDiagnostic,
    crossSymbolOpenTrades,
    currentSymbol: instrument?.symbol ?? null,
    placeManualMockTrade,
    closeTrade,
    deleteTrade,
    squareOffAllEod,
    clearTodayTrades,
  };
}
