# A held drag may reach the floor; release returns it to the resting line

Date: 2026-12-01
Status: accepted

## Context

The held path carries no velocity, so within one gesture a pointer position
maps to one window origin. Its first shape was a 5% band on each axis with a monotone cubic inside
it, which stopped the window `EDGE_REST_GAP` 12px from the edge and moved nothing
for the last twelve pixels of pointer travel. The drag read as a wall: on a
1920px axis the window sat at exactly 12.000px for every pointer position from 0
to 12, and the grabbed point stood off the cursor by up to 23.4px in the middle
of a 4320px band.

iOS rubber-banding and egui apply their resistance incrementally in pointer space
and let the content reach the bound; Framer Motion's `dragElastic` blends toward
the constraint and defaults to 0.5. None of them stops short of the edge.

## Decision

There are two lines and one gap between them. `EDGE_REST_GAP` 12px is the resting
line, where a pill belongs and where a release settles. `EDGE_DRAG_FLOOR` 6px is
the closest a held drag may travel, because the pointer itself can reach the
screen boundary. `edge::drag_point` maps the distance past the resting line
through `reach * tanh(t / reach)` with `reach = EDGE_REST_GAP - EDGE_DRAG_FLOOR`,
so the map leaves the line with unit slope and approaches the floor without
touching it; a pointer on the boundary puts the window 6.22px out.
`edge::rest_point` is the clamped origin moved onto the line of every exposed
edge, and it is the settle target.

A new press can begin between the floor and resting line, for example when it
interrupts a release. Reapplying the ordinary map to that displayed origin would
move the pill before the pointer moves. For that gesture the controller anchors
the map at the displayed origin: motion away from the edge follows the original
grab offset, while motion toward the edge uses a position-only curve from that
origin toward the same floor. The anchor is per gesture, so two presses that begin
at different origins can map the same pointer position differently; within one
press the answer is independent of time. Open seams remove the resistance. X11
queries the client origin in root pixels when arming; if the query fails it uses
the original unanchored map rather than treating a fabricated zero as an origin.
If an external move or work-area change has already put the origin past the floor,
continuity and the floor cannot both be preserved: the normal edge constraint
wins rather than anchoring an out-of-range position.

Both gaps are conditional on there being room for them. An axis needs one gap
per exposed side -- `2 * EDGE_REST_GAP` when both are desk edges, one when
only one is -- and what has to hold that much room is not the work area but the
**span the pill's origin can move in**, the work area deflated by the pill's
footprint. A 200px work area holding a 190px pill leaves a 10px span; with both
sides exposed that is less than the 24px two gaps need, so the line cannot
exist and `rest_axis_between_edges` and the drag map fall back to the hard
clamp. The pill can then sit at the work-area origin, or travel to it, with no
gap at all. A pill that reaches the edge of a small work area is therefore
correct behaviour, not a regression: verify the gaps on a display with room
to spare.

Issue #428 requires direct held manipulation. An earlier version of this decision
introduced a dwell-triggered positional spring on an additive displacement. That
still moved the native window under a stationary pointer and left a trailing offset
when moving away, so the displacement spring has been removed. While held, the
controller applies only the position-dependent drag map; a stationary pointer
therefore produces a stationary window. A release uses the existing bounded
critically damped settle toward the resting map. Reduced motion snaps the release.

## Consequences

For a press starting at the resting line, the last twelve pixels of hand travel
move the window 5.78px, and a release brings it back to the line. The band depth, its cubic and the 23.4px
grab offset are gone from the code.

The footprint that decides where a dropped pill lands is the deflated one. The
grab inflate grows the pill about its centre while the toplevel stays put, so
measuring a drop against the inflated rect parked it about nine pixels past the
line and then let it jump inward as the inflate decayed; GTK now places with
`pill_position_at_rest` once the hand is off. A held drag still measures the pill
it is drawing.

The floor stays at 6px. The floor applies to the at-rest footprint, and the grab
inflate then grows the drawn pill about its centre by `DRAG_INFLATE_SCALE` 0.18.
At full inflate an idle 48px pill grows 4.3px per side, so with the footprint at
the floor its visible left edge sits about 1.7px from the screen edge. That margin
is what makes the floor matter: at a fractional scale factor of 1.25 or 1.5, a
floor of 4 rounds to zero on some frames and the pill's own edge touches the
boundary. A floor of 8 is safe but spends the band, leaving the release 4px to
travel, which reads as a snap.

## What covers each claim

`edge_release_approaches_the_mapped_target_without_timeout_rebound` drives a
release at 30, 60 and 144Hz with the pointer still and moving and with reduced
motion on, `reduced_motion_snaps_instead_of_gliding` pins the free settle and
`a_stationary_pointer_does_not_move_a_held_pill_at_any_edge` checks that holding
at every side causes no drift. `opening_an_edge_to_a_seam_restores_the_direct_map`
checks all four open seams after a hold. The edge-band re-grab tests cover all
four sides, movement before the first held frame, open seams, release to the
resting line and allocation-free advancement. X11 origin selection has a synthetic
fixture and a source-wiring check, not a live window-manager test.

None of these is a capture. `docs/visual-verification/pill-harness.md` records
what a capture can and cannot settle: the frames can hold a shape for a few
hundred milliseconds while the pill paints new ones, so a sub-second shape claim
needs the paint log or one of the tests above.
