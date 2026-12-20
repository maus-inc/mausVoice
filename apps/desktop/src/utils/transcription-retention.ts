import type { LocalDataWriteLease } from "./local-data-write-gate";
import {
  forgetPendingTranscriptionDelete,
  noteRetentionDeletions,
} from "./pending-transcription-delete";
import { produceAppState } from "../store";
import { transcriptionAudioCache } from "./transcription-audio-cache";

/**
 * Apply a native retention pass to the in-memory History list.
 *
 * The native side owns the window: it deletes the rows past it inside the same
 * transaction that saved a new one, so a mounted list has to drop exactly the
 * ids it reports or it keeps rendering records that no longer exist. The two
 * lists mean different things. An evicted id has no row left, so the record and
 * everything that referenced it go. A cleared-audio id still has its transcript
 * and only lost its snapshot, so the row stays and the cached clip is dropped.
 */
export const applyTranscriptionRetention = (
  evictedIds: readonly string[],
  clearedAudioIds: readonly string[] = [],
  lease?: LocalDataWriteLease,
): void => {
  if (evictedIds.length === 0 && clearedAudioIds.length === 0) {
    return;
  }

  if (evictedIds.length > 0) {
    // A delete scheduled after the create captured its protection list is not
    // in it, so retention can take that row. Dropping the pending entry here is
    // what stops the undo from restoring a snapshot the database no longer has.
    for (const id of evictedIds) {
      forgetPendingTranscriptionDelete(id, lease);
    }
    // An in-flight `refreshVisibleTranscriptions` read can still return a row
    // this pass removed. The revision makes that read retry instead of putting
    // the id back into a list whose record is gone.
    noteRetentionDeletions();
  }

  const evicted = new Set(evictedIds);
  produceAppState((draft) => {
    for (const id of evicted) {
      delete draft.transcriptionById[id];
    }
    if (evicted.size > 0) {
      draft.transcriptions.transcriptionIds =
        draft.transcriptions.transcriptionIds.filter((id) => !evicted.has(id));
    }
    for (const id of clearedAudioIds) {
      const row = draft.transcriptionById[id];
      if (row?.audio) {
        delete row.audio;
      }
    }
  }, lease);

  for (const id of [...evicted, ...clearedAudioIds]) {
    transcriptionAudioCache.invalidate(id);
  }
};
