import type { RefObject } from "react";
import { getLogger } from "../../utils/log.utils";
import {
  getLiveProviderStartupTimeoutMs,
  startLiveProviderSession,
} from "../../sessions/provider-startup.utils";
import type {
  RecordingSessionOptions,
  TranscriptionSession,
} from "../../types/transcription-session.types";
import type { TranscriptionSessionKind } from "../../sessions";

export type PendingProviderStartup = {
  operationId: number;
  promise: Promise<void>;
};

/**
 * The History warning a take carries when its live provider never started.
 *
 * Stored verbatim like the other recovery warnings, so a row written today
 * still reads the same after the wording of a pill message changes.
 */
export const LIVE_PROVIDER_UNAVAILABLE_WARNING =
  "The transcription provider was unavailable when the recording started; the recording was kept for retry.";

/** A single budget for draining startup audio; per-chunk waits must not extend it. */
export const STARTUP_AUDIO_REPLAY_TIMEOUT_MS = 30_000;

const replayStartupAudioWithDeadline = async (
  replay: (signal: AbortSignal) => Promise<void> | void,
  controller: AbortController,
): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(
        `Provider startup audio replay exceeded ${STARTUP_AUDIO_REPLAY_TIMEOUT_MS}ms.`,
      );
      controller.abort(error);
      reject(error);
    }, STARTUP_AUDIO_REPLAY_TIMEOUT_MS);
  });

  try {
    await Promise.race([replay(controller.signal), timedOut]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export type LiveProviderStartContext = {
  operationId: number;
  session: TranscriptionSession;
  sampleRate: number;
  recordingOptions?: RecordingSessionOptions;
  controller: AbortController;
  isCurrentStart: () => boolean;
  cleanupStartedSession: () => void;
  replayStartupAudio: (signal: AbortSignal) => Promise<void> | void;
  /**
   * The provider could not start. The caller marks the take as needing
   * recovery and detaches the dead session from the audio path; the microphone
   * keeps running. `stillRecording` is false when the user stopped while the
   * handshake was still pending, so no "recording continues" message is due.
   */
  onLiveProviderUnavailable: (error: unknown, stillRecording: boolean) => void;
  isStopping: () => boolean;
  sendPillStageText: (text: string | null) => void;
  providerStartupRef: RefObject<PendingProviderStartup | null>;
  providerStartupAbortControllerRef: RefObject<AbortController | null>;
};

/**
 * The live-provider leg of a recording start. The session is already
 * registered on the row, so a successful start replays the buffered audio.
 *
 * A failed start no longer ends the recording. The microphone is the user's
 * capture, and the provider is one way to transcribe it; treating a failed
 * handshake as a failed dictation threw away a recording the user had already
 * spoken. The caller keeps the native waveform, marks the take so the stop
 * path stores it for retry, and the user is told the recording continues.
 */
const clearStartupHandles = (
  ctx: LiveProviderStartContext,
  operationId: number,
  controller: AbortController,
): void => {
  if (ctx.providerStartupRef.current?.operationId === operationId) {
    ctx.providerStartupRef.current = null;
  }
  if (ctx.providerStartupAbortControllerRef.current === controller) {
    ctx.providerStartupAbortControllerRef.current = null;
  }
};

const reportLiveStartFailure = (
  ctx: LiveProviderStartContext,
  error: unknown,
): void => {
  if (!ctx.isCurrentStart()) {
    ctx.cleanupStartedSession();
    return;
  }
  const stillRecording = !ctx.isStopping();
  getLogger().warning(
    stillRecording
      ? `Live provider startup failed; keeping the microphone open: ${error}`
      : `Live provider startup failed as the recording stopped: ${error}`,
  );
  ctx.cleanupStartedSession();
  if (stillRecording) {
    ctx.sendPillStageText(null);
  }
  ctx.onLiveProviderUnavailable(error, stillRecording);
};

export const startLiveProviderRecording = (ctx: LiveProviderStartContext) => {
  const {
    operationId,
    session,
    sampleRate,
    recordingOptions,
    controller,
    isCurrentStart,
    cleanupStartedSession,
    replayStartupAudio,
    isStopping,
    sendPillStageText,
  } = ctx;

  return (async () => {
    try {
      await startLiveProviderSession({
        session,
        sampleRate,
        controller,
        options: recordingOptions,
        timeoutMs: getLiveProviderStartupTimeoutMs(recordingOptions),
      });
      if (!isCurrentStart()) {
        cleanupStartedSession();
        return;
      }
      await replayStartupAudioWithDeadline(replayStartupAudio, controller);
      if (!isStopping()) {
        sendPillStageText(null);
      }
    } catch (error) {
      reportLiveStartFailure(ctx, error);
    } finally {
      clearStartupHandles(ctx, operationId, controller);
    }
  })();
};

/**
 * A live session already received this segment over its own socket, so a
 * discontinuous capture must not replay it as an interim result.
 */
export const shouldForwardInterimSegment = (
  sessionKind: TranscriptionSessionKind,
  hasDiscontinuity: boolean,
): boolean => sessionKind !== "live-streaming" || !hasDiscontinuity;
