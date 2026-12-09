#!/usr/bin/env node

// Fails a release when a required platform, architecture or package format is
// missing from the collected artifacts.
//
// The upload step used to use `if-no-files-found: warn`, so a matrix leg that
// produced nothing left the release green and published an incomplete set.
// This guard runs in the publish job after every artifact is downloaded and
// before the release body, updater manifest and GitHub release are built, so a
// missing target stops the run instead of shipping silently.
//
// Reads ARTIFACTS_DIR (default: dist).

import path from "node:path";

import { isDirectInvocation, runIfDirect } from "./direct-invocation.mjs";
import { archLabel, collectDownloads } from "./release-artifacts.mjs";

export { isDirectInvocation };

const KIND_LABELS = new Map([
  ["dmg", "DMG"],
  ["app", "updater archive (.app.tar.gz)"],
  ["installer", "EXE installer"],
  ["msi", "MSI installer"],
  ["deb", "DEB package"],
  ["rpm", "RPM package"],
  ["appimage", "AppImage"],
]);

/**
 * The release matrix this pipeline promises to publish. Keep it in step with
 * the `build` matrix in `.github/workflows/release.yml`; a target added there
 * and not here ships unguarded, and one removed there fails every release.
 */
export const REQUIRED_TARGETS = [
  { platform: "macOS", arch: "universal", kinds: ["dmg", "app"] },
  { platform: "Windows", arch: "x86_64", kinds: ["installer", "msi"] },
  { platform: "Windows", arch: "aarch64", kinds: ["installer", "msi"] },
  {
    platform: "Linux",
    arch: "x86_64",
    kinds: ["deb", "rpm", "appimage"],
  },
  {
    platform: "Linux",
    arch: "aarch64",
    kinds: ["deb", "rpm", "appimage"],
  },
];

/**
 * Returns one human-readable line per missing target/format.
 *
 * @param {Array<{platform: string, arch: string, kind: string}>} downloads
 * @returns {string[]}
 */
export function findMissingArtifacts(downloads) {
  const missing = [];
  for (const target of REQUIRED_TARGETS) {
    const present = downloads.filter(
      (entry) =>
        entry.platform === target.platform && entry.arch === target.arch,
    );
    for (const kind of target.kinds) {
      if (present.some((entry) => entry.kind === kind)) continue;
      missing.push(
        `${target.platform} ${archLabel(target.arch)}: ${KIND_LABELS.get(kind) ?? kind}`,
      );
    }
  }
  return missing;
}

async function main() {
  const artifactsRoot = path.resolve(process.env.ARTIFACTS_DIR ?? "dist");
  const missing = findMissingArtifacts(await collectDownloads(artifactsRoot));
  if (missing.length > 0) {
    console.error(
      `Missing required release artifacts under ${artifactsRoot}:\n` +
        missing.map((line) => `- ${line}`).join("\n"),
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `All required release artifacts are present under ${artifactsRoot}.`,
  );
}

await runIfDirect(import.meta.url, process.argv[1], main);
