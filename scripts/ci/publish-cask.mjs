#!/usr/bin/env node

// Publishes a rendered cask and the tap README to the Homebrew tap repository.
// The tap is fetched from its real remote tip, checked for a downgrade or a
// conflicting checksum, then updated and verified after the push.
//
// Reads:
//   TAP_REPO      - owner/repository of the tap, e.g. maus-inc/homebrew-mausvoice
//   TAP_URL       - optional full clone URL, used by the tests
//   TAP_TOKEN     - token with contents:write on the tap
//   CASK_FILE     - path to the rendered cask
//   README_FILE   - optional path to the tap README to publish alongside it
//   VERSION       - stable SemVer, e.g. 0.1.3
//   SHA256        - hex digest of the published universal DMG
//   TAG           - release tag the DMG was published under
//   MAX_ATTEMPTS  - optional push retry count, default 3

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  compareReleaseVersions,
  isStrictSemver,
} from "./validate-release-inputs.mjs";

const CASK_PATH = "Casks/mausvoice-desktop.rb";
const README_PATH = "README.md";
const COMMIT_NAME = "mausVoice release";
const COMMIT_EMAIL = "release@maus-inc.local";
const GIT_TIMEOUT_MS = 120_000;

const fail = (message) => {
  throw new Error(message);
};

const redact = (text, token) => (token ? text.split(token).join("***") : text);

const runGit = ({
  args,
  cwd,
  token,
  network = false,
  allowFailure = false,
}) => {
  const gitArgs = [...args];
  if (network) {
    // The helper reads the token from the child environment, so the token never
    // appears in the process arguments or in a persisted remote URL.
    const helper =
      '!f() { echo "username=x-access-token"; echo "password=${TAP_TOKEN}"; }; f';
    gitArgs.unshift("-c", `credential.helper=${helper}`);
  }
  const result = spawnSync("git", gitArgs, {
    cwd,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    env: {
      ...process.env,
      TAP_TOKEN: token,
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  if (result.error) {
    fail(redact(result.error.message, token));
  }
  if (result.status !== 0 && !allowFailure) {
    const detail = (result.stderr || result.stdout || "").trim();
    fail(
      redact(
        detail || `git ${args.join(" ")} exited with status ${result.status}`,
        token,
      ),
    );
  }
  return result;
};

export const parseCaskVersion = (text) => {
  const matches = [...text.matchAll(/^  version "([^"]+)"$/gm)];
  if (matches.length !== 1) {
    fail(
      `Tap cask must contain exactly one version field, found ${matches.length}`,
    );
  }
  return matches[0][1];
};

export const parseCaskSha256 = (text) => {
  const matches = [...text.matchAll(/^  sha256 (.+)$/gm)];
  if (matches.length !== 1) {
    fail(
      `Tap cask must contain exactly one sha256 field, found ${matches.length}`,
    );
  }
  const value = matches[0][1].trim();
  if (value === ":no_check") return ":no_check";
  const quoted = /^"([0-9a-f]{64})"$/i.exec(value);
  if (!quoted) {
    fail("Tap cask sha256 is malformed; refusing to overwrite it");
  }
  return quoted[1].toLowerCase();
};

export const parseCaskTag = (text, version) => {
  const url = /^  url "([^"]+)"/m.exec(text)?.[1];
  if (!url) return null;
  if (url.includes("{{")) {
    fail("Tap cask still contains an unresolved template placeholder");
  }
  const match = /\/releases\/download\/([^/]+)\//.exec(url);
  if (!match) return null;
  return match[1].replace("#{version}", version);
};

/**
 * Decide whether the tap may be updated. A higher remote version is a
 * downgrade, an equal version with a different real digest is a conflict, and
 * an equal version with `:no_check` is the first checksum pin.
 */
export const assertRemoteCaskSafe = ({ remoteCask, version, sha256, tag }) => {
  if (!remoteCask || remoteCask.trim() === "") return "publish";
  if (!isStrictSemver(version)) {
    fail(`Release version '${version}' is not strict SemVer 2.0.0`);
  }
  const remoteVersion = parseCaskVersion(remoteCask);
  if (!isStrictSemver(remoteVersion)) {
    fail(`Tap cask version '${remoteVersion}' is not strict SemVer 2.0.0`);
  }
  const remoteSha = parseCaskSha256(remoteCask);
  const remoteTag = parseCaskTag(remoteCask, remoteVersion);
  const order = compareReleaseVersions(remoteVersion, version);

  if (order > 0) {
    fail(
      `Refusing to downgrade the tap from ${remoteVersion} to ${version}. Publish the newer release instead.`,
    );
  }
  if (order === 0) {
    if (remoteSha === sha256) {
      return remoteTag === tag ? "unchanged" : "publish";
    }
    if (remoteSha === ":no_check") {
      return "publish";
    }
    fail(
      `Tap cask already pins ${remoteVersion} with checksum ${remoteSha}, not ${sha256}. Refusing to rewrite an immutable release.`,
    );
  }
  return "publish";
};

export const isRetryablePushError = (message) => {
  if (
    /authentication failed|could not read username|permission denied|repository not found|protected branch|GH006|GH013|repository rule|\b403\b|\b404\b/i.test(
      message,
    )
  ) {
    return false;
  }
  return /non-fast-forward|fetch first/i.test(message);
};

const writeFile = (path, content) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
};

const verifyRemote = ({ cwd, token, version, sha256, tag, readmeContent }) => {
  runGit({
    args: ["fetch", "--depth", "1", "origin", "main"],
    cwd,
    token,
    network: true,
  });
  const cask = runGit({
    args: ["show", `FETCH_HEAD:${CASK_PATH}`],
    cwd,
    token,
  }).stdout;
  if (parseCaskVersion(cask) !== version) {
    fail("Post-push verification failed: the tap version does not match");
  }
  if (parseCaskSha256(cask) !== sha256) {
    fail("Post-push verification failed: the tap checksum does not match");
  }
  if (parseCaskTag(cask, version) !== tag) {
    fail("Post-push verification failed: the tap tag does not match");
  }
  if (readmeContent !== undefined) {
    const readme = runGit({
      args: ["show", `FETCH_HEAD:${README_PATH}`],
      cwd,
      token,
    }).stdout;
    if (readme !== readmeContent) {
      fail("Post-push verification failed: the tap README does not match");
    }
  }
};

const fetchTap = ({ directory, token }) =>
  runGit({
    args: ["fetch", "--depth", "1", "origin", "main"],
    cwd: directory,
    token,
    network: true,
  });

const resetTap = ({ directory, token }) =>
  runGit({
    args: ["reset", "--hard", "FETCH_HEAD"],
    cwd: directory,
    token,
  });

const prepareTap = ({ tapUrl, token, directory }) => {
  runGit({ args: ["init", "-b", "main"], cwd: directory, token });
  runGit({ args: ["remote", "add", "origin", tapUrl], cwd: directory, token });
  fetchTap({ directory, token });
  resetTap({ directory, token });
  if (
    !existsSync(join(directory, README_PATH)) ||
    !existsSync(join(directory, "Casks"))
  ) {
    fail(
      "Tap repository is not seeded: README.md and Casks/ must exist on main",
    );
  }
};

const normalizeNewlines = (text) => text.replace(/\r\n?/g, "\n");

const stageTapUpdate = ({
  directory,
  token,
  caskContent,
  readmeContent,
  version,
  sha256,
  tag,
}) => {
  const caskFile = join(directory, CASK_PATH);
  const readmeFile = join(directory, README_PATH);
  const remoteCask = existsSync(caskFile) ? readFileSync(caskFile, "utf8") : "";
  if (
    assertRemoteCaskSafe({ remoteCask, version, sha256, tag }) === "unchanged"
  ) {
    const remoteReadme = existsSync(readmeFile)
      ? readFileSync(readmeFile, "utf8")
      : undefined;
    const caskMatches =
      normalizeNewlines(remoteCask) === normalizeNewlines(caskContent);
    const readmeMatches =
      readmeContent === undefined ||
      (remoteReadme !== undefined &&
        normalizeNewlines(remoteReadme) === normalizeNewlines(readmeContent));
    if (caskMatches && readmeMatches) return "unchanged";
  }

  writeFile(caskFile, caskContent);
  if (readmeContent !== undefined) writeFile(readmeFile, readmeContent);
  runGit({ args: ["add", CASK_PATH, README_PATH], cwd: directory, token });

  const diff = runGit({
    args: ["diff", "--cached", "--quiet"],
    cwd: directory,
    token,
    allowFailure: true,
  });
  if (diff.status === 0) return "unchanged";
  if (diff.status !== 1) {
    fail("git diff --cached --quiet failed while preparing the tap update");
  }

  runGit({
    args: [
      "-c",
      `user.name=${COMMIT_NAME}`,
      "-c",
      `user.email=${COMMIT_EMAIL}`,
      "commit",
      "-m",
      `mausvoice-desktop ${version}`,
    ],
    cwd: directory,
    token,
  });
  return "committed";
};

const pushTapUpdate = ({
  directory,
  token,
  caskContent,
  readmeContent,
  version,
  sha256,
  tag,
  maxAttempts,
}) => {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const staged = stageTapUpdate({
      directory,
      token,
      caskContent,
      readmeContent,
      version,
      sha256,
      tag,
    });
    if (staged === "unchanged") {
      return { status: "unchanged", attempts: attempt };
    }

    const push = runGit({
      args: ["push", "origin", "HEAD:main"],
      cwd: directory,
      token,
      network: true,
      allowFailure: true,
    });
    if (push.status === 0) {
      verifyRemote({
        cwd: directory,
        token,
        version,
        sha256,
        tag,
        readmeContent,
      });
      return { status: "published", attempts: attempt };
    }

    const message = `${push.stderr}\n${push.stdout}`;
    if (!isRetryablePushError(message) || attempt === maxAttempts) {
      fail(
        redact(
          message.trim() || `git push exited with status ${push.status}`,
          token,
        ),
      );
    }
    fetchTap({ directory, token });
    resetTap({ directory, token });
  }
  fail("Tap update exhausted its push attempts");
};

export const syncTap = ({
  tapUrl,
  token,
  workDir,
  caskContent,
  readmeContent,
  version,
  sha256,
  tag,
  maxAttempts = 3,
}) => {
  if (!tapUrl) fail("TAP_URL or TAP_REPO is required");
  if (!token) fail("TAP_TOKEN is required");
  if (!caskContent || caskContent.trim() === "") fail("CASK_FILE is empty");
  if (!isStrictSemver(version)) {
    fail(`Release version '${version}' is not strict SemVer 2.0.0`);
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    fail("SHA256 must be a lowercase 64-character hex digest");
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    fail("MAX_ATTEMPTS must be a positive integer");
  }

  const ownsDirectory = workDir === undefined;
  const directory =
    workDir ?? mkdtempSync(join(tmpdir(), "mausvoice-homebrew-tap-"));
  try {
    prepareTap({ tapUrl, token, directory });
    return pushTapUpdate({
      directory,
      token,
      caskContent,
      readmeContent,
      version,
      sha256,
      tag,
      maxAttempts,
    });
  } finally {
    if (ownsDirectory) {
      rmSync(directory, { recursive: true, force: true });
    }
  }
};

const readRequiredFile = (path, label) => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    fail(
      `Cannot read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const env = (name, fallback = "") => process.env[name] ?? fallback;

const resolveTapUrl = () => {
  if (process.env.TAP_URL) return process.env.TAP_URL;
  if (process.env.TAP_REPO) {
    return `https://github.com/${process.env.TAP_REPO}.git`;
  }
  return "";
};

const readPublishInputs = () => {
  const readmeFile = env("README_FILE");
  return {
    tapUrl: resolveTapUrl(),
    token: env("TAP_TOKEN"),
    caskContent: readRequiredFile(env("CASK_FILE"), "CASK_FILE"),
    readmeContent: readmeFile
      ? readRequiredFile(readmeFile, "README_FILE")
      : undefined,
    version: env("VERSION"),
    sha256: env("SHA256"),
    tag: env("TAG"),
    maxAttempts: Number(env("MAX_ATTEMPTS", "3")),
  };
};

const main = () => {
  const inputs = readPublishInputs();
  const result = syncTap(inputs);
  console.log(
    `Homebrew tap ${result.status} for ${inputs.version} after ${result.attempts} attempt(s).`,
  );
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
