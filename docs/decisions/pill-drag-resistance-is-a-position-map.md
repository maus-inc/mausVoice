# Pill drag resistance is a position map, not a velocity blend

Date: 2026-12-01
Status: superseded by pill-drag-returns-to-the-resting-line.md

## Context

Issue #298 asked for spring-driven dragging with a visible edge-repulsion field.
The field in `packages/rust_pill_shared/src/edge.rs` eased the window away from
each work-area edge by distance, then scaled that ease by how fast the pointer
was moving, on the theory that a fling should push through the resistance.

That made the map depend on history instead of position, and it broke two
things the drag contract needs. A pill held still beside an edge kept creeping
inward, up to the full 12px rest gap, for about six frames after the pointer
stopped, because the sample ring's velocity estimate decayed while the pointer
stayed put; the grabbed point slid out from under the cursor. A slow drag and a
fast fling to the same pointer position also resolved to two different window
origins.

`engineering/motion-design.md` already says direct manipulation stays 1:1 with
the pointer and must not be animated with a spring that lags the hand. A
speed-dependent ease is that lag, expressed as a position offset.

## Decision

The held path carries no velocity at all. `DragController::track_held` maps the
clamped pointer position through `ease_point`, which reads only the position and
the work-area size. Edge resistance is the visible result: the pill stops short
of the edge on a monotone cubic with unit slope at the band boundary, rests 12px
inside, and the grabbed point stands off the cursor by that same amount.

Velocity survives only where the hand has already let go: an eight sample ring
over 0.12s feeds the release glide of the settle spring. `DragOutput` no longer
carries `velocity_x` or `velocity_y`, because no consumer existed for a held
velocity and the field was the last thing reading one.

## Consequences

One pointer position now maps to one window origin, so a still cursor cannot
move the pill and approach speed cannot change where it lands. `drag.rs` pins
both with regression tests that fail as soon as any speed term returns.

The edge cannot feel springy on the way in, because there is nothing to
overshoot against; the spring shows on release and in the gap the field holds.
A future attempt to make the approach bouncier has to add state to a path that
deliberately has none, and it must answer the two defects above first.
