import { Box } from "@mui/material";
import { useIntl } from "react-intl";
import { TranscriptionRowSkeleton } from "./TranscriptionRowSkeleton";

const ROW_TEXT_WIDTHS = [
  ["88%", "62%", "41%"],
  ["76%", "48%", "35%"],
  ["82%", "54%", "38%"],
] as const;

export type HistoryListSkeletonProps = {
  rows?: number;
};

/**
 * Content-shaped placeholder for the History list during initial hydration.
 *
 * Matches `TranscriptionRow`'s card footprint — time, pill-sized player on
 * the top row, three transcript lines, the quiet date footer, and the thin row
 * divider — so the real cards swap in without a layout pop and a user with
 * saved history never sees "No transcriptions yet." flash while SQLite is still
 * answering (#406 §4). Shares the card shell styles with the real row and the
 * shared `skeletonPulse` token rather than a component-local shimmer.
 */
export const HistoryListSkeleton = ({ rows = 3 }: HistoryListSkeletonProps) => {
  const intl = useIntl();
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
      {visibleRows.map(([firstLine, secondLine, thirdLine]) => (
        <TranscriptionRowSkeleton
          key={`${firstLine}-${secondLine}-${thirdLine}`}
          firstLineWidth={firstLine}
          secondLineWidth={secondLine}
          thirdLineWidth={thirdLine}
        />
      ))}
    </Box>
  );
};
