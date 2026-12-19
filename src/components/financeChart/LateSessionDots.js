"use client";
import React from 'react';
import { GenericChartComponent } from '@riyazpanarwala/core';

export default function LateSessionDots({ moves }) {
  const dateKey = (value) => {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
  };
  const draw = ({ xAccessor, xScale, chartConfig, chartConfigs, chartId, plotData, fullData }) => {
    chartConfig = chartConfig || chartConfigs?.find((config) => config.id === chartId);
    if (!chartConfig || !plotData || !fullData?.length) return null;
    const latestDate = dateKey(fullData.at(-1)?.date);
    const { yScale, height } = chartConfig;
    return <g>{plotData.map((bar) => {
      const date = dateKey(bar.date);
      if (date !== latestDate) return null;
      const move = moves[date];
      if (!move || (!move.green && !move.red)) return null;
      const x = xScale(xAccessor(bar));
      const greenY = Math.max(6, yScale(bar.high) - 9);
      const redY = Math.min(height - 6, yScale(bar.low) + 9);
      if (!Number.isFinite(x) || !Number.isFinite(greenY) || !Number.isFinite(redY)) return null;
      return <g key={date}>
        {move.green && <circle cx={x} cy={greenY} r={5} fill="#16a34a" stroke="#bbf7d0" strokeWidth={1}><title>3 PM–close +{move.percent.toFixed(2)}%</title></circle>}
        {move.red && <circle cx={x} cy={redY} r={5} fill="#dc2626" stroke="#fecaca" strokeWidth={1}><title>3 PM–close {move.percent.toFixed(2)}%</title></circle>}
      </g>;
    })}</g>;
  };
  return <GenericChartComponent svgDraw={draw} drawOn={['pan', 'mousemove']} />;
}
