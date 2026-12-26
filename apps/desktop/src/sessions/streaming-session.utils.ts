import { addStartupAbortListener } from "./provider-startup.utils";
import { getLogger } from "../utils/log.utils";
import {
  createAudioChunkBuffer,
  type AudioChunkBuffer,
} from "./transcription-stream.utils";

type FramedAudioBuffer = AudioChunkBuffer & { sentChunkCount: () => number };
import { withPartialTranscript } from "./base-api-transcription-session";
import type { FinalizationSettlement } from "./finalization-contract";

/** Returns a safe, user-facing provider error detail without coercing objects. */
export const describeProviderError = (
  data: { error?: unknown; message?: unknown },
  fallback: string,
): string => {
  for (const candidate of [data.error, data.message]) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return fallback;
};

/**
 * Shared machinery for the live-provider WebSocket sessions (Deepgram,
 * AssemblyAI, ElevenLabs). Each provider's message protocol differs, but
 * socket teardown, startup settlement, finalize bookkeeping, and the buffered
 * chunk writer are identical shape; keeping them here is what stops the three
 * session files from drifting into near-copies of each other.
 */

/**
 * Tears down a provider socket: tolerates an already-CLOSED socket, logs and
 * recovers when `close()` throws, and always resets the audio buffer so queued
 * samples release their memory.
 *
 * Callers must detach their own socket reference BEFORE calling this
 * (`const socket = ws; ws = null; closeStreamingSocket(socket, ...)`): a fake
 * or browser socket may fire `onclose` synchronously inside `close()`, and the
 * session's `onclose` handler cleans up again, which must observe the detached
 * reference instead of closing the socket a second time.
 */
export const closeStreamingSocket = (
  socket: WebSocket | null,
  resetBuffers: () => void,
  loggerPrefix: string,
  cancelPendingWrites = false,
): void => {
  if (socket && socket.readyState !== WebSocket.CLOSED) {
    try {
      const cancel = (socket as WebSocket & { cancel?: () => void }).cancel;
      if (cancelPendingWrites && cancel) cancel();
      else socket.close();
    } catch (error) {
      getLogger().warning(
        `[${loggerPrefix}] Failed to close the WebSocket: ${error}`,
      );
    }
  }
  resetBuffers();
};

export type StartupSettler = {
  /** True once startup has resolved or rejected; later callbacks cannot unsettle it. */
  readonly settled: boolean;
  /** Rejects startup after cleanup; a no-op once settled. */
  rejectStartup: (reason: unknown) => void;
  /** Resolves startup with the session; a no-op once settled. */
  resolveStartup: () => void;
};

/**
 * The resolve/reject pair a provider socket settles exactly once, mirrored off
 * the surrounding Promise executor. An already-aborted signal rejects
 * synchronously (matching `addStartupAbortListener`), so callers must check
 * `settler.settled` before opening the socket.
 */
export const createStartupSettler = <T>(options: {
  signal: AbortSignal | undefined;
  cleanup: () => void;
  resolve: (session: T) => void;
  reject: (reason?: unknown) => void;
  session: T;
}): StartupSettler => {
  let settled = false;
  // No-op initial value: an already-aborted signal rejects synchronously
  // inside addStartupAbortListener, before the remover exists.
  let removeAbortListener: () => void = () => undefined;

  const rejectStartup = (reason: unknown) => {
    if (settled) return;
    settled = true;
    removeAbortListener();
    options.cleanup();
    options.reject(reason);
  };
  const resolveStartup = () => {
    if (settled) return;
    settled = true;
    removeAbortListener();
    options.resolve(options.session);
  };

  removeAbortListener = addStartupAbortListener(options.signal, rejectStartup);

  return {
    get settled() {
      return settled;
    },
    rejectStartup,
    resolveStartup,
  };
};

/**
 * Wires the protocol-independent socket handlers: a socket error or a close
 * before startup settles rejects startup; afterwards they only clean up, plus
 * any provider-specific settled-close work (Deepgram settles a pending
 * finalize there).
 */
export const attachStreamingSocketHandlers = (options: {
  socket: WebSocket;
  settler: StartupSettler;
  cleanup: () => void;
  loggerPrefix: string;
  earlyCloseErrorMessage: string;
  closeLogLevel?: "info" | "verbose";
  onSettledClose?: () => void;
}): void => {
  const {
    socket,
    settler,
    cleanup,
    loggerPrefix,
    earlyCloseErrorMessage,
    closeLogLevel = "verbose",
    onSettledClose,
  } = options;

  socket.onerror = (error) => {
    getLogger().error(`[${loggerPrefix}] WebSocket error:`, error);
    if (!settler.settled) {
      settler.rejectStartup(new Error("WebSocket connection failed"));
    } else {
      cleanup();
    }
  };

  socket.onclose = (event) => {
    const closeLog = {
      code: event.code,
      reason: event.reason,
    };
    if (closeLogLevel === "info") {
      getLogger().info(`[${loggerPrefix}] WebSocket closed:`, closeLog);
    } else {
      getLogger().verbose(`[${loggerPrefix}] WebSocket closed:`, closeLog);
    }
    if (!settler.settled) {
      settler.rejectStartup(new Error(earlyCloseErrorMessage));
      return;
    }
    onSettledClose?.();
    cleanup();
  };
};

/**
 * The confirmation seam every finalize path reports through, including the ones
 * that are not WebSocket sessions (Azure). Returning the settlement is what lets
 * the caller attach a warning when the provider never confirmed the end of the
 * recording.
 */
export type FinalizationOutcome = {
  transcript: string;
  settlement: FinalizationSettlement;
};

/** The two moves a provider's stop body makes after the shared prologue. */
export type StreamStop = {
  /**
   * Answers the caller with `settlement` and the text the recording has now.
   * The settlement is recorded, so a later stop reports it instead of claiming
   * confirmation.
   */
  readonly answer: (settlement: FinalizationSettlement) => void;
  /**
   * Opens the wait for the provider's terminal message, bounded by
   * `timeoutMs`, and answers the caller from it.
   */
  readonly armTimeout: (timeoutMs: number, timeoutMessage: string) => void;
};

/**
 * The stop every streaming provider shares, from the first check for a
 * repeated call to the moment its terminal message settles the call. The
 * provider supplies only what is its own: how to mark the session finalized
 * and flush what it still holds, and what to send on the wire.
 *
 * A stop that arrives while another is in flight, or after one has answered,
 * never reaches `send`: it reports what the earlier stop proved. While the
 * first stop is waiting nothing has been confirmed, and after an unconfirmed
 * first stop a fresh `confirmed` would erase the warning that recorded it.
 */
const runStreamStop = (options: {
  bookkeeper: FinalizeBookkeeper;
  loggerPrefix: string;
  isFinalized: () => boolean;
  markFinalized: () => void;
  /** Reads the socket field, which the runtime checks before sending. */
  readSocket: () => WebSocket | null;
  /** Whether that socket can still carry frames. */
  isSocketOpen: () => boolean;
  /** Releases the socket and the buffers the session built over it. */
  cleanup: () => void;
  getText: () => string;
  readSessionError: () => Error | null;
  send: (stop: StreamStop, socket: WebSocket) => void;
}): Promise<FinalizationOutcome> => {
  const {
    bookkeeper,
    loggerPrefix,
    isFinalized,
    markFinalized,
    isSocketOpen,
    cleanup,
    getText,
    readSessionError,
    readSocket,
    send,
  } = options;

  return new Promise<FinalizationOutcome>((resolve, reject) => {
    // The error is read when the stop answers, not when it opens: the provider
    // can reject the session while the stop is already waiting for its
    // terminal message.
    const finish = (outcome: FinalizationOutcome) => {
      const error = readSessionError();
      if (error) {
        reject(withPartialTranscript(error, outcome.transcript));
        return;
      }
      resolve(outcome);
    };

    getLogger().verbose(
      `[${loggerPrefix}] Finalize called, isFinalized:`,
      isFinalized(),
    );

    if (isFinalized()) {
      getLogger().verbose(
        `[${loggerPrefix}] Already finalized, returning transcript`,
      );
      const joined = bookkeeper.pendingOutcome();
      if (joined) {
        void joined.then(finish);
        return;
      }
      resolve(
        bookkeeper.settledOutcome() ?? {
          transcript: getText(),
          settlement: "confirmed",
        },
      );
      return;
    }

    markFinalized();

    const answer = (settlement: FinalizationSettlement) => {
      const outcome = { transcript: getText(), settlement };
      bookkeeper.record(outcome);
      finish(outcome);
    };

    // A stop with no open socket is answered here rather than in every
    // provider's send body: nothing can reach the server, so the tail of the
    // recording is lost and that is reported as `not_open`, not as a
    // confirmation nobody gave. Cleanup still runs, so a socket left in
    // CONNECTING or CLOSING is closed and the buffers are released.
    const socket = readSocket();
    if (!socket || !isSocketOpen()) {
      cleanup();
      answer("not_open");
      return;
    }
    send(
      {
        answer,
        armTimeout: (timeoutMs, timeoutMessage) =>
          void bookkeeper
            .begin({ getText, timeoutMs, timeoutMessage })
            .then(finish),
      },
      socket,
    );
  });
};

/** What a streaming session supplies to `createStreamSessionRuntime`. */
export type StreamSessionRuntimeOptions = {
  loggerPrefix: string;
  /** True once a stop has begun; writes after it are dropped. */
  isFinalized: () => boolean;
  /** Sets that flag when the stop begins. */
  markFinalized: () => void;
  /** Reads the error that turned the session into a failure, if any. */
  readSessionError: () => Error | null;
  /** Reads the socket field, which cleanup replaces with null. */
  readSocket: () => WebSocket | null;
  /** Clears the socket field. */
  clearSocket: () => void;
  /** Reads the accumulated transcript. */
  readText: () => string;
  /**
   * Releases state the session buffers itself, when it does not use the shared
   * audio framing. The shared buffer is reset by the runtime; a provider that
   * keeps its own queue passes its own reset here.
   */
  resetOwnBuffers?: () => void;
  /**
   * The chunk framing, when the session buffers audio through the shared one.
   * The runtime builds it over the same socket reader, so both the framing and
   * the flush at stop happen in one place instead of once per provider. `log`
   * is the level the chunk count is reported at, the one thing they differed
   * on.
   */
  audio?: {
    sampleRate: number;
    minChunkDurationMs: number;
    maxChunkDurationMs: number;
    log: "info" | "verbose";
  };
  /** The provider's own end of the stop. */
  send: (stop: StreamStop, socket: WebSocket) => void;
};

/**
 * The stop machinery every streaming session wires the same way: cleanup that
 * detaches the socket before closing it, the bookkeeper that settles a stop
 * once, and the stop itself. A provider supplies only what is its own.
 */
export const createStreamSessionRuntime = (
  options: StreamSessionRuntimeOptions,
): {
  getText: () => string;
  cleanup: () => void;
  finalize: () => Promise<FinalizationOutcome>;
  /** The socket handlers settle the stop through this. */
  bookkeeper: FinalizeBookkeeper;
  /** The shared audio framing, when `audio` was supplied. */
  buffer: FramedAudioBuffer | null;
} => {
  const {
    loggerPrefix,
    isFinalized,
    readSessionError,
    readSocket,
    clearSocket,
    readText,
    resetOwnBuffers,
    markFinalized,
    audio,
    send,
  } = options;

  const buffer = audio
    ? createAudioChunkBuffer(readSocket, { ...audio, loggerPrefix })
    : null;

  // Detach before closing: a socket that fires `onclose` synchronously inside
  // close() re-enters cleanup and must observe a null socket here. The buffer
  // this runtime built is released with it, so a provider never has to hold a
  // reference back into the runtime.
  const cleanup = () => {
    const socket = readSocket();
    clearSocket();
    closeStreamingSocket(
      socket,
      () => {
        buffer?.reset();
        resetOwnBuffers?.();
      },
      loggerPrefix,
      !isFinalized(),
    );
  };

  const getText = () => readText();
  const bookkeeper = createFinalizeBookkeeper({ cleanup, loggerPrefix });
  const isSocketOpen = () => {
    const socket = readSocket();
    return socket !== null && socket.readyState === WebSocket.OPEN;
  };
  // Every session marks itself finalized and flushes its tail in the same
  // order, so the runtime does it and the provider passes only the flush.
  // The flush runs before the caller checks the socket because a flush is a
  // no-op unless the socket is open: it only has anything to send when the last
  // write could not, and it reads `readyState` itself. Doing it first therefore
  // costs nothing when the socket has gone, and sends the tail here rather than
  // leaving the provider to remember it once the check has passed.
  const markStop = () => {
    markFinalized();
    if (!buffer) return;
    buffer.flush(true);
    getLogger()[audio?.log ?? "verbose"](
      `[${loggerPrefix}] Total chunks sent:`,
      buffer.sentChunkCount(),
    );
  };

  return {
    getText,
    cleanup,
    bookkeeper,
    buffer,
    finalize: () =>
      runStreamStop({
        bookkeeper,
        loggerPrefix,
        isFinalized,
        markFinalized: markStop,
        isSocketOpen,
        cleanup,
        readSocket,
        getText,
        readSessionError,
        send,
      }),
  };
};

/**
 * The timeout/resolver bookkeeping shared by the providers that wait for the
 * server to flush a final transcript after being told the stream is over.
 */
export type FinalizeBookkeeper = {
  /** True while a finalize call is holding a resolver. */
  readonly pending: boolean;
  /**
   * Registers the stop's resolver with its transcript reader and arms the
   * bound for the provider's terminal message. Returns the stop's promise.
   */
  begin: (options: {
    getText: () => string;
    timeoutMs: number;
    timeoutMessage: string;
  }) => Promise<FinalizationOutcome>;
  /**
   * Settles the pending finalize (if any) with `settlement`: clears the
   * timeout, cleans up the socket, and resolves with the accumulated
   * transcript. A second call is a no-op, so a terminal message followed by a
   * socket close cannot settle the same finalize twice.
   */
  complete: (settlement: FinalizationSettlement) => void;
  /**
   * The transcript and settlement of the finalize that already finished, or
   * `null` while none has. A second stop reports this instead of claiming its
   * own `confirmed`: while the first stop is still waiting nothing has been
   * confirmed yet, and after an unconfirmed first stop it would erase the
   * warning that recorded it.
   */
  settledOutcome: () => FinalizationOutcome | null;
  /**
   * The finalize that is still waiting, or `null` when none is. A stop that
   * arrives while another is in flight joins that one instead of answering on
   * its behalf.
   */
  pendingOutcome: () => Promise<FinalizationOutcome> | null;
  /**
   * Records the outcome of a stop that failed before it started waiting, for
   * example a stream that is already gone. Nothing is in flight to release,
   * but a later stop must still report this settlement instead of claiming the
   * recording was confirmed.
   */
  record: (outcome: FinalizationOutcome) => void;
};

export const createFinalizeBookkeeper = (options: {
  cleanup: () => void;
  loggerPrefix: string;
}): FinalizeBookkeeper => {
  const { cleanup, loggerPrefix } = options;
  let pending: {
    getText: () => string;
    settle: (outcome: FinalizationOutcome) => void;
  } | null = null;
  let pendingOutcome: Promise<FinalizationOutcome> | null = null;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let finished: FinalizationOutcome | null = null;

  const complete = (settlement: FinalizationSettlement) => {
    if (timeout) {
      clearTimeout(timeout);
      timeout = null;
    }
    pendingOutcome = null;
    if (!pending) return;
    const current = pending;
    pending = null;
    getLogger().verbose(
      `[${loggerPrefix}] Completing finalize (${settlement}) with transcript length:`,
      current.getText().length,
    );
    cleanup();
    finished = { transcript: current.getText(), settlement };
    current.settle(finished);
  };

  return {
    get pending() {
      return pending !== null;
    },
    settledOutcome: () => finished,
    pendingOutcome: () => pendingOutcome,
    record: (outcome) => {
      finished = outcome;
    },
    begin: ({ getText, timeoutMs, timeoutMessage }) => {
      let resolveJoined: (outcome: FinalizationOutcome) => void = () => {};
      pendingOutcome = new Promise<FinalizationOutcome>((resolve) => {
        resolveJoined = resolve;
      });
      // Settling the stop also releases any stop that joined it, so both
      // callers see the same transcript and the same settlement.
      const stop = new Promise<FinalizationOutcome>((resolve) => {
        pending = {
          getText,
          settle: (outcome) => {
            resolve(outcome);
            resolveJoined(outcome);
          },
        };
      });
      timeout = setTimeout(() => {
        // The value logged last is the wait that expired, so the message has
        // to say what it is. Ending the line with "length:" made an empty
        // transcript look like 15000 characters.
        getLogger().warning(
          `[${loggerPrefix}] ${timeoutMessage} transcript length:`,
          getText().length,
          `(waited ${timeoutMs}ms)`,
        );
        complete("timeout");
      }, timeoutMs);
      return stop;
    },
    complete,
  };
};

export const createBufferedChunkWriter = (options: {
  buffer: AudioChunkBuffer;
  isFinalized: () => boolean;
  loggerPrefix: string;
}): ((chunk: Float32Array) => void) => {
  const { buffer, isFinalized, loggerPrefix } = options;
  return (chunk) => {
    if (isFinalized()) return;
    try {
      buffer.push(chunk);
      buffer.flush(false);
    } catch (error) {
      getLogger().error(`[${loggerPrefix}] Error sending audio chunk:`, error);
    }
  };
};

export const MAX_TRANSCRIPT_CHARACTERS = 200_000;

export const MAX_SOCKET_BUFFERED_BYTES = 512 * 1_024;

export const MAX_SOCKET_MESSAGE_BYTES = 256 * 1_024;

export const maxAudioBufferSamples = (sampleRate: number): number =>
  sampleRate * 5;
