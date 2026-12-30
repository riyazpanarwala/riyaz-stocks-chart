import React from "react";
import { LineSeries } from "@riyazpanarwala/series";
import { format } from "d3-format";

const priceFmt = format(".2f");

const PRIMARY_LEVELS = [
  { key: "pdh", label: "PDH", color: "#22c55e", dash: "LongDash", width: 1.5, opacity: 0.9 },
  { key: "pdl", label: "PDL", color: "#ef4444", dash: "LongDash", width: 1.5, opacity: 0.9 },
  { key: "pivot", label: "P", color: "#eab308", dash: "ShortDash", width: 1.4, opacity: 0.9 },
];

const SECONDARY_LEVELS = [
  { key: "pdc", label: "PDC", color: "#94a3b8", dash: "ShortDot", width: 1, opacity: 0.55, compareTo: "pivot" },
  { key: "r1", label: "R1", color: "#f97316", dash: "ShortDash", width: 1, opacity: 0.55, compareTo: "pdh" },
  { key: "s1", label: "S1", color: "#06b6d4", dash: "ShortDash", width: 1, opacity: 0.55, compareTo: "pdl" },
];

function isDistinct(value, refValue) {
  if (!Number.isFinite(value)) return false;
  if (!Number.isFinite(refValue) || refValue <= 0) return true;
  return Math.abs(value - refValue) / refValue > 0.001; // > 0.1% apart
}

/**
 * Renders clean horizontal PDH / PDL / P (and distinct PDC / R1 / S1) lines
 * with a dark pill legend so labels stay legible over candles.
 */
const KeyLevelsChart = ({ levels, tooltipOffset = 32 }) => {
  if (!levels) return null;

  const linesToDraw = [
    ...PRIMARY_LEVELS.filter(({ key }) => Number.isFinite(levels[key])),
    ...SECONDARY_LEVELS.filter(({ key, compareTo }) => isDistinct(levels[key], levels[compareTo])),
  ];

  const legendItems = [...PRIMARY_LEVELS, ...SECONDARY_LEVELS].filter(({ key }) =>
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

      {/* Dark translucent pill so text stays sharp over candles */}
      <g transform={`translate(8, ${tooltipOffset})`}>
        <rect
          x={-4}
          y={-2}
          width={pillWidth}
          height={18}
          rx={4}
          fill="rgba(12, 14, 20, 0.82)"
          stroke="rgba(255, 255, 255, 0.08)"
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
