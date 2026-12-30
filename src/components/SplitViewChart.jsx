"use client";

import React, { useEffect, useState, useMemo } from "react";
import FinanceChart from "./financeChart";
import ReactSelect from "./Select/ReactSelect";
import { getShoonyaCandlesAction } from "../app/actions/shoonyaCandles";

const SPLIT_TIMEFRAMES = [
  { id: "5m", label: "5m", type: "historical", interval: "minutes", apiInterval: 5, lookbackDays: 10, intraday: true, isMinutes: true, isHours: false },
  { id: "15m", label: "15m", type: "historical", interval: "minutes", apiInterval: 15, lookbackDays: 20, intraday: true, isMinutes: true, isHours: false },
  { id: "30m", label: "30m", type: "historical", interval: "minutes", apiInterval: 30, lookbackDays: 30, intraday: true, isMinutes: true, isHours: false },
  { id: "1h", label: "1h", type: "historical", interval: "hours", apiInterval: 1, lookbackDays: 60, intraday: true, isMinutes: false, isHours: true },
  { id: "1d", label: "1D", type: "historical", interval: "days", apiInterval: 1, lookbackDays: 365, intraday: false, isMinutes: false, isHours: false },
];

function formatDateInput(date) {
  return date.toISOString().slice(0, 10);
}

function resolveInstrumentKey(option, fallbackKey) {
  if (!option) return fallbackKey || "";
  if (option.nseIndex) return `NSE_INDEX|${option.value}`;
  if (option.bseIndex) return `BSE_INDEX|${option.value}`;
  if (option.nse && option.value) return `NSE_EQ|${option.value}`;
  if (option.bse && option.value) return `BSE_EQ|${option.value}`;
  return fallbackKey || "";
}

function normalizeCandles(raw) {
  const rows = Array.isArray(raw?.data?.candles)
    ? raw.data.candles
    : Array.isArray(raw?.candles)
      ? raw.candles
      : Array.isArray(raw)
        ? raw
        : [];

  return rows
    .map((row) => {
      if (Array.isArray(row)) {
        const dt = new Date(row[0]);
        if (Number.isNaN(dt.getTime())) return null;
        return {
          date: dt,
          open: Number(row[1]),
          high: Number(row[2]),
          low: Number(row[3]),
          close: Number(row[4]),
          volume: Number(row[5] ?? 0),
        };
      }
      if (row && typeof row === "object") {
        const dt = new Date(row.date ?? row.timestamp ?? row.time);
        if (Number.isNaN(dt.getTime())) return null;
        return {
          date: dt,
          open: Number(row.open),
          high: Number(row.high),
          low: Number(row.low),
          close: Number(row.close),
          volume: Number(row.volume ?? 0),
        };
      }
      return null;
    })
    .filter(
      (c) =>
        c &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close),
    )
    .sort((a, b) => a.date - b.date);
}

/**
 * Independent split-view chart pane supporting:
 * - Custom symbol picker (or synced to primary chart)
 * - Timeframe selector (5m / 15m / 30m / 1h / 1D)
 * - Quick overlay toggles (EMA 9/20, VWAP, Key Levels)
 */
export default function SplitViewChart({
  instrumentKey,
  symbolObj = null,
  symbolName,
  companyArr = [],
  isIndex = false,
  defaultTimeframe = "15m",
  compact = false,
  onClose,
}) {
  const [tfId, setTfId] = useState(defaultTimeframe);
  const [customSymbol, setCustomSymbol] = useState(null);
  const [candles, setCandles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showEma9And20, setShowEma9And20] = useState(false);
  const [showVwap, setShowVwap] = useState(false);
  const [showKeyLevels, setShowKeyLevels] = useState(false);

  const activeOption = customSymbol || symbolObj;
  const activeIsIndex = customSymbol
    ? Boolean(customSymbol.nseIndex || customSymbol.bseIndex)
    : isIndex;
  const activeKey = customSymbol
    ? resolveInstrumentKey(customSymbol, instrumentKey)
    : instrumentKey;
  const activeName = customSymbol
    ? customSymbol.symbol || customSymbol.label
    : symbolName || "Split";

  const tf = useMemo(
    () => SPLIT_TIMEFRAMES.find((t) => t.id === tfId) || SPLIT_TIMEFRAMES[1],
    [tfId],
  );

  const vwapAllowed = tf.intraday && !activeIsIndex;

  useEffect(() => {
    if (!customSymbol) {
      setTfId(defaultTimeframe);
    }
  }, [defaultTimeframe, customSymbol]);

  useEffect(() => {
    if (!activeKey) {
      setCandles([]);
      return;
    }

    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const now = new Date();
        const from = new Date(now);
        from.setDate(from.getDate() - tf.lookbackDays);

        const res = await getShoonyaCandlesAction({
          type: tf.type,
          instrumentKey: activeKey,
          interval: tf.interval,
          apiInterval: tf.apiInterval,
          fromDate: formatDateInput(from),
          toDate: formatDateInput(now),
        });

        if (cancelled) return;
        const parsed = normalizeCandles(res);
        if (parsed.length === 0) {
          setError(res?.error || `No ${tf.label} data available.`);
        }
        setCandles(parsed);
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || "Failed to load split chart data.");
          setCandles([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    const id = tf.intraday ? setInterval(load, 60_000) : null;
    return () => {
      cancelled = true;
      if (id) clearInterval(id);
    };
  }, [activeKey, tf]);

  const pillStyle = (active) => ({
    fontSize: 10,
    fontWeight: 600,
    padding: "3px 7px",
    borderRadius: 4,
    border: `1px solid ${active ? "#38bdf8" : "rgba(255,255,255,0.12)"}`,
    background: active ? "rgba(56,189,248,0.16)" : "transparent",
    color: active ? "#38bdf8" : "inherit",
    cursor: "pointer",
    whiteSpace: "nowrap",
  });

  const selectableOptions = useMemo(
    () => companyArr.filter((opt) => !opt.global),
    [companyArr],
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        border: "1px solid rgba(255,255,255,0.1)",
        borderRadius: 8,
        overflow: "visible",
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          padding: "6px 8px",
          background: "rgba(255,255,255,0.03)",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
          position: "relative",
          zIndex: 20,
        }}
      >
        {selectableOptions.length > 0 ? (
          <div style={{ minWidth: 165, maxWidth: 210 }}>
            <ReactSelect
              options={selectableOptions}
              value={activeOption}
              onChange={(opt) => setCustomSymbol(opt)}
              width="100%"
            />
          </div>
        ) : (
          <span style={{ fontSize: 12, fontWeight: 600, marginRight: 4 }}>
            {activeName}
          </span>
        )}

        {customSymbol && (
          <button
            type="button"
            style={pillStyle(false)}
            onClick={() => setCustomSymbol(null)}
            title="Sync back to main chart symbol"
          >
            ↺ Sync
          </button>
        )}

        {SPLIT_TIMEFRAMES.map((item) => (
          <button
            key={item.id}
            type="button"
            style={pillStyle(tfId === item.id)}
            onClick={() => setTfId(item.id)}
          >
            {item.label}
          </button>
        ))}

        <span style={{ width: 1, height: 14, background: "rgba(255,255,255,0.12)", margin: "0 1px" }} />

        <button
          type="button"
          style={pillStyle(showEma9And20)}
          onClick={() => setShowEma9And20((v) => !v)}
        >
          9/20
        </button>

        {vwapAllowed && (
          <button
            type="button"
            style={pillStyle(showVwap)}
            onClick={() => setShowVwap((v) => !v)}
          >
            VWAP
          </button>
        )}

        <button
          type="button"
          style={pillStyle(showKeyLevels)}
          onClick={() => setShowKeyLevels((v) => !v)}
        >
          Levels
        </button>

        {onClose && (
          <button
            type="button"
            style={{ ...pillStyle(false), marginLeft: "auto" }}
            onClick={onClose}
            title="Close pane"
          >
            ✕
          </button>
        )}
      </div>

      <div
        className="finance-charts"
        style={{ flex: 1, minHeight: compact ? 380 : 600, position: "relative" }}
      >
        {loading && candles.length > 0 && (
          <div
            style={{
              position: "absolute",
              top: 8,
              right: 8,
              zIndex: 10,
              fontSize: 10,
              padding: "2px 8px",
              borderRadius: 4,
              background: "rgba(12,14,20,0.85)",
              border: "1px solid rgba(56,189,248,0.4)",
              color: "#38bdf8",
            }}
          >
            Loading {tf.label}…
          </div>
        )}
        {loading && candles.length === 0 ? (
          <div style={{ padding: 24, textAlign: "center", opacity: 0.7, fontSize: 13 }}>
            Loading {activeName} {tf.label}…
          </div>
        ) : error && candles.length === 0 ? (
          <div style={{ padding: 24, textAlign: "center", color: "#f87171", fontSize: 13 }}>
            {error}
          </div>
        ) : candles.length > 0 ? (
          <FinanceChart
            key={`${activeKey}-${tfId}`}
            isDisplayHrAndTime={tf.intraday}
            isHistoricalMinutes={tf.isMinutes}
            isHistoricalHours={tf.isHours}
            isIntraday={tf.intraday}
            initialData={candles}
            trendLineEnable={false}
            disableAllTools={() => {}}
            measurementEnable={false}
            textEnable={false}
            indicatorName="rsi"
            showEma9And20={showEma9And20}
            showEma50And200={!tf.intraday}
            showVwap={showVwap && vwapAllowed}
            showKeyLevels={showKeyLevels}
            positionName=""
            shapeName=""
            isAngleEnabled={false}
            breakoutName=""
            patternName=""
            showCorporateEvents={false}
            onSelectCorporateEvent={() => {}}
          />
        ) : (
          <div style={{ padding: 24, textAlign: "center", opacity: 0.6, fontSize: 13 }}>
            No {tf.label} data available for {activeName}.
          </div>
        )}
      </div>
    </div>
  );
}
