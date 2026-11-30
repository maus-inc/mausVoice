/**
 * The on-device writing engine.
 *
 * The pipeline is one text through four layers:
 *
 * 1. Unicode normalization and sentence segmentation.
 * 2. Protected-span detection for URLs, code, identifiers, numbers and names.
 * 3. Rule evaluation into structured edits with source spans and priorities.
 * 4. Conflict resolution, application, and tone formatting.
 *
 * The formatter is the existing tone pipeline run with its legacy cleanup
 * disabled. This engine owns cleanup and correction, so a profile decides what
 * runs and the formatter decides how the result is shaped.
 */

import type { Nullable } from "@maus-inc/types";
import {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  EMAIL_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
  PROMPT_TONE_ID,
} from "../tone.utils";
import { normalizeSpokenForms } from "../inverse-text-normalization.utils";
import { applyFastStyle } from "../fast-style.utils";
import {
  localStyleProfileForTone,
  resolveLocalStyleProfile,
} from "./local-style.profiles";
import {
  findProtectedSpans,
  overlapsProtectedSpan,
  unprotectedSegments,
} from "./local-style.protection";
import { splitSentenceSpans } from "./local-style.segmentation";
import { LANGUAGE_RULES, SPEECH_RULES, STYLE_RULES } from "./rules";
import type {
  LocalStyleEdit,
  LocalStyleEditRejection,
  LocalStyleFormat,
  LocalStyleProfile,
  LocalStyleReport,
  LocalStyleRequest,
  LocalStyleResult,
  LocalStyleRule,
  ProtectedSpan,
  RejectedLocalStyleEdit,
} from "./local-style.types";

const RULES: readonly LocalStyleRule[] = [
  ...LANGUAGE_RULES,
  ...SPEECH_RULES,
  ...STYLE_RULES,
];

const LOCAL_STYLE_TONE_IDS: ReadonlySet<string> = new Set([
  "local-standard",
  "local-clean",
  "local-casual",
  "local-professional",
  "local-custom",
]);

const FORMAT_TONE: Readonly<Record<LocalStyleFormat, string>> = {
  prose: POLISHED_TONE_ID,
  email: EMAIL_TONE_ID,
  chat: CHAT_TONE_ID,
  bullets: BULLETS_TONE_ID,
  numbered: BULLETS_TONE_ID,
  notes: NOTES_TONE_ID,
  prompt: PROMPT_TONE_ID,
};

const CONFIDENCE_FLOOR: Readonly<
  Record<LocalStyleProfile["strictness"], number>
> = {
  conservative: 0.75,
  balanced: 0.6,
};

export const isLocalStyleTone = (toneId: Nullable<string>): boolean =>
  toneId !== null && LOCAL_STYLE_TONE_IDS.has(toneId);

export const canApplyLocalStyle = (toneId: Nullable<string>): boolean =>
  localStyleProfileForTone(toneId) !== null;

const normalizeText = (text: string): string =>
  text.normalize("NFC").replace(/\r\n?/g, "\n");

const reject = (
  edit: LocalStyleEdit,
  reason: LocalStyleEditRejection,
): RejectedLocalStyleEdit => ({ edit, reason });

const validateEdit = (
  text: string,
  edit: LocalStyleEdit,
  protectedSpans: readonly ProtectedSpan[],
  floor: number,
): LocalStyleEditRejection | null => {
  if (edit.start < 0 || edit.end > text.length || edit.start > edit.end) {
    return "out-of-range";
  }
  if (edit.confidence < floor) return "low-confidence";
  if (
    edit.start !== edit.end &&
    text.slice(edit.start, edit.end) === edit.replacement
  ) {
    return "no-op";
  }
  if (overlapsProtectedSpan(protectedSpans, edit.start, edit.end)) {
    return "protected-span";
  }
  return null;
};

const overlaps = (left: LocalStyleEdit, right: LocalStyleEdit): boolean => {
  if (left.start === left.end || right.start === right.end) {
    const point = left.start === left.end ? left.start : right.start;
    return point >= right.start && point <= right.end;
  }
  return left.start < right.end && left.end > right.start;
};

const resolveEdits = (
  edits: LocalStyleEdit[],
): { accepted: LocalStyleEdit[]; rejected: RejectedLocalStyleEdit[] } => {
  const sorted = [...edits].sort(
    (left, right) =>
      right.priority - left.priority ||
      right.end - right.start - (left.end - left.start) ||
      left.start - right.start,
  );
  const accepted: LocalStyleEdit[] = [];
  const rejected: RejectedLocalStyleEdit[] = [];
  for (const edit of sorted) {
    if (accepted.some((other) => overlaps(edit, other))) {
      rejected.push(reject(edit, "overlap"));
      continue;
    }
    accepted.push(edit);
  }
  accepted.sort((left, right) => left.start - right.start);
  return { accepted, rejected };
};

const applyEdits = (text: string, edits: LocalStyleEdit[]): string => {
  let output = text;
  const descending = [...edits].sort(
    (left, right) => right.start - left.start || right.end - left.end,
  );
  for (const edit of descending) {
    output = `${output.slice(0, edit.start)}${edit.replacement}${output.slice(edit.end)}`;
  }
  return output;
};

const applyWrittenForms = (
  text: string,
  dictionaryTerms: readonly string[] | undefined,
): string => {
  const segments = unprotectedSegments(
    text,
    findProtectedSpans(text, dictionaryTerms),
  );
  let output = "";
  let cursor = 0;
  for (const segment of segments) {
    output += text.slice(cursor, segment.start);
    output += normalizeSpokenForms(text.slice(segment.start, segment.end));
    cursor = segment.end;
  }
  return output + text.slice(cursor);
};

const TERMINAL_PUNCTUATION: Readonly<Record<string, string>> = {
  "question mark": "?",
  "exclamation mark": "!",
  "exclamation point": "!",
  period: ".",
  "full stop": ".",
  ellipsis: "\u2026",
};

const applySpokenLayout = (text: string): string => {
  let output = text
    .replace(
      /([.!?,:;])\s*(?:new paragraph)\s*(?=[A-Z]|$)/giu,
      (_match, lead: string) => `${lead}\n\n`,
    )
    .replace(
      /([.!?,:;])\s*(?:new line|line break)\s*(?=[A-Z]|$)/giu,
      (_match, lead: string) => `${lead}\n`,
    );
  output = output.replace(
    /[ \t]+\b(question mark|exclamation mark|exclamation point|period|full stop|ellipsis)\b[ \t]*[.!?]?[ \t]*(?=\n|$)/giu,
    (_match, command: string) =>
      TERMINAL_PUNCTUATION[command.toLowerCase()] ?? "",
  );
  return output
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

const numberBullets = (text: string): string =>
  text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line, index) => `${index + 1}. ${line.replace(/^[-*]\s*/, "")}`)
    .join("\n");

const STRUCTURAL_FORMATS: ReadonlySet<LocalStyleFormat> = new Set([
  "bullets",
  "numbered",
  "notes",
]);

const LINE_MARKER_RE = /^(?:[-*]|\d+\.)\s+/;
const NOTES_LINE_RE = /^(?:- \[ \] |- )/;

const isAlreadyFormatted = (
  text: string,
  format: LocalStyleFormat,
): boolean => {
  if (!STRUCTURAL_FORMATS.has(format)) return false;
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  if (format === "notes") {
    return lines.every((line) => NOTES_LINE_RE.test(line));
  }
  return lines.every((line) => LINE_MARKER_RE.test(line));
};

const formatOutput = (
  corrected: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[] | undefined,
): string => {
  if (isAlreadyFormatted(corrected, profile.format)) return corrected;
  const toneId = FORMAT_TONE[profile.format];
  const formatted = applyFastStyle(corrected, toneId, {
    dictionaryTerms,
    skipCleanup: true,
  });
  const shaped =
    profile.paragraphs === "keep" &&
    (profile.format === "prose" ||
      profile.format === "chat" ||
      profile.format === "prompt")
      ? formatted.replace(/\n{2,}/g, " ")
      : formatted;
  return profile.format === "numbered" ? numberBullets(shaped) : shaped;
};

const containsAllProtectedSpans = (
  output: string,
  spans: readonly ProtectedSpan[],
  source: string,
): boolean => {
  const lowerOutput = output.toLowerCase();
  return spans.every((span) => {
    const value = source.slice(span.start, span.end);
    if (span.kind === "dictionary") {
      return lowerOutput.includes(value.toLowerCase());
    }
    return output.includes(value);
  });
};

const runEditPass = (
  text: string,
  profile: LocalStyleProfile,
  dictionaryTerms: readonly string[] | undefined,
): {
  text: string;
  accepted: LocalStyleEdit[];
  rejected: RejectedLocalStyleEdit[];
} => {
  const protectedSpans = findProtectedSpans(text, dictionaryTerms);
  const sentences = splitSentenceSpans(text);
  const floor = CONFIDENCE_FLOOR[profile.strictness];
  const context = { text, profile, sentences, protectedSpans };
  const candidates: LocalStyleEdit[] = [];
  const rejected: RejectedLocalStyleEdit[] = [];
  for (const rule of RULES) {
    if (!rule.isEnabled(profile)) continue;
    for (const edit of rule.find(context)) {
      const reason = validateEdit(text, edit, protectedSpans, floor);
      if (reason) rejected.push(reject(edit, reason));
      else candidates.push(edit);
    }
  }
  const resolved = resolveEdits(candidates);
  return {
    text: applyEdits(text, resolved.accepted),
    accepted: resolved.accepted,
    rejected: [...rejected, ...resolved.rejected],
  };
};

const hasContent = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

export const applyLocalStyle = ({
  text,
  toneId,
  profile: overrideProfile,
  dictionaryTerms,
}: LocalStyleRequest): LocalStyleResult => {
  const normalized = normalizeText(text);
  const profile =
    overrideProfile ??
    localStyleProfileForTone(toneId) ??
    resolveLocalStyleProfile(null);
  const emptyReport: LocalStyleReport = {
    profileId: profile.id,
    applied: [],
    rejected: [],
    passes: [],
    protectedSpanCount: 0,
    formattingSkipped: false,
    didRemoveAllContent: false,
  };
  if (!normalized.trim()) return { text: normalized, report: emptyReport };

  const protectedSpans = findProtectedSpans(normalized, dictionaryTerms);
  const firstPass = runEditPass(normalized, profile, dictionaryTerms);
  // A correction can create the shape another rule matches: "teh the" becomes
  // "the the" after the typo pass. One bounded second pass settles those without
  // risking a rewrite loop.
  const secondPass = runEditPass(firstPass.text, profile, dictionaryTerms);
  const corrected = secondPass.text;
  const withWrittenForms = applyWrittenForms(corrected, dictionaryTerms);
  const withLayout = applySpokenLayout(withWrittenForms);
  const passes = [
    "segmentation",
    "edit-pass",
    "edit-pass",
    "written-forms",
    "spoken-layout",
  ];

  if (hasContent(normalized) && !hasContent(withLayout)) {
    return {
      text: normalized,
      report: {
        ...emptyReport,
        rejected: [...firstPass.rejected, ...secondPass.rejected],
        passes,
        protectedSpanCount: protectedSpans.length,
        didRemoveAllContent: true,
      },
    };
  }

  const formatted = formatOutput(withLayout, profile, dictionaryTerms);
  const formattingSkipped = !containsAllProtectedSpans(
    formatted,
    protectedSpans,
    normalized,
  );
  return {
    text: formattingSkipped ? withLayout : formatted,
    report: {
      profileId: profile.id,
      applied: [...firstPass.accepted, ...secondPass.accepted],
      rejected: [...firstPass.rejected, ...secondPass.rejected],
      passes: formattingSkipped
        ? [...passes, "format-skipped"]
        : [...passes, "format"],
      protectedSpanCount: protectedSpans.length,
      formattingSkipped,
      didRemoveAllContent: false,
    },
  };
};
