import {
  convertFloat32ToPCM16,
  createGladiaStreamingSession,
  type GladiaFinalizationSettlement,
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
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  batchRecoveryFailedWarning,
  batchRecoveryTimedOutWarning,
  realtimeBatchRecoveryAttemptWarning,
  recoveryTranscriptConflictWarning,
  streamingStartupBatchFallbackWarning,
} from "./finalization-contract";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { BatchTranscriptionSession } from "./batch-transcription-session";
import { getStartupAbortReason } from "./provider-startup.utils";

const GLADIA_SAFE_LIVE_LIMIT_MS = 179 * 60 * 1000;
const STARTUP_BUFFER_SECONDS = 30;
const FINAL_READY_WAIT_MS = 10_000;
const MAX_SESSION_WARNINGS = 50;
const shouldSkipLiveStartup = (
  expectedGeneration: number,
  currentGeneration: number,
  hasBatchFallback: boolean,
): boolean => expectedGeneration !== currentGeneration || hasBatchFallback;

const throwIfStartupAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) throw getStartupAbortReason(signal);
};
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
  private deliveredInterimTranscript = "";
  private readonly warnings: string[] = [];
  private readonly warningSet = new Set<string>();
  private generation = 0;
  private finalized = false;
  private lastSettlement: GladiaFinalizationSettlement | null = null;
  private streamReady = false;
  private readyPromise: Promise<void> | null = null;
  private readyResolve: (() => void) | null = null;
  private batchFallback: BatchTranscriptionSession | null = null;
  private recoverySession: BatchTranscriptionSession | null = null;
  private recoveryAbortController: AbortController | null = null;
  private transcriptionPrefsSnapshot: RecordingSessionOptions["transcriptionPrefsSnapshot"];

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

  get usesCapturedAudioForFinalize(): boolean {
    return this.batchFallback !== null;
  }

  private async startBatchFallback(
    expectedGeneration: number,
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
    if (
      expectedGeneration !== this.generation ||
      this.finalized ||
      signal?.aborted
    ) {
      fallback.cleanup();
      throwIfStartupAborted(signal);
      return;
    }
    this.batchFallback = fallback;
    this.addWarning(streamingStartupBatchFallbackWarning("Gladia Connect"));
    getLogger().warning(
      "[Gladia] Connect setup failed; using Gladia batch transcription",
    );
  }

  getMaximumRecordingDurationMs(): number {
    return GLADIA_SAFE_LIVE_LIMIT_MS;
  }

  setInterimResultCallback(callback: (segment: string) => void): void {
    this.interimCallback = callback;
    this.deliveredInterimTranscript = "";
  }

  private emitInterimResult(text: string): boolean {
    if (!text || !this.interimCallback) return false;
    this.interimCallback(text);
    const needsSeparator =
      this.deliveredInterimTranscript.length > 0 &&
      !/\s$/u.test(this.deliveredInterimTranscript) &&
      !/^\s/u.test(text);
    this.deliveredInterimTranscript += `${needsSeparator ? " " : ""}${text}`;
    return true;
  }

  private setupStreamingAudio(
    inputSampleRate: number,
  ): ReturnType<typeof getGladiaSampleRate> {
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
    return outputSampleRate;
  }

  private async waitForStreamReadiness(
    readiness: Promise<void>,
  ): Promise<boolean> {
    let readinessTimeout: ReturnType<typeof setTimeout> | null = null;
    const isReady = await Promise.race([
      readiness.then(() => true),
      new Promise<boolean>((resolve) => {
        readinessTimeout = setTimeout(
          () => resolve(false),
          FINAL_READY_WAIT_MS,
        );
      }),
    ]);
    if (readinessTimeout) clearTimeout(readinessTimeout);
    return isReady;
  }

  private async finishLiveStartup(
    generation: number,
    inputSampleRate: number,
    signal: AbortSignal | undefined,
    options: RecordingSessionOptions | undefined,
  ): Promise<void> {
    if (
      shouldSkipLiveStartup(
        generation,
        this.generation,
        Boolean(this.batchFallback),
      )
    ) {
      return;
    }
    throwIfStartupAborted(signal);
    if (!this.session || !this.readyPromise) {
      await this.startBatchFallback(
        generation,
        inputSampleRate,
        signal,
        options,
      );
      return;
    }
    const isReady = await this.waitForStreamReadiness(this.readyPromise);
    if (generation !== this.generation) return;
    throwIfStartupAborted(signal);
    if (!isReady) {
      await this.startBatchFallback(
        generation,
        inputSampleRate,
        signal,
        options,
      );
    }
  }

  async onRecordingStart(
    inputSampleRate: number,
    signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void> {
    const generation = ++this.generation;
    this.finalized = false;
    this.transcriptionPrefsSnapshot = options?.transcriptionPrefsSnapshot;
    this.streamReady = false;
    this.readyPromise = new Promise<void>((resolve) => {
      this.readyResolve = resolve;
    });
    const outputSampleRate = this.setupStreamingAudio(inputSampleRate);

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
              this.emitInterimResult(segment);
            }
          },
        });
        this.pump?.flushPendingSamples();
      } catch (error) {
        if (signal?.aborted) throw getStartupAbortReason(signal);
        const message = error instanceof Error ? error.message : String(error);
        getLogger().warning(`Gladia Connect setup failed: ${message}`);
        await this.startBatchFallback(
          generation,
          inputSampleRate,
          signal,
          options,
        );
      }
    })();
    await this.startupPromise;
    await this.finishLiveStartup(generation, inputSampleRate, signal, options);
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
    const finalizeGeneration = this.generation;
    const finalizeStartedAt = performance.now();
    await this.startupPromise?.catch(() => undefined);
    this.finalized = true;
    if (this.batchFallback) return this.finalizeBatchFallback(audio, options);

    const activeSession = this.session;
    if (!activeSession) return this.finalizeMissingSession();

    try {
      return await this.finalizeLiveSession(
        activeSession,
        audio,
        options,
        finalizeGeneration,
        finalizeStartedAt,
      );
    } finally {
      this.cleanup();
    }
  }

  private async finalizeBatchFallback(
    audio: StopRecordingResponse,
    options?: RecordingSessionOptions,
  ): Promise<TranscriptionSessionResult> {
    const fallback = this.batchFallback;
    if (!fallback) return this.finalizeMissingSession();
    const result = await fallback.finalize(audio, options);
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

  private finalizeMissingSession(): TranscriptionSessionResult {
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

  private async finalizeLiveSession(
    session: GladiaStreamingSession,
    audio: StopRecordingResponse,
    options: RecordingSessionOptions | undefined,
    finalizeGeneration: number,
    finalizeStartedAt: number,
  ): Promise<TranscriptionSessionResult> {
    await this.waitForReadyBeforeFinalize();
    this.flushFinalAudio();
    const streamed = await this.finalizeStream(session);
    return this.recoverEmptyStream(
      streamed,
      audio,
      options,
      finalizeGeneration,
      finalizeStartedAt,
    );
  }

  private async waitForReadyBeforeFinalize(): Promise<void> {
    if (this.streamReady || !this.readyPromise) return;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const becameReady = await Promise.race([
      this.readyPromise.then(() => true),
      new Promise<false>((resolve) => {
        timeout = setTimeout(() => resolve(false), FINAL_READY_WAIT_MS);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
    if (!becameReady) {
      this.addWarning(
        "Gladia did not become ready before finalization; handing bounded audio to the SDK startup queue.",
      );
    }
    // The SDK buffers audio while starting or reconnecting. Once the bounded
    // readiness wait completes, allow the local queue to hand off exactly once.
    this.streamReady = true;
  }

  private flushFinalAudio(): void {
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
  }

  private async finalizeStream(
    session: GladiaStreamingSession,
  ): Promise<TranscriptionSessionResult> {
    const result = await finalizeStreamingSession({
      session,
      providerLabel: "Gladia",
      modelSize: normalizeGladiaModel(this.model),
      log: (...args) => getLogger().verbose(...args),
      logError: (message, ...args) => getLogger().error(message, ...args),
      getWarnings: () => [...this.warnings, ...session.getWarnings()],
    });
    this.lastSettlement = session.getSettlement?.() ?? null;
    return result;
  }

  private async recoverEmptyStream(
    streamed: TranscriptionSessionResult,
    audio: StopRecordingResponse,
    options: RecordingSessionOptions | undefined,
    finalizeGeneration: number,
    finalizeStartedAt: number,
  ): Promise<TranscriptionSessionResult> {
    if (
      this.generation !== finalizeGeneration ||
      !this.shouldRecoverIncompleteStream(streamed, audio, options)
    ) {
      return streamed;
    }
    const fallbackOptions = {
      ...options,
      transcriptionPrefsSnapshot:
        options?.transcriptionPrefsSnapshot ?? this.transcriptionPrefsSnapshot,
    };
    const fallback = new BatchTranscriptionSession();
    const recoveryController = new AbortController();
    const recoveryDeadline =
      finalizeStartedAt +
      FINALIZATION_BOUNDS.outerMs -
      FINALIZATION_BOUNDS.recoveryReturnReserveMs;
    this.recoverySession = fallback;
    this.recoveryAbortController = recoveryController;
    try {
      const startup = await this.runWithinRecoveryDeadline(
        () =>
          fallback.onRecordingStart(
            audio.sampleRate!,
            recoveryController.signal,
            fallbackOptions,
          ),
        recoveryDeadline,
        recoveryController.signal,
        finalizeGeneration,
      );
      if (this.generation !== finalizeGeneration) return streamed;
      if (startup.timedOut) return this.recoveryTimeoutResult(streamed);

      const recovery = await this.runWithinRecoveryDeadline(
        () => fallback.finalize(audio, fallbackOptions),
        recoveryDeadline,
        recoveryController.signal,
        finalizeGeneration,
      );
      if (this.generation !== finalizeGeneration) return streamed;
      if (recovery.timedOut) return this.recoveryTimeoutResult(streamed);
      const recoveredTranscript = recovery.value.rawTranscript?.trim();
      const deliveryWarning = recoveredTranscript
        ? this.deliverRecoveredTranscript(recoveredTranscript)
        : null;
      return this.combineRecoveryResult(
        streamed,
        recovery.value,
        deliveryWarning,
      );
    } catch (error) {
      if (this.generation !== finalizeGeneration) return streamed;
      getLogger().warning("Gladia batch recovery failed", error);
      return {
        ...streamed,
        warnings: [
          realtimeBatchRecoveryAttemptWarning("Gladia"),
          ...streamed.warnings,
          batchRecoveryFailedWarning("Gladia"),
        ],
      };
    } finally {
      recoveryController.abort();
      if (this.recoveryAbortController === recoveryController) {
        this.recoveryAbortController = null;
      }
      fallback.cleanup();
      if (this.recoverySession === fallback) this.recoverySession = null;
    }
  }

  private async runWithinRecoveryDeadline<T>(
    startOperation: () => Promise<T>,
    deadline: number,
    signal: AbortSignal,
    expectedGeneration: number,
  ): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
    if (
      signal.aborted ||
      this.generation !== expectedGeneration ||
      performance.now() >= deadline
    ) {
      return { timedOut: true };
    }
    const operation = startOperation();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortListener: (() => void) | undefined;
    return Promise.race([
      operation.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(
          () => resolve({ timedOut: true }),
          Math.max(0, deadline - performance.now()),
        );
      }),
      new Promise<{ timedOut: true }>((resolve) => {
        abortListener = () => resolve({ timedOut: true });
        if (signal.aborted) abortListener();
        else signal.addEventListener("abort", abortListener, { once: true });
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
      if (abortListener) signal.removeEventListener("abort", abortListener);
    });
  }

  private recoveryTimeoutResult(
    streamed: TranscriptionSessionResult,
  ): TranscriptionSessionResult {
    return {
      ...streamed,
      warnings: [
        realtimeBatchRecoveryAttemptWarning("Gladia"),
        ...streamed.warnings,
        batchRecoveryTimedOutWarning("Gladia"),
      ],
    };
  }

  private shouldRecoverIncompleteStream(
    streamed: TranscriptionSessionResult,
    audio: StopRecordingResponse,
    options?: RecordingSessionOptions,
  ): boolean {
    const prefs =
      options?.transcriptionPrefsSnapshot ?? this.transcriptionPrefsSnapshot;
    // Gate on the SDK's settlement when it reports one: only a confirmed end is
    // complete, and a timeout, a failed finalize, or a session that never
    // validated its endpoint all leave audio worth retrying. The warning text is
    // the fallback only for a session that does not report a settlement.
    const reportedIncomplete =
      this.lastSettlement !== null
        ? this.lastSettlement !== "confirmed"
        : streamed.warnings.some((warning) =>
            /finalization timed out|only a partial transcript|ended unexpectedly|finalization failed/iu.test(
              warning,
            ),
          );
    return (
      (!streamed.rawTranscript?.trim() || reportedIncomplete) &&
      Boolean(audio.sampleRate) &&
      Boolean(audio.samples?.length) &&
      Boolean(prefs) &&
      supportsBatchTranscription(prefs!.provider)
    );
  }

  private deliverRecoveredTranscript(
    recoveredTranscript: string,
  ): string | null {
    const delivered = this.deliveredInterimTranscript.trimEnd();
    if (!delivered) {
      this.emitInterimResult(recoveredTranscript);
      return null;
    }
    if (!recoveredTranscript.startsWith(delivered)) {
      return recoveryTranscriptConflictWarning();
    }
    const suffix = recoveredTranscript
      .slice(delivered.length)
      .replace(/^[\t ]+/u, "");
    if (suffix.trim()) this.emitInterimResult(suffix);
    return null;
  }

  private combineRecoveryResult(
    streamed: TranscriptionSessionResult,
    recovered: TranscriptionSessionResult,
    deliveryWarning: string | null,
  ): TranscriptionSessionResult {
    const notice = realtimeBatchRecoveryAttemptWarning("Gladia");
    if (recovered.rawTranscript?.trim()) {
      return {
        ...recovered,
        metadata: {
          ...recovered.metadata,
          modelSize: normalizeGladiaModel(this.model),
        },
        warnings: [
          notice,
          ...(deliveryWarning ? [deliveryWarning] : []),
          ...recovered.warnings,
        ],
      };
    }
    return {
      ...streamed,
      warnings: [notice, ...streamed.warnings, ...recovered.warnings],
    };
  }

  cancel(): void {
    this.cleanup();
  }

  cleanup(): void {
    this.generation++;
    this.finalized = true;

    const activeSession = this.session;
    const batchFallback = this.batchFallback;
    const recoverySession = this.recoverySession;
    const recoveryAbortController = this.recoveryAbortController;
    const pump = this.pump;
    const resampler = this.resampler;
    const resolveReady = this.readyResolve;
    this.session = null;
    this.batchFallback = null;
    this.recoverySession = null;
    this.recoveryAbortController = null;
    this.pump = null;
    this.resampler = null;
    this.readyResolve = null;
    this.readyPromise = null;
    this.streamReady = false;
    resolveReady?.();

    recoveryAbortController?.abort();
    try {
      recoverySession?.cleanup();
    } catch (error) {
      getLogger().warning(`Gladia recovery cleanup failed: ${error}`);
    }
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
