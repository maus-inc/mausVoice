import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

import {
  extractReleaseNotes,
  normalizeVersionToken,
  parseChangelog,
} from "./changelog.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "changelog.mjs");
const tempDirs = [];

const fixture = `# Changelog

Intro text that is not part of any entry.

## [0.1.6] - 2026-12-28

### Highlights

- Stable **notes** with [a link](https://example.com).

### Added

| Feature | Detail |
| --- | --- |
| Tables | render |

## [0.1.6-beta.2] - 2026-12-20

Beta two.

## [0.1.6-beta.1] - 2026-12-10

Beta one.

## [0.1.5] - 2026-11-01

Older notes.
`;

const entry = (version, date, body) => `## [${version}] - ${date}\n\n${body}\n`;

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("changelog parsing", () => {
  it("matches an exact stable version and keeps Markdown structure", () => {
    assert.equal(
      extractReleaseNotes(fixture, "0.1.6"),
      [
        "### Highlights",
        "",
        "- Stable **notes** with [a link](https://example.com).",
        "",
        "### Added",
        "",
        "| Feature | Detail |",
        "| --- | --- |",
        "| Tables | render |",
      ].join("\n"),
    );
  });

  it("separates multiple prerelease iterations from stable and each other", () => {
    assert.equal(extractReleaseNotes(fixture, "0.1.6-beta.1"), "Beta one.");
    assert.equal(extractReleaseNotes(fixture, "0.1.6-beta.2"), "Beta two.");
    assert.notEqual(
      extractReleaseNotes(fixture, "0.1.6-beta.1"),
      extractReleaseNotes(fixture, "0.1.6-beta.2"),
    );
  });

  it("keeps historical entries addressable", () => {
    assert.equal(extractReleaseNotes(fixture, "0.1.5"), "Older notes.");
  });

  it("accepts brackets, a leading v and optional sections", () => {
    const markdown = [
      "## 0.2.0 - 2027-01-01",
      "",
      "### Fixed",
      "",
      "- Only one section is present.",
      "",
      "## v0.1.9 - 2026-12-31",
      "",
      "Short entry.",
      "",
    ].join("\n");
    assert.equal(
      extractReleaseNotes(markdown, "0.2.0"),
      "### Fixed\n\n- Only one section is present.",
    );
    assert.equal(extractReleaseNotes(markdown, "v0.1.9"), "Short entry.");
    assert.equal(normalizeVersionToken("v0.1.9"), "0.1.9");
  });

  it("treats Windows and Unix line endings the same", () => {
    const unix = extractReleaseNotes(fixture, "0.1.6");
    const windows = extractReleaseNotes(
      fixture.replaceAll("\n", "\r\n"),
      "0.1.6",
    );
    assert.equal(windows, unix);
  });

  it("does not treat a heading inside a fenced block as an entry", () => {
    const markdown = [
      entry(
        "0.1.6",
        "2026-12-28",
        ["```markdown", "## [9.9.9] - 2030-01-01", "```"].join("\n"),
      ),
    ].join("\n");
    const entries = parseChangelog(markdown);
    assert.deepEqual(
      entries.map((value) => value.version),
      ["0.1.6"],
    );
    assert.match(extractReleaseNotes(markdown, "0.1.6"), /9\.9\.9/);
  });

  it("accepts an indented heading and rejects indented or bare non-entry headings", () => {
    const indented = ["  ## [0.1.6] - 2026-12-28", "", "Indented notes.", ""];
    assert.equal(
      extractReleaseNotes(indented.join("\n"), "0.1.6"),
      "Indented notes.",
    );
    for (const heading of ["  ## Notes", "##"]) {
      assert.throws(
        () =>
          parseChangelog(
            entry("0.1.6", "2026-12-28", "Notes.") + `${heading}\n\nBody.\n`,
          ),
        /malformed version heading/,
        heading,
      );
    }
  });

  it("keeps a shorter inner fence from closing a longer outer fence", () => {
    const body = ["````markdown", "```", "## Example", "```", "````"].join(
      "\n",
    );
    const markdown =
      entry("0.1.6", "2026-12-28", body) +
      entry("0.1.5", "2026-11-01", "Older.");
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
    assert.equal(extractReleaseNotes(markdown, "0.1.5"), "Older.");
  });

  it("does not close a fence on a line with trailing text", () => {
    const body = ["```", "```markdown", "still inside", "```"].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("rejects a fence that is still open at the end of the file", () => {
    const markdown =
      entry("0.1.6", "2026-12-28", ["```markdown", "unclosed"].join("\n")) +
      entry("0.1.5", "2026-11-01", "Older.");
    assert.throws(() => parseChangelog(markdown), /unclosed code fence/);
  });

  it("counts details tags only outside fenced code", () => {
    const body = ["```html", "<details>", "```", "", "- Real change."].join(
      "\n",
    );
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("rejects an entry whose details blocks do not balance", () => {
    const unclosed = entry(
      "0.1.6",
      "2026-12-28",
      ["<details>", "<summary>More</summary>", "", "- Hidden."].join("\n"),
    );
    assert.throws(() => parseChangelog(unclosed), /unbalanced <details> tags/);
    const strayClose = entry("0.1.6", "2026-12-28", "</details>");
    assert.throws(() => parseChangelog(strayClose), /closes a <details> block/);
  });

  it("ignores details tags inside inline code", () => {
    const body = "Use `<details>` and `</details>` sparingly.";
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("does not treat a details-menu element as a details tag", () => {
    const body = "- Added a <details-menu> component.";
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("keeps a later code span after a backtick inside a fence", () => {
    const body = ["~~~", "`", "~~~", "A `<details>` note."].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("does not read a bare close-tag word in prose as a tag", () => {
    const body = [
      "- Fixed parsing when </details is missing its final bracket.",
      "- Accept values > 0.",
    ].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(parseChangelog(markdown).length, 1);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("counts a details tag whose bracket sits on the next line", () => {
    const body = ["<details>", "- A note.", "</details", ">"].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(parseChangelog(markdown).length, 1);
  });

  it("reads a tag written in upper case", () => {
    const body = ["<DETAILS>", "- A note.", "</DETAILS>"].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(parseChangelog(markdown).length, 1);
    assert.match(extractReleaseNotes(markdown, "0.1.6"), /A note\./);
  });

  it("scans a long unterminated tag without backtracking", () => {
    // A future rewrite that reintroduced backtracking would blow the budget
    // here, because every start position would rescan the tail.
    const body = `<details ${"a".repeat(200000)}\n\n- A note.`;
    const markdown = entry("0.1.6", "2026-12-28", body);
    const started = process.hrtime.bigint();
    assert.equal(parseChangelog(markdown).length, 1);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(elapsedMs < 1000, `took ${elapsedMs.toFixed(0)}ms`);
  });

  it("keeps the notes when a stray backtick precedes a backticked close tag", () => {
    const body = [
      "- Fixed a stray ` in the parser.",
      "",
      "- Added `</details>` support.",
      "",
      "- Another change.",
    ].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("keeps a later code span after a stray backtick", () => {
    const body = [
      "- Fixed a stray ` in the parser.",
      "",
      "A `<details>` note.",
    ].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("does not let a backtick in a fence pair with one outside it", () => {
    const body = ["~~~", "`", "~~~", "</details> `x`"].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.throws(() => parseChangelog(markdown), /closes a <details> block/);
  });

  it("does not let a code span cross a blank line", () => {
    const body = ["`start", "", "<details>", "end`"].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.throws(() => parseChangelog(markdown), /unbalanced <details> tags/);
  });

  it("keeps a balanced block readable when a stray backtick is nearby", () => {
    const body = ["`start", "", "<details>", "</details>", "end`"].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(parseChangelog(markdown).length, 1);
  });

  it("ignores a details word without a closing bracket", () => {
    const body = "Write a <details block carefully.";
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("counts a close tag whose bracket sits on the next line", () => {
    const body = [
      "<details>",
      "<summary>More</summary>",
      "",
      "- Hidden.",
      "</details",
      ">",
    ].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(parseChangelog(markdown).length, 1);
  });

  it("ignores a details tag inside a code span that wraps a line", () => {
    const body = ["A `helper <details>", "closes` call."].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("rejects a close that comes before an open on the same line", () => {
    const markdown = entry("0.1.6", "2026-12-28", "</details><details>");
    assert.throws(() => parseChangelog(markdown), /closes a <details> block/);
  });

  it("does not open a backtick fence whose info string holds a backtick", () => {
    const body = ["```a`b", "plain text"].join("\n");
    const markdown =
      entry("0.1.6", "2026-12-28", body) +
      entry("0.1.5", "2026-11-01", "Older.");
    assert.equal(parseChangelog(markdown).length, 2);
  });

  it("still opens a tilde fence whose info string holds a backtick", () => {
    const body = ["~~~a`b", "inside", "~~~"].join("\n");
    const markdown = entry("0.1.6", "2026-12-28", body);
    assert.equal(extractReleaseNotes(markdown, "0.1.6"), body);
  });

  it("refuses to publish an entry that is only headings", () => {
    const markdown = entry(
      "0.1.6",
      "2026-12-28",
      ["### Added", "#### Fixed"].join("\n"),
    );
    assert.throws(
      () => extractReleaseNotes(markdown, "0.1.6"),
      /entry for 0\.1\.6 is empty/,
    );
  });

  it("keeps an empty entry parseable but refuses to publish it", () => {
    const markdown = entry("0.1.6", "2026-12-28", "");
    assert.equal(parseChangelog(markdown)[0].notes, "");
    assert.throws(
      () => extractReleaseNotes(markdown, "0.1.6"),
      /entry for 0\.1\.6 is empty/,
    );
  });

  it("fails when the version has no entry", () => {
    assert.throws(
      () => extractReleaseNotes(fixture, "0.1.7"),
      /no entry for 0\.1\.7/,
    );
  });

  it("fails on duplicate version headings", () => {
    const markdown =
      entry("0.1.6", "2026-12-28", "One.") +
      entry("0.1.6", "2026-12-29", "Two.");
    assert.throws(
      () => parseChangelog(markdown),
      /duplicate entries for 0\.1\.6/,
    );
  });

  it("fails on a malformed level-two heading", () => {
    for (const heading of [
      "## 0.1.6",
      "## [0.1.6]",
      "## [0.1.6] - 28-12-2026",
      "## [0.1.6] - 2026-13-01",
      "## [not-a-version] - 2026-12-28",
      "## Notes - 2026-12-28",
    ]) {
      assert.throws(
        () => parseChangelog(`${heading}\n\nBody.\n`),
        /malformed version heading/,
        heading,
      );
    }
  });

  it("rejects an invalid target version", () => {
    assert.throws(
      () => extractReleaseNotes(fixture, "1.2"),
      /Invalid release version/,
    );
    assert.throws(
      () => extractReleaseNotes(fixture, "1.2.3.4"),
      /Invalid release version/,
    );
  });
});

describe("changelog CLI", () => {
  const run = (env, args) => {
    const cwd = mkdtempSync(join(tmpdir(), "changelog-cli-"));
    tempDirs.push(cwd);
    try {
      return {
        ok: true,
        stdout: execFileSync(process.execPath, [script, ...args], {
          cwd,
          encoding: "utf8",
          env: { ...process.env, ...env },
          stdio: "pipe",
        }),
      };
    } catch (error) {
      return { ok: false, stderr: `${error.stderr ?? ""}` };
    }
  };

  it("passes when the entry exists", () => {
    const file = mkdtempSync(join(tmpdir(), "changelog-file-"));
    tempDirs.push(file);
    const changelog = join(file, "CHANGELOG.md");
    writeFileSync(changelog, fixture);
    const result = run({ CHANGELOG_FILE: changelog }, ["--check", "0.1.6"]);
    assert.ok(result.ok, result.stderr);
    assert.match(result.stdout, /has release notes for 0\.1\.6/);
  });

  it("prints the notes for inspection", () => {
    const file = mkdtempSync(join(tmpdir(), "changelog-print-"));
    tempDirs.push(file);
    const changelog = join(file, "CHANGELOG.md");
    writeFileSync(changelog, fixture);
    const result = run({ CHANGELOG_FILE: changelog }, ["--print", "0.1.5"]);
    assert.ok(result.ok, result.stderr);
    assert.equal(result.stdout.trim(), "Older notes.");
  });

  it("fails the step before publication when the entry is missing", () => {
    const file = mkdtempSync(join(tmpdir(), "changelog-missing-"));
    tempDirs.push(file);
    const changelog = join(file, "CHANGELOG.md");
    writeFileSync(changelog, fixture);
    const result = run({ CHANGELOG_FILE: changelog }, ["--check", "0.1.7"]);
    assert.equal(result.ok, false);
    assert.match(
      result.stderr,
      /::error::CHANGELOG\.md has no entry for 0\.1\.7/,
    );
  });

  it("reads the repository CHANGELOG by default", () => {
    const result = run({ CHANGELOG_FILE: "" }, ["--check", "0.1.6"]);
    assert.ok(result.ok, result.stderr);
    assert.match(
      readFileSync(join(here, "../../CHANGELOG.md"), "utf8"),
      /## \[0\.1\.6\]/,
    );
  });
});
