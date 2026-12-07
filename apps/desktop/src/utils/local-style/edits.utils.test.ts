import { describe, expect, it } from "vitest";
import { applyLocalEdits, type LocalEdit } from "./edits.utils";

const edit = (
  start: number,
  end: number,
  replacement: string,
  priority: number,
): LocalEdit => ({
  start,
  end,
  replacement,
  priority,
  confidence: 1,
  ruleId: "test.rule",
  category: "punctuation",
});

describe("applyLocalEdits", () => {
  it("keeps a higher priority edit over one it overlaps", () => {
    const text = "alpha beta";
    const result = applyLocalEdits(text, [
      edit(6, 10, "second", 30),
      edit(0, 10, "first", 80),
    ]);
    expect(result.text).toBe("first");
    expect(result.applied).toHaveLength(1);
  });

  it("applies a dense set of independent edits", () => {
    // The resolution used to scan every accepted edit for each candidate, which
    // is quadratic once a chunk is dense with fixes. Every edit here is
    // independent, so all of them must survive.
    const text = "a  ".repeat(2000).trimEnd();
    const edits: LocalEdit[] = [];
    for (let index = 0; index < text.length - 2; index += 3) {
      edits.push(edit(index + 1, index + 3, " ", 60));
    }
    const result = applyLocalEdits(text, edits);
    expect(result.applied).toHaveLength(edits.length);
    expect(result.text).toBe("a ".repeat(2000).trimEnd());
  });
});
