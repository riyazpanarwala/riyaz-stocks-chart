// src/app/api/btst-scan/route.js
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { NextResponse } from "next/server";
import { isHoliday } from "../../../components/utils/indianstockmarket.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATE_DIR = path.join(process.cwd(), "data", "cache", "btst-shoonya");
const STATE_FILE = path.join(STATE_DIR, "last-auto-run.json");

function getIstParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    hour: Number(map.hour),
    minute: Number(map.minute),
    hhmm: `${map.hour}:${map.minute}`,
  };
}

async function readState() {
  try {
    const raw = await fs.readFile(STATE_FILE, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function writeState(state) {
  await fs.mkdir(STATE_DIR, { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
}

function isWithinWindow({ hour, minute }) {
  const mins = hour * 60 + minute;
  return mins >= 15 * 60 + 15 && mins <= 15 * 60 + 25;
}

export async function GET() {
  const ist = getIstParts();
  const state = await readState();
  const running = Boolean(globalThis.__btstAutoScanRunning);
  return NextResponse.json({
    date: ist.dateKey,
    istTime: ist.hhmm,
    inWindow: isWithinWindow(ist),
    isHoliday: isHoliday(new Date()),
    running,
    alreadyRanToday: state?.date === ist.dateKey,
    lastRun: state,
  });
}

export async function POST(request) {
  if (process.env.VERCEL) {
    return NextResponse.json(
      { started: false, skipped: true, reason: "BTST child-process scan is supported on local/self-hosted Node only." },
      { status: 503 },
    );
  }

  const uid = process.env.SHOONYA_UID?.trim();
  const accessToken = process.env.SHOONYA_ACCESS_TOKEN?.trim();
  if (!uid || !accessToken) {
    return NextResponse.json({
      started: false,
      skipped: true,
      reason: "Shoonya credentials not configured.",
    });
  }

  const { searchParams } = new URL(request.url);
  const force = searchParams.get("force") === "true";
  const now = new Date();
  const ist = getIstParts(now);

  if (!force) {
    if (isHoliday(now)) {
      return NextResponse.json({ started: false, skipped: true, reason: "Market holiday / weekend." });
    }
    if (!isWithinWindow(ist)) {
      return NextResponse.json({
        started: false,
        skipped: true,
        reason: `Outside 15:15–15:25 IST window (now ${ist.hhmm} IST).`,
      });
    }
  }

  if (globalThis.__btstAutoScanRunning) {
    return NextResponse.json({ started: false, alreadyRunning: true, date: ist.dateKey });
  }

  const prev = await readState();
  if (!force && prev?.date === ist.dateKey && (prev.status === "running" || prev.status === "completed")) {
    return NextResponse.json({ started: false, alreadyRanToday: true, date: ist.dateKey, lastRun: prev });
  }

  const scriptPath = path.join(process.cwd(), "scripts", "scanBtstMomentum.mjs");
  const startedAt = now.toISOString();
  globalThis.__btstAutoScanRunning = true;
  await writeState({ date: ist.dateKey, status: "running", startedAt, triggeredBy: force ? "manual" : "auto-315" });

  try {
    const child = spawn(
      process.execPath,
      ["--env-file-if-exists=.env", scriptPath, "--telegram"],
      {
        cwd: process.cwd(),
        stdio: "ignore",
        windowsHide: true,
      },
    );

    child.on("close", (code) => {
      globalThis.__btstAutoScanRunning = false;
      writeState({
        date: ist.dateKey,
        status: code === 0 ? "completed" : "failed",
        exitCode: code,
        startedAt,
        finishedAt: new Date().toISOString(),
        triggeredBy: force ? "manual" : "auto-315",
      }).catch(() => {});
    });

    child.on("error", (err) => {
      globalThis.__btstAutoScanRunning = false;
      writeState({
        date: ist.dateKey,
        status: "failed",
        error: err.message,
        startedAt,
        finishedAt: new Date().toISOString(),
        triggeredBy: force ? "manual" : "auto-315",
      }).catch(() => {});
    });

    child.unref();
    return NextResponse.json({ started: true, date: ist.dateKey, startedAt });
  } catch (err) {
    globalThis.__btstAutoScanRunning = false;
    await writeState({
      date: ist.dateKey,
      status: "failed",
      error: err.message,
      startedAt,
      finishedAt: new Date().toISOString(),
    }).catch(() => {});
    return NextResponse.json({ started: false, error: err.message }, { status: 500 });
  }
}
