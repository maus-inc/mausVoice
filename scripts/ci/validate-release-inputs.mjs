#!/usr/bin/env node

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Strict SemVer 2.0.0 validation for the release dispatcher. Keeping this
 * separate from the workflow makes the grammar executable and regression
 * testable instead of approximating it with a shell glob.
 *
 * Implemented as a small parser over dot-separated identifiers rather than
 * one large regular expression: each identifier rule stays readable and the
 * whole grammar stays linear with no backtracking risk.
 */
const isNumericIdentifier = (id) => /^(0|[1-9]\d*)$/.test(id);
const isBuildIdentifier = (id) => id.length > 0 && /^[0-9A-Za-z-]+$/.test(id);
const isPrereleaseIdentifier = (id) =>
  id.length > 0 &&
  (isNumericIdentifier(id) ||
    (/^[0-9A-Za-z-]+$/.test(id) && /[A-Za-z-]/.test(id)));

const splitBuild = (version) => {
  const index = version.indexOf("+");
  return {
    withoutBuild: index === -1 ? version : version.slice(0, index),
    build: index === -1 ? null : version.slice(index + 1),
  };
};

const isValidBuild = (build) =>
  build === null || build.split(".").every(isBuildIdentifier);

const splitCore = (withoutBuild) => {
  const index = withoutBuild.indexOf("-");
  return {
    core: index === -1 ? withoutBuild : withoutBuild.slice(0, index),
    prerelease: index === -1 ? null : withoutBuild.slice(index + 1),
  };
};

const parseCore = (core) => {
  const parts = core.split(".");
  if (parts.length !== 3 || !parts.every(isNumericIdentifier)) return null;
  return { major: parts[0], minor: parts[1], patch: parts[2] };
};

// SemVer numeric identifiers are unbounded. Comparing their lengths and then
// their text avoids the precision loss of Number for values above 2^53.
const compareNumericIdentifiers = (left, right) => {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

const isValidPrerelease = (prerelease) =>
  prerelease === null || prerelease.split(".").every(isPrereleaseIdentifier);

const parseSemver = (version) => {
  if (typeof version !== "string") return null;
  // A trailing newline satisfies `$` in JavaScript regexes, so reject any
  // whitespace before parsing to keep the value safe for GITHUB_OUTPUT.
  if (/\s/.test(version)) return null;
  const { withoutBuild, build } = splitBuild(version);
  if (!isValidBuild(build)) return null;
  const { core, prerelease } = splitCore(withoutBuild);
  const parsedCore = parseCore(core);
  if (!parsedCore || !isValidPrerelease(prerelease)) return null;
  return { ...parsedCore, prerelease, build };
};

export const parseReleaseVersion = (version) => parseSemver(version);

export const isStrictSemver = (version) => parseSemver(version) !== null;

export const isPrereleaseVersion = (version) =>
  parseSemver(version)?.prerelease != null;

/**
 * Return the release channel encoded by a strict SemVer version. Keeping this
 * beside the grammar gives workflow callers the same answer as dispatcher
 * validation; notably, a hyphen in build metadata does not make a prerelease.
 */
export const releaseVersionIsPrerelease = (version) => {
  if (!isStrictSemver(version)) {
    throw new Error(
      `Invalid version '${version}' (expected SemVer 2.0.0, e.g. 0.1.3 or 0.2.0-rc.1)`,
    );
  }
  return isPrereleaseVersion(version);
};

const comparePrereleaseIdentifier = (left, right) => {
  const leftNumeric = isNumericIdentifier(left);
  const rightNumeric = isNumericIdentifier(right);
  if (leftNumeric && rightNumeric) {
    return compareNumericIdentifiers(left, right);
  }
  // Numeric identifiers always have lower precedence than non-numeric ones.
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

const comparePrerelease = (left, right) => {
  if (left === null && right === null) return 0;
  // A version without a prerelease component has higher precedence.
  if (left === null) return 1;
  if (right === null) return -1;

  const leftParts = left.split(".");
  const rightParts = right.split(".");
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index];
    const b = rightParts[index];
    // A larger set of prerelease fields has higher precedence when all the
    // preceding identifiers are equal.
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const result = comparePrereleaseIdentifier(a, b);
    if (result !== 0) return result;
  }
  return 0;
};

/**
 * Compare two strict SemVer 2.0.0 versions by precedence. Build metadata is
 * ignored, as the specification requires. Throws on an invalid version rather
 * than returning a misleading order.
 */
export const compareReleaseVersions = (left, right) => {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) {
    throw new Error(
      `Cannot compare '${left}' and '${right}': both must be strict SemVer 2.0.0 versions`,
    );
  }
  for (const part of ["major", "minor", "patch"]) {
    const result = compareNumericIdentifiers(a[part], b[part]);
    if (result !== 0) return result;
  }
  return comparePrerelease(a.prerelease, b.prerelease);
};

export const releaseTagForVersion = (version) => {
  if (!isStrictSemver(version)) {
    throw new Error(
      `Invalid version '${version}' (expected SemVer 2.0.0, e.g. 0.1.3 or 0.2.0-rc.1)`,
    );
  }
  return `mausVoice-v${version}`;
};

export const releaseDmgName = (version) => {
  if (!isStrictSemver(version)) {
    throw new Error(
      `Invalid version '${version}' (expected SemVer 2.0.0, e.g. 0.1.3 or 0.2.0-rc.1)`,
    );
  }
  return `mausVoice_${version}_universal.dmg`;
};

/**
 * Resolve the tag the release will be published under. An explicit tag is
 * accepted only when it is exactly the tag the rest of the pipeline derives
 * from the version, so the release title, asset URL, cask URL and livecheck
 * cannot disagree about which tag holds this build.
 */
export const resolveReleaseTag = ({ version, tag = "" }) => {
  const expected = releaseTagForVersion(version);
  if (tag === "") return expected;
  if (typeof tag !== "string" || tag !== expected) {
    throw new Error(
      `Invalid tag '${tag}': expected '${expected}'. The tag must match the version so the cask URL and livecheck point at the same release.`,
    );
  }
  return tag;
};

export const validateReleaseInputs = ({ version, prerelease, tag = "" }) => {
  const versionIsPrerelease = releaseVersionIsPrerelease(version);
  if (prerelease !== "true" && prerelease !== "false") {
    throw new Error(
      `Invalid prerelease flag '${prerelease}' (expected literal true or false)`,
    );
  }

  if (versionIsPrerelease !== (prerelease === "true")) {
    throw new Error(
      `Version '${version}' is a ${versionIsPrerelease ? "prerelease" : "stable"} version, but the prerelease input is ${prerelease}. Set the prerelease checkbox to match the version, or the release will land in the wrong update channel.`,
    );
  }

  return {
    version,
    tag: resolveReleaseTag({ version, tag }),
    isPrerelease: versionIsPrerelease,
    dmgName: releaseDmgName(version),
  };
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const version = process.env.RELEASE_VERSION ?? "";
    const prerelease = process.env.INPUT_PRERELEASE ?? "";
    const tag = process.env.INPUT_TAG ?? "";
    const result = validateReleaseInputs({ version, prerelease, tag });
    const argument = process.argv[2];

    if (argument === undefined) {
      // Validation only.
    } else if (argument === "--print-prerelease") {
      // Workflow shell must consume this rather than guessing from a hyphen:
      // SemVer build metadata can legally contain hyphens while remaining
      // stable (for example, `1.2.3+build-foo`).
      process.stdout.write(result.isPrerelease ? "true" : "false");
    } else if (argument === "--print-tag") {
      process.stdout.write(result.tag);
    } else if (argument === "--print-dmg-name") {
      process.stdout.write(result.dmgName);
    } else if (argument === "--github-output") {
      const outputPath = process.env.GITHUB_OUTPUT;
      if (!outputPath) {
        throw new Error("GITHUB_OUTPUT is required for --github-output");
      }
      appendFileSync(
        outputPath,
        [
          `version=${result.version}`,
          `tag=${result.tag}`,
          `release_name=mausVoice v${result.version}`,
          `is_prerelease=${result.isPrerelease ? "true" : "false"}`,
          `dmg_name=${result.dmgName}`,
          "",
        ].join("\n"),
      );
    } else {
      throw new Error(`Unknown argument '${argument}'`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
