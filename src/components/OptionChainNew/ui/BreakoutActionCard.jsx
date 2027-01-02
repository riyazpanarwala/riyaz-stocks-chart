// ═══════════════════════════════════════════════════════════════
// INTRADAY OPTION BUYER ACTION CARD (COCKPIT)
// Provides instant, 1-click executable strike, spot invalidation,
// target levels, and 40-minute time-stop guidance for option buyers.
// ═══════════════════════════════════════════════════════════════
import React, { useState, useRef, useEffect } from "react";
import { C } from "../constants.js";
import { strikePitch } from "../utils/parsers.js";
import { liquidQuote } from "../utils/tradeRules.js";
import { resolveLockedPlan, computeLivePnl, selectRecommendedOption } from "../utils/breakoutPlan.js";

export const BreakoutActionCard = React.memo(function BreakoutActionCard({
  breakoutSignals = [],
  rows = [],
  spot = 0,
  atm = 0,
  activeExpiry = null,
  sig = null,
  lotSize = 65,
  instrument = { symbol: "NIFTY", type: "index" },
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [showTrigger, setShowTrigger] = useState(false);
  const [lockedPlan, setLockedPlan] = useState(null);
  const copyTimeoutRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    };
  }, []);

  // Find the highest strength directional breakout signal (do not fall back to weak non-directional signals)
  const activeBreakout = breakoutSignals.find(
    (s) => (s.strength ?? 0) >= 65 && ["BULLISH_BREAKOUT", "BEARISH_BREAKDOWN", "BULLISH_MOMENTUM", "BEARISH_MOMENTUM"].includes(s.type)
  );

  const pitch = strikePitch(rows, spot) || (instrument.type === "index" ? 50 : 10);
  const isBull = activeBreakout
    ? activeBreakout.type.includes("BULLISH")
    : sig?.rawSignal === "BUY CALL";
  const isBear = activeBreakout
    ? activeBreakout.type.includes("BEARISH")
    : sig?.rawSignal === "BUY PUT";

  // Select 1-strike ITM (Delta ~0.62), stepping down to ATM (Delta ~0.50) if 1-ITM lot exceeds ₹10,000
  const selection = selectRecommendedOption({
    rows,
    atm,
    pitch,
    isBull,
    isBear,
    activeBreakout,
    lotSize,
  });

  const recommendedStrike = selection?.strike ?? atm;
  const side = selection?.side ?? (isBull ? "CE" : "PE");
  const row = selection?.row ?? null;
  const quote = selection?.quote ?? liquidQuote(null);
  const ltp = selection?.ltp ?? 0;
  const liveOptionPrice = selection?.entryOptionPrice ?? 0;

  // Only activate action card if directional signal is strong AND row exists with liquid quote
  const hasAction = (isBull || isBear) &&
    (activeBreakout ? activeBreakout.strength >= 65 : (sig?.strength ?? 0) >= 65) &&
    Boolean(row && quote.valid);

  const signalKey = hasAction
    ? `${instrument.symbol}|${activeExpiry ?? "near"}|${side}|${recommendedStrike}`
    : null;
  const estDelta = selection?.estDelta ?? 0.62;
  const storageKey = `breakout-locked-plan:${instrument.symbol}:${activeExpiry ?? "near"}`;

  // Restore persisted locked plan on symbol/expiry change if it matches the active signal
  useEffect(() => {
    if (!signalKey) {
      setLockedPlan(null);
      try { sessionStorage.removeItem(storageKey); } catch { /* ignore */ }
      return;
    }
    setLockedPlan((prev) => {
      if (prev && prev.key === signalKey) return prev;
      try {
        const stored = JSON.parse(sessionStorage.getItem(storageKey) || "null");
        if (stored && stored.key === signalKey) return stored;
      } catch { /* ignore */ }
      const matchingSignalPlan =
        !activeBreakout && sig?.contract?.strike === recommendedStrike
          ? (sig?.tradePlan ?? null)
          : null;
      const spotStopOverride = !activeBreakout && Number.isFinite(sig?.tradePlan?.invalidationSpot)
        ? sig.tradePlan.invalidationSpot
        : null;
      const next = resolveLockedPlan(prev, {
        hasAction,
        signalKey,
        isBull,
        spot,
        pitch,
        ltp,
        ask: quote.ask ?? 0,
        estDelta,
        spotStopOverride,
        signalPlan: matchingSignalPlan,
      });
      try {
        if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch { /* ignore */ }
      return next;
    });
  }, [hasAction, signalKey, storageKey, isBull, spot, pitch, ltp, quote.ask, estDelta]);

  // Synchronous fallback so the very first active render has a valid plan
  const matchingSignalPlan =
    !activeBreakout && sig?.contract?.strike === recommendedStrike
      ? (sig?.tradePlan ?? null)
      : null;
  const spotStopOverride = !activeBreakout && Number.isFinite(sig?.tradePlan?.invalidationSpot)
    ? sig.tradePlan.invalidationSpot
    : null;
  const plan = hasAction
    ? resolveLockedPlan(lockedPlan, {
        hasAction,
        signalKey,
        isBull,
        spot,
        pitch,
        ltp,
        ask: quote.ask ?? 0,
        estDelta,
        spotStopOverride,
        signalPlan: matchingSignalPlan,
      })
    : null;

  const livePnl = plan
    ? computeLivePnl({
        entryOptionPrice: plan.entryOptionPrice,
        liveOptionPrice,
        lotSize,
      })
    : null;

  const copyOrder = () => {
    if (!plan) return;
    const text = `${instrument.symbol} ${recommendedStrike} ${side} (${activeExpiry ?? "Near"})\n` +
      `Action: BUY @ Entry ₹${plan.entryOptionPrice.toFixed(1)} (Live: ₹${liveOptionPrice.toFixed(1)}, Spread: ${quote.spreadPct <= 10 ? quote.spreadPct.toFixed(1) + "%" : "wide"})\n` +
      `Spot SL: ${plan.spotStop} (-${plan.spotRisk} pts) | Option SL: ₹${plan.optStop}\n` +
      `Spot TGT: ${plan.spotTgt1} / ${plan.spotTgt2} (+${Math.round(plan.spotRisk * 1.5)} pts) | Option TGT: ₹${plan.optTgt1} / ₹${plan.optTgt2}\n` +
      `Max Holding Time: 40 Minutes (Exit if stalled)`;

    const handleFailure = () => {
      setCopied(false);
      setCopyFailed(true);
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      copyTimeoutRef.current = setTimeout(() => setCopyFailed(false), 2500);
    };

    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text)
        .then(() => {
          setCopyFailed(false);
          setCopied(true);
          if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
          copyTimeoutRef.current = setTimeout(() => setCopied(false), 2500);
        })
        .catch(handleFailure);
    } else {
      handleFailure();
    }
  };

  if (!hasAction) {
    return (
      <div style={{
        background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8,
        padding: "10px 14px", marginBottom: 12, display: "flex", alignItems: "center",
        justifyContent: "space-between", flexWrap: "wrap", gap: 8, fontSize: 11,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 14 }}>🎯</span>
          <div>
            <span style={{ color: C.text, fontWeight: 600 }}>Buyer Cockpit:</span>{" "}
            <span style={{ color: C.muted }}>Monitoring for 30m coil breakout + short-covering unwinding</span>
          </div>
        </div>
        <div style={{ display: "flex", gap: 12, color: C.muted, fontSize: 10 }}>
          <span>Call Trigger: <b style={{ color: C.green }}>&gt; {sig?.topResistance?.[0] ?? (atm + pitch)}</b></span>
          <span>Put Trigger: <b style={{ color: C.red }}>&lt; {sig?.topSupport?.[0] ?? (atm - pitch)}</b></span>
        </div>
      </div>
    );
  }

  const badgeColor = isBull ? C.green : C.red;
  const badgeBg = isBull ? C.greenBg : C.redBg;

  return (
    <div style={{
      background: badgeBg, border: `1px solid ${badgeColor}66`, borderRadius: 10,
      padding: "12px 16px", marginBottom: 12, position: "relative",
    }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 16 }}>{isBull ? "🚀" : "📉"}</span>
          <span style={{ fontSize: 13, fontWeight: 700, color: badgeColor, letterSpacing: 0.5 }}>
            {isBull ? "HIGH-CONVICTION BUY CALL" : "HIGH-CONVICTION BUY PUT"}
          </span>
          <span style={{
            fontSize: 10, background: C.surface, color: badgeColor,
            border: `1px solid ${badgeColor}40`, padding: "2px 7px", borderRadius: 4, fontWeight: 700,
          }}>
            {activeBreakout?.strength ?? sig?.strength}% Strength
          </span>
        </div>

        <button
          onClick={copyOrder}
          style={{
            padding: "5px 12px", borderRadius: 6, cursor: "pointer",
            border: `1px solid ${copyFailed ? C.red : badgeColor}`,
            background: copyFailed ? C.red : badgeColor,
            color: "#fff",
            fontFamily: "'IBM Plex Mono',monospace", fontSize: 11, fontWeight: 700,
            display: "inline-flex", alignItems: "center", gap: 5,
          }}
        >
          {copied ? "✔ Copied to Clipboard!" : copyFailed ? "✖ Copy Failed" : "📋 Copy Order Details"}
        </button>
      </div>

      <div style={{ marginBottom: 8 }}>
        <button
          type="button"
          onClick={() => setShowTrigger((v) => !v)}
          style={{
            background: "transparent",
            border: `1px solid ${C.border}`,
            borderRadius: 4,
            padding: "1px 7px",
            fontSize: 10,
            color: showTrigger ? C.blue : C.muted,
            cursor: "pointer",
            fontFamily: "'IBM Plex Mono',monospace",
          }}
        >
          {showTrigger ? "▾ Hide trigger" : "▸ Trigger details"}
        </button>
        {showTrigger && (
          <div style={{ fontSize: 11, color: C.text, marginTop: 6 }}>
            <b>Trigger:</b> {activeBreakout?.title ?? sig?.reason} · {activeBreakout?.detail ?? ""}
          </div>
        )}
      </div>

      <div style={{
        display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
        gap: 8, background: `${C.surface}bb`, padding: "10px 12px", borderRadius: 8, border: `1px solid ${C.border}`,
      }}>
        <div>
          <div style={{ fontSize: 9, color: C.muted }}>RECOMMENDED STRIKE</div>
          <div style={{ fontSize: 14, fontWeight: 800, color: C.text }}>
            {recommendedStrike} {side}
          </div>
          <div style={{ fontSize: 9, color: C.blue }}>
            {selection?.strikeTag ?? "1-ITM"}
            {selection?.cappedToAtm ? " · ₹10k cap" : ""} (Delta ~{plan.estDelta})
          </div>
        </div>

        <div>
          <div style={{ fontSize: 9, color: C.muted }}>ENTRY PRICE (LOCKED)</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: C.text }}>
            ₹{plan.entryOptionPrice > 0 ? plan.entryOptionPrice.toFixed(1) : "—"}
          </div>
          <div style={{ fontSize: 9, color: C.muted }}>
            Spot: {Math.round(plan.entrySpot)}
          </div>
        </div>

        <div>
          <div style={{ fontSize: 9, color: C.muted }}>LIVE OPTION PRICE</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: C.text }}>
            ₹{liveOptionPrice > 0 ? liveOptionPrice.toFixed(1) : "—"}
          </div>
          {livePnl ? (
            <div style={{ fontSize: 9, fontWeight: 700, color: livePnl.pnlPts >= 0 ? C.green : C.red }}>
              P&amp;L: {livePnl.pnlPts >= 0 ? "+" : ""}{livePnl.pnlPts.toFixed(1)} pts ({livePnl.pnlRs >= 0 ? "+" : "-"}₹{Math.abs(Math.round(livePnl.pnlRs))}/lot)
            </div>
          ) : (
            <div style={{ fontSize: 9, color: quote.spreadPct <= 3 ? C.green : C.yellow }}>
              Spread: {quote.spreadPct <= 10 ? quote.spreadPct.toFixed(1) + "%" : "wide"}
            </div>
          )}
        </div>

        <div>
          <div style={{ fontSize: 9, color: C.muted }}>SPOT INVALIDATION STOP</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: C.red }}>
            {plan.spotStop}
          </div>
          <div style={{ fontSize: 9, color: C.red }}>Option SL: ~₹{plan.optStop}</div>
        </div>

        <div>
          <div style={{ fontSize: 9, color: C.muted }}>SPOT TARGET (1.5R / 2.2R)</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: C.green }}>
            {plan.spotTgt1} / {plan.spotTgt2}
          </div>
          <div style={{ fontSize: 9, color: C.green }}>Option TGT: ~₹{plan.optTgt1} / ~₹{plan.optTgt2}</div>
        </div>

        <div>
          <div style={{ fontSize: 9, color: C.muted }}>MAX HOLDING TIME</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.yellow }}>
            ⏱️ 40 Mins
          </div>
          <div style={{ fontSize: 9, color: C.muted }}>Exit if stalled &lt;1R by 35m</div>
        </div>
      </div>
    </div>
  );
});
