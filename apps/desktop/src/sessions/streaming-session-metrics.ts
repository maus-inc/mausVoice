import type {
  InterimResultCallback,
  TranscriptionSession,
} from "../types/transcription-session.types";
import { getLogger } from "../utils/log.utils";

/**
 * Adds content-free, monotonic lifecycle timings to live sessions. These
 * timings describe application/session boundaries (not provider-side network
 * receipt), so they are useful for comparing real recordings without
 * overstating what the client can observe.
 */
export const instrumentStreamingSession = (
  session: TranscriptionSession,
  provider: string,
): TranscriptionSession => {
  let sessionStartedAt = performance.now();
  let readyAt: number | null = null;
  let firstAudioChunkLogged = false;
  let firstTranscriptUpdateAt: number | null = null;
  let recordingNumber = 0;
  let takeId = "";
  let fallbackId = 0;

  const log = (event: string, started: number, fields = {}) => {
    getLogger().verbose(`[Transcription timing] ${event}`, {
      provider,
      takeId,
      elapsedMs: Math.max(0, Math.round(performance.now() - started)),
      ...fields,
    });
  };

  const start = session.onRecordingStart.bind(session);
  session.onRecordingStart = async (...args) => {
    recordingNumber += 1;
    takeId =
      globalThis.crypto?.randomUUID?.() ??
      `stream-${Math.round(performance.now())}-${recordingNumber}-${++fallbackId}`;
    const callStartedAt = performance.now();
    sessionStartedAt = callStartedAt;
    readyAt = null;
    firstAudioChunkLogged = false;
    firstTranscriptUpdateAt = null;
    try {
      await start(...args);
      readyAt = performance.now();
      log("session_ready", callStartedAt, {
        sessionNumber: recordingNumber,
        supportsInterimResults: session.supportsStreaming(),
      });
    } catch (error) {
      log("session_start_failed", callStartedAt, {
        sessionNumber: recordingNumber,
        errorType: error instanceof Error ? error.name : "unknown",
      });
      throw error;
    }
  };

  if (session.writeAudioChunk) {
    const write = session.writeAudioChunk.bind(session);
    session.writeAudioChunk = (chunk, offset) => {
      if (!firstAudioChunkLogged) {
        firstAudioChunkLogged = true;
        write(chunk, offset);
        log("first_audio_chunk_received", sessionStartedAt, {
          chunkSamples: chunk.length,
          ready: readyAt !== null,
        });
        return;
      }
      write(chunk, offset);
    };
  }

  const setCallback = session.setInterimResultCallback.bind(session);
  session.setInterimResultCallback = (callback: InterimResultCallback) => {
    setCallback((segment) => {
      if (firstTranscriptUpdateAt === null) {
        firstTranscriptUpdateAt = performance.now();
        getLogger().verbose("[Transcription timing] first_transcript_update", {
          provider,
          takeId,
          elapsedMs: Math.max(
            0,
            Math.round(firstTranscriptUpdateAt - sessionStartedAt),
          ),
          sessionReadyMs:
            readyAt === null
              ? null
              : Math.max(0, Math.round(readyAt - sessionStartedAt)),
          segmentCharacters: segment.length,
        });
      }
      callback(segment);
    });
  };

  const finalize = session.finalize.bind(session);
  session.finalize = async (...args) => {
    const stoppedAt = performance.now();
    try {
      const result = await finalize(...args);
      log("stop_to_transcript_result", stoppedAt, {
        transcriptPresent: Boolean(result.rawTranscript?.trim()),
        warningCount: result.warnings.length,
      });
      return result;
    } catch (error) {
      log("stop_to_transcript_failure", stoppedAt, {
        errorType: error instanceof Error ? error.name : "unknown",
      });
      throw error;
    }
  };

  return session;
};
