import {
  LOCAL_WHISPER_MODELS,
  type LocalWhisperModel,
} from "../utils/local-transcription.utils";
import type {
  LocalSidecarDevice,
  LocalSidecarDownloadSnapshot,
  LocalSidecarModelStatus,
  LocalSidecarStreamingSession,
  LocalSidecarStreamingSessionInput,
  LocalSidecarTranscribeInput,
  LocalSidecarTranscribeOutput,
} from "../sidecars/local-transcription.sidecar";
import { PreviewOperationError } from "./PreviewOperationError";

// Vite aliases src/sidecars/index.ts -> preview-sidecar.ts in browser preview mode.
// fallow-ignore-next-line unused-type
export type { LocalSidecarDevice } from "../sidecars/local-transcription.sidecar";
// fallow-ignore-next-line unused-type
export type { LocalSidecarDownloadSnapshot } from "../sidecars/local-transcription.sidecar";
// fallow-ignore-next-line unused-type
export type { LocalSidecarModelStatus } from "../sidecars/local-transcription.sidecar";

const PREVIEW_DEVICES: LocalSidecarDevice[] = [
  { id: "cpu", name: "CPU (browser preview)", mode: "cpu" },
];

const emptyStatus = (model: LocalWhisperModel): LocalSidecarModelStatus => ({
  model,
  downloaded: false,
  valid: false,
  checked: true,
  fileBytes: null,
  validationError: null,
});

const rejectPreviewSidecar = (operation: string): Promise<never> =>
  Promise.reject(new PreviewOperationError(`local-sidecar:${operation}`));

/**
 * Browser-preview adapter for the local transcription sidecar. Read-only
 * capability checks return honest empty states so the preview UI loads cleanly
 * without spawning a native binary; mutating or inference calls still reject
 * explicitly via PreviewOperationError.
 */
class PreviewLocalTranscriptionSidecarFacade {
  listAvailableDevices(): Promise<LocalSidecarDevice[]> {
    return Promise.resolve(PREVIEW_DEVICES.map((device) => ({ ...device })));
  }

  getBaseUrl(): Promise<string> {
    return rejectPreviewSidecar("get_base_url");
  }

  acquireActivationLease(): Promise<() => void> {
    return Promise.resolve(() => undefined);
  }

  prepareVoiceActivation(): Promise<void> {
    return Promise.resolve();
  }

  listModelStatuses({
    models = LOCAL_WHISPER_MODELS,
  }: {
    preferGpu: boolean;
    validate?: boolean;
    models?: LocalWhisperModel[];
  }): Promise<Record<LocalWhisperModel, LocalSidecarModelStatus>> {
    return Promise.resolve(
      Object.fromEntries(
        models.map((model) => [model, emptyStatus(model)]),
      ) as Record<LocalWhisperModel, LocalSidecarModelStatus>,
    );
  }

  getModelStatus({
    model,
  }: {
    model: LocalWhisperModel;
    preferGpu: boolean;
    validate?: boolean;
  }): Promise<LocalSidecarModelStatus> {
    return Promise.resolve(emptyStatus(model));
  }

  downloadModel(_input: {
    model: LocalWhisperModel;
    preferGpu: boolean;
    onProgress?: (snapshot: LocalSidecarDownloadSnapshot) => void;
  }): Promise<LocalSidecarModelStatus | null> {
    return rejectPreviewSidecar("download_model");
  }

  pauseModelDownload(_input: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarDownloadSnapshot> {
    return rejectPreviewSidecar("pause_model_download");
  }

  cancelModelDownload(_input: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarDownloadSnapshot> {
    return rejectPreviewSidecar("cancel_model_download");
  }

  deleteModel(_input: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarModelStatus> {
    return rejectPreviewSidecar("delete_model");
  }

  transcribe(
    _input: LocalSidecarTranscribeInput,
  ): Promise<LocalSidecarTranscribeOutput> {
    return rejectPreviewSidecar("transcribe");
  }

  createStreamingSession(
    _input: LocalSidecarStreamingSessionInput,
  ): Promise<LocalSidecarStreamingSession> {
    return rejectPreviewSidecar("create_streaming_session");
  }
}

const previewSidecarFacade = new PreviewLocalTranscriptionSidecarFacade();

// Vite aliases src/sidecars/index.ts -> preview-sidecar.ts in browser preview mode.
// fallow-ignore-next-line unused-export
export const getLocalTranscriptionSidecarManager = () => previewSidecarFacade;
