// scripts/backtestReversal5m.mjs
// ═══════════════════════════════════════════════════════════════════════════
// CLI BACKTEST: 5m REVERSAL / BOTTOM-CAPTURE ENGINE (REAL HISTORICAL DATA)
// ═══════════════════════════════════════════════════════════════════════════
// Uses the exact production evaluateReversal5m() and resolveReversalRiskBounds()
// from src/components/OptionChainNew/utils/reversalEngine.js.
//
// Usage:
//   node scripts/backtestReversal5m.mjs
//   node scripts/backtestReversal5m.mjs --symbol ^NSEI --days 59
//   node scripts/backtestReversal5m.mjs --symbol RELIANCE.NS --stock
// ═══════════════════════════════════════════════════════════════════════════

import YahooFinance from "yahoo-finance2";
import {
  MIN_REVERSAL_RISK_REWARD,
  evaluateReversal5m,
  resolveReversalRiskBounds,
} from "../src/components/OptionChainNew/utils/reversalEngine.js";

const yahooFinance = new YahooFinance({ suppressNotices: ["yahooSurvey"] });

const DEFAULT_TARGETS = [
  { ticker: "^NSEI", label: "NIFTY 50", isIndex: true },
  { ticker: "^BSESN", label: "SENSEX", isIndex: true },
  { ticker: "RELIANCE.NS", label: "RELIANCE", isIndex: false },
  { ticker: "HDFCBANK.NS", label: "HDFCBANK", isIndex: false },
  { ticker: "ICICIBANK.NS", label: "ICICIBANK", isIndex: false },
  { ticker: "SBIN.NS", label: "SBIN", isIndex: false },
  { ticker: "TCS.NS", label: "TCS", isIndex: false },
  { ticker: "INFY.NS", label: "INFY", isIndex: false },
];

const IST_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const IST_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const args = process.argv.slice(2);
const symbolIdx = args.indexOf("--symbol");
const daysIdx = args.indexOf("--days");
const maxHoldBarsIdx = args.indexOf("--max-bars");
const costRIdx = args.indexOf("--cost-r");
const rrIdx = args.indexOf("--rr");

const days = daysIdx !== -1 && args[daysIdx + 1] ? Math.min(59, Math.max(5, parseInt(args[daysIdx + 1], 10))) : 59;
const maxHoldBars = maxHoldBarsIdx !== -1 && args[maxHoldBarsIdx + 1] ? parseInt(args[maxHoldBarsIdx + 1], 10) : 8; // 8 * 5m = 40m
const frictionR = costRIdx !== -1 && args[costRIdx + 1] ? parseFloat(args[costRIdx + 1]) : 0.15;
const targetRR = rrIdx !== -1 && args[rrIdx + 1] ? parseFloat(args[rrIdx + 1]) : MIN_REVERSAL_RISK_REWARD;

const targets = symbolIdx !== -1 && args[symbolIdx + 1]
  ? [{
      ticker: args[symbolIdx + 1],
      label: args[symbolIdx + 1],
      isIndex: !args.includes("--stock") && args[symbolIdx + 1].startsWith("^"),
    }]
  : DEFAULT_TARGETS;

function istDay(ts) {
  return IST_DAY_FMT.format(ts);
}
function istTime(ts) {
  return IST_TIME_FMT.format(ts);
}

async function fetch5mCandles(ticker, daysBack) {
  const period1 = new Date(Date.now() - daysBack * 86_400_000);
  const res = await yahooFinance.chart(ticker, {
    interval: "5m",
    period1: period1.toISOString(),
  });
  return (res?.quotes ?? [])
    .filter((q) => q && q.date && [q.open, q.high, q.low, q.close].every(Number.isFinite))
    .map((q) => ({
      date: new Date(q.date).toISOString(),
      ts: new Date(q.date).getTime(),
      open: Number(q.open),
      high: Number(q.high),
      low: Number(q.low),
      close: Number(q.close),
      volume: Number(q.volume || 0),
    }))
    .sort((a, b) => a.ts - b.ts);
}

function groupBySession(candles) {
  const sessions = new Map();
  for (const c of candles) {
    const day = istDay(c.ts);
    if (!sessions.has(day)) sessions.set(day, []);
    sessions.get(day).push(c);
  }
  return [...sessions.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function simulateSymbol(candles, { isIndex, targetR = targetRR, maxBars = maxHoldBars }) {
  const sessions = groupBySession(candles);
  const trades = [];

  for (const [day, bars] of sessions) {
    let i = 12; // need lookback context
    while (i < bars.length - 1) {
      const bar = bars[i];
      const timeStr = istTime(bar.ts);
      // Respect entry window: 09:20–15:10 IST
      if (timeStr < "09:20" || timeStr > "15:10") {
        i += 1;
        continue;
      }

      const slice = bars.slice(Math.max(0, i - 14), i + 1);
      const signalNow = bar.ts + 5 * 60_000;
      const sig = evaluateReversal5m(slice, {}, { now: signalNow });

      if (!sig.triggered || !Number.isFinite(sig.swingInvalidation)) {
        i += 1;
        continue;
      }

      const entryBar = bars[i + 1];
      const entry = entryBar.open; // fill at NEXT bar open (no lookahead)
      const dir = sig.direction;
      const stop = sig.swingInvalidation;
      const risk = dir * (entry - stop);
      const { minRiskPoints, maxRiskPoints } = resolveReversalRiskBounds(entry, { isIndex });

      if (risk <= 0 || risk < minRiskPoints || risk > maxRiskPoints) {
        i += 1;
        continue;
      }

      const target = entry + dir * risk * targetR;
      let exitPrice = entry;
      let exitReason = "TIME_40M";
      let exitIdx = Math.min(bars.length - 1, i + 1 + maxBars - 1);

      for (let j = i + 1; j <= exitIdx; j += 1) {
        const b = bars[j];
        const hitStop = dir === 1 ? b.low <= stop : b.high >= stop;
        const hitTarget = dir === 1 ? b.high >= target : b.low <= target;

        // Conservative tie-breaker: if both hit in same 5m bar, assume stop hit first
        if (hitStop) {
          exitPrice = stop;
          exitReason = "STOP";
          exitIdx = j;
          break;
        }
        if (hitTarget) {
          exitPrice = target;
          exitReason = "TARGET";
          exitIdx = j;
          break;
        }
        if (istTime(b.ts) >= "15:20" || j === bars.length - 1) {
          exitPrice = b.close;
          exitReason = "EOD";
          exitIdx = j;
          break;
        }
        if (j === exitIdx) {
          exitPrice = b.close;
          exitReason = "TIME_40M";
        }
      }

      const grossR = (dir * (exitPrice - entry)) / risk;
      const netR = grossR - frictionR;

      trades.push({
        day,
        time: istTime(entryBar.ts),
        side: dir === 1 ? "CALL" : "PUT",
        bos: sig.bosConfirmed,
        entry,
        stop,
        target,
        exitPrice,
        exitReason,
        grossR,
        netR,
      });

      // Avoid overlapping duplicate entries on the same trade
      i = exitIdx + 1;
    }
  }

  return { sessions: sessions.length, trades };
}

function summarize(trades) {
  const n = trades.length;
  if (!n) return { n: 0, winRate: 0, avgGrossR: 0, avgNetR: 0, totalNetR: 0, profitFactor: 0, stops: 0, targets: 0, timeExits: 0 };
  const wins = trades.filter((t) => t.netR > 0);
  const grossWin = wins.reduce((s, t) => s + t.netR, 0);
  const grossLoss = Math.abs(trades.filter((t) => t.netR <= 0).reduce((s, t) => s + t.netR, 0));
  return {
    n,
    winRate: (wins.length / n) * 100,
    avgGrossR: trades.reduce((s, t) => s + t.grossR, 0) / n,
    avgNetR: trades.reduce((s, t) => s + t.netR, 0) / n,
    totalNetR: trades.reduce((s, t) => s + t.netR, 0),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    stops: trades.filter((t) => t.exitReason === "STOP").length,
    targets: trades.filter((t) => t.exitReason === "TARGET").length,
    timeExits: trades.filter((t) => t.exitReason === "TIME_40M" || t.exitReason === "EOD").length,
  };
}

function fmt(stats) {
  return `n=${String(stats.n).padStart(3)} | WR=${stats.winRate.toFixed(1).padStart(5)}% | Gross=${(stats.avgGrossR >= 0 ? "+" : "") + stats.avgGrossR.toFixed(2)}R | Net=${(stats.avgNetR >= 0 ? "+" : "") + stats.avgNetR.toFixed(2)}R | Sum=${(stats.totalNetR >= 0 ? "+" : "") + stats.totalNetR.toFixed(1)}R | PF=${Number.isFinite(stats.profitFactor) ? stats.profitFactor.toFixed(2) : "inf"} | SL=${stats.stops} TP=${stats.targets} Time=${stats.timeExits}`;
}

console.log("\n===============================================================================");
console.log("  BACKTEST: 5m REVERSAL / BOTTOM-CAPTURE ENGINE (REAL 5m YAHOO DATA)");
console.log(`  Window: last ${days} days | Target: 1:${targetRR} | Max Hold: ${maxHoldBars * 5}m | Friction: ${frictionR}R/trade`);
console.log("  Fill model: next 5m bar open | Conservative tie-break: STOP before TARGET");
console.log("  Note: OHLC-only proxy (does NOT include live OI walls, bid-ask spread, or IV crush)");
console.log("===============================================================================\n");

const allTrades = [];

for (const item of targets) {
  try {
    const candles = await fetch5mCandles(item.ticker, days);
    const { sessions, trades } = simulateSymbol(candles, { isIndex: item.isIndex });
    allTrades.push(...trades.map((t) => ({ ...t, symbol: item.label, isIndex: item.isIndex })));
    console.log(`${item.label.padEnd(10)} (${String(sessions).padStart(2)} days): ${fmt(summarize(trades))}`);
  } catch (err) {
    console.log(`${item.label.padEnd(10)} FAILED: ${err.message}`);
  }
}

if (allTrades.length) {
  console.log("\n--- AGGREGATE BREAKDOWN (TARGET 1:" + targetRR + ") ---");
  console.log(`ALL       : ${fmt(summarize(allTrades))}`);
  console.log(`INDEX     : ${fmt(summarize(allTrades.filter((t) => t.isIndex)))}`);
  console.log(`STOCKS    : ${fmt(summarize(allTrades.filter((t) => !t.isIndex)))}`);
  console.log(`BOS ONLY  : ${fmt(summarize(allTrades.filter((t) => t.bos)))}`);
  console.log(`NON-BOS   : ${fmt(summarize(allTrades.filter((t) => !t.bos)))}`);
  console.log(`CALL (BOT): ${fmt(summarize(allTrades.filter((t) => t.side === "CALL")))}`);
  console.log(`PUT  (TOP): ${fmt(summarize(allTrades.filter((t) => t.side === "PUT")))}`);
}
console.log("");
