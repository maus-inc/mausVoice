import { describe, expect, it } from "vitest";
import { createWallClockTracker } from "./wall-clock.utils";

describe("createWallClockTracker", () => {
  it("reports no jump while the clock only moves forward", () => {
    const clock = createWallClockTracker();
    expect(clock.observe(1_000)).toBe(0);
    expect(clock.observe(1_500)).toBe(0);
    expect(clock.observe(2_000)).toBe(0);
  });

  it("reports the backwards jump revealed by a sample", () => {
    const clock = createWallClockTracker();
    clock.observe(10_000);
    expect(clock.observe(9_000)).toBe(1_000);
  });

  it("reports each rollback independently of earlier ones", () => {
    const clock = createWallClockTracker();
    clock.observe(10_000);
    expect(clock.observe(4_000)).toBe(6_000);
    expect(clock.observe(5_000)).toBe(0);
    expect(clock.observe(3_000)).toBe(2_000);
  });
});
