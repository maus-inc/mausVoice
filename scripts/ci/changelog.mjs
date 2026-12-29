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

function isClosingFence(line, { marker, length }) {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(match) && match[1].startsWith(marker) && match[1].length >= length;
}

function advanceFence(line, fence) {
  if (fence) {
    return { fence: isClosingFence(line, fence) ? null : fence, isCode: true };
  }
  const open = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
  if (!open) return { fence: null, isCode: false };
  return {
    fence: { marker: open[1][0], length: open[1].length },
    isCode: true,
  };
}

function startEntry(line, lineNumber) {
  const heading = parseEntryHeading(line);
  if (!heading) {
    throw new Error(
      `CHANGELOG.md:${lineNumber} has a malformed version heading: ${line.trim()}. ` +
        "Expected '## [<version>] - <YYYY-MM-DD>'. Only release entries may use '##'.",
    );
  }
  return { ...heading, body: [], line: lineNumber };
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

/**
 * Parses every version entry in a changelog.
 *
 * @throws when a level-two heading is not a valid entry or a version appears
 * twice, because either makes the release ambiguous.
 */
export function parseChangelog(markdown) {
  const lines = String(markdown ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const entries = [];
  let fence = null;
  let current = null;

  const finish = () => {
    if (!current) return;
    entries.push({
      version: current.version,
      date: current.date,
      notes: normalizeReleaseNotes(current.body.join("\n")),
      line: current.line,
    });
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const state = advanceFence(line, fence);
    fence = state.fence;
    if (state.isCode || fence) {
      if (current) current.body.push(line);
      continue;
    }
    if (!LEVEL_TWO_HEADING.test(line)) {
      if (current) current.body.push(line);
      continue;
    }
    finish();
    current = startEntry(line, index + 1);
  }
  finish();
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
  if (!entry.notes) {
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
