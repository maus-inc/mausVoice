import { convertFloat32ToBase64PCM16 } from "@maus-inc/voice-ai";
import type { OpenAIRealtimeCompatibleConfig } from "@maus-inc/types";
import { getAppState } from "../store";
import { getLogger } from "../utils/log.utils";
import { secureFetch } from "../utils/secure-fetch.utils";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { createAudioChunkPump } from "../utils/audio-chunking.utils";
import { createStreamingResampler } from "../utils/gladia.utils";
import type { StreamingResampler } from "../utils/gladia.utils";
import { BaseApiTranscriptionSession } from "./base-api-transcription-session";
import type { RecordingSessionOptions } from "../types/transcription-session.types";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  createStartupSettler,
  createStreamSessionRuntime,
  type FinalizationOutcome,
} from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";
import { NativeWebSocketAdapter } from "./native-websocket-adapter";
import {
  buildOpenAIRealtimeConnectArgs,
  type StreamingTemplateContext,
} from "../utils/custom-streaming.utils";

type OpenAIRealtimeSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
};

type OpenAIClientSecretResponse = {
  value?: unknown;
  expires_at?: unknown;
};

type OpenAIRealtimeEvent = {
  type?: unknown;
  item_id?: unknown;
  delta?: unknown;
  transcript?: unknown;
  error?: { message?: unknown; type?: unknown };
};

const REALTIME_TRANSCRIPTION_URL =
  "wss://api.openai.com/v1/realtime?intent=transcription";
const REALTIME_CLIENT_SECRET_URL =
  "https://api.openai.com/v1/realtime/client_secrets";
const AUDIO_SAMPLE_RATE = 24_000;
const LOGGER_PREFIX = "OpenAI Realtime transcription";
const MAX_AUDIO_BUFFER_SAMPLES = AUDIO_SAMPLE_RATE * 5;

const redactSessionCredential = (
  message: string,
  credentials: string[],
): string => {
  let safe = message;
  for (const credential of credentials) {
    if (credential) safe = safe.replaceAll(credential, "[redacted]");
  }
  return safe.slice(0, 240);
};
const MAX_TEMP_CREDENTIAL_LENGTH = 4_096;
const MAX_TRANSCRIPT_CHARACTERS = 200_000;
const MAX_ITEM_TRANSCRIPT_CHARACTERS = 20_000;
const MAX_COMMITTED_ITEMS = 4_096;
const MAX_EVENT_ID_LENGTH = 256;
const MAX_SOCKET_BUFFERED_BYTES = 512 * 1_024;
const COMMIT_INTERVAL_SAMPLES = AUDIO_SAMPLE_RATE * 3;

const getOpenAIClientSecret = async (
  apiKey: string,
  model: string,
  language: string,
  signal?: AbortSignal,
): Promise<string> => {
  let response: Response;
  try {
    response = await secureFetch(REALTIME_CLIENT_SECRET_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session: {
          type: "transcription",
          audio: {
            input: {
              transcription: {
                model,
                ...(language && language !== "auto" ? { language } : {}),
              },
            },
          },
        },
      }),
      signal,
    });
  } catch {
    if (signal?.aborted) throw getStartupAbortReason(signal);
    throw new Error(
      "OpenAI Realtime credential request could not be completed",
    );
  }
  if (!response.ok) {
    throw new Error(
      `OpenAI Realtime credential request failed (${response.status})`,
    );
  }

  const result = (await response.json()) as OpenAIClientSecretResponse;
  if (
    typeof result.value !== "string" ||
    result.value.trim().length === 0 ||
    result.value.length > MAX_TEMP_CREDENTIAL_LENGTH
  ) {
    throw new Error("OpenAI Realtime returned an invalid temporary credential");
  }
  if (
    typeof result.expires_at !== "number" ||
    !Number.isFinite(result.expires_at) ||
    result.expires_at <= Date.now() / 1000
  ) {
    throw new Error("OpenAI Realtime returned an expired temporary credential");
  }
  return result.value.trim();
};

const createOpenAIRealtimeSession = async (args: {
  apiKey: string;
  model: string;
  sampleRate: number;
  language: string;
  onFinalTranscript: (text: string) => void;
  signal?: AbortSignal;
  realtimeConfig?: OpenAIRealtimeCompatibleConfig;
}): Promise<OpenAIRealtimeSession> => {
  const {
    apiKey,
    model,
    sampleRate,
    language,
    onFinalTranscript,
    signal,
    realtimeConfig,
  } = args;
  const sessionStartedAt = performance.now();
  let setupCompletedAt: number | null = null;
  let firstAudioAt: number | null = null;
  let firstFinalTranscriptAt: number | null = null;
  let finalizationRequestedAt: number | null = null;
  let finalizationTimingLogged = false;
  const sessionModel = realtimeConfig?.model ?? model;
  const sessionLanguage = realtimeConfig?.language ?? language;
  const credential = realtimeConfig
    ? apiKey.trim()
    : await getOpenAIClientSecret(
        apiKey,
        sessionModel,
        sessionLanguage,
        signal,
      );
  if (signal?.aborted) throw getStartupAbortReason(signal);
  const connectionContext: StreamingTemplateContext = {
    model: sessionModel,
    language: sessionLanguage,
    sampleRate: AUDIO_SAMPLE_RATE,
    encoding: "pcm_s16le",
    prompt: realtimeConfig?.prompt ?? "",
    keywords: realtimeConfig?.keywords ?? [],
    sessionId: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
  };
  const customConnection = realtimeConfig
    ? buildOpenAIRealtimeConnectArgs(
        realtimeConfig,
        credential,
        connectionContext,
      )
    : null;

  let socket: WebSocket | null = null;
  let sessionReady = false;
  let sessionUpdateSent = false;
  let finalized = false;
  let sessionError: Error | null = null;
  let resampler: StreamingResampler | null = null;
  let committedItems: string[] = [];
  const completedItems = new Map<string, string>();
  const partialItems = new Map<string, string>();
  let emittedItemCount = 0;
  let storedTranscriptCharacters = 0;
  let totalSamplesSent = 0;
  let samplesSinceCommit = 0;
  let commitRequestCount = 0;
  let acknowledgedCommitCount = 0;
  let finalizationRequested = false;

  const readTranscript = () =>
    committedItems
      .map(
        (itemId) =>
          completedItems.get(itemId) ?? partialItems.get(itemId) ?? "",
      )
      .filter(Boolean)
      .join(" ")
      .slice(0, MAX_TRANSCRIPT_CHARACTERS);

  const maybeCompleteFinalize = () => {
    if (
      finalizationRequested &&
      acknowledgedCommitCount === commitRequestCount &&
      emittedItemCount >= committedItems.length
    ) {
      if (!finalizationTimingLogged && finalizationRequestedAt !== null) {
        finalizationTimingLogged = true;
        getLogger().verbose("[OpenAI Realtime] Streaming timing", {
          setupMs:
            setupCompletedAt === null
              ? null
              : Math.round(setupCompletedAt - sessionStartedAt),
          firstAudioMs:
            firstAudioAt === null
              ? null
              : Math.round(firstAudioAt - sessionStartedAt),
          firstFinalTranscriptMs:
            firstFinalTranscriptAt === null
              ? null
              : Math.round(firstFinalTranscriptAt - sessionStartedAt),
          finalizeWaitMs: Math.round(
            performance.now() - finalizationRequestedAt,
          ),
        });
      }
      bookkeeper.complete("confirmed");
    }
  };

  const flushCompletedItems = () => {
    while (emittedItemCount < committedItems.length) {
      const itemId = committedItems[emittedItemCount];
      if (!itemId || !completedItems.has(itemId)) return;
      const transcript = completedItems.get(itemId) ?? "";
      emittedItemCount += 1;
      if (transcript) onFinalTranscript(transcript);
    }
    maybeCompleteFinalize();
  };

  const sendCommit = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      commitRequestCount += 1;
      samplesSinceCommit = 0;
      return true;
    } catch (error) {
      sessionError = new Error(
        "OpenAI Realtime could not commit captured audio",
        {
          cause: error,
        },
      );
      if (finalizationRequested) bookkeeper.complete("not_open");
      return false;
    }
  };

  const sendAudio = (samples: Float32Array) => {
    if (
      !socket ||
      socket.readyState !== WebSocket.OPEN ||
      samples.length === 0
    ) {
      return;
    }
    if (socket.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
      throw new Error("OpenAI Realtime WebSocket backpressure limit reached");
    }
    socket.send(
      JSON.stringify({
        type: "input_audio_buffer.append",
        audio: convertFloat32ToBase64PCM16(samples),
      }),
    );
    totalSamplesSent += samples.length;
    firstAudioAt ??= performance.now();
    samplesSinceCommit += samples.length;
    if (samplesSinceCommit >= COMMIT_INTERVAL_SAMPLES) sendCommit();
  };

  const pump = createAudioChunkPump({
    sampleRate: AUDIO_SAMPLE_RATE,
    minChunkDurationMs: 20,
    maxChunkDurationMs: 100,
    maxBufferedSamples: MAX_AUDIO_BUFFER_SAMPLES,
    canSend: () => sessionReady && socket?.readyState === WebSocket.OPEN,
    isFinalizing: () => finalized,
    sendChunk: sendAudio,
    onError: (error) => {
      sessionError = new Error(
        "OpenAI Realtime could not send captured audio",
        {
          cause: error,
        },
      );
    },
  });

  const { cleanup, finalize, bookkeeper } = createStreamSessionRuntime({
    loggerPrefix: LOGGER_PREFIX,
    isFinalized: () => finalized,
    markFinalized: () => {
      try {
        const tail = resampler?.flush();
        if (tail && tail.length > 0) pump.pushSamples(tail);
        pump.flushPendingSamples(true, true);
      } catch (error) {
        sessionError = new Error(
          "OpenAI Realtime could not flush the final audio",
          {
            cause: error,
          },
        );
      }
      finalized = true;
    },
    readSessionError: () => sessionError,
    readSocket: () => socket,
    clearSocket: () => {
      socket = null;
      sessionReady = false;
    },
    readText: readTranscript,
    send: (stop) => {
      finalizationRequested = true;
      finalizationRequestedAt = performance.now();
      if (totalSamplesSent === 0 && commitRequestCount === 0) {
        stop.answer("confirmed");
        return;
      }
      stop.armTimeout(
        FINALIZATION_BOUNDS.openAiMs,
        "Timed out waiting for the final transcript,",
      );
      if (samplesSinceCommit > 0) sendCommit();
      maybeCompleteFinalize();
    },
  });

  const writeAudioChunk = (chunk: Float32Array) => {
    if (finalized || !resampler) return;
    try {
      const converted = resampler.process(chunk);
      if (converted.length > 0) {
        pump.pushSamples(converted);
        pump.flushPendingSamples();
      }
    } catch (error) {
      sessionError = new Error("OpenAI Realtime audio buffering failed", {
        cause: error,
      });
    }
  };

  return new Promise<OpenAIRealtimeSession>((resolve, reject) => {
    const settler = createStartupSettler<OpenAIRealtimeSession>({
      signal,
      cleanup,
      resolve,
      reject,
      session: { finalize, cleanup, writeAudioChunk },
    });
    if (settler.settled) return;

    resampler = createStreamingResampler(sampleRate, AUDIO_SAMPLE_RATE);
    try {
      socket = customConnection
        ? (new NativeWebSocketAdapter(
            customConnection.url,
            customConnection.headers,
            realtimeConfig?.connectionTimeoutMs,
          ) as unknown as WebSocket)
        : new WebSocket(REALTIME_TRANSCRIPTION_URL, [
            "realtime",
            `openai-insecure-api-key.${credential}`,
          ]);
    } catch {
      settler.rejectStartup(
        new Error("OpenAI Realtime WebSocket could not be created"),
      );
      return;
    }

    const activeSocket = socket;
    const sendSessionUpdate = () => {
      if (sessionUpdateSent) return;
      const prompt = [
        realtimeConfig?.prompt?.trim(),
        realtimeConfig?.keywords?.length
          ? `Keywords: ${realtimeConfig.keywords.join(", ")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
      const configuration = {
        type: "session.update",
        session: {
          type: "transcription",
          audio: {
            input: {
              format: { type: "audio/pcm", rate: AUDIO_SAMPLE_RATE },
              transcription: {
                model: sessionModel,
                ...(sessionLanguage && sessionLanguage !== "auto"
                  ? { language: sessionLanguage }
                  : {}),
                ...(prompt ? { prompt } : {}),
              },
              turn_detection: null,
            },
          },
        },
      };
      activeSocket.send(JSON.stringify(configuration));
      sessionUpdateSent = true;
    };
    activeSocket.onopen = () => {
      if (signal?.aborted) {
        settler.rejectStartup(getStartupAbortReason(signal));
        return;
      }
      try {
        // Send on open instead of waiting for session.created: the native
        // WebSocket bridge can deliver that first server event before JS adds
        // its listener. Repeating the update on session.created is guarded.
        sendSessionUpdate();
      } catch (error) {
        const setupError = new Error(
          "OpenAI Realtime session configuration could not be sent",
          { cause: error },
        );
        sessionError = setupError;
        settler.rejectStartup(setupError);
      }
    };
    activeSocket.onmessage = (event) => {
      try {
        const data = JSON.parse(String(event.data)) as OpenAIRealtimeEvent;
        if (data.type === "session.created") {
          sendSessionUpdate();
          return;
        }
        if (data.type === "session.updated") {
          setupCompletedAt ??= performance.now();
          sessionReady = true;
          pump.flushPendingSamples();
          settler.resolveStartup();
          return;
        }
        if (data.type === "input_audio_buffer.committed") {
          if (
            acknowledgedCommitCount >= commitRequestCount ||
            committedItems.length >= MAX_COMMITTED_ITEMS ||
            typeof data.item_id !== "string" ||
            data.item_id.length === 0 ||
            data.item_id.length > MAX_EVENT_ID_LENGTH ||
            committedItems.includes(data.item_id)
          ) {
            sessionError = new Error(
              "OpenAI Realtime returned an invalid committed audio item",
            );
            if (finalizationRequested) bookkeeper.complete("socket_closed");
            return;
          }
          acknowledgedCommitCount += 1;
          committedItems = [...committedItems, data.item_id];
          flushCompletedItems();
          maybeCompleteFinalize();
          return;
        }
        // The strategy callback appends stable segments, while provider deltas
        // are revisable and segment-scoped. Retain deltas only as a partial
        // transcript for failures; surface the segment once `completed` arrives.
        if (data.type === "conversation.item.input_audio_transcription.delta") {
          if (
            typeof data.item_id === "string" &&
            data.item_id.length <= MAX_EVENT_ID_LENGTH &&
            committedItems.includes(data.item_id) &&
            typeof data.delta === "string" &&
            !completedItems.has(data.item_id)
          ) {
            const previous = partialItems.get(data.item_id) ?? "";
            const availableCharacters = Math.max(
              0,
              MAX_TRANSCRIPT_CHARACTERS - storedTranscriptCharacters,
            );
            const next = `${previous}${data.delta}`.slice(
              0,
              Math.min(
                MAX_ITEM_TRANSCRIPT_CHARACTERS,
                previous.length + availableCharacters,
              ),
            );
            storedTranscriptCharacters += next.length - previous.length;
            partialItems.set(data.item_id, next);
          }
          return;
        }
        if (
          data.type === "conversation.item.input_audio_transcription.completed"
        ) {
          if (
            typeof data.item_id === "string" &&
            data.item_id.length <= MAX_EVENT_ID_LENGTH &&
            committedItems.includes(data.item_id) &&
            typeof data.transcript === "string" &&
            !completedItems.has(data.item_id)
          ) {
            const previousPartial = partialItems.get(data.item_id) ?? "";
            storedTranscriptCharacters -= previousPartial.length;
            partialItems.delete(data.item_id);
            const finalText = data.transcript.slice(
              0,
              Math.min(
                MAX_ITEM_TRANSCRIPT_CHARACTERS,
                MAX_TRANSCRIPT_CHARACTERS - storedTranscriptCharacters,
              ),
            );
            completedItems.set(data.item_id, finalText);
            storedTranscriptCharacters += finalText.length;
            firstFinalTranscriptAt ??= performance.now();
            flushCompletedItems();
          }
          return;
        }
        if (
          data.type === "conversation.item.input_audio_transcription.failed"
        ) {
          sessionError = new Error(
            "OpenAI Realtime could not transcribe the committed audio",
          );
          if (!settler.settled) settler.rejectStartup(sessionError);
          else if (finalized) bookkeeper.complete("socket_closed");
          else cleanup();
          return;
        }
        if (data.type === "error") {
          const message =
            typeof data.error?.message === "string"
              ? redactSessionCredential(data.error.message, [
                  apiKey.trim(),
                  credential,
                ])
              : "OpenAI Realtime rejected the session";
          sessionError = new Error(message);
          if (!settler.settled) settler.rejectStartup(sessionError);
          else if (finalized) bookkeeper.complete("socket_closed");
          else cleanup();
        }
      } catch (error) {
        const protocolError = new Error(
          "OpenAI Realtime returned an invalid event",
          { cause: error },
        );
        sessionError = protocolError;
        if (!settler.settled) settler.rejectStartup(protocolError);
        else if (finalizationRequested) bookkeeper.complete("socket_closed");
        else cleanup();
      }
    };
    activeSocket.onerror = () => {
      const error = new Error("OpenAI Realtime WebSocket connection failed");
      sessionError = error;
      if (!settler.settled) settler.rejectStartup(error);
      else if (finalized) bookkeeper.complete("socket_closed");
      else cleanup();
    };
    activeSocket.onclose = () => {
      if (!settler.settled) {
        settler.rejectStartup(
          new Error("OpenAI Realtime closed before session setup completed"),
        );
      } else {
        if (finalized) bookkeeper.complete("socket_closed");
        cleanup();
      }
    };
  });
};

export class OpenAIRealtimeTranscriptionSession extends BaseApiTranscriptionSession {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly realtimeConfig: OpenAIRealtimeCompatibleConfig | null;
  private startupPromise: Promise<void> | null = null;

  constructor(
    apiKey: string,
    model: string | null,
    realtimeConfig: OpenAIRealtimeCompatibleConfig | null = null,
  ) {
    const providerLabel = realtimeConfig ? "OpenAI-compatible" : "OpenAI";
    super({
      providerLabel,
      inferenceDevice: `API • ${providerLabel} Realtime (Streaming)`,
    });
    this.apiKey = apiKey;
    this.realtimeConfig = realtimeConfig;
    this.model = model ?? realtimeConfig?.model ?? "gpt-live-transcribe";
  }

  supportsStreaming(): boolean {
    return !this.isUsingBatchFallback;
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
        this.streamSession = await createOpenAIRealtimeSession({
          apiKey: this.apiKey,
          model: this.model,
          sampleRate,
          language,
          realtimeConfig: this.realtimeConfig ?? undefined,
          onFinalTranscript: (text) => this.interimCallback?.(text),
          signal,
        });
      },
      sampleRate,
      signal,
      options,
      `${this.providerLabel} Realtime could not start, so this recording used batch transcription.`,
    );
    await this.startupPromise;
  }

  async finalize(
    audio: Parameters<BaseApiTranscriptionSession["finalize"]>[0],
    options?: RecordingSessionOptions,
  ) {
    await this.startupPromise?.catch(() => undefined);
    return super.finalize(audio, options);
  }
}
