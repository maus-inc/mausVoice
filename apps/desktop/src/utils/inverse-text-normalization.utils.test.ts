import { describe, expect, it } from "vitest";
import {
  isSpokenNumberWord,
  normalizeSpokenForms,
  spokenNumberRuns,
} from "./inverse-text-normalization.utils";

describe("spokenNumberRuns", () => {
  it("keeps a currency name with the number it counts", () => {
    // The chunker reads these ranges so a cut never falls between the two words,
    // which would leave the number written and the unit as a word.
    expect(spokenNumberRuns("pay twenty dollars now")).toEqual([
      { start: 4, end: 18 },
    ]);
  });

  it("does not read an inherited object name as a currency", () => {
    // A plain-object lookup answers for `constructor`, and the value it
    // returned was written into the text as the unit.
    expect(normalizeSpokenForms("twenty constructor")).toBe("20 constructor");
    expect(normalizeSpokenForms("twenty dollars")).toBe("$20");
  });

  it("leaves a word that only follows a number alone", () => {
    expect(spokenNumberRuns("twenty items")).toEqual([{ start: 0, end: 6 }]);
  });
});

describe("normalizeSpokenForms", () => {
  it("protects a whole address whose local part carries a sign", () => {
    // `=` is valid in a dot-atom local part, and a match that stops at it lets
    // the time rule read "oneam" as a clock time.
    expect(normalizeSpokenForms("Email oneam=dev@example.com")).toBe(
      "Email oneam=dev@example.com",
    );
  });

  it("still writes a spoken time outside an address", () => {
    expect(normalizeSpokenForms("Call at one am")).toBe("Call at 1 AM");
  });

  it("keeps an infinitive after to out of an address", () => {
    // The recipient of "send" is the team, and "to work at example.com" is a
    // plan. Joining it would invent an address nobody dictated.
    expect(
      normalizeSpokenForms("Send the team to work at example dot com"),
    ).toBe("Send the team to work at example.com");
    expect(normalizeSpokenForms("send it to mike at example dot com")).toBe(
      "send it to mike@example.com",
    );
  });

  it("reads the determiner through the modifiers of its noun phrase", () => {
    // The recipient is "mike", and the object "send" delivers is "the final
    // report". Reading only the word before the noun would see "final" and
    // leave the address as prose.
    expect(
      normalizeSpokenForms("send the final report to mike at example dot com"),
    ).toBe("send the final report to mike@example.com");
    expect(
      normalizeSpokenForms(
        "email the signed contract to dana at example dot com",
      ),
    ).toBe("email the signed contract to dana@example.com");
    expect(
      normalizeSpokenForms("send the report to mike at example dot com"),
    ).toBe("send the report to mike@example.com");
  });

  it("joins a host that carries a combining mark", () => {
    // \p{L} does not match a combining accent, so the host has to allow \p{M}
    // or the address keeps its spaces.
    expect(normalizeSpokenForms("Visit cafe\u0301 dot com")).toBe(
      "Visit cafe\u0301.com",
    );
  });

  it("keeps a hyphenated host whole and stays linear on a long one", () => {
    // A hyphen was outside the left boundary, so every label of a hyphen run
    // opened a start whose host scanned to the end of the text before its
    // " dot " failed, which is quadratic.
    expect(normalizeSpokenForms("go to co-op dot com")).toBe("go to co-op.com");

    const run = "a-".repeat(5000);
    const start = performance.now();
    const joined = normalizeSpokenForms(`go to ${run} dot com`);
    const elapsed = performance.now() - start;

    expect(joined).toBe(`go to ${run}.com`);
    expect(elapsed).toBeLessThan(1500);
  });

  it("leaves a label a hyphen continues alone", () => {
    // "com-archive" is one label, so the top-level domain did not end there.
    expect(normalizeSpokenForms("Visit example dot com-archive")).toBe(
      "Visit example dot com-archive",
    );
  });

  it("prefers the email when its own labels read as a host", () => {
    // "a.b" on its own is a host, so the email range has to win at the same
    // start or the domain is read as prose and its numbers are rewritten.
    expect(normalizeSpokenForms("send it to a.b at c dot com")).toBe(
      "send it to a.b@c.com",
    );
    expect(normalizeSpokenForms("go to co-op dot com and 2 more")).toBe(
      "go to co-op.com and 2 more",
    );
  });

  it("leaves text with no spoken forms untouched", () => {
    const samples = [
      "",
      "hello there",
      "I need one",
      "chapter five",
      "send the file as it is",
      "我需要二十五",
      "Call me at 3:30 PM",
      "the first of the month",
      "a pound of coffee",
    ];
    for (const sample of samples) {
      expect(normalizeSpokenForms(sample)).toBe(sample);
    }
  });

  it("leaves year-shaped and malformed runs as words", () => {
    const samples = [
      "in nineteen eighty four",
      "twenty twenty",
      "one two three",
      "nineteen ninety nine",
      "chapter six sixteen",
      "one two",
    ];
    for (const sample of samples) {
      expect(normalizeSpokenForms(sample)).toBe(sample);
    }
  });

  it("writes cardinal numbers through a scale word", () => {
    expect(normalizeSpokenForms("we need one hundred units")).toBe(
      "we need 100 units",
    );
    expect(normalizeSpokenForms("one hundred and fifty")).toBe("150");
    expect(normalizeSpokenForms("two thousand five hundred seats")).toBe(
      "2,500 seats",
    );
    expect(normalizeSpokenForms("a million people")).toBe("1,000,000 people");
  });

  it("writes bare cardinals only from twenty up", () => {
    expect(normalizeSpokenForms("thirty")).toBe("30");
    expect(normalizeSpokenForms("twenty three boxes")).toBe("23 boxes");
    expect(normalizeSpokenForms("twenty-three boxes")).toBe("23 boxes");
    expect(normalizeSpokenForms("fifteen")).toBe("fifteen");
    expect(normalizeSpokenForms("ten")).toBe("ten");
  });

  it("drops the article in front of a scale word", () => {
    expect(normalizeSpokenForms("about a hundred people")).toBe(
      "about 100 people",
    );
    expect(normalizeSpokenForms("a thousand times")).toBe("1,000 times");
    expect(normalizeSpokenForms("I need a twenty")).toBe("I need 20");
  });

  it("writes currency", () => {
    expect(
      normalizeSpokenForms("we need two hundred and fifty thousand dollars"),
    ).toBe("we need $250,000");
    expect(normalizeSpokenForms("five dollars")).toBe("$5");
    expect(normalizeSpokenForms("twenty five bucks")).toBe("$25");
    expect(normalizeSpokenForms("thirty euros")).toBe("€30");
  });

  it("reads pound as weight when the phrase says so, and as money otherwise", () => {
    // Raised by CodeRabbit: "pound" is both a currency and a weight, and the
    // weight shapes were written with a pound sign.
    expect(normalizeSpokenForms("five pounds of sugar")).toBe(
      "five pounds of sugar",
    );
    expect(normalizeSpokenForms("two pound weights")).toBe("two pound weights");
    expect(normalizeSpokenForms("the parcel weighs five pounds")).toBe(
      "the parcel weighs five pounds",
    );
    // A form of "weigh" names the weight, so the count is still written, just
    // without the currency it never had.
    expect(normalizeSpokenForms("i weigh two hundred pounds")).toBe(
      "i weigh 200 pounds",
    );
    // The cue must be in the same sentence: a full stop after the unit makes
    // what follows a new sentence, not a weight word. Raised by CodeRabbit.
    expect(normalizeSpokenForms("it costs five pounds. Of course")).toBe(
      "it costs £5. Of course",
    );
    // "Of course" is the one "of" that does not weigh anything, and it arrives
    // after a comma as often as after a full stop.
    expect(normalizeSpokenForms("it costs five pounds, of course")).toBe(
      "it costs £5, of course",
    );
    // Money keeps its symbol.
    expect(normalizeSpokenForms("it costs five pounds")).toBe("it costs £5");
    expect(normalizeSpokenForms("a twenty pound note")).toBe("a £20 note");
    expect(normalizeSpokenForms("the price is twenty pounds")).toBe(
      "the price is £20",
    );
  });

  it("keeps a comma that separates two numbers, and one that groups digits", () => {
    expect(normalizeSpokenForms("we sold twenty, three of them")).toBe(
      "we sold 20, three of them",
    );
    expect(
      normalizeSpokenForms("one thousand, two hundred and thirty four"),
    ).toBe("1,234");
    expect(
      normalizeSpokenForms("the total is one thousand, two hundred and fifty."),
    ).toBe("the total is 1,250.");
  });

  it("writes percentages", () => {
    expect(normalizeSpokenForms("fifty percent")).toBe("50%");
    expect(normalizeSpokenForms("one hundred percent")).toBe("100%");
    expect(normalizeSpokenForms("forty five per cent")).toBe("45%");
    expect(normalizeSpokenForms("twenty three percent.")).toBe("23%.");
    // "per cent" carries its punctuation on the second word.
    expect(normalizeSpokenForms("forty five per cent.")).toBe("45%.");
  });

  it("writes times with a meridiem", () => {
    expect(normalizeSpokenForms("meet at three thirty pm")).toBe(
      "meet at 3:30 PM",
    );
    expect(normalizeSpokenForms("call at nine am")).toBe("call at 9 AM");
    expect(normalizeSpokenForms("standup at three oh five pm")).toBe(
      "standup at 3:05 PM",
    );
    expect(normalizeSpokenForms("the window is three to five pm")).toBe(
      "the window is 3 to 5 PM",
    );
  });

  it("writes times from a time preposition and o'clock forms", () => {
    expect(normalizeSpokenForms("meet at three thirty")).toBe("meet at 3:30");
    expect(normalizeSpokenForms("by eleven forty five")).toBe("by 11:45");
    expect(normalizeSpokenForms("nine o'clock")).toBe("9:00");
    expect(normalizeSpokenForms("quarter past three")).toBe("3:15");
    expect(normalizeSpokenForms("half past three")).toBe("3:30");
    expect(normalizeSpokenForms("quarter to four")).toBe("3:45");
  });

  it("does not read a bare hour and minute as a time without a preposition", () => {
    const samples = [
      "three thirty",
      "the score was twenty thirty",
      "eleven forty five",
    ];
    for (const sample of samples) {
      expect(normalizeSpokenForms(sample)).toBe(sample);
    }
  });

  it("writes dates", () => {
    expect(normalizeSpokenForms("ship on the twenty third of october")).toBe(
      "ship on October 23",
    );
    expect(normalizeSpokenForms("ship on october twenty third")).toBe(
      "ship on October 23",
    );
    expect(normalizeSpokenForms("due on the third of march")).toBe(
      "due on March 3",
    );
    expect(normalizeSpokenForms("due on the thirty first of december")).toBe(
      "due on December 31",
    );
    // The "of <month>" shape writes a date even for an ambiguous month word.
    expect(normalizeSpokenForms("due on the third of march")).toBe(
      "due on March 3",
    );
  });

  it("keeps the modal and verb senses of month names", () => {
    for (const sample of [
      "we march first thing in the morning",
      "you may first want to check the logs",
      "the august first edition",
    ]) {
      expect(normalizeSpokenForms(sample)).toBe(sample);
    }
  });

  it("writes a number that ends the sentence", () => {
    expect(normalizeSpokenForms("we ordered twenty three.")).toBe(
      "we ordered 23.",
    );
    expect(normalizeSpokenForms("the total is two hundred and fifty.")).toBe(
      "the total is 250.",
    );
    expect(normalizeSpokenForms("we sold five million.")).toBe(
      "we sold 5,000,000.",
    );
  });

  it("ends a number run at the sentence boundary", () => {
    expect(
      normalizeSpokenForms("we sold one thousand. Twenty five arrived late"),
    ).toBe("we sold 1,000. 25 arrived late");
    expect(
      normalizeSpokenForms("we ordered twenty three. Five more came"),
    ).toBe("we ordered 23. Five more came");
  });

  it("leaves a decimal in words", () => {
    // "zero point five percent" used to come back half-written as
    // "zero point 5%", and the tail of a decimal is not a quantity on its own.
    for (const sample of [
      "zero point five percent",
      "the point twenty five",
      "two point five million",
      "three point one four",
    ]) {
      expect(normalizeSpokenForms(sample)).toBe(sample);
    }
  });

  it("leaves an attributive currency name alone", () => {
    // A singular currency name in front of a noun names a kind of thing, not an
    // amount, so the number in front of it is not a quantity.
    for (const sample of [
      "the million dollar question",
      "a hundred dollar bill",
      "the thousand dollar question",
    ]) {
      expect(normalizeSpokenForms(sample)).toBe(sample);
    }
    // With a count in it, the number is written, and the article stays because
    // the currency name is not a unit here.
    expect(normalizeSpokenForms("a five dollar bill")).toBe("a $5 bill");
    expect(normalizeSpokenForms("twenty dollar bills")).toBe("$20 bills");
    expect(normalizeSpokenForms("it costs twenty thousand euro")).toBe(
      "it costs €20,000",
    );
  });

  it("knows its own number words", () => {
    expect(isSpokenNumberWord("twenty")).toBe(true);
    expect(isSpokenNumberWord("Twenty")).toBe(true);
    expect(isSpokenNumberWord("million")).toBe(true);
    expect(isSpokenNumberWord("report")).toBe(false);
  });

  it("keeps the rest of the sentence exactly as it was", () => {
    expect(
      normalizeSpokenForms(
        "so um I need to send the report by friday no wait thursday",
      ),
    ).toBe("so um I need to send the report by friday no wait thursday");
    expect(
      normalizeSpokenForms("we have twenty five units in the warehouse"),
    ).toBe("we have 25 units in the warehouse");
  });
});

describe("spokenNumberRuns", () => {
  it("keeps a comma-separated quantity in one run", () => {
    // The cardinal reader strips the comma and writes 120, so a cut between
    // "hundred," and "twenty" would leave 100 in one chunk and 20 in the next.
    const text = "one hundred, twenty items";
    expect(spokenNumberRuns(text)).toEqual([{ start: 0, end: 19 }]);
  });

  it("ends the run at a sentence boundary", () => {
    const text = "twenty. Twenty five";
    expect(spokenNumberRuns(text)).toEqual([
      { start: 0, end: 6 },
      { start: 8, end: 19 },
    ]);
  });

  it("does not join a plain number pair with no scale word", () => {
    // The parser reads "and" as a join only after a scale word, so "twenty and
    // three" is never one number and a cut between them corrupts nothing.
    expect(spokenNumberRuns("twenty and three")).toEqual([
      { start: 0, end: 6 },
      { start: 11, end: 16 },
    ]);
  });
});

describe("spoken address review findings", () => {
  it("leaves a joined host alone", () => {
    // "oneam" reads as "one am" to the time rules, which rewrote the host the
    // address pass had just built.
    expect(normalizeSpokenForms("Visit oneam dot com")).toBe("Visit oneam.com");
    expect(normalizeSpokenForms("Call at one am")).toBe("Call at 1 AM");
    // The address pass accepts a combining mark in the label, so the pass that
    // protects the joined host has to accept the same alphabet.
    expect(normalizeSpokenForms("Visit oneam\u0301 dot com")).toBe(
      "Visit oneam\u0301.com",
    );
  });
});

describe("spoken URLs and technical identifiers", () => {
  it("joins a spoken URL with a path", () => {
    expect(
      normalizeSpokenForms(
        "open https colon slash slash example dot com slash docs",
      ),
    ).toBe("open https://example.com/docs");
    expect(
      normalizeSpokenForms(
        "go to h t t p s colon slash slash example dot com slash api slash v2",
      ),
    ).toBe("go to https://example.com/api/v2");
    expect(
      normalizeSpokenForms("visit www dot example dot com slash docs"),
    ).toBe("visit www.example.com/docs");
  });

  it("joins a spoken slash path after a written host", () => {
    expect(normalizeSpokenForms("go to example dot com slash docs")).toBe(
      "go to example.com/docs",
    );
  });

  it("joins a spoken file name and identifier", () => {
    expect(normalizeSpokenForms("open the config dot json file")).toBe(
      "open the config.json file",
    );
    expect(normalizeSpokenForms("rename the variable user underscore id")).toBe(
      "rename the variable user_id",
    );
    expect(normalizeSpokenForms("the feature flag new dash checkout")).toBe(
      "the feature flag new-checkout",
    );
  });

  it("keeps a separator word that is also an identifier operand", () => {
    expect(normalizeSpokenForms("underscore underscore count")).toBe(
      "underscore_count",
    );
    expect(normalizeSpokenForms("field: dash dash count")).toBe(
      "field: dash-count",
    );
  });

  it("joins every separator in a chained identifier", () => {
    expect(
      normalizeSpokenForms(
        "rename the variable user underscore profile underscore id",
      ),
    ).toBe("rename the variable user_profile_id");
    expect(
      normalizeSpokenForms("the feature flag new dash user dash checkout"),
    ).toBe("the feature flag new-user-checkout");
  });

  it("keeps a joined URL path out of the number rules", () => {
    expect(
      normalizeSpokenForms(
        "open https colon slash slash example dot com slash oneam",
      ),
    ).toBe("open https://example.com/oneam");
  });

  it("leaves ordinary prose alone", () => {
    expect(normalizeSpokenForms("add a dash of salt")).toBe(
      "add a dash of salt",
    );
    expect(normalizeSpokenForms("the dot com bubble")).toBe(
      "the dot com bubble",
    );
    expect(normalizeSpokenForms("put an underscore under it")).toBe(
      "put an underscore under it",
    );
  });
});
