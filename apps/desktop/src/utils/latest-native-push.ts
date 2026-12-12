// Serializes replaceable native preferences. A slow call is bounded so newer
// choices can proceed; if it eventually lands out of order, send the current
// choice again. This is process-local and does not imply a native paint ack.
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
  let pending: { value: T } | null = null;
  let desired: { value: T } | null = null;
  let running = false;

  const drain = async (): Promise<void> => {
    while (pending !== null) {
      const { value } = pending;
      pending = null;
      // Convert synchronous throws to rejected promises and let request() set
      // its running flag before delivery starts.
      const work = Promise.resolve().then(() => send(value));
      try {
        await withTimeout(work, timeoutMs);
      } catch (error) {
        report(error);
        if (error instanceof PushTimeout) {
          const repair = () => {
            if (desired !== null && !Object.is(desired.value, value)) {
              request(desired.value);
            }
          };
          void work.then(repair, repair);
        }
      }
    }
    running = false;
  };

  const request = (value: T): void => {
    desired = { value };
    pending = { value };
    if (!running) {
      running = true;
      void drain();
    }
  };
  return request;
};
