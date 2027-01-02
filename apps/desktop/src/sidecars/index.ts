import { invoke } from "@tauri-apps/api/core";
import {
  supportsGpuTranscriptionDevice,
  type LocalWhisperModel,
  LOCAL_WHISPER_MODELS,
} from "../utils/local-transcription.utils";
import { getLogger } from "../utils/log.utils";
import { type GpuInfo } from "../types/gpu.types";
import {
  LocalTranscriptionSidecar,
  SidecarRequestError,
  type LocalSidecarDevice,
  type LocalSidecarDownloadSnapshot,
  type LocalSidecarModelStatus,
  type LocalSidecarStreamingSession,
  type LocalSidecarStreamingSessionInput,
  type LocalSidecarTranscribeInput,
  type LocalSidecarTranscribeOutput,
} from "./local-transcription.sidecar";
import { toErrorMessage } from "./sidecar.utils";

export type {
  LocalSidecarDevice,
  LocalSidecarDownloadSnapshot,
  LocalSidecarModelStatus,
} from "./local-transcription.sidecar";

/** What the renderer asks of the transcription sidecar, whoever implements it. */
export type LocalTranscriptionSidecarManager = {
  listAvailableDevices(): Promise<LocalSidecarDevice[]>;
  getBaseUrl(): Promise<string>;
  acquireActivationLease(): Promise<() => void>;
  prepareVoiceActivation(): Promise<void>;
  listModelStatuses(options: {
    preferGpu: boolean;
    validate?: boolean;
    models?: LocalWhisperModel[];
  }): Promise<Record<LocalWhisperModel, LocalSidecarModelStatus>>;
  getModelStatus(options: {
    model: LocalWhisperModel;
    preferGpu: boolean;
    validate?: boolean;
  }): Promise<LocalSidecarModelStatus>;
  downloadModel(options: {
    model: LocalWhisperModel;
    preferGpu: boolean;
    onProgress?: (snapshot: LocalSidecarDownloadSnapshot) => void;
  }): Promise<LocalSidecarModelStatus | null>;
  /**
   * Whether another caller is waiting on this model's transfer. The sidecar runs
   * one job per model, so a cancel stops it for every caller.
   */
  hasOtherDownloadConsumer(model: LocalWhisperModel): boolean;
  pauseModelDownload(options: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarDownloadSnapshot>;
  cancelModelDownload(options: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarDownloadSnapshot>;
  deleteModel(options: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarModelStatus>;
  transcribe(
    input: LocalSidecarTranscribeInput,
  ): Promise<LocalSidecarTranscribeOutput>;
  createStreamingSession(
    input: LocalSidecarStreamingSessionInput,
  ): Promise<LocalSidecarStreamingSession>;
};

class LocalTranscriptionSidecarFacade implements LocalTranscriptionSidecarManager {
  private readonly cpuSidecar = new LocalTranscriptionSidecar("cpu");
  private readonly gpuSidecar = new LocalTranscriptionSidecar("gpu");
  private gpuUnavailable = false;
  private gpuDetection: Promise<boolean> | null = null;
  private readonly downloadOwners = new Map<
    LocalWhisperModel,
    LocalTranscriptionSidecar
  >();
  /**
   * Counts the callers waiting on a model's download. The sidecar runs one job
   * per model, so a second caller joins the first; cancelling that job stops it
   * for every caller, which is why a caller must ask before it cancels.
   */
  private readonly downloadConsumers = new Map<LocalWhisperModel, number>();

  /**
   * Detects whether the machine actually has a GPU the transcription sidecar
   * can use. Cached: spawning the GPU binary on machines with no GPU (the
   * user's logs showed an empty GPU enumeration) wasted ~20s per boot on a
   * doomed health check before falling back to CPU.
   */
  private async detectGpu(): Promise<boolean> {
    this.gpuDetection ??= (async () => {
      try {
        const gpus = await invoke<GpuInfo[]>("list_gpus");
        return gpus.some(
          (info) =>
            info.backend === "Vulkan" && info.deviceType === "DiscreteGpu",
        );
      } catch (error) {
        getLogger().verbose(
          `[local-sidecar] GPU detection failed (${toErrorMessage(error)}), assuming CPU-only`,
        );
        return false;
      }
    })();
    return await this.gpuDetection;
  }

  private async gpuIsUsable(): Promise<boolean> {
    return (
      supportsGpuTranscriptionDevice() &&
      !this.gpuUnavailable &&
      (await this.detectGpu())
    );
  }

  async listAvailableDevices(): Promise<LocalSidecarDevice[]> {
    await this.cpuSidecar.ensureStarted();
    const cpuDevices = await this.cpuSidecar.listDevices();
    const devices = [...cpuDevices];

    if (await this.gpuIsUsable()) {
      try {
        await this.gpuSidecar.ensureStarted();
        const gpuDevices = await this.gpuSidecar.listDevices();
        devices.push(...gpuDevices);
      } catch (error) {
        this.markGpuUnavailable(error);
      }
    }

    return devices;
  }

  async getBaseUrl(): Promise<string> {
    const runtime = await this.cpuSidecar.ensureStarted();
    return runtime.baseUrl;
  }

  /**
   * Pins the CPU sidecar for the lifetime of the voice activation worker, so a
   * long silence cannot idle-dispose the process its segments are posted to.
   * Returns a release function (safe to call multiple times).
   */
  async acquireActivationLease(): Promise<() => void> {
    await this.cpuSidecar.ensureStarted();
    return this.cpuSidecar.acquireActivityLease();
  }

  /** Installs the voice activation detector before a stream is opened. */
  async prepareVoiceActivation(): Promise<void> {
    await this.cpuSidecar.prepareVoiceActivation();
  }

  async listModelStatuses({
    preferGpu,
    validate = true,
    models = LOCAL_WHISPER_MODELS,
  }: {
    preferGpu: boolean;
    validate?: boolean;
    models?: LocalWhisperModel[];
  }): Promise<Record<LocalWhisperModel, LocalSidecarModelStatus>> {
    const sidecar = await this.resolveRuntime(preferGpu);
    return await sidecar.listModelStatuses(models, validate);
  }

  async getModelStatus({
    model,
    preferGpu,
    validate = true,
  }: {
    model: LocalWhisperModel;
    preferGpu: boolean;
    validate?: boolean;
  }): Promise<LocalSidecarModelStatus> {
    const sidecar = await this.resolveRuntime(preferGpu);
    return await sidecar.getModelStatus(model, validate);
  }

  async downloadModel({
    model,
    preferGpu,
    onProgress,
  }: {
    model: LocalWhisperModel;
    preferGpu: boolean;
    onProgress?: (snapshot: LocalSidecarDownloadSnapshot) => void;
  }): Promise<LocalSidecarModelStatus | null> {
    const sidecar =
      this.downloadOwners.get(model) ?? (await this.resolveRuntime(preferGpu));
    this.downloadOwners.set(model, sidecar);
    this.downloadConsumers.set(
      model,
      (this.downloadConsumers.get(model) ?? 0) + 1,
    );

    try {
      const status = await sidecar.downloadModel(model, onProgress);
      if (status) {
        this.downloadOwners.delete(model);
      }
      return status;
    } catch (error) {
      this.downloadOwners.delete(model);
      throw error;
    } finally {
      const remaining = (this.downloadConsumers.get(model) ?? 1) - 1;
      if (remaining > 0) {
        this.downloadConsumers.set(model, remaining);
      } else {
        this.downloadConsumers.delete(model);
      }
    }
  }

  /**
   * Whether a caller other than the one asking is also waiting on this model's
   * download. A shared transfer belongs to every caller, so one of them must
   * not cancel it.
   */
  hasOtherDownloadConsumer(model: LocalWhisperModel): boolean {
    return (this.downloadConsumers.get(model) ?? 0) > 1;
  }

  async pauseModelDownload({
    model,
    preferGpu,
  }: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarDownloadSnapshot> {
    const sidecar =
      this.downloadOwners.get(model) ?? (await this.resolveRuntime(preferGpu));
    return await sidecar.pauseDownload(model);
  }

  async cancelModelDownload({
    model,
    preferGpu,
  }: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarDownloadSnapshot> {
    const sidecar =
      this.downloadOwners.get(model) ?? (await this.resolveRuntime(preferGpu));
    try {
      return await sidecar.cancelDownload(model);
    } finally {
      this.downloadOwners.delete(model);
      this.cpuSidecar.invalidateModelReadiness(model);
      this.gpuSidecar.invalidateModelReadiness(model);
    }
  }

  async deleteModel({
    model,
    preferGpu,
  }: {
    model: LocalWhisperModel;
    preferGpu: boolean;
  }): Promise<LocalSidecarModelStatus> {
    const sidecar = await this.resolveRuntime(preferGpu);
    const result = await sidecar.deleteModel(model);
    this.cpuSidecar.invalidateModelReadiness(model);
    this.gpuSidecar.invalidateModelReadiness(model);
    return result;
  }

  async transcribe(
    input: LocalSidecarTranscribeInput,
  ): Promise<LocalSidecarTranscribeOutput> {
    const sidecar = await this.resolveRuntime(input.preferGpu);

    try {
      return await sidecar.transcribe(input);
    } catch (error) {
      if (
        input.preferGpu &&
        sidecar === this.gpuSidecar &&
        this.shouldFallbackToCpu(error)
      ) {
        this.markGpuUnavailable(error);
        return await this.cpuSidecar.transcribe({
          ...input,
          deviceId: undefined,
        });
      }

      throw error;
    }
  }

  async createStreamingSession(
    input: LocalSidecarStreamingSessionInput,
  ): Promise<LocalSidecarStreamingSession> {
    const sidecar = await this.resolveRuntime(input.preferGpu);

    try {
      return await sidecar.createStreamingSession(input);
    } catch (error) {
      if (
        input.preferGpu &&
        sidecar === this.gpuSidecar &&
        this.shouldFallbackToCpu(error)
      ) {
        this.markGpuUnavailable(error);
        return await this.cpuSidecar.createStreamingSession({
          ...input,
          deviceId: undefined,
        });
      }

      throw error;
    }
  }

  private async resolveRuntime(
    preferGpu: boolean,
  ): Promise<LocalTranscriptionSidecar> {
    if (preferGpu && (await this.gpuIsUsable())) {
      try {
        await this.gpuSidecar.ensureStarted();
        return this.gpuSidecar;
      } catch (error) {
        this.markGpuUnavailable(error);
      }
    }

    await this.cpuSidecar.ensureStarted();
    return this.cpuSidecar;
  }

  private shouldFallbackToCpu(error: unknown): boolean {
    if (error instanceof SidecarRequestError) {
      return error.status === undefined;
    }

    const message = toErrorMessage(error).toLowerCase();
    return message.includes("sidecar") || message.includes("request failed");
  }

  private markGpuUnavailable(error: unknown): void {
    this.gpuUnavailable = true;
    getLogger().warning(
      `[local-sidecar:gpu] unavailable, falling back to CPU (${toErrorMessage(error)})`,
    );
  }
}

let localTranscriptionFacade: LocalTranscriptionSidecarManager | null = null;
let localTranscriptionOverride: LocalTranscriptionSidecarManager | null = null;

/**
 * Replaces the sidecar manager. Only the simulated desktop calls this, because
 * it has no sidecar process to spawn and its catalogue rows read their state
 * from `listModelStatuses`. A real build never sets it.
 */
export const setLocalTranscriptionSidecarManager = (
  manager: LocalTranscriptionSidecarManager | null,
): void => {
  localTranscriptionOverride = manager;
};

export const getLocalTranscriptionSidecarManager =
  (): LocalTranscriptionSidecarManager => {
    if (localTranscriptionOverride) {
      return localTranscriptionOverride;
    }
    localTranscriptionFacade ??= new LocalTranscriptionSidecarFacade();
    return localTranscriptionFacade;
  };
