import type { AppState } from "../state/app.state";
import type {
  PostProcessMetadata,
  TranscribeAudioMetadata,
} from "../types/transcription-metadata.types";
import { orFalse } from "../utils/nullable.utils";
type RemoteStatus = "sent" | "received" | null | undefined;

export type StoragePreferences = {
  incognitoEnabled: boolean;
  includeInStats: boolean;
  preserveAudioOnFailure: boolean;
};

export const readStoragePreferences = (state: AppState): StoragePreferences => {
  const prefs = state.userPrefs;
  return {
    incognitoEnabled: orFalse(prefs?.incognitoModeEnabled),
    includeInStats: orFalse(prefs?.incognitoModeIncludeInStats),
    preserveAudioOnFailure: prefs?.preserveAudioOnFailure ?? true,
  };
};

/**
 * Counting words is an incognito-only option, and an ephemeral session never
 * opted into usage statistics. A received utterance was counted remotely.
 */
export const shouldRecordSuppressedUsage = (input: {
  wordsAdded: number;
  transcriptionFailed: boolean;
  remoteStatus: RemoteStatus;
  includeInStats: boolean;
  incognitoEnabled: boolean;
  ephemeralSessionActive: boolean;
}): boolean =>
  input.wordsAdded > 0 &&
  !input.transcriptionFailed &&
  input.remoteStatus !== "received" &&
  input.includeInStats &&
  input.incognitoEnabled &&
  !input.ephemeralSessionActive;

// The recording header reserves the high u32 bit for capture failure.
const isValidRecordingRate = (rate: number): boolean =>
  Number.isInteger(rate) && rate > 0 && rate <= 0x7fffffff;

/** Captured PCM timing is independent of snapshot persistence and inference time. */
export const getRecordingDurationMs = (
  sampleCount: number,
  rate: number,
): number | null => {
  if (
    !Number.isSafeInteger(sampleCount) ||
    sampleCount <= 0 ||
    !isValidRecordingRate(rate)
  )
    return null;
  const durationMs = Math.round((sampleCount / rate) * 1000);
  return Number.isSafeInteger(durationMs) && durationMs > 0 ? durationMs : null;
};

/**
 * A failed recording keeps its WAV only when the user opted in, so no audio
 * file is left on disk with no row pointing at it.
 */
export const shouldPersistAudioSnapshot = (input: {
  rate: number;
  sampleCount: number;
  transcriptionFailed: boolean;
  preserveAudioOnFailure: boolean;
}): boolean =>
  isValidRecordingRate(input.rate) &&
  input.sampleCount > 0 &&
  !(input.transcriptionFailed && !input.preserveAudioOnFailure);

/**
 * Stable codes for the audio-loss warnings a stored row can carry. The row
 * persists the code, never prose, and the transcription details dialog
 * resolves it to a localized message — the same contract the API key
 * warnings use. Anything else in the warnings column stays verbatim.
 */
export const TRANSCRIPTION_AUDIO_WARNING_CODES = {
  saveFailed: "audio_snapshot_save_failed",
  missing: "audio_snapshot_missing",
} as const;

export type TranscriptionAudioWarningCode =
  (typeof TRANSCRIPTION_AUDIO_WARNING_CODES)[keyof typeof TRANSCRIPTION_AUDIO_WARNING_CODES];

/** Only a saved, locally counted utterance needs the usage refresh. */
export const shouldRefreshUsageAfterSave = (input: {
  wordsAdded: number;
  transcriptionFailed: boolean;
  remoteStatus: RemoteStatus;
}): boolean =>
  input.wordsAdded > 0 &&
  !input.transcriptionFailed &&
  input.remoteStatus !== "received";

export const buildProviderTimingKey = (
  transcription: TranscribeAudioMetadata,
  postProcess: PostProcessMetadata,
): string =>
  [
    transcription.transcriptionMode ?? "unknown",
    transcription.modelSize ?? "",
    transcription.inferenceDevice ?? "",
    postProcess.postProcessMode ?? "",
  ].join("|");
