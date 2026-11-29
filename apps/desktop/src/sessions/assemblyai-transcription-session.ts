import { getAppState } from "../store";
import { getLogger } from "../utils/log.utils";
import {
  ASSEMBLYAI_STREAMING_KEYTERMS_BUDGET,
  buildProviderVocabulary,
  collectDictionaryEntries,
} from "../utils/prompt.utils";
import {
  BaseApiTranscriptionSession,
  withPartialTranscript,
} from "./base-api-transcription-session";
import { createTranscriptAccumulator } from "./transcript-accumulator.utils";
import { createAudioChunkBuffer } from "./transcription-stream.utils";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  attachStreamingSocketHandlers,
  closeStreamingSocket,
  createBufferedChunkWriter,
  createFinalizeBookkeeper,
  createStartupSettler,
  describeProviderError,
  type FinalizationOutcome,
} from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";

type AssemblyAIStreamingSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
};

const LOGGER_PREFIX = "AssemblyAI WebSocket";

/**
 * Opens an AssemblyAI v3 streaming WebSocket. The `speech_model` query
 * parameter pins the universal streaming model that supports `keyterms_prompt`
 * biasing; without it the account default may be an older model that silently
 * ignores the keyterms. `keyterms` (the user's dictionary, already capped to
 * the streaming budget) is sent as a JSON array when non-empty.
 */
export const startAssemblyAIStreaming = async (
  apiKey: string,
  sampleRate: number,
  keyterms: string[],
  onInterimResult?: (segment: string) => void,
  signal?: AbortSignal,
): Promise<AssemblyAIStreamingSession> => {
  getLogger().info(`[${LOGGER_PREFIX}] Starting with sample rate:`, sampleRate);
  return new Promise((resolve, reject) => {
    let ws: WebSocket | null = null;
    let isFinalized = false;
    // A provider rejection after Begin otherwise leaves the session alive to
    // finalize as an empty, warning-free transcript when the socket closes.
    let sessionError: Error | null = null;
    const transcriptState = createTranscriptAccumulator();

    const buffer = createAudioChunkBuffer(() => ws, {
      sampleRate,
      minChunkDurationMs: 50,
      maxChunkDurationMs: 100,
      loggerPrefix: LOGGER_PREFIX,
    });

    let currentTurn: number | undefined;

    const getText = () => transcriptState.text();

    const writeAudioChunk = createBufferedChunkWriter({
      buffer,
      isFinalized: () => isFinalized || sessionError !== null,
      loggerPrefix: LOGGER_PREFIX,
    });

    const cleanup = () => {
      // Detach before closing: a socket that fires `onclose` synchronously
      // inside close() re-enters cleanup and must observe null here.
      const socket = ws;
      ws = null;
      closeStreamingSocket(socket, () => buffer.reset(), LOGGER_PREFIX);
    };

    const bookkeeper = createFinalizeBookkeeper({
      cleanup,
      loggerPrefix: LOGGER_PREFIX,
    });

    const finalize = (): Promise<FinalizationOutcome> => {
      return new Promise((resolveFinalize, rejectFinalize) => {
        const settleFinalize = (outcome: FinalizationOutcome) => {
          if (sessionError) {
            rejectFinalize(
              withPartialTranscript(sessionError, outcome.transcript),
            );
          } else {
            resolveFinalize(outcome);
          }
        };

        getLogger().info(
          `[${LOGGER_PREFIX}] Finalize called, isFinalized:`,
          isFinalized,
          "ws state:",
          ws?.readyState,
        );
        if (isFinalized) {
          getLogger().info(
            `[${LOGGER_PREFIX}] Already finalized, returning transcript`,
          );
          // A second stop must not answer for the first. While the first is still
          // waiting nothing has been confirmed, so this caller joins that wait;
          // once it has finished its settlement is reused, rather than claiming a
          // fresh `confirmed`, which would erase the warning that recorded an
          // unconfirmed stop.
          const joined = bookkeeper.pendingOutcome();
          if (joined) {
            void joined.then(settleFinalize);
            return;
          }
          settleFinalize(
            bookkeeper.settledOutcome() ?? {
              transcript: getText(),
              settlement: "confirmed",
            },
          );
          return;
        }

        isFinalized = true;
        buffer.flush(true);
        getLogger().info(
          `[${LOGGER_PREFIX}] Total chunks sent:`,
          buffer.sentChunkCount(),
        );

        if (!ws || ws.readyState !== WebSocket.OPEN) {
          cleanup();
          const outcome = {
            transcript: getText(),
            settlement: "not_open" as const,
          };
          bookkeeper.record(outcome);
          settleFinalize(outcome);
          return;
        }

        // Terminate finalizes the open turn and the server answers with its
        // final `Turn` for the buffered audio and then a `Termination`
        // message. Waiting for the socket to close, as this did, returned
        // before either of those, and a 2 s timer cannot stand in for the
        // provider's own completion signal.
        bookkeeper.begin({ getText, settle: settleFinalize });
        bookkeeper.armTimeout(
          FINALIZATION_BOUNDS.assemblyAiMs,
          "Timeout waiting for the final transcript, length:",
        );
        getLogger().info(`[${LOGGER_PREFIX}] Sending Terminate message...`);
        try {
          ws.send(JSON.stringify({ type: "Terminate" }));
        } catch (error) {
          getLogger().warning(
            `[${LOGGER_PREFIX}] Failed to send Terminate: ${error}`,
          );
          bookkeeper.complete("not_open");
        }
      });
    };

    const settler = createStartupSettler<AssemblyAIStreamingSession>({
      signal,
      cleanup,
      resolve,
      reject,
      session: { finalize, cleanup, writeAudioChunk },
    });
    if (settler.settled) return;

    // Keyterms prompting: a JSON-encoded array of terms (up to 100, each at
    // most 50 characters) biases the streaming model toward the user's
    // dictionary vocabulary.
    const keytermsPrompt =
      keyterms.length > 0
        ? `&keyterms_prompt=${encodeURIComponent(JSON.stringify(keyterms))}`
        : "";
    const wsUrl = `wss://streaming.assemblyai.com/v3/ws?sample_rate=${sampleRate}&speech_model=universal-3-5-pro&token=${encodeURIComponent(apiKey)}${keytermsPrompt}`;
    getLogger().info(
      `[${LOGGER_PREFIX}] Connecting (api key present:`,
      Boolean(apiKey),
      "length:",
      apiKey?.length ?? 0,
      ")",
    );
    try {
      ws = new WebSocket(wsUrl);
    } catch (error) {
      settler.rejectStartup(error);
      return;
    }

    ws.onopen = () => {
      getLogger().info(`[${LOGGER_PREFIX}] WebSocket opened, awaiting Begin`);
    };

    type AssemblyAIMessage = {
      type?: string;
      error?: unknown;
      message?: unknown;
      turn_order?: number;
      end_of_turn?: boolean;
      transcript?: string;
    };

    const handleSessionBegin = () => {
      getLogger().info(`[${LOGGER_PREFIX}] Session ready`);
      buffer.flush(false);
      settler.resolveStartup();
    };

    const handleProviderError = (data: AssemblyAIMessage) => {
      const error = new Error(
        describeProviderError(data, "AssemblyAI rejected the session"),
      );
      getLogger().error(`[${LOGGER_PREFIX}] Error from server:`, data);
      if (!settler.settled) {
        settler.rejectStartup(error);
        return;
      }
      sessionError = error;
      cleanup();
    };

    const handleFinalTurn = (data: AssemblyAIMessage) => {
      const turnTranscript = data.transcript || "";
      transcriptState.appendFinal(turnTranscript);
      getLogger().info(
        `[${LOGGER_PREFIX}] Final formatted transcript received, length:`,
        transcriptState.finalLength(),
      );
      if (onInterimResult && turnTranscript) {
        onInterimResult(turnTranscript);
      }
      if (currentTurn === data.turn_order) {
        transcriptState.setPartial("");
      }
    };

    const handlePartialTurn = (data: AssemblyAIMessage) => {
      currentTurn = data.turn_order;
      transcriptState.setPartial(data.transcript ?? "");
    };

    const handleTurnMessage = (data: AssemblyAIMessage) => {
      if (data.end_of_turn) {
        handleFinalTurn(data);
        return;
      }
      handlePartialTurn(data);
    };

    const handleMessageData = (data: AssemblyAIMessage) => {
      getLogger().info(`[${LOGGER_PREFIX}] Received message`, {
        type: data.type,
        turnOrder: data.turn_order,
        endOfTurn: data.end_of_turn,
        transcriptLength:
          typeof data.transcript === "string" ? data.transcript.length : 0,
      });

      if (data.type === "Begin") {
        handleSessionBegin();
        return;
      }
      if (data.type === "Error") {
        handleProviderError(data);
        return;
      }
      if (data.type === "Termination") {
        // The server's confirmation that the session is over. It is only
        // reachable while finalizing, because nothing else ends the session
        // from this side.
        if (isFinalized) bookkeeper.complete("confirmed");
        return;
      }
      if (data.type === "Turn") handleTurnMessage(data);
    };

    ws.onmessage = (event) => {
      try {
        handleMessageData(JSON.parse(event.data));
      } catch (error) {
        getLogger().error(`[${LOGGER_PREFIX}] Error parsing message:`, error);
      }
    };

    attachStreamingSocketHandlers({
      socket: ws,
      settler,
      cleanup,
      loggerPrefix: LOGGER_PREFIX,
      earlyCloseErrorMessage: "WebSocket closed before the session began",
      closeLogLevel: "info",
      onSettledClose: () => {
        if (isFinalized) bookkeeper.complete("socket_closed");
      },
    });
  });
};

export class AssemblyAITranscriptionSession extends BaseApiTranscriptionSession {
  private readonly apiKey: string;

  constructor(apiKey: string) {
    super({
      providerLabel: "AssemblyAI",
      inferenceDevice: "API • AssemblyAI (Streaming)",
    });
    this.apiKey = apiKey;
  }

  supportsStreaming(): boolean {
    return true;
  }

  async onRecordingStart(
    sampleRate: number,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      getLogger().info("[AssemblyAI] Starting streaming session...");
      const { terms: keyterms, warning } = buildProviderVocabulary(
        collectDictionaryEntries(getAppState()),
        ASSEMBLYAI_STREAMING_KEYTERMS_BUDGET,
        "AssemblyAI",
      );
      if (warning) {
        getLogger().warning(warning);
      }
      if (signal?.aborted) throw getStartupAbortReason(signal);
      this.streamSession = await startAssemblyAIStreaming(
        this.apiKey,
        sampleRate,
        keyterms,
        this.interimCallback ?? undefined,
        signal,
      );
      getLogger().info("[AssemblyAI] Streaming session started successfully");
    } catch (error) {
      getLogger().error("[AssemblyAI] Failed to start streaming:", error);
      throw error;
    }
  }
}
