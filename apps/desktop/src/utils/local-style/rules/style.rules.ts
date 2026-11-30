/**
 * Style rules: concision and register.
 *
 * These edits change how the text reads rather than correcting a mistake, so a
 * profile can switch them off and the conservative profile keeps only phrases
 * that add no meaning.
 */

import { CONTRACTION_MAP, INFORMAL_REWRITES } from "../../fast-style.utils";
import type { LocalStyleEdit, LocalStyleRule } from "../local-style.types";
import {
  capitalizeLike,
  collectMatches,
  escapeRegExp,
  makeEdit,
} from "./rule.utils";

const HEDGING_RE = /\b(?:i think|i guess|in my opinion)\b[,\s]+/gi;
const SOFTENER_RE = /\b(?:sort of|kind of)\b[,\s]+/gi;

const REDUNDANT_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bin order to\b/gi, "to"],
  [/\bdue to the fact that\b/gi, "because"],
  [/\bat this point in time\b/gi, "now"],
  [/\bfor the purpose of\b/gi, "for"],
  [/\ba large number of\b/gi, "many"],
  [/\bhas the ability to\b/gi, "can"],
  [/\bin the event that\b/gi, "if"],
];

const SOFTENER_PRECEDING_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "this",
  "that",
  "these",
  "those",
  "some",
  "any",
  "what",
  "which",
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
  "another",
  "each",
  "every",
  "no",
  "few",
  "many",
  "most",
  "all",
]);

const precedingWord = (text: string, offset: number): string => {
  const head = text.slice(0, offset);
  const match = /([\p{L}]+)\s*$/u.exec(head);
  return (match?.[1] ?? "").toLowerCase();
};

const concision: LocalStyleRule = {
  id: "style.concision",
  category: "style",
  isEnabled: (profile) => profile.cleanup.style && profile.concision !== "none",
  find: ({ text, profile }) => {
    const edits: LocalStyleEdit[] = [];
    // "I think the server is down" is a statement of uncertainty, not filler.
    // Only the strong concision profile may drop it, and the default keeps it.
    if (profile.concision === "strong") {
      for (const match of collectMatches(text, HEDGING_RE)) {
        edits.push(
          makeEdit({
            ruleId: "style.hedging",
            category: "style",
            start: match.start,
            end: match.end,
            replacement: "",
            confidence: 0.9,
          }),
        );
      }
    }
    for (const [pattern, replacement] of REDUNDANT_PHRASES) {
      for (const match of collectMatches(text, pattern)) {
        edits.push(
          makeEdit({
            ruleId: "style.redundant-phrase",
            category: "style",
            start: match.start,
            end: match.end,
            replacement,
            confidence: 0.97,
          }),
        );
      }
    }
    if (profile.concision !== "strong") return edits;
    for (const match of collectMatches(text, SOFTENER_RE)) {
      if (SOFTENER_PRECEDING_WORDS.has(precedingWord(text, match.start))) {
        continue;
      }
      edits.push(
        makeEdit({
          ruleId: "style.softener",
          category: "style",
          start: match.start,
          end: match.end,
          replacement: "",
          confidence: 0.8,
        }),
      );
    }
    return edits;
  },
};

const CONTRACTION_RES: ReadonlyArray<readonly [RegExp, string]> =
  Object.entries(CONTRACTION_MAP).map(([contraction, expansion]) => [
    new RegExp(String.raw`\b${escapeRegExp(contraction)}\b`, "gi"),
    expansion,
  ]);

const register: LocalStyleRule = {
  id: "style.register",
  category: "style",
  isEnabled: (profile) => profile.cleanup.style,
  find: ({ text, profile }) => {
    const edits: LocalStyleEdit[] = [];
    const wantsFormal = profile.register === "formal";
    const wantsProfessional = profile.register === "professional";
    const expandsContractions =
      profile.contractions === "expand" ||
      wantsFormal ||
      (wantsProfessional && profile.concision === "strong");

    if (expandsContractions) {
      for (const [pattern, expansion] of CONTRACTION_RES) {
        for (const match of collectMatches(text, pattern)) {
          const word = text.slice(match.start, match.end);
          edits.push(
            makeEdit({
              ruleId: "style.register.contraction",
              category: "style",
              start: match.start,
              end: match.end,
              replacement: capitalizeLike(word, expansion),
              priority: 40,
              confidence: 0.95,
            }),
          );
        }
      }
    }

    if (wantsFormal || wantsProfessional) {
      for (const [pattern, replacement] of INFORMAL_REWRITES) {
        for (const match of collectMatches(text, pattern)) {
          const word = text.slice(match.start, match.end);
          edits.push(
            makeEdit({
              ruleId: "style.register.informal",
              category: "style",
              start: match.start,
              end: match.end,
              replacement: capitalizeLike(word, replacement),
              priority: 40,
              confidence: 0.95,
            }),
          );
        }
      }
    }
    return edits;
  },
};

export const STYLE_RULES: readonly LocalStyleRule[] = [concision, register];
