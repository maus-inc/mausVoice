import type { Theme } from "@mui/material/styles";
import { describe, expect, it } from "vitest";
import { theme } from "../theme";
import {
  accentSurface,
  insetRim,
  parseShadowLayers,
  premiumSurface,
  raisedEdge,
  shadowRecipes,
  shadowColorVariables,
  switchThumb,
  switchTrack,
  titleBarShadow,
  tooltipSurface,
  type ShadowLayer,
} from "./shadows";

/** The recipes the variables carry. The exported tokens are `var()` references. */
const surface = {
  light: {
    rest: shadowRecipes.rest.light,
    hover: shadowRecipes.hover.light,
    active: shadowRecipes.active.light,
    selected: shadowRecipes.selected.light,
  },
  dark: {
    rest: shadowRecipes.rest.dark,
    hover: shadowRecipes.hover.dark,
    active: shadowRecipes.active.dark,
    selected: shadowRecipes.selected.dark,
  },
} as const;
const rim = shadowRecipes.rim;
const titleBar = shadowRecipes.titleBar;
const accentRecipe = shadowRecipes.accent;
const raisedRecipe = shadowRecipes.raised;

/**
 * Contract tests for the layered-surface shadow language (DESIGN.md:
 * "premiumSurface = 2px inner top highlight (emboss) + multi-stop soft drop
 * shadow").
 *
 * The language is pinned in two layers:
 * - structural invariants (shared geometry across modes, scheme ink tinting,
 *   the rest/hover/active/selected ramp) — these are the design and must not
 *   change with tuning;
 * - the named tuning tables below, one per owner, so iterative visual tuning
 *   edits a single table instead of scattered literals (A14: light emboss,
 *   A16: mirrored light drops).
 *
 * Tokens are parsed with shadows.ts's own `parseShadowLayers` rather than a
 * test-local regex, so a change to the token syntax fails loudly here with
 * the offending token instead of silently breaking assertions.
 */

// ---- Pinned tuning values (edit these tables when tuning, not the tests) ----

/** Emboss by scheme; active = [press, rim]. */
const embossAlphas = {
  light: {
    rest: [0.28, 0.08],
    hover: [0.4, 0.12],
    active: [0.06, 0.18],
    selected: [0.18, 0.06],
  },
  dark: {
    rest: [0.08, 0.03],
    hover: [0.12, 0.05],
    active: [0.45, 0.04],
    selected: [0.14, 0.05],
  },
} as const;

/** Drop alphas per state; light mirrors dark's stop geometry (A16). */
const dropAlphas = {
  light: {
    rest: [0.06, 0.06, 0.035],
    hover: [0.08, 0.09, 0.06],
    active: [0.06],
    selected: [0.12, 0.14],
  },
  dark: {
    rest: [0.35, 0.35, 0.28],
    hover: [0.4, 0.42, 0.35],
    active: [0.35],
    selected: [0.4, 0.45],
  },
} as const;

/** Title bar: one bottom rim that catches light, no drop. */
const titleBarAlphas = {
  light: [0.5],
  dark: [0.07],
} as const;

/** Accent CTA: [1px rim, 2px halo, accent drop]. */
const accentAlphas = {
  light: [0.28, 0.1, 0.35],
  dark: [0.28, 0.1, 0.35],
} as const;

const modes = ["light", "dark"] as const;
const states = ["rest", "hover", "active", "selected"] as const;

const otherMode = (mode: (typeof modes)[number]) =>
  mode === "light" ? "dark" : "light";

const insets = (token: string) =>
  parseShadowLayers(token).filter((layer) => layer.inset);
const drops = (token: string) =>
  parseShadowLayers(token).filter((layer) => !layer.inset);
const alphas = (layers: ShadowLayer[]) => layers.map((layer) => layer.alpha);
const geometry = (layers: ShadowLayer[]) =>
  layers.map(({ offsetX, offsetY, blur }) => [offsetX, offsetY, blur]);
const rgb = (layer: ShadowLayer) => `${layer.r}, ${layer.g}, ${layer.b}`;

describe("premiumSurface: one language, two modes", () => {
  it.each(states)(
    "%s has the same emboss rows and drop stops in both modes",
    (state) => {
      const light = parseShadowLayers(surface.light[state]);
      const dark = parseShadowLayers(surface.dark[state]);
      // Layer order is stable: emboss insets first, drops after.
      expect(light.map((layer) => layer.inset)).toEqual(
        dark.map((layer) => layer.inset),
      );
      // Emboss rows: 1px crisp rim + 2px halo, always from the top. Active
      // leads with the press inset instead, so the rim is second there.
      for (const mode of modes) {
        const ls = insets(surface[mode][state]);
        const rim = ls[state === "active" ? 1 : 0];
        const other = ls[state === "active" ? 0 : 1];
        expect([rim.offsetX, rim.offsetY, rim.blur]).toEqual([0, 1, 0]);
        expect([other.offsetX, other.offsetY]).toEqual([0, 2]);
      }
      // Drop stops mirror each other exactly (A16).
      expect(geometry(drops(surface.light[state]))).toEqual(
        geometry(drops(surface.dark[state])),
      );
    },
  );

  it("pins the tuned alphas per state and mode", () => {
    for (const mode of modes) {
      for (const state of states) {
        expect(alphas(insets(surface[mode][state]))).toEqual(
          embossAlphas[mode][state],
        );
        expect(alphas(drops(surface[mode][state]))).toEqual(
          dropAlphas[mode][state],
        );
      }
    }
  });

  it.each(states)(
    "%s casts neutral ink in light and neutral black in dark",
    (state) => {
      for (const drop of drops(surface.light[state])) {
        expect(rgb(drop)).toBe("28, 29, 32");
      }
      for (const drop of drops(surface.dark[state])) {
        expect(rgb(drop)).toBe("0, 0, 0");
      }
    },
  );

  it("emboss rows are white in both modes; the press inset uses the scheme ink", () => {
    for (const mode of modes) {
      for (const state of states) {
        const ls = insets(surface[mode][state]);
        expect(rgb(ls[state === "active" ? 1 : 0])).toBe("255, 255, 255");
      }
    }
    expect(rgb(insets(surface.light.active)[0])).toBe("28, 29, 32");
    expect(rgb(insets(surface.dark.active)[0])).toBe("0, 0, 0");
  });

  it("ramps per state like dark: hover lifts, active collapses, selected is heaviest", () => {
    for (const mode of modes) {
      const rest = alphas(drops(surface[mode].rest));
      const hover = alphas(drops(surface[mode].hover));
      const active = alphas(drops(surface[mode].active));
      const selected = alphas(drops(surface[mode].selected));
      expect(rest).toHaveLength(3);
      expect(hover).toHaveLength(3);
      expect(active).toHaveLength(1);
      expect(selected).toHaveLength(2);
      for (let i = 0; i < 3; i++) expect(hover[i]).toBeGreaterThan(rest[i]);
      expect(active[0]).toBeLessThanOrEqual(rest[0]);
      expect(selected[0]).toBeGreaterThan(rest[0]);
      expect(selected[1]).toBeGreaterThan(rest[1]);
    }
  });
});

describe("titleBarShadow", () => {
  it("shares one structure across modes: a bottom rim and no drop", () => {
    const light = parseShadowLayers(titleBar.light);
    const dark = parseShadowLayers(titleBar.dark);
    expect(geometry(light)).toEqual(geometry(dark));
    // No drop layer in either mode. The bar is the plane the content is
    // recessed into, so it must not throw a shadow down onto that content.
    expect(light.map((layer) => layer.inset)).toEqual([true]);
    expect([light[0].offsetX, light[0].offsetY]).toEqual([0, -1]);
  });

  it("pins the tuned alphas and catches white light in both modes", () => {
    for (const mode of modes) {
      const layers = parseShadowLayers(titleBar[mode]);
      expect(alphas(layers)).toEqual(titleBarAlphas[mode]);
      expect(rgb(layers[0])).toBe("255, 255, 255");
    }
  });
});

describe("insetRim", () => {
  it("is the emboss premiumSurface rests on, so the two cannot drift", () => {
    expect(parseShadowLayers(rim.light)).toEqual(
      insets(surface.light.rest).slice(0, 2),
    );
    expect(parseShadowLayers(rim.dark)).toEqual(
      insets(surface.dark.rest).slice(0, 2),
    );
  });

  it("is a rim only, with nothing falling outside the surface", () => {
    for (const mode of modes) {
      const layers = parseShadowLayers(rim[mode]);
      expect(layers.every((layer) => layer.inset)).toBe(true);
      expect(geometry(layers)).toEqual([
        [0, 1, 0],
        [0, 2, 0],
      ]);
    }
  });
});

describe("raisedEdge", () => {
  it("casts sideways toward the content it stands beside", () => {
    for (const mode of modes) {
      const raised = parseShadowLayers(raisedRecipe[mode]);
      // The rail's first stop is a plain vertical contact shadow; only its
      // widening ambients lean out toward the page.
      expect(raised[0].offsetX).toBe(0);
      for (const layer of raised.slice(1)) {
        expect(layer.offsetX).toBeGreaterThan(0);
        expect(layer.offsetY).toBeGreaterThan(0);
      }
      // Not an inset. This is a separation between two surfaces, not a
      // treatment inside one.
      expect(raised.some((layer) => layer.inset)).toBe(false);
    }
  });

  it("keeps the same stop count in both modes and casts the scheme ink", () => {
    const ink = { light: "28, 29, 32", dark: "0, 0, 0" };

    for (const mode of modes) {
      const layers = parseShadowLayers(raisedRecipe[mode]);
      expect(alphas(layers)).toHaveLength(
        alphas(parseShadowLayers(raisedRecipe[otherMode(mode)])).length,
      );
      expect(layers.length).toBeGreaterThan(1);
      for (const layer of layers) {
        expect(rgb(layer)).toBe(ink[mode]);
      }
    }
  });

  it("widens and softens outward in both modes, so the near edge is the contact", () => {
    for (const mode of modes) {
      const blur = parseShadowLayers(raisedRecipe[mode]).map(
        (layer) => layer.blur,
      );
      expect(blur.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < blur.length; i++) {
        expect(blur[i]).toBeGreaterThan(blur[i - 1]);
      }
    }
  });
});

describe("accentSurface", () => {
  it.each(modes)(
    "%s keeps the emboss and casts the accent as its drop",
    (mode) => {
      const layers = parseShadowLayers(accentRecipe[mode]);
      expect(alphas(layers)).toEqual(accentAlphas[mode]);
      expect(layers.map((layer) => layer.inset)).toEqual([true, true, false]);
      expect(rgb(layers[2])).toBe(
        mode === "light" ? "68, 72, 80" : "196, 192, 184",
      );
    },
  );
});

describe("parseShadowLayers", () => {
  it("rejects token syntax it cannot fully parse instead of dropping layers", () => {
    expect(() => parseShadowLayers("0 1px 2px rgb(0, 0, 0)")).toThrow(
      /Unsupported shadow token format/,
    );
    expect(() => parseShadowLayers("0 1px 2px #000000")).toThrow(
      /Unsupported shadow token format/,
    );
    expect(() => parseShadowLayers("0 1px 2px var(--shadow-ink)")).toThrow(
      /Unsupported shadow token format/,
    );
  });
});

/**
 * Walks the resolved component styles of the theme and collects every
 * box-shadow value. Style callbacks are invoked with the real theme the way
 * MUI does; MuiCssBaseline's override takes the raw theme rather than
 * `{ theme }`, hence the fallback.
 */
const collectBoxShadows = (style: unknown, out: Set<string>): void => {
  if (style == null) return;
  if (typeof style === "function") {
    let resolved: unknown;
    try {
      resolved = (style as (args: { theme: Theme }) => unknown)({ theme });
    } catch {
      resolved = (style as (rawTheme: Theme) => unknown)(theme);
    }
    collectBoxShadows(resolved, out);
    return;
  }
  if (Array.isArray(style)) {
    style.forEach((entry) => collectBoxShadows(entry, out));
    return;
  }
  if (typeof style !== "object") return;
  const record = style as Record<string, unknown>;
  if (typeof record.boxShadow === "string") out.add(record.boxShadow);
  Object.values(record).forEach((value) => collectBoxShadows(value, out));
};

describe("theme.ts consumers", () => {
  it("resolves every box-shadow in the theme to a shadows.ts token", () => {
    const tokenValues = new Set<string>([
      ...Object.values(premiumSurface.light),
      ...Object.values(premiumSurface.dark),
      accentSurface.light,
      accentSurface.dark,
      ...Object.values(titleBarShadow),
      ...Object.values(switchThumb),
      ...Object.values(switchTrack),
      ...Object.values(raisedEdge),
      ...Object.values(insetRim),
      ...Object.values(tooltipSurface),
      "none",
    ]);
    const found = new Set<string>();
    for (const component of Object.values(theme.components ?? {})) {
      collectBoxShadows(component, found);
    }
    // Guard that the walk actually found shadows — otherwise this test
    // would pass vacuously.
    expect(found.size).toBeGreaterThan(0);
    for (const value of found) {
      expect(
        tokenValues.has(value),
        `ad-hoc shadow in theme.ts: ${value}`,
      ).toBe(true);
    }
  });

  it("paints every shadow token from registered layer colours", () => {
    for (const token of [
      ...Object.values(premiumSurface.light),
      ...Object.values(premiumSurface.dark),
      accentSurface.light,
      accentSurface.dark,
      ...Object.values(titleBarShadow),
      ...Object.values(switchThumb),
      ...Object.values(switchTrack),
      ...Object.values(raisedEdge),
      ...Object.values(insetRim),
      ...Object.values(tooltipSurface),
    ]) {
      const referenced = [...token.matchAll(/var\((--[a-z0-9-]+)\)/g)].map(
        (match) => match[1],
      );
      expect(referenced.length, `no layer colours in ${token}`).toBeGreaterThan(
        0,
      );
      for (const variable of referenced) {
        expect(
          shadowColorVariables.some((entry) => entry.name === variable),
          `unregistered layer colour ${variable}`,
        ).toBe(true);
      }
    }
  });

  it("gives the tooltip one shadow string in both schemes", () => {
    // `theme.ts` declares the tooltip shadow once, from the light token, because
    // the layers differ only by registered colour. A future scheme-specific
    // geometry would make that declaration silently wrong, so it fails here
    // rather than as a flat shadow in one scheme.
    expect(tooltipSurface.dark).toBe(tooltipSurface.light);
  });

  it("keeps one geometry per shadow across both schemes", () => {
    for (const key of Object.keys(
      shadowRecipes,
    ) as (keyof typeof shadowRecipes)[]) {
      const light = parseShadowLayers(shadowRecipes[key].light);
      const dark = parseShadowLayers(shadowRecipes[key].dark);
      expect(dark.length, `layer count for ${key}`).toBe(light.length);
      light.forEach((layer, index) => {
        expect(dark[index].inset).toBe(layer.inset);
        expect(dark[index].offsetX).toBe(layer.offsetX);
        expect(dark[index].offsetY).toBe(layer.offsetY);
        expect(dark[index].spread, `${key} layer ${index} spread`).toBe(
          layer.spread,
        );
      });
    }
  });
});
