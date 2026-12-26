import {
  applyDictionaryCasing,
  applyFastStyleFormatting,
  capitalizeCalendarWords,
  isDecisionSentence,
} from "../fast-style.utils";
import {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  EMAIL_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
  PROMPT_TONE_ID,
} from "../tone.utils";
import {
  runLocalCorrections,
  runLocalCorrectionsAsync,
  type LocalCorrectionsAsyncOptions,
} from "./corrections.utils";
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
  dictionaryTermSpans,
  findProtectedSpans,
  INLINE_CODE_SOURCE,
  withMaskedInlineCode,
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
/** A checklist item under any list marker, in either state. */
const TASK_ITEM_RE = /^(?:[-*•]|\d+\.)\s+\[[ xX]\](?:\s|$)/u;
const isTaskItem = (line: string): boolean => TASK_ITEM_RE.test(line);
const NOTE_HEADING_RE = /^(?:Notes|Decisions|Actions)$/u;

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
  const inInlineCode = inlineCodeLines(text);
  const lines = text
    .split("\n")
    .map((line, index) => ({
      line: line.trim(),
      inInlineCode: inInlineCode[index] === true,
    }))
    .filter((entry) => entry.line.length > 0)
    .filter((entry) => !skipHeadings || !NOTE_HEADING_RE.test(entry.line));
  // A continuation line inside a multiline inline span belongs to the previous
  // item, so it must not make an existing list look like prose and be re-bulleted.
  return (
    lines.length > 0 &&
    lines.every((entry) => entry.inInlineCode || LIST_LINE_RE.test(entry.line))
  );
};

/** Notes carry `Notes` and `Actions` lines, and a second pass must not add them twice. */
const hasNoteHeadings = (text: string): boolean => {
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  const inInlineCode = inlineCodeLines(text);
  return lines.some(
    (line, index) =>
      !fenced[index] &&
      !inInlineCode[index] &&
      NOTE_HEADING_RE.test(line.trim()),
  );
};

type FenceScan = {
  /** Alternating prose and fence segments, so an odd index is always a fence. */
  segments: string[];
  /** One entry per line of the input: whether the line belongs to a fence. */
  fenced: boolean[];
};

/**
 * Split the text into prose and fenced segments and mark every fenced line.
 *
 * A run of three or more backticks opens a fence wherever it sits, because a
 * dictated marker arrives mid-line ("here is the fix ```"). A run closes the
 * fence when it is at least as long as the opener, per CommonMark, and either
 * sits on the opening line or starts its own line and carries nothing after it. A run embedded in a code
 * line is content: in `let x = ```;` the backticks are part of the snippet, and
 * reading them as a close left the rest of the block to the prose passes. An
 * unclosed run is prose, as it always was.
 */
/** The block a fence run opened, and whether its opener sat mid-line. */
type OpenFence = { length: number; line: number; dictated: boolean } | null;

/**
 * Whether a run closes the open block.
 *
 * A run closes when it is at least as long as the opener and either sits on the
 * opening line or starts its own line. After that the opener decides: a block
 * whose opener sat alone on its line was dictated as a document, so its closer
 * follows CommonMark and carries nothing but spaces or tabs after the marker. A
 * dictated opener arrives mid-line ("here is the fix ```") and the speaker
 * keeps talking after the closing marker, so that text still closes it.
 */
const closesFence = (
  open: Exclude<OpenFence, null>,
  line: string,
  index: number,
  length: number,
  lineIndex: number,
): boolean => {
  if (length < open.length) return false;
  if (lineIndex === open.line) return true;
  if (line.slice(0, index).trim() !== "") return false;
  return open.dictated || line.slice(index + length).trim() === "";
};

const scanFences = (text: string): FenceScan => {
  const segments: string[] = [];
  const fenced: boolean[] = [];
  const lines = text.split("\n");
  let cursor = 0;
  let open: OpenFence = null;
  // The line the open fence started on. Tracked beside `open` because the
  // `forEach` below assigns it inside a callback, and TypeScript narrows
  // `open` to `null` at the end of the loop.
  let openLine = -1;
  let lineStart = 0;
  lines.forEach((line, lineIndex) => {
    let belongs = open !== null;
    for (const run of line.matchAll(/`{3,}/gu)) {
      const index = run.index ?? 0;
      const length = run[0].length;
      if (open === null) {
        open = {
          length,
          line: lineIndex,
          dictated: line.slice(0, index).trim() !== "",
        };
        belongs = true;
        openLine = lineIndex;
        segments.push(text.slice(cursor, lineStart + index));
        cursor = lineStart + index;
        continue;
      }
      if (!closesFence(open, line, index, length, lineIndex)) continue;
      segments.push(text.slice(cursor, lineStart + index + length));
      cursor = lineStart + index + length;
      open = null;
      belongs = true;
    }
    fenced.push(belongs);
    lineStart += line.length + 1;
  });
  if (open !== null) {
    // An opener that never closes is not a fence: the tail joins the prose
    // segment and is formatted with it, so no line may be reported as fenced.
    // Reporting one hid those lines from the list and notes passes while the
    // prose pass rewrote them.
    for (let index = openLine; index < fenced.length; index += 1) {
      fenced[index] = false;
    }
    segments.push(`${segments.pop() ?? ""}${text.slice(cursor)}`);
    return { segments, fenced };
  }
  segments.push(text.slice(cursor));
  return { segments, fenced };
};

const splitCodeFences = (text: string): string[] => scanFences(text).segments;

/**
 * Run `transform` over the prose around each fenced block and keep the block
 * byte for byte. A formatter that folds a snippet's line breaks, or a boundary
 * pass that appends a stop after it, corrupts text the speaker dictated exactly.
 */
const mapAroundCodeFences = (
  text: string,
  transform: (segment: string) => string,
): string => {
  const segments = splitCodeFences(text);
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
  if (mode === "auto") return text;
  // An inline span is code: neither the whitespace collapse nor the sentence
  // split may reach inside it, and the spans are masked so a newline inside one
  // is not read as a paragraph boundary.
  return mapAroundCodeFences(text, (segment) => {
    if (!segment.trim()) return "";
    if (mode === "single") {
      return mapOutsideInlineCode(segment, (prose) =>
        prose.replace(/\s+/gu, " "),
      ).trim();
    }
    return withMaskedInlineCode(segment, (masked) => {
      const normalized = masked.replace(/\s+/gu, " ").trim();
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
  });
};

/**
 * Which lines belong to a fenced block, opener and closer included. A line
 * carries as many runs as it holds, so a fence that opens and closes on one
 * line closes again, and a closer after code on the same line clears the block.
 */
const fencedLines = (lines: readonly string[]): boolean[] =>
  scanFences(lines.join("\n")).fenced;

/**
 * Inline spans outside every fenced block. A fence's backticks pair with each
 * other and with a later prose backtick, which would read the lines between
 * them as one snippet, so the fenced lines are blanked first and the offsets
 * stay those of the original text.
 */
const inlineSpansOutsideFences = (
  lines: readonly string[],
  fenced: readonly boolean[],
): { start: number; end: number }[] => {
  const masked = lines
    .map((line, index) => (fenced[index] ? " ".repeat(line.length) : line))
    .join("\n");
  return Array.from(masked.matchAll(INLINE_CODE_RE), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
};

/**
 * Which lines begin inside an inline code span. A span may run over a line
 * break, so a line that starts inside one is the middle of a snippet, not a
 * list item, however much it looks like one. The spans arrive in order, so a
 * cursor advances with the line start instead of rescanning them per line.
 */
const inlineCodeLines = (text: string): boolean[] => {
  const lines = text.split("\n");
  const spans = inlineSpansOutsideFences(lines, fencedLines(lines));
  let lineStart = 0;
  let cursor = 0;
  return lines.map((line) => {
    while (cursor < spans.length && spans[cursor].end <= lineStart) cursor += 1;
    const inside = cursor < spans.length && spans[cursor].start <= lineStart;
    lineStart += line.length + 1;
    return inside;
  });
};

const applyListMarker = (
  text: string,
  marker: LocalStyleProfile["listMarker"],
): string => {
  let index = 0;
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  const inInlineCode = inlineCodeLines(text);
  return lines
    .map((line, lineIndex) => {
      // A fence holds code the speaker dictated exactly. A line in it that
      // starts like a list item is part of the snippet, not an item to convert.
      if (fenced[lineIndex] || inInlineCode[lineIndex]) return line;
      // The counter restarts at each heading, so the two sections number
      // separately. A checkbox is an action item that neither resets the count
      // nor consumes a number.
      if (NOTE_HEADING_RE.test(line.trim())) {
        index = 0;
        return line;
      }
      if (isTaskItem(line)) return line;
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

type NoteItemKind = "note" | "decision" | "action";
type NoteItem = { text: string; kind: NoteItemKind };

const isDecisionItem = (line: string): boolean =>
  isDecisionSentence(line.replace(LIST_LINE_RE, "").trim());

/**
 * The notes formatter sorts lines into notes and actions, so a fenced block has
 * to be one item: a line inside it that looks like a checkbox is part of the
 * snippet, and the blank lines inside it are layout the speaker dictated.
 */
const noteItems = (text: string): NoteItem[] => {
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  const inInlineCode = inlineCodeLines(text);
  // A line whose successor starts inside an inline span ends inside it, so the
  // whitespace before its newline belongs to the speaker's code.
  const endsInInlineCode = lines.map(
    (_, index) => inInlineCode[index + 1] === true,
  );
  const items: NoteItem[] = [];
  let fence: string[] = [];
  const flushFence = (): void => {
    if (fence.length > 0) items.push({ text: fence.join("\n"), kind: "note" });
    fence = [];
  };
  lines.forEach((line, lineIndex) => {
    if (fenced[lineIndex]) {
      fence.push(line);
      return;
    }
    flushFence();
    const item = endsInInlineCode[lineIndex] ? line.trimStart() : line.trim();
    if (!item) return;
    // A line that opens inside an inline span is the speaker's code, so a
    // checkbox in it is part of the snippet rather than an item to sort. The
    // span can continue from the line before, and a snippet split across
    // sections would corrupt it, so the line stays with its opening item.
    const previous = items.at(-1);
    if (inInlineCode[lineIndex] && previous) {
      // The line is inside the speaker's code span, where indentation and the
      // two spaces that mark a line break are content. Only the prose around
      // the span is trimmed.
      previous.text = `${previous.text}\n${line}`;
      return;
    }
    const isAction = !inInlineCode[lineIndex] && isTaskItem(item);
    const isDecision = !inInlineCode[lineIndex] && isDecisionItem(item);
    items.push({ text: item, kind: noteKind(isAction, isDecision) });
  });
  flushFence();
  return items;
};

const noteKind = (isAction: boolean, isDecision: boolean): NoteItemKind => {
  if (isAction) return "action";
  if (isDecision) return "decision";
  return "note";
};

const applyNoteHeadings = (text: string, withHeadings: boolean): string => {
  // Each item is sorted on its own, so a note that follows an action stays a
  // note, and the order inside each section is the order it was dictated in.
  const items = noteItems(text);
  const ofKind = (kind: NoteItemKind): string[] =>
    items.filter((item) => item.kind === kind).map((item) => item.text);
  const notes = ofKind("note");
  const decisions = ofKind("decision");
  const actions = ofKind("action");
  const parts: string[] = [];
  const section = (heading: string, lines: string[]): void => {
    if (lines.length === 0) return;
    parts.push(
      withHeadings ? `${heading}\n${lines.join("\n")}` : lines.join("\n"),
    );
  };
  section("Notes", notes);
  section("Decisions", decisions);
  section("Actions", actions);
  return parts.join("\n\n");
};

/** The formatting half of the pipeline, shared by the sync and async runs. */
const formatCorrectedText = (
  corrected: string,
  profile: LocalStyleProfile,
  options: LocalStyleOptions,
  ruleIds: string[],
): LocalStyleResult => {
  const dictionaryTerms = options.dictionaryTerms ?? [];
  const structured = profile.format === "bullets" || profile.format === "notes";
  const noteHeadings = profile.format === "notes" && profile.headings;
  const alreadyStructured =
    structured && isAlreadyStructuredList(corrected, noteHeadings);
  let formatted = alreadyStructured
    ? corrected
    : mapAroundCodeFences(corrected, (segment) => {
        if (!segment.trim()) return "";
        // The structured check above sees the whole dictation, so one fenced
        // block anywhere makes it false. A segment that is already a list on
        // its own must still keep its items instead of folding into one.
        if (structured && isAlreadyStructuredList(segment, noteHeadings)) {
          return segment.trim();
        }
        return withMaskedInlineCode(segment, (masked, maskedSpans) =>
          applyFastStyleFormatting(masked, FORMAT_TO_TONE[profile.format], [
            ...maskedSpans,
            // A term the speaker added is never rewritten, and the Prompt style
            // deletes request openers, so the formatter has to know where the
            // terms are. The cuts also stop landing inside one.
            ...dictionaryTermSpans(masked, dictionaryTerms),
          ]),
        );
      });

  if (profile.format === "bullets") {
    formatted = applyListMarker(formatted, profile.listMarker);
  } else if (profile.format === "notes") {
    // A dictation that is all actions is still a list, so the heading check is
    // about the headings themselves rather than about the list shape.
    if (!hasNoteHeadings(formatted)) {
      formatted = applyNoteHeadings(formatted, noteHeadings);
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
  //
  // Both passes run with the punctuation switch off. That switch is described
  // as "Sentence starts, standalone I, spacing and question marks", and a
  // weekday is a proper noun rather than a sentence-boundary decision: nobody
  // dictates "monday" meaning it lowercase. The dictionary is the speaker's own
  // list, so it is outside the switch for the same reason.
  const withCalendar = mapProseOnly(formatted, (prose) =>
    capitalizeCalendarWordsOutsideProtected(prose, dictionaryTerms),
  );
  const withDictionary = mapProseOnly(withCalendar, (prose) =>
    applyDictionaryCasing(prose, dictionaryTerms),
  );
  if (withCalendar !== formatted) ruleIds.push("casing.calendar");
  if (withDictionary !== withCalendar) ruleIds.push("casing.dictionary");
  return { text: withDictionary, ruleIds };
};

/** The shared tail of the sync and async entry points. */
const finishLocalStyle = (
  corrected: string,
  profile: LocalStyleProfile,
  options: LocalStyleOptions,
  corrections: readonly string[],
): LocalStyleResult => {
  const ruleIds = [...new Set(corrections)];
  if (!corrected.trim()) return { text: corrected, ruleIds };
  return formatCorrectedText(corrected, profile, options, ruleIds);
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
    try {
      const result = runLocalCorrections(segment, profile, dictionaryTerms, {
        language: options.language,
      });
      corrections.push(...result.ruleIds);
      return result.text;
    } catch {
      return segment;
    }
  });
  return finishLocalStyle(corrected, profile, options, corrections);
};

/** The async counterpart of `mapAroundCodeFences`, for the yielding run. */
const mapAroundCodeFencesAsync = async (
  text: string,
  transform: (segment: string) => Promise<string>,
): Promise<string> => {
  const segments = splitCodeFences(text);
  if (segments.length === 1) return transform(text);
  const out: string[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    out.push(index % 2 === 1 ? segment : await transform(segment));
  }
  return out.filter((segment) => segment.length > 0).join("\n\n");
};

/**
 * Apply a profile without holding the renderer for the whole dictation.
 *
 * The work is identical to `applyLocalStyle`. The difference is that the
 * correction pass splits a long dictation into small chunks and yields to the
 * event loop between them, so input beyond the short path cannot block a
 * frame. A typical dictation is one chunk and takes the same synchronous path.
 */
export const applyLocalStyleAsync = async (
  raw: string,
  profile: LocalStyleProfile,
  options: LocalStyleOptions = {},
  asyncOptions: LocalCorrectionsAsyncOptions = {},
): Promise<LocalStyleResult> => {
  const trimmed = raw.trim();
  if (!trimmed) return { text: trimmed, ruleIds: [] };

  const dictionaryTerms = options.dictionaryTerms ?? [];
  const corrections: string[] = [];
  const corrected = await mapAroundCodeFencesAsync(trimmed, async (segment) => {
    if (!segment.trim()) return "";
    try {
      const result = await runLocalCorrectionsAsync(
        segment,
        profile,
        dictionaryTerms,
        { language: options.language },
        asyncOptions,
      );
      corrections.push(...result.ruleIds);
      return result.text;
    } catch {
      return segment;
    }
  });
  return finishLocalStyle(corrected, profile, options, corrections);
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
/** The async counterpart of `applyLocalStyleToTone`. */
export const applyLocalStyleToToneAsync = async (
  raw: string,
  toneId: string | null,
  config: LocalStyleProfilesConfig | undefined,
  options: LocalStyleOptions = {},
  customProfileId?: string | null,
  asyncOptions: LocalCorrectionsAsyncOptions = {},
): Promise<LocalStyleResult | null> => {
  const profile = resolveLocalStyleProfileForTone(
    toneId,
    config ?? emptyLocalStyleProfilesConfig(),
    customProfileId,
  );
  if (!profile) return null;
  return applyLocalStyleAsync(raw, profile, options, asyncOptions);
};
