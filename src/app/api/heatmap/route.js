// src/app/api/heatmap/route.js
import { NextResponse } from "next/server";
import { getSectorBreadthData } from "@/services/market/sectorBreadthService.js";
import { createRefreshThrottle } from "@/lib/server/rateLimit.js";

export const dynamic = "force-dynamic";

const checkRefreshThrottle = createRefreshThrottle({
  ipCooldownMs: 15 * 1000,
  globalCooldownMs: 10 * 1000,
});

/**
 * Route handler for GET /api/heatmap.
 * Returns live or cached NSE sector performance, constituent details, and market breadth statistics.
 * Protects the forced-refresh path (?refresh=true) against request amplification and DoS via
 * server-side IP throttling, global cooldown intervals, and in-flight request coalescing.
 *
 * @param {Request} request - Incoming Next.js API request.
 * @returns {Promise<NextResponse>} JSON response with sector breadth data or generic error.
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

    const data = await getSectorBreadthData({ forceRefresh: shouldForceRefresh });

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
    console.error("Error serving /api/heatmap:", error);
    return NextResponse.json(
      { error: "Failed to fetch sector heatmap and breadth data" },
      { status: 500 }
    );
  }
}
