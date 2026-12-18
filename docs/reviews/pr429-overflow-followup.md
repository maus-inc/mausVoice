# PR 429: selected overflow finding follow-up

This is a **partial** assessment, not a claim that the PR's review is complete. The
CodeRabbit issue-comment digest `7582867070` is identified by the IDs produced by
`scripts/ci/review-coverage.mjs`. The live scan also reports other issue comments,
review-body findings and disagreements. Notices and duplicate findings need their
own assessment; an unanswered count is not a count of confirmed defects.

These observations apply to the current branch at the time of this record. Source
contracts and unit tests are not substitutes for a native X11, Windows, or macOS run.

| Finding | Assessment and evidence |
|---|---|
| `7582867070-1` | Removed the redundant held-edge JSX comment; retained the clipping explanation in `PillEdgePicture.tsx`. |
| `7582867070-3` | The Korean and both Chinese `key_you_double_tap` catalog values describe tapping the selected key twice; see those locale files. |
| `7582867070-4` | Compared `dictation_pill_visibility_description` against `while_active` in French, Italian, Portuguese, Brazilian Portuguese and both Chinese catalogs; each helper includes its displayed option. |
| `7582867070-5` | The push filter in `.github/workflows/test-desktop-unit.yml` names `pill-sheets/lean.json` and covers `scripts/verify/**`; the workflow runs the capture-sheet suite. |
| `7582867070-6` | The contour-hit-test recommendation conflicts with issue #428's unchanged interaction-bounds requirement. `2a0529c2` restores the undipped layout body rectangle and updates the native-pill guide; contour deformation remains paint-only. |
| `7582867070-7` | `native-pill.md` describes depth as engagement that may be positive before geometric contact. |
| `7582867070-8` | The guide describes both axis overlap and candidate-specific reach. `8fb55fe4` additionally fixes the broad probe and candidate filter to use the corresponding pill extent on each axis. |
| `7582867070-9` | The design brief specifies 22px for `settingGlyphProps`. |
| `7582867070-11` | The earlier stillness-disc decision has been superseded: `29224d44` removes the held positional spring because issue #428 requires direct held tracking. The decision record now documents the release-only settle. |
| `7582867070-14` | The harness guide distinguishes an open hand over a draggable body from an arrow off it after release. |
| `7582867070-15` | The guide calls release and retry best-effort, not proof of a successful release. |
| `7582867070-16` | `pr28-contracts.test.mjs` scopes its opacity check to Windows `refresh_selector_regions`; removing the guard failed the contract in the prior mutation run. |
| `7582867070-17` | The Windows contract requires the converted `point` to reach `cursor_at_released`; replacing those coordinates failed it in the prior mutation run. |
| `7582867070-18` | `e733686a` exercises `frame_for` with a disabled boundary rig and nonidentity crossing deformation, and asserts the resulting plan dimensions. Its negative mutation discarded the crossing scales and failed the test. |
| `7582867070-19` | The movement-only scenario bounds the measured press below 450ms, and `535d2252` places its still between the first movement and release. Timing and wiring mutations failed the corresponding tests. A real X11 capture remains unverified. |
| `7582867070-23` | The encoder uses premultiplied compositing, and `pill-boundary-recordings.test.mjs` checks pixel values. The GIFs were regenerated in `81afeebc` and matched byte-for-byte on repeated generation. |
| `7582867070-24` | The review index now labels itself a truncated historical triage aid rather than claiming complete coverage, and links the full-body snapshots. It does not certify those snapshots as current findings. |
| `7582867070-25` | `review-coverage.mjs` selects the actual disagreement after the latest human answer; the neutral-follow-up test checks its attribution. |
| `7582867070-26` | The scanner compares the supplied full opening for ambiguity; its 80-character opening regression distinguishes findings sharing only the first 40. |
| `7582867070-27` | The text renderer supports review-body finding IDs and locations; its digest-rendering test checks both. |
| `7582867070-28` | `SegmentedControl.tsx` uses light and dark chrome accent RGB values for its inset focus ring. |

The separate single-entry overflow comment `7582867550` asks for the switch focus
ring to use the chrome accent. `apps/desktop/src/theme.ts` currently uses the light
and dark accent values on the focused switch track, preserving the adjacent selector
and 2px offset. This source inspection is not a keyboard or visual runtime test.

## Selected review-body follow-up

These rows are limited to the specific findings below; other entries in review
`6205851900` have not all been reassessed in this record.

| Finding | Assessment and evidence |
|---|---|
| `6205851900-0` | The requested contour hit bounds conflict with issue #428's unchanged interaction-bounds requirement. `2a0529c2` instead keeps the undipped interaction rectangle and tests it independently of the deformed paint. |
| `6205851900-1` | `a_screen_edge_dents_the_end_that_faces_it` checks the painted left and right ends against screen edges; window contact keeps its separate sign convention. |
| `6205851900-2` | `a_side_change_passes_through_neutral` checks that a fully engaged dent decays before the opposite side takes over. |
| `6205851900-3` | Both depth functions start penetration at `approach_at_touch`; tests cover exact touch and small penetration. |
| `6205851900-4` | `reaches_pill` checks candidate-specific reach before the walk stops. A JWM/Xvfb root walk now skips a front reparented frame inside the broad probe but outside its own reach, finds the lower titlebar, and selects the front frame when it moves within reach. Bypassing both reach guards fails the test; other window managers remain unverified. |
| `6205851900-5` | `BodyPlan::content` and `content_within` now describe an axis budget, not containment; the platform interior passes clip to the contour. |
| `6205851900-6` | `60011a89` leaves an unstepped contact target pending when `dt` is zero, negative or non-finite. The new test failed before the fix and passes after a positive step and eventual settlement. |
| `6205851900-7` | The earlier spring-clearing fix was superseded by `29224d44`, which removes the held positional spring altogether. `opening_an_edge_to_a_seam_restores_the_direct_map` checks all four sides after a long hold. Native seam crossings remain unverified. |
| `6205851900-8` | `29224d44` removed the held spring and its per-axis integration. The current `track_held` tracks the position map directly; final-head Sonar complexity remains to be checked. |
| `6205851900-9` | GTK uses the unscaled root-pixel gap; `the_pressure_line_is_one_root_gap_from_the_edge_at_any_scale` checks rest and full pressure at scales 1, 2 and 3. |
| `6205851900-10` | `held_edge_request` returns a finite request only for an active drag; `a_screen_edge_request_belongs_only_to_its_held_drag` covers release and invalid points. |
| `6205851900-11` | Frame geometry is checked before client resolution. `81b5c2ef` interns `WM_STATE` once per poll and shares a 128-request budget for marker and descendant-tree reads. Exhaustion ends the poll without guessing a lower window. Pure and source-wiring tests were mutation-checked. A later Xvfb/JWM test exercises reparented titlebars and lifecycle, not budget exhaustion under a real desktop workload. |
| `6205851900-12` | The macOS `StyleInfo` handler marks the frame stale when either name or count changes. Source and cross-target checks do not prove an AppKit repaint. |
| `6205851900-13` | Windows records both endpoints in screen coordinates and retains the release client point for hit dispatch. A further review found that a failed conversion fell back to client coordinates, potentially mixing spaces; it now records an unknown endpoint and the shared predicate refuses an unmeasurable body click while preserving control clicks. The shared regression failed before the fix, and mutations to each Windows conversion fallback failed the source-wiring contract. Windows was cross-compiled, not run natively. |
| `6205851900-14` | Windows reads and clears `press_began_on_body` on button-up independently of `pointer_down`, and resets it on the next press. This was source-inspected, not exercised in a Windows event loop. |
| `6205851900-15` | `cursor_at` gates the unheld body cursor on `drag_available` and the held cursor on the shared ownership rule. The stationary Windows cursor refresh limitation is recorded below. |
| `6205851900-16` | Windows stages hit regions and publishes them only after `EndDraw` and `UpdateLayeredWindow` succeed; failure keeps the old regions and requests retry. Native failure injection remains unverified. |
| `6205851900-17` | A parked Windows pill refreshes topology and derives a stateless `drag_region` edge mask before measuring pressure. This is source/cross-target evidence, not a hotplug test. |
| `6205851900-18`, `-19` | Windows tallies a skipped clip or contour, rejects an incomplete frame after `EndDraw`, and retries rather than uploading it. The outdated `clip_contour` comment has been corrected. Native Direct2D failure injection remains unverified. |
| `6205851900-20` | GTK, macOS and Windows clip their interior passes to the shared outline; attached ring and flash passes remain separate. This is source inspection, not a native visual comparison. |
| `6205851900-21`, `-22` | The window-boundary decision documents the expanded probe and both polling intervals separately from per-frame spring integration. |
| `6205851900-23`, `-24` | The far-edge decision describes crossing and attached-overlay transforms and the continuous free-axis taper. Its conflicting body-transform wording was corrected during this follow-up. |
| `6205851900-25` | The held stillness-disc behavior was superseded by the release-only positional spring required by issue #428; the motion guide now describes direct held tracking. |
| `6205851900-26` | The motion guide states the per-exposed-side gap and the footprint-adjusted small-span hard-clamp exception. |
| `6205851900-27` | Two malformed fences in the historical index are closed on their own lines. The archive test checks fenced blocks and numbered headings and exercises both malformed forms; it is not a general Markdown parser. The index remains a truncated historical aid. |
| `6205851900-28` | The body-region contract scopes its assertions to each backend's `draw_pill` via `codeOf`; it now checks the undeformed rectangle mandated by issue #428. |
| `6205851900-29` | The allocation test now counts frames returned as `Settling`, separately from its bounded tick count. A snap-on-release mutation failed that precondition; the restored allocation suite passed. |
| `6205851900-30` | `b728696d` moves fixture construction, mutation, painting and destruction onto the GTK owner thread. Owner assertions and worker panic handling have regression tests. |

## Outstanding disagreement follow-up

These are current-tree observations, not replies to the live threads or a claim
that native evidence has been obtained:

- `4819787942`: the index now identifies itself as truncated, and the raw
  snapshots preserve fetched bodies separately. That disclosure does not establish
  that every current review body has been triaged; the remaining bodies still need
  individual review.
- `4846729660`: `fffd803f` adds realized GTK/X11-window tests for the real
  backstop and release handlers. A stationary armed drag and a body flick do not
  dispatch; a control click does. Snapshot-order and live-flag mutants failed.
  Separate tests drive reset and forget with a held drag and owed save, checking
  cancellation and a late release; cancellation and owed-save mutants failed.
  These directly call the handlers with a simulated button mask under Xvfb. A later
  XTEST case holds the real GTK child stationary until its X input shape inflates,
  then releases and observes no click, both without a WM and under JWM. A mutation
  that makes release forget the dragging flag emits the unwanted click. This does
  not force the missed-release timer to win the race against the queued GDK event
  or establish behavior under other window managers.
- `4849486189`: the body registration and press hit test share the undipped layout
  rectangle, in accordance with issue #428. `4c84c409` paints a press dip under
  Xvfb, invokes the real press/release handlers at a point outside the dipped paint
  but inside the original footprint, and observes one real body-click IPC message
  in an isolated process. Registering the painted body instead made it fail with
  zero messages. Later 1x, 2x and 3x Xvfb/XTEST cases use real GDK button delivery
  at the exact undipped bottom edge, wait for a press-triggered server-surface
  repaint, and observe the click with and without JWM. At each scale, mutating
  either body registration or the input hit box to use the dipped rectangle loses
  that click. This exercises X11 input shaping, not presentation by a real desktop
  compositor or other platforms.
- `4889761358`: the bounded client traversal and its fixture are present. A later
  Xvfb run with JWM exercises reparented, decorated windows through the native
  query, including stacking, minimization, restoration and destruction. The GTK
  child also responds to an actual foreign-window move under JWM. An XTEST hold
  now keeps the pill stationary while a separate window moves into and out of
  contact; surface pixels change and recover without a click, both without a WM
  and under JWM. The held pill also crosses both sides of a stationary window:
  its origin follows pointer displacement while its surface changes and recovers.
  While held stationary, unmapping or JWM-iconifying the foreign client, restoring
  it and destroying it also changes and restores the server surface without moving
  the pill or producing a release click. Suppressing discovery fails the movement
  probes, and retaining stale contact fails isolated disappearance and destruction
  probes in both configurations. This is evidence for that one window manager,
  not all desktop environments or compositors.

## Review `6214892814`: typing panel

`6214892814-11` reports that Windows draws the body over the typing entry after
an early return was removed. The return moved into shared layout: Windows'
`is_typing()` includes both assistant typing and a pending review, the
`impl_body_renderer!` adapter passes it to `body_paint_for`, and `body_plan_for`
returns `None`. `draw_pill` returns on that `None` before painting or registering
its body hit region. `the_body_frame_pairs_the_plan_with_the_transform_that_built_it`
checks the shared typing case. This is a source and shared-unit disposition, not
a native Windows typing-panel test. The individual current-tree assessments for
all findings in this review are in `pr429-review-6214892814.md`.

## Additional individually checked findings

These checks do not dispose of the rest of the scanner output. The Windows
checks below are source contracts and cross-target Clippy, not native Direct2D
failure injection.

| Finding | Assessment and evidence |
|---|---|
| `6251417973-0` | Both axis depth functions distinguish equal positive crossings from an equal zero touch. `a_pill_past_both_edges_equally_is_pressed` covers the tie. |
| `6251417973-1` | The undipped layout rectangle is the body interaction area, in accordance with issue #428; GTK's `boundary_deformation_changes_paint_without_changing_the_body_hit_rectangle` checks the distinction. |
| `6251417973-2` | `29224d44` removes held positional spring state, so there is no residual spring or velocity when an edge opens. A shared-controller test exercises all four open sides after a long hold. |
| `6251417973-3` | `reaches_pill` checks the candidate's own approach reach; `a_window_outside_its_own_reach_does_not_end_the_walk` exercises the cited geometry. |
| `6251417973-4` | `PressArm::ClickOnly` cannot pass `may_still_arm_a_drag`; `a_click_only_press_never_arms_a_drag` checks the latch. |
| `6251417973-9` | GTK snapshots gesture state before backend teardown, and `end_gesture_latches` applies the lost-eligibility decision in the shared teardown. An owner-thread fixture drives that decision with both eligible and click-only presses; reverting the refusal failed the test. Real event-loop scheduling and native release dispatch are not verified here. |
| `6251417973-11` | Windows candidate enumeration rejects nonpositive width or height before accepting a window. |
| `6251417973-15` | The text-layout failure is tallied; `2020083f` also tallies a failed `GetMetrics`, so a frame cannot be accepted after returning default metrics. The source contract was mutation-checked. |
| `6251417973-21` | `.github/workflows/test-desktop-unit.yml` runs `pill-capture-sheet.test.mjs`. |
| `6251417973-22` | The capture sheet composites Cairo's premultiplied channels as premultiplied values, with a partially transparent pixel regression test. |
| `6251417973-23` | The decision record now explicitly says `paint_contact` calls `settle` and is no longer left open. |
| `6251417973-24` | `AGENTS.md` distinguishes the compiler version from rustfmt's own version line. |

Additional Windows failure paths found while checking frame acceptance are fixed in
`d6a1a4cc` (failed `BindDC` and flame sink close) and `1ac7ae1c` (failed round
stroke style). Their source contracts were individually reverted after green,
observed failing, and restored. A binding error returns before `BeginDraw`,
retaining the target-lost result for the existing rebuild path.

### Further checks on review `6251417973`

| Finding | Assessment and evidence |
|---|---|
| `-5` | `e3b2f566` replaces the canvas-width approximation with `pill_position` and the shared `window_contact`, asserting the requested contact at rest, first touch, press, hold and departure. Reverting the footprint and suppressing departure each failed their respective tests. The seven-plate PNG was regenerated twice, byte-identically; this is a synthetic contact, not a live window-manager capture. |
| `-6` | The X11 source contract now anchors on the `XTranslateCoordinates` call rather than the surrounding prose, and compares it with `XQueryTree`; it remains a source-order check, not a stubbed X server or native behavioral test. |
| `-7` | GTK's edge-pressure fixture checks the fixed root-pixel gap at scales 1, 2 and 3 and checks that a full press remains reachable. |
| `-8` | `tick_crossing_frame` excludes both a live drag and `drag_motion.is_settling()` from re-home invalidation. This is source and unit evidence, not a live window-manager timing run. |
| `-10` | Both unheld Windows body cursor arms require `drag_available` as well as a body hit. This was source-inspected and cross-compiled, not exercised with a native cursor. |
| `-12` | The macOS `needs_frame` gate uses the shared selector-jump flag, which `draw_rect` retires only after the draw callback. This is cross-target/source evidence, not an AppKit runtime test. |
| `-13` | Both macOS movement and hold arming paths consult the press-time `may_still_arm_a_drag` latch. |
| `-14` | The poll stamps the rect it actually measured. `4ed6652f` additionally fixes the coordinate used by that stamp: it now matches the live pill-centre sample rather than comparing the corner to the centre. Reverting the stamp failed the source contract; native AppKit remains untested. |
| `-16`, `-18` | The native-pill guide specifies one-axis overlap plus the separated-axis reach and the per-axis pill-extent cap. |
| `-17` | The guide now names the `Window Server` owner-name exclusion, and the code retains ordinary Finder windows. |
| `-19` | The documented regeneration command supplies the GTK manifest path. |
| `-20` | The decision record describes `outline_follows_body` for both boundary and crossing deformation. |
| `-25` | `review-coverage.mjs` catches both `gh` identification calls and exits 2 for an unreadable repository or user. |
| `-26` | The contour fidelity fixtures include `240 x 64` alongside the other sizes. |
| `-27` | The `isBareApproval` doc describes its closed phrase allowlist and length cap, not the removed substance test. |
| `-28` | Windows click dispatch uses published regions and mapping from the last accepted upload; it does not refresh selector regions from a rejected frame. |

Related re-home checks found two additional defects: `25744c7a` clears the forgotten
measurement stamp without changing the poll deadline, and `bf28aec4` clears GTK's
cached window contact before composing the current screen edge. The reset and GTK
fixtures were mutation-checked; the GTK frame-order contract was also checked with a
reordered reset. These do not substitute for a real display/window-manager run.

## Edge re-grab continuity

The original non-idempotent edge map shifted both explicit and implicit re-grabs:
temporary red tests measured 6.4577465695 to 7.6341163300 with a stationary
pointer, including after the real `interrupt_settle()` press path. The controller
now anchors an edge-band press to its displayed origin with a position-only map;
tracking away keeps the original grab offset and pushing toward the edge still
approaches its floor. The ordinary map remains unchanged for a press outside the
band. GTK X11 queries the live client origin instead of passing zero; an unknown
origin explicitly falls back to the unanchored map.

Shared tests cover explicit and implicit re-grab, movement before arming, all four
edges and open seams, no held drift, release settling and the allocation-free frame
path. Removing the map, either anchor, the floor, the opposite-edge branch, the seam
guard, the X11 unknown-origin handling or any platform's origin wiring each failed
its respective test. Native AppKit, Windows and X11/window-manager execution is
still unavailable; this evidence does not prove native scheduling or geometry.
The query-failure fallback cannot guarantee first-frame continuity; an origin
already past the floor is also constrained rather than preserved, since both
requirements cannot hold there.

## Review `6245352667`: selected follow-up

`6245352667-14` is covered in the current Windows source by a local toast
generation stamped into the staged action region and checked alongside the token
at dispatch. Replacing a toast increments the generation even if the new action
has the same token. The wrap and clear-path comments have been corrected; this is
source inspection, not a native failed-upload test. Individual assessments for
this review are in `pr429-review-6245352667.md`.

## Click-only excursion: GTK fix and remaining platform gaps

For `6245352667-4`, GTK now latches an observed click-only body excursion beyond
slop, even if the hold tick has already ended long-press tracking. It keeps the
latch through teardown so returning to the press point cannot authorize a click;
a stationary or within-slop press remains a click. The owner-thread fixture runs
both event orderings and the within-slop control. It failed before the change and
also failed when excursion tracking was restricted to an active long press. The
fixture calls the production movement handler; it does not prove event delivery by
an X11 window manager or Wayland compositor.

Windows now latches an observed click-only body excursion from the `WM_MOUSEMOVE`
client point converted to screen space, including after the hold tick stops.
An unknown conversion fails closed, while an ordinary stationary click is left
alone. The movement and release paths also refuse a formerly eligible press
whose offer was withdrawn, and held samples reach a release before the next tick.
Eligible movement arming also compares the delivered motion point rather than a
newer cursor sample that can have already returned. Source contracts and MSVC
cross-target Clippy pass; Win32 event delivery, capture
and conversion failure have not been tested natively.

On macOS the view now registers `mouseDragged:` as well as `mouseMoved:` and
latches observed click-only body excursions before the long-press gate. It uses the
motion event's screen coordinate and records held samples for releases before the
next frame. Source contracts and arm64 cross-target Clippy pass, but native AppKit
delivery, timing and behavior remain unverified.

## Unresolved held-cursor policy

The event-time cursor policy now uses the same ownership rule on all three
platforms: an active drag keeps its hand, while a pending press needs its original
`PressArm::Eligible`, a live hold and current drag availability. A click-only press
cannot acquire a drag affordance by moving off the body or by the phase changing.
The shared behavior test exercises each term; each adapter has a source-wiring
contract and GTK has a cursor-choice matrix. Removing any shared term or bypassing
each adapter's helper failed those checks. Windows and macOS were cross-compiled,
not run natively.

GTK's frame path also clears its window-local cursor when a pending hold is
refused without pointer motion. Its owner-thread transition test and frame-wiring
contract each failed when their respective behavior was removed. macOS and Windows
still need safe stationary-cursor refresh investigation: their cursor setters can
change the global pointer, so a blind frame-tick update could affect another app.
No native cursor scheduling was exercised on any platform.

## Review 6171938910: first fourteen findings

These are individual assessments of the cited findings, not a disposition of the
rest of the review. A source-wiring contract does not establish native runtime behavior.

| Finding | Assessment and evidence |
|---|---|
| `6171938910-0` | `spring.rs` states that frame timing can differ and long steps clamp; `0e655976` makes the substep comparison explicitly conditional on staying within the clamp. |
| `6171938910-1` | `body_rect` orders its clamp bounds, including subpixel and invalid dimensions; `a_sub_pixel_pill_clamps_instead_of_panicking` covers small extents. |
| `6171938910-2` | The proposed deformed hit rectangle conflicts with issue #428. The current model keeps the undipped layout hit rectangle separate from painted shape and saved position. |
| `6171938910-3` | `WindowContact::calm` and `reduced_motion_never_deforms_but_still_reports_the_contact` retain static indication without shape motion; `0e655976` makes this explicit in the module header. |
| `6171938910-4` | `window_contact_only` computes `band_x` from width and `band_y` from height; `each_axis_caps_its_band_with_its_own_extent` covers the cited asymmetry. |
| `6171938910-5` | `the_deeper_boundary_owns_the_axis_and_the_two_never_sum` gives the tied screen contact the opposite sign and asserts that the window wins. |
| `6171938910-6` | `BoundaryRig::advance` retains the painted side as depth decays; `a_contact_that_ends_eases_out_instead_of_snapping_out` checks the first release frame and eventual rest. |
| `6171938910-7` | `free_axis` tapers the bulge. `3aa1a3ab` adds a two-axis real contact-to-body regression; replacing the taper with the old switch made the x width jump from 128.4 to 119.9928 and failed it. |
| `6171938910-8` | The screen-edge side convention names the floor `PRESS_BOTTOM`; `3aa1a3ab` checks composition through the body transform. Reversing the vertical edge signs made the top move and failed the test. |
| `6171938910-9` | The earlier timing discrepancy is superseded: all adapters now recompose edge contact on their frame paths. `0e655976` removes a contradictory old paragraph; it does not claim native scheduling or latency was measured. |
| `6171938910-10` | The held dwell return this finding described was removed by `29224d44` to meet issue #428. The manual guide now asks reviewers to look for held drift. |
| `6171938910-11` | The held stillness disc and its return were removed by `29224d44`; the motion guide describes release-only settling instead. |
| `6171938910-12` | The checklist now distinguishes free 1:1 tracking from exposed-edge constraints and restricts the positional spring to release, as issue #428 requires. |
| `6171938910-13` | The decision documents both intervals, invalidation and missed transient windows; it now also notes that a held drag selects the shorter interval. |

The sibling re-home inspection also found that Windows and macOS were still treating
a moving release settle as an unsolicited re-home. `7f10cbb3` adds settle exclusions
and moves the Windows stale-window reset before live edge composition. Source-wiring
contracts failed when each platform exclusion was removed, and cross-target Clippy
passed; native fling scheduling and paint behavior have not been exercised.

## Review 6171938910: remaining findings

| Finding | Assessment and evidence |
|---|---|
| `6171938910-14` | `pr28-contracts.test.mjs` scopes movement-to-arm checks to the Windows and macOS movement gates and the GTK motion handler and arm function. These are source-wiring checks, not native event tests. |
| `6171938910-15` | GTK `arm_drag_if_moved` asks `drag_available`, which requires idle and `!owns_panel`; it also respects the press-time `PressArm`. |
| `6171938910-16` | Reset, forget and common teardown clear the request. `653d3ff0` additionally rejects finite requests when not dragging; the owner-thread behavior test and contact-path wiring check each failed when their respective guard was removed. Native dispatch ordering is not established. |
| `6171938910-17` | The frame fallback calls `work_area_geometry(..., None)`, which converts the work rectangle without formatting a monitor ID. |
| `6171938910-18` | GTK computes the requested centre from the content offset plus the painted pill offset and scaled footprint. `the_x11_centre_scales_the_offset_and_the_pill_before_measuring` exercises a nonzero offset at 1.5x. |
| `6171938910-19` | Rejected: issue #428 requires the interaction rectangle to stay independent of paint deformation; the undipped layout hit rectangle is deliberate. Cursor behavior across eligibility changes remains separately unresolved. |
| `6171938910-20` | The decision explains both the seam and body-following outline transforms; the latter means the old claim that overlays do not follow a window dent is no longer current. |
| `6171938910-21` | `containment_survives_a_negative_origin_and_an_overflowing_extent` uses a positive origin and an extent beyond `c_int::MAX`, with inside and outside assertions. |
| `6171938910-22` | `XWindowAttributes` declares the full struct through `screen`. Rust offsets and size are checked against an independently compiled C11 Xlib-header probe on the 64-bit CI host; a real Xvfb/Xlib attributes read also preserves guard bytes and returns the expected class and map state. Wrong-offset and forced-overrun controls fail. Other architectures and Xlib implementations remain unverified. |
| `6171938910-23` | `cover_verdict` passes `attributes.class` to `is_boundary_window`. Xvfb root walks verify a mapped InputOnly window does not hide a drawable application without a WM or a reparented titlebar under JWM; removing the class check fails both. Other window managers remain untested. |
| `6171938910-24` | The requested deformed hit rectangle conflicts with issue #428. Windows draw comments describe its layout interaction rectangle separately from painted geometry. |
| `6171938910-25` | Windows `draw_pill` restores the content clip before stroking the outline and contact ring. This is source inspection and cross-compilation, not native visual verification. |
| `6171938910-26` | The undipped layout strip is deliberate under issue #428 rather than a hit-test bug; no claim of native cursor parity is made. |
| `6171938910-27` | The proposed changed hit rectangle conflicts with issue #428; GTK registers the undeformed interaction footprint and paints from the body plan. |
| `6171938910-28` | `rect_meets_probe` is called by the Windows candidate callback and directly exercised by its predicate tests, including far edges. Native enumeration remains unverified. |

## Review 6188088335: individual findings

| Finding | Assessment and evidence |
|---|---|
| `6188088335-0` | The reduced branch zeros both lean axes, velocities and target before returning; `reduced_motion_switched_on_mid_lean_does_not_leave_the_gate_open` tests the transition. |
| `6188088335-1` | Both GTK movement and hold arming consult `drag_available` and press eligibility; `owns_panel` refuses an arriving review. Owner-thread tests cover cancellation; compositor ordering remains unverified. |
| `6188088335-2` | The BGRA format was already corrected; `e43d95c8` corrects the claim that exactly two tests skip when the environment variable is absent. |
| `6188088335-3` | Reset and teardown clear the X11 request; `653d3ff0` also consumes it only for a live drag and finite coordinates. Both behavior and wiring mutations failed. |
| `6188088335-4` | Reset and forget call `release_drag_cursor` without the normal drop path. Source and owner-thread evidence do not prove a live compositor cursor transition. |
| `6188088335-5` | `the_press_lands_harder_on_the_side_that_met_the_window` requires positive inward displacement on both tested sides and bounds the far edge. |
| `6188088335-6` | `record_draw_outcome` marks painted only on Cairo success; its injected-error test checks the retry state and subsequent success. |
| `6188088335-7` | Reset clears `boundary_window` before resetting the rig; `bf28aec4` also handles stale cache on re-home. |
| `6188088335-8` | GTK marks a name change stale; `cf268b86` additionally fixes count-only selector visibility changes on GTK and macOS, with a GTK owner-thread regression and macOS source contract. Windows already dirties each IPC message. |
| `6188088335-9` | `18a1fa9f` records the default cursor when a theme lookup fails. The no-theme and retry sequence is tested through the production cache transition; reverting the transition or bypassing its call failed. No native cursor-theme run was available. |
| `6188088335-10` | Event-time selection follows press-time eligibility, pending hold, current availability and active-drag ownership on all three platforms. GTK clears its window cursor when a stationary pending hold is refused; other platforms and native behavior remain unverified as described above. |
| `6188088335-11` | macOS reset and forget call `settle_cursor` after cancellation rather than normal drop persistence. This is source/cross-target evidence, not an AppKit runtime test. |
| `6188088335-12` | `5f8a28e8` selects the held sample by gesture presence, including zero, and clears samples at macOS and Windows gesture boundaries. The shared regression failed when zero was treated as missing; each native wiring mutation failed its contract. Cancels also clear samples. Native event scheduling remains unverified. |
| `6188088335-13` | macOS caches window contact but composes screen contact in each `tick_spatial_feedback` frame outside the poll gate; this is source evidence, not a measured latency guarantee. |
| `6188088335-14` | The macOS work-area lookup uses the Cocoa-space centre while the Core Graphics probe stays top-down. Source contract and cross-compilation do not replace a multi-display AppKit run. |
| `6188088335-15` | Both `alloc/init` tracking-area creation references are released after adding them. This was source-inspected, not measured with native leak tools. |
| `6188088335-16` | macOS release uses `release_is_a_click` with the screen-space press and release points; shared tests cover out-of-slop non-clicks and adapter contracts check dispatch. Native fast-gesture capture remains unavailable. |
| `6188088335-17` | macOS `note_travel` runs on each spatial-feedback frame rather than only a window poll; shared tests check the velocity and invalid-sample handling. No native frame timing was measured. |
| `6188088335-18` | macOS stores and compares screen-space press and pointer positions rather than a moving window-relative origin. This is source/contract evidence, not a live display-reconfiguration test. |
| `6188088335-19` | X11 `is_boundary_window` rejects `INPUT_ONLY`. Real Xvfb root walks check a mapped InputOnly window above a drawable application without a WM and above a reparented client under JWM; removing the class check fails both. |
| `6188088335-20` | Windows checks `is_cloaked` before accepting a candidate and treats an unavailable DWM query as non-cloaked. Source and cross-target checks do not establish native enumeration behavior. |
| `6188088335-21` | Windows `end_drag` uses `cursor_at_released` so a selector can regain its action hand; its unit fixture and source wiring cover the rule, not a native pointer session. |
| `6188088335-22` | The module doc now describes fixed-array contour storage and the allocation tests. |
| `6188088335-23` | The `body_plan_for`, `BodyPlan`, `body_paint_for` and `frame_for` docs now match their returns, storage and function placement. |
| `6188088335-24` | The cited hold helpers and their merged docs were removed with held positional spring removal in `29224d44`; this finding no longer applies to current code. |
| `6188088335-25` | The X11 walk filters eligibility and rectangle misses before the type-property read, with a poll-wide resolution budget. Source/test evidence is not a live X11 latency measurement. |
| `6188088335-26` | Window selection now uses a probe rectangle rather than point containment; `rect_meets_probe` is shared by the callback and predicate tests. Touching counts intentionally, unlike the prior half-open point rule. |

## Review 6197241304: individual findings

| Finding | Assessment and evidence |
|---|---|
| `6197241304-0` | The held positional spring and its displacement were removed in `29224d44`. With no active edge work, `drag_point` returns the hard-clamped request. |
| `6197241304-1` | Superseded by issue #428's release-only positional spring requirement and `29224d44`; the header describes position-only held mapping. |
| `6197241304-2` | Rejected: issue #428 explicitly keeps interaction bounds independent of visual deformation. The layout interaction rectangle and saved placement stay separate from the contour. |
| `6197241304-3` | `3aa1a3ab` tests a real contact-to-body transition at second-axis engagement; abrupt-taper mutations failed. |
| `6197241304-4` | The approach and penetration branches join at `approach_at_touch`; tests exercise the touch value and penetration ramp on both axes. |
| `6197241304-5` | Lean uses `spring_signed`; `a_negative_lean_settles_and_closes_the_gate` covers negative motion and eventual rest, and other tests cover positive travel. |
| `6197241304-6` | `BoundaryRig` latches the painted side until its old depth recovers, including release; tests cover opposite-side crossover and release decay. |
| `6197241304-7` | Native pickers use the shared expanded probe and candidate reach, rather than centre containment. Shared geometry and source contracts cover selection; actual platform enumeration and timing remain unverified. |
| `6197241304-8` | `spring.rs` distinguishes the continuous equation from discrete timing and the 50 ms clamp; `0e655976` qualifies the substep comparison. |
| `6197241304-9` | The proposed deformed cursor hit bounds conflict with issue #428's unchanged interaction footprint. Event-time cursor eligibility now follows gesture ownership; stationary refresh still needs native investigation. |
| `6197241304-10` | macOS movement and hold paths consult the press arm and reject `owns_panel`. This is source/cross-target evidence, not a native review-arrival test. |
| `6197241304-11` | macOS held pressure uses `requested_edge_pressure_masked` with `tick.edges`, then converts bottom-up y. Shared mask tests distinguish an open seam from an exposed wall. |
| `6197241304-12` | Forget clears macOS `drag_edge_contact`; `5f8a28e8` also uses held pressure only for an active gesture and treats live zero as a valid sample. |
| `6197241304-13` | macOS stores the press-time grab offset and seeds the arm sample from the live mouse. Source contracts check the event wiring; a native gesture was not captured. |
| `6197241304-14` | `mouse_entered` resolves view coordinates and calls `set_drag_cursor`, as does movement. AppKit event delivery has not been run here. |
| `6197241304-15` | The work-area lookup uses the Cocoa-space centre, while the window probe remains top-down. Multi-display native execution is still needed. |
| `6197241304-16` | macOS marks the final blue-flash frame stale when clearing the active flag. This was source-inspected and cross-compiled, not observed in AppKit. |
| `6197241304-17` | X11 rejects input-only windows using the client class. No-WM and JWM Xvfb root walks check mapped InputOnly, foreground drawables and desktop type; the JWM case also exercises reparented-window lifecycle. Class and desktop-type mutants fail under both setups. This does not establish behavior under other managers. |
| `6197241304-18` | `81b5c2ef` applies cheap rejections before type reads and imposes a poll-wide resolution budget. Eight relevant mutations failed; no live X11 latency measurement is claimed. |
| `6197241304-19` | The GTK test build skips `set_var` under `cfg!(test)` and registers via `FcConfigAppFontAddFile`; the worker retains single-thread GTK ownership. No Xvfb/fontconfig runtime was available. |
| `6197241304-20` | Held X11 placement records its mask and work area together and reuses that pair for pressure. Xvfb/XTEST exercises physical-coordinate drag, release report and restart at integral 1x, 2x and 3x; JWM cases include reserved side docks. It checks reported geometry and work area after release and restart. Mutants forcing 1x root scale at 3x, replacing work area with full geometry at 1x and 3x, or corrupting a persisted report's width or monitor fail. This is single-monitor evidence, not fractional/mixed-DPI or real multi-monitor timing, painted contact, Tauri persistence or compositor presentation. |
| `6197241304-21` | GTK marks both style metadata changes and the final blue-flash frame stale; `cf268b86` additionally covers count-only metadata changes with an owner-thread regression. |
| `6197241304-22` | macOS now registers the undipped layout interaction rectangle, not the smaller content rectangle. This intentionally differs from the suggested painted-body rectangle to meet issue #428. |
| `6197241304-23` | Windows propagates incomplete frame and `EndDraw` outcomes and acknowledges only accepted uploads. Source contracts, failure-model tests and cross-target compilation are not native Direct2D fault injection. |
| `6197241304-24` | Windows release hands client coordinates directly to `cursor_at_released`, which calls the selector once. This is source/cross-target evidence. |
| `6197241304-25` | Windows clears the edge sample on end and consumes it only while dragging; `5f8a28e8` also preserves a live zero sample. |
| `6197241304-26` | The allocation fixture constructs a pressed transform from `WindowContact::influence()` and asserts the resulting body differs from rest before measuring. |
| `6197241304-27` | The callback and tests now share `rect_meets_probe`; the picker uses an overlap probe, for which touching counts, rather than the old half-open point-containment rule. |

For `6197241304-20`, a later real-child Xvfb/XTEST probe compares the GTK
server-surface pixels in the same window-local crop while the held pill moves
from an interior pose to right-edge pressure and back. Repeated samples bound
unrelated animation noise; the return pose must recover. It runs at 1x, 2x and
3x, including a JWM right tray. Removing screen pressure or measuring it against
full monitor geometry instead of the reserved work area made the probe fail at
1x and 3x. With GTK animations disabled through a private settings file, the
same probe observes contact ink while the sampled alpha silhouette stays stable;
mutants that ignore the setting or suppress screen contact fail. The crop includes
the body and hold outline: this is not an exact painted-contact gap, perceived
motion quality, compositor presentation or multi-monitor behavior.
