import { User, UserPreferences } from "@maus-inc/types";
import { detectLocale } from "../i18n/intl";
import { getUserPreferencesRepo, getUserRepo } from "../repos";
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
import { DEFAULT_DICTATION_LIMIT_MINUTES } from "../utils/dictation-limit.utils";
import { DEFAULT_HANDS_FREE_DELAY_MS } from "../utils/hands-free-delay.utils";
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

let dictationOutcomeSeq = 0;

export const recordOnboardingDictationOutcome = (
  outcome: Omit<OnboardingDictationOutcome, "seq">,
): void => {
  dictationOutcomeSeq += 1;
  const seq = dictationOutcomeSeq;
  produceAppState((draft) => {
    draft.onboarding.lastDictationOutcome = { seq, ...outcome };
  });
};

export const clearOnboardingDictationOutcome = (): void => {
  produceAppState((draft) => {
    draft.onboarding.lastDictationOutcome = null;
  });
};

export const postPermissionsPage = (): OnboardingPageKey =>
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

export const goBackOnboardingPage = () => {
  const leaving = getAppState().onboarding.currentPage;
  produceAppState((draft) => {
    draft.onboarding.isResuming = false;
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
) => {
  const leaving = getAppState().onboarding.currentPage;
  produceAppState((draft) => {
    draft.onboarding.isResuming = false;
    navigateToOnboardingPage(draft.onboarding, nextPage);
    draft.local.onboardingResumePage = draft.onboarding.currentPage;
  });
  if (leaving !== nextPage) {
    recordStepOutcome(leaving, outcome);
  }
};

export const goBackToOnboardingStep = (targetPage: OnboardingPageKey) => {
  const state = getAppState();
  const leaving = state.onboarding.currentPage;
  if (leaving === targetPage) {
    return;
  }
  const idx = state.onboarding.history.lastIndexOf(targetPage);
  produceAppState((draft) => {
    draft.onboarding.isResuming = false;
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

export const submitOnboarding = async () => {
  const state = getAppState();
  if (state.auth && !state.initialized) return null;
  const initiatingAuthSessionNonce = state.authSessionNonce;
  const trimmedName = resolveOnboardingName(
    state.onboarding,
    state.local.onboardingNameDraft,
  );
  const nameDraftBelongsToUser =
    !state.auth ||
    isOnboardingNameDraftOwnedByAuth(
      state.local.onboardingNameDraftUserId,
      state.auth.uid,
    );
  if (
    state.auth &&
    (!nameDraftBelongsToUser ||
      !state.onboarding.firstName.trim() ||
      !trimmedName)
  ) {
    // Defensive: the Continue button is already disabled when firstName is
    // empty, so return silently instead of surfacing an unlocalized message
    // (this action module cannot import react-intl).
    return null;
  }

  const write = beginLocalDataWrite();
  if (!write) return null;
  const { lease } = write;

  try {
    produceAppState((draft) => {
      draft.onboarding.submitting = true;
      draft.onboarding.name = trimmedName;
      draft.local.onboardingNameDraft = trimmedName;
      if (draft.auth?.uid) {
        draft.local.onboardingNameDraftUserId = draft.auth.uid;
        draft.local.onboardingSessionUserId = draft.auth.uid;
      }
    }, lease);

    const repo = getUserRepo();
    const preferencesRepo = getUserPreferencesRepo();
    const now = new Date().toISOString();

    // Re-read state immediately before issuing writes so a stale completion
    // from session A cannot write into account B's record after an auth
    // handoff — even one that cycles A→B→A. userId and the User/Preferences
    // payloads are derived from live state, not the entry snapshot.
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return bailOnStaleSession(lease);
    }
    const currentState = getAppState();
    const userId = getMyEffectiveUserId(currentState);
    const existingUser = getMyUser(currentState);

    const user: User = {
      id: userId,
      createdAt: existingUser?.createdAt ?? now,
      updatedAt: now,
      name: trimmedName,
      title: getOptionalText(currentState.onboarding.title),
      company: getOptionalText(currentState.onboarding.company),
      bio: existingUser?.bio ?? null,
      onboarded: existingUser?.onboarded ?? false,
      onboardedAt: existingUser?.onboardedAt ?? null,
      timezone: existingUser?.timezone ?? null,
      preferredMicrophone: existingUser?.preferredMicrophone ?? null,
      preferredLanguage: existingUser?.preferredLanguage ?? detectLocale(),
      wordsThisMonth: existingUser?.wordsThisMonth ?? 0,
      wordsThisMonthMonth: existingUser?.wordsThisMonthMonth ?? null,
      wordsTotal: existingUser?.wordsTotal ?? 0,
      playInteractionChime: existingUser?.playInteractionChime ?? true,
      interactionFeedbackVolume: existingUser?.interactionFeedbackVolume,
      hasFinishedTutorial: existingUser?.hasFinishedTutorial ?? false,
      hasMigratedPreferredMicrophone: true,
      cohort: existingUser?.cohort ?? CURRENT_COHORT,
      stylingMode: existingUser?.stylingMode ?? "manual",
      activeToneIds: existingUser?.activeToneIds ?? [
        POLISHED_TONE_ID,
        EMAIL_TONE_ID,
        VERBATIM_TONE_ID,
      ],
      selectedToneId: existingUser?.selectedToneId ?? POLISHED_TONE_ID,
      streak: existingUser?.streak,
      streakRecordedAt: existingUser?.streakRecordedAt,
      referralSource:
        currentState.onboarding.referralSource ||
        existingUser?.referralSource ||
        null,
    };

    const preferences = createOnboardingPreferences(
      userId,
      getOptionalText(currentState.onboarding.preferredMicrophone),
      getTranscriptionPrefs(currentState),
      getGenerativePrefs(currentState),
      getAgentModePrefs(currentState),
    );

    // Re-read state BEFORE writing, for the reason `finishOnboarding` gives below: an auth
    // handoff mid-await must not clobber the wrong account's record.
    //
    // It matters more here than it does there, because both of these writes resolve their
    // target from the CURRENT session when the command is invoked -- `user_set_one` takes
    // `State<OptionKeyDatabase>`, so the pool is chosen at call time. An account switch
    // between this guard and the write therefore lands the previous account's onboarding data
    // in the NEW account's database, not merely in the wrong row of the same one.
    //
    // The check that follows the await cannot undo that. It stops the stale result reaching
    // the store; it does not un-write the row. What this guard does is close the window
    // between building the payload and issuing the write. It cannot close the remainder --
    // a handoff during the write itself is not observable from here.
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return bailOnStaleSession(lease);
    }
    const [savedUser, savedPreferences] = await Promise.all([
      repo.setMyUser(user, lease),
      preferencesRepo.setUserPreferences(preferences, lease),
    ]);
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      return bailOnStaleSession(lease);
    }
    produceAppState((draft) => {
      setCurrentUser(draft, savedUser);
      setUserPreferences(draft, savedPreferences);
      draft.onboarding.submitting = false;
      draft.onboarding.name = savedUser.name;
      draft.local.onboardingNameDraft = savedUser.name;
      if (draft.auth?.uid) {
        draft.local.onboardingNameDraftUserId = draft.auth.uid;
        draft.local.onboardingSessionUserId = draft.auth.uid;
      }
    }, lease);

    await refreshMember(lease);
    if (getAppState().authSessionNonce !== initiatingAuthSessionNonce) {
      // No `bailOnStaleSession()` here, unlike the four guards above: the success
      // path at 522 has already cleared `submitting`, so there is no flag to strand.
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
