import { flushSync } from "react-dom";
import {
  cssEase,
  duration,
  easeInOutCubic,
  reducedMotionQuery,
} from "../styles/motion";
import {
  accent,
  activityHeatmapVariables,
  gold,
  solidContrast,
  ink,
  muiActionInk,
  inkSolid,
  lightSecondary,
  muiStatusColors,
  surfaceAlpha,
  surfaces,
  text,
} from "../styles/palette";
import { schemePaintVariables } from "../styles/scheme-paint";
import { shadowColorVariables } from "../styles/shadows";

/**
 * Set on `<html>` only while a pointer-chosen Light, Dark, or System change
 * runs. While it is set, the paint that the animated palette variables do not
 * cover (borders and shadows) transitions.
 */
export const THEME_CROSSFADE_ATTRIBUTE = "data-theme-crossfade";

/**
 * Set on `<html>` for the instant of a scheme change that must not animate:
 * OS-driven changes in System mode, keyboard-invoked choices, and the initial
 * resolve. Applying it forces the new scheme to land before any transition can
 * start.
 */
export const THEME_SNAP_ATTRIBUTE = "data-theme-snap";

/**
 * Set on `<html>` by the first animated choice, and kept. It gates the root
 * palette transition so a reload never fades from the `@property` fallback to
 * the persisted scheme.
 */
export const THEME_ANIMATE_ATTRIBUTE = "data-theme-animate";

/**
 * The scheme-driven colours, as custom properties. Registering each as an
 * animatable `<color>` lets the browser interpolate one inherited value on the
 * root instead of starting a transition on every element. That is the whole
 * difference between a crossfade the main thread can paint and one it cannot:
 * on the dashboard a transition per element starts about 1900 of them and costs
 * half a second of blocking, which drops the frames the fade is made of.
 *
 * `initial` is the light value and is only the `@property` fallback for the
 * moment before the theme stylesheet lands.
 */
export const THEME_CROSSFADE_VARIABLES = [
  { name: "--app-palette-level0", initial: surfaces.light.level0 },
  { name: "--app-palette-level1", initial: surfaces.light.level1 },
  { name: "--app-palette-level2", initial: surfaces.light.level2 },
  { name: "--app-palette-level3", initial: surfaces.light.level3 },
  { name: "--app-palette-background-default", initial: surfaces.light.level0 },
  { name: "--app-palette-background-paper", initial: surfaces.light.level1 },
  { name: "--app-palette-text-primary", initial: text.light.primary },
  { name: "--app-palette-text-secondary", initial: text.light.secondary },
  { name: "--app-palette-text-disabled", initial: text.light.disabled },
  { name: "--app-palette-divider", initial: ink(0.08) },
  { name: "--app-palette-primary-main", initial: inkSolid.base },
  { name: "--app-palette-secondary-main", initial: lightSecondary },
  {
    name: "--app-palette-primary-contrastText",
    initial: solidContrast.light,
  },
  {
    name: "--app-palette-secondary-contrastText",
    initial: solidContrast.light,
  },
  { name: "--app-palette-action-hover", initial: muiActionInk(0.04) },
  { name: "--app-palette-action-selected", initial: muiActionInk(0.08) },
  { name: "--app-palette-action-active", initial: muiActionInk(0.54) },
  { name: "--app-palette-action-disabled", initial: muiActionInk(0.26) },
  {
    name: "--app-palette-action-disabledBackground",
    initial: muiActionInk(0.12),
  },
  { name: "--app-palette-action-focus", initial: muiActionInk(0.12) },
  { name: "--app-palette-chrome", initial: accent.light.main },
  { name: "--app-palette-chromeHover", initial: inkSolid.raised },
  { name: "--app-palette-chromeActive", initial: inkSolid.pressed },
  { name: "--app-palette-onChrome", initial: surfaces.light.level1 },
  { name: "--app-palette-goldFg", initial: gold.light.fg },
  { name: "--app-palette-goldBg", initial: gold.light.bg },
  { name: "--app-palette-shadow", initial: ink(0.12) },
  { name: "--app-palette-error-main", initial: muiStatusColors.error },
  { name: "--app-palette-warning-main", initial: muiStatusColors.warning },
  { name: "--app-palette-info-main", initial: muiStatusColors.info },
  { name: "--app-palette-success-main", initial: muiStatusColors.success },
  // The title bar and navigation rail share one gradient. It reads a custom
  // property rather than a gradient literal so its two stops interpolate with
  // the rest of the palette instead of snapping when the scheme flips.
  {
    name: "--app-chrome-wash-top",
    initial: surfaceAlpha(surfaces.light.level1, 0.7),
  },
  {
    name: "--app-chrome-wash-bottom",
    initial: surfaceAlpha(surfaces.light.level0, 0.35),
  },
  // The daily-activity ramp. A year of cells repaints as one variable set, so
  // the grid fades with the surface behind it instead of flipping cell by cell.
  ...activityHeatmapVariables.map(({ name, light }) => ({
    name,
    initial: light,
  })),
  // A shadow keeps its geometry in both schemes and differs only by colour, so
  // each layer's colour is its own registered `<color>`. `<shadow>` is not a
  // valid registration syntax, so the whole token cannot interpolate; the
  // colours inside it can, and that is what the shadow is made of.
  ...shadowColorVariables.map(({ name, light }) => ({ name, initial: light })),
  ...schemePaintVariables.map(({ name, light }) => ({ name, initial: light })),
  // The logo halo is transparent in light and visible in dark. Painting it in
  // both schemes from these two colours lets it fade in with the palette.
  { name: "--app-logo-halo", initial: surfaceAlpha(surfaces.light.level1, 0) },
  { name: "--app-logo-lift", initial: muiActionInk(0) },
] as const;

/** `transition-property` value for the root palette transition. */
export const THEME_CROSSFADE_PROPERTY_LIST = THEME_CROSSFADE_VARIABLES.map(
  (variable) => variable.name,
).join(", ");

/**
 * Literal paint that the palette variables do not cover. Borders use the
 * `hairline` tokens and shadows use the `premiumSurface` tokens, and both carry
 * a light-scheme and a dark-scheme value rather than a variable. They are cheap
 * to transition per element because only elements that paint a border or a
 * shadow start one, and the window that enables them closes when they finish.
 *
 * The border colours are named as longhands because `transitionrun` reports the
 * longhand that started, never the `border-color` shorthand, so this same list
 * is what the listener can match against.
 */
export const THEME_CROSSFADE_LITERAL_PROPERTIES = [
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "box-shadow",
] as const;

const LATE_START_PROPERTIES: ReadonlySet<string> = new Set(
  THEME_CROSSFADE_LITERAL_PROPERTIES,
);

// 200 ms, the `base` token. DESIGN.md's 120-180 ms band is for settings
// controls; repainting the whole window is not one. In-out keeps the change
// visible through the middle of the window instead of finishing in its first
// third, which reads as a snap.
export const THEME_CROSSFADE_DURATION_MS = Math.round(duration.base * 1000);
export const THEME_CROSSFADE_EASING = cssEase(easeInOutCubic);

/** How long after the last border or shadow transition the window may close. */
const CROSSFADE_GRACE_MS = 60;

/** The window can never outlive this, even if transitions keep restarting. */
const CROSSFADE_CAP_MS = 2000;

const PROPERTIES_STYLE_ID = "theme-crossfade-properties";

let crossfadeOpen = false;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let capTimer: ReturnType<typeof setTimeout> | undefined;
let schemeObserver: MutationObserver | undefined;

const root = (): HTMLElement => document.documentElement;

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(reducedMotionQuery).matches;

/** Forces pending style and layout work to run now, so the next change is a transition start. */
const flushStyle = (): void => {
  window.getComputedStyle(document.body).getPropertyValue("color");
};

const clearWindowTimers = (): void => {
  clearTimeout(settleTimer);
  clearTimeout(capTimer);
  settleTimer = undefined;
  capTimer = undefined;
};

const closeCrossfade = (): void => {
  clearWindowTimers();
  if (!crossfadeOpen) {
    return;
  }
  crossfadeOpen = false;
  root().removeAttribute(THEME_CROSSFADE_ATTRIBUTE);
  document.removeEventListener("transitionrun", onTransitionRun, true);
};

/**
 * A border or shadow transition has started, so it will still be running when
 * the nominal duration ends. Keeping the window open until it settles is what
 * stops the fade being cut short: those transitions begin after the scheme
 * re-render, not when the choice was applied.
 */
const onTransitionRun = (event: TransitionEvent): void => {
  if (!crossfadeOpen) {
    return;
  }
  if (!LATE_START_PROPERTIES.has(event.propertyName)) {
    return;
  }
  scheduleClose(THEME_CROSSFADE_DURATION_MS + CROSSFADE_GRACE_MS);
};

const scheduleClose = (delay: number): void => {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(closeCrossfade, delay);
};

const openCrossfade = (): void => {
  clearWindowTimers();
  root().setAttribute(THEME_CROSSFADE_ATTRIBUTE, "");
  crossfadeOpen = true;
  document.addEventListener("transitionrun", onTransitionRun, true);
  capTimer = setTimeout(closeCrossfade, CROSSFADE_CAP_MS);
};

/**
 * Applies a change inside the snap window, so every transition is suppressed
 * for the instant the new scheme lands.
 */
const applyWithoutTransition = (apply: () => void): void => {
  root().setAttribute(THEME_SNAP_ATTRIBUTE, "");
  try {
    flushStyle();
    flushSync(apply);
    schemeObserver?.takeRecords();
    flushStyle();
  } finally {
    // A thrown apply must not leave the global transition kill-switch on.
    root().removeAttribute(THEME_SNAP_ATTRIBUTE);
  }
};

/**
 * Applies an explicit change, then drops the observer record it produced. The
 * guard snaps every record it still holds, so only unrelated changes snap.
 */
const applyExplicit = (apply: () => void): void => {
  flushSync(apply);
  schemeObserver?.takeRecords();
};

/**
 * Installs the `@property` registrations that make the palette variables
 * animatable. Call once, before the first render, in every entry point that
 * mounts the app theme.
 */
export function installThemeCrossfadeProperties(
  target: Document = document,
): void {
  if (target.getElementById(PROPERTIES_STYLE_ID)) {
    return;
  }
  const style = target.createElement("style");
  style.id = PROPERTIES_STYLE_ID;
  style.textContent = THEME_CROSSFADE_VARIABLES.map(
    ({ name, initial }) =>
      `@property ${name} { syntax: "<color>"; inherits: true; initial-value: ${initial}; }`,
  ).join("\n");
  target.head.appendChild(style);
}

/**
 * Applies a Light, Dark, or System change. Pass `animate: false` for
 * keyboard-invoked choices (DESIGN.md: keyboard-invoked actions never animate).
 * Reduced motion always snaps.
 */
export function changeThemeScheme(
  apply: () => void,
  options: { animate: boolean },
): void {
  if (!options.animate || prefersReducedMotion()) {
    closeCrossfade();
    root().removeAttribute(THEME_ANIMATE_ATTRIBUTE);
    applyWithoutTransition(apply);
    return;
  }

  openCrossfade();
  // Adding the attribute and changing the scheme in the same task is enough:
  // the after-change style carries the transition.
  root().setAttribute(THEME_ANIMATE_ATTRIBUTE, "");
  try {
    flushStyle();
    applyExplicit(apply);
    flushStyle();
  } catch (error) {
    // No scheme change landed, so there is nothing to fade and no reason to
    // leave the palette transition armed for whatever the retry does.
    closeCrossfade();
    root().removeAttribute(THEME_ANIMATE_ATTRIBUTE);
    throw error;
  }
  // Fallback close. A `transitionrun` for a border or shadow extends it, and
  // the cap bounds it if late re-renders keep restarting transitions.
  scheduleClose(THEME_CROSSFADE_DURATION_MS + CROSSFADE_GRACE_MS);
}

/**
 * Snaps every scheme change that did not come from {@link changeThemeScheme}.
 * MUI's `disableTransitionOnChange` did this for all changes, but it also
 * blocked the explicit crossfade, so it is turned off in the provider config.
 *
 * The observer runs as a microtask after MUI writes the attribute and before
 * any rendering. Forcing a style flush inside it, with the snap rule applied,
 * lands the new scheme without starting transitions.
 */
export function installThemeSchemeGuard(
  colorSchemeAttribute: string,
  target: HTMLElement = document.documentElement,
): () => void {
  // One guard owns the document. A second install replaces the first, so the
  // stale one cannot snap the explicit change that changeThemeScheme drops from
  // the current observer's record.
  schemeObserver?.disconnect();
  const observer = new MutationObserver(() => {
    // Any record left here is unrelated to an explicit choice, including an OS
    // change in System mode that lands inside a crossfade window.
    closeCrossfade();
    target.setAttribute(THEME_SNAP_ATTRIBUTE, "");
    flushStyle();
    target.removeAttribute(THEME_SNAP_ATTRIBUTE);
  });
  observer.observe(target, {
    attributes: true,
    attributeFilter: [colorSchemeAttribute],
  });
  schemeObserver = observer;
  return () => {
    observer.disconnect();
    if (schemeObserver === observer) {
      schemeObserver = undefined;
    }
  };
}
