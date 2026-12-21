import {
  AgentMode,
  DictationPillVisibility,
  Nullable,
  PillLoadingIndicator,
  PillLocateGestureModifier,
  PillPlacement,
  PillResetMonitorStrategy,
  PostProcessingMode,
  TranscriptionMode,
  UpdateChannel,
  UserPreferences,
  VoiceActivationSensitivity,
} from "@maus-inc/types";
import { invoke } from "@tauri-apps/api/core";
import {
  DEFAULT_DICTATION_LIMIT_MINUTES,
  normalizeDictationLimitMinutes,
} from "../utils/dictation-limit.utils";
import { PRIMARY_LANGUAGE_SENTINEL } from "../utils/language.utils";
import {
  normalizeMicrophoneLingerMs,
  normalizeMicrophonePrerollSeconds,
} from "../utils/microphone-readiness.utils";
import { orFalse, orNull, orTrue, orValue } from "../utils/nullable.utils";
import { getEffectivePillVisibility, LOCAL_USER_ID } from "../utils/user.utils";
import type { LocalDataWriteLease } from "../utils/local-data-write-gate";
import { BaseRepo, withLocalDataWrite } from "./base.repo";

type LocalUserPreferences = {
  userId: string;
  // AI modes arrive as raw strings: SQLite rows written by older builds can
  // hold values that no longer exist in the mode unions (e.g. the removed
  // "cloud" mode), so the boundary types stay loose and the normalizers
  // below map them onto valid values.
  transcriptionMode: Nullable<string>;
  transcriptionApiKeyId: Nullable<string>;
  transcriptionDevice: Nullable<string>;
  transcriptionModelSize: Nullable<string>;
  postProcessingMode: Nullable<string>;
  postProcessingApiKeyId: Nullable<string>;
  postProcessingOllamaUrl: Nullable<string>;
  postProcessingOllamaModel: Nullable<string>;
  activeToneId: Nullable<string>;
  gotStartedAt: Nullable<number>;
  gpuEnumerationEnabled: boolean;
  agentMode: Nullable<string>;
  agentModeApiKeyId: Nullable<string>;
  openclawGatewayUrl: Nullable<string>;
  openclawToken: Nullable<string>;
  lastSeenFeature: Nullable<string>;
  languageSwitchEnabled: boolean;
  secondaryDictationLanguage: Nullable<string>;
  activeDictationLanguage: Nullable<string>;
  preferredMicrophone: Nullable<string>;
  ignoreUpdateDialog: boolean;
  incognitoModeEnabled: boolean;
  incognitoModeIncludeInStats: boolean;
  dictationLimitMinutes?: Nullable<number>;
  dictationPillVisibility: DictationPillVisibility;
  realtimeOutputEnabled: boolean;
  remoteOutputEnabled: boolean;
  remoteTargetDeviceId: Nullable<string>;
  remoteReceiverPort: Nullable<number>;
  remoteReceiverAutoStart: boolean;
  dictationAudioDim: number;
  pasteKeybind: Nullable<string>;
  useNewBackend: boolean;
  menuBarIconHidden: boolean;
  insertionMethod: Nullable<string>;
  typingSpeedMs: Nullable<number>;
  pillResetMonitorStrategy?: Nullable<PillResetMonitorStrategy>;
  pillPlacement?: Nullable<string>;
  updateChannel?: Nullable<string>;
  alwaysRequestAdminOnStartup?: boolean;
  startMinimized?: boolean;
  preserveAudioOnFailure?: boolean;
  handsFreeDelayMs?: Nullable<number>;
  autoLearnDictionaryEnabled?: boolean;
  autoLearnFromEditsEnabled?: boolean;
  elevenLabsKeytermsEnabled?: boolean;
  inDictationStyleSwitchingEnabled?: boolean;
  pillLocateGestureModifier?: Nullable<string>;
  pillLoadingIndicator?: Nullable<string>;
  pillBoundaryDeformation?: Nullable<boolean>;
  hallucinationFilterEnabled?: boolean;
  fastStyleShortDictationsEnabled?: boolean;
  localStyleProfiles?: Nullable<string>;
  reviewBeforeInsert?: Nullable<boolean>;
  // Contract: `null` (the persisted default) means "follow the tool registry's
  // per-tool enablement"; an empty list `[]` is an *explicit* deny-all the user
  // chose and must never be coerced into enabling tools; a non-empty list is the
  // explicit allow-set. Do not migrate `null` to an allow-list of every tool id,
  // or a user's explicit `[]` would be silently overwritten. Persisted as a
  // JSON-encoded string (see `parseAgentEnabledTools` / `jsonValue`).
  agentEnabledTools?: Nullable<string>;
  agentMaxIterations?: number;
  agentPermissionTimeoutMs?: number;
  spokenCommandsEnabled?: boolean;
  expansionFlags?: Nullable<string>;
  keepMicrophoneReady?: boolean;
  microphonePrerollSeconds?: Nullable<number>;
  microphoneLingerMs?: Nullable<number>;
  voiceActivationEnabled?: boolean;
  voiceActivationStartPhrase?: Nullable<string>;
  voiceActivationStopPhrase?: Nullable<string>;
  voiceActivationSensitivity?: Nullable<string>;
  voiceActivationVisualFeedback?: boolean;
  voiceActivationAudibleFeedback?: boolean;
  voiceActivationRetainSamples?: boolean;
  voiceActivationSamples?: Nullable<string>;
};

const normalizePillResetMonitorStrategy = (
  strategy: Nullable<string> | undefined,
): PillResetMonitorStrategy => (strategy === "cursor" ? "cursor" : "current");

const normalizePillLocateGestureModifier = (
  value: Nullable<string> | undefined,
): PillLocateGestureModifier =>
  value === "alt" || value === "shift" || value === "control" ? value : "none";

const normalizePillLoadingIndicator = (
  value: Nullable<string> | undefined,
): PillLoadingIndicator =>
  value === "circular" ||
  value === "circular-only" ||
  value === "text-only" ||
  value === "line-only"
    ? value
    : "verbatim";

const normalizePillPlacement = (
  value: Nullable<string> | undefined,
): PillPlacement => (value === "top" || value === "bottom" ? value : "bottom");

const normalizeUpdateChannel = (
  value: Nullable<string> | undefined,
): UpdateChannel => (value === "beta" ? "beta" : "stable");

const normalizeVoiceActivationSensitivity = (
  value: Nullable<string> | undefined,
): VoiceActivationSensitivity =>
  value === "low" || value === "high" ? value : "balanced";

export const normalizeAgentMaxIterations = (
  value: number | null | undefined,
): number => {
  const normalized =
    typeof value === "number" && Number.isFinite(value)
      ? Math.trunc(value)
      : 20;
  return Math.min(100, Math.max(1, normalized));
};

const normalizeAgentPermissionTimeout = (
  value: number | null | undefined,
): number =>
  Math.min(10 * 60_000, Math.max(5_000, Math.trunc(value ?? 60_000)));

const parseAgentEnabledTools = (
  value: Nullable<string[]> | string | undefined,
): Nullable<string[]> => {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) &&
      parsed.every((item) => typeof item === "string")
      ? parsed
      : null;
  } catch {
    const parsed = value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    return parsed.length > 0 ? parsed : null;
  }
};

// Backwards-compatibility normalization for the persisted AI modes. Older
// builds stored modes that no longer exist ("cloud" for all three, plus
// "ollama" for post-processing — users need to re-add Ollama via API keys).
// Letting a stale value through here leaves the settings dialogs rendering a
// segmented control with no matching tab and an empty body, so every invalid
// value is mapped onto the closest valid mode.
const normalizeTranscriptionMode = (
  mode: Nullable<string>,
): Nullable<TranscriptionMode> => {
  if (!mode) return null;
  if (mode === "local" || mode === "api") {
    return mode;
  }
  return "local";
};

const normalizePostProcessingMode = (
  mode: Nullable<string>,
): Nullable<PostProcessingMode> => {
  if (!mode) return null;
  if (mode === "api" || mode === "none" || mode === "local") {
    return mode;
  }
  return "none";
};

const normalizeAgentMode = (mode: Nullable<string>): Nullable<AgentMode> => {
  if (!mode) return null;
  if (mode === "api" || mode === "none" || mode === "openclaw") {
    return mode;
  }
  return "none";
};

const jsonValue = (value: string[] | null | undefined): string | null =>
  value ? JSON.stringify(value) : null;

const fromLocalAiPreferences = (preferences: LocalUserPreferences) => ({
  transcriptionMode: normalizeTranscriptionMode(preferences.transcriptionMode),
  transcriptionApiKeyId: orNull(preferences.transcriptionApiKeyId),
  transcriptionDevice: orNull(preferences.transcriptionDevice),
  transcriptionModelSize: orNull(preferences.transcriptionModelSize),
  postProcessingMode: normalizePostProcessingMode(
    preferences.postProcessingMode,
  ),
  postProcessingApiKeyId: orNull(preferences.postProcessingApiKeyId),
  postProcessingOllamaUrl: orNull(preferences.postProcessingOllamaUrl),
  postProcessingOllamaModel: orNull(preferences.postProcessingOllamaModel),
  localStyleProfiles: orNull(preferences.localStyleProfiles),
  activeToneId: orNull(preferences.activeToneId),
  gpuEnumerationEnabled: orFalse(preferences.gpuEnumerationEnabled),
  agentMode: normalizeAgentMode(preferences.agentMode),
  agentModeApiKeyId: preferences.agentModeApiKeyId,
  openclawGatewayUrl: orNull(preferences.openclawGatewayUrl),
  openclawToken: orNull(preferences.openclawToken),
});

/// Output preference fields both directions copy unchanged.
///
/// `fromLocalOutputPreferences` and `toLocalOutputPreferences` differ only in the
/// language, limit, placement and channel defaults, so the shared block lives
/// here instead of being written out twice and drifting apart.
const outputPreferenceFields = (
  preferences: UserPreferences | LocalUserPreferences,
) => ({
  preferredMicrophone: orNull(preferences.preferredMicrophone),
  ignoreUpdateDialog: orFalse(preferences.ignoreUpdateDialog),
  incognitoModeEnabled: orFalse(preferences.incognitoModeEnabled),
  incognitoModeIncludeInStats: orFalse(preferences.incognitoModeIncludeInStats),
  dictationPillVisibility: getEffectivePillVisibility(
    preferences.dictationPillVisibility,
  ),
  realtimeOutputEnabled: orFalse(preferences.realtimeOutputEnabled),
  remoteOutputEnabled: orFalse(preferences.remoteOutputEnabled),
  remoteTargetDeviceId: orNull(preferences.remoteTargetDeviceId),
  remoteReceiverPort: orNull(preferences.remoteReceiverPort),
  remoteReceiverAutoStart: orFalse(preferences.remoteReceiverAutoStart),
  dictationAudioDim: orValue(preferences.dictationAudioDim, 1.0),
  pasteKeybind: orNull(preferences.pasteKeybind),
  menuBarIconHidden: orFalse(preferences.menuBarIconHidden),
  insertionMethod: orNull(preferences.insertionMethod),
  typingSpeedMs: orNull(preferences.typingSpeedMs),
  pillResetMonitorStrategy: normalizePillResetMonitorStrategy(
    preferences.pillResetMonitorStrategy,
  ),
});

const fromLocalOutputPreferences = (preferences: LocalUserPreferences) => ({
  ...outputPreferenceFields(preferences),
  gotStartedAt: orNull(preferences.gotStartedAt),
  lastSeenFeature: preferences.lastSeenFeature,
  activeDictationLanguage: orNull(preferences.activeDictationLanguage),
  dictationLimitMinutes: normalizeDictationLimitMinutes(
    preferences.dictationLimitMinutes,
  ),
  pillPlacement: normalizePillPlacement(preferences.pillPlacement),
  updateChannel: normalizeUpdateChannel(preferences.updateChannel),
  alwaysRequestAdminOnStartup: orFalse(preferences.alwaysRequestAdminOnStartup),
  startMinimized: orFalse(preferences.startMinimized),
  preserveAudioOnFailure: preferences.preserveAudioOnFailure ?? true,
  handsFreeDelayMs: preferences.handsFreeDelayMs ?? null,
  expansionFlags: preferences.expansionFlags ?? "{}",
});

const fromLocalFeaturePreferences = (preferences: LocalUserPreferences) => ({
  autoLearnDictionaryEnabled: preferences.autoLearnDictionaryEnabled ?? true,
  autoLearnFromEditsEnabled: preferences.autoLearnFromEditsEnabled ?? false,
  elevenLabsKeytermsEnabled: preferences.elevenLabsKeytermsEnabled ?? false,
  inDictationStyleSwitchingEnabled: orFalse(
    preferences.inDictationStyleSwitchingEnabled,
  ),
  pillLocateGestureModifier: normalizePillLocateGestureModifier(
    preferences.pillLocateGestureModifier,
  ),
  pillLoadingIndicator: normalizePillLoadingIndicator(
    preferences.pillLoadingIndicator,
  ),
  // On unless the host explicitly says off, so a payload from a build that
  // predates the preference keeps the feature rather than hiding it.
  pillBoundaryDeformation: orTrue(preferences.pillBoundaryDeformation),
  hallucinationFilterEnabled: orTrue(preferences.hallucinationFilterEnabled),
  fastStyleShortDictationsEnabled:
    preferences.fastStyleShortDictationsEnabled ?? true,
  reviewBeforeInsert: orNull(preferences.reviewBeforeInsert),
  agentEnabledTools: parseAgentEnabledTools(preferences.agentEnabledTools),
  agentMaxIterations: normalizeAgentMaxIterations(
    preferences.agentMaxIterations,
  ),
  agentPermissionTimeoutMs: normalizeAgentPermissionTimeout(
    preferences.agentPermissionTimeoutMs,
  ),
  spokenCommandsEnabled: orTrue(preferences.spokenCommandsEnabled),
  keepMicrophoneReady: preferences.keepMicrophoneReady ?? false,
  microphoneLingerMs: normalizeMicrophoneLingerMs(
    preferences.microphoneLingerMs,
  ),
  microphonePrerollSeconds: normalizeMicrophonePrerollSeconds(
    preferences.microphonePrerollSeconds,
  ),
  voiceActivationEnabled: orFalse(preferences.voiceActivationEnabled),
  voiceActivationStartPhrase: orNull(preferences.voiceActivationStartPhrase),
  voiceActivationStopPhrase: orNull(preferences.voiceActivationStopPhrase),
  voiceActivationSensitivity: normalizeVoiceActivationSensitivity(
    preferences.voiceActivationSensitivity,
  ),
  voiceActivationVisualFeedback: orTrue(
    preferences.voiceActivationVisualFeedback,
  ),
  voiceActivationAudibleFeedback: orTrue(
    preferences.voiceActivationAudibleFeedback,
  ),
  voiceActivationRetainSamples: orTrue(
    preferences.voiceActivationRetainSamples,
  ),
  voiceActivationSamples: preferences.voiceActivationSamples ?? "[]",
});

export const fromLocalPreferences = (
  preferences: LocalUserPreferences,
): UserPreferences => ({
  userId: preferences.userId,
  ...fromLocalAiPreferences(preferences),
  ...fromLocalOutputPreferences(preferences),
  ...fromLocalFeaturePreferences(preferences),
});

const toLocalAiPreferences = (preferences: UserPreferences) => ({
  transcriptionMode: orNull(preferences.transcriptionMode),
  transcriptionApiKeyId: orNull(preferences.transcriptionApiKeyId),
  transcriptionDevice: orNull(preferences.transcriptionDevice),
  transcriptionModelSize: orNull(preferences.transcriptionModelSize),
  postProcessingMode: orNull(preferences.postProcessingMode),
  postProcessingApiKeyId: orNull(preferences.postProcessingApiKeyId),
  postProcessingOllamaUrl: orNull(preferences.postProcessingOllamaUrl),
  postProcessingOllamaModel: orNull(preferences.postProcessingOllamaModel),
  localStyleProfiles: orNull(preferences.localStyleProfiles),
  activeToneId: orNull(preferences.activeToneId),
  gotStartedAt: orNull(preferences.gotStartedAt),
  gpuEnumerationEnabled: preferences.gpuEnumerationEnabled,
  agentMode: orNull(preferences.agentMode),
  agentModeApiKeyId: orNull(preferences.agentModeApiKeyId),
  openclawGatewayUrl: orNull(preferences.openclawGatewayUrl),
  openclawToken: orNull(preferences.openclawToken),
  lastSeenFeature: orNull(preferences.lastSeenFeature),
});

const toLocalOutputPreferences = (preferences: UserPreferences) => ({
  ...outputPreferenceFields(preferences),
  languageSwitchEnabled: false,
  secondaryDictationLanguage: null,
  activeDictationLanguage: orValue(
    preferences.activeDictationLanguage,
    PRIMARY_LANGUAGE_SENTINEL,
  ),
  dictationLimitMinutes: normalizeDictationLimitMinutes(
    orValue(preferences.dictationLimitMinutes, DEFAULT_DICTATION_LIMIT_MINUTES),
  ),
  useNewBackend: true,
  pillPlacement: orValue(preferences.pillPlacement, "bottom"),
  updateChannel: orValue(preferences.updateChannel, "stable"),
  alwaysRequestAdminOnStartup: orFalse(preferences.alwaysRequestAdminOnStartup),
  startMinimized: orFalse(preferences.startMinimized),
  preserveAudioOnFailure: preferences.preserveAudioOnFailure ?? true,
  handsFreeDelayMs: orNull(preferences.handsFreeDelayMs),
  expansionFlags: preferences.expansionFlags ?? "{}",
});

const toLocalFeaturePreferences = (preferences: UserPreferences) => ({
  autoLearnDictionaryEnabled: preferences.autoLearnDictionaryEnabled,
  autoLearnFromEditsEnabled: preferences.autoLearnFromEditsEnabled,
  elevenLabsKeytermsEnabled: preferences.elevenLabsKeytermsEnabled,
  inDictationStyleSwitchingEnabled:
    preferences.inDictationStyleSwitchingEnabled,
  pillLocateGestureModifier: preferences.pillLocateGestureModifier,
  pillLoadingIndicator: preferences.pillLoadingIndicator,
  pillBoundaryDeformation: preferences.pillBoundaryDeformation,
  hallucinationFilterEnabled: preferences.hallucinationFilterEnabled,
  fastStyleShortDictationsEnabled: preferences.fastStyleShortDictationsEnabled,
  reviewBeforeInsert: orNull(preferences.reviewBeforeInsert),
  agentEnabledTools: jsonValue(preferences.agentEnabledTools),
  agentMaxIterations: normalizeAgentMaxIterations(
    preferences.agentMaxIterations,
  ),
  agentPermissionTimeoutMs: normalizeAgentPermissionTimeout(
    preferences.agentPermissionTimeoutMs,
  ),
  spokenCommandsEnabled: orTrue(preferences.spokenCommandsEnabled),
  keepMicrophoneReady: preferences.keepMicrophoneReady,
  microphoneLingerMs: preferences.microphoneLingerMs,
  microphonePrerollSeconds: preferences.microphonePrerollSeconds,
  voiceActivationEnabled: preferences.voiceActivationEnabled,
  voiceActivationStartPhrase: orNull(preferences.voiceActivationStartPhrase),
  voiceActivationStopPhrase: orNull(preferences.voiceActivationStopPhrase),
  voiceActivationSensitivity: preferences.voiceActivationSensitivity,
  voiceActivationVisualFeedback: preferences.voiceActivationVisualFeedback,
  voiceActivationAudibleFeedback: preferences.voiceActivationAudibleFeedback,
  voiceActivationRetainSamples: preferences.voiceActivationRetainSamples,
  voiceActivationSamples: preferences.voiceActivationSamples,
});

export const toLocalPreferences = (
  preferences: UserPreferences,
): LocalUserPreferences => ({
  userId: LOCAL_USER_ID,
  ...toLocalAiPreferences(preferences),
  ...toLocalOutputPreferences(preferences),
  ...toLocalFeaturePreferences(preferences),
});

export abstract class BaseUserPreferencesRepo extends BaseRepo {
  abstract setUserPreferences(
    preferences: UserPreferences,
    lease?: LocalDataWriteLease,
  ): Promise<UserPreferences>;
  abstract getUserPreferences(): Promise<Nullable<UserPreferences>>;
  abstract setExpansionFlags(
    flags: string,
    lease?: LocalDataWriteLease,
  ): Promise<UserPreferences>;
  abstract compareAndSetExpansionFlags(
    expected: string,
    flags: string,
    lease?: LocalDataWriteLease,
  ): Promise<Nullable<UserPreferences>>;
}

export class LocalUserPreferencesRepo extends BaseUserPreferencesRepo {
  setUserPreferences(
    preferences: UserPreferences,
    lease?: LocalDataWriteLease,
  ): Promise<UserPreferences> {
    return withLocalDataWrite(async () => {
      const saved = await invoke<LocalUserPreferences>("user_preferences_set", {
        preferences: toLocalPreferences(preferences),
      });

      return fromLocalPreferences(saved);
    }, lease);
  }

  async getUserPreferences(): Promise<Nullable<UserPreferences>> {
    const result = await invoke<Nullable<LocalUserPreferences>>(
      "user_preferences_get",
      {
        args: { userId: LOCAL_USER_ID },
      },
    );

    return result ? fromLocalPreferences(result) : null;
  }

  compareAndSetExpansionFlags(
    expected: string,
    flags: string,
    lease?: LocalDataWriteLease,
  ): Promise<Nullable<UserPreferences>> {
    return withLocalDataWrite(async () => {
      const saved = await invoke<Nullable<LocalUserPreferences>>(
        "user_preferences_compare_set_expansion_flags",
        { args: { expected, flags } },
      );
      return saved ? fromLocalPreferences(saved) : null;
    }, lease);
  }

  setExpansionFlags(
    flags: string,
    lease?: LocalDataWriteLease,
  ): Promise<UserPreferences> {
    return withLocalDataWrite(async () => {
      const saved = await invoke<LocalUserPreferences>(
        "user_preferences_set_expansion_flags",
        {
          args: { flags },
        },
      );

      return fromLocalPreferences(saved);
    }, lease);
  }
}
