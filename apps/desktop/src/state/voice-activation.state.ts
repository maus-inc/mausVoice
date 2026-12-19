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
/** A disable that did not confirm what it promised the user. */
export type DisableFailure = "stop-failed" | "save-failed";

export type VoiceActivationRuntimeState = {
  /** Releases the sidecar pin held while the worker runs. */
  leaseRelease: (() => void) | null;
  /** The sidecar URL the running worker was started with. */
  sidecarUrl: string | null;
  /** Serialises restarts so the last queued edit arms the newest phrases. */
  restartChain: Promise<void> | null;
  /** Shares a start already in flight so two callers cannot each take a lease. */
  startInFlight: Promise<boolean> | null;
  /**
   * A disable whose stop did not confirm, so the microphone may still be
   * listening, or whose preference write failed after the stop. Kept here
   * rather than in the settings panel so the warning and its retry survive
   * leaving and reopening Settings. Cleared when a stop confirms.
   */
  disableFailure: DisableFailure | null;
};

export const INITIAL_VOICE_ACTIVATION_RUNTIME_STATE: VoiceActivationRuntimeState =
  {
    leaseRelease: null,
    sidecarUrl: null,
    restartChain: null,
    startInFlight: null,
    disableFailure: null,
  };
