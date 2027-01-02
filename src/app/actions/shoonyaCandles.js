"use server";

import fs from "node:fs";
import path from "node:path";
import { getUpstoxCandlesAction } from "./upstox.js";
import { getFinanceDataAction } from "./finance.js";
import { callShoonya } from "../../lib/server/shoonyaHttp.js";

// Cached ISIN-to-Symbol and Exchange|Symbol-to-ISIN mappings (supports INE... equities and INF... ETFs)
let isinMap = null;
let symbolMap = null;
const ISIN_REGEX = /^IN[A-Z0-9]{10}$/;

function ensureInstrumentMaps() {
  if (isinMap && symbolMap) return;
  isinMap = new Map();
  symbolMap = new Map();
  try {
    const filePath = path.join(process.cwd(), "data", "instruments.json");
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.instruments)) {
      for (const inst of parsed.instruments) {
        if (inst.value && inst.symbol) {
          const isin = inst.value.trim().toUpperCase();
          const symbol = inst.symbol.trim().toUpperCase();
          const record = {
            isin,
            symbol,
            bseCode: inst.bseCode,
            label: inst.label,
            etf: inst.etf,
            nse: Boolean(inst.nse),
            bse: Boolean(inst.bse),
          };
          isinMap.set(isin, record);
          if (record.nse && !symbolMap.has(`NSE|${symbol}`)) {
            symbolMap.set(`NSE|${symbol}`, record);
          }
          if (record.bse && !symbolMap.has(`BSE|${symbol}`)) {
            symbolMap.set(`BSE|${symbol}`, record);
          }
          if (!symbolMap.has(symbol)) {
            symbolMap.set(symbol, record);
          }
        }
      }
    }
  } catch (err) {
    console.warn("[shoonyaCandles] Could not load instruments.json for ISIN mapping:", err.message);
  }
}

function getInstrumentByValue(value) {
  if (!value || typeof value !== "string") return null;
  ensureInstrumentMaps();
  return isinMap.get(value.trim().toUpperCase()) || null;
}

function getInstrumentBySymbol(symbol, exch = "NSE") {
  if (!symbol || typeof symbol !== "string") return null;
  ensureInstrumentMaps();
  const upperSym = symbol.trim().toUpperCase();
  const upperExch = exch.trim().toUpperCase();
  return symbolMap.get(`${upperExch}|${upperSym}`) || symbolMap.get(upperSym) || null;
}

// In-memory token lookup cache with TTL and size cap to prevent stale MCX futures tokens
const scripTokenCache = new Map();
const MAX_SCRIP_CACHE_ENTRIES = 500;
const SCRIP_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h for equities
const MCX_CACHE_TTL_MS = 12 * 60 * 60 * 1000;   // 12h for futures/MCX

function getCachedScripToken(cacheKey) {
  const entry = scripTokenCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    scripTokenCache.delete(cacheKey);
    return null;
  }
  return entry.value;
}

function setCachedScripToken(cacheKey, value, exch) {
  if (scripTokenCache.size >= MAX_SCRIP_CACHE_ENTRIES) {
    const oldestKey = scripTokenCache.keys().next().value;
    if (oldestKey !== undefined) scripTokenCache.delete(oldestKey);
  }
  const ttl = exch === "MCX" ? MCX_CACHE_TTL_MS : SCRIP_CACHE_TTL_MS;
  scripTokenCache.set(cacheKey, { value, expiresAt: Date.now() + ttl });
}

const KNOWN_INDICES = Object.freeze({
  "NIFTY 50": { exch: "NSE", token: "26000", sym: "NSE:Nifty 50", upstoxKey: "NSE_INDEX|Nifty 50", yahooSymbol: "^NSEI" },
  NIFTY: { exch: "NSE", token: "26000", sym: "NSE:Nifty 50", upstoxKey: "NSE_INDEX|Nifty 50", yahooSymbol: "^NSEI" },
  "NIFTY BANK": { exch: "NSE", token: "26009", sym: "NSE:Nifty Bank", upstoxKey: "NSE_INDEX|Nifty Bank", yahooSymbol: "^NSEBANK" },
  BANKNIFTY: { exch: "NSE", token: "26009", sym: "NSE:Nifty Bank", upstoxKey: "NSE_INDEX|Nifty Bank", yahooSymbol: "^NSEBANK" },
  "NIFTY MIDCAP 100": { exch: "NSE", token: "26014", sym: "NSE:NIFTY MIDCAP 100", upstoxKey: "NSE_INDEX|NIFTY MIDCAP 100", yahooSymbol: "NIFTY_MIDCAP_100.NS" },
  "NIFTY SMLCAP 100": { exch: "NSE", token: "26015", sym: "NSE:NIFTY SMLCAP 100", upstoxKey: "NSE_INDEX|NIFTY SMLCAP 100", yahooSymbol: "NIFTY_SMALLCAP_100.NS" },
  "NIFTY NEXT 50": { exch: "NSE", token: "26013", sym: "NSE:NIFTY NEXT 50", upstoxKey: "NSE_INDEX|Nifty Next 50", yahooSymbol: "NIFTY_NEXT_50.NS" },
  "NIFTY FINANCIAL SERVICES": { exch: "NSE", token: "26037", sym: "NSE:Nifty Financial Services", upstoxKey: "NSE_INDEX|Nifty Fin Service", yahooSymbol: "NIFTY_FIN_SERVICE.NS" },
  FINNIFTY: { exch: "NSE", token: "26037", sym: "NSE:Nifty Financial Services", upstoxKey: "NSE_INDEX|Nifty Fin Service", yahooSymbol: "NIFTY_FIN_SERVICE.NS" },
  "NIFTY ENERGY": { exch: "NSE", token: "26018", sym: "NSE:Nifty Energy", upstoxKey: "NSE_INDEX|Nifty Energy", yahooSymbol: "^CNXENERGY" },
  "INDIA VIX": { exch: "NSE", token: "26017", sym: "NSE:India VIX", upstoxKey: "NSE_INDEX|India VIX", yahooSymbol: "^INDIAVIX" },
  SENSEX: { exch: "BSE", token: "1", sym: "BSE:SENSEX", upstoxKey: "BSE_INDEX|SENSEX", yahooSymbol: "^BSESN" },
  BANKEX: { exch: "BSE", token: "12", sym: "BSE:BANKEX", upstoxKey: "BSE_INDEX|BANKEX", yahooSymbol: "^BSEBANK" },
});

function resolveUpstoxInstrumentKey(instrumentKey) {
  const [indexName = "", companyValue = ""] = String(instrumentKey || "").split("|");
  const upperVal = companyValue.trim().toUpperCase();
  if (KNOWN_INDICES[upperVal]?.upstoxKey) {
    return KNOWN_INDICES[upperVal].upstoxKey;
  }

  const upperIdx = indexName.trim().toUpperCase();
  if ((upperIdx === "NSE_EQ" || upperIdx === "BSE_EQ") && upperVal && !ISIN_REGEX.test(upperVal)) {
    const exch = upperIdx.startsWith("BSE") ? "BSE" : "NSE";
    const instInfo = getInstrumentBySymbol(upperVal, exch);
    if (instInfo?.isin) {
      return `${upperIdx}|${instInfo.isin}`;
    }
  }

  return instrumentKey;
}

function resolveYahooSymbol(instrumentKey) {
  const [indexName = "", companyValue = ""] = String(instrumentKey || "").split("|");
  const upperVal = companyValue.trim().toUpperCase();
  if (KNOWN_INDICES[upperVal]?.yahooSymbol) {
    return KNOWN_INDICES[upperVal].yahooSymbol;
  }

  const upperIdx = indexName.trim().toUpperCase();
  if (upperIdx.startsWith("MCX")) return null;

  const exch = upperIdx.startsWith("BSE") ? "BSE" : "NSE";
  const instInfo = getInstrumentByValue(upperVal) || getInstrumentBySymbol(upperVal, exch);
  const symbol = instInfo?.symbol || upperVal;
  const bseCode = instInfo?.bseCode || null;
  return exch === "BSE" ? `${bseCode || symbol}.BO` : `${symbol}.NS`;
}

/**
 * Resolves symbol, exchange, token, and tsym for Shoonya.
 */
async function resolveShoonyaTarget(rawKey, uid, accessToken) {
  const [indexName = "", companyValue = ""] = String(rawKey || "").split("|");
  const upperVal = companyValue.trim().toUpperCase();
  const upperIdx = indexName.trim().toUpperCase();

  // 1. Check if known index
  if (KNOWN_INDICES[upperVal]) {
    return KNOWN_INDICES[upperVal];
  }

  // 2. Resolve Stock / ETF Symbol from ISIN (INE... or INF...)
  const exch = upperIdx.startsWith("MCX") ? "MCX" : upperIdx.startsWith("BSE") ? "BSE" : "NSE";
  let symbol = upperVal;
  let bseCode = null;

  const instInfo = getInstrumentByValue(companyValue) || getInstrumentBySymbol(companyValue, exch);
  if (instInfo?.symbol) {
    symbol = instInfo.symbol;
    bseCode = instInfo.bseCode;
  }

  const yahooSymbol = exch === "MCX" ? null : exch === "BSE" ? `${bseCode || symbol}.BO` : `${symbol}.NS`;

  const cacheKey = `${exch}|${symbol}`;
  const cached = getCachedScripToken(cacheKey);
  if (cached) {
    return { ...cached, yahooSymbol };
  }

  // 3. SearchScrip on Shoonya
  try {
    const stext = exch === "MCX" ? `${symbol} FUT` : symbol;
    const searchRes = await callShoonya("SearchScrip", { uid, exch, stext }, accessToken, 7000);
    if (searchRes?.stat === "Ok" && Array.isArray(searchRes.values) && searchRes.values.length > 0) {
      let match = null;
      if (exch === "MCX") {
        const futMatches = searchRes.values
          .filter((v) => v.instname === "FUTCOM" && v.symname?.toUpperCase() === symbol && v.token)
          .sort((a, b) => Date.parse(a.exd || "") - Date.parse(b.exd || ""));
        match = futMatches[0] || searchRes.values.find((v) => v.symname?.toUpperCase() === symbol) || searchRes.values[0];
      } else {
        match =
          searchRes.values.find((v) => v.tsym === `${symbol}-EQ`) ||
          (bseCode ? searchRes.values.find((v) => v.token === String(bseCode)) : null) ||
          searchRes.values.find((v) => v.tsym?.startsWith(symbol)) ||
          searchRes.values[0];
      }

      if (match?.token) {
        const resolved = {
          exch,
          token: String(match.token),
          tsym: match.tsym,
          sym: `${exch}:${match.tsym}`,
          yahooSymbol,
        };
        setCachedScripToken(cacheKey, resolved, exch);
        return resolved;
      }
    }
  } catch (err) {
    console.warn(`[shoonyaCandles] SearchScrip failed for ${symbol} on ${exch}:`, err.message);
  }

  // Fallback direct guess
  return {
    exch,
    token: null,
    tsym: `${symbol}-EQ`,
    sym: `${exch}:${symbol}-EQ`,
    yahooSymbol,
  };
}

function toIsoFromShoonyaTime(timeStr) {
  if (!timeStr) return null;
  // "20-11-2026 15:25:00"
  const match = /^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}:\d{2}:\d{2})$/.exec(timeStr);
  if (match) {
    const [, dd, mm, yyyy, clock] = match;
    return `${yyyy}-${mm}-${dd}T${clock}+05:30`;
  }
  // "19-NOV-2026"
  const dmyMatch = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(timeStr);
  if (dmyMatch) {
    const [, dd, mmm, yyyy] = dmyMatch;
    const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    const monthNum = String(months.indexOf(mmm.toUpperCase()) + 1).padStart(2, "0");
    return `${yyyy}-${monthNum}-${dd.padStart(2, "0")}T00:00:00+05:30`;
  }
  return null;
}

/**
 * Fallback to Yahoo Finance when Shoonya and Upstox both have incomplete or missing data.
 */
async function fallbackToYahooFinance(yahooSymbol, { interval, apiInterval, fromDate, toDate } = {}) {
  if (!yahooSymbol) return null;

  try {
    const isIntraday =
      interval === "minutes" ||
      interval === "hours" ||
      interval === "1minute" ||
      interval === "30minute";

    let yfInterval = "1d";
    if (interval === "weeks") yfInterval = "1wk";
    else if (interval === "months") yfInterval = "1mo";
    else if (interval === "1minute") yfInterval = "1m";
    else if (interval === "30minute") yfInterval = "30m";
    else if (interval === "hours") yfInterval = "60m";
    else if (interval === "minutes") {
      const m = Number(apiInterval) || 5;
      yfInterval = m <= 1 ? "1m" : m <= 2 ? "2m" : m <= 5 ? "5m" : m <= 15 ? "15m" : m <= 30 ? "30m" : "60m";
    }

    const resolvedFromDate =
      fromDate ||
      new Date(Date.now() - (isIntraday ? 5 : 365) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const rawData = await getFinanceDataAction({
      symbol: yahooSymbol,
      interval: yfInterval,
      fromDate: resolvedFromDate,
      toDate,
    });

    if (Array.isArray(rawData) && rawData.length > 0) {
      // Convert to Upstox/Shoonya compatible format (descending order, newest first)
      const candles = rawData
        .filter((q) => q && q.date && Number.isFinite(q.close))
        .map((q) => {
          const d = new Date(q.date);
          const iso = !Number.isNaN(d.getTime())
            ? (isIntraday ? d.toISOString() : d.toISOString().slice(0, 10) + "T00:00:00+05:30")
            : String(q.date);
          return [
            iso,
            Number(q.open),
            Number(q.high),
            Number(q.low),
            Number(q.close),
            Number(q.volume || 0),
            q.dividends ?? (q.dividend ? [q.dividend] : null),
            q.splits ?? (q.split ? [q.split] : null),
          ];
        })
        .reverse();

      return {
        status: "success",
        source: "yahoo",
        data: { candles },
      };
    }
  } catch (err) {
    console.warn(`[shoonyaCandles] Yahoo fallback failed for ${yahooSymbol}:`, err.message);
  }

  return null;
}

/**
 * Multi-Tier Fallback: Upstox ➔ Yahoo Finance
 */
async function executeFallback({
  type,
  instrumentKey,
  interval,
  apiInterval,
  toDate,
  fromDate,
  yahooSymbol,
}) {
  // 1. Try Upstox
  try {
    const upstoxKey = resolveUpstoxInstrumentKey(instrumentKey);
    const [upstoxSeg = "", upstoxVal = ""] = String(upstoxKey || "").split("|");
    const isUnresolvedEquityKey =
      (upstoxSeg === "NSE_EQ" || upstoxSeg === "BSE_EQ") &&
      !ISIN_REGEX.test(upstoxVal.trim());

    if (!isUnresolvedEquityKey) {
      const upstoxRes = await getUpstoxCandlesAction({
        type,
        instrumentKey: upstoxKey,
        interval,
        apiInterval,
        toDate,
        fromDate,
      });

      if (upstoxRes?.data?.candles && upstoxRes.data.candles.length > 0) {
        return {
          status: "success",
          source: "upstox",
          data: upstoxRes.data,
        };
      }
    }
  } catch (err) {
    console.warn(`[shoonyaCandles] Upstox fallback failed:`, err.message);
  }

  // 2. Try Yahoo Finance
  const yahooRes = await fallbackToYahooFinance(yahooSymbol, { interval, apiInterval, fromDate, toDate });
  if (yahooRes?.data?.candles && yahooRes.data.candles.length > 0) {
    return yahooRes;
  }

  return {
    error: true,
    message: "No candle data available from Shoonya, Upstox, or Yahoo Finance.",
    data: { candles: [] },
  };
}

/**
 * Server Action: getShoonyaCandlesAction
 * Serves candlestick chart data for the Home Page from Shoonya API.
 * Performs data density validation and falls back seamlessly to Upstox / Yahoo Finance.
 */
export async function getShoonyaCandlesAction({
  type = "historical",
  instrumentKey,
  interval,
  apiInterval = 1,
  toDate,
  fromDate,
} = {}) {
  const uid = process.env.SHOONYA_UID?.trim();
  const accessToken = process.env.SHOONYA_ACCESS_TOKEN?.trim();

  // If Shoonya credentials are not present, trigger fallback
  if (!uid || !accessToken) {
    const yahooSymbol = resolveYahooSymbol(instrumentKey);
    return executeFallback({ type, instrumentKey, interval, apiInterval, toDate, fromDate, yahooSymbol });
  }

  let resolvedTarget = null;
  try {
    resolvedTarget = await resolveShoonyaTarget(instrumentKey, uid, accessToken);

    const isIntradayType =
      type === "intraday" ||
      interval === "minutes" ||
      interval === "hours" ||
      interval === "1minute" ||
      interval === "30minute";

    // ── 1. Intraday Mode via Shoonya TPSeries ─────────────────
    if (isIntradayType) {
      if (!resolvedTarget?.token) {
        throw new Error(`Shoonya instrument token could not be resolved for ${instrumentKey}`);
      }

      const intrv = interval === "hours" ? String(Number(apiInterval || 1) * 60) : String(apiInterval || 1);
      const endTime = Math.floor(Date.now() / 1000);
      const windowDays = intrv === "1" ? 3 : intrv === "3" || intrv === "5" ? 7 : 30;
      const startTime = endTime - windowDays * 24 * 60 * 60;

      const series = await callShoonya(
        "TPSeries",
        {
          uid,
          exch: resolvedTarget.exch,
          token: resolvedTarget.token,
          st: String(startTime),
          et: String(endTime),
          intrv,
        },
        accessToken,
        12000,
      );

      if (!Array.isArray(series) || series.length === 0) {
        throw new Error("Shoonya TPSeries returned no candles");
      }

      // Convert to Upstox-compatible candle arrays (descending order, newest first)
      const candles = series
        .filter((row) => (row.stat == null || row.stat === "Ok") && row.time && row.intc != null)
        .map((row) => [
          toIsoFromShoonyaTime(row.time),
          parseFloat(row.into || row.intc),
          parseFloat(row.inth || row.intc),
          parseFloat(row.intl || row.intc),
          parseFloat(row.intc),
          parseInt(row.intv != null ? row.intv : row.v || 0, 10),
          null,
          null,
        ])
        .filter((c) => c[0] && Number.isFinite(c[4]));

      if (candles.length === 0) {
        throw new Error("No valid intraday candles parsed from Shoonya TPSeries");
      }

      return {
        status: "success",
        source: "shoonya",
        data: { candles },
      };
    }

    // ── 2. Historical Daily Mode via Shoonya EODChartData ─────
    const nowSec = Math.floor(Date.now() / 1000);
    let fromSec = fromDate ? Math.floor(new Date(`${fromDate}T00:00:00Z`).getTime() / 1000) : nowSec - 365 * 24 * 3600;
    let toSec = toDate ? Math.floor(new Date(`${toDate}T23:59:59Z`).getTime() / 1000) : nowSec;

    if (Number.isNaN(fromSec)) fromSec = nowSec - 365 * 24 * 3600;
    if (Number.isNaN(toSec)) toSec = nowSec;

    const requestedSpanDays = Math.max(1, (toSec - fromSec) / (24 * 3600));

    const eodList = await callShoonya(
      "EODChartData",
      {
        uid,
        sym: resolvedTarget.sym,
        from: String(fromSec),
        to: String(toSec),
      },
      accessToken,
      12000,
    );

    if (!Array.isArray(eodList) || eodList.length === 0) {
      throw new Error(`Shoonya EODChartData returned no candles for ${resolvedTarget.sym}`);
    }

    const candles = eodList
      .map((entry) => {
        let row = entry;
        if (typeof entry === "string") {
          try {
            row = JSON.parse(entry);
          } catch {
            return null;
          }
        }
        if (!row?.time || row?.intc == null) return null;
        return [
          toIsoFromShoonyaTime(row.time),
          parseFloat(row.into || row.intc),
          parseFloat(row.inth || row.intc),
          parseFloat(row.intl || row.intc),
          parseFloat(row.intc),
          parseInt(row.intv || 0, 10),
          null,
          null,
        ];
      })
      .filter((c) => c && c[0] && Number.isFinite(c[4]));

    // ── DATA DENSITY VALIDATION ──────────────────────────────
    // If user requested >60 days of history but Shoonya returned <20 candles (e.g. SENSEX 5 candles),
    // or if user requested >200 days (>6 months / 1 year) but Shoonya returned <60 candles:
    // Shoonya's historical coverage for this symbol is incomplete. Automatically trigger fallback!
    if ((requestedSpanDays > 60 && candles.length < 20) || (requestedSpanDays > 200 && candles.length < 60)) {
      throw new Error(
        `Shoonya historical depth incomplete (${candles.length} candles returned for span of ${Math.round(requestedSpanDays)} days). Triggering fallback.`,
      );
    }

    return {
      status: "success",
      source: "shoonya",
      data: { candles },
    };
  } catch (shoonyaError) {
    console.warn(
      `[getShoonyaCandlesAction] Shoonya fallback for ${instrumentKey}:`,
      shoonyaError.message,
    );

    return executeFallback({
      type,
      instrumentKey,
      interval,
      apiInterval,
      toDate,
      fromDate,
      yahooSymbol: resolvedTarget?.yahooSymbol ?? resolveYahooSymbol(instrumentKey),
    });
  }
}

/**
 * Resolves the Shoonya WebSocket subscription key (e.g. "NSE|26000") for an instrumentKey.
 */
export async function getShoonyaStreamKeyAction(instrumentKey) {
  const uid = process.env.SHOONYA_UID?.trim();
  const accessToken = process.env.SHOONYA_ACCESS_TOKEN?.trim();
  if (!uid || !accessToken || !instrumentKey) {
    return { tokenKey: null };
  }

  try {
    const target = await resolveShoonyaTarget(instrumentKey, uid, accessToken);
    if (target?.exch && target?.token) {
      return { tokenKey: `${target.exch}|${target.token}` };
    }
  } catch (err) {
    console.warn(`[getShoonyaStreamKeyAction] Failed for ${instrumentKey}:`, err.message);
  }

  return { tokenKey: null };
}
