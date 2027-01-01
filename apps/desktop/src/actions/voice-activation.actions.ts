import type { VoiceActivationSensitivity } from "@maus-inc/types";

import { getIntl } from "../i18n";
import { getVoiceActivationRepo } from "../repos";
import type {
  RecordedVoiceSample,
  VoiceActivationTestResult,
} from "../repos/voice-activation.repo";
import { TRANSFER_RUNNING_PHASES } from "../state/voice-activation.state";
import type {
  DisableFailure,
  VoiceActivationModelPhase,
  VoiceActivationRuntimeState,
} from "../state/voice-activation.state";
import { getAppState, setAppState } from "../store";
import { getLocalTranscriptionSidecarManager } from "../sidecars";
import type {
  LocalSidecarDownloadSnapshot,
  LocalSidecarModelStatus,
} from "../sidecars/local-transcription.sidecar";
import type { LocalWhisperModel } from "../utils/local-transcription.utils";
import { getLogger } from "../utils/log.utils";
import {
  cancelVoiceSampleDelete,
  type PendingVoiceSampleDelete,
  scheduleVoiceSampleDelete,
} from "../utils/pending-voice-sample-delete";
import {
  getMyUserPreferences,
  loadMyEffectiveDictationLanguage,
} from "../utils/user.utils";
import {
  capVoiceActivationSamples,
  DEFAULT_VOICE_ACTIVATION_START_PHRASE,
  DEFAULT_VOICE_ACTIVATION_STOP_PHRASE,
  effectiveVoiceActivationStartPhrase,
  effectiveVoiceActivationStopPhrase,
  MAX_VOICE_ACTIVATION_SAMPLES,
  parseVoiceActivationSamples,
  replaceVoiceActivationSampleInList,
  serializeVoiceActivationSamples,
  validateVoiceActivationPhrases,
  type VoiceActivationSample,
  type VoiceActivationSampleKind,
} from "../utils/voice-activation.utils";
import { updateUserPreferences } from "./user-actions-core";
import { runToast, showToast } from "./toast.actions";

export type { RecordedVoiceSample, VoiceActivationTestResult };

/**
 * The model that supplies both recognition and token timestamps. SenseVoice is
 * multilingual, fast, and reports per-token timing, which the phrase boundary
 * uses instead of a proportional estimate.
 */
const VOICE_ACTIVATION_MODEL: LocalWhisperModel = "sense-voice";

const saveError = (): string =>
  getIntl().formatMessage({
    defaultMessage:
      "Failed to save voice activation settings. Please try again.",
  });

const voiceActivationPreferences = () => getMyUserPreferences(getAppState());

const isVoiceActivationEnabled = (): boolean =>
  voiceActivationPreferences()?.voiceActivationEnabled === true;

/**
 * The worker handles, read straight from the store so there is one owner for the
 * sidecar lease, the URL the worker runs against, the restart queue and the
 * start already in flight.
 */
const runtimeState = (): VoiceActivationRuntimeState =>
  getAppState().voiceActivationRuntime;

const nextModelTransferGeneration = (): number =>
  runtimeState().modelTransferGeneration + 1;

const updateRuntimeState = (
  patch: Partial<VoiceActivationRuntimeState>,
): void => {
  setAppState((state) => ({
    voiceActivationRuntime: { ...state.voiceActivationRuntime, ...patch },
  }));
};

const beginModelTransfer = (): number => {
  const generation = nextModelTransferGeneration();
  updateRuntimeState({ modelTransferGeneration: generation });
  return generation;
};

const supersedeModelTransfer = (): void => {
  updateRuntimeState({
    modelTransferGeneration: nextModelTransferGeneration(),
  });
};

const modelTransferWrites = (generation: number): boolean =>
  generation === runtimeState().modelTransferGeneration;

/**
 * Clears a terminal phase left by an earlier attempt, so the next attempt's
 * failure is reported instead of being hidden behind the old message.
 */
export const clearVoiceActivationModelOutcome = (): void => {
  const phase = runtimeState().modelPhase;
  if (phase === "cancelled" || phase === "paused" || phase === "failed") {
    updateRuntimeState({
      modelPhase: "idle",
      modelDownload: null,
      modelError: null,
    });
  }
};

/**
 * Pins the sidecar for as long as the worker runs, so a long silence cannot let
 * the idle dispose kill the process the worker posts segments to. A lease
 * already held is reused, and only the coalesced start calls this, so the check
 * and the set cannot interleave with another acquire.
 */
const acquireActivationLease = async (): Promise<void> => {
  if (runtimeState().leaseRelease) return;
  const release =
    await getLocalTranscriptionSidecarManager().acquireActivationLease();
  updateRuntimeState({ leaseRelease: release });
};

/**
 * Removes the lease from the slot and hands it to the caller. The slot is
 * cleared first, so the handle never looks live after a release that throws, and
 * a start that lands while an owner still holds this handle acquires a pin of
 * its own instead of inheriting this one.
 */
const takeActivationLease = (): (() => void) | null => {
  const release = runtimeState().leaseRelease;
  if (!release) return null;
  updateRuntimeState({ leaseRelease: null });
  return release;
};

const releaseActivationLease = (): void => {
  takeActivationLease()?.();
};

export const stopVoiceActivation = async (): Promise<void> => {
  // The lease is held until native teardown confirms, because a rejected stop
  // can leave the worker armed and releasing first would let the idle sweeper
  // dispose the sidecar it is still posting to. Taking it out of the slot is
  // what keeps a start that lands during the stop from inheriting it.
  const release = takeActivationLease();
  try {
    await getVoiceActivationRepo().stop();
  } catch (error) {
    // The pin outlives the failure. Hand it back when nothing replaced it, and
    // release it when a start that landed during the failed stop holds a pin of
    // its own, so neither path leaks a pin on a sidecar that is still running.
    if (release) {
      if (runtimeState().leaseRelease) release();
      else updateRuntimeState({ leaseRelease: release });
    }
    throw error;
  }
  updateRuntimeState({ sidecarUrl: null, disableFailure: null });
  release?.();
};

type ActivationConfig = {
  startPhrase: string;
  stopPhrase: string;
  sensitivity: VoiceActivationSensitivity;
};

/**
 * The config to arm the worker with, or null when activation is off or the
 * phrases are invalid. Start and restart share this gate so a bad edit never
 * stops a working worker.
 */
const resolveActivationConfig = (): ActivationConfig | null => {
  if (!isVoiceActivationEnabled()) return null;
  const preferences = voiceActivationPreferences();
  const startPhrase = effectiveVoiceActivationStartPhrase(
    preferences?.voiceActivationStartPhrase,
  );
  const stopPhrase = effectiveVoiceActivationStopPhrase(
    preferences?.voiceActivationStopPhrase,
  );
  if (validateVoiceActivationPhrases(startPhrase, stopPhrase)) return null;
  return {
    startPhrase,
    stopPhrase,
    sensitivity: preferences?.voiceActivationSensitivity ?? "balanced",
  };
};

/** Turn the preference off and release the microphone after a failed start. */
const rollbackVoiceActivation = async (): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationEnabled = false;
  }, saveError());
  await stopVoiceActivation().catch(() => undefined);
};

/**
 * How a restart treats a missing model and a failed start.
 *
 * A settings edit is a user action, so it may install a missing model and turns
 * the saved switch off when the worker cannot start. An automatic recovery runs
 * without the user asking, so it does neither: a model it would have to fetch is
 * theirs to install from Settings, and a failed recovery leaves the preference
 * alone instead of silently disabling the feature.
 */
type RestartPolicy = {
  allowDownload: boolean;
  rollbackOnFailure: boolean;
};

const USER_RESTART: RestartPolicy = {
  allowDownload: true,
  rollbackOnFailure: true,
};

const RECOVERY_RESTART: RestartPolicy = {
  allowDownload: false,
  rollbackOnFailure: false,
};

/**
 * Restart the worker so it picks up a new phrase or sensitivity. The worker
 * reads these at startup, so persisting alone leaves the running one stale.
 * Skip when the new phrases are invalid so a bad edit does not stop a working
 * worker.
 */
const restartVoiceActivationNow = async (
  policy: RestartPolicy,
): Promise<boolean> => {
  if (!resolveActivationConfig()) return true;
  // A start already in flight captured the phrases from before this edit. Let
  // it settle first, so the stop below tears down that worker and the start
  // after it arms the phrases the user just saved.
  const inFlight = runtimeState().startInFlight;
  if (inFlight) await inFlight.catch(() => false);
  await stopVoiceActivation();
  const started = await startVoiceActivation(policy.allowDownload);
  if (!started && policy.rollbackOnFailure) {
    // Roll back so the toggle never reports "on" while the worker is stopped,
    // matching setVoiceActivationEnabled. A failed restart would otherwise
    // leave the preference enabled with no recognition running.
    await rollbackVoiceActivation();
    getLogger().warning(
      "Voice activation could not restart after a settings change.",
    );
  }
  return started;
};

/**
 * Restarts are queued so two edits that land close together run one after the
 * other. Unqueued, the second restart's stop supersedes the first restart's
 * start, which then reports failure and rolls back an enabled toggle the user
 * never turned off. Each restart reads the saved phrases when it runs, so the
 * last queued restart arms the newest pair.
 */
export const restartVoiceActivationIfEnabled = (
  policy: RestartPolicy = USER_RESTART,
): Promise<boolean> => {
  const chain = runtimeState().restartChain ?? Promise.resolve();
  const run = chain.then(() => restartVoiceActivationNow(policy));
  updateRuntimeState({
    restartChain: run.then(() => undefined).catch(() => undefined),
  });
  return run;
};

/** Restarts after an automatic device change. Unlike a settings edit, nobody
 *  asked for this one, so it neither installs a missing model nor turns the
 *  saved switch off when the new device cannot start. */
export const restartVoiceActivationForDeviceChange = (): Promise<boolean> =>
  restartVoiceActivationIfEnabled(RECOVERY_RESTART);

/** Marks the error a phrase write throws when the restart rolled activation
 *  back. The preference itself was written, so a caller reports the restart
 *  message instead of a save failure. A plain marker keeps the check working
 *  through a mocked actions module. */
export const RESTART_FAILED_FLAG = "voiceActivationRestartFailed";

/**
 * Marks a preference write that failed after the worker already stopped. The
 * microphone is off, so the toggle must not report one that may still be
 * listening, and the saved setting stays on until a retry writes it.
 */
export const VOICE_ACTIVATION_STOPPED_FLAG = "voiceActivationStoppedNotSaved";

/**
 * Applies a phrase write and reports a restart that rolled activation back, so
 * the dialog shows a restart error instead of the disabled checklist with no
 * explanation. The preference itself was written, so the message names the
 * restart, not the save.
 */
const restartOrThrow = async (): Promise<void> => {
  if (await restartVoiceActivationIfEnabled()) return;
  throw Object.assign(
    new Error(
      getIntl().formatMessage({
        defaultMessage:
          "Voice activation could not restart with the new phrases. Check the microphone and try again.",
      }),
    ),
    { [RESTART_FAILED_FLAG]: true },
  );
};

/**
 * Restarts the worker with the sidecar's current URL when the sidecar was
 * replaced on a new port. The worker holds the URL it started with, so after a
 * sidecar crash and restart it keeps posting to a dead port until it reports
 * unavailable. Resolving the URL first also forces a crashed sidecar to start
 * again, so the restart targets a live port. Only a changed URL restarts the
 * worker, so a microphone failure on a healthy sidecar is left alone.
 */
export const recoverVoiceActivationSidecar = async (): Promise<void> => {
  if (!isVoiceActivationEnabled()) return;
  const baseUrl = await getLocalTranscriptionSidecarManager()
    .getBaseUrl()
    .catch((error) => {
      getLogger().warning(
        `Voice activation could not reach the sidecar to recover: ${error}`,
      );
      return null;
    });
  const activeSidecarUrl = runtimeState().sidecarUrl;
  if (!baseUrl || baseUrl === activeSidecarUrl) return;
  getLogger().warning(
    `Voice activation sidecar moved from ${activeSidecarUrl ?? "none"} to ${baseUrl}; restarting the worker`,
  );
  await restartVoiceActivationIfEnabled(RECOVERY_RESTART);
};

/**
 * Cancels an active activation model download. The in-flight
 * `downloadVoiceActivationModel` resolves to null and records `cancelled`.
 * A cancel the sidecar rejects records `cancel-failed` instead, because the
 * transfer is still running: the failure belongs to the cancel, not to the
 * download.
 */
export const cancelVoiceActivationModelDownload = async (): Promise<void> => {
  const sidecar = getLocalTranscriptionSidecarManager();
  // The sidecar runs one job per model, so a cancel stops an install another
  // feature is waiting on. Report the cancel as not taken and keep following
  // the transfer, because it is still running and its progress is still real.
  if (sidecar.hasOtherDownloadConsumer(VOICE_ACTIVATION_MODEL)) {
    updateRuntimeState({
      modelPhase: "cancel-failed",
      modelError: getIntl().formatMessage({
        defaultMessage: "The speech model download could not be cancelled.",
      }),
    });
    return;
  }
  // The cancel owns the outcome from here, so the transfer it stops must not
  // write its own.
  supersedeModelTransfer();
  try {
    await sidecar.cancelModelDownload({
      model: VOICE_ACTIVATION_MODEL,
      preferGpu: false,
    });
    updateRuntimeState({ modelPhase: "cancelled", modelDownload: null });
  } catch (error) {
    getLogger().warning(
      `Voice activation model download could not be cancelled: ${String(error)}`,
    );
    // The transfer is still running, so report the failed cancel rather than
    // the cancellation the user asked for. A cancel that rejects after the
    // transfer already finished must not reopen it as running, so write only
    // while a transfer phase is current.
    if (TRANSFER_RUNNING_PHASES.has(runtimeState().modelPhase)) {
      updateRuntimeState({
        modelPhase: "cancel-failed",
        modelError: getIntl().formatMessage({
          defaultMessage: "The speech model download could not be cancelled.",
        }),
      });
    }
  }
};

/**
 * Drops this feature's interest in a transfer another consumer is waiting on,
 * and cancels one it owns. Returns whether a cancel was rejected, which leaves
 * the transfer running.
 */
const releaseVoiceActivationTransfer = async (): Promise<boolean> => {
  const sidecar = getLocalTranscriptionSidecarManager();
  // Cancelling stops the model job itself, so another feature waiting on the
  // same transfer would lose its install.
  if (sidecar.hasOtherDownloadConsumer(VOICE_ACTIVATION_MODEL)) {
    supersedeModelTransfer();
    updateRuntimeState({ modelPhase: "idle", modelDownload: null });
    return false;
  }
  if (!TRANSFER_RUNNING_PHASES.has(runtimeState().modelPhase)) return false;
  await cancelVoiceActivationModelDownload();
  // A rejected cancel leaves the transfer running and records "cancel-failed".
  // Keep that outcome so a disable does not hide a transfer that is still
  // running and a cancellation the user was never told failed.
  return runtimeState().modelPhase === "cancel-failed";
};

/** Stops the transfer and the worker, then writes the preference off. */
const disableVoiceActivation = async (): Promise<boolean> => {
  const cancelFailed = await releaseVoiceActivationTransfer();
  // Stop the worker before writing the preference off. A failed stop then
  // leaves the saved state on, so the switch matches a worker that is still
  // listening instead of reporting off over a live microphone.
  await stopVoiceActivation();
  try {
    await updateUserPreferences((preferences) => {
      preferences.voiceActivationEnabled = false;
    }, saveError());
  } catch (cause) {
    // A restart queued before the write can arm a worker between the stop above
    // and this failure. The flag promises a closed microphone, so stop again
    // and only claim it when this stop confirms.
    const stopped = await stopVoiceActivation().then(
      () => true,
      () => false,
    );
    throw Object.assign(
      new Error(saveError()),
      stopped ? { [VOICE_ACTIVATION_STOPPED_FLAG]: true } : {},
      { cause },
    );
  }
  // A restart queued before the write can arm a worker between the stop above
  // and this commit, and a start that re-reads the preference can do so before
  // the write lands. Stopping twice is a no-op, and a second stop that does not
  // confirm is reported to the caller: the switch reads off, so the person has
  // to be told the microphone may still be listening.
  try {
    await stopVoiceActivation();
  } catch (error) {
    getLogger().warning(
      `Voice activation is saved off but the second stop did not confirm: ${String(error)}`,
    );
    return false;
  }
  // A failed cancel keeps the transfer running, so leave its outcome for the
  // next progress event to report.
  if (!cancelFailed) {
    updateRuntimeState({ modelPhase: "idle", modelError: null });
  }
  return true;
};

export const setVoiceActivationEnabled = async (
  enabled: boolean,
): Promise<boolean> => {
  if (!enabled) return disableVoiceActivation();
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationEnabled = true;
    // Persist the defaults so the stored phrases match what the worker uses
    // when the user enables the feature without editing the fields.
    preferences.voiceActivationStartPhrase =
      effectiveVoiceActivationStartPhrase(
        preferences.voiceActivationStartPhrase,
      );
    preferences.voiceActivationStopPhrase = effectiveVoiceActivationStopPhrase(
      preferences.voiceActivationStopPhrase,
    );
  }, saveError());
  const started = await startVoiceActivation(true);
  if (!started) {
    // Roll back so the toggle never reports "on" while recognition is not
    // running, and release the microphone if a partial start held it.
    await rollbackVoiceActivation();
    return false;
  }
  return true;
};

/**
 * Persists both phrases in one preference write and restarts the worker once.
 * While enabled the pair must validate, so a half-edited pair cannot be saved
 * and then fail to restore on the next launch. The settings dialog saves the
 * whole draft pair through this so an edited stop phrase is never left behind a
 * start edit that happened to make the pair valid first.
 */
export const setVoiceActivationPhrases = async (
  startPhrase: string,
  stopPhrase: string,
): Promise<void> => {
  let rejected = false;
  await updateUserPreferences((preferences) => {
    const nextStart = startPhrase.trim() || null;
    const nextStop = stopPhrase.trim() || null;
    if (preferences.voiceActivationEnabled) {
      const validationError = validateVoiceActivationPhrases(
        effectiveVoiceActivationStartPhrase(nextStart),
        effectiveVoiceActivationStopPhrase(nextStop),
      );
      if (validationError) {
        getLogger().warning(
          `Voice activation phrase pair rejected: ${validationError}`,
        );
        // Nothing was written, so the running worker already has the phrases
        // it should. Restarting it would only churn the sidecar.
        rejected = true;
        return false;
      }
    }
    preferences.voiceActivationStartPhrase = nextStart;
    preferences.voiceActivationStopPhrase = nextStop;
  }, saveError());
  if (!rejected) await restartOrThrow();
};

/**
 * Restores both phrases in one preference write, so a reset cannot leave the
 * pair half updated or restart the worker twice.
 */
export const resetVoiceActivationPhrases = async (): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationStartPhrase =
      DEFAULT_VOICE_ACTIVATION_START_PHRASE;
    preferences.voiceActivationStopPhrase =
      DEFAULT_VOICE_ACTIVATION_STOP_PHRASE;
  }, saveError());
  await restartOrThrow();
};

export const setVoiceActivationSensitivity = async (
  sensitivity: VoiceActivationSensitivity,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationSensitivity = sensitivity;
  }, saveError());
  await restartVoiceActivationIfEnabled();
};

export const setVoiceActivationVisualFeedback = async (
  enabled: boolean,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationVisualFeedback = enabled;
  }, saveError());
};

export const setVoiceActivationAudibleFeedback = async (
  enabled: boolean,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationAudibleFeedback = enabled;
  }, saveError());
};

/**
 * Reports one progress event. `completed` means the bytes arrived, so the phase
 * is verification rather than readiness.
 */
const reportVoiceActivationProgress = (
  snapshot: LocalSidecarDownloadSnapshot,
): void => {
  if (snapshot.status === "completed") {
    updateRuntimeState({ modelDownload: snapshot, modelPhase: "verifying" });
    return;
  }
  updateRuntimeState({
    modelDownload: snapshot,
    modelPhase: snapshot.status === "paused" ? "paused" : "downloading",
  });
};

const voiceActivationDownloadFailure = (
  status: LocalSidecarModelStatus,
): string =>
  status.downloaded
    ? getIntl().formatMessage({
        defaultMessage: "The downloaded speech model failed validation.",
      })
    : getIntl().formatMessage({
        defaultMessage: "The speech model could not be downloaded.",
      });

/** The phase and message a finished transfer settles on. */
const voiceActivationTransferOutcome = (
  status: LocalSidecarModelStatus | null,
  pausedByUser: boolean,
): { phase: VoiceActivationModelPhase; error: string | null } => {
  if (!status) {
    return { phase: pausedByUser ? "paused" : "cancelled", error: null };
  }
  if (status.downloaded && status.valid) {
    return { phase: "ready", error: null };
  }
  return { phase: "failed", error: voiceActivationDownloadFailure(status) };
};

/**
 * Downloads the activation model, reporting real progress to the store.
 *
 * The transfer is observable and cancellable, and the snapshot lives in the app
 * store so leaving Settings and returning shows the same transfer. It uses the
 * same sidecar download the transcription catalogue uses; this is the feature's
 * entry point into it, not a second download manager.
 */
export const downloadVoiceActivationModel = async (): Promise<boolean> => {
  const generation = beginModelTransfer();
  // Every write is guarded, so a transfer that a cancel or a newer retry
  // superseded cannot record its outcome over the state that replaced it.
  const write = (patch: Partial<VoiceActivationRuntimeState>): void => {
    if (modelTransferWrites(generation)) {
      updateRuntimeState(patch);
    }
  };
  const sidecar = getLocalTranscriptionSidecarManager();
  let pausedByUser = false;
  write({ modelPhase: "downloading", modelDownload: null, modelError: null });
  try {
    const status = await sidecar.downloadModel({
      model: VOICE_ACTIVATION_MODEL,
      preferGpu: false,
      onProgress: (snapshot) => {
        if (!modelTransferWrites(generation)) return;
        pausedByUser = snapshot.status === "paused";
        reportVoiceActivationProgress(snapshot);
      },
    });
    // A paused or cancelled job returns null, so the outcome reports the phase
    // the user actually produced rather than a generic failure.
    const outcome = voiceActivationTransferOutcome(status, pausedByUser);
    write({
      modelPhase: outcome.phase,
      modelDownload: null,
      modelError: outcome.error,
    });
    return outcome.phase === "ready";
  } catch (error) {
    getLogger().warning(
      `Voice activation model download failed: ${String(error)}`,
    );
    // The sidecar text can carry a host, a path or a request detail, so the
    // card shows a fixed message and the detail stays in the log.
    write({
      modelPhase: "failed",
      modelDownload: null,
      modelError: getIntl().formatMessage({
        defaultMessage: "The speech model could not be downloaded.",
      }),
    });
    return false;
  }
};

type PreparedModel = { sidecarUrl: string; model: string };

/**
 * Resolves the sidecar URL and makes sure the local model is present. Shared by
 * the start path and the phrase test so both fail the same way.
 */
const prepareLocalModel = async (
  allowDownload: boolean,
): Promise<PreparedModel | null> => {
  const sidecar = getLocalTranscriptionSidecarManager();
  const modelStatus = await sidecar.getModelStatus({
    model: VOICE_ACTIVATION_MODEL,
    preferGpu: false,
  });
  if (!modelStatus.downloaded || !modelStatus.valid) {
    if (!allowDownload) {
      // Startup restore must not fetch behind the user's back. A missing model
      // is reported by the status chip, and Settings is where it is installed.
      getLogger().warning(
        `Voice activation needs the ${VOICE_ACTIVATION_MODEL} model, but it is not installed`,
      );
      return null;
    }
    // The observable download reports progress, survives leaving Settings, and
    // can be cancelled. A paused or cancelled transfer returns false; starting
    // the worker on an unusable model would report activation as enabled with
    // nothing behind it.
    const downloaded = await downloadVoiceActivationModel();
    if (!downloaded) {
      getLogger().warning(
        `Voice activation could not prepare the ${VOICE_ACTIVATION_MODEL} model: the download did not complete`,
      );
      return null;
    }
  }
  if (allowDownload) {
    // Install the detector explicitly here, where the download is visible as
    // "Preparing". Opening the stream only validates the local model.
    try {
      await sidecar.prepareVoiceActivation();
    } catch (error) {
      getLogger().warning(
        `Voice activation could not prepare its speech detector: ${error}`,
      );
      return null;
    }
  }
  // Read the URL after the last sidecar request: a request can dispose and
  // retry the runtime, so an earlier URL may point at a dead port.
  const sidecarUrl = await sidecar.getBaseUrl();
  return { sidecarUrl, model: VOICE_ACTIVATION_MODEL };
};

async function startVoiceActivationInner(
  allowDownload: boolean,
): Promise<boolean> {
  try {
    const config = resolveActivationConfig();
    if (!config) return false;
    // Pin the sidecar before resolving its URL so it cannot idle-dispose
    // between prepare and start, leaving the worker on a dead port.
    await acquireActivationLease();
    const prepared = await prepareLocalModel(allowDownload);
    // A disable may land while the sidecar URL resolves, so re-check before
    // start to avoid recognition beginning after the user turned it off.
    if (!prepared || !isVoiceActivationEnabled()) {
      releaseActivationLease();
      return false;
    }
    // SenseVoice is multilingual and maps an unsupported code to auto, so the
    // user's dictation language is safe to pass and non-English phrases work.
    const language = await loadMyEffectiveDictationLanguage(getAppState());
    // The language load can suspend, and a disable that lands during it would
    // otherwise be followed by a start that arms the worker anyway.
    if (!isVoiceActivationEnabled()) {
      releaseActivationLease();
      return false;
    }
    await getVoiceActivationRepo().start({
      sidecarUrl: prepared.sidecarUrl,
      model: prepared.model,
      language,
      startPhrase: config.startPhrase,
      stopPhrase: config.stopPhrase,
      sensitivity: config.sensitivity,
    });
    // The native start can resolve after a disable. The disable's stop is
    // ordered after this start natively, so the worker is already torn down.
    // Report the start as failed and do not record this URL as live, so the
    // caller rolls back instead of showing voice activation on.
    if (!isVoiceActivationEnabled()) {
      // The disable's stop can run before this start's invoke, so the worker
      // this start armed is still live. Stop it. The stop owns the lease and
      // releases only after native teardown confirms, so a rejected stop keeps
      // the sidecar pinned while the worker may still be posting to it.
      await stopVoiceActivation().catch((error: unknown) => {
        getLogger().warning(
          `Voice activation could not stop after a disable: ${String(error)}`,
        );
      });
      return false;
    }
    updateRuntimeState({
      sidecarUrl: prepared.sidecarUrl,
      modelPhase: "ready",
    });
    return true;
  } catch (error) {
    releaseActivationLease();
    getLogger().error(`Voice activation could not be enabled: ${error}`);
    return false;
  }
}

/**
 * Coalesces concurrent starts. Two callers that both saw no lease could each
 * acquire one and overwrite the slot, leaking the first, so a start already in
 * flight is shared instead of duplicated.
 */
function startVoiceActivation(allowDownload: boolean): Promise<boolean> {
  const inFlight = runtimeState().startInFlight;
  if (inFlight) return inFlight;
  const start = startVoiceActivationInner(allowDownload).finally(() => {
    updateRuntimeState({ startInFlight: null });
  });
  updateRuntimeState({ startInFlight: start });
  return start;
}

/**
 * Re-arms the worker after a restart.
 *
 * The preference survives the process, the worker does not, so startup has to
 * start recognition again. Without this the toggle reads on while nothing
 * listens. A failed start leaves the preference alone, because the model or the
 * microphone may not be ready yet, and the status chip reports the real state.
 */
export const restoreVoiceActivation = async (): Promise<void> => {
  if (!isVoiceActivationEnabled()) return;
  // A model already present restores silently. A missing one must not be
  // downloaded behind the user's back at startup: ask them to start it from
  // Settings instead, where the download is visible.
  const modelStatus = await getVoiceActivationModelStatus().catch((error) => {
    getLogger().warning(
      `Voice activation model status check failed: ${String(error)}`,
    );
    return null;
  });
  if (!modelStatus) {
    // Status unknown after a failed lookup. Do not start, because the start path
    // downloads a missing model, and an unrequested download is not allowed.
    return;
  }
  if (!modelStatus.downloaded || !modelStatus.valid) {
    runToast(
      showToast({
        message: getIntl().formatMessage({
          defaultMessage:
            "Voice activation needs its speech model. Open Settings to download it.",
        }),
        toastType: "info",
        duration: 8_000,
      }),
    );
    return;
  }
  const started = await startVoiceActivation(false);
  if (!started) {
    getLogger().warning("Voice activation could not be restored on startup.");
  }
};

/**
 * Reads the worker status for the settings chip. The poll lives in the UI, but
 * the native command contract stays behind the action and repo boundary.
 */
export const getVoiceActivationStatus = (): Promise<string> =>
  getVoiceActivationRepo().status();

export type VoiceActivationModelStatus = {
  downloaded: boolean;
  valid: boolean;
};

/**
 * Reports whether the activation model is present and usable, so the settings
 * can offer a download without starting the worker.
 */
export const getVoiceActivationModelStatus =
  async (): Promise<VoiceActivationModelStatus> => {
    const status = await getLocalTranscriptionSidecarManager().getModelStatus({
      model: VOICE_ACTIVATION_MODEL,
      preferGpu: false,
    });
    return { downloaded: status.downloaded, valid: status.valid };
  };

/**
 * Records a short clip from the microphone and runs the local matcher on it, so
 * the user can confirm a phrase is recognised before enabling voice activation.
 */
export const testVoiceActivationPhrase = async (
  phrase: string,
  durationMs = 4_000,
): Promise<VoiceActivationTestResult> => {
  const trimmed = phrase.trim();
  if (!trimmed) {
    throw new Error(
      getIntl().formatMessage({ defaultMessage: "Enter a phrase to test." }),
    );
  }
  const prepared = await prepareLocalModel(true);
  if (!prepared) {
    throw new Error(
      getIntl().formatMessage({
        defaultMessage: "The local model is not ready. Try again.",
      }),
    );
  }
  const language = await loadMyEffectiveDictationLanguage(getAppState());
  return getVoiceActivationRepo().testPhrase({
    sidecarUrl: prepared.sidecarUrl,
    model: prepared.model,
    language,
    phrase: trimmed,
    durationMs,
  });
};

export const setVoiceActivationRetainSamples = async (
  enabled: boolean,
): Promise<void> => {
  await updateUserPreferences((preferences) => {
    preferences.voiceActivationRetainSamples = enabled;
  }, saveError());
};

/**
 * Records one clip and writes it to disk. The caller decides whether the
 * descriptor is appended or swapped in, so a replacement cannot push out an
 * unrelated clip at the cap.
 */
const captureVoiceActivationSample = async (
  phrase: string,
  durationMs: number,
): Promise<{ recorded: RecordedVoiceSample; trimmed: string }> => {
  const trimmed = phrase.trim();
  if (!trimmed) {
    throw new Error(
      getIntl().formatMessage({ defaultMessage: "Enter a phrase to record." }),
    );
  }
  const prepared = await prepareLocalModel(true);
  if (!prepared) {
    throw new Error(
      getIntl().formatMessage({
        defaultMessage: "The local model is not ready. Try again.",
      }),
    );
  }
  const retain =
    voiceActivationPreferences()?.voiceActivationRetainSamples ?? true;
  const language = await loadMyEffectiveDictationLanguage(getAppState());
  const recorded = await getVoiceActivationRepo().recordSample({
    sidecarUrl: prepared.sidecarUrl,
    model: prepared.model,
    language,
    phrase: trimmed,
    durationMs,
    retain,
  });
  return { recorded, trimmed };
};

/**
 * Writes the descriptor for a recorded clip. A failed preference write deletes
 * the clip, because a WAV with no descriptor can never be replayed or removed
 * from the settings. A replacement swaps the old descriptor in the same write,
 * so the cap never drops a clip the user did not touch.
 */
const persistRecordedSample = async (
  recorded: RecordedVoiceSample,
  kind: VoiceActivationSampleKind,
  phrase: string,
  replaceId?: string,
): Promise<boolean> => {
  const id = recorded.id;
  // Retention off leaves no clip to describe, but the capture still counts
  // towards the phrase. An empty capture has nothing to count, and the caller
  // reports it as a failed commit.
  if (!id) return recorded.durationMs > 0;
  const descriptor: VoiceActivationSample = {
    id,
    kind,
    durationMs: recorded.durationMs,
    createdAt: Date.now(),
    phrase,
    detected: recorded.detected,
    transcript: recorded.heard,
  };
  let overflow: VoiceActivationSample[] = [];
  let committed = true;
  try {
    await updateUserPreferences((preferences) => {
      const samples = parseVoiceActivationSamples(
        preferences.voiceActivationSamples,
      );
      if (replaceId) {
        const replaced = replaceVoiceActivationSampleInList(
          samples,
          replaceId,
          descriptor,
        );
        committed = replaced.replaced;
        // The clip was deleted while this replacement recorded. Do not write,
        // so a deleted clip is never restored and no other clip is evicted.
        if (!committed) return false;
        overflow = replaced.overflow;
        preferences.voiceActivationSamples = serializeVoiceActivationSamples(
          replaced.keep,
        );
        return;
      }
      const capped = capVoiceActivationSamples([...samples, descriptor]);
      overflow = capped.overflow;
      preferences.voiceActivationSamples = serializeVoiceActivationSamples(
        capped.keep,
      );
    }, saveError());
  } catch (error) {
    await getVoiceActivationRepo()
      .deleteSample(id)
      .catch((deleteError) => {
        getLogger().warning(
          `Failed to delete an unsaved voice activation sample: ${deleteError}`,
        );
      });
    throw error;
  }
  if (!committed) {
    // Discard the new clip's WAV rather than restore the clip it replaced.
    await getVoiceActivationRepo()
      .deleteSample(id)
      .catch((deleteError) => {
        getLogger().warning(
          `Failed to delete a discarded voice activation replacement: ${deleteError}`,
        );
      });
    return false;
  }
  await Promise.all(
    overflow.map((stale) =>
      getVoiceActivationRepo()
        .deleteSample(stale.id)
        .catch((error) => {
          getLogger().warning(
            `Failed to delete an overflowed voice activation sample: ${error}`,
          );
        }),
    ),
  );
  return true;
};

/**
 * Records a pronunciation sample and stages its clip on disk, without a
 * descriptor and without applying the retention cap.
 *
 * Staging is separate from committing so a capture the user cancels never
 * changes the saved library. Applying the cap here would delete the oldest clip
 * for a sample that is then discarded, and the deletion could not be undone.
 */
export const stageVoiceActivationSample = async (
  phrase: string,
  durationMs = 4_000,
): Promise<StagedVoiceActivationSample> => {
  const { recorded, trimmed } = await captureVoiceActivationSample(
    phrase,
    durationMs,
  );
  return { recorded, phrase: trimmed };
};

export type StagedVoiceActivationSample = {
  recorded: RecordedVoiceSample;
  phrase: string;
};

/**
 * Commits a staged sample: writes its descriptor, applies the retention cap and
 * deletes the clips that overflow. Answers whether the descriptor was written.
 */
export const commitVoiceActivationSample = async (
  staged: StagedVoiceActivationSample,
  kind: VoiceActivationSampleKind,
): Promise<boolean> =>
  persistRecordedSample(staged.recorded, kind, staged.phrase);

/**
 * Discards a staged sample's clip. A clip with no descriptor can never be
 * replayed or removed from the settings, so it has to go when its capture is
 * abandoned.
 */
export const discardVoiceActivationSample = async (
  id: string | null,
): Promise<void> => {
  if (!id) return;
  await getVoiceActivationRepo()
    .deleteSample(id)
    .catch((error) => {
      getLogger().warning(
        `Failed to delete a discarded voice activation sample: ${error}`,
      );
    });
};

/**
 * Records a pronunciation sample and keeps it on disk when the user chose to
 * retain samples, appending its descriptor to the preference. The matcher does
 * not train on samples, so this only stores the clip for replay and re-testing.
 */
export const recordVoiceActivationSample = async (
  kind: VoiceActivationSampleKind,
  phrase: string,
  durationMs = 4_000,
): Promise<RecordedVoiceSample> => {
  const staged = await stageVoiceActivationSample(phrase, durationMs);
  await commitVoiceActivationSample(staged, kind);
  return staged.recorded;
};

/** The deleted sample's position in the list before any pending deletes. */
const originalDeleteIndex = (index: number): number => {
  const pending = new Set(
    Object.values(getAppState().pendingVoiceSampleDeletes).map(
      (entry) => entry.index,
    ),
  );
  let original = 0;
  let seen = 0;
  while (seen <= index) {
    if (!pending.has(original)) {
      seen += 1;
      if (seen > index) break;
    }
    original += 1;
  }
  return original;
};

/**
 * Removes a clip's descriptor at once and defers its WAV deletion to the undo
 * window. Deleting the file immediately, as this used to, left nothing to
 * restore and the design requires destructive actions to ship Undo.
 */
export const deleteVoiceActivationSample = async (
  id: string,
): Promise<boolean> => {
  const removed: PendingVoiceSampleDelete[] = [];
  // Remove the descriptor before the file, so a failed save leaves both in
  // place instead of a descriptor that points at a deleted clip.
  await updateUserPreferences((preferences) => {
    const samples = parseVoiceActivationSamples(
      preferences.voiceActivationSamples,
    );
    const index = samples.findIndex((sample) => sample.id === id);
    if (index < 0) return false;
    removed.push({
      sample: samples[index],
      index: originalDeleteIndex(index),
    });
    preferences.voiceActivationSamples = serializeVoiceActivationSamples(
      samples.filter((sample) => sample.id !== id),
    );
  }, saveError());
  for (const entry of removed) scheduleVoiceSampleDelete(entry);
  return removed.length > 0;
};

/**
 * Restores the descriptors a delete or clear removed while their files are
 * still on disk. Returns false when the window closed first, so the caller can
 * tell the user the clip is gone.
 */
export const undoVoiceActivationSampleDeletes = async (
  ids: readonly string[],
): Promise<boolean> => {
  const pending: PendingVoiceSampleDelete[] = [];
  for (const id of ids) {
    const entry = cancelVoiceSampleDelete(id);
    if (entry) pending.push(entry);
  }
  if (pending.length === 0) return false;
  // Each entry now holds its position before any pending delete. Restoring in
  // that order, and subtracting the entries still pending before it, keeps the
  // original order even when several adjacent clips are undone separately.
  const stillPending = Object.values(getAppState().pendingVoiceSampleDeletes);
  pending.sort((a, b) => a.index - b.index);
  let restored: PendingVoiceSampleDelete[] = [];
  let rejected: PendingVoiceSampleDelete[] = [];
  let applied = false;
  try {
    await updateUserPreferences((preferences) => {
      applied = true;
      const current = parseVoiceActivationSamples(
        preferences.voiceActivationSamples,
      );
      let next = current;
      const restoredNow: PendingVoiceSampleDelete[] = [];
      const rejectedNow: PendingVoiceSampleDelete[] = [];
      for (const entry of pending) {
        if (next.some((sample) => sample.id === entry.sample.id)) continue;
        // A recording that finished during the undo window can have filled the
        // cap. Evicting an unrelated clip to make room would delete a clip the
        // user never chose, so this one stays on the deletion path instead.
        if (next.length >= MAX_VOICE_ACTIVATION_SAMPLES) {
          rejectedNow.push(entry);
          continue;
        }
        const before = stillPending.filter(
          (pendingEntry) => pendingEntry.index < entry.index,
        ).length;
        const at = Math.min(entry.index - before, next.length);
        next = [...next.slice(0, at), entry.sample, ...next.slice(at)];
        restoredNow.push(entry);
      }
      restored = restoredNow;
      rejected = rejectedNow;
      preferences.voiceActivationSamples =
        serializeVoiceActivationSamples(next);
    }, saveError());
  } catch (error) {
    // The descriptors are back out of the list, so the audio must not outlive
    // them. Rescheduling keeps the files on the normal delete path. A write
    // that failed before its callback ran restored nothing, so every cancelled
    // timer still owns a file and has to be put back.
    for (const entry of applied ? [...restored, ...rejected] : pending) {
      scheduleVoiceSampleDelete(entry);
    }
    getLogger().warning(
      `Failed to restore a removed voice activation sample: ${error}`,
    );
    return false;
  }
  for (const entry of rejected) scheduleVoiceSampleDelete(entry);
  if (rejected.length > 0) {
    getLogger().warning(
      `Kept ${rejected.length} restored voice activation sample(s) on the deletion path because the library is full`,
    );
  }
  return restored.length > 0;
};

/**
 * Records a fresh clip for a phrase and swaps it in for the clip it replaces,
 * so the count stays the same and no unrelated clip is dropped at the cap.
 */
export const replaceVoiceActivationSample = async (
  kind: VoiceActivationSampleKind,
  phrase: string,
  previousId: string,
  durationMs = 4_000,
): Promise<RecordedVoiceSample> => {
  const { recorded, trimmed } = await captureVoiceActivationSample(
    phrase,
    durationMs,
  );
  const committed = await persistRecordedSample(
    recorded,
    kind,
    trimmed,
    previousId,
  );
  // When the replaced clip was deleted mid-recording, the commit discarded the
  // new WAV and there is no old file left to remove.
  if (committed && recorded.id) {
    await getVoiceActivationRepo()
      .deleteSample(previousId)
      .catch((error) => {
        getLogger().warning(
          `Failed to delete the replaced voice activation sample: ${error}`,
        );
      });
  }
  return recorded;
};

/**
 * Re-tags saved clips with the phrase they were just used to configure, so a
 * clip recorded against a draft phrase is not marked stale once the derived
 * phrase is saved.
 */
export const retagVoiceActivationSamples = async (
  ids: string[],
  phrase: string,
): Promise<void> => {
  if (ids.length === 0) return;
  const idSet = new Set(ids);
  await updateUserPreferences((preferences) => {
    const samples = parseVoiceActivationSamples(
      preferences.voiceActivationSamples,
    );
    preferences.voiceActivationSamples = serializeVoiceActivationSamples(
      samples.map((sample) =>
        idSet.has(sample.id)
          ? { ...sample, phrase, detected: undefined }
          : sample,
      ),
    );
  }, saveError());
};

/**
 * Clears every clip in one preference write and defers each WAV deletion to the
 * undo window. The single write keeps a clip recorded during the clear, because
 * that clip's own write lands after this one. Returns the removed ids so the
 * caller can offer Undo.
 */
export const clearVoiceActivationSamples = async (): Promise<string[]> => {
  const removed: PendingVoiceSampleDelete[] = [];
  await updateUserPreferences((preferences) => {
    const samples = parseVoiceActivationSamples(
      preferences.voiceActivationSamples,
    );
    if (samples.length === 0) return false;
    samples.forEach((sample, index) =>
      removed.push({ sample, index: originalDeleteIndex(index) }),
    );
    preferences.voiceActivationSamples = serializeVoiceActivationSamples([]);
  }, saveError());
  for (const entry of removed) scheduleVoiceSampleDelete(entry);
  return removed.map((entry) => entry.sample.id);
};

export const loadVoiceActivationSampleAudio = async (
  id: string,
): Promise<Blob> => {
  const bytes = await getVoiceActivationRepo().sampleAudio(id);
  return new Blob([new Uint8Array(bytes)], { type: "audio/wav" });
};

/**
 * Records a disable that did not confirm, so its warning and retry outlive the
 * settings panel that produced them. `null` clears it once a stop confirms.
 */
export const setVoiceActivationDisableFailure = (
  failure: DisableFailure | null,
): void => {
  updateRuntimeState({ disableFailure: failure });
};

/**
 * Tell the worker a wake was rejected because the renderer's own controller
 * already owns the take, so it returns to armed without touching that take.
 */
export const declineVoiceActivationWake = async (): Promise<void> => {
  await getVoiceActivationRepo().decline();
};
