// src/components/CandleStickChartClient.js
"use client";
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { FullScreen, useFullScreenHandle } from "react-full-screen";
import Sidebar from "./Sidebar/Sidebar.js";
import HeaderWithDropdowns from "./selectDropdown";
import Tiles from "./tiles";
import FinanceChart from "./financeChart";
import SplitViewChart from "./SplitViewChart";
import SeoIntro from "./SeoIntro.jsx";
import {
  intraArr,
  intervalArr,
  intervalArr1,
  periodDays,
  periodMinutes,
  periodHours,
  periodMax,
} from "./utils/data";
import useCommonHeader from "./useCommonHeader";
import TechnicalInfo from "./TechnicalInfo";
import {
  setToStorage,
  updateStorageData,
  isCompanyExistInStorage,
} from "./utils/storage";
import Fundamentals from "./FundaMentals/index.js";
import ActionButton from "./ActionButton.js";
import ChartActionMenu from "./ChartActionMenu.js";
import TrendlyneChecklist from "./Trendlyne/TrendlyneChecklist.jsx";
import StockSignalModal from "./StockSignalModal";
import CorporateEventsModal from "./CorporateEventsModal.jsx";
import { getUpstoxCandlesAction } from "../app/actions/upstox.js";
import { createDateWindows } from "../engine/data/dateWindows.js";
import { calculateLateSessionMoves } from "../engine/indicators/lateSessionMove.js";


/** Render the stock chart controls and keep selected indicators valid for the active instrument and interval. */
const CandleStickChart = () => {
  const [trendLineEnable, setTrendLineEnable] = useState(false);
  const [measurementEnable, setMeasurementEnable] = useState(false);
  const [textEnable, setTextEnable] = useState(false);
  const [indicatorName, setIndicatorName] = useState("rsi");
  const [showEma9And20, setShowEma9And20] = useState(false);
  const [showEma50And200, setShowEma50And200] = useState(false);
  const [showVwap, setShowVwap] = useState(false);
  const [showKeyLevels, setShowKeyLevels] = useState(false);
  const [layoutMode, setLayoutMode] = useState("single"); // "single" | "split2" | "split4"
  const [positionName, setPositionName] = useState("");
  const [shapeName, setShapeName] = useState("");
  const [isAngleEnabled, setAngleEnabled] = useState(false);
  const [breakoutName, setBreakoutName] = useState("");
  const [patternName, setPatternName] = useState("");
  const [modal, setModalOpen] = useState(false);
  const [modal1, setModalOpen1] = useState(false);
  const [signalModalOpen, setSignalModalOpen] = useState(false);
  const [eventsModalOpen, setEventsModalOpen] = useState(false);
  const [selectedCorporateEvent, setSelectedCorporateEvent] = useState(null);
  const [showCorporateEvents, setShowCorporateEvents] = useState(true);
  const [isSidebarOpen, setSidebarOpen] = useState(true);
  const [lateSessionMoves, setLateSessionMoves] = useState({});
  const [lateSessionError, setLateSessionError] = useState("");

  const {
    intervalObj,
    intradayObj,
    companyObj,
    indexObj,
    handleIntervalChange,
    handleIntradayChange,
    handleCompanyChange,
    handleIndexChange,
    handlePeriodChange,
    companyArr,
    newIndexArr,
    candleData,
    dataSource,
    wsStatus,
    period,
    isFO,
  } = useCommonHeader();

  const vwapAvailable = (intervalObj.apiUnit === "minutes" || intervalObj.apiUnit === "hours") &&
    !companyObj?.nseIndex && !companyObj?.bseIndex;

  const dailyChart = intervalObj.value === "1d" && intradayObj.value !== "intraday";
  const segment = indexObj?.value;
  const upstoxKey = ["NSE_EQ", "BSE_EQ", "NSE_INDEX", "BSE_INDEX"].includes(segment) && companyObj?.value
    ? `${segment}|${companyObj.value}` : "";
  const earliestChartDate = typeof candleData?.[0]?.date === "string"
    ? candleData[0].date.slice(0, 10) : "";
  const latestChartDate = typeof candleData?.at(-1)?.date === "string"
    ? candleData.at(-1).date.slice(0, 10) : "";

  useEffect(() => {
    if (!dailyChart && indicatorName === "late-session") setIndicatorName("rsi");
  }, [dailyChart, indicatorName]);

  useEffect(() => {
    if (!dailyChart || indicatorName !== "late-session") return;
    let active = true;
    setLateSessionMoves({});
    setLateSessionError("");
    if (!upstoxKey) {
      setLateSessionError("3 PM–close indicator is unavailable for this instrument.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(latestChartDate)) return;

    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const isTodayInChart = latestChartDate === today;
    const maxLookbackMs = Date.parse(`${latestChartDate}T00:00:00.000Z`) - 364 * 86_400_000;
    const maxLookbackDate = new Date(maxLookbackMs).toISOString().slice(0, 10);
    const rangeStart = /^\d{4}-\d{2}-\d{2}$/.test(earliestChartDate) && earliestChartDate > maxLookbackDate
      ? earliestChartDate
      : maxLookbackDate;
    const historicalEnd = isTodayInChart
      ? new Date(Date.parse(`${today}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10)
      : latestChartDate;

    const unpack = (response) =>
      (response?.data?.candles || []).map((bar) => ({ date: bar[0], open: bar[1], close: bar[4] }));

    const noDataMessage = "3 PM–close indicator has no complete price data for this range.";

    const loadToday = async () => {
      if (!isTodayInChart || Date.now() < Date.parse(`${today}T15:30:00+05:30`)) return;
      try {
        const [intraday, daily] = await Promise.all([
          getUpstoxCandlesAction({ type: "intraday", instrumentKey: upstoxKey, interval: "minutes", apiInterval: 15 }),
          getUpstoxCandlesAction({ type: "intraday", instrumentKey: upstoxKey, interval: "days", apiInterval: 1 }),
        ]);
        if (!active || intraday?.error || daily?.error) return;
        const todayMoves = calculateLateSessionMoves(unpack(intraday), unpack(daily), today);
        if (todayMoves[today]) {
          setLateSessionMoves((prev) => ({ ...prev, ...todayMoves }));
          setLateSessionError((prev) => (prev === noDataMessage ? "" : prev));
        }
      } catch {
        // Ignore transient intraday refresh failures; historical dots remain visible.
      }
    };

    const loadHistory = async () => {
      const windows = rangeStart <= historicalEnd
        ? createDateWindows(rangeStart, historicalEnd, 30)
        : [];
      setLateSessionError(windows.length ? "Loading 3 PM–close history..." : "");
      try {
        const dailyReq = windows.length
          ? getUpstoxCandlesAction({
            type: "historical",
            instrumentKey: upstoxKey,
            interval: "days",
            apiInterval: 1,
            fromDate: rangeStart,
            toDate: historicalEnd,
          })
          : Promise.resolve({ data: { candles: [] } });

        const todayReady = isTodayInChart && Date.now() >= Date.parse(`${today}T15:30:00+05:30`);
        const todayReq = todayReady
          ? Promise.all([
            getUpstoxCandlesAction({ type: "intraday", instrumentKey: upstoxKey, interval: "minutes", apiInterval: 15 }),
            getUpstoxCandlesAction({ type: "intraday", instrumentKey: upstoxKey, interval: "days", apiInterval: 1 }),
          ])
          : Promise.resolve(null);

        const minuteCandles = [];
        let failedWindows = 0;
        const batchSize = 3;
        for (let i = 0; i < windows.length; i += batchSize) {
          if (!active) return;
          const batch = windows.slice(i, i + batchSize);
          const responses = await Promise.all(
            batch.map(({ fromDate, toDate }) =>
              getUpstoxCandlesAction({
                type: "historical",
                instrumentKey: upstoxKey,
                interval: "minutes",
                apiInterval: 15,
                fromDate,
                toDate,
              })
            )
          );
          for (const res of responses) {
            if (res?.error) failedWindows += 1;
            else minuteCandles.push(...unpack(res));
          }
        }

        const [dailyRes, todayRes] = await Promise.all([dailyReq, todayReq]);
        if (!active) return;

        const dailyCandles = dailyRes?.error ? [] : unpack(dailyRes);
        if (todayRes) {
          const [todayIntraday, todayDaily] = todayRes;
          if (!todayIntraday?.error) minuteCandles.push(...unpack(todayIntraday));
          if (!todayDaily?.error) dailyCandles.push(...unpack(todayDaily));
        }

        if (dailyRes?.error && !todayRes) {
          setLateSessionError("Could not load daily closing prices from Upstox.");
          return;
        }
        if (windows.length && failedWindows === windows.length && !todayRes) {
          setLateSessionError("Could not load 3 PM opening prices from Upstox.");
          return;
        }

        const moves = calculateLateSessionMoves(minuteCandles, dailyCandles);
        setLateSessionMoves((prev) =>
          moves[today] || !prev[today] ? moves : { ...moves, [today]: prev[today] }
        );

        const moveCount = Object.keys(moves).length;
        if (dailyRes?.error) {
          setLateSessionError("Could not load historical daily closing prices from Upstox.");
        } else if (failedWindows > 0) {
          setLateSessionError(`Loaded partial 3 PM–close history (${failedWindows}/${windows.length} windows failed).`);
        } else if (!moveCount) {
          setLateSessionError(noDataMessage);
        } else {
          setLateSessionError("");
        }
      } catch {
        if (active) setLateSessionError("Could not load 3 PM–close data from Upstox.");
      }
    };

    loadHistory();
    const timer = window.setInterval(() => {
      const ist = new Date(Date.now() + 330 * 60000);
      const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
      if (isTodayInChart && ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5 && minutes >= 930 && minutes <= 945) {
        loadToday();
      }
    }, 60000);
    return () => { active = false; window.clearInterval(timer); };
  }, [dailyChart, indicatorName, upstoxKey, earliestChartDate, latestChartDate]);

  useEffect(() => {
    if (!vwapAvailable && indicatorName.startsWith("vwap")) setIndicatorName("rsi");
    if (!vwapAvailable && showVwap) setShowVwap(false);
  }, [vwapAvailable, indicatorName, showVwap]);

  useEffect(() => {
    if (!dailyChart && showEma50And200) setShowEma50And200(false);
  }, [dailyChart, showEma50And200]);

  const corporateEventsCount = React.useMemo(() => {
    return (candleData || []).reduce((count, c) => {
      if (!c) return count;
      const divCount = c.dividends?.length ?? (c.dividend ? 1 : 0);
      const splitCount = c.splits?.length ?? (c.split ? 1 : 0);
      return count + divCount + splitCount;
    }, 0);
  }, [candleData]);

  // Compute 1D price delta and percentage change
  const priceChange = React.useMemo(() => {
    if (!candleData || candleData.length < 2) return null;
    const latest = candleData.at(-1);
    const prev = candleData.at(-2);
    if (!Number.isFinite(latest?.close) || !Number.isFinite(prev?.close) || prev.close === 0) {
      return null;
    }
    const delta = latest.close - prev.close;
    const percent = (delta / prev.close) * 100;
    return {
      delta,
      percent,
      isPositive: delta > 0,
      isNegative: delta < 0,
    };
  }, [candleData]);

  const [isCompanyExist, setCompanyExist] = useState(
    isCompanyExistInStorage(companyObj),
  );
  const handle = useFullScreenHandle();

  const handleWatchListClick = (obj) => {
    disableAllTools();
    handleCompanyChange(obj);
  };

  const handlePatternClick = (id) => {
    disableAllTools();
    setPatternName(id);
  };

  const handleBreakoutClick = (id) => {
    disableAllTools();
    setBreakoutName(id);
  };

  const handleEMAangleClick = () => {
    disableAllTools();
    setAngleEnabled(true);
  };

  const handleShapeClick = (id) => {
    disableAllTools();
    setShapeName(id);
  };

  const handlePositionClick = (id) => {
    disableAllTools();
    setPositionName(id);
  };

  const handleTrendLineClick = () => {
    disableAllTools();
    setTrendLineEnable(true);
  };

  const handleMeasurementClick = () => {
    disableAllTools();
    setMeasurementEnable(true);
  };

  const handleTextClick = () => {
    disableAllTools();
    setTextEnable(true);
  };

  const disableAllTools = () => {
    setAngleEnabled(false);
    setMeasurementEnable(false);
    setTrendLineEnable(false);
    setTextEnable(false);
    setPositionName("");
    setShapeName("");
    setBreakoutName("");
    setPatternName("");
  };

  const getCompanyName = () => companyObj?.label;

  const analysisClick = () => setModalOpen(true);
  const fundaMentalsClick = () => setModalOpen1(true);
  const handleIndicatorClick = (id) => {
    if (id === "ema9-20") {
      setShowEma9And20((enabled) => !enabled);
      return;
    }
    if (id === "ema50-200") {
      setShowEma50And200((enabled) => !enabled);
      return;
    }
    if (id === "vwap") {
      setShowVwap((enabled) => !enabled);
      return;
    }
    if (id === "key-levels") {
      setShowKeyLevels((enabled) => !enabled);
      return;
    }
    setIndicatorName(id);
  };

  const applyPreset = (preset) => {
    if (preset === "intraday") {
      setShowEma9And20(true);
      setShowEma50And200(false);
      setShowKeyLevels(true);
      setShowVwap(vwapAvailable);
      setIndicatorName("rsi");
    } else if (preset === "swing") {
      setShowEma9And20(true);
      setShowEma50And200(dailyChart);
      setShowKeyLevels(false);
      setShowVwap(false);
      setIndicatorName("rsi");
    }
  };

  const addToWatchList = () => {
    setToStorage(companyObj);
    setCompanyExist(true);
  };

  const removeFrmWatchList = () => {
    updateStorageData(companyObj);
    setCompanyExist(false);
  };

  const enterFullScreen = async () => {
    handle.enter();
    if (screen.orientation?.lock) {
      try {
        await screen.orientation.lock("landscape");
      } catch (error) {
        console.log("Orientation lock failed:", error);
      }
    }
  };

  useEffect(() => {
    setCompanyExist(isCompanyExistInStorage(companyObj));
  }, [companyObj]);

  useEffect(() => {
    let isMobileViewport = window.innerWidth <= 768;
    setSidebarOpen(!isMobileViewport);

    const syncSidebarForViewportChange = () => {
      const nextIsMobileViewport = window.innerWidth <= 768;
      if (nextIsMobileViewport !== isMobileViewport) {
        isMobileViewport = nextIsMobileViewport;
        setSidebarOpen(!nextIsMobileViewport);
      }
    };

    window.addEventListener("resize", syncSidebarForViewportChange);

    return () => window.removeEventListener("resize", syncSidebarForViewportChange);
  }, []);

  // ── Dynamic <title> per selected stock for SEO ──────────────────────────
  useEffect(() => {
    if (companyObj?.label) {
      const symbol = companyObj.symbol || companyObj.label;
      document.title = `${companyObj.label} (${symbol}) Stock Chart | NSE BSE Technical Analysis`;
    }
  }, [companyObj]);

  // ── Loading state – show SEO intro instead of blank page ────────────────
  if (!companyArr.length) {
    return (
      <>
        {/* Static SEO section visible before JS hydrates */}
        <SeoIntro headingTag="h1" />
      </>
    );
  }

  let periodArr = [];
  let isDisplayHrAndTime = true;
  if (intervalObj.apiUnit === "minutes") {
    periodArr = periodMinutes;
  } else if (intervalObj.apiUnit === "hours") {
    periodArr = periodHours;
  } else if (intervalObj.apiUnit === "days") {
    isDisplayHrAndTime = false;
    periodArr = periodDays;
  } else {
    isDisplayHrAndTime = false;
    periodArr = periodMax;
  }

  return (
    <div className={`chart-shell ${isSidebarOpen ? "" : "sidebar-collapsed"}`}>
      <HeaderWithDropdowns
        intervalObj={intervalObj}
        intradayObj={intradayObj}
        companyObj={companyObj}
        indexObj={indexObj}
        handleIntervalChange={handleIntervalChange}
        handleIntradayChange={handleIntradayChange}
        handleCompanyChange={handleCompanyChange}
        handleIndexChange={handleIndexChange}
        companyArr={companyArr}
        intraArr={intraArr}
        intervalArr={
          intradayObj.value === "intraday" ? intervalArr : intervalArr1
        }
        indexArr={newIndexArr}
        dataSource={dataSource}
        wsStatus={wsStatus}
      />
      <div className="app-layout">
        <Sidebar
          handleTrendLineClick={handleTrendLineClick}
          trendLineEnable={trendLineEnable}
          measurementEnable={measurementEnable}
          handleMeasurementClick={handleMeasurementClick}
          textEnable={textEnable}
          handleTextClick={handleTextClick}
          indicatorName={indicatorName}
          handleIndicatorClick={handleIndicatorClick}
          showEma9And20={showEma9And20}
          showEma50And200={showEma50And200}
          showVwap={showVwap}
          showKeyLevels={showKeyLevels}
          positionName={positionName}
          handlePositionClick={handlePositionClick}
          shapeName={shapeName}
          handleShapeClick={handleShapeClick}
          isAngleEnabled={isAngleEnabled}
          handleEMAangleClick={handleEMAangleClick}
          breakoutName={breakoutName}
          handleBreakoutClick={handleBreakoutClick}
          patternName={patternName}
          handlePatternClick={handlePatternClick}
          handleWatchListClick={handleWatchListClick}
          companyObj={companyObj}
          vwapAvailable={vwapAvailable}
          dailyChart={dailyChart}
          isOpen={isSidebarOpen}
          onToggle={setSidebarOpen}
        />

        <main className="mainChart" id="main-content">
          <div>
            <div className="headerContent">
              {/* Primary visible H1 heading for Googlebot and screen readers */}
              <div className="stock-summary">
              <h1 className="company-name" aria-label={`${getCompanyName()} stock chart`}>
                {getCompanyName()}
              </h1>
              {Number.isFinite(candleData.at(-1)?.close) && (
                <span className="stock-price" title="Latest loaded candle close">
                  ₹{candleData.at(-1).close.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              )}
              {priceChange && (
                <span
                  className={`stock-change-badge ${
                    priceChange.isPositive
                      ? "change-positive"
                      : priceChange.isNegative
                        ? "change-negative"
                        : "change-neutral"
                  }`}
                  title={`Change vs previous candle: ${priceChange.delta >= 0 ? "+" : ""}${priceChange.delta.toFixed(2)} (${priceChange.percent >= 0 ? "+" : ""}${priceChange.percent.toFixed(2)}%)`}
                >
                  <span className="change-arrow">
                    {priceChange.isPositive ? "▲" : priceChange.isNegative ? "▼" : "•"}
                  </span>
                  <span className="change-delta">
                    {priceChange.delta >= 0 ? "+" : ""}
                    {priceChange.delta.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  <span className="change-percent">
                    ({priceChange.percent >= 0 ? "+" : ""}
                    {priceChange.percent.toFixed(2)}%)
                  </span>
                </span>
              )}
              </div>
              <div className="action-buttons" role="toolbar" aria-label="Chart actions">
                {(indexObj.value === "NSE_EQ" || indexObj.value === "BSE_EQ") && (
                  <ActionButton
                    onClick={fundaMentalsClick}
                    aria-label={`View fundamental data for ${getCompanyName()}`}
                  >
                    Fundamentals
                  </ActionButton>
                )}
                <ActionButton
                  onClick={analysisClick}
                  aria-label={`View technical analysis for ${getCompanyName()}`}
                >
                  Technical Analysis
                </ActionButton>
                {upstoxKey && (
                  <div style={{ display: "inline-flex", gap: 4, alignItems: "center" }} role="group" aria-label="Chart layout mode">
                    {[
                      { id: "single", label: "1" },
                      { id: "split2", label: "⊞ 2" },
                      { id: "split4", label: "⊞ 4" },
                    ].map((opt) => (
                      <ActionButton
                        key={opt.id}
                        onClick={() => setLayoutMode(opt.id)}
                        aria-label={`Switch to ${opt.id} chart layout`}
                        title={opt.id === "single" ? "Single chart" : opt.id === "split2" ? "2-chart split view" : "4-chart 2x2 grid"}
                        style={
                          layoutMode === opt.id
                            ? { borderColor: "#38bdf8", color: "#38bdf8", background: "rgba(56,189,248,0.12)", paddingInline: 9 }
                            : { paddingInline: 9 }
                        }
                      >
                        {opt.label}
                      </ActionButton>
                    ))}
                  </div>
                )}
                {isFO && companyObj?.symbol && (
                  <Link
                    href={`/optionchain?symbol=${encodeURIComponent(companyObj.symbol)}`}
                    className="custom-button"
                    aria-label={`Open Option Chain for ${getCompanyName()}`}
                    title={`Live F&O Option Chain for ${getCompanyName()}`}
                    style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                  >
                    📊 Option Chain
                  </Link>
                )}
                <ChartActionMenu label="Research ▾" accessibleLabel="Research tools">
                <ActionButton
                  onClick={() => setSignalModalOpen(true)}
                  aria-label={`View algorithmic trading signals for ${getCompanyName()}`}
                >
                  ⚡ Signal Engine
                </ActionButton>
                <Link
                  href="/screener"
                  className="custom-button"
                  aria-label="Open Real-Time NSE Stock Signals Screener"
                  style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                >
                  🔍 Screener
                </Link>
                {!(isFO && companyObj?.symbol) && (
                  <Link
                    href={companyObj?.symbol ? `/optionchain?symbol=${encodeURIComponent(companyObj.symbol)}` : "/optionchain"}
                    className="custom-button"
                    aria-label="Open NSE Option Chain Analysis"
                    style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                  >
                    📊 Option Chain
                  </Link>
                )}
                <Link
                  href={companyObj?.symbol ? `/TradingView?symbol=${indexObj?.value === "BSE_EQ" ? "BSE" : "NSE"}:${encodeURIComponent(companyObj.symbol)}` : "/TradingView"}
                  className="custom-button"
                  aria-label="Open TradingView Advanced Chart"
                  style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                >
                  ⚡ TradingView
                </Link>
                <Link
                  href="/TradingView/forex"
                  className="custom-button"
                  aria-label="Open TradingView Forex Heatmap"
                  style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                >
                  🌍 Forex Heatmap
                </Link>
                <Link
                  href="/briefing"
                  className="custom-button"
                  aria-label="Open AI Pre-Market & Daily Briefing"
                  style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                >
                  🤖 AI Briefing
                </Link>
                <Link
                  href="/heatmap"
                  className="custom-button"
                  aria-label="Open NSE Sector Heatmap & Market Breadth Dashboard"
                  style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                >
                  🗺️ Heatmap
                </Link>
                <Link
                  href="/sentiment"
                  className="custom-button"
                  aria-label="Open Market Sentiment & Macro Indicators Dashboard"
                  style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
                >
                  🌐 Sentiment
                </Link>
                </ChartActionMenu>
                <ActionButton
                  onClick={() => setEventsModalOpen(true)}
                  aria-label={`View corporate actions (dividends and splits) for ${getCompanyName()}`}
                  title="View recorded dividends and stock splits"
                >
                  🏷️ Events {corporateEventsCount > 0 ? `(${corporateEventsCount})` : ""}
                </ActionButton>
                <ChartActionMenu label="•••" accessibleLabel="More chart actions">
                {isCompanyExist ? (

                  <ActionButton
                    onClick={removeFrmWatchList}
                    aria-label={`Remove ${getCompanyName()} from watchlist`}
                  >
                    ★ Remove from watchlist
                  </ActionButton>
                ) : (
                  <ActionButton
                    onClick={addToWatchList}
                    aria-label={`Add ${getCompanyName()} to watchlist`}
                  >
                    ☆ Add to watchlist
                  </ActionButton>
                )}
                </ChartActionMenu>
                <div className="mobile-view">
                  <ActionButton onClick={enterFullScreen} aria-label="Enter full screen mode">
                    ⛶ Full Screen
                  </ActionButton>
                </div>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {intradayObj.value === "historical" && (
                <div className="tiles-container" role="navigation" aria-label="Time period selector">
                  <Tiles
                    periods={periodArr}
                    selectedPeriod={period}
                    setSelectedPeriod={handlePeriodChange}
                  />
                </div>
              )}
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4, marginLeft: "auto" }} role="group" aria-label="Overlay presets">
                <span style={{ fontSize: 10, opacity: 0.55, marginRight: 2 }}>Preset:</span>
                <ActionButton
                  onClick={() => applyPreset("intraday")}
                  title="EMA 9/20 + Key Levels + VWAP (on intraday) + RSI"
                  style={{ fontSize: 11, padding: "3px 8px" }}
                >
                  Intraday
                </ActionButton>
                <ActionButton
                  onClick={() => applyPreset("swing")}
                  title="EMA 9/20 + EMA 50/200 (on daily) + RSI"
                  style={{ fontSize: 11, padding: "3px 8px" }}
                >
                  Swing
                </ActionButton>
              </div>
            </div>

            {candleData.length ? (
              <FullScreen handle={handle}>
                <div
                  className={
                    layoutMode !== "single" && upstoxKey
                      ? `split-chart-grid${layoutMode === "split4" ? " split-chart-grid-4" : ""}`
                      : undefined
                  }
                >
                <div
                  className="finance-charts"
                  role="img"
                  aria-label={`Candlestick chart for ${getCompanyName()}`}
                >
                  <FinanceChart
                    isDisplayHrAndTime={isDisplayHrAndTime}
                    isHistoricalMinutes={intervalObj.apiUnit === "minutes"}
                    isHistoricalHours={intervalObj.apiUnit === "hours"}
                    isIntraday={intradayObj.value === "intraday"}
                    initialData={candleData}
                    trendLineEnable={trendLineEnable}
                    disableAllTools={disableAllTools}
                    measurementEnable={measurementEnable}
                    textEnable={textEnable}
                    indicatorName={indicatorName}
                    lateSessionMoves={lateSessionMoves}
                    showEma9And20={showEma9And20}
                    showEma50And200={showEma50And200 && dailyChart}
                    showVwap={showVwap && vwapAvailable}
                    showKeyLevels={showKeyLevels}
                    positionName={positionName}
                    shapeName={shapeName}
                    isAngleEnabled={isAngleEnabled}
                    breakoutName={breakoutName}
                    patternName={patternName}
                    showCorporateEvents={showCorporateEvents}
                    onSelectCorporateEvent={(evt) => {
                      setSelectedCorporateEvent(evt);
                      setEventsModalOpen(true);
                    }}
                  />
                </div>
                {layoutMode !== "single" && upstoxKey && (
                  <SplitViewChart
                    instrumentKey={upstoxKey}
                    symbolObj={companyObj}
                    symbolName={companyObj?.symbol || getCompanyName()}
                    companyArr={companyArr}
                    isIndex={Boolean(companyObj?.nseIndex || companyObj?.bseIndex)}
                    defaultTimeframe={dailyChart ? "15m" : "1d"}
                    compact={layoutMode === "split4"}
                    onClose={() => setLayoutMode("single")}
                  />
                )}
                {layoutMode === "split4" && upstoxKey && (
                  <>
                    <SplitViewChart
                      instrumentKey={upstoxKey}
                      symbolObj={companyObj}
                      symbolName={companyObj?.symbol || getCompanyName()}
                      companyArr={companyArr}
                      isIndex={Boolean(companyObj?.nseIndex || companyObj?.bseIndex)}
                      defaultTimeframe="5m"
                      compact
                      onClose={() => setLayoutMode("split2")}
                    />
                    <SplitViewChart
                      instrumentKey={upstoxKey}
                      symbolObj={companyObj}
                      symbolName={companyObj?.symbol || getCompanyName()}
                      companyArr={companyArr}
                      isIndex={Boolean(companyObj?.nseIndex || companyObj?.bseIndex)}
                      defaultTimeframe="1h"
                      compact
                      onClose={() => setLayoutMode("split2")}
                    />
                  </>
                )}
                </div>
                {dailyChart && indicatorName === "late-session" && lateSessionError && (
                  <p role="status">{lateSessionError}</p>
                )}
              </FullScreen>
            ) : (
              /* Show SEO intro while chart data is loading */
              <SeoIntro headingTag="h2" />
            )}

            {!(companyObj.nseIndex || companyObj.bseIndex || companyObj.etf || companyObj.global || companyObj.upstoxOnly) && (
              <TrendlyneChecklist
                key={`${companyObj.symbol}_${companyObj.bseCode || ''}`}
                symbol={companyObj.symbol}
                bseCode={companyObj.bseCode}
                isBseOnly={!companyObj.nse && companyObj.bse}
                isGlobal={companyObj.global}
              />
            )}
          </div>
        </main>

        {modal && (
          <TechnicalInfo
            companyObj={companyObj}
            indexName={indexObj.value}
            onClose={() => setModalOpen(false)}
          />
        )}

        {modal1 && (
          <Fundamentals
            companyObj={companyObj}
            indexObj={indexObj}
            onClose={() => setModalOpen1(false)}
          />
        )}

        {signalModalOpen && (
          <StockSignalModal
            companyObj={companyObj}
            indexName={indexObj.value}
            isOpen={signalModalOpen}
            onClose={() => setSignalModalOpen(false)}
          />
        )}

        {eventsModalOpen && (
          <CorporateEventsModal
            companyObj={companyObj}
            candleData={candleData}
            selectedEvent={selectedCorporateEvent}
            onClose={() => {
              setEventsModalOpen(false);
              setSelectedCorporateEvent(null);
            }}
            showBadges={showCorporateEvents}
            onToggleBadges={() => setShowCorporateEvents((prev) => !prev)}
          />
        )}
      </div>

    </div>
  );
};

export default CandleStickChart;

