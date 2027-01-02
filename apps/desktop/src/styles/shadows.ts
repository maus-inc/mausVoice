import { accent, darkInk, highlight, ink } from "./palette";

/** One layer of a box-shadow token. */
export type ShadowLayer = {
  inset: boolean;
  offsetX: number;
  offsetY: number;
  blur: number;
  spread: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  color: string;
};

const SHADOW_LAYER_RE =
  // NOSONAR (2): strict, unit-tested parser (shadows.test.ts). The optional
  // spread-radius group cannot nest with the required groups and tokens are
  // anchored, so scanning is linear; splitting risks silent token drift.
  /(inset\s+)?(-?\d+(?:\.\d+)?)(?:px)?\s+(-?\d+(?:\.\d+)?)(?:px)?\s+(-?\d+(?:\.\d+)?)(?:px)?(?:\s+(-?\d+(?:\.\d+)?)(?:px)?)?\s+rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/g; // NOSONAR: anchored token parser

/**
 * Parses a shadow token into its layers. The token format is deliberately
 * constrained to `rgba()` colors: anything the parser cannot fully consume
 * raises, so tuning a token into an unsupported syntax (hex, `var()`,
 * `color-mix`…) fails loudly in tests instead of silently dropping layers.
 * Parse `shadowRecipes`, not the `var()` references components paint with.
 */
export const parseShadowLayers = (token: string): ShadowLayer[] => {
  const layers: ShadowLayer[] = [];
  for (const match of token.matchAll(SHADOW_LAYER_RE)) {
    const r = Number(match[6]);
    const g = Number(match[7]);
    const b = Number(match[8]);
    const alpha = Number(match[9]);
    layers.push({
      inset: match[1] !== undefined,
      offsetX: Number(match[2]),
      offsetY: Number(match[3]),
      blur: Number(match[4]),
      spread: Number(match[5] ?? 0),
      r,
      g,
      b,
      alpha,
      color: `rgba(${r}, ${g}, ${b}, ${alpha})`,
    });
  }
  const unconsumed = token.replace(SHADOW_LAYER_RE, "").replace(/[\s,]+/g, "");
  if (unconsumed) {
    throw new Error(
      `Unsupported shadow token format (only rgba() layers are supported): "${token.trim()}"`,
    );
  }
  return layers;
};

/**
 * Shadow recipes.
 *
 * This is the single source for the registered `<shadow>` variables the theme
 * emits, not a value a component should paint with. A scheme flip changes the
 * variable, and the crossfade animates it with the rest of the palette; a
 * literal would swap in one frame, which is the snap this indirection exists to
 * remove. Every recipe keeps identical layer geometry across the two schemes,
 * so only the colours differ and the browser interpolates the list natively.
 */
export const shadowRecipes = {
  /** The top-lit emboss on its own, for a seam between two planes. */
  rim: {
    light: `inset 0 1px 0 ${highlight(0.28)}, inset 0 2px 0 ${highlight(0.08)}`,
    dark: `inset 0 1px 0 ${highlight(0.08)}, inset 0 2px 0 ${highlight(0.03)}`,
  },
  /** The 1px lift under the elastic slider's thumb. */
  sliderThumb: {
    light: `0 1px 3px ${ink(0.25)}`,
    dark: `0 1px 3px ${darkInk(0.45)}`,
  },
  /**
   * Restrained layered elevation. The light scheme uses neutral ink and a
   * lighter drop than the dark scheme. The state layers share a structure.
   * The dark press inset uses a 4px blur and 0.45 alpha; light uses 3px and 0.06.
   */
  rest: {
    light: `inset 0 1px 0 ${highlight(0.28)}, inset 0 2px 0 ${highlight(0.08)}, 0 1px 2px ${ink(0.06)}, 0 8px 20px ${ink(0.06)}, 0 18px 40px ${ink(0.035)}`,
    dark: `inset 0 1px 0 ${highlight(0.08)}, inset 0 2px 0 ${highlight(0.03)}, 0 1px 2px ${darkInk(0.35)}, 0 8px 20px ${darkInk(0.35)}, 0 18px 40px ${darkInk(0.28)}`,
  },
  hover: {
    light: `inset 0 1px 0 ${highlight(0.4)}, inset 0 2px 0 ${highlight(0.12)}, 0 2px 4px ${ink(0.08)}, 0 12px 28px ${ink(0.09)}, 0 28px 56px ${ink(0.06)}`,
    dark: `inset 0 1px 0 ${highlight(0.12)}, inset 0 2px 0 ${highlight(0.05)}, 0 2px 4px ${darkInk(0.4)}, 0 12px 28px ${darkInk(0.42)}, 0 28px 56px ${darkInk(0.35)}`,
  },
  active: {
    light: `inset 0 2px 3px ${ink(0.06)}, inset 0 1px 0 ${highlight(0.18)}, 0 1px 2px ${ink(0.06)}`,
    dark: `inset 0 2px 4px ${darkInk(0.45)}, inset 0 1px 0 ${highlight(0.04)}, 0 1px 2px ${darkInk(0.35)}`,
  },
  selected: {
    light: `inset 0 1px 0 ${highlight(0.18)}, inset 0 2px 0 ${highlight(0.06)}, 0 1px 2px ${ink(0.12)}, 0 10px 24px ${ink(0.14)}`,
    dark: `inset 0 1px 0 ${highlight(0.14)}, inset 0 2px 0 ${highlight(0.05)}, 0 1px 2px ${darkInk(0.4)}, 0 10px 24px ${darkInk(0.45)}`,
  },
  accent: {
    light: `inset 0 1px 0 ${highlight(0.28)}, inset 0 2px 0 ${highlight(0.1)}, 0 6px 16px rgba(${accent.light.rgb}, 0.35)`,
    dark: `inset 0 1px 0 ${highlight(0.28)}, inset 0 2px 0 ${highlight(0.1)}, 0 6px 16px rgba(${accent.dark.rgb}, 0.35)`,
  },
  /**
   * Depth for a surface that stands proud of the canvas and casts sideways onto
   * its neighbour, which is what the navigation rail does.
   *
   * `rest` is tuned for a card floating in the middle of a page, so its ambient
   * stop reaches 40px straight down and dies out. A rail has to read as
   * detached along one edge only, so the geometry is skewed into that edge: a
   * 1px contact stop for where it touches, then two widening ambients that fall
   * off fast. Skewing it is the whole point, a symmetrical shadow would make the
   * rail look like it is hovering in the middle of the window.
   */
  raised: {
    light: `0 1px 2px ${ink(0.06)}, 1px 4px 10px ${ink(0.05)}, 4px 14px 28px ${ink(0.03)}`,
    dark: `0 1px 2px ${darkInk(0.5)}, 1px 4px 10px ${darkInk(0.45)}, 4px 14px 28px ${darkInk(0.32)}`,
  },
  /**
   * Frameless title bar chrome.
   *
   * The bar no longer casts onto the content below it. It used to, and that was
   * the wrong depth: a shadow thrown straight down out of the bar reads as the
   * bar hovering over the page, which is the opposite of how the window actually
   * sits. The bar is the plane the content is recessed into, so it only needs a
   * rim where the two meet. The content card now carries the separation on its
   * own top edge, and with two shadows on that seam the step read as a gap.
   *
   * One inset bottom row in both schemes, and no drop at all. The 1px border on
   * the bar carries the ink line; this only catches light on the edge just above
   * it. Light needs more alpha because off-white content has to register against
   * the translucent bar it scrolls under.
   */
  titleBar: {
    light: `inset 0 -1px 0 ${highlight(0.5)}`,
    dark: `inset 0 -1px 0 ${highlight(0.07)}`,
  },
  /**
   * Compact switch chrome: 1px top rim + contact drop on the thumb, inset
   * well on the track. Same geometry in both schemes; alphas follow `rest`
   * (neutral ink in light, black in dark).
   */
  switchThumb: {
    light: `inset 0 1px 0 ${highlight(0.42)}, 0 1px 2px ${ink(0.18)}`,
    dark: `inset 0 1px 0 ${highlight(0.12)}, 0 1px 2px ${darkInk(0.45)}`,
  },
  switchTrack: {
    light: `inset 0 1px 2px ${ink(0.12)}`,
    dark: `inset 0 1px 2px ${darkInk(0.45)}`,
  },
  switchTrackChecked: {
    light: `inset 0 1px 2px ${ink(0.28)}`,
    dark: `inset 0 1px 2px ${darkInk(0.35)}`,
  },
  /**
   * The keycap emboss: a bright top rim, an ink riser along the bottom, and a
   * contact line under the cap. Dark drops the contact line, so it is declared
   * transparent there to keep both lists the same length.
   */
  keycap: {
    light: `inset 0 1px 0 ${highlight(0.7)}, inset 0 -2px 0 ${ink(0.1)}, 0 1px 0 ${ink(0.06)}`,
    dark: `inset 0 1px 0 ${highlight(0.08)}, inset 0 -2px 0 ${darkInk(0.45)}, 0 1px 0 ${darkInk(0)}`,
  },
  /**
   * The keycap while pressed. The riser collapses from 2px to 1px, and dark
   * uses the same 1px so both schemes share a layer count and offsets.
   */
  keycapPressed: {
    light: `inset 0 1px 0 ${highlight(0.7)}, inset 0 -1px 0 ${ink(0.1)}, 0 1px 0 ${ink(0)}`,
    dark: `inset 0 1px 0 ${highlight(0.08)}, inset 0 -1px 0 ${darkInk(0.45)}, 0 1px 0 ${darkInk(0)}`,
  },
  /**
   * The onboarding tooltip bubble: a hairline ring plus a two-stop drop. Light
   * rings with neutral ink, dark with a white hairline, which is the one place
   * the ring reads as a highlight rather than an edge.
   */
  tooltipSurface: {
    light: `inset 0 0 0 1px ${ink(0.08)}, 0 1px 2px ${ink(0.08)}, 0 8px 20px ${ink(0.1)}`,
    dark: `inset 0 0 0 1px ${highlight(0.1)}, 0 1px 2px ${darkInk(0.35)}, 0 8px 20px ${darkInk(0.3)}`,
  },
} as const;

export type ThemeShadowVariable = {
  readonly name: string;
  readonly light: string;
  readonly dark: string;
};

/**
 * A shadow token as geometry plus one registered colour per layer.
 *
 * `syntax: "<shadow>"` is not a valid custom-property registration syntax, so a
 * whole shadow cannot interpolate. Its colours can: every layer keeps the same
 * offsets in both schemes and differs only by colour, so the geometry stays
 * literal and each layer's colour becomes a registered `<color>`. A scheme flip
 * then animates those colours with the rest of the palette instead of swapping
 * the whole shadow in one frame.
 */
const layerTokens = (name: string, recipe: string) => {
  const layers = parseShadowLayers(recipe);
  const css = layers
    .map(
      (layer, index) =>
        `${layer.inset ? "inset " : ""}${layer.offsetX}px ${layer.offsetY}px ${layer.blur}px${
          layer.spread === 0 ? "" : ` ${layer.spread}px`
        } var(${name}-${index + 1})`,
    )
    .join(", ");
  const colors = layers.map((layer, index) => ({
    name: `${name}-${index + 1}`,
    color: layer.color,
  }));
  return { css, colors };
};

const buildShadow = (name: string, key: keyof typeof shadowRecipes) => {
  const light = layerTokens(name, shadowRecipes[key].light);
  const dark = layerTokens(name, shadowRecipes[key].dark);
  return {
    name,
    light: light.css,
    dark: dark.css,
    lightColors: light.colors,
    darkColors: dark.colors,
  };
};

const shadows = (
  [
    ["--app-shadow-rim", "rim"],
    ["--app-shadow-rest", "rest"],
    ["--app-shadow-hover", "hover"],
    ["--app-shadow-active", "active"],
    ["--app-shadow-selected", "selected"],
    ["--app-shadow-accent", "accent"],
    ["--app-shadow-raised", "raised"],
    ["--app-shadow-title-bar", "titleBar"],
    ["--app-shadow-switch-thumb", "switchThumb"],
    ["--app-shadow-slider-thumb", "sliderThumb"],
    ["--app-shadow-switch-track", "switchTrack"],
    ["--app-shadow-switch-track-checked", "switchTrackChecked"],
    ["--app-shadow-keycap", "keycap"],
    ["--app-shadow-keycap-pressed", "keycapPressed"],
    ["--app-shadow-tooltip-surface", "tooltipSurface"],
  ] as const
).map(([name, key]) => buildShadow(name, key));

/**
 * Geometry plus `var()` references, per scheme. The geometry is usually the
 * same in both, but the pressed state deepens its blur in dark by design, so
 * each scheme gets its own token rather than one shared string.
 */
const shadowCss = Object.fromEntries(
  shadows.map((shadow) => [
    shadow.name,
    { light: shadow.light, dark: shadow.dark },
  ]),
) as Record<string, { light: string; dark: string }>;

/** The registered `<color>` per layer, one pair per scheme. */
export const shadowColorVariables: readonly ThemeShadowVariable[] =
  shadows.flatMap((shadow) =>
    shadow.lightColors.map((entry) => ({
      name: entry.name,
      light: entry.color,
      dark:
        shadow.darkColors.find((d) => d.name === entry.name)?.color ??
        entry.color,
    })),
  );

const shadowVar = (name: string, scheme: "light" | "dark"): string =>
  shadowCss[name]?.[scheme] ?? `var(${name})`;

export const insetRim = {
  light: shadowVar("--app-shadow-rim", "light"),
  dark: shadowVar("--app-shadow-rim", "dark"),
} as const;

export const premiumSurface = {
  light: {
    rest: shadowVar("--app-shadow-rest", "light"),
    hover: shadowVar("--app-shadow-hover", "light"),
    active: shadowVar("--app-shadow-active", "light"),
    selected: shadowVar("--app-shadow-selected", "light"),
  },
  dark: {
    rest: shadowVar("--app-shadow-rest", "dark"),
    hover: shadowVar("--app-shadow-hover", "dark"),
    active: shadowVar("--app-shadow-active", "dark"),
    selected: shadowVar("--app-shadow-selected", "dark"),
  },
} as const;

export const accentSurface = {
  light: shadowVar("--app-shadow-accent", "light"),
  dark: shadowVar("--app-shadow-accent", "dark"),
} as const;

export const raisedEdge = {
  light: shadowVar("--app-shadow-raised", "light"),
  dark: shadowVar("--app-shadow-raised", "dark"),
} as const;

export const titleBarShadow = {
  light: shadowVar("--app-shadow-title-bar", "light"),
  dark: shadowVar("--app-shadow-title-bar", "dark"),
} as const;

export const switchThumb = {
  light: shadowVar("--app-shadow-switch-thumb", "light"),
  dark: shadowVar("--app-shadow-switch-thumb", "dark"),
} as const;

export const keycap = {
  light: shadowVar("--app-shadow-keycap", "light"),
  dark: shadowVar("--app-shadow-keycap", "dark"),
} as const;

export const keycapPressed = {
  light: shadowVar("--app-shadow-keycap-pressed", "light"),
  dark: shadowVar("--app-shadow-keycap-pressed", "dark"),
} as const;

export const tooltipSurface = {
  light: shadowVar("--app-shadow-tooltip-surface", "light"),
  dark: shadowVar("--app-shadow-tooltip-surface", "dark"),
} as const;

export const switchTrack = {
  light: shadowVar("--app-shadow-switch-track", "light"),
  lightChecked: shadowVar("--app-shadow-switch-track-checked", "light"),
  dark: shadowVar("--app-shadow-switch-track", "dark"),
  darkChecked: shadowVar("--app-shadow-switch-track-checked", "dark"),
} as const;

export const sliderThumb = {
  light: shadowVar("--app-shadow-slider-thumb", "light"),
  dark: shadowVar("--app-shadow-slider-thumb", "dark"),
} as const;

export const hairline = {
  light: (alpha = 0.06) => `1px solid ${ink(alpha)}`,
  dark: (alpha = 0.06) => `1px solid ${highlight(alpha)}`,
} as const;
