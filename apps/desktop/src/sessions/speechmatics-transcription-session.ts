import { convertFloat32ToPCM16 } from "@maus-inc/voice-ai";
import { getAppState } from "../store";
import { getLogger } from "../utils/log.utils";
import { toSpeechmaticsLanguageCode } from "../utils/speechmatics.utils";
import { secureFetch } from "../utils/secure-fetch.utils";
import { readBoundedJsonResponse } from "../utils/bounded-response";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { createAudioChunkPump } from "../utils/audio-chunking.utils";
import { BaseApiTranscriptionSession } from "./base-api-transcription-session";
import type { RecordingSessionOptions } from "../types/transcription-session.types";
import { createTranscriptAccumulator } from "./transcript-accumulator.utils";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  attachStreamingSocketHandlers,
  createStartupSettler,
  createStreamSessionRuntime,
  type FinalizationOutcome,
} from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";
import {
  MAX_TRANSCRIPT_CHARACTERS,
  MAX_SOCKET_BUFFERED_BYTES,
} from "./streaming-limits";

const LOGGER_PREFIX = "Speechmatics WebSocket";
const TEMPORARY_KEY_URL = "https://mp.speechmatics.com/v1/jwts?type=rt";
const REALTIME_SOCKET_URL = "wss://global.rt.speechmatics.com/v2/";
const MAX_TEMPORARY_KEY_LENGTH = 8_192;
const MAX_BUFFERED_AUDIO_SAMPLES = 5 * 48_000;

export const SPEECHMATICS_LIVE_MAX_RECORDING_MS = 47 * 60 * 60 * 1_000;

type TemporaryKeyResponse = { key_value?: unknown };
type SpeechmaticsMessage = {
  message?: unknown;
  metadata?: { transcript?: unknown };
  reason?: unknown;
  type?: unknown;
};
type SpeechmaticsSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
};

const requestTemporaryKey = async (
  apiKey: string,
  signal?: AbortSignal,
): Promise<string> => {
  let response: Response;
  try {
    response = await secureFetch(TEMPORARY_KEY_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ttl: 60 }),
      signal,
    });
  } catch {
    if (signal?.aborted) throw getStartupAbortReason(signal);
    throw new Error("Speechmatics credential request could not be completed");
  }
  if (!response.ok) {
    throw new Error(
      `Speechmatics credential request failed (${response.status})`,
    );
  }
  const payload = (await readBoundedJsonResponse(
    response,
    signal ?? new AbortController().signal,
    {
      maxBytes: 64 * 1024,
      invalidMessage: "Speechmatics returned an invalid temporary credential",
      oversizeMessage: "Speechmatics credential response exceeded 64 KiB.",
    },
  )) as TemporaryKeyResponse;
  if (
    typeof payload.key_value !== "string" ||
    !payload.key_value.trim() ||
    payload.key_value.length > MAX_TEMPORARY_KEY_LENGTH
  ) {
    throw new Error("Speechmatics returned an invalid temporary credential");
  }
  return payload.key_value.trim();
};

const createSpeechmaticsSession = async (args: {
  apiKey: string;
  sampleRate: number;
  language: string;
  onFinalTranscript: (text: string) => void;
  signal?: AbortSignal;
}): Promise<SpeechmaticsSession> => {
  const { apiKey, sampleRate, language, onFinalTranscript, signal } = args;
  const providerLanguage = toSpeechmaticsLanguageCode(language);
  if (!providerLanguage) {
    throw new Error(
      "Speechmatics Realtime requires a specific language. Automatic detection uses batch transcription.",
    );
  }
  const temporaryKey = await requestTemporaryKey(apiKey, signal);
  if (signal?.aborted) throw getStartupAbortReason(signal);

  let socket: WebSocket | null = null;
  let recognitionStarted = false;
  let finalized = false;
  let sessionError: Error | null = null;
  let audioSendFailure: Error | null = null;
  let sentAudioChunkCount = 0;
  let storedTranscriptCharacters = 0;
  const transcriptState = createTranscriptAccumulator();
  let audioPump: ReturnType<typeof createAudioChunkPump> | null = null;
  const readTranscript = () =>
    transcriptState.text().slice(0, MAX_TRANSCRIPT_CHARACTERS);

  const { cleanup, finalize, bookkeeper } = createStreamSessionRuntime({
    loggerPrefix: LOGGER_PREFIX,
    isFinalized: () => finalized,
    readSessionError: () => sessionError ?? audioSendFailure,
    readSocket: () => socket,
    clearSocket: () => {
      socket = null;
    },
    readText: readTranscript,
    resetOwnBuffers: () => audioPump?.resetBuffers(),
    markFinalized: () => {
      finalized = true;
      audioPump?.flushPendingSamples(true, true);
    },
    send: (stop, ws) => {
      stop.armTimeout(
        FINALIZATION_BOUNDS.speechmaticsMs,
        "Timed out waiting for Speechmatics to finish the transcript,",
      );
      try {
        // Speechmatics's SDKs use the sent-frame count for last_seq_no, with
        // zero for an empty stream. Keep
        // the socket open until EndOfTranscript confirms all finals arrived.
        ws.send(
          JSON.stringify({
            message: "EndOfStream",
            last_seq_no: sentAudioChunkCount,
          }),
        );
      } catch {
        bookkeeper.complete("not_open");
      }
    },
  });

  audioPump = createAudioChunkPump({
    sampleRate,
    minChunkDurationMs: 20,
    maxChunkDurationMs: 100,
    maxBufferedSamples: Math.min(MAX_BUFFERED_AUDIO_SAMPLES, sampleRate * 5),
    canSend: () => recognitionStarted && socket?.readyState === WebSocket.OPEN,
    isFinalizing: () => finalized,
    sendChunk: (chunk) => {
      if (!chunk.length || socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
        throw new Error(
          "Speechmatics audio socket backpressure limit exceeded",
        );
      }
      socket.send(convertFloat32ToPCM16(chunk));
      audioSendFailure = null;
      sentAudioChunkCount += 1;
    },
    onError: (error) => {
      audioSendFailure = new Error(
        "Speechmatics could not send captured audio",
        {
          cause: error,
        },
      );
      getLogger().warning(`[${LOGGER_PREFIX}] Audio send failed`, error);
    },
  });

  const writeAudioChunk = (chunk: Float32Array) => {
    if (finalized || !audioPump) return;
    try {
      audioPump.pushSamples(chunk);
      audioPump.flushPendingSamples(false);
    } catch (error) {
      sessionError = new Error("Speechmatics audio buffer limit was exceeded", {
        cause: error,
      });
      getLogger().warning(`[${LOGGER_PREFIX}] Audio buffering failed`, error);
    }
  };

  return new Promise((resolve, reject) => {
    const session = { finalize, cleanup, writeAudioChunk };
    const settler = createStartupSettler<SpeechmaticsSession>({
      signal,
      cleanup,
      resolve,
      reject,
      session,
    });
    if (settler.settled) return;

    try {
      // Speechmatics recommends a temporary Realtime key for browser clients;
      // the long-lived key is never placed in a WebSocket URL or subprotocol.
      socket = new WebSocket(
        `${REALTIME_SOCKET_URL}?jwt=${encodeURIComponent(temporaryKey)}`,
      );
    } catch {
      settler.rejectStartup(
        new Error("Speechmatics WebSocket could not be created"),
      );
      return;
    }

    socket.onopen = () => {
      if (signal?.aborted) {
        settler.rejectStartup(getStartupAbortReason(signal));
        return;
      }
      try {
        socket?.send(
          JSON.stringify({
            message: "StartRecognition",
            audio_format: {
              type: "raw",
              encoding: "pcm_s16le",
              sample_rate: sampleRate,
            },
            transcription_config: {
              language: providerLanguage,
              enable_partials: true,
            },
          }),
        );
      } catch {
        settler.rejectStartup(new Error("Speechmatics session setup failed"));
      }
    };

    const handleFinalTranscript = (data: SpeechmaticsMessage): void => {
      const value = data.metadata?.transcript;
      const finalText = typeof value === "string" ? value.trim() : "";
      if (!finalText || storedTranscriptCharacters >= MAX_TRANSCRIPT_CHARACTERS)
        return;
      const boundedText = finalText.slice(
        0,
        MAX_TRANSCRIPT_CHARACTERS - storedTranscriptCharacters,
      );
      transcriptState.appendFinal(boundedText);
      storedTranscriptCharacters += boundedText.length;
      transcriptState.setPartial("");
      onFinalTranscript(boundedText);
    };

    const handlePartialTranscript = (data: SpeechmaticsMessage): void => {
      const partial = data.metadata?.transcript;
      transcriptState.setPartial(
        typeof partial === "string" ? partial.slice(0, 20_000) : "",
      );
    };

    const handleSpeechmaticsError = (data: SpeechmaticsMessage): void => {
      const detail =
        typeof data.reason === "string" ? `: ${data.reason.slice(0, 160)}` : "";
      sessionError = new Error(`Speechmatics rejected the session${detail}`);
      if (!settler.settled) settler.rejectStartup(sessionError);
      else if (bookkeeper.pending) bookkeeper.complete("not_open");
    };

    const handleTranscriptMessage = (data: SpeechmaticsMessage): void => {
      const message = typeof data.message === "string" ? data.message : "";
      switch (message) {
        case "RecognitionStarted":
          recognitionStarted = true;
          audioPump?.flushPendingSamples(false);
          settler.resolveStartup();
          return;
        case "AddPartialTranscript":
          handlePartialTranscript(data);
          return;
        case "AddTranscript":
          handleFinalTranscript(data);
          return;
        case "EndOfTranscript":
          bookkeeper.complete("confirmed");
          return;
        case "Error":
          handleSpeechmaticsError(data);
      }
    };

    socket.onmessage = (event) => {
      try {
        handleTranscriptMessage(
          JSON.parse(String(event.data)) as SpeechmaticsMessage,
        );
      } catch (error) {
        sessionError = new Error("Speechmatics returned an invalid response", {
          cause: error,
        });
        if (!settler.settled) settler.rejectStartup(sessionError);
        else if (bookkeeper.pending) bookkeeper.complete("not_open");
      }
    };

    attachStreamingSocketHandlers({
      socket,
      settler,
      cleanup,
      loggerPrefix: LOGGER_PREFIX,
      earlyCloseErrorMessage: "WebSocket closed before recognition started",
      onSettledClose: () => {
        if (finalized && bookkeeper.pending)
          bookkeeper.complete("socket_closed");
      },
    });
  });
};

export class SpeechmaticsTranscriptionSession extends BaseApiTranscriptionSession {
  private startupPromise: Promise<void> | null = null;
  private readonly apiKey: string;

  constructor(apiKey: string) {
    super({
      providerLabel: "Speechmatics",
      inferenceDevice: "API • Speechmatics (Streaming)",
    });
    this.apiKey = apiKey;
  }

  supportsStreaming(): boolean {
    return !this.isUsingBatchFallback;
  }

  getMaximumRecordingDurationMs(): number {
    return SPEECHMATICS_LIVE_MAX_RECORDING_MS;
  }

  async onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void> {
    this.startupPromise = this.startRealtimeWithBatchFallback(
      async () => {
        const language =
          options?.dictationLanguage ??
          (await loadMyEffectiveDictationLanguage(getAppState()));
        if (signal?.aborted) throw getStartupAbortReason(signal);
        this.streamSession = await createSpeechmaticsSession({
          apiKey: this.apiKey,
          sampleRate,
          language,
          onFinalTranscript: (text) => this.emitInterimResult(text),
          signal,
        });
      },
      sampleRate,
      signal,
      options,
    );
    await this.startupPromise;
  }

  async finalize(
    audio: Parameters<BaseApiTranscriptionSession["finalize"]>[0],
    options?: RecordingSessionOptions,
  ) {
    if (this.startupPromise) await this.startupPromise.catch(() => undefined);
    return super.finalize(audio, options);
  }
}
