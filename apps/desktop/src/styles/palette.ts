/**
 * Surface and ink tokens for the light silver-white and dark onyx schemes.
 * Hairlines, shadows and selection fills derive from the scheme ink rather
 * than repeating colours at call sites.
 */

/** Neutral near-black used for light-scheme text, borders and shadows. */
const LIGHT_INK = "28, 29, 32";
/** Neutral black the dark scheme casts its shadows with. */
const DARK_INK = "0, 0, 0";
/** Soft off-white used for dark-scheme text and inner highlights. */
const LIGHT_TEXT = "242, 241, 238";

export const surfaces = {
  light: {
    /** App canvas. */
    level0: "#F3F4F6",
    /** Surface: cards, dialogs, title bar. Brightest tier. */
    level1: "#FFFFFF",
    /** Raised: inputs, hovered rows, segmented tracks. */
    level2: "#E9EBEE",
    /** Elevated: pressed states, dividers-as-fills. */
    level3: "#DADDE1",
  },
  dark: {
    level0: "#0C0C0D",
    level1: "#161617",
    level2: "#1F1F21",
    level3: "#2A2A2C",
  },
} as const;

/** Warm, ember-toned intensity ramps for the daily-word heatmap. */
export const activityHeatmap = {
  light: ["#ECE8E1", "#F0DAC5", "#E6B38D", "#D88454", "#B75C2B"],
  dark: ["#281C14", "#573822", "#92512F", "#CA6D39", "#EF8F50"],
} as const;

/** Neutral, theme-aware placeholder fills for the activity heatmap skeleton. */
export const activityHeatmapSkeleton = {
  light: surfaces.light.level3,
  dark: surfaces.dark.level3,
} as const;

/**
 * The heatmap ramp as scheme variables, so the grid crossfades with the rest of
 * the palette instead of flipping in one frame. The literals stay here as the
 * single source for both the variables and their `@property` fallbacks.
 */
export const activityHeatmapVariables = activityHeatmap.light.map(
  (light, index) => ({
    name: `--app-heat-${index}`,
    light,
    dark: activityHeatmap.dark[index],
  }),
);

/** A heatmap intensity step, resolved through its registered scheme variable. */
export const activityHeatmapVar = (index: number): string =>
  `var(--app-heat-${index})`;

/** A literal colour. `parseInt` reads anything else as zero channels, so the
 * type keeps a `var(...)` from reaching the parser as silent black. */
type HexColor = `#${string}`;
/** A registered custom property name, with its leading dashes. */
export type ColorVariable = `--${string}`;

const hexToRgb = (hex: HexColor) => {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  return `${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}`;
};

/**
 * A surface tier at partial opacity, for backdrop-filtered chrome that has to
 * let the desktop through. Built from the same hex as the opaque tier so the
 * translucent and solid faces can never drift apart.
 */
export const surfaceAlpha = (hex: HexColor, alpha: number) =>
  `rgba(${hexToRgb(hex)}, ${alpha})`;

/** Light-scheme ink at a given alpha — hairlines, shadows, scrollbars. */
export const ink = (alpha: number) => `rgba(${LIGHT_INK}, ${alpha})`;

/**
 * A registered colour variable at partial opacity, as a color-mix expression.
 * A gradient built from a literal surface swaps in one frame when the scheme
 * changes; one built from this follows the variable.
 */
export const paletteMixVar = (variable: string, alpha: number): string =>
  `color-mix(in srgb, var(${variable}) ${Number(
    (alpha * 100).toFixed(2),
  )}%, transparent)`;

/** {@link paletteMixVar} restricted to a registered custom property name. */
export const surfaceAlphaVar = (
  variable: ColorVariable,
  alpha: number,
): string => paletteMixVar(variable, alpha);

/**
 * The scheme ink at partial alpha, resolved through the registered
 * `--app-palette-text-primary` variable. Painting with this fades with the
 * palette; a static `ink()` or `onDark()` string snaps when the scheme flips.
 * Keep those two for theme tokens MUI parses itself.
 */
/** {@link paletteMixVar} over the scheme ink. */
export const inkVar = (alpha: number): string =>
  paletteMixVar("--app-palette-text-primary", alpha);

/** Dark-scheme shadow ink at a given alpha. */
export const darkInk = (alpha: number) => `rgba(${DARK_INK}, ${alpha})`;

/** Inner top highlight (the "emboss") shared by both schemes. */
export const highlight = (alpha: number) => `rgba(255, 255, 255, ${alpha})`;

/** Dark-scheme hairlines and inverted text at a given alpha. */
/**
 * MUI's default status colours. They are not ours to change, but the
 * registration list needs a literal for each so the property exists before the
 * first paint, and a second copy in that file would drift from this one.
 */
export const muiStatusColors = {
  error: "#d32f2f",
  warning: "#ed6c02",
  info: "#0288d1",
  success: "#2e7d32",
} as const;

/**
 * MUI's default light action ink, at a given alpha. Same reasoning as
 * {@link muiStatusColors}: the values are MUI's, not ours, and the
 * registration list needs a literal for each so the property exists before the
 * first paint. They are pure black, which is why `ink()` is not the source
 * here, and one helper keeps the alphas in that list from drifting.
 */
export const muiActionInk = (alpha: number) => `rgba(0, 0, 0, ${alpha})`;

export const onDark = (alpha: number) => `rgba(${LIGHT_TEXT}, ${alpha})`;

/**
 * Solid inks. `base` is the light-mode primary/CTA; `raised` / `pressed` are
 * its hover and active steps, kept as solids so they can sit on any tier.
 */
export const inkSolid = {
  base: "#1C1D20",
  raised: "#2A2C30",
  pressed: "#111214",
} as const;

/** Solid light-scheme secondary colour for MUI controls. */
export const lightSecondary = "#484A4F";

/** The checked switch thumb keeps its existing dark-scheme colour. */
export const darkSwitchThumbInk = "#1A1712";

/** Solid off-white counterparts for the dark scheme's inverted CTA. */
export const chalkSolid = {
  base: "#FFFFFF",
  raised: "#F2F0EC",
  pressed: "#FFFFFF",
} as const;

/**
 * Label colour on the filled primary and secondary surfaces. MUI would derive
 * these from `main`, and they differ per scheme, so they must be named to be
 * registered as animatable properties. Without that a filled control's label
 * snaps to the new colour while its fill is still fading.
 */
export const solidContrast = {
  light: "#fff",
  dark: "rgba(0, 0, 0, 0.87)",
} as const;

/** Highlight pair for the gold reading accents. One source for both schemes. */
export const gold = {
  light: { fg: "rgb(104, 48, 9)", bg: "rgba(255, 193, 7, 0.6)" },
  dark: { fg: "#FFD700", bg: "rgba(255, 215, 0, 0.2)" },
} as const;

/** Text ramps. Neither ramp bottoms out at pure black or tops out at pure white. */
export const text = {
  light: {
    primary: inkSolid.base,
    secondary: ink(0.66),
    disabled: ink(0.36),
  },
  dark: {
    primary: `rgb(${LIGHT_TEXT})`,
    secondary: onDark(0.64),
    disabled: onDark(0.38),
  },
} as const;

/**
 * Quiet silver/ink chrome accent — never hue-blue.
 * Used for focus rings, selection wash, segmented chrome, sliders.
 * Switches use ink/chalk (grey-black), not this metal.
 */
export const accent = {
  light: { rgb: "68, 72, 80", main: "#444850" },
  dark: { rgb: "196, 192, 184", main: "#C4C0B8" },
} as const;

/**
 * Resting glyph colour for the caption cluster.
 *
 * The glyph is dimmer at rest than body text, and the button it sits in is dimmer
 * too. Hover and press both bring the button back to full, so the cluster reads
 * as three peers at every step of the pointer's journey.
 */
export const captionButtonGlyph = {
  light: "rgba(0, 0, 0, 0.7)",
  dark: "rgba(255, 255, 255, 0.8)",
} as const;

/**
 * Caption-button hover fill, and the pressed fill behind it.
 *
 * Close is tinted exactly like minimize and maximize. That is deliberate and
 * not an oversight. In Windows and Linux a custom close button that paints
 * itself red advertises a destructive action, and this window intercepts
 * `CloseRequested` to hide to tray, so nothing is discarded. A neutral wash
 * keeps the cluster reading as three peers. `error.main` stays reserved for
 * actions that actually destroy data.
 */
export const captionButtonHover = {
  light: "rgba(0, 0, 0, 0.05)",
  dark: "rgba(255, 255, 255, 0.1)",
} as const;

export const captionButtonActive = {
  light: "rgba(0, 0, 0, 0.12)",
  dark: "rgba(255, 255, 255, 0.22)",
} as const;

/**
 * Resting opacity of each caption button, cleared by hover and press.
 *
 * Windows dims unfocused chrome rather than removing it, and a cluster that
 * vanished would take the only visible cue that the window has controls. This is
 * the per-button rest value and it is only half the story: the cluster's focus
 * dim is applied once on the wrapper, so the two multiply and a hovered button
 * on an unfocused window still renders dimmed.
 */
export const captionButtonRestOpacity = 0.8;

/**
 * The window wash, shared by the title bar and the navigation rail.
 *
 * Those two are the same material, so they have to be the same colour. This
 * token makes that structural instead of a coincidence: the rail used to carry
 * its own gradient while the bar carried a separate fill, so the two could be
 * retuned independently and leave a visible step where they met. The routed
 * content area deliberately does not use it; see `DESIGN.md`.
 *
 * One tier of lift at the top settling back into the canvas, so light reads as
 * falling from the top of the window. The two stops are scheme-driven custom
 * properties (`--app-chrome-wash-top` and `--app-chrome-wash-bottom`, set in
 * `theme.ts`), so the gradient crossfades with the palette instead of snapping
 * when the scheme changes.
 */
export const chromeWash =
  "linear-gradient(180deg, var(--app-chrome-wash-top) 0%, var(--app-chrome-wash-bottom) 100%)";

/** Sanctioned overlay-on-screenshot alphas (pill overlay). */
export const overlayOnDark = {
  text: "rgba(242, 241, 238, 0.92)",
  muted: "rgba(242, 241, 238, 0.5)",
  hairline: "rgba(242, 241, 238, 0.2)",
  wash: "rgba(242, 241, 238, 0.06)",
} as const;
