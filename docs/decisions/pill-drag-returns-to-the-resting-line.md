# A held drag may reach the floor, and a spring returns it to the resting line

Date: 2026-12-01
Status: accepted

## Context

`pill-drag-resistance-is-a-position-map.md` removed velocity from the held path
and replaced it with a field: a 5% band on each axis, and inside the band a
monotone cubic that moved the window inward until it sat `EDGE_REST_GAP` 12px
from the edge. That fixed the two speed-dependent defects it was written for,
and it produced a drag that reads as a wall. The pill stops 12px out, so the
last twelve pixels of pointer travel move nothing at all, and the only motion
left near an edge is the release. Measured on a 1920px axis, the window sat at
exactly 12.000px from the boundary for every pointer position from 0 to 12, and
the grabbed point stood off the cursor by up to 23.4px in the middle of a
4320px band.

The motion review rejected it. The asks were: let the pill get very close to
the edge, hold there and ease back to where it belongs, make the proportion
feel magnetic, and keep every frame smooth.

The research points the same way. iOS rubber-banding (`(1 - 1 / (1 + x * 0.55
/ d)) * d`) and egui's implementation apply the resistance incrementally in
pointer space and let the content reach the bound; neither stops short of it.
Framer Motion's `dragElastic` is a blend toward the constraint (`mix(bound,
point, elastic)`) and defaults to 0.5, so the element keeps moving past the
edge. Material 3 expresses the same thing as a spring: default-spatial is
damping ratio 0.9, stiffness 700. Apple's HIG says feedback motion follows the
gesture, stays brief and precise, and is cancellable, which rules out both a
wall and a lagging follow.

## Decision

There are two lines and one gap between them.

`EDGE_REST_GAP` is 12px, the resting line, and it is where a pill belongs.
`EDGE_DRAG_FLOOR` is 6px, the closest a held drag may travel, and it exists
because the pointer itself can reach the screen boundary. `edge::drag_point`
maps the distance past the resting line through `reach * tanh(t / reach)` with
`reach = EDGE_REST_GAP - EDGE_DRAG_FLOOR`, so the held map leaves the resting
line with slope one, gives back more and more of each pixel, and approaches the
floor without touching it. A pointer on the boundary puts the window 6.22px out.
`edge::rest_point` is the resting map: the clamped origin, moved onto the line
of every exposed edge. It is the settle target and the target of the return.

The return is a spring on an additive displacement, not on the window position.
`DragController` carries `edge_x`/`edge_y` between the drag map and the resting
line, integrated by the critically damped `spring_integrate` at stiffness 140:
the travel is under six pixels, so a spring sized for a longer motion covers it in
a few frames and reads as a correction rather than motion. 140 takes 0.77s of
travel, 0.93s from the moment the hand stops once the dwell is counted, measured on
the controller at 60Hz, never moves the window more than 0.43px in a frame and
moves it 0.16px in the first. The target is zero while the pointer moves, so the held path stays
frame-exact and the displacement never lags the hand; after `EDGE_DWELL` 0.16s of
stillness the target becomes the distance from the drag map to the resting line,
and the window eases 6.22px to 12px without crossing. Moving again returns the
target to zero and the displacement decays over about 0.15s instead of snapping.
The displacement is clamped at zero so it can only move the window away from the
boundary: the map is the constraint and the spring is the give.

Stillness is `EDGE_STILL_RADIUS`, a 1px disc around the point the pointer came to
rest at; leaving it re-centres the disc and restarts the dwell. A per-frame
distance gate could not do this job: it is an effective speed, so with a hand
rattling by 0.4px at 30Hz the target flipped 118 times in two seconds and the
window twitched between 6.2px and 6.4px instead of returning, while raising the
gate to swallow the rattle also swallowed a slow deliberate drag. A disc keeps
the rattle inside and lets a hand moving faster than about 6px/s leave before the
dwell expires. A release starts the settle from the window's own velocity — the
pointer's plus the displacement's — so releasing during a return continues it
rather than stopping the window for a frame and drawing the travel again from
rest.

Rejected: a spring on the window position, because a spring that tracks the
pointer lags it by `2 * zeta * v / omega`, which at 800px/s is tens of pixels
and is exactly the animated direct manipulation `engineering/motion-design.md`
forbids. Rejected: keeping the 5% band, because a window that moves 23px on its
own under a cursor in the middle of the band is not a magnet, and the band is
what made the edge a wall. Rejected: folding the displacement velocity into the
release, because the settle then overshoots the resting line.

## Consequences

The last twelve pixels of hand travel now move the window 5.78px, because the
drag map reaches 6.22px on the boundary rather than the 6px floor, and a release
or a dwell brings it back to the line. One rule describes every edge case, so the
band depth, its cubic, and the 23.4px grab offset are gone from the code and the
docs.

The footprint that decides where a dropped pill lands is the deflated one. The
grab inflate grows the pill about its centre while the toplevel stays put, so
measuring a drop against the inflated rect parked it about nine pixels past the
line and then let it jump inward as the inflate decayed; the GTK adapter now
places with `pill_position_at_rest` once the hand is off, and the measured drop
lands at 12.0px. A held drag still measures the pill it is drawing, because that
is the pill the hand is pushing into the edge.

The band is 6px wide — the distance between the resting line and the drag floor
— and a hand on the boundary itself uses 5.78px of it. That is deliberate: the
space between the line and the boundary is what a hand can give, and any larger
give would either move the resting line outward or let the window cross the
boundary. A future request for a longer magnetic
approach has to move one of the two constants and say which.

Ratio 0.9 is subcritical, so the displacement crosses its target by about 0.6px
before settling. The clamp at zero hides it against the boundary, and the return
test asserts the raw position never moves back out by more than 0.1px. This is
the only place in the pill where a frequently activated motion is allowed
subcritical damping; `engineering/motion-design.md` records the exception and
the measured size.

## What covers each claim

The numbers above are asserted, not remembered, and the ones that could move
with a later stiffness change are pinned by tests that loop over the conditions:

- `edge_release_approaches_the_mapped_target_without_timeout_rebound` drives a
  release at 30, 60 and 144Hz with the pointer still and moving, and with
  reduced motion on and off, which is what says the edge return still snaps
  rather than glides for a user who asked for reduced motion.
- `reduced_motion_snaps_instead_of_gliding` pins the free settle: one frame,
  parked exactly at the drop point.
- `the_return_is_slow_enough_to_read` pins the frame-to-frame movement bound the
  prose above quotes.

None of these is a capture. `docs/visual-verification/pill-harness.md` records
what a capture can and cannot settle, and the drop transient is the case that
taught it: the frames hold a shape for up to a few hundred milliseconds while
the pill paints new ones, so a sub-second shape claim needs the paint log or one
of the tests above, not a clip.

## Why the floor stays at 6px

`EDGE_DRAG_FLOOR` was read from "keep it further out" and has not been changed
since, so it is written down here as a decision rather than a leftover. Recorded
with `docs/visual-verification/pill-scenarios/drag-to-edge.json` at 1280x800, a
held pill at the floor puts its visible left edge 3px inside the boundary, and
the release lands on the resting line 12px in.

That 3px is the margin the floor buys, and it is the reason not to go lower: the
grab inflate grows the pill about its centre, so the visible edge sits about half
a growth out from the canvas, and a floor of 4 would leave roughly 1px. At a
fractional scale factor — 1.25 and 1.5 are both common on Linux desktops — 1px
rounds to zero on some frames and the pill's own edge touches the boundary, which
is the one thing the floor exists to prevent. A floor of 8 is safe but spends the
band: the release would have 4px to travel and would read as a snap rather than a
return.

So the choice is 6, and it is reversible in one constant plus one recording if
someone wants to see another value against these frames.
