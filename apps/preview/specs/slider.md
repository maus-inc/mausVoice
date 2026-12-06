# ElasticSlider (`slider`)

- Status: **reused** — real component from `apps/desktop/src/components/common/ElasticSlider.tsx`.
- Source of truth: `apps/desktop/src/components/common/ElasticSlider.tsx`.
- Used in: `apps/desktop/src/components/settings/AppKeybindingsDialog.tsx`, `apps/desktop/src/components/settings/AudioDialog.tsx`.

## Purpose

Accent-filled slider with a blooming thumb and 1:1 drag tracking (local drag value; `onCommit` on release/keyboard).

## Visual tokens

Rail/track 4px radius 99 (rail level3, track chrome accent, no border) → 6px on container hover (160ms easeOut), suppressed while disabled. Thumb 16px, filled with `level1` (never a literal white), 2px chrome ring, shadow from `sliderThumb` in `styles/shadows.ts`; hover scale 1.15 + 6px halo; drag scale 1.25 + 8px halo; focus-visible 3px halo. Halos are `rgba()` over the `chromeRgb` channel token because WebKitGTK drops `color-mix()` inside `box-shadow`. Thumb transforms must re-compose `translate(-50%,-50%)` (THUMB_CENTER_TRANSFORM). Disabled: rail 0.7, track 0.45, thumb inert with no halo, cursor not-allowed.

## Motion

Thumb transform/shadow 160ms easeOut; container `whileTap: scale 1.015` spring {500, 30} — static plain div under reduced motion.

## States

default / hover / drag / keyboard / focus-visible / disabled (MUI) / value-label auto.

## Accessibility

MUI Slider semantics on the inner range input: named by `aria-labelledby` (the visible heading) or `aria-label`, described by `aria-describedby`, arrow-key support, value text via valueLabelFormat. `onCommit` (not `onChange`) persists. When a readout is printed beside the name, the floating value bubble is off so it cannot cover the helper text.

## Live-spec mapping

Patch-only (sx builder in the component). Persist: edit `ElasticSlider.tsx` → the two settings dialogs.
