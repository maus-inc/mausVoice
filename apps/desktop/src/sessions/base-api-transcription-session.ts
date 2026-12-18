import { getLogger } from "../utils/log.utils";
import {
  isUnconfirmedSettlement,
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

  constructor(options: BaseApiTranscriptionSessionOptions) {
    this.providerLabel = options.providerLabel;
    this.inferenceDevice = options.inferenceDevice;
  }

  abstract onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
  ): Promise<void>;
  abstract supportsStreaming(): boolean;

  writeAudioChunk(chunk: Float32Array): void {
    this.streamSession?.writeAudioChunk?.(chunk);
  }

  cleanup(): void {
    if (this.streamSession) {
      this.streamSession.cleanup();
      this.streamSession = null;
    }
  }

  setInterimResultCallback(callback: InterimResultCallback): void {
    this.interimCallback = callback;
  }

  async finalize(
    _audio: StopRecordingResponse,
  ): Promise<TranscriptionSessionResult> {
    if (!this.streamSession) {
      return this.notEstablishedResult();
    }
    return this.runFinalize(this.streamSession);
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

  private async runFinalize(
    streamSession: BaseApiStreamSession,
  ): Promise<TranscriptionSessionResult> {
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
      };
    } catch (error) {
      getLogger().error(
        `[${this.providerLabel}] Failed to finalize session:`,
        error,
      );
      return {
        rawTranscript:
          error instanceof PartialTranscriptionError ? error.transcript : null,
        metadata: {
          inferenceDevice: this.inferenceDevice,
          transcriptionMode: "api",
        },
        warnings: [
          `${this.providerLabel} finalization failed: ${
            error instanceof Error ? error.message : "Unknown error"
          }`,
        ],
      };
    }
  }
}
