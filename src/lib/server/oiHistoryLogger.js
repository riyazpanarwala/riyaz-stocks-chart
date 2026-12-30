// ═══════════════════════════════════════════════════════════════
// LIVE OI SNAPSHOT LOGGER (JSONL, local git-ignored storage)
// Appends compact option-chain snapshots to:
//   data/oi-logs/<SYMBOL>/<YYYY-MM-DD>.jsonl
// Throttled to 1 write per minute per symbol+expiry so rapid
// polling never floods disk. Never throws into request handlers.
// ═══════════════════════════════════════════════════════════════
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

const DEFAULT_BASE_DIR = path.join(process.cwd(), "data", "oi-logs");
const DEFAULT_THROTTLE_MS = 60_000;
const MAX_STRIKES_AROUND_ATM = 10;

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
const IST_WEEKDAY_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata",
  weekday: "short",
});

// Throttle map: "SYMBOL|EXPIRY" -> last logged epoch ms
const lastWriteByKey = new Map();

function sanitizeSegment(value, fallback = "UNKNOWN") {
  const cleaned = String(value || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
  return cleaned || fallback;
}

function isIstEquitySession(nowMs) {
  const day = IST_WEEKDAY_FMT.format(nowMs);
  if (day === "Sat" || day === "Sun") return false;
  const hhmm = IST_TIME_FMT.format(nowMs);
  return hhmm >= "09:15" && hhmm <= "15:30";
}

function findAtmStrike(rows, spot) {
  if (!rows.length || !(spot > 0)) return 0;
  return rows.reduce(
    (best, r) => (Math.abs(r.strikePrice - spot) < Math.abs(best.strikePrice - spot) ? r : best),
    rows[0],
  ).strikePrice;
}

/**
 * Compact single-line representation of an option-chain snapshot.
 * Strike tuple format:
 *   [strike, ceOI, ceVol, ceLtp, ceChg, peOI, peVol, peLtp, peChg]
 */
export function buildCompactOiSnapshot({
  symbol,
  expiry,
  source = "shoonya",
  timestamp,
  spot = 0,
  rows = [],
  strikeRadius = MAX_STRIKES_AROUND_ATM,
}) {
  const validRows = (rows ?? [])
    .filter((r) => Number.isFinite(Number(r?.strikePrice)) && Number(r.strikePrice) > 0)
    .sort((a, b) => a.strikePrice - b.strikePrice);

  const atm = findAtmStrike(validRows, spot);
  const atmIdx = validRows.findIndex((r) => r.strikePrice === atm);
  const start = atmIdx >= 0 ? Math.max(0, atmIdx - strikeRadius) : 0;
  const end = atmIdx >= 0 ? Math.min(validRows.length, atmIdx + strikeRadius + 1) : validRows.length;
  const selected = validRows.slice(start, end);

  let totalCeOi = 0;
  let totalPeOi = 0;
  for (const r of validRows) {
    totalCeOi += Math.max(0, Number(r.CE?.openInterest) || 0);
    totalPeOi += Math.max(0, Number(r.PE?.openInterest) || 0);
  }
  const pcr = totalCeOi > 0 ? Math.round((totalPeOi / totalCeOi) * 1000) / 1000 : null;

  return {
    ts: timestamp || new Date().toISOString(),
    symbol: sanitizeSegment(symbol),
    expiry: String(expiry || ""),
    source,
    spot: Number(spot) || 0,
    atm,
    pcr,
    strikes: selected.map((r) => [
      Number(r.strikePrice),
      Number(r.CE?.openInterest) || 0,
      Number(r.CE?.totalTradedVolume) || 0,
      Number(r.CE?.lastPrice) || 0,
      Number(r.CE?.change) || 0,
      Number(r.PE?.openInterest) || 0,
      Number(r.PE?.totalTradedVolume) || 0,
      Number(r.PE?.lastPrice) || 0,
      Number(r.PE?.change) || 0,
    ]),
  };
}

/**
 * Append a live OI snapshot to data/oi-logs/<SYMBOL>/<YYYY-MM-DD>.jsonl.
 * Safe fire-and-forget: swallows I/O errors so live API routes never fail.
 */
export async function appendOiSnapshot(
  { symbol, expiry, source = "shoonya", timestamp, spot = 0, rows = [] },
  {
    baseDir = DEFAULT_BASE_DIR,
    throttleMs = DEFAULT_THROTTLE_MS,
    now = Date.now(),
    force = false,
  } = {},
) {
  let key = null;
  let prevTs = 0;
  let reserved = false;
  try {
    if (!symbol || !Array.isArray(rows) || rows.length === 0) return { written: false, reason: "empty" };
    if (!force && !isIstEquitySession(now)) return { written: false, reason: "outside_session" };

    const cleanSymbol = sanitizeSegment(symbol);
    key = `${cleanSymbol}|${expiry || "CURRENT"}`;
    prevTs = lastWriteByKey.get(key) ?? 0;
    if (!force && throttleMs > 0 && now - prevTs < throttleMs) {
      return { written: false, reason: "throttled" };
    }

    // Reserve throttle slot before awaiting I/O so concurrent calls cannot double-write
    lastWriteByKey.set(key, now);
    reserved = true;

    const record = buildCompactOiSnapshot({ symbol: cleanSymbol, expiry, source, timestamp, spot, rows });
    const dayStr = IST_DAY_FMT.format(now);
    const dirPath = path.join(/*turbopackIgnore: true*/ baseDir, cleanSymbol);
    const filePath = path.join(dirPath, `${dayStr}.jsonl`);

    await mkdir(dirPath, { recursive: true });
    await appendFile(filePath, `${JSON.stringify(record)}\n`, "utf8");

    return { written: true, filePath, record };
  } catch (err) {
    if (reserved && key) {
      if (prevTs > 0) lastWriteByKey.set(key, prevTs);
      else lastWriteByKey.delete(key);
    }
    console.warn("[oiHistoryLogger] Failed to append snapshot:", err.message);
    return { written: false, reason: "error", error: err.message };
  }
}

export function resetOiLoggerThrottle() {
  lastWriteByKey.clear();
}
