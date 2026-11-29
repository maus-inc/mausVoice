# RollingNumber · Home metric odometer (`rolling-number`)

- Status: **reused**. The real component and the real motion tokens.
- Source of truth: `apps/desktop/src/components/common/RollingNumber.tsx`, `apps/desktop/src/styles/motion.ts` (odometer, odometerRoll), `apps/desktop/src/styles/a11y.ts` (visuallyHidden).
- Used in: `apps/desktop/src/components/home/HomeAnalyticsGrid.tsx` for Day streak, Words this month, Words total, and Average dictation speed.

## Purpose

Show a Home metric that changed while the dashboard was out of sight, then roll
each changed digit position to the new value in the direction it moved. The
previous value stays on screen until the change settles, so a brief refresh
does not flash intermediate numbers.

## Visual tokens

- `settleMs` 800ms: quiet window before a changed metric starts rolling.
- `rollSeconds` 0.55s: one wheel's travel.
- `staggerSeconds` 0.04s: left-to-right start offset between changed digits.
- `commitBufferMs` 80ms: slack between the last wheel landing and the snapshot commit.
- Digit width `1ch`: wheel viewport, matched to the tabular-nums digit advance.
- Wheel height `1em`: one digit row; the strip is a column of these.

The component inherits the surrounding type. Home uses Typography h5 with
`fontVariantNumeric: tabular-nums`, so every digit has the same advance.

## Motion

The roll is a tween with `easeOutQuint`, never a spring, because an odometer
never bounces and the settle time has to be predictable. Only digits whose glyph
changed animate. Separators never rotate; they ride with the digit on their
left and enter or leave with it when a leading digit changes, so a thousands
separator is never dropped in place. Each wheel renders only the glyphs between
the old and new value, in travel order, so 9 to 0 keeps moving upward instead of
snapping back. Reduced motion renders the settled value with no wheels.

## States

static / rolling up / rolling down / entering / leaving / placeholder when the
metric is unavailable.

## Accessibility

The visible wheels are `aria-hidden`. The settled formatted value is rendered
once in a visually hidden span, so a screen reader hears the final value and
never an intermediate one. There is no live region.

## Live-spec mapping

Persist motion values in `apps/desktop/src/styles/motion.ts` (odometer, odometerRoll) and the
strip logic in `RollingNumber.tsx`. The Home snapshot and settle timing live in
`apps/desktop/src/components/home/useHomeMetricDisplay.ts` and `apps/desktop/src/state/home.state.ts`.
