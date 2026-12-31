import { invoke } from "@tauri-apps/api/core";
import { AppTarget, Nullable, StylingMode } from "@maus-inc/types";
import { getRec } from "@maus-inc/utilities";
import { getAppTargetRepo, getStorageRepo } from "../repos";
import { AppTargetUpsertParams } from "../repos/app-target.repo";
import { getAppState, produceAppState } from "../store";
import type { AppState } from "../state/app.state";
import { getIntl } from "../i18n";
import { registerAppTargets } from "../utils/app.utils";
import { sweepDanglingLocalAssignments } from "../utils/local-style/local-profile-tones.utils";
import { normalizeAppTargetId } from "../utils/apptarget.utils";
import type { ManualStyleStartDecision } from "../utils/dictation-style.utils";
import { resolveManualStyleAtStart } from "../utils/dictation-style.utils";
import { createMutationQueue } from "../utils/mutation-queue";
import { getEffectiveStylingMode } from "../utils/feature.utils";
import { getLogger } from "../utils/log.utils";
import { buildAppIconPath, decodeBase64Icon } from "../utils/storage.utils";
import {
  getActiveManualToneIds,
  getManuallySelectedToneId,
} from "../utils/tone.utils";
import {
  getMyEffectiveUserId,
  getMyUserPreferences,
} from "../utils/user.utils";
import {
  type LocalDataWriteLease,
  beginLocalDataWrite,
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  withLocalDataWrite,
} from "../utils/local-data-write-gate";
import { showErrorSnackbar } from "./app.actions";
import {
  clearExplicitManualStyleChoice,
  getExplicitManualStyleChoiceVersion,
  markExplicitManualStyleSatisfiedForApp,
  markExplicitManualStyleSatisfiedForAppIfVersion,
  setSelectedToneId,
} from "./user-style.actions";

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
        // The tone read can finish before this one, and its sweep saw no
        // targets, so a target naming a deleted profile is cleared here.
        sweepDanglingLocalAssignments(draft);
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

type AppTargetWriteOptions = {
  /** Skip the write when the row already holds this value. */
  skipWhenUnchanged?: keyof AppTargetChanges;
  /**
   * Asked inside the queued write, after the reconcile and before the persist.
   *
   * A deferred write belongs to the take that asked for it. If that take is
   * cancelled while the write waits its turn, the row it would store is the
   * choice of a recording nobody wants, and the app may already hold the choice
   * of the recording that started after it.
   */
  isCancelled?: () => boolean;
  /**
   * Skip the write when the row no longer matches what the caller acted on.
   *
   * A guard that says no is a kept promise: the row it would have written is
   * already the one the caller wanted gone.
   */
  guard?: (existing: AppTarget) => boolean;
  /**
   * A dependency the write needs at the time it runs. A dependency that is gone
   * is a failed save, not a guard that skips the row.
   */
  canWrite?: () => boolean;
};

/**
 * Whether the row already holds the value this write would store.
 *
 * Compared at the write, not at the request: see `skipWhenUnchanged`.
 */
const alreadyHolds = (
  existing: AppTarget,
  changes: AppTargetChanges,
  field: keyof AppTargetChanges,
): boolean => (existing[field] ?? null) === (changes[field] ?? null);

/**
 * The row as the upsert takes it, with this change applied.
 *
 * The binding defaults are why this is destructuring rather than six `?? null`
 * expressions: the command wants null for an absent value, and a default says
 * that once, where the fields are named, instead of leaving six copies of the
 * same fallback in the row write's path.
 */
const toUpsertRow = (
  {
    id,
    name,
    toneId = null,
    iconPath = null,
    pasteKeybind = null,
    insertionMethod = null,
    typingSpeedMs = null,
  }: AppTarget,
  changes: AppTargetChanges,
): AppTargetUpsertParams => ({
  id,
  name,
  toneId,
  iconPath,
  pasteKeybind,
  insertionMethod,
  typingSpeedMs,
  ...changes,
});

/**
 * Apply one change to an app target row, inside the write queue.
 *
 * Named rather than inlined so the queue call site says only what it does --
 * enqueue this write -- and this function says what the write is: reconcile
 * against the store, refuse an unregistered app, skip a value the row already
 * holds, otherwise persist the row with the change applied.
 */
const appTargetRowForWrite = (
  id: string,
  { isCancelled, canWrite }: AppTargetWriteOptions,
): AppTarget | null => {
  if (isCancelled?.()) return null;
  const existing = getRec(getAppState().appTargetById, id);
  if (!existing) {
    showErrorSnackbar(
      getIntl().formatMessage({
        defaultMessage: "This app is not registered.",
      }),
    );
    return null;
  }
  return canWrite && !canWrite() ? null : existing;
};

const writeAppTargetRow = async (
  id: string,
  changes: AppTargetChanges,
  options: AppTargetWriteOptions,
  lease: LocalDataWriteLease,
): Promise<boolean> => {
  const { skipWhenUnchanged, guard } = options;
  await reconcileAppTarget(id, lease);
  const existing = appTargetRowForWrite(id, options);
  if (!existing) return false;
  if (guard && !guard(existing)) return true;
  if (skipWhenUnchanged && alreadyHolds(existing, changes, skipWhenUnchanged)) {
    return false;
  }
  await persistAppTarget(toUpsertRow(existing, changes), lease);
  return true;
};

/**
 * Queue one change to an app target row.
 *
 * `skipWhenUnchanged` is answered in `writeAppTargetRow`, against the row as it
 * stands when the queued write runs, not against whatever the caller read when
 * it asked. Two takes can save the same app's style out of order: the later one
 * compares against the row the earlier one has just written, not against the
 * snapshot it took at its own stop, which is why this cannot live at the call
 * site. The same reason applies to `isCancelled`.
 */
const updateAppTarget = (
  id: string,
  changes: AppTargetChanges,
  options: AppTargetWriteOptions = {},
): Promise<boolean> =>
  enqueueAppTargetWrite((lease) =>
    writeAppTargetRow(id, changes, options, lease),
  );

const showAppTargetSaveError = () => {
  showErrorSnackbar(
    getIntl().formatMessage({
      defaultMessage: "Could not save app settings. Please try again.",
    }),
  );
};

/**
 * Whether a style a write names still exists in this session.
 *
 * A style deleted while a write waited would otherwise be written back, and the
 * app would style with a style that no longer exists. The check runs inside the
 * queued task, because that is where the row is written.
 */
const toneStillExists = (toneId: string | null): boolean =>
  toneId == null || getRec(getAppState().toneById, toneId) != null;

export const setAppTargetTone = async (
  id: string,
  toneId: string | null,
): Promise<boolean> => {
  try {
    const choiceVersion = getExplicitManualStyleChoiceVersion();
    const saved = await updateAppTarget(
      id,
      { toneId },
      { canWrite: () => toneStillExists(toneId) },
    );
    // Assigning a style to an app is the newest decision for that app, so the
    // next recording there follows it instead of a style chosen earlier. Only
    // this app is released: the person's choice still protects every other app
    // whose remembered style it has not reached. A choice made while this write
    // was queued is newer than the assignment and keeps its protection.
    if (saved)
      markExplicitManualStyleSatisfiedForAppIfVersion(choiceVersion, id);
    return saved;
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
  isStillGone: (toneId: string) => boolean = () => true,
): Promise<boolean> => {
  if (toneIds.size === 0) return true;
  try {
    // The scan and the clears run as one queued operation against the stored
    // rows. A snapshot taken before the queue would miss a style assigned by a
    // write that was still waiting, and a list that never loaded would hide an
    // assignment that is in the database all the same.
    return await enqueueAppTargetWrite(async (lease) => {
      const targets = await getAppTargetRepo().listAppTargets();
      const stale = targets.filter(
        (target) => target.toneId != null && toneIds.has(target.toneId),
      );
      let cleared = true;
      for (const target of stale) {
        // Ownership is read again for every row, after the await that stored
        // the previous one: a tone read can register a surviving cloud tone
        // under this id while the clears run, and the style is then not gone.
        if (target.toneId == null || !isStillGone(target.toneId)) continue;
        try {
          // Every clear shares one lease, so they stay sequential.
          await persistAppTarget(toUpsertRow(target, { toneId: null }), lease); // NOSONAR(S9382): one lease, sequential
        } catch (error) {
          // One failed write must not stop the others, and the caller must not
          // hear success while a target still points at the style that is gone.
          console.error("Failed to clear a deleted app target style", error);
          showAppTargetSaveError();
          cleared = false;
        }
      }
      return cleared;
    });
  } catch (error) {
    console.error("Failed to clear deleted app target styles", error);
    showAppTargetSaveError();
    return false;
  }
};

/**
 * Write a tone only if the row does not already hold it.
 *
 * The check is made inside the queued write, against the row as it stands then.
 */
const setAppTargetToneIfChanged = async (
  id: string,
  toneId: string | null,
  isCancelled?: () => boolean,
): Promise<boolean> => {
  try {
    // Same guard as the direct write: the caller can hold an id it captured
    // before a delete, and the delete's clear can run before this write does.
    return await updateAppTarget(
      id,
      { toneId },
      {
        skipWhenUnchanged: "toneId",
        isCancelled,
        canWrite: () => toneStillExists(toneId),
      },
    );
  } catch (error) {
    console.error("Failed to update app target tone", error);
    showAppTargetSaveError();
    return false;
  }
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

/**
 * Load the manual style the focused app remembers, when that is allowed to
 * decide the recording's style. The remembered style is written by a finished
 * take, so it is at least one choice behind; `resolveManualStyleAtStart`
 * decides whether it may replace the live selection.
 *
 * The lookup awaits the focused app, and a style can be chosen while it is in
 * flight. Everything after that await reads and writes the store in one turn,
 * so the newer choice is seen and kept.
 */
const readFocusedAppTargetId = async (): Promise<string | null> => {
  try {
    const appInfo = await invoke<{ appName: string }>("get_current_app_info");
    return normalizeAppTargetId(appInfo.appName?.trim() ?? "");
  } catch (error) {
    getLogger().verbose(`Failed to load app style: ${error}`);
    return null;
  }
};

/**
 * The explicit choice this account owns, or nothing. A marker and an adoption
 * left by a previous account on this installation are dropped rather than
 * merely ignored, or they would outlive the account that wrote them.
 */
const readOwnedManualStyleChoice = (
  state: AppState,
): { explicitToneId: string | null; adoptedToneId: string | null } => {
  if (state.local.explicitManualStyleUserId !== getMyEffectiveUserId(state)) {
    if (state.local.explicitManualStyleToneId !== null) {
      clearExplicitManualStyleChoice();
    }
    return { explicitToneId: null, adoptedToneId: null };
  }
  return {
    explicitToneId: state.local.explicitManualStyleToneId ?? null,
    adoptedToneId: state.local.adoptedManualStyleToneId,
  };
};

const applyManualStyleStartDecision = async (
  appTargetId: string,
  decision: ManualStyleStartDecision,
): Promise<void> => {
  if (decision.kind === "keep") {
    if (decision.satisfied) {
      markExplicitManualStyleSatisfiedForApp(appTargetId);
    } else if (decision.stale) {
      clearExplicitManualStyleChoice();
    }
    return;
  }
  try {
    await setSelectedToneId(
      decision.toneId,
      undefined,
      decision.kind === "adopt" ? "adopted" : "restored",
    );
  } catch (error) {
    // Only the preference write failed, so the take still starts. The failed
    // write re-reads the row, which can put the stored selection back; either
    // way a preference that did not save is not a reason to fail a recording.
    getLogger().verbose(`Failed to settle the style at start: ${error}`);
  }
};

export const loadManualStyleForCurrentApp = async (): Promise<void> => {
  if (getEffectiveStylingMode(getAppState()) !== "manual") return;

  const appTargetId = await readFocusedAppTargetId();
  if (appTargetId === null) return;

  const state = getAppState();
  const { explicitToneId, adoptedToneId } = readOwnedManualStyleChoice(state);
  // An app this choice already reached needs no protection here, and another
  // app's catch-up must not release it for this one.
  const alreadySatisfied =
    state.local.explicitManualStyleSatisfiedAppTargetIds.includes(appTargetId);
  const decision = resolveManualStyleAtStart({
    appToneId: getRec(state.appTargetById, appTargetId)?.toneId ?? null,
    activeToneIds: getActiveManualToneIds(state),
    liveToneId: getManuallySelectedToneId(state),
    explicitToneId: alreadySatisfied ? null : explicitToneId,
    adoptedToneId: alreadySatisfied ? null : adoptedToneId,
  });
  await applyManualStyleStartDecision(appTargetId, decision);
};

/**
 * The style a take stopped with, read once at its own stop.
 *
 * The three values move together because they describe one moment. A save that
 * reads any of them later would describe a different recording.
 */
export type ManualStyleAtStop = {
  toneId: string | null;
  stylingMode: StylingMode;
  /**
   * The explicit-choice version at that moment, so a pick made while this take
   * finalizes keeps its protection when the save clears.
   */
  choiceVersion: number;
};

/** The live values, for a save that is not deferred behind a take's finalize. */
export const readManualStyleAtStop = (state: AppState): ManualStyleAtStop => ({
  toneId: getManuallySelectedToneId(state),
  stylingMode: getEffectiveStylingMode(state),
  choiceVersion: state.local.explicitManualStyleChoiceVersion,
});

/**
 * Persist the live manual selection as the per-app tone at finalize.
 *
 * Source-of-truth contract:
 * - `readManualStyleAtStop` reads the LIVE `user.selectedToneId`, which
 *   `applyWritingStyleSelection` updates on every switch channel. A switch
 *   made mid-dictation therefore reaches the live selection before stop
 *   fires, and `saveManualStyleForApp` writes that new tone to the app
 *   target — the start-time tone is the post-processing input for the
 *   ACTIVE utterance, not the saved default.
 * - Never read from any start-time snapshot here. Doing so would silently
 *   revert the user's mid-recording switch.
 * - A caller whose write is deferred past the stop passes the snapshot it
 *   read at stop. Reading live values later would give this take's app the
 *   tone the user picked for the recording that started after it, and would
 *   let the save clear the protection on that newer pick.
 *
 * Returns the persistence promise (already error-logged, never rejects)
 * so callers can await it; fire-and-forget callers are unaffected.
 */
export const saveManualStyleForApp = async (
  appTarget: AppTarget,
  atStop: ManualStyleAtStop = readManualStyleAtStop(getAppState()),
  /**
   * Live cancellation of the take this save belongs to, if the save is deferred
   * behind its finalize. A cancelled take must not write its selection over the
   * one the next recording has already saved for the same app.
   */
  isCancelled?: () => boolean,
): Promise<void> => {
  if (atStop.stylingMode !== "manual") {
    return;
  }

  await setAppTargetToneIfChanged(
    appTarget.id,
    atStop.toneId,
    isCancelled,
  ).catch((error) => {
    getLogger().verbose(`Failed to save app style: ${error}`);
  });

  // This app now holds the choice, so the start-time guard stops protecting it
  // here while every other app keeps its protection. A cancelled or failed
  // write leaves the row on its old tone, and the choice keeps protecting this
  // app for the next recording. A choice made while this write was queued stays
  // protected everywhere too, even a repeat pick of the same style.
  const state = getAppState();
  const stored = getRec(state.appTargetById, appTarget.id)?.toneId ?? null;
  if (stored !== atStop.toneId) return;
  // Holding this take's tone is not the same as holding the choice. A start whose
  // restore could not be written leaves the app's own tone live, and this take
  // saves that tone; the app's tone does not supersede the choice, which is why
  // the start restores the choice over it. Marking the app satisfied here would
  // drop the protection the failed restore still needs, and the next start would
  // keep the fallback instead of trying the choice again.
  const { explicitToneId } = readOwnedManualStyleChoice(state);
  if (stored !== explicitToneId) return;
  markExplicitManualStyleSatisfiedForAppIfVersion(
    atStop.choiceVersion,
    appTarget.id,
  );
};
