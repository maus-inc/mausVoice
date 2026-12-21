import { accent, darkInk, highlight, ink } from "./palette";

/**
 * Shared sx override clearing MUI dark-mode `elevatedButtonStyle` shadow so
 * flat monochrome CTAs sit cleanly on tonal studio planes.
 */
export const flatCtaShadowSx = (theme: {
  applyStyles: (
    scheme: "dark",
    styles: Record<string, unknown>,
  ) => Record<string, unknown>;
}) => ({
  boxShadow: "none",
  "&:hover": { boxShadow: "none" },
  "&:active": { boxShadow: "none" },
  ...theme.applyStyles("dark", {
    boxShadow: "none",
    "&:hover": { boxShadow: "none" },
    "&:active": { boxShadow: "none" },
  }),
});

/**
 * The top-lit emboss on its own, without the drop.
 *
 * Split out so a surface that has to read as a separate plane can borrow the rim
 * without also borrowing the lift. A seam between two planes wants the light
 * catching its top edge and nothing else; a card wants both. `premiumSurface`
 * composes this so the two can never drift apart.
 */
export const insetRim = {
  light: `inset 0 1px 0 ${highlight(0.28)}, inset 0 2px 0 ${highlight(0.08)}`,
  dark: `inset 0 1px 0 ${highlight(0.08)}, inset 0 2px 0 ${highlight(0.03)}`,
} as const;

/**
 * Restrained layered elevation. The light scheme uses neutral ink and a
 * lighter drop than the dark scheme. The state layers share a structure.
 * The dark press inset uses a 4px blur and 0.45 alpha; light uses 3px and 0.06.
 */
export const premiumSurface = {
  light: {
    rest: `
      ${insetRim.light},
      0 1px 2px ${ink(0.06)},
      0 8px 20px ${ink(0.06)},
      0 18px 40px ${ink(0.035)}
    `,
    hover: `
      inset 0 1px 0 ${highlight(0.4)},
      inset 0 2px 0 ${highlight(0.12)},
      0 2px 4px ${ink(0.08)},
      0 12px 28px ${ink(0.09)},
      0 28px 56px ${ink(0.06)}
    `,
    active: `
      inset 0 2px 3px ${ink(0.06)},
      inset 0 1px 0 ${highlight(0.18)},
      0 1px 2px ${ink(0.06)}
    `,
    selected: `
      inset 0 1px 0 ${highlight(0.18)},
      inset 0 2px 0 ${highlight(0.06)},
      0 1px 2px ${ink(0.12)},
      0 10px 24px ${ink(0.14)}
    `,
  },
  dark: {
    rest: `
      ${insetRim.dark},
      0 1px 2px ${darkInk(0.35)},
      0 8px 20px ${darkInk(0.35)},
      0 18px 40px ${darkInk(0.28)}
    `,
    hover: `
      inset 0 1px 0 ${highlight(0.12)},
      inset 0 2px 0 ${highlight(0.05)},
      0 2px 4px ${darkInk(0.4)},
      0 12px 28px ${darkInk(0.42)},
      0 28px 56px ${darkInk(0.35)}
    `,
    active: `
      inset 0 2px 4px ${darkInk(0.45)},
      inset 0 1px 0 ${highlight(0.04)},
      0 1px 2px ${darkInk(0.35)}
    `,
    selected: `
      inset 0 1px 0 ${highlight(0.14)},
      inset 0 2px 0 ${highlight(0.05)},
      0 1px 2px ${darkInk(0.4)},
      0 10px 24px ${darkInk(0.45)}
    `,
  },
} as const;

/**
 * The accent CTA (variant "chrome") keeps the machined emboss but casts its
 * drop with the accent instead of neutral ink — the one colored lift in the
 * language.
 */
export const accentSurface = {
  light: `
    inset 0 1px 0 ${highlight(0.28)},
    inset 0 2px 0 ${highlight(0.1)},
    0 6px 16px rgba(${accent.light.rgb}, 0.35)
  `,
  dark: `
    inset 0 1px 0 ${highlight(0.28)},
    inset 0 2px 0 ${highlight(0.1)},
    0 6px 16px rgba(${accent.dark.rgb}, 0.35)
  `,
} as const;

/**
 * Depth for a surface that stands proud of the canvas and casts sideways onto
 * its neighbour, which is what the navigation rail does.
 *
 * `premiumSurface` is tuned for a card floating in the middle of a page, so its
 * ambient stop reaches 40px straight down and dies out. A rail has to read as
 * detached along one edge only, so the geometry is skewed into that edge: a 1px
 * contact stop for where it touches, then two widening ambients that fall off
 * fast. Skewing it is the whole point, a symmetrical shadow would make the rail
 * look like it is hovering in the middle of the window.
 */
export const raisedEdge = {
  light: `0 1px 2px ${ink(0.06)}, 1px 4px 10px ${ink(0.05)}, 4px 14px 28px ${ink(0.03)}`,
  dark: `0 1px 2px ${darkInk(0.5)}, 1px 4px 10px ${darkInk(0.45)}, 4px 14px 28px ${darkInk(0.32)}`,
} as const;

/**
 * Frameless title bar chrome.
 *
 * The bar no longer casts onto the content below it. It used to, and that was
 * the wrong depth: a shadow thrown straight down out of the bar reads as the bar
 * hovering over the page, which is the opposite of how the window actually sits.
 * The bar is the plane the content is recessed into, so it only needs a rim where
 * the two meet. The content card now carries the separation on its own top edge,
 * and with two shadows on that seam the step read as a gap.
 *
 * One inset bottom row in both schemes, and no drop at all. The 1px border on
 * the bar carries the ink line; this only catches light on the edge just above
 * it. Light needs more alpha because off-white content has to register against
 * the translucent bar it scrolls under.
 */
export const titleBarShadow = {
  light: `inset 0 -1px 0 ${highlight(0.5)}`,
  dark: `inset 0 -1px 0 ${highlight(0.07)}`,
} as const;

/**
 * Compact switch chrome: 1px top rim + contact drop on the thumb, inset
 * well on the track. Same geometry in both schemes; alphas follow
 * premiumSurface (neutral ink in light, black in dark).
 */
export const switchThumb = {
  light: `inset 0 1px 0 ${highlight(0.42)}, 0 1px 2px ${ink(0.18)}`,
  dark: `inset 0 1px 0 ${highlight(0.12)}, 0 1px 2px ${darkInk(0.45)}`,
} as const;

export const switchTrack = {
  light: `inset 0 1px 2px ${ink(0.12)}`,
  lightChecked: `inset 0 1px 2px ${ink(0.28)}`,
  dark: `inset 0 1px 2px ${darkInk(0.45)}`,
  darkChecked: `inset 0 1px 2px ${darkInk(0.35)}`,
} as const;

/**
 * 1px translucent hairline used instead of a shadow to separate faces
 * (DESIGN.md: "borders over shadows"). `strength` picks how present it is.
 */
export const hairline = {
  light: (alpha = 0.06) => `1px solid ${ink(alpha)}`,
  dark: (alpha = 0.06) => `1px solid ${highlight(alpha)}`,
} as const;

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
