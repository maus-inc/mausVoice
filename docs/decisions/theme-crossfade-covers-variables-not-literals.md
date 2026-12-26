# The theme crossfade covers variables, not literals

Date: 2026-12-24
Status: accepted
Issue: #535, follow-up to #304

## Context

Issue #535 reports that theme switching still feels abrupt even after the
crossfade from #304. The crossfade animates registered custom properties on
`html`, so only paint that reads one of those properties fades. Anything painted
from a literal value or from a per-scheme React branch swaps in one frame.

A probe over the running preview counted the elements whose computed paint
changed between consecutive animation frames during a Light to Dark change. It
attributed each one to a React component with `__reactFiber$`.

Measured on the dashboard, 1100x704, Chromium, preview build:

- Before: 476 elements snapped. 369 were daily-activity heatmap cells painted
  from `activityHeatmap.light` / `.dark`, and 76 were waveform bars painted from
  `ink()`. The rest were the title bar, the nav rail, and two native buttons.
- After: 4 elements snap, all four `box-shadow` on the analytics cards.

## Decision

1. Paint that changes with the scheme reads a registered variable, never a
   literal chosen by a React branch. `activityHeatmapVariables` and
   `paletteMixVar` in `apps/desktop/src/styles/palette.ts` are the shared forms.
   `inkVar(alpha)` is `paletteMixVar("--app-palette-text-primary", alpha)`.
2. A native `button` with no explicit colour takes the OS `buttontext` system
   colour, which flips in one frame and cannot transition. `theme.ts` sets
   `button { color: inherit }` so those controls take the themed ink.
3. MUI's `mainChannel` triplets are not colours and cannot be registered.
   Use `paletteMixVar` over the colour variable instead.
4. ~~The four remaining card shadows stay.~~ Superseded on 2026-12-24 by
   `docs/decisions/theme-crossfade-shadow-layers.md`. The reasoning above holds
   only while a shadow is a single literal. Each layer's colour is now its own
   registered property and the geometry is shared across schemes, so the recipe
   can stay distinct per scheme and still fade. The measurements in this record
   are kept as the evidence that the earlier state snapped.

## Not fixed: metal-fx measuring during the fade

`metal-fx` calls `getBoundingClientRect` on its canvas every frame while the
scheme changes, which forces a style recalculation over the whole document. On
the same dashboard that is 19 to 20 calls per change, and it is the largest
single cost in a CPU profile of the change (256 ms of samples against 42 ms for
the MUI style work).

`pauseShared()` does not stop it. Calling `pauseShared()` from the page right
after the choice, and comparing against the same change with no call, gave 19
against 19 and 20 against 20 measures. The measuring loop is not the shared loop
that `pauseShared` stops, so there is no public lever for it. Removing the cost
needs a patch to the dependency, which is a decision for a human.

## Evidence

- Snap probe: per-element computed-style diff across animation frames, with
  React component attribution. Preconditions checked before sampling: at least
  300 `[data-testid="activity-day"]` cells present and `--app-heat-0` resolved.
  An earlier run without those checks reported 4 snapping roots because the
  heatmap had not loaded, which is why the preconditions are part of the probe.
- Frame pacing, Light to Dark: worst frame gap 133 ms before, 100 ms after.
  Dark to Light: 100 ms before, 83 ms after.
- Fade trace: `--app-palette-level0` and `--app-heat-0` interpolate together
  across frames 4875 to 5040 ms, so the heat ramp fades with the surface.
