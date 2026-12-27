import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { strikePitch } from "../utils/parsers.js";
import { liquidQuote } from "../utils/tradeRules.js";
import { resolveLockedPlan, selectRecommendedOption } from "../utils/breakoutPlan.js";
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
  sig = null,
  breakoutSignals = [],
  now = Date.now(),
}) {
  const todayDateKey = getTradingDateKey(now);
  const ledgerKey = `${LEDGER_PREFIX}${todayDateKey}`;

  const [trades, setTrades] = useState(() => readStorage(ledgerKey, []));
  const [selectedDateKey, setSelectedDateKey] = useState(todayDateKey);
  const [autoMock, setAutoMock] = useState(() => readStorage(SETTINGS_KEY, { autoMock: true, lots: 1 }).autoMock ?? true);
  const [lots, setLots] = useState(() => readStorage(SETTINGS_KEY, { autoMock: true, lots: 1 }).lots ?? 1);
  const lastEnteredSignalRef = useRef(null);
  const signalFirstSeenRef = useRef({ key: null, at: null });

  // Persist settings
  useEffect(() => {
    writeStorage(SETTINGS_KEY, { autoMock, lots });
  }, [autoMock, lots]);

  // Persist trades for today
  useEffect(() => {
    writeStorage(ledgerKey, trades);
  }, [ledgerKey, trades]);

  // Derive current active signal & plan whenever a directional signal is generated
  const activeSignalInfo = useMemo(() => {
    if (!rows?.length || !(spot > 0)) return null;
    const activeBreakout = breakoutSignals.find(
      (s) => (s.strength ?? 0) >= 65 && ["BULLISH_BREAKOUT", "BEARISH_BREAKDOWN", "BULLISH_MOMENTUM", "BEARISH_MOMENTUM"].includes(s.type)
    );
    const pitch = strikePitch(rows, spot) || (instrument?.type === "index" ? 50 : 10);
    const isBull = activeBreakout ? activeBreakout.type.includes("BULLISH") : (!sig?.isLatched && sig?.rawSignal === "BUY CALL");
    const isBear = activeBreakout ? activeBreakout.type.includes("BEARISH") : (!sig?.isLatched && sig?.rawSignal === "BUY PUT");
    if (!isBull && !isBear) return null;

    const strength = activeBreakout ? activeBreakout.strength : (sig?.strength ?? 0);
    if (!activeBreakout && strength < 65) return null;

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
    const signalKey = `${instrument.symbol}|${activeExpiry ?? "near"}|${side}|${recommendedStrike}`;
    const maxOptRiskPct = sig?.emaStrategy?.mode === "scalp" ? 0.15 : 0.20;
    const spotStopOverride = !activeBreakout && Number.isFinite(sig?.tradePlan?.invalidationSpot)
      ? sig.tradePlan.invalidationSpot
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
      maxOptRiskPct,
      spotStopOverride,
      signalPlan: !activeBreakout ? sig?.tradePlan ?? null : null,
      now,
    });

    return {
      signalKey,
      symbol: instrument.symbol,
      expiry: activeExpiry ?? "Near",
      side,
      strike: recommendedStrike,
      lotSize: instrument.lot ?? 1,
      strength,
      triggerTitle: activeBreakout?.title ?? sig?.reason ?? "Directional Signal",
      plan,
    };
  }, [rows, spot, atm, sig, breakoutSignals, instrument, activeExpiry, now]);

  // Track when each signalKey first appeared and reset refs when signal disappears
  useEffect(() => {
    if (!activeSignalInfo) {
      lastEnteredSignalRef.current = null;
      signalFirstSeenRef.current = { key: null, at: null };
      return;
    }
    if (signalFirstSeenRef.current.key !== activeSignalInfo.signalKey) {
      signalFirstSeenRef.current = { key: activeSignalInfo.signalKey, at: now };
    }
  }, [activeSignalInfo, now]);

  // Auto-enter mock trade whenever Auto-Mock is ON, signal is fresh, and no other trade is currently open
  useEffect(() => {
    if (!autoMock || !activeSignalInfo) return;
    const { signalKey } = activeSignalInfo;
    if (lastEnteredSignalRef.current === signalKey) return;

    const signalFirstSeenAt =
      signalFirstSeenRef.current.key === signalKey ? signalFirstSeenRef.current.at : now;

    setTrades((prev) => {
      if (!canAutoEnterMockTrade(prev, signalKey, lastEnteredSignalRef.current, {
        now,
        signalFirstSeenAt,
        strength: activeSignalInfo.strength,
      })) return prev;
      lastEnteredSignalRef.current = signalKey;
      const trade = createMockTrade({
        ...activeSignalInfo,
        lots,
        now,
      });
      return [trade, ...prev];
    });
  }, [autoMock, activeSignalInfo, lots, now]);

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
        const updated = evaluateMockTradeTick(t, { spot, liveOptionPrice, now });
        if (updated !== t) changed = true;
        return updated;
      });
      return changed ? next : prev;
    });
  }, [rows, spot, instrument?.symbol, instrument?.type, activeExpiry, now]);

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
    lastEnteredSignalRef.current = null;
  }, []);

  const deleteTrade = useCallback((tradeId) => {
    setTrades((prev) => prev.filter((t) => t.id !== tradeId));
  }, []);

  const stats = useMemo(() => computeMockStats(trades, livePricesById), [trades, livePricesById]);
  const autoMockStatus = useMemo(
    () => getAutoMockBlockStatus(trades, { now, strength: activeSignalInfo?.strength }),
    [trades, now, activeSignalInfo?.strength]
  );
  const crossSymbolOpenTrades = useMemo(
    () => trades.filter((t) => t.status === "OPEN" && (t.symbol !== instrument?.symbol || (activeExpiry && t.expiry !== activeExpiry))),
    [trades, instrument?.symbol, activeExpiry]
  );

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
    lots,
    setLots,
    activeSignalInfo,
    autoMockStatus,
    crossSymbolOpenTrades,
    currentSymbol: instrument?.symbol ?? null,
    placeManualMockTrade,
    closeTrade,
    deleteTrade,
    squareOffAllEod,
    clearTodayTrades,
  };
}
