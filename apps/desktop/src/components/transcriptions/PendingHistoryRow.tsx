import { Box } from "@mui/material";
import { useIntl } from "react-intl";
import type { PendingHistoryEntry } from "../../state/transcriptions.state";
import { useAppStore } from "../../store";
import { visuallyHidden } from "../../styles/a11y";
import { cssTransition } from "../../styles/motion";
import { TranscriptionRowSkeleton } from "./TranscriptionRowSkeleton";

/**
 * The hidden polite status for an incoming save.
 *
 * Mounted once above the routes, beside the snackbar emitter, and never by a
 * surface that shows a pending row: a live region only announces content that
 * changes after it exists in the DOM, so a History page that mounted it with a
 * save already in flight would open silently. The text is identical for every
 * entry, so a second concurrent save does not repeat the announcement.
 *
 * No `aria-busy` here. A busy live region defers its announcement until the
 * flag clears, and this one clears in the same commit that empties the text, so
 * the message would never be spoken.
 */
export const PendingHistoryAnnouncer = () => {
  const intl = useIntl();
  const pending = usePendingHistoryEntries();
  return (
    <Box role="status" data-testid="pending-history-status" sx={visuallyHidden}>
      {pending.length > 0
        ? intl.formatMessage({
            defaultMessage: "Saving transcription to History",
          })
        : ""}
    </Box>
  );
};

export const usePendingHistoryEntries = (): PendingHistoryEntry[] =>
  useAppStore((state) => state.transcriptions.pendingHistoryEntries);

/**
 * The bars the incoming row draws, also used by the resolve that follows it.
 *
 * Shared so the placeholder a person watched fading out is the same shape as
 * the one that was on screen a frame earlier.
 */
export const PENDING_ROW_WIDTHS = {
  firstLineWidth: "84%",
  secondLineWidth: "56%",
} as const;

/**
 * One incoming row, drawn from the same skeleton parts as the initial load.
 *
 * The reveal waits a beat, and `revealed` is owned by the slot so a fast write
 * can swap in the real card without a skeleton flashing first. The row reserves
 * its space from the first frame, so the wait never shifts the list; only the
 * paint is delayed. It is decoration, not content: no focus targets, no pointer
 * events, and hidden from assistive tech, which hears the status region above
 * instead.
 */
export const PendingHistoryRow = ({ revealed }: { revealed: boolean }) => {
  return (
    <Box
      data-testid="pending-history-row"
      aria-hidden="true"
      sx={{
        opacity: revealed ? 1 : 0,
        transition: cssTransition("opacity"),
        pointerEvents: "none",
      }}
    >
      <TranscriptionRowSkeleton {...PENDING_ROW_WIDTHS} />
    </Box>
  );
};
