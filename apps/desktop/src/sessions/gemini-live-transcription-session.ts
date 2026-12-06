import {
  convertFloat32ToBase64PCM16,
  GEMINI_LIVE_TRANSCRIPTION_MODEL,
} from "@maus-inc/voice-ai";
import { getAppState } from "../store";
import { getLogger } from "../utils/log.utils";
import {
  buildProviderVocabulary,
  collectDictionaryEntries,
} from "../utils/prompt.utils";
import { secureFetch } from "../utils/secure-fetch.utils";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { createAudioChunkPump } from "../utils/audio-chunking.utils";
import { createStreamingResampler } from "../utils/gladia.utils";
import type { StreamingResampler } from "../utils/gladia.utils";
import { BaseApiTranscriptionSession } from "./base-api-transcription-session";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  createStartupSettler,
  createStreamSessionRuntime,
  type FinalizationOutcome,
} from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";

const MODEL = GEMINI_LIVE_TRANSCRIPTION_MODEL;
const TOKEN_URL =
  "https://generativelanguage.googleapis.com/v1beta/auth_tokens";
const SOCKET_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
const SAMPLE_RATE = 16_000;
const MAX_AUDIO_BUFFER_SAMPLES = SAMPLE_RATE * 5;
const MAX_VOCABULARY_TERMS = 100;
const MAX_VOCABULARY_CHARACTERS = 2_000;
const MAX_TOKEN_LENGTH = 4_096;
const MAX_TRANSCRIPT_CHARACTERS = 200_000;
const MAX_SOCKET_BUFFERED_BYTES = 512 * 1_024;
export const GEMINI_LIVE_MAX_RECORDING_MS = 9 * 60 * 1_000;

const redactSessionCredential = (message: string, credentials: string[]) => {
  let safe = message;
  for (const credential of credentials) {
    if (credential) safe = safe.replaceAll(credential, "[redacted]");
  }
  return safe.slice(0, 240);
};

type GeminiTokenResponse = { name?: unknown };
type GeminiServerEvent = {
  setupComplete?: unknown;
  serverContent?: {
    interimInputTranscription?: { text?: unknown };
    inputTranscription?: { text?: unknown };
    turnComplete?: unknown;
  };
  error?: { message?: unknown };
};

type GeminiSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
};

const buildSetupConfiguration = (language: string, vocabulary: string[]) => ({
  model: `models/${MODEL}`,
  generationConfig: { responseModalities: ["TEXT"] },
  inputAudioTranscription: {
    ...(language && language !== "auto" ? { languageCodes: [language] } : {}),
    ...(vocabulary.length ? { customVocabulary: vocabulary } : {}),
  },
});

const getEphemeralToken = async (
  apiKey: string,
  setup: ReturnType<typeof buildSetupConfiguration>,
  signal?: AbortSignal,
): Promise<string> => {
  const now = Date.now();
  let response: Response;
  try {
    response = await secureFetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey.trim(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(now + 10 * 60_000).toISOString(),
        newSessionExpireTime: new Date(now + 60_000).toISOString(),
        bidiGenerateContentSetup: setup,
      }),
      signal,
    });
  } catch {
    if (signal?.aborted) throw getStartupAbortReason(signal);
    throw new Error("Gemini Live credential request could not be completed");
  }
  if (!response.ok) {
    throw new Error(
      `Gemini Live credential request failed (${response.status})`,
    );
  }
  const result = (await response.json()) as GeminiTokenResponse;
  if (
    typeof result.name !== "string" ||
    result.name.trim().length === 0 ||
    result.name.length > MAX_TOKEN_LENGTH
  ) {
    throw new Error("Gemini Live returned an invalid temporary credential");
  }
  return result.name.trim();
};

const createGeminiLiveSession = async (args: {
  apiKey: string;
  sampleRate: number;
  language: string;
  vocabulary: string[];
  onFinalTranscript: (text: string) => void;
  signal?: AbortSignal;
}): Promise<GeminiSession> => {
  const {
    apiKey,
    sampleRate,
    language,
    vocabulary,
    onFinalTranscript,
    signal,
  } = args;
  const setup = buildSetupConfiguration(language, vocabulary);
  const sessionStartedAt = performance.now();
  let setupCompletedAt: number | null = null;
  let firstAudioAt: number | null = null;
  let firstFinalTranscriptAt: number | null = null;
  let finalizationRequestedAt: number | null = null;
  let finalizationTimingLogged = false;
  const token = await getEphemeralToken(apiKey, setup, signal);
  if (signal?.aborted) throw getStartupAbortReason(signal);

  let socket: WebSocket | null = null;
  let ready = false;
  let finalized = false;
  let finalizationRequested = false;
  let sessionError: Error | null = null;
  let transcript = "";
  let interimTranscript = "";
  let audioSamplesSent = 0;
  let resampler: StreamingResampler | null = null;

  const pump = createAudioChunkPump({
    sampleRate: SAMPLE_RATE,
    minChunkDurationMs: 50,
    maxChunkDurationMs: 100,
    maxBufferedSamples: MAX_AUDIO_BUFFER_SAMPLES,
    canSend: () => ready && socket?.readyState === WebSocket.OPEN,
    isFinalizing: () => finalized,
    sendChunk: (samples) => {
      if (
        !socket ||
        socket.readyState !== WebSocket.OPEN ||
        samples.length === 0
      ) {
        return;
      }
      if (socket.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
        throw new Error("Gemini Live WebSocket backpressure limit reached");
      }
      socket.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              data: convertFloat32ToBase64PCM16(samples),
              mimeType: `audio/pcm;rate=${SAMPLE_RATE}`,
            },
          },
        }),
      );
      audioSamplesSent += samples.length;
      firstAudioAt ??= performance.now();
    },
    onError: (error) => {
      sessionError = new Error("Gemini Live could not send captured audio", {
        cause: error,
      });
    },
  });

  const { cleanup, finalize, bookkeeper } = createStreamSessionRuntime({
    loggerPrefix: "Gemini Live transcription",
    isFinalized: () => finalized,
    markFinalized: () => {
      try {
        const tail = resampler?.flush();
        if (tail?.length) pump.pushSamples(tail);
        pump.flushPendingSamples(true, true);
      } catch (error) {
        sessionError = new Error(
          "Gemini Live could not flush the final audio",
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
      ready = false;
    },
    readText: () =>
      [transcript, interimTranscript]
        .filter(Boolean)
        .join(" ")
        .slice(0, MAX_TRANSCRIPT_CHARACTERS),
    send: (stop, activeSocket) => {
      finalizationRequested = true;
      finalizationRequestedAt = performance.now();
      if (audioSamplesSent === 0) {
        stop.answer("confirmed");
        return;
      }
      stop.armTimeout(
        FINALIZATION_BOUNDS.geminiMs,
        "Timed out waiting for the final transcript,",
      );
      try {
        activeSocket.send(
          JSON.stringify({ realtimeInput: { audioStreamEnd: true } }),
        );
      } catch (error) {
        sessionError = new Error("Gemini Live could not end the audio stream", {
          cause: error,
        });
        bookkeeper.complete("not_open");
      }
    },
  });

  const writeAudioChunk = (chunk: Float32Array) => {
    if (finalized || !resampler) return;
    try {
      const converted = resampler.process(chunk);
      if (converted.length) {
        pump.pushSamples(converted);
        pump.flushPendingSamples();
      }
    } catch (error) {
      sessionError = new Error("Gemini Live audio buffering failed", {
        cause: error,
      });
    }
  };

  return new Promise<GeminiSession>((resolve, reject) => {
    const settler = createStartupSettler<GeminiSession>({
      signal,
      cleanup,
      resolve,
      reject,
      session: { finalize, cleanup, writeAudioChunk },
    });
    if (settler.settled) return;
    resampler = createStreamingResampler(sampleRate, SAMPLE_RATE);

    try {
      const url = new URL(SOCKET_URL);
      url.searchParams.set("access_token", token);
      socket = new WebSocket(url);
    } catch {
      settler.rejectStartup(
        new Error("Gemini Live WebSocket could not be created"),
      );
      return;
    }

    const activeSocket = socket;
    activeSocket.onopen = () => {
      if (signal?.aborted) settler.rejectStartup(getStartupAbortReason(signal));
      else {
        try {
          activeSocket.send(
            JSON.stringify({
              setup,
            }),
          );
        } catch {
          settler.rejectStartup(
            new Error("Gemini Live setup message could not be sent"),
          );
        }
      }
    };
    activeSocket.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data)) as GeminiServerEvent;
        if (message.error) {
          sessionError = new Error(
            typeof message.error.message === "string"
              ? redactSessionCredential(message.error.message, [
                  apiKey.trim(),
                  token,
                ])
              : "Gemini Live rejected the session",
          );
          if (!settler.settled) settler.rejectStartup(sessionError);
          else if (finalizationRequested) bookkeeper.complete("socket_closed");
          else cleanup();
          return;
        }
        if (message.setupComplete === true) {
          setupCompletedAt ??= performance.now();
          ready = true;
          pump.flushPendingSamples();
          settler.resolveStartup();
          return;
        }
        const serverContent = message.serverContent;
        // `handleInterimSegment` appends finalized segments; Gemini's interim
        // hypothesis replaces itself on every event. Keep it only for
        // incomplete-finalization recovery rather than pasting duplicates.
        if (
          typeof serverContent?.interimInputTranscription?.text === "string"
        ) {
          interimTranscript =
            serverContent.interimInputTranscription.text.slice(
              0,
              MAX_TRANSCRIPT_CHARACTERS,
            );
        }
        if (typeof serverContent?.inputTranscription?.text === "string") {
          const finalText = serverContent.inputTranscription.text.slice(
            0,
            MAX_TRANSCRIPT_CHARACTERS,
          );
          interimTranscript = "";
          if (finalText) {
            transcript = (
              transcript ? `${transcript} ${finalText}` : finalText
            ).slice(0, MAX_TRANSCRIPT_CHARACTERS);
            firstFinalTranscriptAt ??= performance.now();
            onFinalTranscript(finalText);
          }
        }
        if (serverContent?.turnComplete === true && finalizationRequested) {
          if (!finalizationTimingLogged && finalizationRequestedAt !== null) {
            finalizationTimingLogged = true;
            getLogger().verbose("[Gemini Live] Streaming timing", {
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
      } catch (error) {
        sessionError = new Error("Gemini Live returned an invalid event", {
          cause: error,
        });
        if (!settler.settled) settler.rejectStartup(sessionError);
        else if (finalizationRequested) bookkeeper.complete("socket_closed");
        else cleanup();
      }
    };
    activeSocket.onerror = () => {
      const error = new Error("Gemini Live WebSocket connection failed");
      sessionError = error;
      if (!settler.settled) settler.rejectStartup(error);
      else if (finalizationRequested) bookkeeper.complete("socket_closed");
      else cleanup();
    };
    activeSocket.onclose = () => {
      if (!settler.settled) {
        settler.rejectStartup(
          new Error("Gemini Live closed before setup completed"),
        );
      } else {
        if (finalizationRequested) bookkeeper.complete("socket_closed");
        cleanup();
      }
    };
  });
};

export class GeminiLiveTranscriptionSession extends BaseApiTranscriptionSession {
  private readonly apiKey: string;
  private startupPromise: Promise<void> | null = null;

  constructor(apiKey: string) {
    super({
      providerLabel: "Gemini Live",
      inferenceDevice: "API • Gemini Live (Streaming)",
    });
    this.apiKey = apiKey;
  }

  supportsStreaming(): boolean {
    return true;
  }

  getMaximumRecordingDurationMs(): number {
    return GEMINI_LIVE_MAX_RECORDING_MS;
  }

  async onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
  ): Promise<void> {
    this.startupPromise = (async () => {
      const state = getAppState();
      const language = await loadMyEffectiveDictationLanguage(state);
      if (signal?.aborted) throw getStartupAbortReason(signal);
      const { terms: vocabulary, warning } = buildProviderVocabulary(
        collectDictionaryEntries(state),
        {
          maxEntries: MAX_VOCABULARY_TERMS,
          maxCharacters: MAX_VOCABULARY_CHARACTERS,
          maxTermLength: 50,
        },
        "Gemini Live",
      );
      if (warning) getLogger().warning(warning);
      this.streamSession = await createGeminiLiveSession({
        apiKey: this.apiKey,
        sampleRate,
        language,
        vocabulary,
        signal,
        onFinalTranscript: (text) => this.interimCallback?.(text),
      });
    })();
    await this.startupPromise;
  }

  async finalize(
    audio: Parameters<BaseApiTranscriptionSession["finalize"]>[0],
  ) {
    await this.startupPromise?.catch(() => undefined);
    return super.finalize(audio);
  }
}
