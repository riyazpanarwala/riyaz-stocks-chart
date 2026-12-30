import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { strikePitch } from "../utils/parsers.js";
import { liquidQuote } from "../utils/tradeRules.js";
import { resolveLockedPlan, selectRecommendedOption } from "../utils/breakoutPlan.js";
import { getTradingDateKey, isPlausibleOptionPrice } from "../utils/mockTrading.js";
import {
  buildLiveOrderDraft,
  buildSlLimitPair,
  evaluateLivePositionTick,
  getShoonyaExchange,
  roundTick,
} from "../utils/shoonyaLiveOrder.js";

const PROMPT_KEY = "shoonya-live-prompt-enabled";
const AUTO_EXIT_KEY = "shoonya-live-auto-exit";
const LIVE_POS_PREFIX = "shoonya-live-position:";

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
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* ignore */ }
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function useShoonyaLiveOrder({
  instrument,
  activeExpiry,
  rows = [],
  spot = 0,
  atm = 0,
  sig = null,
  breakoutSignals = [],
  now = Date.now(),
}) {
  const todayKey = getTradingDateKey(now);
  const posKey = `${LIVE_POS_PREFIX}${todayKey}`;

  const [livePromptEnabled, setLivePromptEnabled] = useState(() => readStorage(PROMPT_KEY, true));
  const [autoManageExit, setAutoManageExit] = useState(() => readStorage(AUTO_EXIT_KEY, false));
  const [livePosition, setLivePosition] = useState(() => readStorage(posKey, null));
  const [pendingSignal, setPendingSignal] = useState(null);
  const [availableMargin, setAvailableMargin] = useState(null);
  const [marginError, setMarginError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [orderError, setOrderError] = useState(null);
  const [lastOrderMessage, setLastOrderMessage] = useState(null);

  const dismissedKeysRef = useRef(new Set());
  const firstSeenRef = useRef({ key: null, at: 0 });
  const actionLockRef = useRef(false);

  useEffect(() => {
    writeStorage(PROMPT_KEY, livePromptEnabled);
  }, [livePromptEnabled]);

  useEffect(() => {
    writeStorage(AUTO_EXIT_KEY, autoManageExit);
  }, [autoManageExit]);

  useEffect(() => {
    writeStorage(posKey, livePosition);
  }, [posKey, livePosition]);

  // Derive current 65%+ directional signal
  const currentSignal = useMemo(() => {
    if (!rows?.length || !(spot > 0)) return null;
    const activeBreakout = breakoutSignals.find(
      (s) => (s.strength ?? 0) >= 65 && ["BULLISH_BREAKOUT", "BEARISH_BREAKDOWN", "BULLISH_MOMENTUM", "BEARISH_MOMENTUM"].includes(s.type)
    );
    const pitch = strikePitch(rows, spot) || (instrument?.type === "index" ? 50 : 10);
    const isBull = activeBreakout ? activeBreakout.type.includes("BULLISH") : (!sig?.isLatched && sig?.rawSignal === "BUY CALL");
    const isBear = activeBreakout ? activeBreakout.type.includes("BEARISH") : (!sig?.isLatched && sig?.rawSignal === "BUY PUT");
    if (!isBull && !isBear) return null;

    const strength = activeBreakout ? activeBreakout.strength : (sig?.strength ?? 0);
    if (strength < 65) return null;

    const selection = selectRecommendedOption({
      rows,
      atm,
      pitch,
      isBull,
      isBear,
      activeBreakout,
      lotSize: instrument?.lot ?? 1,
    });
    if (!selection || !selection.leg?.tradingSymbol) return null;

    const signalKey = `${instrument.symbol}|${activeExpiry ?? "near"}|${selection.side}|${selection.strike}`;
    const matchingSignalPlan =
      !activeBreakout && sig?.contract?.strike === selection.strike
        ? (sig?.tradePlan ?? null)
        : null;
    const spotStopOverride = !activeBreakout && Number.isFinite(sig?.tradePlan?.invalidationSpot)
      ? sig.tradePlan.invalidationSpot
      : null;
    const plan = resolveLockedPlan(null, {
      hasAction: true,
      signalKey,
      isBull,
      spot,
      pitch,
      ltp: selection.ltp,
      ask: selection.ask,
      estDelta: selection.estDelta,
      spotStopOverride,
      signalPlan: matchingSignalPlan,
      now,
    });

    return {
      signalKey,
      isBull,
      strength,
      triggerTitle: activeBreakout?.title ?? sig?.reason ?? "Directional Signal",
      selection,
      plan,
      instrument,
      expiry: activeExpiry ?? "Near",
    };
  }, [rows, spot, atm, sig, breakoutSignals, instrument, activeExpiry, now]);

  // Track signal freshness & open confirmation popup for fresh 65%+ signals
  useEffect(() => {
    if (!currentSignal) {
      firstSeenRef.current = { key: null, at: 0 };
      return;
    }

    const { signalKey } = currentSignal;
    if (firstSeenRef.current.key !== signalKey) {
      firstSeenRef.current = { key: signalKey, at: now };
    }

    // Keep live prices fresh in an already-open modal for the same signalKey
    if (pendingSignal?.signalKey === signalKey) {
      setPendingSignal((prev) =>
        prev
          ? {
              ...prev,
              selection: currentSignal.selection,
              plan: currentSignal.plan,
            }
          : prev
      );
      return;
    }

    if (!livePromptEnabled) return;
    if (livePosition?.status === "OPEN") return;
    if (dismissedKeysRef.current.has(signalKey)) return;
    if (now - firstSeenRef.current.at > 60_000) return;

    setOrderError(null);
    setPendingSignal({
      ...currentSignal,
      detectedAt: firstSeenRef.current.at,
    });
  }, [currentSignal, livePromptEnabled, livePosition?.status, pendingSignal?.signalKey, now]);

  // Fetch available Shoonya margin whenever the confirmation popup opens
  useEffect(() => {
    if (!pendingSignal) return;
    let cancelled = false;
    setMarginError(null);
    fetch("/api/shoonya-order?action=limits")
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data?.ok) setAvailableMargin(data.availableMargin);
        else setMarginError(data?.error || "Could not fetch margin");
      })
      .catch((err) => {
        if (!cancelled) setMarginError(err?.message || "Margin check failed");
      });
    return () => {
      cancelled = true;
    };
  }, [pendingSignal?.signalKey]);

  const cancelPendingSignal = useCallback(() => {
    if (pendingSignal?.signalKey) {
      dismissedKeysRef.current.add(pendingSignal.signalKey);
    }
    setPendingSignal(null);
    setOrderError(null);
  }, [pendingSignal]);

  const openConfirmForCurrentSignal = useCallback(() => {
    if (!currentSignal) return;
    setOrderError(null);
    setPendingSignal({
      ...currentSignal,
      detectedAt: firstSeenRef.current.key === currentSignal.signalKey ? firstSeenRef.current.at : Date.now(),
    });
  }, [currentSignal]);

  const openConfirmForStrike = useCallback((row, side) => {
    const leg = row?.[side];
    if (!row || !leg?.tradingSymbol || !(leg.lastPrice > 0) || !instrument) return;
    const isBull = side === "CE";
    const pitch = strikePitch(rows, spot) || (instrument?.type === "index" ? 50 : 10);
    const quote = liquidQuote(leg);
    const ltp = leg.lastPrice;
    const ask = quote.ask > 0 ? quote.ask : ltp;
    const estDelta = row.strikePrice === atm ? 0.5 : (isBull ? (row.strikePrice < spot ? 0.65 : 0.35) : (row.strikePrice > spot ? 0.65 : 0.35));
    const signalKey = `${instrument.symbol}|${activeExpiry ?? "near"}|${side}|${row.strikePrice}|manual`;
    const plan = resolveLockedPlan(null, {
      hasAction: true,
      signalKey,
      isBull,
      spot,
      pitch,
      ltp,
      ask,
      estDelta,
      now: Date.now(),
    });
    const selection = {
      side,
      strike: row.strikePrice,
      ltp,
      ask,
      bid: quote.bid > 0 ? quote.bid : ltp,
      estDelta,
      leg,
      lotSize: instrument?.lot ?? 1,
    };
    setOrderError(null);
    setPendingSignal({
      signalKey,
      isBull,
      strength: 100,
      triggerTitle: `Manual Order · ${instrument.symbol} ${row.strikePrice} ${side}`,
      selection,
      plan,
      instrument,
      expiry: activeExpiry ?? "Near",
      detectedAt: Date.now(),
    });
  }, [rows, spot, atm, instrument, activeExpiry]);

  const confirmAndBuy = useCallback(async ({ lots = 1, orderType = "LMT", product = "M", limitPrice = 0 } = {}) => {
    if (!pendingSignal || submitting) return false;
    const draft = buildLiveOrderDraft({
      selection: pendingSignal.selection,
      plan: pendingSignal.plan,
      instrument: pendingSignal.instrument,
      lots,
      orderType,
      product,
    });
    if (!draft || !draft.tsym) {
      setOrderError("Missing Shoonya trading symbol for this strike.");
      return false;
    }

    const finalPrc = orderType === "MKT" ? 0 : roundTick(limitPrice > 0 ? limitPrice : draft.prc);
    setSubmitting(true);
    setOrderError(null);

    try {
      const placeRes = await fetch("/api/shoonya-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "place",
          exch: draft.exch,
          tsym: draft.tsym,
          qty: draft.qty,
          trantype: "B",
          prd: draft.prd,
          prctyp: draft.prctyp,
          prc: finalPrc,
          clientOrderKey: `${pendingSignal.signalKey}|${pendingSignal.detectedAt}`,
        }),
      });
      const placeData = await placeRes.json();
      if (!placeRes.ok || !placeData?.ok) {
        setOrderError(placeData?.error || "Order rejected by Shoonya.");
        setSubmitting(false);
        return false;
      }

      const entryOrderNo = placeData.norenordno;
      let fillPrice = finalPrc > 0 ? finalPrc : draft.basePrice;
      let orderStatus = "SUBMITTED";

      // Poll briefly for fill confirmation & actual average fill price
      for (let i = 0; i < 4; i += 1) {
        await sleep(450);
        const stRes = await fetch(`/api/shoonya-order?action=status&norenordno=${encodeURIComponent(entryOrderNo)}`);
        const stData = await stRes.json().catch(() => null);
        const ord = stData?.order;
        if (!ord) continue;
        orderStatus = ord.status || orderStatus;
        if (ord.status === "REJECTED" || ord.status === "CANCELED") {
          setOrderError(ord.rejreason || `Order ${ord.status} by Shoonya.`);
          setSubmitting(false);
          return false;
        }
        if (ord.status === "COMPLETE") {
          const avg = parseFloat(ord.avgprc || "0");
          if (avg > 0) fillPrice = roundTick(avg);
          break;
        }
      }

      // Place protective SL-LMT order on Shoonya
      const slPair = buildSlLimitPair(pendingSignal.plan.optStop);
      let slOrderNo = null;
      let slWarning = null;
      try {
        const slRes = await fetch("/api/shoonya-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "place",
            exch: draft.exch,
            tsym: draft.tsym,
            qty: draft.qty,
            trantype: "S",
            prd: draft.prd,
            prctyp: "SL-LMT",
            trgprc: slPair.trgprc,
            prc: slPair.prc,
          }),
        });
        const slData = await slRes.json();
        if (slRes.ok && slData?.ok) slOrderNo = slData.norenordno;
        else slWarning = slData?.error || "Entry filled, but SL order failed — place SL manually on Shoonya!";
      } catch (err) {
        slWarning = err?.message || "SL order request failed";
      }

      dismissedKeysRef.current.add(pendingSignal.signalKey);
      setLivePosition({
        id: entryOrderNo,
        signalKey: pendingSignal.signalKey,
        symbol: pendingSignal.instrument.symbol,
        expiry: pendingSignal.expiry,
        exch: draft.exch,
        tsym: draft.tsym,
        side: pendingSignal.selection.side,
        strike: pendingSignal.selection.strike,
        qty: draft.qty,
        lots: draft.lots,
        prd: draft.prd,
        entryOrderNo,
        slOrderNo,
        entryTime: Date.now(),
        entrySpot: pendingSignal.plan.entrySpot,
        entryPrice: fillPrice,
        optStop: pendingSignal.plan.optStop,
        optTgt1: pendingSignal.plan.optTgt1,
        optTgt2: pendingSignal.plan.optTgt2,
        t1Hit: false,
        t1HitAt: null,
        trailingStop: null,
        maxPrice: fillPrice,
        minPrice: fillPrice,
        status: "OPEN",
        orderStatus,
      });
      setLastOrderMessage(
        slWarning
          ? `⚠️ Bought ${draft.tsym} (#${entryOrderNo}). ${slWarning}`
          : `✅ Bought ${draft.tsym} @ ₹${fillPrice} (#${entryOrderNo}) + SL-LMT @ ₹${slPair.trgprc} (#${slOrderNo})`
      );
      setPendingSignal(null);
      setSubmitting(false);
      return true;
    } catch (err) {
      setOrderError(err?.message || "Failed to place Shoonya order.");
      setSubmitting(false);
      return false;
    }
  }, [pendingSignal, submitting]);

  const trailSlToBreakeven = useCallback(async (overridePair = null) => {
    if (!livePosition || livePosition.status !== "OPEN" || !livePosition.slOrderNo || actionLockRef.current) return false;
    actionLockRef.current = true;
    const beStop = roundTick(Math.max(livePosition.optStop, livePosition.entryPrice));
    const pair = overridePair || buildSlLimitPair(beStop);
    try {
      const res = await fetch("/api/shoonya-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "modify",
          norenordno: livePosition.slOrderNo,
          exch: livePosition.exch,
          tsym: livePosition.tsym,
          qty: livePosition.qty,
          prctyp: "SL-LMT",
          trgprc: pair.trgprc,
          prc: pair.prc,
        }),
      });
      const data = await res.json();
      if (res.ok && data?.ok) {
        setLivePosition((prev) => (prev ? { ...prev, t1Hit: true, trailingStop: beStop } : prev));
        setLastOrderMessage(`🛡️ SL trailed to Breakeven ₹${beStop} on Shoonya (#${livePosition.slOrderNo})`);
        return true;
      }
      setLastOrderMessage(`⚠️ Trail SL failed: ${data?.error || "Unknown error"}`);
      return false;
    } catch (err) {
      setLastOrderMessage(`⚠️ Trail SL failed: ${err?.message}`);
      return false;
    } finally {
      actionLockRef.current = false;
    }
  }, [livePosition]);

  const closeLivePosition = useCallback(async (reason = "MANUAL_EXIT") => {
    if (!livePosition || livePosition.status !== "OPEN" || actionLockRef.current) return false;
    actionLockRef.current = true;
    try {
      const res = await fetch("/api/shoonya-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "exit",
          exch: livePosition.exch,
          tsym: livePosition.tsym,
          qty: livePosition.qty,
          prd: livePosition.prd,
          prctyp: "MKT",
          slOrderNo: livePosition.slOrderNo,
        }),
      });
      const data = await res.json();
      if (res.ok && data?.ok) {
        setLivePosition((prev) =>
          prev
            ? { ...prev, status: "CLOSED", exitTime: Date.now(), exitReason: reason, exitOrderNo: data.norenordno }
            : prev
        );
        setLastOrderMessage(`✅ Exited ${livePosition.tsym} (${reason}) — Order #${data.norenordno}`);
        return true;
      }
      setLastOrderMessage(`⚠️ Exit failed: ${data?.error || "Unknown error"}`);
      return false;
    } catch (err) {
      setLastOrderMessage(`⚠️ Exit failed: ${err?.message}`);
      return false;
    } finally {
      actionLockRef.current = false;
    }
  }, [livePosition]);

  const clearLivePosition = useCallback(() => {
    setLivePosition(null);
  }, []);

  // Live option price for open livePosition
  const livePositionCmp = useMemo(() => {
    if (!livePosition || livePosition.status !== "OPEN") return 0;
    if (livePosition.symbol !== instrument?.symbol) return 0;
    if (activeExpiry && livePosition.expiry !== activeExpiry) return 0;
    const leg = rows.find((r) => r.strikePrice === livePosition.strike)?.[livePosition.side];
    const quote = liquidQuote(leg);
    const live = quote.bid > 0 ? quote.bid : (leg?.lastPrice ?? 0);
    return isPlausibleOptionPrice(live, livePosition.entryPrice, spot) ? live : 0;
  }, [livePosition, rows, instrument?.symbol, activeExpiry, spot]);

  // Evaluate open live position tick-by-tick using the shared progressive trailing-stop ladder
  useEffect(() => {
    if (!livePosition || livePosition.status !== "OPEN" || !(livePositionCmp > 0)) return;
    const signalSide = currentSignal?.selection?.side ?? null;
    const sameDirectionSignal = Boolean(signalSide && signalSide === livePosition.side);
    const oppositeSignal = Boolean(signalSide && signalSide !== livePosition.side);
    const { position: updated, action } = evaluateLivePositionTick(livePosition, {
      spot,
      liveOptionPrice: livePositionCmp,
      now,
      sameDirectionSignal,
      oppositeSignal,
    });
    if (updated !== livePosition) {
      setLivePosition(updated);
    }
    if (action) {
      if (autoManageExit) {
        if (action.type === "TRAIL_SL") {
          trailSlToBreakeven({ trgprc: action.trgprc, prc: action.prc });
        } else if (action.type === "EXIT") {
          closeLivePosition(action.reason);
        }
      } else if (action.type === "TRAIL_SL") {
        setLastOrderMessage(`🔔 ${action.label || "Trail SL"} on ${livePosition.tsym}! Move SL to ₹${action.newStop}.`);
      } else if (action.type === "EXIT") {
        setLastOrderMessage(`🔔 ${action.reason} reached on ${livePosition.tsym}! Click "Exit Now (Shoonya)" to close.`);
      }
    }
  }, [livePosition, livePositionCmp, spot, now, currentSignal, autoManageExit, trailSlToBreakeven, closeLivePosition]);

  return {
    livePromptEnabled,
    setLivePromptEnabled,
    autoManageExit,
    setAutoManageExit,
    pendingSignal,
    availableMargin,
    marginError,
    submitting,
    orderError,
    lastOrderMessage,
    livePosition,
    livePositionCmp,
    currentSignal,
    openConfirmForCurrentSignal,
    openConfirmForStrike,
    confirmAndBuy,
    cancelPendingSignal,
    trailSlToBreakeven,
    closeLivePosition,
    clearLivePosition,
  };
}
