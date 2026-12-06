# Overlay corners sit on the shape ladder, never on a multiplied number

Date: 2026-12-05
Status: accepted

## Context

MUI's theme engine scales a numeric `borderRadius` written into a component's
`styleOverrides`: a bare `1.5` is not 1.5px, it is one and a half times
`theme.shape.borderRadius`, and this app sets that token to 14. A literal `14`
would have rendered 196px. Values between 0 and 1 are treated as percentages of
the shorter side, so `0.5` is not a radius of half a pixel either.

The audit of issue #437 found the same mistake in three places at once, and in
two of them the layers agreed with each other, which is why it survived review:

- `theme.components.MuiPopover.styleOverrides.paper` asked for `1.5`, so every
  menu, select and autocomplete paper rendered at 21px.
- `chromeMenuPaperStyles` asked for `1.5` again on top of that, so the menu's own
  override also computed 21px and the paper never departed from the theme's wrong
  value.
- `ContextMenuSurface` asked for `1.5` in an `sx` array for the same reason.

The visible symptom was a 21px paper holding 12 to 14px rows. The corner of the
surface was rounder than the corner of the things inside it, so a menu read as a
card with a list glued onto it rather than as a single object. The dialogs had the
mirror-image defect: `MuiDialog.paper` was a hard-coded `18`, a value on no rung of
`apps/desktop/DESIGN.md`'s 7/14/28/999 ladder, so dialogs, popovers, cards and
inputs all disagreed about how round a container is.

## Decision

Every overlay paper takes its radius from one of two sources:

1. `theme.shape.borderRadius`, when the surface is a standard container. This is
   the same token inputs, cards and buttons ultimately derive from, so the corner
   language stays coherent without restating a number.
2. An explicit CSS length, formatted from a token, when the surface sits on a
   different rung. The chrome menu is `12px` (`CHROME_MENU_RADIUS`, shared with
   `ContextMenuSurface`), and the large chrome dialog is
   `` `${theme.shape.borderRadius * 2}px` `` so its 28px stays tied to the ladder
   rather than drifting as a literal.

A bare number is never written into a themed `borderRadius` slot, and a pixel
literal is not written into a component either. `apps/desktop/scripts/ui-lint.mjs`
rejects `borderRadius: "NNpx"`, so the second form has to be a computed template
or a reference to a token declared in `styles/tokens.css`.

## Consequences

The ladder now reads: 7 chips and keycaps, 10 tooltips and value bubbles, 12 menu
papers and menu rows, 14 dialogs, popovers, inputs and cards, 28 large chrome
dialogs, 999 pills. Every one of those is a length, so no slot can be silently
scaled a second time.

The trade-off is that a radius is no longer a single magic number a contributor
can copy from a neighbouring line: they have to choose a rung and then express it
in one of the two allowed forms. That is the intent. The mistake this record
prevents is invisible in a diff and obvious in a screenshot, and it survived one
round of review precisely because both layers were wrong in the same way, so the
guard against it is a shape in the code (`theme-overlay-surfaces.test.ts` asserts
that `MuiDialog.paper` and `MuiPopover.paper` resolve to `theme.shape.borderRadius`
and that no scale-multiplied number survives on either slot) rather than a review
habit.
