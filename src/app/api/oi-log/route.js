import { NextResponse } from "next/server";
import { appendOiSnapshot } from "../../../lib/server/oiHistoryLogger.js";

export const dynamic = "force-dynamic";

const MAX_OI_LOG_ROWS = 500;
const MAX_OI_LOG_BYTES = 1024 * 1024; // 1 MB

export async function POST(request) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > MAX_OI_LOG_BYTES) {
    return NextResponse.json(
      { ok: false, error: "Payload too large." },
      { status: 413, headers: { "Cache-Control": "no-store" } },
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON body." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const symbol = typeof body?.symbol === "string" ? body.symbol.trim() : "";
  const rows = Array.isArray(body?.rows) ? body.rows : [];
  if (!symbol || rows.length === 0) {
    return NextResponse.json(
      { ok: false, error: "symbol and non-empty rows are required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (rows.length > MAX_OI_LOG_ROWS) {
    return NextResponse.json(
      { ok: false, error: `Too many rows (max ${MAX_OI_LOG_ROWS}).` },
      { status: 413, headers: { "Cache-Control": "no-store" } },
    );
  }

  const result = await appendOiSnapshot({
    symbol,
    expiry: body.expiry || "",
    source: body.source || "shoonya-ws",
    timestamp: body.timestamp || new Date().toISOString(),
    spot: Number(body.spot) || 0,
    rows,
  });

  return NextResponse.json(
    { ok: true, written: result.written, reason: result.reason ?? null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
