import { describe, expect, it } from "vitest";
import { restorePunctuation } from "./punctuation.utils";

const restore = (
  text: string,
  options: {
    listMode?: boolean;
    terms?: readonly string[];
    capitalize?: boolean;
    language?: string;
    inferQuestionMark?: boolean;
  } = {},
): string =>
  restorePunctuation(text, options.terms ?? [], {
    listMode: options.listMode ?? false,
    capitalize: options.capitalize,
    language: options.language,
    inferQuestionMark: options.inferQuestionMark,
  }).text;

describe("restorePunctuation", () => {
  it("capitalizes a letter outside the basic plane at a sentence start", () => {
    // U+10400 DESERET CAPITAL LONG I uppercases from U+10428, two UTF-16 units
    // each, so a single-unit read left the sentence lowercase.
    expect(
      restore("\u{10428} was the first letter", { capitalize: true }),
    ).toBe("\u{10400} was the first letter");
  });

  it("places an inferred question mark after a quoted object", () => {
    // The quotation is what the question is about, not a question of its own,
    // so the mark belongs outside it.
    expect(
      restore('can you show me "ready".', { inferQuestionMark: true }),
    ).toBe('Can you show me "ready"?');
  });

  it("replaces a dictated stop inside a quote when it infers a question mark", () => {
    // The stop the speaker dictated sits inside the quote, and "ready."? would
    // carry two marks, so the inferred one replaces it. This is the one place a
    // final mark edits inside a quote, and the name says so rather than
    // claiming the quote is preserved.
    expect(
      restore('can you show me "ready."', { inferQuestionMark: true }),
    ).toBe('Can you show me "ready"?');
  });

  it("places an inferred stop outside a quoted fragment", () => {
    // The cue that opens the next sentence sits outside the quote, so the stop
    // must not be written inside the words the speaker quoted.
    expect(
      restore('we heard her say "ship it" then we checked the logs.'),
    ).toBe('We heard her say "ship it". Then we checked the logs.');
  });

  it("keeps a dictated question mark inside the quote", () => {
    expect(
      restore('did he ask "is it ready?"', { inferQuestionMark: true }),
    ).toBe('Did he ask "is it ready?"');
  });

  it("does not treat an abbreviation dot as a sentence end", () => {
    // "Dr." closes an abbreviation. Counting its dot as a boundary resets the
    // word count, so the pronoun clause after it was never split off.
    expect(restore("I met Dr. Smith he was late.")).toBe(
      "I met Dr. Smith. He was late.",
    );
  });

  it("reads the second mark of a two mark stop as the sentence end", () => {
    // The `?` is followed by `!` with no space, so it does not end the sentence
    // on its own. The scan has to reach the `!`, or the `then` cue adds a period
    // and produces "build?!.".
    expect(restore("we shipped the whole build?! Then we rest.")).toBe(
      "We shipped the whole build?! Then we rest.",
    );
  });

  it("reuses a stop the speaker already dictated", () => {
    // "Inc." ends the sentence, so the boundary after it must not add a second
    // stop on top of the one already there.
    expect(restore("We work at Acme Inc. then we ship.")).toBe(
      "We work at Acme Inc. Then we ship.",
    );
  });

  it("splits every step of a long dictated list", () => {
    // Prose is capped at one boundary per four words so a chatty sentence is
    // not chopped up. A list step is short by nature, and the cap merged the
    // later steps into one bullet.
    expect(
      restore(
        "call mom then buy milk then call dad then buy eggs then send mail then review deck then fix bug then ship build",
        { listMode: true },
      ),
    ).toBe(
      "Call mom. Buy milk. Call dad. Buy eggs. Send mail. Review deck. Fix bug. Ship build",
    );
  });

  it("keeps the alternative half of an or-then sentence", () => {
    expect(
      restore("we can ship this today or then we can wait until monday"),
    ).toBe("We can ship this today or then we can wait until monday");
  });

  it("keeps an exclamation the speaker dictated", () => {
    expect(restore("can you send the file!")).toBe("Can you send the file!");
  });

  it("drops a question mark the pass was told not to infer", () => {
    // The option has to reach the boundary marks, not only the closing one.
    expect(
      restore("can you send the file then we can review it", {
        inferQuestionMark: false,
      }),
    ).toBe("Can you send the file. Then we can review it");
  });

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
    ).toBe("I need to buy milk and eggs. Then call the dentist about it");
  });

  it("keeps an adverb that sits between a modal and its verb", () => {
    // "should" governs "send", so the clause never ended at the cue.
    expect(restore("i think we should also send the report")).toBe(
      "I think we should also send the report",
    );
    // A cue followed by a subject is still a boundary.
    expect(
      restore("we shipped the release and then we started the migration work"),
    ).toBe("We shipped the release. Then we started the migration work");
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
    ).toBe("We shipped the release. Then we started the migration work");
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

  it("marks an is there or must you question", () => {
    // `there` is a subject and `must` an auxiliary, so both open a question the
    // same way "is it" and "can you" do.
    expect(restore("is there anything left in the queue")).toBe(
      "Is there anything left in the queue?",
    );
    expect(restore("must you close the laptop before the call")).toBe(
      "Must you close the laptop before the call?",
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

  it("keeps a protected dictionary term that ends on its own comma", () => {
    // The comma is part of the speaker's saved term, so the inferred question
    // mark must not replace it.
    expect(
      restore("can you ask acme,", {
        terms: ["Acme,"],
        inferQuestionMark: true,
      }),
    ).toBe("Can you ask acme,");
  });

  it("keeps a dictated line break when a list cue is dropped", () => {
    expect(restore("buy milk then\ncall the dentist", { listMode: true })).toBe(
      "Buy milk.\nCall the dentist",
    );
  });

  it("does not report a split that a protected comma declined", () => {
    const result = restorePunctuation(
      "we shipped acme, then we rested",
      ["Acme,"],
      {
        listMode: false,
        capitalize: true,
      },
    );

    expect(result.ruleIds).not.toContain("punctuation.sentence-split");
    expect(result.text).toBe("We shipped acme, then we rested");
  });

  it("skips the greeting comma when the name is a protected term", () => {
    expect(
      restore("hey acmecorp can you send the deck", { terms: ["AcmeCorp"] }),
    ).toBe("Hey acmecorp can you send the deck");
  });

  it("skips the greeting comma inside a quoted span", () => {
    expect(restore('he said "hello team we shipped it" and left')).toBe(
      'He said "hello team we shipped it" and left',
    );
  });

  it("never rewrites a protected span", () => {
    expect(
      restore("the file is at src/index.ts then we can ship it to prod"),
    ).toBe("The file is at src/index.ts. Then we can ship it to prod");
  });

  it("leaves a dictation in another language alone", () => {
    const german = "ich denke wir sollten das meeting auf freitag verschieben";
    expect(restore(german, { language: "de" })).toBe(german);
    expect(restore(german, { language: "en-US" })).not.toBe(german);
  });

  it("keeps the speaker's casing when capitalization is off", () => {
    expect(
      restorePunctuation(
        "the meeting is on monday then we ship the release",
        [],
        { capitalize: false },
      ).text,
    ).toBe("the meeting is on monday. then we ship the release");
  });

  it("keeps a dictated paragraph break and puts the mark before it", () => {
    // Collapsing the blank line to a space merged two paragraphs the speaker
    // had separated on purpose.
    expect(restore("we shipped the build\n\nthen we checked the logs")).toBe(
      "We shipped the build.\n\nThen we checked the logs",
    );
    expect(restore("we shipped the build then we checked the logs")).toBe(
      "We shipped the build. Then we checked the logs",
    );
  });

  it("keeps an emoji whole when a list cue is dropped before it", () => {
    // The drop moves the new sentence's start onto the emoji, which is a
    // surrogate pair in UTF-16. Slicing it one unit wide emitted half a pair.
    const out = restore("book the flight then \u{1F44D} add the hotel", {
      listMode: true,
    });
    expect(out).toContain("\u{1F44D}");
    expect(out).not.toContain("\uFFFD");
  });

  it("keeps a code span whole when a list split would cut into it", () => {
    // The imperative split drops everything between "and" and the verb, which
    // used to delete the opening backtick and capitalize the first word inside.
    const out = restore("buy milk eggs and `finish the report` today", {
      listMode: true,
    });
    expect(out).toContain("`finish the report`");
  });

  it("splits a list on an imperative that follows a plain conjunction", () => {
    const out = restore("buy milk eggs and finish the report today", {
      listMode: true,
    });
    expect(out).toContain(". Finish the report today");
  });

  it("keeps numbers, times, versions and money intact", () => {
    expect(
      restore(
        "the build is 3.5 seconds the version is v1.2 and the call is at 3:30 it costs 10 to 12 dollars",
      ),
    ).toBe(
      "The build is 3.5 seconds the version is v1.2 and the call is at 3:30 it costs 10 to 12 dollars",
    );
  });

  it("returns empty and whitespace-only input unchanged", () => {
    expect(restore("")).toBe("");
    expect(restore("   \n\t ")).toBe("");
  });

  it("leaves a single word alone", () => {
    expect(restore("thanks")).toBe("Thanks");
  });

  it("leaves CJK input untouched", () => {
    const cjk = "\u4f1a\u8bae\u5b89\u6392\u5728\u5468\u4e94";
    expect(restore(cjk)).toBe(cjk);
  });

  it("is idempotent", () => {
    const once = restore(
      "hey team i wanted to share the update then we can plan the next step",
    );
    expect(restore(once)).toBe(once);
  });

  it("leaves the first character of a protected span alone", () => {
    expect(restore("http://example.com is down")).toBe(
      "http://example.com is down",
    );
  });

  it("reads a bare auxiliary and determiner as a command, not a question", () => {
    expect(restore("do the dishes")).toBe("Do the dishes");
    expect(restore("do the dishes need washing")).toBe(
      "Do the dishes need washing?",
    );
  });

  it("keeps a thanks the speaker is saying inside the sentence", () => {
    expect(restore("i just wanted to say thanks for the help today")).toBe(
      "I just wanted to say thanks for the help today",
    );
  });

  it("drops the absorbed conjunction before a dictated break", () => {
    expect(restore("we shipped the build\nand then we checked the logs")).toBe(
      "We shipped the build.\nThen we checked the logs",
    );
  });

  it("keeps the dot of a title inside the sentence", () => {
    expect(restore("can you ask dr. smith to call")).toBe(
      "Can you ask dr. smith to call?",
    );
  });

  it("does not split a decimal", () => {
    expect(restore("we measured 3.5 seconds of latency")).toBe(
      "We measured 3.5 seconds of latency",
    );
  });

  it("keeps thanks to inside the clause it belongs to", () => {
    expect(restore("we shipped the whole thing thanks to you")).toBe(
      "We shipped the whole thing thanks to you",
    );
  });

  it("leaves a list cue alone when its words sit inside a code span", () => {
    expect(
      restore("we shipped the build after `that` we checked the logs", {
        listMode: true,
      }),
    ).toBe("We shipped the build after `that` we checked the logs");
  });

  it("keeps the line break a list cue leaves behind", () => {
    expect(
      restore("we shipped the build then\n\nwe checked the logs", {
        listMode: true,
      }),
    ).toBe("We shipped the build.\n\nWe checked the logs");
  });

  it("keeps the comma a dictionary term ends on", () => {
    // The comma belongs to the term, so replacing it with an inferred stop would
    // rewrite the user's own spelling. The boundary is declined instead.
    expect(
      restore("we signed with Acme, then we shipped", { terms: ["Acme,"] }),
    ).toBe("We signed with Acme, then we shipped");
    // A comma outside the term is still a weak mark a stop may replace.
    expect(
      restore("we signed with Acme, then we shipped", { terms: ["Acme"] }),
    ).toBe("We signed with Acme. Then we shipped");
  });

  it("keeps the period a dictionary term ends on when a sentence follows", () => {
    // The term's own period is what the boundary was read from. A boundary with
    // no mark to add must not strip it, or "Acme Club." becomes "Acme Club" and
    // the next word still gets a capital.
    expect(
      restore("we signed with Acme Club. then: ship it", {
        terms: ["Acme Club."],
      }),
    ).toBe("We signed with Acme Club. Then: ship it");
  });

  it("keeps a protected term's comma after an earlier boundary", () => {
    // The first boundary inserts a mark, so the accumulated output no longer
    // lines up with the input. The protected-span check must read the term's
    // own index, or the term's comma is replaced as if it were unprotected.
    expect(
      restore(
        "we signed with Beta, then we signed with Acme, then we shipped",
        {
          terms: ["Acme,"],
        },
      ),
    ).toBe("We signed with Beta. Then we signed with Acme, then we shipped");
  });

  it("keeps the term's period when the next clause opens a new sentence", () => {
    expect(
      restore("we signed with Acme Club. however we shipped.", {
        terms: ["Acme Club."],
      }),
    ).toBe("We signed with Acme Club. However we shipped.");
  });

  it("leaves a question unmarked when the inference is off", () => {
    expect(
      restore("can you send the file", { inferQuestionMark: false }),
    ).not.toMatch(/\?$/u);
    expect(restore("can you send the file")).toMatch(/\?$/u);
  });

  it("leaves an inner question unmarked when the inference is off", () => {
    // The option covers the clause marks as well as the closing one, so a cue
    // in the middle of the dictation cannot add a question mark either.
    const text = "can you send the file then we can review it";
    expect(restore(text, { inferQuestionMark: false })).not.toContain("?");
    expect(restore(text)).toContain("?");
  });
});

describe("punctuation review findings", () => {
  it("keeps a dictated full-width exclamation mark", () => {
    // A mark the speaker dictated is a complete sentence, so the closing
    // question mark is not inferred on top of it.
    expect(restore("can you send the file\uFF01")).toBe(
      "Can you send the file\uFF01",
    );
  });

  it("reads a longer imperative object as a command", () => {
    expect(restore("have a nice day")).toBe("Have a nice day");
    expect(restore("does the app work")).toBe("Does the app work?");
    expect(restore("do the dishes need washing")).toBe(
      "Do the dishes need washing?",
    );
  });

  it("keeps the contrast when a cue follows but", () => {
    // "but then" is the contrast, not a split point that drops "but".
    expect(
      restore("we can ship the build today but then we will miss the deadline"),
    ).toBe("We can ship the build today. But then we will miss the deadline");
  });
});
