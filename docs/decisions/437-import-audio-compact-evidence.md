# Issue #437: Import audio dialog in compact windows

A focused individual observation for the History page's `ImportAudioDialog` in
`TranscriptionsPage.tsx`. The source-discovery queue remains open for every
candidate and for this dialog's untested states.

## Reproduced finding and correction

In the Chromium browser preview at 360×380 with 125% CSS zoom, the two select
fields and `DialogActions` collided: the Language field extended behind the
Cancel / Choose file row, and the Choose file label wrapped into a tall,
visually cramped button. At the same window with 200% CSS zoom, only the title
and the top of the Style field were initially visible. The original captures
are [`before-light-360x380-zoom125.png`](../assets/437-import-audio-compact/before-light-360x380-zoom125.png)
and [`before-light-360x380-zoom200.png`](../assets/437-import-audio-compact/before-light-360x380-zoom200.png).

The dialog now uses the existing standard paper-radius style plus a small-window
rule: on short/narrow viewports, reduce outer margins and use the available
width. At the resulting compact paper width, the whole paper scrolls rather than
allowing the footer to overlay the selects; title/content padding contracts,
and the actions can wrap without forcing their button labels off the paper.
At standard window sizes the previous layout is retained. No file-import,
selection-default, or persistence behavior was changed.

## Individual interaction sample

The actual History preview route was used after waiting for its transcription
list to settle. The preview's dismissible tutorial card initially intercepted
the import trigger; it was explicitly dismissed before each test. This is a
preview-only tutorial state, not a defect in the import dialog. All test values
were temporary in-memory UI state.

- **Light and dark, keyboard:** 360×300 at 100% CSS zoom, 360×380 at 125% and
  200%, and 800×600 at 100%. In all eight combinations, Tab traversed the
  dialog's Close, Style, Language, Cancel, and Choose file controls with the
  focused control inside the paper. The style and language menus opened from
  the keyboard, offered 14 style choices and the language list, and accepted a
  keyboard selection. The final matrix returned to Cancel by keyboard and
  closed without activating Choose file; reopening restored the initial
  in-memory defaults (Meeting notes, English).
- **Light and dark, pointer:** 360×380 at 125% and 200%. Opened both menus,
  selected `Polished` and `Français`, and canceled. The next open returned to
  Meeting notes / English. Choose file was not activated.
- **Verification:** the final serial root Turbo run passed all 22 tasks; the
  uncached desktop build, typecheck, lint, and full test tasks completed, with
  6,906 desktop tests passed and 54 skipped. The separate History dialog
  accessible-name/control-label test and loading-state suite passed (9 tests).
  Prettier, Oxlint, `ui-lint`, docs prose/figure checks, and Fallow's changed-file
  new-only gate passed; Fallow retains inherited repository warnings.
- **Visual evidence:** after stills show the corrected dialog in both schemes
  at both zoom factors. The animated still sequence records the 200% keyboard
  tab flow, including the paper scrolling its focused control into view. For
  clean after-captures only, the separate browser-preview `Show preview popup`
  affordance (not part of the desktop application) was hidden because it floats
  above page content and otherwise obscures the lower-right dialog edge. The
  raw before captures retain that preview affordance. This capture-only
  suppression does not alter the dialog or its test interactions.

After images: [`zoom125-light-open.png`](../assets/437-import-audio-compact/zoom125-light-open.png),
[`zoom125-dark-open.png`](../assets/437-import-audio-compact/zoom125-dark-open.png),
[`zoom200-light-open.png`](../assets/437-import-audio-compact/zoom200-light-open.png),
[`zoom200-dark-open.png`](../assets/437-import-audio-compact/zoom200-dark-open.png),
and [`zoom200-light-keyboard.gif`](../assets/437-import-audio-compact/zoom200-light-keyboard.gif).

## Limits and remaining audit

This is Chromium browser-preview geometry and CSS zoom, not native display
scaling, a packaged Tauri/WebView test, a screen-reader test, or OS file-picker
behavior. No file was selected or imported, and neither a real import, native
preference write, nor durable persistence was exercised. The 200% screenshot
starts at the top of a scrollable dialog; keyboard focus/Tab exposes the
remaining choices and actions. Touch, all shipped locales, error/loading/file
picker states, import success/failure, and native behavior still need individual
coverage. This observation does not close the `TranscriptionsPage` row or the
overall #437 audit.
