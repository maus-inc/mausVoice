import type { ProtectedSpan } from "./protected-spans.utils";

export type SentenceSpan = { start: number; end: number };

export const isProtectedIndex = (
  spans: readonly ProtectedSpan[],
  index: number,
): boolean => spans.some((span) => index >= span.start && index < span.end);

/**
 * Sentence spans over the terminators the passes restore.
 *
 * A dot inside a URL, a filename or a code span is not a sentence boundary, so
 * the splitter takes the protected spans and skips a terminator inside one.
 */
export const sentenceSpans = (
  text: string,
  protectedSpans: readonly ProtectedSpan[] = [],
): SentenceSpan[] => {
  const spans: SentenceSpan[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?…。！？]/gu)) {
    if (isProtectedIndex(protectedSpans, match.index)) continue;
    const end = match.index + 1;
    spans.push({ start, end });
    start = end;
    while (start < text.length && /\s/u.test(text[start] ?? "")) start += 1;
  }
  if (start < text.length) spans.push({ start, end: text.length });
  return spans;
};
