import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createMessageId } from "../../scripts/formatjs-id.mjs";
import {
  LOCAL_MODEL_OPTIONS,
  LOCAL_MODEL_SHORT_LABELS,
  LOCAL_WHISPER_MODELS,
} from "./local-transcription.utils";

/**
 * The catalogue key of a descriptor.
 *
 * `defineMessage` leaves `id` unset and the build's Babel plugin derives it from
 * the default message, so a test reading `descriptor.id` reads nothing. Deriving
 * it the same way here is what makes these assertions about the shipped keys.
 */
const catalogueKey = (descriptor: { id?: string; defaultMessage?: unknown }) =>
  (descriptor.id as string | undefined) ??
  createMessageId(String(descriptor.defaultMessage ?? ""));

const englishMessages = JSON.parse(
  readFileSync(
    join(process.cwd(), "src", "i18n", "locales", "en.json"),
    "utf8",
  ),
) as Record<string, string>;

/**
 * The short name is the same model with its download size taken off, and the two
 * spellings have to stay in step: a model added to the catalogue without a short
 * name would silently report its full picker label in the Overview, which is the
 * wrapping the short name exists to stop.
 */
describe("local model short labels", () => {
  it("names every model the catalogue offers", () => {
    expect(Object.keys(LOCAL_MODEL_SHORT_LABELS).sort()).toEqual(
      [...LOCAL_WHISPER_MODELS].sort(),
    );
  });

  it("carries a catalogue string for every short name", () => {
    const missing = Object.values(LOCAL_MODEL_SHORT_LABELS).filter(
      (descriptor) => !englishMessages[catalogueKey(descriptor)],
    );
    expect(missing.map(catalogueKey)).toEqual([]);
  });

  it("takes the size off the picker label and changes nothing else", () => {
    // The parenthetical is the one thing a row reporting a chosen model does
    // not need. If this fails, a short name has started saying something the
    // picker does not, and the two surfaces no longer name one model one way.
    // Two catalogue entries are named for their hardware rather than their
    // weights — "NVIDIA NeMo / Sherpa-ONNX" for the two Parakeet models,
    // "SenseVoice (Multilingual)" for SenseVoice — and their short names are
    // the hardware name. Those are the only exceptions, listed rather than
    // matched by pattern so a third one has to be argued for here.
    const hardwareNamed: Partial<Record<string, string>> = {
      "parakeet-ctc-0.6b": "NVIDIA Parakeet CTC 0.6B",
      "parakeet-tdt-0.6b": "NVIDIA Parakeet TDT 0.6B",
      "sense-voice": "SenseVoice",
    };
    for (const option of LOCAL_MODEL_OPTIONS) {
      const full = englishMessages[catalogueKey(option.label)];
      const short =
        englishMessages[catalogueKey(LOCAL_MODEL_SHORT_LABELS[option.value])];
      const expected =
        hardwareNamed[option.value] ?? full.replace(/\s*\([^)]*\)$/, "");
      expect(short, option.value).toBe(expected);
    }
  });
});
