#!/usr/bin/env node

// Generates a polished GitHub Release body for mausVoice.
//
// Reads:
//   ARTIFACTS_DIR   - downloaded artifact root (dist/)
//   RELEASE_VERSION - e.g. 0.1.3
//   RELEASE_TAG     - e.g. mausVoice-v0.1.3
//   RELEASE_NAME    - e.g. mausVoice v0.1.3
//   RELEASE_PRERELEASE - "true" | "false"
//   RELEASE_NOTES   - optional markdown for "What's new" ("" = auto from commits)
// Writes the final markdown to stdout. RELEASE_NOTES_FILE optionally receives
// the normalized notes alone for the changelog and updater consumers.

import { promises as fs } from "node:fs";
import path from "node:path";
import {
  archLabel,
  archRank,
  collectDownloads,
  groupDownloads,
} from "./release-artifacts.mjs";
import { normalizeReleaseNotes } from "./release-notes.mjs";

const artifactsRoot = path.resolve(process.env.ARTIFACTS_DIR ?? "dist");
const version = process.env.RELEASE_VERSION ?? "";
const tag = process.env.RELEASE_TAG ?? "";
const releaseName = process.env.RELEASE_NAME ?? "";
const prerelease = process.env.RELEASE_PRERELEASE === "true";
const customNotes = process.env.RELEASE_NOTES ?? "";

const repository = process.env.GITHUB_REPOSITORY ?? "";
const [owner, repo] = repository.split("/");

// House badge chips: local SVGs under docs/assets/badges/ (black capsule,
// inner top highlight, drop shadow, Geist outlines), referenced by absolute
// raw URL so they render on release pages. The title chip (version +
// stable/pre-release channel) changes with every release, so it is a
// shields.io static badge whose values this script bakes in per run,
// styled flat black to sit next to the house badges.
const BADGE_BASE = `https://raw.githubusercontent.com/${owner}/${repo}/main/docs/assets/badges`;

// shields lets `-` act as a segment separator in static badge URLs, so
// literal dashes and underscores in the copy must be doubled.
function shieldsText(s) {
  return s.replaceAll("-", "--").replaceAll("_", "__");
}

const channelLabel = prerelease ? "pre-release" : "stable";
const versionLabel = version ? `v${version}` : tag || "release";
const CHANNEL_BADGE = `https://img.shields.io/badge/${shieldsText(versionLabel)}-${shieldsText(channelLabel)}-000000?style=flat&labelColor=000000`;

// mausVoice logo rendered from the repo so releases carry the brand mark.
const MAUSVOICE_LOGO = `https://raw.githubusercontent.com/${owner}/${repo}/main/branding/mausvoice-logo-256.png`;

// GitHub flattens release assets to their basenames, so asset URLs point at the
// basename only — never the nested artifact-directory path.
function assetUrl(basename) {
  const encoded = encodeURIComponent(basename);
  return `https://github.com/${owner}/${repo}/releases/download/${tag}/${encoded}`;
}

function markdownLink(label, url) {
  return `[${label}](${url})`;
}

// Badges and download chips live inside `<p align="center">` raw-HTML blocks.
// GitHub does not parse Markdown link syntax inside raw HTML, so a
// `[<img>](url)` here renders as literal text. Emit a real HTML anchor instead.
function badgeImage(src, alt, url, height = 40) {
  const img = `<img src="${src}" alt="${alt}" height="${height}" />`;
  return url ? `<a href="${url}">${img}</a>` : img;
}

function houseBadge(name, alt, url) {
  return badgeImage(`${BADGE_BASE}/${name}.svg`, alt, url);
}

async function autoNotes() {
  // Best effort: commits since the previous mausVoice-v* tag (or everything if none).
  // spawnSync with an args array avoids shell interpretation entirely — the
  // %(refname:short) format is otherwise parsed as a shell syntax error by /bin/sh.
  const { spawnSync } = await import("node:child_process");
  try {
    const tagsResult = spawnSync(
      "git",
      [
        "for-each-ref",
        "refs/tags/mausVoice-v*",
        "--sort=-version:refname",
        "--format=%(refname:short)",
      ],
      { encoding: "utf8" },
    );
    const prev = (tagsResult.stdout ?? "")
      .trim()
      .split("\n")
      .map((s) => s.trim())
      .find((candidate) => candidate && candidate !== tag);
    const range = prev ? `${prev}..HEAD` : "HEAD";
    const logResult = spawnSync(
      "git",
      ["log", range, "--no-merges", "--format=%s"],
      { encoding: "utf8" },
    );
    const log = (logResult.stdout ?? "").trim();
    if (!log) return null;
    return log
      .split("\n")
      .filter(Boolean)
      .map((line) => `- ${line.replace(/^[a-z]+(\([^)]*\))?:\s*/i, "")}`)
      .join("\n");
  } catch {
    return null;
  }
}

const downloads = await collectDownloads(artifactsRoot);

const githubBase = `https://github.com/${owner}/${repo}`;
const releasesUrl = `${githubBase}/releases`;
const licenceUrl = `${githubBase}/blob/main/LICENCE`;

const PLATFORM_ORDER = ["macOS", "Windows", "Linux"];
const groups = groupDownloads(downloads);
const androidApk = downloads.find(
  (entry) => entry.platform === "Android" && entry.kind === "apk",
);

const firstOfKind = (list, kind) => list.find((entry) => entry.kind === kind);

const macDownloads = groups.get("macOS");
const macArch = macDownloads
  ? [...macDownloads.keys()].sort((a, b) => archRank(a) - archRank(b))[0]
  : null;
const macList = macArch ? macDownloads.get(macArch) : [];
const macInstaller =
  firstOfKind(macList, "dmg") ?? firstOfKind(macList, "app") ?? macList[0];

/** The installer kinds a platform's chip should prefer, best first. */
const INSTALLER_PREFERENCE = {
  Windows: ["installer", "msi"],
  Linux: ["appimage", "deb", "rpm"],
  macOS: ["dmg"],
};

/** The best installer of a platform's preferred kind, or null. */
const preferredInstaller = (platform, downloads) => {
  const kinds = INSTALLER_PREFERENCE[platform] ?? [];
  for (const kind of kinds) {
    const found = firstOfKind(downloads, kind);
    if (found) return found;
  }
  return null;
};

/**
 * One chip per platform. When a platform ships more than one architecture the
 * chip opens the release page rather than a single asset, because linking a
 * generic "Windows" chip at the x64 installer would silently send an ARM64
 * user the wrong binary.
 */
function platformChip(platform, badge) {
  const byArch = groups.get(platform);
  if (!byArch) return null;
  const arches = [...byArch.keys()].sort((a, b) => archRank(a) - archRank(b));
  const installer = preferredInstaller(platform, [...byArch.values()].flat());
  const singleAsset = arches.length === 1 && installer;
  return houseBadge(
    badge,
    `Download mausVoice for ${platform} (${arches.map(archLabel).join(" and ")})`,
    singleAsset
      ? assetUrl(installer.basename)
      : `${githubBase}/releases/tag/${tag}`,
  );
}

let notes = normalizeReleaseNotes(customNotes);
if (!notes) notes = normalizeReleaseNotes(await autoNotes());
if (!notes)
  notes =
    "This release continues the mausVoice desktop line with the changes on this branch.";
if (process.env.RELEASE_NOTES_FILE) {
  const notesPath = path.resolve(process.env.RELEASE_NOTES_FILE);
  await fs.mkdir(path.dirname(notesPath), { recursive: true });
  await fs.writeFile(notesPath, notes, "utf8");
}

const downloadChips = [
  ...(macInstaller
    ? [
        houseBadge(
          "macos",
          `Download mausVoice for macOS (${archLabel(macArch)})`,
          assetUrl(macInstaller.basename),
        ),
      ]
    : []),
  ...["Windows", "Linux"]
    .map((platform) => platformChip(platform, platform.toLowerCase()))
    .filter(Boolean),
];

const body = [
  `<p align="center">`,
  `  <img src="${MAUSVOICE_LOGO}" alt="mausVoice" width="110" />`,
  `</p>`,
  "",
  `# ${releaseName} <a href="${releasesUrl}"><img src="${CHANNEL_BADGE}" alt="${versionLabel} ${channelLabel}" /></a>`,
  "",
  "Voice typing for your own machine. Dictate into any app, clean it up with AI. No account, no subscription.",
  "",
  `<p align="center">`,
  `  ${houseBadge("license", "AGPL-3.0 license", licenceUrl)}`,
  `  ${houseBadge("downloads", "Downloads for all platforms", releasesUrl)}`,
  `</p>`,
  "",
  "---",
  "",
  "<details>",
  "<summary><b>What's new</b></summary>",
  "",
  notes,
  "",
  "</details>",
  "",
  "## Downloads",
  "",
  ...(downloadChips.length
    ? [`<p align="center">`, ...downloadChips.map((b) => `  ${b}`), `</p>`, ""]
    : []),
  "| Platform | Architecture | Package |",
  "| --- | --- | --- |",
  ...PLATFORM_ORDER.flatMap((platform) => {
    const byArch = groups.get(platform);
    if (!byArch) return [];
    return [...byArch.keys()]
      .sort((a, b) => archRank(a) - archRank(b))
      .map((arch) => {
        const packages = byArch
          .get(arch)
          .filter((entry) => entry.kind !== "app")
          .map((entry) =>
            markdownLink(entry.basename, assetUrl(entry.basename)),
          )
          .join(" · ");
        return `| ${platform} | ${archLabel(arch)} | ${packages} |`;
      });
  }),
  ...(androidApk
    ? [
        `| Android | ${archLabel(androidApk.arch)} | ${markdownLink(androidApk.basename, assetUrl(androidApk.basename))} |`,
      ]
    : []),
  "",
  ...(PLATFORM_ORDER.some((platform) => !groups.has(platform))
    ? [
        "> Some platform packages may be missing if a matrix build failed. Check the run log for details.",
        "",
      ]
    : []),
  "## Installation",
  "",
  prerelease
    ? "This is an **unsigned pre-release** build for personal testing. No code signing or notarization."
    : "Unsigned, self-built binaries for personal use. No code signing or notarization.",
  "",
  '- **macOS.** The DMG is universal, so it runs natively on Apple Silicon and Intel. Right-click the `.dmg`, choose **Open**, then confirm. The first launch bypasses the "unidentified developer" warning.',
  "- **Windows.** Pick the installer that matches your processor. Settings → System → About shows **ARM-based** or **x64**. SmartScreen may warn about an unknown publisher. Click **More info → Run anyway**.",
  "- **Linux.** The `.deb` installs with `sudo dpkg -i <file>.deb` and `sudo apt-get install -f`. The `.rpm` installs with `sudo dnf install <file>.rpm` or `sudo zypper install <file>.rpm`. The AppImage runs after `chmod +x <file>.AppImage`.",
  "- **Android.** Allow installs from your file manager, open the APK, then follow the in-app permission steps. The Android app keeps your existing keyboard and does not ask to become the default input method.",
  "",
  "> An ARM64 package only runs on ARM64 systems, and an x64 package only on x64 systems. Check `uname -m` on Linux (`x86_64` or `aarch64`) before choosing.",
  "",
  "> You'll need your own transcription (Deepgram) and cleanup (Groq) API keys on first launch. Keys stay on your machine, encrypted.",
  "",
  "Grab Your [Free Groq↗](https://console.groq.com/keys) and [Free Deepgram↗](https://console.deepgram.com/) API Keys.",
  "",
  "---",
  "",
  `Found an issue? [Open one on GitHub](${githubBase}/issues). · [Repository](${githubBase}) · [License](LICENCE)`,
];

console.log(body.join("\n"));
