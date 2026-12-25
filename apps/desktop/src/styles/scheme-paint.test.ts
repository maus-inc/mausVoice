import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { THEME_CROSSFADE_VARIABLES } from "../utils/theme-transition.utils";
import { activityHeatmapVariables } from "./palette";
import { schemePaintVariables } from "./scheme-paint";
import { shadowColorVariables } from "./shadows";

/**
 * A scheme-conditional block may only paint through a registered variable.
 *
 * A literal inside `applyStyles("dark")` or a `mode === "dark"` ternary swaps in
 * one frame while the palette fades, which is exactly what makes a theme change
 * read as abrupt on a surface the variables do not reach. The fix is always the
 * same: name the paint, emit it per scheme, register it as a `<color>`.
 */
const PAINT_PROPERTIES = new Set([
  "backgroundColor",
  "background",
  "bgcolor",
  "color",
  "boxShadow",
  "filter",
  "borderColor",
  "borderTopColor",
  "borderRightColor",
  "borderBottomColor",
  "borderLeftColor",
  "border",
  "outline",
  "fill",
  "stroke",
  "textShadow",
  "backdropFilter",
]);

/** Values that animate because they resolve to a registered custom property. */
const ANIMATED = [
  /var\(--/,
  /theme\.vars/,
  /inkVar\(/,
  /paletteMixVar\(/,
  /surfaceAlphaVar\(/,
  /hairline\./,
  /premiumSurface\./,
  /accentSurface\./,
  /raisedEdge\./,
  /insetRim\./,
  /titleBarShadow\./,
  /switchThumb\./,
  /switchTrack\./,
  /keycap(Pressed)?\./,
  /tooltipSurface\./,
];

const isAnimated = (value: string): boolean =>
  value.trim() === '"none"' || ANIMATED.some((pattern) => pattern.test(value));

/**
 * A `var(--x)` in a paint value is only proof of animation when `--x` is
 * registered. Without this, a misspelled or unregistered name passes the
 * syntax check and paints nothing, so the surface snaps in silence.
 */
const unregisteredReferences = (value: string): string[] => {
  const registered = new Set(
    THEME_CROSSFADE_VARIABLES.map((variable) => variable.name),
  );
  return [...value.matchAll(/var\((--[a-z0-9-]+)\)/g)]
    .map((match) => match[1])
    .filter((name) => !registered.has(name));
};

const SOURCE_ROOT = resolve(import.meta.dirname, "../..");
const SKIPPED_DIRECTORIES = new Set(["node_modules", "target", "dist"]);

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    if (SKIPPED_DIRECTORIES.has(entry)) return [];
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    const isSource =
      (full.endsWith(".tsx") || full.endsWith(".ts")) &&
      !full.includes(".test.") &&
      !full.endsWith(".d.ts");
    return isSource ? [full] : [];
  });

const darkBlocks = (source: string): { line: number; body: string }[] => {
  const blocks: { line: number; body: string }[] = [];
  const opener = /applyStyles\("dark",\s*\{/g;
  for (const match of source.matchAll(opener)) {
    const start = (match.index ?? 0) + match[0].length - 1;
    let depth = 0;
    let index = start;
    while (index < source.length) {
      if (source[index] === "{") depth += 1;
      if (source[index] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
      index += 1;
    }
    blocks.push({
      line: source.slice(0, match.index).split("\n").length,
      body: source.slice(start + 1, index),
    });
  }
  return blocks;
};

describe("scheme paint", () => {
  it("declares literal colours, so the registration is not dropped", () => {
    const expression = /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i;
    const offenders = schemePaintVariables
      .flatMap(({ name, light, dark }) => [
        [name, "light", light],
        [name, "dark", dark],
      ])
      .filter(([, , value]) => !expression.test(String(value)));
    expect(offenders).toEqual([]);
  });

  it("paints only through registered variables inside a dark block", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const file of sourceFiles(SOURCE_ROOT)) {
      const source = readFileSync(file, "utf8");
      for (const block of darkBlocks(source)) {
        scanned += 1;
        for (const line of block.body.split("\n")) {
          const match = line.match(/^\s*([A-Za-z]+):\s*(.+?),?$/);
          if (!match) continue;
          const [, property, value] = match;
          if (!PAINT_PROPERTIES.has(property)) continue;
          if (!isAnimated(value)) {
            offenders.push(
              `${file}:${block.line} ${property}: ${value.trim()}`,
            );
            continue;
          }
          for (const name of unregisteredReferences(value)) {
            offenders.push(
              `${file}:${block.line} ${property}: unregistered ${name}`,
            );
          }
        }
      }
    }
    // Guard that the walk actually parsed the blocks, otherwise the test
    // would pass vacuously on a rename of the helper.
    expect(scanned).toBeGreaterThan(15);
    expect(offenders).toEqual([]);
  });

  it("registers every per-scheme variable family for interpolation", () => {
    const registered = new Set(
      THEME_CROSSFADE_VARIABLES.map((variable) => variable.name),
    );
    for (const family of [
      activityHeatmapVariables,
      shadowColorVariables,
      schemePaintVariables,
    ]) {
      for (const { name } of family) {
        expect(registered.has(name), `unregistered ${name}`).toBe(true);
      }
    }
  });
});
