import { getAppState } from "../store";
import { canContinueLoadedHotkeys } from "./hotkey-sync-readiness";
import {
  captureHotkeyGrabIdentity,
  reportAutomaticHotkeySyncFailure,
} from "./hotkey-sync-reporting";
import { snapshotHotkeyWrites } from "./hotkey-write-queue";
import { syncHotkeyCombosToNative } from "./keyboard.utils";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  isMainLocalDataWindow,
} from "./local-data-write-gate";

// The map remains hidden while a refresh fails. It can still restore native
// grabs after every queued edit has committed or rolled back, but only if this
// generation previously published a complete repository snapshot.
const canRecover = (generation: number): boolean => {
  const state = getAppState();
  return (
    isMainLocalDataWindow() &&
    !isLocalDataClearRequested() &&
    getLocalDataClearGeneration() === generation &&
    state.settings.hotkeysLoadedGeneration === generation &&
    state.settings.hotkeysStatus === "error" &&
    !state.voquillMigration.retrying &&
    state.hotkeyStrategy !== null
  );
};

// Attempt one settled snapshot. An obsolete failure should be retried with the
// newer state; a failure of the current snapshot is reported once and stops.
const recoverSnapshot = async (
  generation: number,
  writes: ReturnType<typeof snapshotHotkeyWrites>,
): Promise<"done" | "retry"> => {
  const sameSnapshot = captureHotkeyGrabIdentity();
  const shouldSync = () =>
    canRecover(generation) &&
    canContinueLoadedHotkeys(generation) &&
    writes.revision === snapshotHotkeyWrites().revision &&
    sameSnapshot();
  try {
    const activated = await syncHotkeyCombosToNative(shouldSync);
    if (activated && shouldSync()) return "done";
  } catch (error) {
    if (shouldSync()) {
      reportAutomaticHotkeySyncFailure(generation, error);
      return "done";
    }
  }
  // Do not spin if readiness was lost without a new write or state change.
  return writes.revision === snapshotHotkeyWrites().revision && sameSnapshot()
    ? "done"
    : "retry";
};

const recover = async (generation: number): Promise<void> => {
  while (canRecover(generation)) {
    const writes = snapshotHotkeyWrites();
    await writes.drained;
    if (!canRecover(generation)) return;
    if (writes.revision !== snapshotHotkeyWrites().revision) continue;
    if (!canContinueLoadedHotkeys(generation)) return;
    // A newer edit or recording state can invalidate a partial push. Wait for
    // the new write and try its settled snapshot, unless a new read took over.
    if ((await recoverSnapshot(generation, writes)) === "done") return;
  }
};

type RecoveryTask = { generation: number; requestedAgain: boolean };
let recoveryTask: RecoveryTask | null = null;

/** Coalesce retries while a write or native IPC is still in flight. */
export const recoverHotkeysAfterFailedRefresh = (generation: number): void => {
  if (!canRecover(generation)) return;
  if (recoveryTask?.generation === generation) {
    recoveryTask.requestedAgain = true;
    return;
  }
  const task: RecoveryTask = { generation, requestedAgain: false };
  recoveryTask = task;
  void recover(generation)
    .catch((error: unknown) => {
      console.warn("Failed to recover hotkey activation", error);
    })
    .finally(() => {
      if (recoveryTask !== task) return;
      recoveryTask = null;
      if (task.requestedAgain) recoverHotkeysAfterFailedRefresh(generation);
    });
};
