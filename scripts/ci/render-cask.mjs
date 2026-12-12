#!/usr/bin/env node

// Renders the Homebrew cask from its source-of-truth template in this repo,
// stamping in the release version, the computed SHA-256 of the published
// macOS DMG, and the exact release tag it was published under. Writes the
// finished cask to stdout.
//
// Reads:
//   VERSION - stable SemVer, e.g. 0.1.3
//   SHA256  - hex digest of mausVoice_<version>_universal.dmg
//   TAG     - release tag the DMG was published under (e.g. mausVoice-v0.1.3)
//   CASK_TEMPLATE - optional template path, used by the tests

import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  isStrictSemver,
  releaseVersionIsPrerelease,
  resolveReleaseTag,
} from "./validate-release-inputs.mjs";

const CASK_TOKEN = "mausvoice-desktop";
const APP_NAME = "mausVoice.app";
const HOMEPAGE = "https://maus-inc.github.io/mausVoice/";
const DOWNLOAD_BASE = "https://github.com/maus-inc/mausVoice/releases/download";
const BUNDLE_ID = "com.mausinc.desktop";
const DEFAULT_TEMPLATE = new URL(
  "../../homebrew-mausvoice/Casks/mausvoice-desktop.rb",
  import.meta.url,
);

const fail = (message) => {
  throw new Error(message);
};

const normalizeNewlines = (text) => text.replace(/\r\n?/g, "\n");

const countMatches = (text, pattern) => [...text.matchAll(pattern)].length;

const exactlyOne = (text, pattern, label) => {
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) {
    fail(
      `Cask template must contain exactly one ${label}, found ${matches.length}`,
    );
  }
  return matches[0];
};

const replaceExactlyOnce = (text, pattern, replacement, label) => {
  exactlyOne(text, pattern, label);
  return text.replace(pattern, replacement);
};

const normalizeSha256 = (sha256) => {
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256)) {
    fail("SHA256 must be a 64-character hexadecimal digest");
  }
  return sha256.toLowerCase();
};

const parseField = (text, field, pattern) => {
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) {
    fail(
      `Cask must contain exactly one ${field} field, found ${matches.length}`,
    );
  }
  return matches[0][1];
};

const parseUrl = (text) => parseField(text, "url", /^  url "([^"]+)"(?:,)?$/gm);

const parseLivecheckBlock = (text) => {
  const matches = [...text.matchAll(/^  livecheck do\n([\s\S]*?)^  end$/gm)];
  if (matches.length !== 1) {
    fail(
      `Cask must contain exactly one livecheck block, found ${matches.length}`,
    );
  }
  return matches[0][1];
};

const parseZapPaths = (text) => {
  const matches = [...text.matchAll(/^  zap trash: \[\n([\s\S]*?)^  \]$/gm)];
  if (matches.length !== 1) {
    fail(
      `Cask must contain exactly one zap trash block, found ${matches.length}`,
    );
  }
  const body = matches[0][1];
  const paths = [];
  for (const line of body.split("\n")) {
    if (line.trim() === "") continue;
    const match = /^ {4}"([^"]+)",?$/.exec(line);
    if (!match) {
      fail(
        `Cask zap block contains an unexpected line: ${JSON.stringify(line)}`,
      );
    }
    paths.push(match[1]);
  }
  if (paths.length === 0) {
    fail("Cask zap block must remove at least one app-specific path");
  }
  return paths;
};

const validateZapPath = (path) => {
  if (!path.startsWith("~/Library/")) {
    fail(`Cask zap path '${path}' must stay under ~/Library/`);
  }
  if (!path.includes(BUNDLE_ID)) {
    fail(
      `Cask zap path '${path}' must name the app identifier ${BUNDLE_ID}; refusing to remove unrelated user data`,
    );
  }
  if (
    /[*?\[\]{}]/.test(path) ||
    path.includes("..") ||
    path.includes("$") ||
    path.includes("`") ||
    path.includes("#") ||
    path.includes("@") ||
    path.includes("\\")
  ) {
    fail(`Cask zap path '${path}' contains an unsafe character`);
  }
};

const validateZapPaths = (text) => {
  const paths = parseZapPaths(text);
  const seen = new Set();
  for (const path of paths) {
    validateZapPath(path);
    if (seen.has(path)) fail(`Cask zap path '${path}' is duplicated`);
    seen.add(path);
  }
  return paths;
};

const validateLivecheck = (text) => {
  const block = parseLivecheckBlock(text);
  if (block.includes("releases.atom")) {
    fail(
      "Cask livecheck must not use the releases Atom feed, because it includes prereleases",
    );
  }
  if (!block.includes("url :url")) {
    fail("Cask livecheck must check the cask URL with `url :url`");
  }
  if (!block.includes("strategy :github_latest")) {
    fail(
      "Cask livecheck must use `strategy :github_latest` so GitHub's latest stable release is checked",
    );
  }
  if (!block.includes("regex")) {
    fail("Cask livecheck must restrict the tag with a regex");
  }
};

const validateCommonFields = (text) => {
  const token = parseField(text, "cask token", /^cask "([^"]+)" do$/gm);
  if (token !== CASK_TOKEN) {
    fail(`Cask token must be '${CASK_TOKEN}', found '${token}'`);
  }
  const name = parseField(text, "name", /^  name "([^"]+)"$/gm);
  if (name.trim() === "") fail("Cask name must not be empty");
  const desc = parseField(text, "desc", /^  desc "([^"]+)"$/gm);
  if (desc.length < 1 || desc.length > 80) {
    fail("Cask desc must be between 1 and 80 characters");
  }
  if (desc.includes("\n")) fail("Cask desc must be a single line");
  const homepage = parseField(text, "homepage", /^  homepage "([^"]+)"$/gm);
  if (homepage !== HOMEPAGE) {
    fail(`Cask homepage must be '${HOMEPAGE}', found '${homepage}'`);
  }
  const app = parseField(text, "app", /^  app "([^"]+)"$/gm);
  if (app !== APP_NAME) {
    fail(`Cask app must be '${APP_NAME}', found '${app}'`);
  }
  parseField(
    text,
    "depends_on macos",
    /^  depends_on macos: "(>= :[a-z]+)"$/gm,
  );
  validateLivecheck(text);
  validateZapPaths(text);
};

export const validateCaskTemplate = (template) => {
  const text = normalizeNewlines(template);
  if (text.trim() === "") fail("Cask template is empty");
  if (!text.endsWith("\n")) fail("Cask template must end with a newline");

  exactlyOne(text, /^  version ".*"$/gm, "version line");
  exactlyOne(text, /^  sha256 .*$/gm, "sha256 line");
  parseUrl(text);
  exactlyOne(
    text,
    /^      verified: "github\.com\/maus-inc\/mausVoice"$/gm,
    "verified field",
  );

  const placeholders = [...text.matchAll(/\{\{[^}]+\}\}/g)].map(
    (match) => match[0],
  );
  if (placeholders.length !== 1 || placeholders[0] !== "{{tag}}") {
    fail(
      `Cask template must contain exactly one {{tag}} placeholder, found ${JSON.stringify(placeholders)}`,
    );
  }

  const url = parseUrl(text);
  if (url !== `${DOWNLOAD_BASE}/{{tag}}/mausVoice_#{version}_universal.dmg`) {
    fail(
      `Cask url must be '${DOWNLOAD_BASE}/{{tag}}/mausVoice_#{version}_universal.dmg', found '${url}'`,
    );
  }

  if (!text.includes("sha256 :no_check")) {
    fail(
      "Cask template must carry the `sha256 :no_check` placeholder; the release workflow stamps the real digest",
    );
  }

  validateCommonFields(text);
  return text;
};

export const validateRenderedCask = ({ cask, version, sha256, tag }) => {
  const text = normalizeNewlines(cask);
  if (text.trim() === "") fail("Rendered cask is empty");
  if (!text.endsWith("\n")) fail("Rendered cask must end with a newline");

  if (countMatches(text, /\{\{[^}]+\}\}/g) !== 0) {
    fail("Rendered cask still contains an unresolved template placeholder");
  }
  if (text.includes(":no_check")) {
    fail("Rendered cask still contains ':no_check'; refusing to publish");
  }

  const renderedVersion = parseField(
    text,
    "version",
    /^  version "([^"]+)"$/gm,
  );
  if (renderedVersion !== version) {
    fail(
      `Rendered cask version '${renderedVersion}' does not match the release version '${version}'`,
    );
  }

  const renderedSha = parseField(text, "sha256", /^  sha256 "([^"]+)"$/gm);
  if (renderedSha !== sha256) {
    fail(
      `Rendered cask sha256 '${renderedSha}' does not match the release digest '${sha256}'`,
    );
  }
  if (!/^[0-9a-f]{64}$/.test(renderedSha)) {
    fail("Rendered cask sha256 must be a lowercase 64-character hex digest");
  }

  const url = parseUrl(text);
  const expectedUrl = `${DOWNLOAD_BASE}/${tag}/mausVoice_#{version}_universal.dmg`;
  if (url !== expectedUrl) {
    fail(`Rendered cask url must be '${expectedUrl}', found '${url}'`);
  }
  const resolvedUrl = url.replace("#{version}", version);
  const expectedResolvedUrl = `${DOWNLOAD_BASE}/${tag}/mausVoice_${version}_universal.dmg`;
  if (resolvedUrl !== expectedResolvedUrl) {
    fail(
      `Rendered cask url resolves to '${resolvedUrl}', expected '${expectedResolvedUrl}'`,
    );
  }

  validateCommonFields(text);
  return text;
};

export const renderCask = ({ template, version, sha256, tag }) => {
  if (!isStrictSemver(version)) {
    fail(`VERSION must be strict SemVer 2.0.0, e.g. 0.1.3 (got '${version}')`);
  }
  if (releaseVersionIsPrerelease(version)) {
    fail(
      `VERSION '${version}' is a prerelease; the stable Homebrew cask must not point at a prerelease`,
    );
  }
  const resolvedTag = resolveReleaseTag({ version, tag });
  const digest = normalizeSha256(sha256);
  const source = validateCaskTemplate(template);

  let rendered = replaceExactlyOnce(
    source,
    /^  version ".*"$/gm,
    `  version "${version}"`,
    "version line",
  );
  rendered = replaceExactlyOnce(
    rendered,
    /^  sha256 .*$/gm,
    `  sha256 "${digest}"`,
    "sha256 line",
  );
  if (countMatches(rendered, /\{\{tag\}\}/g) !== 1) {
    fail("Cask template must contain exactly one {{tag}} placeholder");
  }
  rendered = rendered.replaceAll("{{tag}}", resolvedTag);

  return validateRenderedCask({
    cask: rendered,
    version,
    sha256: digest,
    tag: resolvedTag,
  });
};

const main = () => {
  const templatePath =
    process.env.CASK_TEMPLATE ?? fileURLToPath(DEFAULT_TEMPLATE);
  let template;
  try {
    template = readFileSync(templatePath, "utf8");
  } catch (error) {
    fail(
      `Cannot read the cask template at ${templatePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const rendered = renderCask({
    template,
    version: process.env.VERSION ?? "",
    sha256: process.env.SHA256 ?? "",
    tag: process.env.TAG ?? "",
  });
  process.stdout.write(rendered);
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
