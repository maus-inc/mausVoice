# A press becomes a drag on movement or on the hold, and the cancel ring is only for a refused drag

Date: 2026-12-01
Status: accepted

## Context

The pill armed a drag only after `LONG_PRESS_DURATION`, 0.45s, and cleared the
hold if the pointer travelled more than 8px before that. The intent was that a
click stays a click.

What it produced was a gesture that did not exist. A hand that lands on the pill
and pushes it crosses 8px in the first two or three frames after the press, so the
hold was cleared, `drag_cancelled` was set, the cancel ring flashed and the pill
stayed where it was while the pointer crossed the screen. The one gesture the
pill is for did not work unless the hand held still first.

The old rule copies touch long press, where movement before the timer means a
scroll and cancelling is right because the finger is asking for the other gesture.
Nothing competes with the press here. The body is the drag handle; the hold makes
the grab forgiving, it does not gate it.

## Decision

A press becomes a drag two ways, whichever comes first: the pointer crosses
`DRAG_SLOP`, 8px, which is the threshold GTK itself uses to tell a click from its
own drags, or the hold reaches `LONG_PRESS_DURATION`. Both call one `arm_drag` per
crate, so the flags, the save-guard latch and the ring pulse cannot be set by one
path and not the other. The slop lives once, in `rust_pill_shared` as `DRAG_SLOP`
and `moved_past_drag_slop`.

A body press that begins while dragging is unavailable is click-only: a stationary
release may still stop a take or activate the body, but it cannot acquire a drag
if the state later changes. An observed excursion beyond the slop cancels that
click even if the pointer returns. An eligible press that loses the drag offer
before arming is refused instead of becoming a click; GTK also shows its cancel
ring. Both movement and the hold tick enforce that distinction.

Rejected: keeping movement as a cancel, which is the rule that removed the
gesture. Rejected: arming only on movement after the 0.12s hold delay, an
arbitrary second threshold with no reading behind it. Rejected: latching the grab
at the arm instead of at the press, which would forgive the slop by making the
pill trail the hand for the rest of the drag. Rejected: deleting the cancel ring,
which would make a refused drag silently do nothing.

## Consequences

An eligible press can arm from movement without waiting for the hold, and the
hold still works for a hand that lands and stays put. Crossing 8px on an eligible
press arms a drag rather than cancelling it, provided that crossing is observed
and the drag offer remains available.

GTK arms from motion events; macOS handles `mouseDragged:` and Windows handles
held `WM_MOUSEMOVE`, using the delivered event position so an observed
out-and-back crossing is not lost to a later pointer sample. Frame polling also
serves as a backstop. The platform source paths use the same threshold, but the
short motion-and-release sequence has not yet been verified on native AppKit or
Win32. If the system does not deliver a crossing event before release, the release
slop guard can refuse a click without starting a drag.

`docs/visual-verification/pill-scenarios/drag-without-hold.json` is the clip for
this decision, and it is the one to record after touching the way into a drag.
