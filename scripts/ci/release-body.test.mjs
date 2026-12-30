import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

const scripts = dirname(fileURLToPath(import.meta.url));
const script = join(scripts, "generate-release-body.mjs");
const tempDirs = [];

const makeTempFile = (name, contents) => {
  const root = mkdtempSync(join(tmpdir(), "mausvoice-release-body-"));
  tempDirs.push(root);
  const full = join(root, name);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, contents);
  return full;
};

const makeArtifacts = (files) => {
  const root = mkdtempSync(join(tmpdir(), "mausvoice-release-body-"));
  tempDirs.push(root);
  for (const relative of files) {
    const full = join(root, relative);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, "fixture");
  }
  return root;
};

const changelogWith = (notes) =>
  `# Changelog\n\n## [0.1.6] - 2026-12-28\n\n${notes}\n`;

const releaseEnv = (env) => ({
  ...process.env,
  GITHUB_REPOSITORY: "maus-inc/mausVoice",
  RELEASE_NAME: "mausVoice v0.1.6",
  RELEASE_PRERELEASE: "false",
  RELEASE_TAG: "mausVoice-v0.1.6",
  RELEASE_VERSION: "0.1.6",
  RELEASE_NOTES_FILE: "",
  WHATS_CHANGED_FILE: "",
  ...env,
});

const render = (
  files,
  { notes = "- Canonical **notes**.", whatsChanged } = {},
) =>
  execFileSync(process.execPath, [script], {
    encoding: "utf8",
    env: releaseEnv({
      ARTIFACTS_DIR: makeArtifacts(files),
      CHANGELOG_FILE: makeTempFile("CHANGELOG.md", changelogWith(notes)),
      ...(whatsChanged == null
        ? {}
        : {
            WHATS_CHANGED_FILE: makeTempFile("whats-changed.md", whatsChanged),
          }),
    }),
  });

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const fullMatrix = [
  "mac/mausVoice_0.1.6_universal.dmg",
  "win-x64/mausVoice_0.1.6_x64-setup.exe",
  "win-x64/mausVoice_0.1.6_x64_en-US.msi",
  "win-arm64/mausVoice_0.1.6_arm64-setup.exe",
  "win-arm64/mausVoice_0.1.6_arm64_en-US.msi",
  "linux-x64/mausVoice_0.1.6_amd64.deb",
  "linux-x64/mausVoice-0.1.6-1.x86_64.rpm",
  "linux-x64/mausVoice_0.1.6_amd64.AppImage",
  "linux-arm64/mausVoice_0.1.6_arm64.deb",
  "linux-arm64/mausVoice-0.1.6-1.aarch64.rpm",
  "linux-arm64/mausVoice_0.1.6_aarch64.AppImage",
];

describe("release body architecture coverage", () => {
  it("lists every platform, architecture and package format", () => {
    const body = render(fullMatrix);

    assert.match(body, /\| Platform \| Architecture \| Package \|/);
    assert.match(body, /\| macOS \| Universal[^|]*\|/);
    assert.match(body, /\| Windows \| x64 \|/);
    assert.match(body, /\| Windows \| ARM64 \|/);
    assert.match(body, /\| Linux \| x64 \|/);
    assert.match(body, /\| Linux \| ARM64 \|/);

    // Every published format must appear as a download link.
    for (const file of [
      "mausVoice_0.1.6_universal.dmg",
      "mausVoice_0.1.6_x64-setup.exe",
      "mausVoice_0.1.6_arm64-setup.exe",
      "mausVoice_0.1.6_amd64.deb",
      "mausVoice_0.1.6_arm64.deb",
      "mausVoice-0.1.6-1.x86_64.rpm",
      "mausVoice-0.1.6-1.aarch64.rpm",
      "mausVoice_0.1.6_amd64.AppImage",
      "mausVoice_0.1.6_aarch64.AppImage",
    ]) {
      assert.ok(body.includes(file), `release body must link ${file}`);
    }
  });

  it("keeps each architecture on its own row", () => {
    const body = render(fullMatrix);
    const windowsX64 = body
      .split("\n")
      .find((line) => line.startsWith("| Windows | x64 |"));
    const windowsArm = body
      .split("\n")
      .find((line) => line.startsWith("| Windows | ARM64 |"));

    assert.ok(windowsX64 && windowsArm);
    assert.match(windowsX64, /x64-setup\.exe/);
    assert.doesNotMatch(windowsX64, /arm64/);
    assert.match(windowsArm, /arm64-setup\.exe/);
    assert.doesNotMatch(windowsArm, /x64-setup/);
  });

  it("sends a multi-architecture chip to the release page, not one asset", () => {
    const body = render(fullMatrix);
    // A Windows chip pointing at the x64 installer would hand an ARM64 user
    // the wrong binary, so the chip has to let them choose.
    const windowsChip = body
      .split("\n")
      .find(
        (line) => line.includes('alt="Download mausVoice for Windows') === true,
      );
    assert.ok(windowsChip, "expected a Windows download chip");
    assert.match(windowsChip, /releases\/tag\/mausVoice-v0\.1\.6/);
    assert.match(windowsChip, /x64 and ARM64/);
  });

  it("links a single-architecture platform straight at its installer", () => {
    const body = render(["mac/mausVoice_0.1.6_universal.dmg"]);
    const macChip = body
      .split("\n")
      .find((line) => line.includes('alt="Download mausVoice for macOS'));
    assert.ok(macChip, "expected a macOS download chip");
    assert.match(
      macChip,
      /releases\/download\/mausVoice-v0\.1\.6\/mausVoice_0\.1\.6_universal\.dmg/,
    );
  });

  it("documents RPM installation and the architecture check", () => {
    const body = render(fullMatrix);
    assert.match(body, /sudo dnf install/);
    assert.match(body, /uname -m/);
  });
});

describe("release body notes", () => {
  it("renders the canonical CHANGELOG entry inside What's new", () => {
    const body = render(fullMatrix, {
      notes:
        "### Added\n\n- A **canonical** change.\n\n| A | B |\n| - | - |\n| 1 | 2 |",
    });
    const whatsNewAt = body.indexOf("<summary><b>What's new</b></summary>");
    assert.ok(whatsNewAt >= 0, "expected a What's new section");
    const after = body.slice(whatsNewAt);
    assert.match(after, /### Added/);
    assert.match(after, /A \*\*canonical\*\* change\./);
    assert.match(after, /\| A \| B \|/);
  });

  it("keeps GitHub's technical history in a separate What's changed section", () => {
    const body = render(fullMatrix, {
      whatsChanged: [
        "## What's Changed",
        "* Fix the thing by @someone in https://github.com/maus-inc/mausVoice/pull/1",
        "",
        "**Full Changelog**: https://github.com/maus-inc/mausVoice/compare/a...b",
      ].join("\n"),
    });
    const whatsNewAt = body.indexOf("<summary><b>What's new</b></summary>");
    const whatsChangedAt = body.indexOf(
      "<summary><b>What's changed</b></summary>",
    );
    assert.ok(whatsNewAt >= 0 && whatsChangedAt > whatsNewAt);
    assert.match(
      body.slice(whatsNewAt, whatsChangedAt),
      /Canonical \*\*notes\*\*\./,
    );
    const technical = body.slice(whatsChangedAt);
    assert.match(technical, /## What's Changed/);
    assert.match(technical, /pull\/1/);
    assert.match(technical, /Full Changelog/);
    // The technical section must not leak above the fold.
    assert.doesNotMatch(body.slice(0, whatsChangedAt), /## What's Changed/);
  });

  it("omits What's changed when no technical notes were generated", () => {
    const body = render(fullMatrix);
    assert.doesNotMatch(body, /What's changed/);
  });

  it("treats CHANGELOG.md as the only note source", () => {
    const body = execFileSync(process.execPath, [script], {
      encoding: "utf8",
      env: releaseEnv({
        ARTIFACTS_DIR: makeArtifacts(["mac/mausVoice_0.1.6_universal.dmg"]),
        CHANGELOG_FILE: makeTempFile(
          "CHANGELOG.md",
          changelogWith("- From the changelog."),
        ),
        RELEASE_NOTES: "- A second source.",
      }),
    });
    assert.match(body, /From the changelog\./);
    assert.doesNotMatch(body, /A second source\./);
  });

  it("fails instead of falling back when the changelog entry is missing", () => {
    assert.throws(
      () =>
        execFileSync(process.execPath, [script], {
          encoding: "utf8",
          env: releaseEnv({
            ARTIFACTS_DIR: makeArtifacts(["mac/mausVoice_0.1.6_universal.dmg"]),
            CHANGELOG_FILE: makeTempFile(
              "CHANGELOG.md",
              "# Changelog\n\n## [0.1.5] - 2026-11-01\n\nOld.\n",
            ),
          }),
          stdio: "pipe",
        }),
      /no entry for 0\.1\.6/,
    );
  });
});
