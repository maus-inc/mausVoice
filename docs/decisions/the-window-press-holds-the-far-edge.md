# The window press holds the far edge still

Date: 2026-12-01
Status: accepted

## Context

Two deformation sources meet in the pill: the display seam it straddles, and the
application window edge it presses into. Both are described as a "squeeze", and the
first implementation expressed both the same way -- as a scale about the pill's centre,
pushed by the renderer as a surface transform.

Measured, that made the window contact invisible. Pressing a window's left edge and
pressing its right edge produced byte-identical frames: a centre-anchored scale drags
both ends in by the same amount, so the asymmetry cancelled out. The pill looked like
it was being resized rather than like it had met something. Instrumenting the probe was
what surfaced it; no test in the tree compared the two directions, so the suite was
green throughout.

Layering a one-sided inset on top of the symmetric scale does not fix it either. The
inset moves one end, the scale moves both, and at the depths involved the scale dominates
the visible silhouette, so the result is still indistinguishable.

## Decision

The two sources are not the same kind of thing, and they stop being expressed the same
way.

`PillTransform::body_rect` returns the one rectangle every renderer draws the body from.
It builds the window deformation geometrically, from the per-axis depth and the side that
was met: the pressed side moves inward and the far edge stays where the layout put
it (see the handover below), while the perpendicular axis grows about the centre. It is a rectangle, not a
transform, because keeping one edge still is not something a scale about a point can do.

The far edge is anchored, with one exception: the axis handover. A bulge the free axis
already carries starts centred and moves to the far-edge anchor as the second axis
engages, and its remaining growth can extend past the laid-out far edge while that
transition runs. This is the intended shape of those frames, not a regression; the
anchor is exact at rest and at full engagement. `body_rect` in
`packages/rust_pill_shared/src/boundary.rs` is the source of the exception.

The growth is conditional on the perpendicular axis *not* being pressed itself, and that
condition is a continuous **taper**, not a switch. With one axis engaged the free axis
bulges by the full `WINDOW_STRETCH`; as the second axis engages, the bulge fades out in
proportion to how pressed it is (`free_axis`, which is `1 - depth`), reaching zero at full
engagement. So a corner, where both axes are pressed, is the one place the pill looks most
squeezed -- both axes compress and neither bulges -- and it did grow by 1% until that
condition was added.

The taper matters for the frames before the corner, not the corner itself. Gating on
"the other depth is exactly zero" made a depth of 0.001 -- the first frame of the second
axis engaging, where its spring has barely moved -- remove a 4.8 px bulge from a 120 px
pill outright. The continuous form leaves `free_axis(0.001) = 0.999` of it in place, so
the shape fades instead of stepping. The fully-compressed statement above is therefore
scoped to *full* engagement: at `depth = 1` the free axis factor is exactly zero, which
is the case the original gate was written for.

The monitor seam keeps its centred scale, because that is what a display edge is: half
the pill is over the seam, so a squish about the pill's own centre is the honest shape.
`PillTransform` carries it as `crossing_x`/`crossing_y` separately from the combined
`scale_x`/`scale_y`, and `body_rect` applies it last, about the centre of the *laid-out*
rect. The seam is a property of where the pill sits on the desktop, so it anchors to the
layout; the contact is a property of what the pill is touching, so it anchors to the far
edge.

The renderers push no extra surface transform around the **body**: the body plan
already carries the contact and crossing deformation. During a press, lean or seam
crossing, the long-press ring and blue success flash follow normal outsets of that same
sampled contour, without a second transform. The ring's progress, release drift and
both expanding pulse halos use the attached outline; the flash retains its border and
glow layers. The resting rounded paths are unchanged. A seam also uses the contour:
scaling a rounded path non-uniformly makes elliptical corners, but the body recomputes
its circular corner radius after scaling.

Outsets are sampled local-normal approximations, not proof of a pixel-perfect offset.
Shared geometry and GTK Xvfb raster tests exercise the track, halos, press, lean and
seam paths, but the transition and real native compositor output still need visual
verification. The legacy box-mapping helper remains for resting or missing-body frames;
applying it to contour-following overlays would apply deformation twice.

## Consequences

The body is one rectangle on all three platforms, derived once in the shared crate, so
GTK, Windows and macOS cannot disagree about the shape of a press. The radius follows the
body's shortest side, so the caps stay true capsules at any depth instead of pinching.

Anything painted *inside* the pill has to use the body rect too. The waveform, the edge
gradient and the loading dots were still painting into the laid-out rect and hung past
their own outline, which is a bug the silhouette tests cannot see because the ink is
inside the body's bounding box.

Reduced motion is decided before the geometry: `calm()` pins both scales at 1.0 while
leaving the depths intact, and `body_rect` treats "no scale change" as "nothing to
deform", so a user with the preference set gets the border and the ring and an outline
that does not move.

Rejected: a per-side scale on an axis (the far edge would move, so the press still reads
as a resize), and keeping the composed surface transform with the rect layered on top
(the two would multiply, and the centre-anchored half would cancel the asymmetry again).
