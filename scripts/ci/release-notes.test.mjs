import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import { readReleaseNotes } from "./release-notes.mjs";

const scripts = dirname(fileURLToPath(import.meta.url));
const run = (file, cwd, env) =>
  execFileSync(process.execPath, [join(scripts, file)], {
    cwd,
    env,
    encoding: "utf8",
    stdio: "pipe",
  });

const changelog = (version, notes) =>
  `# Changelog\n\n## [${version}] - 2026-12-28\n\n${notes}\n`;

describe("one release-notes source", () => {
  for (const [name, version, beta, notes] of [
    [
      "stable changelog entry",
      "0.1.6",
      false,
      "### Changes\r\n\r\n- Keep **formatting**.\r\n| A | B |\r\n| - | - |\r\n| 1 | 2 |",
    ],
    ["beta changelog entry", "0.1.6-beta.1", true, "- Beta changes"],
  ]) {
    it(`shares the ${name} across the body, changelog and updater`, (t) => {
      const cwd = mkdtempSync(join(tmpdir(), "release-notes-"));
      t.after(() => rmSync(cwd, { recursive: true, force: true }));
      writeFileSync(join(cwd, "app_x64.msi"), "fixture bundle");
      writeFileSync(join(cwd, "app_x64.msi.sig"), "fixture signature");
      const changelogFile = join(cwd, "CHANGELOG.md");
      writeFileSync(changelogFile, changelog(version, notes));
      const notesFile = join(cwd, "notes.md");
      const manifestFile = join(cwd, beta ? "latest-beta.json" : "latest.json");
      const changelogOut = join(cwd, "changelog.json");
      const env = {
        ...process.env,
        ARTIFACTS_DIR: cwd,
        CHANGELOG_FILE: changelogFile,
        RELEASE_VERSION: version,
        RELEASE_TAG: beta ? `mausVoice-v${version}` : "mausVoice-v0.1.6",
        RELEASE_NAME: "Fixture release",
        RELEASE_PRERELEASE: String(beta),
        RELEASE_NOTES_FILE: notesFile,
        OUTPUT_PATH: manifestFile,
        CHANGELOG_OUT: changelogOut,
        GITHUB_REPOSITORY: "maus-inc/mausVoice",
      };
      const body = run("generate-release-body.mjs", cwd, env);
      run("build-changelog.mjs", cwd, env);
      run("build-updater-manifest.mjs", cwd, env);
      const changelogJson = JSON.parse(readFileSync(changelogOut, "utf8"));
      const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
      const normalized = readFileSync(notesFile, "utf8");

      assert.equal(changelogJson.notes, normalized);
      assert.equal(manifest.notes, normalized);
      assert.equal(changelogJson.notes, manifest.notes);
      assert.ok(normalized.length > 0);
      assert.equal(normalized, notes.replace(/\r\n?/g, "\n").trim());
      assert.ok(body.includes(normalized));

      // The canonical Markdown must survive verbatim, and the GitHub page
      // chrome must stay outside the notes artifact.
      assert.ok(normalized.includes("| A | B |") || !notes.includes("| A |"));
      assert.ok(!normalized.includes("## Downloads"));
      assert.ok(!normalized.includes("What's changed"));
      assert.equal(changelogJson.channel, beta ? "beta" : "stable");
    });
  }

  it("stops before publishing when the changelog entry is missing", (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "release-notes-missing-entry-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(join(cwd, "app_x64.msi"), "fixture bundle");
    writeFileSync(join(cwd, "app_x64.msi.sig"), "fixture signature");
    const changelogFile = join(cwd, "CHANGELOG.md");
    writeFileSync(changelogFile, changelog("0.1.5", "Old notes."));
    assert.throws(
      () =>
        run("generate-release-body.mjs", cwd, {
          ...process.env,
          ARTIFACTS_DIR: cwd,
          CHANGELOG_FILE: changelogFile,
          RELEASE_VERSION: "0.1.6",
          RELEASE_TAG: "mausVoice-v0.1.6",
          RELEASE_NAME: "Fixture release",
          RELEASE_PRERELEASE: "false",
          RELEASE_NOTES_FILE: join(cwd, "notes.md"),
          GITHUB_REPOSITORY: "maus-inc/mausVoice",
        }),
      /no entry for 0\.1\.6/,
    );
  });

  it("fails closed if an explicitly selected notes artifact is missing", (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "release-notes-missing-file-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    assert.throws(
      () =>
        run("build-changelog.mjs", cwd, {
          ...process.env,
          RELEASE_VERSION: "0.1.6",
          RELEASE_TAG: "mausVoice-v0.1.6",
          RELEASE_NOTES_FILE: join(cwd, "missing.md"),
          CHANGELOG_OUT: join(cwd, "out.json"),
        }),
      /ENOENT/,
    );
  });

  it("refuses to build a manifest with no notes at all", async () => {
    await assert.rejects(readReleaseNotes({}), /No release notes available/);
    await assert.rejects(
      readReleaseNotes({ RELEASE_NOTES: "- Inline notes." }),
      /No release notes available/,
    );
    const dir = mkdtempSync(join(tmpdir(), "release-notes-empty-"));
    try {
      const empty = join(dir, "notes.md");
      writeFileSync(empty, "\n\n");
      await assert.rejects(
        readReleaseNotes({ RELEASE_NOTES_FILE: empty }),
        /No release notes available/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("release workflow wiring", () => {
  const workflow = readFileSync(
    resolve(scripts, "../../.github/workflows/release.yml"),
    "utf8",
  );

  it("validates the CHANGELOG entry before any platform build", () => {
    assert.match(
      workflow,
      /node scripts\/ci\/changelog\.mjs --check "\$RELEASE_VERSION"/,
    );
    const validateAt = workflow.indexOf("Verify the CHANGELOG entry");
    const buildAt = workflow.indexOf("\n  build:");
    assert.ok(
      validateAt >= 0 && buildAt > validateAt,
      "the changelog check must live in the validate job",
    );
  });

  it("generates GitHub's technical notes for the What's changed section", () => {
    assert.match(
      workflow,
      /repos\/\$GITHUB_REPOSITORY\/releases\/generate-notes/,
    );
    assert.match(workflow, /--jq \.body > "\$WHATS_CHANGED_FILE"/);
    assert.match(
      workflow,
      /WHATS_CHANGED_FILE: \$\{\{ runner\.temp \}\}\/whats-changed\.md/,
    );
  });

  it("does not accept release notes from the dispatch input", () => {
    assert.doesNotMatch(workflow, /inputs\.notes/);
    assert.doesNotMatch(workflow, /^\s+notes:\s*$/m);
  });

  it("wires both manifest channels and the changelog to the one generated notes file", () => {
    assert.equal(
      workflow.split("RELEASE_NOTES_FILE: ${{ steps.body.outputs.notes_file }}")
        .length - 1,
      2,
    );
    assert.ok(
      workflow.includes(
        'echo "notes_file=$RELEASE_NOTES_FILE" >> "$GITHUB_OUTPUT"',
      ),
    );
  });
});
