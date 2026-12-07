import { getAppState } from "../store";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  isMainLocalDataWindow,
} from "./local-data-write-gate";

const sameClearGeneration = (clearGeneration: number): boolean =>
  !isLocalDataClearRequested() &&
  clearGeneration === getLocalDataClearGeneration() &&
  getAppState().hotkeyStrategy !== null;

/** Automatic native sync needs a complete snapshot from the same clear generation. */
export const canSyncLoadedHotkeys = (clearGeneration: number): boolean =>
  sameClearGeneration(clearGeneration) &&
  getAppState().settings.hotkeysStatus === "success";

/** A queued save must not activate an incomplete map or cross a local clear. */
export const createLoadedHotkeySyncGuard = (): (() => boolean) => {
  const generation = getLocalDataClearGeneration();
  return () => isMainLocalDataWindow() && canSyncLoadedHotkeys(generation);
};

/** Cleanup may only remove previously applied grabs, never publish the stale map. */
export const canRemoveRecordingGrabs = (clearGeneration: number): boolean =>
  sameClearGeneration(clearGeneration) &&
  getAppState().activeRecordingMode === null;
