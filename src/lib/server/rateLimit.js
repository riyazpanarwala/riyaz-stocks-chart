/**
 * Extracts client IP identifier from standard proxy headers for rate limiting.
 * @param {Request} request
 * @returns {string}
 */
export function getClientIdentifier(request) {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return request.headers.get("x-real-ip") || "anonymous";
}

/**
 * Creates a lightweight per-instance forced-refresh throttle (IP + global cooldown).
 * @param {object} [opts]
 * @param {number} [opts.ipCooldownMs=15000]
 * @param {number} [opts.globalCooldownMs=10000]
 * @param {number} [opts.maxEntries=500]
 */
export function createRefreshThrottle({
  ipCooldownMs = 15 * 1000,
  globalCooldownMs = 10 * 1000,
  maxEntries = 500,
} = {}) {
  const ipRateLimitMap = new Map();
  let lastGlobalRefreshTime = 0;

  function prune(now) {
    if (ipRateLimitMap.size > maxEntries) {
      for (const [ip, timestamp] of ipRateLimitMap.entries()) {
        if (now - timestamp > ipCooldownMs * 4) {
          ipRateLimitMap.delete(ip);
        }
      }
    }
  }

  return function checkRefresh(request, now = Date.now()) {
    const clientIp = getClientIdentifier(request);
    const lastClientRefresh = ipRateLimitMap.get(clientIp) || 0;
    const isClientCooldown = now - lastClientRefresh < ipCooldownMs;
    const isGlobalCooldown = now - lastGlobalRefreshTime < globalCooldownMs;

    if (isClientCooldown || isGlobalCooldown) {
      return { shouldForceRefresh: false, isThrottled: true };
    }

    ipRateLimitMap.set(clientIp, now);
    lastGlobalRefreshTime = now;
    prune(now);
    return { shouldForceRefresh: true, isThrottled: false };
  };
}
