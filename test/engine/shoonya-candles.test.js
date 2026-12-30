import test from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { getShoonyaCandlesAction } from "../../src/app/actions/shoonyaCandles.js";
import { resolveUniverseInstrument } from "../../src/engine/config/stocksUniverse.js";
import { buildShoonyaBody } from "../../src/lib/server/shoonyaHttp.js";

function makeDailyShoonyaRows(count) {
  const rows = [];
  const start = Date.UTC(2025, 0, 1);
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  for (let i = 0; i < count; i++) {
    const d = new Date(start + i * 86_400_000);
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const mmm = months[d.getUTCMonth()];
    const yyyy = d.getUTCFullYear();
    rows.push({
      time: `${dd}-${mmm}-${yyyy}`,
      into: "100",
      inth: "105",
      intl: "98",
      intc: "102",
      intv: "1000",
    });
  }
  return rows;
}

test("getShoonyaCandlesAction escapes '&' as \\u0026 in jData for symbols like ARE&M", async (t) => {
  const prevUid = process.env.SHOONYA_UID;
  const prevToken = process.env.SHOONYA_ACCESS_TOKEN;
  process.env.SHOONYA_UID = "TEST_UID";
  process.env.SHOONYA_ACCESS_TOKEN = "TEST_TOKEN";

  const capturedBodies = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    capturedBodies.push({ url: String(url), body: String(init?.body || "") });
    if (String(url).endsWith("/SearchScrip")) {
      return {
        ok: true,
        json: async () => ({
          stat: "Ok",
          values: [{ tsym: "ARE&M-EQ", token: "1001" }],
        }),
      };
    }
    if (String(url).endsWith("/EODChartData")) {
      return {
        ok: true,
        json: async () => makeDailyShoonyaRows(80),
      };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  });

  try {
    const res = await getShoonyaCandlesAction({
      type: "historical",
      instrumentKey: "NSE_EQ|INE885A01032",
      interval: "weeks",
      fromDate: "2024-12-09",
      toDate: "2026-12-09",
    });

    assert.equal(res.status, "success");
    assert.equal(res.source, "shoonya");
    assert.equal(res.data.candles.length, 80);
    assert.equal(capturedBodies.length, 2);

    for (const req of capturedBodies) {
      assert.ok(req.body.startsWith("jData={"), "jData must stay raw JSON starting with '{' for Shoonya");
      const params = new URLSearchParams(req.body);
      assert.equal(params.get("jKey"), "TEST_TOKEN");
      const parsed = JSON.parse(params.get("jData"));
      assert.equal(parsed.uid, "TEST_UID");
    }

    const searchPayload = JSON.parse(new URLSearchParams(capturedBodies[0].body).get("jData"));
    assert.equal(searchPayload.stext, "ARE&M");
    assert.ok(!capturedBodies[0].body.includes("ARE&M"), "raw '&' must be escaped inside jData");
    assert.ok(capturedBodies[0].body.includes("ARE\\u0026M"));

    const eodPayload = JSON.parse(new URLSearchParams(capturedBodies[1].body).get("jData"));
    assert.equal(eodPayload.sym, "NSE:ARE&M-EQ");
    assert.ok(!capturedBodies[1].body.includes("ARE&M"), "raw '&' must be escaped inside jData");
    assert.ok(capturedBodies[1].body.includes("ARE\\u0026M"));
  } finally {
    if (prevUid === undefined) delete process.env.SHOONYA_UID;
    else process.env.SHOONYA_UID = prevUid;
    if (prevToken === undefined) delete process.env.SHOONYA_ACCESS_TOKEN;
    else process.env.SHOONYA_ACCESS_TOKEN = prevToken;
  }
});

test("getShoonyaCandlesAction resolves symbol-based equity keys to ISIN before Upstox fallback", async (t) => {
  const prevUid = process.env.SHOONYA_UID;
  const prevToken = process.env.SHOONYA_ACCESS_TOKEN;
  process.env.SHOONYA_UID = "TEST_UID";
  process.env.SHOONYA_ACCESS_TOKEN = "TEST_TOKEN";

  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/SearchScrip")) {
      return {
        ok: true,
        json: async () => ({
          stat: "Ok",
          values: [{ tsym: "HEGAM-EQ", token: "2002" }],
        }),
      };
    }
    if (String(url).endsWith("/EODChartData")) {
      // Incomplete depth (10 candles for >200 days) -> triggers fallback to Upstox
      return {
        ok: true,
        json: async () => makeDailyShoonyaRows(10),
      };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  });

  const requestedUpstoxUrls = [];
  t.mock.method(axios, "get", async (url) => {
    requestedUpstoxUrls.push(String(url));
    return {
      data: {
        status: "success",
        data: {
          candles: [["2026-12-07T00:00:00+05:30", 100, 110, 95, 108, 5000, 0]],
        },
      },
    };
  });

  try {
    const res = await getShoonyaCandlesAction({
      type: "historical",
      instrumentKey: "NSE_EQ|HEGAM",
      interval: "weeks",
      fromDate: "2024-12-09",
      toDate: "2026-12-09",
    });

    assert.equal(res.status, "success");
    assert.equal(res.source, "upstox");
    assert.equal(requestedUpstoxUrls.length, 1);
    assert.ok(
      requestedUpstoxUrls[0].includes(encodeURIComponent("NSE_EQ|INE545A01024")),
      `Expected Upstox URL to use ISIN NSE_EQ|INE545A01024, got ${requestedUpstoxUrls[0]}`,
    );
  } finally {
    if (prevUid === undefined) delete process.env.SHOONYA_UID;
    else process.env.SHOONYA_UID = prevUid;
    if (prevToken === undefined) delete process.env.SHOONYA_ACCESS_TOKEN;
    else process.env.SHOONYA_ACCESS_TOKEN = prevToken;
  }
});

test("getShoonyaCandlesAction skips Upstox when an equity symbol cannot be mapped to an ISIN", async (t) => {
  const prevUid = process.env.SHOONYA_UID;
  const prevToken = process.env.SHOONYA_ACCESS_TOKEN;
  delete process.env.SHOONYA_UID;
  delete process.env.SHOONYA_ACCESS_TOKEN;

  const requestedUpstoxUrls = [];
  t.mock.method(axios, "get", async (url) => {
    requestedUpstoxUrls.push(String(url));
    throw new Error("Should not call Upstox for unresolved non-ISIN equity key");
  });

  // Also stub fetch in case yahoo-finance2 calls it; we only assert Upstox wasn't called
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Offline stub");
  });

  try {
    const res = await getShoonyaCandlesAction({
      type: "historical",
      instrumentKey: "NSE_EQ|NONEXISTENT&CORP",
      interval: "weeks",
      fromDate: "2024-12-09",
      toDate: "2026-12-09",
    });

    assert.equal(requestedUpstoxUrls.length, 0);
    assert.equal(res.error, true);
  } finally {
    if (prevUid === undefined) delete process.env.SHOONYA_UID;
    else process.env.SHOONYA_UID = prevUid;
    if (prevToken === undefined) delete process.env.SHOONYA_ACCESS_TOKEN;
    else process.env.SHOONYA_ACCESS_TOKEN = prevToken;
  }
});

test("Nifty 500 symbols with '&' or incomplete Shoonya history resolve to valid NSE_EQ|ISIN keys", () => {
  const expected = {
    "ARE&M": "NSE_EQ|INE885A01032",
    "GVT&D": "NSE_EQ|INE200A01026",
    HEGAM: "NSE_EQ|INE545A01024",
    ICICILIFE: "NSE_EQ|INE726G01019",
    "J&KBANK": "NSE_EQ|INE168A01041",
    "M&MFIN": "NSE_EQ|INE774D01024",
    "M&M": "NSE_EQ|INE101A01026",
    STLTECH: "NSE_EQ|INE089C01029",
  };

  for (const [symbol, expectedKey] of Object.entries(expected)) {
    const resolved = resolveUniverseInstrument(symbol, { exchange: "NSE" });
    assert.equal(resolved.instrumentKey, expectedKey);
  }
});

test("buildShoonyaBody escapes '&' as \\u0026 with and without jKey", () => {
  const withKey = buildShoonyaBody({ uid: "U1", stext: "M&M 1200 CE" }, "TOK123");
  assert.ok(withKey.startsWith("jData={"));
  assert.ok(!withKey.includes("M&M"));
  const params = new URLSearchParams(withKey);
  assert.equal(params.get("jKey"), "TOK123");
  assert.deepEqual(JSON.parse(params.get("jData")), { uid: "U1", stext: "M&M 1200 CE" });

  const withoutKey = buildShoonyaBody({ code: "A&B", checksum: "abc" });
  assert.equal(withoutKey, 'jData={"code":"A\\u0026B","checksum":"abc"}');
});
