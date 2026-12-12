import { describe, expect, it } from "vitest";

/** Conjunctions a dictated sentence boundary is allowed to drop. */
const SPLIT_DROPPED_WORDS: ReadonlySet<string> = new Set([
  "and",
  "but",
  "so",
  "then",
  "because",
]);
import {
  BULLETS_TONE_ID,
  EMAIL_TONE_ID,
  POLISHED_TONE_ID,
} from "../tone.utils";
import { applyLocalStyle, applyLocalStyleToTone } from "./engine.utils";
import { resolveLocalStyleProfile } from "./profiles.utils";

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’]*/gu;

const words = (text: string): string[] =>
  [...text.toLowerCase().matchAll(WORD_RE)].map((match) => match[0]);

/**
 * The corpus the invariants run over. Long enough that a rule which eats a
 * phrase shows up as a missing word rather than as one hand-picked string
 * agreeing with itself.
 */
const CORPUS: ReadonlyArray<string> = [
  "um so i think we should move the review to friday and uh let me know if that works for you",
  "send it to john no wait send it to jane she is handling the vendor now",
  "the meeting is on monday period i will bring the slides comma and the laptop period",
  "hi team i wanted to give you an update on the launch we finished the migration and we are now testing the new flow let me know if you have questions thanks",
  "project update the migration is done and the tests pass but we still need to update the docs also remember to tell sarah about the new endpoint and follow up with the design team next week",
  "we shipped the release then we started the migration work next we will measure the error rate",
  "i need to buy milk and eggs then call the dentist about it",
  "book the flight then add the hotel and then book the car",
  "there is a new build it ships at 3:30 and it costs 10 to 12 dollars",
  "the file is at src/index.ts then we can ship it to prod",
];

const wordCounts = (text: string): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const word of words(text)) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
};

const missingWords = (
  before: Map<string, number>,
  after: Map<string, number>,
): Array<[string, number]> =>
  [...before].filter(([word, count]) => (after.get(word) ?? 0) < count);

/**
 * A deleting rule must say what it removed. Punctuation rules alone do not
 * account for a lost content word, so this fails when a future rule eats a
 * phrase in silence and only the final stop is recorded. The one exception is
 * the conjunction a dictated boundary removes, which
 * `punctuation.sentence-split` records itself.
 */
const explainsDeletion = (
  ruleIds: readonly string[],
  missing: ReadonlyArray<[string, number]>,
): boolean => {
  const unexplained = missing.filter(
    ([word]) => !SPLIT_DROPPED_WORDS.has(word),
  );
  if (ruleIds.some((id) => !id.startsWith("punctuation."))) return true;
  return (
    ruleIds.includes("punctuation.sentence-split") && unexplained.length === 0
  );
};

const assertNoSilentWordLoss = (input: string): void => {
  const { text, ruleIds } = applyLocalStyleToTone(
    input,
    POLISHED_TONE_ID,
    undefined,
  ) ?? { text: "", ruleIds: [] };
  const missing = missingWords(wordCounts(input), wordCounts(text));
  if (missing.length === 0) return;
  expect(
    { input, missing, explains: explainsDeletion(ruleIds, missing) },
    `${input} :: ${JSON.stringify({ missing, ruleIds })}`,
  ).toMatchObject({ explains: true });
};

describe("local style invariants", () => {
  it("never drops a word without naming a rule that did it", () => {
    for (const input of CORPUS) assertNoSilentWordLoss(input);
  });

  it("is idempotent over the whole corpus", () => {
    for (const input of CORPUS) {
      const first = applyLocalStyleToTone(
        input,
        POLISHED_TONE_ID,
        undefined,
      )?.text;
      if (!first) throw new Error("polished profile missing");
      const second = applyLocalStyleToTone(
        first,
        POLISHED_TONE_ID,
        undefined,
      )?.text;
      expect(second, input).toBe(first);
    }
  });

  it("keeps the greeting comma and the final stop with punctuation off", () => {
    const profile = resolveLocalStyleProfile(EMAIL_TONE_ID, {
      [EMAIL_TONE_ID]: { grammar: { punctuation: false } },
    });
    if (!profile) throw new Error("email profile missing");
    const { text } = applyLocalStyle(
      "hi team the migration is done we ship on friday",
      profile,
    );
    // The toggle is off, so the body keeps the run-on the speaker dictated.
    // The greeting comma and the sentence end stay, because they are what makes
    // this an email rather than one line of prose.
    expect(text).toBe("Hi team, the migration is done we ship on Friday.");
  });

  it("keeps bullets as separate items with punctuation off", () => {
    const profile = resolveLocalStyleProfile(BULLETS_TONE_ID, {
      [BULLETS_TONE_ID]: { grammar: { punctuation: false } },
    });
    if (!profile) throw new Error("bullets profile missing");
    const { text } = applyLocalStyle(
      "ship the release. then measure the error rate.",
      profile,
    );
    // Two plain lines would pass a line count, so each line has to carry its
    // own bullet marker.
    expect(text.split("\n")).toEqual([
      "- Ship the release",
      "- Then measure the error rate",
    ]);
  });

  it("adds no question mark the speaker did not mark with punctuation off", () => {
    const profile = resolveLocalStyleProfile(EMAIL_TONE_ID, {
      [EMAIL_TONE_ID]: { grammar: { punctuation: false } },
    });
    if (!profile) throw new Error("email profile missing");
    const { text } = applyLocalStyle(
      "hi team i can send the deck when you want it",
      profile,
    );
    expect(text).not.toContain("?");
  });

  it("leaves a standalone i alone with punctuation off", () => {
    const profile = resolveLocalStyleProfile(EMAIL_TONE_ID, {
      [EMAIL_TONE_ID]: { grammar: { punctuation: false } },
    });
    if (!profile) throw new Error("email profile missing");
    const { text } = applyLocalStyle(
      "hi team the build is done and i will measure the error rate",
      profile,
    );
    expect(text).toContain("and i will measure");
  });

  it("stays inside a bounded budget on a five minute dictation", () => {
    const sentence =
      "so i think we should move the review to friday and then let me know if that works for you ";
    const long = sentence.repeat(70);
    const started = performance.now();
    const { text } = applyLocalStyleToTone(
      long,
      POLISHED_TONE_ID,
      undefined,
    ) ?? {
      text: "",
    };
    const elapsed = performance.now() - started;
    expect(text.length).toBeGreaterThan(0);
    // Measured on a Linux CI runner; the bound is loose so a slow machine does
    // not flake, and the printed number is what the PR reports.
    console.log(`five minute dictation: ${Math.round(elapsed)}ms`);
    expect(elapsed).toBeLessThan(2000);
  });

  it("stays inside a bounded heap and time budget across chunks", () => {
    // Long enough to cross the chunk cut four times, which is the path that
    // builds a span list and a chunk array per cut.
    const sentence =
      "so i think we should move the review to friday and then let me know if that works for you ";
    const long = sentence.repeat(650);
    applyLocalStyleToTone(long, POLISHED_TONE_ID, undefined);
    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();
    const styled = applyLocalStyleToTone(long, POLISHED_TONE_ID, undefined);
    const elapsed = performance.now() - started;
    const growth = process.memoryUsage().heapUsed - heapBefore;
    console.log(
      `chunked dictation: ${Math.round(elapsed)}ms, heap growth ${Math.round(growth / 1048576)}MB`,
    );
    expect(styled?.text.length ?? 0).toBeGreaterThan(long.length / 2);
    // The run holds about 0.2 MB of text, so 64 MB is the ceiling a runaway
    // allocation trips and a slow machine stays well under.
    //
    // GC is not forced, because that needs `--expose-gc` for the whole vitest
    // run, so the number is a coarse ceiling rather than an allocation
    // measurement. A runaway allocation is the retained output and cannot be
    // collected between the two reads, which is why the guard still holds.
    expect(elapsed).toBeLessThan(5000);
    // A net-growth smoke test, not a peak bound: a temporary allocation that GC
    // reclaims before the second read is invisible here. The time assertion is
    // what catches a runaway sweep.
    expect(growth).toBeLessThan(64 * 1048576);
  });
});
