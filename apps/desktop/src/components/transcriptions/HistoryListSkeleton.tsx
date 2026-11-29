import { keyframes } from "@emotion/react";
import { Box, Stack } from "@mui/material";
import { useReducedMotion } from "framer-motion";
import { useIntl } from "react-intl";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { cssEase, skeletonPulse } from "../../styles/motion";
import { surfaces } from "../../styles/palette";

/**
 * Content-shaped placeholder for the History list's first load.
 *
 * History rows have a predictable shape — a timestamp/action header over a few
 * lines of transcript — so the placeholder mirrors that geometry rather than
 * showing a generic spinner or, worse, the "No transcriptions yet" empty state
 * while the fetch is still in flight (NN/g: a skeleton for content with a known
 * structure; the empty state is reserved for a settled zero-result load).
 *
 * It reuses the shared `skeletonPulse` token and the `level3` surface colour so
 * it matches the heatmap skeleton's quiet breathing in both schemes, and it
 * pauses entirely under reduced motion. The whole stack pulses as one animation
 * rather than one per bar, and the bars carry no text, so the only thing a screen
 * reader receives is the single `role="status"` loading label.
 */
const breath = keyframes`
  0%, 100% { opacity: ${skeletonPulse.maxOpacity}; }
  50% { opacity: ${skeletonPulse.minOpacity}; }
`;

const ROW_COUNT = 5;
// Stable ids for the fixed set of placeholder rows. The skeleton never
// reorders, but keying on a constant id rather than the array index keeps the
// reconciliation identity stable if the row count ever changes.
const ROW_KEYS = Array.from(
  { length: ROW_COUNT },
  (_, index) => `history-skeleton-row-${index}`,
);

const Bar = ({
  color,
  width,
  height,
  round,
}: {
  color: string;
  width: number | string;
  height: number;
  round?: boolean;
}) => (
  <Box
    aria-hidden
    sx={{
      bgcolor: color,
      borderRadius: round ? "50%" : 1,
      pointerEvents: "none",
      flexShrink: 0,
      width,
      height,
    }}
  />
);

export const HistoryListSkeleton = () => {
  const reduceMotion = useReducedMotion();
  const intl = useIntl();
  // Resolve the surface colour the same way the heatmap skeleton does — from
  // the active scheme — rather than reading `theme.vars`, so the placeholder
  // also renders under a bare theme (e.g. the dialog-labelling tests).
  const isDark = useIsDarkMode();
  const barColor = isDark ? surfaces.dark.level3 : surfaces.light.level3;
  const pulse = reduceMotion
    ? "none"
    : `${breath} ${skeletonPulse.duration}s ${cssEase(skeletonPulse.ease)} infinite`;

  return (
    <Stack
      role="status"
      aria-busy="true"
      aria-label={intl.formatMessage({
        defaultMessage: "Loading transcriptions",
      })}
      sx={{
        width: "100%",
        animation: pulse,
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      {ROW_KEYS.map((key) => (
        <Box key={key} sx={{ mt: 1.5, px: 1, py: 0.5 }}>
          <Stack
            direction="row"
            sx={{
              alignItems: "center",
              justifyContent: "space-between",
              mb: 1,
            }}
          >
            <Bar color={barColor} width={88} height={12} />
            <Stack direction="row" spacing={1}>
              <Bar color={barColor} width={16} height={16} round />
              <Bar color={barColor} width={16} height={16} round />
            </Stack>
          </Stack>
          <Stack spacing={0.75}>
            <Bar color={barColor} width="100%" height={14} />
            <Bar color={barColor} width="86%" height={14} />
          </Stack>
        </Box>
      ))}
    </Stack>
  );
};
