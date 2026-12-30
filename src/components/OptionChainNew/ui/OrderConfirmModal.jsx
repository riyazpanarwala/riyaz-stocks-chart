import React, { useEffect, useState } from "react";
import { C } from "../constants.js";
import { buildLiveOrderDraft, roundTick } from "../utils/shoonyaLiveOrder.js";

export function OrderConfirmModal({
  pendingSignal,
  availableMargin,
  marginError,
  submitting,
  orderError,
  defaultLots = 1,
  now = Date.now(),
  onConfirm,
  onCancel,
}) {
  const [lots, setLots] = useState(defaultLots);
  const [orderType, setOrderType] = useState("LMT");
  const [product, setProduct] = useState("M");
  const [limitPrice, setLimitPrice] = useState(0);

  useEffect(() => {
    if (!pendingSignal) return;
    const draft = buildLiveOrderDraft({
      selection: pendingSignal.selection,
      plan: pendingSignal.plan,
      instrument: pendingSignal.instrument,
      lots: defaultLots,
      orderType: "LMT",
      product: "M",
    });
    setLots(defaultLots);
    setOrderType("LMT");
    setProduct("M");
    setLimitPrice(draft?.prc ?? 0);
  }, [pendingSignal?.signalKey, defaultLots]);

  if (!pendingSignal) return null;

  const { isBull, strength, triggerTitle, selection, plan, instrument, detectedAt } = pendingSignal;
  const draft = buildLiveOrderDraft({
    selection,
    plan,
    instrument,
    lots,
    orderType,
    product,
  });

  const ageSec = Math.max(0, Math.round((now - detectedAt) / 1000));
  const isStale = ageSec > 60;
  const estCost = orderType === "MKT"
    ? (draft?.estimatedCost ?? 0)
    : Math.round((limitPrice || draft?.basePrice || 0) * (draft?.qty ?? 0));
  const insufficientMargin = Number.isFinite(availableMargin) && estCost > availableMargin;

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 9999,
      background: "rgba(0, 0, 0, 0.72)", backdropFilter: "blur(3px)",
      display: "flex", alignItems: "center", justifyContent: "center", padding: 16,
    }}>
      <div style={{
        width: "100%", maxWidth: 460,
        background: C.surface, border: `1px solid ${isBull ? C.green : C.red}`,
        borderRadius: 12, padding: 18, boxShadow: "0 20px 50px rgba(0,0,0,0.6)",
        fontFamily: "'IBM Plex Mono', monospace",
      }}>
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{
              padding: "3px 8px", borderRadius: 6, fontSize: 11, fontWeight: 800,
              background: isBull ? C.greenBg : C.redBg,
              color: isBull ? C.green : C.red,
              border: `1px solid ${isBull ? C.green : C.red}55`,
            }}>
              {isBull ? "BUY CALL" : "BUY PUT"} · {strength}%
            </span>
            <span style={{
              padding: "2px 7px", borderRadius: 5, fontSize: 10, fontWeight: 700,
              background: isStale ? C.redBg : C.surface2,
              color: isStale ? C.red : C.green,
              border: `1px solid ${isStale ? C.red : C.border}`,
            }}>
              {ageSec}s ago {isStale ? "(Stale)" : ""}
            </span>
          </div>
          <span style={{ fontSize: 10, color: C.muted }}>{draft?.exch}</span>
        </div>

        <div style={{ fontSize: 11, color: C.muted, marginBottom: 12 }}>{triggerTitle}</div>

        {/* Contract & Live Quote */}
        <div style={{
          background: C.surface2, border: `1px solid ${C.border}`, borderRadius: 8,
          padding: "10px 12px", marginBottom: 12,
        }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 800, color: C.text }}>
                {instrument.symbol} {selection.strike} {selection.side}
              </div>
              <div style={{ fontSize: 10, color: C.blue }}>
                {draft?.tsym} · {selection.strikeTag}{selection.cappedToAtm ? " (₹10k cap)" : ""} · Δ ~{selection.estDelta}
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: C.text }}>
                ₹{(selection.entryOptionPrice || 0).toFixed(2)}
              </div>
              <div style={{ fontSize: 10, color: C.muted }}>
                Bid ₹{(selection.quote?.bid || 0).toFixed(1)} / Ask ₹{(selection.quote?.ask || 0).toFixed(1)}
                {selection.quote?.bid > 0 && selection.quote?.ask >= selection.quote.bid && (() => {
                  const mid = (selection.quote.bid + selection.quote.ask) / 2;
                  const spPct = mid > 0 ? ((selection.quote.ask - selection.quote.bid) / mid) * 100 : 0;
                  const spColor = spPct <= 0.5 ? C.green : spPct <= 1.5 ? C.yellow : C.red;
                  return (
                    <span
                      style={{
                        marginLeft: 5,
                        padding: "0 4px",
                        borderRadius: 3,
                        fontSize: 9,
                        fontWeight: 700,
                        color: spColor,
                        background: spPct > 1.5 ? "#2d1212" : spPct > 0.5 ? "#2d2200" : "#052e16",
                      }}
                    >
                      Spread {spPct.toFixed(2)}%
                    </span>
                  );
                })()}
              </div>
            </div>
          </div>
        </div>

        {/* Order Parameters */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
          <label style={{ fontSize: 10, color: C.muted, display: "flex", flexDirection: "column", gap: 4 }}>
            Lots ({draft?.lotSize}/lot → {draft?.qty} qty)
            <select
              value={lots}
              onChange={(e) => setLots(Number(e.target.value) || 1)}
              style={{ background: C.surface2, color: C.text, border: `1px solid ${C.border}`, borderRadius: 6, padding: "6px 8px", fontSize: 12 }}
            >
              {[1, 2, 3, 5, 10].map((n) => (
                <option key={n} value={n}>{n} lot{n > 1 ? "s" : ""}</option>
              ))}
            </select>
          </label>

          <label style={{ fontSize: 10, color: C.muted, display: "flex", flexDirection: "column", gap: 4 }}>
            Product
            <select
              value={product}
              onChange={(e) => setProduct(e.target.value)}
              style={{ background: C.surface2, color: C.text, border: `1px solid ${C.border}`, borderRadius: 6, padding: "6px 8px", fontSize: 12 }}
            >
              <option value="M">NRML (M)</option>
              <option value="I">MIS Intraday (I)</option>
            </select>
          </label>

          <label style={{ fontSize: 10, color: C.muted, display: "flex", flexDirection: "column", gap: 4 }}>
            Order Type
            <select
              value={orderType}
              onChange={(e) => setOrderType(e.target.value)}
              style={{ background: C.surface2, color: C.text, border: `1px solid ${C.border}`, borderRadius: 6, padding: "6px 8px", fontSize: 12 }}
            >
              <option value="LMT">LIMIT (LMT)</option>
              <option value="MKT">MARKET (MKT)</option>
            </select>
          </label>

          <label style={{ fontSize: 10, color: C.muted, display: "flex", flexDirection: "column", gap: 4 }}>
            Limit Price (₹)
            <input
              type="number"
              step="0.05"
              disabled={orderType === "MKT"}
              value={orderType === "MKT" ? "" : limitPrice}
              placeholder={orderType === "MKT" ? "Market" : "Price"}
              onChange={(e) => setLimitPrice(roundTick(parseFloat(e.target.value) || 0))}
              style={{
                background: C.surface2, color: C.text, border: `1px solid ${C.border}`,
                borderRadius: 6, padding: "6px 8px", fontSize: 12, opacity: orderType === "MKT" ? 0.5 : 1,
              }}
            />
          </label>
        </div>

        {/* SL / Targets & Margin Summary */}
        <div style={{
          background: C.surface2, border: `1px solid ${C.border}`, borderRadius: 8,
          padding: "8px 12px", fontSize: 11, marginBottom: 12, display: "flex", flexDirection: "column", gap: 4,
        }}>
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span style={{ color: C.muted }}>Auto SL-LMT / T1 (Trail BE) / T2:</span>
            <span>
              <b style={{ color: C.red }}>₹{plan.optStop}</b> / <b style={{ color: C.green }}>₹{plan.optTgt1}</b> / <b style={{ color: C.green }}>₹{plan.optTgt2}</b>
            </span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span style={{ color: C.muted }}>Est. Capital Required:</span>
            <b style={{ color: insufficientMargin ? C.red : C.text }}>₹{estCost.toLocaleString("en-IN")}</b>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span style={{ color: C.muted }}>Shoonya Available Margin:</span>
            {Number.isFinite(availableMargin) ? (
              <b style={{ color: insufficientMargin ? C.red : C.green }}>₹{Math.round(availableMargin).toLocaleString("en-IN")}</b>
            ) : (
              <span style={{ color: C.yellow }}>{marginError || "Checking..."}</span>
            )}
          </div>
        </div>

        {isStale && (
          <div style={{ fontSize: 10, color: C.red, marginBottom: 8 }}>
            ⚠️ Signal is {ageSec}s old — price may have already moved. Recheck live quote before confirming.
          </div>
        )}
        {insufficientMargin && (
          <div style={{ fontSize: 10, color: C.red, marginBottom: 8 }}>
            ⚠️ Estimated cost exceeds available Shoonya margin.
          </div>
        )}
        {orderError && (
          <div style={{
            fontSize: 11, color: C.red, background: C.redBg, border: `1px solid ${C.red}55`,
            borderRadius: 6, padding: "6px 10px", marginBottom: 10,
          }}>
            ✖ {orderError}
          </div>
        )}

        {/* Action Buttons: Cancel + Confirm & Buy */}
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            style={{
              flex: 1, padding: "9px 14px", borderRadius: 7, cursor: submitting ? "not-allowed" : "pointer",
              border: `1px solid ${C.border}`, background: C.surface2, color: C.text,
              fontSize: 12, fontWeight: 700,
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm({ lots, orderType, product, limitPrice })}
            disabled={submitting}
            style={{
              flex: 2, padding: "9px 14px", borderRadius: 7, cursor: submitting ? "wait" : "pointer",
              border: `1px solid ${isBull ? C.green : C.red}`,
              background: isBull ? C.green : C.red,
              color: "#fff", fontSize: 12, fontWeight: 800,
              opacity: submitting ? 0.7 : 1,
            }}
          >
            {submitting ? "Placing Order..." : "Confirm & Buy on Shoonya"}
          </button>
        </div>
      </div>
    </div>
  );
}
