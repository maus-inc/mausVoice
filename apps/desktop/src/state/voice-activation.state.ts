import type { LocalSidecarDownloadSnapshot } from "../sidecars/local-transcription.sidecar";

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

/**
 * Where the activation model download is, as the card should report it.
 *
 * `verifying` is the window between the last byte arriving and the sidecar
 * confirming the file is valid, which is distinct from `ready`. `ready` means
 * downloaded and validated, not that the worker is listening: runtime
 * readiness is the worker status, which the status chip reports separately.
 */
export type VoiceActivationModelPhase =
  | "idle"
  | "downloading"
  | "paused"
  | "verifying"
  | "ready"
  | "failed"
  | "cancel-failed"
  | "cancelled";

/** Phases where the transfer is in flight and its Cancel button is mounted. */
export const TRANSFER_RUNNING_PHASES: ReadonlySet<VoiceActivationModelPhase> =
  new Set(["downloading", "verifying", "cancel-failed"]);
/** Phases where the transfer stopped and its Cancel button has unmounted. */
export const TRANSFER_STOPPED_PHASES: ReadonlySet<VoiceActivationModelPhase> =
  new Set(["paused", "failed", "cancelled", "ready"]);
/**
 * Phases whose card already tells the person why the transfer stopped or why a
 * cancel did not take. `ready` is absent on purpose: the card closes on it, so
 * a failure that lands after the bytes arrived has no message of its own.
 */
export const TRANSFER_REPORTED_PHASES: ReadonlySet<VoiceActivationModelPhase> =
  new Set(["paused", "failed", "cancelled", "cancel-failed"]);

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
  /**
   * Where the activation model transfer stands. Kept in the store, not the
   * settings panel, so navigating away and back shows the same transfer
   * instead of losing it. Unlike the worker handles above, these download
   * fields are plain snapshots that clone, and the sidecar owns the live job.
   */
  modelPhase: VoiceActivationModelPhase;
  /** The live transfer snapshot while one is active, for real progress. */
  modelDownload: LocalSidecarDownloadSnapshot | null;
  /**
   * Why the last download failed, as user-facing text. The action localises it
   * and logs the raw sidecar detail, so this never carries a host, a path or a
   * backend message the person cannot read.
   */
  modelError: string | null;
  /**
   * Identifies the current model transfer. A transfer that was cancelled, or
   * that a newer retry replaced, must not write its outcome over the state that
   * superseded it. Kept here with the rest of the transfer state so the
   * ownership token has one owner.
   */
  modelTransferGeneration: number;
};

export const INITIAL_VOICE_ACTIVATION_RUNTIME_STATE: VoiceActivationRuntimeState =
  {
    leaseRelease: null,
    sidecarUrl: null,
    restartChain: null,
    startInFlight: null,
    disableFailure: null,
    modelPhase: "idle",
    modelDownload: null,
    modelError: null,
    modelTransferGeneration: 0,
  };
