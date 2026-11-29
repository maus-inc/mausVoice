# Home metrics settle before they roll, and the snapshot lives in the session store

Date: 2026-11-29
Status: accepted

## Context

Issue #392 asks for an odometer on the Home analytics. A Home mount refetches the
user record and activity. If a number changed while the dashboard was out of
sight, an immediate swap would replace the old value before anyone read it, and a
roll that started from zero would replay on every visit.

## Decision

Keep the last presented values in `home.metricSnapshot` in the global Zustand
store, outside the persisted `local` slice. On mount, render the snapshot, wait
`odometer.settleMs` (800 ms) for the data to stop moving, then roll each changed
digit with `odometerRoll` (0.55 s, `easeOutQuint`, no spring) and commit the new
value after `odometer.commitBufferMs` (80 ms). `from === to` renders plain text, so
a first visit and an unchanged return do not animate. Reduced motion skips the
settle and the roll.

The snapshot is display state, not a preference, so it survives route unmounts but
not a restart. A roll interrupted by unmount does not commit, so the next visit
replays the transition instead of silently accepting a value nobody saw.

## Consequences

The roll is predictable and the snapshot always matches what was on screen. Any
refresh source (mount, a mutation event, a future focus refresh) gets the same
treatment without knowing about the animation. The trade-off is a short delay
before a changed value appears, which the issue asks for. A metric that arrives
from null or leaves to null swaps instantly, because a wheel has no glyph to
travel between.
