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

The query asks what is under the **pill's centre**, not under the pointer, and it runs
at most every `WINDOW_POLL_SECONDS` -- the same interval as `layout`'s poll, because
both ask the window server a question it does not have to answer every frame. The
answer is a *target* the spring integrates toward, so the shape still animates per
frame while only the destination is polled.

Drag staleness is fixed where it happens rather than by shortening the interval:
`BoundaryRig::invalidate()` forces a read on the next frame, and a drag start calls it.
The interval stays slow because a stationary pill is the common case.

Rejected: a shorter poll (puts the window server on the frame path and still leaves
staleness between polls), and an event-driven subscription to window changes (no such
notification exists on X11, and the other two platforms do not agree on one).

## Consequences

The cost per second is fixed and small, and the shape follows the cursor smoothly even
though the window it belongs to is only read a few times a second.

A window that appears and disappears between two polls is **missed entirely**, not
delayed: if both its life and the contact it would have made fall inside one interval,
neither poll observes it and no later poll can recover it. A contact that lasts longer
than an interval is seen late, by up to one interval. That is the accepted trade, and it
is why the gesture that would notice -- a drag -- invalidates explicitly instead of
waiting. The screen-edge half is not on this clock: it is local arithmetic and is
recomposed every frame, so only the application-window measurement has the gap.
