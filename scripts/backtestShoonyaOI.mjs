// scripts/backtestShoonyaOI.mjs
// ═══════════════════════════════════════════════════════════════════════════
// REAL EXCHANGE BACKTEST: 5m REVERSAL + ACTIVE-EXPIRY OPTION OI (SHOONYA)
// ═══════════════════════════════════════════════════════════════════════════
// Fetches real 5m spot candles + active-expiry ATM CE/PE option premium and
// OI series via Shoonya TPSeries (never prints credentials or tokens).
//
// Usage:
//   node scripts/backtestShoonyaOI.mjs
//   node scripts/backtestShoonyaOI.mjs --symbol NIFTY --days 10
//   node scripts/backtestShoonyaOI.mjs --symbol SENSEX --days 10
// ═══════════════════════════════════════════════════════════════════════════

import fs from "node:fs";
import path from "node:path";
import { buildShoonyaBody } from "../src/lib/server/shoonyaHttp.js";
import {
  MIN_REVERSAL_RISK_REWARD,
  evaluateReversal5m,
  resolveReversalRiskBounds,
} from "../src/components/OptionChainNew/utils/reversalEngine.js";

const SHOONYA_API = "https://api.shoonya.com/NorenWClientAPI";
const SPOT_TOKENS = {
  NIFTY: { exch: "NSE", token: "26000", optExch: "NFO", isIndex: true },
  BANKNIFTY: { exch: "NSE", token: "26009", optExch: "NFO", isIndex: true },
  FINNIFTY: { exch: "NSE", token: "26037", optExch: "NFO", isIndex: true },
  SENSEX: { exch: "BSE", token: "1", optExch: "BFO", isIndex: true },
};

function loadLocalEnv() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key && !(key in process.env)) process.env[key] = val;
  }
}

loadLocalEnv();

const args = process.argv.slice(2);
const symIdx = args.indexOf("--symbol");
const daysIdx = args.indexOf("--days");
const symbol = (symIdx !== -1 && args[symIdx + 1] ? args[symIdx + 1] : "NIFTY").toUpperCase();
const days = daysIdx !== -1 && args[daysIdx + 1] ? Math.max(1, Math.min(30, parseInt(args[daysIdx + 1], 10))) : 10;

const uid = process.env.SHOONYA_UID?.trim();
const accessToken = process.env.SHOONYA_ACCESS_TOKEN?.trim();

if (!uid || !accessToken) {
  console.error("✖ SHOONYA_UID / SHOONYA_ACCESS_TOKEN not found in environment or .env.");
  process.exit(1);
}

const IST_DAY_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
const IST_TIME_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
const istDay = (ts) => IST_DAY_FMT.format(ts);
const istTime = (ts) => IST_TIME_FMT.format(ts);

function parseShoonyaTime(timeStr) {
  // "20-11-2026 15:25:00"
  const m = /^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}:\d{2}:\d{2})$/.exec(timeStr ?? "");
  if (!m) return NaN;
  const [, dd, mm, yyyy, clock] = m;
  return Date.parse(`${yyyy}-${mm}-${dd}T${clock}+05:30`);
}

async function callShoonya(endpoint, payload, timeoutMs = 15000) {
  const body = buildShoonyaBody(payload, accessToken);
  const res = await fetch(`${SHOONYA_API}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Shoonya ${endpoint} HTTP ${res.status}`);
  return res.json();
}

async function fetchChainFromLocalOrShoonya(sym) {
  try {
    const res = await fetch(`http://localhost:3000/api/shoonya-chain?symbol=${encodeURIComponent(sym)}&cnt=5`, {
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const json = await res.json();
      if (json?.ok && Array.isArray(json.displayData) && json.displayData.length > 0) {
        return { source: "localhost:3000", ...json };
      }
    }
  } catch {
    // fall back to direct Shoonya check below
  }
  return null;
}

async function fetchTPSeries(exch, token, daysBack, intrv = "5") {
  const et = Math.floor(Date.now() / 1000);
  const st = et - daysBack * 86_400;
  const raw = await callShoonya("TPSeries", {
    uid,
    exch,
    token: String(token),
    st: String(st),
    et: String(et),
    intrv: String(intrv),
  });
  if (!Array.isArray(raw)) {
    throw new Error(raw?.emsg || `TPSeries returned non-array for ${exch}|${token}`);
  }
  return raw
    .filter((r) => (r.stat == null || r.stat === "Ok") && r.time && r.intc != null)
    .map((r) => ({
      ts: parseShoonyaTime(r.time),
      date: new Date(parseShoonyaTime(r.time)).toISOString(),
      open: Number(r.into ?? r.intc),
      high: Number(r.inth ?? r.intc),
      low: Number(r.intl ?? r.intc),
      close: Number(r.intc),
      volume: Number(r.intv ?? r.v ?? 0),
      oi: r.oi != null ? Number(r.oi) : r.intoi != null ? Number(r.intoi) : null,
      rawKeys: Object.keys(r),
    }))
    .filter((c) => Number.isFinite(c.ts) && Number.isFinite(c.close))
    .sort((a, b) => a.ts - b.ts);
}

function summarize(trades) {
  const n = trades.length;
  if (!n) return "n=  0";
  const wins = trades.filter((t) => t.netR > 0).length;
  const avgR = trades.reduce((s, t) => s + t.netR, 0) / n;
  const sumR = trades.reduce((s, t) => s + t.netR, 0);
  const optAvg = trades.filter((t) => t.optPnlPct != null).reduce((s, t) => s + t.optPnlPct, 0) /
    Math.max(1, trades.filter((t) => t.optPnlPct != null).length);
  return `n=${String(n).padStart(2)} | WR=${((wins / n) * 100).toFixed(1).padStart(5)}% | Avg=${(avgR >= 0 ? "+" : "") + avgR.toFixed(2)}R | Sum=${(sumR >= 0 ? "+" : "") + sumR.toFixed(1)}R | OptAvg=${(optAvg >= 0 ? "+" : "") + optAvg.toFixed(1)}%`;
}

const meta = SPOT_TOKENS[symbol];
if (!meta) {
  console.error(`✖ Unsupported index symbol "${symbol}". Try NIFTY, BANKNIFTY, FINNIFTY, or SENSEX.`);
  process.exit(1);
}

console.log("\n===============================================================================");
console.log(`  SHOONYA TPSeries REAL BACKTEST: ${symbol} (last ${days} days, 5m)`);
console.log("  Comparing: OHLC-only Reversal 5m vs Reversal 5m + Real Option OI Shift");
console.log("===============================================================================\n");

const chain = await fetchChainFromLocalOrShoonya(symbol);
if (!chain) {
  console.error("✖ Could not read active option chain from http://localhost:3000/api/shoonya-chain.");
  process.exit(1);
}

const rows = chain.fullData ?? chain.displayData ?? [];
const spotVal = Number(chain.underlyingValue || 0);
const atmRow = rows.reduce((best, r) =>
  Math.abs(r.strikePrice - spotVal) < Math.abs(best.strikePrice - spotVal) ? r : best,
rows[0]);

const ceToken = atmRow?.CE?.token;
const peToken = atmRow?.PE?.token;
console.log(`✔ Active chain (${chain.expiry ?? "current"}): Spot=${spotVal} | ATM=${atmRow?.strikePrice} | CE=${ceToken} | PE=${peToken}`);

const [spotBars, ceBars, peBars] = await Promise.all([
  fetchTPSeries(meta.exch, meta.token, days, "5"),
  ceToken ? fetchTPSeries(meta.optExch, ceToken, days, "5").catch((e) => { console.warn(`⚠ CE TPSeries failed: ${e.message}`); return []; }) : [],
  peToken ? fetchTPSeries(meta.optExch, peToken, days, "5").catch((e) => { console.warn(`⚠ PE TPSeries failed: ${e.message}`); return []; }) : [],
]);

const hasOi = ceBars.some((b) => b.oi != null) || peBars.some((b) => b.oi != null);
console.log(`✔ Spot bars: ${spotBars.length} | CE bars: ${ceBars.length} | PE bars: ${peBars.length} | OI field present: ${hasOi}`);
if (ceBars[0]) {
  console.log(`  Sample CE bar keys: ${ceBars[0].rawKeys.join(", ")}`);
}

const ceMap = new Map(ceBars.map((b) => [b.ts, b]));
const peMap = new Map(peBars.map((b) => [b.ts, b]));

// Group spot bars by IST session
const sessions = new Map();
for (const b of spotBars) {
  const d = istDay(b.ts);
  if (!sessions.has(d)) sessions.set(d, []);
  sessions.get(d).push(b);
}

const trades = [];
for (const [day, bars] of [...sessions.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  let i = 12;
  while (i < bars.length - 1) {
    const bar = bars[i];
    const slice = bars.slice(Math.max(0, i - 14), i + 1);
    const sig = evaluateReversal5m(slice, {}, { now: bar.ts + 5 * 60_000 });
    if (!sig.triggered || !Number.isFinite(sig.swingInvalidation)) {
      i += 1;
      continue;
    }

    const entryBar = bars[i + 1];
    const dir = sig.direction;
    const entry = entryBar.open;
    const stop = sig.swingInvalidation;
    const risk = dir * (entry - stop);
    const { minRiskPoints, maxRiskPoints } = resolveReversalRiskBounds(entry, { isIndex: meta.isIndex });
    if (risk <= 0 || risk < minRiskPoints || risk > maxRiskPoints) {
      i += 1;
      continue;
    }

    // Check matched 5m option OI shift on trigger bar vs previous bar
    const ceCurr = ceMap.get(bar.ts), cePrev = ceMap.get(bars[i - 1]?.ts);
    const peCurr = peMap.get(bar.ts), pePrev = peMap.get(bars[i - 1]?.ts);
    const ceOiChg = ceCurr?.oi != null && cePrev?.oi != null ? ceCurr.oi - cePrev.oi : null;
    const peOiChg = peCurr?.oi != null && pePrev?.oi != null ? peCurr.oi - pePrev.oi : null;
    const cePriceChg = ceCurr && cePrev ? ceCurr.close - cePrev.close : null;
    const pePriceChg = peCurr && pePrev ? peCurr.close - pePrev.close : null;

    const peWriting = peOiChg > 0 && pePriceChg < 0;
    const ceCovering = ceOiChg < 0 && cePriceChg > 0;
    const ceWriting = ceOiChg > 0 && cePriceChg < 0;
    const peCovering = peOiChg < 0 && pePriceChg > 0;
    const oiAgrees = dir === 1 ? (peWriting || ceCovering) : (ceWriting || peCovering);

    const target = entry + dir * risk * MIN_REVERSAL_RISK_REWARD;
    let exitPrice = entry;
    let exitIdx = Math.min(bars.length - 1, i + 1 + 7); // 40m max hold
    for (let j = i + 1; j <= exitIdx; j += 1) {
      const b = bars[j];
      if (dir === 1 ? b.low <= stop : b.high >= stop) { exitPrice = stop; exitIdx = j; break; }
      if (dir === 1 ? b.high >= target : b.low <= target) { exitPrice = target; exitIdx = j; break; }
      if (istTime(b.ts) >= "15:20" || j === bars.length - 1) { exitPrice = b.close; exitIdx = j; break; }
      if (j === exitIdx) exitPrice = b.close;
    }

    const optMap = dir === 1 ? ceMap : peMap;
    const optEntry = optMap.get(entryBar.ts)?.open ?? null;
    const optExit = optMap.get(bars[exitIdx].ts)?.close ?? null;
    const optPnlPct = optEntry > 0 && optExit > 0 ? ((optExit - optEntry) / optEntry) * 100 : null;

    const grossR = (dir * (exitPrice - entry)) / risk;
    trades.push({ day, time: istTime(entryBar.ts), side: dir === 1 ? "CALL" : "PUT", oiAgrees, hasOiData: ceOiChg != null || peOiChg != null, netR: grossR - 0.15, optPnlPct });
    i = exitIdx + 1;
  }
}

console.log(`\nSessions scanned: ${sessions.size}`);
console.log(`ALL REVERSAL 5m      : ${summarize(trades)}`);
console.log(`WITH OI AGREEMENT    : ${summarize(trades.filter((t) => t.oiAgrees))}`);
console.log(`WITHOUT OI AGREEMENT : ${summarize(trades.filter((t) => t.hasOiData && !t.oiAgrees))}`);
console.log("");
