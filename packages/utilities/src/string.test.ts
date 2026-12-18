import { describe, expect, it } from "vitest";
import {
  codePointOf,
  countWords,
  isLogBreakingControl,
  isLogBreakingControlCode,
  stripTrailingCharacters,
  dictionaryTermPattern,
} from "./string";

describe("countWords", () => {
  it("should count words in a normal sentence", () => {
    expect(countWords("Hello world")).toBe(2);
  });

  it("should count words with multiple spaces", () => {
    expect(countWords("Hello    world   test")).toBe(3);
  });

  it("should handle empty string", () => {
    expect(countWords("")).toBe(0);
  });

  it("should handle string with only spaces", () => {
    expect(countWords("   ")).toBe(0);
  });

  it("should count single word", () => {
    expect(countWords("Hello")).toBe(1);
  });

  it("should handle string with leading and trailing spaces", () => {
    expect(countWords("  Hello world  ")).toBe(2);
  });

  it("should handle string with tabs and newlines", () => {
    expect(countWords("Hello\tworld\ntest")).toBe(3);
  });

  it("should count words in a longer sentence", () => {
    expect(countWords("The quick brown fox jumps over the lazy dog")).toBe(9);
  });

  it("should count long words as multiple words", () => {
    const twoHundredChars = "a".repeat(200);
    expect(countWords(twoHundredChars)).toBe(2);
    expect(countWords("Short " + twoHundredChars)).toBe(3);
  });
});

describe("codePointOf", () => {
  it("returns 0 for an empty string", () => {
    expect(codePointOf("")).toBe(0);
  });

  it("returns the BMP code point", () => {
    expect(codePointOf("A")).toBe(0x41);
  });

  it("returns the full non-BMP code point, not a surrogate unit", () => {
    // U+1F600 😀 is outside the BMP; charCodeAt would yield 0xd83d.
    expect(codePointOf("\u{1F600}")).toBe(0x1f600);
  });
});

describe("isLogBreakingControl", () => {
  it("flags C0, DEL, and C1 codes", () => {
    expect(isLogBreakingControlCode(0x0a)).toBe(true);
    expect(isLogBreakingControlCode(0x7f)).toBe(true);
    expect(isLogBreakingControlCode(0x85)).toBe(true);
    expect(isLogBreakingControlCode(0x41)).toBe(false);
  });

  it("inspects the first code point of a string", () => {
    expect(isLogBreakingControl(String.fromCodePoint(0x0a))).toBe(true);
    expect(isLogBreakingControl("A")).toBe(false);
    expect(isLogBreakingControl("")).toBe(false);
  });
});

describe("stripTrailingCharacters", () => {
  it("drops the whole run of trailing characters", () => {
    expect(stripTrailingCharacters("done...", ".")).toBe("done");
    expect(stripTrailingCharacters("done?!", ".!?;:")).toBe("done");
  });

  it("leaves the value alone when the last character is not listed", () => {
    expect(stripTrailingCharacters("done", ".")).toBe("done");
    expect(stripTrailingCharacters("", ".")).toBe("");
  });

  it("stays linear on a long run", () => {
    const value = `${"!".repeat(50_000)}tail`;
    expect(stripTrailingCharacters(value, ".!?;:")).toBe(value);
    expect(stripTrailingCharacters("a".repeat(50_000), ".").length).toBe(
      50_000,
    );
  });
});

describe("dictionaryTermPattern", () => {
  const offsets = (text: string, term: string): number[] =>
    [...text.matchAll(dictionaryTermPattern(term))].map(
      (match) => match.index ?? -1,
    );

  it("matches a term only where a word starts and ends", () => {
    expect(offsets("the Acme Club met acme club", "Acme Club")).toEqual([
      4, 18,
    ]);
    expect(offsets("SuperAcme Club", "Acme Club")).toEqual([]);
    expect(offsets("Acme Clubhouse", "Acme Club")).toEqual([]);
  });

  it("does not match a term before a combining mark", () => {
    // The mark continues the word, so dictionary casing must not change only
    // the base letters of a decomposed name.
    expect(offsets("Cafe\u0301", "Cafe")).toEqual([]);
    expect(offsets("Cafe", "Cafe")).toEqual([0]);
  });

  it("matches a term whose lower case is longer than the term", () => {
    expect(offsets("visit İstanbul Centre today", "İstanbul Centre")).toEqual([
      6,
    ]);
  });

  it("treats a pattern character in the term as a literal", () => {
    expect(offsets("the a+b tool", "a+b")).toEqual([4]);
    expect(offsets("the aab tool", "a+b")).toEqual([]);
  });
});
