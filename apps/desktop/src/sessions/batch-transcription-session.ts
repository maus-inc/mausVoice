import { showToast } from "../actions/toast.actions";
import {
  type TranscribeAudioResult,
  transcribeAudio,
} from "../actions/transcribe.actions";
import {
  RecordingSessionOptions,
  StopRecordingResponse,
  TranscriptionSession,
  TranscriptionSessionResult,
} from "../types/transcription-session.types";
import { concreteLanguageOrUndefined } from "../utils/language.utils";
import { getLogger } from "../utils/log.utils";
import {
  PauseChunkedPretranscriber,
  type PauseChunkingConfig,
  type PretranscriptionResult,
} from "./pause-chunked-pretranscriber";
import { SessionAbortScope } from "./session-abort-scope";
import { readableRecording } from "./whole-recording.utils";

/**
 * Cloud requests are billed and rate limited per call (Groq bills a 10 s
 * minimum), so spans stay well above that while keeping the post-stop tail
 * short.
 */
const CLOUD_PRETRANSCRIPTION: PauseChunkingConfig = {
  minChunkSec: 12,
  minPauseMs: 450,
};

/**
 * Whisper pads every call to a 30 s window, so local spans close to that
 * length avoid paying for extra encoder passes.
 */
export const LOCAL_PRETRANSCRIPTION: PauseChunkingConfig = {
  minChunkSec: 24,
  minPauseMs: 450,
};

type PretranscriptionOptions = {
  config: PauseChunkingConfig;
  hallucinationFilterEnabled?: boolean;
  /** The language the recording was started in, not the one live now. */
  dictationLanguage?: string | null;
  /** Pins fallback requests to the provider selected when this take began. */
  transcriptionPrefsSnapshot?: NonNullable<
    RecordingSessionOptions["transcriptionPrefsSnapshot"]
  >;
  /** Which transcript field represents a span; mirrors the session's whole-recording path. */
  selectText: (result: TranscribeAudioResult) => string;
};

/**
 * Pretranscriber backed by the regular `transcribeAudio` action, so every
 * span goes through the same provider dispatch, prompt, silence gate, and
 * hallucination handling as a whole-recording request.
 */
export const createActionPretranscriber = (
  sampleRate: number,
  {
    config,
    hallucinationFilterEnabled,
    dictationLanguage,
    transcriptionPrefsSnapshot,
    selectText,
  }: PretranscriptionOptions,
): PauseChunkedPretranscriber =>
  new PauseChunkedPretranscriber(
    sampleRate,
    async (samples, rate, signal) => {
      const result = await transcribeAudio({
        samples,
        sampleRate: rate,
        hallucinationFilterEnabled,
        // A detached take's spans are still being produced after the pill was
        // freed, so the language is the recording's, captured at its start.
        dictationLanguage: concreteLanguageOrUndefined(dictationLanguage),
        transcriptionPrefsSnapshot,
        signal,
      });
      return {
        text: selectText(result),
        metadata: result.metadata,
        warnings: result.warnings,
      };
    },
    config,
  );

export const logPretranscription = (
  label: string,
  result: PretranscriptionResult,
  waitMs: number,
): void => {
  getLogger().info(
    `[${label}] pretranscribed ${result.chunkCount} spans; post-stop wait ${Math.round(waitMs)}ms (${result.text.length} chars)`,
  );
};

/**
 * Returned instead of a transcript when there is nothing to send or the run
 * was cancelled. Built fresh per call so a caller mutating the result cannot
 * reach another caller's object.
 */
const emptyResult = (): TranscriptionSessionResult => ({
  rawTranscript: null,
  metadata: {},
  warnings: [],
});

/**
 * Batch transcription session. Audio is transcribed with one request after
 * recording stops, except that long recordings are pretranscribed at natural
 * pauses while the user speaks so only the tail remains at stop.
 * Only handles transcription, not post-processing.
 */
type WholeRecordingOptions = {
  toneId?: string | null;
} & RecordingSessionOptions;

export class BatchTranscriptionSession implements TranscriptionSession {
  private pretranscriber: PauseChunkedPretranscriber | null = null;
  private transcriptionPrefsSnapshot: RecordingSessionOptions["transcriptionPrefsSnapshot"];
  /** Per recording, not per session instance: `onRecordingStart` re-arms it. */
  private abortScope = new SessionAbortScope();

  onRecordingStart(
    sampleRate: number,
    _signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void> {
    this.resetForRecording();
    this.transcriptionPrefsSnapshot = options?.transcriptionPrefsSnapshot;
    this.pretranscriber = createActionPretranscriber(sampleRate, {
      config: CLOUD_PRETRANSCRIPTION,
      dictationLanguage: options?.dictationLanguage,
      transcriptionPrefsSnapshot: this.transcriptionPrefsSnapshot,
      selectText: (result) => result.rawTranscript,
    });
    return Promise.resolve();
  }

  /**
   * The component owns the `audio_chunk` registration and supplies the
   * absolute sample index, which the pretranscriber needs to align the live
   * stream with the final recording.
   */
  writeAudioChunk(chunk: Float32Array, offset: number): void {
    this.pretranscriber?.push(chunk, offset);
  }

  async finalize(
    audio: StopRecordingResponse,
    options?: { toneId?: string | null } & RecordingSessionOptions,
  ): Promise<TranscriptionSessionResult> {
    try {
      const pretranscriber = this.pretranscriber;
      const pretranscribed = await this.finishPretranscription(audio);
      if (pretranscribed) return pretranscribed;
      // Cancelled mid-finalize: don't pay for a whole-recording request nobody reads.
      if (pretranscriber?.isDisposed || this.abortScope.isAborted) {
        return emptyResult();
      }
      return await this.transcribeWholeRecording(audio, options);
    } finally {
      this.cleanup();
    }
  }

  /** Tears down the previous recording and gives this one a live abort scope. */
  private resetForRecording(): void {
    this.cleanup();
    this.abortScope = new SessionAbortScope();
  }

  cleanup(): void {
    this.abortScope = this.abortScope.retire();
    this.pretranscriber?.dispose();
    this.pretranscriber = null;
    this.transcriptionPrefsSnapshot = undefined;
  }

  supportsStreaming(): boolean {
    return false;
  }

  setInterimResultCallback(): void {}

  private async finishPretranscription(
    audio: StopRecordingResponse,
  ): Promise<TranscriptionSessionResult | null> {
    const pretranscriber = this.pretranscriber;
    if (!pretranscriber || pretranscriber.chunkCount === 0) return null;
    // `finish` seals the pretranscriber, so chunks that arrive while the tail
    // transcribes are ignored without tearing the component's listener down.
    const started = performance.now();
    const result = await pretranscriber.finish(audio);
    if (!result) {
      getLogger().warning(
        "Batch session: pretranscription unusable, transcribing the whole recording",
      );
      return null;
    }
    logPretranscription("batch", result, performance.now() - started);
    return {
      rawTranscript: result.text,
      metadata: result.metadata,
      warnings: result.warnings,
    };
  }

  private requestWholeRecordingTranscription(
    samples: number[] | Float32Array,
    sampleRate: number,
    options?: WholeRecordingOptions,
  ): Promise<TranscribeAudioResult> {
    return transcribeAudio({
      samples,
      sampleRate,
      toneId: options?.toneId ?? null,
      // Use the take's captured language and provider even if a detached take
      // finishes after the user has changed settings.
      dictationLanguage: concreteLanguageOrUndefined(
        options?.dictationLanguage,
      ),
      transcriptionPrefsSnapshot:
        options?.transcriptionPrefsSnapshot ?? this.transcriptionPrefsSnapshot,
      signal: this.abortScope.signal,
    });
  }

  private async transcribeWholeRecording(
    audio: StopRecordingResponse,
    options?: WholeRecordingOptions,
  ): Promise<TranscriptionSessionResult> {
    const payload = readableRecording(audio);
    if (!payload) {
      getLogger().warning(
        `Batch session: skipping transcription (rate=${audio.sampleRate}, samples=${audio.samples?.length ?? 0})`,
      );
      return emptyResult();
    }

    const warnings: string[] = [];

    try {
      getLogger().info(
        `Batch transcription: ${payload.samples.length} samples at ${payload.rate}Hz`,
      );
      const result = await this.requestWholeRecordingTranscription(
        payload.samples,
        payload.rate,
        options,
      );

      getLogger().info(
        `Batch transcription result: ${result.rawTranscript.length} chars`,
      );
      return {
        rawTranscript: result.rawTranscript,
        metadata: result.metadata,
        warnings: [...warnings, ...result.warnings],
      };
    } catch (error) {
      // A discard aborts the request on purpose. That is not a failure, so it
      // must not reach the user as "Transcription failed".
      if (this.abortScope.isAborted) {
        getLogger().info(
          "Batch transcription cancelled: the dictation was discarded",
        );
        return emptyResult();
      }
      getLogger().error(`Failed to transcribe audio: ${error}`);
      const message = String(error);
      if (message) {
        warnings.push(`Transcription failed: ${message}`);
        showToast({
          message: "Transcription failed",
          toastType: "error",
        });
      }

      return {
        rawTranscript: null,
        metadata: {},
        warnings,
      };
    }
  }
}
