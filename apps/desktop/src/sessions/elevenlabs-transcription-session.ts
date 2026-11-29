import {
  appendQueryParamValues,
  convertFloat32ToBase64PCM16,
} from "@maus-inc/voice-ai";
import { getAppState } from "../store";
import { getMyUserPreferences } from "../utils/user.utils";
import { getLogger, redactQueryParamValues } from "../utils/log.utils";
import {
  buildProviderVocabulary,
  collectDictionaryEntries,
  ELEVENLABS_REALTIME_KEYTERMS_BUDGET,
} from "../utils/prompt.utils";
import { secureFetch } from "../utils/secure-fetch.utils";
import { drainSamples } from "./audio-buffer.utils";
import {
  BaseApiTranscriptionSession,
  withPartialTranscript,
} from "./base-api-transcription-session";
import { createTranscriptAccumulator } from "./transcript-accumulator.utils";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  attachStreamingSocketHandlers,
  closeStreamingSocket,
  createFinalizeBookkeeper,
  createStartupSettler,
  describeProviderError,
  type FinalizationOutcome,
} from "./streaming-session.utils";
import { getStartupAbortReason } from "./provider-startup.utils";

type ElevenLabsStreamingSession = {
  finalize: () => Promise<FinalizationOutcome>;
  cleanup: () => void;
  writeAudioChunk: (chunk: Float32Array) => void;
};

const ELEVENLABS_WS_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
const ELEVENLABS_TOKEN_URL =
  "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe";

const SUPPORTED_SAMPLE_RATES = [8000, 16000, 22050, 24000, 44100, 48000];

/**
 * How the server decides when an utterance is ready to commit.
 *
 * `vad` commits on silence while the user speaks, which keeps the committed
 * words arriving between pauses instead of one growing partial. Manual commits
 * would also serve the stop path, but they replace the realtime output with a
 * single response at stop, so this is a product decision, not a stop-path one.
 */
const COMMIT_STRATEGY = "vad";

const getClosestSupportedSampleRate = (sampleRate: number): number => {
  let closest = SUPPORTED_SAMPLE_RATES[0];
  let minDiff = Math.abs(sampleRate - closest);

  for (const supported of SUPPORTED_SAMPLE_RATES) {
    const diff = Math.abs(sampleRate - supported);
    if (diff < minDiff) {
      minDiff = diff;
      closest = supported;
    }
  }

  return closest;
};

const resampleAudio = (
  input: Float32Array,
  inputRate: number,
  outputRate: number,
): Float32Array => {
  if (inputRate === outputRate) return input;
  const ratio = inputRate / outputRate;
  const outputLength = Math.ceil(input.length / ratio);
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcIndex = i * ratio;
    const srcFloor = Math.floor(srcIndex);
    const frac = srcIndex - srcFloor;
    const a = input[srcFloor] ?? 0;
    const b = input[Math.min(srcFloor + 1, input.length - 1)] ?? 0;
    output[i] = a + frac * (b - a);
  }
  return output;
};

const getElevenLabsToken = async (
  apiKey: string,
  signal?: AbortSignal,
): Promise<string> => {
  const response = await secureFetch(ELEVENLABS_TOKEN_URL, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
    },
    signal,
  });

  if (!response.ok) {
    const textSnippet = await response.text().catch(() => "");
    if (textSnippet) {
      const snippet =
        textSnippet.length > 200
          ? `${textSnippet.slice(0, 200)}...`
          : textSnippet;
      getLogger().verbose(
        "[ElevenLabs] Token fetch failed, response snippet:",
        snippet,
      );
    } else {
      getLogger().verbose(
        `[ElevenLabs] Token request failed with status ${response.status}`,
      );
    }
    throw new Error(`Failed to get ElevenLabs token: ${response.status}`);
  }

  const data = await response.json();
  return data.token;
};

const startElevenLabsStreaming = async (
  apiKey: string,
  inputSampleRate: number,
  keyterms: string[],
  onInterimResult?: (segment: string) => void,
  signal?: AbortSignal,
): Promise<ElevenLabsStreamingSession> => {
  const sampleRate = SUPPORTED_SAMPLE_RATES.includes(inputSampleRate)
    ? inputSampleRate
    : getClosestSupportedSampleRate(inputSampleRate);

  const needsResample = sampleRate !== inputSampleRate;
  if (needsResample) {
    console.warn(
      `[ElevenLabs WebSocket] Sample rate ${inputSampleRate} not supported, resampling to ${sampleRate}.`,
    );
  }

  getLogger().verbose(
    "[ElevenLabs WebSocket] Starting with sample rate:",
    sampleRate,
  );

  const MIN_CHUNK_DURATION_MS = 20;
  const MAX_CHUNK_DURATION_MS = 100;
  const minSamplesPerChunk = Math.max(
    1,
    Math.ceil((sampleRate * MIN_CHUNK_DURATION_MS) / 1000),
  );
  const maxSamplesPerChunk = Math.max(
    minSamplesPerChunk,
    Math.ceil((sampleRate * MAX_CHUNK_DURATION_MS) / 1000),
  );

  const token = await getElevenLabsToken(apiKey, signal);
  if (signal?.aborted) throw getStartupAbortReason(signal);
  getLogger().verbose("[ElevenLabs WebSocket] Got single-use token");

  return new Promise((resolve, reject) => {
    let ws: WebSocket | null = null;
    let isFinalized = false;
    // A provider error after session_started must survive until finalize, or
    // the socket can close and make a failed stream look like an empty success.
    let sessionError: Error | null = null;
    let sentChunkCount = 0;
    // Audio handed to the socket that no committed transcript has answered
    // yet. A closer look than `sentChunkCount`: an ordinary write drains the
    // local queue, and `flushPendingSamples(true)` then sends only the closing
    // commit, so "the queue is empty" says nothing about whether the provider
    // has answered the audio it already has.
    let audioAwaitingCommit = 0;
    // A close before the answer loses words only when something was still
    // waiting to be committed, or when the provider was holding a partial.
    const stopIsUnconfirmed = () =>
      audioAwaitingCommit > 0 || transcriptState.partialLength() > 0;
    // Committed transcripts already received. Only a segment beyond this count
    // can be the answer to the audio this stop just sent: with `vad`, the
    // server can still deliver a commit for an utterance that ended earlier.
    let committedSegmentsAtStop = 0;
    let committedSegments = 0;
    let pendingChunks: Float32Array[] = [];
    const pendingSampleCountRef = { value: 0 };
    const transcriptState = createTranscriptAccumulator();

    const getText = () => transcriptState.text();

    const resetBuffers = () => {
      pendingChunks = [];
      pendingSampleCountRef.value = 0;
    };

    const drain = (targetCount: number) =>
      drainSamples(pendingChunks, pendingSampleCountRef, targetCount);

    const sendAudioChunk = (chunk: Float32Array, commit: boolean) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return;
      }

      try {
        const base64Audio = convertFloat32ToBase64PCM16(chunk);
        const message = JSON.stringify({
          message_type: "input_audio_chunk",
          audio_base_64: base64Audio,
          commit,
          sample_rate: sampleRate,
        });
        ws.send(message);
        sentChunkCount++;
        // Every chunk the server has to answer adds to the outstanding audio.
        // A commit flags the end of a segment; it does not mean the answer for
        // this audio has arrived.
        audioAwaitingCommit += chunk.length;
        if (sentChunkCount <= 3 || sentChunkCount % 10 === 0) {
          const durationMs = (chunk.length / sampleRate) * 1000;
          getLogger().verbose(
            `[ElevenLabs WebSocket] Sent chunk #${sentChunkCount} (${chunk.length} samples ~${durationMs.toFixed(1)} ms)`,
          );
        }
      } catch (error) {
        getLogger().error("[ElevenLabs WebSocket] Error sending chunk:", error);
      }
    };

    /**
     * Asks the server to finalize everything it has buffered.
     *
     * The documented commit is an `input_audio_chunk` carrying `commit: true`.
     * An empty `audio_base_64` with `commit: true` commits whatever audio the
     * server already holds, which is exactly what a stop needs: the tail is
     * committed even when the last chunk carrying the flag could not be sent.
     */
    const sendTerminalCommit = () => {
      try {
        ws?.send(
          JSON.stringify({
            message_type: "input_audio_chunk",
            audio_base_64: "",
            commit: true,
            sample_rate: sampleRate,
          }),
        );
      } catch (error) {
        getLogger().error(
          "[ElevenLabs WebSocket] Error sending terminal commit:",
          error,
        );
      }
    };

    const resolveChunkSize = (available: number, force: boolean) => {
      if (available >= maxSamplesPerChunk) return maxSamplesPerChunk;
      if (available < minSamplesPerChunk && !force) return 0;
      return available;
    };

    const flushPendingSamples = (force = false) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return;
      }

      if (force && pendingSampleCountRef.value === 0) {
        // A forced flush with nothing queued still sends the closing commit. It
        // carries no audio and no padding, and it is what asks the server to
        // commit whatever it is still holding as a partial.
        sendTerminalCommit();
        return;
      }

      while (
        pendingSampleCountRef.value >= minSamplesPerChunk ||
        (force && pendingSampleCountRef.value > 0)
      ) {
        const available = pendingSampleCountRef.value;
        const chunkSize = resolveChunkSize(available, force);
        if (chunkSize === 0) {
          break;
        }

        // A forced flush sends the tail as it is. Padding it up to the 20 ms
        // minimum would add audio the user never spoke, and the commit rides
        // this frame, so the padding would be part of the recording.
        const chunk = drain(chunkSize);
        if (chunk.length === 0) {
          break;
        }

        // Only the last drained frame carries the commit. Earlier frames are
        // ordinary audio and must not close the utterance early.
        const isLastChunk = force && pendingSampleCountRef.value === 0;
        sendAudioChunk(chunk, isLastChunk);

        if (isLastChunk) {
          // A closing commit behind the flagged frame, so the server commits
          // even if the flag on that frame is not honoured. Empty audio, the
          // same frame the no-audio branch above sends.
          sendTerminalCommit();
        }
      }
    };

    const writeAudioChunk = (rawChunk: Float32Array) => {
      if (isFinalized) return;
      // Queue only for a socket that is still able to receive. The test is
      // `readyState`, not `ws`: `cleanup` only nulls the socket when it is not
      // already CLOSED, so after a normal close `ws` is still the closed socket,
      // and a `!ws` guard would have changed nothing at all.
      //
      // There is no reconnect to queue for. The comment this replaces spoke of
      // "reconnecting", but nothing in this session ever opens a second socket,
      // so `flushPendingSamples` below stayed a no-op for the rest of the
      // recording while every chunk pushed into `pendingChunks` stayed there
      // too: hours of audio, retained, never sent, until `finalize` released it.
      if (
        !ws ||
        ws.readyState === WebSocket.CLOSING ||
        ws.readyState === WebSocket.CLOSED
      ) {
        return;
      }
      try {
        const typedChunk = needsResample
          ? resampleAudio(rawChunk, inputSampleRate, sampleRate)
          : rawChunk;
        // Queued unconditionally; `flushPendingSamples` is what decides whether
        // the socket can take it, and `finalize` drains what is left with
        // `force`.
        //
        // There is no "captured while connecting" case to cover here, which is
        // what this comment used to promise. `writeAudioChunk` is handed out
        // from `ws.onopen` and not before, so the socket is OPEN by the time any
        // caller can reach this; audio written during the handshake never gets
        // this far, because the base session has no stream session to forward it
        // to until then. The guard above is the one that earns its keep: a
        // socket that closed under us leaves this queue with nowhere to go.
        pendingChunks.push(typedChunk);
        pendingSampleCountRef.value += typedChunk.length;
        flushPendingSamples(false);
      } catch (error) {
        getLogger().error(
          "[ElevenLabs WebSocket] Error sending audio chunk:",
          error,
        );
      }
    };

    const cleanup = () => {
      // Detach before closing: a socket that fires `onclose` synchronously
      // inside close() re-enters cleanup and must observe null here.
      const socket = ws;
      ws = null;
      closeStreamingSocket(socket, resetBuffers, "ElevenLabs WebSocket");
    };

    const bookkeeper = createFinalizeBookkeeper({
      cleanup,
      loggerPrefix: "ElevenLabs WebSocket",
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

        getLogger().verbose(
          "[ElevenLabs WebSocket] Finalize called, isFinalized:",
          isFinalized,
          "ws state:",
          ws?.readyState,
        );
        if (isFinalized) {
          getLogger().verbose(
            "[ElevenLabs WebSocket] Already finalized, returning transcript",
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

        // Read the socket once. `cleanup` below nulls `ws`, so a second read
        // after it is always null and the branch would look like it had no
        // socket to close even when it did.
        const socketOpen = ws?.readyState === WebSocket.OPEN;
        if (!socketOpen) {
          cleanup();
          const outcome = {
            transcript: getText(),
            settlement: "not_open" as const,
          };
          bookkeeper.record(outcome);
          settleFinalize(outcome);
          return;
        }

        bookkeeper.begin({ getText, settle: settleFinalize });
        bookkeeper.armTimeout(
          FINALIZATION_BOUNDS.elevenLabsMs,
          "Timeout waiting for final transcript, length:",
        );
        committedSegmentsAtStop = committedSegments;
        flushPendingSamples(true);
        getLogger().verbose(
          "[ElevenLabs WebSocket] Total chunks sent:",
          sentChunkCount,
          "- waiting for final transcript...",
        );
        // The provider can only answer audio it has not answered yet. With no
        // outstanding audio and no partial in flight, everything spoken is
        // already in a committed transcript, and waiting out the bound would
        // report every ordinary stop as unconfirmed.
        if (!stopIsUnconfirmed()) {
          bookkeeper.complete("confirmed");
        }
      });
    };

    const settler = createStartupSettler<ElevenLabsStreamingSession>({
      signal,
      cleanup,
      resolve,
      reject,
      session: { finalize, cleanup, writeAudioChunk },
    });
    if (settler.settled) return;

    const audioFormat = `pcm_${sampleRate}`;
    // Keyterm prompting: repeated `keyterms` query parameters bias the
    // realtime model toward the user's dictionary vocabulary. Built with
    // URLSearchParams so encoding matches Deepgram's path.
    // `vad` keeps committing as the user speaks, which is what feeds the
    // realtime output. The stop path does not depend on it: the final audio
    // chunk and a closing empty commit both carry `commit: true`, so the
    // server commits the tail whether or not VAD already closed the last
    // utterance.
    const params = new URLSearchParams({
      token,
      model_id: "scribe_v2_realtime",
      audio_format: audioFormat,
      commit_strategy: COMMIT_STRATEGY,
    });
    appendQueryParamValues(params, "keyterms", keyterms);
    const wsUrl = `${ELEVENLABS_WS_URL}?${params.toString()}`;
    getLogger().verbose(
      "[ElevenLabs WebSocket] Connecting to:",
      redactQueryParamValues(wsUrl, ["token", "keyterms"]),
    );
    try {
      ws = new WebSocket(wsUrl);
    } catch (error) {
      settler.rejectStartup(error);
      return;
    }

    ws.onopen = () => {
      getLogger().verbose(
        "[ElevenLabs WebSocket] Connected, awaiting session start",
      );
    };

    type ElevenLabsMessage = {
      message_type?: string;
      type?: string;
      text?: string;
      error?: unknown;
      message?: unknown;
    };

    const getMessageType = (data: ElevenLabsMessage): string | undefined =>
      data.message_type || data.type;

    const handleCommittedTranscript = (data: ElevenLabsMessage) => {
      const committedText = data.text || "";
      committedSegments++;
      // `appendFinal` drops the partial this segment replaced and keeps a
      // partial that belongs to a later utterance, so the partial is not
      // cleared here: clearing it would drop words the server has not
      // transcribed yet, and would hide that they are still outstanding.
      transcriptState.appendFinal(committedText);
      // Outstanding audio is answered only once nothing is left over. With
      // `vad` the server can commit an earlier utterance while a later one is
      // still partial, and that segment is not the end of the recording.
      if (transcriptState.partialLength() === 0) {
        audioAwaitingCommit = 0;
      }
      getLogger().verbose(
        "[ElevenLabs WebSocket] Committed chunk appended, length:",
        committedText.length,
      );
      if (onInterimResult && committedText) {
        onInterimResult(committedText);
      }
      // A committed segment answers a segment. With `vad` the server can still
      // deliver a commit for an utterance that ended before the stop, while the
      // audio this stop sent is unanswered, so the first segment after the stop
      // is not proof that the recording finished. A commit this session waited
      // for arrives after `committedSegmentsAtStop` is set, so one new segment
      // is enough when nothing is outstanding.
      if (
        isFinalized &&
        committedSegments > committedSegmentsAtStop &&
        !stopIsUnconfirmed()
      ) {
        bookkeeper.complete("confirmed");
      }
    };

    const handleProviderError = (data: ElevenLabsMessage) => {
      getLogger().error("[ElevenLabs WebSocket] Error from server:", data);
      const error = new Error(
        describeProviderError(data, "ElevenLabs rejected the session"),
      );
      if (!settler.settled) {
        settler.rejectStartup(error);
        return;
      }
      sessionError = error;
      if (isFinalized) {
        bookkeeper.complete("socket_closed");
      } else {
        cleanup();
      }
    };

    const handleUnknownMessage = (
      messageType: string | undefined,
      data: ElevenLabsMessage,
    ) => {
      if (
        typeof messageType === "string" &&
        messageType.toLowerCase().includes("error")
      ) {
        handleProviderError(data);
      }
    };

    const handleMessageData = (data: ElevenLabsMessage) => {
      const messageType = getMessageType(data);
      getLogger().verbose(
        "[ElevenLabs WebSocket] Received message:",
        messageType,
        data,
      );

      switch (messageType) {
        case "committed_transcript":
          handleCommittedTranscript(data);
          return;
        case "partial_transcript":
          transcriptState.setPartial(data.text || "");
          return;
        case "session_started":
          getLogger().verbose("[ElevenLabs WebSocket] Session started:", data);
          flushPendingSamples(false);
          settler.resolveStartup();
          return;
        default:
          handleUnknownMessage(messageType, data);
      }
    };

    ws.onmessage = (event) => {
      try {
        handleMessageData(JSON.parse(event.data));
      } catch (error) {
        getLogger().error(
          "[ElevenLabs WebSocket] Error parsing message:",
          error,
        );
      }
    };

    attachStreamingSocketHandlers({
      socket: ws,
      settler,
      cleanup,
      loggerPrefix: "ElevenLabs WebSocket",
      earlyCloseErrorMessage: "WebSocket closed before the session started",
      onSettledClose: () => {
        // A close before the answer loses words when audio was still waiting
        // to be committed, or when the provider was holding a partial that no
        // committed transcript replaced. With neither, the words were already
        // in a committed transcript and the close costs the row nothing.
        if (isFinalized) {
          bookkeeper.complete(
            stopIsUnconfirmed() ? "socket_closed" : "confirmed",
          );
        }
      },
    });
  });
};

export class ElevenLabsTranscriptionSession extends BaseApiTranscriptionSession {
  private readonly apiKey: string;

  constructor(apiKey: string) {
    super({
      providerLabel: "ElevenLabs",
      inferenceDevice: "API • ElevenLabs (Streaming)",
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
      getLogger().verbose("[ElevenLabs] Starting streaming session...");
      const keytermsEnabled =
        getMyUserPreferences(getAppState())?.elevenLabsKeytermsEnabled ?? false;
      let keyterms: string[] = [];
      if (keytermsEnabled) {
        const { terms: computedKeyterms, warning } = buildProviderVocabulary(
          collectDictionaryEntries(getAppState()),
          ELEVENLABS_REALTIME_KEYTERMS_BUDGET,
          "ElevenLabs",
        );
        if (warning) {
          getLogger().warning(warning);
        }
        keyterms = computedKeyterms;
      }
      this.streamSession = await startElevenLabsStreaming(
        this.apiKey,
        sampleRate,
        keyterms,
        this.interimCallback ?? undefined,
        signal,
      );
      getLogger().verbose(
        "[ElevenLabs] Streaming session started successfully",
      );
    } catch (error) {
      getLogger().error("[ElevenLabs] Failed to start streaming:", error);
      throw error;
    }
  }
}
