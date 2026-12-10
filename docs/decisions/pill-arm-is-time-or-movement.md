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

The cancel ring stays for a press that cannot become a drag because the pill is
typing, reviewing a transcript or talking to the assistant. Movement there clears
the hold, flashes the ring and keeps the release from reading as a click on the
body.

The refusal is not limited to the movement path. The frame tick can find the pill
undraggable while the hand is still -- a review arriving under it is the case that
produces this -- and that branch has to refuse the same way: drop the hold, mark
the gesture cancelled so the release does not click, and (on GTK, which has one)
flash the ring. Both paths call one helper so the ring and the release decision
cannot be set by one and not the other.

Rejected: keeping movement as a cancel, which is the rule that removed the
gesture. Rejected: arming only on movement after the 0.12s hold delay, an
arbitrary second threshold with no reading behind it. Rejected: latching the grab
at the arm instead of at the press, which would forgive the slop by making the
pill trail the hand for the rest of the drag. Rejected: deleting the cancel ring,
which would make a refused drag silently do nothing.

## Consequences

Press and push works at any speed, and the hold still works for a hand that lands
and stays put. A click whose tremor crosses 8px drags instead of doing nothing,
which is the reading of the same threshold everywhere else.

The guarantee has one limit on macOS and Windows, where the crossing is only
noticed by the frame tick: a push that crosses the threshold *and* releases
between two ticks is never armed, so it is neither a drag nor a click -- the
release guard sees an unarmed press that travelled and refuses it. GTK does not
have the gap, because it arms on the motion event itself.

macOS and Windows poll the pointer in their frame tick, so their arm lands within
a frame of the crossing rather than on the event; GTK arms on the motion event.
The three agree on the threshold and on what arming does.

`docs/visual-verification/pill-scenarios/drag-without-hold.json` is the clip for
this decision, and it is the one to record after touching the way into a drag.
