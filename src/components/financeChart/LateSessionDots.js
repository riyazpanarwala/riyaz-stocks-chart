"use client";
import React from 'react';
import { GenericChartComponent } from '@riyazpanarwala/core';

export default function LateSessionDots({ moves }) {
  const draw = ({ xAccessor, xScale, chartConfig, plotData }) => {
    if (!chartConfig || !plotData) return null;
    const { yScale } = chartConfig;
    return <g>{plotData.map((bar) => {
      const date = String(bar.date).slice(0, 10);
      const move = moves[date];
      if (!move || (!move.green && !move.red)) return null;
      const x = xScale(xAccessor(bar));
      const greenY = yScale(bar.high) - 7;
      const redY = yScale(bar.low) + 7;
      if (!Number.isFinite(x) || !Number.isFinite(greenY) || !Number.isFinite(redY)) return null;
      return <g key={date}>
        {move.green && <circle cx={x} cy={greenY} r={3.5} fill="#16a34a"><title>Late session +{move.percent.toFixed(2)}%</title></circle>}
        {move.red && <circle cx={x} cy={redY} r={3.5} fill="#dc2626"><title>Late session {move.percent.toFixed(2)}%</title></circle>}
      </g>;
    })}</g>;
  };
  return <GenericChartComponent svgDraw={draw} drawOn={['pan', 'mousemove']} />;
}
