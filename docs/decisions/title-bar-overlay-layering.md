# Dialogs are modal to the content below the title bar, and popovers open over it

Date: 2026-12-30
Status: accepted

## Context

Issue #594 reported that opening any dialog dimmed and blurred the window's
title bar. A live preview at 1280x800 with the profile dialog open measured the
cause directly:

- The bar was `position: relative; z-index: 20` and occupied `0..40`.
- MUI's dialog backdrop was `position: fixed; top: 0; height: 100%` at
  `z-index: 1300`, so it painted over the whole window, chrome included.
- The dialog container covered the whole window, so a click anywhere on the bar
  hit the container and ran the backdrop-click handler, which closed the dialog.

The same measurement showed that the floating surfaces carried literals that
had drifted apart: the update and changelog dialogs used `9999` and `10000`, the
context menus `1400`, the resize grips `2000`, and the confetti `9999`. Nothing
named which side of the bar a surface belongs on.

## Decision

The dialog surface stops where the bar starts. The bar keeps its own low layer
and is never raised.

A mounted title bar publishes its height as `--maus-title-bar-inset` on
`document.documentElement` and removes it on unmount. The dialog takes it three
ways:

- `MuiDialog.backdrop` takes `top: var(--maus-title-bar-inset, 0px)`, so the
  dimming begins under the bar and the chrome is never dimmed or blurred.
- `MuiDialog.root` and `MuiDialog.container` take `pointer-events: none`, and
  `MuiDialog.paper` takes `pointer-events: auto`. A click in the bar band falls
  through the modal surface to the bar, while the backdrop and the paper keep
  their own clicks.
- A fullScreen dialog takes the inset as container padding, so its title row
  stays visible instead of disappearing behind the bar.

The property is deliberately absent on the welcome and composer windows, which
draw no bar, so their overlays still cover the whole window. It has one writer.
A window renders a single `TitleBar`, through `PageLayout`, so two bars never
race the cleanup. A second bar in the same window would need a mount count.

The centred dialog container is left unpadded, so a normal dialog stays exactly
where it was. Only the paper's `max-height` shrinks by the inset, which stops a
maximum-height dialog from tucking its top edge under the bar.

A separate ladder, `apps/desktop/src/styles/layers.ts`, is mirrored into the
MUI theme's `zIndex` for the floating surfaces:

| rung | value | who |
| --- | --- | --- |
| `tipToaster` | 1100 | onboarding tips |
| `modal` | 1300 | MUI's own rung, where dialogs stay |
| `dialogRaised` | 1305 | a dialog that must beat another dialog |
| `popover` | 1320 | menus, selects, autocompletes, context menus |
| `windowChrome` | 2000 | frameless resize grips |
| `celebration` | 2100 | full-window confetti |

The popover rung is applied in two places because MUI builds the two surfaces
differently. `MuiPopover.root` covers menus, selects and every other Popover
surface. An autocomplete's dropdown is a Popper pinned to `zIndex.modal`
instead, so `MuiAutocomplete.popper` takes the same rung.

`apps/desktop/scripts/ui-lint.mjs` fails any `zIndex` at or above `1000` that is
not a ladder rung, so the next floating surface names a rung instead of
inventing a literal. `utils/global-error-overlay.utils.ts` is the one exception:
it renders before React and has to survive a broken stylesheet, so it keeps the
largest z-index there is.

## Why the bar is not on the ladder

The first version of this change gave the bar its own rung above the dialog
layer, at `1310`, and left the dialog surface covering the window. It passed
every test, and it was wrong in a way tests cannot see: raising the bar put it
above every surface that sits between the bar's old layer and the modal layer.
A menu opened from the bar paints at `1320` and was unaffected, but anything a
surface had hardcoded in between, and anything added later with a literal, would
render underneath the bar and read as a popup that had shifted or been clipped.
The bar is chrome painted behind the page, not a layer that has to win against
the page, and the inset already keeps the dialog off it.

Measured in the preview at 1280x800: with the bar at `20` and the inset in
place, `elementFromPoint` across the bar returns the bar at all five probe
points with a dialog open, the dialog's paper still takes clicks, and a click on
the backdrop below the bar still closes the dialog.

## Consequences

- Chrome stays legible and clickable while a modal is open, and a click on the
  bar no longer reaches the dialog's backdrop-click path.
- No surface has to move to make room for the bar. A popup opened from the bar
  paints over it exactly as it did before this change.
- A surface added later has to decide which side of the bar it belongs on,
  because the lint rejects a bare literal.
- Dialogs remain modal to the page, not to the window: MUI marks the app root
  `aria-hidden` while one is open, so the bar's controls leave the accessibility
  tree and the tab order for that time. That matches the modality the issue
  asked for, and keyboard users reach the dialog instead of the chrome. Window
  management stays on the keyboard through the operating system's own
  shortcuts, which the modal cannot take away, so the pointer-only chrome does
  not remove a function from keyboard users. The one content control in the bar,
  the theme menu, is unavailable to keyboard and assistive technology only while
  a dialog is open, and returns when it closes. Measured in the preview with the
  profile dialog open, `#root` carries `aria-hidden="true"`, the dialog carries
  `aria-modal="true"`, and the bar's `Theme settings` button is reachable by
  pointer only. Closing that last gap means either tracking modal state in the
  bar or rendering dialogs without a portal, and both are separate decisions
  rather than part of this layering change. A stylesheet keyed on the
  `aria-hidden` attribute cannot close it, because MUI marks the root the same
  way for a menu, so disabling the bar's controls whenever the attribute is set
  would also disable them while the bar's own theme menu is open, which is worse
  than the gap it fixes. MUI offers no exclusion either. `ariaHiddenSiblings` in
  `@mui/material/Modal/ModalManager.js` walks the container's children and sets
  `aria-hidden` on every one except the modal mount, so a bar that is a sibling
  of the dialog cannot stay exposed while the dialog is modal. A real fix needs
  a dialog primitive that marks only the content region inert, and that changes
  every dialog in the app: 41 files render a `Dialog`, and a theme-level
  default would move the portal container for menus and popovers too.
  Issue #597 tracks that work and carries the acceptance criteria.
