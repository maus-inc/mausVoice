import type { UnlistenFn } from "@tauri-apps/api/event";
import { transcribeAudio } from "../actions/transcribe.actions";
import { getAppState } from "../store";
import { concreteLanguageOrUndefined } from "../utils/language.utils";
import {
  RecordingSessionOptions,
  StopRecordingResponse,
  TranscriptionSession,
  TranscriptionSessionResult,
} from "../types/transcription-session.types";
import {
  isGpuPreferredTranscriptionDevice,
  normalizeLocalWhisperModel,
} from "../utils/local-transcription.utils";
import { getLocalTranscriptionSidecarManager } from "../sidecars";
import { getLogger } from "../utils/log.utils";
import {
  buildLocalizedTranscriptionPrompt,
  collectDictionaryEntries,
} from "../utils/prompt.utils";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import {
  listenToAudioChunks,
  matchesAudioChunkAdmission,
  type AudioChunkAdmission,
} from "./audio-chunk-events";
import {
  createAudioChunkStartupBuffer,
  type AudioChunkStartupBuffer,
} from "../utils/audio-chunk-startup-buffer";
import {
  createActionPretranscriber,
  LOCAL_PRETRANSCRIPTION,
  logPretranscription,
} from "./batch-transcription-session";
import type { PauseChunkedPretranscriber } from "./pause-chunked-pretranscriber";
import { SessionAbortScope } from "./session-abort-scope";

// Bounds the startup buffer's memory. The capture rate is unknown when the
// buffer starts, so the cap is in samples: 30 s at 48 kHz, longer at lower
// rates (90 s at 16 kHz). Past it the sidecar is far from ready, so buffering
// stops and finalize batch-transcribes the full recording instead.
const MAX_STARTUP_BUFFER_SECONDS = 30;
/** The rate the sample cap is budgeted at before the real rate is known. */
const ASSUMED_STARTUP_SAMPLE_RATE = 48_000;

type LocalSessionContext = {
  prompt: string;
  hallucinationFilterEnabled: boolean;
  /** The language this recording was started in, not the one live at stop. */
  dictationLanguage: string | null;
};

/**
 * Local transcription without a live streaming session.
 *
 * The sidecar's streaming endpoint only buffers appended samples; it decodes
 * the whole buffer when the session is finalized, and it never reports interim
 * text. Keeping one open for the recording therefore bought no overlap: it
 * inferred the entire recording at stop, which is exactly what the span path
 * already does incrementally, so the same audio was inferred twice whenever a
 * span was cut. One owner per recording now: the pretranscriber, with a
 * single whole-recording request when it has nothing usable.
 *
 * One instance serves one recording: `createTranscriptionSession` builds a
 * fresh session per dictation.
 */
export class LocalTranscriptionSession implements TranscriptionSession {
  private unlisten: UnlistenFn | null = null;
  private pretranscriber: PauseChunkedPretranscriber | null = null;
  private context: LocalSessionContext | null = null;
  /** Per recording, not per session instance: `onRecordingStart` re-arms it. */
  private abortScope = new SessionAbortScope();
  private startupWarnings: string[] = [];
  /**
   * Tauri does not replay `audio_chunk`, so anything captured between the
   * early subscribe and a usable pretranscriber is held here and replayed in
   * order with its absolute index.
   */
  private readonly startupBuffer: AudioChunkStartupBuffer =
    createAudioChunkStartupBuffer(
      (dropped) => {
        this.startupBufferOverflowed = true;
        getLogger().warning(
          `[local-session] startup audio buffer overflowed; dropped ${dropped} samples`,
        );
      },
      MAX_STARTUP_BUFFER_SECONDS,
      ASSUMED_STARTUP_SAMPLE_RATE,
    );
  private startupBufferOverflowed = false;
  private lifecycleGeneration = 0;

  constructor(
    private readonly getAdmission: () => AudioChunkAdmission | null,
    private readonly activationOrigin = false,
  ) {}

  // Capture emits chunks as soon as the microphone opens and Tauri does not
  // replay events, so subscribe before recording starts and buffer until the
  // pretranscriber exists. Otherwise the opening words never reach it.
  async onBeforeRecordingStart(): Promise<void> {
    this.cleanup();
    this.abortScope = new SessionAbortScope();
    const generation = this.lifecycleGeneration;
    try {
      // Register the listener before the microphone opens, then return without
      // waiting for model I/O. The model may take many minutes to download; it
      // must never keep Stop behind a startup barrier. Audio is buffered until
      // the background pretranscriber becomes ready, and Stop can fall back to
      // the captured recording if warmup is still pending.
      await this.startListening(generation);
      if (!this.isCurrentStart(generation)) return;
    } catch (error) {
      if (!this.isCurrentStart(generation)) return;
      getLogger().warning(
        `[local-stream-session] early audio subscription failed (${this.toErrorMessage(error)})`,
      );
    }
  }

  async onRecordingStart(
    sampleRate: number,
    _signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void> {
    // Re-arm the abort scope for this recording without releasing the early
    // audio listener: `resetForRecording` calls `cleanup`, which would drop the
    // subscription and the startup buffer holding the words captured so far.
    this.abortScope.abort();
    this.abortScope = new SessionAbortScope();
    const generation = ++this.lifecycleGeneration;
    this.startupWarnings = [];

    try {
      const state = getAppState();
      const dictationLanguage = await loadMyEffectiveDictationLanguage(state);
      if (!this.isCurrentStart(generation)) return;
      const prompt = buildLocalizedTranscriptionPrompt({
        entries: collectDictionaryEntries(state),
        dictationLanguage,
        state,
      });
      // Snapshot before starting background warmup, so a later settings change
      // cannot alter the prompt, filter choice, or language for this recording.
      this.context = {
        prompt,
        hallucinationFilterEnabled:
          state.userPrefs?.hallucinationFilterEnabled !== false,
        dictationLanguage: options?.dictationLanguage ?? dictationLanguage,
      };
      if (!this.unlisten) {
        await this.startListening(generation);
        if (!this.isCurrentStart(generation)) return;
      }
      // Model status/download is intentionally detached from the recording
      // start. finalize() invalidates this generation and batch-transcribes the
      // captured audio when the pretranscriber is not ready by Stop.
      void this.preparePretranscriber(
        sampleRate,
        state,
        generation,
        this.context.hallucinationFilterEnabled,
      );
    } catch (error) {
      if (!this.isCurrentStart(generation)) return;
      this.recordPretranscriptionStartupFailure(error);
    }
  }

  private async preparePretranscriber(
    sampleRate: number,
    state: ReturnType<typeof getAppState>,
    generation: number,
    hallucinationFilterEnabled: boolean,
  ): Promise<void> {
    try {
      const settings = state.settings.aiTranscription;
      const model = normalizeLocalWhisperModel(settings.modelSize);
      const preferGpu = isGpuPreferredTranscriptionDevice(settings.device);
      const manager = getLocalTranscriptionSidecarManager();
      const status = await manager.getModelStatus({
        model,
        preferGpu,
        validate: false,
      });
      if (!this.isCurrentStart(generation)) return;
      if (!status.downloaded) {
        // A first-run download can take many minutes. Do not keep the start
        // barrier open for it: the microphone is already live and chunks are
        // buffered. If Stop arrives first, finalize falls back to the captured
        // recording and invalidates this generation.
        void manager
          .downloadModel({ model, preferGpu })
          .then(() => {
            if (this.isCurrentStart(generation)) {
              this.finishPretranscriber(
                sampleRate,
                generation,
                hallucinationFilterEnabled,
              );
            }
          })
          .catch((error: unknown) => {
            if (this.isCurrentStart(generation)) {
              this.recordPretranscriptionStartupFailure(error);
            }
          });
        return;
      }

      this.finishPretranscriber(
        sampleRate,
        generation,
        hallucinationFilterEnabled,
      );
    } catch (error) {
      if (!this.isCurrentStart(generation)) return;
      this.recordPretranscriptionStartupFailure(error);
    }
  }

  private finishPretranscriber(
    sampleRate: number,
    generation: number,
    hallucinationFilterEnabled: boolean,
  ): void {
    if (!this.isCurrentStart(generation)) return;
    const pretranscriber = createActionPretranscriber(sampleRate, {
      config: LOCAL_PRETRANSCRIPTION,
      hallucinationFilterEnabled,
      dictationLanguage: concreteLanguageOrUndefined(
        this.context?.dictationLanguage,
      ),
      selectText: (result) => result.sanitizedTranscript,
    });
    this.pretranscriber = pretranscriber;
    if (this.startupBufferOverflowed) {
      throw new Error(
        "startup audio outgrew the buffer before the pretranscriber was ready",
      );
    }
    const buffered = this.startupBuffer.pendingSampleCount();
    if (buffered > 0) {
      getLogger().info(
        `[local-session] flushing ${buffered} samples captured during startup`,
      );
    }
    this.startupBuffer.setSink((chunk, offset) =>
      pretranscriber.push(chunk, offset),
    );
    this.startupBuffer.replay();
    this.startupBuffer.setSink(null);
    this.startupBufferOverflowed = false;
  }

  private recordPretranscriptionStartupFailure(error: unknown): void {
    const message = this.toErrorMessage(error);
    this.startupWarnings.push(
      `Local pretranscription unavailable, transcribing the whole recording (${message})`,
    );
    getLogger().warning(
      `[local-session] start failed, transcribing the whole recording (${message})`,
    );
    // Keep the abort scope and context for the whole-recording request at
    // finalize; only release stream resources with no usable span path.
    this.releaseStream();
  }

  async finalize(
    audio: StopRecordingResponse,
  ): Promise<TranscriptionSessionResult> {
    // Invalidate a start still waiting on model setup before choosing whether
    // the pretranscriber exists; a later warm-up completion must not attach new
    // resources while the whole-recording fallback is running.
    this.lifecycleGeneration += 1;
    const warnings = [...this.startupWarnings];
    // A user-initiated discard must not come back looking like a failure.
    // `handleEmptyTranscriptionResult` treats a null transcript *with* warnings
    // as a transcription failure: it shows "Transcription failed. Your recording
    // is saved so you can retry." and stores a junk history row for a dictation
    // the user threw away on purpose. `startupWarnings` is non-empty whenever
    // the model warm failed or the startup buffer overflowed, so a cancel
    // during finalize reproduced that for no reason the user caused.
    // `BatchTranscriptionSession` returns exactly this on its abort path.
    const discarded = (): TranscriptionSessionResult => ({
      rawTranscript: null,
      metadata: {},
      warnings: [],
    });
    const pretranscriber = this.pretranscriber;

    try {
      const pretranscribed = await this.finishPretranscription(audio, warnings);
      // A cancelled finalize discards whatever the spans produced. The check
      // sits before the return so a span that settled after the abort does not
      // resurrect a result the user already gave up on.
      if (pretranscriber?.isDisposed || this.abortScope.isAborted) {
        return discarded();
      }
      if (pretranscribed) return pretranscribed;
      return await this.transcribeWholeRecording(audio, warnings, discarded);
    } finally {
      this.cleanup();
    }
  }

  cancel(): void {
    getLogger().info(
      "[local-session] finalize cancelled by the outer bound; aborting the request and pretranscription spans",
    );
    // `finalize` owns teardown in its `finally`. Disposing the pretranscriber
    // aborts span requests that are queued or in flight, so the next recording
    // does not queue behind native inference for a finalize nobody waits for.
    // The whole-recording path is covered by the abort scope, which rejects the
    // sidecar request and triggers the session DELETE.
    this.pretranscriber?.dispose();
    this.abortScope.abort();
  }

  cleanup(): void {
    this.lifecycleGeneration += 1;
    this.abortScope.abort();
    getLogger().info(
      `[local-session] cleanup (hasUnlisten=${Boolean(this.unlisten)}, hasPretranscriber=${Boolean(this.pretranscriber)})`,
    );
    this.releaseStream();
    this.context = null;
  }

  private releaseStream(): void {
    this.unlisten?.();
    this.unlisten = null;
    this.pretranscriber?.dispose();
    this.pretranscriber = null;
    this.startupBuffer.reset();
    this.startupBufferOverflowed = false;
  }

  supportsStreaming(): boolean {
    return false;
  }

  setInterimResultCallback(): void {}

  /**
   * Long recordings are transcribed span by span at natural pauses while the
   * user speaks; only the tail after the last pause is left at stop. Returns
   * null (transcribe the whole recording) when no span was cut or the spans
   * cannot be trusted.
   */
  private async finishPretranscription(
    audio: StopRecordingResponse,
    warnings: string[],
  ): Promise<TranscriptionSessionResult | null> {
    const pretranscriber = this.pretranscriber;
    if (!pretranscriber || pretranscriber.chunkCount === 0) return null;
    const started = performance.now();
    const result = await pretranscriber.finish(audio);
    if (!result) {
      getLogger().warning(
        "[local-session] pretranscription unusable, transcribing the whole recording",
      );
      return null;
    }
    logPretranscription("local-session", result, performance.now() - started);
    return {
      rawTranscript: result.text.trim() || null,
      metadata: {
        ...result.metadata,
        transcriptionMode: "local",
        transcriptionPrompt: this.context?.prompt ?? null,
      },
      warnings: [...warnings, ...result.warnings],
    };
  }

  private async startListening(generation: number): Promise<void> {
    const unlisten = await listenToAudioChunks((samples, offset, admission) => {
      const expected = this.getAdmission();
      // Admission is published before native start; earlier chunks belong to another recording.
      if (
        expected &&
        admission &&
        matchesAudioChunkAdmission(expected, admission)
      ) {
        this.handleAudioChunk(samples, offset);
      }
    });
    if (!this.isCurrentStart(generation)) {
      unlisten();
      return;
    }
    this.unlisten = unlisten;
  }

  private isCurrentStart(generation: number): boolean {
    return (
      generation === this.lifecycleGeneration && !this.abortScope.isAborted
    );
  }

  /**
   * The single `audio_chunk` registration for this session. Chunks go to the
   * pretranscriber once it exists, and into the startup buffer before that, so
   * the words captured while the sidecar was still loading are not lost.
   */
  private handleAudioChunk(samples: number[], offset: number | null): void {
    if (!samples.length) return;
    // A null offset is how the stream says it is no longer contiguous:
    // `PauseChunkedPretranscriber.push` disables pretranscription for the
    // recording, and `dictation-recording-intake` drops the chunk. Coercing it
    // to 0 anchored `streamStart` at the first sample on a guess, so a stream
    // whose opening chunk had no offset was aligned against the final recording
    // instead of being rejected. Same decision as the intake path, same wording.
    if (offset === null) {
      getLogger().warning(
        "[local-session] Dropped audio_chunk with no sample offset; the recording stream is no longer contiguous",
      );
      return;
    }
    if (this.pretranscriber) {
      this.pretranscriber.push(samples, offset);
      return;
    }
    this.startupBuffer.push(samples, offset);
  }

  private async transcribeWholeRecording(
    audio: StopRecordingResponse,
    warnings: string[],
    discarded: () => TranscriptionSessionResult,
  ): Promise<TranscriptionSessionResult> {
    const payloadSamples = audio.samples ?? [];
    const rate = audio.sampleRate;

    if (rate == null || rate <= 0 || payloadSamples.length === 0) {
      getLogger().warning(
        `[local-session] skipping transcription (rate=${rate}, samples=${payloadSamples.length})`,
      );
      return {
        rawTranscript: null,
        metadata: {
          transcriptionMode: "local",
          transcriptionPrompt: this.context?.prompt ?? null,
        },
        warnings,
      };
    }

    getLogger().info(
      `[local-session] transcribing the whole recording (${payloadSamples.length} samples at ${rate}Hz)`,
    );
    try {
      const result = await transcribeAudio({
        samples: payloadSamples,
        sampleRate: rate,
        hallucinationFilterEnabled: this.context?.hallucinationFilterEnabled,
        // The fallback runs after the pill was freed, so it cannot ask the
        // store: the take carries the language it was recorded in.
        dictationLanguage: concreteLanguageOrUndefined(
          this.context?.dictationLanguage,
        ),
        signal: this.abortScope.signal,
      });
      getLogger().info(
        `[local-session] transcription complete (${result.rawTranscript.length} chars)`,
      );

      return {
        // The pretranscription path selects `sanitizedTranscript`, the
        // hallucination-filtered text, for its spans. A voice-activated take
        // that falls back to the whole recording must deliver the same field so
        // the text does not change with the path. The constructor value is the
        // activation origin for the whole session; the saved context is null
        // when startup failed before it was stored. Phrase removal happens
        // later, in the dictation side effects, not here.
        rawTranscript: this.activationOrigin
          ? result.sanitizedTranscript
          : result.rawTranscript,
        metadata: result.metadata,
        warnings: [...warnings, ...result.warnings],
      };
    } catch (error) {
      // A discard aborts the request on purpose, so it returns nothing rather
      // than surfacing an error the user did not cause.
      if (this.abortScope.isAborted) {
        getLogger().info(
          "[local-session] transcription cancelled: the dictation was discarded",
        );
        return discarded();
      }
      throw error;
    }
  }

  private toErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  }
}
