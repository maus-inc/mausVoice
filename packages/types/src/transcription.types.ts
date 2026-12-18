import { PostProcessingRunMode, TranscriptionMode } from "./common.types";

export type Transcription = {
  id: string;
  createdAt: string;
  createdByUserId: string;
  transcript: string;
  isDeleted: boolean;
  audio?: TranscriptionAudioSnapshot;
  recordingDurationMs?: number | null;
  modelSize?: string | null;
  inferenceDevice?: string | null;
  rawTranscript?: string | null;
  sanitizedTranscript?: string | null;
  transcriptionPrompt?: string | null;
  postProcessPrompt?: string | null;
  transcriptionApiKeyId?: string | null;
  postProcessApiKeyId?: string | null;
  transcriptionMode?: TranscriptionMode | null;
  postProcessMode?: PostProcessingRunMode | null;
  postProcessDevice?: string | null;
  postProcessModel?: string | null;
  postProcessProvider?: string | null;
  postProcessFailed?: boolean | null;
  postProcessEditFailed?: boolean | null;
  postProcessEditFailureCount?: number | null;
  postProcessEditAutoRetryUsed?: boolean | null;
  /** Tone the claimed recovery pass restyles with; empty string records "none". */
  postProcessEditRetryToneId?: string | null;
  /** Language the claimed recovery pass retranscribes with; empty string records "none". */
  postProcessEditRetryLanguageCode?: string | null;
  /** Failure count the recovery claim was written at, so a restart can match it. */
  postProcessEditRetryClaimCount?: number | null;
  postProcessFallback?: boolean | null;
  postProcessError?: string | null;
  transcriptionDurationMs?: number | null;
  postprocessDurationMs?: number | null;
  warnings?: string[] | null;
  remoteStatus?: "sent" | "received" | null;
  remoteDeviceId?: string | null;
};

export type TranscriptionAudioSnapshot = {
  filePath: string;
  durationMs: number;
};
