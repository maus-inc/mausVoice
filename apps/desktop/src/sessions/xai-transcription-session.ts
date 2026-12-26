import { convertFloat32ToPCM16 } from "@maus-inc/voice-ai";
import { NativeWebSocketAdapter } from "./native-websocket-adapter";
import { getAppState } from "../store";
import { BaseApiTranscriptionSession } from "./base-api-transcription-session";
import type { RecordingSessionOptions } from "../types/transcription-session.types";
import { createAudioChunkPump } from "../utils/audio-chunking.utils";
import { createStreamingResampler } from "../utils/gladia.utils";
import type { StreamingResampler } from "../utils/gladia.utils";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { getLogger } from "../utils/log.utils";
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

const LOGGER_PREFIX = "xAI STT WebSocket";
const SOCKET_URL = "wss://api.x.ai/v1/stt";
const DEFAULT_MODEL = "grok-voice-transcribe-2.0";
const AUDIO_SAMPLE_RATE = 16_000;
const MAX_AUDIO_BUFFER_SAMPLES = maxAudioBufferSamples(AUDIO_SAMPLE_RATE);
const MAX_PARTIAL_CHARACTERS = 20_000;
const XAI_REGIONAL_LANGUAGES = new Set([
  "ar-AE",
  "ar-EG",
  "ar-SA",
  "es-ES",
  "es-MX",
  "pt-BR",
  "pt-PT",
]);

const toXaiLanguageCode = (language: string): string => {
  if (XAI_REGIONAL_LANGUAGES.has(language)) return language;
  return language.split("-")[0] ?? language;
};

type XaiStreamingEvent = {
  type?: unknown;
  text?: unknown;
  is_final?: unknown;
  speech_final?: unknown;
  message?: unknown;
};

type XaiStreamingSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
  waitForAudioDrain: () => Promise<boolean>;
  onRecoverySettled: (
    outcome: "recovered" | "not_recovered" | "cancelled",
  ) => void;
};

const createXaiStreamingSession = async (args: {
  apiKey: string;
  sampleRate: number;
  language: string;
  onFinalTranscript: (text: string) => void;
  signal?: AbortSignal;
}): Promise<XaiStreamingSession> => {
  const { apiKey, sampleRate, language, onFinalTranscript, signal } = args;
  if (signal?.aborted) throw getStartupAbortReason(signal);

  const params = new URLSearchParams({
    model: DEFAULT_MODEL,
    sample_rate: String(AUDIO_SAMPLE_RATE),
    encoding: "pcm",
    interim_results: "true",
  });
  if (language && language !== "auto") {
    params.set("language", toXaiLanguageCode(language));
  }

  let socket: WebSocket | null = null;
  let nativeAdapter: NativeWebSocketAdapter | null = null;
  let finalized = false;
  let sessionReady = false;
  let sessionError: Error | null = null;
  let audioSendFailure: Error | null = null;
  let resampler: StreamingResampler | null = null;
  let audioPump: ReturnType<typeof createAudioChunkPump> | null = null;
  let finalTranscript = "";
  let confirmedTranscript = "";
  let currentUtteranceFinals = "";
  let partialTranscript = "";
  let completedTranscript: string | null = null;

  const readTranscript = () =>
    (
      completedTranscript ??
      [finalTranscript, partialTranscript].filter(Boolean).join(" ")
    ).slice(0, MAX_TRANSCRIPT_CHARACTERS);

  const { cleanup, finalize, bookkeeper } = createStreamSessionRuntime({
    loggerPrefix: LOGGER_PREFIX,
    isFinalized: () => finalized,
    readSessionError: () => sessionError ?? audioSendFailure,
    readSocket: () => socket,
    clearSocket: () => {
      socket = null;
    },
    readText: readTranscript,
    resetOwnBuffers: () => {
      audioPump?.resetBuffers();
      resampler?.reset();
      resampler = null;
      audioPump = null;
    },
    markFinalized: () => {
      finalized = true;
      const tail = resampler?.flush();
      if (tail?.length) audioPump?.pushSamples(tail);
      audioPump?.flushPendingSamples(true, true);
    },
    send: (stop, activeSocket) => {
      stop.armTimeout(
        FINALIZATION_BOUNDS.xaiMs,
        "Timed out waiting for xAI to finish the transcript,",
      );
      try {
        activeSocket.send(JSON.stringify({ type: "audio.done" }));
      } catch {
        bookkeeper.complete("not_open");
      }
    },
  });

  audioPump = createAudioChunkPump({
    sampleRate: AUDIO_SAMPLE_RATE,
    minChunkDurationMs: 20,
    maxChunkDurationMs: 100,
    maxBufferedSamples: MAX_AUDIO_BUFFER_SAMPLES,
    canSend: () => sessionReady && socket?.readyState === WebSocket.OPEN,
    isFinalizing: () => finalized,
    sendChunk: (chunk) => {
      if (!chunk.length || socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
        throw new Error("xAI audio socket backpressure limit exceeded");
      }
      socket.send(convertFloat32ToPCM16(chunk));
      audioSendFailure = null;
    },
    onError: (error) => {
      audioSendFailure = new Error("xAI could not send captured audio", {
        cause: error,
      });
      getLogger().warning(`[${LOGGER_PREFIX}] Audio send failed`, error);
    },
  });

  const writeAudioChunk = (chunk: Float32Array) => {
    if (finalized || !resampler || !audioPump) return;
    try {
      const samples = resampler.process(chunk);
      if (samples.length) audioPump.pushSamples(samples);
      audioPump.flushPendingSamples(false);
    } catch (error) {
      sessionError = new Error("xAI audio buffering failed", { cause: error });
      getLogger().warning(`[${LOGGER_PREFIX}] Audio buffering failed`, error);
    }
  };

  return new Promise((resolve, reject) => {
    const session = {
      finalize,
      cleanup,
      writeAudioChunk,
      waitForAudioDrain: () =>
        nativeAdapter
          ? nativeAdapter.waitForDrain(
              FINALIZATION_BOUNDS.customWebSocketSendMs,
            )
          : Promise.resolve(true),
      onRecoverySettled: (
        outcome: "recovered" | "not_recovered" | "cancelled",
      ) => {
        if (outcome === "recovered" || outcome === "cancelled") {
          // The recovered transcript was already delivered as a coherent
          // suffix, or the user cancelled before insertion could finish.
          currentUtteranceFinals = "";
          return;
        }
        // Without recovered text, keep committed provider-tail text available
        // after recovery settles; emitting it before recovery can split a
        // subsequently recovered punctuation suffix across insertion spaces.
        flushCurrentUtteranceFinals();
      },
    };
    const settler = createStartupSettler<XaiStreamingSession>({
      signal,
      cleanup,
      resolve,
      reject,
      session,
    });
    if (settler.settled) return;

    try {
      nativeAdapter = new NativeWebSocketAdapter(
        `${SOCKET_URL}?${params.toString()}`,
        { Authorization: `Bearer ${apiKey.trim()}` },
      );
      socket = nativeAdapter as unknown as WebSocket;
    } catch {
      settler.rejectStartup(new Error("xAI WebSocket could not be created"));
      return;
    }

    const activeSocket = socket;
    activeSocket.onopen = () => {
      if (signal?.aborted) {
        settler.rejectStartup(getStartupAbortReason(signal));
        return;
      }
      resampler = createStreamingResampler(sampleRate, AUDIO_SAMPLE_RATE);
      getLogger().verbose(`[${LOGGER_PREFIX}] Connected; awaiting readiness`);
    };

    const handleXaiError = (data: XaiStreamingEvent): void => {
      const message =
        typeof data.message === "string"
          ? data.message.slice(0, 160)
          : "provider rejected the streaming session";
      sessionError = new Error(`xAI STT ${message}`);
      if (!settler.settled) settler.rejectStartup(sessionError);
      else if (bookkeeper.pending) bookkeeper.complete("not_open");
    };

    const handleSpeechFinal = (segment: string): void => {
      const utterance = segment.slice(
        0,
        MAX_TRANSCRIPT_CHARACTERS - confirmedTranscript.length,
      );
      finalTranscript = confirmedTranscript
        ? `${confirmedTranscript} ${utterance}`
        : utterance;
      confirmedTranscript = finalTranscript;
      currentUtteranceFinals = "";
      partialTranscript = "";
      onFinalTranscript(utterance);
    };

    const handleChunkFinal = (segment: string): void => {
      const bounded = segment.slice(
        0,
        MAX_TRANSCRIPT_CHARACTERS - finalTranscript.length,
      );
      finalTranscript = finalTranscript
        ? `${finalTranscript} ${bounded}`
        : bounded;
      currentUtteranceFinals = currentUtteranceFinals
        ? `${currentUtteranceFinals} ${bounded}`
        : bounded;
      partialTranscript = "";
    };

    const handlePartialTranscript = (data: XaiStreamingEvent): void => {
      const text =
        typeof data.text === "string"
          ? data.text.slice(0, MAX_PARTIAL_CHARACTERS)
          : "";
      if (data.is_final !== true) {
        partialTranscript = text;
        return;
      }
      const segment = text.trim();
      if (!segment || finalTranscript.length >= MAX_TRANSCRIPT_CHARACTERS)
        return;
      if (data.speech_final === true) handleSpeechFinal(segment);
      else handleChunkFinal(segment);
    };

    const flushCurrentUtteranceFinals = (): void => {
      if (!currentUtteranceFinals) return;
      onFinalTranscript(currentUtteranceFinals);
      currentUtteranceFinals = "";
      confirmedTranscript = finalTranscript;
    };

    const handleTranscriptDone = (data: XaiStreamingEvent): void => {
      if (typeof data.text === "string") {
        completedTranscript = data.text
          .slice(0, MAX_TRANSCRIPT_CHARACTERS)
          .trim();
      }
      // Some sessions end without a speech_final marker. Flush any buffered
      // chunk-final text once the provider confirms completion.
      flushCurrentUtteranceFinals();
      bookkeeper.complete("confirmed");
    };

    const handleXaiEvent = (data: XaiStreamingEvent): void => {
      switch (data.type) {
        case "transcript.created":
          sessionReady = true;
          audioPump?.flushPendingSamples(false);
          settler.resolveStartup();
          return;
        case "error":
          handleXaiError(data);
          return;
        case "transcript.partial":
          handlePartialTranscript(data);
          return;
        case "transcript.done":
          handleTranscriptDone(data);
      }
    };

    activeSocket.onmessage = (event) => {
      try {
        handleXaiEvent(JSON.parse(String(event.data)) as XaiStreamingEvent);
      } catch (error) {
        sessionError = new Error("xAI returned an invalid response", {
          cause: error,
        });
        if (!settler.settled) settler.rejectStartup(sessionError);
        else if (bookkeeper.pending) bookkeeper.complete("not_open");
      }
    };

    activeSocket.onerror = () => {
      if (!settler.settled) {
        settler.rejectStartup(new Error("xAI WebSocket connection failed"));
      } else {
        sessionError = new Error("xAI WebSocket connection failed");
        if (bookkeeper.pending) bookkeeper.complete("not_open");
        cleanup();
      }
    };
    activeSocket.onclose = (event) => {
      if (!settler.settled) {
        settler.rejectStartup(
          new Error("xAI WebSocket closed before transcription was ready"),
        );
      } else if (finalized && bookkeeper.pending) {
        // transcript.done is the success signal. A close without it is an
        // incomplete stream, even if some finalized segments were received.
        bookkeeper.complete(event.code === 1000 ? "socket_closed" : "not_open");
      } else {
        cleanup();
      }
    };
    nativeAdapter?.connect();
  });
};

export class XaiTranscriptionSession extends BaseApiTranscriptionSession {
  private readonly apiKey: string;
  private startupPromise: Promise<void> | null = null;

  constructor(apiKey: string) {
    super({
      providerLabel: "xAI",
      inferenceDevice: "API • xAI STT (Streaming)",
    });
    this.apiKey = apiKey;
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
        const language =
          options?.dictationLanguage ??
          (await loadMyEffectiveDictationLanguage(getAppState()));
        if (signal?.aborted) throw getStartupAbortReason(signal);
        this.streamSession = await createXaiStreamingSession({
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
    await this.startupPromise?.catch(() => undefined);
    return super.finalize(audio, options);
  }
}
