import React, { Fragment } from "react";
import { LineSeries } from "@riyazpanarwala/series";
import { CurrentCoordinate } from "@riyazpanarwala/coordinates";
import CustomTooltip from "./CustomTooltip";
import { useThemeColors } from "./useThemeColors";

const EMAChart = ({ emaArr, angles, isIntraday, tooltipOffset = 0 }) => {
  const colors = useThemeColors();
  const resolveStroke = (id, fallback) => colors[id] || fallback;

  return (
    <>
      {emaArr.map((v, i) => {
        const { val } = v;
        const stroke = resolveStroke(v.id, val.stroke());
        const yVal = (isIntraday ? 48 : 32) + tooltipOffset + i * 16;
        return (
          <Fragment key={v.id}>
            <LineSeries yAccessor={val.accessor()} strokeStyle={stroke} />
            <CurrentCoordinate
              yAccessor={val.accessor()}
              fillStyle={stroke}
            />
            <CustomTooltip
              origin={[8, yVal]}
              yAccessor={val.accessor()}
              tooltipName={`EMA(${val.options().windowSize})`}
              textFill={stroke}
            />
          </Fragment>
        );
      })}

      {angles ? (
        <CustomTooltip
          origin={[8, (isIntraday ? 48 : 32) + tooltipOffset + emaArr.length * 16]}
          yAccessor={(d) => angles[d.idx.index]}
          tooltipName={`Angle`}
          textFill={resolveStroke(emaArr[0].id, emaArr[0].val.stroke())}
        />
      ) : (
        ""
      )}
    </>
  );
};

export default EMAChart;
