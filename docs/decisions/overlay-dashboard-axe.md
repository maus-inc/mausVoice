# Issue #437: dashboard and overlay axe follow-up

**Date:** 2026-12-05  
**Scope:** Browser-preview DOM/accessibility-tree checks in Chromium. These are automated checks and component/browser observations; they are not native WebView or assistive-technology sign-off.

## Dashboard findings and changes

A populated Home dashboard scan initially reported an unnamed checklist progressbar, no level-one heading, a duplicate `Daily activity` landmark name, and two `region` findings. The progressbar is now named by its visible “Getting started” heading and completion count. The Home welcome title is an `h1`; section headings are `h2`; metric values retain their visual typography but are not falsely exposed as headings. The Activity heatmap's outer section keeps its visible/hidden heading association, while its keyboard-scroll viewport has a distinct localized name (“Scroll through daily activity”). The title bar is now a native `header`, and `MetalChrome` marks its decorative WebGL canvas `aria-hidden` while preserving the wrapped controls and visual effect.

Regression coverage asserts the progress name/value, distinct section and viewport naming, level-one title, banner/header semantics, and decorative-canvas hiding both at initial mount and if a canvas is inserted later. The ten shipped catalogs have the new localized viewport name.

After these changes, `/dashboard?scenario=populated&previewPopup=hidden` at 1280×900 produced **zero axe violations** (42 passing rules, 2 incomplete rules). The progressbar's computed name was “Getting started 0 of 3.” This says nothing by itself about screen-reader speech, native desktop behavior, other viewports, or the two incomplete axe rules.

## Overlay scan spot checks

Using the populated browser preview and axe-core:

- The Audio dialog and Add term dialog each had zero reported violations in the full-page scan after allowing the opening transition to settle.
- The History options menu exposed three `region` rule findings on descendants of its portalled menu. The context-menu run reported the fixed-position portal wrapper (a generic `div` outside `main`) as not contained by a landmark; its child remains a named `role=menu` with `role=menuitem` actions. These are transient interactive overlays portalled to `body` so they are not clipped or trapped beneath transformed route/dialog content. Do not add a region landmark mechanically to every menu wrapper; review whether this axe best-practice rule's portal behavior warrants a scoped exception or an accessible structural remedy.
- One History context-menu run reported 1.38:1 text contrast (`#d0d1d3` on `#f3f4f6`). Tracing the exact node showed it was the “5 transcriptions” subtitle in the collapsing History header, not a context-menu item: the scroll state left it at 25% opacity while still visible. The shared collapsing-header subtitle now remains fully opaque until the existing midpoint threshold removes it from pointer/keyboard reach and hides it. Component regressions cover the threshold and generated selector. A rerun of the same History context-menu axe scenario no longer reported the contrast failure. This changes the collapse transition from a gradual subtitle fade to a discrete hide at the midpoint; inspect this visual tradeoff in product review.
- Earlier short-viewport whole-document axe scans reported Audio dialog text against a computed `#ddddde` backdrop; this did not recur in the full-size dialog-only check. Validate against the real composited surface before classifying it as a contrast failure.

Dictionary-specific overlay coverage has now exercised the Add term dialog, but it is not a complete Dictionary page or every dictionary-menu-state audit. A single desktop axe pass is only a spot check, not WCAG conformance certification.

## Verification performed

- Full desktop Vitest: **570 files passed, 3 skipped; 7,300 tests passed, 55 skipped** (exit 0). The run emitted pre-existing test warnings/logs, including MUI out-of-range select values and React `act(...)` diagnostics; no test failed.
- Focused regression run: **8 files, 173 tests passed**; Desktop TypeScript `check-types` passed.
- Desktop lint passed: Prettier, Oxlint (1,324 files; zero warnings/errors) and `ui-lint`.
- Desktop Chromium axe: populated dashboard 0 violations after fixes; Audio and Add term dialog scans 0 violations in their checked states. History context-menu rerun no longer reports the subtitle contrast violation; portal-related region findings remain as described above.

These checks do not establish native WebView semantics, voice-over/talkback/screen-reader announcements, real audio, hardware, or complete keyboard review of every overlay.
