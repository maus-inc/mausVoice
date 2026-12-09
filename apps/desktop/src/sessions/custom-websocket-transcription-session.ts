import NativeWebSocket from "@tauri-apps/plugin-websocket";
import type {
  CustomWebSocketTranscriptionConfig,
  SavedStreamingConfig,
} from "@maus-inc/types";
import {
  BaseApiTranscriptionSession,
  withPartialTranscript,
} from "./base-api-transcription-session";
import { createAudioChunkPump } from "../utils/audio-chunking.utils";
import { createStreamingResampler } from "../utils/gladia.utils";
import type { StreamingResampler } from "../utils/gladia.utils";
import {
  encodeCustomAudioChunk,
  getJsonPath,
  renderStreamingJson,
  renderStreamingTemplate,
  resolveCustomWebSocketConnectArgs,
  shouldSendCustomInitialization,
  validateCustomWebSocketConfig,
} from "../utils/custom-streaming.utils";
import type { StreamingTemplateContext } from "../utils/custom-streaming.utils";
import type { FinalizationOutcome } from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";
import { secureFetch } from "../utils/secure-fetch.utils";

type NativeSocket = Awaited<ReturnType<typeof NativeWebSocket.connect>>;
type NativeMessage = Parameters<Parameters<NativeSocket["addListener"]>[0]>[0];
type CustomStreamingSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
};

const MAX_AUDIO_QUEUE_BYTES = 512 * 1_024;
const MAX_TRANSCRIPT_CHARACTERS = 200_000;
const MAX_SEGMENTS = 4_096;
const MAX_MESSAGE_CHARACTERS = 256 * 1_024;

const delay = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(getStartupAbortReason(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(getStartupAbortReason(signal));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });

const connectWithTimeout = async (
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<NativeSocket> => {
  if (signal?.aborted) throw getStartupAbortReason(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;
  const connection = NativeWebSocket.connect(url, {
    headers,
    writeBufferSize: 0,
    maxWriteBufferSize: MAX_AUDIO_QUEUE_BYTES,
    maxMessageSize: MAX_MESSAGE_CHARACTERS,
    maxFrameSize: MAX_MESSAGE_CHARACTERS,
  });
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Custom provider connection timed out")),
        timeoutMs,
      );
      abortListener = () => reject(getStartupAbortReason(signal));
      signal?.addEventListener("abort", abortListener, { once: true });
    });
    return await Promise.race([connection, timeout]);
  } catch (error) {
    // The native connect command cannot be cancelled, but if it finishes after
    // a timeout/abort its connection is still closed rather than orphaned.
    void connection
      .then((lateSocket) => lateSocket.disconnect())
      .catch(() => undefined);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    if (abortListener) signal?.removeEventListener("abort", abortListener);
  }
};

const isTextMessage = (
  message: NativeMessage,
): message is { type: "Text"; data: string } => message.type === "Text";

export class CustomWebSocketTranscriptionSession extends BaseApiTranscriptionSession {
  private readonly savedConfig: SavedStreamingConfig | null;
  private readonly apiKey: string;
  private generation = 0;
  private cancelled = false;

  constructor(config: SavedStreamingConfig | null | undefined, apiKey: string) {
    const displayName =
      config?.protocol === "custom-websocket"
        ? config.displayName
        : "Custom streaming provider";
    super({
      providerLabel: displayName,
      inferenceDevice: `API • ${displayName} (Streaming)`,
    });
    this.savedConfig = config ?? null;
    this.apiKey = apiKey;
  }

  supportsStreaming(): boolean {
    return true;
  }

  cancel(): void {
    this.cancelled = true;
    this.cleanup();
  }

  async onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
  ): Promise<void> {
    this.cleanup();
    this.cancelled = false;
    const generation = ++this.generation;
    const config = this.savedConfig;
    if (!config || config.protocol !== "custom-websocket") {
      throw new Error(
        "Save an advanced custom WebSocket configuration before selecting this provider.",
      );
    }
    const issues = validateCustomWebSocketConfig(config);
    if (issues.length > 0) throw new Error(issues[0]);

    const context: StreamingTemplateContext = {
      model: config.model,
      language: config.language,
      sampleRate: config.sampleRate,
      encoding: config.audio.encoding,
      prompt: config.prompt,
      keywords: config.keywords,
      sessionId:
        globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${generation}`,
    };
    const session = await this.openSession(
      sampleRate,
      config,
      context,
      signal,
      generation,
    );
    if (generation !== this.generation || this.cancelled) {
      session.cleanup();
      return;
    }
    this.streamSession = session;
  }

  cleanup(): void {
    this.generation += 1;
    this.streamSession?.cleanup();
    this.streamSession = null;
  }

  private async openSession(
    inputSampleRate: number,
    config: CustomWebSocketTranscriptionConfig,
    context: StreamingTemplateContext,
    signal: AbortSignal | undefined,
    generation: number,
  ): Promise<CustomStreamingSession> {
    const outputSampleRate = config.sampleRate;
    let socket: NativeSocket | null = null;
    let removeListener: (() => void) | null = null;
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
    let finalized = false;
    let sessionError: Error | null = null;
    let setupReady = false;
    let completionSeen = false;
    let socketClosedAfterFinalize = false;
    let latestInterim = "";
    let transcript = "";
    let storedCharacters = 0;
    let finalSegmentCount = 0;
    const timestampedSegments: {
      text: string;
      timestamp: number | null;
      order: number;
    }[] = [];
    let seenSegmentIds = new Set<string>();
    let audioQueueBytes = 0;
    let sendQueue: Promise<void> = Promise.resolve();
    let waitForCompletion:
      ((settlement: FinalizationOutcome["settlement"]) => void) | null = null;
    let completionTimer: ReturnType<typeof setTimeout> | null = null;
    let readinessResolve: (() => void) | null = null;
    let readinessReject: ((error: Error) => void) | null = null;
    let readinessTimer: ReturnType<typeof setTimeout> | null = null;
    let removeReadinessAbort: () => void = () => undefined;
    let callbackEmitted = false;
    const resampler: StreamingResampler = createStreamingResampler(
      inputSampleRate,
      outputSampleRate,
    );

    const clearTimers = () => {
      if (keepaliveTimer) clearInterval(keepaliveTimer);
      if (completionTimer) clearTimeout(completionTimer);
      if (readinessTimer) clearTimeout(readinessTimer);
      keepaliveTimer = null;
      completionTimer = null;
      readinessTimer = null;
      removeReadinessAbort();
      removeReadinessAbort = () => undefined;
    };
    const readText = () => {
      if (
        config.transcriptMapping.timestampPath &&
        config.transcriptMapping.finalMode === "append" &&
        timestampedSegments.length > 0
      ) {
        return [...timestampedSegments]
          .sort((left, right) => {
            if (left.timestamp === null && right.timestamp === null)
              return left.order - right.order;
            if (left.timestamp === null) return 1;
            if (right.timestamp === null) return -1;
            return left.timestamp - right.timestamp || left.order - right.order;
          })
          .map((entry) => entry.text)
          .join(" ")
          .slice(0, MAX_TRANSCRIPT_CHARACTERS);
      }
      return transcript || latestInterim;
    };
    const cleanup = () => {
      const activeSocket = socket;
      socket = null;
      removeListener?.();
      removeListener = null;
      clearTimers();
      resampler.reset();
      pump.resetBuffers();
      sendQueue = Promise.resolve();
      audioQueueBytes = 0;
      if (activeSocket) {
        void activeSocket.disconnect().catch(() => undefined);
      }
    };
    const setError = (message: string) => {
      sessionError ??= new Error(message);
      if (!setupReady) readinessReject?.(sessionError);
      if (finalized) waitForCompletion?.("socket_closed");
    };
    const send = (
      message: string | Uint8Array,
      duringFinalization = false,
    ): void => {
      const activeSocket = socket;
      if (!activeSocket || (finalized && !duringFinalization) || sessionError)
        return;
      const binary = message instanceof Uint8Array;
      const payload: string | number[] = binary ? Array.from(message) : message;
      const payloadBytes = binary
        ? message.byteLength
        : new TextEncoder().encode(message).byteLength;
      audioQueueBytes += payloadBytes;
      if (audioQueueBytes > MAX_AUDIO_QUEUE_BYTES) {
        audioQueueBytes -= payloadBytes;
        setError("Custom provider exceeded the bounded audio send queue.");
        return;
      }
      sendQueue = sendQueue
        .then(() => activeSocket.send(payload))
        .catch(() => {
          setError("Custom provider could not send a WebSocket message.");
        })
        .finally(() => {
          audioQueueBytes = Math.max(0, audioQueueBytes - payloadBytes);
        });
    };
    const extractType = (event: unknown): string | null => {
      const type = getJsonPath(event, config.transcriptMapping.eventTypePath);
      return typeof type === "string" ? type : null;
    };
    const handleEvent = (event: unknown) => {
      const type = extractType(event);
      const mapping = config.transcriptMapping;
      if (!type) return;
      if (mapping.readyEventValue && type === mapping.readyEventValue) {
        setupReady = true;
        readinessResolve?.();
      }
      if (type === mapping.errorEventValue) {
        setError("Custom provider returned an error event.");
        return;
      }
      if (type === mapping.interimEventValue) {
        const text = getJsonPath(event, mapping.interimTextPath);
        if (typeof text === "string")
          latestInterim = text.slice(0, MAX_TRANSCRIPT_CHARACTERS);
      }
      if (type === mapping.finalEventValue) {
        const text = getJsonPath(event, mapping.finalTextPath);
        if (typeof text !== "string" || finalSegmentCount >= MAX_SEGMENTS)
          return;
        const segment = text.slice(0, MAX_TRANSCRIPT_CHARACTERS);
        const rawId = mapping.segmentIdPath
          ? getJsonPath(event, mapping.segmentIdPath)
          : undefined;
        const id = typeof rawId === "string" ? rawId.slice(0, 256) : null;
        if (id && seenSegmentIds.has(id)) return;
        finalSegmentCount += 1;
        if (id) seenSegmentIds.add(id);
        if (mapping.finalMode === "replace") {
          transcript = segment.slice(0, MAX_TRANSCRIPT_CHARACTERS);
          storedCharacters = transcript.length;
        } else {
          const available = Math.max(
            0,
            MAX_TRANSCRIPT_CHARACTERS - storedCharacters,
          );
          const bounded = segment.slice(0, available);
          if (bounded) {
            if (mapping.timestampPath) {
              const rawTimestamp = getJsonPath(event, mapping.timestampPath);
              const timestamp =
                typeof rawTimestamp === "number"
                  ? rawTimestamp
                  : typeof rawTimestamp === "string"
                    ? Number.isFinite(Number(rawTimestamp))
                      ? Number(rawTimestamp)
                      : Date.parse(rawTimestamp)
                    : Number.NaN;
              timestampedSegments.push({
                text: bounded,
                timestamp: Number.isFinite(timestamp) ? timestamp : null,
                order: timestampedSegments.length,
              });
              storedCharacters +=
                bounded.length + (timestampedSegments.length === 1 ? 0 : 1);
            } else {
              transcript = transcript ? `${transcript} ${bounded}` : bounded;
              storedCharacters +=
                bounded.length + (transcript === bounded ? 0 : 1);
              this.interimCallback?.(bounded);
            }
          }
        }
        latestInterim = "";
      }
      const terminalType =
        (mapping.completionEventValue &&
          type === mapping.completionEventValue) ||
        (config.finalization.completionEventValue &&
          type === config.finalization.completionEventValue);
      if (terminalType && finalized) {
        completionSeen = true;
        waitForCompletion?.("confirmed");
      }
    };

    const handleMessage = (message: NativeMessage) => {
      if (generation !== this.generation) return;
      if (isTextMessage(message)) {
        if (message.data.length > MAX_MESSAGE_CHARACTERS) {
          setError("Custom provider response exceeded the message size limit.");
          return;
        }
        try {
          handleEvent(JSON.parse(message.data) as unknown);
        } catch {
          setError("Custom provider returned an invalid JSON event.");
        }
        return;
      }
      if (message.type === "Close") {
        if (
          finalized &&
          !config.finalization.completionEventValue &&
          !config.transcriptMapping.completionEventValue
        ) {
          completionSeen = true;
          waitForCompletion?.("confirmed");
        } else if (!finalized) {
          setError("Custom provider closed the WebSocket during recording.");
        } else {
          socketClosedAfterFinalize = true;
          waitForCompletion?.("socket_closed");
        }
      }
    };

    const pump = createAudioChunkPump({
      sampleRate: outputSampleRate,
      minChunkDurationMs: 20,
      maxChunkDurationMs: config.audio.chunkDurationMs,
      maxBufferedSamples: outputSampleRate * 2,
      canSend: () => setupReady && socket !== null && !sessionError,
      isFinalizing: () => finalized,
      sendChunk: (chunk) => {
        try {
          send(
            encodeCustomAudioChunk(chunk, outputSampleRate, config.audio),
            true,
          );
        } catch {
          setError("Custom provider audio encoding failed.");
        }
      },
      onError: () => setError("Custom provider audio buffer overflowed."),
    });

    const closeAfterFinalize = (
      outcome: FinalizationOutcome,
    ): FinalizationOutcome => {
      const finalText = readText();
      if (
        (config.transcriptMapping.finalMode === "replace" ||
          Boolean(config.transcriptMapping.timestampPath)) &&
        finalText &&
        !callbackEmitted
      ) {
        callbackEmitted = true;
        this.interimCallback?.(finalText);
      }
      if (!finalText && latestInterim) {
        return { transcript: latestInterim, settlement: "timeout" };
      }
      return { ...outcome, transcript: finalText };
    };

    const finalize = async (): Promise<FinalizationOutcome> => {
      if (finalized) {
        return {
          transcript: readText(),
          settlement: completionSeen ? "confirmed" : "not_open",
        };
      }
      if (sessionError) {
        const error = withPartialTranscript(sessionError, readText());
        cleanup();
        throw error;
      }
      finalized = true;
      try {
        const tail = resampler.flush();
        if (tail.length > 0) pump.pushSamples(tail);
        pump.flushPendingSamples(true, true);
      } catch {
        sessionError = new Error(
          "Custom provider could not flush the final audio.",
        );
      }
      await sendQueue;
      if (sessionError) {
        const error = withPartialTranscript(sessionError, readText());
        cleanup();
        throw error;
      }
      const payload = config.finalization.payload;
      if (payload !== null) {
        try {
          send(JSON.stringify(renderStreamingJson(payload, context)), true);
          await sendQueue;
        } catch {
          sessionError = new Error(
            "Custom provider finalization message could not be sent.",
          );
        }
      }
      if (sessionError) {
        const error = withPartialTranscript(sessionError, readText());
        cleanup();
        throw error;
      }
      let settlement: FinalizationOutcome["settlement"] = "confirmed";
      if (!completionSeen) {
        if (socketClosedAfterFinalize) {
          settlement = "socket_closed";
        } else {
          settlement = await new Promise<FinalizationOutcome["settlement"]>(
            (resolve) => {
              waitForCompletion = resolve;
              completionTimer = setTimeout(
                () => resolve("timeout"),
                config.finalization.timeoutMs,
              );
            },
          );
        }
        waitForCompletion = null;
        if (completionTimer) clearTimeout(completionTimer);
        completionTimer = null;
      }
      const outcome = closeAfterFinalize({
        transcript: readText(),
        settlement,
      });
      cleanup();
      return outcome;
    };

    const session: CustomStreamingSession = {
      finalize,
      cleanup,
      writeAudioChunk: (chunk) => {
        if (finalized || sessionError || generation !== this.generation) return;
        try {
          const converted = resampler.process(chunk);
          if (converted.length > 0) {
            pump.pushSamples(converted);
            pump.flushPendingSamples();
          }
        } catch {
          setError("Custom provider audio buffering failed.");
        }
      },
    };

    let lastConnectError: Error | null = null;
    for (
      let attempt = 0;
      attempt <= config.reconnect.maxAttempts;
      attempt += 1
    ) {
      if (signal?.aborted) throw getStartupAbortReason(signal);
      let connectArgs: { url: string; headers: Record<string, string> };
      try {
        // A temporary-token issuer may return single-use credentials. Mint a
        // fresh one for every startup attempt rather than retrying with a token
        // the provider may already have consumed during the failed handshake.
        connectArgs = await resolveCustomWebSocketConnectArgs(
          config,
          this.apiKey,
          context,
          secureFetch,
          signal,
        );
      } catch (error) {
        cleanup();
        throw error;
      }
      try {
        socket = await connectWithTimeout(
          connectArgs.url,
          connectArgs.headers,
          config.connectionTimeoutMs,
          signal,
        );
        lastConnectError = null;
        break;
      } catch (error) {
        if (signal?.aborted) {
          cleanup();
          throw getStartupAbortReason(signal);
        }
        lastConnectError = new Error(
          "Custom provider WebSocket connection failed.",
          { cause: error },
        );
        if (attempt < config.reconnect.maxAttempts) {
          try {
            await delay(config.reconnect.delayMs * (attempt + 1), signal);
          } catch (retryError) {
            cleanup();
            throw retryError;
          }
        }
      }
    }
    if (!socket || lastConnectError) {
      cleanup();
      throw (
        lastConnectError ??
        new Error("Custom provider WebSocket connection failed.")
      );
    }

    if (generation !== this.generation) {
      cleanup();
      throw new Error(
        "Custom provider session was canceled during connection setup.",
      );
    }
    try {
      removeListener = socket.addListener(handleMessage);
      const initialization = renderStreamingJson(
        config.initialization.payload,
        context,
      );
      if (shouldSendCustomInitialization(initialization)) {
        send(JSON.stringify(initialization));
      }
      await sendQueue;
      if (sessionError) throw sessionError;
      if (config.transcriptMapping.readyEventValue && !setupReady) {
        await new Promise<void>((resolve, reject) => {
          readinessResolve = resolve;
          readinessReject = reject;
          readinessTimer = setTimeout(
            () =>
              reject(new Error("Custom provider initialization timed out.")),
            config.connectionTimeoutMs,
          );
          if (signal?.aborted) reject(getStartupAbortReason(signal));
          else if (signal) {
            const abort = () => reject(getStartupAbortReason(signal));
            signal.addEventListener("abort", abort, { once: true });
            removeReadinessAbort = () =>
              signal.removeEventListener("abort", abort);
          }
        }).finally(() => {
          readinessResolve = null;
          readinessReject = null;
          removeReadinessAbort();
          removeReadinessAbort = () => undefined;
          if (readinessTimer) clearTimeout(readinessTimer);
          readinessTimer = null;
        });
      } else {
        setupReady = true;
      }
      if (signal?.aborted || generation !== this.generation) {
        throw signal?.aborted
          ? getStartupAbortReason(signal)
          : new Error(
              "Custom provider session was canceled during initialization.",
            );
      }
      if (config.keepalive) {
        keepaliveTimer = setInterval(() => {
          const active = socket;
          const keepalive = config.keepalive;
          if (!active || finalized || sessionError || !keepalive) return;
          if (keepalive.mode === "ping") {
            void active
              .send({ type: "Ping", data: [] })
              .catch(() => setError("Custom provider keepalive failed."));
          } else if (keepalive.mode === "text") {
            try {
              send(renderStreamingTemplate(String(keepalive.payload), context));
            } catch {
              setError("Custom provider keepalive template is invalid.");
            }
          } else {
            try {
              send(
                JSON.stringify(renderStreamingJson(keepalive.payload, context)),
              );
            } catch {
              setError("Custom provider keepalive payload is invalid.");
            }
          }
        }, config.keepalive.intervalMs);
      }
      return session;
    } catch (error) {
      cleanup();
      throw error;
    }
  }
}
