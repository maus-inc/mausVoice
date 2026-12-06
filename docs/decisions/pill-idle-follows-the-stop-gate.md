# The pill shows idle only once the stop gate has opened

Date: 2026-12-03
Status: accepted

## Context

A stop is not over when the transcript is delivered. Two things then happen in
order, and the second of them is what makes a new recording possible.

> Superseded in part by
> [dictation-finalize-after-release](dictation-finalize-after-release.md): for a
> standard dictation the transcript is no longer delivered before step 1. The
> stop detaches it and releases the surface here, and the delivery finishes
> after the gate is open. The sequence below, and the "held for the whole stop"
> claim that follows it, still describe the serial paths -- agent mode and
> review-before-insert -- which keep the gate until their transcript is done.

1. The stop teardown runs: the audio intake is released, the recording state is
   cleared and the activation controller is reset to idle. (The session and
   strategy are handed to the take that finalizes the recording, which is why
   they are cleaned up after the gate rather than before it. See
   [dictation-finalize-after-release](dictation-finalize-after-release.md).)
2. The recording-start gate opens. This is the readiness boundary: until it
   opens, `startRecording` refuses to start and the click path answers
   "ignore".

History persistence is independent work, on its own serial queue. It may start
before the gate opens or after it, and nothing waits on it either way.

The pill draws its own idle the moment it is handed the idle phase, and a click
on its body arrives in every phase, so the frontend is the only thing that can
keep the pill's appearance and the app's ability to accept a press in step.

Before this, six call sites sent that idle phase: the post-transcript delivery
path, the empty-result path, the stop path's convergence block, the abort path,
the assistant text-mode switch and the idle-reconciliation heartbeat. The
earliest of them ran before step 1 finished. The result was a pill that looked
ready for the whole of the teardown, and a click in that window resolved to
"ignore" with nothing shown to the user. The longer finalization or storage
took, the wider the window.

## Decision

**The stop gate owns the idle phase.** `createDictationStopGate` is held for the
whole stop and released by the stop's `finally`. An idle request made while it
is held is recorded as a debt; the release pays it once, after the gate is open.
Every path asks through `publishIdle`, including the heartbeat, and the component
sends `set_phase` from exactly one place.

**Idle is published after the gate opens, not after the pill looks free.** This
adds the teardown's remaining duration to the time the pill spends in loading.
That is the honest state: the app could not have accepted a press during it. It
does not move History persistence back onto the stop path, which is the
separation #282 and #284 introduced and this keeps.

**A click reads the gate, not the last render.** `canAcceptDictationInput` reads
the live store and the gate, because a native click does not wait for React to
commit the state change that ended the stop. The render-time value still drives
the hotkey props, which have to re-render to re-grab.

**The stop gate replaces `isStoppingRef`.** Two flags for "a stop is running" is
how the pill's phase and the start guard drifted apart in the first place.

**The audio snapshot keeps its typed array.** `toSampleBuffer` returns a
`Float32Array` unchanged instead of boxing it with `Array.from`. Measured on a
16 kHz mono recording, the snapshot step cost 24 ms at 30 seconds, 45 ms at 60
seconds and 183 ms at five minutes, against 1 ms, 2 ms and 10 ms after the
change. That work ran on the main thread that answers the next click.

## Consequences

- The pill's idle now means "a press will start a dictation, unless dictation is
  locked or an unanswered review is pending". Both of those still refuse the
  press on an otherwise idle pill: the lock is the user's own, and the review
  card is the answer the press would otherwise bypass. A regression here shows up
  as a lost click, so the gate is pinned by tests that hold finalization open on
  purpose rather than by timing one.
- A stop that never releases the gate would leave the pill in loading. The only
  way out is the release in the stop's `finally`, which runs on every path
  including a thrown error, and the heartbeat keeps retrying idle behind it.
- The hotkey path still re-grabs on the next render rather than on the gate
  itself, so a key press in the one frame between the release and the commit is
  dropped. That window exists today, it is smaller than the click window this
  change removes, and closing it needs a getter-based hotkey hook rather than a
  fourth flag. It is left as a named gap rather than a silent one.
- `dictation-lifecycle` writes one verbose line per step with a shared trace id.
  It records control flow only: an event name, a millisecond offset and a short
  enum detail. No audio, transcript, prompt, provider output or credential
  reaches it.
