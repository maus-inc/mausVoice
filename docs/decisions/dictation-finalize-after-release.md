# A finished dictation finalizes after the pill is released

Date: 2026-12-03
Status: accepted
Supersedes part of: [pill-idle-follows-the-stop-gate](pill-idle-follows-the-stop-gate.md)

## Context

A dictation stop used to be one indivisible unit. The microphone stopped, the
recording was transcribed, the text was inserted, History was queued, and only
then did the gate open and the pill go idle. Everything that made the pill
refuse a press was justified by one fact: the finalize path read the surface
back after its `await`, so a second recording would have had its session,
strategy, style snapshot and lifecycle trace overwritten by the first one's
still-running work.

The cost of that coupling is paid at the worst moment. Transcribing five minutes
of audio through a network provider takes seconds, and a local sidecar on a
loaded machine takes longer; a hung provider is bounded before it is abandoned.
The bounds live in
[`finalization-bounds.ts`](../../apps/desktop/src/sessions/finalization-bounds.ts):
the outer guard that abandons the wait is 90 seconds, and the provider-specific
stream bounds below it are 10 seconds (Deepgram, ElevenLabs, Azure) and 15
seconds (AssemblyAI). During all of it the microphone was idle and the app refused to
use it. The disk write was already moved off this path (the History row is
enqueued with a PCM snapshot and never awaited), so the remaining wait was
almost entirely the transcription itself, which is the work the user cannot see
and cannot influence.

## Decision

**The stop is split where the microphone becomes free.** `stopRecording` keeps
three things inside the gate: `stop_recording`, releasing the live audio intake,
and sealing a live provider's stream. Everything after that is a `DictationTake`
that copies, at stop, every value the finalize path used to read back out of a
ref: the session, the strategy, the style snapshots, the manual tone selection,
the language, the pipeline trace, the lifecycle trace, the mode, and the
review-before-insert preference. The take never touches the surface again.

**The pill is released there, not at the end.** `retireRecordingSurface` clears
the refs and the recording state, resets the activation controller, invalidates
the operation token and clears the timers; then the gate opens, and only then
does the idle phase go out. The order the stop gate enforces is unchanged: gate
first, then idle.

**The order is one function, and it is executed by tests.**
`runDictationStop` owns the sequence -- hold the gate, capture, then either hand
the take off (retire, idle, release, finalize in the background) or finalize
inside the gate (agent mode, review-before-insert) -- and answers with the take's
result when it finalized there. `stopRecording` keeps the work that has to happen
before the capture (the label, the tone snapshot, the trace) and supplies the
closures. The ordering used to be a branch inside a 3,000-line component, which
could only be described to a test; `dictation-stop-runner.test.ts` now runs it
with controlled capture, finalize and report promises, so a stop that started
waiting for the transcript before releasing the gate would fail there. The
handoff cases in `DictationSideEffects.idle-handoff.test.ts` call the same
function with the same real helpers.

**A phase write is dispatched, not acknowledged, on the handoff path.** The
`loading` label is sent before the native stop is awaited and is not awaited: the
only phase that can follow it is the idle, and the idle is issued by the gate
release further down, so program order is the order the pill sees. A failed write
still retries, and a retry is dropped once a newer phase has been issued.

**Delivery is ordered by a queue, not by the gate.**
`createDictationDeliveryQueue` gives every take a slot. A take waits for the slot
reserved before it, inserts its text, and releases in `finally`, so a failed
finalize cannot wedge the queue. A strategy adopts the queue's tail when it is
created, so a live interim segment cannot overtake an earlier utterance whose
transcript is still being produced. The queue is a sequence, not a lock:
nothing about recording waits on it.

**The shared backlog carries a lease.** The app-state backlog survives the async
delivery of a segment, but two takes can now overlap. `claimDictationBacklog`
ties it to one take; claiming it from a different take discards leftovers that
belong to an utterance already behind the caller in the field, and `cleanup`
gives the lease back instead of clearing a buffer another take may own.

**Each take owns its strategy.** `strategyRef` is nulled when the surface is
retired, so the next start constructs a new instance: the paste queue, the
streamed-segment state and the session generation are per take, and one take's
`cleanup` cannot invalidate another's in-flight delivery. The delivery barrier is
what they still share, and it is explicit.

**Two cases stay serial, deliberately.** Agent mode answers on the pill and
keeps its conversation open across turns (`shouldContinue: true`), so its stop
still owns the surface until the message is sent. Review-before-insert opens a
card the user has to answer, and that card already refuses a new take; releasing
a pill whose only possible click is refused is the exact defect this area exists
to prevent. `shouldDetachFinalize` states both.

**Pill writes from a finished take are guarded.** Two different writes reach the
pill after a stop, and each has its own protection:

- The handoff's idle is `publishIdle` called while the gate is still held. It is
  the gate's debt, not a direct write: the phase goes out at the release, so a
  take cannot paint over the teardown it is waiting on.
- The finalization idle, later and detached from the gate, is `publishIdleForTake`:
  a detached take asks for idle only while no recording owns the pill, and not at
  all while a standalone abort's teardown owns the idle. A take that ends while
  the next recording is live is skipped instead of repainting a working pill as
  ready.

The take guard does not protect the handoff. It protects the write that happens
after the gate has already been released, which is the one that could land on
someone else's pill.

**A detached take draws no progress label.** The pill renders stage text inside
its loading presentation, and a detached take gave that phase up at stop. A label
written from it would either be invisible or, once the next recording turned the
pill loading, appear on that recording. So the label is dropped rather than
retargeted: a serial take still shows `Transcribing`, `Polishing` and `Inserting`
on the pill it owns, and a detached one shows nothing on the pill while the
field, the History row and the failure toast carry its outcome.

## Consequences

- A press on the idle pill starts the next recording while the previous
  transcript is still being produced. That is the user-visible change.
- Inserted text keeps utterance order, including when the takes overlap. The
  price is that a later take's interim segments wait behind an earlier take's
  delivery. That wait is bounded per finalization, not in total: every take
  ahead of it can spend its own bound, so two takes that each spend 80 seconds
  leave the third waiting 160, past the 90-second outer bound and past any
  provider bound. Nothing caps the sum, and the consequence is a longer wait for
  the later transcript, not a lost one.
- `dictation-lifecycle` gains `finalize-detached` and `delivery-barrier-open`
  (with the wait in milliseconds), so the split is measurable per utterance
  instead of argued about.
- A finished take can report a failure (a toast) while a newer recording is
  running. The toast is the honest signal; the recording is unaffected.
- Cancel had to follow the work. The shortcut used to abort a recording that was
  still open for the whole finalize; it now finds an idle pill instead, so it
  reaches the unfinished takes directly: their sessions are asked to stop, their
  slots are released, and delivery that has not begun never begins. Without
  that, the words the user cancelled would arrive anyway.
  What a cancel promises is exactly that, and no more: work that has not started
  does not start. A History write that had already begun when the cancel landed
  runs to completion, so the row can still appear; a row already written is
  durable and cannot be withdrawn; words already typed or already sent to a
  paired device cannot be recalled. The prompt is scoped to the utterance it was
  opened for, so an older take still finalizing is not cancelled with it.
- Named gap: the idle pill shows no queue indicator. A caller that wants "one
  transcript still in flight" in the UI needs a surface that reads
  `deliveryQueue.pending()`, which exists and is unused by the pill.
- Covered by `dictation-delivery-queue.test.ts` (order, idempotent release, the
  detach decision), `DictationSideEffects.idle-handoff.test.ts` (release during
  finalize, next start during finalize, no repaint of a live pill, one idle per
  stop), `DictationSideEffects.stop-order.test.ts` (the split's source order and
  the no-ref-reads rule for the take path), the delivery-barrier cases in
  `dictation.strategy.test.ts`, and the backlog lease cases in
  `output-routing.utils.test.ts`.
