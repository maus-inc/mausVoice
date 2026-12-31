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
import { showErrorSnackbar } from "./app.actions";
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

type SettledTransfer =
  { outcome: "completed" } | { outcome: "failed"; message: string };

/**
 * What a transfer reported while a cancel held its ownership.
 *
 * The cancel takes ownership before its request leaves, so a poll that lands
 * mid-cancel is ignored. When the backend refuses the cancel because the job
 * already ended, ownership comes back but the result is gone. Parking it here
 * lets that cancel apply the real outcome instead of leaving the row on a
 * snapshot that never stopped.
 */
const settledWhileCancelling = new Map<LocalWhisperModel, SettledTransfer>();

const settledTransfer = (
  finalStatus: LocalSidecarModelStatus | null,
): SettledTransfer => {
  if (!finalStatus?.downloaded) {
    return {
      outcome: "failed",
      message: "The download stopped before the model finished.",
    };
  }
  return finalStatus.valid
    ? { outcome: "completed" }
    : {
        outcome: "failed",
        message: "The download finished but the model could not be loaded.",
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

const applySettledTransfer = async (
  model: LocalWhisperModel,
  settled: SettledTransfer,
): Promise<void> => {
  if (settled.outcome === "failed") {
    recordDownloadFailure(model, settled.message);
  } else {
    produceAppState((draft) => {
      delete draft.settings.aiTranscription.localModelManagement.modelDownloads[
        model
      ];
    });
  }
  await refreshLocalTranscriptionModelStatuses({ showErrors: false });
};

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

export const downloadLocalTranscriptionModel = async (
  model: LocalWhisperModel,
): Promise<void> => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return;
  }

  const existingDownload =
    state.settings.aiTranscription.localModelManagement.modelDownloads[model];
  if (isLocalTranscriptionModelDownloadInProgress(existingDownload)) {
    return;
  }

  const sidecarManager = getLocalTranscriptionSidecarManager();
  const preferGpu = getPreferGpu(state);
  const attempt = Symbol(model);
  activeDownloadAttempts.set(model, attempt);
  settledWhileCancelling.delete(model);
  const ownsAttempt = (): boolean =>
    activeDownloadAttempts.get(model) === attempt;

  try {
    const finalStatus = await sidecarManager.downloadModel({
      model,
      preferGpu,
      onProgress: (snapshot) => {
        // A cancel ends ownership before its request leaves, so a report that
        // was already in flight cannot revive the row it was cancelled from.
        if (ownsAttempt()) {
          applyDownloadProgress(model, snapshot);
        }
      },
    });

    if (!ownsAttempt()) {
      settledWhileCancelling.set(model, settledTransfer(finalStatus));
      return;
    }

    if (finalStatus?.downloaded && finalStatus?.valid) {
      produceAppState((draft) => {
        delete draft.settings.aiTranscription.localModelManagement
          .modelDownloads[model];
      });
      await refreshLocalTranscriptionModelStatuses({ showErrors: false });
    }
  } catch (error) {
    if (!ownsAttempt()) {
      settledWhileCancelling.set(model, {
        outcome: "failed",
        message: toErrorMessage(error),
      });
      return;
    }
    const current =
      getAppState().settings.aiTranscription.localModelManagement
        .modelDownloads[model];
    if (current?.status === "paused" || current?.status === "canceled") {
      return;
    }

    const message = toErrorMessage(error);
    const transferCompleted = recordDownloadFailure(model, message);
    await refreshLocalTranscriptionModelStatuses({ showErrors: false });
    showErrorSnackbar(
      transferCompleted
        ? `The '${model}' model downloaded but could not be loaded: ${message}`
        : `Unable to download '${model}' model: ${message}`,
    );
  } finally {
    if (ownsAttempt()) {
      activeDownloadAttempts.delete(model);
    }
  }
};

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
    showErrorSnackbar("Download this model before selecting it.");
    return false;
  }

  if (status.checked && !status.valid) {
    showErrorSnackbar(
      "This model did not pass its check. Download it again before selecting it.",
    );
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
          `'${normalized}' did not pass its check and was not selected.`,
      );
      return false;
    }

    // Two rules decide this, and both must hold. The sequence keeps a choice
    // made after this one started from being replaced by it. The saved model
    // keeps an automatic fallback that landed mid-check from being replaced.
    if (sequence !== modelSelectionSequence) {
      return false;
    }
    if (getAppState().settings.aiTranscription.modelSize !== selectionAtStart) {
      return false;
    }

    await setPreferredTranscriptionModelSize(normalized);
    return true;
  } catch (error) {
    showErrorSnackbar(
      `Unable to check '${normalized}' model: ${toErrorMessage(error)}`,
    );
    return false;
  } finally {
    produceAppState((draft) => {
      delete draft.settings.aiTranscription.localModelManagement
        .modelSelectionValidations[normalized];
    });
  }
};

const applyTransferControl = async (
  model: LocalWhisperModel,
  control: "pause" | "cancel",
): Promise<void> => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return;
  }

  const sidecarManager = getLocalTranscriptionSidecarManager();
  const preferGpu = getPreferGpu(state);
  let cancelled = false;

  try {
    if (control === "pause") {
      const snapshot = await sidecarManager.pauseModelDownload({
        model,
        preferGpu,
      });
      produceAppState((draft) => {
        draft.settings.aiTranscription.localModelManagement.modelDownloads[
          model
        ] = snapshot;
      });
      return;
    }
    // Ownership has to end before the request leaves: a progress or failure
    // snapshot that lands while the cancel is in flight would otherwise still
    // be applied, so a cancelled transfer could record a failure or revive its
    // own progress bar. A cancel the backend refuses hands ownership back,
    // because that transfer is still running and its reports, its completion
    // and the status refresh they trigger must keep landing.
    const attempt = activeDownloadAttempts.get(model);
    activeDownloadAttempts.delete(model);
    try {
      await sidecarManager.cancelModelDownload({ model, preferGpu });
      settledWhileCancelling.delete(model);
      cancelled = true;
    } catch (error) {
      if (attempt !== undefined) {
        activeDownloadAttempts.set(model, attempt);
      }
      // A refusal means the backend has no job left to cancel, so the transfer
      // already ended. Its result landed while the cancel held ownership and
      // was ignored, so it is applied here rather than left on the row as a
      // snapshot that never stops.
      const settled = settledWhileCancelling.get(model);
      if (settled) {
        settledWhileCancelling.delete(model);
        await applySettledTransfer(model, settled);
      }
      throw error;
    }
  } catch (error) {
    showErrorSnackbar(
      `Unable to ${control} download for '${model}': ${toErrorMessage(error)}`,
    );
  } finally {
    if (control === "cancel") {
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
  }
};

export const pauseLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  await applyTransferControl(model, "pause");
};

export const cancelLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  await applyTransferControl(model, "cancel");
};

export const resumeLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  await downloadLocalTranscriptionModel(model);
};

export const deleteLocalTranscriptionModel = async (
  model: LocalWhisperModel,
): Promise<LocalTranscriptionModelStatusMap | null> => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return null;
  }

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
  for (const model of LOCAL_WHISPER_MODELS) {
    if (!statuses[model]?.downloaded) {
      continue;
    }
    const status = await sidecarManager.getModelStatus({
      model,
      preferGpu,
      validate: true,
    });
    if (status.downloaded && status.valid) {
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
    if (modelSelectionSequence !== sequenceAtStart) {
      return;
    }
    if (getAppState().settings.aiTranscription.modelSize !== selectionAtStart) {
      return;
    }
    await setPreferredTranscriptionModelSize(model);
  };
