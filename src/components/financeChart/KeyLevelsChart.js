import React from "react";
import { LineSeries } from "@riyazpanarwala/series";
import { format } from "d3-format";
import { useThemeColors } from "./useThemeColors";

const priceFmt = format(".2f");

function isDistinct(value, refValue) {
  if (!Number.isFinite(value)) return false;
  if (!Number.isFinite(refValue) || refValue <= 0) return true;
  return Math.abs(value - refValue) / refValue > 0.001; // > 0.1% apart
}

/**
 * Renders clean horizontal PDH / PDL / P (and distinct PDC / R1 / S1) lines
 * with a theme-aware pill legend so labels stay legible in both dark and light mode.
 */
const KeyLevelsChart = ({ levels, tooltipOffset = 32 }) => {
  const colors = useThemeColors();
  if (!levels) return null;

  const primaryLevels = [
    { key: "pdh", label: "PDH", color: colors.klPdh, dash: "LongDash", width: 1.5, opacity: 0.9 },
    { key: "pdl", label: "PDL", color: colors.klPdl, dash: "LongDash", width: 1.5, opacity: 0.9 },
    { key: "pivot", label: "P", color: colors.klPivot, dash: "ShortDash", width: 1.4, opacity: 0.9 },
  ];

  const secondaryLevels = [
    { key: "pdc", label: "PDC", color: colors.klPdc, dash: "ShortDot", width: 1, opacity: 0.65, compareTo: "pivot" },
    { key: "r1", label: "R1", color: colors.klR1, dash: "ShortDash", width: 1, opacity: 0.65, compareTo: "pdh" },
    { key: "s1", label: "S1", color: colors.klS1, dash: "ShortDash", width: 1, opacity: 0.65, compareTo: "pdl" },
  ];

  const linesToDraw = [
    ...primaryLevels.filter(({ key }) => Number.isFinite(levels[key])),
    ...secondaryLevels.filter(({ key, compareTo }) => isDistinct(levels[key], levels[compareTo])),
  ];

  const legendItems = [...primaryLevels, ...secondaryLevels].filter(({ key }) =>
    Number.isFinite(levels[key]),
  );

  const itemWidth = 96;
  const pillWidth = legendItems.length * itemWidth + 14;

  return (
    <>
      {linesToDraw.map(({ key, color, dash, width, opacity }) => (
        <LineSeries
          key={key}
          yAccessor={() => levels[key]}
          strokeStyle={color}
          strokeOpacity={opacity}
          strokeWidth={width}
          strokeDasharray={dash}
          hoverStrokeWidth={width + 0.5}
        />
      ))}

      {/* Theme-aware translucent pill so text stays sharp over candles */}
      <g transform={`translate(8, ${tooltipOffset})`}>
        <rect
          x={-4}
          y={-2}
          width={pillWidth}
          height={18}
          rx={4}
          fill={colors.pillBg}
          stroke={colors.pillBorder}
          strokeWidth={1}
        />
        {legendItems.map(({ key, label, color }, idx) => (
          <text
            key={key}
            x={4 + idx * itemWidth}
            y={11}
            fontSize={10}
            fontFamily="DM Mono, monospace"
            fill={color}
          >
            {label}: {priceFmt(levels[key])}
          </text>
        ))}
      </g>
    </>
  );
};

export default KeyLevelsChart;
