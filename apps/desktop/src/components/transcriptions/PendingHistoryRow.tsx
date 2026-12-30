import { Box } from "@mui/material";
import { useEffect, useState } from "react";
import { useIntl } from "react-intl";
import type { PendingHistoryEntry } from "../../state/transcriptions.state";
import { useAppStore } from "../../store";
import { visuallyHidden } from "../../styles/a11y";
import {
  cssTransition,
  pendingHistoryRevealDelayMs,
} from "../../styles/motion";
import { TranscriptionRowSkeleton } from "./TranscriptionRowSkeleton";

/**
 * The hidden polite status for an incoming save.
 *
 * Rendered by every surface that can show a pending row and mounted even with
 * nothing to say: a live region only announces content that changes after it
 * exists in the DOM. The text is identical for every entry, so a second
 * concurrent save does not repeat the announcement.
 *
 * No `aria-busy` here. A busy live region defers its announcement until the
 * flag clears, and this one clears in the same commit that empties the text, so
 * the message would never be spoken.
 */
export const PendingHistoryAnnouncer = ({ active }: { active: boolean }) => {
  const intl = useIntl();
  return (
    <Box role="status" data-testid="pending-history-status" sx={visuallyHidden}>
      {active
        ? intl.formatMessage({
            defaultMessage: "Saving transcription to History",
          })
        : ""}
    </Box>
  );
};

export const usePendingHistoryEntries = (): PendingHistoryEntry[] =>
  useAppStore((state) => state.transcriptions.pendingHistoryEntries);

const useRevealedAfter = (delayMs: number): boolean => {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setRevealed(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);
  return revealed;
};

/**
 * One incoming row, drawn from the same skeleton parts as the initial load.
 *
 * The reveal waits a beat so a fast write swaps in the real card without a
 * skeleton flashing first. The row reserves its space from the first frame, so
 * the wait never shifts the list; only the paint is delayed. It is decoration,
 * not content: no focus targets, no pointer events, and hidden from assistive
 * tech, which hears the status region above instead.
 */
export const PendingHistoryRow = () => {
  const revealed = useRevealedAfter(pendingHistoryRevealDelayMs);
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
      <TranscriptionRowSkeleton firstLineWidth="84%" secondLineWidth="56%" />
    </Box>
  );
};
