import { isEnglishSanitizeLanguage } from "./sanitize-language.utils";

/**
 * Deterministic spoken formatting commands.
 *
 * Pipeline: after replacements and the hallucination strip, before
 * hashtag/pound conversions. Explicit non-English languages are left alone.
 * Auto-detect applies the English command grammar because commands only match
 * exact English word sequences; otherwise the default-on feature would become
 * a silent no-op for the first-class `auto` setting. Isolated "scratch that"
 * drops the previous sentence. Abbreviations such as "Dr." are not sentence
 * boundaries. Only "scratch that" undoes speech.
 *
 * Command words are also ordinary English nouns and verbs ("the billing
 * period", "scratch that off my list"), so a match only applies where the
 * words cannot be part of the surrounding sentence.
 */

const isEnglishSpokenCommandLanguage = (
  language: string | undefined,
): boolean =>
  language?.trim().toLowerCase() === "auto" ||
  isEnglishSanitizeLanguage(language);

type InsertCommand = {
  kind: "insert";
  words: string[];
  value: string;
  attachLeft?: boolean;
  structural?: boolean;
  // Also an ordinary noun, so it only applies where it closes a clause.
  clauseFinal?: boolean;
  blockedFollowers?: string[][];
  blockedPredecessors?: string[][];
};

type ScratchCommand = {
  kind: "scratch";
  words: string[];
};

type SpokenCommand = InsertCommand | ScratchCommand;

const insert = (
  words: string[],
  value: string,
  extras?: Omit<InsertCommand, "kind" | "words" | "value">,
): InsertCommand => ({ kind: "insert", words, value, ...extras });

const COMMANDS: SpokenCommand[] = [
  { kind: "scratch", words: ["scratch", "that"] },
  insert(["new", "paragraph"], "\n\n", { structural: true }),
  insert(["next", "paragraph"], "\n\n", { structural: true }),
  insert(["new", "line"], "\n", {
    structural: true,
    blockedFollowers: [["of"]],
  }),
  insert(["next", "line"], "\n", {
    structural: true,
    blockedFollowers: [["of"]],
  }),
  insert(["line", "break"], "\n", { structural: true }),
  insert(["newline"], "\n", { structural: true, blockedFollowers: [["of"]] }),
  insert(["question", "mark"], "?", { attachLeft: true }),
  insert(["exclamation", "mark"], "!", { attachLeft: true }),
  insert(["exclamation", "point"], "!", { attachLeft: true }),
  insert(["full", "stop"], ".", { attachLeft: true }),
  insert(["open", "parenthesis"], "("),
  insert(["close", "parenthesis"], ")", { attachLeft: true }),
  insert(["left", "parenthesis"], "("),
  insert(["right", "parenthesis"], ")", { attachLeft: true }),
  insert(["open", "paren"], "("),
  insert(["close", "paren"], ")", { attachLeft: true }),
  insert(["open", "quote"], '"'),
  insert(["close", "quote"], '"', { attachLeft: true }),
  insert(["open", "quotes"], '"'),
  insert(["close", "quotes"], '"', { attachLeft: true }),
  insert(["dot", "dot", "dot"], "..."),
  insert(["comma"], ",", {
    attachLeft: true,
    blockedPredecessors: [["oxford"], ["inverted"], ["serial"]],
    // `blockedPredecessors` cannot see this case, because the modifier FOLLOWS the
    // head: "comma separated values" is one noun phrase. The command fired and the
    // word `comma` was removed from the middle of it, which is silent data loss --
    // the class this module's header ranks above a miss that only mispunctuates.
    // "a comma separated list" was already spared, by the determiners rule above,
    // which is why only some of these were corrupting.
    //
    // Two consequences worth stating, because neither is visible from this command
    // alone. First, a blocked follower withdraws the command from
    // `commandFollowsAt`, so a `period` immediately before this noun phrase stops
    // firing too: "values period comma delimited list" used to become
    // "values., delimited list" and is now left alone. That direction is
    // conservative -- fewer invented stops, never more -- but it is a change to
    // `period` behaviour caused from here.
    //
    // Second, the list is closed, on the same policy as the `period` list below:
    // `separated`, `delimited` and `spliced` are the standard compounds, and a
    // modifier nobody thought of still costs a word ("comma quoting rules" becomes
    // ", quoting rules"). Add one when a compound noun built on "comma" is missing
    // from this list, not when a sentence is mispunctuated.
    blockedFollowers: [["separated"], ["delimited"], ["spliced"]],
  }),
  insert(["period"], ".", {
    attachLeft: true,
    clauseFinal: true,
    // `clauseFinal` above is the only mid-sentence guard: "the sprint period
    // ends" fails it, so the deny-list never runs there. This list covers the
    // one case `clauseFinal` cannot see, a compound noun built on "period" at
    // the end of a dictation ("until the notice period."), where the missing
    // next token makes the position ambiguous.
    //
    // The head noun is always "period", so these modifiers are a closed,
    // reviewable set rather than an open class of English. Add one when a
    // compound noun built on "period" is missing from this list, not when a
    // sentence is mispunctuated. A modifier nobody thought of still gets a
    // full stop. That is a visible cosmetic error, not silent data loss,
    // which is why this list is kept instead of replaced by a heuristic.
    blockedPredecessors: [
      ["time"],
      ["trial"],
      ["grace"],
      ["billing"],
      ["reporting"],
      ["waiting"],
      ["cooling"],
      ["notice"],
      ["probation"],
      ["probationary"],
      ["transition"],
      ["fiscal"],
      ["accounting"],
      ["payment"],
      ["rental"],
      ["warranty"],
      ["vesting"],
      ["blackout"],
      ["retention"],
      ["semester"],
      ["sprint"],
      ["quarter"],
      ["observation"],
      ["registration"],
      ["exercise"],
      ["correction"],
      ["hold"],
      ["embargo"],
      ["deprecation"],
      ["beta"],
    ],
  }),
  insert(["colon"], ":", { attachLeft: true, blockedFollowers: [["cancer"]] }),
  insert(["semicolon"], ";", { attachLeft: true }),
];

const COMMANDS_BY_LENGTH = [...COMMANDS].sort(
  (left, right) => right.words.length - left.words.length,
);

const SCRATCH_COMMAND_WORDS = COMMANDS.filter(
  (command) => command.kind === "scratch",
).map((command) => command.words);

// A command word right after one of these is a noun in the sentence
// ("the period", "a comma", "read the next line"), not a dictated mark.
const NOUN_DETERMINERS = new Set([
  "a",
  "an",
  "the",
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
  "each",
  "every",
  "another",
  "any",
  "some",
  "no",
  "which",
  "what",
  "whose",
  "per",
  "same",
  "last",
  "next",
]);

// "scratch that" right after one of these is a verb phrase inside the
// sentence ("I'll scratch that off", "let's scratch that idea").
const SCRATCH_CLAUSE_SUBJECTS = new Set([
  "i",
  "i'll",
  "i'd",
  "we",
  "we'll",
  "we'd",
  "you",
  "you'll",
  "they",
  "they'll",
  "he",
  "she",
  "let's",
  "lets",
  "to",
  "can",
  "could",
  "should",
  "will",
  "would",
  "must",
  "might",
  "may",
  "can't",
  "cannot",
  "don't",
  "didn't",
  "won't",
  "not",
  "never",
  // Reporting and mental-state verbs. "scratch that" is also ordinary English
  // after one of these, where it is the object of what was said rather than a
  // command, and the gate in `commandApplies` is only supposed to fire where the words
  // cannot be part of the surrounding sentence. Without these, "The manager said
  // scratch that." reached `applyScratch`, which found no sentence boundary
  // before the command and cleared the whole buffer -- so a quotative use
  // deleted the user's dictation instead of doing nothing.
  //
  // This is an open class and will never be complete. Adding the common ones is
  // the difference between the command firing and not firing, so it is worth
  // more here than completeness would be.
  "said",
  "says",
  "say",
  "telling",
  "tells",
  "told",
  "asked",
  "asks",
  "ask",
  "asking",
  "yelled",
  "whispered",
  "shouted",
  "mumbled",
  "wrote",
  "writes",
  "writing",
  "read",
  "reads",
  "reading",
  "thought",
  "thinks",
  "think",
  "meant",
  "means",
  "repeat",
  "repeated",
  "reply",
  "replied",
  "heard",
  "hears",
  "hear",
  "see",
  "saw",
  "seen",
  // Object pronouns. "He told me scratch that" reaches the command with `me`
  // as the immediate predecessor, so without these the quoted words clear the
  // dictation instead of staying text.
  "me",
  "us",
  "him",
  "her",
  "them",
]);

// Closed-class words that commonly open a sentence. Transcription only
// capitalizes a word mid-sentence when it is a name, so a capitalized word
// after "period" starts a new sentence only if it is one of these
// ("I finished period Then I left"); a capitalized name or brand ("the
// difficult period Apple faced") leaves the command word literal. Names that
// double as these words ("May", "Will", "Go") are left out.
const SENTENCE_STARTERS = new Set([
  "i",
  "i'm",
  "i'll",
  "i've",
  "i'd",
  "you",
  "you're",
  "you'll",
  "you've",
  "we",
  "we're",
  "we'll",
  "we've",
  "they",
  "they're",
  "they'll",
  "he",
  "he's",
  "she",
  "she's",
  "it",
  "it's",
  "there",
  "there's",
  "here",
  "here's",
  "that's",
  "let's",
  "the",
  "a",
  "an",
  "this",
  "that",
  "these",
  "those",
  "my",
  "your",
  "our",
  "their",
  "his",
  "her",
  "its",
  "some",
  "all",
  "both",
  "each",
  "every",
  "no",
  "and",
  "but",
  "or",
  "so",
  "then",
  "also",
  "now",
  "next",
  "first",
  "second",
  "finally",
  "however",
  "still",
  "yet",
  "because",
  "if",
  "when",
  "while",
  "after",
  "before",
  "once",
  "since",
  "although",
  "though",
  "anyway",
  "meanwhile",
  "otherwise",
  "instead",
  "maybe",
  "perhaps",
  "please",
  "thanks",
  "thank",
  "yes",
  "ok",
  "okay",
  "well",
  "oh",
  "actually",
  "sure",
  "just",
  "again",
  "today",
  "tomorrow",
  "yesterday",
  "what",
  "what's",
  "why",
  "how",
  "where",
  "who",
  "which",
  "is",
  "are",
  "was",
  "were",
  "do",
  "does",
  "did",
  "can",
  "could",
  "would",
  "should",
  "have",
  "has",
  "had",
  "don't",
  "can't",
  "in",
  "on",
  "at",
  "for",
  "with",
  "from",
  "to",
  "by",
  "as",
  "about",
  // Common imperatives, greetings, and sign-offs.
  "see",
  "let",
  "call",
  "send",
  "check",
  "look",
  "come",
  "remember",
  "note",
  "make",
  "take",
  "get",
  "keep",
  "give",
  "tell",
  "ask",
  "talk",
  "hi",
  "hello",
  "hey",
  "bye",
  "goodbye",
  "good",
  "great",
  "sorry",
  "best",
  "kind",
  "regards",
  "cheers",
  "sincerely",
]);

// ASCII-only by design: the spoken-command pipeline is English-gated
// (isEnglishSanitizeLanguage), so command tokens are always ASCII and any
// non-ASCII neighbour (accented letters, full-width punctuation outside the
// covered 。！？ set) is treated as an edge to strip during matching. If the
// pipeline ever goes multilingual, normalize Unicode alphanumerics here
// instead of widening this predicate.
const isAsciiAlnum = (char: string): boolean =>
  (char >= "0" && char <= "9") ||
  (char >= "A" && char <= "Z") ||
  (char >= "a" && char <= "z");

const isHorizontalSpace = (char: string): boolean =>
  char === " " || char === "\t";

const isWhitespaceChar = (char: string): boolean =>
  isHorizontalSpace(char) || char === "\n" || char === "\r";

const isSentenceStop = (char: string): boolean =>
  char === "." || char === "!" || char === "?";

const endsWithClausePunctuation = (token: string): boolean =>
  /[.!?,;:]$/.test(token);

const startsWithUppercase = (token: string): boolean => /^[A-Z]/.test(token);

type ParsedSpeech = {
  leading: string;
  words: string[];
  /** `gaps[i]` is the original whitespace between `words[i]` and `words[i + 1]`. */
  gaps: string[];
  trailing: string;
};

const parsePreservingWhitespace = (text: string): ParsedSpeech => {
  const words: string[] = [];
  const gaps: string[] = [];
  let leading = "";
  let trailing = "";
  let currentWord = "";
  let currentGap = "";
  let seenWord = false;

  const flushWord = () => {
    if (!currentWord) {
      return;
    }
    if (seenWord) {
      gaps.push(currentGap);
    } else {
      leading = currentGap;
    }
    words.push(currentWord);
    currentWord = "";
    currentGap = "";
    seenWord = true;
  };

  for (const char of text) {
    if (isWhitespaceChar(char)) {
      if (currentWord) {
        flushWord();
      }
      currentGap += char;
    } else {
      currentWord += char;
    }
  }
  if (currentWord) {
    flushWord();
  }
  trailing = currentGap;

  return { leading, words, gaps, trailing };
};

const stripEdgePunctuation = (token: string): string => {
  let start = 0;
  let end = token.length;
  while (start < end && !isAsciiAlnum(token[start] ?? "")) {
    start += 1;
  }
  while (end > start && !isAsciiAlnum(token[end - 1] ?? "")) {
    end -= 1;
  }
  return token.slice(start, end).toLowerCase();
};

const wordsMatch = (actual: string[], expected: string[]): boolean => {
  if (actual.length !== expected.length) {
    return false;
  }
  return actual.every(
    (token, index) => stripEdgePunctuation(token) === expected[index],
  );
};

const followerBlocked = (
  remaining: string[],
  blockedFollowers: string[][] | undefined,
): boolean => {
  if (!blockedFollowers || remaining.length === 0) {
    return false;
  }
  return blockedFollowers.some((follower) =>
    wordsMatch(remaining.slice(0, follower.length), follower),
  );
};

const predecessorBlocked = (
  previous: string[],
  blockedPredecessors: string[][] | undefined,
): boolean => {
  // Punctuation after the previous word ("The rest. Period.") ends the
  // phrase, so the two words are not a compound.
  if (
    !blockedPredecessors ||
    previous.length === 0 ||
    endsWithClausePunctuation(previous.at(-1) ?? "")
  ) {
    return false;
  }
  return blockedPredecessors.some((predecessor) => {
    if (predecessor.length > previous.length) {
      return false;
    }
    return wordsMatch(previous.slice(-predecessor.length), predecessor);
  });
};

const isHorizontalWhitespaceOnly = (value: string): boolean => {
  if (!value) {
    return false;
  }
  for (const char of value) {
    if (!isHorizontalSpace(char)) {
      return false;
    }
  }
  return true;
};

const trimTrailingSpace = (parts: string[]): void => {
  while (parts.length > 0 && isHorizontalWhitespaceOnly(parts.at(-1) ?? "")) {
    parts.pop();
  }
};

const lastNonWhitespaceWord = (text: string): string => {
  let end = text.length;
  while (end > 0 && isWhitespaceChar(text[end - 1] ?? "")) {
    end -= 1;
  }
  let start = end;
  while (start > 0 && !isWhitespaceChar(text[start - 1] ?? "")) {
    start -= 1;
  }
  return text.slice(start, end);
};

const ABBREVIATION_STOPS = new Set([
  "dr.",
  "mr.",
  "mrs.",
  "ms.",
  "prof.",
  "sr.",
  "jr.",
  "vs.",
  "etc.",
  "inc.",
  "ltd.",
  "st.",
  "ave.",
  "e.g.",
  "i.e.",
  "u.s.",
  "u.k.",
]);

const isAbbreviationStop = (text: string, stopIndex: number): boolean => {
  const word = lastNonWhitespaceWord(
    text.slice(0, stopIndex + 1),
  ).toLowerCase();
  if (
    word.length === 2 &&
    word[0] >= "a" &&
    word[0] <= "z" &&
    word[1] === "."
  ) {
    return true;
  }
  return ABBREVIATION_STOPS.has(word);
};

const lastSentenceBoundary = (text: string): number => {
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const char = text[index];
    if (char === "\n") {
      return index;
    }
    if (char === "." || char === "!" || char === "?") {
      if (char === "." && isAbbreviationStop(text, index)) {
        continue;
      }
      return index;
    }
  }
  return -1;
};

const trimHorizontalSpaceEnd = (text: string): string => {
  let end = text.length;
  while (end > 0 && isHorizontalSpace(text[end - 1] ?? "")) {
    end -= 1;
  }
  return text.slice(0, end);
};

// Strips trailing sentence stops and whitespace in any interleaving
// ("...Second. \n" -> "...Second"). Stops and whitespace are trimmed
// together, not in separate passes: a "new line" or "new paragraph"
// command leaves the buffer ending in a newline (or a stop after a
// newline), and either class alone shielding the other would make
// lastSentenceBoundary stop at the trailing boundary and turn
// "scratch that" into a no-op even though a real sentence precedes it.
const trimTrailingStopWhitespace = (text: string): string => {
  let end = text.length;
  while (
    end > 0 &&
    (isSentenceStop(text[end - 1] ?? "") ||
      isWhitespaceChar(text[end - 1] ?? ""))
  ) {
    end -= 1;
  }
  return text.slice(0, end);
};

const applyScratch = (parts: string[]): void => {
  trimTrailingSpace(parts);
  const joined = parts.join("");
  if (!joined) {
    parts.length = 0;
    return;
  }

  const withoutTrailingStop = trimTrailingStopWhitespace(joined);
  const boundary = lastSentenceBoundary(withoutTrailingStop);

  if (boundary < 0) {
    parts.length = 0;
    return;
  }

  const kept = trimHorizontalSpaceEnd(
    withoutTrailingStop.slice(0, boundary + 1),
  );
  parts.length = 0;
  if (kept) {
    parts.push(kept);
  }
};

export type ApplySpokenCommandsOptions = {
  skipStructuralCommands?: boolean;
};

const normalizedWord = (token: string | undefined): string =>
  stripEdgePunctuation((token ?? "").replaceAll("\u2019", "'"));

// `previous` belongs to the sentence unless punctuation closes it off.
const previousWordIn = (
  previous: string | undefined,
  words: ReadonlySet<string>,
): boolean =>
  previous !== undefined &&
  !endsWithClausePunctuation(previous) &&
  words.has(normalizedWord(previous));

const startsSentence = (token: string): boolean =>
  startsWithUppercase(token) && SENTENCE_STARTERS.has(normalizedWord(token));

// Nothing follows, punctuation ends the command, or the next token opens a
// new sentence.
const endsClauseHere = (
  tokens: string[],
  index: number,
  span: number,
): boolean => {
  const next = tokens[index + span];
  return (
    next === undefined ||
    endsWithClausePunctuation(tokens[index + span - 1] ?? "") ||
    startsSentence(next)
  );
};

// The context checks an insert command must pass wherever it appears.
const insertGatesPass = (
  command: InsertCommand,
  tokens: string[],
  index: number,
  span: number,
  skipStructural: boolean,
): boolean => {
  if (skipStructural && command.structural) {
    return false;
  }
  // The "that" closing a "scratch that" is not a determiner.
  if (
    previousWordIn(tokens[index - 1], NOUN_DETERMINERS) &&
    !predecessorBlocked(tokens.slice(0, index), SCRATCH_COMMAND_WORDS)
  ) {
    return false;
  }
  if (predecessorBlocked(tokens.slice(0, index), command.blockedPredecessors)) {
    return false;
  }
  return !followerBlocked(tokens.slice(index + span), command.blockedFollowers);
};

// Whether a command that applies in its own context starts at `index`. It is
// judged one level deep: a following command that must itself close a clause
// ("period", "scratch that") counts only if the clause ends right after it,
// which keeps the check from recursing.
const commandFollowsAt = (
  tokens: string[],
  index: number,
  skipStructural: boolean,
): boolean =>
  COMMANDS_BY_LENGTH.some((command) => {
    const span = command.words.length;
    if (
      index + span > tokens.length ||
      !wordsMatch(tokens.slice(index, index + span), command.words)
    ) {
      return false;
    }
    if (command.kind === "scratch") {
      return !skipStructural && endsClauseHere(tokens, index, span);
    }
    return (
      insertGatesPass(command, tokens, index, span, skipStructural) &&
      (!command.clauseFinal || endsClauseHere(tokens, index, span))
    );
  });

// A command closes its clause when the clause ends right after it or another
// command that applies follows it.
const closesClause = (
  tokens: string[],
  index: number,
  span: number,
  skipStructural: boolean,
): boolean =>
  endsClauseHere(tokens, index, span) ||
  commandFollowsAt(tokens, index + span, skipStructural);

const commandApplies = (
  command: SpokenCommand,
  tokens: string[],
  index: number,
  span: number,
  skipStructural: boolean,
): boolean => {
  if (command.kind === "scratch") {
    // "scratch that" undoes speech only as its own clause, never after a
    // subject ("I'll scratch that off").
    return (
      !skipStructural &&
      !previousWordIn(tokens[index - 1], SCRATCH_CLAUSE_SUBJECTS) &&
      closesClause(tokens, index, span, skipStructural)
    );
  }
  return (
    insertGatesPass(command, tokens, index, span, skipStructural) &&
    (!command.clauseFinal || closesClause(tokens, index, span, skipStructural))
  );
};

const matchCommandAt = (
  tokens: string[],
  index: number,
  skipStructural: boolean,
): { command: SpokenCommand; length: number } | null => {
  for (const command of COMMANDS_BY_LENGTH) {
    const span = command.words.length;
    if (index + span > tokens.length) {
      continue;
    }
    if (!wordsMatch(tokens.slice(index, index + span), command.words)) {
      continue;
    }
    if (!commandApplies(command, tokens, index, span, skipStructural)) {
      continue;
    }
    return { command, length: span };
  }
  return null;
};

const applyTightInsert = (output: string[], value: string): void => {
  trimTrailingSpace(output);
  output.push(value);
};

const containsSpokenCommand = (
  words: string[],
  skipStructural: boolean,
): boolean => {
  for (let probe = 0; probe < words.length; probe += 1) {
    if (matchCommandAt(words, probe, skipStructural)) {
      return true;
    }
  }
  return false;
};

const shouldDropFollowingGap = (command: SpokenCommand): boolean => {
  if (command.kind === "scratch") {
    return true;
  }
  if (command.value.startsWith("\n") || command.value === "(") {
    return true;
  }
  return command.value === '"' && !command.attachLeft;
};

const applyMatchedCommand = (
  output: string[],
  command: SpokenCommand,
  emitOriginalGap: () => void,
): void => {
  if (command.kind === "scratch") {
    applyScratch(output);
    return;
  }
  if (command.attachLeft || command.value.startsWith("\n")) {
    applyTightInsert(output, command.value);
    return;
  }
  emitOriginalGap();
  output.push(command.value);
};

const nextPendingGap = (
  output: string[],
  matched: ReturnType<typeof matchCommandAt> & object,
  followingGap: string | null,
): string | null => {
  if (matched.command.kind === "scratch") {
    // Keep the gap after a partial scratch so the next word stays separated.
    return output.length === 0 ? null : followingGap;
  }
  return shouldDropFollowingGap(matched.command) ? null : followingGap;
};

export const applySpokenCommands = (
  text: string,
  language?: string,
  options?: ApplySpokenCommandsOptions,
): string => {
  if (!text.trim() || !isEnglishSpokenCommandLanguage(language)) {
    return text;
  }

  const skipStructural = options?.skipStructuralCommands === true;
  const parsed = parsePreservingWhitespace(text);
  if (
    parsed.words.length === 0 ||
    !containsSpokenCommand(parsed.words, skipStructural)
  ) {
    return text;
  }

  const output: string[] = [];
  let index = 0;
  let pendingOriginalGap: string | null = null;

  const emitOriginalGap = () => {
    if (pendingOriginalGap) {
      output.push(pendingOriginalGap);
    }
    pendingOriginalGap = null;
  };

  while (index < parsed.words.length) {
    const matched = matchCommandAt(parsed.words, index, skipStructural);
    if (!matched) {
      emitOriginalGap();
      output.push(parsed.words[index] ?? "");
      pendingOriginalGap = parsed.gaps[index] ?? null;
      index += 1;
      continue;
    }

    applyMatchedCommand(output, matched.command, emitOriginalGap);
    pendingOriginalGap = nextPendingGap(
      output,
      matched,
      parsed.gaps[index + matched.length - 1] ?? null,
    );
    index += matched.length;
  }

  emitOriginalGap();
  return `${parsed.leading}${output.join("")}${parsed.trailing}`;
};
