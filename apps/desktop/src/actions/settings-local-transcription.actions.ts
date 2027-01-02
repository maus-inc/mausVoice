import type { AppState } from "../state/app.state";
import { CPU_DEVICE_VALUE } from "../types/ai.types";
import {
  createEmptyLocalTranscriptionModelStatusMap,
  isLocalTranscriptionModelDownloadInProgress,
  type LocalTranscriptionModelStatusMap,
} from "../state/settings.state";
import type {
  LocalSidecarDownloadSnapshot,
  LocalSidecarModelStatus,
} from "../sidecars/local-transcription.sidecar";
import { getAppState, produceAppState } from "../store";
import {
  getLocalTranscriptionSidecarManager,
  type LocalSidecarDevice,
} from "../sidecars";
import {
  isGpuPreferredTranscriptionDevice,
  LOCAL_WHISPER_MODELS,
  type LocalWhisperModel,
  normalizeLocalWhisperModel,
  normalizeTranscriptionDevice,
} from "../utils/local-transcription.utils";
import { getEffectiveTranscriptionMode } from "../utils/user.utils";
import { toErrorMessage } from "../sidecars/sidecar.utils";
import { getIntl } from "../i18n/intl";
import { LOCAL_MODEL_SHORT_LABELS } from "../utils/local-transcription.utils";
import { defineMessage } from "react-intl";
import { showErrorSnackbar, showSnackbar } from "./app.actions";
import {
  setPreferredTranscriptionDevice,
  setPreferredTranscriptionModelSize,
} from "./user.actions";

const getPreferGpu = (state: AppState): boolean =>
  isGpuPreferredTranscriptionDevice(state.settings.aiTranscription.device);

const resolvePreferredDevice = (
  currentDevice: string,
  devices: LocalSidecarDevice[],
): string => {
  const normalizedCurrent = normalizeTranscriptionDevice(currentDevice);
  if (devices.some((device) => device.id === normalizedCurrent)) {
    return normalizedCurrent;
  }

  const firstCpuDevice = devices.find((device) => device.mode === "cpu")?.id;
  const firstGpuDevice = devices.find((device) => device.mode === "gpu")?.id;
  if (normalizedCurrent.startsWith("gpu")) {
    return firstGpuDevice ?? firstCpuDevice ?? CPU_DEVICE_VALUE;
  }

  return firstCpuDevice ?? firstGpuDevice ?? CPU_DEVICE_VALUE;
};

export const refreshLocalTranscriptionDevices = async ({
  showErrors = true,
}: {
  showErrors?: boolean;
} = {}): Promise<LocalSidecarDevice[] | null> => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return null;
  }

  produceAppState((draft) => {
    draft.settings.aiTranscription.availableDevicesLoading = true;
  });

  try {
    const sidecarManager = getLocalTranscriptionSidecarManager();
    const devices = await sidecarManager.listAvailableDevices();
    const resolvedDevice = resolvePreferredDevice(
      state.settings.aiTranscription.device,
      devices,
    );

    produceAppState((draft) => {
      draft.settings.aiTranscription.availableDevices = devices;
    });

    if (resolvedDevice !== state.settings.aiTranscription.device) {
      await setPreferredTranscriptionDevice(resolvedDevice);
    }

    return devices;
  } catch (error) {
    produceAppState((draft) => {
      draft.settings.aiTranscription.availableDevices = [];
    });

    if (showErrors) {
      showErrorSnackbar(`Unable to load local devices: ${error}`);
    }

    return null;
  } finally {
    produceAppState((draft) => {
      draft.settings.aiTranscription.availableDevicesLoading = false;
    });
  }
};

let modelStatusRefreshGeneration = 0;

/**
 * The transfer each model currently has in flight. A cancel or delete removes
 * the entry, so the request that is still unwinding cannot report its own
 * cancellation as a failure the user has to dismiss.
 */
const activeDownloadAttempts = new Map<LocalWhisperModel, symbol>();

/**
 * The newest attempt started for each model.
 *
 * A cancel takes ownership away, so `activeDownloadAttempts` cannot say which
 * attempt is the current one while a cancel is open. A settle that lands after
 * a newer attempt started must not park its outcome, because the park slot is
 * what the newer attempt's refused cancel consumes.
 */
const latestDownloadAttempt = new Map<LocalWhisperModel, symbol>();

/**
 * The sentences this file shows the user. They are defined once here because a
 * failure message is stored on the download snapshot and read back by the row's
 * details panel, so it has to be resolved in the user's locale at the point the
 * failure is recorded.
 */
const COPY = {
  stoppedEarly: defineMessage({
    defaultMessage: "The download stopped before the model finished.",
  }),
  loadFailed: defineMessage({
    defaultMessage: "The download finished but the model could not be loaded.",
  }),
  selectNeedsDownload: defineMessage({
    defaultMessage: "Download this model before selecting it.",
  }),
  selectCheckFailed: defineMessage({
    defaultMessage:
      "This model did not pass its check. Download it again before selecting it.",
  }),
  selectionRejected: defineMessage({
    defaultMessage: "{model} did not pass its check and was not selected.",
  }),
  checkFailed: defineMessage({
    defaultMessage: "Unable to check {model}: {error}",
  }),
  pauseFailed: defineMessage({
    defaultMessage: "Unable to pause the download for {model}: {error}",
  }),
  cancelFailed: defineMessage({
    defaultMessage: "Unable to cancel the download for {model}: {error}",
  }),
  downloadFailed: defineMessage({
    defaultMessage: "Unable to download {model}: {error}",
  }),
  downloadedButUnusable: defineMessage({
    defaultMessage: "{model} downloaded but could not be loaded: {error}",
  }),
  deletePending: defineMessage({
    defaultMessage: "Removing {model}.",
  }),
  deleteUndo: defineMessage({
    defaultMessage: "Undo",
  }),
};

type SettledTransfer =
  | { outcome: "completed"; status: LocalSidecarModelStatus }
  | { outcome: "failed"; message: string };

/**
 * What a transfer reported while a cancel held its ownership.
 *
 * The cancel takes ownership before its request leaves, so a poll that lands
 * mid-cancel is ignored. When the backend refuses the cancel because the job
 * already ended, ownership comes back but the result is gone. Parking it here
 * lets that cancel apply the real outcome instead of leaving the row on a
 * snapshot that never stopped.
 */
const settledWhileCancelling = new Map<
  LocalWhisperModel,
  { attempt: symbol; settled: SettledTransfer }
>();

/**
 * How long a delete waits before the files go, so a misclick costs nothing.
 *
 * The same number is the snackbar's duration and the action's deadline, so the
 * Undo button and the timer cannot disagree about when the window closes.
 */
export const MODEL_DELETE_UNDO_MS = 5000;

/**
 * Deletes waiting out their undo window, keyed by model.
 *
 * The timer lives here rather than in component state because the row, the
 * dialog and the settings page can all unmount before it fires. A quit inside
 * the window leaves the files on disk, and the next status read reports the
 * model installed, which is what "the delete never happened" has to mean.
 */
const pendingModelDeletes = new Map<
  LocalWhisperModel,
  ReturnType<typeof setTimeout>
>();

const clearDeletePendingFlag = (model: LocalWhisperModel): void => {
  produceAppState((draft) => {
    draft.settings.aiTranscription.localModelManagement.modelDeletes[model] =
      false;
  });
};

/** Whether a delete for this model is still inside its undo window. */
const hasPendingModelDelete = (model: LocalWhisperModel): boolean =>
  pendingModelDeletes.has(model);

const settledTransfer = (
  finalStatus: LocalSidecarModelStatus | null,
): SettledTransfer => {
  if (!finalStatus?.downloaded) {
    return {
      outcome: "failed",
      message: getIntl().formatMessage(COPY.stoppedEarly),
    };
  }
  return finalStatus.valid
    ? { outcome: "completed", status: finalStatus }
    : {
        outcome: "failed",
        message: getIntl().formatMessage(COPY.loadFailed),
      };
};

/**
 * The order in which the user asked for models, so a slow validation cannot
 * commit over a choice made after it started.
 *
 * The saved model cannot answer this. Two unchecked models both read the same
 * saved value when their requests begin, so whichever validation finished
 * first used to win and the later click was dropped without a word.
 */
let modelSelectionSequence = 0;

const applyModelStatusRefresh = (
  generation: number,
  update: (
    management: AppState["settings"]["aiTranscription"]["localModelManagement"],
  ) => void,
): boolean => {
  if (generation !== modelStatusRefreshGeneration) {
    return false;
  }
  produceAppState((draft) =>
    update(draft.settings.aiTranscription.localModelManagement),
  );
  return true;
};

const notifyModelStatusError = (error: unknown, showErrors: boolean): void => {
  if (showErrors) {
    showErrorSnackbar(`Unable to load local model status: ${error}`);
  }
};

const followSelectedModelValidation = async (
  selectedModel: LocalWhisperModel,
  validateModel: (model: LocalWhisperModel) => Promise<void>,
  generation: number,
): Promise<void> => {
  // The selection can change while a validation is in flight, and each change
  // must not be replaced by the unchecked entry the list returned. Follow the
  // selection until it settles or repeats a checked model. A newer refresh
  // owns the selection once it starts, so a superseded refresh stops instead
  // of validating the same model a second time.
  const checked = new Set<LocalWhisperModel>();
  const superseded = () => generation !== modelStatusRefreshGeneration;
  let modelToValidate = selectedModel;
  while (!checked.has(modelToValidate)) {
    if (superseded()) {
      break;
    }
    checked.add(modelToValidate);
    await validateModel(modelToValidate);
    if (superseded()) {
      break;
    }
    const nextModel = normalizeLocalWhisperModel(
      getAppState().settings.aiTranscription.modelSize,
    );
    if (nextModel === modelToValidate) {
      break;
    }
    modelToValidate = nextModel;
  }
};

export const refreshLocalTranscriptionModelStatuses = async ({
  showErrors = true,
}: {
  showErrors?: boolean;
} = {}): Promise<LocalTranscriptionModelStatusMap | null> => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return null;
  }
  // Only a local refresh owns the loading lifecycle, so only it may supersede
  // an earlier one. An API-mode call returns before this point and leaves the
  // in-flight local refresh able to clear `modelStatusesLoading`.
  const refreshGeneration = (modelStatusRefreshGeneration += 1);

  const preferGpu = getPreferGpu(state);
  const sidecarManager = getLocalTranscriptionSidecarManager();

  produceAppState((draft) => {
    draft.settings.aiTranscription.localModelManagement.modelStatusesLoading = true;
  });

  try {
    // Validate only the model the user actually selected. Loading every
    // downloaded model at once is what made a settings refresh compete with an
    // active dictation for CPU and memory on a small machine.
    const selectedModel = normalizeLocalWhisperModel(
      state.settings.aiTranscription.modelSize,
    );
    const statuses = await sidecarManager.listModelStatuses({
      preferGpu,
      validate: false,
      models: LOCAL_WHISPER_MODELS,
    });
    const validateModel = async (model: LocalWhisperModel) => {
      statuses[model] = await sidecarManager.getModelStatus({
        model,
        preferGpu,
        validate: true,
      });
    };
    await followSelectedModelValidation(
      selectedModel,
      validateModel,
      refreshGeneration,
    );

    if (
      !applyModelStatusRefresh(refreshGeneration, (management) => {
        management.modelStatuses = statuses;
        management.modelStatusesLoaded = true;
        management.modelStatusesError = null;
      })
    ) {
      return null;
    }

    return statuses;
  } catch (error) {
    const current = applyModelStatusRefresh(refreshGeneration, (management) => {
      management.modelStatuses = createEmptyLocalTranscriptionModelStatusMap();
      management.modelStatusesLoaded = false;
      management.modelStatusesError = toErrorMessage(error);
    });
    if (current) {
      notifyModelStatusError(error, showErrors);
    }
    return null;
  } finally {
    applyModelStatusRefresh(refreshGeneration, (management) => {
      management.modelStatusesLoading = false;
    });
  }
};

const applyDownloadProgress = (
  model: LocalWhisperModel,
  snapshot: LocalSidecarDownloadSnapshot,
): void => {
  produceAppState((draft) => {
    const downloads =
      draft.settings.aiTranscription.localModelManagement.modelDownloads;
    if (snapshot.status === "canceled") {
      delete downloads[model];
      return;
    }
    downloads[model] = snapshot;
  });
};

/**
 * Keeps a failed transfer in the row so the user sees why it stopped.
 *
 * Returns true when the bytes had already arrived, because that failure is the
 * model failing to load, not the transfer failing.
 */
const failedSnapshot = (
  model: LocalWhisperModel,
  message: string,
  latest: LocalSidecarDownloadSnapshot | undefined,
): LocalSidecarDownloadSnapshot => ({
  jobId: latest?.jobId ?? `failed-${model}`,
  model,
  status: "failed",
  bytesDownloaded: latest?.bytesDownloaded ?? 0,
  totalBytes: latest?.totalBytes ?? null,
  progress: latest?.progress ?? null,
  error: message,
});

const recordDownloadFailure = (
  model: LocalWhisperModel,
  message: string,
): boolean => {
  const latestStatus =
    getAppState().settings.aiTranscription.localModelManagement.modelDownloads[
      model
    ]?.status;
  produceAppState((draft) => {
    const downloads =
      draft.settings.aiTranscription.localModelManagement.modelDownloads;
    const latest = downloads[model];
    // A completed job did write the bytes. Clearing the snapshot lets the
    // status refresh report the real verdict instead of a permanent spinner.
    if (latest?.status === "completed") {
      delete downloads[model];
      return;
    }
    // Deleting the snapshot here is what made a failed download silently
    // return to "Download" with no explanation.
    downloads[model] = failedSnapshot(model, message, latest);
  });
  return latestStatus === "completed";
};

const publishInstalledStatus = (
  model: LocalWhisperModel,
  status: LocalSidecarModelStatus,
): void => {
  produceAppState((draft) => {
    const management = draft.settings.aiTranscription.localModelManagement;
    management.modelStatuses[model] = status;
    delete management.modelDownloads[model];
  });
};

const applySettledTransfer = async (
  model: LocalWhisperModel,
  settled: SettledTransfer,
): Promise<void> => {
  if (settled.outcome === "failed") {
    recordDownloadFailure(model, settled.message);
  } else {
    publishInstalledStatus(model, settled.status);
  }
  await refreshLocalTranscriptionModelStatuses({ showErrors: false });
};

/**
 * Clears the row and re-reads the model once the sidecar reports the bytes are
 * on disk and the model loads.
 */
const settleCompletedDownload = async (
  model: LocalWhisperModel,
  finalStatus: LocalSidecarModelStatus | null,
): Promise<void> => {
  if (!finalStatus?.downloaded || !finalStatus?.valid) {
    return;
  }
  publishInstalledStatus(model, finalStatus);
  await refreshLocalTranscriptionModelStatuses({ showErrors: false });
};

/**
 * Reports a transfer that ended in an error.
 *
 * A row the user paused or cancelled keeps its snapshot: the request failing is
 * the expected end of that path. A resume that never reported progress has
 * nothing to show, so its failure is reported instead of read as a pause.
 */
const settleFailedDownload = async (
  model: LocalWhisperModel,
  error: unknown,
  {
    resumingPausedTransfer,
    sawProgress,
  }: {
    resumingPausedTransfer: boolean;
    sawProgress: boolean;
  },
): Promise<void> => {
  const current =
    getAppState().settings.aiTranscription.localModelManagement.modelDownloads[
      model
    ];
  if (current?.status === "paused" || current?.status === "canceled") {
    if (current.status === "paused" && resumingPausedTransfer && !sawProgress) {
      showErrorSnackbar(
        getIntl().formatMessage(COPY.downloadFailed, {
          model,
          error: toErrorMessage(error),
        }),
      );
    }
    return;
  }

  const message = toErrorMessage(error);
  const transferCompleted = recordDownloadFailure(model, message);
  await refreshLocalTranscriptionModelStatuses({ showErrors: false });
  showErrorSnackbar(
    getIntl().formatMessage(
      transferCompleted ? COPY.downloadedButUnusable : COPY.downloadFailed,
      { model, error: message },
    ),
  );
};

/**
 * Whether a download may start for this model.
 *
 * A delete inside its undo window owns the files, so a transfer must not start
 * underneath it and land on bytes the delete is about to remove. A transfer
 * already running owns them too.
 */
const canStartLocalTranscriptionDownload = (
  state: AppState,
  model: LocalWhisperModel,
): boolean => {
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return false;
  }
  const management = state.settings.aiTranscription.localModelManagement;
  if (management.modelDeletes[model] || hasPendingModelDelete(model)) {
    return false;
  }
  return !isLocalTranscriptionModelDownloadInProgress(
    management.modelDownloads[model],
  );
};

export const downloadLocalTranscriptionModel = async (
  model: LocalWhisperModel,
): Promise<void> => {
  const state = getAppState();
  if (!canStartLocalTranscriptionDownload(state, model)) {
    return;
  }

  const existingDownload =
    state.settings.aiTranscription.localModelManagement.modelDownloads[model];
  // A resume starts from the paused snapshot the row already shows, so a
  // request that rejects before its first progress tick leaves that snapshot
  // in place and has to be reported rather than read as a pause.
  const resumingPausedTransfer = existingDownload?.status === "paused";
  let sawProgress = false;

  const sidecarManager = getLocalTranscriptionSidecarManager();
  const preferGpu = getPreferGpu(state);
  const attempt = Symbol(model);
  activeDownloadAttempts.set(model, attempt);
  latestDownloadAttempt.set(model, attempt);
  settledWhileCancelling.delete(model);
  const ownsAttempt = (): boolean =>
    activeDownloadAttempts.get(model) === attempt;
  // A cancel ended this attempt's ownership, so its outcome waits for the
  // cancel to decide whether to apply it.
  const parkSettled = (settled: SettledTransfer): void => {
    // An older attempt settling late must not displace the outcome a newer
    // cancel is waiting to consume, so only the newest attempt may park.
    if (latestDownloadAttempt.get(model) !== attempt) {
      return;
    }
    settledWhileCancelling.set(model, { attempt, settled });
  };

  try {
    const finalStatus = await sidecarManager.downloadModel({
      model,
      preferGpu,
      onProgress: (snapshot) => {
        // A cancel ends ownership before its request leaves, so a report that
        // was already in flight cannot revive the row it was cancelled from.
        if (ownsAttempt()) {
          sawProgress = true;
          applyDownloadProgress(model, snapshot);
        }
      },
    });

    if (!ownsAttempt()) {
      parkSettled(settledTransfer(finalStatus));
      return;
    }

    await settleCompletedDownload(model, finalStatus);
  } catch (error) {
    if (!ownsAttempt()) {
      parkSettled({ outcome: "failed", message: toErrorMessage(error) });
      return;
    }
    await settleFailedDownload(model, error, {
      resumingPausedTransfer,
      sawProgress,
    });
  } finally {
    if (ownsAttempt()) {
      activeDownloadAttempts.delete(model);
    }
  }
};

/**
 * Whether the selection this caller started from is still the selection. The
 * sequence keeps a choice made after this one started from being replaced by
 * it, and the saved model keeps an automatic fallback that landed mid-check
 * from being replaced by a manual one that lost the race.
 */
const selectionStillOurs = (
  sequenceAtStart: number,
  selectionAtStart: string,
): boolean =>
  modelSelectionSequence === sequenceAtStart &&
  getAppState().settings.aiTranscription.modelSize === selectionAtStart;

/**
 * Makes a downloaded model the active one.
 *
 * A model the runtime has already loaded is selected directly. An unchecked
 * model is validated first, and only a passing validation commits the
 * selection; a user choice made while that ran wins over this one.
 */
export const selectLocalTranscriptionModel = async (
  model: LocalWhisperModel,
): Promise<boolean> => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return false;
  }

  const normalized = normalizeLocalWhisperModel(model);
  const management = state.settings.aiTranscription.localModelManagement;
  const status = management.modelStatuses[normalized];

  if (!status?.downloaded) {
    showErrorSnackbar(getIntl().formatMessage(COPY.selectNeedsDownload));
    return false;
  }

  if (status.checked && !status.valid) {
    showErrorSnackbar(getIntl().formatMessage(COPY.selectCheckFailed));
    return false;
  }

  if (status.checked && status.valid) {
    // A choice that needs no check still supersedes one that is still running,
    // even when it lands on the model that was saved when that check started.
    modelSelectionSequence += 1;
    await setPreferredTranscriptionModelSize(normalized);
    return true;
  }

  if (management.modelSelectionValidations[normalized]) {
    return false;
  }

  const selectionAtStart = state.settings.aiTranscription.modelSize;
  const sequence = (modelSelectionSequence += 1);
  produceAppState((draft) => {
    draft.settings.aiTranscription.localModelManagement.modelSelectionValidations[
      normalized
    ] = true;
  });

  try {
    const validated =
      await getLocalTranscriptionSidecarManager().getModelStatus({
        model: normalized,
        preferGpu: getPreferGpu(state),
        validate: true,
      });

    produceAppState((draft) => {
      draft.settings.aiTranscription.localModelManagement.modelStatuses[
        normalized
      ] = validated;
    });

    if (!validated.downloaded || !validated.valid) {
      showErrorSnackbar(
        validated.validationError ??
          getIntl().formatMessage(COPY.selectionRejected, {
            model: normalized,
          }),
      );
      return false;
    }

    if (!selectionStillOurs(sequence, selectionAtStart)) {
      return false;
    }

    await setPreferredTranscriptionModelSize(normalized);
    return true;
  } catch (error) {
    showErrorSnackbar(
      getIntl().formatMessage(COPY.checkFailed, {
        model: normalized,
        error: toErrorMessage(error),
      }),
    );
    return false;
  } finally {
    produceAppState((draft) => {
      delete draft.settings.aiTranscription.localModelManagement
        .modelSelectionValidations[normalized];
    });
  }
};

/**
 * The sidecar and device a transfer control acts on, or null outside Local
 * mode, where there is no sidecar to address.
 */
const transferTarget = (): {
  sidecarManager: ReturnType<typeof getLocalTranscriptionSidecarManager>;
  preferGpu: boolean;
} | null => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return null;
  }
  return {
    sidecarManager: getLocalTranscriptionSidecarManager(),
    preferGpu: getPreferGpu(state),
  };
};

export const pauseLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  const target = transferTarget();
  if (!target) {
    return;
  }

  try {
    const snapshot = await target.sidecarManager.pauseModelDownload({
      model,
      preferGpu: target.preferGpu,
    });
    produceAppState((draft) => {
      draft.settings.aiTranscription.localModelManagement.modelDownloads[
        model
      ] = snapshot;
    });
  } catch (error) {
    showErrorSnackbar(
      getIntl().formatMessage(COPY.pauseFailed, {
        model,
        error: toErrorMessage(error),
      }),
    );
  }
};

export const cancelLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  const target = transferTarget();
  if (!target) {
    return;
  }

  let cancelled = false;

  try {
    // Ownership has to end before the request leaves: a progress or failure
    // snapshot that lands while the cancel is in flight would otherwise still
    // be applied, so a cancelled transfer could record a failure or revive its
    // own progress bar. A cancel the backend refuses hands ownership back,
    // because that transfer is still running and its reports, its completion
    // and the status refresh they trigger must keep landing.
    const attempt = activeDownloadAttempts.get(model);
    activeDownloadAttempts.delete(model);
    try {
      await target.sidecarManager.cancelModelDownload({
        model,
        preferGpu: target.preferGpu,
      });
      settledWhileCancelling.delete(model);
      cancelled = true;
    } catch (error) {
      // Ownership only comes back if nothing newer took it while the cancel
      // was in flight. Restoring it over a newer attempt would make that
      // attempt's reports look like a stranger's and drop them.
      if (attempt !== undefined && !activeDownloadAttempts.has(model)) {
        activeDownloadAttempts.set(model, attempt);
      }
      // A refusal means the backend has no job left to cancel, so the transfer
      // already ended. Its result landed while the cancel held ownership and
      // was ignored, so it is applied here rather than left on the row as a
      // snapshot that never stops. Only the outcome this cancel displaced is
      // applied: one parked by another attempt describes a transfer that is no
      // longer the one on the row.
      const parked = settledWhileCancelling.get(model);
      // Ownership came back only when nothing newer took it, so this is the
      // test for whether the transfer the outcome describes is still the one
      // on the row. A resume that started during the cancel owns the model
      // now, and applying the older attempt's end would report that live
      // transfer as failed and let Retry start a second one over it.
      const stillOwns =
        attempt !== undefined && activeDownloadAttempts.get(model) === attempt;
      if (parked && parked.attempt === attempt && stillOwns) {
        settledWhileCancelling.delete(model);
        await applySettledTransfer(model, parked.settled);
      }
      throw error;
    }
  } catch (error) {
    showErrorSnackbar(
      getIntl().formatMessage(COPY.cancelFailed, {
        model,
        error: toErrorMessage(error),
      }),
    );
  } finally {
    // A refused cancel leaves the transfer running, so its snapshot has to
    // survive. Clearing it here would let the next Download press start a
    // second attempt over the transfer that never stopped.
    if (cancelled) {
      produceAppState((draft) => {
        delete draft.settings.aiTranscription.localModelManagement
          .modelDownloads[model];
      });
    }
    await refreshLocalTranscriptionModelStatuses({ showErrors: false });
  }
};

export const resumeLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  await downloadLocalTranscriptionModel(model);
};

/**
 * Picks the first downloaded model that validates, after the active model is
 * deleted. The status list leaves every non-selected model unchecked, so a
 * damaged file reports `valid` until it is loaded. Validating here keeps a
 * damaged model from becoming the selected one.
 */
const findFirstValidLocalModel = async ({
  statuses,
  sidecarManager,
  preferGpu,
}: {
  statuses: LocalTranscriptionModelStatusMap;
  sidecarManager: ReturnType<typeof getLocalTranscriptionSidecarManager>;
  preferGpu: boolean;
}): Promise<LocalWhisperModel | null> => {
  // Read live rather than from the caller's snapshot: a delete can start while
  // a candidate is being validated, and the model it removes must not become
  // the selection on the way out.
  const isDeleting = (model: LocalWhisperModel): boolean =>
    Boolean(
      getAppState().settings.aiTranscription.localModelManagement.modelDeletes[
        model
      ],
    ) || hasPendingModelDelete(model);

  for (const model of LOCAL_WHISPER_MODELS) {
    if (!statuses[model]?.downloaded || isDeleting(model)) {
      continue;
    }
    const status = await sidecarManager.getModelStatus({
      model,
      preferGpu,
      validate: true,
    });
    if (status.downloaded && status.valid && !isDeleting(model)) {
      return model;
    }
  }
  return null;
};

export const selectValidLocalTranscriptionFallbackModel =
  async (): Promise<void> => {
    const state = getAppState();
    if (getEffectiveTranscriptionMode(state) !== "local") {
      return;
    }
    const selectionAtStart = state.settings.aiTranscription.modelSize;
    const sequenceAtStart = modelSelectionSequence;
    const model = await findFirstValidLocalModel({
      statuses:
        state.settings.aiTranscription.localModelManagement.modelStatuses,
      sidecarManager: getLocalTranscriptionSidecarManager(),
      preferGpu: getPreferGpu(state),
    });
    if (!model) {
      return;
    }
    // A user choice made while validation awaited must win over the fallback,
    // whether it has committed yet or is still checking.
    if (!selectionStillOurs(sequenceAtStart, selectionAtStart)) {
      return;
    }
    await setPreferredTranscriptionModelSize(model);
  };

export const deleteLocalTranscriptionModel = async (
  model: LocalWhisperModel,
): Promise<LocalTranscriptionModelStatusMap | null> => {
  if (getEffectiveTranscriptionMode(getAppState()) !== "local") {
    return null;
  }
  return await runModelDelete(model);
};

/**
 * Removes the model's files and repoints the selection if it was active.
 *
 * The delete is accepted when the request is made, so this runs regardless of
 * the transcription mode the app is in when the undo window closes. Switching
 * to an API provider must not leave files on disk that the row already
 * promised to remove.
 */
const runModelDelete = async (
  model: LocalWhisperModel,
): Promise<LocalTranscriptionModelStatusMap | null> => {
  const state = getAppState();

  if (state.settings.aiTranscription.localModelManagement.modelDeletes[model]) {
    return null;
  }

  const sidecarManager = getLocalTranscriptionSidecarManager();
  const preferGpu = getPreferGpu(state);

  produceAppState((draft) => {
    draft.settings.aiTranscription.localModelManagement.modelDeletes[model] =
      true;
  });

  try {
    await sidecarManager.deleteModel({ model, preferGpu });
    activeDownloadAttempts.delete(model);

    // The backend confirmed the files are gone, so the row must stop reporting
    // them as installed even if the status refresh below fails. The download
    // snapshot goes with the artifact: a failure kept from an earlier attempt
    // would otherwise take over the row once the status read cleared.
    produceAppState((draft) => {
      const management = draft.settings.aiTranscription.localModelManagement;
      management.modelStatuses[model] = {
        model,
        downloaded: false,
        valid: false,
        checked: false,
        fileBytes: null,
        validationError: null,
      };
      delete management.modelDownloads[model];
    });

    const activeModel = normalizeLocalWhisperModel(
      getAppState().settings.aiTranscription.modelSize,
    );
    if (activeModel === model) {
      // Pick a replacement before the refresh, so the refresh validates the
      // model that will actually be used. No valid candidate leaves the saved
      // selection in place, and the row reports it as not installed.
      await selectValidLocalTranscriptionFallbackModel();
    }

    return await refreshLocalTranscriptionModelStatuses({ showErrors: false });
  } catch (error) {
    // The artifact is still on disk; the row keeps its installed state.
    showErrorSnackbar(`Unable to delete '${model}' model: ${error}`);
    return null;
  } finally {
    produceAppState((draft) => {
      draft.settings.aiTranscription.localModelManagement.modelDeletes[model] =
        false;
    });
  }
};

/** Cancels a pending delete and puts the row back. Returns false if none. */
export const undoLocalTranscriptionModelDelete = (
  model: LocalWhisperModel,
): boolean => {
  const timer = pendingModelDeletes.get(model);
  if (timer === undefined) {
    return false;
  }
  clearTimeout(timer);
  pendingModelDeletes.delete(model);
  clearDeletePendingFlag(model);
  return true;
};

/**
 * Asks for a model to be deleted after the undo window, and offers Undo.
 *
 * The row keeps its installed state for the whole window, so a model the
 * person still has on disk is never drawn as gone while the files are there.
 * Returns false when the request cannot be honoured: not in local mode, a
 * delete already pending, or one already running.
 */
export const requestLocalTranscriptionModelDelete = (
  model: LocalWhisperModel,
): boolean => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return false;
  }
  const management = state.settings.aiTranscription.localModelManagement;
  if (
    management.modelDeletes[model] ||
    hasPendingModelDelete(model) ||
    isLocalTranscriptionModelDownloadInProgress(
      management.modelDownloads[model],
    )
  ) {
    // A transfer owns the files until it settles, so a delete waits for it
    // rather than racing the sidecar for the same bytes.
    return false;
  }

  produceAppState((draft) => {
    draft.settings.aiTranscription.localModelManagement.modelDeletes[model] =
      true;
  });

  const timer = setTimeout(() => {
    // The delete action refuses while the flag is set, so the flag is cleared
    // first and set again by the delete itself. Clearing it before the call
    // keeps the window between the two from accepting a second request.
    clearDeletePendingFlag(model);
    pendingModelDeletes.delete(model);
    runModelDelete(model).catch((error: unknown) => {
      // The delete reports its own failures, so a rejection here means it could
      // not start at all. Say so rather than drop an accepted request.
      showErrorSnackbar(toErrorMessage(error));
    });
  }, MODEL_DELETE_UNDO_MS);
  pendingModelDeletes.set(model, timer);

  const intl = getIntl();
  const label = intl.formatMessage(LOCAL_MODEL_SHORT_LABELS[model]);
  showSnackbar(intl.formatMessage(COPY.deletePending, { model: label }), {
    mode: "info",
    duration: MODEL_DELETE_UNDO_MS,
    action: {
      label: intl.formatMessage(COPY.deleteUndo),
      expiresAt: Date.now() + MODEL_DELETE_UNDO_MS,
      onClick: () => {
        undoLocalTranscriptionModelDelete(model);
      },
    },
  });
  return true;
};
