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
(1.45 s). The wheel lands on `odometerWheelSpring` (a spring with `bounce` 0.22
and `visualDuration` set to the wheel's time). The changed digits cascade right to
left at `odometer.staggerSeconds` (0.07 s) each, so the units lead and the higher
places follow. Commit the new value after `odometer.commitBufferMs` (180 ms), once
the spring has settled. `from === to` renders plain text, so a first visit and an unchanged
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
changed digit, and lands on the spring above. The recording was re-taken from the
simulated desktop and its frames inspected before it was attached.

## Correction (2026-11-29, second)

The clip showed a layout shift at the commit. The wheel is a `1em` inline-flex
box, but the static digit was a plain inline span that took the parent's
line-height and baseline, so the slot changed height and baseline the moment the
roll committed and the digits jumped vertically. The static digit and the
separator now use the same `digitBox` and `separatorBox` as the wheel, so the
committed state occupies the identical box. The wheel also now lands on a short
spring with a small bounce instead of an abrupt tween stop, and the commit buffer
grew to 180 ms so the snapshot lands after the spring settles. Frames around the
commit were compared before and after the change.

## Correction (2026-12-23, third)

Issue #531 reworked the wheel visuals against the Bencho Time Scrubber
digit. The settle, snapshot and commit lifecycle above is unchanged; the
wheel rendering is not. Each digit now rolls through the reference window:
a 1.5em column with a -0.25em vertical margin and a mask that fades the top
and bottom 30% instead of clipping neighbours at a 1em edge. Travel runs on
`odometerWheelEase` (cubic-bezier 0.24, 1.34, 0.38, 1) for 220ms on a
one-step wheel plus 60ms per extra step, and the strip carries the
reference 2px blur envelope across the same travel time while it rolls.
`odometerWheelSpring` is gone.

The second correction aligned the static digit inside a rolling render, but
the commit still swapped the whole number from segmented wheels to a plain
text span, which compressed the run (86.53px rolling against 84.13px
settled on the simulated desktop) and shifted its baseline. Settled digits
now render in the same window boxes as rolling ones, so the commit changes
no geometry at all: for a roll that keeps the same digit count, the measured
rects are identical before, during and after the roll. Entering and leaving
groups necessarily change the total width while they grow or shrink, but
they animate from their measured widths and land on their exact resting
widths, with no guessed 1ch target. The Bencho digit
geometry is adapted under its MIT licence, with the notice kept in
`RollingNumber.tsx`.
