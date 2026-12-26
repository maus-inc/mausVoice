import { getLogger } from "../utils/log.utils";
import { supportsBatchTranscription } from "../repos/transcription-capabilities";
import { BatchTranscriptionSession } from "./batch-transcription-session";
import { getStartupAbortReason } from "./provider-startup.utils";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import type { RecordingSessionOptions } from "../types/transcription-session.types";
import {
  batchRecoveryFailedWarning,
  batchRecoveryTimedOutWarning,
  isUnconfirmedSettlement,
  realtimeBatchRecoveryAttemptWarning,
  recoveryTranscriptConflictWarning,
  streamingStartupBatchFallbackWarning,
  unconfirmedFinalizationWarning,
} from "./finalization-contract";
import type { FinalizationOutcome } from "./streaming-session.utils";
import {
  StopRecordingResponse,
  TranscriptionSession,
  TranscriptionSessionResult,
  InterimResultCallback,
} from "../types/transcription-session.types";

export type BaseApiTranscriptionSessionOptions = {
  providerLabel: string;
  inferenceDevice: string;
};

type RecoveredTranscriptDelivery = {
  result: TranscriptionSessionResult;
  delivered: boolean;
};

type RecoveryTranscriptDelivery = {
  warning: string | null;
  delivered: boolean;
};

class PartialTranscriptionError extends Error {
  constructor(
    error: Error,
    readonly transcript: string,
  ) {
    super(error.message, { cause: error });
  }
}

export const withPartialTranscript = (
  error: Error,
  transcript: string,
): Error =>
  transcript ? new PartialTranscriptionError(error, transcript) : error;

/**
 * A live session's finalize resolves with its transcript and how the provider
 * signalled the end of the stream, so the base class can tell a confirmed
 * transcript from one that stopped waiting.
 */
export type BaseApiStreamSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk?: (chunk: Float32Array) => void;
  waitForAudioDrain?: () => Promise<boolean>;
  /**
   * Resolve provider-buffered text after same-provider batch recovery so a
   * recovered suffix can be inserted as a coherent segment first.
   */
  onRecoverySettled?: (
    outcome: "recovered" | "not_recovered" | "cancelled",
  ) => void;
};

export abstract class BaseApiTranscriptionSession implements TranscriptionSession {
  protected readonly providerLabel: string;
  protected readonly inferenceDevice: string;
  protected interimCallback: InterimResultCallback | null = null;
  protected streamSession: BaseApiStreamSession | null = null;
  private batchFallback: BatchTranscriptionSession | null = null;
  private batchFallbackWarning: string | null = null;
  private recoverySession: BatchTranscriptionSession | null = null;
  private recoveryAbortController: AbortController | null = null;
  private transcriptionPrefsSnapshot: RecordingSessionOptions["transcriptionPrefsSnapshot"];
  private cancellationRequested = false;
  private lifecycleGeneration = 0;
  private deliveredInterimTranscript = "";

  constructor(options: BaseApiTranscriptionSessionOptions) {
    this.providerLabel = options.providerLabel;
    this.inferenceDevice = options.inferenceDevice;
  }

  protected get isUsingBatchFallback(): boolean {
    return this.batchFallback !== null;
  }

  get usesCapturedAudioForFinalize(): boolean {
    return this.batchFallback !== null;
  }

  /** Use the same provider's established batch path if Realtime setup fails. */
  protected async startRealtimeWithBatchFallback(
    startRealtime: () => Promise<void>,
    sampleRate: number,
    signal: AbortSignal | undefined,
    options: RecordingSessionOptions | undefined,
  ): Promise<void> {
    this.cancellationRequested = false;
    this.deliveredInterimTranscript = "";
    const startupGeneration = this.lifecycleGeneration;
    this.transcriptionPrefsSnapshot = options?.transcriptionPrefsSnapshot;
    try {
      await startRealtime();
      this.ensureRealtimeStartupIsCurrent(signal, startupGeneration);
    } catch (error) {
      if (signal?.aborted) throw getStartupAbortReason(signal);
      if (this.startupWasInvalidated(startupGeneration)) throw error;
      if (!this.canUseBatchFallback()) throw error;
      await this.startBatchFallback(
        sampleRate,
        signal,
        options,
        startupGeneration,
      );
    }
  }

  private startupWasInvalidated(startupGeneration: number): boolean {
    return (
      this.cancellationRequested ||
      this.lifecycleGeneration !== startupGeneration
    );
  }

  private ensureRealtimeStartupIsCurrent(
    signal: AbortSignal | undefined,
    startupGeneration: number,
  ): void {
    if (!signal?.aborted && !this.startupWasInvalidated(startupGeneration)) {
      return;
    }
    this.cleanup();
    if (signal?.aborted) throw getStartupAbortReason(signal);
    throw new Error("Transcription session was cleaned up during startup");
  }

  private canUseBatchFallback(): boolean {
    const provider = this.transcriptionPrefsSnapshot?.provider;
    return Boolean(provider && supportsBatchTranscription(provider));
  }

  private async startBatchFallback(
    sampleRate: number,
    signal: AbortSignal | undefined,
    options: RecordingSessionOptions | undefined,
    startupGeneration: number,
  ): Promise<void> {
    const fallback = new BatchTranscriptionSession();
    try {
      await fallback.onRecordingStart(sampleRate, signal, options);
    } catch (startupError) {
      fallback.cleanup();
      throw startupError;
    }
    if (signal?.aborted || this.startupWasInvalidated(startupGeneration)) {
      fallback.cleanup();
      if (signal?.aborted) throw getStartupAbortReason(signal);
      throw new Error("Transcription session was cleaned up during startup");
    }
    this.batchFallback = fallback;
    this.batchFallbackWarning = streamingStartupBatchFallbackWarning(
      this.providerLabel,
    );
    getLogger().warning(
      `[${this.providerLabel}] Realtime setup failed; using the selected provider's batch transcription`,
    );
  }

  abstract onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void>;
  abstract supportsStreaming(): boolean;

  writeAudioChunk(chunk: Float32Array, offset = 0): void {
    if (this.batchFallback) {
      this.batchFallback.writeAudioChunk(chunk, offset);
      return;
    }
    this.streamSession?.writeAudioChunk?.(chunk);
  }

  async waitForAudioDrain(): Promise<boolean> {
    if (this.batchFallback) return true;
    return (await this.streamSession?.waitForAudioDrain?.()) ?? true;
  }

  cleanup(): void {
    this.lifecycleGeneration += 1;
    if (this.streamSession) {
      this.streamSession.cleanup();
      this.streamSession = null;
    }
    this.batchFallback?.cleanup();
    this.batchFallback = null;
    this.batchFallbackWarning = null;
    this.recoveryAbortController?.abort();
    this.recoveryAbortController = null;
    this.recoverySession?.cleanup();
    this.recoverySession = null;
  }

  cancel(): void {
    this.cancellationRequested = true;
    this.cleanup();
  }

  setInterimResultCallback(callback: InterimResultCallback): void {
    this.interimCallback = callback;
    this.deliveredInterimTranscript = "";
  }

  protected emitInterimResult(text: string): boolean {
    const callback = this.interimCallback;
    if (!callback || !text) return false;
    callback(text);
    const needsSeparator =
      this.deliveredInterimTranscript.length > 0 &&
      !/\s$/u.test(this.deliveredInterimTranscript) &&
      !/^\s/u.test(text);
    this.deliveredInterimTranscript += `${needsSeparator ? " " : ""}${text}`;
    return true;
  }

  async finalize(
    audio: StopRecordingResponse,
    options?: RecordingSessionOptions,
  ): Promise<TranscriptionSessionResult> {
    if (this.batchFallback) {
      const result = await this.batchFallback.finalize(audio, options);
      return {
        ...result,
        warnings: this.batchFallbackWarning
          ? [this.batchFallbackWarning, ...result.warnings]
          : result.warnings,
      };
    }
    const finalizeStartedAt = performance.now();
    const finalizationGeneration = this.lifecycleGeneration;
    if (!this.streamSession) {
      const missing = this.notEstablishedResult();
      return this.recoverIncompleteStream(
        audio,
        options,
        missing,
        "not_open",
        finalizeStartedAt,
        undefined,
        finalizationGeneration,
      );
    }
    const streamSession = this.streamSession;
    const { result, settlement } = await this.runFinalize(streamSession);
    return this.recoverIncompleteStream(
      audio,
      options,
      result,
      settlement,
      finalizeStartedAt,
      streamSession.onRecoverySettled,
      finalizationGeneration,
    );
  }

  private async recoverIncompleteStream(
    audio: StopRecordingResponse,
    options: RecordingSessionOptions | undefined,
    streamed: TranscriptionSessionResult,
    settlement: FinalizationOutcome["settlement"],
    finalizeStartedAt: number,
    onRecoverySettled: BaseApiStreamSession["onRecoverySettled"] | undefined,
    finalizationGeneration: number,
  ): Promise<TranscriptionSessionResult> {
    let recoveredTranscriptDelivered = false;
    try {
      const prefs = this.transcriptionPrefsSnapshot;
      const sampleRate = audio.sampleRate;
      // `cleanup()` can close/discard a turn while the live provider is still
      // settling finalization. Do not begin a new billable batch request for
      // that invalidated finalization; recoveryGeneration must not be captured
      // after cleanup and make the stale work appear current again.
      if (
        this.cancellationRequested ||
        this.lifecycleGeneration !== finalizationGeneration ||
        !prefs ||
        !sampleRate ||
        !this.canRecoverIncompleteStream(audio, settlement, prefs)
      ) {
        return streamed;
      }

      const fallback = new BatchTranscriptionSession();
      const recoveryGeneration = this.lifecycleGeneration;
      const recoveryDeadline =
        finalizeStartedAt +
        FINALIZATION_BOUNDS.outerMs -
        FINALIZATION_BOUNDS.recoveryReturnReserveMs;
      const fallbackOptions = {
        ...options,
        transcriptionPrefsSnapshot: prefs,
      };
      const recoveryWarning = realtimeBatchRecoveryAttemptWarning(
        this.providerLabel,
      );
      const recoveryAbortController = new AbortController();
      this.recoverySession = fallback;
      this.recoveryAbortController = recoveryAbortController;
      try {
        const recovered = await this.runBatchRecovery(
          fallback,
          audio,
          sampleRate,
          fallbackOptions,
          recoveryDeadline,
          recoveryAbortController.signal,
        );
        if (!this.isCurrentRecovery(fallback, recoveryGeneration))
          return streamed;
        if (!recovered) {
          return this.batchRecoveryTimeoutResult(streamed, recoveryWarning);
        }
        const delivery = this.mergeRecoveredTranscript(
          recovered,
          streamed,
          recoveryWarning,
        );
        recoveredTranscriptDelivered = delivery.delivered;
        return delivery.result;
      } catch (error) {
        if (!this.isCurrentRecovery(fallback, recoveryGeneration))
          return streamed;
        return this.batchRecoveryFailureResult(
          error,
          streamed,
          recoveryWarning,
        );
      } finally {
        recoveryAbortController.abort();
        if (this.recoveryAbortController === recoveryAbortController) {
          this.recoveryAbortController = null;
        }
        if (this.recoverySession === fallback) {
          fallback.cleanup();
          this.recoverySession = null;
        }
      }
    } finally {
      let outcome: "cancelled" | "recovered" | "not_recovered";
      if (
        this.cancellationRequested ||
        this.lifecycleGeneration !== finalizationGeneration
      ) {
        outcome = "cancelled";
      } else if (recoveredTranscriptDelivered) {
        outcome = "recovered";
      } else {
        outcome = "not_recovered";
      }
      try {
        onRecoverySettled?.(outcome);
      } catch (error) {
        getLogger().warning(
          `[${this.providerLabel}] Post-recovery transcript settlement failed`,
          error,
        );
      }
    }
  }

  private canRecoverIncompleteStream(
    audio: StopRecordingResponse,
    settlement: FinalizationOutcome["settlement"],
    prefs: NonNullable<RecordingSessionOptions["transcriptionPrefsSnapshot"]>,
  ): boolean {
    const hasAudio = Boolean(audio.samples?.length);
    const isConfiguredBatchProvider = supportsBatchTranscription(
      prefs.provider,
    );
    const hasRequiredEndpoint =
      prefs.provider !== "openai-compatible" || Boolean(prefs.baseUrl?.trim());
    return (
      !this.cancellationRequested &&
      settlement !== "confirmed" &&
      hasAudio &&
      isConfiguredBatchProvider &&
      hasRequiredEndpoint
    );
  }

  private isCurrentRecovery(
    fallback: BatchTranscriptionSession,
    recoveryGeneration: number,
  ): boolean {
    return (
      !this.cancellationRequested &&
      this.lifecycleGeneration === recoveryGeneration &&
      this.recoverySession === fallback
    );
  }

  private async runBatchRecovery(
    fallback: BatchTranscriptionSession,
    audio: StopRecordingResponse,
    sampleRate: number,
    options: RecordingSessionOptions,
    deadline: number,
    signal: AbortSignal,
  ): Promise<TranscriptionSessionResult | null> {
    const startup = await this.runWithinRecoveryDeadline(
      fallback.onRecordingStart(sampleRate, signal, options),
      deadline,
      signal,
    );
    if (startup.timedOut) return null;

    const recovery = await this.runWithinRecoveryDeadline(
      fallback.finalize(audio, options),
      deadline,
      signal,
    );
    return recovery.timedOut ? null : recovery.value;
  }

  private async runWithinRecoveryDeadline<T>(
    operation: Promise<T>,
    deadline: number,
    signal: AbortSignal,
  ): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
    let abortHandler: (() => void) | undefined;
    return Promise.race([
      operation.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        recoveryTimer = setTimeout(
          () => resolve({ timedOut: true }),
          Math.max(0, deadline - performance.now()),
        );
      }),
      new Promise<{ timedOut: true }>((resolve) => {
        abortHandler = () => resolve({ timedOut: true });
        if (signal.aborted) abortHandler();
        else signal.addEventListener("abort", abortHandler, { once: true });
      }),
    ]).finally(() => {
      if (recoveryTimer !== undefined) clearTimeout(recoveryTimer);
      if (abortHandler) signal.removeEventListener("abort", abortHandler);
    });
  }

  private batchRecoveryTimeoutResult(
    streamed: TranscriptionSessionResult,
    recoveryWarning: string,
  ): TranscriptionSessionResult {
    return {
      ...streamed,
      warnings: [
        recoveryWarning,
        batchRecoveryTimedOutWarning(this.providerLabel),
        ...streamed.warnings,
      ],
    };
  }

  private mergeRecoveredTranscript(
    recovered: TranscriptionSessionResult,
    streamed: TranscriptionSessionResult,
    recoveryWarning: string,
  ): RecoveredTranscriptDelivery {
    const recoveredTranscript = recovered.rawTranscript?.trim();
    if (!recoveredTranscript) {
      return {
        result: {
          ...streamed,
          warnings: [
            recoveryWarning,
            ...streamed.warnings,
            ...recovered.warnings,
          ],
        },
        delivered: false,
      };
    }

    const delivery = this.deliverRecoveredTranscript(recoveredTranscript);
    return {
      result: {
        ...recovered,
        warnings: [
          recoveryWarning,
          ...(delivery.warning ? [delivery.warning] : []),
          ...recovered.warnings,
        ],
      },
      delivered: delivery.delivered,
    };
  }

  private deliverRecoveredTranscript(
    recoveredTranscript: string,
  ): RecoveryTranscriptDelivery {
    const delivered = this.deliveredInterimTranscript.trimEnd();
    if (!delivered) {
      return {
        warning: null,
        delivered: this.emitInterimResult(recoveredTranscript),
      };
    }
    if (!recoveredTranscript.startsWith(delivered)) {
      return {
        warning: recoveryTranscriptConflictWarning(),
        delivered: false,
      };
    }
    // Interim insertion already leaves a trailing word separator in the
    // focused field. Strip only the recovered transcript's horizontal join
    // separator so the callback doesn't paste a second space; keep newlines,
    // which can represent intentional spoken structure.
    const suffix = recoveredTranscript
      .slice(delivered.length)
      .replace(/^[ \t]+/u, "");
    return {
      warning: null,
      delivered: suffix.trim() ? this.emitInterimResult(suffix) : false,
    };
  }

  private batchRecoveryFailureResult(
    error: unknown,
    streamed: TranscriptionSessionResult,
    recoveryWarning: string,
  ): TranscriptionSessionResult {
    getLogger().warning(
      `[${this.providerLabel}] Same-provider batch recovery failed`,
      error,
    );
    return {
      ...streamed,
      warnings: [
        recoveryWarning,
        batchRecoveryFailedWarning(this.providerLabel),
        ...streamed.warnings,
      ],
    };
  }

  private notEstablishedResult(): TranscriptionSessionResult {
    return {
      rawTranscript: null,
      metadata: {
        inferenceDevice: this.inferenceDevice,
        transcriptionMode: "api",
      },
      warnings: [`${this.providerLabel} streaming session was not established`],
    };
  }

  private async runFinalize(streamSession: BaseApiStreamSession): Promise<{
    result: TranscriptionSessionResult;
    settlement: FinalizationOutcome["settlement"];
  }> {
    try {
      getLogger().verbose(
        `[${this.providerLabel}] Finalizing streaming session...`,
      );
      const finalizeStart = performance.now();
      const { transcript, settlement } = await streamSession.finalize();
      const durationMs = Math.round(performance.now() - finalizeStart);

      getLogger().verbose(`[${this.providerLabel}] Transcript timing:`, {
        durationMs,
        settlement,
      });
      getLogger().verbose(
        `[${this.providerLabel}] Received transcript, length:`,
        transcript?.length ?? 0,
      );

      return {
        result: {
          rawTranscript: transcript || null,
          metadata: {
            inferenceDevice: this.inferenceDevice,
            transcriptionMode: "api",
            transcriptionDurationMs: durationMs,
          },
          // A provider that never confirmed the end of the recording still gets
          // its text kept, and the row says so instead of reading as complete.
          warnings: isUnconfirmedSettlement(settlement)
            ? [unconfirmedFinalizationWarning(this.providerLabel, settlement)]
            : [],
        },
        settlement,
      };
    } catch (error) {
      getLogger().error(
        `[${this.providerLabel}] Failed to finalize session:`,
        error,
      );
      return {
        result: {
          rawTranscript:
            error instanceof PartialTranscriptionError
              ? error.transcript
              : null,
          metadata: {
            inferenceDevice: this.inferenceDevice,
            transcriptionMode: "api",
          },
          warnings: [
            `${this.providerLabel} finalization failed: ${
              error instanceof Error ? error.message : "Unknown error"
            }`,
          ],
        },
        settlement: "not_open",
      };
    }
  }
}
