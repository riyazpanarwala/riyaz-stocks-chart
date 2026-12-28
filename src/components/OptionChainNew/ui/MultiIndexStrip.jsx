"use client";

import React, { useCallback, useMemo, useState } from "react";
import { C } from "../constants.js";
import FO_LIST from "../FOlist.js";
import { useShoonyaWebSocket } from "../hooks/useShoonyaWebSocket.js";

const INDEX_STRIP_ITEMS = [
  { symbol: "NIFTY", label: "NIFTY", key: "NSE|26000", clickable: true },
  { symbol: "BANKNIFTY", label: "BANKNIFTY", key: "NSE|26009", clickable: true },
  { symbol: "FINNIFTY", label: "FINNIFTY", key: "NSE|26037", clickable: true },
  { symbol: "SENSEX", label: "SENSEX", key: "BSE|1", clickable: true },
  { symbol: "INDIA VIX", label: "VIX", key: "NSE|26017", clickable: false },
];

const KEY_TO_SYMBOL = Object.fromEntries(INDEX_STRIP_ITEMS.map((i) => [i.key, i.symbol]));
const STRIP_KEYS = INDEX_STRIP_ITEMS.map((i) => i.key);

/**
 * Compact live index quick-switch bar sharing the existing Shoonya WebSocket manager.
 */
export const MultiIndexStrip = React.memo(function MultiIndexStrip({
  enabled = false,
  activeSymbol = "",
  onSelectInstrument = null,
}) {
  const [quotes, setQuotes] = useState({});

  const handleTick = useCallback((tick) => {
    const key = `${tick.exchange}|${tick.token}`;
    const symbol = KEY_TO_SYMBOL[key];
    if (!symbol) return;

    setQuotes((prev) => {
      const existing = prev[symbol] || { ltp: 0, close: 0, pct: 0 };
      const ltp = tick.ltp != null && tick.ltp > 0 ? tick.ltp : existing.ltp;
      const close = tick.close != null && tick.close > 0 ? tick.close : existing.close;
      const pct =
        tick.percentChange != null
          ? tick.percentChange
          : ltp > 0 && close > 0
            ? ((ltp - close) / close) * 100
            : existing.pct;

      if (ltp === existing.ltp && pct === existing.pct) return prev;
      return { ...prev, [symbol]: { ltp, close, pct } };
    });
  }, []);

  useShoonyaWebSocket({
    enabled,
    tokenKeys: STRIP_KEYS,
    onTick: handleTick,
  });

  const instrumentsBySymbol = useMemo(() => {
    const map = {};
    for (const item of INDEX_STRIP_ITEMS) {
      if (!item.clickable) continue;
      const match = FO_LIST.find((f) => f.symbol.toUpperCase() === item.symbol);
      if (match) map[item.symbol] = match;
    }
    return map;
  }, []);

  if (!enabled) return null;

  return (
    <div
      style={{
        display: "flex",
        gap: 6,
        flexWrap: "wrap",
        alignItems: "center",
        marginBottom: 8,
        padding: "5px 8px",
        background: C.surface,
        border: `1px solid ${C.border}`,
        borderRadius: 8,
      }}
    >
      <span style={{ fontSize: 9, color: C.muted, fontWeight: 700, letterSpacing: 0.6, marginRight: 2 }}>
        LIVE
      </span>
      {INDEX_STRIP_ITEMS.map((item) => {
        const q = quotes[item.symbol];
        const isActive = item.symbol === activeSymbol;
        const pct = q?.pct ?? 0;
        const pctColor = pct > 0 ? (item.symbol === "INDIA VIX" ? C.red : C.green) : pct < 0 ? (item.symbol === "INDIA VIX" ? C.green : C.red) : C.muted;
        const target = instrumentsBySymbol[item.symbol];

        return (
          <button
            key={item.symbol}
            type="button"
            disabled={!item.clickable || !target || !onSelectInstrument}
            onClick={() => target && onSelectInstrument?.(target)}
            title={item.clickable ? `Switch Option Chain to ${item.symbol}` : "Live India VIX"}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "3px 9px",
              borderRadius: 5,
              fontFamily: "'IBM Plex Mono', monospace",
              fontSize: 10,
              cursor: item.clickable && target ? "pointer" : "default",
              border: `1px solid ${isActive ? C.blue : C.border}`,
              background: isActive ? "#14253d" : C.surface2,
              color: isActive ? C.text : C.muted,
            }}
          >
            <b style={{ color: isActive ? C.blue : C.text }}>{item.label}</b>
            <span style={{ color: C.text }}>
              {q?.ltp > 0 ? q.ltp.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "—"}
            </span>
            {q?.ltp > 0 && Number.isFinite(pct) && (
              <span style={{ color: pctColor, fontWeight: 700 }}>
                {pct > 0 ? "+" : ""}{pct.toFixed(2)}%
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
});
