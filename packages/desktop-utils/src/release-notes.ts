/**
 * Returns the user-facing notes from a GitHub release body.
 *
 * Release bodies have used three shapes: a collapsed
 * `<details><summary>What's new</summary>` block, a `## What's new` heading,
 * and, before the pipeline separated sections, the notes on their own. The
 * past releases dialog must render only the curated notes, never the generated
 * technical history or the downloads table that sit beside them.
 */

const DETAILS_OPEN = /<details(?=[\s>])(?:[^<>\n]|\n(?!\s*\n))*>/gi;
// A close tag carries no attributes, so only whitespace may sit between the
// name and the bracket. Prose such as "when </details is missing its final
// bracket" would otherwise pair with a later `>` and read as a close.
const DETAILS_TAG =
  /<(?<close>\/)details[ \t]*\n?[ \t]*>|<details(?=[\s>])(?:[^<>\n]|\n(?!\s*\n))*>/gi;
const SUMMARY_AT_START = /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary>/i;
const WHATS_NEW_TITLE = /what['\u2019]?s\s+new/i;
const HEADING = /^(#{1,6})[ \t]+\S/;
const HEADING_LINE = /^(#{1,6})[ \t]+(.*)/;
const WHATS_NEW_HEADING_TITLE = /^what['\u2019]?s\s+new$/i;
const TECHNICAL_HEADING_TITLE =
  /^(?:downloads|installation|what['\u2019]?s\s+changed)$/i;
const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)/;
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

type Fence = { char: string; length: number } | null;
type Range = readonly [number, number];
type Heading = { level: number; start: number; end: number };

const openFence = (line: string): Fence => {
  const open = OPEN_FENCE.exec(line);
  const marker = open?.[1];
  if (!open || !marker) {
    return null;
  }
  // CommonMark keeps a backtick out of a backtick fence's info string.
  if (marker.startsWith("`") && open[2].includes("`")) {
    return null;
  }
  return { char: marker[0], length: marker.length };
};

const advanceFence = (line: string, fence: Fence): Fence => {
  if (!fence) {
    return openFence(line);
  }
  const close = CLOSE_FENCE.exec(line)?.[1];
  if (!close) {
    return fence;
  }
  return close.startsWith(fence.char) && close.length >= fence.length
    ? null
    : fence;
};

const fencedRanges = (source: string): Range[] => {
  const ranges: Range[] = [];
  let fence: Fence = null;
  let openStart = 0;
  let offset = 0;
  for (const line of source.split("\n")) {
    const next = advanceFence(line, fence);
    if (!fence && next) openStart = offset;
    if (fence && !next) ranges.push([openStart, offset + line.length]);
    fence = next;
    offset += line.length + 1;
  }
  if (fence) ranges.push([openStart, source.length]);
  return ranges;
};

const INLINE_CODE = /(`+)(?:[^\n]|\n(?!\s*\n))*?\1/g;

const insideRanges = (ranges: Range[], index: number): boolean =>
  ranges.some(([start, end]) => index >= start && index < end);

const spansIn = (text: string, offset: number): Range[] =>
  [...text.matchAll(INLINE_CODE)].map((match) => {
    const start = offset + (match.index ?? 0);
    return [start, start + match[0].length];
  });

// Fenced text is cut out before the scan so a backtick inside a fence cannot
// pair with one after it and eat the opener of a real span.
const codeSpanRanges = (source: string, fences: Range[]): Range[] => {
  const ranges: Range[] = [];
  let cursor = 0;
  for (const [from, to] of fences) {
    if (from > cursor)
      ranges.push(...spansIn(source.slice(cursor, from), cursor));
    cursor = Math.max(cursor, to);
  }
  if (cursor < source.length)
    ranges.push(...spansIn(source.slice(cursor), cursor));
  return ranges;
};

const findHeading = (
  source: string,
  fences: Range[],
  title: RegExp,
): Heading | null => {
  let offset = 0;
  for (const line of source.split("\n")) {
    if (!insideRanges(fences, offset)) {
      const match = HEADING_LINE.exec(line);
      if (match && title.test(match[2].trim())) {
        return {
          level: match[1].length,
          start: offset,
          end: offset + line.length,
        };
      }
    }
    offset += line.length + 1;
  }
  return null;
};

const stripTags = (value: string): string =>
  value
    .replace(/<[^<>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();

const bodyUntilOuterDetailsCloses = (
  source: string,
  start: number,
  skips: Range[],
): string | null => {
  DETAILS_TAG.lastIndex = start;
  let depth = 1;
  for (
    let match = DETAILS_TAG.exec(source);
    match;
    match = DETAILS_TAG.exec(source)
  ) {
    if (insideRanges(skips, match.index)) continue;
    depth += match.groups?.close ? -1 : 1;
    if (depth === 0) return source.slice(start, match.index);
  }
  return null;
};

const whatsNewBody = (
  source: string,
  open: RegExpExecArray,
  skips: Range[],
): string | null => {
  const afterOpen = (open.index ?? 0) + open[0].length;
  const summary = SUMMARY_AT_START.exec(source.slice(afterOpen));
  if (!summary || !WHATS_NEW_TITLE.test(stripTags(summary[1] ?? ""))) {
    return null;
  }
  return bodyUntilOuterDetailsCloses(
    source,
    afterOpen + summary[0].length,
    skips,
  );
};

const whatsNewDetails = (source: string, skips: Range[]): string | null => {
  for (const open of source.matchAll(DETAILS_OPEN)) {
    if (insideRanges(skips, open.index ?? 0)) continue;
    const notes = whatsNewBody(source, open, skips);
    if (notes !== null) return notes;
  }
  return null;
};

export const extractWhatsNew = (body: string | null | undefined): string => {
  const source = (body ?? "").replace(/\r\n?/g, "\n");
  if (!source.trim()) {
    return "";
  }

  const fences = fencedRanges(source);
  const skips = fences.concat(codeSpanRanges(source, fences));
  const detailsNotes = whatsNewDetails(source, skips);
  if (detailsNotes !== null) {
    return detailsNotes.trim();
  }

  const heading = findHeading(source, fences, WHATS_NEW_HEADING_TITLE);
  if (heading) {
    const lines = source.slice(heading.end).split("\n");
    const notes: string[] = [];
    let fence: Fence = null;
    for (const line of lines) {
      fence = advanceFence(line, fence);
      if (fence) {
        notes.push(line);
        continue;
      }
      const next = HEADING.exec(line);
      if (next && next[1].length <= heading.level) {
        break;
      }
      notes.push(line);
    }
    return notes.join("\n").trim();
  }

  const technical = findHeading(source, fences, TECHNICAL_HEADING_TITLE);
  if (!technical) {
    return source.trim();
  }
  // A release title above the technical sections is not user-facing notes.
  return source
    .slice(0, technical.start)
    .replace(/^\s*#[ \t]+[^\n]*\n?/, "")
    .trim();
};
