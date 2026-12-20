import {
  isSpokenNumberWord,
  normalizeSpokenForms,
  spokenNumberRuns,
} from "../inverse-text-normalization.utils";
import {
  CONTRACTION_RES,
  EXTRA_FILLER_COMMA_LEADING_RE,
  EXTRA_FILLER_COMMA_MID_RE,
  EXTRA_FILLER_LEADING_RE,
  EXTRA_FILLER_MID_RE,
  FILLER_RE,
  HEDGING_RE,
  INFORMAL_REWRITES,
  REDUNDANT_PHRASES,
  REPEATED_WORD_RE,
  SELF_CORRECTION_PRECISE_RE,
  SELF_CORRECTION_UNPUNCTUATED_RE,
  SO_WELL_LEADING_RE,
  capitalizeFirst,
  collapseRepeatedWords,
  ensureSentencePunctuation,
  isGrammaticalDoubling,
  isSelfCorrection,
  mapOutsideRanges,
  selfCorrectionHead,
  splitIntoChunks,
  type Chunk,
} from "../fast-style.utils";
import type { LocalEdit, LocalEditCategory } from "./edits.utils";
import type {
  LocalStyleProfile,
  LocalStyleStrictness,
} from "./local-style.types";
import { applyLocalEdits } from "./edits.utils";
import { localStyleConfidenceFloor } from "./profiles.utils";
import { opensQuestionText, restorePunctuation } from "./punctuation.utils";
import {
  endsSentenceAt,
  escapeRegExp,
  isAbbreviationDot,
  isProtectedIndex,
  sentenceSpans,
  withoutSentenceClosers,
} from "./sentences.utils";
import type { SentenceSpan } from "./sentences.utils";
import type { ProtectedSpan, ProtectedSpanKind } from "./protected-spans.utils";
import {
  findProtectedSpans,
  overlapsProtectedSpan,
  overlapsProtectedSpanOfKind,
} from "./protected-spans.utils";

type PatternRule = {
  ruleId: string;
  category: LocalEditCategory;
  pattern: RegExp;
  priority: number;
  confidence: number;
  allowProtected?: boolean;
  replacement: (match: RegExpExecArray) => string | null;
  /** Widen the edit backwards, for a rule that also removes the separator before it. */
  extendStart?: (text: string, start: number) => number;
};

const matchCase = (source: string, replacement: string): string => {
  if (!source) return replacement;
  if (source === source.toUpperCase()) return replacement.toUpperCase();
  const first = source[0];
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return capitalizeFirst(replacement);
  }
  return replacement;
};

const overlapsKind = (
  start: number,
  end: number,
  spans: readonly ProtectedSpan[],
  kinds: ReadonlySet<ProtectedSpanKind>,
): boolean => overlapsProtectedSpanOfKind(start, end, kinds, spans);

/**
 * Protected spans, computed at most once and only when a rule has an edit to
 * test against them. A rule that finds nothing cannot overlap a span, and most
 * rules find nothing in a given dictation, so an eager pass rebuilt the spans
 * for every rule in the list.
 */
const lazyProtectedSpans = (
  text: string,
  dictionaryTerms: readonly string[],
): (() => readonly ProtectedSpan[]) => {
  let spans: ProtectedSpan[] | undefined;
  return () => {
    spans ??= findProtectedSpans(text, dictionaryTerms);
    return spans;
  };
};

const collectPatternEdits = (
  text: string,
  spans: () => readonly ProtectedSpan[],
  rule: PatternRule,
): LocalEdit[] => {
  const edits: LocalEdit[] = [];
  const pattern = rule.pattern.global
    ? rule.pattern
    : new RegExp(rule.pattern.source, `${rule.pattern.flags}g`);
  for (const match of text.matchAll(pattern)) {
    const start = rule.extendStart
      ? rule.extendStart(text, match.index)
      : match.index;
    const end = match.index + match[0].length;
    if (!rule.allowProtected && overlapsProtectedSpan(start, end, spans())) {
      continue;
    }
    const replacement = rule.replacement(match);
    if (replacement === null) continue;
    edits.push({
      start,
      end,
      replacement,
      ruleId: rule.ruleId,
      category: rule.category,
      priority: rule.priority,
      confidence: rule.confidence,
    });
  }
  return edits;
};

/**
 * Apply one rule against the text as it is now. Protected spans are recomputed
 * for every rule because an earlier rule has already moved the offsets.
 */
const applyRule = (
  text: string,
  rule: PatternRule,
  dictionaryTerms: readonly string[],
  strictness: LocalStyleStrictness,
  trace?: string[],
  floor?: number,
): string => {
  const result = applyLocalEdits(
    text,
    collectPatternEdits(text, lazyProtectedSpans(text, dictionaryTerms), rule),
    floor ?? localStyleConfidenceFloor(strictness, rule.category),
  );
  if (trace && result.applied.length > 0) trace.push(rule.ruleId);
  return result.text;
};

// ---------------------------------------------------------------------------
// Speech cleanup
// ---------------------------------------------------------------------------

// Commas and horizontal whitespace only. A dictated paragraph break is a
// separator the speaker asked for, and a scan that walked across it would join
// two paragraphs because a filler sat between them.
const SEPARATOR = /[, \t\r]/u;

const eatSeparatorsBefore = (text: string, start: number): number => {
  let index = start;
  while (index > 0 && SEPARATOR.test(text[index - 1])) index -= 1;
  return index;
};

const SENTENCE_TERMINATORS = ".!?\u2026\u3002\uFF01\uFF1F";

/**
 * The last word of `text`, read with a backward scan rather than a regex with
 * a trailing quantifier before the end anchor, whose backtracking is
 * super-linear.
 */
const lastWordOf = (text: string): string => {
  let start = text.length;
  while (start > 0 && /\w/u.test(text.charAt(start - 1))) start -= 1;
  return text.slice(start);
};

const AUXILIARY_VERBS: ReadonlySet<string> = new Set([
  "do",
  "does",
  "did",
  "can",
  "could",
  "would",
  "will",
  "should",
  "shall",
  "is",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
]);

/**
 * How many terminator characters end `text`. A scan rather than a regex with a
 * quantifier before the end anchor, whose backtracking over a long run of marks
 * is super-linear.
 */
const trailingTerminatorLength = (text: string): number => {
  let end = text.length;
  while (end > 0 && SENTENCE_TERMINATORS.includes(text.charAt(end - 1))) {
    end -= 1;
  }
  return text.length - end;
};

/**
 * What a filler leaves behind when it sat between two words. A removal that
 * keeps nothing joins them: "send, you know, the file" became "sendthe file".
 * The separator that replaces the filler is one space, or the mark it ended on.
 */
const fillerGap = (match: RegExpExecArray): string => {
  const text = match[0];
  const marks = trailingTerminatorLength(text);
  return marks === 0 ? " " : text.slice(text.length - marks);
};

const FILLER_RULES: ReadonlyArray<{
  ruleId: string;
  pattern: RegExp;
  leadingOnly: boolean;
  extendStart?: (text: string, start: number) => number;
  replacement?: (match: RegExpExecArray) => string | null;
}> = [
  { ruleId: "filler.hesitation", pattern: FILLER_RE, leadingOnly: false },
  {
    ruleId: "filler.you-know-what-i-mean",
    pattern: /\byou know what i mean\b[.!?]?/giu,
    leadingOnly: false,
    extendStart: eatSeparatorsBefore,
    // "Do you know what I mean?" asks about the phrase itself. Removing it left
    // "Do?" with the question mark as the only survivor.
    replacement: (match) => {
      const rawBefore = match.input.slice(0, match.index);
      const before = rawBefore.trimEnd();
      // "Only you know what I mean." states a fact. The phrase is an aside
      // only when a separator marks it, it opens the text, or it sits on its
      // own line.
      const lastBreak = rawBefore.lastIndexOf("\n");
      const startsLine =
        (lastBreak === -1
          ? rawBefore
          : rawBefore.slice(lastBreak + 1)
        ).trim() === "";
      if (before.length > 0 && !/[,;:]$/u.test(before) && !startsLine) {
        return null;
      }
      return AUXILIARY_VERBS.has(lastWordOf(before).toLowerCase())
        ? null
        : fillerGap(match);
    },
  },
  {
    ruleId: "filler.you-know-leading",
    pattern: EXTRA_FILLER_LEADING_RE,
    leadingOnly: true,
  },
  {
    ruleId: "filler.you-know-mid",
    pattern: EXTRA_FILLER_MID_RE,
    leadingOnly: false,
    replacement: fillerGap,
  },
  {
    ruleId: "filler.comma-marker-mid",
    pattern: EXTRA_FILLER_COMMA_MID_RE,
    leadingOnly: false,
    replacement: fillerGap,
  },
  {
    ruleId: "filler.comma-marker-leading",
    pattern: EXTRA_FILLER_COMMA_LEADING_RE,
    leadingOnly: true,
  },
  {
    ruleId: "filler.so-well-leading",
    pattern: SO_WELL_LEADING_RE,
    leadingOnly: true,
    // "Well water is safe" names the water, so an unpunctuated "well" is
    // kept. A comma marks the filler, as in "Well, we should go".
    replacement: (match) =>
      /^well\b/iu.test(match[0]) && !/^well\s*,/iu.test(match[0])
        ? null
        : fillerGap(match),
  },
];

const runFillerRules = (
  text: string,
  dictionaryTerms: readonly string[],
  startsSentence: boolean,
  strictness: LocalStyleStrictness,
  trace: string[],
): string => {
  let out = text;
  for (const {
    ruleId,
    pattern,
    leadingOnly,
    extendStart,
    replacement,
  } of FILLER_RULES) {
    if (leadingOnly && !startsSentence) continue;
    out = applyRule(
      out,
      {
        ruleId,
        category: "filler",
        pattern,
        priority: 60,
        confidence: 0.9,
        replacement: replacement ?? (() => ""),
        extendStart,
      },
      dictionaryTerms,
      strictness,
      trace,
    );
  }
  return out;
};

const STUTTER_RULE: PatternRule = {
  ruleId: "stutter.repeated-word",
  category: "stutter",
  pattern: REPEATED_WORD_RE,
  priority: 65,
  confidence: 0.9,
  replacement: (match) => {
    const word = match[1] ?? "";
    if (isSpokenNumberWord(word) || isGrammaticalDoubling(word)) return null;
    return word;
  },
};

/**
 * A dictation that corrects itself in the middle of a phrase leaves the phrase
 * twice: "send it to john no wait send it to jane" keeps the second half only
 * after the first is cut, and the seam reads "send it to send it to jane". A
 * verbatim repeat of two to four words is that seam and nothing else, so it
 * collapses to one copy. A token walk keeps the work linear, which a back
 * reference cannot promise.
 */
const normalizeWord = (word: string): string =>
  word.toLowerCase().replaceAll(/[^\p{L}\p{N}']/gu, "");

const offsetsOf = (parts: readonly string[]): number[] => {
  const offsets: number[] = [];
  let cursor = 0;
  for (const part of parts) {
    offsets.push(cursor);
    cursor += part.length;
  }
  return offsets;
};

/**
 * The character range a repeat at this position would delete. The second copy
 * can close the sentence the first copy leaves open, and cutting it wholesale
 * dropped the mark and joined the next sentence onto the seam, so a terminator
 * at the end of the cut stays where it is.
 */
const cutRangeOf = (
  repeat: PhraseRepeat,
  offsets: readonly number[],
  parts: readonly string[],
): { cutStart: number; cutEnd: number } => {
  const cutStart = offsets[repeat.index * 2 + repeat.size * 2 - 1] ?? 0;
  const lastCut = repeat.index * 2 + repeat.size * 2 - 1 + repeat.size * 2 - 1;
  const cutEnd = (offsets[lastCut] ?? 0) + (parts[lastCut]?.length ?? 0);
  return {
    cutStart,
    cutEnd: cutEnd - trailingTerminatorLength(parts[lastCut] ?? ""),
  };
};

type PhraseRepeat = { index: number; size: number };

/**
 * Looks for the longest verbatim repeat, four words down to two, that no
 * protected span covers. Offsets are needed here because a quoted phrase is one
 * span, and a repeat half inside it must stay untouched, exactly as the
 * single-word stutter rule leaves it alone.
 */
type RepeatSearch = {
  words: readonly string[];
  parts: readonly string[];
  offsets: readonly number[];
  spans: readonly ProtectedSpan[];
};

const isCollapsibleRepeat = (
  search: RepeatSearch,
  index: number,
  size: number,
): boolean => {
  const { words, parts, offsets, spans } = search;
  const first = words.slice(index, index + size).map(normalizeWord);
  const second = words.slice(index + size, index + size * 2).map(normalizeWord);
  if (first.some((word) => word.length === 0)) return false;
  if (first.join(" ") !== second.join(" ")) return false;
  // A repeated run of spoken number words is a value the speaker said twice,
  // not a stutter: "my access code is one two one two" is a code, and the
  // cardinal rules do not rejoin a pair that the collapse removed. The
  // single-word rule already leaves number words alone for the same reason.
  if (first.every((word) => isSpokenNumberWord(word))) return false;
  // A dictated paragraph break or a sentence end is a boundary the speaker put
  // there, so the same words on either side of it are two statements, not one
  // repeat. "Buy milk. Buy milk." keeps both sentences.
  const seam = parts[index * 2 + size * 2 - 1] ?? "";
  if (seam.includes("\n") || /[.!?\u2026\u3002\uFF01\uFF1F]/u.test(seam)) {
    return false;
  }
  // The terminator sits inside the last word of the first copy, not in the
  // separator: "Buy milk. Buy milk." splits as "milk." + " " + "Buy".
  const lastWord = words[index + size - 1] ?? "";
  if (/[.!?\u2026\u3002\uFF01\uFF1F]$/u.test(lastWord)) return false;
  const { cutStart, cutEnd } = cutRangeOf({ index, size }, offsets, parts);
  return !spans.some((span) => span.start < cutEnd && cutStart < span.end);
};

/** Longest repeat first, so a seam collapses to the fewest words. */
const REPEAT_SIZES = [4, 3, 2] as const;

/**
 * Every repeat the text holds, left to right and non-overlapping. Walking the
 * words once keeps a stuck loop linear: the earlier shape rescanned the whole
 * dictation for a four-word repeat before it looked at a three-word one, so a
 * phrase repeated a thousand times cost a thousand full scans.
 */
const collectPhraseRepeats = (search: RepeatSearch): PhraseRepeat[] => {
  const { words } = search;
  const repeats: PhraseRepeat[] = [];
  let index = 0;
  while (index + REPEAT_SIZES[0] <= words.length) {
    const size = REPEAT_SIZES.find(
      (candidate) =>
        index + candidate * 2 <= words.length &&
        isCollapsibleRepeat(search, index, candidate),
    );
    if (size === undefined) {
      index += 1;
      continue;
    }
    repeats.push({ index, size });
    index += size * 2;
  }
  return repeats;
};

type Cut = { cutStart: number; cutEnd: number };

/** The text with every cut range removed. Cuts ascend and do not overlap. */
const textOutsideCuts = (text: string, cuts: ReadonlyArray<Cut>): string => {
  let out = "";
  let cursor = 0;
  for (const cut of cuts) {
    out += text.slice(cursor, cut.cutStart);
    cursor = cut.cutEnd;
  }
  return out + text.slice(cursor);
};

/**
 * Move every span that starts after a cut back by the characters the cuts
 * removed. Both lists ascend, so one cursor walks them together instead of
 * rescanning every cut for every span.
 */
const shiftSpans = (
  spans: readonly ProtectedSpan[],
  cuts: ReadonlyArray<{ cutStart: number; cutEnd: number }>,
): ProtectedSpan[] => {
  let cursor = 0;
  let removed = 0;
  return spans.map((span) => {
    while (cursor < cuts.length && (cuts[cursor]?.cutEnd ?? 0) <= span.start) {
      const cut = cuts[cursor];
      removed += cut.cutEnd - cut.cutStart;
      cursor += 1;
    }
    return removed
      ? { ...span, start: span.start - removed, end: span.end - removed }
      : span;
  });
};

/**
 * Collapses a dictated phrase the speaker repeated. One walk collects every
 * repeat, one pass drops them, and a second walk catches a repeat the first cut
 * exposed, so the cost stays close to one scan of the dictation.
 */
const collapseRepeatedPhrase = (
  text: string,
  dictionaryTerms: readonly string[],
): string => {
  let out = text;
  let spans = findProtectedSpans(out, dictionaryTerms);
  for (;;) {
    // The split is read again each round, because a cut can end inside a word:
    // the terminator that closes the sentence outlives the copy that held it.
    const parts = out.split(/(\s+)/u);
    const offsets = offsetsOf(parts);
    const words = parts.filter((_, index) => index % 2 === 0);
    const repeats = collectPhraseRepeats({ words, parts, offsets, spans });
    if (repeats.length === 0) return out;
    const cuts = repeats.map((repeat) => cutRangeOf(repeat, offsets, parts));
    spans = shiftSpans(spans, cuts);
    out = textOutsideCuts(out, cuts);
  }
};

const SELF_CORRECTION_RULES: ReadonlyArray<PatternRule> = [
  {
    ruleId: "self-correction.unpunctuated",
    category: "self-correction",
    pattern: SELF_CORRECTION_UNPUNCTUATED_RE,
    priority: 100,
    confidence: 0.85,
    allowProtected: true,
    replacement: (match) =>
      isSelfCorrection(match[1] ?? "", match[3] ?? "", match[2] ?? "")
        ? (match[3] ?? null)
        : null,
  },
  {
    ruleId: "self-correction.precise",
    category: "self-correction",
    pattern: SELF_CORRECTION_PRECISE_RE,
    priority: 100,
    confidence: 0.85,
    allowProtected: true,
    replacement: (match) =>
      selfCorrectionHead(match[0], match.index, match.input ?? ""),
  },
];

const SELF_CORRECTION_PROTECTED_KINDS: ReadonlySet<ProtectedSpanKind> = new Set(
  ["quoted", "code", "dictionary"],
);

const runSelfCorrectionRules = (
  text: string,
  dictionaryTerms: readonly string[],
  strictness: LocalStyleStrictness,
  trace: string[],
): string => {
  let out = text;
  const floor = localStyleConfidenceFloor(strictness, "self-correction");
  for (const rule of SELF_CORRECTION_RULES) {
    const spans = lazyProtectedSpans(out, dictionaryTerms);
    const edits = collectPatternEdits(out, spans, rule).filter(
      (edit) =>
        !overlapsKind(
          edit.start,
          edit.end,
          spans(),
          SELF_CORRECTION_PROTECTED_KINDS,
        ),
    );
    const result = applyLocalEdits(out, edits, floor);
    out = result.text;
    if (result.applied.length > 0) trace.push(rule.ruleId);
  }
  return out;
};

type SpokenPunctuationEntry = {
  phrase: string;
  replacement: string;
  ambiguous?: boolean;
};

const SPOKEN_PUNCTUATION_ENTRIES: ReadonlyArray<SpokenPunctuationEntry> = [
  // "we added a new paragraph to the report" names part of a document, so the
  // phrase takes the same noun guard as "new line".
  { phrase: "new paragraph", replacement: "\n\n", ambiguous: true },
  { phrase: "new line", replacement: "\n", ambiguous: true },
  // "a question mark over the budget" is ordinary prose, so these names take
  // the same noun guard as "period" and "comma".
  { phrase: "question mark", replacement: "?", ambiguous: true },
  { phrase: "exclamation mark", replacement: "!", ambiguous: true },
  { phrase: "exclamation point", replacement: "!", ambiguous: true },
  { phrase: "full stop", replacement: ".", ambiguous: true },
  { phrase: "open parenthesis", replacement: "(" },
  { phrase: "close parenthesis", replacement: ")" },
  { phrase: "open paren", replacement: "(" },
  { phrase: "close paren", replacement: ")" },
  { phrase: "open bracket", replacement: "[" },
  { phrase: "close bracket", replacement: "]" },
  { phrase: "open brace", replacement: "{" },
  { phrase: "close brace", replacement: "}" },
  { phrase: "forward slash", replacement: "/" },
  { phrase: "back slash", replacement: "\\" },
  { phrase: "backslash", replacement: "\\" },
  { phrase: "underscore", replacement: "_" },
  { phrase: "asterisk", replacement: "*" },
  { phrase: "ampersand", replacement: "&" },
  { phrase: "plus sign", replacement: "+" },
  { phrase: "equals sign", replacement: "=" },
  { phrase: "at sign", replacement: "@" },
  { phrase: "hash tag", replacement: "#" },
  { phrase: "hashtag", replacement: "#" },
  { phrase: "dollar sign", replacement: "$" },
  { phrase: "euro sign", replacement: "€" },
  { phrase: "pound sign", replacement: "£" },
  { phrase: "percent sign", replacement: "%" },
  { phrase: "open quote", replacement: '"' },
  { phrase: "close quote", replacement: '"' },
  { phrase: "end quote", replacement: '"' },
  { phrase: "semi colon", replacement: ";" },
  { phrase: "semicolon", replacement: ";" },
  { phrase: "comma", replacement: ",", ambiguous: true },
  { phrase: "period", replacement: ".", ambiguous: true },
  { phrase: "colon", replacement: ":", ambiguous: true },
  { phrase: "smiley face emoji", replacement: "🙂" },
  { phrase: "smiling face emoji", replacement: "🙂" },
  { phrase: "thumbs up emoji", replacement: "\u{1F44D}" },
  { phrase: "thumbs down emoji", replacement: "👎" },
  { phrase: "heart emoji", replacement: "\u2764\uFE0F" },
  { phrase: "check mark emoji", replacement: "\u2705" },
  { phrase: "wink emoji", replacement: "\u{1F609}" },
  { phrase: "laughing emoji", replacement: "\u{1F602}" },
  { phrase: "sad emoji", replacement: "\u{1F641}" },
  { phrase: "fire emoji", replacement: "\u{1F525}" },
  { phrase: "rocket emoji", replacement: "\u{1F680}" },
  { phrase: "party emoji", replacement: "\u{1F389}" },
  { phrase: "star emoji", replacement: "\u2B50" },
];

const SPOKEN_PUNCTUATION_BY_PHRASE: ReadonlyMap<
  string,
  SpokenPunctuationEntry
> = new Map(SPOKEN_PUNCTUATION_ENTRIES.map((entry) => [entry.phrase, entry]));

const spokenPhraseSource = (phrase: string): string =>
  phrase
    .split(" ")
    .map(escapeRegExp)
    .join(String.raw`\s+`);

const SPOKEN_PUNCTUATION_RE = new RegExp(
  String.raw`\b(?:${[...SPOKEN_PUNCTUATION_ENTRIES]
    .map((entry) => entry.phrase)
    .sort((left, right) => right.length - left.length)
    .map(spokenPhraseSource)
    .join("|")})\b`,
  "giu",
);

/** Words that turn "period" or "comma" into an ordinary noun. */
const AMBIGUOUS_PUNCTUATION_BEFORE: ReadonlySet<string> = new Set([
  "a",
  "an",
  "another",
  "any",
  "brief",
  "each",
  "every",
  "final",
  "full",
  "his",
  "her",
  "its",
  "last",
  "long",
  "my",
  "new",
  "next",
  "old",
  "one",
  "our",
  "same",
  "short",
  "that",
  "the",
  "their",
  "these",
  "this",
  "those",
  "whole",
  "your",
]);

/** Words that show the noun is being used in its ordinary sense. */
const AMBIGUOUS_PUNCTUATION_AFTER: ReadonlySet<string> = new Set([
  "after",
  "before",
  "delimited",
  "in",
  "of",
  "separated",
  "spliced",
]);

const lowercaseWordBefore = (text: string, index: number): string => {
  let end = index;
  while (end > 0 && /\s/u.test(text[end - 1] ?? "")) end -= 1;
  let start = end;
  while (start > 0 && /[\p{L}\p{N}'’]/u.test(text[start - 1] ?? "")) {
    start -= 1;
  }
  return text.slice(start, end).toLowerCase();
};

const lowercaseWordAfter = (text: string, end: number): string => {
  let start = end;
  while (start < text.length && /\s/u.test(text[start] ?? "")) start += 1;
  let stop = start;
  while (stop < text.length && /[\p{L}\p{N}'’]/u.test(text[stop] ?? "")) {
    stop += 1;
  }
  return text.slice(start, stop).toLowerCase();
};

const SPOKEN_PUNCTUATION_RULE: PatternRule = {
  ruleId: "spoken-punctuation",
  category: "spoken-punctuation",
  pattern: SPOKEN_PUNCTUATION_RE,
  priority: 70,
  confidence: 0.85,
  replacement: (match) => {
    const key = match[0].toLowerCase().replace(/\s+/g, " ");
    const entry = SPOKEN_PUNCTUATION_BY_PHRASE.get(key);
    if (!entry) return null;
    if (!entry.ambiguous) return entry.replacement;
    const before = lowercaseWordBefore(match.input, match.index);
    const after = lowercaseWordAfter(
      match.input,
      match.index + match[0].length,
    );
    if (AMBIGUOUS_PUNCTUATION_BEFORE.has(before)) return null;
    if (AMBIGUOUS_PUNCTUATION_AFTER.has(after)) return null;
    return entry.replacement;
  },
};

// ---------------------------------------------------------------------------
// Spelling and grammar
// ---------------------------------------------------------------------------

const SPELLING_FIXES: ReadonlyArray<readonly [string, string]> = [
  ["accomodate", "accommodate"],
  ["acheive", "achieve"],
  ["adress", "address"],
  ["adn", "and"],
  ["alot", "a lot"],
  ["amoung", "among"],
  ["apparantly", "apparently"],
  ["arguement", "argument"],
  ["basicly", "basically"],
  ["becuase", "because"],
  ["begining", "beginning"],
  ["beleive", "believe"],
  ["buisness", "business"],
  ["calender", "calendar"],
  ["cemetary", "cemetery"],
  ["commitee", "committee"],
  ["definately", "definitely"],
  ["diffrent", "different"],
  ["enviroment", "environment"],
  ["excercise", "exercise"],
  ["existance", "existence"],
  ["experiance", "experience"],
  ["familar", "familiar"],
  ["finaly", "finally"],
  ["foriegn", "foreign"],
  ["freind", "friend"],
  ["gaurd", "guard"],
  ["goverment", "government"],
  ["grammer", "grammar"],
  ["happend", "happened"],
  ["harrass", "harass"],
  ["immediatly", "immediately"],
  ["independant", "independent"],
  ["intrest", "interest"],
  ["knowlege", "knowledge"],
  ["langauge", "language"],
  ["lenght", "length"],
  ["libary", "library"],
  ["lisence", "license"],
  ["maintainance", "maintenance"],
  ["mananger", "manager"],
  ["millenium", "millennium"],
  ["mispell", "misspell"],
  ["neccessary", "necessary"],
  ["noticable", "noticeable"],
  ["occassion", "occasion"],
  ["occured", "occurred"],
  ["occurence", "occurrence"],
  ["oppurtunity", "opportunity"],
  ["orginal", "original"],
  ["particulary", "particularly"],
  ["payed", "paid"],
  ["posession", "possession"],
  ["prefered", "preferred"],
  ["probaly", "probably"],
  ["publically", "publicly"],
  ["realy", "really"],
  ["recieve", "receive"],
  ["recomend", "recommend"],
  ["refered", "referred"],
  ["responsibilty", "responsibility"],
  ["resturant", "restaurant"],
  ["seperate", "separate"],
  ["strenght", "strength"],
  ["succesful", "successful"],
  ["supercede", "supersede"],
  ["suprise", "surprise"],
  ["teh", "the"],
  ["tendancy", "tendency"],
  ["thier", "their"],
  ["tommorow", "tomorrow"],
  ["truely", "truly"],
  ["unecessary", "unnecessary"],
  ["untill", "until"],
  ["usefull", "useful"],
  ["usualy", "usually"],
  ["vaccum", "vacuum"],
  ["wheather", "weather"],
  ["whereever", "wherever"],
  ["wich", "which"],
  ["wierd", "weird"],
  ["writting", "writing"],
];

const SPELLING_FIX_BY_MISSPELLING = new Map(SPELLING_FIXES);

const SPELLING_RE = new RegExp(
  String.raw`\b(?:${SPELLING_FIXES.map(([misspelling]) => misspelling)
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
    .join("|")})\b`,
  "giu",
);

const SPELLING_RULE: PatternRule = {
  ruleId: "grammar.spelling",
  category: "spelling",
  pattern: SPELLING_RE,
  priority: 50,
  confidence: 0.9,
  replacement: (match) => {
    const fix = SPELLING_FIX_BY_MISSPELLING.get(match[0].toLowerCase());
    return fix ? matchCase(match[0], fix) : null;
  },
};

const agreementRules = (
  startsSentence: boolean,
): ReadonlyArray<PatternRule> => {
  // A chunk that continues a sentence does not open a clause at its first word,
  // so the demonstrative there may still be the object of the verb before it.
  const opensClauseHere = (text: string, index: number): boolean =>
    index === 0 ? startsSentence : opensClause(text, index);
  return [
    {
      ruleId: "grammar.could-of",
      category: "grammar",
      pattern: /\b(could|would|should|must|might)\s+of\b/giu,
      priority: 45,
      confidence: 0.95,
      replacement: (match) => `${match[1] ?? ""} have`,
    },
    {
      ruleId: "grammar.third-person-dont",
      category: "grammar",
      pattern: /\b(he|she|it)\s+don't\b/giu,
      priority: 45,
      confidence: 0.9,
      replacement: (match) => `${match[1] ?? ""} doesn't`,
    },
    {
      ruleId: "grammar.past-was",
      category: "grammar",
      pattern: /\b(they|we|you)\s+was\b/giu,
      priority: 45,
      confidence: 0.9,
      replacement: (match) => `${match[1] ?? ""} were`,
    },
    {
      ruleId: "grammar.there-is-plural",
      category: "grammar",
      pattern:
        /\bthere\s+is\s+(many|several|multiple|two|three|four|five|six|seven|eight|nine|ten)\b/giu,
      priority: 45,
      confidence: 0.85,
      replacement: (match) => `there are ${match[1] ?? ""}`,
    },
    {
      ruleId: "grammar.demonstrative-plural",
      category: "grammar",
      pattern: /\b(these|those)\s+(is|was)\b/giu,
      priority: 45,
      confidence: 0.9,
      replacement: (match) =>
        `${match[1] ?? ""} ${match[2]?.toLowerCase() === "is" ? "are" : "were"}`,
    },
    {
      // Only the plain agreement error is repaired. "that were" is also the
      // irrealis form, as in "I wish that were true", and the subjunctive is
      // correct English, so the rule leaves it alone.
      ruleId: "grammar.this-singular",
      category: "grammar",
      pattern: /\b(this)\s+are\b/giu,
      priority: 45,
      confidence: 0.85,
      // "People who do this are welcome" is right, because "this" is the object
      // of "do" and "are" agrees with "people". Only a demonstrative that opens
      // a clause is the subject of the verb.
      replacement: (match) =>
        opensClauseHere(match.input ?? "", match.index)
          ? `${match[1] ?? ""} is`
          : null,
    },
    {
      // "that are" is usually a relative clause, as in "the files that are
      // empty", where "that" is a pronoun for the plural noun and the verb is
      // already right. A relative clause cannot open a sentence, so the rewrite
      // only runs where one cannot start: the beginning of the chunk when the
      // chunk opens a sentence, or directly after a sentence terminator. A chunk
      // that continues a sentence is not a start, which the chunker cuts at.
      ruleId: "grammar.that-singular",
      category: "grammar",
      pattern: startsSentence
        ? /(?<=^|[.!?\u2026\u3002\uFF01\uFF1F]\s)(that)\s+are\b/giu
        : /(?<=[.!?\u2026\u3002\uFF01\uFF1F]\s)(that)\s+are\b/giu,
      priority: 45,
      confidence: 0.85,
      replacement: (match) => `${match[1] ?? ""} is`,
    },
  ];
};

const COMPARATIVE_OBJECTS = new Set([
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
  "hundred",
  "thousand",
  "million",
  "billion",
  "half",
  "double",
  "twice",
  "me",
  "him",
  "her",
  "us",
  "them",
  "that",
  "this",
  "it",
  // A determiner alone is not evidence of a comparison. "then a year later"
  // and "then the next one" sequence events, and "harder then a year later"
  // is a temporal clause, so the rewrite stays off there. A missed "than a
  // hotel" reads correctly; a rewritten temporal clause does not.
  "i",
  "we",
  "you",
  "they",
  "he",
  "she",
  "before",
  "ever",
  "expected",
  "what",
  "when",
  "now",
  "last",
  "yesterday",
  "today",
]);

const WORD_CONFUSION_RULES: ReadonlyArray<PatternRule> = [
  {
    // A comparison needs an object: "more then that", "older then me". Without
    // one, "then" is sequencing a second action ("try harder then take a break")
    // and rewriting it to "than" is the error this rule exists to prevent.
    ruleId: "grammar.comparative-then",
    category: "grammar",
    pattern:
      /\b(more|less|greater|better|worse|rather|other|fewer|larger|smaller|older|younger|higher|lower|faster|slower|easier|harder|sooner|later)\s+then\b/giu,
    priority: 44,
    confidence: 0.9,
    replacement: (match) => {
      const object = /^\s+([\p{L}\p{N}']+)/u.exec(
        match.input.slice(match.index + match[0].length),
      )?.[1];
      if (!object) return null;
      // "then I'd hoped" still compares against "I", so the pronoun is read
      // before its contraction suffix.
      const head = object.split("'")[0] ?? "";
      if (!/^\d/u.test(head) && !COMPARATIVE_OBJECTS.has(head.toLowerCase())) {
        return null;
      }
      return `${match[1] ?? ""} than`;
    },
  },
  {
    ruleId: "grammar.too-much",
    category: "grammar",
    pattern:
      /\bto\s+(much|many|late|early|big|small|fast|slow|long|short|expensive|cheap|often|far)\b/giu,
    priority: 44,
    confidence: 0.85,
    replacement: (match) => `too ${match[1] ?? ""}`,
  },
  {
    ruleId: "grammar.there-their",
    category: "grammar",
    pattern: /\btheir\s+(is|are|was|were)\b/giu,
    priority: 44,
    confidence: 0.9,
    replacement: (match) => `there ${match[1] ?? ""}`,
  },
  {
    ruleId: "grammar.theyre-there",
    category: "grammar",
    pattern:
      /\bthere\s+(going|coming|doing|making|taking|trying|working|looking|planning|using)\b/giu,
    priority: 44,
    confidence: 0.8,
    replacement: (match) => `they're ${match[1] ?? ""}`,
  },
  {
    ruleId: "grammar.youre-your",
    category: "grammar",
    pattern:
      /\byour\s+(welcome|going|the|a|an|not|kidding|absolutely|probably|definitely)\b/giu,
    priority: 44,
    confidence: 0.8,
    replacement: (match) => `you're ${match[1] ?? ""}`,
  },
  {
    ruleId: "grammar.its-it-is",
    category: "grammar",
    pattern:
      /\bits\s+(a|an|the|not|going|been|really|very|just|about|time|okay|fine|possible|important|clear|worth)\b/giu,
    priority: 44,
    confidence: 0.75,
    replacement: (match) => {
      const word = (match[1] ?? "").toLowerCase();
      // "its time has come" is possessive. Only "it is time to ..." reads as a
      // contraction, so "time" needs the infinitive that follows it.
      if (word === "time") {
        const rest = match.input.slice(match.index + match[0].length);
        if (!/^\s+to\b/iu.test(rest)) return null;
      }
      return `it's ${match[1] ?? ""}`;
    },
  },
];

/** Auxiliaries before a subject that make its verb part of a question. */
const AUXILIARIES_BEFORE_SUBJECT: ReadonlySet<string> = new Set([
  "do",
  "does",
  "did",
  "have",
  "has",
  "had",
  "will",
  "would",
  "can",
  "could",
  "should",
  "may",
  "might",
  "must",
  "shall",
]);

/** The auxiliaries that take a past participle, so a verb after them agrees. */
const PERFECT_AUXILIARIES: ReadonlySet<string> = new Set([
  "have",
  "has",
  "had",
]);

/** The word immediately before `index`, lowercased, or "" at a boundary. */
const previousWord = (text: string, index: number): string => {
  let end = index;
  while (end > 0 && /\s/u.test(text.charAt(end - 1))) end -= 1;
  let start = end;
  while (start > 0 && !/\s/u.test(text.charAt(start - 1))) start -= 1;
  return text.slice(start, end).toLowerCase();
};

/**
 * Tense and pronoun case. These are context repairs rather than spelling: the
 * speaker used a real word, but the sentence needs a different form of it.
 */
const TENSE_RULES: ReadonlyArray<PatternRule> = [
  {
    ruleId: "grammar.irregular-past",
    category: "grammar",
    pattern: /\b(I|we|you|they|he|she|it)\s+seen\b/giu,
    priority: 45,
    confidence: 0.9,
    replacement: (match) =>
      AUXILIARIES_BEFORE_SUBJECT.has(
        previousWord(match.input ?? "", match.index),
      )
        ? null
        : `${match[1] ?? ""} saw`,
  },
  {
    ruleId: "grammar.have-went",
    category: "grammar",
    pattern: /\b(have|has|had)\s+went\b/giu,
    priority: 45,
    confidence: 0.95,
    replacement: (match) => `${match[1] ?? ""} gone`,
  },
  {
    ruleId: "grammar.subject-have",
    category: "grammar",
    pattern: /\b(he|she|it)\s+have\b/giu,
    priority: 45,
    confidence: 0.9,
    replacement: (match) =>
      AUXILIARIES_BEFORE_SUBJECT.has(
        previousWord(match.input ?? "", match.index),
      )
        ? null
        : `${match[1] ?? ""} has`,
  },
  {
    ruleId: "grammar.subject-has",
    category: "grammar",
    pattern: /\b(I|we|you|they)\s+has\b/giu,
    priority: 45,
    confidence: 0.9,
    replacement: (match) =>
      AUXILIARIES_BEFORE_SUBJECT.has(
        previousWord(match.input ?? "", match.index),
      )
        ? null
        : `${match[1] ?? ""} have`,
  },
  {
    ruleId: "grammar.past-done",
    category: "grammar",
    pattern: /\bI\s+done\b/gu,
    priority: 45,
    confidence: 0.9,
    replacement: (match) =>
      AUXILIARIES_BEFORE_SUBJECT.has(
        previousWord(match.input ?? "", match.index),
      )
        ? null
        : "I did",
  },
  {
    // "if he were" and "I wish she were" are subjunctive, which is correct.
    ruleId: "grammar.singular-were",
    category: "grammar",
    pattern: /\b(he|she|it)\s+were\b/giu,
    priority: 45,
    confidence: 0.85,
    replacement: (match) => {
      const before = (match.input ?? "").slice(0, match.index).toLowerCase();
      const subjunctive =
        /\b(?:if|though|unless|as|wish|suppose|supposing)(?:\s+\w+){0,2}\s*$/u.test(
          before,
        );
      return subjunctive ? null : `${match[1] ?? ""} was`;
    },
  },
];

const OBJECT_PRONOUN_RULE: PatternRule = {
  ruleId: "grammar.object-pronoun",
  category: "grammar",
  pattern:
    /\b(between|with|for|to|from|at|about|of)\s+(you|him|her|us|them)\s+and\s+I\b/giu,
  priority: 46,
  confidence: 0.9,
  replacement: (match) => `${match[1] ?? ""} ${match[2] ?? ""} and me`,
};

const SUBJECT_PRONOUN: Readonly<Record<string, string>> = {
  him: "he",
  her: "she",
  them: "they",
};

const SUBJECT_PRONOUN_RULE: PatternRule = {
  ruleId: "grammar.subject-pronoun",
  category: "grammar",
  pattern:
    /(^|[.!?]\s+)(?:me\s+and\s+(him|her|them)|(him|her|them)\s+and\s+me)\b/gimu,
  priority: 46,
  confidence: 0.9,
  replacement: (match) => {
    const prefix = match[1] ?? "";
    const other = (match[2] ?? match[3] ?? "").toLowerCase();
    const subject = SUBJECT_PRONOUN[other] ?? "they";
    return `${prefix}${subject} and I`;
  },
};

/** Fixed phrases a speaker says with the wrong word, not the wrong spelling. */
const CONTEXT_IDIOM_RULES: ReadonlyArray<PatternRule> = [
  {
    ruleId: "grammar.could-care-less",
    category: "grammar",
    pattern: /\bcould\s+care\s+less\b/giu,
    priority: 44,
    confidence: 0.9,
    replacement: () => "couldn't care less",
  },
  {
    ruleId: "grammar.intents-and-purposes",
    category: "grammar",
    pattern: /\bfor\s+all\s+intensive\s+purposes\b/giu,
    priority: 44,
    confidence: 0.95,
    replacement: () => "for all intents and purposes",
  },
  {
    ruleId: "grammar.supposably",
    category: "grammar",
    pattern: /\bsupposably\b/giu,
    priority: 44,
    confidence: 0.95,
    replacement: () => "supposedly",
  },
  {
    ruleId: "grammar.irregardless",
    category: "grammar",
    pattern: /\birregardless\b/giu,
    priority: 44,
    confidence: 0.95,
    replacement: () => "regardless",
  },
];

const AN_EXCEPTIONS: ReadonlySet<string> = new Set([
  "unicorn",
  "union",
  "unique",
  "unit",
  "united",
  "universal",
  "universe",
  "university",
  "uranium",
  "url",
  "usb",
  "use",
  "used",
  "useful",
  "usefully",
  "useless",
  "user",
  "users",
  "using",
  "usual",
  "usually",
  "usage",
  "usable",
  "utensil",
  "utility",
  "ubiquitous",
  "ufo",
  "uk",
  "ukulele",
  "unanimous",
  "uniform",
  "unify",
  "unilateral",
  "unison",
  "utopia",
  "utopian",
  "euro",
  "european",
  "ewe",
  "one",
  "once",
]);

const AN_REQUIRED: ReadonlySet<string> = new Set([
  "heir",
  "heirs",
  "honest",
  "honestly",
  "honor",
  "honour",
  "hour",
  "hourly",
  "hours",
]);

/**
 * The article follows the sound, not the letter. A "u" word is /juː/ as in
 * "user" or /ʌ/ as in "umbrella", and no spelling rule separates the two, so a
 * word in neither list is left alone rather than guessed at. Guessing wrote
 * "an useful feature", which is worse than the dictation it replaced.
 */
const startsWithVowelSound = (word: string): boolean | null => {
  const lower = word.toLowerCase();
  if (AN_EXCEPTIONS.has(lower)) return false;
  if (AN_REQUIRED.has(lower)) return true;
  // "eu" and "ewe" are /juː/ in English: euro, eulogy, ewe.
  if (/^(?:eu|ewe)/u.test(lower)) return false;
  if (lower.startsWith("u")) return null;
  return /^[aeiou]/u.test(lower);
};

const isAcronym = (word: string): boolean =>
  word.length >= 2 && word === word.toUpperCase() && /^[A-Z]+$/u.test(word);

const ARTICLE_RULE: PatternRule = {
  ruleId: "grammar.article",
  category: "grammar",
  pattern: /\b(a|an)\s+([a-z][\w'-]*)/giu,
  priority: 40,
  confidence: 0.8,
  replacement: (match) => {
    const article = match[1] ?? "";
    const word = match[2] ?? "";
    if (!word || isAcronym(word) || /\d/u.test(word)) return null;
    const needsAn = startsWithVowelSound(word);
    if (needsAn === null) return null;
    const hasAn = article.toLowerCase() === "an";
    if (needsAn === hasAn) return null;
    return `${matchCase(article, needsAn ? "an" : "a")} ${word}`;
  },
};

// ---------------------------------------------------------------------------
// Punctuation, concision, register and regional spelling
// ---------------------------------------------------------------------------

const QUARTER_RULE: PatternRule = {
  ruleId: "punctuation.quarter",
  category: "punctuation",
  pattern: /\bq\s+(one|two|three|four)\b/giu,
  priority: 55,
  confidence: 0.9,
  replacement: (match) => {
    const digit = { one: "1", two: "2", three: "3", four: "4" }[
      (match[1] ?? "").toLowerCase()
    ];
    return digit ? `Q${digit}` : null;
  },
};

const PUNCTUATION_RULES: ReadonlyArray<PatternRule> = [
  {
    ruleId: "punctuation.pronoun-i",
    category: "punctuation",
    pattern: /(?<![\p{L}\p{N}'’-])i(?![\p{L}\p{N}.-])/gu,
    priority: 30,
    confidence: 0.95,
    replacement: () => "I",
  },
  {
    ruleId: "punctuation.space-before",
    category: "punctuation",
    pattern: /(?<=[^\s\d])\s+([,.!?;:])/gu,
    priority: 30,
    confidence: 0.9,
    replacement: (match) => match[1] ?? "",
  },
  {
    ruleId: "punctuation.space-after-open",
    category: "punctuation",
    pattern: /([([])\s+/gu,
    priority: 30,
    confidence: 0.85,
    replacement: (match) => match[1] ?? "",
  },
  {
    ruleId: "punctuation.space-before-close",
    category: "punctuation",
    pattern: /(?<!\s)\s+(?=[)\]])/gu,
    priority: 30,
    confidence: 0.85,
    replacement: () => "",
  },
  {
    ruleId: "punctuation.collapse-spaces",
    category: "punctuation",
    pattern: /[ \t]{2,}/gu,
    priority: 20,
    confidence: 0.95,
    replacement: () => " ",
  },
  {
    ruleId: "punctuation.space-around-newline",
    category: "punctuation",
    pattern: /(?<![ \t])[ \t]*\n[ \t]*/gu,
    priority: 20,
    confidence: 0.95,
    replacement: () => "\n",
  },
  {
    ruleId: "punctuation.collapse-newlines",
    category: "punctuation",
    pattern: /\n{3,}/gu,
    priority: 20,
    confidence: 0.95,
    replacement: () => "\n\n",
  },
];

/**
 * Capitalize a sentence start even when the speaker's next word arrived
 * lowercase. The shared splitter requires a capital to see a boundary, so
 * without this a dictation of "buy milk. call mom." stayed one sentence and
 * every multi-sentence format folded it into one. Abbreviations are left alone
 * because "e.g. this" is not a new sentence.
 */
const capitalEdit = (start: number, letter: string): LocalEdit => ({
  start,
  end: start + 1,
  replacement: letter.toUpperCase(),
  ruleId: "punctuation.sentence-capital",
  category: "punctuation",
  priority: 32,
  confidence: 0.9,
});

/** A capital edit, unless the character it changes sits in a protected span. */
const pushCapitalEdit = (
  edits: LocalEdit[],
  spans: readonly ProtectedSpan[],
  start: number,
  letter: string,
): void => {
  if (isProtectedIndex(spans, start)) return;
  edits.push(capitalEdit(start, letter));
};

const terminatorCapitalEdits = (
  text: string,
  spans: readonly ProtectedSpan[],
  edits: LocalEdit[],
): void => {
  for (const match of text.matchAll(/([.!?…。！？])(\s+)([a-z])/gu)) {
    const terminatorIndex = match.index;
    if (isProtectedIndex(spans, terminatorIndex)) continue;
    if (match[1] === "." && isAbbreviationDot(text, terminatorIndex)) continue;
    pushCapitalEdit(
      edits,
      spans,
      terminatorIndex + 1 + match[2].length,
      match[3],
    );
  }
};

const paragraphCapitalEdits = (
  text: string,
  spans: readonly ProtectedSpan[],
  edits: LocalEdit[],
): void => {
  // A dictated paragraph break starts a sentence and carries no terminator.
  // The newline is required, so "9 a.m." keeps its lower case m.
  for (const match of text.matchAll(/\n(?:[ \t]*\n)?[ \t]*([a-z])/gu)) {
    pushCapitalEdit(
      edits,
      spans,
      (match.index ?? 0) + match[0].length - 1,
      match[1],
    );
  }
};

const sentenceCapitalizationEdits = (
  text: string,
  spans: readonly ProtectedSpan[] = [],
  capitaliseFirst = true,
): LocalEdit[] => {
  const edits: LocalEdit[] = [];
  const first = /^(\s*)([a-z])/u.exec(text);
  if (first && capitaliseFirst) {
    pushCapitalEdit(edits, spans, first[1].length, first[2]);
  }
  terminatorCapitalEdits(text, spans, edits);
  paragraphCapitalEdits(text, spans, edits);
  return edits;
};

const LEADING_GREETING_RE = /^(?:hey|hi|hello|okay|ok|so|well)[,\s]+/iu;

const QUESTION_MARK_EDIT = {
  ruleId: "punctuation.question-mark",
  category: "punctuation",
  priority: 33,
  confidence: 0.8,
} as const;

const isQuestionSentence = (raw: string): boolean =>
  opensQuestionText(raw.replace(LEADING_GREETING_RE, ""));

const questionMarkAt = (
  index: number,
  protectedSpans: readonly ProtectedSpan[],
): LocalEdit | null =>
  isProtectedIndex(protectedSpans, index)
    ? null
    : {
        start: index,
        end: index + 1,
        replacement: "?",
        ...QUESTION_MARK_EDIT,
      };

/** Replaces the sentence's own full stop, so "Thanks." becomes "Thanks?". */
const swappedQuestionMark = (
  text: string,
  span: SentenceSpan,
  protectedSpans: readonly ProtectedSpan[],
): LocalEdit | null =>
  questionMarkAt(
    span.start + text.slice(span.start, span.end).lastIndexOf("."),
    protectedSpans,
  );

/**
 * A dictated comma, semicolon or colon at the end of a question is a pause the
 * speaker wrote out, so it becomes the question mark rather than "file,?".
 */
const pausedQuestionMark = (
  text: string,
  span: SentenceSpan,
  protectedSpans: readonly ProtectedSpan[],
): LocalEdit | null => {
  const pause = /[,;:]\s*["'\u201d\u2019)\]}]*$/u.exec(
    text.slice(span.start, span.end),
  );
  return pause
    ? questionMarkAt(span.start + pause.index, protectedSpans)
    : null;
};

/**
 * Appending keeps the character under the caret, so a sentence that ends on a
 * protected span (a URL, a code fence) gains its mark without losing it.
 */
const appendedQuestionMark = (
  text: string,
  span: SentenceSpan,
): LocalEdit | null => {
  // The mark goes inside the closing quote or bracket, not after it.
  const lastIndex =
    span.start +
    withoutSentenceClosers(text.slice(span.start, span.end)).length -
    1;
  return {
    start: lastIndex,
    end: lastIndex + 1,
    replacement: `${text[lastIndex] ?? ""}?`,
    ...QUESTION_MARK_EDIT,
  };
};

/**
 * The edit a dictated terminator needs. A full stop becomes the question mark,
 * and any other mark already closes the question. `undefined` means the speaker
 * dictated no mark at all.
 */
const dictatedQuestionMark = (
  text: string,
  span: SentenceSpan,
  raw: string,
  protectedSpans: readonly ProtectedSpan[],
): LocalEdit | null | undefined => {
  const terminator = /[.!?…。！？]$/u.exec(raw)?.[0];
  if (terminator === ".") {
    return swappedQuestionMark(text, span, protectedSpans);
  }
  return terminator ? null : undefined;
};

const questionMarkEditForSpan = (
  text: string,
  span: SentenceSpan,
  protectedSpans: readonly ProtectedSpan[],
  closeEnd = true,
): LocalEdit | null => {
  const raw = withoutSentenceClosers(text.slice(span.start, span.end).trim());
  if (!raw || raw.endsWith("?")) return null;
  if (!isQuestionSentence(raw)) return null;
  const dictated = dictatedQuestionMark(text, span, raw, protectedSpans);
  if (dictated !== undefined) return dictated;
  // The dictation carries on past this text, so a question with no dictated
  // mark may still be mid-sentence. Only the text that closes the dictation can
  // read an opener as a question it should mark. This runs before the dictated
  // pause is read, because a comma that closed a non-final chunk is mid
  // sentence: "can you send it, and then a summary" must not become
  // "can you send it? and then a summary".
  if (!closeEnd && span.end >= text.trimEnd().length) return null;
  if (span.end <= span.start) return null;
  return (
    pausedQuestionMark(text, span, protectedSpans) ??
    appendedQuestionMark(text, span)
  );
};

/**
 * Turn a spoken question into a question mark. Only a sentence that opens with
 * an auxiliary and a subject, or a wh-word and an auxiliary, is converted, so
 * "What I need is a break." keeps its full stop. A greeting before the question
 * is ignored because chat and dictation commonly open with "hey".
 */
const questionMarkEdits = (
  text: string,
  protectedSpans: readonly ProtectedSpan[] = [],
  closeEnd = true,
): LocalEdit[] =>
  sentenceSpans(text, protectedSpans)
    .map((span) =>
      questionMarkEditForSpan(text, span, protectedSpans, closeEnd),
    )
    .filter((edit): edit is LocalEdit => edit !== null);

const CONCISION_RULES: ReadonlyArray<PatternRule> = [
  {
    ruleId: "concision.hedge",
    category: "concision",
    pattern: HEDGING_RE,
    priority: 35,
    confidence: 0.75,
    replacement: (match) => match[1] ?? null,
  },
  ...REDUNDANT_PHRASES.map<PatternRule>(([pattern, replacement]) => ({
    ruleId: "concision.redundant",
    category: "concision",
    pattern,
    priority: 35,
    confidence: 0.9,
    replacement: () => replacement,
  })),
];

const STRONG_CONCISION_RULES: ReadonlyArray<PatternRule> = [
  {
    ruleId: "concision.discourse-marker",
    category: "concision",
    pattern: /\b(?:basically|actually|honestly|literally)\s*,\s*/giu,
    priority: 36,
    confidence: 0.8,
    replacement: () => "",
  },
];

/**
 * Wordiness that has a shorter everyday equivalent. These run at light
 * concision because they remove no meaning: the sentence says the same thing
 * with fewer words.
 */
const keepSecondWord = (match: RegExpExecArray): string => {
  const words = match[0].toLowerCase().split(/\s+/u);
  return words.at(-1) ?? match[0];
};

const CLARITY_RULES: ReadonlyArray<PatternRule> = [
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\b(?:a\s+large\s+number\s+of|a\s+great\s+number\s+of)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "many",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\ba\s+small\s+number\s+of\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "a few",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\b(?:the\s+majority\s+of|a\s+majority\s+of)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "most",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bin\s+the\s+event\s+that\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "if",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bin\s+spite\s+of\s+the\s+fact\s+that\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "although",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bdespite\s+the\s+fact\s+that\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "although",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bregardless\s+of\s+the\s+fact\s+that\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "although",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bon\s+account\s+of\s+the\s+fact\s+that\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "because",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bat\s+the\s+present\s+time\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "now",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bin\s+the\s+near\s+future\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "soon",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\b(?:is|are|am)\s+able\s+to\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "can",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\b(?:has|have)\s+the\s+ability\s+to\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "can",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bmake\s+a\s+decision\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "decide",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\btake\s+into\s+consideration\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "consider",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bcome\s+to\s+the\s+conclusion\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: (match) =>
      PERFECT_AUXILIARIES.has(previousWord(match.input ?? "", match.index))
        ? "concluded"
        : "conclude",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bprovide\s+assistance\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "help",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bin\s+a\s+timely\s+manner\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "on time",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\b(?:each\s+and\s+every|every\s+single)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "every",
  },
  {
    ruleId: "concision.redundant-pair",
    category: "concision",
    pattern:
      /\b(?:absolutely\s+essential|completely\s+eliminate|advance\s+planning|close\s+proximity)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: keepSecondWord,
  },
  {
    ruleId: "concision.redundant-pair",
    category: "concision",
    pattern:
      /\b(?:end\s+result|past\s+history|future\s+plans|basic\s+fundamentals)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: keepSecondWord,
  },
  {
    ruleId: "concision.redundant-pair",
    category: "concision",
    pattern:
      /\b(?:unexpected\s+surprise|exact\s+same|free\s+gift|added\s+bonus)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: keepSecondWord,
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\b(?:prior\s+to|previous\s+to)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "before",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\bsubsequent\s+to\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "after",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern: /\b(?:with\s+regard\s+to|in\s+reference\s+to)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "about",
  },
  {
    ruleId: "concision.wordiness",
    category: "concision",
    pattern:
      /\b(utilize|utilizes|utilized|utilizing|utilisation|utilization)\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: (match) => {
      const word = match[0].toLowerCase();
      if (word === "utilizes") return matchCase(match[0], "uses");
      if (word === "utilized") return matchCase(match[0], "used");
      if (word === "utilizing") return matchCase(match[0], "using");
      return matchCase(match[0], "use");
    },
  },
  {
    ruleId: "concision.redundant",
    category: "concision",
    pattern: /\bvery\s+unique\b/giu,
    priority: 35,
    confidence: 0.9,
    replacement: () => "unique",
  },
];

/** Openers that add no information and can be removed at strong concision. */
const STRONG_CLARITY_RULES: ReadonlyArray<PatternRule> = [
  {
    ruleId: "concision.empty-opener",
    category: "concision",
    pattern: /\bit\s+is\s+important\s+to\s+note\s+that\s*,?\s*/giu,
    priority: 36,
    confidence: 0.9,
    replacement: () => "",
  },
  {
    ruleId: "concision.empty-opener",
    category: "concision",
    pattern: /\bit\s+should\s+be\s+noted\s+that\s*,?\s*/giu,
    priority: 36,
    confidence: 0.9,
    replacement: () => "",
  },
  {
    ruleId: "concision.empty-opener",
    category: "concision",
    pattern: /\bneedless\s+to\s+say\s*,?\s*/giu,
    priority: 36,
    confidence: 0.9,
    replacement: () => "",
  },
  {
    ruleId: "concision.empty-opener",
    category: "concision",
    pattern: /\bas\s+a\s+matter\s+of\s+fact\s*,?\s*/giu,
    priority: 36,
    confidence: 0.9,
    replacement: () => "",
  },
];

/** The shortest run-on the strong pass will split, in words. */
const RUN_ON_MIN_WORDS = 24;

/**
 * A comma before a coordinating conjunction and a subject pronoun is the seam
 * of a run-on sentence. Splitting there gives two sentences the speaker can
 * read, and keeps the conjunction's meaning where it carries one.
 */
const RUN_ON_SEAM_RE =
  /,\s+(and|so|then)\s+((?:I|we|you|he|she|it|they|there)\b)/giu;

const splitRunOnSeam = (
  sentence: string,
  offset: number,
  protectedSpans: readonly ProtectedSpan[],
): string => {
  let out = "";
  let cursor = 0;
  for (const match of sentence.matchAll(RUN_ON_SEAM_RE)) {
    const at = match.index ?? 0;
    const end = at + match[0].length;
    if (overlapsProtectedSpan(offset + at, offset + end, protectedSpans)) {
      continue;
    }
    out += sentence.slice(cursor, at);
    const word = (match[1] ?? "").toLowerCase();
    out +=
      word === "and"
        ? `. ${capitalizeFirst(match[2] ?? "")}`
        : `. ${capitalizeFirst(word)} ${match[2] ?? ""}`;
    cursor = end;
  }
  return out + sentence.slice(cursor);
};

const splitRunOnSentences = (
  text: string,
  dictionaryTerms: readonly string[],
): string => {
  const protectedSpans = findProtectedSpans(text, dictionaryTerms);
  let out = "";
  let cursor = 0;
  for (const span of sentenceSpans(text, protectedSpans)) {
    out += text.slice(cursor, span.start);
    const sentence = text.slice(span.start, span.end);
    const words = sentence.trim().split(/\s+/u).filter(Boolean).length;
    out +=
      words >= RUN_ON_MIN_WORDS
        ? splitRunOnSeam(sentence, span.start, protectedSpans)
        : sentence;
    cursor = span.end;
  }
  return out + text.slice(cursor);
};

const CONTRACTION_EXPANSION_RULES: ReadonlyArray<PatternRule> =
  CONTRACTION_RES.map<PatternRule>(([pattern, expansion]) => ({
    ruleId: "register.expand-contraction",
    category: "register",
    pattern,
    priority: 38,
    confidence: 0.9,
    replacement: (match) => matchCase(match[0], expansion),
  }));

const INFORMAL_REGISTER_RULES: ReadonlyArray<PatternRule> =
  INFORMAL_REWRITES.map<PatternRule>(([pattern, replacement]) => ({
    ruleId: "register.informal",
    category: "register",
    pattern,
    priority: 38,
    confidence: 0.9,
    replacement: (match) => matchCase(match[0], replacement),
  }));

const CASUAL_CONTRACTIONS: Readonly<Record<string, string>> = {
  "do not": "don't",
  "does not": "doesn't",
  "did not": "didn't",
  cannot: "can't",
  "can not": "can't",
  "will not": "won't",
  "would not": "wouldn't",
  "should not": "shouldn't",
  "could not": "couldn't",
  "is not": "isn't",
  "are not": "aren't",
  "was not": "wasn't",
  "were not": "weren't",
  "have not": "haven't",
  "has not": "hasn't",
  "had not": "hadn't",
  "i am": "I'm",
  "you are": "you're",
  "we are": "we're",
  "they are": "they're",
  "i have": "I've",
  "you have": "you've",
  "we have": "we've",
  "they have": "they've",
  "i will": "I'll",
  "you will": "you'll",
  "we will": "we'll",
  "they will": "they'll",
  "let us": "let's",
};

/** A contraction policy the user set explicitly is not filtered by strictness. */
const explicitContractionFloor = (
  profile: LocalStyleProfile,
): number | undefined => (profile.contractions === "keep" ? undefined : 0);

/** Whether a match opens a clause, which is where a suggestion can start. */
const opensClause = (text: string, index: number): boolean =>
  index === 0 ||
  /[.!?\u2026\u3002\uFF01\uFF1F]\s*$/u.test(text.slice(0, index));

/**
 * Whether a match ends its clause. "I know you are." needs the full auxiliary,
 * because a pronoun plus its auxiliary cannot close a sentence, and the same
 * holds before the comma or colon that ends the clause. A negative contraction
 * can close one, so the caller keeps those.
 */
const endsClause = (text: string, end: number): boolean =>
  /^\s*(?:[.!?\u2026\u3002\uFF01\uFF1F,;:]|$)/u.test(text.slice(end));

const CASUAL_CONTRACTION_RULE: PatternRule = {
  ruleId: "register.contract",
  category: "register",
  pattern: new RegExp(
    String.raw`\b(?:${Object.keys(CASUAL_CONTRACTIONS)
      .sort((left, right) => right.length - left.length)
      .map(escapeRegExp)
      .join("|")})\b`,
    "giu",
  ),
  priority: 38,
  confidence: 0.8,
  replacement: (match) => {
    const contraction = CASUAL_CONTRACTIONS[match[0].toLowerCase()];
    if (!contraction) return null;
    // A negative contraction can close a clause ("I don't."), while a pronoun
    // and its auxiliary cannot ("I know you're." is not a sentence).
    if (
      !contraction.endsWith("n't") &&
      endsClause(match.input, match.index + match[0].length)
    ) {
      return null;
    }
    // "let us" is "let's" only when it opens a suggestion. In "they let us
    // leave" the same words are the verb and its object.
    if (
      match[0].toLowerCase() === "let us" &&
      !opensClause(match.input, match.index)
    ) {
      return null;
    }
    // "can not only X but also Y" states two abilities. "can't only X" is a
    // restriction, which is a different sentence, so the pair stays apart.
    if (
      match[0].toLowerCase() === "can not" &&
      /^\s+only\b/iu.test(match.input.slice(match.index + match[0].length))
    ) {
      return null;
    }
    return matchCase(match[0], contraction);
  },
};

const AMERICAN_SPELLING: Readonly<Record<string, string>> = {
  aluminium: "aluminum",
  analyse: "analyze",
  analysed: "analyzed",
  apologise: "apologize",
  apologised: "apologized",
  armour: "armor",
  behaviour: "behavior",
  behaviours: "behaviors",
  cancelled: "canceled",
  cancelling: "canceling",
  catalogue: "catalog",
  centre: "center",
  centres: "centers",
  colour: "color",
  colours: "colors",
  criticise: "criticize",
  defence: "defense",
  dialogue: "dialog",
  emphasise: "emphasize",
  enrolment: "enrollment",
  favour: "favor",
  favourite: "favorite",
  favourites: "favorites",
  favours: "favors",
  flavour: "flavor",
  flavours: "flavors",
  fulfil: "fulfill",
  grey: "gray",
  harbour: "harbor",
  honour: "honor",
  honours: "honors",
  humour: "humor",
  instalment: "installment",
  jewellery: "jewelry",
  judgement: "judgment",
  labelled: "labeled",
  labelling: "labeling",
  labour: "labor",
  litre: "liter",
  litres: "liters",
  modelling: "modeling",
  neighbour: "neighbor",
  neighbours: "neighbors",
  offence: "offense",
  organise: "organize",
  organised: "organized",
  prioritise: "prioritize",
  prioritised: "prioritized",
  realise: "realize",
  realised: "realized",
  recognise: "recognize",
  recognised: "recognized",
  rumour: "rumor",
  skilful: "skillful",
  summarise: "summarize",
  summarised: "summarized",
  theatre: "theater",
  travelling: "traveling",
  travelled: "traveled",
  tyre: "tire",
  utilise: "utilize",
  utilised: "utilized",
  wilful: "willful",
};

const BRITISH_EXCLUDED: ReadonlySet<string> = new Set([
  "tire",
  "gray",
  "judgment",
  "dialog",
  "catalog",
]);

const BRITISH_SPELLING: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(AMERICAN_SPELLING)
    .filter(([, american]) => !BRITISH_EXCLUDED.has(american))
    .map(([british, american]) => [american, british]),
);

const regionalRule = (
  map: Readonly<Record<string, string>>,
  ruleId: string,
): PatternRule => ({
  ruleId,
  category: "regional-spelling",
  pattern: new RegExp(
    String.raw`\b(?:${Object.keys(map)
      .sort((left, right) => right.length - left.length)
      .map(escapeRegExp)
      .join("|")})\b`,
    "giu",
  ),
  priority: 25,
  confidence: 0.85,
  replacement: (match) => {
    const replacement = map[match[0].toLowerCase()];
    return replacement ? matchCase(match[0], replacement) : null;
  },
});

const AMERICAN_SPELLING_RULE = regionalRule(
  AMERICAN_SPELLING,
  "regional.american",
);
const BRITISH_SPELLING_RULE = regionalRule(
  BRITISH_SPELLING,
  "regional.british",
);

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

const runRules = (
  text: string,
  rules: ReadonlyArray<PatternRule>,
  dictionaryTerms: readonly string[],
  strictness: LocalStyleStrictness,
  trace: string[],
  floor?: number,
): string => {
  let out = text;
  for (const rule of rules) {
    out = applyRule(out, rule, dictionaryTerms, strictness, trace, floor);
  }
  return out;
};

/** Rewrites the parts of `text` that no protected span covers. */
const mapOutsideProtected = (
  text: string,
  dictionaryTerms: readonly string[],
  transform: (part: string) => string,
): string =>
  mapOutsideRanges(text, findProtectedSpans(text, dictionaryTerms), transform);

/**
 * Spoken forms are rewritten across the whole string rather than through an
 * edit, so they need their own protected-span pass. A dictionary term such as
 * "Two PM" must keep the words the speaker chose.
 */
const applySpokenFormsOutsideProtected = (
  text: string,
  dictionaryTerms: readonly string[],
): string => mapOutsideProtected(text, dictionaryTerms, normalizeSpokenForms);

/** A run of one word collapses outside the quotes, code spans and links. */
const collapseRepeatedOutsideProtected = (
  text: string,
  dictionaryTerms: readonly string[],
): string => mapOutsideProtected(text, dictionaryTerms, collapseRepeatedWords);

const applyCleanupRules = (
  out: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  startsSentence: boolean,
  trace: string[],
): string => {
  let text = out;
  const { strictness } = profile;
  // Spoken punctuation converts first. "new line" is a command, and once it is
  // a newline the stutter pass below no longer reads the word before it and the
  // word after it as a repeat to collapse.
  if (profile.cleanup.spokenPunctuation) {
    text = applyRule(
      text,
      SPOKEN_PUNCTUATION_RULE,
      dictionaryTerms,
      strictness,
      trace,
    );
  }
  if (profile.cleanup.selfCorrections) {
    text = runSelfCorrectionRules(text, dictionaryTerms, strictness, trace);
  }
  if (profile.cleanup.stutters) {
    // `REPEATED_WORD_RE` spans the whole run, so one pass settles any length.
    text = applyRule(text, STUTTER_RULE, dictionaryTerms, strictness, trace);
    const collapsed = collapseRepeatedPhrase(text, dictionaryTerms);
    if (collapsed !== text) {
      trace.push("stutter.repeated-phrase");
      text = collapsed;
    }
  }
  if (profile.cleanup.fillers) {
    text = runFillerRules(
      text,
      dictionaryTerms,
      startsSentence,
      strictness,
      trace,
    );
  }
  if (profile.cleanup.spokenForms) {
    const written = applySpokenFormsOutsideProtected(text, dictionaryTerms);
    if (written !== text) {
      trace.push("spoken-forms.written");
      text = written;
    }
    text = applyRule(text, QUARTER_RULE, dictionaryTerms, strictness, trace);
  }
  return text;
};

const capitalizeSentenceStarts = (
  text: string,
  dictionaryTerms: readonly string[],
  trace: string[],
  capitaliseFirst = true,
): string => {
  const capitalization = applyLocalEdits(
    text,
    sentenceCapitalizationEdits(
      text,
      findProtectedSpans(text, dictionaryTerms),
      capitaliseFirst,
    ),
  );
  if (capitalization.applied.length > 0) {
    trace.push("punctuation.sentence-capital");
  }
  return capitalization.text;
};

const addQuestionMarks = (
  text: string,
  dictionaryTerms: readonly string[],
  trace: string[],
  closeEnd = true,
): string => {
  const questions = applyLocalEdits(
    text,
    questionMarkEdits(
      text,
      findProtectedSpans(text, dictionaryTerms),
      closeEnd,
    ),
  );
  if (questions.applied.length > 0) {
    trace.push("punctuation.question-mark");
  }
  return questions.text;
};

const applyPunctuationPasses = (
  text: string,
  dictionaryTerms: readonly string[],
  trace: string[],
  capitaliseFirst: boolean,
  closeEnd: boolean,
): string => {
  const capitalized = capitalizeSentenceStarts(
    text,
    dictionaryTerms,
    trace,
    capitaliseFirst,
  );
  return addQuestionMarks(capitalized, dictionaryTerms, trace, closeEnd);
};

/** Facts about the dictation that the rules need but the profile cannot hold. */
type CorrectionContext = {
  /** The dictation language. Every punctuation cue here is English. */
  language?: string;
};

/**
 * Restores boundaries when the user kept punctuation on, and always for the
 * structured formats.
 *
 * Email, bullets and notes read sentences to find the greeting, the paragraphs
 * and the list items. With the toggle off they used to collapse into one
 * run-on line, which is not a preference the user could have wanted, it is a
 * broken format. Prose follows the toggle exactly and is left alone here.
 */
const restoreBoundaries = (
  text: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  context: CorrectionContext,
  edge: ChunkEdge,
): string => {
  const structured = profile.format !== "prose";
  if (!profile.grammar.punctuation && !structured) return text;
  const restored = restorePunctuation(text, dictionaryTerms, {
    listMode: profile.format === "bullets" || profile.format === "notes",
    // The formatter finds a sentence by its capital, so a structured format
    // capitalises the starts of the sentences it inserts even with the toggle
    // off. Without that the bullets stay one run-on line, which is the defect
    // this pass exists to prevent. Prose keeps the speaker's case.
    capitalize: true,
    // A chunk that continues a sentence must not open with a capital, and a
    // chunk the dictation carries past must not close with an inferred mark.
    capitalizeStart: edge.startsSentence,
    closeEnd: edge.isFinal,
    language: context.language,
    inferQuestionMark: profile.grammar.punctuation,
    opensQuestionCarried: edge.opensQuestionCarried,
  });
  edge.trace.push(...restored.ruleIds);
  return restored.text;
};

const applyGrammarRules = (
  out: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  context: CorrectionContext,
  edge: ChunkEdge,
): string => {
  let text = out;
  const { startsSentence, isFinal, trace } = edge;
  const { strictness } = profile;
  if (profile.grammar.spelling) {
    text = applyRule(text, SPELLING_RULE, dictionaryTerms, strictness, trace);
  }
  if (profile.grammar.wordConfusion) {
    text = runRules(
      text,
      WORD_CONFUSION_RULES,
      dictionaryTerms,
      strictness,
      trace,
    );
    text = runRules(
      text,
      CONTEXT_IDIOM_RULES,
      dictionaryTerms,
      strictness,
      trace,
    );
  }
  if (profile.grammar.agreement) {
    text = runRules(
      text,
      agreementRules(startsSentence),
      dictionaryTerms,
      strictness,
      trace,
    );
    text = runRules(text, TENSE_RULES, dictionaryTerms, strictness, trace);
    text = applyRule(
      text,
      OBJECT_PRONOUN_RULE,
      dictionaryTerms,
      strictness,
      trace,
    );
    text = applyRule(
      text,
      SUBJECT_PRONOUN_RULE,
      dictionaryTerms,
      strictness,
      trace,
    );
  }
  if (profile.grammar.articles) {
    text = applyRule(text, ARTICLE_RULE, dictionaryTerms, strictness, trace);
  }
  text = restoreBoundaries(text, profile, dictionaryTerms, context, edge);
  if (profile.grammar.punctuation) {
    text = runRules(
      text,
      PUNCTUATION_RULES,
      dictionaryTerms,
      strictness,
      trace,
    );
    text = applyPunctuationPasses(
      text,
      dictionaryTerms,
      trace,
      startsSentence,
      isFinal,
    );
  } else if (profile.format !== "prose") {
    // The formatter finds a sentence by its capital, so a format with the
    // toggle off still capitalises the starts of the sentences the speaker
    // marked. Every other punctuation rule waits for the toggle.
    text = capitalizeSentenceStarts(
      text,
      dictionaryTerms,
      trace,
      startsSentence,
    );
  }
  return text;
};

const applyConcisionRules = (
  out: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  trace: string[],
): string => {
  if (profile.concision === "off") return out;
  const { strictness } = profile;
  let text = runRules(out, CONCISION_RULES, dictionaryTerms, strictness, trace);
  text = runRules(text, CLARITY_RULES, dictionaryTerms, strictness, trace);
  if (profile.concision !== "strong") return text;
  text = runRules(
    text,
    STRONG_CONCISION_RULES,
    dictionaryTerms,
    strictness,
    trace,
  );
  text = runRules(
    text,
    STRONG_CLARITY_RULES,
    dictionaryTerms,
    strictness,
    trace,
  );
  const split = splitRunOnSentences(text, dictionaryTerms);
  if (split !== text) {
    trace.push("concision.split-sentence");
    text = split;
  }
  return text;
};

// An explicit Expand or Contract wins. Keep defers to the register, so a
// formal profile expands and a casual one contracts without a second setting.
const resolveContractions = (
  profile: LocalStyleProfile,
): "keep" | "expand" | "contract" => {
  if (profile.contractions !== "keep") return profile.contractions;
  if (profile.register === "formal") return "expand";
  if (profile.register === "casual") return "contract";
  return "keep";
};

const applyRegisterAndContractionRules = (
  out: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  trace: string[],
): string => {
  let text = out;
  const { strictness } = profile;
  const contractions = resolveContractions(profile);
  if (contractions === "expand") {
    text = runRules(
      text,
      CONTRACTION_EXPANSION_RULES,
      dictionaryTerms,
      strictness,
      trace,
      explicitContractionFloor(profile),
    );
  } else if (contractions === "contract") {
    text = applyRule(
      text,
      CASUAL_CONTRACTION_RULE,
      dictionaryTerms,
      strictness,
      trace,
      explicitContractionFloor(profile),
    );
  }
  if (profile.register === "formal") {
    text = runRules(
      text,
      INFORMAL_REGISTER_RULES,
      dictionaryTerms,
      strictness,
      trace,
    );
  }
  return text;
};

const applySpellingVariantRules = (
  out: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  trace: string[],
): string => {
  const { strictness } = profile;
  if (profile.spellingVariant === "american") {
    return applyRule(
      out,
      AMERICAN_SPELLING_RULE,
      dictionaryTerms,
      strictness,
      trace,
    );
  }
  if (profile.spellingVariant === "british") {
    return applyRule(
      out,
      BRITISH_SPELLING_RULE,
      dictionaryTerms,
      strictness,
      trace,
    );
  }
  return out;
};

/**
 * Where a chunk sits inside the dictation, together with the rule trace of the
 * pass. A chunk that continues a sentence must not open with a capital, and only
 * the chunk that closes the dictation may infer a closing mark.
 */
type ChunkEdge = {
  startsSentence: boolean;
  isFinal: boolean;
  opensQuestionCarried: boolean;
  trace: string[];
};

const correctChunk = (
  text: string,
  edge: ChunkEdge,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  context: CorrectionContext,
): string => {
  const { startsSentence, trace } = edge;
  let out = applyCleanupRules(
    text,
    profile,
    dictionaryTerms,
    startsSentence,
    trace,
  );
  out = applyGrammarRules(out, profile, dictionaryTerms, context, edge);
  out = applyConcisionRules(out, profile, dictionaryTerms, trace);
  out = applyRegisterAndContractionRules(out, profile, dictionaryTerms, trace);
  out = applySpellingVariantRules(out, profile, dictionaryTerms, trace);

  // A rule that removed a sentence opener, such as a leading hedge, leaves the
  // next word lowercase. Re-run the sentence-start pass last so the output is
  // cased correctly without a second punctuation transform in the formatter.
  if (profile.grammar.punctuation) {
    out = applyLocalEdits(
      out,
      sentenceCapitalizationEdits(
        out,
        findProtectedSpans(out, dictionaryTerms),
        startsSentence,
      ),
    ).text;
  }

  return out;
};

/**
 * Whether a question is still open after `chunk`.
 *
 * A sentence terminator closes whatever was open before it, and the text after
 * the last terminator decides the new state. With no terminator the chunk
 * continues the sentence, so an opener found earlier stays open or an opener
 * found here opens one. Every chunk after the first is cut at a boundary
 * `findChunkCut` approved, and an unpunctuated dictation has none, which is the
 * shape this carry exists for.
 *
 * The last terminator is read with `endsSentenceAt`, the predicate the sentence
 * splitter uses, because the last mark in a chunk is often not one: a dot in a
 * URL, a filename, a decimal or an abbreviation. Reading the raw mark dropped
 * the carry at "can you check example.com and tell me ...", and the sentence
 * ended with a stop where the speaker asked a question.
 */
const questionOpenAfter = (
  chunk: string,
  open: boolean,
  protectedSpans: readonly ProtectedSpan[],
): boolean => {
  let lastMark = -1;
  for (const match of chunk.matchAll(/[.!?。！？]|…{2}/gu)) {
    const index = match.index ?? 0;
    const fullWidth = match[0].length > 1 || /[。！？]/u.test(match[0]);
    const ends = fullWidth
      ? !isProtectedIndex(protectedSpans, index)
      : endsSentenceAt(chunk, index, protectedSpans);
    if (ends) lastMark = index;
  }
  if (lastMark === -1) return open || opensQuestionText(chunk);
  const tail = chunk.slice(lastMark + 1);
  return tail.trim() ? opensQuestionText(tail) : false;
};

/**
 * The spans a chunk cut has to stay outside of.
 *
 * The backticks of an inline span are one: a cut between them leaves half of it
 * in each chunk, where neither half is recognized as code and the rules rewrite
 * what was dictated exactly. A run of spoken number words is another: cut in
 * two, the half in the first chunk is written as a number and the half in the
 * next stays words, and the joined pass cannot read the number back because the
 * cardinal rules do not rejoin a written number.
 *
 * The chunker walks the list and stops at the first span that starts past the
 * cut, so the runs join the protected spans in start order.
 */
/** A weigh cue before the number that makes the pounds after it a weight. */
const WEIGH_CUE_BEFORE = /(?:^|\s)(?:weigh|weighs|weighed|weighing)\s+$/i;

/** A follower after the unit that makes the pounds before it a weight. */
const WEIGHT_FOLLOWER_AFTER = /^\s+(?:of\s+\S+|weights?)\b/i;

/**
 * Widen a number run to include the cue that decides whether its pounds are a
 * weight. A cut between the cue and the run leaves the run in a chunk with no
 * cue, where it reads as money.
 */
const withWeightCue = (
  text: string,
  run: { start: number; end: number },
): { start: number; end: number } => {
  const before = WEIGH_CUE_BEFORE.exec(text.slice(0, run.start));
  const after = WEIGHT_FOLLOWER_AFTER.exec(text.slice(run.end));
  return {
    start: before ? run.start - before[0].length : run.start,
    end: after ? run.end + after[0].length : run.end,
  };
};

const chunkSpans = (
  text: string,
  dictionaryTerms: readonly string[],
): ReadonlyArray<{ start: number; end: number }> => {
  const spans = findProtectedSpans(text, dictionaryTerms);
  const runs = spokenNumberRuns(text)
    .filter((run) => !overlapsProtectedSpan(run.start, run.end, spans))
    .map((run) => withWeightCue(text, run));
  if (runs.length === 0) return spans;
  return [...spans, ...runs].sort((left, right) => left.start - right.start);
};

/**
 * Run every enabled correction over the whole dictation.
 *
 * Corrections run per chunk so a long dictation stays bounded, and the chunks
 * concatenate back to the input. A chunk that continues a sentence does not get
 * the `^`-anchored rules, because "so" at the seam is a connective the speaker
 * used mid-sentence, not a discourse marker.
 *
 * ## The repeat-collapse invariant
 *
 * The engine owns this repair for every path that has a profile, and each part
 * of the rule has exactly one place here.
 *
 * - Owner. `collapseRepeatedOutsideProtected`, reached from this function and
 *   nowhere else. The fast path's `removeFillerWords` carries its own collapse,
 *   but that is the legacy fallback, a pipeline that never runs through here; it
 *   is not a second owner of this one.
 * - Protected spans. The rewrite goes through `mapOutsideProtected`, so a quote,
 *   a code span, a link or a dictionary term keeps the speaker's words even when
 *   they repeat.
 * - Profile gate. `profile.cleanup.stutters` decides whether the repair runs at
 *   all, and nothing downstream restores a repeat it turned off.
 * - Seam. A chunk can only collapse its own run, so a run longer than a chunk
 *   becomes one word per chunk. The second pass over the join is what makes the
 *   run one word again, and it is why this repair cannot move inside
 *   `correctChunk`.
 */
type CorrectedChunk = {
  text: string;
  trace: string[];
  opensQuestion: boolean;
};

/**
 * One chunk, with the separators the chunker cut on kept outside the rules. A
 * chunk that opens a sentence cannot close a question the chunk before it
 * opened, so a stale carry never turns a statement into a question.
 */
const correctOneChunk = (
  chunk: Chunk,
  index: number,
  total: number,
  opensQuestion: boolean,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  context: CorrectionContext,
): CorrectedChunk => {
  if (chunk.indivisible) {
    return { text: chunk.text, trace: [], opensQuestion };
  }
  const leadingLength = chunk.text.length - chunk.text.trimStart().length;
  const coreEnd = chunk.text.trimEnd().length;
  const leading = chunk.text.slice(0, leadingLength);
  const trailing = chunk.text.slice(coreEnd);
  if (coreEnd <= leadingLength) {
    return { text: chunk.text, trace: [], opensQuestion };
  }
  const core = chunk.text.slice(leadingLength, coreEnd);
  const trace: string[] = [];
  const carriedQuestion = chunk.startsSentence ? false : opensQuestion;
  const corrected = correctChunk(
    core,
    {
      startsSentence: chunk.startsSentence,
      isFinal: index === total - 1,
      opensQuestionCarried: carriedQuestion,
      trace,
    },
    profile,
    dictionaryTerms,
    context,
  );
  // The corrected chunk is the one to read: a boundary the pass inserted
  // ("... the summary. Then ...") closes the sentence even though the raw
  // dictation had no mark there.
  const nextOpen = questionOpenAfter(
    corrected,
    carriedQuestion,
    findProtectedSpans(corrected, dictionaryTerms),
  );
  // The chunker cuts on a space, so a chunk can open or close with the
  // separator that belongs between two words. Every rule trims its input, so
  // rewriting the raw chunk lost that separator and the join glued the words
  // at the seam into one. The separators sit outside the rewritten core, and
  // the outer edges of the dictation stay trimmed as before.
  const head = index === 0 ? "" : leading;
  const tail = index === total - 1 ? "" : trailing;
  return { text: `${head}${corrected}${tail}`, trace, opensQuestion: nextOpen };
};

/** The seam passes and final stop, shared by the synchronous and async runs. */
const finishCorrectedChunks = (
  joined: string,
  ruleIds: string[],
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
): { text: string; ruleIds: string[] } => {
  // The pass runs per chunk, so a phrase that straddles a seam is not a phrase
  // to either call: "twenty" ends one chunk and "three" opens the next, and
  // neither chunk holds a number. Rewriting the join once more closes the seam,
  // and it costs nothing on the rest because a converted form has no words left
  // to read.
  const seamFree = profile.cleanup.spokenForms
    ? applySpokenFormsOutsideProtected(joined, dictionaryTerms)
    : joined;
  if (seamFree !== joined) ruleIds.push("spoken-forms.written");
  // A run of one word cut across two chunks collapses to one word in each, so
  // the join holds two. Rewriting it once more closes the seam.
  const withoutRepeats = profile.cleanup.stutters
    ? collapseRepeatedOutsideProtected(seamFree, dictionaryTerms)
    : seamFree;
  if (withoutRepeats !== seamFree) ruleIds.push(STUTTER_RULE.ruleId);
  if (!profile.grammar.punctuation && profile.format === "prose") {
    return { text: withoutRepeats, ruleIds: [...new Set(ruleIds)] };
  }
  const text = ensureSentencePunctuation(withoutRepeats, true);
  if (text !== withoutRepeats) ruleIds.push("punctuation.final-stop");
  return { text, ruleIds: [...new Set(ruleIds)] };
};

const correctChunks = (
  raw: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[],
  context: CorrectionContext,
): { text: string; ruleIds: string[] } => {
  const ruleIds: string[] = [];
  const chunks = splitIntoChunks(raw, chunkSpans(raw, dictionaryTerms));
  let opensQuestion = false;
  const parts: string[] = [];
  chunks.forEach((chunk, index) => {
    const result = correctOneChunk(
      chunk,
      index,
      chunks.length,
      opensQuestion,
      profile,
      dictionaryTerms,
      context,
    );
    opensQuestion = result.opensQuestion;
    ruleIds.push(...result.trace);
    parts.push(result.text);
  });
  return finishCorrectedChunks(
    parts.join(""),
    ruleIds,
    profile,
    dictionaryTerms,
  );
};

/**
 * The chunk size the async pass uses. A realistic dictation fits one chunk, so
 * the async result matches the synchronous one; only a very long dictation
 * splits, and the split still yields between slices.
 */
const ASYNC_CHUNK_CHARS = 15_000;
/** How long a slice may run before the pass yields to the event loop. */
const YIELD_BUDGET_MS = 8;

export type LocalCorrectionsAsyncOptions = {
  /** The chunk size. Smaller chunks make each synchronous slice shorter. */
  maxChars?: number;
  /** Replaces the default `setTimeout(0)` yield, for tests. */
  yieldToEventLoop?: () => Promise<void>;
};

/**
 * The asynchronous corrections run. It performs the same work as
 * `runLocalCorrections`, but it splits the dictation into smaller chunks and
 * yields to the event loop between them, so a long dictation does not hold the
 * renderer for its whole duration. A short dictation is one chunk and takes the
 * same synchronous path with no yield.
 */
export const runLocalCorrectionsAsync = async (
  raw: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[] = [],
  context: CorrectionContext = {},
  options: LocalCorrectionsAsyncOptions = {},
): Promise<{ text: string; ruleIds: string[] }> => {
  const maxChars = options.maxChars ?? ASYNC_CHUNK_CHARS;
  const yieldToEventLoop =
    options.yieldToEventLoop ??
    (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  const ruleIds: string[] = [];
  const chunks = splitIntoChunks(
    raw,
    chunkSpans(raw, dictionaryTerms),
    maxChars,
  );
  let opensQuestion = false;
  let sliceStarted = performance.now();
  const parts: string[] = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const result = correctOneChunk(
      chunks[index],
      index,
      chunks.length,
      opensQuestion,
      profile,
      dictionaryTerms,
      context,
    );
    opensQuestion = result.opensQuestion;
    ruleIds.push(...result.trace);
    parts.push(result.text);
    if (
      index < chunks.length - 1 &&
      performance.now() - sliceStarted >= YIELD_BUDGET_MS
    ) {
      await yieldToEventLoop();
      sliceStarted = performance.now();
    }
  }
  return finishCorrectedChunks(
    parts.join(""),
    ruleIds,
    profile,
    dictionaryTerms,
  );
};

export const runLocalCorrections = (
  raw: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[] = [],
  context: CorrectionContext = {},
): { text: string; ruleIds: string[] } =>
  correctChunks(raw, profile, dictionaryTerms, context);
