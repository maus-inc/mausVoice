import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// rustfmt reflows these crates, so every assertion below reads with whitespace
// collapsed and runs of spaces around a call removed.
const read = (relativePath) =>
  readFileSync(resolve(repoRoot, relativePath), "utf8")
    .replace(/\s+/g, " ")
    .replace(/\s+\./g, ".");

const app = read("packages/rust_macos_pill/src/app.rs");
const boundary = read("packages/rust_pill_shared/src/boundary.rs");

describe("the macOS edge contact is measured in the space it is drawn in", () => {
  // A pure helper can be right and still be called with the wrong rectangle, so the
  // call site is what gets pinned. The macOS crate does not compile on Linux, which
  // is why this is a source contract and not a test in the crate.
  it("hands the tested pressure adapter the work area the clamp was built from", () => {
    assert.match(
      app,
      /pressure: drag_pressure_geometry\(clamp_frame, win_h, \(fx, fy\), \(pw, ph\)\)/,
      "the drag tick must pass the unshifted work area to the tested adapter",
    );
    assert.doesNotMatch(
      app,
      /monitor_rect_to_drag_space|work: monitor_rect_to_drag_space/,
      "the window-height shift moved the work area a whole window away",
    );
  });

  it("feeds the tested, mirrored contact into the drag composer", () => {
    assert.match(
      app,
      /state\.drag_edge_contact\.set\(\s*tick\.pressure\.contact\(output\.requested, tick\.edges\),?\s*\)/,
    );
    assert.match(
      app,
      /requested_edge_pressure_masked\([^;]*?\)\s*\.in_bottom_up_y\(\)/,
    );
    assert.match(
      app,
      /fn the_edge_pressure_request_is_measured_in_cocoa_space\(\)[\s\S]*?drag_pressure_geometry\(/,
    );
  });

  it("still asks for the masked form", () => {
    // A seam is not a wall; dropping the mask would dent the pill at a shared edge.
    assert.match(app, /requested_edge_pressure_masked\(/);
  });
});

describe("EdgeContact::in_bottom_up_y is the mirror it claims to be", () => {
  it("swaps only the vertical pair", () => {
    assert.match(
      boundary,
      /pub fn in_bottom_up_y\(self\) -> Self \{ Self \{ depth_min_x: self\.depth_min_x, depth_max_x: self\.depth_max_x, depth_min_y: self\.depth_max_y, depth_max_y: self\.depth_min_y, \} \}/,
      "mirroring x as well would move a press from the left of the screen to the right",
    );
  });
});
