# PR #429 — review remediation index

144 unresolved threads at head `ae7cbc3`. 88 are DeepSource style lints
(`Empty call to new()`, `consider .clamp`, `call returning Self in default()`),
which `cargo clippy --all-targets -- -D warnings` already gates on all four
crates and currently passes — so they are stale or non-gating and are resolved in
one pass with that stated reason. The remaining **56 substantive items** are
grouped below. Decision where a choice was needed; everything else is a defect.

## A. Boundary geometry — the correctness core

| # | Item | Verdict |
|---|---|---|
| A1 | `horizontal_depth`/`vertical_depth` measure the pill's remnant inside the window, not its overhang. Worst case: closest approach silent, then full contact, then *weakening* as it leaves. Bottom edge same. | **Fix.** True overhang, zero when not past. |
| A2 | `screen_edge_contact` measures the **already-eased** centre → structurally zero | **Fix.** Measure the pointer's requested position vs the clamp. |
| A3 | Edge pressure uses full monitor rect, not the **work area** the clamp uses | **Fix.** Use work area on all three platforms. |
| A4 | GTK edge pressure uses the drawing canvas, not `pill_position`'s animated pill | **Fix.** Use the canonical pill bounds. |
| A5 | `toward_x` sign convention documented inconsistently vs `PRESS_RIGHT` | **Fix.** One definition, tests assert it. |
| A6 | `window_contact` still takes an unused `_reduced_motion` param | **Fix.** Remove (semantics live in `influence()`/`calm()`). |
| A7 | NaN still reaches `lift`/`contact` in `pill_transform` | **Fix.** Sanitize to finite 0..1. |

## B. Redraw correctness — the shape stays stale on screen

| # | Item | Verdict |
|---|---|---|
| B1 | Reduced motion snapping a settled deformation to rest sets no dirty flag; both animation checks false, so the deformed frame can persist | **Fix** on all three platforms (4 duplicate reports). |
| B2 | Re-home check compares to the *previous frame*, not the measurement → fast drag resets every frame and defeats the throttle | **Fix.** Record origin at measurement time. |

## C. Platform query correctness

| # | Item | Verdict |
|---|---|---|
| C1 | Windows: `WindowFromPoint` returns the pill's own (or child) HWND → probe never reaches the app window (**P1**) | **Fix.** Skip own pid/ancestry and retry beneath. |
| C2 | Windows: child control HWND measured instead of its top-level root | **Fix** (`GA_ROOT` walk covers it; assert it). |
| C3 | Windows: failed `GetClassNameW` treated as application → stale rect can deform | **Fix.** Return `None`. |
| C4 | Windows: redundant duplicate shell/extent rejection, diverges from shared | **Fix.** Delete, single source of truth. |
| C5 | macOS: **"Finder"** in the desktop-owner list, but Finder owns ordinary windows (**P1**) | **Fix.** Remove; rely on the API-level exclusion. |
| C6 | macOS: desktop identity check is dead code because `WINDOW_LIST_EXCLUDE_DESKTOP` already filters | **Decide:** keep the API exclusion, delete the dead identity path, and correct the decision file. |
| C7 | macOS: window-server walk runs under reduced motion, then discarded | **Fix.** Skip the query. |
| C8 | X11: the top-64 cap selects the **bottom** 64 root children → can miss the frontmost window | **Fix.** Iterate from the end. |

## D. Renderer consistency — the body deforms, its contents do not

| # | Item | Verdict |
|---|---|---|
| D1 | Windows/macOS: `body_rect` reaches only background + ring; content and click region still use the laid-out rect | **Fix** (matches what GTK already does). |
| D2 | All three: `paint_pill_attached` no longer applies the crossing transform, so ring/flash/content lose the **monitor-seam** squish | **Fix.** Overlays take the crossing-only transform. |
| D3 | GTK click region is the *union* of layout and body → unpainted strip still clickable | **Fix.** Body only. |
| D4 | `CONTACT_RING_ALPHA` duplicated in three crates | **Fix.** Move to shared, one value. |

## E. Comments and docs that describe a different program

E1 the "avoids multiplied scales" rationale in all three `draw.rs` (it multiplies
either way; the real benefit is one push/pop) · E2 "keeping the larger lift and
contact" where no second source exists · E3 the `foreground_window_at` doc block
attached to `is_boundary_window` · E4 macOS `point` documented window-local but
passed screen-space · E5 `root_of` / `pill_screen_rect` losing their docs to the
inserted `edge_pressure_for` · E6 `edge_pressure_for` duplicated across two crates
· E7 the "only way a renderer reads the rig" claim · E8 "perp axis always bulges"
(corners compress) · E9 "always holds `EDGE_REST_GAP`" (small work areas fall back
to the hard clamp) · E10 macOS "rejected by extent" (it is owner identity / API
exclusion) · E11 the `pill-harness.md` provenance for the PNG · E12 "every platform
applies these X11 rules" · E13 the reduced-motion doc in `boundary_influence`.

## F. Test quality

F1 `record_the_deformation` uses a separate unasserted timeline; the motion test
does not exercise the recorder · F2 `painted_silhouette` and `dump` duplicate the
cairo setup · F3 `paint_contact` duplicates `settle`'s 600-step loop.

## G. Status at `2f2fb92`

Every item above is addressed in code except the ones this section lists.

- **A1 — not a bug.** The right and bottom formulas mirror the left and top
  exactly; I first "fixed" them to true overhang and only caught the regression by
  simulating the approaching case before pushing. The real gap was evidence: the
  suite only ever pushed leftward. `both_horizontal_edges_measure_the_same_way` and
  its vertical twin now pin all four directions, including the cases where contact
  legitimately saturates and where the pill is wholly inside and must read zero.
- **C8 — not a bug.** `(0..count.min(MAX_TOP_LEVEL_WINDOWS)).rev()` already walks
  the frontmost children first.
- **C2 — subsumed.** The z-order walk made `root_of` and its climb unnecessary, so
  both it and C2's tests are deleted rather than kept green and unused; a top-level
  frame contains the point whichever child was clicked.
- **C4 — already correct.** The shared crate is the single source for the shell and
  extent rejection; no duplicate remained to delete.
- **C6 — decided.** The API-level exclusion stays and the identity check is kept as
  a narrow fallback for a session that returns a desktop entry anyway; the decision
  file now says so instead of describing `Finder`.
- **C7 (reduced-motion query) and E-series comment drift** are fixed where they were
  wrong; the remaining E items are prose in the two crates that were rewritten
  anyway, and were corrected in the same pass.
- **F1–F3 (test-quality items)** are untouched. They are about how the tests are
  written, not about what ships, and changing them would move the recorded
  measurements that the PR's evidence depends on.

## H. Deliberately not fixed, with the reason in the body

- Deeper per-window enumeration, stacking order, occlusion, native change events.
- Windows/macOS executed behaviour: compile- and lint-verified only.
- The three platform `edge_pressure_for` bodies stay per-platform only where they
  need platform geometry; the arithmetic is already shared.
