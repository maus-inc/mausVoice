import {
  setLocalTranscriptionSidecarManager,
  type LocalTranscriptionSidecarManager,
} from "../sidecars";
import type {
  LocalSidecarDownloadSnapshot,
  LocalSidecarModelStatus,
} from "../sidecars/local-transcription.sidecar";
import {
  LOCAL_WHISPER_MODELS,
  localModelFileBytes,
  type LocalWhisperModel,
} from "../utils/local-transcription.utils";

/**
 * The row states the simulated desktop starts from.
 *
 * Only installed states are seeded. The manager contract has no read path for a
 * transfer, so a seeded download or pause would never reach the catalogue: the
 * store's transfer map fills from download, pause and cancel calls, and the
 * status read answers `downloaded` alone. A capture of a running transfer starts
 * one by pressing Download, which is the same path a person takes.
 */
type SeededState = { kind: "installed" };

const initialSeed = (): Partial<Record<LocalWhisperModel, SeededState>> => ({
  tiny: { kind: "installed" },
  base: { kind: "installed" },
});

const status = (
  model: LocalWhisperModel,
  downloaded: boolean,
): LocalSidecarModelStatus => ({
  model,
  downloaded,
  valid: downloaded,
  checked: downloaded,
  fileBytes: downloaded ? localModelFileBytes(model) : null,
  validationError: null,
});

const snapshot = (
  model: LocalWhisperModel,
  state: {
    status: LocalSidecarDownloadSnapshot["status"];
    progress: number;
  },
): LocalSidecarDownloadSnapshot => ({
  jobId: `preview-${model}`,
  model,
  status: state.status,
  bytesDownloaded: Math.round(localModelFileBytes(model) * state.progress),
  totalBytes: localModelFileBytes(model),
  progress: state.progress,
  error: null,
});

const refused = (what: string): never => {
  throw new Error(`The simulated desktop does not ${what}.`);
};

/**
 * A sidecar that answers from the seed above.
 *
 * The catalogue reads its rows from the sidecar on mount, and the simulated
 * desktop has no process to spawn: the bridge returns null for the spawn call,
 * the startup wait times out, and the refresh's failure path clears every row
 * to `Checking`. Seeding the read is the only way a capture shows real states,
 * and weakening the product's failure path to make a fixture look right would
 * hide a real one.
 */
export const installPreviewLocalSidecar = (): void => {
  // A fresh seed per install, so the toolbar's reset shows the same states it
  // showed on the first boot.
  const SEED = initialSeed();
  // Each transfer owns its model until it settles. Pause, cancel and delete
  // bump the counter, so a loop already inside its wait cannot write progress
  // over the state the person just asked for, nor install the model afterwards.
  const attempts = new Map<LocalWhisperModel, number>();
  const progressByModel = new Map<LocalWhisperModel, number>();
  const supersede = (model: LocalWhisperModel): void => {
    attempts.set(model, (attempts.get(model) ?? 0) + 1);
  };
  const currentProgress = (model: LocalWhisperModel): number =>
    progressByModel.get(model) ?? 0;
  const isInstalled = (model: LocalWhisperModel): boolean =>
    SEED[model] !== undefined;

  const manager: LocalTranscriptionSidecarManager = {
    listAvailableDevices: async () => [{ id: "cpu", name: "CPU", mode: "cpu" }],
    getBaseUrl: async () => "http://127.0.0.1:0",
    acquireActivationLease: async () => () => undefined,
    prepareVoiceActivation: async () => undefined,
    listModelStatuses: async ({ models = LOCAL_WHISPER_MODELS }) =>
      Object.fromEntries(
        models.map((model) => [model, status(model, isInstalled(model))]),
      ) as Record<LocalWhisperModel, LocalSidecarModelStatus>,
    getModelStatus: async ({ model }) => status(model, isInstalled(model)),
    // Nothing else in the simulated desktop waits on a transfer, so a cancel
    // there stops only the caller that asked for it.
    hasOtherDownloadConsumer: () => false,
    downloadModel: async ({ model, onProgress }) => {
      const attempt = (attempts.get(model) ?? 0) + 1;
      attempts.set(model, attempt);
      for (let step = 1; step <= 5; step += 1) {
        const progress = step / 5;
        progressByModel.set(model, progress);
        onProgress?.(snapshot(model, { status: "running", progress }));
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (attempts.get(model) !== attempt) {
          return status(model, false);
        }
      }
      SEED[model] = { kind: "installed" };
      progressByModel.delete(model);
      return status(model, true);
    },
    pauseModelDownload: async ({ model }) => {
      supersede(model);
      return snapshot(model, {
        status: "paused",
        progress: currentProgress(model),
      });
    },
    cancelModelDownload: async ({ model }) => {
      supersede(model);
      const progress = currentProgress(model);
      delete SEED[model];
      progressByModel.delete(model);
      return snapshot(model, { status: "canceled", progress });
    },
    deleteModel: async ({ model }) => {
      supersede(model);
      delete SEED[model];
      progressByModel.delete(model);
      return status(model, false);
    },
    transcribe: async () => refused("run transcription"),
    createStreamingSession: async () => refused("open a streaming session"),
  };
  setLocalTranscriptionSidecarManager(manager);
};
