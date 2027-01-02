// ═══════════════════════════════════════════════════════════════
// UNUSUAL VOLUME & OI WATCHLIST PANEL
// Read-only watchlist highlighting strikes with abnormal Vol/OI
// ratios or sharp OI surges/unwinds (filtered by liquidity floor).
// ═══════════════════════════════════════════════════════════════
import React, { useMemo, useState } from "react";
import { C } from "../constants.js";
import { detectUnusualActivity } from "../utils/unusualActivity.js";
import { isFresh, marketTimestamp } from "../utils/tradeRules.js";

function fmtCompact(n) {
  const num = Number(n) || 0;
  const abs = Math.abs(num);
  if (abs >= 1e7) return `${(num / 1e7).toFixed(2)}Cr`;
  if (abs >= 1e5) return `${(num / 1e5).toFixed(2)}L`;
  if (abs >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
  return String(num);
}

const BIAS_STYLE = {
  BULLISH: { color: C.green, bg: "#052e16", border: "#14532d" },
  BEARISH: { color: C.red, bg: "#2d1212", border: "#7f1d1d" },
  NEUTRAL: { color: C.yellow, bg: "#2d2200", border: "#713f12" },
};

export const UnusualActivityPanel = React.memo(function UnusualActivityPanel({
  rows = [],
  atm = 0,
  snapshots = [],
  timestamp = null,
  now = Date.now(),
  onOpenChart = null,
}) {
  const [filterMode, setFilterMode] = useState("all"); // "all" | "vol" | "oi" | "bull" | "bear"
  const [strictFloor, setStrictFloor] = useState(false);

  const delta15mMap = useMemo(() => {
    if (!snapshots?.length) return null;
    const currentTs = (timestamp ? marketTimestamp(timestamp) : null) || snapshots.at(-1)?.ts;
    if (!currentTs || !Number.isFinite(currentTs) || !isFresh(currentTs, now)) return null;

    const TARGET_MS = 15 * 60_000;
    const eligible = snapshots.filter(
      (s) => s.ts && currentTs - s.ts >= 600_000 && currentTs - s.ts <= 1_200_000
    );
    if (!eligible.length) return null;

    const snap15 = eligible.reduce((closest, s) =>
      Math.abs(currentTs - s.ts - TARGET_MS) < Math.abs(currentTs - closest.ts - TARGET_MS) ? s : closest
    , eligible[0]);
    if (!snap15?.rows?.length) return null;

    const map = new Map();
    for (const cur of rows) {
      const past = snap15.rows.find((r) => r.strikePrice === cur.strikePrice);
      if (past) {
        map.set(cur.strikePrice, {
          ce: cur.CE?.openInterest != null && past.CE?.openInterest != null ? cur.CE.openInterest - past.CE.openInterest : null,
          pe: cur.PE?.openInterest != null && past.PE?.openInterest != null ? cur.PE.openInterest - past.PE.openInterest : null,
        });
      }
    }
    return map;
  }, [snapshots, rows, timestamp, now]);

  const { items } = useMemo(
    () =>
      detectUnusualActivity(rows, {
        minOi: strictFloor ? 5000 : 500,
        minVolume: strictFloor ? 5000 : 500,
        volOiThreshold: strictFloor ? 2.5 : 1.5,
        oiChangePctThreshold: strictFloor ? 25 : 15,
        maxItems: 20,
        delta15mMap,
        atm,
      }),
    [rows, strictFloor, delta15mMap, atm]
  );

  const visible = useMemo(() => {
    switch (filterMode) {
      case "vol":  return items.filter((x) => x.flags.includes("VOL/OI"));
      case "oi":   return items.filter((x) => x.flags.some((f) => f === "OI SURGE" || f === "OI UNWIND" || f === "15m SPIKE"));
      case "bull": return items.filter((x) => x.bias === "BULLISH");
      case "bear": return items.filter((x) => x.bias === "BEARISH");
      default:     return items;
    }
  }, [items, filterMode]);

  const bullCount = items.filter((x) => x.bias === "BULLISH").length;
  const bearCount = items.filter((x) => x.bias === "BEARISH").length;

  return (
    <div style={{ background: C.surface, borderRadius: 10, padding: 12, marginBottom: 12 }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: C.text }}>
            🔥 Unusual Volume &amp; OI Watchlist
          </div>
          <div style={{ fontSize: 10, color: C.muted, marginTop: 2 }}>
            Liquidity-filtered strikes with abnormal Vol/OI ratio or sharp OI buildup/unwinding ·
            {" "}<span style={{ color: C.green }}>{bullCount} Bullish</span> ·{" "}
            <span style={{ color: C.red }}>{bearCount} Bearish</span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
          {[
            { id: "all", label: "All" },
            { id: "vol", label: "Vol/OI" },
            { id: "oi", label: "OI Moves" },
            { id: "bull", label: "Bullish" },
            { id: "bear", label: "Bearish" },
          ].map((f) => {
            const active = filterMode === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilterMode(f.id)}
                style={{
                  padding: "4px 9px",
                  borderRadius: 5,
                  border: `1px solid ${active ? C.blue : C.border}`,
                  background: active ? "#14253d" : "transparent",
                  color: active ? C.blue : C.muted,
                  fontSize: 10,
                  fontWeight: 600,
                  cursor: "pointer",
                  fontFamily: "'IBM Plex Mono',monospace",
                }}
              >
                {f.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setStrictFloor((v) => !v)}
            title="Strict mode raises thresholds to Vol/OI ≥ 2.5x, |ΔOI| ≥ 25%, and OI/Vol ≥ 5K"
            style={{
              padding: "4px 9px",
              borderRadius: 5,
              border: `1px solid ${strictFloor ? C.yellow : C.border}`,
              background: strictFloor ? "#2d2200" : "transparent",
              color: strictFloor ? C.yellow : C.muted,
              fontSize: 10,
              fontWeight: 600,
              cursor: "pointer",
              fontFamily: "'IBM Plex Mono',monospace",
              marginLeft: 4,
            }}
          >
            {strictFloor ? "Strict Filter ON" : "Standard Filter"}
          </button>
        </div>
      </div>

      {/* Content */}
      {visible.length === 0 ? (
        <div style={{ padding: "18px 12px", textAlign: "center", fontSize: 11, color: C.muted, border: `1px dashed ${C.border}`, borderRadius: 8 }}>
          No strikes currently match the {strictFloor ? "strict" : "standard"} unusual volume / OI thresholds.
          {strictFloor && " Try switching back to Standard Filter."}
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, minWidth: 640 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                {["Strike", "Type", "LTP", "Volume", "OI", "ΔOI (%)", "Vol/OI", "Signal", "Interpretation", ""].map((h, i) => (
                  <th
                    key={h || i}
                    style={{
                      padding: "6px 6px",
                      color: C.muted,
                      textAlign: i <= 1 || i >= 7 ? "left" : "right",
                      whiteSpace: "nowrap",
                      fontWeight: 600,
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => {
                const bs = BIAS_STYLE[item.bias] ?? BIAS_STYLE.NEUTRAL;
                const isAtm = atm > 0 && item.strikePrice === atm;
                return (
                  <tr
                    key={item.id}
                    style={{
                      borderBottom: `1px solid ${C.surface2}`,
                      background: isAtm ? "#161e2e" : "transparent",
                    }}
                  >
                    <td style={{ padding: "5px 6px", fontWeight: 700, color: isAtm ? C.blue : C.text, whiteSpace: "nowrap" }}>
                      {item.strikePrice}{isAtm ? " ◆" : ""}
                    </td>
                    <td style={{ padding: "5px 6px", fontWeight: 700, color: item.side === "CE" ? C.green : C.red }}>
                      {item.side}
                    </td>
                    <td style={{ padding: "5px 6px", textAlign: "right", color: C.text }}>
                      ₹{item.ltp.toFixed(1)}
                    </td>
                    <td style={{ padding: "5px 6px", textAlign: "right", color: C.text }}>
                      {fmtCompact(item.vol)}
                    </td>
                    <td style={{ padding: "5px 6px", textAlign: "right", color: C.muted }}>
                      {fmtCompact(item.oi)}
                    </td>
                    <td style={{
                      padding: "5px 6px",
                      textAlign: "right",
                      fontWeight: 600,
                      color: item.doi > 0 ? C.green : item.doi < 0 ? C.red : C.muted,
                    }}>
                      {item.oiChangePct > 0 ? "+" : ""}{item.oiChangePct.toFixed(1)}%
                    </td>
                    <td style={{
                      padding: "5px 6px",
                      textAlign: "right",
                      fontWeight: 700,
                      color: item.volOiRatio >= 2.5 ? C.yellow : C.blue,
                    }}>
                      {item.volOiRatio.toFixed(2)}×
                    </td>
                    <td style={{ padding: "5px 6px", whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", gap: 4 }}>
                        {item.flags.map((flag) => (
                          <span
                            key={flag}
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: "1px 5px",
                              borderRadius: 4,
                              color: flag === "15m SPIKE" ? C.purple : flag === "VOL/OI" ? C.yellow : C.blue,
                              background: C.surface2,
                              border: `1px solid ${C.border}`,
                            }}
                          >
                            {flag}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td style={{ padding: "5px 6px", whiteSpace: "nowrap" }}>
                      <span style={{
                        fontSize: 10,
                        fontWeight: 600,
                        padding: "2px 6px",
                        borderRadius: 4,
                        color: bs.color,
                        background: bs.bg,
                        border: `1px solid ${bs.border}`,
                      }}>
                        {item.interpretation}
                      </span>
                    </td>
                    <td style={{ padding: "5px 6px", textAlign: "right" }}>
                      {onOpenChart && (
                        <button
                          type="button"
                          onClick={() => onOpenChart(item.strikePrice, item.side)}
                          title={`Open ${item.strikePrice} ${item.side} Option Premium Chart`}
                          style={{
                            padding: "2px 6px",
                            fontSize: 10,
                            borderRadius: 4,
                            border: `1px solid ${C.border}`,
                            background: C.surface2,
                            color: C.muted,
                            cursor: "pointer",
                          }}
                        >
                          📈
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

      <div style={{ marginTop: 8, fontSize: 10, color: C.muted }}>
        Note: Unusual volume/OI highlights where activity is building — not a standalone trade signal. Watch expiry-day rollovers and confirm with price action.
      </div>
    </div>
  );
});
