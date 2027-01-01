import type { GpuInfo } from "../types/gpu.types";
import type { SystemCapabilities } from "../types/system-capabilities.types";
import {
  localModelSupportsGpu,
  type LocalWhisperModel,
} from "./local-transcription.utils";

/**
 * Device-fit tiers for local transcription models, RAM-driven.
 *
 * The GPU raises the ceiling only for a family that can actually use it.
 * Whisper runs through whisper.cpp, which has a GPU build; Parakeet, Canary and
 * SenseVoice load through ONNX Runtime or sherpa-onnx, which the sidecar runs
 * on the CPU even when the GPU sidecar is selected. Relaxing their tier on a GPU
 * promise made the panel imply acceleration those models never receive.
 *
 * Purely advisory: selections are never hard-blocked, but discouraged combos get
 * the strongest wording.
 */
export type ModelFitLevel =
  "recommended" | "acceptable" | "caution" | "discouraged";

const MODEL_TIER: Record<LocalWhisperModel, number> = {
  tiny: 0,
  base: 0,
  "parakeet-ctc-0.6b": 0,
  "parakeet-tdt-0.6b": 1,
  small: 1,
  medium: 2,
  turbo: 2,
  // 1.03 GB sits between small (0.49 GB) and medium (1.53 GB), and the board
  // draws it beside the Whisper sizes it costs the same as, not beside turbo.
  "canary-1b": 1,
  "sense-voice": 1,
  large: 3,
};

/** The discrete Vulkan adapter the transcription GPU sidecar can start on. */
export const getUsableGpu = (
  capabilities: SystemCapabilities | null,
): GpuInfo | null =>
  capabilities?.gpus.find(
    (info) => info.backend === "Vulkan" && info.deviceType === "DiscreteGpu",
  ) ?? null;

const hasUsableGpu = (capabilities: SystemCapabilities | null): boolean =>
  getUsableGpu(capabilities) != null;

/**
 * Highest model tier the device can run from RAM alone: 0 =
 * tiny/base/parakeet-ctc, 1 = small/parakeet-tdt/canary/sense-voice, 2 =
 * medium/turbo, 3 = large.
 *
 * A tier needs roughly twice its model size free once the OS, the app and the
 * transcription buffers are resident. Medium and turbo load 1.0 to 1.7 GB,
 * which is why they ask for 12 GB rather than 8: an 8 GB machine can start one,
 * but not reliably under load. Large loads 3.1 GB and asks for 16.
 */
const getRamModelTier = (capabilities: SystemCapabilities | null): number => {
  const ramGb = capabilities?.ramGb ?? 0;
  if (ramGb < 4) {
    return 0;
  }
  if (ramGb < 12) {
    return 1;
  }
  if (ramGb < 16) {
    return 2;
  }
  return 3;
};

/** The ceiling with a usable GPU relaxing it by one tier. */
export const getDeviceModelTier = (
  capabilities: SystemCapabilities | null,
): number => {
  const tier = getRamModelTier(capabilities);
  return hasUsableGpu(capabilities) ? Math.min(3, tier + 1) : tier;
};

/**
 * The ceiling for one model. Only a model whose runtime the GPU accelerates
 * gets the GPU step, so an ONNX model's fit is judged on RAM alone.
 */
export const getModelDeviceTier = (
  capabilities: SystemCapabilities | null,
  model: LocalWhisperModel,
): number => {
  const tier = getRamModelTier(capabilities);
  if (localModelSupportsGpu(model) && hasUsableGpu(capabilities)) {
    return Math.min(3, tier + 1);
  }
  return tier;
};

export type ModelFit = {
  level: ModelFitLevel;
  /** Difference between the device tier and the model tier (≥0 = fits). */
  tierGap: number;
};

export const getModelFit = (
  capabilities: SystemCapabilities | null,
  model: LocalWhisperModel,
): ModelFit => {
  const deviceTier = getModelDeviceTier(capabilities, model);
  const tierGap = deviceTier - MODEL_TIER[model];

  if (tierGap >= 1) {
    return { level: "recommended", tierGap };
  }
  if (tierGap === 0) {
    return { level: "acceptable", tierGap };
  }
  if (tierGap === -1) {
    return { level: "caution", tierGap };
  }
  return { level: "discouraged", tierGap };
};

/** The best-fitting model for this device (for the advisory chip). */
export const getRecommendedModel = (
  capabilities: SystemCapabilities | null,
): LocalWhisperModel => {
  const deviceTier = getDeviceModelTier(capabilities);
  switch (deviceTier) {
    case 0:
      return "base";
    // Base rather than small: at 8 GB the catalogue warns about every model
    // from medium up, and base is the largest one that fits with headroom.
    case 1:
      return "base";
    case 2:
      return "medium";
    default:
      return hasUsableGpu(capabilities) ? "large" : "turbo";
  }
};

export type HardwareSummary = {
  ramGb: number;
  cpuCores: number;
  /** The adapter the GPU sidecar can use, or null when none was found. */
  gpu: GpuInfo | null;
};

/**
 * The real values a hardware line reports. `null` means the capabilities have
 * not answered, which is distinct from an answered machine with no GPU.
 */
export const getHardwareSummary = (
  capabilities: SystemCapabilities | null,
): HardwareSummary | null => {
  if (!capabilities) {
    return null;
  }
  return {
    ramGb: capabilities.ramGb,
    cpuCores: capabilities.cpuCores,
    gpu: getUsableGpu(capabilities),
  };
};
