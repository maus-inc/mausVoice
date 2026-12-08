import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareReleaseVersions,
  isPrereleaseVersion,
  isStrictSemver,
  releaseDmgName,
  releaseTagForVersion,
  releaseVersionIsPrerelease,
  resolveReleaseTag,
  validateReleaseInputs,
} from "./validate-release-inputs.mjs";

const scriptPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "validate-release-inputs.mjs",
);

describe("release dispatcher inputs", () => {
  it("accepts stable and prerelease SemVer 2.0.0 inputs on their matching channels", () => {
    assert.equal(isStrictSemver("0.1.3"), true);
    assert.equal(isStrictSemver("12.34.56-rc.1+build.7"), true);
    assert.equal(isStrictSemver("12.34.56-01a"), true);
    assert.equal(isPrereleaseVersion("0.1.3"), false);
    assert.equal(isPrereleaseVersion("12.34.56-rc.1+build.7"), true);
    assert.doesNotThrow(() =>
      validateReleaseInputs({ version: "0.1.3", prerelease: "false" }),
    );
    assert.doesNotThrow(() =>
      validateReleaseInputs({
        version: "12.34.56-rc.1+build.7",
        prerelease: "true",
      }),
    );
  });

  it("keeps hyphenated build metadata on the stable channel in the workflow command", () => {
    const version = "1.2.3+build-foo";
    assert.equal(isStrictSemver(version), true);
    assert.equal(isPrereleaseVersion(version), false);
    assert.equal(releaseVersionIsPrerelease(version), false);
    assert.doesNotThrow(() =>
      validateReleaseInputs({ version, prerelease: "false" }),
    );
    assert.throws(
      () => validateReleaseInputs({ version, prerelease: "true" }),
      /stable version, but the prerelease input is true/,
    );

    // This is the exact CLI the release workflow calls to classify a version.
    // It protects against returning to a shell `*-*` heuristic by exercising
    // the machine-readable output consumed by that shell step.
    const result = spawnSync(
      process.execPath,
      [scriptPath, "--print-prerelease"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          RELEASE_VERSION: version,
          INPUT_PRERELEASE: "false",
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "false");
    assert.equal(result.stderr, "");
  });

  it("rejects values the previous glob classified as valid version numbers", () => {
    for (const version of [
      "a",
      "1",
      "1.2",
      "01.2.3",
      "1.2.3-",
      "1.2.3-01",
      "1.2.3-rc_1",
      "1.2.3\n",
      "1.2.3 ",
      "1.2.3\t",
      "1.2.3\n1.2.4",
    ]) {
      assert.equal(isStrictSemver(version), false, version);
      assert.throws(
        () => validateReleaseInputs({ version, prerelease: "false" }),
        /Invalid version/,
        version,
      );
    }
  });

  it("rejects prerelease-channel mismatches and malformed boolean flags", () => {
    assert.throws(
      () =>
        validateReleaseInputs({ version: "0.2.0-rc.1", prerelease: "false" }),
      /prerelease input is false/,
    );
    assert.throws(
      () => validateReleaseInputs({ version: "0.2.0", prerelease: "true" }),
      /prerelease input is true/,
    );
    assert.throws(
      () => validateReleaseInputs({ version: "0.2.0", prerelease: "yes" }),
      /literal true or false/,
    );
  });

  it("resolves the tag from the version and rejects a divergent tag", () => {
    assert.equal(releaseTagForVersion("0.1.6"), "mausVoice-v0.1.6");
    assert.equal(
      releaseTagForVersion("1.2.3+build-foo"),
      "mausVoice-v1.2.3+build-foo",
    );
    assert.equal(resolveReleaseTag({ version: "0.1.6" }), "mausVoice-v0.1.6");
    assert.equal(
      resolveReleaseTag({
        version: "0.1.6",
        tag: "mausVoice-v0.1.6",
      }),
      "mausVoice-v0.1.6",
    );

    for (const tag of [
      "mausVoice-v0.1.7",
      "v0.1.6",
      "mausVoice-v0.1.6 ",
      "mausVoice-v0.1.6\n",
      'mausVoice-v0.1.6"\n',
    ]) {
      assert.throws(
        () => resolveReleaseTag({ version: "0.1.6", tag }),
        /Invalid tag/,
        JSON.stringify(tag),
      );
    }
  });

  it("names the universal DMG from the version", () => {
    assert.equal(releaseDmgName("0.1.6"), "mausVoice_0.1.6_universal.dmg");
    assert.equal(
      releaseDmgName("1.2.3-rc.1+build.7"),
      "mausVoice_1.2.3-rc.1+build.7_universal.dmg",
    );
    assert.throws(() => releaseDmgName("../0.1.6"), /Invalid version/);
  });

  it("compares SemVer precedence, including prerelease and build metadata", () => {
    assert.equal(compareReleaseVersions("0.1.6", "0.1.5"), 1);
    assert.equal(compareReleaseVersions("0.1.5", "0.1.6"), -1);
    assert.equal(compareReleaseVersions("0.1.6", "0.1.6+build"), 0);
    assert.equal(compareReleaseVersions("0.2.0-rc.1", "0.2.0"), -1);
    assert.equal(compareReleaseVersions("0.2.0", "0.2.0-rc.1"), 1);
    assert.equal(compareReleaseVersions("0.2.0-rc.1", "0.2.0-rc.2"), -1);
    assert.equal(compareReleaseVersions("0.2.0-rc.1", "0.2.0-rc.1.1"), -1);
    assert.equal(compareReleaseVersions("0.2.0-alpha", "0.2.0-beta"), -1);
    assert.equal(compareReleaseVersions("0.2.0-1", "0.2.0-alpha"), -1);
    assert.equal(
      compareReleaseVersions(
        "1.0.0-99999999999999999999",
        "1.0.0-100000000000000000000",
      ),
      -1,
    );
    assert.equal(
      compareReleaseVersions(
        "99999999999999999999.0.0",
        "100000000000000000000.0.0",
      ),
      -1,
    );
    assert.throws(
      () => compareReleaseVersions("not-a-version", "0.1.6"),
      /Cannot compare/,
    );
  });

  it("writes the validated release outputs the workflow consumes", () => {
    const directory = mkdtempSync(join(tmpdir(), "release-inputs-"));
    const outputPath = join(directory, "output");
    try {
      const result = spawnSync(
        process.execPath,
        [scriptPath, "--github-output"],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            RELEASE_VERSION: "0.1.6",
            INPUT_PRERELEASE: "false",
            INPUT_TAG: "",
            GITHUB_OUTPUT: outputPath,
          },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        readFileSync(outputPath, "utf8"),
        [
          "version=0.1.6",
          "tag=mausVoice-v0.1.6",
          "release_name=mausVoice v0.1.6",
          "is_prerelease=false",
          "dmg_name=mausVoice_0.1.6_universal.dmg",
          "",
        ].join("\n"),
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
