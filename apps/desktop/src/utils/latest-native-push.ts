// Serializes replaceable native preferences. A slow call is bounded so newer
// choices can proceed; if it eventually lands out of order, send the current
// choice again. Limit unresolved native calls because a timeout does not cancel
// them. This is process-local and does not imply a native paint ack.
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
  const maxOutstanding = 2;
  let pending: { value: T } | null = null;
  let desired: { value: T } | null = null;
  let running = false;
  let outstanding = 0;

  const start = (): void => {
    if (!running && pending !== null && outstanding < maxOutstanding) {
      running = true;
      void drain();
    }
  };

  const drain = async (): Promise<void> => {
    while (pending !== null && outstanding < maxOutstanding) {
      const { value } = pending;
      pending = null;
      // Convert synchronous throws to rejected promises and let start() set
      // its running flag before delivery starts.
      const work = Promise.resolve().then(() => send(value));
      outstanding += 1;
      let timedOut = false;
      const settled = () => {
        outstanding -= 1;
        if (timedOut && desired !== null && !Object.is(desired.value, value)) {
          pending = desired;
        }
        start();
      };
      // Retain a slot until the actual work settles, not just until the
      // timeout settles its waiter. This callback also repairs a late write.
      void work.then(settled, settled);
      try {
        await withTimeout(work, timeoutMs);
      } catch (error) {
        timedOut = error instanceof PushTimeout;
        report(error);
      }
    }
    running = false;
  };

  const request = (value: T): void => {
    desired = { value };
    pending = desired;
    start();
  };
  return request;
};
