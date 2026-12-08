import { getAppState } from "../store";
import {
  hasPendingHotkeyWrites,
  hasPendingOptimisticHotkeyWrites,
} from "./hotkey-write-queue";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  isMainLocalDataWindow,
} from "./local-data-write-gate";

const sameClearGeneration = (clearGeneration: number): boolean =>
  !isLocalDataClearRequested() &&
  clearGeneration === getLocalDataClearGeneration();

const hasNativeStrategy = (): boolean => getAppState().hotkeyStrategy !== null;

/** Automatic native sync needs a complete snapshot from the same clear generation. */
export const canSyncLoadedHotkeys = (clearGeneration: number): boolean =>
  sameClearGeneration(clearGeneration) &&
  hasNativeStrategy() &&
  !getAppState().voquillMigration.retrying &&
  getAppState().settings.hotkeysStatus === "success" &&
  !hasPendingOptimisticHotkeyWrites();

/** During a refresh, only a previously captured complete snapshot may proceed,
 * and only if no write is pending. The native queue checks snapshot identity,
 * payload and write revision again before each affected native boundary. */
export const canContinueLoadedHotkeys = (clearGeneration: number): boolean => {
  const status = getAppState().settings.hotkeysStatus;
  return (
    sameClearGeneration(clearGeneration) &&
    hasNativeStrategy() &&
    !getAppState().voquillMigration.retrying &&
    getAppState().settings.hotkeysLoadedGeneration === clearGeneration &&
    (status === "loading" || status === "error") &&
    !hasPendingHotkeyWrites() &&
    !hasPendingOptimisticHotkeyWrites()
  );
};

/** Keep all checks tied to the same clear generation, even across awaits. */
export const createLoadedHotkeySyncScope = () => {
  const generation = getLocalDataClearGeneration();
  const hasAuthority = () =>
    isMainLocalDataWindow() && sameClearGeneration(generation);
  return {
    generation,
    shouldSync: () => hasAuthority() && canSyncLoadedHotkeys(generation),
    canContinueLoaded: () =>
      hasAuthority() && canContinueLoadedHotkeys(generation),
    hasAuthority,
  };
};

/** A queued save must not activate an incomplete map or cross a local clear. */
export const createLoadedHotkeySyncGuard = (): (() => boolean) =>
  createLoadedHotkeySyncScope().shouldSync;

/** Cleanup may only remove previously applied grabs, never publish the stale map. */
export const canRemoveRecordingGrabs = (clearGeneration: number): boolean =>
  sameClearGeneration(clearGeneration) &&
  hasNativeStrategy() &&
  getAppState().activeRecordingMode === null;

/** Restore only while the snapshot's database and clear generation remain valid. */
export const canRestoreRecordingGrabs = (clearGeneration: number): boolean =>
  sameClearGeneration(clearGeneration) &&
  hasNativeStrategy() &&
  !getAppState().voquillMigration.retrying &&
  getAppState().settings.hotkeysLoadedGeneration === clearGeneration &&
  getAppState().activeRecordingMode !== null;
