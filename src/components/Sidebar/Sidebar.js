import React, { useState, useEffect, useMemo } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { TbLayoutSidebarLeftCollapse, TbLayoutSidebarLeftExpand } from "react-icons/tb";
import {
  MdTrendingFlat,
  MdOutlineRotate90DegreesCw,
  MdPattern,
  MdShowChart,
  MdLayers,
} from "react-icons/md";
import { LiaRulerHorizontalSolid } from "react-icons/lia";
import { GrIndicator } from "react-icons/gr";
import { CiText, CiViewList } from "react-icons/ci";
import { FcPositiveDynamic, FcBullish } from "react-icons/fc";
import { FaShapes } from "react-icons/fa";
import TooltipSubMenu from "./toolTipMenu";
import styles from "./Sidebar.module.scss";
import getPatternArr from "./patternArr";
import { getStorageData } from "../utils/storage";

const Sidebar = ({
  handleTrendLineClick,
  trendLineEnable,
  measurementEnable,
  handleMeasurementClick,
  textEnable,
  handleTextClick,
  indicatorName,
  showEma9And20,
  showEma50And200,
  showVwap,
  showKeyLevels,
  handleIndicatorClick,
  positionName,
  handlePositionClick,
  shapeName,
  handleShapeClick,
  isAngleEnabled,
  handleEMAangleClick,
  breakoutName,
  handleBreakoutClick,
  patternName,
  handlePatternClick,
  handleWatchListClick,
  companyObj,
  vwapAvailable,
  dailyChart,
  isOpen,
  onToggle,
}) => {
  const [watchlistData, setWatchlistData] = useState([]);

  useEffect(() => {
    const updateList = () => {
      setWatchlistData(getStorageData());
    };

    updateList();
    window.addEventListener("watchlist-updated", updateList);
    window.addEventListener("storage", updateList);

    return () => {
      window.removeEventListener("watchlist-updated", updateList);
      window.removeEventListener("storage", updateList);
    };
  }, []);

  const formattedWatchlist = useMemo(() => {
    return watchlistData.map((item) => ({
      ...item,
      isActive: companyObj?.value === item.value,
    }));
  }, [watchlistData, companyObj?.value]);

  const toggleSidebar = () => onToggle((prev) => !prev);
  const closeSidebar = () => {
    if (window.innerWidth <= 768) {
      onToggle(false);
    }
  };

  const overlayArr = [
    { id: "ema9-20", name: "EMA 9 / 20", isActive: showEma9And20 },
    ...(dailyChart ? [
      { id: "ema50-200", name: "EMA 50 / 200", isActive: showEma50And200 },
    ] : []),
    ...(vwapAvailable ? [
      { id: "vwap", name: "VWAP", isActive: showVwap },
    ] : []),
    { id: "key-levels", name: "Key Levels (PDH/PDL/P)", isActive: showKeyLevels },
  ];

  const indicatorArr = [
    ...(dailyChart ? [{ id: "late-session", name: "3 PM–Close ±2% Dot", isActive: indicatorName === "late-session" }] : []),
    { id: "rsi", name: "RSI (14)", isActive: indicatorName === "rsi" },
    { id: "sma", name: "SMA (20, 50, 200)", isActive: indicatorName === "sma" },
    { id: "ema", name: dailyChart ? "EMA (12, 26)" : "EMA (5, 8, 13)", isActive: indicatorName === "ema" },
    ...(vwapAvailable ? [
      { id: "vwap-2sd", name: "VWAP Bands (±1σ/±2σ)", isActive: indicatorName === "vwap-2sd" },
    ] : []),
    { id: "macd", name: "MACD (12, 26, 9)", isActive: indicatorName === "macd" },
    { id: "bolinger", name: "Bollinger Bands (20, 2)", isActive: indicatorName === "bolinger" },
    { id: "zerolagmacd", name: "Zero Lag MACD (12, 26, 9)", isActive: indicatorName === "zerolagmacd" },
    { id: "dmi", name: "DMI", isActive: indicatorName === "dmi" },
    { id: "mfi", name: "MFI (14)", isActive: indicatorName === "mfi" },
    { id: "cci", name: "CCI (20)", isActive: indicatorName === "cci" },
    { id: "sto", name: "Stochastic (20, 3)", isActive: indicatorName === "sto" },
    { id: "supertrend", name: "Supertrend", isActive: indicatorName === "supertrend" },
    { id: "obv", name: "OBV", isActive: indicatorName === "obv" },
  ];

  const positionArr = [
    { id: "long", name: "Long Position", isActive: positionName === "long" },
    { id: "short", name: "Short Position", isActive: positionName === "short" },
  ];

  const shapeArr = [
    { id: "circle", name: "Circle", isActive: shapeName === "circle" },
    { id: "rectangle", name: "Rectangle", isActive: shapeName === "rectangle" },
  ];

  const breakoutsArr = [
    { id: "CE", name: "Chandelier Exit", isActive: breakoutName === "CE" },
    { id: "volume", name: "Volume (MA20)", isActive: breakoutName === "volume" },
    { id: "support", name: "Support & Resistance (MA20)", isActive: breakoutName === "support" },
  ];

  const crossOverArr = [
    { id: "5-20-sma", name: "5 & 20 SMA", isActive: indicatorName === "5-20-sma" },
    { id: "20-50-sma", name: "20 & 50 SMA", isActive: indicatorName === "20-50-sma" },
    { id: "50-200-sma", name: "50 & 200 SMA", isActive: indicatorName === "50-200-sma" },
  ];

  const patternArr = getPatternArr(patternName);

  return (
    <>
      <button
        type="button"
        className={`${styles.sidebarToggle} ${isOpen ? styles.toggleOpen : ""}`}
        onClick={toggleSidebar}
        aria-label={isOpen ? "Close sidebar" : "Open sidebar"}
        title={isOpen ? "Close sidebar" : "Open sidebar"}
      >
        {isOpen ? <TbLayoutSidebarLeftCollapse /> : <TbLayoutSidebarLeftExpand />}
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            className={styles.overlay}
            onClick={closeSidebar}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          />
        )}
      </AnimatePresence>

      <motion.div
        className={`${styles.sidebar} ${isOpen ? styles.open : styles.closed}`}
        initial={false}
        animate={{ x: isOpen ? 0 : "calc(var(--sidebar-w) * -1)" }}
        transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      >
        <h2 className={styles.sectionHeading}>Workspace</h2>
        <TooltipSubMenu
          styles={styles}
          tooltipObj={{ name: "Watchlist", icon: <CiViewList className={styles.icon} />, subMenu: formattedWatchlist }}
          emptyText="No saved symbols"
          onClick={(e, id) => { closeSidebar(); handleWatchListClick(id); }}
        />
        <h2 className={styles.sectionHeading}>Drawing</h2>
        <TooltipSubMenu
          styles={styles}
          tooltipObj={{ name: "Positions", icon: <FcPositiveDynamic className={styles.icon} />, subMenu: positionArr }}
          onClick={(e, id) => { closeSidebar(); handlePositionClick(id); }}
        />
        <button type="button"
          className={`${styles.button} ${trendLineEnable ? styles.active : ""}`}
          onClick={() => { closeSidebar(); handleTrendLineClick(); }}
        >
          <MdTrendingFlat className={styles.icon} />
          <span>Trendline</span>
        </button>

        <button type="button"
          className={`${styles.button} ${textEnable ? styles.active : ""}`}
          onClick={() => { closeSidebar(); handleTextClick(); }}
        >
          <CiText className={styles.icon} />
          <span>Text</span>
        </button>

        <button type="button"
          className={`${styles.button} ${measurementEnable ? styles.active : ""}`}
          onClick={() => { closeSidebar(); handleMeasurementClick(); }}
        >
          <LiaRulerHorizontalSolid className={styles.icon} />
          <span>Measurement</span>
        </button>

        <TooltipSubMenu
          styles={styles}
          tooltipObj={{ name: "Shapes", icon: <FaShapes className={styles.icon} />, subMenu: shapeArr }}
          onClick={(e, id) => { closeSidebar(); handleShapeClick(id); }}
        />
        <h2 className={styles.sectionHeading}>Analysis</h2>
        <TooltipSubMenu
          styles={styles}
          tooltipObj={{ name: "Overlays", icon: <MdLayers className={styles.icon} />, subMenu: overlayArr }}
          onClick={(e, id) => { closeSidebar(); handleIndicatorClick(id); }}
        />

        <TooltipSubMenu
          styles={styles}
          tooltipObj={{ name: "Indicators", icon: <GrIndicator className={styles.icon} />, subMenu: indicatorArr }}
          onClick={(e, id) => { closeSidebar(); handleIndicatorClick(id); }}
        />

        <TooltipSubMenu
          styles={styles}
          tooltipObj={{ name: "MA Crossover", icon: <MdShowChart className={styles.icon} />, subMenu: crossOverArr }}
          onClick={(e, id) => { closeSidebar(); handleIndicatorClick(id); }}
        />

        {indicatorName === "ema" && (
          <button type="button"
            className={`${styles.button} ${isAngleEnabled ? styles.active : ""}`}
            onClick={() => { closeSidebar(); handleEMAangleClick(); }}
          >
            <MdOutlineRotate90DegreesCw className={styles.icon} />
            <span>EMA Angle</span>
          </button>
        )}

        <TooltipSubMenu
          styles={styles}
          tooltipObj={{ name: "Breakout", icon: <FcBullish className={styles.icon} />, subMenu: breakoutsArr }}
          onClick={(e, id) => { closeSidebar(); handleBreakoutClick(id); }}
        />

        <TooltipSubMenu
          styles={styles}
          tooltipObj={{ name: "Patterns", icon: <MdPattern className={styles.icon} />, subMenu: patternArr }}
          onClick={(e, id) => { closeSidebar(); handlePatternClick(id); }}
        />
      </motion.div>
    </>
  );
};

export default Sidebar;
