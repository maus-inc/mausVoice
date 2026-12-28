/**
 * Returns the user-facing notes from a GitHub release body.
 *
 * Release bodies have used three shapes: a collapsed
 * `<details><summary>What's new</summary>` block, a `## What's new` heading,
 * and, before the pipeline separated sections, the notes on their own. The
 * past releases dialog must render only the curated notes, never the generated
 * technical history or the downloads table that sit beside them.
 */

const DETAILS_BLOCK =
  /<details\b[^>]*>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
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

export const extractWhatsNew = (body: string | null | undefined): string => {
  const source = (body ?? "").replace(/\r\n?/g, "\n");
  if (!source.trim()) {
    return "";
  }

  for (const match of source.matchAll(DETAILS_BLOCK)) {
    if (WHATS_NEW_TITLE.test(stripTags(match[1] ?? ""))) {
      return (match[2] ?? "").trim();
    }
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
