import type { AppState } from "../state/app.state";
import { CPU_DEVICE_VALUE } from "../types/ai.types";
import {
  createEmptyLocalTranscriptionModelStatusMap,
  isLocalTranscriptionModelDownloadInProgress,
  type LocalTranscriptionModelStatusMap,
} from "../state/settings.state";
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
    draft.settings.aiTranscription.localModelManagement.modelStatusesError =
      null;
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
    const message = error instanceof Error ? error.message : String(error);
    const current = applyModelStatusRefresh(refreshGeneration, (management) => {
      management.modelStatuses = createEmptyLocalTranscriptionModelStatusMap();
      management.modelStatusesLoaded = false;
      management.modelStatusesError = message;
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

  try {
    const finalStatus = await sidecarManager.downloadModel({
      model,
      preferGpu,
      onProgress: (snapshot) => {
        produceAppState((draft) => {
          if (snapshot.status === "canceled") {
            delete draft.settings.aiTranscription.localModelManagement
              .modelDownloads[model];
          } else {
            draft.settings.aiTranscription.localModelManagement.modelDownloads[
              model
            ] = snapshot;
          }
        });
      },
    });

    if (finalStatus?.downloaded && finalStatus?.valid) {
      produceAppState((draft) => {
        delete draft.settings.aiTranscription.localModelManagement
          .modelDownloads[model];
      });
      await refreshLocalTranscriptionModelStatuses({ showErrors: false });
    }
  } catch (error) {
    const current =
      getAppState().settings.aiTranscription.localModelManagement
        .modelDownloads[model];
    if (current?.status !== "paused" && current?.status !== "canceled") {
      produceAppState((draft) => {
        delete draft.settings.aiTranscription.localModelManagement
          .modelDownloads[model];
      });
      showErrorSnackbar(`Unable to download '${model}' model: ${error}`);
    }
  }
};

export const pauseLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return;
  }

  const sidecarManager = getLocalTranscriptionSidecarManager();
  const preferGpu = getPreferGpu(state);

  try {
    const snapshot = await sidecarManager.pauseModelDownload({
      model,
      preferGpu,
    });
    produceAppState((draft) => {
      draft.settings.aiTranscription.localModelManagement.modelDownloads[
        model
      ] = snapshot;
    });
  } catch (error) {
    showErrorSnackbar(`Unable to pause download for '${model}': ${error}`);
  }
};

export const resumeLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  await downloadLocalTranscriptionModel(model);
};

export const cancelLocalTranscriptionModelDownload = async (
  model: LocalWhisperModel,
): Promise<void> => {
  const state = getAppState();
  if (getEffectiveTranscriptionMode(state) !== "local") {
    return;
  }

  const sidecarManager = getLocalTranscriptionSidecarManager();
  const preferGpu = getPreferGpu(state);

  try {
    await sidecarManager.cancelModelDownload({
      model,
      preferGpu,
    });
  } catch (error) {
    showErrorSnackbar(`Unable to cancel download for '${model}': ${error}`);
  } finally {
    produceAppState((draft) => {
      delete draft.settings.aiTranscription.localModelManagement.modelDownloads[
        model
      ];
    });
    await refreshLocalTranscriptionModelStatuses({ showErrors: false });
  }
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
    return await refreshLocalTranscriptionModelStatuses({ showErrors: false });
  } catch (error) {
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
    const model = await findFirstValidLocalModel({
      statuses:
        state.settings.aiTranscription.localModelManagement.modelStatuses,
      sidecarManager: getLocalTranscriptionSidecarManager(),
      preferGpu: getPreferGpu(state),
    });
    if (!model) {
      return;
    }
    // A user choice made while validation awaited must win over the fallback.
    if (getAppState().settings.aiTranscription.modelSize !== selectionAtStart) {
      return;
    }
    await setPreferredTranscriptionModelSize(model);
  };
