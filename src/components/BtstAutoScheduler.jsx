// src/components/BtstAutoScheduler.jsx
"use client";

import { useEffect } from "react";

const STORAGE_KEY = "btst_auto_scan_date";
const CHECK_INTERVAL_MS = 30_000;

function getIstClock() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    minutes: Number(map.hour) * 60 + Number(map.minute),
  };
}

export default function BtstAutoScheduler() {
  useEffect(() => {
    let cancelled = false;

    const checkAndTrigger = async () => {
      if (cancelled) return;
      const { dateKey, minutes } = getIstClock();
      // Trigger once per trading day between 15:15 and 15:25 IST
      if (minutes < 15 * 60 + 15 || minutes > 15 * 60 + 25) return;

      try {
        if (window.localStorage.getItem(STORAGE_KEY) === dateKey) return;
      } catch {
        // Ignore storage errors; server lock still prevents duplicates
      }

      try {
        const res = await fetch("/api/btst-scan", { method: "POST" });
        const data = await res.json().catch(() => null);
        if (
          res.status === 503 ||
          data?.started ||
          data?.alreadyRanToday ||
          data?.alreadyRunning ||
          data?.skipped
        ) {
          try {
            window.localStorage.setItem(STORAGE_KEY, dateKey);
          } catch {
            // Ignore storage errors
          }
        }
      } catch {
        // Retry on next tick within the window
      }
    };

    checkAndTrigger();
    const id = setInterval(checkAndTrigger, CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  return null;
}
