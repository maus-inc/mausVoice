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
import { readFileSync } from "node:fs";
import { parseLockfile, satisfies } from "./lockfile-versions.mjs";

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

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    console.error(`zero-downgrade: cannot read ${path}`);
    process.exit(2);
  }
}

function maxVersion(versions) {
  return [...versions].sort((a, b) => {
    const pa = a.split(".").map(Number);
    const pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i += 1) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
  }).at(-1);
}

const base = parseLockfile(read(basePath));
const head = parseLockfile(read(headPath));

const auditPath = arg("--base-audit");
const advisories = auditPath ? Object.values(JSON.parse(read(auditPath)).advisories ?? {}) : [];

function carriesAdvisory(name, version) {
  return advisories.some(
    (a) => a.module_name === name && satisfies(version, a.vulnerable_versions),
  );
}

const violations = [];
for (const [name, baseVersions] of base) {
  const headVersions = head.get(name);
  if (!headVersions) continue;
  const baseMax = maxVersion(baseVersions);
  const headMax = maxVersion(headVersions);
  if (!baseMax || !headMax || headMax >= baseMax) continue;
  if (!carriesAdvisory(name, baseMax)) continue;
  violations.push(`${name}: ${baseMax} -> ${headMax}`);
}

if (violations.length > 0) {
  console.error(`zero-downgrade: ${violations.length} advisory-carrying downgrade(s):`);
  for (const line of violations) console.error(`  ${line}`);
  process.exit(1);
}
console.log("zero-downgrade: ok");
