import {
  GladiaClient,
  type LiveV2InitRequest,
  type LiveV2LanguageConfig,
  type LiveV2SampleRate,
  type LiveV2WebSocketMessage,
} from "@gladiaio/sdk";
import { probeCredentialStatus } from "./provider-probe.utils";

export const GLADIA_API_ORIGIN = "https://api.gladia.io";
export const GLADIA_WEBSOCKET_ORIGIN = "wss://api.gladia.io";
export const GLADIA_TRANSCRIPTION_MODELS = ["solaria-1"] as const;
export type GladiaTranscriptionModel =
  (typeof GLADIA_TRANSCRIPTION_MODELS)[number];

export type GladiaLanguageConfig = {
  languages: string[];
  code_switching: false;
};

export type GladiaCustomizations = {
  vocabulary: string[];
  spellingDictionary: Record<string, string[]>;
  warnings?: string[];
};

export type GladiaTranscribeAudioArgs = {
  apiKey: string;
  blob: ArrayBuffer | Buffer;
  language: string;
  model?: string | null;
  customizations?: GladiaCustomizations;
  pollIntervalMs?: number;
  timeoutMs?: number;
  /** Stops follow-up job creation/polling after the owning take is cancelled. */
  signal?: AbortSignal;
};

export type GladiaTranscribeAudioOutput = {
  text: string;
  warnings: string[];
};

export type GladiaFinalizationSettlement =
  "confirmed" | "timeout" | "failed" | "not_open";

export type GladiaStreamingSession = {
  sendAudio: (audio: ArrayBuffer) => void;
  finalize: () => Promise<string>;
  cleanup: () => void;
  getWarnings: () => string[];
  /** How the last finalize settled, so callers gate recovery structurally. */
  getSettlement: () => GladiaFinalizationSettlement;
};

export type CreateGladiaStreamingSessionArgs = {
  apiKey: string;
  sampleRate: LiveV2SampleRate;
  language: string;
  model?: string | null;
  customizations?: GladiaCustomizations;
  onReady?: () => void;
  onConnectionInterrupted?: () => void;
  onFinalSegment?: (segment: string) => void;
  /**
   * Upper-bounded live finalize budget. Values above
   * `DEFAULT_LIVE_FINALIZE_TIMEOUT_MS` (20s) are clamped.
   */
  finalizeTimeoutMs?: number;
};

const DEFAULT_POLL_INTERVAL_MS = 3_000;
const MAX_POLL_INTERVAL_MS = 60_000;
const DEFAULT_POLL_TIMEOUT_MS = 7_200_000;
const DEFAULT_LIVE_FINALIZE_TIMEOUT_MS = 20_000;
const MAX_LIVE_WARNINGS = 50;
const LIVE_WARNING_LIMIT_MESSAGE =
  "Additional Gladia live-session warnings were omitted.";
/** Stable wording so `addWarning` collapses a flapping socket to one line. */
const LIVE_RECONNECT_WARNING = "Gladia live connection dropped; reconnecting.";

/** A close code, or an inclusive `[start, end]` range of close codes. */
export type GladiaCloseCode = number | [start: number, end: number];

/**
 * Close codes eligible for a reconnect: protocol and transport failures, and
 * the private range Gladia uses for its own rejections. This is the SDK's
 * documented default, pinned here so the policy is ours rather than an
 * inherited vendor value. It is not the reason reconnects used to stop: 1006
 * (abnormal closure, what a network drop produces) already sat inside
 * `[1002, 4399]`.
 */
export const GLADIA_LIVE_RETRY_CLOSE_CODES: readonly GladiaCloseCode[] = [
  [1002, 4399],
  [4500, 9999],
];

export type GladiaLiveWsRetryConfig = {
  maxAttemptsPerConnection: number;
  maxConnections: number;
  closeCodes: readonly GladiaCloseCode[];
};

/**
 * `GladiaClient` keeps its merged options private. The retry block is the one
 * field that has to be written after the merge, so this is the single
 * documented exception.
 */
type GladiaClientOptionsView = {
  options: { wsRetry: GladiaLiveWsRetryConfig };
};

/** The live retry block as the SDK's WebSocket client actually receives it. */
export const readGladiaLiveWsRetryConfig = (
  client: GladiaClient,
): GladiaLiveWsRetryConfig =>
  (client as unknown as GladiaClientOptionsView).options.wsRetry;

const hasGladiaApiKey = (apiKey: string): boolean => apiKey.trim().length > 0;

const requireGladiaApiKey = (apiKey: string): string => {
  if (!hasGladiaApiKey(apiKey)) {
    throw new Error("A Gladia API key is required.");
  }
  return apiKey.trim();
};

/**
 * The live client, configured so a live session survives a network drop.
 *
 * `maxConnections: 0` is the fix. The SDK charges every reconnect against
 * that budget for the whole session rather than per outage
 * (`connectionCount` only resets inside `connect(isRetry = false)`), so a
 * budget of 4 meant a fourth drop killed the dictation for good no matter how
 * healthy the network was afterwards. `maxAttemptsPerConnection` still bounds
 * how hard the SDK retries one establishment, so this is not an unbounded
 * loop.
 */
export const createGladiaLiveClient = ({
  apiKey,
}: {
  apiKey: string;
}): GladiaClient => {
  const client = new GladiaClient({
    apiKey: requireGladiaApiKey(apiKey),
    httpRetry: { maxAttempts: 3 },
    httpTimeout: 10_000,
    wsRetry: {
      maxAttemptsPerConnection: 3,
      maxConnections: 0,
    },
    wsTimeout: 10_000,
    liveTimeouts: { delete: 10_000 },
  });
  // `closeCodes` is assigned after the constructor merge on purpose. The SDK
  // folds constructor options in with `deepMergeObjects`, which recurses into
  // any value where both sides are objects, so an array option comes back as
  // `{0: …, 1: …}` and `matchesCloseCode`'s `for (const item of list)` throws
  // `TypeError: list is not iterable` on the first drop, which stops every
  // reconnect instead of enabling them. Assigning the array onto the merged
  // block keeps it iterable; `liveV2()` passes that same block to
  // `WebSocketClient`, which reads it when a socket closes.
  readGladiaLiveWsRetryConfig(client).closeCodes =
    GLADIA_LIVE_RETRY_CLOSE_CODES;
  return client;
};

const errorMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .replace(/wss:\/\/[^\s)\]}]+/gi, "[Gladia WebSocket endpoint]")
    .replace(/\bBearer\s+[^\s,;)]+/gi, "Bearer [redacted]")
    .replace(
      /\brefresh[_-]?token(\s*[:=]\s*)[^\s,;)]+/gi,
      "refresh_token$1[redacted]",
    )
    .replace(
      /\bx[-_]?gladia[-_]?key(\s*[:=]\s*)[^\s,;)]+/gi,
      "x-gladia-key$1[redacted]",
    )
    .replace(
      /\bauthorization(\s*[:=]\s*)[^\s,;)]+/gi,
      "authorization$1[redacted]",
    )
    .replace(/\bapi[_-]?key(\s*[:=]\s*)[^\s,;)]+/gi, "api_key$1[redacted]")
    .replace(/\btoken(\s*[:=]\s*)[^\s,;)]+/gi, "token$1[redacted]")
    .replace(/\bkey(\s*[:=]\s*)[^\s,;)]+/gi, "key$1[redacted]")
    .slice(0, 500);

const deduplicate = (values: string[]): string[] => Array.from(new Set(values));

export const normalizeGladiaModel = (
  model?: string | null,
): GladiaTranscriptionModel => (model === "solaria-1" ? model : "solaria-1");

export const getGladiaModelWarning = (model?: string | null): string | null =>
  model && model !== "solaria-1"
    ? `Unsupported Gladia model “${model}” was replaced with solaria-1.`
    : null;

export const mapToGladiaLanguageConfig = (
  language?: string | null,
): GladiaLanguageConfig => {
  const normalized = language?.trim().toLowerCase();
  if (!normalized || normalized === "auto") {
    return { languages: [], code_switching: false };
  }

  const base = normalized.split("-")[0];
  const gladiaLanguage = base === "yue" ? "zh" : base;
  return {
    languages: gladiaLanguage ? [gladiaLanguage] : [],
    code_switching: false,
  };
};

export const isAllowedGladiaWebSocketUrl = (candidate: string): boolean => {
  try {
    const url = new URL(candidate);
    return (
      url.protocol === "wss:" &&
      url.host === "api.gladia.io" &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
};

export const gladiaTestIntegration = async ({
  apiKey,
  customFetch = fetch,
}: {
  apiKey: string;
  customFetch?: typeof globalThis.fetch;
}): Promise<boolean> => {
  if (!hasGladiaApiKey(apiKey)) return false;
  // Only a rejected credential answers false here. A provider failure has to
  // reach the settings page as itself, or an outage reads as a bad key.
  return await probeCredentialStatus({
    customFetch,
    label: "Gladia",
    url: `${GLADIA_API_ORIGIN}/v2/pre-recorded?limit=1`,
    init: {
      headers: { "x-gladia-key": apiKey.trim() },
      redirect: "error",
    },
  });
};

const buildCustomVocabulary = (customizations?: GladiaCustomizations) => {
  const vocabulary = customizations?.vocabulary ?? [];
  return vocabulary.length > 0
    ? {
        custom_vocabulary: true,
        custom_vocabulary_config: {
          vocabulary,
          default_intensity: 0.4,
        },
      }
    : {};
};

const buildCustomSpelling = (customizations?: GladiaCustomizations) => {
  const spellingDictionary = customizations?.spellingDictionary ?? {};
  return Object.keys(spellingDictionary).length > 0
    ? {
        custom_spelling: true,
        custom_spelling_config: {
          spelling_dictionary: spellingDictionary,
        },
      }
    : {};
};

const buildLiveConfig = ({
  sampleRate,
  language,
  model,
  customizations,
}: Pick<
  CreateGladiaStreamingSessionArgs,
  "sampleRate" | "language" | "model" | "customizations"
>): LiveV2InitRequest => ({
  model: normalizeGladiaModel(model),
  encoding: "wav/pcm",
  bit_depth: 16,
  sample_rate: sampleRate,
  channels: 1,
  endpointing: 0.3,
  maximum_duration_without_endpointing: 30,
  language_config: mapToGladiaLanguageConfig(language) as LiveV2LanguageConfig,
  realtime_processing: {
    ...buildCustomVocabulary(customizations),
    ...buildCustomSpelling(customizations),
  },
  messages_config: {
    receive_partial_transcripts: true,
    receive_final_transcripts: true,
    receive_errors: true,
    receive_lifecycle_events: true,
    receive_post_processing_events: true,
  },
});

export class GladiaTranscriptAccumulator {
  private readonly order: string[] = [];
  private readonly segments = new Map<
    string,
    { text: string; isFinal: boolean }
  >();
  private authoritativeText: string | null = null;

  update(
    id: string,
    text: string,
    isFinal: boolean,
  ): { committedSegment: string | null } {
    const normalizedText = text.trim();
    const existing = this.segments.get(id);
    if (existing?.isFinal) {
      return { committedSegment: null };
    }

    if (!existing) {
      this.order.push(id);
    }
    this.segments.set(id, { text: normalizedText, isFinal });

    return {
      committedSegment: isFinal && normalizedText ? normalizedText : null,
    };
  }

  setAuthoritativeText(text: string): void {
    // Recorded even when empty. A provider can retract a segment it sent
    // earlier, and silence is the correct text for a recording it says said
    // nothing; dropping the empty value left the earlier segments in place and
    // returned stale words for a stream that had been corrected to none.
    this.authoritativeText = text.trim();
  }

  getFinalText(): string {
    // `!== null` rather than truthiness: an authoritative empty transcript is a
    // decision, and falling through to the segments would resurrect the text it
    // just replaced.
    if (this.authoritativeText !== null) {
      return this.authoritativeText;
    }
    return this.order
      .map((id) => this.segments.get(id))
      .filter(
        (segment): segment is { text: string; isFinal: true } =>
          segment?.isFinal === true && Boolean(segment.text),
      )
      .map((segment) => segment.text)
      .join(" ")
      .trim();
  }

  getBestEffortText(): string {
    const finalText = this.getFinalText();
    if (finalText) {
      return finalText;
    }
    // An authoritative transcript that came back empty is the provider's answer,
    // so the raw segments are not a better guess to fall back on: they are the
    // text it just corrected. Only an absent one leaves the segments standing.
    if (this.authoritativeText !== null) {
      return "";
    }
    return this.order
      .map((id) => this.segments.get(id)?.text ?? "")
      .filter(Boolean)
      .join(" ")
      .trim();
  }
}

const getMessageError = (message: LiveV2WebSocketMessage): string | null => {
  if (!("error" in message) || !message.error) {
    return null;
  }
  return typeof message.error === "object" && "message" in message.error
    ? String(message.error.message)
    : String(message.error);
};

const waitBeforeDeadline = async (
  promise: Promise<void>,
  deadline: number,
): Promise<boolean> => {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    return false;
  }

  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeoutPromise = new Promise<false>((resolve) => {
      timeout = setTimeout(() => resolve(false), remainingMs);
    });
    return await Promise.race([promise.then(() => true), timeoutPromise]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
};

export const createGladiaStreamingSession = ({
  apiKey,
  sampleRate,
  language,
  model,
  customizations,
  onReady,
  onConnectionInterrupted,
  onFinalSegment,
  finalizeTimeoutMs = DEFAULT_LIVE_FINALIZE_TIMEOUT_MS,
}: CreateGladiaStreamingSessionArgs): GladiaStreamingSession => {
  const client = createGladiaLiveClient({ apiKey });
  const liveClient = client.liveV2();
  const session = liveClient.startSession(
    buildLiveConfig({ sampleRate, language, model, customizations }),
  );
  // Subscribe before cleanup can abort initialization. If the create response
  // has already won the race, this preserves its ID so remote deletion can
  // still run even when session.sessionId was not populated at cleanup time.
  const sessionIdPromise = session
    .getSessionId()
    .then((sessionId) => sessionId || null)
    .catch(() => null);
  const transcript = new GladiaTranscriptAccumulator();
  const modelWarning = getGladiaModelWarning(model);
  const initialWarnings = deduplicate([
    ...(customizations?.warnings ?? []),
    ...(modelWarning ? [modelWarning] : []),
  ]);
  const warnings = initialWarnings.slice(0, MAX_LIVE_WARNINGS - 1);
  const warningSet = new Set(warnings);
  if (initialWarnings.length > warnings.length) {
    warnings.push(LIVE_WARNING_LIMIT_MESSAGE);
    warningSet.add(LIVE_WARNING_LIMIT_MESSAGE);
  }
  const addWarning = (warning: string) => {
    if (warningSet.has(warning)) {
      return;
    }
    if (warnings.length >= MAX_LIVE_WARNINGS - 1) {
      if (!warningSet.has(LIVE_WARNING_LIMIT_MESSAGE)) {
        warnings.push(LIVE_WARNING_LIMIT_MESSAGE);
        warningSet.add(LIVE_WARNING_LIMIT_MESSAGE);
      }
      return;
    }
    warnings.push(warning);
    warningSet.add(warning);
  };
  let disposed = false;
  let acceptingAudio = true;
  let endpointValidated = false;
  let validationSettled = false;
  let validationResolve: (() => void) | null = null;
  let ended = false;
  let endedResolve: (() => void) | null = null;
  let finalizePromise: Promise<string> | null = null;
  let settlement: GladiaFinalizationSettlement = "not_open";
  let deletionPromise: Promise<void> | null = null;

  const validationPromise = new Promise<void>((resolve) => {
    validationResolve = resolve;
  });
  const endedPromise = new Promise<void>((resolve) => {
    endedResolve = resolve;
  });

  const finishValidation = () => {
    if (!validationSettled) {
      validationSettled = true;
      validationResolve?.();
      validationResolve = null;
    }
  };

  const finishEnded = () => {
    finishValidation();
    if (!ended) {
      ended = true;
      endedResolve?.();
      endedResolve = null;
    }
  };

  const endSessionSafely = () => {
    try {
      session.endSession();
    } catch (error) {
      addWarning(`Gladia session shutdown failed: ${errorMessage(error)}`);
    }
  };

  const deleteRemoteSession = (): Promise<void> => {
    if (deletionPromise) {
      return deletionPromise;
    }
    deletionPromise = (async () => {
      const sessionId = session.sessionId ?? (await sessionIdPromise);
      if (!sessionId) {
        return;
      }
      try {
        const deleted = await liveClient.delete(sessionId);
        if (!deleted) {
          addWarning("Gladia live data deletion was not acknowledged.");
        }
      } catch (error) {
        addWarning(`Gladia live data deletion failed: ${errorMessage(error)}`);
      }
    })();
    return deletionPromise;
  };

  session.on("started", (response) => {
    if (disposed) {
      return;
    }
    endpointValidated =
      typeof response?.url === "string" &&
      isAllowedGladiaWebSocketUrl(response.url);
    finishValidation();
    if (!endpointValidated) {
      addWarning("Gladia returned an untrusted WebSocket endpoint.");
      endSessionSafely();
      finishEnded();
    }
  });

  session.on("connecting", ({ attempt: connectionCount }) => {
    if (disposed) {
      return;
    }
    onConnectionInterrupted?.();
    // The `connecting` event carries one counter, and the SDK fills it with the
    // WebSocket client's session-wide `connectionCount` rather than with that
    // client's per-connection `attempt`: the WebSocket client emits
    // `{ connection, attempt }` and the live session forwards it as
    // `this.emit('connecting', { attempt: connection })`
    // (node_modules/@gladiaio/sdk/src/v2/live/session.ts). `connectionCount`
    // starts at 1 and only rises when a dropped socket is rebuilt, so it is the
    // counter that identifies a reconnect, and a delivered value of 1 can only
    // be an establishment retry inside the first connection. The SDK emits the
    // first connect from inside `createSession`, before it attaches this
    // handler, so no healthy start can reach this callback at all. Warning on a
    // count of 1 would report an interruption the user never experienced, and
    // the per-connection `attempt` never arrives here, so the two cases cannot
    // be told apart if the SDK ever forwards it.
    if (connectionCount > 1) {
      addWarning(LIVE_RECONNECT_WARNING);
    }
  });

  session.on("connected", () => {
    if (!disposed) {
      onReady?.();
    }
  });

  const handleTranscriptMessage = (data: unknown): void => {
    const payload = data as {
      id?: unknown;
      is_final?: unknown;
      utterance?: { text?: unknown };
    } | null;
    if (
      !payload ||
      typeof payload.id !== "string" ||
      typeof payload.is_final !== "boolean" ||
      !payload.utterance ||
      typeof payload.utterance.text !== "string"
    ) {
      addWarning("Gladia returned a malformed transcript message.");
      return;
    }
    const update = transcript.update(
      payload.id,
      payload.utterance.text,
      payload.is_final,
    );
    if (update.committedSegment) {
      onFinalSegment?.(update.committedSegment);
    }
  };

  const handleMessage = (message: LiveV2WebSocketMessage): void => {
    if (disposed) return;
    const providerError = getMessageError(message);
    if (providerError) {
      addWarning(`Gladia reported an error: ${errorMessage(providerError)}`);
    }
    if (message.type === "transcript") {
      handleTranscriptMessage(message.data);
      return;
    }
    if (message.type === "post_final_transcript") {
      const fullTranscript = message.data?.transcription?.full_transcript;
      if (typeof fullTranscript !== "string") {
        addWarning("Gladia returned a malformed post-final transcript.");
        return;
      }
      transcript.setAuthoritativeText(fullTranscript);
      return;
    }
    if (message.type === "post_transcript") {
      const fullTranscript = message.data?.full_transcript;
      if (typeof fullTranscript !== "string") {
        addWarning("Gladia returned a malformed post transcript.");
        return;
      }
      transcript.setAuthoritativeText(fullTranscript);
    }
  };

  session.on("message", handleMessage);

  session.on("error", (error) => {
    if (!disposed) {
      addWarning(`Gladia connection error: ${errorMessage(error)}`);
    }
  });

  session.once("ended", ({ code, reason }) => {
    if (code !== 1000 && !disposed) {
      onConnectionInterrupted?.();
      const safeReason = reason ? errorMessage(reason) : "";
      const reasonSuffix = safeReason ? `: ${safeReason}` : "";
      addWarning(
        `Gladia live session ended unexpectedly (${code}${reasonSuffix}).`,
      );
    }
    finishEnded();
  });

  const finalize = (): Promise<string> => {
    if (finalizePromise) {
      return finalizePromise;
    }
    acceptingAudio = false;

    finalizePromise = (async () => {
      // Clamp the caller's budget into [1, DEFAULT_LIVE_FINALIZE_TIMEOUT_MS]:
      // a floor of 1 ms avoids a zero/negative deadline, and the ceiling keeps
      // finalization from hanging forever on a misbehaving SDK even when a
      // caller asks for an unbounded wait. A value above the ceiling is
      // silently reduced here; increasing that ceiling requires a package
      // implementation change (the constant is not part of this package's
      // public API).
      const budgetMs = Number.isFinite(finalizeTimeoutMs)
        ? Math.min(
            DEFAULT_LIVE_FINALIZE_TIMEOUT_MS,
            Math.max(1, finalizeTimeoutMs),
          )
        : DEFAULT_LIVE_FINALIZE_TIMEOUT_MS;
      const deadline = Date.now() + budgetMs;

      try {
        // Calling the SDK's stopRecording() while its initialization request is
        // still pending changes its state to "ending". In that state the SDK
        // skips the `started` event but can still open the returned WebSocket,
        // bypassing our endpoint check. Wait for validation before stopping.
        if (!ended && !endpointValidated) {
          const validationCompleted = await waitBeforeDeadline(
            validationPromise,
            deadline,
          );
          if (!validationCompleted) {
            addWarning(
              "Gladia initialization timed out before endpoint validation.",
            );
            endSessionSafely();
            finishEnded();
          }
        }

        if (!ended && endpointValidated) {
          session.stopRecording();
          const finalizedBeforeDeadline = await waitBeforeDeadline(
            endedPromise,
            deadline,
          );
          settlement = finalizedBeforeDeadline ? "confirmed" : "timeout";
          if (!finalizedBeforeDeadline) {
            addWarning(
              "Gladia finalization timed out; using finalized text received so far.",
            );
            endSessionSafely();
            finishEnded();
          }
        }
      } catch (error) {
        settlement = "failed";
        addWarning(`Gladia finalization failed: ${errorMessage(error)}`);
        endSessionSafely();
        finishEnded();
      }

      await deleteRemoteSession();
      const finalText = transcript.getFinalText();
      if (finalText) {
        return finalText;
      }

      const bestEffortText = transcript.getBestEffortText();
      if (bestEffortText) {
        addWarning(
          "Gladia returned only a partial transcript before the session ended.",
        );
      }
      return bestEffortText;
    })();
    return finalizePromise;
  };

  const cleanup = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    acceptingAudio = false;
    endSessionSafely();
    finishEnded();
    void deleteRemoteSession();
  };

  return {
    sendAudio: (audio) => {
      if (!disposed && acceptingAudio) {
        session.sendAudio(audio);
      }
    },
    finalize,
    cleanup,
    getWarnings: () => deduplicate(warnings),
    getSettlement: () => settlement,
  };
};

type GladiaPollingControls = {
  intervalMs: number;
  timeoutMs: number;
};

const normalizeGladiaPollingControls = (
  pollIntervalMs: number,
  timeoutMs: number,
): GladiaPollingControls => {
  const normalizedTimeoutMs = Number.isFinite(timeoutMs)
    ? Math.min(DEFAULT_POLL_TIMEOUT_MS, Math.max(1, timeoutMs))
    : DEFAULT_POLL_TIMEOUT_MS;
  const requestedPollIntervalMs = Number.isFinite(pollIntervalMs)
    ? Math.max(0, pollIntervalMs)
    : DEFAULT_POLL_INTERVAL_MS;
  return {
    intervalMs: Math.min(
      requestedPollIntervalMs,
      MAX_POLL_INTERVAL_MS,
      normalizedTimeoutMs,
    ),
    timeoutMs: normalizedTimeoutMs,
  };
};

const createGladiaAudioFile = (blob: ArrayBuffer | Buffer): File => {
  let audioBlobPart: ArrayBuffer;
  if (blob instanceof ArrayBuffer) {
    audioBlobPart = blob;
  } else {
    // Node Buffers may be backed by SharedArrayBuffer, which is not a
    // BlobPart. Desktop-owned ArrayBuffers do not need this defensive copy.
    const copied = new Uint8Array(blob.byteLength);
    copied.set(blob);
    audioBlobPart = copied.buffer;
  }
  return new File([audioBlobPart], "audio.wav", { type: "audio/wav" });
};

const getGladiaBatchWarnings = (
  model: string | null | undefined,
  customizations: GladiaCustomizations | undefined,
): string[] => {
  const warnings = [...(customizations?.warnings ?? [])];
  const modelWarning = getGladiaModelWarning(model);
  if (modelWarning) {
    warnings.push(modelWarning);
  }
  return warnings;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requireAudioUrl = (upload: unknown): string => {
  if (
    !isRecord(upload) ||
    typeof upload.audio_url !== "string" ||
    !upload.audio_url
  ) {
    throw new Error("Gladia upload returned an invalid audio URL.");
  }
  return upload.audio_url;
};

const requireJobId = (init: unknown): string => {
  if (!isRecord(init) || typeof init.id !== "string" || !init.id) {
    throw new Error("Gladia create returned an invalid transcription ID.");
  }
  return init.id;
};

const requireTranscriptionRecord = (
  result: unknown,
): Record<string, unknown> => {
  if (!isRecord(result)) {
    throw new Error("Gladia polling returned an invalid result.");
  }
  const transcriptionResult = result.result;
  if (!isRecord(transcriptionResult)) {
    throw new Error("Gladia completed without a transcription result.");
  }
  const transcription = transcriptionResult.transcription;
  if (!isRecord(transcription)) {
    throw new Error("Gladia completed without a transcription result.");
  }
  return transcription;
};

const getFullTranscript = (transcription: Record<string, unknown>): string => {
  const fullTranscript = transcription.full_transcript;
  if (fullTranscript == null) {
    return "";
  }
  if (typeof fullTranscript !== "string") {
    throw new TypeError("Gladia returned a malformed full transcript.");
  }
  return fullTranscript.trim();
};

const getUtteranceTranscript = (
  transcription: Record<string, unknown>,
): string => {
  const utterances = transcription.utterances;
  if (utterances == null) {
    return "";
  }
  if (!Array.isArray(utterances)) {
    throw new TypeError("Gladia returned malformed transcript utterances.");
  }
  return utterances
    .map((utterance) => {
      if (!isRecord(utterance) || typeof utterance.text !== "string") {
        throw new TypeError(
          "Gladia returned a malformed transcript utterance.",
        );
      }
      return utterance.text.trim();
    })
    .filter(Boolean)
    .join(" ");
};

const extractGladiaBatchTranscript = (result: unknown): string => {
  const transcription = requireTranscriptionRecord(result);
  const fullTranscript = getFullTranscript(transcription);
  const utteranceTranscript = getUtteranceTranscript(transcription);
  return fullTranscript || utteranceTranscript;
};

const reportBatchCleanupWarning = (
  warning: string,
  warnings: string[],
  primaryError: unknown,
): void => {
  if (primaryError) {
    console.warn(warning);
  } else {
    warnings.push(warning);
  }
};

const deleteGladiaBatchJob = async ({
  jobId,
  deleteJob,
  warnings,
  primaryError,
}: {
  jobId: string | null;
  deleteJob: (id: string) => Promise<boolean>;
  warnings: string[];
  primaryError: unknown;
}): Promise<void> => {
  if (!jobId) {
    return;
  }
  try {
    const deleted = await deleteJob(jobId);
    if (deleted) {
      return;
    }
    reportBatchCleanupWarning(
      "Gladia pre-recorded data deletion was not acknowledged.",
      warnings,
      primaryError,
    );
  } catch (error) {
    reportBatchCleanupWarning(
      `Gladia pre-recorded data deletion failed: ${errorMessage(error)}`,
      warnings,
      primaryError,
    );
  }
};

export const gladiaTranscribeAudio = async ({
  apiKey,
  blob,
  language,
  model,
  customizations,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  timeoutMs = DEFAULT_POLL_TIMEOUT_MS,
  signal,
}: GladiaTranscribeAudioArgs): Promise<GladiaTranscribeAudioOutput> => {
  const throwIfAborted = () => {
    if (!signal?.aborted) return;
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  };
  throwIfAborted();
  const polling = normalizeGladiaPollingControls(pollIntervalMs, timeoutMs);
  const client = new GladiaClient({
    apiKey: requireGladiaApiKey(apiKey),
    httpRetry: { maxAttempts: 3 },
    httpTimeout: 10_000,
    prerecordedTimeouts: {
      uploadFile: 300_000,
      create: 60_000,
      get: 10_000,
      delete: 10_000,
      poll: polling.timeoutMs,
    },
  }).preRecordedV2();
  const audioFile = createGladiaAudioFile(blob);
  const warnings = getGladiaBatchWarnings(model, customizations);
  let jobId: string | null = null;
  let primaryError: unknown = null;

  try {
    throwIfAborted();
    const upload = await client.uploadFile(audioFile);
    // Gladia's SDK upload call does not accept an AbortSignal. If the take was
    // cancelled while it was in flight, do not create or poll a paid job after
    // the upload eventually completes.
    throwIfAborted();
    const init = await client.createUntyped({
      audio_url: requireAudioUrl(upload),
      model: normalizeGladiaModel(model),
      language_config: mapToGladiaLanguageConfig(language),
      ...buildCustomVocabulary(customizations),
      ...buildCustomSpelling(customizations),
    });
    jobId = requireJobId(init);
    throwIfAborted();
    const result = await client.poll(jobId, {
      interval: polling.intervalMs,
      timeout: polling.timeoutMs,
    });
    return { text: extractGladiaBatchTranscript(result), warnings };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    await deleteGladiaBatchJob({
      jobId,
      deleteJob: (id) => client.delete(id),
      warnings,
      primaryError,
    });
  }
};
