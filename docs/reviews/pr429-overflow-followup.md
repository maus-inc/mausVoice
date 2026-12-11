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
| `7582867070-11` | The decision records the 1px disc and 0.16s dwell and says a 6px/s drift crosses just after the dwell; it does not promise a speed threshold. `2381a122` also corrects the return-interruption prose. |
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
| `6205851900-6` | `60011a89` leaves an unstepped contact target pending when `dt` is zero, negative or non-finite. The new test failed before the fix and passes after a positive step and eventual settlement. |
| `6205851900-7` | `9b86bfcd` clears a held spring and velocity when its contributing side opens, while preserving the perpendicular spring and gradual decay at still-exposed edges. Real-dwell tests cover all four sides; mutations of each side, perpendicular preservation and zero-position velocity failed. |
| `6205851900-11` | Frame geometry is checked before client resolution. `81b5c2ef` interns `WM_STATE` once per poll and shares a 128-request budget for marker and descendant-tree reads. Exhaustion ends the poll without guessing a lower window. Pure and source-wiring tests were mutation-checked; real X11 window-manager behavior is still unverified. |
| `6205851900-30` | `b728696d` moves fixture construction, mutation, painting and destruction onto the GTK owner thread. Owner assertions and worker panic handling have regression tests. |

## Additional individually checked findings

These checks do not dispose of the rest of the scanner output. The Windows
checks below are source contracts and cross-target Clippy, not native Direct2D
failure injection.

| Finding | Assessment and evidence |
|---|---|
| `6251417973-0` | Both axis depth functions distinguish equal positive crossings from an equal zero touch. `a_pill_past_both_edges_equally_is_pressed` covers the tie. |
| `6251417973-1` | The undipped layout rectangle is the body interaction area, in accordance with issue #428; GTK's `boundary_deformation_changes_paint_without_changing_the_body_hit_rectangle` checks the distinction. |
| `6251417973-2` | `9b86bfcd` clears the originating side's spring and velocity when that side opens; tests also preserve the perpendicular spring. |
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
