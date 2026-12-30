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
