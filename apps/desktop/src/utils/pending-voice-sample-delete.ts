import { getVoiceActivationRepo } from "../repos";
import { getLogger } from "./log.utils";
import type { VoiceActivationSample } from "./voice-activation.utils";

/**
 * How long a removed clip stays recoverable. The descriptor leaves the saved
 * list at once, so the clip disappears from settings; its audio stays on disk
 * until this window closes so Undo can put the descriptor back.
 */
export const VOICE_SAMPLE_UNDO_MS = 5_000;

export type PendingVoiceSampleDelete = {
  sample: VoiceActivationSample;
  /** Position in the saved list, so Undo restores the original order. */
  index: number;
};

type Pending = PendingVoiceSampleDelete & {
  timer: ReturnType<typeof setTimeout>;
};

const pending = new Map<string, Pending>();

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
  for (const id of Array.from(pending.keys())) {
    const entry = pending.get(id);
    if (!entry) continue;
    clearTimeout(entry.timer);
    pending.delete(id);
    deleteFile(entry.sample);
  }
  detachFlush();
};

const detachFlush = (): void => {
  if (pending.size > 0 || typeof window === "undefined") return;
  window.removeEventListener("pagehide", flush);
};

const commit = (id: string): void => {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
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
  const existing = pending.get(sample.id);
  if (existing) clearTimeout(existing.timer);
  pending.set(sample.id, {
    sample,
    index,
    timer: setTimeout(() => commit(sample.id), VOICE_SAMPLE_UNDO_MS),
  });
  attachFlush();
};

/** Stops the pending file delete and hands the descriptor back for a restore. */
export const cancelVoiceSampleDelete = (
  id: string,
): PendingVoiceSampleDelete | null => {
  const entry = pending.get(id);
  if (!entry) return null;
  clearTimeout(entry.timer);
  pending.delete(id);
  detachFlush();
  return { sample: entry.sample, index: entry.index };
};

/** Test seam: drops every timer and pending entry without touching the disk. */
export const resetPendingVoiceSampleDeletes = (): void => {
  for (const entry of pending.values()) clearTimeout(entry.timer);
  pending.clear();
  detachFlush();
};
