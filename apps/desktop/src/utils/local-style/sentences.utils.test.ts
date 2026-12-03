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

  it("keeps a dot inside a URL out of the split", () => {
    expect(split("read http://example.com/docs now. then reply.")).toEqual([
      "read http://example.com/docs now.",
      "then reply.",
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
});
