import test from "node:test";
import assert from "node:assert/strict";
import { calculateLateSessionMoves } from "../../src/engine/indicators/lateSessionMove.js";

test("calculateLateSessionMoves computes green, red, and flat moves across multiple past dates", () => {
  const minuteCandles = [
    { date: "2026-06-01T15:00:00+05:30", open: 100 },
    { date: "2026-06-01T15:15:00+05:30", open: 101 },
    { date: "2026-06-02T15:00:00+05:30", open: 200 },
    { date: "2026-06-03T15:00:00+05:30", open: 100 },
  ];
  const dailyCandles = [
    { date: "2026-06-01T00:00:00+05:30", close: 103 },
    { date: "2026-06-02T00:00:00+05:30", close: 194 },
    { date: "2026-06-03T00:00:00+05:30", close: 101.5 },
  ];

  const moves = calculateLateSessionMoves(minuteCandles, dailyCandles);
  assert.deepEqual(Object.keys(moves), ["2026-06-01", "2026-06-02", "2026-06-03"]);
  assert.equal(moves["2026-06-01"].green, true);
  assert.equal(moves["2026-06-01"].red, false);
  assert.equal(moves["2026-06-01"].percent, 3);
  assert.equal(moves["2026-06-02"].green, false);
  assert.equal(moves["2026-06-02"].red, true);
  assert.equal(moves["2026-06-02"].percent, -3);
  assert.equal(moves["2026-06-03"].green, false);
  assert.equal(moves["2026-06-03"].red, false);
  assert.equal(moves["2026-06-03"].percent, 1.5);
});

test("calculateLateSessionMoves remains compatible with a single date string and array of dates", () => {
  const minuteCandles = [
    { date: "2026-06-01T15:00:00+05:30", open: 100 },
    { date: "2026-06-02T15:00:00+05:30", open: 100 },
  ];
  const dailyCandles = [
    { date: "2026-06-01T00:00:00+05:30", close: 105 },
    { date: "2026-06-02T00:00:00+05:30", close: 95 },
  ];

  assert.deepEqual(
    Object.keys(calculateLateSessionMoves(minuteCandles, dailyCandles, "2026-06-01")),
    ["2026-06-01"]
  );
  assert.deepEqual(
    Object.keys(calculateLateSessionMoves(minuteCandles, dailyCandles, ["2026-06-02"])),
    ["2026-06-02"]
  );
});

test("calculateLateSessionMoves skips incomplete future sessions and invalid prices", () => {
  const minuteCandles = [
    { date: "2026-06-01T15:00:00+05:30", open: 0 },
    { date: "2099-06-01T15:00:00+05:30", open: 100 },
    { date: "2026-06-02T15:00:00+05:30", open: 100 },
  ];
  const dailyCandles = [
    { date: "2026-06-01T00:00:00+05:30", close: 110 },
    { date: "2099-06-01T00:00:00+05:30", close: 110 },
    { date: "2026-06-02T00:00:00+05:30", close: 102.5 },
  ];

  const moves = calculateLateSessionMoves(minuteCandles, dailyCandles);
  assert.deepEqual(Object.keys(moves), ["2026-06-02"]);
  assert.equal(moves["2026-06-02"].green, true);
});
