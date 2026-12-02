# A press becomes a drag on movement or on the hold, and the cancel ring is only for a refused drag

Date: 2026-12-01
Status: accepted

## Context

The pill arms a drag from a press on its body. The shipped rule armed it only
after `LONG_PRESS_DURATION`, 0.45s, and cleared the hold if the pointer travelled
more than 8px before that: `cancel_long_press_if_moved` on GTK,
`tick_long_press` on macOS and Windows. The intent was that a click stays a
click.

What it produced was a gesture that does not exist. A hand that lands on the pill
and pushes it, the way anyone moves an overlay, crosses 8px in the first two or
three frames after the press, so the hold was cleared, `drag_cancelled` was set,
the cancel ring flashed and the pill stayed exactly where it was while the
pointer crossed the screen. Recorded on the pill harness with `pressHoldMs: 0`,
that is 332 frames of the pill at the bottom centre under a red ring. The one
gesture the pill is for did not work unless the hand held still first.

The pattern the old rule copies is touch long press, where movement before the
timer means a scroll or a pan and cancelling is right because the finger is
asking for the other gesture. Nothing competes with the press here. The body is
the drag handle; the hold was added to make the grab forgiving, not to gate it.

## Decision

A press becomes a drag two ways, whichever comes first: the pointer crosses
`DRAG_SLOP`, 8px, which is the threshold GTK itself uses to tell a click from its
own drags, or the hold reaches `LONG_PRESS_DURATION`. Both call one `arm_drag` per
crate, so the flags, the save-guard latch and the ring pulse cannot be set by one
path and not the other. The slop lives once, in `rust_pill_shared` as
`DRAG_SLOP` and `moved_past_drag_slop`, rather than as three open-coded distance
tests.

The cancel ring stays, for the one gesture that deserves it: a press that cannot
become a drag because the pill is typing, reviewing a transcript or talking to
the assistant. Movement there clears the hold, flashes the ring and keeps the
release from reading as a click on the body.

Rejected:

- Keeping movement as a cancel, which is the rule that removed the gesture.
- Arming only on movement after the 0.12s hold delay, which is an arbitrary
  second threshold with no reading behind it.
- Latching the grab at the arm instead of at the press, which would forgive the
  slop by making the pill trail the hand by up to 8px for the rest of the drag.
  The window catches up to the pointer instead, by at most one frame of travel.
- Deleting the cancel ring, which would make a refused drag silently do nothing.

## Consequences

Press and push works, at any speed, and the hold still works for a hand that
lands and stays put. A click whose tremor crosses 8px drags instead of doing
nothing, which is the standard reading of the same threshold everywhere else.

macOS and Windows poll the pointer in their frame tick, so their arm lands within
a frame of the crossing rather than on the event itself; GTK arms on the motion
event. The three agree on the threshold and on what arming does, which is what the
recording and the contracts check.

`docs/visual-verification/pill-scenarios/drag-without-hold.json` is the clip for
this decision, and it is the one to record after touching the way into a drag.
