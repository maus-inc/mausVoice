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
 * The row states the simulated desktop starts from, so a capture shows the
 * catalogue's real states instead of ten rows that never finish checking.
 *
 * Every entry names the state the sidecar would report. A model listed here as
 * downloading keeps a progress bar that moves, so a recording of the surface
 * shows the bar it exists to show.
 */
type SeededState =
  | { kind: "installed" }
  | { kind: "downloading"; progress: number }
  | { kind: "paused"; progress: number };

const initialSeed = (): Partial<Record<LocalWhisperModel, SeededState>> => ({
  tiny: { kind: "installed" },
  base: { kind: "installed" },
  "sense-voice": { kind: "downloading", progress: 0.42 },
  small: { kind: "paused", progress: 0.68 },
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

const SNAPSHOT_STATUS: Record<
  SeededState["kind"],
  LocalSidecarDownloadSnapshot["status"]
> = {
  installed: "completed",
  downloading: "running",
  paused: "paused",
};

const snapshot = (
  model: LocalWhisperModel,
  state: SeededState,
): LocalSidecarDownloadSnapshot => {
  const progress = state.kind === "installed" ? 1 : state.progress;
  return {
    jobId: `preview-${model}`,
    model,
    status: SNAPSHOT_STATUS[state.kind],
    bytesDownloaded: Math.round(localModelFileBytes(model) * progress),
    totalBytes: localModelFileBytes(model),
    progress,
    error: null,
  };
};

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
  const manager: LocalTranscriptionSidecarManager = {
    listAvailableDevices: async () => [{ id: "cpu", name: "CPU", mode: "cpu" }],
    getBaseUrl: async () => "http://127.0.0.1:0",
    acquireActivationLease: async () => () => undefined,
    prepareVoiceActivation: async () => undefined,
    listModelStatuses: async ({ models = LOCAL_WHISPER_MODELS }) =>
      Object.fromEntries(
        models.map((model) => {
          const seeded = SEED[model];
          return [model, status(model, seeded?.kind === "installed")] as const;
        }),
      ) as Record<LocalWhisperModel, LocalSidecarModelStatus>,
    getModelStatus: async ({ model }) =>
      status(model, SEED[model]?.kind === "installed"),
    downloadModel: async ({ model, onProgress }) => {
      for (let step = 1; step <= 5; step += 1) {
        const progress = Math.min(1, step / 5);
        SEED[model] = { kind: "downloading", progress };
        onProgress?.(snapshot(model, { kind: "downloading", progress }));
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      SEED[model] = { kind: "installed" };
      return status(model, true);
    },
    pauseModelDownload: async ({ model }) => {
      const state: SeededState = { kind: "paused", progress: 0.5 };
      SEED[model] = state;
      return snapshot(model, state);
    },
    cancelModelDownload: async ({ model }) => {
      delete SEED[model];
      return {
        ...snapshot(model, { kind: "downloading", progress: 0 }),
        status: "canceled",
      };
    },
    deleteModel: async ({ model }) => {
      delete SEED[model];
      return status(model, false);
    },
    transcribe: async () => refused("run transcription"),
    createStreamingSession: async () => refused("open a streaming session"),
  };
  setLocalTranscriptionSidecarManager(manager);
};
