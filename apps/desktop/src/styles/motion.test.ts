import { describe, expect, it } from "vitest";
import { getSkeletonBarSx } from "../components/common/skeleton-bar.styles";
import {
  cssEase,
  cssTransition,
  duration,
  easeInOutCubic,
  easeOutCubic,
  easeOutQuint,
  emphasisTransition,
  enterTransition,
  exitTransition,
  fadeVariants,
  layoutTransition,
  odometer,
  odometerRoll,
  odometerRollEase,
  odometerWheelEase,
  odometerWheelSeconds,
  pendingHistoryRevealDelayMs,
  pressScale,
  pressTransition,
  riseVariants,
  skeletonPulse,
  springSnappy,
  springSoft,
} from "./motion";

describe("motion profiles", () => {
  it("keeps the easing curves in the expected order", () => {
    expect([...easeOutQuint]).toEqual([0.23, 1, 0.32, 1]);
    expect([...easeOutCubic]).toEqual([0.33, 1, 0.68, 1]);
    expect([...easeInOutCubic]).toEqual([0.645, 0.045, 0.355, 1]);
  });

  it("builds css easing strings from the token arrays", () => {
    expect(cssEase(easeOutQuint)).toBe("cubic-bezier(0.23, 1, 0.32, 1)");
    expect(cssEase(easeOutCubic)).toBe("cubic-bezier(0.33, 1, 0.68, 1)");
  });

  it("builds css transitions from the shared duration and easing tokens", () => {
    expect(cssTransition("opacity")).toBe(
      "opacity 150ms cubic-bezier(0.33, 1, 0.68, 1)",
    );
    expect(cssTransition("transform", duration.instant, easeOutQuint)).toBe(
      "transform 100ms cubic-bezier(0.23, 1, 0.32, 1)",
    );
  });

  it("keeps press feedback short and subtle", () => {
    expect(pressScale).toBeGreaterThanOrEqual(0.95);
    expect(pressScale).toBeLessThan(1);
    expect(pressTransition).toMatchObject({ duration: duration.instant });
  });

  it("pairs enter and exit variants symmetrically", () => {
    expect(riseVariants.hidden).toMatchObject({ opacity: 0, scale: 0.99 });
    expect(riseVariants.shown).toMatchObject({ opacity: 1, y: 0, scale: 1 });
    expect(riseVariants.gone).toMatchObject({ opacity: 0, scale: 0.99 });
    expect(enterTransition).toBe(springSnappy);
    expect(exitTransition).toMatchObject({ duration: duration.exit });
  });

  it("keeps the fade variants free of translation and scale", () => {
    expect(fadeVariants.hidden).toEqual({ opacity: 0 });
    expect(fadeVariants.shown).toEqual({ opacity: 1 });
    expect(fadeVariants.gone).toEqual({ opacity: 0 });
  });

  it("drives layout continuity and emphasis with springs", () => {
    expect(layoutTransition).toBe(springSoft);
    expect(emphasisTransition).toMatchObject({ type: "spring" });
  });

  it("keeps the skeleton breathing pulse slow, symmetric, and low-amplitude", () => {
    expect(skeletonPulse.duration).toBeGreaterThanOrEqual(1.2);
    expect(skeletonPulse.ease).toBe(easeInOutCubic);
    expect(skeletonPulse.minOpacity).toBeGreaterThan(0.3);
    expect(skeletonPulse.maxOpacity).toBeLessThanOrEqual(1);
    expect(skeletonPulse.minOpacity).toBeLessThan(skeletonPulse.maxOpacity);
  });

  it("freezes skeleton bar animations when reduced motion is active via OS or MotionConfig", () => {
    const active = getSkeletonBarSx(false);
    const reduced = getSkeletonBarSx(true);
    expect(active.animation).toContain(`${skeletonPulse.duration}s`);
    expect(reduced.animation).toBe("none");
    expect(reduced.opacity).toBe(skeletonPulse.minOpacity);
  });

  it("keeps the Bencho odometer timing: a 220ms one-step wheel, scaled per extra step", () => {
    expect(odometer.settleMs).toBeGreaterThanOrEqual(1200);
    expect(odometer.settleMs).toBeLessThanOrEqual(1600);
    expect(odometer.staggerSeconds).toBeGreaterThanOrEqual(0.06);
    expect(odometer.staggerSeconds).toBeLessThanOrEqual(0.09);
    expect(odometer.rollSeconds).toBe(0.22);
    expect(odometer.stepSeconds).toBeGreaterThanOrEqual(0.05);
    expect(odometer.stepSeconds).toBeLessThanOrEqual(0.075);
    expect(odometer.maxRollSeconds).toBeGreaterThanOrEqual(
      odometer.rollSeconds + 8 * odometer.stepSeconds,
    );
    expect(odometer.maxRollSeconds).toBeLessThanOrEqual(1);
    expect(odometerRoll.duration).toBe(odometer.rollSeconds);
    expect(odometerRoll).not.toHaveProperty("type", "spring");
    expect(odometerRollEase[1]).toBeLessThanOrEqual(1);
    expect(odometerRollEase[3]).toBeLessThanOrEqual(1);
  });

  it("scales a wheel's time with its step distance", () => {
    expect(odometerWheelSeconds(1)).toBe(odometer.rollSeconds);
    expect(odometerWheelSeconds(7)).toBe(
      odometer.rollSeconds + 6 * odometer.stepSeconds,
    );
    expect(odometerWheelSeconds(40)).toBe(odometer.maxRollSeconds);
  });

  it("overshoots the detent on the Bencho curve and smears briefly while rolling", () => {
    expect([...odometerWheelEase]).toEqual([0.24, 1.34, 0.38, 1]);
    expect(odometerWheelEase[1]).toBeGreaterThan(1);
    expect(odometer.blurPx).toBe(2);
  });
});

describe("pending History reveal delay", () => {
  it("skips a fast save without making a slow one feel late", () => {
    expect(pendingHistoryRevealDelayMs).toBeGreaterThan(0);
    expect(pendingHistoryRevealDelayMs).toBeLessThanOrEqual(150);
  });
});
