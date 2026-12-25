import type {
  PostProcessMetadata,
  TranscribeAudioMetadata,
} from "./transcription-metadata.types";
import type { StopRecordingResponse } from "./recording.types";
import type { ApiTranscriptionPrefs } from "./transcription-prefs.types";

export type { StopRecordingResponse } from "./recording.types";

export type TranscriptionSessionResult = {
  rawTranscript: string | null;
  processedTranscript?: string | null;
  metadata: TranscribeAudioMetadata;
  postProcessMetadata?: PostProcessMetadata;
  warnings: string[];
};

export type InterimResultCallback = (segment: string) => void;

/**
 * What a recording was started with, carried to the session so its requests do
 * not read the live settings later.
 *
 * A take can outlive the pill: its stop detaches, the user starts the next
 * recording, and only then does this one reach the provider. The language is
 * part of the recording, not of the moment its audio happens to be uploaded --
 * a take recorded with the French shortcut must not be transcribed as English
 * because the user's next recording is English.
 */
export type RecordingSessionOptions = {
  dictationLanguage?: string | null;
  /** API selection captured at take start so a later fallback cannot switch providers. */
  transcriptionPrefsSnapshot?: ApiTranscriptionPrefs;
};

export interface TranscriptionSession {
  /** Runs before the microphone opens, so audio from the first instant is observable. */
  onBeforeRecordingStart?(): Promise<void>;
  onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void>;
  finalize(
    audio: StopRecordingResponse,
    options?: RecordingSessionOptions,
  ): Promise<TranscriptionSessionResult>;
  /**
   * Stops an in-flight finalize. The application's outer bound calls this when
   * it stops waiting, so the provider request is aborted and a local sidecar can
   * cancel native inference instead of leaving it running with no owner.
   */
  cancel?(): void;
  cleanup(): void;
  /** Whether the session exposes committed interim transcript segments to the UI. */
  supportsStreaming(): boolean;
  /** Whether finalize() uses the complete captured stop waveform via batch transcription. */
  readonly usesCapturedAudioForFinalize?: boolean;
  /**
   * Accepts one ordered live-audio chunk. `offset` is the chunk's absolute
   * sample index in the recording, so a session that aligns the live stream
   * against the final recording can reject a gap instead of guessing. Sessions
   * may retain the typed array, so callers must not mutate it after this call.
   * Calls after finalization or cleanup are no-ops.
   */
  writeAudioChunk?: (chunk: Float32Array, offset: number) => void;
  /** Optional startup/replay backpressure for sessions with bounded send queues. */
  waitForAudioDrain?(): Promise<boolean>;
  /** Provider-owned hard limit, measured as wall-clock time from recording start. */
  getMaximumRecordingDurationMs?(): number;
  setInterimResultCallback(callback: InterimResultCallback): void;
}
