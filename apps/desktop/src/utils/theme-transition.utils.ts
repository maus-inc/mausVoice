import { flushSync } from "react-dom";
import {
  cssEase,
  duration,
  easeInOutCubic,
  reducedMotionQuery,
} from "../styles/motion";
import { getPlatform } from "./env.utils";

/**
 * Set on `<html>` only while an explicit Light, Dark, or System choice
 * crossfades. The palette-driven properties below transition for that window
 * and nothing else.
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
 * Palette-driven paint only. Shadows, gradients, layout, and transforms are
 * deliberately absent: they snap at the start of the change instead of
 * animating each one separately.
 */
export const THEME_CROSSFADE_PROPERTIES = [
  "background-color",
  "border-color",
  "color",
  "fill",
  "stroke",
  "outline-color",
  "text-decoration-color",
] as const;

// 150 ms with symmetric easing. The window stays at the fast token, because a
// longer View Transition keeps the page from taking input for longer (see
// endOnPointer). An ease-out curve finishes most of the color change in the
// first third of the window, which reads as a snap. In-out keeps the change
// visible through the middle of the window.
export const THEME_CROSSFADE_DURATION_MS = Math.round(duration.fast * 1000);
export const THEME_CROSSFADE_EASING = cssEase(easeInOutCubic);

let generation = 0;
let crossfadeInFlight = false;
let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
// Only `skipTransition` is used. A structural type keeps this file independent
// of the DOM lib's `ViewTransition` shape, which differs between TypeScript
// versions.
let activeTransition: { skipTransition: () => void } | undefined;
let schemeObserver: MutationObserver | undefined;

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(reducedMotionQuery).matches;

/**
 * Same-document view transitions run where the engine supports them. Linux is
 * excluded: WebKitGTK 2.52.x can crash the web process when a page starts a
 * view transition without GPU acceleration, and a page cannot detect that
 * state. Linux therefore takes the CSS crossfade.
 */
const canUseViewTransition = (): boolean =>
  typeof document.startViewTransition === "function" &&
  getPlatform() !== "linux";

const release = (id: number): void => {
  if (id !== generation) {
    return;
  }
  crossfadeInFlight = false;
  document.documentElement.removeAttribute(THEME_CROSSFADE_ATTRIBUTE);
};

/**
 * Ends a native transition that is still animating its snapshot. Removing the
 * CSS attribute does not stop it, and a change that must snap cannot wait for
 * it. `skipTransition` ends the animation and keeps the new DOM state.
 */
const skipActiveTransition = (): void => {
  activeTransition?.skipTransition();
  activeTransition = undefined;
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
 * Applies a Light, Dark, or System change. Pass `animate: false` for
 * keyboard-invoked choices (DESIGN.md: keyboard-invoked actions never animate).
 * Reduced motion always snaps.
 */
export function changeThemeScheme(
  apply: () => void,
  options: { animate: boolean },
): void {
  const id = ++generation;
  clearTimeout(fallbackTimer);

  if (!options.animate || prefersReducedMotion()) {
    crossfadeInFlight = false;
    skipActiveTransition();
    document.documentElement.removeAttribute(THEME_CROSSFADE_ATTRIBUTE);
    apply();
    return;
  }

  crossfadeInFlight = true;

  if (canUseViewTransition()) {
    const transition = document.startViewTransition(() => {
      // A superseded transition may still run this callback. The newer change
      // has already applied its own theme, so this one must not overwrite it.
      if (id === generation) {
        applyExplicit(apply);
      }
    });
    activeTransition = transition;
    // A newer change skips this transition, which rejects `ready` with
    // AbortError. The newer change owns the window, so the skip is expected.
    transition.ready.catch(() => {});
    // While the snapshot runs, the browser hit-tests the page through it, so no
    // element receives a pointer event until it ends. Pointer movement or a
    // press ends this transition early, so the page takes input again at once.
    // A user reaches a control by moving to it, so the first movement is enough.
    const endOnPointer = (): void => {
      if (activeTransition === transition) {
        skipActiveTransition();
      }
    };
    const pointerOptions = { capture: true, passive: true } as const;
    document.addEventListener("pointermove", endOnPointer, pointerOptions);
    document.addEventListener("pointerdown", endOnPointer, pointerOptions);
    const settle = () => {
      document.removeEventListener("pointermove", endOnPointer, pointerOptions);
      document.removeEventListener("pointerdown", endOnPointer, pointerOptions);
      if (activeTransition === transition) {
        activeTransition = undefined;
      }
      release(id);
    };
    transition.finished.then(settle, settle);
    return;
  }

  // Style is flushed on both sides of the change, inside this task. The
  // transition then starts from the old colors and runs to the new ones on its
  // own clock. Leaving the flush to a later frame loses the transition when the
  // main thread is busy, because the window can close before the first frame.
  document.documentElement.setAttribute(THEME_CROSSFADE_ATTRIBUTE, "");
  flushStyle();
  applyExplicit(apply);
  flushStyle();
  fallbackTimer = setTimeout(() => release(id), THEME_CROSSFADE_DURATION_MS);
}

/** Forces pending style and layout work to run now, so the next change is a transition start. */
const flushStyle = (): void => {
  window.getComputedStyle(document.body).getPropertyValue("color");
};

/** True while an explicit crossfade owns the scheme change. */
export const isThemeCrossfadeActive = (): boolean => crossfadeInFlight;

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
  const observer = new MutationObserver(() => {
    // Any record left here is unrelated to an explicit choice, including an OS
    // change in System mode that lands inside a crossfade window.
    skipActiveTransition();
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
