import { describe, expect, it } from "vitest";
import {
  catalogueGridTemplate,
  COMPARISON_BREAKPOINT,
  rowGridSx,
  SCALE_COLUMN_WIDTH,
} from "./model-row-styles";

const tracks = (template: string) => template.split(/\s+(?![^()]*\))/).length;

/**
 * The comparison columns exist only while the container is wide enough to draw
 * them. A reserved track under the breakpoint starved the name column to zero
 * and left a narrow row with a mark, a size and an action and no model name.
 */
describe("catalogue grid", () => {
  it("draws three tracks when there is no comparison column", () => {
    const template = catalogueGridTemplate(false);
    expect(tracks(template)).toBe(3);
    expect(template).not.toContain(`${SCALE_COLUMN_WIDTH * 2}px`);
  });

  it("adds the comparison track ahead of the controls when asked", () => {
    const template = catalogueGridTemplate(true);
    expect(tracks(template)).toBe(4);
    expect(template).toContain("204px");
  });

  it("starts every row narrow and widens it only under the breakpoint", () => {
    const grid = rowGridSx(false);
    expect(tracks(grid.gridTemplateColumns)).toBe(3);
    const wide = grid[COMPARISON_BREAKPOINT] as { gridTemplateColumns: string };
    expect(tracks(wide.gridTemplateColumns)).toBe(4);
  });

  it("keeps a compact row narrow at every width", () => {
    const grid = rowGridSx(true);
    expect(tracks(grid.gridTemplateColumns)).toBe(3);
    expect(grid).not.toHaveProperty(COMPARISON_BREAKPOINT);
  });
});
