/**
 * Live handles for the voice activation worker.
 *
 * These are operations, not renderable state: a sidecar lease that must be
 * released exactly once, the URL the worker was started with, the restart
 * queue, and the start already in flight. They live in the app store so there
 * is one owner and one place to look, instead of private module variables in
 * the actions file that a second caller can overwrite.
 *
 * The slice is not persisted, and its non-null values are live handles, so do
 * not deep-clone the state while an operation is active. Every field starts
 * `null` so the initial state stays a plain, cloneable snapshot.
 */
export type VoiceActivationRuntimeState = {
  /** Releases the sidecar pin held while the worker runs. */
  leaseRelease: (() => void) | null;
  /** The sidecar URL the running worker was started with. */
  sidecarUrl: string | null;
  /** Serialises restarts so the last queued edit arms the newest phrases. */
  restartChain: Promise<void> | null;
  /** Shares a start already in flight so two callers cannot each take a lease. */
  startInFlight: Promise<boolean> | null;
};

export const INITIAL_VOICE_ACTIVATION_RUNTIME_STATE: VoiceActivationRuntimeState =
  {
    leaseRelease: null,
    sidecarUrl: null,
    restartChain: null,
    startInFlight: null,
  };
