import { useCallback, useEffect, useRef } from "react";

/**
 * Delay before a plain transcript click forwards to the row's single details
 * trigger: long enough that a double-click's second press arrives first, short
 * enough that a single click still feels immediate.
 */
const transcriptForwardDelayMs = 300;

/**
 * Selection-safe activation for the transcript layer.
 *
 * The layer sits above the details trigger so pointer drags stay selectable.
 * Only a plain click (no live selection) forwards to the one native trigger,
 * keeping a single activation path for opening details. Forwarding waits out
 * the double-click window and re-checks the selection so click-to-open never
 * steals a double-click word selection. Any later pointer press or key
 * anywhere cancels a pending forward, so a stale timer cannot reopen details
 * over Copy, Options or another row's own activation. The timer and its
 * document-level guards are removed when the forward fires, when it is
 * cancelled, and on unmount.
 */
export function useTranscriptClickForward(): (
  event: React.MouseEvent<HTMLDivElement>,
) => void {
  const transcriptForwardTimer = useRef<number | null>(null);
  const transcriptForwardGuards = useRef<
    Array<{ type: string; fn: EventListener }>
  >([]);

  const cancelTranscriptForward = useCallback(() => {
    if (transcriptForwardTimer.current !== null) {
      window.clearTimeout(transcriptForwardTimer.current);
      transcriptForwardTimer.current = null;
    }
    for (const guard of transcriptForwardGuards.current) {
      document.removeEventListener(guard.type, guard.fn, true);
    }
    transcriptForwardGuards.current = [];
  }, []);

  useEffect(() => cancelTranscriptForward, [cancelTranscriptForward]);

  return useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      const layer = event.currentTarget;
      cancelTranscriptForward();
      const onSupersedingInteraction = () => cancelTranscriptForward();
      for (const type of ["pointerdown", "keydown"]) {
        document.addEventListener(type, onSupersedingInteraction, true);
        transcriptForwardGuards.current.push({
          type,
          fn: onSupersedingInteraction,
        });
      }
      transcriptForwardTimer.current = window.setTimeout(() => {
        transcriptForwardTimer.current = null;
        for (const guard of transcriptForwardGuards.current) {
          document.removeEventListener(guard.type, guard.fn, true);
        }
        transcriptForwardGuards.current = [];
        const current = window.getSelection();
        if (current && !current.isCollapsed) return;
        layer
          .closest("[data-transcription-row]")
          ?.querySelector<HTMLButtonElement>("button[data-details-trigger]")
          ?.click();
      }, transcriptForwardDelayMs);
    },
    [cancelTranscriptForward],
  );
}
