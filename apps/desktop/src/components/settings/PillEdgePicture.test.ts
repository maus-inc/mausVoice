import { describe, expect, it } from "vitest";
import {
  EDGE_SILHOUETTE,
  PILL_EDGE_PICTURE_LAYOUT,
  REST_SILHOUETTE,
} from "./PillEdgePicture";

/**
 * The picture exists to be honest, so what is worth testing is its honesty
 * rather than its markup.
 *
 * The two silhouettes come from the pill's own captured paint frames: the body
 * measures 120 by 32 device pixels at rest, and 109 by 34 held against a window
 * edge. A drawing that drifted from those numbers would promise a change the
 * renderer does not make, and someone would then turn the control off expecting
 * more than they get.
 */
describe("pill edge picture", () => {
  it("draws the tilt the capture measured, not a bigger one", () => {
    expect(EDGE_SILHOUETTE.width).toBeLessThan(REST_SILHOUETTE.width);
    expect(EDGE_SILHOUETTE.height).toBeGreaterThan(REST_SILHOUETTE.height);

    const narrowing =
      (REST_SILHOUETTE.width - EDGE_SILHOUETTE.width) / REST_SILHOUETTE.width;
    const swelling =
      (EDGE_SILHOUETTE.height - REST_SILHOUETTE.height) /
      REST_SILHOUETTE.height;

    // A redrawn diagram that doubled the effect would still satisfy the two
    // inequalities above, so the amounts are bounded as well.
    expect(narrowing).toBeGreaterThan(0.05);
    expect(narrowing).toBeLessThan(0.15);
    expect(swelling).toBeGreaterThan(0.03);
    expect(swelling).toBeLessThan(0.12);
  });

  it("draws both shapes to one scale", () => {
    // Drawn to one scale or not drawn honestly: fitting each shape to its own
    // box would make the edge shape the same size as the resting one and the
    // picture would show nothing at all.
    const { rest, edge } = PILL_EDGE_PICTURE_LAYOUT;
    const restScale = rest.height / REST_SILHOUETTE.height;
    const edgeScale = edge.height / EDGE_SILHOUETTE.height;
    expect(restScale).toBeCloseTo(edgeScale, 6);
    expect(rest.width).toBeCloseTo(REST_SILHOUETTE.width * edgeScale, 6);
    expect(edge.width).toBeCloseTo(EDGE_SILHOUETTE.width * edgeScale, 6);
  });

  it("stays inside the row's text column", () => {
    // The label column is what the picture sits in, and a drawing wider than it
    // would either clip or push the row's control out of line with its
    // neighbours. The column's widest measured case is 340px at the narrow end.
    expect(PILL_EDGE_PICTURE_LAYOUT.canvasWidth).toBeLessThan(340);
    // And it must not be so small that the tilt disappears at 1x.
    expect(PILL_EDGE_PICTURE_LAYOUT.canvasWidth).toBeGreaterThan(160);
  });
});
