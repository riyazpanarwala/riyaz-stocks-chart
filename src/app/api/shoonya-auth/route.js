import { NextResponse } from "next/server";
import {
  exchangeShoonyaCode,
  getShoonyaOAuthConfig,
} from "../../../lib/server/shoonyaAuth.js";

export const runtime = "nodejs";

export async function GET() {
  const { configured, authorizeUrl } = getShoonyaOAuthConfig();
  return NextResponse.json(
    { configured, authorizeUrl },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request) {
  const { code } = await request.json().catch(() => ({}));
  const result = await exchangeShoonyaCode(code);

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json({ success: true, uid: result.uid });
}
