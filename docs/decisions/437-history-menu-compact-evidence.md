# History Options menu compact-viewport evidence (partial)

This is a per-instance follow-up for the History row's Options menu, not a
complete History or overlay audit. It records the focused fix and a synthetic
Chromium keyboard/pointer check.

## Finding and change

On `/dashboard/transcriptions`, the menu's three rows were all taller than
usual at 360 × 380 CSS pixels with CSS `zoom: 2`. With the pre-patch source at
local HEAD `4ba2dd8`, Chromium measured the menu paper at x=394, y=392,
292×333.5 CSS px, beyond the 360×380 viewport; its scroll range was zero and
none of the three action rows intersected the viewport. The History
`MenuPopoverBuilder` now opts into the existing bounded fallback. That fallback
gives the paper a viewport-bounded scroll surface below the desktop title bar
and keeps the menu's normal anchored placement at ordinary sizes.

## Browser matrix

Chromium preview, reduced motion, `mui-mode` set before navigation, preview
popup hidden, CSS zoom applied after load. Viewport dimensions are CSS pixels.
The menu's Delete action was never activated.

| Theme | Viewport / CSS zoom | Result |
| --- | --- | --- |
| Light and dark | 360 × 300 / 1× | Menu rows visible; ArrowDown navigation reached Delete; Escape closed and restored focus to Options. |
| Light and dark | 360 × 380 / 1.25× | Same keyboard and focus-return checks passed. |
| Light and dark | 360 × 380 / 2× | ArrowDown scrolled the final row into view; a pointer wheel also exposed it; Escape returned focus to Options. |
| Light and dark | 800 × 600 / 1× | Same keyboard and focus-return checks passed. |

At 200% CSS zoom the paper has a non-zero scroll range; the keyboard and wheel
checks intentionally scrolled it. This is evidence that the clipped row is
reachable, not that every row is visible simultaneously. The Delete action's
meaning/confirmation, export behavior, details route, screen-reader output,
native WebView and OS scaling were not tested. CSS zoom is not OS-level scaling.

## Before/after captures

The before stills use the exact pre-patch source at local HEAD `4ba2dd8` in the
same synthetic Chromium route, viewport, theme and CSS-zoom settings. The
Options button opens, but the menu itself is outside the captured viewport:
[`before-light-zoom200.png`](../assets/437-history-menu-compact/before-light-zoom200.png)
and [`before-dark-zoom200.png`](../assets/437-history-menu-compact/before-dark-zoom200.png).
The after stills show the bounded menu and the focused Delete row after keyboard
scrolling; [`history-menu-keyboard-scroll.gif`](../assets/437-history-menu-compact/history-menu-keyboard-scroll.gif)
shows the dark transition. These are synthetic preview captures, not proof of a
native desktop window.

**Status: partial; keep the Options-menu instance open in the overlay audit.**
The compact fallback and its shared `MenuPopover` behavior passed the final
serial root run (`pnpm exec turbo run build check-types lint test --concurrency=1`):
22/22 tasks, including desktop tests (**550 files passed / 2 skipped; 6,906
passed / 54 skipped**). This is code/test validation, not native UI validation.
Inspect sibling consumers of the shared menu and continue the full History
audit before closing this row.

## Native keyboard and naming follow-up (2026-12-05)

The exploratory WebKitGTK contract now loads the populated History fixture and
opens the actual row Options menu. It verified that focus enters Export, End
moves to Delete, Escape closes, and focus returns to Options. That check also
found the menu had no accessible name even though its trigger was named.
`MenuPopoverBuilder` now gives triggers without an id a generated id and uses
it as the menu's default `aria-labelledby`; explicit labels remain supported.
The native contract verifies the History relationship resolves to “Options.”
The WAI-ARIA APG menu-button example
labels the menu by its trigger ([pattern](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/examples/menu-button-actions-active-descendant/)).
No screen reader was used. This is only the History Options-menu instance's
keyboard/name follow-up; export, details, delete, row context-menu, scaling,
localization, theme, native package and AT states remain open.
