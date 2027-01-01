import { invoke } from "@tauri-apps/api/core";
import {
  Nullable,
  Tone,
  Transcription,
  TranscriptionAudioSnapshot,
} from "@maus-inc/types";
import { countWords, dedup, unknownToMessage } from "@maus-inc/utilities";
import dayjs from "dayjs";
import {
  getGenerateTextRepo,
  getTranscribeAudioRepo,
  getTranscriptionRepo,
} from "../repos";
import type { GenerateTextOutput } from "../repos/generate-text.repo";
import { TranscribeAudioOutput } from "../repos/transcribe-audio.repo";
import type { AppState } from "../state/app.state";
import {
  beginPendingHistoryEntry,
  finishPendingHistoryEntry,
  registerStoredTranscription,
} from "../state/transcriptions.state";
import type { ApiTranscriptionPrefs } from "../types/transcription-prefs.types";
import { getAppState, produceAppState } from "../store";
import { classifyPostProcessErrorCategory } from "./post-process-error-category";
import { localUnsupportedMessage } from "./post-process-feedback";
import { AudioSamples } from "../types/audio.types";
import type {
  PostProcessMetadata,
  TranscribeAudioMetadata,
} from "../types/transcription-metadata.types";
import type { StopRecordingResponse } from "../types/recording.types";
import { resolveProcessedTranscription } from "../utils/ai.utils";
import { createId } from "../utils/id.utils";
import {
  isEphemeralSessionActive,
  isPersistenceAllowed,
} from "../utils/incognito.utils";
import {
  coerceToDictationLanguage,
  KEYBOARD_LAYOUT_LANGUAGE,
  mapDictationLanguageToWhisperLanguage,
} from "../utils/language.utils";
import {
  encodeRecordedAudio,
  toSampleBuffer,
} from "../utils/recorded-audio.utils";
import {
  recordDictationLifecycle,
  type DictationLifecycleTrace,
} from "../utils/dictation-lifecycle";
import { orNull } from "../utils/nullable.utils";
import { withTimeout } from "../utils/timeout.utils";
import { getLogger } from "../utils/log.utils";
import {
  appendTimingSample,
  markPipeline,
  summarizePipeline,
  type PipelineTrace,
} from "../utils/pipeline-trace";
import {
  buildLocalizedTranscriptionPrompt,
  buildPostProcessingPrompt,
  isGlossaryPromptTruncated,
  buildSystemPostProcessingTonePrompt,
  collectDictionaryEntries,
  collectStyleDictionaryTerms,
  PostProcessingPromptInput,
  PROCESSED_TRANSCRIPTION_JSON_RESPONSE,
  getPostProcessMaxTokens,
  POST_PROCESS_REASONING_EFFORT,
} from "../utils/prompt.utils";
import {
  applyHallucinationFiltering,
  type TranscriptionSegment,
} from "../utils/hallucination.utils";
import type { ToneSnapshot } from "../utils/dictation-style.utils";
import {
  getToneById,
  getToneConfig,
  isLocalStyleTone,
  resolveEffectiveToneId,
} from "../utils/tone.utils";
import {
  getMyDictationLanguage,
  getMyEffectiveUserId,
  getMyUserName,
  loadMyEffectiveDictationLanguage,
  resolveConcreteDictationLanguage,
} from "../utils/user.utils";
import {
  measureFastStyleTruncation,
  applyFastStyle,
  canApplyFastStyle,
} from "../utils/fast-style.utils";
import {
  applyLocalStyleAsync,
  applyLocalStyleToToneAsync,
} from "../utils/local-style/engine.utils";
import type { LocalStyleProfile } from "../utils/local-style/local-style.types";
import { getPendingTranscriptionDeleteIds } from "../utils/pending-transcription-delete";
import { applyTranscriptionRetention } from "../utils/transcription-retention";
import { parseLocalProfileToneId } from "../utils/local-style/profiles.utils";
import { resolvePostProcessingRoute } from "../utils/post-processing-routing.utils";
import { isEnglishSanitizeLanguage } from "../utils/sanitize-language.utils";
import { getIntl } from "../i18n/intl";
import { nextPostProcessEditFailureCount } from "../utils/post-process-retry.utils";
import { showErrorSnackbar, showSnackbar } from "./app.actions";
import {
  recordUsageWords as recordUsageWordsAction,
  refreshCurrentUser,
} from "./user.actions";
import { notifyDailyActivityChanged } from "../utils/daily-activity.events";
import { toLocalDateKey } from "../utils/date.utils";
import {
  type LocalDataWriteLease,
  beginLocalDataWrite,
  withLocalDataWrite,
} from "../utils/local-data-write-gate";
import {
  TRANSCRIPTION_AUDIO_WARNING_CODES,
  type TranscriptionAudioWarningCode,
  buildProviderTimingKey,
  getRecordingDurationMs,
  readStoragePreferences,
  shouldPersistAudioSnapshot,
  shouldRecordSuppressedUsage,
  shouldRefreshUsageAfterSave,
} from "./transcribe-store.rules";

export type TranscribeAudioInput = {
  samples: AudioSamples;
  sampleRate: number;
  dictationLanguage?: string;
  /** Preserve the recording's filter snapshot when retrying streamed audio. */
  hallucinationFilterEnabled?: boolean;
  trace?: PipelineTrace | null;
  /** Optional style id for fast transcription-time styling (no LLM). */
  toneId?: string | null;
  /** The take-start provider selection, used by fallback spans after the pill detaches. */
  transcriptionPrefsSnapshot?: ApiTranscriptionPrefs;
  /** Cancels the provider request(s), e.g. when the dictation is cancelled. */
  signal?: AbortSignal;
};

export type TranscribeAudioResult = {
  /**
   * Provider output before replacements or hallucination filtering.
   *
   * Exact only when `hallucinationFilterEnabled` is false. With the filter on -- the
   * default -- this is `transcribeOutput.text.trim()`, so leading and trailing whitespace
   * is already gone before the segments are gated. An earlier version of this comment said
   * "exact" unconditionally, which read as a guarantee the default path does not keep.
   */
  rawTranscript: string;
  /** Text used by post-processing and output routing. */
  sanitizedTranscript: string;
  warnings: string[];
  metadata: TranscribeAudioMetadata;
  segments?: TranscriptionSegment[] | null;
};

export type PostProcessInput = {
  rawTranscript: string;
  toneId: Nullable<string>;
  /**
   * The style this take captured, read at the same instant as `toneId`. A
   * profile can be deleted while the take is in flight, a style can be
   * rebound, and a cloud style can later hold the same id, so every route
   * reads this instead of resolving the id again. Absent only for a fresh
   * selection, which has no gap.
   */
  capturedTone?: ToneSnapshot;
  dictationLanguage?: string;
  /** Number of edit-application failures already recorded for this row. */
  postProcessEditFailureCount?: number | null;
  trace?: PipelineTrace | null;
  onPolishStart?: () => void;
};

export type { PostProcessMetadata, TranscribeAudioMetadata };

export type PostProcessResult = {
  transcript: string;
  warnings: string[];
  metadata: PostProcessMetadata;
};

// Combined metadata type for storage compatibility
export type TranscriptionMetadata = TranscribeAudioMetadata &
  PostProcessMetadata & {
    rawTranscript?: string | null;
  };

const resolveTranscriptionContext = async (
  state: ReturnType<typeof getAppState>,
  {
    dictationLanguage: dictationLanguageOverride,
    hallucinationFilterEnabled: filterOverride,
  }: TranscribeAudioInput,
) => {
  const hallucinationFilterEnabled =
    filterOverride ?? state.userPrefs?.hallucinationFilterEnabled ?? true;
  const dictationLanguage = dictationLanguageOverride
    ? coerceToDictationLanguage(dictationLanguageOverride)
    : await loadMyEffectiveDictationLanguage(state);
  const whisperLanguage =
    mapDictationLanguageToWhisperLanguage(dictationLanguage);
  // Best practice: transcription prompt is ONLY for glossary/domain bias (<50 tokens),
  // NOT for style formatting. Style is applied deterministically in fast-style.utils.ts
  // after transcription (universal across ALL providers).
  const transcriptionPrompt = buildLocalizedTranscriptionPrompt({
    entries: collectDictionaryEntries(state),
    dictationLanguage,
    state,
  });
  return {
    hallucinationFilterEnabled,
    dictationLanguage,
    whisperLanguage,
    transcriptionPrompt,
  };
};

const runProviderTranscription = async (
  repo: ReturnType<typeof getTranscribeAudioRepo>["repo"],
  {
    samples,
    sampleRate,
    signal,
    prompt,
    language,
    hallucinationFilterEnabled,
  }: {
    samples: TranscribeAudioInput["samples"];
    sampleRate: TranscribeAudioInput["sampleRate"];
    signal: TranscribeAudioInput["signal"];
    prompt: string;
    language: ReturnType<typeof mapDictationLanguageToWhisperLanguage>;
    hallucinationFilterEnabled: boolean;
  },
  warnings: string[],
): Promise<TranscribeAudioOutput> => {
  try {
    return await repo.transcribeAudio({
      samples,
      sampleRate,
      prompt,
      language,
      hallucinationFilterEnabled,
      signal,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Keep dispatch warnings visible on the failure path: the batch session
    // surfaces this message to the user, so append the warnings to it. The
    // original rejection is preserved verbatim as the cause, including
    // non-Error rejections.
    throw new Error(
      warnings.length > 0 ? `${message} (${warnings.join("; ")})` : message,
      { cause: error },
    );
  }
};

const buildTranscriptionMetadata = ({
  transcribeOutput,
  state,
  transcriptionPrompt,
  transcriptionApiKeyId,
  durationMs,
}: {
  transcribeOutput: TranscribeAudioOutput;
  state: ReturnType<typeof getAppState>;
  transcriptionPrompt: string;
  transcriptionApiKeyId: string | null;
  durationMs: number;
}): TranscribeAudioMetadata => ({
  modelSize:
    transcribeOutput.metadata?.modelSize ||
    state.settings.aiTranscription.modelSize ||
    null,
  inferenceDevice: transcribeOutput.metadata?.inferenceDevice || null,
  transcriptionDurationMs: Math.round(durationMs),
  transcriptionPrompt,
  transcriptionApiKeyId,
  transcriptionMode: transcribeOutput.metadata?.transcriptionMode || null,
});

/**
 * Transcribe audio samples to text.
 * This is the first step - just converts audio to raw transcript.
 */
export const transcribeAudio = async (
  input: TranscribeAudioInput,
): Promise<TranscribeAudioResult> => {
  const { samples, sampleRate, toneId, trace } = input;
  const state = getAppState();

  const {
    repo: transcribeRepo,
    apiKeyId: transcriptionApiKeyId,
    warnings: transcribeWarnings,
  } = getTranscribeAudioRepo(input.transcriptionPrefsSnapshot);
  const warnings: string[] = [...transcribeWarnings];

  // Dispatch warnings (e.g. a stale provider selection) must not be lost when
  // the transcription call itself throws: log them before the network call so
  // they always reach the log, and attach them to the thrown error below.
  if (warnings.length > 0) {
    getLogger().warning(`Transcription warnings: ${warnings.join("; ")}`);
  }

  const {
    hallucinationFilterEnabled,
    dictationLanguage,
    whisperLanguage,
    transcriptionPrompt,
  } = await resolveTranscriptionContext(state, input);

  getLogger().verbose(
    `Transcribing audio: language=${dictationLanguage}, whisper=${whisperLanguage}, sampleRate=${sampleRate}, toneId=${toneId ?? "none"}`,
  );
  getLogger().verbose(
    `Transcription prompt: ${transcriptionPrompt.length} chars, apiKeyId=${transcriptionApiKeyId ?? "none"}`,
  );

  const transcribeStart = performance.now();
  const transcribeOutput = await runProviderTranscription(
    transcribeRepo,
    {
      samples,
      sampleRate,
      signal: input.signal,
      prompt: transcriptionPrompt,
      language: whisperLanguage,
      hallucinationFilterEnabled,
    },
    warnings,
  );
  const transcribeDuration = performance.now() - transcribeStart;

  warnings.push(...(transcribeOutput.warnings ?? []));
  if (transcribeOutput.warnings && transcribeOutput.warnings.length > 0) {
    getLogger().warning(
      `Provider transcription warnings: ${transcribeOutput.warnings.join("; ")}`,
    );
  }
  const rawTranscript = hallucinationFilterEnabled
    ? transcribeOutput.text.trim()
    : transcribeOutput.text;
  // Hallucination mitigation: when the user disables the filter we preserve the
  // raw provider transcript EXACTLY (no probability gating, no phrase
  // filtering). Otherwise we drop near-certain-silence segments via
  // `gateSilentSegments` and filter known silence phrases. Long audio that is
  // split into multiple provider chunks is gated per-chunk in the repo before
  // merging, so `transcribeOutput.segments` here covers the single-segment case
  // (and is undefined, triggering a fall back to the raw text, when the
  // provider returned no verbose segments).
  // Multi-chunk audio already gated and overlap-merged in the repo. Passing
  // flattened segments here would rebuild text and reintroduce overlap dupes.
  const sanitizedTranscript = applyHallucinationFiltering(
    rawTranscript,
    transcribeOutput.segments,
    dictationLanguage,
    hallucinationFilterEnabled,
  );

  if (rawTranscript !== sanitizedTranscript) {
    getLogger().info(
      "Removed a known silence hallucination from transcription",
    );
  }

  getLogger().info(
    `Transcription complete in ${Math.round(transcribeDuration)}ms (${rawTranscript.length} raw chars, ${sanitizedTranscript.length} sanitized chars, mode=${transcribeOutput.metadata?.transcriptionMode ?? "unknown"})`,
  );

  const metadata = buildTranscriptionMetadata({
    transcribeOutput,
    state,
    transcriptionPrompt,
    transcriptionApiKeyId,
    durationMs: transcribeDuration,
  });

  markPipeline(trace, "transcribed");

  return {
    rawTranscript,
    sanitizedTranscript,
    warnings: dedup(warnings),
    metadata,
    segments: transcribeOutput.segments ?? null,
  };
};

/**
 * Resolve the LLM's post-processing reply into the transcript to deliver.
 * Edits the model returns are applied against the raw transcript and
 * validated (see `resolveProcessedTranscription`); anything unusable falls
 * back to the raw transcript with a warning attached to the row.
 *
 * `unusable` is reported rather than folded into `warning` because the two
 * mean different things to the caller. A warning rides on text that was
 * delivered; an unusable reply means the provider answered with something that
 * produced no styling at all, so the transcript about to be stored is the raw
 * ASR. Retranscription keeps the row's existing polished text in that case
 * instead of overwriting it, and it can only do that if it is told.
 */
/** Why a reply produced no styling, or null when it produced some. */
type PostProcessParseReason =
  "empty" | "unparseable" | "unreadable-edits" | "partial-edits";

type PostProcessParseResult = {
  transcript: string;
  warning: string | null;
  unusable: boolean;
  reason: PostProcessParseReason | null;
};

const resolvePostProcessedTranscript = (
  reply: string,
  rawTranscript: string,
): PostProcessParseResult => {
  const resolution = resolveProcessedTranscription(reply, rawTranscript);
  if (resolution.status === "cleaned") {
    return {
      transcript: resolution.transcript,
      warning: resolution.warning,
      unusable: false,
      reason: null,
    };
  }
  return {
    transcript: rawTranscript,
    warning: resolution.warning,
    unusable: true,
    reason: resolution.reason,
  };
};

type RunPostProcessingRequestArgs = {
  state: AppState;
  rawTranscript: string;
  toneId: Nullable<string>;
  /** The style the take captured, when it captured one. */
  capturedTone?: ToneSnapshot;
  dictationLanguageOverride?: string;
  genRepo: NonNullable<ReturnType<typeof getGenerateTextRepo>["repo"]>;
  genApiKeyId: Nullable<string>;
  genProvider: Nullable<string>;
  metadata: PostProcessMetadata;
  warnings: string[];
  previousEditFailureCount?: number | null;
};

const fallbackValue = (value: Nullable<string>, fallback: string): string =>
  value ?? fallback;

const resolveDictationLanguage = async (
  state: AppState,
  override?: string,
): Promise<string> => {
  // An explicit keyboard-layout choice names the keyboard, not the saved
  // preference, so the retranscribe dialog cannot be answered with the
  // language the preference happens to hold.
  if (override === KEYBOARD_LAYOUT_LANGUAGE) {
    return resolveConcreteDictationLanguage(KEYBOARD_LAYOUT_LANGUAGE);
  }
  const language = override ?? getMyDictationLanguage(state);
  return language === KEYBOARD_LAYOUT_LANGUAGE
    ? await loadMyEffectiveDictationLanguage(state)
    : language;
};

/** The language the provider prompt names, coerced to a supported code. */
const resolvePromptLanguage = async (
  state: AppState,
  override?: string,
): Promise<string> =>
  override
    ? coerceToDictationLanguage(override)
    : await loadMyEffectiveDictationLanguage(state);

const buildPostProcessingRequest = (
  state: AppState,
  rawTranscript: string,
  toneId: Nullable<string>,
  dictationLanguage: string,
  capturedTone?: ToneSnapshot,
): { system: string; prompt: string; glossaryTruncated: boolean } | null => {
  // A capture replaces the registry rather than falling back to it. Another
  // style can take the id while the take is in flight, and sending the words
  // with its prompt would style them with a choice the speaker never made. A
  // capture with no cloud configuration is a style that is local or gone, and
  // neither has a prompt to send.
  const toneConfig = capturedTone
    ? capturedTone.cloudConfig
    : getToneConfig(state, toneId);
  if (!toneConfig) return null;
  const input: PostProcessingPromptInput = {
    transcript: rawTranscript,
    userName: getMyUserName(state),
    dictationLanguage,
    tone: toneConfig,
    // The exact-spelling instruction appended to every system prompt is only
    // meaningful when the cleanup model can see the dictionary contents.
    glossary: collectDictionaryEntries(state),
  };
  return {
    system: buildSystemPostProcessingTonePrompt(input),
    prompt: buildPostProcessingPrompt(input),
    glossaryTruncated: isGlossaryPromptTruncated(input.glossary),
  };
};

const recordPostProcessDuration = (
  metadata: PostProcessMetadata,
  postprocessStart: number,
): void => {
  const postprocessDuration = performance.now() - postprocessStart;
  metadata.postprocessDurationMs = Math.round(postprocessDuration);
  getLogger().info(
    `Post-processing complete in ${Math.round(postprocessDuration)}ms`,
  );
};

/** An edit failure is counted, so the retry claim knows how many came before. */
const isEditsFailure = (reason: PostProcessParseReason | null): boolean =>
  reason === "partial-edits" || reason === "unreadable-edits";

const markDegradedReply = (
  metadata: PostProcessMetadata,
  parseResult: PostProcessParseResult,
  previousEditFailureCount: number | null | undefined,
): void => {
  // The request succeeded, so `postProcessFailed` stays false and the reason it
  // was dropped rides on `warnings`. The row still has to be marked degraded:
  // the transcript being stored is the raw ASR, and a caller that only reads
  // the failure sentinel would treat this as a finished retranscription and
  // overwrite text the user already had polished.
  metadata.postProcessFallback = true;
  if (!isEditsFailure(parseResult.reason)) return;
  metadata.postProcessEditFailed = true;
  metadata.postProcessEditFailureCount = nextPostProcessEditFailureCount(
    previousEditFailureCount,
  );
};

const recordReplyOutcome = (
  parseResult: PostProcessParseResult,
  metadata: PostProcessMetadata,
  warnings: string[],
  previousEditFailureCount: number | null | undefined,
): void => {
  if (parseResult.warning) {
    getLogger().warning(parseResult.warning);
    warnings.push(parseResult.warning);
  } else {
    getLogger().verbose(
      "Processed transcript length:",
      parseResult.transcript.length,
    );
  }
  if (parseResult.unusable) {
    markDegradedReply(metadata, parseResult, previousEditFailureCount);
  }
};

/** What actually answered, so the row records the provider it really used. */
const recordReplyProvenance = (
  genOutput: GenerateTextOutput,
  metadata: PostProcessMetadata,
): void => {
  metadata.postProcessMode =
    genOutput.metadata?.postProcessingMode || metadata.postProcessMode;
  metadata.postProcessDevice = genOutput.metadata?.inferenceDevice || null;
  metadata.postProcessModel = genOutput.metadata?.model || null;
  // Clear any prior failure flags so a successful run never leaves a stale
  // postProcessFailed=true on an updated row.
  metadata.postProcessFailed = false;
  metadata.postProcessError = null;
  getLogger().verbose(
    "Post-process mode:",
    metadata.postProcessMode,
    "device:",
    metadata.postProcessDevice,
    "model:",
    metadata.postProcessModel,
  );
};

const applyPostProcessSuccess = (
  genOutput: GenerateTextOutput,
  processedTranscript: string,
  metadata: PostProcessMetadata,
  warnings: string[],
  postprocessStart: number,
  previousEditFailureCount: number | null | undefined,
): string => {
  recordPostProcessDuration(metadata, postprocessStart);
  getLogger().verbose("LLM raw output length:", genOutput.text.length);
  const parseResult = resolvePostProcessedTranscript(
    genOutput.text,
    processedTranscript,
  );
  recordReplyOutcome(parseResult, metadata, warnings, previousEditFailureCount);
  recordReplyProvenance(genOutput, metadata);
  return parseResult.transcript;
};

const redactTranscriptContent = (text: string, transcript?: string): string => {
  if (!transcript?.trim()) {
    return text;
  }
  const needle = transcript.trim();
  if (needle.length > 0 && text.includes(needle)) {
    return text.replaceAll(needle, "[REDACTED_TRANSCRIPT]");
  }
  return text;
};

const recordPostProcessFailure = (
  error: unknown,
  metadata: PostProcessMetadata,
  warnings: string[],
  postprocessStart: number,
  rawTranscript?: string,
): void => {
  const postprocessDuration = performance.now() - postprocessStart;
  metadata.postprocessDurationMs = Math.round(postprocessDuration);
  metadata.postProcessFailed = true;
  const rawMessage = unknownToMessage(error) || "Post-processing failed";
  const category = classifyPostProcessErrorCategory(error, rawMessage);
  const sanitizedMessage = redactTranscriptContent(rawMessage, rawTranscript);
  metadata.postProcessError = category;
  getLogger().error(
    `Post-processing request failed: [${category}] ${sanitizedMessage}`,
  );
  warnings.push(category);
};

/**
 * Deadline for one post-processing request. The dictation pipeline wraps
 * handleTranscript in a 60s budget (HANDLE_TRANSCRIPT_TIMEOUT_MS), so this
 * must stay below it: the inner timeout fires first, aborts the provider
 * request, and falls back to the raw transcript — the outer wrapper only
 * covers a case where even the failure handler hangs. Without this a hung
 * provider call kept running to completion in the background after the UI
 * had already moved on (the original AbortSignal path was dropped in the
 * 1.6 rebuild).
 */
const POST_PROCESS_TIMEOUT_MS = 50_000;

const beginPostProcessingRequest = ({
  metadata,
  toneName,
  genApiKeyId,
  genProvider,
}: {
  metadata: PostProcessMetadata;
  toneName: Nullable<string>;
  genApiKeyId: Nullable<string>;
  genProvider: Nullable<string>;
}): void => {
  getLogger().verbose(
    `Post-processing with tone=${fallbackValue(toneName, "default")}, provider=${fallbackValue(genProvider, "none")}, apiKeyId=${fallbackValue(genApiKeyId, "none")}`,
  );

  // Persist attribution BEFORE the network request so a 402, timeout, or
  // cancellation still records which provider was selected. We never reset
  // this to "none" on failure; that would hide the user's choice.
  metadata.postProcessApiKeyId = genApiKeyId;
  metadata.postProcessProvider = genProvider;
  metadata.postProcessMode = "api";
};

/**
 * Record a dropped tail only when the fast-style measurement reports one.
 * Both local-style paths share this check so stored metadata and feedback agree.
 */
const recordFastStyleTruncation = (
  rawTranscript: string,
  context: string,
  metadata: PostProcessMetadata,
  warnings: string[],
): void => {
  const truncation = measureFastStyleTruncation(rawTranscript);
  if (!truncation) return;
  getLogger().warning(
    `Fast style dropped ${truncation.droppedChars} chars for ${context} (kept ${truncation.keptChars} of ${rawTranscript.length})`,
  );
  metadata.fastStyleTruncatedChars = truncation.droppedChars;
  // Which sentence to use depends on whether anything was written.
  // `isPersistenceAllowed()` is false under incognito mode and during an
  // ephemeral session, and both store paths consult it before writing, so the
  // original unconditional "saved in History" pointed the user at a row that
  // was never created while the dropped tail was in fact unrecoverable.
  //
  // The no-persistence wording names History rather than dropping the word: the
  // user has just been told text went missing, and silence about where it went
  // reads as a bug. Saying History is unavailable is the actionable half, and
  // it matches the copy the review-persistence failure already uses.
  //
  // Two `formatMessage` calls rather than one call with a conditional
  // descriptor, because the extractor needs `id` and `defaultMessage` as string
  // literals in the argument and cannot follow a ternary. Both ids below are
  // the ones the extractor generates from these messages; see the note on the
  // explicit id for why they cannot be left implicit.
  warnings.push(
    isPersistenceAllowed()
      ? getIntl().formatMessage(
          {
            // Without an explicit id the descriptor cannot resolve: `intl.ts`
            // falls back to using the English default message as the id, and
            // the catalogs key on the id the extractor generates from that
            // message, so the lookup missed and every locale got the English
            // warning. Both ids below are those extractor-generated ids.
            id: "dictation_was_longer_than_fast_styling_allows_droppedchars_c",
            defaultMessage:
              "Dictation was longer than fast styling allows. {droppedChars} characters at the end were left unstyled. The full text is saved in History.",
          },
          { droppedChars: truncation.droppedChars },
        )
      : getIntl().formatMessage(
          {
            id: "history_is_not_available_in_this_session_so_the_droppedchars",
            defaultMessage:
              "History is not available in this session, so the {droppedChars} characters fast styling left unstyled at the end of that dictation were not saved.",
          },
          { droppedChars: truncation.droppedChars },
        ),
  );
};

/**
 * Deterministic local styling, shared by eligible short dictations and the LLM
 * path falling back after a provider failure. Records mode, duration and any
 * reported truncation, then returns the styled text, or null when the tone has
 * no local transform or the transform threw, so the caller keeps its own
 * behaviour.
 *
 * Deliberately does not touch postProcessProvider, postProcessApiKeyId or
 * postProcessModel. Those record which provider the user chose and which model
 * ran; a local transform used neither, and overwriting them would hide the
 * user's selection on a failed LLM call.
 *
 * Returns the styled text and its own duration, or null when the tone has no
 * local transform or the transform threw.
 */
const markLocalModeUnsupported = (
  metadata: PostProcessMetadata,
  reason: NonNullable<PostProcessMetadata["postProcessUnsupportedLocalReason"]>,
): void => {
  metadata.postProcessUnsupportedLocal = true;
  metadata.postProcessUnsupportedLocalReason = reason;
};

/** Everything one local styling attempt needs to read, in one place. */
type LocalStyleAttempt = {
  rawTranscript: string;
  toneId: Nullable<string>;
  customProfileId: string | null;
  /** The profile the take captured, when it captured one. */
  capturedProfile: LocalStyleProfile | null;
  state: AppState;
  dictionaryTerms: readonly string[] | undefined;
  reason: string;
  language: string;
};

/**
 * The profile this attempt runs. A capture answers for itself, so a profile
 * edited or deleted while the take was in flight cannot restyle it. Without a
 * capture the live settings answer, which is what a fresh selection wants.
 *
 * Off keeps the fixed built-in transforms, and a capture of a built-in already
 * carries the overrides saved for Local, so the captured profile is read only
 * when this attempt is allowed to use those overrides.
 */
const applyProfile = ({
  rawTranscript,
  toneId,
  capturedProfile,
  state,
  usesSavedOverrides,
  customProfileId,
  dictionaryTerms,
  language,
}: LocalStyleAttempt & { usesSavedOverrides: boolean }) => {
  if (capturedProfile !== null && usesSavedOverrides) {
    return applyLocalStyleAsync(rawTranscript, capturedProfile, {
      dictionaryTerms,
      language,
    });
  }
  return applyLocalStyleToToneAsync(
    rawTranscript,
    toneId,
    usesSavedOverrides ? state.settings.localStyleProfiles : undefined,
    { dictionaryTerms, language },
    customProfileId,
  );
};

const applyEngineStyle = async ({
  rawTranscript,
  toneId,
  customProfileId,
  capturedProfile,
  state,
  dictionaryTerms,
  reason,
  language,
}: LocalStyleAttempt): Promise<{ styled: string | null; failed: boolean }> => {
  // Off runs the fixed built-in transforms, and Local is the mode that applies
  // the profiles a person edited. Reading the saved overrides here let an edit
  // made for Local change what Off does. A custom profile is the tone itself,
  // so it still reads its definition in Off; a built-in tone keeps the fixed
  // base.
  const usesSavedOverrides = reason !== "off" || customProfileId !== null;
  try {
    return {
      styled:
        (
          await applyProfile({
            rawTranscript,
            toneId,
            customProfileId,
            capturedProfile,
            state,
            dictionaryTerms,
            reason,
            language,
            usesSavedOverrides,
          })
        )?.text ?? null,
      failed: false,
    };
  } catch (error) {
    getLogger().warning(
      `Local style engine failed for tone=${toneId}, reason=${reason}: ${error}`,
    );
    return { styled: null, failed: true };
  }
};

const applyLegacyFastStyle = (
  rawTranscript: string,
  toneId: Nullable<string>,
  dictionaryTerms: readonly string[] | undefined,
  reason: string,
): string | null => {
  if (!canApplyFastStyle(toneId)) return null;
  try {
    return applyFastStyle(rawTranscript, toneId ?? null, { dictionaryTerms });
  } catch (error) {
    getLogger().warning(
      `Fast local style failed for tone=${toneId}, reason=${reason}: ${error}`,
    );
    return null;
  }
};

const isLocalLanguageSupported = (
  language: string,
  metadata: PostProcessMetadata,
  reportUnsupported: boolean,
): boolean => {
  if (isEnglishSanitizeLanguage(language)) return true;
  if (reportUnsupported) {
    markLocalModeUnsupported(metadata, "language");
  }
  return false;
};

const resolveStyledText = async (
  attempt: LocalStyleAttempt,
): Promise<{ styled: string | null; failed: boolean }> => {
  const engine = await applyEngineStyle(attempt);
  if (engine.styled !== null || attempt.reason === "local-mode") return engine;
  return {
    styled: applyLegacyFastStyle(
      attempt.rawTranscript,
      attempt.toneId,
      attempt.dictionaryTerms,
      attempt.reason,
    ),
    failed: engine.failed,
  };
};

const reportMissingStyle = (
  metadata: PostProcessMetadata,
  reportUnsupported: boolean,
  toneId: Nullable<string>,
  failed: boolean,
  customProfileId: string | null,
  toneMissing: boolean,
  toneReadComplete: boolean,
): void => {
  if (!reportUnsupported) return;
  // A style id that no longer resolves was deleted between the take and this
  // run, and a custom profile can also lose the style it was built on. Neither
  // is a prompt style that needs a provider, so both say the style is gone.
  // A tone read that failed leaves the registry without the user's styles, so
  // absence is not proof of deletion and the report says the style could not
  // be loaded instead, matching the provider branch.
  let missingStyle: NonNullable<
    PostProcessMetadata["postProcessUnsupportedLocalReason"]
  >;
  if (toneMissing && !toneReadComplete) missingStyle = "unavailable";
  else if (toneMissing || customProfileId) missingStyle = "profile";
  else missingStyle = "style";
  markLocalModeUnsupported(metadata, failed ? "error" : missingStyle);
  getLogger().warning(
    failed
      ? `Local mode failed to style tone=${toneId}`
      : `Local mode has no local profile for tone=${toneId}`,
  );
};

const reportEmptyStyle = (
  metadata: PostProcessMetadata,
  reportUnsupported: boolean,
  reason: string,
  toneId: Nullable<string>,
): void => {
  if (reportUnsupported) {
    markLocalModeUnsupported(metadata, "empty");
  }
  getLogger().warning(
    `Fast local style produced no output for tone=${toneId}, reason=${reason}`,
  );
};

type LocalStyleRequest = {
  rawTranscript: string;
  toneId: Nullable<string>;
  /** The style the take captured, when it captured one. */
  capturedTone?: ToneSnapshot;
  metadata: PostProcessMetadata;
  warnings: string[];
  reason: "no-llm" | "llm-failed" | "short-input" | "local-mode" | "off";
  dictionaryTerms?: readonly string[];
  /** The dictation language. The local rules are English-only. */
  language: string;
  /**
   * Whether this attempt is the last resort for the dictation. Only then is the
   * reason it did nothing worth recording, because a later provider run that
   * succeeds must not carry it.
   */
  reportUnsupported: boolean;
};

/**
 * The local profile this take runs on. A capture answers for itself, because a
 * style rebound to another profile while the take was in flight must not change
 * where the words are styled. Without a capture the live style answers, and a
 * deleted profile leaves the `local:` id as the only record of what it was.
 */
const resolveCapturedProfileId = (
  tone: Nullable<Tone>,
  capturedTone: ToneSnapshot | undefined,
  capturedLocalProfileId: Nullable<string>,
): Nullable<string> => {
  if (capturedTone) return capturedTone.localProfileId;
  if (tone !== null) return tone.localProfileId ?? null;
  return capturedLocalProfileId;
};

const buildFastLocalStyle = async ({
  rawTranscript,
  toneId,
  capturedTone,
  metadata,
  dictionaryTerms,
  reason,
  language,
  reportUnsupported,
}: LocalStyleRequest): Promise<{
  styled: string;
  fastDurationMs: number;
} | null> => {
  const state = getAppState();
  // The provider path styles with the default tone when no style is set, so the
  // local path has to resolve the same one or the dictation comes back raw.
  const effectiveToneId = resolveEffectiveToneId(toneId);
  const tone = getToneById(state, effectiveToneId);
  // Only a missing tone leaves the id as the record. A cloud tone can hold a
  // `local:` id, and its own `localProfileId` is absent, so the prefix alone
  // would read it as a profile.
  const capturedLocalProfileId = parseLocalProfileToneId(effectiveToneId);
  // The take's own capture wins. A style can be rebound to another profile
  // while the take is in flight, and the speaker chose the profile that was
  // selected, not the one the id points at now.
  const customProfileId = resolveCapturedProfileId(
    tone,
    capturedTone,
    capturedLocalProfileId,
  );

  const startedAt = performance.now();
  const { styled, failed } = await resolveStyledText({
    rawTranscript,
    toneId: effectiveToneId,
    customProfileId,
    capturedProfile: capturedTone?.localProfile ?? null,
    state,
    dictionaryTerms,
    reason,
    language,
  });

  if (styled === null) {
    reportMissingStyle(
      metadata,
      reportUnsupported,
      effectiveToneId,
      failed,
      customProfileId,
      tone === null,
      // A local profile is read from the local profile list, not the tone
      // registry, so its readability decides whether absence is proof. A cloud
      // style keeps the registry's completeness.
      capturedLocalProfileId !== null
        ? state.settings.localStyleProfilesReadable
        : state.tones.userTonesComplete !== false,
    );
    return null;
  }

  // Several transforms are subtractive rather than rewriting — the filler,
  // informal and contraction passes all delete matches. Filler-only input such
  // as "um uh er" therefore comes back empty, and returning that would hand the
  // caller a blank utterance: nothing is inserted, and because
  // `postProcessFailed` is untouched on this path no failure is reported either,
  // so the dictation disappears without a word. Treat an empty transform as "no
  // local style available" and let the caller pick the alternative it has: the
  // raw transcript when no provider is configured, the provider request when
  // one is.
  if (styled.trim().length === 0) {
    reportEmptyStyle(metadata, reportUnsupported, reason, effectiveToneId);
    return null;
  }

  return {
    styled,
    fastDurationMs: Math.round(performance.now() - startedAt),
  };
};

const pushLocalUnsupportedWarning = (
  reason: PostProcessMetadata["postProcessUnsupportedLocalReason"],
  warnings: string[],
): void => {
  warnings.push(localUnsupportedMessage(reason));
};

const recordFastLocalStyle = (
  { rawTranscript, toneId, metadata, warnings, reason }: LocalStyleRequest,
  fastDurationMs: number,
): void => {
  metadata.postProcessMode = reason === "local-mode" ? "local" : "fast";
  metadata.postProcessModel = null;
  metadata.postprocessDurationMs = fastDurationMs;
  recordFastStyleTruncation(
    rawTranscript,
    `fast style tone=${toneId} reason=${reason}`,
    metadata,
    warnings,
  );
  getLogger().info(
    `Fast local style applied for tone=${toneId}, reason=${reason}, in ${fastDurationMs}ms`,
  );
};

/**
 * A provider failure on a take the local rules cannot style, because they are
 * English-only. The ASR text is still good and only the styling failed, so the
 * take is delivered raw: recording the failure alone leaves
 * `postProcessFailed` set, and the dictation strategy gates insertion on it, so
 * the speaker would lose the dictation.
 *
 * No fallback produced this text, so the row records the run as one that styled
 * nothing. `postProcessFallback` would make the strategy log and the History
 * copy claim the local style produced it, and `postProcessMode` keeps the mode
 * it ran under only when the provider's reply was used. The error category
 * still reaches the person through `warnings`, and the unsupported-local flag
 * marks the row as raw, so a retranscription replaces it.
 */
const deliverUnstyledAfterProviderFailure = (
  error: unknown,
  metadata: PostProcessMetadata,
  warnings: string[],
  postprocessStart: number,
  rawTranscript: string,
): string => {
  recordPostProcessFailure(
    error,
    metadata,
    warnings,
    postprocessStart,
    rawTranscript,
  );
  markLocalModeUnsupported(metadata, "language");
  pushLocalUnsupportedWarning("language", warnings);
  metadata.postProcessFailed = false;
  metadata.postProcessFallback = false;
  metadata.postProcessMode = "none";
  return rawTranscript;
};

export const applyFastLocalStyle = async (
  request: LocalStyleRequest,
): Promise<{ styled: string; fastDurationMs: number } | null> => {
  // The rules delete words that are fillers in English and content elsewhere,
  // so a non-English dictation must never reach them. The short-input router
  // already checked this; the provider-less and provider-failure paths did not,
  // which is the same bug in a different caller.
  if (
    !isLocalLanguageSupported(
      request.language,
      request.metadata,
      request.reportUnsupported,
    )
  ) {
    return null;
  }

  const result = await buildFastLocalStyle(request);
  if (result === null) return null;
  recordFastLocalStyle(request, result.fastDurationMs);
  return result;
};

/**
 * The recovery path after the provider call fails. A take the local rules
 * cannot style has no fallback to run, and failing it would cost the speaker
 * text the ASR already produced, so that case is delivered raw with the failure
 * recorded.
 */
const recoverFromPostProcessFailure = async (
  error: unknown,
  {
    state,
    rawTranscript,
    toneId,
    capturedTone,
    dictationLanguage,
    metadata,
    warnings,
    postprocessStart,
  }: {
    state: AppState;
    rawTranscript: string;
    toneId: Nullable<string>;
    capturedTone?: ToneSnapshot;
    dictationLanguage: string;
    metadata: PostProcessMetadata;
    warnings: string[];
    postprocessStart: number;
  },
): Promise<string> => {
  // Terminal provider failure (e.g. Cerebras 402) or network error. Degrade
  // to the deterministic local style so the user still gets styled output,
  // then record the failure. The LLM call really did fail, so
  // postProcessFailed stays true and the error category is kept; only the
  // returned text comes from the local path.
  //
  // A take the local rules cannot style has no fallback to run, and failing
  // it would cost the speaker text the ASR already produced, so that case is
  // delivered raw with the failure recorded.
  if (!isLocalLanguageSupported(dictationLanguage, metadata, false)) {
    return deliverUnstyledAfterProviderFailure(
      error,
      metadata,
      warnings,
      postprocessStart,
      rawTranscript,
    );
  }
  const fast = await applyFastLocalStyle({
    rawTranscript,
    toneId,
    capturedTone,
    metadata,
    warnings,
    reason: "llm-failed",
    dictionaryTerms: collectStyleDictionaryTerms(state),
    language: dictationLanguage,
    reportUnsupported: false,
  });
  if (fast !== null) {
    recordPostProcessFailure(
      error,
      metadata,
      warnings,
      postprocessStart,
      rawTranscript,
    );
    // The local transform produced usable output, so the transcript must
    // still be delivered. postProcessFailed gates insertion in the dictation
    // strategy, so leaving it true would send the styled text nowhere and
    // tell the user styling failed. The provider error is still recorded and
    // postProcessFallback marks the row as degraded.
    metadata.postProcessFailed = false;
    metadata.postProcessFallback = true;
    metadata.postprocessDurationMs = fast.fastDurationMs;
    warnings.push(
      "Fast local style applied instead of the LLM post-processor.",
    );
    return fast.styled;
  }

  // No fast fallback: return raw with failure metadata (dead-letter path)
  recordPostProcessFailure(
    error,
    metadata,
    warnings,
    postprocessStart,
    rawTranscript,
  );
  return rawTranscript;
};

/**
 * The captured name is the one the speaker picked. Reading the live tone would
 * attribute the run to whatever holds the id now, after a rename or a release.
 */
const resolveToneName = (
  state: AppState,
  toneId: Nullable<string>,
  capturedTone: ToneSnapshot | undefined,
): Nullable<string> =>
  capturedTone ? capturedTone.name : (getToneById(state, toneId)?.name ?? null);

/**
 * A named style that is gone must not be swapped for another one. The run
 * reports it and delivers the raw transcript, the way the local path reports a
 * style it cannot apply. A tone read that failed leaves the registry without
 * the user's styles, so absence is not proof of deletion and the report says
 * the style could not be loaded instead.
 */
const reportUnresolvedStyle = (
  state: AppState,
  metadata: PostProcessMetadata,
  warnings: string[],
  rawTranscript: string,
): string => {
  const reason =
    state.tones.userTonesComplete === false ? "unavailable" : "profile";
  markLocalModeUnsupported(metadata, reason);
  pushLocalUnsupportedWarning(reason, warnings);
  metadata.postProcessMode = "none";
  return rawTranscript;
};

const runPostProcessingRequest = async ({
  state,
  rawTranscript,
  toneId,
  capturedTone,
  dictationLanguageOverride,
  genRepo,
  genApiKeyId,
  genProvider,
  metadata,
  warnings,
  previousEditFailureCount,
}: RunPostProcessingRequestArgs): Promise<string> => {
  const dictationLanguage = await resolvePromptLanguage(
    state,
    dictationLanguageOverride,
  );
  const request = buildPostProcessingRequest(
    state,
    rawTranscript,
    toneId,
    dictationLanguage,
    capturedTone,
  );
  if (!request) {
    return reportUnresolvedStyle(state, metadata, warnings, rawTranscript);
  }

  // Attribution starts here, after the style resolved. Recorded earlier, a
  // deleted style still stamped the provider and key onto a run that never
  // contacted either.
  const toneName = resolveToneName(state, toneId, capturedTone);
  beginPostProcessingRequest({
    metadata,
    toneName,
    genApiKeyId,
    genProvider,
  });
  const { system, prompt, glossaryTruncated } = request;
  if (glossaryTruncated) {
    warnings.push(
      "Some dictionary entries were omitted from the post-processing glossary because the safe prompt budget was reached.",
    );
  }
  metadata.postProcessPrompt = prompt;
  getLogger().verbose(
    "Post-process language:",
    dictationLanguage,
    "toneName:",
    fallbackValue(toneName, "unknown"),
  );
  getLogger().verbose(
    "Post-process prompt length:",
    prompt.length,
    "system length:",
    system.length,
  );

  const postprocessStart = performance.now();
  getLogger().verbose("Calling LLM for post-processing");
  const maxTokens = getPostProcessMaxTokens(rawTranscript);
  getLogger().verbose(`Post-processing budget: maxTokens=${maxTokens}`);
  const postProcessAbort = new AbortController();
  try {
    const genOutput = await withTimeout(
      genRepo.generateText({
        system,
        prompt,
        jsonResponse: PROCESSED_TRANSCRIPTION_JSON_RESPONSE,
        maxTokens,
        reasoningEffort: POST_PROCESS_REASONING_EFFORT,
        signal: postProcessAbort.signal,
      }),
      POST_PROCESS_TIMEOUT_MS,
      "Post-processing request",
      () => postProcessAbort.abort(),
    );
    return applyPostProcessSuccess(
      genOutput,
      rawTranscript,
      metadata,
      warnings,
      postprocessStart,
      previousEditFailureCount,
    );
  } catch (error) {
    return recoverFromPostProcessFailure(error, {
      state,
      rawTranscript,
      toneId,
      capturedTone,
      dictationLanguage,
      metadata,
      warnings,
      postprocessStart,
    });
  } finally {
    // `withTimeout` aborts a hung request, but a provider can also reject
    // before its network work has fully unwound. Always signal completion so
    // every adapter receives the same cancellation boundary on success and
    // failure, without leaving a request to consume quota after this turn.
    postProcessAbort.abort();
  }
};

type RoutablePostProcessInput = Pick<
  PostProcessInput,
  "rawTranscript" | "toneId" | "capturedTone" | "onPolishStart"
> & { dictationLanguage: string };

const applyLocalModePostProcessing = async (
  {
    rawTranscript,
    toneId,
    capturedTone,
    dictationLanguage,
    onPolishStart,
  }: RoutablePostProcessInput,
  state: AppState,
  metadata: PostProcessMetadata,
  warnings: string[],
  reason: "local-mode" | "off" = "local-mode",
): Promise<string> => {
  onPolishStart?.();
  const local = await applyFastLocalStyle({
    rawTranscript,
    toneId,
    capturedTone,
    metadata,
    warnings,
    reason,
    dictionaryTerms: collectStyleDictionaryTerms(state),
    language: dictationLanguage,
    reportUnsupported: true,
  });
  if (local !== null) return local.styled;

  pushLocalUnsupportedWarning(
    metadata.postProcessUnsupportedLocalReason,
    warnings,
  );
  metadata.postProcessMode = "none";
  return rawTranscript;
};

const applyNoProviderFallback = async (
  {
    rawTranscript,
    toneId,
    capturedTone,
    dictationLanguage,
    onPolishStart,
  }: RoutablePostProcessInput,
  state: AppState,
  metadata: PostProcessMetadata,
  warnings: string[],
): Promise<string> => {
  const route = resolvePostProcessingRoute({
    transcript: rawTranscript,
    toneId,
    enabled: state.settings.fastStyleShortDictationsEnabled,
    language: dictationLanguage,
  });
  if (route.route !== "local") {
    getLogger().info(
      `No post-processing repo configured; leaving dictation unchanged (${route.reason})`,
    );
    metadata.postProcessMode = "none";
    if (
      route.reason === "api-non-english-dictation" &&
      !isLocalLanguageSupported(dictationLanguage, metadata, true)
    ) {
      pushLocalUnsupportedWarning("language", warnings);
    }
    return rawTranscript;
  }

  const fast = await applyFastLocalStyle({
    rawTranscript,
    toneId,
    capturedTone,
    metadata,
    warnings,
    reason: "short-input",
    dictionaryTerms: collectStyleDictionaryTerms(state),
    language: dictationLanguage,
    reportUnsupported: true,
  });
  if (fast !== null) {
    onPolishStart?.();
    return fast.styled;
  }
  getLogger().info("No post-processing repo configured, skipping");
  metadata.postProcessMode = "none";
  // The row holds raw ASR, and a retranscription that read this as a finished
  // styling pass would replace text the user already had polished. The attempt
  // records its own reason, so this only covers a path that reported none.
  if (!metadata.postProcessUnsupportedLocal) {
    markLocalModeUnsupported(metadata, "style");
  }
  // The style was left unapplied, so the reason reaches the person the same way
  // it does on the explicit Off path. Without this the transcript came back
  // unchanged and said nothing about why.
  pushLocalUnsupportedWarning(
    metadata.postProcessUnsupportedLocalReason,
    warnings,
  );
  return rawTranscript;
};

const applyShortInputRoute = async (
  {
    rawTranscript,
    toneId,
    capturedTone,
    dictationLanguage,
  }: RoutablePostProcessInput,
  state: AppState,
  metadata: PostProcessMetadata,
  warnings: string[],
): Promise<string | null> => {
  // A short English dictation in a prose style is styled by the local
  // transforms instead of the provider. The request carries the whole style
  // prompt and a reasoning-token floor, so the round trip costs the same for
  // three words as for three paragraphs; for three words it buys very little.
  // The decision and its reason are logged because the row records what ran,
  // not why.
  // The import path knows the file's language; a live dictation carries the
  // language the router resolved, the same way the transcription call did.
  const route = resolvePostProcessingRoute({
    transcript: rawTranscript,
    toneId,
    enabled: state.settings.fastStyleShortDictationsEnabled,
    language: dictationLanguage,
  });
  if (route.route !== "local") return null;

  getLogger().info(
    `Short dictation styled locally (${route.reason}), skipping the provider for tone=${toneId}, language=${dictationLanguage}`,
  );
  const fast = await applyFastLocalStyle({
    rawTranscript,
    toneId,
    capturedTone,
    metadata,
    warnings,
    reason: "short-input",
    dictionaryTerms: collectStyleDictionaryTerms(state),
    language: dictationLanguage,
    reportUnsupported: false,
  });
  // The local transform produced nothing usable (filler-only input, or a
  // throw). The provider is still configured and the user asked it to style
  // this dictation, so the request that was skipped is the fallback rather
  // than handing back raw text.
  if (fast !== null) return fast.styled;
  getLogger().info(
    "Short dictation produced no local output; falling back to the provider",
  );
  return null;
};

/**
 * Whether this take was promised on-device styling. A local style is an
 * explicit promise, so it runs locally even while API mode is selected, and a
 * local profile has no prompt to send.
 *
 * The route is fixed by what the take captured. A profile can be deleted while
 * the take is in flight, and a cloud style can later hold the same id, so
 * resolving the id again would send a take the person styled on device to a
 * provider. When no capture is available, a missing tone under a `local:` id is
 * still the proof, because only a deleted profile leaves that shape.
 */
/**
 * With no capture, a missing tone under a `local:` id is the proof, because only
 * a deleted profile leaves that shape. A cloud tone holding the id is still a
 * cloud style, so it keeps the provider route.
 */
const isDeletedLocalProfileTake = (
  tone: Nullable<Tone>,
  toneId: Nullable<string>,
): boolean =>
  tone === null && toneId !== null && parseLocalProfileToneId(toneId) !== null;

const isLocalStyledTake = (
  tone: Nullable<Tone>,
  {
    toneId,
    capturedTone,
  }: Pick<RoutablePostProcessInput, "toneId" | "capturedTone">,
  state: AppState,
): boolean => {
  // A capture answers for itself. Its kind was read while the style still
  // existed, so a deleted cloud style stays on the provider route and a deleted
  // local style stays on device, whatever holds the id now.
  if (capturedTone) return capturedTone.kind === "local";
  if (state.settings.aiPostProcessing.mode === "local") return true;
  return isLocalStyleTone(tone) || isDeletedLocalProfileTake(tone, toneId);
};

const applyPreProviderRoute = async (
  tone: Nullable<Tone>,
  input: RoutablePostProcessInput,
  state: AppState,
  metadata: PostProcessMetadata,
  warnings: string[],
): Promise<string | null> => {
  if (tone?.shouldDisablePostProcessing) {
    getLogger().info(`Post-processing disabled for tone=${input.toneId}`);
    metadata.postProcessMode = "none";
    return input.rawTranscript;
  }
  // An explicit Off must never reach a configured provider. Only the stored
  // "none" counts: a null mode is the state before preferences load, and this
  // route has always sent it to the provider.
  if (state.settings.aiPostProcessing.mode === "none") {
    return applyLocalModePostProcessing(
      input,
      state,
      metadata,
      warnings,
      "off",
    );
  }
  if (!isLocalStyledTake(tone, input, state)) {
    return null;
  }
  return applyLocalModePostProcessing(input, state, metadata, warnings);
};

const applyPostProcessing = async (
  input: PostProcessInput,
  state: AppState,
  metadata: PostProcessMetadata,
  warnings: string[],
): Promise<string> => {
  const { rawTranscript, toneId, onPolishStart } = input;
  // One resolution for every route. A keyboard-layout preference reaches the
  // local rules as the language the keyboard reports rather than as a sentinel
  // the English gate would reject. Every other preference passes through
  // untouched, so a dictation in an unsupported language stays non-English.
  const dictationLanguage = await resolveDictationLanguage(
    state,
    input.dictationLanguage,
  );
  // The keyboard read above awaits, and the person can switch the mode to Off
  // while it runs. Deciding the route from the state captured before that
  // await would send the transcript to a provider after an explicit Off, so the
  // route and everything it feeds read the settings as they are now.
  const current = getAppState();
  const tone = getToneById(current, toneId);
  // The capture travels with the tone id into every route below, so a style
  // rebound or replaced while this take was in flight cannot change what runs.
  const capturedTone = input.capturedTone;
  const routed = await applyPreProviderRoute(
    tone,
    {
      rawTranscript,
      toneId,
      capturedTone,
      dictationLanguage,
      onPolishStart,
    },
    current,
    metadata,
    warnings,
  );
  if (routed !== null) return routed;

  // Built only now, because its construction warns about a missing provider
  // key. A Local run never calls a provider, so that warning would be false.
  const gen = getGenerateTextRepo();
  warnings.push(...gen.warnings);

  if (!gen.repo) {
    return applyNoProviderFallback(
      {
        rawTranscript,
        toneId,
        capturedTone,
        dictationLanguage,
        onPolishStart,
      },
      current,
      metadata,
      warnings,
    );
  }
  onPolishStart?.();
  const shortInput = await applyShortInputRoute(
    {
      rawTranscript,
      toneId,
      capturedTone,
      dictationLanguage,
    },
    current,
    metadata,
    warnings,
  );
  if (shortInput !== null) return shortInput;

  return await runPostProcessingRequest({
    state: current,
    rawTranscript,
    toneId,
    capturedTone,
    dictationLanguageOverride: dictationLanguage,
    genRepo: gen.repo,
    genApiKeyId: gen.apiKeyId,
    genProvider: gen.provider,
    metadata,
    warnings,
    previousEditFailureCount: input.postProcessEditFailureCount,
  });
};

export const postProcessTranscript = async (
  input: PostProcessInput,
): Promise<PostProcessResult> => {
  const state = getAppState();

  const metadata: PostProcessMetadata = {};
  const warnings: string[] = [];

  const transcript = await applyPostProcessing(
    input,
    state,
    metadata,
    warnings,
  );

  if (metadata.postProcessMode !== "none") {
    markPipeline(input.trace, "polished");
  }

  return {
    transcript,
    warnings: dedup(warnings),
    metadata,
  };
};

export type StoreTranscriptionInput = {
  audio: StopRecordingResponse;
  rawTranscript: string | null;
  sanitizedTranscript: string | null;
  transcript: string | null;
  transcriptionMetadata: TranscribeAudioMetadata;
  postProcessMetadata: PostProcessMetadata;
  warnings: string[];
  remoteStatus?: "sent" | "received" | null;
  remoteDeviceId?: string | null;
  trace?: PipelineTrace | null;
  /**
   * Lifecycle trace of the utterance this row belongs to. The write runs after
   * the stop handoff, so its steps are marked on the trace it was handed rather
   * than on whichever recording is current when the queue reaches it.
   */
  lifecycle?: DictationLifecycleTrace | null;
  /** Captured when the utterance ended, not when the background write runs. */
  createdAt?: string;
  /**
   * Persistence decision at utterance end. If false, never write History even
   * if incognito/ephemeral is turned off before the background job runs.
   */
  persistAllowedAtCapture?: boolean;
};

export type StoreTranscriptionOutput = {
  transcription: Transcription | null;
  wordCount: number;
};

const getSampleCount = (samples: StopRecordingResponse["samples"]): number =>
  samples ? samples.length : 0;

const getWordsAdded = (transcript: string | null): number =>
  transcript ? countWords(transcript) : 0;

const recordIncognitoUsageWords = async (
  eventId: string,
  localDate: string,
  wordsAdded: number,
  lease: LocalDataWriteLease,
): Promise<void> => {
  if (wordsAdded <= 0) {
    return;
  }
  try {
    await recordUsageWordsAction(eventId, localDate, wordsAdded, lease);
  } catch (error) {
    getLogger().error("Failed to update usage metrics", error);
  }
};

// The caller keeps the transcription's local-data lease until this detached
// refresh settles. It reads profile state from SQLite and updates the in-memory
// store, so it must not outlive a clear and apply a pre-clear snapshot afterward.
const refreshUsageAfterSavedTranscription = async (): Promise<void> => {
  try {
    await refreshCurrentUser();
  } catch (error) {
    getLogger().warning(`Failed to refresh usage metrics: ${error}`);
  }
  notifyDailyActivityChanged();
};

const persistAudioSnapshot = async (
  transcriptionId: string,
  samples: number[] | Float32Array,
  sampleRate: number,
  lease: LocalDataWriteLease,
  lifecycle: DictationLifecycleTrace | null | undefined,
): Promise<TranscriptionAudioSnapshot | undefined> => {
  try {
    // Raw-body invoke: the samples cross IPC as packed f32 bytes with the id
    // in a header, the same framing `stop_recording` uses on the way out. A
    // JSON number array of this size costs hundreds of milliseconds to
    // serialize on long dictations and sits directly on the save path.
    const snapshot = await withLocalDataWrite(
      () =>
        invoke<TranscriptionAudioSnapshot>(
          "store_transcription_audio",
          encodeRecordedAudio(samples, sampleRate),
          { headers: { "x-transcription-id": transcriptionId } },
        ),
      lease,
    );
    recordDictationLifecycle(lifecycle, "audio-snapshot-saved");
    return snapshot;
  } catch (error) {
    getLogger().error("Failed to persist audio snapshot", error);
    return undefined;
  }
};

type BuildTranscriptionParams = {
  input: StoreTranscriptionInput;
  transcriptionId: string;
  audioSnapshot: TranscriptionAudioSnapshot | undefined;
  warnings: string[];
  recordingDurationMs: number | null;
  transcriptionFailed: boolean;
  createdAt: string;
  createdByUserId: string;
};

/** What the transcription leg recorded: model, device, prompt and key. */
const transcriptionLegFields = (
  input: StoreTranscriptionInput,
): Pick<
  Transcription,
  | "modelSize"
  | "inferenceDevice"
  | "sanitizedTranscript"
  | "transcriptionPrompt"
  | "transcriptionApiKeyId"
  | "transcriptionMode"
  | "transcriptionDurationMs"
> => ({
  modelSize: orNull(input.transcriptionMetadata.modelSize),
  inferenceDevice: orNull(input.transcriptionMetadata.inferenceDevice),
  sanitizedTranscript: orNull(input.sanitizedTranscript),
  transcriptionPrompt: orNull(input.transcriptionMetadata.transcriptionPrompt),
  transcriptionApiKeyId: orNull(
    input.transcriptionMetadata.transcriptionApiKeyId,
  ),
  transcriptionMode: orNull(input.transcriptionMetadata.transcriptionMode),
  transcriptionDurationMs: orNull(
    input.transcriptionMetadata.transcriptionDurationMs,
  ),
});

/** What the post-processing leg recorded, including its degraded sentinels. */
const postProcessLegFields = (
  input: StoreTranscriptionInput,
): Pick<
  Transcription,
  | "postProcessPrompt"
  | "postProcessApiKeyId"
  | "postProcessMode"
  | "postProcessDevice"
  | "postProcessModel"
  | "postProcessProvider"
  | "postProcessFailed"
  | "postProcessEditFailed"
  | "postProcessEditFailureCount"
  | "postProcessEditAutoRetryUsed"
  | "postProcessEditRetryToneId"
  | "postProcessEditRetryLanguageCode"
  | "postProcessEditRetryClaimCount"
  | "postProcessFallback"
  | "postProcessError"
  | "postprocessDurationMs"
> => {
  const metadata = input.postProcessMetadata;
  return {
    postProcessPrompt: orNull(metadata.postProcessPrompt),
    postProcessApiKeyId: orNull(metadata.postProcessApiKeyId),
    postProcessMode: orNull(metadata.postProcessMode),
    postProcessDevice: orNull(metadata.postProcessDevice),
    postProcessModel: orNull(metadata.postProcessModel),
    postProcessProvider: orNull(metadata.postProcessProvider),
    postProcessFailed: orNull(metadata.postProcessFailed),
    postProcessEditFailed: orNull(metadata.postProcessEditFailed),
    postProcessEditFailureCount: orNull(metadata.postProcessEditFailureCount),
    postProcessEditAutoRetryUsed: orNull(metadata.postProcessEditAutoRetryUsed),
    // Retry context is written only when a recovery pass claims the row.
    postProcessEditRetryToneId: null,
    postProcessEditRetryLanguageCode: null,
    postProcessEditRetryClaimCount: null,
    postProcessFallback: orNull(metadata.postProcessFallback),
    postProcessError: orNull(metadata.postProcessError),
    postprocessDurationMs: orNull(metadata.postprocessDurationMs),
  };
};

/** The text a failed run stores in place of a transcript it never produced. */
const storedTranscript = (
  input: StoreTranscriptionInput,
  transcriptionFailed: boolean,
): string => {
  if (transcriptionFailed) return "[Transcription Failed]";
  return input.transcript ?? "";
};

const buildTranscriptionRecord = ({
  input,
  transcriptionId,
  audioSnapshot,
  warnings,
  recordingDurationMs,
  transcriptionFailed,
  createdAt,
  createdByUserId,
}: BuildTranscriptionParams): Transcription => ({
  id: transcriptionId,
  transcript: storedTranscript(input, transcriptionFailed),
  createdAt,
  createdByUserId,
  isDeleted: false,
  audio: audioSnapshot,
  recordingDurationMs,
  ...transcriptionLegFields(input),
  rawTranscript: input.rawTranscript ?? input.transcript ?? "",
  ...postProcessLegFields(input),
  warnings: warnings.length > 0 ? warnings : null,
  remoteStatus: orNull(input.remoteStatus),
  remoteDeviceId: orNull(input.remoteDeviceId),
  // A failed transcription with its audio still on disk is a recording the
  // person can retry, so retention keeps it instead of counting it out of the
  // window. Without a snapshot there is nothing to retry, so it is not pending.
  recoveryPending: transcriptionFailed && audioSnapshot ? true : null,
});

const persistTranscription = async (
  transcription: Transcription,
  lease: LocalDataWriteLease,
  lifecycle: DictationLifecycleTrace | null | undefined,
): Promise<Transcription | null> => {
  try {
    const stored = await getTranscriptionRepo().createTranscription(
      transcription,
      lease,
      getPendingTranscriptionDeleteIds(),
    );
    recordDictationLifecycle(lifecycle, "history-row-created");
    produceAppState((draft) => {
      registerStoredTranscription(draft, stored.transcription);
      // Same write as the row registration: one render swaps the placeholder
      // for the real card, so the list never shows both or neither.
      finishPendingHistoryEntry(draft.transcriptions, stored.transcription.id);
    }, lease);
    // After the new row is registered, so an eviction can never take it back
    // out: the row this call saved is the newest, and it was protected natively.
    applyTranscriptionRetention(stored.evictedIds, [], lease);
    recordDictationLifecycle(lifecycle, "history-row-registered");
    return stored.transcription;
  } catch {
    getLogger().error("Could not confirm transcription save.");
    // A rejected response does not prove the native create did not commit.
    // A new dictation has a fresh ID, so blindly repeating it can duplicate it.
    showSnackbar(
      getIntl().formatMessage({
        defaultMessage:
          "Could not confirm that the transcript was saved. It may still be saved later; saving again could create a duplicate.",
      }),
      { mode: "error", duration: Infinity, compactScrollable: true },
    );
    return null;
  }
};

const countWarnings = (warnings: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const warning of warnings) {
    counts.set(warning, (counts.get(warning) ?? 0) + 1);
  }
  return counts;
};

const consumeWarningCount = (
  counts: Map<string, number>,
  warning: string,
): boolean => {
  const count = counts.get(warning) ?? 0;
  if (count === 0) return false;
  counts.set(warning, count - 1);
  return true;
};

const getAppendedWarnings = (
  previousWarnings: readonly string[],
  storedWarnings: readonly string[],
): string[] => {
  const previousCounts = countWarnings(previousWarnings);
  return storedWarnings.filter(
    (warning) => !consumeWarningCount(previousCounts, warning),
  );
};

const getUnappliedWarningCount = (
  previousCount: number,
  currentCount: number,
  appendedCount: number,
): number =>
  Math.max(0, appendedCount - Math.max(0, currentCount - previousCount));

const appendWarningOccurrences = (
  warnings: string[],
  warning: string,
  count: number,
): void => {
  for (let occurrence = 0; occurrence < count; occurrence += 1) {
    warnings.push(warning);
  }
};

const mergeWarningOccurrences = (
  warnings: string[],
  previousCounts: Map<string, number>,
  currentCounts: Map<string, number>,
  warning: string,
  appendedCount: number,
): void => {
  const missingCount = getUnappliedWarningCount(
    previousCounts.get(warning) ?? 0,
    currentCounts.get(warning) ?? 0,
    appendedCount,
  );
  appendWarningOccurrences(warnings, warning, missingCount);
};

const mergeAppendedWarnings = (
  previousWarnings: readonly string[],
  currentWarnings: readonly string[] | null | undefined,
  appendedWarnings: readonly string[],
): string[] => {
  const merged = [...(currentWarnings ?? [])];
  const previousCounts = countWarnings(previousWarnings);
  const currentCounts = countWarnings(merged);
  const appendedCounts = countWarnings(appendedWarnings);

  for (const [warning, appendedCount] of appendedCounts) {
    mergeWarningOccurrences(
      merged,
      previousCounts,
      currentCounts,
      warning,
      appendedCount,
    );
  }
  return merged;
};

/**
 * Attach warnings to an already-persisted row.
 *
 * History persistence starts concurrently with output delivery (see the
 * dictation strategy), so a failure the delivery reports after the row is
 * written cannot ride on the original store call the way it does on the
 * serial path. This closes that gap: the row ends up carrying the same
 * warnings either way. A row that vanished in between (deleted, or never
 * persisted because persistence is suppressed) is simply skipped.
 */
export const appendTranscriptionWarnings = async (
  transcriptionId: string,
  warnings: string[],
): Promise<void> => {
  if (warnings.length === 0) return;
  const existing = getAppState().transcriptionById[transcriptionId];
  if (!existing) return;
  const previousWarnings = [...(existing.warnings ?? [])];
  try {
    const storedWarnings = await getTranscriptionRepo().appendWarnings(
      transcriptionId,
      warnings,
    );
    const appendedWarnings = getAppendedWarnings(
      previousWarnings,
      storedWarnings,
    );
    if (appendedWarnings.length === 0) return;
    produceAppState((draft) => {
      const current = draft.transcriptionById[transcriptionId];
      if (!current) return;
      current.warnings = mergeAppendedWarnings(
        previousWarnings,
        current.warnings,
        appendedWarnings,
      );
    });
  } catch (error) {
    getLogger().error("Failed to append transcription warnings", error);
  }
};

const purgeStaleAudioSnapshots = async (
  lease: LocalDataWriteLease,
): Promise<void> => {
  try {
    const report = await getTranscriptionRepo().purgeStaleAudio(
      lease,
      getPendingTranscriptionDeleteIds(),
    );
    applyTranscriptionRetention(
      report.evictedIds,
      report.clearedAudioIds,
      lease,
    );
  } catch (error) {
    getLogger().error("Failed to purge stale audio snapshots", error);
  }
};

const shouldStoreRecording = (
  rate: number,
  sampleCount: number,
  hasText: boolean,
  transcriptionFailed: boolean,
): boolean => {
  if (rate <= 0 || sampleCount === 0) {
    if (hasText) {
      getLogger().warning(
        `Storing text record with empty audio (rate=${rate}, sampleCount=${sampleCount})`,
      );
    } else if (transcriptionFailed) {
      getLogger().warning(
        `Storing transcription-failure marker (rate=${rate}, sampleCount=${sampleCount})`,
      );
    } else {
      getLogger().warning(
        `Skipping store: rate=${rate}, sampleCount=${sampleCount}`,
      );
      return false;
    }
  }
  return true;
};

const readAudioPayload = (
  audio: StoreTranscriptionInput["audio"],
): { rate: number; sampleCount: number } | null => {
  const rate = audio.sampleRate;
  if (rate == null || !Number.isFinite(rate)) {
    getLogger().error("Received audio payload without sample rate");
    showErrorSnackbar("Recording missing sample rate. Please try again.");
    return null;
  }
  return { rate, sampleCount: getSampleCount(audio.samples) };
};

type StorePlan = {
  input: StoreTranscriptionInput;
  lease: LocalDataWriteLease;
  deferWriteReleaseUntil: (write: Promise<void>) => void;
  transcriptionId: string;
  wordsAdded: number;
  transcriptionFailed: boolean;
  rate: number;
  sampleCount: number;
  state: AppState;
};

const EMPTY_STORE_RESULT: StoreTranscriptionOutput = {
  transcription: null,
  wordCount: 0,
};

const recordSuppressedUsage = (plan: StorePlan): StoreTranscriptionOutput => {
  const { input, lease, wordsAdded, transcriptionFailed } = plan;
  const { incognitoEnabled, includeInStats } = readStoragePreferences(
    plan.state,
  );
  getLogger().verbose(
    `Persistence suppressed: skipping storage (incognito=${incognitoEnabled}, includeInStats=${includeInStats}, words=${wordsAdded})`,
  );
  if (
    shouldRecordSuppressedUsage({
      wordsAdded,
      transcriptionFailed,
      remoteStatus: input.remoteStatus,
      includeInStats,
      incognitoEnabled,
      ephemeralSessionActive: isEphemeralSessionActive(),
    })
  ) {
    // Counting words is an incognito-only option, and an ephemeral session
    // never opted into usage statistics. Incognito has no saved row for a
    // later backfill, so opted-in usage is best-effort: keep the profile
    // write detached from the stop path so the pill accepts another click,
    // but hold its clear lease until it settles.
    plan.deferWriteReleaseUntil(
      recordIncognitoUsageWords(
        plan.transcriptionId,
        toLocalDateKey(new Date()),
        wordsAdded,
        lease,
      ),
    );
  }
  return { transcription: null, wordCount: wordsAdded };
};

/**
 * Why a stored row has no audio snapshot, as a stable warning code, or null
 * when the absence is an intentional privacy decision the row already
 * explains.
 *
 * A failed write and an empty capture must not be indistinguishable from
 * preserve-audio-off on a failed transcription. The details dialog resolves
 * the code to a localized message; the raw IPC error stays in the log, where
 * `persistAudioSnapshot` already put it.
 */
const getAudioSnapshotLossWarning = (input: {
  persistAudio: boolean;
  hasSnapshot: boolean;
  transcriptionFailed: boolean;
  preserveAudioOnFailure: boolean;
  rate: number;
  sampleCount: number;
}): TranscriptionAudioWarningCode | null => {
  if (input.hasSnapshot) {
    return null;
  }
  if (input.persistAudio) {
    return TRANSCRIPTION_AUDIO_WARNING_CODES.saveFailed;
  }
  if (input.transcriptionFailed && !input.preserveAudioOnFailure) {
    return null;
  }
  if (input.rate <= 0 || input.sampleCount === 0) {
    return TRANSCRIPTION_AUDIO_WARNING_CODES.missing;
  }
  return null;
};

/** The recorded samples, in the shape the snapshot command takes. */
const snapshotSamples = (plan: StorePlan): Float32Array => {
  // A typed array is what the History queue already copied, and it is what
  // `encodeRecordedAudio` wants. A plain number array costs a boxed copy of
  // every sample plus an element-by-element coercion in the encoder, on the
  // thread that has to answer the next pill click.
  return toSampleBuffer(plan.input.audio.samples);
};

/**
 * Decide whether this run stores its audio, write the snapshot when it does,
 * and report the warning when a snapshot the user asked for is not there.
 */
const prepareStoreAudio = async (
  plan: StorePlan,
): Promise<{
  audioSnapshot: TranscriptionAudioSnapshot | undefined;
  warnings: string[];
}> => {
  const { rate, sampleCount, transcriptionFailed } = plan;
  const { preserveAudioOnFailure } = readStoragePreferences(plan.state);
  const persistAudio = shouldPersistAudioSnapshot({
    rate,
    sampleCount,
    transcriptionFailed,
    preserveAudioOnFailure,
  });
  const audioSnapshot = persistAudio
    ? await persistAudioSnapshot(
        plan.transcriptionId,
        snapshotSamples(plan),
        rate,
        plan.lease,
        plan.input.lifecycle,
      )
    : undefined;
  const audioLossWarning = getAudioSnapshotLossWarning({
    persistAudio,
    hasSnapshot: audioSnapshot !== undefined,
    transcriptionFailed,
    preserveAudioOnFailure,
    rate,
    sampleCount,
  });
  const warnings =
    audioLossWarning && !plan.input.warnings.includes(audioLossWarning)
      ? [...plan.input.warnings, audioLossWarning]
      : plan.input.warnings;
  return { audioSnapshot, warnings };
};

/**
 * `transcription_create` commits this row, its live usage event, and the
 * profile counters in one SQLite transaction. Refreshing frontend state and
 * notifying the heatmap are presentation work only. Keep them detached while
 * the stop path remains locked; the next dashboard refresh can read the durable
 * profile and activity aggregate if this refresh fails or the app exits.
 */
const schedulePostSaveWork = (
  plan: StorePlan,
  storedTranscription: Transcription,
): void => {
  if (
    shouldRefreshUsageAfterSave({
      wordsAdded: plan.wordsAdded,
      transcriptionFailed: plan.transcriptionFailed,
      remoteStatus: storedTranscription.remoteStatus,
    })
  ) {
    plan.deferWriteReleaseUntil(refreshUsageAfterSavedTranscription());
  }
  plan.deferWriteReleaseUntil(purgeStaleAudioSnapshots(plan.lease));
};

/**
 * A row the store refused. Housekeeping is deliberately not awaited: a sweep
 * that hangs would hold the write lease for as long as it takes, so it runs on
 * its own and the failed row is already accounted for. A pill click cannot land
 * during it, because the stop gate stays held until the stop has finished
 * unwinding and the pill is not told idle before that.
 */
const abandonStoredRow = (
  plan: StorePlan,
  audioSnapshot: TranscriptionAudioSnapshot | undefined,
): StoreTranscriptionOutput => {
  if (audioSnapshot) {
    plan.deferWriteReleaseUntil(purgeStaleAudioSnapshots(plan.lease));
  }
  return EMPTY_STORE_RESULT;
};

const recordProviderTiming = (
  input: StoreTranscriptionInput,
  lease: LocalDataWriteLease,
): void => {
  markPipeline(input.trace, "persisted");
  const summary = summarizePipeline(input.trace);
  if (!summary) {
    return;
  }
  const providerKey = buildProviderTimingKey(
    input.transcriptionMetadata,
    input.postProcessMetadata,
  );
  produceAppState((draft) => {
    draft.local.providerTiming[providerKey] = appendTimingSample(
      draft.local.providerTiming[providerKey],
      summary,
    );
  }, lease);
};

const persistStoredRow = async (
  plan: StorePlan,
): Promise<StoreTranscriptionOutput> => {
  const { input, lease, rate, sampleCount, transcriptionFailed } = plan;
  const createdAt = input.createdAt ?? dayjs().toISOString();
  // Persistence has started: the audio snapshot and the row write below are the
  // wait the History placeholder covers. Everything that decides against a row
  // (privacy, an empty capture, a bad rate) has already returned, so this entry
  // always names a row that is really on its way.
  produceAppState((draft) => {
    beginPendingHistoryEntry(draft.transcriptions, {
      id: plan.transcriptionId,
      createdAt,
    });
  }, lease);
  try {
    const { audioSnapshot, warnings } = await prepareStoreAudio(plan);
    const transcription = buildTranscriptionRecord({
      input,
      transcriptionId: plan.transcriptionId,
      audioSnapshot,
      warnings,
      recordingDurationMs: getRecordingDurationMs(sampleCount, rate),
      transcriptionFailed,
      createdAt,
      createdByUserId: getMyEffectiveUserId(plan.state),
    });
    const storedTranscription = await persistTranscription(
      transcription,
      lease,
      input.lifecycle,
    );
    if (!storedTranscription) {
      return abandonStoredRow(plan, audioSnapshot);
    }
    schedulePostSaveWork(plan, storedTranscription);
    recordProviderTiming(input, lease);
    return { transcription: storedTranscription, wordCount: plan.wordsAdded };
  } finally {
    // The success path removed the entry with the row registration; this covers a
    // failed or abandoned write, and a refused lease during a local-data clear.
    produceAppState((draft) => {
      finishPendingHistoryEntry(draft.transcriptions, plan.transcriptionId);
    });
  }
};

const storeTranscriptionWithWriteLease = async (
  input: StoreTranscriptionInput,
  lease: LocalDataWriteLease,
  deferWriteReleaseUntil: (write: Promise<void>) => void,
): Promise<StoreTranscriptionOutput> => {
  getLogger().verbose("Storing transcription record");
  const payload = readAudioPayload(input.audio);
  if (!payload) {
    return EMPTY_STORE_RESULT;
  }
  const { rate, sampleCount } = payload;

  const hasText = Boolean(
    input.rawTranscript && input.rawTranscript.length > 0,
  );
  const transcriptionFailed =
    input.rawTranscript === null && input.warnings.length > 0;

  if (!shouldStoreRecording(rate, sampleCount, hasText, transcriptionFailed)) {
    return EMPTY_STORE_RESULT;
  }

  const plan: StorePlan = {
    input,
    lease,
    deferWriteReleaseUntil,
    transcriptionId: createId(),
    wordsAdded: getWordsAdded(input.transcript),
    transcriptionFailed,
    rate,
    sampleCount,
    state: getAppState(),
  };

  if (!isPersistenceAllowed() || input.persistAllowedAtCapture === false) {
    return recordSuppressedUsage(plan);
  }

  return persistStoredRow(plan);
};

export const storeTranscription = async (
  input: StoreTranscriptionInput,
): Promise<StoreTranscriptionOutput> => {
  // The queued job starts here, which is the moment the stop path stopped
  // waiting for it. Recording it separates queue wait from native write time in
  // a lifecycle trace.
  recordDictationLifecycle(input.lifecycle, "history-persist-started");
  const releaseWrite = beginLocalDataWrite();
  if (!releaseWrite) return { transcription: null, wordCount: 0 };

  let operationFinished = false;
  let detachedWrites = 0;
  let released = false;
  const releaseWhenReady = (): void => {
    if (operationFinished && detachedWrites === 0 && !released) {
      released = true;
      releaseWrite();
    }
  };
  const deferWriteReleaseUntil = (write: Promise<void>): void => {
    detachedWrites += 1;
    write.then(
      () => {
        detachedWrites -= 1;
        releaseWhenReady();
      },
      (error: unknown) => {
        getLogger().error("Detached transcription write failed", error);
        detachedWrites -= 1;
        releaseWhenReady();
      },
    );
  };

  try {
    return await storeTranscriptionWithWriteLease(
      input,
      releaseWrite.lease,
      deferWriteReleaseUntil,
    );
  } finally {
    operationFinished = true;
    releaseWhenReady();
  }
};
