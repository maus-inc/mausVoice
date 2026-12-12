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
was met: the pressed side moves inward and the far edge stays exactly where the layout put
it, while the perpendicular axis grows about the centre. It is a rectangle, not a
transform, because keeping one edge still is not something a scale about a point can do.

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

The renderers push no extra surface transform around the **body** for a window contact:
the body rectangle already carries that deformation. `paint_pill_attached` transforms
attached overlays instead, so it is not a no-op; confusing the two passes could delete
the overlay transform or scale the body twice.

What it still applies is a transform, and this paragraph used to say it applied only the
**monitor seam**. That was wrong at this head, and wrong in the direction that gets code
deleted: `outline_follows_body` maps the laid-out rectangle onto `frame.body` on *both*
axes, and `frame.body` is the deformed rectangle, so the attached outline is also translated
and scaled with the box. This affine map does not reproduce the sampled silhouette's
dent or lean; the ring and flash can still diverge from the painted contour.

The two transforms answer different questions and both are needed. The seam push, applied
about the laid-out centre, is what lets a pill straddling two displays carry its outline
across the seam. The body mapping keeps the outline's centre and scale on the body
rectangle rather than the rectangle the layout asked for; it does not guarantee a
constant gap to the non-affine contour.
Because `outline_follows_body` returns exactly `(1, 1, laid centre)` when the body equals
the layout, an undeformed pill takes the early return and the closure runs untransformed --
which is the sentence that used to be the whole story, and is now only the common case.

A future renderer change that reads "attached is reduced to calling its closure" and
removes either push would break something visible: the seam push, every pill straddling
two displays; the body mapping, every pill pressed against a window.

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
