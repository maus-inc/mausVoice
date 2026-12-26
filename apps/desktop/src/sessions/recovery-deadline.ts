export type RecoveryDeadlineOutcome<T> =
  { timedOut: true } | { timedOut: false; value: T };

/**
 * Settles `operation` against a wall-clock deadline and an abort signal, and
 * reports a timeout instead of rejecting when either fires first. Callers
 * that need a staleness check before starting build the promise behind it.
 */
export const raceRecoveryDeadline = <T>(
  operation: Promise<T>,
  deadline: number,
  signal: AbortSignal,
): Promise<RecoveryDeadlineOutcome<T>> => {
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let abortHandler: (() => void) | undefined;
  return Promise.race([
    operation.then((value) => ({ timedOut: false as const, value })),
    new Promise<RecoveryDeadlineOutcome<T>>((resolve) => {
      recoveryTimer = setTimeout(
        () => resolve({ timedOut: true }),
        Math.max(0, deadline - performance.now()),
      );
    }),
    new Promise<RecoveryDeadlineOutcome<T>>((resolve) => {
      abortHandler = () => resolve({ timedOut: true });
      if (signal.aborted) abortHandler();
      else signal.addEventListener("abort", abortHandler, { once: true });
    }),
  ]).finally(() => {
    if (recoveryTimer !== undefined) clearTimeout(recoveryTimer);
    if (abortHandler) signal.removeEventListener("abort", abortHandler);
  });
};
