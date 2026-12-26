import { getHeapStatistics } from "node:v8";
import { describe, expect, it } from "vitest";
import {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  EMAIL_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
} from "../tone.utils";
import { applyLocalStyle, applyLocalStyleToTone } from "./engine.utils";
import type { LocalStyleProfileOverrides } from "./local-style.types";
import { resolveLocalStyleProfile } from "./profiles.utils";

type CorpusCase = {
  input: string;
  expected: string;
  overrides?: LocalStyleProfileOverrides;
};

const run = (
  input: string,
  overrides: LocalStyleProfileOverrides = {},
): string => {
  const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
    [POLISHED_TONE_ID]: overrides,
  });
  if (!profile) throw new Error("polished profile missing");
  return applyLocalStyle(input, profile).text;
};

const CLEAN_CASES: CorpusCase[] = [
  {
    input: "We shipped the release on Friday.",
    expected: "We shipped the release on Friday.",
  },
  {
    input: "The API returned a 500 error.",
    expected: "The API returned a 500 error.",
  },
  {
    input: "Please review the attached document.",
    expected: "Please review the attached document.",
  },
  {
    input: "The meeting is at 3:30 PM.",
    expected: "The meeting is at 3:30 PM.",
  },
  {
    input: "She said the file is in /tmp/output.log.",
    expected: "She said the file is in /tmp/output.log.",
  },
  {
    input: "Email support@example.com for help.",
    expected: "Email support@example.com for help.",
  },
  {
    input: "The color is blue.",
    expected: "The color is blue.",
  },
  {
    input: "They were late because of traffic.",
    expected: "They were late because of traffic.",
  },
  {
    input: "I have 42 open issues.",
    expected: "I have 42 open issues.",
  },
  {
    input: "What I need is a break.",
    expected: "What I need is a break.",
  },
  {
    input: "Will Smith is here.",
    expected: "Will Smith is here.",
  },
  {
    input: "Dr. Smith arrived at 9 a.m.",
    expected: "Dr. Smith arrived at 9 a.m.",
  },
  {
    input: "The U.S. government announced a change.",
    expected: "The U.S. government announced a change.",
  },
  {
    input: "use the draft e.g. the short one.",
    expected: "Use the draft e.g. the short one.",
  },
  {
    input: 'He said "i am fine".',
    expected: 'He said "i am fine".',
  },
  {
    input: "The report covers Q3 revenue and Q4 guidance.",
    expected: "The report covers Q3 revenue and Q4 guidance.",
  },
];

const CORRECTION_CASES: CorpusCase[] = [
  { input: "um uh we need to ship", expected: "We need to ship." },
  {
    input: "I I think we should go",
    expected: "I think we should go.",
  },
  {
    input: "send it Monday no wait Tuesday",
    expected: "Send it Tuesday.",
  },
  {
    input: "more then five people",
    expected: "More than five people.",
  },
  {
    input: "there is many reasons",
    expected: "There are many reasons.",
  },
  { input: "he don't know", expected: "He doesn't know." },
  {
    input: "a apple and an banana",
    expected: "An apple and a banana.",
  },
  {
    input: "could of been better",
    expected: "Could have been better.",
  },
  { input: "its a good idea", expected: "It's a good idea." },
  { input: "your welcome", expected: "You're welcome." },
  { input: "i think i can", expected: "I think I can." },
  {
    input: "hello comma world period",
    expected: "Hello, world.",
  },
  {
    input: "the period of time",
    expected: "The period of time.",
  },
  {
    input: "send a heart emoji",
    expected: "Send a \u2764\uFE0F.",
  },
  {
    input: "we need twenty three units",
    expected: "We need 23 units.",
  },
  {
    input: "the total is one hundred dollars",
    expected: "The total is $100.",
  },
  {
    input: "teh adress is wrong",
    expected: "The address is wrong.",
  },
  {
    input: "can you send the file over",
    expected: "Can you send the file over?",
  },
  {
    input: "is the file ready",
    expected: "Is the file ready?",
  },
  {
    input: "the weather is wet. we need to ship today.",
    expected: "The weather is wet. We need to ship today.",
  },
  {
    input: "send it to mike at example dot com today",
    expected: "Send it to mike@example.com today.",
  },
  {
    input: "go to example dot com for the schedule",
    expected: "Go to example.com for the schedule.",
  },
  {
    input: "reply to jane at acme dot org",
    expected: "Reply to jane@acme.org.",
  },
  {
    input: "we sent the report and plan to meet at example dot com",
    expected: "We sent the report and plan to meet at example.com.",
  },
];

const PROFILE_CASES: CorpusCase[] = [
  {
    input: "we need to ship in order to hit the date",
    overrides: { concision: "light" },
    expected: "We need to ship to hit the date.",
  },
  {
    input: "I think we should go",
    overrides: { concision: "light", strictness: "balanced" },
    expected: "We should go.",
  },
  {
    input: "we don't wanna go",
    overrides: { register: "formal" },
    expected: "We do not want to go.",
  },
  {
    input: "we do not want to go",
    overrides: { register: "casual", contractions: "contract" },
    expected: "We don't want to go.",
  },
  {
    input: "the colour is nice",
    overrides: { spellingVariant: "american" },
    expected: "The color is nice.",
  },
  {
    input: "the color is nice",
    overrides: { spellingVariant: "british" },
    expected: "The colour is nice.",
  },
  {
    input: "um we shipped",
    overrides: { cleanup: { fillers: false } },
    expected: "Um we shipped.",
  },
];

const ALL_CASES = [...CLEAN_CASES, ...CORRECTION_CASES, ...PROFILE_CASES];

describe("local style corpus", () => {
  it.each(ALL_CASES)("styles $input", ({ input, expected, overrides }) => {
    expect(run(input, overrides)).toBe(expected);
  });

  it.each(ALL_CASES)("is idempotent for $input", ({ input, overrides }) => {
    const first = run(input, overrides);
    expect(run(first, overrides)).toBe(first);
  });

  it("keeps protected substrings in a noisy dictation", () => {
    const output = run(
      "um send it to john@example.com no wait jane@example.com and open https://example.com/a_b?x=1 then run `pnpm test`",
    );
    expect(output).toContain("jane@example.com");
    expect(output).not.toContain("john@example.com");
    expect(output).toContain("https://example.com/a_b?x=1");
    expect(output).toContain("`pnpm test`");
  });

  it("applies dictionary casing after every correction", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
      [POLISHED_TONE_ID]: {},
    });
    if (!profile) throw new Error("profile missing");
    const result = applyLocalStyle("we use mausvoice daily", profile, {
      dictionaryTerms: ["mausVoice"],
    });
    expect(result.text).toBe("We use mausVoice daily.");
  });

  it("reports the rules that changed the text", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
      [POLISHED_TONE_ID]: {},
    });
    if (!profile) throw new Error("profile missing");
    const result = applyLocalStyle("um teh adress is wrong", profile);
    expect(result.ruleIds).toContain("filler.hesitation");
    expect(result.ruleIds).toContain("grammar.spelling");
  });

  it("stays under the fast-path budget on a realistic dictation", () => {
    const input =
      "um so i think we should uh send the draft to sarah by friday and then we can review it on monday";
    run(input);
    const times: number[] = [];
    for (let index = 0; index < 21; index += 1) {
      const started = performance.now();
      run(input);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.floor(times.length / 2)]).toBeLessThan(5);
  });

  it("styles a long dictation in bounded time", () => {
    const input = Array.from(
      { length: 300 },
      (_, index) => `Sentence number ${index} is here.`,
    ).join(" ");
    const started = performance.now();
    const output = run(input);
    const elapsed = performance.now() - started;
    expect(output.length).toBeGreaterThan(input.length / 2);
    expect(elapsed).toBeLessThan(1000);
  });
});

/**
 * Whole-pipeline cases taken from how people actually dictate. Each one used to
 * come back as a single run-on sentence, because the engine only appended a
 * final stop and the structured styles read sentences.
 */
const DICTATION_CASES: ReadonlyArray<{
  name: string;
  toneId: string;
  input: string;
  expected: string;
}> = [
  {
    name: "turns a dictated comma before a new clause into a sentence break",
    toneId: POLISHED_TONE_ID,
    input:
      "so um we we need to ship the build on monday no wait tuesday comma and then i will send an update to the team question mark",
    expected:
      "We need to ship the build on Tuesday. Then I will send an update to the team?",
  },
  {
    name: "keeps a dictated paragraph break between two paragraphs",
    toneId: POLISHED_TONE_ID,
    input: "the migration is done new paragraph we ship on friday",
    expected: "The migration is done\n\nWe ship on Friday.",
  },
  {
    name: "restores the boundaries of a spoken update",
    toneId: POLISHED_TONE_ID,
    input:
      "um so basically i wanted to say that we should probably move the meeting to tuesday at three pm and uh let me know if that works for you",
    expected:
      "Basically, I wanted to say that we should probably move the meeting to Tuesday at 3 PM. Let me know if that works for you.",
  },
  {
    name: "reads a request with a greeting and a quarter",
    toneId: POLISHED_TONE_ID,
    input:
      "hey john can you send me the q three report by friday i need it for the board meeting",
    expected:
      "Hey John, can you send me the Q3 report by Friday. I need it for the board meeting.",
  },
  {
    name: "keeps a self-correction from doubling the phrase",
    toneId: POLISHED_TONE_ID,
    input:
      "send it to john no wait send it to jane she is handling the vendor now",
    // "she is" opens a second sentence, so the name that follows the
    // self-correction is not glued to it.
    expected: "Send it to jane. She is handling the vendor now.",
  },
  {
    name: "leaves a quoted repeat alone when collapsing a stutter",
    toneId: POLISHED_TONE_ID,
    input: 'keep "red blue red blue" as the label',
    // The quoted words are one protected span, so the phrase repeat inside it
    // is never cut. The closing quote used to be deleted with the repeat.
    expected: 'Keep "red blue red blue" as the label.',
  },
  {
    name: "honours dictated punctuation words",
    toneId: POLISHED_TONE_ID,
    input:
      "the meeting is on monday period i will bring the slides comma and the laptop period",
    expected:
      "The meeting is on Monday. I will bring the slides, and the laptop.",
  },
  {
    name: "builds an email with a greeting, paragraphs and a closing",
    toneId: EMAIL_TONE_ID,
    input:
      "hi team i wanted to give you an update on the launch we finished the migration and we are now testing the new flow let me know if you have questions thanks",
    expected:
      "Hi team, I wanted to give you an update on the launch. We finished the migration and we are now testing the new flow.\n\nLet me know if you have questions.\n\nThanks.",
  },
  {
    name: "asks a chat question with the right mark",
    toneId: CHAT_TONE_ID,
    input:
      "hey are we still on for lunch tomorrow at noon i can do one pm if that is better",
    expected:
      "Hey, are we still on for lunch tomorrow at noon? I can do 1 PM if that is better.",
  },
  {
    name: "splits a dictated list into steps",
    toneId: BULLETS_TONE_ID,
    input:
      "i need to buy milk eggs and bread then call the dentist and finish the quarterly report before friday",
    expected:
      "- I need to buy milk eggs and bread\n- Call the dentist\n- Finish the quarterly report before Friday",
  },
  {
    name: "files a request as an action even when it opens with a status",
    toneId: NOTES_TONE_ID,
    input:
      "project update the migration is done and the tests pass but we still need to update the docs also remember to tell sarah about the new endpoint and follow up with the design team next week",
    expected:
      "Actions\n- [ ] Project update the migration is done and the tests pass, but we still need to update the docs\n- [ ] Also remember to tell sarah about the new endpoint\n- [ ] Follow up with the design team next week",
  },
  {
    name: "files a status note as a note",
    toneId: NOTES_TONE_ID,
    input: "project update the migration is done",
    expected: "Notes\n- Project update the migration is done",
  },
];

describe("local style corpus, real dictation", () => {
  for (const item of DICTATION_CASES) {
    it(item.name, () => {
      const result = applyLocalStyleToTone(item.input, item.toneId, undefined);
      expect(result?.text).toBe(item.expected);
    });
  }
});

/**
 * A precision budget rather than a case list.
 *
 * The exact-output cases above pin what a specific rule must do. This sample
 * states the promise a person actually cares about, that text they already got
 * right comes back untouched, as a rate, so a rule that starts over-reaching
 * fails here before a user notices it.
 */
const CLEAN_DICTATION = [
  "We shipped the release on Friday.",
  "The API returned a 500 error.",
  "Please review the attached document.",
  "The meeting is at 3:30 PM.",
  "She said the file is in /tmp/output.log.",
  "The dot com bubble burst in 2000.",
  "We bought the domain dot com.",
  "Email support@example.com for help.",
  "The color is blue.",
  "They were late because of traffic.",
  "Our revenue grew by 12 percent last quarter.",
  "I will send the deck tomorrow morning.",
  "The team agreed to move the launch to March.",
  "He asked whether the invoice had been paid.",
  "We need two more days to finish the migration.",
  "The report covers Q3 and Q4 of last year.",
  "Please confirm the time and I will book the room.",
  "The tests pass on Linux and on Windows.",
  "She owns the design and he owns the API.",
  "The client signed the contract on Monday.",
  "We deployed version 2.4.1 this afternoon.",
  "The invoice is due on the 15th of next month.",
  "Our support hours are 9 to 5 on weekdays.",
  "The new dashboard loads in under a second.",
  "They reviewed the pull request and approved it.",
  "The office is closed on public holidays.",
];

describe("local style precision budget", () => {
  it("leaves at least 95 percent of already-correct dictation unchanged", () => {
    const changed = CLEAN_DICTATION.filter((input) => run(input) !== input);
    const unchangedRate = 1 - changed.length / CLEAN_DICTATION.length;
    expect(
      unchangedRate,
      `changed: ${changed.join(" | ")}`,
    ).toBeGreaterThanOrEqual(0.95);
  });

  it("changes every dictation in the correction sample", () => {
    const missed = CORRECTION_CASES.filter(
      (item) => run(item.input, item.overrides) === item.input,
    );
    expect(missed.map((item) => item.input)).toHaveLength(0);
  });

  it("produces the same output twice for every clean sentence", () => {
    for (const input of CLEAN_DICTATION) {
      const first = run(input);
      expect(run(input)).toBe(first);
    }
  });
});

/**
 * Aggregate token-level precision and recall over the whole corpus, plus a
 * peak-memory measurement on a long dictation. The pass counts above say
 * whether a case matched; these say how much of the output is right when it
 * does not, which is what a small rule change can silently move.
 */
const tokenize = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

const lcsLength = (
  left: readonly string[],
  right: readonly string[],
): number => {
  if (left.length === 0 || right.length === 0) return 0;
  let previous = new Uint32Array(right.length + 1);
  let current = new Uint32Array(right.length + 1);
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      current[column] =
        left[row - 1] === right[column - 1]
          ? previous[column - 1] + 1
          : Math.max(previous[column], current[column - 1]);
    }
    const swap = previous;
    previous = current;
    current = swap;
    current.fill(0);
  }
  return previous[right.length];
};

describe("local style aggregate metrics", () => {
  it("keeps token precision and recall over the labelled corpus", () => {
    const pairs: Array<{ input: string; expected: string; actual: string }> =
      ALL_CASES.map((item) => ({
        input: item.input,
        expected: item.expected,
        actual: run(item.input, item.overrides),
      }));
    for (const item of DICTATION_CASES) {
      pairs.push({
        input: item.input,
        expected: item.expected,
        actual:
          applyLocalStyleToTone(item.input, item.toneId, undefined)?.text ??
          item.input,
      });
    }
    let produced = 0;
    let expected = 0;
    let matched = 0;
    for (const pair of pairs) {
      const actualTokens = tokenize(pair.actual);
      const expectedTokens = tokenize(pair.expected);
      produced += actualTokens.length;
      expected += expectedTokens.length;
      matched += lcsLength(actualTokens, expectedTokens);
    }
    const precision = matched / produced;
    const recall = matched / expected;
    expect(
      precision,
      `precision=${precision.toFixed(4)} recall=${recall.toFixed(4)} over ${pairs.length} cases`,
    ).toBeGreaterThanOrEqual(0.95);
    expect(
      recall,
      `precision=${precision.toFixed(4)} recall=${recall.toFixed(4)} over ${pairs.length} cases`,
    ).toBeGreaterThanOrEqual(0.95);
  });

  it("measures peak memory on a long dictation", () => {
    const input = Array.from(
      { length: 800 },
      (_, index) => `Sentence number ${index} has a few words in it.`,
    ).join(" ");
    // Warm the module and the rule caches so their allocation is not read as
    // the cost of this dictation.
    run(input.slice(0, 2000));
    const heapBefore = getHeapStatistics();
    const retainedBefore = process.memoryUsage().heapUsed;
    const output = run(input);
    const heapAfter = getHeapStatistics();
    const retainedAfter = process.memoryUsage().heapUsed;
    const peakDelta =
      heapAfter.peak_malloced_memory - heapBefore.peak_malloced_memory;
    const retainedDelta = retainedAfter - retainedBefore;
    expect(output.length).toBeGreaterThan(input.length / 2);
    expect(
      peakDelta,
      `peak malloc delta=${peakDelta} retained delta=${retainedDelta} for ${input.length} characters`,
    ).toBeLessThan(256 * 1024 * 1024);
  });
});
