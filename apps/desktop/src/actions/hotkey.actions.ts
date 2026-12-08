import { getIntl } from "../i18n/intl";
import { getHotkeyRepo } from "../repos";
import { getAppState, produceAppState } from "../store";
import { registerHotkeys } from "../utils/app.utils";
import { recoverHotkeysAfterFailedRefresh } from "../utils/hotkey-refresh-recovery";
import {
  canContinueLoadedHotkeys,
  canSyncLoadedHotkeys,
} from "../utils/hotkey-sync-readiness";
import {
  captureHotkeyGrabIdentity,
  reportAutomaticHotkeySyncFailure,
} from "../utils/hotkey-sync-reporting";
import { snapshotHotkeyWrites } from "../utils/hotkey-write-queue";
import { syncHotkeyCombosToNative } from "../utils/keyboard.utils";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  isMainLocalDataWindow,
} from "../utils/local-data-write-gate";
import { showErrorSnackbar } from "./app.actions";

// A safety bound for an unresponsive repository or an unsettled write, not a
// delay before showing the app. Successful reads release the gate immediately.
const HOTKEY_LOAD_TIMEOUT_MS = 30_000;

/**
 * Reads must not publish a snapshot taken before an edit. Wait for existing
 * writes without putting the read on their queue (a hung read must not block
 * future edits), then retry if a write or an in-memory publication raced it.
 * The caller's watchdog bounds the entire loop.
 */
const readAndPublishHotkeys = async (
  isCurrentLoad: () => boolean,
  clearGeneration: number,
  onPublish: () => void,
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
      writes.revision === snapshotHotkeyWrites().revision &&
      before.hotkeyById === after.hotkeyById &&
      before.settings.hotkeyIds === after.settings.hotkeyIds
    ) {
      // Validate and publish in the same turn. Returning a snapshot to the
      // caller first would leave a microtask gap for a newer edit to land.
      produceAppState((draft) => {
        // This is a complete snapshot, not a patch: deleted rows must not
        // survive in lookups that resolve configured combinations.
        draft.hotkeyById = {};
        registerHotkeys(draft, hotkeys);
        draft.settings.hotkeyIds = hotkeys.map((hotkey) => hotkey.id);
        draft.settings.hotkeysStatus = "success";
        draft.settings.hotkeysRequestId = null;
        draft.settings.hotkeysLoadedGeneration = clearGeneration;
      });
      // Schedule activation in the same turn as publication. A later read may
      // start before the caller's Promise.race continuation gets to run.
      onPublish();
      return true;
    }
  }
  return false;
};

const syncLoadedHotkeys = (clearGeneration: number): void => {
  const shouldSync = () =>
    isMainLocalDataWindow() && canSyncLoadedHotkeys(clearGeneration);
  const canContinueLoaded = () =>
    isMainLocalDataWindow() && canContinueLoadedHotkeys(clearGeneration);
  if (!shouldSync()) return;
  const sameSnapshot = captureHotkeyGrabIdentity();
  const isCurrent = () => shouldSync() && sameSnapshot();
  void syncHotkeyCombosToNative(shouldSync, canContinueLoaded).catch(
    (error: unknown) => {
      if (isCurrent()) reportAutomaticHotkeySyncFailure(clearGeneration, error);
    },
  );
};

/** Returns true only when this request published a complete snapshot. */
export const loadHotkeys = async ({
  notifyOnError = true,
}: { notifyOnError?: boolean } = {}): Promise<boolean> => {
  // A database retry invalidates provenance before it can replace the source.
  // A user retry must not publish a read from the database being swapped.
  const state = getAppState();
  if (
    state.voquillMigration.retrying &&
    state.settings.hotkeysLoadedGeneration === null
  ) {
    return false;
  }

  const clearGeneration = getLocalDataClearGeneration();
  const isClearStillSame = () =>
    !isLocalDataClearRequested() &&
    clearGeneration === getLocalDataClearGeneration();

  if (!isClearStillSame()) {
    // Interrupted-clear recovery is mounted outside the router. If storage is
    // inaccessible rather than marked for recovery, this also avoids a silent
    // idle screen and leaves an explicit retry available.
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
    const loaded = await Promise.race([
      readAndPublishHotkeys(isCurrentLoad, clearGeneration, () =>
        syncLoadedHotkeys(clearGeneration),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Invalidate synchronously, before a late read can publish while the
          // rejected race is still waiting for its catch continuation.
          timedOut = true;
          reject(new Error("Loading hotkeys timed out"));
        }, HOTKEY_LOAD_TIMEOUT_MS);
      }),
    ]);
    // Native activation was scheduled on publication and remains independent
    // of repository readiness; it cannot put loaded shortcuts behind the gate.
    return loaded;
  } catch (error) {
    if (!isCurrentRequest() || !isClearStillSame()) return false;
    console.error("Failed to load hotkeys", error);
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "error";
      draft.settings.hotkeysRequestId = null;
    });
    recoverHotkeysAfterFailedRefresh(clearGeneration);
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
