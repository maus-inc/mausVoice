import { invoke } from "@tauri-apps/api/core";
import {
  ApiKeyProvider,
  DictationPillVisibility,
  Nullable,
  User,
  UserPreferences,
} from "@maus-inc/types";
import { countWords, getRec } from "@maus-inc/utilities";
import { getFirstAndLastName } from "./string.utils";
import type {
  AgentMode,
  PostProcessingMode,
  TranscriptionMode,
} from "../types/ai.types";
import dayjs from "dayjs";
import { detectLocale } from "../i18n";
import { DEFAULT_LOCALE } from "../i18n/config";
import type { TranscriptionPrefs } from "../types/transcription-prefs.types";
import type { AppState } from "../state/app.state";
import { applyAiPreferences } from "./ai.utils";
import { apiKeyNeedsReentry, isApiKeyUsable } from "./api-key.utils";
import { registerUsers } from "./app.utils";
import { getAdditionalLanguageEntries } from "./keyboard.utils";
import {
  AUTO_LANGUAGE,
  coerceToDictationLanguage,
  DictationLanguageCode,
  toDictationLanguage,
  KEYBOARD_LAYOUT_LANGUAGE,
  PRIMARY_LANGUAGE_SENTINEL,
} from "./language.utils";

export const LOCAL_USER_ID = "local-user-id";

export const getIsLoggedIn = (state: AppState): boolean => {
  return !!state.auth;
};

export const getHasEmailProvider = (state: AppState): boolean => {
  const auth = state.auth;
  const providers = auth?.providers ?? [];
  return providers.includes("password");
};

export const getIsOnboarded = (state: AppState): boolean => {
  return Boolean(getMyUser(state)?.onboarded);
};

export const getIsDictationUnlocked = (state: AppState): boolean => {
  return getIsOnboarded(state) || state.onboarding.dictationOverrideEnabled;
};

const resolveMode = <T extends string>(mode: T | null, fallback: T): T => {
  return mode ?? fallback;
};

export const getEffectiveTranscriptionMode = (
  state: AppState,
): TranscriptionMode => {
  return resolveMode(state.settings.aiTranscription.mode, "local");
};

export const getEffectivePostProcessingMode = (
  state: AppState,
): PostProcessingMode => {
  return resolveMode(state.settings.aiPostProcessing.mode, "none");
};

export const getEffectiveAgentMode = (state: AppState): AgentMode => {
  return resolveMode(state.settings.agentMode.mode, "none");
};

export const getMyEffectiveUserId = (state: AppState): string => {
  return state.auth?.uid ?? LOCAL_USER_ID;
};

export const getMyUser = (state: AppState): Nullable<User> => {
  return getRec(state.userById, getMyEffectiveUserId(state)) ?? null;
};

/**
 * The custom profile photo for the current user, if they have set one.
 *
 * Read straight from the local slice rather than the account record: the photo
 * is this device's copy and is not synced.
 */
export const getMyProfileImage = (state: AppState): Nullable<string> => {
  return (
    state.local.profileImageByUserId?.[getMyEffectiveUserId(state)] ?? null
  );
};

export const getDetectedSystemLocale = (): string => {
  return detectLocale() ?? DEFAULT_LOCALE;
};

export const getMyPrimaryDictationLanguage = (state: AppState): string => {
  const user = getMyUser(state);
  if (user?.preferredLanguage) {
    return user.preferredLanguage;
  }
  return getDetectedSystemLocale();
};

/**
 * The set of concrete dictation language codes the user has configured and may
 * therefore select as their Active Dictation Language. Auto is always available;
 * the rest come from the additional-language hotkeys. The Primary is represented
 * by the `primary` sentinel, not a concrete code, so it is not included here.
 */
export const getConfiguredDictationLanguageCodes = (
  state: AppState,
): Set<string> => {
  const codes = new Set<string>([AUTO_LANGUAGE]);
  for (const entry of getAdditionalLanguageEntries(state)) {
    codes.add(entry.language);
  }
  return codes;
};

/**
 * The Active Dictation Language as a sentinel-or-code, with the stale-value
 * guard applied: the persisted value is honored only when it is the `primary`
 * sentinel or a member of the current configured set; otherwise it falls
 * through to the sentinel (follow Primary). Guards against stale values written
 * by the since-removed language-switch feature and against a previously-active
 * language later removed from the configured set.
 */
export const getActiveDictationLanguage = (state: AppState): string => {
  const stored = state.userPrefs?.activeDictationLanguage;
  if (!stored || stored === PRIMARY_LANGUAGE_SENTINEL) {
    return PRIMARY_LANGUAGE_SENTINEL;
  }
  if (getConfiguredDictationLanguageCodes(state).has(stored)) {
    return stored;
  }
  return PRIMARY_LANGUAGE_SENTINEL;
};

export const getMyDictationLanguage = (state: AppState): string => {
  const override = state.dictationLanguageOverride;
  if (override) {
    return override;
  }

  const active = getActiveDictationLanguage(state);
  if (active !== PRIMARY_LANGUAGE_SENTINEL) {
    return active;
  }

  return getMyPrimaryDictationLanguage(state);
};

/**
 * The code a provider can actually accept.
 *
 * `getMyDictationLanguage` answers with what the user *selected*, and two of
 * those answers are sentinels: auto-detect, which providers accept, and
 * `keyboard-layout`, which they do not -- `coerceToDictationLanguage` throws on
 * it. Anything that carries a language past the live store (a take that outlives
 * the pill, a request sent after it was freed) has to carry this form, because
 * there is no store left to resolve the sentinel against.
 *
 * It reads the keyboard layout now, on purpose: the layout at the moment the
 * recording started is the one the user was typing in.
 */
export const resolveConcreteDictationLanguage = async (
  language: string,
): Promise<DictationLanguageCode> => {
  if (language === AUTO_LANGUAGE) {
    return AUTO_LANGUAGE;
  }
  if (language === KEYBOARD_LAYOUT_LANGUAGE) {
    const detected = await invoke<string>("get_keyboard_language").catch(
      (e) => {
        console.error("Failed to get keyboard language:", e);
        return "en";
      },
    );
    // A layout the app cannot map falls back to auto-detect: throwing here
    // would abort a dictation because the OS named a layout in its own shape.
    return toDictationLanguage(detected) ?? AUTO_LANGUAGE;
  }

  return coerceToDictationLanguage(language);
};

export const loadMyEffectiveDictationLanguage = async (
  state: AppState,
): Promise<DictationLanguageCode> =>
  resolveConcreteDictationLanguage(getMyDictationLanguage(state));

export const getMyUserPreferences = (
  state: AppState,
): Nullable<UserPreferences> => {
  return state.userPrefs;
};

export const getMyPreferredMicrophone = (state: AppState): Nullable<string> => {
  return state.userPrefs?.preferredMicrophone ?? null;
};

export const getShouldGoToOnboarding = (state: AppState): boolean => {
  const prefs = getMyUserPreferences(state);
  const gotStartedAt = prefs?.gotStartedAt;
  if (!gotStartedAt) {
    return false;
  }

  const now = Date.now();
  const elapsed = now - gotStartedAt;
  const twoMinutes = 2 * 60 * 1000;
  if (elapsed < twoMinutes) {
    return true;
  }

  return false;
};

export const getMyUserName = (state: AppState): string => {
  const user = getMyUser(state);
  return user?.name || "Guest";
};

export const getMyUserFirstName = (state: AppState): string => {
  const user = getMyUser(state);
  const fullName = user?.name || "";
  const { firstName } = getFirstAndLastName(fullName);
  return firstName || fullName || "Guest";
};

export const setCurrentUser = (draft: AppState, user: User): void => {
  registerUsers(draft, [user]);
};

export const setUserPreferences = (
  draft: AppState,
  value: UserPreferences,
  options: { clearStaleAssignments?: boolean } = {},
): void => {
  // Invariant enforcement, one write-site wide: realtime output and
  // review-before-insert cannot both be on (interim streaming always runs
  // with skipReview, so dual-true would silently skip review). Setters keep
  // the pair exclusive on write; this normalize also repairs legacy rows
  // that predate that rule. Realtime wins to match the runtime preference.
  const normalized =
    value.realtimeOutputEnabled === true && value.reviewBeforeInsert === true
      ? { ...value, reviewBeforeInsert: false }
      : value;
  draft.userPrefs = normalized;
  applyAiPreferences(draft, normalized, options);
};

/**
 * Providers with an implemented batch transcription route — i.e. parity with
 * the `getTranscribeAudioRepo()` switch branches in `repos/index.ts` (mirrored
 * here to avoid a circular import). This is NOT the same as the
 * `supportsTranscriptionModels` capability flags: Azure is always available
 * in the transcription UI (special-cased by region in `ApiKeyList`), so the
 * `AzureModelProviderRepo.supportsTranscriptionModels` flag is `false` while
 * `azure` still has a real dispatch branch and must stay in this set. A
 * selected key whose provider is not in this set cannot be transcribed and is
 * treated as stale.
 */
export const TRANSCRIPTION_CAPABLE_PROVIDERS: Set<ApiKeyProvider> = new Set([
  "groq",
  "openai",
  "aldea",
  "assemblyai",
  "elevenlabs",
  "deepgram",
  "gladia",
  "openai-compatible",
  "azure",
  "gemini",
  "speaches",
  "xai",
  "openrouter",
]);

/**
 * The transcription provider the user has selected, before any key is resolved.
 *
 * The audio-transmission disclosure needs this rather than a resolved
 * `TranscriptionPrefs`, because onboarding shows the disclosure as soon as API
 * mode is picked, while the key row is still empty. Returns null when nothing
 * is selected or the selected key belongs to a provider this build cannot
 * transcribe, which is the same staleness `getTranscriptionPrefs` falls back
 * from.
 */
export const getSelectedTranscriptionProvider = (
  state: AppState,
): ApiKeyProvider | null => {
  const selectedApiKey = getRec(
    state.apiKeyById,
    state.settings.aiTranscription.selectedApiKeyId,
  );
  const provider = selectedApiKey?.provider as ApiKeyProvider | undefined;
  return provider && TRANSCRIPTION_CAPABLE_PROVIDERS.has(provider)
    ? provider
    : null;
};

export const API_KEY_WARNING_CODES = {
  transcriptionNeedsReentry: "api_key_transcription_needs_reentry",
  transcriptionIncomplete: "api_key_transcription_incomplete",
  postProcessingNeedsReentry: "api_key_post_processing_needs_reentry",
  postProcessingIncomplete: "api_key_post_processing_incomplete",
  agentNeedsReentry: "api_key_agent_needs_reentry",
  agentIncomplete: "api_key_agent_incomplete",
} as const;

export type ApiKeyWarningCode =
  (typeof API_KEY_WARNING_CODES)[keyof typeof API_KEY_WARNING_CODES];

type GenerativeWarningContext = "post-processing" | "agent mode";

const getExplicitUnusableApiKeyWarning = (
  selectedApiKey: AppState["apiKeyById"][string],
): ApiKeyWarningCode | null => {
  if (
    selectedApiKey.credentialStatus === undefined ||
    isApiKeyUsable(selectedApiKey)
  ) {
    return null;
  }
  return apiKeyNeedsReentry(selectedApiKey)
    ? API_KEY_WARNING_CODES.transcriptionNeedsReentry
    : API_KEY_WARNING_CODES.transcriptionIncomplete;
};

const getGenerativeUnusableKeyWarning = (
  selectedApiKey: AppState["apiKeyById"][string] | undefined,
  context: GenerativeWarningContext,
): ApiKeyWarningCode | null => {
  if (!selectedApiKey || isApiKeyUsable(selectedApiKey)) {
    return null;
  }
  const needsReentry = apiKeyNeedsReentry(selectedApiKey);
  if (context === "agent mode") {
    return needsReentry
      ? API_KEY_WARNING_CODES.agentNeedsReentry
      : API_KEY_WARNING_CODES.agentIncomplete;
  }
  return needsReentry
    ? API_KEY_WARNING_CODES.postProcessingNeedsReentry
    : API_KEY_WARNING_CODES.postProcessingIncomplete;
};

const canDispatchApiTranscriptionKey = (
  selectedApiKey: AppState["apiKeyById"][string],
  provider: ApiKeyProvider,
): boolean => {
  const keylessTranscriptionProvider =
    provider === "speaches" || provider === "openai-compatible";
  return (
    isApiKeyUsable(selectedApiKey) &&
    Boolean(selectedApiKey.keyFull || keylessTranscriptionProvider)
  );
};

const resolveApiTranscriptionPrefs = (
  state: AppState,
  warnings: string[],
): TranscriptionPrefs | null => {
  const config = state.settings.aiTranscription;
  const selectedApiKey = getRec(state.apiKeyById, config.selectedApiKeyId);
  const provider = selectedApiKey?.provider as ApiKeyProvider | undefined;
  if (
    !selectedApiKey ||
    !provider ||
    !TRANSCRIPTION_CAPABLE_PROVIDERS.has(provider)
  ) {
    warnings.push("No transcription-capable API key selected.");
    return null;
  }

  const explicitWarning = getExplicitUnusableApiKeyWarning(selectedApiKey);
  if (explicitWarning) {
    warnings.push(explicitWarning);
    return null;
  }

  if (canDispatchApiTranscriptionKey(selectedApiKey, provider)) {
    return {
      mode: "api",
      provider,
      apiKeyId: config.selectedApiKeyId!,
      apiKeyValue: selectedApiKey.keyFull ?? "",
      transcriptionModel: selectedApiKey.transcriptionModel ?? null,
      warnings,
    };
  }

  warnings.push("No API key configured for API transcription.");
  return null;
};

export const getTranscriptionPrefs = (state: AppState): TranscriptionPrefs => {
  const config = state.settings.aiTranscription;
  const mode = getEffectiveTranscriptionMode(state);
  const warnings: string[] = [];

  if (mode === "api") {
    const apiPrefs = resolveApiTranscriptionPrefs(state, warnings);
    if (apiPrefs) {
      return apiPrefs;
    }
  }

  return {
    mode: "local",
    warnings,
    gpuEnumerationEnabled: config.gpuEnumerationEnabled,
    transcriptionDevice: config.device ?? null,
    transcriptionModelSize: config.modelSize ?? null,
  };
};

type BaseGenerativePrefs = {
  warnings: string[];
};

export type ApiGenerativePrefs = BaseGenerativePrefs & {
  mode: "api";
  provider: ApiKeyProvider;
  apiKeyId: string;
  apiKeyValue: string;
  postProcessingModel: string | null;
};

export type NoneGenerativePrefs = BaseGenerativePrefs & {
  mode: "none";
};

/** Every dictation is styled on this device; no provider is called. */
export type LocalGenerativePrefs = BaseGenerativePrefs & {
  mode: "local";
};

export type GenerativePrefs =
  ApiGenerativePrefs | NoneGenerativePrefs | LocalGenerativePrefs;

type GenerativeConfigInput = {
  mode: "none" | "api" | "local" | null;
  selectedApiKeyId: string | null;
};

/** Ollama and compatible endpoints run locally and accept an empty key. */
const keylessProvider = (provider: ApiKeyProvider | undefined): boolean =>
  provider === "ollama" || provider === "openai-compatible";

/**
 * The warning that stops the API mode being usable, or null when it is usable.
 * Reported through the caller's warning list so the settings copy can explain
 * which key is missing or unusable.
 */
const apiUnusableWarning = (
  selectedApiKey: AppState["apiKeyById"][string] | undefined,
  apiKey: string | null | undefined,
  context: GenerativeWarningContext,
): string | null => {
  const unusable = getGenerativeUnusableKeyWarning(selectedApiKey, context);
  if (unusable) return unusable;
  if (apiKey || keylessProvider(selectedApiKey?.provider)) return null;
  return `No API key configured for API ${context}.`;
};

const resolveApiGenerativePrefs = (
  state: AppState,
  config: GenerativeConfigInput,
  context: GenerativeWarningContext,
  warnings: string[],
): ApiGenerativePrefs | null => {
  const selectedApiKey = getRec(state.apiKeyById, config.selectedApiKeyId);
  const apiKey = selectedApiKey?.keyFull;
  const unusable = apiUnusableWarning(selectedApiKey, apiKey, context);
  if (unusable) {
    warnings.push(unusable);
    return null;
  }
  return {
    mode: "api",
    provider: selectedApiKey?.provider ?? "groq",
    apiKeyId: config.selectedApiKeyId!,
    apiKeyValue: apiKey ?? "",
    postProcessingModel: selectedApiKey?.postProcessingModel ?? null,
    warnings,
  };
};

const getGenPrefsInternal = ({
  state,
  config,
  context,
}: {
  state: AppState;
  config: GenerativeConfigInput;
  context: GenerativeWarningContext;
}): GenerativePrefs => {
  const mode = resolveMode(config.mode, "none");
  const warnings: string[] = [];

  if (mode === "local") {
    return { mode: "local", warnings };
  }
  if (mode !== "api") {
    return { mode: "none", warnings };
  }
  return (
    resolveApiGenerativePrefs(state, config, context, warnings) ?? {
      mode: "none",
      warnings,
    }
  );
};

export const getGenerativePrefs = (state: AppState): GenerativePrefs => {
  return getGenPrefsInternal({
    state,
    config: state.settings.aiPostProcessing,
    context: "post-processing",
  });
};

export type OpenClawGenerativePrefs = {
  mode: "openclaw";
  gatewayUrl: string;
  token: string;
  warnings: string[];
};

export type AgentModePrefs =
  ApiGenerativePrefs | NoneGenerativePrefs | OpenClawGenerativePrefs;

export const getAgentModePrefs = (state: AppState): AgentModePrefs => {
  const agentMode = state.settings.agentMode;

  const prefs = getGenPrefsInternal({
    state,
    config: agentMode as GenerativeConfigInput,
    context: "agent mode",
  });
  // Agent mode's own union has no "local" member, so this branch cannot be
  // reached from a stored preference. It exists so the return type is honest.
  return prefs.mode === "local"
    ? { mode: "none", warnings: prefs.warnings }
    : prefs;
};

export const getEffectiveStreak = (state: AppState): number => {
  const user = getMyUser(state);
  const streak = user?.streak;
  const recordedAt = user?.streakRecordedAt;
  if (!streak || !recordedAt) {
    return 0;
  }

  const today = dayjs().format("YYYY-MM-DD");
  if (recordedAt === today) {
    return streak;
  }

  const yesterday = dayjs().subtract(1, "day").format("YYYY-MM-DD");
  if (recordedAt === yesterday) {
    return streak;
  }

  return 0;
};

export const getEffectivePillVisibility = (
  visibility?: Nullable<string>,
): DictationPillVisibility => {
  if (
    visibility === "hidden" ||
    visibility === "while_active" ||
    visibility === "persistent"
  ) {
    return visibility;
  }

  return "persistent";
};

const SILENCE_PADDING_MS = 1500;
const MIN_DURATION_FOR_PADDING_MS = 4000;

export type DictationSpeed = {
  wpm: number;
  sampleCount: number;
};

// Zustand re-runs every selector on every store update, so this O(N) word sweep
// would otherwise run on each keystroke and audio tick. Its inputs change
// identity only through Immer writes, so keying on those two references makes a
// tick two comparisons and returns a stable object for the equality gate.
let dictationSpeedCache: {
  transcriptionIds: AppState["transcriptions"]["transcriptionIds"];
  transcriptionById: AppState["transcriptionById"];
  speed: DictationSpeed | null;
} | null = null;

export const getDictationSpeed = (state: AppState): DictationSpeed | null => {
  const ids = state.transcriptions.transcriptionIds;
  const transcriptionById = state.transcriptionById;
  if (
    dictationSpeedCache !== null &&
    dictationSpeedCache.transcriptionIds === ids &&
    dictationSpeedCache.transcriptionById === transcriptionById
  ) {
    return dictationSpeedCache.speed;
  }

  let totalWpm = 0;
  let count = 0;
  for (const id of ids) {
    const t = getRec(transcriptionById, id);
    if (!t || t.transcript === "[Transcription Failed]" || !t.transcript) {
      continue;
    }
    const words = countWords(t.transcript);
    if (words <= 0) continue;
    let durationMs = t.recordingDurationMs ?? t.audio?.durationMs;
    if (
      durationMs == null ||
      !Number.isSafeInteger(durationMs) ||
      durationMs <= 0
    ) {
      continue;
    }
    if (durationMs >= MIN_DURATION_FOR_PADDING_MS) {
      durationMs -= SILENCE_PADDING_MS;
    }
    totalWpm += words / (durationMs / 60000);
    count++;
  }

  const speed =
    count === 0
      ? null
      : { wpm: Math.round(totalWpm / count), sampleCount: count };
  dictationSpeedCache = { transcriptionIds: ids, transcriptionById, speed };
  return speed;
};
