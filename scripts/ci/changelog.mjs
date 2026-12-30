#!/usr/bin/env node

// Reads the hand-maintained root CHANGELOG.md and extracts one version's notes.
//
// CHANGELOG.md is the single authoritative source for user-facing release
// notes. This module is the only place that understands its heading grammar,
// so the release body, the updater manifest and changelog.json cannot each
// grow their own interpretation of the file.
//
// Entry grammar (one heading per release, no other level-two headings):
//
//   ## [<strict SemVer>] - <YYYY-MM-DD>
//
// Brackets are optional, a leading `v` is accepted, and the body runs until
// the next level-two heading outside a fenced code block. Missing, duplicate,
// malformed or empty target entries are hard errors: a release must never
// publish fabricated or incomplete notes.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDirectInvocation, runIfDirect } from "./direct-invocation.mjs";
import { normalizeReleaseNotes } from "./release-notes.mjs";
import { isStrictSemver } from "./validate-release-inputs.mjs";

export { isDirectInvocation };

export const DEFAULT_CHANGELOG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../CHANGELOG.md",
);

const ENTRY_HEADING =
  /^ {0,3}##[ \t]+(?:\[([^\]\r\n]+)\]|([^\s[\]]+))[ \t]*-[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*$/;
const LEVEL_TWO_HEADING = /^ {0,3}##(?:[ \t]|$)/;
const HEADING_ONLY = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const DETAILS_NAME = "details";
const HORIZONTAL_SPACE = " \t";
const INLINE_CODE = /(`+)(?:[^\n]|\n(?!\s*\n))*?\1/g;

const isHorizontalSpace = (char) =>
  char !== undefined && HORIZONTAL_SPACE.includes(char);

const isWhitespace = (char) => char !== undefined && /\s/.test(char);

// A close tag carries no attributes, so only whitespace may sit between the
// name and the bracket. Prose such as "when </details is missing its final
// bracket" must not pair with a later `>` and read as a close.
const closeTagEnd = (text, from) => {
  let at = from;
  while (isHorizontalSpace(text[at])) at += 1;
  if (text[at] === "\n") {
    at += 1;
    while (isHorizontalSpace(text[at])) at += 1;
  }
  return text[at] === ">" ? at + 1 : null;
};

// An open tag runs to the first `>` that no `<` and no blank line precedes, so
// one tag cannot swallow the next and a stray bracket never spans a paragraph.
const openTagEnd = (text, from) => {
  let at = from;
  while (at < text.length) {
    const char = text[at];
    if (char === ">") return at + 1;
    if (char === "<") return null;
    if (char === "\n") {
      let next = at + 1;
      while (isHorizontalSpace(text[next])) next += 1;
      if (text[next] === "\n") return null;
      at = next;
      continue;
    }
    at += 1;
  }
  return null;
};

const detailsTagAt = (text, index) => {
  let at = index + 1;
  const close = text[at] === "/";
  if (close) at += 1;
  if (text.slice(at, at + DETAILS_NAME.length).toLowerCase() !== DETAILS_NAME) {
    return null;
  }
  at += DETAILS_NAME.length;
  if (!close && text[at] !== ">" && !isWhitespace(text[at])) return null;
  const end = close ? closeTagEnd(text, at) : openTagEnd(text, at);
  return end === null ? null : { index, end, close };
};

// One forward pass over the text, so the cost stays linear on an entry that
// holds a long unterminated tag. This is the twin of `detailsTags` in
// `packages/desktop-utils/src/release-notes.ts`.
const detailsTags = (text) => {
  const tags = [];
  let cursor = 0;
  while (cursor < text.length) {
    const index = text.indexOf("<", cursor);
    if (index < 0) break;
    const tag = detailsTagAt(text, index);
    if (tag) {
      tags.push(tag);
      cursor = tag.end;
      continue;
    }
    cursor = index + 1;
  }
  return tags;
};

export function normalizeVersionToken(token) {
  return String(token ?? "")
    .trim()
    .replace(/^v(?=\d)/i, "");
}

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function parseEntryHeading(line) {
  const match = ENTRY_HEADING.exec(line);
  if (!match) return null;
  const version = normalizeVersionToken(match[1] ?? match[2]);
  if (!isStrictSemver(version) || !isCalendarDate(match[3])) return null;
  return { version, date: match[3] };
}

const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)/;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function isClosingFence(line, { marker, length }) {
  const match = CLOSING_FENCE.exec(line);
  return (
    Boolean(match) && match[1].startsWith(marker) && match[1].length >= length
  );
}

// CommonMark keeps a backtick out of a backtick fence's info string, so a
// backtick opener followed by another backtick is ordinary text.
function openingFence(line) {
  const match = OPENING_FENCE.exec(line);
  if (!match) return null;
  if (match[1].startsWith("`") && match[2].includes("`")) return null;
  return { marker: match[1][0], length: match[1].length };
}

function advanceFence(line, fence) {
  if (fence) {
    return { fence: isClosingFence(line, fence) ? null : fence, isCode: true };
  }
  const open = openingFence(line);
  return open ? { fence: open, isCode: true } : { fence: null, isCode: false };
}

function startEntry(line, lineNumber) {
  const heading = parseEntryHeading(line);
  if (!heading) {
    throw new Error(
      `CHANGELOG.md:${lineNumber} has a malformed version heading: ${line.trim()}. ` +
        "Expected '## [<version>] - <YYYY-MM-DD>'. Only release entries may use '##'.",
    );
  }
  return {
    ...heading,
    body: [],
    fenced: new Set(),
    line: lineNumber,
    hasContent: false,
  };
}

function assertUniqueVersions(entries) {
  const seen = new Map();
  for (const entry of entries) {
    const previous = seen.get(entry.version);
    if (previous) {
      throw new Error(
        `CHANGELOG.md has duplicate entries for ${entry.version} on lines ` +
          `${previous.line} and ${entry.line}. A version may appear only once.`,
      );
    }
    seen.set(entry.version, entry);
  }
}

const insideRanges = (ranges, index) =>
  ranges.some(([start, end]) => index >= start && index < end);

const addContent = (entry, line) => {
  if (!entry) return;
  entry.fenced.add(entry.body.length);
  entry.body.push(line);
  if (line.trim()) entry.hasContent = true;
};

const addNoteLine = (entry, line) => {
  if (!entry) return;
  entry.body.push(line);
  if (line.trim() && !HEADING_ONLY.test(line)) entry.hasContent = true;
};

const fencedRanges = ({ body, fenced }) => {
  const ranges = [];
  let offset = 0;
  body.forEach((line, index) => {
    if (fenced.has(index)) ranges.push([offset, offset + line.length]);
    offset += line.length + 1;
  });
  return ranges;
};

const spansIn = (text, offset) =>
  [...text.matchAll(INLINE_CODE)].map((match) => {
    const start = offset + (match.index ?? 0);
    return [start, start + match[0].length];
  });

// INLINE_CODE stops at a blank line, and fenced text is cut out before the
// scan, so a stray backtick never turns later prose into code and never eats
// the opener of a real span.
const textSegments = (text, fences) => {
  const segments = [];
  let cursor = 0;
  for (const [from, to] of fences) {
    if (from > cursor) segments.push([cursor, from]);
    cursor = Math.max(cursor, to);
  }
  if (cursor < text.length) segments.push([cursor, text.length]);
  return segments;
};

const codeSpanRanges = (text, fences) =>
  textSegments(text, fences).flatMap(([from, to]) =>
    spansIn(text.slice(from, to), from),
  );

const countLinesBefore = (text, index) =>
  text.slice(0, index).split("\n").length;

// Tags are read in encounter order over the whole entry, so a close that
// arrives before any open fails and a tag wrapped across lines still counts.
const detailsDepth = (entry) => {
  const text = entry.body.join("\n");
  const fences = fencedRanges(entry);
  const skips = fences.concat(codeSpanRanges(text, fences));
  let depth = 0;
  for (const tag of detailsTags(text)) {
    if (insideRanges(skips, tag.index)) continue;
    if (!tag.close) {
      depth += 1;
      continue;
    }
    if (depth === 0) {
      const line = entry.line + countLinesBefore(text, tag.index);
      throw new Error(
        `CHANGELOG.md:${line} closes a <details> block that entry ` +
          `${entry.version} never opened.`,
      );
    }
    depth -= 1;
  }
  return depth;
};

const finishEntry = (entries, entry) => {
  if (!entry) return;
  if (detailsDepth(entry) !== 0) {
    throw new Error(
      `CHANGELOG.md entry for ${entry.version} on line ${entry.line} has unbalanced ` +
        "<details> tags. Open and close every block so the desktop notes are complete.",
    );
  }
  entries.push({
    version: entry.version,
    date: entry.date,
    notes: normalizeReleaseNotes(entry.body.join("\n")),
    line: entry.line,
    hasContent: entry.hasContent,
  });
};

/**
 * Parses every version entry in a changelog.
 *
 * @throws when a level-two heading is not a valid entry, a version appears
 * twice, a code fence is left open, details tags do not balance, because each
 * makes the release ambiguous or the notes incomplete.
 */
export function parseChangelog(markdown) {
  const lines = String(markdown ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const entries = [];
  let fence = null;
  let fenceLine = 0;
  let current = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const wasInFence = fence !== null;
    const state = advanceFence(line, fence);
    fence = state.fence;
    if (fence && !wasInFence) fenceLine = index + 1;
    if (state.isCode || fence) {
      addContent(current, line);
      continue;
    }
    if (!LEVEL_TWO_HEADING.test(line)) {
      addNoteLine(current, line);
      continue;
    }
    finishEntry(entries, current);
    current = startEntry(line, index + 1);
  }
  if (fence) {
    throw new Error(
      `CHANGELOG.md has an unclosed code fence that starts on line ${fenceLine}. ` +
        "Close it before the file ends so the notes are read as written.",
    );
  }
  finishEntry(entries, current);
  assertUniqueVersions(entries);
  return entries;
}

/**
 * Returns the normalized notes for exactly `version`.
 *
 * @throws when the version is invalid, absent, duplicated or empty.
 */
export function extractReleaseNotes(markdown, version) {
  const target = normalizeVersionToken(version);
  if (!isStrictSemver(target)) {
    throw new Error(
      `Invalid release version '${version ?? ""}'. Expected strict SemVer, e.g. 0.1.6 or 0.2.0-rc.1.`,
    );
  }
  const entry = parseChangelog(markdown).find(
    (candidate) => candidate.version === target,
  );
  if (!entry) {
    throw new Error(
      `CHANGELOG.md has no entry for ${target}. Add a '## [${target}] - YYYY-MM-DD' ` +
        "section before publishing this release.",
    );
  }
  if (!entry.notes || !entry.hasContent) {
    throw new Error(
      `CHANGELOG.md entry for ${target} is empty. Add the user-facing notes before publishing.`,
    );
  }
  return entry.notes;
}

export async function readCanonicalReleaseNotes(
  version,
  changelogPath = process.env.CHANGELOG_FILE
    ? path.resolve(process.env.CHANGELOG_FILE)
    : DEFAULT_CHANGELOG_PATH,
) {
  return extractReleaseNotes(await readFile(changelogPath, "utf8"), version);
}

const USAGE =
  "Usage: node scripts/ci/changelog.mjs --check <version> | --print <version>";

async function main() {
  const [flag, version] = process.argv.slice(2);
  try {
    if ((flag !== "--check" && flag !== "--print") || !version) {
      throw new Error(USAGE);
    }
    const notes = await readCanonicalReleaseNotes(version);
    if (flag === "--print") console.log(notes);
    else console.log(`CHANGELOG.md has release notes for ${version}.`);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}

await runIfDirect(import.meta.url, process.argv[1], main);
