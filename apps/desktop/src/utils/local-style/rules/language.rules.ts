/**
 * Language correction: spelling, apostrophes, articles, agreement, word
 * confusion and punctuation spacing.
 *
 * Each rule covers a mistake that has a single correct correction, because a
 * false correction is worse than an uncorrected sentence. Wider rewrites belong
 * to the style rules, which a profile can turn off.
 */

import type { LocalStyleEdit, LocalStyleRule } from "../local-style.types";
import {
  capitalizeLike,
  collectMatches,
  escapeRegExp,
  fillGroups,
  makeEdit,
} from "./rule.utils";

const TYPO_MAP: Readonly<Record<string, string>> = {
  teh: "the",
  adn: "and",
  recieve: "receive",
  recieved: "received",
  seperate: "separate",
  seperated: "separated",
  definately: "definitely",
  occured: "occurred",
  occuring: "occurring",
  wich: "which",
  becuase: "because",
  thier: "their",
  freind: "friend",
  freinds: "friends",
  beleive: "believe",
  acheive: "achieve",
  enviroment: "environment",
  goverment: "government",
  tommorow: "tomorrow",
  untill: "until",
  wierd: "weird",
  diffrent: "different",
  similiar: "similar",
  necesary: "necessary",
  neccessary: "necessary",
  accomodate: "accommodate",
  arguement: "argument",
  calender: "calendar",
  embarass: "embarrass",
  existance: "existence",
  foriegn: "foreign",
  harrass: "harass",
  independant: "independent",
  maintenence: "maintenance",
  occassion: "occasion",
  publically: "publicly",
  recomend: "recommend",
  refered: "referred",
  relevent: "relevant",
  rythym: "rhythm",
  succesful: "successful",
  supercede: "supersede",
  tendancy: "tendency",
  threshhold: "threshold",
};

const TYPO_RE = new RegExp(
  String.raw`\b(?:${Object.keys(TYPO_MAP).map(escapeRegExp).join("|")})\b`,
  "gi",
);

const typos: LocalStyleRule = {
  id: "language.spelling.typo",
  category: "language",
  isEnabled: (profile) => profile.cleanup.spelling,
  find: ({ text }) =>
    collectMatches(text, TYPO_RE).map((match) => {
      const word = text.slice(match.start, match.end);
      const replacement = TYPO_MAP[word.toLowerCase()] ?? word;
      return makeEdit({
        ruleId: "language.spelling.typo",
        category: "language",
        start: match.start,
        end: match.end,
        replacement: capitalizeLike(word, replacement),
        confidence: 0.98,
      });
    }),
};

const APOSTROPHE_MAP: Readonly<Record<string, string>> = {
  dont: "don't",
  doesnt: "doesn't",
  didnt: "didn't",
  isnt: "isn't",
  arent: "aren't",
  wasnt: "wasn't",
  werent: "weren't",
  couldnt: "couldn't",
  shouldnt: "shouldn't",
  wouldnt: "wouldn't",
  havent: "haven't",
  hasnt: "hasn't",
  hadnt: "hadn't",
  youre: "you're",
  theyre: "they're",
  weve: "we've",
  theyve: "they've",
  youve: "you've",
};

const APOSTROPHE_RE = new RegExp(
  String.raw`\b(?:${Object.keys(APOSTROPHE_MAP).join("|")})\b`,
  "gi",
);

const apostrophes: LocalStyleRule = {
  id: "language.spelling.apostrophe",
  category: "language",
  isEnabled: (profile) => profile.cleanup.spelling,
  find: ({ text }) => {
    const edits: LocalStyleEdit[] = [];
    for (const match of collectMatches(text, APOSTROPHE_RE)) {
      const word = text.slice(match.start, match.end);
      const replacement = APOSTROPHE_MAP[word.toLowerCase()] ?? word;
      edits.push(
        makeEdit({
          ruleId: "language.spelling.apostrophe",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: capitalizeLike(word, replacement),
          confidence: 0.98,
        }),
      );
    }
    for (const match of collectMatches(text, /\b(im|ive)\b/g)) {
      const word = text.slice(match.start, match.end);
      edits.push(
        makeEdit({
          ruleId: "language.spelling.apostrophe",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: word === "im" ? "I'm" : "I've",
          confidence: 0.97,
        }),
      );
    }
    return edits;
  },
};

const CONSONANT_SOUND_U: ReadonlySet<string> = new Set([
  "one",
  "once",
  "uniform",
  "unique",
  "universal",
  "university",
  "union",
  "unit",
  "united",
  "user",
  "users",
  "use",
  "used",
  "useful",
  "usual",
  "usually",
  "utility",
  "utopia",
  "european",
  "ewe",
  "eulogy",
  "ufo",
  "uk",
  "us",
  "uruguay",
]);

const VOWEL_SOUND_CONSONANT: ReadonlySet<string> = new Set([
  "hour",
  "hourly",
  "honest",
  "honestly",
  "honor",
  "honour",
  "heir",
  "herb",
]);

const VOWEL_SOUND_LETTERS: ReadonlySet<string> = new Set([
  "A",
  "E",
  "F",
  "H",
  "I",
  "L",
  "M",
  "N",
  "O",
  "R",
  "S",
  "X",
]);

const ARTICLE_RE = /\b(a|an)\s+([\p{L}\p{N}][\p{L}\p{N}'-]*)/giu;

const requiresAn = (word: string): boolean => {
  const lower = word.toLowerCase();
  if (CONSONANT_SOUND_U.has(lower)) return false;
  if (VOWEL_SOUND_CONSONANT.has(lower)) return true;
  if (/^[A-Z]{2,6}$/.test(word)) {
    return VOWEL_SOUND_LETTERS.has(word.charAt(0));
  }
  if (/^\d/.test(word)) {
    return word.startsWith("8") || /^1[18]/.test(word);
  }
  return /^[aeiou]/.test(lower);
};

const articles: LocalStyleRule = {
  id: "language.grammar.article",
  category: "language",
  isEnabled: (profile) => profile.cleanup.grammar,
  find: ({ text }) =>
    collectMatches(text, ARTICLE_RE).flatMap((match) => {
      const article = match.groups[0] ?? "";
      const word = match.groups[1] ?? "";
      const expected = requiresAn(word) ? "an" : "a";
      if (article.toLowerCase() === expected) return [];
      return [
        makeEdit({
          ruleId: "language.grammar.article",
          category: "language",
          start: match.start,
          end: match.start + article.length,
          replacement: capitalizeLike(article, expected),
          confidence: 0.9,
        }),
      ];
    }),
};

const AGREEMENT_REWRITES: ReadonlyArray<{
  pattern: RegExp;
  replacement: string;
}> = [
  { pattern: /\b(he|she|it)\s+don'?t\b/gi, replacement: "$1 doesn't" },
  { pattern: /\b(they|we|you)\s+was\b/gi, replacement: "$1 were" },
  { pattern: /\b(these|those)\s+is\b/gi, replacement: "$1 are" },
  { pattern: /\b(he|she|it)\s+have\b/gi, replacement: "$1 has" },
  { pattern: /\b(I|we|they|you)\s+has\b/g, replacement: "$1 have" },
  {
    pattern:
      /\b(there|here)\s+is\s+(many|several|two|three|four|five|six|seven|eight|nine|ten)\b/gi,
    replacement: "$1 are $2",
  },
];

const agreement: LocalStyleRule = {
  id: "language.grammar.agreement",
  category: "language",
  isEnabled: (profile) => profile.cleanup.grammar,
  find: ({ text }) =>
    AGREEMENT_REWRITES.flatMap(({ pattern, replacement }) =>
      collectMatches(text, pattern).map((match) =>
        makeEdit({
          ruleId: "language.grammar.agreement",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: fillGroups(replacement, match.groups),
          confidence: 0.9,
        }),
      ),
    ),
};

const CONFUSION_REWRITES: ReadonlyArray<{
  pattern: RegExp;
  replacement: string;
}> = [
  {
    pattern: /\b(could|should|would|must|might|may)\s+of\b/gi,
    replacement: "$1 have",
  },
  { pattern: /\balot\b/gi, replacement: "a lot" },
  { pattern: /\birregardless\b/gi, replacement: "regardless" },
  { pattern: /\byour welcome\b/gi, replacement: "you're welcome" },
  { pattern: /\bthere own\b/gi, replacement: "their own" },
  { pattern: /\bthere going\b/gi, replacement: "they're going" },
  { pattern: /\bits a\b/gi, replacement: "it's a" },
];

const wordConfusion: LocalStyleRule = {
  id: "language.grammar.word-confusion",
  category: "language",
  isEnabled: (profile) => profile.cleanup.grammar,
  find: ({ text }) =>
    CONFUSION_REWRITES.flatMap(({ pattern, replacement }) =>
      collectMatches(text, pattern).map((match) =>
        makeEdit({
          ruleId: "language.grammar.word-confusion",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: fillGroups(replacement, match.groups),
          confidence: 0.97,
        }),
      ),
    ),
};

const SPACE_BEFORE_PUNCTUATION_RE = /[ \t]+([,.;:!?])/g;
const DOUBLED_COMMA_RE = /[ \t]*,[ \t]*,/g;
const MISSING_SPACE_AFTER_RE = /([,;])(?=[\p{L}])/gu;
const STANDALONE_I_RE = /\bi\b/g;
const SENTENCE_START_RE = /([.!?\u2026\u3002\uff01\uff1f]\s+)([\p{Ll}])/gu;

const punctuation: LocalStyleRule = {
  id: "language.punctuation",
  category: "language",
  isEnabled: (profile) => profile.cleanup.punctuation,
  find: ({ text }) => {
    const edits: LocalStyleEdit[] = [];
    for (const match of collectMatches(text, SPACE_BEFORE_PUNCTUATION_RE)) {
      edits.push(
        makeEdit({
          ruleId: "language.punctuation.space-before",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: match.groups[0] ?? "",
          confidence: 0.99,
        }),
      );
    }
    for (const match of collectMatches(text, DOUBLED_COMMA_RE)) {
      edits.push(
        makeEdit({
          ruleId: "language.punctuation.doubled-comma",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: ", ",
          confidence: 0.95,
        }),
      );
    }
    for (const match of collectMatches(text, MISSING_SPACE_AFTER_RE)) {
      edits.push(
        makeEdit({
          ruleId: "language.punctuation.space-after",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: `${match.groups[0] ?? ","} `,
          confidence: 0.95,
        }),
      );
    }
    for (const match of collectMatches(text, SENTENCE_START_RE)) {
      const prefix = match.groups[0] ?? "";
      const letter = match.groups[1] ?? "";
      edits.push(
        makeEdit({
          ruleId: "language.punctuation.sentence-start",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: `${prefix}${letter.toUpperCase()}`,
          confidence: 0.99,
        }),
      );
    }
    for (const match of collectMatches(text, STANDALONE_I_RE)) {
      edits.push(
        makeEdit({
          ruleId: "language.punctuation.pronoun",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: "I",
          confidence: 0.99,
        }),
      );
    }
    return edits;
  },
};

const AMERICAN_TO_BRITISH: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bcolor\b/gi, "colour"],
  [/\bbehavior\b/gi, "behaviour"],
  [/\bfavor(ite|able|ably)?\b/gi, "favour$1"],
  [/\bneighbor(hood|ing)?\b/gi, "neighbour$1"],
  [/\borganiz(e|ed|ing|ation)\b/gi, "organis$1"],
  [/\brealiz(e|ed|ing)\b/gi, "realis$1"],
  [/\banalyz(e|ed|ing)\b/gi, "analys$1"],
  [/\bcenter(ed)?\b/gi, "centre$1"],
  [/\bdefense\b/gi, "defence"],
  [/\blicense\b/gi, "licence"],
  [/\btraveling\b/gi, "travelling"],
  [/\bcanceled\b/gi, "cancelled"],
  [/\btheater\b/gi, "theatre"],
  [/\bmeter\b/gi, "metre"],
  [/\bprogram\b/gi, "programme"],
];

const BRITISH_TO_AMERICAN: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bcolour\b/gi, "color"],
  [/\bbehaviour\b/gi, "behavior"],
  [/\bfavour(ite|able|ably)?\b/gi, "favor$1"],
  [/\bneighbour(hood|ing)?\b/gi, "neighbor$1"],
  [/\borganis(e|ed|ing|ation)\b/gi, "organiz$1"],
  [/\brealis(e|ed|ing)\b/gi, "realiz$1"],
  [/\banalys(e|ed|ing)\b/gi, "analyz$1"],
  [/\bcentre(d)?\b/gi, "center$1"],
  [/\bdefence\b/gi, "defense"],
  [/\blicence\b/gi, "license"],
  [/\btravelling\b/gi, "traveling"],
  [/\bcancelled\b/gi, "canceled"],
  [/\btheatre\b/gi, "theater"],
  [/\bmetre\b/gi, "meter"],
  [/\bprogramme\b/gi, "program"],
];

const regional: LocalStyleRule = {
  id: "language.regional-spelling",
  category: "language",
  isEnabled: (profile) => profile.regionalSpelling !== "preserve",
  find: ({ text, profile }) => {
    const table =
      profile.regionalSpelling === "british"
        ? AMERICAN_TO_BRITISH
        : BRITISH_TO_AMERICAN;
    return table.flatMap(([pattern, replacement]) =>
      collectMatches(text, pattern).map((match) => {
        const word = text.slice(match.start, match.end);
        return makeEdit({
          ruleId: "language.regional-spelling",
          category: "language",
          start: match.start,
          end: match.end,
          replacement: capitalizeLike(
            word,
            fillGroups(replacement, match.groups),
          ),
          confidence: 0.97,
        });
      }),
    );
  },
};

export const LANGUAGE_RULES: readonly LocalStyleRule[] = [
  typos,
  apostrophes,
  articles,
  agreement,
  wordConfusion,
  punctuation,
  regional,
];
