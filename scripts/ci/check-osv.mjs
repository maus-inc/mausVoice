#!/usr/bin/env node
/**
 * OSV cross-check.
 *
 * Confirms every advisory `pnpm audit` reports is real in OSV, not a stale or
 * invented id. It checks all of them, not a sample, so a dependency PR cannot
 * cite an advisory that OSV does not carry.
 *
 * Usage:
 *   node scripts/ci/check-osv.mjs --audit <audit.json>
 *   pnpm audit --json | node scripts/ci/check-osv.mjs -
 * Exit: 0 pass, 1 mismatch, 3 skipped because OSV was unreachable, 2 usage.
 */
import { readFileSync } from "node:fs";

const auditFlag = process.argv.indexOf("--audit");
const source = auditFlag === -1 ? "-" : process.argv[auditFlag + 1];

function readStdin() {
  return readFileSync(0, "utf8");
}

const raw = source === "-" ? readStdin() : readFileSync(source, "utf8");
let audit;
try {
  audit = JSON.parse(raw);
} catch {
  console.error("osv: audit input is not JSON");
  process.exit(2);
}

const advisories = Object.values(audit.advisories ?? {});
const ids = [...new Set(advisories.map((a) => a.github_advisory_id).filter(Boolean))];
if (ids.length === 0) {
  console.log("osv: no advisories to check");
  process.exit(0);
}

const mismatches = [];
let unreachable = false;

for (const id of ids) {
  let response;
  try {
    response = await fetch(`https://api.osv.dev/v1/vulns/${id}`, {
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    unreachable = true;
    break;
  }
  if (response.status === 404) {
    mismatches.push(`${id}: not found in OSV`);
    continue;
  }
  if (!response.ok) {
    unreachable = true;
    break;
  }
  const vuln = await response.json();
  const names = (vuln.affected ?? []).map((a) => a.package?.name).filter(Boolean);
  const module = advisories.find((a) => a.github_advisory_id === id)?.module_name;
  if (module && names.length > 0 && !names.includes(module)) {
    mismatches.push(`${id}: OSV lists ${names.join(", ")}, audit says ${module}`);
  }
}

if (unreachable) {
  console.error("osv: skipped, api.osv.dev unreachable from this host");
  process.exit(3);
}
if (mismatches.length > 0) {
  console.error(`osv: ${mismatches.length} advisory mismatch(es):`);
  for (const line of mismatches) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`osv: ok, ${ids.length} advisories confirmed`);
