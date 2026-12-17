// Shared classification for release artifacts.
//
// The release body and the missing-artifact guard have to agree on what a
// given file is and which architecture it serves. They read the same table
// here so a new format or a new architecture spelling is added once.

import path from "node:path";

import { walkDirectory } from "./path-walk.mjs";

const ARCH_LABELS = new Map([
  ["x86_64", "x64"],
  ["aarch64", "ARM64"],
  ["universal", "Universal (Apple Silicon + Intel)"],
  ["i686", "32-bit x86"],
  ["armv7", "ARMv7"],
  ["any", "All devices"],
]);

const ARCH_ORDER = ["universal", "x86_64", "aarch64", "i686", "armv7"];

// Within one architecture, list the manual installers before the portable
// bundle, so a reader sees the native package first.
const KIND_ORDER = [
  "dmg",
  "installer",
  "msi",
  "deb",
  "rpm",
  "appimage",
  "app",
  "apk",
];

export const archRank = (arch) => {
  const index = ARCH_ORDER.indexOf(arch);
  return index === -1 ? ARCH_ORDER.length : index;
};

export const archLabel = (arch) =>
  ARCH_LABELS.get(arch) ?? "Unknown architecture";

// Every format the bundler emits puts the architecture in a fixed position
// right before the extension. Matching there keeps a prerelease version such
// as `0.1.7-arm64.1` from being read as the architecture.
const ARCH_TOKENS = "x64|arm64|amd64|aarch64|x86|i386|i686|armhf";

const SUFFIX_ARCH_PATTERNS = [
  new RegExp(`_(${ARCH_TOKENS})\\.deb$`),
  new RegExp(`_(${ARCH_TOKENS})\\.appimage(?:\\.tar\\.gz)?$`),
  new RegExp(`_(${ARCH_TOKENS})-setup\\.(?:exe|exe\\.zip|nsis\\.zip)$`),
  new RegExp(
    `_(${ARCH_TOKENS})(?:_[a-z]{2,3}(?:-[a-z]{2,4})?)?\\.msi(?:\\.zip)?$`,
  ),
];

const ARCH_SPELLINGS = new Map([
  ["x64", "x86_64"],
  ["x86_64", "x86_64"],
  ["amd64", "x86_64"],
  ["arm64", "aarch64"],
  ["aarch64", "aarch64"],
  ["x86", "i686"],
  ["i386", "i686"],
  ["i686", "i686"],
  ["armhf", "armv7"],
]);

/**
 * Reads the processor architecture a release asset was built for.
 *
 * Returns null when the filename carries no architecture the bundler emits.
 */
export function archFromAssetName(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".dmg") || lower.endsWith(".app.tar.gz")) {
    // The macOS build is universal, so its assets name no architecture.
    return "universal";
  }
  if (lower.endsWith(".rpm")) {
    const match = /\.(x86_64|aarch64|i686|armv7hl)\.rpm$/.exec(lower);
    return match ? match[1].replace("armv7hl", "armv7") : null;
  }
  for (const pattern of SUFFIX_ARCH_PATTERNS) {
    const match = pattern.exec(lower);
    if (match) return ARCH_SPELLINGS.get(match[1]) ?? null;
  }
  return null;
}

/** Classifies a downloadable release asset, or returns null for noise. */
export function classify(fileName) {
  const lower = fileName.toLowerCase();
  const arch = archFromAssetName(fileName);
  // Detached minisign signatures are never downloadable installers, so skip
  // them so a `mausVoice_x.x.x_x64-setup.exe.sig` isn't offered as a Windows
  // installer download.
  if (lower.endsWith(".sig")) return null;
  if (lower.endsWith(".app.tar.gz"))
    return {
      platform: "macOS",
      kind: "app",
      label: "macOS app archive",
      arch,
    };
  if (lower.endsWith(".dmg"))
    return {
      platform: "macOS",
      kind: "dmg",
      label: "macOS DMG (.dmg)",
      arch,
    };
  if (lower.endsWith(".exe"))
    return {
      platform: "Windows",
      kind: "installer",
      label: "Windows installer (.exe)",
      arch,
    };
  if (lower.endsWith(".msi"))
    return {
      platform: "Windows",
      kind: "msi",
      label: "Windows MSI (.msi)",
      arch,
    };
  if (lower.endsWith(".appimage"))
    return {
      platform: "Linux",
      kind: "appimage",
      label: "Linux AppImage",
      arch,
    };
  if (lower.endsWith(".deb"))
    return { platform: "Linux", kind: "deb", label: "Linux DEB (.deb)", arch };
  if (lower.endsWith(".rpm"))
    return { platform: "Linux", kind: "rpm", label: "Linux RPM (.rpm)", arch };
  if (lower.endsWith(".apk"))
    return {
      platform: "Android",
      kind: "apk",
      label: "Android APK (.apk)",
      arch: "any",
    };
  return null;
}

/** Classified downloads, in the order the release page presents them. */
export async function collectDownloads(artifactsRoot) {
  const downloads = [];
  for (const file of await walkDirectory(artifactsRoot)) {
    const info = classify(path.basename(file));
    if (!info) continue;
    downloads.push({
      ...info,
      rel: path
        .relative(artifactsRoot, file)
        .split(path.sep)
        .join(path.posix.sep),
      basename: path.basename(file),
    });
  }
  return downloads;
}

/** platform -> arch -> downloads, each list in installer-first order. */
export function groupDownloads(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const arch = entry.arch ?? "unknown";
    if (!groups.has(entry.platform)) groups.set(entry.platform, new Map());
    const byArch = groups.get(entry.platform);
    if (!byArch.has(arch)) byArch.set(arch, []);
    byArch.get(arch).push(entry);
  }
  for (const byArch of groups.values()) {
    for (const list of byArch.values()) {
      list.sort(
        (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
      );
    }
  }
  return groups;
}
