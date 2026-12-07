import { getAppState } from "../store";
import { hasPendingOptimisticHotkeyWrites } from "./hotkey-write-queue";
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
  getAppState().settings.hotkeysStatus === "success" &&
  !hasPendingOptimisticHotkeyWrites();

/** Keep both checks tied to the same clear generation, even across awaits. */
export const createLoadedHotkeySyncScope = () => {
  const generation = getLocalDataClearGeneration();
  const hasAuthority = () =>
    isMainLocalDataWindow() && sameClearGeneration(generation);
  return {
    shouldSync: () => hasAuthority() && canSyncLoadedHotkeys(generation),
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

/** A previous confirmed recording payload can be restored, but not after clear. */
export const canRestoreRecordingGrabs = (clearGeneration: number): boolean =>
  sameClearGeneration(clearGeneration) &&
  hasNativeStrategy() &&
  getAppState().activeRecordingMode !== null;
