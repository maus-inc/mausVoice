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
- Dialogs and popovers portal into the page content region, so a modal hides
  the page and leaves the title bar in the accessibility tree. Measured in the
  preview at 1280x800 with the profile dialog open: the two content children of
  `#app-content` carry `aria-hidden="true"`, the dialog mount does not, `#root`
  is untouched, and the bar's `Theme settings` button resolves as exposed. With
  the theme menu opened from the bar on top of the dialog, the bar and the menu
  stay exposed and the dialog's own mount is hidden, which is the nested-modal
  scope MUI already applies to a select opened inside a dialog.
- Tab still stays inside an open dialog. `FocusTrap`'s sentinels wrap the tab
  order (`@mui/material/Unstable_TrapFocus/FocusTrap.js`, `handleFocusSentinel`
  and `contain`), and `disableEnforceFocus` does not skip that path, so a modal
  dialog cannot hand Tab to the bar. Measured: fourteen presses of Tab with the
  profile dialog open cycle `Change profile photo`, `Change photo`, the name
  input and `Cancel`. Window management stays on the keyboard through the
  operating system's own shortcuts, which a modal cannot take away.

## Correction, 2026-12-31

The first version of this record said the accessibility gap could only be
closed by a dialog primitive that marks just the content region inert, and that
a theme-level portal default would move menus and popovers as well. Both were
wrong. MUI portals to `container` and marks that container's children, so a
content region that is a sibling of the bar is enough, and giving `MuiPopover`
the same container keeps the bar exposed when a menu opens from it. This change
closes the layering and assistive-technology part of issue #597. The keyboard
limit above remains open, and it belongs to modal dialogs rather than to the
layering: MUI's focus trap keeps Tab inside the dialog, so the bar's controls
are reachable by pointer but not by keyboard while a dialog is open.

## Known limit, 2027-01-01

The portal target is the content region, and the content region belongs to the
page layout. A route that throws is replaced by the root error boundary in
`apps/desktop/src/components/root/Root.tsx`, which unmounts `PageLayout` and its
`#app-content` node while `RootDialogs` stays mounted. MUI's `Portal` resolves
the container once, in an effect keyed on the container prop, so the open dialog
keeps rendering into the detached node and is invisible until it is closed and
reopened, which mounts a fresh portal against the new content region.

The fix is to own the content region in the shell rather than in each page, so a
route crash cannot take the portal target with it. That is a layout refactor
beyond issue #594 and is not part of this change. A window that renders no bar is
unaffected, because its dialogs portal to the body.

## Known limit, the layer guard is lexical

`apps/desktop/scripts/ui-lint.mjs` reads a layer written in a string only when
that string sits in a style position, which is a property named `cssText`, a
`zIndex` property, or the second argument of `setAttribute` for `style`. The
check reads through parentheses, assertions and non-null markers, and it reads
the whole of a template that lands in one of those positions, so a layer in a
`${...}` substitution is found.

It does not follow a value through a variable. `const style = "z-index: 1400";
el.style.cssText = style;` keeps the literal in a position the guard treats as
prose, so the guard stays quiet. Closing that needs use-def data flow, which
turns a lexical guard into a small analyser and changes what the script is. The
guard exists to catch a raw layer written where it lands, and every such literal
in this repository is inline. A reviewer who wants indirection covered should ask
for the data-flow pass rather than expect it from this rule.
