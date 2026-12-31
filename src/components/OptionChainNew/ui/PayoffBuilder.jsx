"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { C } from "../constants.js";

function getLegPremium(rows, strike, side) {
  const row = rows.find((r) => r.strikePrice === strike);
  const lp = row?.[side]?.lastPrice;
  return Number.isFinite(lp) && lp > 0 ? lp : 0;
}

function buildPresetLegs(preset, strikes, atmIdx) {
  if (!strikes.length) return [];
  const at = (offset) => strikes[Math.max(0, Math.min(strikes.length - 1, atmIdx + offset))];
  const make = (action, side, offset, lots = 1) => ({
    id: `${action}-${side}-${offset}-${Math.random().toString(36).slice(2, 7)}`,
    action,
    side,
    strike: at(offset),
    lots,
  });

  switch (preset) {
    case "bull-call":
      return [make("BUY", "CE", 0), make("SELL", "CE", 2)];
    case "bear-put":
      return [make("BUY", "PE", 0), make("SELL", "PE", -2)];
    case "long-straddle":
      return [make("BUY", "CE", 0), make("BUY", "PE", 0)];
    case "short-straddle":
      return [make("SELL", "CE", 0), make("SELL", "PE", 0)];
    case "iron-condor":
      return [
        make("SELL", "CE", 2),
        make("BUY", "CE", 4),
        make("SELL", "PE", -2),
        make("BUY", "PE", -4),
      ];
    default:
      return [make("BUY", "CE", 0), make("SELL", "CE", 2)];
  }
}

function legExpiryPnl(leg, expirySpot, premium, lotSize) {
  const intrinsic = leg.side === "CE"
    ? Math.max(0, expirySpot - leg.strike)
    : Math.max(0, leg.strike - expirySpot);
  const perUnit = leg.action === "BUY" ? intrinsic - premium : premium - intrinsic;
  return perUnit * leg.lots * lotSize;
}

const PRESET_INFO = {
  "bull-call": {
    title: "Bull Call Spread",
    when: "Use when mildly bullish — you expect spot to rise moderately toward the sold CE strike. Lower cost and lower breakeven than a naked call, with capped profit & loss.",
  },
  "bear-put": {
    title: "Bear Put Spread",
    when: "Use when mildly bearish — you expect spot to fall moderately toward the sold PE strike. Lower cost than a naked put, with capped profit & loss.",
  },
  "long-straddle": {
    title: "Long Straddle",
    when: "Use before a big move or event (news, policy, breakout) when direction is uncertain. Avoid in sideways/range-bound markets where theta decay eats both premiums.",
  },
  "short-straddle": {
    title: "Short Straddle",
    when: "Use when you expect a quiet, range-bound expiry near ATM so time decay works for you. Carries unlimited risk on sharp breakouts either way.",
  },
  "iron-condor": {
    title: "Iron Condor",
    when: "Use when you expect spot to stay between the two sold strikes until expiry. Earns theta decay with strictly defined max profit and max loss.",
  },
  custom: {
    title: "Custom Strategy",
    when: "Custom multi-leg setup — review Max Profit, Max Loss, and Breakeven(s) carefully above before entering.",
  },
};

function fmtInr(val) {
  const abs = Math.abs(Math.round(val));
  const sign = val < 0 ? "-" : val > 0 ? "+" : "";
  return `${sign}₹${abs.toLocaleString("en-IN")}`;
}

function getWorstLegSpreadPct(rows, legs) {
  let worst = null;
  for (const leg of legs) {
    const row = rows.find((r) => r.strikePrice === leg.strike);
    const l = row?.[leg.side];
    const bid = l?.bidprice ?? 0;
    const ask = l?.askPrice ?? 0;
    if (bid > 0 && ask >= bid) {
      const mid = (bid + ask) / 2;
      const pct = mid > 0 ? ((ask - bid) / mid) * 100 : 0;
      if (worst == null || pct > worst) worst = pct;
    }
  }
  return worst;
}

function evaluatePayoffReadiness({ preset, straddleInfo, vix, marketOpen, worstSpreadPct, rrValue, sig, legs, spot }) {
  const checks = [];
  const regimeStatus = straddleInfo?.regime?.status || null;
  const vixVal = vix?.value ?? 0;
  const vixPct = vix?.percentChange ?? 0;

  if (!marketOpen) {
    checks.push({ ok: false, level: "warn", label: "Market closed", detail: "Showing last close prices — re-check live after 9:15 AM IST." });
  } else {
    checks.push({ ok: true, level: "pass", label: "Market live", detail: "Live Shoonya option chain prices active." });
  }

  if (preset === "long-straddle") {
    if (regimeStatus === "EXPANDING") {
      checks.push({ ok: true, level: "pass", label: "Volatility Expanding", detail: "Straddle premium is rising — favorable for Long Straddle." });
    } else if (regimeStatus === "DECAYING") {
      checks.push({ ok: false, level: "fail", label: "Theta Crush active", detail: "Straddle premium is decaying — avoid buying a straddle in chop." });
    } else {
      checks.push({ ok: false, level: "warn", label: "Premium Balanced", detail: "Wait for volatility expansion or a tight breakout trigger." });
    }

    if (vixVal > 0) {
      if (vixPct >= 5) {
        checks.push({ ok: false, level: "fail", label: `VIX spiked (${vixPct > 0 ? "+" : ""}${vixPct.toFixed(1)}%)`, detail: "IV already jumped sharply — risk of IV crush." });
      } else if (vixVal <= 15) {
        checks.push({ ok: true, level: "pass", label: `Calm VIX (${vixVal.toFixed(2)})`, detail: "Relatively low IV — cheaper straddle entry." });
      } else {
        checks.push({ ok: false, level: "warn", label: `Elevated VIX (${vixVal.toFixed(2)})`, detail: "Straddle is pricier — needs a bigger move to break even." });
      }
    }
  } else if (preset === "iron-condor" || preset === "short-straddle") {
    if (regimeStatus === "DECAYING") {
      checks.push({ ok: true, level: "pass", label: "Theta Crush active", detail: "Premiums decaying — favorable for non-directional selling." });
    } else if (regimeStatus === "EXPANDING") {
      checks.push({ ok: false, level: "fail", label: "Volatility Expanding", detail: "Sharp move underway — avoid selling into expansion." });
    } else {
      checks.push({ ok: true, level: "pass", label: "Premium Balanced", detail: "Calm environment supports theta decay strategies." });
    }

    if (vixVal > 0) {
      if (vixPct >= 5) {
        checks.push({ ok: false, level: "fail", label: `VIX jumping (+${vixPct.toFixed(1)}%)`, detail: "Avoid entering short premium during a VIX spike." });
      } else {
        checks.push({ ok: true, level: "pass", label: `Stable VIX (${vixVal.toFixed(2)})`, detail: "No sharp IV spike detected." });
      }
    }
  } else if (preset === "bull-call" || preset === "bear-put") {
    const wantBull = preset === "bull-call";
    const soldLeg = legs.find((l) => l.action === "SELL");
    const wallOk = soldLeg && spot > 0
      ? (wantBull ? soldLeg.strike > spot : soldLeg.strike < spot)
      : true;

    if (rrValue != null) {
      if (rrValue >= 1.5) {
        checks.push({ ok: true, level: "pass", label: `Good R:R (1 : ${rrValue.toFixed(2)})`, detail: "Reward comfortably exceeds risk." });
      } else if (rrValue >= 1.0) {
        checks.push({ ok: false, level: "warn", label: `Moderate R:R (1 : ${rrValue.toFixed(2)})`, detail: "Consider widening the spread or shifting the sold strike." });
      } else {
        checks.push({ ok: false, level: "fail", label: `Weak R:R (1 : ${rrValue.toFixed(2)})`, detail: "Risk exceeds max profit — look for a better strike pair." });
      }
    }
    checks.push({
      ok: wallOk,
      level: wallOk ? "pass" : "warn",
      label: wallOk ? "Sold strike beyond spot" : "Spot past sold strike",
      detail: wallOk ? "Spot has room to move toward the sold strike." : "Spot has already crossed the short leg strike.",
    });
    if (sig?.rawSignal === (wantBull ? "BUY CALL" : "BUY PUT")) {
      checks.push({ ok: true, level: "pass", label: "Matches live signal", detail: `Main signal also shows ${sig.rawSignal}.` });
    }
  }

  if (worstSpreadPct != null) {
    if (worstSpreadPct <= 0.5) {
      checks.push({ ok: true, level: "pass", label: `Tight liquidity (${worstSpreadPct.toFixed(2)}%)`, detail: "Low slippage across selected legs." });
    } else if (worstSpreadPct <= 1.5) {
      checks.push({ ok: false, level: "warn", label: `Moderate spread (${worstSpreadPct.toFixed(2)}%)`, detail: "Use limit orders when entering." });
    } else {
      checks.push({ ok: false, level: "fail", label: `Wide spread (${worstSpreadPct.toFixed(2)}%)`, detail: "Illiquid leg detected — avoid market orders." });
    }
  }

  const fails = checks.filter((c) => c.level === "fail").length;
  const warns = checks.filter((c) => c.level === "warn").length;
  let verdict = { label: "FAVORABLE", color: C.green, bg: "#052e16", border: "#14532d" };
  if (fails > 0) verdict = { label: "AVOID / WAIT", color: C.red, bg: "#2d1212", border: "#7f1d1d" };
  else if (warns > 0) verdict = { label: "CAUTION", color: C.yellow, bg: "#2d2200", border: "#713f12" };

  return { verdict, checks };
}

export const PayoffBuilder = React.memo(function PayoffBuilder({
  rows = [],
  spot = 0,
  atm = 0,
  lotSize = 1,
  straddleInfo = null,
  vix = null,
  marketOpen = false,
  sig = null,
  onSendToMock = null,
}) {
  const strikes = useMemo(
    () => rows.map((r) => r.strikePrice).filter((s) => Number.isFinite(s)).sort((a, b) => a - b),
    [rows],
  );

  const atmIdx = useMemo(() => {
    if (!strikes.length) return 0;
    const target = atm || spot || strikes[Math.floor(strikes.length / 2)];
    return strikes.reduce(
      (best, s, idx) => (Math.abs(s - target) < Math.abs(strikes[best] - target) ? idx : best),
      0,
    );
  }, [strikes, atm, spot]);

  const [legs, setLegs] = useState([]);
  const [activePreset, setActivePreset] = useState("bull-call");

  // Initialize once when strikes load
  useEffect(() => {
    if (legs.length === 0 && strikes.length > 0) {
      setLegs(buildPresetLegs("bull-call", strikes, atmIdx));
    }
  }, [strikes, atmIdx, legs.length]);

  const applyPreset = (preset) => {
    setActivePreset(preset);
    setLegs(buildPresetLegs(preset, strikes, atmIdx));
  };

  const updateLeg = (id, patch) => {
    setActivePreset("custom");
    setLegs((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const addLeg = () => {
    if (!strikes.length) return;
    setActivePreset("custom");
    setLegs((prev) => [
      ...prev,
      {
        id: `leg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        action: "BUY",
        side: "CE",
        strike: strikes[atmIdx],
        lots: 1,
      },
    ]);
  };

  const removeLeg = (id) => {
    setActivePreset("custom");
    setLegs((prev) => prev.filter((l) => l.id !== id));
  };

  const analysis = useMemo(() => {
    if (!legs.length || !strikes.length) return null;
    const resolvedLegs = legs.map((l) => ({
      ...l,
      premium: getLegPremium(rows, l.strike, l.side),
    }));

    const minStrike = Math.min(...resolvedLegs.map((l) => l.strike), strikes[0]);
    const maxStrike = Math.max(...resolvedLegs.map((l) => l.strike), strikes.at(-1));
    const step = strikes.length >= 2 ? strikes[1] - strikes[0] : Math.max(50, Math.round(spot * 0.005));
    const pad = Math.max(step * 6, (maxStrike - minStrike) * 0.35);
    const low = Math.max(0, Math.floor((minStrike - pad) / step) * step);
    const high = Math.ceil((maxStrike + pad) / step) * step;

    const points = 80;
    const inc = (high - low) / points;
    const sampleSet = new Set();
    for (let i = 0; i <= points; i += 1) {
      sampleSet.add(Math.round(low + i * inc));
    }
    // Include exact leg strikes so Max Profit / Max Loss corners are exact
    for (const l of resolvedLegs) {
      sampleSet.add(l.strike);
    }
    const sampleSpots = Array.from(sampleSet).sort((a, b) => a - b);
    const series = sampleSpots.map((s) => ({
      spot: s,
      pnl: Math.round(resolvedLegs.reduce((sum, l) => sum + legExpiryPnl(l, s, l.premium, lotSize), 0)),
    }));

    // Check wing slopes for unlimited profit/loss
    const highSlope = resolvedLegs.reduce((sum, l) => {
      if (l.side !== "CE") return sum;
      return sum + (l.action === "BUY" ? 1 : -1) * l.lots * lotSize;
    }, 0);
    const lowSlope = resolvedLegs.reduce((sum, l) => {
      if (l.side !== "PE") return sum;
      return sum + (l.action === "BUY" ? -1 : 1) * l.lots * lotSize;
    }, 0);

    const pnls = series.map((p) => p.pnl);
    const maxVal = Math.max(...pnls);
    const minVal = Math.min(...pnls);
    const unlimitedProfit = highSlope > 0;
    const unlimitedLoss = highSlope < 0;

    // Approximate breakevens by sign changes
    const breakevens = [];
    for (let i = 1; i < series.length; i += 1) {
      const prev = series[i - 1];
      const cur = series[i];
      if ((prev.pnl < 0 && cur.pnl >= 0) || (prev.pnl > 0 && cur.pnl <= 0)) {
        const ratio = Math.abs(prev.pnl) / (Math.abs(prev.pnl) + Math.abs(cur.pnl) || 1);
        breakevens.push(Math.round(prev.spot + ratio * (cur.spot - prev.spot)));
      }
    }

    const rrNum = !unlimitedProfit && !unlimitedLoss && minVal < 0
      ? maxVal / Math.abs(minVal)
      : null;
    const rr = rrNum != null ? rrNum.toFixed(2) : null;

    // Gradient zero offset for green above 0 / red below 0
    const range = maxVal - minVal;
    const zeroOffset = range <= 0 ? 0.5 : Math.max(0, Math.min(1, maxVal / range));

    return {
      resolvedLegs,
      series,
      maxProfit: unlimitedProfit ? "Unlimited" : fmtInr(maxVal),
      maxLoss: unlimitedLoss ? "Unlimited" : fmtInr(minVal),
      breakevens,
      rr: rr ? `1 : ${rr}` : "—",
      rrNum,
      worstSpreadPct: getWorstLegSpreadPct(rows, resolvedLegs),
      netPremium: resolvedLegs.reduce(
        (sum, l) => sum + (l.action === "BUY" ? -1 : 1) * l.premium * l.lots * lotSize,
        0,
      ),
      zeroOffset,
      lowSlope,
    };
  }, [legs, strikes, rows, spot, lotSize]);

  const readiness = useMemo(() => {
    if (!analysis) return null;
    return evaluatePayoffReadiness({
      preset: activePreset,
      straddleInfo,
      vix,
      marketOpen,
      worstSpreadPct: analysis.worstSpreadPct,
      rrValue: analysis.rrNum,
      sig,
      legs: analysis.resolvedLegs,
      spot,
    });
  }, [analysis, activePreset, straddleInfo, vix, marketOpen, sig, spot]);

  if (!strikes.length) {
    return (
      <div style={{ background: C.surface, borderRadius: 10, padding: 20, color: C.muted, fontSize: 12 }}>
        Option chain strikes not loaded yet.
      </div>
    );
  }

  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 14, marginBottom: 12 }}>
      {/* Header + Presets */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.text }}>
            Multi-Leg Expiry Payoff Visualizer (Read-Only)
          </div>
          <div style={{ fontSize: 10, color: C.muted, marginTop: 2 }}>
            Uses live premiums already loaded in the Option Chain · Lot size: {lotSize}
          </div>
        </div>

        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
          {[
            { id: "bull-call", label: "Bull Call Spread" },
            { id: "bear-put", label: "Bear Put Spread" },
            { id: "long-straddle", label: "Long Straddle" },
            { id: "short-straddle", label: "Short Straddle" },
            { id: "iron-condor", label: "Iron Condor" },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              style={{
                padding: "4px 9px",
                borderRadius: 5,
                fontSize: 10,
                fontWeight: 600,
                cursor: "pointer",
                border: `1px solid ${activePreset === p.id ? C.blue : C.border}`,
                background: activePreset === p.id ? "#14253d" : C.surface2,
                color: activePreset === p.id ? C.blue : C.muted,
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* When to use info banner */}
      {PRESET_INFO[activePreset] && (
        <div
          style={{
            background: "#14253d44",
            border: `1px solid ${C.blue}44`,
            borderRadius: 7,
            padding: "7px 10px",
            marginBottom: 12,
            fontSize: 11,
            color: C.text,
            lineHeight: 1.5,
          }}
        >
          <b style={{ color: C.blue }}>💡 When to use ({PRESET_INFO[activePreset].title}):</b>{" "}
          <span style={{ color: C.muted }}>{PRESET_INFO[activePreset].when}</span>
        </div>
      )}

      {/* Live Readiness Checklist (Read-Only) */}
      {readiness && (
        <div
          style={{
            background: readiness.verdict.bg,
            border: `1px solid ${readiness.verdict.border}`,
            borderRadius: 8,
            padding: "9px 12px",
            marginBottom: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: C.text, letterSpacing: 0.4 }}>
              LIVE CONDITIONS CHECKLIST (Read-Only · Not Auto-Trade)
            </span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                color: readiness.verdict.color,
                padding: "2px 8px",
                borderRadius: 4,
                border: `1px solid ${readiness.verdict.color}55`,
                background: C.bg,
              }}
            >
              {readiness.verdict.label}
            </span>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", fontSize: 10 }}>
            {readiness.checks.map((c, idx) => (
              <span key={idx} title={c.detail} style={{ color: c.level === "pass" ? C.green : c.level === "fail" ? C.red : C.yellow, cursor: "help" }}>
                {c.level === "pass" ? "✓" : c.level === "fail" ? "✕" : "⚠"} <b>{c.label}</b>
                <span style={{ color: C.muted }}> — {c.detail}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* KPI Strip */}
      {analysis && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8, marginBottom: 12 }}>
          {[
            { label: "MAX PROFIT", value: analysis.maxProfit, color: C.green },
            { label: "MAX LOSS", value: analysis.maxLoss, color: C.red },
            {
              label: "BREAKEVEN(S)",
              value: analysis.breakevens.length ? analysis.breakevens.map((b) => b.toLocaleString("en-IN")).join(" · ") : "—",
              color: C.yellow,
            },
            { label: "RISK : REWARD", value: analysis.rr, color: C.blue },
            {
              label: analysis.netPremium >= 0 ? "NET CREDIT" : "NET DEBIT",
              value: fmtInr(analysis.netPremium),
              color: analysis.netPremium >= 0 ? C.green : C.text,
            },
          ].map((k) => (
            <div key={k.label} style={{ background: C.surface2, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 10px" }}>
              <div style={{ fontSize: 9, color: C.muted, letterSpacing: 0.5 }}>{k.label}</div>
              <div style={{ fontSize: 14, fontWeight: 800, color: k.color, marginTop: 2 }}>{k.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Payoff Chart */}
      {analysis && (
        <div style={{ width: "100%", height: 260, marginBottom: 12 }}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={analysis.series} margin={{ top: 18, right: 16, left: 10, bottom: 2 }}>
              <defs>
                <linearGradient id="payoffSplit" x1="0" y1="0" x2="0" y2="1">
                  <stop offset={analysis.zeroOffset} stopColor={C.green} stopOpacity={0.35} />
                  <stop offset={analysis.zeroOffset} stopColor={C.red} stopOpacity={0.35} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={C.border} strokeDasharray="3 3" opacity={0.5} />
              <XAxis
                dataKey="spot"
                tick={{ fill: C.muted, fontSize: 9 }}
                tickFormatter={(v) => v.toLocaleString("en-IN")}
                minTickGap={35}
              />
              <YAxis
                tick={{ fill: C.muted, fontSize: 9 }}
                tickFormatter={(v) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v))}
                width={48}
              />
              <Tooltip
                contentStyle={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, fontSize: 11 }}
                labelFormatter={(v) => `Expiry Spot: ${Number(v).toLocaleString("en-IN")}`}
                formatter={(v) => [fmtInr(v), "Net P&L"]}
              />
              <ReferenceLine y={0} stroke={C.muted} strokeDasharray="4 3" />
              {spot > 0 && (
                <ReferenceLine
                  x={analysis.series.reduce((best, p) => (Math.abs(p.spot - spot) < Math.abs(best.spot - spot) ? p : best), analysis.series[0]).spot}
                  stroke={C.blue}
                  strokeDasharray="4 3"
                  label={{ value: "Spot", position: "top", fill: C.blue, fontSize: 9 }}
                />
              )}
              <Area
                type="monotone"
                dataKey="pnl"
                stroke={C.blue}
                strokeWidth={2}
                fill="url(#payoffSplit)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Editable Legs Table */}
      <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <span style={{ fontSize: 10, fontWeight: 700, color: C.muted, letterSpacing: 0.6 }}>
            STRATEGY LEGS ({legs.length})
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {onSendToMock && legs.length > 0 && (
              <button
                type="button"
                onClick={() => onSendToMock({
                  preset: activePreset,
                  name: PRESET_INFO[activePreset]?.title || "Custom Strategy",
                  legs: legs.map((l) => ({ action: l.action, side: l.side, strike: l.strike, lots: l.lots })),
                })}
                style={{
                  padding: "3px 9px",
                  borderRadius: 5,
                  border: `1px solid ${C.green}`,
                  background: C.greenBg,
                  color: C.green,
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                🧩 Send to Multi-Leg Mock →
              </button>
            )}
            <button
              type="button"
              onClick={addLeg}
              style={{
                padding: "3px 9px",
                borderRadius: 5,
                border: `1px solid ${C.blue}66`,
                background: "#14253d",
                color: C.blue,
                fontSize: 10,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              + Add Leg
            </button>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {legs.map((leg) => {
            const prem = getLegPremium(rows, leg.strike, leg.side);
            return (
              <div
                key={leg.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  background: C.surface2,
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  padding: "6px 10px",
                  fontSize: 11,
                }}
              >
                <button
                  type="button"
                  onClick={() => updateLeg(leg.id, { action: leg.action === "BUY" ? "SELL" : "BUY" })}
                  style={{
                    minWidth: 46,
                    padding: "3px 7px",
                    borderRadius: 4,
                    border: `1px solid ${leg.action === "BUY" ? C.green : C.red}66`,
                    background: leg.action === "BUY" ? C.greenBg : C.redBg,
                    color: leg.action === "BUY" ? C.green : C.red,
                    fontWeight: 700,
                    fontSize: 10,
                    cursor: "pointer",
                  }}
                >
                  {leg.action}
                </button>

                <select
                  value={leg.strike}
                  onChange={(e) => updateLeg(leg.id, { strike: Number(e.target.value) })}
                  style={{ background: C.bg, color: C.text, border: `1px solid ${C.border}`, borderRadius: 4, padding: "3px 6px", fontSize: 11 }}
                >
                  {strikes.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>

                <select
                  value={leg.side}
                  onChange={(e) => updateLeg(leg.id, { side: e.target.value })}
                  style={{ background: C.bg, color: C.text, border: `1px solid ${C.border}`, borderRadius: 4, padding: "3px 6px", fontSize: 11 }}
                >
                  <option value="CE">CE</option>
                  <option value="PE">PE</option>
                </select>

                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: C.muted, fontSize: 10 }}>
                  Lots
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={leg.lots}
                    onChange={(e) => updateLeg(leg.id, { lots: Math.max(1, parseInt(e.target.value || "1", 10)) })}
                    style={{ width: 46, background: C.bg, color: C.text, border: `1px solid ${C.border}`, borderRadius: 4, padding: "3px 6px", fontSize: 11 }}
                  />
                </label>

                <span style={{ color: C.muted, marginLeft: "auto" }}>
                  LTP: <b style={{ color: C.text }}>₹{prem.toFixed(2)}</b>
                </span>

                <button
                  type="button"
                  onClick={() => removeLeg(leg.id)}
                  title="Remove leg"
                  style={{ border: 0, background: "transparent", color: C.muted, cursor: "pointer", fontSize: 12, padding: "0 4px" }}
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
