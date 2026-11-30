import { describe, expect, it } from "vitest";
import {
  SHORT_DICTATION_MAX_CHARS,
  isShortDictation,
  resolvePostProcessingRoute,
} from "./post-processing-routing.utils";

const route = (
  overrides: Partial<Parameters<typeof resolvePostProcessingRoute>[0]>,
) =>
  resolvePostProcessingRoute({
    transcript: "send the report by friday",
    toneId: "default",
    enabled: true,
    language: "en",
    mode: "api",
    ...overrides,
  });

describe("isShortDictation", () => {
  it("accepts a word, a sentence and about two sentences", () => {
    for (const text of [
      "hello",
      "hey michael",
      "send the report by friday.",
      "Send the report by Friday. Do not copy anyone else.",
      "so um I need to like send the the report by uh friday no wait thursday",
    ]) {
      expect(isShortDictation(text)).toBe(true);
    }
  });

  it("rejects empty input", () => {
    expect(isShortDictation("")).toBe(false);
    expect(isShortDictation("   ")).toBe(false);
  });

  it("rejects a third sentence", () => {
    expect(
      isShortDictation("One thing. Two things. Three things are here."),
    ).toBe(false);
  });

  it("rejects input past the word or character bound", () => {
    const longWords = Array.from(
      { length: 31 },
      (_, index) => `word${index}`,
    ).join(" ");
    expect(isShortDictation(longWords)).toBe(false);
    expect(isShortDictation("あ".repeat(SHORT_DICTATION_MAX_CHARS + 1))).toBe(
      false,
    );
  });
});

describe("resolvePostProcessingRoute in API mode", () => {
  it("routes a short dictation in a prose style to the local transforms", () => {
    for (const toneId of ["default", "chat", "concise", "formal", "prompt"]) {
      expect(route({ toneId })).toEqual({
        route: "local",
        reason: "local-short-dictation",
      });
    }
  });

  it("keeps the structured styles on the provider", () => {
    for (const toneId of ["email", "bullets", "notes"]) {
      expect(route({ toneId })).toEqual({
        route: "api",
        reason: "api-tone-has-no-local-prose-transform",
      });
    }
  });

  it("keeps a custom or missing tone on the provider", () => {
    for (const toneId of [null, "custom-tone-id"]) {
      expect(route({ toneId }).route).toBe("api");
    }
  });

  it("routes everything to the provider when the preference is off", () => {
    expect(route({ enabled: false, transcript: "hello" })).toEqual({
      route: "api",
      reason: "api-routing-disabled",
    });
  });

  it("keeps a non-English dictation on the provider", () => {
    for (const language of ["de", "fr-CA", "auto", "primary", ""]) {
      expect(route({ language })).toEqual({
        route: "api",
        reason: "api-non-english-dictation",
      });
    }
  });

  it("routes an English dictation locally for a regional English code", () => {
    for (const language of ["en", "en-US", "EN"]) {
      expect(route({ language }).route).toBe("local");
    }
  });

  it("keeps a long dictation on the provider", () => {
    expect(
      route({
        transcript:
          "This is a longer dictation. It has several sentences and a lot of words to clean up properly. It keeps going so that it is clearly past every bound, with one more sentence for good measure.",
      }),
    ).toEqual({ route: "api", reason: "api-dictation-not-short" });
  });
});

describe("resolvePostProcessingRoute in Local mode", () => {
  it("routes every length of a supported dictation locally", () => {
    for (const transcript of [
      "hello",
      "send the report by friday",
      "This is a long dictation. It has many sentences. It keeps going and going. The local engine must handle all of it without a provider.",
      "x".repeat(5000),
    ]) {
      expect(route({ mode: "local", transcript })).toEqual({
        route: "local",
        reason: "local-mode",
      });
    }
  });

  it("skips rather than calling a provider for an unsupported style", () => {
    for (const toneId of [null, "custom-tone-id"]) {
      expect(route({ mode: "local", toneId })).toEqual({
        route: "skip",
        reason: "local-tone-unsupported",
      });
    }
  });

  it("skips a non-English dictation instead of sending it anywhere", () => {
    expect(route({ mode: "local", language: "de" })).toEqual({
      route: "skip",
      reason: "local-non-english-dictation",
    });
  });

  it("skips when post-processing is off", () => {
    expect(route({ mode: "none" })).toEqual({
      route: "skip",
      reason: "post-processing-off",
    });
  });
});
