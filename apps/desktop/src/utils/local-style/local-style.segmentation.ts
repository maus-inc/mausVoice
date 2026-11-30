/**
 * Sentence boundaries for context-aware rules.
 *
 * The formatter has its own sentence splitter because it joins sentences back
 * together. Rules need spans instead, so a rule can ask "does this marker open
 * its sentence?" without re-deriving boundaries from a regular expression and
 * disagreeing with the formatter about what a sentence is.
 */

import type { SentenceSpan } from "./local-style.types";

const TERMINATORS = new Set([
  ".",
  "!",
  "?",
  "\u2026",
  "\u3002",
  "\uff01",
  "\uff1f",
]);

const isWhitespace = (character: string | undefined): boolean =>
  character !== undefined && character.length > 0 && /\s/u.test(character);

const trimmedSpan = (
  text: string,
  start: number,
  end: number,
): SentenceSpan | null => {
  let left = start;
  let right = end;
  while (left < right && isWhitespace(text[left])) left += 1;
  while (right > left && isWhitespace(text[right - 1])) right -= 1;
  return right > left ? { start: left, end: right } : null;
};

export const splitSentenceSpans = (text: string): SentenceSpan[] => {
  const spans: SentenceSpan[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const isParagraphBreak = character === "\n";
    const isTerminator = TERMINATORS.has(character);
    if (!isParagraphBreak && !isTerminator) continue;
    if (
      isTerminator &&
      index + 1 < text.length &&
      !isWhitespace(text[index + 1])
    ) {
      continue;
    }
    const span = trimmedSpan(text, start, index + 1);
    if (span) spans.push(span);
    start = index + 1;
  }
  const tail = trimmedSpan(text, start, text.length);
  if (tail) spans.push(tail);
  return spans;
};

export const sentenceContaining = (
  spans: readonly SentenceSpan[],
  offset: number,
): SentenceSpan | null => {
  for (const span of spans) {
    if (offset >= span.start && offset < span.end) return span;
  }
  return null;
};
