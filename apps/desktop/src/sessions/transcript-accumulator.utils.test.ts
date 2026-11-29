import { describe, expect, it } from "vitest";
import { createTranscriptAccumulator } from "./transcript-accumulator.utils";

describe("createTranscriptAccumulator", () => {
  it("joins final segments in arrival order", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.appendFinal("first sentence.");
    accumulator.appendFinal("second sentence.");

    expect(accumulator.text()).toBe("first sentence. second sentence.");
    expect(accumulator.finalLength()).toBeGreaterThan(0);
  });

  it("appends each final segment exactly once", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.appendFinal("only words");
    // A duplicated final is the most visible failure of a stop path that
    // settles twice; appending must stay a plain append and not re-emit.
    accumulator.appendFinal("only words");

    expect(accumulator.text()).toBe("only words only words");
  });

  it("shows a partial after the finals while the words are still being revised", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.appendFinal("done.");
    accumulator.setPartial("still talking");
    expect(accumulator.text()).toBe("done. still talking");

    accumulator.setPartial("still talking more");
    expect(accumulator.text()).toBe("done. still talking more");
    expect(accumulator.partialLength()).toBe("still talking more".length);
  });

  it("drops a partial that its final segment replaced", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("the last words");
    accumulator.appendFinal("the last words.");

    // Before this, a stop that landed between the partial and its final kept
    // both, and the row read "the last words the last words.".
    expect(accumulator.text()).toBe("the last words.");
    expect(accumulator.partialLength()).toBe(0);
  });

  it("drops a partial the final re-cased and re-punctuated", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("hello there");
    accumulator.appendFinal("Hello, there.");
    expect(accumulator.text()).toBe("Hello, there.");
  });

  it("keeps a partial that belongs to a later utterance", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("first part");
    accumulator.appendFinal("first part is done.");
    // The final covers the old partial, and the new one is already the next
    // sentence. Clearing it unconditionally would drop a word the user said.
    accumulator.setPartial("and then");

    expect(accumulator.text()).toBe("first part is done. and then");
    expect(accumulator.partialLength()).toBe("and then".length);
  });

  it("does not drop a partial the final only partly covers", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("one two three");
    accumulator.appendFinal("one two");
    // The final is a prefix of the partial, not a replacement for it. Words
    // after the prefix are still unconfirmed and must stay on screen.
    expect(accumulator.text()).toBe("one two one two three");
    expect(accumulator.partialLength()).toBe("one two three".length);
  });

  it("ignores case and whitespace differences when matching a partial", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("  the   last\n words ");
    accumulator.appendFinal("The last words.");
    expect(accumulator.text()).toBe("The last words.");
  });

  it("returns the finals alone once the partial is cleared", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("draft");
    accumulator.appendFinal("draft text");
    accumulator.setPartial("");

    expect(accumulator.text()).toBe("draft text");
    expect(accumulator.partialLength()).toBe(0);
  });

  it("handles an empty transcript", () => {
    const accumulator = createTranscriptAccumulator();
    expect(accumulator.text()).toBe("");
    expect(accumulator.finalLength()).toBe(0);
    accumulator.setPartial("");
    expect(accumulator.text()).toBe("");
  });
});
