# Add term compact-dialog evidence (partial)

This is a focused follow-up to the #437 overlay inventory, not a complete
AddTermDialog or dictionary audit. It records synthetic Chromium observations
for the dictionary route and the specific compact-layout issue fixed in the
current working tree.

## Reproduction and change

On `/dashboard/dictionary`, open **Add** at 360 × 380 CSS pixels and set CSS
`zoom: 2`. Before the local layout change, the dialog's title, mode control,
multiline field and action row competed for the unscaled dialog size: the field
and footer were clipped outside the visible window, and the discard confirmation
could place its actions off-screen. These were browser-preview reproductions,
not native OS scaling tests.

The local changes:

- Bound the Add term paper inside short, narrow viewports and use the existing
  dialog-paper radius token.
- In narrow paper containers, keep the title and actions from shrinking away,
  let dialog content own the vertical scroll, and compact the action row so both
  Cancel and Add remain inside the paper.
- Use the existing `ConfirmDialog` compact mode for the discard warning. That
  shared mode previously let the content grow beyond the bounded paper. It now
  keeps the title/actions fixed, scrolls long content, and uses compact stacked
  actions; at 200% CSS zoom the full warning and both actions fit in the tested
  viewport.

## Synthetic interaction matrix

Tested in the desktop preview with Chromium, reduced motion, `mui-mode` set
before navigation, the preview popup hidden, and CSS zoom applied after route
load. Viewport dimensions are CSS pixels.

| Theme | Viewport / CSS zoom | Observed interaction |
| --- | --- | --- |
| Light | 360 × 300 / 1× | Opened the dialog; title, field and both actions were within the dialog paper; Escape on the blank form closed it. |
| Light and dark | 360 × 380 / 1×, 1.25×, 2× | Opened; switched to Replacement; reached and filled Original term and Replacement term; Add became enabled; Escape opened Discard changes?; Cancel returned to the form; a second Escape and Discard closed without saving. |
| Light | 800 × 600 / 1× | Opened the default form and observed the expected controls and actions. |

At 200% the form content is intentionally scrollable: controls do not all fit
at once. Sequential scrolling/focus reached both replacement fields; the Add
and Cancel actions remained available. The focused field and the discard warning
were visually inspected in both schemes. No save was submitted, so this is not
persistence or batch-write evidence. The browser's synthetic `scrollIntoView`
and focus behavior was used; physical scaling, WebView-native behavior, screen
reader output, real glossary persistence/reload, long localized strings, and
all dictionary states remain unverified.

## Verification

The focused Vitest run covering `AddTermDialog`, `ConfirmDialog`, dialog focus
restoration, `MenuPopover`, dictionary create/loading, and transcription loading
passed **7 files / 42 tests**. The final serial root run
(`pnpm exec turbo run build check-types lint test --concurrency=1`) passed
**22/22 tasks**; desktop tests reported **550 files passed / 2 skipped, 6,906
tests passed / 54 skipped**. This included the compact confirmation and menu
source changes. The preview matrix is still synthetic only.

A local prebuilt `desktop_lib` test binary also reported 4 passing SQLite batch
commit/rollback/order/conflict tests and 1 passing delayed-generation-after-clear
test. Its toolchain/vendor provenance and exact source-head relationship are not
verified; do **not** count that binary run as trusted native validation or CI.
The durable producer-to-reload, ambiguous IPC outcome, duplicate/retry and
clear-race acceptance cases remain open.

## Before/after captures

The before stills are from the same synthetic Chromium preview and interaction
at 360 × 380 CSS pixels / 200% CSS zoom, on local HEAD `4ba2dd8` before the
current compact-layout patch. They show the title wrapping, the replacement
text clipped, and the discard warning/actions partly outside the dialog paper:
[`before-dark-zoom200-glossary.png`](../assets/437-add-term-compact/before-dark-zoom200-glossary.png),
[`before-dark-zoom200-replacement.png`](../assets/437-add-term-compact/before-dark-zoom200-replacement.png),
and [`before-dark-zoom200-discard.png`](../assets/437-add-term-compact/before-dark-zoom200-discard.png).
The matching after stills show the glossary form, replacement field, and discard
confirmation after the compact `AddTermDialog` / `ConfirmDialog` changes:
[`dark-zoom200-glossary.png`](../assets/437-add-term-compact/dark-zoom200-glossary.png),
[`dark-zoom200-replacement.png`](../assets/437-add-term-compact/dark-zoom200-replacement.png),
and [`dark-zoom200-discard-confirmation.png`](../assets/437-add-term-compact/dark-zoom200-discard-confirmation.png).
[`add-term-compact-flow.gif`](../assets/437-add-term-compact/add-term-compact-flow.gif)
is an additional sequence of after states, not a before/after comparison or
evidence of native persistence. The captures are synthetic browser evidence.

## Additional normal-scale browser check

A later Chromium preview pass at 447 × 442 CSS pixels (1×, `/dashboard/dictionary?scenario=populated&previewPopup=hidden`) opened the form and inspected its rendered accessible name, mode switch and fields. The replacement switch announced its visible label and hint; keyboard activation changed to Replacement mode and focused the Original term field. Filling Original term and Replacement term enabled Add; either field alone left Add disabled. Escape opened the unsaved-changes confirmation. Escape from that confirmation returned to the form with the entered values and focus on the Replacement term field; Cancel followed by Discard closed it without submitting. This was a preview-only interaction; no glossary or replacement write was attempted. The status does not cover all keyboard paths, every theme/locale, or genuine persistence and restart recovery.

A focused jsdom interaction test now also opens the nested discard confirmation while the glossary field owns focus, verifies the confirmation initially focuses Cancel, then cancels and verifies focus returns to the same field with its draft intact. This is specific to that field-to-confirmation path; it does not establish native WebView behavior, screen-reader announcements, or focus restoration for every trigger and exit.

**Status: partial; keep the AddTermDialog inventory row open.** Continue with
glossary multi-line entry, replacement mode's mode switch/hint at compact size,
keyboard traversal and focus restoration across every exit, error and
uncertain-save states, all relevant themes/locales, and genuine native storage
and reload tests. The unresolved stable-identity/ambiguous-write concerns in the
merge-blocker brief are not addressed here.

## Current-tree Chromium follow-up (2026-12-05)

On local HEAD `3cc0210cbb4eab6b7592dba3120d510103a2b17f`, Chromium 156 opened the production Dictionary route `/dashboard/dictionary` in the desktop browser preview and clicked its actual **Add** action. At 360×380, in both light and dark, the replacement form was exercised with a long original term and short replacement. The visible mode switch and both textboxes were exposed by their proper accessible names (`Replacement`, `Original term`, and `Replacement term`); Add became enabled only after both replacement fields had content.

Escape opened the unsaved-changes confirmation with both Cancel and Discard actions. Cancel returned to the replacement form with both entered values intact and focus on Replacement term. A second Escape followed by Discard closed the form and returned focus to the Add button that opened it. No save was submitted. The two captures show the compact focused-field state after Cancel: [light](../assets/437-add-term-current-chromium/light-replacement-focus-360x380.png) and [dark](../assets/437-add-term-current-chromium/dark-replacement-focus-360x380.png).

This is a current-tree browser-preview check of the production component, with the preview's state and native bridge simulated. It does not verify real dictionary writes, native WebView layout, all zoom levels/locales, screen-reader output, or the complete AddTermDialog inventory row. The dialog focus behavior was cross-checked against the [WAI-ARIA APG modal-dialog pattern](https://github.com/w3c/aria-practices/blob/main/content/patterns/dialog-modal/dialog-modal-pattern.html): focus is contained while modal, Escape closes through the confirmation path, and the final dismissal returns focus to the invoker.

A follow-up focused browser regression check repeated the Cancel-then-Discard sequence five times in each theme, alternating 360×380 and 800×600 (10 independent fresh contexts). Every run retained both draft fields after Cancel, returned focus to Replacement term, then closed the dialog and restored focus to the invoking Add button after Discard. The earlier apparent inconsistency was an automation timing issue: it asserted that the exiting modal had already unmounted immediately after focus returned, without waiting for MUI's exit transition. Waiting for both modal removal and opener focus resolved the false failure. No replacement was submitted. Existing before/after and 200%-zoom evidence above remains distinct from this added 100%-zoom, 360×380/800×600 follow-up.

## Replacement-mode scroll and keyboard follow-up (2026-12-05)

On local HEAD `2b86e0b4b5742241ed5df1699c9bc99eefcbdd0e`, Chromium 156 revisited the actual Dictionary route in the desktop preview. At 360×380, the Replacement-mode dialog content measured 311px `scrollHeight` by 259px `clientHeight` (52px of vertical overflow); at 800×600, the 444×431px paper and both replacement textboxes fit without content overflow. The initial 360×380 and 800×600 states are captured [here](../assets/437-add-term-replacement-scroll/replacement-before-keyboard-scroll-360x380-light.png) and [here](../assets/437-add-term-replacement-scroll/replacement-before-keyboard-scroll-800x600-light.png). The overflowing compact state is deliberate and scrollable, but the lower field is partly below the initial content viewport until focus/scroll moves it into view.

With the Replacement switch focused, successive Tab presses reached the accessible `Original term` textbox, `Replacement term` textbox, Cancel, and enabled Add button in both light and dark at 360×380. Typing non-persistent sample text into the two fields caused the content scroller to advance 31px; the focused second textbox and footer were visible in the viewport. The after-scroll captures are [light](../assets/437-add-term-replacement-scroll/replacement-after-keyboard-scroll-360x380-light.png) and [dark](../assets/437-add-term-replacement-scroll/replacement-after-keyboard-scroll-360x380-dark.png). Add became enabled only after both fields were populated; it was not activated. Escape opened the unsaved-changes confirmation and Cancel was selected; no replacement was saved. The 800×600 visibility check was also repeated in both themes. This remains browser-preview DOM/focus evidence—not packaged WebView, physical zoom, assistive-technology, localized long-copy, or persistence verification—and the per-instance inventory row remains open.

A separate dark-theme keyboard-only pass at 360×380 focused the page's Add trigger and activated it with Enter. Initial focus was on the dialog, then Tab moved through Close and the Replacement switch. Space toggled that switch; subsequent Tab presses reached Original term, Replacement term, Cancel, and enabled Add in sequence. Escape opened the discard confirmation, and the Discard action closed the unsaved form. No glossary write was submitted. The switch is backed by a native checkbox with `role="switch"`; this check followed keyboard behavior and did not assert an `aria-checked` attribute.
