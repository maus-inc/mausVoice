import { Box, useTheme } from "@mui/material";

const RING_SIZE = 14;
const RING_STROKE = 1.8;
const RADIUS = (RING_SIZE - RING_STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export type ModelProgressRingProps = {
  /** 0 to 100, or null while the backend has not reported a fraction. */
  percent: number | null;
};

/**
 * The arc inside a row's transfer pill.
 *
 * A ring rather than a bar so the pill keeps its height in every state. It is
 * decoration: the pill around it carries the progressbar role and writes the
 * number as text, so the reading never depends on the arc and the arc never
 * has to animate to say "still starting". Nothing here moves, which is why the
 * reduced-motion setting has nothing to freeze.
 *
 * An unreported fraction draws an empty track, never a fixed arc. A quarter
 * arc would be indistinguishable from a real 25% report, and the pill writes
 * "Starting" beside it, so the empty ring says "no number yet" and cannot be
 * read as one. The arc is left out entirely at zero for the same reason the
 * track has no cap: a rounded cap on a zero-length dash paints a dot, which
 * reads as a report of a little progress that never happened.
 */
export const ModelProgressRing = ({ percent }: ModelProgressRingProps) => {
  const theme = useTheme();
  const filled =
    percent == null
      ? 0
      : (Math.max(0, Math.min(100, percent)) / 100) * CIRCUMFERENCE;

  return (
    <Box
      component="svg"
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      aria-hidden="true"
      focusable="false"
      sx={{
        width: RING_SIZE,
        height: RING_SIZE,
        flexShrink: 0,
        transform: "rotate(-90deg)",
      }}
    >
      <circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RADIUS}
        fill="none"
        stroke={theme.vars?.palette.divider ?? theme.palette.divider}
        strokeWidth={RING_STROKE}
      />
      {filled > 0 ? (
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          strokeDasharray={`${filled} ${CIRCUMFERENCE}`}
        />
      ) : null}
    </Box>
  );
};
