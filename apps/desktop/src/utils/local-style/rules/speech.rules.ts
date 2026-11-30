/**
 * Speech cleanup: fillers, stutters, self-corrections, discourse markers and
 * spoken formatting that produce characters rather than words.
 */

import {
  SELF_CORRECTION_MARKER_SOURCE,
  isSpokenSelfCorrectionLead,
} from "../../fast-style.utils";
import type { LocalStyleEdit, LocalStyleRule } from "../local-style.types";
import { sentenceContaining } from "../local-style.segmentation";
import { capitalizeLike, collectMatches, makeEdit } from "./rule.utils";

const FILLER_RE = /\b(?:u[hm]+|er+|ah+|h?mm+)\b[,\s]*/gi;
const REPEATED_WORD_RE = /\b([\p{L}']{2,})(?:\s+\1\b)+/giu;

const LEGITIMATE_REPEATS: ReadonlySet<string> = new Set([
  "had",
  "has",
  "that",
  "is",
  "was",
  "were",
  "do",
  "does",
  "did",
  "can",
  "very",
  "no",
  "yes",
  "so",
  "her",
]);

const NUMBER_WORDS: ReadonlySet<string> = new Set([
  "zero",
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
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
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
]);

const SELF_CORRECTION_UNPUNCTUATED_RE = new RegExp(
  String.raw`(\S+)(\s+(?:${SELF_CORRECTION_MARKER_SOURCE})\s*,?\s+)(\S+)`,
  "gi",
);

const SELF_CORRECTION_PUNCTUATED_RE =
  /[^.!?\n]{1,60},\s*(?:actually|no|i mean|or rather|sorry|excuse me),?\s*/gi;

const LEADING_DISCOURSE_RE = /^(?:you know|i mean)\b[,\s]+/i;
const LEADING_CONNECTIVE_RE = /^(?:so|well|okay|ok|right)\b[,\s]+/i;
const MID_DISCOURSE_RE = /,\s*(?:you know|i mean)\s*(?:,|(?=[.!?]))/gi;

const filler: LocalStyleRule = {
  id: "speech.filler",
  category: "speech",
  isEnabled: (profile) => profile.cleanup.speech,
  find: ({ text }) =>
    collectMatches(text, FILLER_RE).map((match) =>
      makeEdit({
        ruleId: "speech.filler",
        category: "speech",
        start: match.start,
        end: match.end,
        replacement: "",
        confidence: 0.96,
      }),
    ),
};

const stutter: LocalStyleRule = {
  id: "speech.stutter",
  category: "speech",
  isEnabled: (profile) => profile.cleanup.speech,
  find: ({ text }) =>
    collectMatches(text, REPEATED_WORD_RE).flatMap((match) => {
      const word = (match.groups[0] ?? "").toLowerCase();
      if (!word || LEGITIMATE_REPEATS.has(word) || NUMBER_WORDS.has(word)) {
        return [];
      }
      return [
        makeEdit({
          ruleId: "speech.stutter",
          category: "speech",
          start: match.start,
          end: match.end,
          replacement: match.groups[0] ?? "",
          priority: 70,
          confidence: 0.95,
        }),
      ];
    }),
};

const selfCorrection: LocalStyleRule = {
  id: "speech.self-correction",
  category: "speech",
  isEnabled: (profile) => profile.cleanup.selfCorrections,
  find: ({ text, sentences }) => {
    const edits: LocalStyleEdit[] = [];
    for (const match of collectMatches(text, SELF_CORRECTION_UNPUNCTUATED_RE)) {
      const lead = match.groups[0] ?? "";
      const after = match.groups[2] ?? "";
      if (!isSpokenSelfCorrectionLead(lead, after)) continue;
      const sentence = sentenceContaining(sentences, match.start);
      const opensSentence = sentence !== null && sentence.start === match.start;
      edits.push(
        makeEdit({
          ruleId: "speech.self-correction",
          category: "speech",
          start: match.start,
          end: match.end,
          replacement: opensSentence ? capitalizeLike(lead, after) : after,
          priority: 80,
          confidence: 0.92,
        }),
      );
    }
    for (const match of collectMatches(text, SELF_CORRECTION_PUNCTUATED_RE)) {
      edits.push(
        makeEdit({
          ruleId: "speech.self-correction",
          category: "speech",
          start: match.start,
          end: match.end,
          replacement: "",
          priority: 60,
          confidence: 0.75,
        }),
      );
    }
    return edits;
  },
};

const discourse: LocalStyleRule = {
  id: "speech.discourse",
  category: "speech",
  isEnabled: (profile) => profile.cleanup.discourse,
  find: ({ text, sentences, profile }) => {
    const edits: LocalStyleEdit[] = [];
    for (const sentence of sentences) {
      const sentenceText = text.slice(sentence.start, sentence.end);
      const leading =
        LEADING_DISCOURSE_RE.exec(sentenceText) ??
        (profile.register === "casual" || profile.register === "formal"
          ? LEADING_CONNECTIVE_RE.exec(sentenceText)
          : null);
      if (!leading) continue;
      edits.push(
        makeEdit({
          ruleId: "speech.discourse",
          category: "speech",
          start: sentence.start,
          end: sentence.start + leading[0].length,
          replacement: "",
          confidence: 0.85,
        }),
      );
    }
    for (const match of collectMatches(text, MID_DISCOURSE_RE)) {
      edits.push(
        makeEdit({
          ruleId: "speech.discourse",
          category: "speech",
          start: match.start,
          end: match.end,
          replacement: ",",
          confidence: 0.88,
        }),
      );
    }
    return edits;
  },
};

const SPOKEN_SYMBOLS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bhashtag\b\s*/gi, "#"],
  [/\bat sign\b\s*/gi, "@"],
];

const spokenSymbol: LocalStyleRule = {
  id: "speech.spoken-symbol",
  category: "speech",
  isEnabled: (profile) => profile.cleanup.spokenFormatting,
  find: ({ text }) => {
    const edits: LocalStyleEdit[] = [];
    for (const [pattern, replacement] of SPOKEN_SYMBOLS) {
      for (const match of collectMatches(text, pattern)) {
        edits.push(
          makeEdit({
            ruleId: "speech.spoken-symbol",
            category: "speech",
            start: match.start,
            end: match.end,
            replacement,
            confidence: 0.95,
          }),
        );
      }
    }
    return edits;
  },
};

const EMOJI_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:smiley face|smiling face)\b/gi, "\u{1F642}"],
  [/\bsad face\b/gi, "\u{1F641}"],
  [/\blaughing (?:face|emoji)\b/gi, "\u{1F602}"],
  [/\bfacepalm\b/gi, "\u{1F926}"],
  [/\bthumbs up emoji\b/gi, "\u{1F44D}"],
  [/\bthumbs down emoji\b/gi, "\u{1F44E}"],
  [/\b(?:red )?heart (?:emoji|emoticon)\b/gi, "\u2764\uFE0F"],
  [/\bfire (?:emoji|emoticon)\b/gi, "\u{1F525}"],
  [/\bparty popper(?: emoji)?\b/gi, "\u{1F389}"],
  [/\bcheck ?mark emoji\b/gi, "\u2705"],
  [/\bwarning (?:emoji|emoticon)\b/gi, "\u26A0\uFE0F"],
  [/\brocket (?:emoji|emoticon)\b/gi, "\u{1F680}"],
  [/\bwave (?:emoji|emoticon)\b/gi, "\u{1F44B}"],
];

const spokenEmoji: LocalStyleRule = {
  id: "speech.spoken-emoji",
  category: "speech",
  isEnabled: (profile) => profile.cleanup.spokenFormatting,
  find: ({ text }) => {
    const edits: LocalStyleEdit[] = [];
    for (const [pattern, replacement] of EMOJI_PHRASES) {
      for (const match of collectMatches(text, pattern)) {
        edits.push(
          makeEdit({
            ruleId: "speech.spoken-emoji",
            category: "speech",
            start: match.start,
            end: match.end,
            replacement,
            confidence: 0.9,
          }),
        );
      }
    }
    return edits;
  },
};

export const SPEECH_RULES: readonly LocalStyleRule[] = [
  selfCorrection,
  stutter,
  filler,
  discourse,
  spokenSymbol,
  spokenEmoji,
];
