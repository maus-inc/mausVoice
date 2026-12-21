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
