import { User, UserPreferences } from "@maus-inc/types";
import { getIntl } from "../i18n";
import { getUserPreferencesRepo, getUserRepo } from "../repos";
import type { AppState } from "../state/app.state";
import { getAppState, produceAppState } from "../store";
import { DEFAULT_DICTATION_LIMIT_MINUTES } from "../utils/dictation-limit.utils";
import { DEFAULT_HANDS_FREE_DELAY_MS } from "../utils/hands-free-delay.utils";
import { PRIMARY_LANGUAGE_SENTINEL } from "../utils/language.utils";
import { getLogger } from "../utils/log.utils";
import {
  type LocalDataWriteLease,
  withLocalDataWrite,
} from "../utils/local-data-write-gate";
import { createMutationQueue } from "../utils/mutation-queue";
import {
  getMyEffectiveUserId,
  getMyUser,
  getMyUserPreferences,
  LOCAL_USER_ID,
  setCurrentUser,
  setUserPreferences,
} from "../utils/user.utils";
import { showErrorSnackbar } from "./app.actions";
import { VOICE_ACTIVATION_DEFAULT_PREFERENCES } from "../utils/voice-activation.utils";

// Serializes profile mutations. `setMyUser` upserts the whole row, so two
// overlapping writes can clobber each other: whichever lands last wins, and a
// stale payload reverts every field the newer one changed. Each task reads the
// latest committed user when it actually runs, so its payload builds on the
// previous task's result rather than on a snapshot taken at call time.
export const { enqueue: enqueueUserMutation } = createMutationQueue();

// A rejected repository call can have committed before its response failed.
// Do not base the next whole-row update on an unverified profile in that case.
let userNeedsReconciliation = false;

export const markUserReconciled = (): void => {
  userNeedsReconciliation = false;
};

// Acquire or retain the local-data write lease before entering a mutation queue
// so blocked writes reject immediately and queued saves drain before a clear.
const enqueueLocalDataMutation = <T>(
  enqueue: <R>(task: () => Promise<R>) => Promise<R>,
  operation: (lease: LocalDataWriteLease) => Promise<T>,
  existingLease?: LocalDataWriteLease,
): Promise<T> =>
  withLocalDataWrite(
    (writeLease) => enqueue(() => operation(writeLease)),
    existingLease,
  );

const reconcileUser = async (lease: LocalDataWriteLease): Promise<void> => {
  const latest = await getUserRepo().getMyUser();
  if (!latest) throw new Error("Unable to reload the user profile.");
  produceAppState((draft) => setCurrentUser(draft, latest), lease);
  userNeedsReconciliation = false;
};

// A style pick writes the row synchronously, outside this queue, so the save
// reply or a reloaded row can hold an older selection than the live one. Keep
// the live pick so neither reply rewinds a choice made while the write ran.
const setSavedUserKeepingLiveSelection = (
  draft: AppState,
  saved: User,
  payload: User,
  preserveActiveToneIds: boolean,
): void => {
  const live = getMyUser(draft);
  if (!live || live.selectedToneId === payload.selectedToneId) {
    setCurrentUser(draft, saved);
    return;
  }
  // A failed write must not keep its optimistic activations, but the newer
  // selection has to stay usable, so recovery starts from the reloaded list.
  let activeToneIds = saved.activeToneIds;
  if (preserveActiveToneIds) {
    activeToneIds = live.activeToneIds ?? saved.activeToneIds;
  } else if (
    live.selectedToneId &&
    !(saved.activeToneIds ?? []).includes(live.selectedToneId)
  ) {
    activeToneIds = [...(saved.activeToneIds ?? []), live.selectedToneId];
  }
  setCurrentUser(draft, {
    ...saved,
    selectedToneId: live.selectedToneId,
    activeToneIds,
  });
};

const recoverUserAfterFailedWrite = async (
  existing: User,
  payload: User,
  lease: LocalDataWriteLease,
): Promise<void> => {
  const reloaded = await getUserRepo()
    .getMyUser()
    .catch((error: unknown) => {
      getLogger().error(`Failed to re-read user after a failed save: ${error}`);
      return null;
    });
  if (reloaded) {
    produceAppState(
      (draft) =>
        setSavedUserKeepingLiveSelection(draft, reloaded, payload, false),
      lease,
    );
    return;
  }
  userNeedsReconciliation = true;
  if (getMyUser(getAppState()) === payload) {
    produceAppState((draft) => setCurrentUser(draft, existing), lease);
  }
};

export const updateUser = (
  updateCallback: (user: User) => void,
  errorMessage: string,
  saveErrorMessage: string,
  existingLease?: LocalDataWriteLease,
  options: { requireUser?: boolean; showErrorToast?: boolean } = {},
): Promise<void> =>
  enqueueLocalDataMutation(
    enqueueUserMutation,
    async (lease) => {
      if (userNeedsReconciliation) {
        try {
          await reconcileUser(lease);
        } catch (error) {
          getLogger().error(`Failed to reconcile user before update: ${error}`);
          if (options.showErrorToast !== false)
            showErrorSnackbar(saveErrorMessage);
          throw error;
        }
      }
      const state = getAppState();
      const existing = getMyUser(state);
      if (!existing) {
        getLogger().warning(`updateUser: user not found (${errorMessage})`);
        if (options.showErrorToast !== false) showErrorSnackbar(errorMessage);
        if (options.requireUser) throw new Error(errorMessage);
        return;
      }

      const repo = getUserRepo();
      const payload: User = {
        ...existing,
        updatedAt: new Date().toISOString(),
      };

      updateCallback(payload);
      produceAppState((draft) => setCurrentUser(draft, payload), lease);

      try {
        getLogger().verbose(`Saving user (id=${payload.id})`);
        const saved = await repo.setMyUser(payload, lease);
        produceAppState(
          (draft) =>
            setSavedUserKeepingLiveSelection(draft, saved, payload, true),
          lease,
        );
        getLogger().verbose("User saved successfully");
      } catch (error) {
        getLogger().error(`Failed to update user: ${error}`);
        // A rejected write can have an uncertain outcome. Re-read if possible.
        // If that fails, withdraw our optimistic value only if it is still the
        // current object, and require a fresh read before the next profile edit.
        await recoverUserAfterFailedWrite(existing, payload, lease);
        if (options.showErrorToast !== false)
          showErrorSnackbar(saveErrorMessage);
        throw error;
      }
    },
    existingLease,
  );

export const createDefaultPreferences = (): UserPreferences => ({
  userId: LOCAL_USER_ID,
  transcriptionMode: null,
  transcriptionApiKeyId: null,
  transcriptionDevice: null,
  transcriptionModelSize: null,
  postProcessingMode: null,
  postProcessingApiKeyId: null,
  postProcessingOllamaUrl: null,
  postProcessingOllamaModel: null,
  activeToneId: null,
  gotStartedAt: null,
  gpuEnumerationEnabled: false,
  agentMode: null,
  agentModeApiKeyId: null,
  openclawGatewayUrl: null,
  openclawToken: null,
  lastSeenFeature: null,
  activeDictationLanguage: PRIMARY_LANGUAGE_SENTINEL,
  preferredMicrophone: null,
  ignoreUpdateDialog: false,
  incognitoModeEnabled: false,
  incognitoModeIncludeInStats: false,
  preserveAudioOnFailure: true,
  dictationLimitMinutes: DEFAULT_DICTATION_LIMIT_MINUTES,
  dictationPillVisibility: "while_active",
  pillResetMonitorStrategy: "current",
  pillPlacement: "bottom",
  updateChannel: "stable",

  alwaysRequestAdminOnStartup: false,
  startMinimized: false,
  spokenCommandsEnabled: true,
  realtimeOutputEnabled: false,
  remoteOutputEnabled: false,
  remoteTargetDeviceId: null,
  remoteReceiverPort: null,
  remoteReceiverAutoStart: false,
  dictationAudioDim: 1.0,
  pasteKeybind: null,
  menuBarIconHidden: false,
  insertionMethod: null,
  typingSpeedMs: null,
  handsFreeDelayMs: DEFAULT_HANDS_FREE_DELAY_MS,
  inDictationStyleSwitchingEnabled: false,
  pillLocateGestureModifier: "none",
  pillLoadingIndicator: "verbatim",
  pillBoundaryDeformation: true,
  hallucinationFilterEnabled: true,
  fastStyleShortDictationsEnabled: true,
  localStyleProfiles: "{}",
  reviewBeforeInsert: null,
  agentEnabledTools: null,
  agentMaxIterations: 20,
  agentPermissionTimeoutMs: 60_000,
  autoLearnDictionaryEnabled: true,
  autoLearnFromEditsEnabled: false,
  elevenLabsKeytermsEnabled: false,
  expansionFlags: "{}",
  // Opt-in: holding the device open keeps the OS microphone indicator lit, so
  // the default is the policy that shows nothing between dictations.
  keepMicrophoneReady: false,
  microphonePrerollSeconds: 0.5,
  // No linger: a second press inside a few seconds is not worth lighting the
  // microphone indicator after every recording for.
  microphoneLingerMs: 0,
  // Voice activation is opt-in and off until the user configures phrases and
  // turns it on in its own settings section.
  ...VOICE_ACTIVATION_DEFAULT_PREFERENCES,
});

// Serializes preference mutations so overlapping tool toggles or numeric edits
// cannot read a stale snapshot and clobber each other's change. Each task reads
// the latest committed preferences when it actually runs.
export const { enqueue: enqueuePrefsMutation } = createMutationQueue();
let preferencesNeedReconciliation = false;

export const markPreferencesReconciled = (): void => {
  preferencesNeedReconciliation = false;
};

const reconcilePreferences = async (
  lease: LocalDataWriteLease,
): Promise<void> => {
  const latest = await getUserPreferencesRepo().getUserPreferences();
  produceAppState((draft) => {
    // A recovery is not a reload: it runs after a failed save, against a row
    // that can be behind a profile whose own save is still queued. Clearing a
    // stale assignment here would delete the style that queued save is about
    // to store.
    setUserPreferences(draft, latest ?? createDefaultPreferences(), {
      clearStaleAssignments: false,
    });
  }, lease);
  preferencesNeedReconciliation = false;
};

type UpdateUserPreferencesOptions = {
  /** Set false when the caller presents the failure inline. */
  showErrorToast?: boolean;
  /** Reuse a write lease the caller already holds instead of taking one. */
  existingLease?: LocalDataWriteLease;
};

const reportPreferenceFailure = (
  message: string,
  showErrorToast: boolean,
): void => {
  if (showErrorToast) {
    showErrorSnackbar(message);
  }
};

/** Re-read after an uncertain failure or a rejected recovery, once per queue. */
const ensurePreferencesFresh = async (
  lease: LocalDataWriteLease,
  saveErrorMessage: string,
  showErrorToast: boolean,
): Promise<void> => {
  if (!preferencesNeedReconciliation) return;
  try {
    await reconcilePreferences(lease);
  } catch (error) {
    getLogger().error(
      `Failed to reconcile preferences before update: ${error}`,
    );
    reportPreferenceFailure(saveErrorMessage, showErrorToast);
    throw error;
  }
};

const loadPreferencesForUpdate = async (
  saveErrorMessage: string,
  showErrorToast: boolean,
): Promise<UserPreferences> => {
  let existing = getMyUserPreferences(getAppState());
  if (!existing) {
    try {
      existing = await getUserPreferencesRepo().getUserPreferences();
    } catch (error) {
      getLogger().error(
        `Failed to load existing preferences before update: ${error}`,
      );
      reportPreferenceFailure(saveErrorMessage, showErrorToast);
      throw error;
    }
  }
  return existing ?? createDefaultPreferences();
};

const persistUserPreferences = async (
  payload: UserPreferences,
  lease: LocalDataWriteLease,
  saveErrorMessage: string,
  showErrorToast: boolean,
): Promise<void> => {
  try {
    getLogger().verbose(`Saving user preferences (userId=${payload.userId})`);
    const saved = await getUserPreferencesRepo().setUserPreferences(
      payload,
      lease,
    );
    produceAppState((draft) => {
      // The response echoes the payload this session built, so it cannot
      // discover a style removed elsewhere. An assignment is only cleared by
      // the reload paths and by the delete action's committed write, because a
      // save that started before a profile edit would otherwise clear the
      // assignment the edit still owns.
      setUserPreferences(draft, saved, { clearStaleAssignments: false });
    }, lease);
    getLogger().verbose("User preferences saved successfully");
  } catch (error) {
    getLogger().error(`Failed to update user preferences: ${error}`);
    preferencesNeedReconciliation = true;
    try {
      await reconcilePreferences(lease);
    } catch (recoveryError) {
      getLogger().error(
        `Failed to re-read preferences after a failed save: ${recoveryError}`,
      );
    }
    reportPreferenceFailure(saveErrorMessage, showErrorToast);
    throw error;
  }
};

export const updateUserPreferences = (
  updateCallback: (preferences: UserPreferences) => void | false,
  saveErrorMessage = getIntl().formatMessage({
    defaultMessage: "Failed to save AI preferences. Please try again.",
  }),
  options: UpdateUserPreferencesOptions = {},
): Promise<void> =>
  enqueueLocalDataMutation(
    enqueuePrefsMutation,
    async (lease) => {
      const showErrorToast = options.showErrorToast !== false;
      await ensurePreferencesFresh(lease, saveErrorMessage, showErrorToast);
      const myUserId = getMyEffectiveUserId(getAppState());
      const safeExisting = await loadPreferencesForUpdate(
        saveErrorMessage,
        showErrorToast,
      );
      // The mutation runs when this task reaches the front of the queue, so it
      // always derives from the most recently committed preferences.
      const payload: UserPreferences = { ...safeExisting, userId: myUserId };
      if (updateCallback(payload) === false) return;
      await persistUserPreferences(
        payload,
        lease,
        saveErrorMessage,
        showErrorToast,
      );
    },
    options.existingLease,
  );
