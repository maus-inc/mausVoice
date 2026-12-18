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

This is a triage of the fetched review snapshot, not a clean-review claim. The
nine inline findings, review-body findings and both overflow parts are assessed
below. Source inspection and cross-compilation are not native failure-injection
or event-loop verification, and the snapshot does not cover later heads.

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
Both overflow parts are accounted for below; some behavioral verification remains open.

## Review-body assessments

The names below identify the review-body findings, independently of any scanner's
synthetic numbering. The overflow assessments follow separately.

| Finding | Assessment |
|---|---|
| Recompute the resting target when bounds or exposed edges change | Fixed locally: the capped, unmapped glide destination is retained and re-mapped when bounds or exposed edges change. Current spring position is retained (subject to the hard clamp), velocity is bounded to the new target, and the new target receives its own timeout. Tests reproduce the stale bound and seam targets, check repeated seam changes without accumulated mapping or retarget-only motion, and pass with 707 shared unit tests and 4 allocation tests; shared Clippy passes. Native display changes remain unverified. |
| Stop the frame if `BindDC` fails | Addressed locally: `begin_frame` checks `BindDC` and maps failures through `frame_outcome` before `BeginDraw`. Native Direct2D failure injection remains unverified. |
| Deselect the bitmap before deleting it during target replacement | Fixed locally in source: `Gfx` keeps the original DC bitmap, restores it during drop, destroys the DC and then deletes its bitmap. Creation and resize now reject failed `SelectObject` calls without discarding the old surface. The source contract failed before the change; 237 contracts and Windows MSVC all-target Clippy pass. Handle classification has a compiled unit test, but real GDI allocation, selection failures and target replacement remain untested on Windows. |
| Count a missing flash icon as an incomplete frame | Fixed locally in source: `stroke_polyline` tallies path creation, sink opening and closure failures; the short/zero-width guard remains a deliberate no-op. A source contract failed before the fix; 238 contracts and Windows MSVC all-target Clippy pass. Direct2D failure injection has not been performed natively. |
| Repair the split test documentation | Fixed locally: each press-arm test now has its own complete description, with the click-only and lost-eligibility cases distinguished. Documentation only. |
| Do not remap the rendered origin on the first regrab frame | Addressed locally by the anchored held map in `25cf7267`; the re-grab tests cover stationary continuity and movement at all four edges. Native input/WM behavior is unverified. |
| Enforce the 160 px cap on the final resting target | Fixed locally: a late pointer sample followed by a tangential fling reproduced a final target 160.000129 px from the displayed release; a bounded search now applies the cap after the final resting map without scaling away the mandatory gap. The regression failed before the fix and with its guard relaxed. A matrix checks all four edges, and a changed-work-area case preserves the hard constraint when both requirements cannot be met. Native event delivery remains unverified. |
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
| Test the geometry that `drive_drag_frame` actually receives | Addressed locally: `DragTick` receives geometry from the same extracted adapter exercised by the resting-floor, pressed-floor and open-seam fixture. A source contract connects the clamp rectangle to that adapter and its mirrored result to `drag_edge_contact`; removing the mirror failed the contract. macOS arm64 all-target Clippy and 249 combined contracts pass. The fixture is cross-compiled, not run on AppKit. |
| Handle held pointer movement with `mouseDragged:` | Fixed locally in source: the selector reaches the motion handler, which checks event-space movement, cancels click-only out-and-back excursions, refuses an offer withdrawn before the arm, and records held samples for a release before the next tick. The source contract rejected selector, arm, sample and release mutations; macOS arm64 cross-target Clippy passes. Native AppKit delivery and a release before the tick remain unverified. |
| Mask sides are flipped in the drag edge fallback | Fixed locally in source: live zero contact remains a real held sample; placement now retains the resolved topology mask even while parked and flips its vertical sides from Cocoa to the top-down pressure space. A shared regression checks both vertical seams and their exposed opposite edges, and a source contract failed before the adapter change. macOS arm64 all-target Clippy passes; native multi-monitor and topology-change behavior remain unverified. |
| Use membership for the client ID lookup | Addressed locally: `is_listed_client` returns membership without implying a stack ordering; the capped root walk still selects in stacking order. GTK tests verify membership independent of list order and marker fallback. Native window-manager traversal remains unverified. |
| Make the assertion check the production type-read guard | Fixed locally: the source assertion requires the guard to be an entire code line rather than matching its own string literal. Mutating the production condition failed the specific test; GTK Xvfb tests (127), GTK all-target Clippy and 245 contracts pass. This is structural evidence, not a failed native query injection. |
| Body hit tests use a different offset from the painted contour | Addressed locally at the draw callback: macOS records the mapping and routing geometry beside its drawn regions, and body/click/routing input uses that snapshot rather than the live offset. Selector targets are no longer rebuilt at dispatch. The source contract failed before the change; macOS arm64 all-target Clippy and the contract suite pass. The new geometry regression was cross-compiled, not run; AppKit redraw clipping, callback/presentation timing, semantic owner changes and native input still need verification. |
| Do not count a failed cursor read as pointer travel | Fixed locally in source: `tick_long_press` defers both movement and hold arming when `GetCursorPos` fails instead of treating the default point as travel. Source contracts and Windows MSVC cross-target Clippy pass; native failure injection is unverified. |
| Throttle display enumeration while the pill is parked | Fixed locally in source: display messages, changed layout polling, a changed current monitor and a held drag invalidate a parked topology gate; absent these signals it permits one attempt per 0.5 seconds, including on failures. The last complete snapshot is retained on failed reads. Shared tests exercise the delayed fallback and immediate notification against actual seam resolution; a notification mutation failed, 717 shared unit and 5 allocation tests and Windows MSVC all-target Clippy pass. A source contract rejected bypassing the gate. No native idle-cost, notification, hotplug or failure-injection measurement was made. |
| Share the minimum span calculation for the two edge maps | Addressed locally: both held and resting maps use `edge_band_fits`, without changing the minimum-span rule. Shared tests pass (711 unit and four allocation tests). |
| Use one pass over the capped stack | Fixed locally: GTK now uses a single top-first capped walk, retaining the first-cover and denied-budget stops. Native window-manager traversal and X-server error injection remain unverified. |
| The manifest test does not bind captions to recorded states | Addressed locally: the manifest test binds caption/index pairs, and `record_the_lean` checks each selected frame against its corresponding geometry, motion, contact/spring and rasterized width or shear. The held-travel and missing-travel-sampling mutations fail the intended assertions. This is a synthetic GTK/Cairo recording under Xvfb, not a native window-manager or compositor observation. |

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
| `7636419855-4` — skipped clip comment | Addressed locally: `clip_contour` documents the balanced skipped clip and rejection of the incomplete frame. Native Direct2D failure injection remains unverified. |
| `7636419855-5` — selector staging comment | Addressed locally: `stage_selector_click_regions` and `refresh_selector_regions` describe staging and accepted-frame input. |
| `7636419855-6` — resize and target-loss comment | Addressed locally: the `surface` field documents that only a successful rebuild retires loss. |
| `7636419855-7` — overlapping Windows body and input row | Fixed locally in source: body-press eligibility now selects the topmost hit region, matching click dispatch. A unit test for both stacking orders is cross-compiled, and the source contract failed before the fix; 241 contracts and Windows MSVC all-target Clippy pass. Native panel-close interaction remains unverified. |
| `7636419855-8` — failed preference delivery | Addressed locally in part: Windows/Linux and macOS notifiers return unavailable and send errors to the frontend. The bounded coalescing queue retries rejected or timed-out sends, and late stale results trigger repair. A success reply to a write issued before that stale result cannot cancel the repair; deferred-promise tests model side effects and replies in different orders. A source contract rejected swallowing a pipe error. A timeout cannot cancel a native call, two never-settling calls block further sends, retries are finite, and delivery is not an application or paint acknowledgement. |
| `7636419855-9` — redundant picture comments | Removed locally while retaining provenance, shared scale and clip rationale. |
| `7636419855-10`, `-11` — localized labels | Traditional Chinese names the pill and Korean describes deformation rather than movement; native language review is not independently established. |
| `7636419855-12` — screen-edge polling | The entire pressure composition is not on the window poll in the current adapter paths. A real GTK child under Xvfb was measured with X RECORD at approximately 1.85 idle, 8.97 held-drag and 2.22 recovered root QueryTree requests per second; unthrottled and always-slow mutants failed. These are single-setup request rates, not whole-app CPU or Windows/macOS scheduling measurements. |
| `7636419855-13` — cancel ring | The refusal description limits the visible cancel ring to GTK. |
| `7636419855-14` — sandbox paths | Troubleshooting now uses a configured vendor-directory log and repository-relative binary example. |
| `7636419855-15`, `-16`, `-17` — source contract false positives | The contracts now require the crossing accessor body, the Windows conjunction, and executable GTK movement calls after stripping comments and strings. Each corresponding production mutation failed its intended guard; the combined contracts and GIF tests passed 256. These source checks do not replace native input tests. |
| `7636419855-19` — GIF code-stream observation | The decoder records code widths and table state from the emitted stream, and a valid early-clear control distinguishes that stream from a full-table clear. The combined contracts and GIF tests passed 256. |
| `7636419855-18` — macOS pressed motion | Fixed locally in source as described in the review-body assessment above. The selector, motion arm and release wiring are covered by source contracts and cross-compilation; native AppKit event delivery is unverified. |
| `7636419855-20` — failed injected-button release | Fixed locally: release retries are bounded, failure retains ownership, and cleanup quarantines the display lock before terminating children. Another recording refuses the quarantine until manual release or display reset and lock removal. Tests inject failure and retry success and assert the wiring; a real X server release failure has not been injected. A filesystem error while writing the quarantine is reported but cannot guarantee persistent exclusion. |
| `7636419855-21` — unbounded drag steps | Fixed locally: validated integer steps are limited to 1–200 before the press, with default 12. Tests reject non-finite, fractional and excessive counts; zero durations remain supported. |
| `7636419855-22` — unknown glyph test | Fixed locally: the unknown-glyph plate is compared with a blank caption rather than another visible glyph. |
| `7636419855-23` — measured label handoff | Fixed locally: the `buildSheet` fixture compares both generated label regions against independently constructed rest and sheared labels. Removing the detail handoff fails that test. |
| `7636419855-28` — unbounded sheet layout | Fixed locally: factor, padding, label height, plate count and total pixels are validated before reading frames or allocating a sheet. Invalid values fail tests; the committed lean sheet regenerates byte-for-byte. |
| `7636421181-0` — clipped lean measurement | Fixed locally: long captions are ellipsized to reserve space for the measured detail. The test compares long and expected shortened label pixels; normal captions reproduce the committed sheet unchanged. |
| `7636421181-1` — manifest frame traversal | Fixed locally: only canonical recorder basenames are accepted; frames are opened relative to the resolved capture directory with `O_NOFOLLOW`, checked as regular files, and read with a fixed byte limit. Tests reject traversal, absolute paths and symlinks. The sheet tool is for the Linux GTK capture workflow and requires `O_NOFOLLOW`. |
| `7636421181-2` — contact sent to the composer | Fixed locally by the shared macOS pressure adapter and scoped source contract described above. The contract rejected removal of the y mirror; native AppKit testing remains open. |

The fully paginated comments and reviews were refreshed again after these records appeared: 116 issue comments, 806 inline comments and 598 reviews, with no additional changed records relative to the prior refresh. The bot monitor was stopped after an extended wait without an explicit full-review completion message; the submitted review above is for remote `2bbe40ef`, not this local head.

## macOS panel ownership follow-up

A source trace after the hit-geometry snapshot found that a replacement review or
assistant session could arrive before the next draw while the old panel's controls
and native text field still routed to the new state. The macOS adapter now advances
a semantic owner generation on session, input-mode or review changes, refuses old
clicks and Escape decisions, and hides the editor until the new owner is drawn and
its text is loaded. Enter and editor-change callbacks check the loaded generation.
Assistant snapshots also request a frame even when animation springs are idle.

The shared owner/editor policy is exercised with a stale draw, delayed publication,
A→B→A replacement and an unloaded field. Its stale-owner mutation failed. A source
contract rejected removing the click guard; macOS submit tests for stale text and
failed delivery compile under arm64 all-target Clippy, but could not run here.
AppKit draw callbacks are not compositor presentation acknowledgements: partial
clipping, field-editor focus and native event/presentation timing remain unverified.
A separate toast fix stamps the drawn action token and local generation on each button and refuses a mismatched replacement, even when it reuses a token. The shared policy test rejected removing the generation check, and a source contract rejected bypassing it; native toast timing remains unverified.

## Local continuation checks

At source head `f8db99dd`, the shared suite passed 708 unit and 4 allocation
tests, GTK passed 126 tests under Xvfb, CI scripts passed 896 tests, and the
capture suites passed 37 tests. Windows MSVC and macOS arm64 all-target Clippy
passed through cross-compilation. These results do not establish native Windows
or AppKit event behavior, real window-manager behavior, or final-head CI.

## Base update and security-scan follow-up

The target branch advanced to `6cdeb69dfa4748c6c2d5da8f698f3c5c8299a6cb`;
merge `a03b16ef` incorporates it without changing branches. Its new fork-workflow
parity check exposed a mismatch with this branch's GTK diagnostics wrapper. The
fallback was synchronized; all 935 CI-script tests then passed, as did the 54
locked-skill verification and the secret-scanner integration self-test.

A full branch-history Gitleaks scan using that base's policy and baseline returned
111 findings; this is **not a clean scan**. Five are in the locally added raw review
archive: private inspection identified their values as GitHub App client IDs in
`performed_via_github_app.client_id`, public identifiers rather than client secrets.
The remaining 106 are in history already reachable from remote `2bbe40ef`; their
presence there does not establish that they are harmless. They still require private
assessment. The scanner operates on commit history, so a later deletion from the
working tree would not make its historical findings disappear. No matched value is
recorded here. A branch-side ignore cannot replace the trusted base's scan policy.

Further private classification found seven historical matches in OAuth client-secret
assignments across desktop environment files, representing two distinct values with
the expected Google OAuth client-secret format. The matched values are absent from
the same paths on the current head and base, but their validity and revocation status
are unknown. Treat them as potentially exposed: the credential owner must verify and,
if applicable, revoke or rotate them through the provider. Historical removal or age
is not evidence of revocation. The outgoing-only scan under the updated base policy
also reports the five public GitHub App client IDs above; the trusted history gate
therefore remains red. Other historical findings remain to be individually assessed.

The base subsequently advanced to `a531e99e8a24aa6ce9e1098811d5747ebe127017`;
merge `03105385` incorporates it. Its stronger path-filter guard exposed missing
pull-request trigger entries for the review, recording and macOS contract suites;
`4d289756` restores the matching entries. CI-script tests passed 945/945 and both
workflow trigger lists were independently compared for parity. The 54 locked skills
also verified. Using this newer base's tightened Gitleaks policy and baseline, the
full branch-history scan at `4d289756` still returned 111 findings; it did not clear
the credential-owner or other private-adjudication follow-ups above. These are local
checks, not final-head CI or a completed review of the current push.

For the credential owner investigating the OAuth assignments privately, the
seven locations (commit, repository path, line) are:

- `22681e14ef95`: `apps/desktop/.env.enterprise:16`,
  `apps/desktop/.env.enterprise-dev:17`, `apps/desktop/.env.prod:17`.
- `efa7d72cd296`: `apps/desktop/.env.dev:17`,
  `apps/desktop/.env.enterprise:17`, `apps/desktop/.env.enterprise-dev:17`,
  `apps/desktop/.env.prod:17`.

Inspect the historical objects only in an appropriately private environment;
never paste their contents into the PR, logs, or issue. These locators are not a
validity check and do not adjudicate the other findings. The current-base scan at
`8d23f04a` still returned 111 findings, including five public client IDs in the
outgoing range; neither scan passed.

After the presented-frame changes, the full workspace test at `3154a656` passed:
5 tasks, including 5,660 desktop tests with 54 skipped. A subsequent run at
`8d23f04a` reused all five Turbo results. CI scripts passed 946 tests at that head;
the new path-filter test rejected removing the second test argument's PR trigger.
The current tests do not replace native-platform or final remote CI verification.

A further binding audit found that the boundary command was made fallible while
its checked-in TypeScript wrapper still declared `Promise<void>`. The wrapper now
matches the Specta `Result<(), String>` output, and a scoped contract rejects the
old signature. The desktop-native-apis build, desktop type-check and 946 CI-script
tests passed. The actual `scripts/check-bindings.sh` generator completed without a
diff at `f1859ef3` using the vendored toolchain and LLD after the standard linker
exceeded the sandbox's memory limit. The workspace test at that head also passed
all five tasks, with 5,660 desktop tests passed and 54 skipped.

The base later advanced to `066e41abd5928162dc0c273f248f37e4f0a0e784` and
was merged locally as `52d7893f`. Its trusted Gitleaks policy still reports 111
branch-history findings; the private credential-owner and other adjudication work
above remains open. CI scripts passed 954 tests after that merge.

A subsequent timing audit found that all three native adapters capped elapsed time
to 50 ms before passing it to a 250 ms travel-staleness guard. A stalled frame
could consequently be read as a fast movement. The adapters now retain actual
elapsed time for the travel sample while keeping the bounded step for animation.
A shared behavioral test rejects the old capped sample, and adapter source
contracts pin the elapsed-time wiring. Locally, shared tests passed 721 plus five
allocation tests, GTK passed 126 tests under Xvfb, all four shared/GTK/Windows
MSVC/macOS arm64 all-target Clippy checks passed, and CI scripts passed 955 tests.
The Windows and macOS checks are cross-compilation, not native stall tests; the
other outstanding review, security, and final-head CI gates remain open.

The same delivery audit found a separate loading-indicator gap: the command
validated the value but returned success when the native pill was absent or its
send failed. Both platform notifiers now return those failures to the command,
where the existing hook reports them. A Linux Tauri mock with a real child pipe
checks the missing-pill error, the exact delivered JSON, and a closed-pipe
error; mutations that swallowed either error were rejected. Desktop Rust tests
passed 1,017 with 55 ignored, desktop Clippy passed, preference hook tests passed
15, and CI scripts passed 956. The macOS desktop notifier has a source-wiring
contract, not a native runtime test or a macOS desktop-target build in this
sandbox. Neither successful channel delivery nor logging a failure establishes
that a preference was painted or automatically retried.

A follow-up check of the side-crossover/frame gate found no failure in the
sampled reachable trajectories. A shared behavioral regression now exercises
both axes and directions, four frame intervals, and reversals at different
points in the spring's trajectory, advancing only while the rig requests a
frame. It verifies both arrival on the requested side and that repainting stops.
Setting the crossover release threshold to zero caused the test to fail before
the target was reached. Shared tests passed 722 plus five allocation tests and
shared all-target Clippy passed. This is a model-level check, not a native
compositor-presentation test or proof for every possible trajectory.

### Additional private updater-key follow-up

At `9951283a`, the trusted `066e41ab` history scan still returned 111 findings
(54 generic API key, 46 updater-key rule, 11 Stripe rule). Private structural
inspection of the 46 updater-rule matches found that 14 contain the same decoded,
two-line private-key-shaped block. The enclosing historical workflow material
uses the updater signing-key environment variable. This does **not** establish
that the material is genuine, usable, or still trusted, and the other findings
remain unadjudicated. The credential owner should inspect it privately and, if it
is or was a real signing key, treat it as exposed, assess affected releases and
updater trust, and plan the appropriate signing-key rotation and incident response.
Changing an environment secret alone does not establish that already-installed
clients trust a replacement key.

Representative locations (commit, repository path, line), without the value:

- `e1c1df8ccae1`: `.github/workflows/build-desktop.yml:151` and
  `.github/workflows/release.yml:263`.
- `686373cf4144`: `.github/workflows/_release-desktop-impl.yml:313`.
- `efa7d72cd296`: `.github/workflows/release-unsigned.yml:124`.
- `36ee87c4096b`: `logs/prs/pr59.diff:49`, `:190`, and `:3151`.

Historical fork-workflow and patch copies also matched. These locators are for
private investigation, not proof of a live credential or an authorization to
publish its contents. Neither this classification nor deleting current files
makes the trusted history scan clean.

A private lexical check of the 11 Stripe-rule findings at `9951283a` found
reported tokens with publishable-key prefixes: seven live-prefixed matches
representing two distinct values, and four test-prefixed matches representing
two distinct values. This is a format classification, not a check of the
accounts, associated access, or whether every historical copy is expected. The
trusted policy still reports all 11, and no allowlist was changed.

The native-preference queue previously bounded how long it waited but not how
many timed-out calls remained in flight. It now keeps at most two unresolved
calls and coalesces further choices. A timed-out choice now receives a bounded
retry using the spare slot; if both calls stall, later work waits for a slot to
settle. A stale completion starts a new repair epoch, so the later success reply
to an older desired write cannot incorrectly retire the repair. Deferred-promise
tests model different orders of side effects and replies, stalled slots, failed
repairs and cancellation; targeted timeout and epoch mutants fail. These are
transport models, not observed Tauri reordering. A timeout does not cancel either
call, acknowledge a paint, or promise recovery from a permanent channel failure.

A fresh workspace test at `15455293` completed four package tasks, but its
uncached desktop task was stopped before completion; it is not a full passing
workspace run. Earlier workspace results above are for their stated heads.

### Windows editor follow-up to review `4894546590`

A further source trace found that a queued Edit message used the accepted-owner
check but did not check whether the native editor had actually loaded that owner.
After a positioning failure hid the control and cleared its active generation,
a queued Enter or edit operation could still pass that guard. Also,
`SetWindowTextW` failure was discarded before the editor was marked active.
The local adapter now requires the current loaded generation for native Edit
messages and character dispatch, publishes that generation only after text load
and positioning succeed, and hides/invalidates the editor if loading or clearing
text fails. The existing accepted-frame generation rule is unchanged. The Windows
unit fixture covers loaded, hidden, and superseded generations; a source contract
rejected bypassing the loaded-generation check. Windows MSVC all-target Clippy
and 957 CI-script tests passed. The Windows unit fixture was cross-compiled, not
executed, and real Win32 message ordering and API failure behavior remain unverified.

At the user's request a fresh full review was requested from CodeRabbit and a
review from CodeAnt on the current **remote** head `2bbe40ef`. CodeRabbit reported
its included review allowance exhausted; a request is not a completed review.
CodeAnt had not responded at the time of this entry. Neither request reviews the
later local-only commits. A fresh coverage scan of the remote discussion returned
nine unanswered inline comments and additional review-body and issue-comment
entries; local disposition documents do not themselves close those GitHub threads.

### CodeAnt follow-up on remote `2bbe40ef`

CodeAnt provided fresh inline feedback after the review request. Its mouse-moved
observation (`4900657335`) identifies a missing panel opt-in: the shared macOS
setup now calls `setAcceptsMouseMovedEvents:YES` before installing tracking areas.
A source-wiring regression failed before that call and passed afterward; macOS
arm64 all-target Clippy passed. This does not establish delivery on an inactive
non-activating panel or demonstrate behavior on AppKit, which still needs a native
run. Other new comments require individual assessment; this feedback reviews the
remote head, not these local changes.

## Open CodeAnt geometry findings

CodeAnt's earlier nitpick digest `7308444504` deserves a correction to the prior
review assessment. These findings are **not resolved** by mapping an overlay to
the body's rectangle or by resolving a window-manager client:

- The long-press ring and blue success flash now follow normal outsets of the
  painted body contour locally on GTK, macOS and Windows for press, lean and
  seam-crossing frames; the resting rounded paths remain unchanged. The ring's
  track, resampled progress and both pulse halos follow that contour. A shared
  allocation test confirms resolving a contour ring uses the same number of heap
  allocations as the former rounded ring. An isolated optimized Linux microbenchmark
  of `RingPaint::resolve` measured approximately 3.05–3.16 µs for the contour path
  versus 1.35–1.49 µs for the rounded path over four alternating 20,000-iteration
  rounds. That excludes painting, halos, the body plan and native platforms, and is
  not a frame-rate guarantee. GTK Xvfb raster tests
  compare real output with contour references; forcing the old box path fails.
  Shared tests separately verify both halo paths and reject a halo-only mutation.
  A 120×32 rest-transition geometry test bounds track and halo differences from
  the legacy path, but this is not a compositor recording. macOS and Windows have
  been cross-compiled only; actual native output, transitions and performance
  remain unverified. This finding needs that review before it can be closed.
- X11 now expands a resolved reparented client's bounds using a complete
  `_NET_FRAME_EXTENTS` hint only if it fits the observed root-child frame. A
  synthetic Xvfb tree exercises titlebar selection, absent/malformed hints and
  a destroyed window; forcing client-only selection fails that test. This is a
  **partial** fix: no hint, a non-reparenting compositor or a decoration outside
  the observed frame retains client-only bounds. Hints do not prove visibility.
  A later Xvfb/JWM test exercises reparented titlebars across stacking, minimization,
  restoration and destruction; it does not cover other window managers.

The contour changes are local and remain open to native visual and performance review.
X11 decoration handling remains partial despite the JWM test. The prior
disposition of the body-box mapping and frame-to-client identity search should
not be read as resolving these distinct problems.


The EWMH specification defines `_NET_FRAME_EXTENTS` as left, right, top and
bottom `CARDINAL[4]/32` widths. Xlib returns format-32 property data as an array
of C longs even on a 64-bit host; both the type/length checks and the integration
fixture rely on that ABI. References: [EWMH application-window properties](https://specifications.freedesktop.org/wm/latest/ar01s05.html)
and [XGetWindowProperty](https://www.x.org/releases/X11R7.7/doc/man/man3/XGetWindowProperty.3.xhtml).
