import { Box, Divider, Stack } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { useIntl } from "react-intl";
import {
  cssEase,
  reducedMotionQuery,
  skeletonPulse,
} from "../../styles/motion";

const skeletonBreath = keyframes`
  0%, 100% { opacity: ${skeletonPulse.minOpacity}; }
  50% { opacity: ${skeletonPulse.maxOpacity}; }
`;

const barSx = {
  borderRadius: 0.75,
  bgcolor: "action.hover",
  animation: `${skeletonBreath} ${skeletonPulse.duration}s ${cssEase(skeletonPulse.ease)} infinite`,
  [`@media ${reducedMotionQuery}`]: {
    animation: "none",
    opacity: skeletonPulse.minOpacity,
  },
} as const;

const ROW_TEXT_WIDTHS = [
  ["88%", "62%"],
  ["76%", "48%"],
  ["82%", "54%"],
] as const;

/**
 * Content-shaped placeholder for the History list during initial hydration.
 *
 * Matches `TranscriptionRow`'s footprint — timestamp header, two transcript
 * lines, and the 350px audio pill — so the real rows swap in without a layout
 * pop and a user with saved history never sees "No transcriptions yet." flash
 * while SQLite is still answering (#406 §4). Uses the shared `skeletonPulse`
 * token rather than a component-local shimmer.
 */
export const HistoryListSkeleton = () => {
  const intl = useIntl();
  return (
    <Box
      role="status"
      aria-busy="true"
      aria-label={intl.formatMessage({
        defaultMessage: "Loading transcriptions",
      })}
      data-testid="history-list-skeleton"
    >
      {ROW_TEXT_WIDTHS.map(([firstLine, secondLine], index) => (
        <Box key={index}>
          <Box sx={{ mt: 1.5, py: 0.5 }}>
            <Box sx={{ ...barSx, width: 96, height: 12 }} />
            <Stack spacing={0.75} sx={{ my: 1.25 }}>
              <Box sx={{ ...barSx, width: firstLine, height: 14 }} />
              <Box sx={{ ...barSx, width: secondLine, height: 14 }} />
            </Stack>
            <Box
              sx={{
                ...barSx,
                width: "100%",
                maxWidth: 350,
                height: 30,
                borderRadius: 999,
              }}
            />
          </Box>
          <Divider sx={{ mt: 1.5 }} />
        </Box>
      ))}
    </Box>
  );
};
