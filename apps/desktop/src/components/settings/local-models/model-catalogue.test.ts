import { createIntl, createIntlCache } from "react-intl";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import en from "../../../i18n/locales/en.json";
import {
  LOCAL_MODEL_OPTIONS,
  LOCAL_WHISPER_MODELS,
  type LocalWhisperModel,
} from "../../../utils/local-transcription.utils";
import {
  filterModelCatalogue,
  formatModelSize,
  getModelAcceleration,
  LOCAL_MODEL_CATALOGUE,
  type LocalModelCatalogueEntry,
} from "./model-catalogue";

const intl = createIntl({ locale: "en", messages: en }, createIntlCache());

const byId = (id: LocalWhisperModel): LocalModelCatalogueEntry => {
  const entry = LOCAL_MODEL_CATALOGUE.find((item) => item.id === id);
  if (!entry) {
    throw new Error(`missing catalogue entry ${id}`);
  }
  return entry;
};

/**
 * The sizes the docs publish in `apps/docs/reference/local-models.md` and the
 * picker labels carry. A wrong number here is what makes a user with a nearly
 * full disk start a download they cannot finish.
 */
const PUBLISHED_SIZES: Record<LocalWhisperModel, string> = {
  "parakeet-ctc-0.6b": "613 MB",
  "parakeet-tdt-0.6b": "670 MB",
  "canary-1b": "1.03 GB",
  "sense-voice": "226 MB",
  tiny: "77 MB",
  base: "148 MB",
  small: "488 MB",
  medium: "1.53 GB",
  turbo: "1.6 GB",
  large: "3.1 GB",
};

describe("local model catalogue", () => {
  it("lists all ten models once, Whisper first as both design boards show", () => {
    expect(LOCAL_MODEL_CATALOGUE.map((entry) => entry.id)).toEqual([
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
    ]);
    // Display order is presentation, so it must still cover every stored model.
    expect(new Set(LOCAL_MODEL_CATALOGUE.map((entry) => entry.id))).toEqual(
      new Set(LOCAL_WHISPER_MODELS),
    );
  });

  it("reports the published download size for every model", () => {
    for (const entry of LOCAL_MODEL_CATALOGUE) {
      expect(formatModelSize(entry.size, intl), entry.id).toBe(
        PUBLISHED_SIZES[entry.id],
      );
    }
  });

  it("keeps the picker label and the structured size in step", () => {
    // The label still carries the size for the select and the overview card.
    // Adding a model with one number and showing another is the drift this
    // asserts against.
    for (const option of LOCAL_MODEL_OPTIONS) {
      expect(intl.formatMessage(option.label), option.value).toContain(
        formatModelSize(byId(option.value).size, intl),
      );
    }
  });

  it("only claims GPU acceleration for the family the GPU sidecar runs", () => {
    const gpuCapable = LOCAL_MODEL_CATALOGUE.filter(
      (entry) => entry.supportsGpu,
    ).map((entry) => entry.id);
    expect(gpuCapable).toEqual(
      LOCAL_WHISPER_MODELS.filter((model) =>
        model.match(/^(tiny|base|small|medium|turbo|large)$/),
      ),
    );
    expect(byId("canary-1b").runtime).toBe("onnx-runtime");
    expect(byId("sense-voice").runtime).toBe("sherpa-onnx");
  });

  it("names the family and languages the docs publish", () => {
    expect(intl.formatMessage(byId("parakeet-ctc-0.6b").languages)).toBe(
      "English",
    );
    expect(intl.formatMessage(byId("sense-voice").languages)).toBe(
      "Chinese, English, Japanese, Korean, Cantonese",
    );
    expect(byId("sense-voice").familyLabel).toBe("SenseVoice");
    expect(byId("canary-1b").familyLabel).toBe("NVIDIA Canary");
  });
});

describe("getModelAcceleration", () => {
  it("says a CPU-only family is CPU only even with a GPU selected", () => {
    for (const gpuSelected of [false, true]) {
      expect(
        intl.formatMessage(
          getModelAcceleration(byId("canary-1b"), {
            gpuAvailable: true,
            gpuSelected,
          }),
        ),
      ).toBe("CPU only");
    }
  });

  it("describes the Whisper device honestly", () => {
    const whisper = byId("base");
    expect(
      intl.formatMessage(
        getModelAcceleration(whisper, {
          gpuAvailable: true,
          gpuSelected: true,
        }),
      ),
    ).toBe("GPU");
    expect(
      intl.formatMessage(
        getModelAcceleration(whisper, {
          gpuAvailable: true,
          gpuSelected: false,
        }),
      ),
    ).toBe("CPU or GPU");
    expect(
      intl.formatMessage(
        getModelAcceleration(whisper, {
          gpuAvailable: false,
          gpuSelected: false,
        }),
      ),
    ).toBe("CPU");
  });
});

describe("filterModelCatalogue", () => {
  const ids = (query: string) =>
    filterModelCatalogue(LOCAL_MODEL_CATALOGUE, query, intl).map(
      (entry) => entry.id,
    );

  it("returns every model for an empty or whitespace query", () => {
    expect(ids("")).toHaveLength(10);
    expect(ids("   ")).toHaveLength(10);
  });

  it("matches the model family", () => {
    expect(ids("parakeet")).toEqual(["parakeet-ctc-0.6b", "parakeet-tdt-0.6b"]);
    expect(ids("whisper")).toHaveLength(6);
  });

  it("matches the runtime a user may search by", () => {
    expect(ids("ggml")).toHaveLength(6);
    expect(ids("sherpa")).toEqual(["sense-voice"]);
    // "onnx" also matches sherpa-onnx, which is the truth about that runtime.
    expect(ids("onnx")).toEqual([
      "canary-1b",
      "parakeet-ctc-0.6b",
      "parakeet-tdt-0.6b",
      "sense-voice",
    ]);
    expect(ids("onnx runtime")).toHaveLength(3);
  });

  it("matches a language list and an id fragment", () => {
    expect(ids("cantonese")).toEqual(["sense-voice"]);
    expect(ids("tdt")).toEqual(["parakeet-tdt-0.6b"]);
  });

  it("is case insensitive and ignores surrounding space", () => {
    expect(ids("  CANARY  ")).toEqual(["canary-1b"]);
  });

  it("returns nothing rather than everything for a miss", () => {
    expect(ids("whisper-xxl")).toEqual([]);
  });

  it("keeps the picker label size in step with the catalogue", () => {
    // The picker label and the row both show a size. Two sources drift the
    // moment one is edited, and the user sees a row that disagrees with the
    // menu they chose it from.
    for (const entry of LOCAL_MODEL_CATALOGUE) {
      const option = LOCAL_MODEL_OPTIONS.find(
        (item) => item.value === entry.id,
      );
      expect(option?.label.defaultMessage).toContain(
        `(${formatModelSize(entry.size, intl)})`,
      );
    }
  });

  it("keeps the filter independent of model state", () => {
    // The filter reads metadata only, so a copied array is unchanged.
    const before = LOCAL_MODEL_CATALOGUE.map((entry) => entry.id);
    filterModelCatalogue(LOCAL_MODEL_CATALOGUE, "parakeet", intl);
    expect(LOCAL_MODEL_CATALOGUE.map((entry) => entry.id)).toEqual(before);
  });
});
