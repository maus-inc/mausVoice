import { invoke } from "@tauri-apps/api/core";
import { AppTarget, Nullable } from "@maus-inc/types";
import { getRec } from "@maus-inc/utilities";
import { getAppTargetRepo, getStorageRepo } from "../repos";
import { AppTargetUpsertParams } from "../repos/app-target.repo";
import { getAppState, produceAppState } from "../store";
import { getIntl } from "../i18n";
import { registerAppTargets } from "../utils/app.utils";
import { normalizeAppTargetId } from "../utils/apptarget.utils";
import { createMutationQueue } from "../utils/mutation-queue";
import { getEffectiveStylingMode } from "../utils/feature.utils";
import { getLogger } from "../utils/log.utils";
import { orNull } from "../utils/nullable.utils";
import { buildAppIconPath, decodeBase64Icon } from "../utils/storage.utils";
import {
  getActiveManualToneIds,
  getManuallySelectedToneId,
} from "../utils/tone.utils";
import { getMyUserPreferences } from "../utils/user.utils";
import {
  type LocalDataWriteLease,
  beginLocalDataWrite,
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  withLocalDataWrite,
} from "../utils/local-data-write-gate";
import { showErrorSnackbar } from "./app.actions";
import { setSelectedToneId } from "./user-style.actions";

// Reads and whole-row mutations share a queue so a late refresh cannot restore
// a snapshot taken before a save. This is scoped to this renderer only.
const appTargetWrites = createMutationQueue();
const targetsNeedingReconciliation = new Set<string>();

export const loadAppTargets = (): Promise<void> => {
  const generation = getLocalDataClearGeneration();
  const isClearStillSame = () =>
    !isLocalDataClearRequested() &&
    generation === getLocalDataClearGeneration();

  return appTargetWrites.enqueue(async () => {
    if (!isClearStillSame()) return;
    if (getAppState().tones.appTargetsStatus !== "success") {
      produceAppState((draft) => {
        draft.tones.appTargetsStatus = "loading";
      });
    }
    try {
      const targets = await getAppTargetRepo().listAppTargets();
      if (!isClearStillSame()) return;
      produceAppState((draft) => {
        registerAppTargets(draft, targets);
        for (const id of targetsNeedingReconciliation) {
          if (!targets.some((target) => target.id === id))
            delete draft.appTargetById[id];
        }
        draft.tones.appTargetsStatus = "success";
      });
      targetsNeedingReconciliation.clear();
    } catch (error) {
      if (
        isClearStillSame() &&
        getAppState().tones.appTargetsStatus !== "success"
      ) {
        produceAppState((draft) => {
          draft.tones.appTargetsStatus = "error";
        });
      }
      throw error;
    }
  });
};

// Hold the local-data lease while waiting in the queue as well as while writing.
// Read the target inside the queue so changes to different fields compose.
const enqueueAppTargetWrite = <T>(
  task: (lease: LocalDataWriteLease) => Promise<T>,
  lease?: LocalDataWriteLease,
): Promise<T> =>
  withLocalDataWrite(
    (writeLease) => appTargetWrites.enqueue(() => task(writeLease)),
    lease,
  );

const reconcileAppTarget = async (id: string, lease: LocalDataWriteLease) => {
  if (!targetsNeedingReconciliation.has(id)) return;
  const targets = await getAppTargetRepo().listAppTargets();
  const target = targets.find((item) => item.id === id);
  produceAppState((draft) => {
    if (target) registerAppTargets(draft, [target]);
    else delete draft.appTargetById[id];
  }, lease);
  targetsNeedingReconciliation.delete(id);
};

const persistAppTarget = async (
  params: AppTargetUpsertParams,
  lease: LocalDataWriteLease,
): Promise<AppTarget> => {
  try {
    const target = await getAppTargetRepo().upsertAppTarget(params, lease);
    produceAppState((draft) => {
      registerAppTargets(draft, [target]);
    }, lease);
    return target;
  } catch (error) {
    // A failed IPC response does not prove the whole-row upsert did not commit.
    // The next mutation must re-read or fail rather than overwrite unknown data.
    targetsNeedingReconciliation.add(params.id);
    try {
      await reconcileAppTarget(params.id, lease);
    } catch (recoveryError) {
      getLogger().error(
        `Failed to reload app target after save: ${recoveryError}`,
      );
    }
    throw error;
  }
};

type AppTargetChanges = Partial<
  Pick<
    AppTargetUpsertParams,
    "toneId" | "pasteKeybind" | "insertionMethod" | "typingSpeedMs"
  >
>;

/** The row's stored fields, with a change layered on top. */
const upsertParamsFor = (
  target: AppTarget,
  changes: AppTargetChanges,
): AppTargetUpsertParams => ({
  id: target.id,
  name: target.name,
  toneId: orNull(target.toneId),
  iconPath: orNull(target.iconPath),
  pasteKeybind: orNull(target.pasteKeybind),
  insertionMethod: orNull(target.insertionMethod),
  typingSpeedMs: orNull(target.typingSpeedMs),
  ...changes,
});

const reportUnknownAppTarget = () => {
  showErrorSnackbar(
    getIntl().formatMessage({
      defaultMessage: "This app is not registered.",
    }),
  );
};

const alwaysWrite = () => true;

const updateAppTarget = (
  id: string,
  changes: AppTargetChanges,
  // A guarded write decides inside the queued task, against the row as it is
  // then, so a value written while the task waited is not overwritten.
  guard: (existing: AppTarget) => boolean = alwaysWrite,
  // A dependency the write needs at the time it runs. A dependency that is gone
  // is a failed save, not a guard that skips the row.
  canWrite: () => boolean = alwaysWrite,
): Promise<boolean> =>
  enqueueAppTargetWrite(async (lease) => {
    await reconcileAppTarget(id, lease);
    const existing = getRec(getAppState().appTargetById, id);
    if (!existing) {
      reportUnknownAppTarget();
      return false;
    }
    if (!canWrite()) return false;
    if (!guard(existing)) return true;
    await persistAppTarget(upsertParamsFor(existing, changes), lease);
    return true;
  });

const showAppTargetSaveError = () => {
  showErrorSnackbar(
    getIntl().formatMessage({
      defaultMessage: "Could not save app settings. Please try again.",
    }),
  );
};

export const setAppTargetTone = async (
  id: string,
  toneId: string | null,
): Promise<boolean> => {
  // A style deleted while this write waited would otherwise be written back,
  // and the app would style with a style that no longer exists. The check runs
  // inside the queued task, because that is where the row is written.
  const toneExists = (): boolean =>
    toneId == null || getRec(getAppState().toneById, toneId) != null;
  try {
    return await updateAppTarget(id, { toneId }, alwaysWrite, toneExists);
  } catch (error) {
    console.error("Failed to update app target tone", error);
    showAppTargetSaveError();
    return false;
  }
};

/**
 * Clears assignments that point at styles that no longer exist. A stale
 * assignment resolves to nothing, so automatic styling would hand back the raw
 * transcript for that app instead of the style the person meant to keep.
 */
export const clearDeletedToneAssignments = async (
  toneIds: ReadonlySet<string>,
): Promise<boolean> => {
  if (toneIds.size === 0) return true;
  const stale = Object.values(getAppState().appTargetById).filter(
    (target) => target.toneId != null && toneIds.has(target.toneId),
  );
  // One failed write must not stop the others, and the caller must not report
  // success while a target still points at the style that is gone. The guard
  // reads the row inside the queued write, so a style the person assigned while
  // this clear waited is kept.
  const results = await Promise.all(
    stale.map((target) =>
      updateAppTarget(
        target.id,
        { toneId: null },
        (existing) => existing.toneId != null && toneIds.has(existing.toneId),
      ).catch((error: unknown) => {
        console.error("Failed to clear a deleted app target style", error);
        showAppTargetSaveError();
        return false;
      }),
    ),
  );
  return results.every(Boolean);
};

export const setAppTargetPasteKeybind = async (
  id: string,
  pasteKeybind: string | null,
): Promise<void> => {
  try {
    await updateAppTarget(id, { pasteKeybind });
  } catch (error) {
    console.error("Failed to update app target paste keybind", error);
    showAppTargetSaveError();
  }
};

export const setAppTargetInsertionMethod = async (
  id: string,
  insertionMethod: string | null,
): Promise<void> => {
  try {
    await updateAppTarget(id, { insertionMethod });
  } catch (error) {
    console.error("Failed to update app target insertion method", error);
    showAppTargetSaveError();
  }
};

export const setAppTargetTypingSpeed = async (
  id: string,
  typingSpeedMs: number | null,
): Promise<boolean> => {
  try {
    return await updateAppTarget(id, { typingSpeedMs });
  } catch (error) {
    console.error("Failed to update app target typing speed", error);
    showAppTargetSaveError();
    return false;
  }
};

type CurrentAppInfoResponse = {
  appName: string;
  iconBase64: string;
};

const uploadAppIcon = async (
  appInfo: CurrentAppInfoResponse,
  appTargetId: string,
  lease: Parameters<Parameters<typeof enqueueAppTargetWrite>[0]>[0],
): Promise<string | undefined> => {
  if (!appInfo.iconBase64) return undefined;
  const targetPath = buildAppIconPath(getAppState(), appTargetId);
  try {
    await getLogger().stopwatch("upload_app_icon", async () => {
      await getStorageRepo().uploadData(
        { path: targetPath, data: decodeBase64Icon(appInfo.iconBase64 ?? "") },
        lease,
      );
    });
    return targetPath;
  } catch (uploadError) {
    console.error("Failed to upload app icon", uploadError);
    return undefined;
  }
};

const persistRegisteredAppTarget = async (
  appTargetId: string,
  appName: string,
  iconPath: string | undefined,
  lease: Parameters<Parameters<typeof enqueueAppTargetWrite>[0]>[0],
): Promise<void> => {
  await getLogger().stopwatch("upsert_app_target", () =>
    enqueueAppTargetWrite(async (writeLease) => {
      await reconcileAppTarget(appTargetId, writeLease);
      // An edit or another registration may have completed during the icon
      // upload. Preserve the latest fields, including explicit nulls.
      const latest = getRec(getAppState().appTargetById, appTargetId);
      const defaultPasteKeybind =
        getMyUserPreferences(getAppState())?.pasteKeybind ?? null;
      const inherited = latest ?? {
        toneId: null,
        iconPath: null,
        pasteKeybind: defaultPasteKeybind,
        insertionMethod: null,
        typingSpeedMs: null,
      };
      await persistAppTarget(
        {
          id: appTargetId,
          name: appName,
          toneId: inherited.toneId,
          iconPath: iconPath ?? inherited.iconPath,
          pasteKeybind: inherited.pasteKeybind,
          insertionMethod: inherited.insertionMethod,
          typingSpeedMs: inherited.typingSpeedMs,
        },
        writeLease,
      );
    }, lease),
  );
};

const registerAppTargetIfNeeded = async (
  appInfo: CurrentAppInfoResponse,
  appTargetId: string,
  appName: string,
): Promise<void> => {
  const existingApp = getRec(getAppState().appTargetById, appTargetId);
  if (existingApp?.iconPath) return;
  const releaseWrite = beginLocalDataWrite();
  if (!releaseWrite) return;
  try {
    const iconPath = await uploadAppIcon(
      appInfo,
      appTargetId,
      releaseWrite.lease,
    );
    try {
      await persistRegisteredAppTarget(
        appTargetId,
        appName,
        iconPath,
        releaseWrite.lease,
      );
    } catch (error) {
      console.error("Failed to upsert app target", error);
    }
  } finally {
    releaseWrite();
  }
};

export const tryRegisterCurrentAppTarget = async (): Promise<
  Nullable<AppTarget>
> => {
  const appInfo = await getLogger().stopwatch("get_current_app_info", () =>
    invoke<CurrentAppInfoResponse>("get_current_app_info"),
  );

  const appName = appInfo.appName?.trim() ?? "";
  const appTargetId = normalizeAppTargetId(appName);

  // Surface the current foreground app on the tray menu so the user knows what
  // "Register current app" will act on before they click it.
  invoke<void>("set_register_app_label", { appName: appName || null }).catch(
    () => {
      // Best-effort: the tray label is cosmetic; ignore failures.
    },
  );

  await registerAppTargetIfNeeded(appInfo, appTargetId, appName);

  return getRec(getAppState().appTargetById, appTargetId) ?? null;
};

export const loadManualStyleForCurrentApp = async (): Promise<void> => {
  if (getEffectiveStylingMode(getAppState()) !== "manual") return;

  try {
    const appInfo = await invoke<{ appName: string }>("get_current_app_info");
    const appTargetId = normalizeAppTargetId(appInfo.appName?.trim() ?? "");
    const appTarget = getRec(getAppState().appTargetById, appTargetId);
    if (appTarget?.toneId) {
      const activeIds = getActiveManualToneIds(getAppState());
      if (activeIds.includes(appTarget.toneId)) {
        await setSelectedToneId(appTarget.toneId);
      }
    }
  } catch (error) {
    getLogger().verbose(`Failed to load app style: ${error}`);
  }
};

/**
 * Persist the live manual selection as the per-app tone at finalize.
 *
 * Source-of-truth contract:
 * - `getManuallySelectedToneId` reads the LIVE `user.selectedToneId`, which
 *   `applyWritingStyleSelection` updates on every switch channel. A switch
 *   made mid-dictation therefore reaches the live selection before stop
 *   fires, and `saveManualStyleForApp` writes that new tone to the app
 *   target — the start-time tone is the post-processing input for the
 *   ACTIVE utterance, not the saved default.
 * - Never read from any start-time snapshot here. Doing so would silently
 *   revert the user's mid-recording switch.
 *
 * Returns the persistence promise (already error-logged, never rejects)
 * so callers can await it; fire-and-forget callers are unaffected.
 */
export const saveManualStyleForApp = async (
  appTarget: AppTarget,
): Promise<void> => {
  if (getEffectiveStylingMode(getAppState()) !== "manual") {
    return;
  }

  const manualToneId = getManuallySelectedToneId(getAppState());
  if (manualToneId === (appTarget.toneId ?? null)) {
    return;
  }
  await setAppTargetTone(appTarget.id, manualToneId).catch((error) => {
    getLogger().verbose(`Failed to save app style: ${error}`);
  });
};
