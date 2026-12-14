#!/usr/bin/env node
/**
 * Override audit.
 *
 * An override is a guard. When the parent it guards is upgraded, the guard stops
 * changing anything and should be pruned. This check fails when an override is inert:
 * a resolved version still matches its selector (it did not take effect), or no
 * resolved version matches its target (nothing is left to force).
 *
 * Intentional pins are exempt and named below with their reason.
 *
 * Usage: node scripts/ci/check-override-audit.mjs [--root <dir>]
 * Exit: 0 pass, 1 inert override(s), 2 usage or unreadable input.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  packageOf,
  parseLockfile,
  satisfies,
  selectorOf,
} from "./lockfile-versions.mjs";

// A pin is not a defect only when it is a policy guard with a reason.
const INTENTIONAL = new Map([
  ["yaml", "floor pin: the ^1.10.0 consumer must not be forced to 2.x"],
  ["@types/react", "type pin: the renderer is compiled against React 19 types"],
]);

const rootFlag = process.argv.indexOf("--root");
const root = rootFlag === -1 ? process.cwd() : process.argv[rootFlag + 1];

function read(path) {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    console.error(`override-audit: cannot read ${path}`);
    process.exit(2);
  }
}

const pkg = JSON.parse(read("package.json"));
const overrides = pkg.pnpm?.overrides ?? {};
const lock = parseLockfile(read("pnpm-lock.yaml"));

const violations = [];
for (const [key, target] of Object.entries(overrides)) {
  const name = packageOf(key);
  if (INTENTIONAL.has(name)) continue;
  const resolved = lock.get(name);
  if (!resolved) continue;

  const selector = selectorOf(key);
  for (const version of resolved) {
    if (satisfies(version, selector)) {
      violations.push(`${key}: resolved ${name}@${version} still matches the selector`);
    }
  }
  if (![...resolved].some((version) => satisfies(version, target))) {
    violations.push(`${key}: no resolved ${name} version matches the target ${target}`);
  }
}

if (violations.length > 0) {
  console.error(`override-audit: ${violations.length} inert override(s):`);
  for (const line of violations) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`override-audit: ok, ${Object.keys(overrides).length} overrides active`);
