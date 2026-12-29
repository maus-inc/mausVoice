import {
  defineMessage,
  type IntlShape,
  type MessageDescriptor,
} from "react-intl";
import {
  LOCAL_MODEL_META,
  LOCAL_MODEL_SHORT_LABELS,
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

/**
 * A relative ranking on a six-step scale, not a measured score.
 *
 * The app publishes no benchmark table for these ten models, so the only honest
 * comparative signal is the ordering each model's own shipped description
 * already states: Tiny is "fastest, lowest accuracy", Large v3 is "highest
 * accuracy", TDT is "state-of-the-art speed & accuracy", and so on. The table
 * below turns those sentences into a position, which is why every entry cites
 * the description it came from.
 */
export type ModelScaleStep = 1 | 2 | 3 | 4 | 5 | 6;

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
  speed: ModelScaleStep;
  accuracy: ModelScaleStep;
};

/**
 * The comparative ranking, keyed by model.
 *
 * `speed` follows the download-size and runtime claims the picker already made
 * ("Fastest", "Ultra-fast", "Fast large model", "requires GPU"); `accuracy`
 * follows the same sentences ("lowest accuracy", "Highest accuracy") plus the
 * Whisper size ordering, which is the only cross-size accuracy claim the app
 * documents. No entry is a fabricated benchmark.
 */
const MODEL_SCALE: Record<
  LocalWhisperModel,
  { speed: ModelScaleStep; accuracy: ModelScaleStep }
> = {
  // "Ultra-fast English dictation, zero hallucination loops"
  "parakeet-ctc-0.6b": { speed: 6, accuracy: 4 },
  // "State-of-the-art English dictation speed & accuracy"
  "parakeet-tdt-0.6b": { speed: 6, accuracy: 5 },
  // "Multilingual STT + automatic punctuation & casing"
  "canary-1b": { speed: 4, accuracy: 4 },
  // "Multilingual local ASR with strong silence handling (no punctuation)"
  "sense-voice": { speed: 5, accuracy: 3 },
  // "Fastest, lowest accuracy"
  tiny: { speed: 6, accuracy: 2 },
  // "Great balance of speed and accuracy"
  base: { speed: 5, accuracy: 3 },
  // "Recommended with GPU acceleration"
  small: { speed: 4, accuracy: 4 },
  // "Balanced quality and speed"
  medium: { speed: 3, accuracy: 5 },
  // "Fast large model, great accuracy"
  turbo: { speed: 5, accuracy: 5 },
  // "Highest accuracy, requires GPU"
  large: { speed: 2, accuracy: 6 },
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
    speed: MODEL_SCALE[id].speed,
    accuracy: MODEL_SCALE[id].accuracy,
  };
};

/**
 * The order the catalogue lists models in: the Whisper sizes smallest to
 * largest, then the NVIDIA families, then SenseVoice. Both design boards show
 * this order.
 *
 * `LOCAL_WHISPER_MODELS` stays the stored fallback order the picker and
 * `selectValidLocalTranscriptionFallbackModel` use, so display order and
 * preference order are named separately rather than borrowing one another.
 */
const CATALOGUE_ORDER: LocalWhisperModel[] = [
  "tiny",
  "base",
  "small",
  "medium",
  "turbo",
  "large",
  "canary-1b",
  "parakeet-ctc-0.6b",
  "parakeet-tdt-0.6b",
  "sense-voice",
];

/** The one catalogue every surface renders, in that display order. */
export const LOCAL_MODEL_CATALOGUE: LocalModelCatalogueEntry[] =
  CATALOGUE_ORDER.map(toCatalogueEntry);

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
 * Matches the query against every fact a row can state: the name and purpose it
 * prints, the size it prints in the transfer column, and the runtime and
 * language facts it no longer prints but still stands behind, so a search for
 * `onnx` or `77` finds the models it names. The fields are formatted with the
 * active locale, so a translated name or a localised size is searchable too,
 * and nothing about model state is touched.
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
      formatModelSize(entry.size, intl),
      intl.formatMessage(entry.name),
      intl.formatMessage(entry.description),
      intl.formatMessage(entry.languages),
    ];
    return haystack.some((value) => value.toLowerCase().includes(needle));
  });
};
