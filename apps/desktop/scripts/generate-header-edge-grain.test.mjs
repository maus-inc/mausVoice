import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  GRAIN_PEAK_ALPHA,
  GRAIN_SIZE,
  buildGrainPixels,
  buildGrainPng,
} from "./generate-header-edge-grain.mjs";

/**
 * The grain tile is a committed asset, so nothing regenerates it during a
 * build: a hand edit or a changed parameter would ship silently. Re-running
 * the generator and comparing bytes keeps the committed tile and the values
 * that produce it in step.
 */
const here = dirname(fileURLToPath(import.meta.url));
const committed = join(here, "..", "src", "assets", "header-edge-grain.png");

describe("header edge grain", () => {
  it("matches the committed tile byte for byte", () => {
    expect(buildGrainPng().equals(readFileSync(committed))).toBe(true);
  });

  it("carries both polarities so one tile serves both themes", () => {
    const pixels = buildGrainPixels();
    const inks = new Set();
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3] > 0) {
        inks.add(pixels[offset]);
      }
    }
    expect([...inks].toSorted()).toEqual([0, 255]);
  });

  it("stays transparent where it has no speckle and within the declared peak", () => {
    const pixels = buildGrainPixels();
    let transparent = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const alpha = pixels[offset + 3];
      if (alpha === 0) {
        transparent += 1;
      }
      expect(alpha).toBeLessThanOrEqual(GRAIN_PEAK_ALPHA);
    }
    expect(transparent).toBeGreaterThan(0);
    expect(pixels).toHaveLength(GRAIN_SIZE * GRAIN_SIZE * 4);
  });
});
