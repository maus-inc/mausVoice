import { getIntl } from "../i18n/intl";
import { getHotkeyRepo } from "../repos";
import { getAppState, produceAppState } from "../store";
import { registerHotkeys } from "../utils/app.utils";
import { snapshotHotkeyWrites } from "../utils/hotkey-write-queue";
import {
  getHotkeySyncRevision,
  syncHotkeyCombosToNative,
} from "../utils/keyboard.utils";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  isMainLocalDataWindow,
} from "../utils/local-data-write-gate";
import { showErrorSnackbar } from "./app.actions";

const HOTKEY_LOAD_TIMEOUT_MS = 30_000;

// A read must not replace an edit that was published or queued while it ran.
// Do not put the read on the write queue: a hung read must not block edits.
const readAndPublishHotkeys = async (
  isCurrentLoad: () => boolean,
  onPublished: () => void,
): Promise<boolean> => {
  while (isCurrentLoad()) {
    const writes = snapshotHotkeyWrites();
    await writes.drained;
    if (!isCurrentLoad()) return false;
    if (writes.revision !== snapshotHotkeyWrites().revision) continue;

    const before = getAppState();
    const hotkeys = await getHotkeyRepo().listHotkeys();
    if (!isCurrentLoad()) return false;
    const after = getAppState();
    if (
      writes.revision !== snapshotHotkeyWrites().revision ||
      before.hotkeyById !== after.hotkeyById ||
      before.settings.hotkeyIds !== after.settings.hotkeyIds
    ) {
      continue;
    }

    // Publish the complete list in the same turn as the final identity check.
    produceAppState((draft) => {
      draft.hotkeyById = {};
      registerHotkeys(draft, hotkeys);
      draft.settings.hotkeyIds = hotkeys.map((hotkey) => hotkey.id);
      draft.settings.hotkeysStatus = "success";
      draft.settings.hotkeysHaveLoaded = true;
      draft.settings.hotkeysRequestId = null;
    });
    onPublished();
    return true;
  }
  return false;
};

// Synchronize the last complete snapshot and report only current failures.
export const syncLoadedHotkeys = (clearGeneration: number): void => {
  const state = getAppState();
  if (
    !isMainLocalDataWindow() ||
    isLocalDataClearRequested() ||
    getLocalDataClearGeneration() !== clearGeneration ||
    !state.hotkeyStrategy ||
    state.settings.hotkeysStatus !== "success"
  ) {
    return;
  }
  const published = state.hotkeyById;
  const sync = syncHotkeyCombosToNative();
  const syncRevision = getHotkeySyncRevision();
  void sync.catch((error: unknown) => {
    const current = getAppState();
    if (
      isLocalDataClearRequested() ||
      getLocalDataClearGeneration() !== clearGeneration ||
      getHotkeySyncRevision() !== syncRevision ||
      current.hotkeyById !== published ||
      current.hotkeyStrategy !== state.hotkeyStrategy ||
      current.settings.hotkeysStatus !== "success"
    ) {
      return;
    }
    console.warn("Failed to synchronize hotkeys", error);
    showErrorSnackbar(
      getIntl().formatMessage({
        defaultMessage:
          "Could not activate the current hotkey. Please try again.",
      }),
    );
  });
};

export const loadHotkeys = async ({
  notifyOnError = true,
}: { notifyOnError?: boolean } = {}): Promise<boolean> => {
  const clearGeneration = getLocalDataClearGeneration();
  const isClearStillSame = () =>
    !isLocalDataClearRequested() &&
    clearGeneration === getLocalDataClearGeneration();

  if (!isClearStillSame()) {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "error";
      draft.settings.hotkeysRequestId = null;
    });
    return false;
  }

  const requestId = crypto.randomUUID();
  let timedOut = false;
  const isCurrentRequest = () =>
    getAppState().settings.hotkeysRequestId === requestId;
  const isCurrentLoad = () =>
    !timedOut && isCurrentRequest() && isClearStillSame();

  produceAppState((draft) => {
    draft.settings.hotkeysStatus = "loading";
    draft.settings.hotkeysRequestId = requestId;
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const published = await Promise.race([
      readAndPublishHotkeys(isCurrentLoad, () =>
        syncLoadedHotkeys(clearGeneration),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error("Loading hotkeys timed out"));
        }, HOTKEY_LOAD_TIMEOUT_MS);
      }),
    ]);
    return published && isClearStillSame();
  } catch (error) {
    if (!isCurrentRequest() || !isClearStillSame()) return false;
    console.error("Failed to load hotkeys", error);
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "error";
      draft.settings.hotkeysRequestId = null;
    });
    if (notifyOnError) {
      showErrorSnackbar(
        getIntl().formatMessage({
          defaultMessage: "Failed to load hotkeys. Please try again.",
        }),
      );
    }
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (isCurrentRequest()) {
      produceAppState((draft) => {
        if (draft.settings.hotkeysRequestId === requestId) {
          draft.settings.hotkeysRequestId = null;
          if (draft.settings.hotkeysStatus === "loading") {
            draft.settings.hotkeysStatus = "idle";
          }
        }
      });
    }
  }
};
