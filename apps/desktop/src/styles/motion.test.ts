import { describe, expect, it } from "vitest";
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

  it("builds CSS transitions from the shared duration and easing tokens", () => {
    // Default is the fast-feedback token with the shared ease-out curve.
    expect(cssTransition("opacity")).toBe(
      `opacity ${duration.fast}s ${cssEase(easeOutCubic)}`,
    );
    // A slower state change and a specific curve are explicit, not literal.
    expect(cssTransition("flex-grow", duration.exit, easeOutQuint)).toBe(
      `flex-grow ${duration.exit}s ${cssEase(easeOutQuint)}`,
    );
    // The emitted string carries no hardcoded millisecond literal, which is
    // what the motion-token-coverage guard relies on.
    expect(cssTransition("background-color")).not.toMatch(/\d+ms/);
  });
});
