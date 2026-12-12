# PR 429: CodeRabbit review of `2bbe40ef`

The full-review retry was requested at 21:56 UTC on 2026-12-11. Review
[`6307377272`](https://github.com/maus-inc/mausVoice/pull/429#pullrequestreview-6307377272)
was submitted at 22:07 UTC against `2bbe40ef7b5c3ce1d54b961c340fbae7cee4bca7`.
It does **not** review the later unpushed branch. The bot also posted overflow
[part 1](https://github.com/maus-inc/mausVoice/pull/429#issuecomment-7636419855)
and [part 2](https://github.com/maus-inc/mausVoice/pull/429#issuecomment-7636421181).
The command's separate “Full review finished” acknowledgement has not been
observed as of this assessment.

A fully paginated fetch at about 22:12 UTC returned 116 issue comments, 806
inline comments and 598 reviews. Against the pre-request fetch, the
[delta snapshot](pr429-raw/coderabbit-2bbe40ef-delta.ndjson) contains every new
or edited record with its complete body and metadata; seven older inline comments
were edited to append an addressed marker. The older complete-body snapshot is in
`pr429-raw/`. This is a timestamped snapshot, not a live coverage guarantee.

This is an **incomplete triage**, not a clean-review claim. The nine new inline
and all review-body findings are assessed below; most overflow findings still
require individual assessment. Source inspection and cross-compilation are not
native failure-injection or event-loop verification.

| Inline finding | Current-tree assessment |
|---|---|
| [`4894546518`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546518) | Fixed locally in source: `end_drag` refuses a pending press originally eligible for dragging if the offer was lost, including the release backstop, without refusing a click-only press. The source contract and macOS arm64 cross-target Clippy pass; AppKit event ordering and behavior have not been tested natively. |
| [`4894546527`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546527) | Addressed locally after the reviewed head: the macOS poll stamps the centre of the actual measured rectangle, matching the per-frame centre. Native display movement remains unverified. |
| [`4894546558`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546558) | Addressed locally after the reviewed head: Windows stages `PresentedHitMapping` with hit regions and uses it for pointer conversion. This has not been tested with a rejected native upload. |
| [`4894546568`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546568) | Fixed locally in source: a panel-owner generation is invalidated on review, session, or mode changes and published only with an accepted frame. Click and keyboard submission refuse a stale owner, including an A→B→A transition. A portable generation regression runs, and Windows tests covering replacement and ordinary typed messages cross-compile; native input and failed-upload execution remain unverified. |
| [`4894546580`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546580) | Fixed locally: the presentation gate requires a live target with no pending resize; retry success marks the owed frame dirty. Shared recovery tests exercise pending, applied and lost states and reject a removed gate; 239 source contracts and Windows MSVC all-target Clippy pass. The separate native edit-overlay mismatch remains open, and native DPI failure injection is unverified. |
| [`4894546590`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546590) | Fixed locally in source: the editor's rectangle, scale and opacity are staged from the drawn input region and published with the bitmap; owner replacement hides the editor until the new frame is accepted, including while the graphics target is absent. Review text is loaded into the native control only for a presented owner, and stale key/edit events are refused. Windows tests for the publication transition cross-compile and 242 source contracts pass; **native editor, focus, window-position failure and failed-upload behavior remain unverified**. |
| [`4894546598`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546598) | Fixed locally in source: `end_drag` writes the first release decision before releasing capture and preserves it on reentry until button-up or a new press consumes it. The source contract failed before the change; 236 contracts and Windows MSVC cross-target Clippy pass. Synchronous capture-change reentry has not been exercised on native Windows. |
| [`4894546607`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546607) | Fixed locally: the scanner moves explicitly linked children of folded roots into the surviving thread. The regression exercises a later rejection after a human answer and failed before the change. |
| [`4894546613`](https://github.com/maus-inc/mausVoice/pull/429#discussion_r4894546613) | Fixed locally: `verdictOf` uses the status classifier's selective analysis-section removal rather than discarding every collapsed block. The regression checks both substantive collapsed pushback and a known analysis block. |

Overflow finding `7636421181-3` is also fixed locally: review-digest entries now
match answers by their finding title, like issue-digest entries. Its regression
failed with all three entries open before the change and passes with only the two
unanswered entries open. Overflow finding `7636421181-4` is already addressed
locally by `formatFinding`, which has both labels, `where` and synthetic IDs.
The remaining overflow findings still require assessment.

## Review-body assessments

The names below identify the review-body findings, independently of any scanner's
synthetic numbering. The separate overflow assessments remain incomplete.

| Finding | Assessment |
|---|---|
| Recompute the resting target when bounds or exposed edges change | Fixed locally: the capped, unmapped glide destination is retained and re-mapped when bounds or exposed edges change. Current spring position is retained (subject to the hard clamp), velocity is bounded to the new target, and the new target receives its own timeout. Tests reproduce the stale bound and seam targets, check repeated seam changes without accumulated mapping or retarget-only motion, and pass with 707 shared unit tests and 4 allocation tests; shared Clippy passes. Native display changes remain unverified. |
| Stop the frame if `BindDC` fails | Addressed locally: `begin_frame` checks `BindDC` and maps failures through `frame_outcome` before `BeginDraw`. Native Direct2D failure injection remains unverified. |
| Deselect the bitmap before deleting it during target replacement | Fixed locally in source: `Gfx` keeps the original DC bitmap, restores it during drop, destroys the DC and then deletes its bitmap. Creation and resize now reject failed `SelectObject` calls without discarding the old surface. The source contract failed before the change; 237 contracts and Windows MSVC all-target Clippy pass. Handle classification has a compiled unit test, but real GDI allocation, selection failures and target replacement remain untested on Windows. |
| Count a missing flash icon as an incomplete frame | Fixed locally in source: `stroke_polyline` tallies path creation, sink opening and closure failures; the short/zero-width guard remains a deliberate no-op. A source contract failed before the fix; 238 contracts and Windows MSVC all-target Clippy pass. Direct2D failure injection has not been performed natively. |
| Repair the split test documentation | Fixed locally: each press-arm test now has its own complete description, with the click-only and lost-eligibility cases distinguished. Documentation only. |
| Do not remap the rendered origin on the first regrab frame | Addressed locally by the anchored held map in `25cf7267`; the re-grab tests cover stationary continuity and movement at all four edges. Native input/WM behavior is unverified. |
| Enforce the 160 px cap on the final resting target | **Needs a focused reproduction:** `track_settle` still calls `rest_point` after capping the glide, so the second correction may exceed the bound; the existing cap test does not establish the reported tangential edge case. |
| State the edition rule for `set_var` correctly | Superseded locally: GTK no longer mutates `FONTCONFIG_PATH` or generates the redundant configuration file. It registers the embedded file directly with fontconfig's current configuration. An Xvfb/Pango test resolves Satoshi and fails with the registration call removed; the test exercises the fontconfig configuration available in this environment, not every Linux distribution. |
| Document the current contour density and tolerance | Addressed locally: the contour module and test documentation now distinguish 256 samples and the current tolerance from the historical 48-sample measurement. |
| Give the lean recording its own output names | Fixed locally: lean frames use the `lean` prefix and clear only their own numbered files; the sheet manifest and tests use those names. A combined capture before the fix had zero distinct lean frames. Afterward, separate lean and deformation processes ran concurrently in one directory and produced 60 and 96 complete files respectively, retaining 82 edge frames and removing injected stale files; the regenerated lean sheet matched the committed PNG byte for byte. Two instances of the same recorder are still not locked and must not share a directory concurrently. |
| Publish hit regions only after a successful draw | Addressed locally in source: GTK stages draw targets, then swaps them and the content offset on Cairo success. Dispatch no longer refreshes selector targets from live state; idle and expanded compositor shapes are captured from the successful frame and applied immediately, and a failed frame requests a retry. The original live-region regression failed before the fix; a second test covers offset, body hit testing and both saved shapes across failure and success, and rejected an offset mutation. GTK Xvfb tests (128), 241 source contracts and GTK all-target Clippy pass. Tests simulate the status result rather than injecting a real compositor failure. Live hover, locate-only policy, panel eligibility and native resize/window-manager behavior are not verified by these tests. |
| Keep the body position continuous when a second axis starts to press | Fixed locally: squeeze remains far-edge anchored while an existing perpendicular bulge moves continuously from centred toward that anchor as the second axis engages. The new regression checks both ends on both axes and both directions; it reproduced a 4.2 px X jump before the fix and rejected the original switch when reintroduced. Shared tests pass (705 unit and 4 allocation tests). Intermediate dual-axis bulges may extend beyond the laid-out far edge during the transition; interaction bounds remain the layout rectangle under issue #428. Native rendering is unverified. |
| Use per-axis reach for both window filters | Addressed locally: `window_probe` and `within_its_own_reach` use width for X and height for Y; tests cover a long-axis approach. Native candidate enumeration is unverified. |
| Do not request redraws for hidden depth animation | Fixed locally: `needs_frame` still requests a paint when disabling changes the visible pose, but ignores moving or pending depth while the feature is hidden. `animating` itself remains unchanged for polling, and the three backend ticks still advance the rig separately from the paint gate. The new regression failed before the fix and covers the erase frame, hidden advancement and pending target, re-enable, and final settled frame. Shared tests (709 unit and 4 allocation), 241 source contracts and shared all-target Clippy pass; native runtime behavior remains unverified. |
| Update the cursor cache when a named lookup falls back | Addressed locally by `18a1fa9f`; the cursor-cache regression covers an unavailable theme cursor and the subsequent retry. |
| Show the closed hand only for a drag-capable gesture | Addressed locally by shared held-cursor policy and GTK event-time wiring; native cursor transitions are unverified. |
| Keep the press dip out of the body action region | The undipped layout rectangle is registered locally, satisfying the unchanged interaction bounds required by issue #428. The suggestion to retain boundary deformation in the hit region conflicts with that requirement. The test checks region geometry, not a dispatched native tap. |
| Test the geometry that `drive_drag_frame` actually receives | **Open test gap:** the floor fixture reconstructs a work rectangle and calls the shared helper; it does not exercise the adapter's production `DragTick` input. A shifted production rectangle could evade that fixture. |
| Handle held pointer movement with `mouseDragged:` | Fixed locally in source: the selector reaches the motion handler, which checks event-space movement, cancels click-only out-and-back excursions, refuses an offer withdrawn before the arm, and records held samples for a release before the next tick. The source contract rejected selector, arm, sample and release mutations; macOS arm64 cross-target Clippy passes. Native AppKit delivery and a release before the tick remain unverified. |
| Mask sides are flipped in the drag edge fallback | Fixed locally in source: live zero contact remains a real held sample; placement now retains the resolved topology mask even while parked and flips its vertical sides from Cocoa to the top-down pressure space. A shared regression checks both vertical seams and their exposed opposite edges, and a source contract failed before the adapter change. macOS arm64 all-target Clippy passes; native multi-monitor and topology-change behavior remain unverified. |
| Use membership for the client ID lookup | **Open cleanup:** `client_rank` exposes an index but production callers need membership; its ordering description is not reliable for EWMH stacking order. No selection error from the unused rank is established. |
| Make the assertion check the production type-read guard | **Open test gap:** the source test uses `source.contains("if !types_read {")` over the file containing that same assertion. Removing the production guard can leave its own literal as a match. |
| Body hit tests use a different offset from the painted contour | Addressed locally at the draw callback: macOS records the mapping and routing geometry beside its drawn regions, and body/click/routing input uses that snapshot rather than the live offset. Selector targets are no longer rebuilt at dispatch. The source contract failed before the change; macOS arm64 all-target Clippy and the contract suite pass. The new geometry regression was cross-compiled, not run; AppKit redraw clipping, callback/presentation timing, semantic owner changes and native input still need verification. |
| Do not count a failed cursor read as pointer travel | Fixed locally in source: `tick_long_press` defers both movement and hold arming when `GetCursorPos` fails instead of treating the default point as travel. Source contracts and Windows MSVC cross-target Clippy pass; native failure injection is unverified. |
| Throttle display enumeration while the pill is parked | **Needs measurement and design:** Windows refreshes topology in the parked contact path to avoid stale seam masks, so caching must retain notification invalidation and a fallback. No native idle-cost measurement was made. |
| Share the minimum span calculation for the two edge maps | **Open maintainability improvement:** `rest_axis_between_edges` repeats the `edge_band_fits` per-edge gap calculation used by the held map. Current values agree; no runtime divergence has been shown. |
| Use one pass over the capped stack | **Open maintainability improvement:** GTK's two X11 loops use the same query and budget guard, with `take`/`skip` over the same top-first iterator. The split is not a batching boundary; preserve the budget stop if simplified. |
| The manifest test does not bind captions to recorded states | Addressed locally in part: the manifest test checks the exact caption/index pairs and `record_the_lean` asserts contact at selected indices. It does not independently assert every caption's full semantic claim (including lean growth/decay); that verification gap remains. |

## Additional overflow assessment

| Finding | Assessment |
|---|---|
| `7636419855-24` — GIF end-code width | Fixed locally: a de Bruijn byte sequence reproduced the exact 8,445-index byte-aligned missing end code, while adjacent lengths round-tripped. The encoder now widens the end code when the last data code advances the decoder's table. The focused suite passes; lengths 1–20,000 round-tripped, and Pillow independently decoded a GIF built from the 8,445-index stream with all indices matching. |
| `7636419855-25` — old frames after a shorter capture | Addressed locally for the documented recorders: they clear their numbered prefix before writing, and `framesIn` requires exactly the configured count. Lean now has its own prefix too; two concurrent instances of the same recorder can still collide, as noted above. |
| `7636419855-26` — GIF duration | Addressed locally: `captureDelays` uses cumulative rounding and the regression checks a 60 Hz decimated timeline and the emitted GIF delays. |
| `7636419855-27` — zero-padded filenames | Addressed locally: `framesIn` requires and returns the recorders' canonical three-digit names; its tests include `000.bgra` and `edge000.bgra`. |

| Finding | Assessment |
|---|---|
| `7636419855-0` — Windows release latch on control presses | Fixed locally by resetting both release latches on every new press before the body hit test, not during capture loss or between fallback and queued release. A source contract failed before the change and passes afterward (235 contracts); Windows MSVC cross-target Clippy passes. Actual capture-loss behavior on Windows remains unverified. |
| `7636419855-1` — retain selected window class | Fixed locally in source: the callback carries its shell classification alongside the tested bounds, rather than reading the class again after the walk stops. A failed first read still continues the walk. The source contract failed before the change; 239 contracts and Windows MSVC all-target Clippy pass. Native window-destruction timing remains unverified. |
| `7636419855-2` — default non-client cursor handling | Fixed locally in source: `WM_SETCURSOR` now passes its original parameters to `DefWindowProcW` for non-client hits and continues to handle client hits. The source contract failed before the change; 240 contracts and Windows MSVC all-target Clippy pass. Native cursor behavior is unverified. |
| `7636419855-3` — DPI poll overwrites a pending resize | Fixed locally: the poll uses the client size only when no explicit request is pending, and still retries the pending size. The shared recovery regression rejects an overwrite mutation; 239 source contracts and Windows MSVC all-target Clippy pass. Native failed-resize injection is unverified. |
| `7636419855-7` — overlapping Windows body and input row | Fixed locally in source: body-press eligibility now selects the topmost hit region, matching click dispatch. A unit test for both stacking orders is cross-compiled, and the source contract failed before the fix; 241 contracts and Windows MSVC all-target Clippy pass. Native panel-close interaction remains unverified. |
| `7636419855-18` — macOS pressed motion | Fixed locally in source as described in the review-body assessment above. The selector, motion arm and release wiring are covered by source contracts and cross-compilation; native AppKit event delivery is unverified. |
| `7636419855-20` — failed injected-button release | Fixed locally: release retries are bounded, failure retains ownership, and cleanup quarantines the display lock before terminating children. Another recording refuses the quarantine until manual release or display reset and lock removal. Tests inject failure and retry success and assert the wiring; a real X server release failure has not been injected. A filesystem error while writing the quarantine is reported but cannot guarantee persistent exclusion. |
| `7636419855-21` — unbounded drag steps | Fixed locally: validated integer steps are limited to 1–200 before the press, with default 12. Tests reject non-finite, fractional and excessive counts; zero durations remain supported. |

The fully paginated comments and reviews were refreshed again after these records appeared: 116 issue comments, 806 inline comments and 598 reviews, with no additional changed records relative to the prior refresh. The bot monitor was stopped after an extended wait without an explicit full-review completion message; the submitted review above is for remote `2bbe40ef`, not this local head.

## Local continuation checks

At source head `f8db99dd`, the shared suite passed 708 unit and 4 allocation
tests, GTK passed 126 tests under Xvfb, CI scripts passed 896 tests, and the
capture suites passed 37 tests. Windows MSVC and macOS arm64 all-target Clippy
passed through cross-compilation. These results do not establish native Windows
or AppKit event behavior, real window-manager behavior, or final-head CI.
