"use client";
import React from 'react';
import { GenericChartComponent } from '@riyazpanarwala/core';
import { useThemeColors } from './useThemeColors';

export default function LateSessionDots({ moves }) {
  const colors = useThemeColors();
  const dateKey = (value) => {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
  };
  const draw = ({ xAccessor, xScale, chartConfig, chartConfigs, chartId, plotData }) => {
    chartConfig = chartConfig || chartConfigs?.find((config) => config.id === chartId);
    if (!chartConfig || !plotData || !moves) return null;
    const { yScale, height } = chartConfig;
    return <g>{plotData.map((bar) => {
      const date = dateKey(bar.date);
      const move = moves[date];
      if (!move || (!move.green && !move.red)) return null;
      const x = xScale(xAccessor(bar));
      const greenY = Math.max(6, yScale(bar.high) - 9);
      const redY = Math.min(height - 6, yScale(bar.low) + 9);
      if (!Number.isFinite(x) || !Number.isFinite(greenY) || !Number.isFinite(redY)) return null;
      return <g key={date}>
        {move.green && <circle cx={x} cy={greenY} r={5} fill={colors.bull} stroke={colors.dotBullStroke} strokeWidth={1}><title>3 PM–close +{move.percent.toFixed(2)}%</title></circle>}
        {move.red && <circle cx={x} cy={redY} r={5} fill={colors.bear} stroke={colors.dotBearStroke} strokeWidth={1}><title>3 PM–close {move.percent.toFixed(2)}%</title></circle>}
      </g>;
    })}</g>;
  };
  return <GenericChartComponent svgDraw={draw} drawOn={['pan', 'mousemove']} />;
}
