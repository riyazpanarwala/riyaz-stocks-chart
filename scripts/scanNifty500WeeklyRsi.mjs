// scripts/scanNifty500WeeklyRsi.mjs
import fs from "node:fs/promises";
import path from "node:path";
import { NseIndia } from "../src/lib/server/nseClient.js";
import { getShoonyaCandlesAction } from "../src/app/actions/shoonyaCandles.js";
import { resolveUniverseInstrument } from "../src/engine/config/stocksUniverse.js";
import { rsi } from "../src/engine/indicators/rsi.js";

function parseArgs(argv) {
  const opts = {
    min: 40,
    max: 65,
    days: 730,
    concurrency: 3,
    limit: 0,
    json: false,
    csv: false,
    symbols: null,
  };

  for (const arg of argv) {
    if (arg === "--json") opts.json = true;
    else if (arg === "--csv") opts.csv = true;
    else if (arg.startsWith("--min=")) opts.min = Number(arg.slice(6));
    else if (arg.startsWith("--max=")) opts.max = Number(arg.slice(6));
    else if (arg.startsWith("--days=")) opts.days = Number(arg.slice(7));
    else if (arg.startsWith("--concurrency=")) opts.concurrency = Math.max(1, Number(arg.slice(14)));
    else if (arg.startsWith("--limit=")) opts.limit = Math.max(0, Number(arg.slice(8)));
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

/**
 * Formats a timestamp as YYYY-MM-DD in IST (Asia/Kolkata).
 */
function getIstDateStr(isoTimestamp) {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return null;

  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Returns the Monday date key (YYYY-MM-DD in IST) for a given timestamp.
 */
function getIstWeekKey(isoTimestamp) {
  const istDateStr = getIstDateStr(isoTimestamp);
  if (!istDateStr) return null;

  const [y, m, d] = istDateStr.split("-").map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = utcDay.getUTCDay(); // 0=Sun, 1=Mon, ...
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  utcDay.setUTCDate(utcDay.getUTCDate() + diffToMonday);
  return utcDay.toISOString().slice(0, 10);
}

/**
 * Aggregates ascending daily candles into weekly OHLCV candles.
 */
function aggregateDailyToWeekly(candles) {
  const weeks = new Map();

  for (const c of candles) {
    const weekKey = getIstWeekKey(c.time);
    if (!weekKey) continue;

    const existing = weeks.get(weekKey);
    if (!existing) {
      weeks.set(weekKey, {
        week: weekKey,
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      });
    } else {
      existing.time = c.time;
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }

  return Array.from(weeks.values());
}

/**
 * Parses a single CSV line handling quoted fields with commas.
 */
function parseCsvLine(line) {
  const fields = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Fetches Nifty 500 equity symbols from Nifty Indices official CSV,
 * falling back to the internal NSE client if needed.
 */
async function fetchNifty500Symbols() {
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
          if (parsed.length > 0) return parsed;
        }
      }
    }
  } catch {
    // Fall through to NseIndia fallback
  }

  const nse = new NseIndia();
  const payload = await nse.getEquityStockIndices("NIFTY 500");
  const rows = Array.isArray(payload?.data) ? payload.data : [];

  const symbols = rows
    .filter((row) => row?.symbol && row.symbol !== "NIFTY 500" && !row.symbol.includes(" "))
    .map((row) => ({
      symbol: row.symbol.trim().toUpperCase(),
      industry: "",
    }));

  if (symbols.length === 0) {
    throw new Error("Could not fetch NIFTY 500 constituents from niftyindices.com or NSE.");
  }

  return symbols;
}

/**
 * Builds a single daily OHLCV candle from the latest IST session in intraday rows.
 */
function buildLatestSessionDailyCandle(rows = []) {
  const parsed = rows
    .map((row) => ({
      time: row[0],
      ts: Date.parse(row[0]),
      istDate: getIstDateStr(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Math.max(0, Number(row[5] || 0)),
    }))
    .filter((c) => c.istDate && Number.isFinite(c.ts) && Number.isFinite(c.close))
    .sort((a, b) => a.ts - b.ts);

  if (parsed.length === 0) return null;
  const latestDate = parsed.at(-1).istDate;
  const session = parsed.filter((c) => c.istDate === latestDate);
  if (session.length === 0) return null;

  return {
    time: `${latestDate}T00:00:00+05:30`,
    ts: Date.parse(`${latestDate}T00:00:00+05:30`),
    istDate: latestDate,
    open: session[0].open,
    high: Math.max(...session.map((c) => c.high)),
    low: Math.min(...session.map((c) => c.low)),
    close: session.at(-1).close,
    volume: session.reduce((sum, c) => sum + c.volume, 0),
  };
}

/**
 * Resolves an NSE symbol to its Upstox ISIN-backed instrumentKey (e.g. NSE_EQ|INE...)
 * so Shoonya, Upstox, and Yahoo fallbacks all receive the canonical key.
 */
function resolveScannerInstrumentKey(symbol) {
  try {
    const resolved = resolveUniverseInstrument(symbol, { exchange: "NSE" });
    if (resolved?.instrumentKey) return resolved.instrumentKey;
  } catch {
    // Fall back to symbol-based key if absent from local instruments snapshot
  }
  return `NSE_EQ|${symbol}`;
}

/**
 * Fetches weekly candles for a symbol (Shoonya first, with Upstox/Yahoo fallback)
 * and computes Wilder's 14-period weekly RSI.
 */
async function evaluateSymbolWeeklyRsi(symbol, { fromDate, toDate }) {
  const instrumentKey = resolveScannerInstrumentKey(symbol);
  const res = await getShoonyaCandlesAction({
    type: "historical",
    instrumentKey,
    interval: "weeks",
    fromDate,
    toDate,
  });

  const rawCandles = res?.data?.candles;
  if (!Array.isArray(rawCandles) || rawCandles.length === 0) {
    throw new Error("No candle data returned");
  }

  // Normalize to ascending chronological order
  const parsed = rawCandles
    .map((row) => ({
      time: row[0],
      ts: Date.parse(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5] || 0),
    }))
    .filter((c) => Number.isFinite(c.ts) && Number.isFinite(c.close))
    .sort((a, b) => a.ts - b.ts);

  // If Shoonya EODChartData hasn't published today's candle yet, merge today's TPSeries intraday candle
  const todayIst = getIstDateStr(new Date());
  const latestIst = parsed.length > 0 ? getIstDateStr(parsed.at(-1).time) : null;
  if (res.source === "shoonya" && latestIst && todayIst && latestIst < todayIst) {
    try {
      const intraRes = await getShoonyaCandlesAction({
        type: "intraday",
        instrumentKey,
        interval: "minutes",
        apiInterval: 5,
      });
      const liveCandle = buildLatestSessionDailyCandle(intraRes?.data?.candles ?? []);
      if (liveCandle && liveCandle.istDate > latestIst) {
        parsed.push(liveCandle);
      }
    } catch {
      // Gracefully keep EOD data if intraday fetch fails
    }
  }

  // Shoonya EODChartData returns daily candles; resample to weekly when source is shoonya
  const weeklyCandles = res.source === "shoonya" ? aggregateDailyToWeekly(parsed) : parsed;

  if (weeklyCandles.length < 15) {
    throw new Error(`Insufficient weekly candles (${weeklyCandles.length})`);
  }

  const closes = weeklyCandles.map((c) => c.close);
  const rsiValues = rsi(closes, 14);
  const latestRsi = rsiValues.at(-1);
  const latestCandle = weeklyCandles.at(-1);

  if (latestRsi == null || !Number.isFinite(latestRsi)) {
    throw new Error("RSI calculation returned null");
  }

  return {
    symbol,
    close: latestCandle.close,
    weeklyRsi: Number(latestRsi.toFixed(2)),
    weeksAnalyzed: weeklyCandles.length,
    lastCandleDate: getIstDateStr(latestCandle.time) || String(latestCandle.time).slice(0, 10),
    source: res.source || "unknown",
  };
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const now = new Date();
  const toDate = now.toISOString().slice(0, 10);
  const fromDate = new Date(now.getTime() - opts.days * 86_400_000).toISOString().slice(0, 10);

  if (!opts.json) {
    console.log("\n=========================================================================");
    console.log(`  📊 NIFTY 500 WEEKLY RSI SCANNER (${opts.min} <= RSI(14) <= ${opts.max})`);
    console.log(`  Range: ${fromDate} -> ${toDate} | Concurrency: ${opts.concurrency}`);
    console.log("=========================================================================\n");
  }

  let universe;
  if (opts.symbols?.length) {
    universe = opts.symbols.map((symbol) => ({ symbol }));
  } else {
    if (!opts.json) process.stdout.write("Fetching NIFTY 500 constituent list from NSE... ");
    universe = await fetchNifty500Symbols();
    if (!opts.json) console.log(`Loaded ${universe.length} stocks.`);
  }

  if (opts.limit > 0) {
    universe = universe.slice(0, opts.limit);
  }

  let completed = 0;
  const failures = [];

  const outcomes = await runWithConcurrency(universe, opts.concurrency, async (item) => {
    try {
      const data = await evaluateSymbolWeeklyRsi(item.symbol, { fromDate, toDate });
      return { ok: true, data };
    } catch (err) {
      failures.push({ symbol: item.symbol, error: err.message });
      return { ok: false, symbol: item.symbol, error: err.message };
    } finally {
      completed++;
      if (!opts.json) {
        process.stdout.write(`\rProgress: ${completed}/${universe.length} (${item.symbol.padEnd(12)})`);
      }
    }
  });

  if (!opts.json) process.stdout.write("\n\n");

  const matched = outcomes
    .filter((o) => o.ok && o.data.weeklyRsi >= opts.min && o.data.weeklyRsi <= opts.max)
    .map((o) => o.data)
    .sort((a, b) => b.weeklyRsi - a.weeklyRsi);

  if (opts.csv) {
    const csvPath = path.join(process.cwd(), "data", "nifty500-weekly-rsi.csv");
    const header = "Symbol,Close,WeeklyRSI,WeeksAnalyzed,LastCandleDate,Source";
    const lines = matched.map(
      (r) => `${r.symbol},${r.close.toFixed(2)},${r.weeklyRsi},${r.weeksAnalyzed},${r.lastCandleDate},${r.source}`,
    );
    await fs.writeFile(csvPath, [header, ...lines].join("\n"), "utf8");
    if (!opts.json) console.log(`Saved CSV to ${csvPath}\n`);
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          filter: { minRsi: opts.min, maxRsi: opts.max, fromDate, toDate },
          scanned: universe.length,
          matchedCount: matched.length,
          failedCount: failures.length,
          matched,
          failures,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`--- MATCHED STOCKS (${matched.length} of ${universe.length}) ---`);
  if (matched.length > 0) {
    console.table(
      matched.map((m) => ({
        Symbol: m.symbol,
        Close: `₹${m.close.toFixed(2)}`,
        "Weekly RSI(14)": m.weeklyRsi,
        Weeks: m.weeksAnalyzed,
        "Last Candle": m.lastCandleDate,
        Source: m.source,
      })),
    );
  } else {
    console.log("No stocks matched the requested Weekly RSI range.");
  }

  if (failures.length > 0) {
    console.log(`\n⚠️  Skipped/Failed (${failures.length}):`);
    console.log(failures.slice(0, 15).map((f) => `  - ${f.symbol}: ${f.error}`).join("\n"));
    if (failures.length > 15) {
      console.log(`  ... and ${failures.length - 15} more.`);
    }
  }
  console.log("\n=========================================================================\n");
}

main().catch((err) => {
  console.error(`\n✖ Scanner failed: ${err.message}`);
  process.exit(1);
});
