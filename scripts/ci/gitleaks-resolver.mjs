// Resolves the gitleaks binary the secret-scan tests run.
//
// Neither the scanner nor git is resolved through PATH, because a scan that
// picks up a binary from an attacker-writable directory proves nothing (S4036).
// The trusted install paths come first. A caller-named binary is accepted only
// when its SHA-256 matches the pin below, which is the digest of
// `system/tools/bin/gitleaks` 8.18.0 on `vendor/sandbox-toolchain`, so a
// restricted sandbox can run the live phase without sudo.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

export const GITLEAKS_CANDIDATES = [
  "/usr/local/bin/gitleaks",
  "/usr/bin/gitleaks",
  "/opt/homebrew/bin/gitleaks",
];

export const GITLEAKS_VENDORED_SHA256 =
  "1fac68c9568f1c45a055738d9829dd354c49eccb52781d4546ec2f5a46fed692";

export const GITLEAKS_ENV_VAR = "MAUSVOICE_GITLEAKS_BIN";

export class GitleaksResolutionError extends Error {}

const runVersion = (path) => execFileSync(path, ["version"]);

/**
 * Returns a runnable gitleaks path, or null when none is available.
 *
 * Throws GitleaksResolutionError when the caller named a binary that must not
 * be used. Falling back to null there would hide a misconfiguration and let the
 * caller read the skip as "no scanner on this host".
 */
export function resolveGitleaks({
  env = process.env,
  candidates = GITLEAKS_CANDIDATES,
  run = runVersion,
} = {}) {
  for (const candidate of candidates) {
    try {
      run(candidate);
      return candidate;
    } catch {
      // try the next allowlisted absolute path
    }
  }

  const vendored = env[GITLEAKS_ENV_VAR];
  if (!vendored) return null;
  if (!isAbsolute(vendored))
    throw new GitleaksResolutionError(
      `${GITLEAKS_ENV_VAR} must be an absolute path, got ${vendored}.`,
    );

  let actual;
  try {
    actual = createHash("sha256").update(readFileSync(vendored)).digest("hex");
  } catch (err) {
    throw new GitleaksResolutionError(
      `${GITLEAKS_ENV_VAR} is not readable: ${err.message}`,
    );
  }
  if (actual !== GITLEAKS_VENDORED_SHA256)
    throw new GitleaksResolutionError(
      `${GITLEAKS_ENV_VAR} does not match the pinned digest.\n` +
        `  expected ${GITLEAKS_VENDORED_SHA256}\n  actual   ${actual}\n` +
        `Unset it to fall back to the system paths.`,
    );

  try {
    run(vendored);
  } catch (err) {
    throw new GitleaksResolutionError(
      `${GITLEAKS_ENV_VAR} does not run: ${err.message}`,
    );
  }
  return vendored;
}
