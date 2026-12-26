# Issue #437: Audio sliders in short and zoomed windows

This note records one reproduced and corrected Audio-dialog issue. It is a
bounded piece of the #437 overlay audit, not completion of the all-surface
review and not native-device evidence.

## Finding and fix

At a 360 CSS-pixel-wide browser viewport, short height and browser CSS zoom could
leave a focused Audio slider separated from its name/value, or clip the slider
from the scroll viewport. The preceding browser capture is retained as
[`before-light.png`](../assets/437-audio-short-window/before-light.png) and
[`before-dark.png`](../assets/437-audio-short-window/before-dark.png).

The Audio sliders now use the shared `SettingSlider` with an opt-in compact
layout. Only when the Audio dialog is unusually narrow or short, CSS places the
slider next to its visible heading/value and moves its explanation after it.
At very narrow widths the dialog paper, rather than a fixed-height inner panel,
becomes the scroll surface. A keyboard-focused compact slider lets the browser
perform its focus scroll first, then aligns the visible heading with the control
only when both fit; the deferred adjustment is abandoned if focus moves or the
component unmounts. The normal-size shared-slider layout remains unchanged.

The Audio dialog's scrollable settings content is a focusable, labelled group.
This gives keyboard users a way to traverse the complete descriptions and reach
the dialog's close action when a tiny window cannot show everything at once.
It is not a new landmark. The sliders remain named by their visible headings
and described by the complete visible descriptions.

## Browser verification

- **Keyboard geometry:** Chromium preview, actual imported Audio dialog on the
  dictation settings route, both themes; 360×300 at 100% CSS zoom, 360×380 at
  125% and 200%, and 800×600 at 100%. Both sliders in each case (16 focus
  cases) reached keyboard focus with the heading, live readout, and slider
  inside the active dialog viewport. `Home`, `End`, and arrow-key input changed
  the slider value and the adjacent readout and `aria-valuetext` stayed equal.
  Closing/reopening in the same browser session showed the renderer's current
  value. This last check is **not** a native persistence or restart test.
- **Pointer:** on a 360×380 viewport at 100%, 125%, and 200% CSS zoom, both
  themes; dragging the first slider changed it from 35% to 15%, the rendered
  value matched its accessible value, and the drag did not move the dialog's
  scroll position (six cases).
- **Long descriptions:** keyboard focus on the labelled settings group followed
  by keyboard scrolling exposed both complete descriptions at 125% and 200%
  zoom, in both themes. At 200%, the dialog's scroll range was 917 CSS pixels in
  the synthetic browser; `End` reached the last description and close action.
  This makes the compact tradeoff explicit: the currently focused name/value
  and track are kept together, while descriptions and other controls remain
  reachable by scrolling rather than being falsely promised to fit at once.
- **Locale stress:** German, English, Spanish, French, Italian, Korean,
  Portuguese, Brazilian Portuguese, Simplified Chinese, and Traditional
  Chinese; both themes, 200% CSS zoom, both sliders. All 40 checks found the
  localized slider name and the focused heading, value, and track within the
  dialog viewport. This is a focused stress sample, not all shipped catalogs or
  a translation review.
- **Tests and static checks:** four targeted Vitest files passed (12 tests),
  including shared-slider focus, disabled-state labeling, audio dialog focus
  restoration, and accessible group naming. The final serial root Turbo run
  passed all 22 tasks; the uncached desktop build, typecheck, lint, and full test
  tasks all completed, with 6,906 desktop tests passing and 54 skipped.
  Desktop `tsc --noEmit`, Prettier, Oxlint, `ui-lint`, and documentation prose /
  figure checks passed. Fallow's changed-file/new-only audit exited 0 with its
  existing repository warnings; 12 inherited complexity metrics are worsened
  relative to the selected base and remain warnings. No new complexity finding
  was introduced by this change.
- **Visual evidence:** before captures are from the earlier Chromium preview;
  after stills are from a temporary verification harness mounting the
  production `AudioDialog` and its real slider component with seeded state and
  a fake native bridge. The fixture was removed after capture. The screenshots
  demonstrate layout and scrolling only, not production service behavior.

## Representative stills and interaction capture

The after stills show the focused control and (separately) how a keyboard user
can scroll to the lower description and close action. The matching animated
capture is a real sequence of screenshots from keyboard-scrolling the
production component in the temporary harness; it is not a recording of native
Tauri. Filenames encode viewport/zoom and theme:

- 360×300 at 100%: [`short-light-slider-1.png`](../assets/437-audio-short-window/short-light-slider-1.png), [`short-dark-slider-1.png`](../assets/437-audio-short-window/short-dark-slider-1.png), and `short-{light,dark}-{slider-2,end}.png`.
- 360×380 at 200%: [`zoom200-light-slider-1.png`](../assets/437-audio-short-window/zoom200-light-slider-1.png), [`zoom200-dark-slider-1.png`](../assets/437-audio-short-window/zoom200-dark-slider-1.png), and `zoom200-{light,dark}-{slider-2,end}.png`.
- Keyboard scrolling: [`zoom200-light-keyboard-scroll.gif`](../assets/437-audio-short-window/zoom200-light-keyboard-scroll.gif) shows the settings group scrolled from the focused first slider through the explanations to the second explanation and close action.

## Limits and remaining work

These are Chromium preview and CSS-zoom results. They do not establish Tauri or
WKWebView behavior, native OS display scaling, assistive-technology speech,
physical-device behavior, real audio output, successful preference persistence,
restart durability, or native focus restoration. No settings were changed on a
real user installation. Continue with a verified packaged native build and the
broader individually tracked dialog/popover/menu/picker/tooltip audit before
considering PR #454 ready. Do not merge without explicit authorization.

## Independent Chromium follow-up on the current merged tree (2026-12-05)

The actual preview route was reopened on current local HEAD `3cc0210cbb4eab6b7592dba3120d510103a2b17f` at `/dashboard/settings/dictation`. This mounts the production `DictationSettingsPage`, `RootDialogs`, and `AudioDialog` in Chromium 156; the preview's deterministic user/preferences and Tauri bridge are simulated, not a real account or native persistence. The audio row on the page was clicked to open the dialog (no state-forcing hook was used).

With fresh browser contexts, both light and dark were inspected at 800×600 and 360×380. At 800×600, both slider labels, explanations, tracks, readouts, and Close action were visible together. At 360×380, content is intentionally scrollable; the second slider began below the viewport, and focusing it scrolled its visible heading, current value, and track into the dialog without scrolling the app window. A current short-window focused-state still is retained below.

Interactive checks in the actual rendered component:

- The pill slider began at 35%; `ArrowRight` changed it to 40%, and the visible value and `aria-valuetext` agreed. The dictation-dim slider began at 100%; `Home`, then `ArrowRight`, produced 0%, then 5%, with matching readout and `aria-valuetext`.
- Turning Interaction feedback off disabled only the pill slider. The native range input's `disabled` property was true and keyboard input did not change its value; the dim slider remained enabled. Turning feedback back on re-enabled the pill slider. (An initial automation assertion incorrectly expected an explicit `aria-disabled` attribute; inspection showed the control exposes disabled state through its native input, so the oracle was corrected to inspect the actual disabled property.)
- A pointer drag changed the pill slider from 35% to 20%; visible readout and `aria-valuetext` both became 20%. Closing and reopening retained 20% in the same preview session. This is preview-state continuity only, not native database persistence or restart durability.
- Escape dismissed the dialog and restored focus to the actual Audio settings row button. Both controls exposed `aria-labelledby` references to their own visible headings and `aria-describedby` references to their explanatory text.

Current rendered captures: [light 800×600](../assets/437-audio-current-chromium/light-800x600.png), [dark 800×600](../assets/437-audio-current-chromium/dark-800x600.png), and [light 360×380 with the dim slider focused](../assets/437-audio-current-chromium/light-focused-dim-slider-360x380.png). These screenshots are retained after opening and interacting with the current production component.

This follow-up strengthens only the Audio slider browser-preview evidence. It does not establish native Tauri/WebKit behavior, real output volume, production persistence, a physical-device or screen-reader result, or completion of the per-instance overlay inventory. The WAI-ARIA Authoring Practices slider pattern calls for a focusable slider with current/min/max values, a visible label referenced by `aria-labelledby`, and the Arrow/Home/End behavior exercised here. Its modal-dialog pattern describes moving focus inside on open, keeping the tab sequence within the modal, closing on Escape, and returning focus to the invoker; the browser check confirmed those observable interactions. The slider guidance also cautions that touch screen-reader gestures may not synthesize the required key events, so the preview cannot close that device/AT gap. Sources: [WAI-ARIA APG Slider Pattern](https://github.com/w3c/aria-practices/blob/main/content/patterns/slider/slider-pattern.html) and [Dialog (Modal) Pattern](https://github.com/w3c/aria-practices/blob/main/content/patterns/dialog-modal/dialog-modal-pattern.html). Those native and AT gates remain open.

## Keyboard decimal-step regression and correction (2026-12-05)

A focused `AudioDialog` interaction regression test exposed a difference between pointer and keyboard value generation. With the pill click volume at `0.35` and `step=0.05`, MUI 9.3.1's keyboard handler produced `0.39999999999999997` for ArrowRight; pointer adjustment instead passes through MUI's step-rounding path. The visible percentage concealed the binary floating-point tail, but the raw commit callback received it, so the persisted/user-action value could diverge from the decimal step users selected. The dictation-dim slider was affected by the same shared keyboard arithmetic (`1 - 0.05`). This was reproduced first as a red regression assertion, not inferred from source alone.

`ElasticSlider` now normalizes the commit value to the decimal precision implied by its configured minimum, maximum, and step before submitting it to the serialized commit queue. It does not change the displayed scale or the slider's pointer geometry. The `AudioDialog` test drives each real range input with ArrowRight/ArrowLeft and asserts that the two distinct settings actions receive exactly `0.4` and `0.95`; the shared commit-queue suite remains green. Chromium 156 then exercised the actual Audio dialog at 360×380 and 800×600 in light and dark: the controls committed `0.4`/`0.95`, exposed matching `40%`/`95%` `aria-valuetext`, and produced no page errors (four combinations). This verifies renderer behavior in the preview bridge only; the native OS audio effect and durable user-preference reload still need packaged/runtime verification. Source review of the installed MUI keyboard handler is explanatory support, not a substitute for the red/green regression and browser checks.

A later attempt to assert the *post-save* readout in the AudioDialog test initially failed: that version mocked both save actions as resolved no-ops, so the parent continued supplying the original persisted values (`0.35` and `1`) after the slider queue settled. This did not reproduce the real action's optimistic store update; the separate Chromium preview check already showed the updated display. The test now models the successful action by updating the corresponding user/preferences state, and asserts the action payload, range input, visible percentage and `aria-valuetext` together. The corrected focused run passed 3 files / 14 tests on 2026-12-05. This remains a store/action simulation, not proof of native persistence.

## Exploratory native WebKit keyboard/focus smoke (2026-12-05)

A #437 contract in `webdriver/specs/contracts.spec.ts` used the real Settings route and Audio dialog inside the Linux Tauri debug window. W3C ArrowRight on Pill click volume changed the native WebKit range input to `0.4`, with `40%` in both its visible readout and `aria-valuetext`. ArrowLeft on Dictation audio dim changed it to `0.95`, with `95%` visible and accessible. Escape closed the dialog and focus returned to the Audio settings row. The corrected History empty-state contract also passed in the same 6/6 WDIO spec run.

This is native WebKit event/layout evidence, but not production-native service behavior: the recovered debug executable had been built with an exploratory `rlib` manifest edit later restored, and it loaded the current `build:preview` frontend plus a synthetic preview bridge. No native preference write, real system audio, packaged release, screen reader, or assistive-technology behavior was tested. Keep the component audit and package/persistence/AT gates open.

The final native contracts run later in this same work session was extended
with separate Add term and History Options-menu paths and passed **8/8** overall;
Audio's observations above were unchanged. See the final result and limits in
`437-native-webdriver-smoke.md`.
