#!/usr/bin/env node
/**
 * Zero-downgrade check.
 *
 * A lockfile update must not quietly move a package to an older version that an
 * advisory still covers. This compares the base and head lockfiles and fails when
 * the head resolves a lower version than the base and the base version is inside
 * an advisory's vulnerable range.
 *
 * Usage:
 *   node scripts/ci/check-zero-downgrade.mjs \
 *     --base <base-lockfile> --head <head-lockfile> [--base-audit <audit.json>]
 * Exit: 0 pass, 1 advisory-carrying downgrade, 2 usage or unreadable input.
 */
import {
  findDowngrades,
  parseLockfile,
  readFileOrExit,
  reportViolations,
} from "./lockfile-versions.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const basePath = arg("--base");
const headPath = arg("--head");
if (!basePath || !headPath) {
  console.error("usage: check-zero-downgrade.mjs --base <file> --head <file> [--base-audit <json>]");
  process.exit(2);
}

const base = parseLockfile(readFileOrExit(basePath, "zero-downgrade"));
const head = parseLockfile(readFileOrExit(headPath, "zero-downgrade"));
const auditPath = arg("--base-audit");
const advisories = auditPath
  ? Object.values(JSON.parse(readFileOrExit(auditPath, "zero-downgrade")).advisories ?? {})
  : [];

reportViolations("zero-downgrade", findDowngrades(base, head, advisories));
console.log("zero-downgrade: ok");
