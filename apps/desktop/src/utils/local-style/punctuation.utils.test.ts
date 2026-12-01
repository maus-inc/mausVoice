import { describe, expect, it } from "vitest";
import { restorePunctuation } from "./punctuation.utils";

const restore = (
  text: string,
  options: { listMode?: boolean; terms?: readonly string[] } = {},
): string =>
  restorePunctuation(text, options.terms ?? [], {
    listMode: options.listMode ?? false,
  }).text;

describe("restorePunctuation", () => {
  it("puts the comma a greeting needs after the name", () => {
    expect(restore("hey john can you send me the report by friday")).toBe(
      "Hey John, can you send me the report by friday",
    );
  });

  it("does not read a pronoun as a name", () => {
    expect(restore("hi i wanted to ask about the release")).toBe(
      "Hi, i wanted to ask about the release",
    );
  });

  it("puts the comma a leading adverb needs", () => {
    expect(restore("basically we should ship it")).toBe(
      "Basically, we should ship it",
    );
  });

  it("splits a clause the speaker opened with then", () => {
    expect(
      restore("i need to buy milk and eggs then call the dentist about it"),
    ).toBe("I need to buy milk and eggs. Then, call the dentist about it");
  });

  it("splits a request that follows a statement", () => {
    expect(
      restore(
        "the meeting moved to tuesday at three pm let me know if it works",
      ),
    ).toBe("The meeting moved to tuesday at three pm. Let me know if it works");
  });

  it("takes the conjunction with the clause it introduces", () => {
    expect(
      restore("we shipped the release and then we started the migration work"),
    ).toBe("We shipped the release. Then, we started the migration work");
  });

  it("puts a comma before but when a clause follows", () => {
    expect(restore("the tests pass but the docs still need an update")).toBe(
      "The tests pass, but the docs still need an update",
    );
  });

  it("splits before a pronoun that opens a long clause", () => {
    expect(
      restore(
        "i wanted to share the launch update we finished the migration today",
      ),
    ).toBe(
      "I wanted to share the launch update. We finished the migration today",
    );
  });

  it("marks an inverted question", () => {
    expect(restore("can you send the file over before the standup")).toBe(
      "Can you send the file over before the standup?",
    );
  });

  it("marks a wh question with an auxiliary", () => {
    expect(restore("how do we get the report into the shared drive")).toBe(
      "How do we get the report into the shared drive?",
    );
  });

  it("leaves a statement that opens with what or will alone", () => {
    expect(restore("what i need is a break")).toBe("What i need is a break");
    expect(restore("will smith is here for the review")).toBe(
      "Will smith is here for the review",
    );
  });

  it("drops the sequence word in list mode", () => {
    expect(
      restore("buy milk then call the dentist and finish the report", {
        listMode: true,
      }),
    ).toBe("Buy milk. Call the dentist. Finish the report");
  });

  it("only capitalizes a short dictation", () => {
    expect(restore("ship it")).toBe("Ship it");
  });

  it("never rewrites a protected span", () => {
    expect(
      restore("the file is at src/index.ts then we can ship it to prod"),
    ).toBe("The file is at src/index.ts. Then, we can ship it to prod");
  });

  it("is idempotent", () => {
    const once = restore(
      "hey team i wanted to share the update then we can plan the next step",
    );
    expect(restore(once)).toBe(once);
  });
});
