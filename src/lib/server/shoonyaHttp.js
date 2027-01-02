export const SHOONYA_API = "https://api.shoonya.com/NorenWClientAPI";

/**
 * Builds the `jData=...(&jKey=...)` POST body expected by Shoonya NorenWClientAPI.
 *
 * Shoonya rejects percent-encoded JSON delimiters (`%7B`), so raw JSON is preserved
 * while `&` inside values (e.g. `M&M`, `ARE&M`) is escaped as `\u0026` so it does
 * not split the form-encoded parameter boundary.
 */
export function buildShoonyaBody(payload, accessToken) {
  const serializedPayload = JSON.stringify(payload).replace(/&/g, "\\u0026");
  if (accessToken === undefined || accessToken === null) {
    return `jData=${serializedPayload}`;
  }
  return `jData=${serializedPayload}&jKey=${encodeURIComponent(accessToken)}`;
}

/**
 * Calls a Shoonya NorenWClientAPI endpoint with consistent headers, timeout, and error handling.
 */
export async function callShoonya(
  endpoint,
  payload,
  accessToken,
  timeoutMs = 15000,
  contentType = "application/x-www-form-urlencoded",
) {
  const body = buildShoonyaBody(payload, accessToken);
  const response = await fetch(`${SHOONYA_API}/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": contentType, Accept: "application/json" },
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Shoonya ${endpoint} HTTP ${response.status}`);
  }
  return response.json();
}
