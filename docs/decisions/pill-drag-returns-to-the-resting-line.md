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
`EDGE_DRAG_FLOOR` is 2px, the closest a held drag may travel, and it exists
because the pointer itself can reach the screen boundary. `edge::drag_point`
maps the distance past the resting line through `reach * tanh(t / reach)` with
`reach = EDGE_REST_GAP - EDGE_DRAG_FLOOR`, so the held map leaves the resting
line with slope one, gives back more and more of each pixel, and approaches the
floor without touching it. A pointer on the boundary puts the window 3.66px out.
`edge::rest_point` is the resting map: the clamped origin, moved onto the line
of every exposed edge. It is the settle target and the target of the return.

The return is a spring on an additive displacement, not on the window position.
`DragController` carries `edge_x`/`edge_y` between the drag map and the resting
line, integrated by `spring_integrate_damped` at stiffness 700 and damping ratio
0.9. The target is zero while the pointer moves, so the held path stays
frame-exact and the displacement never lags the hand; after `EDGE_DWELL` 0.18s
of stillness the target becomes the distance from the drag map to the resting
line, and the window eases 3.66px to 12px in about 0.3s. Moving again returns
the target to zero and the displacement decays over about 0.15s instead of
snapping. The displacement is clamped at zero so it can only move the window
away from the boundary: the map is the constraint and the spring is the give.

Rejected: a spring on the window position, because a spring that tracks the
pointer lags it by `2 * zeta * v / omega`, which at 800px/s is tens of pixels
and is exactly the animated direct manipulation `engineering/motion-design.md`
forbids. Rejected: keeping the 5% band, because a window that moves 23px on its
own under a cursor in the middle of the band is not a magnet, and the band is
what made the edge a wall. Rejected: folding the displacement velocity into the
release, because the settle then overshoots the resting line.

## Consequences

The last twelve pixels of hand travel now move the window ten pixels, and a
release or a dwell brings it back to the line. One rule describes every edge
case, so the band depth, its cubic, and the 23.4px grab offset are gone from the
code and the docs.

The give is only 10px. That is deliberate: it is the space between the line and
the boundary, and any larger give would either move the resting line outward or
let the window cross the boundary. A future request for a longer magnetic
approach has to move one of the two constants and say which.

Ratio 0.9 is subcritical, so the displacement crosses its target by about 0.6px
before settling. The clamp at zero hides it against the boundary, and the return
test asserts the raw position never moves back out by more than 0.1px. This is
the only place in the pill where a frequently activated motion is allowed
subcritical damping; `engineering/motion-design.md` records the exception and
the measured size.
