/**
 * Fast local style transforms — no LLM, no network, <5ms typical.
 *
 * When post-processing mode = "none", the app previously returned raw transcript
 * verbatim for every style except "verbatim". This broke UX for fast providers
 * (Deepgram, AssemblyAI, ElevenLabs, etc.) where user picks "Email" but sees
 * no formatting.
 *
 * Best practices:
 * - Pure, deterministic, no hallucination: never invent content.
 * - Idempotent, fast, provider-agnostic, graceful degradation.
 * - International-safe, length-guarded. "Guarded" means bounded per pass, never
 *   bounded in total: a dictation longer than one chunk is styled across as
 *   many chunks as it takes. Nothing here may shorten text.
 */

import { dictionaryTermPattern } from "@maus-inc/utilities";
import {
  isSpokenNumberWord,
  normalizeSpokenForms,
} from "./inverse-text-normalization.utils";
import {
  findProtectedSpans,
  type ProtectedSpan,
} from "./local-style/protected-spans.utils";
import {
  endsSentenceAt,
  SENTENCE_CLOSERS_SOURCE,
  withoutSentenceClosers,
} from "./local-style/sentences.utils";
import {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  CONCISE_TONE_ID,
  EMAIL_TONE_ID,
  FORMAL_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
  PROMPT_TONE_ID,
  VERBATIM_TONE_ID,
} from "./tone.utils";

const MAX_INPUT_CHARS = 15000;
const SELF_CORRECTION_MAX_CHARS = 5000;

/**
 * Refuses input larger than one chunk.
 *
 * This used to `slice(0, MAX_INPUT_CHARS)`, which is the whole defect: it
 * returned a styled *prefix* of the dictation and discarded everything after
 * it, so the caller held a string that looked like a complete utterance, could
 * not tell it was short, and delivered half of what the speaker said. The
 * reported character count did not rescue it — by the time it was computed the
 * text had already gone.
 *
 * So nothing in this module may shorten text again. A transform handed an
 * over-long string is a programming error, and `applyFastStyle` already turns a
 * thrown error into the complete raw transcript, which loses nothing.
 */
const assertWithinChunkSize = (text: string): string => {
  if (text.length > MAX_INPUT_CHARS) {
    throw new Error(
      `fast style transform received ${text.length} characters, over the ${MAX_INPUT_CHARS} character chunk size; applyFastStyle splits long input before dispatch`,
    );
  }
  return text;
};

/**
 * The prologue every transform runs before it shapes the text: size guard,
 * symbol replacements, self-correction repair and filler removal. The order is
 * the contract, because each step can feed the next.
 */
const cleanDictation = (raw: string, startsSentence: boolean): string => {
  let text = assertWithinChunkSize(raw).trim();
  text = applySymbolReplacements(text);
  text = fixSelfCorrections(text);
  text = removeFillerWords(text, true, startsSentence);
  return text;
};

/**
 * Sentence terminators: ASCII plus the CJK full stop and the full-width forms.
 * Fast styling is advertised as international-safe, and Japanese or Chinese
 * dictation carries no ASCII punctuation, so a cut that only recognised `.!?`
 * would miss real sentence boundaries there and always fall through to the
 * word-boundary fallback.
 */
/**
 * Every character that ends a sentence. The CJK forms belong here because a
 * dictation can be mixed Latin and CJK.
 *
 * Three places used to spell this set out separately and two of them listed
 * only `.!?`. A sentence ending in `。` was therefore not recognised as a
 * sentence: it stayed one blob, and then `ensureSentencePunctuation` appended a
 * second, ASCII, full stop to text that already had one. The regexes below are
 * built from this list so that cannot happen again.
 */
const TERMINATOR_CHARS = [".", "!", "?", "…", "。", "！", "？"];

/** Marks that close a token when they follow it without a space. */
const CLOSING_MARKS: ReadonlySet<string> = new Set([
  ...TERMINATOR_CHARS,
  ",",
  ";",
  ":",
  ")",
  "]",
  "}",
  '"',
  "'",
  "\u2019",
]);

const SENTENCE_TERMINATORS: ReadonlySet<string> = new Set(TERMINATOR_CHARS);

const TERMINATOR_CLASS_SOURCE = `[${TERMINATOR_CHARS.map((char) =>
  char.replace(/[\\^\]-]/g, String.raw`\$&`),
).join("")}]`;

/** A sentence boundary is whitespace after a terminator and before a capital. */
const SENTENCE_SPLIT_RE = new RegExp(
  String.raw`${TERMINATOR_CLASS_SOURCE}${SENTENCE_CLOSERS_SOURCE}(?<space>\s+)(?=[A-Z0-9])`,
  "gu",
);

/** Not global, so `.test` carries no `lastIndex` between calls. */
const CONTAINS_TERMINATOR_RE = new RegExp(TERMINATOR_CLASS_SOURCE);
const ENDS_SENTENCE_RE = new RegExp(`${TERMINATOR_CLASS_SOURCE}$`);

/** Matches every Unicode space separator, not just ASCII space. */
const isSpace = (ch: string): boolean => ch.length > 0 && /\s/u.test(ch);

/**
 * Where `text` may be cut inside `[start, end)` without losing or corrupting
 * anything. Three tiers, best first.
 *
 * A sentence boundary wins because it is the only place the transforms treat
 * the start of their input as sentence-initial: `SO_WELL_LEADING_RE` and
 * `PROMPT_OPENER_RE` are anchored to `^`, and `deleteLeadingPhrase` reads
 * `before.length === 0` as "this phrase opened a sentence". A cut anywhere
 * else hands the next chunk a false sentence start, which strips a connective
 * or capitalises a word that was mid-sentence.
 *
 * Whitespace is the fallback, so a cut never lands inside a word. Only a single
 * token longer than the whole chunk size reaches the last tier, and that one
 * steps back a whole code unit when the boundary would fall between a surrogate
 * pair — `slice` counts UTF-16 code units, so cutting at 15000 could otherwise
 * end a chunk on a lone high surrogate.
 */
const findSentenceBoundary = (
  text: string,
  start: number,
  end: number,
): number | null => {
  for (let i = end - 1; i > start; i -= 1) {
    if (!SENTENCE_TERMINATORS.has(text[i])) continue;
    let afterSpace = i + 1;
    while (afterSpace < end && isSpace(text[afterSpace])) afterSpace += 1;
    // A separator inside the window settles it. "3.5" and "www.example.com" are
    // not sentence boundaries because nothing separates them.
    if (afterSpace > i + 1) return afterSpace;
    // The window edge is not a separator. When the terminator is the last
    // character of the chunk, the character after it belongs to the NEXT chunk,
    // so cutting here would hand that chunk a false sentence start -- which
    // strips a connective or capitalises a word that was mid-sentence. The edge
    // still qualifies when what follows is a space, or when there is nothing after
    // it at all; only a non-space character disqualifies it, because then the two
    // halves are the same word.
    if (
      afterSpace >= end &&
      (afterSpace >= text.length || isSpace(text[afterSpace]))
    ) {
      return afterSpace;
    }
  }
  return null;
};

type ChunkCut = {
  end: number;
  /** True only for the sentence tier, which the next chunk's state depends on. */
  opensSentence: boolean;
};

const findChunkCutDetailed = (
  text: string,
  start: number,
  end: number,
): ChunkCut => {
  const sentence = findSentenceBoundary(text, start, end);
  if (sentence !== null) return { end: sentence, opensSentence: true };
  for (let i = end - 1; i > start; i -= 1) {
    if (isSpace(text[i])) return { end: i, opensSentence: false };
  }
  // Only a single token longer than the whole window reaches this tier. Step back
  // when the boundary falls between the two units of an astral character, so the
  // chunk never ends on half of one.
  //
  // Asked from both sides, for the same reason as `capLength` in
  // `packages/utilities/src/error.ts`: `codePointAt` combines a lead with the trail
  // after it, so reading `end - 1` alone returns the finished character and the
  // split becomes invisible. A trail at `end` is that pair's second half, and an
  // unpaired lead at `end - 1` is what `codePointAt` there still reports unchanged.
  const atEnd = end < text.length ? (text.codePointAt(end) as number) : -1;
  const beforeEnd = text.codePointAt(end - 1) as number;
  if (
    (atEnd >= 0xdc00 && atEnd <= 0xdfff) ||
    (beforeEnd >= 0xd800 && beforeEnd <= 0xdbff)
  ) {
    return { end: end - 1, opensSentence: false };
  }
  return { end, opensSentence: false };
};

export const findChunkCut = (
  text: string,
  start: number,
  end: number,
): number => findChunkCutDetailed(text, start, end).end;

/**
 * One chunk of a long dictation, plus what the transforms need to know about where it
 * starts.
 */
export type Chunk = {
  text: string;
  /** Offset of `text` in the input, so spans can be read per chunk. */
  start: number;
  startsSentence: boolean;
  /** One protected token with no place to cut, so it is left unstyled. */
  indivisible?: boolean;
};

/**
 * The interval one span and every span overlapping it cover, plus the index
 * after its last span. Spans arrive sorted by start.
 */
const mergeSpansFrom = (
  spans: ReadonlyArray<{ start: number; end: number }>,
  index: number,
): { start: number; end: number; next: number } => {
  const span = spans[index];
  let end = span.end;
  let next = index + 1;
  while (next < spans.length && spans[next].start < end) {
    end = Math.max(end, spans[next].end);
    next += 1;
  }
  return { start: span.start, end, next };
};

/**
 * One interval per overlapping run, so a caller can mask each interval once.
 *
 * Every kind in the run survives on the merged interval. A downstream sentence
 * split decides whether a mark inside a span terminates the sentence from the
 * kind, so a run that dropped it would read a protected quotation as plain
 * prose and split inside the speaker's text.
 */
const mergeSpanList = (
  spans: ReadonlyArray<ProtectedSpan>,
): ProtectedSpan[] => {
  const ordered = [...spans].sort((left, right) => left.start - right.start);
  const merged: ProtectedSpan[] = [];
  for (let index = 0; index < ordered.length;) {
    const span = mergeSpansFrom(ordered, index);
    const kinds = new Set<ProtectedSpan["kinds"][number]>();
    // A member with no kinds is an opaque range the caller asked to leave
    // alone. Merging it with a detected span must not hand the result a kind,
    // or the sentence split would treat protected text as ordinary prose.
    let opaque = false;
    for (let cursor = index; cursor < span.next; cursor += 1) {
      if (ordered[cursor].kinds.length === 0) opaque = true;
      for (const kind of ordered[cursor].kinds) kinds.add(kind);
    }
    merged.push({
      start: span.start,
      end: span.end,
      kinds: opaque ? [] : [...kinds],
    });
    index = span.next;
  }
  return merged;
};

/**
 * Applies `step` to the parts of `text` that no span covers.
 *
 * `spans` must be disjoint. Every caller passes `findProtectedSpans`, which ends
 * by merging overlaps into one range per interval, so there is nothing left to
 * merge here.
 */
export const mapOutsideRanges = (
  text: string,
  spans: ReadonlyArray<{ start: number; end: number }>,
  step: (part: string) => string,
): string => {
  const ordered = [...spans].sort((left, right) => left.start - right.start);
  let out = "";
  let cursor = 0;
  for (const span of ordered) {
    out += step(text.slice(cursor, span.start));
    out += text.slice(span.start, span.end);
    cursor = span.end;
  }
  return out + step(text.slice(cursor));
};

/** The merged interval that covers `offset`, when one does. */
const mergedSpanCovering = (
  spans: ReadonlyArray<{ start: number; end: number }>,
  offset: number,
): { start: number; end: number } | undefined => {
  let index = 0;
  while (index < spans.length) {
    const merged = mergeSpansFrom(spans, index);
    if (merged.start <= offset && offset < merged.end) return merged;
    index = merged.next;
  }
  return undefined;
};

/**
 * Moves a cut out of a protected span. A cut inside an inline code span leaves
 * one backtick on each side of the seam, and each half then reads as prose, so a
 * filler rule inside the span deletes words the speaker dictated exactly. The
 * cut moves to the start of the span, or past its end when the span opened at or
 * before the chunk start, which is the only case where a span can be longer than
 * the window.
 *
 * Overlapping spans are read as the one interval they cover, because a cut moved
 * to the start of the later span would otherwise land inside the earlier one and
 * split it anyway.
 */
const keepCutOutsideSpans = (
  cut: number,
  start: number,
  spans: ReadonlyArray<{ start: number; end: number }>,
): number => {
  let index = 0;
  while (index < spans.length) {
    const merged = mergeSpansFrom(spans, index);
    if (merged.start < cut && cut < merged.end) {
      return merged.start > start ? merged.start : Math.max(merged.end, cut);
    }
    index = merged.next;
  }
  return cut;
};

/**
 * Whether the text at `end` opens a sentence, which the next chunk has to know.
 *
 * `findChunkCut` has two returns and they point at different things. A cut past
 * a whitespace run leaves the next chunk's first letter at `end`, so a
 * non-space means a sentence start. A cut that returns the separator itself
 * points at a space, and the mark before it decides. Reading a space as always
 * mid-sentence left an opener behind at the seam, so the same words came back
 * as "Alpha. so I went home." under the cap and "alpha alpha alpha. So I went
 * home." over it. The mark is read past any closers, because a cut that keeps
 * `<link>.)` together ends on `)` and the terminator before it still decides.
 */
const opensSentenceAt = (text: string, end: number): boolean => {
  if (end >= text.length) return false;
  if (!isSpace(text[end] ?? "")) return true;
  let mark = end - 1;
  // The walk stops at the first terminator rather than stepping over it, because
  // the set of closing marks includes the terminators themselves: `…)` used to
  // walk past both the bracket and the full stop, land on the link's last
  // letter, and report a continuation at the seam.
  while (
    mark >= 0 &&
    CLOSING_MARKS.has(text.charAt(mark)) &&
    !SENTENCE_TERMINATORS.has(text.charAt(mark))
  ) {
    mark -= 1;
  }
  return mark >= 0 && SENTENCE_TERMINATORS.has(text.charAt(mark));
};

/**
 * Where the chunk starting at `start` ends. A protected span that opens at the
 * chunk start and runs past the window is one token with no place to cut, so it
 * is emitted whole and kept opaque; moving the cut to its end instead would
 * hand a transform a chunk over the cap, which it refuses.
 */
const nextChunkEnd = (
  text: string,
  start: number,
  windowEnd: number,
  spans: ReadonlyArray<{ start: number; end: number }>,
  maxChars = MAX_INPUT_CHARS,
): ChunkCut & { indivisible: boolean } => {
  // Overlapping spans are read as one interval, and the merged interval is
  // what can run past the cap: three short dictionary terms can chain into
  // 17,000 characters, and a cut moved past that interval would hand a
  // transform a chunk it refuses.
  const spanning = mergedSpanCovering(spans, start);
  if (spanning && spanning.end - start > maxChars) {
    // A mark that closes the token ("…<link>.") belongs to it. Left to the next
    // chunk, the join would put a space in front of the mark.
    let end = spanning.end;
    // The closing marks belong to this token, but a range that opens right after
    // it starts with one, and stepping over that would start the next chunk
    // inside it.
    let nextStart = text.length;
    for (const span of spans) {
      if (span.start >= spanning.end) {
        nextStart = span.start;
        break;
      }
    }
    while (end < nextStart && CLOSING_MARKS.has(text.charAt(end))) end += 1;
    return {
      end,
      indivisible: true,
      opensSentence: opensSentenceAt(text, end),
    };
  }
  const cut = findChunkCutDetailed(text, start, windowEnd);
  // `findChunkCut` returns an index above `start` for any window wider than one
  // character, but a cut that fails to advance would spin forever, so the
  // window end is the floor.
  const end = keepCutOutsideSpans(
    cut.end > start ? cut.end : windowEnd,
    start,
    spans,
  );
  // A cut moved out of a protected span no longer sits on the approved
  // boundary, so the next chunk cannot be treated as opening a sentence.
  return {
    end,
    indivisible: false,
    opensSentence: cut.opensSentence && end === cut.end,
  };
};

/**
 * Splits a dictation into chunks of at most `MAX_INPUT_CHARS`, each ending on a
 * boundary `findChunkCut` approves, so every transform can run over the whole
 * utterance instead of over a prefix of it.
 *
 * Input that already fits comes back as a single chunk unchanged, so a typical
 * dictation takes exactly the path it always did and nothing about its output
 * changes. Nothing is dropped and nothing is re-ordered: the chunks concatenate
 * back to the input.
 *
 * `startsSentence` is the part that is not just bookkeeping. A chunk cut on a sentence
 * boundary opens a sentence, and one cut at whitespace opens the middle of one -- and
 * the transforms cannot tell the two apart on their own, because each of them TRIMS its
 * chunk before running the `^`-anchored opener removals. Measured on a dictation with
 * no terminator in the window: `so I went home` at the seam came back as `I went home`
 * under four tones, because the whitespace fallback returns the index OF a space and the
 * trim removed the one character that had marked the chunk as mid-sentence.
 */
export const splitIntoChunks = (
  text: string,
  protectedSpans: ReadonlyArray<{ start: number; end: number }> = [],
  maxChars = MAX_INPUT_CHARS,
): Chunk[] => {
  if (text.length <= maxChars) {
    return [{ text, start: 0, startsSentence: true }];
  }

  const chunks: Chunk[] = [];
  let start = 0;
  // Only the first chunk is known to open a sentence; a later one opens one only if the
  // cut that produced it was a sentence boundary.
  let startsSentence = true;
  while (start < text.length) {
    if (text.length - start <= maxChars) {
      chunks.push({ text: text.slice(start), start, startsSentence });
      break;
    }
    const { end, indivisible, opensSentence } = nextChunkEnd(
      text,
      start,
      start + maxChars,
      protectedSpans,
      maxChars,
    );
    chunks.push({
      text: text.slice(start, end),
      start,
      startsSentence,
      indivisible,
    });
    startsSentence = opensSentence;
    start = end;
  }

  return chunks.filter((chunk) => chunk.text.length > 0);
};

/**
 * The one place that decides whether fast styling dropped characters, so a
 * caller reporting the loss to the user can never drift from what was applied.
 *
 * It reports nothing, for any input. It used to count the tail that
 * `truncateGuard` sliced off, which is exactly the loss it was describing: a
 * long dictation was styled up to the cap, the rest was thrown away, and the
 * user learned about it from a warning raised after the text had already been
 * delivered without it. A dictation over the cap is now styled in full over as
 * many chunks as it takes, so there is no dropped text to count.
 *
 * Kept rather than deleted because it is the only channel the pipeline has for
 * "fast styling lost text", and because a non-null result must stay impossible:
 * the cap is a chunk size now, so nothing can fall off the end. Tests pin both
 * halves of that — this returns null, and the tail of an over-cap dictation
 * survives into the styled output.
 */
export const measureFastStyleTruncation = (
  _raw: string,
): { keptChars: number; droppedChars: number } | null => null;

export const FILLER_RE = /\b(?:u[hm]+|er+|ah+|h?mm+)\b[,\t ]*/giu;

// Conservative: only clear multi-word fillers that cannot be content. "like",
// "basically", "literally", "so", "well" and "actually" must not be deleted
// unconditionally ("I like ice cream", "literally impossible").
// "you know" is a discourse filler only when the speaker commas it off or opens
// with it. "I know you know the answer" is two ordinary verbs, and dropping the
// inner one silently rewrites the statement. "I mean" is the same case: "the
// mean of the data, I mean it statistically" is ordinary English.
// A full stop is not an anchor. "It works. You know it works." uses "you know"
// as the subject of the second sentence, so anchoring there consumed the
// subject and welded the two sentences together. Start-of-text and a preceding
// comma are the only anchors that cannot delete a subject.
// The phrase must also be comma-delimited on the right, or end the transcript.
// "You know it works." and "He said, you know it works." use "you know" as the
// subject of a clause, and "You know what I mean." is a filler whose tail is a
// real clause, so the words after the phrase are what separate the two.
// End-of-text or a full stop keeps the trailing marker: "I know the answer is
// out there, you know" and "I know the answer, you know." are both fillers, and
// nothing follows them to disagree.
// The tail accepts sentence-final punctuation as well as a comma or the end of
// the text, because "I know the answer, you know." ends the sentence there just
// as "..., you know" does. Only punctuation that closes the phrase counts: the
// word after the marker still has to be nothing, a comma, or end of text, so
// "He said, you know it works." keeps its "you know" as the subject.
//
// The two anchors cannot share a tail. Mid-text one requires a preceding comma,
// so a full stop after the marker proves the marker was mid-clause. At `^` there
// is no preceding comma to require, and accepting `[.!?]+` there deleted a whole
// opening sentence: "You know. It works." styled to "It works.", which is the
// silent data loss this module ranks above a mispunctuated sentence. A full stop
// immediately after a LEADING marker means the marker was its own sentence and
// the words after it began a new one, so `^` accepts only a comma or the end of
// the text -- the two shapes that really do make it a discourse marker.
// The two anchors are two patterns, which is what the argument above asks for. One
// alternation carrying both had a single tail that could not be right for either anchor, and
// splitting them is also what brought the pair under the complexity budget the analyzer
// reports against a single regex here.
//
// Equivalent output, but only in one order -- see the call site. The equivalence was first
// measured over 180 probes that placed ONE marker at a time, which passed in either order
// and was not enough: two markers in one string is the axis that decides it, and it is
// pinned by a test.
export const EXTRA_FILLER_LEADING_RE = /^you know\b[ \t]*(?:,[ \t]*|$)/gi;
export const EXTRA_FILLER_MID_RE =
  /,[ \t]*you know\b[ \t]*(?:,[ \t]*|[.!?]+|$)/gi;
// One list, two patterns. `EXTRA_FILLER_COMMA_LEADING_RE` matches a comma-filled
// connective that OPENED the text, and `EXTRA_FILLER_COMMA_MID_RE` one that sat inside a
// clause; together they are the whole of what the single pattern used to do, and they are
// kept apart because only the first is wrong on a chunk that merely continues a sentence.
// The marker list is written once so the two cannot drift apart.
const EXTRA_FILLER_COMMA_MARKERS = "I mean|so|well";
export const EXTRA_FILLER_COMMA_LEADING_RE = new RegExp(
  String.raw`^(?:${EXTRA_FILLER_COMMA_MARKERS})[ \t]*,[ \t]*`,
  "gi",
);
export const EXTRA_FILLER_COMMA_MID_RE = new RegExp(
  String.raw`[ \t](?:${EXTRA_FILLER_COMMA_MARKERS})[ \t]*,[ \t]*`,
  "gi",
);
export const SO_WELL_LEADING_RE = /^(?:so|well|yeah|okay|ok)\b[,\t ]*/i;

/**
 * One run of the same word, from its first copy to its last.
 *
 * The `+` is what makes a single pass enough. A pair-only pattern consumes
 * matches left to right without overlap, so it halves a run and leaves the rest
 * for another pass. Group 1 is the word itself, so a replacement can keep it or
 * leave the whole run alone.
 */
export const REPEATED_WORD_RE = /\b(\w+)(?:[^\S\n]+\1\b)+/gi;

/**
 * Doublings English needs. "we had had enough" is past perfect and "the fact
 * that that happened" is a relative clause, so neither is a false start.
 */
const GRAMMATICAL_DOUBLINGS: ReadonlySet<string> = new Set(["had", "that"]);

/** A repeat the speaker meant, which the stutter rules leave alone. */
export const isGrammaticalDoubling = (word: string): boolean =>
  GRAMMATICAL_DOUBLINGS.has(word.toLowerCase());

/** Collapses a run of the same word to one, in a single pass. */
export const collapseRepeatedWords = (text: string): string =>
  text.replace(REPEATED_WORD_RE, (match, word: string) =>
    isSpokenNumberWord(word) || isGrammaticalDoubling(word) ? match : word,
  );

// Self-correction: "X, actually, Y" -> keep Y. Limit to 60 chars of lead-in to
// avoid backtracking. Every marker must be comma-delimited on both sides, so
// ordinary "no" ("I told him no, then we left") and ordinary "I mean" ("the
// mean of the data, I mean it statistically") are left alone.
export const SELF_CORRECTION_PRECISE_RE =
  /[^.!?,;:]{1,60},\s*(?:actually,|no,|I mean,|or rather,)\s*/gi;

const SELF_CORRECTION_PRECISE_MARKERS: readonly string[] = [
  "actually,",
  "no,",
  "i mean,",
  "or rather,",
];

/** Prepositions whose object is replaced whole when it spans several words. */
const SELF_CORRECTION_PREPOSITIONS: ReadonlySet<string> = new Set([
  "to",
  "by",
  "at",
  "on",
  "in",
  "for",
  "from",
  "with",
  "near",
  "into",
  "onto",
]);

/**
 * The head cut back to a preposition when the replaced value is a multi-word
 * object. "send the package to san francisco, no, boston" replaces the city, so
 * the preposition and both of its words stay out of the result.
 *
 * The search stops at the nearest preposition. In "send it to bob on monday, no,
 * tuesday" the corrected value is "monday", so the cut belongs at "on" and not at
 * the earlier "to", which would delete the recipient as well.
 */
const SELF_CORRECTION_TIMES: ReadonlySet<string> = new Set([
  "today",
  "tomorrow",
  "tonight",
  "yesterday",
  "now",
  "later",
  "soon",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);

const cutBackToPreposition = (
  words: readonly string[],
  correction: string,
): string[] | null => {
  // A time replaces the time in the lead, not the object of the preposition
  // before it: "I went to the store yesterday, no, today" keeps the store, and
  // only "yesterday" goes. Cutting back to "to" produced "I went to today".
  if (
    SELF_CORRECTION_TIMES.has(correction.toLowerCase().split(/\s+/)[0] ?? "")
  ) {
    return null;
  }
  for (let index = words.length - 1; index >= 0; index -= 1) {
    if (!SELF_CORRECTION_PREPOSITIONS.has((words[index] ?? "").toLowerCase())) {
      continue;
    }
    return words.length - index - 1 >= 2 ? words.slice(0, index + 1) : null;
  }
  return null;
};

/**
 * Prepositional phrases that describe the noun before them ("the person in
 * charge") instead of naming a new object. The determiner in front of one of
 * these opens the phrase the speaker replaced, so the cut may cross it.
 */
const SELF_CORRECTION_POSTMODIFIERS: ReadonlySet<string> = new Set([
  "in charge",
  "in fact",
  "in general",
  "in particular",
  "in question",
  "at large",
  "at least",
  "at hand",
  "on hand",
  "on time",
]);

/**
 * A postmodifier only counts when it ends the lead. "in General
 * Correspondence" is a name that continues past the pair, and "in Charge" is a
 * role that ends there.
 */
const endsLeadWithPostmodifier = (
  words: readonly string[],
  index: number,
): boolean => {
  if (index + 1 !== words.length - 1) return false;
  const tail = `${words[index] ?? ""} ${words[index + 1] ?? ""}`.toLowerCase();
  return SELF_CORRECTION_POSTMODIFIERS.has(tail);
};

/**
 * A replacement that opens with a determiner ("a blue one") names a phrase of
 * its own, so the phrase it replaces is the last determiner phrase in the lead,
 * not just its final word. The scan stops at a preposition that introduces the
 * replaced object: in "send the report to Bob" the determiner before "report"
 * belongs to the request, and cutting there would delete it.
 */
const cutBackToDeterminer = (
  words: readonly string[],
  correction: string,
): string[] | null => {
  const first = correction.toLowerCase().split(/\s+/)[0] ?? "";
  if (!SELF_CORRECTION_DETERMINERS.has(first)) return null;
  for (let index = words.length - 1; index >= 0; index -= 1) {
    const word = (words[index] ?? "").toLowerCase();
    if (SELF_CORRECTION_DETERMINERS.has(word)) return words.slice(0, index);
    if (
      SELF_CORRECTION_PREPOSITIONS.has(word) &&
      !endsLeadWithPostmodifier(words, index)
    ) {
      return null;
    }
  }
  return null;
};

/** Words that belong to the phrase a correction replaces, not to the request. */
const SELF_CORRECTION_DETERMINERS: ReadonlySet<string> = new Set([
  "the",
  "a",
  "an",
  "this",
  "that",
  "these",
  "those",
  "my",
  "your",
  "his",
  "her",
  "its",
  "our",
  "their",
]);

/** The whitespace a match begins with, kept so two sentences stay apart. */
const leadingWhitespace = (text: string): string =>
  /^\s*/u.exec(text)?.[0] ?? "";

/**
 * What is left of a precise self-correction once the abandoned phrase and the
 * marker are gone.
 *
 * "Please send the report by Friday, no, Thursday" replaces one phrase, so the
 * request before it stays. "It broke, I mean, it broke loudly" repeats the
 * clause, so the clause goes and the correction stands alone. Deleting the
 * whole lead-in, as a single rule did, lost the request in the first shape.
 */
export const selfCorrectionHead = (
  window: string,
  start: number,
  whole: string,
): string => {
  const lower = window.toLowerCase();
  const markerStart = SELF_CORRECTION_PRECISE_MARKERS.reduce(
    (latest, marker) => Math.max(latest, lower.lastIndexOf(marker)),
    -1,
  );
  const lead = window
    .slice(0, markerStart === -1 ? window.length : markerStart)
    .replace(/,\s*$/, "");
  const sentenceStart =
    Math.max(
      whole.lastIndexOf(".", start - 1),
      whole.lastIndexOf("!", start - 1),
      whole.lastIndexOf("?", start - 1),
    ) + 1;
  const clause = whole.slice(sentenceStart, start + lead.length).trim();
  const correction = whole.slice(start + window.length).trimStart();
  // "I like tea, actually, and coffee" is a parenthetical, not a correction:
  // a conjunction after the marker continues the clause instead of replacing it.
  if (/^(?:and|but|or)\b/iu.test(correction)) return window;
  // A marker with nothing after it is the speaker trailing off. Dropping the
  // word in front of it turned "send the report, actually," into "send the".
  // A trailing comma or stop after the marker is the same shape, so anything
  // that is only punctuation counts as nothing.
  if (/^[\p{P}\p{S}\s]*$/u.test(correction)) return window;
  const clauseWords = clause.toLowerCase().split(/\s+/);
  const correctionWords = correction.toLowerCase().split(/\s+/);
  if (
    clauseWords[0] &&
    correctionWords.length > 1 &&
    correctionWords[0] === clauseWords[0]
  ) {
    // The repeated clause is the whole lead-in, so the match began with the
    // separator in front of it. Dropping that separator joined "We shipped."
    // to the correction that replaced the next sentence.
    return leadingWhitespace(window);
  }
  const words = lead.trimEnd().split(/\s+/);
  const head =
    cutBackToDeterminer(words, correction) ??
    cutBackToPreposition(words, correction) ??
    words.slice(0, Math.max(0, words.length - 1));
  if (head.length > 0) return `${head.join(" ")} `;
  // The abandoned clause was the whole lead-in after a sentence, so the match
  // began with the separator in front of it. Dropping that separator joined
  // "We shipped." to the correction that replaced the next sentence.
  return leadingWhitespace(window);
};

const CONTRACTION_MAP: Record<string, string> = {
  "don't": "do not",
  "doesn't": "does not",
  "didn't": "did not",
  "can't": "cannot",
  "won't": "will not",
  "wouldn't": "would not",
  "shouldn't": "should not",
  "couldn't": "could not",
  "isn't": "is not",
  "aren't": "are not",
  "wasn't": "was not",
  "weren't": "were not",
  "haven't": "have not",
  "hasn't": "has not",
  "hadn't": "had not",
  "I'm": "I am",
  "you're": "you are",
  "we're": "we are",
  "they're": "they are",
  "I've": "I have",
  "you've": "you have",
  "we've": "we have",
  "they've": "they have",
  "I'll": "I will",
  "you'll": "you will",
  "we'll": "we will",
  "they'll": "they will",
  "let's": "let us",
};

// `contraction.replace("'", "'?")` makes the APOSTROPHE optional, so the pattern
// for `we're` also matched `were`, `it's` matched `its`, and so on. Formal mode
// rewrote ordinary sentences accordingly: "we were ready" came back as "we we are
// ready", "the dog wagged its tail" as "the dog wagged it is tail".
//
// Making the apostrophe optional is right for most entries, because their bare forms
// are not words and tolerating them is what catches speech-to-text output like
// "dont stop". It is wrong for the entries below, whose bare form IS a word, so for those
// the apostrophe is required. Both directions are deliberate: failing to expand a typo
// costs something that still reads correctly, whereas matching a bare word rewrites a
// sentence the speaker did not say.
//
// This set arbitrates one thing only: whether the apostrophe must be there. It cannot
// pick between two readings of an apostrophised form, so the entries whose two
// readings differ are not in the map at all rather than being resolved here. Those are
// the four `'d` entries and the four ambiguous `'s` ones -- `it's`, `there's`, `what's`,
// `who's` -- because `'d` is *would* or *had* and those `'s` are *is* or *has*.
//
// Naming them as "the `'d` family and the `'s` family" was wrong and read as though no
// `'s` form survived, which a grep contradicts: `let's` is still in the map at :289,
// because it has exactly one reading. It is the bare `lets` that collides, and that is
// what its entry in this set below is for.
//
// The `?` sits between the stem and the final letter, not after the whole word, so
// `can't` compiles to `\bcan'?t\b` and never matched a bare `can`. That is why `can't`
// is absent from this list despite `can` being a word.
// Only membership is ever tested, and the bare form is already written in each
// entry's comment, so this is a set rather than a map whose values nothing reads.
const BARE_STEMS_THAT_ARE_WORDS = new Set([
  "I'll", // "he is ill" became "he is I will"
  "let's", // "he lets go" became "he let us go"
  "we'll", // "as well as that" became "as we will as that"
  "we're", // "we were ready" became "we we are ready"
  "won't", // "he was wont to nod" became "he was will not to nod"
]);

export const CONTRACTION_RES: Array<[RegExp, string]> = Object.entries(
  CONTRACTION_MAP,
).map(([contraction, expansion]) => {
  const pattern = BARE_STEMS_THAT_ARE_WORDS.has(contraction)
    ? contraction
    : contraction.replace("'", "'?");
  return [new RegExp(String.raw`\b${pattern}\b`, "gi"), expansion];
});

// Conservative hedging: only clear meta-commentary, not words that change
// meaning like "rather" in "I would rather not go" or "maybe" as content.
export const HEDGING_RE =
  /\b(?:I think|I guess|in my opinion|sort of|kind of)\b\s+(?!(?:about|of|so)\b)(\S)/gi;

export const REDUNDANT_PHRASES: Array<[RegExp, string]> = [
  [/\bin order to\b/gi, "to"],
  [/\bdue to the fact that\b/gi, "because"],
  [/\bat this point in time\b/gi, "now"],
  [/\bfor the purpose of\b/gi, "for"],
];

export const capitalizeFirst = (s: string): string => {
  if (s.length === 0) return s;
  const first = String.fromCodePoint(s.codePointAt(0) ?? 0);
  return first.toUpperCase() + s.slice(first.length);
};

/**
 * Deletes a phrase and repairs the capital that went with it. The pattern must
 * consume the first character of the following word into a capture group.
 *
 * When the phrase opened a sentence, that character is left lowercase by the
 * deletion and has to be put back, otherwise the transform emits "it is fine."
 * mid-paragraph. A phrase removed from the middle of a clause keeps the
 * following word as the speaker said it, so only a sentence-initial removal is
 * repaired.
 */
const deleteLeadingPhrase = (text: string, phrase: RegExp): string =>
  text.replace(
    phrase,
    (_match: string, after: string, offset: number, whole: string) => {
      const before = whole.slice(0, offset);
      const opensSentence = before.length === 0 || /[.!?]\s+$/.test(before);
      return opensSentence ? capitalizeFirst(after) : after;
    },
  );

/**
 * `isFinal` is false for a chunk that continues into the next one, and the
 * distinction matters because the caller rejoins chunks without consulting a
 * terminator between them. Appending a stop to a chunk that ends mid-sentence invents
 * a sentence break the speaker did not make: a 26,399-character dictation with no
 * terminator came back with a full stop at the seam, and the following chunk was
 * capitalized as though a new sentence began there.
 */
export const ensureSentencePunctuation = (
  sentence: string,
  isFinal = true,
): string => {
  const trimmed = sentence.trim();
  if (!trimmed) return "";
  // A mark inside the closing quote or bracket still ends the sentences it
  // belongs to, so `He asked "is it ready?"` already carries one and must not
  // gain a full stop after the quote. The fast splitter steps over the closers
  // the same way.
  if (ENDS_SENTENCE_RE.test(withoutSentenceClosers(trimmed))) return trimmed;
  // A list item is a fragment, so it keeps the shape the speaker dictated.
  const lastLine = trimmed.slice(trimmed.lastIndexOf("\n") + 1).trim();
  if (/^(?:[-*•]|\d+\.)\s+/u.test(lastLine)) return trimmed;
  if (!isFinal) return trimmed;
  // A dictation that ends on a dictated ", " or ";" has no sentence end yet,
  // and appending a full stop after it produced "Tuesday,.". The mark that is
  // already there is the one to replace.
  return `${trimmed.replace(/[,;:]$/u, "")}.`;
};

type SentenceRange = { start: number; end: number };

/**
 * Sentence ranges into `text` itself. A caller that holds spans into the same
 * string needs the real offsets, so this keeps them instead of returning
 * rewritten sentences.
 */
const splitIntoSentenceRanges = (
  text: string,
  protectedSpans?: ReadonlyArray<ProtectedSpan>,
): SentenceRange[] => {
  const body = text.trim();
  if (!body) return [];
  const leading = text.length - text.trimStart().length;
  if (!CONTAINS_TERMINATOR_RE.test(body)) {
    return [{ start: leading, end: leading + body.length }];
  }
  // A prepared caller holds the protected spans, and a term that carries a
  // period is not a sentence end. They index `text`, so the trim moves them.
  // The kinds travel with each span, because a quoted mark and a dictionary
  // term's own dot answer the splitter's question differently.
  const spans: ProtectedSpan[] =
    protectedSpans === undefined
      ? findProtectedSpans(body)
      : protectedSpans.map(({ start, end, kinds }) => ({
          start: start - leading,
          end: end - leading,
          kinds,
        }));
  const cuts: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (const match of body.matchAll(SENTENCE_SPLIT_RE)) {
    // The mark is the terminator itself. A quoted one counts only when the
    // quote closes on it and a capital follows, and a mark inside code or a URL
    // never counts, so the splitter asks the same question the sentence spans
    // do.
    if (
      !endsSentenceAt(body, match.index, spans, {
        requireCapitalAfter: true,
      })
    ) {
      continue;
    }
    // The closers belong to the sentence their mark ended, so the slice stops
    // after them and before the space that follows.
    const space = match.groups?.space.length ?? 1;
    cuts.push({ start, end: match.index + match[0].length - space });
    start = match.index + match[0].length;
  }
  cuts.push({ start, end: body.length });
  return cuts
    .map(({ start: from, end: to }) => {
      const slice = body.slice(from, to);
      const lead = slice.length - slice.trimStart().length;
      const trimmed = slice.trim();
      if (!trimmed) return null;
      const at = leading + from + lead;
      return { start: at, end: at + trimmed.length };
    })
    .filter((range): range is SentenceRange => range !== null);
};

/**
 * One sentence with the one property a caller cannot recover from the string:
 * whether its last character belongs to a protected span. A dictionary term
 * saved as "Acme Inc." ends the sentence on its own dot, and the notes pass
 * drops a sentence-final stop, so without this it rewrote the term.
 */
type ProtectedSentence = { text: string; endsInSpan: boolean };

const splitIntoProtectedSentences = (
  text: string,
  protectedRanges?: ReadonlyArray<ProtectedSpan>,
): ProtectedSentence[] =>
  splitIntoSentenceRanges(text, protectedRanges).map(({ start, end }) => {
    const slice = text.slice(start, end);
    const spans: ProtectedSpan[] =
      protectedRanges === undefined
        ? findProtectedSpans(slice)
        : protectedRanges
            .map((span) => ({
              start: Math.max(span.start - start, 0),
              end: Math.min(span.end - start, slice.length),
              kinds: span.kinds,
            }))
            .filter((span) => span.end > span.start);
    return {
      text: collapseWhitespaceOutsideSpans(slice, 0, spans, /\s+/gu),
      endsInSpan: spans.some(
        (span) => slice.length - 1 >= span.start && slice.length - 1 < span.end,
      ),
    };
  });

const splitIntoSentences = (
  text: string,
  protectedRanges?: ReadonlyArray<ProtectedSpan>,
): string[] =>
  splitIntoProtectedSentences(text, protectedRanges).map(
    (sentence) => sentence.text,
  );

/**
 * Sentence count under the same definition the transforms split on: a text
 * with no sentence terminator is one sentence, not zero. Callers that decide
 * whether input is short enough for the local path use this rather than a
 * second, drifting definition of a sentence.
 */
export const countFastStyleSentences = (text: string): number =>
  splitIntoSentences(text).length;

const removeFillerWords = (
  text: string,
  aggressive = false,
  startsSentence = true,
): string => {
  let out = text.replace(FILLER_RE, "");
  if (aggressive) {
    // LEADING first, then MID, and the order is load-bearing. The mid pattern is not
    // anchored, so running it first can consume a `, you know<tail>` that sits inside the
    // span the leading anchor owns, and the leading pass then fires again on the text the
    // mid pass rewrote -- removing two markers where the single alternation removed one,
    // and swallowing the sentence's closing punctuation on the way. `you know, you know?`
    // came back as one space instead of ` you know?`, and `you know, you know? Did you?`
    // came back as `you know  Did you?` -- the punctuation and the second marker's tail
    // gone. Through the module both of those style to an EMPTY string, which is the
    // outcome this module's own comments rank above a mispunctuated sentence.
    //
    // Leading first cannot do that. It matches at index 0 at most once -- `^` without the
    // `m` flag cannot re-match past `lastIndex` -- so it consumes some span [0, k) and
    // leaves the rest of the string alone. The mid pass then scans from new-index 1, which
    // is original-index k: exactly where the single alternation resumes, because it too
    // resumes past its first match. And the leading pass cannot create a mid match of its
    // own, because it replaced its span with a single space where mid requires a comma.
    out = out
      .replace(EXTRA_FILLER_LEADING_RE, " ")
      .replace(EXTRA_FILLER_MID_RE, " ");
    // `EXTRA_FILLER_COMMA_RE` is `(?:^|\s)(?:I mean|so|well)\s*,\s*`, so it has an
    // anchored alternative as well as a mid-clause one, and both DELETE. Only the anchored
    // alternative is what a false sentence start feeds, so only that one is gated: the
    // `^` branch is replaced out of the pattern rather than skipped, because skipping the
    // whole replace would also stop the `\s` branch from firing mid-clause, which is
    // separate existing behaviour this does not change.
    //
    // So a chunk that continues a sentence keeps `so,` and `I mean,`; a chunk that opens
    // one still loses them, and a mid-clause one still loses them as it always did.
    out = out.replace(EXTRA_FILLER_COMMA_MID_RE, " ");
    if (startsSentence) out = out.replace(EXTRA_FILLER_COMMA_LEADING_RE, " ");
  }
  // This is the legacy fallback, and it has no profile to read, so it collapses
  // a repeat unconditionally. The engine owns the same repair for the path that
  // has a profile, including the chunk seam; this path does not repair a seam,
  // because a run longer than a chunk here is one word per chunk.
  out = mapOutsideRanges(out, findProtectedSpans(out), collapseRepeatedWords);
  out = collapseWhitespace(out);
  // Only on a chunk that really does open a sentence. `SO_WELL_LEADING_RE` is anchored
  // to `^` and it DELETES, so on a chunk cut at whitespace it would take a connective the
  // speaker used mid-sentence. `startsSentence` is what distinguishes the two, and it
  // cannot be recovered from the text: every transform trims its chunk first, which is
  // what removed the leading space that had marked the seam.
  if (startsSentence) out = out.replace(SO_WELL_LEADING_RE, "");
  return out;
};

// Self-correction markers that do not need the comma the precise pattern
// requires. "make that" and "wait no" are part of the shape of the sentence, and
// so is the corrected value itself: only the single token before the marker is
// dropped, which is what keeps "send the report by friday no wait thursday" as
// "send the report by thursday" instead of losing the request with the date.
const SELF_CORRECTION_MARKER_SOURCE =
  "no wait make that|no wait|wait no|make that|or rather|sorry i meant|i meant";

export const SELF_CORRECTION_UNPUNCTUATED_RE = new RegExp(
  // The lead starts a token. Without that assertion the engine retries the
  // pattern at every character of a long token it already scanned, because a
  // match could begin mid-token, which is quadratic on a run like ".........".
  // A lead that begins mid-token was never a whole word anyway, so no accepted
  // correction changes.
  String.raw`(?<!\S)(\S+)(\s+(?:${SELF_CORRECTION_MARKER_SOURCE})\s*,?\s+)(\S+)`,
  "gi",
);

// The last word of every marker phrase. The pattern matches a marker from the
// token in front of it, so a marker at the start of the text can hand its own
// word in as the lead: "no wait make that thursday" put "wait" in front of
// "make that" and the token before it was deleted, turning the dictation into
// "No Thursday." A lead that is itself part of a marker is not a value being
// corrected.
const SELF_CORRECTION_MARKER_TAILS: ReadonlySet<string> = new Set(
  SELF_CORRECTION_MARKER_SOURCE.split("|").map(
    (marker) => marker.split(" ").pop() ?? "",
  ),
);

// A token that makes the phrase in front of the marker an ordinary English
// phrase rather than a value being corrected: "there is no wait at the clinic".
const SELF_CORRECTION_LEAD_STOPLIST = new Set([
  "is",
  "was",
  "are",
  "were",
  "be",
  "been",
  "being",
  "there",
  "the",
  "a",
  "an",
  "and",
  "but",
  "or",
  "with",
  "without",
  "of",
  "for",
  "in",
  "on",
  "at",
  "no",
  "not",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "can",
  "could",
  "should",
  "must",
  "may",
  "might",
  "to",
  "from",
  "so",
  "then",
  "if",
  "when",
  "while",
  "after",
  "before",
]);

/**
 * The word inside a token, for comparing a lead against the stoplists.
 *
 * A possessive or contraction is compared as the word it wraps, so "there's no
 * wait at the clinic" reads as "there" and is recognised as ordinary grammar.
 */
const selfCorrectionWord = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z'\u2019]/gu, "")
    .replace(/(?:n['\u2019]t|['\u2019]s)$/u, "");

const isNumberValue = (text: string): boolean =>
  /^\d+$/u.test(text.trim()) || isSpokenNumberWord(text);

/**
 * A value with the sentence mark a speaker ended on. "order 2 make that 3."
 * restates the quantity; the stop belongs to the sentence, not to the number.
 */
const withoutTerminalSentenceMark = (text: string): string => {
  let end = text.length;
  while (end > 0 && ".!?".includes(text[end - 1])) end -= 1;
  return text.slice(0, end);
};

/**
 * Whether a spoken self-correction should drop the word in front of its marker.
 *
 * False when the marker is preceded by grammar rather than a value ("there is
 * no wait at the clinic"), when the lead is itself part of a marker phrase ("no
 * wait make that thursday" handed in "wait"), or when an infinitive follows the
 * marker ("sorry i meant to call you" is an apology, not a correction).
 */
export const isSelfCorrection = (
  lead: string,
  after: string,
  marker = "",
): boolean => {
  const cleanedLead = selfCorrectionWord(lead);
  // "order 2 make that 3" is the same restatement as "order two make that
  // three", but the word-only read of a digit is empty, so the guard below
  // rejected it before the numeric test could accept it.
  if (
    (!cleanedLead && !isNumberValue(lead)) ||
    SELF_CORRECTION_LEAD_STOPLIST.has(cleanedLead)
  ) {
    return false;
  }
  if (SELF_CORRECTION_MARKER_TAILS.has(cleanedLead)) return false;
  // "make that" is also ordinary English ("the app will make that change"), so
  // without a comma it only corrects a value: a number the speaker restated.
  // The replacement has to be a value too, because "in step 2 make that field
  // optional" is an instruction whose object happens to follow the marker, and
  // reading it as a correction deleted "2 make that".
  if (marker.trim().toLowerCase() === "make that") {
    if (!isNumberValue(lead)) return false;
    const value = withoutTerminalSentenceMark(
      after.trim().split(/\s+/u)[0] ?? "",
    );
    if (!isNumberValue(value)) return false;
  }
  return selfCorrectionWord(after) !== "to";
};

const fixSelfCorrections = (text: string): string => {
  if (text.length > SELF_CORRECTION_MAX_CHARS) return text;
  let out = text;
  try {
    out = out.replace(
      SELF_CORRECTION_UNPUNCTUATED_RE,
      (
        match,
        lead: string,
        marker: string,
        after: string,
        offset: number,
        whole: string,
      ) => {
        if (!isSelfCorrection(lead, after, marker)) return match;
        // The deleted span may have opened a sentence, in which case the word
        // that follows it needs the capital back.
        const before = whole.slice(0, offset);
        const opensSentence = before.length === 0 || /[.!?]\s+$/.test(before);
        return opensSentence ? capitalizeFirst(after) : after;
      },
    );
    out = out.replace(
      SELF_CORRECTION_PRECISE_RE,
      (match: string, offset: number, whole: string) =>
        selfCorrectionHead(match, offset, whole),
    );
  } catch {
    return text;
  }
  return collapseWhitespace(out);
};

const SYMBOL_MAP: Array<[RegExp, string]> = [
  [/\bhashtag\b\s*/gi, "#"],
  [/\bat sign\b\s*/gi, "@"],
  [/\bnew line\b/gi, "\n"],
  [/\bnew paragraph\b/gi, "\n\n"],
];

const applySymbolReplacements = (text: string): string => {
  let out = text;
  for (const [re, repl] of SYMBOL_MAP) {
    out = out.replace(re, repl);
  }
  return out;
};

const fixCapitalizationAndPunctuation = (
  text: string,
  isFinal = true,
): string => {
  const sentences = splitIntoSentences(text);
  if (sentences.length === 0) return text.trim();
  const isEnglishLike = /[a-zA-Z]/.test(text);
  if (!isEnglishLike) return text.trim();
  return sentences
    .map((s) => capitalizeFirst(ensureSentencePunctuation(s, isFinal)))
    .join(" ");
};

const groupSentencesIntoParagraphs = (
  sentences: readonly string[],
  sentencesPerPara: number,
): string => {
  if (sentences.length <= sentencesPerPara) return sentences.join(" ");
  const paras: string[] = [];
  for (let i = 0; i < sentences.length; i += sentencesPerPara) {
    paras.push(sentences.slice(i, i + sentencesPerPara).join(" "));
  }
  return paras.join("\n\n");
};

const breakIntoParagraphs = (
  text: string,
  sentencesPerPara = 3,
  protectedRanges?: ReadonlyArray<ProtectedSpan>,
): string =>
  groupSentencesIntoParagraphs(
    splitIntoSentences(text, protectedRanges),
    sentencesPerPara,
  );

const toPolished = (
  raw: string,
  isFinal = true,
  startsSentence = true,
  prepared = false,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  // `breakIntoParagraphs` re-joins sentences and moves every offset the
  // caller's spans describe, so the em-dash substitution runs against the raw
  // text first, outside those spans. The sentence splitter does not treat an
  // em dash as a terminator, so the result matches replacing afterwards.
  const protectedDashes = prepared && spans.length > 0;
  const source = protectedDashes
    ? mapOutsideRanges(raw, spans, (part) => part.replaceAll("—", "-"))
    : raw;
  return toPolishedBody(
    source,
    isFinal,
    startsSentence,
    prepared,
    protectedDashes,
    spans,
  );
};

const toPolishedBody = (
  raw: string,
  isFinal: boolean,
  startsSentence: boolean,
  prepared: boolean,
  dashDone: boolean,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  // A dictated paragraph break is the speaker's own structure, so it survives
  // the clean-up that flattens every other run of whitespace. Each block is
  // polished on its own and the blocks rejoin with the break intact. The
  // caller's spans index `raw`, so each block gets them rebased to its start.
  const parts: Array<{ text: string; start: number }> = [];
  let last = 0;
  for (const match of raw.matchAll(/\n{2,}/gu)) {
    parts.push({ text: raw.slice(last, match.index), start: last });
    last = match.index + match[0].length;
  }
  parts.push({ text: raw.slice(last), start: last });
  if (parts.length > 1) {
    return parts
      .map(({ text, start }) =>
        toPolishedBody(
          text,
          isFinal,
          startsSentence,
          prepared,
          dashDone,
          rebaseSpans(spans, start),
        ),
      )
      .filter(Boolean)
      .join("\n\n");
  }
  let text = prepared
    ? assertWithinChunkSize(raw).trim()
    : cleanDictation(raw, startsSentence);
  if (!text) return text;
  if (!prepared) text = fixCapitalizationAndPunctuation(text, isFinal);
  // The prepared trim above moves the spans the same way, so rebase them to
  // `text` before the sentence split collapses whitespace outside them.
  const localSpans =
    prepared && spans.length > 0
      ? rebaseSpans(spans, raw.length - raw.trimStart().length)
      : [];
  text = breakIntoParagraphs(text, 3, prepared ? localSpans : undefined);
  if (!dashDone) text = text.replaceAll("—", "-");
  return text;
};

const EMAIL_GREETING_RE = /^(?:hi|hello|hey|dear)\b/i;
const EMAIL_CLOSING_RE =
  /\b(?:thanks|thank you|best|regards|sincerely|cheers)\b/i;

/**
 * An opener or sign-off is only lifted out of the body when it is short. A
 * long opening sentence that merely starts with "Hi" is body, not a greeting.
 */
const isShortEnoughToLift = (
  sentence: string,
  maxWords: number,
  maxChars: number,
): boolean => {
  const trimmed = sentence.trim();
  // Both limits, not either. A four-word opener that runs to several hundred
  // characters is a body sentence, and a two-word line that runs long is a
  // subject line rather than a greeting: `||` let each through on the strength of
  // the limit it happened to satisfy, which is the opposite of a short-greeting
  // limit.
  return trimmed.split(/\s+/).length <= maxWords && trimmed.length <= maxChars;
};

/**
 * A greeting or sign-off is lifted only from the ends of the *dictation*, so
 * the caller passes whether this chunk is at the start and at the end of it.
 *
 * Unscoped, chunking an over-long dictation would lift a mid-dictation "Hi
 * team," on chunk four into a greeting for the whole email, and lift a
 * mid-dictation "Thanks." out of the middle of the body and move it to that
 * chunk's end. Both silently re-order sentences the speaker said in a
 * different order, which is the same class of defect as dropping them.
 */
const splitEmailSections = (
  sentences: string[],
  {
    liftGreeting,
    liftClosing,
  }: { liftGreeting: boolean; liftClosing: boolean },
): { greeting: string; body: string[]; closing: string } => {
  const body = [...sentences];
  let greeting = "";
  let closing = "";

  if (liftGreeting) {
    const first = body.at(0);
    if (
      first &&
      EMAIL_GREETING_RE.test(first) &&
      isShortEnoughToLift(first, 4, 20)
    ) {
      greeting = first;
      body.shift();
    }
  }

  if (liftClosing) {
    const last = body.at(-1);
    if (
      last &&
      EMAIL_CLOSING_RE.test(last) &&
      isShortEnoughToLift(last, 5, 25)
    ) {
      closing = last;
      body.pop();
    }
  }

  return { greeting, body, closing };
};

const joinEmailBlocks = (blocks: string[]): string =>
  blocks
    .filter(Boolean)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/**
 * Map spans that index `raw` onto `text` by the term each one holds. A repeated
 * term maps to its own occurrence, counted in `raw`, so an earlier unprotected
 * occurrence does not steal the range. Offsets that index `raw` cannot be
 * reused after normalization.
 */
const mapSpansToText = (
  raw: string,
  text: string,
  spans: ReadonlyArray<ProtectedSpan>,
): ProtectedSpan[] => {
  let fromText = 0;
  let fromRaw = 0;
  return spans
    .map((span) => {
      const term = raw.slice(span.start, span.end);
      if (!term) return null;
      // Count the same term in `raw` after the previous span and before this
      // one, so a repeated term maps to its own occurrence without skipping an
      // occurrence the `fromText` cursor already consumed.
      let occurrence = 0;
      for (
        let cursor = raw.indexOf(term, fromRaw);
        cursor !== -1 && cursor < span.start;
        cursor = raw.indexOf(term, cursor + 1)
      ) {
        occurrence += 1;
      }
      let at = text.indexOf(term, fromText);
      for (let i = 0; i < occurrence && at !== -1; i += 1) {
        at = text.indexOf(term, at + 1);
      }
      if (at === -1) return null;
      fromText = at + term.length;
      fromRaw = span.end;
      return { start: at, end: at + term.length, kinds: span.kinds };
    })
    .filter((span): span is ProtectedSpan => span !== null);
};

const toEmail = (
  raw: string,
  {
    liftGreeting,
    liftClosing,
    isFinal,
    startsSentence,
    prepared = false,
    spans = [],
  }: {
    liftGreeting: boolean;
    liftClosing: boolean;
    isFinal: boolean;
    startsSentence: boolean;
    prepared?: boolean;
    spans?: ReadonlyArray<ProtectedSpan>;
  },
): string => {
  const polished = toPolished(
    assertWithinChunkSize(raw),
    isFinal,
    startsSentence,
    prepared,
    spans,
  );
  // `polished` is the normalized text, so the ranges that index `raw` cannot be
  // reused. Each protected term keeps its text through the polish, so the map
  // finds it again and the sentence split and the greeting lift respect a term
  // that carries its own period.
  const mappedSpans = mapSpansToText(raw, polished, spans);
  const protectedSentences =
    mappedSpans.length > 0
      ? [...findProtectedSpans(polished), ...mappedSpans]
      : undefined;
  const sentences = splitIntoSentenceRanges(polished, protectedSentences).map(
    ({ start, end }) => polished.slice(start, end),
  );
  if (sentences.length === 0) return polished;

  const { greeting, body, closing } = splitEmailSections(sentences, {
    liftGreeting,
    liftClosing,
  });
  // `body` sentences are already collapsed outside the caller's ranges, so the
  // grouping must not run a second split that would collapse the protected
  // spacing inside them.
  const bodyText = body.length > 0 ? groupSentencesIntoParagraphs(body, 2) : "";
  const joined = joinEmailBlocks([greeting, bodyText, closing]);

  return joined || polished;
};

const CHAT_CONNECTIVE_RE =
  /\b(?:furthermore|moreover|additionally|consequently)\b[,\s]+(\S)/gi;

const toChat = (
  raw: string,
  isFinal = true,
  startsSentence = true,
  prepared = false,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  const input = prepareInput(raw, prepared, startsSentence, spans);
  // A prepared input keeps the caller's ranges, so the collapse runs against
  // the text they describe and a protected phrase keeps its spacing. The raw
  // path re-detects its own spans after cleaning, in the final collapse.
  const collapsed = prepared
    ? collapseWhitespaceOutsideSpansWithRanges(
        input.text,
        0,
        input.spans,
        /\s{2,}/gu,
      )
    : null;
  const text = collapsed ? collapsed.text : input.text;
  // Ranges rather than `splitIntoSentences`, which collapses each sentence
  // against spans it detects itself and would drop the caller's ranges with the
  // protected spacing they describe. The collapse above shortens the runs
  // before a phrase, so the ranges it reports are the ones that describe `text`.
  const protectedSpans: ProtectedSpan[] = collapsed
    ? collapsed.spans.map(({ start, end, kinds }) => ({
        start,
        end,
        kinds: kinds ?? [],
      }))
    : findProtectedSpans(text);
  const sentences = splitIntoSentenceRanges(text, protectedSpans).map(
    ({ start, end }) => text.slice(start, end),
  );
  const cleaned = sentences
    .map((s) => (prepared ? s : deleteLeadingPhrase(s, CHAT_CONNECTIVE_RE)))
    .map((s) => s.replace(/^[,.\s]+/, "").trim())
    .filter(Boolean);
  // The prepared text is already collapsed against its own ranges, and a join
  // of trimmed sentences cannot introduce a second space.
  let joined = prepared
    ? cleaned.join(" ")
    : collapseWhitespace(cleaned.join(" "));
  // Same seam problem as `ensureSentencePunctuation`, and this one appends the stop
  // directly rather than going through the shared helper. The terminator test is
  // `ENDS_SENTENCE_RE` rather than a bare `[.!?]`, so a dictation already ending in
  // `…`, `。`, `！` or `？` does not pick up a second, ASCII, stop on a CJK sentence.
  if (!prepared && isFinal && joined && !ENDS_SENTENCE_RE.test(joined)) {
    joined += ".";
  }
  return joined;
};

/**
 * Casual register, rewritten rather than dropped. Deleting was the first version
 * and it was wrong three ways over. `nope` has a formal equivalent -- `no` -- so
 * deleting it inverts a negation rather than changing register. And the elided-`to`
 * forms (`gonna`, `wanna`, `gotta`) left a verb with nothing to attach to, because
 * `expandContractions` has already rewritten "I'm" as "I am" by the time this
 * runs: "I'm gonna go now" became "I am go now." A deletion also leaves punctuation
 * behind, and `fixCapitalizationAndPunctuation` capitalizes the first character of
 * each sentence, which `capitalizeFirst` leaves alone when it is a comma -- so a
 * comma that moved to the front survives as its own defect, at any sentence start
 * rather than only at index 0.
 */
export const INFORMAL_REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bgonna\b/gi, "going to"],
  [/\bwanna\b/gi, "want to"],
  [/\bgotta\b/gi, "got to"],
  [/\bkinda\b/gi, "somewhat"],
  [/\bsorta\b/gi, "somewhat"],
  [/\byeah\b/gi, "yes"],
  [/\byep\b/gi, "yes"],
  [/\bnope\b/gi, "no"],
];

const rewriteInformalRegister = (text: string): string => {
  let out = text;
  for (const [pattern, replacement] of INFORMAL_REWRITES) {
    out = out.replace(pattern, replacement);
  }
  return out;
};

const expandContractions = (text: string): string => {
  let out = text;
  for (const [re, expansion] of CONTRACTION_RES) {
    out = out.replace(re, (match: string) => {
      const isCapitalized = match.startsWith(match[0].toUpperCase());
      return isCapitalized ? capitalizeFirst(expansion) : expansion;
    });
  }
  return out;
};

const toFormal = (
  raw: string,
  isFinal = true,
  startsSentence = true,
  prepared = false,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  const polished = toPolished(
    assertWithinChunkSize(raw),
    isFinal,
    startsSentence,
    prepared,
    spans,
  );
  if (prepared) return polished;
  const text = collapseWhitespace(
    rewriteInformalRegister(expandContractions(polished)),
  );
  return fixCapitalizationAndPunctuation(text, isFinal);
};

/**
 * Politeness openers that add nothing once the ask has been extracted.
 *
 * Fillers are deliberately absent. `um`, `uh`, `so` and `well` are governed by
 * the Fillers setting, and the correction pass has already handled them when it
 * is on. A filler word listed here was deleted a second time with the setting
 * off, so the Prompt style ignored the user's cleanup choice.
 */
const PROMPT_OPENER_RE = /^(?:hey|hi|hello)\b[,\s]*/i;
const PROMPT_REQUEST_RE =
  /^(?:can you|could you|would you|please|I need you to|I want you to|I need|I want)\b\s*/i;

/** Whether `[start, end)` touches any part of a protected span. */
const intersectsSpan = (
  spans: ReadonlyArray<{ start: number; end: number }>,
  start: number,
  end: number,
): boolean => spans.some((span) => span.start < end && start < span.end);

/**
 * Shifts spans after the text they describe lost `offset` leading characters.
 * A span that began before the cut is clamped, and one that ended before it is
 * dropped because none of it is left. The kinds travel with the range, because
 * a moved span still has to answer whether a mark inside it ends a sentence.
 */
const rebaseSpans = (
  spans: ReadonlyArray<ProtectedSpan>,
  offset: number,
): ProtectedSpan[] =>
  offset === 0
    ? [...spans]
    : spans
        .map((span) => ({
          start: Math.max(0, span.start - offset),
          end: span.end - offset,
          kinds: span.kinds,
        }))
        .filter((span) => span.end > 0);

/**
 * Drops the request framing at the start of a chunk, unless a protected span
 * covers it. A term the speaker added can be a phrase this style would strip,
 * and the dictionary outranks the style.
 */
const stripPromptFraming = (
  text: string,
  spans: ReadonlyArray<{ start: number; end: number }>,
): string => {
  let removed = 0;
  for (const pattern of [PROMPT_OPENER_RE, PROMPT_REQUEST_RE]) {
    const match = pattern.exec(text.slice(removed));
    if (!match) continue;
    // The guard covers every character the delete removes, the separator after
    // the phrase included: the patterns swallow it, and a span that starts on
    // the comma (", build" in "Hello, build the report") is still protected.
    // A dictionary term can also begin inside the framing ("you build" in "Can
    // you build"), and deleting the framing took the term's first word with it.
    if (intersectsSpan(spans, removed, removed + match[0].length)) continue;
    removed += match[0].length;
  }
  return removed === 0 ? text : text.slice(removed);
};

/**
 * The text a transform works on, and the spans that describe it. A prepared
 * input keeps the caller's spans, moved by the trim; a raw one is cleaned, so
 * the caller's ranges no longer describe it.
 */
const prepareInput = (
  raw: string,
  prepared: boolean,
  startsSentence: boolean,
  spans: ReadonlyArray<ProtectedSpan>,
): { text: string; spans: ReadonlyArray<ProtectedSpan> } => {
  if (!prepared) {
    return { text: cleanDictation(raw, startsSentence), spans };
  }
  const preparedText = assertWithinChunkSize(raw);
  return {
    text: preparedText.trim(),
    spans: rebaseSpans(
      spans,
      preparedText.length - preparedText.trimStart().length,
    ),
  };
};

const toPrompt = (
  raw: string,
  isFinal = true,
  startsSentence = true,
  prepared = false,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  const input = prepareInput(raw, prepared, startsSentence, spans);
  let text = input.text;
  // Both are anchored to `^` and both DELETE, and `PROMPT_REQUEST_RE` is the one that
  // takes request words: `Can you send that file over again` at a whitespace seam came
  // back as `Send it again`. Gated for the same reason as `SO_WELL_LEADING_RE` above.
  if (startsSentence) {
    text = stripPromptFraming(text, input.spans);
  }

  // Every sentence is kept. Condensing the request must not drop a constraint
  // the speaker stated after the opening, such as a deadline or a format
  // requirement, so this strips the politeness framing and nothing else.
  const out = text.trim() || raw.trim();
  if (!out) return out;
  const cased = capitalizeFirst(out);
  if (prepared) return cased;
  // This appends directly rather than going through `ensureSentencePunctuation`, so
  // it needs `isFinal` as well, and it needs the same CJK-aware terminator test: a
  // bare `[.!?]` left "第一句。" coming back as "第一句。.".
  return isFinal && !ENDS_SENTENCE_RE.test(cased) ? `${cased}.` : cased;
};

const EDGE_PUNCTUATION_RE = /[,.;\s]/;

/**
 * Scans inward from both ends and drops the punctuation and whitespace there. A
 * pair of anchored character-class replaces does the same job but backtracks,
 * which Sonar flags on this path.
 *
 * The single character class is the source of truth. An earlier version kept a
 * Set of ASCII literals next to it, which quietly dropped every Unicode
 * whitespace character from the class, including no-break space, thin space and
 * ideographic space. Deriving the predicate from the class removes the way the
 * two could drift apart again.
 */
export const stripEdgePunctuation = (text: string): string =>
  trimEdgePunctuation(text).text;

/**
 * Strip edge punctuation while keeping any character a protected span covers.
 * The offset the result starts at comes back with it, so a caller can keep
 * mapping spans into the text that follows.
 */
const trimEdgePunctuation = (
  text: string,
  spans: ReadonlyArray<{ start: number; end: number }> = [],
  offset = 0,
): { text: string; offset: number } => {
  if (!EDGE_PUNCTUATION_RE.test(text)) return { text, offset };
  let start = 0;
  let end = text.length;
  while (
    start < end &&
    EDGE_PUNCTUATION_RE.test(text[start]) &&
    !intersectsSpan(spans, offset + start, offset + start + 1)
  ) {
    start += 1;
  }
  while (
    end > start &&
    EDGE_PUNCTUATION_RE.test(text[end - 1]) &&
    !intersectsSpan(spans, offset + end - 1, offset + end)
  ) {
    end -= 1;
  }
  return { text: text.slice(start, end), offset: offset + start };
};

/** Whether `value` ends with the text of a protected span. */
const endsWithProtectedText = (
  value: string,
  text: string,
  spans: ReadonlyArray<{ start: number; end: number }>,
): boolean =>
  spans.some((span) => {
    const protectedText = text.slice(span.start, span.end);
    return protectedText.length > 0 && value.endsWith(protectedText);
  });

/**
 * Splits a sentence at its semicolons, keeping any that sit inside a protected
 * span. `say "red; blue" now` is one bullet, because the speaker quoted the
 * semicolon; `ship it; check the logs` is two.
 */
const splitAtUnprotectedSemicolons = (
  sentence: string,
  offset: number,
  spans: ReadonlyArray<{ start: number; end: number }>,
): Array<{ text: string; start: number }> => {
  const parts: Array<{ text: string; start: number }> = [];
  let from = 0;
  for (let index = 0; index <= sentence.length; index += 1) {
    const atEnd = index === sentence.length;
    const breaks =
      atEnd ||
      (sentence[index] === ";" &&
        !intersectsSpan(spans, offset + index, offset + index + 1));
    if (!breaks) continue;
    parts.push({ text: sentence.slice(from, index), start: offset + from });
    from = index + 1;
  }
  return parts;
};

/**
 * Collapse runs of whitespace outside the protected spans and keep the text
 * inside them as the speaker wrote it. `say "red  blue" now` is one bullet, so
 * the two spaces inside the quote are the speaker's, not formatting.
 */
export const collapseWhitespaceOutsideSpansWithRanges = (
  value: string,
  offset: number,
  spans: ReadonlyArray<{
    start: number;
    end: number;
    kinds?: ProtectedSpan["kinds"];
  }>,
  runs: RegExp = /\s{2,}/gu,
): {
  text: string;
  spans: { start: number; end: number; kinds?: ProtectedSpan["kinds"] }[];
} => {
  let out = "";
  let cursor = 0;
  const mapped: {
    start: number;
    end: number;
    kinds?: ProtectedSpan["kinds"];
  }[] = [];
  const flush = (end: number) => {
    out += value.slice(cursor, end).replace(runs, " ");
    cursor = end;
  };
  for (const span of spans) {
    const start = Math.max(span.start - offset, cursor);
    const end = Math.min(span.end - offset, value.length);
    if (start >= end || start >= value.length) continue;
    flush(start);
    // The range moves with the run that collapsed before it, and the kinds
    // travel with it so the caller can still ask what the span is.
    mapped.push({
      start: out.length,
      end: out.length + (end - start),
      ...(span.kinds ? { kinds: span.kinds } : {}),
    });
    out += value.slice(start, end);
    cursor = end;
  }
  flush(value.length);
  // A collapsed run before a span moves it left, so the caller cannot keep the
  // offsets it passed in: the trim moves every span the same way.
  const lead = out.length - out.trimStart().length;
  const text = out.trim();
  return {
    text,
    spans: mapped
      .map(({ start, end, kinds }) => ({
        start: Math.max(start - lead, 0),
        end: Math.min(Math.max(end - lead, 0), text.length),
        ...(kinds ? { kinds } : {}),
      }))
      .filter(({ start, end }) => end > start),
  };
};

const collapseWhitespaceOutsideSpans = (
  value: string,
  offset: number,
  spans: ReadonlyArray<{ start: number; end: number }>,
  runs: RegExp = /\s{2,}/gu,
): string =>
  collapseWhitespaceOutsideSpansWithRanges(value, offset, spans, runs).text;

/** Collapse whitespace runs outside protected spans. */
const collapseWhitespace = (text: string): string =>
  collapseWhitespaceOutsideSpans(text, 0, findProtectedSpans(text));

const toBullets = (
  raw: string,
  startsSentence = true,
  prepared = false,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  const input = prepareInput(raw, prepared, startsSentence, spans);
  const text = input.text;
  // The cleaning path rewrites the text, so the quotes, code and links it
  // carries are protected from the text in hand. A prepared input keeps the
  // caller's ranges, moved by the trim.
  const protectedSpans = prepared ? input.spans : findProtectedSpans(text);

  const sentences = splitIntoSentenceRanges(text, protectedSpans);
  if (sentences.length === 0) return text;

  const ideas: Array<{ text: string; start: number }> = [];
  for (const { start, end } of sentences) {
    // The ranges index the text that owns the protected spans, so a run of
    // spaces cannot shift the semicolon check onto the wrong character.
    const sentence = text.slice(start, end);
    const parts = splitAtUnprotectedSemicolons(sentence, start, protectedSpans);
    for (const part of parts) {
      // The trim runs first, on the part whose coordinates the spans describe,
      // and it keeps a protected term's own trailing stop ("Acme Inc."). The
      // collapse then works from the offset the trim returned.
      const edge = trimEdgePunctuation(part.text, protectedSpans, part.start);
      const trimmed = collapseWhitespaceOutsideSpans(
        edge.text,
        edge.offset,
        protectedSpans,
        /\s+/gu,
      );
      // An idea is anything with a letter or a digit in it. A length threshold
      // cannot decide this: at 2 characters it drops "no", and because the
      // fallback below only applies when EVERY fragment was short, one longer
      // sibling was enough to delete the short ones -- so "Go; no; stop." became a
      // single bullet reading "Stop". The threshold that was here did drop a lone em
      // dash and a bare hyphen, but only as a side effect of counting characters; the
      // test names the property instead.
      if (/[\p{L}\p{N}]/u.test(trimmed)) {
        const lead = edge.text.length - edge.text.trimStart().length;
        ideas.push({ text: trimmed, start: edge.offset + lead });
      }
    }
  }

  const source =
    ideas.length > 0
      ? ideas
      : sentences.map(({ start, end }) => {
          const sentence = text.slice(start, end);
          const lead = sentence.length - sentence.trimStart().length;
          return {
            text: collapseWhitespaceOutsideSpans(
              sentence,
              start,
              protectedSpans,
            ),
            start: start + lead,
          };
        });

  const bullets = source.map(({ text: idea, start }) => {
    let out = idea.trim();
    // A marker inside a protected span is the speaker's text, not a bullet.
    if (!intersectsSpan(protectedSpans, start, start + 1)) {
      out = out.replace(/^[•\-*]\s*/u, "");
    }
    // The bullet rule drops the sentence-final stop it adds, and a protected
    // term keeps the one it came with: a company name is not a sentence.
    if (!endsWithProtectedText(out, text, protectedSpans)) {
      out = out.replace(/\.$/, "");
    }
    return `- ${capitalizeFirst(out.trim())}`;
  });

  return bullets.join("\n");
};

const toConcise = (
  raw: string,
  isFinal = true,
  startsSentence = true,
  prepared = false,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  const input = prepareInput(raw, prepared, startsSentence, spans);
  if (prepared) {
    // The caller's ranges index this text, so the collapse protects them and a
    // protected phrase keeps its spacing.
    return collapseWhitespaceOutsideSpans(
      input.text,
      0,
      input.spans,
      /\s{2,}/gu,
    );
  }
  let text = input.text;
  text = deleteLeadingPhrase(text, HEDGING_RE);
  for (const [re, repl] of REDUNDANT_PHRASES) {
    text = text.replace(re, repl);
  }
  text = collapseWhitespace(text);
  return fixCapitalizationAndPunctuation(text, isFinal);
};

const ACTION_OPENERS: ReadonlyArray<string> = [
  "also ",
  "and ",
  "but ",
  "finally ",
  "next ",
  "okay ",
  "ok ",
  "plus ",
  "so ",
  "then ",
];

/**
 * Verbs that make a sentence an action only at its opening, and phrases that
 * make it one anywhere.
 *
 * The verbs used to match anywhere, which read a status note such as "project
 * update the migration is done" as an action because it contains "update". A
 * verb states an action when it is the sentence's own imperative; a modal
 * obligation states one wherever it sits ("we need to ship today").
 */
const ACTION_VERBS_ANYWHERE: ReadonlyArray<string> = [
  "action item",
  "must",
  "need to",
  "next step",
  "should",
];

const ACTION_IMPERATIVES: ReadonlyArray<string> = [
  "ask",
  "book",
  "buy",
  "call",
  "check",
  "clean",
  "confirm",
  "deploy",
  "draft",
  "email",
  "file",
  "fix",
  "follow up",
  "make sure to",
  "merge",
  "order",
  "pay",
  "ping",
  "plan",
  "prepare",
  "remember to",
  "reply",
  "review",
  "schedule",
  "send",
  "set up",
  "share",
  "ship",
  "submit",
  "test",
  "update",
  "write",
];

const ACTION_OPENER_PREFIXES = ACTION_OPENERS.map(
  (word) => String.raw`(?:${word.trim()}),?\s+`,
).join("|");
const ACTION_FIRST_PERSON = String.raw`^(?:i|we)(?:'ll|'d| will| would| need to| should| must)\b`;
const ACTION_ANYWHERE = String.raw`\b(?:${ACTION_VERBS_ANYWHERE.join("|")})\b`;

const ACTION_SENTENCE_RE = new RegExp(
  String.raw`^(?:${ACTION_OPENER_PREFIXES})?(?:${ACTION_IMPERATIVES.join("|")})\b|${ACTION_FIRST_PERSON}|${ACTION_ANYWHERE}`,
  "i",
);

const DECISION_PAST_RE =
  /^(?:we|i)\s+(?:decided|agreed|chose|settled\s+on|went\s+with)\b/i;
const DECISION_FUTURE_RE =
  /^(?:we|i)\s+(?:are\s+going\s+with|will\s+go\s+with)\b/i;
const DECISION_SUGGESTION_RE =
  /^(?:let'?s|let\s+us)\s+(?:go\s+with|choose|decide)\b/i;
const DECISION_STATEMENT_RE =
  /\b(?:the\s+decision\s+is|final\s+(?:decision|call)\s+is)(?=\s+(?:to|that|final)\b)/i;

/**
 * Sentences that state a decision the speaker made. These are not actions: the
 * speaker is recording the outcome, not asking for work, so they get their own
 * section instead of a checkbox. The opening forms are anchored to the sentence
 * start, so a mid-sentence `let's go with` stays a note.
 */
export const isDecisionSentence = (sentence: string): boolean =>
  DECISION_PAST_RE.test(sentence) ||
  DECISION_FUTURE_RE.test(sentence) ||
  DECISION_SUGGESTION_RE.test(sentence) ||
  DECISION_STATEMENT_RE.test(sentence);
/** What one chunk's sentences are: the ordinary ones, and the ones that name an action. */
/**
 * One note line. A protected token longer than the chunk cap arrives verbatim
 * and keeps its place, because the note rendering would strip its final period
 * and capitalise its first letter.
 */
type NoteLine = {
  text: string;
  verbatim: boolean;
  /**
   * The line ends on a protected span, so the sentence-final stop it carries is
   * the speaker's text and the renderer must not drop it.
   */
  keepStop: boolean;
};
type NoteBuckets = {
  notes: NoteLine[];
  decisions: NoteLine[];
  actions: NoteLine[];
};

/**
 * Split ONE chunk's sentences into the two buckets, without emitting either.
 *
 * Split out of the emit step because the two have to happen at different scopes. This
 * function does no emitting at all: classification is per chunk because the chunk cap is per
 * chunk, and the RESULT is accumulated across all of them before anything is written -- see
 * `applyFastStyle`.
 */
const classifyForNotes = (
  raw: string,
  startsSentence = true,
  prepared = false,
  spans: ReadonlyArray<ProtectedSpan> = [],
): NoteBuckets => {
  const sized = prepared ? assertWithinChunkSize(raw) : raw;
  const text = prepared ? sized.trim() : cleanDictation(raw, startsSentence);
  // The prepared trim moves the caller's spans, and a protected phrase that
  // carries a period must not become two notes. The raw path re-detects its
  // own spans inside the splitter, because cleaning rewrote the text.
  const localSpans =
    prepared && spans.length > 0
      ? rebaseSpans(spans, sized.length - sized.trimStart().length)
      : undefined;
  const notes: NoteLine[] = [];
  const decisions: NoteLine[] = [];
  const actions: NoteLine[] = [];
  for (const sentence of splitIntoProtectedSentences(text, localSpans)) {
    const line: NoteLine = {
      text: sentence.text,
      verbatim: false,
      keepStop: sentence.endsInSpan,
    };
    if (isDecisionSentence(sentence.text)) decisions.push(line);
    else if (ACTION_SENTENCE_RE.test(sentence.text)) actions.push(line);
    else notes.push(line);
  }
  return { notes, decisions, actions };
};

/** Fold one chunk's buckets into the running totals, preserving order. */
const mergeNoteBuckets = (
  into: NoteBuckets,
  from: NoteBuckets,
): NoteBuckets => ({
  notes: [...into.notes, ...from.notes],
  decisions: [...into.decisions, ...from.decisions],
  actions: [...into.actions, ...from.actions],
});

/**
 * Emit the accumulated buckets: every ordinary note, then every action.
 *
 * One call for the WHOLE dictation rather than one per chunk, which is the whole point --
 * see `applyFastStyle`.
 */
const renderNotes = (buckets: NoteBuckets): string => {
  const { notes, decisions, actions } = buckets;
  // The bullet styles drop the sentence-final stop because the line already
  // reads as a list item. A stop a protected span owns is the speaker's text,
  // so "Acme Inc." keeps its dot instead of becoming "Acme Inc".
  const line = (note: NoteLine, marker: string): string =>
    `${marker}${capitalizeFirst(
      note.keepStop ? note.text : note.text.replace(/\.$/, ""),
    )}`;
  const parts: string[] = [];
  if (notes.length > 0) {
    parts.push(
      notes
        .map((note) => (note.verbatim ? note.text : line(note, "- ")))
        .join("\n"),
    );
  }
  if (decisions.length > 0) {
    if (parts.length > 0) parts.push("");
    parts.push(decisions.map((note) => line(note, "- ")).join("\n"));
  }
  if (actions.length > 0) {
    if (parts.length > 0) parts.push("");
    parts.push(actions.map((note) => line(note, "- [ ] ")).join("\n"));
  }

  const rendered = parts.join("\n").trim();
  if (rendered) return rendered;

  // Both buckets empty. Every chunk reduced to nothing BEFORE classification -- filler,
  // self-corrections and symbol replacements left no sentence behind -- so there is nothing to
  // bullet, and the empty string is the honest answer.
  //
  // This path used to end in `toBullets(trimmed)`, the WHOLE transcript. `toBullets` asserts the
  // chunk size, so past the cap that assert threw, the caller's `try` turned it into "return
  // rawTranscript", and a dictation of nothing but filler came back as itself, unstyled.
  //
  // Not calling `toBullets` here is what closes that, and it is also why there is no argument to
  // get wrong: `toBullets` runs the transform chain this path has already run, so on an input
  // with no sentences left it returns "" whatever text it is handed. Measured over 11 inputs
  // that reach this branch -- all-filler bodies from one chunk to two past the cap, filler
  // around a sentence that is not an action, non-breaking-space and newline filler -- bulleting
  // the last chunk, the first chunk, or the empty string was non-empty in 0 of them. So the
  // argument could not have changed the output, and a bounded one would have been a false
  // invariant rather than a fix.
  return "";
};

/**
 * How the styled chunks of one tone are rejoined. A tone whose output is
 * line-structured rejoins on the same separator it uses internally, so the join
 * is invisible; the sentence-shaped tones rejoin on a space, which is what they
 * use between sentences already.
 */
// How a chunk's styled text meets the next chunk's. The NOTES tone is ABSENT because it
// does not go through `applyStyleToChunk` at all: `applyFastStyle` classifies every chunk and
// emits once, so there is no per-chunk output of the notes tone to join. Adding an entry here
// for it would be a lie about a path nothing takes.
const CHUNK_JOIN_BY_TONE: Readonly<Record<string, string | undefined>> = {
  [EMAIL_TONE_ID]: "\n\n",
  [BULLETS_TONE_ID]: "\n",
};

const applyStyleToChunk = (
  chunk: string,
  toneId: string,
  position: { isFirst: boolean; isLast: boolean; startsSentence: boolean },
  prepared = false,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  switch (toneId) {
    // `POLISHED_TONE_ID` IS the string "default" (`tone.utils.ts:8`), so the
    // `case "default":` that used to sit beside this one was a second label for the
    // same value and could never be reached. Naming the constant only is what keeps
    // the value in one place.
    case POLISHED_TONE_ID:
      return toPolished(
        chunk,
        position.isLast,
        position.startsSentence,
        prepared,
        spans,
      );
    case EMAIL_TONE_ID:
      return toEmail(chunk, {
        liftGreeting: position.isFirst,
        liftClosing: position.isLast,
        isFinal: position.isLast,
        startsSentence: position.startsSentence,
        prepared,
        spans,
      });
    case CHAT_TONE_ID:
      return toChat(
        chunk,
        position.isLast,
        position.startsSentence,
        prepared,
        spans,
      );
    case FORMAL_TONE_ID:
      return toFormal(
        chunk,
        position.isLast,
        position.startsSentence,
        prepared,
        spans,
      );
    case PROMPT_TONE_ID:
      return toPrompt(
        chunk,
        position.isLast,
        position.startsSentence,
        prepared,
        spans,
      );
    case BULLETS_TONE_ID:
      return toBullets(chunk, position.startsSentence, prepared, spans);
    case CONCISE_TONE_ID:
      return toConcise(
        chunk,
        position.isLast,
        position.startsSentence,
        prepared,
        spans,
      );
    default:
      // Custom and deprecated tones reach here only when a caller skipped
      // canApplyFastStyle. A free-form prompt cannot be honoured locally, and a
      // deprecated tone has no transform that matches what it promised, so return
      // the input unchanged rather than silently picking a different style.
      return chunk;
  }
};

/** Private-use characters that mark where an oversized token is parked. */
const OVERSIZED_OPEN = "\uE000";
const OVERSIZED_CLOSE = "\uE001";

type MaskedText = {
  text: string;
  spans: ProtectedSpan[];
  tokens: string[];
  /** The namespace this pass used, so restoration only touches its own markers. */
  prefix: string;
};

/**
 * A marker namespace the text does not already contain. A dictation can hold
 * the private-use characters themselves, and a fixed marker then matched text
 * the speaker dictated and replaced it with the parked URL.
 */
const unusedMarkerPrefix = (text: string): string => {
  for (let nonce = 0; ; nonce += 1) {
    const prefix = `${OVERSIZED_OPEN}${nonce}:`;
    if (!text.includes(prefix)) return prefix;
  }
};

/**
 * Parks every protected token too long to sit inside one chunk.
 *
 * Such a token cannot be cut, so the chunker emits it whole and a note built
 * around it loses the sentence that introduced and continued it. Parked behind a
 * short marker, the sentence chunks normally, and the token goes back into the
 * rendered note afterwards.
 */
const maskOversizedSpans = (
  text: string,
  spans: ReadonlyArray<ProtectedSpan>,
): MaskedText | null => {
  const oversized = spans.filter(
    (span) => span.end - span.start > MAX_INPUT_CHARS,
  );
  if (oversized.length === 0) return null;

  const tokens = oversized.map((span) => text.slice(span.start, span.end));
  const prefix = unusedMarkerPrefix(text);
  const markers = tokens.map((_, index) => `${prefix}${index}`);

  let masked = "";
  let cursor = 0;
  const markerSpans: ProtectedSpan[] = [];
  oversized.forEach((span, index) => {
    masked += text.slice(cursor, span.start);
    markerSpans.push({
      start: masked.length,
      end: masked.length + markers[index].length + OVERSIZED_CLOSE.length,
      // The marker stands in for text this pass cannot classify, so it is
      // opaque rather than any of the caller's kinds.
      kinds: [],
    });
    masked += `${markers[index]}${OVERSIZED_CLOSE}`;
    cursor = span.end;
  });
  masked += text.slice(cursor);

  const shrinks = oversized.map(
    (span, index) =>
      span.end - span.start - markers[index].length - OVERSIZED_CLOSE.length,
  );
  const moved: ProtectedSpan[] = spans.map((span) => {
    const parked = oversized.findIndex(
      (candidate) =>
        candidate.start === span.start && candidate.end === span.end,
    );
    if (parked !== -1) return { ...markerSpans[parked] };
    let shift = 0;
    for (let index = 0; index < oversized.length; index += 1) {
      if (oversized[index].end > span.start) break;
      shift += shrinks[index];
    }
    return {
      start: span.start - shift,
      end: span.end - shift,
      kinds: span.kinds,
    };
  });

  return { text: masked, spans: moved, tokens, prefix };
};

/**
 * Puts every parked token back. A marker the notes pass rewrote would leave a
 * private-use fragment in the output, so the caller checks for one and falls
 * back rather than shipping it.
 */
const restoreOversizedTokens = (
  text: string,
  tokens: readonly string[],
  prefix: string,
): string => {
  let out = text;
  tokens.forEach((token, index) => {
    out = out.split(`${prefix}${index}${OVERSIZED_CLOSE}`).join(token);
  });
  return out;
};

/** The spans that sit wholly inside `chunk`, moved to its own offsets. */
const spansWithinChunk = (
  spans: ReadonlyArray<ProtectedSpan>,
  chunk: Chunk,
): ProtectedSpan[] => {
  const end = chunk.start + chunk.text.length;
  return spans
    .filter((span) => span.start >= chunk.start && span.end <= end)
    .map((span) => ({
      start: span.start - chunk.start,
      end: span.end - chunk.start,
      kinds: span.kinds,
    }));
};

/** The notes pass over a set of chunks, in order. */
const notesFromChunks = (
  chunks: readonly Chunk[],
  prepared: boolean,
  spans: ReadonlyArray<ProtectedSpan> = [],
): string =>
  renderNotes(
    chunks.reduce<NoteBuckets>(
      (into, chunk) =>
        mergeNoteBuckets(
          into,
          // A token over the cap has nowhere to be classified without being
          // resized, so it is carried through untouched instead of throwing and
          // losing the formatting for the whole dictation.
          chunk.indivisible
            ? {
                notes: [{ text: chunk.text, verbatim: true, keepStop: true }],
                decisions: [],
                actions: [],
              }
            : classifyForNotes(
                chunk.text,
                chunk.startsSentence,
                prepared,
                spansWithinChunk(spans, chunk),
              ),
        ),
      { notes: [], decisions: [], actions: [] },
    ),
  );

/**
 * Applies one tone to every chunk of a dictation. Shared by the cleaning path
 * (`applyFastStyle`) and the formatting-only path (`applyFastStyleFormatting`)
 * so the chunk boundaries, the notes reordering and the join rule cannot drift
 * between them.
 */
const applyToneAcrossChunks = (
  raw: string,
  toneId: string,
  prepared: boolean,
  extraSpans: ReadonlyArray<ProtectedSpan> = [],
): string => {
  // A cut that lands inside a URL, a number or a masked code span would split
  // it, and the join puts a space where the split fell.
  // A caller's range can cover a span this pass detects, and two intervals over
  // one token park it twice, which restores it twice.
  const spans = mergeSpanList([...findProtectedSpans(raw), ...extraSpans]);

  if (toneId === NOTES_TONE_ID) {
    const masked = maskOversizedSpans(raw, spans);
    if (masked === null)
      return notesFromChunks(splitIntoChunks(raw, spans), prepared, spans);
    const restored = restoreOversizedTokens(
      notesFromChunks(
        splitIntoChunks(masked.text, masked.spans),
        prepared,
        masked.spans,
      ),
      masked.tokens,
      masked.prefix,
    );
    // A marker the notes pass rewrote would leave a fragment in the output, so
    // the unparked layout is the fallback rather than a broken line. Only this
    // pass's namespace counts; the characters alone can be dictated text.
    if (restored.includes(masked.prefix)) {
      return notesFromChunks(splitIntoChunks(raw, spans), prepared, spans);
    }
    return restored;
  }

  const chunks = splitIntoChunks(raw, spans);

  const lastIndex = chunks.length - 1;
  return chunks
    .map((chunk, index) => {
      if (chunk.indivisible) return chunk.text;
      return applyStyleToChunk(
        chunk.text,
        toneId,
        {
          isFirst: index === 0,
          isLast: index === lastIndex,
          startsSentence: chunk.startsSentence,
        },
        prepared,
        spansWithinChunk(spans, chunk),
      );
    })
    .join(CHUNK_JOIN_BY_TONE[toneId] ?? " ");
};

/**
 * Applies the tone to the whole dictation.
 *
 * A dictation longer than `MAX_INPUT_CHARS` is styled over as many chunks as it
 * takes and the results concatenated, so the returned text always covers the
 * entire input. It used to be `slice`d to the cap and the tail discarded, which
 * made this return a styled prefix indistinguishable from a complete utterance.
 * The cap is now a chunk size rather than a truncation point.
 *
 * `toEmail` is the only transform that carries state across its input — it lifts
 * a greeting off the front and a sign-off off the back — so it needed to be told
 * where its chunk sits for that reason.
 *
 * The terminator a chunk appends also has to be suppressed on a chunk that continues
 * into the next one, whichever tone produced it. That is the second reason a transform
 * takes `isLast`, and it is the reason `toPolished`, `toChat`, `toFormal`, `toConcise`,
 * `toPrompt` and `toEmail` all take it now.
 *
 * Not every transform is told, and saying so was the overstatement: `toBullets` is called
 * with the chunk alone. It appends no sentence terminator -- it emits one line per sentence
 * and joins them with newlines -- so there is nothing for `isLast` to suppress. The rule is
 * "every transform that appends a terminator", not "every transform".
 *
 * `toNotes` used to be the second name on that list. It is not called at all now: the notes
 * tone restructures the WHOLE dictation rather than each chunk, so `applyFastStyle` handles
 * it before `applyStyleToChunk` is reached and there is no `toNotes` to name here.
 */
// Weekday and month names are proper nouns in written English, and the API
// styles capitalize them ("Fix grammar, punctuation, and formatting"), so the
// local path has to as well or a short dictation that routes locally reads
// worse than the same text sent to the provider. "march", "may" and "august"
// are left out: they are ordinary words too ("we march first", "you may").
const CALENDAR_WORD_RE =
  /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|april|june|july|september|october|november|december)\b/gi;

export const capitalizeCalendarWords = (text: string): string =>
  text.replace(CALENDAR_WORD_RE, (match) => capitalizeFirst(match));

// Words whose lowercase spelling is common enough that a dictionary term
// matching one of them must not be applied case-insensitively.
const COMMON_WORD_TERMS: ReadonlySet<string> = new Set([
  "it",
  "is",
  "us",
  "no",
  "so",
  "to",
  "in",
  "on",
  "at",
  "be",
  "as",
  "an",
  "or",
  "of",
  "my",
  "me",
  "he",
  "we",
  "do",
  "go",
  "if",
  "up",
  "off",
  "one",
  "all",
  "and",
  "the",
  "for",
  "you",
  "but",
  "not",
  "now",
  "new",
  "may",
  "data",
  "test",
  "app",
]);

export type FastStyleOptions = {
  /**
   * Canonical spellings from the user's dictionary. A term that appears with a
   * different casing in the output is rewritten to the dictionary's spelling.
   */
  dictionaryTerms?: readonly string[];
};

/**
 * Runs `rewrite` over the text between spans and leaves every span as it is.
 * Spans arrive sorted and merged, so one pass is enough.
 */
const rewriteOutsideSpans = (
  text: string,
  spans: ReadonlyArray<{ start: number; end: number }>,
  rewrite: (prose: string) => string,
): string => {
  if (spans.length === 0) return rewrite(text);
  const parts: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      parts.push(rewrite(text.slice(cursor, span.start)));
    }
    parts.push(text.slice(span.start, span.end));
    cursor = Math.max(cursor, span.end);
  }
  parts.push(rewrite(text.slice(cursor)));
  return parts.join("");
};

type ClaimRange = { start: number; end: number };

type Claims = {
  /** Claims, ascending by start. */
  readonly ranges: readonly ClaimRange[];
  /** The furthest end among the claims up to and including each index. */
  readonly furthestEnd: readonly number[];
};

const emptyClaims = (): Claims => ({ ranges: [], furthestEnd: [] });

/** Whether a claim starting at or before `start` also ends at or after `end`. */
const isClaimed = (claims: Claims, start: number, end: number): boolean => {
  let low = 0;
  let high = claims.ranges.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((claims.ranges[mid]?.start ?? 0) <= start) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found >= 0 && (claims.furthestEnd[found] ?? 0) >= end;
};

const mergeClaims = (claims: Claims, added: readonly ClaimRange[]): Claims => {
  const ranges = [...claims.ranges, ...added].sort(
    (left, right) => left.start - right.start,
  );
  const furthestEnd: number[] = [];
  let furthest = -1;
  for (const range of ranges) {
    furthest = Math.max(furthest, range.end);
    furthestEnd.push(furthest);
  }
  return { ranges, furthestEnd };
};

export const applyDictionaryCasing = (
  text: string,
  terms: readonly string[] | undefined,
): string => {
  if (!text || !terms || terms.length === 0) return text;
  // Longest first, so a term that contains another is not half-rewritten.
  const candidates = terms
    .filter(
      (term) =>
        term.length >= 2 &&
        // Unicode-aware: "Beyoncé" and "École" carry a capital the ASCII test
        // could not see.
        term !== term.toLowerCase() &&
        /^[\p{L}\p{N}]/u.test(term) &&
        /[\p{L}\p{N}]$/u.test(term) &&
        // A term that is an ordinary lowercase word ("IT", "US", "No") would
        // rewrite every occurrence of that word. The dictionary is there to fix
        // spelling, not to recase the language.
        !COMMON_WORD_TERMS.has(term.toLowerCase()),
    )
    .sort((a, b) => b.length - a.length);
  // Lookarounds rather than `\b`: the ASCII word boundary never matched a term
  // that starts or ends in a non-ASCII letter ("Beyoncé"), so those terms were
  // silently skipped. The pattern is shared with the protected spans.
  const rewrite = (prose: string): string => {
    // Each replacement is the term itself, so every match keeps its length and
    // the ranges stay valid for the whole sweep.
    //
    // Terms are taken longest first, so a match that sits inside a longer term's
    // match is a word from that term. Recasing it here was how the path inside a
    // dictionary address was rewritten by the word it contains.
    //
    // The claims are held as a sorted run of starts with the furthest end seen
    // so far, and each match is answered by a binary search. Scanning every
    // earlier claim instead made one repeated term quadratic, and the sweep runs
    // over the reassembled text, so the chunk limit did not bound it.
    let claims = emptyClaims();
    let out = prose;
    for (const term of candidates) {
      const added: ClaimRange[] = [];
      out = out.replace(
        dictionaryTermPattern(term),
        (match, offset: number) => {
          const end = offset + match.length;
          if (isClaimed(claims, offset, end)) return match;
          // Two matches of one term never overlap, so this term's claims cannot
          // hide each other and are merged in one pass after it.
          added.push({ start: offset, end });
          return match === term ? match : term;
        },
      );
      if (added.length > 0) claims = mergeClaims(claims, added);
    }
    return out;
  };
  // A path, a URL or an identifier is spelled the way it is on disk, so a term
  // that matches part of one must not recase it. A span inside a match of the
  // term is the term itself and stays editable, or "IOS" could never become
  // "iOS" and "GITHUB API" could never become "GitHub API".
  const termSpans = candidates
    .flatMap((term) =>
      [...text.matchAll(dictionaryTermPattern(term))].map((match) => ({
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
      })),
    )
    .sort((a, b) => a.start - b.start);
  let termIndex = 0;
  let furthestEnd = -1;
  const spans = findProtectedSpans(text).filter((span) => {
    // Spans and term matches are both sorted, so one sweep answers every span.
    // The furthest end is kept because a short term that starts earlier can
    // end inside the span while a longer one still covers it.
    while (
      termIndex < termSpans.length &&
      termSpans[termIndex].start <= span.start
    ) {
      furthestEnd = Math.max(furthestEnd, termSpans[termIndex].end);
      termIndex += 1;
    }
    return furthestEnd < span.end;
  });
  return rewriteOutsideSpans(text, spans, rewrite);
};

/**
 * The written-form and dictionary passes run once, on the finished text, so a
 * phrase split across two chunks is still recognised as one phrase.
 */
const finalizeFastStyle = (
  styled: string,
  options: FastStyleOptions,
): string => {
  const withWrittenForms = normalizeSpokenForms(styled);
  const withCalendarCasing = capitalizeCalendarWords(withWrittenForms);
  // Dictionary terms run last, so the user's spelling outranks the built-in
  // casing rules for anything they have added a term for.
  return applyDictionaryCasing(withCalendarCasing, options.dictionaryTerms);
};

export const applyFastStyle = (
  rawTranscript: string,
  toneId: string | null,
  options: FastStyleOptions = {},
): string => {
  const trimmed = rawTranscript.trim();
  if (!trimmed) return trimmed;

  if (!toneId || toneId === VERBATIM_TONE_ID || toneId === "disabled") {
    return rawTranscript;
  }

  try {
    return finalizeFastStyle(
      applyToneAcrossChunks(trimmed, toneId, false),
      options,
    );
  } catch {
    // A transform threw. The raw transcript is the only answer that cannot lose
    // what was said, so it is what the caller gets.
    return rawTranscript;
  }
};

/**
 * Applies only the shape of a tone to text the local style engine has already
 * cleaned.
 *
 * `applyFastStyle` cleans internally because the fallback paths hand it raw
 * transcript. A profile can switch a cleanup category off, so the engine runs
 * the corrections itself and then asks for the tone's formatting alone. Cleaning
 * a second time here would silently restore a category the profile disabled.
 */
export const applyFastStyleFormatting = (
  raw: string,
  toneId: string | null,
  protectedSpans: ReadonlyArray<{
    start: number;
    end: number;
    kinds?: ProtectedSpan["kinds"];
  }> = [],
): string => {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (!toneId || toneId === VERBATIM_TONE_ID || toneId === "disabled") {
    return raw;
  }
  try {
    // The spans describe `raw`, and every one of them moves with the trim. A
    // caller that named no kind still gets a protected range, so an omitted
    // kind is read as "this text is opaque", never as prose.
    const spans: ProtectedSpan[] = protectedSpans.map(
      ({ start, end, kinds }) => ({ start, end, kinds: kinds ?? [] }),
    );
    return applyToneAcrossChunks(
      trimmed,
      toneId,
      true,
      rebaseSpans(spans, raw.length - raw.trimStart().length),
    );
  } catch {
    return raw;
  }
};

/**
 * The tones `applyFastStyle` has a real transform for. A custom tone carries a
 * free-form prompt, so applying some other tone's transform would hand the user
 * a style they did not pick, and the more aggressive transforms can drop words.
 * `canApplyFastStyle` gates on this set so a custom tone takes the raw path
 * instead.
 *
 * The deprecated `light`, `casual`, `business` and `punny` used to be listed
 * here and dispatched to `toPolished`. That is the same substitution this set
 * exists to prevent: the user picked a style, got Polished, and lost whatever
 * `toPolished` strips as filler. `punny` cannot be honoured locally at all --
 * its prompt asks for jokes, and `toPolished` produces plain prose. They are
 * not listed now, so they take the raw path. A tone persisted by an older build
 * stays selectable and reaches the provider with its real prompt, which is
 * closer to what the user asked for than a local transform that discards words.
 * `formal` needs no entry beyond `FORMAL_TONE_ID`, which is the same string.
 */
const FAST_STYLE_TONE_IDS: ReadonlySet<string> = new Set([
  POLISHED_TONE_ID,
  EMAIL_TONE_ID,
  CHAT_TONE_ID,
  FORMAL_TONE_ID,
  PROMPT_TONE_ID,
  BULLETS_TONE_ID,
  CONCISE_TONE_ID,
  NOTES_TONE_ID,
]);

/**
 * The built-in prose styles, the subset of [`FAST_STYLE_TONE_IDS`] whose local
 * transform only edits prose in place. The structured styles (email, bullets,
 * notes) are excluded from short-dictation routing because they restructure the
 * text, and restructuring is the part an LLM does better; they still take the
 * local transform when no LLM is configured.
 */
export const FAST_STYLE_PROSE_TONE_IDS: ReadonlySet<string> = new Set([
  POLISHED_TONE_ID,
  CHAT_TONE_ID,
  FORMAL_TONE_ID,
  PROMPT_TONE_ID,
  CONCISE_TONE_ID,
]);

/**
 * Whether a local transform exists for this tone. Provider-agnostic by design:
 * the transforms are pure string operations, so every provider gets the same
 * result for the same input.
 */
export const canApplyFastStyle = (toneId: string | null): boolean => {
  if (!toneId) return false;
  return FAST_STYLE_TONE_IDS.has(toneId);
};

/**
 * The size of one styling chunk. Input at or under this is styled in a single
 * pass exactly as it always was; longer input is split at sentence or word
 * boundaries and every chunk is styled, so nothing past this number is dropped.
 */
export const FAST_STYLE_MAX_INPUT_CHARS = MAX_INPUT_CHARS;
