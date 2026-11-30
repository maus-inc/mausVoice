import { describe, expect, it } from "vitest";
import { LOCAL_STYLE_CORPUS } from "./__fixtures__/local-style-corpus";
import { applyLocalStyle, localStyleProfileForTone } from "./index";

const outputFor = (input: string, profileId: string) =>
  applyLocalStyle({
    text: input,
    toneId: profileId,
    profile: localStyleProfileForTone(profileId) ?? undefined,
    dictionaryTerms: ["mausVoice"],
  }).text;

describe("local style evaluation corpus", () => {
  const correctionCases = LOCAL_STYLE_CORPUS.filter(
    (entry) => entry.clean !== true && entry.mustInclude,
  );
  const cleanCases = LOCAL_STYLE_CORPUS.filter((entry) => entry.clean === true);
  const protectedCases = LOCAL_STYLE_CORPUS.filter(
    (entry) => entry.protectedText,
  );

  it("recalls the correction on at least 90 percent of error cases", () => {
    const failed: string[] = [];
    for (const entry of correctionCases) {
      const output = outputFor(entry.input, entry.profileId);
      const includes = (entry.mustInclude ?? []).every((fragment) =>
        output.includes(fragment),
      );
      const excludes = (entry.mustNotInclude ?? []).every(
        (fragment) => !output.includes(fragment),
      );
      if (!includes || !excludes) {
        failed.push(`${entry.id}: ${JSON.stringify(output)}`);
      }
    }
    const recall =
      (correctionCases.length - failed.length) / correctionCases.length;
    expect(failed, failed.join("\n")).toHaveLength(0);
    expect(recall).toBeGreaterThanOrEqual(0.9);
  });

  it("leaves at least 90 percent of already-correct text unchanged", () => {
    const changed: string[] = [];
    for (const entry of cleanCases) {
      const output = outputFor(entry.input, entry.profileId);
      if (output !== entry.input)
        changed.push(`${entry.id}: ${JSON.stringify(output)}`);
    }
    const unchangedRate =
      (cleanCases.length - changed.length) / cleanCases.length;
    expect(changed, changed.join("\n")).toHaveLength(0);
    expect(unchangedRate).toBeGreaterThanOrEqual(0.9);
  });

  it("retains every protected span", () => {
    const lost: string[] = [];
    for (const entry of protectedCases) {
      const output = outputFor(entry.input, entry.profileId);
      for (const fragment of entry.protectedText ?? []) {
        if (!output.includes(fragment)) {
          lost.push(
            `${entry.id}: missing ${fragment} in ${JSON.stringify(output)}`,
          );
        }
      }
    }
    expect(lost, lost.join("\n")).toHaveLength(0);
  });

  it("is deterministic and idempotent across the corpus", () => {
    for (const entry of LOCAL_STYLE_CORPUS) {
      const once = outputFor(entry.input, entry.profileId);
      expect(outputFor(entry.input, entry.profileId)).toBe(once);
      expect(outputFor(once, entry.profileId)).toBe(once);
    }
  });

  it("keeps correction precision high by adding no filler on clean text", () => {
    const filler = /\b(?:um|uh|er|ah|hmm)\b/i;
    for (const entry of cleanCases) {
      expect(outputFor(entry.input, entry.profileId)).not.toMatch(filler);
    }
  });
});

describe("local style performance budget", () => {
  const measureMedian = (input: string, runs: number): number => {
    const durations: number[] = [];
    for (let index = 0; index < runs; index += 1) {
      const started = performance.now();
      outputFor(input, "local-standard");
      durations.push(performance.now() - started);
    }
    durations.sort((left, right) => left - right);
    return durations[Math.floor(durations.length / 2)];
  };

  it("stays inside the short, medium and long budgets", () => {
    const short = "um send the teh report by friday no wait thursday";
    const medium =
      "um so I think we should probably send the report to the team by friday no wait thursday. We also need to update the the client and confirm the launch date. Thanks.";
    const long = `${"um we need to ship the the release and email the team. ".repeat(300)}end marker`;

    const shortMedian = measureMedian(short, 25);
    const mediumMedian = measureMedian(medium, 15);
    const longMedian = measureMedian(long, 5);

    expect(shortMedian).toBeLessThan(25);
    expect(mediumMedian).toBeLessThan(100);
    expect(longMedian).toBeLessThan(750);
  });
});
