import { describe, expect, it } from "vitest";
import {
  PREVIEW_DIFF_TOKEN_LIMIT,
  diffPreviewText,
  type PreviewDiffSegment,
} from "./preview-diff";

const text = (segments: readonly PreviewDiffSegment[]): string =>
  segments
    .filter((segment) => segment.kind !== "removed")
    .map((segment) => segment.text)
    .join("");

const marked = (segments: readonly PreviewDiffSegment[]): string =>
  segments
    .map((segment) =>
      segment.kind === "same"
        ? segment.text
        : `[${segment.kind}:${segment.text}]`,
    )
    .join("");

describe("diffPreviewText", () => {
  it("marks nothing when the style changed nothing", () => {
    const diff = diffPreviewText(
      "Move the review to Friday.",
      "Move the review to Friday.",
    );

    expect(diff?.changes).toBe(0);
    expect(diff?.segments).toEqual([
      { kind: "same", text: "Move the review to Friday." },
    ]);
  });

  it("keeps a moved word unmarked over a matching space", () => {
    const diff = diffPreviewText("milk now", "buy milk");
    const milk = diff!.segments.filter(
      (segment) => segment.text.trim() === "milk",
    );
    expect(milk.length).toBeGreaterThan(0);
    expect(milk.every((segment) => segment.kind === "same")).toBe(true);
    expect(
      diff!.segments.some(
        (segment) => segment.kind === "added" && segment.text.trim() === "buy",
      ),
    ).toBe(true);
    expect(
      diff!.segments.some(
        (segment) =>
          segment.kind === "removed" && segment.text.trim() === "now",
      ),
    ).toBe(true);
  });

  it("marks a removed word and keeps the result reconstructible", () => {
    const diff = diffPreviewText(
      "um so i think we should go",
      "so i think we should go",
    );

    expect(diff?.changes).toBe(1);
    expect(marked(diff!.segments)).toBe("[removed:um ]so i think we should go");
    expect(text(diff!.segments)).toBe("so i think we should go");
  });

  it("counts a replacement as one change, not two", () => {
    const diff = diffPreviewText("send it monday", "send it Tuesday");

    expect(diff?.changes).toBe(1);
    expect(marked(diff!.segments)).toBe(
      "send it [removed:monday][added:Tuesday]",
    );
    expect(text(diff!.segments)).toBe("send it Tuesday");
  });

  it("counts separate edits separately", () => {
    // The dropped "um send" and its replacement "Send" are one edit, and the
    // corrected day is the other.
    const diff = diffPreviewText("um send it monday", "Send it Tuesday");

    expect(diff?.changes).toBe(2);
    expect(text(diff!.segments)).toBe("Send it Tuesday");
  });

  it("does not mark a capital or a full stop the style moved", () => {
    // The engine capitalises the sentence and lands the full stop on the last
    // word. Neither is the change a reader is looking for, and marking both
    // would strike most of every sentence.
    const diff = diffPreviewText(
      "the review is on friday",
      "The review is on Friday.",
    );

    expect(diff?.changes).toBe(0);
    expect(text(diff!.segments)).toBe("The review is on Friday.");
  });

  it("treats a run of sentence marks as one the style moved", () => {
    const diff = diffPreviewText("that is great", "That is great!!!?");

    expect(diff?.changes).toBe(0);
    expect(text(diff!.segments)).toBe("That is great!!!?");
  });

  it("still marks punctuation that differs on its own", () => {
    const diff = diffPreviewText("ready, set", "ready. set");

    expect(diff?.changes).toBe(1);
    expect(marked(diff!.segments)).toBe("[removed:ready,][added:ready.] set");
  });

  it("keeps line breaks and list markers the style added", () => {
    const diff = diffPreviewText(
      "move the review let me know",
      "- Move the review\n- Let me know",
    );

    expect(text(diff!.segments)).toBe("- Move the review\n- Let me know");
    expect(diff!.changes).toBeGreaterThan(0);
  });

  it("does not count a collapsed space as a change", () => {
    const diff = diffPreviewText("two  spaces", "two spaces");

    expect(diff?.changes).toBe(0);
    expect(text(diff!.segments)).toBe("two spaces");
  });

  it("marks every word of a result the style emptied", () => {
    const diff = diffPreviewText("hello there", "");

    expect(diff?.changes).toBe(1);
    expect(diff?.segments).toEqual([{ kind: "removed", text: "hello there" }]);
  });

  it("gives up on text too long to compare, so the panel cannot stall", () => {
    const long = Array.from(
      { length: PREVIEW_DIFF_TOKEN_LIMIT + 1 },
      (_, index) => `word${index}`,
    ).join(" ");

    expect(diffPreviewText(long, `${long} again`)).toBeNull();
  });

  it("marks a word the style wrote in a place the sample left empty", () => {
    const diff = diffPreviewText(
      "there is many reasons",
      "there are many reasons",
    );

    expect(marked(diff!.segments)).toBe(
      "there [removed:is][added:are] many reasons",
    );
    expect(text(diff!.segments)).toBe("there are many reasons");
  });
});
