import { describe, expect, it } from "vitest";

import {
  MIN_VOICE_ACTIVATION_SAMPLES,
  hasEnoughVoiceActivationSamples,
  normalizePhrase,
  parseVoiceActivationSamples,
  serializeVoiceActivationSamples,
  trimVoiceActivationPhrases,
  validateVoiceActivationPhrases,
  type VoiceActivationSample,
} from "./voice-activation.utils";

const sample = (id: string, kind: "start" | "stop"): VoiceActivationSample => ({
  id,
  kind,
  durationMs: 900,
  createdAt: 1,
});

describe("normalizePhrase", () => {
  it("lowercases and collapses whitespace", () => {
    expect(normalizePhrase("  Hey   MAUS  ")).toBe("hey maus");
  });

  it("replaces punctuation with spaces but keeps apostrophes and hyphens", () => {
    expect(normalizePhrase("Hey, Maus!")).toBe("hey maus");
    expect(normalizePhrase("don't stop.")).toBe("don't stop");
    expect(normalizePhrase("start-stop")).toBe("start-stop");
  });

  it("treats Unicode punctuation as a separator like ASCII punctuation", () => {
    expect(normalizePhrase("don\u2019t stop")).toBe("don t stop");
    expect(normalizePhrase("start\u2013stop")).toBe("start stop");
  });

  it("treats decomposed accents as precomposed", () => {
    expect(normalizePhrase("cafe\u0301")).toBe("café");
    expect(normalizePhrase("café")).toBe("café");
  });
});

describe("validateVoiceActivationPhrases", () => {
  it("accepts distinct usable phrases", () => {
    expect(validateVoiceActivationPhrases("hey maus", "stop now")).toBeNull();
  });

  it("rejects empty, short, same and long phrases", () => {
    expect(validateVoiceActivationPhrases("  ", "stop")).toBe("empty-start");
    expect(validateVoiceActivationPhrases("go", "  ")).toBe("empty-stop");
    expect(validateVoiceActivationPhrases("a", "stop")).toBe("too-short");
    expect(validateVoiceActivationPhrases("---", "stop")).toBe("no-letters");
    expect(validateVoiceActivationPhrases("hey maus", "---")).toBe(
      "no-letters",
    );
    expect(validateVoiceActivationPhrases("hey maus", "Hey, Maus!")).toBe(
      "same",
    );
    expect(validateVoiceActivationPhrases("a".repeat(65), "stop")).toBe(
      "too-long",
    );
  });
});

describe("trimVoiceActivationPhrases", () => {
  it("removes the start and stop phrases and keeps the dictation", () => {
    expect(
      trimVoiceActivationPhrases(
        "Hey, Maus! open the pod bay doors, stop listening.",
        "Hey Maus",
        "stop listening",
      ),
    ).toEqual({ text: "open the pod bay doors", stopped: true });
  });

  it("leaves a transcript without the phrases untouched", () => {
    expect(
      trimVoiceActivationPhrases(
        "open the pod bay doors",
        "Hey Maus",
        "stop listening",
      ),
    ).toEqual({ text: "open the pod bay doors", stopped: false });
  });

  it("matches phrases across different punctuation and spacing", () => {
    expect(
      trimVoiceActivationPhrases("hey   MAUS  ship it", "Hey, Maus!", "never"),
    ).toEqual({ text: "ship it", stopped: false });
  });

  it("does not remove a phrase in the middle of the text", () => {
    expect(
      trimVoiceActivationPhrases(
        "please stop listening now",
        "hey",
        "stop listening",
      ),
    ).toEqual({ text: "please stop listening now", stopped: false });
  });

  it("does not strip a phrase that is only part of a word", () => {
    expect(trimVoiceActivationPhrases("heyday plans", "hey", "never")).toEqual({
      text: "heyday plans",
      stopped: false,
    });
    expect(trimVoiceActivationPhrases("the backstop", "never", "stop")).toEqual(
      { text: "the backstop", stopped: false },
    );
  });

  it("trims an English phrase glued to CJK without eating the CJK speech", () => {
    expect(
      trimVoiceActivationPhrases("Hey Maus你好 再说一遍", "Hey Maus", "never"),
    ).toEqual({ text: "你好 再说一遍", stopped: false });
  });

  it("detects a stop phrase preceded by CJK characters", () => {
    expect(
      trimVoiceActivationPhrases("打开文件你好stop", "never", "stop"),
    ).toEqual({ text: "打开文件你好", stopped: true });
  });
});

describe("sample descriptors", () => {
  it("round-trips valid samples", () => {
    const samples = [sample("a", "start"), sample("b", "stop")];
    expect(
      parseVoiceActivationSamples(serializeVoiceActivationSamples(samples)),
    ).toEqual(samples);
  });

  it("treats malformed input as empty", () => {
    expect(parseVoiceActivationSamples("not json")).toEqual([]);
    expect(parseVoiceActivationSamples('{"id":"a"}')).toEqual([]);
    expect(parseVoiceActivationSamples(null)).toEqual([]);
  });

  it("requires the minimum number of samples per phrase", () => {
    const startSamples = Array.from(
      { length: MIN_VOICE_ACTIVATION_SAMPLES - 1 },
      (_, index) => sample(`s${index}`, "start"),
    );
    expect(hasEnoughVoiceActivationSamples(startSamples, "start")).toBe(false);
    expect(
      hasEnoughVoiceActivationSamples(
        [...startSamples, sample("last", "start")],
        "start",
      ),
    ).toBe(true);
    expect(hasEnoughVoiceActivationSamples(startSamples, "stop")).toBe(false);
  });
});
