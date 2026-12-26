import { describe, expect, it } from "vitest";
import {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  CONCISE_TONE_ID,
  EMAIL_TONE_ID,
  FORMAL_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
  PROMPT_TONE_ID,
} from "../tone.utils";
import {
  applyLocalStyle,
  applyLocalStyleAsync,
  applyLocalStyleToTone,
} from "./engine.utils";
import {
  LOCAL_PROFILE_LIMIT,
  type LocalStyleProfileOverrides,
  type LocalStyleProfilesConfig,
} from "./local-style.types";
import {
  localProfileToneId,
  normalizeLocalStyleProfilesConfig,
  resolveLocalStyleProfile,
} from "./profiles.utils";

const runTone = (
  input: string,
  toneId: string,
  overrides: LocalStyleProfileOverrides = {},
): string => {
  const profile = resolveLocalStyleProfile(toneId, { [toneId]: overrides });
  if (!profile) throw new Error(`${toneId} profile missing`);
  return applyLocalStyle(input, profile).text;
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

describe("local style profile resolution", () => {
  it("does not resolve a prototype key as a built-in profile", () => {
    expect(resolveLocalStyleProfile("__proto__")).toBeNull();
    expect(resolveLocalStyleProfile("constructor")).toBeNull();
  });
});

describe("local style engine", () => {
  it("keeps a possessive before a noun", () => {
    // "It is time has come" does not parse, so "its" here is the possessive and
    // the correction must not fire. "its time to leave" still reads as "it is".
    expect(run("its time has come")).toBe("Its time has come.");
    expect(run("its time to leave")).toBe("It's time to leave.");
  });

  it("keeps a dictated emoji between a conjunction and a cue", () => {
    // The tokenizer skips the emoji, so absorbing "and" into the cue dropped it
    // from the rebuilt sentence.
    expect(
      run("we shipped the build and \u{1F44D} then we checked the logs"),
    ).toBe("We shipped the build and \u{1F44D}. Then we checked the logs.");
  });

  it("keeps the words around a removed mid-sentence filler", () => {
    // The filler rule consumed the commas on both sides, which joined the two
    // words it sat between.
    expect(run("send, you know, the file")).toBe("Send the file.");
  });

  it("marks a question with no auxiliary verb", () => {
    expect(run("what happened yesterday")).toBe("What happened yesterday?");
  });

  it("keeps a comparison that reads as sequencing", () => {
    expect(run("I worked harder then a year later I retired")).toBe(
      "I worked harder then a year later I retired.",
    );
  });

  it("keeps the object when a self-correction replaces the time", () => {
    // The correction is "today", a time, so it replaces "yesterday" and not
    // the object of "to". Cutting back to the preposition gave "I went to
    // today".
    expect(
      runTone("I went to the store yesterday, no, today", POLISHED_TONE_ID),
    ).toBe("I went to the store today.");
  });

  it("splits a bullet after a sentence-final label", () => {
    // "B." is a label at the end of a sentence, not an initial, so the next
    // sentence is a bullet of its own.
    expect(
      runTone("We chose plan B. The launch is tomorrow.", BULLETS_TONE_ID),
    ).toBe("- We chose plan B\n- The launch is tomorrow");
  });

  it("keeps an abbreviation that closes a sentence", () => {
    // "etc." ends the list and the sentence, so the next capital opens a new
    // one. Prose cannot show that, because the original period and capital read
    // the same either way, so the split is read through the paragraph mode. A
    // title abbreviation is the control: it must not split.
    expect(
      runTone(
        "We packed cables, adapters, etc. Please call Sam.",
        POLISHED_TONE_ID,
        { paragraphs: "sentence" },
      ),
    ).toBe("We packed cables, adapters, etc.\nPlease call Sam.");
    expect(
      runTone("We met Dr. Smith today.", POLISHED_TONE_ID, {
        paragraphs: "sentence",
      }),
    ).toBe("We met Dr. Smith today.");
  });

  it("removes hesitation fillers and capitalizes", () => {
    expect(run("um so we shipped the release")).toBe("We shipped the release.");
  });

  it("removes a spoken self-correction", () => {
    expect(run("send it Monday no wait Tuesday")).toBe("Send it Tuesday.");
  });

  it("removes the spoken aside with the separator before it", () => {
    expect(run("so, you know what i mean, the build is green")).toBe(
      "The build is green.",
    );
    expect(run("you know what i mean the build is green")).toBe(
      "The build is green.",
    );
    expect(run("the build is green, you know what i mean")).toBe(
      "The build is green.",
    );
  });

  it("leaves a relative that are alone and repairs the demonstrative", () => {
    // "that" here is the pronoun for "files", so the plural verb is right.
    expect(run("delete the files that are empty")).toBe(
      "Delete the files that are empty.",
    );
    // A relative clause cannot open a sentence, so this "that" is the
    // demonstrative and the verb agrees with the singular subject.
    expect(run("that are broken")).toBe("That is broken.");
    expect(run("this are broken")).toBe("This is broken.");
    expect(run("these is broken")).toBe("These are broken.");
  });

  it("names the spoken-form rule when it writes a spoken form", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID);
    if (!profile) throw new Error("polished profile missing");
    const result = applyLocalStyle("we ship at three thirty", profile);
    expect(result.text).toContain("3:30");
    expect(result.ruleIds).toContain("spoken-forms.written");

    const untouched = applyLocalStyle("we ship on friday", profile);
    expect(untouched.ruleIds).not.toContain("spoken-forms.written");
  });

  it("keeps a dictated paragraph break that a filler sat between", () => {
    expect(
      run("we finished\n\nyou know what i mean\n\nnext we shipped the build"),
    ).toBe("We finished\n\nNext we shipped the build.");
  });

  it("leaves a single-quoted phrase out of the spelling rule", () => {
    expect(run("He wrote 'recieve it twice' down.")).toBe(
      "He wrote 'recieve it twice' down.",
    );
  });

  it("leaves a word that merely contains the aside untouched", () => {
    expect(run("sayou know what i mean builds fine")).toBe(
      "Sayou know what I mean builds fine.",
    );
  });

  it("scans a long separator run in linear time", () => {
    // Inside the text, so the trim at the entry point cannot hide the run from
    // the rules, and under the chunk cap so one chunk walks all of it.
    const input = `the build is green${" ".repeat(12000)}today`;
    const started = performance.now();
    expect(run(input)).toBe("The build is green today.");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("collapses a repeated word", () => {
    expect(run("we we need to ship")).toBe("We need to ship.");
  });

  it("collapses a run of the same word to one", () => {
    // A single pass consumed pairs without overlap, so three words kept two.
    expect(run("we we we need to ship")).toBe("We need to ship.");
    expect(run("word word word word")).toBe("Word.");
    expect(run("word ".repeat(6000).trim())).toBe("Word.");
  });

  it("keeps the doublings English needs", () => {
    expect(run("twenty twenty six")).toBe("Twenty twenty six.");
    expect(run("nine nine nine")).toBe("Nine nine nine.");
    expect(run("we had had enough")).toBe("We had had enough.");
    expect(run("the fact that that happened")).toBe(
      "The fact that that happened.",
    );
  });

  it("collapses a phrase the speaker repeated", () => {
    expect(run("ship it now ship it now ship it now")).toBe("Ship it now.");
  });

  it("keeps the request that a comma-marked correction only partly replaces", () => {
    // "friday, no, thursday" replaces the day, not the sentence.
    expect(run("please send the report by friday, no, thursday")).toBe(
      "Please send the report by Thursday.",
    );
    expect(run("we will ship on friday, actually, thursday")).toBe(
      "We will ship on Thursday.",
    );
  });

  it("drops the clause a comma-marked correction repeats", () => {
    expect(run("it broke, i mean, it broke loudly")).toBe("It broke loudly.");
  });

  it("collapses the seam a spoken correction leaves", () => {
    expect(run("send it to john no wait send it to jane")).toBe(
      "Send it to jane.",
    );
  });

  it("keeps a sentence boundary inside inline code in a list", () => {
    expect(
      runTone("run `npm test. Then ship` and report", BULLETS_TONE_ID),
    ).toBe("- Run `npm test. Then ship` and report");
  });

  it("keeps a word that looks like the inline-code mask", () => {
    // The restore step matches its own placeholders, so a dictated word with
    // the same shape would be replaced by the first span and the word lost.
    expect(run("keep zzmask0zz and use `npm run build` here")).toBe(
      "Keep zzmask0zz and use `npm run build` here.",
    );
    // The restore ignores case, so an uppercase placeholder counts as taken
    // and the next prefix has to be chosen.
    expect(run("keep ZZMASK0ZZ and use `npm run build` here")).toBe(
      "Keep ZZMASK0ZZ and use `npm run build` here.",
    );
  });

  it("keeps every inline span when the text holds more than one", () => {
    expect(runTone("run `x` and `y. Then z` now", BULLETS_TONE_ID)).toBe(
      "- Run `x` and `y. Then z` now",
    );
  });

  it("converts unambiguous spoken punctuation", () => {
    expect(run("hello comma how are you question mark")).toBe(
      "Hello, how are you?",
    );
  });

  it("does not convert an ambiguous punctuation word used as a noun", () => {
    expect(run("the period of time is long")).toBe(
      "The period of time is long.",
    );
  });

  it("does not convert a punctuation name used as a noun", () => {
    expect(run("the question mark on the chart is too small")).toBe(
      "The question mark on the chart is too small.",
    );
    expect(run("there is an exclamation mark after the warning")).toBe(
      "There is an exclamation mark after the warning.",
    );
  });

  it("removes spaces before a closing bracket", () => {
    expect(run("call ( the office ) now")).toBe("Call (the office) now.");
  });

  it("does not carry a question opener past the sentence that closed it", () => {
    // The URL is wider than the window, so it is one opaque chunk. The stop
    // after it ends the question, and the next sentence is a statement.
    const url = `https://example.com/${"a".repeat(16_000)}`;
    const output = run(`can you open ${url}. we shipped it`);

    expect(output).not.toContain("?");
    expect(output).toContain("We shipped it");
  });

  it("fixes common spelling errors", () => {
    expect(run("teh adress is wrong")).toBe("The address is wrong.");
  });

  it("keeps word boundaries across chunk seams", () => {
    // The window is 15,000 code units, so this fixture has to exceed it or the
    // chunker returns one chunk and the seam is never exercised.
    const input =
      "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu ".repeat(
        100,
      );
    const output = run(input);
    expect(output).not.toMatch(/[a-z][A-Z]/);
    expect(output).toContain("alpha bravo charlie");
  });

  it("never glues the two words either side of a chunk seam", () => {
    const vocabulary = [
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "echo",
      "foxtrot",
      "golf",
      "hotel",
      "india",
      "juliet",
      "kilo",
      "lima",
      "mike",
      "november",
      "oscar",
      "papa",
      "quebec",
      "romeo",
      "sierra",
      "tango",
      "uniform",
      "victor",
      "whiskey",
      "xray",
      "yankee",
      "zulu",
    ];
    const glued = new Set<string>();
    for (const first of vocabulary) {
      for (const second of vocabulary) glued.add(`${first}${second}`);
    }
    // Over the 15,000 character chunk cap, so the dictation is split and the
    // seam is exercised. Anything shorter is a single chunk and never reaches it.
    const input = `${vocabulary.join(" ")} `.repeat(130).trimEnd();
    const output = run(input);
    // Word tokens, so a glued pair carrying a full stop is still caught.
    const tokens = [...output.toLowerCase().matchAll(/[\p{L}]+/gu)].map(
      (match) => match[0],
    );
    expect(tokens.filter((token) => glued.has(token))).toEqual([]);
  });

  it("keeps a fenced block byte for byte", () => {
    // A formatter that folds the block's line breaks turns a snippet the speaker
    // dictated exactly into one unreadable line, and a boundary pass that ends
    // the block with a stop corrupts it further.
    const input =
      "code below\n\n```\nconst a = 1;\n\nconst b = 2;\n```\n\nthanks";
    expect(run(input)).toBe(
      "Code below.\n\n```\nconst a = 1;\n\nconst b = 2;\n```\n\nThanks.",
    );
  });

  it("keeps a fenced block on its own lines in single paragraph mode", () => {
    const input = "code below\n\n```\nconst a = 1;\n```\n\nthanks";
    expect(run(input, { paragraphs: "single" })).toBe(
      "Code below.\n\n```\nconst a = 1;\n```\n\nThanks.",
    );
  });

  it("does not start a paragraph after an abbreviation", () => {
    // The dot of "dr." closes the abbreviation, so the line stays whole. The
    // name after a title is the dictionary's job, not the engine's.
    expect(run("dr. smith arrived", { paragraphs: "sentence" })).toBe(
      "Dr. smith arrived.",
    );
    expect(
      run("dr. smith arrived. we started", { paragraphs: "sentence" }),
    ).toBe("Dr. smith arrived.\nWe started.");
  });

  it("keeps a closing quote with the sentence its mark ended", () => {
    // A span that stopped at the mark left the quote to open the next line.
    expect(
      run('he said "ship it." then call sam', { paragraphs: "sentence" }),
    ).toBe('He said "ship it."\nThen call sam.');
    expect(
      run("we shipped it (finally.) then we rest", { paragraphs: "sentence" }),
    ).toBe(
      // The bracket holds the mark and the lowercase word after it keeps the
      // line whole, so the paragraph pass never breaks inside the clause.
      "We shipped it (finally.) then we rest.",
    );
  });

  it("does not split a sentence inside a fenced block", () => {
    const input = "```\nconst a = 1.5;\n```";
    expect(run(input, { paragraphs: "sentence" })).toBe(input);
  });

  it("keeps a fenced block in the email and bullet layouts", () => {
    const input =
      "here is the fix new paragraph ```\nconst a = 1;\nconst b = 2;\n``` new paragraph then run the tests";
    expect(runTone(input, EMAIL_TONE_ID)).toBe(
      "Here is the fix.\n\n```\nconst a = 1;\nconst b = 2;\n```\n\nThen run the tests.",
    );
    // A block cannot be a bullet item, so it sits between the two items rather
    // than being indented under one.
    expect(runTone(input, BULLETS_TONE_ID)).toBe(
      "- Here is the fix\n\n```\nconst a = 1;\nconst b = 2;\n```\n\n- Then run the tests",
    );
  });

  it("numbers the item after a fence that opens and closes on one line", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { headings: true, listMarker: "numbered" },
    });
    if (!profile) throw new Error("notes profile missing");
    const text = applyLocalStyle(
      "- Buy milk\n```const a = 1;```\n- Call mom",
      profile,
    ).text;
    // The line carries two fence marks, so it leaves no block open and the
    // second item still gets its own number.
    expect(text).toMatch(/^2\. /mu);
    expect(text).not.toContain("- - ");
  });

  it("keeps a multi-line inline span out of the dictionary casing pass", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("polished profile missing");
    const text = applyLocalStyle("keep `first\nsecond` as is", profile, {
      language: "en",
      dictionaryTerms: ["SECOND"],
    }).text;
    // The span is code, so the dictionary rewrites the term outside it and
    // never inside, which is the same contract a fenced block already had.
    expect(text).toBe("Keep `first\nsecond` as is.");
  });

  it("treats an unbalanced fence as prose", () => {
    // Without a closing marker there is no block to keep, so the text takes the
    // ordinary prose path rather than pretending the dictation was valid.
    expect(run("code below\n\n```\nconst a = 1;")).toBe(
      "Code below\n\n``` Const a = 1.",
    );
  });

  it("formats the prose after an unbalanced fence in every pass", () => {
    // The opener never closes, so the tail is prose. The list pass reads the
    // same fence report the prose pass does, so it numbers the item instead of
    // leaving a dictated marker the prose pass already folded into the line.
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { headings: true, listMarker: "numbered" },
    });
    if (!profile) throw new Error("notes profile missing");
    const text = applyLocalStyle("- Buy milk\n```\n- Call mom", profile).text;
    expect(text).toContain("1. ");
    expect(text).not.toContain("- - ");
  });

  it("keeps a repeated sentence that a period separates", () => {
    // "Buy milk. Buy milk." is two dictated sentences. The stutter rule reads
    // the repeat as a slip only when nothing terminates the first copy, so the
    // terminator inside the last word is what has to stop the collapse.
    expect(run("Buy milk. Buy milk.")).toBe("Buy milk. Buy milk.");
    expect(run("buy milk buy milk")).toBe("Buy milk.");
  });

  it("keeps well when it names a noun", () => {
    expect(run("Well water is safe.")).toBe("Well water is safe.");
  });

  it("keeps a substantive you know what I mean", () => {
    expect(run("Only you know what I mean.")).toBe(
      "Only you know what I mean.",
    );
  });

  it("removes a comma-marked aside", () => {
    expect(run("Send it, you know what I mean.")).toBe("Send it.");
  });

  it("keeps a repeated run of spoken number words", () => {
    // A code said twice is a value the speaker meant, not a stutter, and the
    // cardinal rules do not rejoin a pair the collapse removed.
    expect(run("my access code is one two one two")).toBe(
      "My access code is one two one two.",
    );
  });

  it("keeps a weigh cue with its quantity at a chunk cut", () => {
    // The cut lands between the cue and the number run. If the cue stays in the
    // first chunk, the second reads the pounds as money.
    const input = `${"x".repeat(14991)} weighs five pounds`;
    const overrides = { grammar: { punctuation: false } } as const;
    expect(run(input, overrides).endsWith("weighs five pounds")).toBe(true);
  });

  it("still reads a pound as money after a chunk cut", () => {
    const input = `${"x".repeat(14991)} costs five pounds`;
    const overrides = { grammar: { punctuation: false } } as const;
    expect(run(input, overrides).endsWith("costs £5")).toBe(true);
  });

  it("keeps a demonstrative that is the object of the verb before it", () => {
    // "this" is the object of "do" and "are" agrees with "people", so the verb
    // is already right. A demonstrative that opens a clause is the subject.
    expect(run("People who do this are welcome.")).toBe(
      "People who do this are welcome.",
    );
    expect(run("This are broken.")).toBe("This is broken.");
    expect(run("The list is empty. That are the files.")).toBe(
      "The list is empty. That is the files.",
    );
  });

  it("keeps a relative clause a chunk boundary cuts before", () => {
    // The chunker cuts at the space before "that" and marks the next chunk as a
    // continuation, so the start of that chunk is not a sentence start.
    const input = `${"please ".repeat(2142)}files that are empty`;

    expect(run(input).endsWith("files that are empty.")).toBe(true);
  });

  it("keeps a demonstrative that opens a continuation chunk", () => {
    // The cut lands before "this" and the chunk continues the sentence, so
    // "this" is still the object of "do" in the chunk before it.
    const input = `${"please ".repeat(2142)}do this are welcome`;

    expect(run(input).endsWith("do this are welcome.")).toBe(true);
  });

  it("keeps the terminator the second copy of a repeat carries", () => {
    // Punctuation is off, so nothing restores a mark the collapse drops. The
    // second copy closes the sentence and the first copy does not.
    const overrides = { grammar: { punctuation: false } } as const;

    expect(run("buy milk buy milk. Call mom.", overrides)).toBe(
      "buy milk. Call mom.",
    );
    expect(run("buy milk buy milk", overrides)).toBe("buy milk");
    // The run is read whole, so every mark the second copy carries stays.
    expect(run("buy milk buy milk... Call mom.", overrides)).toBe(
      "buy milk... Call mom.",
    );
  });

  it("keeps the second destination of a self-correction whole", () => {
    // The phrase the speaker abandoned spans two words after the preposition,
    // so the cut goes back to the preposition instead of keeping "San".
    expect(run("Send the package to San Francisco, no, Boston")).toBe(
      "Send the package to Boston.",
    );
    expect(run("Please send the report by Friday, no, Thursday")).toBe(
      "Please send the report by Thursday.",
    );
  });

  it("replaces a titled role a preposition describes", () => {
    expect(run("Contact the Officer in Charge, no, a colleague.")).toBe(
      "Contact a colleague.",
    );
  });

  it("keeps an object whose name opens with a postmodifier word", () => {
    // "General Correspondence" is a name, so "in" introduces the object being
    // replaced rather than describing the noun before it.
    expect(
      run("File the report in General Correspondence, no, a separate folder."),
    ).toBe("File the report in a separate folder.");
  });

  it("replaces a phrase a preposition describes", () => {
    // "in charge" describes "the person", so the determiner in front of it
    // opens the phrase the speaker replaced.
    expect(run("Contact the person in charge, no, a colleague.")).toBe(
      "Contact a colleague.",
    );
  });

  it("keeps the request before a preposition when a correction names a phrase", () => {
    // "the report" is the request, and "Bob" is what the speaker replaced, so
    // the determiner scan must not walk past "to".
    expect(run("Send the report to Bob, no, a colleague.")).toBe(
      "Send the report to a colleague.",
    );
  });

  it("replaces the determiner phrase a correction names", () => {
    // The replacement is a noun phrase of its own, so cutting one word would
    // leave "I want a red a blue one."
    expect(run("I want a red shirt, no, a blue one.")).toBe(
      "I want a blue one.",
    );
  });

  it("stops the cut at the nearest preposition", () => {
    // "Monday" is one word, so the nearest preposition is where the abandoned
    // value starts. Walking past "on" to the earlier "to" would delete the
    // recipient along with the date.
    expect(run("Send it to Bob on Monday, no, Tuesday.")).toBe(
      "Send it to Bob on Tuesday.",
    );
  });

  it("keeps a full auxiliary that ends its clause", () => {
    // "you are." cannot become "you're." A contraction needs a word after the
    // auxiliary, and a terminator, comma, semicolon or colon is not one.
    expect(run("I know you are.", { contractions: "contract" })).toBe(
      "I know you are.",
    );
    expect(run("I know you are ready.", { contractions: "contract" })).toBe(
      "I know you're ready.",
    );
    // A negative contraction is a finished clause on its own, so the guard
    // that stops "you're." must not stop "don't.".
    expect(run("I do not.", { contractions: "contract" })).toBe("I don't.");
    expect(run("It is not.", { contractions: "contract" })).toBe("It isn't.");
  });

  it("keeps a paired not only from reading as a restriction", () => {
    // "can not only X but also Y" states two abilities, and "can't only X"
    // states a restriction, so the pair stays uncontracted.
    expect(
      run("She can not only sing but also dance.", {
        contractions: "contract",
      }),
    ).toBe("She can not only sing but also dance.");
    // A "can not" that ends the clause is still a negative contraction.
    expect(run("I can not.", { contractions: "contract" })).toBe("I can't.");
  });

  it("keeps inline code a self-correction marker points at", () => {
    // The span is protected, so the marker inside it is ordinary prose and the
    // correction does not fire. Masking the span as a placeholder let the
    // correction read the placeholder as the abandoned value and delete it,
    // which lost the code entirely.
    expect(run("keep `alpha` no wait beta")).toBe("Keep `alpha` no wait beta.");
  });

  it("keeps a parenthetical that continues the clause after a comma", () => {
    // "and" after the marker continues the clause, so the sentence is not a
    // correction and nothing is removed.
    expect(run("I like tea, actually, and coffee.")).toBe(
      "I like tea, actually, and coffee.",
    );
  });

  it("keeps a delivery that a non-number introduced", () => {
    // "make that" only replaces a value when the value before it is a number.
    // Here it is an ordinary verb phrase and the text stays as dictated.
    expect(run("the app will automatically make that change")).toBe(
      "The app will automatically make that change.",
    );
  });

  it("keeps a sentence that sequences two actions with then", () => {
    // A comparison needs an object. Without one, "then" sequences the next
    // action and rewriting it to "than" would invent an error.
    expect(run("Try harder then take a break.")).toBe(
      "Try harder then take a break.",
    );
    expect(run("This is harder then expected.")).toBe(
      "This is harder than expected.",
    );
    expect(run("more then five people")).toBe("More than five people.");
    // A comparison object can be a number with more than one digit, which the
    // old alternation could not match because it tested a single digit.
    expect(run("more then 55 people")).toBe("More than 55 people.");
    expect(run("fewer then 1 percent")).toBe("Fewer than 1 percent.");
    // A contracted pronoun still names the object being compared.
    expect(run("This is better then I'd hoped.")).toBe(
      "This is better than I'd hoped.",
    );
  });

  it("keeps the alternative half of an or-then sentence", () => {
    expect(run("We can ship this today or then we can wait until Monday")).toBe(
      "We can ship this today or then we can wait until Monday.",
    );
  });

  it("keeps an exclamation the speaker dictated", () => {
    expect(run("Can you send the file!")).toBe("Can you send the file!");
  });

  it("closes a four-backtick fence on a run at least as long", () => {
    // A three-backtick line inside a four-backtick block is content, not the
    // closer, and the item after the block still numbers.
    const profile = resolveLocalStyleProfile(BULLETS_TONE_ID, {
      [BULLETS_TONE_ID]: { listMarker: "numbered" },
    });
    if (!profile) throw new Error("bullets profile missing");
    const text = applyLocalStyle(
      "````\n- flag\n```\nconst a = 1;\n````\n- call mom",
      profile,
    ).text;
    expect(text).toContain("````\n- flag\n```\nconst a = 1;\n````");
    expect(text).toContain("1. call mom");
  });

  it("numbers the items either side of a checkbox", () => {
    const profile = resolveLocalStyleProfile(BULLETS_TONE_ID, {
      [BULLETS_TONE_ID]: { listMarker: "numbered" },
    });
    if (!profile) throw new Error("bullets profile missing");
    const text = applyLocalStyle(
      "- Buy milk\n- [ ] Call mom\n- Pick up keys",
      profile,
    ).text;
    // The checkbox neither resets the count nor consumes a number.
    expect(text).toBe("1. Buy milk\n- [ ] Call mom\n2. Pick up keys");
  });

  it("does not renumber a list marker inside a multiline code span", () => {
    // The span runs over the line break, so the second line is the middle of a
    // snippet the speaker dictated. Numbering it would rewrite code and shift
    // the number of the real item after it.
    const profile = resolveLocalStyleProfile(BULLETS_TONE_ID, {
      [BULLETS_TONE_ID]: { listMarker: "numbered" },
    });
    if (!profile) throw new Error("bullets profile missing");
    const text = applyLocalStyle(
      "- Keep `first\n- second`\n- Third",
      profile,
    ).text;
    expect(text).toContain("`first\n- second`");
    expect(text).toContain("2. Third");
  });

  it("does not close a fence on a marker line that carries text", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("polished profile missing");

    // The block opened on its own line, so a closer carries only spaces after
    // the marker. Reading "```text" as a close split the block, inserted a
    // blank line, and handed the rest of it to the prose passes.
    expect(applyLocalStyle("```\ncode\n```text\nmore", profile).text).toBe(
      "```\ncode\n```text More.",
    );
    // Spaces after a real closer are allowed, so the block still ends there.
    expect(applyLocalStyle("```\ncode\n```   \nmore", profile).text).toContain(
      "```\ncode\n```",
    );
  });

  it("does not read prose as code after a fenced block", () => {
    // The closing fence's backticks pair with the backtick before `x`, which
    // used to mark the item after the block as the middle of a snippet.
    const profile = resolveLocalStyleProfile(BULLETS_TONE_ID, {
      [BULLETS_TONE_ID]: { listMarker: "numbered" },
    });
    if (!profile) throw new Error("bullets profile missing");
    const text = applyLocalStyle(
      "- One\n```\ncode\n```\n- Two `x`\n- Three",
      profile,
    ).text;
    expect(text).toContain("2. Two `x`");
    expect(text).toContain("3. Three");
  });

  it("keeps an inline span whole when a chunk cut falls inside its mask", () => {
    // The formatter cuts long input at a size cap, and a mask that straddles
    // the cut would come back as two halves that no longer restore.
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("polished profile missing");
    const text = `${"x".repeat(14_995)}\`a\` tail`;
    const result = applyLocalStyle(text, profile).text;
    expect(result).toContain("`a`");
    expect(result).not.toContain("zzmask");
  });

  it("keeps the space around an inline span in one paragraph", () => {
    expect(run("`a  b` tail", { paragraphs: "single" })).toBe("`a  b` tail.");
  });

  it("keeps a fenced Notes line from standing in for the heading", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { format: "notes", headings: true },
    });
    if (!profile) throw new Error("notes profile missing");
    const text = applyLocalStyle("```\nNotes\n```\n- buy milk", profile).text;
    expect(text.startsWith("Notes\n")).toBe(true);
  });

  it("keeps a checkbox inside an inline span out of the actions", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { format: "notes", headings: true },
    });
    if (!profile) throw new Error("notes profile missing");
    const text = applyLocalStyle(
      "the build flag is `run this\n- [ ] not an action\nand stop` for the release",
      profile,
    ).text;
    // The line opens inside the speaker's code, so it is part of the snippet
    // rather than an item to sort into Actions.
    expect(text).not.toContain("Actions");
    expect(text).toContain("- [ ] not an action");
  });

  it("keeps a checkbox inside an inline span after a fenced block out of the actions", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { format: "notes", headings: true },
    });
    if (!profile) throw new Error("notes profile missing");
    const text = applyLocalStyle(
      "```\nnpm run build\n```\nthe flag is `run this\n- [ ] not an action\nand stop` for the release",
      profile,
    ).text;
    // The fence moves the line indexes, so the inline span is looked up by its
    // own line rather than by a count of the segments before it.
    expect(text).not.toContain("Actions");
    expect(text).toContain("- [ ] not an action");
  });

  it("leaves a protected token wider than the window exactly as dictated", () => {
    // The chunker emits a span wider than the window whole, and the correction
    // layer has to leave it opaque for the window to mean anything: the rules
    // otherwise scan the whole token in one pass.
    const token = "`" + "um the value is ".repeat(1100) + "`";
    const output = run(`um so ${token} and then we ship it`);
    expect(output).toContain(token);
    expect(output).not.toContain("um so");
  });

  it("keeps an inline span whole across a chunk cut", () => {
    // The span opens just inside the window and closes just past it, so the
    // last space before the cut is the one between "um" and "blue". The cut
    // moves back to the span start, because a split between the backticks
    // leaves both halves reading as prose and the filler inside it deleted.
    const prefix = "word ".repeat(2998);
    const input = `${prefix}\`um blue tail\` end`;
    expect(run(input)).toContain("`um blue tail`");
  });

  it("does not add a mark after a quotation that already closed the sentence", () => {
    expect(run('He said "Ship it." Then call Sam.')).toBe(
      'He said "Ship it." Then call Sam.',
    );
    expect(run("we shipped (finally.) Then we rest.")).toBe(
      "We shipped (finally.) Then we rest.",
    );
  });

  it("keeps a quotation whole when a bullet follows it", () => {
    // The split used to stop at the mark, so the closing quote fell between the
    // two pieces and was lost from the output.
    const output = runTone(
      'He said "Ship it." Then call Sam.',
      BULLETS_TONE_ID,
    );
    expect(output).toContain('He said "Ship it."');
    expect(output).toContain("Then call Sam");
    expect(output.match(/"/gu) ?? []).toHaveLength(2);
  });

  it("does not capitalise the chunk that continues a sentence", () => {
    // One sentence over the 15,000 character cap, so the seam falls mid
    // sentence. A capital there would read as a new sentence that the speaker
    // never spoke.
    const input = `${"we keep the release notes short and clear ".repeat(400).trim()}.`;
    expect(run(input)).not.toMatch(/[a-z] [A-Z]/u);
  });

  it("keeps one question mark at the end of a long question", () => {
    // The dictation is one question over the cap. Each chunk opens with the
    // cue, and only the last one may close it.
    const input = `${"can you tell me whether the release notes are short and clear ".repeat(300).trim()}?`;
    const output = run(input);
    expect((output.match(/\?/gu) ?? []).length).toBe(1);
    expect(output.endsWith("?")).toBe(true);
  });

  it("keeps the question open across a URL at a chunk seam", () => {
    // The dot in the address is not a sentence end. Read as one, it closed the
    // question, and a dictation that asked something ended with a stop.
    const input = `${"can you check example.com and tell me whether the release notes are short and clear ".repeat(300).trim()}`;
    const output = run(input);
    expect((output.match(/\?/gu) ?? []).length).toBe(1);
    expect(output.endsWith("?")).toBe(true);
  });

  it("leaves an address with an apostrophe in its path alone", () => {
    // The apostrophe ended the span, so the spelling rules rewrote a word
    // inside the address and broke the link.
    expect(run("see https://example.com/it's/recieve for the diff")).toBe(
      "See https://example.com/it's/recieve for the diff.",
    );
  });

  it("keeps a space after a sentence at a chunk seam", () => {
    // Over the 15,000 character cap, so the seam falls inside a run of
    // sentences rather than after the last one.
    const input = "This is a test sentence. ".repeat(800);
    const output = run(input);
    expect(output).not.toMatch(/[.!?][A-Z]/);
    expect(output).toContain("sentence. This");
  });

  it("fixes word confusion and article agreement", () => {
    expect(run("more then five people want a apple")).toBe(
      "More than five people want an apple.",
    );
  });

  it("leaves an article alone when the sound of a u word is not decidable", () => {
    // "useful" is /ˈjuːsfəl/ and "umbrella" is /ʌmˈbrɛlə/, so the first letter
    // decides nothing. A guess here wrote "an useful", which is worse than
    // leaving the dictation alone.
    expect(run("a useful feature and a umbrella")).toBe(
      "A useful feature and a umbrella.",
    );
  });

  it("gives a euro word the article its sound takes", () => {
    expect(run("an eulogy for a user")).toBe("A eulogy for a user.");
  });

  it("applies light concision", () => {
    expect(
      run("we need to ship in order to hit the date", {
        concision: "light",
      }),
    ).toBe("We need to ship to hit the date.");
  });

  it("expands contractions for the formal register", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
      [POLISHED_TONE_ID]: { register: "formal" },
    });
    if (!profile) throw new Error("profile missing");
    expect(applyLocalStyle("we don't wanna go", profile).text).toBe(
      "We do not want to go.",
    );
  });

  it("contracts for a casual profile that asks for it", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
      [POLISHED_TONE_ID]: {
        register: "casual",
        contractions: "contract",
      },
    });
    if (!profile) throw new Error("profile missing");
    expect(applyLocalStyle("we do not want to go", profile).text).toBe(
      "We don't want to go.",
    );
  });

  it("contracts for the casual register without a second setting", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
      [POLISHED_TONE_ID]: { register: "casual", strictness: "balanced" },
    });
    if (!profile) throw new Error("profile missing");
    expect(applyLocalStyle("we do not want to go", profile).text).toBe(
      "We don't want to go.",
    );
  });

  it("lets an explicit contraction choice win over the register", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
      [POLISHED_TONE_ID]: { register: "formal", contractions: "contract" },
    });
    if (!profile) throw new Error("profile missing");
    expect(applyLocalStyle("we do not want to go", profile).text).toBe(
      "We don't want to go.",
    );
  });

  it("converts regional spelling", () => {
    expect(run("the colour is grey", { spellingVariant: "american" })).toBe(
      "The color is gray.",
    );
  });

  it("preserves protected addresses and paths", () => {
    expect(run("email john@example.com about the file src/utils/test.ts")).toBe(
      "Email john@example.com about the file src/utils/test.ts.",
    );
  });

  it("preserves every protected file extension", () => {
    for (const file of ["App.tsx", "tsconfig.json", "engine.js", "main.c"]) {
      expect(run(`open ${file} now`)).toContain(file);
    }
  });

  it("does not turn a period inside a URL into a question mark", () => {
    expect(run("can you open https://example.com")).toBe(
      "Can you open https://example.com?",
    );
  });

  it("leaves a calendar word inside a code span alone", () => {
    expect(run("run `echo monday` before the meeting")).toBe(
      "Run `echo monday` before the meeting.",
    );
  });

  it("leaves a dictionary term that looks like a spoken time alone", () => {
    expect(run("the two pm meeting moved")).toContain("2 PM");
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("polished profile missing");
    expect(
      applyLocalStyle("the two pm meeting moved", profile, {
        dictionaryTerms: ["Two PM"],
      }).text,
    ).toContain("Two PM");
  });

  it("keeps a dictionary term that a self correction would delete with it", () => {
    // The term sits inside an identifier, so the merged span used to lose its
    // dictionary kind and the abandoned half of the correction took the term
    // with it.
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("polished profile missing");
    expect(
      applyLocalStyle("ship it to API_v2, no, API_v3", profile, {
        dictionaryTerms: ["API_v2"],
      }).text,
    ).toContain("API_v2");
  });

  it("keeps a filler when the Fillers setting is off, even for Prompt", () => {
    // The Prompt formatter deleted a leading filler as politeness framing, so
    // the setting was ignored for that style alone.
    expect(
      runTone("um build the report", PROMPT_TONE_ID, {
        cleanup: { fillers: false },
      }),
    ).toBe("Um build the report.");
    expect(runTone("um build the report", PROMPT_TONE_ID)).toBe(
      "Build the report.",
    );
  });

  it("keeps a disabled cleanup category disabled", () => {
    expect(run("um we shipped", { cleanup: { fillers: false } })).toBe(
      "Um we shipped.",
    );
  });

  it("is idempotent", () => {
    const first = run("um teh colour is wrong in order to test");
    expect(run(first)).toBe(first);
  });

  it("numbers note items and leaves action items as checkboxes", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { listMarker: "numbered" },
    });
    if (!profile) throw new Error("notes profile missing");
    // Every imperative is an action item, so "buy milk" and "call mom" belong
    // in the checkbox section and the numbered list numbers only the notes.
    expect(
      applyLocalStyle("the budget is approved. buy milk. call mom.", profile)
        .text,
    ).toBe(
      "Notes\n1. The budget is approved\n\nActions\n- [ ] Buy milk\n- [ ] Call mom",
    );
    // The opening position is what makes the word an instruction. The same
    // verb mid-sentence is a note about something that already happens.
    expect(
      applyLocalStyle("we already buy milk here. call mom.", profile).text,
    ).toBe("Notes\n1. We already buy milk here\n\nActions\n- [ ] Call mom");
  });

  it("keeps a paragraph break the speaker dictated", () => {
    expect(run("we shipped the build\n\nthen we checked the logs")).toBe(
      "We shipped the build.\n\nThen we checked the logs.",
    );
  });

  it("leaves notes that already carry headings and list items intact", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { headings: true, listMarker: "bullet" },
    });
    if (!profile) throw new Error("notes profile missing");
    const dictated =
      "Notes\n- The budget is approved\n\nActions\n- [ ] Call mom";

    expect(applyLocalStyle(dictated, profile).text).toBe(dictated);
  });

  it("keeps a fenced block whole while it heads the notes", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { headings: true, listMarker: "numbered" },
    });
    if (!profile) throw new Error("notes profile missing");
    const fence = "```\nconst a = 1;\n\n- [ ] not an action\n```";
    const dictated = `the migration is done\n\n${fence}\n\ncall mom`;

    const text = applyLocalStyle(dictated, profile).text;
    // The block keeps its blank line and its checkbox-looking line, and only
    // the dictated instruction moves to the actions section.
    expect(text).toContain(fence);
    expect(text.startsWith("Notes\n")).toBe(true);
    expect(text.endsWith("Actions\n- [ ] Call mom")).toBe(true);
  });

  it("does not convert list items inside a fenced block", () => {
    const profile = resolveLocalStyleProfile(BULLETS_TONE_ID, {
      [BULLETS_TONE_ID]: { listMarker: "numbered" },
    });
    if (!profile) throw new Error("bullets profile missing");
    const dictated = "buy milk\n\n```\n- flag\n- other\n```\n\ncall mom";
    const text = applyLocalStyle(dictated, profile).text;
    expect(text).toContain("```\n- flag\n- other\n```");
    expect(text).toContain("1. Buy milk");
    expect(text).toContain("2. Call mom");
  });

  it("applies dictionary casing to prose and never inside a fence", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID);
    if (!profile) throw new Error("polished profile missing");
    const dictated = "the mausvoice app\n\n```\nconst mausvoice = 1;\n```";
    const text = applyLocalStyle(dictated, profile, {
      dictionaryTerms: ["mausVoice"],
    }).text;
    expect(text).toContain("The mausVoice app");
    expect(text).toContain("const mausvoice = 1;");
  });

  it("keeps a checked item in the actions section", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { headings: true, listMarker: "numbered" },
    });
    if (!profile) throw new Error("notes profile missing");
    const dictated = "- [x] Sent the invoice\n- [ ] Call mom";

    expect(applyLocalStyle(dictated, profile).text).toBe(
      "Actions\n- [x] Sent the invoice\n- [ ] Call mom",
    );
  });

  it("heads a notes dictation that is all action items", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { headings: true, listMarker: "bullet" },
    });
    if (!profile) throw new Error("notes profile missing");
    const text = applyLocalStyle(
      "- [ ] Call mom\n- [ ] Send the invoice",
      profile,
    ).text;
    expect(text).toBe("Actions\n- [ ] Call mom\n- [ ] Send the invoice");
    expect(applyLocalStyle(text, profile).text).toBe(text);
  });

  it("formats bullets", () => {
    const result = applyLocalStyleToTone(
      "buy milk. call mom. send the invoice.",
      BULLETS_TONE_ID,
      undefined,
    );
    expect(result?.text).toBe("- Buy milk\n- Call mom\n- Send the invoice");
  });

  it("formats a chat message", () => {
    const result = applyLocalStyleToTone(
      "hey can you send the file over",
      CHAT_TONE_ID,
      undefined,
    );
    expect(result?.text).toBe("Hey, can you send the file over?");
  });

  it("formats an email with a greeting and a closing", () => {
    const result = applyLocalStyleToTone(
      "hi team. the release is ready. thanks.",
      EMAIL_TONE_ID,
      undefined,
    );
    expect(result?.text).toContain("Hi team.");
    expect(result?.text).toContain("Thanks.");
  });

  it("formats notes with an action", () => {
    const result = applyLocalStyleToTone(
      "the weather is wet. we need to ship today.",
      NOTES_TONE_ID,
      undefined,
    );
    expect(result?.text).toContain("- The weather is wet");
    expect(result?.text).toContain("- [ ] We need to ship today");
  });

  it("returns null for a tone with no local profile", () => {
    expect(applyLocalStyleToTone("hello", "custom-prompt", undefined)).toBe(
      null,
    );
  });
});

describe("local style profiles", () => {
  const config: LocalStyleProfilesConfig = {
    builtIn: { [POLISHED_TONE_ID]: { contractions: "expand" } },
    custom: [
      {
        id: "p1",
        name: "Formal notes",
        baseToneId: NOTES_TONE_ID,
        overrides: { register: "formal", contractions: "expand" },
      },
    ],
  };

  it("applies a built-in override", () => {
    const result = applyLocalStyleToTone(
      "we're shipping the release today",
      POLISHED_TONE_ID,
      config,
    );
    expect(result?.text).toBe("We are shipping the release today.");
  });

  it("resolves a custom profile over its base style", () => {
    const result = applyLocalStyleToTone(
      "we're shipping the release",
      localProfileToneId("p1"),
      config,
      {},
      "p1",
    );
    expect(result?.text).toContain("- We are shipping the release");
  });

  it("returns null for a prompt-only tone", () => {
    expect(
      applyLocalStyleToTone("hello there", "custom-prompt", config),
    ).toBeNull();
  });

  it("returns null for a custom profile that no longer exists", () => {
    expect(
      applyLocalStyleToTone(
        "hello there",
        localProfileToneId("missing"),
        config,
        {},
        "missing",
      ),
    ).toBeNull();
  });

  it("drops unknown built-in overrides and invalid custom bases", () => {
    const { config: normalized } = normalizeLocalStyleProfilesConfig({
      builtIn: { unknown: { concision: "strong" }, [POLISHED_TONE_ID]: {} },
      custom: [
        { id: "ok", name: "Ok", baseToneId: POLISHED_TONE_ID, overrides: {} },
        { id: "bad", name: "Bad", baseToneId: "unknown", overrides: {} },
        { id: "broken", name: "", baseToneId: POLISHED_TONE_ID },
        { id: "ok", name: "Duplicate", baseToneId: POLISHED_TONE_ID },
      ],
    });
    expect(Object.keys(normalized.builtIn)).toEqual([POLISHED_TONE_ID]);
    expect(normalized.custom.map((profile) => profile.id)).toEqual(["ok"]);
    expect(normalized.custom[0].name).toBe("Ok");
  });

  it("drops profile ids that are unsafe as tone ids", () => {
    const { config: normalized } = normalizeLocalStyleProfilesConfig({
      custom: [
        {
          id: "local:break",
          name: "Break",
          baseToneId: POLISHED_TONE_ID,
          overrides: {},
        },
        {
          id: "has space",
          name: "Space",
          baseToneId: POLISHED_TONE_ID,
          overrides: {},
        },
        {
          id: "x".repeat(65),
          name: "Long",
          baseToneId: POLISHED_TONE_ID,
          overrides: {},
        },
        {
          id: "safe",
          name: "Safe",
          baseToneId: POLISHED_TONE_ID,
          overrides: {},
        },
      ],
    });
    expect(normalized.custom.map((profile) => profile.id)).toEqual(["safe"]);
  });

  it("keeps built-in overrides when the custom list is not an array", () => {
    const { config: normalized } = normalizeLocalStyleProfilesConfig({
      builtIn: { [POLISHED_TONE_ID]: { concision: "strong" } },
      custom: "not a list",
    });
    expect(normalized.builtIn[POLISHED_TONE_ID]).toEqual({
      concision: "strong",
    });
    expect(normalized.custom).toEqual([]);
  });

  it("caps the number of stored profiles", () => {
    const { config: normalized } = normalizeLocalStyleProfilesConfig({
      custom: Array.from({ length: LOCAL_PROFILE_LIMIT + 5 }, (_, index) => ({
        id: `p${index}`,
        name: `Profile ${index}`,
        baseToneId: POLISHED_TONE_ID,
        overrides: {},
      })),
    });
    expect(normalized.custom).toHaveLength(LOCAL_PROFILE_LIMIT);
  });
});

describe("profile controls", () => {
  it("keeps contractions and casual words when a formal profile asks", () => {
    expect(
      runTone("we're gonna ship it", FORMAL_TONE_ID, {
        contractions: "keep",
        register: "neutral",
      }),
    ).toBe("We're gonna ship it.");
  });

  it("keeps hedges and redundant phrases when concision is off", () => {
    expect(
      runTone("I think in order to ship we need tests", CONCISE_TONE_ID, {
        concision: "off",
      }),
    ).toBe("I think in order to ship we need tests.");
  });

  it("keeps a formal connective when a chat profile has concision off", () => {
    expect(
      runTone("Furthermore, we need tests", CHAT_TONE_ID, {
        concision: "off",
      }),
    ).toBe("Furthermore, we need tests.");
  });

  it("leaves punctuation and casing alone when punctuation is off", () => {
    expect(run("we need tests", { grammar: { punctuation: false } })).toBe(
      "we need tests",
    );
  });

  it("keeps a calendar word capitalised when punctuation is off", () => {
    // The switch governs sentence starts, "I", spacing and question marks. A
    // weekday is a proper noun, so it keeps its capital either way.
    expect(run("we meet on monday", { grammar: { punctuation: false } })).toBe(
      "we meet on Monday",
    );
  });

  it("keeps a dictionary term the regional spelling would rewrite", () => {
    // `İ`.toLowerCase() is two code units, so the trie used to drop the term and
    // American spelling changed "Centre" inside it.
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
      [POLISHED_TONE_ID]: { spellingVariant: "american" },
    });
    if (!profile) throw new Error("polished profile missing");
    expect(
      applyLocalStyle("meet me at İstanbul Centre", profile, {
        dictionaryTerms: ["İstanbul Centre"],
      }).text,
    ).toContain("İstanbul Centre");
  });

  it("keeps a dictionary term the prompt style would strip as framing", () => {
    const profile = resolveLocalStyleProfile(PROMPT_TONE_ID, {});
    if (!profile) throw new Error("prompt profile missing");
    const options = { dictionaryTerms: ["Can you"] };

    expect(applyLocalStyle("can you send the report", profile).text).toBe(
      "Send the report?",
    );
    expect(
      applyLocalStyle("can you send the report", profile, options).text,
    ).toContain("Can you send the report");
  });

  it("leaves a dictionary term inside inline code alone", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID);
    if (!profile) throw new Error("polished profile missing");
    const text = applyLocalStyle(
      "use `const mausvoice = 1` and mausvoice here",
      profile,
      { dictionaryTerms: ["mausVoice"] },
    ).text;
    expect(text).toContain("`const mausvoice = 1`");
    expect(text).toContain("mausVoice here");
  });

  it("does not infer a question mark in an email with punctuation off", () => {
    expect(
      run("can you send the file", {
        format: "email",
        grammar: { punctuation: false },
      }),
    ).not.toMatch(/\?/u);
  });

  it("still infers the question mark in an email with punctuation on", () => {
    expect(run("can you send the file", { format: "email" })).toMatch(/\?$/u);
  });

  it("keeps an abbreviation dot when a bullet splits on a sentence end", () => {
    expect(runTone("Dr. Smith arrived. We should ship.", BULLETS_TONE_ID)).toBe(
      "- Dr. Smith arrived\n- We should ship",
    );
  });

  it("splits after a single-letter label and keeps an initial with its name", () => {
    expect(runTone("we chose plan B. Then we ship.", BULLETS_TONE_ID)).toBe(
      "- We chose plan B\n- Then we ship",
    );
    expect(runTone("we met J. Smith yesterday.", BULLETS_TONE_ID)).toBe(
      "- We met J. Smith yesterday",
    );
  });

  it("ends a sentence before a pronoun that is a single capital", () => {
    expect(
      runTone("we chose plan B. It ships tomorrow.", BULLETS_TONE_ID),
    ).toBe("- We chose plan B\n- It ships tomorrow");
  });

  it("keeps consecutive initials with the name that follows", () => {
    expect(runTone("we met J. A. Smith yesterday.", BULLETS_TONE_ID)).toBe(
      "- We met J. A. Smith yesterday",
    );
  });

  it("capitalizes after a label even when the next word was dictated lower case", () => {
    expect(run("the answer is plan B. tomorrow we ship")).toBe(
      "The answer is plan B. Tomorrow we ship.",
    );
  });

  it("capitalizes the sentence after a single-letter label", () => {
    expect(run("the answer is plan B. then we ship")).toBe(
      "The answer is plan B. Then we ship.",
    );
    expect(run("we met J. Smith yesterday. he was late")).toBe(
      "We met J. Smith yesterday. He was late.",
    );
  });

  it("capitalizes the sentence after a protected opening span", () => {
    expect(run("https://example.com. the retry failed")).toContain(
      "The retry failed",
    );
  });

  it("turns a dictated comma into the inferred question mark", () => {
    expect(run("can you send the file comma")).toBe("Can you send the file?");
  });
});

describe("a spoken form that straddles a chunk seam", () => {
  it("is converted once the chunks are joined", () => {
    // The correction pass runs per chunk, so a phrase split across the seam is
    // not a phrase to either call: "five" alone stays a word, and "dollars"
    // alone has no amount. Constructed so the cut falls between them.
    const unit = "alpha bravo charlie delta echo foxtrot golf hotel ";
    const head = unit.repeat(300).slice(0, 14993).replace(/\s+$/, "");
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("missing profile");
    const output = applyLocalStyle(
      `${head} five dollars for the licence.`,
      profile,
    );
    expect(output.text.endsWith("$5 for the licence.")).toBe(true);
  });

  it("is not split by a cut that would land inside a number run", () => {
    // "twenty" alone in the first chunk is written as 20, "three" alone in the
    // second stays a word, and the joined pass cannot read the number back. The
    // cut now steps around the run, so the second chunk holds all of it.
    const unit = "alpha bravo charlie delta echo foxtrot golf hotel ";
    const head = unit.repeat(300).slice(0, 14990).trimEnd();
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("missing profile");
    const output = applyLocalStyle(
      `${head} twenty three items for the licence.`,
      profile,
    );
    expect(output.text.endsWith("23 items for the licence.")).toBe(true);
  });

  it("keeps a comma-separated quantity whole across the cut", () => {
    // The cardinal reader strips the comma, so the run has to be protected the
    // same way the parser reads it. Cut between "hundred," and "twenty" and the
    // two chunks write "100, 20 items" with no pass able to rejoin them.
    const unit = "alpha bravo charlie delta echo foxtrot golf hotel ";
    const head = unit.repeat(300).slice(0, 14980).trimEnd();
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("missing profile");
    const output = applyLocalStyle(
      `${head} one hundred, twenty items for the licence.`,
      profile,
    );
    expect(output.text.endsWith("120 items for the licence.")).toBe(true);
    expect(output.text).not.toContain("100, 20");
  });

  it("keeps the run out of the cut when a protected span sits past it", () => {
    // The chunker walks the span list and stops at the first span that starts
    // past the cut, so the runs have to be in the same start order as the
    // protected spans or a later span hides them.
    const unit = "alpha bravo charlie delta echo foxtrot golf hotel ";
    const head = unit.repeat(300).slice(0, 14990).trimEnd();
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("missing profile");
    const output = applyLocalStyle(
      `${head} twenty three items. Read https://example.com/a-long-path for the rest.`,
      profile,
    );
    expect(output.text).toContain("23 items.");
    expect(output.text).not.toContain("20 three");
  });
});

describe("engine review findings", () => {
  it("keeps a question that asks about the phrase", () => {
    expect(run("Do you know what I mean?")).toBe("Do you know what I mean?");
    // The parenthetical aside is still a filler when the speaker moves on.
    expect(run("it is broken, you know what I mean, so fix it")).toBe(
      "It is broken, so fix it.",
    );
  });

  it("keeps new paragraph when it names part of a document", () => {
    expect(run("we added a new paragraph to the report")).toBe(
      "We added a new paragraph to the report.",
    );
  });

  it("keeps the code span's own whitespace in notes", () => {
    expect(runTone("use `code  \n  second` now", NOTES_TONE_ID)).toBe(
      "Notes\n- Use `code  \n  second` now",
    );
  });

  it("does not read a heading out of inline code", () => {
    const profile = resolveLocalStyleProfile(NOTES_TONE_ID, {
      [NOTES_TONE_ID]: { headings: true },
    });
    if (!profile) throw new Error("notes profile missing");
    expect(
      applyLocalStyle("use `Notes\nmore` here and ship it", profile).text,
    ).toBe("Notes\n- Use `Notes\nmore` here\n\nActions\n- [ ] Ship it");
  });
  it("keeps a URL whole when it infers a question mark", () => {
    // A period inside a URL is not a sentence boundary. Inferring the question
    // mark on the first span must not land inside the address.
    const out = run("can you check https://example.com/docs today");
    expect(out).toContain("https://example.com/docs");
    expect(out).not.toContain("example.com?");
  });

  it("keeps a code span's calendar word in the speaker's case", () => {
    // The final calendar pass runs over the formatted text, so it has to skip
    // the spans the correction rules marked protected.
    expect(run("run `echo monday`")).toContain("`echo monday`");
  });
});

describe("a profile that turns stutters off", () => {
  it("keeps the repeat the speaker said", () => {
    expect(run("word word.")).toBe("Word.");
    expect(run("word word.", { cleanup: { stutters: false } })).toBe(
      "Word word.",
    );
  });
});

describe("a spoken amount at a chunk seam", () => {
  it("writes the symbol the short form writes", () => {
    // The seam fell between "twenty" and "dollars", so the number was written
    // and the unit stayed a word, which no later pass rejoins.
    const out = runTone(`${"x".repeat(14_992)} twenty dollars`, "default");
    expect(out.endsWith(" $20.")).toBe(true);
  });
});

describe("the repeat repair on the engine's output", () => {
  // The engine is the only layer that collapses a repeat: it owns
  // profile.cleanup.stutters, and the join between chunks is where a run that
  // each chunk collapsed on its own becomes whole again.
  it("closes a run cut across a chunk seam", () => {
    expect(run(`${"alpha ".repeat(3000)}omega`)).toBe("Alpha omega.");
  });

  it("leaves a repeat inside a quote or a code span alone", () => {
    expect(run('he said "very very good" twice')).toBe(
      'He said "very very good" twice.',
    );
    expect(run("the code is `x x` here")).toBe("The code is `x x` here.");
  });

  it("keeps a stuttered quote intact end to end", () => {
    // The action calls this entry, and the profile collapses stutters. A
    // quoted repeat is the speaker's exact text, so both words stay.
    const result = applyLocalStyleToTone(
      'keep "very very" as the label',
      POLISHED_TONE_ID,
      undefined,
    );
    expect(result?.text).toBe('Keep "very very" as the label.');
  });
});

describe("casing rule ids", () => {
  it("reports the calendar rule when a weekday is capitalized", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("polished profile missing");
    const result = applyLocalStyle("see you monday", profile);

    expect(result.text).toContain("Monday");
    expect(result.ruleIds).toContain("casing.calendar");
  });

  it("reports the dictionary rule when a term is recased", () => {
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!profile) throw new Error("polished profile missing");
    const result = applyLocalStyle("we use mausvoice daily", profile, {
      dictionaryTerms: ["mausVoice"],
    });

    expect(result.text).toContain("mausVoice");
    expect(result.ruleIds).toContain("casing.dictionary");
  });

  it("keeps a list item whose continuation sits inside an inline span", () => {
    const input = "- run `npm test\n  --watch` before the push";
    const output = runTone(input, BULLETS_TONE_ID);

    // The continuation line is part of the first item, not a second bullet, so
    // the list keeps two lines and the span stays intact.
    expect(output.split("\n")).toHaveLength(2);
    expect(output.startsWith("- run `npm test")).toBe(true);
    expect(output).toContain("--watch` before the push");
  });
});

describe("tense and pronoun corrections", () => {
  it("repairs irregular past tense and subject agreement", () => {
    expect(run("I seen the report")).toBe("I saw the report.");
    expect(run("we have went home")).toBe("We have gone home.");
    expect(run("he have the key")).toBe("He has the key.");
    expect(run("they has the key")).toBe("They have the key.");
    expect(run("I done the work")).toBe("I did the work.");
    expect(run("Have I done the work?")).toBe("Have I done the work?");
  });

  it("leaves a question and the subjunctive alone", () => {
    expect(run("does he have the key")).toBe("Does he have the key?");
    const subjunctive = run("if he were here we would start");
    expect(subjunctive).toContain("he were");
    expect(subjunctive).not.toContain("he was");
    const distant = run("if only he were here we would start");
    expect(distant).toContain("he were");
    expect(distant).not.toContain("he was");
  });

  it("repairs pronoun case", () => {
    expect(run("between you and I this is fine")).toBe(
      "Between you and me this is fine.",
    );
    expect(run("me and him went to the store")).toBe(
      "He and I went to the store.",
    );
    expect(run("Send it to Alice, him and me.")).toBe(
      "Send it to Alice, him and me.",
    );
  });

  it("repairs a fixed phrase with the wrong word", () => {
    expect(run("I could care less")).toBe("I couldn't care less.");
    expect(run("for all intensive purposes it works")).toBe(
      "For all intents and purposes it works.",
    );
  });
});

describe("clarity and sentence restructuring", () => {
  it("keeps the perfect tense when shortening a conclusion", () => {
    expect(
      run("we have come to the conclusion that it works", {
        concision: "light",
      }),
    ).toBe("We have concluded that it works.");
    expect(
      run("we come to the conclusion that it works", { concision: "light" }),
    ).toBe("We conclude that it works.");
    expect(
      run("we will come to the conclusion that it works", {
        concision: "light",
      }),
    ).toBe("We will conclude that it works.");
  });

  it("does not rewrite a run-on seam inside a protected term", () => {
    const term = "ship it, and we ship it";
    const input = `this is a long sentence with many words so the run on split applies and it keeps ${term} intact and then it continues with more words to pass the threshold`;
    const profile = resolveLocalStyleProfile(POLISHED_TONE_ID, {
      [POLISHED_TONE_ID]: { concision: "strong" },
    });
    if (!profile) throw new Error("polished profile missing");
    expect(
      applyLocalStyle(input, profile, { dictionaryTerms: [term] }).text,
    ).toContain(term);
  });

  it("shortens wordy phrases at light concision", () => {
    expect(
      run("we need to make a decision about the plan", { concision: "light" }),
    ).toBe("We need to decide about the plan.");
    expect(run("utilize the new tool", { concision: "light" })).toBe(
      "Use the new tool.",
    );
    expect(run("a large number of people came", { concision: "light" })).toBe(
      "Many people came.",
    );
    expect(run("we met prior to the launch", { concision: "light" })).toBe(
      "We met before the launch.",
    );
  });

  it("leaves wordiness alone when concision is off", () => {
    expect(run("we need to make a decision")).toBe(
      "We need to make a decision.",
    );
  });

  it("splits a long run-on at a comma and a pronoun", () => {
    const input =
      "I went to the store to buy the supplies for the workshop on Saturday morning, and I realized that the list was still sitting on the kitchen table at home";
    const result = run(input, { concision: "strong" });
    expect(result).toContain(". I realized");
  });

  it("does not split a short sentence", () => {
    expect(
      run("I went to the store, and I bought milk", { concision: "strong" }),
    ).toBe("I went to the store, and I bought milk.");
  });
});

describe("notes decisions", () => {
  it("separates a dictated decision from an action item", () => {
    const result = applyLocalStyleToTone(
      "the launch is friday. we decided to ship on friday. send the announcement.",
      NOTES_TONE_ID,
      undefined,
    );
    expect(result?.text).toContain("Decisions");
    expect(result?.text).toContain("- We decided to ship on Friday");
    expect(result?.text).toContain("- [ ] Send the announcement");
  });

  it("does not treat a mid-sentence let us go with as a decision", () => {
    const result = applyLocalStyleToTone(
      "the team met and let's go with pizza. send the order.",
      NOTES_TONE_ID,
      undefined,
    );
    expect(result?.text ?? "").not.toContain("Decisions");
  });

  it("does not treat a request about a decision as a recorded decision", () => {
    const result = applyLocalStyleToTone(
      "check what the decision is before deployment.",
      NOTES_TONE_ID,
      undefined,
    );
    expect(result?.text ?? "").not.toContain("Decisions");
  });

  it("keeps a stated decision with an outcome in the decision list", () => {
    const result = applyLocalStyleToTone(
      "the decision is to postpone deployment.",
      NOTES_TONE_ID,
      undefined,
    );
    expect(result?.text ?? "").toContain("Decisions");
  });

  it("keeps a decision out of the action list", () => {
    const result = applyLocalStyleToTone(
      "we agreed to move the review to monday.",
      NOTES_TONE_ID,
      undefined,
    );
    expect(result?.text).toContain("Decisions");
    expect(result?.text).not.toContain("- [ ]");
  });
});

describe("async local style", () => {
  const profile = () => {
    const resolved = resolveLocalStyleProfile(POLISHED_TONE_ID, {});
    if (!resolved) throw new Error("polished profile missing");
    return resolved;
  };

  it("matches the synchronous result on a short dictation", async () => {
    const input = "um so i think we should ship on friday";
    expect((await applyLocalStyleAsync(input, profile())).text).toBe(
      applyLocalStyle(input, profile()).text,
    );
  });

  it("yields between chunks of a long dictation", async () => {
    const input = Array.from(
      { length: 400 },
      (_, index) => `Sentence number ${index} is here.`,
    ).join(" ");
    let yields = 0;
    const result = await applyLocalStyleAsync(
      input,
      profile(),
      {},
      {
        maxChars: 200,
        yieldToEventLoop: async () => {
          yields += 1;
        },
      },
    );
    expect(yields).toBeGreaterThan(0);
    expect(result.text).toContain("Sentence number 399");
  });

  it("matches the synchronous result at the default chunk size", async () => {
    const input = `${"x ".repeat(1500)}does he have the key`;
    const sync = applyLocalStyle(input, profile());
    const asyncResult = await applyLocalStyleAsync(
      input,
      profile(),
      {},
      {
        yieldToEventLoop: async () => {},
      },
    );
    expect(asyncResult.text).toBe(sync.text);
  });

  it("matches the synchronous result across the sync chunk cap", async () => {
    const input = `${"x ".repeat(7500)}does he have the key`;
    const sync = applyLocalStyle(input, profile());
    const asyncResult = await applyLocalStyleAsync(
      input,
      profile(),
      {},
      { yieldToEventLoop: async () => {} },
    );
    expect(asyncResult.text).toBe(sync.text);
  });

  it("matches the synchronous result on a long dictation", async () => {
    const input = Array.from(
      { length: 60 },
      (_, index) => `The item number ${index} is ready for review.`,
    ).join(" ");
    const sync = applyLocalStyle(input, profile());
    const asyncResult = await applyLocalStyleAsync(
      input,
      profile(),
      {},
      {
        maxChars: 200,
        yieldToEventLoop: async () => {},
      },
    );
    expect(asyncResult.text).toBe(sync.text);
  });
});
