// ═══════════════════════════════════════════════════════════════
// HEADER / STATUS UI COMPONENTS
// SignalBanner · ZoneBadges · RefreshCountdown · DataStaleWarning
// LoadingSkeleton · ErrorPanel
// ═══════════════════════════════════════════════════════════════
import React, { useState, useEffect } from "react";
import { C, REFRESH_MS } from "../constants.js";
import { pcrLabel } from "../utils/formatters.js";
import { MIN_RISK_REWARD, sigMeta } from "../utils/signalEngine.js";
import { marketTimestamp } from "../utils/tradeRules.js";
import { ShimmerBar } from "./Primitives.jsx";

// ─── Signal Banner ────────────────────────────────────────────

export const SignalBanner = React.memo(function SignalBanner({ sig, atm, maxPain, spot }) {
  const [showDetails, setShowDetails] = useState(false);
  const meta     = sigMeta(sig.rawSignal);
  const pcrVal   = parseFloat(sig.pcr);
  const pcrColor = pcrVal > 1.2 ? C.green : pcrVal < 0.8 ? C.red : C.yellow;

  // FIX #6: distToRes / distToSup are number|null — guard before display so
  // "+Infinity" or "NaN" never reaches the DOM.
  const fmtDist = (val, prefix) =>
    val != null && Number.isFinite(val) ? `${prefix}${Math.round(val)}` : "—";

  return (
    <div style={{
      background: meta.bg, border: `1px solid ${meta.color}40`, borderRadius: 10,
      padding: "12px 14px", marginBottom: 12,
      display: "flex", alignItems: "center", justifyContent: "space-between",
      flexWrap: "wrap", gap: 10,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{ fontSize: 20, fontWeight: 800, color: meta.color, letterSpacing: 1 }}>
          {meta.icon} {sig.signal}
        </span>
        <div>
          <div style={{ fontSize: 10, color: C.muted }}>Rule score · not win probability</div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div style={{ width: 80, height: 5, background: C.border, borderRadius: 3, overflow: "hidden" }}>
              <div style={{
                width: `${sig.strength}%`, height: "100%", borderRadius: 3,
                background: sig.strength > 70 ? C.green : sig.strength > 50 ? C.yellow : C.muted,
              }} />
            </div>
            <span style={{ color: meta.color, fontWeight: 700, fontSize: 13 }}>{sig.strength}/100</span>
            <span style={{ color: C.muted, fontSize: 10 }}>{sig.strengthLabel}</span>
          </div>
        </div>
      </div>

      <div style={{ width: "100%", fontSize: 11, color: C.muted, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {sig.bothSignals?.confluence && (
          <span style={{
            fontSize: 10, fontWeight: 700, padding: "1px 7px", borderRadius: 4,
            background: "#0d2a16", color: C.green, border: `1px solid ${C.green}55`,
          }}>
            ⚡ CONFLUENCE: BOTH {sig.bothSignals.confluence}
          </span>
        )}
        {sig.strategyLabel && (
          <span style={{
            fontSize: 10, fontWeight: 600, padding: "1px 6px", borderRadius: 4,
            background: sig.strategyLabel === "Chart 5m" ? "rgba(45,212,191,0.14)" : "rgba(210,153,34,0.14)",
            color: sig.strategyLabel === "Chart 5m" ? "#2dd4bf" : C.yellow,
            border: `1px solid ${sig.strategyLabel === "Chart 5m" ? "rgba(45,212,191,0.4)" : "rgba(210,153,34,0.4)"}`,
          }}>
            {sig.strategyLabel}
          </span>
        )}
        <button
          type="button"
          onClick={() => setShowDetails((v) => !v)}
          style={{
            background: "transparent",
            border: `1px solid ${C.border}`,
            borderRadius: 4,
            padding: "1px 7px",
            fontSize: 10,
            color: showDetails ? C.blue : C.muted,
            cursor: "pointer",
            fontFamily: "'IBM Plex Mono',monospace",
            marginLeft: "auto",
          }}
        >
          {showDetails ? "▾ Hide why" : "▸ Why?"}
        </button>
      </div>
      {showDetails && (
        <div style={{ width: "100%", fontSize: 11, color: C.muted }}>
          {sig.reason}
        </div>
      )}
      {showDetails && (sig.bothSignals?.chart?.chartStrategy || sig.chartStrategy) && (() => {
        const cs = sig.bothSignals?.chart?.chartStrategy ?? sig.chartStrategy;
        return (
        <div style={{
          width: "100%", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center",
          fontSize: 10, padding: "6px 8px", borderRadius: 6,
          background: "rgba(45,212,191,0.08)", border: "1px solid rgba(45,212,191,0.35)",
        }}>
          <span style={{
            fontWeight: 700,
            color: cs.trend15m.trend === "BULLISH" ? C.green
              : cs.trend15m.trend === "BEARISH" ? C.red
              : "#2dd4bf",
          }}>
            Chart 15m/5m: {cs.trend15m.trend}
          </span>
          <span style={{ color: C.muted }}>
            15m EMA9/15: <b style={{ color: C.text }}>{cs.trend15m.ema9 ?? "—"}/{cs.trend15m.ema15 ?? "—"}</b>
          </span>
          <span style={{ color: C.muted }}>
            ADX: <b style={{ color: (cs.trend15m.adx ?? 0) >= cs.minAdx ? C.green : C.yellow }}>
              {cs.trend15m.adx ?? "—"}
            </b>
          </span>
          <span style={{ color: C.muted }}>
            VWAP: <b style={{ color: C.text }}>{cs.vwap?.value ?? "—"}</b>
          </span>
          <span style={{ color: C.muted }}>
            ATR(5m): <b style={{ color: C.text }}>{cs.atr5 ?? "—"}</b>
            {cs.riskPoints != null && (
              <> ({cs.riskPoints}pt SL)</>
            )}
          </span>
          <span style={{ color: C.muted }}>
            5m Stage: <b style={{ color: cs.triggered ? C.green : C.blue }}>{cs.stage}</b>
          </span>
          {cs.blocker && !cs.triggered && (
            <span style={{ color: C.yellow, fontWeight: 600 }}>
              Waiting: {cs.blocker}
            </span>
          )}
          {cs.stopSpot != null && cs.target1Spot != null && (
            <span style={{ color: C.green }}>
              SL: <b>{cs.stopSpot}</b> · T1: <b>{cs.target1Spot}</b> · T2: <b>{cs.target2Spot ?? "—"}</b> · R:R <b>1:{cs.target1R}</b>
            </span>
          )}
          <span
            title={cs.checklist.map((c) => `${c.passed ? "✓" : "✕"} ${c.label}`).join("\n")}
            style={{ color: C.muted, marginLeft: "auto", cursor: "help" }}
          >
            Checklist: <b style={{ color: cs.checklist.every((c) => c.passed) ? C.green : C.text }}>
              {cs.checklist.filter((c) => c.passed).length}/{cs.checklist.length}
            </b>
          </span>
        </div>
        );
      })()}
      {showDetails && (sig.bothSignals?.scalp?.emaStrategy || sig.emaStrategy) && (() => {
        const es = sig.bothSignals?.scalp?.emaStrategy ?? sig.emaStrategy;
        const plan = sig.bothSignals?.scalp?.tradePlan ?? sig.tradePlan;
        return (
        <div style={{
          width: "100%", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center",
          fontSize: 10, padding: "6px 8px", borderRadius: 6,
          background: "rgba(0,0,0,0.22)", border: `1px solid ${C.border}`,
        }}>
          <span style={{
            fontWeight: 700,
            color: es.trend15m.trend === "BULLISH" ? C.green
              : es.trend15m.trend === "BEARISH" ? C.red
              : C.yellow,
          }}>
            {es.trendIntervalMinutes ?? 15}m{es.mode === "scalp" ? " Scalp" : ""}: {es.trend15m.trend}
          </span>
          <span style={{ color: C.muted }}>
            EMA9: <b style={{ color: C.text }}>{es.trend15m.ema9 ?? "—"}</b>
            {" · "}
            EMA15: <b style={{ color: C.text }}>{es.trend15m.ema15 ?? "—"}</b>
          </span>
          <span style={{ color: C.muted }}>
            ADX: <b style={{ color: es.adxOk ? C.green : C.yellow }}>{es.adx ?? "—"}</b>
          </span>
          <span style={{ color: C.muted }}>
            VWAP: <b style={{ color: es.vwapOk ? C.green : C.yellow }}>{es.vwap ?? "—"}</b>
          </span>
          <span style={{ color: C.muted }}>
            1m Stage: <b style={{ color: es.entry1m.triggered ? C.green : C.blue }}>{es.entry1m.stage}</b>
          </span>
          <span style={{ color: C.muted }}>
            1m EMA9/15: <b style={{ color: C.text }}>{es.entry1m.ema9 ?? "—"}/{es.entry1m.ema15 ?? "—"}</b>
          </span>
          {plan && !sig.bothSignals ? (
            <span style={{ color: C.green }}>
              SL: <b>{plan.invalidationSpot}</b> · T1: <b>{plan.targetSpot}</b> · R:R <b>1:{plan.riskRewardRatio}</b>
              {" · "}Δ <b>{plan.delta}</b>
              {" · "}Fees <b>₹{plan.roundTripCost}</b>
              {plan.maxHoldTheta != null && (
                <> · 40m θ <b style={{ color: C.yellow }}>-₹{plan.maxHoldTheta}</b></>
              )}
            </span>
          ) : es.entry1m.pullbackSwing != null && (
            <span style={{ color: C.yellow }}>
              SL Swing: <b>{es.entry1m.pullbackSwing}</b> (min 1:{es.minRiskReward ?? MIN_RISK_REWARD} net R:R)
            </span>
          )}
          <span
            title={es.checklist.map((c) => `${c.passed ? "✓" : "✕"} ${c.label}`).join("\n")}
            style={{ color: C.muted, marginLeft: "auto", cursor: "help" }}
          >
            Checklist: <b style={{ color: es.checklist.every((c) => c.passed) ? C.green : C.text }}>
              {es.checklist.filter((c) => c.passed).length}/{es.checklist.length}
            </b>
          </span>
        </div>
        );
      })()}
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
        {[
          { l: "Current Price",     v: spot?.toFixed(1),            c: C.text   },
          { l: "ATM Strike",        v: atm,                          c: C.blue   },
          { l: "Max Pain",          v: maxPain,                      c: C.yellow },
          { l: "PCR",               v: sig.pcr, c: pcrColor, sub: sig.pcrBias   },
          { l: "Gap to Resistance", v: fmtDist(sig.distToRes, "+"),  c: C.red    },
          { l: "Gap to Support",    v: fmtDist(sig.distToSup, "-"),  c: C.green  },
        ].map(({ l, v, c, sub }) => (
          <div key={l} style={{ textAlign: "center" }}>
            <div style={{ fontSize: 9, color: C.muted }}>{l}</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: c }}>{v}</div>
            {sub && <div style={{ fontSize: 9, color: c }}>{sub}</div>}
          </div>
        ))}
      </div>
    </div>
  );
});

// ─── Zone Pill (module-scope so it is not recreated on every ZoneBadges render) ─

const ZonePill = React.memo(function ZonePill({ strike, primary, type }) {
  const isSupport = type === "support";
  return (
    <span style={{
      background: primary ? (isSupport ? C.greenBg : C.redBg) : "#111",
      border:     `1px solid ${primary ? (isSupport ? C.green : C.red) : C.border}40`,
      color:      primary ? (isSupport ? C.green   : C.red)   : C.muted,
      padding: "2px 8px", borderRadius: 4, fontSize: 11, fontWeight: 700,
    }}>{strike}</span>
  );
});

// ─── Zone Badges ─────────────────────────────────────────────

export const ZoneBadges = React.memo(function ZoneBadges({ sig }) {
  const pcrColor = parseFloat(sig.pcr) > 1.2 ? C.green : parseFloat(sig.pcr) < 0.8 ? C.red : C.yellow;
  const oiColor  = sig.oiChangeBias === "Inferred bullish positioning" || sig.oiChangeBias === "Put writing / Bullish support" ? C.green
                 : sig.oiChangeBias === "Inferred bearish positioning" || sig.oiChangeBias === "Call writing / Bearish resistance" ? C.red
                 : C.yellow;

  return (
    <div style={{ display: "flex", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
      <div style={{ flex: 1, minWidth: 160 }}>
        <div style={{ fontSize: 9, color: C.green, marginBottom: 5, letterSpacing: 1 }}>
          ▲ SUPPORT — Price floor (strong Put positions below)
        </div>
        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
          {sig.topSupport.length
            ? sig.topSupport.map((s, i) => <ZonePill key={s} strike={s} primary={i === 0} type="support" />)
            : <span style={{ color: C.muted, fontSize: 10 }}>No data below price</span>}
        </div>
      </div>

      <div style={{ flex: 1, minWidth: 160 }}>
        <div style={{ fontSize: 9, color: C.red, marginBottom: 5, letterSpacing: 1 }}>
          ▼ RESISTANCE — Price ceiling (strong Call positions above)
        </div>
        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
          {sig.topResistance.length
            ? sig.topResistance.map((s, i) => <ZonePill key={s} strike={s} primary={i === 0} type="resistance" />)
            : <span style={{ color: C.muted, fontSize: 10 }}>No data above price</span>}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ fontSize: 9, color: C.muted }}>RECENT ACTIVITY</div>
        <span style={{ color: oiColor, fontWeight: 700, fontSize: 12 }}>{sig.oiChangeBias}</span>
        <div style={{ fontSize: 9, color: C.muted }}>OVERALL MOOD (PCR)</div>
        <span style={{ color: pcrColor, fontWeight: 700, fontSize: 12 }}>{sig.pcrBias}</span>
      </div>
    </div>
  );
});

// ─── Refresh Countdown & Latency Pill ─────────────────────────

export const RefreshCountdown = React.memo(function RefreshCountdown({ fetchedAt, timestamp = null, now = Date.now(), marketOpen = true }) {
  const [secs, setSecs] = useState(0);

  useEffect(() => {
    if (!fetchedAt) return;
    const tick = () => setSecs(Math.max(0, Math.round((REFRESH_MS - (Date.now() - fetchedAt)) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [fetchedAt]);

  const pct = fetchedAt ? Math.min(100, Math.round(((Date.now() - fetchedAt) / REFRESH_MS) * 100)) : 0;

  // Calculate actual exchange data latency
  const marketTs = timestamp ? marketTimestamp(timestamp) : null;
  const latencySecs = Number.isFinite(marketTs) && marketTs > 0 ? Math.max(0, Math.round((now - marketTs) / 1000)) : null;

  const latencyColor = !marketOpen
    ? C.muted
    : latencySecs == null ? C.muted
    : latencySecs <= 60 ? C.green
    : latencySecs <= 120 ? C.yellow
    : C.red;

  const latencyLabel = !marketOpen
    ? "Last close · Market closed"
    : latencySecs == null ? null
    : latencySecs < 60 ? `${latencySecs}s ago`
    : latencySecs < 120 ? `${latencySecs}s ago (Lagging)`
    : `${Math.floor(latencySecs / 60)}m ${latencySecs % 60}s ago (Delayed)`;

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      {latencyLabel && (
        <span
          title={timestamp ? `Exchange timestamp: ${timestamp}.` : undefined}
          style={{
            fontSize: 10,
            padding: "2px 7px",
            borderRadius: 4,
            background: `${latencyColor}18`,
            border: `1px solid ${latencyColor}40`,
            color: latencyColor,
            fontWeight: 600,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          <span style={{ fontSize: 7 }}>●</span> {marketOpen ? `Feed: ${latencyLabel}` : latencyLabel}
        </span>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <svg width={16} height={16} style={{ flexShrink: 0 }}>
          <circle cx={8} cy={8} r={6} fill="none" stroke={C.border} strokeWidth={2} />
          <circle cx={8} cy={8} r={6} fill="none" stroke={C.blue} strokeWidth={2}
            strokeDasharray={`${(pct / 100) * 37.7} 37.7`}
            strokeLinecap="round" transform="rotate(-90 8 8)"
            style={{ transition: "stroke-dasharray 1s linear" }}
          />
        </svg>
        <span style={{ fontSize: 10, color: C.muted }}>
          {secs > 0 ? `refresh in ${secs}s` : "refreshing…"}
        </span>
      </div>
    </div>
  );
});

// ─── Data Stale Warning Banner ────────────────────────────────

export const DataStaleWarning = React.memo(function DataStaleWarning({ timestamp, now = Date.now(), marketOpen = true }) {
  if (!marketOpen || !timestamp) return null;
  const marketTs = marketTimestamp(timestamp);
  if (!Number.isFinite(marketTs) || marketTs <= 0) return null;
  const ageSecs = Math.max(0, Math.round((now - marketTs) / 1000));

  if (ageSecs <= 120) return null;

  return (
    <div style={{
      background: "#2a1805", border: `1px solid ${C.yellow}55`, borderRadius: 8,
      padding: "8px 14px", marginBottom: 12, display: "flex", alignItems: "center", gap: 10,
      fontSize: 11, color: C.yellow,
    }}>
      <span style={{ fontSize: 16 }}>⚠️</span>
      <div>
        <b>NSE Data Delay Notice:</b> Exchange option chain snapshot is <b>{Math.floor(ageSecs / 60)}m {ageSecs % 60}s</b> old.
        Institutional OI barriers and unwinding signals may lag current spot price. Confirm price on live chart before executing.
      </div>
    </div>
  );
});

// ─── Loading Skeleton ─────────────────────────────────────────

export function LoadingSkeleton() {
  return (
    <div style={{ padding: "0 0 24px" }}>
      <style>{`@keyframes shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}`}</style>
      <div style={{
        background: C.surface, borderRadius: 10, padding: 16, marginBottom: 12,
        display: "flex", gap: 16, alignItems: "center",
      }}>
        <ShimmerBar w={120} h={28} r={6} />
        <ShimmerBar w={200} h={14} />
        <ShimmerBar w={80}  h={28} r={6} />
        <ShimmerBar w={80}  h={28} r={6} />
        <ShimmerBar w={80}  h={28} r={6} />
      </div>
      <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
        {[0, 1].map((k) => (
          <div key={k} style={{ flex: 1, background: C.surface, borderRadius: 8, padding: 12, display: "flex", gap: 8 }}>
            {[60, 60, 60].map((w, i) => <ShimmerBar key={i} w={w} h={22} />)}
          </div>
        ))}
      </div>
      <div style={{
        background: C.surface, borderRadius: 10, padding: 16, height: 250,
        display: "flex", alignItems: "flex-end", gap: 4,
      }}>
        {Array.from({ length: 20 }, (_, i) => (
          <div key={i} style={{
            flex: 1, background: C.surface2, borderRadius: "3px 3px 0 0", opacity: 0.5,
            height: `${20 + Math.sin(i) * 30 + 40}%`,
          }} />
        ))}
      </div>
    </div>
  );
}

// ─── Error Panel ─────────────────────────────────────────────

export const ErrorPanel = React.memo(function ErrorPanel({ error, onRetry, instrument }) {
  return (
    <div style={{
      background: "#1a0808", border: `1px solid ${C.red}40`, borderRadius: 10,
      padding: "20px 24px", marginBottom: 12, textAlign: "center",
    }}>
      <div style={{ fontSize: 28, marginBottom: 8 }}>⚠️</div>
      <div style={{ color: C.red, fontWeight: 700, fontSize: 14, marginBottom: 6 }}>
        Could not load data for {instrument.symbol}
      </div>
      <div style={{ color: C.muted, fontSize: 11, marginBottom: 16, fontFamily: "monospace" }}>
        {error}
      </div>
      <button
        onClick={onRetry}
        style={{
          padding: "8px 20px", borderRadius: 6, cursor: "pointer",
          border: `1px solid ${C.red}`, background: C.redBg, color: C.red,
          fontFamily: "'IBM Plex Mono',monospace", fontWeight: 600, fontSize: 12,
        }}
      >
        ↺ Try Again
      </button>
    </div>
  );
});
