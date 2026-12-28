import { describe, expect, it } from "vitest";
import { toSpeechmaticsLanguageCode } from "./speechmatics.utils";

describe("toSpeechmaticsLanguageCode", () => {
  it("normalizes locale tags to Speechmatics language-pack codes", () => {
    expect(toSpeechmaticsLanguageCode("en-US")).toBe("en");
    expect(toSpeechmaticsLanguageCode("pt-BR")).toBe("pt");
    expect(toSpeechmaticsLanguageCode("zh-CN")).toBe("cmn");
    expect(toSpeechmaticsLanguageCode("yue")).toBe("yue");
  });

  it("keeps automatic detection batch-only and rejects malformed tags", () => {
    expect(toSpeechmaticsLanguageCode("auto")).toBeNull();
    expect(toSpeechmaticsLanguageCode("auto", { allowAutomatic: true })).toBe(
      "auto",
    );
    expect(toSpeechmaticsLanguageCode("en_US")).toBeNull();
    expect(toSpeechmaticsLanguageCode("")).toBeNull();
  });
});
