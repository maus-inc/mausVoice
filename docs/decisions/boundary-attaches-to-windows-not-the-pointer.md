# The boundary comes from the window under the pill, not under the pointer

Date: 2026-12-01
Status: accepted

## Context

Issue #428 asks for a deformation tied to environmental boundaries: monitor edges and
the edges of the application window the pill is over. The obvious reading -- track the
window under the cursor -- breaks the moment a user drags the pill, because during a
drag the pointer is held by the pill itself and every query answers "the pill". The
query would also have to run at frame rate and, on macOS, would call
`CGWindowListCopyWindowInfo` at frame rate, which Apple documents against.

## Decision

The query asks what is under **the pill**, not under the pointer, and it runs
throttled rather than every frame -- because both it and `layout`'s poll ask the window
server a question it does not have to answer at frame rate. The answer is a *target* the
spring integrates toward, so the shape still animates per frame while only the
destination is polled.

"Throttled" is not one fixed interval, and the record should say so. `is_due` spends
`WINDOW_POLL_SECONDS` between reads at rest and the shorter animation interval while a
depth spring is still moving or a drag is held, and `invalidate()` can bring the next read forward to the
very next frame. The rate is therefore a ceiling on how *often* the question is asked,
not a schedule it keeps.

Two limits follow, and a maintainer should be able to state both. A window that appears
and disappears entirely between two reads is never sampled at all -- the poll sees
whatever is there when it happens to look, and nothing records the gap. A window that
persists can still appear one poll late, which is the intended cost of not asking at
frame rate: the spring is already animating toward a target the next read will correct.

The region queried is the pill's own rectangle expanded on both axes by
`window_probe` (`packages/rust_pill_shared/src/boundary.rs`), using half the pill's
extent on each axis as that axis's reach. It is deliberately not the pill's centre point: a window that
only touches the edge of the pill, or that the pill is a few pixels short of, would be
invisible to a centre query and the approach response documented below could never
start. The expanded rectangle lets the pill select a nearby window before its centre
enters that window, which is what makes the response arrive before contact.

Drag staleness is fixed where it happens rather than by shortening the interval:
`BoundaryRig::invalidate()` forces a read on the next frame, and a drag start calls it.

There are **two** intervals, not one, and the distinction is the whole reason the slow
one can stay slow. `BoundaryRig::is_due` answers from `WINDOW_POLL_SECONDS_ANIMATING`
(0.1 s, ten reads a second) while the shape is still moving or a drag is held, and from
`WINDOW_POLL_SECONDS` -- the same half-second interval `layout` uses -- otherwise. A pill
sitting still is the common case and the query buys nothing there, so it is read slowly;
a pill whose shape is still settling has a reason to look now, and answering that from a
measurement made half a second ago is exactly the lag that reads as a dropped frame.

Neither interval is the spring. The spring advances every frame from whatever target the
last read left behind; only the *destination* is polled. That is what keeps the two
clocks from being in tension.

Rejected: polling at frame rate (puts the window server on the frame path, which is what
the animating interval is already the compromise for), and an event-driven subscription
to window changes (no such notification exists on X11, and the other two platforms do not
agree on one).

## Consequences

The cost per second is fixed and small, and the shape follows the cursor smoothly even
though the window it belongs to is only read a few times a second.

A window that appears and disappears between two polls is **missed entirely**, not
delayed: if both its life and the contact it would have made fall inside one interval,
neither poll observes it and no later poll can recover it. A contact that lasts longer
than an interval is seen late, by up to one interval. That is the accepted trade, and it
is why the gesture that would notice -- a drag -- invalidates explicitly instead of
waiting. Screen-edge pressure is recomposed on the active frame path rather than
on the window-poll clock. The shared calculation is arithmetic, but platform geometry
lookups (including Windows parked-topology enumeration, on invalidation or a
half-second fallback) have their own costs and scheduling; this separation does not guarantee native latency.
