import { describe, expect, it } from "vitest";

import {
  extractRustBlock,
  readRepoSource,
} from "../../test/helpers/rust-source.utils";

/**
 * Contract: a click on the pill body must produce exactly one sound.
 *
 * The desktop side already plays the start/stop recording clip for the
 * `on-click-dictate` event that a body click emits. When the native pills also
 * emitted a `haptic_feedback` message for the same click, the user heard two
 * sounds per interaction. The recording chime owns this click, so the three
 * platform adapters must stay silent in `ClickAction::Pill` and must stay in
 * agreement with each other.
 */
const PILL_INPUT_FILES = [
  "packages/rust_windows_pill/src/input.rs",
  "packages/rust_macos_pill/src/input.rs",
  "packages/rust_gtk_pill/src/input.rs",
];

const DISPATCH_FILE = "packages/rust_pill_shared/src/interaction.rs";

const bodyClickArm = () =>
  extractRustBlock(readRepoSource(DISPATCH_FILE), "ClickAction::Pill => {");

describe("native pill body click feedback", () => {
  it("emits no haptic thock for a body click", () => {
    expect(bodyClickArm()).not.toContain("send_haptic");
  });

  it("still guards a body click while the pill is loading", () => {
    expect(bodyClickArm()).toContain("can_emit_interaction_feedback");
  });

  // One owner, so a backend that grows its own arm again would bypass both
  // checks above.
  it.each(PILL_INPUT_FILES)(
    "no longer dispatches a body click in %s",
    (file) => {
      expect(readRepoSource(file)).not.toContain("ClickAction::Pill =>");
    },
  );
});

/**
 * Contract: an ordinary click is a press, not a pending drag.
 *
 * The frame loops used to start the `Drag To Move` crossfade on every
 * pointer-down, because the shared spring treated `long_press_active` as
 * "show the affordance" (issue #477). The hold now has to pass
 * `LONG_PRESS_HOLD_DELAY` before the affordance opens, the press compression
 * runs on its own clock so a release can ease it back instead of snapping,
 * and each platform's `fn tick` steps the shared sequence exactly once.
 */
const PLATFORM_FRAME_FILES = [
  { platform: "windows", file: "packages/rust_windows_pill/src/pill.rs" },
  { platform: "macos", file: "packages/rust_macos_pill/src/app.rs" },
  { platform: "gtk", file: "packages/rust_gtk_pill/src/pill.rs" },
];

const DRAW_FILES = [
  "packages/rust_windows_pill/src/draw.rs",
  "packages/rust_macos_pill/src/draw.rs",
  "packages/rust_gtk_pill/src/draw.rs",
];

/** The file's production code: everything before its first test module. */
const productionSource = (file: string): string => {
  const source = readRepoSource(file);
  const testsAt = source.indexOf("#[cfg(test)]");
  expect(
    testsAt,
    `${file} must keep its tests behind cfg(test)`,
  ).toBeGreaterThan(0);
  return source.slice(0, testsAt);
};

describe("pill click press lifecycle", () => {
  it.each(PLATFORM_FRAME_FILES)(
    "$platform: pointer-down tracks the hold and fn tick steps the shared springs once",
    ({ file }) => {
      const source = productionSource(file);
      // Issue scope C: only the visuals changed; the hold keeps tracking from
      // the press, so arming, movement-cancel and drag all still work. The
      // three statements must be consecutive, whatever the state is called.
      expect(
        source,
        `pointer-down must start hold tracking in ${file}`,
      ).toMatch(
        /pointer_down\.set\(true\);\s*[\w.]+\.long_press_active\.set\(true\);\s*[\w.]+\.long_press_elapsed\.set\(0\.0\);/,
      );
      // A release and a second press inside one frame never read as an edge
      // at a tick, so the handler latches the press for the next one. The
      // call has to be live code — a commented line still carries the text.
      expect(source, `pointer-down must latch the press in ${file}`).toMatch(
        /^\s*[\w.]+\.press_feedback\.record_press\(\);\s*(?:\/\/.*)?$/m,
      );
      const tick = extractRustBlock(readRepoSource(file), "fn tick(");
      expect(tick).toContain("tick_hold_and_ring(");
      // A second copy of these springs in the frame tick advances them at
      // twice dt; the shared `tick_hold_and_ring` owns them.
      for (const cell of [
        "&state.drag_label_t",
        "&state.inflate_t",
        "&state.pause_t",
        "&state.cancel_t",
      ]) {
        expect(tick, `${file} must not re-step ${cell}`).not.toContain(cell);
      }
    },
  );

  it.each(DRAW_FILES)("%s paints the press from the shared clock", (file) => {
    const draw = readRepoSource(file);
    expect(draw).toContain("state.press_feedback.dip(");
    // The hold clock used to drive the dip, which snapped the scale back on
    // release and on movement-cancel.
    expect(draw).not.toContain("press_dip(state.long_press_elapsed");
  });

  it("gates the drag affordance on the hold delay in the shared tick", () => {
    const shared = readRepoSource("packages/rust_pill_shared/src/lib.rs");

    const gate = extractRustBlock(
      shared,
      "pub const fn drag_affordance_active(",
    );
    expect(gate).toContain("LONG_PRESS_HOLD_DELAY");

    const tickDrag = extractRustBlock(shared, "pub fn tick_drag(");
    expect(tickDrag).toContain("drag_affordance_active(");

    const holdAndRing = extractRustBlock(shared, "fn tick_hold_and_ring(");
    expect(holdAndRing).toContain("press_feedback()");
    expect(holdAndRing).toContain("pointer_down");
  });
});
