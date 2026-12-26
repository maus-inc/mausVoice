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
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import { getStartupAbortReason } from "./provider-startup.utils";
import { secureFetch } from "../utils/secure-fetch.utils";
import { MAX_TRANSCRIPT_CHARACTERS } from "./streaming-limits";

type NativeSocket = Awaited<ReturnType<typeof NativeWebSocket.connect>>;
type NativeMessage = Parameters<Parameters<NativeSocket["addListener"]>[0]>[0];
type CustomStreamingSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
  waitForAudioDrain: () => Promise<boolean>;
};

const MAX_AUDIO_QUEUE_BYTES = 512 * 1_024;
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

const joinUnconfirmedTranscript = (
  committed: string,
  interim: string,
): string => {
  const stable = committed.trim();
  const tail = interim.trim();
  if (!stable) return tail;
  if (!tail) return stable;
  const stableLower = stable.toLocaleLowerCase();
  const tailLower = tail.toLocaleLowerCase();
  if (tailLower.startsWith(stableLower)) return tail;
  if (stableLower.endsWith(tailLower)) return stable;
  return `${stable} ${tail}`;
};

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

  waitForAudioDrain(): Promise<boolean> {
    return this.streamSession?.waitForAudioDrain?.() ?? Promise.resolve(false);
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
    if (config?.protocol !== "custom-websocket") {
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
    let finalizationPromise: Promise<FinalizationOutcome> | null = null;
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
    let invalidateSession!: () => void;
    const sessionInvalidated = new Promise<void>((resolve) => {
      invalidateSession = resolve;
    });
    const isSessionCurrent = (): boolean =>
      generation === this.generation && !signal?.aborted;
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
    const readCommittedText = () => {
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
      return transcript;
    };
    const readText = () => readCommittedText() || latestInterim;
    const cleanup = () => {
      // Cancellation/outer-timeout must settle any current send or completion
      // wait before its listener and timer are removed. Retry cleanup leaves the
      // generation current, so it does not invalidate the next attempt.
      if (!isSessionCurrent()) invalidateSession();
      waitForCompletion?.("not_open");
      waitForCompletion = null;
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
        .then(() =>
          activeSocket === socket ? activeSocket.send(payload) : undefined,
        )
        .catch(() => {
          if (activeSocket === socket) {
            setError("Custom provider could not send a WebSocket message.");
          }
        })
        .finally(() => {
          if (activeSocket === socket) {
            audioQueueBytes = Math.max(0, audioQueueBytes - payloadBytes);
          }
        });
    };
    const waitForSendQueue = async (timeoutMs: number): Promise<boolean> => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      return Promise.race([
        sendQueue.then(
          () => true,
          () => false,
        ),
        sessionInvalidated.then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    };
    const extractType = (event: unknown): string | null => {
      const type = getJsonPath(event, config.transcriptMapping.eventTypePath);
      return typeof type === "string" ? type : null;
    };

    const getSegmentTimestamp = (event: unknown): number | null => {
      const rawTimestamp = getJsonPath(
        event,
        config.transcriptMapping.timestampPath,
      );
      if (typeof rawTimestamp === "number") {
        return Number.isFinite(rawTimestamp) ? rawTimestamp : null;
      }
      if (typeof rawTimestamp !== "string") return null;
      const numeric = Number(rawTimestamp);
      const timestamp = Number.isFinite(numeric)
        ? numeric
        : Date.parse(rawTimestamp);
      return Number.isFinite(timestamp) ? timestamp : null;
    };

    const appendFinalSegment = (segment: string, event: unknown): void => {
      const available = Math.max(
        0,
        MAX_TRANSCRIPT_CHARACTERS - storedCharacters,
      );
      const bounded = segment.slice(0, available);
      if (!bounded) return;
      if (config.transcriptMapping.timestampPath) {
        timestampedSegments.push({
          text: bounded,
          timestamp: getSegmentTimestamp(event),
          order: timestampedSegments.length,
        });
        storedCharacters +=
          bounded.length + (timestampedSegments.length === 1 ? 0 : 1);
        return;
      }
      transcript = transcript ? `${transcript} ${bounded}` : bounded;
      storedCharacters += bounded.length + (transcript === bounded ? 0 : 1);
      this.emitInterimResult(bounded);
    };

    const handleFinalEvent = (event: unknown): void => {
      const mapping = config.transcriptMapping;
      const text = getJsonPath(event, mapping.finalTextPath);
      if (typeof text !== "string" || finalSegmentCount >= MAX_SEGMENTS) return;
      const segment = text.slice(0, MAX_TRANSCRIPT_CHARACTERS);
      const rawId = mapping.segmentIdPath
        ? getJsonPath(event, mapping.segmentIdPath)
        : undefined;
      const id = typeof rawId === "string" ? rawId.slice(0, 256) : null;
      if (mapping.finalMode === "append" && id && seenSegmentIds.has(id)) {
        return;
      }
      finalSegmentCount += 1;
      if (id) seenSegmentIds.add(id);
      if (mapping.finalMode === "replace") {
        transcript = segment.slice(0, MAX_TRANSCRIPT_CHARACTERS);
        storedCharacters = transcript.length;
      } else {
        appendFinalSegment(segment, event);
      }
      latestInterim = "";
    };

    const isCompletionEvent = (type: string): boolean =>
      Boolean(
        (config.transcriptMapping.completionEventValue &&
          type === config.transcriptMapping.completionEventValue) ||
        (config.finalization.completionEventValue &&
          type === config.finalization.completionEventValue),
      );

    const handleReadyEvent = (type: string): void => {
      if (type !== config.transcriptMapping.readyEventValue) return;
      setupReady = true;
      readinessResolve?.();
    };

    const handleTranscriptEvent = (event: unknown, type: string): boolean => {
      const mapping = config.transcriptMapping;
      if (type === mapping.errorEventValue) {
        const rawMessage = getJsonPath(event, mapping.errorMessagePath);
        const detail =
          typeof rawMessage === "string"
            ? rawMessage
                .replace(/\p{Cc}/gu, " ")
                .trim()
                .slice(0, 256)
            : "";
        setError(
          detail
            ? `Custom provider error: ${detail}`
            : "Custom provider returned an error event.",
        );
        return false;
      }
      if (type === mapping.interimEventValue) {
        const text = getJsonPath(event, mapping.interimTextPath);
        if (typeof text === "string")
          latestInterim = text.slice(0, MAX_TRANSCRIPT_CHARACTERS);
      }
      if (type === mapping.finalEventValue) handleFinalEvent(event);
      return true;
    };

    const handleCompletionEvent = (type: string): void => {
      if (!isCompletionEvent(type) || !finalized) return;
      completionSeen = true;
      waitForCompletion?.("confirmed");
    };

    const handleEvent = (event: unknown): void => {
      const type = extractType(event);
      if (!type) return;
      handleReadyEvent(type);
      if (!handleTranscriptEvent(event, type)) return;
      handleCompletionEvent(type);
    };

    const handleTextMessage = (data: string): void => {
      if (data.length > MAX_MESSAGE_CHARACTERS) {
        setError("Custom provider response exceeded the message size limit.");
        return;
      }
      try {
        handleEvent(JSON.parse(data) as unknown);
      } catch {
        setError("Custom provider returned an invalid JSON event.");
      }
    };

    const handleSocketClose = (code = 1000): void => {
      if (!finalized) {
        setError("Custom provider closed the WebSocket during recording.");
        return;
      }
      const closeOnlyProtocol =
        !config.finalization.completionEventValue &&
        !config.transcriptMapping.completionEventValue;
      if (closeOnlyProtocol && code === 1000) {
        completionSeen = true;
        waitForCompletion?.("confirmed");
        return;
      }
      socketClosedAfterFinalize = true;
      waitForCompletion?.("socket_closed");
    };

    const handleMessage = (message: NativeMessage | string): void => {
      if (generation !== this.generation) return;
      if (typeof message === "string") {
        setError("Custom provider WebSocket read failed.");
        return;
      }
      if (isTextMessage(message)) {
        handleTextMessage(message.data);
        return;
      }
      if (message.type === "Close")
        handleSocketClose(message.data?.code ?? 1000);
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
      const committedText = readCommittedText();
      const finalText =
        outcome.settlement !== "confirmed"
          ? joinUnconfirmedTranscript(committedText, latestInterim)
          : committedText || latestInterim;
      if (
        (config.transcriptMapping.finalMode === "replace" ||
          Boolean(config.transcriptMapping.timestampPath)) &&
        committedText &&
        !callbackEmitted
      ) {
        callbackEmitted = true;
        this.emitInterimResult(committedText);
      }
      if (!committedText && latestInterim) {
        return { transcript: latestInterim, settlement: "timeout" };
      }
      return { ...outcome, transcript: finalText };
    };

    const alreadyFinalizedOutcome = (): FinalizationOutcome => ({
      transcript: readText(),
      settlement: completionSeen ? "confirmed" : "not_open",
    });

    const canceledOutcome = (): FinalizationOutcome =>
      closeAfterFinalize({ transcript: readText(), settlement: "not_open" });

    const unconfirmedOutcome = (): FinalizationOutcome => {
      const outcome = closeAfterFinalize({
        transcript: readText(),
        settlement: "timeout",
      });
      cleanup();
      return outcome;
    };

    const throwIfSessionFailed = (): void => {
      if (!sessionError) return;
      const error = withPartialTranscript(sessionError, readText());
      cleanup();
      throw error;
    };

    const flushAudioTail = (): void => {
      try {
        const tail = resampler.flush();
        if (tail.length > 0) pump.pushSamples(tail);
        pump.flushPendingSamples(true, true);
      } catch {
        sessionError = new Error(
          "Custom provider could not flush the final audio.",
        );
      }
    };

    const sendFinalizationPayload = async (): Promise<boolean> => {
      const payload = config.finalization.payload;
      if (payload === null) return true;
      try {
        send(JSON.stringify(renderStreamingJson(payload, context)), true);
        if (await waitForSendQueue(FINALIZATION_BOUNDS.customWebSocketSendMs)) {
          return true;
        }
        setError("Custom provider finalization message timed out.");
      } catch {
        sessionError = new Error(
          "Custom provider finalization message could not be sent.",
        );
      }
      return false;
    };

    const waitForFinalization = async (): Promise<
      FinalizationOutcome["settlement"]
    > => {
      if (completionSeen) return "confirmed";
      if (socketClosedAfterFinalize) return "socket_closed";
      const settlement = await Promise.race([
        new Promise<FinalizationOutcome["settlement"]>((resolve) => {
          waitForCompletion = resolve;
          completionTimer = setTimeout(
            () => resolve("timeout"),
            config.finalization.timeoutMs,
          );
        }),
        sessionInvalidated.then(() => "not_open" as const),
      ]);
      waitForCompletion = null;
      if (completionTimer) clearTimeout(completionTimer);
      completionTimer = null;
      return settlement;
    };

    const finalize = (): Promise<FinalizationOutcome> => {
      if (finalizationPromise) return finalizationPromise;
      if (finalized) return Promise.resolve(alreadyFinalizedOutcome());
      finalizationPromise = (async () => {
        if (!isSessionCurrent()) return canceledOutcome();
        throwIfSessionFailed();
        finalized = true;
        flushAudioTail();
        const audioSent = await waitForSendQueue(
          FINALIZATION_BOUNDS.customWebSocketSendMs,
        );
        if (!isSessionCurrent()) return canceledOutcome();
        if (!audioSent) {
          setError("Custom provider audio send timed out during finalization.");
          return unconfirmedOutcome();
        }
        throwIfSessionFailed();
        const finalizationSent = await sendFinalizationPayload();
        if (!isSessionCurrent()) return canceledOutcome();
        if (!finalizationSent) return unconfirmedOutcome();
        throwIfSessionFailed();
        const settlement = await waitForFinalization();
        if (!isSessionCurrent()) return canceledOutcome();
        throwIfSessionFailed();
        const outcome = closeAfterFinalize({
          transcript: readText(),
          settlement,
        });
        cleanup();
        return outcome;
      })();
      return finalizationPromise;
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
      waitForAudioDrain: async () => {
        const drained = await waitForSendQueue(
          FINALIZATION_BOUNDS.customWebSocketSendMs,
        );
        return drained && !sessionError && isSessionCurrent();
      },
    };

    const connectOnce = async (): Promise<NativeSocket> => {
      if (signal?.aborted) throw getStartupAbortReason(signal);
      const connectArgs = await resolveCustomWebSocketConnectArgs(
        config,
        this.apiKey,
        context,
        secureFetch,
        signal,
      );
      return connectWithTimeout(
        connectArgs.url,
        connectArgs.headers,
        config.connectionTimeoutMs,
        signal,
      );
    };

    const sendKeepalive = (): void => {
      const active = socket;
      const keepalive = config.keepalive;
      if (!active || finalized || sessionError || !keepalive) return;
      if (keepalive.mode === "ping") {
        void active
          .send({ type: "Ping", data: [] })
          .catch(() => setError("Custom provider keepalive failed."));
        return;
      }
      try {
        const payload =
          keepalive.mode === "text"
            ? renderStreamingTemplate(String(keepalive.payload), context)
            : JSON.stringify(renderStreamingJson(keepalive.payload, context));
        send(payload);
      } catch {
        const reason =
          keepalive.mode === "text"
            ? "Custom provider keepalive template is invalid."
            : "Custom provider keepalive payload is invalid.";
        setError(reason);
      }
    };

    const startKeepalive = (): void => {
      if (!config.keepalive) return;
      keepaliveTimer = setInterval(sendKeepalive, config.keepalive.intervalMs);
    };

    const initializeSessionSocket = async (): Promise<void> => {
      if (generation !== this.generation) {
        throw new Error(
          "Custom provider session was canceled during connection setup.",
        );
      }
      if (!socket) throw new Error("Custom provider WebSocket is unavailable.");
      removeListener = socket.addListener(handleMessage);
      const initialization = renderStreamingJson(
        config.initialization.payload,
        context,
      );
      if (shouldSendCustomInitialization(initialization)) {
        send(JSON.stringify(initialization));
      }
      if (!(await waitForSendQueue(config.connectionTimeoutMs))) {
        setError("Custom provider initialization message timed out.");
      }
      if (sessionError) throw sessionError;
      await waitForReadiness();
      ensureSessionCurrent();
      startKeepalive();
    };

    const waitForReadiness = async (): Promise<void> => {
      if (!config.transcriptMapping.readyEventValue || setupReady) {
        setupReady = true;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        readinessResolve = resolve;
        readinessReject = reject;
        readinessTimer = setTimeout(
          () => reject(new Error("Custom provider initialization timed out.")),
          config.connectionTimeoutMs,
        );
        if (signal?.aborted) {
          reject(getStartupAbortReason(signal));
          return;
        }
        if (signal) {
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
    };

    const ensureSessionCurrent = (): void => {
      if (!signal?.aborted && generation === this.generation) return;
      throw signal?.aborted
        ? getStartupAbortReason(signal)
        : new Error(
            "Custom provider session was canceled during initialization.",
          );
    };

    try {
      for (
        let attempt = 0;
        attempt <= config.reconnect.maxAttempts;
        attempt += 1
      ) {
        try {
          socket = await connectOnce();
          await initializeSessionSocket();
          return session;
        } catch (error) {
          const hadSocket = socket !== null;
          cleanup();
          if (signal?.aborted) throw getStartupAbortReason(signal);
          if (
            generation !== this.generation ||
            attempt === config.reconnect.maxAttempts
          ) {
            if (!hadSocket) {
              throw new Error("Custom provider WebSocket connection failed.", {
                cause: error,
              });
            }
            throw error;
          }
          sessionError = null;
          setupReady = false;
          completionSeen = false;
          socketClosedAfterFinalize = false;
          latestInterim = "";
          transcript = "";
          storedCharacters = 0;
          finalSegmentCount = 0;
          timestampedSegments.length = 0;
          seenSegmentIds.clear();
          callbackEmitted = false;
          await delay(config.reconnect.delayMs * (attempt + 1), signal);
        }
      }
      throw new Error("Custom provider WebSocket initialization failed.");
    } catch (error) {
      cleanup();
      throw error;
    }
  }
}
