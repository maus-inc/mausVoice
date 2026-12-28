import { getAppState } from "../store";
import { buildDeepgramWebSocketUrl } from "../utils/deepgram.utils";
import { getLogger, redactQueryParamValues } from "../utils/log.utils";
import {
  buildProviderVocabulary,
  collectDictionaryEntries,
  DEEPGRAM_KEYTERM_BUDGET,
} from "../utils/prompt.utils";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import { BaseApiTranscriptionSession } from "./base-api-transcription-session";
import type { RecordingSessionOptions } from "../types/transcription-session.types";
import { createTranscriptAccumulator } from "./transcript-accumulator.utils";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  attachStreamingSocketHandlers,
  createBufferedChunkWriter,
  createStartupSettler,
  createStreamSessionRuntime,
  type FinalizationOutcome,
} from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";

type DeepgramStreamingSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
};

const LOGGER_PREFIX = "Deepgram WebSocket";

const startDeepgramStreaming = async (
  apiKey: string,
  sampleRate: number,
  language: string,
  keyterms: string[],
  onInterimResult?: (segment: string) => void,
  signal?: AbortSignal,
): Promise<DeepgramStreamingSession> => {
  getLogger().verbose(
    `[${LOGGER_PREFIX}] Starting with sample rate:`,
    sampleRate,
  );

  let ws: WebSocket | null = null;
  let isFinalized = false;
  // A server rejection that arrives after startup has settled, remembered so
  // finalize can surface it as a failure instead of returning a warning-free
  // empty transcript.
  let sessionError: Error | null = null;
  const transcriptState = createTranscriptAccumulator();
  let partialStartSeconds: number | null = null;

  const {
    cleanup,
    finalize,
    bookkeeper,
    buffer: audioBuffer,
  } = createStreamSessionRuntime({
    loggerPrefix: LOGGER_PREFIX,
    audio: {
      sampleRate,
      minChunkDurationMs: 20,
      maxChunkDurationMs: 100,
      log: "verbose",
    },
    isFinalized: () => isFinalized,
    readSessionError: () => sessionError,
    readSocket: () => ws,
    clearSocket: () => {
      ws = null;
    },
    readText: () => transcriptState.text(),
    markFinalized: () => (isFinalized = true),
    send: (stop, socket) => {
      // CloseStream is documented to process the remaining audio, send the
      // final Results and the closing Metadata, then terminate; the client is
      // what used to fall short, resolving on the socket close instead of
      // waiting for that Metadata. Finalize is still sent first because it asks
      // for the buffered audio to be processed while the stream is open, which
      // is a stronger guarantee than relying on the close path.
      stop.armTimeout(
        FINALIZATION_BOUNDS.deepgramMs,
        "Timed out waiting for the final transcript,",
      );
      try {
        getLogger().verbose(
          `[${LOGGER_PREFIX}] Sending Finalize message, then CloseStream...`,
        );
        socket.send(JSON.stringify({ type: "Finalize" }));
        socket.send(JSON.stringify({ type: "CloseStream" }));
      } catch (error) {
        getLogger().warning(
          `[${LOGGER_PREFIX}] Failed to send the end-of-stream messages: ${error}`,
        );
        bookkeeper.complete("not_open");
      }
    },
  });

  const writeAudioChunk = createBufferedChunkWriter({
    buffer: audioBuffer!,
    isFinalized: () => isFinalized,
    loggerPrefix: LOGGER_PREFIX,
  });

  return new Promise((resolve, reject) => {
    const settler = createStartupSettler<DeepgramStreamingSession>({
      signal,
      cleanup,
      resolve,
      reject,
      session: { finalize, cleanup, writeAudioChunk },
    });
    if (settler.settled) return;

    const wsUrl = buildDeepgramWebSocketUrl({
      sampleRate,
      language,
      keyterms,
    });
    getLogger().verbose(
      `[${LOGGER_PREFIX}] Connecting to:`,
      redactQueryParamValues(wsUrl, ["keyterm"]),
    );
    try {
      ws = new WebSocket(wsUrl, ["token", apiKey]);
    } catch (error) {
      settler.rejectStartup(error);
      return;
    }

    ws.onopen = () => {
      if (signal?.aborted) {
        settler.rejectStartup(getStartupAbortReason(signal));
        return;
      }
      getLogger().verbose(
        `[${LOGGER_PREFIX}] Connected, flushing buffered audio...`,
      );
      audioBuffer?.flush(false);
      getLogger().verbose(`[${LOGGER_PREFIX}] Session ready`);
      settler.resolveStartup();
    };

    const handleFinalResultMessage = (
      transcriptText: string,
      speechFinal: boolean,
      resultEndSeconds: number | null,
    ): void => {
      transcriptState.appendFinal(transcriptText);
      const hasNewerPartial =
        partialStartSeconds !== null &&
        resultEndSeconds !== null &&
        partialStartSeconds > resultEndSeconds;
      if (!hasNewerPartial) {
        transcriptState.setPartial("");
        partialStartSeconds = null;
      }
      getLogger().verbose(
        `[${LOGGER_PREFIX}] Final transcript received, length:`,
        transcriptState.finalLength(),
      );
      if (onInterimResult) onInterimResult(transcriptText);
      // `speech_final` marks a pause, not the end of the recording: only the
      // closing Metadata summary proves all sent audio has been processed.
      if (speechFinal && isFinalized) {
        getLogger().verbose(
          `[${LOGGER_PREFIX}] Utterance ended after stop, still waiting for the closing Metadata`,
        );
      }
    };

    const handleResultsMessage = (data: {
      channel?: { alternatives?: Array<{ transcript?: string }> };
      duration?: number;
      is_final?: boolean;
      speech_final?: boolean;
      start?: number;
    }): void => {
      const transcriptText = data.channel?.alternatives?.[0]?.transcript || "";
      const isFinal = data.is_final === true;
      if (isFinal && transcriptText) {
        const resultEndSeconds =
          Number.isFinite(data.start) &&
          Number.isFinite(data.duration) &&
          data.duration! >= 0
            ? data.start! + data.duration!
            : null;
        handleFinalResultMessage(
          transcriptText,
          data.speech_final === true,
          resultEndSeconds,
        );
      } else if (!isFinal && transcriptText) {
        transcriptState.setPartial(transcriptText);
        partialStartSeconds = Number.isFinite(data.start) ? data.start! : null;
      }
    };

    const handleServerError = (data: {
      message?: unknown;
      error?: unknown;
    }): void => {
      getLogger().error(`[${LOGGER_PREFIX}] Error event received`, "Error");
      if (!settler.settled) {
        settler.rejectStartup(
          new Error("Deepgram rejected the streaming session"),
        );
        return;
      }
      sessionError = new Error(
        String(
          data.message ??
            data.error ??
            "Deepgram rejected the streaming session",
        ),
      );
      cleanup();
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as {
          type?: string;
          channel?: { alternatives?: Array<{ transcript?: string }> };
          duration?: number;
          is_final?: boolean;
          speech_final?: boolean;
          start?: number;
          message?: unknown;
          error?: unknown;
        };
        // Provider Results contain dictated text. Log the event type only; the
        // shared log redactor does not treat transcript fields as secrets.
        getLogger().verbose(`[${LOGGER_PREFIX}] Received message:`, data.type);
        if (data.type === "Results") {
          handleResultsMessage(data);
        } else if (data.type === "Metadata") {
          getLogger().verbose(`[${LOGGER_PREFIX}] Metadata received`);
          if (isFinalized) bookkeeper.complete("confirmed");
        } else if (data.type === "Error" || data.error) {
          handleServerError(data);
        }
      } catch (error) {
        getLogger().error(`[${LOGGER_PREFIX}] Error parsing message:`, error);
      }
    };

    attachStreamingSocketHandlers({
      socket: ws,
      settler,
      cleanup,
      loggerPrefix: LOGGER_PREFIX,
      earlyCloseErrorMessage: "WebSocket closed before the connection opened",
      onSettledClose: () => {
        // The socket closed while a finalize was waiting and no terminal
        // message arrived first, so the transcript is what did arrive.
        if (isFinalized) bookkeeper.complete("socket_closed");
      },
    });
  });
};

export class DeepgramTranscriptionSession extends BaseApiTranscriptionSession {
  private startupPromise: Promise<void> | null = null;
  private readonly apiKey: string;

  constructor(apiKey: string) {
    super({
      providerLabel: "Deepgram",
      inferenceDevice: "API • Deepgram (Streaming)",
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
        const state = getAppState();
        const deepgramLanguage =
          options?.dictationLanguage ??
          (await loadMyEffectiveDictationLanguage(state));
        if (signal?.aborted) throw getStartupAbortReason(signal);
        const { terms: keyterms, warning } = buildProviderVocabulary(
          collectDictionaryEntries(state),
          DEEPGRAM_KEYTERM_BUDGET,
          "Deepgram",
        );
        if (warning) {
          getLogger().warning(warning);
        }

        getLogger().verbose("[Deepgram] Starting streaming session...");
        this.streamSession = await startDeepgramStreaming(
          this.apiKey,
          sampleRate,
          deepgramLanguage,
          keyterms,
          (text) => this.emitInterimResult(text),
          signal,
        );
        getLogger().verbose(
          "[Deepgram] Streaming session started successfully",
        );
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
    if (this.startupPromise) {
      await this.startupPromise.catch(() => undefined);
    }
    return super.finalize(audio, options);
  }
}
