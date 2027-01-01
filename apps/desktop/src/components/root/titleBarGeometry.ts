import type { Platform } from "../../utils/platform.utils";

/**
 * Single source of truth for the title bar's geometry. `TitleBar` renders from
 * these values, `WindowResizeHandles` places its grips from them, and their
 * tests read the same constants, so the painted chrome and the invisible hit
 * targets cannot drift apart.
 */

/**
 * Resize grip edge thickness in px. Matches the hit area a native frame would
 * expose, intentionally thin so it never steals clicks from real content.
 */
export const EDGE = 4;

/** Corner grip size in px, larger so diagonal resize stays reachable. */
export const CORNER = 12;

/** Height of the title bar row. */
export const TITLE_BAR_HEIGHT = 40;

/**
 * CSS custom property a mounted title bar publishes its height through.
 *
 * The invariant is that a dialog is never inside the bar's subtree: MUI portals
 * it into the content region beside the bar (`appContentContainer`), and into
 * the body on a window that has no content region. Either way the backdrop
 * cannot read this module through the React tree, so the bar writes the
 * property on `document.documentElement` while it is mounted and removes it on
 * unmount. Unset means no bar is mounted, which is the welcome and composer
 * windows, so their overlays still cover the whole window.
 */
export const TITLE_BAR_INSET_VAR = "--maus-title-bar-inset";

/**
 * `top` for an overlay that has to begin below the title bar.
 *
 * The fallback is `0px` on purpose: a window without the bar must not reserve
 * a band that nothing paints into.
 */
export const titleBarInsetCss = `var(${TITLE_BAR_INSET_VAR}, 0px)`;

/**
 * Side of one caption cell: minimize, maximize, close.
 *
 * Square and exactly as tall as the bar, which is what the approved Windows
 * reference shows and what the native Windows frame does. Full-height cells
 * mean the hover fill reaches the window edge on all three sides, so the
 * cluster reads as part of the chrome rather than three floating targets.
 */
export const CAPTION_CELL_SIZE = TITLE_BAR_HEIGHT;

/** Width the three caption cells occupy, flush against the right edge. */
const captionClusterWidth = (): number => 3 * CAPTION_CELL_SIZE;

/**
 * Minimum target size in px. WCAG 2.2 Success Criterion 2.5.8 requires every
 * pointer target to be at least 24 by 24, measured on the clickable box rather
 * than the painted glyph.
 */
export const MIN_TARGET_SIZE = 24;

/**
 * Inline space the native macOS traffic lights occupy at the top-left of the
 * window, including the gap before the first app control.
 *
 * macOS draws and owns those lights (`trafficLightPosition` in
 * `tauri.macos.conf.json` places the cluster at x = 20), so the renderer only
 * reserves room for them. Keeping the two in one place is what stops the native
 * cluster from overlapping the theme toggle when the configuration changes: 20px
 * inset + three 12px lights with 8px gaps + 12px of breathing room.
 *
 * The bar's height stays 40 on macOS even though AppKit's own title bar is 28pt.
 * The bar is the app's header, not a reimplementation of the native one: the
 * lights are placed at y = 13 so a 14pt button centres in it, and the guard in
 * `scripts/ci/tauri-window-config.test.mjs` fails if that pairing drifts.
 */
export const MAC_TRAFFIC_LIGHT_INSET = 20 + 3 * 12 + 2 * 8 + 12;

/**
 * Who owns each piece of window chrome for a platform.
 *
 * Every consumer asks this one question instead of re-deriving it from the
 * platform name. That is deliberate: the bar, the resize grips and the
 * density thresholds used to test the platform separately, so a change to one
 * could leave the others claiming the window still had a custom frame.
 */
export type TitleBarChrome = {
  /** The bar paints minimize, maximize and close cells at its right edge. */
  captionCells: boolean;
  /** Reserve the top-left inset the native traffic lights sit in. */
  reserveTrafficLights: boolean;
  /** The bar is a drag surface and toggles maximize on double click. */
  dragRegion: boolean;
  /** The window is frameless and needs explicit edge resize grips. */
  resizeGrips: boolean;
};

/**
 * Windows keeps the frameless chrome the product was designed around, so the
 * bar paints its own caption cells and supplies the drag surface and resize
 * grips. Linux hands the entire frame to the window manager, because the
 * desktop environment's own decorations already provide move, resize, snap and
 * the window menu. macOS keeps the bar for branding and drag, but the traffic
 * lights are the OS's own, drawn over the bar's leading inset.
 *
 * A host with no platform plugin (the browser preview, unit tests) answers
 * like Windows, because that is the chrome with the most moving parts and the
 * one worth inspecting without a native window.
 */
export const titleBarChrome = (platform: Platform): TitleBarChrome => {
  switch (platform) {
    case "macos":
      return {
        captionCells: false,
        reserveTrafficLights: true,
        dragRegion: true,
        resizeGrips: false,
      };
    case "linux":
      return {
        captionCells: false,
        reserveTrafficLights: false,
        dragRegion: false,
        resizeGrips: false,
      };
    default:
      return {
        captionCells: true,
        reserveTrafficLights: false,
        dragRegion: true,
        resizeGrips: true,
      };
  }
};

/** Square side of `ThemeModeToggle` in px. */
const THEME_TOGGLE_SIZE = 28;

/** Rendered inline width of the `1.4rem` `Logo` mark (22.4px rounded up). */
const LOGO_MARK_SIZE = 23;

/** Gap between `Logo` mark and `"mausVoice"` wordmark in roomy vs. compact chrome. */
export const LOGO_WORDMARK_GAP = 6;
export const COMPACT_LOGO_WORDMARK_GAP = 5;

/**
 * Full inline width of the `"mausVoice"` wordmark in `TAN-PARADISO` at `0.85rem`
 * (measured at 79.3px in Chromium, rounded up with subpixel slack).
 */
const LOGO_WORDMARK_WIDTH = 82;

/**
 * Minimum inline space where a truncated wordmark (`"maus…"`) still reads as
 * the product name. Below this budget the wordmark hides cleanly so the mark,
 * theme toggle, drag region, and window controls never crowd.
 */
const MIN_WORDMARK_VISIBLE_WIDTH = 48;

/**
 * Minimum open drag/double-click span preserved between the left branding
 * cluster and the right caption cluster (or right bar edge on macOS).
 */
export const MIN_DRAG_REGION_WIDTH = 48;

/**
 * Open drag span above which the bar keeps its roomy padding. Below this
 * budget, controls tighten to reclaim drag space while keeping `"mausVoice"`
 * visible.
 */
const ROOMY_DRAG_REGION_TARGET = 360;

/*
 * The derived helpers below read the constants above, so they sit after every
 * one of them is declared. A helper that named a later constant would work at
 * runtime and still be a trap for the next reader.
 *
 * The cluster's vertical position is deliberately absent. The bar centres it
 * with `alignItems`, so a constant here would be a second copy of that rule that
 * no test could keep honest. Reason about the row vertically in terms of the top
 * frame band instead.
 */

/**
 * Horizontal space occupied by padding, window controls, theme toggle, and the
 * logo mark — everything in the bar except the wordmark (and its gap) and the
 * open middle drag span.
 */
const titleBarFixedChromeWidth = (
  platform: Platform,
  compact: boolean,
): number => {
  const chrome = titleBarChrome(platform);
  const toggleToLogoGap = compact ? 6 : 8;
  const core = THEME_TOGGLE_SIZE + toggleToLogoGap + LOGO_MARK_SIZE;
  if (chrome.captionCells) {
    const barLeftPad = compact ? 6 : 8;
    const clusterLeftPad = compact ? 2 : 4;
    return barLeftPad + clusterLeftPad + core + captionClusterWidth();
  }
  const barSidePad = compact ? 10 : 12;
  const clusterLeftPad = compact ? 6 : 8;
  if (chrome.reserveTrafficLights) {
    // The native lights already carry the bar's leading inset, so on macOS the
    // bar itself starts at the window edge and the cluster opens with the
    // reserved spacer instead of its usual small padding.
    return MAC_TRAFFIC_LIGHT_INSET + clusterLeftPad + core + barSidePad;
  }
  // Linux hands the frame to the window manager and paints nothing on either
  // edge, so both sides keep the same padding.
  return barSidePad + clusterLeftPad + core + barSidePad;
};

/**
 * Logical width at or below which the bar tightens control spacing while
 * keeping the wordmark visible.
 */
export const compactChromeThreshold = (platform: Platform): number =>
  titleBarFixedChromeWidth(platform, false) +
  LOGO_WORDMARK_GAP +
  LOGO_WORDMARK_WIDTH +
  ROOMY_DRAG_REGION_TARGET;

/**
 * Logical width at or below which even a truncated wordmark no longer has
 * `MIN_WORDMARK_VISIBLE_WIDTH` alongside controls and `MIN_DRAG_REGION_WIDTH`.
 */
export const wordmarkHideThreshold = (platform: Platform): number =>
  titleBarFixedChromeWidth(platform, true) +
  COMPACT_LOGO_WORDMARK_GAP +
  MIN_WORDMARK_VISIBLE_WIDTH +
  MIN_DRAG_REGION_WIDTH -
  1;

/**
 * Whether the bar should tighten control spacing.
 *
 * `width` is in logical CSS pixels. `null` means the size is not known yet,
 * which renders the roomy default so the bar never flashes compact on first
 * paint.
 */
export const isCompactWidth = (
  width: number | null,
  platform: Platform = "unknown",
): boolean =>
  width !== null && width > 0 && width <= compactChromeThreshold(platform);

/**
 * Whether the `"mausVoice"` wordmark must hide because horizontal space has
 * dropped below the readable truncation floor.
 */
export const isWordmarkHidden = (
  width: number | null,
  platform: Platform = "unknown",
): boolean =>
  width !== null && width > 0 && width <= wordmarkHideThreshold(platform);
