// scripts/scanNiftyTotalMarketEmaRange.mjs
import fs from "node:fs/promises";
import path from "node:path";
import { getShoonyaCandlesAction } from "../src/app/actions/shoonyaCandles.js";
import { resolveUniverseInstrument } from "../src/engine/config/stocksUniverse.js";
import { ema } from "../src/engine/indicators/ema.js";

const DEFAULT_CSV_PATH = path.join(process.cwd(), "public", "ind_niftytotalmarket_list.csv");

function parseArgs(argv) {
  const opts = {
    minRange: 0,
    maxRange: 7,
    lookbackDays: 7,
    minRange20: 0,
    maxRange20: 15,
    lookback20Days: 20,
    days: 500,
    concurrency: 3,
    limit: 0,
    json: false,
    csv: false,
    csvPath: DEFAULT_CSV_PATH,
    symbols: null,
  };

  for (const arg of argv) {
    if (arg === "--json") opts.json = true;
    else if (arg === "--csv") opts.csv = true;
    else if (arg.startsWith("--min-range=")) opts.minRange = Number(arg.slice(12));
    else if (arg.startsWith("--max-range=")) opts.maxRange = Number(arg.slice(12));
    else if (arg.startsWith("--lookback=")) opts.lookbackDays = Math.max(1, Number(arg.slice(11)));
    else if (arg.startsWith("--min-range20=")) opts.minRange20 = Number(arg.slice(14));
    else if (arg.startsWith("--max-range20=")) opts.maxRange20 = Number(arg.slice(14));
    else if (arg.startsWith("--lookback20=")) opts.lookback20Days = Math.max(1, Number(arg.slice(13)));
    else if (arg.startsWith("--days=")) opts.days = Math.max(250, Number(arg.slice(7)));
    else if (arg.startsWith("--concurrency=")) opts.concurrency = Math.max(1, Number(arg.slice(14)));
    else if (arg.startsWith("--limit=")) opts.limit = Math.max(0, Number(arg.slice(8)));
    else if (arg.startsWith("--file=")) opts.csvPath = path.resolve(process.cwd(), arg.slice(7));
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
 * Loads stock symbols (with industry and ISIN) from ind_niftytotalmarket_list.csv.
 */
async function loadCsvUniverse(csvPath) {
  const text = await fs.readFile(csvPath, "utf8");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length <= 1) {
    throw new Error(`CSV file is empty or missing rows: ${csvPath}`);
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const symbolIdx = headers.indexOf("symbol");
  const industryIdx = headers.indexOf("industry");
  const companyIdx = headers.indexOf("company name");
  const isinIdx = headers.indexOf("isin code");

  if (symbolIdx === -1) {
    throw new Error(`CSV missing "Symbol" column: ${csvPath}`);
  }

  const seen = new Set();
  const list = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const symbol = cols[symbolIdx]?.trim().toUpperCase();
    if (!symbol || symbol.includes(" ") || seen.has(symbol)) continue;
    seen.add(symbol);

    list.push({
      symbol,
      companyName: companyIdx !== -1 ? cols[companyIdx] || "" : "",
      industry: industryIdx !== -1 ? cols[industryIdx] || "" : "",
      isin: isinIdx !== -1 ? cols[isinIdx]?.trim().toUpperCase() || "" : "",
    });
  }

  return list;
}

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

function resolveScannerInstrumentKey(symbol, isin) {
  if (isin && /^IN[A-Z0-9]{10}$/.test(isin)) {
    return `NSE_EQ|${isin}`;
  }
  try {
    const resolved = resolveUniverseInstrument(symbol, { exchange: "NSE" });
    if (resolved?.instrumentKey) return resolved.instrumentKey;
  } catch {
    // Fall back to symbol-based key if absent from local instruments snapshot
  }
  return `NSE_EQ|${symbol}`;
}

async function evaluateSymbol(item, { fromDate, toDate, lookbackDays, lookback20Days }) {
  const instrumentKey = resolveScannerInstrumentKey(item.symbol, item.isin);
  const res = await getShoonyaCandlesAction({
    type: "historical",
    instrumentKey,
    interval: "days",
    fromDate,
    toDate,
  });

  const rawCandles = res?.data?.candles;
  if (!Array.isArray(rawCandles) || rawCandles.length === 0) {
    throw new Error("No candle data returned");
  }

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
    .filter(
      (c) =>
        Number.isFinite(c.ts) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.low > 0,
    )
    .sort((a, b) => a.ts - b.ts);

  // Merge today's intraday session if EODChartData hasn't published today's candle yet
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
      if (liveCandle && liveCandle.istDate > latestIst && liveCandle.low > 0) {
        parsed.push(liveCandle);
      }
    } catch {
      // Gracefully keep EOD data if intraday fetch fails
    }
  }

  if (parsed.length < 200) {
    throw new Error(`Insufficient daily candles (${parsed.length} < 200)`);
  }

  const closes = parsed.map((c) => c.close);
  const ema50Arr = ema(closes, 50);
  const ema200Arr = ema(closes, 200);

  const ema50 = ema50Arr.at(-1);
  const ema200 = ema200Arr.at(-1);
  const latestCandle = parsed.at(-1);

  if (ema50 == null || ema200 == null || !Number.isFinite(ema50) || !Number.isFinite(ema200)) {
    throw new Error("EMA calculation returned null");
  }

  const recentCandles = parsed.slice(-lookbackDays);
  const high7 = Math.max(...recentCandles.map((c) => c.high));
  const low7 = Math.min(...recentCandles.map((c) => c.low));
  const rangePct = ((high7 - low7) / low7) * 100;

  const recent20Candles = parsed.slice(-lookback20Days);
  const high20 = Math.max(...recent20Candles.map((c) => c.high));
  const low20 = Math.min(...recent20Candles.map((c) => c.low));
  const range20Pct = ((high20 - low20) / low20) * 100;

  return {
    symbol: item.symbol,
    industry: item.industry || "",
    close: latestCandle.close,
    ema50: Number(ema50.toFixed(2)),
    ema200: Number(ema200.toFixed(2)),
    high7: Number(high7.toFixed(2)),
    low7: Number(low7.toFixed(2)),
    rangePct: Number(rangePct.toFixed(2)),
    high20: Number(high20.toFixed(2)),
    low20: Number(low20.toFixed(2)),
    range20Pct: Number(range20Pct.toFixed(2)),
    candlesUsed: parsed.length,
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
    console.log(
      `  📊 NIFTY TOTAL MARKET SCANNER (Close > EMA50 & EMA200 | ${opts.lookbackDays}D ${opts.minRange}%-${opts.maxRange}% | ${opts.lookback20Days}D ${opts.minRange20}%-${opts.maxRange20}%)`,
    );
    console.log(`  Range: ${fromDate} -> ${toDate} | Concurrency: ${opts.concurrency}`);
    console.log("=========================================================================\n");
  }

  let universe;
  if (opts.symbols?.length) {
    universe = opts.symbols.map((symbol) => ({ symbol, industry: "", isin: "" }));
  } else {
    if (!opts.json) process.stdout.write(`Loading universe from ${path.relative(process.cwd(), opts.csvPath)}... `);
    universe = await loadCsvUniverse(opts.csvPath);
    if (!opts.json) console.log(`Loaded ${universe.length} stocks.`);
  }

  if (opts.limit > 0) {
    universe = universe.slice(0, opts.limit);
  }

  let completed = 0;
  const failures = [];

  const outcomes = await runWithConcurrency(universe, opts.concurrency, async (item) => {
    try {
      const data = await evaluateSymbol(item, {
        fromDate,
        toDate,
        lookbackDays: opts.lookbackDays,
        lookback20Days: opts.lookback20Days,
      });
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
    .filter(
      (o) =>
        o.ok &&
        o.data.close > o.data.ema50 &&
        o.data.close > o.data.ema200 &&
        o.data.rangePct >= opts.minRange &&
        o.data.rangePct <= opts.maxRange &&
        o.data.range20Pct >= opts.minRange20 &&
        o.data.range20Pct <= opts.maxRange20,
    )
    .map((o) => o.data)
    .sort((a, b) => a.rangePct - b.rangePct);

  if (opts.csv) {
    const outPath = path.join(process.cwd(), "data", "nifty-total-market-ema-range.csv");
    const header =
      "Symbol,Industry,Close,EMA50,EMA200,7D_Low,7D_High,7D_RangePct,20D_Low,20D_High,20D_RangePct,LastCandleDate,Source";
    const lines = matched.map(
      (r) =>
        `${r.symbol},"${r.industry.replace(/"/g, '""')}",${r.close.toFixed(2)},${r.ema50},${r.ema200},${r.low7},${r.high7},${r.rangePct},${r.low20},${r.high20},${r.range20Pct},${r.lastCandleDate},${r.source}`,
    );
    await fs.writeFile(outPath, [header, ...lines].join("\n"), "utf8");
    if (!opts.json) console.log(`Saved CSV to ${outPath}\n`);
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          filter: {
            aboveEma50: true,
            aboveEma200: true,
            lookbackDays: opts.lookbackDays,
            minRangePct: opts.minRange,
            maxRangePct: opts.maxRange,
            lookback20Days: opts.lookback20Days,
            minRange20Pct: opts.minRange20,
            maxRange20Pct: opts.maxRange20,
            fromDate,
            toDate,
          },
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
        Industry: m.industry,
        Close: `₹${m.close.toFixed(2)}`,
        EMA50: `₹${m.ema50.toFixed(2)}`,
        EMA200: `₹${m.ema200.toFixed(2)}`,
        "7D Low": `₹${m.low7.toFixed(2)}`,
        "7D High": `₹${m.high7.toFixed(2)}`,
        "7D Range %": `${m.rangePct.toFixed(2)}%`,
        "20D Low": `₹${m.low20.toFixed(2)}`,
        "20D High": `₹${m.high20.toFixed(2)}`,
        "20D Range %": `${m.range20Pct.toFixed(2)}%`,
        "Last Candle": m.lastCandleDate,
        Source: m.source,
      })),
    );
  } else {
    console.log(
      `No stocks matched Close > EMA50 & EMA200 with ${opts.lookbackDays}D range ${opts.minRange}-${opts.maxRange}% and ${opts.lookback20Days}D range ${opts.minRange20}-${opts.maxRange20}%.`,
    );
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
