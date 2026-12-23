# Pill stage labels hold a readable minimum before a different one replaces them

Date: 2026-12-22
Status: accepted

## Context

A user reported that after a local dictation only "Finalizing transcription" appeared on
the pill, and asked whether the polishing and inserting stages had been removed. Tracing
every dispatch site found none of them missing. `apps/desktop/src/components/root/DictationSideEffects.tsx`
sends `Starting` at :4291, `Connecting` at :4581, `Finalizing audio` at :3862 and
`Transcribing` at :3408. `apps/desktop/src/strategies/dictation.strategy.ts` sends
`Polishing` through `sendStageLabel` on `onPolishStart`, and
`apps/desktop/src/utils/output-routing.utils.ts` sends `Reviewing` at :101 and `Inserting`
at :285.

The channel had no pacing. `sendPillStageText` wrote every label straight to the pill, and
`packages/rust_pill_shared/src/indicator.rs` paints the last `stage_text` it holds. A step
that finishes in a few milliseconds is therefore overwritten before a frame draws it. On a
local take the transcription, the polish and the insert all land inside the same frame
budget, so the one label a person could read was the longest step, which on the reporting
machine was the finalize.

## Decision

`apps/desktop/src/utils/pill-stage-sequence.ts` paces the channel. Each label stays up for
`STAGE_MIN_VISIBLE_MS` (450 ms) before a different label may replace it. A burst collapses
to the newest label instead of queueing, so a slow step never leaves a backlog to play out
afterwards.

450 ms is two bounds read together. It sits above the 200 ms `duration.base` the design
system uses for transitions, because a label is text to read and not a surface to animate.
It sits below the second that Nielsen gives as the limit for keeping a person in their flow
of thought, at which a status line starts to read as a stall
(https://www.nngroup.com/articles/response-times-3-important-limits/). Between those, 450 ms
is about the time a two word label takes at an ordinary reading rate of 250 words per minute,
which is 480 ms per two words.

A clear stays immediate. `apps/desktop/src/utils/overlay.utils.ts` and
`apps/desktop/src/components/root/DictationSideEffects.tsx:2488` clear on the move to idle,
and `engineering/motion-design.md` forbids motion that continues after the work ends. The
last label therefore keeps only the time its own step takes, and the paced hold never runs
after a take.

## Consequences

- A label that arrives while the pill holds nothing paints at once. One label waits at a
  time, so a burst is never replayed: a label superseded before its turn never paints, and
  a short stage inside a burst can be skipped entirely. That is the trade the burst rule
  makes: the pill names the step actually running instead of replaying a queue after it.
- A waiting label can paint later than its own step began, and it can be dropped before it
  paints, either by a newer label or by the clear at the end of the take. A clear also cuts
  short the label on screen, because it is never held. The hold bounds how long a label
  stays up, and it never delays the moment the work ends.
- Rapid takes do not inherit a queue: a new take paints its first label at once.
- Should a dropped or shortened label read badly, the next move is to hold the clear for one
  bounded hold, not to grow the number here.
- The renderer side is covered by `apps/desktop/src/utils/__tests__/pill-stage-sequence.test.ts`
  and `apps/desktop/src/utils/__tests__/overlay.utils.test.ts`. The first asserts the paint
  times of one fast take, where Polishing collapses into Inserting and the clear lands at
  once. The shipped GTK pill paints whatever text arrives, which the scenario in
  `docs/visual-verification/pill-scenarios/dictation-local-lifecycle.json` already records.
