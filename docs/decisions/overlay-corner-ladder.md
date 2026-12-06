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

## Severity of what the audit found

The issue asked for findings ranked by severity, so the corner defects are ordered
here rather than listed in the order they were discovered:

| Finding | Severity | Why |
| --- | --- | --- |
| `sx` radius `1.5` on the menu paper (`chromeMenuPaperStyles`, `ContextMenuSurface`) | high | visible at a glance in every menu; 21px corner around 12px rows, so the container and its contents stopped sharing a shape language |
| `MuiDialog.paper` at the literal `18` | medium | one dialog edge disagreed with inputs, cards and popovers; reads as sloppy rather than broken |
| `MuiPopover.paper` at the literal `14` | low | correct at its face value, but a second copy of the token that would go stale silently when the token moved |

The first row is the one a person would notice without being told; the last is a
maintenance defect with no visible symptom yet. That ordering is what made the
fix small: two real bugs, one duplicate to collapse.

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

An **overlay paper** never takes a bare number, and a pixel literal is not written
into a component. `apps/desktop/scripts/ui-lint.mjs` rejects
`borderRadius: "NNpx"`, so the second form has to be a computed template or a
reference to a token declared in `styles/tokens.css`.

The narrower wording is deliberate. A bare number is not always a bug: `1` is a
legitimate way to ask for exactly one shape unit (14px), `2` for the 28px rung,
and `999` for a pill. That idiom is used across the chats and settings surfaces and
is correct there. What went wrong in the menus is that `1.5` was written as if it
were a length. The two are only distinguishable by intent, which is why this is a
rule for the overlay papers — whose rungs are named above — rather than a tree-wide
lint. A lint for "bare number" flags 68 correct call sites and would teach people
to disable it.

The rungs that are not the shape token live in `apps/desktop/src/styles/overlay.ts`
as `OVERLAY_RADIUS`: `chip` (7), `tooltip` (10) and `menu` (12). An earlier version
of this record argued the tooltip's `10` had to stay a bare literal because "there
is no token for 10 to point at" — which was circular, since the token is exactly
what the file did not yet have. Once the ladder existed, the literal had somewhere
to go, and the menu and the tooltip now read their rung from the same module.

What stays out of that module is the 28 rung, computed as
`theme.shape.borderRadius * 2`, because that one genuinely follows the token.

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
