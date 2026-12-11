import { NextResponse } from "next/server";
import { buildShoonyaBody } from "../../../lib/server/shoonyaHttp.js";

export const runtime = "nodejs";

const SHOONYA_API = "https://api.shoonya.com/NorenWClientAPI";
const VALID_EXCH = new Set(["NFO", "BFO", "MCX", "NSE", "BSE"]);
const VALID_PRD = new Set(["M", "I", "C"]);
const VALID_PRCTYP = new Set(["LMT", "MKT", "SL-LMT", "SL-MKT"]);

// In-memory idempotency guard to prevent accidental duplicate entry orders within 60s
const recentClientKeys = new Map();
const IDEMPOTENCY_TTL_MS = 60_000;

function cleanupRecentKeys(now) {
  for (const [k, ts] of recentClientKeys.entries()) {
    if (now - ts > IDEMPOTENCY_TTL_MS) recentClientKeys.delete(k);
  }
}

async function callShoonya(endpoint, payload, accessToken, timeoutMs = 12000) {
  const body = buildShoonyaBody(payload, accessToken);
  const response = await fetch(`${SHOONYA_API}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Shoonya ${endpoint} HTTP ${response.status}`);
  }
  return response.json();
}

function getAuth() {
  const uid = process.env.SHOONYA_UID?.trim();
  const accessToken = process.env.SHOONYA_ACCESS_TOKEN?.trim();
  if (!uid || !accessToken) return null;
  return { uid, accessToken };
}

export async function GET(request) {
  const auth = getAuth();
  if (!auth) {
    return NextResponse.json(
      { ok: false, error: "Shoonya credentials not configured. Please login to Shoonya first." },
      { status: 401 },
    );
  }

  const { searchParams } = new URL(request.url);
  const action = searchParams.get("action") || "limits";

  try {
    if (action === "limits") {
      const res = await callShoonya("Limits", { uid: auth.uid, actid: auth.uid }, auth.accessToken);
      if (res?.stat !== "Ok") {
        return NextResponse.json({ ok: false, error: res?.emsg || "Failed to fetch Shoonya limits" }, { status: 502 });
      }
      const cash = parseFloat(res.cash || "0") || 0;
      const payin = parseFloat(res.payin || "0") || 0;
      const marginUsed = parseFloat(res.marginused || "0") || 0;
      const availableMargin = Math.max(0, cash + payin - marginUsed);
      return NextResponse.json({ ok: true, cash, payin, marginUsed, availableMargin }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "status") {
      const norenordno = searchParams.get("norenordno")?.trim();
      if (!norenordno) {
        return NextResponse.json({ ok: false, error: "Missing norenordno" }, { status: 400 });
      }
      const res = await callShoonya("SingleOrdHist", { uid: auth.uid, norenordno }, auth.accessToken);
      const latest = Array.isArray(res) ? res[0] : res;
      return NextResponse.json({ ok: true, order: latest ?? null }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "positions") {
      const res = await callShoonya("PositionBook", { uid: auth.uid, actid: auth.uid }, auth.accessToken);
      const list = Array.isArray(res) ? res : [];
      return NextResponse.json({ ok: true, positions: list }, { headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({ ok: false, error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err?.message || "Shoonya request failed" }, { status: 500 });
  }
}

export async function POST(request) {
  const auth = getAuth();
  if (!auth) {
    return NextResponse.json(
      { ok: false, error: "Shoonya credentials not configured. Please login to Shoonya first." },
      { status: 401 },
    );
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const { action } = body;

  try {
    if (action === "place") {
      const {
        exch = "NFO",
        tsym,
        qty,
        trantype = "B",
        prd = "M",
        prctyp = "LMT",
        prc = 0,
        trgprc = null,
        clientOrderKey = null,
      } = body;

      if (!VALID_EXCH.has(exch) || !tsym || !(Number(qty) > 0)) {
        return NextResponse.json({ ok: false, error: "Invalid exchange, trading symbol, or quantity." }, { status: 400 });
      }
      if (!VALID_PRD.has(prd) || !VALID_PRCTYP.has(prctyp)) {
        return NextResponse.json({ ok: false, error: "Invalid product or price type." }, { status: 400 });
      }

      if (clientOrderKey) {
        const now = Date.now();
        cleanupRecentKeys(now);
        if (recentClientKeys.has(clientOrderKey)) {
          return NextResponse.json(
            { ok: false, error: "Duplicate order blocked (already submitted within the last 60s)." },
            { status: 409 },
          );
        }
        recentClientKeys.set(clientOrderKey, now);
      }

      const payload = {
        uid: auth.uid,
        actid: auth.uid,
        exch,
        tsym,
        qty: String(Math.floor(Number(qty))),
        prc: prctyp === "MKT" || prctyp === "SL-MKT" ? "0" : String(prc),
        dscqty: "0",
        prd,
        trantype: trantype === "S" ? "S" : "B",
        prctyp,
        ret: "DAY",
        ordersource: "API",
      };
      if (trgprc !== null && trgprc !== undefined && Number(trgprc) > 0) {
        payload.trgprc = String(trgprc);
      }

      const res = await callShoonya("PlaceOrder", payload, auth.accessToken);
      if (res?.stat !== "Ok" || !res?.norenordno) {
        if (clientOrderKey) recentClientKeys.delete(clientOrderKey);
        return NextResponse.json(
          { ok: false, error: res?.emsg || "Shoonya rejected PlaceOrder", raw: res },
          { status: 502 },
        );
      }

      return NextResponse.json({ ok: true, norenordno: res.norenordno, raw: res });
    }

    if (action === "modify") {
      const { norenordno, exch = "NFO", tsym, qty, prctyp = "SL-LMT", prc, trgprc } = body;
      if (!norenordno || !tsym || !(Number(qty) > 0)) {
        return NextResponse.json({ ok: false, error: "Missing norenordno, tsym, or qty for modify." }, { status: 400 });
      }
      const payload = {
        uid: auth.uid,
        exch,
        norenordno: String(norenordno),
        tsym,
        qty: String(Math.floor(Number(qty))),
        prctyp,
        prc: prctyp === "MKT" || prctyp === "SL-MKT" ? "0" : String(prc),
      };
      if (trgprc !== null && trgprc !== undefined && Number(trgprc) > 0) {
        payload.trgprc = String(trgprc);
      }
      const res = await callShoonya("ModifyOrder", payload, auth.accessToken);
      if (res?.stat !== "Ok") {
        return NextResponse.json(
          { ok: false, error: res?.emsg || "Shoonya rejected ModifyOrder", raw: res },
          { status: 502 },
        );
      }
      return NextResponse.json({ ok: true, norenordno: res.result || norenordno, raw: res });
    }

    if (action === "cancel") {
      const { norenordno } = body;
      if (!norenordno) {
        return NextResponse.json({ ok: false, error: "Missing norenordno for cancel." }, { status: 400 });
      }
      const res = await callShoonya("CancelOrder", { uid: auth.uid, norenordno: String(norenordno) }, auth.accessToken);
      if (res?.stat !== "Ok") {
        return NextResponse.json(
          { ok: false, error: res?.emsg || "Shoonya rejected CancelOrder", raw: res },
          { status: 502 },
        );
      }
      return NextResponse.json({ ok: true, norenordno, raw: res });
    }

    if (action === "exit") {
      const { exch = "NFO", tsym, qty, prd = "M", prctyp = "MKT", prc = 0, slOrderNo = null } = body;
      if (!VALID_EXCH.has(exch) || !tsym || !(Number(qty) > 0)) {
        return NextResponse.json({ ok: false, error: "Invalid exit order parameters." }, { status: 400 });
      }

      // Cancel pending SL order first so we never double-sell
      if (slOrderNo) {
        try {
          await callShoonya("CancelOrder", { uid: auth.uid, norenordno: String(slOrderNo) }, auth.accessToken);
        } catch {
          // Best-effort cancel: SL order may already be completed or cancelled
        }
      }

      const res = await callShoonya(
        "PlaceOrder",
        {
          uid: auth.uid,
          actid: auth.uid,
          exch,
          tsym,
          qty: String(Math.floor(Number(qty))),
          prc: prctyp === "MKT" ? "0" : String(prc),
          dscqty: "0",
          prd,
          trantype: "S",
          prctyp,
          ret: "DAY",
          ordersource: "API",
        },
        auth.accessToken,
      );

      if (res?.stat !== "Ok" || !res?.norenordno) {
        return NextResponse.json(
          { ok: false, error: res?.emsg || "Shoonya rejected Exit PlaceOrder", raw: res },
          { status: 502 },
        );
      }
      return NextResponse.json({ ok: true, norenordno: res.norenordno, raw: res });
    }

    return NextResponse.json({ ok: false, error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err?.message || "Shoonya order call failed" }, { status: 500 });
  }
}
