# Reduced motion turns the boundary into a border, not into silence

Date: 2026-12-01
Status: accepted

## Context

Issue #428 asks that reduced motion never produces elastic deformation, and also asks
for a "simple non-elastic indication" of the boundary. Read carelessly the two become
one: suppress the deformation, and the whole feature is suppressed. A pill that is
pixel-identical whether or not it straddles an edge has not honoured the preference, it
has removed the information the preference was never about.

## Decision

`WindowContact` splits its two outputs. The axis depths are the animation; the lift and
the contact bit are the state. `WindowContact::calm()` answers `scale_x = scale_y = 1.0`
and keeps `lift` and `contact` intact, so the pill paints its border lift and contact
ring and its outline does not move.

The branch lives in `BoundaryRig::influence`, which is the only way a renderer reads the
rig for paint. That placement is the decision, not an implementation detail: an earlier
version put the same `calm` behind `boundary_influence` and then had
`BoundaryRig::advance` reset itself under the preference, so the measurement was
discarded and no renderer ever painted the indication this file describes. One accessor
that cannot be bypassed is worth more than three draw passes each remembering the rule.

Two things sit beside that accessor and are not paint reads, which is why they do not
contradict it. `boundary_influence` (the free function) still dispatches to `calm()` for
callers that want the influence for one stateless measurement, and `BoundaryRig::reduced`
exists so a caller can ask whether the preference is in force. A renderer that painted
from either instead of from `influence()` would be wrong, but neither is a path the three
draw passes actually take.

`calm()` is deliberately not `at_rest()`: rest means "no window here", calm means "a
window is here and this is how we say so".

Rejected: a second reduced-motion preference to opt back into the deformation (the
issue forbids a second preference), and suppressing the border with the geometry.

## Consequences

The preference changes how the boundary is shown, not whether it is shown, and one
shared function serves all three renderers.

Anything added to the deformation later has to be routed through `calm()` as well, so a
new animated output needs a non-animated form.

The lesson that cost the most: a unit test on `calm()` was green for the whole time the
indication was unreachable on screen, because the test drove `calm` directly instead of
the accessor the renderers use. The tests that hold this now go through
`BoundaryRig::influence` and through `draw_all`'s pixels, so an unwired branch fails
instead of passing.
