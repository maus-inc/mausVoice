import { useRef, useState } from "react";
import { useIntl } from "react-intl";
import type { Hotkey } from "@maus-inc/types";
import { showErrorSnackbar } from "../../actions/app.actions";
import { getHotkeyRepo } from "../../repos";
import { produceAppState, useAppStore } from "../../store";
import { upsertHotkey } from "../../utils/app.utils";
import { createId } from "../../utils/id.utils";
import {
  beginDeleteOrder,
  beginShortcutBaseline,
  deleteRestoreIndex,
  endDeleteOrder,
  endShortcutBaseline,
  enqueueHotkeyWrite,
  isLastShortcutWrite,
  markOptimisticHotkeyWrite,
  setShortcutBaseline,
  setOnboardingSavedHotkey,
  shortcutBaseline,
} from "../../utils/hotkey-write-queue";
import { beginLocalDataWrite } from "../../utils/local-data-write-gate";
import { createLoadedHotkeySyncScope } from "../../utils/hotkey-sync-readiness";
import { syncHotkeyCombosToNative } from "../../utils/keyboard.utils";

/**
 * The durable write path a shortcut row uses: save a binding, delete one, and
 * re-sync the native listener after either.
 *
 * Every write takes a local-data lease, publishes optimistically, queues the
 * repo write behind any earlier one, and only then syncs the native side, so a
 * failed save reports itself instead of leaving the listener on a binding the
 * store never kept. The lease is released on every path, including failure.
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
  const [activationFailed, setActivationFailed] = useState(false);
  const [isActivating, setIsActivating] = useState(false);
  const activationInFlight = useRef(false);

  const synchronizeSavedHotkeys = async () => {
    const scope = createLoadedHotkeySyncScope();
    try {
      const activated = await syncHotkeyCombosToNative(scope.shouldSync);
      if (!activated && scope.hasAuthority()) {
        throw new Error(
          "Shortcut activation was deferred while shortcuts reloaded.",
        );
      }
      if (scope.hasAuthority()) setActivationFailed(false);
    } catch (error) {
      if (!scope.hasAuthority()) return;
      setActivationFailed(true);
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
    beginShortcutBaseline(
      newValue.id,
      useAppStore.getState().hotkeyById[newValue.id],
    );
    try {
      markOptimisticHotkeyWrite(newValue.actionName, newValue.id);
      produceAppState(
        (draft) => upsertHotkey(draft, newValue),
        releaseWrite.lease,
      );
      await enqueueHotkeyWrite(async () => {
        try {
          await getHotkeyRepo().saveHotkey(newValue, releaseWrite.lease);
          setShortcutBaseline(newValue.id, newValue);
          setOnboardingSavedHotkey(newValue.id, newValue);
          await synchronizeSavedHotkeys();
        } catch (error) {
          if (isLastShortcutWrite(newValue.id)) {
            const durable = shortcutBaseline(newValue.id);
            produceAppState((draft) => {
              if (durable) {
                upsertHotkey(draft, durable);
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
      return true;
    } catch (error) {
      console.error("Failed to save hotkey", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to save hotkey. Please try again.",
        }),
      );
      return false;
    } finally {
      releaseWrite();
    }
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
    const previous = useAppStore.getState().hotkeyById[id];
    // Join the shared order baseline rather than remembering this delete's own
    // index: two deletes issued before either write lands both read an index the
    // other's optimistic removal already shifted.
    const action = previous?.actionName;
    beginShortcutBaseline(id, previous);
    beginDeleteOrder(useAppStore.getState().settings.hotkeyIds);
    try {
      if (action) markOptimisticHotkeyWrite(action, id);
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
          await synchronizeSavedHotkeys();
        } catch (error) {
          const durable = shortcutBaseline(id);
          if (durable && isLastShortcutWrite(id)) {
            produceAppState((draft) => {
              upsertHotkey(draft, durable);
              // Put the row back where it was. Appending it would promote the
              // next binding to primary, so a failed delete of the first row
              // would silently change which chord leads the action.
              const ids = draft.settings.hotkeyIds.filter((hid) => hid !== id);
              ids.splice(deleteRestoreIndex(ids, id), 0, id);
              draft.settings.hotkeyIds = ids;
            }, releaseWrite.lease);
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
      setIsActivating(false);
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
