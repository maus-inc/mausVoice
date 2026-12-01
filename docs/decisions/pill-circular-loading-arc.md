# The native pill gets a circular arc as an opt-in loading indicator beside the stage text

Date: 2026-11-30
Status: accepted

## Context

While the pill is in `Phase::Loading`, the only loading indicator is a 2 px track with a
sweeping bar and a feathered scrim behind the stage text (`Verbatim`). Issue #412 asks for a
second, quieter presentation, `Circular`, selectable under Appearance Settings, Pill. The
expanded pill is about 120 x 32 logical px, and the indicator must not sit behind the text.

Evidence read before choosing the shape and speed:

- Ding and Kyung, Journal of Consumer Research 53(1), 2026, doi 10.1093/jcr/ucaf037. The
  paper reports a convex effect of rotation speed. Moderate speeds (2,000 to 2,500 ms per
  rotation) gave the shortest perceived wait, against static, slow (over 10,000 ms) and fast
  (400 to 500 ms) animations. The moderate and fast difference was small (partial eta squared
  0.007). The 2,000 ms benchmark in #412 sits at the lower edge of the moderate band, so it is
  a starting point, not a measured optimum for a 16 px arc.
- Luo, Guo, Wang, Zhao and Lou, Frontiers in Psychology 17, 2026, doi
  10.3389/fpsyg.2026.1977311. No significant difference between bar and circle indicators on
  time perception. Circular contours gave shorter duration estimates and higher emotion
  ratings than square contours. Progressive transparency increased perceived speed over a
  static colour. These were fixed contours, not a rotating arc, so they support the trailing
  falloff as a hypothesis only.
- Pibernik, Dolić, Mandić and Kovač, Applied Sciences 13(2), 2023, doi 10.3390/app13020865.
  In an eye-tracking comparison of eight prototypes, the repetitive circular indicator drew
  the most fixations. Subjective duration tracked semantic novelty, not fixation count.
  Generic indicators are cheaper to render. This supports a neutral, cheap arc.
- Apple Human Interface Guidelines, Progress indicators. An indeterminate indicator signals
  that work is happening. Apple advises keeping indicators moving, because a stationary one
  reads as a stalled process, and advises against switching styles during one operation.
- Li, Shi and Chai, International Journal of Human-Computer Interaction 42(12), 2026, doi
  10.1080/10447318.2025.2573834. A systematic review of 38 articles on loading indicators.
  Only its abstract was readable here, so no effect from the review is claimed.
- Oshima, Komatsu, Yamanaka and Hayashi, International Journal of Human-Computer Interaction
  41(23), 2025, doi 10.1080/10447318.2025.2492806. Four controlled experiments found slower
  throbbers were judged shorter. Three in-vivo experiments on live sites found slower
  throbbers judged longer. Laboratory speed findings therefore do not transfer to the pill
  without measurement in the app.
- Nielsen Norman Group, Progress Indicators. As summarised in
  `engineering/interaction-loading-research.md` (added to the base by #406), NN/g suggests a
  spinner for waits of about 2 to 10 seconds, and a determinate indicator for longer waits.
  The pill has no honest progress value, so the arc is an indeterminate indicator for a
  transcription of unknown length. This supports a spinner-type shape for this wait.
- Wang, Si, Ali and Feng, Journal of Theoretical and Applied Electronic Commerce Research
  20(4), 2025, doi 10.3390/jtaer20040306. Dynamic loading animations shortened perceived
  waits compared with static spinners across four online experiments. This supports having
  motion at all, not any particular shape.

## Decision

Add `Circular` next to `Verbatim`. `Verbatim` stays the default and the fallback for
existing users and for invalid stored values.

The circular indicator is a thin track at low opacity, one brighter arc whose trailing end
fades out, and a 2,000 ms clockwise revolution as a starting benchmark. The arc sits in its
own slot beside the stage text. The text is centred in the space that remains and is never
animated. All three renderers draw it through the shared `RingPainter` primitive, so one
geometry function serves them.

The stage label is placed in one shared function, `rust_pill_shared::stage_label::place`, for both
the verbatim bar and the arc. It trims the text to its slot, centres it, and sets its opacity.
Each renderer supplies only its font measurement and its paint call, so the three platforms
cannot disagree on where the text goes.

Rejected alternatives:

- Conventional spinner. A uniform ring with no falloff is the conventional baseline. The arc
  keeps a neutral shape and adds one feature, the trailing falloff, that the Luo et al.
  results make worth testing. This change does not show that the falloff helps.
- Sequential dots. None of the sources read here measured a dot cadence against a circular
  arc. Dots add a second animated element and a stepping rhythm, and #412 scopes the change
  to one indicator.
- Progress fill or percentage ring. Excluded by #412, and the pill has no honest progress
  value to show.

Reduced motion (the OS setting, which the app reads and does not override) freezes the arc at a fixed angle and keeps the
track. The arc stays visible because a stationary indicator alone reads as stalled, the risk
Apple's guidance describes. The stage text and the loading phase carry the status in that
state.

## Consequences

- A user who selects `Circular` gets a quieter indicator. Nothing in this decision claims a
  reduction in perceived waiting time. Measuring that in the app is a separate step, and no
  change should state that the arc is faster to wait through.
- The three renderers share one geometry helper, so a drift between platforms becomes a test
  failure rather than a visual difference.
- The reduced-motion frame is a static arc. It can look like progress, so the stage text is
  the disambiguator. Revisit this if users report confusion.
- Renderer drawing still needs a check on each platform. Linux runs here. macOS and Windows
  code is compiled only through cross targets, so on-device behaviour is unverified until
  the CI jobs and a manual check run.

## Amendment (2026-11-30): a third option, `Circular only`

A reviewer of #412 asked for the arc alone, centred in the pill with no stage text. This
is added as a third option, `Circular only` (wire value `circular-only`), placed after
`Circular`. It does not replace `Circular`, so the layout accepted above stays available.

In `Circular only` the arc uses the same geometry, timing, alphas and reduced-motion frame as
`Circular`. The stage text is not drawn, and the arc is centred by the layout that already
handles a pill without text. The renderers pick what to draw with
`LoadingIndicatorStyle::presentation_for()`, which reads the same table
as `presentation()`. The stage text is suppressed when `presentation()` reports
`stage_text` off.

Consequences, which the Appearance control describes to the user:

- While loading in this mode the pill does not show what the app is doing, for example
  "Finalizing audio". The arc is the only status signal. Users who need the stage text should
  choose `Circular`.
- Under reduced motion the frozen arc has no text beside it. It is the state the earlier
  consequence warned about, now with nothing to disambiguate it. Revisit with user reports.
- No source read for this decision measured a centred, text-free arc. The amendment makes no
  claim that it shortens perceived waits or reads as faster than `Circular`.

## Amendment (2026-11-30): `Text only` and `Moving line`

The Appearance control now offers five presentations of the loading state, each with a looping placeholder beside its option. The two new options are added after `Circular only`:

- `Text only` (wire value `text-only`) draws the stage text alone. The sweeping line and the arc are not drawn.
- `Moving line` (wire value `line-only`) draws the sweeping line alone. The stage text is not drawn. The wire value is unchanged, so stored preferences need no migration.

`LoadingIndicatorStyle::presentation()` in `rust_pill_shared` is the single place that says which parts a style draws. The three renderers gate the bar, the arc, the stage text, and the feathered scrim on it, so they cannot drift apart. `Text only` and `Moving line` never reach the arc path.

Consequences:

- `Moving line` shows no status text while loading. Like `Circular only`, the line alone does not say what the app is doing, so the control's description says so.
- `Text only` has no moving element. The stage text changes as the transcription moves from Transcribing to Polishing to Inserting, and that change is the progress signal. The placeholder shows this switching in a loop. Under reduced motion the stage text still shows the current state.
- `Text only` with no stage label falls back to the sweeping line, so the pill is never blank. `presentation_for()` applies that rule. The label is cleared once the chat draft is saved, so without the fallback an agent run would show an empty pill.
- The placeholders are captured from the GTK pill with the background removed, as animated WebP at 30 fps with alpha, and a static poster for reduced motion. macOS and Windows draw the same presentations from the shared table, but their placeholders are the GTK captures, so they are not an on-device capture of those platforms.
