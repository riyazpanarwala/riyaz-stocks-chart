import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildShoonyaBody } from "./shoonyaHttp.js";

export function getShoonyaOAuthConfig() {
  const clientId = process.env.SHOONYA_CLIENT_ID?.trim();
  const secretCode = process.env.SHOONYA_SECRET_CODE?.trim();
  const configured = Boolean(clientId && secretCode);
  return {
    configured,
    clientId,
    secretCode,
    authorizeUrl: clientId
      ? `https://api.shoonya.com/OAuthlogin/authorize/oauth?client_id=${encodeURIComponent(clientId)}`
      : null,
  };
}

export function updateEnvValue(contents, key, value) {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, "m");
  return pattern.test(contents)
    ? contents.replace(pattern, line)
    : `${contents.trimEnd()}\n${line}\n`;
}

/**
 * Exchanges a Shoonya OAuth authorization code for a daily access token,
 * writes SHOONYA_UID and SHOONYA_ACCESS_TOKEN to local .env, and updates
 * process.env in memory so no server restart is needed.
 */
export async function exchangeShoonyaCode(rawCode) {
  const { configured, clientId, secretCode } = getShoonyaOAuthConfig();
  if (!configured) {
    return {
      ok: false,
      status: 503,
      error: "Add SHOONYA_CLIENT_ID and SHOONYA_SECRET_CODE to your local .env first.",
    };
  }

  const code = typeof rawCode === "string" ? rawCode.trim() : "";
  if (!code) {
    return {
      ok: false,
      status: 400,
      error: "Missing authorization code from Shoonya.",
    };
  }

  const checksum = createHash("sha256")
    .update(`${clientId}${secretCode}${code}`)
    .digest("hex");
  const body = buildShoonyaBody({ code, checksum });

  try {
    const response = await fetch("https://api.shoonya.com/NorenWClientAPI/GenAcsTok", {
      method: "POST",
      headers: { "Content-Type": "text/plain", Accept: "application/json" },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });

    const result = await response.json();
    if (!response.ok || result?.stat !== "Ok" || !result?.susertoken) {
      return {
        ok: false,
        status: 502,
        error:
          result?.emsg ||
          "Shoonya could not exchange that code. Generate a fresh code and try again.",
      };
    }

    const uid = result.uid || clientId;
    const envPath = path.join(process.cwd(), ".env");
    let contents = "";
    try {
      contents = await readFile(envPath, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    contents = updateEnvValue(contents, "SHOONYA_UID", uid);
    contents = updateEnvValue(contents, "SHOONYA_ACCESS_TOKEN", result.susertoken);
    await writeFile(envPath, contents, { encoding: "utf8", mode: 0o600 });

    process.env.SHOONYA_UID = uid;
    process.env.SHOONYA_ACCESS_TOKEN = result.susertoken;

    return { ok: true, uid };
  } catch (error) {
    console.error("Shoonya OAuth token exchange failed:", error.message);
    return {
      ok: false,
      status: 502,
      error: "Could not reach Shoonya or save the token to .env.",
    };
  }
}
