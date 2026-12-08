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
    // The block scalar ends at the first line indented less than its own
    // content, so a glob that appears in a later step cannot satisfy the check.
    const publishBlock = /^(\s+)files: \|\n((?:\1\s+.*\n|\s*\n)*)/m.exec(
      workflow,
    );
    assert.ok(publishBlock, "release.yml has no files: list to publish");
    const globs = publishBlock[2];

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
      assert.ok(
        globs.includes(globsFor[kind]),
        `release.yml builds ${kind} artifacts but does not publish ${globsFor[kind]}`,
      );
    }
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
