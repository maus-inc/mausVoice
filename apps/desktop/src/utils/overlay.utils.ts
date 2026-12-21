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

let outcomeSequence = 0;

/** Resets the counter. Test-only: production numbers are monotonic for the run. */
export const resetPillOutcomeSequenceForTest = (): void => {
  outcomeSequence = 0;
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
 */
export const sendPillOutcome = ({
  text,
  tone = "info",
  durationMs,
}: PillOutcome): void => {
  outcomeSequence += 1;
  enqueuePillBannerCommand({
    type: "outcome",
    text,
    tone,
    duration_ms: clampDuration(durationMs),
    seq: outcomeSequence,
  }).catch((error: unknown) => {
    getLogger().warning(`Failed to show pill outcome: ${error}`);
  });
};
