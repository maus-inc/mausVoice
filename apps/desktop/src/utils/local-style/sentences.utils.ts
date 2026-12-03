import type { ProtectedSpan } from "./protected-spans.utils";

export type SentenceSpan = { start: number; end: number };

/** Titles and shortenings whose dot ends the abbreviation, not the sentence. */
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  "approx",
  "apt",
  "ave",
  "blvd",
  "co",
  "corp",
  "dept",
  "dr",
  "eg",
  "est",
  "etc",
  "fig",
  "inc",
  "jr",
  "ltd",
  "mr",
  "mrs",
  "ms",
  "mt",
  "no",
  "prof",
  "rd",
  "sr",
  "st",
  "univ",
  "vol",
  "vs",
]);

export const isProtectedIndex = (
  spans: readonly ProtectedSpan[],
  index: number,
): boolean => spans.some((span) => index >= span.start && index < span.end);

const isDecimalPoint = (text: string, index: number): boolean =>
  /\d/u.test(text[index - 1] ?? "") && /\d/u.test(text[index + 1] ?? "");

// "3 p.m." carries two dots, and neither one ends the sentence.
const isClockTime = (text: string, index: number): boolean =>
  /^[ap]\.m\.$/iu.test(text.slice(Math.max(0, index - 1), index + 3)) ||
  /^[ap]\.m\.$/iu.test(text.slice(Math.max(0, index - 3), index + 1));

const wordBefore = (text: string, index: number): string => {
  let start = index;
  while (start > 0 && /\p{L}/u.test(text.charAt(start - 1))) start -= 1;
  return text.slice(start, index);
};

const endsAbbreviation = (text: string, index: number): boolean => {
  if (isClockTime(text, index)) return true;
  const word = wordBefore(text, index);
  if (!word) return false;
  // A single capital is an initial: "J. Smith".
  if (word.length === 1 && word === word.toUpperCase()) return true;
  return ABBREVIATIONS.has(word.toLowerCase());
};

/**
 * Sentence spans over the terminators the passes restore.
 *
 * A dot inside a URL, a filename or a code span is not a sentence boundary, and
 * neither is the dot of a title or an initial, so the splitter takes the
 * protected spans and skips a terminator either of those covers.
 */
export const sentenceSpans = (
  text: string,
  protectedSpans: readonly ProtectedSpan[] = [],
): SentenceSpan[] => {
  const spans: SentenceSpan[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?…。！？]/gu)) {
    if (isProtectedIndex(protectedSpans, match.index)) continue;
    if (
      match[0] === "." &&
      (isDecimalPoint(text, match.index) || endsAbbreviation(text, match.index))
    ) {
      continue;
    }
    const end = match.index + 1;
    spans.push({ start, end });
    start = end;
    while (start < text.length && /\s/u.test(text[start] ?? "")) start += 1;
  }
  if (start < text.length) spans.push({ start, end: text.length });
  return spans;
};
