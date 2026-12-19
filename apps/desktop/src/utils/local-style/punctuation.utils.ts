import { isEnglishSanitizeLanguage } from "../sanitize-language.utils";
import type { ProtectedSpan } from "./protected-spans.utils";
import {
  findProtectedSpans,
  overlapsProtectedSpan,
} from "./protected-spans.utils";
import {
  capitalizeWord,
  endsSentenceAt,
  isProtectedIndex,
  sentenceSpans,
  withoutSentenceClosers,
} from "./sentences.utils";
import { pointAt } from "../../utils/code-point.utils";

type Token = { start: number; end: number; lower: string };

const TOKEN_RE = /[\p{L}\p{N}][\p{L}\p{N}\p{M}'’]*/gu;

const tokenize = (text: string): Token[] =>
  [...text.matchAll(TOKEN_RE)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    lower: match[0].toLowerCase().replaceAll("’", "'"),
  }));

/** Words a clause can open with, so a cue is never split from its object. */
const CLAUSE_OPENERS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "anybody",
  "everyone",
  "he",
  "her",
  "his",
  "i",
  "if",
  "it",
  "its",
  "let",
  "lets",
  "my",
  "nobody",
  "our",
  "she",
  "somebody",
  "someone",
  "that",
  "the",
  "their",
  "these",
  "they",
  "this",
  "those",
  "there",
  "we",
  "whether",
  "you",
  "your",
]);

const IMPERATIVE_OPENERS: ReadonlySet<string> = new Set([
  "add",
  "accept",
  "allow",
  "ask",
  "avoid",
  "book",
  "build",
  "bring",
  "buy",
  "call",
  "check",
  "clean",
  "close",
  "confirm",
  "create",
  "delete",
  "deploy",
  "draft",
  "email",
  "finish",
  "fix",
  "follow",
  "get",
  "generate",
  "give",
  "handle",
  "include",
  "keep",
  "make",
  "merge",
  "message",
  "move",
  "open",
  "order",
  "pay",
  "ping",
  "plan",
  "prepare",
  "put",
  "read",
  "remember",
  "remove",
  "reply",
  "respect",
  "return",
  "review",
  "run",
  "schedule",
  "send",
  "set",
  "share",
  "ship",
  "start",
  "stop",
  "support",
  "take",
  "tell",
  "test",
  "try",
  "update",
  "use",
  "write",
]);

const canOpenClause = (token: Token | undefined): boolean =>
  token !== undefined &&
  (CLAUSE_OPENERS.has(token.lower) || IMPERATIVE_OPENERS.has(token.lower));

/**
 * Phrases that reliably start a new sentence when a speaker uses them after a
 * complete clause. Longest first, so "and then" is not read as "then".
 */
const SPLIT_CUES: ReadonlyArray<readonly string[]> = [
  ["after", "that"],
  ["by", "the", "way"],
  ["in", "addition"],
  ["that", "said"],
  ["let", "me", "know"],
  ["let", "us", "know"],
  ["then"],
  ["next"],
  ["finally"],
  ["also"],
  ["however"],
  ["anyway"],
  ["meanwhile"],
  ["instead"],
  ["otherwise"],
  ["plus"],
  ["so"],
];

/** Cues that join two clauses of one sentence, so they take a comma. */
const COMMA_CUES: ReadonlyArray<readonly string[]> = [
  ["but"],
  ["yet"],
  ["which"],
];

/** "so" joins clauses, but "so that", "so much" and "so far" do not. */
const SO_OBJECTS: ReadonlySet<string> = new Set([
  "as",
  "far",
  "long",
  "many",
  "much",
  "on",
  "that",
]);

/** Conjunctions dropped when the cue they precede starts a new sentence. */
const ABSORBED_CONJUNCTIONS: ReadonlySet<string> = new Set([
  "and",
  "but",
  "or",
  "plus",
  "so",
]);

/** Subjects that take a new sentence when a verb follows and the clause is long. */
const SENTENCE_SUBJECTS: ReadonlySet<string> = new Set([
  "he",
  "i",
  "she",
  "they",
  "we",
]);

/** Verbs a subject pronoun commonly opens a clause with. */
const SUBJECT_VERBS: ReadonlySet<string> = new Set([
  "am",
  "are",
  "believe",
  "can",
  "could",
  "decided",
  "did",
  "do",
  "found",
  "guess",
  "had",
  "has",
  "have",
  "finished",
  "fixed",
  "got",
  "hope",
  "is",
  "knew",
  "know",
  "mean",
  "need",
  "noticed",
  "prefer",
  "ran",
  "realised",
  "realized",
  "reviewed",
  "said",
  "saw",
  "sent",
  "shipped",
  "started",
  "should",
  "think",
  "thought",
  "tested",
  "told",
  "took",
  "updated",
  "want",
  "was",
  "were",
  "will",
  "wish",
  "would",
]);

/**
 * Words a pronoun never starts a sentence after, because they take the clause
 * that follows as their complement.
 */
const SUBORDINATORS: ReadonlySet<string> = new Set([
  "and",
  "assume",
  "assumed",
  "believe",
  "believed",
  "bet",
  "expect",
  "expected",
  "feel",
  "felt",
  "forget",
  "forgot",
  "guess",
  "guessed",
  "hear",
  "heard",
  "hope",
  "hoped",
  "know",
  "knew",
  "mean",
  "meant",
  "notice",
  "noticed",
  "realise",
  "realised",
  "realize",
  "realized",
  "reckon",
  "remember",
  "remembered",
  "say",
  "said",
  "see",
  "saw",
  "suppose",
  "tell",
  "told",
  "think",
  "thought",
  "wish",
  "wished",
  "wonder",
  "wondered",
  "as",
  "at",
  "because",
  "before",
  "but",
  "by",
  "for",
  "from",
  "if",
  "in",
  "of",
  "on",
  "or",
  "so",
  "than",
  "how",
  "that",
  "to",
  "unless",
  "whether",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "whom",
  "whose",
  "why",
  "with",
]);

const AUXILIARIES: ReadonlySet<string> = new Set([
  "am",
  "are",
  "can",
  "could",
  "did",
  "do",
  "does",
  "had",
  "has",
  "have",
  "is",
  "may",
  "might",
  "must",
  "shall",
  "should",
  "was",
  "were",
  "will",
  "would",
]);

const WH_WORDS: ReadonlySet<string> = new Set([
  "how",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "whose",
  "why",
]);

/** Words that make an inverted clause a question only after a wh-word. */
const QUESTION_SUBJECTS: ReadonlySet<string> = new Set([
  "anyone",
  "everyone",
  "he",
  "her",
  "his",
  "i",
  "it",
  "my",
  "nobody",
  "our",
  "she",
  "someone",
  "that",
  "the",
  "their",
  "there",
  "these",
  "they",
  "this",
  "those",
  "we",
  "you",
  "your",
]);

const DEGREE_WORDS: ReadonlySet<string> = new Set([
  "early",
  "far",
  "late",
  "long",
  "many",
  "much",
  "often",
  "old",
  "soon",
]);

/**
 * Adverbs that take a comma when they open a sentence.
 *
 * Sequencers ("then", "next", "finally") are deliberately absent: modern style
 * guides omit the comma after them, and "Then, we started" reads as an older
 * house style than the rest of the app. Adverbs of attitude still take one,
 * because without it the reader attaches them to the previous clause.
 */
const LEADING_ADVERBIALS: ReadonlySet<string> = new Set([
  "actually",
  "admittedly",
  "basically",
  "clearly",
  "essentially",
  "fortunately",
  "frankly",
  "generally",
  "honestly",
  "however",
  "ideally",
  "importantly",
  "interestingly",
  "obviously",
  "otherwise",
  "simply",
  "still",
  "surprisingly",
  "therefore",
  "unfortunately",
  "usually",
]);

const GREETING_HEADS: ReadonlySet<string> = new Set([
  "hi",
  "hey",
  "hello",
  "dear",
]);

/**
 * Collectives after a greeting are not names, so they keep the speaker's case
 * down: "Hi team," is the register, "Hi Team," is a title.
 */
const GREETING_COLLECTIVES: ReadonlySet<string> = new Set([
  "all",
  "customers",
  "engineering",
  "everybody",
  "everyone",
  "folks",
  "guys",
  "leadership",
  "marketing",
  "ops",
  "sales",
  "support",
  "team",
  "there",
]);

/** A word after a greeting that starts the sentence rather than name a person. */
const GREETING_NON_VOCATIVE: ReadonlySet<string> = new Set([
  "and",
  "are",
  "but",
  "can",
  "could",
  "decided",
  "did",
  "do",
  "does",
  "had",
  "has",
  "have",
  "how",
  "i",
  "if",
  "is",
  "it",
  "just",
  "may",
  "might",
  "or",
  "should",
  "so",
  "thanks",
  "thank",
  "that",
  "there",
  "these",
  "they",
  "this",
  "those",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "would",
  "you",
]);

const SIGN_OFFS: ReadonlySet<string> = new Set([
  "best",
  "cheers",
  "regards",
  "thanks",
]);

/** Six words is the shortest run that reads as a clause worth a stop. */
const MIN_WORDS_BEFORE_SPLIT = 4;
const MIN_WORDS_BEFORE_COMMA = 3;

type Boundary = {
  index: number;
  mark: "." | "?" | ",";
  /** Where the new sentence's text starts, after any absorbed words. */
  textStart: number;
};

/** Cues a list item never opens with, because the bullet is the step. */
const DROPPED_IN_LIST: ReadonlySet<string> = new Set([
  "after that",
  "and then",
  "finally",
  "next",
  "then",
]);

const cueAt = (
  tokens: readonly Token[],
  index: number,
  cues: ReadonlyArray<readonly string[]>,
): number => {
  for (const cue of cues) {
    if (index + cue.length > tokens.length) continue;
    const matched = cue.every(
      (word, offset) => tokens[index + offset]?.lower === word,
    );
    if (matched) return cue.length;
  }
  return 0;
};

const sentenceStartOf = (
  text: string,
  tokens: readonly Token[],
  from: number,
  index: number,
): number => {
  for (let cursor = index - 1; cursor >= from; cursor -= 1) {
    const gap = text.slice(tokens[cursor].end, tokens[cursor + 1].start);
    if (/[.!?]/u.test(gap)) return cursor + 1;
  }
  return from;
};

const tokenWord = (tokens: readonly Token[], index: number): string =>
  tokens[index]?.lower ?? "";

/** Auxiliaries that also open an imperative, so "do the dishes" is a command. */
const AUXILIARY_IMPERATIVES: ReadonlySet<string> = new Set(["do", "have"]);

const DETERMINERS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "her",
  "his",
  "its",
  "my",
  "our",
  "that",
  "the",
  "their",
  "these",
  "this",
  "those",
  "your",
]);

/**
 * "do the dishes" is a command with an object, not an inverted question. Only a
 * bare auxiliary, determiner and noun reads that way, so "do the dishes need
 * washing" stays a question.
 */
const IMPERATIVE_OBJECT_DETERMINERS: ReadonlySet<string> = new Set(["a", "an"]);

const opensImperativeObject = (
  tokens: readonly Token[],
  start: number,
  end: number,
): boolean => {
  if (!AUXILIARY_IMPERATIVES.has(tokenWord(tokens, start))) return false;
  if (!DETERMINERS.has(tokenWord(tokens, start + 1))) return false;
  if (end - start === 3) return true;
  // "have a nice day" puts one adjective between the determiner and the noun.
  // In an inverted question the subject is followed by its verb, so the longer
  // shape is accepted only for "have" with "a" or "an"; "does the app work"
  // stays a question.
  return (
    end - start === 4 &&
    tokenWord(tokens, start) === "have" &&
    IMPERATIVE_OBJECT_DETERMINERS.has(tokenWord(tokens, start + 1))
  );
};

/** "how many are there": a degree word between the wh-word and the auxiliary. */
const opensDegreeQuestion = (tokens: readonly Token[], at: number): boolean =>
  DEGREE_WORDS.has(tokenWord(tokens, at)) &&
  AUXILIARIES.has(tokenWord(tokens, at + 1));

/**
 * Wh-words that can be the subject of their own clause. English asks those
 * questions without inversion: "Who called?", "What happened yesterday?".
 */
const WH_SUBJECT_WORDS: ReadonlySet<string> = new Set([
  "what",
  "which",
  "who",
  "whose",
]);

/**
 * Verbs that read as the predicate of a subject question. The list is closed on
 * purpose. "What matters most is the team" and "What I need is a break" are
 * statements, and a question mark on one is a defect a reader notices at once,
 * so a wh-word before an arbitrary verb is not enough evidence.
 */
const WH_SUBJECT_VERBS: ReadonlySet<string> = new Set([
  "arrived",
  "broke",
  "called",
  "came",
  "caused",
  "changed",
  "cost",
  "died",
  "happened",
  "happens",
  "helped",
  "left",
  "made",
  "paid",
  "said",
  "started",
  "stopped",
  "took",
  "went",
  "won",
  "wrote",
]);

/**
 * A question needs inversion, a wh-word with an auxiliary, or a wh-word as the
 * subject of its own clause. A sentence that merely opens with "what" or "will"
 * is not one: "What I need is a break" and "Will Smith is here" are statements,
 * and a question mark on them is a defect a reader notices immediately.
 */
const opensQuestion = (
  tokens: readonly Token[],
  start: number,
  end: number,
): boolean => {
  if (end - start < 2) return false;
  if (opensImperativeObject(tokens, start, end)) return false;
  const first = tokenWord(tokens, start);
  if (AUXILIARIES.has(first)) {
    return QUESTION_SUBJECTS.has(tokenWord(tokens, start + 1));
  }
  if (!WH_WORDS.has(first)) return false;
  if (AUXILIARIES.has(tokenWord(tokens, start + 1))) return true;
  if (opensDegreeQuestion(tokens, start + 1)) return true;
  return (
    WH_SUBJECT_WORDS.has(first) &&
    WH_SUBJECT_VERBS.has(tokenWord(tokens, start + 1))
  );
};

/**
 * Whether a sentence opens like a question, under the same rule the boundary
 * pass uses. The second question pass shares it so a command such as "do the
 * dishes" is not given a question mark by a weaker second definition.
 */
export const opensQuestionText = (text: string): boolean => {
  const tokens = tokenize(text);
  return opensQuestion(tokens, 0, tokens.length);
};

/**
 * The conjunction the cut absorbs, when it may.
 *
 * The words between the conjunction and the cue are all that survives in the
 * separator, and a separator that is not whitespace is replaced with one space.
 * So the conjunction is absorbed only when the gap holds whitespace alone. A
 * dictated emoji or symbol there is content, and "build and \u{1F44D} then we checked"
 * must keep it.
 */
const absorbConjunction = (
  text: string,
  tokens: readonly Token[],
  index: number,
  lastBoundary: number,
): number => {
  if (index - 1 <= lastBoundary) return index;
  if (!ABSORBED_CONJUNCTIONS.has(tokens[index - 1]?.lower ?? "")) return index;
  const gap = text.slice(tokens[index - 1].end, tokens[index].start);
  return /^\s*$/u.test(gap) ? index - 1 : index;
};

type CueMatch = { length: number; split: boolean };

const matchCue = (tokens: readonly Token[], index: number): CueMatch | null => {
  const splitLength = cueAt(tokens, index, SPLIT_CUES);
  if (splitLength > 0) return { length: splitLength, split: true };
  const commaLength = cueAt(tokens, index, COMMA_CUES);
  return commaLength > 0 ? { length: commaLength, split: false } : null;
};

const cueAllowed = (
  tokens: readonly Token[],
  index: number,
  cue: CueMatch,
  sinceBoundary: number,
  listMode: boolean,
): boolean => {
  if (!canOpenClause(tokens[index + cue.length])) return false;
  if (
    cue.split &&
    tokens[index].lower === "so" &&
    SO_OBJECTS.has(tokens[index + cue.length]?.lower ?? "")
  ) {
    return false;
  }
  const proseMinimum = cue.split
    ? MIN_WORDS_BEFORE_SPLIT
    : MIN_WORDS_BEFORE_COMMA;
  return sinceBoundary >= (listMode ? 2 : proseMinimum);
};

/**
 * The stop a splitting cue closes on: a question when the clause it ends opens
 * like one, a full stop otherwise. A comma cue only ever adds a comma.
 */
const cueMark = (
  text: string,
  tokens: readonly Token[],
  cue: CueMatch,
  cut: number,
  lastBoundary: number,
): Boundary["mark"] => {
  if (!cue.split) return ",";
  const sentenceStart = sentenceStartOf(text, tokens, lastBoundary, cut);
  return opensQuestion(tokens, sentenceStart, cut) ? "?" : ".";
};

/**
 * Where the text after the cue begins.
 *
 * Only a cue the list never needs is dropped. An absorbed conjunction before
 * the cue is skipped, but the cue itself stays. Whatever the cue's own words do
 * not cover, such as an emoji typed after it, is kept: dropping the gap
 * wholesale deleted it.
 */
const cueTextStart = (
  text: string,
  tokens: readonly Token[],
  index: number,
  cue: CueMatch,
  listMode: boolean,
): number => {
  const start = tokens[index].start;
  if (!listMode) return start;
  const phrase = tokens
    .slice(index, index + cue.length)
    .map((token) => token.lower)
    .join(" ");
  if (!DROPPED_IN_LIST.has(phrase)) return start;
  const afterCue = tokens[index + cue.length]?.start ?? start;
  const cueEnd = tokens[index + cue.length - 1]?.end ?? afterCue;
  const gap = text.slice(cueEnd, afterCue);
  const keptStart = cueEnd + (gap.length - gap.trimStart().length);
  return Math.min(keptStart, afterCue);
};

/** The cue that may split here, or null when this position carries none. */
const cueForSplit = (
  tokens: readonly Token[],
  index: number,
  sinceBoundary: number,
  listMode: boolean,
): CueMatch | null => {
  const cue = matchCue(tokens, index);
  if (!cue || !cueAllowed(tokens, index, cue, sinceBoundary, listMode)) {
    return null;
  }
  // "we can ship today or then we can wait" is two alternatives in one
  // sentence. Absorbing the "or" would delete the word that carries the
  // alternative, so this cue does not split at all.
  if (cue.split && tokenWord(tokens, index - 1) === "or") return null;
  // "i think we should also send the report": the cue is an adverb between a
  // modal and the verb it governs, so the clause never ended there. The
  // question check keeps a cue followed by a subject splitting as before.
  if (sitsBetweenModalAndVerb(tokens, index, cue)) return null;
  return cue;
};

/** Whether the cue at `index` is an adverb inside one clause, not a boundary. */
const sitsBetweenModalAndVerb = (
  tokens: readonly Token[],
  index: number,
  cue: CueMatch,
): boolean => {
  if (!cue.split) return false;
  const following = tokenWord(tokens, index + cue.length);
  return (
    AUXILIARIES.has(tokenWord(tokens, index - 1)) &&
    IMPERATIVE_OPENERS.has(following) &&
    !CLAUSE_OPENERS.has(following)
  );
};

/**
 * Dictation often already carries the comma, and a second pass over the
 * engine's own output must not stack another one.
 */
const alreadyMarkedBefore = (text: string, cutStart: number): boolean =>
  /[.,;:!?]$/u.test(text.slice(0, cutStart).trimEnd());

/** The boundary a cue phrase marks, or null when it cannot split here. */
const cueBoundary = (
  text: string,
  tokens: readonly Token[],
  spans: readonly ProtectedSpan[],
  index: number,
  sinceBoundary: number,
  lastBoundary: number,
  listMode: boolean,
): Boundary | null => {
  const cue = cueForSplit(tokens, index, sinceBoundary, listMode);
  if (!cue) return null;
  const start = tokens[index].start;
  const cueEnd = tokens[index + cue.length - 1]?.end ?? start + cue.length;
  if (overlapsProtectedSpan(start, cueEnd, spans)) return null;
  const cut = absorbConjunction(text, tokens, index, lastBoundary);
  if (!cue.split && alreadyMarkedBefore(text, tokens[cut].start)) return null;
  // "but" carries the contrast the period does not, so the absorbed conjunction
  // stays at the head of the new sentence. "and then" drops its conjunction,
  // which adds nothing once the break does the joining.
  const keepsConjunction = cut !== index && tokenWord(tokens, cut) === "but";
  return {
    index: cut,
    mark: cueMark(text, tokens, cue, cut, lastBoundary),
    textStart: keepsConjunction
      ? tokens[cut].start
      : cueTextStart(text, tokens, index, cue, listMode),
  };
};

/**
 * A pronoun that opens a clause with a verb starts a sentence of its own.
 *
 * "Send it to jane she is handling the vendor" is two sentences, and "she is"
 * is the signal. Two shapes block the split. A reporting verb takes the
 * clause as its complement, so "I think he is right" stays one sentence. An
 * infinitive before the pronoun closes the sentence first, so "in order to
 * ship we need tests" stays one too.
 */
/**
 * "in order to ship we need tests" is one clause. The infinitive before the
 * pronoun closes the sentence, and that is the clause the pronoun does not open.
 */
const afterInfinitiveOpener = (
  tokens: readonly Token[],
  index: number,
): boolean =>
  tokenWord(tokens, index - 2) === "to" &&
  IMPERATIVE_OPENERS.has(tokenWord(tokens, index - 1));

const pronounOpensClause = (tokens: readonly Token[], index: number): boolean =>
  SENTENCE_SUBJECTS.has(tokens[index].lower) &&
  SUBJECT_VERBS.has(tokenWord(tokens, index + 1)) &&
  !SUBORDINATORS.has(tokenWord(tokens, index - 1)) &&
  !afterInfinitiveOpener(tokens, index);

const pronounBoundary = (
  tokens: readonly Token[],
  index: number,
  sinceBoundary: number,
): Boundary | null => {
  if (sinceBoundary < MIN_WORDS_BEFORE_SPLIT) return null;
  if (!pronounOpensClause(tokens, index)) return null;
  // "or then we can wait" is the alternative half of one sentence, so no cut
  // may land inside it.
  if (
    tokenWord(tokens, index - 1) === "then" &&
    tokenWord(tokens, index - 2) === "or"
  ) {
    return null;
  }
  return { index, mark: ".", textStart: tokens[index].start };
};

/**
 * "buy milk eggs and finish the report" is a list step, and the conjunction
 * carries no meaning of its own once the bullet separates the step.
 */
const listImperativeSplit = (
  tokens: readonly Token[],
  index: number,
  sinceBoundary: number,
  spans: readonly ProtectedSpan[],
  listMode: boolean,
): boolean => {
  if (!listMode) return false;
  if (tokens[index].lower !== "and") return false;
  if (!IMPERATIVE_OPENERS.has(tokenWord(tokens, index + 1))) return false;
  if (sinceBoundary < MIN_WORDS_BEFORE_COMMA) return false;
  const start = tokens[index].start;
  const verbStart = tokens[index + 1]?.start ?? start;
  // The cut deletes everything between the conjunction and the verb. A span
  // that opens there means the verb sits inside quoted or code text, and the
  // cut would take the delimiter with it.
  return !overlapsProtectedSpan(start, verbStart, spans);
};

/** Verbs that take "thanks" as their object, so it is not a closing there. */
const THANKS_OBJECT_VERBS: ReadonlySet<string> = new Set([
  "express",
  "give",
  "owe",
  "said",
  "say",
  "says",
  "send",
  "sent",
]);

/** A closing such as "thanks" only closes near the end of the dictation. */
const isSignOff = (
  tokens: readonly Token[],
  index: number,
  sinceBoundary: number,
): boolean =>
  sinceBoundary >= 5 &&
  SIGN_OFFS.has(tokens[index].lower) &&
  index >= tokens.length - 3 &&
  !(
    tokens[index].lower === "thanks" &&
    (THANKS_OBJECT_VERBS.has(tokenWord(tokens, index - 1)) ||
      tokenWord(tokens, index + 1) === "to")
  );

const boundaryAt = (
  text: string,
  tokens: readonly Token[],
  spans: readonly ProtectedSpan[],
  index: number,
  sinceBoundary: number,
  lastBoundary: number,
  listMode: boolean,
): Boundary | null => {
  const cue = cueBoundary(
    text,
    tokens,
    spans,
    index,
    sinceBoundary,
    lastBoundary,
    listMode,
  );
  if (cue || matchCue(tokens, index)) return cue;
  const start = tokens[index].start;
  if (listImperativeSplit(tokens, index, sinceBoundary, spans, listMode)) {
    return { index, mark: ".", textStart: tokens[index + 1]?.start ?? start };
  }
  if (isSignOff(tokens, index, sinceBoundary)) {
    return { index, mark: ".", textStart: start };
  }
  return pronounBoundary(tokens, index, sinceBoundary);
};

/**
 * Whether the gap between two words holds a mark that ends a sentence.
 *
 * A dot that closes an abbreviation ("Dr. Smith") is part of the word, not a
 * boundary, and counting it as one delays the next sentence break. The gap can
 * hold more than one mark, as in `build?! Then`, and a mark that fails on its
 * own, such as a `?` followed by `!` with no space, must not stop the scan
 * before the one that qualifies.
 */
const gapClosesSentence = (
  text: string,
  gap: string,
  gapStart: number,
  spans: readonly ProtectedSpan[],
): boolean => {
  for (let offset = 0; offset < gap.length; offset += 1) {
    if (!/[.!?…。！？]/u.test(gap[offset] ?? "")) continue;
    if (endsSentenceAt(text, offset + gapStart, spans)) return true;
  }
  return false;
};

/**
 * The index of the mark that closes the sentence ending at `end`, or -1.
 *
 * The mark can sit inside the last token rather than the gap, as in `it."` or
 * `(finally.)`, and a boundary that misses it inserts a second mark after the
 * closer.
 */
const tailCloseIndex = (text: string, end: number): number => {
  let index = end - 1;
  while (index >= 0 && /["'\u201d\u2019)\]}]/u.test(text[index] ?? "")) {
    index -= 1;
  }
  return index >= 0 && /[.!?…。！？]/u.test(text[index] ?? "") ? index : -1;
};

const findBoundaries = (
  text: string,
  tokens: readonly Token[],
  spans: readonly ProtectedSpan[],
  listMode: boolean,
): Boundary[] => {
  const boundaries: Boundary[] = [];
  // Prose gets one boundary per four words so a chatty sentence is not chopped
  // up. A list step is short by nature, and every cue in list mode already
  // waits for its own two words, so the cap would merge the later steps.
  const limit = listMode ? tokens.length : Math.floor(tokens.length / 4);
  let sinceBoundary = 0;
  let lastBoundary = 0;
  const push = (boundary: Boundary): void => {
    boundaries.push(boundary);
    lastBoundary = boundary.index;
    sinceBoundary = 0;
  };
  for (
    let index = 1;
    index < tokens.length && boundaries.length < limit;
    index += 1
  ) {
    const gapStart = tokens[index - 1].end;
    const gap = text.slice(gapStart, tokens[index].start);
    const tail = tailCloseIndex(text, gapStart);
    if (
      gapClosesSentence(text, gap, gapStart, spans) ||
      (tail >= 0 && endsSentenceAt(text, tail, spans))
    ) {
      lastBoundary = index;
      sinceBoundary = 0;
      continue;
    }
    sinceBoundary += 1;
    const boundary = boundaryAt(
      text,
      tokens,
      spans,
      index,
      sinceBoundary,
      lastBoundary,
      listMode,
    );
    // A mark placed inside quoted, code or dictionary text splits the speaker's
    // own words, so the boundary waits for the span to end.
    if (
      boundary &&
      !overlapsProtectedSpan(
        tokens[boundary.index].start,
        tokens[boundary.index].end,
        spans,
      )
    ) {
      push(boundary);
    }
  }
  return boundaries;
};

const capitalizeAt = (text: string, index: number): string => {
  const { char, width } = pointAt(text, index);
  if (!/\p{L}/u.test(char)) return text;
  return `${text.slice(0, index)}${char.toUpperCase()}${text.slice(index + width)}`;
};

/**
 * The width of one character, in UTF-16 units.
 *
 * A sentence that opens with an emoji starts inside a surrogate pair, and
 * slicing it one unit wide emits half a pair, which renders as a replacement
 * glyph. Every other character is one unit.
 */
const firstCharLength = (text: string, index: number): number => {
  const codePoint = text.codePointAt(index);
  return codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
};

/**
 * Where the sentence before this boundary ends, and the whitespace and absorbed
 * conjunction the cut leaves in its place.
 */
const boundaryCut = (
  text: string,
  token: Token,
  boundary: Boundary,
  cursor: number,
): { cut: number; separator: string } => {
  let cut = token.start;
  while (cut > cursor && /\s/u.test(text.charAt(cut - 1))) cut -= 1;
  // The cut walked back over the whitespace before the token, so that run is
  // read here and a break the speaker dictated survives the cut.
  // The cue words between the absorbed token and the new sentence are dropped,
  // so the separator keeps their whitespace and line breaks but not the words.
  const afterAbsorbed =
    token.end <= boundary.textStart
      ? text.slice(token.end, boundary.textStart).replace(/\S/gu, "")
      : "";
  return { cut, separator: text.slice(cut, token.start) + afterAbsorbed };
};

/**
 * A dictated paragraph break is a pause the speaker made, so the mark goes
 * before the break and the break keeps its newline without the spaces around it.
 * Anything else becomes the single space a sentence break reads as.
 */
const separatorText = (separator: string): string =>
  separator.includes("\n")
    ? separator
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n")
    : " ";

/**
 * The first character of the new sentence. A boundary that lands inside quoted,
 * code or dictionary text must not change its case: the speaker's own words are
 * what the span protects.
 */
const boundaryHead = (
  text: string,
  tokenStart: number,
  mark: string,
  capitalize: boolean,
  spans: readonly ProtectedSpan[],
  width: number,
): string => {
  const insideSpan = spans.some(
    (span) => span.start <= tokenStart && tokenStart < span.end,
  );
  const source =
    capitalize && mark !== "," && !insideSpan
      ? capitalizeAt(text, tokenStart)
      : text;
  return source.slice(tokenStart, tokenStart + width);
};

const assemble = (
  text: string,
  tokens: readonly Token[],
  boundaries: readonly Boundary[],
  capitalize: boolean,
  spans: readonly ProtectedSpan[],
): { text: string; applied: Boundary[] } => {
  if (boundaries.length === 0) return { text, applied: [] };
  let out = "";
  let cursor = 0;
  const applied: Boundary[] = [];
  for (const boundary of boundaries) {
    const { cut, separator } = boundaryCut(
      text,
      tokens[boundary.index],
      boundary,
      cursor,
    );
    // A boundary that would replace a mark the protected text ends on is
    // declined, so a dictionary term saved as "Acme," keeps its comma instead
    // of becoming "Acme.". A protected full stop already reads as the sentence
    // end, and the mark below reuses it instead.
    if (
      overlapsProtectedSpan(cut - 1, cut, spans) &&
      /[,;:]/u.test(text.charAt(cut - 1))
    ) {
      continue;
    }
    applied.push(boundary);
    out += text.slice(cursor, cut);
    // A closer belongs to the sentence its mark ended, so the mark this boundary
    // adds goes back inside it, as in `He said "ship it." Then`, and never after
    // it. A closer that ends quoted, code or dictionary text is the speaker's
    // own words, so the mark stays outside it instead of editing them.
    const cutEndsProtectedSpan = overlapsProtectedSpan(cut - 1, cut, spans);
    // Quoted text that already closes its sentence needs no second mark, so the
    // boundary only opens the next one.
    const mark =
      cutEndsProtectedSpan && /[.!?\u2026]$/u.test(withoutSentenceClosers(out))
        ? ""
        : boundary.mark;
    const bare =
      boundary.mark === "," || cutEndsProtectedSpan
        ? out
        : withoutSentenceClosers(out);
    const closers = out.slice(bare.length);
    // A boundary replaces a weak trailing mark rather than stacking on it. The
    // speaker dictated "Tuesday," and the next clause starts a sentence, so the
    // comma goes and the full stop takes its place, not "Tuesday,.". A full
    // stop already there is the same case, so "Acme Inc." does not become
    // "Acme Inc..".
    //
    // With no mark to add, nothing replaces the speaker's own mark, so it
    // stays. A dictionary term saved as "Acme Club." ends on its period, and
    // that period is the whole reason the boundary was read here: stripping it
    // left "Acme Club Then we shipped", with no mark and a capital after it.
    const trailingMark = bare.at(-1) ?? "";
    // `bare` drops the closing marks its last mark ended and `out` carries the
    // marks earlier boundaries added, so the trailing mark's position is the cut
    // minus the stripped closers, not `bare.length` in `out`.
    const trailingMarkStart = cut - 1 - (out.length - bare.length);
    if (
      mark !== "," &&
      mark !== "" &&
      /[,;:.]/u.test(trailingMark) &&
      !overlapsProtectedSpan(trailingMarkStart, trailingMarkStart + 1, spans)
    ) {
      out = bare.slice(0, -1);
    }
    const width = firstCharLength(text, boundary.textStart);
    out += mark + closers + separatorText(separator);
    out += boundaryHead(
      text,
      boundary.textStart,
      boundary.mark,
      capitalize,
      spans,
      width,
    );
    cursor = boundary.textStart + width;
  }
  return { text: out + text.slice(cursor), applied };
};

/**
 * The mark a sentence ends on. Only a full stop is replaced, because that is
 * the default the speaker did not choose. An exclamation or question mark they
 * dictated is theirs, and inference does not overwrite it.
 */
const withTrailingMark = (
  sentence: string,
  mark: string,
  spans: readonly ProtectedSpan[],
): string => {
  const trimmed = sentence.trimEnd();
  const bare = withoutSentenceClosers(trimmed);
  const closers = trimmed.slice(bare.length);
  // A mark the speaker dictated inside the quote is theirs, and it already
  // closes the sentence: `Did he ask "is it ready?"` keeps its own mark.
  if (bare.endsWith(mark)) return trimmed;
  // A dictated exclamation or question mark is the speaker's, in either width.
  // The boundary scan reads the full-width marks, so this check must too.
  if (/[!?\uFF01\uFF1F]$/u.test(bare)) return trimmed;
  // A protected term that ends on its own mark keeps it. A quoted sentence is
  // the exception: its dictated stop is the sentence's mark, and the inferred
  // mark goes outside the quote.
  const trailingIndex = bare.length - 1;
  const trailingSpan = spans.find(
    (span) => span.start <= trailingIndex && trailingIndex < span.end,
  );
  if (
    /[.,;:]/u.test(bare.charAt(trailingIndex)) &&
    trailingSpan !== undefined &&
    !trailingSpan.kinds.includes("quoted")
  ) {
    return trimmed;
  }
  // A dictated pause or full stop at the end is replaced rather than stacked
  // under the mark, so "file," never becomes "file,?".
  const head = /[.,;:]$/u.test(bare) ? bare.slice(0, -1) : bare;
  // The inferred mark goes after a closing quote or bracket. The quote is the
  // object of the question, not a question of its own, so `Can you show me
  // "ready".` closes as `Can you show me "ready"?` and never `"ready?"`.
  return `${head}${closers}${mark}`;
};

type Protected = (start: number, end: number) => boolean;

const addGreetingComma = (
  sentence: string,
  capitalize: boolean,
  isProtected: Protected,
): string => {
  const tokens = tokenize(sentence);
  if (tokens.length < 3) return sentence;
  if (!GREETING_HEADS.has(tokens[0].lower)) return sentence;
  const vocative = !GREETING_NON_VOCATIVE.has(tokens[1].lower);
  const target = vocative ? tokens[1] : tokens[0];
  if (isProtected(target.start, target.end)) return sentence;
  const after = sentence.slice(target.end);
  if (/^\s*,/u.test(after)) return sentence;
  const head = sentence.slice(0, target.start);
  const word = sentence.slice(target.start, target.end);
  const keepsCase =
    !capitalize ||
    GREETING_COLLECTIVES.has(word.toLowerCase()) ||
    /\p{Lu}/u.test(word);
  return `${head}${keepsCase ? word : capitalizeWord(word)},${after}`;
};

const addLeadingAdverbialComma = (
  sentence: string,
  isProtected: Protected,
): string => {
  const tokens = tokenize(sentence);
  if (tokens.length < 4) return sentence;
  if (!LEADING_ADVERBIALS.has(tokens[0].lower)) return sentence;
  if (tokens[1].lower === "that") return sentence;
  if (isProtected(tokens[0].start, tokens[0].end)) return sentence;
  const after = sentence.slice(tokens[0].end);
  if (/^\s*,/u.test(after)) return sentence;
  return `${sentence.slice(0, tokens[0].end)},${after}`;
};

const withSentenceCommas = (
  text: string,
  capitalize: boolean,
  spans: readonly ProtectedSpan[],
): { text: string; changed: boolean } => {
  let changed = false;
  const parts: string[] = [];
  let cursor = 0;
  // The splitter leaves the whitespace between sentences out of every span, so
  // the gap is copied through rather than rebuilt from a join.
  for (const span of sentenceSpans(text, spans)) {
    parts.push(text.slice(cursor, span.start));
    const original = text.slice(span.start, span.end);
    // A comma that lands on quoted, code or dictionary text would rewrite the
    // speaker's own words, so the sentence keeps the punctuation it arrived
    // with.
    const isProtected = (start: number, end: number): boolean =>
      overlapsProtectedSpan(span.start + start, span.start + end, spans);
    const next = addLeadingAdverbialComma(
      addGreetingComma(original, capitalize, isProtected),
      isProtected,
    );
    if (next !== original) changed = true;
    parts.push(next);
    cursor = span.end;
  }
  parts.push(text.slice(cursor));
  return { text: parts.join(""), changed };
};

/**
 * The question mark a dictated question ends on, or the text unchanged when
 * the pass is asked to leave marks alone or the last sentence does not open a
 * question.
 */
const closeWithQuestionMark = (
  text: string,
  dictionaryTerms: readonly string[],
  inferQuestionMark: boolean,
  opensQuestionCarried: boolean,
): string => {
  if (!inferQuestionMark) return text;
  const protectedSpans = findProtectedSpans(text, dictionaryTerms);
  const spans = sentenceSpans(text, protectedSpans);
  const lastSpan = spans.at(-1);
  if (!lastSpan) return text;
  const tailTokens = tokenize(text.slice(lastSpan.start, lastSpan.end));
  // A long dictation is corrected in chunks, so the opener of the last
  // sentence can sit in an earlier chunk. The caller carries that context in.
  // It only describes the closing sentence when the chunk holds exactly one,
  // because an opener cannot carry across a boundary this text already has.
  const carried = opensQuestionCarried && spans.length === 1;
  return carried || opensQuestion(tailTokens, 0, tailTokens.length)
    ? withTrailingMark(text, "?", protectedSpans)
    : text;
};

const punctuationRuleIds = (
  boundaries: ReadonlyArray<{ mark: string }>,
  salutationChanged: boolean,
  addedQuestionMark: boolean,
): string[] => {
  const marks = new Set(boundaries.map((boundary) => boundary.mark));
  const ruleIds: string[] = [];
  if (marks.has(".") || marks.has("?")) {
    ruleIds.push("punctuation.sentence-split");
  }
  if (marks.has("?") || addedQuestionMark) {
    ruleIds.push("punctuation.question-mark");
  }
  if (marks.has(",")) ruleIds.push("punctuation.clause-comma");
  if (salutationChanged) ruleIds.push("punctuation.salutation-comma");
  return ruleIds;
};

/**
 * Restores the sentence and clause punctuation a dictation engine drops.
 *
 * The transforms downstream read sentences, so an unpunctuated dictation
 * arrives as one long sentence and every structured style collapses into one
 * block. This pass inserts the boundaries a speaker marked with "then", "so" or
 * "but", the comma a greeting or a leading adverb needs, and the question mark a
 * question ends on. It is deliberately conservative: a cue only splits when a
 * clause can open after it and enough words precede it, so "and then some"
 * stays one sentence.
 */
export const restorePunctuation = (
  text: string,
  dictionaryTerms: readonly string[] = [],
  options: {
    listMode?: boolean;
    /**
     * False leaves the speaker's casing alone. Structured formats call this
     * pass with the user's capitalization setting off, because the sentence
     * boundaries are what make an email or a list a format rather than one
     * run-on line.
     */
    capitalize?: boolean;
    /** The dictation language. Every cue in this pass is English. */
    language?: string;
    /**
     * False leaves the first character alone, because the text continues a
     * sentence that opened in an earlier chunk of the same dictation.
     */
    capitalizeStart?: boolean;
    /**
     * False keeps the last sentence from gaining an inferred mark, because the
     * dictation carries on past this text.
     */
    closeEnd?: boolean;
    /**
     * False keeps a question from gaining a mark it was not dictated with.
     * The structured formats still restore their boundaries, but the
     * punctuation toggle decides whether the last sentence is read as a
     * question.
     */
    inferQuestionMark?: boolean;
    /**
     * The last sentence opened as a question in an earlier chunk of a long
     * dictation, so its mark is inferred here even though this chunk does not
     * carry the opener.
     */
    opensQuestionCarried?: boolean;
  } = {},
): { text: string; ruleIds: string[] } => {
  const trimmed = text.trim();
  if (!trimmed) return { text: trimmed, ruleIds: [] };
  if (!isEnglishSanitizeLanguage(options.language)) {
    return { text: trimmed, ruleIds: [] };
  }
  const capitalize = options.capitalize ?? true;
  const capitalizeStart = options.capitalizeStart ?? true;
  const closeEnd = options.closeEnd ?? true;
  const tokens = tokenize(trimmed);
  const spans = findProtectedSpans(trimmed, dictionaryTerms);
  const inferQuestionMark = options.inferQuestionMark ?? true;
  // Every "?" a boundary carries was inferred from a cue, so the option has to
  // reach the clause marks and not only the closing one.
  const boundaries = findBoundaries(
    trimmed,
    tokens,
    spans,
    options.listMode ?? false,
  ).map((boundary): Boundary =>
    inferQuestionMark || boundary.mark !== "?"
      ? boundary
      : { ...boundary, mark: "." },
  );
  const assembled = assemble(trimmed, tokens, boundaries, capitalize, spans);
  const capitalized =
    capitalize && capitalizeStart && !isProtectedIndex(spans, 0)
      ? capitalizeAt(assembled.text, 0)
      : assembled.text;
  const sentences = withSentenceCommas(
    capitalized,
    capitalize,
    findProtectedSpans(capitalized, dictionaryTerms),
  );
  const finalText = closeEnd
    ? closeWithQuestionMark(
        sentences.text,
        dictionaryTerms,
        inferQuestionMark,
        options.opensQuestionCarried ?? false,
      )
    : sentences.text;
  return {
    text: finalText,
    ruleIds: punctuationRuleIds(
      assembled.applied,
      sentences.changed,
      finalText !== sentences.text,
    ),
  };
};
