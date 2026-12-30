import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  appendOiSnapshot,
  buildCompactOiSnapshot,
  resetOiLoggerThrottle,
} from "../../src/lib/server/oiHistoryLogger.js";

const MARKET_OPEN_NOW = Date.parse("2026-10-09T05:30:00Z"); // Friday 11:00 IST
const WEEKEND_NOW = Date.parse("2026-10-10T05:30:00Z");    // Saturday 11:00 IST

const sampleRows = [
  { strikePrice: 24450, CE: { openInterest: 10000, totalTradedVolume: 500, lastPrice: 180, change: 5 }, PE: { openInterest: 50000, totalTradedVolume: 2500, lastPrice: 70, change: -4 } },
  { strikePrice: 24500, CE: { openInterest: 30000, totalTradedVolume: 1500, lastPrice: 140, change: 4 }, PE: { openInterest: 60000, totalTradedVolume: 3000, lastPrice: 100, change: -5 } },
  { strikePrice: 24550, CE: { openInterest: 40000, totalTradedVolume: 2000, lastPrice: 105, change: 3 }, PE: { openInterest: 20000, totalTradedVolume: 1000, lastPrice: 135, change: -6 } },
];

test("buildCompactOiSnapshot computes ATM, PCR, and compact strike tuples", () => {
  const snap = buildCompactOiSnapshot({
    symbol: "nifty",
    expiry: "13-Oct-2026",
    timestamp: "2026-10-09T05:30:00.000Z",
    spot: 24510,
    rows: sampleRows,
  });
  assert.equal(snap.symbol, "NIFTY");
  assert.equal(snap.atm, 24500);
  // Total PE OI 130000 / Total CE OI 80000 = 1.625
  assert.equal(snap.pcr, 1.625);
  assert.equal(snap.strikes.length, 3);
  assert.deepEqual(snap.strikes[1], [24500, 30000, 1500, 140, 4, 60000, 3000, 100, -5]);
});

test("appendOiSnapshot writes JSONL during market hours, throttles duplicates, and skips weekends", async () => {
  resetOiLoggerThrottle();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oi-log-test-"));
  try {
    const first = await appendOiSnapshot(
      { symbol: "NIFTY", expiry: "13-Oct-2026", spot: 24510, rows: sampleRows },
      { baseDir: tmpDir, now: MARKET_OPEN_NOW },
    );
    assert.equal(first.written, true);
    assert.ok(first.filePath.endsWith(path.join("NIFTY", "2026-10-09.jsonl")));

    // Immediate second call is throttled
    const throttled = await appendOiSnapshot(
      { symbol: "NIFTY", expiry: "13-Oct-2026", spot: 24515, rows: sampleRows },
      { baseDir: tmpDir, now: MARKET_OPEN_NOW + 10_000 },
    );
    assert.equal(throttled.written, false);
    assert.equal(throttled.reason, "throttled");

    // After 61s, appends a second line
    const second = await appendOiSnapshot(
      { symbol: "NIFTY", expiry: "13-Oct-2026", spot: 24520, rows: sampleRows },
      { baseDir: tmpDir, now: MARKET_OPEN_NOW + 61_000 },
    );
    assert.equal(second.written, true);

    // Weekend is skipped unless forced
    const weekend = await appendOiSnapshot(
      { symbol: "NIFTY", expiry: "13-Oct-2026", spot: 24520, rows: sampleRows },
      { baseDir: tmpDir, now: WEEKEND_NOW },
    );
    assert.equal(weekend.written, false);
    assert.equal(weekend.reason, "outside_session");

    const lines = (await fs.readFile(first.filePath, "utf8")).trim().split("\n");
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[1]).spot, 24520);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("appendOiSnapshot deduplicates concurrent writes within the throttle window", async () => {
  resetOiLoggerThrottle();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oi-log-race-"));
  try {
    const [a, b] = await Promise.all([
      appendOiSnapshot(
        { symbol: "SENSEX", expiry: "31-DEC-2026", spot: 82860, rows: sampleRows },
        { baseDir: tmpDir, now: MARKET_OPEN_NOW },
      ),
      appendOiSnapshot(
        { symbol: "SENSEX", expiry: "31-DEC-2026", spot: 82861, rows: sampleRows },
        { baseDir: tmpDir, now: MARKET_OPEN_NOW + 25 },
      ),
    ]);

    const writtenCount = [a, b].filter((r) => r.written).length;
    assert.equal(writtenCount, 1);

    const filePath = a.filePath || b.filePath;
    const lines = (await fs.readFile(filePath, "utf8")).trim().split("\n");
    assert.equal(lines.length, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
