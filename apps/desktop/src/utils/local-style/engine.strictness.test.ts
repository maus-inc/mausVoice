import { describe, expect, it } from "vitest";
import { LOCAL_STANDARD_TONE_ID, POLISHED_TONE_ID } from "../tone-ids";
import type { LocalStyleStrictness } from "./local-style.types";
import { applyLocalStyleToTone } from "./engine.utils";
import { emptyLocalStyleProfilesConfig } from "./profiles.utils";

const style = (input: string, strictness: LocalStyleStrictness): string => {
  const result = applyLocalStyleToTone(input, LOCAL_STANDARD_TONE_ID, {
    builtIn: { [LOCAL_STANDARD_TONE_ID]: { strictness } },
    custom: [],
  });
  if (!result) {
    throw new Error(`local profile ${LOCAL_STANDARD_TONE_ID} missing`);
  }
  return result.text;
};

describe("correction strictness", () => {
  it("keeps a hedge that balanced would trim", () => {
    expect(style("i think we should ship it on friday", "balanced")).toBe(
      "We should ship it on Friday.",
    );
    expect(style("i think we should ship it on friday", "conservative")).toBe(
      "I think we should ship it on Friday.",
    );
  });

  it("still repairs an error at every strictness", () => {
    for (const strictness of ["balanced", "conservative"] as const) {
      expect(style("there is many problems here", strictness)).toBe(
        "There are many problems here.",
      );
      expect(style("the adress is wrong", strictness)).toBe(
        "The address is wrong.",
      );
    }
  });

  it("still removes a filler it is sure about", () => {
    for (const strictness of ["balanced", "conservative"] as const) {
      const result = applyLocalStyleToTone(
        "um we should go now",
        POLISHED_TONE_ID,
        {
          builtIn: { [POLISHED_TONE_ID]: { strictness } },
          custom: [],
        },
      );
      expect(result?.text).toBe("We should go now.");
    }
  });

  it("defaults to balanced so an untouched profile keeps today's output", () => {
    const result = applyLocalStyleToTone(
      "i think we should ship it",
      LOCAL_STANDARD_TONE_ID,
      emptyLocalStyleProfilesConfig(),
    );
    expect(result?.text).toBe("We should ship it.");
  });
});
