import type { ProtectedSpan } from "./protected-spans.utils";
import { pointAt } from "../../utils/code-point.utils";

export type SentenceSpan = { start: number; end: number };

/**
 * Shortenings that only abbreviate when a number follows them, as in "no. 5"
 * or "vol. 2". At the end of a sentence the same spelling is an ordinary word,
 * as in "the answer is no. then we ship".
 */
const NUMBERED_ABBREVIATIONS: ReadonlySet<string> = new Set([
  "fig",
  "max",
  "min",
  "no",
  "pp",
  "vol",
]);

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
  "max",
  "min",
  "mr",
  "mrs",
  "ms",
  "mt",
  "no",
  "pp",
  "prof",
  "rd",
  "sr",
  "st",
  "univ",
  "vol",
  "vs",
]);

/**
 * Abbreviations that end a sentence when a capital follows them. The rest of
 * `ABBREVIATIONS` are titles or company suffixes whose dot always sits before a
 * name ("Dr. Smith", "Acme Inc. Dublin"), so a capital after those proves
 * nothing.
 */
const SENTENCE_CLOSING_ABBREVIATIONS: ReadonlySet<string> = new Set([
  "approx",
  "est",
  "etc",
]);

export const isProtectedIndex = (
  spans: readonly ProtectedSpan[],
  index: number,
): boolean => spans.some((span) => index >= span.start && index < span.end);

const isDecimalPoint = (text: string, index: number): boolean =>
  /\d/u.test(text[index - 1] ?? "") && /\d/u.test(text[index + 1] ?? "");

// "3 p.m." carries two dots, and neither one ends the sentence while it runs on.
const isClockTime = (text: string, index: number): boolean =>
  /^[ap]\.m\.$/iu.test(text.slice(Math.max(0, index - 1), index + 3)) ||
  isFinalClockTimeDot(text, index);

/** Whether `index` is the closing dot of "a.m." or "p.m.". */
const isFinalClockTimeDot = (text: string, index: number): boolean =>
  /^[ap]\.m\.$/iu.test(text.slice(Math.max(0, index - 3), index + 1));

export const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

const wordBefore = (text: string, index: number): string => {
  let start = index;
  while (start > 0 && /\p{L}/u.test(text.charAt(start - 1))) start -= 1;
  return text.slice(start, index);
};

const wordAfter = (text: string, index: number): string =>
  /^\s*(\p{L}+)/u.exec(text.slice(index + 1))?.[1] ?? "";

export const capitalizeWord = (word: string): string => {
  const { char, width } = pointAt(word, 0);
  return char === "" ? word : char.toUpperCase() + word.slice(width);
};

/** What follows the apostrophe in a contraction, never in an apostrophized name. */
const CONTRACTION_SUFFIXES: ReadonlySet<string> = new Set([
  "d",
  "ll",
  "m",
  "re",
  "s",
  "t",
  "ve",
]);

/**
 * Words a sentence opens on. A single capital letter ends a sentence when one
 * of these follows ("we chose plan B. Then we ship") and is an initial when a
 * name follows ("we met J. Smith"), which is the only signal that separates the
 * two: "B. Then" and "J. Smith" have the same shape.
 */
const SENTENCE_OPENERS: ReadonlySet<string> = new Set([
  "a",
  "after",
  "all",
  "also",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "because",
  "before",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "each",
  "even",
  "every",
  "finally",
  "first",
  "for",
  "from",
  "had",
  "has",
  "have",
  "he",
  "her",
  "here",
  "his",
  "how",
  "however",
  "i",
  "if",
  "in",
  "is",
  "it",
  "its",
  "just",
  "let",
  "may",
  "might",
  "more",
  "most",
  "much",
  "must",
  "my",
  "never",
  "next",
  "no",
  "not",
  "now",
  "of",
  "okay",
  "on",
  "once",
  "only",
  "or",
  "other",
  "our",
  "out",
  "over",
  "please",
  "she",
  "should",
  "since",
  "so",
  "some",
  "still",
  "than",
  "thanks",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "to",
  "today",
  "too",
  "under",
  "until",
  "up",
  "us",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "whether",
  "which",
  "while",
  "who",
  "why",
  "will",
  "with",
  "would",
  "yes",
  "yesterday",
  "you",
  "your",
]);

/** Shortenings whose own dots would each look like the end of a sentence. */
const MULTI_DOT_ABBREVIATIONS = ["a.k.a.", "e.g.", "i.e.", "u.k.", "u.s."];

const belongsToMultiDotAbbreviation = (
  text: string,
  index: number,
): boolean => {
  const from = Math.max(0, index - 6);
  const window = text.slice(from, index + 5).toLowerCase();
  const offset = index - from;
  return MULTI_DOT_ABBREVIATIONS.some((abbreviation) => {
    let start = window.indexOf(abbreviation);
    while (start !== -1) {
      if (start < offset && offset < start + abbreviation.length) return true;
      start = window.indexOf(abbreviation, start + 1);
    }
    return false;
  });
};

/**
 * Whether the capital after a single-letter word is a name, as in "J. Smith",
 * rather than the next sentence's first word, as in "plan B. Then we ship".
 */
const initialNamesAFollower = (
  text: string,
  index: number,
  next: string,
): boolean => {
  if (next.length !== 1) return !SENTENCE_OPENERS.has(next.toLowerCase());
  const rest = text.slice(index + 1);
  // A second initial ("J. A. Smith") or an apostrophized name ("J. O'Connor")
  // continues the name. "plan B. I'm happy" ends the sentence, because "m" is a
  // contraction and not a surname.
  if (/^\s*\p{L}\./u.test(rest)) return true;
  const afterApostrophe = /^\s*\p{L}['\u2019](\p{L}+)/u.exec(rest)?.[1];
  return (
    afterApostrophe !== undefined &&
    !CONTRACTION_SUFFIXES.has(afterApostrophe.toLowerCase())
  );
};

/** Whether the dot at `index` closes an abbreviation rather than a sentence. */
export const isAbbreviationDot = (text: string, index: number): boolean => {
  if (belongsToMultiDotAbbreviation(text, index)) {
    return true;
  }
  if (isClockTime(text, index)) {
    // The closing dot of "3 p.m." ends the sentence when a new one opens, the
    // same test a sentence-closing abbreviation gets: "3 p.m. Then we shipped"
    // splits, "3 p.m. on Friday" does not.
    if (!isFinalClockTimeDot(text, index)) return true;
    const next = wordAfter(text, index);
    return !next || !STARTS_SENTENCE_RE.test(next);
  }
  const word = wordBefore(text, index);
  if (!word) return false;
  // A single capital is an initial only when a name follows it, as in
  // "J. Smith" or "J. A. Smith". A lowercase word after the dot, or a sentence
  // opener as in "we chose plan B. Then we ship", makes the letter an ordinary
  // word and the dot a sentence end.
  if (word.length === 1 && word === word.toUpperCase()) {
    const next = wordAfter(text, index);
    if (!next || next !== capitalizeWord(next)) return false;
    return initialNamesAFollower(text, index, next);
  }
  const lower = word.toLowerCase();
  if (NUMBERED_ABBREVIATIONS.has(lower)) {
    return /^\s*\d/u.test(text.slice(index + 1));
  }
  // These shortenings close a sentence as readily as a word does, so a capital
  // after one opens a new sentence: "cables, adapters, etc. Please call Sam."
  // A title such as "Dr." never does, because a name follows it.
  if (SENTENCE_CLOSING_ABBREVIATIONS.has(lower)) {
    const next = wordAfter(text, index);
    return !next || !STARTS_SENTENCE_RE.test(next);
  }
  return ABBREVIATIONS.has(lower);
};

/** Marks that close a sentence without ending it on their own. */
const SENTENCE_CLOSERS: ReadonlySet<string> = new Set([
  '"',
  "'",
  "\u201d",
  "\u2019",
  ")",
  "]",
  "}",
]);

/**
 * Whether the terminator at `index` ends a token rather than sitting inside one.
 *
 * A boundary needs a separator after it. Without this test `example.com` split
 * into `example.` and `com`, so one-per-line paragraphs broke a domain in two
 * and a question about a site was never read as one. `findChunkCut` already
 * reads `www.example.com` the same way, and the mark a quotation leaves behind
 * is stepped over so `he said "hi." Then` still ends a sentence.
 *
 * Only the full stop can sit inside a word. A dictated `!` or `?` with no space
 * after it still ends its sentence, because no token is spelled that way:
 * `Stop!Don't send that` is two sentences, not one.
 */
const endsToken = (text: string, index: number): boolean => {
  let after = index + 1;
  while (after < text.length && SENTENCE_CLOSERS.has(text[after] ?? "")) {
    after += 1;
  }
  if (after >= text.length) return true;
  if (text[index] !== ".") return true;
  return /\s/u.test(text[after] ?? "");
};

/** The closers as a regex class body, so a splitter can step over them. */
export const SENTENCE_CLOSERS_SOURCE = `[${[...SENTENCE_CLOSERS]
  .map((char) => char.replace(/[\\\]^-]/g, String.raw`\$&`))
  .join("")}]*`;

/** Whether the mark at `index` closes the protected span it sits in. */
const closesQuotedSpan = (
  text: string,
  index: number,
  span: ProtectedSpan | undefined,
): boolean => {
  if (!span) return true;
  if (!span.kinds.includes("quoted")) return false;
  let after = index + 1;
  while (after < span.end && SENTENCE_CLOSERS.has(text[after] ?? "")) {
    after += 1;
  }
  return after >= span.end;
};

/**
 * `value` without the closers its last mark ended.
 *
 * A span ends on the closers, so every caller that asks whether the sentence
 * already carries a mark has to look past them.
 */
export const withoutSentenceClosers = (value: string): string => {
  let end = value.length;
  while (end > 0 && SENTENCE_CLOSERS.has(value[end - 1] ?? "")) end -= 1;
  return value.slice(0, end);
};

/**
 * Whether a character opens a sentence: a capital in any script, or a digit.
 * The ASCII test read "Éva" as a lowercase continuation, so a sentence that
 * began with an accented capital was merged into the one before it.
 */
const STARTS_SENTENCE_RE = /^[\p{Lu}\p{N}]/u;

/** The first character after the closers and spaces that follow `index`. */
const nextTokenStart = (text: string, index: number): string | undefined => {
  let next = index + 1;
  while (next < text.length && SENTENCE_CLOSERS.has(text[next] ?? "")) {
    next += 1;
  }
  while (next < text.length && /\s/u.test(text[next] ?? "")) next += 1;
  // A capital outside the basic plane is two units, and reading one rejects it,
  // so "He said \"Ship it.\" \u{10400}a replied" would merge into one sentence.
  return next < text.length ? pointAt(text, next).char : undefined;
};

/**
 * Whether the terminator at `index` ends a sentence.
 *
 * A terminator inside a protected span counts only when the span is a quotation
 * that closes right after it. `She asked "is it ready?" and left` is one
 * sentence, while `He said "Ship it." Then call Sam` is two, and the capital
 * after the quote is the only thing that tells them apart, so a quoted mark
 * always needs one. `requireCapitalAfter` holds every other mark to the same
 * rule, which is what the fast splitter needs to leave "no. then we ship"
 * alone.
 */
export const endsSentenceAt = (
  text: string,
  index: number,
  protectedSpans: readonly ProtectedSpan[] = [],
  options: { requireCapitalAfter?: boolean } = {},
): boolean => {
  const span = protectedSpans.find(
    (candidate) => index >= candidate.start && index < candidate.end,
  );
  // A glossary term saved as "Acme Club." carries the dot the speaker used to
  // close the sentence, so that dot sits at the term's outer edge. Judged as an
  // interior mark it never split the sentence, and the paragraph join put both
  // sentences on one line.
  const closesTermAtEdge =
    span !== undefined &&
    span.kinds.includes("dictionary") &&
    text[index] === "." &&
    index === span.end - 1;
  if (!closesTermAtEdge && !closesQuotedSpan(text, index, span)) return false;
  if (
    !span &&
    text[index] === "." &&
    (isDecimalPoint(text, index) || isAbbreviationDot(text, index))
  ) {
    return false;
  }
  if (!endsToken(text, index)) return false;
  if (!span && !options.requireCapitalAfter) return true;
  // An outer-edge dot always needs a capital after it, or "Acme Club. and
  // Sons" would open a line the speaker never broke.
  const first = nextTokenStart(text, index);
  return first === undefined || STARTS_SENTENCE_RE.test(first);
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
    // A mark followed by a closer ends the sentence only when a capital comes
    // after it, the same rule the boundary pass applies. Otherwise `(finally.)
    // then` opens a line the speaker never broke.
    const endsAtCloser = SENTENCE_CLOSERS.has(text[match.index + 1] ?? "");
    if (
      !endsSentenceAt(text, match.index, protectedSpans, {
        requireCapitalAfter: endsAtCloser,
      })
    ) {
      continue;
    }
    // The closers belong to the sentence their mark ended, so a span never
    // ends on `"Ship it.` and leaves the quote to start the next one.
    let end = match.index + 1;
    while (end < text.length && SENTENCE_CLOSERS.has(text[end] ?? "")) {
      end += 1;
    }
    spans.push({ start, end });
    start = end;
    while (start < text.length && /\s/u.test(text[start] ?? "")) start += 1;
  }
  if (start < text.length) spans.push({ start, end: text.length });
  return spans;
};
