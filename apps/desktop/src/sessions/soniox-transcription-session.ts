import { convertFloat32ToPCM16 } from "@maus-inc/voice-ai";
import { getAppState } from "../store";
import { getLogger } from "../utils/log.utils";
import { secureFetch } from "../utils/secure-fetch.utils";
import { readBoundedJsonResponse } from "../utils/bounded-response";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { createAudioChunkPump } from "../utils/audio-chunking.utils";
import { BaseApiTranscriptionSession } from "./base-api-transcription-session";
import type { RecordingSessionOptions } from "../types/transcription-session.types";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  createStartupSettler,
  createStreamSessionRuntime,
  type FinalizationOutcome,
} from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";
import {
  MAX_TRANSCRIPT_CHARACTERS,
  MAX_SOCKET_BUFFERED_BYTES,
  maxAudioBufferSamples,
} from "./streaming-limits";

const LOGGER_PREFIX = "Soniox WebSocket";
const TOKEN_URL = "https://api.soniox.com/v1/auth/temporary-api-key";
const SOCKET_URL = "wss://stt-rt.soniox.com/transcribe-websocket";
const DEFAULT_MODEL = "stt-rt-v6";
const MAX_TEMP_KEY_LENGTH = 4_096;
const MAX_AUDIO_BUFFER_SAMPLES = maxAudioBufferSamples(48_000);
export const SONIOX_LIVE_MAX_RECORDING_MS = 19 * 60 * 1_000;

type SonioxTokenResponse = { api_key?: unknown };
type SonioxToken = { text?: unknown; is_final?: unknown };
type SonioxResponse = {
  tokens?: unknown;
  finished?: unknown;
  error_code?: unknown;
  error_type?: unknown;
};
type SonioxSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
};

const getTemporaryApiKey = async (
  apiKey: string,
  signal?: AbortSignal,
): Promise<string> => {
  let response: Response;
  try {
    response = await secureFetch(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        usage_type: "transcribe_websocket",
        expires_in_seconds: 60,
        single_use: true,
        max_session_duration_seconds: 1_200,
      }),
      signal,
    });
  } catch {
    if (signal?.aborted) throw getStartupAbortReason(signal);
    throw new Error("Soniox credential request could not be completed");
  }
  if (!response.ok) {
    throw new Error(`Soniox credential request failed (${response.status})`);
  }
  const result = (await readBoundedJsonResponse(
    response,
    signal ?? new AbortController().signal,
    {
      maxBytes: 64 * 1024,
      invalidMessage: "Soniox returned an invalid temporary credential",
      oversizeMessage: "Soniox credential response exceeded 64 KiB.",
    },
  )) as SonioxTokenResponse;
  if (
    typeof result.api_key !== "string" ||
    !result.api_key.trim() ||
    result.api_key.length > MAX_TEMP_KEY_LENGTH
  ) {
    throw new Error("Soniox returned an invalid temporary credential");
  }
  return result.api_key.trim();
};

const createSonioxSession = async (args: {
  apiKey: string;
  sampleRate: number;
  language: string;
  onFinalTranscript: (text: string) => void;
  signal?: AbortSignal;
}): Promise<SonioxSession> => {
  const { apiKey, sampleRate, language, onFinalTranscript, signal } = args;
  const temporaryKey = await getTemporaryApiKey(apiKey, signal);
  if (signal?.aborted) throw getStartupAbortReason(signal);

  let socket: WebSocket | null = null;
  let finalized = false;
  let sessionError: Error | null = null;
  let audioSendFailure: Error | null = null;
  let storedTranscriptCharacters = 0;
  let finalTranscript = "";
  let partialTranscript = "";
  let callbackPending = "";
  let audioPump: ReturnType<typeof createAudioChunkPump> | null = null;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  const readTranscript = () =>
    `${finalTranscript}${partialTranscript}`
      .trim()
      .slice(0, MAX_TRANSCRIPT_CHARACTERS);
  const findLastCallbackBoundary = (
    text: string,
  ): { index: number; length: number } | null => {
    let boundary: { index: number; length: number } | null = null;
    const isWhitespaceAt = (index: number) => /\s/u.test(text[index] ?? "");
    for (let index = 0; index < text.length;) {
      if (!isWhitespaceAt(index)) {
        index += 1;
        continue;
      }
      const start = index;
      while (isWhitespaceAt(index)) index += 1;
      const endsAtWordBoundary =
        start > 0 &&
        index < text.length &&
        !isWhitespaceAt(start - 1) &&
        !isWhitespaceAt(index);
      if (endsAtWordBoundary || index === text.length) {
        boundary = { index: start, length: index - start };
      }
    }
    return boundary;
  };
  const flushCallback = (final = false): void => {
    const boundary = findLastCallbackBoundary(callbackPending);
    if (boundary) {
      const completeText = callbackPending.slice(0, boundary.index).trim();
      callbackPending = callbackPending
        .slice(boundary.index + boundary.length)
        .trimStart();
      if (completeText) onFinalTranscript(completeText);
    }
    if (final && callbackPending.trim()) {
      onFinalTranscript(callbackPending.trim());
      callbackPending = "";
    }
  };

  const {
    cleanup,
    finalize: finalizeStream,
    bookkeeper,
  } = createStreamSessionRuntime({
    loggerPrefix: LOGGER_PREFIX,
    isFinalized: () => finalized,
    readSessionError: () => sessionError,
    readSocket: () => socket,
    clearSocket: () => {
      socket = null;
    },
    readText: readTranscript,
    resetOwnBuffers: () => {
      audioPump?.resetBuffers();
      if (keepaliveTimer !== null) clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    },
    markFinalized: () => {
      finalized = true;
      // Keep the final token tail buffered until no more server tokens can
      // arrive. Flushing here can split a word across callbacks if the server
      // sends the rest of that word after the stop frame.
      if (keepaliveTimer !== null) clearInterval(keepaliveTimer);
      keepaliveTimer = null;
      audioPump?.flushPendingSamples(true, true);
      if (!sessionError && audioSendFailure) {
        sessionError = new Error("Soniox could not send captured audio", {
          cause: audioSendFailure,
        });
      }
    },
    send: (stop, ws) => {
      stop.armTimeout(
        FINALIZATION_BOUNDS.sonioxMs,
        "Timed out waiting for Soniox to finish the transcript,",
      );
      try {
        // Soniox ends a stream with an empty TEXT frame, not an empty binary
        // audio frame. Keep the socket open until its `finished` response.
        ws.send("");
      } catch {
        bookkeeper.complete("not_open");
      }
    },
  });

  const finalize = async (): Promise<FinalizationOutcome> => {
    try {
      return await finalizeStream();
    } finally {
      // At this point a confirmed `finished`, an unconfirmed close/timeout,
      // or a terminal error has settled the wait, so the server cannot extend
      // a pending token tail. Flush now to keep callback boundaries word-safe.
      flushCallback(true);
    }
  };

  audioPump = createAudioChunkPump({
    sampleRate,
    minChunkDurationMs: 20,
    maxChunkDurationMs: 100,
    maxBufferedSamples: Math.min(MAX_AUDIO_BUFFER_SAMPLES, sampleRate * 5),
    canSend: () => !sessionError && socket?.readyState === WebSocket.OPEN,
    isFinalizing: () => finalized,
    sendChunk: (chunk) => {
      if (!chunk.length || socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
        throw new Error("Soniox audio socket backpressure limit exceeded");
      }
      // Soniox accepts raw PCM16 audio in binary frames. The samples are
      // little-endian; the sample rate remains the device rate in the config.
      socket.send(convertFloat32ToPCM16(chunk));
      audioSendFailure = null;
    },
    onError: (error) => {
      audioSendFailure =
        error instanceof Error ? error : new Error(String(error));
      getLogger().warning(`[${LOGGER_PREFIX}] Audio send needs retry`, error);
    },
  });

  const writeAudioChunk = (chunk: Float32Array) => {
    if (finalized || !audioPump) return;
    try {
      audioPump.pushSamples(chunk);
      audioPump.flushPendingSamples(false);
    } catch (error) {
      sessionError = new Error("Soniox audio buffer limit was exceeded", {
        cause: error,
      });
      getLogger().warning(`[${LOGGER_PREFIX}] Audio buffering failed`, error);
    }
  };

  return new Promise((resolve, reject) => {
    const session = { finalize, cleanup, writeAudioChunk };
    const settler = createStartupSettler<SonioxSession>({
      signal,
      cleanup,
      resolve,
      reject,
      session,
    });
    if (settler.settled) return;

    try {
      socket = new WebSocket(SOCKET_URL, ["soniox-api-key", temporaryKey]);
    } catch {
      settler.rejectStartup(new Error("Soniox WebSocket could not be created"));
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
            model: DEFAULT_MODEL,
            audio_format: "pcm_s16le",
            sample_rate: sampleRate,
            num_channels: 1,
            ...(language && language !== "auto"
              ? {
                  language_hints: [language.split(/[-_]/, 1)[0]!.toLowerCase()],
                }
              : {}),
            enable_endpoint_detection: true,
          }),
        );
        audioPump?.flushPendingSamples(false);
        keepaliveTimer = setInterval(() => {
          if (
            finalized ||
            sessionError ||
            socket?.readyState !== WebSocket.OPEN
          )
            return;
          try {
            socket.send(JSON.stringify({ type: "keepalive" }));
          } catch {
            sessionError = new Error("Soniox keepalive could not be sent");
          }
        }, 10_000);
        settler.resolveStartup();
      } catch {
        settler.rejectStartup(new Error("Soniox session setup failed"));
      }
    };

    const handleProviderError = (response: SonioxResponse): void => {
      const suffix =
        typeof response.error_type === "string" &&
        /^[a-z0-9_-]{1,80}$/i.test(response.error_type)
          ? `: ${response.error_type}`
          : "";
      sessionError ??= new Error(
        `Soniox transcription failed (${response.error_code})${suffix}`,
      );
      if (bookkeeper.pending) bookkeeper.complete("not_open");
      // A provider error is terminal for this stream. Detach the socket now so
      // captured audio and keepalives stop instead of waiting for user stop.
      cleanup();
    };

    const handleTokens = (tokens: unknown[]): void => {
      let finalPiece = "";
      let partialPiece = "";
      for (const rawToken of tokens) {
        if (!rawToken || typeof rawToken !== "object") continue;
        const token = rawToken as SonioxToken;
        if (
          typeof token.text !== "string" ||
          /^<(?:end|fin|speaker_id_\d+)>$/i.test(token.text)
        ) {
          continue;
        }
        if (token.is_final === true) finalPiece += token.text;
        else partialPiece += token.text;
      }
      if (
        finalPiece &&
        storedTranscriptCharacters < MAX_TRANSCRIPT_CHARACTERS
      ) {
        const boundedPiece = finalPiece.slice(
          0,
          MAX_TRANSCRIPT_CHARACTERS - storedTranscriptCharacters,
        );
        finalTranscript += boundedPiece;
        callbackPending += boundedPiece;
        storedTranscriptCharacters += boundedPiece.length;
        flushCallback();
      }
      partialTranscript = partialPiece.slice(0, 20_000);
    };

    const handleProviderResponse = (response: SonioxResponse): void => {
      if (typeof response.error_code === "number") {
        handleProviderError(response);
        return;
      }
      if (Array.isArray(response.tokens)) handleTokens(response.tokens);
      if (response.finished === true) {
        flushCallback(true);
        bookkeeper.complete("confirmed");
      }
    };

    socket.onmessage = (event) => {
      try {
        handleProviderResponse(
          JSON.parse(String(event.data)) as SonioxResponse,
        );
      } catch (error) {
        sessionError = new Error("Soniox returned an invalid response", {
          cause: error,
        });
        if (bookkeeper.pending) bookkeeper.complete("not_open");
      }
    };

    socket.onerror = () => {
      if (!settler.settled) {
        settler.rejectStartup(new Error("Soniox WebSocket connection failed"));
      } else {
        sessionError = new Error("Soniox WebSocket connection failed");
        if (bookkeeper.pending) bookkeeper.complete("not_open");
        cleanup();
      }
    };
    socket.onclose = () => {
      if (!settler.settled) {
        settler.rejectStartup(
          new Error("Soniox WebSocket closed during startup"),
        );
        return;
      }
      if (bookkeeper.pending) bookkeeper.complete("not_open");
      cleanup();
    };
  });
};

export class SonioxTranscriptionSession extends BaseApiTranscriptionSession {
  private startupPromise: Promise<void> | null = null;
  private readonly apiKey: string;

  constructor(apiKey: string) {
    super({
      providerLabel: "Soniox",
      inferenceDevice: "API • Soniox (Streaming)",
    });
    this.apiKey = apiKey;
  }

  supportsStreaming(): boolean {
    return !this.isUsingBatchFallback;
  }

  getMaximumRecordingDurationMs(): number {
    return SONIOX_LIVE_MAX_RECORDING_MS;
  }

  async onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void> {
    this.startupPromise = this.startRealtimeWithBatchFallback(
      async () => {
        const state = getAppState();
        const language =
          options?.dictationLanguage ??
          (await loadMyEffectiveDictationLanguage(state));
        if (signal?.aborted) throw getStartupAbortReason(signal);
        this.streamSession = await createSonioxSession({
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
