import { useEffect } from "react";
import type { AppState } from "../../state/app.state";
import { getAppState, useAppStore } from "../../store";
import { getEffectiveStylingMode } from "../../utils/feature.utils";
import { canSyncLoadedHotkeys } from "../../utils/hotkey-sync-readiness";
import { syncHotkeyCombosToNative } from "../../utils/keyboard.utils";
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
    const unsubscribe = useAppStore.subscribe((state) => {
      const next = hotkeyGrabFingerprint(state);
      if (next === lastFingerprint) return;
      lastFingerprint = next;
      push();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isMainWindow]);
};
