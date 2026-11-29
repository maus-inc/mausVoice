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
`odometer.settleMs` (1400 ms) for the data to stop moving, then roll each changed
digit with a per-wheel duration of `odometer.rollSeconds` (0.62 s) plus
`odometer.stepSeconds` (0.075 s) per extra step, capped at `maxRollSeconds`
(1.45 s), and `odometerRollEase` (0.45, 0, 0.1, 1). The changed digits cascade
right to left at `odometer.staggerSeconds` (0.07 s) each, so the units lead and
the higher places follow. Commit the new value after `odometer.commitBufferMs`
(120 ms). `from === to` renders plain text, so a first visit and an unchanged
return do not animate. Reduced motion skips the settle and the roll.

The snapshot is display state, not a preference, so it survives route unmounts but
not a restart. A roll interrupted by unmount does not commit, so the next visit
replays the transition instead of silently accepting a value nobody saw.

## Consequences

The roll is predictable and the snapshot always matches what was on screen. Any
refresh source (mount, a mutation event, a future focus refresh) gets the same
treatment without knowing about the animation. The trade-off is a deliberate
settle before a changed value appears, which the issue asks for. A metric that
arrives from null or leaves to null swaps instantly, because a wheel has no glyph
to travel between.

## Correction (2026-11-29)

The first recording switched preview scenarios to change the totals. That reset
the store, which nulls `home.metricSnapshot`, so the hook treated the new value as
a first visit and the clip showed a snap, not a roll. The preview now has a
`simulateDictation` control that inserts a recording in place and leaves the
snapshot alone, and the storyboard uses it. The wheel also moved every changed
digit for the same 0.55 s regardless of distance and staggered left to right, so a
7-step digit blurred past while a 1-step digit crawled and the cascade read as a
text reveal. It now keeps a steady speed per step, leads with the least significant
changed digit, and uses the travel ease above. The recording was re-taken from the
simulated desktop and its frames inspected before it was attached.
