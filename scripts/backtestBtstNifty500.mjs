// scripts/backtestBtstNifty500.mjs
// ═══════════════════════════════════════════════════════════════════════════
// HISTORICAL BACKTEST: 3:15 PM IST NIFTY 500 BTST MOMENTUM STRATEGIES
// ═══════════════════════════════════════════════════════════════════════════
// Uses daily OHLCV candles (Yahoo Finance v4) with local disk caching in
// data/cache/btst-daily/ so parameter re-runs are instant.
//
// Usage:
//   node scripts/backtestBtstNifty500.mjs
//   node scripts/backtestBtstNifty500.mjs --days=500 --limit=500
//   node scripts/backtestBtstNifty500.mjs --days=365 --limit=150 --refresh
//   node scripts/backtestBtstNifty500.mjs --json
// ═══════════════════════════════════════════════════════════════════════════

import fs from "node:fs/promises";
import path from "node:path";
import YahooFinance from "yahoo-finance2";
import { NseIndia } from "../src/lib/server/nseClient.js";
import { ema } from "../src/engine/indicators/ema.js";
import { rsi } from "../src/engine/indicators/rsi.js";
import { calculateTransactionCosts, applySlippage } from "../src/engine/backtest/costs.js";

const CACHE_DIR = path.join(process.cwd(), "data", "cache", "btst-daily");

// Realistic Indian CNC (Delivery) BTST cost model for a discount broker (e.g. Zerodha)
const CNC_COST_CONFIG = Object.freeze({
  slippageBps: 5, // 0.05% each side
  positionSizeRs: 50_000,
  costs: {
    brokerageRate: 0,
    brokerageMaxPerOrder: 0,
    sttBuyRate: 0.001, // 0.1% on delivery buy
    sttSellRate: 0.001, // 0.1% on delivery sell
    exchangeRate: 0.0000297, // NSE EQ 0.00297%
    sebiRate: 0.000001, // ₹10 / Cr
    gstRate: 0.18,
    stampDutyBuyRate: 0.00015, // 0.015% on delivery buy
    fixedPerOrder: 0,
  },
  dpChargeSellRs: 15.93, // CDSL DP charge on sell (~₹13.5 + 18% GST)
});

function parseArgs(argv) {
  const opts = {
    days: 730, // ~2 years of history
    limit: 500,
    concurrency: 6,
    refresh: false,
    json: false,
    minPrice: 100,
    minTurnoverCr: 25,
    topN: 3,
    targetPct: 2.0,
    stopPct: 1.5,
  };

  for (const arg of argv) {
    if (arg === "--refresh") opts.refresh = true;
    else if (arg === "--json") opts.json = true;
    else if (arg.startsWith("--days=")) opts.days = Math.max(120, Number(arg.slice(7)));
    else if (arg.startsWith("--limit=")) opts.limit = Math.max(1, Number(arg.slice(8)));
    else if (arg.startsWith("--concurrency=")) opts.concurrency = Math.max(1, Number(arg.slice(14)));
    else if (arg.startsWith("--min-price=")) opts.minPrice = Math.max(0, Number(arg.slice(12)));
    else if (arg.startsWith("--min-turnover=")) opts.minTurnoverCr = Math.max(0, Number(arg.slice(15)));
    else if (arg.startsWith("--top=")) opts.topN = Math.max(1, Number(arg.slice(6)));
    else if (arg.startsWith("--target=")) opts.targetPct = Math.max(0.5, Number(arg.slice(9)));
    else if (arg.startsWith("--stop=")) opts.stopPct = Math.max(0.5, Number(arg.slice(7)));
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

async function fetchNifty500Symbols(refresh = false) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const cacheFile = path.join(CACHE_DIR, "_nifty500_symbols.json");

  if (!refresh) {
    try {
      const stat = await fs.stat(cacheFile);
      const ageHours = (Date.now() - stat.mtimeMs) / 3_600_000;
      if (ageHours < 72) {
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
              parsed.push({
                symbol,
                industry: industryIdx !== -1 ? cols[industryIdx] || "" : "",
              });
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
    // fallback below
  }

  const nse = new NseIndia();
  const payload = await nse.getEquityStockIndices("NIFTY 500");
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const symbols = rows
    .filter((row) => row?.symbol && row.symbol !== "NIFTY 500" && !row.symbol.includes(" "))
    .map((row) => ({ symbol: row.symbol.trim().toUpperCase(), industry: "" }));

  if (symbols.length === 0) {
    throw new Error("Could not fetch Nifty 500 constituents.");
  }

  await fs.writeFile(cacheFile, JSON.stringify(symbols, null, 2));
  return symbols;
}

function getDateKey(dateValue) {
  const d = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

const yahoo = new YahooFinance({ suppressNotices: ["ripHistorical", "yahooSurvey"] });

async function fetchDailyCandles(yahooSymbol, { period1, period2, cacheName, refresh }) {
  const cacheFile = path.join(CACHE_DIR, `${cacheName}.json`);
  if (!refresh) {
    try {
      const stat = await fs.stat(cacheFile);
      const ageHours = (Date.now() - stat.mtimeMs) / 3_600_000;
      if (ageHours < 18) {
        return JSON.parse(await fs.readFile(cacheFile, "utf8"));
      }
    } catch {
      // miss
    }
  }

  const res = await yahoo.chart(yahooSymbol, {
    period1,
    period2,
    interval: "1d",
  });

  const quotes = Array.isArray(res?.quotes) ? res.quotes : [];
  const byDate = new Map();
  for (const q of quotes) {
    const dateKey = getDateKey(q.date);
    if (!dateKey) continue;
    const open = Number(q.open);
    const high = Number(q.high);
    const low = Number(q.low);
    const close = Number(q.close);
    const volume = Math.max(0, Number(q.volume || 0));
    if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
    byDate.set(dateKey, { date: dateKey, open, high, low, close, volume });
  }

  const candles = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  await fs.writeFile(cacheFile, JSON.stringify(candles));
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

/**
 * Computes round-trip net return % for a BTST delivery trade.
 */
function calcNetReturnPct(rawEntry, rawExit) {
  const entry = applySlippage(rawEntry, "BUY", CNC_COST_CONFIG.slippageBps);
  const exit = applySlippage(rawExit, "SELL", CNC_COST_CONFIG.slippageBps);
  const qty = Math.max(1, Math.floor(CNC_COST_CONFIG.positionSizeRs / entry));
  const buyCost = calculateTransactionCosts({ side: "BUY", price: entry, quantity: qty }, CNC_COST_CONFIG.costs);
  const sellCost = calculateTransactionCosts({ side: "SELL", price: exit, quantity: qty }, CNC_COST_CONFIG.costs);
  const grossPnl = (exit - entry) * qty;
  const totalCosts = buyCost.total + sellCost.total + CNC_COST_CONFIG.dpChargeSellRs;
  const netPnl = grossPnl - totalCosts;
  const invested = entry * qty;
  return {
    grossPct: ((rawExit - rawEntry) / rawEntry) * 100,
    netPct: (netPnl / invested) * 100,
    costPct: (totalCosts / invested) * 100,
  };
}

function buildNiftyRegimeMap(niftyCandles) {
  const closes = niftyCandles.map((c) => c.close);
  const ema20 = ema(closes, 20);
  const map = new Map();
  for (let i = 0; i < niftyCandles.length; i++) {
    const c = niftyCandles[i];
    const prev = i > 0 ? niftyCandles[i - 1] : null;
    const prev20 = i >= 20 ? niftyCandles[i - 20] : null;
    map.set(c.date, {
      close: c.close,
      ema20: ema20[i],
      aboveEma20: ema20[i] != null && c.close > ema20[i],
      dayGainPct: prev ? ((c.close - prev.close) / prev.close) * 100 : 0,
      ret20dPct: prev20 ? ((c.close - prev20.close) / prev20.close) * 100 : 0,
    });
  }
  return map;
}

/**
 * Generates candidate feature rows for every bar t >= 55 where bar t+1 exists.
 * Strictly zero lookahead for all features.
 */
function extractFeatures(symbol, candles, niftyMap) {
  if (candles.length < 60) return [];
  const closes = candles.map((c) => c.close);
  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const rsi14 = rsi(closes, 14);
  const rows = [];

  for (let i = 50; i < candles.length - 1; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    const next = candles[i + 1];
    if (c.volume <= 0 || prev.close <= 0) continue;

    // Prior 20-day stats (strictly i-20 .. i-1)
    let sumVol = 0;
    let sumTurnover = 0;
    let priorHigh20 = 0;
    for (let j = i - 20; j < i; j++) {
      sumVol += candles[j].volume;
      sumTurnover += candles[j].close * candles[j].volume;
      if (candles[j].high > priorHigh20) priorHigh20 = candles[j].high;
    }
    const avgVol20 = sumVol / 20;
    const avgTurnoverCr = sumTurnover / 20 / 1e7; // ₹ Crores
    if (avgVol20 <= 0) continue;

    const range = c.high - c.low;
    const clv = range > 0 ? (c.close - c.low) / range : 0.5;
    const dayGainPct = ((c.close - prev.close) / prev.close) * 100;
    const relVol = c.volume / avgVol20;
    const stockRet20dPct = ((c.close - candles[i - 20].close) / candles[i - 20].close) * 100;
    const regime = niftyMap.get(c.date);
    const rs20d = regime ? stockRet20dPct - regime.ret20dPct : 0;

    // Composite ranking score (strictly from day t data)
    const breakoutBonus = c.close > priorHigh20 ? 15 : 0;
    const score =
      clv * 35 +
      Math.min(relVol, 4) * 10 +
      Math.max(0, Math.min(rs20d, 20)) * 1.2 +
      breakoutBonus;

    rows.push({
      symbol,
      date: c.date,
      nextDate: next.date,
      close: c.close,
      ema20: ema20[i],
      ema50: ema50[i],
      rsi14: rsi14[i],
      avgTurnoverCr,
      priorHigh20,
      isBreakout20d: c.close > priorHigh20,
      clv,
      dayGainPct,
      relVol,
      rs20d,
      score,
      niftyAboveEma20: regime?.aboveEma20 ?? false,
      niftyDayGainPct: regime?.dayGainPct ?? 0,
      // Outcomes (day t+1)
      nextOpen: next.open,
      nextHigh: next.high,
      nextLow: next.low,
      nextClose: next.close,
      openGapPct: ((next.open - c.close) / c.close) * 100,
      highPct: ((next.high - c.close) / c.close) * 100,
      lowPct: ((next.low - c.close) / c.close) * 100,
      closePct: ((next.close - c.close) / c.close) * 100,
    });
  }

  return rows;
}

function simulateTargetStopExit(row, targetPct, stopPct) {
  const entry = row.close;
  const targetPrice = entry * (1 + targetPct / 100);
  const stopPrice = entry * (1 - stopPct / 100);

  // If opened above target, exit at open
  if (row.nextOpen >= targetPrice) return row.nextOpen;
  // If opened below stop, exit at open (overnight gap down)
  if (row.nextOpen <= stopPrice) return row.nextOpen;
  // Conservative: STOP_FIRST if both hit intraday
  if (row.nextLow <= stopPrice) return stopPrice;
  if (row.nextHigh >= targetPrice) return targetPrice;
  // Otherwise exit at next day's close
  return row.nextClose;
}

function summarize(name, trades, opts) {
  if (trades.length === 0) {
    return { name, count: 0 };
  }

  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const median = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  const openGaps = trades.map((t) => t.openGapPct);
  const highs = trades.map((t) => t.highPct);
  const lows = trades.map((t) => t.lowPct);
  const closes = trades.map((t) => t.closePct);

  const openRes = trades.map((t) => calcNetReturnPct(t.close, t.nextOpen));
  const closeRes = trades.map((t) => calcNetReturnPct(t.close, t.nextClose));
  const tslRes = trades.map((t) => {
    const exit = simulateTargetStopExit(t, opts.targetPct, opts.stopPct);
    return calcNetReturnPct(t.close, exit);
  });

  const stats = (results) => {
    const nets = results.map((r) => r.netPct);
    const grosses = results.map((r) => r.grossPct);
    const wins = nets.filter((v) => v > 0);
    const losses = nets.filter((v) => v <= 0);
    const sumWin = wins.reduce((a, b) => a + b, 0);
    const sumLoss = Math.abs(losses.reduce((a, b) => a + b, 0));
    return {
      winRateNetPct: (wins.length / nets.length) * 100,
      avgGrossPct: avg(grosses),
      avgNetPct: avg(nets),
      profitFactor: sumLoss > 0 ? sumWin / sumLoss : sumWin > 0 ? Infinity : 0,
      worstNetPct: Math.min(...nets),
      bestNetPct: Math.max(...nets),
    };
  };

  // Top-N daily portfolio simulation (max N equal-weighted trades per day)
  const byDate = new Map();
  for (const t of trades) {
    if (!byDate.has(t.date)) byDate.set(t.date, []);
    byDate.get(t.date).push(t);
  }
  const uniqueDates = Array.from(byDate.keys()).sort();
  let equity = 100;
  let peak = 100;
  let maxDrawdownPct = 0;
  let topNTradeCount = 0;
  const topNTslNets = [];

  for (const d of uniqueDates) {
    const picked = byDate.get(d).sort((a, b) => b.score - a.score).slice(0, opts.topN);
    let dayRet = 0;
    for (const p of picked) {
      const exit = simulateTargetStopExit(p, opts.targetPct, opts.stopPct);
      const { netPct } = calcNetReturnPct(p.close, exit);
      topNTslNets.push(netPct);
      dayRet += netPct / opts.topN; // allocate 1/topN of capital per slot
      topNTradeCount++;
    }
    equity *= 1 + dayRet / 100;
    if (equity > peak) peak = equity;
    const dd = ((equity - peak) / peak) * 100;
    if (dd < maxDrawdownPct) maxDrawdownPct = dd;
  }

  return {
    name,
    count: trades.length,
    tradingDaysWithSignal: uniqueDates.length,
    avgSignalsPerActiveDay: trades.length / uniqueDates.length,
    avgOpenGapPct: avg(openGaps),
    medianOpenGapPct: median(openGaps),
    avgHighMfePct: avg(highs),
    avgLowMaePct: avg(lows),
    avgClosePct: avg(closes),
    pctHitTargetNextDay: (highs.filter((h) => h >= opts.targetPct).length / highs.length) * 100,
    exitOpen: stats(openRes),
    exitClose: stats(closeRes),
    exitTargetStop: stats(tslRes),
    portfolioTopN: {
      topN: opts.topN,
      trades: topNTradeCount,
      cumulativeReturnPct: equity - 100,
      maxDrawdownPct,
      avgNetPerTradePct: avg(topNTslNets),
      winRateNetPct: (topNTslNets.filter((v) => v > 0).length / topNTslNets.length) * 100,
    },
  };
}

function fmt(n, digits = 2) {
  if (!Number.isFinite(n)) return n === Infinity ? "∞" : "N/A";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(digits)}%`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const now = new Date();
  const period2 = now.toISOString().slice(0, 10);
  const period1 = new Date(now.getTime() - opts.days * 86_400_000).toISOString().slice(0, 10);

  if (!opts.json) {
    console.log("\n===============================================================================");
    console.log(`  📊 NIFTY 500 BTST (3:15 PM -> Next Day) HISTORICAL BACKTEST`);
    console.log(`  Period: ${period1} -> ${period2} (${opts.days}d) | Limit: ${opts.limit} stocks`);
    console.log(`  Liquidity: Price >= ₹${opts.minPrice}, 20D Avg Turnover >= ₹${opts.minTurnoverCr} Cr`);
    console.log(`  Exit T/SL: +${opts.targetPct}% / -${opts.stopPct}% (STOP_FIRST) | Costs: CNC + 5bps slip/side`);
    console.log("===============================================================================\n");
  }

  const allSymbols = await fetchNifty500Symbols(opts.refresh);
  const symbols = allSymbols.slice(0, opts.limit);
  if (!opts.json) console.log(`Fetched ${allSymbols.length} Nifty 500 symbols. Downloading daily data for ${symbols.length}...`);

  const niftyCandles = await fetchDailyCandles("^NSEI", {
    period1,
    period2,
    cacheName: "_NIFTY50",
    refresh: opts.refresh,
  });
  const niftyMap = buildNiftyRegimeMap(niftyCandles);
  if (!opts.json) console.log(`Loaded Nifty 50 index: ${niftyCandles.length} candles (${niftyCandles[0]?.date} -> ${niftyCandles.at(-1)?.date})`);

  let loaded = 0;
  let failed = 0;
  const allRows = [];

  await runWithConcurrency(symbols, opts.concurrency, async ({ symbol }) => {
    try {
      const candles = await fetchDailyCandles(`${symbol}.NS`, {
        period1,
        period2,
        cacheName: symbol.replace(/[^A-Z0-9_-]/g, "_"),
        refresh: opts.refresh,
      });
      const features = extractFeatures(symbol, candles, niftyMap);
      for (const f of features) allRows.push(f);
      loaded++;
    } catch {
      failed++;
    }
    if (!opts.json && (loaded + failed) % 50 === 0) {
      process.stdout.write(`  Progress: ${loaded + failed}/${symbols.length} (ok: ${loaded}, failed: ${failed})\n`);
    }
  });

  if (!opts.json) {
    console.log(`\n✔ Loaded ${loaded} stocks (${failed} failed). Total stock-day bars: ${allRows.length.toLocaleString()}\n`);
  }

  const liquid = (r) => r.close >= opts.minPrice && r.avgTurnoverCr >= opts.minTurnoverCr;
  const trendOk = (r) => r.ema20 != null && r.ema50 != null && r.close > r.ema20 && r.ema20 > r.ema50;
  const rsiOk = (r, lo, hi) => r.rsi14 != null && r.rsi14 >= lo && r.rsi14 <= hi;

  const strategies = [
    {
      name: "0. Baseline (Trend + +2..6% gain)",
      filter: (r) => liquid(r) && trendOk(r) && r.dayGainPct >= 2 && r.dayGainPct <= 6,
    },
    {
      name: "A. Core BTST + Nifty>20EMA",
      filter: (r) =>
        liquid(r) &&
        trendOk(r) &&
        r.niftyAboveEma20 &&
        r.clv >= 0.8 &&
        r.dayGainPct >= 2 &&
        r.dayGainPct <= 6 &&
        r.relVol >= 1.5 &&
        rsiOk(r, 55, 78) &&
        r.isBreakout20d,
    },
    {
      name: "B. Core BTST (No Regime Filter)",
      filter: (r) =>
        liquid(r) &&
        trendOk(r) &&
        r.clv >= 0.8 &&
        r.dayGainPct >= 2 &&
        r.dayGainPct <= 6 &&
        r.relVol >= 1.5 &&
        rsiOk(r, 55, 78) &&
        r.isBreakout20d,
    },
    {
      name: "C. Strict (CLV>=0.85, Vol>=2x, 20DH)",
      filter: (r) =>
        liquid(r) &&
        trendOk(r) &&
        r.niftyAboveEma20 &&
        r.clv >= 0.85 &&
        r.dayGainPct >= 2.5 &&
        r.dayGainPct <= 6 &&
        r.relVol >= 2.0 &&
        rsiOk(r, 58, 75) &&
        r.isBreakout20d,
    },
    {
      name: "D. High-Close Cont. (No 20DH req)",
      filter: (r) =>
        liquid(r) &&
        trendOk(r) &&
        r.niftyAboveEma20 &&
        r.clv >= 0.8 &&
        r.dayGainPct >= 2 &&
        r.dayGainPct <= 6 &&
        r.relVol >= 1.5 &&
        rsiOk(r, 55, 78),
    },
    {
      name: "E. Strong RS + Vol>=2x + Nifty Ok",
      filter: (r) =>
        liquid(r) &&
        trendOk(r) &&
        r.niftyAboveEma20 &&
        r.niftyDayGainPct > 0 &&
        r.clv >= 0.8 &&
        r.dayGainPct >= 2 &&
        r.dayGainPct <= 6 &&
        r.relVol >= 2.0 &&
        r.rs20d >= 5 &&
        r.isBreakout20d,
    },
  ];

  const summaries = strategies.map((s) => summarize(s.name, allRows.filter(s.filter), opts));

  if (opts.json) {
    console.log(JSON.stringify({ period: { period1, period2 }, loaded, failed, summaries }, null, 2));
    return;
  }

  // Table 1: Raw Next-Day Price Behavior
  console.log("--- 1. NEXT-DAY PRICE BEHAVIOR (GROSS, BEFORE COSTS) ---");
  console.table(
    summaries.map((s) =>
      s.count === 0
        ? { Strategy: s.name, Trades: 0 }
        : {
            Strategy: s.name,
            Trades: s.count,
            "Active Days": s.tradingDaysWithSignal,
            "Sig/Day": s.avgSignalsPerActiveDay.toFixed(1),
            "Open Gap": fmt(s.avgOpenGapPct),
            "Med Gap": fmt(s.medianOpenGapPct),
            "High (MFE)": fmt(s.avgHighMfePct),
            "Low (MAE)": fmt(s.avgLowMaePct),
            "Close": fmt(s.avgClosePct),
            [`Hit +${opts.targetPct}%`]: `${s.pctHitTargetNextDay.toFixed(1)}%`,
          }
    )
  );

  // Table 2: Net Returns After Realistic CNC Costs (~0.35% round-trip incl. slippage)
  console.log("\n--- 2. NET RETURNS AFTER INDIAN CNC COSTS + 5bps SLIPPAGE/SIDE (~0.35% RT) ---");
  console.table(
    summaries.map((s) =>
      s.count === 0
        ? { Strategy: s.name, Trades: 0 }
        : {
            Strategy: s.name,
            "Open Win%": `${s.exitOpen.winRateNetPct.toFixed(1)}%`,
            "Open Net": fmt(s.exitOpen.avgNetPct),
            "Close Win%": `${s.exitClose.winRateNetPct.toFixed(1)}%`,
            "Close Net": fmt(s.exitClose.avgNetPct),
            "T/SL Win%": `${s.exitTargetStop.winRateNetPct.toFixed(1)}%`,
            "T/SL Net": fmt(s.exitTargetStop.avgNetPct),
            "T/SL PF": Number.isFinite(s.exitTargetStop.profitFactor)
              ? s.exitTargetStop.profitFactor.toFixed(2)
              : "∞",
            "Worst": fmt(s.exitTargetStop.worstNetPct),
          }
    )
  );

  // Table 3: Top-N Daily Portfolio Simulation
  console.log(`\n--- 3. TOP-${opts.topN}/DAY PORTFOLIO SIM (T +${opts.targetPct}% / SL -${opts.stopPct}%, EQUAL SLOT SIZING) ---`);
  console.table(
    summaries.map((s) =>
      s.count === 0
        ? { Strategy: s.name, Trades: 0 }
        : {
            Strategy: s.name,
            Trades: s.portfolioTopN.trades,
            "Win% (Net)": `${s.portfolioTopN.winRateNetPct.toFixed(1)}%`,
            "Avg Net/Trade": fmt(s.portfolioTopN.avgNetPerTradePct),
            "Cum Return": fmt(s.portfolioTopN.cumulativeReturnPct),
            "Max DD": fmt(s.portfolioTopN.maxDrawdownPct),
          }
    )
  );

  console.log("Note: Uses daily Close as proxy for 3:15 PM entry. CNC costs include 0.20% STT,");
  console.log("0.015% stamp duty, exchange/SEBI/GST, ₹15.93 DP charge, and 0.10% round-trip slippage.\n");
}

main().catch((err) => {
  console.error(`\n✖ BTST backtest failed: ${err.message}`);
  process.exitCode = 1;
});
