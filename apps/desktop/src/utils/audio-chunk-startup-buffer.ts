export type StartupAudioChunk = number[] | Float32Array;

/** One buffered chunk plus its absolute sample index in the recording. */
type PendingAudioChunk = {
  samples: Float32Array;
  offset: number;
};

export type AudioChunkStartupBuffer = {
  push: (samples: StartupAudioChunk, offset: number) => void;
  setSink: (
    sink: ((chunk: Float32Array, offset: number) => void) | null,
  ) => void;
  setSampleRate: (sampleRate: number) => void;
  replay: () => void;
  /** Replay buffered chunks in order, pausing between chunks for backpressure. */
  replayAsync: (
    sink: (chunk: Float32Array, offset: number) => Promise<void>,
    signal?: AbortSignal,
  ) => Promise<void>;
  reset: () => void;
  pendingSampleCount: () => number;
  overflowed: () => boolean;
};

export const DEFAULT_MAX_STARTUP_SECONDS = 30;
const ASSUMED_STARTUP_SAMPLE_RATE = 48_000;

export const createAudioChunkStartupBuffer = (
  onOverflow?: (droppedSamples: number) => void,
  maxStartupSeconds = DEFAULT_MAX_STARTUP_SECONDS,
  initialSampleRate = ASSUMED_STARTUP_SAMPLE_RATE,
): AudioChunkStartupBuffer => {
  let maxSamples = Math.max(
    1,
    Math.ceil(maxStartupSeconds * Math.max(initialSampleRate, 1)),
  );
  let pendingChunks: PendingAudioChunk[] = [];
  let pendingSamples = 0;
  let droppedSamples = 0;
  let sink: ((chunk: Float32Array, offset: number) => void) | null = null;
  let replaying = false;

  const reset = () => {
    pendingChunks = [];
    pendingSamples = 0;
    droppedSamples = 0;
    sink = null;
    replaying = false;
  };

  return {
    push: (samples, offset) => {
      if (samples.length === 0) return;
      const chunk: PendingAudioChunk = {
        samples: Float32Array.from(samples),
        offset,
      };
      if (sink && !replaying) {
        sink(chunk.samples, chunk.offset);
        return;
      }
      const remaining = maxSamples - pendingSamples;
      if (remaining <= 0) {
        droppedSamples += chunk.samples.length;
        onOverflow?.(chunk.samples.length);
        return;
      }
      if (chunk.samples.length > remaining) {
        chunk.samples = chunk.samples.slice(0, remaining);
        droppedSamples += samples.length - remaining;
        onOverflow?.(samples.length - remaining);
      }
      pendingChunks.push(chunk);
      pendingSamples += chunk.samples.length;
    },
    setSink: (nextSink) => {
      sink = nextSink;
    },
    setSampleRate: (sampleRate) => {
      maxSamples = Math.max(
        1,
        Math.ceil(maxStartupSeconds * Math.max(sampleRate, 1)),
      );
      if (pendingSamples <= maxSamples) return;

      let remaining = maxSamples;
      let dropped = 0;
      const trimmed: PendingAudioChunk[] = [];
      for (const chunk of pendingChunks) {
        if (remaining === 0) {
          dropped += chunk.samples.length;
          continue;
        }
        if (chunk.samples.length <= remaining) {
          trimmed.push(chunk);
          remaining -= chunk.samples.length;
        } else {
          trimmed.push({
            ...chunk,
            samples: chunk.samples.slice(0, remaining),
          });
          dropped += chunk.samples.length - remaining;
          remaining = 0;
        }
      }
      pendingChunks = trimmed;
      pendingSamples = maxSamples - remaining;
      droppedSamples += dropped;
      onOverflow?.(dropped);
    },
    replay: () => {
      if (!sink) return;
      replaying = true;
      try {
        const chunks = pendingChunks;
        pendingChunks = [];
        pendingSamples = 0;
        for (const chunk of chunks) sink(chunk.samples, chunk.offset);
      } finally {
        replaying = false;
      }
    },
    replayAsync: async (drain, signal) => {
      if (!sink) return;
      replaying = true;
      const throwIfAborted = () => {
        if (signal?.aborted) {
          throw signal.reason ?? new Error("Startup audio replay was aborted.");
        }
      };
      const drainOrAbort = (
        chunk: Float32Array,
        offset: number,
      ): Promise<void> => {
        throwIfAborted();
        if (!signal) return drain(chunk, offset);
        return new Promise<void>((resolve, reject) => {
          let settled = false;
          const settle = <T>(callback: (value: T) => void, value: T): void => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            callback(value);
          };
          const onAbort = () =>
            settle(
              reject,
              signal.reason ?? new Error("Startup audio replay was aborted."),
            );
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) {
            onAbort();
            return;
          }

          let drainPromise: Promise<void>;
          try {
            drainPromise = drain(chunk, offset);
          } catch (error) {
            settle(reject, error);
            return;
          }
          drainPromise.then(
            () => settle(resolve, undefined),
            (error: unknown) => settle(reject, error),
          );
        });
      };
      try {
        while (pendingChunks.length > 0) {
          throwIfAborted();
          const chunks = pendingChunks;
          pendingChunks = [];
          pendingSamples = 0;
          for (const chunk of chunks) {
            await drainOrAbort(chunk.samples, chunk.offset);
          }
        }
      } finally {
        replaying = false;
      }
    },
    reset,
    pendingSampleCount: () => pendingSamples,
    overflowed: () => droppedSamples > 0,
  };
};
