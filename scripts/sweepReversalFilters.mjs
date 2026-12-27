// scripts/sweepReversalFilters.mjs
// Honest hypothesis sweep on real 5m Yahoo Finance candles (IS vs OOS split).
import YahooFinance from "yahoo-finance2";
import { resolveReversalRiskBounds } from "../src/components/OptionChainNew/utils/reversalEngine.js";

const yahooFinance = new YahooFinance({ suppressNotices: ["yahooSurvey"] });

const TARGETS = [
  { ticker: "^NSEI", label: "NIFTY 50", isIndex: true },
  { ticker: "^BSESN", label: "SENSEX", isIndex: true },
  { ticker: "RELIANCE.NS", label: "RELIANCE", isIndex: false },
  { ticker: "HDFCBANK.NS", label: "HDFCBANK", isIndex: false },
  { ticker: "ICICIBANK.NS", label: "ICICIBANK", isIndex: false },
  { ticker: "SBIN.NS", label: "SBIN", isIndex: false },
  { ticker: "TCS.NS", label: "TCS", isIndex: false },
  { ticker: "INFY.NS", label: "INFY", isIndex: false },
];

const IST_DAY_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
const IST_TIME_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
const istDay = (ts) => IST_DAY_FMT.format(ts);
const istTime = (ts) => IST_TIME_FMT.format(ts);

const FRICTION_R = 0.15;

function calcRsi(closes, period = 14) {
  const out = new Array(closes.length).fill(NaN);
  if (closes.length <= period) return out;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i += 1) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i += 1) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

async function fetch5m(ticker) {
  const period1 = new Date(Date.now() - 59 * 86_400_000);
  const res = await yahooFinance.chart(ticker, { interval: "5m", period1: period1.toISOString() });
  return (res?.quotes ?? [])
    .filter((q) => q && q.date && [q.open, q.high, q.low, q.close].every(Number.isFinite))
    .map((q) => ({
      ts: new Date(q.date).getTime(),
      open: Number(q.open),
      high: Number(q.high),
      low: Number(q.low),
      close: Number(q.close),
    }))
    .sort((a, b) => a.ts - b.ts);
}

function groupSessions(candles) {
  const map = new Map();
  for (const c of candles) {
    const d = istDay(c.ts);
    if (!map.has(d)) map.set(d, []);
    map.get(d).push(c);
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function runVariant(datasets, variant) {
  const trades = [];
  for (const { label, isIndex, sessions } of datasets) {
    const splitDay = sessions[Math.floor(sessions.length / 2)]?.[0] ?? "";
    let prevDayHigh = null, prevDayLow = null;

    for (const [day, bars] of sessions) {
      const rsi = calcRsi(bars.map((b) => b.close), 14);
      let i = variant.minBar ?? 12;
      while (i < bars.length - 1) {
        const curr = bars[i];
        const prev = bars[i - 1];
        const timeStr = istTime(curr.ts);
        const startT = variant.startTime ?? "09:20";
        const endT = variant.endTime ?? "15:10";
        if (timeStr < startT || timeStr > endT) { i += 1; continue; }

        const lookback = variant.lookback ?? 12;
        const priorStart = Math.max(0, i - lookback);
        const prior = bars.slice(priorStart, i);
        const basis = bars.slice(priorStart, i - 1);
        if (basis.length < 4) { i += 1; continue; }

        const priorLow = Math.min(...basis.map((b) => b.low));
        const priorHigh = Math.max(...basis.map((b) => b.high));
        const priorRange = priorHigh - priorLow;
        const netMove = prev.close - prior[0].close;
        const movePct = Math.abs(netMove) / prior[0].close;

        let dir = 0;
        let stop = NaN;
        let levelMatched = false;

        const bodyRange = curr.high - curr.low;
        const bodyRatio = bodyRange > 0 ? Math.abs(curr.close - curr.open) / bodyRange : 0;
        const minBody = variant.minBodyRatio ?? 0.45;
        const minMove = variant.minPriorMovePct ?? 0.0015;

        const hadDown = priorRange > 0 && netMove < 0 && movePct >= minMove && prev.low <= priorLow + priorRange * 0.35;
        const hadUp = priorRange > 0 && netMove > 0 && movePct >= minMove && prev.high >= priorHigh - priorRange * 0.35;

        // Candidate levels based on variant mode
        if (variant.mode === "pdhl") {
          if (prevDayLow != null && Math.min(curr.low, prev.low) <= prevDayLow && curr.close > prevDayLow && curr.close > curr.open && bodyRatio >= minBody) {
            dir = 1; stop = Math.min(curr.low, prev.low); levelMatched = true;
          } else if (prevDayHigh != null && Math.max(curr.high, prev.high) >= prevDayHigh && curr.close < prevDayHigh && curr.close < curr.open && bodyRatio >= minBody) {
            dir = -1; stop = Math.max(curr.high, prev.high); levelMatched = true;
          }
        } else if (variant.mode === "session_hl") {
          const earlier = bars.slice(0, Math.max(1, i - 1));
          const sessLow = Math.min(...earlier.map((b) => b.low));
          const sessHigh = Math.max(...earlier.map((b) => b.high));
          if (i >= 6 && Math.min(curr.low, prev.low) <= sessLow && curr.close > sessLow && curr.close > curr.open && bodyRatio >= minBody) {
            dir = 1; stop = Math.min(curr.low, prev.low); levelMatched = true;
          } else if (i >= 6 && Math.max(curr.high, prev.high) >= sessHigh && curr.close < sessHigh && curr.close < curr.open && bodyRatio >= minBody) {
            dir = -1; stop = Math.max(curr.high, prev.high); levelMatched = true;
          }
        } else {
          if (hadDown && Math.min(curr.low, prev.low) <= priorLow && curr.close > priorLow && curr.close > curr.open && bodyRatio >= minBody) {
            dir = 1; stop = Math.min(curr.low, prev.low); levelMatched = true;
          } else if (hadUp && Math.max(curr.high, prev.high) >= priorHigh && curr.close < priorHigh && curr.close < curr.open && bodyRatio >= minBody) {
            dir = -1; stop = Math.max(curr.high, prev.high); levelMatched = true;
          }
        }

        if (!levelMatched || !dir) { i += 1; continue; }

        if (variant.rsiMax != null) {
          const prevRsi = rsi[i - 1];
          if (!Number.isFinite(prevRsi)) { i += 1; continue; }
          if (dir === 1 && prevRsi > variant.rsiMax) { i += 1; continue; }
          if (dir === -1 && prevRsi < 100 - variant.rsiMax) { i += 1; continue; }
        }
        if (variant.onlyCalls && dir !== 1) { i += 1; continue; }

        if (variant.minWickRatio != null) {
          const pRange = prev.high - prev.low;
          if (pRange <= 0) { i += 1; continue; }
          const wick = dir === 1 ? Math.min(prev.open, prev.close) - prev.low : prev.high - Math.max(prev.open, prev.close);
          if (wick / pRange < variant.minWickRatio) { i += 1; continue; }
        }

        const entryBar = bars[i + 1];
        const entry = entryBar.open;
        const risk = dir * (entry - stop);
        const { minRiskPoints, maxRiskPoints } = resolveReversalRiskBounds(entry, { isIndex });
        if (risk <= 0 || risk < minRiskPoints || risk > maxRiskPoints) { i += 1; continue; }

        const rr = variant.rr ?? 2.0;
        const maxBars = variant.maxBars ?? 8;
        const target = entry + dir * risk * rr;
        let exitPrice = entry;
        let exitIdx = Math.min(bars.length - 1, i + 1 + maxBars - 1);

        for (let j = i + 1; j <= exitIdx; j += 1) {
          const b = bars[j];
          if (dir === 1 ? b.low <= stop : b.high >= stop) { exitPrice = stop; exitIdx = j; break; }
          if (dir === 1 ? b.high >= target : b.low <= target) { exitPrice = target; exitIdx = j; break; }
          if (istTime(b.ts) >= "15:20" || j === bars.length - 1) { exitPrice = b.close; exitIdx = j; break; }
          if (j === exitIdx) exitPrice = b.close;
        }

        const grossR = (dir * (exitPrice - entry)) / risk;
        trades.push({ label, day, isOos: day >= splitDay, dir, grossR, netR: grossR - FRICTION_R });
        i = exitIdx + 1;
      }

      prevDayHigh = Math.max(...bars.map((b) => b.high));
      prevDayLow = Math.min(...bars.map((b) => b.low));
    }
  }
  return trades;
}

function stats(trades) {
  const n = trades.length;
  if (!n) return "n=  0";
  const wr = (trades.filter((t) => t.netR > 0).length / n) * 100;
  const g = trades.reduce((s, t) => s + t.grossR, 0) / n;
  const net = trades.reduce((s, t) => s + t.netR, 0) / n;
  const sum = trades.reduce((s, t) => s + t.netR, 0);
  const oos = trades.filter((t) => t.isOos);
  const oosNet = oos.length ? oos.reduce((s, t) => s + t.netR, 0) / oos.length : 0;
  return `n=${String(n).padStart(3)} | WR=${wr.toFixed(1).padStart(5)}% | Gross=${(g>=0?"+":"")+g.toFixed(2)}R | Net=${(net>=0?"+":"")+net.toFixed(2)}R | Sum=${(sum>=0?"+":"")+sum.toFixed(1)}R | OOS=${(oosNet>=0?"+":"")+oosNet.toFixed(2)}R (${oos.length})`;
}

console.log("Fetching real 5m candles for 8 symbols...");
const datasets = [];
for (const t of TARGETS) {
  const candles = await fetch5m(t.ticker);
  datasets.push({ ...t, sessions: groupSessions(candles) });
}
console.log(`Loaded ${datasets.length} symbols (~${datasets[0].sessions.length} trading days each).\n`);

const VARIANTS = [
  { name: "1. Baseline (0.15%, 40m, 1:2)",    minPriorMovePct: 0.0015, maxBars: 8, rr: 2.0 },
  { name: "2. Bigger move >= 0.40%",          minPriorMovePct: 0.0040, maxBars: 8, rr: 2.0 },
  { name: "3. Bigger move >= 0.60%",          minPriorMovePct: 0.0060, maxBars: 8, rr: 2.0 },
  { name: "4. Bigger move >= 0.80%",          minPriorMovePct: 0.0080, maxBars: 8, rr: 2.0 },
  { name: "5. Prev Day H/L sweep (PDH/PDL)",  mode: "pdhl", minBodyRatio: 0.45, maxBars: 8, rr: 2.0 },
  { name: "6. PDH/PDL + body >= 60%",         mode: "pdhl", minBodyRatio: 0.60, maxBars: 8, rr: 2.0 },
  { name: "7. PDH/PDL + RSI(14) <=30 / >=70", mode: "pdhl", rsiMax: 30, maxBars: 8, rr: 2.0 },
  { name: "8. Session H/L sweep (after 30m)", mode: "session_hl", minBodyRatio: 0.50, maxBars: 8, rr: 2.0 },
  { name: "9. Base + RSI(14) <=30 / >=70",    minPriorMovePct: 0.0020, rsiMax: 30, maxBars: 8, rr: 2.0 },
  { name: "10. Base + wick >= 50%",           minPriorMovePct: 0.0020, minWickRatio: 0.50, maxBars: 8, rr: 2.0 },
  { name: "11. Base + 09:30-14:30 only",      minPriorMovePct: 0.0020, startTime: "09:30", endTime: "14:30", maxBars: 8, rr: 2.0 },
  { name: "12. Session H/L + CALL only",      mode: "session_hl", onlyCalls: true, minBodyRatio: 0.50, maxBars: 8, rr: 2.0 },
];

for (const v of VARIANTS) {
  console.log(`${v.name.padEnd(36)} ${stats(runVariant(datasets, v))}`);
}
