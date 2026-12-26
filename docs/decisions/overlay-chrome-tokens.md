# Overlay chrome reads the palette, and the palette survives WebKitGTK

Date: 2026-12-05
Status: accepted

## Context

Two of the audit's findings had the same root cause: a surface painted a colour
the design system never owned, so it was correct in one scheme and wrong in the
other, or it had never been checked in either.

- The slider thumb was filled `#FFFFFF` and its accent was `primary.main`. In
  light, white on cream paper is a dot with no edge; in dark, `primary.main`
  resolves to white, so the accent and the thumb were the same colour and the
  filled portion of the track vanished.
- The value bubble was MUI's stock `#757575` grey in both schemes. It is opaque,
  and it sits directly over the helper text, so dragging a slider covered the
  sentence explaining what the slider does.
- `MuiTooltip` had never been overridden. Every tooltip in the app was Material's
  `rgba(97, 97, 97, 0.92)` with white text, a grey chip of foreign chrome on cream
  paper or on onyx.
- The slider's halo used `color-mix()`. WebKitGTK, the engine the Linux build
  links against, rejects `color-mix()` inside `box-shadow` and drops the whole
  declaration, so hover, drag and focus rings were absent on Linux only. The bug
  was invisible on macOS and on any Chromium test run.

## Decision

Overlay surfaces take their colours from the palette, including the two new
tokens this work adds: `chromeRgb`, the accent's own `r, g, b` channels, and the
hover, active and focus washes derived from it.

`chromeRgb` is a scalar string rather than an object of alphas because MUI's
CSS-variable mode publishes a scalar as a variable and leaves an object behind. A
single channel token means one declaration, `rgba(var(--app-palette-chromeRgb),
0.16)`, resolves per active scheme, so the halo flips with the theme without a
second table. It also means the wash is written in a syntax every supported engine
parses; the alpha values live in `HALO_ALPHA` inside `ElasticSlider`, and the
reasoning about which engine drops which function is recorded there rather than
spread across callers.

Tooltips and slider value bubbles both wear the app's inverted ink chip: body
`text.primary`, contents `background.paper`, arrow matched to the body so the
pointer reads as part of the shape. This is the same pair the onboarding and
hotkey tooltips already used, so the product now has one tooltip appearance
instead of three.

## Consequences

The value bubble stays off under a slider that already prints its value beside
its name. The audit's finding was that the bubble covered the sentence explaining
the slider; a themed bubble is still opaque, so recolouring it fixed the palette
but not the occlusion. `SettingSlider` therefore reads the number in the title row,
where it follows the drag and cannot cover anything, and leaves
`valueLabelDisplay` available to a caller with no readout of its own.

A surface is now correct in both schemes by construction: there is no literal to
invert, only tokens that flip together. The cost is that the value bubble and the
tooltip are visually identical, so a bubble drawn over text needs its own spacing
rather than relying on colour to separate it, which is why the slider's bubble
keeps MUI's offset and gains no outline.

The `color-mix()` prohibition is easy to reintroduce because it works everywhere
except the platform the product ships on. `ElasticSlider.test.ts` asserts that
every halo value starts with `rgba(` and contains no `color-mix`, and
`theme-overlay-surfaces.test.ts` asserts the tooltip is not the stock grey, so a
reintroduction fails a unit test rather than a Linux screenshot nobody takes.
