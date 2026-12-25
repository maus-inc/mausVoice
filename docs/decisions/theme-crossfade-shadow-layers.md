# Shadows and the logo halo crossfade through layer colour variables

Date: 2026-12-24. Issue #535, follow-up to the #304 crossfade.

## Problem

A per-frame measurement of the theme change found four surfaces settling long
before the palette. The page background settled around frame 49 of 70. The card
and title bar shadows settled at frame 10 with 8 distinct values, and the logo
halo at frame 2 with 2. Those three are the places a person sees as "too fast"
while everything else fades.

The cause was that shadows and the halo were literals chosen by scheme, animated
by a per-element `transition` on their own 160 to 200 ms ease-out clock. The
palette variables fade on a 200 ms ease-in-out clock, so the literals finished
roughly 40 percent early and on a different curve.

## What did not work

Registering a shadow as one animatable custom property. `syntax: "<shadow>"` is
not a valid custom property registration syntax: `CSS.registerProperty` throws
"The syntax provided is not a valid custom property syntax", and the matching
`@property` rules are dropped silently. Chromium 141 in the preview reported 38
registered properties with none of the shadow ones, which is why the first
attempt changed nothing measurable.

## What works

A shadow keeps identical geometry in both schemes and differs only by colour, so
the geometry stays literal and each layer's colour becomes its own registered
`<color>`. `styles/shadows.ts` derives both from the recipe with
`parseShadowLayers`, so the token a component paints and the variables it reads
cannot drift. The halo is painted in both schemes from two registered colours,
transparent in light, so it fades in instead of appearing on the frame dark
lands.

## Evidence

Measured on the built preview at `127.0.0.1:4173`, 70 frames over the change,
settle frame per property:

| Property | Before | After |
|---|---:|---:|
| Page palette reference | f49 | f45 |
| Card `box-shadow` | f10, 8 values | f51, 39 values |
| Title bar `box-shadow` | f10, 8 values | f51, 37 values |
| Logo `filter` | f2, 2 values | f44, 39 values |

Shadows settle six frames after the palette reference, about 17 ms in
production, because the per-element `transition: box-shadow` retargets the
animating variable each frame. That is inside one 60 Hz frame and was left in
place rather than removed, because removing it would also remove the hover
transition on the same property.

## Reuse

- Measure the property, not the screen. A still cannot show a 200 ms curve.
- Check that a registration actually took before trusting a variable to animate.
  Count the `@property` rules that survived parsing.
- `vite preview` serves a built bundle. A source edit is invisible to it until
  `pnpm --filter desktop build:preview` runs, and a measurement against a stale
  bundle reports the old behaviour with full confidence.
