// src/app/actions/optionSignalTelegram.js
"use server";

import { sendTelegramMessage } from "../../services/notification/telegramNotifier.js";
import { checkScreenerAccessAction } from "./screenerAuth.js";

async function ensureAuthorized() {
  const auth = await checkScreenerAccessAction();
  return Boolean(auth?.authenticated);
}

const MAX_DEDUPE_ENTRIES = 200;
const sentKeys = new Set();
const inFlightSends = new Map();

async function sendOnce(key, text) {
  if (sentKeys.has(key)) {
    return { sent: false, skipped: true, duplicate: true };
  }
  if (inFlightSends.has(key)) {
    return { sent: false, skipped: true, duplicate: true, inFlight: true };
  }

  const promise = sendTelegramMessage(text)
    .then((res) => {
      if (res?.sent) {
        if (sentKeys.size >= MAX_DEDUPE_ENTRIES) {
          const oldest = sentKeys.values().next().value;
          sentKeys.delete(oldest);
        }
        sentKeys.add(key);
      }
      return res;
    })
    .finally(() => {
      inFlightSends.delete(key);
    });

  inFlightSends.set(key, promise);
  return promise;
}

function fmt(value, digits = 2) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "—";
}

function buildBuySignalMessage({
  symbol,
  expiry,
  rawSignal,
  spot,
  contract,
  tradePlan,
  trend15m,
  triggerCandleTs,
  reason,
  strategyLabel,
}) {
  const isCall = rawSignal === "BUY CALL";
  const tag = strategyLabel ? ` [${strategyLabel}]` : "";
  const header = isCall ? `🟢 BUY CALL (CE) SIGNAL${tag}` : `🔴 BUY PUT (PE) SIGNAL${tag}`;
  const istTime = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date());

  const lines = [
    header,
    ...(strategyLabel ? [`Strategy: ${strategyLabel}`] : []),
    `Instrument: ${symbol || "—"} | Expiry: ${expiry || contract?.expiry || "—"}`,
    `Contract: ${contract?.strike ?? "—"} ${contract?.side ?? ""}${contract?.strikeTag ? ` (${contract.strikeTag})` : ""}`.trim(),
    `Option Ask/Bid: ₹${fmt(contract?.ask)} / ₹${fmt(contract?.bid)} (Spread ${fmt(contract?.spreadPct, 2)}%)`,
    `Spot: ${fmt(spot, 1)} | 15m Trend: ${trend15m?.trend || "—"}`,
    "",
    `Stop-Loss (Spot): ${fmt(tradePlan?.invalidationSpot, 1)} | Opt SL: ₹${fmt(tradePlan?.stopLoss)}`,
    `Target 1 (Spot): ${fmt(tradePlan?.targetSpot, 1)} | Opt T1: ₹${fmt(tradePlan?.target1)}`,
    `Target 2 (Spot): ${fmt(tradePlan?.target2Spot, 1)} | Opt T2: ₹${fmt(tradePlan?.target2)}`,
    `Net R:R: 1:${fmt(tradePlan?.riskRewardRatio, 2)} | Δ ${fmt(tradePlan?.delta, 3)} | Fees ₹${fmt(tradePlan?.roundTripCost, 2)}`,
  ];

  if (Number.isFinite(Number(tradePlan?.maxHoldTheta))) {
    lines.push(`40m Theta Bleed: -₹${fmt(tradePlan.maxHoldTheta, 2)}`);
  }
  if (triggerCandleTs) {
    lines.push(`Trigger Candle: ${triggerCandleTs}`);
  }
  if (reason) {
    lines.push(`Reason: ${reason}`);
  }
  lines.push(`Sent: ${istTime} IST`);
  lines.push("Paper-trade / verify live quote before placing any broker order.");

  return lines.join("\n");
}

/**
 * Server Action: sendOptionBuySignalTelegramAction
 * Dispatches EMA 9/15 BUY CALL / BUY PUT signals to Telegram using server env vars.
 * Deduplicates by symbol + expiry + side + strike + triggerCandleTs.
 */
export async function sendOptionBuySignalTelegramAction(payload) {
  if (!(await ensureAuthorized())) {
    return { sent: false, skipped: true, reason: "Unauthorized." };
  }
  const rawSignal = payload?.rawSignal;
  if (rawSignal !== "BUY CALL" && rawSignal !== "BUY PUT") {
    return { sent: false, skipped: true, reason: "Not a BUY CALL/PUT signal." };
  }
  if (!payload?.contract?.strike || !payload?.contract?.side || !payload?.tradePlan) {
    return { sent: false, skipped: true, reason: "Incomplete contract or trade plan." };
  }

  const key = [
    payload.strategyLabel || "",
    payload.symbol || "",
    payload.expiry || payload.contract.expiry || "",
    payload.contract.side,
    payload.contract.strike,
    payload.triggerCandleTs || "na",
  ].join(":");

  const text = buildBuySignalMessage(payload);
  return sendOnce(key, text);
}

function isBreakoutMockTrade(trade) {
  const label = String(trade?.strategyLabel || "").trim().toLowerCase();
  if (label === "breakout") return true;
  return String(trade?.signalKey || "").startsWith("Breakout|");
}

function getMockTradeStrategyLabel(trade) {
  if (trade?.strategyLabel) return trade.strategyLabel;
  const signalKey = String(trade?.signalKey || "");
  return signalKey.includes("|") ? signalKey.split("|")[0] : "";
}

function buildMockTradeMessage(trade) {
  const isCall = trade.side === "CE";
  const strategyLabel = getMockTradeStrategyLabel(trade);
  const tag = strategyLabel ? ` [${strategyLabel}]` : "";
  const header = isCall
    ? `🟢 BUY CALL (CE) — MOCK TRADE OPENED${tag}`
    : `🔴 BUY PUT (PE) — MOCK TRADE OPENED${tag}`;
  const istTime = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date(Number.isFinite(Number(trade.entryTime)) ? Number(trade.entryTime) : Date.now()));

  const strengthLabel = Number.isFinite(Number(trade.strength))
    ? `${Number(trade.strength)}%`
    : "—";

  const lines = [
    header,
    ...(strategyLabel ? [`Strategy: ${strategyLabel}`] : []),
    `Instrument: ${trade.symbol || "—"} | Expiry: ${trade.expiry || "—"}`,
    `Contract: ${trade.strike ?? "—"} ${trade.side ?? ""}`.trim(),
    `Qty: ${trade.qty ?? "—"} (${trade.lots ?? 1}×${trade.lotSize ?? 1})`,
    `Entry Price: ₹${fmt(trade.entryPrice)} | Entry Spot: ${fmt(trade.entrySpot, 1)}`,
    "",
    `Stop-Loss (Spot): ${fmt(trade.spotStop, 1)} | Opt SL: ₹${fmt(trade.optStop)}`,
    `Target 1 (Spot): ${fmt(trade.spotTgt1, 1)} | Opt T1: ₹${fmt(trade.optTgt1)}`,
    `Target 2 (Spot): ${fmt(trade.spotTgt2, 1)} | Opt T2: ₹${fmt(trade.optTgt2)}`,
    `Conviction: ${strengthLabel}`,
  ];

  if (trade.triggerTitle) {
    lines.push(`Trigger: ${trade.triggerTitle}`);
  }
  lines.push(`Entered: ${istTime} IST`);
  lines.push("Max Hold: 40m (or EOD square-off).");

  return lines.join("\n");
}

/**
 * Server Action: sendMockTradeTelegramAction
 * Dispatches a Telegram alert when a non-breakout BUY CALL / BUY PUT mock trade opens.
 * Breakout signals are alerted separately by sendBreakoutSignalTelegramAction.
 * Deduplicates by trade.id.
 */
export async function sendMockTradeTelegramAction(trade) {
  if (!(await ensureAuthorized())) {
    return { sent: false, skipped: true, reason: "Unauthorized." };
  }
  if (!trade?.id || trade.status !== "OPEN") {
    return { sent: false, skipped: true, reason: "Not an open mock trade." };
  }
  if (isBreakoutMockTrade(trade)) {
    return { sent: false, skipped: true, reason: "Breakout alerts are sent separately." };
  }
  if (!trade.strike || !trade.side || !Number.isFinite(Number(trade.entryPrice))) {
    return { sent: false, skipped: true, reason: "Incomplete mock trade payload." };
  }

  const key = `mock:${trade.id}`;
  const text = buildMockTradeMessage(trade);
  return sendOnce(key, text);
}

function buildOpenTradeSignalWarningMessage({
  warningType,
  symbol,
  expiry,
  spot,
  openTrade,
  newSignal,
}) {
  const isOpposite = warningType === "OPPOSITE";
  const header = isOpposite
    ? "⚠️ OPPOSITE SIGNAL — CHECK OPEN TRADE"
    : "💪 STRONGER SIGNAL (OPEN TRADE ACTIVE)";
  const openStrategy = getMockTradeStrategyLabel(openTrade);
  const openStrength = Number.isFinite(Number(openTrade?.strength))
    ? `${Number(openTrade.strength)}%`
    : "—";
  const newStrength = Number.isFinite(Number(newSignal?.strength))
    ? `${Number(newSignal.strength)}%`
    : "—";
  const istTime = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date());

  const lines = [
    header,
    `Instrument: ${symbol || "—"} | Expiry: ${expiry || "—"} | Spot: ${fmt(spot, 1)}`,
    "",
    `Open Trade: ${openTrade?.strike ?? "—"} ${openTrade?.side ?? ""}${openStrategy ? ` [${openStrategy}]` : ""}`.trim(),
    `Entry: ₹${fmt(openTrade?.entryPrice)} | Strength: ${openStrength}`,
    "",
    `New Signal: ${newSignal?.rawSignal || "—"} [${newSignal?.strategyLabel || "—"}]`,
    `New Strength: ${newStrength}`,
  ];
  if (newSignal?.reason) {
    lines.push(`Reason: ${newSignal.reason}`);
  }
  lines.push(`Detected: ${istTime} IST`);
  lines.push(
    isOpposite
      ? "Alert only — open trade was NOT auto-closed or flipped."
      : "Alert only — open trade is still running (no 2nd mock trade opened)."
  );
  return lines.join("\n");
}

/**
 * Server Action: sendOpenTradeSignalWarningTelegramAction
 * Sends an alert-only Telegram warning when a fresh, high-conviction (>= 75%)
 * opposite or stronger (+10%+) signal appears while a mock trade is already OPEN.
 * Deduplicates by warningType + openTrade.id + strategy + side + triggerToken.
 */
export async function sendOpenTradeSignalWarningTelegramAction(payload) {
  if (!(await ensureAuthorized())) {
    return { sent: false, skipped: true, reason: "Unauthorized." };
  }
  const warningType = payload?.warningType;
  const openTrade = payload?.openTrade;
  const newSignal = payload?.newSignal;
  if (warningType !== "OPPOSITE" && warningType !== "STRONGER") {
    return { sent: false, skipped: true, reason: "Invalid warning type." };
  }
  if (!openTrade?.id || !openTrade?.side || !newSignal?.side) {
    return { sent: false, skipped: true, reason: "Incomplete warning payload." };
  }
  const newStrength = Number(newSignal.strength);
  if (!Number.isFinite(newStrength) || newStrength < 75) {
    return { sent: false, skipped: true, reason: "Below 75% strength threshold." };
  }
  if (warningType === "OPPOSITE" && openTrade.side === newSignal.side) {
    return { sent: false, skipped: true, reason: "Signal is not opposite to open trade." };
  }
  if (warningType === "STRONGER") {
    const openStrength = Number(openTrade.strength);
    if (openTrade.side !== newSignal.side || newStrength < (Number.isFinite(openStrength) ? openStrength : 0) + 10) {
      return { sent: false, skipped: true, reason: "Signal is not +10% stronger than open trade." };
    }
  }

  const key = [
    "warn",
    warningType,
    openTrade.id,
    newSignal.strategyLabel || "",
    newSignal.side,
    newSignal.triggerToken || "na",
  ].join(":");

  const text = buildOpenTradeSignalWarningMessage(payload);
  return sendOnce(key, text);
}

function buildBreakoutSignalMessage({
  symbol,
  expiry,
  spot,
  signal,
}) {
  const type = String(signal?.type || "BREAKOUT");
  const isBull = type.includes("BULLISH");
  const isBear = type.includes("BEARISH");
  const icon = isBull ? "🚀" : isBear ? "🔻" : "⚡";
  const istTime = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date());

  const lines = [
    `${icon} BREAKOUT SIGNAL DETECTED`,
    `Instrument: ${symbol || "—"} | Expiry: ${expiry || "—"}`,
    `Type: ${type} | Strength: ${signal?.strength ?? "—"}%`,
    `Spot: ${fmt(spot, 1)}`,
  ];
  if (signal?.title) lines.push(`Signal: ${signal.title}`);
  if (signal?.message || signal?.detail || signal?.reason) {
    lines.push(`Detail: ${signal.message || signal.detail || signal.reason}`);
  }
  lines.push(`Detected: ${istTime} IST`);
  lines.push("Sent even if another EMA/mock trade is currently open.");
  return lines.join("\n");
}

/**
 * Server Action: sendBreakoutSignalTelegramAction
 * Always notifies Telegram when a high-conviction (65%+) breakout signal is detected,
 * even if an EMA or mock trade is already open. Deduplicates by symbol + expiry + signal.id.
 */
export async function sendBreakoutSignalTelegramAction(payload) {
  if (!(await ensureAuthorized())) {
    return { sent: false, skipped: true, reason: "Unauthorized." };
  }
  const signal = payload?.signal;
  if (!signal?.id || (signal.strength ?? 0) < 65) {
    return { sent: false, skipped: true, reason: "Below 65% strength or missing id." };
  }

  const key = `brk:${payload.symbol || ""}:${payload.expiry || ""}:${signal.id}`;
  const text = buildBreakoutSignalMessage(payload);
  return sendOnce(key, text);
}
