import type { OnboardingPageKey } from "./onboarding.state";
import type { TimingAggregate } from "../utils/pipeline-trace";
import {
  INITIAL_VOICE_TYPING_TIP_LOCAL_STATE,
  type VoiceTypingTipLocalState,
} from "./voice-typing-tip.state";

export type LocalState = {
  assistantModeEnabled: boolean;
  powerModeEnabled: boolean;
  lastDictationReminderShownAt: number | null;
  lastDictatedAt: number | null;
  lastSeenTrialExtensionClaimedAt: string | null;
  featureSeenAt: string | null;
  disablePillRewards: boolean;
  hasHiddenTrialExtensionCard: boolean;
  disableAutoStyleLoading?: boolean;
  /**
   * The style the person chose, while that choice is newer than the focused
   * app's remembered style. A recording start keeps this selection instead of
   * loading the app's older style. Cleared once the app holds the choice.
   */
  explicitManualStyleToneId: string | null;
  /**
   * The account the explicit choice marker belongs to. A choice made by a
   * previous account on this installation must not protect a style for the next
   * one, so a marker whose owner is not the current user is ignored.
   */
  explicitManualStyleUserId: string | null;
  /**
   * Bumped on every explicit choice. A write that finishes after a newer choice
   * compares this before clearing, so it cannot erase that newer choice.
   */
  explicitManualStyleChoiceVersion: number;
  /**
   * Apps whose remembered style already answers the explicit choice, either
   * because the app's row was written from it or because the person assigned a
   * style to that app afterwards. Protection is per app, so a write for one app
   * never drops it for another. A new choice resets the list.
   */
  explicitManualStyleSatisfiedAppTargetIds: string[];
  /**
   * The tone the focused app's own style replaced the live selection with.
   * Recorded so a later start can tell that divergence from a newer pick made
   * elsewhere, which is the case that ends the choice's protection.
   */
  adoptedManualStyleToneId: string | null;
  ephemeralSessionActive: boolean;
  /** Onboarding flow version last seen. Migrations never replay steps. */
  onboardingFlowVersion: number;
  /** Stable tip ids the user dismissed. Tips stay dismissible forever. */
  dismissedTipIds: string[];
  /** Device prerequisites completed outside the flow (mic, accessibility). */
  completedPrerequisites: string[];
  /** Page to resume on restart. Cleared when onboarding finishes. */
  onboardingResumePage: OnboardingPageKey | null;
  onboardingNameDraft: string;
  onboardingNameDraftUserId: string | null;
  onboardingSessionUserId: string | null;
  /** Per-provider pipeline timing medians, keyed by transcription mode. */
  providerTiming: Record<string, TimingAggregate>;
  /**
   * Custom profile photo per user id, as a downscaled data URL.
   *
   * Device-local by design: it is the person's own picture for this copy of the
   * app, and there is no image column on the account record to sync it to. See
   * `readAvatarFile` for why what is stored is a 256px square rather than the
   * file that was chosen.
   */
  profileImageByUserId: Record<string, string>;
  /**
   * Sustained-typing voice tip preference, 1-hour snooze deadline, rolling
   * 7-day "No thanks" timestamps, and auto-opt-out state.
   */
  voiceTypingTip: VoiceTypingTipLocalState;
};

export const INITIAL_LOCAL_STATE: LocalState = {
  assistantModeEnabled: false,
  powerModeEnabled: false,
  lastDictationReminderShownAt: null,
  lastDictatedAt: null,
  lastSeenTrialExtensionClaimedAt: null,
  featureSeenAt: null,
  disablePillRewards: false,
  hasHiddenTrialExtensionCard: false,
  disableAutoStyleLoading: false,
  explicitManualStyleToneId: null,
  explicitManualStyleUserId: null,
  explicitManualStyleChoiceVersion: 0,
  explicitManualStyleSatisfiedAppTargetIds: [],
  adoptedManualStyleToneId: null,
  ephemeralSessionActive: false,
  onboardingFlowVersion: 0,
  dismissedTipIds: [],
  completedPrerequisites: [],
  onboardingResumePage: null,
  onboardingNameDraft: "",
  onboardingNameDraftUserId: null,
  onboardingSessionUserId: null,
  providerTiming: {},
  profileImageByUserId: {},
  voiceTypingTip: INITIAL_VOICE_TYPING_TIP_LOCAL_STATE,
};
