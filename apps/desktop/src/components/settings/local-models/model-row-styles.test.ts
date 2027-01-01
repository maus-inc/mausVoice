import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { ModelCatalogueList } from "./ModelCatalogueList";
import {
  catalogueColumnSx,
  catalogueGridTemplate,
  COMPARISON_BREAKPOINT,
  legendGridSx,
  rowGridSx,
  SCALE_COLUMN_WIDTH,
} from "./model-row-styles";

const tracks = (template: string) => template.split(/\s+(?![^()]*\))/).length;

const actions = {
  onSelect: () => undefined,
  onDownload: () => undefined,
  onPause: () => undefined,
  onResume: () => undefined,
  onCancel: () => undefined,
  onDelete: () => undefined,
};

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

/**
 * One container, owned by the catalogue column. A container per row and a
 * second on the legend measured separate boxes, so a scrollbar between them
 * drew the legend words over rows that had already dropped their bars.
 */
describe("catalogue container", () => {
  it("declares the inline-size container on the column only", () => {
    expect(catalogueColumnSx).toEqual({ containerType: "inline-size" });
    expect(rowGridSx(false)).not.toHaveProperty("containerType");
    expect(rowGridSx(true)).not.toHaveProperty("containerType");
  });

  it("puts that container on the element the legend and the rows share", () => {
    const list = ModelCatalogueList({
      items: [],
      actions,
      compact: false,
      search: "",
      onClearSearch: () => undefined,
    }) as ReactElement<{ sx: Record<string, unknown>; children: unknown }>;

    expect(list.props.sx).toMatchObject(catalogueColumnSx);
    const children = list.props.children as ReactElement[];
    expect(children).toHaveLength(2);
    expect(legendGridSx).not.toHaveProperty("containerType");
    expect(legendGridSx).toHaveProperty(COMPARISON_BREAKPOINT);
    expect(rowGridSx(false)).toHaveProperty(COMPARISON_BREAKPOINT);
  });
});
