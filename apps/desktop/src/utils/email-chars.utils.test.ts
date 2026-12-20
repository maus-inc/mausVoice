import { describe, expect, it } from "vitest";
import {
  EMAIL_LOCAL_CHAR,
  EMAIL_LOCAL_START_CHAR,
} from "./inverse-text-normalization.utils";

const ATEXT_SPECIALS = [..."!#$%&'*+/=?^_`{|}~-"];

describe("the address alphabet", () => {
  it("reads every RFC 5322 atext special as a local-part character", () => {
    const missing = ATEXT_SPECIALS.filter(
      (char) => !EMAIL_LOCAL_CHAR.test(char),
    );
    expect(missing).toEqual([]);
  });

  it("opens a local part on a letter, a digit or a special", () => {
    const accepted = ["a", "Z", "7", "ø", "ä"].every((char) =>
      EMAIL_LOCAL_START_CHAR.test(char),
    );
    expect(accepted).toBe(true);
    expect(EMAIL_LOCAL_START_CHAR.test("~")).toBe(true);
    expect(EMAIL_LOCAL_START_CHAR.test(".")).toBe(false);
    expect(EMAIL_LOCAL_START_CHAR.test("-")).toBe(true);
  });
});
