import {
  convertFloat32ToPCM16,
  createGladiaStreamingSession,
  type GladiaStreamingSession,
  normalizeGladiaModel,
} from "@maus-inc/voice-ai";
import { getAppState } from "../store";
import { supportsBatchTranscription } from "../repos/transcription-capabilities";
import type {
  RecordingSessionOptions,
  StopRecordingResponse,
  TranscriptionSession,
  TranscriptionSessionResult,
} from "../types/transcription-session.types";
import {
  createAudioChunkPump,
  type AudioChunkPump,
} from "../utils/audio-chunking.utils";
import {
  buildGladiaCustomizations,
  createStreamingResampler,
  getGladiaSampleRate,
  type StreamingResampler,
} from "../utils/gladia.utils";
import { getLogger } from "../utils/log.utils";
import { collectDictionaryEntries } from "../utils/prompt.utils";
import {
  finalizeStreamingSession,
  sessionMissingResult,
} from "../utils/streaming-session.utils";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { BatchTranscriptionSession } from "./batch-transcription-session";
import { getStartupAbortReason } from "./provider-startup.utils";

const GLADIA_SAFE_LIVE_LIMIT_MS = 179 * 60 * 1000;
const STARTUP_BUFFER_SECONDS = 30;
const FINAL_READY_WAIT_MS = 10_000;
const MAX_SESSION_WARNINGS = 50;
const SESSION_WARNING_LIMIT_MESSAGE =
  "Additional Gladia audio-session warnings were omitted.";

export class GladiaTranscriptionSession implements TranscriptionSession {
  private readonly apiKey: string;
  private readonly model: string | null;
  private session: GladiaStreamingSession | null = null;
  private pump: AudioChunkPump | null = null;
  private resampler: StreamingResampler | null = null;
  private startupPromise: Promise<void> | null = null;
  private interimCallback: ((segment: string) => void) | null = null;
  private readonly warnings: string[] = [];
  private readonly warningSet = new Set<string>();
  private generation = 0;
  private finalized = false;
  private streamReady = false;
  private readyPromise: Promise<void> | null = null;
  private readyResolve: (() => void) | null = null;
  private batchFallback: BatchTranscriptionSession | null = null;

  constructor(apiKey: string, model: string | null) {
    this.apiKey = apiKey;
    this.model = model;
  }

  private addWarning(warning: string): void {
    if (this.warningSet.has(warning)) {
      return;
    }
    if (this.warnings.length >= MAX_SESSION_WARNINGS - 1) {
      if (!this.warningSet.has(SESSION_WARNING_LIMIT_MESSAGE)) {
        this.warnings.push(SESSION_WARNING_LIMIT_MESSAGE);
        this.warningSet.add(SESSION_WARNING_LIMIT_MESSAGE);
      }
      return;
    }
    this.warnings.push(warning);
    this.warningSet.add(warning);
  }

  supportsStreaming(): boolean {
    return this.batchFallback === null;
  }

  private async startBatchFallback(
    sampleRate: number,
    signal: AbortSignal | undefined,
    options: RecordingSessionOptions | undefined,
  ): Promise<void> {
    if (signal?.aborted) throw getStartupAbortReason(signal);
    const prefs = options?.transcriptionPrefsSnapshot;
    if (!prefs || !supportsBatchTranscription(prefs.provider)) {
      throw new Error("Gladia has no matching batch transcription fallback.");
    }

    const partialSession = this.session;
    const pump = this.pump;
    const resampler = this.resampler;
    this.session = null;
    this.pump = null;
    this.resampler = null;
    this.streamReady = false;
    this.readyResolve?.();
    this.readyResolve = null;
    this.readyPromise = null;
    try {
      partialSession?.cleanup();
    } catch (error) {
      getLogger().warning(`Gladia startup cleanup failed: ${error}`);
    }
    pump?.resetBuffers();
    resampler?.reset();

    const fallback = new BatchTranscriptionSession();
    await fallback.onRecordingStart(sampleRate, signal, options);
    this.batchFallback = fallback;
    this.addWarning(
      "Gladia Connect could not start, so this recording used Gladia batch transcription.",
    );
    getLogger().warning(
      "[Gladia] Connect setup failed; using Gladia batch transcription",
    );
  }

  getMaximumRecordingDurationMs(): number {
    return GLADIA_SAFE_LIVE_LIMIT_MS;
  }

  setInterimResultCallback(callback: (segment: string) => void): void {
    this.interimCallback = callback;
  }

  async onRecordingStart(
    inputSampleRate: number,
    signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void> {
    const generation = ++this.generation;
    this.streamReady = false;
    this.readyPromise = new Promise<void>((resolve) => {
      this.readyResolve = resolve;
    });
    const outputSampleRate = getGladiaSampleRate(inputSampleRate);
    this.resampler = createStreamingResampler(
      inputSampleRate,
      outputSampleRate,
    );
    this.pump = createAudioChunkPump({
      sampleRate: outputSampleRate,
      minChunkDurationMs: 20,
      maxChunkDurationMs: 100,
      maxBufferedSamples: outputSampleRate * STARTUP_BUFFER_SECONDS,
      canSend: () => this.session !== null && this.streamReady,
      // Once finalizing there is no later flush, so audio that fails to send
      // has nowhere to go and must not be re-queued.
      isFinalizing: () => this.finalized,
      sendChunk: (chunk) => {
        if (chunk.length > 0) {
          this.session?.sendAudio(convertFloat32ToPCM16(chunk));
        }
      },
      onError: (error) => {
        this.addWarning(
          `Gladia audio streaming failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      },
    });

    this.startupPromise = (async () => {
      try {
        const state = getAppState();
        const language =
          options?.dictationLanguage ??
          (await loadMyEffectiveDictationLanguage(state));
        if (generation !== this.generation) {
          return;
        }

        const customizations = buildGladiaCustomizations(
          collectDictionaryEntries(state),
        );
        this.session = createGladiaStreamingSession({
          apiKey: this.apiKey,
          sampleRate: outputSampleRate,
          language,
          model: this.model,
          customizations,
          onReady: () => {
            if (generation === this.generation) {
              this.streamReady = true;
              this.readyResolve?.();
              this.readyResolve = null;
              this.pump?.flushPendingSamples();
            }
          },
          onConnectionInterrupted: () => {
            if (generation === this.generation) {
              this.streamReady = false;
            }
          },
          onFinalSegment: (segment) => {
            if (generation === this.generation) {
              this.interimCallback?.(segment);
            }
          },
        });
        this.pump?.flushPendingSamples();
      } catch (error) {
        if (signal?.aborted) throw getStartupAbortReason(signal);
        const message = error instanceof Error ? error.message : String(error);
        getLogger().warning(`Gladia Connect setup failed: ${message}`);
        await this.startBatchFallback(inputSampleRate, signal, options);
      }
    })();
    await this.startupPromise;
    if (generation !== this.generation || this.batchFallback) return;
    if (signal?.aborted) throw getStartupAbortReason(signal);
    if (!this.session || !this.readyPromise) {
      await this.startBatchFallback(inputSampleRate, signal, options);
      return;
    }
    let readinessTimeout: ReturnType<typeof setTimeout> | null = null;
    const isReady = await Promise.race([
      this.readyPromise.then(() => true),
      new Promise<boolean>((resolve) => {
        readinessTimeout = setTimeout(
          () => resolve(false),
          FINAL_READY_WAIT_MS,
        );
      }),
    ]);
    if (readinessTimeout) clearTimeout(readinessTimeout);
    if (generation !== this.generation) return;
    if (signal?.aborted) throw getStartupAbortReason(signal);
    if (!isReady) {
      await this.startBatchFallback(inputSampleRate, signal, options);
    }
  }

  writeAudioChunk(input: Float32Array, offset = 0): void {
    if (this.batchFallback) {
      this.batchFallback.writeAudioChunk(input, offset);
      return;
    }
    if (this.finalized || !this.resampler) return;
    try {
      const output = this.resampler?.process(input) ?? input;
      if (output.length > 0) {
        this.pump?.pushSamples(output);
        this.pump?.flushPendingSamples();
      }
    } catch (error) {
      this.addWarning(
        `Gladia audio buffering failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async finalize(
    audio: StopRecordingResponse,
    options?: RecordingSessionOptions,
  ): Promise<TranscriptionSessionResult> {
    await this.startupPromise?.catch(() => undefined);
    this.finalized = true;

    if (this.batchFallback) {
      const result = await this.batchFallback.finalize(audio, options);
      this.cleanup();
      return {
        ...result,
        metadata: {
          ...result.metadata,
          modelSize: normalizeGladiaModel(this.model),
        },
        warnings: [...this.warnings, ...result.warnings],
      };
    }

    const activeSession = this.session;
    if (!activeSession) {
      const missing = sessionMissingResult("Gladia");
      const result = {
        ...missing,
        metadata: {
          ...missing.metadata,
          modelSize: normalizeGladiaModel(this.model),
        },
        warnings: Array.from(new Set([...this.warnings, ...missing.warnings])),
      };
      this.cleanup();
      return result;
    }

    if (!this.streamReady && this.readyPromise) {
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const becameReady = await Promise.race([
        this.readyPromise.then(() => true),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), FINAL_READY_WAIT_MS);
        }),
      ]);
      if (timeout) {
        clearTimeout(timeout);
      }
      if (!becameReady) {
        this.addWarning(
          "Gladia did not become ready before finalization; handing bounded audio to the SDK startup queue.",
        );
      }
      // The SDK buffers audio while starting or reconnecting. Once the bounded
      // readiness wait completes, allow the local queue to hand off exactly
      // once even when the prior ready promise resolved before an interruption.
      this.streamReady = true;
    }

    const finalResampled = this.resampler?.flush();
    if (finalResampled && finalResampled.length > 0) {
      try {
        this.pump?.pushSamples(finalResampled);
      } catch (error) {
        this.addWarning(
          `Gladia final audio buffering failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    this.pump?.flushPendingSamples(true, true);

    try {
      const streamed = await finalizeStreamingSession({
        session: activeSession,
        providerLabel: "Gladia",
        // The Voice AI adapter normalizes the wire request, so History must
        // identify the actual model rather than a stale persisted value.
        modelSize: normalizeGladiaModel(this.model),
        log: console.log,
        getWarnings: () => [...this.warnings, ...activeSession.getWarnings()],
      });
      if (
        streamed.rawTranscript?.trim() ||
        !audio.sampleRate ||
        !audio.samples?.length ||
        !options?.transcriptionPrefsSnapshot ||
        !supportsBatchTranscription(options.transcriptionPrefsSnapshot.provider)
      ) {
        return streamed;
      }

      const fallback = new BatchTranscriptionSession();
      const fallbackOptions = {
        ...options,
        transcriptionPrefsSnapshot: options.transcriptionPrefsSnapshot,
      };
      await fallback.onRecordingStart(
        audio.sampleRate,
        undefined,
        fallbackOptions,
      );
      const recovered = await fallback.finalize(audio, fallbackOptions);
      return recovered.rawTranscript?.trim()
        ? {
            ...recovered,
            metadata: {
              ...recovered.metadata,
              modelSize: normalizeGladiaModel(this.model),
            },
            warnings: [
              "Gladia Realtime returned no usable transcript; the same provider's batch route was tried.",
              ...recovered.warnings,
            ],
          }
        : {
            ...streamed,
            warnings: [
              "Gladia Realtime returned no usable transcript; the same provider's batch route was tried.",
              ...streamed.warnings,
              ...recovered.warnings,
            ],
          };
    } finally {
      this.cleanup();
    }
  }

  cancel(): void {
    this.cleanup();
  }

  cleanup(): void {
    this.generation++;
    this.finalized = true;

    const activeSession = this.session;
    const batchFallback = this.batchFallback;
    const pump = this.pump;
    const resampler = this.resampler;
    const resolveReady = this.readyResolve;
    this.session = null;
    this.batchFallback = null;
    this.pump = null;
    this.resampler = null;
    this.readyResolve = null;
    this.readyPromise = null;
    this.streamReady = false;
    resolveReady?.();

    try {
      batchFallback?.cleanup();
    } catch (error) {
      getLogger().warning(`Gladia batch-fallback cleanup failed: ${error}`);
    }
    try {
      activeSession?.cleanup();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.addWarning(`Gladia cleanup failed: ${message}`);
      getLogger().warning(`Gladia cleanup failed: ${message}`);
    }
    try {
      pump?.resetBuffers();
    } catch (error) {
      getLogger().warning(`Gladia audio-buffer cleanup failed: ${error}`);
    }
    try {
      resampler?.reset();
    } catch (error) {
      getLogger().warning(`Gladia resampler cleanup failed: ${error}`);
    }
  }
}
