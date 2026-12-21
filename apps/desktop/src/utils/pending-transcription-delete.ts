import type { Transcription } from "@maus-inc/types";
import { getTranscriptionRepo } from "../repos";
import { produceAppState } from "../store";
import { showErrorSnackbar } from "../actions/app.actions";
import {
  type LocalDataWriteLease,
  beginLocalDataWrite,
  isLocalDataClearRequested,
  isMainLocalDataWindow,
  withLocalDataWriteSync,
  withRequiredLocalDataWriteSync,
} from "./local-data-write-gate";
import { getLocalStorage } from "./local-storage.utils";
import { unmarkTranscriptionSessionOnly } from "./session-only-transcriptions";

export const PENDING_DELETE_STORAGE_KEY =
  "mausvoice.pending-transcription-deletes";

type PendingDelete = {
  snapshot: Transcription;
  timer: ReturnType<typeof setTimeout>;
};

const pendingById = new Map<string, PendingDelete>();
/** Timer + in-flight IPC. Written to localStorage so quit cannot drop deletes. */
const queuedIds = new Set<string>();
let hasResumed = false;
let hydrated = false;
let deletionRevision = 0;

// Read the persisted queue before a list load can expose a pending deletion,
// even if the startup resume effect has not run yet.
const hydrateQueuedIds = (): void => {
  if (hydrated) return;
  const storage = getLocalStorage();
  if (!storage) return;
  hydrated = true;
  try {
    const parsed: unknown = JSON.parse(
      storage.getItem(PENDING_DELETE_STORAGE_KEY) ?? "[]",
    );
    if (!Array.isArray(parsed)) return;
    for (const id of parsed) {
      if (typeof id === "string" && !queuedIds.has(id)) {
        queuedIds.add(id);
        deletionRevision += 1;
      }
    }
  } catch {
    // An unreadable queue cannot provide any IDs to hide.
  }
};

export const getTranscriptionDeletionRevision = (): number => {
  hydrateQueuedIds();
  return deletionRevision;
};

export const isTranscriptionPendingDelete = (id: string): boolean => {
  hydrateQueuedIds();
  return queuedIds.has(id);
};

/**
 * The ids a retention pass must not delete.
 *
 * A scheduled delete is undoable until its timer fires, and undo restores the
 * row. If the retention window removed that row first, the undo would restore a
 * record the next refresh drops, so the pass is told to leave these ids alone.
 */
export const getPendingTranscriptionDeleteIds = (): string[] => {
  hydrateQueuedIds();
  return [...queuedIds];
};

/**
 * Record that rows left History for a reason other than a scheduled delete, so
 * an in-flight list load cannot put them back.
 *
 * `refreshVisibleTranscriptions` captures this revision before it reads and
 * retries when it changed, which is how a committed delete already stops a
 * stale list from resurrecting a row. Retention evictions are deletes too.
 */
export const noteRetentionDeletions = (): void => {
  deletionRevision += 1;
};

const writeQueuedIds = (lease?: LocalDataWriteLease): void => {
  const storage = getLocalStorage();
  if (!storage) return;

  withLocalDataWriteSync(() => {
    try {
      if (queuedIds.size === 0) {
        storage.removeItem(PENDING_DELETE_STORAGE_KEY);
      } else {
        storage.setItem(
          PENDING_DELETE_STORAGE_KEY,
          JSON.stringify([...queuedIds]),
        );
      }
    } catch {
      // Quota or private mode. Timers and IPC still use in-memory queuedIds.
    }
  }, lease);
};

const restoreInStore = (
  snapshot: Transcription,
  lease?: LocalDataWriteLease,
): void => {
  produceAppState((draft) => {
    draft.transcriptionById[snapshot.id] = snapshot;
    if (!draft.transcriptions.transcriptionIds.includes(snapshot.id)) {
      // The repository lists newest first. Undo and failed deletes must not
      // move an older recording to the top of History.
      const created = Date.parse(snapshot.createdAt);
      const index = Number.isFinite(created)
        ? draft.transcriptions.transcriptionIds.findIndex((id) => {
            const other = draft.transcriptionById[id];
            return other && Date.parse(other.createdAt) < created;
          })
        : 0;
      const insertAt =
        index < 0 ? draft.transcriptions.transcriptionIds.length : index;
      draft.transcriptions.transcriptionIds.splice(insertAt, 0, snapshot.id);
    }
  }, lease);
};

const removeFromStore = (id: string, lease?: LocalDataWriteLease): void => {
  produceAppState((draft) => {
    delete draft.transcriptionById[id];
    draft.transcriptions.transcriptionIds =
      draft.transcriptions.transcriptionIds.filter(
        (transcriptionId) => transcriptionId !== id,
      );
  }, lease);
};

/**
 * Start a delete under an existing operation lease when supplied. In
 * particular, pagehide flushes share one lease across the database delete,
 * local-storage queue update, and in-memory state update so a clear cannot
 * slip between those steps.
 */
const invokeDelete = (
  id: string,
  snapshot?: Transcription,
  existingLease?: LocalDataWriteLease,
): Promise<void> => {
  const ownedWrite = existingLease ? undefined : beginLocalDataWrite();
  const lease = existingLease ?? ownedWrite?.lease;
  if (!lease) {
    if (snapshot && !isLocalDataClearRequested()) restoreInStore(snapshot);
    return Promise.resolve();
  }

  return (async () => {
    try {
      await getTranscriptionRepo().deleteTranscription(id, lease);
      queuedIds.delete(id);
      deletionRevision += 1;
      writeQueuedIds(lease);
      removeFromStore(id, lease);
      // A committed delete is past the undo window, so a session-only
      // registry id can go now. Unmarking at schedule time instead would
      // strand the row if the delete is undone, and waiting for the next
      // list refresh would let a mounted History page accumulate ids across
      // import-and-delete cycles.
      unmarkTranscriptionSessionOnly(id);
    } catch (error) {
      if (snapshot) {
        queuedIds.delete(id);
        deletionRevision += 1;
        writeQueuedIds(lease);
        restoreInStore(snapshot, lease);
        showErrorSnackbar(error);
      }
      // Resume path has no snapshot: leave the id queued so the next launch retries.
    } finally {
      ownedWrite?.();
    }
  })();
};

const commitDelete = (id: string): void => {
  const pending = pendingById.get(id);
  pendingById.delete(id);
  if (!pending) return;
  void invokeDelete(id, pending.snapshot);
};

export const scheduleTranscriptionDelete = (
  snapshot: Transcription,
  delayMs: number,
): void => {
  // The caller announces an undo window only after scheduling succeeds.
  // A blocked write must throw rather than silently produce false success.
  withRequiredLocalDataWriteSync((lease) => {
    const existing = pendingById.get(snapshot.id);
    if (existing) clearTimeout(existing.timer);

    hydrateQueuedIds();
    queuedIds.add(snapshot.id);
    deletionRevision += 1;
    writeQueuedIds(lease);
    removeFromStore(snapshot.id, lease);
    const timer = setTimeout(() => commitDelete(snapshot.id), delayMs);
    pendingById.set(snapshot.id, { snapshot, timer });
  });
};

export const undoTranscriptionDelete = (id: string): boolean =>
  withLocalDataWriteSync((lease) => {
    const pending = pendingById.get(id);
    if (!pending) return false;
    deletionRevision += 1;

    clearTimeout(pending.timer);
    pendingById.delete(id);
    queuedIds.delete(id);
    writeQueuedIds(lease);
    restoreInStore(pending.snapshot, lease);
    return true;
  }) ?? false;

/**
 * Drop a pending delete whose row retention evicted while its undo window was
 * open. The snapshot no longer describes a stored row, so restoring it would
 * put a record in History that the next refresh removes, and the queued id
 * would ask the database to delete nothing.
 */
export const forgetPendingTranscriptionDelete = (
  id: string,
  lease?: LocalDataWriteLease,
): void => {
  const pending = pendingById.get(id);
  if (pending) clearTimeout(pending.timer);
  pendingById.delete(id);
  const wasQueued = queuedIds.delete(id);
  if (!pending && !wasQueued) return;
  deletionRevision += 1;
  writeQueuedIds(lease);
};

export const flushPendingTranscriptionDeletes = (): void => {
  if (!hasResumed || !isMainLocalDataWindow()) return;
  const releaseWrite = beginLocalDataWrite();
  if (!releaseWrite) return;

  const deletions: Promise<void>[] = [];
  try {
    writeQueuedIds(releaseWrite.lease);
    for (const [id, pending] of pendingById) {
      clearTimeout(pending.timer);
      pendingById.delete(id);
      deletions.push(invokeDelete(id, pending.snapshot, releaseWrite.lease));
    }
  } finally {
    // Keep the owner lease alive until every asynchronous delete and its
    // follow-up storage/store updates have settled. Releasing it after merely
    // starting the IPC would let clear race those follow-up writes.
    void Promise.allSettled(deletions).then(() => releaseWrite());
  }
};

/** Next launch: finish deletes whose IPC never completed on quit. */
export const resumePendingTranscriptionDeletes = (): Promise<void> => {
  if (!isMainLocalDataWindow()) return Promise.resolve();
  hasResumed = true;
  const storage = getLocalStorage();
  if (!storage) return Promise.resolve();

  let stored: string[] = [];
  try {
    const raw = storage.getItem(PENDING_DELETE_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    stored = Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return Promise.resolve();
  }

  const writes: Promise<void>[] = [];
  for (const id of stored) {
    if (!queuedIds.has(id)) {
      queuedIds.add(id);
      deletionRevision += 1;
    }
    if (!pendingById.has(id)) writes.push(invokeDelete(id));
  }
  writeQueuedIds();
  return Promise.all(writes).then(() => undefined);
};

/** Cancels pending delete timers after the native database has been cleared. */
export const resetPendingTranscriptionDeletes = (): void => {
  for (const pending of pendingById.values()) {
    clearTimeout(pending.timer);
  }
  pendingById.clear();
  if (queuedIds.size) deletionRevision += 1;
  queuedIds.clear();
};
