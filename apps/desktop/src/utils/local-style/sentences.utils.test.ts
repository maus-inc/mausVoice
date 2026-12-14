import { describe, expect, it } from "vitest";
import { findProtectedSpans } from "./protected-spans.utils";
import { isProtectedIndex, sentenceSpans } from "./sentences.utils";

const split = (text: string): string[] =>
  sentenceSpans(text, findProtectedSpans(text)).map((span) =>
    text.slice(span.start, span.end),
  );

describe("sentenceSpans", () => {
  it("splits on a terminator outside a protected span", () => {
    expect(split("we shipped. then we checked.")).toEqual([
      "we shipped.",
      "then we checked.",
    ]);
  });

  it("splits before a capital outside the basic plane after a closing quote", () => {
    expect(split('He said "Ship it." \u{10400}a replied.')).toEqual([
      'He said "Ship it."',
      "\u{10400}a replied.",
    ]);
  });

  it("keeps a dot inside a URL out of the split", () => {
    expect(split("read http://example.com/docs now. then reply.")).toEqual([
      "read http://example.com/docs now.",
      "then reply.",
    ]);
  });

  it("keeps a dot inside a bare domain out of the split", () => {
    // A domain carries no separator after its dot, so it cannot end a sentence.
    // Split there, one-per-line paragraphs broke the address in two.
    expect(split("visit example.com for details")).toEqual([
      "visit example.com for details",
    ]);
    expect(
      split("we ship on friday. check example.com for the notes."),
    ).toEqual(["we ship on friday.", "check example.com for the notes."]);
  });

  it("splits an unspaced exclamation boundary", () => {
    // A dictated stop can arrive with no space after it. The dot check protects
    // an address, and it must not suppress a `!` or `?` the speaker used.
    expect(split("Stop!Don't send that.")).toEqual([
      "Stop!",
      "Don't send that.",
    ]);
  });

  it("keeps the closing bracket inside the sentence its mark ended", () => {
    // A span that stopped at the mark would leave `)` to open the next one.
    expect(sentenceSpans("we shipped (finally.) Then we rest.")).toEqual([
      { start: 0, end: 21 },
      { start: 22, end: 35 },
    ]);
  });

  it("splits after a quotation that closes a sentence", () => {
    // The dot sits inside the quoted span, and the capital after the closing
    // quote is what makes it a sentence end rather than a full stop inside a
    // quotation.
    expect(split('He said "Ship it." Then call Sam.')).toEqual([
      'He said "Ship it."',
      "Then call Sam.",
    ]);
    expect(split('The flag is "on." We ship.')).toEqual([
      'The flag is "on."',
      "We ship.",
    ]);
  });

  it("keeps a quoted mark out of the split when the sentence carries on", () => {
    expect(split('He said "Ship it." then call Sam.')).toEqual([
      'He said "Ship it." then call Sam.',
    ]);
    expect(split('She asked "is it ready?" and left.')).toEqual([
      'She asked "is it ready?" and left.',
    ]);
    expect(split('He said "Ship it. Then call Sam." today.')).toEqual([
      'He said "Ship it. Then call Sam." today.',
    ]);
  });

  it("keeps a dot inside a code span out of the split", () => {
    expect(split("run `npm run build.clean` first. then ship.")).toEqual([
      "run `npm run build.clean` first.",
      "then ship.",
    ]);
  });

  it("reports an index inside a span as protected", () => {
    const text = "read http://example.com now";
    const spans = findProtectedSpans(text);
    expect(isProtectedIndex(spans, text.indexOf("example"))).toBe(true);
    expect(isProtectedIndex(spans, 0)).toBe(false);
  });

  it("does not split at the dot of a title", () => {
    expect(split("ask dr. smith to call. then ship.")).toEqual([
      "ask dr. smith to call.",
      "then ship.",
    ]);
  });

  it("does not split at the dot of an initial", () => {
    expect(split("ask J. Smith to sign. then ship.")).toEqual([
      "ask J. Smith to sign.",
      "then ship.",
    ]);
  });

  it("splits after a single capital that ends a sentence", () => {
    expect(split("we chose plan B. then we ship.")).toEqual([
      "we chose plan B.",
      "then we ship.",
    ]);
  });

  it("does not split a decimal", () => {
    expect(split("we measured 3.5 seconds. then we stopped.")).toEqual([
      "we measured 3.5 seconds.",
      "then we stopped.",
    ]);
  });

  it("does not split a clock time", () => {
    expect(split("it runs at 3 p.m. then it stops.")).toEqual([
      "it runs at 3 p.m. then it stops.",
    ]);
  });

  it("does not split a two-dot shortening", () => {
    expect(split("use the draft e.g. the short one. then send it.")).toEqual([
      "use the draft e.g. the short one.",
      "then send it.",
    ]);
    expect(split("send it i.e. the short one. then stop.")).toEqual([
      "send it i.e. the short one.",
      "then stop.",
    ]);
  });

  it("keeps a line whose only dot belongs to a shortening whole", () => {
    expect(split("we met in the u.s. then we flew home.")).toEqual([
      "we met in the u.s. then we flew home.",
    ]);
  });
});
