import {
  applyDictionaryCasing,
  applyFastStyleFormatting,
  capitalizeCalendarWords,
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
import {
  findProtectedSpans,
  INLINE_CODE_SOURCE,
} from "./protected-spans.utils";
import { sentenceSpans } from "./sentences.utils";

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
/** A checklist item, in either state. A checked item is an action too. */
const TASK_ITEM_RE = /^- \[[ xX]\]/u;
const isTaskItem = (line: string): boolean => TASK_ITEM_RE.test(line);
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

/** An inline code span, which a prose pass must leave alone the way it leaves a fence. */
const INLINE_CODE_RE = new RegExp(`(${INLINE_CODE_SOURCE})`, "gu");

/**
 * Run `transform` over the text between inline code spans and keep each span
 * byte for byte. The protected-span contract classifies both fences and inline
 * spans as code, so a casing pass has no business inside either.
 */
const mapOutsideInlineCode = (
  text: string,
  transform: (prose: string) => string,
): string => {
  const segments = text.split(INLINE_CODE_RE);
  if (segments.length === 1) return transform(text);
  return segments
    .map((segment, index) => (index % 2 === 1 ? segment : transform(segment)))
    .join("");
};

/**
 * The formatter splits sentences on punctuation and numbers the bullets it
 * finds, so a span holding a sentence boundary would be cut in half and leave
 * its backticks unbalanced. Mask each span as one word for the pass and put it
 * back afterwards, which keeps the boundary logic outside the span intact.
 */
const withMaskedInlineCode = (
  text: string,
  transform: (masked: string) => string,
): string => {
  const spans = Array.from(text.matchAll(INLINE_CODE_RE), (match) => match[0]);
  if (spans.length === 0) return transform(text);
  // A prefix the input does not already hold keeps a dictated "zzmask0zz" out
  // of the restore, which would otherwise swap in a span the speaker never
  // wrote and lose the word they did.
  let prefix = "zzmask";
  while (text.includes(prefix)) prefix = `${prefix}x`;
  let maskIndex = 0;
  const masked = text.replace(
    INLINE_CODE_RE,
    () => `${prefix}${maskIndex++}zz`,
  );
  return transform(masked).replace(
    new RegExp(`${prefix}(\\d+)zz`, "giu"),
    (mask, digits: string) => spans[Number(digits)] ?? mask,
  );
};

/**
 * Run a pass over the prose only, with the surrounding whitespace trimmed so
 * the join that rebuilds the text supplies one blank line around each fence.
 */
const mapProseOnly = (
  text: string,
  transform: (prose: string) => string,
): string =>
  mapAroundCodeFences(text, (segment) => {
    const prose = segment.trim();
    return prose ? mapOutsideInlineCode(prose, transform) : "";
  });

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

/**
 * One line per sentence, split on the same spans the correction pass uses, so
 * a title or a clock time does not open a paragraph. The generic splitter reads
 * a dot before a capital as a boundary, which turns "Dr. Smith arrived." into
 * two lines.
 */
const applyParagraphMode = (
  text: string,
  mode: LocalStyleProfile["paragraphs"],
  dictionaryTerms: readonly string[],
): string => {
  if (mode === "single") return collapseParagraphsOutsideCode(text);
  if (mode === "sentence") {
    return mapAroundCodeFences(text, (segment) => {
      const normalized = segment.replace(/\s+/gu, " ").trim();
      if (!normalized) return "";
      const spans = sentenceSpans(
        normalized,
        findProtectedSpans(normalized, dictionaryTerms),
      );
      return spans
        .map((span) => normalized.slice(span.start, span.end).trim())
        .filter(Boolean)
        .join("\n");
    });
  }
  return text;
};

const FENCE_LINE_RE = /^\s*```/u;
const FENCE_MARK_RE = /```/gu;

const applyListMarker = (
  text: string,
  marker: LocalStyleProfile["listMarker"],
): string => {
  let index = 0;
  let inFence = false;
  return text
    .split("\n")
    .map((line) => {
      // A fence holds code the speaker dictated exactly. A line in it that
      // starts like a list item is part of the snippet, not an item to convert.
      if (FENCE_LINE_RE.test(line)) {
        // A fence that opens and closes on one line carries two marks and
        // changes nothing, so the list after it still numbers.
        if (Array.from(line.matchAll(FENCE_MARK_RE)).length % 2 === 1) {
          inFence = !inFence;
        }
        return line;
      }
      if (inFence) return line;
      // A checkbox is an action item, not a numbered list entry, and the
      // counter restarts at each heading so the two sections number separately.
      if (isTaskItem(line)) {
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

type NoteItem = { text: string; isAction: boolean };

/**
 * The notes formatter sorts lines into notes and actions, so a fenced block has
 * to be one item: a line inside it that looks like a checkbox is part of the
 * snippet, and the blank lines inside it are layout the speaker dictated.
 */
const noteItems = (text: string): NoteItem[] => {
  const items: NoteItem[] = [];
  text.split(CODE_FENCE_RE).forEach((segment, segmentIndex) => {
    if (segmentIndex % 2 === 1) {
      items.push({ text: segment, isAction: false });
      return;
    }
    for (const line of segment.split("\n")) {
      const item = line.trim();
      if (!item) continue;
      items.push({ text: item, isAction: isTaskItem(item) });
    }
  });
  return items;
};

const applyNoteHeadings = (text: string): string => {
  // Each item is sorted on its own, so a note that follows an action stays a
  // note, and the order inside each section is the order it was dictated in.
  const items = noteItems(text);
  const notes = items.filter((item) => !item.isAction).map((item) => item.text);
  const actions = items
    .filter((item) => item.isAction)
    .map((item) => item.text);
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
          ? withMaskedInlineCode(segment, (masked) =>
              applyFastStyleFormatting(masked, FORMAT_TO_TONE[profile.format]),
            )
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
    formatted = applyParagraphMode(
      formatted,
      profile.paragraphs,
      dictionaryTerms,
    );
  }

  // A fence is code, so neither the calendar pass nor the dictionary may reach
  // inside it: changing the case of an identifier the speaker dictated breaks
  // the snippet.
  const withCalendar = mapProseOnly(formatted, (prose) =>
    capitalizeCalendarWordsOutsideProtected(prose, dictionaryTerms),
  );
  const withDictionary = mapProseOnly(withCalendar, (prose) =>
    applyDictionaryCasing(prose, dictionaryTerms),
  );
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
