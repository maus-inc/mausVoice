import { Box } from "@mui/material";
import { useIntl } from "react-intl";

const RING_SIZE = 34;
const RING_STROKE = 3;
const RADIUS = (RING_SIZE - RING_STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export type ModelProgressRingProps = {
  /** 0 to 100, or null while the backend has not reported a fraction. */
  percent: number | null;
  /** Accessible name for the progress, for example "Download progress for X". */
  label: string;
  paused?: boolean;
};

/**
 * The transfer indicator that takes the action slot of a row.
 *
 * A ring rather than a full-width bar so the row keeps its single line and the
 * control column stays the same width in every state. The percentage is drawn
 * inside the ring and also announced, so the reading never depends on the arc
 * alone. An unreported fraction draws a quarter arc that spins; the global
 * reduced-motion rule freezes it, and the percentage text is the fallback.
 */
export const ModelProgressRing = ({
  percent,
  label,
  paused = false,
}: ModelProgressRingProps) => {
  const intl = useIntl();
  const known = percent != null;
  const filled = known
    ? (Math.max(0, Math.min(100, percent)) / 100) * CIRCUMFERENCE
    : CIRCUMFERENCE / 4;

  return (
    <Box
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? Math.round(percent) : undefined}
      aria-valuetext={
        known
          ? intl.formatMessage(
              { defaultMessage: "{percent}%" },
              { percent: Math.round(percent) },
            )
          : intl.formatMessage({ defaultMessage: "Starting download" })
      }
      sx={{
        position: "relative",
        width: RING_SIZE,
        height: RING_SIZE,
        flexShrink: 0,
        display: "grid",
        placeItems: "center",
        color: paused ? "warning.main" : "text.primary",
      }}
    >
      <Box
        component="svg"
        viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
        aria-hidden="true"
        sx={{
          position: "absolute",
          inset: 0,
          transform: "rotate(-90deg)",
          ...(known
            ? {}
            : {
                animation: "model-ring-spin 1s linear infinite",
                "@keyframes model-ring-spin": {
                  to: { transform: "rotate(270deg)" },
                },
              }),
        }}
      >
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={RING_STROKE}
          opacity={0.18}
        />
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
      </Box>
      {known ? (
        <Box
          component="span"
          sx={{
            fontSize: 10,
            fontWeight: 600,
            fontVariantNumeric: "tabular-nums",
            lineHeight: 1,
            color: "text.secondary",
          }}
        >
          {Math.round(percent)}%
        </Box>
      ) : null}
    </Box>
  );
};
