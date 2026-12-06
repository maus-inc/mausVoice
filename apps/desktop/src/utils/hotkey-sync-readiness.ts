import { getAppState } from "../store";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
} from "./local-data-write-gate";

/** Automatic native sync needs a complete snapshot from the same clear generation. */
export const canSyncLoadedHotkeys = (clearGeneration: number): boolean => {
  const state = getAppState();
  return (
    !isLocalDataClearRequested() &&
    clearGeneration === getLocalDataClearGeneration() &&
    state.hotkeyStrategy !== null &&
    state.settings.hotkeysStatus === "success"
  );
};
