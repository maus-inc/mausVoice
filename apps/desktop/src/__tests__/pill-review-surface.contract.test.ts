import { describe, expect, it } from "vitest";

import {
  extractRustBlock,
  PILL_CRATES,
  readRepoSource,
} from "../../test/helpers/rust-source.utils";

const SHARED_REVIEW_ACTIONS = "packages/rust_pill_shared/src/review_actions.rs";
const SHARED_REVIEW_STATE = "packages/rust_pill_shared/src/surface.rs";

/**
 * Contract: the review surface behaves the same on all three native pills.
 *
 * A transcript under review is answered inside the pill, so three things have
 * to hold on every platform. The panel has to own the window while a review is
 * pending, or its buttons sit outside the clickable area. A button that has
 * scrolled half out of the panel must only answer on the part that shows.
 * And the text the user sends is the text they left in the entry, spacing
 * included, because the transcript is going into their document.
 */
describe("native pill review surface", () => {
  it.each(PILL_CRATES)(
    "clips scrolled click targets to the visible panel on $platform",
    ({ crate }) => {
      const source = readRepoSource(`${crate}/src/draw.rs`);

      expect(source).toContain("rust_pill_shared::clip_span_to_band(");
      // The centre test kept the hidden half of a half-scrolled button
      // clickable and dropped the visible sliver of the next one.
      expect(source).not.toContain("let center = region.y + region.h / 2.0;");
    },
  );

  it.each(PILL_CRATES)(
    "gives the panel the window while a review is pending on $platform",
    ({ crate }) => {
      // The four ownership answers moved into `impl_review_state!`, so the
      // contract follows them to their one owner and checks that this crate
      // still answers them from it.
      const state = readRepoSource(`${crate}/src/state.rs`);
      expect(state).toContain("impl_review_state!(PillState)");

      const shared = readRepoSource(SHARED_REVIEW_STATE);
      const ownsPanel = extractRustBlock(
        shared,
        "pub(crate) fn owns_panel(&self)",
      );
      expect(ownsPanel).toContain("assistant_review");

      const mode = extractRustBlock(
        shared,
        "pub(crate) fn effective_window_mode(&self)",
      );
      expect(mode).toContain("WindowMode::AssistantTyping");

      // Hit testing must never gate the panel on the assistant alone: a review
      // opens the panel with no assistant session running.
      const input = readRepoSource(`${crate}/src/input.rs`);
      expect(input).not.toContain(
        "state.assistant_active.get() || state.panel_open_t.get()",
      );
    },
  );

  it("shapes the clickable Linux window around panel ownership", () => {
    const input = readRepoSource("packages/rust_gtk_pill/src/input.rs");
    // The region is built at paint time, then the published snapshot -- not a
    // later model state -- decides which input shape the window receives.
    const region = extractRustBlock(input, "fn expanded_input_region(");
    const capture = extractRustBlock(
      input,
      "pub(crate) fn capture_presented_input_shape(",
    );
    const update = extractRustBlock(
      input,
      "pub(crate) fn update_input_region(",
    );
    const paint = extractRustBlock(
      readRepoSource("packages/rust_gtk_pill/src/pill.rs"),
      "fn record_draw_outcome(",
    );
    expect(region).toContain("if state.owns_panel()");
    expect(capture).toContain("expanded: expanded_input_region(state)");
    expect(capture).toContain("panel: state.owns_panel()");
    expect(paint).toContain("input::capture_presented_input_shape(state)");
    expect(update).toContain("shape.panel || hovered || is_active");
    expect(update).toContain("&shape.expanded");
  });

  it.each(PILL_CRATES)(
    "sends the entry text as typed on $platform",
    ({ crate }) => {
      const input = readRepoSource(`${crate}/src/input.rs`);
      // The decision lives in the shared module so it can be tested against an
      // injected `send`. The contract follows it there and checks that each
      // crate still routes its entry through it.
      const caller = extractRustBlock(
        input,
        "pub(crate) fn submit_entry(state: &PillState)",
      );
      expect(caller).toContain("&state.entry_text");
      if (crate === "packages/rust_gtk_pill") {
        // GTK's widget is driven from the mirror and reloaded when the review
        // changes, so its entry cannot hold an older review's text and it has no
        // editor generation to test.
        expect(caller).toContain("submit_entry_inner(");
      } else {
        // A native editor keeps its own text across frames, so these two refuse
        // a submission whose loaded text belongs to a frame the panel no longer
        // shows.
        expect(caller).toContain("submit_presented_entry(");
        expect(caller).toContain("state.presented_entry_is_current()");
      }

      const submit = extractRustBlock(
        readRepoSource(SHARED_REVIEW_ACTIONS),
        "fn submit_entry_inner(",
      );
      expect(submit).toContain("entry_text.borrow().clone()");
      // Trimming is only allowed to answer "is there anything to send".
      expect(submit).not.toContain("borrow().trim().to_string()");
      expect(submit).toContain("text.trim().is_empty()");
    },
  );

  it.each(PILL_CRATES)(
    "refuses a click drawn for a panel owner that has since changed on $platform",
    ({ crate }) => {
      const input = readRepoSource(`${crate}/src/input.rs`);
      // The marker stops at the name so a change to the parameters does not
      // read as a missing handler; the press origin is asserted below instead.
      const handler = extractRustBlock(input, "pub(crate) fn handle_click(");
      // The regions are the ones the last frame presented. A frame that failed
      // after the panel owner changed leaves buttons on screen that were drawn
      // for something else, and those must act on nothing.
      expect(handler).toContain("presented_owner.borrow().is_current()");
      expect(handler).toMatch(
        /if !state\.presented_owner\.borrow\(\)\.is_current\(\) \{/,
      );
      expect(handler).toContain("click_at(");
      // A press answers where it began, so the release point alone cannot decide
      // a click. Every backend forwards the origin into the shared walk.
      expect(handler).toContain("began_on_body,");
    },
  );

  it("clears the GTK entry text only when the desktop received it", () => {
    const input = readRepoSource("packages/rust_gtk_pill/src/input.rs");
    expect(input).toContain("submit_entry_inner");
    const submit = extractRustBlock(
      readRepoSource(SHARED_REVIEW_ACTIONS),
      "fn submit_entry_inner(",
    );

    // A failed write means the pipe is gone, so the one copy of the user's text
    // must survive: clearing it would destroy a transcript nothing can re-send.
    // The decision is reached through `send_review_decision_with` now, so the
    // guard is on the boolean it returns rather than on the send call itself --
    // both a bare insert and a review decision have to clear on success.
    expect(submit).toMatch(
      /if sent \{\s*\*entry_text\.borrow_mut\(\) = String::new\(\);/,
    );
    // And the send has to be captured, not discarded, or the guard above would
    // be testing a value nothing assigned.
    expect(submit).toMatch(/let sent = match review_id \{/);
  });

  it("clears the Windows entry text only when the desktop received it", () => {
    const input = readRepoSource("packages/rust_windows_pill/src/input.rs");
    expect(input).toContain("submit_entry_inner");
    const submit = extractRustBlock(
      readRepoSource(SHARED_REVIEW_ACTIONS),
      "fn submit_entry_inner(",
    );

    // The Windows pill used to clear the entry unconditionally, so a write that
    // never reached the desktop destroyed the user's only copy of an edited
    // transcript, and the pipe to re-send it on was the pipe that just failed.
    //
    // Two shapes satisfy this, and both have shipped here at different times:
    // guarding the clear with `if sent`, or bailing out early when the send
    // failed and clearing after it. Assert the guard exists and that the clear
    // cannot run before the send, rather than pinning one spelling.
    // Both clearing forms count: `borrow_mut().clear()` and assigning an empty
    // string. The invariant is that the entry is emptied only after a write the
    // desktop received.
    const CLEAR =
      /entry_text\.borrow_mut\(\)\s*(?:\.clear\(\)|=\s*String::new\(\))/;
    const clearIndex = submit.search(CLEAR);
    expect(clearIndex).toBeGreaterThan(-1);

    const guardedBySent = new RegExp(
      `if sent\\s*\\{[\\s\\S]*?${CLEAR.source}`,
    ).test(submit);
    const bailsOutFirst = /if !send\(&msg\)\s*\{\s*return false;/.test(submit);
    expect(
      guardedBySent || bailsOutFirst,
      "the entry clear must be gated on the write having succeeded",
    ).toBe(true);

    // The send has to be resolved before the clear, whichever shape is used.
    const sendIndex = submit.search(/let sent = match review_id/);
    expect(sendIndex).toBeGreaterThan(-1);
    expect(sendIndex).toBeLessThan(clearIndex);
  });

  it("reports whether the Windows write actually reached the desktop", () => {
    // The Windows pill writes through `rust_pill_shared::messages`, so the
    // flush contract is asserted where the write now lives. The Windows crate
    // has to keep routing its `send` there, or the assertion below proves
    // nothing about the platform this test names.
    const ipc = readRepoSource("packages/rust_windows_pill/src/ipc.rs");
    // Assert the direct re-export used today. A wrapper that called
    // `write_message` and then returned `true` would satisfy a looser match
    // while discarding the shared writer's result.
    expect(ipc).toMatch(
      /pub use rust_pill_shared::messages::write_message as send;/,
    );

    const messages = readRepoSource(
      "packages/rust_pill_shared/src/messages.rs",
    );
    const send = extractRustBlock(messages, "pub fn write_message(");

    // Swallowing every write error is what made the unconditional clear
    // invisible: the caller had no way to know nobody had received the text.
    expect(send).toContain("stdout.flush().is_ok()");
    expect(send).not.toContain("let _ = stdout.flush()");
  });

  it("keeps the Windows entry text when nothing was sent", () => {
    const pill = readRepoSource("packages/rust_windows_pill/src/pill.rs");
    const handler = extractRustBlock(pill, "fn handle_edit_message(msg: &MSG)");

    // Only the submit result may clear the editor: an empty or failed send must
    // leave the user's text intact. The helper also invalidates the native editor
    // when clearing it fails, so it cannot remain visible with stale contents.
    expect(handler).toMatch(
      /let sent = STATE\.with\([\s\S]*?Some\(ref state\) => input::submit_entry\(state\),[\s\S]*?None => false,[\s\S]*?\);\s*if sent \{\s*clear_edit_control\(\);\s*\}/,
    );
    expect(handler.match(/clear_edit_control\(\)/g)).toHaveLength(1);
    const clear = extractRustBlock(pill, "pub(crate) fn clear_edit_control()");
    expect(clear).toMatch(
      /if !set_edit_text\(""\) \{\s*invalidate_edit_control\(\);\s*\}/,
    );
    const setter = extractRustBlock(pill, "fn set_edit_text(text: &str)");
    expect(setter).toMatch(
      /SetWindowTextW\(edit, PCWSTR\(wide\.as_ptr\(\)\)\)\.is_ok\(\)/,
    );
  });
});
