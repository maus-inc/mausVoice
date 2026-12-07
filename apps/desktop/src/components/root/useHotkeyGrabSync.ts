import { useEffect } from "react";
import type { AppState } from "../../state/app.state";
import { getAppState, useAppStore } from "../../store";
import { getEffectiveStylingMode } from "../../utils/feature.utils";
import {
  canRemoveRecordingGrabs,
  canSyncLoadedHotkeys,
} from "../../utils/hotkey-sync-readiness";
import {
  removeRecordingGrabsFromNative,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { getLocalDataClearGeneration } from "../../utils/local-data-write-gate";
import { getIsDictationUnlocked } from "../../utils/user.utils";

// All inputs that decide which combinations the native listener grabs can
// arrive in a different order. A successful empty list also needs a push.
const hotkeyGrabFingerprint = (state: AppState): string => {
  const hotkeyKey = Object.values(state.hotkeyById)
    .map((hotkey) => `${hotkey.actionName}:${hotkey.keys.join("+")}`)
    .sort((a, b) => a.localeCompare(b))
    .join(",");
  return [
    state.hotkeyStrategy ?? "",
    state.settings.hotkeysStatus,
    state.activeRecordingMode ?? "",
    getIsDictationUnlocked(state) ? "1" : "0",
    getEffectiveStylingMode(state),
    hotkeyKey,
  ].join("|");
};

export const useHotkeyGrabSync = (isMainWindow: boolean): void => {
  useEffect(() => {
    if (!isMainWindow) return;

    let active = true;
    const push = () => {
      const generation = getLocalDataClearGeneration();
      const shouldSync = () => active && canSyncLoadedHotkeys(generation);
      if (shouldSync()) {
        void syncHotkeyCombosToNative(shouldSync).catch((error: unknown) => {
          if (shouldSync())
            console.warn("[AppSideEffects] hotkey sync failed", error);
        });
      }
    };

    push();
    let lastFingerprint = hotkeyGrabFingerprint(getAppState());
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      const next = hotkeyGrabFingerprint(state);
      if (next === lastFingerprint) return;
      lastFingerprint = next;
      if (
        previous.activeRecordingMode !== null &&
        state.activeRecordingMode === null
      ) {
        const generation = getLocalDataClearGeneration();
        const shouldRemove = () =>
          active && canRemoveRecordingGrabs(generation);
        if (shouldRemove()) {
          void removeRecordingGrabsFromNative(shouldRemove).catch(
            (error: unknown) => {
              if (shouldRemove())
                console.warn(
                  "[AppSideEffects] recording grab cleanup failed",
                  error,
                );
            },
          );
        }
      }
      push();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isMainWindow]);
};
