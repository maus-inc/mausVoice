import { invoke } from "@tauri-apps/api/core";
import {
  enqueuePillBannerCommand,
  runToast,
  showToast,
} from "../actions/toast.actions";
import { getLogger } from "./log.utils";

export const sendPillFlashMessage = (message: string): void => {
  // Share the toast queue so a flash cannot race an actionable toast and appear
  // in the wrong order on the native pill.
  runToast(showToast({ message }));
};

export const sendPillFireworks = (message: string): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "fireworks", message }),
  }).catch(console.error);
};

export const sendPillFlame = (message: string): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "flame", message }),
  }).catch(console.error);
};

export const sendPillStageText = (text: string | null): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "stage_text", text }),
  }).catch(console.error);
};

/** How a terminal outcome reads on the pill. */
export type PillOutcomeTone = "success" | "info" | "error";

export type PillOutcome = {
  text: string;
  tone?: PillOutcomeTone;
  durationMs?: number;
};

/**
 * The window an outcome may stay on screen. The native pill clamps to the same
 * window, and the desktop mirrors it so the two cannot disagree about how long
 * a result is readable.
 */
export const PILL_OUTCOME_MIN_MS = 1_200;

/** The longest an outcome may stay on screen. */
export const PILL_OUTCOME_MAX_MS = 5_000;

/** How long an outcome stays up when the caller names no duration. */
export const PILL_OUTCOME_DEFAULT_MS = 4_000;

/**
 * The last number the pill was sent.
 *
 * A wall-clock reading rather than a count, because the pill keeps its own mark
 * across a desktop page reload. A counter restarts at one after a reload while
 * the pill still holds the number it last applied, and every outcome until the
 * counter caught up would be dropped. A reading always lands past the one
 * before it, and `Math.max` keeps it monotonic within one page lifetime when the
 * clock steps backwards.
 */
let lastOutcomeSequence = 0;

const nextOutcomeSequence = (): number => {
  lastOutcomeSequence = Math.max(Date.now(), lastOutcomeSequence + 1);
  return lastOutcomeSequence;
};

/** Resets the mark. Test-only: production numbers are monotonic for the run. */
export const resetPillOutcomeSequenceForTest = (): void => {
  lastOutcomeSequence = 0;
};

const clampDuration = (durationMs: number | undefined): number => {
  if (!Number.isFinite(durationMs ?? PILL_OUTCOME_DEFAULT_MS)) {
    return PILL_OUTCOME_DEFAULT_MS;
  }
  const requested = Math.round(durationMs ?? PILL_OUTCOME_DEFAULT_MS);
  return Math.min(
    Math.max(requested, PILL_OUTCOME_MIN_MS),
    PILL_OUTCOME_MAX_MS,
  );
};

/**
 * Shows a terminal dictation outcome on the native pill.
 *
 * This is the pill surface for a result the user should notice: a recording
 * saved for retry, audio that could not be preserved, or a partial transcript.
 * Transient events that do not change the recording outcome stay on
 * `sendPillFlashMessage`, so the two never describe the same event twice.
 *
 * The sequence grows across recordings because the pill compares it across
 * them: an outcome from an older recording is dropped instead of replacing the
 * newer one's.
 *
 * `shouldShow` is asked again when the message reaches the head of the toast
 * queue. The caller's own check runs when the outcome is produced, and a
 * recording can start while an earlier banner is still queued, so the check has
 * to be repeated at delivery or the outcome lands over the new recording.
 */
export const sendPillOutcome = (
  { text, tone = "info", durationMs }: PillOutcome,
  shouldShow?: () => boolean,
): void => {
  enqueuePillBannerCommand(
    {
      type: "outcome",
      text,
      tone,
      duration_ms: clampDuration(durationMs),
      seq: nextOutcomeSequence(),
    },
    shouldShow,
  ).catch((error: unknown) => {
    getLogger().warning(`Failed to show pill outcome: ${error}`);
  });
};
