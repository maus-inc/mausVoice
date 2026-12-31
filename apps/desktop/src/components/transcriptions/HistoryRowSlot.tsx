import { Box, keyframes } from "@mui/material";
import { useLayoutEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../hooks/reduced-motion.hooks";
import {
  cssEase,
  easeOutCubic,
  pendingHistoryRevealDelayMs,
  rowResolve,
  rowResolveMs,
} from "../../styles/motion";
import { PendingHistoryRow, PENDING_ROW_WIDTHS } from "./PendingHistoryRow";
import { TranscriptionRow } from "./TranscriptRow";
import { TranscriptionRowSkeleton } from "./TranscriptionRowSkeleton";

const resolveIn = keyframes`
  from {
    opacity: 0;
    filter: blur(${rowResolve.blurPx}px);
  }
  to {
    opacity: 1;
    filter: blur(0);
  }
`;

const resolveOut = keyframes`
  from {
    opacity: 1;
    filter: blur(0);
  }
  to {
    opacity: 0;
    filter: blur(${rowResolve.blurPx}px);
  }
`;

export type HistoryRowSlotProps = {
  id: string;
  pending: boolean;
};

/**
 * One History slot, whether it holds a placeholder or the saved row.
 *
 * The placeholder and the row are different trees, so the swap used to be a
 * cut: the bars vanished and the card appeared sharp in the same frame. The
 * slot keeps its identity across that swap, which lets it play the saved row in
 * from `rowResolve.blurPx` while the bars it replaced leave over the same
 * window, both inside the height the row already reserved.
 *
 * The resolve only runs when the placeholder was actually on screen. A write
 * that settles inside `pendingHistoryRevealDelayMs` never painted bars, so it
 * takes the slot directly and no skeleton flashes.
 */
export const HistoryRowSlot = ({ id, pending }: HistoryRowSlotProps) => {
  const prefersReducedMotion = usePrefersReducedMotion();
  const [revealed, setRevealed] = useState(false);
  const [resolving, setResolving] = useState(false);
  const wasPending = useRef(pending);

  useLayoutEffect(() => {
    if (pending) {
      wasPending.current = true;
      if (revealed) {
        return;
      }
      const revealTimer = window.setTimeout(
        () => setRevealed(true),
        pendingHistoryRevealDelayMs,
      );
      return () => window.clearTimeout(revealTimer);
    }
    const resolvedFromPlaceholder = wasPending.current && revealed;
    wasPending.current = false;
    if (!resolvedFromPlaceholder) {
      return;
    }
    if (prefersReducedMotion) {
      setRevealed(false);
      return;
    }
    setResolving(true);
    const settleTimer = window.setTimeout(() => {
      setResolving(false);
      setRevealed(false);
    }, rowResolveMs);
    return () => window.clearTimeout(settleTimer);
  }, [pending, revealed, prefersReducedMotion]);

  if (pending) {
    return <PendingHistoryRow revealed={revealed} />;
  }

  return (
    <Box sx={{ position: "relative" }}>
      <Box
        sx={{
          animation: resolving
            ? `${resolveIn} ${rowResolve.inSeconds}s ${cssEase(easeOutCubic)} both`
            : "none",
        }}
      >
        <TranscriptionRow id={id} />
      </Box>
      {resolving ? (
        <Box
          aria-hidden="true"
          data-testid="pending-history-resolve"
          sx={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            animation: `${resolveOut} ${rowResolve.outSeconds}s ${cssEase(easeOutCubic)} both`,
          }}
        >
          <TranscriptionRowSkeleton {...PENDING_ROW_WIDTHS} />
        </Box>
      ) : null}
    </Box>
  );
};
