import { invoke } from "@tauri-apps/api/core";
import type { DictationPillVisibility } from "@maus-inc/types";
import type { OverlayPhase } from "../types/overlay.types";
import type { ToastType } from "../types/toast.types";
import {
  enqueuePillBannerCommand,
  runToast,
  showToast,
} from "../actions/toast.actions";
import { createPillStageSequencer } from "./pill-stage-sequence";

export const sendPillFlashMessage = (
  message: string,
  options?: { duration?: number; toastType?: ToastType },
): void => {
  // Share the toast queue so a flash cannot race an actionable toast and appear
  // in the wrong order on the native pill.
  runToast(showToast({ message, ...options }));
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

const pillStageSequence = createPillStageSequencer((text) => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "stage_text", text }),
  }).catch(console.error);
});

export const sendPillStageText = (text: string | null): void => {
  pillStageSequence.send(text);
};

/**
 * Writes a phase to the pill and keeps the label sequencer in step with it.
 *
 * The native pill clears its stored stage label when it enters `idle` or leaves
 * `loading` for another phase, so the sequencer forgets the label it painted at
 * that same moment instead of holding a window the pill no longer honours. Both
 * renderer phase writers call this: the bookkept writer in the dictation side
 * effects and the strategies' direct write.
 */
export const sendPillPhase = (phase: OverlayPhase): Promise<void> => {
  if (phase !== "loading") {
    pillStageSequence.forget();
  }
  return invoke("set_phase", { phase });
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
 * Where the last number sent to the pill is kept between page loads.
 *
 * The pill holds its own mark for the life of its process, and a reloaded
 * webview keeps that process alive. A number this page starts below is dropped
 * by the pill, so the mark has to outlive the page that allocated it.
 */
const PILL_OUTCOME_SEQUENCE_KEY = "mausvoice.pill-outcome-sequence";

const readStoredOutcomeSequence = (): number => {
  try {
    const stored = Number(
      globalThis.localStorage?.getItem(PILL_OUTCOME_SEQUENCE_KEY),
    );
    return Number.isFinite(stored) ? stored : 0;
  } catch {
    return 0;
  }
};

const storeOutcomeSequence = (sequence: number): void => {
  try {
    globalThis.localStorage?.setItem(
      PILL_OUTCOME_SEQUENCE_KEY,
      String(sequence),
    );
  } catch {
    // Storage unavailable or full. The page still numbers its own outcomes.
  }
};

/**
 * The last number the pill was sent.
 *
 * A wall-clock reading rather than a count, because the pill keeps its own mark
 * across a desktop page reload. A counter restarts at one after a reload while
 * the pill still holds the number it last applied, and every outcome until the
 * counter caught up would be dropped. A reading lands past the previous one, and
 * `Math.max` against the remembered mark keeps it monotonic within one page
 * lifetime and across a reload when a clock correction or a suspend stepped the
 * reading back.
 *
 * The mark is a delivery stamp, not application state: nothing renders it and
 * no control owns it, so it stays out of the store the UI reads from.
 */
let lastOutcomeSequence = readStoredOutcomeSequence();

const nextOutcomeSequence = (): number => {
  lastOutcomeSequence = Math.max(Date.now(), lastOutcomeSequence + 1);
  storeOutcomeSequence(lastOutcomeSequence);
  return lastOutcomeSequence;
};

/** Resets the mark. Test-only: production numbers are monotonic for the run. */
export const resetPillOutcomeSequenceForTest = (): void => {
  lastOutcomeSequence = 0;
  try {
    globalThis.localStorage?.removeItem(PILL_OUTCOME_SEQUENCE_KEY);
  } catch {
    // Nothing to clear.
  }
};

export const clampPillOutcomeDurationMs = (
  durationMs: number | undefined,
): number => {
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
 *
 * The promise resolves `true` when the message reached the pill, resolves
 * `false` when `shouldShow` dropped it before delivery, and rejects when the
 * pill cannot be reached. A caller that has another surface to show the text on
 * uses both of the non-delivered results.
 */
export const sendPillOutcome = (
  { text, tone = "info", durationMs }: PillOutcome,
  shouldShow?: () => boolean,
): Promise<boolean> =>
  enqueuePillBannerCommand(
    {
      type: "outcome",
      text,
      tone,
      duration_ms: clampPillOutcomeDurationMs(durationMs),
      seq: nextOutcomeSequence(),
    },
    shouldShow,
  );

/** The visibility the pill last accepted. */
let pillVisibilityAccepted: DictationPillVisibility = "while_active";

/** Identifies the newest accepted write, so a late success cannot overwrite it. */
let pillVisibilityAcceptedWrite = 0;

/** Identifies the newest write, so only it may hold the routing value. */
let pillVisibilityWrite = 0;

/**
 * The newest write still waiting on the pill, or `null` once it settled.
 *
 * Outcome routing reads this before the accepted value: an outcome can arrive
 * while a visibility change is in flight, and routing it by the accepted value
 * would send it to a pill that has already been told to hide. The preference
 * is not the answer to "can the pill draw this" either, because a hotkey start
 * on a hidden pill sends `while_active` for the session without touching the
 * stored preference. Deriving the routing value from these two fields means no
 * failure has to roll anything back, so a late success and a late failure can
 * never undo each other.
 */
let pillVisibilityPending: {
  write: number;
  value: DictationPillVisibility;
} | null = null;

/**
 * Sends a visibility change and records what the pill was told.
 *
 * The value holds the routing slot until the write settles, then routing falls
 * back to the last accepted value. A refused write therefore leaves routing on
 * what the pill is still drawing, and an older write that lands afterwards
 * moves it, because the pill accepted that value last.
 */
export const syncPillVisibility = async (
  visibility: DictationPillVisibility,
): Promise<void> => {
  const write = ++pillVisibilityWrite;
  pillVisibilityPending = { write, value: visibility };
  try {
    await invoke("set_pill_visibility", { visibility });
    if (write > pillVisibilityAcceptedWrite) {
      pillVisibilityAcceptedWrite = write;
      pillVisibilityAccepted = visibility;
    }
  } finally {
    if (pillVisibilityPending?.write === write) pillVisibilityPending = null;
  }
};

/** The visibility the pill is drawing or is about to draw. */
export const getPillVisibilitySentToNative = (): DictationPillVisibility =>
  pillVisibilityPending?.value ?? pillVisibilityAccepted;

/** Resets the recorded visibility. Test-only: one pill per process. */
export const resetPillVisibilityForTest = (): void => {
  pillVisibilityAccepted = "while_active";
  pillVisibilityAcceptedWrite = 0;
  pillVisibilityWrite = 0;
  pillVisibilityPending = null;
};
