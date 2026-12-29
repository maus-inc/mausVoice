/**
 * Returns the user-facing notes from a GitHub release body.
 *
 * Release bodies have used three shapes: a collapsed
 * `<details><summary>What's new</summary>` block, a `## What's new` heading,
 * and, before the pipeline separated sections, the notes on their own. The
 * past releases dialog must render only the curated notes, never the generated
 * technical history or the downloads table that sit beside them.
 */

const DETAILS_OPEN = /<details\b[^>]*>/gi;
const DETAILS_TAG = /<(\/?)details\b[^>]*>/gi;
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

const advanceFence = (line: string, fence: Fence): Fence => {
  if (!fence) {
    const open = OPEN_FENCE.exec(line)?.[1];
    return open ? { char: open[0], length: open.length } : null;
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

const fencedAt = (ranges: Range[], index: number): boolean =>
  ranges.some(([start, end]) => index >= start && index < end);

const findHeading = (
  source: string,
  fences: Range[],
  title: RegExp,
): Heading | null => {
  let offset = 0;
  for (const line of source.split("\n")) {
    if (!fencedAt(fences, offset)) {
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
  fences: Range[],
): string | null => {
  DETAILS_TAG.lastIndex = start;
  let depth = 1;
  for (
    let match = DETAILS_TAG.exec(source);
    match;
    match = DETAILS_TAG.exec(source)
  ) {
    if (fencedAt(fences, match.index)) continue;
    depth += match[1] ? -1 : 1;
    if (depth === 0) return source.slice(start, match.index);
  }
  return null;
};

const whatsNewBody = (
  source: string,
  open: RegExpExecArray,
  fences: Range[],
): string | null => {
  const afterOpen = (open.index ?? 0) + open[0].length;
  const summary = SUMMARY_AT_START.exec(source.slice(afterOpen));
  if (!summary || !WHATS_NEW_TITLE.test(stripTags(summary[1] ?? ""))) {
    return null;
  }
  return bodyUntilOuterDetailsCloses(
    source,
    afterOpen + summary[0].length,
    fences,
  );
};

const whatsNewDetails = (source: string, fences: Range[]): string | null => {
  for (const open of source.matchAll(DETAILS_OPEN)) {
    if (fencedAt(fences, open.index ?? 0)) continue;
    const notes = whatsNewBody(source, open, fences);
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
  const detailsNotes = whatsNewDetails(source, fences);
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
