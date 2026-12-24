# Issue 437 native WebDriver smoke (partial)

This record is intentionally a smoke-test result, not a component audit or an
issue-completion claim. It is tied to local HEAD
`0e1ace5bc0aa63e9fa2677a8b516862de8af07bd`; no product source changed during
these runs.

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
