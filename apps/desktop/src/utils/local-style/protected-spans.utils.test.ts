import { describe, expect, it } from "vitest";

import {
  dictionaryTermSpans,
  findProtectedSpans,
  overlapsProtectedSpanOfKind,
} from "./protected-spans.utils";

const spanAt = (text: string, start: number, end: number, terms: string[]) =>
  findProtectedSpans(text, terms).find(
    (span) => span.start === start && span.end === end,
  );

describe("findProtectedSpans", () => {
  it("protects a filename with an uppercase extension", () => {
    const text = "fix recieve.TS before the push";

    expect(spanAt(text, 4, 14, [])?.kinds).toContain("file-path");
  });

  it("does not let an inline span run across a fence", () => {
    const text =
      "Here is the fix:\n```\nconst x = 1;\n```\nThen run `npm test` and ship.";
    const proseStart = text.indexOf("Then run");
    const spans = findProtectedSpans(text, []);

    // The prose between the fence and the inline span must stay unprotected, or
    // the correction passes skip a sentence the speaker dictated.
    expect(
      spans.some((span) => span.start <= proseStart && proseStart < span.end),
    ).toBe(false);
    expect(
      spans.some(
        (span) =>
          span.kinds.includes("code") &&
          text.slice(span.start, span.end) === "`npm test`",
      ),
    ).toBe(true);
  });

  it("keeps a leading atext sign inside the address", () => {
    const text = "Send to !dev@example.com today.";

    // `!` is valid at the start of a dot-atom local part, and a span that drops
    // it exposes a sentence terminator inside the address.
    expect(spanAt(text, 8, 24, [])?.kinds).toContain("email");
  });

  it("leaves a separator dot outside the address", () => {
    const text = "Send to .dev@example.com today.";

    expect(spanAt(text, 9, 24, [])?.kinds).toContain("email");
  });

  it("protects a quotation longer than the old length cap", () => {
    const quoted = `he said "${"word ".repeat(140)}"`;
    const spans = findProtectedSpans(quoted, []);

    expect(spans).toHaveLength(1);
    expect(spans[0]?.end).toBe(quoted.length);
  });

  it("keeps a dictionary kind when the term sits inside an identifier", () => {
    const text = "ship it to API_v2 today";

    const span = spanAt(text, 11, 17, ["API_v2"]);

    expect(span?.kinds).toEqual(["identifier", "dictionary"]);
  });

  it("keeps a dictionary kind when the term covers an identifier partly", () => {
    const text = "call build_v2 now";

    const span = spanAt(text, 5, 17, ["build_v2 now"]);

    expect(span?.kinds).toEqual(["identifier", "dictionary"]);
  });

  it("protects a Greek term written with the other sigma", () => {
    // Greek spells the same letter as a final sigma at a word end, and the two
    // fold to themselves. A term saved with one spelling has to protect the
    // other, or the regional pass rewrites the word the person saved.
    const text = "\u03BF\u03C3 Centre";
    const spans = findProtectedSpans(text, ["\u03BF\u03C2 Centre"]);

    expect(spans[0]?.start).toBe(0);
    expect(spans[0]?.end).toBe(text.length);
  });

  it("protects a term wherever it starts, not only the longest one", () => {
    const text = "visit New York City";
    const spans = dictionaryTermSpans(text, ["New York", "New York City"]);

    // Both terms match the same text, and the shorter one starts at the same
    // index, so the merged span covers the longer one and the shorter adds
    // nothing. A prefix pair like Maus and MausVoice could not show this,
    // because the shorter term fails the word boundary inside the longer one.
    expect(
      spans
        .map((span) => [span.start, span.end] as const)
        .sort((left, right) => left[1] - right[1]),
    ).toEqual([
      [6, 14],
      [6, 19],
    ]);
    expect(findProtectedSpans(text, ["New York", "New York City"])).toEqual([
      expect.objectContaining({ start: 6, end: 19 }),
    ]);
  });

  it("protects a term that shares no prefix with another term", () => {
    const text = "send it to Ada and Grace today";

    expect(spanAt(text, 11, 14, ["Ada", "Grace"])?.kinds).toEqual([
      "dictionary",
    ]);
    expect(spanAt(text, 19, 24, ["Ada", "Grace"])?.kinds).toEqual([
      "dictionary",
    ]);
  });

  it("protects a term whose letter lowercases to two code units", () => {
    // `İ`.toLowerCase() is "i" plus a combining dot, so the trie has no single
    // edge for it and the term used to be dropped entirely.
    const text = "visit İstanbul Centre today";

    const span = spanAt(text, 6, 21, ["İstanbul Centre"]);

    expect(span?.kinds).toEqual(["dictionary"]);
  });

  it("protects a term written outside the basic plane", () => {
    const text = "join the 𐐀mber Club tonight";

    const span = spanAt(text, 9, 20, ["𐐀mber Club"]);

    expect(span?.kinds).toEqual(["dictionary"]);
  });

  it("protects an address whose letters are decomposed", () => {
    const text = "mail jose\u0301@example.com now";

    const span = findProtectedSpans(text, []).find((candidate) =>
      candidate.kinds.includes("email"),
    );

    expect(text.slice(span?.start, span?.end)).toBe("jose\u0301@example.com");
  });

  it("matches a term written with a long s", () => {
    const text = "the \u017Fecret plan ships today";

    expect(spanAt(text, 4, 10, ["secret"])?.kinds).toContain("dictionary");
  });

  it("matches a term whatever case the speaker used", () => {
    const text = "ship MAUSVOICE today";

    expect(spanAt(text, 5, 14, ["mausVoice"])?.kinds).toContain("dictionary");
  });

  it("does not protect a term inside a longer word", () => {
    const text = "concatenate the files";

    expect(findProtectedSpans(text, ["cat"])).toHaveLength(0);
  });

  it("protects a multi-word term and stops at its own boundary", () => {
    const text = "call Two PM tomorrow";

    expect(spanAt(text, 5, 11, ["Two PM"])?.kinds).toContain("dictionary");
  });

  it("ignores a one-letter term and a repeated term", () => {
    const text = "a Ada and Ada";

    expect(findProtectedSpans(text, ["a", "Ada", "Ada"])).toHaveLength(2);
  });

  it("keeps a checkbox marker intact for the spacing rules", () => {
    const text = "actions - [ ] call mom";

    expect(spanAt(text, 10, 13, [])?.kinds).toEqual(["checkbox"]);
  });

  it("protects a filename that carries a non-ASCII letter", () => {
    const text = "rename recieve-é.ts before the standup";

    const spans = findProtectedSpans(text, []);

    expect(spans.map((span) => text.slice(span.start, span.end))).toContain(
      "recieve-é.ts",
    );
  });

  it("returns sorted ranges that never overlap, so a caller can slice", () => {
    const spans = findProtectedSpans("mail me@a.com or read /tmp/x.json", []);

    for (const [index, span] of spans.entries()) {
      if (index > 0)
        expect(span.start).toBeGreaterThanOrEqual(spans[index - 1].end);
    }
    expect(spans.map((span) => span.kinds[0])).toEqual(["email", "file-path"]);
  });

  it("protects an address that follows a long run of dots", () => {
    const text = `${"a.".repeat(2000)}mail me@a.com now`;

    const spans = findProtectedSpans(text, []);

    expect(spans.map((span) => text.slice(span.start, span.end))).toContain(
      "me@a.com",
    );
  });

  it("keeps a trailing dot out of the address", () => {
    const text = "write to ops@mail.example.co.uk. then stop";

    const spans = findProtectedSpans(text, []);

    expect(spans.map((span) => text.slice(span.start, span.end))).toContain(
      "ops@mail.example.co.uk",
    );
  });

  it("keeps an address whose local part holds a sign the atext set allows", () => {
    // `=` is legal in a local part under RFC 5322, and a backward scan that
    // stopped at it left `recieve` open to the spelling rules.
    const text = "write to recieve=dev@example.com today";

    const spans = findProtectedSpans(text, []);

    expect(spans.map((span) => text.slice(span.start, span.end))).toContain(
      "recieve=dev@example.com",
    );
  });

  it("does not read a bare host as an email address", () => {
    const spans = findProtectedSpans("mail me@localhost now", []);

    expect(spans.some((span) => span.kinds.includes("email"))).toBe(false);
  });

  it("protects an address written with letters outside the basic plane", () => {
    // One UTF-16 unit is half a surrogate, and \p{L} rejects it, so a scan on
    // charAt left the address open to the correction rules.
    const text = "write to \u{1D51E}\u{1D520}@example.com today";

    const spans = findProtectedSpans(text, []);

    expect(spans.map((span) => text.slice(span.start, span.end))).toContain(
      "\u{1D51E}\u{1D520}@example.com",
    );
  });

  it("reports a kind from any span a range covers", () => {
    const text = 'keep "red" 2';
    const spans = findProtectedSpans(text, []);
    const start = text.indexOf('"');
    // The range spans the quotation and the number, so the quotation decides it
    // even though the number is the nearer span.
    const coversAll = { start, end: text.length };

    expect(
      overlapsProtectedSpanOfKind(
        coversAll.start,
        coversAll.end,
        new Set(["quoted"]),
        spans,
      ),
    ).toBe(true);
    expect(
      overlapsProtectedSpanOfKind(
        coversAll.start,
        coversAll.end,
        new Set(["number"]),
        spans,
      ),
    ).toBe(true);
    expect(
      overlapsProtectedSpanOfKind(
        text.indexOf("2"),
        text.length,
        new Set(["quoted"]),
        spans,
      ),
    ).toBe(false);
  });

  it("gives a plain match its single kind", () => {
    const spans = findProtectedSpans("read /tmp/x.json", []);

    expect(spans).toHaveLength(1);
    expect(spans[0].kinds).toEqual(["file-path"]);
  });

  it("carries an escaped quote inside the passage", () => {
    const text = 'he said "call me \\"tomorrow\\" at noon" and left';
    const spans = findProtectedSpans(text, []).map((span) =>
      text.slice(span.start, span.end),
    );

    // The escaped quote used to end the span, which left "tomorrow" open to
    // the spelling rules.
    expect(spans).toContain('"call me \\"tomorrow\\" at noon"');
    expect(spans).not.toContain('"call me \\"');
  });

  it("carries an escaped quote inside a single-quoted phrase", () => {
    const text = "he called it 'the \\'big\\' one' and left";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("'the \\'big\\' one'");
  });

  it("protects a single-quoted phrase", () => {
    const text = "he called it 'the big one' and left";

    expect(spanAt(text, 13, 26, [])?.kinds).toEqual(["quoted"]);
  });

  it("protects a fenced code block across lines", () => {
    const text = "run this:\n```\nte h\n```\nthen stop";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("```\nte h\n```");
  });

  it("keeps an apostrophe that continues an address inside its span", () => {
    // An apostrophe is a legal URL character. Excluded outright it ended the
    // span, and the spelling rules then rewrote the rest of the path.
    const text = "see https://example.com/it's/recieve for the diff";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("https://example.com/it's/recieve");
  });

  it("keeps an apostrophe before a query separator inside the address", () => {
    // The apostrophe is followed by `&`, not a letter, but it is still part of
    // the query. Ending the span there left `recieve` open to the spelling
    // rules.
    const text = "see https://example.com/?name=team'&recieve=1 for details";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("https://example.com/?name=team'&recieve=1");
  });

  it("protects an address whose local part carries an apostrophe", () => {
    const text = "write to recieve'o@example.com today";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("recieve'o@example.com");
  });

  it("stops a quoted address at the quote that closes it", () => {
    const text = "see 'https://example.com/notes',recieve the report";
    const spans = findProtectedSpans(text, []).map((span) =>
      text.slice(span.start, span.end),
    );

    // The apostrophe before the comma closes the quotation, so the URL ends
    // there and the prose word after it stays open to the spelling rules. The
    // quote and the address merge into one span.
    expect(spans).toContain("'https://example.com/notes'");
    expect(spans.some((span) => span.includes("recieve"))).toBe(false);
  });

  it("still stops an address before the quote that closes it", () => {
    // The quoted rule covers the phrase, quotes included, so a pasted address
    // inside quotation marks stays one span and the closing quote is not
    // swallowed into the address.
    const text = 'paste "https://example.com/notes" here';

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain('"https://example.com/notes"');
  });

  it("leaves a possessive apostrophe out of the quoted spans", () => {
    const text = "the users' files are ready";

    expect(
      findProtectedSpans(text, []).map((span) => span.kinds[0]),
    ).not.toContain("quoted");
  });

  it("protects a path whose folder name carries a capitalised space", () => {
    const text = "open /Users/me/My Documents/README now";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("/Users/me/My Documents/README");
  });

  it("does not stretch a path across the prose that follows it", () => {
    const text = "read /etc/hosts and then the /var/log file";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("/etc/hosts");
  });

  it("stops a path at the word that opens the next sentence", () => {
    const text = "read /etc/hosts Next we can ship today";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("/etc/hosts");
  });

  it("protects a one-segment absolute path", () => {
    const text = "write it to /tmp and tell me";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("/tmp");
  });

  it("leaves a slash between two words to the spelling rules", () => {
    const text = "either and/or 24/7 works";

    expect(
      findProtectedSpans(text, []).map((span) => span.kinds[0]),
    ).not.toContain("file-path");
  });

  it("protects an inline span longer than the old body limit", () => {
    const body = `${"x".repeat(501)} + recieve()`;
    const text = `fix this: \`${body}\` today`;
    const spans = findProtectedSpans(text, []);

    expect(
      spans.some(
        (span) =>
          span.kinds.includes("code") &&
          text.slice(span.start, span.end) === `\`${body}\``,
      ),
    ).toBe(true);
  });

  it("protects a filename that ends the sentence", () => {
    // The dot after the name closes the sentence, so the name is whole and the
    // spelling rule never reaches inside it.
    const text = "rename recieve.ts.";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).toContain("recieve.ts");
  });

  it("leaves an unknown extension attached to the name it continues", () => {
    const text = "rename recieve.ts.bak now";

    expect(
      findProtectedSpans(text, []).map((span) =>
        text.slice(span.start, span.end),
      ),
    ).not.toContain("recieve.ts");
  });

  it("protects a fenced block longer than four thousand characters", () => {
    const body = "x".repeat(5000);
    const text = `here it is\n\`\`\`\n${body}\n\`\`\`\ndone`;
    const spans = findProtectedSpans(text, []);

    expect(
      spans.some(
        (span) =>
          span.kinds.includes("code") &&
          span.end - span.start > 4000 &&
          text.slice(span.start, span.end).includes(body),
      ),
    ).toBe(true);
  });

  it("returns disjoint spans so a caller's own merge is a no-op", () => {
    // `mapOutsideProtected` hands this list straight to `mapOutsideRanges`,
    // which merges overlapping spans before rewriting. Its two callers only see
    // the same output while this list is already disjoint, and a dictionary
    // term inside a quote is the case that would overlap.
    const text = 'keep "the Two PM note" and the Two PM entry';
    const spans = findProtectedSpans(text, ["Two PM"]);

    // Both ranges have to exist for the loop below to mean anything: one span
    // would satisfy it on its own.
    expect(
      spans.some(
        (span) =>
          span.kinds.includes("quoted") &&
          span.kinds.includes("dictionary") &&
          text.slice(span.start, span.end) === '"the Two PM note"',
      ),
    ).toBe(true);
    expect(
      spans.some(
        (span) =>
          span.kinds.includes("dictionary") &&
          text.slice(span.start, span.end) === "Two PM",
      ),
    ).toBe(true);

    for (let index = 1; index < spans.length; index += 1) {
      expect(spans[index].start).toBeGreaterThan(spans[index - 1].end);
    }
  });
});
