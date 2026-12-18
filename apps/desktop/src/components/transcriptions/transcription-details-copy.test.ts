import { createIntl, createIntlCache } from "react-intl";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { TRANSCRIPTION_AUDIO_WARNING_CODES } from "../../actions/transcribe-store.rules";
import en from "../../i18n/locales/en.json";
import es from "../../i18n/locales/es.json";
import { API_KEY_WARNING_CODES } from "../../utils/user.utils";
import { buildTranscriptionWarnings } from "./transcription-details-copy";

describe("buildTranscriptionWarnings", () => {
  it("localizes every structured API key warning code", () => {
    const intl = createIntl({ locale: "en", messages: en }, createIntlCache());

    const warnings = buildTranscriptionWarnings(
      {
        warnings: Object.values(API_KEY_WARNING_CODES),
      } as never,
      intl,
    );

    expect(warnings).toHaveLength(6);
    for (const warning of warnings) {
      expect(warning).not.toMatch(/^api_key_/);
      expect(warning).toContain("AI Models settings");
    }
  });

  it("localizes every structured audio-loss warning code", () => {
    const intl = createIntl({ locale: "en", messages: en }, createIntlCache());

    const warnings = buildTranscriptionWarnings(
      {
        warnings: Object.values(TRANSCRIPTION_AUDIO_WARNING_CODES),
      } as never,
      intl,
    );

    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).not.toMatch(/^audio_snapshot_/);
      expect(warning).toContain("no playback or retranscription audio");
    }
  });

  it("resolves the audio-loss codes in a non-English locale", () => {
    const intl = createIntl({ locale: "es", messages: es }, createIntlCache());

    const warnings = buildTranscriptionWarnings(
      {
        warnings: Object.values(TRANSCRIPTION_AUDIO_WARNING_CODES),
      } as never,
      intl,
    );

    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).not.toContain("no playback or retranscription audio");
      expect(warning).toContain("retranscripción");
    }
  });

  it("ignores Object.prototype keys in warnings without throwing", () => {
    const intl = createIntl({ locale: "en", messages: en }, createIntlCache());

    const warnings = buildTranscriptionWarnings(
      {
        warnings: ["constructor", "toString", "__proto__"],
      } as never,
      intl,
    );

    expect(warnings).toEqual(["constructor", "toString", "__proto__"]);
  });
});
