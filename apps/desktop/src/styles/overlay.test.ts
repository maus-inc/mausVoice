import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OVERLAY_RADIUS } from "./overlay";
import { compactDialogContainerQuery, containerQuery } from "./viewport";

const SOURCE_ROOT = resolve(import.meta.dirname, "../..");
const SKIPPED = new Set(["node_modules", "target", "dist"]);

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    if (SKIPPED.has(entry)) return [];
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });

describe("the overlay corner ladder", () => {
  const spec = readFileSync(join(SOURCE_ROOT, "DESIGN.md"), "utf8");

  it("names every rung the module defines", () => {
    for (const [rung, value] of Object.entries(OVERLAY_RADIUS)) {
      expect(
        spec,
        `${rung} rung (${value}) is missing from DESIGN.md`,
      ).toContain(`${parseInt(value, 10)} `);
    }
  });

  it("states the rung each value belongs to, not just the number", () => {
    expect(spec).toContain("10 tooltips");
    expect(spec).toContain("12 menu papers");
    expect(spec).toContain("14 cards/rows/dialogs/inputs");
  });
});

describe("container queries", () => {
  it("builds the compact dialog rung from the shared factory", () => {
    expect(compactDialogContainerQuery).toBe(containerQuery(220));
  });

  it("is never written as a raw string in a component", () => {
    // The syntax had been retyped in every dialog, and a threshold retyped per
    // call site drifts. `styles/viewport.ts` owns it, so a literal here is the
    // defect returning, and the scan fails on it rather than waiting for a
    // screenshot to disagree. All three quote shapes count, because an
    // interpolated threshold is the likeliest way to reintroduce it.
    const offenders = sourceFiles(join(SOURCE_ROOT, "src")).filter(
      (file) =>
        !file.endsWith(join("styles", "viewport.ts")) &&
        !/\.test\.tsx?$|__tests__/.test(file) &&
        /["'`]@container \(/.test(readFileSync(file, "utf8")),
    );

    expect(offenders).toEqual([]);
  });

  it("catches an interpolated container query, not just a quoted one", () => {
    const literal = "`@container (max-width: ${280}px)`";
    expect(/["'`]@container \(/.test(literal)).toBe(true);
  });
});
