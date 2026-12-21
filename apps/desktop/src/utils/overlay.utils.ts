import { invoke } from "@tauri-apps/api/core";
import type { DictationPillVisibility } from "@maus-inc/types";
import {
  enqueuePillBannerCommand,
  runToast,
  showToast,
} from "../actions/toast.actions";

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
      duration_ms: clampDuration(durationMs),
      seq: nextOutcomeSequence(),
    },
    shouldShow,
  );

/**
 * The visibility the pill was last told, which outcome routing reads.
 *
 * The preference is not the answer to "can the pill draw this": a hotkey start
 * on a hidden pill sends `while_active` for the session without touching the
 * stored preference, and only the pill knows which value it is drawing from.
 * Recording the value as it is sent keeps the outcome publisher reading the
 * same state the renderer does, including a change that is still in flight. It
 * starts at `while_active` because that is the renderers' own default, used
 * until the first write lands.
 */
let pillVisibilitySent: DictationPillVisibility = "while_active";

/** The value the pill last accepted, which a failed write falls back to. */
let pillVisibilityAccepted: DictationPillVisibility = "while_active";

/** Identifies the newest write, so an older failure cannot undo a newer one. */
let pillVisibilityWrite = 0;

/** Identifies the newest write the pill accepted. */
let pillVisibilityAcceptedWrite = 0;

/** Writes still waiting on the pill. */
let pillVisibilityInFlight = 0;

/**
 * Sends a visibility change and remembers the value the pill was told.
 *
 * The value is recorded before the round trip. An outcome can arrive while the
 * change is still in flight, and routing it by the previous value would send
 * it to a pill that has already been told to hide. A failed write restores the
 * last accepted value so routing keeps matching what the pill is drawing.
 *
 * Only the newest accepted write may move that value: a late success from an
 * older write describes a state the pill has already left. A failed newest
 * write restores the last accepted value straight away, even while older
 * writes are still in flight, so routing never follows a value the pill
 * refused. Once an older write does land, routing follows it, because the pill
 * accepted it after the failure.
 */
export const syncPillVisibility = async (
  visibility: DictationPillVisibility,
): Promise<void> => {
  const write = ++pillVisibilityWrite;
  pillVisibilitySent = visibility;
  pillVisibilityInFlight += 1;
  let landed = false;
  try {
    await invoke("set_pill_visibility", { visibility });
    landed = true;
    if (write > pillVisibilityAcceptedWrite) {
      pillVisibilityAcceptedWrite = write;
      pillVisibilityAccepted = visibility;
    }
  } finally {
    pillVisibilityInFlight -= 1;
    const newestFailed = !landed && write === pillVisibilityWrite;
    const settledOnAnOlderWrite =
      pillVisibilityInFlight === 0 &&
      pillVisibilityAcceptedWrite !== pillVisibilityWrite;
    if (newestFailed || settledOnAnOlderWrite) {
      pillVisibilitySent = pillVisibilityAccepted;
    }
  }
};

/** The visibility the native pill was last told, for outcome routing. */
export const getPillVisibilitySentToNative = (): DictationPillVisibility =>
  pillVisibilitySent;

/** Resets the recorded visibility. Test-only: one pill per process. */
export const resetPillVisibilityForTest = (): void => {
  pillVisibilitySent = "while_active";
  pillVisibilityAccepted = "while_active";
  pillVisibilityWrite = 0;
  pillVisibilityAcceptedWrite = 0;
  pillVisibilityInFlight = 0;
};
