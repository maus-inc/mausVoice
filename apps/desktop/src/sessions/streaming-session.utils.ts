import { addStartupAbortListener } from "./provider-startup.utils";
import { getLogger } from "../utils/log.utils";
import type { AudioChunkBuffer } from "./transcription-stream.utils";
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
): void => {
  if (socket && socket.readyState !== WebSocket.CLOSED) {
    try {
      socket.close();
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

export type FinalizeBookkeeper = {
  /** True while a finalize call is holding a resolver. */
  readonly pending: boolean;
  /**
   * Registers the resolver of an in-flight finalize along with the transcript
   * to report. The provider captures its text here, when the wait starts, so
   * settling reads one value instead of reaching back into session state that
   * cleanup may already have touched.
   */
  begin: (begin: {
    getText: () => string;
    settle: (outcome: FinalizationOutcome) => void;
  }) => void;
  /** Sets the "stop waiting for the final transcript" deadline. */
  armTimeout: (timeoutMs: number, timeoutMessage: string) => void;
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
   * own `confirmed`: while the first stop is still waiting, "already
   * finalized" means nothing has been confirmed yet, and after an unconfirmed
   * first stop it would erase the warning that recorded it.
   */
  settledOutcome: () => FinalizationOutcome | null;
  /**
   * The finalize that is still waiting, or `null` when none is. A stop that
   * arrives while another is in flight joins that one instead of answering on
   * its behalf: nothing has been confirmed until the provider's terminal
   * message arrives, so the second caller must wait for it too.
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

/**
 * The timeout/resolver bookkeeping shared by the providers that wait for the
 * server to flush a final transcript after being told the stream is over.
 */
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
    if (pending) {
      const current = pending;
      pending = null;
      getLogger().verbose(
        `[${loggerPrefix}] Completing finalize (${settlement}) with transcript length:`,
        current.getText().length,
      );
      cleanup();
      finished = { transcript: current.getText(), settlement };
      current.settle(finished);
    }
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
    begin: (begin) => {
      let resolveJoined: (outcome: FinalizationOutcome) => void = () => {};
      pendingOutcome = new Promise<FinalizationOutcome>((resolve) => {
        resolveJoined = resolve;
      });
      // Settling the caller also releases any stop that joined this one, so
      // both callers see the same transcript and the same settlement.
      const settleCaller = begin.settle;
      pending = {
        getText: begin.getText,
        settle: (outcome) => {
          settleCaller(outcome);
          resolveJoined(outcome);
        },
      };
    },
    armTimeout: (timeoutMs, timeoutMessage) => {
      timeout = setTimeout(() => {
        getLogger().warning(`[${loggerPrefix}] ${timeoutMessage}`, timeoutMs);
        complete("timeout");
      }, timeoutMs);
    },
    complete,
  };
};

/**
 * Streams every chunk into the provider socket's send buffer, even while the
 * socket is still connecting: `flush()` is a no-op until the socket is OPEN
 * and `onopen` drains the backlog, so speech captured during connect is not
 * lost. Chunks written after finalization are dropped.
 */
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
