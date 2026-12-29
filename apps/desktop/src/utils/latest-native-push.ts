// Serializes replaceable native preferences. A slow call is bounded so newer
// choices can proceed; if it eventually lands out of order, send the current
// choice again. Limit unresolved native calls because a timeout does not cancel
// them. The native commands behind these pushes share one process-wide delivery
// lock (`pill_preferences::with_delivery`), so a call sent past a hung one would
// only queue behind it on the Rust side. The cap keeps those from piling up, and
// the newest choice goes out as soon as a call settles. Failed or timed-out writes
// retry with bounded backoff when a slot is available; a timeout does not free the
// slot occupied by its underlying call.
// This is process-local and does not imply a native paint ack.
class PushTimeout extends Error {
  constructor(ms: number) {
    super(`native push timed out after ${ms} ms`);
  }
}

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PushTimeout(ms)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

export const createLatestNativePush = <T>(
  send: (value: T) => Promise<void>,
  report: (error: unknown) => void,
  timeoutMs = 5000,
): ((value: T) => void) => {
  type Choice = { value: T; delivered: boolean };
  const maxOutstanding = 2;
  let pending: Choice | null = null;
  // Only a redundant backoff retry may be discarded on another copy's success.
  // A pending request or stale-write repair must remain ordered independently.
  let pendingIsRetry = false;
  let desired: Choice | null = null;
  // A reply to a write started before a stale delivery cannot establish that
  // its side effect occurred afterwards. Each repair starts a fresh epoch.
  let epoch = {};
  let running = false;
  let outstanding = 0;
  let retryDelay = 500;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelRetry = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = (attempt: Choice): void => {
    // A session can have no native overlay at all. Stop retrying rather than
    // polling and logging forever, but allow a later user change to start over.
    if (
      desired !== attempt ||
      attempt.delivered ||
      pending !== null ||
      retryTimer !== null ||
      retries >= 7
    )
      return;
    retries += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (desired !== attempt || attempt.delivered) return;
      pending = desired;
      pendingIsRetry = true;
      start();
    }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30000);
  };

  const markDelivered = (attempt: Choice): void => {
    attempt.delivered = true;
    cancelRetry();
    if (pending === attempt && pendingIsRetry) {
      pending = null;
      pendingIsRetry = false;
    }
  };

  // A late rejection does not prove the write failed before delivery. Either
  // outcome may have overwritten a newer choice, so the newest choice is queued
  // into a distinct, still bounded repair cycle even if earlier retries ran out.
  const beginRepairCycle = (): void => {
    if (desired === null) return;
    desired.delivered = false;
    epoch = {};
    cancelRetry();
    retryDelay = 500;
    retries = 0;
    pending = desired;
    pendingIsRetry = false;
  };

  const start = (): void => {
    if (!running && pending !== null && outstanding < maxOutstanding) {
      running = true;
      void drain();
    }
  };

  const drain = async (): Promise<void> => {
    while (pending !== null && outstanding < maxOutstanding) {
      const attempt = pending;
      const { value } = attempt;
      const issuedAt = epoch;
      pending = null;
      pendingIsRetry = false;
      // Convert synchronous throws to rejected promises and let start() set
      // its running flag before delivery starts.
      const work = Promise.resolve().then(() => send(value));
      outstanding += 1;
      let timedOut = false;
      const settled = (succeeded: boolean) => {
        outstanding -= 1;
        if (succeeded && attempt === desired && issuedAt === epoch) {
          markDelivered(attempt);
        }
        const newerChoiceLanded =
          desired !== null && !Object.is(desired.value, value);
        if (timedOut && newerChoiceLanded) {
          beginRepairCycle();
        } else if (timedOut && !succeeded) {
          scheduleRetry(attempt);
        }
        start();
      };
      // Retain a slot until the actual work settles, not just until the
      // timeout settles its waiter. This callback also repairs a late write.
      void work.then(
        () => settled(true),
        () => settled(false),
      );
      try {
        await withTimeout(work, timeoutMs);
        if (attempt === desired && issuedAt === epoch) {
          retryDelay = 500;
          retries = 0;
        }
      } catch (error) {
        timedOut = error instanceof PushTimeout;
        scheduleRetry(attempt);
        report(error);
      }
    }
    running = false;
  };

  const request = (value: T): void => {
    cancelRetry();
    retryDelay = 500;
    retries = 0;
    epoch = {};
    desired = { value, delivered: false };
    pending = desired;
    pendingIsRetry = false;
    start();
  };
  return request;
};
