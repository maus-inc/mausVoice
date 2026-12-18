# RollingNumber · Home metric odometer (`rolling-number`)

- Status: **reused**. The real component and the real motion tokens.
- Source of truth: `apps/desktop/src/components/common/RollingNumber.tsx`, `apps/desktop/src/styles/motion.ts` (odometer, odometerRoll, odometerRollEase, odometerWheelSpring), `apps/desktop/src/styles/a11y.ts` (visuallyHidden).
- Used in: `apps/desktop/src/components/home/HomeAnalyticsGrid.tsx` for Day streak, Words this month, Words total, and Average dictation speed.

## Purpose

Show a Home metric that changed while the dashboard was out of sight, then roll
each changed digit position to the new value in the direction it moved. The
previous value stays on screen until the change settles, so a brief refresh
does not flash intermediate numbers.

## Visual tokens

- `settleMs` 1400ms: quiet window before a changed metric starts rolling.
- `rollSeconds` 0.62s: a one-step wheel's travel.
- `stepSeconds` 0.075s: extra travel for each further step, so the wheel keeps a steady speed.
- `maxRollSeconds` 1.45s: the longest a single wheel may take.
- `staggerSeconds` 0.07s: right-to-left start offset, so the least significant changed digit leads.
- `commitBufferMs` 180ms: slack between the last wheel landing and the snapshot commit, so the spring settles first.
- Digit width `1ch`: wheel viewport, matched to the tabular-nums digit advance.
- Wheel height `1em`: one digit row; the strip is a column of these.

The component inherits the surrounding type. Home uses Typography h5 with
`fontVariantNumeric: tabular-nums`, so every digit has the same advance.

## Motion

The wheel lands on `odometerWheelSpring`, a spring with `bounce` 0.22 and
`visualDuration` set to the wheel's time, so it accelerates, spins, and settles
into its detent with a small bounce instead of an abrupt stop. The outer width
still uses `odometerRollEase` (0.45, 0, 0.1, 1). A wheel
whose value moves several steps takes longer than a one-step wheel, so a 7-step
tens digit does not blur past while a 1-step hundreds digit crawls. Only digits
whose glyph changed animate, and the changed digits cascade right to left: the
units lead and the higher places follow. Separators never rotate; they ride with
the digit on their left and enter or leave with it when a leading digit changes,
so a thousands separator is never dropped in place. Each wheel renders only the
glyphs between the old and new value, in travel order, so 9 to 0 keeps moving
upward instead of snapping back. Reduced motion renders the settled value with no
wheels.

## States

static / rolling up / rolling down / entering / leaving / placeholder when the
metric is unavailable.

## Accessibility

The visible wheels are `aria-hidden`. The settled formatted value is rendered
once in a visually hidden span, so a screen reader hears the final value and
never an intermediate one. There is no live region.

## Live-spec mapping

Persist motion values in `apps/desktop/src/styles/motion.ts` (odometer, odometerRoll,
odometerRollEase, odometerWheelSpring) and the
strip logic in `RollingNumber.tsx`. The Home snapshot and settle timing live in
`apps/desktop/src/components/home/useHomeMetricDisplay.ts` and `apps/desktop/src/state/home.state.ts`.
