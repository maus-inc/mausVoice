import {
  applyDictionaryCasing,
  applyFastStyleFormatting,
  capitalizeCalendarWords,
  splitIntoSentences,
} from "../fast-style.utils";
import {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  EMAIL_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
  PROMPT_TONE_ID,
} from "../tone.utils";
import { runLocalCorrections } from "./corrections.utils";
import type {
  LocalStyleFormat,
  LocalStyleProfile,
  LocalStyleProfilesConfig,
} from "./local-style.types";
import {
  emptyLocalStyleProfilesConfig,
  resolveLocalStyleProfileForTone,
} from "./profiles.utils";
import { findProtectedSpans } from "./protected-spans.utils";

const capitalizeCalendarWordsOutsideProtected = (
  text: string,
  dictionaryTerms: readonly string[],
): string => {
  const spans = findProtectedSpans(text, dictionaryTerms);
  if (spans.length === 0) return capitalizeCalendarWords(text);
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    out += capitalizeCalendarWords(text.slice(cursor, span.start));
    out += text.slice(span.start, span.end);
    cursor = span.end;
  }
  return out + capitalizeCalendarWords(text.slice(cursor));
};

const FORMAT_TO_TONE: Readonly<Record<LocalStyleFormat, string>> = {
  prose: POLISHED_TONE_ID,
  email: EMAIL_TONE_ID,
  chat: CHAT_TONE_ID,
  prompt: PROMPT_TONE_ID,
  bullets: BULLETS_TONE_ID,
  notes: NOTES_TONE_ID,
};

export type LocalStyleOptions = {
  dictionaryTerms?: readonly string[];
  /**
   * The dictation language. The punctuation cues are English-only, so a
   * non-English dictation skips that pass instead of having English sentence
   * boundaries written into it.
   */
  language?: string;
};

export type LocalStyleResult = {
  text: string;
  /** Rule ids that changed the text, in the order they first fired. */
  ruleIds: readonly string[];
};

const LIST_LINE_RE = /^(?:[-*•]|\d+\.)\s+/u;
const NOTE_HEADING_RE = /^(?:Notes|Actions)$/u;

const bodyLines = (text: string, skipHeadings: boolean): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !skipHeadings || !NOTE_HEADING_RE.test(line));

/**
 * Whether the text is already a list. A second run must not re-bullet a list,
 * because the sentence splitter reads "1. Buy milk" as prose and would fold
 * every item into one. Preserving a list is also the correct behaviour for a
 * speaker who dictated one. Notes also carry `Notes` and `Actions` headings, so
 * those lines are not list items to be re-bulleted.
 */
const isAlreadyStructuredList = (
  text: string,
  skipHeadings = false,
): boolean => {
  const lines = bodyLines(text, skipHeadings);
  return lines.length > 0 && lines.every((line) => LIST_LINE_RE.test(line));
};

/** Notes carry `Notes` and `Actions` lines, and a second pass must not add them twice. */
const hasNoteHeadings = (text: string): boolean =>
  text.split("\n").some((line) => NOTE_HEADING_RE.test(line.trim()));

/** A fenced block, which every pass the engine runs over prose must keep whole. */
const CODE_FENCE_RE = /(```[\s\S]*?```)/u;

/**
 * Run `transform` over the prose around each fenced block and keep the block
 * byte for byte. A formatter that folds a snippet's line breaks, or a boundary
 * pass that appends a stop after it, corrupts text the speaker dictated exactly.
 */
const mapAroundCodeFences = (
  text: string,
  transform: (segment: string) => string,
): string => {
  const segments = text.split(CODE_FENCE_RE);
  if (segments.length === 1) return transform(text);
  return segments
    .map((segment, index) => (index % 2 === 1 ? segment : transform(segment)))
    .filter((segment) => segment.length > 0)
    .join("\n\n");
};

const collapseParagraph = (text: string): string =>
  text
    .replace(/\n{2,}/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

/** Collapse the paragraphs outside the fenced blocks, which keep their shape. */
const collapseParagraphsOutsideCode = (text: string): string => {
  const segments = text.split(CODE_FENCE_RE);
  if (segments.length === 1) return collapseParagraph(text);
  return segments
    .map((segment, index) =>
      index % 2 === 1 ? segment : collapseParagraph(segment),
    )
    .filter((segment) => segment.length > 0)
    .join("\n\n");
};

const applyParagraphMode = (
  text: string,
  mode: LocalStyleProfile["paragraphs"],
): string => {
  if (mode === "single") return collapseParagraphsOutsideCode(text);
  if (mode === "sentence") {
    return mapAroundCodeFences(text, (segment) =>
      segment.trim() ? splitIntoSentences(segment).join("\n") : "",
    );
  }
  return text;
};

const applyListMarker = (
  text: string,
  marker: LocalStyleProfile["listMarker"],
): string => {
  let index = 0;
  return text
    .split("\n")
    .map((line) => {
      // A checkbox is an action item, not a numbered list entry, and the
      // counter restarts at each heading so the two sections number separately.
      if (line.startsWith("- [ ]")) {
        index = 0;
        return line;
      }
      const item = LIST_LINE_RE.exec(line);
      if (!item) return line;
      const body = line.slice(item[0].length);
      if (marker !== "numbered") return `- ${body}`;
      // A list that already carries numbers counts too, so a mixed list keeps
      // one sequence instead of repeating "1.".
      index += 1;
      return `${index}. ${body}`;
    })
    .join("\n");
};

const applyNoteHeadings = (text: string): string => {
  // Each item is sorted on its own, so a note that follows an action stays a
  // note, and the order inside each section is the order it was dictated in.
  const lines = text.split("\n").filter(Boolean);
  const actions = lines.filter((line) => line.startsWith("- [ ]"));
  const notes = lines.filter((line) => !line.startsWith("- [ ]"));
  const parts: string[] = [];
  if (notes.length > 0) parts.push(`Notes\n${notes.join("\n")}`);
  if (actions.length > 0) parts.push(`Actions\n${actions.join("\n")}`);
  return parts.join("\n\n");
};

/**
 * Apply a profile to one dictation.
 *
 * The correction layer runs first, honouring every category switch, and the
 * tone's formatting runs second on the cleaned text. Formatting never cleans
 * again, so a profile that switched a category off does not get it back.
 */
export const applyLocalStyle = (
  raw: string,
  profile: LocalStyleProfile,
  options: LocalStyleOptions = {},
): LocalStyleResult => {
  const trimmed = raw.trim();
  if (!trimmed) return { text: trimmed, ruleIds: [] };

  const dictionaryTerms = options.dictionaryTerms ?? [];
  const corrections: string[] = [];
  const corrected = mapAroundCodeFences(trimmed, (segment) => {
    if (!segment.trim()) return "";
    const result = runLocalCorrections(segment, profile, dictionaryTerms, {
      language: options.language,
    });
    corrections.push(...result.ruleIds);
    return result.text;
  });
  const ruleIds = [...new Set(corrections)];
  if (!corrected.trim()) return { text: corrected, ruleIds };

  const structured = profile.format === "bullets" || profile.format === "notes";
  const noteHeadings = profile.format === "notes" && profile.headings;
  const alreadyStructured =
    structured && isAlreadyStructuredList(corrected, noteHeadings);
  let formatted = alreadyStructured
    ? corrected
    : mapAroundCodeFences(corrected, (segment) =>
        segment.trim()
          ? applyFastStyleFormatting(segment, FORMAT_TO_TONE[profile.format])
          : "",
      );

  if (profile.format === "bullets") {
    formatted = applyListMarker(formatted, profile.listMarker);
  } else if (profile.format === "notes") {
    // A dictation that is all actions is still a list, so the heading check is
    // about the headings themselves rather than about the list shape.
    if (noteHeadings && !hasNoteHeadings(formatted)) {
      formatted = applyNoteHeadings(formatted);
    }
    formatted = applyListMarker(formatted, profile.listMarker);
  } else if (profile.format === "prose") {
    formatted = applyParagraphMode(formatted, profile.paragraphs);
  }

  const withCalendar = capitalizeCalendarWordsOutsideProtected(
    formatted,
    dictionaryTerms,
  );
  const withDictionary = applyDictionaryCasing(withCalendar, dictionaryTerms);
  return { text: withDictionary, ruleIds };
};

/**
 * The local result for a tone, or null when the tone has no deterministic
 * local implementation. Null is the honest answer for a custom prompt, and the
 * caller must report it rather than substituting another profile.
 */
export const applyLocalStyleToTone = (
  raw: string,
  toneId: string | null,
  config: LocalStyleProfilesConfig | undefined,
  options: LocalStyleOptions = {},
  customProfileId?: string | null,
): LocalStyleResult | null => {
  const profile = resolveLocalStyleProfileForTone(
    toneId,
    config ?? emptyLocalStyleProfilesConfig(),
    customProfileId,
  );
  if (!profile) return null;
  return applyLocalStyle(raw, profile, options);
};
