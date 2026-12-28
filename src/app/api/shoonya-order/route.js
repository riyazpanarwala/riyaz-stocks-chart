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

function isOptionPosition(pos) {
  if (!pos) return false;
  const exch = String(pos.exch || "").toUpperCase();
  if (!["NFO", "BFO", "MCX"].includes(exch)) return false;
  const netQty = parseInt(pos.netqty || "0", 10);
  if (!Number.isFinite(netQty) || netQty === 0) return false;
  const inst = String(pos.instname || "").toUpperCase();
  if (inst.startsWith("OPT")) return true;
  if (inst.startsWith("FUT")) return false;
  return /(CE|PE)$/i.test(String(pos.tsym || "")) || /\d+(C|P)\d+$/i.test(String(pos.tsym || ""));
}

function isPendingOptionOrder(ord) {
  if (!ord) return false;
  const exch = String(ord.exch || "").toUpperCase();
  if (!["NFO", "BFO", "MCX"].includes(exch)) return false;
  const status = String(ord.status || "").toUpperCase();
  if (!["OPEN", "PENDING", "TRIGGER_PENDING", "AFTER_MARKET_ORDER_REQ_RECEIVED"].includes(status)) return false;
  const inst = String(ord.instname || "").toUpperCase();
  if (inst.startsWith("FUT")) return false;
  return inst.startsWith("OPT") || /(CE|PE)$/i.test(String(ord.tsym || "")) || /\d+(C|P)\d+$/i.test(String(ord.tsym || ""));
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

    if (action === "open-options") {
      const [posRes, ordRes] = await Promise.all([
        callShoonya("PositionBook", { uid: auth.uid, actid: auth.uid }, auth.accessToken),
        callShoonya("OrderBook", { uid: auth.uid }, auth.accessToken),
      ]);
      const positions = (Array.isArray(posRes) ? posRes : [])
        .filter(isOptionPosition)
        .map((p) => ({
          exch: p.exch,
          tsym: p.tsym,
          prd: p.prd || "M",
          netqty: parseInt(p.netqty || "0", 10),
          rpnl: parseFloat(p.rpnl || "0") || 0,
          urmtom: parseFloat(p.urmtom || "0") || 0,
        }));
      const pendingOrders = (Array.isArray(ordRes) ? ordRes : [])
        .filter(isPendingOptionOrder)
        .map((o) => ({
          norenordno: o.norenordno,
          exch: o.exch,
          tsym: o.tsym,
          qty: parseInt(o.qty || "0", 10),
          trantype: o.trantype,
          status: o.status,
          trgprc: o.trgprc,
        }));
      return NextResponse.json(
        { ok: true, positions, pendingOrders },
        { headers: { "Cache-Control": "no-store" } },
      );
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

    if (action === "exit-all") {
      const [posRes, ordRes] = await Promise.all([
        callShoonya("PositionBook", { uid: auth.uid, actid: auth.uid }, auth.accessToken),
        callShoonya("OrderBook", { uid: auth.uid }, auth.accessToken),
      ]);

      const pendingOrders = (Array.isArray(ordRes) ? ordRes : []).filter(isPendingOptionOrder);
      const openPositions = (Array.isArray(posRes) ? posRes : []).filter(isOptionPosition);

      const cancelledOrders = [];
      const exitedPositions = [];
      const errors = [];

      // 1. Cancel pending/SL option orders first so nothing double-executes
      for (const ord of pendingOrders) {
        try {
          const res = await callShoonya("CancelOrder", { uid: auth.uid, norenordno: String(ord.norenordno) }, auth.accessToken);
          if (res?.stat === "Ok") cancelledOrders.push(ord.norenordno);
          else errors.push(`Cancel ${ord.tsym} (#${ord.norenordno}): ${res?.emsg || "Failed"}`);
        } catch (err) {
          errors.push(`Cancel ${ord.tsym} (#${ord.norenordno}): ${err?.message || "Failed"}`);
        }
      }

      // 2. Square off every open option position at market
      for (const pos of openPositions) {
        const netQty = parseInt(pos.netqty || "0", 10);
        const exitQty = Math.abs(netQty);
        if (!(exitQty > 0)) continue;
        const trantype = netQty > 0 ? "S" : "B";
        try {
          const res = await callShoonya(
            "PlaceOrder",
            {
              uid: auth.uid,
              actid: auth.uid,
              exch: pos.exch,
              tsym: pos.tsym,
              qty: String(exitQty),
              prc: "0",
              dscqty: "0",
              prd: VALID_PRD.has(pos.prd) ? pos.prd : "M",
              trantype,
              prctyp: "MKT",
              ret: "DAY",
              ordersource: "API",
            },
            auth.accessToken,
          );
          if (res?.stat === "Ok" && res?.norenordno) {
            exitedPositions.push({ tsym: pos.tsym, qty: exitQty, trantype, norenordno: res.norenordno });
          } else {
            errors.push(`Exit ${pos.tsym}: ${res?.emsg || "Rejected"}`);
          }
        } catch (err) {
          errors.push(`Exit ${pos.tsym}: ${err?.message || "Failed"}`);
        }
      }

      return NextResponse.json({
        ok: errors.length === 0,
        cancelledOrders,
        exitedPositions,
        errors,
      });
    }

    return NextResponse.json({ ok: false, error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err?.message || "Shoonya order call failed" }, { status: 500 });
  }
}
