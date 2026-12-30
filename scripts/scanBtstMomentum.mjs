// scripts/scanBtstMomentum.mjs
// ═══════════════════════════════════════════════════════════════════════════
// NIFTY 500 MOMENTUM & BREAKOUT SCANNER — SHOONYA ONLY (3:15 PM IST / EOD)
// ═══════════════════════════════════════════════════════════════════════════
// Strictly uses Shoonya EODChartData + live TPSeries intraday merge when
// today's daily bar isn't published yet. Rejects any non-Shoonya fallback.
//
// Ranks liquid Nifty 500 stocks into:
//   - STRICT: CLV >= 0.85, Vol >= 2.0x, Gain +2.5..6.5%, Fresh 20D High Breakout
//   - CORE:   CLV >= 0.80, Vol >= 1.5x, Gain +2.0..6.5%, Fresh 20D High Breakout
//   - WATCH:  Within 2.5% of 20D High, uptrend (Close > EMA20 > EMA50), strong close
//
// Usage:
//   npm run scan:btst
//   node --env-file-if-exists=.env scripts/scanBtstMomentum.mjs --refresh
//   node --env-file-if-exists=.env scripts/scanBtstMomentum.mjs --refresh --live
//   node --env-file-if-exists=.env scripts/scanBtstMomentum.mjs --limit=50 --json
// ═══════════════════════════════════════════════════════════════════════════

import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { NseIndia } from "../src/lib/server/nseClient.js";
import { getShoonyaCandlesAction } from "../src/app/actions/shoonyaCandles.js";
import { resolveUniverseInstrument } from "../src/engine/config/stocksUniverse.js";
import { sendTelegramMessage } from "../src/services/notification/telegramNotifier.js";
import { ema } from "../src/engine/indicators/ema.js";
import { rsi } from "../src/engine/indicators/rsi.js";
import { atr } from "../src/engine/indicators/atr.js";

const CACHE_DIR = path.join(process.cwd(), "data", "cache", "btst-shoonya");

function parseArgs(argv) {
  const opts = {
    days: 140,
    concurrency: 4,
    limit: 0,
    refresh: false,
    live: true, // merge today's Shoonya TPSeries intraday session if EOD lags
    telegram: false,
    json: false,
    minPrice: 100,
    minTurnoverCr: 25,
    top: 15,
    symbols: null,
  };
  for (const arg of argv) {
    if (arg === "--refresh") opts.refresh = true;
    else if (arg === "--no-live") opts.live = false;
    else if (arg === "--live") opts.live = true;
    else if (arg === "--telegram") opts.telegram = true;
    else if (arg === "--json") opts.json = true;
    else if (arg.startsWith("--top=")) opts.top = Math.max(1, Number(arg.slice(6)));
    else if (arg.startsWith("--limit=")) opts.limit = Math.max(0, Number(arg.slice(8)));
    else if (arg.startsWith("--min-price=")) opts.minPrice = Math.max(0, Number(arg.slice(12)));
    else if (arg.startsWith("--min-turnover=")) opts.minTurnoverCr = Math.max(0, Number(arg.slice(15)));
    else if (arg.startsWith("--concurrency=")) opts.concurrency = Math.max(1, Number(arg.slice(14)));
    else if (arg.startsWith("--symbols=")) {
      opts.symbols = arg
        .slice(10)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    }
  }
  return opts;
}

function parseCsvLine(line) {
  const fields = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === "," && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function getIstDateStr(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function resolveScannerInstrumentKey(symbol) {
  try {
    const resolved = resolveUniverseInstrument(symbol, { exchange: "NSE" });
    if (resolved?.instrumentKey) return resolved.instrumentKey;
  } catch {
    // Fall back to symbol key
  }
  return `NSE_EQ|${symbol}`;
}

async function fetchNifty500Symbols(refresh = false) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const cacheFile = path.join(CACHE_DIR, "_nifty500_symbols.json");

  if (!refresh) {
    try {
      const stat = await fs.stat(cacheFile);
      if ((Date.now() - stat.mtimeMs) / 3_600_000 < 72) {
        return JSON.parse(await fs.readFile(cacheFile, "utf8"));
      }
    } catch {
      // miss
    }
  }

  try {
    const res = await fetch("https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv", {
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (res.ok) {
      const text = await res.text();
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 1) {
        const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
        const symbolIdx = headers.indexOf("symbol");
        const industryIdx = headers.indexOf("industry");
        if (symbolIdx !== -1) {
          const parsed = [];
          for (let i = 1; i < lines.length; i++) {
            const cols = parseCsvLine(lines[i]);
            const symbol = cols[symbolIdx]?.trim().toUpperCase();
            if (symbol && !symbol.includes(" ")) {
              parsed.push({ symbol, industry: industryIdx !== -1 ? cols[industryIdx] || "" : "" });
            }
          }
          if (parsed.length > 0) {
            await fs.writeFile(cacheFile, JSON.stringify(parsed, null, 2));
            return parsed;
          }
        }
      }
    }
  } catch {
    // fallback to NseIndia
  }

  const nse = new NseIndia();
  const payload = await nse.getEquityStockIndices("NIFTY 500");
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const symbols = rows
    .filter((row) => row?.symbol && row.symbol !== "NIFTY 500" && !row.symbol.includes(" "))
    .map((row) => ({ symbol: row.symbol.trim().toUpperCase(), industry: "" }));

  if (symbols.length === 0) throw new Error("Could not fetch Nifty 500 constituents.");
  await fs.writeFile(cacheFile, JSON.stringify(symbols, null, 2));
  return symbols;
}

function buildLatestSessionDailyCandle(rows = []) {
  const parsed = rows
    .map((row) => ({
      time: row[0],
      ts: Date.parse(row[0]),
      date: getIstDateStr(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Math.max(0, Number(row[5] || 0)),
    }))
    .filter((c) => c.date && Number.isFinite(c.ts) && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.ts - b.ts);

  if (parsed.length === 0) return null;
  const latestDate = parsed.at(-1).date;
  const session = parsed.filter((c) => c.date === latestDate);
  if (session.length === 0) return null;

  return {
    date: latestDate,
    open: session[0].open,
    high: Math.max(...session.map((c) => c.high)),
    low: Math.min(...session.map((c) => c.low)),
    close: session.at(-1).close,
    volume: session.reduce((sum, c) => sum + c.volume, 0),
    isIntradayMerged: true,
  };
}

function normalizeShoonyaRows(rawRows = []) {
  const byDate = new Map();
  for (const row of rawRows) {
    const date = getIstDateStr(row[0]);
    if (!date) continue;
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Math.max(0, Number(row[5] || 0));
    if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
    byDate.set(date, { date, open, high, low, close, volume });
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchShoonyaDailyCandles({ instrumentKey, cacheName, fromDate, toDate, refresh, mergeLive }) {
  const cacheFile = path.join(CACHE_DIR, `${cacheName}.json`);
  let candles = null;

  if (!refresh) {
    try {
      const stat = await fs.stat(cacheFile);
      if ((Date.now() - stat.mtimeMs) / 3_600_000 < 12) {
        candles = JSON.parse(await fs.readFile(cacheFile, "utf8"));
      }
    } catch {
      // cache miss
    }
  }

  if (!candles) {
    const res = await getShoonyaCandlesAction({
      type: "historical",
      instrumentKey,
      interval: "days",
      fromDate,
      toDate,
    });

    // Strictly Shoonya only: reject Upstox/Yahoo fallback responses
    if (res?.source !== "shoonya") {
      throw new Error(`Non-Shoonya source returned (${res?.source || "none"}) — skipped per Shoonya-only mode`);
    }

    candles = normalizeShoonyaRows(res?.data?.candles ?? []);
    if (candles.length === 0) {
      throw new Error("Shoonya returned 0 daily candles");
    }

    await fs.writeFile(cacheFile, JSON.stringify(candles));
  }

  // Merge today's Shoonya TPSeries intraday session candle if EOD hasn't published it yet
  const todayIst = getIstDateStr(new Date());
  const latestDate = candles.at(-1)?.date;
  if (mergeLive && latestDate && todayIst && latestDate < todayIst) {
    try {
      const intraRes = await getShoonyaCandlesAction({
        type: "intraday",
        instrumentKey,
        interval: "minutes",
        apiInterval: 5,
      });
      if (intraRes?.source === "shoonya") {
        const liveCandle = buildLatestSessionDailyCandle(intraRes?.data?.candles ?? []);
        if (liveCandle && liveCandle.date > latestDate) {
          candles = [...candles, liveCandle];
        }
      }
    } catch {
      // Keep EOD candles if intraday bar is unavailable (e.g., holiday/after-hours)
    }
  }

  return candles;
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function loop() {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => loop()));
  return results;
}

function evaluateLatest(symbol, industry, candles, niftyRet20dPct, opts) {
  if (candles.length < 55) return null;
  const i = candles.length - 1;
  const c = candles[i];
  const prev = candles[i - 1];
  if (c.close < opts.minPrice || c.volume <= 0 || prev.close <= 0) return null;

  let sumVol = 0;
  let sumTurnover = 0;
  let priorHigh20 = 0;
  for (let j = i - 20; j < i; j++) {
    sumVol += candles[j].volume;
    sumTurnover += candles[j].close * candles[j].volume;
    if (candles[j].high > priorHigh20) priorHigh20 = candles[j].high;
  }
  const avgVol20 = sumVol / 20;
  const avgTurnoverCr = sumTurnover / 20 / 1e7;
  if (avgVol20 <= 0 || avgTurnoverCr < opts.minTurnoverCr) return null;

  const closes = candles.map((x) => x.close);
  const ema20Arr = ema(closes, 20);
  const ema50Arr = ema(closes, 50);
  const rsi14Arr = rsi(closes, 14);
  const atr14Arr = atr(candles, 14);

  const e20 = ema20Arr[i];
  const e50 = ema50Arr[i];
  const r14 = rsi14Arr[i];
  const a14 = atr14Arr[i];
  if (e20 == null || e50 == null || r14 == null) return null;

  const trendOk = c.close > e20 && e20 > e50;
  if (!trendOk) return null;

  const range = c.high - c.low;
  const clv = range > 0 ? (c.close - c.low) / range : 0.5;
  const dayGainPct = ((c.close - prev.close) / prev.close) * 100;
  const relVol = c.volume / avgVol20;
  const distTo20hPct = ((c.close - priorHigh20) / priorHigh20) * 100;
  const isBreakout20d = c.close > priorHigh20;
  const stockRet20dPct = ((c.close - candles[i - 20].close) / candles[i - 20].close) * 100;
  const rs20d = stockRet20dPct - niftyRet20dPct;

  let tier = null;
  if (isBreakout20d && clv >= 0.85 && relVol >= 2.0 && dayGainPct >= 2.5 && dayGainPct <= 6.5 && r14 >= 58 && r14 <= 78) {
    tier = "STRICT";
  } else if (isBreakout20d && clv >= 0.8 && relVol >= 1.5 && dayGainPct >= 2.0 && dayGainPct <= 6.5 && r14 >= 55 && r14 <= 80) {
    tier = "CORE";
  } else if (distTo20hPct >= -2.5 && clv >= 0.7 && relVol >= 1.1 && dayGainPct >= 0.5 && dayGainPct <= 6.5 && r14 >= 52 && r14 <= 78) {
    tier = "WATCH";
  }

  if (!tier) return null;

  const score =
    (tier === "STRICT" ? 30 : tier === "CORE" ? 20 : 0) +
    clv * 30 +
    Math.min(relVol, 4) * 10 +
    Math.max(0, Math.min(rs20d, 20)) * 1.2 +
    (isBreakout20d ? 10 : Math.max(0, 5 + distTo20hPct * 2));

  const slPrice = a14 != null ? c.close - 1.5 * a14 : c.close * 0.96;

  return {
    symbol,
    industry,
    date: c.date,
    liveMerged: Boolean(c.isIntradayMerged),
    tier,
    score: Number(score.toFixed(1)),
    close: Number(c.close.toFixed(2)),
    dayGainPct: Number(dayGainPct.toFixed(2)),
    clv: Number(clv.toFixed(2)),
    relVol: Number(relVol.toFixed(2)),
    priorHigh20: Number(priorHigh20.toFixed(2)),
    distTo20hPct: Number(distTo20hPct.toFixed(2)),
    rsi14: Number(r14.toFixed(1)),
    rs20d: Number(rs20d.toFixed(1)),
    avgTurnoverCr: Number(avgTurnoverCr.toFixed(0)),
    suggestedSl: Number(slPrice.toFixed(2)),
  };
}

export function formatBtstTelegramText(payload) {
  const { asOfDate, nifty, scanned, failed, strict = [], core = [], watch = [] } = payload;
  const regimeIcon = nifty.aboveEma20 ? "🟢 RISK-ON" : "🔴 CAUTION (Below 20EMA)";
  const sign = nifty.dayGainPct >= 0 ? "+" : "";
  const lines = [
    `🚀 3:15 PM NIFTY 500 BTST SCAN [SHOONYA]`,
    `Date: ${asOfDate || "N/A"} | Scanned: ${scanned} (${failed} skipped)`,
    `Nifty 50: ${nifty.close?.toFixed(2) ?? "N/A"} vs EMA20 ${nifty.ema20?.toFixed(2) ?? "N/A"} (${sign}${nifty.dayGainPct?.toFixed(2) ?? "0.00"}%)`,
    `Regime: ${regimeIcon}`,
    "",
  ];

  const fmtLine = (r) =>
    `• ${r.symbol}: ₹${r.close.toFixed(2)} (${r.dayGainPct >= 0 ? "+" : ""}${r.dayGainPct.toFixed(2)}%) | CLV ${r.clv.toFixed(2)} | Vol ${r.relVol.toFixed(2)}x | 20H ${r.distTo20hPct >= 0 ? "+" : ""}${r.distTo20hPct.toFixed(1)}% | SL ₹${r.suggestedSl.toFixed(2)}`;

  if (strict.length > 0) {
    lines.push(`🟢 STRICT BREAKOUTS (${strict.length}):`);
    strict.slice(0, 8).forEach((r) => lines.push(fmtLine(r)));
  } else {
    lines.push("🟢 STRICT BREAKOUTS: None");
  }

  lines.push("");
  if (core.length > 0) {
    lines.push(`⚡ CORE BREAKOUTS (${core.length}):`);
    core.slice(0, 8).forEach((r) => lines.push(fmtLine(r)));
  } else {
    lines.push("⚡ CORE BREAKOUTS: None");
  }

  if (strict.length === 0 && core.length === 0 && watch.length > 0) {
    lines.push("");
    lines.push(`👀 NEAR-BREAKOUT WATCH (${Math.min(watch.length, 5)}):`);
    watch.slice(0, 5).forEach((r) => lines.push(fmtLine(r)));
  }

  if (!nifty.aboveEma20) {
    lines.push("");
    lines.push("⚠️ Note: Nifty below 20EMA — reduce size or skip BTST.");
  }

  return lines.join("\n");
}

export async function runBtstScan(overrides = {}) {
  const opts = { ...parseArgs([]), ...overrides };

  if (!process.env.SHOONYA_UID?.trim() || !process.env.SHOONYA_ACCESS_TOKEN?.trim()) {
    throw new Error("SHOONYA_UID and SHOONYA_ACCESS_TOKEN must be set in .env (Shoonya-only mode).");
  }

  const now = new Date();
  const toDate = now.toISOString().slice(0, 10);
  const fromDate = new Date(now.getTime() - opts.days * 86_400_000).toISOString().slice(0, 10);

  let universe = opts.symbols?.length
    ? opts.symbols.map((symbol) => ({ symbol, industry: "" }))
    : await fetchNifty500Symbols(opts.refresh);
  if (opts.limit > 0) universe = universe.slice(0, opts.limit);

  // Verify Shoonya connectivity & fetch Nifty 50 regime first
  const niftyCandles = await fetchShoonyaDailyCandles({
    instrumentKey: "NSE_INDEX|Nifty 50",
    cacheName: "_NIFTY50",
    fromDate,
    toDate,
    refresh: opts.refresh,
    mergeLive: opts.live,
  });

  const nCloses = niftyCandles.map((c) => c.close);
  const nEma20 = ema(nCloses, 20);
  const nLast = niftyCandles.at(-1);
  const nPrev = niftyCandles.at(-2);
  const nPrev20 = niftyCandles.at(-21);
  const nLastEma20 = nEma20.at(-1);
  const niftyAboveEma20 = nLast && nLastEma20 != null ? nLast.close > nLastEma20 : false;
  const niftyDayGainPct = nLast && nPrev ? ((nLast.close - nPrev.close) / nPrev.close) * 100 : 0;
  const niftyRet20dPct = nLast && nPrev20 ? ((nLast.close - nPrev20.close) / nPrev20.close) * 100 : 0;

  if (!opts.json && !opts.silent) {
    console.log(`\nConnected to Shoonya ✅ | Nifty 50 latest bar: ${nLast?.date}${nLast?.isIntradayMerged ? " (LIVE TPSeries)" : " (EOD)"}`);
    console.log(`Scanning ${universe.length} stocks via Shoonya only (concurrency: ${opts.concurrency})...\n`);
  }

  const hits = [];
  let loaded = 0;
  let failed = 0;
  let liveMergedCount = 0;

  await runWithConcurrency(universe, opts.concurrency, async ({ symbol, industry }) => {
    try {
      const instrumentKey = resolveScannerInstrumentKey(symbol);
      const candles = await fetchShoonyaDailyCandles({
        instrumentKey,
        cacheName: symbol.replace(/[^A-Z0-9_-]/g, "_"),
        fromDate,
        toDate,
        refresh: opts.refresh,
        mergeLive: opts.live,
      });
      loaded++;
      if (candles.at(-1)?.isIntradayMerged) liveMergedCount++;
      const row = evaluateLatest(symbol, industry, candles, niftyRet20dPct, opts);
      if (row) hits.push(row);
    } catch {
      failed++;
    }
    if (!opts.json && !opts.silent && (loaded + failed) % 50 === 0) {
      console.log(`  Progress: ${loaded + failed}/${universe.length} (ok: ${loaded}, skipped/failed: ${failed})`);
    }
  });

  hits.sort((a, b) => b.score - a.score);
  const strict = hits.filter((h) => h.tier === "STRICT");
  const core = hits.filter((h) => h.tier === "CORE");
  const watch = hits.filter((h) => h.tier === "WATCH").slice(0, opts.top);

  const payload = {
    source: "shoonya",
    asOfDate: nLast?.date ?? null,
    liveMergedCount,
    universeSize: universe.length,
    nifty: {
      close: nLast?.close ?? null,
      ema20: nLastEma20 != null ? Number(nLastEma20.toFixed(2)) : null,
      aboveEma20: niftyAboveEma20,
      dayGainPct: Number(niftyDayGainPct.toFixed(2)),
    },
    scanned: loaded,
    failed,
    strict,
    core,
    watch,
  };

  let telegramSent = false;
  if (opts.telegram) {
    const tgRes = await sendTelegramMessage(formatBtstTelegramText(payload));
    telegramSent = Boolean(tgRes?.sent);
  }

  return { ...payload, telegramText: formatBtstTelegramText(payload), telegramSent };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const payload = await runBtstScan(opts);
  const { asOfDate, liveMergedCount, universeSize, nifty, scanned, failed, strict, core, watch, telegramSent } = payload;

  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log("\n===============================================================================");
  console.log(`  🚀 NIFTY 500 MOMENTUM & BREAKOUT SCANNER [SHOONYA ONLY] (As of ${asOfDate ?? "N/A"})`);
  console.log(`  Scanned: ${scanned}/${universeSize} (${failed} skipped) | Live intraday merged: ${liveMergedCount}`);
  console.log(
    `  Nifty 50 Regime: ${nifty.close?.toFixed(2)} vs EMA20 ${nifty.ema20?.toFixed(2)} ` +
      `(${nifty.dayGainPct >= 0 ? "+" : ""}${nifty.dayGainPct.toFixed(2)}%) → ` +
      (nifty.aboveEma20 ? "🟢 RISK-ON (Above 20EMA)" : "🔴 CAUTION (Below 20EMA — reduce size / skip BTST)")
  );
  console.log("===============================================================================\n");

  const toRow = (r) => ({
    Symbol: r.symbol,
    Tier: r.tier,
    Score: r.score,
    Close: `₹${r.close.toFixed(2)}`,
    "Day%": `${r.dayGainPct >= 0 ? "+" : ""}${r.dayGainPct.toFixed(2)}%`,
    CLV: r.clv.toFixed(2),
    Vol: `${r.relVol.toFixed(2)}x`,
    "20D High": `₹${r.priorHigh20.toFixed(2)}`,
    "vs20H": `${r.distTo20hPct >= 0 ? "+" : ""}${r.distTo20hPct.toFixed(1)}%`,
    RSI: r.rsi14,
    "RS20D": `${r.rs20d >= 0 ? "+" : ""}${r.rs20d.toFixed(1)}%`,
    "Turn(Cr)": r.avgTurnoverCr,
    "ATR SL": `₹${r.suggestedSl.toFixed(2)}`,
    Bar: r.liveMerged ? "LIVE" : "EOD",
  });

  if (strict.length > 0) {
    console.log(`🟢 STRICT BREAKOUTS (${strict.length}) — CLV>=0.85, Vol>=2x, Fresh 20D High:`);
    console.table(strict.map(toRow));
  } else {
    console.log("🟢 STRICT BREAKOUTS (0): None on this session.");
  }

  if (core.length > 0) {
    console.log(`\n⚡ CORE BREAKOUTS (${core.length}) — CLV>=0.80, Vol>=1.5x, Fresh 20D High:`);
    console.table(core.map(toRow));
  } else {
    console.log("\n⚡ CORE BREAKOUTS (0): None on this session.");
  }

  if (watch.length > 0) {
    console.log(`\n👀 NEAR-BREAKOUT MOMENTUM WATCHLIST (Top ${watch.length}, within 2.5% of 20D High):`);
    console.table(watch.map(toRow));
  } else {
    console.log("\n👀 NEAR-BREAKOUT MOMENTUM WATCHLIST (0): None on this session.");
  }

  if (opts.telegram) {
    console.log(
      telegramSent
        ? "✔ Telegram BTST alert dispatched successfully!"
        : "ℹ Telegram dispatch skipped or credentials missing (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID)."
    );
  }

  console.log("\nCache lives in data/cache/btst-shoonya/ (gitignored).\n");
}

const isDirectRun = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main().catch((err) => {
    console.error(`\n✖ Shoonya BTST scanner failed: ${err.message}`);
    process.exitCode = 1;
  });
}
