import type {
  RecordingSessionOptions,
  TranscriptionSession,
} from "../types/transcription-session.types";
import { withTimeout } from "../utils/timeout.utils";

export const LIVE_PROVIDER_STARTUP_TIMEOUT_MS = 15_000;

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
