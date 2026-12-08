import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useIntl } from "react-intl";
import type { Hotkey } from "@maus-inc/types";
import { showErrorSnackbar } from "../../actions/app.actions";
import { getHotkeyRepo } from "../../repos";
import type { AppState } from "../../state/app.state";
import { produceAppState, useAppStore } from "../../store";
import { upsertHotkey } from "../../utils/app.utils";
import { createId } from "../../utils/id.utils";
import {
  beginDeleteOrder,
  beginShortcutBaseline,
  endDeleteOrder,
  endShortcutBaseline,
  enqueueHotkeyWrite,
  hasPendingOptimisticHotkeyWrites,
  isLastShortcutWrite,
  markOptimisticHotkeyWrite,
  restoreShortcutOrder,
  setShortcutBaseline,
  setOnboardingSavedHotkey,
  shortcutBaseline,
  shortcutBaselineRevision,
} from "../../utils/hotkey-write-queue";
import {
  beginLocalDataWrite,
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  subscribeToLocalDataClearRequested,
} from "../../utils/local-data-write-gate";
import {
  hotkeySyncSuccessRevision,
  subscribeToHotkeySyncSuccess,
} from "../../utils/hotkey-sync-episode";
import { createLoadedHotkeySyncScope } from "../../utils/hotkey-sync-readiness";
import { createHotkeySyncAttempt } from "../../utils/hotkey-sync-reporting";
import { syncHotkeyCombosToNative } from "../../utils/keyboard.utils";

type ActivationFailure = { generation: number; successRevision: number };

const subscribeToActivationStatus = (listener: () => void): (() => void) => {
  const unsubscribeSuccess = subscribeToHotkeySyncSuccess(listener);
  const unsubscribeClear = subscribeToLocalDataClearRequested(listener);
  return () => {
    unsubscribeSuccess();
    unsubscribeClear();
  };
};

const isActivationFailureCurrent = (
  failure: ActivationFailure | null,
): boolean =>
  failure !== null &&
  !isLocalDataClearRequested() &&
  getLocalDataClearGeneration() === failure.generation &&
  hotkeySyncSuccessRevision(failure.generation) === failure.successRevision;

const restoreDurableShortcut = (draft: AppState, durable: Hotkey): void => {
  upsertHotkey(draft, durable);
  restoreShortcutOrder(draft, durable.id);
};

/**
 * The durable write path a shortcut row uses: save a binding, delete one, and
 * re-sync the native listener after either.
 *
 * Every write takes a local-data lease, publishes optimistically, and queues the
 * repo write behind any earlier one. The lease protects the durable write and
 * its rollback, but is released before awaiting native activation: a stalled
 * native IPC must not keep local-data clear from draining completed writes.
 *
 * A write that never reached disk is also taken back out of the store, so a
 * failed save does not leave a row showing a binding the listener never got.
 * It restores the last durable value, not the store's current one: after two
 * failed saves in a row the store holds the first unsaved edit, and restoring
 * that would keep a phantom binding on screen. While another write for the same
 * binding is still in flight the undo is left to it, because that write either
 * succeeds or restores the same durable value. The native side needs no undo of
 * its own because it is only told about a binding after the repo has kept it.
 */
export const useHotkeyPersistence = (actionName: string) => {
  const intl = useIntl();
  const [activationFailure, setActivationFailure] =
    useState<ActivationFailure | null>(null);
  const activationFailed = useSyncExternalStore(
    subscribeToActivationStatus,
    () => isActivationFailureCurrent(activationFailure),
    () => false,
  );
  const [isActivating, setIsActivating] = useState(false);
  const activationInFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const synchronizeSavedHotkeys = async (
    scope = createLoadedHotkeySyncScope(),
  ) => {
    // The last settling optimistic writer will synchronize the stable map.
    if (hasPendingOptimisticHotkeyWrites()) return;
    const attempt = createHotkeySyncAttempt(scope.generation);
    try {
      attempt.capture();
      const activated = await syncHotkeyCombosToNative(
        scope.shouldSync,
        scope.canContinueLoaded,
        attempt.capture,
      );
      if (!activated) {
        if (scope.hasAuthority() && !hasPendingOptimisticHotkeyWrites()) {
          throw new Error(
            "Shortcut activation was deferred while shortcuts reloaded.",
          );
        }
        return;
      }
      if (scope.hasAuthority() && mounted.current) {
        setActivationFailure((previous) =>
          previous?.generation === scope.generation &&
          previous.successRevision <= attempt.successRevision()
            ? null
            : previous,
        );
      }
    } catch (error) {
      if (!scope.hasAuthority() || !attempt.isCurrent()) return;
      if (mounted.current)
        setActivationFailure({
          generation: scope.generation,
          successRevision: attempt.successRevision(),
        });
      console.error("Failed to synchronize hotkey", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage:
            "Could not activate the current hotkey. Please try again.",
        }),
      );
    }
  };

  /** Resolves to whether the binding actually reached disk. */
  const saveKey = async (id?: string, keys?: string[]): Promise<boolean> => {
    const newValue: Hotkey = {
      id: id ?? createId(),
      actionName,
      keys: keys ?? [],
    };

    const releaseWrite = beginLocalDataWrite();
    if (!releaseWrite) {
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to save hotkey. Please try again.",
        }),
      );
      return false;
    }
    const syncScope = createLoadedHotkeySyncScope();
    beginShortcutBaseline(
      newValue.id,
      useAppStore.getState().hotkeyById[newValue.id],
    );
    let saved = false;
    try {
      markOptimisticHotkeyWrite(newValue.id);
      const revision = shortcutBaselineRevision(newValue.id);
      produceAppState(
        (draft) => upsertHotkey(draft, newValue),
        releaseWrite.lease,
      );
      await enqueueHotkeyWrite(async () => {
        try {
          await getHotkeyRepo().saveHotkey(newValue, releaseWrite.lease);
          setShortcutBaseline(newValue.id, newValue);
          setOnboardingSavedHotkey(newValue.id, newValue);
          // A prior optimistic delete may have reinserted this row at the end.
          // Preserve its original bridge priority even if this save succeeded.
          produceAppState(
            (draft) => restoreShortcutOrder(draft, newValue.id),
            releaseWrite.lease,
          );
        } catch (error) {
          if (
            isLastShortcutWrite(newValue.id) &&
            shortcutBaselineRevision(newValue.id) === revision
          ) {
            const durable = shortcutBaseline(newValue.id);
            produceAppState((draft) => {
              if (durable) {
                restoreDurableShortcut(draft, durable);
                return;
              }
              Reflect.deleteProperty(draft.hotkeyById, newValue.id);
              draft.settings.hotkeyIds = draft.settings.hotkeyIds.filter(
                (hid) => hid !== newValue.id,
              );
            }, releaseWrite.lease);
          }
          throw error;
        } finally {
          endShortcutBaseline(newValue.id);
        }
      });
      saved = true;
    } catch (error) {
      console.error("Failed to save hotkey", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to save hotkey. Please try again.",
        }),
      );
    } finally {
      releaseWrite();
    }
    // Both a commit and a rollback need a final push. The captured scope cannot
    // regain authority after a clear, and the native queue retains in-flight IPC.
    await synchronizeSavedHotkeys(syncScope);
    return saved;
  };

  const deleteHotkey = async (id: string) => {
    const releaseWrite = beginLocalDataWrite();
    if (!releaseWrite) {
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to delete hotkey. Please try again.",
        }),
      );
      return;
    }
    const syncScope = createLoadedHotkeySyncScope();
    const previous = useAppStore.getState().hotkeyById[id];
    // Join the shared order baseline rather than remembering this delete's own
    // index: two deletes issued before either write lands both read an index the
    // other's optimistic removal already shifted.
    const action = previous?.actionName;
    beginShortcutBaseline(id, previous);
    beginDeleteOrder(
      id,
      useAppStore.getState().settings.hotkeyIds,
      Object.keys(useAppStore.getState().hotkeyById),
    );
    try {
      if (action) markOptimisticHotkeyWrite(id);
      const revision = shortcutBaselineRevision(id);
      produceAppState((draft) => {
        Reflect.deleteProperty(draft.hotkeyById, id);
        draft.settings.hotkeyIds = draft.settings.hotkeyIds.filter(
          (hid) => hid !== id,
        );
      }, releaseWrite.lease);
      await enqueueHotkeyWrite(async () => {
        try {
          await getHotkeyRepo().deleteHotkey(id, releaseWrite.lease);
          setShortcutBaseline(id);
          setOnboardingSavedHotkey(id);
        } catch (error) {
          const durable = shortcutBaseline(id);
          if (
            durable &&
            isLastShortcutWrite(id) &&
            shortcutBaselineRevision(id) === revision
          ) {
            produceAppState(
              (draft) => restoreDurableShortcut(draft, durable),
              releaseWrite.lease,
            );
          }
          throw error;
        } finally {
          endShortcutBaseline(id);
          endDeleteOrder();
        }
      });
    } catch (error) {
      console.error("Failed to delete hotkey", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to delete hotkey. Please try again.",
        }),
      );
    } finally {
      releaseWrite();
    }
    await synchronizeSavedHotkeys(syncScope);
  };

  const retryActivation = async () => {
    if (
      activationInFlight.current ||
      useAppStore.getState().settings.hotkeysStatus !== "success"
    )
      return;
    activationInFlight.current = true;
    setIsActivating(true);
    try {
      await synchronizeSavedHotkeys();
    } finally {
      activationInFlight.current = false;
      if (mounted.current) setIsActivating(false);
    }
  };

  return {
    saveKey,
    deleteHotkey,
    activationFailed,
    isActivating,
    retryActivation,
  };
};
