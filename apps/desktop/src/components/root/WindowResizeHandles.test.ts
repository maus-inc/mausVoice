import { describe, expect, it } from "vitest";
import {
  CAPTION_CELL_SIZE,
  CORNER,
  EDGE,
  TITLE_BAR_HEIGHT,
  titleBarChrome,
} from "./titleBarGeometry";
import { getGrips } from "./WindowResizeHandles";

const WINDOW = { width: 1000, height: 700 };
const FRAME = EDGE;

type Rect = { left: number; top: number; right: number; bottom: number };

const startEdge = (
  start: number | undefined,
  end: number | undefined,
  size: number | undefined,
  extent: number,
): number => start ?? extent - (end ?? 0) - (size ?? 0);

const endEdge = (
  start: number,
  size: number | undefined,
  end: number | undefined,
  extent: number,
): number => (size !== undefined ? start + size : extent - (end ?? 0));

const toRect = (p: Record<string, number>): Rect => {
  const left = startEdge(p.left, p.right, p.width, WINDOW.width);
  const top = startEdge(p.top, p.bottom, p.height, WINDOW.height);
  return {
    left,
    top,
    right: endEdge(left, p.width, p.right, WINDOW.width),
    bottom: endEdge(top, p.height, p.bottom, WINDOW.height),
  };
};

const gripRect = (direction: string) => {
  const grip = getGrips().find((g) => g.direction === direction);
  if (!grip) throw new Error(`Expected a grip for direction "${direction}"`);
  return toRect(grip.position);
};

describe("which platforms get explicit resize grips", () => {
  it.each([
    ["windows", true],
    ["unknown", true],
    ["macos", false],
    ["linux", false],
  ] as const)("%s -> %s", (platform, expected) => {
    expect(titleBarChrome(platform).resizeGrips).toBe(expected);
  });
});

describe("grip layout", () => {
  it("covers every edge and corner exactly once", () => {
    expect(
      getGrips()
        .map((g) => g.direction)
        .sort(),
    ).toEqual(
      [
        "East",
        "North",
        "NorthEast",
        "NorthWest",
        "South",
        "SouthEast",
        "SouthWest",
        "West",
      ].sort(),
    );
  });

  it("keeps the whole right edge resizable, including alongside the caption cells", () => {
    const east = gripRect("East");
    const northEast = gripRect("NorthEast");
    // East picks up exactly where the NorthEast corner ends: no dead band, and
    // the strip reaches the top of the window rather than stopping below the
    // bar, which is what a native frame does.
    expect(east.top).toBe(northEast.bottom);
    expect(east.top).toBeLessThan(TITLE_BAR_HEIGHT);
    expect(northEast.top).toBe(0);
    expect(northEast.right).toBe(WINDOW.width);
  });

  it("gives the top-right corner a square diagonal target", () => {
    const rect = gripRect("NorthEast");
    expect(rect.right - rect.left).toBe(CORNER);
    expect(rect.bottom - rect.top).toBe(CORNER);
  });

  it("keeps every grip inside the frame thickness except the corner squares", () => {
    for (const grip of getGrips()) {
      const rect = toRect(grip.position);
      const width = rect.right - rect.left;
      const height = rect.bottom - rect.top;
      if (
        grip.direction.includes("North") ||
        grip.direction.includes("South")
      ) {
        expect(height, grip.direction).toBe(
          grip.direction.length > 5 ? CORNER : FRAME,
        );
      }
      if (grip.direction.includes("East") || grip.direction.includes("West")) {
        expect(width, grip.direction).toBe(
          grip.direction.length > 4 ? CORNER : FRAME,
        );
      }
    }
  });

  it("leaves the centre of the close cell reachable", () => {
    // The corner square covers the top-right CORNER of the close cell, which is
    // the same corner a native frame gives to the diagonal resize, and the East
    // strip covers the outer EDGE pixels. The middle of the cell must still
    // reach the button, or the control would be unusable from its own centre.
    const centreX = WINDOW.width - CAPTION_CELL_SIZE / 2;
    const centreY = TITLE_BAR_HEIGHT / 2;
    const covering = getGrips()
      .map((grip) => toRect(grip.position))
      .filter(
        (rect) =>
          centreX > rect.left &&
          centreX < rect.right &&
          centreY > rect.top &&
          centreY < rect.bottom,
      );
    expect(covering).toEqual([]);
  });
});
