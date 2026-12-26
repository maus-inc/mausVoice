import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { theme } from "../theme";
import {
  accent,
  activityHeatmap,
  lightSecondary,
  surfaceAlpha,
  surfaceAlphaVar,
  surfaces,
  text,
} from "./palette";

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb => {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

const luminance = (color: Rgb) => {
  const [r, g, b] = color.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: Rgb, b: Rgb) => {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
};

const blend = (foreground: Rgb, alpha: number, background: Rgb): Rgb =>
  foreground.map(
    (channel, i) => channel * alpha + background[i] * (1 - alpha),
  ) as Rgb;

describe("light material system", () => {
  it("keeps four distinct neutral tiers with white surfaces on the canvas", () => {
    const { level0, level1, level2, level3 } = surfaces.light;
    expect(new Set(Object.values(surfaces.light)).size).toBe(4);
    expect(luminance(rgb(level1))).toBeGreaterThan(luminance(rgb(level0)));
    expect(luminance(rgb(level0))).toBeGreaterThan(luminance(rgb(level2)));
    expect(luminance(rgb(level2))).toBeGreaterThan(luminance(rgb(level3)));
    for (const color of Object.values(surfaces.light)) {
      const [r, g, b] = rgb(color);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(8);
    }
  });

  it("uses the named secondary token without changing the dark scheme", () => {
    expect(theme.colorSchemes.light?.palette.secondary.main).toBe(
      lightSecondary,
    );
    expect(lightSecondary).toBe("#484A4F");
    expect(theme.colorSchemes.dark?.palette.secondary.main).toBe("#B0AEAA");
  });

  it("keeps normal secondary text and the focus ring legible on each tier", () => {
    const foreground = rgb(text.light.primary);
    const ring = rgb(accent.light.main);
    const secondary = text.light.secondary.match(
      /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/,
    );
    if (!secondary) throw new Error("Unsupported secondary text colour");
    const secondaryRgb: Rgb = [
      Number(secondary[1]),
      Number(secondary[2]),
      Number(secondary[3]),
    ];
    const secondaryAlpha = Number(secondary[4]);
    for (const color of Object.values(surfaces.light)) {
      const background = rgb(color);
      expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(blend(secondaryRgb, secondaryAlpha, background), background),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(blend(ring, 0.7, background), background),
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps startup fallbacks and mirrored CSS values aligned with the theme", () => {
    const html = readFileSync(
      new URL("../../index.html", import.meta.url),
      "utf8",
    ).toLowerCase();
    const tokens = readFileSync(
      new URL("./tokens.css", import.meta.url),
      "utf8",
    ).toLowerCase();
    expect(html).toContain(
      `var(--app-palette-level0, ${surfaces.light.level0.toLowerCase()})`,
    );
    expect(html).toContain(
      `var(--app-palette-level0, ${surfaces.dark.level0.toLowerCase()})`,
    );
    for (const [level, value] of Object.entries(surfaces.light)) {
      expect(tokens).toContain(
        `--mv-surface-light-${level.slice(-1)}: ${value.toLowerCase()};`,
      );
    }
    expect(theme.colorSchemes.light?.palette.background.default).toBe(
      surfaces.light.level0,
    );
    expect(theme.colorSchemes.light?.palette.background.paper).toBe(
      surfaces.light.level1,
    );
  });

  it("preserves the onyx ladder and the semantic activity ramp", () => {
    expect(surfaces.dark).toEqual({
      level0: "#0C0C0D",
      level1: "#161617",
      level2: "#1F1F21",
      level3: "#2A2A2C",
    });
    expect(accent.dark).toEqual({ rgb: "196, 192, 184", main: "#C4C0B8" });
    expect(activityHeatmap.light).toEqual([
      "#ECE8E1",
      "#F0DAC5",
      "#E6B38D",
      "#D88454",
      "#B75C2B",
    ]);
    expect(activityHeatmap.dark).toEqual([
      "#281C14",
      "#573822",
      "#92512F",
      "#CA6D39",
      "#EF8F50",
    ]);
  });
});

describe("surface alpha helpers", () => {
  it("shows the silent black the parameter types now block", () => {
    // parseInt reads a var() reference as NaN and NaN >> 16 is 0, so this
    // returned opaque black rather than the palette colour it named.
    // @ts-expect-error surfaceAlpha takes a literal hex, not a var() reference
    expect(surfaceAlpha("var(--app-palette-level1)", 0.5)).toBe(
      "rgba(0, 0, 0, 0.5)",
    );
    // A name without its leading dashes builds a declaration the engine drops.
    // @ts-expect-error surfaceAlphaVar takes a registered property name
    expect(surfaceAlphaVar("app-scrollbar-thumb", 0.5)).toBe(
      "color-mix(in srgb, var(app-scrollbar-thumb) 50%, transparent)",
    );
  });

  it("reads a literal and a variable each with its own helper", () => {
    expect(surfaceAlpha("#000000", 0.5)).toBe("rgba(0, 0, 0, 0.5)");
    expect(surfaceAlphaVar("--app-palette-level1", 0.62)).toBe(
      "color-mix(in srgb, var(--app-palette-level1) 62%, transparent)",
    );
  });
});
