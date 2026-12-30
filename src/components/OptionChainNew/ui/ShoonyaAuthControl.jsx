"use client";

import React, { useEffect, useState } from "react";
import { C } from "../constants.js";

/**
 * Compact header control for connecting or reconnecting Shoonya OAuth directly
 * from the Option Chain page (outside the Option Premium tab).
 */
export function ShoonyaAuthControl({
  dataSource = "nse",
  isWsConnected = false,
  authExpired = false,
  authStatus = null,
  onConnected = null,
}) {
  const [auth, setAuth] = useState({ configured: false, authorizeUrl: null });
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null); // { ok: boolean, text: string }

  useEffect(() => {
    fetch("/api/shoonya-auth", { cache: "no-store" })
      .then((res) => res.json())
      .then((json) => setAuth({ configured: Boolean(json?.configured), authorizeUrl: json?.authorizeUrl || null }))
      .catch(() => setAuth({ configured: false, authorizeUrl: null }));
  }, []);

  // Handle OAuth redirect callback status right on the Option Chain page
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const status = url.searchParams.get("shoonya");
    if (!status) return;

    const reason = url.searchParams.get("reason");
    url.searchParams.delete("shoonya");
    url.searchParams.delete("reason");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);

    if (status === "connected") {
      setMessage({ ok: true, text: "Shoonya connected. Loading live feed…" });
      setOpen(false);
      onConnected?.();
    } else if (status === "error") {
      setMessage({ ok: false, text: reason || "Shoonya OAuth callback failed." });
      setOpen(true);
    }
  }, [onConnected]);

  const isExpired = authExpired || authStatus === "expired";
  const isLive = dataSource === "shoonya" && !isExpired;

  const buttonLabel = isExpired
    ? "Reconnect Shoonya"
    : isLive
      ? "Renew Shoonya"
      : "Login with Shoonya";
  const buttonIcon = isExpired ? "🔄" : isLive ? "⚙️" : "🔑";
  const accentColor = isExpired ? C.red : isLive ? C.muted : C.blue;
  const accentBg = isExpired ? "#2d1212" : isLive ? "transparent" : "#14253d";
  const accentBorder = isExpired ? "#7f1d1d" : isLive ? C.border : "#1d4ed8";

  const handleSubmitCode = async (e) => {
    e.preventDefault();
    if (!code.trim() || loading) return;
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch("/api/shoonya-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setMessage({ ok: false, text: json?.error || "Could not exchange authorization code." });
      } else {
        setCode("");
        setOpen(false);
        setMessage({ ok: true, text: "Shoonya reconnected! Refreshing live data…" });
        onConnected?.();
      }
    } catch (err) {
      setMessage({ ok: false, text: err?.message || "Failed to connect Shoonya." });
    } finally {
      setLoading(false);
    }
  };

  return (
    <span style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 6 }}>
      {auth.authorizeUrl && (
        <a
          href={auth.authorizeUrl}
          title={
            isExpired
              ? "Your Shoonya daily access token has expired. Click to reconnect."
              : "Login with Shoonya OAuth for live WebSocket option chain data"
          }
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontSize: 10,
            fontWeight: 700,
            padding: "2px 9px",
            borderRadius: 4,
            background: accentBg,
            color: accentColor,
            border: `1px solid ${accentBorder}`,
            textDecoration: "none",
            cursor: "pointer",
          }}
        >
          {buttonIcon} {buttonLabel}
        </a>
      )}

      {(!isLive || !auth.authorizeUrl) && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          title={auth.configured ? "Paste Shoonya authorization code manually" : "Shoonya OAuth setup instructions"}
          style={{
            fontSize: 10,
            fontWeight: 600,
            padding: "2px 7px",
            borderRadius: 4,
            background: open ? C.surface2 : "transparent",
            color: C.muted,
            border: `1px solid ${C.border}`,
            cursor: "pointer",
          }}
        >
          {auth.authorizeUrl ? "Code" : buttonLabel}
        </button>
      )}

      {message && !open && (
        <span style={{ fontSize: 10, color: message.ok ? C.green : C.yellow, fontWeight: 600 }}>
          {message.text}
        </span>
      )}

      {open && (
        <div
          style={{
            position: "absolute",
            top: "calc(100% + 6px)",
            left: 0,
            zIndex: 50,
            width: 300,
            background: C.surface,
            border: `1px solid ${C.border}`,
            borderRadius: 8,
            padding: 10,
            boxShadow: "0 10px 30px rgba(0,0,0,0.6)",
            fontSize: 11,
            color: C.text,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <b style={{ color: accentColor }}>{isExpired ? "Shoonya Token Expired" : "Connect Shoonya"}</b>
            <button
              type="button"
              onClick={() => setOpen(false)}
              style={{
                border: "none",
                background: "transparent",
                color: C.muted,
                cursor: "pointer",
                fontSize: 13,
                padding: 0,
              }}
            >
              ✕
            </button>
          </div>

          {auth.configured && auth.authorizeUrl ? (
            <>
              <div style={{ fontSize: 10, color: C.muted, marginBottom: 8 }}>
                Click <b style={{ color: C.text }}>{buttonLabel}</b>, or open in a new tab and paste the authorization code below:
              </div>
              <form onSubmit={handleSubmitCode} style={{ display: "flex", gap: 6 }}>
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Paste auth code"
                  autoComplete="off"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: "4px 7px",
                    borderRadius: 5,
                    border: `1px solid ${C.border}`,
                    background: C.bg,
                    color: C.text,
                    fontSize: 11,
                  }}
                />
                <button
                  type="submit"
                  disabled={loading || !code.trim()}
                  style={{
                    padding: "4px 9px",
                    borderRadius: 5,
                    border: 0,
                    background: C.blue,
                    color: "#000",
                    fontWeight: 700,
                    fontSize: 10,
                    cursor: loading || !code.trim() ? "not-allowed" : "pointer",
                    opacity: loading || !code.trim() ? 0.6 : 1,
                  }}
                >
                  {loading ? "…" : "Save"}
                </button>
              </form>
            </>
          ) : (
            <div style={{ fontSize: 10, color: C.muted }}>
              Add <code>SHOONYA_CLIENT_ID</code> and <code>SHOONYA_SECRET_CODE</code> to <code>.env</code> for 1-click OAuth login, or update <code>SHOONYA_UID</code> and <code>SHOONYA_ACCESS_TOKEN</code>.
            </div>
          )}

          {message && (
            <div style={{ fontSize: 10, color: message.ok ? C.green : C.yellow, marginTop: 6 }}>
              {message.text}
            </div>
          )}
        </div>
      )}
    </span>
  );
}
