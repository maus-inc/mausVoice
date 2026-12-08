#!/usr/bin/env node

// Builds the Tauri v2 updater manifest (`latest.json`) from the installers a
// release run produced.
//
// Reads:
//   ARTIFACTS_DIR      - downloaded artifact root (dist/)
//   RELEASE_VERSION    - e.g. 0.1.3
//   RELEASE_TAG        - e.g. mausVoice-v0.1.3
//   RELEASE_NOTES_FILE - normalized notes shared with body/changelog
//   RELEASE_NOTES      - inline fallback for standalone invocations
//   RELEASE_PRERELEASE - "true" | "false"
//   OUTPUT_PATH        - where to write latest.json
//
// A manifest entry is only emitted for a bundle that has a matching `.sig`
// next to it. An entry without a signature is worse than a missing entry:
// the client would download the artifact and then fail signature
// verification, which surfaces to the user as a broken install rather than
// "you are up to date".

import { promises as fs } from "node:fs";
import path from "node:path";
import { isDirectInvocation, runIfDirect } from "./direct-invocation.mjs";

export { isDirectInvocation };
import { readReleaseNotes } from "./release-notes.mjs";

// Tauri resolves an installer URL by `{os}-{arch}-{installer}` first and then
// falls back to the bare `{os}-{arch}` key. The release job builds with
// `createUpdaterArtifacts: true`, which emits a *direct-sign* bundle per
// updater artifact type: Windows `.msi`/`.exe`/`.nsis.zip`, Linux `.AppImage`,
// and macOS `.app.tar.gz` (the actual updater bundle) plus `.dmg`. The `.dmg`
// is signed explicitly by the release job; the others are signed by Tauri's
// updater. Emitting the per-installer keys *and* a bare fallback makes the
// manifest correct regardless of which key Tauri prefers for a given platform.
//
// `ARCH` is one of `x86_64`, `aarch64`, `i686` or `armv7` (the updater's own
// vocabulary), not the bundler's. The bundler spells the same architecture
// differently per format (`x64` for MSI and NSIS, `amd64` for DEB and
// AppImage, `x86_64` for RPM), so every installer type carries the pattern
// that reads its architecture out of the filename. An artifact whose
// architecture cannot be read is an error rather than an entry under a guessed
// key: a mislabelled bundle would hand a user the wrong binary.
//
// `.deb`/`.rpm` are intentionally NOT listed here: Tauri v2 does not produce
// detached `.sig` files for them, so they must not appear as updater bundles
// in `latest.json` (doing so would make manifest generation reject the release
// for a missing `.deb.sig`). They are still built and published as ordinary
// release installers via the upload step.
//
// Each entry declares the filename matcher, the manifest keys it produces, and
// (for platforms that need one) the bare fallback key. `barePrecedence`
// decides which installer wins the bare fallback when several are present
// (lower number wins): MSI over NSIS, AppImage for Linux.

/** Maps a bundler architecture token to the updater's `ARCH` vocabulary. */
const UPDATER_ARCH = new Map([
  ["x64", "x86_64"],
  ["x86_64", "x86_64"],
  ["amd64", "x86_64"],
  ["arm64", "aarch64"],
  ["aarch64", "aarch64"],
  ["x86", "i686"],
  ["i386", "i686"],
  ["i686", "i686"],
  ["armhf", "armv7"],
  ["armv7", "armv7"],
]);

const universalArchs = () => ["aarch64", "x86_64"];

/**
 * Reads one bundler architecture token out of a filename.
 *
 * @throws when the token is absent or unknown. Guessing would publish a bundle
 * under a key that does not describe it.
 */
function archFromName(name, pattern) {
  const match = pattern.exec(name);
  if (!match) {
    throw new Error(
      `Cannot determine the architecture of updater bundle "${name}". ` +
        `Expected it to contain one of: ${[...UPDATER_ARCH.keys()].join(", ")}.`,
    );
  }
  const arch = UPDATER_ARCH.get(match[1].toLowerCase());
  if (!arch) {
    throw new Error(
      `Unknown architecture token "${match[1]}" in updater bundle "${name}".`,
    );
  }
  return [arch];
}

const INSTALLER_TYPES = [
  {
    id: "mac-app",
    os: "darwin",
    match: (name) => name.endsWith(".app.tar.gz"),
    // Tauri names the macOS updater bundle after the product, with no
    // architecture token, because the app is built as a universal binary.
    archs: universalArchs,
    suffix: null,
    bare: true,
    barePrecedence: 0,
  },
  {
    id: "mac-dmg",
    os: "darwin",
    match: (name) => name.toLowerCase().endsWith(".dmg"),
    archs: universalArchs,
    suffix: "dmg",
    // A DMG is a manual installer. The updater downloads and unpacks the
    // `.app.tar.gz` bundle, so a DMG must never occupy the bare key.
    bare: false,
  },
  {
    id: "win-msi",
    os: "windows",
    match: (name) =>
      name.toLowerCase().endsWith(".msi") ||
      name.toLowerCase().endsWith(".msi.zip"),
    archs: (name) => archFromName(name, /_(x64|arm64|x86)[_.-]/i),
    suffix: "msi",
    bare: true,
    barePrecedence: 0,
  },
  {
    id: "win-nsis",
    os: "windows",
    match: (name) =>
      name.toLowerCase().endsWith(".exe") ||
      name.toLowerCase().endsWith(".nsis.zip"),
    archs: (name) => archFromName(name, /_(x64|arm64|x86)[_.-]/i),
    suffix: "nsis",
    bare: true,
    barePrecedence: 1,
  },
  {
    id: "lin-appimage",
    os: "linux",
    match: (name) =>
      name.toLowerCase().endsWith(".appimage") ||
      name.toLowerCase().endsWith(".appimage.tar.gz"),
    archs: (name) =>
      archFromName(name, /_(amd64|aarch64|arm64|armhf|i386|i686)\.appimage/i),
    suffix: "appimage",
    bare: true,
    barePrecedence: 0,
  },
];

export function isPrerelease(value) {
  // "false" is a truthy string in Node, so compare explicitly.
  return value === "true";
}

export function assetUrl(repository, tag, basename) {
  // GitHub flattens release assets to their basenames, so the download URL
  // never carries the nested artifact-directory path.
  return `https://github.com/${repository}/releases/download/${encodeURIComponent(
    tag,
  )}/${encodeURIComponent(basename)}`;
}

async function collectFiles(dir) {
  const out = [];
  const queue = [dir];
  while (queue.length) {
    const current = queue.pop();
    // A directory that is gone is not an error: the artifact root itself may be
    // absent, and a matrix job that produced nothing leaves nothing to walk. Any
    // other failure means the bundles in there exist but cannot be read, and
    // treating that as an empty directory would publish a manifest missing
    // platforms rather than failing the release.
    const entries = await fs
      .readdir(current, { withFileTypes: true })
      .catch((error) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  }
  return out;
}

/**
 * Groups one installer type's bundles by updater architecture and pairs each
 * architecture with the signed bundle Tauri wrote a `.sig` beside.
 *
 * @throws when an architecture has several signed candidates (the choice would
 * be arbitrary) or a bundle's architecture cannot be read.
 */
function signedBundlesByArch(type, bundles, signatures) {
  const byArch = new Map();
  for (const file of bundles) {
    const name = path.basename(file);
    if (!type.match(name)) continue;
    for (const arch of type.archs(name)) {
      const entries = byArch.get(arch) ?? [];
      entries.push({ file, signed: signatures.has(`${file}.sig`) });
      byArch.set(arch, entries);
    }
  }

  const signed = new Map();
  const unsigned = [];
  for (const [arch, entries] of byArch) {
    const candidates = entries.filter((entry) => entry.signed);
    if (candidates.length === 0) {
      unsigned.push(...entries.map((entry) => path.basename(entry.file)));
      continue;
    }
    if (candidates.length > 1) {
      throw new Error(
        `Multiple signed ${type.id} bundles for ${arch}: ` +
          `${candidates.map((entry) => path.basename(entry.file)).join(", ")}. ` +
          "Refusing to choose which one the updater should download.",
      );
    }
    signed.set(arch, candidates[0].file);
  }
  return { signed, unsigned };
}

function platformEntry(bundle, repository, tag) {
  return {
    signature: `${bundle}.sig`,
    url: assetUrl(repository, tag, path.basename(bundle)),
  };
}

// Bare fallback candidates: `${os}-${arch}` -> { precedence, entry }. The
// lowest precedence installer present wins (see INSTALLER_TYPES).
function recordBareCandidate(bareCandidates, key, type, entry) {
  const existing = bareCandidates[key];
  if (!existing || type.barePrecedence < existing.precedence) {
    bareCandidates[key] = { precedence: type.barePrecedence, entry };
  }
}

function assertAllBundlesSigned(missing) {
  if (missing.length === 0) return;
  throw new Error(
    `Updater bundles are missing their .sig signature: ${missing.join(", ")}. ` +
      "Refusing to publish a manifest the client cannot verify.",
  );
}

/**
 * Pairs every updater bundle with the detached signature Tauri wrote beside
 * it and returns the `platforms` map for the manifest.
 *
 * @throws when a platform's bundle exists but its `.sig` is missing.
 */
export function buildPlatforms(files, { repository, tag }) {
  const bundles = files.filter((file) => !file.endsWith(".sig"));
  const signatures = new Set(files.filter((file) => file.endsWith(".sig")));

  const platforms = {};
  const bareCandidates = {};
  const missing = [];

  for (const type of INSTALLER_TYPES) {
    const { signed, unsigned } = signedBundlesByArch(type, bundles, signatures);
    missing.push(...unsigned);
    for (const [arch, bundle] of signed) {
      const entry = platformEntry(bundle, repository, tag);
      if (type.suffix) platforms[`${type.os}-${arch}-${type.suffix}`] = entry;
      if (type.bare) {
        recordBareCandidate(bareCandidates, `${type.os}-${arch}`, type, entry);
      }
    }
  }

  // Apply the bare fallbacks last so they never clobber a per-installer key.
  // Copy the entry so the shared object isn't mutated by later steps.
  for (const [bareKey, { entry }] of Object.entries(bareCandidates)) {
    platforms[bareKey] = { ...entry };
  }

  assertAllBundlesSigned(missing);
  return platforms;
}

async function main() {
  const artifactsRoot = path.resolve(process.env.ARTIFACTS_DIR ?? "dist");
  const version = process.env.RELEASE_VERSION ?? "";
  const tag = process.env.RELEASE_TAG ?? "";
  const notes = await readReleaseNotes();
  // GitHub Actions always sets GITHUB_REPOSITORY, so the fallback only applies
  // to local runs and fixture tests. It is intentionally the upstream repo
  // because shipped clients resolve latest.json from maus-inc/mausVoice — but
  // note the limitation: a fork running this script outside Actions would emit
  // download URLs pointing at upstream releases, not its own. Set
  // GITHUB_REPOSITORY explicitly when building a fork's manifest by hand.
  const repository = process.env.GITHUB_REPOSITORY ?? "maus-inc/mausVoice";
  const outputPath = path.resolve(process.env.OUTPUT_PATH ?? "latest.json");

  if (!version || !tag) {
    throw new Error("RELEASE_VERSION and RELEASE_TAG are required");
  }

  if (
    isPrerelease(process.env.RELEASE_PRERELEASE) &&
    !outputPath.endsWith("latest-beta.json")
  ) {
    // A prerelease must never reach stable-channel clients. The explicit
    // beta-channel output (latest-beta.json) is the one intentional
    // prerelease artifact and is allowed through.
    throw new Error("Refusing to build an updater manifest for a prerelease");
  }

  const files = await collectFiles(artifactsRoot);
  const platforms = buildPlatforms(files, { repository, tag });

  if (Object.keys(platforms).length === 0) {
    throw new Error(
      `No signed updater bundles found under ${artifactsRoot}. ` +
        "Expected at least one supported signed bundle (.app.tar.gz, .msi, .msi.zip, .exe, .nsis.zip, .AppImage, .AppImage.tar.gz, or .dmg) with a matching .sig; DEB/RPM are not part of the updater payload.",
    );
  }

  // The signature field carries the file's contents, not its path.
  for (const target of Object.values(platforms)) {
    target.signature = (await fs.readFile(target.signature, "utf8")).trim();
  }

  const manifest = {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms,
  };

  await fs.writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(
    `Wrote ${outputPath} for ${version} with platforms: ${Object.keys(platforms).join(", ")}`,
  );
}

await runIfDirect(import.meta.url, process.argv[1], main);
