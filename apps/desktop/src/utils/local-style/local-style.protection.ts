/**
 * Spans the local engine may not rewrite.
 *
 * A correction inside a URL, an email address, a file path, code, an identifier
 * or a number corrupts something that has one correct spelling. The same is
 * true for an acronym, a quoted passage and a word from the user's dictionary.
 * Rules propose edits against the whole text, and this layer refuses any edit
 * that touches a protected span, so the protection is one decision rather than
 * a check every rule has to remember.
 */

import type { ProtectedSpan, ProtectedSpanKind } from "./local-style.types";

type SpanPattern = {
  kind: ProtectedSpanKind;
  pattern: RegExp;
};

const DOMAIN_TLDS =
  "com|org|net|io|ai|co|dev|app|edu|gov|uk|de|fr|es|it|nl|se|no|jp|cn|au|ca|me|xyz|sh|so|gg|tv";

/**
 * Order is irrelevant because overlapping spans are merged afterwards.
 * Every pattern is global and stateless between calls; each call creates its
 * own instance through `scanPattern`.
 */
const SPAN_PATTERNS: readonly SpanPattern[] = [
  { kind: "code", pattern: /```[\s\S]*?```/g },
  { kind: "code", pattern: /`[^`\n]+`/g },
  { kind: "url", pattern: /\b(?:https?:\/\/|ftp:\/\/)[^\s<>"'`]+/giu },
  { kind: "url", pattern: /\bwww\.[^\s<>"'`]+/giu },
  {
    kind: "url",
    pattern: new RegExp(
      String.raw`\b[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:${DOMAIN_TLDS})(?:\/[^\s<>"'\`]*)?`,
      "giu",
    ),
  },
  {
    kind: "email",
    pattern: /\b[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}\b/giu,
  },
  { kind: "path", pattern: /(?:[A-Za-z]:\\|~\/|\.{1,2}\/)[^\s,;:!?()<>"']+/gu },
  {
    kind: "path",
    pattern:
      /\b[\w.-]+\.(?:ts|tsx|js|jsx|json|md|py|rs|go|java|kt|css|scss|html|yml|yaml|toml|sql|sh|env|lock|txt|csv)\b/gu,
  },
  { kind: "identifier", pattern: /\b[\p{L}\p{N}]+(?:_[\p{L}\p{N}]+)+\b/gu },
  {
    kind: "identifier",
    pattern: /\b[\p{Ll}\p{N}]+(?:[\p{Lu}][\p{Ll}\p{N}]+)+\b/gu,
  },
  { kind: "identifier", pattern: /\b[\p{L}]{2,}\d+\b/gu },
  { kind: "quoted", pattern: /"[^"\n]{1,160}"/gu },
  { kind: "quoted", pattern: /\u201c[^\u201d\n]{1,160}\u201d/gu },
  {
    kind: "number",
    pattern:
      /(?:\b\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}\b|\b\d{1,2}:\d{2}(?::\d{2})?\b|\b[$€£¥]\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s?(?:%|km|kg|lb|lbs|mi|ft|in|cm|mm|GB|MB|KB|TB|ms|sec|min|hr|am|pm)\b)/giu,
  },
  { kind: "acronym", pattern: /\b[A-Z]{2,6}\b/g },
];

const scanPattern = (
  text: string,
  pattern: RegExp,
  kind: ProtectedSpanKind,
): ProtectedSpan[] => {
  const spans: ProtectedSpan[] = [];
  const expression = new RegExp(pattern.source, pattern.flags);
  for (const match of text.matchAll(expression)) {
    if (match.index === undefined) continue;
    const start = match.index;
    const end = start + match[0].length;
    if (end > start) spans.push({ kind, start, end });
  }
  return spans;
};

const escapePattern = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/**
 * Dictionary terms are protected at their own spelling. Terms shorter than
 * three characters are too likely to appear inside ordinary words, and the
 * casing pass already owns canonical spelling.
 */
const dictionarySpans = (
  text: string,
  terms: readonly string[] | undefined,
): ProtectedSpan[] => {
  if (!terms || terms.length === 0) return [];
  const spans: ProtectedSpan[] = [];
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed.length < 3) continue;
    const pattern = new RegExp(
      String.raw`(?<![\p{L}\p{N}])${escapePattern(trimmed)}(?![\p{L}\p{N}])`,
      "giu",
    );
    spans.push(...scanPattern(text, pattern, "dictionary"));
  }
  return spans;
};

const mergeSpans = (spans: ProtectedSpan[]): ProtectedSpan[] => {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  const merged: ProtectedSpan[] = [];
  for (const span of sorted) {
    const last = merged.at(-1);
    if (last && span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
      continue;
    }
    merged.push({ ...span });
  }
  return merged;
};

export const findProtectedSpans = (
  text: string,
  dictionaryTerms?: readonly string[],
): ProtectedSpan[] => {
  if (!text) return [];
  const spans: ProtectedSpan[] = [];
  for (const descriptor of SPAN_PATTERNS) {
    spans.push(...scanPattern(text, descriptor.pattern, descriptor.kind));
  }
  spans.push(...dictionarySpans(text, dictionaryTerms));
  return mergeSpans(spans);
};

export const overlapsProtectedSpan = (
  spans: readonly ProtectedSpan[],
  start: number,
  end: number,
): boolean => {
  if (start === end) {
    return spans.some((span) => start > span.start && start < span.end);
  }
  return spans.some((span) => start < span.end && end > span.start);
};

export const unprotectedSegments = (
  text: string,
  spans: readonly ProtectedSpan[],
): Array<{ start: number; end: number }> => {
  const segments: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) segments.push({ start: cursor, end: span.start });
    cursor = Math.max(cursor, span.end);
  }
  if (cursor < text.length) segments.push({ start: cursor, end: text.length });
  return segments;
};
