// src/app/api/sentiment/route.js
import { NextResponse } from "next/server";
import { getMacroSentimentData } from "@/services/market/macroSentimentService.js";
import { createRefreshThrottle } from "@/lib/server/rateLimit.js";

export const dynamic = "force-dynamic";

const checkRefreshThrottle = createRefreshThrottle({
  ipCooldownMs: 15 * 1000,
  globalCooldownMs: 10 * 1000,
});

/**
 * Route handler for GET /api/sentiment.
 * Returns live or cached FII/DII institutional activity, India VIX regime classification,
 * multi-index breadth, and valuation metrics.
 *
 * @param {Request} request - Incoming Next.js API request.
 * @returns {Promise<NextResponse>} JSON response with sentiment data.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const requestedRefresh = searchParams.get("refresh") === "true";
    const now = Date.now();

    let shouldForceRefresh = false;
    let isThrottled = false;

    if (requestedRefresh) {
      ({ shouldForceRefresh, isThrottled } = checkRefreshThrottle(request, now));
    }

    const data = await getMacroSentimentData({ forceRefresh: shouldForceRefresh });

    const headers = {
      "Cache-Control": shouldForceRefresh
        ? "no-store"
        : "public, max-age=60, stale-while-revalidate=30",
    };

    if (isThrottled) {
      headers["X-RateLimit-Throttled"] = "true";
    }

    return NextResponse.json(data, {
      status: 200,
      headers,
    });
  } catch (error) {
    console.error("Error serving /api/sentiment:", error);
    return NextResponse.json(
      { error: "Failed to fetch macro sentiment and market indicators" },
      { status: 500 }
    );
  }
}
