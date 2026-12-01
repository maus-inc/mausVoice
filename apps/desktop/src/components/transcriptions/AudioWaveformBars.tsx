import { Box } from "@mui/material";
import { useMemo } from "react";
import { ink, onDark } from "../../styles/palette";

type AudioWaveformBarsProps = {
  values: number[];
  barWidth: number;
  progressPercent: number;
};

/**
 * Decorative waveform. The parent owns the slider semantics; the bars only
 * paint progress by colouring the played prefix with the theme primary and
 * the unplayed remainder with a quiet ink, so progress reads on any surface
 * the pill is placed against.
 */
export const AudioWaveformBars = ({
  values,
  barWidth,
  progressPercent,
}: AudioWaveformBarsProps) => {
  // Regenerate only when the bar count changes (a different clip was loaded);
  // otherwise per-bar identity stays stable across renders. The bars never
  // reorder, so length is the whole identity problem.
  const barKeys = useMemo(
    () => Array.from({ length: values.length }, () => crypto.randomUUID()),
    [values.length],
  );
  const clamped = Math.min(Math.max(progressPercent, 0), 100) / 100;
  const playedBars = Math.floor(clamped * values.length);
  return (
    <>
      {values.map((value, position) => {
        const played = position < playedBars;
        return (
          <Box
            key={barKeys[position]}
            sx={(theme) => ({
              flex: "0 0 auto",
              width: `${barWidth}px`,
              borderRadius: 999,
              height: `${Math.round(28 + value * 56)}%`,
              backgroundColor: played
                ? theme.vars?.palette.primary.main
                : ink(0.28),
              ...theme.applyStyles("dark", {
                backgroundColor: played
                  ? theme.vars?.palette.primary.main
                  : onDark(0.32),
              }),
            })}
          />
        );
      })}
    </>
  );
};
