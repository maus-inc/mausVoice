# Home's greeting is a sticky band that shares the grained edge

Date: 2026-12-29
Status: accepted

## Context

#556 gave the sticky page header a soft, grained lower edge and left Home out,
because Home is the one page that scrolls in the dashboard shell's content box
instead of opening a `CollapsingHeaderPage` pane. Home had no sticky band at
all, so scrolling it cut the greeting off on the viewport's top edge with a hard
line while every other page dissolved into its content. Issue #590 reports that
as the treatment being clipped on Home.

## Decision

`DashboardEntryLayout` takes an optional `header` and renders it as a sticky
band inside the scroller it already sits in, with the soft edge under it. The
greeting and the dictation instruction moved into that band.

The edge itself is not reimplemented. `HeaderBandEdge.tsx` now owns the surface,
the gradient, the backdrop blur, the mask, the grain tile and the forced-colours
rule, and both the collapsing page and the Home band render that one component.
The ramp comes from `headerEdgeVisibility`, the same function the collapsing
engine writes from.

Home keeps the shell's content box as its scroller, as `apps/desktop/DESIGN.md`
requires. Because no collapsing engine runs there, `useHeaderBandEdge` supplies
the two things the engine otherwise owns: it writes `--header-edge` from that
scroller's offset, and it writes the scroller's `scroll-padding-top` as the
measured band plus `HEADER_EDGE_HEIGHT`, then removes both on unmount.

Rejected: moving Home onto `CollapsingHeaderPage`. It would have reversed the
documented scroll ownership, changed the greeting's type scale to the shared
title's `h4`-to-`h5` collapse, and mounted `DictationInstruction`'s keycap
canvas a second time in the measure clone.

## Consequences

The edge has one implementation and one ramp, so a change to the treatment
reaches every page that shows it. The Home band's height is content-driven, so a
wrapped greeting moves the inset with it through the resize observer rather
than a constant.

The band stays full height while it is pinned; it does not shrink the way a
collapsing title does. A page that later wants the shrink has to adopt the pane,
which is a different decision from this one.
