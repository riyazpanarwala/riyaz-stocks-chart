import { NextResponse } from "next/server";

/**
 * Constant-time string comparison to prevent timing attacks.
 */
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

/**
 * Validates a screener session cookie against authorized passcodes using Web Crypto HMAC-SHA256.
 */
async function isValidCookieToken(token, passcodes, salt) {
  if (!token || !salt || passcodes.length === 0) return false;
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(salt),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );

    for (const pass of passcodes) {
      const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(`auth:${pass}`));
      const hex = Array.from(new Uint8Array(sig))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      if (safeEqual(hex, token)) {
        return true;
      }
    }
  } catch {
    // ignore crypto errors and fail closed
  }
  return false;
}

export async function proxy(request) {
  const { pathname } = request.nextUrl;

  // Paths requiring protection
  // Exempt OAuth callback so external Shoonya redirects can complete code exchange
  const isOAuthCallback = pathname === "/api/shoonya-callback";
  const isShoonyaRoute = pathname.startsWith("/api/shoonya-") && !isOAuthCallback;
  const isProtectedApiRoute =
    pathname === "/api/option-premium"
    || pathname === "/api/btst-scan"
    || pathname === "/api/oi-log";
  const protectAll = process.env.PROTECT_ALL_ROUTES === "true";

  if (isOAuthCallback || (!isShoonyaRoute && !isProtectedApiRoute && !protectAll)) {
    return NextResponse.next();
  }

  // When Shoonya credentials are not configured on the server, short-circuit
  // read-only status/fallback endpoints so public pages (like /optionchain)
  // fall back silently without triggering 401 auth errors.
  if (isShoonyaRoute && !protectAll && request.method === "GET") {
    const hasShoonyaToken = Boolean(
      process.env.SHOONYA_UID?.trim() && process.env.SHOONYA_ACCESS_TOKEN?.trim(),
    );
    const hasShoonyaOAuth = Boolean(
      process.env.SHOONYA_CLIENT_ID?.trim() && process.env.SHOONYA_SECRET_CODE?.trim(),
    );

    if (pathname === "/api/shoonya-chain" && !hasShoonyaToken) {
      return NextResponse.json(
        { ok: false, fallback: true, authExpired: false, shoonyaStatus: "missing" },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (pathname === "/api/shoonya-auth" && !hasShoonyaOAuth) {
      return NextResponse.json(
        { configured: false, authorizeUrl: null },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (pathname === "/api/shoonya-ws" && !hasShoonyaToken) {
      return NextResponse.json(
        { ok: false, configured: false, mode: "server-stream" },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const expectedUser = (process.env.AUTH_USER || "admin").trim();
  const authPassword = process.env.AUTH_PASSWORD?.trim();
  const screenerPasswords = (process.env.SCREENER_PASSWORDS || "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const screenerSalt = process.env.SCREENER_SECRET_SALT?.trim();

  // Allowed passwords: either AUTH_PASSWORD or any entry in SCREENER_PASSWORDS
  const allowedPasswords = [
    ...(authPassword ? [authPassword] : []),
    ...screenerPasswords,
  ];

  // If no authentication is configured on the server
  if (allowedPasswords.length === 0) {
    if (process.env.NODE_ENV === "production") {
      return new NextResponse(
        JSON.stringify({ error: "Access denied. Server authentication is not configured in production." }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }
    // Allow in local development mode
    return NextResponse.next();
  }

  // 1. Check HTTP Basic Auth Header
  const authHeader = request.headers.get("authorization") || "";
  if (authHeader.startsWith("Basic ")) {
    try {
      const b64 = authHeader.slice(6).trim();
      const decoded = atob(b64);
      const colonIdx = decoded.indexOf(":");
      if (colonIdx !== -1) {
        const user = decoded.slice(0, colonIdx);
        const pass = decoded.slice(colonIdx + 1);

        const isUserValid = safeEqual(user, expectedUser) || user === "";
        const isPassValid = allowedPasswords.some((p) => safeEqual(pass, p));

        if (isUserValid && isPassValid) {
          return NextResponse.next();
        }
      }
    } catch {
      // invalid basic header
    }
  }

  // 2. Check Bearer Token / API Key Header (useful for curl, scripts, webhooks)
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (allowedPasswords.some((p) => safeEqual(token, p))) {
      return NextResponse.next();
    }
  }
  const apiKey = request.headers.get("x-api-key");
  if (apiKey && allowedPasswords.some((p) => safeEqual(apiKey, p))) {
    return NextResponse.next();
  }

  // 3. Check Screener Access Token Cookie
  const cookieToken = request.cookies.get("screener_access_token")?.value;
  if (cookieToken && screenerSalt && screenerPasswords.length > 0) {
    const isCookieValid = await isValidCookieToken(cookieToken, screenerPasswords, screenerSalt);
    if (isCookieValid) {
      return NextResponse.next();
    }
  }

  // Authentication failed: return JSON 401 for API routes WITHOUT
  // WWW-Authenticate so browser fetch() calls don't pop up a native Sign-in dialog.
  const isApiRequest = pathname.startsWith("/api/");
  if (isApiRequest) {
    return new NextResponse(
      JSON.stringify({ error: "Unauthorized. Valid credentials required." }),
      {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  return new NextResponse("Authentication required", {
    status: 401,
    headers: {
      "Content-Type": "text/plain",
      "WWW-Authenticate": 'Basic realm="Secure Stock Dashboard"',
    },
  });
}

export const config = {
  matcher: [
    /*
     * Match all requests except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico, favicon.svg, apple-touch-icon.png, manifest.json, browserconfig.xml, icons/, sitemap.xml, robots.txt
     */
    "/((?!_next/static|_next/image|favicon\\.ico|favicon\\.svg|apple-touch-icon\\.png|manifest\\.json|browserconfig\\.xml|icons/|robots\\.txt|sitemap\\.xml).*)",
  ],
};
