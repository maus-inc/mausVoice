import { getVoiceActivationRepo } from "../repos";
import { getAppState, produceAppState } from "../store";
import type {
  PendingVoiceSampleDelete,
  PendingVoiceSampleDeleteEntry,
} from "../state/voice-sample-delete.state";
import { getLogger } from "./log.utils";
import type { VoiceActivationSample } from "./voice-activation.utils";

/**
 * How long a removed clip stays recoverable. The descriptor leaves the saved
 * list at once, so the clip disappears from settings; its audio stays on disk
 * until this window closes so Undo can put the descriptor back.
 */
export const VOICE_SAMPLE_UNDO_MS = 5_000;

export type { PendingVoiceSampleDelete } from "../state/voice-sample-delete.state";

const pendingEntries = (): Record<string, PendingVoiceSampleDeleteEntry> =>
  getAppState().pendingVoiceSampleDeletes;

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
  for (const entry of entries) clearTimeout(entry.timer);
  produceAppState((draft) => {
    draft.pendingVoiceSampleDeletes = {};
  });
  for (const entry of entries) deleteFile(entry.sample);
  detachFlush();
};

const detachFlush = (): void => {
  if (
    Object.keys(pendingEntries()).length > 0 ||
    typeof window === "undefined"
  ) {
    return;
  }
  window.removeEventListener("pagehide", flush);
};

const commit = (id: string): void => {
  const entry = pendingEntries()[id];
  if (!entry) return;
  clearTimeout(entry.timer);
  removeEntry(id);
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
  const existing = pendingEntries()[sample.id];
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => commit(sample.id), VOICE_SAMPLE_UNDO_MS);
  produceAppState((draft) => {
    draft.pendingVoiceSampleDeletes[sample.id] = { sample, index, timer };
  });
  attachFlush();
};

/** Stops the pending file delete and hands the descriptor back for a restore. */
export const cancelVoiceSampleDelete = (
  id: string,
): PendingVoiceSampleDelete | null => {
  const entry = pendingEntries()[id];
  if (!entry) return null;
  clearTimeout(entry.timer);
  removeEntry(id);
  detachFlush();
  return { sample: entry.sample, index: entry.index };
};

/** Test seam: drops every timer and pending entry without touching the disk. */
export const resetPendingVoiceSampleDeletes = (): void => {
  for (const entry of Object.values(pendingEntries()))
    clearTimeout(entry.timer);
  produceAppState((draft) => {
    draft.pendingVoiceSampleDeletes = {};
  });
  detachFlush();
};
