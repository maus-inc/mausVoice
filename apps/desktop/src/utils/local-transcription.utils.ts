import { defineMessage, type MessageDescriptor } from "react-intl";
import { CPU_DEVICE_VALUE } from "../types/ai.types";

export type LocalWhisperModel =
  | "tiny"
  | "base"
  | "small"
  | "medium"
  | "large"
  | "turbo"
  | "parakeet-ctc-0.6b"
  | "parakeet-tdt-0.6b"
  | "canary-1b"
  | "sense-voice";

export type LocalModelCategory = "fast" | "whisper" | "sherpa";

/** The upstream project that publishes a model family. */
export type LocalModelFamily = "whisper" | "parakeet" | "canary" | "sensevoice";

/** The inference runtime that loads a model family. */
export type LocalModelRuntime = "whisper.cpp" | "onnx-runtime" | "sherpa-onnx";

/**
 * A download size as the vendor publishes it, in decimal MB or GB. The unit is
 * part of the value because 1.53 GB must not be rounded to MB and back.
 */
export type LocalModelSize = { value: number; unit: "MB" | "GB" };

export type LocalModelOption = {
  value: LocalWhisperModel;
  label: MessageDescriptor;
  helper: MessageDescriptor;
  category: LocalModelCategory;
};

const DEFAULT_LOCAL_WHISPER_MODEL: LocalWhisperModel = "tiny";

export const LOCAL_WHISPER_MODELS: LocalWhisperModel[] = [
  "parakeet-ctc-0.6b",
  "parakeet-tdt-0.6b",
  "canary-1b",
  "sense-voice",
  "tiny",
  "base",
  "small",
  "medium",
  "turbo",
  "large",
];

type ModelMeta = {
  label: MessageDescriptor;
  helper: MessageDescriptor;
  category: LocalModelCategory;
};

const MODEL_LOOKUP: Record<LocalWhisperModel, ModelMeta> = {
  "parakeet-ctc-0.6b": {
    label: defineMessage({
      defaultMessage: "NVIDIA Parakeet CTC 0.6B (613 MB)",
    }),
    helper: defineMessage({
      defaultMessage: "Ultra-fast English dictation",
    }),
    category: "fast",
  },
  "parakeet-tdt-0.6b": {
    label: defineMessage({
      defaultMessage: "NVIDIA Parakeet TDT 0.6B (670 MB)",
    }),
    helper: defineMessage({
      defaultMessage: "Best English dictation accuracy",
    }),
    category: "fast",
  },
  "canary-1b": {
    label: defineMessage({ defaultMessage: "NVIDIA Canary 1B (1.03 GB)" }),
    helper: defineMessage({
      defaultMessage: "Multilingual, with punctuation and casing",
    }),
    category: "fast",
  },
  "sense-voice": {
    label: defineMessage({ defaultMessage: "SenseVoice (226 MB)" }),
    helper: defineMessage({
      defaultMessage: "Multilingual ASR, no punctuation",
    }),
    category: "sherpa",
  },
  tiny: {
    label: defineMessage({ defaultMessage: "Whisper Tiny (77 MB)" }),
    helper: defineMessage({ defaultMessage: "Fastest, lowest accuracy" }),
    category: "whisper",
  },
  base: {
    label: defineMessage({ defaultMessage: "Whisper Base (148 MB)" }),
    helper: defineMessage({
      defaultMessage: "Great balance of speed and accuracy",
    }),
    category: "whisper",
  },
  small: {
    label: defineMessage({ defaultMessage: "Whisper Small (488 MB)" }),
    helper: defineMessage({
      defaultMessage: "Recommended with GPU acceleration",
    }),
    category: "whisper",
  },
  medium: {
    label: defineMessage({ defaultMessage: "Whisper Medium (1.53 GB)" }),
    helper: defineMessage({ defaultMessage: "Balanced quality and speed" }),
    category: "whisper",
  },
  turbo: {
    label: defineMessage({
      defaultMessage: "Whisper Large v3 Turbo (1.6 GB)",
    }),
    helper: defineMessage({
      defaultMessage: "Fast large model, great accuracy",
    }),
    category: "whisper",
  },
  large: {
    label: defineMessage({ defaultMessage: "Whisper Large v3 (3.1 GB)" }),
    helper: defineMessage({ defaultMessage: "Highest accuracy, requires GPU" }),
    category: "whisper",
  },
};

export const LOCAL_MODEL_OPTIONS: LocalModelOption[] = LOCAL_WHISPER_MODELS.map(
  (value) => ({
    value,
    ...MODEL_LOOKUP[value],
  }),
);

/**
 * What each family runs on, and whether a GPU can accelerate it.
 *
 * Whisper is the only family the GPU sidecar accelerates. Parakeet, Canary and
 * SenseVoice load through ONNX Runtime or sherpa-onnx, which the sidecar runs on
 * the CPU even when the GPU sidecar is selected, so a detected GPU must never
 * relax their fit or label them as GPU accelerated.
 */
const FAMILY_META: Record<
  LocalModelFamily,
  {
    /** The vendor or project name shown beside a model, never translated. */
    label: string;
    /** The runtime shown beside a model, never translated. */
    runtime: LocalModelRuntime;
    languages: MessageDescriptor;
    supportsGpu: boolean;
  }
> = {
  whisper: {
    label: "Whisper",
    runtime: "whisper.cpp",
    languages: defineMessage({ defaultMessage: "Multilingual" }),
    supportsGpu: true,
  },
  parakeet: {
    label: "NVIDIA Parakeet",
    runtime: "onnx-runtime",
    languages: defineMessage({ defaultMessage: "English" }),
    supportsGpu: false,
  },
  canary: {
    label: "NVIDIA Canary",
    runtime: "onnx-runtime",
    languages: defineMessage({
      defaultMessage: "Multilingual, with punctuation and casing",
    }),
    supportsGpu: false,
  },
  sensevoice: {
    label: "SenseVoice",
    runtime: "sherpa-onnx",
    languages: defineMessage({
      defaultMessage: "Chinese, English, Japanese, Korean, Cantonese",
    }),
    supportsGpu: false,
  },
};

const MODEL_FAMILY: Record<LocalWhisperModel, LocalModelFamily> = {
  "parakeet-ctc-0.6b": "parakeet",
  "parakeet-tdt-0.6b": "parakeet",
  "canary-1b": "canary",
  "sense-voice": "sensevoice",
  tiny: "whisper",
  base: "whisper",
  small: "whisper",
  medium: "whisper",
  turbo: "whisper",
  large: "whisper",
};

/**
 * The published download size for each model. These are the same numbers the
 * picker labels and `apps/docs/reference/local-models.md` carry, kept here so a
 * row can show the size on its own line instead of inside the model name.
 */
const MODEL_SIZE: Record<LocalWhisperModel, LocalModelSize> = {
  "parakeet-ctc-0.6b": { value: 613, unit: "MB" },
  "parakeet-tdt-0.6b": { value: 670, unit: "MB" },
  "canary-1b": { value: 1.03, unit: "GB" },
  "sense-voice": { value: 226, unit: "MB" },
  tiny: { value: 77, unit: "MB" },
  base: { value: 148, unit: "MB" },
  small: { value: 488, unit: "MB" },
  medium: { value: 1.53, unit: "GB" },
  turbo: { value: 1.6, unit: "GB" },
  large: { value: 3.1, unit: "GB" },
};

/**
 * The published download size in bytes, so a surface that shows a byte count
 * and the size line cannot disagree about how big a model is.
 */
export const localModelFileBytes = (model: LocalWhisperModel): number => {
  const { value, unit } = MODEL_SIZE[model];
  return Math.round(value * (unit === "GB" ? 1_000_000_000 : 1_000_000));
};

export type LocalModelMeta = ModelMeta & {
  family: LocalModelFamily;
  /** Vendor or project name for the family, as published. */
  familyLabel: string;
  runtime: LocalModelRuntime;
  languages: MessageDescriptor;
  size: LocalModelSize;
  supportsGpu: boolean;
};

/** Everything a surface needs to describe one local model. */
const modelMeta = (model: LocalWhisperModel): LocalModelMeta => {
  const family = MODEL_FAMILY[model];
  const familyMeta = FAMILY_META[family];
  return {
    ...MODEL_LOOKUP[model],
    family,
    familyLabel: familyMeta.label,
    runtime: familyMeta.runtime,
    languages: familyMeta.languages,
    size: MODEL_SIZE[model],
    supportsGpu: familyMeta.supportsGpu,
  };
};

export const LOCAL_MODEL_META = {
  "parakeet-ctc-0.6b": modelMeta("parakeet-ctc-0.6b"),
  "parakeet-tdt-0.6b": modelMeta("parakeet-tdt-0.6b"),
  "canary-1b": modelMeta("canary-1b"),
  "sense-voice": modelMeta("sense-voice"),
  tiny: modelMeta("tiny"),
  base: modelMeta("base"),
  small: modelMeta("small"),
  medium: modelMeta("medium"),
  turbo: modelMeta("turbo"),
  large: modelMeta("large"),
} satisfies Record<LocalWhisperModel, LocalModelMeta>;

/** Whether a GPU can accelerate this model at all. */
export const localModelSupportsGpu = (model: LocalWhisperModel): boolean =>
  LOCAL_MODEL_META[model].supportsGpu;

/**
 * The same models named without their download size.
 *
 * The picker shows the size because choosing a model is choosing what to
 * download. A row that reports the model already on this computer is not
 * offering that choice, and the parenthetical is what pushed the name onto a
 * second line in the Overview at every width the app allows, so one place
 * reads the short name and the catalogue keeps the full one.
 */
export const LOCAL_MODEL_SHORT_LABELS: Record<
  LocalWhisperModel,
  MessageDescriptor
> = {
  "parakeet-ctc-0.6b": defineMessage({
    defaultMessage: "NVIDIA Parakeet CTC 0.6B",
  }),
  "parakeet-tdt-0.6b": defineMessage({
    defaultMessage: "NVIDIA Parakeet TDT 0.6B",
  }),
  "canary-1b": defineMessage({ defaultMessage: "NVIDIA Canary 1B" }),
  "sense-voice": defineMessage({ defaultMessage: "SenseVoice" }),
  tiny: defineMessage({ defaultMessage: "Whisper Tiny" }),
  base: defineMessage({ defaultMessage: "Whisper Base" }),
  small: defineMessage({ defaultMessage: "Whisper Small" }),
  medium: defineMessage({ defaultMessage: "Whisper Medium" }),
  turbo: defineMessage({ defaultMessage: "Whisper Large v3 Turbo" }),
  large: defineMessage({ defaultMessage: "Whisper Large v3" }),
};

// Every canonical model id resolves to itself; legacy/alternate spellings as
// persisted by older builds or entered manually map onto the canonical value.
const CANONICAL_MODEL_ALIASES = Object.fromEntries(
  LOCAL_WHISPER_MODELS.map((model) => [model, model]),
) as Record<string, LocalWhisperModel>;

const LEGACY_MODEL_ALIASES: Record<string, LocalWhisperModel> = {
  "tiny.en": "tiny",
  "base.en": "base",
  "small.en": "small",
  "medium.en": "medium",
  "large-v3": "large",
  "large-turbo": "turbo",
  large_v3_turbo: "turbo",
  "large-v3-turbo": "turbo",
  "parakeet-ctc": "parakeet-ctc-0.6b",
  parakeet_ctc: "parakeet-ctc-0.6b",
  "parakeet_ctc_0.6b": "parakeet-ctc-0.6b",
  "parakeet-tdt": "parakeet-tdt-0.6b",
  parakeet_tdt: "parakeet-tdt-0.6b",
  "parakeet_tdt_0.6b": "parakeet-tdt-0.6b",
  canary: "canary-1b",
  canary_1b: "canary-1b",
  sensevoice: "sense-voice",
  sense_voice: "sense-voice",
  "sense-voice-small": "sense-voice",
  sense_voice_small: "sense-voice",
};

const LOCAL_WHISPER_MODEL_ALIASES: Record<string, LocalWhisperModel> = {
  ...CANONICAL_MODEL_ALIASES,
  ...LEGACY_MODEL_ALIASES,
};

export const normalizeLocalWhisperModel = (
  value: string | null | undefined,
): LocalWhisperModel => {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return DEFAULT_LOCAL_WHISPER_MODEL;
  }
  return Object.hasOwn(LOCAL_WHISPER_MODEL_ALIASES, normalized)
    ? LOCAL_WHISPER_MODEL_ALIASES[normalized]
    : DEFAULT_LOCAL_WHISPER_MODEL;
};

export const isGpuPreferredTranscriptionDevice = (
  device: string | null | undefined,
): boolean => {
  const normalized = device?.trim().toLowerCase();
  if (!normalized) {
    return false;
  }

  return (
    normalized === "gpu" ||
    normalized.startsWith("gpu:") ||
    normalized.startsWith("gpu-")
  );
};

export const supportsGpuTranscriptionDevice = (): boolean => true;

export const normalizeTranscriptionDevice = (
  device: string | null | undefined,
): string => {
  const normalized = device?.trim().toLowerCase();
  if (!normalized) {
    return CPU_DEVICE_VALUE;
  }

  const normalizedLegacyGpu = normalized.replace(/^gpu-(\d+)$/, "gpu:$1");
  const normalizedLegacyCpu = normalizedLegacyGpu.replace(
    /^cpu-(\d+)$/,
    "cpu:$1",
  );

  if (
    normalizedLegacyCpu === CPU_DEVICE_VALUE ||
    normalizedLegacyCpu.startsWith("cpu:")
  ) {
    return normalizedLegacyCpu;
  }

  if (normalizedLegacyCpu === "gpu" || normalizedLegacyCpu.startsWith("gpu:")) {
    return normalizedLegacyCpu;
  }

  return CPU_DEVICE_VALUE;
};

export const getTranscriptionSidecarDeviceId = (
  device: string | null | undefined,
): string | undefined => {
  const normalized = normalizeTranscriptionDevice(device);
  return normalized.includes(":") ? normalized : undefined;
};
