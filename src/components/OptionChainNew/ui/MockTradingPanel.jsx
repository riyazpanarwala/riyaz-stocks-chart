import React from "react";
import { C } from "../constants.js";
import {
  buildCsvReport,
  buildExcelXmlReport,
  formatIstTime,
  getSignalBucket,
  getTradeLivePnl,
  getTrailStepLabel,
} from "../utils/mockTrading.js";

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

function fmtRs(val) {
  const n = Number(val) || 0;
  const sign = n > 0 ? "+" : n < 0 ? "-" : "";
  return `${sign}₹${Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function MockTradingPanel({
  dateKey,
  todayDateKey,
  selectedDateKey,
  setSelectedDateKey,
  isViewingToday = true,
  trades = [],
  stats,
  dailySummaries = [],
  livePricesById = {},
  autoMock,
  setAutoMock,
  pauseOverride = false,
  resumeAutoMock = null,
  resetPauseOverride = null,
  lots,
  setLots,
  activeSignalInfo,
  autoMockStatus = null,
  noTradeDiagnostic = null,
  crossSymbolOpenTrades = [],
  currentSymbol = null,
  placeManualMockTrade,
  closeTrade,
  deleteTrade,
  squareOffAllEod,
  clearTodayTrades,
  liveOrder = null,
  now = Date.now(),
}) {
  const openTrades = trades.filter((t) => t.status === "OPEN");
  const closedTrades = trades.filter((t) => t.status === "CLOSED");

  const downloadExcelForDay = (dayKey = dateKey, dayTrades = trades, dayStats = stats) => {
    const xml = buildExcelXmlReport({
      dateKey: dayKey,
      trades: dayTrades,
      stats: dayStats,
      livePricesById: dayKey === todayDateKey ? livePricesById : {},
    });
    triggerDownload(xml, `mock-trading-eod-${dayKey}.xls`, "application/vnd.ms-excel;charset=utf-8");
  };

  const downloadCsv = () => {
    const csv = buildCsvReport({ trades, livePricesById: isViewingToday ? livePricesById : {} });
    triggerDownload(csv, `mock-trading-eod-${dateKey}.csv`, "text/csv;charset=utf-8");
  };

  const kpis = [
    { label: "TOTAL TRADES", value: `${stats.totalTrades} (${stats.openCount} Open)`, color: C.text },
    { label: "WIN RATE", value: `${stats.winRatePct}% (${stats.wins}W / ${stats.losses}L)`, color: stats.winRatePct >= 50 ? C.green : stats.closedCount ? C.red : C.muted },
    { label: "REALIZED P&L", value: fmtRs(stats.realizedPnlRs), color: stats.realizedPnlRs >= 0 ? C.green : C.red },
    { label: "UNREALIZED P&L", value: fmtRs(stats.unrealizedPnlRs), color: stats.unrealizedPnlRs >= 0 ? C.green : C.red },
    { label: "FINAL DAY P&L", value: fmtRs(stats.netPnlRs), color: stats.netPnlRs >= 0 ? C.green : C.red },
    { label: "EST. CHARGES", value: fmtRs(-(stats.estChargesRs ?? 0)), color: (stats.estChargesRs ?? 0) > 0 ? C.yellow : C.muted },
    { label: "NET AFTER CHARGES", value: fmtRs(stats.afterChargesPnlRs ?? stats.netPnlRs), color: (stats.afterChargesPnlRs ?? stats.netPnlRs) >= 0 ? C.green : C.red },
    { label: "PROFIT FACTOR", value: Number.isFinite(stats.profitFactor) ? stats.profitFactor.toFixed(2) : "∞", color: stats.profitFactor >= 1.5 ? C.green : C.yellow },
    { label: "MAX DRAWDOWN", value: `₹${stats.maxDrawdownRs.toLocaleString("en-IN")}`, color: stats.maxDrawdownRs > 0 ? C.red : C.muted },
  ];

  const totalClosedPts = closedTrades.reduce((acc, t) => acc + (t.pnlPts ?? 0), 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Header & Controls */}
      <div style={{
        background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "12px 14px",
        display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10,
      }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.text }}>
            🧪 Localhost Mock Trading Ledger — {dateKey} {isViewingToday ? "(Live Today)" : "(History)"}
          </div>
          <div style={{ fontSize: 11, color: C.muted, marginTop: 2 }}>
            Auto-Mock enters on every generated signal with locked Entry, SL, T1 Breakeven Trail, T2, and 40m Time Stop. Saved locally in browser storage.
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            onClick={() => setAutoMock((v) => !v)}
            style={{
              padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11, fontWeight: 700,
              border: `1px solid ${autoMock ? C.green : C.border}`,
              background: autoMock ? C.greenBg : C.surface2,
              color: autoMock ? C.green : C.muted,
            }}
          >
            Auto-Mock: {autoMock ? "ON" : "OFF"}
          </button>

          {autoMock && isViewingToday && autoMockStatus?.blocked && (
            <span
              style={{
                padding: "4px 9px",
                borderRadius: 6,
                fontSize: 10,
                fontWeight: 700,
                border: `1px solid ${autoMockStatus.reason === "COOLDOWN" ? C.yellow : C.red}`,
                background: autoMockStatus.reason === "COOLDOWN" ? "#2b220a" : C.redBg,
                color: autoMockStatus.reason === "COOLDOWN" ? C.yellow : C.red,
              }}
            >
              {autoMockStatus.label}
            </span>
          )}

          {autoMock && isViewingToday && pauseOverride && resetPauseOverride && (
            <button
              onClick={resetPauseOverride}
              title="Click to restore daily loss / 3-consecutive-loss pause"
              style={{
                padding: "4px 9px",
                borderRadius: 6,
                fontSize: 10,
                fontWeight: 700,
                cursor: "pointer",
                border: `1px solid ${C.yellow}`,
                background: "#2b220a",
                color: C.yellow,
              }}
            >
              Resumed (Ignore Pause Today) ×
            </button>
          )}

          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, color: C.muted }}>
            Lots:
            <select
              value={lots}
              onChange={(e) => setLots(Number(e.target.value) || 1)}
              style={{
                background: C.surface2, color: C.text, border: `1px solid ${C.border}`,
                borderRadius: 5, padding: "4px 6px", fontSize: 11,
              }}
            >
              {[1, 2, 3, 5, 10].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>

          <button
            onClick={placeManualMockTrade}
            disabled={!activeSignalInfo || !isViewingToday || openTrades.length > 0}
            title={openTrades.length > 0 ? "Close the current open trade before placing another" : ""}
            style={{
              padding: "5px 10px", borderRadius: 6, fontSize: 11, fontWeight: 700,
              cursor: activeSignalInfo && isViewingToday && openTrades.length === 0 ? "pointer" : "not-allowed",
              border: `1px solid ${activeSignalInfo && isViewingToday && openTrades.length === 0 ? C.blue : C.border}`,
              background: activeSignalInfo && isViewingToday && openTrades.length === 0 ? (C.blueBg ?? "#0d1f33") : C.surface2,
              color: activeSignalInfo && isViewingToday && openTrades.length === 0 ? C.blue : C.muted,
              opacity: activeSignalInfo && isViewingToday && openTrades.length === 0 ? 1 : 0.6,
            }}
          >
            + Place Mock Trade
          </button>

          {liveOrder && (
            <>
              <button
                onClick={() => liveOrder.setLivePromptEnabled((v) => !v)}
                style={{
                  padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11, fontWeight: 700,
                  border: `1px solid ${liveOrder.livePromptEnabled ? C.yellow : C.border}`,
                  background: liveOrder.livePromptEnabled ? "#2b220a" : C.surface2,
                  color: liveOrder.livePromptEnabled ? C.yellow : C.muted,
                }}
              >
                Live Popup: {liveOrder.livePromptEnabled ? "ON" : "OFF"}
              </button>
              <button
                onClick={() => liveOrder.setAutoManageExit((v) => !v)}
                title="Automatically trail Shoonya SL to Breakeven at T1 and exit at T2 / 40m"
                style={{
                  padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11, fontWeight: 700,
                  border: `1px solid ${liveOrder.autoManageExit ? C.green : C.border}`,
                  background: liveOrder.autoManageExit ? C.greenBg : C.surface2,
                  color: liveOrder.autoManageExit ? C.green : C.muted,
                }}
              >
                Auto-Trail/Exit: {liveOrder.autoManageExit ? "ON" : "OFF"}
              </button>
              {liveOrder.currentSignal && (!liveOrder.livePosition || liveOrder.livePosition.status !== "OPEN") && (
                <button
                  onClick={liveOrder.openConfirmForCurrentSignal}
                  style={{
                    padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11, fontWeight: 700,
                    border: `1px solid ${C.green}`, background: C.greenBg, color: C.green,
                  }}
                >
                  ⚡ Buy Live (Shoonya)
                </button>
              )}
            </>
          )}

          {isViewingToday && openTrades.length > 0 && (
            <button
              onClick={squareOffAllEod}
              style={{
                padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11, fontWeight: 700,
                border: `1px solid ${C.yellow}`, background: "#2d2200", color: C.yellow,
              }}
            >
              Square Off All (EOD)
            </button>
          )}

          <button
            onClick={() => downloadExcelForDay(dateKey, trades, stats)}
            disabled={trades.length === 0}
            style={{
              padding: "5px 11px", borderRadius: 6, fontSize: 11, fontWeight: 700,
              cursor: trades.length ? "pointer" : "not-allowed",
              border: `1px solid ${C.green}`, background: C.greenBg, color: C.green,
              opacity: trades.length ? 1 : 0.5,
            }}
          >
            📊 Download EOD Excel (.xls)
          </button>

          <button
            onClick={downloadCsv}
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

          {isViewingToday && trades.length > 0 && (
            <button
              onClick={clearTodayTrades}
              style={{
                padding: "5px 10px", borderRadius: 6, cursor: "pointer", fontSize: 11,
                border: `1px solid ${C.border}`, background: C.surface2, color: C.red,
              }}
            >
              Clear Today
            </button>
          )}
        </div>
      </div>

      {/* Live "Why no mock trade?" Diagnostic */}
      {isViewingToday && openTrades.length === 0 && noTradeDiagnostic && (() => {
        const tone = noTradeDiagnostic.tone;
        const border = tone === "danger" ? C.red : tone === "warn" ? C.yellow : tone === "ok" ? C.green : C.border;
        const bg = tone === "danger" ? C.redBg : tone === "warn" ? "#2b220a" : tone === "ok" ? C.greenBg : C.surface;
        const color = tone === "danger" ? C.red : tone === "warn" ? C.yellow : tone === "ok" ? C.green : C.text;
        return (
          <div style={{
            background: bg, border: `1px solid ${border}`, borderRadius: 8, padding: "8px 12px",
            display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6,
            fontSize: 11,
          }}>
            <div style={{ color }}>
              <span style={{ fontWeight: 700 }}>Why no mock trade:</span>{" "}
              <b>{noTradeDiagnostic.label}</b>
              {noTradeDiagnostic.detail && (
                <span style={{ color: C.muted }}> — {noTradeDiagnostic.detail}</span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {(noTradeDiagnostic.code === "CONSECUTIVE_LOSSES" || noTradeDiagnostic.code === "DAILY_LOSS_CAP") && resumeAutoMock && (
                <button
                  onClick={resumeAutoMock}
                  style={{
                    padding: "4px 10px",
                    borderRadius: 5,
                    cursor: "pointer",
                    fontSize: 10,
                    fontWeight: 700,
                    border: `1px solid ${C.green}`,
                    background: C.greenBg,
                    color: C.green,
                  }}
                >
                  Resume Auto-Mock (Keep Losses)
                </button>
              )}
              <span style={{ fontSize: 10, color: C.muted, fontFamily: "monospace" }}>
                {noTradeDiagnostic.code}
              </span>
            </div>
          </div>
        );
      })()}

      {/* Cross-symbol open trade warning */}
      {isViewingToday && crossSymbolOpenTrades.length > 0 && (
        <div style={{
          background: "#2b220a", border: `1px solid ${C.yellow}`, borderRadius: 8, padding: "8px 12px",
          fontSize: 11, color: C.yellow, fontWeight: 600,
        }}>
          ⚠️ Open mock trade on{" "}
          <b>{crossSymbolOpenTrades.map((t) => `${t.symbol} ${t.strike} ${t.side} (${t.expiry})`).join(", ")}</b>{" "}
          is paused from live SL/target ticks while viewing <b>{currentSymbol ?? "another symbol"}</b>. Switch back to monitor it.
        </div>
      )}

      {/* Live Shoonya Order Banner / Open Position */}
      {liveOrder && (liveOrder.lastOrderMessage || liveOrder.livePosition) && (
        <div style={{
          background: C.surface, border: `1px solid ${liveOrder.livePosition?.status === "OPEN" ? C.green : C.border}`,
          borderRadius: 8, padding: "10px 14px", display: "flex", flexDirection: "column", gap: 6,
        }}>
          {liveOrder.lastOrderMessage && (
            <div style={{ fontSize: 11, color: C.text }}>{liveOrder.lastOrderMessage}</div>
          )}
          {liveOrder.livePosition && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <div style={{ fontSize: 11, color: C.text }}>
                <b>{liveOrder.livePosition.tsym}</b> ({liveOrder.livePosition.qty} qty) ·
                Entry <b>₹{liveOrder.livePosition.entryPrice}</b> ·
                {liveOrder.livePosition.status === "OPEN" && liveOrder.livePositionCmp > 0 ? (
                  <>
                    {" "}CMP <b>₹{liveOrder.livePositionCmp}</b> ·{" "}
                    <b style={{ color: liveOrder.livePositionCmp >= liveOrder.livePosition.entryPrice ? C.green : C.red }}>
                      {liveOrder.livePositionCmp >= liveOrder.livePosition.entryPrice ? "+" : ""}
                      {((liveOrder.livePositionCmp - liveOrder.livePosition.entryPrice) * liveOrder.livePosition.qty).toFixed(0)} ₹
                    </b>
                  </>
                ) : (
                  <> Status: <b>{liveOrder.livePosition.status}</b> {liveOrder.livePosition.exitReason ? `(${liveOrder.livePosition.exitReason})` : ""}</>
                )}
                {" "}· SL: <b style={{ color: liveOrder.livePosition.t1Hit ? C.green : C.red }}>
                  ₹{liveOrder.livePosition.trailingStop ?? liveOrder.livePosition.optStop}
                  {liveOrder.livePosition.t1Hit ? " (BE Trailed)" : ""}
                </b>
                {liveOrder.livePosition.slOrderNo ? ` (#${liveOrder.livePosition.slOrderNo})` : ""}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                {liveOrder.livePosition.status === "OPEN" ? (
                  <>
                    {!liveOrder.livePosition.t1Hit && liveOrder.livePosition.slOrderNo && (
                      <button
                        onClick={() => liveOrder.trailSlToBreakeven()}
                        style={{
                          padding: "4px 9px", borderRadius: 5, cursor: "pointer", fontSize: 10, fontWeight: 700,
                          border: `1px solid ${C.yellow}`, background: "#2b220a", color: C.yellow,
                        }}
                      >
                        Trail SL to BE
                      </button>
                    )}
                    <button
                      onClick={() => liveOrder.closeLivePosition("MANUAL_EXIT")}
                      style={{
                        padding: "4px 9px", borderRadius: 5, cursor: "pointer", fontSize: 10, fontWeight: 700,
                        border: `1px solid ${C.red}`, background: C.redBg, color: C.red,
                      }}
                    >
                      Exit Now (Shoonya)
                    </button>
                  </>
                ) : (
                  <button
                    onClick={liveOrder.clearLivePosition}
                    style={{
                      padding: "4px 9px", borderRadius: 5, cursor: "pointer", fontSize: 10,
                      border: `1px solid ${C.border}`, background: C.surface2, color: C.muted,
                    }}
                  >
                    Dismiss
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* KPI Summary */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8 }}>
        {kpis.map((k) => (
          <div key={k.label} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px" }}>
            <div style={{ fontSize: 9, color: C.muted, letterSpacing: 0.4 }}>{k.label}</div>
            <div style={{ fontSize: 14, fontWeight: 800, color: k.color, marginTop: 3 }}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Signal Strength Comparison: 50-64% vs 65%+ */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
        {[
          { title: "50–64% SIGNALS (MODERATE)", data: stats.byStrength?.moderate },
          { title: "65%+ SIGNALS (HIGH-CONVICTION)", data: stats.byStrength?.highConviction },
        ].map(({ title, data }) => {
          const b = data ?? { total: 0, wins: 0, losses: 0, winRatePct: 0, netPnlRs: 0 };
          return (
            <div key={title} style={{
              background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px",
              display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
            }}>
              <div>
                <div style={{ fontSize: 9, color: C.muted, fontWeight: 700 }}>{title}</div>
                <div style={{ fontSize: 11, color: C.text, marginTop: 2 }}>
                  {b.total} trades · {b.wins}W / {b.losses}L ({b.winRatePct}%)
                </div>
              </div>
              <div style={{ fontSize: 13, fontWeight: 800, color: b.netPnlRs >= 0 ? C.green : C.red }}>
                {fmtRs(b.netPnlRs)}
              </div>
            </div>
          );
        })}
      </div>

      {/* Open Mock Positions */}
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 8 }}>
          Open Mock Positions ({openTrades.length})
        </div>
        {openTrades.length === 0 ? (
          <div style={{ fontSize: 11, color: C.muted }}>
            No open mock positions. Whenever a Call/Put signal generates, it will auto-enter here with full details.
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
              <thead>
                <tr style={{ color: C.muted, borderBottom: `1px solid ${C.border}`, textAlign: "left" }}>
                  <th style={{ padding: "6px 8px" }}>#</th>
                  <th style={{ padding: "6px 8px" }}>Contract &amp; Time</th>
                  <th style={{ padding: "6px 8px" }}>Qty</th>
                  <th style={{ padding: "6px 8px" }}>Entry Spot</th>
                  <th style={{ padding: "6px 8px" }}>Entry Price</th>
                  <th style={{ padding: "6px 8px" }}>Live CMP</th>
                  <th style={{ padding: "6px 8px" }}>SL / T1 / T2</th>
                  <th style={{ padding: "6px 8px" }}>MFE / MAE</th>
                  <th style={{ padding: "6px 8px" }}>Signal</th>
                  <th style={{ padding: "6px 8px" }}>Live P&amp;L</th>
                  <th style={{ padding: "6px 8px" }}>Elapsed</th>
                  <th style={{ padding: "6px 8px" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {openTrades.map((t, idx) => {
                  const live = livePricesById[t.id] ?? 0;
                  const { pnlPts, pnlRs } = getTradeLivePnl(t, live);
                  const mins = Math.max(0, Math.floor((now - t.entryTime) / 60000));
                  const pColor = pnlRs >= 0 ? C.green : C.red;
                  const trailLabel = getTrailStepLabel(t);
                  const activeSl = t.trailingStop != null ? t.trailingStop.toFixed(1) : t.optStop;
                  return (
                    <tr key={t.id} style={{ borderBottom: `1px solid ${C.border}55` }}>
                      <td style={{ padding: "7px 8px", color: C.muted }}>{idx + 1}</td>
                      <td style={{ padding: "7px 8px", fontWeight: 700, color: C.text }}>
                        {t.symbol} {t.strike} {t.side}
                        <div style={{ fontSize: 9, color: C.muted }}>{t.expiry} · {formatIstTime(t.entryTime)}</div>
                      </td>
                      <td style={{ padding: "7px 8px", color: C.text }}>
                        {t.qty}
                        <div style={{ fontSize: 9, color: C.muted }}>{t.lots}×{t.lotSize}</div>
                      </td>
                      <td style={{ padding: "7px 8px", color: C.text }}>{Math.round(t.entrySpot ?? 0)}</td>
                      <td style={{ padding: "7px 8px", color: C.text }}>₹{t.entryPrice.toFixed(1)}</td>
                      <td style={{ padding: "7px 8px", color: C.text }}>{live > 0 ? `₹${live.toFixed(1)}` : "—"}</td>
                      <td style={{ padding: "7px 8px", fontSize: 10 }}>
                        <span style={{ color: C.red }}>₹{activeSl}</span>
                        {" / "}
                        <span style={{ color: C.green }}>₹{t.optTgt1}</span>
                        {" / "}
                        <span style={{ color: C.green }}>₹{t.optTgt2}</span>
                        {t.trailingStop != null && (
                          <div style={{ fontSize: 9, color: C.yellow, fontWeight: 700 }}>
                            Trail: ₹{t.trailingStop.toFixed(1)}{trailLabel ? ` · ${trailLabel}` : ""}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10 }}>
                        <span style={{ color: C.green }}>₹{(t.maxPrice ?? t.entryPrice).toFixed(1)}</span>
                        {" / "}
                        <span style={{ color: C.red }}>₹{(t.minPrice ?? t.entryPrice).toFixed(1)}</span>
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10 }}>
                        <div style={{ color: C.text, fontWeight: 600 }}>
                          {t.strength != null ? `${t.strength}%` : "—"} · {getSignalBucket(t.strength)}
                        </div>
                        <div style={{ fontSize: 9, color: C.muted, maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.triggerTitle}>
                          {t.triggerTitle || "—"}
                        </div>
                      </td>
                      <td style={{ padding: "7px 8px", fontWeight: 700, color: pColor }}>
                        {live > 0 ? `${pnlPts >= 0 ? "+" : ""}${pnlPts.toFixed(1)} pts (${fmtRs(pnlRs)})` : "—"}
                      </td>
                      <td style={{ padding: "7px 8px", color: mins >= 35 ? C.red : C.muted }}>{mins}m / 40m</td>
                      <td style={{ padding: "7px 8px" }}>
                        {isViewingToday && (
                          <button
                            onClick={() => closeTrade(t.id)}
                            style={{
                              padding: "3px 8px", borderRadius: 4, cursor: "pointer", fontSize: 10, fontWeight: 700,
                              border: `1px solid ${C.red}`, background: C.redBg, color: C.red,
                            }}
                          >
                            Close
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Closed Trades Full Detail Table */}
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 8 }}>
          Closed Trades — {dateKey} ({closedTrades.length})
        </div>
        {closedTrades.length === 0 ? (
          <div style={{ fontSize: 11, color: C.muted }}>No closed mock trades for {dateKey}.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
              <thead>
                <tr style={{ color: C.muted, borderBottom: `1px solid ${C.border}`, textAlign: "left" }}>
                  <th style={{ padding: "6px 8px" }}>#</th>
                  <th style={{ padding: "6px 8px" }}>Contract &amp; Time</th>
                  <th style={{ padding: "6px 8px" }}>Qty</th>
                  <th style={{ padding: "6px 8px" }}>Spot (In → Out)</th>
                  <th style={{ padding: "6px 8px" }}>Entry</th>
                  <th style={{ padding: "6px 8px" }}>SL / T1 / T2</th>
                  <th style={{ padding: "6px 8px" }}>Exit</th>
                  <th style={{ padding: "6px 8px" }}>MFE / MAE</th>
                  <th style={{ padding: "6px 8px" }}>Signal &amp; Trigger</th>
                  <th style={{ padding: "6px 8px" }}>Exit Reason</th>
                  <th style={{ padding: "6px 8px" }}>Final P&amp;L</th>
                  {isViewingToday && <th style={{ padding: "6px 8px" }}>Action</th>}
                </tr>
              </thead>
              <tbody>
                {closedTrades.map((t, idx) => {
                  const pColor = t.pnlRs > 0 ? C.green : t.pnlRs < 0 ? C.red : C.muted;
                  const trailLabel = getTrailStepLabel(t);
                  return (
                    <tr key={t.id} style={{ borderBottom: `1px solid ${C.border}55` }}>
                      <td style={{ padding: "7px 8px", color: C.muted }}>{idx + 1}</td>
                      <td style={{ padding: "7px 8px", fontWeight: 700, color: C.text }}>
                        {t.symbol} {t.strike} {t.side}
                        <div style={{ fontSize: 9, color: C.muted }}>
                          {t.expiry} · {formatIstTime(t.entryTime)} → {formatIstTime(t.exitTime)}
                        </div>
                      </td>
                      <td style={{ padding: "7px 8px", color: C.text }}>
                        {t.qty}
                        <div style={{ fontSize: 9, color: C.muted }}>{t.lots}×{t.lotSize}</div>
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10, color: C.text }}>
                        {Math.round(t.entrySpot ?? 0)} → {Math.round(t.exitSpot ?? t.entrySpot ?? 0)}
                      </td>
                      <td style={{ padding: "7px 8px", color: C.text }}>₹{t.entryPrice.toFixed(1)}</td>
                      <td style={{ padding: "7px 8px", fontSize: 10 }}>
                        <span style={{ color: C.red }}>₹{t.optStop}</span>
                        {" / "}
                        <span style={{ color: C.green }}>₹{t.optTgt1}</span>
                        {" / "}
                        <span style={{ color: C.green }}>₹{t.optTgt2}</span>
                        {t.trailingStop != null && (
                          <div style={{ fontSize: 9, color: C.yellow }}>
                            Trail: ₹{t.trailingStop.toFixed(1)}{trailLabel ? ` · ${trailLabel}` : ""}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: "7px 8px", color: C.text }}>₹{(t.exitPrice ?? 0).toFixed(1)}</td>
                      <td style={{ padding: "7px 8px", fontSize: 10 }}>
                        <span style={{ color: C.green }}>₹{(t.maxPrice ?? t.entryPrice).toFixed(1)}</span>
                        {" / "}
                        <span style={{ color: C.red }}>₹{(t.minPrice ?? t.entryPrice).toFixed(1)}</span>
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10 }}>
                        <div style={{ color: C.text, fontWeight: 600 }}>
                          {t.strength != null ? `${t.strength}%` : "—"} · {getSignalBucket(t.strength)}
                        </div>
                        <div style={{ fontSize: 9, color: C.muted, maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.triggerTitle}>
                          {t.triggerTitle || "—"}
                        </div>
                      </td>
                      <td style={{ padding: "7px 8px", fontSize: 10, color: C.yellow }}>
                        {t.exitReason}
                        {t.t1Hit ? " · T1✓" : ""}
                        {t.t2Hit ? " · T2✓" : ""}
                        {!t.t1Hit && trailLabel ? ` · ${trailLabel}` : ""}
                      </td>
                      <td style={{ padding: "7px 8px", fontWeight: 700, color: pColor }}>
                        {t.pnlPts >= 0 ? "+" : ""}{t.pnlPts.toFixed(1)} pts ({fmtRs(t.pnlRs)})
                      </td>
                      {isViewingToday && (
                        <td style={{ padding: "7px 8px" }}>
                          <button
                            onClick={() => deleteTrade(t.id)}
                            title="Delete this trade"
                            style={{
                              padding: "3px 7px", borderRadius: 4, cursor: "pointer", fontSize: 10,
                              border: `1px solid ${C.border}`, background: C.surface2, color: C.red,
                            }}
                          >
                            Delete
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: `2px solid ${C.border}`, background: C.surface2 }}>
                  <td colSpan={10} style={{ padding: "8px", fontWeight: 700, color: C.text, textAlign: "right" }}>
                    Final Closed P&amp;L ({dateKey}):
                  </td>
                  <td style={{ padding: "8px", fontWeight: 800, color: stats.realizedPnlRs >= 0 ? C.green : C.red }}>
                    {totalClosedPts >= 0 ? "+" : ""}{totalClosedPts.toFixed(1)} pts ({fmtRs(stats.realizedPnlRs)})
                  </td>
                  {isViewingToday && <td />}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Daily Final Profit & Loss Summary Across All Saved Days */}
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.text, marginBottom: 8 }}>
          📅 Daily Final Profit &amp; Loss Summary ({dailySummaries.length} {dailySummaries.length === 1 ? "Day" : "Days"})
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
            <thead>
              <tr style={{ color: C.muted, borderBottom: `1px solid ${C.border}`, textAlign: "left" }}>
                <th style={{ padding: "6px 8px" }}>Date</th>
                <th style={{ padding: "6px 8px" }}>Trades</th>
                <th style={{ padding: "6px 8px" }}>W / L (Win Rate)</th>
                <th style={{ padding: "6px 8px" }}>50–64% P&amp;L</th>
                <th style={{ padding: "6px 8px" }}>65%+ P&amp;L</th>
                <th style={{ padding: "6px 8px" }}>Final Day P&amp;L</th>
                <th style={{ padding: "6px 8px" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {dailySummaries.map((d) => {
                const ds = d.stats;
                const modPnl = ds.byStrength?.moderate?.netPnlRs ?? 0;
                const highPnl = ds.byStrength?.highConviction?.netPnlRs ?? 0;
                const isSelected = d.dateKey === selectedDateKey;
                return (
                  <tr
                    key={d.dateKey}
                    style={{
                      borderBottom: `1px solid ${C.border}55`,
                      background: isSelected ? `${C.surface2}` : "transparent",
                    }}
                  >
                    <td style={{ padding: "7px 8px", fontWeight: 700, color: C.text }}>
                      {d.dateKey} {d.isToday && <span style={{ fontSize: 9, color: C.green, marginLeft: 4 }}>TODAY</span>}
                    </td>
                    <td style={{ padding: "7px 8px", color: C.text }}>
                      {ds.totalTrades} ({ds.closedCount} closed, {ds.openCount} open)
                    </td>
                    <td style={{ padding: "7px 8px", color: C.text }}>
                      {ds.wins}W / {ds.losses}L ({ds.winRatePct}%)
                    </td>
                    <td style={{ padding: "7px 8px", fontWeight: 700, color: modPnl >= 0 ? C.green : C.red }}>
                      {fmtRs(modPnl)}
                    </td>
                    <td style={{ padding: "7px 8px", fontWeight: 700, color: highPnl >= 0 ? C.green : C.red }}>
                      {fmtRs(highPnl)}
                    </td>
                    <td style={{ padding: "7px 8px", fontWeight: 800, color: ds.netPnlRs >= 0 ? C.green : C.red }}>
                      {fmtRs(ds.netPnlRs)}
                    </td>
                    <td style={{ padding: "7px 8px", display: "flex", gap: 6 }}>
                      <button
                        onClick={() => setSelectedDateKey(d.dateKey)}
                        style={{
                          padding: "3px 8px", borderRadius: 4, cursor: "pointer", fontSize: 10, fontWeight: 700,
                          border: `1px solid ${isSelected ? C.blue : C.border}`,
                          background: isSelected ? "#0d1f33" : C.surface2,
                          color: isSelected ? C.blue : C.text,
                        }}
                      >
                        {isSelected ? "Viewing" : "View Trades"}
                      </button>
                      <button
                        onClick={() => downloadExcelForDay(d.dateKey, d.trades, ds)}
                        disabled={d.trades.length === 0}
                        style={{
                          padding: "3px 8px", borderRadius: 4, fontSize: 10, fontWeight: 700,
                          cursor: d.trades.length ? "pointer" : "not-allowed",
                          border: `1px solid ${C.green}`, background: C.greenBg, color: C.green,
                          opacity: d.trades.length ? 1 : 0.5,
                        }}
                      >
                        📊 Excel
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
