import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  REQUIRED_TARGETS,
  findMissingArtifacts,
} from "./verify-release-artifacts.mjs";
import { classify } from "./release-artifacts.mjs";

const entry = (name) => ({ ...classify(name), basename: name });

const fullMatrix = [
  "mausVoice_0.1.6_universal.dmg",
  "mausVoice.app.tar.gz",
  "mausVoice_0.1.6_x64-setup.exe",
  "mausVoice_0.1.6_x64_en-US.msi",
  "mausVoice_0.1.6_arm64-setup.exe",
  "mausVoice_0.1.6_arm64_en-US.msi",
  "mausVoice_0.1.6_amd64.deb",
  "mausVoice-0.1.6-1.x86_64.rpm",
  "mausVoice_0.1.6_amd64.AppImage",
  "mausVoice_0.1.6_arm64.deb",
  "mausVoice-0.1.6-1.aarch64.rpm",
  "mausVoice_0.1.6_aarch64.AppImage",
].map(entry);

/**
 * The globs in release.yml's publication list.
 *
 * The block scalar ends at the first line indented less than its own content,
 * so a glob that appears in a later step cannot satisfy the check.
 */
function publishGlobs(workflow) {
  const block = /^(\s+)files: \|\n((?:\1\s+.*\n|\s*\n)*)/m.exec(workflow);
  if (!block) return [];
  return block[2]
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

describe("required release artifact guard", () => {
  it("passes the complete matrix", () => {
    assert.deepEqual(findMissingArtifacts(fullMatrix), []);
  });

  it("reports one missing format without flagging the rest", () => {
    const withoutArmRpm = fullMatrix.filter(
      (artifact) => artifact.basename !== "mausVoice-0.1.6-1.aarch64.rpm",
    );
    assert.deepEqual(findMissingArtifacts(withoutArmRpm), [
      "Linux ARM64: RPM package",
    ]);
  });

  it("reports every format missing for a whole architecture", () => {
    const withoutArmWindows = fullMatrix.filter(
      (artifact) =>
        !(artifact.platform === "Windows" && artifact.arch === "aarch64"),
    );
    assert.deepEqual(findMissingArtifacts(withoutArmWindows), [
      "Windows ARM64: EXE installer",
      "Windows ARM64: MSI installer",
    ]);
  });

  it("fails an x64-only release, which is the regression this guard exists for", () => {
    const x64Only = fullMatrix.filter(
      (artifact) => artifact.arch !== "aarch64",
    );
    const missing = findMissingArtifacts(x64Only);
    assert.ok(
      missing.some((line) => line.startsWith("Windows ARM64")),
      "an ARM64-less release must be refused",
    );
    assert.ok(missing.some((line) => line.startsWith("Linux ARM64")));
  });

  it("publishes every kind the completeness guard requires", () => {
    // The guard reads the downloaded artifacts, so it stays green while the
    // release step uploads a narrower set. That is how the RPM check passed
    // for a matrix that built RPMs and never published them.
    const workflow = readFileSync(
      new URL("../../.github/workflows/release.yml", import.meta.url),
      "utf8",
    );
    const lines = publishGlobs(workflow);
    assert.ok(lines.length > 0, "release.yml has no files: list to publish");

    const globsFor = {
      dmg: "dist/**/*.dmg",
      app: "dist/**/*.app.tar.gz",
      installer: "dist/**/*.exe",
      msi: "dist/**/*.msi",
      deb: "dist/**/*.deb",
      rpm: "dist/**/*.rpm",
      appimage: "dist/**/*.AppImage",
    };
    for (const kind of new Set(REQUIRED_TARGETS.flatMap((t) => t.kinds))) {
      // Exact membership: `dist/**/*.AppImage.tar.gz` contains the AppImage
      // glob as a substring, so a removed glob would still pass a substring
      // test.
      assert.ok(
        lines.includes(globsFor[kind]),
        `release.yml builds ${kind} artifacts but does not publish ${globsFor[kind]}`,
      );
    }
  });

  it("fails when a required publication glob is removed", () => {
    const workflow = readFileSync(
      new URL("../../.github/workflows/release.yml", import.meta.url),
      "utf8",
    );
    for (const glob of ["dist/**/*.AppImage", "dist/**/*.msi"]) {
      const mutated = workflow
        .split("\n")
        .filter((line) => line.trim() !== glob)
        .join("\n");
      assert.ok(
        !publishGlobs(mutated).includes(glob),
        `removing ${glob} must leave the guard without it`,
      );
    }
  });

  it("reads the architecture from the suffix, not a prerelease version", () => {
    // `0.1.7-arm64.1` carries an architecture-looking token inside the version,
    // so a loose substring match labels the x64 package ARM64 and blocks the
    // release as missing.
    assert.equal(classify("mausVoice_0.1.7-arm64.1_amd64.deb").arch, "x86_64");
    assert.equal(classify("mausVoice_0.1.7-arm64.1_arm64.deb").arch, "aarch64");
    assert.equal(
      classify("mausVoice_0.1.7-arm64.1_x64-setup.exe").arch,
      "x86_64",
    );
    assert.equal(
      classify("mausVoice_0.1.7-arm64.1_x64_en-US.msi").arch,
      "x86_64",
    );
    assert.deepEqual(
      findMissingArtifacts(
        fullMatrix.map((entry) => ({
          ...entry,
          basename: entry.basename.replace("0.1.6", "0.1.7-arm64.1"),
        })),
      ),
      [],
    );
  });

  it("requires a package for every architecture the matrix declares", () => {
    // A target that gains a kind in the workflow but not here would ship
    // unguarded, so the declared set is pinned rather than inferred.
    assert.deepEqual(
      REQUIRED_TARGETS.map((target) => `${target.platform}-${target.arch}`),
      [
        "macOS-universal",
        "Windows-x86_64",
        "Windows-aarch64",
        "Linux-x86_64",
        "Linux-aarch64",
      ],
    );
  });
});
