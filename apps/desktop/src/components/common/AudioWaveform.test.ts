import { describe, expect, it } from "vitest";

import { waveAmplitude } from "./AudioWaveform";

const MULTIPLIERS = [1.6, 1.35, 1.05];
const STROKE = 1.6;

describe("waveAmplitude", () => {
  it("keeps a full level inside the meter at every height", () => {
    for (const height of [12, 36, 80]) {
      for (const multiplier of MULTIPLIERS) {
        const peak = waveAmplitude(height, STROKE, 1, multiplier);
        expect(peak + STROKE / 2).toBeLessThanOrEqual(height / 2);
      }
    }
  });

  it("still fills most of the meter at a full level", () => {
    const peak = waveAmplitude(36, STROKE, 1, 1.6);
    const room = (36 - STROKE) / 2 - 2.5;
    expect(peak).toBeGreaterThan(room * 0.8);
  });

  it("draws a taller wave the louder the level", () => {
    expect(waveAmplitude(36, STROKE, 0.8, 1.6)).toBeGreaterThan(
      waveAmplitude(36, STROKE, 0.2, 1.6),
    );
  });

  it("keeps the stroke visible at silence without leaving a short meter", () => {
    expect(waveAmplitude(36, STROKE, 0, 1.6)).toBeGreaterThan(0);
    expect(waveAmplitude(4, STROKE, 1, 1.6)).toBeLessThanOrEqual(0.5);
  });
});
