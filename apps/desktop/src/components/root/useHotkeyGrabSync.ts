import { useEffect } from "react";
import { getAppState, useAppStore } from "../../store";
import { recoverHotkeysAfterFailedRefresh } from "../../utils/hotkey-refresh-recovery";
import {
  canContinueLoadedHotkeys,
  canRemoveRecordingGrabs,
  canRestoreRecordingGrabs,
  canSyncLoadedHotkeys,
} from "../../utils/hotkey-sync-readiness";
import {
  captureHotkeyGrabIdentity,
  hotkeyGrabFingerprint,
  reportAutomaticHotkeySyncFailure,
} from "../../utils/hotkey-sync-reporting";
import { hasPendingOptimisticHotkeyWrites } from "../../utils/hotkey-write-queue";
import {
  removeRecordingGrabsFromNative,
  restoreRecordingGrabsFromNative,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { getLocalDataClearGeneration } from "../../utils/local-data-write-gate";

export const useHotkeyGrabSync = (isMainWindow: boolean): void => {
  useEffect(() => {
    if (!isMainWindow) return;

    let active = true;
    const push = (recoverFailedRead = true) => {
      const generation = getLocalDataClearGeneration();
      const shouldSync = () => active && canSyncLoadedHotkeys(generation);
      const canContinueLoaded = () =>
        active && canContinueLoadedHotkeys(generation);
      if (shouldSync()) {
        const sameSnapshot = captureHotkeyGrabIdentity();
        const isCurrent = () => shouldSync() && sameSnapshot();
        void syncHotkeyCombosToNative(shouldSync, canContinueLoaded).catch(
          (error: unknown) => {
            if (isCurrent())
              reportAutomaticHotkeySyncFailure(generation, error);
          },
        );
      } else {
        // A strategy or a durable edit can arrive after the read failed. The
        // original recovery could not activate that later settled snapshot.
        if (
          recoverFailedRead &&
          getAppState().settings.hotkeysStatus === "error"
        ) {
          recoverHotkeysAfterFailedRefresh(generation);
        }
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
      if (!publishedByLoad) {
        // The failing load schedules its own recovery after publishing error.
        // Other changes while failed need a fresh attempt from the subscriber.
        const failedByLoad =
          previous.settings.hotkeysStatus === "loading" &&
          previous.settings.hotkeysRequestId !== null &&
          state.settings.hotkeysStatus === "error" &&
          state.settings.hotkeysRequestId === null;
        push(!failedByLoad);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isMainWindow]);
};
