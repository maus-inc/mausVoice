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
const WHATS_NEW_HEADING = /^(#{2,6})[ \t]+what['\u2019]?s\s+new[ \t]*$/im;
const TECHNICAL_SECTION =
  /^#{2,6}[ \t]+(?:downloads|installation|what['\u2019]?s\s+changed)[ \t]*$/im;
const HEADING = /^(#{1,6})[ \t]+\S/;

const stripTags = (value: string): string =>
  value
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();

const bodyUntilOuterDetailsCloses = (
  source: string,
  start: number,
): string | null => {
  DETAILS_TAG.lastIndex = start;
  let depth = 1;
  for (
    let match = DETAILS_TAG.exec(source);
    match;
    match = DETAILS_TAG.exec(source)
  ) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return source.slice(start, match.index);
  }
  return null;
};

const whatsNewBody = (source: string, open: RegExpExecArray): string | null => {
  const afterOpen = (open.index ?? 0) + open[0].length;
  const summary = SUMMARY_AT_START.exec(source.slice(afterOpen));
  if (!summary || !WHATS_NEW_TITLE.test(stripTags(summary[1] ?? ""))) {
    return null;
  }
  return bodyUntilOuterDetailsCloses(source, afterOpen + summary[0].length);
};

const whatsNewDetails = (source: string): string | null => {
  for (const open of source.matchAll(DETAILS_OPEN)) {
    const notes = whatsNewBody(source, open);
    if (notes !== null) return notes;
  }
  return null;
};

export const extractWhatsNew = (body: string | null | undefined): string => {
  const source = (body ?? "").replace(/\r\n?/g, "\n");
  if (!source.trim()) {
    return "";
  }

  const detailsNotes = whatsNewDetails(source);
  if (detailsNotes !== null) {
    return detailsNotes.trim();
  }

  const heading = WHATS_NEW_HEADING.exec(source);
  if (heading) {
    const level = heading[1].length;
    const lines = source.slice(heading.index + heading[0].length).split("\n");
    const notes: string[] = [];
    for (const line of lines) {
      const next = HEADING.exec(line);
      if (next && next[1].length <= level) {
        break;
      }
      notes.push(line);
    }
    return notes.join("\n").trim();
  }

  // A body that only carries technical sections has no user-facing notes.
  return TECHNICAL_SECTION.test(source) ? "" : source.trim();
};
