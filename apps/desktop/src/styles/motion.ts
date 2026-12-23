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
 * Home metric odometer. The wheel lands on a short spring with a small bounce so
 * the stop reads as a physical detent instead of an abrupt cut. The per-wheel
 * timing stays predictable, so the displayed snapshot commits after the wheel
 * lands and the static digit uses the same box as the wheel.
 */
export const odometer = {
  /** Quiet window before a changed metric starts rolling. */
  settleMs: 1400,
  /** A one-step wheel's travel. */
  rollSeconds: 0.62,
  /** Extra travel time for each further step, so a wheel keeps a steady speed. */
  stepSeconds: 0.075,
  /** Longest one wheel may take, so a large jump still lands promptly. */
  maxRollSeconds: 1.45,
  /** Right-to-left start offset between changed digit positions. */
  staggerSeconds: 0.07,
  /** Slack between the last wheel landing and the snapshot commit. */
  commitBufferMs: 180,
} as const;

/** The wheel accelerates, spins, then settles into its detent. No overshoot. */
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

/**
 * The wheel's settle. A small bounce makes the stop read as a physical detent;
 * `visualDuration` keeps the per-wheel timing predictable so the snapshot
 * commits after the wheel lands.
 */
export const odometerWheelSpring = {
  type: "spring",
  visualDuration: odometer.rollSeconds,
  bounce: 0.22,
  restDelta: 0.001,
} as const;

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
