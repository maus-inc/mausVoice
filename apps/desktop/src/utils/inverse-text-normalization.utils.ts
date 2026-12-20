/**
 * Spoken-form to written-form conversion for the local styles.
 *
 * The API style prompt asks the model to "convert spoken dates, times, and
 * numbers into their proper numerical forms". The local path had no equivalent,
 * so a short dictation that routed locally wrote "two hundred and fifty
 * thousand dollars" where the provider wrote "$250,000". This module closes
 * that gap with a deterministic, reversible-by-reading pass over the text.
 *
 * Every rule is written to leave text alone when it is unsure:
 * - A phrase is only converted when every word in it is a known number word and
 *   the sequence is well formed, so "nineteen eighty four" and "twenty twenty"
 *   (years to a reader, invalid cardinals to a parser) stay as words.
 * - A single small number word is never converted on its own. "I need one" and
 *   "chapter five" keep their words; "thirty" and "one hundred" become digits,
 *   because those are quantities in every reading that reaches this pass.
 * - The article in "a hundred" is consumed with the number, because "a 100" is
 *   not written English; it stays when the currency name is attributive, so
 *   "a five dollar bill" reads "a $5 bill".
 * - A run after "point" or "dot" is the tail of a decimal this pass does not
 *   write ("zero point five percent"), and a scale word on its own in front of
 *   an attributive currency name is not a quantity ("the million dollar
 *   question"), so both keep the words the speaker used.
 * - A spoken address is only joined when a frame word promises one ("go to
 *   example dot com", "send it to mike at example dot org"), so "the dot com
 *   bubble" keeps its words.
 *
 * Only English number words are handled. Every other input passes through
 * unchanged, which is what keeps the pass safe for the other dictation
 * languages the app supports.
 */
import { stripTrailingCharacters } from "@maus-inc/utilities";
const ATEXT_SOURCE = String.raw`\p{L}\p{N}\p{M}!#$%&'*+/=?^_` + "`" + `{|}~-`;

/**
 * The RFC 5322 `atext` set plus the dot, as a character-class source. A local
 * part is a dot-atom: a run of these characters that does not start or end on a
 * dot and holds no two dots in a row. The protected-span scanner and the
 * spoken-form pass both read addresses, so both build their alphabet here
 * rather than drifting apart on the next address that carries a sign.
 */
const EMAIL_LOCAL_CHARS_SOURCE = `.${ATEXT_SOURCE}`;

export const EMAIL_LOCAL_CHAR = new RegExp(
  `[${EMAIL_LOCAL_CHARS_SOURCE}]`,
  "u",
);

/** A local part opens on any `atext` character; a leading dot stays outside. */
export const EMAIL_LOCAL_START_CHAR = new RegExp(`[${ATEXT_SOURCE}]`, "u");

const SPOKEN_TLD_SOURCE = "com|org|net|io|ai|co|dev|app";

// Grammar rather than content. In front of "dot" these words make a phrase
// ("the dot com bubble"), not a domain, and as the local part of a spoken
// address they are what "at" already said ("look at example.com"), so both
// address rules refuse them.
const SPOKEN_ADDRESS_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "this",
  "that",
  "these",
  "those",
  "my",
  "your",
  "our",
  "their",
  "its",
  "his",
  "her",
  "him",
  "them",
  "me",
  "it",
  "us",
  "you",
  "i",
  "we",
  "they",
  "he",
  "she",
  "there",
  "here",
  "now",
  "then",
  "look",
  "back",
  "no",
  "not",
  "each",
  "every",
  "one",
  "all",
  "some",
  "any",
]);

// A spoken domain is "<host> dot <tld>". The host is what keeps the space in
// "example dot com" from becoming "example .com", and it has to be introduced
// the way an address is: "to", "at", "is", a preposition, or one of the words
// that name a site. Without that, the host is whatever noun sat in front of
// "dot" -- the earlier rule that joined the pair on its own wrote
// "The.com bubble" and "in the.com folder", and matching any two words wrote
// "we use.com". "dot" is as common as "at", so the frame is the evidence that
// separates an address from a phrase, exactly as it does for the email rule. A
// dictation that is only a domain ("example dot com" on its own) therefore keeps
// its words, which is the price of never inventing one.
const SPOKEN_DOMAIN_FRAME_SOURCE = "to|is|at|on|from|via|visit|called|named";
const SPOKEN_DOMAIN_FRAMES: ReadonlySet<string> = new Set(
  SPOKEN_DOMAIN_FRAME_SOURCE.split("|"),
);
// The left boundary is a lookbehind rather than \b, because \b is defined on
// ASCII word characters: before "ecole" with an accent it finds no boundary and
// the match starts at the first ASCII letter, inside the label.
// A hyphen is part of the host, so it is part of the left boundary too. Left
// out, every label in "a-a-a-a" opened a start whose host ran to the end of the
// text before the " dot " it wanted failed, which is quadratic.
// The right edge rejects a character that can continue the label. `\b` accepted
// one before a hyphen, so "example dot com-archive" joined as a domain although
// "com-archive" is not a top-level domain. A sentence period still ends the match.
const SPOKEN_DOMAIN_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}-])([\p{L}\p{N}][\p{L}\p{N}\p{M}-]*)\s+dot\s?(${SPOKEN_TLD_SOURCE})(?![\p{L}\p{N}\p{M}-])`,
  "giu",
);

// A spoken email address: "<local part> at <domain>.<tld>". "at" is one of the
// commonest words in English, so the local part must be introduced by a frame
// that promises an address ("to", "is", "contact"...) and must not itself be a
// function word, otherwise "look at example.com" would lose its verb.
const SPOKEN_EMAIL_FRAME_SOURCE = "to|is|contact|reach";
const SPOKEN_EMAIL_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(${SPOKEN_EMAIL_FRAME_SOURCE})\s+([\p{L}\p{N}\p{M}._%+-]{2,})\s+at\s+([\p{L}\p{N}\p{M}-]+\.(?:${SPOKEN_TLD_SOURCE}))\b`,
  "giu",
);
/**
 * The frames that promise an address on their own. "is" needs its noun: "the
 * event is happening at example.com" has the shape of an address and is not
 * one, so "is" only counts when the word before it names what the address is.
 */
const ADDRESS_FRAMES_WITHOUT_NOUN: ReadonlySet<string> = new Set([
  "to",
  "contact",
  "reach",
]);
/**
 * "to" is the commonest preposition in English, so on its own it promises
 * nothing: "we plan to meet at example.com" has the shape of an address and is
 * not one. It only introduces an address after a verb that delivers something.
 */
const DELIVERY_VERBS: ReadonlySet<string> = new Set([
  "send",
  "sent",
  "mail",
  "mailed",
  "email",
  "emailed",
  "forward",
  "forwarded",
  "reply",
  "respond",
  "write",
  "cc",
  "bcc",
  "copy",
  "share",
  "give",
  "hand",
  "pass",
  "drop",
  "ping",
  "message",
]);

/**
 * A clause ends at a sentence break or a coordinator, so a verb in an earlier
 * clause ("we sent the report and plan to meet at example.com") does not turn
 * the later address-shaped phrase into an address.
 */
const CLAUSE_BREAK_RE =
  /[.!?…。！？]\s|[,;]\s|\b(?:and|but|so|then|because|while|when|if)\s/giu;

/** The words of the clause that contains `offset`, before that offset. */
const wordsBeforeOffset = (whole: string, offset: number): string[] => {
  const head = whole.slice(0, offset);
  let cut = 0;
  for (const match of head.matchAll(CLAUSE_BREAK_RE)) {
    cut = (match.index ?? 0) + match[0].length;
  }
  return head
    .slice(cut)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
};
/** Words that can sit between a delivery verb and the recipient it introduces. */
const RECIPIENT_WORDS: ReadonlySet<string> = new Set([
  "it",
  "them",
  "him",
  "her",
  "me",
  "us",
  "you",
  "this",
  "that",
  "these",
  "those",
]);

/**
 * Verbs that follow "to" as an infinitive. "send the team to work at
 * example dot com" has an address shape and is a plan, not a recipient, so the
 * local part is checked against them before "to" introduces anything.
 */
const INFINITIVE_VERBS: ReadonlySet<string> = new Set([
  "work",
  "meet",
  "arrive",
  "start",
  "finish",
  "look",
  "talk",
  "stay",
  "eat",
  "go",
  "come",
  "see",
  "call",
  "join",
  "visit",
  "check",
  "find",
  "leave",
  "take",
  "make",
  "keep",
  "sit",
  "stand",
  "wait",
  "play",
  "read",
  "run",
  "walk",
  "drive",
  "fly",
  "travel",
  "sleep",
  "shop",
  "study",
  "learn",
  "teach",
  "pay",
  "book",
  "order",
]);

/** Determiners that turn the word before them into a noun phrase. */
const DETERMINERS: ReadonlySet<string> = new Set([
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
  "some",
  "any",
  "each",
  "every",
  "no",
  "another",
]);

/** How far the determiner that opens a noun phrase may sit from its head. */
const DETERMINER_WINDOW = 3;

/** A word that ends the noun phrase a determiner opened, so the scan stops. */
const PHRASE_BREAKERS: ReadonlySet<string> = new Set([
  "to",
  "at",
  "on",
  "in",
  "for",
  "from",
  "with",
  "by",
  "into",
  "onto",
  "of",
  "about",
  "over",
  "under",
  "after",
  "before",
  "near",
  "and",
  "but",
  "or",
]);

/**
 * Whether the words before the frame introduce the recipient rather than an
 * infinitive verb. "the email says to meet at example.com" has the shape of an
 * address, and "says" is a verb, so only a delivery verb, a pronoun object or a
 * noun phrase after a determiner can introduce one. The determiner is read from
 * a short window, because modifiers sit between it and the noun: "send the final
 * report to mike at example dot com" delivers the report, not a "final".
 */
const introducesRecipient = (words: readonly string[]): boolean => {
  const last = words.at(-1);
  if (!last) return false;
  if (DELIVERY_VERBS.has(last) || RECIPIENT_WORDS.has(last)) return true;
  const from = Math.max(0, words.length - DETERMINER_WINDOW - 1);
  for (let index = words.length - 2; index >= from; index -= 1) {
    const word = words[index] ?? "";
    if (DETERMINERS.has(word)) return true;
    if (PHRASE_BREAKERS.has(word)) return false;
  }
  return false;
};

const ADDRESS_NOUNS: ReadonlySet<string> = new Set([
  "address",
  "email",
  "mail",
]);

/**
 * The last word that ends before `offset`, requiring whitespace between it and
 * the offset. Replaces `/(\S+)\s+$/`, whose greedy capture backtracks
 * super-linearly on a long run of spaces.
 */
const wordBeforeOffset = (whole: string, offset: number): string => {
  const head = whole.slice(0, offset);
  let end = head.length;
  while (end > 0 && /\s/.test(head.charAt(end - 1))) end -= 1;
  if (end === head.length) return "";
  let start = end;
  while (start > 0 && !/\s/.test(head.charAt(start - 1))) start -= 1;
  return head.slice(start, end);
};

const joinSpokenDomains = (text: string): string =>
  text.replace(
    SPOKEN_DOMAIN_RE,
    (
      match,
      host: string,
      tld: string,
      offset: number,
      whole: string,
    ): string => {
      if (SPOKEN_ADDRESS_STOPWORDS.has(host.toLowerCase())) return match;
      const frame = wordBeforeOffset(whole, offset)
        .toLowerCase()
        .replace(/[^a-z]/g, "");
      return SPOKEN_DOMAIN_FRAMES.has(frame) ? `${host}.${tld}` : match;
    },
  );

const joinSpokenEmails = (text: string): string =>
  text.replace(
    SPOKEN_EMAIL_RE,
    (
      match,
      frame: string,
      localPart: string,
      domain: string,
      offset: number,
      whole: string,
    ) => {
      if (SPOKEN_ADDRESS_STOPWORDS.has(localPart.toLowerCase())) return match;
      const frameWord = frame.toLowerCase();
      if (frameWord === "to") {
        if (INFINITIVE_VERBS.has(localPart.toLowerCase())) return match;
        const before = wordsBeforeOffset(whole, offset);
        const delivered = before.some((word) => DELIVERY_VERBS.has(word));
        if (!delivered || !introducesRecipient(before)) return match;
      }
      if (!ADDRESS_FRAMES_WITHOUT_NOUN.has(frameWord)) {
        const noun = wordBeforeOffset(whole, offset).toLowerCase();
        if (!ADDRESS_NOUNS.has(noun)) return match;
      }
      return `${frame} ${localPart}@${domain}`;
    },
  );

/** Spoken domains and addresses, joined into the written form. */
const joinSpokenAddresses = (text: string): string =>
  joinSpokenEmails(joinSpokenDomains(text));

const SMALL_NUMBERS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const SCALES: Readonly<Record<string, number>> = {
  hundred: 100,
  thousand: 1000,
  million: 1000000,
};

const ORDINAL_DAYS: Readonly<Record<string, number>> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
  thirteenth: 13,
  fourteenth: 14,
  fifteenth: 15,
  sixteenth: 16,
  seventeenth: 17,
  eighteenth: 18,
  nineteenth: 19,
  twentieth: 20,
  "twenty first": 21,
  "twenty second": 22,
  "twenty third": 23,
  "twenty fourth": 24,
  "twenty fifth": 25,
  "twenty sixth": 26,
  "twenty seventh": 27,
  "twenty eighth": 28,
  "twenty ninth": 29,
  thirtieth: 30,
  "thirty first": 31,
};

const MONTHS: Readonly<Record<string, string>> = {
  january: "January",
  february: "February",
  march: "March",
  april: "April",
  may: "May",
  june: "June",
  july: "July",
  august: "August",
  september: "September",
  october: "October",
  november: "November",
  december: "December",
};

/**
 * Currency names whose singular form is attributive in front of a noun ("dollar
 * bill", "euro coin"). A plural name, or a singular one at the end of its
 * phrase, is a unit.
 */
const SINGULAR_CURRENCY_UNITS: ReadonlySet<string> = new Set([
  "dollar",
  "buck",
  "euro",
  "pound",
]);

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  dollar: "$",
  dollars: "$",
  buck: "$",
  bucks: "$",
  euro: "€",
  euros: "€",
  pound: "£",
  pounds: "£",
};

/**
 * A plain-object lookup answers for inherited names too, and a spoken word is
 * untrusted: `twenty constructor` would otherwise read as a currency and write
 * the `Object` constructor into the text. Every currency read goes through this
 * own-key test.
 */
const currencySymbolForWord = (word: string): string | undefined =>
  Object.hasOwn(CURRENCY_SYMBOLS, word) ? CURRENCY_SYMBOLS[word] : undefined;

const NUMBER_WORDS: ReadonlySet<string> = new Set([
  ...Object.keys(SMALL_NUMBERS),
  ...Object.keys(TENS),
  ...Object.keys(SCALES),
]);

const ORDINAL_WORD_SOURCE = Object.keys(ORDINAL_DAYS)
  .sort((a, b) => b.length - a.length)
  .map((word) => word.replaceAll(" ", String.raw`[-\s]`))
  .join("|");

const MONTH_SOURCE = Object.keys(MONTHS).join("|");

/**
 * Months that are ordinary English words as well ("may", "march", "august").
 * The month-first shape skips them, because "we march first thing" and "you may
 * second guess that" are sentences, not dates. The "third of may" shape keeps
 * all twelve: an ordinal in front of the month word rules the other readings
 * out.
 */
const UNAMBIGUOUS_MONTH_SOURCE = Object.keys(MONTHS)
  .filter((month) => !["may", "march", "august"].includes(month))
  .join("|");

/** The twelve hours a spoken clock time can start with. */
const HOUR_WORD_SOURCE =
  "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";

/** Minutes below ten, which are spoken after "oh". */
const UNIT_WORD_SOURCE = "one|two|three|four|five|six|seven|eight|nine";

/** A spoken minute: "thirty", "forty five", "twenty-five". */
const SPOKEN_MINUTE_SOURCE = String.raw`(?:twenty|thirty|forty|fifty)(?:[-\s](?:${UNIT_WORD_SOURCE}))?`;

const MERIDIEM_SOURCE = String.raw`a\.?\s?m\.?|p\.?\s?m\.?`;

const MERIDIEM_NORMALIZATIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^a\.?\s?m\.?$/i, "AM"],
  [/^p\.?\s?m\.?$/i, "PM"],
];

const normalizeMeridiem = (word: string): string | null => {
  const normalized = word.replaceAll(".", "").replace(/\s+/g, "");
  for (const [pattern, replacement] of MERIDIEM_NORMALIZATIONS) {
    if (pattern.test(normalized)) return replacement;
  }
  return null;
};

const isNumberWord = (word: string): boolean =>
  NUMBER_WORDS.has(word.toLowerCase());

const splitWordParts = (word: string): string[] => word.split("-");

/** True when a whitespace-delimited token is made only of number words. */
const isNumberToken = (word: string): boolean => {
  const parts = splitWordParts(word);
  return parts.length > 0 && parts.every(isNumberWord);
};

/** "and" joins a scale to its remainder, and is never a run on its own. */
const isJoiningToken = (word: string): boolean => word.toLowerCase() === "and";

/** A whitespace or non-whitespace segment with its offset in the text. */
type OffsetSegment = Segment & { start: number };

const offsetSegments = (text: string): OffsetSegment[] =>
  [...text.matchAll(/\S+|\s+/g)].map((match) => ({
    text: match[0],
    isSpace: /^\s+$/.test(match[0]),
    start: match.index ?? 0,
  }));

/**
 * Ranges of adjacent spoken number words, which the cardinal rules read as one
 * number. A chunk boundary inside a run splits it: "twenty" becomes "20" in one
 * chunk and "three" stays a word in the next, and no later pass can join them
 * because a number already written is not read again.
 *
 * The run is read with `collectNumberRun`, the same reader the cardinal rules
 * use, so a separator the parser accepts is a separator the chunker protects.
 * Read with a plain number-word test instead, "one hundred, twenty items" ended
 * its run at "hundred," and a cut there wrote "100, 20 items".
 */
export const spokenNumberRuns = (
  text: string,
): Array<{ start: number; end: number }> => {
  const segments = offsetSegments(text);
  const runs: Array<{ start: number; end: number }> = [];
  let index = 0;
  while (index < segments.length) {
    if (segments[index].isSpace) {
      index += 1;
      continue;
    }
    const run = collectNumberRun(segments, index);
    if (run.words.length === 0) {
      index += 1;
      continue;
    }
    const first = segments[index];
    const last = segments[run.lastTokenIndex];
    let end = last.start + numberTokenText(last.text).length;
    let next = run.lastTokenIndex + 1;
    // A currency name right after the run is part of the amount. The rule writes
    // "twenty dollars" as "$20", and a cut between the two words leaves the
    // number written and the unit as a word, which no later pass rejoins.
    if (next + 1 < segments.length && segments[next].isSpace) {
      const unit = segments[next + 1];
      const word = numberTokenText(unit.text).toLowerCase();
      if (currencySymbolForWord(word) !== undefined) {
        end = unit.start + numberTokenText(unit.text).length;
        next += 2;
      }
    }
    runs.push({ start: first.start, end });
    index = next;
  }
  return runs;
};

const formatCardinal = (value: number): string =>
  value.toString().replace(/\d+/g, (run) => {
    let grouped = "";
    for (let i = 0; i < run.length; i += 1) {
      if (i > 0 && (run.length - i) % 3 === 0) grouped += ",";
      grouped += run[i];
    }
    return grouped;
  });

type CardinalParse = {
  value: number;
  /** Words consumed, so a caller can replace exactly the span that parsed. */
  words: string[];
};

type CardinalState = {
  value: number;
  current: number;
  sawScale: boolean;
  previous: "small" | "tens" | "scale" | null;
};

/** Adds one of the numbers below twenty, or refuses the run. */
const addSmallNumber = (state: CardinalState, small: number): boolean => {
  if (state.previous === "small") return false;
  if (state.previous === "tens" && small >= 10) return false;
  state.current += small;
  state.previous = "small";
  return true;
};

/**
 * Adds a tens word, or refuses the run.
 *
 * A small or tens word before a tens word is two numbers, not one: "nineteen
 * eighty four" is a year and "three thirty" is a time, so neither is written as
 * the sum this parser would otherwise produce.
 */
const addTensNumber = (state: CardinalState, tens: number): boolean => {
  if (state.previous === "small" || state.previous === "tens") return false;
  state.current += tens;
  state.previous = "tens";
  return true;
};

/** Adds a scale word, which carries what came before it up into the value. */
const addScaleNumber = (state: CardinalState, scale: number): void => {
  if (scale === 100) {
    state.current = (state.current === 0 ? 1 : state.current) * 100;
  } else {
    state.value += (state.current === 0 ? 1 : state.current) * scale;
    state.current = 0;
  }
  state.sawScale = true;
  state.previous = "scale";
};

/** Adds one word to the run, or refuses the run when the word does not fit. */
const addCardinalWord = (state: CardinalState, word: string): boolean => {
  const small = SMALL_NUMBERS[word];
  if (small !== undefined) return addSmallNumber(state, small);
  const tens = TENS[word];
  if (tens !== undefined) return addTensNumber(state, tens);
  const scale = SCALES[word];
  if (scale === undefined) return false;
  addScaleNumber(state, scale);
  return true;
};

/** "and" joins a scale to its remainder and never opens or ends a run. */
const isJoiningWord = (
  state: CardinalState,
  index: number,
  length: number,
): boolean => state.sawScale && index > 0 && index < length - 1;

/**
 * Parses a run of number words, or null when the run is not a well-formed
 * cardinal.
 *
 * The rejection rules are the year guard: a teen followed by a tens word
 * ("nineteen eighty"), a tens followed by another tens ("twenty twenty"), and
 * two single digits in a row ("one two") all read as years or as separate
 * numbers, and converting them would write a number the speaker did not say.
 */
const parseCardinal = (words: readonly string[]): CardinalParse | null => {
  if (words.length === 0) return null;
  const state: CardinalState = {
    value: 0,
    current: 0,
    sawScale: false,
    previous: null,
  };

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index].toLowerCase();
    if (word === "and") {
      if (!isJoiningWord(state, index, words.length)) return null;
      continue;
    }
    if (!addCardinalWord(state, word)) return null;
  }

  return { value: state.value + state.current, words: [...words] };
};

/** A bare cardinal converts unless it is a single small number word. */
const isConvertibleBareCardinal = (parse: CardinalParse): boolean => {
  if (parse.words.length === 1) {
    return parse.value >= 20;
  }
  return true;
};

type Segment = { text: string; isSpace: boolean };

const segmentText = (text: string): Segment[] =>
  text
    .split(/(\s+)/)
    .filter((part) => part.length > 0)
    .map((part) => ({ text: part, isSpace: /^\s+$/.test(part) }));

/** Expands "twenty-three" into its two words while keeping its segments. */
const numberWordsOf = (text: string): string[] =>
  text.split("-").filter((part) => part.length > 0);

/** Sentence punctuation that can ride on the last word of a number. */
const TRAILING_PUNCTUATION_CHARS = ".,!?;:";

/** Punctuation that ends the number run it sits on, unlike a comma. */
const SENTENCE_BOUNDARY_CHARS = ".!?;:";

/**
 * The word inside a token, with the punctuation the sentence put there removed.
 * A number at the end of a dictation carries its full stop on the last word
 * ("we ordered twenty three."), so testing the token without stripping it read
 * only "twenty" and wrote "20 three".
 */
const numberTokenText = (text: string): string =>
  stripTrailingCharacters(text, TRAILING_PUNCTUATION_CHARS);

/** The punctuation `numberTokenText` strips, so it can be written back. */
const trailingPunctuationOf = (text: string): string =>
  text.slice(stripTrailingCharacters(text, TRAILING_PUNCTUATION_CHARS).length);

/** Whether a single word is one of the number words this pass understands. */
export const isSpokenNumberWord = (word: string): boolean =>
  NUMBER_WORDS.has(word.toLowerCase());

/** A minute spelled as "oh five": the "oh" and one digit below ten. */
const spelledMinute = (rest: readonly string[]): number | null => {
  if (rest.length !== 1) return null;
  const value = SMALL_NUMBERS[rest[0]];
  return value === undefined || value > 9 ? null : value;
};

/** A minute spelled as "thirty", "forty five", or "twenty three". */
const tensMinute = (words: readonly string[]): number | null => {
  const [first, ...rest] = words;
  const tens = TENS[first];
  if (tens === undefined) return null;
  if (rest.length === 0) return tens;
  if (rest.length !== 1) return null;
  const unit = SMALL_NUMBERS[rest[0]];
  return unit === undefined || unit > 9 ? null : tens + unit;
};

/** Minutes use their own parser: "thirty" is 30, "twenty three" is 23. */
const parseMinuteWords = (text: string): number | null => {
  const words = numberWordsOf(text.trim().replace(/\s+/g, "-"))
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
  const [first, ...rest] = words;
  if (first === "o" || first === "oh") return spelledMinute(rest);
  return tensMinute(words);
};

/**
 * A written clock time, or null when the hour or minute cannot be read.
 *
 * "three thirty pm" and "nine am" carry a meridiem; "twelve o'clock" and a time
 * opening with a preposition carry none, and a bare hour is only written when
 * the text said it was a time.
 */
const formatClockTime = (
  hour: number,
  minuteWords: string | undefined,
  meridiem: string | null,
): string | null => {
  if (meridiem === null) {
    if (!minuteWords) return `${hour}:00`;
    const minute = parseMinuteWords(minuteWords);
    if (minute === null) return null;
    return `${hour}:${minute.toString().padStart(2, "0")}`;
  }
  if (!minuteWords) return `${hour} ${meridiem}`;
  const minute = parseMinuteWords(minuteWords);
  if (minute === null) return null;
  return `${hour}:${minute.toString().padStart(2, "0")} ${meridiem}`;
};

/** "three to five pm" as a range of written clock times. */
const formatClockRange = (
  from: number | undefined,
  to: number | undefined,
  meridiem: string | null,
): string | null => {
  if (from === undefined || to === undefined || meridiem === null) return null;
  return `${from} to ${to} ${meridiem}`;
};

/** A clock time opened by a time preposition: "by eleven forty five". */
const formatCuedClockTime = (
  cue: string,
  hour: number | undefined,
  ohMinute: string | undefined,
  minute: string | undefined,
): string | null => {
  const minuteText = ohMinute ?? minute;
  if (hour === undefined || !minuteText) return null;
  const parsedMinute = parseMinuteWords(
    ohMinute ? `o ${ohMinute}` : minuteText,
  );
  if (parsedMinute === null) return null;
  return `${cue} ${hour}:${parsedMinute.toString().padStart(2, "0")}`;
};

const applyTimeRules = (text: string): string => {
  let out = text;

  // "quarter past three" / "half past three" / "quarter to three".
  out = out.replace(
    new RegExp(
      String.raw`\b(quarter|half)\s+past\s+(${HOUR_WORD_SOURCE})\b`,
      "gi",
    ),
    (match, part: string, hour: string) => {
      const parsed = SMALL_NUMBERS[hour.toLowerCase()];
      if (parsed === undefined) return match;
      return `${parsed}:${part.toLowerCase() === "half" ? "30" : "15"}`;
    },
  );
  out = out.replace(
    new RegExp(String.raw`\bquarter\s+to\s+(${HOUR_WORD_SOURCE})\b`, "gi"),
    (match, hour: string) => {
      const parsed = SMALL_NUMBERS[hour.toLowerCase()];
      if (parsed === undefined) return match;
      return `${parsed === 1 ? 12 : parsed - 1}:45`;
    },
  );

  // "three to five pm" reads as a range of clock times.
  out = out.replace(
    new RegExp(
      String.raw`\b(${HOUR_WORD_SOURCE})\s+to\s+(${HOUR_WORD_SOURCE})\s+(${MERIDIEM_SOURCE})\b`,
      "gi",
    ),
    (match, from: string, to: string, tail: string) =>
      formatClockRange(
        SMALL_NUMBERS[from.toLowerCase()],
        SMALL_NUMBERS[to.toLowerCase()],
        normalizeMeridiem(tail),
      ) ?? match,
  );

  // "three thirty pm", "three oh five p.m.", "nine am", "twelve o'clock".
  out = out.replace(
    new RegExp(
      String.raw`\b(${HOUR_WORD_SOURCE})(?:\s+((?:oh|o)?\s?(?:${SPOKEN_MINUTE_SOURCE})|(?:oh|o)\s+(?:${UNIT_WORD_SOURCE})))?\s*(${MERIDIEM_SOURCE}|o'clock)\b`,
      "gi",
    ),
    (match, hour: string, minute: string | undefined, tail: string) => {
      const parsedHour = SMALL_NUMBERS[hour.toLowerCase()];
      if (parsedHour === undefined) return match;
      return (
        formatClockTime(parsedHour, minute, normalizeMeridiem(tail)) ?? match
      );
    },
  );

  // "at three thirty" / "around eleven forty five": a clock time is only read
  // from a bare hour and minute when a time preposition sets it up.
  // `ohMinute` and `minute` reach the callback by position, so the `oh` branch
  // must stay a capturing group and stay ahead of the spoken-minute branch. A
  // non-capturing group here silently shifts the minute into the wrong slot.
  out = out.replace(
    new RegExp(
      String.raw`\b(at|by|around|about|from|until|before|after)\s+(${HOUR_WORD_SOURCE})(?:\s+(?:oh|o)\s+(${UNIT_WORD_SOURCE})|\s+(${SPOKEN_MINUTE_SOURCE}))\b`,
      "gi",
    ),
    (
      match,
      cue: string,
      hour: string,
      ohMinute: string | undefined,
      minute: string | undefined,
    ) =>
      formatCuedClockTime(
        cue,
        SMALL_NUMBERS[hour.toLowerCase()],
        ohMinute,
        minute,
      ) ?? match,
  );

  return out;
};

/// Rewrites `day month` matches into the canonical `Month day` form.
///
/// The two date patterns differ only in capture order, so the lookup and the
/// fallback live here once and each pattern supplies a capture-to-pair adapter.
const replaceOrdinalDates = (
  text: string,
  source: string,
  toDayMonth: (first: string, second: string) => [string, string],
): string =>
  text.replace(
    new RegExp(source, "gi"),
    (match, first: string, second: string) => {
      const [day, month] = toDayMonth(first, second);
      const parsed = ORDINAL_DAYS[day.toLowerCase().replace(/[-\s]+/g, " ")];
      const canonical = MONTHS[month.toLowerCase()];
      if (parsed === undefined || !canonical) return match;
      return `${canonical} ${parsed}`;
    },
  );

const applyDateRules = (text: string): string => {
  let out = replaceOrdinalDates(
    text,
    String.raw`\b(?:the\s+)?(${ORDINAL_WORD_SOURCE})\s+of\s+(${MONTH_SOURCE})\b`,
    (day, month) => [day, month],
  );

  out = replaceOrdinalDates(
    out,
    String.raw`\b(${UNAMBIGUOUS_MONTH_SOURCE})\s+(${ORDINAL_WORD_SOURCE})\b`,
    (month, day) => [day, month],
  );

  return out;
};

/**
 * Converts every run of number words, with the currency or percent word that
 * follows a run folded into the number it belongs to.
 *
 * A run is consumed as a unit even when it does not convert, so the pieces of a
 * rejected phrase ("nineteen eighty four") cannot be re-read as smaller
 * convertible ones ("eighty four").
 */
const runText = (
  segments: readonly Segment[],
  from: number,
  to: number,
): string =>
  segments
    .slice(from, to + 1)
    .map((segment) => segment.text)
    .join("");

/**
 * The word that ends the token before this segment, when the two are separate
 * tokens. Used to recognise the "point" a decimal is built on.
 */
const wordBefore = (segments: readonly Segment[], from: number): string => {
  const gap = segments[from - 1];
  const word = segments[from - 2];
  if (!gap?.isSpace || !word || word.isSpace) return "";
  return numberTokenText(word.text).toLowerCase();
};

type NumberRun = {
  words: string[];
  lastTokenIndex: number;
};

/** Whether the words so far contain a scale word ("hundred", "thousand"). */
const hasScaleWord = (words: readonly string[]): boolean =>
  words.some((word) => SCALES[word.toLowerCase()] !== undefined);

/**
 * The words one token adds to a number run, or null when the run ends here.
 *
 * "and" joins a scale word to its remainder and is never a number on its own,
 * so it only continues a run that already had one. A comma groups digits inside
 * one written number ("one thousand, two hundred and thirty four"), so it only
 * carries a run that already had a scale word; anywhere else it separates two
 * numbers, and "we sold twenty, three of them" is twenty and three.
 */
const numberRunStep = (
  candidateText: string,
  words: readonly string[],
  previousToken: string,
): string[] | null => {
  if (isJoiningToken(candidateText)) {
    return hasScaleWord(words) ? ["and"] : null;
  }
  if (!isNumberToken(candidateText)) return null;
  if (previousToken.endsWith(",") && !hasScaleWord(words)) return null;
  return numberWordsOf(candidateText);
};

/**
 * Collects the run of number words that starts here.
 *
 * The run ends at the first word that is not a number, at a word the cardinal
 * parser will reject as a unit ("nineteen eighty four" is one run, so its parts
 * cannot be re-read as smaller ones), and at sentence or clause punctuation,
 * because "one thousand. Twenty five arrived" is two statements and not 1,025.
 */
const collectNumberRun = (
  segments: readonly Segment[],
  start: number,
): NumberRun => {
  const words: string[] = [];
  let lastTokenIndex = start;
  let cursor = start;
  let previousToken = "";

  while (cursor < segments.length) {
    const candidate = segments[cursor];
    if (candidate.isSpace) {
      cursor += 1;
      continue;
    }
    const step = numberRunStep(
      numberTokenText(candidate.text),
      words,
      previousToken,
    );
    if (step === null) break;
    words.push(...step);
    lastTokenIndex = cursor;
    previousToken = candidate.text;
    cursor += 1;
    if (
      stripTrailingCharacters(candidate.text, SENTENCE_BOUNDARY_CHARS) !==
      candidate.text
    )
      break;
  }

  return { words, lastTokenIndex };
};

type TrailingUnit = {
  currencyPrefix: string;
  percentSuffix: string;
  trailingIndex: number;
  trailingPunctuation: string;
  attributiveUnit: boolean;
};

/** Whether a token is the word "cent" or "cents", punctuation aside. */
const isCentWord = (segment: Segment | undefined): boolean =>
  Boolean(
    segment &&
    !segment.isSpace &&
    ["cent", "cents"].includes(
      stripTrailingCharacters(
        segment.text.toLowerCase(),
        TRAILING_PUNCTUATION_CHARS,
      ),
    ),
  );

/** The word after a run, split into its letters and the punctuation it carries. */
const unitWordAt = (
  segments: readonly Segment[],
  nextIndex: number,
): { lowered: string; punctuation: string } | null => {
  const wordSegment = segments[nextIndex + 1];
  if (!wordSegment || wordSegment.isSpace) return null;
  const lowered = stripTrailingCharacters(
    wordSegment.text.toLowerCase(),
    TRAILING_PUNCTUATION_CHARS,
  );
  return { lowered, punctuation: wordSegment.text.slice(lowered.length) };
};

/**
 * The words that follow a unit word, up to `count`, with their punctuation
 * removed. Empty when the unit ends its sentence: "it costs five pounds. Of
 * course" has no follower, because the full stop belongs to the unit word.
 *
 * `segments` alternates words and whitespace, so the nth word after the unit
 * sits two segments past the previous one.
 */
const unitFollowers = (
  segments: readonly Segment[],
  nextIndex: number,
  count: number,
): string[] => {
  const unit = segments[nextIndex + 1];
  if (
    !unit ||
    stripTrailingCharacters(unit.text, SENTENCE_BOUNDARY_CHARS) !== unit.text
  )
    return [];
  const words: string[] = [];
  while (words.length < count) {
    const index = nextIndex + 3 + words.length * 2;
    const gap = segments[index - 1];
    const word = segments[index];
    if (!gap?.isSpace || !word || word.isSpace) break;
    words.push(
      stripTrailingCharacters(
        word.text.toLowerCase(),
        TRAILING_PUNCTUATION_CHARS,
      ),
    );
  }
  return words;
};

/** Whether a singular currency name stands in front of a noun it describes. */
const isAttributiveUnitName = (
  segments: readonly Segment[],
  nextIndex: number,
  lowered: string,
): boolean =>
  SINGULAR_CURRENCY_UNITS.has(lowered) &&
  unitFollowers(segments, nextIndex, 1).length > 0;

/** The two spellings of the unit word this ambiguity belongs to. */
const POUND_WORDS: ReadonlySet<string> = new Set(["pound", "pounds"]);

/** The follower words that make a pound a weight. */
const WEIGHT_FOLLOWERS: ReadonlySet<string> = new Set(["weight", "weights"]);

/** Forms of "weigh", which make the pounds that follow them a weight. */
const WEIGH_WORDS: ReadonlySet<string> = new Set([
  "weigh",
  "weighs",
  "weighed",
  "weighing",
]);

/**
 * Whether a "pound" in this position measures weight rather than money.
 *
 * "Pound" is both. "Five pounds of sugar", "two pound weights", and "it weighs
 * five pounds" are weights; "it costs five pounds" and "a twenty pound note"
 * are money. The phrase after the word and a form of "weigh" before the number
 * are the two cues a dictation gives, and without a cue the word is read as
 * money, which is what it usually is. "Of course" is the one "of" that does not
 * weigh anything.
 */
const isWeightPound = (
  segments: readonly Segment[],
  nextIndex: number,
  runStart: number,
  lowered: string,
): boolean => {
  if (!POUND_WORDS.has(lowered)) return false;
  if (WEIGH_WORDS.has(wordBefore(segments, runStart))) return true;
  const [follower, afterFollower] = unitFollowers(segments, nextIndex, 2);
  if (WEIGHT_FOLLOWERS.has(follower)) return true;
  return follower === "of" && afterFollower !== "course";
};

/**
 * The symbol for a unit word, or undefined when the word is not money.
 *
 * "Pound" is both a currency and a weight, so the money reading is the default
 * and a weight phrase takes it away.
 */
const currencySymbolFor = (
  segments: readonly Segment[],
  nextIndex: number,
  runStart: number,
  lowered: string,
): string | undefined =>
  isWeightPound(segments, nextIndex, runStart, lowered)
    ? undefined
    : currencySymbolForWord(lowered);

/** "per cent" and "per cents", where the space and the second word are the unit. */
const readPerCentUnit = (
  segments: readonly Segment[],
  nextIndex: number,
  unit: TrailingUnit,
): TrailingUnit => {
  const cents = segments[nextIndex + 3];
  if (!isCentWord(cents)) return unit;
  const cleaned = stripTrailingCharacters(
    cents.text.toLowerCase(),
    TRAILING_PUNCTUATION_CHARS,
  );
  unit.percentSuffix = "%";
  unit.trailingPunctuation = cents.text.slice(cleaned.length);
  unit.trailingIndex = nextIndex + 3;
  return unit;
};

/**
 * Reads the currency or percent word that follows a run, if there is one.
 *
 * A singular currency name in front of a noun is attributive rather than a
 * unit ("the million dollar question" names a question), so the caller keeps
 * the words it is attached to.
 */
const readTrailingUnit = (
  segments: readonly Segment[],
  nextIndex: number,
  runStart: number,
): TrailingUnit => {
  const unit: TrailingUnit = {
    currencyPrefix: "",
    percentSuffix: "",
    trailingIndex: -1,
    trailingPunctuation: "",
    attributiveUnit: false,
  };
  if (!segments[nextIndex]?.isSpace) return unit;
  const word = unitWordAt(segments, nextIndex);
  if (!word) return unit;

  unit.attributiveUnit = isAttributiveUnitName(
    segments,
    nextIndex,
    word.lowered,
  );
  const currency = currencySymbolFor(
    segments,
    nextIndex,
    runStart,
    word.lowered,
  );
  if (currency) {
    unit.currencyPrefix = currency;
    unit.trailingPunctuation = word.punctuation;
    unit.trailingIndex = nextIndex + 1;
    return unit;
  }
  if (word.lowered === "percent") {
    unit.percentSuffix = "%";
    unit.trailingPunctuation = word.punctuation;
    unit.trailingIndex = nextIndex + 1;
    return unit;
  }
  if (word.lowered !== "per") return unit;
  return readPerCentUnit(segments, nextIndex, unit);
};

/** Whether the run counted anything out, as opposed to only scaling it. */
const hasExplicitQuantity = (words: readonly string[]): boolean =>
  words.some(
    (word) =>
      SMALL_NUMBERS[word.toLowerCase()] !== undefined ||
      TENS[word.toLowerCase()] !== undefined,
  );

/**
 * Whether a run is written out.
 *
 * A currency or percent unit makes it a quantity. Without one, a bare cardinal
 * writes once it is past a single small number. A run after "point" or "dot" is
 * the tail of a decimal this pass does not write, and a scale word on its own
 * in front of an attributive currency name is not a quantity at all, so both
 * keep the words the speaker used.
 */
const isConvertibleRun = (
  parsed: CardinalParse | null,
  words: readonly string[],
  followsDecimalWord: boolean,
  unit: TrailingUnit,
): parsed is CardinalParse => {
  if (parsed === null || followsDecimalWord) return false;
  if (unit.attributiveUnit && !hasExplicitQuantity(words)) return false;
  if (unit.currencyPrefix.length > 0 || unit.percentSuffix.length > 0) {
    return true;
  }
  return isConvertibleBareCardinal(parsed);
};

/** Writes a convertible run, with the punctuation that belonged to it. */
/** The article and the space in front of a run, when they belong to it. */
const dropArticleBeforeNumber = (
  output: string[],
  unit: TrailingUnit,
): void => {
  const previous = output.at(-1);
  const beforePrevious = output.at(-2);
  if (
    unit.attributiveUnit ||
    beforePrevious === undefined ||
    previous === undefined
  ) {
    return;
  }
  if (!/^(?:a|an)$/i.test(beforePrevious) || !/^\s+$/.test(previous)) return;
  output.pop();
  output.pop();
};

const writeRun = (
  output: string[],
  parsed: CardinalParse,
  unit: TrailingUnit,
  runPunctuation: string,
): void => {
  // "a hundred" and "a twenty" read as quantities once the number is written,
  // so the article that was already emitted goes with it. "a one" never reaches
  // here, and an attributive unit keeps its article ("a $5 bill").
  dropArticleBeforeNumber(output, unit);
  output.push(
    `${unit.currencyPrefix}${formatCardinal(parsed.value)}${unit.percentSuffix}`,
    unit.trailingIndex > 0 ? unit.trailingPunctuation : runPunctuation,
  );
  // The number test stripped the punctuation that ended the sentence on the
  // last word of the run, so it is put back after the digits.
};

/**
 * Converts every run of number words, with the currency or percent word that
 * follows a run folded into the number it belongs to.
 */
const applyCardinalRules = (text: string): string => {
  const segments = segmentText(text);
  const output: string[] = [];
  let index = 0;

  while (index < segments.length) {
    const segment = segments[index];
    if (segment.isSpace || !isNumberToken(numberTokenText(segment.text))) {
      output.push(segment.text);
      index += 1;
      continue;
    }

    const { words, lastTokenIndex } = collectNumberRun(segments, index);
    const nextIndex = lastTokenIndex + 1;
    const parsedRun = parseCardinal(words);
    const unit = readTrailingUnit(segments, nextIndex, index);
    // A run after "point" or "dot" is the tail of a decimal this pass does not
    // write, so it keeps the words the speaker used.
    const followsDecimalWord = ["point", "dot"].includes(
      wordBefore(segments, index),
    );

    if (!isConvertibleRun(parsedRun, words, followsDecimalWord, unit)) {
      output.push(runText(segments, index, lastTokenIndex));
      index = nextIndex;
      continue;
    }

    const runPunctuation = trailingPunctuationOf(segments[lastTokenIndex].text);
    writeRun(output, parsedRun, unit, runPunctuation);
    index = unit.trailingIndex > 0 ? unit.trailingIndex + 1 : nextIndex;
  }

  return output.join("");
};

/**
 * Rewrites spoken numbers, times, dates, currency and percentages into the
 * forms the API styles write. Text with none of those shapes is returned
 * unchanged, character for character.
 */
/**
 * A joined address, or an email, as it reads after the address pass. The last
 * label is letters only, so a decimal such as `3.5` is not mistaken for a host
 * and keeps its number rules. The label alphabet matches the one the address
 * pass accepts, combining marks included, and the boundaries are lookarounds
 * for the same reason `SPOKEN_DOMAIN_RE` uses them: `\b` is ASCII-only and
 * would start the match inside an accented label.
 */
const EMAIL_LOCAL = `[${EMAIL_LOCAL_CHARS_SOURCE}]`;
const EMAIL_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}\p{M}${EMAIL_LOCAL_CHARS_SOURCE}])${EMAIL_LOCAL}+@[\p{L}\p{N}\p{M}.-]+\.[\p{L}\p{M}]{2,}(?![\p{L}\p{N}\p{M}])`,
  "gu",
);
const HOST_RE =
  /(?<![\p{L}\p{N}\p{M}.-])[\p{L}\p{N}\p{M}-]+(?:\.[\p{L}\p{N}\p{M}-]+)*\.[\p{L}\p{M}]{2,}(?![\p{L}\p{N}\p{M}])/gu;

/** A protocol or `www` URL, including the path that follows the host. */
const URL_RE = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>"']+/giu;

/**
 * Every address as a range, left to right. An email and its own domain both
 * match, so the longest range at a given start wins and a range that starts
 * inside the accepted one is dropped.
 */
const addressRanges = (text: string): { start: number; end: number }[] => {
  const candidates = [URL_RE, EMAIL_RE, HOST_RE].flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => {
      const start = match.index ?? 0;
      return { start, end: start + match[0].length };
    }),
  );
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const range of candidates) {
    if (range.start < cursor) continue;
    kept.push(range);
    cursor = range.end;
  }
  return kept;
};

/**
 * Applies `rewrite` to the prose only. A host or an email is not a number, a
 * time or a date, and "oneam dot com" became "1 AM.com" when the later passes
 * read the address it had just built.
 */
const rewriteOutsideAddresses = (
  text: string,
  rewrite: (part: string) => string,
): string => {
  let out = "";
  let cursor = 0;
  for (const range of addressRanges(text)) {
    out += rewrite(text.slice(cursor, range.start));
    out += text.slice(range.start, range.end);
    cursor = range.end;
  }
  return out + rewrite(text.slice(cursor));
};

/**
 * The words that join a spoken URL path or a spoken technical identifier. Each
 * is an ordinary English word, so the pass that reads them only runs where the
 * text already looks technical: after a protocol or `www`, or next to a cue
 * word such as "file", "variable" or "endpoint".
 */
const SPOKEN_JOIN_MARKER: Readonly<Record<string, string>> = {
  dot: ".",
  slash: "/",
  dash: "-",
  hyphen: "-",
  underscore: "_",
  colon: ":",
};

/** Extensions that make a spoken "dot <word>" a file name. */
const SPOKEN_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  "json",
  "js",
  "ts",
  "tsx",
  "jsx",
  "md",
  "txt",
  "yml",
  "yaml",
  "csv",
  "html",
  "css",
  "py",
  "rs",
  "sh",
  "toml",
  "lock",
  "env",
  "sql",
  "xml",
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "svg",
  "gif",
  "zip",
  "gz",
  "log",
  "ini",
  "conf",
  "cfg",
  "go",
  "java",
  "rb",
  "php",
  "cpp",
  "hpp",
]);

const SPOKEN_FILE_EXTENSION_ALTERNATION = [...SPOKEN_FILE_EXTENSIONS]
  .sort((left, right) => right.length - left.length)
  .join("|");

/** Words that promise a technical identifier rather than an ordinary phrase. */
const SPOKEN_IDENTIFIER_CUES: ReadonlySet<string> = new Set([
  "variable",
  "function",
  "field",
  "column",
  "key",
  "flag",
  "option",
  "parameter",
  "argument",
  "identifier",
  "id",
  "name",
  "file",
  "filename",
  "path",
  "route",
  "endpoint",
  "class",
  "method",
  "command",
  "branch",
  "tag",
  "header",
  "env",
  "config",
  "property",
  "attribute",
  "table",
  "schema",
  "called",
  "named",
]);

const SPOKEN_PROTOCOL_RE =
  /\b((?:h\s{0,4}t\s{0,4}t\s{0,4}p\s{0,4}s?|https?|ftp))\s{1,4}colon\s{1,4}slash\s{1,4}slash\b/giu;
const SPOKEN_WWW_RE = /\bw\s{0,4}w\s{0,4}w\s{1,4}dot\b/giu;
const SPOKEN_JOIN_SEPARATOR_RE =
  /\s{1,4}(dot|slash|dash|hyphen|underscore|colon)\s{1,4}/iu;
const SPOKEN_JOIN_TOKEN_RE = /[\p{L}\p{N}][\p{L}\p{N}._~%+-]*/u;
const SPOKEN_SLASH_RE = /\s{1,4}slash\s{1,4}/iu;

const startsAtCursor = (
  match: RegExpExecArray | null,
): match is RegExpExecArray => match?.index === 0;

const joinSpokenProtocols = (text: string): string =>
  text.replace(
    SPOKEN_PROTOCOL_RE,
    (_match, protocol: string) =>
      `${protocol.replace(/\s+/gu, "").toLowerCase()}://`,
  );

const joinSpokenWww = (text: string): string =>
  text.replace(SPOKEN_WWW_RE, "www.");

/**
 * Join the spoken separators that continue a URL or identifier. Returns the
 * joined suffix and the offset after it, so the caller copies the original
 * text and never rebuilds the part it did not touch.
 */
const consumeSpokenJoin = (
  text: string,
  start: number,
  allowed: ReadonlySet<string>,
): { joined: string; end: number } => {
  let scan = start;
  while (scan < text.length && /\s/u.test(text.charAt(scan))) scan += 1;
  const first = SPOKEN_JOIN_TOKEN_RE.exec(text.slice(scan));
  if (!startsAtCursor(first)) return { joined: "", end: start };
  let joined = first[0];
  scan += first[0].length;
  for (;;) {
    const rest = text.slice(scan);
    const separator = SPOKEN_JOIN_SEPARATOR_RE.exec(rest);
    if (!startsAtCursor(separator)) break;
    const marker = separator[1].toLowerCase();
    if (!allowed.has(marker)) break;
    const afterSeparator = scan + separator[0].length;
    const token = SPOKEN_JOIN_TOKEN_RE.exec(text.slice(afterSeparator));
    if (!startsAtCursor(token)) break;
    joined += `${SPOKEN_JOIN_MARKER[marker] ?? ""}${token[0]}`;
    scan = afterSeparator + token[0].length;
  }
  return { joined, end: scan };
};

const URL_PATH_SEPARATORS: ReadonlySet<string> = new Set([
  "dot",
  "slash",
  "dash",
  "hyphen",
  "underscore",
  "colon",
]);
/** Join the spoken path after a protocol or `www`. */
const joinSpokenUrlPaths = (text: string): string => {
  let out = "";
  let cursor = 0;
  for (const start of text.matchAll(/:\/\/|www\./giu)) {
    const at = (start.index ?? 0) + start[0].length;
    if (at < cursor) continue;
    const { joined, end } = consumeSpokenJoin(text, at, URL_PATH_SEPARATORS);
    if (!joined) continue;
    out += text.slice(cursor, at) + joined;
    cursor = end;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
};

/** Join the spoken `slash` segments that follow `start`, or null when none. */
const joinSpokenPathTail = (
  text: string,
  start: number,
): { joined: string; end: number } | null => {
  let scan = start;
  let joined = "";
  for (;;) {
    const slash = SPOKEN_SLASH_RE.exec(text.slice(scan));
    if (!startsAtCursor(slash)) break;
    const afterSlash = scan + slash[0].length;
    const token = SPOKEN_JOIN_TOKEN_RE.exec(text.slice(afterSlash));
    if (!startsAtCursor(token)) break;
    joined += `/${token[0]}`;
    scan = afterSlash + token[0].length;
  }
  return joined ? { joined, end: scan } : null;
};

/** Join a spoken `slash` path after a host that is already written. */
const joinSpokenPathAfterHost = (text: string): string => {
  let out = "";
  let cursor = 0;
  for (const host of text.matchAll(HOST_RE)) {
    const end = (host.index ?? 0) + host[0].length;
    if (end < cursor) continue;
    const tail = joinSpokenPathTail(text, end);
    if (tail === null) continue;
    out += text.slice(cursor, end) + tail.joined;
    cursor = tail.end;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
};

const SPOKEN_FILE_RE = new RegExp(
  String.raw`\b([\p{L}\p{N}_-]+)\s+dot\s+(${SPOKEN_FILE_EXTENSION_ALTERNATION})\b`,
  "giu",
);

const joinSpokenFileNames = (text: string): string =>
  text.replace(SPOKEN_FILE_RE, (match, name: string, extension: string) =>
    SPOKEN_ADDRESS_STOPWORDS.has(name.toLowerCase())
      ? match
      : `${name}.${extension}`,
  );

const SPOKEN_SNAKE_PAIR_RE =
  /(?<![\p{L}\p{N}])[\p{L}\p{N}]+\s+underscore\s+[\p{L}\p{N}]+(?![\p{L}\p{N}])/giu;
const SPOKEN_KEBAB_PAIR_RE =
  /(?<![\p{L}\p{N}])[\p{L}\p{N}]+\s+(?:dash|hyphen)\s+[\p{L}\p{N}]+(?![\p{L}\p{N}])/giu;
const SNAKE_PAIR_SEPARATORS: ReadonlySet<string> = new Set(["underscore"]);
const KEBAB_PAIR_SEPARATORS: ReadonlySet<string> = new Set(["dash", "hyphen"]);

const splitPair = (match: string, separators: ReadonlySet<string>): string[] =>
  match.split(/\s+/u).filter((part) => !separators.has(part.toLowerCase()));

const joinSpokenPairs = (
  text: string,
  pattern: RegExp,
  separators: ReadonlySet<string>,
  joiner: string,
  shouldJoin: (
    offset: number,
    parts: readonly string[],
    whole: string,
  ) => boolean,
): string => {
  let current = text;
  for (let pass = 0; pass < 16; pass += 1) {
    let changed = false;
    current = current.replace(
      pattern,
      (match: string, offset: number, whole: string) => {
        const parts = splitPair(match, separators);
        if (!shouldJoin(offset, parts, whole)) return match;
        changed = true;
        return parts.join(joiner);
      },
    );
    if (!changed) break;
  }
  return current;
};

const joinSpokenSnake = (text: string): string =>
  joinSpokenPairs(
    text,
    SPOKEN_SNAKE_PAIR_RE,
    SNAKE_PAIR_SEPARATORS,
    "_",
    (_offset, parts) =>
      !parts.some((part) => SPOKEN_ADDRESS_STOPWORDS.has(part.toLowerCase())),
  );

const joinSpokenKebab = (text: string): string =>
  joinSpokenPairs(
    text,
    SPOKEN_KEBAB_PAIR_RE,
    KEBAB_PAIR_SEPARATORS,
    "-",
    (offset, parts, whole) => {
      if (
        parts.some((part) => SPOKEN_ADDRESS_STOPWORDS.has(part.toLowerCase()))
      ) {
        return false;
      }
      return wordsBeforeOffset(whole, offset).some((word) =>
        SPOKEN_IDENTIFIER_CUES.has(word),
      );
    },
  );

export const normalizeSpokenForms = (text: string): string => {
  if (!text || !/[a-z]/i.test(text)) return text;
  try {
    // Protocols and `www` go first, because the path after them is joined
    // before the domain rule sees a bare host. Addresses then go before the
    // number rules, because "dot" and "at" are ordinary words, and a number
    // word beside them ("three dot com") must be read as an address before the
    // cardinal rules could claim it.
    const withProtocols = joinSpokenWww(joinSpokenProtocols(text));
    const withPaths = joinSpokenUrlPaths(withProtocols);
    const withHostPaths = joinSpokenPathAfterHost(
      joinSpokenAddresses(withPaths),
    );
    const withFiles = joinSpokenFileNames(withHostPaths);
    const withIdentifiers = joinSpokenKebab(joinSpokenSnake(withFiles));
    return rewriteOutsideAddresses(withIdentifiers, (part) => {
      let styled = applyTimeRules(part);
      styled = applyDateRules(styled);
      return applyCardinalRules(styled);
    });
  } catch {
    // A rewrite that fails must never cost the speaker their text.
    return text;
  }
};
