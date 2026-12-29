import type {
  RecordingSessionOptions,
  TranscriptionSession,
} from "../types/transcription-session.types";
import { withTimeout } from "../utils/timeout.utils";

export const LIVE_PROVIDER_STARTUP_TIMEOUT_MS = 15_000;
export const MAX_LIVE_PROVIDER_STARTUP_TIMEOUT_MS = 80_000;

const boundedInteger = (
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, Math.floor(value)))
    : fallback;

/**
 * Give configurable custom sockets enough time for their bounded connection,
 * initialization, readiness, token, and retry phases without letting startup
 * exceed the stop path's outer deadline.
 */
export const getLiveProviderStartupTimeoutMs = (
  options?: RecordingSessionOptions,
): number => {
  const config = options?.transcriptionPrefsSnapshot?.customStreamingConfig;
  if (!config) return LIVE_PROVIDER_STARTUP_TIMEOUT_MS;
  if (config.protocol === "openai-realtime") {
    const connectionTimeoutMs = boundedInteger(
      config.connectionTimeoutMs,
      LIVE_PROVIDER_STARTUP_TIMEOUT_MS,
      1_000,
      60_000,
    );
    // Connection timeout governs only socket establishment. Realtime startup
    // also waits for session.updated, so preserve a separate readiness window
    // rather than treating the connection budget as the whole startup budget.
    return Math.min(
      MAX_LIVE_PROVIDER_STARTUP_TIMEOUT_MS,
      connectionTimeoutMs + LIVE_PROVIDER_STARTUP_TIMEOUT_MS,
    );
  }

  const connectionTimeoutMs = boundedInteger(
    config.connectionTimeoutMs,
    LIVE_PROVIDER_STARTUP_TIMEOUT_MS,
    1_000,
    60_000,
  );
  const retryCount = boundedInteger(config.reconnect?.maxAttempts, 0, 0, 5);
  const retryDelayMs = boundedInteger(
    config.reconnect?.delayMs,
    500,
    100,
    10_000,
  );
  const phasesPerAttempt =
    2 + Number(Boolean(config.transcriptMapping?.readyEventValue));
  const tokenTimeoutMs =
    config.auth?.type === "temporary-token"
      ? boundedInteger(
          config.auth.timeoutMs,
          LIVE_PROVIDER_STARTUP_TIMEOUT_MS,
          1_000,
          60_000,
        )
      : 0;
  const attempts = retryCount + 1;
  const attemptBudgetMs =
    attempts * (phasesPerAttempt * connectionTimeoutMs + tokenTimeoutMs) +
    (retryDelayMs * retryCount * attempts) / 2;

  return Math.min(MAX_LIVE_PROVIDER_STARTUP_TIMEOUT_MS, attemptBudgetMs);
};

export const getStartupAbortReason = (signal?: AbortSignal): unknown =>
  signal?.reason ?? new DOMException("The operation was aborted", "AbortError");

export const addStartupAbortListener = (
  signal: AbortSignal | undefined,
  onAbort: (reason: unknown) => void,
): (() => void) => {
  if (!signal) return () => undefined;

  let listening = true;
  const handleAbort = () => {
    if (!listening) return;
    onAbort(getStartupAbortReason(signal));
  };

  if (signal.aborted) {
    handleAbort();
    return () => {
      listening = false;
    };
  }

  signal.addEventListener("abort", handleAbort, { once: true });
  return () => {
    listening = false;
    signal.removeEventListener("abort", handleAbort);
  };
};

export const startLiveProviderSession = async ({
  session,
  sampleRate,
  controller,
  options,
  timeoutMs = LIVE_PROVIDER_STARTUP_TIMEOUT_MS,
}: {
  session: TranscriptionSession;
  sampleRate: number;
  controller: AbortController;
  options?: RecordingSessionOptions;
  timeoutMs?: number;
}): Promise<void> => {
  const { signal } = controller;
  if (signal.aborted) throw getStartupAbortReason(signal);

  let removeAbortListener: () => void = () => undefined;
  const canceled = new Promise<never>((_, reject) => {
    removeAbortListener = addStartupAbortListener(signal, reject);
  });
  if (signal.aborted) {
    removeAbortListener();
    return canceled;
  }

  try {
    await withTimeout(
      Promise.race([
        options
          ? session.onRecordingStart(sampleRate, signal, options)
          : session.onRecordingStart(sampleRate, signal),
        canceled,
      ]),
      timeoutMs,
      "Live transcription provider startup",
      () =>
        controller.abort(
          new DOMException("Provider startup timed out", "TimeoutError"),
        ),
    );
  } finally {
    removeAbortListener();
  }
};
