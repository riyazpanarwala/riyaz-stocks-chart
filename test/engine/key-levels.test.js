import test from "node:test";
import assert from "node:assert/strict";
import { calculateKeyLevels } from "../../src/engine/indicators/keyLevels.js";

test("calculateKeyLevels returns null when fewer than 2 trading days exist", () => {
  assert.equal(calculateKeyLevels([]), null);
  assert.equal(
    calculateKeyLevels([
      { date: "2026-12-30T04:00:00Z", high: 105, low: 95, close: 100 },
      { date: "2026-12-30T05:00:00Z", high: 110, low: 98, close: 108 },
    ]),
    null,
  );
});

test("calculateKeyLevels computes PDH/PDL/PDC and classic pivots from previous IST day", () => {
  const levels = calculateKeyLevels([
    { date: "2026-12-29T04:00:00Z", high: 200, low: 180, close: 190 },
    { date: "2026-12-29T09:00:00Z", high: 210, low: 185, close: 195 },
    { date: "2026-12-30T04:00:00Z", high: 220, low: 192, close: 215 },
  ]);

  assert.equal(levels.prevDay, "2026-12-29");
  assert.equal(levels.pdh, 210);
  assert.equal(levels.pdl, 180);
  assert.equal(levels.pdc, 195);
  assert.equal(levels.pivot, 195);
  assert.equal(levels.r1, 210);
  assert.equal(levels.s1, 180);
  assert.equal(levels.r2, 225);
  assert.equal(levels.s2, 165);
});
