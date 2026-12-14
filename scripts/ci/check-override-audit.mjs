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
import { join } from "node:path";
import {
  findInertOverrides,
  parseLockfile,
  readFileOrExit,
  reportViolations,
} from "./lockfile-versions.mjs";

// A pin is not a defect only when it is a policy guard with a reason.
const INTENTIONAL = new Map([
  ["yaml", "floor pin: the ^1.10.0 consumer must not be forced to 2.x"],
  ["@types/react", "type pin: the renderer is compiled against React 19 types"],
]);

const rootFlag = process.argv.indexOf("--root");
const root = rootFlag === -1 ? process.cwd() : process.argv[rootFlag + 1];

const pkg = JSON.parse(readFileOrExit(join(root, "package.json"), "override-audit"));
const overrides = pkg.pnpm?.overrides ?? {};
const lock = parseLockfile(readFileOrExit(join(root, "pnpm-lock.yaml"), "override-audit"));

reportViolations("override-audit", findInertOverrides(overrides, lock, INTENTIONAL));
console.log(`override-audit: ok, ${Object.keys(overrides).length} overrides active`);
