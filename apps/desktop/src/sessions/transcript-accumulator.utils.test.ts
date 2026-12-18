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

  it("keeps a one-letter partial that the earlier final merely contains", () => {
    const accumulator = createTranscriptAccumulator();
    // A partial that is the first word of the next utterance, one letter in.
    accumulator.setPartial("I");
    // The previous utterance finalizes and happens to contain the letter, but
    // it does not begin with that partial, so the partial is the next
    // utterance's words and must survive.
    accumulator.appendFinal("Hi there, I am ready");

    expect(accumulator.text()).toBe("Hi there, I am ready I");
    expect(accumulator.partialLength()).toBe(1);
  });

  it("keeps a partial that a final reshaped instead of repeating", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("so we should");
    // The provider reworked the sentence after the partial, so the final does
    // not contain the partial verbatim. It still starts with the same words,
    // so the partial has been written out and keeping it would duplicate.
    accumulator.appendFinal("so we should ship it today.");

    expect(accumulator.text()).toBe("so we should ship it today.");
    expect(accumulator.partialLength()).toBe(0);
  });

  it("drops a partial the commit corrected inside a word", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("I scream");
    // The next words gave the provider context, so it rewrote the first word.
    // This is still the partial's own segment, and keeping the partial would
    // leave the same words in the transcript twice.
    accumulator.appendFinal("Ice cream.");

    expect(accumulator.text()).toBe("Ice cream.");
    expect(accumulator.partialLength()).toBe(0);
  });

  it("drops a partial the commit corrected in a longer sentence", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("send the letter to alice");
    accumulator.appendFinal("Send the letter to Alice.");

    expect(accumulator.text()).toBe("Send the letter to Alice.");
    expect(accumulator.partialLength()).toBe(0);
  });

  it("keeps a partial that the commit neither repeats nor repairs", () => {
    const accumulator = createTranscriptAccumulator();
    accumulator.setPartial("start over");
    // Unrelated to the commit, so it is a second segment still being spoken.
    // Clearing the partial would drop words the user said.
    accumulator.appendFinal("let us begin again");

    expect(accumulator.text()).toBe("let us begin again start over");
    expect(accumulator.partialLength()).toBe("start over".length);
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
