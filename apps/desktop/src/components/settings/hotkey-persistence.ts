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
    try {
      markOptimisticHotkeyWrite(newValue.actionName, newValue.id);
      produceAppState(
        (draft) => upsertHotkey(draft, newValue),
        releaseWrite.lease,
      );
      await enqueueHotkeyWrite(async () => {
        await getHotkeyRepo().saveHotkey(newValue, releaseWrite.lease);
        setOnboardingSavedHotkey(newValue.id, newValue);
        await synchronizeSavedHotkeys();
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
    try {
      const action = useAppStore.getState().hotkeyById[id]?.actionName;
      if (action) markOptimisticHotkeyWrite(action, id);
      produceAppState((draft) => {
        Reflect.deleteProperty(draft.hotkeyById, id);
        draft.settings.hotkeyIds = draft.settings.hotkeyIds.filter(
          (hid) => hid !== id,
        );
      }, releaseWrite.lease);
      await enqueueHotkeyWrite(async () => {
        await getHotkeyRepo().deleteHotkey(id, releaseWrite.lease);
        setOnboardingSavedHotkey(id);
        await synchronizeSavedHotkeys();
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
