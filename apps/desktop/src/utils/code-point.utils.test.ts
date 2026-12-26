import { describe, expect, it } from "vitest";
import { pointBefore } from "./code-point.utils";

describe("pointBefore", () => {
  it("returns both units of a valid pair", () => {
    expect(pointBefore("A\u{1F600}", 3)).toEqual({
      char: "\u{1F600}",
      start: 1,
    });
  });

  it("returns an unpaired low surrogate alone", () => {
    expect(pointBefore("A\uDC00", 2)).toEqual({ char: "\uDC00", start: 1 });
  });
});
