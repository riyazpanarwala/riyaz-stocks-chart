// src/app/actions/optionSignalTelegram.js
"use server";

import { sendTelegramMessage } from "../../services/notification/telegramNotifier.js";

const MAX_DEDUPE_ENTRIES = 200;
const sentKeys = new Set();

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
}) {
  const isCall = rawSignal === "BUY CALL";
  const header = isCall ? "🟢 BUY CALL (CE) SIGNAL" : "🔴 BUY PUT (PE) SIGNAL";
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
    `Instrument: ${symbol || "—"} | Expiry: ${expiry || contract?.expiry || "—"}`,
    `Contract: ${contract?.strike ?? "—"} ${contract?.side ?? ""}`.trim(),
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
  const rawSignal = payload?.rawSignal;
  if (rawSignal !== "BUY CALL" && rawSignal !== "BUY PUT") {
    return { sent: false, skipped: true, reason: "Not a BUY CALL/PUT signal." };
  }
  if (!payload?.contract?.strike || !payload?.contract?.side || !payload?.tradePlan) {
    return { sent: false, skipped: true, reason: "Incomplete contract or trade plan." };
  }

  const key = [
    payload.symbol || "",
    payload.expiry || payload.contract.expiry || "",
    payload.contract.side,
    payload.contract.strike,
    payload.triggerCandleTs || "na",
  ].join(":");

  if (sentKeys.has(key)) {
    return { sent: false, skipped: true, duplicate: true };
  }

  const text = buildBuySignalMessage(payload);
  const res = await sendTelegramMessage(text);

  if (res?.sent) {
    if (sentKeys.size >= MAX_DEDUPE_ENTRIES) {
      const oldest = sentKeys.values().next().value;
      sentKeys.delete(oldest);
    }
    sentKeys.add(key);
  }

  return res;
}

function buildMockTradeMessage(trade) {
  const isCall = trade.side === "CE";
  const header = isCall
    ? "🧪 MOCK TRADE OPENED — BUY CALL (CE)"
    : "🧪 MOCK TRADE OPENED — BUY PUT (PE)";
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
 * Dispatches a Telegram alert whenever a mock trade is opened (breakout, momentum,
 * EMA directional signal, or manual mock trade). Deduplicates by trade.id.
 */
export async function sendMockTradeTelegramAction(trade) {
  if (!trade?.id || trade.status !== "OPEN") {
    return { sent: false, skipped: true, reason: "Not an open mock trade." };
  }
  if (!trade.strike || !trade.side || !Number.isFinite(Number(trade.entryPrice))) {
    return { sent: false, skipped: true, reason: "Incomplete mock trade payload." };
  }

  const key = `mock:${trade.id}`;
  if (sentKeys.has(key)) {
    return { sent: false, skipped: true, duplicate: true };
  }

  const text = buildMockTradeMessage(trade);
  const res = await sendTelegramMessage(text);

  if (res?.sent) {
    if (sentKeys.size >= MAX_DEDUPE_ENTRIES) {
      const oldest = sentKeys.values().next().value;
      sentKeys.delete(oldest);
    }
    sentKeys.add(key);
  }

  return res;
}
