# A held drag may reach the floor, and a spring returns it to the resting line

Date: 2026-12-01
Status: accepted

## Context

The held path carries no velocity, so one pointer position maps to one window
origin. Its first shape was a 5% band on each axis with a monotone cubic inside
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
edge, and it is the settle target and the target of the return.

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

The return is a spring on an additive displacement, never on the window position.
`DragController` carries `edge_x`/`edge_y` between the two maps, integrated by the
critically damped `spring_integrate` at stiffness 140: the travel is under six
pixels, so a spring sized for a longer motion covers it in a few frames and reads
as a correction. The target is zero while the pointer moves, so the held path
stays frame-exact and the displacement never lags the hand; after `EDGE_DWELL`
0.16s of stillness the target becomes the distance to the resting line and the
window eases 6.22px to 12px without crossing. Moving again returns the target to
zero and the displacement decays instead of snapping. The displacement is clamped
at zero, so it can only move the window away from the boundary.

Stillness is `EDGE_STILL_RADIUS`, a 1px disc around the point the pointer came to
rest at, not a speed: a rattle stays inside it. A hand moving at about 6px/s crosses
the disc at roughly 0.167s, just after the 0.16s dwell, so the two are close enough
that a fast tick or a slow hand decides which happens first -- which is exactly why
the rule is the disc and the dwell rather than a speed threshold quoted as if it
settled the question. A release starts the settle from
the window's own velocity, so releasing during a return continues it rather than
stopping the window and drawing the travel again from rest.

Rejected: a spring on the window position, because a spring that tracks the
pointer lags it by `2 * zeta * v / omega`, which is the animated direct
manipulation `engineering/motion-design.md` forbids. Rejected: keeping the 5%
band, because a window that moves 23px on its own under a still cursor is not a
magnet. The displacement velocity *is* folded into the release, but only as a bounded
launch: `end_drag` adds `edge_vx`/`edge_vy` to the pointer's velocity so a release
that interrupts a return carries it into the settle instead of stopping the window
dead and starting the same travel again from rest, and `track_settle` then bounds
that launch against the distance remaining to the cap. An unbounded fold is the
rejected version -- it overshoots the resting line, which is what the bound exists
to prevent.

## Consequences

The last twelve pixels of hand travel now move the window 5.78px, and a release
or a dwell brings it back to the line. The band depth, its cubic and the 23.4px
grab offset are gone from the code.

The footprint that decides where a dropped pill lands is the deflated one. The
grab inflate grows the pill about its centre while the toplevel stays put, so
measuring a drop against the inflated rect parked it about nine pixels past the
line and then let it jump inward as the inflate decayed; GTK now places with
`pill_position_at_rest` once the hand is off. A held drag still measures the pill
it is drawing.

The floor stays at 6px. A held pill at the floor puts its visible left edge 3px
inside the boundary, and the grab inflate is what makes that margin matter: at a
fractional scale factor of 1.25 or 1.5, a floor of 4 rounds to zero on some
frames and the pill's own edge touches the boundary. A floor of 8 is safe but
spends the band, leaving the release 4px to travel, which reads as a snap.

## What covers each claim

`edge_release_approaches_the_mapped_target_without_timeout_rebound` drives a
release at 30, 60 and 144Hz with the pointer still and moving and with reduced
motion on, `reduced_motion_snaps_instead_of_gliding` pins the free settle and
`the_return_is_slow_enough_to_read` pins the frame-to-frame bound.

None of these is a capture. `docs/visual-verification/pill-harness.md` records
what a capture can and cannot settle: the frames can hold a shape for a few
hundred milliseconds while the pill paints new ones, so a sub-second shape claim
needs the paint log or one of the tests above.
