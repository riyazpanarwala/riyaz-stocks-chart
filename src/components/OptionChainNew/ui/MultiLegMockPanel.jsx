"use client";

import React, { useEffect, useMemo, useState } from "react";
import { C } from "../constants.js";
import { formatIstTime } from "../utils/mockTrading.js";
import {
  MULTI_LEG_PRESETS,
  buildMultiLegCsvReport,
  buildPresetLegs,
  formatLegsSummary,
  getLegQuote,
  getPresetLabel,
  resolveLegPrice,
  suggestStrategyRisk,
  summarizeStrategyPayoff,
} from "../utils/multiLegMock.js";

function fmtInr(val) {
  const n = Number(val) || 0;
  const abs = Math.abs(Math.round(n));
  const sign = n < 0 ? "-" : n > 0 ? "+" : "";
  return `${sign}₹${abs.toLocaleString("en-IN")}`;
}

function triggerDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function MultiLegMockPanel({
  trades = [],
  openTrades = [],
  closedTrades = [],
  liveMetricsById = {},
  stats,
  rows = [],
  spot = 0,
  atm = 0,
  lotSize = 1,
  currentSymbol = null,
  currentExpiry = null,
  crossSymbolOpenTrades = [],
  autoSettings = { autoEntry: false, autoPreset: "bull-call", fillMode: "bidask" },
  setAutoSettings = null,
  autoStatus = null,
  placeStrategyTrade,
  closeTrade,
  closeAllOpen,
  updateTradeRisk,
  deleteTrade,
  clearClosedTrades,
  pendingPreset = null,
  onClearPendingPreset = null,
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

  const [preset, setPreset] = useState("bull-call");
  const [strategyName, setStrategyName] = useState("Bull Call Spread");
  const [legs, setLegs] = useState([]);
  const [fillMode, setFillMode] = useState("bidask");
  const [slRs, setSlRs] = useState("");
  const [targetRs, setTargetRs] = useState("");
  const [autoRisk, setAutoRisk] = useState(true);
  const [note, setNote] = useState("");
  const [toast, setToast] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [editingRiskId, setEditingRiskId] = useState(null);
  const [draftSl, setDraftSl] = useState("");
  const [draftTarget, setDraftTarget] = useState("");

  // Load default Bull Call Spread once strikes arrive
  useEffect(() => {
    if (legs.length === 0 && strikes.length > 0 && !pendingPreset) {
      setLegs(buildPresetLegs("bull-call", strikes, atmIdx));
    }
  }, [strikes, atmIdx, legs.length, pendingPreset]);

  // Pre-fill legs sent from Payoff tab
  useEffect(() => {
    if (!pendingPreset?.legs?.length) return;
    setPreset(pendingPreset.preset || "custom");
    setStrategyName(pendingPreset.name || getPresetLabel(pendingPreset.preset));
    setLegs(pendingPreset.legs.map((l) => ({
      id: `${l.action}-${l.side}-${l.strike}-${Math.random().toString(36).slice(2, 6)}`,
      action: l.action,
      side: l.side,
      strike: l.strike,
      lots: l.lots || 1,
    })));
    setToast(`Loaded "${pendingPreset.name || getPresetLabel(pendingPreset.preset)}" from Payoff tab — click Place Multi-Leg Mock Trade to enter.`);
    onClearPendingPreset?.();
  }, [pendingPreset, onClearPendingPreset]);

  const applyPreset = (id) => {
    setPreset(id);
    setStrategyName(getPresetLabel(id));
    setLegs(buildPresetLegs(id, strikes, atmIdx));
    setAutoRisk(true);
  };

  const updateLeg = (id, patch) => {
    setPreset("custom");
    setLegs((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const addLeg = () => {
    if (!strikes.length) return;
    setPreset("custom");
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
    setPreset("custom");
    setLegs((prev) => prev.filter((l) => l.id !== id));
  };

  const preview = useMemo(
    () => summarizeStrategyPayoff(legs, rows, strikes, spot, lotSize, fillMode),
    [legs, rows, strikes, spot, lotSize, fillMode],
  );

  const suggestedRisk = useMemo(
    () => suggestStrategyRisk(preview, preset),
    [preview, preset],
  );

  // Auto-fill SL and Target from strategy risk logic until user manually overrides
  useEffect(() => {
    if (!autoRisk || !preview) return;
    if (suggestedRisk.slRs != null) setSlRs(String(suggestedRisk.slRs));
    if (suggestedRisk.targetRs != null) setTargetRs(String(suggestedRisk.targetRs));
  }, [autoRisk, preview, suggestedRisk.slRs, suggestedRisk.targetRs]);

  const handlePlaceTrade = () => {
    if (!legs.length || !strikes.length) return;
    if (preview?.missingLegPrice) {
      setErrorMsg("Cannot place trade: one or more legs lack a valid live entry price.");
      setTimeout(() => setErrorMsg(""), 5000);
      return;
    }
    const ok = placeStrategyTrade({
      name: strategyName.trim() || getPresetLabel(preset),
      preset,
      legs,
      fillMode,
      slRs: slRs ? Number(slRs) : null,
      targetRs: targetRs ? Number(targetRs) : null,
      note,
    });
    if (ok) {
      setErrorMsg("");
      setToast(`Placed mock trade: ${strategyName.trim() || getPresetLabel(preset)} (${formatLegsSummary(legs)})`);
      setNote("");
      setTimeout(() => setToast(""), 5000);
    } else {
      setErrorMsg("Cannot place trade: ensure the chain matches this symbol/expiry and all legs have live prices > 0.");
      setTimeout(() => setErrorMsg(""), 5000);
    }
  };

  const handleCloseTrade = (tradeId) => {
    const res = closeTrade(tradeId, "MANUAL_EXIT");
    if (res && res.closed === false) {
      setErrorMsg(res.reason || "Could not close trade without live quotes.");
      setTimeout(() => setErrorMsg(""), 6000);
    } else {
      setErrorMsg("");
    }
  };

  const handleCloseAllOpen = () => {
    const res = closeAllOpen();
    if (res && typeof res.skippedCount === "number" && res.skippedCount > 0) {
      setErrorMsg(
        `Closed ${res.closedCount} trade${res.closedCount === 1 ? "" : "s"}. Kept ${res.skippedCount} open due to other symbol/expiry or missing exit quotes.`,
      );
      setTimeout(() => setErrorMsg(""), 6000);
    } else {
      setErrorMsg("");
    }
  };

  const handleDownloadCsv = () => {
    const csv = buildMultiLegCsvReport(trades, liveMetricsById);
    triggerDownload(csv, `multi-leg-mock-trades-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv;charset=utf-8");
  };

  const startRiskEdit = (trade) => {
    setEditingRiskId(trade.id);
    setDraftSl(trade.slRs != null ? String(trade.slRs) : "");
    setDraftTarget(trade.targetRs != null ? String(trade.targetRs) : "");
  };

  const saveRiskEdit = (tradeId) => {
    updateTradeRisk(tradeId, { slRs: draftSl, targetRs: draftTarget });
    setEditingRiskId(null);
  };

  const incompleteSuffix = stats.incompleteOpenCount > 0 ? " *" : "";
  const kpis = [
    { label: "TOTAL STRATEGIES", value: `${stats.totalTrades} (${stats.openCount} Open)`, color: C.text },
    { label: "WIN RATE", value: `${stats.winRatePct}% (${stats.wins}W / ${stats.losses}L)`, color: stats.winRatePct >= 50 ? C.green : stats.closedCount ? C.red : C.muted },
    { label: "REALIZED P&L", value: fmtInr(stats.realizedPnlRs), color: stats.realizedPnlRs >= 0 ? C.green : C.red },
    {
      label: stats.incompleteOpenCount > 0 ? `UNREALIZED (${stats.incompleteOpenCount} excl.)` : "UNREALIZED (MTM)",
      value: `${fmtInr(stats.unrealizedPnlRs)}${incompleteSuffix}`,
      color: stats.unrealizedPnlRs >= 0 ? C.green : C.red,
    },
    { label: "NET P&L", value: `${fmtInr(stats.netPnlRs)}${incompleteSuffix}`, color: stats.netPnlRs >= 0 ? C.green : C.red },
    { label: "MAX DRAWDOWN", value: `₹${Math.round(stats.maxDrawdownRs).toLocaleString("en-IN")}`, color: stats.maxDrawdownRs > 0 ? C.red : C.muted },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Header */}
      <div style={{
        background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "12px 14px",
        display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10,
      }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.text }}>
            🧩 Multi-Leg Strategy Mock Trading ({currentSymbol || "—"}{currentExpiry ? ` · ${currentExpiry}` : ""})
          </div>
          <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>
            Paper-trade BUY &amp; SELL spreads (Bull Call Spread, Iron Condor, Straddles, custom) with live MTM P&amp;L. Saved locally across sessions.
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {openTrades.length > 0 && (
            <button
              type="button"
              onClick={handleCloseAllOpen}
              style={{
                padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11, fontWeight: 700,
                border: `1px solid ${C.yellow}`, background: "#2d2200", color: C.yellow,
              }}
            >
              Close All Open ({openTrades.length})
            </button>
          )}
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={trades.length === 0}
            style={{
              padding: "5px 10px", borderRadius: 6, fontSize: 11, fontWeight: 600,
              cursor: trades.length ? "pointer" : "not-allowed",
              border: `1px solid ${C.border}`, background: C.surface2, color: C.text,
              opacity: trades.length ? 1 : 0.5,
            }}
          >
            📄 CSV
          </button>
          {closedTrades.length > 0 && (
            <button
              type="button"
              onClick={clearClosedTrades}
              style={{
                padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11,
                border: `1px solid ${C.border}`, background: C.surface2, color: C.red,
              }}
            >
              Clear Closed
            </button>
          )}
        </div>
      </div>

      {toast && (
        <div style={{
          background: "#052e16", border: `1px solid ${C.green}66`, borderRadius: 8,
          padding: "8px 12px", fontSize: 11, color: C.green, fontWeight: 600,
        }}>
          ✓ {toast}
        </div>
      )}

      {errorMsg && (
        <div style={{
          background: C.redBg, border: `1px solid ${C.red}88`, borderRadius: 8,
          padding: "8px 12px", fontSize: 11, color: C.red, fontWeight: 600,
        }}>
          ⚠ {errorMsg}
        </div>
      )}

      {/* Auto-Entry Rules Bar */}
      {setAutoSettings && autoStatus && (
        <div style={{
          background: C.surface, border: `1px solid ${autoSettings.autoEntry ? C.green + "66" : C.border}`,
          borderRadius: 8, padding: "10px 14px", display: "flex", flexDirection: "column", gap: 8,
        }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => setAutoSettings((prev) => ({ ...prev, autoEntry: !prev.autoEntry }))}
                style={{
                  padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11, fontWeight: 700,
                  border: `1px solid ${autoSettings.autoEntry ? C.green : C.border}`,
                  background: autoSettings.autoEntry ? C.greenBg : C.surface2,
                  color: autoSettings.autoEntry ? C.green : C.muted,
                }}
              >
                Auto-Entry: {autoSettings.autoEntry ? "ON" : "OFF"}
              </button>

              <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, color: C.muted }}>
                Strategy
                <select
                  value={autoSettings.autoPreset}
                  onChange={(e) => setAutoSettings((prev) => ({ ...prev, autoPreset: e.target.value }))}
                  style={{
                    background: C.bg, color: C.text, border: `1px solid ${C.border}`,
                    borderRadius: 5, padding: "4px 6px", fontSize: 11,
                  }}
                >
                  {MULTI_LEG_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </label>

              <span style={{ fontSize: 10, color: C.muted }}>
                {!autoSettings.autoEntry
                  ? "Turn ON to auto-enter when all conditions are FAVORABLE (30m cooldown, 1 open per strategy)."
                  : !autoStatus.gate?.allowed
                    ? `⏸ ${autoStatus.gate?.label}`
                    : autoStatus.readiness?.canAutoEnter
                      ? "✓ All conditions FAVORABLE — ready to enter"
                      : `Waiting: ${autoStatus.readiness?.firstBlocker || "conditions not met"}`}
              </span>
            </div>

            <span style={{
              fontSize: 10, fontWeight: 800, padding: "2px 8px", borderRadius: 4,
              color: autoStatus.readiness?.verdict === "FAVORABLE"
                ? C.green
                : autoStatus.readiness?.verdict === "CAUTION"
                  ? C.yellow
                  : C.red,
              border: `1px solid ${autoStatus.readiness?.verdict === "FAVORABLE"
                ? C.green
                : autoStatus.readiness?.verdict === "CAUTION"
                  ? C.yellow
                  : C.red}55`,
              background: C.bg,
            }}>
              {autoStatus.readiness?.verdict || "AVOID"}
            </span>
          </div>

          {autoStatus.readiness?.checks?.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px", fontSize: 10 }}>
              {autoStatus.readiness.checks.map((c, idx) => (
                <span
                  key={idx}
                  title={c.detail}
                  style={{
                    color: c.level === "pass" ? C.green : c.level === "fail" ? C.red : C.yellow,
                    cursor: "help",
                  }}
                >
                  {c.level === "pass" ? "✓" : c.level === "fail" ? "✕" : "⚠"} <b>{c.label}</b>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* KPI Strip */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))", gap: 8 }}>
        {kpis.map((k) => (
          <div key={k.label} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px" }}>
            <div style={{ fontSize: 9, color: C.muted, letterSpacing: 0.4 }}>{k.label}</div>
            <div style={{ fontSize: 14, fontWeight: 800, color: k.color, marginTop: 3 }}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Strategy Builder & Entry */}
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.text }}>
            Build &amp; Place Multi-Leg Mock Strategy · Lot Size: {lotSize}
          </div>
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            {MULTI_LEG_PRESETS.map((p) => (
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
                  border: `1px solid ${preset === p.id ? C.blue : C.border}`,
                  background: preset === p.id ? "#14253d" : C.surface2,
                  color: preset === p.id ? C.blue : C.muted,
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Name + Fill mode row */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, color: C.muted }}>
            Strategy Name
            <input
              type="text"
              value={strategyName}
              onChange={(e) => setStrategyName(e.target.value)}
              placeholder="e.g. Bull Call Spread"
              style={{
                width: 190, background: C.bg, color: C.text, border: `1px solid ${C.border}`,
                borderRadius: 5, padding: "4px 8px", fontSize: 11,
              }}
            />
          </label>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, color: C.muted }}>
            Fill Price
            <select
              value={fillMode}
              onChange={(e) => setFillMode(e.target.value)}
              style={{
                background: C.bg, color: C.text, border: `1px solid ${C.border}`,
                borderRadius: 5, padding: "4px 8px", fontSize: 11,
              }}
            >
              <option value="bidask">Bid / Ask (Realistic)</option>
              <option value="ltp">LTP</option>
            </select>
          </label>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, color: C.muted }}>
            Auto SL (₹)
            <input
              type="number"
              min={0}
              value={slRs}
              onChange={(e) => { setAutoRisk(false); setSlRs(e.target.value); }}
              placeholder="Auto"
              title={suggestedRisk.ruleLabel || "Strategy-based stop loss"}
              style={{
                width: 82, background: C.bg, color: C.text, border: `1px solid ${C.border}`,
                borderRadius: 5, padding: "4px 6px", fontSize: 11,
              }}
            />
          </label>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, color: C.muted }}>
            Auto Target (₹)
            <input
              type="number"
              min={0}
              value={targetRs}
              onChange={(e) => { setAutoRisk(false); setTargetRs(e.target.value); }}
              placeholder="Auto"
              title={suggestedRisk.ruleLabel || "Strategy-based profit target"}
              style={{
                width: 82, background: C.bg, color: C.text, border: `1px solid ${C.border}`,
                borderRadius: 5, padding: "4px 6px", fontSize: 11,
              }}
            />
          </label>

          <button
            type="button"
            onClick={() => {
              setAutoRisk(true);
              if (suggestedRisk.slRs != null) setSlRs(String(suggestedRisk.slRs));
              if (suggestedRisk.targetRs != null) setTargetRs(String(suggestedRisk.targetRs));
            }}
            title={suggestedRisk.ruleLabel ? `Auto-fill: ${suggestedRisk.ruleLabel}` : "Auto-calculate SL & Target"}
            style={{
              padding: "4px 8px", borderRadius: 5, cursor: "pointer", fontSize: 10, fontWeight: 700,
              border: `1px solid ${autoRisk ? C.blue : C.border}`,
              background: autoRisk ? "#14253d" : C.surface2,
              color: autoRisk ? C.blue : C.muted,
            }}
          >
            Auto{autoRisk ? " ✓" : ""}
          </button>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Entry note (optional)"
            style={{
              flex: 1, minWidth: 140, background: C.bg, color: C.text, border: `1px solid ${C.border}`,
              borderRadius: 5, padding: "4px 8px", fontSize: 11,
            }}
          />
        </div>

        {/* Legs Editor */}
        {!strikes.length ? (
          <div style={{ fontSize: 11, color: C.muted, padding: "8px 0" }}>
            Option chain strikes not loaded yet.
          </div>
        ) : (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 }}>
              {legs.map((leg) => {
                const quote = getLegQuote(rows, leg.strike, leg.side);
                const estPrice = resolveLegPrice(quote, leg.action, { phase: "entry", fillMode });
                return (
                  <div
                    key={leg.id}
                    style={{
                      display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
                      background: C.surface2, border: `1px solid ${C.border}`,
                      borderRadius: 6, padding: "6px 10px", fontSize: 11,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => updateLeg(leg.id, { action: leg.action === "BUY" ? "SELL" : "BUY" })}
                      style={{
                        minWidth: 48, padding: "3px 7px", borderRadius: 4,
                        border: `1px solid ${leg.action === "BUY" ? C.green : C.red}66`,
                        background: leg.action === "BUY" ? C.greenBg : C.redBg,
                        color: leg.action === "BUY" ? C.green : C.red,
                        fontWeight: 700, fontSize: 10, cursor: "pointer",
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

                    <span style={{ color: C.muted, fontSize: 10 }}>
                      Qty: <b style={{ color: C.text }}>{leg.lots * lotSize}</b>
                    </span>

                    <span style={{ color: C.muted, marginLeft: "auto", fontSize: 10 }}>
                      {fillMode === "bidask" ? `Fill (${leg.action === "BUY" ? "Ask" : "Bid"}): ` : "LTP: "}
                      <b style={{ color: estPrice > 0 ? C.text : C.red }}>₹{estPrice.toFixed(2)}</b>
                      {quote.bid > 0 || quote.ask > 0 ? (
                        <span style={{ marginLeft: 6, fontSize: 9 }}>
                          (B: {quote.bid.toFixed(1)} / A: {quote.ask.toFixed(1)} / LTP: {quote.ltp.toFixed(1)})
                        </span>
                      ) : null}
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

            {/* Preview + Action Bar */}
            <div style={{
              display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10,
              paddingTop: 10, borderTop: `1px solid ${C.border}`,
            }}>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 11 }}>
                {preview && (
                  <>
                    <span style={{ color: C.muted }}>
                      {preview.netCashflowRs >= 0 ? "Net Credit: " : "Net Debit: "}
                      <b style={{ color: preview.netCashflowRs >= 0 ? C.green : C.text }}>{fmtInr(preview.netCashflowRs)}</b>
                    </span>
                    <span style={{ color: C.muted }}>
                      Max Profit: <b style={{ color: C.green }}>{preview.unlimitedProfit ? "Unlimited" : fmtInr(preview.maxProfitRs)}</b>
                    </span>
                    <span style={{ color: C.muted }}>
                      Max Loss: <b style={{ color: C.red }}>{preview.unlimitedLoss ? "Unlimited" : fmtInr(preview.maxLossRs)}</b>
                    </span>
                    <span style={{ color: C.muted }}>
                      BE: <b style={{ color: C.yellow }}>
                        {preview.breakevens.length ? preview.breakevens.map((b) => b.toLocaleString("en-IN")).join(" · ") : "—"}
                      </b>
                    </span>
                    {preview.rrNum != null && (
                      <span style={{ color: C.muted }}>
                        R:R <b style={{ color: C.blue }}>1 : {preview.rrNum.toFixed(2)}</b>
                      </span>
                    )}
                  </>
                )}
              </div>

              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  onClick={addLeg}
                  style={{
                    padding: "6px 11px", borderRadius: 6, cursor: "pointer", fontSize: 11, fontWeight: 700,
                    border: `1px solid ${C.blue}66`, background: "#14253d", color: C.blue,
                  }}
                >
                  + Add Leg
                </button>
                <button
                  type="button"
                  onClick={handlePlaceTrade}
                  disabled={!legs.length || !currentSymbol || Boolean(preview?.missingLegPrice)}
                  title={preview?.missingLegPrice ? "All legs need live prices > 0 before placing a trade" : undefined}
                  style={{
                    padding: "6px 14px", borderRadius: 6, fontSize: 11, fontWeight: 800,
                    cursor: legs.length && currentSymbol && !preview?.missingLegPrice ? "pointer" : "not-allowed",
                    border: `1px solid ${C.green}`, background: C.greenBg, color: C.green,
                    opacity: legs.length && currentSymbol && !preview?.missingLegPrice ? 1 : 0.5,
                  }}
                >
                  + Place Multi-Leg Mock Trade
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Cross-symbol warning */}
      {crossSymbolOpenTrades.length > 0 && (
        <div style={{
          background: "#2b220a", border: `1px solid ${C.yellow}`, borderRadius: 8, padding: "8px 12px",
          fontSize: 11, color: C.yellow, fontWeight: 600,
        }}>
          ⚠️ {crossSymbolOpenTrades.length} open multi-leg {crossSymbolOpenTrades.length === 1 ? "position is" : "positions are"} on another symbol/expiry (
          {crossSymbolOpenTrades.map((t) => `${t.symbol} ${t.expiry}`).join(", ")}). Switch back to see live MTM P&amp;L.
        </div>
      )}

      {/* Open Multi-Leg Positions */}
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 8 }}>
          Open Multi-Leg Positions ({openTrades.length})
        </div>
        {openTrades.length === 0 ? (
          <div style={{ fontSize: 11, color: C.muted }}>
            No open multi-leg mock positions. Select a preset like Bull Call Spread above and click &ldquo;+ Place Multi-Leg Mock Trade&rdquo;.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {openTrades.map((t) => {
              const m = liveMetricsById[t.id] || { pnlRs: 0, legDetails: t.legs, missingQuote: true };
              const unavailable = Boolean(m.pausedSymbol || m.missingQuote);
              const pnlColor = unavailable ? C.muted : (m.pnlRs >= 0 ? C.green : C.red);
              const isEditing = editingRiskId === t.id;
              return (
                <div
                  key={t.id}
                  style={{
                    background: C.surface2, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: C.text }}>
                        {t.name}{" "}
                        <span style={{ fontSize: 10, fontWeight: 600, color: C.blue }}>
                          {t.symbol} · {t.expiry}
                        </span>
                      </div>
                      <div style={{ fontSize: 10, color: C.muted, marginTop: 2 }}>
                        {t.dateKey} {formatIstTime(t.entryTime)} IST · Entry Spot: {Math.round(t.entrySpot)} · Fill: {t.fillMode === "ltp" ? "LTP" : "Bid/Ask"} ·{" "}
                        {t.netEntryCashflowRs >= 0 ? "Net Credit" : "Net Debit"}: <b style={{ color: C.text }}>{fmtInr(t.netEntryCashflowRs)}</b>
                        {t.note ? ` · ${t.note}` : ""}
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <div style={{ textAlign: "right" }}>
                        <div style={{ fontSize: 9, color: C.muted }}>LIVE MTM P&amp;L</div>
                        <div style={{ fontSize: 15, fontWeight: 800, color: pnlColor }}>
                          {m.pausedSymbol
                            ? "Paused (other symbol)"
                            : m.missingQuote
                              ? "Unavailable (missing quote)"
                              : fmtInr(m.pnlRs)}
                        </div>
                        <div style={{ fontSize: 9, color: C.muted }}>
                          MFE: <span style={{ color: C.green }}>{fmtInr(t.maxPnlRs ?? 0)}</span> · MAE: <span style={{ color: C.red }}>{fmtInr(t.minPnlRs ?? 0)}</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => (isEditing ? setEditingRiskId(null) : startRiskEdit(t))}
                        style={{
                          padding: "4px 9px", borderRadius: 5, cursor: "pointer", fontSize: 10, fontWeight: 700,
                          border: `1px solid ${C.border}`, background: C.bg, color: C.text,
                        }}
                      >
                        {t.slRs || t.targetRs ? `SL: ${t.slRs ? `₹${t.slRs}` : "—"} / Tgt: ${t.targetRs ? `₹${t.targetRs}` : "—"}` : "Set SL/Tgt"}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleCloseTrade(t.id)}
                        style={{
                          padding: "5px 10px", borderRadius: 5, cursor: "pointer", fontSize: 10, fontWeight: 700,
                          border: `1px solid ${C.red}`, background: C.redBg, color: C.red,
                        }}
                      >
                        Close Strategy
                      </button>

                      {unavailable && (
                        <button
                          type="button"
                          onClick={() => deleteTrade(t.id)}
                          title="Discard trade without booking P&L (for expired or unquoted positions)"
                          style={{
                            padding: "5px 9px", borderRadius: 5, cursor: "pointer", fontSize: 10, fontWeight: 600,
                            border: `1px solid ${C.border}`, background: C.bg, color: C.muted,
                          }}
                        >
                          Discard
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditing && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8, fontSize: 10 }}>
                      <label style={{ color: C.muted }}>
                        SL Loss (₹){" "}
                        <input
                          type="number"
                          min={0}
                          value={draftSl}
                          onChange={(e) => setDraftSl(e.target.value)}
                          placeholder="e.g. 2000"
                          style={{ width: 80, background: C.bg, color: C.text, border: `1px solid ${C.border}`, borderRadius: 4, padding: "2px 6px", fontSize: 10 }}
                        />
                      </label>
                      <label style={{ color: C.muted }}>
                        Target Profit (₹){" "}
                        <input
                          type="number"
                          min={0}
                          value={draftTarget}
                          onChange={(e) => setDraftTarget(e.target.value)}
                          placeholder="e.g. 3000"
                          style={{ width: 80, background: C.bg, color: C.text, border: `1px solid ${C.border}`, borderRadius: 4, padding: "2px 6px", fontSize: 10 }}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => saveRiskEdit(t.id)}
                        style={{
                          padding: "3px 8px", borderRadius: 4, cursor: "pointer", fontSize: 10, fontWeight: 700,
                          border: `1px solid ${C.green}`, background: C.greenBg, color: C.green,
                        }}
                      >
                        Save
                      </button>
                    </div>
                  )}

                  {/* Leg-by-leg breakdown */}
                  <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10 }}>
                      <thead>
                        <tr style={{ color: C.muted, borderBottom: `1px solid ${C.border}`, textAlign: "left" }}>
                          <th style={{ padding: "4px 6px" }}>Action</th>
                          <th style={{ padding: "4px 6px" }}>Strike</th>
                          <th style={{ padding: "4px 6px" }}>Type</th>
                          <th style={{ padding: "4px 6px" }}>Qty (Lots)</th>
                          <th style={{ padding: "4px 6px" }}>Entry</th>
                          <th style={{ padding: "4px 6px" }}>Live Exit</th>
                          <th style={{ padding: "4px 6px", textAlign: "right" }}>Leg P&amp;L</th>
                        </tr>
                      </thead>
                      <tbody>
                        {m.legDetails.map((l) => {
                          const lc = m.pausedSymbol || !(l.currentPrice > 0) ? C.muted : (l.pnlRs >= 0 ? C.green : C.red);
                          return (
                            <tr key={l.id} style={{ borderBottom: `1px solid ${C.border}44` }}>
                              <td style={{ padding: "4px 6px", fontWeight: 700, color: l.action === "BUY" ? C.green : C.red }}>{l.action}</td>
                              <td style={{ padding: "4px 6px", color: C.text, fontWeight: 600 }}>{l.strike}</td>
                              <td style={{ padding: "4px 6px", color: C.text }}>{l.side}</td>
                              <td style={{ padding: "4px 6px", color: C.muted }}>{l.qty} ({l.lots}L)</td>
                              <td style={{ padding: "4px 6px", color: C.text }}>₹{l.entryPrice.toFixed(2)}</td>
                              <td style={{ padding: "4px 6px", color: C.text }}>{l.currentPrice > 0 ? `₹${l.currentPrice.toFixed(2)}` : "—"}</td>
                              <td style={{ padding: "4px 6px", textAlign: "right", fontWeight: 700, color: lc }}>
                                {l.currentPrice > 0 ? `${l.pnlPts >= 0 ? "+" : ""}${l.pnlPts.toFixed(2)} (${fmtInr(l.pnlRs)})` : "—"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Closed Multi-Leg Trades */}
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 8 }}>
          Closed Multi-Leg Trades ({closedTrades.length})
        </div>
        {closedTrades.length === 0 ? (
          <div style={{ fontSize: 11, color: C.muted }}>No closed multi-leg mock trades yet.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
              <thead>
                <tr style={{ color: C.muted, borderBottom: `1px solid ${C.border}`, textAlign: "left" }}>
                  <th style={{ padding: "6px 8px" }}>Strategy</th>
                  <th style={{ padding: "6px 8px" }}>Legs</th>
                  <th style={{ padding: "6px 8px" }}>Spot (In → Out)</th>
                  <th style={{ padding: "6px 8px" }}>Net Cashflow</th>
                  <th style={{ padding: "6px 8px" }}>MFE / MAE</th>
                  <th style={{ padding: "6px 8px" }}>Exit Reason</th>
                  <th style={{ padding: "6px 8px", textAlign: "right" }}>Final P&amp;L</th>
                  <th style={{ padding: "6px 8px" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {closedTrades.map((t) => {
                  const pColor = t.pnlRs > 0 ? C.green : t.pnlRs < 0 ? C.red : C.muted;
                  return (
                    <tr key={t.id} style={{ borderBottom: `1px solid ${C.border}55` }}>
                      <td style={{ padding: "7px 8px", fontWeight: 700, color: C.text }}>
                        {t.name}
                        <div style={{ fontSize: 9, color: C.muted }}>
                          {t.symbol} · {t.expiry} · {t.dateKey} {formatIstTime(t.entryTime)} → {formatIstTime(t.exitTime)}
                        </div>
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10, color: C.text }}>
                        {formatLegsSummary(t.legs)}
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10, color: C.text }}>
                        {Math.round(t.entrySpot ?? 0)} → {Math.round(t.exitSpot ?? t.entrySpot ?? 0)}
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10, color: C.text }}>
                        {fmtInr(t.netEntryCashflowRs)}
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10 }}>
                        <span style={{ color: C.green }}>{fmtInr(t.maxPnlRs ?? 0)}</span>
                        {" / "}
                        <span style={{ color: C.red }}>{fmtInr(t.minPnlRs ?? 0)}</span>
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10, color: C.yellow }}>
                        {t.exitReason}
                      </td>
                      <td style={{ padding: "7px 8px", textAlign: "right", fontWeight: 800, color: pColor }}>
                        {fmtInr(t.pnlRs)}
                      </td>
                      <td style={{ padding: "7px 8px" }}>
                        <button
                          type="button"
                          onClick={() => deleteTrade(t.id)}
                          style={{
                            padding: "3px 7px", borderRadius: 4, cursor: "pointer", fontSize: 10,
                            border: `1px solid ${C.border}`, background: C.surface2, color: C.red,
                          }}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
