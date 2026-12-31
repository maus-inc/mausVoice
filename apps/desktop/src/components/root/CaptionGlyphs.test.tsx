// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  CAPTION_GLYPHS,
  CAPTION_GLYPH_SIZE,
  CAPTION_GLYPH_STROKE,
  type CaptionGlyphName,
} from "./CaptionGlyphs";

/**
 * The glyphs are drawn against the approved Windows caption reference, and the
 * two properties that reference depends on are that the stroke is a whole CSS
 * pixel and that every edge lands on a whole pixel too. Those are structural
 * facts about the numbers, so they are asserted here rather than eyeballed in a
 * screenshot: a 1.33px stroke or a 3.5px edge is exactly what makes a small
 * glyph look soft, and both are one careless edit away.
 */

const NUMBERS = /-?\d+(?:\.\d+)?/g;

const numbersOf = (name: CaptionGlyphName): number[] => {
  const shape = CAPTION_GLYPHS[name];
  if (shape.kind === "rect") {
    // `rx` is excluded on purpose: a corner curve cannot land on a pixel grid,
    // and only straight edges are what the whole-pixel rule is about.
    return [shape.x, shape.y, shape.width, shape.height];
  }
  return (
    shape.d
      .split(/[A-Za-z]/)
      .join(" ")
      .match(NUMBERS) ?? []
  ).map(Number);
};

const names = Object.keys(CAPTION_GLYPHS) as CaptionGlyphName[];

describe("caption glyph geometry", () => {
  it("draws a whole-pixel stroke", () => {
    // Not a half pixel and not a fraction: a stroke centred between device
    // pixels is what the renderer blurs, at exactly the size that needs to be
    // sharp.
    expect(CAPTION_GLYPH_STROKE % 1).toBe(0);
    expect(CAPTION_GLYPH_STROKE).toBeGreaterThanOrEqual(2);
  });

  it.each(names)("keeps every %s edge on a whole pixel", (name) => {
    for (const value of numbersOf(name)) {
      expect(value % 1, `${name}: ${value}`).toBe(0);
    }
  });

  it.each(names)("keeps %s inside the glyph box", (name) => {
    const half = CAPTION_GLYPH_STROKE / 2;
    const values = numbersOf(name);
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) {
      expect(value, `${name}: ${value}`).toBeGreaterThanOrEqual(0);
      expect(value, `${name}: ${value}`).toBeLessThanOrEqual(
        CAPTION_GLYPH_SIZE,
      );
    }
    const shape = CAPTION_GLYPHS[name];
    if (shape.kind === "rect") {
      // The stroke straddles the path, so the painted box must still fit.
      expect(shape.x - half).toBeGreaterThanOrEqual(0);
      expect(shape.y - half).toBeGreaterThanOrEqual(0);
      expect(shape.x + shape.width + half).toBeLessThanOrEqual(
        CAPTION_GLYPH_SIZE,
      );
      expect(shape.y + shape.height + half).toBeLessThanOrEqual(
        CAPTION_GLYPH_SIZE,
      );
    }
  });

  it("centres every glyph on the same point", () => {
    // The three sit in identical cells, so a glyph that is not centred reads as
    // a misaligned cluster even when each one is individually plausible.
    const centre = CAPTION_GLYPH_SIZE / 2;
    const shape = CAPTION_GLYPHS.maximize;
    if (shape.kind !== "rect") throw new Error("maximize must be a rectangle");
    expect(shape.x + shape.width / 2).toBe(centre);
    expect(shape.y + shape.height / 2).toBe(centre);

    const close = numbersOf("close");
    // Two crossing lines, each from one corner of a centred square to the other.
    expect(close).toHaveLength(8);
    expect(close[0] + close[2]).toBe(CAPTION_GLYPH_SIZE);
    expect(close[1] + close[3]).toBe(CAPTION_GLYPH_SIZE);
    expect(close[4] + close[6]).toBe(CAPTION_GLYPH_SIZE);
    expect(close[5] + close[7]).toBe(CAPTION_GLYPH_SIZE);

    // A horizontal line: one y, and two x ends around the centre.
    const minimize = numbersOf("minimize");
    expect(minimize).toHaveLength(3);
    expect(minimize[1]).toBe(centre);
    expect(minimize[0] + minimize[2]).toBe(CAPTION_GLYPH_SIZE);
  });

  it("keeps the cross inside the maximize outline, as the reference draws it", () => {
    // The approved reference draws a close cross smaller than the maximize
    // outline. Drawing all three at the box edge is what made the cluster read
    // as three equal, unlabelled targets, so the relation between the two sizes
    // is part of the design rather than a coincidence. The maximize keeps its
    // custom landscape 14 by 10 box, so the cross matches its height at most
    // while staying narrower. The cross sits at the upper end of that band so
    // the packaged close does not read as too small.
    const maximize = CAPTION_GLYPHS.maximize;
    if (maximize.kind !== "rect") throw new Error("maximize must be a rect");
    const close = numbersOf("close");
    const closeWidth = close[2] - close[0];
    expect(closeWidth).toBeLessThan(maximize.width);
    expect(close[3] - close[1]).toBeLessThanOrEqual(maximize.height);
  });

  it("keeps the glyph box at the shipped 16 CSS pixels", () => {
    // The issue this implements forbids enlarging the icons to fix sharpness, so
    // the box is asserted rather than left to drift with the geometry above.
    expect(CAPTION_GLYPH_SIZE).toBe(16);
  });

  it("keeps the maximize box wider than it is tall, and the cross square", () => {
    // The reference draws a landscape maximize outline and a square cross. A
    // square maximize glyph is the iOS one, and it reads as the wrong platform.
    const maximize = CAPTION_GLYPHS.maximize;
    if (maximize.kind !== "rect") throw new Error("maximize must be a rect");
    expect(maximize.width).toBeGreaterThan(maximize.height);

    const close = numbersOf("close");
    expect(close[2] - close[0]).toBe(close[3] - close[1]);
  });
});
