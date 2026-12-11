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
};

export abstract class BaseApiTranscriptionSession implements TranscriptionSession {
  protected readonly providerLabel: string;
  protected readonly inferenceDevice: string;
  protected interimCallback: InterimResultCallback | null = null;
  protected streamSession: BaseApiStreamSession | null = null;
  private batchFallback: BatchTranscriptionSession | null = null;
  private batchFallbackWarning: string | null = null;
  private recoverySession: BatchTranscriptionSession | null = null;
  private transcriptionPrefsSnapshot: RecordingSessionOptions["transcriptionPrefsSnapshot"];
  private cancellationRequested = false;
  private lifecycleGeneration = 0;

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
    const startupGeneration = this.lifecycleGeneration;
    this.transcriptionPrefsSnapshot = options?.transcriptionPrefsSnapshot;
    try {
      await startRealtime();
      if (
        signal?.aborted ||
        this.cancellationRequested ||
        this.lifecycleGeneration !== startupGeneration
      ) {
        this.cleanup();
        if (signal?.aborted) throw getStartupAbortReason(signal);
        throw new Error("Transcription session was cleaned up during startup");
      }
    } catch (error) {
      if (signal?.aborted) throw getStartupAbortReason(signal);
      if (
        this.cancellationRequested ||
        this.lifecycleGeneration !== startupGeneration
      ) {
        throw error;
      }
      const provider = this.transcriptionPrefsSnapshot?.provider;
      if (!provider || !supportsBatchTranscription(provider)) throw error;
      const fallback = new BatchTranscriptionSession();
      try {
        await fallback.onRecordingStart(sampleRate, signal, options);
      } catch (startupError) {
        fallback.cleanup();
        throw startupError;
      }
      if (
        signal?.aborted ||
        this.cancellationRequested ||
        this.lifecycleGeneration !== startupGeneration
      ) {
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

  cleanup(): void {
    this.lifecycleGeneration += 1;
    if (this.streamSession) {
      this.streamSession.cleanup();
      this.streamSession = null;
    }
    this.batchFallback?.cleanup();
    this.batchFallback = null;
    this.batchFallbackWarning = null;
    this.recoverySession?.cleanup();
    this.recoverySession = null;
  }

  cancel(): void {
    this.cancellationRequested = true;
    this.cleanup();
  }

  setInterimResultCallback(callback: InterimResultCallback): void {
    this.interimCallback = callback;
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
    if (!this.streamSession) {
      const missing = this.notEstablishedResult();
      return this.recoverIncompleteStream(audio, options, missing, "not_open");
    }
    const { result, settlement } = await this.runFinalize(this.streamSession);
    return this.recoverIncompleteStream(audio, options, result, settlement);
  }

  private async recoverIncompleteStream(
    audio: StopRecordingResponse,
    options: RecordingSessionOptions | undefined,
    streamed: TranscriptionSessionResult,
    settlement: FinalizationOutcome["settlement"],
  ): Promise<TranscriptionSessionResult> {
    const prefs = this.transcriptionPrefsSnapshot;
    const samples = audio.samples ?? [];
    if (
      this.cancellationRequested ||
      settlement === "confirmed" ||
      !prefs ||
      !supportsBatchTranscription(prefs.provider) ||
      (prefs.provider === "openai-compatible" && !prefs.baseUrl?.trim()) ||
      !audio.sampleRate ||
      samples.length === 0
    ) {
      return streamed;
    }

    const fallback = new BatchTranscriptionSession();
    const fallbackOptions = {
      ...options,
      transcriptionPrefsSnapshot: prefs,
    };
    const recoveryWarning = realtimeBatchRecoveryAttemptWarning(
      this.providerLabel,
    );
    this.recoverySession = fallback;
    try {
      await fallback.onRecordingStart(
        audio.sampleRate,
        undefined,
        fallbackOptions,
      );
      if (this.cancellationRequested || this.recoverySession !== fallback) {
        return streamed;
      }
      let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
      const recovered = await Promise.race([
        fallback.finalize(audio, fallbackOptions),
        new Promise<null>((resolve) => {
          recoveryTimer = setTimeout(
            () => resolve(null),
            FINALIZATION_BOUNDS.outerMs - 15_000,
          );
        }),
      ]).finally(() => {
        if (recoveryTimer) clearTimeout(recoveryTimer);
      });
      if (this.cancellationRequested) return streamed;
      if (!recovered) {
        return {
          ...streamed,
          warnings: [
            recoveryWarning,
            batchRecoveryTimedOutWarning(this.providerLabel),
            ...streamed.warnings,
          ],
        };
      }
      const recoveredTranscript = recovered.rawTranscript?.trim();
      const streamedTranscript = streamed.rawTranscript?.trim() ?? "";
      let recoveryDeliveryWarning: string | null = null;
      if (recoveredTranscript) {
        // Interim delivery appends text that has already reached the focused
        // app. When the provider's batch route replaces an incomplete stream,
        // send only the not-yet-streamed suffix to avoid duplicating its prefix.
        if (!streamedTranscript) {
          this.interimCallback?.(recoveredTranscript);
        } else if (recoveredTranscript.startsWith(streamedTranscript)) {
          const suffix = recoveredTranscript
            .slice(streamedTranscript.length)
            .trim();
          if (suffix) this.interimCallback?.(suffix);
        } else {
          recoveryDeliveryWarning = recoveryTranscriptConflictWarning();
        }
        return {
          ...recovered,
          warnings: [
            recoveryWarning,
            ...(recoveryDeliveryWarning ? [recoveryDeliveryWarning] : []),
            ...recovered.warnings,
          ],
        };
      }
      return {
        ...streamed,
        warnings: [
          recoveryWarning,
          ...streamed.warnings,
          ...recovered.warnings,
        ],
      };
    } catch (error) {
      if (this.cancellationRequested) return streamed;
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
    } finally {
      if (this.recoverySession === fallback) {
        fallback.cleanup();
        this.recoverySession = null;
      }
    }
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
