# Issue 437 native WebDriver smoke (partial)

This cumulative record is intentionally a smoke-test result, not a component
audit or an issue-completion claim. Its initial exploratory run was tied to
local HEAD `0e1ace5bc0aa63e9fa2677a8b516862de8af07bd`; later source/test changes
and reruns are recorded below.

## Runtime and harness

A locally built Linux debug `mausVoice` executable was launched by the repository
WebDriver harness with `tauri-driver`, `WebKitWebDriver`, and Xvfb. To fit the
space-constrained sandbox, the executable was built after temporarily selecting
only the `rlib` crate type, then the tracked Tauri manifest was restored. This
is an exploratory debug artifact, not a normal Tauri release/package build.
The app was pointed at `apps/desktop/dist` produced by
`pnpm --filter desktop build:preview`; therefore its frontend flavor is preview,
not evidence for the standard production frontend or packaged release.

The first run used a vendored `tauri-driver` binary that requires glibc 2.39,
which this runtime does not provide. Replacing only the temporary driver with
the repository's statically linked vendored copy allowed the session to start.
The first app session then lost its WebDriver session after Mesa failed to find
`swrast_dri.so`; setting `LIBGL_DRIVERS_PATH` to the GTK sysroot's DRI directory
allowed the same native session to stay alive. No source/config changes were
made for these environment adjustments.

## Results

- `webdriver/specs/app.render.spec.ts`: **1 passed**. The native WebKit-backed
  window reached a routed dashboard/onboarding control rather than remaining on
  the bootstrap loader. This is a basic boot/render smoke only.
- `webdriver/specs/contracts.spec.ts`: **4 passed, 1 failed**. Route-prefetch
  hover, before/after navigation timing, press-safe list-row layout, and the
  sidebar version-tag overlap checks passed in this run. The History case
  reached `/dashboard/transcriptions` but did not observe its expected empty-
  state supporting sentence before timeout. The run did not capture the route's
  full body/status, so the reason is undetermined; this is not enough to label
  either a product regression or a test-only mismatch.
- No dialog, menu, popover, picker, tooltip, audio-device, slider, assistive-
  technology, or real recording interaction was tested in native WebView here.

The first render-spec failure and first driver/runtime failures are setup
failures described above, not passing tests. Test logs and the local executable
are under `/tmp` and are not committed; this note retains the key reproducible
result and caveats without treating ephemeral artifacts as deliverables.

## Follow-up required

Resolve the history-route observation against the normal desktop frontend and a
standard debug/package build when resources permit. Then exercise the assigned
overlay instances and Audio slider flows in native WebView, including real
pointer dismissal/focus targets and available device/error paths. This smoke
result does not close the per-instance inventory, accessibility, scaling/theme,
full-diff standards review, or PR #454 reconciliation gates.

## History empty-state contract diagnosis (2026-12-05)

The initial failed run's captured facts were `path=/dashboard/transcriptions`,
no open Dialog, and a mounted sidebar; it timed out waiting for the empty-state
supporting sentence. The separate Chromium observation that showed five records
had deliberately opened `?scenario=populated`, so it did not reproduce the empty
fixture requirement and did not explain the native result.

The native smoke used `build:preview` assets. In those assets, `PreviewRuntime`
initializes its data with `createPreviewScenario("populated")`; only an
explicit `scenario` query selects another fixture. The #300 contract navigated
to History without first selecting `empty`, yet asserted empty-state copy. This
was a missing test precondition, not evidence of a History rendering defect.
`contracts.spec.ts` now selects the stable `empty` option before checking the
route, rather than depending on localized option wording.

A local Chromium 156 run confirmed that selecting `empty` changes the URL to
`?scenario=empty`, then clicking the History sidebar button reaches
`/dashboard/transcriptions` and renders both “No transcriptions yet.” and
“Dictate something, or import an audio file to get started.” with no page
errors. That was preview-browser evidence only; the native result is updated
below.

## Corrected native WebDriver rerun: History fixture and Audio overlay (2026-12-05)

An earlier entry in this record said the temporary native app and target had
been removed. A subsequent sandbox inspection recovered the local debug
executable, GTK sysroot, and temporary driver, so that statement is superseded.
The corrected History case first failed to navigate after the fixture reset
because the preview-only toolbar card remained open. The helper now waits for
the scenario Select/listbox to close, collapses that floating toolbar, and
verifies the toggle is shut before clicking a real page control. Native WebKit
then passed the History route and empty-state assertion.

The same WDIO contract now opens Settings → Dictation → Audio in the native
WebKit window, focuses both real range inputs, sends W3C ArrowRight/ArrowLeft
keys, and compares the input values, adjacent visible percentages and
`aria-valuetext`. It observed `0.4` / `40%` for Pill click volume and `0.95` /
`95%` for Dictation audio dim. Escape closed the dialog and focus returned to
the Audio settings row. The first attempt of this added assertion timed out
because its oracle compared `JSON.stringify` output, which treats object key
insertion order as meaningful; the WDIO log already showed the expected 40%
render. The oracle now compares each named field independently, and the entire
spec passed afterward.

**Result:** `webdriver/specs/contracts.spec.ts` passed **6/6** tests in a
WebKitGTK-backed Tauri debug session, including corrected History and the new
#437 Audio overlay keyboard/focus smoke. Runtime used temporary statically
linked `tauri-driver`, vendored WebKitWebDriver and Xvfb. The local debug
executable was built with only the `rlib` crate type to fit sandbox resources;
the tracked manifest was restored. Frontend assets came from the current
successful `build:preview`, not the standard production flavor. The preview
bridge and scenario are synthetic: this does not verify Rust preference
persistence, real OS audio, packaged release behavior, assistive technology,
or screen-reader announcements. The temporary toolchain/executable do not
constitute a reproducible standard production build. Keep native package,
persistence and AT gates open.

## Add term replacement and discard smoke (2026-12-05)

The same exploratory native WDIO contract was extended to the Dictionary Add
term dialog. It navigated to the actual route, opened the real Add trigger,
verified initial focus stayed within the dialog, focused and activated the
Replacement switch with W3C Space, and entered both labeled terms. It opened
the unsaved-change confirmation, canceled it with Escape and verified the
replacement draft remained, then requested dismissal again, confirmed Discard,
and verified the dialog closed with focus returned to the Add trigger.

The first locator draft used `aria-label` on the inputs, but MUI's visible
labels associate through label markup instead; WDIO correctly found no matching
input. Updating the test to locate each field from its visible label made the
contract pass. This was a test-oracle correction, not a product fix. The final
`webdriver/specs/contracts.spec.ts` run passed **7/7** tests, including the six
previously passing contracts and this new Add term keyboard/discard/focus path.
It remains the same temporary WebKitGTK/Tauri debug + preview setup described
above: no production/package verification, native persistence, real audio,
screen-reader announcement, or assistive-technology result is established. This
single Add term path does not audit all its states or complete Issue #437.

## History Options menu keyboard smoke (2026-12-05)

A further contract loaded the explicit populated preview fixture and opened
the first History row's Options menu with a real WebDriver pointer click. Source
inspection found its named Options trigger was not associated with a name for
the `role="menu"` element. `MenuPopoverBuilder` now supplies a generated trigger id when needed and uses
it as the menu's default `aria-labelledby`; an explicitly supplied label still
takes precedence. The native contract verifies that the History menu's
`aria-labelledby` resolves to the trigger named “Options.” A separate shared
component test verifies nested submenu labels reference their submenu item;
that branch was not independently exercised in native WebKit. It also verifies focus enters the first action (Export), W3C End
moves focus to Delete, and Escape dismisses the menu, clears `aria-expanded`,
and returns focus to the Options trigger. Delete was not activated. This
refines the individual History instance but does not complete its action,
overflow, localized-layout, theme, native production, or assistive-technology
audit.

The menu keyboard expectations align with the WAI-ARIA APG Menu Button and Menu
patterns: opening places focus within the menu, arrow/Home/End navigation moves
among menu items, and Escape closes the menu and returns focus to its opener
(https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/ and
https://www.w3.org/WAI/ARIA/apg/patterns/menubar/). No screen reader was used.

After this addition, the latest full `webdriver/specs/contracts.spec.ts` run
passed **8/8** contracts. The populated route was entered directly with the
preview scenario query after a first scenario-switch attempt timed out; the
Add term confirmation test waits for focus restoration to its Cancel trigger
before issuing a second Escape. These are test setup/timing corrections, not
product fixes. For this latest run the debug executable was rebuilt from the
current `build:preview` assets with Tauri CLI `build --debug --no-bundle`, using
a temporary `rlib`-only manifest and a sandbox linker compatibility flag; the
tracked manifest was restored. This is still not a production/package build.
Native persistence, real audio, screen-reader announcements and AT remain
unverified.

## Shared menu-name default rerun (2026-12-05)

After moving the History naming fix into `MenuPopoverBuilder` so other menu
consumers also receive a trigger-derived label by default, rebuilt the preview
assets and exploratory Tauri debug executable and reran the complete native
contract file: `/tmp/mausissue437-wdio-native-contracts-final11.log` passed
**8/8**. It revalidated the History Options menu's name, focus, End/Escape
behavior, plus the same route, Audio, and Add term checks. The later nested
submenu-label refinement was validated by shared component tests, not this
native rerun. Build limitations and uncovered production/persistence/audio/AT
gates remain as above.

## Context-menu accessible-name follow-up (2026-12-05)

Added a native contract that right-clicks an actual populated History row in
WebKit, verifies its `role="menu"` has the localized `aria-label` “Context
menu”, checks focus is on the menu container, uses W3C End to reach Delete
through `aria-activedescendant`, verifies the rendered menu bounds stay inside
the current viewport, and checks Escape closes the menu and restores focus to
the row's Options button. The History Options contract also reopens that named
menu with W3C Space from its focused trigger, verifies focus enters the menu,
and closes with Escape back to the trigger. The latest complete
`webdriver/specs/contracts.spec.ts` run, `/tmp/mausissue437-wdio-native-contracts-final16.log`,
passed **9/9** contracts, including History pointer and keyboard opening, Audio,
and Add term paths. This checks one actual History row context-menu instance,
not the other context-menu callers or AT behavior.

Two interim reruns failed only in the existing Add term contract's exact-case
assertion: WebKit's `setValue` delivered the values as lowercase. The contract
now uses lowercase replacement strings, matching its intended coverage of the
replacement/discard workflow without asserting a case-transformation behavior
that the test does not own. The final run passed with that correction.

For this run, `build:preview` was rebuilt and the exploratory Tauri debug
executable was rebuilt through Tauri CLI with a temporary `rlib`-only crate
configuration and sandbox linker wrapper; the tracked Cargo manifest was
restored. This remains a preview-asset debug smoke, not a production/package
build. Native persistence, real audio, screen-reader announcements and AT remain
unverified.

## Computed role/name contract additions — native rerun passed

The native contract now calls WDIO `getComputedRole()` and
`getComputedLabel()` on the real History row context menu and Audio dialog. The
latest WebKitGTK/Tauri debug run passed **9/9** contracts, and its log proves the
browser commands were sent to the native WebDriver endpoints and returned:

- History context menu: computed role `menu`, computed label `Context menu`.
- Audio modal: computed role `dialog`, computed label `Audio`.

The retained log is `/tmp/mausissue437-wdio-native-contracts-computed-final.log`.
The expanded native spec now passes **11/11**. In addition to History row/right-
click focus and bounds, History Options keyboard/focus, Audio slider keyboard
commits and focus return, and Add term replacement/discard/focus, it covers two
actual tooltip instances:

- History Copy text: the popup opens on hover, computes role `tooltip`, remains
  visible when the pointer moves onto it, and closes on Escape; the button keeps
  computed role/name `button` / `Copy text` while the tooltip is open.
- Getting started style guidance: the info button keeps its own computed name,
  the tooltip computes role `tooltip`, the visible guidance is correct, and the
  live button `aria-describedby` relation resolves to that tooltip. Pointer
  transfer and Escape dismissal passed. A real WebDriver Tab from the preceding
  checklist info button also focuses this trigger, opens its tooltip, preserves
  the description relationship, and lets Escape dismiss it.

These are two representative instances only. Other checklist items, keyboard-
open behavior for the History wrapper, disabled actions, other tooltip callsites,
all screen-reader announcements and assistive-technology output remain
unverified.
The first test draft tried to
open this controlled MUI tooltip via a programmatic `.focus()` and timed out;
that did not synthesize the user-agent's keyboard-focus-visible modality, so
there was no product finding. The contract was narrowed to the pointer-hover
and pointer-transfer behavior it can validly exercise. It is also not production
packaging, native persistence, or real audio verification. The latest complete
log is `/tmp/mausissue437-wdio-native-contracts-tooltip-final.log`.

The measured toolchain conflict is now reconciled. `/tmp/maus-verify-root/payload`
was an older/incomplete payload: its `tauri-driver` is a dynamic ELF requiring
`GLIBC_2.39`. The current GitHub `vendor/sandbox-toolchain` payload at
`8a23cfa37b519649594abafe678635586a1502aa` provides the documented static musl
binary (`sha256 cef14ccacdd631bcfd9f0f570fb20fd096319d03d04b7acf90dd6d230d0d2acb`);
`readelf` showed no interpreter and no GLIBC version references. `drivers/DRIVERS.txt`
explicitly records that an earlier delivery carried a GLIBC 2.39 build from the
same host, which matches the stale copy observed here. The run used the current
static binary and an ephemeral wrapper invoking the staged
`/tmp/gtk-sysroot/usr/bin/WebKitWebDriver` with `LD_LIBRARY_PATH=/tmp/applibs`.
It also used the existing debug app at
`/tmp/rust-target-shared/debug/mausVoice`, built preview assets, Xvfb, and the
measured EGL settings (`LIBGL_ALWAYS_SOFTWARE=1` plus
`LIBGL_DRIVERS_PATH=/tmp/gtk-sysroot/usr/lib/x86_64-linux-gnu/dri`). This
reconciles the earlier driver failure without treating the old payload as
current. The separate direct WebKitWebDriver/MiniBrowser experiment still
fails on missing PNG pixbuf support, but it is not the Tauri-native test path
and does not invalidate the successful native session.

## Home dictation-speed tooltip and named metric grouping (2026-12-05)

Added a native WebDriver contract for the actual populated dashboard's
Dictation speed help. The pointer click focuses the real metric wrapper; the
contract checks the rendered speed-help variant, computed tooltip role/content,
that the trigger's live `aria-describedby` resolves to that popup, pointer
transfer onto the tooltip, and Escape dismissal. The full native contract file
now passes **12/12**; latest log:
`/tmp/mausissue437-wdio-native-contracts-home-speed-final.log`.

The source audit found the focusable metric wrapper was a nameless generic even
though the tooltip was deliberately supplementary. `HomeAnalyticsGrid` now
marks the wrapper as a named `group` (“Dictation speed”), leaving the tooltip
as its description; `HomePage.odometer.test.tsx` asserts the rendered role and
name, and that full focused file passed **11/11**. Important limitation: the
existing Tauri executable embeds frontend assets from before this source
change. Thus the native test confirms the pre-existing tooltip behavior, not
the new group/name browser mapping. A native rebuild was attempted with the
sandbox's cached target and temporary `rlib`/no-frontend-rebuild settings, but
Cargo could not fetch its registry index (TLS failure); offline resolution
then failed because `base64` was not cached. Temporary Cargo and Tauri config
edits were restored, and the source-level component regression is the only
verification of the new name/role so far. Current-binary WebKit verification is
still needed. This remains browser/DOM-computed evidence only—not AT or
screen-reader validation—and does not close Issue #437.
