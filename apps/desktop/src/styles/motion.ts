import { useSyncExternalStore } from "react";
import type { Transition, Variants } from "framer-motion";

/** Emil Kowalski–style motion tokens for product UI. */
export const easeOutQuint = [0.23, 1, 0.32, 1] as const;
export const easeOutCubic = [0.33, 1, 0.68, 1] as const;
export const easeInOutCubic = [0.645, 0.045, 0.355, 1] as const;

export const cssEase = (points: readonly number[]): string =>
  `cubic-bezier(${points.join(", ")})`;

export const duration = {
  instant: 0.1,
  fast: 0.15,
  base: 0.2,
  enter: 0.25,
  exit: 0.18,
  /** One illustration stroke draw. Longer than a transition, played once. */
  draw: 0.42,
} as const;

/**
 * The pause the platform leaves before it shows a caption tooltip. Kept apart
 * from `duration` because it gates a delayed reveal rather than an animation,
 * so reduced motion does not shorten it.
 */
export const tooltipOpenDelayMs = 500;

/**
 * How long a History save may run before its placeholder is painted. A write
 * that settles inside this window never flashes a skeleton, and the real row
 * takes the slot directly. It gates a reveal rather than an animation, so it
 * stays outside `duration` the way `tooltipOpenDelayMs` does.
 */
export const pendingHistoryRevealDelayMs = 100;

/**
 * How a History placeholder resolves into the row that replaced it.
 *
 * The bars leave on the exit budget while the saved row sharpens from
 * `blurPx` on the enter budget, so the replacement reads as one resolve
 * instead of a cut. Asymmetric on purpose: a cross-fade with equal halves
 * looks reluctant to finish (`engineering/motion-design.md`).
 */
export const rowResolve = {
  inSeconds: duration.base,
  outSeconds: duration.exit,
  blurPx: 4,
} as const;

/** How long the leaving placeholder stays mounted beside the resolved row. */
export const rowResolveMs =
  Math.round(Math.max(rowResolve.inSeconds, rowResolve.outSeconds) * 1000) + 40;

/**
 * Builds a CSS `transition` declaration from the shared duration and easing
 * tokens (`cssTransition("opacity")` -> `"opacity 150ms cubic-bezier(…)"`), so
 * product surfaces never hardcode `150ms` or `ease` inline. Defaults to the
 * micro-feedback budget (`duration.fast` + `easeOutCubic`) that DESIGN.md and
 * #406 §3 assign to hover, focus, and reveal repaints.
 */
export const cssTransition = (
  property: string,
  seconds: number = duration.fast,
  easing: readonly [number, number, number, number] = easeOutCubic,
): string => `${property} ${Math.round(seconds * 1000)}ms ${cssEase(easing)}`;

/** Continuous loading spin: one full turn on the base pulse, never eased. */
export const spinContinuous = {
  repeat: Infinity,
  duration: duration.base * 4,
  ease: "linear",
} as const;

/**
 * One turn of the updater's ring and glyph. Slower than the pulse a skeleton
 * uses: the sidebar row sits still beside the label, so a quick spin reads as a
 * flicker rather than as work in progress.
 */
export const updaterSpinSeconds = 1.2;

/** Quiet skeleton breathing cycle: slow symmetric opacity pulse, no bounce. */
export const skeletonPulse = {
  duration: duration.base * 9,
  ease: easeInOutCubic,
  minOpacity: 0.48,
  maxOpacity: 0.85,
} as const;

export const springSnappy = {
  type: "spring" as const,
  stiffness: 420,
  damping: 32,
  mass: 0.8,
};
export const springSoft = {
  type: "spring" as const,
  stiffness: 280,
  damping: 28,
  mass: 0.9,
};

/** Watermelon popLayout icon swap (copy-confirm / voice-transcribe). */
export const springPop = {
  type: "spring" as const,
  duration: 0.3,
  bounce: 0,
};

/** Short press-down feedback for custom pressable surfaces. */
export const pressScale = 0.97;
export const pressTransition: Transition = {
  duration: duration.instant,
  ease: easeOutCubic,
};

/**
 * Home metric odometer wheels, after the Bencho Time Scrubber digit (`Digit`
 * in `Scrub.tsx`, `Scrub.css`). A one-step wheel travels in 220ms on
 * `cubic-bezier(0.24, 1.34, 0.38, 1)`, so the digit overshoots its detent and
 * settles back instead of stopping dead, and the strip smears with a brief
 * 2px blur over 260ms while it moves. Multi-step wheels add `stepSeconds` per
 * extra step so a long jump keeps a steady speed instead of blurring past.
 * The per-wheel timing stays predictable, so the displayed snapshot commits
 * after the wheel lands, and settled digits render in the same window boxes
 * as rolling ones.
 */
export const odometer = {
  /** Quiet window before a changed metric starts rolling. */
  settleMs: 1400,
  /** A one-step wheel's travel: the Bencho 220ms transition. */
  rollSeconds: 0.22,
  /** Extra travel time for each further step, so a wheel keeps a steady speed. */
  stepSeconds: 0.06,
  /** Longest one wheel may take, so a large jump still lands promptly. */
  maxRollSeconds: 0.9,
  /** Right-to-left start offset between changed digit positions. */
  staggerSeconds: 0.07,
  /** Slack between the last wheel landing and the snapshot commit. */
  commitBufferMs: 180,
  /** How long the strip stays smeared while it rolls. */
  blurSeconds: 0.26,
  /** Peak smear while a wheel rolls, in pixels. */
  blurPx: 2,
} as const;

/** Entering and leaving digit widths: accelerate, then settle. No overshoot. */
export const odometerRollEase = [0.45, 0, 0.1, 1] as const;

export const odometerRoll: Transition = {
  duration: odometer.rollSeconds,
  ease: odometerRollEase,
};

/**
 * A wheel's travel time: one step is `rollSeconds`, each further step adds
 * `stepSeconds`, and a long jump is capped so it still lands promptly.
 */
export const odometerWheelSeconds = (steps: number) =>
  Math.min(
    odometer.maxRollSeconds,
    odometer.rollSeconds + Math.max(0, steps - 1) * odometer.stepSeconds,
  );

/** The Bencho overshoot curve: the digit passes its detent, then settles. */
export const odometerWheelEase = [0.24, 1.34, 0.38, 1] as const;

// The smear envelope reuses `easeOutCubic`; its duration is the wheel's own
// travel time, so the blur peaks mid-roll and is sharp at both ends.

/** Shared enter/exit language: fade with a small rise in, lift out. */
export const riseVariants: Variants = {
  hidden: { opacity: 0, y: 6, scale: 0.99 },
  shown: { opacity: 1, y: 0, scale: 1 },
  gone: { opacity: 0, y: -6, scale: 0.99 },
};

/** Opacity-only enter/exit for reduced motion. */
export const fadeVariants: Variants = {
  hidden: { opacity: 0 },
  shown: { opacity: 1 },
  gone: { opacity: 0 },
};

export const enterTransition: Transition = springSnappy;
export const exitTransition: Transition = { duration: duration.exit };

/** Layout continuity for reordering or resizing content. */
export const layoutTransition: Transition = springSoft;

/** Brief emphasis pop for state confirmation. */
export const emphasisTransition: Transition = {
  type: "spring",
  stiffness: 550,
  damping: 16,
  mass: 0.7,
};

export const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
/**
 * Below this window height an expanded caption band would cover every
 * focusable row, so the band scrolls away instead of collapsing. The engine
 * and the page shell both read this one string.
 */
export const collapsingHeaderDisabledQuery = "(max-height: 420px)";

/**
 * Matches a pointer that cannot hover, which on every current platform means a
 * touch screen. Any control whose only affordance is a :hover state has to
 * carry a resting state under this query, or it is invisible on touch.
 */
export const noHoverQuery = "(hover: none)";

/**
 * Shared subscription for {@link noHoverQuery}.
 *
 * `useMediaQuery` attaches a fresh `matchMedia` listener per call, so calling
 * it once per rendered message means a hundred messages add a hundred
 * subscriptions that all fire on the same change. One module-level listener
 * feeds every caller instead.
 */
const noHoverListeners = new Set<(matches: boolean) => void>();
let noHoverMediaQuery: MediaQueryList | null = null;

/** Whether the environment can answer the query at all. */
const canMatchMedia = (): boolean =>
  typeof globalThis.matchMedia === "function";

/**
 * Build the shared `MediaQueryList` and wire its one `change` listener.
 *
 * Called from {@link subscribeNoHover} rather than from the snapshot reader,
 * because React requires `getSnapshot` to be free of side effects: a
 * concurrent render can be started and thrown away without ever committing,
 * and an abandoned render must not leave a listener attached. Subscribing runs
 * in the effect phase, which is the phase that is allowed to do work.
 */
const ensureNoHoverMediaQuery = (): MediaQueryList | null => {
  if (!noHoverMediaQuery && canMatchMedia()) {
    noHoverMediaQuery = globalThis.matchMedia(noHoverQuery);
    // Only the modern registration is used. `addListener` is deprecated and
    // kept the deprecated-call lint open; every engine that can answer a hover
    // query can also register for it.
    if (typeof noHoverMediaQuery.addEventListener === "function") {
      noHoverMediaQuery.addEventListener("change", (event) => {
        for (const each of noHoverListeners) each(event.matches);
      });
    }
  }
  return noHoverMediaQuery;
};

/** Pure read of the current match state. Never builds anything. */
const readNoHover = (): boolean => noHoverMediaQuery?.matches ?? false;

const subscribeNoHover = (listener: (matches: boolean) => void) => {
  // Subscribing is what creates the query, so a caller that only ever renders
  // without committing never leaves a listener behind.
  ensureNoHoverMediaQuery();
  noHoverListeners.add(listener);
  return () => {
    noHoverListeners.delete(listener);
  };
};

/**
 * True when the pointer cannot hover, so a hover-only affordance would never
 * appear. One subscription is shared across every caller.
 *
 * Assumes hover, which is the safe default: a caller that only reveals on hover
 * then keeps its resting state rather than hiding a control entirely.
 */
export const useNoHoverPointer = (): boolean =>
  useSyncExternalStore(subscribeNoHover, readNoHover, () => false);
