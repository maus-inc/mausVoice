import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SECURE_FETCH_ALLOWED_HOSTS } from "../utils/secure-fetch-allowed-hosts.utils";

const here = dirname(fileURLToPath(import.meta.url));
// `here` is <repo>/apps/desktop/src/__tests__, so the desktop app root is two
// levels up (src/__tests__ -> src -> apps/desktop) and the repo root two more.
const desktopRoot = resolve(here, "..", "..");
const repoRoot = resolve(desktopRoot, "..", "..");

function readJson(relPath: string): unknown {
  return JSON.parse(readFileSync(resolve(desktopRoot, relPath), "utf8"));
}

/** The `allow` URLs from the `http:default` capability (plugin-http scope). */
function httpDefaultAllow(): { url: string }[] {
  const caps = readJson("src-tauri/capabilities/default.json") as {
    permissions: Array<
      string | { identifier: string; allow?: Array<{ url: string }> }
    >;
  };
  const httpDefault = caps.permissions.find(
    (p): p is { identifier: string; allow?: Array<{ url: string }> } =>
      typeof p === "object" && p !== null && p.identifier === "http:default",
  );
  return httpDefault?.allow ?? [];
}

const allowUrls = httpDefaultAllow().map((entry) => entry.url);

/** https:// host origins parsed out of the http:default allow list. */
const capabilityHosts = new Set(
  allowUrls
    .map((url) => url.replace(/\/\*\*?$/, "").replace(/:\*$/, ""))
    .filter((url) => url.startsWith("https://")),
);

const isIgnoredSourceDirectory = (entry: string): boolean =>
  entry === "node_modules" ||
  entry === "dist" ||
  entry === ".git" ||
  entry === "__tests__";

const isSourceImplementationFile = (entry: string): boolean =>
  (entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
  !entry.includes(".test.");

function collectFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (isIgnoredSourceDirectory(entry)) continue;
      collectFiles(full, acc);
    } else if (isSourceImplementationFile(entry)) {
      acc.push(full);
    }
  }
  return acc;
}

/** Every `https://api.*` host literal in desktop and workspace-package sources. */
function sourceApiHosts(): Set<string> {
  const packageRoots = readdirSync(resolve(repoRoot, "packages"))
    .map((entry) => resolve(repoRoot, "packages", entry, "src"))
    .filter((root) => statSync(root, { throwIfNoEntry: false })?.isDirectory());
  const roots = [resolve(desktopRoot, "src"), ...packageRoots];
  const hosts = new Set<string>();
  const apiRe = /https:\/\/api\.[a-z0-9.-]+/g;
  for (const root of roots) {
    for (const file of collectFiles(root)) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(apiRe)) {
        hosts.add(m[0]);
      }
    }
  }
  return hosts;
}

const apiHosts = sourceApiHosts();

// Reviewed provider families, independent of the capability under test.
const approvedHttpsHosts = new Set([
  "*.googleapis.com",
  "accounts.google.com",
  "securetoken.googleapis.com",
  "identitytoolkit.googleapis.com",
  "generativelanguage.googleapis.com",
  "*.firebaseio.com",
  "*.firebase.com",
  "*.firebaseapp.com",
  "*.firebasestorage.app",
  "api.openai.com",
  "*.openai.azure.com",
  "api.anthropic.com",
  "api.github.com",
  "api.groq.com",
  "api.cerebras.ai",
  "api.deepseek.com",
  "openrouter.ai",
  "api.elevenlabs.io",
  "api.deepgram.com",
  "api.gladia.io",
  "api.assemblyai.com",
  "streaming.assemblyai.com",
  "api.x.ai",
  "api.aldea.ai",
  "api.soniox.com",
  "mp.speechmatics.com",
  "eu1.asr.api.speechmatics.com",
  "*.stt.speech.microsoft.com",
  "*.ingest.sentry.io",
  "github.com",
  "objects.githubusercontent.com",
]);

const hasApprovedScopeComponents = (url: URL): boolean =>
  url.protocol === "https:" &&
  approvedHttpsHosts.has(url.hostname) &&
  url.username === "" &&
  url.password === "" &&
  url.port === "" &&
  (url.pathname === "/" || url.pathname === "/**") &&
  url.search === "" &&
  url.hash === "";

const isApprovedHttpScope = (scope: string): boolean => {
  try {
    return hasApprovedScopeComponents(new URL(scope));
  } catch {
    return false;
  }
};

describe("http:default capability contract", () => {
  it("routes every plaintext request through the parsed Rust private-network policy", () => {
    // Capability URL globs are hostname patterns, not CIDR. Even `10.*` would
    // permit 10.evil.example, while 169.254.* reaches cloud IMDS. Plain HTTP is
    // therefore absent here and user-configured private endpoints go through
    // private_http_request, whose Rust tests cover positive RFC1918/.local and
    // negative public-host/link-local cases.
    expect(allowUrls.filter((url) => url.startsWith("http://"))).toEqual([]);
    expect(allowUrls).not.toContain("http://10.*:*");
    expect(allowUrls).not.toContain("http://192.168.*:*");
    expect(allowUrls).not.toContain("http://169.254.*:*");
  });

  it("checks every scope against the reviewed HTTPS provider families", () => {
    expect(allowUrls.length).toBeGreaterThan(0);
    expect(allowUrls.filter((scope) => !isApprovedHttpScope(scope))).toEqual(
      [],
    );
  });

  it("keeps temporary-token destination preflight aligned with the reviewed capability hosts", () => {
    expect(new Set(SECURE_FETCH_ALLOWED_HOSTS)).toEqual(approvedHttpsHosts);
  });

  it.each([
    "http://*",
    "http://evil.com",
    "https://*.com",
    "https://*",
    "http://10.*:*",
    "http://169.254.*:*",
    "http://*.local:*",
    "https://api.openai.com.evil.com",
    "https://user:secret@api.openai.com",
    "https://api.openai.com:1234",
    "https://evil.com/**",
  ])("rejects an unapproved scope %s", (scope) => {
    expect(isApprovedHttpScope(scope)).toBe(false);
  });

  it("allows every api.* provider host via the http:default capability", () => {
    // Provider calls routed through @tauri-apps/plugin-http are executed in
    // Rust and governed by the http:default capability, NOT the webview CSP
    // connect-src. This is the capability-side mirror of the connect-src
    // contract in `../csp-connect-src.contract.test.ts` (that file's host
    // literal scan already guarantees these hosts in connect-src; this
    // guarantees them in the capability so the Rust-side fetch is permitted).
    const missing = [...apiHosts].filter((h) => !capabilityHosts.has(h));
    expect(
      missing,
      `Missing from http:default capability: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("enumerates the batch transcription providers in http:default", () => {
    // Defense-in-depth: these are the providers historically dropped from
    // connect-src (see ../csp-connect-src.contract.test.ts). Hard-coding them
    // means a refactor that stops using them as literals can't silently drop
    // the capability entry. (Their connect-src parity is asserted by the
    // canonical csp-connect-src contract test, not duplicated here.)
    for (const host of [
      "https://api.assemblyai.com",
      "https://api.gladia.io",
      "https://api.x.ai",
      "https://api.aldea.ai",
    ]) {
      expect(
        capabilityHosts.has(host),
        `${host} must be in http:default capability`,
      ).toBe(true);
    }
  });

  it("allows every non-api provider host (OpenRouter, Google Gemini, Azure STT) via http:default", () => {
    const nonApiHosts = [
      "https://openrouter.ai",
      "https://generativelanguage.googleapis.com",
      "https://streaming.assemblyai.com",
      "https://mp.speechmatics.com",
      "https://eu1.asr.api.speechmatics.com",
      "https://accounts.google.com",
      "https://identitytoolkit.googleapis.com",
      "https://securetoken.googleapis.com",
    ];
    for (const host of nonApiHosts) {
      expect(
        capabilityHosts.has(host),
        `${host} must be in http:default capability`,
      ).toBe(true);
    }

    // The `*.googleapis.com` WILDCARD is separately load-bearing and separately pinned.
    //
    // It appears exactly once above, in `approvedHttpsHosts`, which this file's own header
    // calls "Reviewed provider families, independent of the capability under test" -- a
    // filter for what to accept, not a requirement, so removing a scope cannot fail the test
    // that uses it. And every host in `nonApiHosts` is a SPECIFIC name, so deleting the
    // wildcard leaves all six in place and nothing notices.
    //
    // It matters because `assertGeminiUrl(url, false)` in `gemini.utils.ts` deliberately
    // lets an unexpected `*.googleapis.com` upload host through with a warning rather than a
    // refusal, on the stated grounds that this capability blocks the request before it leaves
    // the process. That reasoning holds only while the wildcard is here.
    expect(
      capabilityHosts.has("https://*.googleapis.com"),
      "the *.googleapis.com wildcard must be in http:default -- gemini.utils.ts relies on " +
        "the capability to block a credential-carrying request to an unexpected googleapis " +
        "host, and no other host asserted here covers that wildcard",
    ).toBe(true);
  });
});
