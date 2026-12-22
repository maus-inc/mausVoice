import { Hotkey, User, UserPreferences } from "@maus-inc/types";
import type { IntlShape } from "react-intl";
import { detectLocale } from "../i18n/intl";
import { getHotkeyRepo, getUserPreferencesRepo, getUserRepo } from "../repos";
import {
  applyOnboardingNameDraft,
  createOnboardingNameDraft,
  INITIAL_ONBOARDING_STATE,
  isOnboardingNameDraftOwnedByAuth,
  type OnboardingDictationOutcome,
  OnboardingPageKey,
  OnboardingState,
  resolveOnboardingName,
} from "../state/onboarding.state";
import { getAppState, produceAppState } from "../store";
import { CURRENT_COHORT } from "../utils/analytics.utils";
import { upsertHotkey } from "../utils/app.utils";
import { DEFAULT_DICTATION_LIMIT_MINUTES } from "../utils/dictation-limit.utils";
import { DEFAULT_HANDS_FREE_DELAY_MS } from "../utils/hands-free-delay.utils";
import {
  beginOnboardingHotkeyWrite,
  enqueueHotkeyWrite,
  finishOnboardingHotkeyWrite,
  markOnboardingSyncNeeded,
  markOptimisticHotkeyWrite,
  onboardingHotkeyRevision,
  onboardingSavedHotkey,
  setOnboardingSavedHotkey,
  takeOnboardingSyncNeeded,
} from "../utils/hotkey-write-queue";
import { createId } from "../utils/id.utils";
import {
  DICTATE_HOTKEY,
  syncHotkeyCombosToNative,
} from "../utils/keyboard.utils";
import { PRIMARY_LANGUAGE_SENTINEL } from "../utils/language.utils";
import { DEFAULT_MICROPHONE_PREROLL_SECONDS } from "../utils/microphone-readiness.utils";
import {
  EMAIL_TONE_ID,
  POLISHED_TONE_ID,
  VERBATIM_TONE_ID,
} from "../utils/tone.utils";
import {
  GenerativePrefs,
  getAgentModePrefs,
  getGenerativePrefs,
  getMyEffectiveUserId,
  getMyUser,
  getTranscriptionPrefs,
  setCurrentUser,
  setUserPreferences,
} from "../utils/user.utils";
import type { TranscriptionPrefs } from "../types/transcription-prefs.types";
import { showErrorSnackbar } from "./app.actions";
import { clearLocalStorageValue } from "./local-storage.actions";
import { refreshMember } from "./member.actions";
import { setAutoLaunchEnabled } from "./settings.actions";
import {
  trackButtonClick,
  trackOnboardingOutcome,
  type OnboardingOutcome,
} from "../utils/analytics.utils";
import { isMacOS } from "../utils/env.utils";
import { isPermissionAuthorized } from "../utils/permission.utils";
import {
  beginLocalDataWrite,
  type LocalDataWriteLease,
} from "../utils/local-data-write-gate";
import { VOICE_ACTIVATION_DEFAULT_PREFERENCES } from "../utils/voice-activation.utils";

export const CURRENT_ONBOARDING_FLOW_VERSION = 4;

export const recordOnboardingDictationOutcome = (
  outcome: Omit<OnboardingDictationOutcome, "seq">,
): void => {
  produceAppState((draft) => {
    draft.onboarding.dictationOutcomeSeq += 1;
    draft.onboarding.lastDictationOutcome = {
      seq: draft.onboarding.dictationOutcomeSeq,
      ...outcome,
    };
  });
};

const rollbackHotkey = (
  value: Hotkey,
  revision: number | undefined,
  lease: LocalDataWriteLease,
): boolean => {
  if (revision !== onboardingHotkeyRevision(value.id)) return false;
  let rolledBack = false;
  produceAppState((draft) => {
    const current = draft.hotkeyById[value.id];
    if (
      current?.actionName !== value.actionName ||
      current.keys.length !== value.keys.length ||
      !current.keys.every((key, index) => key === value.keys[index])
    )
      return;
    rolledBack = true;
    const saved = onboardingSavedHotkey(value.id);
    if (saved) draft.hotkeyById[value.id] = saved;
    else {
      Reflect.deleteProperty(draft.hotkeyById, value.id);
      draft.settings.hotkeyIds = draft.settings.hotkeyIds.filter(
        (id) => id !== value.id,
      );
    }
  }, lease);
  return rolledBack;
};

export const saveCapturedHotkey = (
  keys: string[],
  primaryHotkey: Hotkey | undefined,
  intl: IntlShape,
): void => {
  const releaseWrite = beginLocalDataWrite();
  if (!releaseWrite) {
    showErrorSnackbar(
      intl.formatMessage({
        defaultMessage: "Failed to save hotkey. Please try again.",
      }),
    );
    return;
  }
  const newValue: Hotkey = {
    id: primaryHotkey?.id ?? createId(),
    actionName: DICTATE_HOTKEY,
    keys,
  };

  beginOnboardingHotkeyWrite(newValue.id, primaryHotkey);
  markOptimisticHotkeyWrite(newValue.actionName, newValue.id);
  const revision = onboardingHotkeyRevision(newValue.id);
  produceAppState((draft) => upsertHotkey(draft, newValue), releaseWrite.lease);
  enqueueHotkeyWrite(async () => {
    try {
      try {
        await getHotkeyRepo().saveHotkey(newValue, releaseWrite.lease);
        setOnboardingSavedHotkey(newValue.id, newValue);
        markOnboardingSyncNeeded();
      } catch (error) {
        console.error("Failed to save hotkey", error);
        if (rollbackHotkey(newValue, revision, releaseWrite.lease))
          markOnboardingSyncNeeded();
        showErrorSnackbar(
          intl.formatMessage({
            defaultMessage: "Failed to save hotkey. Please try again.",
          }),
        );
      } finally {
        finishOnboardingHotkeyWrite(newValue.id);
      }
      if (takeOnboardingSyncNeeded()) {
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
      }
    } finally {
      releaseWrite();
    }
  }).catch((error) => console.error("Unexpected hotkey write failure", error));
};

export const clearOnboardingDictationOutcome = (): void => {
  produceAppState((draft) => {
    draft.onboarding.lastDictationOutcome = null;
  });
};

const postPermissionsPage = (): OnboardingPageKey =>
  isMacOS() ? "micPerms" : "keybindings";

const stepEnteredAt = new Map<OnboardingPageKey, number>();

export const markOnboardingStepEntered = (page: OnboardingPageKey): void => {
  stepEnteredAt.set(page, Date.now());
};

const recordStepOutcome = (
  page: OnboardingPageKey,
  outcome: OnboardingOutcome,
): void => {
  const startedAt = stepEnteredAt.get(page);
  trackOnboardingOutcome(
    page,
    outcome,
    startedAt !== undefined ? Date.now() - startedAt : undefined,
  );
  stepEnteredAt.delete(page);
};

/**
 * Pages cut from the v3 first run. Anyone resuming onto one (persisted
 * progress from an older flow) lands on the nearest kept page instead of
 * a blank screen. Migrations never replay completed permission steps.
 */
const nearestKeptPage = (page: OnboardingPageKey): OnboardingPageKey => {
  switch (page) {
    case "chooseLlm":
    case "referralSource":
      return postPermissionsPage();
    case "userDetails":
      return "chooseTranscription";
    case "unlockedPro":
      return "tutorial";
    default:
      return page;
  }
};

export const ensureOnboardingFlow = (): void => {
  const state = getAppState();
  if (state.local.onboardingFlowVersion >= CURRENT_ONBOARDING_FLOW_VERSION) {
    return;
  }
  produceAppState((draft) => {
    draft.onboarding.currentPage = nearestKeptPage(
      draft.onboarding.currentPage,
    );
    draft.onboarding.history = draft.onboarding.history.map(nearestKeptPage);
    if (draft.local.onboardingResumePage) {
      draft.local.onboardingResumePage = nearestKeptPage(
        draft.local.onboardingResumePage,
      );
    }
    draft.local.onboardingFlowVersion = CURRENT_ONBOARDING_FLOW_VERSION;
  });
};

export const markPrerequisite = (id: string): void => {
  produceAppState((draft) => {
    if (!draft.local.completedPrerequisites.includes(id)) {
      draft.local.completedPrerequisites.push(id);
    }
  });
};

export const dismissTip = (id: string): void => {
  trackButtonClick("tip_dismiss", { tipId: id });
  produceAppState((draft) => {
    if (!draft.local.dismissedTipIds.includes(id)) {
      draft.local.dismissedTipIds.push(id);
    }
  });
};

export const resetTip = (id: string): void => {
  trackButtonClick("tip_show_again", { tipId: id });
  produceAppState((draft) => {
    draft.local.dismissedTipIds = draft.local.dismissedTipIds.filter(
      (tipId) => tipId !== id,
    );
  });
};

const hasStaleOnboardingAccountState = (onboarding: OnboardingState): boolean =>
  onboarding.name.trim() !== "" ||
  onboarding.firstName.trim() !== "" ||
  onboarding.lastName.trim() !== "" ||
  onboarding.title.trim() !== "" ||
  onboarding.company.trim() !== "" ||
  onboarding.referralSource.trim() !== "" ||
  onboarding.preferredMicrophone !== null;

const needsFreshOnboardingSession = (
  state: ReturnType<typeof getAppState>,
): boolean => {
  if (state.auth === null) return false;
  const hasForeignNameDraft =
    state.local.onboardingNameDraftUserId !== null &&
    !isOnboardingNameDraftOwnedByAuth(
      state.local.onboardingNameDraftUserId,
      state.auth.uid,
    );
  const hasForeignSession =
    state.local.onboardingSessionUserId !== null &&
    state.local.onboardingSessionUserId !== state.auth.uid;
  const hasUnownedCompletedSession =
    state.local.onboardingSessionUserId === null &&
    state.local.onboardingResumePage === null &&
    state.local.onboardingNameDraft === "" &&
    hasStaleOnboardingAccountState(state.onboarding);
  return hasForeignNameDraft || hasForeignSession || hasUnownedCompletedSession;
};

const resetOnboardingToSignIn = (existingName: string): void => {
  produceAppState((draft) => {
    Object.assign(draft.onboarding, INITIAL_ONBOARDING_STATE);
    applyOnboardingNameDraft(
      draft.onboarding,
      createOnboardingNameDraft(existingName),
    );
    draft.onboarding.currentPage = "signIn";
    draft.onboarding.isResuming = false;
    draft.local.onboardingResumePage = null;
    draft.local.onboardingNameDraft = existingName;
    draft.local.onboardingNameDraftUserId = draft.auth?.uid ?? null;
    draft.local.onboardingSessionUserId = draft.auth?.uid ?? null;
  });
};

const clearResumeTarget = (): void => {
  produceAppState((draft) => {
    draft.onboarding.currentPage = "signIn";
    draft.onboarding.isResuming = false;
    draft.local.onboardingResumePage = null;
    draft.local.onboardingNameDraft = "";
    draft.local.onboardingNameDraftUserId = null;
    draft.local.onboardingSessionUserId = null;
  });
};

const restoreResumedPage = (
  state: ReturnType<typeof getAppState>,
  resume: NonNullable<
    ReturnType<typeof getAppState>["local"]["onboardingResumePage"]
  >,
): void => {
  const resumeName =
    state.local.onboardingNameDraft || getMyUser(state)?.name || "";
  if (state.auth && resume !== "signIn" && !resumeName) {
    clearResumeTarget();
    return;
  }
  // Restoring persisted state is not completing the initial sign-in step.
  // Keep the empty navigation stack rather than inventing a back target.
  produceAppState((draft) => {
    applyOnboardingNameDraft(
      draft.onboarding,
      createOnboardingNameDraft(resumeName),
    );
    draft.onboarding.currentPage = nearestKeptPage(resume);
    draft.onboarding.isResuming = true;
    draft.local.onboardingResumePage = draft.onboarding.currentPage;
    draft.local.onboardingNameDraft = resumeName;
    if (draft.auth?.uid) {
      draft.local.onboardingNameDraftUserId = draft.auth.uid;
      draft.local.onboardingSessionUserId = draft.auth.uid;
    }
  });
};

export const resumeOnboardingPage = (): void => {
  const state = getAppState();
  if (state.auth && !state.initialized) return;
  if (needsFreshOnboardingSession(state)) {
    resetOnboardingToSignIn(getMyUser(state)?.name.trim() ?? "");
    return;
  }
  const resume = state.local.onboardingResumePage;
  if (
    !resume ||
    resume === state.onboarding.currentPage ||
    state.onboarding.history.length > 0
  ) {
    return;
  }
  restoreResumedPage(state, resume);
};

/** Skip already-granted permission pages only while restoring a saved flow. */
export const advanceResumedPermissionPage = (
  page: "micPerms" | "a11yPerms",
): void => {
  const state = getAppState();
  const permission = page === "micPerms" ? "microphone" : "accessibility";
  if (
    !state.onboarding.isResuming ||
    state.onboarding.currentPage !== page ||
    !isPermissionAuthorized(state.permissions[permission]?.state)
  )
    return;
  const next = page === "micPerms" && isMacOS() ? "a11yPerms" : "keybindings";
  produceAppState((draft) => {
    if (!draft.local.completedPrerequisites.includes(permission)) {
      draft.local.completedPrerequisites.push(permission);
    }
    draft.onboarding.currentPage = next;
    draft.local.onboardingResumePage = next;
  });
};

const navigateToOnboardingPage = (
  onboarding: OnboardingState,
  nextPage: OnboardingPageKey,
) => {
  if (onboarding.currentPage === nextPage) {
    return;
  }

  onboarding.history.push(onboarding.currentPage);
  onboarding.currentPage = nextPage;
};

export const goBackOnboardingPage = ({
  isKeyboard = false,
}: { isKeyboard?: boolean } = {}) => {
  const leaving = getAppState().onboarding.currentPage;
  produceAppState((draft) => {
    draft.onboarding.isResuming = false;
    draft.onboarding.lastNavigationWasKeyboard = isKeyboard;
    const previousPage = draft.onboarding.history.pop();
    if (previousPage) {
      draft.onboarding.currentPage = previousPage;
      draft.local.onboardingResumePage = previousPage;
    }
  });
  if (leaving !== getAppState().onboarding.currentPage) {
    recordStepOutcome(leaving, "back");
  }
};

export const goToOnboardingPage = (
  nextPage: OnboardingPageKey,
  outcome: Extract<OnboardingOutcome, "complete" | "skip"> = "complete",
  { isKeyboard = false }: { isKeyboard?: boolean } = {},
) => {
  const leaving = getAppState().onboarding.currentPage;
  produceAppState((draft) => {
    draft.onboarding.isResuming = false;
    draft.onboarding.lastNavigationWasKeyboard = isKeyboard;
    navigateToOnboardingPage(draft.onboarding, nextPage);
    draft.local.onboardingResumePage = draft.onboarding.currentPage;
  });
  if (leaving !== nextPage) {
    recordStepOutcome(leaving, outcome);
  }
};

export const goBackToOnboardingStep = (
  targetPage: OnboardingPageKey,
  { isKeyboard = false }: { isKeyboard?: boolean } = {},
) => {
  const state = getAppState();
  const leaving = state.onboarding.currentPage;
  if (leaving === targetPage) {
    return;
  }
  const idx = state.onboarding.history.lastIndexOf(targetPage);
  produceAppState((draft) => {
    draft.onboarding.isResuming = false;
    draft.onboarding.lastNavigationWasKeyboard = isKeyboard;
    if (idx !== -1) {
      draft.onboarding.history = draft.onboarding.history.slice(0, idx);
    }
    draft.onboarding.currentPage = targetPage;
    draft.local.onboardingResumePage = targetPage;
  });
  recordStepOutcome(leaving, "back");
};

export const resetOnboarding = () => {
  produceAppState((draft) => {
    Object.assign(draft.onboarding, INITIAL_ONBOARDING_STATE);
    draft.local.onboardingNameDraft = "";
    draft.local.onboardingNameDraftUserId = null;
    draft.local.onboardingSessionUserId = null;
  });
};

export const setDidSignUpWithAccount = (didSignUp: boolean) => {
  produceAppState((draft) => {
    draft.onboarding.didSignUpWithAccount = didSignUp;
  });
};

export const setOnboardingPreferredMicrophone = (microphone: string | null) => {
  produceAppState((draft) => {
    draft.onboarding.preferredMicrophone = microphone;
  });
};

const getOptionalText = (value: string | null | undefined): string | null =>
  value?.trim() || null;

const createOnboardingPreferences = (
  userId: string,
  preferredMicrophone: string | null,
  transcriptionPreference: TranscriptionPrefs,
  postProcessingPreference: GenerativePrefs,
  agentModePreference: ReturnType<typeof getAgentModePrefs>,
): UserPreferences => ({
  updateChannel: "stable",
  gpuEnumerationEnabled:
    transcriptionPreference.mode === "local"
      ? transcriptionPreference.gpuEnumerationEnabled
      : false,
  userId,
  transcriptionMode: transcriptionPreference.mode,
  transcriptionApiKeyId:
    transcriptionPreference.mode === "api"
      ? transcriptionPreference.apiKeyId
      : null,
  transcriptionDevice:
    transcriptionPreference.mode === "local"
      ? transcriptionPreference.transcriptionDevice
      : null,
  transcriptionModelSize:
    transcriptionPreference.mode === "local"
      ? transcriptionPreference.transcriptionModelSize
      : null,
  postProcessingMode: postProcessingPreference.mode,
  postProcessingApiKeyId:
    postProcessingPreference.mode === "api"
      ? postProcessingPreference.apiKeyId
      : null,
  postProcessingOllamaUrl: null,
  postProcessingOllamaModel: null,
  activeToneId: null,
  gotStartedAt: null,
  agentMode: agentModePreference.mode,
  agentModeApiKeyId:
    agentModePreference.mode === "api" ? agentModePreference.apiKeyId : null,
  openclawGatewayUrl:
    agentModePreference.mode === "openclaw"
      ? agentModePreference.gatewayUrl
      : null,
  openclawToken:
    agentModePreference.mode === "openclaw" ? agentModePreference.token : null,
  lastSeenFeature: null,
  activeDictationLanguage: PRIMARY_LANGUAGE_SENTINEL,
  preferredMicrophone,
  // Onboarding never turns the hold on: it costs a microphone indicator the
  // user has not been asked about yet. The dialog that offers it is where it
  // gets enabled, and the pre-roll starts at its default so a later toggle has
  // a real value to use.
  keepMicrophoneReady: false,
  microphonePrerollSeconds: DEFAULT_MICROPHONE_PREROLL_SECONDS,
  // No post-recording window either: it costs the microphone indicator for a
  // few seconds after every dictation, which is a trade the user has to choose.
  microphoneLingerMs: 0,
  // Voice activation is opt-in and off until the user configures phrases and
  // turns it on in its own settings section.
  ...VOICE_ACTIVATION_DEFAULT_PREFERENCES,
  ignoreUpdateDialog: false,
  incognitoModeEnabled: false,
  incognitoModeIncludeInStats: false,
  preserveAudioOnFailure: true,
  dictationLimitMinutes: DEFAULT_DICTATION_LIMIT_MINUTES,
  dictationPillVisibility: "persistent",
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
  pillResetMonitorStrategy: "current",
  pillPlacement: "bottom",
  alwaysRequestAdminOnStartup: false,
  startMinimized: false,
  handsFreeDelayMs: DEFAULT_HANDS_FREE_DELAY_MS,
  inDictationStyleSwitchingEnabled: false,
  pillLocateGestureModifier: "none",
  pillLoadingIndicator: "verbatim",
  hallucinationFilterEnabled: true,
  fastStyleShortDictationsEnabled: true,
  localStyleProfiles: "{}",
  reviewBeforeInsert: null,
  agentEnabledTools: null,
  agentMaxIterations: 20,
  agentPermissionTimeoutMs: 60_000,
  spokenCommandsEnabled: true,
  autoLearnDictionaryEnabled: true,
  autoLearnFromEditsEnabled: false,
  elevenLabsKeytermsEnabled: false,
  expansionFlags: "{}",
});

/**
 * A stale-session bail that also clears the submitting flag.
 *
 * `submitting` is raised once on entry and cleared on the success and error paths, so any early
 * return that skips both leaves the onboarding UI stuck in its submitting state with no way out
 * but a reload. Only the first guard did this; the three that follow it returned bare `null`, so
 * an account handoff during either `await` stranded the flag.
 *
 * The flag is global rather than per-session, so clearing it on a stale bail could in principle
 * clear a newer session's own in-flight submission. That trade is already made by the guard this
 * replaces, and leaving the flag stuck is the certain failure while the race is a narrow one.
 */
const bailOnStaleSession = (lease?: LocalDataWriteLease): null => {
  produceAppState((draft) => {
    draft.onboarding.submitting = false;
  }, lease);
  return null;
};

const resolveValidOnboardingName = (
  state: ReturnType<typeof getAppState>,
): string | null => {
  if (state.auth && !state.initialized) return null;
  const trimmedName = resolveOnboardingName(
    state.onboarding,
    state.local.onboardingNameDraft,
  );
  if (!state.auth) return trimmedName;
  const owned = isOnboardingNameDraftOwnedByAuth(
    state.local.onboardingNameDraftUserId,
    state.auth.uid,
  );
  if (!owned || !state.onboarding.firstName.trim() || !trimmedName) {
    // Defensive: Continue is disabled when firstName is empty, so return silently
    // rather than surfacing an unlocalized message from this action module.
    return null;
  }
  return trimmedName;
};

const syncDraftOnboardingName = (
  draft: ReturnType<typeof getAppState>,
  name: string,
  submitting: boolean,
) => {
  draft.onboarding.submitting = submitting;
  draft.onboarding.name = name;
  draft.local.onboardingNameDraft = name;
  if (draft.auth?.uid) {
    draft.local.onboardingNameDraftUserId = draft.auth.uid;
    draft.local.onboardingSessionUserId = draft.auth.uid;
  }
};

const stripUndefinedFields = <T extends Record<string, unknown>>(
  obj: T | null | undefined,
): Partial<T> => {
  if (!obj) return {};
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
};

const createDefaultUserFields = (userId: string, now: string) => ({
  id: userId,
  createdAt: now,
  updatedAt: now,
  bio: null as string | null,
  onboarded: false,
  onboardedAt: null as string | null,
  timezone: null as string | null,
  preferredMicrophone: null as string | null,
  preferredLanguage: detectLocale(),
  wordsThisMonth: 0,
  wordsThisMonthMonth: null as string | null,
  wordsTotal: 0,
  playInteractionChime: true,
  hasFinishedTutorial: false,
  hasMigratedPreferredMicrophone: true,
  cohort: CURRENT_COHORT,
  stylingMode: "manual" as const,
  activeToneIds: [POLISHED_TONE_ID, EMAIL_TONE_ID, VERBATIM_TONE_ID],
  selectedToneId: POLISHED_TONE_ID,
});

const buildOnboardingUserPayload = (
  currentState: ReturnType<typeof getAppState>,
  userId: string,
  existingUser: User | null | undefined,
  trimmedName: string,
  now: string,
): User => {
  const onboarding = currentState.onboarding;
  const base = createDefaultUserFields(userId, now);
  const merged = {
    ...base,
    ...stripUndefinedFields(existingUser as Record<string, unknown> | null),
  };
  return {
    ...merged,
    id: userId,
    updatedAt: now,
    name: trimmedName,
    title: getOptionalText(onboarding.title),
    company: getOptionalText(onboarding.company),
    hasMigratedPreferredMicrophone: true,
    preferredLanguage: merged.preferredLanguage ?? detectLocale(),
    referralSource:
      onboarding.referralSource || existingUser?.referralSource || null,
  } as User;
};

export const submitOnboarding = async () => {
  const state = getAppState();
  const trimmedName = resolveValidOnboardingName(state);
  if (trimmedName === null) return null;
  const initiatingAuthSessionNonce = state.authSessionNonce;

  const write = beginLocalDataWrite();
  if (!write) return null;
  const { lease } = write;

  try {
    produceAppState((draft) => {
      syncDraftOnboardingName(draft, trimmedName, true);
    }, lease);

    // Re-read state immediately before issuing writes so a stale completion
    // from session A cannot write into account B's record after an auth handoff.
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return bailOnStaleSession(lease);
    }
    const currentState = getAppState();
    const userId = getMyEffectiveUserId(currentState);
    const user = buildOnboardingUserPayload(
      currentState,
      userId,
      getMyUser(currentState),
      trimmedName,
      new Date().toISOString(),
    );
    const preferences = createOnboardingPreferences(
      userId,
      getOptionalText(currentState.onboarding.preferredMicrophone),
      getTranscriptionPrefs(currentState),
      getGenerativePrefs(currentState),
      getAgentModePrefs(currentState),
    );

    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return bailOnStaleSession(lease);
    }
    const [savedUser, savedPreferences] = await Promise.all([
      getUserRepo().setMyUser(user, lease),
      getUserPreferencesRepo().setUserPreferences(preferences, lease),
    ]);
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return bailOnStaleSession(lease);
    }
    produceAppState((draft) => {
      setCurrentUser(draft, savedUser);
      setUserPreferences(draft, savedPreferences);
      syncDraftOnboardingName(draft, savedUser.name, false);
    }, lease);

    await refreshMember(lease);
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return null;
    }
    return savedUser;
  } catch (err) {
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return bailOnStaleSession(lease);
    }
    produceAppState((draft) => {
      draft.onboarding.submitting = false;
    }, lease);
    showErrorSnackbar(err);
    return null;
  } finally {
    write();
  }
};

export type FinishOnboardingOptions = {
  tutorialOutcome?: "completed" | "skipped";
};

export const finishOnboarding = async (
  options: FinishOnboardingOptions = {},
) => {
  const { tutorialOutcome = "completed" } = options;
  const state = getAppState();
  if (state.auth && !state.initialized) return null;
  const initiatingAuthSessionNonce = state.authSessionNonce;
  const existingUser = getMyUser(state);
  if (!existingUser) {
    // Called before the post-auth init has hydrated the user row for this
    // session; bail out silently. The init path will re-run onboarding once
    // the new user loads.
    return null;
  }

  const write = beginLocalDataWrite();
  if (!write) return null;
  const { lease } = write;

  try {
    clearLocalStorageValue("mausvoice:checklist-writing-style", lease);
    clearLocalStorageValue("mausvoice:checklist-dictionary", lease);
    clearLocalStorageValue("mausvoice:checklist-dismissed", lease);

    const repo = getUserRepo();
    const now = new Date().toISOString();

    // Re-read state before writing so an auth handoff mid-await can't
    // clobber the wrong account's record.
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return null;
    }
    const currentUser = getMyUser(getAppState());
    if (!currentUser) return null;

    const updatedUser: User = {
      ...currentUser,
      updatedAt: now,
      onboarded: true,
      onboardedAt: now,
      hasFinishedTutorial: tutorialOutcome === "completed",
    };

    const savedUser = await repo.setMyUser(updatedUser, lease);
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return null;
    }
    produceAppState((draft) => {
      setCurrentUser(draft, savedUser);
      draft.onboarding.lastDictationOutcome = null;
      draft.onboarding.dictationOverrideEnabled = false;
      draft.local.onboardingResumePage = null;
      draft.local.onboardingNameDraft = "";
      draft.local.onboardingNameDraftUserId = null;
      draft.local.onboardingSessionUserId = null;
      draft.local.onboardingFlowVersion = CURRENT_ONBOARDING_FLOW_VERSION;
    }, lease);

    try {
      await setAutoLaunchEnabled(true, lease);
    } catch (autoLaunchError) {
      // Autostart is best-effort once onboarding completion is already saved.
      console.warn(
        "Could not enable launch at login after onboarding:",
        autoLaunchError,
      );
    }
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return null;
    }

    return savedUser;
  } catch (err) {
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return null;
    }
    showErrorSnackbar(err);
    return null;
  } finally {
    write();
  }
};
