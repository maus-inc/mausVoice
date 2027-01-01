# The pill's waveform meter is bounded by the room a stroke has, not by the pill's height

Date: 2026-12-28
Status: accepted

## Context

The level meter is the pill's main signal that it is hearing you. Each of the
three backends drew it from its own copy of the band table, and all three sized
the amplitude the same way: `pill_h * 0.75 * factor`, where `factor` runs to
1.3. At a full level that is a peak two and a half pill heights from the
baseline, and the capsule clipped everything past its own edge.

What survived the clip was the steep part of each sine wave. On a 120 by 32
pixel recording pill it drew as two near vertical strokes crossing in the
middle, which reads as a scribble rather than as a level. The same formula
shipped in TypeScript as `AudioWaveform`, behind an SVG `viewBox`, so the mic
check in onboarding clipped in exactly the same way.

The copies had also drifted in a way nothing caught: macOS inset the wave from
the end caps, GTK and Windows ran it edge to edge, so two platforms had their
crests cut square by the rounded end.

## Decision

One sampler, `rust_pill_shared::wave`, owns the meter's geometry for all three
backends, and `AudioWaveform` takes the same bound through `waveAmplitude`.

- The amplitude is a fraction of the room a stroke actually has, `(pill_h -
  STROKE_WIDTH) / 2 - PEAK_CLEARANCE`, times `PEAK_FILL`, rather than a fraction
  of the pill's height. A crest cannot reach the outline at any level or any
  pill size, because the bound is derived from the space that exists.
- The level keeps its dynamics as a fraction of that room, so a loud take still
  fills most of the meter and a quiet one still reads quiet. The 0.03 to 1.3
  factor range is normalised against its own maximum.
- Both ends are inset by a quarter of the pill height. That is where the end cap
  still has three quarters of its half height, so the first and last crests sit
  inside the cap's curve instead of being cut by it. Inset and amplitude both
  scale with the height, so the clearance holds at every pill size.
- A one pixel floor keeps the stroke visible at silence, so silence reads as a
  flat line rather than an empty pill.

The sampler yields points rather than a path, so each renderer walks them with
the primitives it already had and a frame allocates nothing.

## Consequences

- `the_crests_clear_the_end_caps_at_a_full_level` and
  `a_full_level_never_puts_a_stroke_outside_the_capsule` prove the bound
  arithmetically at 6, 12, 32 and 48 pixels.
- `scripts/ci/pr28-contracts.test.mjs` fails if a backend regrows a local
  sampler or its own sine loop, so the drift that produced this cannot return
  quietly.
- The peak is now visibly lower than the pill's edge, which is the point: the
  meter reads as a filled shape inside a capsule rather than as a clipped
  waveform.
- `MIN_AMPLITUDE` and `MAX_AMPLITUDE` stay in `rust_pill_shared::metrics` and are
  consumed only by the sampler, so a backend that reads them directly is a
  signal that geometry has leaked out of its owner again.
