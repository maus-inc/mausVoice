import { describe, expect, it } from "vitest";

import { uniqueProfileLabels } from "./profile-labels.utils";

const suffix = (name: string, attempt: number): string =>
  attempt === 1 ? `${name} (custom)` : `${name} ${attempt} (custom)`;

describe("uniqueProfileLabels", () => {
  it("leaves a name that collides with nothing alone", () => {
    expect(uniqueProfileLabels(["Polished"], ["Standup"], suffix)).toEqual([
      "Standup",
    ]);
  });

  it("suffixes a name that repeats a reserved label", () => {
    expect(uniqueProfileLabels(["Polished"], ["Polished"], suffix)).toEqual([
      "Polished (custom)",
    ]);
  });

  it("compares labels trimmed and case folded", () => {
    expect(uniqueProfileLabels(["Polished"], ["  polished "], suffix)).toEqual([
      "polished (custom)",
    ]);
  });

  it("keeps two profiles with one name apart", () => {
    expect(
      uniqueProfileLabels(["Polished"], ["Notes", "Notes"], suffix),
    ).toEqual(["Notes", "Notes (custom)"]);
  });

  it("suffixes a name that matches a generated label", () => {
    expect(
      uniqueProfileLabels(
        ["Polished"],
        ["Polished (custom)", "Polished"],
        suffix,
      ),
    ).toEqual(["Polished (custom)", "Polished 2 (custom)"]);
  });

  it("hands out no two equal labels", () => {
    const labels = uniqueProfileLabels(
      ["Notes", "Notes (custom)"],
      ["Notes", "Notes", "notes (custom 2)"],
      suffix,
    );

    expect(new Set(labels.map((label) => label.toLowerCase())).size).toBe(
      labels.length,
    );
  });
});
