import { useEffect } from "react";
import { syncLoadedHotkeys } from "../../actions/hotkey.actions";
import type { AppState } from "../../state/app.state";
import { getAppState, useAppStore } from "../../store";
import { getEffectiveStylingMode } from "../../utils/feature.utils";
import {
  markHotkeySyncInputsChanged,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
} from "../../utils/local-data-write-gate";
import { getIsDictationUnlocked } from "../../utils/user.utils";

const hotkeyGrabFingerprint = (state: AppState): string => {
  const hotkeyKey = Object.values(state.hotkeyById)
    .map((hotkey) => `${hotkey.actionName}:${hotkey.keys.join("+")}`)
    .sort((a, b) => a.localeCompare(b))
    .join(",");
  return [
    state.hotkeyStrategy ?? "",
    state.activeRecordingMode ?? "",
    getIsDictationUnlocked(state) ? "1" : "0",
    getEffectiveStylingMode(state),
    hotkeyKey,
  ].join("|");
};

export const useHotkeyGrabSync = (isMainWindow: boolean): void => {
  useEffect(() => {
    if (!isMainWindow) return;
    const push = () => {
      const state = getAppState();
      if (
        state.settings.hotkeysHaveLoaded &&
        !isLocalDataClearRequested() &&
        state.hotkeyStrategy
      ) {
        syncHotkeyCombosToNative().catch((error: unknown) => {
          console.warn("[AppSideEffects] hotkey sync failed", error);
        });
      }
    };

    push();
    let lastFingerprint = hotkeyGrabFingerprint(getAppState());
    return useAppStore.subscribe((state, previous) => {
      const publishedByLoad =
        previous.settings.hotkeysStatus === "loading" &&
        previous.settings.hotkeysRequestId !== null &&
        state.settings.hotkeysStatus === "success" &&
        state.settings.hotkeysRequestId === null;
      const next = hotkeyGrabFingerprint(state);
      if (next === lastFingerprint) return;
      lastFingerprint = next;
      markHotkeySyncInputsChanged();
      // The loader queues its own sync for a published snapshot. If the
      // strategy arrives later, report failure just as the loader would.
      if (publishedByLoad) return;
      if (
        !previous.hotkeyStrategy &&
        state.hotkeyStrategy &&
        state.settings.hotkeysStatus === "success"
      ) {
        syncLoadedHotkeys(getLocalDataClearGeneration());
      } else {
        push();
      }
    });
  }, [isMainWindow]);
};
