import { useEffect } from "react";
import type { AppState } from "../../state/app.state";
import { getAppState, useAppStore } from "../../store";
import { getEffectiveStylingMode } from "../../utils/feature.utils";
import {
  canRemoveRecordingGrabs,
  canRestoreRecordingGrabs,
  canSyncLoadedHotkeys,
} from "../../utils/hotkey-sync-readiness";
import { hasPendingOptimisticHotkeyWrites } from "../../utils/hotkey-write-queue";
import {
  removeRecordingGrabsFromNative,
  restoreRecordingGrabsFromNative,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { getLocalDataClearGeneration } from "../../utils/local-data-write-gate";
import { getIsDictationUnlocked } from "../../utils/user.utils";

// All inputs that decide which combinations the native listener grabs can
// arrive in a different order. A successful empty list also needs a push.
const hotkeyGrabFingerprint = (state: AppState): string => {
  // Binding order matters: the bridge uses the first non-modifier combo for
  // each action. Sorting here would miss a change to that primary shortcut.
  return JSON.stringify([
    state.hotkeyStrategy,
    state.settings.hotkeysStatus,
    state.activeRecordingMode,
    getIsDictationUnlocked(state),
    getEffectiveStylingMode(state),
    Object.values(state.hotkeyById).map((hotkey) => [
      hotkey.actionName,
      hotkey.keys,
    ]),
  ]);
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
      } else {
        const mayUsePendingCandidate = () =>
          getAppState().settings.hotkeysStatus === "success" &&
          hasPendingOptimisticHotkeyWrites();
        const shouldRestore = () =>
          active &&
          canRestoreRecordingGrabs(generation) &&
          (getAppState().settings.hotkeysStatus !== "success" ||
            mayUsePendingCandidate());
        if (shouldRestore()) {
          void restoreRecordingGrabsFromNative(
            shouldRestore,
            mayUsePendingCandidate,
          ).catch((error: unknown) => {
            if (shouldRestore())
              console.warn(
                "[AppSideEffects] recording grab restore failed",
                error,
              );
          });
        }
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
      // A successful repository read schedules its own guarded native sync so
      // callers outside this subscriber retain activation-failure reporting.
      // Do not enqueue a second identical push for that same publication.
      const publishedByLoad =
        previous.settings.hotkeysStatus === "loading" &&
        previous.settings.hotkeysRequestId !== null &&
        state.settings.hotkeysStatus === "success" &&
        state.settings.hotkeysRequestId === null;
      if (!publishedByLoad) push();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isMainWindow]);
};
