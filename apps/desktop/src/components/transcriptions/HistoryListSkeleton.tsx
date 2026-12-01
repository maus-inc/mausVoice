import { Box, Stack } from "@mui/material";
import { useIntl } from "react-intl";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { transcriptionCardSx } from "./transcription-card.styles";

const ROW_TEXT_WIDTHS = [
  ["88%", "62%"],
  ["76%", "48%"],
  ["82%", "54%"],
] as const;

export type HistoryListSkeletonProps = {
  rows?: number;
};

/**
 * Content-shaped placeholder for the History list during initial hydration.
 *
 * Matches `TranscriptionRow`'s card footprint — time, pill-sized player on
 * the top row, two transcript lines, and the quiet date footer — so the real
 * cards swap in without a layout pop and a user with saved history never
 * sees "No transcriptions yet." flash while SQLite is still answering
 * (#406 §4). Shares the card shell styles with the real row and the shared
 * `skeletonPulse` token rather than a component-local shimmer.
 */
export const HistoryListSkeleton = ({ rows = 3 }: HistoryListSkeletonProps) => {
  const intl = useIntl();
  const barSx = useSkeletonBarSx();
  const visibleRows = ROW_TEXT_WIDTHS.slice(0, rows);
  return (
    <Box
      role="status"
      aria-busy="true"
      aria-label={intl.formatMessage({
        defaultMessage: "Loading transcriptions",
      })}
      data-testid="history-list-skeleton"
    >
      {visibleRows.map(([firstLine, secondLine]) => (
        <Box key={`${firstLine}-${secondLine}`} sx={{ mb: 1.5 }}>
          <Box sx={transcriptionCardSx}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
              <Box sx={{ ...barSx, width: 56, height: 13 }} />
              <Box
                sx={{
                  ...barSx,
                  flex: "1 1 0",
                  minWidth: 0,
                  maxWidth: 350,
                  height: 30,
                  borderRadius: 999,
                }}
              />
              <Box
                sx={{
                  ...barSx,
                  width: 74,
                  height: 26,
                  borderRadius: 999,
                  flexShrink: 0,
                  ml: "auto",
                }}
              />
            </Box>
            <Stack spacing={0.75} sx={{ mt: 1.25 }}>
              <Box sx={{ ...barSx, width: firstLine, height: 14 }} />
              <Box sx={{ ...barSx, width: secondLine, height: 14 }} />
            </Stack>
            <Box
              sx={{ display: "flex", alignItems: "center", gap: 0.5, mt: 1.25 }}
            >
              <Box
                sx={{ ...barSx, width: 14, height: 14, borderRadius: 999 }}
              />
              <Box sx={{ ...barSx, width: 96, height: 11 }} />
            </Box>
          </Box>
        </Box>
      ))}
    </Box>
  );
};
