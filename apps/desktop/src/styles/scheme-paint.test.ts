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
  /sliderThumb\./,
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

/** A `?` that is not optional chaining and not `??`. */
const SCHEME_TERNARY = /\?(?![.?])/;

/** A template interpolation that reads a palette role directly, so the value
 * cannot interpolate. Helper calls such as `hairline.dark(0.1)` do not match. */
const LITERAL_ROLE =
  /\$\{(surfaces|text|ink|highlight|accent|gold|onDark|lightSecondary|darkInk|chalkSolid|inkSolid)\b/;

/** Top-level `key: value` entries of an object literal body. */
const entries = (body: string): string[] => {
  const found: string[] = [];
  let depth = 0;
  let current = "";
  for (const character of body) {
    if ("{[(".includes(character)) depth += 1;
    if ("}])".includes(character)) depth -= 1;
    if (character === "," && depth === 0) {
      found.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current.trim() !== "") found.push(current);
  return found;
};

/**
 * The body with `//` and `/* *\/` comments removed. A comment at the start of an
 * entry hides the declaration behind it, and string contents may hold a `//`
 * that is part of a value.
 */
const withoutComments = (body: string): string => {
  let out = "";
  let quote: string | null = null;
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index];
    if (quote) {
      out += character;
      if (character === "\\") {
        out += body[index + 1] ?? "";
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      out += character;
      continue;
    }
    if (character === "/" && body[index + 1] === "/") {
      while (index < body.length && body[index] !== "\n") index += 1;
      out += "\n";
      continue;
    }
    if (character === "/" && body[index + 1] === "*") {
      index += 2;
      while (
        index < body.length &&
        !(body[index] === "*" && body[index + 1] === "/")
      ) {
        index += 1;
      }
      index += 1;
      out += " ";
      continue;
    }
    out += character;
  }
  return out;
};

/** A quoted selector or property key, or a bare property key. */
const KEYED = /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z]+))\s*:\s*([\s\S]+)$/;

/** A light-scheme helper read inside a dark block, which cannot interpolate. */
const OTHER_SCHEME =
  /\b(hairline|premiumSurface|accentSurface|raisedEdge|insetRim|titleBarShadow|switchThumb|switchTrack|keycap|keycapPressed|tooltipSurface)\.light\b/;

/** Every paint entry of a dark block that cannot interpolate, with the reason. */
const paintOffenders = (body: string): string[] => {
  const offenders: string[] = [];
  for (const entry of entries(withoutComments(body))) {
    const match = entry.match(KEYED);
    if (!match) continue;
    const key = match[1] ?? match[2] ?? match[3];
    const raw = match[4].trim();
    if (raw.startsWith("{")) {
      const close = raw.lastIndexOf("}");
      offenders.push(...paintOffenders(raw.slice(1, close)));
      continue;
    }
    if (!PAINT_PROPERTIES.has(key)) continue;
    const value = raw.replace(/\s+/g, " ").trim();
    if (!isAnimated(value)) {
      offenders.push(`${key}: ${value}`);
      continue;
    }
    if (SCHEME_TERNARY.test(value)) {
      offenders.push(`${key}: scheme ternary ${value}`);
      continue;
    }
    if (OTHER_SCHEME.test(value)) {
      offenders.push(`${key}: light-scheme helper in a dark block ${value}`);
      continue;
    }
    for (const name of unregisteredReferences(value)) {
      offenders.push(`${key}: unregistered ${name}`);
    }
    if (LITERAL_ROLE.test(value)) {
      offenders.push(`${key}: literal role ${value}`);
    }
  }
  return offenders;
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
        for (const offender of paintOffenders(block.body)) {
          offenders.push(`${file}:${block.line} ${offender}`);
        }
      }
    }
    // Guard that the walk actually parsed the blocks, otherwise the test
    // would pass vacuously on a rename of the helper.
    expect(scanned).toBeGreaterThan(15);
    expect(offenders).toEqual([]);
  });

  it("rejects each shape a paint can snap in, and accepts the animated ones", () => {
    // A declaration that wraps onto the next line still has to be read whole.
    expect(
      paintOffenders(`
        backgroundColor:
          surfaces.dark.level1,
      `),
    ).toEqual(["backgroundColor: surfaces.dark.level1"]);

    // A ternary over palette roles is not animated at all.
    expect(
      paintOffenders(`
        color: isDark ? surfaces.dark.level1 : surfaces.light.level1,
      `),
    ).toEqual(["color: isDark ? surfaces.dark.level1 : surfaces.light.level1"]);

    // A ternary that only reads variables still swaps in one frame.
    expect(
      paintOffenders(`
        color: isDark ? theme.vars.palette.level1 : theme.vars.palette.level2,
      `),
    ).toEqual([
      "color: scheme ternary isDark ? theme.vars.palette.level1 : theme.vars.palette.level2",
    ]);

    // One registered variable does not make the rest of the gradient animate.
    expect(
      paintOffenders(`
        background: \`linear-gradient(var(--app-solid-fill), \${surfaces.dark.level2})\`,
      `),
    ).toEqual([
      "background: literal role `linear-gradient(var(--app-solid-fill), ${surfaces.dark.level2})`",
    ]);

    // A name that is not installed paints nothing, so it snaps in silence.
    expect(
      paintOffenders(`
        color: "var(--app-palette-text-primay)",
      `),
    ).toEqual(["color: unregistered --app-palette-text-primay"]);

    // A nested selector carries its own paint, so it is walked too.
    expect(
      paintOffenders(`
        "&:hover": { border: "1px solid white" },
      `),
    ).toEqual(['border: "1px solid white"']);

    // A quoted property key is the same declaration.
    expect(
      paintOffenders(`
        "borderColor": "#ffffff",
      `),
    ).toEqual(['borderColor: "#ffffff"']);

    // A light helper read inside a dark block is a literal for this scheme.
    expect(
      paintOffenders(`
        border: \`\${hairline.light(0.1)} !important\`,
      `),
    ).toEqual([
      "border: light-scheme helper in a dark block `${hairline.light(0.1)} !important`",
    ]);

    // A comment before a declaration must not hide it.
    expect(
      paintOffenders(`
        // Dark hover treatment.
        border: "1px solid white",
      `),
    ).toEqual(['border: "1px solid white"']);

    // A block comment reads the same way.
    expect(
      paintOffenders(`
        /* Dark hover treatment. */
        boxShadow: "0 1px 2px black",
      `),
    ).toEqual(['boxShadow: "0 1px 2px black"']);

    // A `//` inside a string is part of the value, not a comment.
    expect(
      paintOffenders(`
        background: "url(https://example.test/a.png)",
      `),
    ).toEqual(['background: "url(https://example.test/a.png)"']);

    // A commented declaration that animates still passes.
    expect(
      paintOffenders(`
        // Dark hover treatment.
        border: \`\${hairline.dark(0.1)} !important\`,
        boxShadow: "none",
      `),
    ).toEqual([]);

    expect(
      paintOffenders(`
        backgroundColor: theme.vars.palette.level3,
        border: \`\${hairline.dark(0.1)} !important\`,
        boxShadow: \`\${premiumSurface.dark.rest} !important\`,
        outline: "none",
      `),
    ).toEqual([]);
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
