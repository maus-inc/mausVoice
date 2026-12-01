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

The growth is conditional on the perpendicular axis *not* being pressed itself. With one
axis engaged the free axis bulges; in a corner both axes are engaged, so both compress and
the pill shrinks on both, which `body_rect` expresses by gating each bulge on the other
axis's depth being zero. A corner is the one place the pill should look most squeezed, and
it did grow by 1% until that gate was added.

The monitor seam keeps its centred scale, because that is what a display edge is: half
the pill is over the seam, so a squish about the pill's own centre is the honest shape.
`PillTransform` carries it as `crossing_x`/`crossing_y` separately from the combined
`scale_x`/`scale_y`, and `body_rect` applies it last, about the centre of the *laid-out*
rect. The seam is a property of where the pill sits on the desktop, so it anchors to the
layout; the contact is a property of what the pill is touching, so it anchors to the far
edge.

The renderers push no surface transform for a window contact at all. `paint_pill_attached`
is reduced to calling its closure, because anything it scaled would scale the already
correct rectangle.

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
