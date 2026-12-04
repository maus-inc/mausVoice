import { Box, Divider, Stack } from "@mui/material";
import { useIntl } from "react-intl";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import {
  transcriptionCardSx,
  transcriptionDividerSx,
} from "./transcription-card.styles";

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
 * the top row, two transcript lines, the quiet date footer, and the thin row
 * divider — so the real cards swap in without a layout pop and a user with
 * saved history never sees "No transcriptions yet." flash while SQLite is still
 * answering (#406 §4). Shares the card shell styles with the real row and the
 * shared `skeletonPulse` token rather than a component-local shimmer.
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
        <Box key={`${firstLine}-${secondLine}`}>
          <Box sx={[transcriptionCardSx, { pointerEvents: "none" }]}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
              <Box
                sx={{
                  flex: "1 1 0px",
                  minWidth: "max-content",
                  display: "flex",
                  alignItems: "center",
                }}
              >
                <Box sx={{ ...barSx, width: 48, height: 12 }} />
              </Box>
              <Box
                sx={{
                  ...barSx,
                  flex: "0 1 236px",
                  maxWidth: 236,
                  minWidth: 0,
                  height: 26,
                  borderRadius: 999,
                }}
              />
              <Box
                sx={{
                  flex: "1 1 0px",
                  minWidth: "max-content",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                }}
              >
                <Box
                  sx={{
                    ...barSx,
                    width: 82,
                    height: 26,
                    borderRadius: 999,
                    flexShrink: 0,
                  }}
                />
              </Box>
            </Box>
            <Stack spacing={0.75} sx={{ mt: 0.75 }}>
              <Box sx={{ ...barSx, width: firstLine, height: 15 }} />
              <Box sx={{ ...barSx, width: secondLine, height: 15 }} />
            </Stack>
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                mt: 0.75,
                justifyContent: "space-between",
              }}
            >
              <Box sx={{ ...barSx, width: 96, height: 12 }} />
              <Box
                sx={{ ...barSx, width: 72, height: 20, borderRadius: 999 }}
              />
            </Box>
          </Box>
          <Divider sx={transcriptionDividerSx} />
        </Box>
      ))}
    </Box>
  );
};
