# Overlay corners sit on the shape ladder, never on a multiplied number

Date: 2026-12-05
Status: accepted

## Context

MUI multiplies a numeric `borderRadius` **in the `sx` prop** by
`theme.shape.borderRadius`, which this app sets to 14. So
`sx={{ borderRadius: 1.5 }}` renders at 21px, and `sx={{ borderRadius: 0.5 }}` at
7px. A plain CSS object in a component's `styleOverrides` is **not** multiplied:
a literal `18` there is 18px. This was measured, not assumed, by rendering a
`Dialog` with `styleOverrides.paper.borderRadius: 18` and a `Box` with
`sx={{ borderRadius: 1.5 }}` in the same theme and reading the emitted rules
(`border-radius: 18px` and `border-radius: 21px` respectively).

The audit of issue #437 found the mistake in the `sx` path in two places, and in
both the layers agreed with each other, which is why it survived review:

- `chromeMenuPaperStyles` asked for `1.5` in `sx`, so the menu paper rendered at
  21px around 12 to 14px rows.
- `ContextMenuSurface` asked for `1.5` in its own `sx` array for the same reason.

A third finding sat beside them but is a different defect: the theme's
`MuiPopover.paper` and `MuiDialog.paper` overrides carried the bare numbers `14`
and `18`, which render at their face value but put the overlay corners on a scale
of their own. `18` is on no rung of the ladder, and `14` was a second copy of the
shape token that would have gone stale the moment the token moved. Those are now
the token itself.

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
dialogs, 999 pills. In `styleOverrides` the value is the token or a length; in
`sx` it is always an explicit length, so the multiplicative path cannot apply.

The trade-off is that a radius is no longer a single magic number a contributor
can copy from a neighbouring line: they have to choose a rung and then express it
in one of the two allowed forms. That is the intent. The mistake this record
prevents is invisible in a diff and obvious in a screenshot, and it survived one
round of review precisely because both layers were wrong in the same way, so the
guard against it is a shape in the code (`theme-overlay-surfaces.test.ts` asserts
that `MuiDialog.paper` and `MuiPopover.paper` resolve to `theme.shape.borderRadius`
and that no scale-multiplied number survives on either slot) rather than a review
habit.
