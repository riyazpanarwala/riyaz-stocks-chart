import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { computePcrShift, evaluateVReversal } from "../../src/components/OptionChainNew/utils/vReversalDetector.js";

function make5mBars(specs, startIso = "2026-12-31T04:30:00.000Z") {
  const startMs = Date.parse(startIso);
  return specs.map((s, idx) => ({
    date: new Date(startMs + idx * 5 * 60_000).toISOString(),
    open: s[0],
    high: s[1],
    low: s[2],
    close: s[3],
    volume: 1000,
  }));
}

function buildBullishReversalBars() {
  // 20 bars trending down from 81720 to 81490 (double bottom near 81485), then strong green reclaim to 81670
  const specs = [
    [81720, 81730, 81690, 81700],
    [81700, 81705, 81660, 81670],
    [81670, 81680, 81630, 81640],
    [81640, 81650, 81600, 81610],
    [81610, 81620, 81570, 81580],
    [81580, 81590, 81540, 81550],
    [81550, 81560, 81510, 81520],
    [81520, 81530, 81485, 81500], // Low #1 at 81485
    [81500, 81560, 81495, 81550],
    [81550, 81590, 81540, 81580],
    [81580, 81585, 81530, 81540],
    [81540, 81550, 81505, 81515],
    [81515, 81525, 81490, 81505],
    [81505, 81530, 81487, 81520], // Low #2 at 81487 (double bottom)
    [81520, 81545, 81510, 81540],
    [81540, 81560, 81520, 81535],
    [81535, 81555, 81515, 81545],
    [81545, 81570, 81530, 81555],
    [81555, 81575, 81540, 81560],
    [81560, 81685, 81555, 81670], // Strong green reclaim (body 110 / range 130 = 84.6%)
  ];
  return make5mBars(specs);
}

test("computePcrShift calculates delta across elapsed-time window", () => {
  const base = Date.parse("2026-12-31T07:17:50.000Z");
  const snapshots = [
    { ts: base - 6 * 60_000, pcr: 0.94 },
    { ts: base - 3 * 60_000, pcr: 0.96 },
    { ts: base, pcr: 0.99 },
  ];
  const shift = computePcrShift(snapshots, { now: base });
  assert.equal(shift.ok, true);
  assert.equal(shift.prevPcr, 0.94);
  assert.equal(shift.currentPcr, 0.99);
  assert.equal(shift.delta, 0.05);
  assert.equal(shift.elapsedSec, 360);
});

test("evaluateVReversal triggers BULLISH_V_REVERSAL when structure reclaim and PCR shift agree", () => {
  const candles5m = buildBullishReversalBars();
  const lastBarMs = Date.parse(candles5m[candles5m.length - 1].date);
  const now = lastBarMs + 5 * 60_000 + 10_000;
  const snapshots = [
    { ts: now - 5 * 60_000, pcr: 0.94 },
    { ts: now - 2 * 60_000, pcr: 0.97 },
    { ts: now - 5_000, pcr: 1.00 },
  ];

  const res = evaluateVReversal({
    candles5m,
    snapshots,
    spot: 81670,
    pcr: 1.00,
    now,
    isIndex: true,
  });

  assert.equal(res.triggered, true);
  assert.equal(res.type, "BULLISH_V_REVERSAL");
  assert.equal(res.side, "CE");
  assert.equal(res.direction, 1);
  assert.equal(res.strength, 80);
  assert.equal(res.stopSpot, 81540);
  assert.equal(res.pcrDelta, 0.06);
  assert.ok(res.target1Spot > 81670);
  assert.ok(res.target2Spot > res.target1Spot);
});

test("evaluateVReversal blocks with WAITING_PCR when PCR does not confirm", () => {
  const candles5m = buildBullishReversalBars();
  const lastBarMs = Date.parse(candles5m[candles5m.length - 1].date);
  const now = lastBarMs + 5 * 60_000 + 10_000;
  const snapshots = [
    { ts: now - 5 * 60_000, pcr: 0.95 },
    { ts: now - 5_000, pcr: 0.96 }, // only +0.01 (< +0.04)
  ];

  const res = evaluateVReversal({
    candles5m,
    snapshots,
    spot: 81670,
    pcr: 0.96,
    now,
    isIndex: true,
  });

  assert.equal(res.triggered, false);
  assert.equal(res.stage, "WAITING_PCR");
  assert.equal(res.side, "CE");
});

test("evaluateVReversal blocks weak body fakeout candles", () => {
  const candles5m = buildBullishReversalBars();
  // Replace last bar with a long-wick doji-like candle (body 20 / range 140 = 14%)
  const last = candles5m[candles5m.length - 1];
  candles5m[candles5m.length - 1] = {
    ...last,
    open: 81650,
    high: 81720,
    low: 81580,
    close: 81670,
  };
  const lastBarMs = Date.parse(last.date);
  const now = lastBarMs + 5 * 60_000 + 10_000;
  const snapshots = [
    { ts: now - 5 * 60_000, pcr: 0.94 },
    { ts: now - 5_000, pcr: 1.02 },
  ];

  const res = evaluateVReversal({
    candles5m,
    snapshots,
    spot: 81670,
    pcr: 1.02,
    now,
    isIndex: true,
  });

  assert.equal(res.triggered, false);
  assert.equal(res.stage, "WAITING");
});

test("evaluateVReversal triggers BEARISH_V_REVERSAL on inverted-V breakdown with falling PCR", () => {
  const specs = [
    [81400, 81420, 81390, 81410],
    [81410, 81450, 81405, 81440],
    [81440, 81480, 81435, 81470],
    [81470, 81510, 81465, 81500],
    [81500, 81540, 81495, 81530],
    [81530, 81570, 81525, 81560],
    [81560, 81600, 81555, 81590],
    [81590, 81640, 81585, 81620], // High #1
    [81620, 81625, 81570, 81580],
    [81580, 81590, 81540, 81550],
    [81550, 81585, 81545, 81575],
    [81575, 81610, 81570, 81600],
    [81600, 81635, 81595, 81625], // High #2 (double top)
    [81625, 81630, 81590, 81600],
    [81600, 81610, 81575, 81585],
    [81585, 81605, 81570, 81580],
    [81580, 81600, 81565, 81575],
    [81575, 81595, 81560, 81570],
    [81570, 81590, 81555, 81565],
    [81565, 81570, 81445, 81460], // Strong red break below EMAs & swing low
  ];
  const candles5m = make5mBars(specs);
  const lastBarMs = Date.parse(candles5m[candles5m.length - 1].date);
  const now = lastBarMs + 5 * 60_000 + 10_000;
  const snapshots = [
    { ts: now - 5 * 60_000, pcr: 1.15 },
    { ts: now - 5_000, pcr: 1.07 },
  ];

  const res = evaluateVReversal({
    candles5m,
    snapshots,
    spot: 81460,
    pcr: 1.07,
    now,
    isIndex: true,
  });

  assert.equal(res.triggered, true);
  assert.equal(res.type, "BEARISH_V_REVERSAL");
  assert.equal(res.side, "PE");
  assert.equal(res.direction, -1);
  assert.equal(res.pcrDelta, -0.08);
});

test("evaluateVReversal blocks excessive stop distance via RISK_BOUNDS", () => {
  const candles5m = buildBullishReversalBars();
  const last = candles5m[candles5m.length - 1];
  // Huge 450-pt candle exceeds 0.40% (~327 pts) max index risk
  candles5m[candles5m.length - 1] = {
    ...last,
    open: 81560,
    high: 82010,
    low: 81550,
    close: 82000,
  };
  const lastBarMs = Date.parse(last.date);
  const now = lastBarMs + 5 * 60_000 + 10_000;
  const snapshots = [
    { ts: now - 5 * 60_000, pcr: 0.94 },
    { ts: now - 5_000, pcr: 1.05 },
  ];

  const res = evaluateVReversal({
    candles5m,
    snapshots,
    spot: 82000,
    pcr: 1.05,
    now,
    isIndex: true,
  });

  assert.equal(res.triggered, false);
  assert.equal(res.stage, "RISK_BOUNDS");
});

test("computePcrShift rejects stale PCR snapshots older than maxLookbackMs", () => {
  const now = Date.parse("2026-12-31T08:00:00.000Z");
  const staleSnapshots = [
    { ts: now - 35 * 60_000, pcr: 0.94 },
    { ts: now - 30 * 60_000, pcr: 1.05 },
  ];
  const shift = computePcrShift(staleSnapshots, { now });
  assert.equal(shift.ok, false);
  assert.equal(shift.delta, null);
});

test("evaluateVReversal rejects a stop that is on the wrong side of live spot", () => {
  const candles5m = buildBullishReversalBars();
  const lastBarMs = Date.parse(candles5m[candles5m.length - 1].date);
  const now = lastBarMs + 5 * 60_000 + 10_000;
  const snapshots = [
    { ts: now - 5 * 60_000, pcr: 0.94 },
    { ts: now - 5_000, pcr: 1.05 },
  ];

  // Live spot 81480 is already BELOW the reclaim stop (81540)
  const res = evaluateVReversal({
    candles5m,
    snapshots,
    spot: 81480,
    pcr: 1.05,
    now,
    isIndex: true,
  });
  assert.equal(res.triggered, false);
  assert.equal(res.stage, "RISK_BOUNDS");
});

test("evaluateVReversal rejects commodity entries at or after 23:20 IST square-off cutoff", () => {
  const startIso = "2026-12-31T16:10:00.000Z"; // 21:40 IST -> 20th bar opens 23:15 IST
  const specs = buildBullishReversalBars().map((b) => [b.open, b.high, b.low, b.close]);
  const candles5m = make5mBars(specs, startIso);
  // Push last bar to 23:20 IST (17:50 UTC)
  candles5m[candles5m.length - 1] = {
    ...candles5m[candles5m.length - 1],
    date: "2026-12-31T17:50:00.000Z",
  };
  const now = Date.parse("2026-12-31T17:55:10.000Z");
  const snapshots = [
    { ts: now - 5 * 60_000, pcr: 0.94 },
    { ts: now - 5_000, pcr: 1.05 },
  ];

  const res = evaluateVReversal({
    candles5m,
    snapshots,
    spot: 81670,
    pcr: 1.05,
    now,
    isIndex: false,
    isCommodity: true,
  });
  assert.equal(res.triggered, false);
  assert.equal(res.stage, "OUTSIDE_WINDOW");
});

test("replay of 2026-12-31 SENSEX OI log detects the V-shape recovery without false morning CE triggers", () => {
  const logPath = path.resolve("data/oi-logs/SENSEX/2026-12-31.jsonl");
  if (!fs.existsSync(logPath)) return;

  const rows = fs
    .readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((r) => Number.isFinite(r.spot) && r.spot > 0 && Number.isFinite(r.pcr));

  // Build 5m OHLC buckets chronologically from logged snapshots
  const bucketMs = 5 * 60_000;
  const map = new Map();
  for (const r of rows) {
    const ts = Date.parse(r.ts);
    const b = Math.floor(ts / bucketMs) * bucketMs;
    if (!map.has(b)) {
      map.set(b, { date: new Date(b).toISOString(), open: r.spot, high: r.spot, low: r.spot, close: r.spot, volume: 0 });
    } else {
      const k = map.get(b);
      k.high = Math.max(k.high, r.spot);
      k.low = Math.min(k.low, r.spot);
      k.close = r.spot;
    }
  }
  const allBars = [...map.values()].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

  const triggers = [];
  for (let i = 19; i < allBars.length; i++) {
    const barEndMs = Date.parse(allBars[i].date) + bucketMs;
    const now = barEndMs + 1000;
    const recentSnaps = rows.filter((r) => {
      const t = Date.parse(r.ts);
      return t <= now && t >= now - 15 * 60_000;
    });
    const res = evaluateVReversal({
      candles5m: allBars.slice(0, i + 1),
      snapshots: recentSnaps,
      spot: allBars[i].close,
      pcr: recentSnaps.at(-1)?.pcr ?? null,
      now,
      isIndex: true,
    });
    if (res.triggered) {
      const ist = new Date(Date.parse(allBars[i].date)).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour12: false });
      triggers.push({ ist, type: res.type, spot: allBars[i].close, pcrDelta: res.pcrDelta });
    }
  }

  const bullTriggers = triggers.filter((t) => t.type === "BULLISH_V_REVERSAL");
  // No false bullish V-reversal during the morning downtrend (before 12:30 IST)
  assert.equal(bullTriggers.filter((t) => t.ist < "12:30:00").length, 0);
  // Detects the real afternoon V-shape recovery starting around 12:45-12:55 IST
  assert.ok(
    bullTriggers.some((t) => t.ist >= "12:40:00" && t.ist <= "13:05:00"),
    `Expected bullish V-reversal in 12:40-13:05 IST, got: ${JSON.stringify(triggers)}`,
  );
});
