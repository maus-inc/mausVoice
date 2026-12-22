import { getVoiceActivationRepo } from "../repos";
import { getAppState, produceAppState } from "../store";
import type { PendingVoiceSampleDelete } from "../state/voice-sample-delete.state";
import { getLogger } from "./log.utils";
import type { VoiceActivationSample } from "./voice-activation.utils";

/**
 * How long a removed clip stays recoverable. The descriptor leaves the saved
 * list at once, so the clip disappears from settings; its audio stays on disk
 * until this window closes so Undo can put the descriptor back.
 */
export const VOICE_SAMPLE_UNDO_MS = 5_000;

export type { PendingVoiceSampleDelete } from "../state/voice-sample-delete.state";

// Timer handles are resources, not state, so they stay out of the store.
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const pendingEntries = (): Record<string, PendingVoiceSampleDelete> =>
  getAppState().pendingVoiceSampleDeletes;

const clearTimer = (id: string): void => {
  const timer = timers.get(id);
  if (timer === undefined) return;
  clearTimeout(timer);
  timers.delete(id);
};

const removeEntry = (id: string): void => {
  produceAppState((draft) => {
    delete draft.pendingVoiceSampleDeletes[id];
  });
};

const deleteFile = (sample: VoiceActivationSample): void => {
  void getVoiceActivationRepo()
    .deleteSample(sample.id)
    .catch((error) => {
      getLogger().warning(
        `Failed to delete a voice activation sample file: ${error}`,
      );
    });
};

/** Deletes every pending file now. A closed window cannot wait for its timers,
 *  so the audio is removed on the way out instead of outliving its descriptor. */
const flush = (): void => {
  const entries = Object.values(pendingEntries());
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  produceAppState((draft) => {
    draft.pendingVoiceSampleDeletes = {};
  });
  for (const entry of entries) deleteFile(entry.sample);
  detachFlush();
};

const detachFlush = (): void => {
  if (
    timers.size > 0 ||
    Object.keys(pendingEntries()).length > 0 ||
    typeof window === "undefined"
  ) {
    return;
  }
  window.removeEventListener("pagehide", flush);
};

const commit = (id: string): void => {
  const entry = pendingEntries()[id];
  clearTimer(id);
  if (!entry) return;
  produceAppState((draft) => {
    delete draft.pendingVoiceSampleDeletes[id];
    // The clip is now permanently gone from the saved list, so every pending
    // clip that sat after it moves one place earlier. Without this, an undo
    // after an earlier delete expires restores the clip one place too far.
    for (const pending of Object.values(draft.pendingVoiceSampleDeletes)) {
      if (pending.index > entry.index) pending.index -= 1;
    }
  });
  deleteFile(entry.sample);
  detachFlush();
};

const attachFlush = (): void => {
  if (typeof window === "undefined") return;
  // `flush` is a stable reference and the DOM discards an identical
  // (type, callback, capture) listener, so this holds one registration however
  // many clips are waiting.
  window.addEventListener("pagehide", flush);
};

export const scheduleVoiceSampleDelete = ({
  sample,
  index,
}: PendingVoiceSampleDelete): void => {
  clearTimer(sample.id);
  const timer = setTimeout(() => commit(sample.id), VOICE_SAMPLE_UNDO_MS);
  timers.set(sample.id, timer);
  produceAppState((draft) => {
    draft.pendingVoiceSampleDeletes[sample.id] = { sample, index };
  });
  attachFlush();
};

/** Stops the pending file delete and hands the descriptor back for a restore. */
export const cancelVoiceSampleDelete = (
  id: string,
): PendingVoiceSampleDelete | null => {
  const entry = pendingEntries()[id];
  if (!entry) return null;
  clearTimer(id);
  removeEntry(id);
  detachFlush();
  return entry;
};

/** Test seam: drops every timer and pending entry without touching the disk. */
export const resetPendingVoiceSampleDeletes = (): void => {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  produceAppState((draft) => {
    draft.pendingVoiceSampleDeletes = {};
  });
  detachFlush();
};
