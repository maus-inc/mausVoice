import { useIntl } from "react-intl";
import type { Hotkey } from "@maus-inc/types";
import { showErrorSnackbar } from "../../actions/app.actions";
import { getHotkeyRepo } from "../../repos";
import { produceAppState, useAppStore } from "../../store";
import { upsertHotkey } from "../../utils/app.utils";
import { createId } from "../../utils/id.utils";
import {
  enqueueHotkeyWrite,
  markOptimisticHotkeyWrite,
  optimisticHotkeyRevision,
  setOnboardingSavedHotkey,
} from "../../utils/hotkey-write-queue";
import { beginLocalDataWrite } from "../../utils/local-data-write-gate";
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
 * The undo is skipped when a newer write for the same action has already
 * published: that write owns the row, and restoring the older snapshot would
 * discard it. The native side needs no undo of its own because it is only told
 * about a binding after the repo has kept it.
 */
export const useHotkeyPersistence = (actionName: string) => {
  const intl = useIntl();

  const synchronizeSavedHotkeys = async () => {
    try {
      await syncHotkeyCombosToNative();
    } catch (error) {
      console.error("Failed to synchronize hotkey", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage:
            "Could not activate the current hotkey. Please try again.",
        }),
      );
    }
  };

  const saveKey = async (id?: string, keys?: string[]) => {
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
      return;
    }
    const previous = useAppStore.getState().hotkeyById[newValue.id];
    try {
      markOptimisticHotkeyWrite(newValue.actionName, newValue.id);
      const revision = optimisticHotkeyRevision(newValue.actionName);
      produceAppState(
        (draft) => upsertHotkey(draft, newValue),
        releaseWrite.lease,
      );
      await enqueueHotkeyWrite(async () => {
        try {
          await getHotkeyRepo().saveHotkey(newValue, releaseWrite.lease);
          setOnboardingSavedHotkey(newValue.id, newValue);
          await synchronizeSavedHotkeys();
        } catch (error) {
          if (optimisticHotkeyRevision(newValue.actionName) === revision) {
            produceAppState((draft) => {
              if (previous) {
                upsertHotkey(draft, previous);
                return;
              }
              Reflect.deleteProperty(draft.hotkeyById, newValue.id);
              draft.settings.hotkeyIds = draft.settings.hotkeyIds.filter(
                (hid) => hid !== newValue.id,
              );
            }, releaseWrite.lease);
          }
          throw error;
        }
      });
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
    const action = previous?.actionName;
    try {
      if (action) markOptimisticHotkeyWrite(action, id);
      const revision = action ? optimisticHotkeyRevision(action) : undefined;
      produceAppState((draft) => {
        Reflect.deleteProperty(draft.hotkeyById, id);
        draft.settings.hotkeyIds = draft.settings.hotkeyIds.filter(
          (hid) => hid !== id,
        );
      }, releaseWrite.lease);
      await enqueueHotkeyWrite(async () => {
        try {
          await getHotkeyRepo().deleteHotkey(id, releaseWrite.lease);
          setOnboardingSavedHotkey(id);
          await synchronizeSavedHotkeys();
        } catch (error) {
          if (
            previous &&
            action &&
            optimisticHotkeyRevision(action) === revision
          ) {
            produceAppState(
              (draft) => upsertHotkey(draft, previous),
              releaseWrite.lease,
            );
          }
          throw error;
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

  return { saveKey, deleteHotkey };
};
