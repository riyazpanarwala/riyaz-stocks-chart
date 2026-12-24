import { useState, useEffect, useMemo } from "react";
import { pushSnapshot, detectBreakouts } from "../utils/breakoutDetector.js";
import { isFresh, marketTimestamp } from "../utils/tradeRules.js";
import { sessionDate } from "../utils/analysis.js";

const STORAGE_PREFIX = "oc_snapshots_v1:";
const MAX_STORED_AGE_MS = 15 * 60_000;

function loadSnapshots(storageKey, contractKey, now) {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = (Number.isFinite(now) ? now : Date.now()) - MAX_STORED_AGE_MS;
    return parsed.filter(
      (s) => s && s.contractKey === contractKey && Number.isFinite(s.ts) && s.ts >= cutoff,
    );
  } catch {
    return [];
  }
}

function saveSnapshots(storageKey, snapshots) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(snapshots));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function pruneOldSnapshotKeys(todayDate) {
  if (typeof window === "undefined" || !todayDate) return;
  try {
    const suffix = `:${todayDate}`;
    const toRemove = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(STORAGE_PREFIX) && !key.endsWith(suffix)) {
        toRemove.push(key);
      }
    }
    toRemove.forEach((key) => window.localStorage.removeItem(key));
  } catch {
    // Ignore storage errors
  }
}

export function useSnapshotHistory({ rows, underlyingValue, atm, pcr, maxPain, instrument, activeExpiry,
  timestamp, candles, now, marketOpen }) {
  const todayDate=sessionDate(now);
  const contractKey=instrument.symbol+":"+activeExpiry+":"+todayDate;
  const storageKey=STORAGE_PREFIX+contractKey;
  const [history,setHistory]=useState(()=>loadSnapshots(storageKey,contractKey,now));

  useEffect(()=>{
    pruneOldSnapshotKeys(todayDate);
    setHistory(loadSnapshots(storageKey,contractKey,now));
  },[storageKey,contractKey,todayDate]);

  useEffect(()=>{
    if(!marketOpen || !rows?.length || !(underlyingValue>0) || !isFresh(timestamp,now)) return;
    setHistory(old=>{
      const base=old.filter(s=>s.contractKey===contractKey);
      const next=pushSnapshot(base,{rows,spot:underlyingValue,atm,pcr,ts:marketTimestamp(timestamp),contractKey});
      if(next!==base) saveSnapshots(storageKey,next);
      return next;
    });
  },[rows,underlyingValue,atm,pcr,timestamp,contractKey,storageKey,now,marketOpen]);

  const breakoutSignals=useMemo(()=>detectBreakouts({rows,spot:underlyingValue,pcr,maxPain,
    snapshots:history.filter(s=>s.contractKey===contractKey),candles,timestamp,now,marketOpen}),
    [rows,underlyingValue,pcr,maxPain,history,contractKey,candles,timestamp,now,marketOpen]);
  return {breakoutSignals, snapshots: history.filter((snapshot) => snapshot.contractKey === contractKey)};
}
