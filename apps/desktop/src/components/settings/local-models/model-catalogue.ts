import {
  defineMessage,
  type IntlShape,
  type MessageDescriptor,
} from "react-intl";
import {
  LOCAL_MODEL_META,
  LOCAL_MODEL_SHORT_LABELS,
  LOCAL_WHISPER_MODELS,
  type LocalModelFamily,
  type LocalModelRuntime,
  type LocalModelSize,
  type LocalWhisperModel,
} from "../../../utils/local-transcription.utils";

const RUNTIME_LABELS: Record<LocalModelRuntime, string> = {
  "whisper.cpp": "whisper.cpp (GGML)",
  "onnx-runtime": "ONNX Runtime",
  "sherpa-onnx": "sherpa-onnx",
};

export type LocalModelCatalogueEntry = {
  id: LocalWhisperModel;
  name: MessageDescriptor;
  description: MessageDescriptor;
  family: LocalModelFamily;
  familyLabel: string;
  runtime: LocalModelRuntime;
  runtimeLabel: string;
  languages: MessageDescriptor;
  size: LocalModelSize;
  supportsGpu: boolean;
};

const toCatalogueEntry = (id: LocalWhisperModel): LocalModelCatalogueEntry => {
  const meta = LOCAL_MODEL_META[id];
  return {
    id,
    name: LOCAL_MODEL_SHORT_LABELS[id],
    description: meta.helper,
    family: meta.family,
    familyLabel: meta.familyLabel,
    runtime: meta.runtime,
    runtimeLabel: RUNTIME_LABELS[meta.runtime],
    languages: meta.languages,
    size: meta.size,
    supportsGpu: meta.supportsGpu,
  };
};

/**
 * The download catalogue, in the same family order the picker used: the
 * low-latency NVIDIA and sherpa models first, then the Whisper sizes from
 * smallest to largest. One order means the catalogue and the stored fallback
 * order cannot disagree.
 */
export const LOCAL_MODEL_CATALOGUE: LocalModelCatalogueEntry[] =
  LOCAL_WHISPER_MODELS.map(toCatalogueEntry);

/** `77 MB`, `1.03 GB`. Units stay untranslated; only the number is localised. */
export const formatModelSize = (
  size: LocalModelSize,
  intl: IntlShape,
): string => `${intl.formatNumber(size.value)} ${size.unit}`;

const ACCELERATION_CPU = defineMessage({ defaultMessage: "CPU" });
const ACCELERATION_GPU = defineMessage({ defaultMessage: "GPU" });
const ACCELERATION_CPU_OR_GPU = defineMessage({ defaultMessage: "CPU or GPU" });
const ACCELERATION_CPU_ONLY = defineMessage({ defaultMessage: "CPU only" });

export type ModelAccelerationContext = {
  gpuAvailable: boolean;
  gpuSelected: boolean;
};

/**
 * How this model executes right now. A family the GPU cannot accelerate says so
 * even when a GPU device is selected, which is the honesty the row exists for.
 */
export const getModelAcceleration = (
  entry: LocalModelCatalogueEntry,
  { gpuAvailable, gpuSelected }: ModelAccelerationContext,
): MessageDescriptor => {
  if (!entry.supportsGpu) {
    return ACCELERATION_CPU_ONLY;
  }
  if (gpuSelected) {
    return ACCELERATION_GPU;
  }
  return gpuAvailable ? ACCELERATION_CPU_OR_GPU : ACCELERATION_CPU;
};

/**
 * Matches the query against every fact a row shows. The fields are formatted
 * with the active locale, so a translated product name or language list is
 * searchable too, and nothing about model state is touched.
 */
export const filterModelCatalogue = (
  entries: LocalModelCatalogueEntry[],
  query: string,
  intl: IntlShape,
): LocalModelCatalogueEntry[] => {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return entries;
  }

  return entries.filter((entry) => {
    const haystack = [
      entry.id,
      entry.familyLabel,
      entry.runtimeLabel,
      intl.formatMessage(entry.name),
      intl.formatMessage(entry.description),
      intl.formatMessage(entry.languages),
    ];
    return haystack.some((value) => value.toLowerCase().includes(needle));
  });
};
