// scripts/scanBreakouts.mjs
import { analyzeStock } from "../src/engine/quick/analyzeStock.js";

const DEFAULT_WATCHLIST = [
  "RELIANCE",
  "TCS",
  "INFY",
  "HDFCBANK",
  "ICICIBANK",
  "BHARTIARTL",
  "SBIN",
  "LT",
  "SUNPHARMA",
  "TITAN",
  "BAJFINANCE",
  "MARUTI",
  "BEL",
  "HAL",
  "TRENT",
  "TATASTEEL",
  "JSWSTEEL",
  "HINDALCO",
  "PERSISTENT",
  "TVSMOTOR",
];

const args = process.argv.slice(2);
const jsonOutput = args.includes("--json");
const customListArg = args.find((a) => !a.startsWith("-"));
const symbolsToScan = customListArg
  ? customListArg.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean)
  : DEFAULT_WATCHLIST;

if (!jsonOutput) {
  console.log("\n=========================================================================");
  console.log(`  ⚡ BREAKOUT & VCP SQUEEZE SCANNER (${symbolsToScan.length} STOCKS)`);
  console.log("  Scanning for Trend + Volatility Squeeze + Resistance Breakout + Volume...");
  console.log("=========================================================================\n");
}

const results = [];

for (const symbol of symbolsToScan) {
  if (!jsonOutput) process.stdout.write(`Scanning ${symbol.padEnd(12)}... `);
  try {
    const res = await analyzeStock(symbol, { lookbackCalendarDays: 365, timeframe: "1d" });
    const b = res.breakoutSetup;

    if (!b || b.status !== "READY") {
      if (!jsonOutput) console.log("Insufficient Data");
      continue;
    }

    const row = {
      Symbol: symbol,
      Price: `₹${b.price.toFixed(2)}`,
      Stage: b.setupStage,
      Score: b.score,
      Resistance: b.resistanceLevel != null ? `₹${b.resistanceLevel.toFixed(2)}` : "N/A",
      "Dist%": b.distanceToResistancePct != null ? `${b.distanceToResistancePct.toFixed(1)}%` : "N/A",
      Vol: b.metrics.volumeRatio != null ? `${b.metrics.volumeRatio.toFixed(2)}x` : "N/A",
      "BB%ile": b.metrics.bbWidthPercentile != null ? `${Math.round(b.metrics.bbWidthPercentile * 100)}%` : "N/A",
      VCP: b.metrics.vcpContractionRatio != null ? `${b.metrics.vcpContractionRatio.toFixed(2)}x` : "N/A",
      SL: b.risk?.stopLoss != null ? `₹${b.risk.stopLoss.toFixed(2)}` : "-",
      T1: b.risk?.target1 != null ? `₹${b.risk.target1.toFixed(2)}` : "-",
      Reasons: b.reasons.join("; ") || "-",
    };

    results.push({ raw: b, row });
    if (!jsonOutput) console.log(`[${b.setupStage}] Score: ${b.score}/100`);
  } catch (err) {
    if (!jsonOutput) console.log(`✖ Failed: ${err.message}`);
  }
}

results.sort((a, b) => b.raw.score - a.raw.score);

if (jsonOutput) {
  console.log(JSON.stringify(results.map((r) => ({ symbol: r.row.Symbol, ...r.raw })), null, 2));
} else {
  console.log("\n--- BREAKOUT SCANNER RESULTS (SORTED BY SCORE) ---");
  console.table(results.map((r) => r.row));

  const confirmed = results.filter((r) => r.raw.isBreakout).map((r) => r.row.Symbol);
  const squeezeWatch = results.filter((r) => r.raw.isSqueezeWatch).map((r) => r.row.Symbol);

  console.log("\n--- SUMMARY ALERTS ---");
  console.log(
    confirmed.length > 0
      ? `🟢 CONFIRMED BREAKOUTS (${confirmed.length}): ${confirmed.join(", ")}`
      : "⚪ No confirmed high-volume breakouts right now."
  );
  console.log(
    squeezeWatch.length > 0
      ? `⚡ SQUEEZE WATCHLIST (${squeezeWatch.length}): ${squeezeWatch.join(", ")}`
      : "⚪ No tight squeeze setups near resistance right now."
  );
  console.log("=========================================================================\n");
}
