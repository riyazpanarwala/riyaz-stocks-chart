import { NextResponse } from "next/server";
import { exchangeShoonyaCode } from "../../../lib/server/shoonyaAuth.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RETURN_PATH = "/optionchain";

function redirectWithStatus(request, params) {
  const target = new URL(RETURN_PATH, request.url);
  for (const [key, value] of Object.entries(params)) {
    if (value) target.searchParams.set(key, value);
  }
  return NextResponse.redirect(target, 302);
}

export async function GET(request) {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const oauthError = searchParams.get("error") || searchParams.get("error_description");

  if (oauthError) {
    return redirectWithStatus(request, {
      shoonya: "error",
      reason: oauthError.slice(0, 160),
    });
  }

  if (!code) {
    return redirectWithStatus(request, {
      shoonya: "error",
      reason: "Missing authorization code in Shoonya redirect URL.",
    });
  }

  const result = await exchangeShoonyaCode(code);
  if (!result.ok) {
    return redirectWithStatus(request, {
      shoonya: "error",
      reason: result.error.slice(0, 160),
    });
  }

  return redirectWithStatus(request, { shoonya: "connected" });
}
